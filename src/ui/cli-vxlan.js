// NX-OS 的 VXLAN show 指令：show nve peers、show nve vni [ingress-replication]、show nve interface [nve1] [detail]、show vxlan、show interface nve1
// 欄位照 Cisco Nexus 9000 NX-OS VXLAN Configuration Guide 的範例（show nve peers、show nve vni 與它的 Codes、
// show nve vni ingress-replication、show nve interface nve1 detail 的第一行）。show vxlan 的兩欄與 show interface nve1 是照記憶寫的。
// 每個指令後面用括號補一行說明：哪個對端為什麼沒有起來。
// BGP EVPN（host-reachability protocol bgp）：LearnType 是 CP、Mode 是 CP、對端的來源是 BGP-IMET（Type-3 路由），suppress-arp 的旗標是 SA。
import { isNexus } from '../engine/mtu.js';
import { fmtIp } from '../engine/ip.js';
import { uptimeOf } from '../engine/ops.js';
import { missingNotes } from './cli-evpn.js';

const NOT = ['% Invalid command at \'^\' marker.（這是 NX-OS 的指令：Nexus 才有）'];
const pad = (s, n) => String(s).padEnd(n);
const two = (n) => String(n).padStart(2, '0');
const dot = (m) => String(m || '').replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');
const hms = (s) => `${two(Math.floor(s / 3600) % 100)}:${two(Math.floor((s % 3600) / 60))}:${two(Math.floor(s % 60))}`;
const off = (d) => (!(d.features || {})['nv overlay'] ? ['% Invalid command at \'^\' marker.（還沒有啟用 feature nv overlay）'] : null);
const rt = (d) => (d.rt && d.rt.nve) || { up: false, why: '還沒有 interface nve1', vnis: [] };
/** 對端的清單（同一個位址只列一次） */
function peersOf(d) {
  const m = new Map();
  for (const e of rt(d).vnis) for (const p of e.peers) { const x = m.get(p.ip) || { ip: p.ip, up: false, why: p.why, vnis: [], cp: !!p.cp, dev: p.dev }; x.up ||= p.up; if (p.up) x.why = ''; x.vnis.push(e.vni); m.set(p.ip, x); }
  return [...m.values()].sort((a, b) => (a.ip >>> 0) - (b.ip >>> 0));
}

export function showNvePeers(st, d) {
  if (!isNexus(d)) return NOT;
  if (off(d)) return off(d);
  const ps = peersOf(d), up = Math.min(uptimeOf(st, d), st.clock || 0);
  const o = ['Interface Peer-IP                                 State LearnType Uptime   Router-Mac', '--------- --------------------------------------  ----- --------- -------- -----------------'];
  const rmac = (p) => { const R = p.cp && st.devices[p.dev], i = R && R.ifaces.find((x) => x.rt && x.rt.mac && x.bind.t !== 'svi'); return i ? dot(i.rt.mac) : 'n/a'; };
  for (const p of ps.filter((x) => x.up)) o.push(pad('nve1', 10) + pad(fmtIp(p.ip), 40) + pad('Up', 6) + pad(p.cp ? 'CP' : 'DP', 10) + pad(hms(up), 9) + rmac(p));
  const down = ps.filter((x) => !x.up);
  if (!rt(d).up) o.push('', `（nve1 沒有起來：${rt(d).why}）`);
  else if (down.length) o.push('', ...down.map((p) => `（${fmtIp(p.ip)} 沒有列出來：${p.why}）`));
  else if (!ps.length && !(d.nve && d.nve.hostBgp)) o.push('', '（沒有任何對端：member vni 底下用 ingress-replication protocol static 與 peer-ip 列出對面的 VTEP）');
  // BGP EVPN：別台 VTEP 的路由沒有進來的原因
  const miss = rt(d).up && d.nve && d.nve.hostBgp ? missingNotes(st, d) : [];
  if (miss.length) o.push('', ...miss);
  else if (!ps.length && d.nve && d.nve.hostBgp && rt(d).up) o.push('', '（沒有任何對端：對端由 BGP EVPN 告知。member vni 底下要有 ingress-replication protocol bgp，而且別台 VTEP 也有同一個 VNI）');
  return o;
}

const CODES = ['Codes: CP - Control Plane        DP - Data Plane', '       UC - Unconfigured         SA - Suppress ARP', '       S-ND Suppress ND', '       SU - Suppress Unknown Unicast', '       Xconn - Crossconnect',
  '       MS-IR - Multisite Ingress Replication', '       HYB - Hybrid IRB mode', ''];
