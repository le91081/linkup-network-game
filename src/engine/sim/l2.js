// 第二層：VLAN 與 Trunk 的標籤、廣播網域的探索、MAC 位址表、ARP 快取
// （從 sim.js 拆出來的一部分；其他程式一律從 engine/sim.js 引入，不直接引入這裡）
import { vpcBlocks, esBlocks } from '../vpc.js';
import { pinnedUplink } from '../virt.js';
import { fmtIp, parseIp, parseVlanList } from '../ip.js';
import { spanDest } from '../wire.js';
import { DROP, bridgeKey, isTrunk, isVlanSw, macList, phoneEgress, phoneIngress } from './core.js';
import { staticMac, camFull, camSize, bogusMacs, stormLimit } from '../l2sec.js';
import { linkInfo } from '../model.js';
import { greExplore } from './gre.js';
import { evpnMacPort, evpnMacs } from '../evpn.js';
import { msUp, msSide } from '../nxmsite.js';

// ───────────────────────────── L2 ─────────────────────────────

export const isBridgePort = (dev, pid) => !!(dev.sw && dev.sw.ports[pid] && dev.sw.ports[pid].mode !== 'routed');

export function ifaceActive(dev, i) {
  if (dev.ont && dev.ont.bridge) return false; // 光纖數據機在橋接模式：沒有自己的 IP
  const b = i.bind;
  if (b.t === 'port' || b.t === 'sub') return dev.ports.some((p) => p.id === b.port) && !isBridgePort(dev, b.port);
  if (b.t === 'svi') return isVlanSw(dev) && dev.sw.vlans.some((v) => v.id === b.vlan);
  return true;
}

export function vlanAllowed(pc, v) {
  const l = parseVlanList(pc.allowed);
  return l == null || l.includes(v);
}
export const vlanExists = (dev, v) => dev.sw.vlans.some((x) => x.id === v);
export const psAllowed = (pc, mac) => macList(pc.ps.macs).includes(mac) || macList(pc.ps.stickyMacs).includes(mac);
/** 這個 MAC 能不能從這個埠進來：Port Security 的安全位址（執行期算好的，包括動態學到的） */
const psOk = (dev, pid, pc, mac) => { const r = dev.rt.psec && dev.rt.psec[pid]; return r ? r.allowed.has(mac) : psAllowed(pc, mac); };
/** Private VLAN：VLAN 的種類（primary / isolated / community），不是就回傳 null */
export const pvType = (dev, v) => { const x = dev.sw && dev.sw.vlans.find((y) => y.id === +v); return (x && x.pvlan) || null; };
/** secondary VLAN 屬於哪一個 primary */
export const pvPrimaryOf = (dev, sec) => { const p = dev.sw.vlans.find((y) => y.pvlan === 'primary' && (y.assoc || []).includes(+sec)); return p ? p.id : null; };

function portUsable(d, pid) {
  if (d.sw.ports[pid].shut || (d.rt.err && d.rt.err[pid])) return false;
  if (d.sw.span && spanDest(d, pid)) return false; // SPAN 的目的埠只送出鏡像的訊框，不轉送一般流量
  if (d.rt.wait && d.rt.wait[pid] > 0) return false; // 還在 STP 的 listening / learning，不轉送資料
  if (d.rt.unauth && d.rt.unauth[pid]) return false; // 802.1X 尚未通過驗證
  if (d.rt.macsecDrop && d.rt.macsecDrop[pid]) return false; // MACsec 的 MKA 沒有建立：must-secure，資料一律丟掉
  const l = d.rt.lag && d.rt.lag[pid];
  return !l || (l.state === 'bundled' && l.carrier);
}
const stpBlocked = (d, pid, v) => !!(d.rt.stp && d.rt.stp.blocked.has(pid + '|' + v));
/** 傳統 STP 正在把這個埠從備援改成轉送（等 max age、listening、learning）：記下來，連不上的時候說得出原因 */
const stpvNote = (d, pid, v, notes) => { const t = d.rt.stp && d.rt.stp.trans && d.rt.stp.trans[pid + '|' + v]; if (t) notes.stpv ||= { dev: d.id, pid, v, left: t.left, phase: t.phase }; };

