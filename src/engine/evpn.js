// BGP EVPN：VXLAN 的控制層。每台 VTEP 用 BGP（address-family l2vpn evpn）告訴大家「我有哪些 VNI」（Type-3）
// 與「哪些 MAC / IP 在我後面」（Type-2）；別台依 route-target 決定要不要匯入。對端的清單因此自動產生，不必一台一台手動列。
//
// 設定的格式見 nxevpn.js。執行期（prepEvpn，在 BGP 的鄰居關係算好、每台 nve1 的狀態知道之後）：
//   d.rt.evpn = { asn, rid, retain, vnis: [{ vni, vlan, rd, imp, exp, up, t3, arpSup }], recv: { 來源: { paths: [...], imported } } }
//   state.rt.evpn = { srcs: [{ id, dev, vni, vlan, rd, exp, ip, t3 }], sess: [...], drops: { 來源: [{ at, from, code }] } }
// 一個「來源」是一台 VTEP 的一個 L2VNI：它的 Type-3 與底下每個 MAC 的 Type-2 走的是同一組鄰居、同一組 route-target，
// 所以只沿著 EVPN 的鄰居關係傳一次，記下每台設備收到的路徑；Type-2 的內容（MAC、IP）用到的時候再從來源那台的 MAC 位址表與 ARP 表讀。
//
// 傳遞的規則（和真的 BGP 一樣）：
//   - 兩端的 neighbor 底下都有 address-family l2vpn evpn，而且鄰居關係是 Established，才交換 EVPN 的路由
//   - eBGP：AS path 前面加上自己的 AS；路徑裡已經有自己的 AS 就丟掉（allowas-in 例外）；
//           第一個 AS 和對方一樣的路不送給它（peer-AS check，disable-peer-as-check 例外）
//   - eBGP 轉送時下一站預設改成自己 —— 對 VXLAN 是錯的（下一站要是原本那台 VTEP），所以 Spine 要用 route-map 設 set ip next-hop unchanged
//   - route-target 是 extended community：沒有 send-community extended 就不會帶出去，收到的人不知道要匯入哪裡
//   - 自己沒有任何 VNI 匯入這個 route-target 的路由，收到就丟（Spine 就是這樣）；retain route-target all 才留著轉給別人
//   - iBGP 學到的不再送給其他 iBGP 鄰居，除非是 route reflector（route-reflector-client）
// 租戶的路由（L3VNI，設定見 nxl3vni.js）：每台 VTEP 的每個「有 L3VNI 的 VRF」也是一個來源，帶著 VRF 的 route-target 沿著同一組鄰居傳；
//   它的內容是 Type-5（VRF 裡要發布的網段：redistribute direct / static、network）。
//   別台的 VRF 只要匯入了這個 route-target 就收進自己的路由表（vxlan.js 的最後一步），下一站是發布的那台 VTEP，
//   封裝用的 VNI 是發布那個 VRF 的 L3VNI —— 兩邊的 VNI 不一樣也可以（downstream VNI，共用服務的 VRF 就是這樣接的）。
//   d.rt.evpn.vrfs = [{ name, vni, rd, imp, exp, up, why }]；L3 的來源多了 l3: true 與 vrf，recv[來源].into 是匯入它的 VRF。
// 沒有做的：MAC mobility 的序號、route-map 的 match（EVPN 的鄰居上的 route-map 只看有沒有 match：有 match 的那一條當作不符合）、
//          同一台設備上兩個 VRF 之間的匯入、Type-5 的 gateway IP、router MAC 的檢查。主機路由（Type-2 帶 L3VNI）見 evpnHosts；ESI 見 vpc.js。
import { fmtIp, netOf, parseIp } from './ip.js';
import { l2Explore } from './sim/l2.js';
import { isNexus } from './mtu.js';
import { rmRoute } from './policy.js';
import { msUp } from './nxmsite.js';

const AUTO = { rd: 'auto', imp: ['auto'], exp: ['auto'] };
const alive = (state, d) => !(state.down || {})[d.id] && !state.rt.off[d.id];
export const evpnOn = (d) => !!(d && d.nvEvpn && isNexus(d));
const dotMac = (m) => String(m || '').replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');

/** route-map 用在 EVPN 的鄰居上：回傳 null（不放行）或 { nhUnch } */
function rmEvpn(d, name) {
  const rm = (d.routeMaps || {})[name];
  if (!rm) return null;
  for (const e of rm.slice().sort((a, b) => a.seq - b.seq)) {
    if (Object.keys(e.match || {}).length) continue;
    return e.action === 'deny' ? null : { nhUnch: !!(e.set || {}).nhUnch };
  }
  return null;
}
const better = (a, b) => a.aspath.length - b.aspath.length || (a.rid >>> 0) - (b.rid >>> 0) || (a.fromIp >>> 0) - (b.fromIp >>> 0);

