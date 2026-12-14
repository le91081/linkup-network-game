// tcpdump 的過濾式（pcap-filter，照 libpcap 1.10.4 的 grammar.y.in、scanner.l 與 gencode.c）。
// 封包是真正的位元組（engine/pcap.js 的 frameBytes）：parse 先找出各層從第幾個位元組開始，過濾式再照位元組判斷 ——
// host / port 這種寫法和 tcp[13] & 2 != 0 這種直接看位元組的寫法，看的是同一份資料。
// 錯誤訊息照 libpcap：文法錯誤是 can't parse filter expression: syntax error，其他的照 gencode.c 的 bpf_error

const u16 = (b, o) => ((b[o] << 8) | b[o + 1]) >>> 0;
const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const hex2 = (n) => n.toString(16).padStart(2, '0');
export const macAt = (b, o) => [0, 1, 2, 3, 4, 5].map((k) => hex2(b[o + k] ?? 0)).join(':');
export const ip4At = (b, o) => `${b[o]}.${b[o + 1]}.${b[o + 2]}.${b[o + 3]}`;

/** IPv6 位址的 16 個位元組 → RFC 5952 的寫法（最長的一串 0 縮成 ::，一樣長的取第一串） */
export function ip6At(b, o) {
  const w = []; for (let k = 0; k < 8; k++) w.push(u16(b, o + k * 2));
  let bs = -1, bl = 0;
  for (let k = 0; k < 8;) { if (w[k] !== 0) { k++; continue; } let e = k; while (e < 8 && w[e] === 0) e++; if (e - k > bl && e - k >= 2) { bs = k; bl = e - k; } k = e; }
  const h = (a) => a.map((x) => x.toString(16)).join(':');
  if (bs < 0) return h(w);
  // IPv4 對應的位址（::ffff:a.b.c.d）
  if (bs === 0 && bl === 5 && w[5] === 0xffff) return `::ffff:${ip4At(b, o + 12)}`;
  return `${h(w.slice(0, bs))}::${h(w.slice(bs + bl))}`;
}
/** 文字的 IPv6 位址 → 16 個位元組（不合法回傳 null） */
export function ip6Bytes(s) {
  let str = String(s).toLowerCase(), tail = [];
  const m4 = str.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (m4) { const q = ip4Num(m4[2]); if (q == null) return null; tail = [(q >>> 16) & 0xffff, q & 0xffff]; str = m4[1].endsWith('::') ? m4[1] : m4[1].slice(0, -1); }
  const parts = str.split('::');
  if (parts.length > 2) return null;
  const grp = (x) => (x ? x.split(':') : []);
  const a = grp(parts[0]), c = grp(parts[1]);
  if ([...a, ...c].some((x) => !/^[0-9a-f]{1,4}$/.test(x))) return null;
  const n = a.length + c.length + tail.length;
  if (parts.length === 1 ? n !== 8 : n > 7) return null;
  const words = [...a.map((x) => parseInt(x, 16)), ...new Array(8 - n).fill(0), ...c.map((x) => parseInt(x, 16)), ...tail];
  return words.flatMap((x) => [x >> 8, x & 255]);
}
export function ip4Num(s) {
  const m = String(s).match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return null;
  const v = m.slice(1).map(Number);
  return v.some((x) => x > 255) ? null : ((v[0] << 24) | (v[1] << 16) | (v[2] << 8) | v[3]) >>> 0;
}

/**
 * 一個 Ethernet 訊框（位元組）→ 各層的位置與欄位。
 * { len, dst, src, vlan, etype, l3（第三層從第幾個位元組開始）, llc（802.3 的長度欄位）, ip / ip6 / arp, proto（IP 的協定號碼）, l4, sport, dport, frag（不是第一片） }
 */