/** 訊框從某埠進入交換器 → 回傳內部 VLAN 鍵值，或 DROP */
function ingressKey(dev, pid, tag, mac, notes) {
  const sw = dev.sw, pc = sw.ports[pid];
  if (dev.rt.unauth && dev.rt.unauth[pid]) { notes.dot1x = `${dev.name} 的 ${pid}：${dev.rt.unauth[pid]}`; return DROP; }
  if (dev.rt.macsecDrop && dev.rt.macsecDrop[pid]) { notes.macsec = dev.rt.macsecDrop[pid]; return DROP; }
  if (dev.rt.wait && dev.rt.wait[pid] > 0) { notes.stp ||= { dev: dev.id, pid, left: dev.rt.wait[pid] }; return DROP; }
  if (sw.span && spanDest(dev, pid)) { notes.span ||= { dev: dev.id, pid }; return DROP; }
  if (!portUsable(dev, pid)) return DROP;
  if (sw.mode === 'phone') return phoneIngress(dev, pid, tag);
  if (sw.mode !== 'vlan') return tag == null ? 'u' : tag;
  if (pc.ps && pc.ps.on && mac && !psOk(dev, pid, pc, mac)) { notes.ps = `${dev.name} 的 ${pid}`; return DROP; }
  let v;
  if (pc.mode === 'pvlan-host' || pc.mode === 'pvlan-promisc') {
    // Private VLAN：host 埠進來的算在 secondary VLAN，promiscuous 埠進來的算在 primary VLAN
    if (tag != null && tag !== 0) return DROP;
    const h = pc.pvHost || {}, m = pc.pvMap || {};
    v = pc.mode === 'pvlan-host' ? +h.secondary : +m.primary;
    if (pc.mode === 'pvlan-host' && (pvPrimaryOf(dev, v) !== +h.primary || !pvType(dev, v))) return DROP;
    if (pc.mode === 'pvlan-promisc' && pvType(dev, v) !== 'primary') return DROP;
  } else if (isTrunk(dev, pid)) {
    if (tag == null && !pc.native) return DROP; // 沒有 native VLAN 的 trunk（Junos 預設）：不帶標籤的訊框直接丟掉
    v = tag == null ? pc.native : tag;
    if (!vlanAllowed(pc, v)) return DROP;
  } else if (tag != null && tag !== 0) {
    // Access 埠只收不帶標籤的訊框；設了 Voice VLAN 的埠另外收帶著語音 VLAN 標籤的訊框（IP 電話送的）。
    // 標籤剛好是這個埠的 Access VLAN 的訊框，Catalyst 也照收（雙重標籤攻擊就是利用這一點：外層的標籤被拿掉，裡面那層留著）
    if (tag === pc.vlan) v = pc.vlan;
    else if (!pc.voice || tag !== pc.voice) return DROP;
    else v = pc.voice;
  } else {
    v = pc.vlan; // 不帶標籤，或只帶優先權的 802.1p 標籤 (VLAN 0)
  }
  if (!vlanExists(dev, v)) return DROP;
  if (stpBlocked(dev, pid, v)) { stpvNote(dev, pid, v, notes); return DROP; }
  // mac address-table static … drop：這個 MAC 送來的訊框直接丟掉
  if (mac) { const st = staticMac(dev, v, mac); if (st && st.drop) { notes.drop ||= `${dev.name}（mac address-table static ${mac} vlan ${v} drop）`; return DROP; } }
  return v;
}

/** 內部 VLAN 的訊框要從某埠送出 → 回傳線上的 tag（null = untagged），或 DROP */
function egressTag(dev, pid, key) {
  const sw = dev.sw, pc = sw.ports[pid];
  if (!portUsable(dev, pid)) return DROP;
  if (sw.mode === 'phone') return phoneEgress(dev, pid, key);
  if (sw.mode !== 'vlan') return key === 'u' ? null : key;
  if (stpBlocked(dev, pid, key)) return DROP;
  if (pc.mode === 'pvlan-host') {
    // host 埠收得到：primary VLAN（從 promiscuous 埠或 SVI 來的）、自己的 community；isolated 的彼此收不到
    const h = pc.pvHost || {};
    if (+key === +h.primary && pvPrimaryOf(dev, h.secondary) === +h.primary) return null;
    if (+key === +h.secondary && pvType(dev, key) === 'community') return null;
    return DROP;
  }
  if (pc.mode === 'pvlan-promisc') {
    const m = pc.pvMap || {};
    return +key === +m.primary || (m.secondaries || []).map(Number).includes(+key) ? null : DROP;
  }
  if (isTrunk(dev, pid)) {
    if (!vlanAllowed(pc, key)) return DROP;
    if (dev.rt.vtp && dev.rt.vtp.pruned && dev.rt.vtp.pruned.has(pid + '|' + key)) return DROP; // VTP pruning：對面沒有人用這個 VLAN
    // vlan dot1q tag native：連 Native VLAN 的訊框也加上標籤送出去
    return key === pc.native && !dev.sw.tagNative ? null : key;
  }
  if (pc.voice && key === pc.voice && key !== pc.vlan) return key; // 語音 VLAN 帶著標籤送給電話
  return pc.vlan === key ? null : DROP;
}

export const wifiHop = (from, to) => ({ wifi: true, cable: null, from, to, fromPort: null, toPort: null, tag: null });

/**
 * 從某個 L3 介面出發，找出同一個廣播網域內所有可到達的 L3 介面。
 * 回傳陣列 [{ dev, iface, path }]；另外帶有 .storm（偵測到迴圈）與 .ps（被 Port Security 擋下）兩個屬性。
 */
