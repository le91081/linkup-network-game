// 主機（Ubuntu 24.04）核心裡的 netfilter：iptables（1.8.10，nf_tables 後端）、ip6tables、nft、ufw 改的都是這一份規則。
//
// dev.netfilter = { ip: { 表名: 表 }, ip6: { 表名: 表 }, inet: { 表名: 表 } } —— 只有建立過的表才在（剛開機、什麼都沒設：nft list ruleset 是空的）。
//   inet 的表只有 nft 建得出來（IPv4、IPv6 的封包都會經過它的鏈）；iptables 只看 ip / ip6 裡的 filter、nat、mangle、raw、security。
//   表 = { hs（下一個 handle：nft 的 handle 每張表從 1 數起，鏈與規則共用）, chains: [鏈…]（建立的順序：nft list 照這個順序印） }
//   內建鏈也是用到才建立（iptables-nft 的 nft_xt_builtin_init：-A / -I / -R / -P 只建它說的那一條，-N 只建表）；
//   iptables -L / -S 看到其他的內建鏈是「假的」（policy ACCEPT、計數 0，不在核心裡：nft list ruleset 看不到）。
//   鏈 = { name, h（handle）, hook（base chain 掛的點：PREROUTING、INPUT、FORWARD、OUTPUT、POSTROUTING）, policy（base chain 才有：'ACCEPT' | 'DROP'）, rules: [規則…],
//         nft 建的 base chain 還有 type（filter | nat | route）、prio（優先順序）；iptables 建的照表算（builtinBase）；reg（掛上去的順序：同樣優先順序的後掛的先走） }
//   規則 = { h,
//     p（-p：'tcp'、'udp'、'icmp'、'ipv6-icmp'、'47'…；沒有給是 null = all）, pn（! -p）,
//     s / d（-s / -d：'10.0.0.0/8'、'2001:db8::/32'；字串，存檔用 JSON 不能放 BigInt）, sn / dn,
//     i / o（-i / -o：'eth0'、'eth+'）, in / on,
//     f（-f：true；! -f：false；IPv4 才有）,
//     m: [比對…]（-m 的擴充模組，照下指令的順序：tcp、udp、icmp、icmp6、conntrack、state、multiport、comment、limit、addrtype、recent、iprange、mac、pkttype、ttl、hl、length、mark）,
//     j（目標：ACCEPT、DROP、REJECT、LOG、RETURN、使用者的鏈；沒有 -j 是 null）, g（-g：goto）, x（目標的選項：REJECT 的 with、LOG 的 prefix / level / flags） }
//   nft 加的規則是另一種樣子：{ h, n: [statement…], cm }（engine/nftrule.js）
//
// 規則是核心記憶體裡的東西：重新開機就不見了（Ubuntu Server 沒有裝 netfilter-persistent）。開機時重新載入的只有：
//   ufw（/etc/ufw/ufw.conf 的 ENABLED=yes：ufw.service 跑 ufw-init start）、Docker（dockerd 起來就建它自己的鏈）。
// 所以 dev.netfilter 沒有的時候（從來沒改過、或剛重開機）看的是 bootNf(dev) 算出來的那一份；要改的時候 nfMut（或 nfWork + nfCommit）把它存成 dev.netfilter。
//
// 封包經過的點（engine/sim/forward.js、sim6.js、transact.js 呼叫 nfHook）：每一個 hook 上掛的 base chain（ip / ip6 的表加上 inet 的表）照優先順序從小到大走，
// iptables 的內建鏈的優先順序是 raw -300、mangle -150、nat -100（PREROUTING、OUTPUT）/ 100（INPUT、POSTROUTING）、filter 0、security 50：
//   進到這台主機（INPUT）：PREROUTING（raw → mangle → nat：新連線的第一個封包）→ INPUT（mangle → filter → security → nat）
//   這台主機送出（OUTPUT）：OUTPUT（raw → mangle → nat → filter → security）→ POSTROUTING（mangle → nat）
//   轉送（FORWARD，Docker 的容器）：PREROUTING → FORWARD（mangle → filter → security）→ POSTROUTING
// 一條鏈 accept 只是這一條鏈放行，同一個 hook 上的下一條鏈還要再走；drop、reject 就結束了。
// 連線追蹤（conntrack）：對方回的（reply）、三向交握之後的 ACK 與資料是 ESTABLISHED；ICMP 錯誤訊息是 RELATED；其他是 NEW。
// 計數器（-v 看到的 pkts / bytes）、limit 的權杖、LOG 的紀錄只算真的送出去的封包（引擎自己在背景試的 QUIET 不算）。
import { QUIET, ipLen } from './sim/core.js';
import { parseCidr, parseIp, fmtIp } from './ip.js';
import { parseCidr6, parseIp6, fmtIp6 } from './ip6.js';
import { jrAdd } from './jrlog.js';
import { frameBytes } from './pcap.js';
import { nftRun, ruleText, ETC_PROTO } from './nftrule.js';

export { ETC_PROTO };

/** iptables 看的兩個家族 */
export const FAMS = ['ip', 'ip6'];
/** 核心裡的表所屬的家族（nft list ruleset 照這個順序：nf_tables 的表是一個清單，這裡分開放，印的時候照建立的順序排） */
export const NFAMS = ['ip', 'ip6', 'inet'];
/** 每張表的內建鏈（iptables-nft 建立的順序，也是 iptables -L 印的順序） */
export const BUILTIN = {
  filter: ['INPUT', 'FORWARD', 'OUTPUT'],
  nat: ['PREROUTING', 'INPUT', 'OUTPUT', 'POSTROUTING'],
  mangle: ['PREROUTING', 'INPUT', 'FORWARD', 'OUTPUT', 'POSTROUTING'],
  raw: ['PREROUTING', 'OUTPUT'],
  security: ['INPUT', 'FORWARD', 'OUTPUT'],
};
export const TABLES = Object.keys(BUILTIN);
const BPRIO = { raw: -300, mangle: -150, filter: 0, security: 50 };
/** iptables-nft 建的內建鏈在 nf_tables 裡的樣子（nft.c 的 xtables_ipv4）：類型與優先順序；不是這張表的內建鏈是 null */
export function builtinBase(tname, hook) {
  if (!(BUILTIN[tname] || []).includes(hook)) return null;
  if (tname === 'nat') return { type: 'nat', prio: hook === 'PREROUTING' || hook === 'OUTPUT' ? -100 : 100 };
  return { type: tname === 'mangle' && hook === 'OUTPUT' ? 'route' : 'filter', prio: BPRIO[tname] };
}
/** 鏈掛在哪裡：{ hook, type, prio }；不是 base chain（使用者的鏈）是 null */
export function baseOf(tname, c) {
  if (!c || !c.hook) return null;
  if (c.type) return { hook: c.hook, type: c.type, prio: c.prio || 0 };
  const b = builtinBase(tname, c.hook);
  return { hook: c.hook, type: b ? b.type : 'filter', prio: b ? b.prio : 0 };
}
/** 掛上去的順序（同樣優先順序的，後掛的先走：nf_hook_entries_grow 插在第一個優先順序 >= 它的前面） */
export const regNext = (nf) => (nf.rg = (nf.rg || 0) + 1);
/** 有核心 netfilter 的設備：Linux 主機 */
export const hasNf = (dev) => !!dev && dev.kind === 'host';

// ───────────── 規則集 ─────────────
const clone = (x) => JSON.parse(JSON.stringify(x));
const empty = () => ({ ip: {}, ip6: {}, inet: {} });
/** 開機時載入的規則（ufw 由它的模組加進來：見 addBootHook；Docker 在下面） */
const BOOT = [];
/** 其他模組（ufw）在開機時要加規則：fn(dev, nf)；sig(dev)：這台設備影響開機規則的設定（變了才重新算） */
export function addBootHook(fn, sig) { if (!BOOT.some((b) => b.fn === fn)) BOOT.push({ fn, sig }); }
const bootSig = (dev) => JSON.stringify([BOOT.map((b) => (b.sig ? b.sig(dev) : null)), !!dev.docker]);
/** 開機之後核心裡的規則：ufw.service（Before=network-pre.target）先載入，docker.service 起來之後 dockerd 再加它自己的 */
export function bootNf(dev) {
  const nf = empty();
  for (const b of BOOT) b.fn(dev, nf);
  if (dev.docker) dockerBase(nf);
  return nf;
}
const BOOTC = new WeakMap();
/** 現在核心裡的規則（沒改過的話是開機時那一份：算一次就留著）。Docker 的容器啟動、停止時 dockerd 加減的那幾條在這裡跟上 */
export function nfOf(dev) {
  let nf = dev.netfilter;
  if (!nf) {
    const sig = bootSig(dev), c = BOOTC.get(dev);
    if (c && c.sig === sig) nf = c.nf;
    else { nf = bootNf(dev); BOOTC.set(dev, { sig, nf }); }
  }
  if (dev.docker) dockerSync(dev, nf);
  return nf;
}
/** 複製一份規則集：計數器、limit 的權杖跟著複製過去（它們記在物件上，不在 JSON 裡） */
function nfClone(old) {
  const nf = clone(old);
  for (const fam of NFAMS) nf[fam] ||= {};
  const cp = (a, b) => { if (CNT.has(a)) CNT.set(b, { ...CNT.get(a) }); if (TOK.has(a)) TOK.set(b, { ...TOK.get(a) }); };
  for (const fam of NFAMS) for (const [tn, t] of Object.entries(old[fam] || {})) t.chains.forEach((c, k) => {
    const nc = nf[fam][tn].chains[k];
    cp(c, nc);
    c.rules.forEach((r, j) => {
      const nr = nc.rules[j];
      cp(r, nr);
      (r.m || []).forEach((m, i) => cp(m, nr.m[i]));
      (r.n || []).forEach((x, i) => cp(x, nr.n[i]));
    });
  });
  return nf;
}
/** 要改規則：先把現在的那一份存成 dev.netfilter */
export function nfMut(dev) {
  if (dev.netfilter) return dev.netfilter;
  dev.netfilter = nfClone(nfOf(dev));
  return dev.netfilter;
}
/**
 * 一個指令（或 iptables-restore 的一個 COMMIT）的改動是一整批：nf_tables 的交易要嘛全部成功、要嘛什麼都沒改。
 * nfWork 給一份可以改的複本，成功了再 nfCommit（失敗就丟掉它）
 */
