// nft（nftables 1.0.9）寫進核心的規則：一條規則是一串 statement，核心照順序一個一個做（比對不符合就停，換下一條規則）。
//
// 規則 = { h（handle）, n: [statement…], cm（comment，nft 存在規則的 udata 裡） }。statement（k 是種類）：
//   比對   { k: 'm', l: 欄位（FIELDS 的名字：'ip saddr'、'tcp dport'、'meta l4proto'、'ct state'…）, op: '==' | '!=' | '<' | '>' | '<=' | '>=', r: 值, mask }
//          核心存的樣子：mask 有的話先 & mask 再比（tcp flags syn 存成 (tcp flags & syn) != 0、tcp flags ! syn 是 == 0、syn / syn,ack 是 (& syn,ack) == syn）
//          值：{ t: 'v', v }（一個值：數字、位址字串、介面名稱，'eth*' 是開頭相同的都算）、{ t: 'pfx', v: '10.0.0.0', n: 8 }、{ t: 'rg', a, b }、{ t: 'set', e: [值…] }（集合：其中一個完全相等）
//          ct state 這種位元遮罩的值是數字（established|related = 6）
//          nft 自己加的相依比對（tcp dport 前面的 meta l4proto tcp …）也是比對，在規則裡真的存在；nft list 印的時候才拿掉（listForm）
//   counter { k: 'counter' }（封包數、位元組數跟著 statement 物件，和 iptables 的計數器一樣不存檔）
//   log     { k: 'log', prefix, level（0–7、8 是 audit；沒有 = warn）, group, snaplen, qthreshold, flags（LOG_F 的位元，all = 0x2f） }
//   limit   { k: 'limit', rate, unit（秒數：1、60、3600、86400、604800）, burst, over, bytes（true：每秒幾個位元組） }
//   判決    { k: 'v', v: 'accept' | 'drop' | 'continue' | 'return' | 'queue' | 'jump' | 'goto', c（jump / goto 的鏈） }
//   reject  { k: 'reject', type: 'tcp reset' | 'icmp' | 'icmpv6' | 'icmpx', code（名稱，沒有名字的是數字） }
//   NAT     { k: 'nat', t: 'snat' | 'dnat' | 'masquerade' | 'redirect', afam（位址的家族：ip / ip6）, addr（'1.2.3.4'、'1.2.3.4-1.2.3.10'）, port（80、'1000-2000'）, flags: ['random', 'fully-random', 'persistent'] }
//   notrack { k: 'notrack' }
// 比對的欄位封包上沒有（ip saddr 碰到 IPv6 的封包、tcp dport 碰到 UDP）就是不符合：nft 自動加的相依條件（meta nfproto ipv4、meta l4proto tcp）就是這個意思。
import { parseIp } from './ip.js';
import { parseIp6 } from './ip6.js';

/** 連線追蹤的狀態（NF_CT_STATE_BIT）：nft list 照位元從小到大印 */
export const CT_STATES = [['invalid', 1], ['established', 2], ['related', 4], ['new', 8], ['untracked', 64]];
const CT_BIT = { INVALID: 1, ESTABLISHED: 2, RELATED: 4, NEW: 8, UNTRACKED: 64 };
/** TCP 旗標（tcp_flag_type）：nft list 照位元從小到大印 */
export const TCP_FLAGS_NFT = [['fin', 1], ['syn', 2], ['rst', 4], ['psh', 8], ['ack', 16], ['urg', 32], ['ecn', 64], ['cwr', 128]];
/** ICMP type 的名字（src/proto.c 的 icmp_type_tbl） */
export const ICMP_TYPES = [['echo-reply', 0], ['destination-unreachable', 3], ['source-quench', 4], ['redirect', 5], ['echo-request', 8], ['router-advertisement', 9], ['router-solicitation', 10],
  ['time-exceeded', 11], ['parameter-problem', 12], ['timestamp-request', 13], ['timestamp-reply', 14], ['info-request', 15], ['info-reply', 16], ['address-mask-request', 17], ['address-mask-reply', 18]];
/** ICMPv6 type 的名字（icmp6_type_tbl：同一個號碼有兩個名字的，印的是第一個） */
export const ICMP6_TYPES = [['destination-unreachable', 1], ['packet-too-big', 2], ['time-exceeded', 3], ['parameter-problem', 4], ['echo-request', 128], ['echo-reply', 129],
  ['mld-listener-query', 130], ['mld-listener-report', 131], ['mld-listener-done', 132], ['mld-listener-reduction', 132], ['nd-router-solicit', 133], ['nd-router-advert', 134],
  ['nd-neighbor-solicit', 135], ['nd-neighbor-advert', 136], ['nd-redirect', 137], ['router-renumbering', 138], ['ind-neighbor-solicit', 141], ['ind-neighbor-advert', 142], ['mld2-listener-report', 143]];
