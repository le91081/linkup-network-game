// VXLAN：把第二層的訊框包進 UDP（目的埠 4789），經過第三層的 underlay 送到另一台 VTEP，在那裡拆開、放回對應的 VLAN。
// 兩個機櫃中間隔著路由，還是可以在同一個網段。
//
// 設定（Nexus）：
//   d.features['nv overlay']、d.features['vn-segment-vlan-based']
//   d.sw.vlans[k].vni     vlan 底下的 vn-segment：這個 VLAN 對應到哪一個 VNI（24 位元的網段編號）
//   d.nve = { shut, lo（source-interface loopback 的編號）, members: [{ vni, ir: 'static' | null, peers: ['10.255.1.2'…], mcast: '239.1.1.1' | null }] }
// 執行期（prepNve，路由都算好之後）：
//   d.rt.nve = { up, why, ip（來源位址）, vnis: [{ vni, vlan, up, why, mode, peers: [{ ip, up, why, dev, rvlan, hops }] }] }
//   hops 是外層封包從這台 VTEP 走到對端的那幾段線路。sim/l2.js 泛洪到對應 VNI 的 VLAN 時，把這幾段接在路徑後面
//   （每一段帶著 vx 與 over: 50），再從對端的那個 VLAN 繼續泛洪：之後的 ARP、轉送、MTU 檢查、動畫都照一般的路徑處理。
//
// 對端怎麼知道有兩種：靜態的 ingress replication（每個 VNI 自己列出對端的 VTEP，flood-and-learn），
// 或 BGP EVPN（ingress-replication protocol bgp：對端是匯入的 Type-3 路由的下一站，見 evpn.js）。BUM 流量都是一台一台複製過去。
// 沒有做的：多點傳送的 underlay（mcast-group 需要 PIM）、vPC 的 anycast VTEP（VXLAN 的路由 L3VNI 在 nxl3vni.js）、
//          外層 UDP 來源埠的熵（每個對端只算一條 underlay 的路，同一對 VTEP 之間的流量都畫在同一條上行）、
//          在路由算好之前就需要第二層的東西（DHCP、OSPF 的鄰居）不會跨過 VXLAN。
import { fmtIp, parseIp } from './ip.js';
import { isNexus } from './mtu.js';
import { setQuiet } from './sim/core.js';
import { findOwner, forward } from './sim/forward.js';
import { evpnOn, evpnPeers, evpnVrfRoutes, prepEvpn } from './evpn.js';
import { lookupRoute } from './sim/l3.js';
import { msState } from './nxmsite.js';

export const VXLAN_PORT = 4789;
/** 外層多出來的標頭：乙太網路 14 + IP 20 + UDP 8 + VXLAN 8 */
export const VXLAN_OVERHEAD = 50;

export const nveOf = (d) => (d && d.nve ? d.nve : null);
export const vniOfVlan = (d, vid) => { const v = d.sw && (d.sw.vlans || []).find((x) => x.id === +vid); return v && v.vni ? +v.vni : null; };
export const srcIface = (d) => (d.nve && d.nve.lo != null ? d.ifaces.find((i) => i.bind.t === 'loop' && i.bind.n === +d.nve.lo) || null : null);

/** 外層封包（UDP 4789）從這台 VTEP 送得到對端嗎：回傳沿路的每一段線路 */
function underlay(state, d, src, dst) {
  const prev = setQuiet(true);
  try {
    const ctx = { ct: {}, log: [], hops: [], l3: [] };
    const r = forward(state, ctx, d.id, { proto: 'udp', src, dst, sport: 49152 + ((src ^ dst) & 0x3fff), dport: VXLAN_PORT, ttl: 255, outer: true });
    if (!r.ok) return { ok: false, why: r.reason || `到不了 ${fmtIp(dst)}` };
    const seen = new Set();
    const hops = ctx.hops.filter((h) => h.cable && !h.wave && !h.reply && h.proto !== 'arp' && !seen.has(h.cable + '>' + h.to) && seen.add(h.cable + '>' + h.to))
      .map((h) => ({ cable: h.cable, from: h.from, fromPort: h.fromPort, to: h.to, toPort: h.toPort }));
    return { ok: true, dev: r.dev, hops };
  } finally { setQuiet(prev); }
}

