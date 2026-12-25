// 工作上最常打的查看指令裡，原本還沒有的：
//   Catalyst：show vlan、show vlan id <N>、show mac address-table dynamic、show authentication sessions、show lacp neighbor
//   路由器：show ip dhcp pool、show ip cef、show line、clear line
//   Nexus：show vlan、show feature、show bgp ipv4 unicast summary、show running-config diff | bgp | ospf、show logging last <N>、
//          show module、show ip ospf neighbors、show hsrp brief、show lacp neighbor
// 欄位照 IOS XE 17.x 與 NX-OS 10.x 的輸出。表格的函式都回傳一行一行的文字，（ 開頭的是說明
import { fmtIp, parseIp, netOf, bcastOf } from '../engine/ip.js';
import { arpRows, isTrunk, vlanAllowed } from '../engine/sim.js';
import { vtyRows, longIf, routerId, uptimeOf } from '../engine/ops.js';
import { fhrpGroup } from '../engine/track.js';
import { CATALOG } from '../engine/model.js';
import { nxosVersion as nxosBanner } from '../engine/files.js';
import { isNexus } from '../engine/mtu.js';
import { poolName, runningConfig, startupConfig } from '../engine/ios.js';

const nxosVersion = (d) => (d.fw && d.fw.ver) || '10.3(4a)';
const pad = (s, n) => String(s).padEnd(n), lpad = (s, n) => String(s).padStart(n);
const dotMac = (m) => String(m).replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');
const hms = (s) => { s = Math.max(0, Math.floor(s)); return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => lpad(n, 2).replace(/ /g, '0')).join(':'); };
/** NX-OS 的時間長度：一天以內 00:12:34，超過一天 3d04h */
const nxUp = (s) => (s < 86400 ? hms(s) : `${Math.floor(s / 86400)}d${String(Math.floor((s % 86400) / 3600)).padStart(2, '0')}h`);
const isSw = (d) => !!d.sw && d.sw.mode === 'vlan';
const NOSW = ['% 這個指令只適用於交換器'];
const baseMac = (d) => ((d.ifaces || []).find((i) => i.rt && i.rt.mac) || { rt: { mac: '00:00:00:00:00:00' } }).rt.mac;

// ───────────────────────── VLAN ─────────────────────────
/** show vlan 下半部的表：Catalyst 有 SAID、MTU…；NX-OS 只有 Type 與 Vlan-mode */
function vlanTypes(d, list) {
  if (isNexus(d)) return ['VLAN Type         Vlan-mode', '---- -----        ----------', ...list.map((v) => `${pad(v.id, 5)}${pad('enet', 13)}CE`)];
  return ['VLAN Type  SAID       MTU   Parent RingNo BridgeNo Stp  BrdgMode Trans1 Trans2', '---- ----- ---------- ----- ------ ------ -------- ---- -------- ------ ------',
    ...list.map((v) => `${pad(v.id, 5)}${pad('enet', 6)}${pad(100000 + v.id, 11)}${pad(1500, 6)}${pad('-', 7)}${pad('-', 7)}${pad('-', 9)}${pad('-', 5)}${pad('-', 9)}${pad(0, 7)}0`)];
}
export function vlanLines(st, d, brief, id = null) {
  if (!isSw(d)) return NOSW;
  const all = d.sw.vlans.slice().sort((a, b) => a.id - b.id), nx = isNexus(d);
  if (id == null) {
    const rs = all.filter((v) => v.rspan).map((v) => v.id);
    return [...brief, '', ...vlanTypes(d, all), '', 'Remote SPAN VLANs', '-'.repeat(78), rs.join(','), '',
      ...(nx ? ['Primary  Secondary  Type             Ports', '-------  ---------  ---------------  -------------------------------------------']
        : ['Primary Secondary Type              Ports', '------- --------- ----------------- ------------------------------------------'])];
  }
  const v = all.find((x) => x.id === id);
  if (!v) return [nx ? `VLAN ${id} not found in current VLAN database` : `VLAN id ${id} not found in current VLAN database`];
  // 指定一個 VLAN 的時候，帶得到它的 Trunk 也列在 Ports 裡
  const ports = d.ports.filter((p) => { const pc = d.sw.ports[p.id]; return pc.mode !== 'routed' && (isTrunk(d, p.id) ? vlanAllowed(pc, id) : pc.vlan === id || pc.voice === id); }).map((p) => p.label);
  const rows = [];
  for (let k = 0; k < Math.max(1, ports.length); k += 4) rows.push(k ? ' '.repeat(34) + ports.slice(k, k + 4).join(', ') : pad(v.id, 6) + pad(v.name.slice(0, 16), 18) + pad('active', 10) + ports.slice(0, 4).join(', '));
  return [brief[0], brief[1], ...rows, '', ...vlanTypes(d, [v]), '', ...(v.rspan === undefined ? [] : ['Remote SPAN VLAN', '----------------', v.rspan ? 'Enabled' : 'Disabled', ''])];
}

