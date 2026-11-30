// NX-OS 的 BGP EVPN show 指令：show bgp l2vpn evpn [summary | vni-id <VNI>]、show l2route evpn mac all、show l2route evpn mac-ip all、
// show ip arp suppression-cache detail。
// 格式照 Cisco Nexus 9000 NX-OS VXLAN Configuration Guide 10.5(x) 的範例（show bgp l2vpn evpn summary 的第一行、Route Distinguisher 的標題、
// show l2route 的欄位、show ip arp suppression-cache detail 的欄位）。路由的鍵值用實機的寫法：
//   Type-2 [2]:[0]:[0]:[48]:[MAC]:[0]:[0.0.0.0]/216（只有 MAC）或 …:[32]:[IP]/272（MAC 加 IP）；Type-3 [3]:[0]:[32]:[VTEP]/88。
// 每個指令後面用括號補說明：哪一台的路由為什麼沒有進來。
import { isNexus } from '../engine/mtu.js';
import { fmtIp } from '../engine/ip.js';
import { evpnTable, evpnNeighbors, evpnLocalMacs, evpnMacs, evpnMissing } from '../engine/evpn.js';

const NOT = ['% Invalid command at \'^\' marker.（這是 NX-OS 的指令：Nexus 才有）'];
const pad = (s, n) => String(s).padEnd(n);
const two = (n) => String(n).padStart(2, '0');
const hms = (s) => `${two(Math.floor(s / 3600) % 100)}:${two(Math.floor((s % 3600) / 60))}:${two(Math.floor(s % 60))}`;
const dotMac = (m) => String(m || '').replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');
const off = (d) => (!d.nvEvpn ? ['% Invalid command at \'^\' marker.（還沒有 nv overlay evpn：這台沒有開 EVPN）'] : null);
const portLabel = (d, pid) => (d.ports.find((p) => p.id === pid) || {}).label || String(pid).replace(/^vlan(?=\d)/, 'Vlan');
const longName = (l) => String(l).replace(/^Eth(?=\d)/, 'Ethernet').replace(/^Po(?=\d)/, 'port-channel');

/** 每個 VNI 還有哪幾台沒有進來（show nve peers 與 show bgp l2vpn evpn 都用） */
export function missingNotes(st, d) {
  const o = [];
  for (const x of ((d.rt && d.rt.evpn) || { vnis: [] }).vnis) {
    for (const m of evpnMissing(st, d, x.vni)) o.push(`（VNI ${x.vni}：${m.t3 ? '' : `沒有 ${st.devices[m.dev].name} 的路由 —— `}${m.why}）`);
  }
  return o;
}

export function showEvpnSummary(st, d) {
  if (!isNexus(d)) return NOT;
  if (off(d)) return off(d);
  const b = d.rt.bgp;
  if (!b) return ['BGP is not running（還沒有 router bgp）'];
  const nb = evpnNeighbors(st, d), tbl = evpnTable(st, d);
  const nets = tbl.reduce((a, x) => a + x.routes.length, 0), paths = tbl.reduce((a, x) => a + x.routes.reduce((c, r) => c + r.paths.length, 0), 0), ver = 4 + nets * 3;
  const o = ['BGP summary information for VRF default, address family L2VPN EVPN', `BGP router identifier ${fmtIp(b.rid)}, local AS number ${b.asn}`,
    `BGP table version is ${ver}, L2VPN EVPN config peers ${nb.length}, capable peers ${nb.filter((x) => x.on).length}`,
    `${nets} network entries and ${paths} paths using ${paths * 208} bytes of memory`, `BGP attribute entries [${Math.max(1, nb.length)}/${Math.max(1, nb.length) * 172}], BGP AS path entries [${nb.length}/${nb.length * 10}]`,
    'BGP community entries [0/0], BGP clusterlist entries [0/0]', '',
    'Neighbor        V    AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd'];
  const msgs = (p) => Math.max(1, Math.floor(p.up / 60)) + 5;
  for (const p of nb) {
    const est = p.state === 'Established';
    o.push(pad(p.ip, 16) + pad(4, 2) + String(p.remoteAs).padStart(5) + String(est ? msgs(p) : 0).padStart(8) + String(est ? msgs(p) + 2 : 0).padStart(8) + String(est ? ver : 0).padStart(9) + '    0    0 ' + pad(est ? hms(p.up) : 'never', 9) + (est ? String(p.pfx) : p.state));
  }
  const notes = nb.filter((p) => p.why).map((p) => `（${p.ip}：${p.why}）`);
  if (!nb.length) notes.push('（沒有任何 l2vpn evpn 的鄰居：router bgp → neighbor <IP> 底下要有 address-family l2vpn evpn，兩端都要）');
  const quiet = nb.filter((p) => p.on && !p.pfx);
  if (quiet.length && missingNotes(st, d).length) notes.push(`（${quiet.map((p) => p.ip).join('、')}：鄰居關係是 Established，但沒有留下任何路由。show nve peers 會說明每一台 VTEP 的路由為什麼沒有進來）`);
  return notes.length ? [...o, '', ...notes] : o;
}