export const nfWork = (dev) => nfClone(nfOf(dev));
export function nfCommit(dev, nf) { dev.netfilter = nf; }
/** 重新開機：記憶體裡的規則不見了，回到開機時載入的那一份 */
export function nfReboot(dev) { delete dev.netfilter; }

/** 新的一張表（還沒有任何鏈）：表的 handle 是整個 netns 一個計數器（++nft_net->table_handle），鏈和規則的 handle 是每張表自己的 */
export const newTable = (nf) => ({ h: nf ? (nf.th = (nf.th || 0) + 1) : 0, hs: 1, chains: [] });
export const tableOf = (nf, fam, name) => (nf[fam] || {})[name] || null;
/** 建立這張表的一條內建鏈（已經有就用它）：policy ACCEPT、計數 0（nft_chain_builtin_add）；不是內建鏈回傳 null */
export function builtinAdd(t, tname, chain, nf) {
  if (!(BUILTIN[tname] || []).includes(chain)) return null;
  let c = chainOf(t, chain);
  if (!c) { c = { name: chain, h: t.hs++, hook: chain, policy: 'ACCEPT', rules: [], ...(nf ? { reg: regNext(nf) } : {}) }; t.chains.push(c); }
  return c;
}
/**
 * 要用這張表（nft_xt_builtin_init）：表不在就建立；chain 是內建鏈的名字就順便建立那一條，null 是全部的內建鏈（iptables -v -F），
 * 沒給（undefined）只建表（-N）
 */
export function tableMut(nf, fam, name, chain) {
  const f = (nf[fam] ||= {});
  const t = (f[name] ||= newTable(nf));
  if (chain === null) for (const c of BUILTIN[name] || []) builtinAdd(t, name, c, nf);
  else if (chain !== undefined) builtinAdd(t, name, chain, nf);
  return t;
}
export const chainOf = (t, name) => (t ? t.chains.find((c) => c.name === name) || null : null);
/** 新的規則或鏈拿下一個 handle */
export const nextHandle = (t) => t.hs++;

// ───────────── 計數器、limit 的權杖（和 ACL 的命中次數一樣：跟著規則物件，不存檔） ─────────────
const CNT = new WeakMap(), TOK = new WeakMap();
/** 規則、內建鏈（policy）或 nft 的 counter statement 的計數：{ p（封包）, b（位元組） }；nft 加的規則看它的 counter（沒有 counter 是 0） */
export function cntOf(x) {
  if (x && x.vsrc) x = x.vsrc; // iptables 眼裡的 nft 規則（ui/ipt-nft.js）：計數器是原來那一條的
  if (x && x.n) { const s = x.n.find((y) => y.k === 'counter'); return (s && CNT.get(s)) || { p: 0, b: 0 }; }
  return CNT.get(x) || { p: 0, b: 0 };
}
export function cntSet(x, p, b) {
  if (x && x.n) { const s = x.n.find((y) => y.k === 'counter'); if (s) CNT.set(s, { p: +p || 0, b: +b || 0 }); return; }
  CNT.set(x, { p: +p || 0, b: +b || 0 });
}
export function cntZero(x) { if (x && x.n) x.n.forEach((y) => CNT.delete(y)); else CNT.delete(x); }
let QQ = false; // 這一次是引擎在背景試的（QUIET、IPv6 的 ctx.quiet）：結果照算，計數器、權杖、紀錄不動
function bump(x, len) { if (QQ) return; const c = CNT.get(x); if (c) { c.p++; c.b += len; } else CNT.set(x, { p: 1, b: len }); }

// ───────────── 位址 ─────────────
const NETS = new Map();
const ALL6 = (1n << 128n) - 1n;
/** 遮罩 → 前綴長度；不是連續的 1（255.0.255.0 這種，iptables 收）回傳 -1 */
function maskBits(m, v6) {
  const w = v6 ? 128 : 32;
  for (let b = 0; b <= w; b++) {
    const x = v6 ? (b ? (ALL6 << BigInt(128 - b)) & ALL6 : 0n) : b ? (0xffffffff << (32 - b)) >>> 0 : 0;
    if (x === m) return b;
  }
  return -1;
}
/**
 * '10.0.0.0/8'、'2001:db8::/32'、'10.0.0.0/255.0.255.0'（iptables 的遮罩可以不是連續的）→ { v6, net, bits（不連續是 -1）, mask }（快取）
 */
export function netOfStr(s) {
  let r = NETS.get(s);
  if (r === undefined) {
    const v6 = s.includes(':') && !/^[\d.]+\/[\d.]+$/.test(s);
    const k = s.lastIndexOf('/'), a = k < 0 ? s : s.slice(0, k), b = k < 0 ? null : s.slice(k + 1);
    const ip = v6 ? parseIp6(a) : parseIp(a);
    let mask = null;
    if (b == null) mask = v6 ? ALL6 : 0xffffffff;
    else if (/^\d+$/.test(b)) { const n = +b; if (n <= (v6 ? 128 : 32)) mask = v6 ? (n ? (ALL6 << BigInt(128 - n)) & ALL6 : 0n) : n ? (0xffffffff << (32 - n)) >>> 0 : 0; }
    else mask = v6 ? parseIp6(b) : parseIp(b);
    r = ip == null || mask == null ? null : { v6, net: v6 ? ip & mask : (ip & mask) >>> 0, bits: maskBits(mask, v6), mask };
    if (!r) { const c = v6 ? parseCidr6(s) : parseCidr(s); r = c ? { v6, net: v6 ? c.ip : c.net, bits: c.bits, mask: null } : null; }
    NETS.set(s, r);
  }
  return r;
}
function inNet(ip, s) {
  const c = netOfStr(s);
  if (!c) return false;
  if (c.v6) {
    if (typeof ip !== 'bigint') return false;
    if (c.mask != null) return (ip & c.mask) === c.net;
    if (c.bits === 0) return true;
    const sh = BigInt(128 - c.bits);
    return (ip >> sh) === (c.net >> sh);
  }
  if (typeof ip !== 'number') return false;
  if (c.mask != null) return ((ip & c.mask) >>> 0) === c.net;
  if (c.bits === 0) return true;
  const m = (0xffffffff << (32 - c.bits)) >>> 0;
  return ((ip & m) >>> 0) === ((c.net & m) >>> 0);
}
/** 介面名稱：'eth+' 是開頭相同的都算 */
const ifMatch = (pat, name) => (pat.endsWith('+') ? String(name || '').startsWith(pat.slice(0, -1)) : pat === (name || ''));

