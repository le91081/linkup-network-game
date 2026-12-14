// 主機上的 ss（Ubuntu 24.04：iproute2 6.1.0）：選項照 misc/ss.c 的 getopt_long 與 main()，過濾式照 misc/ssfilter.y，
// 欄位照 columns[] 與 render_calc_width()：輸出是終端機的時候照畫面寬度把剩下的空間平均分給每一欄（放不下就換行），
// 接到管線（ss | grep）就是「只照內容的寬度」的緊密格式。socket 的清單由 engine/hostsock.js 從模擬的狀態組出來。
import { getopt } from './term-id.js';
import { servName, servPort } from './term-tcpdump.js';
import { hostSockets, ssSelf } from '../engine/hostsock.js';
import { parseIp } from '../engine/ip.js';
import { parseIp6 } from '../engine/ip6.js';

export const SS_VERSION = 'ss utility, iproute2-6.1.0';
export const SS_USAGE = [
  'Usage: ss [ OPTIONS ]',
  '       ss [ OPTIONS ] [ FILTER ]',
  '   -h, --help          this message',
  '   -V, --version       output version information',
  '   -n, --numeric       don\'t resolve service names',
  '   -r, --resolve       resolve host names',
  '   -a, --all           display all sockets',
  '   -l, --listening     display listening sockets',
  '   -o, --options       show timer information',
  '   -e, --extended      show detailed socket information',
  '   -m, --memory        show socket memory usage',
  '   -p, --processes     show process using socket',
  '   -T, --threads       show thread using socket',
  '   -i, --info          show internal TCP information',
  '       --tipcinfo      show internal tipc socket information',
  '   -s, --summary       show socket usage summary',
  '       --tos           show tos and priority information',
  '       --cgroup        show cgroup information',
  '   -b, --bpf           show bpf filter socket information',
  '   -E, --events        continually display sockets as they are destroyed',
  '   -Z, --context       display task SELinux security contexts',
  '   -z, --contexts      display task and socket SELinux security contexts',
  '   -N, --net           switch to the specified network namespace name',
  '',
  '   -4, --ipv4          display only IP version 4 sockets',
  '   -6, --ipv6          display only IP version 6 sockets',
  '   -0, --packet        display PACKET sockets',
  '   -t, --tcp           display only TCP sockets',
  '   -M, --mptcp         display only MPTCP sockets',
  '   -S, --sctp          display only SCTP sockets',
  '   -u, --udp           display only UDP sockets',
  '   -d, --dccp          display only DCCP sockets',
  '   -w, --raw           display only RAW sockets',
  '   -x, --unix          display only Unix domain sockets',
  '       --tipc          display only TIPC sockets',
  '       --vsock         display only vsock sockets',
  '       --xdp           display only XDP sockets',
  '   -f, --family=FAMILY display sockets of type FAMILY',
  '       FAMILY := {inet|inet6|link|unix|netlink|vsock|tipc|xdp|help}',
  '',
  '   -K, --kill          forcibly close sockets, display what was closed',
  '   -H, --no-header     Suppress header line',
  '   -O, --oneline       socket\'s data printed on a single line',
  '       --inet-sockopt  show various inet socket options',
  '',
  '   -A, --query=QUERY, --socket=QUERY',
  '       QUERY := {all|inet|tcp|mptcp|udp|raw|unix|unix_dgram|unix_stream|unix_seqpacket|packet|packet_raw|packet_dgram|netlink|dccp|sctp|vsock_stream|vsock_dgram|tipc|xdp}[,QUERY]',
  '',
  '   -D, --diag=FILE     Dump raw information about TCP sockets to FILE',
  '   -F, --filter=FILE   read filter information from FILE',
  '       FILTER := [ state STATE-FILTER ] [ EXPRESSION ]',
  '       STATE-FILTER := {all|connected|synchronized|bucket|big|TCP-STATES}',
  '         TCP-STATES := {established|syn-sent|syn-recv|fin-wait-{1,2}|time-wait|closed|close-wait|last-ack|listening|closing}',
  '          connected := {established|syn-sent|syn-recv|fin-wait-{1,2}|time-wait|close-wait|last-ack|closing}',
  '       synchronized := {established|syn-recv|fin-wait-{1,2}|time-wait|close-wait|last-ack|closing}',
  '             bucket := {syn-recv|time-wait}',
  '                big := {established|syn-sent|fin-wait-{1,2}|closed|close-wait|last-ack|listening|closing}',
];
const SHORTS = 'dhaletuwxnro460spTbEf:mMiA:D:F:vVzZN:KHSO';
const LONGS = [['numeric', 'n'], ['resolve', 'r'], ['options', 'o'], ['extended', 'e'], ['memory', 'm'], ['info', 'i'], ['processes', 'p'], ['threads', 'T'], ['bpf', 'b'],
  ['events', 'E'], ['dccp', 'd'], ['tcp', 't'], ['sctp', 'S'], ['udp', 'u'], ['raw', 'w'], ['unix', 'x'], ['tipc', 'tipc'], ['vsock', 'vsock'], ['all', 'a'], ['listening', 'l'],
  ['ipv4', '4'], ['ipv6', '6'], ['packet', '0'], ['family', 'f', 1], ['socket', 'A', 1], ['query', 'A', 1], ['summary', 's'], ['diag', 'D', 1], ['filter', 'F', 1], ['version', 'V'],
  ['help', 'h'], ['context', 'Z'], ['contexts', 'z'], ['net', 'N', 1], ['tipcinfo', 'tipcinfo'], ['tos', 'tos'], ['cgroup', 'cgroup'], ['kill', 'K'], ['no-header', 'H'], ['xdp', 'xdp'],
  ['mptcp', 'M'], ['oneline', 'O'], ['inet-sockopt', 'sockopt']];

