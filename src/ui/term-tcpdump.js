// 主機上的 tcpdump（Ubuntu 24.04：tcpdump 4.99.4、libpcap 1.10.4）。
// 擷取到的訊框先組成真正的位元組（engine/pcap.js 的 frameBytes），這裡照 tcpdump 的 print-*.c 從位元組解碼：
// 和「匯出 .pcap」用 Wireshark 打開看到的是同一份資料。過濾式在 ui/term-bpf.js。
// 選項照 tcpdump.c 的 getopt_long（SHORTOPTS、longopts）；錯誤訊息照 tcpdump.c 與 libpcap 的 pcap_statustostr

import { getopt } from './term-id.js';
import { parse, compile, BpfErr, ip4At, ip6At, macAt } from './term-bpf.js';
import { frameBytes, txBytes } from '../engine/pcap.js';
import { tapTake } from '../engine/wire.js';

export const TD_VERSION = ['tcpdump version 4.99.4', 'libpcap version 1.10.4 (with TPACKET_V3)', 'OpenSSL 3.0.13 30 Jan 2024'];
export const TD_USAGE = [...TD_VERSION,
  'Usage: tcpdump [-AbdDefhHIJKlLnNOpqStuUvxX#] [ -B size ] [ -c count ] [--count]',
  '\t\t[ -C file_size ] [ -E algo:secret ] [ -F file ] [ -G seconds ]',
  '\t\t[ -i interface ] [ --immediate-mode ] [ -j tstamptype ]',
  '\t\t[ -M secret ] [ --number ] [ --print ] [ -Q in|out|inout ]',
  '\t\t[ -r file ] [ -s snaplen ] [ -T type ] [ --version ]',
  '\t\t[ -V file ] [ -w file ] [ -W filecount ] [ -y datalinktype ]',
  '\t\t[ --time-stamp-precision precision ] [ --micro ] [ --nano ]',
  '\t\t[ -z postrotate-command ] [ -Z user ] [ expression ]'];
const SHORTS = 'aAbB:c:C:dDeE:fF:G:hHi:Ij:JKlLm:M:nNOpqQ:r:s:StT:uUvV:w:W:xXy:z:Z:#';
const LONGS = [['buffer-size', 'B', 1], ['list-interfaces', 'D'], ['help', 'h'], ['interface', 'i', 1], ['monitor-mode', 'I'], ['time-stamp-type', 'j', 1], ['list-time-stamp-types', 'J'],
  ['micro', 'micro'], ['nano', 'nano'], ['time-stamp-precision', 'tsprec', 1], ['dont-verify-checksums', 'K'], ['list-data-link-types', 'L'], ['no-optimize', 'O'],
  ['no-promiscuous-mode', 'p'], ['direction', 'Q', 1], ['snapshot-length', 's', 1], ['absolute-tcp-sequence-numbers', 'S'], ['packet-buffered', 'U'], ['linktype', 'y', 1],
  ['immediate-mode', 'immediate'], ['relinquish-privileges', 'Z', 1], ['count', 'count'], ['fp-type', 'fptype'], ['number', '#'], ['print', 'print'], ['print-sampling', 'psamp', 1], ['version', 'version']];
export const SNAPLEN = 262144;

/** /etc/services（netbase 6.4）裡 tcpdump 會用到的：沒有 -n 的時候埠號換成名稱 */
const SERV = {
  tcp: { 20: 'ftp-data', 21: 'ftp', 22: 'ssh', 23: 'telnet', 25: 'smtp', 43: 'whois', 49: 'tacacs', 53: 'domain', 79: 'finger', 80: 'http', 88: 'kerberos', 110: 'pop3', 111: 'sunrpc', 113: 'auth', 119: 'nntp', 135: 'epmap', 139: 'netbios-ssn', 143: 'imap2', 179: 'bgp', 389: 'ldap', 443: 'https', 445: 'microsoft-ds', 465: 'submissions', 514: 'shell', 515: 'printer', 587: 'submission', 631: 'ipp', 636: 'ldaps', 830: 'netconf-ssh', 873: 'rsync', 989: 'ftps-data', 990: 'ftps', 993: 'imaps', 995: 'pop3s', 1194: 'openvpn', 1433: 'ms-sql-s', 1723: 'pptp', 1812: 'radius', 1813: 'radius-acct', 2049: 'nfs', 3260: 'iscsi-target', 3306: 'mysql', 3389: 'ms-wbt-server', 5060: 'sip', 5432: 'postgresql', 5900: 'rfb', 6379: 'redis', 6443: 'sun-sr-https', 8080: 'http-alt', 9100: 'jetdirect', 10050: 'zabbix-agent', 10051: 'zabbix-trapper' },
  udp: { 53: 'domain', 67: 'bootps', 68: 'bootpc', 69: 'tftp', 88: 'kerberos', 111: 'sunrpc', 123: 'ntp', 137: 'netbios-ns', 138: 'netbios-dgm', 161: 'snmp', 162: 'snmp-trap', 389: 'ldap', 500: 'isakmp', 514: 'syslog', 520: 'route', 546: 'dhcpv6-client', 547: 'dhcpv6-server', 623: 'asf-rmcp', 1194: 'openvpn', 1701: 'l2tp', 1812: 'radius', 1813: 'radius-acct', 1900: 'ssdp', 2049: 'nfs', 3478: 'stun', 4500: 'ipsec-nat-t', 4789: 'vxlan', 5060: 'sip', 5353: 'mdns', 5355: 'llmnr' },
};
export const servName = (n, proto) => (SERV[proto] || {})[n] || null;
export const servPort = (name, proto) => {
  const pick = (t) => { const hit = Object.entries(SERV[t]).find(([, v]) => v === String(name).toLowerCase()); return hit ? +hit[0] : null; };
  return proto === 'tcp' || proto === 'udp' ? pick(proto) : pick('tcp') ?? pick('udp');
};

const u16 = (b, o) => ((b[o] << 8) | b[o + 1]) >>> 0;
const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const hex = (n, w) => n.toString(16).padStart(w, '0');
/** 封包比 snaplen 短、或是內容不完整：tcpdump 印 [|協定] */
class Trunc extends Error { constructor(proto) { super(proto); this.proto = proto; } }

const ETHERTYPE = { 0x0800: 'IPv4', 0x0806: 'ARP', 0x8035: 'Reverse ARP', 0x86dd: 'IPv6', 0x8100: '802.1Q', 0x88a8: '802.1Q-QinQ', 0x88cc: 'LLDP', 0x8809: 'Slow Protocols', 0x888e: 'EAPOL', 0x8847: 'MPLS unicast', 0x8848: 'MPLS multicast', 0x8863: 'PPPoE D', 0x8864: 'PPPoE S', 0x9000: 'Loopback', 0x88e5: 'MACsec', 0x8902: 'CFM' };
const IPPROTO = { 0: 'Options', 1: 'ICMP', 2: 'IGMP', 4: 'IPIP', 6: 'TCP', 8: 'EGP', 9: 'IGRP', 17: 'UDP', 33: 'DCCP', 41: 'IPv6', 43: 'Routing', 44: 'Fragment', 46: 'RSVP', 47: 'GRE', 50: 'ESP', 51: 'AH', 58: 'ICMPv6', 59: 'none', 60: 'Dst-Opts', 88: 'EIGRP', 89: 'OSPF', 103: 'PIM', 108: 'Compressed IP', 112: 'VRRP', 113: 'PGM', 132: 'SCTP', 135: 'Mobility' };
/** /etc/protocols 的名稱（後面幾片的 IP 片段印這個） */
const NETDB_PROTO = { 1: 'icmp', 2: 'igmp', 4: 'ipencap', 6: 'tcp', 17: 'udp', 41: 'ipv6', 47: 'gre', 50: 'esp', 51: 'ah', 58: 'ipv6-icmp', 88: 'eigrp', 89: 'ospf', 103: 'pim', 112: 'vrrp', 132: 'sctp' };

/** 讀選項。回傳 { o, expr } 或 { lines, code }（--help、--version、錯誤） */
export function tdArgs(argv) {
  const g = getopt('tcpdump', argv, SHORTS, LONGS);
  const o = { v: 0, n: 0, t: 0, x: 0, X: 0, e: 0, q: 0, S: false, A: false, l: false, U: false, p: false, N: false, num: false, cnt: null, snap: SNAPLEN, i: null, w: null, r: null, F: null, Q: 'inout', D: false, L: false, K: false, ignored: [] };
  const bad = (t) => ({ lines: [{ t, e: true }], code: 1 });
  for (const x of g.opts) {
    if (x.err) return { lines: [{ t: x.err, e: true }, ...TD_USAGE.map((t) => ({ t, e: true }))], code: 1 };
    switch (x.id) {
      case 'h': return { lines: TD_USAGE.map((t) => ({ t })), code: 0 };
      case 'version': return { lines: TD_VERSION.map((t) => ({ t })), code: 0 };
      case 'v': o.v++; break;
      case 'n': o.n++; break;
      case 't': o.t++; break;
      case 'x': o.x++; break;
      case 'X': o.X++; break;
      case 'e': o.e++; break;
      case 'q': o.q++; break;
      case 'S': o.S = true; break;
      case 'A': o.A = true; break;
      case 'l': o.l = true; break;
      case 'U': o.U = true; break;
      case 'p': o.p = true; break;
      case 'N': o.N = true; break;
      case 'K': o.K = true; break;
      case 'D': o.D = true; break;
      case 'L': o.L = true; break;
      case '#': o.num = true; break;
      case 'c': { const n = parseInt(x.arg, 10); if (!(n > 0)) return bad(`tcpdump: invalid packet count ${x.arg}`); o.cnt = n; break; }
      case 's': { const n = /^\d+$/.test(x.arg) ? +x.arg : NaN; if (!(n >= 0) || n > 262144) return bad(`tcpdump: invalid snaplen ${x.arg}`); o.snap = n === 0 ? SNAPLEN : n; break; }
      case 'i': o.i = x.arg; break;
      case 'w': o.w = x.arg; break;
      case 'r': o.r = x.arg; break;
      case 'F': o.F = x.arg; break;
      case 'Q': { const q = String(x.arg).toLowerCase(); if (!['in', 'out', 'inout'].includes(q)) return bad(`tcpdump: unknown capture direction '${x.arg}'`); o.Q = q; break; }
      case 'B': if (!(parseInt(x.arg, 10) > 0)) return bad(`tcpdump: invalid packet buffer size ${x.arg}`); break;
      case 'y': if (!['EN10MB', 'DOCSIS', 'LINUX_SLL', 'LINUX_SLL2'].includes(String(x.arg).toUpperCase())) return bad(`tcpdump: invalid data link type ${x.arg}`); o.ignored.push('-y'); break;
      case 'Z': o.Z = x.arg; break;
      case 'immediate': case 'print': case 'micro': case 'O': case 'a': case 'b': case 'd': case 'f': case 'H': case 'I': case 'J': case 'u':
        if (!['immediate', 'print', 'micro', 'O'].includes(x.id)) o.ignored.push('-' + x.id);
        break;
      default: o.ignored.push(x.id.length === 1 ? '-' + x.id : '--' + x.id);
    }
  }
  if (o.t > 5) return bad('tcpdump: only -t, -tt, -ttt, -tttt and -ttttt are supported');
  return { o, expr: g.ops.join(' ') };
}