// ───────────── 封包的樣子 ─────────────
/** 規則上的 -p（名稱）→ 號碼：/etc/protocols 的名稱，加上 libxtables 自己認的（all、icmpv6、mh…） */
export const PROTO_NUM = { ...Object.fromEntries(ETC_PROTO.map(([n, v]) => [n, v])), all: 0, icmpv6: 58, 'ipv6-mh': 135, mh: 135 };
const SIM_PROTO = { icmp: 1, igmp: 2, tcp: 6, udp: 17, dhcp: 17, gre: 47, esp: 50, ah: 51, eigrp: 88, ospf: 89, pim: 103, vrrp: 112, ipv6ip: 41 };
export const protoNum = (p) => (p == null ? 0 : /^\d+$/.test(String(p)) ? +p : PROTO_NUM[String(p).toLowerCase()] ?? -1);
const TF = { FIN: 1, SYN: 2, RST: 4, PSH: 8, ACK: 16, URG: 32, ECE: 64, CWR: 128 };
export const TCP_FLAGS = TF;
/** 模擬的 TCP 封包帶了哪些旗標 */
export function tcpFlags(p) {
  if (p.th) return p.th.flags & 255; // nmap -O 的探測與回應：標頭照給的組
  if (p.rst && p.rstOnly) return TF.RST;
  if (p.rst) return p.reply || p.ack ? TF.RST | TF.ACK : TF.RST;
  if (p.fin) return TF.FIN | TF.ACK;
  if (p.data) return TF.PSH | TF.ACK;
  if (p.ack || p.bulk) return TF.ACK;
  if (p.reply) return TF.SYN | TF.ACK;
  return TF.SYN;
}
/** ICMP 的 type / code（IPv4 與 IPv6 的 ICMPv6） */
function icmpOf(p, v6) {
  if (v6) {
    if (p.err) return { t: p.err.type === 'toobig' ? 2 : p.err.type === 'timex' ? 3 : 1, c: p.err.code || 0 };
    const n = { 'echo-request': 128, 'echo-reply': 129, ns: 135, na: 136, rs: 133, ra: 134, redirect: 137 }[p.icmp];
    return { t: n ?? (p.reply ? 129 : 128), c: 0 };
  }
  if (p.icmp === 'timestamp') return { t: p.reply ? 14 : 13, c: 0 };
  if (p.ih && !p.icmpErr) return { t: p.reply ? 0 : 8, c: p.ih.code || 0 };
  if (p.icmpErr === 'timex') return { t: 11, c: 0 };
  if (p.icmpErr === 'unreach') return { t: 3, c: p.code || 0 };
  if (p.icmpErr === 'frag') return { t: 3, c: 4 };
  return { t: p.reply ? 0 : 8, c: 0 };
}
/** 連線追蹤看到的狀態 */
// nf_conntrack_proto_tcp.c 的 tcp_valid_flags：去掉 ECE、CWR、PSH 之後只有這幾種組合是合法的，其他的（沒有旗標、SYN 加 FIN、只有 FIN…）是 INVALID
const TCP_VALID = new Set([TF.SYN, TF.SYN | TF.URG, TF.SYN | TF.ACK, TF.RST, TF.RST | TF.ACK, TF.FIN | TF.ACK, TF.FIN | TF.ACK | TF.URG, TF.ACK, TF.ACK | TF.URG]);
export function ctOf(p) {
  if (p.icmpErr || p.err) return 'RELATED';
  if (p.th && p.proto === 'tcp' && !TCP_VALID.has(p.th.flags & ~(TF.ECE | TF.CWR | TF.PSH) & 63)) return 'INVALID';
  if (p.reply) return 'ESTABLISHED';
  if (p.lone) return 'NEW';
  if (p.proto === 'tcp' && (p.ack || p.fin || p.data || p.bulk || p.rst)) return 'ESTABLISHED';
  return 'NEW';
}
const isMcast4 = (ip) => (ip >>> 28) === 14;
const isMcast6 = (ip) => typeof ip === 'bigint' && (ip >> 120n) === 0xffn;
/** 位址的種類（addrtype）：LOCAL、BROADCAST、MULTICAST、UNICAST */
function addrType(dev, ip, v6) {
  if (v6) {
    if (isMcast6(ip)) return 'MULTICAST';
    if (ip === 1n) return 'LOCAL';
    return (dev.ifaces || []).some((i) => i.rt && i.rt.v6 && (i.rt.v6.ll === ip || i.rt.v6.addrs.some((a) => a.ip === ip) || (i.rt.v6.temps || []).some((a) => a.ip === ip))) ? 'LOCAL' : 'UNICAST';
  }
  if (ip === 0xffffffff) return 'BROADCAST';
  if (isMcast4(ip)) return 'MULTICAST';
  if ((ip >>> 24) === 127) return 'LOCAL';
  for (const i of dev.ifaces || []) {
    if (!i.rt || i.rt.ip == null) continue;
    if (i.rt.ip === ip) return 'LOCAL';
    const b = i.rt.bits;
    if (b != null && b < 31) { const m = (0xffffffff << (32 - b)) >>> 0; if ((((i.rt.ip & m) | ~m) >>> 0) === ip) return 'BROADCAST'; }
  }
  return 'UNICAST';
}

/**
 * 一個封包在這一點看起來的樣子。meta = { in（進來的介面名稱，'' = 沒有）, out, smac, dmac }
 */
export function factsOf(dev, pkt, meta = {}) {
  const v6 = typeof pkt.src === 'bigint';
  const pnum = pkt.proto === 'icmp' ? (v6 ? 58 : 1) : SIM_PROTO[pkt.proto] ?? 255;
  const F = {
    v6, pkt, pnum, src: pkt.src, dst: pkt.dst, sport: pkt.sport, dport: pkt.dport,
    in: meta.in || '', out: meta.out || '', smac: meta.smac || null, dmac: meta.dmac || null, frame: meta.frame || null,
    ct: meta.ct || ctOf(pkt), len: v6 ? meta.len6 || 0 : ipLen(pkt), ttl: v6 ? pkt.hl : pkt.ttl,
  };
  if (pnum === 6) F.tf = tcpFlags(pkt);
  if (pnum === 1 || pnum === 58) F.ic = icmpOf(pkt, v6);
  F.dtype = addrType(dev, pkt.dst, v6);
  F.stype = addrType(dev, pkt.src, v6);
  return F;
}

// ───────────── 比對 ─────────────
const inRange = (v, r) => v != null && v >= r[0] && v <= r[1];
/** 名字對應的 ICMP type（iptables -p icmp --icmp-type 的名字；libipt_icmp.c 的 icmp_codes） */
/** 封包帶的 TCP 選項（xt_tcp 的 --tcp-option 一個位元組一個位元組找）：Linux 的 SYN / SYN-ACK 有 MSS、SACK 允許、時間戳記、視窗縮放（中間用 NOP 對齊），之後的封包只有時間戳記，RST 沒有選項 */
const tcpOpts = (tf) => (tf & TF.RST ? [] : tf & TF.SYN ? [1, 2, 3, 4, 8] : [1, 8]);
const MATCH = {
  tcp: (m, F) => F.pnum === 6
    && (!m.sp || inRange(F.sport, m.sp) !== !!m.spn)
    && (!m.dp || inRange(F.dport, m.dp) !== !!m.dpn)
    && (!(m.opt || m.optn) || tcpOpts(F.tf).includes(m.opt) !== !!m.optn)
    && (!m.fl || (((F.tf & m.fl.mask) === m.fl.cmp) !== !!m.fl.n)),
  udp: (m, F) => (F.pnum === 17 || F.pnum === 136)
    && (!m.sp || inRange(F.sport, m.sp) !== !!m.spn)
    && (!m.dp || inRange(F.dport, m.dp) !== !!m.dpn),
  icmp: (m, F) => F.pnum === 1 && (m.type === 255 || ((F.ic.t === m.type && (m.code == null || (F.ic.c >= m.code[0] && F.ic.c <= m.code[1]))) !== !!m.not)),
  icmp6: (m, F) => F.pnum === 58 && (((F.ic.t === m.type && (m.code == null || (F.ic.c >= m.code[0] && F.ic.c <= m.code[1]))) !== !!m.not)),
  conntrack: (m, F) => (!m.st || m.st.includes(F.ct) !== !!m.stn) && (m.ctp == null || (m.ctp === F.pnum) !== !!m.ctpn) && (!m.dir || (m.dir === 'REPLY') === !!(F.pkt && F.pkt.reply)),
  state: (m, F) => m.st.includes(F.ct) !== !!m.not,
  multiport: (m, F) => {
    if (F.pnum !== 6 && F.pnum !== 17 && F.pnum !== 132 && F.pnum !== 136) return false;
    const hit = m.ports.some((r) => (m.dir !== 'dports' && inRange(F.sport, r)) || (m.dir !== 'sports' && inRange(F.dport, r)));
    return hit !== !!m.not;
  },
  comment: () => true,
  limit: (m) => limitOk(m),
  addrtype: (m, F) => (!m.src || m.src.includes(F.stype) !== !!m.srcn) && (!m.dst || m.dst.includes(F.dtype) !== !!m.dstn),
  iprange: (m, F) => {
    const r = (x, rg) => { const a = rg.v6 ? parseIp6(rg.a) : parseIp(rg.a), b = rg.v6 ? parseIp6(rg.b) : parseIp(rg.b); return a != null && b != null && x >= a && x <= b; };
    return (!m.src || r(F.src, m.src) !== !!m.srcn) && (!m.dst || r(F.dst, m.dst) !== !!m.dstn);
  },
  mac: (m, F) => F.smac != null && (String(F.smac).toLowerCase() === m.mac.toLowerCase()) !== !!m.not,
  pkttype: (m, F) => (m.t === (F.dtype === 'BROADCAST' ? 'broadcast' : F.dtype === 'MULTICAST' ? 'multicast' : 'unicast')) !== !!m.not,
  ttl: (m, F) => (m.op === 'eq' ? F.ttl === m.v : m.op === 'ne' ? F.ttl !== m.v : m.op === 'lt' ? F.ttl < m.v : F.ttl > m.v),
  hl: (m, F) => (m.op === 'eq' ? F.ttl === m.v : m.op === 'ne' ? F.ttl !== m.v : m.op === 'lt' ? F.ttl < m.v : F.ttl > m.v),
  length: (m, F) => inRange(F.len, m.r) !== !!m.not,
  mark: (m) => (0 & m.mask) === m.v !== !!m.not, // 模擬裡的封包都沒有 mark（0）
  rt: () => false, // 模擬裡沒有帶 Routing Header 的 IPv6 封包：xt_rt 找不到那個標頭就不算符合（有沒有 ! 都一樣）
  recent: () => true, // 在 runRules 裡算（要知道是哪一台、什麼時候）
};
/** limit：平均每秒幾個、可以先衝 burst 個（xt_limit 的權杖桶） */
function limitOk(m) {
  const now = NOW, per = { second: 1, minute: 60, hour: 3600, day: 86400 }[m.per] || 1, gap = per / (m.avg || 1);
  let b = TOK.get(m);
  if (!b) b = { tok: m.burst || 5, t: now };
  const tok = Math.min(m.burst || 5, b.tok + (now - b.t) / gap);
  if (tok < 1) { if (!QQ) TOK.set(m, { tok, t: now }); return false; }
  if (!QQ) TOK.set(m, { tok: tok - 1, t: now });
  return true;
}
let NOW = 0;
/** xt_recent：/proc/net/xt_recent/名稱 裡的位址，每個位址記最近 20 次（ip_pkt_list_tot）看到的時間 */
function recentOk(state, dev, m, F) {
  const tabs = (((state.dyn ||= {}).recent ||= {})[dev.id] ||= {});
  const name = m.name || 'DEFAULT', tab = (tabs[name] ||= {});
  const ip = m.rdest ? F.dst : F.src;
  const key = F.v6 ? fmtIp6(ip) : fmtIp(m.mask != null ? (ip & m.mask) >>> 0 : ip);
  const list = tab[key];
  if (m.op === 'set') { if (!QQ) { const l = (tab[key] ||= []); l.push(NOW); if (l.length > 20) l.shift(); } return !m.not; }
  if (m.op === 'remove') { const had = !!list; if (had && !QQ) delete tab[key]; return had !== !!m.not; }
  let hit = !!list;
  if (hit && (m.seconds || m.hitcount)) {
    const from = m.seconds ? NOW - m.seconds : -Infinity;
    const n = list.filter((t) => t >= from).length;
    hit = m.hitcount ? n >= m.hitcount : n > 0;
  }
  if (m.op === 'update' && list && !QQ) { list.push(NOW); if (list.length > 20) list.shift(); }
  return hit !== !!m.not;
}