// ── 狀態（include/utils.h 的 SS_*）──
export const SS = { UNKNOWN: 0, ESTAB: 1, 'SYN-SENT': 2, 'SYN-RECV': 3, 'FIN-WAIT-1': 4, 'FIN-WAIT-2': 5, 'TIME-WAIT': 6, UNCONN: 7, 'CLOSE-WAIT': 8, 'LAST-ACK': 9, LISTEN: 10, CLOSING: 11 };
const SS_MAX = 12, SS_ALL = (1 << SS_MAX) - 1, bit = (n) => 1 << SS[n];
const SS_CONN = SS_ALL & ~(bit('LISTEN') | bit('UNCONN') | bit('TIME-WAIT') | bit('SYN-RECV'));
const NAMEL = ['UNKNOWN', 'established', 'syn-sent', 'syn-recv', 'fin-wait-1', 'fin-wait-2', 'time-wait', 'unconnected', 'close-wait', 'last-ack', 'listening', 'closing'];
/** scan_state：認不得的名稱回傳 null（ss 印 wrong state name 結束） */
export function scanState(s) {
  const t = String(s).toLowerCase();
  if (t === 'close' || t === 'closed') return bit('UNCONN');
  if (t === 'syn-rcv') return bit('SYN-RECV');
  if (t === 'established') return bit('ESTAB');
  if (t === 'all') return SS_ALL;
  if (t === 'connected') return SS_ALL & ~(bit('UNCONN') | bit('LISTEN'));
  if (t === 'synchronized') return SS_ALL & ~(bit('UNCONN') | bit('LISTEN') | bit('SYN-SENT'));
  if (t === 'bucket') return bit('SYN-RECV') | bit('TIME-WAIT');
  if (t === 'big') return SS_ALL & ~(bit('SYN-RECV') | bit('TIME-WAIT'));
  const i = NAMEL.indexOf(t);
  return i >= 0 ? 1 << i : null;
}

// ── socket 的表（default_dbs）與位址族（default_afs）──
const DBS = ['tcp', 'mptcp', 'dccp', 'udp', 'raw', 'u_dgr', 'u_str', 'u_seq', 'p_raw', 'p_dgr', 'nl', 'sctp', 'v_str', 'v_dgr', 'tipc', 'xdp'];
const DB_STATES = { tcp: SS_CONN, mptcp: SS_CONN, dccp: SS_CONN, sctp: SS_CONN, u_str: SS_CONN, u_seq: SS_CONN, v_str: SS_CONN, udp: bit('ESTAB'), raw: bit('ESTAB'), tipc: SS_ALL,
  u_dgr: bit('UNCONN'), p_raw: bit('UNCONN'), p_dgr: bit('UNCONN'), nl: bit('UNCONN'), v_dgr: bit('UNCONN'), xdp: bit('UNCONN') };
const INET_DBS = ['tcp', 'mptcp', 'dccp', 'sctp', 'udp', 'raw'];
const DB_FAMS = { u_dgr: ['unix'], u_str: ['unix'], u_seq: ['unix'], p_raw: ['packet'], p_dgr: ['packet'], nl: ['netlink'], v_str: ['vsock'], v_dgr: ['vsock'], tipc: ['tipc'], xdp: ['xdp'] };
const famsOf = (db) => DB_FAMS[db] || ['inet', 'inet6'];
const AFS = { inet: { dbs: INET_DBS, st: SS_CONN }, inet6: { dbs: INET_DBS, st: SS_CONN }, unix: { dbs: ['u_str', 'u_dgr', 'u_seq'], st: SS_CONN },
  packet: { dbs: ['p_raw', 'p_dgr'], st: bit('UNCONN') }, netlink: { dbs: ['nl'], st: bit('UNCONN') }, vsock: { dbs: ['v_str', 'v_dgr'], st: SS_CONN }, tipc: { dbs: ['tipc'], st: SS_ALL }, xdp: { dbs: ['xdp'], st: bit('UNCONN') } };
// -A 的名稱（filter_db_parse 的 db_name_tbl）
const QUERY = { all: DBS, inet: INET_DBS, tcp: ['tcp'], mptcp: ['mptcp'], udp: ['udp'], raw: ['raw'], dccp: ['dccp'], sctp: ['sctp'], unix: ['u_str', 'u_dgr', 'u_seq'],
  unix_dgram: ['u_dgr'], unix_stream: ['u_str'], unix_seqpacket: ['u_seq'], packet: ['p_raw', 'p_dgr'], packet_raw: ['p_raw'], packet_dgram: ['p_dgr'], netlink: ['nl'],
  vsock_stream: ['v_str'], vsock_dgram: ['v_dgr'], tipc: ['tipc'], xdp: ['xdp'] };

/**
 * 讀選項（照 main() 的順序與預設）。回傳 { o, f（dbs、families、states）, rest（過濾式） } 或 { out, err, code }（--help、-V、錯誤）
 */
