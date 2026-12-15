// iptables-nft 1.8.10 加的規則在核心裡的樣子（nft list 看到的）：
//   iptables/nft-ipv4.c、nft-ipv6.c 的 nft_ipv4_add / nft_ipv6_add：-s -d（payload + 前綴）、-i -o（meta iifname，eth+ 是前綴）、-p（ip protocol / meta l4proto）、-f
//   iptables/nft.c 的 add_match：只有 limit、tcp、udp、mark（還有 among）自己寫成 nft 的運算式，其他的比對都是 xt match（nft_compat）；
//   add_counters（一定有 counter）、add_action（accept / drop / return / jump / goto；REJECT、LOG、NAT 這些是 xt target）
// nft 印 xt 的時候用 libxtables 的 xlate（src/xt.c 的 xt_stmt_xlate，numeric = 1）：每一個擴充模組照它的 *_xlate 寫出 nft 的語法；
//   xlate 失敗（或這個模組沒有 xlate）就印 xt match "名字" / xt target "名字"；comment 的 xlate 把字放在另一個緩衝區，印出來是空的
import { netOfStr, protoNum, limitNorm } from '../engine/netfilter.js';
import { fmtIp } from '../engine/ip.js';
import { fmtIp6 } from '../engine/ip6.js';

/** libxtables 的 xt_xlate_add：前面不是空白、這一段是英數字或括號開頭的話自動補一個空白；取出來的時候去掉後面的空白 */
class XL {
  constructor() { this.s = ''; }
  add(t) {
    if (this.s && !/\s$/.test(this.s) && /^[A-Za-z0-9(){}[\]]/.test(t)) this.s += ' ';
    this.s += t;
    return this;
  }
  get() { return this.s.replace(/\s+$/, ''); }
}

const ICMP_NAMES = { 0: 'echo-reply', 3: 'destination-unreachable', 4: 'source-quench', 5: 'redirect', 8: 'echo-request', 9: 'router-advertisement', 10: 'router-solicitation',
  11: 'time-exceeded', 12: 'parameter-problem', 13: 'timestamp-request', 14: 'timestamp-reply', 17: 'address-mask-request', 18: 'address-mask-reply' };
const ICMP6_NAMES = { 1: 'destination-unreachable', 2: 'packet-too-big', 3: 'time-exceeded', 4: 'parameter-problem', 128: 'echo-request', 129: 'echo-reply', 130: 'mld-listener-query',
  131: 'mld-listener-report', 132: 'mld-listener-done', 133: 'router-solicitation', 134: 'router-advertisement', 135: 'neighbour-solicitation', 136: 'neighbour-advertisement', 137: 'redirect' };
/** icmp6_type_xlate：鄰居探索的五種換成 nft 的名字 */
const ICMP6_ND = { 133: 'nd-router-solicit', 134: 'nd-router-advert', 135: 'nd-neighbor-solicit', 136: 'nd-neighbor-advert', 137: 'nd-redirect' };
const RTN = ['UNSPEC', 'UNICAST', 'LOCAL', 'BROADCAST', 'ANYCAST', 'MULTICAST', 'BLACKHOLE', 'UNREACHABLE', 'PROHIBIT'];
const MP_NAME = { 6: 'tcp', 17: 'udp', 136: 'udplite', 132: 'sctp', 33: 'dccp' };
const REJ_X4 = { 'icmp-net-unreachable': 'net-unreachable', 'icmp-host-unreachable': 'host-unreachable', 'icmp-proto-unreachable': 'prot-unreachable', 'icmp-net-prohibited': 'net-prohibited',
  'icmp-host-prohibited': 'host-prohibited', 'icmp-admin-prohibited': 'admin-prohibited' };
const REJ_X6 = { 'icmp6-no-route': 'no-route', 'icmp6-adm-prohibited': 'admin-prohibited', 'icmp6-addr-unreachable': 'addr-unreachable', 'icmp6-policy-fail': 'policy-fail', 'icmp6-reject-route': 'reject-route' };
const SYSLOG = ['emerg', 'alert', 'crit', 'err', 'warn', 'notice', 'info', 'debug'];
const CT_ORDER = ['INVALID', 'NEW', 'RELATED', 'ESTABLISHED', 'UNTRACKED'];

