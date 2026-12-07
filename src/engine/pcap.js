// 把擷取到的訊框匯出成 .pcap（libpcap 格式，Ethernet），可以直接用真的 Wireshark 打開。
// 每個訊框依照它的欄位組出真正的位元組：Ethernet（含 802.1Q）、ARP、IPv4、ICMP、TCP、UDP、DNS、DHCP、STP、CDP、LLDP、DTP、LACP、UDLD、VTP，
// 還有路由協定與 FHRP 的 Hello（OSPF、EIGRP、RIP、HSRP、VRRP、GLBP、PIM、IGMP）；
// IP、ICMP、TCP、UDP 的檢查碼都算好。內容是模擬出來的：Telnet / FTP / HTTP 放明文，SSH、TLS、ESP 放亂數（本來就看不懂）。

import { parseIp6 } from './ip6.js';

const macBytes = (m) => String(m || '00:00:00:00:00:00').split(/[:.-]/).join('').padEnd(12, '0').match(/../g).map((x) => parseInt(x, 16) || 0);
const u16 = (n) => [(n >>> 8) & 255, n & 255];
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
/**
 * TCP 的序號與確認號：用戶端的起始序號是 1000、伺服器是 S。擷取畫面上的 Seq / Ack 是相對值（1 = 起始序號 + 1），
 * 封包上的 seq / ackno 也是相對值（沒有就是 1：交握剛完成）。對 SYN 回的 RST：序號 0、確認號是對方的序號 + 1
 */
const tcpNums = (f, S) => {
  const mine = f.reply ? S : 1000, peer = f.reply ? 1000 : S;
  if (f.rst && f.seq == null) return [0, 1001];
  if (!f.ack && !f.rst && !f.data && !f.bulk) return [mine, f.reply ? peer + 1 : 0]; // SYN、SYN-ACK
  return [mine + (f.seq ?? 1), peer + (f.ackno ?? 1)];
};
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

/** UDP 的內容（依埠號） */
function udpPayload(f, want) {
  const p = (n) => f.sport === n || f.dport === n;
  if (f.hsrp) return hsrpBytes(f.hsrp, f.src);
  if (f.glbp) return glbpBytes(f.glbp, f.smac);
  if (f.rip) return ripBytes(f.rip);
  if (p(53) && !f.natt) {
    const q = dnsName(f.qname || 'unknown.example');
    const id = ((f.sport ^ f.dport) * 97) & 0xffff;
    return [...u16(id), ...(f.reply ? [0x81, 0x80] : [0x01, 0x00]), ...u16(1), 0, 0, 0, 0, 0, 0, ...q, 0, 1, 0, 1];
  }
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
  if (p(69) && f.data && f.data.kind === 'tftp') return [0, f.data.op === 'RRQ' ? 1 : 2, ...ascii(f.data.file || 'file'), 0, ...ascii(f.data.mode || 'octet'), 0];
  if (p(514)) return ascii(`<189>${f.data && f.data.text ? f.data.text : '%SYS-5-CONFIG_I: Configured from console'}`);
  return new Array(Math.max(0, want)).fill(0);
}

/** DHCP（BOOTP 加上 magic cookie 與 option 53） */
function dhcpPayload(f) {
  const t = { discover: 1, offer: 2, request: 3, ack: 5 }[f.dhcp.type] || 1, reply = t === 2 || t === 5;
  const b = [reply ? 2 : 1, 1, 6, 0, ...u32(parseInt(f.dhcp.xid, 16) || 0), 0, 0, 0x80, 0, 0, 0, 0, 0, ...ip4(reply ? f.dhcp.ip : 0), ...ip4(reply ? f.src : 0), 0, 0, 0, 0];
  b.push(...pad(macBytes(reply ? f.dmac : f.smac), 16), ...new Array(192).fill(0), 0x63, 0x82, 0x53, 0x63, 53, 1, t);
  if (reply) b.push(54, 4, ...ip4(f.src), 51, 4, ...u32(86400), 1, 4, 255, 255, 255, 0);
  b.push(255);
  return pad(b, 300);
}

function tcpPayload(f, want) {
  const p = (n) => f.sport === n || f.dport === n, d = f.data;
  if (!d) return new Array(Math.max(0, want)).fill(0);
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
        1, 1, ...macBytes(m.lla), 5, 1, 0, 0, ...u32(m.mtu || 1500), 3, 4, +bits || 64, 0x80 | (m.a ? 0x40 : 0), ...u32(2592000), ...u32(604800), 0, 0, 0, 0, ...ip6Bytes(p)];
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
    // SYN / SYN-ACK 帶選項：MSS（IPv6 的標頭比 IPv4 多 20，1500 的 MTU 是 1440）、SACK permitted、Window scale；之後的 ACK 與資料區段只有 20 個位元組的標頭
    // 對 SYN 回的 RST：序號 0、確認號是對方的序號 + 1、視窗 0
    const [sq, ak] = tcpNums(f, 2001);
    if (f.rst) l4 = [...u16(f.sport || 0), ...u16(f.dport || 0), ...u32(sq), ...u32(ak), 0x50, 0x14, 0, 0, 0, 0, 0, 0];
    else if (f.ack) l4 = [...u16(f.sport || 0), ...u16(f.dport || 0), ...u32(sq), ...u32(ak), 0x50, f.fin ? 0x11 : 0x10, ...u16(64800), 0, 0, 0, 0, ...Array.from({ length: Math.max(0, want - 20) }, (_, k) => 0x61 + (k % 23))];
    else l4 = [...u16(f.sport || 0), ...u16(f.dport || 0), ...u32(f.reply ? 2001 : 1000), ...u32(f.reply ? 1001 : 0), 0x80, f.reply ? 0x12 : 0x02, ...u16(64800), 0, 0, 0, 0, 2, 4, ...u16(f.mss || 1440), 4, 2, 1, 3, 3, 7, 1, 1];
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