export function ssArgs(argv) {
  const g = getopt('ss', argv, SHORTS, LONGS);
  const usageErr = (pre) => ({ out: [], err: [...(pre ? [pre] : []), ...SS_USAGE], code: 255 });
  const o = { n: false, r: false, opt: false, e: 0, m: false, i: false, p: 0, T: 0, s: false, H: false, O: false, K: false, E: false, b: false, tos: false, cgroup: false, F: null, D: null, N: null, ignored: [] };
  const f = { dbs: new Set(), fams: new Set(), states: 0 };
  let def = true, stateFilter = 0;
  const dbSet = (db) => { f.states |= DB_STATES[db]; f.dbs.add(db); def = false; };
  const afSet = (af) => { f.states |= AFS[af].st; f.fams.add(af); def = false; };
  for (const x of g.opts) {
    if (x.err) return usageErr(x.err);
    switch (x.id) {
      case 'n': o.n = true; break;
      case 'r': o.r = true; break;
      case 'o': o.opt = true; break;
      case 'e': o.opt = true; o.e++; break;
      case 'm': o.m = true; break;
      case 'i': o.i = true; break;
      case 'p': o.p++; break;
      case 'T': o.T++; break;
      case 'b': o.opt = true; o.b = true; break;
      case 'E': o.E = true; break;
      case 'd': dbSet('dccp'); break;
      case 't': dbSet('tcp'); break;
      case 'S': dbSet('sctp'); break;
      case 'u': dbSet('udp'); break;
      case 'w': dbSet('raw'); break;
      case 'M': dbSet('mptcp'); break;
      case 'x': afSet('unix'); break;
      case 'vsock': afSet('vsock'); break;
      case 'tipc': afSet('tipc'); break;
      case 'xdp': afSet('xdp'); break;
      case 'a': stateFilter = SS_ALL; break;
      case 'l': stateFilter = bit('LISTEN') | bit('UNCONN'); break;
      case '4': afSet('inet'); break;
      case '6': afSet('inet6'); break;
      case '0': afSet('packet'); break;
      case 'f': {
        const fam = { inet: 'inet', inet6: 'inet6', link: 'packet', unix: 'unix', netlink: 'netlink', tipc: 'tipc', vsock: 'vsock', xdp: 'xdp' }[x.arg];
        if (x.arg === 'help') return { out: SS_USAGE, err: [], code: 0 };
        if (!fam) return usageErr(`ss: "${x.arg}" is invalid family`);
        afSet(fam);
        break;
      }
      case 'A': {
        for (const q of String(x.arg).split(',')) {
          const neg = q.startsWith('!'), name = neg ? q.slice(1) : q, list = QUERY[name];
          if (!list) return usageErr(`ss: "${q}" is illegal socket table id`);
          for (const db of list) { if (neg) { f.dbs.delete(db); def = false; } else dbSet(db); }
        }
        break;
      }
      case 's': o.s = true; break;
      case 'D': o.D = x.arg; break;
      case 'F': if (o.F != null) return { out: [], err: ['More than one filter file'], code: 255 }; o.F = x.arg; break;
      case 'v': case 'V': return { out: [SS_VERSION], err: [], code: 0 };
      case 'z': case 'Z': return { out: [], err: ['ss: SELinux is not enabled.'], code: 1 };
      case 'N': o.N = x.arg; break;
      case 'tos': o.tos = true; break;
      case 'cgroup': o.cgroup = true; break;
      case 'K': o.K = true; break;
      case 'H': o.H = true; break;
      case 'O': o.O = true; break;
      case 'h': return { out: SS_USAGE, err: [], code: 0 };
      default: o.ignored.push(x.id.length === 1 ? '-' + x.id : '--' + x.id);
    }
  }
  // state / exclude（在過濾式前面）
  const rest = [...g.ops];
  let saw = false;
  while (rest.length && (rest[0] === 'state' || rest[0] === 'exclude' || rest[0] === 'excl')) {
    const kw = rest.shift();
    if (!rest.length) return { out: [], err: ['Command line is not complete. Try option "help"'], code: 255 }; // NEXT_ARG → incomplete_command()
    const name = rest.shift(), m = scanState(name);
    if (m == null) return { out: [], err: [`ss: wrong state name: ${name}`], code: 255 };
    if (kw === 'state') { if (!saw) stateFilter = 0; stateFilter |= m; } else { if (!saw) stateFilter = SS_ALL; stateFilter &= ~m; }
    saw = true;
  }
  const wasDef = def;
  if (def) { stateFilter = stateFilter || SS_CONN; for (const db of DBS) dbSet(db); }
  if (stateFilter) f.states = stateFilter;
  // filter_merge_defaults：選了表就補上它的位址族，選了位址族就補上它的表
  for (const db of [...f.dbs]) if (!famsOf(db).some((a) => f.fams.has(a))) famsOf(db).forEach((a) => f.fams.add(a));
  for (const af of [...f.fams]) if (!AFS[af].dbs.some((d) => f.dbs.has(d))) AFS[af].dbs.forEach((d) => f.dbs.add(d));
  return { o, f, rest, def: wasDef, argc: g.ops.length };
}

// ───────────────────────── 過濾式（ssfilter.y）─────────────────────────

const KW = { dst: 'DCOND', src: 'SCOND', dport: 'DPORT', sport: 'SPORT', dev: 'DEVNAME', fwmark: 'FWMARK', cgroup: 'CGROUPPATH', autobound: 'AUTOBOUND',
  not: '!', and: '&', or: '|', ge: 'GEQ', geq: 'GEQ', le: 'LEQ', leq: 'LEQ', ne: 'NEQ', neq: 'NEQ', eq: '=', gt: '>', lt: '<' };
/** 照 yylex 切成記號：空白分開，符號一個一個拆 */
function lex(args) {
  const toks = [];
  for (const a of args) {
    let s = String(a);
    while (s.length) {
      s = s.replace(/^\s+/, '');
      if (!s) break;
      const two = s.slice(0, 2);
      if (['!=', '>=', '<=', '==', '&&', '||'].includes(two)) { toks.push({ k: { '!=': 'NEQ', '>=': 'GEQ', '<=': 'LEQ', '==': '=', '&&': '&', '||': '|' }[two] }); s = s.slice(2); continue; }
      if ('()!&|=<>'.includes(s[0])) { toks.push({ k: s[0] === '<' ? '<' : s[0] === '>' ? '>' : s[0] }); s = s.slice(1); continue; }
      const m = /^[^\s()!&|=<>]+/.exec(s);
      const w = m[0];
      s = s.slice(w.length);
      toks.push(KW[w] ? { k: KW[w], w } : { k: 'WORD', w });
    }
  }
  return toks;
}

/**
 * 解析過濾式。回傳 { f（判斷式，null 是全部）} 或 { err: [...], code, usage }。
 * hc(w, isPort) 照 parse_hostcond 解位址 / 埠：回傳 { port, addr: { v, n, bits } | null } 或 { err }
 */
