// nft（nftables 1.0.9）規則的檢查與轉換（src/evaluate.c、src/datatype.c、src/payload.c）：解析器的語法樹 → 核心裡的規則（engine/nftrule.js 的 statement）。
//
// 值照欄位的型別解析（datatype 的 parse）：位址可以是主機名稱（getaddrinfo）、連接埠可以是 /etc/services 的名字、協定可以是 /etc/protocols 的名字，
// 有名字表的型別（ct state、icmp type …）先找名字、再當整數、都不是的話找拼法最像的那一個（did you you mean …，原文就是兩個 you）。
// 協定的前後文（proto_ctx）：表的家族決定網路層（ip 表是 ip、inet 表不知道），用到 tcp dport 這種上一層的欄位時自動在前面加一個相依的比對
// （meta l4proto tcp、inet 表用 ip saddr 時加 meta nfproto ipv4），前後文已經是別的協定就是 conflicting protocols specified。
// 自動加的比對真的在核心的規則裡（封包照它比對），nft list 印的時候再照 netlink_delinearize.c 的規則拿掉（engine/nftrule.js 的 listForm）。
//
// 錯誤：throw new EvalErr(位置, 訊息, 其他位置…)（第一個位置畫 ^，其他的畫 ~）；這個模擬沒有做的東西：throw new Unsup(說明, 位置)。
import { CT_STATES, TCP_FLAGS_NFT, ICMP_TYPES, ICMP6_TYPES, PKTTYPES, NFPROTOS, REJ_CODES, ETC_PROTO } from '../engine/nftrule.js';
import { fuzzy } from './nft-parse.js';
import { fmtIp, parseIp } from '../engine/ip.js';
import { parseIp6, fmtIp6 } from '../engine/ip6.js';
import { servPort } from './term-tcpdump.js';

/** UTF-8 的位元組數（strlen） */
const u8len = (s) => new TextEncoder().encode(String(s)).length;
export class EvalErr { constructor(loc, msg, locs = []) { this.loc = loc; this.msg = msg; this.locs = locs; } }
export class Unsup { constructor(what, loc) { this.what = what; this.loc = loc; } }
const fail = (loc, msg, ...locs) => { throw new EvalErr(loc, msg, locs.filter(Boolean)); };
const unsup = (what, loc) => { throw new Unsup(what, loc); };

/** 欄位的型別（datatype：desc 是錯誤訊息裡的名字，bits 是長度：超過的整數是 Value … exceeds valid range） */
const ETHERTYPES = [['ip', 0x0800], ['arp', 0x0806], ['ip6', 0x86dd], ['8021q', 0x8100], ['8021ad', 0x88a8], ['vlan', 0x8100]];
export const TYPES = {
  ip4: { desc: 'IPv4 address', bits: 32 },
  ip6: { desc: 'IPv6 address', bits: 128 },
  port: { desc: 'internet network service', bits: 16 },
  proto: { desc: 'Internet protocol', bits: 8 },
  num8: { desc: 'integer', bits: 8 }, num16: { desc: 'integer', bits: 16 }, num32: { desc: 'integer', bits: 32 },
  tcpflags: { desc: 'TCP flag', bits: 8, tbl: TCP_FLAGS_NFT, bitmask: true },
  ctstate: { desc: 'conntrack state', bits: 32, tbl: CT_STATES, bitmask: true },
  ctdir: { desc: 'conntrack direction', bits: 8, tbl: [['original', 0], ['reply', 1]] },
  icmp: { desc: 'ICMP type', bits: 8, tbl: ICMP_TYPES },
  icmpv6: { desc: 'ICMPv6 type', bits: 8, tbl: ICMP6_TYPES },
  icmpcode: { desc: 'icmp code', bits: 8, tbl: REJ_CODES.icmp },
  icmpv6code: { desc: 'icmpv6 code', bits: 8, tbl: REJ_CODES.icmpv6 },
  icmpxcode: { desc: 'icmpx code', bits: 8, tbl: REJ_CODES.icmpx },
  nfproto: { desc: 'netfilter protocol', bits: 8, tbl: NFPROTOS },
  pkttype: { desc: 'packet type', bits: 8, tbl: PKTTYPES },
  mark: { desc: 'packet mark', bits: 32, tbl: [] },
  ifname: { desc: 'network interface name', str: 16 },
  ifindex: { desc: 'network interface index', bits: 32 },
  mac: { desc: 'Ethernet address', bits: 48 },
  ethertype: { desc: 'Ethernet protocol', bits: 16, tbl: ETHERTYPES },
};
/**
 * 解析器的欄位名字 → 核心的欄位（engine/nftrule.js 的 FIELDS 的名字）、型別、在哪一層（base：1 鏈結層、2 網路層、3 傳輸層）、哪一個協定（desc）。
 * key：這個欄位是協定的號碼（EXPR_F_PROTOCOL：ip protocol、ip6 nexthdr、meta l4proto …），等於一個值的時候更新前後文
 */