/** meta pkttype（pkttype_type_tbl：unicast 是舊的寫法，印出來是 host） */
export const PKTTYPES = [['host', 0], ['unicast', 0], ['broadcast', 1], ['multicast', 2], ['other', 3]];
export const NFPROTOS = [['ipv4', 2], ['ipv6', 10]];
/** reject 的 code（icmp_code_tbl、icmpv6_code_tbl、icmpx_code_tbl） */
export const REJ_CODES = {
  icmp: [['net-unreachable', 0], ['host-unreachable', 1], ['prot-unreachable', 2], ['port-unreachable', 3], ['net-prohibited', 9], ['host-prohibited', 10], ['admin-prohibited', 13], ['frag-needed', 4]],
  icmpv6: [['no-route', 0], ['admin-prohibited', 1], ['addr-unreachable', 3], ['port-unreachable', 4], ['policy-fail', 5], ['reject-route', 6]],
  icmpx: [['port-unreachable', 1], ['admin-prohibited', 3], ['no-route', 0], ['host-unreachable', 2]],
};
/** reject 送什麼，換成引擎認得的 iptables 名字（--reject-with） */
const REJ4 = { 'net-unreachable': 'icmp-net-unreachable', 'host-unreachable': 'icmp-host-unreachable', 'prot-unreachable': 'icmp-proto-unreachable', 'port-unreachable': 'icmp-port-unreachable',
  'net-prohibited': 'icmp-net-prohibited', 'host-prohibited': 'icmp-host-prohibited', 'admin-prohibited': 'icmp-admin-prohibited', 'frag-needed': 'icmp-frag-needed' };
const REJ6 = { 'no-route': 'icmp6-no-route', 'admin-prohibited': 'icmp6-adm-prohibited', 'addr-unreachable': 'icmp6-addr-unreachable', 'port-unreachable': 'icmp6-port-unreachable',
  'policy-fail': 'icmp6-policy-fail', 'reject-route': 'icmp6-reject-route' };
const REJX = { 'port-unreachable': ['port-unreachable', 'port-unreachable'], 'admin-prohibited': ['admin-prohibited', 'admin-prohibited'], 'no-route': ['net-unreachable', 'no-route'], 'host-unreachable': ['host-unreachable', 'addr-unreachable'] };
export function rejectWith(s, v6) {
  if (s.type === 'tcp reset') return 'tcp-reset';
  if (s.type === 'icmpv6') return REJ6[s.code] || 'icmp6-port-unreachable';
  if (s.type === 'icmp') return REJ4[s.code] || 'icmp-port-unreachable';
  const [a, b] = REJX[s.code || 'port-unreachable'] || REJX['port-unreachable'];
  return v6 ? REJ6[b] : REJ4[a];
}

/** /etc/protocols（netbase 6.4）：[名稱, 號碼, 別名…]（getprotobyname 名稱與別名都認、大小寫要一樣；getprotobynumber 回傳名稱） */
export const ETC_PROTO = [['ip', 0, 'IP'], ['hopopt', 0, 'HOPOPT'], ['icmp', 1, 'ICMP'], ['igmp', 2, 'IGMP'], ['ggp', 3, 'GGP'], ['ipencap', 4, 'IP-ENCAP'], ['st', 5, 'ST'], ['tcp', 6, 'TCP'], ['egp', 8, 'EGP'], ['igp', 9, 'IGP'], ['pup', 12, 'PUP'], ['udp', 17, 'UDP'], ['hmp', 20, 'HMP'], ['xns-idp', 22, 'XNS-IDP'], ['rdp', 27, 'RDP'], ['iso-tp4', 29, 'ISO-TP4'], ['dccp', 33, 'DCCP'], ['xtp', 36, 'XTP'], ['ddp', 37, 'DDP'], ['idpr-cmtp', 38, 'IDPR-CMTP'], ['ipv6', 41, 'IPv6'], ['ipv6-route', 43, 'IPv6-Route'], ['ipv6-frag', 44, 'IPv6-Frag'], ['idrp', 45, 'IDRP'], ['rsvp', 46, 'RSVP'], ['gre', 47, 'GRE'], ['esp', 50, 'IPSEC-ESP'], ['ah', 51, 'IPSEC-AH'], ['skip', 57, 'SKIP'], ['ipv6-icmp', 58, 'IPv6-ICMP'], ['ipv6-nonxt', 59, 'IPv6-NoNxt'], ['ipv6-opts', 60, 'IPv6-Opts'], ['rspf', 73, 'RSPF', 'CPHB'], ['vmtp', 81, 'VMTP'], ['eigrp', 88, 'EIGRP'], ['ospf', 89, 'OSPFIGP'], ['ax.25', 93, 'AX.25'], ['ipip', 94, 'IPIP'], ['etherip', 97, 'ETHERIP'], ['encap', 98, 'ENCAP'], ['pim', 103, 'PIM'], ['ipcomp', 108, 'IPCOMP'], ['vrrp', 112, 'VRRP'], ['l2tp', 115, 'L2TP'], ['isis', 124, 'ISIS'], ['sctp', 132, 'SCTP'], ['fc', 133, 'FC'], ['mobility-header', 135, 'Mobility-Header'], ['udplite', 136, 'UDPLite'], ['mpls-in-ip', 137, 'MPLS-in-IP'], ['manet', 138], ['hip', 139, 'HIP'], ['shim6', 140, 'Shim6'], ['wesp', 141, 'WESP'], ['rohc', 142, 'ROHC'], ['ethernet', 143, 'Ethernet']];
const TH = [6, 17, 33, 132, 136];
/**
 * 規則上的欄位：ty 是值的種類（印的時候、比對的時候用），get(F) 從封包的樣子（netfilter.js 的 factsOf）拿值，沒有這個標頭是 undefined。
 * base：payload 在哪一層（1 鏈結層、2 網路層、3 傳輸層）、desc 是哪一個協定（th 沒有協定：raw）；mb：meta 的 base（nfproto 是 1、l4proto 是 2）；
 * key：這個欄位是上一層協定的號碼（EXPR_F_PROTOCOL：ip protocol、ip6 nexthdr、meta l4proto、meta nfproto）
 */