function spread(ev, src, sess, byId) {
  const best = { [src.dev]: { local: true, aspath: [], nh: src.ip, rts: src.exp, from: null } };
  const rib = {};
  const drops = (ev.drops[src.id] = []);
  const note = (at, from, code, extra) => { if (!drops.some((x) => x.at === at && x.from === from && x.code === code)) drops.push({ at, from, code, ...extra }); };
  const offer = (s, A, B, nA, nB, aIp) => {
    const r = best[A.id];
    if (!r || r.from === B.id || B.id === src.dev) return null;
    const cA = A.bgp, cB = B.bgp, ib = s.ibgp, eA = nA.evpn, eB = nB.evpn;
    // multi-site：BGW 在自己的 fabric 與其他站點之間轉送時，下一站改成自己的 VIP；其他站點學到的不再送往其他站點
    const toExt = nA.peerType === 'fabric-external';
    let msRw = null;
    if (A.msBgw && (toExt || r.ext)) {
      if (toExt && r.ext) return null;
      const ms = msUp(A);
      if (!ms) { note(B.id, A.id, 'msdown', { why: ((A.rt.nve || {}).ms || {}).why || '' }); return null; }
      msRw = ms;
    }
    if (ib && r.ibgp && !(r.fromClient || eA.rrClient)) return null;
    if (!ib && r.aspath.length && +r.aspath[0] === +cB.asn && !eA.noPeerAsCheck) { note(B.id, A.id, 'peeras'); return null; }
    let nhUnch = false;
    if (eA.rmOut) { const m = rmEvpn(A, eA.rmOut); if (!m) { note(B.id, A.id, 'rmout', { rm: eA.rmOut }); return null; } nhUnch = m.nhUnch; }
    const ext = eA.sendComm === 'extended' || eA.sendComm === 'both';
    const rts = ext ? r.rts : [];
    const stripped = !ext && r.rts.length ? { by: A.id, to: B.id, nbr: nA.ip } : r.stripped;
    const aspath = ib ? r.aspath : [cA.asn, ...r.aspath];
    if (!ib && aspath.filter((a) => +a === +cB.asn).length > (+eB.allowAs || 0)) { note(B.id, A.id, 'loop'); return null; }
    if (eB.rmIn && !rmEvpn(B, eB.rmIn)) { note(B.id, A.id, 'rmin', { rm: eB.rmIn }); return null; }
    const R = B.rt.evpn;
    const wanted = src.l3 ? R.vrfs.some((x) => x.up && x.imp.some((t) => rts.includes(t))) : R.vnis.some((x) => x.imp.some((t) => rts.includes(t)));
    if (!wanted && !R.retain) {
      note(B.id, A.id, !rts.length ? 'nort' : (src.l3 ? R.vrfs.length : R.vnis.some((x) => x.vni === src.vni)) ? 'rt' : 'noretain', stripped ? { stripped } : {});
      return null;
    }
    // 下一站：自己發出的是自己的 VTEP 位址；iBGP 不變；eBGP 轉送時改成自己，除非 route-map 設了 set ip next-hop unchanged；
    // multi-site 的 BGW 改成自己的 VIP（ms 記下是哪一台 BGW，不算「被改錯」）
    let nh, nhBy = r.nhBy || null, msBy = r.ms || null;
    if (msRw) { nh = msRw.vip; msBy = A.id; nhBy = null; }
    else if (r.local) nh = src.ip;
    else if (ib || nhUnch) nh = r.nh;
    else { nh = aIp; nhBy = r.nhBy || A.id; }
    const xsite = nB.peerType === 'fabric-external';
    return { from: A.id, fromIp: aIp, nh, aspath, rts, rid: A.rt.evpn.rid, ...(ib ? { ibgp: true, fromClient: !!eB.rrClient } : {}), ...(nhBy ? { nhBy } : {}), ...(msBy ? { ms: msBy } : {}), ...(xsite ? { ext: true } : {}), ...(stripped ? { stripped } : {}) };
  };
  for (let round = 0; round < 12; round++) {
    let changed = false;
    for (const s of sess) {
      for (const [A, B, nA, nB, aIp] of [[s.A, s.B, s.nA, s.nB, s.aIp], [s.B, s.A, s.nB, s.nA, s.bIp]]) {
        const cand = offer(s, A, B, nA, nB, aIp), slot = (rib[B.id] ||= {}), key = A.id + '>' + aIp;
        if (JSON.stringify(slot[key] || null) === JSON.stringify(cand)) continue;
        changed = true;
        if (cand) slot[key] = cand; else delete slot[key];
      }
    }
    for (const [id, slot] of Object.entries(rib)) { if (id === src.dev) continue; const list = Object.values(slot); if (list.length) best[id] = list.slice().sort(better)[0]; else delete best[id]; }
    if (!changed) break;
  }
  for (const [id, slot] of Object.entries(rib)) {
    const paths = Object.values(slot).sort(better);
    if (!paths.length) continue;
    const R = byId[id].rt.evpn, hit = src.l3 ? null : R.vnis.find((x) => x.vni === src.vni && x.imp.some((t) => paths[0].rts.includes(t)));
    R.recv[src.id] = { paths, imported: hit ? hit.vni : null, into: src.l3 ? R.vrfs.filter((x) => x.up && x.imp.some((t) => paths[0].rts.includes(t))).map((x) => x.name) : [] };
  }
}

