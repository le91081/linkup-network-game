// nft -j（nftables 1.0.9 的 src/json.c）：列出來的表、鏈、規則換成 JSON。
//
// 輸出是 jansson 的 json_dumpf(root, fp, 0)：一整行，陣列、物件的項目用 ", " 隔開、鍵和值用 ": " 隔開，物件的鍵照放進去的順序（jansson 2.14）。
// 一個 list 指令印一行 {"nftables": [{"metainfo": …}, …]}；-e 的回顯在整批做完以後印一行 {"nftables": [{"add": {…}}, …]}（沒有 metainfo）。
// 規則的每一個 statement 照核心存的樣子還原（和 nft list 一樣先拿掉 nft 自己加的相依比對：listForm），再照 json.c 的 *_json() 換成 JSON。
import { FIELDS, BITMASK, listForm, CT_STATES, TCP_FLAGS_NFT, ICMP_TYPES, ICMP6_TYPES, PKTTYPES, NFPROTOS, REJ_CODES, ETC_PROTO, LOG_LEVELS, LIMIT_UNITS, natFlags } from '../engine/nftrule.js';
import { baseOf } from '../engine/netfilter.js';
import { parseIp } from '../engine/ip.js';
import { parseIp6 } from '../engine/ip6.js';

export const METAINFO = { metainfo: { version: '1.0.9', release_name: 'Old Doc Yak #3', json_schema_version: 1 } };