export function showNveVni(st, d) {
  if (!isNexus(d)) return NOT;
  if (off(d)) return off(d);
  const o = [...CODES, 'Interface VNI      Multicast-group   State Mode Type [BD/VRF]      Flags', '--------- -------- ----------------- ----- ---- ------------------ -----'];
  const notes = [];
  for (const e of rt(d).vnis) {
    // L3VNI：屬於某個 VRF（Type 欄是 L3 [VRF 的名稱]）
    if (e.l3) { o.push(pad('nve1', 10) + pad(e.vni, 9) + pad('n/a', 18) + pad(e.up ? 'Up' : 'Down', 6) + pad('CP', 5) + `L3 [${e.vrf || '-'}]`); if (!e.up) notes.push(`（VNI ${e.vni} 是 Down：${e.why}）`); continue; }
    const msIr = !!(d.msBgw && ((d.nve || {}).members || []).some((m) => +m.vni === e.vni && m.msIr));
    o.push((pad('nve1', 10) + pad(e.vni, 9) + pad(e.mode === 'mcast' ? e.mcast : e.mode === 'static' ? 'UnicastStatic' : e.mode === 'bgp' ? 'UnicastBGP' : 'n/a', 18) + pad(e.up ? 'Up' : 'Down', 6) + pad(e.cp ? 'CP' : 'DP', 5) + pad(`L2 [${e.vlan ?? '-'}]`, 19) + [e.arpSup ? 'SA' : '', msIr ? 'MS-IR' : ''].filter(Boolean).join(' ')).trimEnd());
    if (d.msBgw && e.up && !msIr) notes.push(`（VNI ${e.vni} 沒有 MS-IR：這台 Border Gateway 不會把它的廣播送往其他站點，也不會把其他站點送來的廣播送進自己的 fabric（member vni ${e.vni} 底下 multisite ingress-replication））`);
    if (!e.up) notes.push(`（VNI ${e.vni} 是 Down：${e.why}）`);
    else if (e.mode === 'none') notes.push(`（VNI ${e.vni}：沒有設定廣播怎麼送（ingress-replication protocol ${e.cp ? 'bgp' : 'static'}），ARP 這種廣播送不到別台 VTEP）`);
  }
  if (!rt(d).vnis.length) notes.push(d.nve ? '（nve1 底下還沒有 member vni）' : '（還沒有 interface nve1）');
  return notes.length ? [...o, '', ...notes] : o;
}

export function showNveIr(st, d) {
  if (!isNexus(d)) return NOT;
  if (off(d)) return off(d);
  // 跑 EVPN 的設備多一欄 Source：CLI（自己列的）或 BGP-IMET（BGP 的 Type-3 路由）
  const cp = !!(d.nve && d.nve.hostBgp);
  const o = cp ? ['Interface VNI      Replication List  Source  Up Time', '--------- -------- ----------------- ------- -------', ''] : ['Interface VNI      Replication List  Up Time', '--------- -------- ----------------- -------', ''];
  const up = Math.min(uptimeOf(st, d), st.clock || 0), notes = [];
  for (const e of rt(d).vnis) {
    if (e.l3) continue; // L3VNI 不送廣播
    for (const p of e.peers) {
      if (p.up) o.push(pad('nve1', 10) + pad(e.vni, 9) + pad(fmtIp(p.ip), 18) + (cp ? pad(p.cp ? 'BGP-IMET' : 'CLI', 9) : '') + hms(up));
      else notes.push(`（VNI ${e.vni} 的對端 ${fmtIp(p.ip)} 沒有列出來：${p.why}）`);
    }
  }
  return notes.length ? [...o, '', ...notes] : o;
}

export function showNveInterface(st, d, detail) {
  if (!isNexus(d)) return NOT;
  if (off(d)) return off(d);
  if (!d.nve) return ['% Invalid interface：還沒有 interface nve1'];
  const r = rt(d), lo = d.nve.lo;
  const o = [`Interface: nve1, State: ${r.up ? 'Up' : 'Down'}, encapsulation: VXLAN`, ' VPC Capability: VPC-VIP-Only [not-notified]', ` Local Router MAC: ${dot((d.ifaces.find((i) => i.rt && i.rt.mac && i.bind.t !== 'svi') || { rt: { mac: '00:00:00:00:00:00' } }).rt.mac)}`, ` Host Learning Mode: ${d.nve.hostBgp ? 'Control-Plane' : 'Data-Plane'}`,
    ` Source-Interface: ${lo != null ? `loopback${lo}` : 'none'} (primary: ${r.ip != null ? fmtIp(r.ip) : '0.0.0.0'}, secondary: 0.0.0.0)`];
  if (detail) o.push(' Source Interface State: ' + (r.up ? 'Up' : 'Down'), ' Virtual RMAC Advertisement: No', ' NVE Flags: ', ' Interface Handle: 0x49000001', ' Source Interface hold-down-time: 180', ' Source Interface hold-up-time: 30', ' Remaining hold-down time: 0 seconds');
  // multi-site 的 Border Gateway
  if (detail && d.msBgw) {
    const ms = r.ms || { why: 'nve1 沒有起來' }, lo2 = d.nve.msLo;
    o.push(` Multisite delay-restore time: ${d.msBgw.delay || 300} seconds`, ' Multisite delay-restore time left: 0 seconds',
      ` Multisite bgw-if: ${lo2 != null ? `loopback${lo2} (ip: ${ms.vip != null ? fmtIp(ms.vip) : '0.0.0.0'}, admin: Up, oper: ${ms.up ? 'Up' : 'Down'})` : 'none'}`,
      ` Multisite bgw-if oper down reason: ${ms.up ? 'None.' : ms.why}`);
  }
  if (!r.up) o.push('', `（nve1 是 Down：${r.why}）`);
  else if (r.note) o.push('', `（${r.note}）`);
  return o;
}