/** BGP 的鄰居關係與每台 nve1 的狀態都知道之後：算出每台設備收到哪些 EVPN 的路由 */
export function prepEvpn(state) {
  const ev = (state.rt.evpn = { srcs: [], sess: [], drops: {} });
  const devs = Object.values(state.devices).filter((d) => evpnOn(d) && alive(state, d) && d.bgp && d.bgp.asn && d.rt.bgp);
  if (!devs.length) return;
  const byId = Object.fromEntries(devs.map((d) => [d.id, d]));
  for (const d of devs) {
    const nve = d.rt.nve, asn = d.bgp.asn, rid = d.rt.bgp.rid, vnis = [];
    for (const m of (d.nve && d.nve.hostBgp && d.nve.members) || []) {
      const v = ((d.sw && d.sw.vlans) || []).find((x) => +x.vni === +m.vni);
      if (!v) continue;
      const c = ((d.evpn || {}).vnis || []).find((x) => x.vni === +m.vni) || AUTO;
      const rts = (list) => [...new Set((list || ['auto']).map((x) => (x === 'auto' ? `${asn}:${m.vni}` : x)))];
      const st = nve && nve.vnis.find((x) => x.vni === +m.vni);
      vnis.push({ vni: +m.vni, vlan: v.id, rd: !c.rd || c.rd === 'auto' ? `${fmtIp(rid)}:${32767 + v.id}` : c.rd, imp: rts(c.imp), exp: rts(c.exp), autoRt: (c.imp || ['auto']).includes('auto') || (c.exp || ['auto']).includes('auto'), up: !!(nve && nve.up && st && st.up), t3: m.ir === 'bgp', arpSup: !!m.arpSup });
    }
    // 有 L3VNI 的 VRF（租戶）：RD 的 auto 是 Router ID:VRF 的編號，route-target 的 auto 是 AS:L3VNI
    const vrfs = [];
    Object.entries(d.vrfs || {}).forEach(([name, cfg], k) => {
      if (cfg.style !== 'ctx' || !cfg.vni) return;
      const st = nve && nve.vnis.find((x) => x.l3 && x.vni === +cfg.vni);
      const e = cfg.evpn || { imp: [], exp: [] }, rts = (list) => [...new Set((list.length ? list : ['auto']).map((x) => (x === 'auto' ? `${asn}:${cfg.vni}` : x)))];
      vrfs.push({ name, vni: +cfg.vni, rd: !cfg.rd || cfg.rd === 'auto' ? `${fmtIp(rid)}:${k + 3}` : cfg.rd, imp: rts(e.imp), exp: rts(e.exp), up: !!(nve && nve.up && st && st.up),
        why: !d.nve ? '這台沒有 interface nve1' : !nve || !nve.up ? `nve1 沒有起來：${(nve || {}).why || ''}` : !st ? `interface nve1 底下沒有 member vni ${cfg.vni} associate-vrf：這台不會用這個 VNI 收送 VRF ${name} 的封包` : st.up ? '' : st.why });
    });
    d.rt.evpn = { asn, rid, vnis, vrfs, recv: {}, retain: !!(d.bgp.evpn || {}).retain || d.bgp.neighbors.some((n) => n.evpn && n.evpn.rrClient) };
  }
  const sess = [];
  for (const s of state.rt.bgpSess || []) {
    const A = byId[s.a], B = byId[s.b];
    const nA = A && A.bgp.neighbors.find((n) => n.ip === s.na), nB = B && B.bgp.neighbors.find((n) => n.ip === s.nb);
    if (!nA || !nB || !nA.evpn || !nB.evpn) continue;
    sess.push({ A, B, nA, nB, ibgp: s.ibgp, aIp: s.aIp, bIp: s.bIp });
    ev.sess.push({ a: A.id, b: B.id, na: nA.ip, nb: nB.ip });
  }
  for (const d of devs) for (const x of d.rt.evpn.vnis) if (x.up) ev.srcs.push({ id: d.id + '|' + x.vni, dev: d.id, vni: x.vni, vlan: x.vlan, rd: x.rd, exp: x.exp, ip: d.rt.nve.ip, t3: x.t3 });
  for (const d of devs) for (const x of d.rt.evpn.vrfs) if (x.up) ev.srcs.push({ id: d.id + '|vrf:' + x.name, dev: d.id, l3: true, vrf: x.name, vni: x.vni, rd: x.rd, exp: x.exp, ip: d.rt.nve.ip });
  for (const src of ev.srcs) spread(ev, src, sess, byId);
}