/**
 * -D 的清單（libpcap 的 pcap_findalldevs：照 figure of merit 排 —— 有在跑的網卡、any、lo，接著沒接線的、最後是那幾個特殊的裝置）。
 * ifs：[{ name, up, running, loop, wireless, connected }]
 */
export function tdDevices(ifs) {
  const merit = (d) => (d.up ? 0 : 0x80000000) + (d.running ? 0 : 0x40000000) + (d.na || d.wireless || d.connected || d.loop ? 0 : 0x20000000) + (d.loop ? 0x10000000 : 0);
  const all = [...ifs.filter((d) => !d.loop), { name: 'any', desc: 'Pseudo-device that captures on all interfaces', up: true, running: true, na: true, any: true }, ...ifs.filter((d) => d.loop)];
  const sorted = all.map((d, k) => ({ d, k })).sort((a, b) => merit(a.d) - merit(b.d) || a.k - b.k).map((x) => x.d);
  return [...sorted, { name: 'bluetooth-monitor', desc: 'Bluetooth Linux Monitor', wireless: true, na: true, special: true },
    { name: 'nflog', desc: 'Linux netfilter log (NFLOG) interface', na: true, special: true }, { name: 'nfqueue', desc: 'Linux netfilter queue (NFQUEUE) interface', na: true, special: true },
    { name: 'dbus-system', desc: 'D-Bus system bus', na: true, special: true }, { name: 'dbus-session', desc: 'D-Bus session bus', na: true, special: true }];
}
export function tdListLines(devs) {
  return devs.map((d, k) => {
    const fl = [d.up && 'Up', d.running && 'Running', d.loop && 'Loopback', d.wireless && 'Wireless'].filter(Boolean);
    const st = d.na ? '' : d.wireless ? (d.connected ? ', Associated' : ', Not associated') : d.loop ? '' : d.connected ? ', Connected' : ', Disconnected';
    return `${k + 1}.${d.name}${d.desc ? ` (${d.desc})` : ''} [${fl.length ? fl.join(', ') : 'none'}${st}]`;
  });
}
export const linkType = (dev) => (dev === 'any' ? 'LINUX_SLL2 (Linux cooked v2)' : 'EN10MB (Ethernet)');

// ───────────────────────── 時間 ─────────────────────────

const two = (n) => String(n).padStart(2, '0');
/** 秒數 → [整數秒, 微秒]（先換成整數的微秒，免得 0.0001 變成 0.000099） */
const usOf = (s) => { const u = Math.round(s * 1e6); return [Math.floor(u / 1e6), ((u % 1e6) + 1e6) % 1e6]; };
const frac = (s) => '.' + String(usOf(s)[1]).padStart(6, '0');
/** 時間戳記（util-print.c 的 ts_print）：預設當地的時:分:秒.微秒；-t 不印、-tt Unix 秒數、-ttt 和上一個差多少、-tttt 含日期、-ttttt 和第一個差多少 */
function stamp(S, unix) {
  const t = S.o.t;
  if (t === 1) return '';
  if (t === 2) return `${usOf(unix)[0]}${frac(unix)} `;
  if (t === 3 || t === 5) {
    const ref = t === 3 ? (S.prevTs ?? unix) : (S.firstTs ?? unix), d = unix - ref;
    const a = Math.abs(d), sec = usOf(a)[0];
    return `${d < 0 ? '-' : ' '}${two(Math.floor(sec / 3600))}:${two(Math.floor(sec / 60) % 60)}:${two(sec % 60)}${frac(a)} `;
  }
  const loc = unix + (S.tzOff || 0) * 3600, x = new Date(usOf(loc)[0] * 1000);
  const hms = `${two(x.getUTCHours())}:${two(x.getUTCMinutes())}:${two(x.getUTCSeconds())}${frac(loc)} `;
  return t === 4 ? `${x.getUTCFullYear()}-${two(x.getUTCMonth() + 1)}-${two(x.getUTCDate())} ${hms}` : hms;
}

// ───────────────────────── 傾印（-x / -X / -A）─────────────────────────

const graph = (c) => c > 0x20 && c < 0x7f;
/** print-ascii.c 的 hex_and_ascii_print_with_offset：每行 16 個位元組，"\t0x0000:  4500 0054 …  E..T..@." */
export function hexLines(b, ascii) {
  const out = [];
  for (let o = 0; o < b.length; o += 16) {
    const row = b.slice(o, o + 16);
    let hx = '';
    for (let k = 0; k < row.length; k += 2) hx += k + 1 < row.length ? ` ${hex(row[k], 2)}${hex(row[k + 1], 2)}` : ` ${hex(row[k], 2)}`;
    out.push(ascii ? `\t0x${hex(o, 4)}: ${hx.padEnd(40)}  ${[...row].map((c) => (graph(c) ? String.fromCharCode(c) : '.')).join('')}` : `\t0x${hex(o, 4)}: ${hx}`);
  }
  return out;
}
/** print-ascii.c 的 ascii_print（-A）：看得懂的字元照印，換行照換，其他的印 .（行尾的 \r 不印） */
export function asciiLines(b) {
  let s = '';
  for (let k = 0; k < b.length; k++) {
    const c = b[k];
    if (c === 13) { if (b.length - k - 1 > 1 && b[k + 1] !== 10) s += '.'; continue; }
    s += graph(c) || c === 9 || c === 32 || c === 10 ? String.fromCharCode(c) : '.';
  }
  return s.split('\n');
}

// ───────────────────────── 解碼 ─────────────────────────

/**
 * 一次擷取的狀態：選項、TCP 的起始序號表（相對序號）、名稱查詢的快取、上一個封包的時間。
 * ctx：{ name4(ip) → 名稱或 null, name6(ip) → 名稱或 null（沒有 -n 才會問；結果記下來，同一個位址只查一次）, tzOff（當地時區的小時數）}
 */
export function tdSession(o, ctx = {}) {
  return { o, ctx, seqs: new Map(), names: new Map(), prevTs: null, firstTs: null, n: 0, tzOff: ctx.tzOff || 0 };
}

const hostOf = (S, ip, v6) => {
  if (S.o.n) return ip;
  if (!S.names.has(ip)) {
    let nm = null;
    try { nm = (v6 ? S.ctx.name6 : S.ctx.name4) ? (v6 ? S.ctx.name6 : S.ctx.name4)(ip) : null; } catch { nm = null; }
    S.names.set(ip, nm);
  }
  const nm = S.names.get(ip);
  if (!nm) return ip;
  return S.o.N ? nm.split('.')[0] : nm;
};
const portOf = (S, n, proto) => (S.o.n ? String(n) : servName(n, proto) || String(n));

/**
 * 一個擷取到的訊框 → tcpdump 印的那幾行。
 * fr：{ b（位元組）, cap（檔案裡記的截短長度：-r）, unix（Unix 秒數）, ifname, ifindex, pkttype（-i any 才有：In / Out / B / M / P）}。
 * -i any 的連結層是 Linux cooked v2（SLL2）：每一行先印網路卡與方向，-e 再印 ifindex、來源的 MAC 與 ethertype；-XX 傾印的是 20 個位元組的 SLL2 標頭
 */
export function tdFormat(S, fr) {
  const o = S.o, b = fr.b.slice(0, Math.min(fr.b.length, o.snap, fr.cap || Infinity));
  S.n++;
  let line = (o.num ? `${String(S.n).padStart(5)}  ` : '') + stamp(S, fr.unix);
  if (S.firstTs == null) S.firstTs = fr.unix;
  S.prevTs = fr.unix;
  if (fr.ifname != null) {
    line += `${fr.ifname.padEnd(5)} ${fr.pkttype.padEnd(3)} `;
    const p0 = parse(b), et = p0.etype ?? 0, pk = { In: 0, B: 1, M: 2, P: 3, Out: 4 }[fr.pkttype] ?? 0;
    fr = { ...fr, sll: [et >> 8, et & 255, 0, 0, (fr.ifindex >>> 24) & 255, (fr.ifindex >>> 16) & 255, (fr.ifindex >>> 8) & 255, fr.ifindex & 255, 0, 1, pk, 6, ...b.slice(6, 12), 0, 0] };
  }
  const more = [];
  let body;
  try { body = ether(S, b, fr.b.length, more, fr); } catch (e) { if (!(e instanceof Trunc)) throw e; body = (e.partial || '') + ` [|${e.proto}]`; }
  const lines = (line + body).split('\n');
  // 傾印：-x / -X 從網路層開始（-xx / -XX 含 Ethernet 標頭），-A 印成文字
  const p = parse(b), from = o.x > 1 || o.X > 1 ? 0 : (p.l3 ?? 14);
  const dump = fr.sll && (o.x > 1 || o.X > 1) ? [...fr.sll, ...b.slice(p.l3 ?? 14)] : b.slice(from);
  if (o.X) lines.push(...hexLines(dump, true));
  else if (o.x) lines.push(...hexLines(dump, false));
  else if (o.A) lines.push(...asciiLines(dump));
  return [...lines, ...more];
}

/** print-ether.c：-e 的時候先印 MAC 與 ethertype */
function ether(S, b, wire, more, fr) {
  const o = S.o;
  if (b.length < 14) throw new Trunc('ether');
  const p = parse(b);
  let pre = '';
  const et = p.etype, tag = p.vlan != null;
  if (o.e && fr.ifname != null) {
    // print-sll.c 的 sll2_print：cooked 標頭只有來源的位址；長度是 SLL2 的 20 個位元組加上網路層
    pre = `ifindex ${fr.ifindex} ${macAt(b, 6)} ${et < 0x600 ? `802.3, length ${wire - p.l3 + 20}: ` : `ethertype ${ETHERTYPE[et] || 'Unknown'} (0x${hex(et, 4)}), length ${wire - p.l3 + 20}: `}`;
  } else if (o.e) {
    pre = `${macAt(b, 6)} > ${macAt(b, 0)}, `;
    const t0 = u16(b, 12);
    if (t0 < 0x600) pre += `802.3, length ${wire}: `;
    else {
      pre += `ethertype ${ETHERTYPE[t0] || 'Unknown'} (0x${hex(t0, 4)}), length ${wire}: `;
      if (tag) pre += `vlan ${p.vlan}, p ${p.pcp}, ethertype ${ETHERTYPE[et] || 'Unknown'} (0x${hex(et, 4)}), `;
    }
  }
  const l3 = p.l3;
  if (et < 0x600) return pre + llc(S, b, l3, et, p);
  switch (et) {
    case 0x0800: return pre + ip4(S, b, l3, p, more, fr);
    case 0x86dd: return pre + ip6(S, b, l3, p, more, fr);
    case 0x0806: return pre + arp(S, b, l3, wire - (l3));
    case 0x88cc: return pre + lldp(b, l3, b.length - l3);
    case 0x8809: return pre + slow(b, l3, b.length - l3);
    default: return o.e ? pre.replace(/: $/, '') : `${macAt(b, 6)} > ${macAt(b, 0)}, ethertype ${ETHERTYPE[et] || 'Unknown'} (0x${hex(et, 4)}), length ${wire}: `;
  }
}