export function ssFilter(args, hc) {
  const toks = lex(args);
  if (!toks.length) return { f: null };
  let p = 0;
  const peek = () => toks[p], take = () => toks[p++];
  const fail = () => { throw { syntax: true }; };
  const host = (isPort) => {
    const t = take();
    if (!t || t.k !== 'WORD') {
      // 關鍵字的位置不是位址：yylex 照樣交給 parse_hostcond
      if (t && t.w) { const r = hc(t.w, isPort); if (r.err) throw { msgs: [...r.err, 'Cannot parse dst/src address.'], code: 1 }; return r; }
      fail();
    }
    const r = hc(t.w, isPort);
    if (r.err) throw { msgs: [...r.err, 'Cannot parse dst/src address.'], code: 1 };
    return r;
  };
  function expr() {
    const t = peek();
    if (!t) fail();
    if (t.k === '(') { take(); const e = list(); if (!peek() || peek().k !== ')') fail(); take(); return e; }
    if (t.k === '!') { take(); return { op: 'not', a: expr() }; }
    if (t.k === 'DCOND' || t.k === 'SCOND') {
      take();
      if (peek() && peek().k === '=') take();
      return { op: t.k === 'DCOND' ? 'dst' : 'src', h: host(false) };
    }
    if (t.k === 'DPORT' || t.k === 'SPORT') {
      take();
      const side = t.k === 'DPORT' ? 'd' : 's', c = peek();
      const cmp = c && ['GEQ', 'LEQ', '>', '<', '=', 'NEQ'].includes(c.k) ? take().k : '=';
      const h = host(true);
      if (cmp === 'GEQ') return { op: side + 'ge', h };
      if (cmp === 'LEQ') return { op: side + 'le', h };
      if (cmp === '>') return { op: 'not', a: { op: side + 'le', h } };
      if (cmp === '<') return { op: 'not', a: { op: side + 'ge', h } };
      if (cmp === 'NEQ') return { op: 'not', a: { op: side === 'd' ? 'dst' : 'src', h: { ...h, portOnly: true } } };
      return { op: side === 'd' ? 'dst' : 'src', h: { ...h, portOnly: true } };
    }
    if (t.k === 'DEVNAME') {
      take();
      const c = take();
      if (!c || (c.k !== '=' && c.k !== 'NEQ')) fail();
      const d = take();
      if (!d || !d.w) throw { msgs: ['Cannot parse device.'], code: 1 };
      const e = { op: 'dev', name: d.w };
      return c.k === 'NEQ' ? { op: 'not', a: e } : e;
    }
    if (t.k === 'AUTOBOUND') { take(); return { op: 'auto' }; }
    if (t.k === 'FWMARK' || t.k === 'CGROUPPATH') {
      take();
      const c = take();
      if (!c || (c.k !== '=' && c.k !== 'NEQ')) fail();
      const d = take();
      if (t.k === 'FWMARK' && !(d && /^(0x[0-9a-f]+|\d+)(\/(0x[0-9a-f]+|\d+))?$/i.test(d.w || ''))) throw { msgs: [`Cannot parse mark ${d ? d.w || d.k : ''}.`], code: 1 };
      const e = { op: t.k === 'FWMARK' ? 'mark' : 'cgroup', w: d && d.w };
      return c.k === 'NEQ' ? { op: 'not', a: e } : e;
    }
    fail();
    return null;
  }
  function list() {
    let e = expr();
    for (;;) {
      const t = peek();
      if (!t || t.k === ')') return e;
      if (t.k === '|') { take(); e = { op: 'or', a: e, b: andList() }; continue; }
      if (t.k === '&') { take(); e = { op: 'and', a: e, b: expr() }; continue; }
      e = { op: 'and', a: e, b: expr() };
    }
  }
  // '|' 比 '&'（與並排的隱含 and）優先權低
  function andList() {
    let e = expr();
    for (;;) {
      const t = peek();
      if (!t || t.k === ')' || t.k === '|') return e;
      if (t.k === '&') take();
      e = { op: 'and', a: e, b: expr() };
    }
  }
  try {
    let e = andList();
    while (peek() && peek().k === '|') { take(); e = { op: 'or', a: e, b: andList() }; }
    if (p < toks.length) fail();
    return { f: e };
  } catch (x) {
    if (x && x.msgs) return { err: x.msgs, code: x.code };
    return { err: ['ss: bison bellows (while parsing filter): "syntax error!" Sorry.'], code: 255, usage: true };
  }
}

/** 位址在不在前綴裡（IPv4 對 IPv4、IPv6 對 IPv6；IPv4 也比對 ::ffff: 的 IPv6） */
function inPrefix(a, pf) {
  if (!a) return false;
  if (a.v === pf.v) {
    if (a.v === 4) return pf.bits === 0 || ((a.n ^ pf.n) >>> (32 - pf.bits)) === 0;
    const sh = BigInt(128 - pf.bits);
    return pf.bits === 0 || (a.n >> sh) === (pf.n >> sh);
  }
  if (a.v === 6 && pf.v === 4 && a.n >> 32n === 0xffffn) return inPrefix({ v: 4, n: Number(a.n & 0xffffffffn) }, pf);
  return false;
}
/** run_ssfilter */
export function ssMatch(e, s) {
  if (!e) return true;
  switch (e.op) {
    case 'and': return ssMatch(e.a, s) && ssMatch(e.b, s);
    case 'or': return ssMatch(e.a, s) || ssMatch(e.b, s);
    case 'not': return !ssMatch(e.a, s);
    case 'dst': case 'src': {
      const side = e.op === 'dst' ? s.remote : s.local, h = e.h;
      if (!side) return false;
      if (h.port != null && h.port !== side.port) return false;
      if (h.addr && !h.portOnly) return inPrefix(side.a, h.addr);
      return true;
    }
    case 'dge': return !!s.remote && s.remote.port >= e.h.port;
    case 'dle': return !!s.remote && s.remote.port <= e.h.port;
    case 'sge': return !!s.local && s.local.port >= e.h.port;
    case 'sle': return !!s.local && s.local.port <= e.h.port;
    case 'dev': return !!s.local && s.local.ifname === e.name;
    case 'auto': return !!s.local && !!s.autobound;
    case 'mark': return false;
    case 'cgroup': return false;
    default: return true;
  }
}