export function parse(b) {
  const p = { b, len: b.length, dst: macAt(b, 0), src: macAt(b, 6) };
  if (b.length < 14) return p;
  let o = 12, type = u16(b, 12);
  if (type === 0x8100 && b.length >= 18) { p.vlan = u16(b, 14) & 0xfff; p.pcp = b[14] >> 5; o = 16; type = u16(b, 16); }
  p.etype = type; p.l3 = o + 2;
  const l3 = p.l3;
  if (type < 0x600) {
    p.llc = { len: type, dsap: b[l3], ssap: b[l3 + 1], ctl: b[l3 + 2] };
    if (b[l3] === 0xaa && b[l3 + 1] === 0xaa) p.llc.snap = { oui: ((b[l3 + 3] << 16) | (b[l3 + 4] << 8) | b[l3 + 5]) >>> 0, pid: u16(b, l3 + 6) };
    return p;
  }
  if (type === 0x0806 && b.length >= l3 + 28) {
    p.arp = { htype: u16(b, l3), ptype: u16(b, l3 + 2), hlen: b[l3 + 4], plen: b[l3 + 5], op: u16(b, l3 + 6), sha: macAt(b, l3 + 8), spa: ip4At(b, l3 + 14), tha: macAt(b, l3 + 18), tpa: ip4At(b, l3 + 24), spaN: u32(b, l3 + 14), tpaN: u32(b, l3 + 24) };
    return p;
  }
  if (type === 0x0800 && b.length >= l3 + 20) {
    const hl = (b[l3] & 15) * 4, off = u16(b, l3 + 6);
    p.ip = { ver: b[l3] >> 4, hl, tos: b[l3 + 1], tot: u16(b, l3 + 2), id: u16(b, l3 + 4), df: !!(off & 0x4000), mf: !!(off & 0x2000), rsvd: !!(off & 0x8000), off: (off & 0x1fff) * 8, ttl: b[l3 + 8], p: b[l3 + 9], sum: u16(b, l3 + 10), src: ip4At(b, l3 + 12), dst: ip4At(b, l3 + 16), srcN: u32(b, l3 + 12), dstN: u32(b, l3 + 16) };
    p.proto = p.ip.p; p.l4 = l3 + hl; p.frag = p.ip.off > 0;
    p.l4len = Math.max(0, p.ip.tot - hl);
  } else if (type === 0x86dd && b.length >= l3 + 40) {
    p.ip6 = { tc: ((b[l3] & 15) << 4) | (b[l3 + 1] >> 4), flow: ((b[l3 + 1] & 15) << 16) | u16(b, l3 + 2), plen: u16(b, l3 + 4), nh: b[l3 + 6], hlim: b[l3 + 7], src: ip6At(b, l3 + 8), dst: ip6At(b, l3 + 24), srcB: [...b.slice(l3 + 8, l3 + 24)], dstB: [...b.slice(l3 + 24, l3 + 40)] };
    let nh = p.ip6.nh, at = l3 + 40;
    // 延伸標頭：只有 Fragment（44）會出現
    if (nh === 44 && b.length >= at + 8) { p.ip6.frag = { nh: b[at], off: u16(b, at + 2) & 0xfff8, more: !!(b[at + 3] & 1), id: u32(b, at + 4) }; p.frag = p.ip6.frag.off > 0; nh = b[at]; at += 8; }
    p.proto = nh; p.l4 = at; p.l4len = Math.max(0, l3 + 40 + p.ip6.plen - at);
  }
  if (p.l4 != null && !p.frag && (p.proto === 6 || p.proto === 17) && b.length >= p.l4 + 4) { p.sport = u16(b, p.l4); p.dport = u16(b, p.l4 + 2); }
  return p;
}

// ── 掃描 ──

const KW = new Set(['and', 'or', 'not', 'host', 'net', 'port', 'portrange', 'gateway', 'proto', 'protochain', 'src', 'dst', 'ether', 'link', 'fddi', 'tr', 'wlan', 'ip', 'ip6', 'arp', 'rarp',
  'tcp', 'udp', 'icmp', 'icmp6', 'igmp', 'igrp', 'pim', 'vrrp', 'carp', 'sctp', 'ah', 'esp', 'stp', 'ipx', 'netbeui', 'decnet', 'lat', 'sca', 'moprc', 'mopdl', 'iso', 'esis', 'isis', 'clnp',
  'atalk', 'aarp', 'broadcast', 'multicast', 'less', 'greater', 'len', 'vlan', 'mpls', 'pppoed', 'pppoes', 'llc', 'inbound', 'outbound', 'mask', 'radio']);