/** ARP（print-arp.c） */
function arp(S, b, o0, len) {
  if (b.length < o0 + 28) throw new Trunc('arp');
  const op = u16(b, o0 + 6), sha = macAt(b, o0 + 8), spa = ip4At(b, o0 + 14), tha = macAt(b, o0 + 18), tpa = ip4At(b, o0 + 24);
  const names = { 1: 'Request', 2: 'Reply', 3: 'Reverse Request', 4: 'Reverse Reply', 8: 'Inverse Request', 9: 'Inverse Reply', 10: 'NACK Reply' };
  let s = S.o.e ? '' : 'ARP, ';
  if (S.o.v) s += 'Ethernet (len 6), IPv4 (len 4), ';
  s += `${names[op] || `Unknown (${op})`} `;
  if (op === 1) s += `who-has ${hostOf(S, tpa)}${tha !== '00:00:00:00:00:00' ? ` (${tha})` : ''} tell ${hostOf(S, spa)}`;
  else if (op === 2) s += `${hostOf(S, spa)} is-at ${sha}`;
  else s += `who-is ${tha} tell ${sha}`;
  return s + `, length ${len}`;
}

/** IPv4（print-ip.c）：-v 的時候先印標頭的欄位，下一行縮排四格 */
function ip4(S, b, at, p, more, fr) {
  const o = S.o;
  if (!p.ip) throw new Trunc('ip');
  const ip = p.ip, cap = o.e ? '' : 'IP ';
  let s = cap;
  if (o.v) {
    const fl = [ip.mf && '+', ip.df && 'DF', ip.rsvd && 'rsvd'].filter(Boolean).join(', ') || 'none';
    const ecn = ip.tos & 3, tos = ip.tos & ~3;
    s += `(tos 0x${(tos).toString(16)}${ecn === 1 ? ',ECT(1)' : ecn === 2 ? ',ECT(0)' : ecn === 3 ? ',CE' : ''}, ttl ${ip.ttl}, id ${ip.id}, offset ${ip.off}, flags [${fl}], proto ${IPPROTO[ip.p] || 'unknown'} (${ip.p}), length ${ip.tot}`;
    if (ip.hl > 20) s += `, options (${ipOpts(b, at + 20, ip.hl - 20)})`;
    s += ')\n    ';
  }
  if (p.frag) {
    return s + `${hostOf(S, ip.src)} > ${hostOf(S, ip.dst)}:${!o.n && NETDB_PROTO[ip.p] ? ` ${NETDB_PROTO[ip.p]}` : ` ip-proto-${ip.p}`}`;
  }
  const len = Math.max(0, ip.tot - ip.hl);
  return s + l4(S, b, p.l4, len, ip.p, ip.src, ip.dst, false, p, more, fr);
}
function ipOpts(b, o, n) {
  const out = [];
  for (let k = 0; k < n;) {
    const t = b[o + k];
    if (t === 0) { out.push('EOL'); break; }
    if (t === 1) { out.push('NOP'); k++; continue; }
    const l = b[o + k + 1] || 2;
    out.push(t === 0x94 ? `RA value ${u16(b, o + k + 2)}` : `unknown ${t}`);
    k += l;
  }
  return out.join(',');
}

/** IPv6（print-ip6.c）：-v 的欄位在同一行 */
function ip6(S, b, at, p, more, fr) {
  const o = S.o;
  if (!p.ip6) throw new Trunc('ip6');
  const x = p.ip6;
  let s = o.e ? '' : 'IP6 ';
  if (o.v) s += `(${x.tc ? `class 0x${hex(x.tc, 2)}, ` : ''}${x.flow ? `flowlabel 0x${hex(x.flow, 5)}, ` : ''}hlim ${x.hlim}, next-header ${IPPROTO[x.nh] || 'unknown'} (${x.nh}) payload length: ${x.plen}) `;
  const src = hostOf(S, x.src, true), dst = hostOf(S, x.dst, true);
  if (x.frag) {
    // print-frag6.c：第一片之後接著上層的內容；後面幾片只有位址與 frag
    const fl = x.plen - 8 - (x.frag.off ? 0 : 0);
    const fs = o.v ? `frag (0x${hex(x.frag.id, 8)}:${x.frag.off}|${fl})` : `frag (${x.frag.off}|${fl})`;
    if (x.frag.off) return s + `${src} > ${dst}: ${fs}`;
    return s + `${src} > ${dst}: ${fs} ` + l4(S, b, p.l4, p.l4len, x.frag.nh, x.src, x.dst, true, p, more, fr, true);
  }
  return s + l4(S, b, p.l4, p.l4len, x.nh, x.src, x.dst, true, p, more, fr);
}

/** 第四層：TCP / UDP 自己印位址與埠，其他的先印「來源 > 目的: 」 */
function l4(S, b, at, len, proto, src, dst, v6, p, more, fr, noAddr) {
  const H = (x) => hostOf(S, x, v6);
  const addr = noAddr ? '' : `${H(src)} > ${H(dst)}: `;
  switch (proto) {
    case 6: return tcp(S, b, at, len, src, dst, v6, fr, noAddr);
    case 17: return udp(S, b, at, len, src, dst, v6, p, more, fr, noAddr);
    case 1: return addr + icmp(S, b, at, len, more);
    case 58: return addr + icmp6(S, b, at, len, v6);
    case 2: return addr + igmp(b, at, len);
    case 89: return addr + ospf(b, at, len);
    case 88: return addr + eigrp(b, at, len);
    case 103: return addr + `PIMv${b[at] >> 4}, ${{ 0: 'Hello', 1: 'Register', 2: 'Register Stop', 3: 'Join / Prune', 4: 'Bootstrap', 5: 'Assert' }[b[at] & 15] || 'Unknown Type'}, length ${len}`;
    case 112: return addr + vrrp(b, at, len, p.ip ? p.ip.ttl : 255);
    case 47: return addr + gre(S, b, at, len, more, fr);
    case 50: return addr + `ESP(spi=0x${hex(u32(b, at), 8)},seq=0x${u32(b, at + 4).toString(16)}), length ${len}`;
    case 4: return addr + `IP ${ip4At(b, at + 12)} > ${ip4At(b, at + 16)}: ipip-proto-4 ${len}`;
    case 41: return addr + 'ip-proto-41 ' + len;
    default: return addr + `ip-proto-${proto} ${len}`;
  }
}

const TCP_OPT = (b, o, n) => {
  const out = [];
  for (let k = 0; k < n;) {
    const t = b[o + k];
    if (t === 0) { out.push('eol'); break; }
    if (t === 1) { out.push('nop'); k++; continue; }
    const l = b[o + k + 1];
    if (!l || l < 2) { out.push(`opt-${t}:`); break; }
    if (t === 2) out.push(`mss ${u16(b, o + k + 2)}`);
    else if (t === 3) out.push(`wscale ${b[o + k + 2]}`);
    else if (t === 4) out.push('sackOK');
    else if (t === 5) out.push(`sack ${(l - 2) / 8} ${Array.from({ length: (l - 2) / 8 }, (_, j) => `{${u32(b, o + k + 2 + j * 8)}:${u32(b, o + k + 6 + j * 8)}}`).join('')}`);
    else if (t === 8) out.push(`TS val ${u32(b, o + k + 2)} ecr ${u32(b, o + k + 6)}`);
    else if (t === 19) out.push('md5shared secret not supplied with -M, can\'t check - ' + Array.from({ length: l - 2 }, (_, j) => hex(b[o + k + 2 + j], 2)).join(''));
    else out.push(`opt-${t}:${Array.from({ length: l - 2 }, (_, j) => hex(b[o + k + 2 + j], 2)).join('')}`);
    k += l;
  }
  return out.join(',');
};
/** 第四層的檢查碼（含虛擬標頭） */
function l4sum(b, at, len, proto, src, dst, v6) {
  const ph = [];
  if (v6) { ph.push(...src, ...dst, 0, 0, len >> 8, len & 255, 0, 0, 0, proto); } else { const a = src.split('.').map(Number), c = dst.split('.').map(Number); ph.push(...a, ...c, 0, proto, len >> 8, len & 255); }
  let s = 0;
  const add = (arr) => { for (let k = 0; k < arr.length; k += 2) s += (arr[k] << 8) + (arr[k + 1] || 0); };
  add(ph); add(b.slice(at, at + len));
  while (s >>> 16) s = (s & 0xffff) + (s >>> 16);
  return s;
}
/** print-icmp.c 的 icmp_tstamp_print：UTC 午夜起的毫秒印成 時:分:秒.毫秒（沒有檢查範圍） */
const tstamp = (v) => { const ms = v % 1000, t = Math.floor(v / 1000), sec = t % 60, mn = Math.floor(t / 60) % 60, hr = Math.floor(t / 3600); return `${String(hr).padStart(2, '0')}:${String(mn).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(ms).padStart(3, '0')}`; };
const v6bytes = (s) => { const out = []; const full = s.includes('::') ? (() => { const [a, c] = s.split('::'); const A = a ? a.split(':') : [], C = c ? c.split(':') : []; return [...A, ...new Array(8 - A.length - C.length).fill('0'), ...C]; })() : s.split(':'); for (const w of full) { const n = parseInt(w, 16) || 0; out.push(n >> 8, n & 255); } return out; };