// ───────────────────────── 欄位與排版（render_calc_width / render）─────────────────────────

const COLS = () => [
  { al: 'L', h: 'Netid', d: '' }, { al: 'L', h: 'State', d: ' ' }, { al: 'L', h: 'Recv-Q', d: ' ' }, { al: 'L', h: 'Send-Q', d: ' ' },
  { al: 'R', h: 'Local Address:', d: ' ' }, { al: 'L', h: 'Port', d: '' }, { al: 'R', h: 'Peer Address:', d: ' ' }, { al: 'L', h: 'Port', d: '' },
  { al: 'L', h: 'Process', d: '' }, { al: 'L', h: '', d: '' }];
const tlen = (s) => new TextEncoder().encode(s).length; // C 的 strlen：位元組

/**
 * rows：每一列 10 個欄位的文字（Netid … Ext），header：要不要印標題，off：關掉的欄位，screen：畫面寬度（0 = 不是終端機）。
 * 回傳印出來的每一行（終端機會在畫面寬度自己折行：這裡照那個寬度切開）
 */
export function ssRender(rows, { header, off, screen }) {
  const cols = COLS().map((c, i) => ({ ...c, off: !!off[i], max: 0, w: 0 }));
  const lines = header ? [cols.map((c, i) => (i === 9 ? '' : c.h)), ...rows] : rows;
  for (const r of lines) cols.forEach((c, i) => { if (!c.off) c.max = Math.max(c.max, tlen(r[i] || '')); });
  const W = screen > 0 ? screen : Infinity;
  let first = true;
  for (const c of cols) {
    if (c.off) continue;
    c.w = !first && c.max ? c.max + c.d.length : c.max;
    c.w = Math.min(c.w, W);
    if (c.w) first = false;
  }
  if (screen > 0) {
    let len = 0, linecols = 0, eol = -1;
    for (let k = 0; k < cols.length; k++) {
      if (!cols[k].w) continue;
      linecols++;
      len += cols[k].w;
      const last = !cols.slice(k + 1).some((c) => c.w);
      if (!last && len < W) continue;
      if (len !== W) {
        if (len > W) { len -= cols[k].w; k--; linecols--; }
        const pad = W - len, spacing = Math.floor(pad / linecols);
        let rem = pad % linecols;
        for (let t = k; t > eol; t--) {
          if (!cols[t].w) continue;
          cols[t].w += spacing;
          if (rem) { cols[t].w++; rem--; }
        }
      }
      eol = k;
      len = 0;
      linecols = 0;
    }
  }
  const out = [];
  for (const r of lines) {
    let s = '', started = false;
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      if (c.off) continue;
      if (i === 0 || cols.slice(0, i).every((x) => x.off)) { /* 這一行的第一個欄位 */ }
      let printed = 0;
      if (started) { s += c.d; printed = c.d.length; }
      started = true;
      const v = r[i] || '', n = tlen(v);
      if (c.w && c.al === 'R') { const sp = c.w - n - printed; if (sp > 0) { s += ' '.repeat(sp); printed += sp; } }
      s += v;
      printed += n;
      if (c.w && c.al === 'L') { const sp = c.w - printed; if (sp > 0) s += ' '.repeat(sp); }
    }
    for (const piece of s.split('\n')) {
      if (screen > 0 && !piece.includes('\t')) { let q = piece; while (q.length > W) { out.push(q.slice(0, W)); q = q.slice(W); } out.push(q); }
      else out.push(piece);
    }
  }
  return out;
}

// ───────────────────────── 每一列的內容 ─────────────────────────

/** print_ms_timer */
export function msTimer(ms) {
  let secs = Math.floor(ms / 1000), msecs = ms % 1000, b = '';
  const minutes = Math.floor(secs / 60);
  secs %= 60;
  if (minutes) { msecs = 0; b += `${minutes}min`; if (minutes > 9) secs = 0; }
  if (secs) { if (secs > 9) msecs = 0; b += `${secs}${msecs ? '.' : 'sec'}`; }
  if (msecs) b += String(msecs).padStart(3, '0') + 'ms';
  return b;
}
/** %g（printf）：有效數字 6 位、去掉多餘的 0 */
const g = (x) => { if (!x) return '0'; const t = Number(x).toPrecision(6); return String(Number(t)); };
/** sprint_bw：bps 換成 K / M / G（ss.c 的 sprint_bw，%.1f） */
export function sprintBw(bw) {
  if (bw > 1e9) return (bw / 1e9).toFixed(1) + 'G';
  if (bw > 1e6) return (bw / 1e6).toFixed(1) + 'M';
  if (bw > 1e3) return (bw / 1e3).toFixed(1) + 'K';
  return bw.toFixed(0);
}