// ───────────────────────── 802.1X ─────────────────────────
export function authSessions(st, d) {
  if (!isSw(d)) return NOSW;
  const res = ((st.rt || {}).auth || {}).dot1x || {}, rows = [], why = [];
  for (const p of d.ports) {
    const pc = d.sw.ports[p.id], l = (st.rt.links || {})[d.id + ':' + p.id], r = res[d.id + ':' + p.id];
    if (!pc.dot1x || !l || !r) continue;
    const o = st.devices[l.dev], i = o && (o.ifaces || []).find((x) => x.rt && x.rt.mac), n = d.ports.indexOf(p) + 1;
    rows.push(`${pad(p.label, 25)}${pad(i ? dotMac(i.rt.mac) : '(unknown)', 15)}${pad('dot1x', 8)}${pad(r.ok ? 'DATA' : 'UNKNOWN', 8)}${pad(r.ok ? 'Auth' : 'Unauth', 12)}${(0x0a0a0001 + n * 4099).toString(16).toUpperCase().padStart(8, '0')}${lpad(n.toString(16).toUpperCase(), 8).replace(/ /g, '0')}${lpad((n * 0x3a5f).toString(16).toUpperCase(), 8).replace(/ /g, '0')}`);
    if (!r.ok) why.push(`（${p.label}：${r.why}）`);
  }
  if (!rows.length) return ['No sessions currently exist', ...(Object.values(d.sw.ports).some((x) => x.dot1x) ? ['（有開 802.1X 的埠，但沒有設備接在上面）'] : ['（沒有任何埠開 802.1X：介面底下 authentication port-control auto）'])];
  return ['Interface                MAC Address    Method  Domain  Status Fg  Session ID', '-'.repeat(92), ...rows, '', `Session count = ${rows.length}`, ...why];
}

// ───────────────────────── LACP ─────────────────────────
const portNo = (d, pid) => 0x101 + Math.max(0, d.ports.findIndex((p) => p.id === pid));
export function lacpNeighbor(st, d) {
  if (!d.sw) return NOSW;
  const lag = (d.rt && d.rt.lag) || {}, nx = isNexus(d), by = {}, notes = [];
  for (const [pid, l] of Object.entries(lag)) {
    if (((d.sw.ports[pid] || {}).lagMode || '') === 'on') continue;
    const k = st.rt.links[d.id + ':' + pid], o = k && st.devices[k.dev], pc = o && o.sw && o.sw.ports[k.port];
    // 對方要真的在送 LACP 才有資料：靜態 on、沒有綁成一組的埠都不會送
    if (l.ios) { notes.push(`（${pid} 和 Port-channel 不相容，被停用：不收發 LACP）`); continue; }
    const off = o && ((o.rt.lag || {})[k.port] || {}).ios;
    const talks = o && !off && (pc ? +pc.lag > 0 && pc.lagMode !== 'on' : l.state === 'bundled');
    if (!talks) { notes.push(`（${pid} 沒有收到對方的 LACP：${!k ? '線沒有接好' : off ? `${o.name} 的 ${k.port} 被停用了` : '對方那個埠沒有設成 LACP（active 或 passive）'}）`); continue; }
    (by[l.id] ||= []).push({ pid, label: (d.ports.find((p) => p.id === pid) || {}).label || pid, flag: pc && pc.lagMode === 'passive' ? 'SP' : 'SA', mac: baseMac(o), port: portNo(o, k.port), key: pc ? +pc.lag : 1, up: l.state === 'bundled' });
  }
  const age = Math.floor((st.clock || 0) % 30);
  if (nx) {
    return ['Flags:  S - Device is sending Slow LACPDUs F - Device is sending Fast LACPDUs', '        A - Device is in Active mode       P - Device is in Passive mode',
      ...Object.entries(by).flatMap(([id, rows]) => [`port-channel${id} neighbors`, "Partner's information", ...rows.flatMap((r) => [
        '            Partner                Partner                     Partner', 'Port        System ID              Port Number     Age         Flags',
        `${pad(r.label, 12)}${pad('32768,' + r.mac.split(':').map((x) => x.replace(/^0/, '')).join('-'), 23)}${pad('0x' + r.port.toString(16), 16)}${pad(age, 12)}${r.flag}`, '',
        '            LACP Partner           Partner                     Partner', '            Port Priority          Oper Key                    Port State', `            ${pad(32768, 23)}${pad('0x' + r.key.toString(16), 28)}${r.up ? '0x3d' : '0x5'}`, ''])]), ...notes];
  }
  if (!Object.keys(by).length && !notes.length) return ['（沒有用 LACP 的 Port-channel）'];
  return ['Flags:  S - Device is requesting Slow LACPDUs ', '        F - Device is requesting Fast LACPDUs', '        A - Device is in Active mode       P - Device is in Passive mode     ', '',
    ...Object.entries(by).flatMap(([id, rows]) => [`Channel group ${id} neighbors`, '', "Partner's information:", '',
      '                  LACP port                        Admin  Oper   Port    Port', 'Port      Flags   Priority  Dev ID          Age    key    Key    Number  State',
      ...rows.map((r) => `${pad(r.label, 10)}${pad(r.flag, 8)}${pad(32768, 10)}${pad(dotMac(r.mac), 16)}${pad(age + 's', 7)}${pad('0x0', 7)}${pad('0x' + r.key.toString(16).toUpperCase(), 7)}${pad('0x' + r.port.toString(16).toUpperCase(), 8)}${r.up ? '0x3D' : '0x5'}  `), '']), ...notes];
}

