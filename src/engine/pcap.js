// 把擷取到的訊框匯出成 .pcap（libpcap 格式，Ethernet），可以直接用真的 Wireshark 打開。
// 每個訊框依照它的欄位組出真正的位元組：Ethernet（含 802.1Q）、ARP、IPv4、ICMP、TCP、UDP、DNS、DHCP、STP、CDP、LLDP、DTP、LACP、UDLD、VTP，
// 還有路由協定與 FHRP 的 Hello（OSPF、EIGRP、RIP、HSRP、VRRP、GLBP、PIM、IGMP）；
// IP、ICMP、TCP、UDP 的檢查碼都算好。內容是模擬出來的：Telnet / FTP / HTTP 放明文，SSH、TLS、ESP 放亂數（本來就看不懂）。

import { parseIp6 } from './ip6.js';

const macBytes = (m) => String(m || '00:00:00:00:00:00').split(/[:.-]/).join('').padEnd(12, '0').match(/../g).map((x) => parseInt(x, 16) || 0);
const u16 = (n) => [(n >>> 8) & 255, n & 255];
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const h32 = (s) => { let x = 2166136261; for (let k = 0; k < s.length; k++) { x ^= s.charCodeAt(k); x = Math.imul(x, 16777619); } return x >>> 0; };
/** 模擬世界開始的那一刻（engine/ops.js 的 SIM_EPOCH），秒 */
const EPOCH_S = Date.UTC(2026, 0, 5, 1, 0, 0) / 1000;
/** 訊框的時間（模擬時鐘的秒數）：擷取下來的有 clk；匯出的舊資料只有 t */
const clkOf = (f) => f.clk ?? f.t ?? 0;
/** 一條 TCP 連線（用戶端 > 伺服器），兩個方向的訊框算出同一個 */
const connKey = (f) => {
  const a = f.v6 ? f.src6 : f.src, b = f.v6 ? f.dst6 : f.dst;
  return f.reply ? `${b}.${f.dport}>${a}.${f.sport}` : `${a}.${f.sport}>${b}.${f.dport}`;
};
/** SYN：沒有 ACK、RST、FIN，也不是資料 */
export const isSyn = (f) => !f.ack && !f.rst && !f.fin && !f.data && !f.bulk;
/**
 * TCP 的序號與確認號：起始序號照 Linux 的作法是雜湊出來的（每條連線不一樣，兩邊也不一樣）。擷取畫面上的 Seq / Ack 是相對值（1 = 起始序號 + 1），
 * 封包上的 seq / ackno 也是相對值（沒有就是 1：交握剛完成）。對 SYN 回的 RST：序號 0、確認號是對方的序號 + 1
 */
const tcpNums = (f) => {
  // nmap 的 -sA：探測的序號 0、確認號是 seq32_encode（nm.aack）；對方回的 RST 的序號就是那個確認號
  if (f.nm && f.nm.aack != null) return f.reply ? [f.rstOnly ? f.nm.aack >>> 0 : 0, 0] : [0, f.nm.aack >>> 0];
  // nmap 的 -sS：SYN 的序號是 seq32_encode（nm.cisn），SYN-ACK 與 RST 的確認號照它加 1
  const k = connKey(f), c = f.nm && f.nm.cisn != null ? f.nm.cisn >>> 0 : h32(k + '|c'), sv = h32(k + '|s');
  const mine = f.reply ? sv : c, peer = f.reply ? c : sv;
  if (f.rstOnly) return [(mine + 1) >>> 0, 0];
  if (f.rst && f.seq == null) return [0, (peer + 1) >>> 0];
  if (isSyn(f)) return [mine, f.reply ? (peer + 1) >>> 0 : 0]; // SYN、SYN-ACK
  return [(mine + (f.seq ?? 1)) >>> 0, (peer + (f.ackno ?? 1)) >>> 0];
};
/**
 * Linux 的 TCP 選項：SYN / SYN-ACK 是 mss、sackOK、時間戳記、nop、wscale 7（20 個位元組），之後的區段是 nop、nop、時間戳記（12 個位元組），RST 沒有。
 * 時間戳記是毫秒，每條連線的兩邊各自加一個雜湊出來的起點（Linux 4.10 起）；ecr 是對方最後送來的那個
 */
function tcpOpts(f, mss) {
  if (f.rst) return [];
  const k = connKey(f), ms = Math.floor(clkOf(f) * 1000);
  const val = (h32(k + (f.reply ? '|ts' : '|tc')) + ms) >>> 0, ecr = (h32(k + (f.reply ? '|tc' : '|ts')) + ms) >>> 0;
  if (isSyn(f)) return [2, 4, ...u16(mss), 4, 2, 8, 10, ...u32(val), ...u32(f.reply ? ecr : 0), 1, 3, 3, 7];
  return [1, 1, 8, 10, ...u32(val), ...u32(ecr)];
}
/** 視窗：Linux 的 SYN 是 64240（IPv6 64800）、SYN-ACK 是 65160（IPv6 64260）；之後乘上 2^7 才是真的大小 */
export const tcpWin = (f, v6) => (f.rst ? 0 : isSyn(f) ? (v6 ? (f.reply ? 64260 : 64800) : f.reply ? 65160 : 64240) : v6 ? (f.reply ? 502 : 507) : f.reply ? 509 : 502);
/** TCP 的標頭（不含檢查碼）：資料位移照選項的長度 */
function tcpHead(f, v6, flags) {
  const [sq, ak] = tcpNums(f);
  const raw = f.nm && !f.reply && !f.rstOnly, mss = f.mss || (v6 ? 1440 : 1460);
  const opt = f.nm && isSyn(f) ? [2, 4, ...u16(mss)] : raw ? [] : tcpOpts(f, mss);
  const win = raw ? 1024 : f.nm && isSyn(f) ? 64240 : f.rstOnly ? 0 : tcpWin(f, v6);
  return [...u16(f.sport || 0), ...u16(f.dport || 0), ...u32(sq), ...u32(ak), ((20 + opt.length) / 4) << 4, flags, ...u16(win), 0, 0, 0, 0, ...opt];
}
/** ICMP timestamp 的時間：UTC 午夜起的毫秒 */
const msOfDay = (at) => Math.floor(((EPOCH_S + at) * 1000) % 86400000);
/** iputils 的 ping：資料的前 16 個位元組是送出的時間（struct timeval，little-endian），後面是 0x10、0x11、0x12… */
function linuxPing(n, at) {
  const u = Math.round((EPOCH_S + at) * 1e6), sec = Math.floor(u / 1e6), us = u - sec * 1e6;
  const le = (v, w) => Array.from({ length: w }, (_, k) => (k < 4 ? Math.floor(v / 2 ** (8 * k)) & 255 : 0));
  // 資料先填 0、1、2…；放得下 struct timeval（16 個位元組）的話前面換成送出的時間（ping -s 8 就只有 00 01 … 07）
  const ts = n >= 16 ? [...le(sec, 8), ...le(us, 8)] : [];
  return Array.from({ length: Math.max(0, n) }, (_, k) => (k < ts.length ? ts[k] : k & 255));
}
const ip4 = (n) => u32((n ?? 0) >>> 0);
const ascii = (s) => [...new TextEncoder().encode(String(s))];
/** 可重現的「亂數」：同一個訊框每次匯出都一樣 */
function noise(seed, n) { const o = []; let x = (seed * 2654435761) >>> 0 || 1; for (let k = 0; k < n; k++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; o.push(x & 255); } return o; }
function csum(bytes) {
  let s = 0;
  for (let k = 0; k < bytes.length; k += 2) s += (bytes[k] << 8) + (bytes[k + 1] || 0);
  while (s >>> 16) s = (s & 0xffff) + (s >>> 16);
  return (~s) & 0xffff;
}
const pad = (arr, n) => (arr.length >= n ? arr : [...arr, ...new Array(n - arr.length).fill(0)]);

