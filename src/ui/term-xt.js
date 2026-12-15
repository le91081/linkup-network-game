// iptables 1.8.10 的擴充模組（extensions/libxt_*.c、libipt_*.c、libip6t_*.c）：-m 的比對與 -j 的目標。
// 每一個模組：選項（給 getopt_long 認的長選項）、解析（錯誤訊息照原始碼）、檢查（x6_fcheck）、-L 印的樣子（print）、-h 的說明。
// 存檔的樣子（-S、iptables-save）在 engine/netfilter.js 的 MATCH_SAVE / TARGET_SAVE（遊戲的說明也用它）。
// 解析出來的東西就是 engine/netfilter.js 的規則模型（m：比對；x：目標的選項），封包真的照它比對。
import { servName, servPort } from './term-tcpdump.js';
import { parseIp, fmtIp } from '../engine/ip.js';
import { parseIp6, fmtIp6 } from '../engine/ip6.js';

/** libxtables 的 xtables_strtoui：strtoumax(…, 0)（0x 是十六進位、0 開頭是八進位），不能有負號；end 不是 null 的話回傳 { v, rest } */
export function strtoui(s, min, max, partial = false) {
  const str = String(s);
  const m = /^\s*(\+?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)/.exec(str);
  if (!m || /^\s*-/.test(str)) return null;
  const t = m[2], v = /^0[xX]/.test(t) ? parseInt(t, 16) : t.length > 1 && t[0] === '0' ? parseInt(t, 8) : parseInt(t, 10);
  const rest = str.slice(m[0].length);
  if (!partial && rest !== '') return null;
  if (v < min || (max && v > max)) return null;
  return partial ? { v, rest } : v;
}
/** /etc/services 的名稱（getservbyport）：沒有就 null */
const portToName = (p, proto) => (proto === 'tcp' || proto === 'udp' ? servName(p, proto) : null);
/** xtables_parse_port：數字或 /etc/services 的名稱 */
function parsePort(X, s, proto) {
  const n = strtoui(s, 0, 65535);
  if (n != null) return n;
  const p = servPort(s, proto);
  if (p != null) return p;
  return X.err(`invalid port/service \`${s}' specified`);
}
/** xtables_getportbyname（不分協定） */
function portByName(s) {
  const n = strtoui(s, 0, 65535);
  if (n != null) return n;
  const p = servPort(s);
  return p == null ? -1 : p;
}
/** XTTYPE_PORTRC（a、a:b、:b、a:）：udp、conntrack 用的 */
function portRc(X, e, arg) {
  const parts = String(arg).split(':'), r = [0, 65535];
  if (parts.length > 2) X.err(`${X.ext}: Too many components for option "--${e.name}" (max: 2)\n`);
  parts.forEach((p, i) => {
    if (p === '') return;
    const v = portByName(p);
    if (v < 0) X.err(`Port "${p}" does not resolve to anything.\n`);
    r[i] = v;
  });
  if (parts.length === 1) r[1] = r[0];
  return r;
}
/** XTTYPE_UINT8 / UINT16 / UINT32 */
function uintOpt(X, e, arg, max) {
  const lo = e.min || 0, hi = e.max || max;
  const v = strtoui(arg, lo, hi);
  if (v == null) X.err(`${X.ext}: bad value for option "--${e.name}", or out of range (${lo}-${hi}).\n`);
  return v;
}
/** XTTYPE_UINT16RC（length）：a、a:b、:b、a: */
function uintRc(X, e, arg, max) {
  const parts = String(arg).split(':');
  if (parts.length > 2) X.err(`${X.ext}: Too many components for option "--${e.name}" (max: 2)\n`);
  const r = parts.map((p, i) => {
    if (p === '') return i === 0 ? 0 : max;
    const v = strtoui(p, 0, max);
    if (v == null) X.err(`${X.ext}: bad value for option "--${e.name}" near "${p}", or out of range (0-${max}).\n`);
    return v;
  });
  if (r.length === 1) r[1] = r[0];
  return r;
}

// ───────────── tcp（libxt_tcp.c：舊式的 parse，沒有共用的檢查） ─────────────
const TCP_FLAG = [['FIN', 0x01], ['SYN', 0x02], ['RST', 0x04], ['PSH', 0x08], ['ACK', 0x10], ['URG', 0x20], ['ALL', 0x3f], ['NONE', 0]];
function tcpFlagParse(X, s) {
  let r = 0;
  for (const p of String(s).split(',').filter((x) => x !== '')) {
    const f = TCP_FLAG.find(([n]) => n.toLowerCase() === p.toLowerCase());
    if (!f) X.err(`Unknown TCP flag \`${p}'`);
    r |= f[1];
  }
  return r;
}
/** print_tcpf：FIN,SYN,RST,PSH,ACK,URG 的順序，沒有就 NONE */
export function tcpfName(f) {
  const l = TCP_FLAG.slice(0, 6).filter(([, b]) => f & b).map(([n]) => n);
  return l.length ? l.join(',') : 'NONE';
}
function tcpPorts(X, s, proto) {
  const k = String(s).indexOf(':');
  if (k < 0) { const p = parsePort(X, s, proto); return [p, p]; }
  const a = s.slice(0, k), b = s.slice(k + 1);
  const r = [a ? parsePort(X, a, proto) : 0, b ? parsePort(X, b, proto) : 65535];
  if (r[0] > r[1]) X.err('invalid portrange (min > max)');
  return r;
}
/** print_ports：有設定（或反向）才印 */
function printPorts(name, r, inv, numeric, proto) {
  const [lo, hi] = r || [0, 65535];
  if (lo === 0 && hi === 65535 && !inv) return '';
  const pp = (p) => (numeric ? `${p}` : portToName(p, proto) || `${p}`);
  return lo === hi ? ` ${name}:${inv ? '!' : ''}${pp(lo)}` : ` ${name}s:${inv ? '!' : ''}${pp(lo)}:${pp(hi)}`;
}
const tcp = {
  name: 'tcp', old: true,
  opts: [{ name: 'source-port', id: 1, has: 1 }, { name: 'sport', id: 1, has: 1 }, { name: 'destination-port', id: 2, has: 1 }, { name: 'dport', id: 2, has: 1 },
    { name: 'syn', id: 3, has: 0 }, { name: 'tcp-flags', id: 4, has: 1 }, { name: 'tcp-option', id: 5, has: 1 }],
  init: () => ({ n: 'tcp' }),
  parse(m, e, arg, inv, X) {
    const fl = (X.flags ||= 0);
    if (e.id === 1) {
      if (fl & 1) X.err("Only one `--source-port' allowed");
      m.sp = tcpPorts(X, arg, 'tcp'); if (inv) m.spn = true; X.flags |= 1;
    } else if (e.id === 2) {
      if (fl & 2) X.err("Only one `--destination-port' allowed");
      m.dp = tcpPorts(X, arg, 'tcp'); if (inv) m.dpn = true; X.flags |= 2;
    } else if (e.id === 3 || e.id === 4) {
      if (fl & 4) X.err("Only one of `--syn' or `--tcp-flags'  allowed");
      if (e.id === 3) m.fl = { mask: 0x17, cmp: 0x02, n: !!inv };
      else {
        const next = X.peek();
        if (next == null || next[0] === '-' || next[0] === '!') X.err('--tcp-flags requires two args.');
        X.take();
        m.fl = { mask: tcpFlagParse(X, arg), cmp: tcpFlagParse(X, next), n: !!inv };
      }
      X.flags |= 4;
    } else if (e.id === 5) {
      if (fl & 8) X.err("Only one `--tcp-option' allowed");
      const v = strtoui(arg, 1, 255);
      if (v == null) X.err(`Bad TCP option "${arg}"`);
      m.opt = v; if (inv) m.optn = true; X.flags |= 8;
    }
  },
  print: (m, num) => ' tcp' + printPorts('spt', m.sp, m.spn, num, 'tcp') + printPorts('dpt', m.dp, m.dpn, num, 'tcp')
    + (m.opt || m.optn ? ` option=${m.optn ? '!' : ''}${m.opt || 0}` : '')
    + (m.fl && (m.fl.mask || m.fl.n) ? ` flags:${m.fl.n ? '!' : ''}${num ? `0x${hex2(m.fl.mask)}/0x${hex2(m.fl.cmp)}` : `${tcpfName(m.fl.mask)}/${tcpfName(m.fl.cmp)}`}` : ''),
  help: ['tcp match options:', '[!] --tcp-flags mask comp\tmatch when TCP flags & mask == comp', '\t\t\t\t(Flags: SYN ACK FIN RST URG PSH ALL NONE)', '[!] --syn\t\t\tmatch when only SYN flag set', '\t\t\t\t(equivalent to --tcp-flags SYN,RST,ACK,FIN SYN)', '[!] --source-port port[:port]', ' --sport ...', '\t\t\t\tmatch source port(s)', '[!] --destination-port port[:port]', ' --dport ...', '\t\t\t\tmatch destination port(s)', '[!] --tcp-option number        match if TCP option set'],
  /** nft 的原生 tcp（--tcp-option、反向的 --tcp-option 以外）要 -p tcp（nft.c 的 add_nft_tcp） */
  native: (m) => !(m.opt != null || m.optn) && !!(m.sp || m.dp || m.fl),
};
const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, '0');