function ruleMatch(state, dev, r, F) {
  if (r.p != null && r.p !== 'all') { const n = protoNum(r.p); if ((n === F.pnum) === !!r.pn) return false; }
  if (r.s && inNet(F.src, r.s) === !!r.sn) return false;
  if (r.d && inNet(F.dst, r.d) === !!r.dn) return false;
  if (r.i && ifMatch(r.i, F.in) === !!r.in) return false;
  if (r.o && ifMatch(r.o, F.out) === !!r.on) return false;
  if (r.f === true) return false; // 模擬的封包都是完整的（沒有分段的後面幾片）
  for (const m of r.m || []) {
    if (m.n === 'recent') { if (!recentOk(state, dev, m, F)) return false; continue; }
    const fn = MATCH[m.n];
    if (!fn || !fn(m, F)) return false;
  }
  return true;
}

// ───────────── 走一條鏈 ─────────────
const NAT_T = new Set(['DNAT', 'REDIRECT', 'SNAT', 'MASQUERADE']);
/**
 * 從 base chain start 開始走（跳到使用者的鏈、RETURN、-g / goto）。回傳 { v: 'ACCEPT' | 'DROP' | 'REJECT', r（決定的規則）, c（那條鏈）, pol（是 base chain 的預設政策決定的）,
 * x（REJECT / NAT 的選項）, nat（nat 類型的鏈做了哪一種轉換） }。nat：這條鏈是 nat 類型（只有 nat 類型的鏈 DNAT、SNAT 才算數）
 */
function runChain(state, dev, t, start, F, hookName, fam, nat) {
  const stack = [];
  let c = start, i = 0, depth = 0;
  const io = { bump: (s) => bump(s, F.len), log: (s) => nftLog(state, dev, s, F), limit: (s) => nftLimit(s, F) };
  for (let guard = 0; guard < 10000; guard++) {
    if (i >= c.rules.length) {
      if (stack.length) { ({ c, i } = stack.pop()); continue; }
      if (c !== start) { c = start; i = start.rules.length; continue; } // 用 -g 跳過去的鏈走完：回到內建鏈的政策
      bump(start, F.len);
      return { v: start.policy || 'ACCEPT', c: start, pol: true };
    }
    const r = c.rules[i++];
    let j, g = false, x;
    if (r.n) {
      // nft 加的規則：statement 一個一個做（counter、log 在走到的時候才算）
      const a = nftRun(r, F, io);
      if (!a) continue;
      if (a.v === 'NAT') { if (nat) return { v: 'ACCEPT', r, c, nat: a.nat, x: a.x }; continue; }
      if (a.v === 'JUMP' || a.v === 'GOTO') { j = a.c; g = a.v === 'GOTO'; } else j = a.v;
      x = a.x;
    } else {
      if (!ruleMatch(state, dev, r, F)) continue;
      bump(r, F.len);
      j = r.j; g = !!r.g; x = r.x;
      if (!j) continue;
      if (j === 'LOG') { logPacket(state, dev, r.x || {}, F, hookName, fam); continue; }
      if (NAT_T.has(j)) { if (nat) return { v: 'ACCEPT', r, c, nat: j, x: r.x || {} }; continue; }
      if (j === 'MARK' || j === 'CONNMARK' || j === 'TCPMSS' || j === 'NOTRACK' || j === 'CT' || j === 'NFLOG') continue;
    }
    if (j === 'ACCEPT' || j === 'DROP') return { v: j, r, c };
    if (j === 'QUEUE') return { v: 'DROP', r, c }; // 送給使用者空間的佇列：沒有程式在收（nfnetlink_queue 沒有人綁），核心丟掉
    if (j === 'REJECT') return { v: 'REJECT', r, c, x: x || {} };
    if (j === 'RETURN') {
      if (stack.length) { ({ c, i } = stack.pop()); continue; }
      bump(start, F.len);
      return { v: start.policy || 'ACCEPT', c: start, pol: true };
    }
    const next = chainOf(t, j);
    if (!next) continue;
    if (++depth > 100) return { v: 'DROP', r, c };
    if (!g) stack.push({ c, i });
    c = next; i = 0;
  }
  return { v: 'DROP' };
}

/** 這張表掛在這個 hook 的 base chain（只有一張表的時候：Docker 的 DNAT 用這個） */
function runHook(state, dev, t, hook, F, fam, tname) {
  let res = { v: 'ACCEPT' };
  for (const c of t.chains) {
    const b = baseOf(tname, c);
    if (!b || b.hook !== hook) continue;
    res = runChain(state, dev, t, c, F, hook, fam, b.type === 'nat');
    if (res.v !== 'ACCEPT' || res.nat) return res;
  }
  return res;
}

/** 封包在這個點依序經過的 hook */
const PATH = { in: ['PREROUTING', 'INPUT'], out: ['OUTPUT', 'POSTROUTING'], fwd: ['PREROUTING', 'FORWARD', 'POSTROUTING'] };
/**
 * 掛在這個 hook 上的 base chain（ip 或 ip6 的表、加上 inet 的表）：照優先順序，一樣的後掛的先走。
 * 回傳 [{ t, tname, tfam（表的家族）, c, type, prio }]；flags dormant 的表不算
 */
export function hookChains(nf, fam, hook) {
  const out = [];
  for (const tf of [fam, 'inet']) for (const [tname, t] of Object.entries(nf[tf] || {})) {
    if (t.dormant) continue;
    for (const c of t.chains) { const b = baseOf(tname, c); if (b && b.hook === hook) out.push({ t, tname, tfam: tf, c, type: b.type, prio: b.prio, reg: c.reg || 0, k: out.length }); }
  }
  return out.sort((a, b) => a.prio - b.prio || b.reg - a.reg || a.k - b.k);
}
/** 這台主機現在有沒有任何會影響封包的規則（沒有的話不用一個一個看） */
export function nfActive(dev, fam) {
  if (!hasNf(dev)) return false;
  const nf = nfOf(dev);
  return [nf[fam] || {}, nf.inet || {}].some((f) => Object.values(f).some((t) => !t.dormant && t.chains.some((c) => c.rules.length || c.policy === 'DROP')));
}

/**
 * 封包經過這台主機的 netfilter。where：'in'（給自己的）、'out'（自己送出的）、'fwd'（轉送：Docker 的容器）。
 * 回傳 null（沒有規則，全部放行）或 { v: 'ACCEPT' | 'DROP' | 'REJECT', why（遊戲的說明）, at: { table, chain, n（第幾條，從 1 數）, pol }, x（REJECT 的選項）, nat（nat 表改了什麼） }
 */