/** tcp_stats_print（-i）：x 是這條連線的 tcp_info */
function tcpStats(x, opt) {
  let s = '';
  if (opt && x.ts) s += ' ts';
  if (opt && x.sack) s += ' sack';
  if (x.cong) s += ` ${x.cong}`;
  if (x.wscale) s += ` wscale:${x.wscale[0]},${x.wscale[1]}`;
  if (x.rto) s += ` rto:${g(x.rto)}`;
  if (x.rtt) s += ` rtt:${g(x.rtt)}/${g(x.rttvar)}`;
  if (x.ato) s += ` ato:${g(x.ato)}`;
  if (x.mss) s += ` mss:${x.mss}`;
  if (x.pmtu) s += ` pmtu:${x.pmtu}`;
  if (x.rcvmss) s += ` rcvmss:${x.rcvmss}`;
  if (x.advmss) s += ` advmss:${x.advmss}`;
  if (x.cwnd) s += ` cwnd:${x.cwnd}`;
  if (x.ssthresh) s += ` ssthresh:${x.ssthresh}`;
  for (const k of ['bytes_sent', 'bytes_retrans', 'bytes_acked', 'bytes_received', 'segs_out', 'segs_in', 'data_segs_out', 'data_segs_in']) if (x[k]) s += ` ${k}:${x[k]}`;
  if (x.send) s += ` send ${sprintBw(x.send)}bps`;
  if (x.lastsnd) s += ` lastsnd:${x.lastsnd}`;
  if (x.lastrcv) s += ` lastrcv:${x.lastrcv}`;
  if (x.lastack) s += ` lastack:${x.lastack}`;
  if (x.pacing) s += ` pacing_rate ${sprintBw(x.pacing)}bps`;
  if (x.delivery) s += ` delivery_rate ${sprintBw(x.delivery)}bps`;
  if (x.delivered) s += ` delivered:${x.delivered}`;
  if (x.app_limited) s += ' app_limited';
  if (x.busy) s += ` busy:${x.busy}ms`;
  if (x.unacked) s += ` unacked:${x.unacked}`;
  if (x.rcv_rtt) s += ` rcv_rtt:${g(x.rcv_rtt)}`;
  if (x.rcv_space) s += ` rcv_space:${x.rcv_space}`;
  if (x.rcv_ssthresh) s += ` rcv_ssthresh:${x.rcv_ssthresh}`;
  if (x.minrtt) s += ` minrtt:${g(x.minrtt)}`;
  if (x.snd_wnd) s += ` snd_wnd:${x.snd_wnd}`;
  return s;
}
const skmem = (m) => ` skmem:(r${m.r || 0},rb${m.rb},t${m.t || 0},tb${m.tb},f${m.f || 0},w${m.w || 0},o${m.o || 0},bl${m.bl || 0},d${m.d || 0})`;

/** 位址的文字：IPv6 的萬用位址（沒有 v6only）是 *、其他的 IPv6 加中括號；-r 的時候換成名稱 */
function addrText(side, v6only, k, ctx) {
  const a = side.a;
  if (!a) return side.text || '*';
  if (a.v === 6 && !v6only && a.n === 0n) return '*';
  let t = k.o.r && ctx.host ? ctx.host(a) || side.text : side.text;
  if (t.includes(':')) t = `[${t}]`;
  return t;
}
/** resolve_service：-n 數字；0 是 *；臨時埠（ip_local_port_range）不查 /etc/services */
function portText(port, proto, k, ctx) {
  if (port === 0) return '*';
  if (k.o.n) return String(port);
  if (proto === 'raw') return ctx.protoName ? ctx.protoName(port) || String(port) : String(port);
  if (port >= (ctx.ephemeral || [32768, 60999])[0] && port <= (ctx.ephemeral || [32768, 60999])[1]) return String(port);
  return (ctx.serv && ctx.serv(port, proto === 'udp' ? 'udp' : 'tcp')) || String(port);
}
/** users:((…))：讀得到 /proc/PID/fd 的才列（不是 root 只看得到自己的程式）；pid 大的在前（user_ent_hash 從前面插進去） */
function usersText(s, k, ctx) {
  if (!(k.o.p || k.o.T) || !s.users) return '';
  const seen = s.users.filter((u) => ctx.root || u.uid === ctx.uid).sort((a, b) => b.pid - a.pid || b.fd - a.fd);
  if (!seen.length) return '';
  return ` users:(${seen.map((u) => `("${u.comm}",pid=${u.pid},${k.o.T ? `tid=${u.pid},` : ''}fd=${u.fd})`).join(',')})`;
}

/** 一個 socket 的 10 個欄位 */
function rowOf(s, k, ctx) {
  const r = new Array(10).fill('');
  r[0] = s.netid || s.db; // raw 的 ICMPv6 socket 印 icmp6（proto_name）
  r[1] = s.st;
  r[2] = String(s.rq || 0).padEnd(6);
  r[3] = String(s.wq || 0).padEnd(6);
  let proc = usersText(s, k, ctx);
  if (s.fam === 'inet' || s.fam === 'inet6') {
    r[4] = addrText(s.local, s.v6only, k, ctx) + (s.local.ifname ? `%${s.local.ifname}` : '') + ':';
    r[5] = portText(s.local.port, s.db, k, ctx);
    r[6] = addrText(s.remote, s.v6only, k, ctx) + ':';
    r[7] = portText(s.remote.port, s.db, k, ctx);
    if (k.o.opt && s.timer) proc += ` timer:(${s.timer.n},${msTimer(s.timer.ms)},${s.timer.re || 0})`;
    if (k.o.e) {
      if (s.uid) proc += ` uid:${s.uid}`;
      proc += ` ino:${s.ino || 0} sk:${(s.sk || 0).toString(16)}`;
      if (s.cg) proc += ` cgroup:${s.cg}`;
      // TIME-WAIT 與半開連線（request sock）：核心不給 v6only 與 shutdown 這兩項
      if (s.fam === 'inet6' && !s.mini) proc += ` v6only:${s.v6only ? 1 : 0}`;
      if (!s.mini) proc += ` ${s.shut & 1 ? '-' : '<'}-${s.shut & 2 ? '-' : '>'}`;
    }
    if (k.o.m || (k.o.i && s.db !== 'udp')) {
      if (!k.o.O) proc += '\n\t';
      if (k.o.m && s.mem) proc += skmem(s.mem);
      if (k.o.i && s.info) proc += tcpStats(s.info, k.o.opt);
    }
  } else if (s.fam === 'unix') {
    r[4] = (s.name || '*') + ' ';
    r[5] = String(s.ino);
    r[6] = (s.peerName || '*') + ' ';
    r[7] = String(s.peer || 0);
    if (k.o.m && s.mem) proc += skmem(s.mem);
    if (k.o.e) { proc += ` ${s.shut & 1 ? '-' : '<'}-${s.shut & 2 ? '-' : '>'}`; if (s.vfs) proc += ` ino:${s.vfs} dev:0/26`; }
  } else if (s.fam === 'netlink') {
    // 協定的名稱（nl_proto_n2a）與 pid：0 是核心，-n 都印數字；負的（同一個程式開的第二個以後）找不到程式，印數字
    r[4] = (k.o.n ? String(NL_NUM[s.proto] ?? s.proto) : s.proto) + ':';
    r[5] = s.pid === -1 ? '*' : s.pid === 0 ? (k.o.n ? '0' : 'kernel') : k.o.n || !s.comm || s.pid < 0 ? String(s.pid) : `${s.comm}/${s.pid}`;
    r[6] = '*';
    r[7] = '';
    if (k.o.e) proc += ` sk=${(s.sk || 0).toString(16)} cb=0 groups=0x${(s.groups || 0).toString(16).padStart(8, '0')}`;
  } else if (s.fam === 'packet') {
    r[4] = (s.proto || '*') + ':';
    r[5] = s.iface || '*';
    r[6] = '*';
    r[7] = '';
  }
  r[8] = proc;
  return r;
}