/** 每一個 xt 比對的 xlate（pr：xt 的 proto，nft 從前面的 ip protocol / meta l4proto 推出來的；v6：ip6 表） → 文字；null 是 xlate 失敗 */
const MT = {
  tcp(m) {
    const x = new XL(), rg = (n, r, inv) => { if (r && (r[0] !== 0 || r[1] !== 65535)) x.add(`tcp ${n} ${inv ? '!= ' : ''}${r[0] !== r[1] ? `${r[0]}-${r[1]}` : r[0]}`); };
    rg('sport', m.sp, m.spn); rg('dport', m.dp, m.dpn);
    if (m.opt) x.add(`tcp option ${m.opt} ${m.optn ? 'missing' : 'exists'}`);
    if ((m.fl && m.fl.mask) || (m.fl && m.fl.n)) x.add(`tcp flags ${m.fl.n ? '!= ' : ''}`).add(tcpfX(m.fl.cmp)).add(' / ').add(tcpfX(m.fl.mask));
    return x.get();
  },
  udp(m) {
    // udp_xlate 的 dport 看的是 XT_UDP_INV_SRCPT（原始碼就是這樣）
    const x = new XL(), rg = (n, r, inv) => { if (r && (r[0] !== 0 || r[1] !== 65535)) x.add(`udp ${n} ${inv ? '!= ' : ''}${r[0] !== r[1] ? `${r[0]}-${r[1]}` : r[0]}`); };
    rg('sport', m.sp, m.spn); rg('dport', m.dp, m.spn);
    return x.get();
  },
  icmp(m) {
    if (m.type === 255) return 'ip protocol icmp';
    if (m.code || !ICMP_NAMES[m.type]) return null; // type_xlate_print：只有「整個 type」才有名字
    return new XL().add(`icmp type${m.not ? ' !=' : ''} `).add(ICMP_NAMES[m.type]).get();
  },
  icmp6(m) {
    if (m.code) return null;
    const n = ICMP6_ND[m.type] || ICMP6_NAMES[m.type];
    if (!n) return null;
    return new XL().add(`icmpv6 type${m.not ? ' !=' : ''} `).add(n).get();
  },
  conntrack(m) {
    const x = new XL(), dir = m.dir === 'REPLY' ? 'reply' : 'original';
    let sp = '';
    if (m.dir) { x.add(`ct direction ${dir}`); sp = ' '; }
    if (m.ctp != null) { x.add(`${sp}ct ${dir} protocol ${m.ctpn ? '!= ' : ''}${m.ctp}`); sp = ' '; }
    if (m.st) {
      if (m.st.includes('SNAT') || m.st.includes('DNAT')) x.add(`${sp}ct status ${''}${m.st.includes('SNAT') ? 'snat' : 'dnat'}`);
      else { x.add(`${sp}ct state `); ctStates(x, m.st, m.stn); }
    }
    return x.get();
  },
  state(m) { const x = new XL().add('ct state '); ctStates(x, m.st, m.not); return x.get(); },
  multiport(m, pr) {
    const x = new XL(), name = MP_NAME[pr] || 'unknown';
    x.add(name);
    const flat = [];
    for (const p of m.ports) { if (p[0] === p[1]) flat.push([p[0]]); else flat.push([p[0], p[1]]); }
    const count = flat.reduce((a, p) => a + p.length, 0);
    if (m.dir === 'ports') {
      x.add(` sport . ${name} dport { `);
      const nums = flat.flat();
      nums.forEach((p, i) => { if (i) x.add(', '); x.add(`0-65535 . ${p}, ${p} . 0-65535`); });
      return x.add(' }').get();
    }
    x.add(m.dir === 'sports' ? ' sport ' : ' dport ');
    if (m.not) x.add('!= ');
    const br = count > 2 || (count > 1 && flat[0].length === 1);
    if (br) x.add('{ ');
    flat.forEach((p, i) => { x.add(`${i ? ', ' : ''}${p[0]}`); if (p.length > 1) x.add(`-${p[1]}`); });
    if (br) x.add('}');
    return x.get();
  },
  comment: () => '',
  addrtype(m) {
    const x = new XL().add('fib ');
    const list = m.src || m.dst;
    x.add(m.src ? 'saddr ' : 'daddr ');
    if (m.lin) x.add('. iif '); else if (m.lout) x.add('. oif ');
    x.add('type ');
    if (m.srcn || m.dstn) x.add('!= ');
    const names = RTN.filter((n) => list.includes(n)).map((n) => n.toLowerCase());
    const br = names.length > 1;
    if (br) x.add('{ ');
    names.forEach((n, i) => x.add(`${i ? ', ' : ''}${n}`));
    if (br) x.add(' }');
    return x.get();
  },
  iprange(m, pr, v6) {
    const x = new XL(), ip = v6 ? 'ip6' : 'ip';
    if (m.src) x.add(`${ip} saddr${m.srcn ? ' !=' : ''} ${m.src.a}`).add(`-${m.src.b}`);
    if (m.dst) x.add(`${ip} daddr${m.dstn ? ' !=' : ''} ${m.dst.a}`).add(`-${m.dst.b}`);
    return x.get();
  },
  mac: (m) => new XL().add(`ether saddr${m.not ? ' !=' : ''} `).add(String(m.mac).toLowerCase()).get(),
  pkttype(m) {
    const n = { unicast: 'unicast', host: 'unicast', broadcast: 'broadcast', multicast: 'multicast' }[m.t] || String({ otherhost: 3 }[m.t] ?? m.t);
    return new XL().add(`pkttype${m.not ? ' !=' : ''} `).add(n).get();
  },
  length: (m) => new XL().add(`meta length ${m.not ? '!= ' : ''}`).add(m.r[0] === m.r[1] ? `${m.r[0]}` : `${m.r[0]}-${m.r[1]}`).get(),
  ttl: (m) => `ip ttl ${{ eq: '', ne: '!= ', lt: 'lt ', gt: 'gt ' }[m.op]}${m.v}`,
  hl: (m) => `ip6 hoplimit ${{ eq: '', ne: '!= ', lt: 'lt ', gt: 'gt ' }[m.op]}${m.v}`,
  rt: (m) => (m.type != null ? `rt type${m.not ? ' !=' : ''} ${m.type}` : ''),
};
/** print_tcp_xlate：fin,syn,rst,psh,ack,urg 的順序，沒有是 0x0 */
function tcpfX(f) {
  const l = [['fin', 1], ['syn', 2], ['rst', 4], ['psh', 8], ['ack', 16], ['urg', 32]].filter(([, b]) => f & b).map(([n]) => n);
  return l.length ? l.join(',') : '0x0';
}
/** state_xlate_print：invalid、new、related、established、untracked 的順序 */
function ctStates(x, st, inv) {
  if (inv) x.add('! ');
  let sep = '';
  for (const n of CT_ORDER) if (st.includes(n)) { x.add(`${sep}${n.toLowerCase()}`); sep = ','; }
}
/** xt target 的 xlate */
function targetX(r, fam) {
  const x = r.x || {};
  switch (r.j) {
    case 'REJECT': {
      const w = x.with || (fam === 'ip6' ? 'icmp6-port-unreachable' : 'icmp-port-unreachable');
      if (w === 'icmp-port-unreachable' || w === 'icmp6-port-unreachable') return 'reject';
      if (w === 'tcp-reset') return 'reject with tcp reset';
      return fam === 'ip6' ? `reject with icmpv6 type ${REJ_X6[w]}` : `reject with icmp type ${REJ_X4[w]}`;
    }
    case 'LOG': {
      const t = new XL().add('log');
      if (x.prefix) t.add(` prefix "${x.prefix}"`);
      const lv = x.level ?? 4;
      if (lv !== 4) t.add(` level ${SYSLOG[lv]}`);
      const f = x.flags || 0;
      if ((f & 0x1f) === 0x1f) t.add(' flags all');
      else {
        if (f & 3) { t.add(' flags tcp'); let d = ' '; if (f & 1) { t.add(' sequence'); d = ','; } if (f & 2) t.add(`${d}options`); }
        if (f & 4) t.add(' flags ip options');
        if (f & 8) t.add(' flags skuid');
        if (f & 32) t.add(' flags ether');
      }
      return t.get();
    }
    case 'DNAT': case 'SNAT': case 'MASQUERADE': case 'REDIRECT': {
      const t = new XL().add({ DNAT: 'dnat', SNAT: 'snat', MASQUERADE: 'masquerade', REDIRECT: 'redirect' }[r.j]);
      const range = r.j === 'DNAT' || r.j === 'SNAT' ? x.to : x.port != null ? `:${x.port}` : null;
      if (range) t.add(` to ${range}`);
      let sep = ' ';
      if (x.random) { t.add(`${sep}random`); sep = ','; }
      if (x.fully) { t.add(`${sep}fully-random`); sep = ','; }
      if (x.persistent) t.add(`${sep}persistent`);
      return t.get();
    }
    default: return null;
  }
}
const STD = { ACCEPT: 'accept', DROP: 'drop', RETURN: 'return' };