export function nfHook(state, dev, where, pkt, meta = {}) {
  const fam = typeof pkt.src === 'bigint' ? 'ip6' : 'ip';
  if (!nfActive(dev, fam)) return null;
  NOW = (state && state.clock) || 0;
  QQ = QUIET || !!meta.quiet;
  const nf = nfOf(dev);
  let F = factsOf(dev, pkt, meta), hooks = PATH[where], nat = null, fwd = false;
  // 容器回的封包（Docker 發佈的埠）：連線追蹤記得這條連線被 DNAT 到容器，回應是從 docker0 轉送出去的 —— 走 FORWARD，不是 OUTPUT
  if (where === 'out' && dev.docker && F.ct !== 'NEW' && !pkt.icmpErr) {
    const o = { proto: pkt.proto, src: pkt.dst, dst: pkt.src, sport: pkt.dport, dport: pkt.sport };
    const d = dnatOf(state, dev, nf, fam, factsOf(dev, o, { in: meta.out, ct: 'NEW' }));
    const to = d && natTo(d.x.to, F.v6);
    if (to && inDockerNet(to.ip)) {
      F = factsOf(dev, { ...pkt, src: to.ip, sport: to.port ?? pkt.sport }, { ...meta, in: DOCKER_IF, ct: F.ct });
      hooks = PATH.fwd; fwd = true;
    }
  }
  for (let h = 0; h < hooks.length; h++) {
    const hook = hooks[h], list = hookChains(nf, fam, hook);
    let reroute = false;
    for (const e of list) {
      const { t, tname, tfam, c } = e;
      let res;
      if (e.type === 'nat' && F.ct !== 'NEW') {
        // nat 類型的鏈只看每條連線的第一個封包；後面的封包照連線追蹤記得的轉換（往容器的照樣轉給容器：Docker 的規則在 iptables 的 nat 表）
        if (!(where === 'in' && hook === 'PREROUTING' && dev.docker && tname === 'nat' && tfam === fam)) continue;
        res = dnatOf(state, dev, nf, fam, F);
        if (!res) continue;
      } else res = runChain(state, dev, t, c, F, hook, fam, e.type === 'nat');
      if (res.nat && !nat) nat = { j: res.nat, x: res.x, table: tname, fam: tfam, chain: c.name };
      // DNAT 成容器的位址：PREROUTING 剩下的鏈看的是轉換之後的位址，之後路由決定往 docker0 送 —— 接下來是 FORWARD 那一路（filter 的 FORWARD 鏈），不是 INPUT
      if (where === 'in' && hook === 'PREROUTING' && res.nat === 'DNAT' && dev.docker && !reroute) {
        const to = natTo(res.x.to, F.v6);
        if (to && inDockerNet(to.ip)) {
          F = factsOf(dev, { ...pkt, dst: to.ip, dport: to.port ?? pkt.dport }, { ...meta, out: DOCKER_IF, ct: F.ct });
          reroute = true; fwd = true;
          continue;
        }
      }
      if (res.v === 'ACCEPT') continue;
      const at = { table: tname, fam: tfam, chain: res.c ? res.c.name : c.name, base: c.name, n: res.r && res.c ? res.c.rules.indexOf(res.r) + 1 : 0, pol: !!res.pol, rule: res.r || null, nft: !!(c.type || tfam === 'inet' || (res.r && res.r.n)) };
      return { v: res.v, at, x: res.x || {}, fam, F, nat, fwd };
    }
    if (reroute) { hooks = ['FORWARD', 'POSTROUTING']; h = -1; }
  }
  return { v: 'ACCEPT', fam, F, nat, fwd };
}

// ───────────── Docker（docker-ce 27.5 的 libnetwork：預設的 bridge 網路 docker0，userland-proxy 開著，ip6tables 開著） ─────────────
export const DOCKER_IF = 'docker0', DOCKER_NET = '172.17.0.0/16';
const ISO1 = 'DOCKER-ISOLATION-STAGE-1', ISO2 = 'DOCKER-ISOLATION-STAGE-2', DUSER = 'DOCKER-USER';
function chainAdd(t, name) { let c = chainOf(t, name); if (!c) { c = { name, h: t.hs++, rules: [] }; t.chains.push(c); } return c; }
const mkRule = (t, o) => ({ h: t.hs++, p: null, m: [], j: null, ...o });
const insR = (t, c, o) => { const r = mkRule(t, o); c.rules.unshift(r); return r; };
const appR = (t, c, o) => { const r = mkRule(t, o); c.rules.push(r); return r; };
/** dockerd 起來的時候建的鏈與規則，照 libnetwork 做的順序（-I 的插在最前面） */
function dockerBase(nf) {
  // setupIPChains（IPv4、IPv6 各一次）：nat 與 filter 的 DOCKER、兩條隔離鏈（各一條 RETURN）
  for (const fam of FAMS) {
    const nat = tableMut(nf, fam, 'nat'), t = tableMut(nf, fam, 'filter');
    chainAdd(nat, 'DOCKER'); chainAdd(t, 'DOCKER');
    appR(t, chainAdd(t, ISO1), { j: 'RETURN' }); appR(t, chainAdd(t, ISO2), { j: 'RETURN' });
  }
  // setupIPForwarding：ip_forward 原本是 0，打開它，iptables -P FORWARD DROP（這時才建立 filter 的 FORWARD 鏈）；ip6tables 開著，IPv6 的也是
  for (const fam of FAMS) builtinAdd(tableOf(nf, fam, 'filter'), 'filter', 'FORWARD', nf).policy = 'DROP';
  // 預設的 bridge 網路（只有 IPv4）：setupIPTablesInternal、ProgramChain、EnsureJumpRule（nat 的內建鏈也是第一次 -I / -A 才建立）
  const nat = tableOf(nf, 'ip', 'nat'), t = tableOf(nf, 'ip', 'filter'), fw = chainOf(t, 'FORWARD');
  insR(nat, builtinAdd(nat, 'nat', 'POSTROUTING', nf), { s: DOCKER_NET, o: DOCKER_IF, on: true, j: 'MASQUERADE' });
  insR(nat, chainOf(nat, 'DOCKER'), { i: DOCKER_IF, j: 'RETURN' });
  insR(t, fw, { i: DOCKER_IF, o: DOCKER_IF, j: 'ACCEPT' });
  insR(t, fw, { i: DOCKER_IF, o: DOCKER_IF, on: true, j: 'ACCEPT' });
  appR(nat, builtinAdd(nat, 'nat', 'PREROUTING', nf), { m: [{ n: 'addrtype', dst: ['LOCAL'] }], j: 'DOCKER' });
  appR(nat, builtinAdd(nat, 'nat', 'OUTPUT', nf), { d: '127.0.0.0/8', dn: true, m: [{ n: 'addrtype', dst: ['LOCAL'] }], j: 'DOCKER' });
  insR(t, fw, { o: DOCKER_IF, j: 'DOCKER' });
  insR(t, fw, { o: DOCKER_IF, m: [{ n: 'conntrack', st: ['RELATED', 'ESTABLISHED'] }], j: 'ACCEPT' });
  insR(t, fw, { j: ISO1 });
  // 網路之間的隔離（setINC：先 IPv6 再 IPv4）
  for (const fam of ['ip6', 'ip']) {
    const x = tableOf(nf, fam, 'filter');
    insR(x, chainOf(x, ISO1), { i: DOCKER_IF, o: DOCKER_IF, on: true, j: ISO2 });
    insR(x, chainOf(x, ISO2), { o: DOCKER_IF, j: 'DROP' });
  }
  // DOCKER-USER：給使用者放自己的規則（dockerd 不會動裡面的東西），跳過去的那一條永遠在 FORWARD 的最上面
  for (const fam of FAMS) { const x = tableOf(nf, fam, 'filter'); appR(x, chainAdd(x, DUSER), { j: 'RETURN' }); insR(x, chainOf(x, 'FORWARD'), { j: DUSER }); }
}
/**
 * 容器啟動、停止：dockerd 加上、刪掉這個容器每一個發佈的埠的三條規則（setPerPortNAT、setPerPortForwarding）。
 * 規則上的 dk 記著是誰的（不會印出來）；使用者刪掉的鏈就加不上去（真的 dockerd 會啟動失敗，這裡略過）
 */
