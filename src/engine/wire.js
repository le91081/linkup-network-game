// 線路上真正跑過的訊框：介面計數器、封包擷取 (Wireshark)、連接埠鏡像 (SPAN)、
// FortiGate 的 sniffer 與 debug flow、IOS 的 debug ip packet / debug ip icmp。
//
// state.dyn.ifc[設備][埠]   介面計數器
// state.dyn.cap[設備]       主機上的封包擷取（Wireshark）
// state.dyn.tap[設備]       主機上的 tcpdump（終端機裡的指令一邊收一邊印，ui/jobs.js 每一輪取走）
// state.dyn.con[設備]       只會出現在命令列畫面上的輸出（FortiGate 的 sniffer、debug flow）
// state.dyn.dbg[設備]       IOS 開了哪些 debug
// state.dyn.sniff / dflow   FortiGate 的 sniffer 與 debug flow 設定
import { linkInfo, DTP_MODELS } from './model.js';
import { cdpOn, lldpTxOn, cdpCfg, lldpCfg, deviceIdOf } from './disc.js';
import { fmtIp, parseIp, parseCidr, netOf, parseVlanList } from './ip.js';
import { fmtIp6, parseIp6 } from './ip6.js';
import { epcRecord } from './epc.js';
import { bpduSilent, udldOn, udldMode, stpTimersCfg, mstOf } from './stpcfg.js';
import { l3Hellos, igmpCand, mcastMac, HELLO_KEEP } from './hello.js';
import { raBlocked } from './l2sec.js';
import { dnsPayload, httpBytes, isSyn, tcpWin } from './pcap.js';
/** 接終端設備的 PortFast 埠（不是交換器之間跑 STP 的線） */
const edgePort = (d, pc, pid) => !(d.rt.stp && d.rt.stp.roles[pid]) && (pc.portfast != null ? !!pc.portfast : !!(d.sw.stp && d.sw.stp.portfastDefault) && pc.mode !== 'trunk');

export const BCAST = 'ff:ff:ff:ff:ff:ff';
const STP_MAC = '01:80:c2:00:00:00', CDP_MAC = '01:00:0c:cc:cc:cc', LLDP_MAC = '01:80:c2:00:00:0e';
const PROTO_NO = { icmp: 1, tcp: 6, udp: 17, esp: 50 };

// ───────────────────────── 訊框 ─────────────────────────

/** 訊框的長度（位元組，不含前導碼與 FCS），給計數器與擷取畫面用 */
export function frameLen(f) {
  const tag = f.tag != null ? 4 : 0;
  if (f.no != null && f.len) return f.len; // 擷取下來的訊框（有編號）：len 已經是整個訊框的長度
  if (f.th && f.proto === 'tcp') return 54 + f.th.opts.length + tag; // nmap -O 的探測與回應：TCP 標頭照給的組（選項多長就多長）
  // nmap 的 SYN 只帶 MSS：對方的 SYN-ACK 也只回 MSS（IP 44）
  if (f.nm && f.proto === 'tcp' && f.reply && !f.ack && !f.rst && !f.fin && !f.data && !f.v6) return 58 + tag;
  if (f.len) return f.len + 14 + tag; // 知道 IP 封包有多大（大的 ping、TCP 的資料區段、ICMP 需要分段）
  if (f.proto === 'arp') return 42 + tag;
  if (f.proto === 'stp') return (f.stp.ver === 3 ? 119 : 60) + tag; // 設定 BPDU 35、RST BPDU 36 個位元組（補到 60）；MST BPDU 另外帶區域的設定
  if (f.proto === 'cdp') return 371;
  if (f.proto === 'lldp') return 286;
  if (f.proto === 'dtp') return 60;
  if (f.proto === 'lacp') return 124;
  if (f.proto === 'udld') return 118;
  if (f.proto === 'vtp') return 94 + tag;
  if (f.proto === 'dhcp') return 342 + tag;
  if (f.proto === 'icmp') return (f.big ? 114 : 74) + tag;
  if (f.proto === 'udp' && f.dns && !f.v6 && !f.natt) return 42 + dnsPayload(f).length + tag; // DNS：照查詢的名稱與回答的筆數（engine/sim/resolve.js 標上的）
  if (f.proto === 'udp') return (f.dport === 53 || f.sport === 53 ? 82 : f.dport === 514 ? 150 : 90) + tag;
  if (f.proto === 'esp') return (f.ssl ? 140 : 134) + tag;
  if (f.proto === 'tcp' && f.data && f.data.kind === 'raw') return (f.v6 ? 86 : 66) + f.data.b.length + tag; // 照實際的位元組（nmap -sV 的探測與伺服器的回應）
  if (f.proto === 'tcp' && f.data && isFtpText(f.data)) return 66 + ftpText(f.data).length + tag;
  if (f.proto === 'tcp' && f.data && f.data.kind === 'http') return (f.v6 ? 86 : 66) + Math.max(0, httpBytes(f.data).length - (f.data.off || 0)) + tag; // 沒有指定 len：整個要求放在一個區段 // FTP 的指令、回應、目錄清單：一行一行的文字
  // Linux 的 TCP：SYN / SYN-ACK 帶 20 個位元組的選項（MSS、SACK、時間戳記、Window scale），之後的區段帶時間戳記（12 個位元組）；RST 沒有選項：IP 20 + TCP 20
  if (f.proto === 'tcp') return (f.data ? (f.data.kind === 'out' ? 590 : 110) : f.rst ? 54 : !f.ack && !f.fin && !f.bulk ? 74 : 66) + tag;
  return 64 + tag;
}
/** FTP 控制連線上的一個指令（req）或回應（rsp），以及資料連線上的目錄清單（kind: 'ftpdata'）：封包裡就是這些文字，每行以 CRLF 結尾 */
export const isFtpText = (d) => !!d && (d.req != null || d.rsp != null || d.kind === 'ftpdata');
export const ftpText = (d) => String(d.req ?? d.rsp ?? d.text ?? '').split('\n').join('\r\n') + '\r\n';
/** 群組位址（廣播、多點傳送）：第一個位元組的最低位元是 1（01:00:5e…、01:80:c2…、IPv6 的 33:33…） */
const isMulti = (mac) => mac === BCAST || (parseInt(String(mac || '00').slice(0, 2), 16) & 1) === 1;

/** 第四層的資料有幾個位元組：訊框的長度扣掉前面 hdr 個位元組的標頭（Ethernet + IP + TCP / UDP），有 802.1Q 標籤再扣 4 */
// 組回來的 IPv4 封包（最後到的那一片）：上層看到的是整個封包
const payload = (f, hdr) => Math.max(0, (f.frag4 && !frag4Mid(f) ? f.frag4.total + 14 + (f.tag != null ? 4 : 0) : frameLen(f)) - (f.tag != null ? 4 : 0) - hdr);
/** Wireshark 預設當成 HTTP 的 TCP 埠（http.tcp.port） */
const HTTP_PORTS = [80, 3128, 3132, 5985, 8080, 8088, 11371, 1900, 2869, 2710];
/** 這個區段之後還有同一個要求 / 回應的資料 */
const httpMid = (f) => (f.data.off || 0) + payload(f, f.v6 ? 86 : 66) < httpBytes(f.data).length;
/**
 * Wireshark 的 Win：SYN / SYN-ACK 是標頭裡的值（還沒開始用 Window scale）；之後的區段乘上 2^7（兩邊都說了 wscale 7）——
 * Linux 的 IPv4 用戶端 502 × 128 = 64256、伺服器 509 × 128 = 65152（pcap.js 的 tcpWin）
 */
const winOf = (f) => (f.rst ? 0 : tcpWin(f, !!f.v6) * (isSyn(f) ? 1 : 128));
/** HTTP 的 Info：要求與回應的第一行，有本體的話接著媒體類型（不含 charset 這些參數）；回應的前幾個區段是 [TCP segment of a reassembled PDU] */
function httpInfo(f, name) {
  const n = payload(f, f.v6 ? 86 : 66), mid = httpMid(f);
  const seg = `${f.sport} → ${f.dport} ${mid ? '[ACK]' : '[PSH, ACK]'} Seq=${f.seq ?? 1} Ack=${f.ackno ?? 1} Win=${winOf(f)} Len=${n}`;
  if (name !== 'HTTP') return mid && HTTP_PORTS.some((x) => f.sport === x || f.dport === x) ? seg + ' [TCP segment of a reassembled PDU]' : seg;
  const t = f.data.text, cut = t.indexOf('\r\n\r\n'), head = cut < 0 ? t : t.slice(0, cut), body = cut < 0 ? '' : t.slice(cut + 4);
  const type = (head.match(/\r\ncontent-type:\s*([^;\r\n]+)/i) || [])[1];
  return head.split('\r\n')[0] + (body && type ? `  (${type.trim()})` : '');
}

/**
 * 照實際位元組的 TCP 資料（data.kind 'raw'，b 是一個位元組一個字元的字串）：Wireshark 用埠決定交給哪個解析器，
 * 解析器認得的寫出它的 Info（SSH 的版本字串、FTP / SMTP 的指令與回應、HTTP 的第一行、TLS 的紀錄），認不得的就是一般的 TCP 區段
 */
const TLS_PORTS = [443, 465, 636, 853, 993, 995, 8883, 10443];
const TLS_HS = { 1: 'Client Hello', 2: 'Server Hello', 4: 'New Session Ticket', 8: 'Encrypted Extensions', 11: 'Certificate', 12: 'Server Key Exchange', 13: 'Certificate Request', 14: 'Server Hello Done', 15: 'Certificate Verify', 16: 'Client Key Exchange', 20: 'Finished' };
const TLS_VER = { 0x0300: 'SSLv3', 0x0301: 'TLSv1', 0x0302: 'TLSv1.1', 0x0303: 'TLSv1.2' };
const TLS_ALERT = { 0: 'Close Notify', 10: 'Unexpected Message', 20: 'Bad Record MAC', 40: 'Handshake Failure', 42: 'Bad Certificate', 47: 'Illegal Parameter', 50: 'Decode Error', 51: 'Decrypt Error', 70: 'Protocol Version', 71: 'Insufficient Security', 80: 'Internal Error', 86: 'Inappropriate Fallback', 90: 'User Canceled', 109: 'Missing Extension', 112: 'Unrecognized Name' };
const HTTP_START = /^(?:GET|POST|HEAD|OPTIONS|PUT|DELETE|TRACE|CONNECT|PATCH) \S+ HTTP\/\d\.\d\r?\n|^HTTP\/\d\.\d \d{3}/;
function tlsRecords(b, tls13) {
  const out = [];
  let i = 0, ver = null;
  while (i + 5 <= b.length) {
    const t = b.charCodeAt(i), v = (b.charCodeAt(i + 1) << 8) | b.charCodeAt(i + 2), n = (b.charCodeAt(i + 3) << 8) | b.charCodeAt(i + 4);
    if (t < 20 || t > 23 || b.charCodeAt(i + 1) !== 3) return null;
    ver = ver ?? v;
    const body = b.slice(i + 5, i + 5 + n);
    if (t === 20) out.push('Change Cipher Spec');
    else if (t === 21) out.push(n === 2 ? `Alert (Level: ${body.charCodeAt(0) === 2 ? 'Fatal' : 'Warning'}, Description: ${TLS_ALERT[body.charCodeAt(1)] || 'Unknown (' + body.charCodeAt(1) + ')'})` : 'Encrypted Alert');
    else if (t === 22) out.push(TLS_HS[body.charCodeAt(0)] || 'Encrypted Handshake Message');
    else out.push('Application Data');
    i += 5 + n;
  }
  if (!out.length) return null;
  return { name: tls13 ? 'TLSv1.3' : TLS_VER[ver] || 'TLS', info: out.join(', ') };
}
function rawDissect(f) {
  const b = f.data.b, p = (n) => f.sport === n || f.dport === n, srv = !!f.reply;
  const line = (s) => s.split(/\r?\n/)[0];
  const seg = `${f.sport} → ${f.dport} [PSH, ACK] Seq=${f.seq ?? 1} Ack=${f.ackno ?? 1} Win=${winOf(f)} Len=${b.length}`;
  // 一個 RPC 記錄跨好幾個區段（rpc_desegment）：前面幾段還沒組完
  if (RPC_MID.has(f)) return { name: 'TCP', info: seg + ' [TCP segment of a reassembled PDU]' };
  const rpc = rpcDissect(f);
  if (rpc) return rpc;
  if (p(22)) return /^SSH-/.test(b) ? { name: 'SSHv2', info: `${srv ? 'Server' : 'Client'}: Protocol (${line(b)})` } : { name: 'SSHv2', info: `${srv ? 'Server' : 'Client'}: Encrypted packet (len=${b.length})` };
  if (p(21)) return { name: 'FTP', info: `${srv ? 'Response' : 'Request'}: ${line(b)}` };
  if (p(25) || p(587)) return { name: 'SMTP', info: `${srv ? 'S' : 'C'}: ${line(b)}` };
  if (p(23)) return { name: 'TELNET', info: 'Telnet Data ...' };
  if (TLS_PORTS.some(p)) return tlsRecords(b, f.data.tls13) || { name: 'TLS', info: 'Ignored Unknown Record' };
  if (HTTP_PORTS.some(p) && HTTP_START.test(b)) {
    const cut = b.indexOf('\r\n\r\n'), head = cut < 0 ? b : b.slice(0, cut), body = cut < 0 ? '' : b.slice(cut + 4);
    const type = (head.match(/\r\ncontent-type:\s*([^;\r\n]+)/i) || [])[1];
    return { name: 'HTTP', info: line(head) + (body && type ? `  (${type.trim()})` : '') };
  }
  return { name: 'TCP', info: seg };
}

// ───────────────────────── ONC RPC（Wireshark 4.2 的 packet-rpc.c、packet-portmap.c、packet-mount.c） ─────────────────────────
// Wireshark 認 RPC 靠啟發式：呼叫是 msg_type 0、RPC 版本 2、程式是它有解析器的；回應要在同一段對話裡看過那個 xid 的呼叫才認得（沒看到呼叫的回應不當成 RPC）。
// Protocol 欄是程式的簡稱；Info 是「V版本 程序 Call / Reply」，接著 (Reply In n) / (Call In n)，再來是程式自己加的（GETPORT 的程式與協定、回應的 Port:…、MNT 的路徑）
// 有 rpc_init_prog 的程式（nmap 的 rpc-grind 照號碼一個一個試：沒有解析器的那些呼叫與回應就只是 TCP / UDP）
const RPC_PROG = { 100000: 'Portmap', 100001: 'RSTAT', 100003: 'NFS', 100004: 'YPSERV', 100005: 'MOUNT', 100007: 'YPBIND', 100008: 'RWALL', 100009: 'YPPASSWD', 100011: 'RQUOTA',
  100012: 'SPRAY', 100020: 'KLM', 100021: 'NLM', 100024: 'STAT', 100026: 'BOOTPARAMS', 100069: 'YPXFR', 100227: 'NFSACL', 200048: 'STAT-CB' };