/** TCP（print-tcp.c）：相對序號（看到 SYN-ACK 或第一個帶 ACK 的區段之後）、選項、內容（HTTP / FTP 印第一行） */
function tcp(S, b, at, len, src, dst, v6, fr, noAddr) {
  const o = S.o;
  if (b.length < at + 20) throw new Trunc('tcp');
  const sport = u16(b, at), dport = u16(b, at + 2), seq = u32(b, at + 4), ack = u32(b, at + 8), off = (b[at + 12] >> 4) * 4, fl = b[at + 13], win = u16(b, at + 14), sum = u16(b, at + 16), urp = u16(b, at + 18);
  const H = (x) => hostOf(S, x, v6);
  let s = noAddr ? '' : `${H(src)}.${portOf(S, sport, 'tcp')} > ${H(dst)}.${portOf(S, dport, 'tcp')}: `;
  const plen = Math.max(0, len - off);
  if (o.q) return s + `tcp ${plen}`;
  const letters = [[0x01, 'F'], [0x02, 'S'], [0x04, 'R'], [0x08, 'P'], [0x10, '.'], [0x20, 'U'], [0x40, 'E'], [0x80, 'W']].filter(([m]) => fl & m).map(([, c]) => c).join('') || 'none';
  s += `Flags [${letters}]`;
  if (o.v && !o.K) {
    const sb = v6 ? v6bytes(src) : src, db = v6 ? v6bytes(dst) : dst;
    const calc = l4sum(b, at, len, 6, sb, db, v6);
    if (calc === 0xffff) s += `, cksum 0x${hex(sum, 4)} (correct)`;
    else { const bb = [...b]; bb[at + 16] = 0; bb[at + 17] = 0; const c = (~l4sum(bb, at, len, 6, sb, db, v6)) & 0xffff; s += `, cksum 0x${hex(sum, 4)} (incorrect -> 0x${hex(c, 4)})`; }
  }
  // 相對序號：照 tcp_seq_hash 的作法（兩個方向共用一筆，埠號大的那一邊算反方向）
  let rs = seq, ra = ack;
  if (!o.S && (fl & 0x10) && !(fl & 0x04)) {
    const rev = sport > dport || (sport === dport && src > dst);
    const key = rev ? `${dst}|${src}|${dport}|${sport}` : `${src}|${dst}|${sport}|${dport}`;
    const th = S.seqs.get(key);
    if (!th || (fl & 0x02)) S.seqs.set(key, rev ? { ack: seq, seq: (ack - 1) >>> 0 } : { seq, ack: (ack - 1) >>> 0 });
    else if (rev) { rs = (seq - th.ack) >>> 0; ra = (ack - th.seq) >>> 0; } else { rs = (seq - th.seq) >>> 0; ra = (ack - th.ack) >>> 0; }
  }
  if (o.v > 1 || plen > 0 || (fl & 0x07)) { s += `, seq ${rs}`; if (plen > 0) s += `:${(rs + plen) >>> 0}`; }
  if (fl & 0x10) s += `, ack ${ra}`;
  s += `, win ${win}`;
  if (fl & 0x20) s += `, urg ${urp}`;
  if (off > 20) s += `, options [${TCP_OPT(b, at + 20, off - 20)}]`;
  s += `, length ${plen}`;
  if (plen > 0) { // 內容沒有擷取到（-s 太小）也照樣交給印法：HTTP 只印名稱、FTP 是 [|ftp]
    const pay = b.slice(at + off, at + off + plen), has = (n) => sport === n || dport === n;
    // print-tcp.c 照埠號交給各自的印法：HTTP_PORT 80、HTTP_PORT_ALT 8080；FTP 21、SMTP 25（587 不算，照一般的 TCP 印）
    if (has(80) || has(8080)) s += txt(S, pay, plen, 'HTTP', HTTP_CMDS);
    else if (has(21)) s += txt(S, pay, plen, 'FTP', null);
    else if (has(25)) s += txt(S, pay, plen, 'SMTP', null);
    else if (has(22) && pay[0] === 0x53 && String.fromCharCode(...pay.slice(0, 4)) === 'SSH-') { const e = pay.indexOf(13); s += ': ' + String.fromCharCode(...pay.slice(0, e > 0 ? e : pay.length)); }
  }
  return s;
}
// print-http.c 的 httpcmds（含 WebDAV；沒有 PATCH）
const HTTP_CMDS = ['GET', 'PUT', 'COPY', 'HEAD', 'LOCK', 'MOVE', 'POLL', 'POST', 'BCOPY', 'BMOVE', 'MKCOL', 'TRACE', 'LABEL', 'MERGE', 'DELETE', 'SEARCH', 'UNLOCK', 'REPORT', 'UPDATE', 'NOTIFY',
  'BDELETE', 'CONNECT', 'OPTIONS', 'CHECKIN', 'PROPFIND', 'CHECKOUT', 'CCM_POST', 'SUBSCRIBE', 'PROPPATCH', 'BPROPFIND', 'BPROPPATCH', 'UNCHECKOUT', 'MKACTIVITY', 'MKWORKSPACE', 'UNSUBSCRIBE',
  'RPC_CONNECT', 'VERSION-CONTROL', 'BASELINE-CONTROL'];
const isPrint = (c) => c >= 0x20 && c < 0x7f;
/** util-print.c 的 fetch_token：可以印的 ASCII 字元直到空白或行尾；回傳 [字, 下一個字從哪裡開始]（0：不是一個字） */
function fetchToken(p, idx, len) {
  let t = '';
  for (; idx < len; idx++) {
    if (idx >= p.length) return ['', 0];
    const c = p[idx];
    if (c > 0x7f) return ['', 0];
    if (c === 0x20 || c === 9 || c === 13 || c === 10) break;
    if (!isPrint(c) || t.length + 2 > 128) return ['', 0];
    t += String.fromCharCode(c);
  }
  if (!t) return ['', 0];
  // 跳過後面的空白，直到行尾或下一個字（Tab 不是可以印的字元：停在那裡）
  for (; idx < len && idx < p.length; idx++) if (p[idx] !== 0x20) break;
  return [t, idx];
}
/**
 * util-print.c 的 txtproto_print：協定的名稱一定印；cmds 有給（HTTP）的話，第一個字是要求的方法、或第二個字是三位數的回應碼，才印內容 ——
 * 回應本體接下來的區段只印「HTTP」。FTP、SMTP 不檢查（cmds 是 NULL）。不加 -v 印第一行，-v 印 length 與每一行。
 * print_txt_line：CR LF 或 LF 是一行的結尾；遇到不能印的字元（Tab 除外）、CR 後面不是 LF 就停（那一行不印）；
 * 到資料的結尾都還沒有行尾：印出來再加 [|http]；擷取的長度（-s）不夠：[|http]
 */
function txt(S, pay, len, name, cmds) {
  let show = !cmds;
  if (cmds) {
    let [t, i] = fetchToken(pay, 0, len);
    if (i) {
      if (cmds.includes(t.toUpperCase())) show = true;
      [t, i] = fetchToken(pay, i, len);
      if (i && /^\d{3}$/.test(t)) show = true;
    }
  }
  let s = name;
  if (!show) return ': ' + s;
  const trunc = ' [|' + name.toLowerCase() + ']', str = (a, z) => String.fromCharCode(...pay.slice(a, z));
  const line = (idx, pre) => {
    const st = idx;
    while (idx < len) {
      if (idx >= pay.length) return [trunc, 0];
      const c = pay[idx];
      if (c === 10) return [pre + str(st, idx), idx + 1];
      if (c === 13) {
        if (idx + 1 >= len) return ['', 0];
        if (idx + 1 >= pay.length) return [trunc, 0];
        return pay[idx + 1] === 10 ? [pre + str(st, idx), idx + 2] : ['', 0];
      }
      if (!isPrint(c) && c !== 9) return ['', 0];
      idx++;
    }
    return [pre + str(st, idx) + trunc, 0];
  };
  if (S.o.v) {
    s += ', length: ' + len;
    for (let idx = 0; idx < len;) { const [t, n] = line(idx, '\n\t'); s += t; if (!n) break; idx = n; }
  } else s += line(0, ': ')[0];
  return ': ' + s;
}

/** UDP（print-udp.c）：埠號決定內容怎麼解 */
function udp(S, b, at, len, src, dst, v6, p, more, fr, noAddr) {
  const o = S.o;
  if (b.length < at + 8) throw new Trunc('udp');
  const sport = u16(b, at), dport = u16(b, at + 2), ulen = u16(b, at + 4), sum = u16(b, at + 6);
  const H = (x) => hostOf(S, x, v6), pl = Math.max(0, ulen - 8), d = at + 8;
  let s = noAddr ? '' : `${H(src)}.${portOf(S, sport, 'udp')} > ${H(dst)}.${portOf(S, dport, 'udp')}: `;
  if (o.q) return s + `UDP, length ${pl}`;
  if (o.v > 1 && !o.K) {
    const sb = v6 ? v6bytes(src) : src, db = v6 ? v6bytes(dst) : dst;
    if (sum === 0 && !v6) s += '[no cksum] ';
    else { const calc = l4sum(b, at, ulen, 17, sb, db, v6); if (calc === 0xffff) s += '[udp sum ok] '; else { const bb = [...b]; bb[at + 6] = 0; bb[at + 7] = 0; const c = (~l4sum(bb, at, ulen, 17, sb, db, v6)) & 0xffff; s += `[bad udp cksum 0x${hex(sum, 4)} -> 0x${hex(c || 0xffff, 4)}!] `; } }
  }
  const has = (n) => sport === n || dport === n;
  try {
    if (has(53) || has(5353)) return s + dns(S, b, d, pl);
    if (has(67) || has(68)) return s + bootp(S, b, d, pl);
    if (has(69)) return s + tftp(b, d, pl);
    if (has(123)) return s + `NTPv${(b[d] >> 3) & 7}, ${{ 0: 'unspecified', 1: 'symmetric active', 2: 'symmetric passive', 3: 'Client', 4: 'Server', 5: 'Broadcast', 6: 'Control Message', 7: 'Reserved' }[b[d] & 7]}, length ${pl}`;
    if (has(161) || has(162)) return s + snmp(b, d, pl);
    if (has(514)) return s + syslog(b, d, pl);
    if (has(520)) return s + `RIPv${b[d + 1]}, ${{ 1: 'Request', 2: 'Response', 3: 'Trace on', 4: 'Trace off', 5: 'Poll', 6: 'Poll Entry' }[b[d]] || `unknown command (${b[d]})`}, length: ${pl}`;
    if (has(1985)) return s + hsrp(b, d, pl);
    if (has(1812) || has(1813)) return s + radius(b, d, pl);
    if (has(4500)) {
      // NAT-T：前四個位元組是 0 的是 IKE，否則是 ESP
      if (pl === 1 && b[d] === 0xff) return s + 'isakmp-nat-keep-alive';
      if (u32(b, d) !== 0) return s + `UDP-encap: ESP(spi=0x${hex(u32(b, d), 8)},seq=0x${u32(b, d + 4).toString(16)}), length ${pl}`;
      return s + isakmp(b, d + 4, pl - 4);
    }
    if (has(500)) return s + isakmp(b, d, pl);
    if (dport === 4789) return s + vxlan(S, b, d, pl, more, fr);
  } catch (e) { if (e instanceof Trunc) { e.partial = s; throw e; } throw e; }
  return s + `UDP, length ${pl}`;
}