// ───────────────────────── DHCP 位址池 ─────────────────────────
export function dhcpPoolLines(st, d, want) {
  const o = [], pools = [];
  for (const i of d.ifaces) if (i.dhcp && i.dhcp.on && i.rt && i.rt.ip != null) pools.push({ name: poolName(i), net: netOf(i.rt.ip, i.rt.bits), bits: i.rt.bits, start: parseIp(i.dhcp.start), end: parseIp(i.dhcp.end) });
  for (const p of d.dhcpPools || []) if (p.net != null) pools.push({ name: p.name, net: p.net, bits: p.bits });
  const leased = Object.entries(st.leases || {}).filter(([k]) => k.startsWith(d.id + '/')).flatMap(([, t]) => Object.values(t));
  for (const p of pools) {
    if (want && p.name.toLowerCase() !== want.toLowerCase()) continue;
    const bc = bcastOf(p.net, p.bits), mine = leased.filter((ip) => ip > p.net && ip < bc).sort((a, b) => a - b), last = mine.length ? mine[mine.length - 1] : 0;
    const cur = last ? (last + 1 < bc ? last + 1 : p.net + 1) : p.start != null ? p.start : p.net + 1, all = Math.max(0, bc - p.net - 1);
    o.push(...(o.length ? [''] : []), `Pool ${p.name} :`, ' Utilization mark (high/low)    : 100 / 0', ' Subnet size (first/next)       : 0 / 0 ', ` Total addresses                : ${all}`, ` Leased addresses               : ${mine.length}`,
      ' Pending event                  : none', ' 1 subnet is currently in the pool :', ' Current index        IP address range                    Leased addresses', ` ${pad(fmtIp(cur), 21)}${pad(fmtIp(p.net + 1), 17)}- ${pad(fmtIp(bc - 1), 19)}${mine.length}`);
    if (p.start != null && p.end != null) o.push(`（真的會發出去的是 ${fmtIp(p.start)} – ${fmtIp(p.end)}，共 ${Math.max(0, p.end - p.start + 1)} 個：Total addresses 沒有扣掉 ip dhcp excluded-address）`);
  }
  if (want && !o.length) return [`% Pool ${want} not found`];
  return o.length ? o : ['（這台沒有 DHCP 位址池）'];
}