const srcsOf = (state) => ((state.rt && state.rt.evpn) || { srcs: [] }).srcs;
const recvOf = (d, src) => (d.rt && d.rt.evpn && d.rt.evpn.recv[src.id]) || null;

/** 這台 VTEP 的某個 VNI 從 BGP 學到的對端（匯入的 Type-3 的下一站） */
export function evpnPeers(state, d, vni) {
  const out = [];
  for (const src of srcsOf(state)) {
    if (src.l3 || src.dev === d.id || src.vni !== +vni || !src.t3) continue;
    const r = recvOf(d, src);
    if (r && r.imported === src.vni && !out.some((x) => x.ip === r.paths[0].nh)) out.push({ ip: r.paths[0].nh, src: src.dev, vtep: src.ip, nhBy: r.paths[0].nhBy || null, ms: r.paths[0].ms || null });
  }
  return out;
}

/** 某台 VTEP 在某個 VLAN 自己學到的 MAC（接在它身上的主機）：這些就是它發出去的 Type-2 */
export function evpnLocalMacs(state, d, vlan) {
  const out = [], tbl = (state.dyn && state.dyn.mac && state.dyn.mac[d.id]) || {}, age = d.sw && +d.sw.macAge > 0 ? +d.sw.macAge : 300;
  const svi = d.ifaces.find((i) => i.bind.t === 'svi' && i.bind.vlan === +vlan);
  const arp = (state.dyn && state.dyn.arp && state.dyn.arp[d.id]) || {};
  for (const [k, e] of Object.entries(tbl)) {
    const cut = k.indexOf('|'), key = k.slice(0, cut), mac = k.slice(cut + 1);
    if (+key !== +vlan || String(e.port).startsWith('nve1(') || state.clock - e.t >= age) continue;
    const ips = svi ? Object.entries(arp).filter(([, a]) => a.mac === mac && a.i === svi.id && state.clock - a.t < 14400).map(([ip]) => +ip) : [];
    out.push({ mac, port: e.port, ips });
  }
  // 這台自己在這個 VLAN 的介面（一般的閘道）：它的 MAC 與 IP 也發布出去，別台才知道往閘道的訊框要送給哪一台 VTEP。
  // anycast gateway 的虛擬 MAC 每台都有，不發布
  if (svi && svi.rt && svi.rt.ip != null && svi.rt.link && !(svi.anycast && d.anycastMac) && !out.some((x) => x.mac === svi.rt.mac)) out.push({ mac: svi.rt.mac, port: svi.id, ips: [svi.rt.ip], gw: true });
  return out.sort((a, b) => a.mac.localeCompare(b.mac));
}

/** 這台 VTEP 從 BGP 學到的遠端 MAC（匯入的 Type-2）：[{ vlan, vni, mac, ips, nh, dev }] */
export function evpnMacs(state, d) {
  const out = [];
  if (!d.rt || !d.rt.evpn || !d.rt.evpn.vnis.length) return out;
  for (const src of srcsOf(state)) {
    if (src.l3 || src.dev === d.id) continue;
    const r = recvOf(d, src), mine = r && r.imported != null ? d.rt.evpn.vnis.find((x) => x.vni === r.imported) : null;
    if (!mine) continue;
    for (const m of evpnLocalMacs(state, state.devices[src.dev], src.vlan)) {
      if (!out.some((x) => x.vlan === mine.vlan && x.mac === m.mac)) out.push({ vlan: mine.vlan, vni: mine.vni, mac: m.mac, ips: m.ips, nh: r.paths[0].nh, dev: src.dev });
    }
  }
  return out;
}
/** 第二層轉送用：這個 MAC 是不是 BGP 告知的（在哪一台 VTEP 後面） */
export function evpnMacPort(state, d, key, mac) {
  if (!d.rt || !d.rt.evpn || !d.rt.evpn.vnis.length) return null;
  const e = evpnMacs(state, d).find((x) => String(x.vlan) === String(key) && x.mac === mac);
  return e ? { port: `nve1(${fmtIp(e.nh)})`, t: state.clock, evpn: true } : null;
}

/** ARP suppression：這台 VTEP 能不能替某個 VLAN 裡的遠端主機回 ARP（要有 suppress-arp，而且 BGP 告知過那個 IP 的 MAC） */
export function arpSuppressed(state, d, vlan, ip) {
  const R = d.rt && d.rt.evpn, x = R && R.vnis.find((y) => y.vlan === +vlan && y.arpSup && y.up);
  if (!x) return null;
  return evpnMacs(state, d).find((m) => m.vlan === x.vlan && m.ips.includes(ip)) || null;
}

