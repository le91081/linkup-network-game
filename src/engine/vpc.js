// Nexus 的 vPC (virtual Port Channel)
//
// 兩台 Nexus 各自獨立（兩份設定、兩個控制平面），但對下面的交換器或伺服器來說，是「同一台」LACP 的對端：
// 下面那台的一個 Port-channel，一條接 Nexus-1、一條接 Nexus-2，兩條都在用（沒有 STP 擋掉的線，一台壞了另一條照樣通）。
//
// 設定：d.features.vpc = true（feature vpc）
//   d.vpc = { domain, keepalive: { dst, src, vrf }, prio（role priority，預設 32667，小的當 primary）, peerGw }
//   Port-channel 的成員埠：pc.vpc = 編號（interface port-channel 20 → vpc 20）；兩台之間的 peer-link：pc.peerLink = true
// 運作：
//   peer-link（兩台之間的 Port-channel）要起來，vPC 才會起來；兩台的 vPC 編號要對得上，成員埠的模式、VLAN 要一致（consistency check）
//   peer-keepalive：另一條（通常是管理網路）的心跳，用來分辨「peer-link 斷了」和「對方死了」
//     peer-link 斷了、keepalive 還在：對方還活著，secondary 把自己的 vPC 成員埠全部 suspend，避免兩邊各做各的（split brain）
//     peer-link 和 keepalive 都斷了：當作對方死了，自己繼續轉送（對方其實還活著的話就是 dual-active）
//   從 peer-link 收到的訊框，不會再從「兩邊都有成員」的 vPC 埠送出去（對方已經送過了）：vPC 的防迴圈規則
import { parseIp, sameNet, parseMask } from './ip.js';
import { macOf } from './sim/core.js';
import { memberConf } from './pochan.js';

export const VPC_PRIO = 32667;
export const vpcOn = (d) => !!(d && d.features && d.features.vpc && d.vpc && d.vpc.domain != null && d.vpc.domain !== '');
const peerLinkPorts = (d) => Object.entries(d.sw.ports).filter(([, pc]) => pc.peerLink && +pc.lag > 0).map(([pid]) => pid);
const memberPorts = (d, n) => Object.entries(d.sw.ports).filter(([, pc]) => +pc.vpc === +n && +pc.lag > 0).map(([pid]) => pid);
const sysMac = (d) => macOf(d.id, 'br', d.model);

/** 設定裡的位址在哪個介面上（用設定值，因為這一步比算位址還早）；回傳 { iface, up } */
function ownerOf(state, d, ip) {
  const a = parseIp(ip || '');
  if (a == null) return null;
  const i = d.ifaces.find((x) => parseIp(x.ip || '') === a);
  if (!i) return null;
  const port = i.bind.t === 'port' ? i.bind.port : null;
  const up = port ? !!state.rt.links[d.id + ':' + port] : Object.entries(d.sw.ports).some(([pid, pc]) => state.rt.links[d.id + ':' + pid] && (pc.mode === 'trunk' || +pc.vlan === +i.bind.vlan));
  return { iface: i, up };
}

/** peer-keepalive 沒有寫 source 的時候，用那個 VRF 裡和目的位址同一個網段的介面位址（預設的 VRF management 就是 mgmt0） */
export function kaSrcOf(d) {
  const ka = d.vpc.keepalive || {}, dst = parseIp(ka.dst || '');
  if (ka.src || dst == null) return ka.src || '';
  const vrf = !ka.vrf || ka.vrf === 'default' ? '' : ka.vrf;
  const i = d.ifaces.find((x) => parseIp(x.ip || '') != null && parseIp(x.ip) !== dst && x.mask && sameNet(parseIp(x.ip), dst, parseMask(x.mask)) && (vrf === 'management' ? x.id === 'mgmt0' || x.vrf === 'management' : (x.vrf || '') === vrf && x.id !== 'mgmt0'));
  return i ? i.ip : '';
}

/**
 * 在 Port-channel 協商之前：找出每台 Nexus 的 vPC 對端、peer-link 與 keepalive 的狀態、誰是 primary
 * d.rt.vpc = { peer, domain, role, peerLink, keepalive, why, susp（secondary 把 vPC 暫停了）, bad: { 編號: 不一致的原因 } }
 */