/** 位址（add_addr）：/32 是整個比、前綴是比前幾個位元組、不連續的遮罩是 & 遮罩 */
function addrStmt(l, s, inv, v6) {
  const c = netOfStr(s);
  if (!c) return null;
  const op = inv ? '!=' : '==', full = v6 ? 128 : 32;
  const net = v6 ? fmtIp6(c.net) : fmtIp(c.net);
  if (c.bits === full) return { k: 'm', l, op, r: { t: 'v', v: net } };
  if (c.bits >= 0) return { k: 'm', l, op, r: { t: 'pfx', v: net, n: c.bits } };
  return { k: 'm', l, op, mask: v6 ? fmtIp6(c.mask) : fmtIp(c.mask), r: { t: 'v', v: net } };
}
/** 介面（add_iface）：eth+ 比前面幾個字（nft 印成 "eth*"）；只有 + 的時候 == 是什麼都不加、!= 變成 == "INVAL/D" */
function ifStmt(l, name, inv) {
  if (name.endsWith('+')) {
    if (name.length > 1) return { k: 'm', l, op: inv ? '!=' : '==', r: { t: 'v', v: name.slice(0, -1) + '*' } };
    return inv ? { k: 'm', l, op: '==', r: { t: 'v', v: 'INVAL/D' } } : null;
  }
  return { k: 'm', l, op: inv ? '!=' : '==', r: { t: 'v', v: name } };
}
/** tcp / udp 的埠（add_nft_tcpudp）：一樣的、0 到某個數（<=）、範圍；來源和目的都是一個埠而且反向一樣的話是一個 32 位元的比對（nft 拆成兩個印） */
function portStmts(proto, m) {
  const out = [], sp = m.sp || [0, 65535], dp = m.dp || [0, 65535];
  const one = (n, r, inv) => {
    const l = `${proto} ${n}`;
    if (r[0] === r[1]) out.push({ k: 'm', l, op: inv ? '!=' : '==', r: { t: 'v', v: r[0] } });
    else if (r[0] === 0 && r[1] < 0xffff) out.push({ k: 'm', l, op: inv ? '>' : '<=', r: { t: 'v', v: r[1] } });
    else out.push({ k: 'm', l, op: inv ? '!=' : '==', r: { t: 'rg', a: r[0], b: r[1] } });
  };
  if (sp[0] && sp[0] === sp[1] && dp[0] && dp[0] === dp[1] && !!m.spn === !!m.dpn) {
    const op = m.spn ? '!=' : '==';
    out.push({ k: 'm', l: `${proto} sport`, op, r: { t: 'v', v: sp[0] } }, { k: 'm', l: `${proto} dport`, op, r: { t: 'v', v: dp[0] } });
    return out;
  }
  if (sp[0] || sp[1] < 0xffff) one('sport', sp, m.spn);
  if (dp[0] || dp[1] < 0xffff) one('dport', dp, m.dpn);
  return out;
}
const tcpNative = (m) => !(m.opt != null || m.optn) && !!(m.sp || m.dp || (m.fl && (m.fl.mask || m.fl.n)));
const udpNative = (m) => !!(m.sp || m.dp);