// ───────────────────────── CEF ─────────────────────────
export function cefLines(st, d, rib, want) {
  if (!d.routing) return ['%IPv4 CEF not running'];
  const rows = [], add = (net, bits, hop, iface) => rows.push({ net: net >>> 0, bits, hop, iface: iface || '' }), name = (i) => (i ? longIf(i.label) : '');
  if (!rib.some((r) => r.bits === 0)) add(0, 0, 'no route');
  add(0, 8, 'drop'); add(0, 32, 'receive'); add(parseIp('127.0.0.0'), 8, 'drop'); add(parseIp('224.0.0.0'), 4, 'drop'); add(parseIp('224.0.0.0'), 24, 'receive'); add(parseIp('240.0.0.0'), 4, 'drop'); add(parseIp('255.255.255.255'), 32, 'receive');
  const nextIf = (ip) => { const c = rib.filter((r) => r.type === 'C' && netOf(ip, r.bits) === r.net).sort((a, b) => b.bits - a.bits)[0]; return c && c.iface; };
  for (const r of rib) {
    if (r.type === 'L') { add(r.net, 32, 'receive', name(r.iface)); continue; }
    if (r.type === 'C') {
      add(r.net, r.bits, r.bits === 32 ? 'receive' : 'attached', name(r.iface));
      if (r.bits < 31) { add(r.net, 32, 'receive', name(r.iface)); add(bcastOf(r.net, r.bits), 32, 'receive', name(r.iface)); }
      continue;
    }
    if (r.null0) { add(r.net, r.bits, 'attached', 'Null0'); continue; }
    if (r.via == null) add(r.net, r.bits, 'attached', name(r.iface)); else add(r.net, r.bits, fmtIp(r.via), name(r.iface || nextIf(r.via)));
  }
  for (const a of arpRows(st, d)) { const i = d.ifaces.find((x) => x.id === a.iface); if (i && !i.vrf) add(a.ip, 32, 'attached', name(i)); }
  rows.sort((a, b) => a.net - b.net || a.bits - b.bits);
  if (want != null) {
    const mask = (b) => netOf(want, b), hit = rows.filter((r) => mask(r.bits) === r.net).sort((a, b) => b.bits - a.bits), top = hit.filter((r) => r.bits === hit[0].bits);
    if (!top.length || top[0].hop === 'no route') return ['%Prefix not found'];
    return [`${fmtIp(top[0].net)}/${top[0].bits}`, ...top.map((r) => (r.hop === 'attached' ? `  attached to ${r.iface}` : r.hop === 'receive' ? `  receive${r.iface ? ' for ' + r.iface : ''}` : r.hop === 'drop' ? '  drop' : `  nexthop ${r.hop} ${r.iface}`))];
  }
  let prev = '';
  return ['Prefix               Next Hop             Interface', ...rows.map((r) => { const k = `${fmtIp(r.net)}/${r.bits}`, same = k === prev; prev = k; return `${pad(same ? '' : k, 21)}${pad(r.hop, 21)}${r.iface}`.trimEnd(); })];
}

// ───────────────────────── line ─────────────────────────
export function lineLines(st, d) {
  const v = vtyRows(st, d), acl = (d.mgmt || {}).vtyAcl || '-', o = ['   Tty Line Typ     Tx/Rx    A Modem  Roty AccO AccI  Uses  Noise Overruns  Int'];
  const row = (on, n, typ, bps, uses, acc) => `${on ? '*' : ' '} ${lpad(n, 4)} ${lpad(n, 4)} ${pad(typ, 4)}${lpad(bps, 9)}   -    -      -    -${lpad(acc, 5)}${lpad(uses, 6)}      0      0/0    -`;
  o.push(row(true, 0, 'CTY', '', 0, '-'), row(false, 1, 'AUX', '9600/9600', 0, '-'));
  for (let k = 0; k < Math.max(5, v.length); k++) o.push(row(!!v[k], k + 2, 'VTY', '', v[k] ? 1 : 0, acl));
  if (v.length) o.push('', `（前面有 * 的是正在使用的。把遠端登入的人踢掉：clear line vty 0 或 clear line 2；是誰在上面看 show users）`);
  return o;
}