export const FIELDS = {
  'ip saddr': { ty: 'ip4', base: 2, desc: 'ip', get: (F) => (F.v6 ? undefined : F.src) },
  'ip daddr': { ty: 'ip4', base: 2, desc: 'ip', get: (F) => (F.v6 ? undefined : F.dst) },
  'ip protocol': { ty: 'proto', base: 2, desc: 'ip', key: true, get: (F) => (F.v6 ? undefined : F.pnum) },
  'ip ttl': { ty: 'num', base: 2, desc: 'ip', get: (F) => (F.v6 ? undefined : F.ttl) },
  'ip length': { ty: 'num', base: 2, desc: 'ip', get: (F) => (F.v6 ? undefined : F.len) },
  'ip6 saddr': { ty: 'ip6', base: 2, desc: 'ip6', get: (F) => (F.v6 ? F.src : undefined) },
  'ip6 daddr': { ty: 'ip6', base: 2, desc: 'ip6', get: (F) => (F.v6 ? F.dst : undefined) },
  'ip6 nexthdr': { ty: 'proto', base: 2, desc: 'ip6', key: true, get: (F) => (F.v6 ? F.pnum : undefined) },
  'ip6 hoplimit': { ty: 'num', base: 2, desc: 'ip6', get: (F) => (F.v6 ? F.ttl : undefined) },
  'tcp sport': { ty: 'port', base: 3, desc: 'tcp', get: (F) => (F.pnum === 6 ? F.sport : undefined) },
  'tcp dport': { ty: 'port', base: 3, desc: 'tcp', get: (F) => (F.pnum === 6 ? F.dport : undefined) },
  'tcp flags': { ty: 'tcpflags', base: 3, desc: 'tcp', get: (F) => (F.pnum === 6 ? F.tf : undefined) },
  'udp sport': { ty: 'port', base: 3, desc: 'udp', get: (F) => (F.pnum === 17 ? F.sport : undefined) },
  'udp dport': { ty: 'port', base: 3, desc: 'udp', get: (F) => (F.pnum === 17 ? F.dport : undefined) },
  'th sport': { ty: 'port', base: 3, raw: true, get: (F) => (TH.includes(F.pnum) ? F.sport : undefined) },
  'th dport': { ty: 'port', base: 3, raw: true, get: (F) => (TH.includes(F.pnum) ? F.dport : undefined) },
  'icmp type': { ty: 'icmp', base: 3, desc: 'icmp', get: (F) => (!F.v6 && F.pnum === 1 ? F.ic.t : undefined) },
  'icmp code': { ty: 'icmpcode', base: 3, desc: 'icmp', get: (F) => (!F.v6 && F.pnum === 1 ? F.ic.c : undefined) },
  'icmpv6 type': { ty: 'icmpv6', base: 3, desc: 'icmpv6', get: (F) => (F.v6 && F.pnum === 58 ? F.ic.t : undefined) },
  'icmpv6 code': { ty: 'icmpv6code', base: 3, desc: 'icmpv6', get: (F) => (F.v6 && F.pnum === 58 ? F.ic.c : undefined) },
  'ether saddr': { ty: 'mac', base: 1, desc: 'ether', get: (F) => (F.smac ? String(F.smac).toLowerCase() : undefined) },
  'ether daddr': { ty: 'mac', base: 1, desc: 'ether', get: (F) => (F.dmac ? String(F.dmac).toLowerCase() : undefined) },
  'meta l4proto': { ty: 'proto', mb: 2, key: true, get: (F) => F.pnum },
  'meta nfproto': { ty: 'nfproto', mb: 1, key: true, get: (F) => (F.v6 ? 10 : 2) },
  // 沒有這個介面（OUTPUT 的封包沒有進來的介面）：iifname 是空字串、iif 是 0（核心的 nft_meta_store_ifname / ifindex），什麼名字都對不到
  'meta iifname': { ty: 'ifname', get: (F) => F.in || '' },
  'meta oifname': { ty: 'ifname', get: (F) => F.out || '' },
  'meta iif': { ty: 'ifindex', get: (F) => F.in || '' },
  'meta oif': { ty: 'ifindex', get: (F) => F.out || '' },
  'meta length': { ty: 'num', get: (F) => F.len },
  'meta pkttype': { ty: 'pkttype', get: (F) => (F.dtype === 'BROADCAST' ? 1 : F.dtype === 'MULTICAST' ? 2 : F.dtype === 'LOCAL' ? 0 : F.in ? 3 : 0) },
  'meta mark': { ty: 'mark', get: () => 0 }, // 模擬裡的封包都沒有 mark
  'ct state': { ty: 'ctstate', get: (F) => CT_BIT[F.ct] || 0 },
  'ct direction': { ty: 'ctdir', get: (F) => (F.pkt && F.pkt.reply ? 1 : 0) },
};
/** 位元遮罩的種類（basetype 是 bitmask）：寫 tcp flags syn 的意思是「有這個位元」，核心存的是 (tcp flags & syn) != 0 */
export const BITMASK = new Set(['ctstate', 'tcpflags']);
const FULL = { ctstate: 0xffffffff, tcpflags: 0xff };