const NL_NUM = { rtnl: 0, fw: 3, tcpdiag: 4, nflog: 5, xfrm: 6, selinux: 7, iscsi: 8, audit: 9, fiblookup: 10, connector: 11, nft: 12, ip6fw: 13, 'dec-rt': 14, uevent: 15, genl: 16, 'scsi-trans': 18, ecryptfs: 19, rdma: 20, crypto: 21, smc: 22 };

// 每一種表印出來的順序（main() 依序呼叫 netlink_show、packet_show、unix_show、raw_show、udp_show、tcp_show…）
const ORDER = ['nl', 'p_raw', 'p_dgr', 'unix', 'raw', 'udp', 'tcp', 'dccp', 'sctp', 'mptcp'];
const groupOf = (db) => (db === 'u_str' || db === 'u_dgr' || db === 'u_seq' ? 'unix' : db === 'p_dgr' ? 'p_raw' : db);

/**
 * ss 本身。ctx = { cols（0 是輸出不是終端機）, root, uid, socks, sum（-s 的計數）, serv(port, proto), servPort(name, proto),
 * protoName(n), host(a)（-r）, ephemeral, readFile(name)（-F）, nameAddr(name)（過濾式裡的主機名稱） }。
 * 回傳 { out, err, code, ignored }
 */
export function ssMain(argv, ctx) {
  const a = ssArgs(argv);
  if (a.out || a.err) return { out: a.out || [], err: a.err || [], code: a.code };
  const { o, f } = a;
  const out = [], err = [];
  if (o.N != null) return { out, err: [`Cannot open network namespace "${o.N}": No such file or directory`], code: 1 };
  if (o.s) {
    const S = ctx.sum;
    out.push(`Total: ${S.socks}`, `TCP:   ${S.tcpTotal + S.tw} (estab ${S.estab}, closed ${S.tcpTotal - (S.tcp4 + S.tcp6 - S.tw)}, orphaned ${S.orphans || 0}, timewait ${S.tw})`, '',
      'Transport Total     IP        IPv6');
    const row = (n, x4, x6) => out.push(`${n}\t  ${String(x4 + x6).padEnd(9)} ${String(x4).padEnd(9)} ${String(x6).padEnd(9)}`);
    row('RAW', S.raw4, S.raw6);
    row('UDP', S.udp4, S.udp6);
    row('TCP', S.tcp4, S.tcp6);
    row('INET', S.raw4 + S.udp4 + S.tcp4, S.raw6 + S.udp6 + S.tcp6);
    row('FRAG', 0, 0);
    out.push('');
    if (a.def && a.argc === 0) return { out, err, code: 0, ignored: o.ignored };
  }
  if (!f.dbs.size) return { out, err: ['ss: no socket tables to show with such filter.'], code: 0 };
  if (!f.fams.size) return { out, err: ['ss: no families to show with such filter.'], code: 0 };
  if (!f.states) return { out, err: ['ss: no socket states to show with such filter.'], code: 0 };
  if (o.D != null) {
    if (!f.dbs.has('tcp')) return { out, err: ['ss: tcpdiag dump requested and no tcp in filter.'], code: 0 };
  }
  let fargs = a.rest;
  if (o.F != null) {
    const r = ctx.readFile ? ctx.readFile(o.F) : null;
    if (!r || !r.ok) return { out, err: [`fopen filter file: ${r && r.why ? r.why : 'No such file or directory'}`], code: 255 };
    fargs = r.text.split('\n').filter((l) => l && l[0] !== '#' && l[0] !== '0');
  }
  const ff = ssFilter(fargs, (w, isPort) => hostCond(w, isPort, f, ctx));
  if (ff.err) return { out, err: ff.usage ? [...ff.err, ...SS_USAGE] : ff.err, code: ff.code };
  const k = { o };
  const pick = ctx.socks.filter((s) => f.dbs.has(s.db) && f.fams.has(s.fam) && (f.states & (1 << SS[s.st])) && ssMatch(ff.f, s));
  // 同一種表：IPv4 先、IPv6 後（inet_show_netlink 先問 AF_INET）
  const famRank = (s) => (s.fam === 'inet6' ? 1 : 0);
  pick.sort((x, y) => ORDER.indexOf(groupOf(x.db)) - ORDER.indexOf(groupOf(y.db)) || famRank(x) - famRank(y) || (x.ord ?? 0) - (y.ord ?? 0));
  // -K（SOCK_DESTROY）：raw、udp、tcp 的每個符合的 socket 先叫核心關掉（送 RST），關掉了才印。
  //   一般帳號沒有 CAP_NET_ADMIN：第一個就被拒絕（perror「SOCK_DESTROY answers」），那一種表的 inet_show_netlink 失敗，
  //   ss 就改讀 /proc/net/tcp（udp、raw）——那裡不會關，符合的照樣全部印出來（iproute2 6.1.0 真的是這樣）。
  //   root：這個模擬不替你關掉連線，raw、udp、tcp 的一個也不印（kill 是符合的數目，終端機的提示用）；unix、netlink 的本來就不關
  let show = pick, kill = null;
  if (o.K) {
    const inet = (x) => x.db === 'raw' || x.db === 'udp' || x.db === 'tcp';
    kill = pick.filter(inet).length;
    if (ctx.root) show = pick.filter((x) => !inet(x));
    else for (const db of ['raw', 'udp', 'tcp']) if (pick.some((x) => x.db === db)) err.push('SOCK_DESTROY answers: Operation not permitted');
  }
  const rows = show.map((s) => rowOf(s, k, ctx));
  out.push(...ssRender(rows, { header: !o.H, off: offOf(f), screen: ctx.cols }));
  return { out, err, code: 0, ignored: o.ignored, shown: show, ...(kill != null ? { kill } : {}) };
}
/** 只有一種表就不印 Netid、只看一種狀態就不印 State */
function offOf(f) {
  const off = new Array(10).fill(false);
  if (f.dbs.size === 1) off[0] = true;
  const st = f.states;
  if (!(st & (st - 1))) off[1] = true;
  return off;
}
/** parse_hostcond：w 是過濾式裡的一個位址或埠 */
function hostCond(w0, isPort, f, ctx) {
  let w = w0, fam = null;
  if (/^inet:/.test(w)) { fam = 4; w = w.slice(5); } else if (/^inet6:/.test(w)) { fam = 6; w = w.slice(6); }
  let addr = w, port = null;
  if (isPort) { port = w; addr = ''; }
  else if (w[0] === '[') { const e = w.indexOf(']'); if (e < 0) return { err: [] }; addr = w.slice(1, e); port = w.slice(e + 1); }
  else if (w[0] === '*') { addr = ''; port = w.slice(1); }
  else { const base = w.includes('/') ? w.slice(w.indexOf('/')) : w, c = base.lastIndexOf(':'); if (c >= 0) { const at = w.length - base.length + c; addr = w.slice(0, at); port = w.slice(at); } }
  const r = { port: null, addr: null };
  if (port) {
    let p = port[0] === ':' ? port.slice(1) : port;
    if (p && p !== '*') {
      if (/^\d+$/.test(p)) r.port = +p;
      else {
        const u = f.dbs.has('udp') && ctx.servPort ? ctx.servPort(p, 'udp') : null, t = f.dbs.has('tcp') && ctx.servPort ? ctx.servPort(p, 'tcp') : null;
        if (u != null && t != null && u !== t) return { err: [`Error: ambiguous port "${p}".`] };
        const n = u ?? t;
        if (n == null) return { err: [`Error: "${p}" does not look like a port.`] };
        r.port = n;
      }
    }
  }
  if (!isPort && addr && addr !== '*') {
    const pf = ctx.prefix ? ctx.prefix(addr, fam) : null;
    if (!pf) return { err: [`Error: an inet prefix is expected rather than "${addr}".`] };
    r.addr = pf;
  }
  return r;
}