export function l2Explore(state, devId, iface, opts = {}) {
  const rt = state.rt, links = rt.links;
  const out = [];
  const seen = new Set();
  const queue = [];
  const dev = state.devices[devId];
  // opts.from = { dev, key }：不從介面出發，直接從某台交換器的某個 VLAN 開始泛洪（hostDomain 用，沒有來源 MAC）
  if (!opts.from) {
    if (!ifaceActive(dev, iface) || rt.off[devId] || (state.down || {})[devId]) return out;
    if (iface.bind.t === 'gre') return iface.rt && iface.rt.link ? greExplore(state, devId, iface, opts.family) : out; // Tunnel：對面是哪幾台路由器由 GRE / NHRP 決定
  }
  // opts.mac：用別的來源 MAC 送（macof 亂造的 MAC）；opts.trace：記下走過的交換器 (out.sws) 與每一段線路 (out.links)
  const mac = opts.from ? null : opts.mac || (iface.rt && iface.rt.mac);
  if (opts.trace) { out.sws = []; out.links = []; }

  // inner：雙重標籤的訊框裡面那一層標籤（外層被拿掉之後才看得到）
  const emit = (d, pid, tag, path, inner) => {
    const l = links[d.id + ':' + pid];
    if (l && rt.deaf && rt.deaf.has(l.dev + ':' + l.port)) return; // 單向的光纖：對面收不到
    if (l) queue.push({ from: d.id, fromPort: pid, to: l.dev, toPort: l.port, cable: l.cable, tag, path, inner });
  };
  const flood = (d, key, exceptPort, path, viaWifi, inner) => {
    // 虛擬化主機的 vSwitch（NIC teaming）：上行收到的不從別的上行送出去；虛擬埠送出去的只走它固定的那一張上行。
    // 從上行收到的廣播只交給「固定走這張上行」的虛擬埠與 vmk0（ESXi 的 reverse filter，不然兩張上行各收一份會重複）
    const hv = d.kind === 'hypervisor', upIn = hv && exceptPort && d.ports.some((p) => p.id === exceptPort && p.media !== 'virt');
    const ih = hv && d.vsw && d.vsw.teaming === 'iphash'; // IP hash：上行是一條 EtherChannel，交給 Port-channel 的邏輯
    const pin = hv && !upIn && !ih ? pinnedUplink(state, d, exceptPort || (iface && /^vmk\d+$/.test(iface.id) && dev === d ? iface.id : 'vmk0')) : null;
    const mine = (vport) => !upIn || ih || pinnedUplink(state, d, vport) === exceptPort;
    const k = d.id + '|' + key + (inner != null ? '|' + inner : '') + (upIn ? '|' + exceptPort : '');
    if (seen.has(k)) { out.storm = d.id; return; } // 同一個網段被走到第二次 = 有迴圈
    seen.add(k);
    if (out.sws) out.sws.push({ dev: d.id, key, port: exceptPort });
    // switchport protected：從 protected 埠進來的訊框，不會送往同一台交換器的其他 protected 埠
    const prot = exceptPort && d.sw.ports[exceptPort] && d.sw.ports[exceptPort].protected;
    if (inner == null) {
      for (const i of d.ifaces) {
        if (i === iface || (hv && /^vmk\d+$/.test(i.id) && !mine(i.id))) continue;
        // anycast gateway：從 VXLAN 進來的訊框不交給這個 VLAN 介面（每台 Leaf 都有一樣的閘道，只有主機接著的那一台回答）
        if (exceptPort === 'nve' && i.anycast && d.anycastMac && i.bind.t === 'svi') continue;
        const pvSvi = i.bind.t === 'svi' && d.sw.mode === 'vlan' && (i.pvMap || []).map(Number).includes(+key) && pvPrimaryOf(d, key) === i.bind.vlan;
        if ((i.bind.t === 'svi' && d.sw.mode === 'vlan' && i.bind.vlan === key) || pvSvi || (i.bind.t === 'bridge' && key === bridgeKey(d))) {
          out.push({ dev: d.id, iface: i, path });
        }
      }
      for (const c of rt.clients[d.id] || []) {
        if (c.key !== key || c.iface === iface) continue;
        if (viaWifi && (viaWifi.isolate || c.isolate)) continue; // 用戶端隔離
        out.push({ dev: c.dev, iface: c.iface, path: [...path, ...(c.back || [wifiHop(d.id, c.dev)])] });
      }
    }
    for (const pid of Object.keys(d.sw.ports)) {
      if (pid === exceptPort || !isBridgePort(d, pid)) continue;
      if (prot && d.sw.ports[pid].protected) continue;
      if (d.rt.vpc && vpcBlocks(state, d, exceptPort, pid)) continue; // vPC：從 peer-link 收到的不從兩邊都有的 vPC 埠送出去
      if (exceptPort === 'nve' && d.esiMh && esBlocks(state, d, pid, ((path[path.length - 1] || {}).vx || { a: {} }).a.dev)) continue; // ESI：只有 DF 把 VXLAN 收到的廣播送進 ES
      if (hv && (d.ports.some((p) => p.id === pid && p.media !== 'virt') ? upIn || (!ih && pid !== pin) : !mine(pid))) continue;
      if (d.rt.wait && d.rt.wait[pid] > 0 && links[d.id + ':' + pid]) { out.stp ||= { dev: d.id, pid, left: d.rt.wait[pid] }; continue; }
      stpvNote(d, pid, key, out);
      const t = egressTag(d, pid, key);
      if (t === DROP) continue;
      // 雙重標籤：交換器送出去時只處理外層（Native VLAN 不加標籤），裡面那層原封不動，對面看到的就是裡面那層
      if (inner != null && t == null) emit(d, pid, inner, path);
      else emit(d, pid, t, path, inner);
    }
    // VXLAN：這個 VLAN 對應到一個 VNI → 訊框包進 UDP，經過 underlay 送給每一台對端的 VTEP，從那邊對應的 VLAN 繼續泛洪。
    // 從 NVE 收進來的不再送回 NVE（split horizon）；underlay 的每一段帶著 vx 與 over（外層多出來的 50 位元組）
    // multi-site 的 Border Gateway：從 NVE 收進來的要轉往「另一邊」（fabric ↔ 其他站點），同一邊不送回去；
    // 跨站點的那一邊只送 multisite ingress-replication 的 VNI。同一台 VTEP 有兩個位址（PIP、VIP）的話只送一份
    const ms = msUp(d), fromNve = exceptPort === 'nve';
    const vn = inner == null && (!fromNve || ms) && d.rt.nve && d.rt.nve.up ? d.rt.nve.vnis.find((x) => x.up && x.vlan === key) : null;
    if (vn) {
      const mem = ms ? (d.nve.members || []).find((m) => +m.vni === vn.vni) : null;
      const inSide = fromNve ? msSide(state, d, ((path[path.length - 1] || {}).vx || { a: {} }).a.dev) : null;
      const sent = new Set();
      // 同一台 BGW 的 PIP 與 VIP 都是對端時，用 VIP（其他站點的流量都是往 VIP 送）
      const isVip = (p) => { const o = p.dev && msUp(state.devices[p.dev]); return o && o.vip === p.ip ? 1 : 0; };
      const peers = vn.peers.some(isVip) ? [...vn.peers].sort((p, q) => isVip(q) - isVip(p)) : vn.peers;
      for (const p of peers) {
        const R = p.up ? state.devices[p.dev] : null;
        if (!R || !p.hops.length || sent.has(R.id)) continue;
        let srcIp = d.rt.nve.ip;
        if (ms) {
          const side = msSide(state, d, R.id);
          if (fromNve && side === inSide) continue;
          if ((side === 'dci' || inSide === 'dci') && !(mem && mem.msIr)) continue;
          if (side === 'dci' || inSide === 'dci') srcIp = ms.vip; // 跨站點的封包，外層的來源是 BGW 的 VIP
        }
        sent.add(R.id);
        const vx = { vni: vn.vni, a: { dev: d.id, ip: srcIp, key }, b: { dev: R.id, ip: p.ip, key: p.rvlan } };
        flood(R, p.rvlan, 'nve', [...path, ...p.hops.map((h) => ({ cable: h.cable, from: h.from, fromPort: h.fromPort, to: h.to, toPort: h.toPort, tag: null, vx, over: 50 }))], null, null);
      }
    }
    // Wi-Fi mesh 的無線回程：像一條看不見的 Trunk，把訊框（連同 VLAN）原封不動帶到相鄰的基地台
    for (const nb of (rt.meshNb && rt.meshNb[d.id]) || []) {
      if (exceptPort === 'mesh:' + nb || !state.devices[nb]) continue;
      flood(state.devices[nb], key, 'mesh:' + d.id, [...path, { ...wifiHop(d.id, nb), mesh: true }], null, inner);
    }
  };

  const b = iface ? iface.bind : {};
  if (opts.from) flood(opts.from.dev, opts.from.key, null, []);
  else if (b.t === 'port') emit(dev, b.port, null, []);
  else if (b.t === 'sub' && b.outer != null) emit(dev, b.port, b.outer, [], b.vlan); // 攻擊工具：外層 b.outer、裡面 b.vlan
  else if (b.t === 'sub') emit(dev, b.port, b.vlan, []);
  else if (b.t === 'svi') flood(dev, b.vlan, null, []);
  else if (b.t === 'bridge') flood(dev, bridgeKey(dev), null, []);
  else if (b.t === 'wlan') {
    const a = iface.rt.assoc;
    if (a) flood(state.devices[a.via || a.ap], a.key, null, a.path || [wifiHop(devId, a.ap)], a);
  }

  // 用索引往前走，不用 shift()（大的廣播網域裡 shift 每次都要搬整個陣列）
  for (let qi = 0; qi < queue.length; qi++) {
    const q = queue[qi];
    const d = state.devices[q.to];
    const path = [...q.path, { cable: q.cable, from: q.from, fromPort: q.fromPort, to: q.to, toPort: q.toPort, tag: q.tag, ...(q.inner != null ? { inner: q.inner } : {}) }];
    if (out.links) out.links.push({ cable: q.cable, from: q.from, fromPort: q.fromPort, to: q.to, toPort: q.toPort, tag: q.tag });
    if (isBridgePort(d, q.toPort)) {
      const key = ingressKey(d, q.toPort, q.tag, mac, out);
      if (key !== DROP) flood(d, key, q.toPort, path, null, q.inner);
    } else if (q.inner == null) {
      // 還帶著兩層標籤的訊框，路由器與主機都不認得
      const i = d.ifaces.find((x) =>
        q.tag == null
          ? x.bind.t === 'port' && x.bind.port === q.toPort
          : x.bind.t === 'sub' && x.bind.port === q.toPort && x.bind.vlan === q.tag && x.bind.outer == null,
      );
      if (i && i !== iface) out.push({ dev: d.id, iface: i, path });
    }
  }
  return out;
}