function dnsName(name) { const o = []; for (const l of String(name || '').split('.').filter(Boolean)) { const b = ascii(l).slice(0, 63); o.push(b.length, ...b); } o.push(0); return o; }

// ── 路由協定與 FHRP 的 Hello（wire.js 的背景流量、hello.js 的欄位）──

const maskOf = (bits) => (bits <= 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0);
const withCsum = (b, at) => { const c = csum(b); b[at] = c >>> 8; b[at + 1] = c & 255; return b; };

/** OSPFv2 Hello：24 個位元組的標頭加上 Hello 的內容；檢查碼不含驗證欄位（MD5 的時候是 0，摘要接在封包後面） */
function ospfBytes(f) {
  const o = f.ospf, au = o.auth === 'plain' ? 1 : o.auth === 'md5' ? 2 : 0;
  const hello = [...ip4(maskOf(o.bits)), ...u16(o.hello < 1 ? 0 : o.hello), 0x02, o.prio & 255, ...u32(o.dead), ...ip4(o.dr), ...ip4(o.bdr), ...o.nbrs.flatMap((n) => ip4(n))];
  const head = [2, 1, ...u16(24 + hello.length), ...ip4(o.rid), ...ip4(o.area), 0, 0, ...u16(au)];
  if (au !== 2) { const c = csum([...head, ...hello]); head[12] = c >>> 8; head[13] = c & 255; }
  const auth = au === 1 ? pad(ascii(o.key || '').slice(0, 8), 8) : au === 2 ? [0, 0, (o.keyId || 1) & 255, 16, ...u32(0x3c7ec4a8)] : new Array(8).fill(0);
  return [...head, ...auth, ...hello, ...(au === 2 ? noise(o.rid || 5, 16) : [])];
}
/** EIGRP Hello：標頭 20 個位元組、參數 TLV（K 值與 hold time）、軟體版本 TLV */
const eigrpBytes = (f) => withCsum([2, 5, 0, 0, ...u32(0), ...u32(0), ...u32(0), ...u16(0), ...u16(f.eigrp.as), ...u16(1), ...u16(12), ...pad(f.eigrp.k.slice(0, 5), 5), 0, ...u16(f.eigrp.hold), ...u16(4), ...u16(8), 15, 2, 2, 0], 2);
/** 整數秒的欄位：設成毫秒的計時器在 HSRPv1 / VRRPv2 的封包裡寫不出來，進位成 1 秒 */
const wholeSecs = (s) => Math.max(1, Math.ceil(+s || 1)) & 255;
/** VRRPv2 的通告：驗證種類 0（沒有）、1（明文，最後 8 個位元組就是字串）、254（Cisco 的 MD5：後面再接 16 個位元組的摘要） */
function vrrpBytes(f) {
  const x = f.vrrp, type = x.auth === 'text' ? 1 : x.auth === 'md5' ? 254 : 0;
  const b = withCsum([0x21, x.vrid & 255, x.prio & 255, 1, type, wholeSecs(x.adv), 0, 0, ...ip4(x.vip), ...(type === 1 ? pad(ascii(x.key || '').slice(0, 8), 8) : new Array(8).fill(0))], 6);
  return type === 254 ? [...b, ...noise(x.vrid * 131 + x.prio, 16)] : b;
}
/** PIMv2 Hello：holdtime、generation ID、DR priority、state refresh */
const pimBytes = (f) => withCsum([0x20, 0, 0, 0, ...u16(1), ...u16(2), ...u16(f.pim.hold), ...u16(20), ...u16(4), ...u32((f.src * 2654435761) >>> 0), ...u16(19), ...u16(4), ...u32(f.pim.drPrio), ...u16(21), ...u16(4), 1, 0, 0, 0], 2);
/** IGMPv2：一般查詢 (0x11)，或主機回的 Membership Report (0x16) */
const igmpBytes = (f) => withCsum(f.igmp.type === 'report' ? [0x16, 0, 0, 0, ...ip4(f.igmp.group)] : [0x11, (f.igmp.max * 10) & 255, 0, 0, 0, 0, 0, 0], 2);
const HELLO_L4 = { ospf: ospfBytes, eigrp: eigrpBytes, vrrp: vrrpBytes, pim: pimBytes, igmp: igmpBytes };

/** HSRPv1 Hello（UDP 1985）：驗證字串是明文的 8 個位元組；MD5 的時候那 8 個位元組是 0，後面多一個 30 個位元組的 MD5 驗證 TLV（只有摘要） */
function hsrpBytes(x, src) {
  const md5 = x.auth === 'md5';
  const b = [0, 0, x.state === 'Active' ? 16 : 8, wholeSecs(x.hello), wholeSecs(x.hold), x.prio & 255, x.grp & 255, 0, ...(md5 ? new Array(8).fill(0) : pad(ascii(x.key || 'cisco').slice(0, 8), 8)), ...ip4(x.vip)];
  return md5 ? [...b, 4, 28, 1, 0, 0, 0, ...ip4(src), ...u32(0), ...noise(x.grp * 131 + x.prio, 16)] : b;
}
/** GLBP Hello（UDP 3222）：Hello TLV，有負責的虛擬 MAC 再加一個 Request/Response TLV */
function glbpBytes(x, smac) {
  const vg = x.state === 'Active' ? 32 : x.state === 'Standby' ? 16 : 4;
  const b = [1, 0, ...u16(x.grp), 0, 0, ...macBytes(smac), 1, 28, 0, vg, 0, x.prio & 255, 0, 0, ...u32(Math.round((x.hello || 3) * 1000)), ...u32(Math.round((x.hold || 10) * 1000)), ...u16(600), ...u16(14400), 0, 0, 1, 4, ...ip4(x.vip)];
  if (x.fwd) b.push(2, 20, x.fwd & 255, 32, 0, 167, x.weight & 255, 0, 0, 0, 0, 0, 0, 0, ...macBytes(x.vmac));
  // 驗證 TLV（type 3）：明文就是字串本身，MD5 是 key ID 加 16 個位元組的摘要
  if (x.auth === 'text') { const k = ascii(x.key || ''); b.push(3, 4 + k.length, 1, k.length, ...k); }
  if (x.auth === 'md5') b.push(3, 24, 2, 20, ...u32(0), ...noise(x.grp * 131 + x.prio, 16));
  return b;
}
/** RIP Response：每一筆路由 20 個位元組（v1 不帶遮罩） */
const ripBytes = (x) => [2, x.ver, 0, 0, ...x.routes.flatMap((r) => [...u16(2), ...u16(0), ...ip4(r.net), ...(x.ver === 2 ? ip4(maskOf(r.bits)) : [0, 0, 0, 0]), 0, 0, 0, 0, ...u32(r.metric)])];