const ADDR = new Map();
function addrNum(ty, s) {
  const k = ty + s;
  if (!ADDR.has(k)) ADDR.set(k, ty === 'ip6' ? parseIp6(String(s)) : ty === 'ip4' ? parseIp(String(s)) : s);
  return ADDR.get(k);
}
function prefixHit(ty, x, r) {
  const a = addrNum(ty, r.v);
  if (a == null) return false;
  if (ty === 'ip6') { if (r.n === 0) return true; const sh = BigInt(128 - r.n); return (x >> sh) === (a >> sh); }
  if (r.n === 0) return true;
  const m = (0xffffffff << (32 - r.n)) >>> 0;
  return ((x & m) >>> 0) === ((a & m) >>> 0);
}
const ord = (ty, v) => (ty === 'ip4' || ty === 'ip6' ? addrNum(ty, v) : v);
/** 介面名稱：最後是 *（前面不是 \）的是開頭相同的都算（string_type_parse 把它變成前綴），\* 是真的星號 */
function ifHit(x, v) {
  const s = String(v);
  if (s.endsWith('*') && !s.endsWith('\\*')) return String(x).startsWith(s.slice(0, -1));
  return x === (s.endsWith('\\*') ? s.slice(0, -2) + '*' : s);
}
/** 一個值有沒有對到（集合是其中一個對到）：核心的 cmp eq / range / lookup 都是完全相等 */
function hit(ty, x, r) {
  if (r.t === 'set') return r.e.some((e) => hit(ty, x, e));
  if (r.t === 'rg') { const a = ord(ty, r.a), b = ord(ty, r.b); return a != null && b != null && x >= a && x <= b; }
  if (r.t === 'pfx') return prefixHit(ty, x, r);
  if (ty === 'ifname') return ifHit(x, r.v);
  return x === ord(ty, r.v);
}
/** 比對：欄位沒有（封包沒有這個標頭）就是不符合，不管是 == 還是 !=（nft_payload 的 NFT_BREAK） */
export function matchOk(s, F) {
  const f = FIELDS[s.l];
  if (!f) return false;
  let x = f.get(F);
  if (x === undefined || x === null) return false;
  if (s.mask != null) x = (x & s.mask) >>> 0;
  const op = s.op || '==';
  if (op === '<' || op === '>' || op === '<=' || op === '>=') {
    const v = ord(f.ty, s.r.v);
    return op === '<' ? x < v : op === '>' ? x > v : op === '<=' ? x <= v : x >= v;
  }
  const y = hit(f.ty, x, s.r);
  return op === '!=' ? !y : y;
}

/**
 * 走一條規則。io：{ bump(stmt, len), log(stmt), limit(stmt) → 這一次有沒有過, len }。
 * 回傳 null（有一個比對不符合，或走完了都沒有判決：換下一條規則）或 { v: 'ACCEPT' | 'DROP' | 'REJECT' | 'RETURN' | 'QUEUE' | 'JUMP' | 'GOTO' | 'NAT', c, x, s（做決定的那個 statement） }
 */