// 端點的 path 用到才組出來（DHCP 只看得到伺服器那幾條路，其他幾百個端點只用到 dev 與 iface）
class HostEp {
  constructor(e, first) { this.dev = e.dev; this.iface = e.iface; this.rest = e.path; this.first = first; }
  get path() { return [this.first, ...this.rest]; }
}

/**
 * 一般的主機接在交換器的 Access 埠：它的廣播網域 = 那台交換器的那個 VLAN 往外泛洪（除了它自己那個埠）。
 * 同一台交換器、同一個 VLAN 的主機共用一次泛洪的結果（DHCP 用戶端很多時，不用每一台都把整個網域走一遍）。
 * 結果和 l2Explore 一樣：[{ dev, iface, path }]，path 的第一段是主機到交換器。
 * 會依來源 MAC 或進來的埠而不同的情況（Port Security、靜態丟棄的 MAC、protected / PVLAN / Trunk、vPC、
 * 單向光纖、還在等 STP、迴圈…）一律回傳 null，交給 l2Explore 照常走。
 * 只在 state.rt.l2fast 開著的時候用（計算 DHCP 的那一段：這段期間拓撲不會變）
 */
export function hostDomain(state, d, i) {
  const rt = state.rt, b = i.bind;
  if (!rt.l2fast || b.t !== 'port' || d.sw || d.kind === 'hypervisor' || rt.off[d.id] || (state.down || {})[d.id] || !ifaceActive(d, i)) return null;
  if (rt.macSens == null) {
    rt.macSens = Object.values(state.devices).some((x) => x.sw && (((x.sw.staticMacs || []).some((e) => e.drop)) || Object.values(x.sw.ports).some((p) => p.ps && p.ps.on)));
  }
  if (rt.macSens) return null;
  const l = rt.links[d.id + ':' + b.port];
  if (!l) return null;
  const S = state.devices[l.dev], Q = l.port;
  if (!S.sw || S.sw.mode !== 'vlan' || S.kind === 'hypervisor' || S.rt.vpc || !isBridgePort(S, Q)) return null;
  if (rt.deaf && rt.deaf.has(S.id + ':' + Q)) return null;
  const pc = S.sw.ports[Q];
  if (pc.protected || isTrunk(S, Q) || /^pvlan/.test(pc.mode || '')) return null;
  const notes = {}, v = ingressKey(S, Q, null, i.rt.mac, notes);
  if (v === DROP || Object.keys(notes).length) return null;
  const cache = (rt.l2dom ||= {}), k = S.id + '|' + v;
  const all = (cache[k] ||= l2Explore(state, S.id, null, { from: { dev: S, key: v } }));
  if (all.storm || all.stp || all.span || all.dot1x || all.ps || all.drop) return null;
  const first = { cable: l.cable, from: d.id, fromPort: b.port, to: S.id, toPort: Q, tag: null };
  const out = [];
  for (const e of all) {
    const h0 = e.path[0];
    if (h0 && h0.from === S.id && h0.fromPort === Q) continue; // 從自己那個埠回來的（就是自己）
    out.push(new HostEp(e, first));
  }
  return out;
}