/** TFTP（RFC 1350）：要求（檔名、模式）、資料（區塊編號與內容）、確認、錯誤 */
function tftpBytes(d) {
  if (d.op === 'DATA') return [0, 3, ...u16(d.block), ...noise(d.block * 131 + 69, d.n)];
  if (d.op === 'ACK') return [0, 4, ...u16(d.block)];
  if (d.op === 'ERROR') return [0, 5, ...u16(d.code), ...ascii(d.msg), 0];
  return [0, d.op === 'RRQ' ? 1 : 2, ...ascii(d.file || 'file'), 0, ...ascii(d.mode || 'octet'), 0];
}
/** UDP 的內容（依埠號） */
function udpPayload(f, want) {
  const p = (n) => f.sport === n || f.dport === n;
  // 真的位元組（nmap 的 UDP 探測與伺服器的回應，engine/udpsrv.js）
  if (f.data && f.data.kind === 'raw') return Array.from(f.data.b, (c) => c.charCodeAt(0) & 255);
  if (f.hsrp) return hsrpBytes(f.hsrp, f.src);
  if (f.glbp) return glbpBytes(f.glbp, f.smac);
  if (f.rip) return ripBytes(f.rip);
  if (p(53) && !f.natt) return dnsPayload(f);
  if (p(1812) || p(161) || p(162)) {
    const s = (f.data && f.data.snmp) || {};
    if (p(161) || p(162)) {
      // SNMPv2c：SEQUENCE { version 1, community, PDU }（PDU 簡化成空的 GetResponse / Trap）
      const comm = ascii(s.ver === 'v3' ? '' : s.community || 'public');
      const pdu = [f.dport === 162 ? 0xa7 : f.reply ? 0xa2 : 0xa5, 11, 0x02, 1, 1, 0x02, 1, 0, 0x02, 1, 0, 0x30, 0];
      const body = [0x02, 1, 1, 0x04, comm.length, ...comm, ...pdu];
      return [0x30, body.length, ...body];
    }
  }
  if (f.natt) return [...u32(f.spi || 0x1001), ...u32(1), ...noise(f.spi || 7, Math.max(0, want - 8))];
  if (f.data && f.data.kind === 'tftp') return tftpBytes(f.data);
  if (p(514)) return ascii(`<189>${f.data && f.data.text ? f.data.text : '%SYS-5-CONFIG_I: Configured from console'}`);
  return new Array(Math.max(0, want)).fill(0);
}

const DNS_TYPE = { A: 1, NS: 2, CNAME: 5, SOA: 6, PTR: 12, MX: 15, TXT: 16, AAAA: 28, SRV: 33, ANY: 255 };
const lc = (n) => String(n || '').toLowerCase().replace(/\.$/, '');
/**
 * DNS 的內容：查詢的名稱、種類與回答是 engine/sim/resolve.js 標在訊框上的 f.dns（{ name, qtype, ans, ns, rcode, aa, ra }）；
 * 沒有標的（舊的擷取）照 qname 當成 A 的查詢。識別碼照兩邊的埠號算，查詢與回應一樣；回應的旗標：QR、RD、RA（不遞迴的伺服器沒有）、AA（權威的），名稱和問題一樣的用壓縮指標
 */
export function dnsPayload(f) {
  const q = f.dns, name = q ? q.name : f.qname || 'unknown.example', qtype = DNS_TYPE[q ? q.qtype : 'A'] ?? 1;
  const id = ((f.sport ^ f.dport) * 97) & 0xffff, qn = dnsName(name);
  const rd0 = q && q.rd === false ? 0 : 1; // 不請伺服器遞迴的查詢（dig +norecurse）：查詢與回應都沒有 RD
  if (!f.reply) return [...u16(id), rd0, 0x00, ...u16(1), 0, 0, 0, 0, 0, 0, ...qn, ...u16(qtype), 0, 1];
  const ans = (q && q.ans) || [], ns = (q && q.ns) || [], ar = (q && q.ar) || []; // ar：委派附的位址 (glue)
  const fl = 0x8000 | (rd0 << 8) | (q && q.ra === false ? 0 : 0x0080) | (q && q.aa ? 0x0400 : 0) | ((q && q.rcode) || 0);
  const out = [...u16(id), ...u16(fl), ...u16(1), ...u16(ans.length), ...u16(ns.length), ...u16(ar.length), ...qn, ...u16(qtype), 0, 1];
  const nm = (n) => (lc(n) === lc(name) ? [0xc0, 0x0c] : dnsName(n));
  for (const r of [...ans, ...ns, ...ar]) {
    const v = r.value;
    let rd;
    if (r.type === 'A') rd = String(v).split('.').map((x) => +x & 255);
    else if (r.type === 'AAAA') rd = ip6Bytes(v);
    else if (r.type === 'MX') rd = [...u16(+r.pref || 10), ...dnsName(v)];
    else if (r.type === 'TXT') { const t = ascii(v).slice(0, 255); rd = [t.length, ...t]; }
    else if (r.type === 'SOA') rd = [...dnsName(v.mname), ...dnsName(v.rname), ...u32(v.serial), ...u32(v.refresh), ...u32(v.retry), ...u32(v.expire), ...u32(v.minimum)];
    else rd = dnsName(v); // CNAME、PTR、NS
    out.push(...nm(r.name), ...u16(DNS_TYPE[r.type] ?? 1), 0, 1, ...u32(Math.max(0, Math.floor(+r.ttl || 0))), ...u16(rd.length), ...rd);
  }
  return out;
}

/** DHCP（BOOTP 加上 magic cookie 與 option 53） */
function dhcpPayload(f) {
  const t = { discover: 1, offer: 2, request: 3, ack: 5, nak: 6 }[f.dhcp.type] || 1, reply = t === 2 || t >= 5;
  const b = [reply ? 2 : 1, 1, 6, 0, ...u32(parseInt(f.dhcp.xid, 16) || 0), 0, 0, 0x80, 0, 0, 0, 0, 0, ...ip4(reply ? f.dhcp.ip ?? 0 : 0), ...ip4(reply && t !== 6 ? f.src : 0), 0, 0, 0, 0];
  b.push(...pad(macBytes(reply ? f.dhcp.chaddr || f.dmac : f.smac), 16), ...new Array(192).fill(0), 0x63, 0x82, 0x53, 0x63, 53, 1, t);
  if (f.dhcp.req != null) b.push(50, 4, ...ip4(f.dhcp.req)); // option 50：要求的位址
  if (t === 6) b.push(54, 4, ...ip4(f.src));
  else if (reply) b.push(54, 4, ...ip4(f.src), 51, 4, ...u32(86400), 1, 4, 255, 255, 255, 0);
  b.push(255);
  return pad(b, 300);
}