/** 位元組欄位的名稱（gencode 的常數）與 tcpflags 這些位移 */
export const CONSTS = {
  icmptype: 0, icmpcode: 1, icmp6type: 0, icmp6code: 1, tcpflags: 13,
  'icmp-echoreply': 0, 'icmp-unreach': 3, 'icmp-sourcequench': 4, 'icmp-redirect': 5, 'icmp-echo': 8, 'icmp-routeradvert': 9, 'icmp-routersolicit': 10, 'icmp-timxceed': 11,
  'icmp-paramprob': 12, 'icmp-tstamp': 13, 'icmp-tstampreply': 14, 'icmp-ireq': 15, 'icmp-ireqreply': 16, 'icmp-maskreq': 17, 'icmp-maskreply': 18,
  'icmp6-destinationunreach': 1, 'icmp6-packettoobig': 2, 'icmp6-timeexceeded': 3, 'icmp6-parameterproblem': 4, 'icmp6-echo': 128, 'icmp6-echoreply': 129,
  'icmp6-multicastlistenerquery': 130, 'icmp6-multicastlistenerreportv1': 131, 'icmp6-multicastlistenerdone': 132, 'icmp6-routersolicit': 133, 'icmp6-routeradvert': 134,
  'icmp6-neighborsolicit': 135, 'icmp6-neighboradvert': 136, 'icmp6-redirect': 137,
  'tcp-fin': 0x01, 'tcp-syn': 0x02, 'tcp-rst': 0x04, 'tcp-push': 0x08, 'tcp-ack': 0x10, 'tcp-urg': 0x20, 'tcp-ece': 0x40, 'tcp-cwr': 0x80,
};
/** ip proto 後面可以寫名稱（\tcp）：/etc/protocols */
const PROTO_NUM = { icmp: 1, igmp: 2, ipip: 4, tcp: 6, egp: 8, igp: 9, udp: 17, ipv6: 41, 'ipv6-route': 43, 'ipv6-frag': 44, rsvp: 46, gre: 47, esp: 50, ah: 51, 'ipv6-icmp': 58, icmp6: 58,
  'ipv6-nonxt': 59, 'ipv6-opts': 60, eigrp: 88, ospf: 89, ospfigp: 89, pim: 103, vrrp: 112, l2tp: 115, sctp: 132 };
const ETHER_NUM = { ip: 0x0800, arp: 0x0806, rarp: 0x8035, ip6: 0x86dd, atalk: 0x809b, aarp: 0x80f3, ipx: 0x8137, mpls: 0x8847, pppoed: 0x8863, pppoes: 0x8864, lldp: 0x88cc, slow: 0x8809, '802.1q': 0x8100, vlan: 0x8100 };


function tokens(s) {
  const out = [];
  let k = 0;
  const two = ['&&', '||', '==', '!=', '<=', '>=', '<<', '>>'];
  while (k < s.length) {
    const ch = s[k];
    if (/\s/.test(ch)) { k++; continue; }
    const t2 = s.slice(k, k + 2);
    if (two.includes(t2)) { out.push({ op: t2 }); k += 2; continue; }
    if ('()[]:!=<>+-*/%&|^'.includes(ch)) {
      // 減號後面緊接著字母：還是一個名稱的一部分（tcp-syn）—— 名稱的開頭不會是減號
      out.push({ op: ch }); k++; continue;
    }
    if (ch === '\\') { const m = s.slice(k + 1).match(/^[A-Za-z0-9_.-]+/); out.push({ id: m ? m[0] : '', esc: true }); k += 1 + (m ? m[0].length : 0); continue; }
    // MAC、IPv6、一般的名稱（libpcap 的 scanner：名稱裡可以有 - _ .，IPv6 與 MAC 另外認）
    const rest = s.slice(k);
    const v6 = rest.match(/^[0-9A-Fa-f:.]*::[0-9A-Fa-f:.]*|^(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}/);
    const mac = rest.match(/^[0-9A-Fa-f]{1,2}([:.-])[0-9A-Fa-f]{1,2}(?:\1[0-9A-Fa-f]{1,2}){4}(?![0-9A-Za-z])/);
    if (mac) { out.push({ id: mac[0], mac: true }); k += mac[0].length; continue; }
    if (v6 && v6[0].length > 2) { out.push({ id: v6[0], v6: true }); k += v6[0].length; continue; }
    const m = rest.match(/^[A-Za-z0-9_](?:[-A-Za-z0-9_.]*[A-Za-z0-9_])?/);
    if (m) { out.push({ id: m[0] }); k += m[0].length; continue; }
    throw new BpfErr("can't parse filter expression: syntax error");
  }
  return out;
}

export class BpfErr extends Error {}
const SYNTAX = () => new BpfErr("can't parse filter expression: syntax error");

/** 數字：十進位、0x 十六進位、0 開頭八進位（libpcap 的 stoulen） */
const numOf = (s) => (/^0x[0-9a-f]+$/i.test(s) ? parseInt(s, 16) : /^0[0-7]+$/.test(s) ? parseInt(s, 8) : /^\d+$/.test(s) ? parseInt(s, 10) : null);