const name = (state, id) => (state.devices[id] ? state.devices[id].name : id);
const WHY = {
  peeras: (s, x) => `${name(s, x.from)} 沒有把它送給 ${name(s, x.at)}：AS path 的第一個 AS 和 ${name(s, x.at)} 的 AS 一樣（每台 Leaf 用同一個 AS 的時候，Spine 的 neighbor → address-family l2vpn evpn 底下要 disable-peer-as-check）`,
  loop: (s, x) => `${name(s, x.at)} 收到之後當成迴圈丟掉了：AS path 裡已經有自己的 AS（每台 Leaf 用同一個 AS 的時候，Leaf 的 neighbor → address-family l2vpn evpn 底下要 allowas-in）`,
  rmout: (s, x) => `${name(s, x.from)} 往 ${name(s, x.at)} 的 route-map ${x.rm} 沒有放行（不存在，或沒有一條不帶 match 的 permit）`,
  rmin: (s, x) => `${name(s, x.at)} 的 route-map ${x.rm} in 沒有放行（不存在，或沒有一條不帶 match 的 permit）`,
  msdown: (s, x) => `${name(s, x.from)} 是 Border Gateway，但 multi-site 沒有起來，不在站點之間轉送路由：${x.why}`,
  noretain: (s, x) => `路由送到 ${name(s, x.at)} 就被丟了：${name(s, x.at)} 自己沒有任何 VNI 匯入這個 route-target，預設不會留著。它的 router bgp → address-family l2vpn evpn 底下要 retain route-target all`,
};
const noRt = (s, st) => `${name(s, st.by)} 送給 ${name(s, st.to)} 的時候沒有帶 route-target（它是 extended community）：${name(s, st.by)} 的 neighbor ${st.nbr} → address-family l2vpn evpn 底下要 send-community extended`;

/** 同一個 VNI 的別台 VTEP 裡，這台沒有匯入的那幾台與原因：[{ dev, why }] */
export function evpnMissing(state, d, vni) {
  const out = [], R = d.rt && d.rt.evpn, ev = state.rt && state.rt.evpn;
  const mine = R && R.vnis.find((x) => x.vni === +vni);
  if (!ev || !mine) return out;
  const down = (x) => !alive(state, x);
  for (const o of Object.values(state.devices)) {
    if (o.id === d.id || down(o) || !o.nve || !(o.nve.members || []).some((m) => +m.vni === +vni && !m.l3)) continue;
    const src = ev.srcs.find((x) => !x.l3 && x.dev === o.id && x.vni === +vni);
    if (!src) {
      const st = o.rt.nve && o.rt.nve.vnis.find((x) => x.vni === +vni);
      const why = !evpnOn(o) ? `${o.name} 沒有 nv overlay evpn` : !o.nve.hostBgp ? `${o.name} 的 nve1 沒有 host-reachability protocol bgp：它不會用 BGP 告訴別人自己有哪些 VNI` : !(o.bgp && o.bgp.asn) ? `${o.name} 沒有 router bgp`
        : !o.rt.nve || !o.rt.nve.up ? `${o.name} 的 nve1 沒有起來：${(o.rt.nve || {}).why || ''}` : st && !st.up ? `${o.name} 的 VNI ${vni} 沒有起來：${st.why}` : `${o.name} 的 VNI ${vni} 沒有對應的 VLAN`;
      out.push({ dev: o.id, why });
      continue;
    }
    const r = recvOf(d, src);
    if (r && r.imported != null) { if (!src.t3) out.push({ dev: o.id, t3: true, why: `${o.name} 的 member vni ${vni} 底下沒有 ingress-replication protocol bgp：它沒有告訴別人「這個 VNI 的廣播也要送我一份」` }); continue; }
    let why;
    if (r) {
      const p = r.paths[0];
      why = !p.rts.length ? (p.stripped ? noRt(state, p.stripped) : `${o.name} 的路由沒有帶 route-target`)
        : `route-target 對不上：${o.name} 匯出的是 ${src.exp.join('、')}，${d.name} 的 VNI ${vni} 匯入的是 ${mine.imp.join('、')}。auto 是「自己的 AS:VNI」，每台 Leaf 的 AS 不一樣時要手動指定同一個值（evpn → vni ${vni} l2 → route-target both <AS:編號>）`;
    } else {
      const ds = ev.drops[src.id] || [], here = ds.filter((x) => x.at === d.id);
      const pick = (list, codes) => { for (const c of codes) { const x = list.find((y) => y.code === c); if (x) return x; } return null; };
      const x = pick(here, ['rt', 'nort', 'loop', 'peeras', 'rmin', 'rmout', 'msdown']) || pick(ds, ['msdown', 'noretain', 'nort', 'peeras', 'rmout', 'rmin', 'rt', 'loop']);
      if (x && x.code === 'rt') why = `route-target 對不上：${o.name} 匯出的是 ${src.exp.join('、')}，${d.name} 的 VNI ${vni} 匯入的是 ${mine.imp.join('、')}。auto 是「自己的 AS:VNI」，每台 Leaf 的 AS 不一樣時要手動指定同一個值（evpn → vni ${vni} l2 → route-target both <AS:編號>）`;
      else if (x && x.code === 'nort') why = x.stripped ? noRt(state, x.stripped) : `路由送到 ${name(state, x.at)} 的時候沒有帶 route-target`;
      else if (x) why = WHY[x.code](state, x);
      else {
        const mineNb = (d.bgp.neighbors || []).filter((n) => n.evpn), est = (d.rt.bgp.peers || []).filter((p) => p.state === 'Established').map((p) => p.ip);
        why = !mineNb.length ? `${d.name} 的 BGP 鄰居底下都沒有 address-family l2vpn evpn：沒有人會把 EVPN 的路由送過來`
          : !mineNb.some((n) => est.includes(n.ip)) ? `${d.name} 的 l2vpn evpn 鄰居都還沒有建立（show bgp l2vpn evpn summary）`
            : !ev.sess.some((s) => s.a === o.id || s.b === o.id) ? `${o.name} 沒有任何建立起來的 l2vpn evpn 鄰居：它的路由送不出來（兩端的 neighbor 底下都要有 address-family l2vpn evpn）`
              : `沒有任何 BGP 鄰居把 ${o.name} 的路由送過來`;
      }
    }
    out.push({ dev: o.id, why });
  }
  return out;
}