/**
 * HTTP 的要求與回應（主機的 curl / wget）：d = { kind: 'http', text, off } —— text 是整個要求或回應（標頭與本體），這個區段裝的是從第 off 個位元組開始的那一段；
 * 一個回應切成好幾個區段時，每個區段的 text 是同一個字串，這裡才換成位元組（最近用過的留著，不用每個區段重算）
 */
let httpLast = { text: null, bytes: [] };
export function httpBytes(d) {
  if (httpLast.text !== d.text) httpLast = { text: d.text, bytes: ascii(d.text) };
  return httpLast.bytes;
}
/** 這個區段之後還有同一次寫入的資料：Linux 只在最後一個區段設 PSH */
const httpMore = (f, room) => !!(f.data && f.data.kind === 'http' && (f.data.off || 0) + room < httpBytes(f.data).length);
/** 裝滿的資料區段（沒有指定內容）：SSH、TLS 是加密過的（看起來是亂數），其他（FTP-DATA、檔案）是 0 */
function bulkPayload(f, room) {
  const p = (n) => f.sport === n || f.dport === n;
  return p(22) || p(443) || p(10443) ? tcpPayload({ ...f, data: {} }, room).slice(0, Math.max(0, room)) : new Array(Math.max(0, room)).fill(0);
}

function tcpPayload(f, want) {
  const p = (n) => f.sport === n || f.dport === n, d = f.data;
  if (!d) return new Array(Math.max(0, want)).fill(0);
  if (d.kind === 'http') { const off = d.off || 0; return httpBytes(d).slice(off, off + Math.max(0, want)); }
  if (d.kind === 'raw') return Array.from(d.b, (c) => c.charCodeAt(0) & 255);
  if (d.req != null || d.rsp != null || d.kind === 'ftpdata') return ascii(String(d.req ?? d.rsp ?? d.text ?? '').split('\n').join('\r\n') + '\r\n'); // FTP：一行一行的明文
  if (p(23)) return ascii(d.kind === 'login' ? `${d.user}\r\n${d.pass}\r\n` : d.kind === 'cmd' ? `${d.text}\r\n` : 'Router#\r\n');
  if (p(80)) return ascii(f.reply ? 'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n' : `GET / HTTP/1.1\r\nHost: ${f.host || 'www.example.com'}\r\n\r\n`);
  const n = Math.max(16, want);
  if (p(443) || p(10443)) return [0x17, 0x03, 0x03, ...u16(n - 5), ...noise(f.sport + f.dport, n - 5)];
  return noise(f.sport * 31 + f.dport, n); // SSH 等加密的內容
}

/** IPv6 位址（字串）→ 16 個位元組 */
function ip6Bytes(s) {
  const n = parseIp6(String(s || '')) ?? 0n, o = [];
  for (let k = 15; k >= 0; k--) o.push(Number((n >> BigInt(k * 8)) & 0xffn));
  return o;
}

/**
 * IPv6 的訊框：IPv6 標頭（40 個位元組）加上 ICMPv6（鄰居探索、Echo）、TCP 或 UDP。
 * 這三種的檢查碼都要把假標頭（來源、目的、長度、Next Header）一起算進去；IPv6 的 UDP 檢查碼不能省略
 */
function frameBytes6(f, eth, tag) {
  const src = ip6Bytes(f.src6), dst = ip6Bytes(f.dst6);
  if (f.frag6) {
    // 來源切開的封包：先照完整的封包算出第四層的內容（檢查碼是整個算的），再切出這一片；IPv6 標頭的 Next Header 是 44（Fragment）
    const q = f.frag6, whole = frameBytes6({ ...f, frag6: null, len: q.total + 14 }, [], []);
    const part = whole.slice(42 + q.off, 42 + q.off + Math.max(0, f.len - 14 - tag.length - 48));
    return [...eth, ...tag, 0x86, 0xdd, 0x60, 0, 0, 0, ...u16(8 + part.length), 44, f.hl ?? 64, ...src, ...dst, whole[8], 0, ...u16(q.off | (q.more ? 1 : 0)), ...u32(q.id), ...part];
  }
  const want = Math.max(8, (f.len || 62) - 14 - tag.length - 40); // IPv6 標頭後面有幾個位元組
  let nh, l4, at;
  if (f.proto === 'icmp6') {
    const m = f.icmp6 || {};
    nh = 58; at = 2;
    if (m.type === 'ns') l4 = [135, 0, 0, 0, 0, 0, 0, 0, ...ip6Bytes(m.target), 1, 1, ...macBytes(m.lla)];
    else if (m.type === 'ra') {
      // RA：16 個位元組的標頭，加上三個選項（來源的 MAC、MTU、前綴）
      const [p, bits] = String(m.prefix || '::/64').split('/');
      l4 = [134, 0, 0, 0, 64, (m.m ? 0x80 : 0) | (m.o ? 0x40 : 0) | (m.pref === 'high' ? 0x08 : m.pref === 'low' ? 0x18 : 0), ...u16(m.life ?? 1800), ...u32(0), ...u32(0),
        1, 1, ...macBytes(m.lla), 5, 1, 0, 0, ...u32(m.mtu || 1500), ...(m.prefix === null ? [] : [3, 4, +bits || 64, 0x80 | (m.a ? 0x40 : 0), ...u32(2592000), ...u32(604800), 0, 0, 0, 0, ...ip6Bytes(p)])];
    } else if (m.type === 'na') l4 = [136, 0, 0, 0, (m.r ? 0x80 : 0) | (m.s ? 0x40 : 0) | (m.o ? 0x20 : 0), 0, 0, 0, ...ip6Bytes(m.target), 2, 1, ...macBytes(m.lla)];
    else if (m.type === 'unreach' || m.type === 'timex' || m.type === 'toobig') {
      // 錯誤訊息：type、code、檢查碼、4 個位元組（Packet Too Big 放的是下一段的 MTU，其他的沒用到），後面接著原本的封包（從 IPv6 標頭開始，放得下多少就放多少）
      const o = m.orig || {}, ol = o.len || 104;
      const whole = frameBytes6({ v6: true, proto: o.proto || 'icmp6', src6: o.src6, dst6: o.dst6, hl: o.hl, len: Math.max(ol, o.full || 0) + 14, icmp6: { type: o.reply ? 'reply' : 'echo', id: o.id, seq: o.seq }, sport: o.sport, dport: o.dport, reply: !!o.reply, ack: !!o.ack, bulk: !!o.ack && ol > 60 }, [], []).slice(2);
      l4 = [m.type === 'timex' ? 3 : m.type === 'toobig' ? 2 : 1, m.code || 0, 0, 0, ...u32(m.type === 'toobig' ? m.mtu || 1280 : 0), ...whole.slice(0, ol)];
    }
    // Linux 的 ping：前 16 個位元組是送出的時間，後面是 0x10、0x11、0x12…
    else l4 = [m.type === 'reply' ? 129 : 128, 0, 0, 0, ...u16(m.id || 1), ...u16(m.seq || 1), ...Array.from({ length: Math.max(0, want - 8) }, (_, k) => (k < 16 ? (k === 0 ? 0x5e : 0) : k & 255))];
  } else if (f.proto === 'tcp') {
    nh = 6; at = 16;
    // Linux 的 TCP（tcpHead）：SYN / SYN-ACK 帶 MSS（IPv6 的標頭比 IPv4 多 20，1500 的 MTU 是 1440）、SACK、時間戳記、Window scale；之後的區段帶時間戳記
    // 對 SYN 回的 RST：序號 0、確認號是對方的序號 + 1、視窗 0、沒有選項
    let fl = f.rst ? 0x14 : f.fin ? 0x11 : f.ack || f.data || f.bulk ? (f.data ? 0x18 : 0x10) : f.reply ? 0x12 : 0x02;
    let head = tcpHead(f, true, fl);
    const room = Math.max(0, want - head.length);
    if (fl === 0x18 && httpMore(f, room)) { fl = 0x10; head = tcpHead(f, true, fl); }
    // 內容和 IPv4 一樣：FTP 的指令與回應、HTTP 的要求與回應、加密的 SSH / TLS
    l4 = [...head, ...(f.rst || isSyn(f) ? [] : f.data ? tcpPayload(f, room) : f.bulk ? bulkPayload(f, room) : new Array(room).fill(0))];
  } else {
    nh = 17; at = 6;
    const pay = udpPayload(f, Math.max(0, want - 8));
    l4 = [...u16(f.sport || 0), ...u16(f.dport || 0), ...u16(8 + pay.length), 0, 0, ...pay];
  }
  let c = csum([...src, ...dst, ...u32(l4.length), 0, 0, 0, nh, ...l4]);
  if (nh === 17 && c === 0) c = 0xffff;
  l4[at] = c >>> 8; l4[at + 1] = c & 255;
  return [...eth, ...tag, 0x86, 0xdd, 0x60, 0, 0, 0, ...u16(l4.length), nh, f.hl ?? 64, ...src, ...dst, ...l4];
}