function dockerSync(dev, nf) {
  const want = new Map();
  for (const c of (dev.docker && dev.docker.containers) || []) {
    if (c.state !== 'running') continue;
    for (const p of c.publish || []) want.set(`${c.id}|${p.proto || 'tcp'}|${p.hostIp || '0.0.0.0'}|${p.host}|${p.ctr}`, { c, p });
  }
  const key = [...want.keys()].join(',');
  if (nf.dk === key) return;
  nf.dk = key;
  const nat = tableOf(nf, 'ip', 'nat'), t = tableOf(nf, 'ip', 'filter'), have = new Set();
  for (const x of [nat, t]) for (const ch of x ? x.chains : []) { ch.rules = ch.rules.filter((r) => !r.dk || want.has(r.dk)); for (const r of ch.rules) if (r.dk) have.add(r.dk); }
  for (const [k, { c, p }] of want) {
    if (have.has(k)) continue;
    const pr = p.proto || 'tcp', cip = `${c.ip}/32`, nd = chainOf(nat, 'DOCKER'), post = chainOf(nat, 'POSTROUTING'), fd = chainOf(t, 'DOCKER');
    const any = !p.hostIp || p.hostIp === '0.0.0.0'; // 0.0.0.0 寫成 -d 0/0（任何位址）
    if (nd) appR(nat, nd, { dk: k, ...(any ? {} : { d: `${p.hostIp}/32` }), i: DOCKER_IF, in: true, p: pr, m: [{ n: pr, dp: [p.host, p.host] }], j: 'DNAT', x: { to: `${c.ip}:${p.ctr}` } });
    if (post) appR(nat, post, { dk: k, s: cip, d: cip, p: pr, m: [{ n: pr, dp: [p.ctr, p.ctr] }], j: 'MASQUERADE' });
    if (fd) appR(t, fd, { dk: k, d: cip, i: DOCKER_IF, in: true, o: DOCKER_IF, p: pr, m: [{ n: pr, dp: [p.ctr, p.ctr] }], j: 'ACCEPT' });
  }
}
/** DNAT 的 --to-destination：'172.17.0.2:80'、'10.0.0.5'、':8080'、'[2001:db8::1]:80' → { ip（null：不改位址）, port（null：不改埠） } */
export function natTo(to, v6) {
  const m = /^(?:\[([^\]]+)\]|([^:[\]]*))(?::(\d+)(?:-\d+)?(?:\/\d+)?)?$/.exec(String(to || ''));
  if (!m && v6) { const ip = parseIp6(to); return { ip: ip ?? null, port: null }; }
  if (!m) return { ip: null, port: null };
  const a = (m[1] || m[2] || '').split('-')[0];
  return { ip: a ? (v6 ? parseIp6(a) : parseIp(a)) ?? null : null, port: m[3] != null ? +m[3] : null };
}
/** 這個封包（新連線的第一個、目的是這台主機）在 nat 表 PREROUTING 會被 DNAT 成哪裡（連線追蹤記得的那一份：後面的封包、回應都照它） */
function dnatOf(state, dev, nf, fam, F) {
  const t = tableOf(nf, fam, 'nat');
  if (!t) return null;
  const q = QQ;
  QQ = true;
  try {
    const r = runHook(state, dev, t, 'PREROUTING', { ...F, ct: 'NEW' }, fam, 'nat');
    return r.nat === 'DNAT' ? r : null;
  } finally { QQ = q; }
}
const inDockerNet = (ip) => typeof ip === 'number' && (ip >>> 16) === 0xac11;

// ───────────── LOG（核心的 nf_log_syslog：寫進 dmesg / journalctl -k） ─────────────
const hex2 = (n) => n.toString(16).padStart(2, '0');
/** LOG 的旗標（--log-tcp-sequence 1、--log-tcp-options 2、--log-ip-options 4、--log-uid 8、--log-macdecode 32） */
export const LOG_F = { TCPSEQ: 1, TCPOPT: 2, IPOPT: 4, UID: 8, MACDECODE: 32 };
/** 一行核心的紀錄：照 Linux 6.8 net/netfilter/nf_log_syslog.c 的 dump_ipv4_packet / dump_ipv6_packet */
export function logText(F, x) {
  const pkt = F.pkt, fl = x.flags || 0;
  // pcap.js 的 frameBytes 的 len 是整個 Ethernet 訊框（IP 的長度再加 14 個位元組的表頭）；F.len 是 IP 的長度（計數器的 bytes 也是）
  const frame = { ...pkt, len: (F.len || ipLen(pkt)) + 14, v6: F.v6, smac: F.smac || '00:00:00:00:00:00', dmac: F.dmac || '00:00:00:00:00:00', clk: NOW, ...(F.v6 ? { src6: pkt.src, dst6: pkt.dst } : {}) };
  let b;
  try { b = frameBytes(F.frame ? { ...F.frame, clk: NOW } : frame); } catch { b = null; }
  let s = `${x.prefix || ''}IN=${F.in} OUT=${F.out} `;
  if (F.in && b) s += (fl & LOG_F.MACDECODE ? `MACSRC=${macAt(b, 6)} MACDST=${macAt(b, 0)} MACPROTO=${hex2(b[12])}${hex2(b[13])} ` : `MAC=${Array.from(b.slice(0, 14), hex2).join(':')} `);
  if (!b) return s + (F.v6 ? `SRC=${fmtIp6(pkt.src)} DST=${fmtIp6(pkt.dst)} ` : `SRC=${fmtIp(pkt.src)} DST=${fmtIp(pkt.dst)} `);
  return s + (F.v6 ? dump6(b, 14, fl) : dump4(b, 14, fl, true));
}
const macAt = (b, o) => Array.from(b.slice(o, o + 6), hex2).join(':');
const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
function dump4(b, o, fl, top) {
  if (b.length < o + 20) return 'TRUNCATED';
  const ihl = (b[o] & 15) * 4, tos = b[o + 1], len = u16(b, o + 2), id = u16(b, o + 4), fo = u16(b, o + 6), ttl = b[o + 8], proto = b[o + 9];
  let s = `SRC=${b.slice(o + 12, o + 16).join('.')} DST=${b.slice(o + 16, o + 20).join('.')} `;
  s += `LEN=${len} TOS=0x${hex2(tos & 0x1e).toUpperCase()} PREC=0x${hex2(tos & 0xe0).toUpperCase()} TTL=${ttl} ID=${id} `;
  if (fo & 0x8000) s += 'CE ';
  if (fo & 0x4000) s += 'DF ';
  if (fo & 0x2000) s += 'MF ';
  if (fo & 0x1fff) s += `FRAG:${fo & 0x1fff} `;
  const p = o + ihl, frag = (fo & 0x1fff) !== 0, left = b.length - p;
  if (proto === 6) {
    s += 'PROTO=TCP ';
    if (frag) return s;
    if (left < 20) return s + `INCOMPLETE [${left} bytes] `;
    s += `SPT=${u16(b, p)} DPT=${u16(b, p + 2)} `;
    if (fl & LOG_F.TCPSEQ) s += `SEQ=${u32(b, p + 4)} ACK=${u32(b, p + 8)} `;
    const f = b[p + 13];
    s += `WINDOW=${u16(b, p + 14)} RES=0x${hex2((b[p + 12] & 0x0e) >> 1)} `;
    for (const [bit, n] of [[0x80, 'CWR'], [0x40, 'ECE'], [0x20, 'URG'], [0x10, 'ACK'], [0x08, 'PSH'], [0x04, 'RST'], [0x02, 'SYN'], [0x01, 'FIN']]) if (f & bit) s += n + ' ';
    s += `URGP=${u16(b, p + 18)} `;
    const doff = (b[p + 12] >> 4) * 4;
    if (fl & LOG_F.TCPOPT && doff > 20) s += `OPT (${Array.from(b.slice(p + 20, p + doff), (x) => hex2(x).toUpperCase()).join('')}) `;
    return s;
  }
  if (proto === 17 || proto === 136) {
    s += proto === 17 ? 'PROTO=UDP ' : 'PROTO=UDPLITE ';
    if (frag) return s;
    if (left < 8) return s + `INCOMPLETE [${left} bytes] `;
    return s + `SPT=${u16(b, p)} DPT=${u16(b, p + 2)} LEN=${u16(b, p + 4)} `;
  }
  if (proto === 1) {
    s += 'PROTO=ICMP ';
    if (frag) return s;
    if (left < 4) return s + `INCOMPLETE [${left} bytes] `;
    const t = b[p], c = b[p + 1];
    s += `TYPE=${t} CODE=${c} `;
    if (t === 0 || t === 8) return s + `ID=${u16(b, p + 4)} SEQ=${u16(b, p + 6)} `;
    if ((t === 3 || t === 11) && top) {
      s += '[' + dump4(b, p + 8, fl, false) + '] ';
      if (t === 3 && c === 4) s += `MTU=${u16(b, p + 6)} `;
    }
    return s;
  }
  if (proto === 50) return s + `PROTO=ESP SPI=0x${u32(b, p).toString(16)} `;
  return s + `PROTO=${proto} `;
}
function dump6(b, o, fl) {
  if (b.length < o + 40) return 'TRUNCATED';
  const w = u32(b, o), plen = u16(b, o + 4), nh = b[o + 6], hl = b[o + 7];
  const a6 = (k) => { let n = 0n; for (let j = 0; j < 16; j++) n = (n << 8n) | BigInt(b[k + j]); return fmtIp6(n); };
  let s = `SRC=${a6(o + 8)} DST=${a6(o + 24)} LEN=${plen + 40} TC=${(w & 0x0ff00000) >>> 20} HOPLIMIT=${hl} FLOWLBL=${w & 0xfffff} `;
  const p = o + 40, left = b.length - p;
  if (nh === 6) {
    s += 'PROTO=TCP ';
    if (left < 20) return s + `INCOMPLETE [${left} bytes] `;
    s += `SPT=${u16(b, p)} DPT=${u16(b, p + 2)} `;
    if (fl & LOG_F.TCPSEQ) s += `SEQ=${u32(b, p + 4)} ACK=${u32(b, p + 8)} `;
    const f = b[p + 13];
    s += `WINDOW=${u16(b, p + 14)} RES=0x${hex2((b[p + 12] & 0x0e) >> 1)} `;
    for (const [bit, n] of [[0x80, 'CWR'], [0x40, 'ECE'], [0x20, 'URG'], [0x10, 'ACK'], [0x08, 'PSH'], [0x04, 'RST'], [0x02, 'SYN'], [0x01, 'FIN']]) if (f & bit) s += n + ' ';
    return s + `URGP=${u16(b, p + 18)} `;
  }
  if (nh === 17) return s + 'PROTO=UDP ' + (left < 8 ? `INCOMPLETE [${left} bytes] ` : `SPT=${u16(b, p)} DPT=${u16(b, p + 2)} LEN=${u16(b, p + 4)} `);
  if (nh === 58) {
    s += 'PROTO=ICMPv6 ';
    if (left < 8) return s + `INCOMPLETE [${left} bytes] `;
    const t = b[p], c = b[p + 1];
    s += `TYPE=${t} CODE=${c} `;
    if (t === 128 || t === 129) s += `ID=${u16(b, p + 4)} SEQ=${u16(b, p + 6)} `;
    else if (t === 2) s += `MTU=${u32(b, p + 4)} `;
    return s;
  }
  return s + `PROTO=${nh} `;
}
/** LOG 目標：核心印一行（--log-level 預設 4 = warning），journald 收進來（_TRANSPORT=kernel） */
function logPacket(state, dev, x, F) {
  if (QQ || !state) return;
  jrAdd(state, dev.id, { k: 'kern', m: logText(F, x), p: x.level ?? 4 });
}
/** nft 的 log（nft_log.c）：有 group 的是 nfnetlink_log（交給使用者空間的程式，沒有人收就沒了）、level audit 寫進稽核紀錄，其他和 LOG 一樣印到核心的紀錄 */
function nftLog(state, dev, s, F) {
  if (s.group != null || s.level === 8) return;
  logPacket(state, dev, { prefix: s.prefix || '', level: s.level ?? 4, flags: s.flags || 0 }, F);
}
/** nft 的 limit（nft_limit.c）：封包的權杖桶裝 burst 個、每 unit/rate 秒補一個；位元組的桶裝 rate + burst 個位元組 */
function nftLimit(s, F) {
  const per = s.unit / (s.rate || 1), cap = s.bytes ? s.rate + (s.burst || 0) : s.burst || 5, cost = s.bytes ? F.len || 0 : 1;
  let b = TOK.get(s);
  if (!b) b = { tok: cap, t: NOW };
  const tok = Math.min(cap, b.tok + (NOW - b.t) / (s.bytes ? s.unit / (s.rate || 1) : per));
  if (tok < cost) { if (!QQ) TOK.set(s, { tok, t: NOW }); return false; }
  if (!QQ) TOK.set(s, { tok: tok - cost, t: NOW });
  return true;
}