/**
 * 一條 iptables 規則（engine/netfilter.js 的模型）在核心裡的 statement（和 nft 加的規則一樣的形式，給 engine/nftrule.js 的 ruleText 印）：
 * 比對是 { k: 'm' }、xt 的是 { k: 'xt', text, xt: 名字 }、counter 帶著 ipt（這條規則：計數器跟著它）
 */
export function iptRuleN(r, fam) {
  const v6 = fam === 'ip6', n = [];
  const push = (s) => { if (s) n.push(s); };
  if (r.s) push(addrStmt(v6 ? 'ip6 saddr' : 'ip saddr', r.s, r.sn, v6));
  if (r.d) push(addrStmt(v6 ? 'ip6 daddr' : 'ip daddr', r.d, r.dn, v6));
  if (r.i) push(ifStmt('meta iifname', r.i, r.in));
  if (r.o) push(ifStmt('meta oifname', r.o, r.on));
  const pnum = r.p == null ? 0 : protoNum(r.p);
  if (pnum > 0) push({ k: 'm', l: v6 ? 'meta l4proto' : 'ip protocol', op: r.pn ? '!=' : '==', r: { t: 'v', v: pnum } });
  if (r.f != null && !v6) push({ k: 'xt', text: `ip frag-off & 0x1fff ${r.f === false ? '==' : '!='} 0`, raw: true });
  // xt 的 proto：前面的 ip protocol / meta l4proto（== 的那一個）
  const xpr = pnum > 0 && !r.pn ? pnum : 0;
  for (const m of r.m || []) {
    if (m.n === 'limit') {
      const k = limitNorm(m.avg, m.per);
      push({ k: 'limit', rate: k.n, unit: { day: 86400, hour: 3600, min: 60, sec: 1 }[k.unit], burst: m.burst ?? 5 });
    } else if (m.n === 'mark') {
      push({ k: 'm', l: 'meta mark', op: m.not ? '!=' : '==', ...(m.mask !== 0xffffffff ? { mask: m.mask } : {}), r: { t: 'v', v: m.v } });
    } else if (m.n === 'tcp' && tcpNative(m)) {
      if (m.fl && m.fl.mask) push({ k: 'm', l: 'tcp flags', op: m.fl.n ? '!=' : '==', mask: m.fl.mask, r: { t: 'v', v: m.fl.cmp } });
      n.push(...portStmts('tcp', m));
    } else if (m.n === 'udp' && udpNative(m)) {
      n.push(...portStmts('udp', m));
    } else {
      const f = MT[m.n];
      const text = f ? f(m, xpr, v6) : null;
      push({ k: 'xt', xt: m.n === 'state' ? 'conntrack' : m.n, type: 'match', text: text == null ? `xt match "${m.n === 'state' ? 'conntrack' : m.n}"` : text });
    }
  }
  push({ k: 'counter', ipt: r });
  if (r.j) {
    if (STD[r.j]) push({ k: 'v', v: STD[r.j] });
    else if (['REJECT', 'LOG', 'DNAT', 'SNAT', 'MASQUERADE', 'REDIRECT'].includes(r.j)) {
      const t = targetX(r, fam);
      push({ k: 'xt', xt: r.j, type: 'target', text: t == null ? `xt target "${r.j}"` : t });
    } else push({ k: 'v', v: r.g ? 'goto' : 'jump', c: r.j });
  }
  return n;
}
/** 這條規則有沒有 xt 的東西（nft list 會警告這張表是 iptables-nft 管的） */
export const hasXt = (r, fam) => !r.n && iptRuleN(r, fam).some((s) => s.k === 'xt' && !s.raw);