const FLD = {
  'ip saddr': { ty: 'ip4', base: 2, desc: 'ip' }, 'ip daddr': { ty: 'ip4', base: 2, desc: 'ip' },
  'ip protocol': { ty: 'proto', base: 2, desc: 'ip', key: 'l4' }, 'ip ttl': { ty: 'num8', base: 2, desc: 'ip' }, 'ip length': { ty: 'num16', base: 2, desc: 'ip' },
  'ip6 saddr': { ty: 'ip6', base: 2, desc: 'ip6' }, 'ip6 daddr': { ty: 'ip6', base: 2, desc: 'ip6' },
  'ip6 nexthdr': { ty: 'proto', base: 2, desc: 'ip6', key: 'l4' }, 'ip6 hoplimit': { ty: 'num8', base: 2, desc: 'ip6' },
  'tcp sport': { ty: 'port', base: 3, desc: 'tcp' }, 'tcp dport': { ty: 'port', base: 3, desc: 'tcp' }, 'tcp flags': { ty: 'tcpflags', base: 3, desc: 'tcp' },
  'udp sport': { ty: 'port', base: 3, desc: 'udp' }, 'udp dport': { ty: 'port', base: 3, desc: 'udp' },
  'th sport': { ty: 'port', base: 3, raw: true }, 'th dport': { ty: 'port', base: 3, raw: true },
  'icmp type': { ty: 'icmp', base: 3, desc: 'icmp' }, 'icmp code': { ty: 'icmpcode', base: 3, desc: 'icmp' },
  'icmpv6 type': { ty: 'icmpv6', base: 3, desc: 'icmpv6' }, 'icmpv6 code': { ty: 'icmpv6code', base: 3, desc: 'icmpv6' },
  'ether saddr': { ty: 'mac', base: 1, desc: 'ether' }, 'ether daddr': { ty: 'mac', base: 1, desc: 'ether' },
  'meta l4proto': { ty: 'proto', meta: 'l4' }, 'meta nfproto': { ty: 'nfproto', meta: 'nf' },
  'meta iifname': { ty: 'ifname' }, 'meta oifname': { ty: 'ifname' }, 'meta iif': { ty: 'ifindex' }, 'meta oif': { ty: 'ifindex' },
  'meta length': { ty: 'num32' }, 'meta pkttype': { ty: 'pkttype' }, 'meta mark': { ty: 'mark' },
  'ct state': { ty: 'ctstate' }, 'ct direction': { ty: 'ctdir' },
};
/** 協定之間的連結（proto_desc 的 protocols：proto_find_num / proto_find_upper） */
const L4 = [['icmp', 1], ['igmp', 2], ['icmpv6', 58], ['esp', 50], ['ah', 51], ['comp', 108], ['udp', 17], ['udplite', 136], ['tcp', 6], ['dccp', 33], ['sctp', 132], ['gre', 47]];
const LINKS = { inet: [['ip', 2], ['ip6', 10]], ip: L4, ip6: L4, inet_service: L4 };
const findNum = (desc, upper) => { const e = (LINKS[desc] || []).find((x) => x[0] === upper); return e ? e[1] : -1; };
const findUpper = (desc, n) => { const e = (LINKS[desc] || []).find((x) => x[1] === n); return e ? e[0] : null; };
const BASE_OF = { inet: 1, ether: 1, ip: 2, ip6: 2, unknown: 3 };
const baseOf = (d) => BASE_OF[d] ?? 3;
const BASE_NAMES = ['invalid', 'link layer', 'network layer', 'transport layer'];

/** 協定的前後文（proto_ctx）：p[層] = { d（協定）, loc（哪裡決定的）, all（傳輸層：更新過的每一個，不只一個就是 ambiguous） } */
class Pctx {
  constructor(fam) {
    this.fam = fam;
    this.p = [null, null, null, null];
    if (fam === 'inet') this.p[1] = { d: 'inet', loc: null };
    else this.p[2] = { d: fam, loc: null };
  }
  set(base, d, loc) {
    const o = this.p[base] || { all: [] };
    const all = base === 3 ? [...(o.all || [])] : [];
    if (base === 3 && !all.includes(d)) all.push(d);
    this.p[base] = { d, loc, all };
  }
}