// ───────────── udp（libxt_udp.c） ─────────────
const udp = {
  name: 'udp',
  opts: [{ name: 'source-port', id: 0, has: 1, inv: true }, { name: 'sport', id: 0, has: 1, inv: true }, { name: 'destination-port', id: 1, has: 1, inv: true }, { name: 'dport', id: 1, has: 1, inv: true }],
  init: () => ({ n: 'udp' }),
  parse(m, e, arg, inv, X) {
    const r = portRc(X, e, arg);
    if (e.id === 0) { m.sp = r; if (inv) m.spn = true; } else { m.dp = r; if (inv) m.dpn = true; }
  },
  print: (m, num) => ' udp' + printPorts('spt', m.sp, m.spn, num, 'udp') + printPorts('dpt', m.dp, m.dpn, num, 'udp'),
  help: ['udp match options:', '[!] --source-port port[:port]', ' --sport ...', '\t\t\t\tmatch source port(s)', '[!] --destination-port port[:port]', ' --dport ...', '\t\t\t\tmatch destination port(s)'],
  native: (m) => !!(m.sp || m.dp),
};

// ───────────── icmp / icmp6（libipt_icmp.c、libip6t_icmp6.c、libxt_icmp.h） ─────────────
const ICMP4 = [['any', 255, 0, 255], ['echo-reply', 0, 0, 255], ['pong', 0, 0, 255], ['destination-unreachable', 3, 0, 255], ['network-unreachable', 3, 0, 0], ['host-unreachable', 3, 1, 1], ['protocol-unreachable', 3, 2, 2], ['port-unreachable', 3, 3, 3], ['fragmentation-needed', 3, 4, 4], ['source-route-failed', 3, 5, 5], ['network-unknown', 3, 6, 6], ['host-unknown', 3, 7, 7], ['network-prohibited', 3, 9, 9], ['host-prohibited', 3, 10, 10], ['TOS-network-unreachable', 3, 11, 11], ['TOS-host-unreachable', 3, 12, 12], ['communication-prohibited', 3, 13, 13], ['host-precedence-violation', 3, 14, 14], ['precedence-cutoff', 3, 15, 15], ['source-quench', 4, 0, 255], ['redirect', 5, 0, 255], ['network-redirect', 5, 0, 0], ['host-redirect', 5, 1, 1], ['TOS-network-redirect', 5, 2, 2], ['TOS-host-redirect', 5, 3, 3], ['echo-request', 8, 0, 255], ['ping', 8, 0, 255], ['router-advertisement', 9, 0, 255], ['router-solicitation', 10, 0, 255], ['time-exceeded', 11, 0, 255], ['ttl-exceeded', 11, 0, 255], ['ttl-zero-during-transit', 11, 0, 0], ['ttl-zero-during-reassembly', 11, 1, 1], ['parameter-problem', 12, 0, 255], ['ip-header-bad', 12, 0, 0], ['required-option-missing', 12, 1, 1], ['timestamp-request', 13, 0, 255], ['timestamp-reply', 14, 0, 255], ['address-mask-request', 17, 0, 255], ['address-mask-reply', 18, 0, 255]];
const ICMP6 = [['destination-unreachable', 1, 0, 255], ['no-route', 1, 0, 0], ['communication-prohibited', 1, 1, 1], ['beyond-scope', 1, 2, 2], ['address-unreachable', 1, 3, 3], ['port-unreachable', 1, 4, 4], ['failed-policy', 1, 5, 5], ['reject-route', 1, 6, 6], ['packet-too-big', 2, 0, 255], ['time-exceeded', 3, 0, 255], ['ttl-exceeded', 3, 0, 255], ['ttl-zero-during-transit', 3, 0, 0], ['ttl-zero-during-reassembly', 3, 1, 1], ['parameter-problem', 4, 0, 255], ['bad-header', 4, 0, 0], ['unknown-header-type', 4, 1, 1], ['unknown-option', 4, 2, 2], ['echo-request', 128, 0, 255], ['ping', 128, 0, 255], ['echo-reply', 129, 0, 255], ['pong', 129, 0, 255], ['mld-listener-query', 130, 0, 255], ['mld-listener-report', 131, 0, 255], ['mld-listener-done', 132, 0, 255], ['mld-listener-reduction', 132, 0, 255], ['router-solicitation', 133, 0, 255], ['router-advertisement', 134, 0, 255], ['neighbour-solicitation', 135, 0, 255], ['neighbor-solicitation', 135, 0, 255], ['neighbour-advertisement', 136, 0, 255], ['neighbor-advertisement', 136, 0, 255], ['redirect', 137, 0, 255]];
/** __parse_icmp：名稱（不分大小寫、可以只打前面）或 type[/code] */
function icmpParse(X, T, what, s) {
  let hit = -1;
  T.forEach((c, i) => {
    if (c[0].slice(0, s.length).toLowerCase() !== s.toLowerCase() || s.length > c[0].length) return;
    if (hit >= 0) X.err(`Ambiguous ${what} type \`${s}': \`${T[hit][0]}' or \`${c[0]}'?`);
    hit = i;
  });
  if (hit >= 0) return { type: T[hit][1], code: [T[hit][2], T[hit][3]] };
  const range = (str) => {
    const a = strtoui(str, 0, 255, true);
    if (!a) return null;
    let lo = a.v, hi = a.v, rest = a.rest;
    if (rest[0] === ':') { const b = strtoui(rest.slice(1), 0, 255, true); if (!b) return null; hi = b.v; rest = b.rest; }
    return { lo, hi, rest };
  };
  const t = range(s);
  if (!t) X.err(`Unknown ${what} type \`${s}'`);
  let code = [0, 255];
  if (t.rest[0] === '/') {
    const c = range(t.rest.slice(1));
    if (!c) X.err(`Unknown ${what} code \`${s}'`);
    code = [c.lo, c.hi];
    if (c.rest) X.err(`unknown character ${c.rest[0]}`);
  } else if (t.rest) X.err(`unknown character ${t.rest[0]}`);
  if (t.lo !== t.hi) X.err(`${what} type range not supported`);
  return { type: t.lo, code };
}
function icmpPrint(T, type, code, inv, num) {
  const [lo, hi] = code || [0, 255];
  if (!num) {
    const c = T.find((x) => x[1] === type && x[2] === lo && x[3] === hi);
    if (c) return ` ${inv ? '!' : ''}${c[0]}`;
  }
  return `${inv ? ' !' : ''}type ${type}${lo === hi ? ` code ${lo}` : lo !== 0 || hi !== 255 ? ` codes ${lo}-${hi}` : ''}`;
}
function icmpTypes(T) {
  let s = '';
  T.forEach((c, i) => {
    if (i && c[1] === T[i - 1][1]) s += c[2] === T[i - 1][2] && c[3] === T[i - 1][3] ? ` (${c[0]})` : `\n   ${c[0]}`;
    else s += `\n${c[0]}`;
  });
  return s.split('\n');
}
const icmp = {
  name: 'icmp', fam: 'ip',
  opts: [{ name: 'icmp-type', id: 0, has: 1, inv: true, mand: true }],
  init: () => ({ n: 'icmp', type: 255, code: null }),
  parse(m, e, arg, inv, X) {
    const r = icmpParse(X, ICMP4, 'ICMP', arg);
    m.type = r.type; m.code = r.code[0] === 0 && r.code[1] === 255 ? null : r.code;
    if (inv) m.not = true;
  },
  print: (m, num) => ' icmp' + icmpPrint(ICMP4, m.type, m.code, m.not, num),
  get help() { const t = icmpTypes(ICMP4); return ['icmp match options:', '[!] --icmp-type typename\tmatch icmp type', '[!] --icmp-type type[/code]\t(or numeric type or type/code)', 'Valid ICMP Types:' + t[0], ...t.slice(1)]; },
};
const icmp6 = {
  name: 'icmp6', fam: 'ip6',
  opts: [{ name: 'icmpv6-type', id: 0, has: 1, inv: true, mand: true }],
  init: () => ({ n: 'icmp6', type: 0, code: null }),
  parse(m, e, arg, inv, X) {
    const r = icmpParse(X, ICMP6, 'ICMPv6', arg);
    m.type = r.type; m.code = r.code[0] === 0 && r.code[1] === 255 ? null : r.code;
    if (inv) m.not = true;
  },
  print: (m, num) => ' ipv6-icmp' + icmpPrint(ICMP6, m.type, m.code, m.not, num),
  get help() { const t = icmpTypes(ICMP6); return ['icmpv6 match options:', '[!] --icmpv6-type typename\tmatch icmpv6 type', '\t\t\t\t(or numeric type or type/code)', 'Valid ICMPv6 Types:' + t[0], ...t.slice(1)]; },
};