// ───────────────────────── NX-OS ─────────────────────────
// show feature 裡的名稱（和 feature 指令的寫法不完全一樣）→ running-config 的 feature 指令
const NXF = [['bash-shell', 'bash-shell'], ['bfd', 'bfd'], ['bgp', 'bgp'], ['dhcp', 'dhcp'], ['eigrp', 'eigrp'], ['hsrp_engine', 'hsrp'], ['interface-vlan', 'interface-vlan'], ['isis', 'isis'], ['lacp', 'lacp'], ['ldap', 'ldap'], ['lldp', 'lldp'],
  ['macsec', 'macsec'], ['msdp', 'msdp'], ['nat', 'nat'], ['netflow', 'netflow'], ['nve', 'nv overlay'], ['nxapi', 'nxapi'], ['ospf', 'ospf'], ['ospfv3', 'ospfv3'], ['pbr', 'pbr'], ['pim', 'pim'], ['private-vlan', 'private-vlan'], ['rip', 'rip'],
  ['scheduler', 'scheduler'], ['scpServer', 'scp-server'], ['sftpServer', 'sftp-server'], ['sshServer', 'ssh'], ['tacacs', 'tacacs+'], ['telemetry', 'telemetry'], ['telnetServer', 'telnet'], ['udld', 'udld'], ['vnseg_vlan', 'vn-segment-vlan-based'], ['vpc', 'vpc'], ['vrrp', 'vrrp'], ['vtp', 'vtp']];
export function featureLines(st, d) {
  const cfg = runningConfig(st, d), on = new Set(['ssh', ...cfg.map((l) => (/^feature (.+)$/.exec(l) || [])[1]).filter(Boolean)]);
  // 遊戲不強制先打 feature 的那幾個（SVI、LACP、HSRP、VRRP）：設定裡用到了就是開著的
  for (const [f, re] of [['ospf', /^router ospf /], ['interface-vlan', /^interface Vlan(?!1$)/i], ['lacp', /^ +channel-group \d+ mode (active|passive)/], ['hsrp', /^ +(hsrp \d|standby \d)/], ['vrrp', /^ +vrrp \d/]]) if (cfg.some((l) => re.test(l))) on.add(f);
  return ['Feature Name          Instance  State   ', '--------------------  --------  --------', ...NXF.map(([n, f]) => `${pad(n, 22)}${pad(1, 10)}${on.has(f) ? 'enabled ' : 'disabled'}`)];
}

/** show ip bgp summary 後面的說明：為什麼連不上、只有 EVPN 的鄰居、被當成迴圈丟掉的路 */
export function bgpNotes(b) {
  const o = [], bad = b.peers.filter((p) => p.state !== 'Established' && p.why && (p.v4 !== false || p.noAf));
  if (bad.length) o.push('', ...bad.map((p) => `（${p.ip}：${p.why}）`));
  if (b.peers.some((p) => p.v4 === false && !p.noAf)) o.push('', `（${b.peers.filter((p) => p.v4 === false && !p.noAf).map((p) => p.ip).join('、')} 底下只有 address-family l2vpn evpn，不交換 IPv4 的路由：看 show bgp l2vpn evpn summary）`);
  const loop = b.peers.filter((p) => p.state === 'Established' && p.loops);
  if (loop.length) o.push('', ...loop.map((p) => `（${p.ip} 送來的 ${p.loops} 筆路，AS_PATH 裡已經有自己的 AS ${b.asn}，當成迴圈丟掉了 (AS_PATH loop)。MPLS VPN 的據點用同一個 AS 時要 neighbor ${p.ip} allowas-in，或請業者 as-override）`));
  return o;
}

export function nxBgpSummary(st, d) {
  const b = d.rt.bgp;
  if (!b) return ['Note: process currently not running'];
  const nets = new Set(b.table.map((r) => r.net + '/' + r.bits)).size, up = b.peers.filter((p) => p.state === 'Established'), v4 = b.peers.filter((p) => p.v4 !== false && !p.noAf), ver = 10 + b.table.length;
  const o = ['BGP summary information for VRF default, address family IPv4 Unicast', `BGP router identifier ${fmtIp(b.rid)}, local AS number ${b.asn}`, `BGP table version is ${ver}, IPv4 Unicast config peers ${v4.length}, capable peers ${v4.filter((p) => up.includes(p)).length}`,
    `${nets} network entries and ${b.table.length} paths using ${b.table.length * 248} bytes of memory`, `BGP attribute entries [${new Set(b.table.map((r) => (r.aspath || []).join(' '))).size}/${new Set(b.table.map((r) => (r.aspath || []).join(' '))).size * 368}], BGP AS path entries [${new Set(b.table.map((r) => (r.aspath || []).join(' ')).filter(Boolean)).size}/${b.table.length * 6}]`,
    'BGP community entries [0/0], BGP clusterlist entries [0/0]', '', 'Neighbor        V    AS    MsgRcvd    MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd'];
  for (const p of v4) {
    const e = p.state === 'Established', n = e ? Math.max(1, Math.floor(p.up / 60)) + 3 : 0;
    o.push(`${pad(p.ip, 16)}4${lpad(p.remoteAs, 6)}${lpad(n, 11)}${lpad(e ? n + 1 : 0, 11)}${lpad(e ? ver : 0, 9)}${lpad(0, 5)}${lpad(0, 5)} ${pad(e ? nxUp(p.up) : 'never', 8)} ${e ? p.pfx : p.state}`);
  }
  return [...o, ...bgpNotes(b)];
}