export function prepVpc(state) {
  const devs = Object.values(state.devices).filter((d) => d.sw && vpcOn(d) && !(state.down || {})[d.id]);
  for (const d of devs) d.rt.vpc = { peer: null, domain: +d.vpc.domain, role: 'none', peerLink: false, keepalive: false, why: '', susp: false, bad: {} };
  for (const d of devs) {
    const r = d.rt.vpc;
    // peer-link：自己的 peer-link 成員埠接到另一台 Nexus 的 peer-link 成員埠
    const pl = peerLinkPorts(d);
    if (!pl.length) { r.why = '沒有設定 peer-link（interface port-channel N → vpc peer-link）'; continue; }
    const ends = pl.map((pid) => state.rt.links[d.id + ':' + pid]).filter(Boolean);
    const peerDev = ends.map((e) => state.devices[e.dev]).find((x) => x && x.sw && (x.sw.ports[ends.find((e) => e.dev === x.id).port] || {}).peerLink);
    // keepalive 看設定的位址：目的位址在哪一台上
    const ka = d.vpc.keepalive || {};
    const kaPeer = Object.values(state.devices).find((x) => x !== d && x.ifaces && x.ifaces.some((i) => parseIp(i.ip || '') === parseIp(ka.dst || '') && parseIp(ka.dst || '') != null));
    const peer = peerDev || (kaPeer && vpcOn(kaPeer) ? kaPeer : null);
    if (!peer) { r.why = pl.some((pid) => state.rt.links[d.id + ':' + pid]) ? 'peer-link 對面的埠沒有設成 vpc peer-link' : 'peer-link 沒有連線，keepalive 也找不到對方'; continue; }
    r.peer = peer.id;
    if (!vpcOn(peer)) { r.why = `${peer.name} 沒有啟用 vPC（feature vpc、vpc domain）`; continue; }
    if (+peer.vpc.domain !== +d.vpc.domain) { r.why = `vPC domain 不一樣（${d.vpc.domain} / ${peer.vpc.domain}）`; continue; }
    r.peerLink = !!peerDev && pl.some((pid) => { const e = state.rt.links[d.id + ':' + pid]; return e && e.dev === peer.id; });
    // keepalive：兩端的位址都設定在活著的介面上，而且在同一個網段（通常是一條直接的線或管理網路）
    const pka = peer.vpc.keepalive || {}, src = kaSrcOf(d), psrc = kaSrcOf(peer), me = ownerOf(state, d, src), them = ownerOf(state, peer, ka.dst);
    const mutual = parseIp(pka.dst || '') === parseIp(src || '') && parseIp(psrc || '') === parseIp(ka.dst || '');
    const sub = me && them && me.iface.mask && sameNet(parseIp(src), parseIp(ka.dst), parseMask(me.iface.mask));
    r.keepalive = !!(me && them && me.up && them.up && mutual && sub && !(state.down || {})[peer.id]);
    r.kaWhy = !ka.dst ? '沒有設定 peer-keepalive' : !them ? `目的位址 ${ka.dst} 不在 ${peer.name} 上` : !me ? `來源位址 ${src || '（沒有指定）'} 不在 ${d.name} 自己的介面上` : !mutual ? `兩端的 peer-keepalive 沒有互相指向對方（${peer.name} 設的是 destination ${pka.dst || '?'} source ${psrc || '?'}）` : !sub ? '兩端的 keepalive 位址不在同一個網段' : !(me.up && them.up) ? 'keepalive 的介面沒有連線' : '';
    // 角色：role priority 小的當 primary；一樣就看系統 MAC
    const p1 = +d.vpc.prio || VPC_PRIO, p2 = +peer.vpc.prio || VPC_PRIO;
    r.role = p1 < p2 || (p1 === p2 && sysMac(d) < sysMac(peer)) ? 'primary' : 'secondary';
  }
  // peer-link 斷了、keepalive 還在：secondary 暫停自己的 vPC
  for (const d of devs) {
    const r = d.rt.vpc;
    if (!r.peer) continue;
    if (!r.peerLink && r.keepalive && r.role === 'secondary') { r.susp = true; r.why = 'peer-link 斷了，但 keepalive 收得到對方：對方還活著，secondary 暫停自己全部的 vPC 成員埠（避免 split brain）'; }
    else if (!r.peerLink && !r.keepalive) r.why = 'peer-link 和 keepalive 都斷了：當作對方已經離線，自己繼續轉送';
    else if (!r.peerLink) r.why = 'peer-link 斷了（primary 繼續轉送）';
    // consistency check（Type-1）：兩邊同一個 vPC 的成員埠，模式與 VLAN 要一樣
    const peer = state.devices[r.peer];
    if (!r.peerLink || !peer) continue;
    for (const n of new Set(Object.values(d.sw.ports).filter((pc) => +pc.vpc > 0).map((pc) => +pc.vpc))) {
      const a = memberPorts(d, n), b = memberPorts(peer, n);
      if (!b.length) { r.bad[n] = `${peer.name} 沒有 vPC ${n}`; continue; }
      // 比的是兩邊 Port-channel 的設定；自己這邊有一個成員不一樣，只停用那一個成員（見 pochan.js）
      const sig = (D, pid) => { const po = (D.rt.po || {})[+D.sw.ports[pid].lag], c = po ? po.conf : memberConf(D.sw.ports[pid]); return `${c.mode}/${c.mode === 'trunk' ? c.native + '/' + c.allowed : c.vlan}`; };
      if (sig(d, a[0]) !== sig(peer, b[0])) r.bad[n] = `兩邊的成員埠設定不一致（${d.name}：${sig(d, a[0])}；${peer.name}：${sig(peer, b[0])}）`;
    }
  }
}