// ───────────── conntrack / state（libxt_conntrack.c：state 是 conntrack 的別名） ─────────────
const CT_ORDER = ['INVALID', 'NEW', 'RELATED', 'ESTABLISHED', 'UNTRACKED', 'SNAT', 'DNAT'];
const CT_PARSE = ['INVALID', 'NEW', 'ESTABLISHED', 'RELATED', 'UNTRACKED', 'SNAT', 'DNAT'];
/** 每一個是名稱開頭的幾個字（不分大小寫）；照列表的順序排（RELATED 在 ESTABLISHED 前面） */
function ctStates(X, arg, names, bad) {
  const set = new Set();
  let s = String(arg);
  const one = (item) => names.find((n) => item.length <= n.length && n.slice(0, item.length).toLowerCase() === item.toLowerCase());
  for (;;) {
    const k = s.indexOf(',');
    if (k < 0) break;
    const n = k > 0 && one(s.slice(0, k));
    if (!n) X.err(`${bad} "${s}"`);
    set.add(n); s = s.slice(k + 1);
  }
  if (bad === 'Bad state' && !s) X.err('"--state" requires a list of states with no spaces, e.g. ESTABLISHED,RELATED');
  const n = s && one(s);
  if (!n) X.err(`${bad} "${s}"`);
  set.add(n);
  return CT_ORDER.filter((x) => set.has(x));
}
const CT_UNSUP = new Set(['ctorigsrc', 'ctorigdst', 'ctreplsrc', 'ctrepldst', 'ctstatus', 'ctexpire', 'ctorigsrcport', 'ctorigdstport', 'ctreplsrcport', 'ctrepldstport']);
const conntrack = {
  name: 'conntrack',
  opts: ['ctstate', 'ctproto', 'ctorigsrc', 'ctorigdst', 'ctreplsrc', 'ctrepldst', 'ctstatus', 'ctexpire', 'ctorigsrcport', 'ctorigdstport', 'ctreplsrcport', 'ctrepldstport', 'ctdir'].map((name, id) => ({ name, id, has: 1, inv: name !== 'ctdir' })),
  init: () => ({ n: 'conntrack' }),
  parse(m, e, arg, inv, X) {
    if (e.name === 'ctstate') { m.st = ctStates(X, arg, CT_PARSE, 'Bad ctstate'); if (inv) m.stn = true; return; }
    if (e.name === 'ctproto') {
      const p = X.proto(arg);
      if (p === 0 && inv) X.err('conntrack: --ctproto 0 given, but this is not allowed in combination with "!"'); // libxt_conntrack.c 的 conntrack_mt_parse
      m.ctp = p; if (inv) m.ctpn = true; return;
    }
    if (e.name === 'ctdir') {
      if (arg.toLowerCase() === 'original') m.dir = 'ORIGINAL';
      else if (arg.toLowerCase() === 'reply') m.dir = 'REPLY';
      else X.err(`conntrack: Bad value for "--ctdir" option: "${arg}"`);
      return;
    }
    if (CT_UNSUP.has(e.name)) X.unsup(`-m conntrack --${e.name}`);
  },
  check(m, f, X) { if (!f.size) X.err('conntrack: At least one option is required'); },
  print: (m) => (m.st ? `${m.stn ? ' !' : ''} ctstate ${m.st.join(',')}` : '') + (m.ctp != null ? `${m.ctpn ? ' !' : ''} ctproto ${m.ctp}` : '') + (m.dir ? ` ctdir ${m.dir}` : ''),
  help: ['conntrack match options:', '[!] --ctstate {INVALID|ESTABLISHED|NEW|RELATED|UNTRACKED|SNAT|DNAT}[,...]', '                               State(s) to match', '[!] --ctproto proto            Protocol to match; by number or name, e.g. "tcp"', '[!] --ctorigsrc address[/mask]', '[!] --ctorigdst address[/mask]', '[!] --ctreplsrc address[/mask]', '[!] --ctrepldst address[/mask]', '                               Original/Reply source/destination address', '[!] --ctorigsrcport port', '[!] --ctorigdstport port', '[!] --ctreplsrcport port', '[!] --ctrepldstport port', '                               TCP/UDP/SCTP orig./reply source/destination port', '[!] --ctstatus {NONE|EXPECTED|SEEN_REPLY|ASSURED|CONFIRMED}[,...]', '                               Status(es) to match', '[!] --ctexpire time[:time]     Match remaining lifetime in seconds against', '                               value or range of values (inclusive)', '    --ctdir {ORIGINAL|REPLY}   Flow direction of packet'],
};
const state = {
  name: 'state',
  opts: [{ name: 'state', id: 0, has: 1, inv: true, mand: true }],
  init: () => ({ n: 'state', st: [] }),
  parse(m, e, arg, inv, X) { m.st = ctStates(X, arg, CT_PARSE.slice(0, 5), 'Bad state'); if (inv) m.not = true; },
  print: (m) => `${m.not ? ' !' : ''} state ${m.st.join(',')}`,
  help: ['state match options:', ' [!] --state [INVALID|ESTABLISHED|NEW|RELATED|UNTRACKED][,...]', '\t\t\t\tState(s) to match'],
};