const MNT1 = ['NULL', 'MNT', 'DUMP', 'UMNT', 'UMNTALL', 'EXPORT', 'EXPORTALL'], NLM1 = ['NULL', 'TEST', 'LOCK', 'CANCEL', 'UNLOCK', 'GRANTED', 'TEST_MSG', 'LOCK_MSG', 'CANCEL_MSG', 'UNLOCK_MSG', 'GRANTED_MSG', 'TEST_RES', 'LOCK_RES', 'CANCEL_RES', 'UNLOCK_RES', 'GRANTED_RES'];
const NLM3 = Object.assign([...NLM1], { 20: 'SHARE', 21: 'UNSHARE', 22: 'NM_LOCK', 23: 'FREE_ALL' });
const RPC_PROC = {
  '100000/2': ['NULL', 'SET', 'UNSET', 'GETPORT', 'DUMP', 'CALLIT'],
  '100000/3': ['NULL', 'SET', 'UNSET', 'GETADDR', 'DUMP', 'CALLIT', 'GETTIME', 'UADDR2TADDR', 'TADDR2UADDR'],
  '100000/4': ['NULL', 'SET', 'UNSET', 'GETADDR', 'DUMP', 'BCAST', 'GETTIME', 'UADDR2TADDR', 'TADDR2UADDR', 'GETVERSADDR', 'INDIRECT', 'GETADDRLIST', 'GETSTAT'],
  '100005/1': MNT1, '100005/2': [...MNT1, 'PATHCONF'], '100005/3': MNT1.slice(0, 6),
  '100003/3': ['NULL', 'GETATTR', 'SETATTR', 'LOOKUP', 'ACCESS', 'READLINK', 'READ', 'WRITE', 'CREATE', 'MKDIR', 'SYMLINK', 'MKNOD', 'REMOVE', 'RMDIR', 'RENAME', 'LINK', 'READDIR', 'READDIRPLUS', 'FSSTAT', 'FSINFO', 'PATHCONF', 'COMMIT'],
  '100003/4': ['NULL', 'COMPOUND'],
  '100021/1': NLM1, '100021/3': NLM3, '100021/4': NLM3,
  '100024/1': ['NULL', 'STAT', 'MON', 'UNMON', 'UNMON_ALL', 'SIMU_CRASH', 'NOTIFY'],
  '100227/3': ['NULL', 'GETACL', 'SETACL'],
};
const MNT_ERR = { 1: 'ERR_PERM', 2: 'ERR_NOENT', 5: 'ERR_IO', 13: 'ERR_ACCESS', 20: 'ERR_NOTDIR', 22: 'ERR_INVAL', 63: 'ERR_NAMETOOLONG', 10004: 'ERR_NOTSUPP', 10006: 'ERR_SERVERFAULT' };
const IPPROTO = { 6: 'TCP', 17: 'UDP' };
/** 訊框裡的 RPC 訊息（TCP 跳過 record marking）：{ m, call } 或 null */
function rpcMsg(f) {
  if (!f.data || f.data.kind !== 'raw' || (f.proto !== 'tcp' && f.proto !== 'udp')) return null;
  let m = RPC_WHOLE.get(f) ?? f.data.b;
  if (f.proto === 'tcp') {
    if (m.length < 4) return null;
    const n = u32b(m, 0) & 0x7fffffff;
    if (n + 4 > m.length || n < 12) return null;
    m = m.slice(4, 4 + n);
  }
  if (m.length < 12) return null;
  const t = u32b(m, 4);
  if (t === 0) return m.length >= 40 && u32b(m, 8) === 2 && RPC_PROG[u32b(m, 12)] ? { m, call: true } : null;
  return t === 1 ? { m, call: false } : null;
}
// ───────────────────────── IPv4 分段的重組（packet-ip.c 的 ip_defragment，預設開著） ─────────────────────────
// 每一份擷取：還沒拼完的（來源、目的、協定、識別碼 → 已經收到的那幾片）；每一片 → 拼完的那一組 { frames, last: 最後補齊的那一片 }
const IP4_PEND = new WeakMap(), IP4_DONE = new WeakMap();
function ip4Reasm(c, x) {
  if (!x.frag4 || x.v6) return;
  let pend = IP4_PEND.get(c);
  if (!pend) IP4_PEND.set(c, (pend = new Map()));
  const q = x.frag4, key = `${x.src}|${x.dst}|${x.proto}|${q.id}|${x.tag ?? ''}`;
  let g = pend.get(key);
  if (!g) pend.set(key, (g = []));
  g.push(x);
  // 從位移 0 一直到最後一片（MF 是 0）的結尾都有了，才拼得回來；少了一片的話每一片都只顯示成片段
  const tail = g.find((f) => !f.frag4.more);
  if (!tail) return;
  let at = 0;
  for (const [a, b] of g.map((f) => [f.frag4.off, f.frag4.off + f.frag4.n]).sort((u, v) => u[0] - v[0])) { if (a > at) return; at = Math.max(at, b); }
  if (at < tail.frag4.off + tail.frag4.n) return;
  pend.delete(key);
  const done = { frames: g, last: x };
  for (const f of g) IP4_DONE.set(f, done);
}
/** 切開的 IPv4 封包裡，不是「拼完的那一片」的：Wireshark 只顯示成 Fragmented IP protocol，不解析上層（擷取以外的訊框：後面還有的就是） */
export const frag4Mid = (f) => !!f.frag4 && (f.no != null ? (IP4_DONE.get(f) || {}).last !== f : f.frag4.more);
/** 拼回來的那一組（細節裡的 [2 IPv4 Fragments (…)]、前面幾片的 Reassembled in） */
export const frag4Set = (f) => (f.frag4 ? IP4_DONE.get(f) || null : null);
/** ipproto.c 的名稱 */
const IPPROTO_STR = { 1: 'ICMP', 2: 'IGMP', 6: 'TCP', 17: 'UDP', 47: 'Generic Routing Encapsulation', 50: 'Encap Security Payload', 88: 'EIGRP', 89: 'OSPF IGP', 103: 'PIM', 112: 'VRRP' };

// 每一份擷取：xid 與對話 → 呼叫的訊框；訊框 → 配對的另一半（WeakMap：擷取不會被存檔，這些也不用）
const RPC_SEEN = new WeakMap(), RPC_LINK = new WeakMap();
// TCP 上跨好幾個區段的 RPC 記錄（大的 DUMP 回應）：Wireshark 照記錄標記的長度把區段組回來（rpc_desegment 預設開著），
// 前面幾段是 [TCP segment of a reassembled PDU]，最後一段解析整個訊息。RPC_WHOLE：最後一段 → 組回來的位元組；RPC_PEND：每一份擷取、每個方向還在等的
const RPC_WHOLE = new WeakMap(), RPC_MID = new WeakSet(), RPC_PEND = new WeakMap();
function rpcReasm(c, x) {
  if (x.proto !== 'tcp' || !x.data || x.data.kind !== 'raw') return;
  let pend = RPC_PEND.get(c);
  if (!pend) RPC_PEND.set(c, (pend = new Map()));
  const key = `${x.v6 ? x.src6 : x.src}|${x.sport}|${x.v6 ? x.dst6 : x.dst}|${x.dport}`, b = x.data.b, p = pend.get(key);
  if (p) {
    p.buf += b; p.frames.push(x);
    if (p.buf.length >= p.need) { pend.delete(key); for (const f of p.frames.slice(0, -1)) RPC_MID.add(f); RPC_WHOLE.set(x, p.buf.slice(0, p.need)); }
    return;
  }
  if (b.length < 16 || (u32b(b, 0) & 0x7fffffff) + 4 <= b.length) return;
  // 第一段看起來像 RPC 才等後面的：呼叫要是它認得的程式，回應要看過那個 xid 的呼叫
  const t = u32b(b, 8), seen = RPC_SEEN.get(c);
  const looks = t === 0 ? b.length >= 20 && u32b(b, 12) === 2 && !!RPC_PROG[u32b(b, 16)] : t === 1 && !!seen && seen.has(`${u32b(b, 4)}|${rpcConv(x, false)}`);
  if (looks) pend.set(key, { need: (u32b(b, 0) & 0x7fffffff) + 4, buf: b, frames: [x] });
}
const rpcConv = (f, call) => {
  const a = f.v6 ? f.src6 : f.src, b = f.v6 ? f.dst6 : f.dst;
  return call ? `${f.proto}|${a}|${f.sport}|${b}|${f.dport}` : `${f.proto}|${b}|${f.dport}|${a}|${f.sport}`;
};
function rpcPair(c, x) {
  ip4Reasm(c, x);
  if (frag4Mid(x)) return;
  rpcReasm(c, x);
  if (RPC_MID.has(x)) return;
  const r = rpcMsg(x);
  if (!r) return;
  let seen = RPC_SEEN.get(c);
  if (!seen) RPC_SEEN.set(c, (seen = new Map()));
  const key = `${u32b(r.m, 0)}|${rpcConv(x, r.call)}`;
  const first = seen.get(key);
  if (r.call) {
    if (first && first !== x) RPC_LINK.set(x, { retx: first });
    else seen.set(key, x);
    return;
  }
  if (!first) return;
  RPC_LINK.set(x, { call: first });
  const l = RPC_LINK.get(first) || {};
  if (!l.reply) RPC_LINK.set(first, { ...l, reply: x });
}
/** Wireshark 怎麼顯示這個 RPC 的訊框：{ name, info } 或 null（不是 RPC，或是沒看到呼叫的回應） */
function rpcDissect(f) {
  const r = rpcMsg(f);
  if (!r) return null;
  const m = r.m, ln = RPC_LINK.get(f) || {};
  const call = r.call ? f : ln.call;
  if (!call) return null;
  const cm = r.call ? m : rpcMsg(call).m;
  const prog = u32b(cm, 12), vers = u32b(cm, 16), proc = u32b(cm, 20), pn = RPC_PROG[prog];
  const procName = (RPC_PROC[`${prog}/${vers}`] || [])[proc] || `proc-${proc}`;
  const head = `V${vers} ${procName} ${r.call ? 'Call' : 'Reply'}`;
  // 呼叫的參數從認證、驗證之後開始
  const credLen = u32b(cm, 28), args = 32 + credLen + ((4 - (credLen % 4)) % 4) + 4, verfLen = u32b(cm, args);
  const a = args + 4 + verfLen + ((4 - (verfLen % 4)) % 4);
  let extra = '';
  if (r.call) {
    if (prog === 100000 && vers === 2 && proc === 3 && cm.length >= a + 16) {
      const p2 = u32b(cm, a), v2 = u32b(cm, a + 4), pr = u32b(cm, a + 8);
      extra = ` ${RPC_PROG[p2] || 'Unknown'}(${p2}) V:${v2} ${IPPROTO[pr] || pr}`;
    } else if (prog === 100005 && (proc === 1 || proc === 3 || (vers === 2 && proc === 7)) && cm.length >= a + 4) {
      const n = u32b(cm, a);
      extra = ` ${cm.slice(a + 4, a + 4 + n)}`;
    }
    const pre = ln.retx ? `[RPC retransmission of #${ln.retx.no}]` : '';
    return { name: pn, info: `${pre}${head}${ln.reply ? ` (Reply In ${ln.reply.no})` : ''}${extra}` };
  }
  // 回應：被接受而且成功的才交給程式自己的解析器
  const vl = u32b(m, 16), st = u32b(m, 8) === 0 ? u32b(m, 20 + vl + ((4 - (vl % 4)) % 4)) : -1, body = 24 + vl + ((4 - (vl % 4)) % 4);
  if (st === 0) {
    if (prog === 100000 && vers === 2 && proc === 3 && m.length >= body + 4) { const port = u32b(m, body); extra = port ? ` Port:${port}` : ' PROGRAM_NOT_AVAILABLE'; }
    else if (prog === 100005 && proc === 1 && m.length >= body + 4) { const s = u32b(m, body); if (s) extra = ` Error:${MNT_ERR[s] || s}`; }
  }
  return { name: pn, info: `${head} (Call In ${call.no})${extra}` };
}

// ───────────────────────── UDP 的真的內容（nmap 的探測與伺服器的回應） ─────────────────────────

const u16b = (b, i) => ((b.charCodeAt(i) & 255) << 8) | (b.charCodeAt(i + 1) & 255);
const u32b = (b, i) => ((u16b(b, i) << 16) | u16b(b, i + 2)) >>> 0;
/** DNS 的名稱（處理壓縮指標）：[名稱, 下一個位置] */
function dnsNameAt(b, i) {
  const parts = [];
  let end = -1, n = 0;
  while (i < b.length && n++ < 64) {
    const l = b.charCodeAt(i) & 255;
    if (!l) { i++; break; }
    if ((l & 0xc0) === 0xc0) { if (end < 0) end = i + 2; i = u16b(b, i) & 0x3fff; continue; }
    parts.push(b.slice(i + 1, i + 1 + l));
    i += 1 + l;
  }
  return [parts.join('.') || '<Root>', end < 0 ? i : end];
}
const DNS_OP = { 0: 'Standard query', 1: 'Inverse query', 2: 'Server status request', 4: 'Zone change notification', 5: 'Dynamic update' };
const DNS_RC = { 1: 'Format error', 2: 'Server failure', 3: 'No such name', 4: 'Not implemented', 5: 'Refused' };
const DNS_T = { 1: 'A', 2: 'NS', 5: 'CNAME', 6: 'SOA', 12: 'PTR', 15: 'MX', 16: 'TXT', 28: 'AAAA', 33: 'SRV', 255: 'ANY' };
/** packet-dns.c 的 Info：運算碼、response、識別碼、錯誤，再來是問題與回答（種類 名稱 / 種類 資料） */
function dnsInfo(b) {
  if (b.length < 12) return null;
  const id = u16b(b, 0), fl = u16b(b, 2), qd = u16b(b, 4), an = u16b(b, 6), qr = fl & 0x8000, op = (fl >> 11) & 15, rc = fl & 15;
  let s = `${DNS_OP[op] || `Unknown operation (${op})`}${qr ? ' response' : ''} 0x${id.toString(16).padStart(4, '0')}${qr && rc ? ' ' + (DNS_RC[rc] || `Unknown error (${rc})`) : ''}`;
  let i = 12;
  for (let k = 0; k < qd && i < b.length; k++) { const [nm, j] = dnsNameAt(b, i); s += ` ${DNS_T[u16b(b, j)] || 'Unknown (' + u16b(b, j) + ')'} ${nm}`; i = j + 4; }
  for (let k = 0; k < an && i < b.length; k++) {
    const [, j] = dnsNameAt(b, i), t = u16b(b, j), len = u16b(b, j + 8), at = j + 10;
    s += ` ${DNS_T[t] || 'Unknown'}${t === 1 && len === 4 ? ' ' + [0, 1, 2, 3].map((x) => b.charCodeAt(at + x) & 255).join('.') : t === 2 || t === 5 || t === 12 ? ' ' + dnsNameAt(b, at)[0] : ''}`;
    i = at + len;
  }
  return s;
}
/** SNMP：BER 走一遍，拿 PDU 的種類與每一個變數的 OID */
const SNMP_PDU = { 0xa0: 'get-request', 0xa1: 'get-next-request', 0xa2: 'get-response', 0xa3: 'set-request', 0xa4: 'trap', 0xa5: 'getBulkRequest', 0xa6: 'informRequest', 0xa7: 'snmpV2-trap', 0xa8: 'report' };
function berAt(b, i) {
  const tag = b.charCodeAt(i) & 255;
  let len = b.charCodeAt(i + 1) & 255, h = 2;
  if (len & 0x80) { const n = len & 0x7f; len = 0; for (let k = 0; k < n; k++) len = len * 256 + (b.charCodeAt(i + 2 + k) & 255); h += n; }
  return { tag, s: i + h, e: i + h + len };
}
const berKids = (b, x) => { const out = []; for (let i = x.s; i < x.e && i < b.length;) { const c = berAt(b, i); out.push(c); i = c.e; } return out; };
function oidStr(b, x) {
  const v = []; let n = 0;
  for (let i = x.s; i < x.e; i++) { const c = b.charCodeAt(i) & 255; n = n * 128 + (c & 0x7f); if (!(c & 0x80)) { v.push(n); n = 0; } }
  if (!v.length) return '';
  const f = v[0] < 80 ? Math.floor(v[0] / 40) : 2;
  return [f, v[0] - 40 * f, ...v.slice(1)].join('.');
}
function snmpRawInfo(b) {
  try {
    const top = berAt(b, 0);
    if (top.tag !== 0x30) return null;
    const k = berKids(b, top), ver = k[0] && b.charCodeAt(k[0].s) & 255;
    let pdu;
    if (ver === 3) { const sp = k[3]; if (!sp) return null; const sc = sp.tag === 0x30 ? berKids(b, sp) : []; pdu = sc[2]; if (!pdu) return 'encryptedPDU: privKey Unknown'; } else pdu = k[2];
    if (!pdu) return null;
    const vbl = berKids(b, pdu)[3], oids = vbl ? berKids(b, vbl).map((vb) => oidStr(b, berKids(b, vb)[0])) : [];
    return [SNMP_PDU[pdu.tag] || `Unknown PDU (${pdu.tag})`, ...oids].join(' ');
  } catch { return null; }
}
const NTP_MODE = ['reserved', 'symmetric active', 'symmetric passive', 'client', 'server', 'broadcast', 'reserved for NTP control message', 'reserved for private use'];
const tftpInfo = (d) => (d.op === 'DATA' ? `Data Packet, Block: ${d.block}${d.last ? ' (last)' : ''}` : d.op === 'ACK' ? `Acknowledgement, Block: ${d.block}` : d.op === 'ERROR' ? `Error Code, Code: ${TFTP_ERR[d.code] || 'Unknown (' + d.code + ')'}, Message: ${d.msg}`
  : `${d.op === 'RRQ' ? 'Read' : 'Write'} Request, File: ${d.file}, Transfer type: ${d.mode || 'octet'}`);