/** 路由都算好之後：每台 VTEP 的 NVE 介面、每個 VNI、每個對端的狀態 */
export function prepNve(state) {
  const dead = (d) => !!(state.down || {})[d.id] || !!state.rt.off[d.id];
  const vteps = Object.values(state.devices).filter((d) => d.nve && isNexus(d) && !dead(d));
  for (const d of vteps) {
    const n = d.nve, f = d.features || {}, src = srcIface(d);
    const rt = (d.rt.nve = { up: false, why: '', ip: null, vnis: [] });
    if (!f['nv overlay']) rt.why = '沒有啟用 feature nv overlay';
    else if (n.shut !== false) rt.why = 'nve1 還是 shutdown（interface nve1 底下 no shutdown）';
    else if (n.lo == null) rt.why = 'nve1 還沒有設定 source-interface（source-interface loopback0）';
    else if (!src) rt.why = `source-interface loopback${n.lo} 這個介面不存在`;
    else if (src.rt.ip == null) rt.why = `loopback${n.lo} 沒有 IP 位址：VTEP 要有一個位址當外層封包的來源`;
    else if (!src.rt.link) rt.why = `loopback${n.lo} 是 shutdown`;
    else { rt.up = true; rt.ip = src.rt.ip; if (src.rt.bits !== 32) rt.note = `loopback${n.lo} 的遮罩不是 /32：VTEP 的來源位址建議用 /32 的主機位址`; }
    for (const m of n.members || []) {
      const v = (d.sw.vlans || []).find((x) => +x.vni === +m.vni);
      if (m.l3) {
        // L3VNI（member vni … associate-vrf）：屬於某個 VRF，不是某個網段。舊的寫法要一個 VLAN 與 VLAN 介面當載體，vni <n> l3 不用
        const [vname, vcfg] = Object.entries(d.vrfs || {}).find(([, x]) => +x.vni === +m.vni) || [null, null];
        const svi = v ? d.ifaces.find((i) => i.bind.t === 'svi' && i.bind.vlan === v.id) : null;
        const e = { vni: +m.vni, vlan: null, l3: true, vrf: vname, up: false, why: '', mode: 'l3', mcast: null, peers: [], cp: true };
        if (!rt.up) e.why = rt.why;
        else if (!n.hostBgp || !evpnOn(d)) e.why = 'L3VNI 要搭配 BGP EVPN：nv overlay evpn 與 interface nve1 底下的 host-reachability protocol bgp';
        else if (!vname) e.why = `沒有任何 VRF 用 VNI ${m.vni}（vrf context <名稱> 底下 vni ${m.vni}）`;
        else if (vcfg.vniL3) e.up = true;
        else if (!f['vn-segment-vlan-based']) e.why = '沒有啟用 feature vn-segment-vlan-based';
        else if (!v) e.why = `沒有 VLAN 對應到 VNI ${m.vni}：L3VNI 也要一個 VLAN 當載體（vlan <編號> 底下 vn-segment ${m.vni}，再加一個 VLAN 介面）`;
        else if (!svi || (svi.vrf || '') !== vname) e.why = `Vlan${v.id}（對應 VNI ${m.vni}）還沒有放進 VRF ${vname}：interface vlan ${v.id} → no shutdown → vrf member ${vname} → ip forward`;
        else if (!svi.ipFwd) e.why = `Vlan${v.id} 少了 ip forward：這個介面沒有 IP 位址，要這一行才會替 VRF ${vname} 轉送封包`;
        else e.up = true;
        rt.vnis.push(e);
        continue;
      }
      const e = { vni: +m.vni, vlan: v ? v.id : null, up: false, why: '', mode: m.mcast ? 'mcast' : m.ir === 'static' ? 'static' : m.ir === 'bgp' ? 'bgp' : 'none', mcast: m.mcast || null, peers: [], ...(n.hostBgp ? { cp: true } : {}), ...(m.arpSup ? { arpSup: true } : {}) };
      if (!rt.up) e.why = rt.why;
      else if (!f['vn-segment-vlan-based']) e.why = '沒有啟用 feature vn-segment-vlan-based';
      else if (!v) e.why = `沒有任何 VLAN 對應到 VNI ${m.vni}（vlan <編號> 底下 vn-segment ${m.vni}）`;
      else if (m.mcast) e.why = `mcast-group ${m.mcast} 要 underlay 跑 PIM 才送得出廣播，這個網路沒有：改用 ingress-replication protocol static 列出對端`;
      else if (n.hostBgp && !evpnOn(d)) e.why = 'nve1 設了 host-reachability protocol bgp，但全域沒有 nv overlay evpn';
      else e.up = true;
      rt.vnis.push(e);
    }
  }
  for (const d of vteps) d.rt.nve.ms = msState(state, d); // multi-site 的 Border Gateway：VIP 與 tracking 的介面
  prepEvpn(state); // BGP EVPN：每台收到哪些 VTEP 的路由
  for (const d of vteps) {
    for (const e of d.rt.nve.vnis) {
      if (!e.up) continue;
      if (e.l3) continue;
      const m = d.nve.members.find((x) => +x.vni === e.vni);
      const list = m.ir === 'static' ? (m.peers || []).map((text) => ({ ip: parseIp(text) })) : m.ir === 'bgp' ? evpnPeers(state, d, e.vni) : [];
      for (const src of list) {
        const ip = src.ip, p = { ip, up: false, why: '', dev: null, rvlan: null, hops: [], ...(m.ir === 'bgp' ? { cp: true, src: src.src } : {}) };
        e.peers.push(p);
        // BGP 告知的下一站不是原本那台 VTEP：中途有人把下一站改成自己了（eBGP 的預設行為）
        if (src.nhBy) { const by = state.devices[src.nhBy], o = state.devices[src.src]; p.why = `BGP 說 ${o.name} 的下一站是 ${fmtIp(ip)}，但那是 ${by.name}（它轉送的時候把下一站改成自己了，eBGP 預設會這樣）。VXLAN 的封包會送到 ${by.name}，它不是 VTEP、拆不開。${by.name} 往 Leaf 的 neighbor → address-family l2vpn evpn 底下要套一個 set ip next-hop unchanged 的 route-map（out）`; continue; }
        if (ip === d.rt.nve.ip) { p.why = '這是自己的位址：peer-ip 要寫對面那一台 VTEP 的位址'; continue; }
        // 這個位址是一台沒有 NVE 的設備的（例如 Spine 的介面位址）：外層封包送到了也沒有人拆
        const owner = findOwner(state, ip);
        if (owner && !owner.nve) { p.why = `${owner.name} 不是 VTEP（上面沒有 interface nve1）：peer-ip 要寫對面那台 Leaf 的 VTEP 位址，也就是它 nve1 的 source-interface 的位址`; continue; }
        const u = underlay(state, d, d.rt.nve.ip, ip);
        if (!u.ok) { p.why = `underlay 到不了 ${fmtIp(ip)}：${u.why}`; continue; }
        const R = state.devices[u.dev], rn = R && R.rt.nve;
        p.dev = u.dev; p.hops = u.hops;
        if (!rn) p.why = `${R ? R.name : fmtIp(ip)} 不是 VTEP（上面沒有 interface nve1）`;
        else if (!rn.up) p.why = `${R.name} 的 nve1 沒有起來：${rn.why}`;
        else if (rn.ip !== ip && !(rn.ms && rn.ms.up && rn.ms.vip === ip)) p.why = `${R.name} 的 VTEP 位址是 ${fmtIp(rn.ip)}，不是 ${fmtIp(ip)}：peer-ip 要寫它 nve1 的 source-interface 的位址`;
        else {
          const re = rn.vnis.find((x) => x.vni === e.vni);
          if (!re) p.why = `${R.name} 的 nve1 沒有 member vni ${e.vni}：兩台的 VNI 要一樣，封包送過去會被丟掉`;
          else if (!re.up) p.why = `${R.name} 的 VNI ${e.vni} 沒有起來：${re.why}`;
          else { p.up = true; p.rvlan = re.vlan; }
        }
      }
    }
  }
  // 租戶的路由（L3VNI）：VRF 匯入的 EVPN 路由放進那個 VRF 的路由表。下一站是發布的那台 VTEP（underlay 要到得了），
  // 封裝用的 VNI 是發布那個 VRF 的 L3VNI（vx3.vni），和自己這個 VRF 的不一樣也沒關係（asym）
  for (const d of vteps) {
    const probed = new Map();
    for (const r of evpnVrfRoutes(state, d)) {
      const o = state.devices[r.src.dev];
      let u = probed.get(r.nh);
      if (!u) {
        u = r.nhBy ? { ok: false, why: `BGP 說下一站是 ${fmtIp(r.nh)}，但那是 ${state.devices[r.nhBy].name}（它轉送的時候把下一站改成自己了）：它往 Leaf 的 neighbor → address-family l2vpn evpn 底下要套 set ip next-hop unchanged 的 route-map` } : underlay(state, d, d.rt.nve.ip, r.nh);
        // multi-site：其他站點的路由，下一站是自己站點的 BGW（它的 VIP）
        const via = r.ms ? state.devices[r.ms] : o;
        if (u.ok && u.dev !== via.id) u = { ok: false, why: `${fmtIp(r.nh)} 不是 ${via.name}` };
        else if (!u.ok && !r.nhBy) u = { ok: false, why: `underlay 到不了 ${fmtIp(r.nh)}：${u.why}` };
        probed.set(r.nh, u);
      }
      const st = d.rt.nve.vnis.find((x) => x.l3 && x.vrf === r.vrf);
      if (st && !st.peers.some((p) => p.ip === r.nh)) st.peers.push({ ip: r.nh, up: u.ok, why: u.ok ? '' : u.why, dev: o.id, cp: true, rvlan: null, hops: [] });
      const g = u.ok ? lookupRoute(d, r.nh, undefined, '') : null;
      if (!g || !g.iface) continue;
      const mine = d.rt.evpn.vrfs.find((x) => x.name === r.vrf);
      d.rt.routes.push({ net: r.net, bits: r.bits, via: r.nh, iface: g.iface, type: 'B', ad: r.ibgp ? 200 : 20, metric: 0, vrf: r.vrf, aspath: r.aspath, ...(r.ibgp ? { ibgp: true } : {}),
        vx3: { nh: r.nh, dev: o.id, vni: r.src.vni, vrf: r.src.vrf, asym: r.src.vni !== mine.vni } });
    }
  }
}

/** MAC 位址表裡學在 nve1(對端位址) 的項目還有沒有效（對端還是通的） */
export function nvePortUp(d, port) {
  const m = String(port).match(/^nve1\(([\d.]+)\)$/), ip = m ? parseIp(m[1]) : null;
  const rt = d.rt && d.rt.nve;
  return !!(rt && rt.up && ip != null && rt.vnis.some((e) => e.up && e.peers.some((p) => p.ip === ip && p.up)));
}
export const isNvePort = (port) => typeof port === 'string' && port.startsWith('nve1(');