// ───────────── multiport（libxt_multiport.c，revision 1） ─────────────
const MP_PROTO = { 6: 'tcp', 17: 'udp', 136: 'udplite', 132: 'sctp', 33: 'dccp' };
const multiport = {
  name: 'multiport',
  opts: [{ name: 'source-ports', id: 0, has: 1, inv: true, excl: [0, 1, 2] }, { name: 'sports', id: 0, has: 1, inv: true, excl: [0, 1, 2] }, { name: 'destination-ports', id: 1, has: 1, inv: true, excl: [0, 1, 2] }, { name: 'dports', id: 1, has: 1, inv: true, excl: [0, 1, 2] }, { name: 'ports', id: 2, has: 1, inv: true, excl: [0, 1, 2] }],
  init: () => ({ n: 'multiport', dir: 'ports', ports: [] }),
  parse(m, e, arg, inv, X) {
    if (X.pinv) X.err('multiport only works with TCP, UDP, UDPLITE, SCTP and DCCP');
    const proto = MP_PROTO[X.pnum];
    if (!proto) X.err(X.pnum ? 'multiport only works with TCP, UDP, UDPLITE, SCTP and DCCP' : "multiport needs `-p tcp', `-p udp', `-p udplite', `-p sctp' or `-p dccp'");
    const items = String(arg).split(','), out = [];
    let slots = 0;
    for (const it of items) {
      if (slots >= 15) X.err('too many ports specified');
      const k = it.indexOf(':');
      if (k >= 0) {
        if (slots === 14) X.err('too many ports specified');
        const a = parsePort(X, it.slice(0, k), proto), b = parsePort(X, it.slice(k + 1), proto);
        if (a >= b) X.err('invalid portrange specified');
        out.push([a, b]); slots += 2;
      } else { const a = parsePort(X, it, proto); out.push([a, a]); slots++; }
    }
    m.ports = out; m.dir = ['sports', 'dports', 'ports'][e.id];
    if (inv) m.not = true;
  },
  check(m, f, X) { if (!f.size) X.err('multiport expection an option'); },
  print(m, num, X) {
    const proto = MP_PROTO[X.pnum], pp = (p) => (num ? `${p}` : portToName(p, proto) || `${p}`);
    return ` multiport ${m.dir} ${m.not ? ' !' : ''}${m.ports.map((r) => (r[0] === r[1] ? pp(r[0]) : `${pp(r[0])}:${pp(r[1])}`)).join(',')}`;
  },
  help: ['multiport match options:', '[!] --source-ports port[,port:port,port...]', ' --sports ...', '\t\t\t\tmatch source port(s)', '[!] --destination-ports port[,port:port,port...]', ' --dports ...', '\t\t\t\tmatch destination port(s)', '[!] --ports port[,port:port,port]', '\t\t\t\tmatch both source and destination port(s)'],
};

// ───────────── comment、limit ─────────────
const comment = {
  name: 'comment',
  opts: [{ name: 'comment', id: 0, has: 1, mand: true }],
  init: () => ({ n: 'comment', c: '' }),
  parse(m, e, arg) { m.c = String(arg).slice(0, 255); }, // char comment[256]：太長的被截掉，不會報錯
  print: (m) => ` /* ${m.c} */`,
  help: ['comment match options:', '--comment COMMENT             Attach a comment to a rule'],
};
const LIMIT_SCALE = 10000, RATES = [['day', 86400], ['hour', 3600], ['min', 60], ['sec', 1]];
/** parse_rate：N[/second|/minute|/hour|/day]（單位可以只打前面），算成核心的 avg（XT_LIMIT_SCALE 為單位） */
function parseRate(X, s) {
  const k = s.indexOf('/');
  let mult = 1;
  if (k >= 0) {
    const u = s.slice(k + 1).toLowerCase();
    if (!u) return null;
    const hit = [['second', 1], ['minute', 60], ['hour', 3600], ['day', 86400]].find(([n]) => n.startsWith(u));
    if (!hit) return null;
    mult = hit[1];
  }
  const r = parseInt(s, 10) || 0; // atoi
  if (!r) return null;
  const avg = Math.floor((LIMIT_SCALE * mult) / r);
  if (avg === 0) X.err(`Rate too fast "${s}"`);
  return avg;
}
/** print_rate（nft 的 limit 存的也是這樣換算之後的「每單位幾個」）：60/min 會變成 1/sec */
export function rateOf(avg) {
  let i = 1;
  for (; i < RATES.length; i++) { const mult = RATES[i][1] * LIMIT_SCALE; if (avg > mult || Math.floor(mult / avg) < mult % avg) break; }
  const [name, sec] = RATES[i - 1];
  return { n: Math.floor((sec * LIMIT_SCALE) / avg), unit: name, per: { day: 'day', hour: 'hour', min: 'minute', sec: 'second' }[name] };
}
const limit = {
  name: 'limit',
  opts: [{ name: 'limit', id: 0, has: 1 }, { name: 'limit-burst', id: 1, has: 1, max: 10000 }],
  init: () => ({ n: 'limit', avg: 3, per: 'hour', burst: 5 }),
  parse(m, e, arg, inv, X) {
    if (e.id === 0) {
      const avg = parseRate(X, String(arg));
      if (avg == null) X.err(`bad rate "${arg}"'`);
      const r = rateOf(avg); m.avg = r.n; m.per = r.per;
    } else m.burst = uintOpt(X, e, arg, 4294967295);
    if (inv) X.err('limit does not support invert');
  },
  print: (m) => ` limit: avg ${m.avg}/${{ second: 'sec', minute: 'min', hour: 'hour', day: 'day' }[m.per]} burst ${m.burst}`,
  help: ['limit match options:', '--limit avg\t\t\tmax average match rate: default 3/hour', '                                [Packets per second unless followed by ', '                                /sec /minute /hour /day postfixes]', '--limit-burst number\t\tnumber to match in a burst, default 5'],
  noInv: true, // limit 的選項表沒有 XTOPT_INVERT，可是它自己的訊息先出來（limit_parse 先叫 xtables_option_parse：那邊先擋）
};