/** DNS 的名稱（有壓縮的指標） */
function dname(b, base, o, end) {
  const out = [];
  let k = o, jumped = false, next = null, guard = 0;
  for (;;) {
    if (k >= end || guard++ > 64) throw new Trunc('domain');
    const l = b[k];
    if (l === 0) { k++; break; }
    if ((l & 0xc0) === 0xc0) { if (!jumped) next = k + 2; k = base + (((l & 0x3f) << 8) | b[k + 1]); jumped = true; continue; }
    out.push(String.fromCharCode(...b.slice(k + 1, k + 1 + l)));
    k += 1 + l;
  }
  return { name: out.length ? out.join('.') + '.' : '.', next: jumped ? next : k };
}
const DNS_TYPE = { 1: 'A', 2: 'NS', 5: 'CNAME', 6: 'SOA', 12: 'PTR', 15: 'MX', 16: 'TXT', 28: 'AAAA', 33: 'SRV', 35: 'NAPTR', 41: 'OPT', 43: 'DS', 46: 'RRSIG', 47: 'NSEC', 48: 'DNSKEY', 64: 'SVCB', 65: 'HTTPS', 252: 'AXFR', 255: 'ANY' };
const RCODE = { 0: '', 1: ' FormErr', 2: ' ServFail', 3: ' NXDomain', 4: ' NotImp', 5: ' Refused' };
/** print-domain.c：查詢是「id+ A? 名稱. (長度)」，回應是「id* 1/0/0 A 位址 (長度)」 */
function dns(S, b, o, len) {
  const end = Math.min(b.length, o + len);
  if (end < o + 12) throw new Trunc('domain');
  const id = u16(b, o), fl = u16(b, o + 2), qd = u16(b, o + 4), an = u16(b, o + 6), ns = u16(b, o + 8), ar = u16(b, o + 10);
  const qr = fl & 0x8000, op = (fl >> 11) & 15, aa = fl & 0x0400, tc = fl & 0x0200, rd = fl & 0x0100, ra = fl & 0x0080, ad = fl & 0x0020, cd = fl & 0x0010, rc = fl & 15;
  const OPS = ['', ' inv_q', ' stat', ' op3', ' notify', ' update', ' op6', ' op7', ' op8', ' updateA', ' updateD', ' updateDA', ' updateM', ' updateMA', ' zoneInit', ' zoneRef'];
  let k = o + 12, s;
  const q = () => { const n = dname(b, o, k, end); k = n.next; const t = u16(b, k), c = u16(b, k + 2); k += 4; return ` ${DNS_TYPE[t] || 'Type' + t}${c !== 1 ? ` ${c === 3 ? 'CH' : c === 255 ? 'ANY' : 'C' + c}` : ''}? ${n.name}`; };
  const rr = () => {
    const n = dname(b, o, k, end); k = n.next;
    const t = u16(b, k), rl = u16(b, k + 8), d = k + 10;
    k = d + rl;
    let x = (S.o.v ? ` ${n.name}` : '') + ` ${DNS_TYPE[t] || 'Type' + t}`;
    if (t === 1) x += ` ${ip4At(b, d)}`;
    else if (t === 28) x += ` ${ip6At(b, d)}`;
    else if (t === 5 || t === 2 || t === 12) x += ` ${dname(b, o, d, end).name}`;
    else if (t === 15) x += ` ${dname(b, o, d + 2, end).name} ${u16(b, d)}`;
    else if (t === 16) { let j = d; while (j < d + rl) { const l = b[j]; x += ` "${String.fromCharCode(...b.slice(j + 1, j + 1 + l))}"`; j += 1 + l; } }
    else if (t === 6 && S.o.v) { const m = dname(b, o, d, end), r = dname(b, o, m.next, end), z = r.next; x += ` ${m.name} ${r.name} ${u32(b, z)} ${u32(b, z + 4)} ${u32(b, z + 8)} ${u32(b, z + 12)} ${u32(b, z + 16)}`; }
    return x;
  };
  if (qr) {
    s = `${id}${OPS[op]}${RCODE[rc] ?? ` Resp${rc}`}${aa ? '*' : ''}${ra ? '' : '-'}${tc ? '|' : ''}${ad ? '$' : ''}`;
    if (qd !== 1) s += ` [${qd}q]`;
    for (let j = 0; j < qd; j++) { const x = q(); if (S.o.v > 1) s += (j ? ',' : '') + ' q:' + x; }
    s += ` ${an}/${ns}/${ar}`;
    for (let j = 0; j < an; j++) s += (j ? ',' : '') + rr();
    if (S.o.v > 1) {
      if (ns) { s += ' ns:'; for (let j = 0; j < ns; j++) s += (j ? ',' : '') + rr(); }
      if (ar) { s += ' ar:'; for (let j = 0; j < ar; j++) s += (j ? ',' : '') + rr(); }
    }
  } else {
    s = `${id}${OPS[op]}${rd ? '+' : ''}${cd ? '%' : ''}`;
    if (fl & 0x6cf) s += ` [b2&3=0x${(fl).toString(16)}]`;
    if (an) s += ` [${an}a]`;
    if (qd !== 1) s += ` [${qd}q]`;
    if (ns) s += ` [${ns}n]`;
    if (ar) s += ` [${ar}au]`;
    if (qd) s += q();
  }
  return s + ` (${len})`;
}

/** BOOTP / DHCP（print-bootp.c）：沒有 -v 只有一行，-v 再印位址與選項 */
function bootp(S, b, o, len) {
  if (b.length < o + 240) throw new Trunc('bootp');
  const op = b[o], htype = b[o + 1], hlen = b[o + 2], hops = b[o + 3], xid = u32(b, o + 4), secs = u16(b, o + 8), flags = u16(b, o + 10);
  const chaddr = macAt(b, o + 28);
  let s = `BOOTP/DHCP, ${op === 1 ? 'Request' : op === 2 ? 'Reply' : `unknown (0x${hex(op, 2)})`}`;
  if (htype === 1 && hlen === 6 && op === 1) s += ` from ${chaddr}`;
  s += `, length ${len}`;
  if (!S.o.v) return s;
  if (htype !== 1) s += `, htype ${htype}`;
  if (hlen !== 6) s += `, hlen ${hlen}`;
  if (hops) s += `, hops ${hops}`;
  s += `, xid 0x${xid.toString(16)}`;
  if (secs) s += `, secs ${secs}`;
  s += `, Flags [${flags & 0x8000 ? 'Broadcast' : 'none'}]${S.o.v > 1 ? ` (0x${hex(flags, 4)})` : ''}`;
  const ipf = [['Client-IP', 12], ['Your-IP', 16], ['Server-IP', 20], ['Gateway-IP', 24]];
  for (const [n, at] of ipf) if (u32(b, o + at)) s += `\n\t  ${n} ${ip4At(b, o + at)}`;
  if (htype === 1 && hlen === 6) s += `\n\t  Client-Ethernet-Address ${chaddr}`;
  if (u32(b, o + 236) === 0x63825363) {
    s += '\n\t  Vendor-rfc1048 Extensions\n\t    Magic Cookie 0x63825363';
    const NAMES = { 1: 'Subnet-Mask', 3: 'Default-Gateway', 6: 'Domain-Name-Server', 12: 'Hostname', 15: 'Domain-Name', 50: 'Requested-IP', 51: 'Lease-Time', 53: 'DHCP-Message', 54: 'Server-ID', 55: 'Parameter-Request', 57: 'MSZ', 58: 'RN', 59: 'RB', 61: 'Client-ID' };
    const MSG = { 1: 'Discover', 2: 'Offer', 3: 'Request', 4: 'Decline', 5: 'ACK', 6: 'NACK', 7: 'Release', 8: 'Inform' };
    for (let k = o + 240; k < b.length;) {
      const t = b[k];
      if (t === 0) { k++; continue; }
      if (t === 255) break;
      const l = b[k + 1], v = k + 2;
      let val = '';
      if (t === 53) val = MSG[b[v]] || `Unknown (${b[v]})`;
      else if ([1, 3, 6, 50, 54].includes(t)) val = Array.from({ length: l / 4 }, (_, j) => ip4At(b, v + j * 4)).join(',');
      else if ([51, 58, 59].includes(t)) val = String(u32(b, v));
      else if ([12, 15].includes(t)) val = `"${String.fromCharCode(...b.slice(v, v + l))}"`;
      s += `\n\t    ${NAMES[t] || `T${t}`} (${t}), length ${l}${l > 0 ? ': ' : ''}${val}`;
      k = v + l;
    }
  }
  return s;
}

function tftp(b, o, len) {
  const op = u16(b, o), N = { 1: 'RRQ', 2: 'WRQ', 3: 'DATA', 4: 'ACK', 5: 'ERROR', 6: 'OACK' };
  let s = `TFTP, length ${len}, ${N[op] || `tftp-#${op}`}`;
  if (op === 1 || op === 2) {
    const rest = String.fromCharCode(...b.slice(o + 2, o + len)).split('\0');
    s += ` "${rest[0] || ''}" ${rest[1] || ''}`;
  } else if (op === 3 || op === 4) s += ` block ${u16(b, o + 2)}`;
  return s;
}
/** SNMP（print-snmp.c）：v1 / v2c 印 community 與 PDU 的種類 */
function snmp(b, o, len) {
  if (b[o] !== 0x30) return `[|snmp]`;
  let k = o + 2;
  if (b[o + 1] & 0x80) k = o + 2 + (b[o + 1] & 0x7f);
  const ver = b[k + 2];
  k += 3;
  if (ver === 3) return ` F=r U="" [!scoped PDU]`;
  const cl = b[k + 1], comm = String.fromCharCode(...b.slice(k + 2, k + 2 + cl));
  k += 2 + cl;
  const PDU = { 0xa0: 'GetRequest', 0xa1: 'GetNextRequest', 0xa2: 'GetResponse', 0xa3: 'SetRequest', 0xa4: 'Trap', 0xa5: 'GetBulk', 0xa6: 'Inform', 0xa7: 'V2Trap', 0xa8: 'Report' };
  return ` ${ver === 0 ? '' : ''}C="${comm}" ${PDU[b[k]] || 'unknown'}(${b[k + 1]}) `;
}
function syslog(b, o, len) {
  const t = String.fromCharCode(...b.slice(o, o + len)), m = t.match(/^<(\d{1,3})>/);
  if (!m) return `SYSLOG, length: ${len}`;
  const pri = +m[1], FAC = ['kernel', 'user', 'mail', 'daemon', 'auth', 'syslog', 'lpr', 'news', 'uucp', 'cron', 'authpriv', 'ftp', 'ntp', 'security', 'console', 'cron', 'local0', 'local1', 'local2', 'local3', 'local4', 'local5', 'local6', 'local7'];
  const SEV = ['emergency', 'alert', 'critical', 'error', 'warning', 'notice', 'info', 'debug'];
  return `SYSLOG ${FAC[pri >> 3] || 'unknown'}.${SEV[pri & 7]}, length: ${len}`;
}
function hsrp(b, o, len) {
  const ver = b[o];
  if (ver !== 0) return `HSRPv${ver}`;
  const ops = ['hello', 'coup', 'resign'], st = { 0: 'initial', 1: 'learn', 2: 'listen', 4: 'speak', 8: 'standby', 16: 'active' };
  return `HSRPv0-${ops[b[o + 1]] || `unknown (${b[o + 1]})`} ${len}: state=${st[b[o + 2]] || `Unknown (${b[o + 2]})`} group=${b[o + 6]} ${b[o + 7] ? `[reserved=${b[o + 7]}!] ` : ''}addr=${ip4At(b, o + 16)}`;
}
function radius(b, o, len) {
  const C = { 1: 'Access-Request', 2: 'Access-Accept', 3: 'Access-Reject', 4: 'Accounting-Request', 5: 'Accounting-Response', 11: 'Access-Challenge', 12: 'Status-Server', 13: 'Status-Client' };
  return `RADIUS, ${C[b[o]] || 'Unknown Command'} (${b[o]}), id: 0x${hex(b[o + 1], 2)} length: ${u16(b, o + 2)}`;
}
function isakmp(b, o, len) {
  if (len < 28) return 'isakmp: [|isakmp]';
  const ver = b[o + 17] >> 4, et = b[o + 18], fl = b[o + 19];
  if (ver === 2) {
    const E = { 34: 'ikev2_init', 35: 'ikev2_auth', 36: 'child_sa', 37: 'inf2' };
    return `isakmp: ${et === 34 ? 'parent_sa' : 'child_sa'} ${E[et] || `#${et}`}[${fl & 0x08 ? 'I' : ''}${fl & 0x20 ? 'R' : ''}]`;
  }
  const E1 = { 2: 'ident', 4: 'agg', 5: 'inf', 32: 'oakley-quick' };
  return `isakmp: phase ${et === 32 ? 2 : 1} ${u32(b, o + 8) ? 'R' : 'I'} ${E1[et] || `#${et}`}`;
}
function vxlan(S, b, o, len, more, fr) {
  const fl = b[o], vni = (b[o + 4] << 16) | (b[o + 5] << 8) | b[o + 6];
  const inner = b.slice(o + 8);
  let tail = '';
  if (inner.length >= 14) { try { tail = ether({ ...S, o: { ...S.o, e: 0 } }, inner, inner.length, more, { ...fr, ifname: null }); } catch (e) { tail = e instanceof Trunc ? `[|${e.proto}]` : ''; } }
  return `VXLAN, flags [${fl & 0x08 ? 'I' : '.'}] (0x${hex(fl, 2)}), vni ${vni}\n` + tail;
}