/**
 * show bgp l2vpn evpn 用：這台設備的 EVPN 路由表。
 * 回傳 [{ rd, vni（自己的 L2VNI 才有）, routes: [{ type, key, mac, ip, vtep, paths: [{ nh, aspath, best, local, ibgp }] }] }]
 */
export function evpnTable(state, d) {
  const R = d.rt && d.rt.evpn, ev = state.rt && state.rt.evpn;
  if (!R || !ev) return [];
  const blocks = new Map();
  const blk = (rd, vni, l3) => { const k = rd; if (!blocks.has(k)) blocks.set(k, { rd, vni: vni ?? null, routes: [] }); const b = blocks.get(k); if (vni != null) { b.vni = vni; if (l3) b.l3 = true; } return b; };
  const routesOf = (src) => {
    const o = state.devices[src.dev], list = [];
    if (src.l3) return evpnPrefixes(state, o, src.vrf).map((p) => ({ type: 5, net: p.net, bits: p.bits, key: `[5]:[0]:[0]:[${p.bits}]:[${fmtIp(p.net)}]/224` }));
    for (const m of evpnLocalMacs(state, o, src.vlan)) {
      list.push({ type: 2, mac: m.mac, ip: null, key: `[2]:[0]:[0]:[48]:[${dotMac(m.mac)}]:[0]:[0.0.0.0]/216` });
      for (const ip of m.ips) list.push({ type: 2, mac: m.mac, ip, key: `[2]:[0]:[0]:[48]:[${dotMac(m.mac)}]:[32]:[${fmtIp(ip)}]/272` });
    }
    if (src.t3) list.push({ type: 3, vtep: src.ip, key: `[3]:[0]:[32]:[${fmtIp(src.ip)}]/88` });
    return list;
  };
  for (const x of R.vnis) blk(x.rd, x.vni);
  for (const x of R.vrfs) blk(x.rd, x.vni, true);
  for (const src of ev.srcs) {
    const list = routesOf(src);
    if (src.dev === d.id) { for (const r of list) blk(src.rd, src.vni, src.l3).routes.push({ ...r, paths: [{ nh: src.ip, aspath: [], best: true, local: true }] }); continue; }
    const r = recvOf(d, src);
    if (!r) continue;
    const paths = r.paths.map((p, k) => ({ nh: p.nh, aspath: p.aspath, best: k === 0, ibgp: !!p.ibgp, from: p.from }));
    for (const x of list) blk(src.rd).routes.push({ ...x, paths });
    // 匯入之後，在自己那個 VNI 的 RD 底下還會再出現一份
    if (r.imported != null) { const mine = R.vnis.find((y) => y.vni === r.imported); for (const x of list) blk(mine.rd, mine.vni).routes.push({ ...x, paths: [paths[0]], imported: src.rd }); }
    // 匯入 VRF 的除了 Type-5，還有主機的 MAC-IP（Type-2，帶著 L3VNI 與 VRF 的 route-target）
    const hosts = src.l3 && r.into && r.into.length ? evpnHosts(state, state.devices[src.dev], src.vrf).map((x) => ({ type: 2, mac: x.mac, ip: x.net, key: `[2]:[0]:[0]:[48]:[${dotMac(x.mac || '')}]:[32]:[${fmtIp(x.net)}]/272` })) : [];
    for (const name of r.into || []) { const mine = R.vrfs.find((y) => y.name === name); for (const x of [...hosts, ...list]) blk(mine.rd, mine.vni, true).routes.push({ ...x, paths: [paths[0]], imported: src.rd }); }
  }
  const ord = (r) => r.type * 10 + (r.ip != null ? 1 : 0);
  for (const b of blocks.values()) b.routes.sort((a, c) => ord(a) - ord(c) || a.key.localeCompare(c.key));
  return [...blocks.values()].filter((b) => b.routes.length).sort((a, c) => (c.vni != null) - (a.vni != null) || a.rd.localeCompare(c.rd, 'en', { numeric: true }));
}