export function showEvpnTable(st, d, onlyVni) {
  if (!isNexus(d)) return NOT;
  if (off(d)) return off(d);
  const b = d.rt.bgp;
  if (!b) return ['BGP is not running（還沒有 router bgp）'];
  let tbl = evpnTable(st, d);
  if (onlyVni != null) tbl = tbl.filter((x) => x.vni === +onlyVni);
  const nets = tbl.reduce((a, x) => a + x.routes.length, 0);
  const o = ['BGP routing table information for VRF default, address family L2VPN EVPN', `BGP table version is ${4 + nets * 3}, Local Router ID is ${fmtIp(b.rid)}`,
    'Status: s-suppressed, x-deleted, S-stale, d-dampened, h-history, *-valid, >-best', 'Path type: i-internal, e-external, c-confed, l-local, a-aggregate, r-redist, I-injected',
    'Origin codes: i - IGP, e - EGP, ? - incomplete, | - multipath, & - backup, 2 - best2', '', '   Network            Next Hop            Metric     LocPrf     Weight Path'];
  const tail = (p) => ' '.repeat(22) + pad(fmtIp(p.nh), 26) + String(p.local || p.ibgp ? 100 : '').padStart(11) + String(p.local ? 32768 : 0).padStart(11) + ' ' + [...p.aspath, 'i'].join(' ');
  for (const x of tbl) {
    o.push(`Route Distinguisher: ${x.rd}${x.vni != null ? `    (${x.l3 ? 'L3VNI' : 'L2VNI'} ${x.vni})` : ''}`);
    for (const r of x.routes) {
      r.paths.forEach((p, k) => {
        const code = (k === 0 ? '*>' : '* ') + (p.local ? 'l' : p.ibgp ? 'i' : 'e');
        if (k === 0) o.push(code + r.key, tail(p)); else o.push(code + tail(p).slice(3));
      });
    }
    o.push('');
  }
  const notes = [];
  if (!tbl.length) notes.push(onlyVni != null ? `（沒有 VNI ${onlyVni} 的路由）` : '（表是空的：這台沒有自己的 VNI，也沒有從鄰居收到任何 EVPN 的路由。Type-3 是「這台 VTEP 有這個 VNI」，Type-2 是「這個 MAC 在這台 VTEP 後面」（主機送過封包才會有），Type-5 是某個 VRF 發布的網段）');
  notes.push(...missingNotes(st, d));
  return notes.length ? [...o, ...notes] : o.slice(0, -1);
}

export function showL2routeMac(st, d) {
  if (!isNexus(d)) return NOT;
  if (off(d)) return off(d);
  const o = ['Topology    Mac Address    Prod   Next Hop (s)', '----------- -------------- ------ ---------------'];
  const rows = [];
  for (const x of ((d.rt && d.rt.evpn) || { vnis: [] }).vnis) for (const m of evpnLocalMacs(st, d, x.vlan)) rows.push({ vlan: x.vlan, mac: m.mac, prod: 'Local', nh: portLabel(d, m.port) });
  for (const m of evpnMacs(st, d)) rows.push({ vlan: m.vlan, mac: m.mac, prod: 'BGP', nh: fmtIp(m.nh) });
  rows.sort((a, c) => a.vlan - c.vlan || a.mac.localeCompare(c.mac));
  for (const r of rows) o.push(pad(r.vlan, 12) + pad(dotMac(r.mac), 15) + pad(r.prod, 7) + r.nh);
  if (!rows.length) o.push('', '（還沒有任何 MAC：Local 是接在這台底下、送過封包的主機；BGP 是別台 VTEP 用 Type-2 路由告知的）');
  return o;
}