/** 一段一段的 running-config：show running-config bgp、ospf（連同 feature 與介面底下屬於它的那幾行） */
export function runSection(st, d, what) {
  const cfg = runningConfig(st, d), blocks = [];
  for (const l of cfg) { if (/^\s/.test(l) && blocks.length) blocks[blocks.length - 1].kids.push(l); else blocks.push({ head: l, kids: [] }); }
  const o = [`!Command: show running-config ${what}`, '', `version ${nxosVersion(d)}`, ...(cfg.includes(`feature ${what}`) ? [`feature ${what}`] : []), ''], n = o.length;
  if (what === 'ospf') for (const b of blocks.filter((x) => /^interface /.test(x.head))) { const k = b.kids.filter((l) => /^\s+(no )?ip (router )?ospf /.test(l)); if (k.length) o.push(b.head, ...k, ''); }
  for (const b of blocks.filter((x) => new RegExp(`^router ${what} `).test(x.head))) o.push(b.head, ...b.kids, '');
  return o.length > n ? o : [];
}

/** 兩份設定的差異，像 diff -c 那樣印（NX-OS 的 show running-config diff） */
export function contextDiff(a, b, ctx = 3) {
  const n = a.length, m = b.length, L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const ops = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { ops.push([' ', i++, j++]); } else if (j >= m || (i < n && L[i + 1][j] >= L[i][j + 1])) ops.push(['-', i++, j]); else ops.push(['+', i, j++]);
  }
  const hot = ops.map((x, k) => (x[0] === ' ' ? -1 : k)).filter((k) => k >= 0), out = [];
  for (let k = 0; k < hot.length;) {
    let e = k;
    while (e + 1 < hot.length && hot[e + 1] - hot[e] <= ctx * 2) e++;
    const from = Math.max(0, hot[k] - ctx), seg = ops.slice(from, hot[e] + ctx + 1);
    const A = seg.filter((x) => x[0] !== '+'), B = seg.filter((x) => x[0] !== '-'), rng = (s, q) => (s.length ? `${s[0][q] + 1},${s[s.length - 1][q] + 1}` : `${seg[0][q]}`);
    // 前後都有增減的一段（一減一加連在一起）是「!」改過的行
    const mark = new Map();
    for (let p = 0; p < seg.length;) {
      if (seg[p][0] === ' ') { p++; continue; }
      let q = p;
      while (q < seg.length && seg[q][0] !== ' ') q++;
      const part = seg.slice(p, q), both = part.some((x) => x[0] === '-') && part.some((x) => x[0] === '+');
      for (const x of part) mark.set(x, both ? '!' : x[0]);
      p = q;
    }
    out.push('***************', `*** ${rng(A, 1)} ****`, ...(A.some((x) => mark.has(x)) ? A.map((x) => `${mark.get(x) || ' '} ${a[x[1]]}`) : []), `--- ${rng(B, 2)} ----`, ...(B.some((x) => mark.has(x)) ? B.map((x) => `${mark.get(x) || ' '} ${b[x[2]]}`) : []));
    k = e + 1;
  }
  return out;
}
export function runDiff(st, d) {
  const s = startupConfig(st, d), r = runningConfig(st, d);
  if (!s || !s.length || /startup-config is not present|沒有/.test(s[0] || '')) return ['No startup configuration'];
  const clean = (l) => l.filter((x) => !/^!(Command|Time|Running|Startup)/i.test(x) && x !== 'end' && !/^(Building|Current)/.test(x));
  const x = contextDiff(clean(s), clean(r));
  return x.length ? ['*** Startup-config', '--- Running-config', ...x] : ['（running-config 和 startup-config 一樣：都存檔了）'];
}