/**
 * 編譯過濾式 → (封包) => true / false。ctx：
 *   hosts(name) → [{ v6, ip（字串）}]（/etc/hosts、DNS；找不到回空陣列）, port(name) → 號碼或 null（/etc/services）,
 *   mask（這張網卡的遮罩：ip broadcast 要用）, dir(pkt) → 'in' / 'out'（inbound / outbound）
 */
export function compile(text, ctx = {}) {
  const src = String(text || '').trim();
  if (!src) return () => true;
  const T = tokens(src);
  let i = 0;
  const peek = (n = 0) => T[i + n];
  const isOp = (t, op) => t && t.op === op;
  const isId = (t, id) => t && t.id != null && !t.esc && t.id.toLowerCase() === id;
  const take = () => T[i++];
  const want = (op) => { if (!isOp(peek(), op)) throw SYNTAX(); i++; };
  const AND = (t) => isId(t, 'and') || isOp(t, '&&'), OR = (t) => isId(t, 'or') || isOp(t, '||'), NOT = (t) => isId(t, 'not') || isOp(t, '!');

  // 上一個條件的修飾詞：and / or 後面只寫一個值的話沿用（host a or b、port 80 or 443、tcp dst port ftp or ftp-data）
  let lastQ = { proto: null, dir: null, type: null };

  function expr() {
    let left = term();
    for (;;) {
      const t = peek();
      if (AND(t)) { i++; const r = term(); const l = left; left = (p) => l(p) && r(p); continue; }
      if (OR(t)) { i++; const r = term(); const l = left; left = (p) => l(p) || r(p); continue; }
      return left;
    }
  }
  function term() {
    const t = peek();
    if (!t) throw SYNTAX();
    if (NOT(t)) { i++; const x = term(); return (p) => !x(p); }
    if (isOp(t, '(')) {
      // 括號可能是算式（(len - 14) > 100）：先當成算式試試看，後面接著比較運算子才算
      const save = i, sq = lastQ;
      try { const r = relation(); if (r) return r; } catch (e) { if (!(e instanceof BpfErr)) throw e; }
      i = save; lastQ = sq;
      i++;
      const x = expr();
      want(')');
      return x;
    }
    const save = i;
    if (looksArith()) { const r = relation(); if (r) return r; i = save; }
    return primitive();
  }
  /** 這裡開始的是不是算式（數字、len、proto[…]） */
  function looksArith() {
    const t = peek(), n = peek(1);
    if (!t) return false;
    if (t.id != null && !t.esc && (numOf(t.id) != null || CONSTS[t.id] != null || t.id === 'len') && n && (n.op && n.op !== ')' && n.op !== '!' && n.op !== '&&' && n.op !== '||')) return true;
    if (t.id != null && /^(ether|link|ip|ip6|arp|rarp|tcp|udp|icmp|icmp6|igmp|pim|vrrp|sctp)$/.test(t.id) && isOp(n, '[')) return true;
    return false;
  }
  function relation() {
    const a = arith();
    const t = peek();
    const ops = { '>': (x, y) => x > y, '<': (x, y) => x < y, '>=': (x, y) => x >= y, '<=': (x, y) => x <= y, '=': (x, y) => x === y, '==': (x, y) => x === y, '!=': (x, y) => x !== y };
    if (!t || !t.op || !ops[t.op]) return null;
    i++;
    const b = arith(), f = ops[t.op];
    return (p) => { const x = a(p), y = b(p); return x != null && y != null && f(x >>> 0, y >>> 0); };
  }
  // 算式：| 最低，再來 &、^（libpcap 的 grammar 是 | & 同一級…這裡照 C 的習慣分開，結果在常見的寫法上一樣），<< >>，+ -，* / %
  function arith() { return binop(['|'], () => binop(['&', '^'], () => binop(['<<', '>>'], () => binop(['+', '-'], () => binop(['*', '/', '%'], unary))))); }
  function binop(ops, next) {
    let l = next();
    while (peek() && ops.includes(peek().op)) {
      const op = take().op, r = next(), L = l;
      const f = { '|': (x, y) => x | y, '&': (x, y) => x & y, '^': (x, y) => x ^ y, '<<': (x, y) => x << y, '>>': (x, y) => x >>> y, '+': (x, y) => x + y, '-': (x, y) => x - y, '*': (x, y) => Math.imul(x, y), '/': (x, y) => (y ? Math.floor(x / y) : null), '%': (x, y) => (y ? x % y : null) }[op];
      l = (p) => { const x = L(p), y = r(p); return x == null || y == null ? null : f(x >>> 0, y >>> 0) >>> 0; };
    }
    return l;
  }
  function unary() {
    const t = peek();
    if (isOp(t, '-')) { i++; const x = unary(); return (p) => { const v = x(p); return v == null ? null : (-v) >>> 0; }; }
    if (isOp(t, '(')) { i++; const x = arith(); want(')'); return x; }
    if (!t || t.id == null) throw SYNTAX();
    i++;
    const id = t.id;
    if (id === 'len') return (p) => p.len;
    const n = numOf(id);
    if (n != null) return () => n;
    if (CONSTS[id] != null) return () => CONSTS[id];
    // proto[位移] / proto[位移:大小]
    if (isOp(peek(), '[')) {
      i++;
      const off = arith();
      let size = 1;
      if (isOp(peek(), ':')) { i++; const s = take(); size = s && numOf(s.id); if (![1, 2, 4].includes(size)) throw new BpfErr('data size must be 1, 2, or 4'); }
      want(']');
      return (p) => load(p, id, off(p), size);
    }
    throw SYNTAX();
  }
  /** proto[x:size]：從那一層的開頭算。tcp / udp / icmp 只有 IPv4（libpcap 的 IPv6 只看得到固定的標頭）；不是那種封包、超出長度就不符合 */
  function load(p, proto, off, size) {
    if (off == null) return null;
    let base;
    if (proto === 'ether' || proto === 'link') base = 0;
    else if (proto === 'ip') base = p.ip ? p.l3 : null;
    else if (proto === 'ip6') base = p.ip6 ? p.l3 : null;
    else if (proto === 'arp' || proto === 'rarp') base = p.arp ? p.l3 : null;
    else if (proto === 'icmp6') base = p.ip6 && p.proto === 58 ? p.l4 : null;
    else { const want = { tcp: 6, udp: 17, icmp: 1, igmp: 2, pim: 103, vrrp: 112, sctp: 132 }[proto]; base = p.ip && p.proto === want && !p.frag ? p.l4 : null; }
    if (base == null) return null;
    const o = base + off;
    if (o + size > p.len) return null;
    return size === 1 ? p.b[o] : size === 2 ? u16(p.b, o) : u32(p.b, o);
  }

  const PROTO_Q = new Set(['ether', 'link', 'fddi', 'tr', 'wlan', 'ip', 'ip6', 'arp', 'rarp', 'tcp', 'udp', 'icmp', 'icmp6', 'igmp', 'igrp', 'pim', 'vrrp', 'carp', 'sctp', 'ah', 'esp', 'stp', 'decnet', 'atalk', 'aarp', 'ipx', 'iso', 'clnp', 'esis', 'isis', 'llc', 'radio']);
  const TYPE_Q = new Set(['host', 'net', 'port', 'portrange', 'gateway', 'proto', 'protochain']);

  function primitive() {
    const t0 = peek();
    if (!t0 || t0.id == null) throw SYNTAX();
    const w = t0.esc ? null : t0.id.toLowerCase();
    // 單獨的關鍵字
    if (w === 'less' || w === 'greater') { i++; const n = take(); const v = n && numOf(n.id); if (v == null) throw SYNTAX(); return w === 'less' ? (p) => p.len <= v : (p) => p.len >= v; }
    if (w === 'inbound' || w === 'outbound') { i++; if (ctx.rfile) throw new BpfErr(`inbound/outbound not supported on ${ctx.linkDesc || 'Ethernet'} when reading savefiles`); return (p) => (ctx.dir ? ctx.dir(p) === (w === 'inbound' ? 'in' : 'out') : false); }
    if (w === 'vlan') { i++; const n = peek(); if (n && n.id != null && numOf(n.id) != null) { i++; const v = numOf(n.id); return (p) => p.vlan === v; } return (p) => p.vlan != null; }
    if (w === 'mpls') { i++; return (p) => p.etype === 0x8847; }
    if (w === 'broadcast') { i++; return (p) => p.dst === 'ff:ff:ff:ff:ff:ff'; }
    if (w === 'multicast') { i++; return (p) => (parseInt(p.dst.slice(0, 2), 16) & 1) === 1; }
    let proto = null, dir = null, type = null;
    if (w && PROTO_Q.has(w)) { proto = w === 'link' || w === 'fddi' || w === 'tr' || w === 'wlan' ? 'ether' : w; i++; }
    // ip / ether 後面的 broadcast、multicast、proto
    if (proto && peek() && isId(peek(), 'broadcast')) {
      i++;
      if (proto === 'ether') return (p) => p.dst === 'ff:ff:ff:ff:ff:ff';
      if (proto === 'ip') {
        if (ctx.mask == null) throw new BpfErr("netmask not known, so 'ip broadcast' not supported");
        const m = ctx.mask >>> 0;
        return (p) => !!p.ip && (p.ip.dstN === 0xffffffff || p.ip.dstN === 0 || ((p.ip.dstN & ~m) >>> 0) === (~m >>> 0) || ((p.ip.dstN & ~m) >>> 0) === 0);
      }
      throw new BpfErr(`only link-layer/IP broadcast filters supported`);
    }
    if (proto && peek() && isId(peek(), 'multicast')) {
      i++;
      if (proto === 'ether') return (p) => (parseInt(p.dst.slice(0, 2), 16) & 1) === 1;
      if (proto === 'ip') return (p) => !!p.ip && p.ip.dstN >>> 28 === 0xe;
      if (proto === 'ip6') return (p) => !!p.ip6 && p.ip6.dstB[0] === 0xff;
      throw new BpfErr('only IP multicast filters supported on ethernet/FDDI/token ring/ARCNET/802.11/ATM LANE/Fibre Channel');
    }
    // 方向
    if (peek() && (isId(peek(), 'src') || isId(peek(), 'dst'))) {
      dir = take().id.toLowerCase();
      if ((isId(peek(), 'or') || isId(peek(), 'and')) && peek(1) && (isId(peek(1), 'src') || isId(peek(1), 'dst'))) { const c = take().id.toLowerCase(); i++; dir = c === 'or' ? 'either' : 'both'; }
    }
    if (peek() && peek().id != null && !peek().esc && TYPE_Q.has(peek().id.toLowerCase())) type = take().id.toLowerCase();
    // 只有協定（tcp、arp、ip6）：後面沒有值了
    const nx = peek();
    const valueNext = nx && nx.id != null && !(nx.id != null && !nx.esc && KW.has(nx.id.toLowerCase()) && !TYPE_Q.has(nx.id.toLowerCase()) && nx.id.toLowerCase() !== 'mask');
    if (proto && !dir && !type && !valueNext) { lastQ = { proto, dir: null, type: null }; return protoOnly(proto); }
    if (!dir && !type && !proto) {
      // 只寫一個值：沿用上一個條件的修飾詞（沒有的話就是 host）
      ({ proto, dir, type } = lastQ);
    }
    if (type === 'proto' || type === 'protochain') {
      const v = take();
      if (!v || v.id == null) throw SYNTAX();
      const num = numOf(v.id) ?? (proto === 'ether' ? ETHER_NUM[v.id.toLowerCase()] : PROTO_NUM[v.id.toLowerCase()]);
      if (num == null) throw new BpfErr(`unknown ${proto === 'ether' ? 'ether' : 'ip'} proto '${v.id}'`);
      lastQ = { proto, dir, type };
      if (proto === 'ether') return (p) => p.etype === num;
      if (proto === 'ip') return (p) => !!p.ip && p.proto === num;
      if (proto === 'ip6') return (p) => !!p.ip6 && p.proto === num;
      return (p) => (!!p.ip || !!p.ip6) && p.proto === num;
    }
    const v = take();
    if (!v || v.id == null) throw SYNTAX();
    lastQ = { proto, dir, type };
    return valueOf(proto, dir, type, v);
  }

  function protoOnly(proto) {
    switch (proto) {
      case 'ether': throw SYNTAX();
      case 'ip': return (p) => !!p.ip;
      case 'ip6': return (p) => !!p.ip6;
      case 'arp': return (p) => !!p.arp && p.etype === 0x0806;
      case 'rarp': return (p) => p.etype === 0x8035;
      case 'tcp': return (p) => (!!p.ip || !!p.ip6) && p.proto === 6;
      case 'udp': return (p) => (!!p.ip || !!p.ip6) && p.proto === 17;
      case 'icmp': return (p) => !!p.ip && p.proto === 1;
      case 'icmp6': return (p) => !!p.ip6 && p.proto === 58;
      case 'igmp': return (p) => !!p.ip && p.proto === 2;
      case 'igrp': return (p) => !!p.ip && p.proto === 9;
      case 'pim': return (p) => (!!p.ip || !!p.ip6) && p.proto === 103;
      case 'vrrp': case 'carp': return (p) => !!p.ip && p.proto === 112;
      case 'sctp': return (p) => (!!p.ip || !!p.ip6) && p.proto === 132;
      case 'ah': return (p) => (!!p.ip || !!p.ip6) && p.proto === 51;
      case 'esp': return (p) => (!!p.ip || !!p.ip6) && p.proto === 50;
      case 'stp': return (p) => !!p.llc && p.llc.dsap === 0x42;
      case 'llc': return (p) => !!p.llc;
      case 'atalk': return (p) => p.etype === 0x809b;
      case 'aarp': return (p) => p.etype === 0x80f3;
      case 'ipx': return (p) => p.etype === 0x8137 || (!!p.llc && p.llc.dsap === 0xe0);
      case 'iso': case 'clnp': case 'esis': case 'isis': return (p) => !!p.llc && p.llc.dsap === 0xfe;
      case 'decnet': return (p) => p.etype === 0x6003;
      default: throw SYNTAX();
    }
  }

  const ipMatch = (dir, f) => (p) => {
    const s = p.ip ? p.ip.srcN : p.arp ? p.arp.spaN : null, d = p.ip ? p.ip.dstN : p.arp ? p.arp.tpaN : null;
    if (s == null) return false;
    return dir === 'src' ? f(s) : dir === 'dst' ? f(d) : dir === 'both' ? f(s) && f(d) : f(s) || f(d);
  };
  const ip6Match = (dir, f) => (p) => {
    if (!p.ip6) return false;
    const s = p.ip6.srcB, d = p.ip6.dstB;
    return dir === 'src' ? f(s) : dir === 'dst' ? f(d) : dir === 'both' ? f(s) && f(d) : f(s) || f(d);
  };
  const eq6 = (a) => (x) => a.every((v, k) => x[k] === v);
  const in6 = (a, bits) => (x) => { for (let k = 0; k < 16; k++) { const n = Math.max(0, Math.min(8, bits - k * 8)); const m = n ? (0xff << (8 - n)) & 0xff : 0; if ((x[k] & m) !== (a[k] & m)) return false; } return true; };

  function valueOf(proto, dir, type, v) {
    const id = v.id;
    // 協定只能是這幾個（gencode.c：'tcp' modifier applied to host）
    if (type === 'host' || type === 'net' || (type == null && !v.mac)) {
      if (proto && !['ether', 'ip', 'ip6', 'arp', 'rarp'].includes(proto)) throw new BpfErr(`'${proto}' modifier applied to ${type || 'host'}`);
    }
    if (type === 'port' || type === 'portrange') {
      if (proto && !['tcp', 'udp', 'sctp'].includes(proto)) throw new BpfErr(`illegal qualifier of '${type}'`);
      const range = type === 'portrange' ? id.split('-') : [id];
      const nums = range.map((x) => { const n = numOf(x); if (n != null) return n; const q = ctx.port ? ctx.port(x, proto) : null; if (q == null) throw new BpfErr(type === 'portrange' ? `unknown port in range '${x}'` : `unknown port '${x}'`); return q; });
      for (const n of nums) if (n > 65535) throw new BpfErr(`illegal port number ${n} > 65535`);
      if (type === 'portrange' && nums.length !== 2) throw SYNTAX();
      const lo = Math.min(...nums), hi = Math.max(...nums), want = proto === 'tcp' ? [6] : proto === 'udp' ? [17] : proto === 'sctp' ? [132] : [6, 17, 132];
      const hit = (n) => n >= lo && n <= hi;
      return (p) => {
        if (p.sport == null || !want.includes(p.proto)) return false;
        return dir === 'src' ? hit(p.sport) : dir === 'dst' ? hit(p.dport) : dir === 'both' ? hit(p.sport) && hit(p.dport) : hit(p.sport) || hit(p.dport);
      };
    }
    if (type === 'gateway') throw new BpfErr("'gateway' not supported in this configuration");
    // ether host
    if (proto === 'ether' || (v.mac && !type)) {
      if (!v.mac) throw new BpfErr(`unknown ether host '${id}'`);
      const m = id.toLowerCase().replace(/[.:-]/g, '').padStart(12, '0').match(/../g).join(':');
      return (p) => (dir === 'src' ? p.src === m : dir === 'dst' ? p.dst === m : dir === 'both' ? p.src === m && p.dst === m : p.src === m || p.dst === m);
    }
    // net：a.b.c.d/len、a.b.c.d mask m.m.m.m、a.b（只寫前面幾段）
    if (type === 'net') {
      if (v.v6 || id.includes(':')) {
        const a = ip6Bytes(id);
        if (!a) throw new BpfErr(`invalid ip6 address ${id}`);
        let bits = 128;
        if (isOp(peek(), '/')) { i++; const n = take(); bits = n && numOf(n.id); if (bits == null) throw SYNTAX(); if (bits > 128) throw new BpfErr('mask length must be <= 128'); }
        return ip6Match(dir, in6(a, bits));
      }
      let addr, bits;
      const parts = id.split('.');
      if (parts.every((x) => /^\d+$/.test(x)) && parts.length <= 4) {
        if (parts.some((x) => +x > 255)) throw new BpfErr(`invalid IPv4 address ${id}`);
        addr = (parts.map(Number).concat([0, 0, 0, 0]).slice(0, 4).reduce((a, x) => (a << 8) | x, 0)) >>> 0;
        bits = parts.length * 8;
      } else {
        throw new BpfErr(`unknown network '${id}'`);
      }
      let mask = bits >= 32 ? 0xffffffff : bits <= 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0, shown = null;
      if (isOp(peek(), '/')) {
        i++; const n = take(); const b2 = n && numOf(n.id);
        if (b2 == null) throw SYNTAX();
        if (b2 > 32) throw new BpfErr('mask length must be <= 32');
        mask = b2 === 0 ? 0 : (0xffffffff << (32 - b2)) >>> 0; shown = `${id}/${b2}`;
        if (parts.length < 4) addr = (parts.map(Number).concat([0, 0, 0, 0]).slice(0, 4).reduce((a, x) => (a << 8) | x, 0)) >>> 0;
      } else if (isId(peek(), 'mask')) {
        i++; const n = take(); const m = n && ip4Num(n.id);
        if (m == null) throw SYNTAX();
        mask = m; shown = `${id} mask ${n.id}`;
      }
      if (((addr & ~mask) >>> 0) !== 0) throw new BpfErr(`non-network bits set in "${shown || id}"`);
      if (proto === 'ip6') throw new BpfErr(`'ip6' modifier applied to ip host`);
      const want = (x) => ((x & mask) >>> 0) === addr;
      return proto === 'ip' ? (p) => !!p.ip && ipMatch(dir, want)(p) : proto === 'arp' || proto === 'rarp' ? (p) => !!p.arp && ipMatch(dir, want)(p) : ipMatch(dir, want);
    }
    // host：位址或名稱（名稱在編譯的時候就查好：getaddrinfo）
    if (type === 'host' || type == null) {
      if (isOp(peek(), '/')) throw SYNTAX();
      if (v.v6 || ip6Bytes(id)) {
        const a = ip6Bytes(id);
        if (!a) throw new BpfErr(`invalid ip6 address ${id}`);
        if (proto && proto !== 'ip6') throw new BpfErr(`'${proto}' modifier applied to ip6 host`);
        return ip6Match(dir, eq6(a));
      }
      const n4 = ip4Num(id);
      // 只寫前面幾段（10.0）是網段
      if (n4 == null && /^\d+(\.\d+){0,2}$/.test(id)) return valueOf(proto, dir, 'net', v);
      const list = n4 != null ? [{ v6: false, ip: id }] : ctx.hosts ? ctx.hosts(id) : [];
      if (!list.length) throw new BpfErr(`unknown host '${id}'`);
      const v4s = list.filter((x) => !x.v6).map((x) => ip4Num(x.ip)), v6s = list.filter((x) => x.v6).map((x) => ip6Bytes(x.ip)).filter(Boolean);
      if (proto === 'ip6' && !v6s.length) throw new BpfErr(`unknown host '${id}' for specified address family`);
      if (proto === 'ip' && !v4s.length) throw new BpfErr(`unknown host '${id}' for specified address family`);
      const f4 = (x) => v4s.includes(x);
      const m4 = proto === 'ip6' ? () => false : proto === 'ip' ? (p) => !!p.ip && ipMatch(dir, f4)(p) : proto === 'arp' || proto === 'rarp' ? (p) => !!p.arp && ipMatch(dir, f4)(p) : ipMatch(dir, f4);
      const m6 = proto === 'ip' || proto === 'arp' || proto === 'rarp' || !v6s.length ? () => false : ip6Match(dir, (x) => v6s.some((a) => eq6(a)(x)));
      return (p) => m4(p) || m6(p);
    }
    throw SYNTAX();
  }

  const prog = expr();
  if (i < T.length) throw SYNTAX();
  return prog;
}