export function nftRun(rule, F, io) {
  for (const s of rule.n) {
    switch (s.k) {
      case 'm': if (!matchOk(s, F)) return null; break;
      case 'counter': io.bump(s); break;
      case 'log': io.log(s); break;
      case 'limit': if (io.limit(s) === !!s.over) return null; break;
      case 'notrack': break;
      case 'v':
        if (s.v === 'continue') break;
        return { v: s.v.toUpperCase(), c: s.c, s };
      case 'reject': return { v: 'REJECT', x: { with: rejectWith(s, F.v6) }, s };
      case 'nat': return { v: 'NAT', nat: s.t === 'dnat' ? 'DNAT' : s.t === 'snat' ? 'SNAT' : s.t === 'masquerade' ? 'MASQUERADE' : 'REDIRECT', x: { to: s.addr != null ? (s.port != null && String(s.addr).includes(':') ? `[${s.addr}]:${s.port}` : `${s.addr}${s.port != null ? ':' + s.port : ''}`) : s.port != null ? `:${s.port}` : null, port: s.port }, s };
      default: break;
    }
  }
  return null;
}

// ───────────── nft list：核心的規則 → 印出來的樣子（src/netlink_delinearize.c 的 rule_parse_postprocess） ─────────────
const NET_OF = { 2: 'ip', 10: 'ip6' };
const L4_OF = { 1: 'icmp', 2: 'igmp', 6: 'tcp', 17: 'udp', 33: 'dccp', 47: 'gre', 50: 'esp', 51: 'ah', 58: 'icmpv6', 108: 'comp', 132: 'sctp', 136: 'udplite' };
/** th sport / dport 在傳輸層已知的時候（payload_expr_complete）：tcp、udp …的同一個位置；ICMP 的第 2、3 個位元組是 checksum */
function rawName(l, p) {
  if (['tcp', 'udp', 'udplite', 'dccp', 'sctp'].includes(p)) return l.replace(/^th /, `${p} `);
  if ((p === 'icmp' || p === 'icmpv6') && l === 'th dport') return `${p} checksum`;
  return l;
}
/** payload_may_dependency_kill：上一層的欄位能不能代表這個相依的比對（inet 表裡 ip protocol、ip6 nexthdr 這種要留著：它還限制了是 IPv4 / IPv6） */
function payloadMayKill(dep, pf, fam) {
  const df = FIELDS[dep.l] || {};
  if (fam === 'inet') {
    if (df.base === 2 && (df.desc === 'ip' || df.desc === 'ip6') && pf.base === 3) return false;
    if (df.base && (dep.op || '==') === '==' && pf.base === df.base) { if (pf.key) return false; if (pf.base === 1) return true; }
  }
  return true;
}
/** meta_may_dependency_kill：inet 表的 meta nfproto 只有在 meta l4proto 是 icmp（配 ipv4）、icmpv6（配 ipv6）的時候才多餘 */
function metaMayKill(dep, s, fam) {
  if (dep.l !== 'meta nfproto' || dep.r.t !== 'v') return true;
  const nfp = dep.r.v;
  if (fam === 'ip') return nfp === 2;
  if (fam === 'ip6') return nfp === 10;
  if (fam !== 'inet') return true;
  if (s.l !== 'meta l4proto') return true;
  const l4 = s.r.v;
  if (l4 !== 1 && l4 !== 58) return false;
  return !((nfp === 2 && l4 === 58) || (nfp === 10 && l4 === 1));
}
/**
 * 一條規則 nft list 印的時候：nft 自己加的相依比對（meta l4proto tcp、meta nfproto ipv4）被上一層的欄位代表就不印、th 照前後文改名字、reject 照網路層印 icmp / icmpv6。
 * 回傳 [{ s（核心的 statement）, l（印的欄位名字）, rf（reject 印的家族）, verbose（inet 表的 reject 一定寫出 with icmp …）, dead（不印） }]
 * 相依的比對在中間隔了 counter、log 這種 statement 就不會被拿掉（rule_maybe_reset_payload_deps）：nft 真的會把它印出來
 */