/** 某個交換器連接埠後面看得到的 MAC 位址（給 MAC 位址表與 Port Security 用） */
export function macsBehind(state, d, pid) {
  const res = [], seen = new Set([d.id]);
  const start = state.rt.links[d.id + ':' + pid];
  if (!start) return res;
  const q = [start];
  while (q.length) {
    const l = q.shift();
    const x = state.devices[l.dev];
    if (isBridgePort(x, l.port)) {
      if (seen.has(x.id)) continue;
      seen.add(x.id);
      for (const i of x.ifaces) if ((i.bind.t === 'svi' || i.bind.t === 'bridge') && i.rt.ip != null) res.push({ mac: i.rt.mac, dev: x.id });
      for (const c of state.rt.clients[x.id] || []) res.push({ mac: c.iface.rt.mac, dev: c.dev });
      for (const p of Object.keys(x.sw.ports)) {
        if (p === l.port || !isBridgePort(x, p)) continue;
        const n = state.rt.links[x.id + ':' + p];
        if (n) q.push(n);
      }
    } else {
      const i = x.ifaces.find((y) => (y.bind.t === 'port' || y.bind.t === 'sub') && y.bind.port === l.port);
      if (i) res.push({ mac: i.rt.mac, dev: x.id });
    }
  }
  return res.filter((m, n) => res.findIndex((y) => y.mac === m.mac) === n);
}

// ── MAC 位址表 ──
// 交換器從收到的訊框學到「這個來源 MAC 在哪個埠」，一段時間沒有再看到就忘記。
// 表是空的並不代表不通：不認得的目的 MAC 會被送往整個 VLAN（泛洪），對方一回覆就學起來了。
export const MAC_AGE = 300;
export const macAgeOf = (d) => (d.sw && +d.sw.macAge > 0 ? +d.sw.macAge : MAC_AGE);
export const learns = (d) => !!d && !!d.sw && d.sw.mode !== 'hub'; // Hub 不看位址，什麼都不學

/** 同一個邏輯埠：同一個埠，或同一條 EtherChannel 的成員 */
export const sameLag = (d, a, b) => a === b || (!!d.sw && +((d.sw.ports[a] || {}).lag) > 0 && +(d.sw.ports[a] || {}).lag === +((d.sw.ports[b] || {}).lag));
const FLAP_WIN = 60; // 一分鐘內同一個 MAC 換了埠又換回去：在兩個埠之間跳 (MAC flapping)
const flapPort = (d, p) => p !== 'wlan' && !/^nve/.test(String(p)) && !!d.ports.some((x) => x.id === p);

function macLearn(state, d, key, mac, port) {
  if (!learns(d) || !mac) return;
  if (d.sw && d.sw.mode === 'vlan' && staticMac(d, key === 'u' ? 1 : key, mac)) return; // 靜態的項目不會被動態學習蓋掉（MAC 偽造也搬不走它）
  const tbl = (state.dyn.mac[d.id] ||= {}), k = key + '|' + mac;
  // 表被 MAC flooding 塞滿了：已經在表裡的照樣更新時間，新的 MAC 學不進來
  if (!tbl[k] && camFull(state, d, macAgeOf(d))) return;
  const old = tbl[k], now = state.clock, e = { port, t: now };
  if (old && old.mv) e.mv = old.mv;
  if (old && old.port !== port && now - old.t < macAgeOf(d) && !sameLag(d, old.port, port) && flapPort(d, old.port) && flapPort(d, port)
    && d.kind !== 'hypervisor' && mac !== d.anycastMac) {
    // 同一個來源 MAC 從另一個埠進來：表改指到新的埠。短時間內來回換 = 兩張網卡用同一個 MAC、有迴圈，或同一組 FHRP 有兩台都當 Active
    const n = old.mv && now - old.mv.t < FLAP_WIN ? old.mv.n + 1 : 1;
    e.mv = { from: old.port, t: now, n };
    if (n >= 2) { const f = ((state.dyn.flap ||= {})[d.id] ||= {}); f[k] = { a: old.port, b: port, t: now, n, ...(f[k] && f[k].logged != null ? { logged: f[k].logged } : {}) }; }
  }
  tbl[k] = e;
}