// ───────────── addrtype、iprange、mac、pkttype、length、ttl、hl、mark ─────────────
const RTN = ['UNSPEC', 'UNICAST', 'LOCAL', 'BROADCAST', 'ANYCAST', 'MULTICAST', 'BLACKHOLE', 'UNREACHABLE', 'PROHIBIT', 'THROW', 'NAT', 'XRESOLVE'];
function rtnTypes(X, arg) {
  const set = new Set(), one = (s) => RTN.find((n) => s.length <= n.length && n.slice(0, s.length).toLowerCase() === s.toLowerCase());
  let s = String(arg);
  for (;;) {
    const k = s.indexOf(',');
    if (k < 0) break;
    const n = k > 0 && one(s.slice(0, k));
    if (!n) X.err(`addrtype: bad type \`${s}'`);
    set.add(n); s = s.slice(k + 1);
  }
  const n = s && one(s);
  if (!n) X.err(`addrtype: bad type "${s}"`);
  set.add(n);
  return RTN.filter((x) => set.has(x));
}
const addrtype = {
  name: 'addrtype',
  opts: [{ name: 'src-type', id: 0, has: 1, inv: true }, { name: 'dst-type', id: 1, has: 1, inv: true }, { name: 'limit-iface-in', id: 2, has: 0, excl: [3] }, { name: 'limit-iface-out', id: 3, has: 0, excl: [2] }],
  init: () => ({ n: 'addrtype' }),
  parse(m, e, arg, inv, X) {
    if (e.id === 0) { m.src = rtnTypes(X, arg); if (inv) m.srcn = true; }
    else if (e.id === 1) { m.dst = rtnTypes(X, arg); if (inv) m.dstn = true; }
    else if (e.id === 2) m.lin = true;
    else m.lout = true;
  },
  check(m, f, X) { if (!f.has(0) && !f.has(1)) X.err('addrtype: you must specify --src-type or --dst-type'); },
  print: (m) => ' ADDRTYPE match' + (m.src ? ` src-type ${m.srcn ? '!' : ''}${m.src.join(',')}` : '') + (m.dst ? ` dst-type ${m.dstn ? '!' : ''}${m.dst.join(',')}` : '') + (m.lin ? ' limit-in' : '') + (m.lout ? ' limit-out' : ''),
  help: ['Address type match options:', ' [!] --src-type type[,...]      Match source address type', ' [!] --dst-type type[,...]      Match destination address type', '     --limit-iface-in           Match only on the packet\'s incoming device', '     --limit-iface-out          Match only on the packet\'s outgoing device', '', 'Valid types:           ', ...RTN.map((n) => `                                ${n}`)],
};
/** xtables_numeric_to_ipaddr：a、a.b、a.b.c 會補 0（網段的寫法），每一段是 strtoui(…, 0) */
export function numIp4(s, isMask = false) {
  const parts = String(s).slice(0, 19).split('.');
  if (parts.length > 4 || (isMask && parts.length !== 4)) return null;
  const b = [0, 0, 0, 0];
  for (let i = 0; i < parts.length; i++) { const v = strtoui(parts[i], 0, 255); if (v == null) return null; b[i] = v; }
  return ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
}
const iprange = {
  name: 'iprange',
  opts: [{ name: 'src-range', id: 0, has: 1, inv: true }, { name: 'dst-range', id: 1, has: 1, inv: true }],
  init: () => ({ n: 'iprange' }),
  parse(m, e, arg, inv, X) {
    const k = arg.indexOf('-'), a = k < 0 ? arg : arg.slice(0, k), b = k < 0 ? arg : arg.slice(k + 1), v6 = X.fam === 'ip6';
    const conv = (s) => {
      const n = v6 ? parseIp6(s) : numIp4(s);
      if (n == null) X.err(`iprange: Bad value for "--${e.name}" option: "${s}"`);
      return v6 ? fmtIp6(n) : fmtIp(n);
    };
    const r = { a: conv(a), b: conv(b), v6 };
    if (k >= 0 && (v6 ? parseIp6(r.a) > parseIp6(r.b) : parseIp(r.a) > parseIp(r.b))) X.warn(`xt_iprange: range ${a}-${b} is reversed and will never match`);
    if (e.id === 0) { m.src = r; if (inv) m.srcn = true; } else { m.dst = r; if (inv) m.dstn = true; }
  },
  check(m, f, X) { if (!f.size) X.err("iprange match: You must specify `--src-range' or `--dst-range'"); },
  print: (m) => (m.src ? ` source IP range${m.srcn ? ' !' : ''} ${m.src.a}-${m.src.b}` : '') + (m.dst ? ` destination IP range${m.dstn ? ' !' : ''} ${m.dst.a}-${m.dst.b}` : ''),
  help: ['iprange match options:', '[!] --src-range ip[-ip]    Match source IP in the specified range', '[!] --dst-range ip[-ip]    Match destination IP in the specified range'],
};
const mac = {
  name: 'mac', hooks: ['PREROUTING', 'INPUT', 'FORWARD'],
  opts: [{ name: 'mac-source', id: 0, has: 1, inv: true, mand: true }],
  init: () => ({ n: 'mac', mac: '00:00:00:00:00:00' }),
  parse(m, e, arg, inv, X) {
    const p = String(arg).split(':');
    if (p.length !== 6 || p.some((x) => !/^[0-9a-fA-F]{1,2}$/.test(x))) X.err('Invalid MAC address specified.');
    m.mac = p.map((x) => x.toLowerCase().padStart(2, '0')).join(':');
    if (inv) m.not = true;
  },
  print: (m) => ` MAC ${m.not ? '! ' : ''}${m.mac}`,
  help: ['mac match options:', '[!] --mac-source XX:XX:XX:XX:XX:XX', '\t\t\t\tMatch source MAC address'],
};
const PKTTYPES = [['unicast', 0], ['broadcast', 1], ['multicast', 2], ['otherhost', 3], ['outgoing', 4], ['bcast', 1], ['mcast', 2], ['host', 0]];
const pkttype = {
  name: 'pkttype',
  opts: [{ name: 'pkt-type', id: 0, has: 1, inv: true, mand: true }],
  init: () => ({ n: 'pkttype', t: 'unicast' }),
  parse(m, e, arg, inv, X) {
    const hit = PKTTYPES.find(([n]) => n === String(arg).toLowerCase());
    if (!hit) X.err(`Bad packet type '${arg}'`);
    m.t = PKTTYPES.find(([, v]) => v === hit[1])[0];
    if (inv) m.not = true;
  },
  print: (m) => ` PKTTYPE ${m.not ? '!' : ''}= ${m.t}`,
  help: ['pkttype match options:', '[!] --pkt-type packettype    match packet type', '', 'Valid packet types:', '\tunicast       \t\tto us', '\tbroadcast     \t\tto all', '\tmulticast     \t\tto group', '\totherhost     \t\tto someone else', '\toutgoing      \t\toutgoing of any type', ''],
};
const length = {
  name: 'length',
  opts: [{ name: 'length', id: 0, has: 1, inv: true, mand: true }],
  init: () => ({ n: 'length', r: [0, 65535] }),
  parse(m, e, arg, inv, X) { m.r = uintRc(X, e, arg, 65535); if (inv) m.not = true; },
  print: (m) => ` length ${m.not ? '!' : ''}${m.r[0] === m.r[1] ? m.r[0] : `${m.r[0]}:${m.r[1]}`}`,
  help: ['length match options:', '[!] --length length[:length]    Match packet length against value or range', '                                of values (inclusive)'],
};
const TTL_OPS = { 'ttl-lt': 'lt', 'ttl-gt': 'gt', 'ttl-eq': 'eq', ttl: 'eq', 'hl-lt': 'lt', 'hl-gt': 'gt', 'hl-eq': 'eq', hl: 'eq' };
const ttl = {
  name: 'ttl', fam: 'ip',
  opts: [{ name: 'ttl-lt', id: 0, has: 1, excl: [0, 1, 2] }, { name: 'ttl-gt', id: 1, has: 1, excl: [0, 1, 2] }, { name: 'ttl-eq', id: 2, has: 1, inv: true, excl: [0, 1, 2] }, { name: 'ttl', id: 2, has: 1, excl: [0, 1, 2] }],
  init: () => ({ n: 'ttl', op: 'eq', v: 0 }),
  parse(m, e, arg, inv, X) { m.v = uintOpt(X, e, arg, 255); m.op = TTL_OPS[e.name] === 'eq' && inv ? 'ne' : TTL_OPS[e.name]; },
  check(m, f, X) { if (!f.size) X.err("TTL match: You must specify one of `--ttl-eq', `--ttl-lt', `--ttl-gt"); },
  print: (m) => ` TTL match TTL ${{ eq: '==', ne: '!=', lt: '<', gt: '>' }[m.op]} ${m.v}`,
  help: ['ttl match options:', '[!] --ttl-eq value\tMatch time to live value', '  --ttl-lt value\tMatch TTL < value', '  --ttl-gt value\tMatch TTL > value'],
};
const hl = {
  name: 'hl', fam: 'ip6',
  opts: [{ name: 'hl-lt', id: 0, has: 1, excl: [0, 1, 2] }, { name: 'hl-gt', id: 1, has: 1, excl: [0, 1, 2] }, { name: 'hl-eq', id: 2, has: 1, inv: true, excl: [0, 1, 2] }, { name: 'hl', id: 2, has: 1, excl: [0, 1, 2] }],
  init: () => ({ n: 'hl', op: 'eq', v: 0 }),
  parse(m, e, arg, inv, X) { m.v = uintOpt(X, e, arg, 255); m.op = TTL_OPS[e.name] === 'eq' && inv ? 'ne' : TTL_OPS[e.name]; },
  check(m, f, X) { if (!f.size) X.err("HL match: You must specify one of `--hl-eq', `--hl-lt', `--hl-gt'"); },
  print: (m) => ` HL match HL ${{ eq: '==', ne: '!=', lt: '<', gt: '>' }[m.op]} ${m.v}`,
  help: ['hl match options:', '[!] --hl-eq value\tMatch hop limit value', '  --hl-lt value\tMatch HL < value', '  --hl-gt value\tMatch HL > value'],
};
/** xtables_parse_val_mask：值[/遮罩]（strtoui，0x 也可以） */
function valMask(X, e, arg) {
  const a = strtoui(arg, 0, 4294967295, true);
  const bad = () => X.err(`${X.ext}: bad integer value for option "--${e.name}", or out of range.\n`);
  if (!a) bad();
  if (a.rest === '') return { v: a.v, mask: 0xffffffff };
  if (a.rest[0] !== '/') X.err(`${X.ext}: trailing garbage after value for option "--${e.name}".\n`);
  const b = strtoui(a.rest.slice(1), 0, 4294967295, true);
  if (!b) bad();
  if (b.rest !== '') X.err(`${X.ext}: trailing garbage after value for option "--${e.name}".\n`);
  return { v: a.v, mask: b.v };
}
const mark = {
  name: 'mark',
  opts: [{ name: 'mark', id: 0, has: 1, inv: true, mand: true }],
  init: () => ({ n: 'mark', v: 0, mask: 0xffffffff }),
  parse(m, e, arg, inv, X) { const r = valMask(X, e, arg); m.v = r.v; m.mask = r.mask; if (inv) m.not = true; },
  print: (m) => ` mark match${m.not ? ' !' : ''} 0x${m.v.toString(16)}${m.mask !== 0xffffffff ? `/0x${m.mask.toString(16)}` : ''}`,
  help: ['mark match options:', '[!] --mark value[/mask]    Match nfmark value with optional mask'],
};