// ───────────── jansson 的輸出 ─────────────
/** dump_string：\ " 和控制字元要跳脫（\b \f \n \r \t，其他的 \u00XX 大寫），其他的（中文）照 UTF-8 原樣 */
const ESC = { '\\': '\\\\', '"': '\\"', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t' };
// eslint-disable-next-line no-control-regex
const jstr = (s) => `"${String(s).replace(/[\\"\u0000-\u001f]/g, (c) => ESC[c] || `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`)}"`;
/** 一個值的 JSON（flags 0：不縮排、不是 JSON_COMPACT） */
export function jdump(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return String(Math.trunc(v));
  if (typeof v === 'string') return jstr(v);
  if (Array.isArray(v)) return `[${v.map(jdump).join(', ')}]`;
  return `{${Object.keys(v).map((k) => `${jstr(k)}: ${jdump(v[k])}`).join(', ')}}`;
}

// ───────────── 值（datatype_json） ─────────────
const nameOf = (tbl, v) => { const e = tbl.find((x) => x[1] === v); return e ? e[0] : null; };
const SYM = { icmp: ICMP_TYPES, icmpv6: ICMP6_TYPES, icmpcode: REJ_CODES.icmp, icmpv6code: REJ_CODES.icmpv6, nfproto: NFPROTOS, pkttype: PKTTYPES, ctstate: CT_STATES, tcpflags: TCP_FLAGS_NFT, ctdir: [['original', 0], ['reply', 1]] };
const bitsOf = (v) => { const out = []; for (let b = 0; b < 32; b++) if ((v >>> b) & 1) out.push((1 << b) >>> 0); return out; };
const popcount = (v) => bitsOf(v).length;
/**
 * 一個值：位址、介面名稱是字串，數字是數字；有名字的常數（symbolic_constant_json）印名字，-n 的時候是數字，表裡沒有的是數字（basetype 的 integer_type_json）。
 * o：{ numeric（-n）, numProto（-p）, serv（-S：(port, proto) → 名稱）, l（欄位：-S 看是 tcp 還是 udp） }
 */
export function valJ(ty, v, o = {}) {
  switch (ty) {
    case 'ip4': case 'ip6': return String(v);
    case 'num': case 'mark': return Number(v);
    // inet_service_type_json：沒有 -S 就是數字
    case 'port': { const p = o.serv && o.l ? o.serv(v, o.l.startsWith('udp') ? 'udp' : 'tcp') : null; return p || Number(v); }
    // inet_protocol_type_json：/etc/protocols 的名字（-p、-n 是數字）
    case 'proto': { if (o.numeric || o.numProto) return Number(v); const e = ETC_PROTO.find((x) => x[1] === v); return e ? e[0] : Number(v); }
    case 'ifname': return String(v);
    // ifindex 沒有 json：印的是 "eth0"（去掉引號），找不到名字的介面是號碼的字串
    case 'ifindex': return String(v).startsWith('#') ? String(v).slice(1) : String(v);
    case 'mac': return String(v).toLowerCase();
    default: {
      const tbl = SYM[ty];
      if (!tbl) return typeof v === 'number' ? v : String(v);
      const n = nameOf(tbl, v);
      return n == null || o.numeric ? Number(v) : n;
    }
  }
}
/** 位元遮罩的值拆成 a | b | c（bitmask_expr_to_binops）：{"|": [{"|": [a, b]}, c]} */
function orJ(ty, v, o) {
  if (popcount(v) <= 1) return valJ(ty, v, o);
  return bitsOf(v).map((b) => valJ(ty, b, o)).reduce((a, b) => ({ '|': [a, b] }));
}
/** binop_tree_to_list：一個是那個值，兩個以上是陣列（list_expr_json） */
const listJ = (ty, v, o) => (popcount(v) <= 1 ? valJ(ty, v, o) : bitsOf(v).map((b) => valJ(ty, b, o)));
const sortKey = (ty, e) => {
  const v = e.t === 'rg' ? e.a : e.v;
  if (ty === 'ip4') return BigInt(parseIp(String(v)) >>> 0);
  if (ty === 'ip6') return parseIp6(String(v)) ?? 0n;
  return BigInt(typeof v === 'number' ? v : 0);
};
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** 右邊：集合（照值排好，和 nft list 一樣）、範圍（range_expr_json：一定是數字、不換服務名稱）、前綴 */
export function rhsJ(ty, r, o = {}) {
  if (r.t === 'set') {
    const e = [...r.e].sort((a, b) => cmp(sortKey(ty, a), sortKey(ty, b)));
    return { set: e.map((x) => (BITMASK.has(ty) && x.t === 'v' ? orJ(ty, x.v, o) : rhsJ(ty, x, o))) };
  }
  if (r.t === 'rg') { const n = { ...o, numProto: true, serv: null }; return { range: [valJ(ty, r.a, n), valJ(ty, r.b, n)] }; }
  if (r.t === 'pfx') return { prefix: { addr: String(r.v), len: r.n } };
  return valJ(ty, r.v, o);
}
/** 左邊：payload（{"protocol", "field"}）、meta、ct */
export function lhsJ(l) {
  const [a, b] = String(l).split(' ');
  if (a === 'meta') return { meta: { key: b } };
  if (a === 'ct') return { ct: { key: b } };
  return { payload: { protocol: a, field: b } };
}
const M = (op, left, right) => ({ match: { op, left, right } });
const FULL = { ctstate: 0xffffffff, tcpflags: 0xff };
/**
 * 位元遮罩的比對（和 nftrule.js 的 flagText 一樣的分法）：
 *   (x & v) != 0 → op "in"、(x & v) == 0 → op "!"（右邊是 binop_tree_to_list 的陣列）；(x & m) == v → flagcmp：{"&": [x, [m…]]} == [v…]；
 *   一個位元、值等於遮罩 → {"&": [x, m]} == v；沒有遮罩：payload 的值不拆（tcp flags == 18）、ct 的值拆成 a | b
 */
function flagJ(s, L, f, o) {
  const ty = f.ty, op = s.op || '==';
  let mask = s.mask;
  if (mask != null && mask >>> 0 === FULL[ty] >>> 0) mask = null;
  if (mask == null) {
    if (s.r.t === 'set') return M(op, L, rhsJ(ty, s.r, o));
    return M(op, L, f.base ? valJ(ty, s.r.v, o) : orJ(ty, s.r.v, o));
  }
  if (s.r.t !== 'v' || (op !== '==' && op !== '!=')) return M(op, { '&': [L, orJ(ty, mask, o)] }, s.r.t === 'v' ? orJ(ty, s.r.v, o) : rhsJ(ty, s.r, o));
  const v = s.r.v;
  if (v === 0) return M(op === '==' ? '!' : 'in', L, listJ(ty, mask, o));
  if (popcount(mask) <= 1 && v === mask) return M(op, { '&': [L, valJ(ty, mask, o)] }, valJ(ty, v, o));
  return M(op, { '&': [L, listJ(ty, mask, o)] }, listJ(ty, v, o));
}
function matchJ(s, l, o) {
  const f = FIELDS[s.l] || { ty: 'num' }, oo = { ...o, l }, L = lhsJ(l);
  if (BITMASK.has(f.ty)) return flagJ(s, L, f, oo);
  const op = s.op || '==';
  return M(op, s.mask != null ? { '&': [L, valJ(f.ty, s.mask, oo)] } : L, rhsJ(f.ty, s.r, oo));
}

// ───────────── statement ─────────────
/** get_rate：可以整除 1024 就換成 kbytes、mbytes */
function rateJ(n) {
  const u = ['bytes', 'kbytes', 'mbytes'];
  if (!n) return [0, 'bytes'];
  let i = 0;
  while (i < u.length - 1 && n % 1024 === 0) { n /= 1024; i++; }
  return [n, u[i]];
}
/** 一個或多個：一個就是那個字串，多個是陣列（log 的 flags、NAT 的 flags） */
const oneOrMany = (a) => (a.length > 1 ? a : a[0]);
function logJ(s) {
  const r = {};
  if (s.prefix != null) r.prefix = s.prefix;
  if (s.group != null) r.group = s.group;
  if (s.snaplen != null) r.snaplen = s.snaplen;
  if (s.qthreshold != null) r['queue-threshold'] = s.qthreshold;
  if (s.level != null && s.level !== 4) r.level = LOG_LEVELS[s.level];
  const f = s.flags || 0, fl = [];
  if ((f & 0x2f) === 0x2f) fl.push('all');
  else {
    if (f & 1) fl.push('tcp sequence');
    if (f & 2) fl.push('tcp options');
    if (f & 4) fl.push('ip options');
    if (f & 8) fl.push('skuid');
    if (f & 32) fl.push('ether');
  }
  if (fl.length) r.flags = oneOrMany(fl);
  return { log: Object.keys(r).length ? r : null };
}
function limitJ(s) {
  const r = {};
  if (s.bytes) { const [rate, ru] = rateJ(s.rate), [burst, bu] = rateJ(s.burst || 0); Object.assign(r, { rate, burst, per: LIMIT_UNITS[s.unit] || 'error' }); if (s.over) r.inv = true; r.rate_unit = ru; r.burst_unit = bu; }
  else { Object.assign(r, { rate: s.rate, burst: s.burst, per: LIMIT_UNITS[s.unit] || 'error' }); if (s.over) r.inv = true; }
  return { limit: r };
}
const codeJ = (tbl, c, o) => { if (typeof c === 'number') return c; const e = tbl.find((x) => x[0] === c); return o.numeric && e ? e[1] : c; };
function rejectJ(s, o, it) {
  if (s.type === 'tcp reset') return { reject: { type: 'tcp reset' } };
  if (s.type === 'icmpx') return { reject: { type: 'icmpx', expr: codeJ(REJ_CODES.icmpx, s.code || 'port-unreachable', o) } };
  // NFT_REJECT_ICMP_UNREACH：icmp 還是 icmpv6 看表的家族（inet 表看前面的 meta nfproto）；看不出來的什麼都不印
  const rf = it ? it.rf : o.fam === 'ip' || o.fam === 'ip6' ? o.fam : null;
  if (rf === 'ip') return { reject: { type: 'icmp', expr: codeJ(REJ_CODES.icmp, s.code || 'port-unreachable', o) } };
  if (rf === 'ip6') return { reject: { type: 'icmpv6', expr: codeJ(REJ_CODES.icmpv6, s.code || 'port-unreachable', o) } };
  return { reject: null };
}
function natJ(s, o) {
  const r = {};
  const af = s.afam || s.fam;
  // netlink_parse_nat：只有 inet 表的 snat / dnat 記得位址的家族；masquerade、redirect 沒有
  if (o.fam === 'inet' && (s.t === 'snat' || s.t === 'dnat') && af) r.family = af;
  if (s.addr != null) { const a = String(s.addr).split('-'); r.addr = a.length > 1 ? { range: a } : a[0]; }
  if (s.port != null) { const p = String(s.port).split('-').map(Number); r.port = p.length > 1 ? { range: p } : p[0]; }
  const fl = natFlags(s.flags || []);
  if (fl.length) r.flags = oneOrMany(fl);
  return { [s.t]: Object.keys(r).length ? r : null };
}
/** 一個 statement 的 JSON（stmt_print_json）。o.cnt：counter 的 { p, b } */
export function stmtJ(s, o = {}, it = null) {
  switch (s.k) {
    case 'm': return matchJ(s, it ? it.l : s.l, o);
    case 'counter': { if (o.stateless) return { counter: null }; const c = o.cnt || { p: 0, b: 0 }; return { counter: { packets: c.p, bytes: c.b } }; }
    case 'log': return logJ(s);
    case 'limit': return limitJ(s);
    case 'v': return s.c != null ? { [s.v]: { target: s.c } } : { [s.v]: null };
    case 'reject': return rejectJ(s, o, it);
    case 'nat': return natJ(s, o);
    case 'notrack': return { notrack: null };
    case 'xt':
      // iptables 的 -f 存的是 payload 比對（ip frag-off & 0x1fff != 0），不是 xt
      if (s.raw) return M(/==/.test(s.text) ? '==' : '!=', { '&': [{ payload: { protocol: 'ip', field: 'frag-off' } }, 8191] }, 0);
      return { xt: { type: s.type || 'match', name: s.xt } };
    default: return null;
  }
}

// ───────────── 表、鏈、規則 ─────────────
export function tableJson(fam, name, t) {
  const r = { family: fam, name, handle: t.h };
  if (t.dormant) r.flags = 'dormant';
  if (t.cm != null) r.comment = t.cm;
  return { table: r };
}
/** chain_print_json：base chain 多了 type、hook、prio（數字）、policy */
export function chainJson(fam, tname, ch) {
  const r = { family: fam, table: tname, name: ch.name, handle: ch.h };
  if (ch.cm != null) r.comment = ch.cm;
  const b = baseOf(tname, ch);
  if (b) Object.assign(r, { type: b.type, hook: b.hook.toLowerCase(), prio: b.prio, policy: ch.policy === 'DROP' ? 'drop' : 'accept' });
  return { chain: r };
}
/**
 * rule_print_json。rr 是核心形式的規則 { h, n, cm }（iptables 的規則先用 iptRuleN 換好）；
 * o：{ numeric, numProto, stateless, serv, cntOf(stmt) }
 */
export function ruleJson(fam, tname, chname, rr, o = {}) {
  const r = { family: fam, table: tname, chain: chname, handle: rr.h };
  if (rr.cm != null) r.comment = rr.cm;
  const ex = listForm(rr, fam).filter((it) => !it.dead).map((it) => stmtJ(it.s, { ...o, fam, cnt: it.s.k === 'counter' && o.cntOf ? o.cntOf(it.s) : null }, it));
  if (ex.length) r.expr = ex;
  return { rule: r };
}
/** 一個 list 指令印的那一行 */
export const listLine = (items) => jdump({ nftables: [METAINFO, ...items] });
/** -e 的回顯（json_print_echo） */
export const echoLine = (items) => jdump({ nftables: items });