export function moduleLines(st, d) {
  const m = CATALOG[d.model] || {}, pid = { n93180: 'N9K-C93180YC-FX', n9332: 'N9K-C9332C', n9364: 'N9K-C9364C', n9332d: 'N9K-C9332D-GX2B' }[d.model] || (m.title || d.model), n = d.ports.filter((p) => !/^mgmt/i.test(p.label)).length;
  const type = { n93180: '48x10/25G + 6x40/100G Ethernet Module', n9332: '32x40/100G Ethernet Module', n9364: '64x40/100G Ethernet Module', n9332d: '32x400G Ethernet Module' }[d.model] || 'Ethernet Module';
  const mac = baseMac(d).split(':'), end = [...mac.slice(0, 3), ...(((parseInt(mac.slice(3).join(''), 16) + 63) & 0xffffff).toString(16).padStart(6, '0').match(/../g))];
  const sn = (nxosBanner(d, { chassis: '', name: '', up: 0 }).join('\n').match(/Processor Board ID (\S+)/) || [])[1] || '';
  return ['Mod Ports             Module-Type                      Model           Status', '--- ----- ------------------------------------- --------------------- ---------', `${pad(1, 4)}${pad(n, 6)}${pad(type, 38)}${pad(pid, 22)}active *  `, '',
    'Mod  Sw                       Hw    Slot', '---  ----------------------- ------ ----', `${pad(1, 5)}${pad(nxosVersion(d), 25)}${pad('1.0', 6)}NA  `, '', '',
    'Mod  MAC-Address(es)                         Serial-Num', '---  --------------------------------------  ----------', `${pad(1, 5)}${pad(`${mac.join('-')} to ${end.join('-')}`, 40)}${sn}`, '',
    'Mod  Online Diag Status', '---  ------------------', '1    Pass', '', '* this terminal session '];
}

export function nxOspfNeighbors(st, d, views) {
  const o = [], rid = (x) => fmtIp(x.rid ?? routerId(st.devices[x.dev]) ?? x.ip), ST = { full: 'FULL', '2way': 'TWOWAY', exstart: 'EXSTART', forming: 'INIT', dying: 'FULL' };
  for (const v of views) {
    if (!v.nbrs.length) continue;
    o.push(` OSPF Process ID ${v.pid || 1} VRF ${v.vrf || 'default'}`, ` Total number of neighbors: ${v.nbrs.length}`, ' Neighbor ID     Pri State            Up Time  Address         Interface');
    for (const x of v.nbrs) {
      const role = x.role === 'P2P' || x.role === 'P2MP' ? ' -' : x.role === 'WAITING' ? 'DROTHER' : x.role || 'DROTHER', i = d.ifaces.find((y) => y.id === x.iface) || {};
      o.push(` ${pad(rid(x), 16)}${lpad(x.prio ?? 1, 3)} ${pad(`${ST[x.state] || 'INIT'}/${role}`, 16)} ${pad(nxUp(x.since != null ? st.clock - x.since : uptimeOf(st, d)), 8)} ${pad(fmtIp(x.ip), 15)} ${i.bind && i.bind.t === 'svi' ? 'Vlan' + i.bind.vlan : i.label || ''} `);
      if (x.note) o.push(`（${(st.devices[x.dev] || {}).name}：${x.note}）`);
    }
  }
  return o.length ? o : ['（沒有 OSPF 鄰居）'];
}

export function hsrpBrief(st, d, ifs, view) {
  if (!ifs.length) return ['（這台沒有設定 HSRP）'];
  return ['*:IPv6 group   #:group belongs to a bundle', '                     P indicates configured to preempt.', '                     |', ' Interface   Grp  Prio P State    Active addr      Standby addr     Group addr',
    ...ifs.map((i) => {
      const r = (i.rt && i.rt.vrrp) || { state: 'init' }, m = view(i);
      return `  ${pad(i.label, 12)}${pad(fhrpGroup(i.vrrp), 5)}${pad(r.prio != null ? r.prio : +i.vrrp.prio || 100, 5)}${pad(r.pre ? 'P' : '', 2)}${pad(m.hsrpState, 9)}${pad(m.active || 'unknown', 17)}${pad(m.standby || 'unknown', 17)}${pad(i.vrrp.vip || '', 15)} (conf)`;
    })];
}