/** mpz_set_str(…, 0)：0x 十六進位、0b 二進位、0 開頭八進位、其他十進位；不是數字就是 null */
export function mpz(s) {
  const t = String(s).replace(/\s+/g, '');
  const m = /^(-?)(0[xX][0-9a-fA-F]+|0[bB][01]+|0[0-7]*|[1-9][0-9]*)$/.exec(t);
  if (!m) return null;
  const d = m[2];
  let v;
  if (/^0[xX]/.test(d)) v = BigInt(d);
  else if (/^0[bB]/.test(d)) v = BigInt('0b' + d.slice(2));
  else if (d.length > 1 && d[0] === '0') v = BigInt('0o' + d.slice(1));
  else v = BigInt(d);
  return m[1] ? -v : v;
}
/** strtoumax(…, 0) 整個字串都是數字的時候 */
function strtoumax(s) {
  const m = /^\s*(\+?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)$/.exec(String(s));
  if (!m) return null;
  const d = m[2];
  return /^0[xX]/.test(d) ? BigInt(d) : d.length > 1 && d[0] === '0' ? BigInt('0o' + d.slice(1)) : BigInt(d);
}
/** inet_aton（getaddrinfo 先試它）：1、127.1、0x7f.0.0.1 都可以 */
export function inetAton(s) {
  const parts = String(s).split('.');
  if (parts.length > 4 || parts.some((p) => p === '')) return null;
  const nums = [];
  for (const p of parts) {
    const m = /^(0[xX][0-9a-fA-F]*|0[0-7]*|[1-9][0-9]*)$/.exec(p);
    if (!m) return null;
    nums.push(/^0[xX]/.test(p) ? (p.length > 2 ? parseInt(p.slice(2), 16) : 0) : p.length > 1 && p[0] === '0' ? parseInt(p.slice(1), 8) : parseInt(p, 10));
  }
  const last = nums.pop();
  if (nums.some((n) => n > 255)) return null;
  const rest = 4 - nums.length;
  if (last >= 2 ** (8 * rest)) return null;
  let v = 0;
  for (const n of nums) v = v * 256 + n;
  return v * 2 ** (8 * rest) + last;
}
/** inet_pton(AF_INET6)：最後兩段可以寫成 IPv4（::ffff:1.2.3.4） */
export function pton6(s) {
  const str = String(s);
  const m = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(str);
  if (m) {
    const parts = m[2].split('.').map(Number);
    if (parts.some((x) => x > 255) || m[2].split('.').some((x) => x.length > 1 && x[0] === '0')) return null;
    const hi = ((parts[0] << 8) | parts[1]).toString(16), lo = ((parts[2] << 8) | parts[3]).toString(16);
    return parseIp6(m[1] + hi + ':' + lo);
  }
  return parseIp6(str);
}

/**
 * 一個值（symbol 的字串）照型別解析：回傳核心存的值（位址字串、數字、介面名稱）。
 * ctx：{ fwd(名字, v6) → [位址…]（getaddrinfo）, ifIndex(名字) → 號碼（0 是沒有）, ifName(號碼) → 名字 }
 */