/** ICMP（print-icmp.c） */
function icmp(S, b, at, len, more) {
  if (b.length < at + 8) throw new Trunc('icmp');
  const t = b[at], c = b[at + 1];
  let str;
  const quoted = () => {
    const q = at + 8;
    if (b.length < q + 20) return null;
    const qp = b[q + 9], qhl = (b[q] & 15) * 4, qd = ip4At(b, q + 16);
    return { qp, qd, port: b.length >= q + qhl + 4 ? u16(b, q + qhl + 2) : null };
  };
  switch (t) {
    case 0: case 8: str = `echo ${t === 8 ? 'request' : 'reply'}, id ${u16(b, at + 4)}, seq ${u16(b, at + 6)}`; break;
    case 3: {
      const q = quoted(), d = q ? hostOf(S, q.qd) : '?';
      if (c === 0) str = `net ${d} unreachable`;
      else if (c === 1) str = `host ${d} unreachable`;
      else if (c === 2) str = `${d} protocol ${q ? q.qp : 0} unreachable`;
      else if (c === 3) str = q && q.qp === 6 ? `${d} tcp port ${portOf(S, q.port, 'tcp')} unreachable` : q && q.qp === 17 ? `${d} udp port ${portOf(S, q.port, 'udp')} unreachable` : `${d} protocol ${q ? q.qp : 0} port ${q && q.port} unreachable`;
      else if (c === 4) { const mtu = u16(b, at + 6); str = mtu ? `${d} unreachable - need to frag (mtu ${mtu})` : `${d} unreachable - need to frag`; }
      else if (c === 9) str = `net ${d} unreachable - admin prohibited`;
      else if (c === 10) str = `host ${d} unreachable - admin prohibited`;
      else if (c === 13) str = `host ${d} unreachable - admin prohibited filter`;
      else str = `${d} unreachable - #${c}`;
      break;
    }
    case 11: str = c === 0 ? 'time exceeded in-transit' : c === 1 ? 'ip reassembly time exceeded' : `time exceeded-#${c}`; break;
    case 5: str = `redirect ${ip4At(b, at + 24)} to ${c === 1 ? 'host' : 'net'} ${ip4At(b, at + 4)}`; break;
    case 4: str = 'source quench'; break;
    // print-icmp.c：reply 再印 originate / receive / transmit（UTC 午夜起的毫秒，icmp_tstamp_print）
    case 13: str = `time stamp query id ${u16(b, at + 4)} seq ${u16(b, at + 6)}`; break;
    case 14: str = `time stamp reply id ${u16(b, at + 4)} seq ${u16(b, at + 6)}: org ${tstamp(u32(b, at + 8))}, recv ${tstamp(u32(b, at + 12))}, xmit ${tstamp(u32(b, at + 16))}`; break;
    default: str = `type-#${t}`;
  }
  let s = `ICMP ${str}, length ${len}`;
  // -v：錯誤訊息裡夾帶的原始封包，另起一行
  if (S.o.v && (t === 3 || t === 11) && b.length >= at + 28) {
    const q = at + 8, qhl = (b[q] & 15) * 4, qtot = u16(b, q + 2), qp = b[q + 9];
    const fl = [(u16(b, q + 6) & 0x2000) && '+', (u16(b, q + 6) & 0x4000) && 'DF'].filter(Boolean).join(', ') || 'none';
    let inner = `IP (tos 0x${b[q + 1].toString(16)}, ttl ${b[q + 8]}, id ${u16(b, q + 4)}, offset ${(u16(b, q + 6) & 0x1fff) * 8}, flags [${fl}], proto ${IPPROTO[qp] || 'unknown'} (${qp}), length ${qtot})\n    `;
    const qs = ip4At(b, q + 12), qd = ip4At(b, q + 16), l = q + qhl;
    if ((qp === 17 || qp === 6) && b.length >= l + 4) inner += `${hostOf(S, qs)}.${portOf(S, u16(b, l), qp === 6 ? 'tcp' : 'udp')} > ${hostOf(S, qd)}.${portOf(S, u16(b, l + 2), qp === 6 ? 'tcp' : 'udp')}: ${qp === 17 ? `UDP, length ${Math.max(0, u16(b, l + 4) - 8)}` : '[|tcp]'}`;
    else if (qp === 1 && b.length >= l + 8) inner += `${hostOf(S, qs)} > ${hostOf(S, qd)}: ICMP echo request, id ${u16(b, l + 4)}, seq ${u16(b, l + 6)}, length ${qtot - qhl}`;
    else inner += `${hostOf(S, qs)} > ${hostOf(S, qd)}: ip-proto-${qp}`;
    s += '\n\t' + inner;
  }
  return s;
}

/** ICMPv6（print-icmp6.c） */
function icmp6(S, b, at, len) {
  if (b.length < at + 4) throw new Trunc('icmp6');
  const t = b[at], c = b[at + 1];
  const N = { 1: 'destination unreachable', 2: 'packet too big', 3: 'time exceeded in-transit', 4: 'parameter problem', 128: 'echo request', 129: 'echo reply', 130: 'multicast listener query', 131: 'multicast listener report', 132: 'multicast listener done', 133: 'router solicitation', 134: 'router advertisement', 135: 'neighbor solicitation', 136: 'neighbor advertisement', 137: 'redirect', 143: 'multicast listener report v2' };
  let s = `ICMP6, ${N[t] || `unknown icmp6 type (${t})`}`;
  const H = (o) => hostOf(S, ip6At(b, o), true);
  const verboseLen = [133, 134, 135, 136, 137].includes(t);
  if (S.o.v && verboseLen) s += `, length ${len}`;
  switch (t) {
    case 1: {
      const q = at + 8, qd = b.length >= q + 40 ? H(q + 24) : '?';
      if (c === 0) s += `, unreachable route ${qd}`;
      else if (c === 1) s += `,  unreachable prohibited ${qd}`;
      else if (c === 2) s += `, beyond scope ${qd}`;
      else if (c === 3) s += `, unreachable address ${qd}`;
      else if (c === 4) { const nh = b[q + 6], l = q + 40, pt = b.length >= l + 4 ? u16(b, l + 2) : 0; s += nh === 6 ? `, ${qd} tcp port ${portOf(S, pt, 'tcp')}` : nh === 17 ? `, ${qd} udp port ${portOf(S, pt, 'udp')}` : `, ${qd} protocol ${nh} port ${pt} unreachable`; }
      else s += `, unknown unreach code (${c})`;
      break;
    }
    case 2: s += `, mtu ${u32(b, at + 4)}`; break;
    case 3: s += c === 0 ? (b.length >= at + 48 ? ` for ${H(at + 32)}` : '') : c === 1 ? ' (reassembly)' : `, unknown code (${c})`; break;
    case 128: case 129: s += `, id ${u16(b, at + 4)}, seq ${u16(b, at + 6)}`; break;
    case 135: s += `, who has ${H(at + 8)}`; break;
    case 136: s += `, tgt is ${H(at + 8)}`; if (S.o.v) { const f = b[at + 4]; s += `, Flags [${[f & 0x80 && 'router', f & 0x40 && 'solicited', f & 0x20 && 'override'].filter(Boolean).join(', ') || 'none'}]`; } break;
    case 134:
      if (S.o.v) {
        const f = b[at + 5], pref = { 0: 'medium', 1: 'high', 2: 'rsv', 3: 'low' }[(f >> 3) & 3];
        s += `\n\thop limit ${b[at + 4]}, Flags [${[f & 0x80 && 'managed', f & 0x40 && 'other stateful', f & 0x20 && 'home agent'].filter(Boolean).join(', ') || 'none'}], pref ${pref}, router lifetime ${u16(b, at + 6)}s, reachable time ${u32(b, at + 8)}ms, retrans timer ${u32(b, at + 12)}ms`;
      }
      break;
    case 137: s += `, ${H(at + 24)} to ${H(at + 8)}`; break;
    default:
  }
  if (!S.o.v || !verboseLen) s += `, length ${len}`;
  return s;
}

function igmp(b, at, len) {
  const t = b[at], g = ip4At(b, at + 4);
  if (t === 0x11) return `igmp query ${len >= 12 ? 'v3' : b[at + 1] ? 'v2' : 'v1'}${g !== '0.0.0.0' ? ` [gaddr ${g}]` : ''}${len !== 8 && len < 12 ? ` [len ${len}]` : ''}`;
  if (t === 0x12) return `igmp v1 report ${g}`;
  if (t === 0x16) return `igmp v2 report ${g}`;
  if (t === 0x17) return `igmp leave ${g}`;
  if (t === 0x22) return `igmp v3 report, ${u16(b, at + 6)} group record(s)`;
  return `igmp-${t}`;
}
function ospf(b, at, len) {
  const T = { 1: 'Hello', 2: 'Database Description', 3: 'LS-Request', 4: 'LS-Update', 5: 'LS-Ack' };
  return `OSPFv${b[at]}, ${T[b[at + 1]] || `unknown LS-type ${b[at + 1]}`}, length ${u16(b, at + 2)}`;
}
function eigrp(b, at, len) {
  if (b[at] !== 2) return `EIGRP version ${b[at]} packet not supported`;
  const T = { 1: 'Update', 3: 'Query', 4: 'Reply', 5: 'Hello', 6: 'IPX SAP', 10: 'SIA Query', 11: 'SIA Reply' };
  return `EIGRP ${T[b[at + 1]] || `unknown (${b[at + 1]})`}, length: ${len}`;
}
function vrrp(b, at, len, ttl) {
  const ver = b[at] >> 4, type = b[at] & 15;
  let s = `VRRPv${ver}, ${type === 1 ? 'Advertisement' : `type-#${type}`}`;
  if (ttl !== 255) s += `, (ttl ${ttl})`;
  s += `, vrid ${b[at + 1]}, prio ${b[at + 2]}`;
  if (ver === 2) s += `, authtype ${{ 0: 'none', 1: 'simple', 2: 'ah' }[b[at + 4]] || b[at + 4]}, intvl ${b[at + 5]}s, length ${len}`;
  else s += `, intvl ${u16(b, at + 4) & 0xfff}cs, length ${len}`;
  return s;
}
function gre(S, b, at, len, more, fr) {
  const f = u16(b, at), ver = f & 7, proto = u16(b, at + 2);
  let s = `GREv${ver}`, k = at + 4;
  if (f & 0xc000) { s += `, off 0x${u16(b, k + 2).toString(16)}`; k += 4; }
  if (f & 0x2000) { s += `, key=0x${u32(b, k).toString(16)}`; k += 4; }
  if (f & 0x1000) { s += `, seq ${u32(b, k)}`; k += 4; }
  s += `, length ${len}: `;
  if (proto === 0x0800) {
    const inner = [...new Array(12).fill(0), 0x08, 0x00, ...b.slice(k)];
    const p = parse(inner);
    try { return s + ip4({ ...S, o: { ...S.o, e: 0, v: 0 } }, inner, 14, p, more, fr); } catch (e) { return s + (e instanceof Trunc ? `[|${e.proto}]` : ''); }
  }
  return s + `gre-proto-0x${proto.toString(16)}`;
}