// ───────────── recent（libxt_recent.c，revision 1） ─────────────
const recent = {
  name: 'recent',
  opts: [{ name: 'set', id: 0, has: 0, inv: true, excl: [0, 1, 2, 3] }, { name: 'rcheck', id: 1, has: 0, inv: true, excl: [0, 1, 2, 3] }, { name: 'update', id: 2, has: 0, inv: true, excl: [0, 1, 2, 3] }, { name: 'remove', id: 3, has: 0, inv: true, excl: [0, 1, 2, 3] },
    { name: 'seconds', id: 4, has: 1, min: 1 }, { name: 'reap', id: 5, has: 0, also: [4] }, { name: 'hitcount', id: 6, has: 1 }, { name: 'rttl', id: 7, has: 0, excl: [0, 3] },
    { name: 'name', id: 8, has: 1 }, { name: 'rsource', id: 9, has: 0 }, { name: 'rdest', id: 10, has: 0 }, { name: 'mask', id: 11, has: 1 }],
  init: () => ({ n: 'recent', op: null, name: 'DEFAULT', maskText: null }),
  parse(m, e, arg, inv, X) {
    if (e.id <= 3) { m.op = ['set', 'check', 'update', 'remove'][e.id]; if (inv) m.not = true; return; }
    if (e.id === 4) m.seconds = uintOpt(X, e, arg, 4294967295);
    else if (e.id === 5) m.reap = true;
    else if (e.id === 6) m.hitcount = uintOpt(X, e, arg, 4294967295);
    else if (e.id === 7) m.rttl = true;
    else if (e.id === 8) m.name = String(arg).slice(0, 199);
    else if (e.id === 9) m.rdest = false;
    else if (e.id === 10) m.rdest = true;
    else if (e.id === 11) {
      const v = X.fam === 'ip6' ? parseIp6(arg) : numIp4(arg);
      if (v == null) X.err(`host/network \`${arg}' not found`);
      if (X.fam === 'ip6') m.maskText = fmtIp6(v);
      else { m.mask = v; m.maskText = fmtIp(v); }
    }
  },
  check(m, f, X) { if (![0, 1, 2, 3].some((i) => f.has(i))) X.err("recent: you must specify one of `--set', `--rcheck' `--update' or `--remove'"); },
  print: (m, num, X) => `${m.not ? ' !' : ''} recent:${{ set: ' SET', check: ' CHECK', update: ' UPDATE', remove: ' REMOVE' }[m.op] || ''}${m.seconds ? ` seconds: ${m.seconds}` : ''}${m.reap ? ' reap' : ''}${m.hitcount ? ` hit_count: ${m.hitcount}` : ''}${m.rttl ? ' TTL-Match' : ''} name: ${m.name} side: ${m.rdest ? 'dest' : 'source'} mask: ${m.maskText || (X.fam === 'ip6' ? 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff' : '255.255.255.255')}`,
  help: ['recent match options:', '[!] --set                       Add source address to list, always matches.', '[!] --rcheck                    Match if source address in list.', '[!] --update                    Match if source address in list, also update last-seen time.', '[!] --remove                    Match if source address in list, also removes that address from list.', '    --seconds seconds           For check and update commands above.', '                                Specifies that the match will only occur if source address last seen within', "                                the last 'seconds' seconds.", "    --reap                      Purge entries older then 'seconds'.", '                                Can only be used in conjunction with the seconds option.', '    --hitcount hits             For check and update commands above.', '                                Specifies that the match will only occur if source address seen hits times.', '                                May be used in conjunction with the seconds option.', '    --rttl                      For check and update commands above.', '                                Specifies that the match will only occur if the source address and the TTL', '                                match between this packet and the one which was set.', '                                Useful if you have problems with people spoofing their source address in order', '                                to DoS you via this module.', '    --name name                 Name of the recent list to be used.  DEFAULT used if none given.', '    --rsource                   Match/Save the source address of each packet in the recent list table (default).', '    --rdest                     Match/Save the destination address of each packet in the recent list table.', '    --mask netmask              Netmask that will be applied to this recent list.', 'xt_recent by: Stephen Frost <sfrost@snowman.net>.'],
};