export function parseVal(ty, s, loc, ctx) {
  const T = TYPES[ty];
  const range = (v) => {
    const max = (1n << BigInt(T.bits)) - 1n;
    if (v < 0n || v > max) fail(loc, `Value ${v} exceeds valid range 0-${max}`);
    return Number(v);
  };
  switch (ty) {
    case 'ip4': {
      let n = inetAton(s);
      if (n == null) {
        const r = (ctx.fwd && ctx.fwd(s, false)) || [];
        if (!r.length) fail(loc, 'Could not resolve hostname: Name or service not known');
        if (r.length > 1) fail(loc, 'Hostname resolves to multiple addresses');
        return r[0];
      }
      return fmtIp(n >>> 0);
    }
    case 'ip6': {
      const n = pton6(s);
      if (n == null) {
        const r = (ctx.fwd && ctx.fwd(s, true)) || [];
        if (!r.length) fail(loc, 'Could not resolve hostname: Name or service not known');
        if (r.length > 1) fail(loc, 'Hostname resolves to multiple addresses');
        return r[0];
      }
      return fmtIp6(n);
    }
    case 'port': {
      const n = strtoumax(s);
      if (n != null) { if (n > 65535n) fail(loc, 'Service out of range'); return Number(n); }
      const p = servPort(s);
      if (p == null) fail(loc, 'Could not resolve service: Servname not supported for ai_socktype');
      return p;
    }
    case 'proto': {
      const n = strtoumax(s);
      if (n != null) { if (n > 255n) fail(loc, 'Protocol out of range'); return Number(n); }
      const e = ETC_PROTO.find((x) => x[0] === s || x.slice(2).includes(s));
      if (!e) fail(loc, 'Could not resolve protocol name');
      return e[1];
    }
    case 'num8': case 'num16': case 'num32': {
      const v = mpz(s);
      if (v == null) fail(loc, `Could not parse ${T.desc}`);
      return range(v);
    }
    case 'ifname': {
      const str = String(s);
      if (u8len(str) + 1 > T.str) fail(loc, `String exceeds maximum length of ${T.str}`);
      if (!str.length) fail(loc, 'Empty string is not allowed');
      if (str === '*') fail(loc, 'All-wildcard strings are not supported');
      return str;
    }
    case 'ifindex': {
      const idx = ctx.ifIndex ? ctx.ifIndex(s) : 0;
      if (idx) return s;
      if (!/^[0-9]+$/.test(s) || Number(s) > 2147483647) fail(loc, 'Interface does not exist');
      const nm = ctx.ifName ? ctx.ifName(Number(s)) : null;
      return nm || `#${Number(s)}`;
    }
    case 'mac': {
      const bytes = [];
      for (const part of String(s).split(':')) {
        if (!/^[0-9a-fA-F]+$/.test(part) || parseInt(part, 16) > 0xff) fail(loc, 'Invalid LL address');
        bytes.push(parseInt(part, 16));
      }
      let v = 0n;
      for (const b of bytes) v = (v << 8n) | BigInt(b);
      if (v > (1n << 48n) - 1n) fail(loc, `Value ${v} exceeds valid range 0-${(1n << 48n) - 1n}`);
      return v.toString(16).padStart(12, '0').match(/../g).join(':');
    }
    default: {
      // symbolic_constant_parse：名字 → 整數 → 拼法最像的名字
      const hit = T.tbl.find((x) => x[0] === s);
      if (hit) return hit[1];
      const v = mpz(s);
      if (v == null) {
        const near = fuzzy(s, T.tbl.map((x) => x[0]));
        if (near) fail(loc, `Could not parse ${T.desc} expression; did you you mean \`${near}\`?`);
        fail(loc, `Could not parse ${T.desc}`);
      }
      return range(v);
    }
  }
}
/** 值的型別（常數的 datatype：tcp、udp 這些字是 Internet protocol 的常數，redirect 是 ICMP type 的常數） */
function constType(a) { return a.k === 'kw' ? (a.proto != null ? 'proto' : a.icmp != null ? 'icmp' : null) : null; }

/** 右邊的一個值（primary）：kw（tcp、redirect）是常數，其他照型別解析 */
function prim(a, ty, ctx, lhsLoc) {
  if (a.k === 'kw') {
    const ct = constType(a);
    if (ct !== ty) fail(a.loc, `datatype mismatch, expected ${TYPES[ty].desc}, expression has type ${TYPES[ct].desc}`, lhsLoc);
    return a.proto ?? a.icmp;
  }
  if (a.k === 'bool') unsup('exists / missing', a.loc);
  if (a.k === 'or') {
    if (TYPES[ty].str) unsup('| on strings', a.loc);
    let v = 0;
    for (const e of a.e) v |= prim(e, ty, ctx, lhsLoc);
    return v >>> 0;
  }
  if (a.k === 'binop') unsup(`${a.op} on constants`, a.loc);
  if (a.k === 'list' || a.k === 'set' || a.k === 'rg' || a.k === 'pfx') unsup('nested expression', a.loc);
  return parseVal(ty, a.s, a.loc, ctx);
}

/**
 * 前綴（expr_evaluate_prefix）：長度超過型別的寬度是錯的，位址的主機部分清掉；寫滿（/32、/128）就是一個值。
 * 位址以外的整數（tcp dport 1024/6）：放在集合裡是一個範圍；單獨一個是 & 遮罩（回傳 { t: 'v', v, pmask }：nft list 印成 tcp dport & 64512 == 1024）
 */