const TFTP_OP = { 1: 'Read Request', 2: 'Write Request', 3: 'Data Packet', 4: 'Acknowledgement', 5: 'Error Code', 6: 'Option Acknowledgement' };
const TFTP_ERR = { 0: 'Not defined', 1: 'File not found', 2: 'Access violation', 3: 'Disk full or allocation exceeded', 4: 'Illegal TFTP Operation', 5: 'Unknown transfer ID', 6: 'File already exists', 7: 'No such user', 8: 'Option negotiation failed' };
/** NetBIOS 名稱（第一層編碼：每個位元組拆成兩個 'A' + 半個位元組） */
function nbName(b, i) {
  const l = b.charCodeAt(i) & 255;
  if (l !== 32) return '';
  let s = '';
  for (let k = 0; k < 16; k++) s += String.fromCharCode((((b.charCodeAt(i + 1 + k * 2) - 65) & 15) << 4) | ((b.charCodeAt(i + 2 + k * 2) - 65) & 15));
  const show = (c) => { const x = c.charCodeAt(0); return x >= 0x21 && x <= 0x7e ? c : `<${x.toString(16).padStart(2, '0')}>`; };
  const base = s.slice(0, 15).replace(/ +$/, ''), suf = s.charCodeAt(15);
  return base === '*' + '\0'.repeat(14) || s[0] === '*' ? '*' + [...s.slice(1)].map(show).join('') : `${[...base].map(show).join('')}<${suf.toString(16).padStart(2, '0')}>`;
}
/**
 * 帶著真的內容的 UDP 訊框（data.kind === 'raw'）：Wireshark 的 Protocol 與 Info。認得的照埠號（與 dis：從 RRQ 記得的 TFTP 對話）解，
 * 解不出來或沒有內容的是 UDP（Len=…）
 */