export function listForm(rule, fam) {
  const items = rule.n.map((s) => ({ s, l: s.l }));
  let pd = [];
  const pctx = [null, fam === 'inet' ? 'inet' : null, fam === 'ip' || fam === 'ip6' ? fam : null, null];
  const release = (b) => { if (pd[b] != null) { pd[b].dead = true; pd[b] = null; } };
  for (const it of items) {
    const s = it.s;
    if (s.k !== 'm') {
      if (s.k === 'reject') {
        if (fam === 'ip' || fam === 'ip6') { it.rf = fam; if (s.type === 'tcp reset') release(3); }
        else if (s.type !== 'icmpx') { it.verbose = true; it.rf = pctx[2] === 'ip' || pctx[2] === 'ip6' ? pctx[2] : null; release(2); }
      }
      pd = [];
      continue;
    }
    const f = FIELDS[s.l] || {};
    const single = s.r.t === 'v' && s.mask == null, eq = (s.op || '==') === '==';
    if (f.base) {
      if (f.raw && pctx[3]) it.l = rawName(s.l, pctx[3]);
      const pf = FIELDS[it.l] || f, base = f.base;
      if (single && eq && f.key) pctx[base + 1] = L4_OF[s.r.v] || 'unknown';
      if (pd[base] && payloadMayKill(pd[base].s, pf, fam)) release(base);
      if (single && eq && f.key) pd[base + 1] = it;
    } else if (f.mb && single && eq) {
      if (s.l === 'meta l4proto') pctx[3] = L4_OF[s.r.v] || 'unknown';
      else if (s.l === 'meta nfproto' && fam === 'inet') pctx[2] = NET_OF[s.r.v] || 'unknown';
      if (f.mb === 2 && pd[2] && metaMayKill(pd[2].s, s, fam)) release(2);
      pd[f.mb + 1] = it;
    }
  }
  return items;
}

const nameOf = (tbl, v) => { const e = tbl.find((x) => x[1] === v); return e ? e[0] : null; };
const protoName = (n) => { const e = ETC_PROTO.find((x) => x[1] === n); return e ? e[0] : String(n); };
const hex = (v) => `0x${(v >>> 0).toString(16)}`;
const bitsOf = (v) => { const out = []; for (let b = 0; b < 32; b++) if ((v >>> b) & 1) out.push((1 << b) >>> 0); return out; };
const popcount = (v) => bitsOf(v).length;
/**
 * 一個值印出來的樣子。o：{ numeric（-n：名字都換成數字）, numProto（-p）, serv（-S：(port, proto) → 名稱）, l（欄位名稱：-S 的時候看是 tcp 還是 udp） }
 * 位元遮罩的值：剛好是一個名字就印名字，不然是十六進位（symbolic_constant_print → integer_type_print 的 0x%Zx）
 */
export function valText(ty, v, o = {}) {
  switch (ty) {
    case 'ip4': case 'ip6': case 'num': return String(v);
    case 'port': { const p = o.serv && o.l ? o.serv(v, o.l.startsWith('udp') ? 'udp' : 'tcp') : null; return p || String(v); }
    case 'proto': return o.numeric || o.numProto ? String(v) : protoName(v);
    case 'icmp': return o.numeric ? String(v) : nameOf(ICMP_TYPES, v) ?? String(v);
    case 'icmpv6': return o.numeric ? String(v) : nameOf(ICMP6_TYPES, v) ?? String(v);
    case 'icmpcode': return o.numeric ? String(v) : nameOf(REJ_CODES.icmp, v) ?? String(v);
    case 'icmpv6code': return o.numeric ? String(v) : nameOf(REJ_CODES.icmpv6, v) ?? String(v);
    case 'nfproto': return o.numeric ? String(v) : nameOf(NFPROTOS, v) ?? String(v);
    case 'pkttype': return o.numeric ? String(v) : nameOf(PKTTYPES, v) ?? String(v);
    case 'ctstate': return o.numeric ? hex(v) : nameOf(CT_STATES, v) ?? hex(v);
    case 'tcpflags': return o.numeric ? hex(v) : nameOf(TCP_FLAGS_NFT, v) ?? hex(v);
    case 'ctdir': return o.numeric ? String(v) : v ? 'reply' : 'original';
    case 'mark': return `0x${(v >>> 0).toString(16).padStart(8, '0')}`;
    case 'ifname': return `"${v}"`;
    case 'ifindex': return String(v).startsWith('#') ? String(v).slice(1) : `"${v}"`;
    case 'mac': return String(v).toLowerCase();
    default: return String(v);
  }
}
const sortKey = (ty, e) => { const v = e.t === 'rg' ? e.a : e.v; return ty === 'ip4' || ty === 'ip6' ? addrNum(ty, v) ?? 0 : typeof v === 'number' ? v : 0; };
/** 位元遮罩的值拆成一個一個位元（bitmask_expr_to_binops）：a | b | c */
const orText = (ty, v, o) => (popcount(v) <= 1 ? valText(ty, v, o) : bitsOf(v).map((b) => valText(ty, b, o)).join(' | '));
/** binop_tree_to_list：a,b,c */
const listText = (ty, v, o) => (popcount(v) <= 1 ? valText(ty, v, o) : bitsOf(v).map((b) => valText(ty, b, o)).join(','));
/** 右邊的值：集合照值從小到大（list_expr_sort / interval_map_decompose）、範圍一定是數字（a-b）、前綴 addr/len */
export function rhsText(ty, r, o = {}) {
  if (r.t === 'set') {
    const e = [...r.e].sort((a, b) => (sortKey(ty, a) < sortKey(ty, b) ? -1 : sortKey(ty, a) > sortKey(ty, b) ? 1 : 0));
    return `{ ${e.map((x) => (BITMASK.has(ty) && x.t === 'v' ? orText(ty, x.v, o) : rhsText(ty, x, o))).join(', ')} }`;
  }
  if (r.t === 'rg') { const n = { ...o, numeric: true, serv: null }; return `${valText(ty, r.a, n)}-${valText(ty, r.b, n)}`; }
  if (r.t === 'pfx') return `${r.v}/${r.n}`;
  return valText(ty, r.v, o);
}
/** 欄位的名字：iifname、oifname 這幾個 meta 不印 meta（meta_expr_print） */
export const lhsText = (l) => (/^meta (iifname|oifname|iif|oif|iifgroup|oifgroup)$/.test(l) ? l.slice(5) : l);
/**
 * 位元遮罩的比對印出來的樣子（relational_binop_postprocess、flagcmp_expr_print、binop_expr_print 的 must_print_eq_op）：
 *   (x & v) != 0 → tcp flags syn,ack；(x & v) == 0 → tcp flags ! syn,ack；(x & m) == v → tcp flags syn / fin,syn,rst,ack；
 *   (x & syn) == syn（一個位元、值等於遮罩）→ 照原樣 tcp flags & syn == syn；
 *   沒有遮罩：tcp flags == 0x12（payload 的值不拆開）、ct state established | related（ct 的值拆成一個一個位元，== 不印）
 */