function prefixVal(a, ty, ctx, lhsLoc, inSet) {
  const base = prim(a.base, ty, ctx, lhsLoc);
  const T = TYPES[ty];
  if (T.str) unsup('prefix on strings', a.loc);
  if (ty === 'ifindex' || ty === 'mac') unsup(`prefix on ${T.desc}`, a.loc);
  if (a.n > T.bits) fail(a.loc, `Prefix length ${a.n} is invalid for type of ${T.bits} bits width`);
  if (a.n === T.bits) return { t: 'v', v: base };
  if (ty === 'ip4') {
    const m = a.n ? (0xffffffff << (32 - a.n)) >>> 0 : 0;
    return { t: 'pfx', v: fmtIp((parseIp(base) & m) >>> 0), n: a.n };
  }
  if (ty === 'ip6') {
    const n = parseIp6(base), sh = BigInt(128 - a.n);
    return { t: 'pfx', v: fmtIp6(a.n ? (n >> sh) << sh : 0n), n: a.n };
  }
  const span = 2 ** (T.bits - a.n);
  const lo = Math.floor(Number(base) / span) * span;
  if (inSet) return { t: 'rg', a: lo, b: lo + span - 1 };
  return { t: 'v', v: lo, pmask: (2 ** T.bits - span) >>> 0 };
}
const num = (ty, v) => (ty === 'ip4' ? parseIp(v) : ty === 'ip6' ? parseIp6(v) : Number(v));
/** a,b,c、a | b 裡的一個值：tcp、udp 這種常數的型別（Internet protocol）不是位元遮罩 */
function flagMember(e, ty, ctx, lhsLoc) {
  if (e.k === 'kw') fail(e.loc, `Basetype of type ${TYPES[constType(e)].desc} is not bitmask`);
  const x = prim(e, ty, ctx, lhsLoc);
  if (!TYPES[ty].bitmask) fail(e.loc, `Basetype of type ${TYPES[ty].desc} is not bitmask`);
  return x;
}
/** 右邊（集合、範圍、前綴、一個值）→ 核心的值 */
function rhsVal(a, ty, ctx, lhsLoc, inSet = false) {
  const T = TYPES[ty];
  switch (a.k) {
    case 'set': {
      if (inSet) unsup('nested set', a.loc);
      const e = a.e.map((x) => rhsVal(x, ty, ctx, lhsLoc, true));
      return { t: 'set', e: mergeSet(ty, e), loc: a.loc };
    }
    case 'setref': unsup(`named set @${a.s}`, a.loc); break;
    case 'pfx': return prefixVal(a, ty, ctx, lhsLoc, inSet);
    case 'rg': {
      if (T.str) fail(a.a.loc, `Range expression is undefined for ${T.desc} types`, a.loc);
      if (ty === 'ifindex' || ty === 'mac') unsup(`range on ${T.desc}`, a.loc);
      const x = prim(a.a, ty, ctx, lhsLoc), y = prim(a.b, ty, ctx, lhsLoc);
      if (num(ty, x) > num(ty, y)) fail(a.loc, 'Range has zero or negative size');
      return { t: 'rg', a: x, b: y };
    }
    case 'list': {
      // a,b,c（expr_evaluate_list）：只有位元遮罩的型別可以，值 OR 起來
      let v = 0;
      for (const e of a.e) v |= flagMember(e, ty, ctx, lhsLoc);
      return { t: 'v', v: v >>> 0 };
    }
    default: return { t: 'v', v: prim(a, ty, ctx, lhsLoc) };
  }
}
/** 匿名集合（自動合併）：一樣的元素只留一個 */
function mergeSet(ty, e) {
  const seen = new Set(), out = [];
  for (const x of e) { const k = JSON.stringify(x); if (!seen.has(k)) { seen.add(k); out.push(x); } }
  return out;
}

/**
 * 一條規則（parser 的 rule：{ stmts, comment, loc }）→ { n: [核心的 statement…], cm }。
 * ctx：{ fam（表的家族）, fwd, ifIndex, ifName }
 */
export function evalRule(rule, ctx) {
  const pc = new Pctx(ctx.fam);
  const out = [];
  let term = null;
  for (const s of rule.stmts) {
    if (term) fail(s.loc, 'Statement after terminal statement has no effect', term.loc);
    const st = evalStmt(s, pc, out, ctx);
    if (st) term = s;
  }
  return { n: out, cm: rule.comment };
}