const DTLS_HS = { 1: 'Client Hello', 2: 'Server Hello', 3: 'Hello Verify Request', 11: 'Certificate', 12: 'Server Key Exchange', 13: 'Certificate Request', 14: 'Server Hello Done', 15: 'Certificate Verify', 16: 'Client Key Exchange', 20: 'Finished' };
const DTLS_ALERT = { 0: 'Close Notify', 10: 'Unexpected Message', 20: 'Bad Record MAC', 40: 'Handshake Failure', 42: 'Bad Certificate', 46: 'Certificate Unknown', 47: 'Illegal Parameter', 48: 'Unknown CA', 50: 'Decode Error', 51: 'Decrypt Error', 70: 'Protocol Version', 80: 'Internal Error' };
// Wireshark 的 format_text：看不到的字元印成 C 的跳脫（\a \b \f \n \r \t \v，其他是三位數的八進位），0x80 以上是替代字元
const WS_ESC = { 7: '\\a', 8: '\\b', 9: '\\t', 10: '\\n', 11: '\\v', 12: '\\f', 13: '\\r', 92: '\\\\' };
const wsText = (t) => [...t].map((c) => { const x = c.charCodeAt(0) & 255; return x >= 0x80 ? '\uFFFD' : WS_ESC[x] || (x < 0x20 || x === 0x7f ? '\\' + x.toString(8).padStart(3, '0') : c); }).join('');
function udpRaw(f) {
  const b = f.data.b, p = (n) => f.sport === n || f.dport === n, plain = { name: 'UDP', info: `${f.sport} → ${f.dport} Len=${b.length}` };
  if (!b.length) return plain;
  if (p(53) || p(5353)) { const i = dnsInfo(b); return i ? { name: p(5353) ? 'MDNS' : 'DNS', info: i } : plain; }
  if (p(123) && b.length >= 48) { const x = b.charCodeAt(0) & 255; return { name: 'NTP', info: `NTP Version ${(x >> 3) & 7}, ${NTP_MODE[x & 7]}` }; }
  if (p(161) || p(162)) { const i = snmpRawInfo(b); return i ? { name: 'SNMP', info: i } : plain; }
  if (p(69) || f.data.dis === 'TFTP') {
    const op = u16b(b, 0), z = b.indexOf('\0', 2);
    if (op === 1 || op === 2) { const z2 = z < 0 ? -1 : b.indexOf('\0', z + 1); return { name: 'TFTP', info: `${TFTP_OP[op]}, File: ${wsText(b.slice(2, z < 0 ? b.length : z))}, Transfer type: ${z < 0 ? '' : wsText(b.slice(z + 1, z2 < 0 ? b.length : z2))}` }; }
    if (op === 5) { const c = u16b(b, 2); return { name: 'TFTP', info: `Error Code, Code: ${TFTP_ERR[c] || 'Unknown (' + c + ')'}, Message: ${wsText(b.slice(4, b.indexOf('\0', 4) < 0 ? b.length : b.indexOf('\0', 4)))}` }; }
    return { name: 'TFTP', info: TFTP_OP[op] || `Unknown (0x${op.toString(16).padStart(4, '0')})` };
  }
  if (p(137) && b.length >= 12) {
    const fl = u16b(b, 2), qr = fl & 0x8000, op = (fl >> 11) & 15;
    if (qr) { const nm = u16b(b, 6) ? nbName(b, 12) : ''; return { name: 'NBNS', info: `${op === 0 ? 'Name query' : 'Unknown operation'} response${(fl & 15) ? ', ' + (DNS_RC[fl & 15] || 'error') : ''} ${u16b(b, 12 + 34) === 0x21 ? 'NBSTAT' : 'NB'} ${nm}`.trimEnd() }; }
    const nm = nbName(b, 12), t = u16b(b, 12 + 34);
    return { name: 'NBNS', info: `${op === 0 ? 'Name query' : 'Unknown operation'} ${t === 0x21 ? 'NBSTAT' : 'NB'} ${nm}` };
  }
  const rpc = rpcDissect(f);
  if (rpc) return rpc;
  if (p(5060) && /^(SIP\/2\.0 \d{3}|[A-Z]+ \S+ SIP\/2\.0)/.test(b)) {
    const line = b.split('\r\n')[0], cseq = (b.match(/\r\nCSeq:\s*\d+\s+(\S+)/i) || [])[1];
    return { name: 'SIP', info: /^SIP\//.test(line) ? `Status: ${line.slice(8)}${cseq ? ' (' + cseq + ')' : ''}` : `Request: ${line.replace(/ SIP\/2\.0$/, '')}` };
  }
  if ((b.charCodeAt(0) & 255) >= 20 && (b.charCodeAt(0) & 255) <= 23 && (b.charCodeAt(1) & 255) === 0xfe && b.length >= 13) {
    // Wireshark 的 DTLS：一個資料包裡的每一筆紀錄都列出來（交握訊息的名稱；epoch 不是 0 的是加密過的）
    const parts = [];
    let q = 0, v = 0xff;
    while (q + 13 <= b.length) {
      const type = b.charCodeAt(q) & 255, ep = u16b(b, q + 3), len = u16b(b, q + 11), body = b.slice(q + 13, q + 13 + len);
      v = Math.min(v, b.charCodeAt(q + 2) & 255);
      if (type === 20) parts.push('Change Cipher Spec');
      else if (type === 21) parts.push(ep ? 'Encrypted Alert' : `Alert (Level: ${body.charCodeAt(0) === 2 ? 'Fatal' : 'Warning'}, Description: ${DTLS_ALERT[body.charCodeAt(1) & 255] || 'Unknown (' + (body.charCodeAt(1) & 255) + ')'})`);
      else if (type === 23) parts.push('Application Data');
      else parts.push(ep ? 'Encrypted Handshake Message' : DTLS_HS[body.charCodeAt(0) & 255] || `Unknown Handshake Message (${body.charCodeAt(0) & 255})`);
      q += 13 + len;
    }
    return { name: v === 0xfd ? 'DTLSv1.2' : 'DTLSv1.0', info: parts.join(', ') };
  }
  if ((p(500) || p(4500)) && b.length >= 28) {
    const ex = b.charCodeAt(18) & 255;
    return { name: 'ISAKMP', info: { 2: 'Identity Protection (Main Mode)', 4: 'Aggressive', 5: 'Informational', 32: 'Quick Mode', 34: 'IKE_SA_INIT', 35: 'IKE_AUTH', 37: 'INFORMATIONAL' }[ex] || `Unknown (${ex})` };
  }
  return plain;
}

/** Wireshark 的 Protocol 欄位 */
export function protoName(f) {
  const p = (n) => f.sport === n || f.dport === n;
  if (f.frag6 && f.frag6.more) return 'IPv6'; // 還沒拼回來的那幾片：只看得到 IPv6 的 Fragment 標頭
  if (frag4Mid(f)) return 'IPv4';
  if (f.proto === 'arp') return 'ARP';
  if (f.proto === 'stp') return 'STP';
  if (f.proto === 'cdp') return 'CDP';
  if (f.proto === 'lldp') return 'LLDP';
  if (f.proto === 'dtp') return 'DTP';
  if (L2_NAME[f.proto]) return L2_NAME[f.proto];
  if (L3_NAME[f.proto]) return L3_NAME[f.proto];
  if (f.hsrp) return 'HSRP';
  if (f.glbp) return 'GLBP';
  if (f.rip) return 'RIPv' + f.rip.ver;
  if (f.proto === 'dhcp') return 'DHCP';
  if (f.proto === 'icmp') return 'ICMP';
  if (f.proto === 'icmp6') return 'ICMPv6';
  if (f.proto === 'esp') return f.ssl ? 'TLSv1.3' : 'ESP';
  if (f.proto === 'gre') return 'GRE';
  if (f.natt) return 'ESP';
  if (f.proto === 'udp' && f.data && f.data.kind === 'raw') return udpRaw(f).name;
  if (f.proto === 'udp') return p(53) ? 'DNS' : p(123) ? 'NTP' : p(514) ? 'Syslog' : p(500) || p(4500) ? 'ISAKMP' : p(1812) ? 'RADIUS' : p(69) || (f.data && f.data.kind === 'tftp') ? 'TFTP' : p(161) || p(162) ? 'SNMP' : 'UDP';
  if (f.proto === 'tcp' && (f.ftpd || (f.data && f.data.kind === 'ftpdata'))) return 'FTP-DATA'; // FTP 的資料連線（埠是控制連線裡講好的）
  if (f.proto === 'tcp' && f.data && f.data.kind === 'http') return HTTP_PORTS.some(p) && !httpMid(f) ? 'HTTP' : 'TCP'; // 回應的前幾個區段：Wireshark 等到最後一個才組回 HTTP
  if (f.proto === 'tcp' && f.data && f.data.kind === 'raw') return rawDissect(f).name;
  if (f.proto === 'tcp' && f.data) return p(23) ? 'TELNET' : p(22) ? 'SSHv2' : p(21) ? 'FTP' : p(443) || p(10443) ? 'TLSv1.3' : p(80) ? 'HTTP' : 'TCP';
  return f.proto.toUpperCase();
}
const L2_NAME = { lacp: 'LACP', udld: 'UDLD', vtp: 'VTP' };
const L3_NAME = { ospf: 'OSPF', eigrp: 'EIGRP', vrrp: 'VRRP', pim: 'PIMv2', igmp: 'IGMPv2' };
/** 沒有 IP 標頭的訊框（位址欄位顯示 MAC）。IPv6 的訊框（f.v6）位址在 src6 / dst6（已經是字串） */
export const isL2Frame = (f) => f.proto === 'arp' || (f.src == null && !f.v6);
/** IP 標頭裡的協定號碼（IPv6 是 Next Header） */
export const IP_PROTO = { icmp: 1, igmp: 2, tcp: 6, udp: 17, dhcp: 17, gre: 47, esp: 50, icmp6: 58, eigrp: 88, ospf: 89, pim: 103, vrrp: 112 };
/** 擷取畫面的位址欄：[來源, 目的] */
export function addrPair(f) {
  if (f.v6) return [f.src6, f.dst6];
  if (isL2Frame(f)) return [f.smac, f.dmac === BCAST ? 'Broadcast' : f.dmac];
  return [fmtIp(f.src), f.dst === 0xffffffff ? '255.255.255.255' : fmtIp(f.dst)];
}
/** ICMPv6 的類型號碼 */
export const ICMP6_TYPE = { unreach: 1, toobig: 2, timex: 3, echo: 128, reply: 129, rs: 133, ra: 134, ns: 135, na: 136 };
/** ICMP（IPv4）Destination Unreachable 的 code（Wireshark 的寫法） */
export const ICMP_UNREACH = { 0: 'Network unreachable', 1: 'Host unreachable', 3: 'Port unreachable', 4: 'Fragmentation needed', 13: 'Communication administratively filtered' };
/** ICMPv6 Destination Unreachable 的 code（Wireshark 的寫法） */
export const ICMP6_UNREACH = { 0: 'no route to destination', 1: 'Administratively prohibited', 3: 'Address unreachable', 4: 'Port unreachable' };
/** 封包細節裡 TCP 旗標那一行（含說明）。RST 有 seq：三向交握已經完成才被重設的；沒有：SYN 直接被拒絕 */
export const tcpFlagNote = (f) => (f.th ? `${thFlags(f.th)}（nmap -O 的${f.reply ? '探測換來的回應：這台設備的 TCP/IP 堆疊怎麼回這種封包，是 nmap 猜作業系統的依據' : '探測：故意組出各種旗標、選項與視窗，看對方的堆疊怎麼回'}）`
  : f.rst ? (f.seq != null ? 'RST, ACK（連線剛建立就被對方重設：三向交握已經完成，用戶端看到的是 Connection reset by peer）' : 'RST, ACK（那個埠不接受連線：對方的核心直接重設，用戶端看到的是 Connection refused）')
  : f.fin ? 'FIN, ACK（這一端沒有資料要送了，結束連線：對方也回一個 FIN, ACK，最後再一個 ACK）' : f.data ? 'PSH, ACK' : f.ack ? 'ACK' : f.reply ? 'SYN, ACK' : 'SYN');
/** 重送的 SYN / SYN-ACK（Wireshark 的 [TCP Retransmission]）：細節裡的說明 */
export const tcpRetxNote = (f) => (!f.retx ? null : f.reply
  ? '這個 SYN-ACK 是重送的：伺服器又收到同一個 SYN，表示它上一個 SYN-ACK 沒有送到用戶端，再回一次（序號和上一個一樣）'
  : `這個 SYN 是重送的${typeof f.retx === 'number' ? `（第 ${f.retx} 次）` : ''}：前一個送出去之後什麼都沒收到。Linux 等 1、2、4、8、16、32 秒各重送一次（序號和第一個一樣），最後再等 64 秒才放棄（Connection timed out）`);
/** Wireshark 的 TCP 旗標（tcp_flags_to_str）：FIN、SYN、RST、PSH、ACK、URG、ECE、CWR 的順序，保留位元有設的話加 Reserved，什麼都沒有是 <None> */
export function thFlags(t) {
  const n = ['FIN', 'SYN', 'RST', 'PSH', 'ACK', 'URG', 'ECE', 'CWR'].filter((_, i) => t.flags & (1 << i));
  if ((t.x2 || 0) & 1) n.push('AE');
  if ((t.x2 || 0) & 14) n.push('Reserved');
  return n.length ? n.join(', ') : '<None>';
}
/** Wireshark 的 Info 欄位裡的 TCP 選項：照封包裡的順序 MSS=、SACK_PERM、TSval= TSecr=、WS=（乘數） */
export function thOptInfo(b) {
  const o = [];
  for (let i = 0; i < b.length;) {
    const k = b[i];
    if (k === 0) break;
    if (k === 1) { i++; continue; }
    const n = Math.max(2, b[i + 1] || 2);
    if (k === 2) o.push(`MSS=${(b[i + 2] << 8) | b[i + 3]}`);
    else if (k === 3) o.push(`WS=${2 ** Math.min(14, b[i + 2])}`);
    else if (k === 4) o.push('SACK_PERM');
    else if (k === 8) o.push(`TSval=${(((b[i + 2] << 24) | (b[i + 3] << 16) | (b[i + 4] << 8) | b[i + 5]) >>> 0)} TSecr=${(((b[i + 6] << 24) | (b[i + 7] << 16) | (b[i + 8] << 8) | b[i + 9]) >>> 0)}`);
    i += n;
  }
  return o.map((x) => ' ' + x).join('');
}
/**
 * nmap -O 的探測與回應的 Info：序號是相對的（SYN 是 0；這個方向第一個不是 SYN 的封包是 1），確認號是相對於對方那個方向的起點（還不知道的話是原始值，th.rel 帶著）；
 * 有 URG 才印 Urg=
 */
function thInfo(f) {
  const t = f.th, syn = t.flags & 2, rel = t.rel || {};
  return `${f.sport} → ${f.dport} [${thFlags(t)}] Seq=${rel.s ?? (syn ? 0 : 1)}${t.flags & 16 ? ` Ack=${rel.a ?? t.ack >>> 0}` : ''} Win=${t.win}${t.flags & 32 ? ` Urg=${t.urp || 0}` : ''} Len=0${thOptInfo(t.opts)}`;
}
const flags = (f) => (f.proto !== 'tcp' ? '' : f.rst ? '[RST, ACK]' : f.fin ? '[FIN, ACK]' : f.data ? '[PSH, ACK]' : f.ack ? '[ACK]' : f.reply ? '[SYN, ACK]' : '[SYN]');
const DHCP_TYPE = { discover: 'Discover', offer: 'Offer', request: 'Request', ack: 'ACK', nak: 'NAK' };

/** LACP 的狀態旗標，照 Wireshark 的寫法：Activity、Timeout（F = 每秒送）、Aggregation、Synchronization、Collecting、Distributing */
const lacpFlags = (active, sync) => `${active ? 'A' : '*'}*G${sync ? 'SCD' : '***'}`;
/** Wireshark 的 Info 欄位 */
export function infoOf(f) {
  if (f.proto === 'arp') return f.arp.op === 1 ? `Who has ${fmtIp(f.arp.tip)}? Tell ${fmtIp(f.arp.sip)}` : `${fmtIp(f.arp.sip)} is at ${f.arp.sha}`;
  if (f.proto === 'stp') return `${f.stp.ver === 3 ? 'MST' : f.stp.ver === 0 ? 'Conf' : 'RST'}. ${f.stp.tc ? 'TC + ' : ''}Root = ${f.stp.prio}/${f.stp.ver === 3 ? 0 : f.stp.vlan}/${f.stp.root}  Cost = ${f.stp.cost}  Port = 0x80${String(f.stp.port).padStart(2, '0')}`;
  if (f.proto === 'cdp') return `Device ID: ${f.cdp.id}  Port ID: ${f.cdp.port}`;
  if (f.proto === 'lldp') return `MA/${f.smac} LA/${f.lldp.port} ${f.lldp.ttl} SysN=${f.lldp.id}`;
  if (f.proto === 'dtp') return `Dynamic Trunk Protocol（${f.dtp.mode}）`;
  if (f.proto === 'lacp') return `v1 ACTOR ${f.lacp.sys} P: ${f.lacp.port} K: ${f.lacp.key} ${lacpFlags(f.lacp.active, f.lacp.sync)} PARTNER ${f.lacp.psys} P: ${f.lacp.pport} K: ${f.lacp.pkey} ${lacpFlags(f.lacp.pactive, f.lacp.sync)}`;
  if (f.proto === 'udld') return `Probe message  Device ID: ${f.udld.id}  Port ID: ${f.udld.port}`;
  if (f.proto === 'vtp') return `Summary Advertisement, Revision: ${f.vtp.rev}, Followers: 0`;
  if (f.proto === 'ospf') return 'Hello Packet';
  if (f.proto === 'eigrp') return 'Hello';
  if (f.proto === 'vrrp') return 'Announcement (v2)';
  if (f.proto === 'pim') return 'Hello';
  if (f.proto === 'igmp') return f.igmp.type === 'report' ? `Membership Report group ${fmtIp(f.igmp.group)}` : 'Membership Query, general';
  if (f.hsrp) return `Hello (state ${f.hsrp.state})`;
  if (f.glbp) return `G: ${f.glbp.grp}, Hello, IPv4${f.glbp.fwd ? ', Request/Response?' : ''}`;
  if (f.rip) return 'Response';
  if (f.proto === 'dhcp') return `DHCP ${DHCP_TYPE[f.dhcp.type]}  - Transaction ID 0x${f.dhcp.xid}`;
  // 切開的 IPv4 封包：拼完之前的那幾片（packet-ip.c：識別碼是 %04x），拼得回來的話指出在哪一個訊框
  if (frag4Mid(f)) {
    const pn = IP_PROTO[f.proto] ?? 17, d = frag4Set(f);
    return `Fragmented IP protocol (proto=${IPPROTO_STR[pn] || 'Unknown'} ${pn}, off=${f.frag4.off}, ID=${f.frag4.id.toString(16).padStart(4, '0')})${d ? ` [Reassembled in #${d.last.no}]` : ''}`;
  }
  // 來源切開的 IPv6 封包：前面幾片只有 Fragment 標頭（nxt 是裡面的協定），最後一片到了才拼得回來
  if (f.frag6 && f.frag6.more) return `IPv6 fragment (off=${f.frag6.off} more=y ident=0x${f.frag6.id.toString(16).padStart(8, '0')} nxt=${IP_PROTO[f.proto] ?? 59})`;
  if (f.proto === 'icmp6') {
    const m = f.icmp6;
    if (m.type === 'toobig') return `Packet Too Big  MTU=${m.mtu}`;
    if (m.type === 'ns') return `Neighbor Solicitation for ${m.target} from ${m.lla}`;
    if (m.type === 'na') return `Neighbor Advertisement ${m.target} (${[m.r && 'rtr', m.s && 'sol', m.o && 'ovr'].filter(Boolean).join(', ')}) is at ${m.lla}`;
    if (m.type === 'ra') return `Router Advertisement from ${m.lla}`;
    if (m.type === 'rs') return `Router Solicitation from ${m.lla}`;
    if (m.type === 'unreach') return `Destination Unreachable (${ICMP6_UNREACH[m.code] || 'code ' + m.code})`;
    if (m.type === 'timex') return 'Time Exceeded (hop limit exceeded in transit)';
    return `Echo (ping) ${m.type === 'reply' ? 'reply  ' : 'request'}  id=0x${(m.id || 0).toString(16).padStart(4, '0')}, seq=${m.seq || 1}, hop limit=${f.hl}`;
  }
  if (f.proto === 'icmp' && f.icmpErr === 'timex') return 'Time-to-live exceeded (Time to live exceeded in transit)';
  if (f.proto === 'icmp' && f.icmpErr === 'unreach') return `Destination unreachable (${ICMP_UNREACH[f.code] || 'code ' + f.code})`;
  if (f.proto === 'icmp' && f.icmpErr) return `Destination unreachable (Fragmentation needed)  next-hop MTU=${f.mtu}`;
  if (f.proto === 'icmp') {
    // iputils 的 ping 帶著自己的識別碼與序號；seq 照 Wireshark 印成「大端/小端」兩種讀法（nmap -O 的 Echo 照它給的 ih）
    const id = f.ih ? f.ih.id : f.icmpSeq != null ? f.icmpId || 1 : f.reply ? f.dport : f.sport, sq = f.ih ? f.ih.seq : f.icmpSeq ?? 1;
    return `Echo (ping) ${f.reply ? 'reply  ' : 'request'}  id=0x${(id & 0xffff).toString(16).padStart(4, '0')}, seq=${sq & 0xffff}/${((sq & 255) << 8) | ((sq >> 8) & 255)}, ttl=${f.ttl}`;
  }
  if (f.proto === 'esp') return f.ssl ? 'Application Data（SSL-VPN 的加密內容）' : `ESP (SPI=0x${(f.spi || 0).toString(16).padStart(8, '0')})`;
  if (f.natt) return `UDP 4500 → 4500  ESP (SPI=0x${(f.spi || 0).toString(16).padStart(8, '0')})（NAT-T：ESP 包在 UDP 裡）`;
  if (f.vx3) {
    const q = f.vx3.inner || {};
    const what = q.proto === 'icmp' ? `ICMP Echo (ping) ${q.reply ? 'reply' : 'request'}` : q.proto ? `${q.proto.toUpperCase()} ${q.sport} → ${q.dport}` : 'IP';
    return `VXLAN (VNI ${f.vx3.vni})  裡面：${q.src != null ? fmtIp(q.src) : '?'} → ${q.dst != null ? fmtIp(q.dst) : '?'}  ${what}`;
  }
  if (f.proto === 'gre') {
    const q = (f.gre && f.gre.inner) || {};
    const what = q.proto === 'icmp' ? `ICMP Echo (ping) ${q.reply ? 'reply' : 'request'}` : q.proto ? `${q.proto.toUpperCase()} ${q.sport} → ${q.dport}` : 'IP';
    return `GRE${f.gre && f.gre.key != null ? ` (key ${f.gre.key})` : ''}  裡面：${q.src != null ? fmtIp(q.src) : '?'} → ${q.dst != null ? fmtIp(q.dst) : '?'}  ${what}`;
  }
  if (f.proto === 'udp' && f.data && f.data.kind === 'raw') return udpRaw(f).info;
  const name = protoName(f);
  // FTP 的資料連線：Wireshark 會寫是哪一個指令開的（LIST、RETR 檔名…）、用哪一種方式講好的（EPASV / PASV / EPRT / PORT）
  // 資料區段的 TCP 標頭是 32 個位元組（帶時間戳記）
  if (name === 'FTP-DATA') { const m = f.ftpd || f.data; return `FTP Data: ${f.ftpd ? payload(f, f.v6 ? 86 : 66) : ftpText(f.data).length} bytes (${m.via}) (${m.cmd})`; }
  if (f.proto === 'tcp' && f.data && f.data.kind === 'http') return httpInfo(f, name);
  if (f.proto === 'tcp' && f.data && f.data.kind === 'raw') return rawDissect(f).info;
  if (f.proto === 'tcp' && f.data) {
    if (name === 'TELNET') {
      const d = f.data;
      return d.kind === 'login' ? `Telnet Data …  使用者名稱：${d.user}　密碼：${d.pass}` : d.kind === 'cmd' ? `Telnet Data …  ${d.text}` : 'Telnet Data …（設備回傳的畫面）';
    }
    if (name === 'SSHv2') return `${f.reply ? 'Server' : 'Client'}: Encrypted packet (len=${f.data.kind === 'out' ? 524 : 52})`;
    if (name === 'FTP' && f.data.req != null) return `Request: ${f.data.req}`;
    if (name === 'FTP' && f.data.rsp != null) return `Response: ${String(f.data.rsp).split('\n')[0]}`;
    return `${f.sport} → ${f.dport} [PSH, ACK] Len=${payload(f, 66)}`;
  }
  if (f.proto === 'tcp' && f.bulk) return `${f.sport} → ${f.dport} [ACK] Seq=${f.seq ?? 1} Ack=${f.ackno ?? 1} Win=${winOf(f)} Len=${payload(f, f.v6 ? 86 : 66)}${f.df ? '  [DF]' : ''}`;
  if (f.proto === 'tcp' && f.th) return thInfo(f);
  if (f.proto === 'tcp' && f.rst) return `${f.sport} → ${f.dport} [RST, ACK] Seq=${f.seq ?? 1} Ack=${f.ackno ?? 1} Win=0 Len=0`;
  if (f.proto === 'tcp') return `${f.retx ? '[TCP Retransmission] ' : ''}${f.sport} → ${f.dport} ${flags(f)} Seq=${f.seq ?? (f.ack ? 1 : 0)}${f.ack || f.reply ? ` Ack=${f.ackno ?? 1}` : ''} Win=${winOf(f)} Len=0${f.mss && !f.ack ? ` MSS=${f.mss}` : ''}`;
  if (name === 'DNS') return f.reply ? 'Standard query response A' : 'Standard query A';
  if (name === 'TFTP') return f.data && f.data.kind === 'tftp' ? tftpInfo(f.data) : 'Acknowledgement, Block: 1';
  if (name === 'SNMP') return snmpInfo(f);
  return `${f.sport} → ${f.dport} Len=${payload(f, f.v6 ? 62 : 42)}`;
}

/** SNMP：v1 / v2c 的 community 是明文；v3 加密之後只看得到使用者名稱 */
function snmpInfo(f) {
  const s = f.data && f.data.snmp;
  if (!s) return f.dport === 162 ? 'snmpV2-trap' : 'get-response';
  if (s.trap) return `${s.ver === 'v3' ? 'encryptedPDU: privKey Unknown' : `snmpV2-trap  community=${s.community}`}  ${s.trap}`;
  if (s.ver === 'v3') return `msgUserName=${s.user}  encryptedPDU: privKey Unknown`;
  return `${f.reply ? 'get-response' : 'get-bulk-request'}  community=${s.community}  1.3.6.1.2.1.31.1.1.1.6 (ifHCInOctets)`;
}

// ───────────────────────── 介面計數器 ─────────────────────────

const blank = (now) => ({ ip: 0, op: 0, ib: 0, ob: 0, ibc: 0, obc: 0, imc: 0, omc: 0, crc: 0, runts: 0, giants: 0, coll: 0, late: 0, lastIn: null, lastOut: null, cleared: null, w: { t: now, ib: 0, ob: 0, ip: 0, op: 0 }, pw: null });
function ctr(state, devId, pid) {
  const all = ((state.dyn.ifc ||= {})[devId] ||= {});
  const c = (all[pid] ||= blank(state.clock));
  // 五分鐘的平均速率：每五分鐘換一次取樣的起點
  if (state.clock - c.w.t >= 300) { c.pw = c.w; c.w = { t: state.clock, ib: c.ib, ob: c.ob, ip: c.ip, op: c.op }; }
  return c;
}
/** 收到比 MTU 大的訊框 (giant)：這一端把它丟掉，記在 input errors 裡 */
export function countGiant(state, devId, pid) {
  if (pid == null || !state.dyn) return;
  const c = ctr(state, devId, pid);
  c.giants = (c.giants || 0) + 1;
  c.lastIn = state.clock;
}
/** 這個埠的計數器（沒有就是全部 0） */
export function counters(state, devId, pid) {
  const c = ((state.dyn.ifc || {})[devId] || {})[pid];
  if (!c) return { ...blank(state.clock), inRate: 0, outRate: 0, inPps: 0, outPps: 0 };
  const ref = c.pw || c.w, dt = Math.max(1, state.clock - ref.t);
  return { ...c, inRate: Math.round(((c.ib - ref.ib) * 8) / dt), outRate: Math.round(((c.ob - ref.ob) * 8) / dt), inPps: Math.round((c.ip - ref.ip) / dt), outPps: Math.round((c.op - ref.op) / dt) };
}
/** clear counters：全部歸零（不會影響連線） */
export function clearCounters(state, devId, pid) {
  const all = (state.dyn.ifc || {})[devId];
  if (!all) return;
  for (const k of pid ? [pid] : Object.keys(all)) { all[k] = blank(state.clock); all[k].cleared = state.clock; }
  if (pid == null) ((state.dyn.ifcClr ||= {})[devId] = state.clock);
}
export const clearedAt = (state, devId, pid) => { const c = ((state.dyn.ifc || {})[devId] || {})[pid]; return (c && c.cleared) ?? (state.dyn.ifcClr || {})[devId] ?? null; };

/** 哪幾端會收到壞的訊框 */
const crcEnds = (li, h) => (li.crcBoth ? [{ dev: h.from, port: h.fromPort }, { dev: h.to, port: h.toPort }] : [li.crcAt]);
function linkErrors(state, from, fromPort, to, toPort, frames) {
  const li = linkInfo(state, from, fromPort);
  if (!li || li.down || !(li.half || li.mismatch || li.crcAt)) return;
  const acc = (state.dyn.ifcAcc ||= {}), key = [from + ':' + fromPort, to + ':' + toPort].sort().join('|');
  const before = acc[key] || 0;
  acc[key] = before + frames;
  const hits = (every) => Math.floor(acc[key] / every) - Math.floor(before / every);
  // 光纖收到的光太弱（接頭髒了、太長、彎太多）：那一端收到的訊框有一部分位元錯誤，就是 CRC 錯誤（大約每 15 個一個）
  // 銅纜太長：兩個方向的訊號都太弱，兩端都收得到壞的訊框 (crcBoth)
  if (li.crcAt) {
    if (li.crcBoth || (to === li.crcAt.dev && toPort === li.crcAt.port)) { const n = hits(15); if (n > 0) ctr(state, to, toPort).crc += n; }
    if (!li.half && !li.mismatch) return;
  }
  if (li.mismatch) {
    // 雙工不一致：半雙工的那一端以為發生碰撞（而且是在訊框送到一半之後，所以是 late collision）；
    // 全雙工的那一端收到被打斷的訊框，就是 CRC 錯誤與過短的訊框 (runt)
    const [half, full] = li.duplex === 'half' ? [[from, fromPort], [to, toPort]] : [[to, toPort], [from, fromPort]];
    const n = hits(3);
    if (n > 0) {
      const h = ctr(state, half[0], half[1]), f = ctr(state, full[0], full[1]);
      h.late += n; h.coll += n; f.crc += n; f.runts += Math.ceil(n * 0.6);
    }
  } else {
    const n = hits(25); // 半雙工 (Hub)：偶爾兩端同時送，正常的碰撞
    if (n > 0) ctr(state, from, fromPort).coll += n;
  }
}

/** 一個訊框從 from 的 fromPort 送出、從 to 的 toPort 收進來 */
function countFrame(state, from, fromPort, to, toPort, f, n = 1, bytes = null, noErr = false) {
  const len = bytes ?? frameLen(f) * n, multi = isMulti(f.dmac), now = state.clock;
  if (fromPort != null) {
    const a = ctr(state, from, fromPort);
    a.op += n; a.ob += len; a.lastOut = now;
    if (f.dmac === BCAST) a.obc += n; else if (multi) a.omc += n;
  }
  // 單向的光纖：收不到的那一端什麼都沒進來，接收的計數停著不動
  if (toPort != null && !(state.rt && state.rt.deaf && state.rt.deaf.has(to + ':' + toPort))) {
    const b = ctr(state, to, toPort);
    b.ip += n; b.ib += len; b.lastIn = now;
    if (f.dmac === BCAST) b.ibc += n; else if (multi) b.imc += n;
  }
  if (fromPort != null && toPort != null && !noErr) linkErrors(state, from, fromPort, to, toPort, n);
}

const portAt = (state, cableId, devId) => {
  const c = state.cables.find((x) => x.id === cableId);
  return !c ? null : c.a.dev === devId ? c.a.port : c.b.dev === devId ? c.b.port : null;
};

// ───────────────────────── 封包擷取 ─────────────────────────

/**
 * tcpdump（主機的終端機）：和 Wireshark 的擷取分開記，指令一邊收一邊印。frames 是還沒取走的；port 記著是從哪一個埠進出的（-i 選網路卡用）
 */
export function setTap(state, devId, on) {
  const tap = (state.dyn.tap ||= {});
  if (on) tap[devId] = { on: true, tap: true, t0: state.clock, seq: 0, frames: [] };
  else delete tap[devId];
}
export const tapOf = (state, devId) => ((state.dyn.tap || {})[devId]) || null;
/** 取走還沒印的（照時間排好） */
export function tapTake(state, devId) {
  const t = tapOf(state, devId);
  if (!t) return [];
  const out = t.frames.splice(0);
  return out.sort((a, b) => a.clk - b.clk);
}

/** 開始 / 停止擷取。開始時清掉上一次的結果 */
export function setCapture(state, devId, on) {
  const cap = (state.dyn.cap ||= {});
  if (on) cap[devId] = { on: true, t0: state.clock, seq: 0, frames: [] };
  else if (cap[devId]) cap[devId].on = false;
}
export const captureOf = (state, devId) => ((state.dyn.cap || {})[devId]) || null;
const MAX_FRAMES = 500;

/** at：這個訊框真正的時間（背景的控制訊框是事後補上去的）；沒有給就是現在。port：從這台的哪一個埠進出 */
function record(state, devId, f, how, at, port) {
  const c = (state.dyn.cap || {})[devId], tp = (state.dyn.tap || {})[devId];
  const sinks = [c && c.on ? c : null, tp && tp.on ? tp : null].filter(Boolean);
  if (!sinks.length) return;
  // 補送的封包（engine/connjob.js：時間一次跳了很多秒，時鐘暫時撥回它該送的那一秒）：照那個時間排回去，同一趟裡的先後照舊
  const rp = state.dyn.replay;
  // nmap 的探測（engine/nmapscan.js）：每一個探測有精確的送出時間 t；往返時間要等探測走完才知道，先記下來，exactDone() 再排到正確的時間
  if (at == null && rp && rp.exact) {
    // 回應：探測本身是 ARP 的話是 ARP reply，其他的探測不算路上順便做的 ARP
    const e = rp.exact, k = (e.k = (e.k || 0) + 1), from = devId === e.from;
    const back = e.arp ? f.proto === 'arp' && f.arp && f.arp.op === 2 : f.proto !== 'arp' && (f.reply || f.err || f.icmpErr);
    if (e.phase === 0 && back) e.phase = 1;
    const ph = e.phase;
    if (from && ph === 1 && back) e.phase = 2;
    for (const x of sinks) { const r = keep(state, x, devId, f, how, e.t + k * 1e-6, x === tp ? port : undefined, x === tp ? 5000 : MAX_FRAMES); if (r) (e.recs ||= []).push({ c: x, x: r, ph, from, k }); }
    return;
  }
  if (at == null && rp) { at = Math.max(state.clock + (((sinks[0].seq + 1) % 5000) * 0.000213) % 0.95, (rp[devId] || 0) + 0.000213); rp[devId] = at; }
  for (const x of sinks) keep(state, x, devId, f, how, at, x === tp ? port : undefined, x === tp ? 5000 : MAX_FRAMES);
}
/**
 * nmap 的一個探測走完了，往返時間是 rtt 秒：這一趟記下來的訊框排到正確的時間 ——
 * 送的那台：探測在 t、回應在 t + rtt；路上的設備：去程 t + rtt/4、回程 t + 3rtt/4；收到回應之後（SYN 掃描自己的核心回的 RST）在 t + rtt 之後
 */
export function exactDone(e, rtt) {
  if (!e.recs) return;
  const touched = new Set();
  for (const r of e.recs) {
    const off = r.ph === 0 ? (r.from ? 0 : rtt / 4) : r.ph === 1 ? (r.from ? rtt : (rtt * 3) / 4) : rtt + 0.00001;
    const at = e.t + off + r.k * 1e-6, c = r.c;
    r.x.t = Math.max(0, at - c.t0);
    r.x.clk = at;
    if (c.tap && (c.lastT == null || r.x.t > c.lastT)) c.lastT = r.x.t;
    touched.add(c);
  }
  for (const c of touched) {
    const n = c.frames.length;
    let sorted = true;
    for (let i = 1; i < n; i++) if (c.frames[i - 1].t > c.frames[i].t) { sorted = false; break; }
    if (sorted) continue;
    c.frames.sort((a, b) => a.t - b.t);
    const base = c.seq - n;
    c.frames.forEach((x, k) => { x.no = base + k + 1; });
  }
}
function keep(state, c, devId, f, how, at, port, max) {
  if (at != null && at < c.t0) return;
  // [TCP Retransmission]：和 Wireshark 一樣，要在這一份擷取裡看過同一個 SYN（或 SYN-ACK）才標成重送 —— 擷取是後來才開始的話，第一個看到的不標
  if (f.retx && !c.frames.some((x) => x.proto === 'tcp' && !x.ack && !x.rst && !!x.reply === !!f.reply && x.sport === f.sport && x.dport === f.dport && (f.v6 ? x.src6 === f.src6 && x.dst6 === f.dst6 : !x.v6 && x.src === f.src && x.dst === f.dst))) { f = { ...f }; delete f.retx; }
  const d = state.devices[devId], own = d && d.ifaces.some((i) => i.rt && i.rt.mac === f.dmac || i.rt && i.rt.mac === f.smac);
  c.seq++;
  // 同一秒之內的訊框，時間往後錯開一點點，才排得出先後
  let t = at != null ? Math.max(0, at - c.t0) : state.clock - c.t0 + ((c.seq % 5000) * 0.000213) % 0.95;
  // 現在才送的訊框不會排在已經記下來的前面（背景的訊框帶著一點隨機的延遲，可能剛好落在這一秒的後面）
  // （tcpdump 的已經被取走了：記著最後一個的時間）
  const lastT = c.frames.length ? c.frames[c.frames.length - 1].t : c.tap ? c.lastT : null;
  if (at == null && lastT != null && lastT >= t) t = lastT + 0.000213;
  if (c.tap && (c.lastT == null || t > c.lastT)) c.lastT = t;
  const x = { ...f, no: c.seq, t, clk: c.t0 + t, how: how || (own || isMulti(f.dmac) ? '' : 'promisc'), len: frameLen(f), ...(port != null ? { port } : {}) };
  c.frames.push(x);
  rpcPair(c, x);
  // DNS 的答案是查完才知道的（engine/sim/resolve.js）：記下這個訊框，補上答案的時候長度跟著改
  if (f.dns && f.dns.refs) f.dns.refs.push(x);
  // 事後補上的訊框比已經記下來的早：照時間排回去，編號跟著重排
  const n = c.frames.length;
  if (at != null && n > 1 && c.frames[n - 2].t > t) {
    c.frames.sort((a, b) => a.t - b.t);
    const base = c.seq - n;
    c.frames.forEach((x, k) => { x.no = base + k + 1; });
  }
  if (c.frames.length > max) c.frames.shift();
  return x;
}
/** DNS 的回答補上之後：記下來的訊框重新算長度 */
export function dnsSized(q) {
  for (const x of q.refs || []) x.len = frameLen({ ...x, no: null, len: 0 });
}

// ───────────────────────── SPAN ─────────────────────────

/** 這台交換器有哪些埠是 SPAN 的目的埠（這些埠只送出鏡像的訊框，不轉送一般流量） */
export function spanDest(d, pid) {
  const s = d.sw && d.sw.span;
  return !!s && Object.values(s).some((x) => x.dst === pid);
}
/** 訊框從 pid 進來 (rx) 或送出 (tx) 時，要不要複製一份：回傳 { ports: 這台的目的埠, vlans: 要放進去的 RSPAN VLAN } */
function spanCopies(d, pid, dir) {
  const s = d.sw && d.sw.span, out = { ports: [], vlans: [] };
  if (!s) return out;
  for (const x of Object.values(s)) {
    const m = x.src && x.src[pid];
    if (!m || !(m === 'both' || m === dir)) continue;
    if (x.dst && x.dst !== pid) out.ports.push(x.dst);
    if (x.dstVlan != null) out.vlans.push(x.dstVlan);
  }
  return out;
}
/** 訊框從 sw 的 pid 進來 (rx) 或送出 (tx)：要複製到哪些目的埠（本機的，加上 RSPAN 另一頭的） */
function spanTargets(state, sw, pid, dir) {
  const d = state.devices[sw];
  if (!d || !d.sw || !d.sw.span || pid == null) return [];
  const c = spanCopies(d, pid, dir);
  const out = c.ports.map((p) => ({ dev: sw, port: p }));
  for (const v of c.vlans) out.push(...rspanReach(state, sw, v).targets);
  return out;
}
const isRspan = (d, v) => !!(d && d.sw && d.sw.mode === 'vlan' && (d.sw.vlans || []).some((x) => x.id === v && x.rspan));
const trunkCarries = (d, pid, v) => {
  const pc = d.sw && d.sw.ports[pid], t = d.rt && d.rt.dtp && d.rt.dtp[pid];
  if (!pc || !(t ? t.oper === 'trunk' : pc.mode === 'trunk')) return false;
  const l = parseVlanList(pc.allowed);
  return l == null || l.includes(v);
};
/**
 * RSPAN：從一台交換器把鏡像的訊框放進 RSPAN VLAN 之後，會送到哪些遠端的目的埠。
 * 回傳 { targets: [{ dev, port }], why: [走不過去的原因] }：VLAN 要在路上每一台交換器都是 remote-span，Trunk 兩端都要允許它
 */
export function rspanReach(state, swId, vlan) {
  const start = state.devices[swId], targets = [], why = [];
  if (!isRspan(start, vlan)) return { targets, why: [`${start ? start.name : swId} 上的 VLAN ${vlan} 不是 remote-span`] };
  const seen = new Set([swId]), queue = [swId];
  while (queue.length) {
    const id = queue.shift(), d = state.devices[id];
    if (id !== swId) for (const x of Object.values(d.sw.span || {})) if (x.srcVlan === vlan && x.dst) targets.push({ dev: id, port: x.dst });
    for (const p of d.ports) {
      const l = state.rt.links[id + ':' + p.id];
      if (!l || seen.has(l.dev)) continue;
      const o = state.devices[l.dev];
      if (!o || !o.sw || o.sw.mode !== 'vlan' || !o.sw.ports[l.port]) continue;
      const op = o.ports.find((x) => x.id === l.port);
      if (!trunkCarries(d, p.id, vlan)) { if (d.sw.ports[p.id] && d.sw.ports[p.id].mode === 'trunk') why.push(`${d.name} 的 ${p.label}（往 ${o.name}）沒有允許 VLAN ${vlan}`); continue; }
      if (!trunkCarries(o, l.port, vlan)) { why.push(`${o.name} 的 ${op ? op.label : l.port}（往 ${d.name}）沒有允許 VLAN ${vlan}`); continue; }
      if (!isRspan(o, vlan)) { why.push(`${o.name} 沒有 VLAN ${vlan}，或它不是 remote-span`); continue; }
      seen.add(l.dev); queue.push(l.dev);
    }
  }
  if (!targets.length && !why.length) why.push(`沒有任何一台交換器把 VLAN ${vlan} 當成來源（monitor session <n> source remote vlan ${vlan}）並指定目的埠`);
  return { targets, why };
}

// ───────────────────────── 每一段線路 ─────────────────────────

/**
 * 訊框走過一段線路（引擎的每一個 hop 都會呼叫）：計數、擷取、鏡像、FortiGate 的 sniffer。
 * h: { cable, wifi, from, fromPort, to, toPort, tag }；leak: Hub 或泛洪時多送出去的副本
 */
export function onHop(state, h, frame, leak, at) {
  const q = state.dyn.dnsQ, dns = q && frame.proto === 'udp' && !frame.dns && (frame.sport === 53 || frame.dport === 53);
  const f = { ...frame, tag: h.tag ?? null, ...(dns ? { dns: q } : {}) };
  if (!h.wifi) countFrame(state, h.from, h.fromPort, h.to, h.toPort, f);
  record(state, h.from, f, 'out', at, h.fromPort);
  record(state, h.to, f, undefined, at, h.toPort);
  sniff(state, h.from, h.fromPort, 'out', f);
  sniff(state, h.to, h.toPort, 'in', f);
  epcRecord(state, h.from, h.fromPort, 'out', f); // IOS 的 monitor capture
  epcRecord(state, h.to, h.toPort, 'in', f);
  for (const x of leak || []) {
    const fp = portAt(state, x.cable, x.from), tp = portAt(state, x.cable, x.to);
    countFrame(state, x.from, fp, x.to, tp, f);
    record(state, x.to, f, undefined, undefined, tp);
  }
  // 連接埠鏡像：同一個訊框在同一個目的埠只複製一次
  const done = new Set();
  const mirror = (sw, pid, dir) => {
    for (const t of spanTargets(state, sw, pid, dir)) {
      if (done.has(t.dev + ':' + t.port)) continue;
      done.add(t.dev + ':' + t.port);
      const l = state.rt.links[t.dev + ':' + t.port];
      if (!l) continue;
      countFrame(state, t.dev, t.port, l.dev, l.port, f);
      record(state, l.dev, f, 'span', undefined, l.port);
    }
  };
  if (!h.wifi) { mirror(h.to, h.toPort, 'rx'); mirror(h.from, h.fromPort, 'tx'); }
}

/** 持續的背景流量：一段線路上這段時間送了多少位元組（另一個方向是 TCP 的確認封包） */
export function countBytes(state, h, bytes) {
  if (h.wifi || !h.cable || bytes <= 0) return;
  const pk = Math.max(1, Math.round(bytes / 1514));
  countFrame(state, h.from, h.fromPort, h.to, h.toPort, { dmac: '' }, pk, bytes, true);
  countFrame(state, h.to, h.toPort, h.from, h.fromPort, { dmac: '' }, Math.ceil(pk / 2), Math.ceil(pk / 2) * 66, true);
  const li = linkInfo(state, h.from, h.fromPort);
  if (li && !li.down && li.crcAt) for (const e of crcEnds(li, h)) ctr(state, e.dev, e.port).crc += Math.max(1, Math.round(pk * (e.dev === h.to ? 0.002 : 0.0005)));
}

/** 狂送廣播的設備：只算計數器，單一方向 */
export function countBcast(state, h, bytes) {
  if (!h.cable || bytes <= 0) return;
  countFrame(state, h.from, h.fromPort, h.to, h.toPort, { dmac: BCAST }, Math.max(1, Math.round(bytes / 64)), bytes, true);
}

/** 洪水流量：只算計數器，單一方向（沒有人回） */
export function countFlood(state, h, bytes) {
  if (!h.cable || bytes <= 0) return;
  countFrame(state, h.from, h.fromPort, h.to, h.toPort, { dmac: '' }, Math.max(1, Math.round(bytes / 1414)), bytes, true);
}

/** iperf3 之類的大量資料：只算計數器（不逐一擷取） */
export function onBulk(state, hops, mbps, secs, retr) {
  const seen = new Set();
  for (const h of hops) {
    if (h.wave || h.wifi || h.reply || !h.cable || seen.has(h.cable) || h.proto === 'arp') continue;
    seen.add(h.cable);
    const pk = Math.max(1, Math.round((mbps * 1e6 * secs) / 8 / 1514));
    countFrame(state, h.from, h.fromPort, h.to, h.toPort, { dmac: '' }, pk, pk * 1514);
    countFrame(state, h.to, h.toPort, h.from, h.fromPort, { dmac: '' }, Math.ceil(pk / 2), Math.ceil(pk / 2) * 66);
    const li = linkInfo(state, h.from, h.fromPort);
    if (li && li.mismatch && retr) {
      const [half, full] = li.duplex === 'half' ? [[h.from, h.fromPort], [h.to, h.toPort]] : [[h.to, h.toPort], [h.from, h.fromPort]];
      const a = ctr(state, half[0], half[1]), b = ctr(state, full[0], full[1]);
      a.late += Math.round(retr * 0.7); a.coll += retr; b.crc += Math.round(retr * 0.8); b.runts += Math.round(retr * 0.5);
    } else if (li && li.half) ctr(state, h.from, h.fromPort).coll += Math.round(pk * 0.03);
    if (li && li.crcAt) for (const e of crcEnds(li, h)) ctr(state, e.dev, e.port).crc += Math.max(1, Math.round(pk * (e.dev === h.to ? 0.02 : 0.004)));
  }
}

// ───────────────────────── 背景流量 ─────────────────────────

/** 字串 → 0 到 1 之間固定的數字：每一台設備的計時器各自從開機那一刻算起，同一種訊框不會大家剛好同時送 */
const frac = (s) => { let x = 2166136261; for (let k = 0; k < s.length; k++) { x ^= s.charCodeAt(k); x = Math.imul(x, 16777619); } return ((x >>> 0) % 997) / 997; };
const L3_BIND = new Set(['port', 'sub', 'svi', 'bridge']);
const LACP_MAC = '01:80:c2:00:00:02';

/**
 * 時間前進時，網路上本來就有的控制訊框。計數器會一直往上跳，接在那個網段的電腦開 Wireshark 也看得到：
 * - 只在一段線路上有意義的（L2）：STP 的 BPDU（每 2 秒）、CDP（60 秒）、LLDP（30 秒）、DTP（30 秒）、LACP（30 秒）、UDLD（15 秒）、VTP（300 秒）。
 *   對面是 Hub 或非網管型交換器的話，它不懂這些協定，會原封不動送到其他每一個埠
 * - 送到多點傳送位址的 IP 封包（hello.js）：OSPF / EIGRP 的 Hello、RIP 的更新、VRRP / HSRP / GLBP 的通告、PIM Hello、IGMP 查詢。
 *   交換器把它們泛洪到同一個 VLAN 的每一個埠，所以同一個 VLAN 的電腦都收得到，SPAN 也會複製一份
 */
export function background(state, { isBridge, uptime0, explore }) {
  const dyn = state.dyn, now = state.clock, first = dyn.ifcT == null;
  const t0 = first ? now - uptime0 : dyn.ifcT;
  dyn.ifcT = now;
  if (now <= t0) return;
  // 這段時間裡送了幾個（n）、最後一個是什麼時候送的（last）
  // shift：比同一個 key 的訊框晚幾秒（回應別人的訊框用）
  const tick = (every, key, shift = 0) => { const p = (frac(key) * every + shift) % every, a = Math.floor((now - p) / every); return { n: a - Math.floor((t0 - p) / every), last: a * every + p, every }; };
  const down = state.down || {}, booting = state.rt.booting || {}, links = state.rt.links;
  const alive = (d) => !down[d.id] && !state.rt.off[d.id] && !(booting[d.id] > 0);
  // 有在擷取的主機：這段時間收到的控制訊框先收集起來，最後照時間排好再放進去（一次跳很久的話只補最近的）
  // Wireshark 與 tcpdump 都算：t0 取早的那一個（各自再照自己的 t0 過濾）
  const caps = {};
  if (!first) {
    for (const id of new Set([...Object.keys(dyn.cap || {}), ...Object.keys(dyn.tap || {})])) {
      const on = [(dyn.cap || {})[id], (dyn.tap || {})[id]].filter((c) => c && c.on);
      if (on.length) caps[id] = { t0: Math.min(...on.map((c) => c.t0)), sinks: on };
    }
  }
  const queue = [];
  const capture = (to, f, tk, how, port) => {
    const c = caps[to];
    if (!c) return;
    for (let k = Math.min(tk.n, Math.max(1, Math.ceil(HELLO_KEEP / tk.every)), 150) - 1; k >= 0; k--) {
      const at = tk.last - k * tk.every;
      if (at >= c.t0) queue.push({ to, f, at, how, port });
    }
  };
  /** n 個訊框走過一段線路：兩端的計數器，還有線路本身的毛病造成的錯誤 */
  const wireOut = (from, pid, to, toPort, f, n) => {
    countFrame(state, from, pid, to, toPort, f, n, null, true);
    // 控制訊框只有一個方向在送，很少剛好和對方撞在一起；雙工不一致的線還是會零星出錯
    const li = linkInfo(state, from, pid);
    if (li && li.mismatch) {
      const acc = (dyn.bgAcc ||= {}), k = from + ':' + pid, before = acc[k] || 0;
      acc[k] = before + n;
      const e = Math.floor(acc[k] / 40) - Math.floor(before / 40);
      if (e > 0) {
        const [half, full] = li.duplex === 'half' ? [[from, pid], [to, toPort]] : [[to, toPort], [from, pid]];
        const a = ctr(state, half[0], half[1]), b = ctr(state, full[0], full[1]);
        a.late += e; a.coll += e; b.crc += e; b.runts += Math.ceil(e * 0.6);
      }
    }
    // 光纖收到的光太弱：那一端收到的控制訊框也有一部分是 CRC 錯誤（閒置的時候 CRC 也會慢慢增加）
    if (li && li.crcAt && li.crcAt.dev === to && li.crcAt.port === toPort) {
      const acc = (dyn.bgAcc ||= {}), k = 'crc>' + to + ':' + toPort, before = acc[k] || 0;
      acc[k] = before + n;
      const e = Math.floor(acc[k] / 15) - Math.floor(before / 15);
      if (e > 0) ctr(state, to, toPort).crc += e;
    }
  };
  /** Hub 與非網管型交換器：不懂這些協定，照樣送到其他每一個埠（LLDP、LACP 用的是交換器不該轉送的位址，只有 Hub 照送） */
  const relay = (id, inPort, f, tk, n, seen) => {
    const x = state.devices[id];
    if (!x || !(x.kind === 'hub' || x.kind === 'switch') || !alive(x) || seen.has(id)) return;
    if (x.kind !== 'hub' && (f.proto === 'lldp' || f.proto === 'lacp')) return;
    seen.add(id);
    for (const p of x.ports) {
      const l = p.id !== inPort && links[id + ':' + p.id];
      if (!l) continue;
      wireOut(id, p.id, l.dev, l.port, f, n);
      capture(l.dev, f, tk, undefined, l.port);
      relay(l.dev, l.port, f, tk, n, seen);
    }
  };
  /** 只在這一段線路上有意義的 L2 控制訊框。mult：Trunk 上每個 VLAN 各送一個的 BPDU */
  const send = (d, pid, f, every, key, mult = 1) => {
    const l = links[d.id + ':' + pid], tk = tick(every, d.id + '|' + key);
    if (!l || tk.n <= 0) return;
    wireOut(d.id, pid, l.dev, l.port, f, tk.n * mult);
    capture(l.dev, f, tk, undefined, l.port);
    relay(l.dev, l.port, f, tk, tk.n * mult, new Set([d.id]));
  };
  /** 送到多點傳送位址的 IP 控制封包：泛洪到整個廣播網域 */
  const anySpan = Object.values(state.devices).some((d) => d.sw && d.sw.span && Object.keys(d.sw.span).length > 0);
  const l3 = (d, i) => {
    const list = l3Hellos(state, d, i).map((h) => { const key = `${d.id}|${i.id}|${h.f.proto}${h.f.dport || ''}`; return { ...h, key, tk: tick(h.every, key) }; }).filter((h) => h.tk.n > 0 || h.elect);
    if (!list.length) return;
    const dom = explore(state, d.id, i, { trace: true });
    for (const h of list) {
      // IGMP querier：同一個網段裡 IP 最小的那一台才送查詢
      if (h.elect === 'igmp' && dom.some((e) => igmpCand(state.devices[e.dev], e.iface) && e.iface.rt.ip < i.rt.ip)) continue;
      // 有加入群組的主機：收到一般查詢之後隔幾秒（每一台不一樣，最多 10 秒）各回一個 Membership Report，一路送回 querier
      if (h.elect === 'igmp') {
        for (const e of dom) {
          const x = state.devices[e.dev];
          if (!x || !(x.igmp || []).length || !alive(x) || !e.iface.rt || e.iface.rt.ip == null) continue;
          const tk = tick(h.every, h.key, 0.5 + frac(e.dev) * 9);
          if (tk.n <= 0) continue;
          for (const g of x.igmp) {
            const gip = parseIp(g);
            if (gip == null) continue;
            const f = { proto: 'igmp', smac: e.iface.rt.mac, dmac: mcastMac(gip), src: e.iface.rt.ip, dst: gip, ttl: 1, dscp: 48, len: 46, igmp: { type: 'report', ver: 2, group: gip } };
            for (const hop of e.path) if (!hop.wifi && hop.cable) wireOut(hop.to, hop.toPort, hop.from, hop.fromPort, hop.tag != null ? { ...f, tag: hop.tag } : f, tk.n);
            capture(e.dev, f, tk, 'out', e.iface.bind && e.iface.bind.port);
          }
        }
      }
      if (h.tk.n <= 0) continue;
      const done = new Set();
      for (const l of dom.links || []) {
        const f = l.tag != null ? { ...h.f, tag: l.tag } : h.f;
        wireOut(l.from, l.fromPort, l.to, l.toPort, f, h.tk.n);
        if (!anySpan) continue;
        // 連接埠鏡像：一般的 IP 封包，SPAN 照樣複製（BPDU、CDP 這些 L2 的控制訊框預設不會送到目的埠）
        for (const t of [...spanTargets(state, l.to, l.toPort, 'rx'), ...spanTargets(state, l.from, l.fromPort, 'tx')]) {
          const k = t.dev + ':' + t.port, m = links[k];
          if (done.has(k) || !m) continue;
          done.add(k);
          countFrame(state, t.dev, t.port, m.dev, m.port, f, h.tk.n, null, true);
          capture(m.dev, f, h.tk, 'span', m.port);
        }
      }
      for (const e of dom) {
        if (!caps[e.dev]) continue;
        // RA Guard：RA 從掛了 host 政策的埠進到交換器就被丟掉，後面的主機收不到
        if (h.ra && e.path.some((x) => { const sw = state.devices[x.to]; return !!(sw && sw.sw && x.toPort && raBlocked(sw, x.toPort)); })) continue;
        const tag = (e.path[e.path.length - 1] || {}).tag;
        capture(e.dev, tag != null ? { ...h.f, tag } : h.f, h.tk, undefined, e.iface && e.iface.bind && e.iface.bind.port);
      }
    }
  };

  for (const d of Object.values(state.devices)) {
    if (!alive(d)) continue;
    const vsw = d.sw && d.sw.mode === 'vlan';
    const trunkAt = (pid) => (d.rt.dtp && d.rt.dtp[pid] ? d.rt.dtp[pid].oper === 'trunk' : d.sw.ports[pid].mode === 'trunk');
    // STP：指定埠 (designated) 每個 hello time（根橋設定的，預設 2 秒）送出一個 BPDU；根埠與替代埠只收不送。
    // 傳統的 STP 送設定 BPDU（版本 0）、Rapid PVST+ 送 RST BPDU（版本 2；對面是傳統 STP 就改送版本 0）、MST 送版本 3
    if (vsw && !(d.sw.stp && d.sw.stp.on === false) && d.rt.stp) {
      const s = d.rt.stp;
      for (const [pid, pc] of Object.entries(d.sw.ports)) {
        if (!isBridge(d, pid) || spanDest(d, pid) || bpduSilent(d, pid, edgePort(d, pc, pid))) continue;
        const roles = Object.values(s.roles[pid] || {});
        if (roles.length && roles.every((r) => r === 'root' || r === 'altn')) continue;
        const trunk = trunkAt(pid);
        const vl = trunk ? d.sw.vlans.length : 1;
        const v = trunk ? pc.native : pc.vlan, root = state.devices[s.root[v] || s.root[Object.keys(s.root)[0]] || d.id];
        const rs = (root && root.rt.stp) || s, rmac = rs.mac || s.mac;
        const port = Math.max(1, d.ports.findIndex((p) => p.id === pid) + 1);
        const tm = stpTimersCfg(root && root.sw ? root : d, v), hops = root === d ? 0 : (s.dist && s.dist[v]) || 1;
        const legacy = ((s.nb || {})[pid] || []).some((id) => state.devices[id] && state.devices[id].rt.stp && state.devices[id].rt.stp.mode === 'pvst');
        const ver = s.mode === 'mst' ? 3 : s.mode === 'pvst' || legacy ? 0 : 2;
        const tr = (s.trans || {})[pid + '|' + v], fwding = !tr && !(d.rt.wait && d.rt.wait[pid] > 0);
        const tcRec = ((state.dyn.tc || {})[d.id] || {})[v], tc = !!tcRec && state.clock - tcRec.at < tm.age + tm.fwd;
        const m = mstOf(d);
        send(d, pid, { proto: 'stp', smac: s.mac, dmac: STP_MAC, stp: { prio: (rs.vp || {})[v] ?? rs.prio, bprio: (s.vp || {})[v] ?? s.prio, vlan: v, root: rmac, cost: hops * 4, port, ver, hops,
          hello: tm.hello, age: tm.age, fwd: tm.fwd, fwding, tc, ...(ver === 3 ? { mst: { name: m.name || '', rev: +m.rev || 0 } } : {}) } }, tm.hello, 'stp', vl);
      }
    }
    // CDP（預設每 60 秒）、LLDP（預設每 30 秒）：有開的埠才送；DTP 每 30 秒，只有在協商的埠（dynamic、沒有 nonegotiate 的 trunk）
    const smac = (d.ifaces.find((i) => i.rt && i.rt.mac) || { rt: {} }).rt.mac || '00:00:0c:00:00:00';
    const sysMac = (d.rt.stp && d.rt.stp.mac) || smac;
    const cdpT = cdpCfg(d).timer, lldpT = lldpCfg(d).timer;
    // VTP：server 與 client 每 300 秒從 Trunk 送一次摘要（網域名稱與 revision）；transparent 與 off 自己不送
    const vtp = vsw && (d.kind === 'mswitch' || d.kind === 'l3switch') && /^c/.test(d.model || '') ? { mode: 'server', domain: '', ver: 1, rev: 0, ...(d.sw.vtp || {}) } : null;
    for (const p of d.ports) {
      const l = links[d.id + ':' + p.id];
      if (!l || (d.sw && spanDest(d, p.id))) continue;
      if (cdpOn(d, p.id)) send(d, p.id, { proto: 'cdp', smac, dmac: CDP_MAC, cdp: { id: deviceIdOf(d), port: p.label } }, cdpT, 'cdp');
      if (lldpTxOn(d, p.id)) send(d, p.id, { proto: 'lldp', smac, dmac: LLDP_MAC, lldp: { id: deviceIdOf(d).split('.')[0], port: p.label, ttl: lldpCfg(d).hold } }, lldpT, 'lldp');
      const pc = vsw && d.sw.ports[p.id];
      if (!pc) continue;
      if (DTP_MODELS.has(d.model) && !pc.noneg && pc.mode !== 'routed' && pc.mode !== 'access') {
        send(d, p.id, { proto: 'dtp', smac, dmac: CDP_MAC, dtp: { mode: pc.mode === 'trunk' ? 'trunk' : pc.mode.replace('dynamic-', ''), status: d.rt.dtp && d.rt.dtp[p.id] ? d.rt.dtp[p.id].oper : '' } }, 30, 'dtp');
      }
      // LACP：active 的成員埠每 30 秒送一個 LACPDU（slow）；passive 要先聽到對方的才會回
      const odd = (x, pid) => !!((x.rt.lag || {})[pid] || {}).ios; // 和 Port-channel 不相容、被停用的成員不送 LACP
      if (+pc.lag > 0 && (pc.lagMode || 'active') !== 'on' && !odd(d, p.id)) {
        const o = state.devices[l.dev], opc = o && o.sw && o.sw.ports && o.sw.ports[l.port], peer = opc && +opc.lag > 0 && (opc.lagMode || 'active') !== 'on' && !odd(o, l.port) ? opc : null;
        const mode = pc.lagMode || 'active';
        if (mode === 'active' || (peer && (peer.lagMode || 'active') === 'active')) {
          const idx = (x, pid) => Math.max(1, x.ports.findIndex((q) => q.id === pid) + 1);
          const omac = peer ? (o.rt.stp && o.rt.stp.mac) || (o.ifaces.find((i) => i.rt && i.rt.mac) || { rt: {} }).rt.mac || '00:00:00:00:00:00' : '00:00:00:00:00:00';
          send(d, p.id, { proto: 'lacp', smac, dmac: LACP_MAC, lacp: { sys: sysMac, key: +pc.lag, port: idx(d, p.id), active: mode === 'active', sync: ((d.rt.lag || {})[p.id] || {}).state === 'bundled',
            psys: omac, pkey: peer ? +peer.lag : 0, pport: peer ? idx(o, l.port) : 0, pactive: !!peer && (peer.lagMode || 'active') === 'active' } }, 30, 'lacp');
        }
      }
      // UDLD：開了的埠每 15 秒送一個 Probe，裡面寫著「我聽到了誰」(Echo)
      if (udldOn(d, p.id)) {
        const o = state.devices[l.dev], op = o && o.ports.find((q) => q.id === l.port);
        const echo = o && o.sw && o.sw.mode === 'vlan' && udldOn(o, l.port) && !(state.rt.deaf && state.rt.deaf.has(d.id + ':' + p.id)) ? `${deviceIdOf(o).split('.')[0]} ${op ? op.label : l.port}` : '';
        send(d, p.id, { proto: 'udld', smac, dmac: CDP_MAC, udld: { id: deviceIdOf(d).split('.')[0], port: p.label, mode: udldMode(d, p.id), echo } }, 15, 'udld');
      }
      if (vtp && vtp.domain && (vtp.mode === 'server' || vtp.mode === 'client') && trunkAt(p.id)) {
        send(d, p.id, { proto: 'vtp', smac, dmac: CDP_MAC, vtp: { ver: +vtp.ver || 1, domain: String(vtp.domain), rev: +vtp.rev || 0 } }, 300, 'vtp');
      }
    }
    for (const i of d.ifaces) {
      if (!i.rt || (i.rt.ip == null && !(i.rt.v6 && i.rt.v6.ll != null)) || !i.rt.link || !i.rt.mac || !L3_BIND.has(i.bind.t)) continue;
      l3(d, i);
    }
  }
  // 擷取：照時間排好放進去；這一輪稍早記下來的（ping 之類）也跟著一起排，編號照時間重排
  if (queue.length) {
    queue.sort((a, b) => a.at - b.at);
    for (const q of queue) record(state, q.to, q.f, q.how, q.at, q.port);
    for (const id of new Set(queue.map((q) => q.to))) {
      for (const c of caps[id].sinks) {
        c.frames.sort((a, b) => a.t - b.t);
        const base = c.seq - c.frames.length;
        c.frames.forEach((f, k) => { f.no = base + k + 1; });
      }
    }
  }
  // 剛才一次補上的是開機以來三天的量：五分鐘平均速率從現在開始算
  if (first) for (const all of Object.values(dyn.ifc || {})) for (const c of Object.values(all)) { c.w = { t: now, ib: c.ib, ob: c.ob, ip: c.ip, op: c.op }; c.pw = null; }
}

// ───────────────────────── 命令列上的即時輸出 ─────────────────────────

/** 只會出現在命令列畫面上的一行（不進紀錄、不送 Syslog） */
export function consoleLine(state, devId, line) {
  const n = (state.dyn.conSeq = (state.dyn.conSeq || 0) + 1);
  const buf = ((state.dyn.con ||= {})[devId] ||= []);
  buf.push({ n, line });
  if (buf.length > 400) buf.shift();
}
export const consoleRows = (state, devId) => ((state.dyn.con || {})[devId]) || [];

// ───────────────────────── 篩選條件 ─────────────────────────

/**
 * tcpdump / FortiGate sniffer 的篩選語法 (BPF)：host、src host、dst host、net、port、src port、dst port、
 * icmp、tcp、udp、arp、esp，用 and / or / not 組合。回傳 { fn } 或 { error }
 */
export function bpf(text) {
  const s = String(text || '').trim().replace(/^['"]|['"]$/g, '').toLowerCase();
  if (!s || s === 'none') return { fn: () => true };
  const prim = (t) => {
    let not = false;
    if (t[0] === 'not' || t[0] === '!') { not = true; t = t.slice(1); }
    const wrap = (fn) => (not ? (f) => !fn(f) : fn);
    const [a, b, c] = t;
    const ipOk = (x) => parseIp(x) != null;
    const ips = (f) => (f.proto === 'arp' ? [f.arp.sip, f.arp.tip] : [f.src, f.dst]);
    if (t.length === 1 && ['icmp', 'tcp', 'udp', 'arp', 'esp', 'stp', 'gre', 'igmp', 'pim', 'vrrp', 'icmp6'].includes(a)) return wrap((f) => f.proto === a || (a === 'esp' && !!f.natt));
    // ip 只看 IPv4、ip6 只看 IPv6；host 後面可以是 IPv6 位址
    if (t.length === 1 && (a === 'ip' || a === 'ip6')) return wrap((f) => (a === 'ip6' ? !!f.v6 : f.src != null && f.proto !== 'arp'));
    const v6 = (x) => { const n = parseIp6(x || ''); return n == null ? null : fmtIp6(n); };
    if (a === 'host' && v6(b) && t.length === 2) return wrap((f) => !!f.v6 && (f.src6 === v6(b) || f.dst6 === v6(b)));
    if ((a === 'src' || a === 'dst') && (b === 'host' ? v6(c) : v6(b))) { const x = v6(b === 'host' ? c : b); return wrap((f) => !!f.v6 && (a === 'src' ? f.src6 : f.dst6) === x); }
    // ip proto 89、proto ospf：照 IP 標頭裡的協定號碼
    const pn = (a === 'ip' && b === 'proto' && t.length === 3 ? c : a === 'proto' && t.length === 2 ? b : null);
    if (pn != null) { const num = isFinite(+pn) ? +pn : IP_PROTO[pn]; if (num != null) return wrap((f) => f.src != null && IP_PROTO[f.proto] === num); }
    if (a === 'host' && ipOk(b) && t.length === 2) return wrap((f) => ips(f).includes(parseIp(b)));
    if ((a === 'src' || a === 'dst') && b === 'host' && ipOk(c)) return wrap((f) => (a === 'src' ? ips(f)[0] : ips(f)[1]) === parseIp(c));
    if ((a === 'src' || a === 'dst') && ipOk(b) && t.length === 2) return wrap((f) => (a === 'src' ? ips(f)[0] : ips(f)[1]) === parseIp(b));
    if (a === 'net' && parseCidr(b || '')) { const n = parseCidr(b); return wrap((f) => ips(f).some((x) => x != null && netOf(x, n.bits) === n.net)); }
    if (a === 'port' && /^\d+$/.test(b || '')) return wrap((f) => f.sport === +b || f.dport === +b);
    if ((a === 'src' || a === 'dst') && b === 'port' && /^\d+$/.test(c || '')) return wrap((f) => (a === 'src' ? f.sport : f.dport) === +c);
    return null;
  };
  const ors = s.split(/\s+or\s+/);
  const groups = [];
  for (const o of ors) {
    const ands = o.split(/\s+and\s+/).map((x) => prim(x.trim().split(/\s+/)));
    if (ands.some((x) => !x)) return { error: `看不懂篩選條件「${text}」。可以用：host <IP>、net <網段/遮罩>、port <埠>、src host / dst host、icmp、tcp、udp、arp，用 and / or / not 組合` };
    groups.push(ands);
  }
  return { fn: (f) => groups.some((g) => g.every((fn) => fn(f))) };
}

/** TCP 的旗標（擷取到的訊框）：SYN 與 SYN-ACK 有 SYN；除了第一個 SYN 以外都有 ACK；對 SYN 回的 RST 是 RST + ACK；帶資料的是 PSH + ACK */
const TCP_FLAG = {
  syn: (f) => (f.th ? !!(f.th.flags & 2) : !f.rst && !f.ack && !f.data && !f.bulk),
  fin: (f) => (f.th ? !!(f.th.flags & 1) : !!f.fin),
  ack: (f) => (f.th ? !!(f.th.flags & 16) : !!(f.rst || f.ack || f.reply || f.data || f.bulk)),
  reset: (f) => (f.th ? !!(f.th.flags & 4) : !!f.rst),
  push: (f) => (f.th ? !!(f.th.flags & 8) : !!f.data),
};

/** Wireshark 的顯示篩選：ip.addr == x、ip.src、ip.dst、tcp.port == n、udp.port（.dstport / .srcport）、tcp.flags.reset == 1、ip.ttl、icmp.type、協定名稱，用 && || ! 組合 */
export function displayFilter(text) {
  const s = String(text || '').trim().toLowerCase();
  if (!s) return { fn: () => true };
  const prim = (t) => {
    let not = false;
    t = t.trim();
    if (t.startsWith('!')) { not = true; t = t.slice(1).trim(); } else if (t.startsWith('not ')) { not = true; t = t.slice(4).trim(); }
    const wrap = (fn) => (not ? (f) => !fn(f) : fn);
    const m = t.match(/^([a-z0-9._]+)\s*==\s*([\w.:/]+)$/);
    if (m) {
      const [, k, v] = m, ip = parseIp(v), cidr = parseCidr(v);
      const ips = (f) => (f.proto === 'arp' ? [f.arp.sip, f.arp.tip] : [f.src, f.dst]);
      const inNet = (x) => x != null && (ip != null ? x === ip : cidr && netOf(x, cidr.bits) === cidr.net);
      if (k === 'ip.addr' && (ip != null || cidr)) return wrap((f) => ips(f).some(inNet));
      if (k === 'ip.src' && (ip != null || cidr)) return wrap((f) => inNet(ips(f)[0]));
      if (k === 'ip.dst' && (ip != null || cidr)) return wrap((f) => inNet(ips(f)[1]));
      // 切開的 IPv4 封包，拼完之前的那幾片沒有第四層：tcp / udp / icmp 的欄位都比不到
      if ((k === 'tcp.port' || k === 'udp.port') && /^\d+$/.test(v)) return wrap((f) => f.proto === k.slice(0, 3) && !frag4Mid(f) && (f.sport === +v || f.dport === +v));
      // ip.flags.mf == 1（後面還有）、ip.frag_offset == 1480：切開的封包
      if (k === 'ip.flags.mf' && /^[01]$/.test(v)) return wrap((f) => !isL2Frame(f) && !f.v6 && !!(f.frag4 && f.frag4.more) === (v === '1'));
      if (k === 'ip.frag_offset' && /^\d+$/.test(v)) return wrap((f) => !isL2Frame(f) && !f.v6 && (f.frag4 ? f.frag4.off : 0) === +v);
      // tcp.dstport / tcp.srcport / udp.dstport / udp.srcport；ip.ttl == 1、ipv6.hlim == 1（traceroute 的探測封包）
      if (/^(tcp|udp)\.(dst|src)port$/.test(k) && /^\d+$/.test(v)) return wrap((f) => f.proto === k.slice(0, 3) && !frag4Mid(f) && (k.includes('dst') ? f.dport : f.sport) === +v);
      // tcp.flags.syn / ack / reset / push / fin == 1（或 0）：只看 SYN、只看被拒絕的連線（RST）、只看連線的結束（FIN）…
      if (/^tcp\.flags\.(syn|ack|reset|push|fin)$/.test(k) && /^[01]$/.test(v)) { const bit = TCP_FLAG[k.slice(10)]; return wrap((f) => f.proto === 'tcp' && bit(f) === (v === '1')); }
      if (k === 'ip.ttl' && /^\d+$/.test(v)) return wrap((f) => !isL2Frame(f) && !f.v6 && f.ttl === +v);
      if (k === 'ipv6.hlim' && /^\d+$/.test(v)) return wrap((f) => !!f.v6 && f.hl === +v);
      const ip6 = k.startsWith('ipv6.') && parseIp6(v) != null ? fmtIp6(parseIp6(v)) : null;
      if (k === 'ipv6.addr' && ip6) return wrap((f) => !!f.v6 && (f.src6 === ip6 || f.dst6 === ip6));
      if (k === 'ipv6.src' && ip6) return wrap((f) => !!f.v6 && f.src6 === ip6);
      if (k === 'ipv6.dst' && ip6) return wrap((f) => !!f.v6 && f.dst6 === ip6);
      // icmp.type == 3（Destination unreachable）、11（Time-to-live exceeded）、8（Echo request）、0（Echo reply）
      if (k === 'icmp.type' && /^\d+$/.test(v)) return wrap((f) => f.proto === 'icmp' && !f.v6 && !frag4Mid(f) && (f.icmpErr === 'timex' ? 11 : f.icmpErr ? 3 : f.reply ? 0 : 8) === +v);
      // icmpv6.type == 1（Destination Unreachable）、135（Neighbor Solicitation）…
      if (k === 'icmpv6.type' && /^\d+$/.test(v)) return wrap((f) => f.proto === 'icmp6' && !!f.icmp6 && ICMP6_TYPE[f.icmp6.type] === +v);
      if (k === 'eth.addr') return wrap((f) => f.smac === v || f.dmac === v);
      if (k === 'vlan.id' && /^\d+$/.test(v)) return wrap((f) => f.tag === +v);
      return null;
    }
    const names = { arp: 'ARP', icmp: 'ICMP', tcp: null, udp: null, telnet: 'TELNET', ssh: 'SSHv2', dns: 'DNS', dhcp: 'DHCP', stp: 'STP', cdp: 'CDP', esp: 'ESP', tls: 'TLSv1.3', http: 'HTTP',
      lldp: 'LLDP', dtp: 'DTP', lacp: 'LACP', udld: 'UDLD', vtp: 'VTP', ospf: 'OSPF', eigrp: 'EIGRP', vrrp: 'VRRP', hsrp: 'HSRP', glbp: 'GLBP', pim: 'PIMv2', igmp: 'IGMPv2',
      ntp: 'NTP', snmp: 'SNMP', syslog: 'Syslog', gre: 'GRE', ftp: 'FTP', 'ftp-data': 'FTP-DATA', tftp: 'TFTP', radius: 'RADIUS', isakmp: 'ISAKMP' };
    if (t === 'rip') return wrap((f) => !!f.rip);
    if (t === 'tcp.analysis.retransmission') return wrap((f) => f.proto === 'tcp' && !!f.retx); // 重送的 SYN / SYN-ACK
    if (/^tcp\.flags\.(syn|ack|reset|push|fin)$/.test(t)) { const bit = TCP_FLAG[t.slice(10)]; return wrap((f) => f.proto === 'tcp' && bit(f)); } // 只寫欄位名稱：這個旗標有設
    if (t === 'ip') return wrap((f) => !isL2Frame(f) && !f.v6);
    if (t === 'ipv6') return wrap((f) => !!f.v6);
    if (t === 'ipv6.fraghdr') return wrap((f) => !!f.frag6); // 來源切開的 IPv6 封包（帶著 Fragment 標頭）
    if (t === 'ip.flags.mf') return wrap((f) => !f.v6 && !!(f.frag4 && f.frag4.more));
    if (t === 'ip.fragments') return wrap((f) => !f.v6 && !!f.frag4 && !frag4Mid(f) && !!frag4Set(f)); // 拼回來的那一片（細節裡有 IPv4 Fragments）
    if (t === 'icmpv6') return wrap((f) => f.proto === 'icmp6');
    if (Object.hasOwn(names, t)) return wrap((f) => (names[t] ? protoName(f) === names[t] : f.proto === t && !frag4Mid(f)));
    return null;
  };
  const groups = [];
  for (const o of s.split(/\s*\|\|\s*|\s+or\s+/)) {
    const ands = o.split(/\s*&&\s*|\s+and\s+/).map(prim);
    if (ands.some((x) => !x)) return { error: '篩選條件的寫法：ip.addr == 10.0.0.1、tcp.port == 22、udp.dstport == 33434、tcp.flags.reset == 1、ip.ttl == 1、icmp.type == 11、arp、icmp、telnet、ssh、dhcp、stp、cdp、ospf、eigrp、rip、hsrp、vrrp，用 && 或 || 組合，前面加 ! 是排除' };
    groups.push(ands);
  }
  return { fn: (f) => groups.some((g) => g.every((fn) => fn(f))) };
}

// ───────────────────────── FortiGate：sniffer ─────────────────────────

/** 防火牆上某個埠對應的介面名稱（hard-switch 的成員都算 internal） */
export function fgIfName(d, pid) {
  const i = d.ifaces.find((x) => x.bind.t === 'port' && x.bind.port === pid);
  return i ? i.id : (d.ifaces.find((x) => x.bind.t === 'bridge') || {}).id || String(pid);
}
export function startSniff(state, devId, intf, filter, level, count) {
  (state.dyn.sniff ||= {})[devId] = { intf, filter, level, left: count > 0 ? count : Infinity, got: 0, t0: state.clock };
}
/** 結束 sniffer（抓到指定的數量，或使用者按了 Ctrl-C），印出最後的統計 */
export function stopSniff(state, devId, done) {
  const s = (state.dyn.sniff || {})[devId];
  if (!s) return null;
  delete state.dyn.sniff[devId];
  consoleLine(state, devId, '');
  consoleLine(state, devId, `${s.got} packets received by filter`);
  consoleLine(state, devId, '0 packets dropped by kernel');
  if (!done) consoleLine(state, devId, '（sniffer 已經停止：一開始輸入別的指令，就等於按了 Ctrl-C）');
  return s;
}
export const sniffing = (state, devId) => ((state.dyn.sniff || {})[devId]) || null;

function sniff(state, devId, pid, dir, f) {
  const s = (state.dyn.sniff || {})[devId];
  const d = state.devices[devId];
  if (!s || !d || d.kind !== 'firewall' || pid == null || s.left <= 0) return;
  const name = fgIfName(d, pid);
  if (s.intf !== 'any' && s.intf !== name) return;
  const m = bpf(s.filter);
  if (m.fn && !m.fn(f)) return;
  s.got++; s.left--;
  const t = (state.clock - s.t0 + s.got * 0.000271).toFixed(6);
  const ep = (ip, port) => (f.proto === 'tcp' || f.proto === 'udp' ? `${fmtIp(ip)}.${port}` : fmtIp(ip));
  let body;
  if (f.proto === 'arp') body = f.arp.op === 1 ? `arp who-has ${fmtIp(f.arp.tip)} tell ${fmtIp(f.arp.sip)}` : `arp reply ${fmtIp(f.arp.sip)} is-at ${f.arp.sha}`;
  else if (f.v6) {
    const m = f.icmp6, e6 = (ip, port) => (f.proto === 'tcp' || f.proto === 'udp' ? `${ip}.${port}` : ip);
    const what = m ? (m.type === 'ns' ? `icmp6: neighbor sol: who has ${m.target}` : m.type === 'na' ? `icmp6: neighbor adv: tgt is ${m.target}` : m.type === 'ra' ? 'icmp6: router advertisement' : m.type === 'unreach' ? `icmp6: ${(m.orig || {}).dst6} unreachable ${{ 0: 'route', 1: 'prohibited', 3: 'address', 4: 'port' }[m.code] || 'code ' + m.code}` : m.type === 'timex' ? `icmp6: time exceed in-transit for ${(m.orig || {}).dst6}` : m.type === 'toobig' ? `icmp6: too big ${m.mtu}` : `icmp6: echo ${m.type === 'reply' ? 'reply' : 'request'} seq ${m.seq || 1}`)
      : f.proto === 'tcp' ? (f.fin ? 'fin 1 ack 1' : f.ack ? 'ack 1' : f.reply ? 'syn 1 ack 1' : 'syn 1') : `${f.proto} ${Math.max(0, (f.len || 48) - 48)}`;
    body = `${e6(f.src6, f.sport)} -> ${e6(f.dst6, f.dport)}: ${f.frag6 && f.frag6.more ? `frag (0x${f.frag6.id.toString(16).padStart(8, '0')}:${f.len - 48}@${f.frag6.off}+)` : what}`;
  } else {
    const q = f.inner || {};
    const what = f.proto === 'icmp' && f.icmpErr === 'timex' ? 'icmp: time exceeded in-transit'
      : f.proto === 'icmp' && f.icmpErr === 'unreach' && f.code === 3 ? `icmp: ${q.dst != null ? fmtIp(q.dst) : ''} udp port ${q.dport} unreachable`
      : f.proto === 'icmp' && f.icmpErr === 'unreach' ? `icmp: ${f.code === 0 ? 'net' : 'host'} ${q.dst != null ? fmtIp(q.dst) : ''} unreachable${f.code === 13 ? ' - admin prohibited filter' : ''}`
      : f.proto === 'icmp' && f.icmpErr ? `icmp: ${q.dst != null ? fmtIp(q.dst) : ''} unreachable - need to frag (mtu ${f.mtu})`
      : f.proto === 'icmp' ? `icmp: echo ${f.reply ? 'reply' : 'request'}` : f.proto === 'tcp' ? (f.rst ? 'rst 1 ack 1' : f.fin ? 'fin 1 ack 1' : f.data ? 'psh 1 ack 1' : f.ack ? 'ack 1' : f.reply ? 'syn 1 ack 1' : 'syn 1') : f.proto === 'udp' ? `udp ${f.frag4 ? f.frag4.total - 28 : frameLen(f) - 42}` : f.proto;
    // 切開的封包（sniffer 不重組）：第一片照常印上層，後面接著 (frag 識別碼:長度@位移+)；後面幾片沒有埠號，只有位址與 frag
    const fr = f.frag4 ? `(frag ${f.frag4.id}:${f.frag4.n}@${f.frag4.off}${f.frag4.more ? '+' : ''})` : '';
    body = f.frag4 && f.frag4.off ? `${fmtIp(f.src)} -> ${fmtIp(f.dst)}: ${fr}` : `${ep(f.src, f.sport)} -> ${ep(f.dst, f.dport)}: ${what}${fr ? ' ' + fr : ''}`;
  }
  consoleLine(state, devId, s.level >= 4 ? `${t} ${name} ${dir} ${body}` : `${t} ${body}`);
  if (s.left <= 0) stopSniff(state, devId, true);
}

// ───────────────────────── FortiGate：debug flow ─────────────────────────

export const dflowOf = (state, devId) => ((state.dyn.dflow ||= {})[devId] ||= { on: false, left: 0, filter: {}, trace: 0, fn: false });

/** 這個封包要不要追蹤：debug 有開、還有剩下的追蹤次數、符合篩選條件 */
export function flowTraceStart(state, d, pkt) {
  if (!d || d.kind !== 'firewall') return null;
  const x = (state.dyn.dflow || {})[d.id];
  if (!x || !x.on || x.left <= 0) return null;
  const fl = x.filter;
  if (fl.addr != null && pkt.src !== fl.addr && pkt.dst !== fl.addr) return null;
  if (fl.proto != null && PROTO_NO[pkt.proto] !== fl.proto) return null;
  if (fl.port != null && pkt.sport !== fl.port && pkt.dport !== fl.port) return null;
  x.left--;
  const id = ++x.trace;
  return (fn, msg) => consoleLine(state, d.id, `id=20085 trace_id=${id} func=${fn} line=${4000 + (fn.length * 97) % 3000} msg="${msg}"`);
}

// ───────────────────────── IOS：debug ─────────────────────────

export const debugOf = (state, devId) => ((state.dyn.dbg || {})[devId]) || null;
export function setDebug(state, devId, what, on) {
  const all = (state.dyn.dbg ||= {});
  if (what === 'all') { if (!on) delete all[devId]; return; }
  const x = (all[devId] ||= {});
  if (on) x[what] = true; else delete x[what];
  if (!Object.keys(x).length) delete all[devId];
}