function flagText(s, L, f, o) {
  const ty = f.ty, op = s.op || '==';
  let mask = s.mask;
  if (mask != null && mask >>> 0 === FULL[ty] >>> 0) mask = null;
  if (mask == null) {
    if (s.r.t === 'set') return `${L}${op === '==' ? ' ' : ` ${op} `}${rhsText(ty, s.r, o)}`;
    const v = s.r.v;
    if (f.base) return `${L} ${op} ${valText(ty, v, o)}`;
    if (op === '==') return popcount(v) >= 2 ? `${L} ${orText(ty, v, o)}` : `${L} == ${valText(ty, v, o)}`;
    return `${L} ${op} ${orText(ty, v, o)}`;
  }
  const m = popcount(mask) >= 2 ? `(${orText(ty, mask, o)})` : valText(ty, mask, o);
  if (s.r.t !== 'v' || (op !== '==' && op !== '!=')) return `${L} & ${m} ${op} ${s.r.t === 'v' ? orText(ty, s.r.v, o) : rhsText(ty, s.r, o)}`;
  const v = s.r.v;
  if (v === 0) return `${L} ${op === '==' ? '! ' : ''}${listText(ty, mask, o)}`;
  if (popcount(mask) <= 1 && v === mask) return `${L} & ${m} ${op} ${valText(ty, v, o)}`;
  return `${L} ${op === '!=' ? '!= ' : ''}${listText(ty, v, o)} / ${listText(ty, mask, o)}`;
}
/** 比對印出來的樣子：== 不印（只有位元遮罩的值、左邊是 & 的時候才印），其他的運算子照印 */
function matchText(s, l, o) {
  const f = FIELDS[s.l] || { ty: 'num' }, oo = { ...o, l }, L = lhsText(l);
  if (BITMASK.has(f.ty)) return flagText(s, L, f, oo);
  const op = s.op || '==';
  if (s.mask != null) return `${L} & ${valText(f.ty, s.mask, oo)} ${op} ${rhsText(f.ty, s.r, oo)}`;
  return `${L}${op === '==' ? ' ' : ` ${op} `}${rhsText(f.ty, s.r, oo)}`;
}
const LEVELS = ['emerg', 'alert', 'crit', 'err', 'warn', 'notice', 'info', 'debug', 'audit'];
export const LOG_LEVELS = LEVELS;
const UNITS = { 1: 'second', 60: 'minute', 3600: 'hour', 86400: 'day', 604800: 'week' };
export const LIMIT_UNITS = UNITS;
function rateText(n) {
  const u = ['bytes', 'kbytes', 'mbytes'];
  let i = 0;
  if (!n) return '0 bytes';
  while (i < u.length - 1 && n % 1024 === 0) { n /= 1024; i++; }
  return `${n} ${u[i]}`;
}
/** log 的 flags（log_stmt_print）：全部是 flags all，不然 tcp sequence,options、ip options、skuid、ether */
function logFlags(f) {
  if ((f & 0x2f) === 0x2f) return ' flags all';
  let s = '';
  if (f & 3) s += ' flags tcp ' + [f & 1 ? 'sequence' : '', f & 2 ? 'options' : ''].filter(Boolean).join(',');
  if (f & 4) s += ' flags ip options';
  if (f & 8) s += ' flags skuid';
  if (f & 32) s += ' flags ether';
  return s;
}
/** NAT 的旗標：核心存的是位元（NF_NAT_RANGE_PROTO_RANDOM、_FULLY、PERSISTENT），印的時候照位元的順序，重複的只算一次 */
export const natFlags = (f) => ['random', 'fully-random', 'persistent'].filter((x) => f.includes(x));
const codeText = (tbl, c, o) => (o.numeric && typeof c === 'string' ? String((tbl.find((x) => x[0] === c) || [null, c])[1]) : String(c));
/**
 * 一個 statement。o 另外有 { stateless（-s）, fam（表的家族：reject、nat 印的樣子看它）, cnt（counter 的 { p, b }） }；
 * it：listForm 的那一項（l：印的欄位名字、rf / verbose：reject）
 */