/** 加一個相依的比對（payload_add_dependency）：desc 的協定號碼欄位 == upper；前後文跟著更新 */
function addDep(pc, out, desc, upper, loc, at = out.length) {
  const link = findNum(desc, upper);
  if (link < 0) fail(loc, `conflicting protocols specified: ${desc} vs. ${upper}`);
  let st;
  if (desc === 'inet') { st = { k: 'm', l: 'meta nfproto', op: '==', r: { t: 'v', v: link }, dep: true }; pc.set(2, findUpper('inet', link), loc); }
  else { st = { k: 'm', l: 'meta l4proto', op: '==', r: { t: 'v', v: link }, dep: true }; pc.set(3, findUpper('inet_service', link) || 'unknown', loc); }
  out.splice(at, 0, st);
}
/** payload 的檢查（__expr_evaluate_payload）：前後文不知道就加相依的比對，知道但不一樣就是衝突 */
function payloadCheck(f, loc, pc, out) {
  // th：raw（不加相依）；ether：鏈結層（真的 nft 會加 meta iiftype ether 的相依：這個模擬的介面都是乙太網路，沒有加）
  if (f.raw || f.base === 1) return;
  const { base, desc } = f;
  const cur = pc.p[base];
  if (!cur) {
    let below = pc.p[base - 1] && pc.p[base - 1].d;
    if (!below && base === 3) {
      if (desc === 'icmp' || desc === 'icmpv6' || desc === 'igmp') {
        if (pc.fam !== 'inet') fail(loc, `ambiguous payload specification: no ${BASE_NAMES[2]} protocol specified`);
        const up = desc === 'icmpv6' ? 'ip6' : 'ip';
        addDep(pc, out, 'inet', up, loc);
        below = up;
      } else below = 'inet_service';
    }
    if (!below) fail(loc, `ambiguous payload specification: no ${BASE_NAMES[base - 1]} protocol specified`);
    addDep(pc, out, below, desc, loc);
    return;
  }
  if (base === baseOf(cur.d) && base === 3 && cur.all && cur.all.length > 1) {
    const other = cur.all.find((d) => d !== desc);
    fail(loc, `conflicting protocols specified: ${other} vs. ${desc}`);
  }
  if (cur.d === desc) return;
  fail(loc, `conflicting protocols specified: ${cur.d} vs. ${desc}`);
}

/** 一個 statement：回傳 true 是終結的（判決、reject、NAT） */
function evalStmt(s, pc, out, ctx) {
  switch (s.k) {
    case 'unsup': unsup(s.what, s.loc); break;
    case 'rel': evalRel(s, pc, out, ctx); return false;
    case 'counter': out.push({ k: 'counter', init: s.p || s.b ? { p: Number(s.p) || 0, b: Number(s.b) || 0 } : null }); return false;
    case 'log': {
      const grp = s.group != null || s.snaplen != null || s.qthreshold != null;
      if (grp && s.level != null) fail(s.loc, 'level and group are mutually exclusive');
      if (grp && s.flags) fail(s.loc, 'flags and group are mutually exclusive');
      if (s.level === 8 && (grp || s.prefix != null || s.flags)) fail(s.loc, 'log level audit doesn\'t support any further options');
      if (s.prefix != null && u8len(s.prefix) + 1 >= 128) fail(s.prefixLoc, 'log prefix is too long');
      const o = { k: 'log' };
      if (s.prefix != null) o.prefix = s.prefix;
      if (s.level != null) o.level = s.level;
      if (s.group != null) o.group = s.group;
      if (s.snaplen != null) o.snaplen = s.snaplen;
      if (s.qthreshold != null) o.qthreshold = s.qthreshold;
      o.flags = s.flags || 0;
      out.push(o);
      return false;
    }
    case 'limit': out.push({ k: 'limit', rate: s.rate, unit: s.unit, burst: s.burst, over: !!s.over, bytes: !!s.bytes, loc: s.loc }); return false;
    case 'notrack': out.push({ k: 'notrack' }); return false;
    case 'verdict': {
      if (s.v === 'jump' || s.v === 'goto') {
        out.push({ k: 'v', v: s.v, c: s.chain.s, cLoc: s.chain.loc, loc: s.loc });
        return true;
      }
      out.push({ k: 'v', v: s.v, loc: s.loc });
      return s.v !== 'continue';
    }
    case 'reject': evalReject(s, pc, out); return true;
    case 'nat': evalNat(s, pc, out, ctx); return true;
    default: unsup(s.k, s.loc);
  }
  return false;
}