/** show bgp l2vpn evpn summary 用：每個 l2vpn evpn 的鄰居與收到幾筆路由 */
export function evpnNeighbors(state, d) {
  const out = [], ev = state.rt && state.rt.evpn, R = d.rt && d.rt.evpn;
  if (!d.bgp || !d.rt || !d.rt.bgp) return out;
  for (const n of d.bgp.neighbors.filter((x) => x.evpn)) {
    const p = d.rt.bgp.peers.find((x) => x.ip === n.ip) || { state: 'Idle', why: '', up: 0 };
    const s = ev && ev.sess.find((x) => (x.a === d.id && x.na === n.ip) || (x.b === d.id && x.nb === n.ip));
    let pfx = 0, why = '';
    if (s && R) {
      const o = s.a === d.id ? s.b : s.a;
      for (const src of ev.srcs) {
        const r = R.recv[src.id];
        if (!r || !r.paths.some((x) => x.from === o)) continue;
        pfx += src.l3 ? evpnPrefixes(state, state.devices[src.dev], src.vrf).length : (src.t3 ? 1 : 0) + evpnLocalMacs(state, state.devices[src.dev], src.vlan).reduce((a, m) => a + 1 + m.ips.length, 0);
      }
    } else if (p.state === 'Established') why = '鄰居關係建立了，但對面的 neighbor 底下沒有 address-family l2vpn evpn：這個位址家族沒有協商起來，不會交換 EVPN 的路由';
    out.push({ ip: n.ip, remoteAs: n.remoteAs, state: p.state, why: why || p.why || '', up: p.up || 0, pfx, on: !!s });
  }
  return out;
}

/**
 * 某台 VTEP 的某個 VRF 用 EVPN 發布出去的網段（Type-5）：[{ net, bits, how: 'direct' | 'static' | 'network' }]
 * 照 router bgp → vrf <名稱> → address-family ipv4 unicast 底下的設定：redistribute direct / static（要有 route-map 放行）、network（路由表裡要有一模一樣的）。
 * 主機路由（Type-2 的 MAC-IP 帶著 VRF 的 route-target）另外由 evpnHosts 算
 */
export function evpnPrefixes(state, d, vrf) {
  const a = ((d.bgp || {}).vrfAf || {})[vrf], out = [];
  const add = (net, bits, how) => { if (!out.some((x) => x.net === net && x.bits === bits)) out.push({ net, bits, how }); };
  const mine = (d.rt.routes || []).filter((r) => !r.bad && (r.vrf || '') === vrf && !r.vx3);
  if (a) {
    for (const r of mine) {
      if (r.type === 'C' && a.conn && rmRoute(d, a.connRm, r)) add(r.net, r.bits, 'direct');
      else if (r.type === 'S' && a.static && rmRoute(d, a.staticRm, r)) add(r.net, r.bits, 'static');
    }
    for (const c of a.nets || []) { const [ip, b] = c.split('/'), net = parseIp(ip), bits = +b; if (mine.some((r) => r.net === net && r.bits === bits)) add(net, bits, 'network'); }
  }
  return out.sort((p, q) => (p.net >>> 0) - (q.net >>> 0) || p.bits - q.bits);
}

/**
 * 主機路由：VRF 裡、有 L2VNI 的 VLAN 介面底下「接在這台本地的埠上」的主機（不是經過 VXLAN 學到的）。
 * Type-2 的 MAC-IP 路由同時帶著 L2VNI 與 VRF 的 L3VNI 與 route-target（symmetric IRB），別台的 VRF 收到就放一筆 /32，
 * 直接送到主機所在的那台 VTEP，不必先送到發布整個網段 (Type-5) 的任何一台再橋接過去。回傳 [{ net, bits: 32, how: 'host', mac }]
 * 同一次計算裡記在 d.rt.evpn.hosts，每台 VTEP 收到時不必再走一次第二層
 */
export function evpnHosts(state, d, vrf) {
  const R = d.rt && d.rt.evpn, memo = R && (R.hosts || (R.hosts = {}));
  if (memo && memo[vrf]) return memo[vrf];
  const out = [], vnis = new Set(((d.rt && d.rt.nve && d.rt.nve.vnis) || []).filter((x) => x.up && !x.l3).map((x) => x.vlan));
  for (const i of d.ifaces) {
    if (i.bind.t !== 'svi' || (i.vrf || '') !== vrf || !vnis.has(i.bind.vlan) || !i.rt || i.rt.ip == null || !i.rt.bits) continue;
    for (const e of l2Explore(state, d.id, i)) {
      if (e.dev === d.id || (e.path || []).some((h) => h.vx)) continue; // 經過 VXLAN 的是別台的本地主機
      const ip = e.iface && e.iface.rt && e.iface.rt.ip;
      if (ip == null || netOf(ip, i.rt.bits) !== netOf(i.rt.ip, i.rt.bits) || out.some((x) => x.net === ip)) continue;
      out.push({ net: ip, bits: 32, how: 'host', mac: e.iface.rt.mac || null });
    }
  }
  if (memo) memo[vrf] = out;
  return out;
}