export function stmtText(s, o = {}, it = null) {
  switch (s.k) {
    case 'm': return matchText(s, it ? it.l : s.l, o);
    case 'counter': { if (o.stateless) return 'counter'; const c = o.cnt || { p: 0, b: 0 }; return `counter packets ${c.p} bytes ${c.b}`; }
    case 'log': {
      let t = 'log';
      if (s.prefix != null) t += ` prefix "${s.prefix}"`;
      if (s.group != null) t += ` group ${s.group}`;
      if (s.snaplen != null) t += ` snaplen ${s.snaplen}`;
      if (s.qthreshold != null) t += ` queue-threshold ${s.qthreshold}`;
      if (s.level != null && s.level !== 4) t += ` level ${LEVELS[s.level]}`;
      return t + logFlags(s.flags || 0);
    }
    case 'limit':
      if (s.bytes) return `limit rate ${s.over ? 'over ' : ''}${rateText(s.rate)}/${UNITS[s.unit] || 'second'}${s.burst ? ` burst ${rateText(s.burst)}` : ''}`;
      return `limit rate ${s.over ? 'over ' : ''}${s.rate}/${UNITS[s.unit] || 'second'} burst ${s.burst} packets`;
    case 'v': return s.c != null ? `${s.v} ${s.c}` : s.v;
    case 'reject': {
      // reject_stmt_print：icmpx 的 port-unreachable、ip 表的 icmp port-unreachable 只印 reject；inet 表一定寫出 icmp / icmpv6（verbose_print）
      if (s.type === 'tcp reset') return 'reject with tcp reset';
      if (s.type === 'icmpx') return s.code === 'port-unreachable' ? 'reject' : `reject with icmpx ${codeText(REJ_CODES.icmpx, s.code, o)}`;
      const rf = it ? it.rf : o.fam === 'ip' || o.fam === 'ip6' ? o.fam : null, verbose = it ? !!it.verbose : o.fam === 'inet';
      if (rf === 'ip') return !verbose && s.code === 'port-unreachable' ? 'reject' : `reject with icmp ${codeText(REJ_CODES.icmp, s.code, o)}`;
      if (rf === 'ip6') return !verbose && s.code === 'port-unreachable' ? 'reject' : `reject with icmpv6 ${codeText(REJ_CODES.icmpv6, s.code, o)}`;
      return 'reject';
    }
    case 'nat': {
      // nat_stmt_print：inet 表的位址要寫 ip / ip6；IPv6 的位址後面接埠要加 [ ]
      let t = s.t;
      const af = s.afam || s.fam;
      if (s.addr != null || s.port != null) t += (o.fam === 'inet' && s.addr != null && af ? ` ${af}` : '') + ' to';
      if (s.addr != null) {
        const a = String(s.addr);
        const v6 = af === 'ip6' || a.includes(':');
        t += ' ' + (s.port != null && v6 ? a.split('-').map((x) => `[${x}]`).join('-') : a);
      }
      if (s.port != null) t += `${s.addr == null ? ' ' : ''}:${s.port}`;
      if (s.flags && s.flags.length) t += ' ' + natFlags(s.flags).join(',');
      return t;
    }
    case 'notrack': return 'notrack';
    case 'xt': return s.text;
    default: return '';
  }
}
/** 一條規則（rule_print）：statement 用一個空白隔開，comment 在最後；o.cntOf(stmt) 給 counter 的數字 */
export function ruleText(r, o = {}) {
  const items = listForm(r, o.fam);
  let t = items.filter((it) => !it.dead).map((it) => stmtText(it.s, it.s.k === 'counter' && o.cntOf ? { ...o, cnt: o.cntOf(it.s) } : o, it)).join(' ');
  if (r.cm != null) t += ` comment "${r.cm}"`;
  return t;
}