/** reject（stmt_evaluate_reject）：類型、code、家族的檢查，tcp reset / icmp 的相依比對加在規則的最前面 */
function evalReject(s, pc, out) {
  const fam = pc.fam;
  let type = s.type, code = null;
  if (type && type !== 'tcp reset') {
    // reject with icmp X：code 照名字表解析（沒有範圍的檢查：mpz_get_uint8）
    const ty = type === 'icmp' ? 'icmpcode' : type === 'icmpv6' ? 'icmpv6code' : 'icmpxcode';
    const T = TYPES[ty], str = s.code.s;
    const hit = T.tbl.find((x) => x[0] === str);
    if (hit) code = hit[0];
    else {
      const v = mpz(str);
      if (v == null) {
        const near = fuzzy(str, T.tbl.map((x) => x[0]));
        fail(s.code.loc, near ? `Could not parse ${T.desc} expression; did you you mean \`${near}\`?` : `Could not parse ${T.desc}`);
      }
      const n = Number(BigInt.asUintN(8, v));
      const nm = T.tbl.find((x) => x[1] === n);
      code = nm ? nm[0] : n;
    }
  }
  const net = pc.p[2] && pc.p[2].d;
  if (!type) {
    // stmt_evaluate_reject_default
    if (fam === 'ip') { type = 'icmp'; code = 'port-unreachable'; }
    else if (fam === 'ip6') { type = 'icmpv6'; code = 'port-unreachable'; }
    else if (!net) { type = 'icmpx'; code = 'port-unreachable'; }
    else { type = net === 'ip6' ? 'icmpv6' : 'icmp'; code = 'port-unreachable'; }
  } else if (type === 'tcp reset') {
    // stmt_evaluate_reset：傳輸層已經知道、而且不是 tcp
    const tr = pc.p[3];
    if (tr && tr.d !== 'tcp') fail(s.loc, 'you cannot use tcp reset with this protocol', tr.loc);
  }
  if (fam === 'ip' || fam === 'ip6') {
    if (type === 'icmpx') fail(s.exprLoc, 'abstracted ICMP unreachable not supported', s.loc);
    if ((type === 'icmp' && fam === 'ip6') || (type === 'icmpv6' && fam === 'ip')) fail(s.exprLoc, 'conflicting protocols specified: ip vs ip6', s.loc);
    if (type === 'tcp reset' && !pc.p[3]) addDep(pc, out, fam, 'tcp', s.loc, 0);
  } else if (fam === 'inet') {
    if (net && (type === 'icmp' || type === 'icmpv6') && s.type) {
      if ((type === 'icmp') !== (net === 'ip')) fail(s.exprLoc, 'conflicting protocols specified: ip vs ip6', pc.p[2].loc);
    }
    if (type === 'tcp reset' && !pc.p[3]) addDep(pc, out, 'inet_service', 'tcp', s.loc, 0);
    if ((type === 'icmp' || type === 'icmpv6') && !net) addDep(pc, out, 'inet', type === 'icmp' ? 'ip' : 'ip6', s.loc, 0);
  }
  out.push({ k: 'reject', type, code, loc: s.loc });
}

/** snat / dnat / masquerade / redirect（stmt_evaluate_nat） */
function evalNat(s, pc, out, ctx) {
  let fam = s.fam;
  const net = pc.p[2] && pc.p[2].d;
  if (pc.fam === 'ip' || pc.fam === 'ip6') { if (!fam) fam = pc.fam; }
  else if (pc.fam === 'inet' && s.addr && !fam) { if (net === 'ip' || net === 'ip6') fam = net; }
  const o = { k: 'nat', t: s.t, fam: s.fam, addr: null, port: null, flags: s.flags };
  if (s.addr) {
    if ((net === 'ip' && fam !== 'ip') || (net === 'ip6' && fam !== 'ip6')) {
      if (fam) fail(s.loc, `conflicting protocols specified: ${net} vs. ${fam}. You must specify ip or ip6 family in nat statement`, pc.p[2].loc);
    }
    if (!fam) fail(s.loc, `specify \`${s.t} ip' or '${s.t} ip6' in ${pc.fam} table to disambiguate`);
    o.afam = fam;
    o.addr = natVal(s.addr, fam === 'ip6' ? 'ip6' : 'ip4', ctx);
    delete o.fam;
  }
  if (s.port) {
    o.port = natVal(s.port, 'port', ctx);
    if (!pc.p[3]) fail(s.port.loc, 'transport protocol mapping is only valid after transport protocol match', s.loc);
  }
  out.push(o);
}
function natVal(a, ty, ctx) {
  if (a.k === 'rg') {
    const x = prim(a.a, ty, ctx), y = prim(a.b, ty, ctx);
    if (num(ty, x) > num(ty, y)) fail(a.loc, 'Range has zero or negative size');
    return `${x}-${y}`;
  }
  if (a.k === 'pfx' || a.k === 'set' || a.k === 'list') unsup(`${a.k === 'pfx' ? 'prefix' : 'set'} in NAT`, a.loc);
  return prim(a, ty, ctx);
}

/** 左邊的 & 遮罩（and_expr → expr_evaluate_binop）：整數、IPv4 位址（印的時候是前綴）；字串、IPv6 這個模擬沒有做 */
function andMask(L, f) {
  const T = TYPES[f.ty];
  if (T.str || f.ty === 'ip6' || f.ty === 'mac' || f.ty === 'ifindex') unsup(`${L.f} & …`, L.loc);
  return null;
}
const EXPR_NAME = { set: 'set', rg: 'range', pfx: 'prefix', v: 'value' };
/**
 * 比對（expr_evaluate_relational）：先檢查左邊（payload 的協定前後文：不夠就加相依的比對、不一樣就是衝突），再檢查右邊（照左邊的型別解析）。
 * 存進核心的樣子（netlink_linearize.c 的 netlink_gen_relational / netlink_gen_flagcmp）：
 *   位元遮罩的隱含比對（tcp flags syn,ack、ct state established）→ (x & v) != 0；tcp flags ! syn → (x & syn) == 0；
 *   左邊有 & 或是 v / m 的寫法 → (x & m) == v；其他的隱含比對就是 ==
 */