// ───────────── 規則寫成 iptables -S 的樣子（遊戲的說明也用這個） ─────────────
/** 位址寫成存檔的樣子（save_ipv4_addr、save_ipv6_addr）：一定帶著前綴長度（10.0.0.1/32）；遮罩不連續的寫成 /255.0.255.0 */
export function addrSave(s) {
  const c = netOfStr(s);
  if (!c) return s;
  return (c.v6 ? fmtIp6(c.net) : fmtIp(c.net)) + '/' + (c.bits >= 0 ? c.bits : c.v6 ? fmtIp6(c.mask) : fmtIp(c.mask));
}
const TFLAG_NAMES = [['FIN', 1], ['SYN', 2], ['RST', 4], ['PSH', 8], ['ACK', 16], ['URG', 32]];
/** libxt_tcp.c 的 print_tcpf：FIN,SYN,RST,PSH,ACK,URG 的順序；沒有就是 NONE */
export function tcpfText(f) {
  if (f === 0x3f) return 'FIN,SYN,RST,PSH,ACK,URG';
  const l = TFLAG_NAMES.filter(([, b]) => f & b).map(([n]) => n);
  return l.length ? l.join(',') : 'NONE';
}
const portSave = (r) => (r[0] === r[1] ? `${r[0]}` : `${r[0]}:${r[1]}`);
/** tcp / udp 的 save：範圍是 0:65535（等於沒設）就不寫，連反向的 ! 也不寫 */
const portOpt = (name, r, inv) => (r && (r[0] !== 0 || r[1] !== 65535) ? `${inv ? ' !' : ''} --${name} ${portSave(r)}` : '');
const LIMIT_SEC = { second: 1, minute: 60, hour: 3600, day: 86400 };
/** libxt_limit.c 的 print_rate：「每單位幾個」換算成核心的平均間隔再換回來（60/min 會變成 1/sec） */
export function limitNorm(n, per) {
  const avg = Math.floor((10000 * (LIMIT_SEC[per] || 1)) / (n || 1));
  const R = [['day', 86400], ['hour', 3600], ['min', 60], ['sec', 1]];
  let i = 1;
  for (; i < R.length; i++) { const m = R[i][1] * 10000; if (avg > m || Math.floor(m / avg) < m % avg) break; }
  return { n: Math.floor((R[i - 1][1] * 10000) / avg), unit: R[i - 1][0], per: { day: 'day', hour: 'hour', min: 'minute', sec: 'second' }[R[i - 1][0]] };
}
const ttlSave = (k, m) => (m.op === 'ne' ? ` ! --${k}-eq ${m.v}` : ` --${k}-${m.op} ${m.v}`);
/** 每個比對模組存檔的樣子（-S、iptables-save） */
export const MATCH_SAVE = {
  tcp: (m) => portOpt('sport', m.sp, m.spn) + portOpt('dport', m.dp, m.dpn)
    + (m.opt || m.optn ? `${m.optn ? ' !' : ''} --tcp-option ${m.opt || 0}` : '') + (m.fl && (m.fl.mask || m.fl.n) ? `${m.fl.n ? ' !' : ''} --tcp-flags ${tcpfText(m.fl.mask)} ${tcpfText(m.fl.cmp)}` : ''),
  udp: (m) => portOpt('sport', m.sp, m.spn) + portOpt('dport', m.dp, m.dpn),
  icmp: (m) => `${m.not ? ' !' : ''}` + (m.type === 255 && !m.code ? ' --icmp-type any' : ` --icmp-type ${m.type}${m.code ? `/${m.code[0]}` : ''}`),
  icmp6: (m) => `${m.not ? ' !' : ''} --icmpv6-type ${m.type}${m.code ? `/${m.code[0]}` : ''}`,
  conntrack: (m) => (m.st ? `${m.stn ? ' !' : ''} --ctstate ${m.st.join(',')}` : '') + (m.ctp != null ? `${m.ctpn ? ' !' : ''} --ctproto ${m.ctp}` : '') + (m.dir ? ` --ctdir ${m.dir}` : ''),
  state: (m) => `${m.not ? ' !' : ''} --state ${m.st.join(',')}`,
  multiport: (m) => `${m.not ? ' !' : ''} --${m.dir} ${m.ports.map(portSave).join(',')}`,
  comment: (m) => ` --comment ${quoteSave(m.c)}`,
  limit: (m) => { const r = limitNorm(m.avg, m.per); return ` --limit ${r.n}/${r.unit}${(m.burst ?? 5) !== 5 ? ` --limit-burst ${m.burst}` : ''}`; },
  addrtype: (m) => (m.src ? `${m.srcn ? ' !' : ''} --src-type ${m.src.join(',')}` : '') + (m.dst ? `${m.dstn ? ' !' : ''} --dst-type ${m.dst.join(',')}` : '') + (m.lin ? ' --limit-iface-in' : '') + (m.lout ? ' --limit-iface-out' : ''),
  iprange: (m) => (m.src ? `${m.srcn ? ' !' : ''} --src-range ${m.src.a}-${m.src.b}` : '') + (m.dst ? `${m.dstn ? ' !' : ''} --dst-range ${m.dst.a}-${m.dst.b}` : ''),
  mac: (m) => `${m.not ? ' !' : ''} --mac-source ${m.mac.toLowerCase()}`,
  pkttype: (m) => `${m.not ? ' !' : ''} --pkt-type ${m.t}`,
  ttl: (m) => ttlSave('ttl', m),
  hl: (m) => ttlSave('hl', m),
  length: (m) => `${m.not ? ' !' : ''} --length ${portSave(m.r)}`,
  mark: (m) => `${m.not ? ' !' : ''} --mark 0x${m.v.toString(16)}${m.mask !== 0xffffffff ? `/0x${m.mask.toString(16)}` : ''}`,
  rt: (m) => (m.type != null ? `${m.not ? ' !' : ''} --rt-type ${m.type}` : ''),
  // libxt_recent 的 recent_save：IPv6 的遮罩照 IPv6 的寫法（預設是 128 個 1）
  recent: (m, fam) => `${m.not ? ' !' : ''} --${m.op === 'set' ? 'set' : m.op === 'check' ? 'rcheck' : m.op}${m.seconds ? ` --seconds ${m.seconds}` : ''}${m.reap ? ' --reap' : ''}${m.hitcount ? ` --hitcount ${m.hitcount}` : ''}${m.rttl ? ' --rttl' : ''} --name ${m.name || 'DEFAULT'} --mask ${m.maskText || (fam === 'ip6' ? 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff' : '255.255.255.255')} ${m.rdest ? '--rdest' : '--rsource'}`,
};
/** 存檔時引號的規則（libxtables 的 xtables_save_string）：只有英數字、_、- 才不加引號；其他加雙引號，裡面的 " \ ' 前面加反斜線 */
export function quoteSave(v) {
  const s = String(v);
  if (/^[_\-0-9a-zA-Z]+$/.test(s)) return s;
  return '"' + s.replace(/(["\\'])/g, '\\$1') + '"';
}
/** 目標的選項存檔的樣子 */
const natFlags = (x) => (x.random ? ' --random' : '') + (x.fully ? ' --random-fully' : '') + (x.persistent ? ' --persistent' : '');
export const TARGET_SAVE = {
  REJECT: (x, fam) => ` --reject-with ${x.with || (fam === 'ip6' ? 'icmp6-port-unreachable' : 'icmp-port-unreachable')}`,
  LOG: (x) => (x.prefix ? ` --log-prefix ${quoteSave(x.prefix)}` : '') + (x.level != null && x.level !== 4 ? ` --log-level ${x.level}` : '')
    + (x.flags & LOG_F.TCPSEQ ? ' --log-tcp-sequence' : '') + (x.flags & LOG_F.TCPOPT ? ' --log-tcp-options' : '') + (x.flags & LOG_F.IPOPT ? ' --log-ip-options' : '') + (x.flags & LOG_F.UID ? ' --log-uid' : '') + (x.flags & LOG_F.MACDECODE ? ' --log-macdecode' : ''),
  DNAT: (x) => (x.to != null ? ` --to-destination ${x.to}` : '') + natFlags(x),
  SNAT: (x) => (x.to != null ? ` --to-source ${x.to}` : '') + natFlags(x),
  REDIRECT: (x) => (x.port != null ? ` --to-ports ${x.port}` : '') + natFlags(x),
  MASQUERADE: (x) => (x.port != null ? ` --to-ports ${x.port}` : '') + natFlags(x),
};
/** 一條規則寫成 -A 鏈 … 的樣子（nft_ipv4_save_rule：-s -d -i -o -p -f、比對、[-c 封包 位元組]、-j / -g）；cnt：iptables -v -S 的 -c */
export function ruleSpec(chain, r, fam, cnt) {
  const inv = (n) => (n ? ' !' : '');
  let s = `-A ${chain}`;
  if (r.s) s += `${inv(r.sn)} -s ${addrSave(r.s)}`;
  if (r.d) s += `${inv(r.dn)} -d ${addrSave(r.d)}`;
  if (r.i) s += `${inv(r.in)} -i ${r.i}`;
  if (r.o) s += `${inv(r.on)} -o ${r.o}`;
  if (r.p != null) s += `${inv(r.pn)} -p ${r.p}`;
  if (r.f != null) s += `${r.f === false ? ' !' : ''} -f`;
  for (const m of r.m || []) s += ` -m ${m.n === 'icmp6' ? 'icmp6' : m.n}${(MATCH_SAVE[m.n] || (() => ''))(m, fam)}`;
  if (cnt) s += ` -c ${cnt.p} ${cnt.b}`;
  if (r.j) s += ` ${r.g ? '-g' : '-j'} ${r.j}${(TARGET_SAVE[r.j] || (() => ''))(r.x || {}, fam)}`;
  return s;
}
/** 遊戲的說明：封包被這台主機的哪一條規則擋下來 */
export function nfWhy(dev, v) {
  const tool = v.fam === 'ip6' ? 'ip6tables' : 'iptables', a = v.at, act = v.v === 'DROP' ? '丟掉（DROP：送的人什麼都收不到，只能等到逾時）' : `拒絕（REJECT ${v.x.with || (v.fam === 'ip6' ? 'icmp6-port-unreachable' : 'icmp-port-unreachable')}）`;
  const where = a.table === 'filter' ? `${a.chain} 鏈` : `${a.table} 表的 ${a.chain} 鏈`;
  const fwd = v.fwd ? (v.F && v.F.in === DOCKER_IF ? '（容器回的封包是從 docker0 轉送出去的：走 FORWARD，不經過 OUTPUT）' : '（發佈給容器的埠：封包在 nat 表的 PREROUTING 被 DNAT 成容器的位址，接下來走的是 FORWARD 鏈、不是 INPUT —— 所以 INPUT 與 ufw 的規則管不到它，要擋得寫在 DOCKER-USER）') : '';
  if (a.nft) {
    // nft 的表（或是 nft 加進 iptables 的表的規則）：用 nft list 的寫法說
    const tw = `table ${a.fam} ${a.table} 的 ${a.chain} 鏈`, nact = v.v === 'DROP' ? '丟掉（drop：送的人什麼都收不到，只能等到逾時）' : `拒絕（reject：送回 ${v.x.with || 'icmp-port-unreachable'}）`;
    if (a.pol) return `${dev.name} 的 nftables：${tw}沒有任何一條規則放行這個封包，走到最後是鏈的預設政策 policy drop，封包被${nact}${fwd}`;
    const txt = a.rule && a.rule.n ? ruleText(a.rule, { fam: a.fam }) : ruleSpec(a.chain, a.rule, v.fam);
    return `${dev.name} 的 nftables：${tw}裡 handle ${a.rule ? a.rule.h : '?'} 的規則（${txt}）把封包${nact}${fwd}`;
  }
  if (a.pol) return `${dev.name} 的 ${tool}：${where}沒有任何一條規則放行這個封包，走到最後是預設政策 ${a.chain === v.at.chain ? (chainPolicy(dev, a.fam || v.fam, a.table, a.chain) || 'DROP') : 'DROP'}，封包被${act}${fwd}${ufwWhy(dev, v)}`;
  return `${dev.name} 的 ${tool}：${where}的第 ${a.n} 條規則（${ruleSpec(a.chain, a.rule, v.fam)}）把封包${act}${fwd}${ufwWhy(dev, v)}`;
}
/** 擋下來的是 ufw 建的那一套鏈：用 ufw 的說法再講一次（Default 的政策、ufw deny 的規則、limit 的 ufw-user-limit） */
function ufwWhy(dev, v) {
  const a = v.at, fam = a.fam || v.fam, p = fam === 'ip6' ? 'ufw6' : 'ufw';
  if (a.table !== 'filter' || !chainOf(tableOf(nfOf(dev), fam, 'filter'), `${p}-user-input`)) return '';
  const F = v.F || {}, proto = F.pnum === 6 ? 'tcp' : F.pnum === 17 ? 'udp' : null, port = proto && F.dport != null ? `${F.dport}/${proto}` : null;
  // TFTP 伺服器從新的埠送來的資料：這台收的埠每次都不一樣，放行一個埠沒有用，要照來源放行
  const allow = F.pkt && F.pkt.toSock ? `sudo ufw allow proto udp from ${fam === 'ip6' ? fmtIp6(F.src) : fmtIp(F.src)}（TFTP 的資料是伺服器從新的埠連過來，這台收的埠每次都不一樣，所以照來源放行）` : port ? `sudo ufw allow ${port}` : 'sudo ufw allow …';
  if (a.chain === `${p}-user-limit`) return `。這是 ufw limit 的規則：同一個來源 30 秒內第 6 次連進來就被拒絕（ufw-user-limit 的 REJECT），過一陣子再連就好`;
  if (a.chain.startsWith(`${p}-user-`)) return `。這是 ufw 的規則（sudo ufw status numbered 看得到是哪一條，sudo ufw delete 編號 刪掉）`;
  if (a.chain.startsWith(`${p}-reject-`)) return `。這台的 ufw 啟用中，Default 的政策是 reject：沒有放行它的規則，就由 ${a.chain} 拒絕。要放行：${allow}`;
  if (a.chain.startsWith(`${p}-skip-to-policy-`)) return `。這是 ufw 的 after${fam === 'ip6' ? '6' : ''}.rules：NetBIOS、DHCP、廣播這幾種常見的封包不記錄，直接照 Default 的政策處理`;
  if (a.chain.startsWith(`${p}-`)) return `。這條是 ufw 的 ${a.chain.includes('before') ? 'before' : 'after'}${fam === 'ip6' ? '6' : ''}.rules 裡的（ufw 啟用時就載入的固定規則）`;
  if (a.pol && a.chain === 'INPUT') return `。這台的 ufw 啟用中：沒有放行它的規則（ufw-user-input 裡沒有符合的），走到最後就是 ufw 的 Default: deny (incoming)。要放行：${allow}`;
  if (a.pol && a.chain === 'FORWARD' && !v.fwd) return '。這台的 ufw 啟用中：轉送的封包要 ufw route allow 的規則（Default 的 routed 是 deny）';
  return '';
}
function chainPolicy(dev, fam, table, chain) {
  const c = chainOf(tableOf(nfOf(dev), fam, table), chain);
  return c && c.policy;
}