// ───────────── 目標：REJECT、LOG、NAT ─────────────
const REJ4 = [['icmp-net-unreachable', 'net-unreach', 'ICMP network unreachable'], ['icmp-host-unreachable', 'host-unreach', 'ICMP host unreachable'], ['icmp-proto-unreachable', 'proto-unreach', 'ICMP protocol unreachable'], ['icmp-port-unreachable', 'port-unreach', 'ICMP port unreachable (default)'], ['icmp-net-prohibited', 'net-prohib', 'ICMP network prohibited'], ['icmp-host-prohibited', 'host-prohib', 'ICMP host prohibited'], ['tcp-reset', 'tcp-rst', 'TCP RST packet'], ['icmp-admin-prohibited', 'admin-prohib', 'ICMP administratively prohibited (*)']];
const REJ6 = [['icmp6-no-route', 'no-route', 'ICMPv6 no route'], ['icmp6-adm-prohibited', 'adm-prohibited', 'ICMPv6 administratively prohibited'], ['icmp6-addr-unreachable', 'addr-unreach', 'ICMPv6 address unreachable'], ['icmp6-port-unreachable', 'port-unreach', 'ICMPv6 port unreachable'], ['tcp-reset', 'tcp-reset', 'TCP RST packet'], ['icmp6-policy-fail', 'policy-fail', 'ICMPv6 policy fail'], ['icmp6-reject-route', 'reject-route', 'ICMPv6 reject route']];
const rejHelp = (T, v6) => ['REJECT target options:', '--reject-with type              drop input packet and send back', '                                a reply packet according to type:', 'Valid reject types:', ...T.flatMap(([n, a, d]) => [`    ${n.padEnd(25)}\t${d}`, `    ${a.padEnd(25)}\talias`]), '', ...(v6 ? [] : ['(*) See man page or read the INCOMPATIBILITES file for compatibility issues.'])];
const REJECT = {
  name: 'REJECT', target: true, hooks: ['INPUT', 'FORWARD', 'OUTPUT'], table: 'filter',
  opts: [{ name: 'reject-with', id: 0, has: 1 }],
  init: (fam) => ({ with: fam === 'ip6' ? 'icmp6-port-unreachable' : 'icmp-port-unreachable' }),
  parse(x, e, arg, inv, X) {
    const T = X.fam === 'ip6' ? REJ6 : REJ4, a = String(arg).toLowerCase();
    const hit = T.find(([n, al]) => n.startsWith(a) || al.startsWith(a));
    if (hit) { x.with = hit[0]; return; }
    if (X.fam !== 'ip6' && ('echo-reply'.startsWith(a) || 'echoreply'.startsWith(a))) X.warn('--reject-with echo-reply no longer supported');
    X.err(`unknown reject type "${arg}"`);
  },
  print: (x) => ` reject-with ${x.with}`,
  helpFor: (fam) => rejHelp(fam === 'ip6' ? REJ6 : REJ4, fam === 'ip6'),
};
const LOG_LEVEL = { alert: 1, crit: 2, debug: 7, emerg: 0, error: 3, info: 6, notice: 5, panic: 0, warning: 4 };
/** glibc 的 prioritynames：同一個值取第一個名字（4 是 warn、3 是 err） */
const PRIO_NAME = ['emerg', 'alert', 'crit', 'err', 'warn', 'notice', 'info', 'debug'];
const LOG = {
  name: 'LOG', target: true,
  opts: ['log-level', 'log-prefix', 'log-tcp-sequence', 'log-tcp-options', 'log-ip-options', 'log-uid', 'log-macdecode'].map((name, id) => ({ name, id, has: id < 2 ? 1 : 0 })),
  init: () => ({ level: 4, flags: 0 }),
  parse(x, e, arg, inv, X) {
    if (e.id === 0) {
      const n = strtoui(arg, 0, 7);
      if (n != null) x.level = n;
      else if (LOG_LEVEL[arg] != null) x.level = LOG_LEVEL[arg];
      else X.err(`log level "${arg}" unknown\n`);
    } else if (e.id === 1) {
      if (!arg.length) X.err('Argument must have a minimum length of 1 characters\n');
      if (arg.includes('\n')) X.err('Newlines not allowed in --log-prefix');
      x.prefix = arg.slice(0, 29); // char prefix[30]
    } else x.flags |= [1, 2, 4, 8, 32][e.id - 2];
  },
  print(x, num) {
    let s = ' LOG';
    if (num) s += ` flags ${x.flags} level ${x.level}`;
    else {
      s += PRIO_NAME[x.level] ? ` level ${PRIO_NAME[x.level]}` : ` UNKNOWN level ${x.level}`;
      for (const [b, n] of [[1, 'tcp-sequence'], [2, 'tcp-options'], [4, 'ip-options'], [8, 'uid'], [32, 'macdecode']]) if (x.flags & b) s += ' ' + n;
    }
    return s + (x.prefix ? ` prefix "${x.prefix}"` : '');
  },
  help: ['LOG target options:', ' --log-level level\t\tLevel of logging (numeric or see syslog.conf)', ' --log-prefix prefix\t\tPrefix log messages with this prefix.', ' --log-tcp-sequence\t\tLog TCP sequence numbers.', ' --log-tcp-options\t\tLog TCP options.', ' --log-ip-options\t\tLog IP options.', ' --log-uid\t\t\tLog UID owning the local socket.', ' --log-macdecode\t\tDecode MAC addresses and protocol.'],
};
/** libxt_NAT.c 的 parse_ports：a、a-b、a-b/base（埠號可以用服務名稱，範圍不行） */
function natPorts(X, arg, portok) {
  if (!portok) X.err('Need TCP, UDP, SCTP or DCCP with port specification');
  let a = strtoui(arg, 0, 65535, true), rest;
  if (!a) {
    const p = servPort(arg);
    if (p == null) X.err(`Port \`${arg}' not valid`);
    return `${p}`;
  }
  rest = a.rest;
  if (rest === '') return `${a.v}`;
  if (rest[0] === ':') X.err('Invalid port:port syntax - use dash');
  if (rest[0] !== '-') X.err(`Garbage after port value: \`${rest}'`);
  const b = strtoui(rest.slice(1), 0, 65535, true);
  if (!b) X.err(`Port \`${rest.slice(1)}' not valid`);
  if (b.v < a.v) X.err(`Port range \`${rest.slice(1)}' funky`);
  if (b.rest === '') return a.v === b.v ? `${a.v}` : `${a.v}-${b.v}`;
  if (b.rest[0] !== '/') X.err(`Garbage after port range: \`${b.rest}'`);
  const c = strtoui(b.rest.slice(1), 1, 65535);
  if (c == null && servPort(b.rest.slice(1)) == null) X.err(`Port \`${b.rest.slice(1)}' not valid`);
  return `${a.v}${a.v === b.v ? '' : `-${b.v}`}/${c ?? servPort(b.rest.slice(1))}`;
}
/** parse_to：[ip[-ip]][:port[-port]]（IPv6 的位址放在 [] 裡面；沒有 [] 又有兩個以上的冒號就當成 IPv6 位址） → 印出來的樣子（sprint_range） */
function natTo(X, orig, portok) {
  const v6 = X.fam === 'ip6', arg = String(orig);
  let start, colon, ports = null;
  const lb = arg.indexOf('[');
  if (lb < 0) {
    start = arg; colon = arg.indexOf(':');
    if (colon >= 0 && arg.indexOf(':', colon + 1) >= 0) colon = -1;
  } else {
    const end = arg.indexOf(']', lb + 1);
    if (end < 0 || !v6) X.err('Invalid address format');
    start = arg.slice(lb + 1, end);
    colon = arg.indexOf(':', end + 1);
  }
  if (colon >= 0) {
    ports = natPorts(X, arg.slice(colon + 1), portok);
    if (colon === 0 || colon === 2) return { to: `:${ports}`, ports };
    if (lb < 0) start = arg.slice(0, colon);
  }
  const dash = start.indexOf('-');
  const lo = dash >= 0 ? start.slice(0, dash) : start, hi = dash >= 0 ? start.slice(dash + 1) : null;
  const conv = (str) => { const n = v6 ? parseIp6(str) : parseIp(str); if (n == null) X.err(`Bad IP address "${str}"`); return v6 ? fmtIp6(n) : fmtIp(n); };
  const a = conv(lo), b = hi != null ? conv(hi) : a;
  let ip = a === b ? a : `${a}-${b}`;
  if (v6 && ports) ip = `[${ip}]`;
  return { to: ports ? `${ip}:${ports}` : ip, ports };
}
const NAT_PORTOK = new Set([6, 17, 132, 33, 1]);
function natTarget(name, opt, hooks, extra, help) {
  return {
    name, target: true, table: 'nat', hooks,
    opts: [{ name: opt, id: 0, has: 1, mand: opt !== 'to-ports' }, ...extra.map((n, i) => ({ name: n, id: i + 1, has: 0 }))],
    init: () => ({}),
    parse(x, e, arg, inv, X) {
      if (e.id === 0) {
        const ok = NAT_PORTOK.has(X.pnum);
        if (opt === 'to-ports') x.port = natPorts(X, arg, ok);
        else x.to = natTo(X, arg, ok).to;
      } else x[{ random: 'random', persistent: 'persistent', 'random-fully': 'fully' }[e.name]] = true;
    },
    print(x) {
      let s = '';
      if (opt === 'to-ports') { if (x.port != null) s += name === 'MASQUERADE' ? ` masq ports: ${x.port}` : ` redir ports ${x.port}`; }
      else if (x.to != null) s += ` to:${x.to}`;
      return s + (x.random ? ' random' : '') + (x.fully ? ' random-fully' : '') + (x.persistent ? ' persistent' : '');
    },
    help,
  };
}
const DNAT = natTarget('DNAT', 'to-destination', ['PREROUTING', 'OUTPUT'], ['random', 'persistent'], ['DNAT target options:', ' --to-destination [<ipaddr>[-<ipaddr>]][:port[-port[/port]]]', '\t\t\t\tAddress to map destination to.', '[--random] [--persistent]']);
const SNAT = natTarget('SNAT', 'to-source', ['POSTROUTING', 'INPUT'], ['random', 'random-fully', 'persistent'], ['SNAT target options:', ' --to-source [<ipaddr>[-<ipaddr>]][:port[-port]]', '\t\t\t\tAddress to map source to.', '[--random] [--random-fully] [--persistent]']);
const MASQUERADE = natTarget('MASQUERADE', 'to-ports', ['POSTROUTING'], ['random', 'random-fully'], ['MASQUERADE target options:', ' --to-ports <port>[-<port>]', '\t\t\t\tPort (range) to map to.', ' --random', '\t\t\t\tRandomize source port.', ' --random-fully', '\t\t\t\tFully randomize source port.']);
const REDIRECT = natTarget('REDIRECT', 'to-ports', ['PREROUTING', 'OUTPUT'], ['random'], ['REDIRECT target options:', ' --to-ports <port>[-<port>]', '\t\t\t\tPort (range) to map to.', ' [--random]']);