/** ICMP 錯誤訊息裡夾帶的原始封包：IP 標頭（20 個位元組）加上第四層的前 8 個位元組 */
function quotedPacket(q) {
  const proto = { icmp: 1, tcp: 6, udp: 17 }[q.proto] ?? 17, total = q.len || (q.proto === 'icmp' ? 60 : q.proto === 'tcp' ? 60 : 56);
  const ip = [0x45, 0, ...u16(total), 0, 0, 0x40, 0, q.ttl ?? 64, proto, 0, 0, ...ip4(q.src), ...ip4(q.dst)];
  const c = csum(ip); ip[10] = c >>> 8; ip[11] = c & 255;
  let l4;
  if (q.proto === 'icmp') {
    // 原本的 Echo request：檢查碼要照它整個內容算（和上面產生 Echo 的方式一樣：32 個位元組的 abcdefg…）
    const echo = [8, 0, 0, 0, ...u16(q.sport || 0), 0, 1, ...Array.from({ length: 32 }, (_, k) => 0x61 + (k % 23))];
    const e = csum(echo);
    l4 = [8, 0, e >>> 8, e & 255, ...u16(q.sport || 0), 0, 1];
  } else if (q.proto === 'tcp') l4 = [...u16(q.sport || 0), ...u16(q.dport || 0), ...u32(1000)];
  else l4 = [...u16(q.sport || 0), ...u16(q.dport || 0), ...u16(total - 20), 0, 0];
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
  // IPv4
  const proto = { icmp: 1, igmp: 2, tcp: 6, udp: 17, dhcp: 17, esp: 50, gre: 47, eigrp: 88, ospf: 89, pim: 103, vrrp: 112 }[f.proto] ?? 17;
  const ipLen = Math.max(28, (f.len || 74) - 14 - tag.length); // 擷取到的訊框：len 是整個 Ethernet 訊框的長度
  let l4;
  if (f.proto === 'icmp') {
    const un = f.icmpErr === 'unreach', tx = f.icmpErr === 'timex';
    // Time Exceeded 是 type 11 code 0；Destination Unreachable 是 type 3（需要分段是 code 4，後面帶著下一段的 MTU）
    const type = tx ? 11 : f.icmpErr ? 3 : f.reply ? 0 : 8, code = tx ? 0 : un ? f.code || 0 : f.icmpErr ? 4 : 0;
    const rest = un || tx ? [0, 0, 0, 0] : f.icmpErr ? [0, 0, ...u16(f.mtu || 1400)] : [...u16(f.reply ? f.dport : f.sport), 0, 1];
    // 錯誤訊息的內容：原本那個封包的 IP 標頭，加上它後面的 8 個位元組（來源靠這些知道是哪一個連線）
    const quoted = f.icmpErr && f.inner && f.inner.src != null ? quotedPacket(f.inner) : null;
    const body = [type, code, 0, 0, ...rest, ...(quoted || Array.from({ length: Math.max(0, ipLen - 28) }, (_, k) => 0x61 + (k % 23)))]; // Windows 的 ping：abcdefghijklmnopqrstuvw…
    const c = csum(body); body[2] = c >>> 8; body[3] = c & 255;
    l4 = body;
  } else if (f.proto === 'tcp') {
    const fl = f.rst ? 0x14 : f.fin ? 0x11 : f.data ? 0x18 : f.ack ? 0x10 : f.reply ? 0x12 : 0x02, [sq, ak] = tcpNums(f, 2000);
    const pay = f.data ? tcpPayload(f, ipLen - 40) : f.bulk ? new Array(Math.max(0, ipLen - 40)).fill(0) : [];
    // 對 SYN 回的 RST：序號 0、確認號是對方的序號 + 1、視窗 0
    l4 = [...u16(f.sport || 0), ...u16(f.dport || 0), ...u32(sq), ...u32(ak), 0x50, fl, ...u16(f.rst ? 0 : 64240), 0, 0, 0, 0, ...pay];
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
  const ip = [0x45 + opts.length / 4, ((f.dscp || 0) << 2) & 255, ...u16(total), ...u16(((f.sport || 0) * 131 + (f.dport || 0)) & 0xffff), f.df ? 0x40 : 0, 0, f.ttl || 64, proto, 0, 0, ...ip4(f.src), ...ip4(f.dst), ...opts];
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

/** 整份擷取 → .pcap 的位元組。t0 是擷取開始時的 Unix 時間（秒） */
export function pcapBytes(frames, t0 = 0) {
  const out = [0xd4, 0xc3, 0xb2, 0xa1, 2, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0, 0, 1, 0, 0, 0]; // little-endian：magic、2.4、snaplen 65535、Ethernet
  const le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
  // DNS 的回應沒有記查的名稱：用同一組位址與埠號的查詢補上
  const q = new Map();
  for (const f of frames) if (f.qname) q.set(`${f.src}:${f.sport}>${f.dst}:${f.dport}`, f.qname);
  frames = frames.map((f) => (!f.qname && f.reply && q.has(`${f.dst}:${f.dport}>${f.src}:${f.sport}`) ? { ...f, qname: q.get(`${f.dst}:${f.dport}>${f.src}:${f.sport}`) } : f));
  for (const f of frames) {
    let b;
    try { b = frameBytes(f); } catch { continue; }
    const t = t0 + (f.t || 0), sec = Math.floor(t), usec = Math.floor((t - sec) * 1e6);
    out.push(...le32(sec >>> 0), ...le32(usec), ...le32(b.length), ...le32(b.length), ...b);
  }
  return new Uint8Array(out);
}