// ───────────────────────── 接上模擬 ─────────────────────────

const SERV_EXTRA = { tcp: { 554: 'rtsp' }, udp: { 554: 'rtsp' } };
const PROTOS = { 0: 'ip', 1: 'icmp', 2: 'igmp', 6: 'tcp', 17: 'udp', 41: 'ipv6', 47: 'gre', 50: 'esp', 51: 'ah', 58: 'ipv6-icmp', 89: 'ospf', 112: 'vrrp', 132: 'sctp', 255: 'raw' };

/**
 * 在主機上執行 ss。env = { state, dev, user, root（sudo）, cols（0 是接到管線）, pid（這一次 ss 的 pid）,
 * readFile(path) → { ok, text, why }, resolve(name) → [{ v, n }]（-r 與過濾式裡的名稱）, name(a)（-r：位址 → 名稱或 null）}。
 * 回傳 ssMain 的結果，多了 socks（這台全部的 socket）
 */
export function ssRun(argv, env) {
  const { socks, sum } = hostSockets(env.state, env.dev, { user: env.user, cmd: env.cmd });
  const all = [...socks, ssSelf(env.pid, env.root ? 0 : 1000)];
  // net.ipv4.ip_local_port_range（臨時埠的範圍：這些埠不查 /etc/services）
  const range = String((env.dev.sysctl || {})['net.ipv4.ip_local_port_range'] || '32768 60999').split(/\s+/).map(Number);
  const ctx = {
    cols: env.cols || 0, root: !!env.root, uid: env.root ? 0 : 1000, socks: all, sum,
    serv: (port, proto) => servName(port, proto) || (SERV_EXTRA[proto] || {})[port] || null,
    servPort: (name, proto) => servPort(name, proto) ?? Object.entries(SERV_EXTRA[proto] || {}).find(([, v]) => v === name)?.[0] ?? null,
    protoName: (n) => PROTOS[n] || null, host: env.name ? (a) => env.name(a) : null, ephemeral: range.length === 2 ? range : [32768, 60999],
    readFile: env.readFile, prefix: (addr, fam) => prefixOf(addr, fam, env.resolve),
  };
  const r = ssMain(argv, ctx);
  return { ...r, socks: all };
}

/** 過濾式裡的位址（get_prefix_1）：10.0.0.0/8、192.168.1.5、[::1]、名稱（getaddrinfo） */
function prefixOf(addr, fam, resolve) {
  const m = /^(.*?)(?:\/(\d+))?$/.exec(addr), a = m[1], bits = m[2];
  const v4 = parseIp(a);
  if (v4 != null && fam !== 6) { const b = bits == null ? 32 : +bits; return b > 32 ? null : { v: 4, n: v4 >>> 0, bits: b }; }
  const v6 = parseIp6(a);
  if (v6 != null && fam !== 4) { const b = bits == null ? 128 : +bits; return b > 128 ? null : { v: 6, n: v6, bits: b }; }
  if (bits == null && resolve && /^[A-Za-z0-9][\w.-]*$/.test(a)) {
    const hit = (resolve(a) || []).find((x) => !fam || x.v === fam);
    if (hit) return { ...hit, bits: hit.v === 4 ? 32 : 128 };
  }
  return null;
}