/** vPC 現在能不能用：兩台都設了這個編號、peer-link 起來、設定一致；回傳 null 或原因 */
export function vpcDown(state, d, n) {
  const r = d.rt && d.rt.vpc;
  if (!vpcOn(d) || !r) return 'vPC 沒有啟用';
  if (r.susp) return r.why;
  if (!r.peer) return r.why || '找不到 vPC 對端';
  if (r.bad[n]) return r.bad[n];
  return null;
}
/**
 * Port-channel 協商用的「這一端是誰」：vPC 的成員埠，兩台 Nexus 報出同一個身分（vPC 的系統 MAC），下面那台就把兩條綁在一起
 * 不是 vPC（或 vPC 不能用）就用設備自己
 */
// ── EVPN 的 ESI 多重歸屬（不用 peer-link 的另一種做法）──
// 設定：evpn esi multihoming（全域）；interface port-channel N → ethernet-segment <ES 編號> → system-mac <MAC>（成員埠的 pc.es = { id, mac }）
// 兩台 Leaf 的同一個 Port-channel 設一樣的 ES 編號與 system-mac：對下面那台來說是同一個 LACP 的對端，兩條線都在用。
// 兩台之間不靠 peer-link，靠 EVPN：同一個 ES 的成員裡選一台 DF（這裡用 VTEP 位址最小的那台）負責把從 VXLAN 收到的廣播送進 ES；
// 從同一個 ES 的另一台 VTEP 收到的廣播不再送進 ES（split horizon），不然下面的交換器會收到兩份
export const esOf = (d, pid) => { const pc = d.sw && d.sw.ports[pid]; return pc && pc.es && pc.es.mac && d.esiMh && +pc.lag > 0 ? pc.es : null; };
/** 同一個 ES 的成員（nve 起來的 VTEP）：[{ dev, ip, pid }]，依 VTEP 位址排序（第一個是 DF） */
export function esMembers(state, es) {
  const out = [];
  for (const x of Object.values(state.devices)) {
    if (!x.sw || !x.esiMh || (state.down || {})[x.id] || !(x.rt && x.rt.nve && x.rt.nve.up)) continue;
    const pid = Object.keys(x.sw.ports).find((p) => { const e = esOf(x, p); return e && e.id === es.id && e.mac === es.mac && state.rt.links[x.id + ':' + p]; });
    if (pid) out.push({ dev: x.id, ip: x.rt.nve.ip, pid });
  }
  return out.sort((a, b) => (a.ip >>> 0) - (b.ip >>> 0));
}
/** 從 VXLAN 收進來的廣播要不要送進這個 ES 埠：不是 DF 不送；來源是同一個 ES 的另一台也不送（split horizon） */
export function esBlocks(state, d, pid, srcVtep) {
  const es = esOf(d, pid);
  if (!es) return false;
  const m = esMembers(state, es);
  if (m.some((x) => x.dev === srcVtep)) return true;
  return !!m.length && m[0].dev !== d.id;
}
export function lagIdentity(state, d, pid) {
  const pc = d.sw.ports[pid], n = +pc.vpc;
  const es = esOf(d, pid);
  if (es) return `es:${es.id}:${es.mac}`; // ESI：同一個 ES 的成員報出同一個身分（system-mac）
  if (!(n > 0) || !vpcOn(d) || !d.rt.vpc || !d.rt.vpc.peer || d.rt.vpc.bad[n]) return `${d.id}#${pc.lag}`;
  if (!d.rt.vpc.peerLink) return `${d.id}#${pc.lag}`; // peer-link 斷了：各自是各自（另一台的 vPC 若被暫停就只剩這邊）
  const pair = [d.id, d.rt.vpc.peer].sort().join('+');
  return `vpc:${pair}:${d.vpc.domain}#${n}`;
}
/** 這個埠是 peer-link 的成員 */
export const isPeerLink = (d, pid) => !!(d.sw && d.sw.ports[pid] && d.sw.ports[pid].peerLink && +d.sw.ports[pid].lag > 0);
/** vPC 的防迴圈規則：從 peer-link 收到的，不從「對方也有成員、而且在用」的 vPC 埠送出去 */
export function vpcBlocks(state, d, inPort, outPort) {
  if (!isPeerLink(d, inPort)) return false;
  const pc = d.sw.ports[outPort], n = pc && +pc.vpc;
  if (!(n > 0) || vpcDown(state, d, n)) return false;
  const peer = state.devices[d.rt.vpc.peer];
  return !!peer && memberPorts(peer, n).some((pid) => peer.rt.lag && peer.rt.lag[pid] && peer.rt.lag[pid].state === 'bundled' && peer.rt.lag[pid].carrier);
}
export { memberPorts as vpcMembers };