/** TCP 標頭照給的欄位組（nmap -O 的探測與回應，engine/osstack.js）：資料位移照選項的長度，保留位元放在第 12 個位元組的低 4 位 */
const thBytes = (f, t) => [...u16(f.sport || 0), ...u16(f.dport || 0), ...u32(t.seq >>> 0), ...u32(t.ack >>> 0), (((20 + t.opts.length) / 4) << 4) | ((t.x2 || 0) & 15), t.flags & 255, ...u16(t.win), 0, 0, ...u16(t.urp || 0), ...t.opts];
/** ICMP Echo 照給的 code、識別碼、序號，資料是 dlen 個 0（nmap 的 IE 探測；回覆照抄） */
const ihBytes = (reply, h) => [reply ? 0 : 8, h.code || 0, 0, 0, ...u16(h.id || 0), ...u16(h.seq || 0), ...new Array(h.dlen || 0).fill(0)];
/** 第四層的檢查碼（TCP / UDP 含虛擬標頭；ICMP 不含） */
function l4Sum(l4, proto, src, dst) {
  const c = proto === 1 ? csum(l4) : csum([...ip4(src), ...ip4(dst), 0, proto, ...u16(l4.length), ...l4]);
  const at = proto === 6 ? 16 : proto === 17 ? 6 : 2, v = proto === 17 && c === 0 ? 0xffff : c;
  l4[at] = v >>> 8; l4[at + 1] = v & 255;
  return l4;
}
/**
 * nmap 的探測原本的樣子（IP 標頭加第四層，檢查碼都是對的；TTL 是它到那一台時剩下的）：
 * TCP 有 th 的照給的組、沒有的是 -sS / -sA 的（SYN 帶 MSS、視窗 1024）；UDP 是標頭加內容；ICMP 是 Echo（有 ih 的照給的組）
 */
function nmapPacket(q) {
  const proto = { icmp: 1, tcp: 6, udp: 17 }[q.proto] ?? 17;
  let l4;
  if (q.proto === 'tcp' && q.th) l4 = thBytes(q, q.th);
  else if (q.proto === 'tcp') {
    // 序號和擷取裡那個探測一樣
    const [sq, ak] = tcpNums({ proto: 'tcp', src: q.src, dst: q.dst, sport: q.sport, dport: q.dport, reply: false, ack: !!q.ack });
    l4 = [...u16(q.sport || 0), ...u16(q.dport || 0), ...u32(sq), ...u32(q.ack ? ak : 0), (q.ack ? 5 : 6) << 4, q.ack ? 0x10 : 0x02, ...u16(1024), 0, 0, 0, 0, ...(q.ack ? [] : [2, 4, 5, 0xb4])];
  } else if (q.proto === 'udp') {
    const pay = udpPayload({ nm: q.nm, sport: q.sport, dport: q.dport, data: q.data }, Math.max(0, (q.len || 28) - 28));
    l4 = [...u16(q.sport || 0), ...u16(q.dport || 0), ...u16(8 + pay.length), 0, 0, ...pay];
  } else l4 = q.ih ? ihBytes(false, q.ih) : [8, 0, 0, 0, ...u16(q.sport || 0), 0, 0];
  l4Sum(l4, proto, q.src, q.dst);
  const id = q.ipid ?? (q.nm && q.nm.ipid) ?? 0;
  const ip = [0x45, q.tos != null ? q.tos & 255 : q.ih ? q.ih.tos || 0 : 0, ...u16(20 + l4.length), ...u16(id), q.df ? 0x40 : 0, 0, q.ttl ?? 64, proto, 0, 0, ...ip4(q.src), ...ip4(q.dst)];
  const c = csum(ip); ip[10] = c >>> 8; ip[11] = c & 255;
  return [...ip, ...l4];
}

/**
 * ICMP 錯誤訊息裡夾帶的原始封包：IP 標頭（20 個位元組）加上第四層的前 8 個位元組。
 * nmap 的探測：Linux 整個引用（整個錯誤訊息最多 576 個位元組），網路設備只引用前 28 個位元組；
 * uq（nmap -O 的 U1）：有些堆疊改了引用的欄位 —— IP 檢查碼清成 0 或算錯（RIPCK Z / I）、UDP 檢查碼清成 0（RUCK）、長度與識別碼（RIPL / RID）、內容（RUD）
 */