export function showVxlan(st, d) {
  if (!isNexus(d)) return NOT;
  if (!(d.features || {})['vn-segment-vlan-based']) return ['% Invalid command at \'^\' marker.（還沒有啟用 feature vn-segment-vlan-based）'];
  const vl = (d.sw.vlans || []).filter((v) => v.vni).sort((a, b) => a.id - b.id);
  const o = ['Vlan            VN-Segment', '====            ==========', ...vl.map((v) => pad(v.id, 16) + v.vni)];
  if (!vl.length) o.push('', '（還沒有任何 VLAN 對應到 VNI：vlan <編號> 底下 vn-segment <VNI>）');
  return o;
}

export function showIntNve(st, d) {
  if (!isNexus(d)) return NOT;
  if (!d.nve) return ['% Invalid interface：還沒有 interface nve1'];
  const r = rt(d);
  return [`nve1 is ${r.up ? 'up' : 'down'}`, `admin state is ${d.nve.shut === false ? 'up' : 'down'},  Hardware: NVE`, '  MTU 9216 bytes', '  Encapsulation VXLAN', '  Auto-mdix is turned off', '  RX', '    ucast: 0 pkts, 0 bytes - mcast: 0 pkts, 0 bytes', '  TX', '    ucast: 0 pkts, 0 bytes - mcast: 0 pkts, 0 bytes',
    ...(r.up ? [] : ['', `（nve1 是 down：${r.why}）`])];
}

/** show nve vrf：每個 VRF 的 L3VNI */
export function showNveVrf(st, d) {
  if (!isNexus(d)) return NOT;
  if (off(d)) return off(d);
  const o = ['VRF-Name     VNI        Interface Gateway-MAC', '------------ ---------- --------- -----------------'];
  const mac = dot((d.ifaces.find((i) => i.rt && i.rt.mac && i.bind.t !== 'svi') || { rt: { mac: '00:00:00:00:00:00' } }).rt.mac);
  const vs = Object.entries(d.vrfs || {}).filter(([, v]) => v.vni);
  for (const [n, v] of vs) o.push(pad(n, 13) + pad(v.vni, 11) + pad('nve1', 10) + mac);
  const down = rt(d).vnis.filter((e) => e.l3 && !e.up);
  if (!vs.length) o.push('', '（沒有任何 VRF 有 L3VNI：vrf context <名稱> 底下 vni <VNI>，再到 interface nve1 底下 member vni <VNI> associate-vrf）');
  for (const [n, v] of vs) if (!rt(d).vnis.some((e) => e.l3 && e.vni === +v.vni)) o.push('', `（VRF ${n} 的 VNI ${v.vni} 還沒有掛到 nve1：interface nve1 → member vni ${v.vni} associate-vrf）`);
  if (down.length) o.push('', ...down.map((e) => `（VNI ${e.vni} 是 Down：${e.why}）`));
  return o;
}

/** show nve multisite dci-links | fabric-links：Border Gateway 的 tracking 介面 */
export function showNveMsLinks(st, d, kind) {
  if (!isNexus(d)) return NOT;
  if (!d.msBgw) return ['% Invalid command at \'^\' marker.（這台不是 Border Gateway：evpn multisite border-gateway <站點編號>）'];
  const list = Object.entries((d.sw && d.sw.ports) || {}).filter(([, pc]) => pc.msTrack === kind);
  const port = (pid) => (d.ports.find((p) => p.id === pid) || { label: pid }).label.replace(/^Eth/, 'Ethernet');
  const o = ['Interface      State', '---------      -----', ...list.map(([pid, pc]) => pad(port(pid), 15) + (st.rt.links[d.id + ':' + pid] && !pc.shut ? 'Up' : 'Down'))];
  if (!list.length) o.push('', `（沒有任何介面設了 evpn multisite ${kind}-tracking：${kind === 'dci' ? '往其他站點的線' : '往自己 fabric 的線'}要在介面底下標出來，BGW 才知道自己有沒有被隔離）`);
  const ms = rt(d).ms;
  if (ms && !ms.up) o.push('', `（multi-site 沒有起來：${ms.why}）`);
  return o;
}