// ───────────── rt（libip6t_rt.c：IPv6 的 Routing Header；ufw 的 before6.rules 用它丟掉 RH0） ─────────────
const rt = {
  name: 'rt', fam: 'ip6',
  opts: [{ name: 'rt-type', id: 0, has: 1, inv: true }, { name: 'rt-segsleft', id: 1, has: 1, inv: true }, { name: 'rt-len', id: 2, has: 1, inv: true },
    { name: 'rt-0-res', id: 3, has: 0 }, { name: 'rt-0-addrs', id: 4, has: 1 }, { name: 'rt-0-not-strict', id: 5, has: 0 }],
  init: () => ({ n: 'rt' }),
  parse(m, e, arg, inv, X) {
    if (e.id !== 0) X.unsup(`-m rt --${e.name}`);
    m.type = uintOpt(X, e, arg, 4294967295);
    if (inv) m.not = true;
  },
  print: (m) => ` rt${m.type != null ? ` type:${m.not ? '!' : ''}${m.type}` : ''}`,
  help: ['rt match options:', '[!] --rt-type type             match the type', '[!] --rt-segsleft num[:num]    match the Segments Left field (range)', '[!] --rt-len length            total length of this header', ' --rt-0-res                    check the reserved field too (type 0)', ' --rt-0-addrs ADDR[,ADDR...]   Type=0 addresses (list, max: 16)', ' --rt-0-not-strict             List of Type=0 addresses not a strict list'],
};

/** 這個模擬做了的擴充模組 */
export const XT = { tcp, udp, icmp, icmp6, conntrack, state, multiport, comment, limit, addrtype, iprange, mac, pkttype, length, ttl, hl, mark, recent, rt, REJECT, LOG, DNAT, SNAT, MASQUERADE, REDIRECT };
/**
 * Ubuntu 的 iptables 1.8.10 有、但這個模擬沒有做的擴充模組：[名稱, 家族]（libxt_ 兩種都有、libipt_ 只有 IPv4、libip6t_ 只有 IPv6）。
 * ULOG 與 CLUSTERIP 不在：Linux 6.8 沒有它們的核心模組，xtables_fully_register_pending_target 不會登記（-j ULOG 會被當成跳到叫 ULOG 的鏈）
 */
const OTHER_M = { ah: '', bpf: '', cgroup: '', cluster: '', connbytes: '', connlabel: '', connlimit: '', connmark: '', cpu: '', dccp: '', devgroup: '', dscp: '', ecn: '', esp: '', hashlimit: '', helper: '', ipcomp: '', ipvs: '', nfacct: '', osf: '', owner: '', physdev: '', policy: '', quota: '', rateest: '', realm: 'ip', rpfilter: '', sctp: '', set: '', socket: '', statistic: '', string: '', tcpmss: '', time: '', tos: '', u32: '', dst: 'ip6', eui64: 'ip6', frag: 'ip6', hbh: 'ip6', ipv6header: 'ip6', mh: 'ip6', srh: 'ip6' };
const OTHER_T = { AUDIT: '', CHECKSUM: '', CLASSIFY: '', CONNMARK: '', CONNSECMARK: '', CT: '', DNPT: 'ip6', DSCP: '', ECN: 'ip', HL: 'ip6', HMARK: '', IDLETIMER: '', LED: '', MARK: '', NETMAP: '', NFLOG: '', NFQUEUE: '', NOTRACK: '', RATEEST: '', SECMARK: '', SET: '', SNPT: 'ip6', SYNPROXY: '', TCPMSS: '', TCPOPTSTRIP: '', TEE: '', TOS: '', TPROXY: '', TRACE: '', TTL: 'ip' };
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
/** 這個家族有、這個模擬沒有做的比對 / 目標 */
export const otherMatch = (name, fam) => has(OTHER_M, name) && (!OTHER_M[name] || OTHER_M[name] === fam);
export const otherTarget = (name, fam) => has(OTHER_T, name) && (!OTHER_T[name] || OTHER_T[name] === fam);
/** ACCEPT、DROP、QUEUE、RETURN 是 standard 目標（沒有選項） */
export const STD_TARGETS = new Set(['ACCEPT', 'DROP', 'QUEUE', 'RETURN']);
export const STD_HELP = ['standard match options:', '(If target is DROP, ACCEPT, RETURN or nothing)'];
/** 找比對模組：-m 的名字（icmpv6、ipv6-icmp 是 icmp6）；fam 不合的找不到 */
export function findMatch(name, fam) {
  const n = name === 'icmpv6' || name === 'ipv6-icmp' ? 'icmp6' : name;
  const e = Object.prototype.hasOwnProperty.call(XT, n) ? XT[n] : null;
  if (!e || e.target || (e.fam && e.fam !== fam)) return null;
  return e;
}
export function findTarget(name, fam) {
  const e = Object.prototype.hasOwnProperty.call(XT, name) ? XT[name] : null;
  if (!e || !e.target || (e.fam && e.fam !== fam)) return null;
  return e;
}
export const helpOf = (e, fam) => (e.helpFor ? e.helpFor(fam) : e.help);