function quotedPacket(q, room = 28, uq = null) {
  const proto = { icmp: 1, tcp: 6, udp: 17 }[q.proto] ?? 17, total = q.len || (q.proto === 'icmp' ? 60 : q.proto === 'tcp' ? 60 : 56);
  if (q.nm || q.th || q.ih) {
    const whole = nmapPacket(q), out = whole.slice(0, Math.max(28, Math.min(room, whole.length)));
    if (uq) {
      if (uq.ripl && uq.ripl !== 'G') { const v = parseInt(uq.ripl, 16); out[2] = (v >>> 8) & 255; out[3] = v & 255; }
      if (uq.rid && uq.rid !== 'G') { const v = parseInt(uq.rid, 16); out[4] = (v >>> 8) & 255; out[5] = v & 255; }
      out[10] = 0; out[11] = 0;
      const c = uq.ripck === 'Z' ? 0 : uq.ripck === 'I' ? (csum(out.slice(0, 20)) + 0x1234) & 0xffff || 1 : csum(out.slice(0, 20));
      out[10] = c >>> 8; out[11] = c & 255;
      if (proto === 17 && uq.ruck && uq.ruck !== 'G') { const v = parseInt(uq.ruck, 16) || 0; out[26] = (v >>> 8) & 255; out[27] = v & 255; }
      if (uq.rud === 'I' && out.length > 28) out[28] ^= 0xff;
    }
    return out;
  }
  // 沒有 DF 的封包（來源給了識別碼，可能被切開）：照它的識別碼，第一片還有 MF；其他的是 DF、識別碼 0（Linux 沒有連線的 DF 封包）
  const ip = [0x45, 0, ...u16(total), ...u16(q.ipid ?? 0), q.ipid != null ? (q.mf ? 0x20 : 0) : 0x40, 0, q.ttl ?? 64, proto, 0, 0, ...ip4(q.src), ...ip4(q.dst)];
  const c = csum(ip); ip[10] = c >>> 8; ip[11] = c & 255;
  let l4;
  if (q.proto === 'icmp') {
    // 原本的 Echo request：檢查碼要照它整個內容算（和上面產生 Echo 的方式一樣：32 個位元組的 abcdefg…）
    const echo = [8, 0, 0, 0, ...u16(q.sport || 0), 0, 1, ...Array.from({ length: 32 }, (_, k) => 0x61 + (k % 23))];
    const e = csum(echo);
    l4 = [8, 0, e >>> 8, e & 255, ...u16(q.sport || 0), 0, 1];
  } else if (q.proto === 'tcp') l4 = [...u16(q.sport || 0), ...u16(q.dport || 0), ...u32(1000)];
  else l4 = [...u16(q.sport || 0), ...u16(q.dport || 0), ...u16((q.whole || total) - 20), 0, 0]; // UDP 的長度是整個資料包的（引用的是第一片也一樣）
  return [...ip, ...l4];
}

/** 一個訊框 → Ethernet 的位元組 */
export function frameBytes(f) {
  const eth = [...macBytes(f.dmac), ...macBytes(f.smac)];
  const tag = f.tag != null ? [0x81, 0x00, ...u16((f.tag & 0xfff) | ((f.cos || 0) << 13))] : [];
  if (f.v6) return frameBytes6(f, eth, tag);
  if (f.proto === 'arp') {
    const a = f.arp;
    return pad([...eth, ...tag, 0x08, 0x06, 0, 1, 0x08, 0x00, 6, 4, ...u16(a.op), ...macBytes(a.sha), ...ip4(a.sip), ...macBytes(a.op === 1 ? '00:00:00:00:00:00' : a.tha || f.dmac), ...ip4(a.tip)], 60);
  }
  if (['stp', 'cdp', 'lldp', 'dtp', 'lacp', 'udld', 'vtp'].includes(f.proto)) return l2Control(f, eth, tag);
  // IPv4：切開的封包，先照整個封包算出 IP 標頭後面的內容（UDP / ICMP 的檢查碼是整個算的），再取出這一片；
  // 識別碼每一片都一樣，除了最後一片都有 MF，Fragment Offset 的單位是 8 個位元組，切開的不設 DF
  if (f.frag4) {
    const q = f.frag4, whole = frameBytes({ ...f, frag4: null, ipid: q.id, len: q.total + 14 + tag.length }), l3 = 14 + tag.length;
    const part = whole.slice(l3 + 20 + q.off, l3 + 20 + q.off + q.n);
    const ip = [0x45, whole[l3 + 1], ...u16(20 + part.length), ...u16(q.id), (q.more ? 0x20 : 0) | ((q.off >> 11) & 0x1f), (q.off >> 3) & 255, f.ttl || 64, whole[l3 + 9], 0, 0, ...ip4(f.src), ...ip4(f.dst)];
    const c = csum(ip); ip[10] = c >>> 8; ip[11] = c & 255;
    return pad([...eth, ...tag, 0x08, 0x00, ...ip, ...part], 60);
  }
  // IPv4
  const proto = { icmp: 1, igmp: 2, tcp: 6, udp: 17, dhcp: 17, esp: 50, gre: 47, eigrp: 88, ospf: 89, pim: 103, vrrp: 112 }[f.proto] ?? 17;
  const ipLen = Math.max(28, (f.len || 74) - 14 - tag.length); // 擷取到的訊框：len 是整個 Ethernet 訊框的長度
  let l4;
  if (f.proto === 'icmp') {
    const un = f.icmpErr === 'unreach', tx = f.icmpErr === 'timex';
    // Time Exceeded 是 type 11 code 0；Destination Unreachable 是 type 3（需要分段是 code 4，後面帶著下一段的 MTU）
    const ts = f.icmp === 'timestamp' && !f.icmpErr, nmEcho = f.nm && !f.icmpErr && !ts;
    const type = tx ? 11 : f.icmpErr ? 3 : ts ? (f.reply ? 14 : 13) : f.reply ? 0 : 8, code = tx ? 0 : un ? f.code || 0 : f.icmpErr ? 4 : 0;
    // Echo：iputils 的 ping 帶著自己的識別碼與序號（icmpId、icmpSeq）；其他的（路由器的 ping）識別碼放在 sport、序號 1
    const lin = f.icmpSeq != null && !f.icmpErr;
    const rest = un || tx ? [0, 0, 0, 0] : f.icmpErr ? [0, 0, ...u16(f.mtu || 1400)] : lin ? [...u16(f.icmpId || 1), ...u16(f.icmpSeq)] : [...u16(f.reply ? f.dport : f.sport), 0, 1];
    // 錯誤訊息的內容：原本那個封包的 IP 標頭，加上它後面的 8 個位元組（來源靠這些知道是哪一個連線）
    const quoted = f.icmpErr && f.inner && f.inner.src != null ? quotedPacket(f.inner, f.uq ? f.uq.ipl - 28 : ipLen - 28, f.uq) : null;
    // timestamp：識別碼、序號 0，後面是 originate / receive / transmit（nmap 送的三個都是 0，回覆的 receive、transmit 是對方收到時的時間）
    const tsBody = ts ? [...u32(0), ...u32(f.reply ? msOfDay(clkOf(f)) : 0), ...u32(f.reply ? msOfDay(clkOf(f)) : 0)] : null;
    const idSeq = ts || nmEcho ? [...u16(f.reply ? f.dport : f.sport), 0, 0] : f.uq ? u32(f.uq.un || 0) : rest;
    const body = f.ih && !f.icmpErr ? ihBytes(f.reply, f.ih) : [type, code, 0, 0, ...idSeq, ...(tsBody || (nmEcho ? [] : quoted || (lin ? linuxPing(ipLen - 28, f.icmpT ?? clkOf(f)) : Array.from({ length: Math.max(0, ipLen - 28) }, (_, k) => 0x61 + (k % 23)))))]; // 其他的 ping：abcdefghijklmnopqrstuvw…
    const c = csum(body); body[2] = c >>> 8; body[3] = c & 255;
    l4 = body;
  } else if (f.proto === 'tcp' && f.th) {
    l4 = l4Sum(thBytes(f, f.th), 6, f.src, f.dst);
  } else if (f.proto === 'tcp') {
    let fl = f.rstOnly ? 0x04 : f.rst ? 0x14 : f.fin ? 0x11 : f.data ? 0x18 : f.ack || f.bulk ? 0x10 : f.reply ? 0x12 : 0x02;
    let head = tcpHead(f, false, fl);
    const room = ipLen - 20 - head.length;
    if (fl === 0x18 && httpMore(f, room)) { fl = 0x10; head = tcpHead(f, false, fl); } // 回應切成好幾個區段：前面的只有 ACK，最後一個才有 PSH
    const pay = f.data ? tcpPayload(f, room) : f.bulk ? bulkPayload(f, room) : [];
    // 對 SYN 回的 RST：序號 0、確認號是對方的序號 + 1、視窗 0
    l4 = [...head, ...pay];
    const ph = [...ip4(f.src), ...ip4(f.dst), 0, 6, ...u16(l4.length)];
    const c = csum([...ph, ...l4]); l4[16] = c >>> 8; l4[17] = c & 255;
  } else if (f.proto === 'esp') {
    l4 = [...u32(f.spi || 0x1001), ...u32(1), ...noise(f.spi || 3, Math.max(8, ipLen - 28))];
  } else if (f.proto === 'gre') {
    l4 = [0, 0, 0x08, 0x00, ...noise(11, Math.max(20, ipLen - 24))];
  } else if (HELLO_L4[f.proto]) {
    l4 = HELLO_L4[f.proto](f);
  } else {
    const isDhcp = f.proto === 'dhcp';
    const sport = isDhcp ? f.sport || 68 : f.natt ? 4500 : f.sport || 0, dport = isDhcp ? f.dport || 67 : f.natt ? 4500 : f.dport || 0;
    const pay = isDhcp ? dhcpPayload(f) : udpPayload({ ...f, sport, dport }, ipLen - 28);
    l4 = [...u16(sport), ...u16(dport), ...u16(8 + pay.length), 0, 0, ...pay];
    const ph = [...ip4(f.src), ...ip4(f.dst), 0, 17, ...u16(l4.length)];
    let c = csum([...ph, ...l4]); if (c === 0) c = 0xffff;
    l4[6] = c >>> 8; l4[7] = c & 255;
  }
  const opts = f.proto === 'igmp' ? [0x94, 0x04, 0, 0] : []; // IGMP 帶 Router Alert 選項：路上的路由器都要看一眼
  const total = 20 + opts.length + l4.length;
  // 識別碼：每一條流量一個起點，跟著時間往上加；Linux 的 TCP 與 ping 的 Echo request 都設 DF（路徑 MTU 探索）
  // ICMP 錯誤訊息：同一刻回好幾個（掃描的時候）也各有各的識別碼
  // nmap 的探測：同一個探測的幾個 UDP 內容用同一個 IP ID（sendIPScanProbe）；ICMP 錯誤與 UDP 伺服器的回應：Linux 每送一個加一（__ip_select_ident），
  // 幾微秒之內連著送的也不一樣 —— 照微秒算
  const ipid = f.nm && f.nm.ipid != null && !f.reply && !f.icmpErr ? f.nm.ipid : f.ipid != null ? f.ipid : (h32(`${f.src}>${f.dst}|${f.sport}|${f.dport}|${f.proto}${f.icmpErr && f.inner ? `|${f.inner.sport}|${f.inner.dport}` : ''}`) + Math.round(clkOf(f) * (f.icmpErr || (f.proto === 'udp' && f.data && f.data.kind === 'raw') ? 1e6 : 1e4))) & 0xffff;
  // df === false：Linux 主機的 socket 決定不設（路徑 MTU 比封包小、ping -M dont）
  // nmap -O 的探測與回應（th / ih / uq）：DF 照給的
  const df = f.th || f.ih || f.uq ? !!f.df : !(f.nm && !f.reply && !f.rstOnly) && (f.df || f.proto === 'tcp' || (f.proto === 'icmp' && f.icmpSeq != null && !f.reply && !f.icmpErr && f.df !== false));
  const ip = [0x45 + opts.length / 4, f.tos != null && !f.icmpErr ? f.tos & 255 : f.ih && !f.icmpErr ? f.ih.tos || 0 : ((f.dscp || 0) << 2) & 255, ...u16(total), ...u16(ipid), df ? 0x40 : 0, 0, f.ttl || 64, proto, 0, 0, ...ip4(f.src), ...ip4(f.dst), ...opts];
  const c = csum(ip); ip[10] = c >>> 8; ip[11] = c & 255;
  return pad([...eth, ...tag, 0x08, 0x00, ...ip, ...l4], 60);
}