/**
 * 同一個廣播網域裡另一張網卡用了同一個 MAC（ip link set … address 改的）：訊框送到誰那裡，由兩條路分岔的那台交換器的 MAC 位址表決定
 * （表裡記的是「最後一次從哪個埠收到這個來源 MAC」）。回傳 { twin, sw, e }：這個訊框會被送到 twin 那裡；送得到原本的對象就回傳 null
 */
export function macTwin(state, dev, outIf, eps, tgt, tmac) {
  if (!tgt || !tgt.path || !tgt.path.length || tgt.path.some((h) => h.vx || h.wifi)) return null;
  const twin = eps.find((x) => x.iface !== tgt.iface && x.iface.rt && x.iface.rt.mac === tmac && (x.iface.hwaddr || tgt.iface.hwaddr) && x.path.length && !x.path.some((h) => h.vx || h.wifi));
  if (!twin) return null;
  let k = 0;
  while (k < tgt.path.length && k < twin.path.length && tgt.path[k].cable === twin.path[k].cable && tgt.path[k].to === twin.path[k].to) k++;
  if (k >= tgt.path.length || k >= twin.path.length) return null;
  const sw = state.devices[tgt.path[k].from];
  if (!sw || !learns(sw)) return null; // Hub：兩邊都收得到
  // 分岔的那一台在哪個 VLAN 收到這個訊框（從頭走到這裡，沿路順便學到來源 MAC）
  const key = k === 0 ? (outIf.bind.t === 'svi' ? outIf.bind.vlan : outIf.bind.t === 'bridge' ? bridgeKey(sw) : null) : learnPath(state, tgt.path.slice(0, k), outIf.rt.mac)[k - 1];
  if (key == null) return null;
  const e = macKnown(state, sw, key, tmac);
  return e && sameLag(sw, e.port, twin.path[k].fromPort) && !sameLag(sw, e.port, tgt.path[k].fromPort) ? { twin, sw, e } : null;
}

/**
 * 訊框沿著 path 走到目的 MAC：路上有沒有哪一台交換器的靜態項目（mac address-table static）把這個 MAC 指到別的埠。
 * 靜態的項目不會被學到的蓋掉、也不會過期：訊框只送往它寫的那個埠。回傳 { n（path 的第幾段之前）, sw, port, vlan } 或 null
 */
export function staticStray(state, path, dmac) {
  if (!path.some((h) => { const d = state.devices[h.from]; return d && d.sw && d.sw.staticMacs && d.sw.staticMacs.length; })) return null;
  const keys = learnPath(state, path, null); // 來源 MAC 給 null：只算每一站的 VLAN，不學
  for (let n = 1; n < path.length; n++) {
    const sw = state.devices[path[n].from], key = keys[n - 1];
    if (!sw || !sw.sw || sw.sw.mode !== 'vlan' || key == null || path[n].wifi || path[n].vx) continue;
    const st = staticMac(sw, key === 'u' ? 1 : key, dmac);
    if (st && !st.drop && st.port && !sameLag(sw, st.port, path[n].fromPort)) return { n, sw, port: st.port, vlan: key === 'u' ? 1 : +key };
  }
  return null;
}

export function macKnown(state, d, key, mac) {
  const st = d.sw && d.sw.mode === 'vlan' && staticMac(d, key === 'u' ? 1 : key, mac);
  if (st) return st.drop ? null : { port: st.port, t: state.clock, static: true };
  const e = (state.dyn.mac[d.id] || {})[key + '|' + mac];
  if (e && state.clock - e.t < macAgeOf(d)) return e;
  return evpnMacPort(state, d, key, mac); // BGP EVPN 告知的：這個 MAC 在哪一台 VTEP 後面
}

/**
 * 訊框沿著 path 走：路上每一台交換器都從進來的那個埠學到來源 MAC。回傳訊框在每一站的內部 VLAN。
 * done（Set）：同一個廣播走向很多個目的地時，共用的那幾段只學一次（結果一樣，大的廣播網域快很多）
 */
export function learnPath(state, path, mac, done) {
  const keys = [];
  for (const h of path) {
    if (done) {
      const id = h.wifi ? 'w|' + h.from + '|' + h.to : h.to + '|' + h.toPort + '|' + h.tag + (h.vx ? '|vx' + h.vx.vni + '>' + h.vx.b.dev : '');
      if (done.has(id)) { keys.push(null); continue; }
      done.add(id);
    }
    const d = state.devices[h.to];
    let key = null;
    if (h.wifi) {
      // 無線用戶端 → 基地台：學在無線介面上
      const c = (state.rt.clients[h.to] || []).find((x) => x.dev === h.from);
      if (c) { key = c.key; macLearn(state, d, key, mac, 'wlan'); }
    } else if (h.vx) {
      // VXLAN 的 underlay：中途的設備只看外層，不學裡面的 MAC；拆封裝的那一台把它學在 nve1（括號裡是對端 VTEP 的位址）
      // host-reachability protocol bgp：遠端的 MAC 由 BGP EVPN 告知，不從收到的封包學（也不會學到別台的 anycast gateway MAC）
      if (d && d.sw && h.to === h.vx.b.dev) { key = h.vx.b.key; if (!(d.nve && d.nve.hostBgp)) macLearn(state, d, key, mac, `nve1(${fmtIp(h.vx.a.ip)})`); }
    } else if (d && d.sw && isBridgePort(d, h.toPort)) {
      const k = ingressKey(d, h.toPort, h.tag, null, {});
      if (k !== DROP) { key = k; macLearn(state, d, key, mac, h.toPort); }
    }
    keys.push(key);
  }
  return keys;
}
/** 同一條路反過來走 */
export const reversed = (path) => [...path].reverse().map((h) => ({ ...h, from: h.to, fromPort: h.toPort, to: h.from, toPort: h.fromPort, ...(h.vx ? { vx: { ...h.vx, a: h.vx.b, b: h.vx.a } } : {}) }));