/** 這台 VTEP 要放進各個 VRF 的 EVPN 路由（還沒確認 underlay 到不到得了下一站）：[{ vrf, net, bits, how, nh, nhBy, ibgp, aspath, src }] */
export function evpnVrfRoutes(state, d) {
  const out = [], R = d.rt && d.rt.evpn, ev = state.rt && state.rt.evpn;
  if (!R || !ev || !R.vrfs.length) return out;
  for (const src of ev.srcs) {
    if (!src.l3 || src.dev === d.id) continue;
    const r = R.recv[src.id];
    if (!r || !r.into.length) continue;
    const p = r.paths[0], o = state.devices[src.dev];
    for (const pf of [...evpnPrefixes(state, o, src.vrf), ...evpnHosts(state, o, src.vrf)]) for (const v of r.into) out.push({ vrf: v, net: pf.net, bits: pf.bits, how: pf.how, nh: p.nh, nhBy: p.nhBy || null, ms: p.ms || null, ibgp: !!p.ibgp, aspath: p.aspath, src });
  }
  return out;
}

/** 某個 VRF 裡沒有往 ip 的路由：是哪一台的哪個 VRF 有這個網段、為什麼沒有進來（給轉送失敗的訊息用）。找不到原因回傳 null */
export function evpnVrfWhy(state, d, vrf, ip) {
  const R = d.rt && d.rt.evpn, ev = state.rt && state.rt.evpn, V = R && R.vrfs.find((x) => x.name === vrf);
  if (!ev || !V) return null;
  // 同一台上的另一個 VRF：分開的路由表，就算在同一台交換器上也不互通
  const here = (d.rt.routes || []).find((r) => !r.bad && !r.vx3 && r.vrf && r.vrf !== vrf && r.type === 'C' && netOf(ip, r.bits) === r.net);
  if (here) return `${d.name} 的 VRF ${vrf} 裡沒有往 ${fmtIp(ip)} 的路由：${fmtIp(here.net)}/${here.bits} 在同一台的 VRF ${here.vrf} 裡。每個 VRF 是各自獨立的路由表，在同一台交換器上也互相看不到`;
  for (const o of Object.values(state.devices)) {
    if (o.id === d.id || !alive(state, o) || !o.rt || !o.rt.evpn) continue;
    for (const ov of o.rt.evpn.vrfs) {
      const has = (o.rt.routes || []).find((r) => !r.bad && !r.vx3 && (r.vrf || '') === ov.name && (r.type === 'C' || r.type === 'S') && r.bits > 0 && netOf(ip, r.bits) === r.net);
      if (!has) continue;
      const where = `${fmtIp(has.net)}/${has.bits} 在 ${o.name} 的 VRF ${ov.name} 裡`;
      if (!V.up) return `${d.name} 的 VRF ${vrf} 裡沒有往 ${fmtIp(ip)} 的路由（${where}）：${d.name} 這個 VRF 的 L3VNI ${V.vni} 沒有起來 —— ${V.why}`;
      if (!ov.up) return `${d.name} 的 VRF ${vrf} 裡沒有往 ${fmtIp(ip)} 的路由（${where}）：${o.name} 那個 VRF 的 L3VNI ${ov.vni} 沒有起來 —— ${ov.why}`;
      const pf = evpnPrefixes(state, o, ov.name).find((p) => netOf(ip, p.bits) === p.net);
      if (!pf) return `${d.name} 的 VRF ${vrf} 裡沒有往 ${fmtIp(ip)} 的路由（${where}）：${o.name} 沒有把它發布出去（router bgp → vrf ${ov.name} → address-family ipv4 unicast → redistribute direct route-map <名稱>，route-map 要存在而且放行）`;
      const src = ev.srcs.find((x) => x.l3 && x.dev === o.id && x.vrf === ov.name), r = src && recvOf(d, src);
      if (r && r.into.includes(vrf)) continue;
      if (r && !r.paths[0].rts.length) return `${d.name} 的 VRF ${vrf} 裡沒有往 ${fmtIp(ip)} 的路由（${where}）：路由送到的時候沒有帶 route-target（鄰居底下要 send-community extended）`;
      if (r || (ev.drops[src.id] || []).some((x) => x.at === d.id && x.code === 'rt')) return `${d.name} 的 VRF ${vrf} 裡沒有往 ${fmtIp(ip)} 的路由：${where}，它帶的 route-target 是 ${src.exp.join('、')}，而 ${vrf} 匯入的只有 ${V.imp.join('、')}。沒有匯入，就等於看不到那個 VRF 的網段`;
      return `${d.name} 的 VRF ${vrf} 裡沒有往 ${fmtIp(ip)} 的路由（${where}）：${o.name} 的 EVPN 路由沒有送到這台（show bgp l2vpn evpn summary）`;
    }
  }
  return null;
}