/** STP（802.1D 設定 BPDU）、CDP、LLDP、DTP、LACP、UDLD、VTP */
function l2Control(f, eth, tag) {
  if (f.proto === 'lacp') {
    // LACPDU：Actor、Partner、Collector 三段資訊，後面補 50 個位元組的 0，一共 110 個位元組
    const x = f.lacp, st = (a, s) => (a ? 0x01 : 0) | 0x04 | (s ? 0x38 : 0);
    const info = (type, sys, key, port, state) => [type, 20, ...u16(32768), ...macBytes(sys), ...u16(key), ...u16(32768), ...u16(port), state, 0, 0, 0];
    return [...eth, 0x88, 0x09, 1, 1, ...info(1, x.sys, x.key, x.port, st(x.active, x.sync) | (x.pkey ? 0 : 0x40)), ...info(2, x.psys, x.pkey, x.pport, st(x.pactive, x.sync)), 3, 16, ...u16(0), ...new Array(12).fill(0), 0, 0, ...new Array(50).fill(0)];
  }
  if (f.proto === 'udld' || f.proto === 'vtp') {
    const tlv = (t, v) => [...u16(t), ...u16(v.length + 4), ...v];
    let body;
    if (f.proto === 'udld') {
      const u = f.udld;
      body = [0x21, 0, 0, 0, ...tlv(1, ascii(u.id)), ...tlv(2, ascii(u.port)), ...tlv(3, [...u32(u.echo ? 1 : 0), ...ascii(u.echo || '')]), ...tlv(4, [15]), ...tlv(5, [5]), ...tlv(6, ascii(u.id)), ...tlv(7, u32(1))];
      const c = csum(body); body[2] = c >>> 8; body[3] = c & 255;
    } else {
      const v = f.vtp, dom = ascii(v.domain).slice(0, 32);
      body = [v.ver & 255, 1, 0, dom.length, ...pad(dom, 32), ...u32(v.rev), ...u32(0), ...ascii('930301000000'), ...noise(v.rev + dom.length + 3, 16)];
    }
    const llc = [0xaa, 0xaa, 0x03, 0x00, 0x00, 0x0c, ...(f.proto === 'udld' ? [0x01, 0x11] : [0x20, 0x03]), ...body];
    return pad([...eth, ...tag, ...u16(llc.length), ...llc], 60);
  }
  if (f.proto === 'lldp') {
    const tlv = (t, v) => [((t << 1) | (v.length >>> 8)) & 255, v.length & 255, ...v];
    const body = [...tlv(1, [4, ...macBytes(f.smac)]), ...tlv(2, [5, ...ascii(f.lldp.port)]), ...tlv(3, u16(f.lldp.ttl || 120)), ...tlv(5, ascii(f.lldp.id)), 0, 0];
    return pad([...eth, 0x88, 0xcc, ...body], 60);
  }
  let llc;
  if (f.proto === 'stp') {
    // 設定 BPDU（版本 0，35 個位元組）；RST BPDU（版本 2）後面多一個 Version 1 Length；MST BPDU（版本 3）再接區域的名稱、revision、摘要與 CIST 的資訊。
    // 計時器的單位是 1/256 秒；旗標：TC 0x01、Proposal 0x02、角色 0x0c（Designated）、Learning 0x10、Forwarding 0x20
    const s = f.stp, ver = s.ver ?? 0, ext = ver === 3 ? 0 : s.vlan || 1;
    const bid = (prio, mac) => [...u16(((prio ?? 32768) & 0xf000) | (ext & 0xfff)), ...macBytes(mac)];
    const t = (n) => [(n ?? 0) & 255, 0];
    const flags = (s.tc ? 0x01 : 0) | (ver ? (s.fwding === false ? 0x0e : 0x3c) : 0);
    llc = [0x42, 0x42, 0x03, 0, 0, ver, ver ? 0x02 : 0x00, flags, ...bid(s.prio, s.root), ...u32(s.cost || 0), ...bid(s.bprio ?? s.prio, f.smac), 0x80, (s.port || 1) & 255,
      ...t(s.hops), ...t(s.age ?? 20), ...t(s.hello ?? 2), ...t(s.fwd ?? 15), ...(ver ? [0] : [])];
    if (ver === 3) {
      const name = ascii((s.mst || {}).name || '').slice(0, 32), rev = (s.mst || {}).rev || 0;
      llc.push(...u16(64), 0, ...pad(name, 32), ...u16(rev), ...noise(name.length * 977 + rev + 11, 16), ...u32(0), ...bid(s.bprio ?? s.prio, f.smac), 20);
    }
  } else if (f.proto === 'cdp') {
    const tlv = (t, v) => [...u16(t), ...u16(v.length + 4), ...v];
    const body = [2, 180, 0, 0, ...tlv(1, ascii(f.cdp.id)), ...tlv(3, ascii(f.cdp.port))];
    llc = [0xaa, 0xaa, 0x03, 0x00, 0x00, 0x0c, 0x20, 0x00, ...body];
  } else {
    llc = [0xaa, 0xaa, 0x03, 0x00, 0x00, 0x0c, 0x20, 0x04, 1, 0, 1, 0, 5, 0x03];
  }
  return pad([...eth, ...tag, ...u16(llc.length), ...llc], 60);
}