/** 802.3 的 LLC：STP（DSAP 0x42）、Cisco 的 SNAP（CDP、DTP、VTP、UDLD） */
function llc(S, b, at, len, p) {
  const L = p.llc;
  if (L.dsap === 0x42 && L.ssap === 0x42) return stp(b, at + 3, len - 3);
  if (L.snap && L.snap.oui === 0x00000c) {
    const d = at + 8, n = len - 8;
    switch (L.snap.pid) {
      case 0x2000: return cdp(b, d, n);
      case 0x2004: return `DTPv${b[d]}, length ${n}`;
      case 0x2003: { const T = { 1: 'Summary advertisement', 2: 'Subset advertisement', 3: 'Advertisement request', 4: 'Join message' }; return `VTPv${b[d]}, Message ${T[b[d + 1]] || 'Unknown message type'} (0x${hex(b[d + 1], 2)}), length ${n}`; }
      case 0x0111: return udld(b, d, n);
      case 0x010b: return stp(b, d, n);
      default:
    }
  }
  return `LLC, dsap ${hex(L.dsap, 2)}, ssap ${hex(L.ssap, 2)}, length ${len}`;
}
function stp(b, o, len) {
  const ver = b[o + 2], type = b[o + 3], f = b[o + 4];
  const V = { 0: '802.1d', 2: '802.1w', 3: '802.1s', 4: '802.1aq' }, T = { 0: 'Config', 2: 'Rapid STP', 0x80: 'Topology Change' };
  let s = `STP ${V[ver] || `Unknown STP protocol (0x${hex(ver, 2)})`}, ${T[type] || `Unknown BPDU Type (0x${hex(type, 2)})`}`;
  if (type === 0x80) return s + `, length ${len}`;
  const flags = [f & 0x01 && 'Topology change', f & 0x02 && 'Proposal', f & 0x10 && 'Learn', f & 0x20 && 'Forward', f & 0x40 && 'Agreement', f & 0x80 && 'Topology change ACK'].filter(Boolean).join(', ') || 'none';
  if (ver === 3) return s + `, CIST Flags [${flags}], length ${len}`;
  const bid = `${hex(b[o + 17], 2)}${hex(b[o + 18], 2)}.${macAt(b, o + 19)}`;
  return s + `, Flags [${flags}], bridge-id ${bid}.${hex(u16(b, o + 25), 4)}, length ${len}`;
}
function cdp(b, o, len) {
  let s = `CDPv${b[o]}, ttl: ${b[o + 1]}s`;
  for (let k = o + 4; k + 4 <= o + len;) {
    const t = u16(b, k), l = u16(b, k + 2);
    if (l < 4) break;
    if (t === 1) s += `, Device-ID '${String.fromCharCode(...b.slice(k + 4, k + l))}'`;
    k += l;
  }
  return s + `, length ${len}`;
}
function udld(b, o, len) {
  const ver = b[o] >> 5, code = b[o] & 31, fl = b[o + 1];
  const C = { 0: 'Reserved', 1: 'Probe message', 2: 'Echo message', 3: 'Flush message' };
  return `UDLDv${ver}, Code ${C[code] || 'Reserved'} (${code.toString(16)}), Flags [${[fl & 1 && 'RT', fl & 2 && 'RSY'].filter(Boolean).join(', ') || 'none'}] (0x${hex(fl, 2)}), length ${len}`;
}
function lldp(b, o, len) {
  let s = `LLDP, length ${len}`;
  for (let k = o; k + 2 <= b.length;) {
    const h = u16(b, k), t = h >> 9, l = h & 0x1ff;
    if (t === 0) break;
    if (t === 5) s += `: ${String.fromCharCode(...b.slice(k + 2, k + 2 + l))}`;
    k += 2 + l;
  }
  return s;
}
function slow(b, o, len) {
  const N = { 1: 'LACP', 2: 'MARKER', 3: 'OAM' }, st = b[o];
  return st === 3 ? `OAM, length ${len}` : `${N[st] || `unknown (${st})`}v${b[o + 1]}, length ${len}`;
}

/**
 * 主機自己送出去的訊框在 tcpdump 看到的時候：
 * - 還沒補到 60 個位元組（補 0 是網路卡做的；ARP 的要求是 42 個位元組，ARP, … length 28）
 * - TCP / UDP 的檢查碼還沒算（checksum offload：核心只填了假標頭的總和，網路卡送出去的時候才算好）。tcpdump -v 印出 cksum 0x… (incorrect -> 0x…)
 */
export const tdOutBytes = txBytes;

/** 擷取結束時印在 stderr 的統計（tcpdump.c 的 info()） */
export const tdStats = (captured, recv, drop = 0) => [`${captured} packet${captured === 1 ? '' : 's'} captured`, `${recv} packet${recv === 1 ? '' : 's'} received by filter`, `${drop} packet${drop === 1 ? '' : 's'} dropped by kernel`];

/** 編譯過濾式；錯誤照 tcpdump 的 error()：「tcpdump: 訊息」 */
export function tdCompile(expr, ctx) {
  try { return { ok: true, f: compile(expr, ctx) }; } catch (e) { if (e instanceof BpfErr) return { ok: false, err: `tcpdump: ${e.message}` }; throw e; }
}

// ───────────────────────── 指令 ─────────────────────────

/** 不是 Ethernet 的裝置的連結層（pcap_datalink_val_to_name 與 _description）：nfqueue 收的是 IP 封包本身 */
const PSEUDO_LINK = { any: 'LINUX_SLL2 (Linux cooked v2)', nflog: 'NFLOG (Linux netfilter log messages)', nfqueue: 'IPV4 (Raw IPv4)', 'bluetooth-monitor': 'BLUETOOTH_LINUX_MONITOR (Bluetooth Linux Monitor)',
  'dbus-system': 'DBUS (D-Bus)', 'dbus-session': 'DBUS (D-Bus)' };
/** 這些裝置收的不是網路卡上的封包：照樣開始抓，只是什麼都不會來 */
const SPECIAL_NOTE = { nflog: 'nflog 收的是 iptables 的 NFLOG 規則送上來的封包', nfqueue: 'nfqueue 收的是 iptables 的 NFQUEUE 規則交給使用者程式的封包',
  'bluetooth-monitor': 'bluetooth-monitor 收的是藍牙控制器的 HCI 訊息', 'dbus-system': 'dbus-system 收的是 D-Bus 系統匯流排上的訊息', 'dbus-session': 'dbus-session 收的是 D-Bus 使用者匯流排上的訊息' };
const AA_PCAP = /\.(pcap|pcapng|cap)\d*$/i;
/**
 * Ubuntu 的 AppArmor（/etc/apparmor.d/usr.bin.tcpdump）：-r / -w 只能讀寫 .pcap、.pcapng、.cap 結尾的檔案（-W 會在後面加數字），/tmp 底下的都可以。
 * 其他的檔名就算是 root 也是 Permission denied
 */
export const tdFileOk = (name, tmp) => !!tmp || AA_PCAP.test(String(name));

/**
 * tcpdump 指令。env：
 *   argv、root（sudo）、print(t, cls)、setCode(n)、hint(key, t)（同一種說明只講一次）、
 *   ifs：[{ name, idx, up, running, loop, wireless, connected, mac, ports: [這張網路卡的埠], note（沒有模擬的流量） }]、
 *   hosts(name) → [{ v6, ip }]（過濾式裡的名稱：getaddrinfo）、mask(ifname)（ip broadcast 用）、name4 / name6（反查）、
 *   readText(path) → { lines } | { err }、readPcap(path) → { file } | { err }、pcapWrite(path, file) → '' | 錯誤、unixOf(clk, raw)、skew（時鐘差幾秒）、tzOff、piped、clock
 * 回傳 null（印完就結束了）或 { job }（開始擷取：交給 ui/jobs.js）
 */