/** 不認得目的 MAC 時，訊框還會被送往哪些埠（進來的埠和原本就要走的埠除外） */
export function floodPorts(state, sw, key, inPort, outPort) {
  const out = [];
  for (const pid of Object.keys(sw.sw.ports)) {
    if (pid === inPort || pid === outPort || !isBridgePort(sw, pid)) continue;
    const l = state.rt.links[sw.id + ':' + pid];
    if (l && egressTag(sw, pid, key) !== DROP) out.push({ cable: l.cable, from: sw.id, to: l.dev });
  }
  return out;
}

/** MAC 位址表目前的內容（過期的不算）。STATIC 是 Port Security 指定的位址 */
export function macRows(state, d) {
  const rows = [];
  const label = (pid) => (pid === 'wlan' ? 'Wi-Fi' : (d.ports.find((p) => p.id === pid) || {}).label || pid);
  const vlan = (k) => (k === 'u' ? 1 : +k);
  if (isVlanSw(d)) {
    for (const [pid, pc] of Object.entries(d.sw.ports)) {
      if (!pc.ps || !pc.ps.on) continue;
      const v = isTrunk(d, pid) ? pc.native : pc.vlan;
      for (const m of macList(pc.ps.macs)) rows.push({ vlan: v, mac: m, port: pid, label: label(pid), type: 'STATIC' });
      for (const m of macList(pc.ps.stickyMacs)) rows.push({ vlan: v, mac: m, port: pid, label: label(pid), type: 'STATIC', sticky: true });
      // 動態學到的安全位址也顯示成 STATIC（和 IOS 一樣）
      for (const m of (((state.dyn && state.dyn.psec) || {})[d.id + ':' + pid] || { dyn: [] }).dyn) if (!rows.some((r) => r.mac === m && r.vlan === v)) rows.push({ vlan: v, mac: m, port: pid, label: label(pid), type: 'STATIC', secure: true });
    }
    for (const e of d.sw.staticMacs || []) rows.push({ vlan: +e.vlan, mac: e.mac, port: e.drop ? 'drop' : e.port, label: e.drop ? 'Drop' : label(e.port), type: 'STATIC' });
  }
  const age = macAgeOf(d);
  for (const [k, e] of Object.entries((state.dyn && state.dyn.mac && state.dyn.mac[d.id]) || {})) {
    const cut = k.indexOf('|'), key = k.slice(0, cut), mac = k.slice(cut + 1), old = state.clock - e.t;
    if (old >= age || rows.some((r) => r.mac === mac && r.vlan === vlan(key))) continue;
    if (d.nve && d.nve.hostBgp && String(e.port).startsWith('nve1(')) continue; // 改用 BGP EVPN 之前從封包學到的：不再算數
    rows.push({ vlan: vlan(key), mac, port: e.port, label: label(e.port), type: 'DYNAMIC', age: Math.floor(old), left: Math.ceil(age - old) });
  }
  // BGP EVPN 告知的遠端 MAC：埠是 nve1(那台 VTEP 的位址)，不會老化（對面收回路由才消失）
  for (const m of evpnMacs(state, d)) {
    if (rows.some((r) => r.mac === m.mac && r.vlan === m.vlan)) continue;
    const port = `nve1(${fmtIp(m.nh)})`;
    rows.push({ vlan: m.vlan, mac: m.mac, port, label: port, type: 'DYNAMIC', evpn: true });
  }
  rows.sort((a, b) => a.vlan - b.vlan || a.label.localeCompare(b.label, 'en', { numeric: true }) || a.mac.localeCompare(b.mac));
  // MAC flooding：表的其他空間全是攻擊工具亂造的位址，學在攻擊者的那個埠
  const full = learns(d) ? camFull(state, d, age) : null;
  if (full) {
    const n = Math.max(0, camSize(d) - rows.length);
    rows.bogus = { n, port: full.port, label: label(full.port), vlan: vlan(full.key), sample: bogusMacs(d.id + full.by, 6) };
  }
  return rows;
}
/** clear mac address-table dynamic */
export function clearMac(state, d) { if (state.dyn && state.dyn.mac) delete state.dyn.mac[d.id]; if (state.dyn && state.dyn.cam) delete state.dyn.cam[d.id]; if (state.dyn) (state.dyn.macClr ||= {})[d.id] = state.clock; }