/**
 * 主機自己送出去的訊框，在本機的 tcpdump 看到（存進 .pcap）的時候：
 * - 還沒補到 60 個位元組（補 0 是網路卡做的：ARP 的要求是 42 個位元組）
 * - TCP / UDP 的檢查碼還沒算（checksum offload：核心只填了假標頭的總和，網路卡送出去的時候才算好；tcpdump -v 印 incorrect -> 0x…）
 */
export function txBytes(b) {
  let l3 = 14, et = (b[12] << 8) | b[13];
  if (et === 0x8100) { l3 = 18; et = (b[16] << 8) | b[17]; }
  let n = b.length, proto = null, l4 = 0, len = 0, ph = null;
  if (et === 0x0800 && b.length >= l3 + 20) {
    const hl = (b[l3] & 15) * 4, tot = (b[l3 + 2] << 8) | b[l3 + 3], frag = ((b[l3 + 6] & 0x1f) << 8) | b[l3 + 7];
    n = Math.min(n, l3 + tot);
    // 切開的封包（MF 或位移不是 0）：核心自己把整個資料包的檢查碼算好才切（offload 不能用），不用補
    if (!frag && !(b[l3 + 6] & 0x20)) { proto = b[l3 + 9]; l4 = l3 + hl; len = tot - hl; ph = [...b.slice(l3 + 12, l3 + 20), 0, proto, len >> 8, len & 255]; }
  } else if (et === 0x86dd && b.length >= l3 + 40) {
    const pl = (b[l3 + 4] << 8) | b[l3 + 5];
    n = Math.min(n, l3 + 40 + pl);
    proto = b[l3 + 6]; l4 = l3 + 40; len = pl;
    ph = [...b.slice(l3 + 8, l3 + 40), 0, 0, len >> 8, len & 255, 0, 0, 0, proto];
  } else if (et === 0x0806) n = Math.min(n, l3 + 28);
  const out = [...b.slice(0, n)];
  const at = proto === 6 ? l4 + 16 : proto === 17 ? l4 + 6 : -1;
  // IPv4 的 UDP 檢查碼是 0 表示沒有算（不用補）
  if (at > 0 && out.length >= at + 2 && !(proto === 17 && et === 0x0800 && !out[at] && !out[at + 1])) {
    let s = 0;
    for (let k = 0; k < ph.length; k += 2) s += (ph[k] << 8) + ph[k + 1];
    while (s >>> 16) s = (s & 0xffff) + (s >>> 16);
    out[at] = s >>> 8; out[at + 1] = s & 255;
  }
  return out;
}

/**
 * 整份擷取 → .pcap 的位元組。t0 是擷取開始時的 Unix 時間（秒）；snap 是檔頭的 snaplen（tcpdump -w 是 262144）。
 * 訊框的 tx：tcpdump -w 存下來的、這台自己送出去的訊框（txBytes）；cap：-s 截短的長度（記錄裡的原始長度照舊）
 */
export function pcapBytes(frames, t0 = 0, snap = 65535) {
  const le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
  const out = [0xd4, 0xc3, 0xb2, 0xa1, 2, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...le32(snap), 1, 0, 0, 0]; // little-endian：magic、2.4、snaplen、Ethernet
  // DNS 的回應沒有記查的名稱：用同一組位址與埠號的查詢補上
  const q = new Map();
  for (const f of frames) if (f.qname) q.set(`${f.src}:${f.sport}>${f.dst}:${f.dport}`, f.qname);
  frames = frames.map((f) => (!f.qname && f.reply && q.has(`${f.dst}:${f.dport}>${f.src}:${f.sport}`) ? { ...f, qname: q.get(`${f.dst}:${f.dport}>${f.src}:${f.sport}`) } : f));
  for (const f of frames) {
    let b;
    try { b = frameBytes(f); if (f.tx) b = txBytes(b); } catch { continue; }
    // 先換成整數的微秒（免得 0.0001 變成 99 微秒）
    const us = Math.round((t0 + (f.t || 0)) * 1e6), sec = Math.floor(us / 1e6), usec = us - sec * 1e6, cl = Math.min(b.length, f.cap || b.length);
    out.push(...le32(sec >>> 0), ...le32(usec), ...le32(cl), ...le32(b.length), ...b.slice(0, cl));
  }
  return new Uint8Array(out);
}