function evalRel(s, pc, out, ctx) {
  const L = s.lhs;
  if (L.unsup) unsup(L.unsup, L.loc);
  if (L.sym) fail(L.loc, 'No symbol type information');
  const f = FLD[L.f];
  if (!f) unsup(L.f, L.loc);
  const T = TYPES[f.ty];
  if (f.meta === 'nf' && pc.fam !== 'inet') fail(L.loc, 'meta nfproto is only useful in the inet family');
  if (f.base) payloadCheck(f, L.loc, pc, out);
  // 運算子寫出來的時候，relational 的位置是運算子（relational_expr_alloc(&@2, …)）；隱含的是整個比對
  const relLoc = s.op ? s.opLoc : s.loc;
  let op = s.op || 'implicit', rhs = s.rhs, mask = null;
  // 左邊 & 遮罩
  if (L.and) {
    andMask(L, f);
    const m = prim(L.and, f.ty, ctx, L.loc);
    mask = f.ty === 'ip4' ? parseIp(m) : m;
  }
  // v / m（flagcmp）：只能 == 或 !=，等於 (x & m) == v
  if (rhs.k === 'flagcmp' || s.mask) {
    const mk = rhs.k === 'flagcmp' ? rhs.mask : s.mask;
    if (rhs.k === 'flagcmp') rhs = rhs.v;
    if (op !== 'implicit' && op !== '==' && op !== '!=') fail(s.loc, 'either == or != is allowed');
    if (mask != null) unsup('& together with / (flags)', s.loc);
    let m = 0;
    for (const e of mk.k === 'list' ? mk.e : [mk]) m |= flagMember(e, f.ty, ctx, L.loc);
    mask = m >>> 0;
    if (op === 'implicit') op = '==';
  }
  const r = rhsVal(rhs, f.ty, ctx, L.loc);
  const wasPfx = r.pmask != null;
  if (wasPfx) { if (mask != null) unsup('& together with a prefix', rhs.loc); mask = r.pmask; delete r.pmask; }
  if (op === '<' || op === '>' || op === '<=' || op === '>=') {
    if (r.t !== 'v' || wasPfx) fail(rhs.loc, `Relational expression (${op}) is undefined for ${EXPR_NAME[r.t === 'v' ? 'pfx' : r.t]} expressions`, relLoc);
    if (T.str || f.ty === 'mac' || f.ty === 'ifindex') unsup(`${op} on ${T.desc}`, relLoc);
  }
  // 只有一個元素的集合：就是那一個值（optimize_singleton_set）；位元遮罩的隱含比對變成 ==（ct state 除外）
  let rv = r;
  if ((op === 'implicit' || op === '==' || op === '!=') && r.t === 'set') {
    if (r.e.length === 0) fail(r.loc, 'Set is empty');
    if (r.e.length === 1) { rv = r.e[0]; if (op === 'implicit' && T.bitmask && f.ty !== 'ctstate') op = '=='; }
  }
  if (op === '!') {
    if (L.and) fail(L.loc, 'cannot combine negation with binary expression', rhs.loc);
    if (!(r.t === 'v' && T.bitmask)) fail(L.loc, 'negation can only be used with singleton bitmask values.  Did you mean "!="?', rhs.loc);
  }
  if (rv.t === 'set') rv = { t: 'set', e: rv.e };
  // 前後文：協定的欄位等於一個值（relational_expr_pctx_update）
  if ((op === 'implicit' || op === '==') && mask == null) {
    const vals = rv.t === 'v' ? [rv.v] : rv.t === 'set' ? rv.e.filter((x) => x.t === 'v').map((x) => x.v) : [];
    for (const v of vals) {
      if (f.key === 'l4' || f.meta === 'l4') pc.set(3, findUpper('inet_service', v) || 'unknown', s.loc);
      else if (f.meta === 'nf') pc.set(2, findUpper('inet', v) || 'unknown', s.loc);
    }
  }
  let st;
  if (T.bitmask && op === 'implicit' && rv.t === 'v' && mask == null) st = { k: 'm', l: L.f, op: '!=', mask: rv.v, r: { t: 'v', v: 0 } };
  else if (op === '!') st = { k: 'm', l: L.f, op: '==', mask: rv.v, r: { t: 'v', v: 0 } };
  else {
    st = { k: 'm', l: L.f, op: op === 'implicit' ? '==' : op, r: rv };
    if (mask != null) st.mask = mask;
  }
  out.push(st);
}