// ── ARP 快取 ──
/** ARP 項目多久沒用到就會被清掉：個人電腦大約兩分鐘，防火牆五分鐘，路由器與交換器四小時 */
export const arpTtl = (dev) => (dev.kind === 'host' ? 120 : dev.kind === 'firewall' || dev.kind === 'homerouter' ? 300 : 14400);
export const VRRP_MAC = '00:00:5e:00:01:01'; // VRRP 的虛擬 MAC：換手之後主機不需要重新學
/** 虛擬 IP 的 MAC：HSRP 是 0000.0c07.ac<群組>、VRRP 是 0000.5e00.01<群組>（GLBP 每台 AVF 各一個，見 sim/l3.js） */
export const fhrpMac = (v) => {
  const g = (+v.group >= 0 && v.group !== '' && v.group != null ? +v.group : 1) & 255, hx = g.toString(16).padStart(2, '0');
  return v.proto === 'hsrp' ? `00:00:0c:07:ac:${hx}` : `00:00:5e:00:01:${hx}`;
};
export const answerMac = (e, ip) => e.aciMac || (e.iface.rt.ip !== ip && e.iface.vrrp && e.iface.vrrp.on && parseIp(e.iface.vrrp.vip || '') === ip ? fhrpMac(e.iface.vrrp) : e.iface.rt.mac);
export const arpRows = (state, dev) => Object.entries((state.dyn && state.dyn.arp[dev.id]) || {})
  .filter(([, e]) => state.clock - e.t < arpTtl(dev))
  .map(([ip, e]) => ({ ip: +ip, mac: e.mac, age: Math.floor(state.clock - e.t), left: Math.ceil(arpTtl(dev) - (state.clock - e.t)), iface: e.i }));
/**
 * 問了沒有人回答的位址（Linux 的主機）：開始問的 3 秒內是 INCOMPLETE（每秒再問一次），之後是 FAILED。
 * 回傳 [{ ip, state, iface }]
 */
export const arpFailRows = (state, dev) => Object.entries((state.dyn && state.dyn.arpFail && state.dyn.arpFail[dev.id]) || {})
  .map(([ip, e]) => ({ ip: +ip, state: state.clock - e.t < 3 ? 'INCOMPLETE' : 'FAILED', iface: e.i }));
/** ip neigh flush all / clear arp-cache */
export function clearArp(state, dev) { if (state.dyn) { delete state.dyn.arp[dev.id]; if (state.dyn.arpFail) delete state.dyn.arpFail[dev.id]; } }

// ── 攻擊工具與壞掉的網卡 ──
/**
 * macof：每秒送出幾千個來源 MAC 都不一樣的訊框。走得到的每一台交換器都把它們學進表裡，表一滿，新的 MAC 就學不進來，
 * 目的地不在表裡的訊框只能往整個 VLAN 泛洪（攻擊者因此收到別人的流量）。Port Security 會在第一個埠就把它們擋掉。
 * 狂送廣播（中毒的電腦、壞掉的網卡）：整個 VLAN 的每一段線路都被這些廣播佔掉；storm-control 會在進來的埠把超過門檻的丟掉。
 * 要在 STP、Wi-Fi 與介面的連線狀態算好之後才算（要知道訊框走得到哪裡）
 */
export function prepL2Attacks(state) {
  const rt = state.rt, now = state.clock, down = state.down || {};
  const cam = (state.dyn.cam ||= {});
  rt.bcast = {}; rt.storms = [];
  const fresh = new Set(); // 這一輪還在被塞的交換器
  for (const d of Object.values(state.devices)) {
    if (down[d.id] || rt.off[d.id]) { delete cam[d.id]; continue; } // 關機：整張表都沒了
    if (!d.macFlood && !(+d.bcastFlood > 0)) continue;
    const iface = d.ifaces.find((x) => x.bind.t === 'port' && rt.links[d.id + ':' + x.bind.port]);
    if (!iface) continue;
    if (d.macFlood) {
      const e = l2Explore(state, d.id, iface, { mac: 'macof', trace: true });
      for (const w of e.sws) { const x = state.devices[w.dev]; if (learns(x)) { cam[x.id] = { t: now, by: d.id, port: w.port, key: w.key }; fresh.add(x.id); } }
    }
    if (+d.bcastFlood > 0) {
      const li = linkInfo(state, d.id, iface.bind.port), rate = Math.min(+d.bcastFlood, (li && li.speed) || 1000);
      const e = l2Explore(state, d.id, iface, { trace: true });
      // 依走到的順序：每一台交換器送出去的量 = 進來的量，進來的埠有 storm-control 的話先砍到門檻
      const at = { [d.id]: rate };
      let lim = null;
      for (const h of e.links) {
        const inc = at[h.from] ?? 0;
        if (inc <= 0) continue;
        rt.bcast[h.cable + '>' + h.to] = (rt.bcast[h.cable + '>' + h.to] || 0) + inc;
        let r = inc;
        const x = state.devices[h.to], pc = x.sw && x.sw.ports && x.sw.ports[h.toPort];
        if (pc && pc.storm) {
          const sp = (linkInfo(state, x.id, h.toPort) || {}).speed || 1000, L = stormLimit(pc, sp);
          if (L != null && L < r) { r = L; if (lim == null) lim = { dev: x.id, port: h.toPort, mbps: L }; }
        }
        at[h.to] = Math.max(at[h.to] || 0, r);
      }
      rt.storms.push({ dev: d.id, rate, lim });
    }
  }
  for (const k of Object.keys(cam)) {
    const x = state.devices[k];
    if (!x || now - cam[k].t >= macAgeOf(x)) { delete cam[k]; continue; }
    // 學到這些 MAC 的那個埠斷線了（被 err-disabled、shutdown、拔線）：從那個埠學到的項目立刻清掉
    if (cam[k].port && !rt.links[k + ':' + cam[k].port]) { delete cam[k]; continue; }
    // 攻擊已經停了（這一輪沒有再被塞）：亂造的項目老化之後表才會空出來
    if (!fresh.has(k)) rt.pending.push({ at: cam[k].t + macAgeOf(x), dev: k, kind: 'mac', text: `${x.name}：MAC flooding 留下的項目還要等老化（或 clear mac address-table dynamic）` });
  }
}