export function tcpdumpStart(env) {
  const a = tdArgs(env.argv), pr = env.print;
  const die = (...ls) => { for (const l of ls) pr(l, 'bad stderr'); env.setCode(1); return null; };
  if (a.lines) { for (const l of a.lines) pr(l.t, l.e ? 'bad stderr' : 'pre stdout'); env.setCode(a.code); return null; }
  const o = a.o;
  if (o.ignored.length) env.hint('ign:' + o.ignored.join(','), `  ↳ ${o.ignored.join('、')}：真的 tcpdump 認得這個選項，這裡沒有模擬它的效果，照沒有這個選項執行`);
  let expr = a.expr;
  if (o.F) {
    const r = env.readText(o.F);
    if (r.err) return die(`tcpdump: can't open ${o.F}: ${r.err}`);
    expr = r.lines.map((l) => l.replace(/#.*$/, '')).join(' ');
  }
  const devs = tdDevices(env.ifs);
  const ctx = (extra) => ({ hosts: env.hosts, port: servPort, dir: (p) => p.dir, ...extra });
  // ── 只列出來 ──
  if (o.D) { for (const l of tdListLines(devs)) pr(l, 'pre stdout'); env.setCode(0); return null; }
  // ── 讀檔案（-r）：不用 root ──
  if (o.r) {
    if (o.r === '-') return die('tcpdump: unknown file format');
    const r = env.readPcap(o.r);
    if (r.err) return die(`tcpdump: ${o.r}: ${r.err}`);
    const f = r.file;
    // pcap_open_offline：先讀 4 個位元組的 magic number，認不得的格式（文字檔改了副檔名）是 unknown file format
    if ((f.size || 0) < 4) return die(`tcpdump: truncated dump file; tried to read 4 file header bytes, only got ${f.size || 0}`);
    if (f.kind !== 'pcap' || !Array.isArray(f.frames)) return die('tcpdump: unknown file format');
    const c = tdCompile(expr, ctx({ rfile: true }));
    if (!c.ok) return die(c.err);
    // 檔頭的 snaplen：tcpdump -w 存的是 262144，Wireshark / 設備匯出的是 65535（engine/pcap.js 的 pcapBytes）
    const snap = f.snap || 65535;
    // -r 加 -w：挑出來的封包另外存成一個檔案（不印）
    const out = o.w != null ? [] : null;
    if (out) { const e = env.pcapWrite(o.w, { size: 0, frames: [], t0: f.t0 || 0, snap }); if (e) return die(`tcpdump: ${o.w}: ${e}`); }
    pr(`reading from file ${o.r}, link-type EN10MB (Ethernet), snapshot length ${snap}`, 'pre stderr');
    // 截短的長度照檔案裡每個封包記的（-s 對讀檔案沒有作用）
    const S = tdSession({ ...o, snap: Infinity }, { name4: env.name4, name6: env.name6, tzOff: env.tzOff });
    let n = 0, bytes = 24;
    for (const x of f.frames) {
      if (o.cnt && n >= o.cnt) break;
      let b;
      try { b = frameBytes(x); } catch { continue; }
      if (x.tx) b = txBytes(b);
      const cap = Math.min(b.length, x.cap || b.length), p = parse(b.slice(0, cap));
      p.dir = x.tx ? 'out' : 'in';
      if (!c.f(p)) continue;
      n++;
      if (out) { if (out.length < W_MAX) { out.push({ ...x }); bytes += 16 + cap; } continue; }
      for (const l of tdFormat(S, { b, cap, unix: env.unixOf((f.t0 || 0) + (x.t || 0), true) })) pr(l, 'pre stdout');
    }
    if (out) env.pcapWrite(o.w, { size: bytes, frames: out, t0: f.t0 || 0, snap });
    env.setCode(0);
    return null;
  }
  // ── 從網路卡抓：要 root（AF_PACKET 的 socket）──
  let dev = o.i;
  if (dev != null && /^\d+$/.test(dev)) {
    const k = +dev;
    if (k < 1 || k > devs.length) return die(`tcpdump: Invalid adapter index ${k}: only ${devs.length} interfaces found`);
    dev = devs[k - 1].name;
  }
  if (dev == null) dev = devs[0].name;
  if (!env.root) {
    die(`tcpdump: ${dev}: You don't have permission to perform this capture on that device`, '(socket: Operation not permitted)');
    env.hint('root', '  ↳ 抓封包要 root：一般使用者開不了 AF_PACKET 的 socket（socket: Operation not permitted），要 sudo tcpdump …（-D 列出網路卡、-r 讀檔案不用）');
    return null;
  }
  const d = devs.find((x) => x.name === dev);
  if (!d) return die(`tcpdump: ${dev}: No such device exists`, '(No such device exists)');
  if (o.L) {
    pr(`Data link types for ${dev} (use option -y to set):`, 'pre stdout');
    for (const l of dev === 'any' ? ['  LINUX_SLL2 (Linux cooked v2)', '  LINUX_SLL (Linux cooked v1)'] : d.special ? ['  ' + PSEUDO_LINK[dev]] : d.loop ? ['  EN10MB (Ethernet)'] : ['  EN10MB (Ethernet)', '  DOCSIS (DOCSIS)']) pr(l, 'pre stdout');
    env.setCode(0);
    return null;
  }
  if (o.J) { pr(`Time stamp type cannot be set for ${dev}`, 'bad stderr'); env.setCode(0); return null; }
  const c = tdCompile(expr, ctx({ mask: dev === 'any' ? null : env.mask(dev) }));
  if (!c.ok) return die(c.err);
  if (o.w === '-') { env.hint('w-', '  ↳ -w -（把 .pcap 寫到 stdout，通常接 | wireshark -k -i -）這裡沒有模擬：存成檔案用 -w 檔名.pcap'); env.setCode(1); return null; }
  // pcap_dump_open：檔案先開好（清成空的）才開始抓
  if (o.w != null) { const e = env.pcapWrite(o.w, { size: 0, frames: [], t0: env.clock + (env.skew || 0), snap: o.snap }); if (e) return die(`tcpdump: ${o.w}: ${e}`); }
  if (!o.v && o.w == null) pr('tcpdump: verbose output suppressed, use -v[v]... for full protocol decode', 'pre stderr');
  pr(`${!o.v && o.w == null ? '' : 'tcpdump: '}listening on ${dev}, link-type ${PSEUDO_LINK[dev] || 'EN10MB (Ethernet)'}, snapshot length ${o.snap} bytes`, 'pre stderr');
  if (d.note) env.hint('note:' + dev, '  ↳ ' + d.note);
  if (d.special) env.hint('special:' + dev, `  ↳ ${SPECIAL_NOTE[dev]}，不是網路卡上的：這個模擬沒有這種訊息，這裡什麼都抓不到（要看網路上的封包用 -i ${devs[0].name} 或 -i any）`);
  const S = tdSession(o, { name4: env.name4, name6: env.name6, tzOff: env.tzOff });
  const byPort = new Map();
  for (const x of devs) for (const p of x.ports || []) byPort.set(p, x);
  const main = devs.find((x) => (x.ports || []).length) || null;
  const job = {
    kind: 'tcpdump', o, S, filt: c.f, dev, any: dev === 'any', got: 0, recv: 0, buf: [], bufLen: 0, w: o.w, wframes: [], wLost: 0, wSize: -1, t0: env.clock, skew: env.skew || 0,
    ifOf: (port) => byPort.get(port) || main, unixOf: env.unixOf,
  };
  if (!o.n && !env.noDnsHint) env.hint('n', '  ↳ 沒有加 -n：每個位址都要反查名稱（自己的位址、預設閘道是 systemd-resolved 直接回答；其他的送 PTR 查詢給 DNS 伺服器，查詢本身也會被抓到），通常都加 -n');
  if (!o.cnt && !env.piped && !env.noStopHint) env.hint('stop', '  ↳ tcpdump 會一直抓到按 Ctrl+C 為止（只要幾個就加 -c，例如 -c 10）：它在跑的時候可以去別台設備 ping、連線，回來看這台抓到了什麼');
  if (env.piped && !o.l && o.w == null) env.hint('l', '  ↳ 輸出接到管線的時候是整塊緩衝的（滿 4096 個位元組才寫出去）：grep 要等很久才看得到東西，Ctrl+C 的時候還沒寫出去的也就沒了。一行一行送出去要加 -l（sudo tcpdump -l -n | grep …）');
  return { job };
}

/**
 * 模擬時間前進之後：把這段時間經過網路卡的訊框取出來、照 -i / -Q / -p 與過濾式挑過，一個一個印成文字（-w 的話收起來）。
 * emit(lines)：印好一個封包就交出去，回傳 false 是寫不出去了（後面的程式已經結束：SIGPIPE），不再處理後面的。
 * 回傳 { lines（全部印出來的）, done（-c 抓滿了）, stopped（emit 喊停）}
 */
export function tdDrain(state, devId, job, emit) {
  const out = { lines: [], done: false, stopped: false };
  // 照時間一個一個處理。反查名稱是印這個封包的時候才做的（gethostbyaddr），查詢本身也經過網路卡：
  // 時鐘暫時撥回這個封包收到的那一刻（tcpdump 一收到就處理），查詢的封包照時間插進還沒處理的那些裡面
  let q = tapTake(state, devId), guard = 0;
  while (q.length && guard++ < 20000) {
    const f = q.shift();
    const nic = job.ifOf(f.port);
    if (!nic || (!job.any && nic.name !== job.dev)) continue;
    const tx = f.how === 'out';
    if ((job.o.Q === 'in' && tx) || (job.o.Q === 'out' && !tx)) continue;
    // 不是給這台的（Hub、泛洪、SPAN 的鏡像）：要網路卡開著 promiscuous 才收得到 —— -p 不開，any 這個裝置也不開
    if ((f.how === 'promisc' || f.how === 'span') && (job.o.p || job.any)) continue;
    let b;
    try { b = frameBytes(f); } catch { continue; }
    if (tx) b = txBytes(b);
    const p = parse(b);
    p.dir = tx ? 'out' : 'in';
    if (!job.filt(p)) continue;
    // -c 抓滿了：pcap_loop 馬上回來，之後的不會再被收進來（received by filter 也不算）
    if (job.done) break;
    job.recv++;
    job.got++;
    const cap = Math.min(b.length, job.o.snap);
    if (job.w != null) { if (job.wframes.length < W_MAX) job.wframes.push({ f: { ...f, t: f.clk - job.t0, tx, ...(cap < b.length ? { cap } : {}) }, n: 16 + cap }); else job.wLost++; }
    else {
      const bc = p.dst === 'ff:ff:ff:ff:ff:ff', mc = !bc && (parseInt(p.dst.slice(0, 2), 16) & 1) === 1;
      const now = state.clock || 0, back = !job.o.n && f.clk < now - 1e-9, keep = state.dyn.replay;
      if (back) { state.clock = f.clk; state.dyn.replay = {}; }
      let ls;
      try {
        ls = tdFormat(job.S, { b, unix: job.unixOf(f.clk), ...(job.any ? { ifname: nic.name, ifindex: nic.idx, pkttype: tx ? 'Out' : bc ? 'B' : mc ? 'M' : f.how === 'promisc' || f.how === 'span' ? 'P' : 'In' } : {}) });
      } finally {
        if (back) { state.clock = now; if (keep) state.dyn.replay = keep; else delete state.dyn.replay; }
      }
      const more = tapTake(state, devId);
      if (more.length) q = [...q, ...more].sort((x, y) => x.clk - y.clk);
      out.lines.push(...ls);
      if (emit && emit(ls) === false) { out.stopped = true; break; }
    }
    if (job.o.cnt && job.got >= job.o.cnt) job.done = true;
  }
  out.done = !!job.done;
  return out;
}

/** -w 的檔案最多存這麼多個封包（存檔與復原都要帶著它）：之後的照樣算進 captured，但沒有寫進檔案 */
export const W_MAX = 2000;
/** stdio 的緩衝區（glibc 用 st_blksize：管線與 ext4 都是 4096） */
const BLK = 4096;

/**
 * -w 的檔案現在的樣子：pcap 的檔頭 24 個位元組，每個封包 16 個位元組的標頭加上抓到的內容。
 * stdio 是整塊緩衝的：滿 4096 個位元組才寫進檔案（-U 是每個封包就寫；結束的時候全部寫出去）。回傳 null 表示和上次一樣
 */
export function tdFile(job, final) {
  const total = 24 + job.wframes.reduce((a, x) => a + x.n, 0);
  const size = final || job.o.U ? (job.o.U && !job.wframes.length && !final ? 0 : total) : Math.floor(total / BLK) * BLK;
  if (size === job.wSize && !final) return null;
  job.wSize = size;
  let at = 24;
  const frames = [];
  for (const x of job.wframes) { if (at + x.n > size) break; at += x.n; frames.push(x.f); }
  return { size, kind: 'pcap', frames, t0: job.t0 + job.skew, snap: job.o.snap };
}

/**
 * 印出來的封包：寫到終端機是一行一行送出去的（line buffered）；接到管線（或 > 檔名）是滿 4096 個位元組才送出去，-l 才是一行一行的。
 * 回傳這一次要送出去的行（flush：結束的時候全部送出去）
 */
export function tdBuffer(job, lines, toTty, flush) {
  for (const t of lines) { job.buf.push(t); job.bufLen += t.length + 1; }
  if (toTty || job.o.l || flush) { const out = job.buf; job.buf = []; job.bufLen = 0; return out; }
  if (job.bufLen < BLK) return [];
  // 整塊送出去：最後那一行只送了一半的話，後面的程式（grep）要等到那一行的換行才處理它 —— 跟留在緩衝區裡一樣
  const cut = Math.floor(job.bufLen / BLK) * BLK;
  let acc = 0, k = 0;
  while (k < job.buf.length && acc + job.buf[k].length + 1 <= cut) { acc += job.buf[k].length + 1; k++; }
  const out = job.buf.slice(0, k);
  job.buf = job.buf.slice(k); job.bufLen -= acc;
  return out;
}