export function showL2routeMacIp(st, d) {
  if (!isNexus(d)) return NOT;
  if (off(d)) return off(d);
  const o = ['Topology ID Mac Address    Prod Host IP                  Next Hop (s)', '----------- -------------- ---- ------------------------ ---------------'];
  const rows = [];
  for (const x of ((d.rt && d.rt.evpn) || { vnis: [] }).vnis) for (const m of evpnLocalMacs(st, d, x.vlan)) for (const ip of m.ips) rows.push({ vlan: x.vlan, mac: m.mac, prod: 'HMM', ip, nh: 'N/A' });
  for (const m of evpnMacs(st, d)) for (const ip of m.ips) rows.push({ vlan: m.vlan, mac: m.mac, prod: 'BGP', ip, nh: fmtIp(m.nh) });
  rows.sort((a, c) => a.vlan - c.vlan || (a.ip >>> 0) - (c.ip >>> 0));
  for (const r of rows) o.push(pad(r.vlan, 12) + pad(dotMac(r.mac), 15) + pad(r.prod, 5) + pad(fmtIp(r.ip), 25) + r.nh);
  if (!rows.length) o.push('', '（還沒有任何 MAC-IP：要這台有那個 VLAN 的介面（閘道），而且主機和閘道講過話，才知道它的 IP）');
  return o;
}

export function showArpSuppression(st, d) {
  if (!isNexus(d)) return NOT;
  if (off(d)) return off(d);
  const o = ['Flags: + - Adjacencies synced via CFSoE', '       L - Local Adjacency', '       R - Remote Adjacency', '       L2 - Learnt over L2 interface', '       PS - Added via L2RIB, Peer Sync', '       RO - Dervied from L2RIB Peer Sync Entry', '',
    'Ip Address      Age      Mac Address    Vlan Physical-ifindex    Flags    Remote Vtep Addrs', ''];
  const on = ((d.rt && d.rt.evpn) || { vnis: [] }).vnis.filter((x) => x.arpSup);
  const rows = [];
  const arp = (st.dyn && st.dyn.arp && st.dyn.arp[d.id]) || {};
  for (const x of on) {
    for (const m of evpnLocalMacs(st, d, x.vlan)) for (const ip of m.ips) rows.push({ ip, age: Math.floor(st.clock - ((arp[ip] || {}).t ?? st.clock)), mac: m.mac, vlan: x.vlan, port: longName(portLabel(d, m.port)), flag: 'L', vtep: '' });
    for (const m of evpnMacs(st, d).filter((y) => y.vlan === x.vlan)) for (const ip of m.ips) rows.push({ ip, age: 0, mac: m.mac, vlan: x.vlan, port: '(null)', flag: 'R', vtep: fmtIp(m.nh) });
  }
  rows.sort((a, c) => a.vlan - c.vlan || (a.ip >>> 0) - (c.ip >>> 0));
  for (const r of rows) o.push((pad(fmtIp(r.ip), 16) + pad(hms(r.age), 9) + pad(dotMac(r.mac), 15) + String(r.vlan).padStart(4) + ' ' + pad(r.port, 20) + pad(r.flag, 9) + r.vtep).trimEnd());
  if (!on.length) o.push('（沒有任何 VNI 開了 ARP suppression：interface nve1 → member vni <VNI> → suppress-arp）');
  else if (!rows.length) o.push('（表是空的：這台要先知道主機的 IP 與 MAC —— 自己底下的主機問過閘道，或別台 VTEP 用 BGP 的 Type-2 路由告知）');
  return o;
}
