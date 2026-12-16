// nmap 的 --packet-trace：libnetutil 的 ippackethdrinfo（netutil.cc）照封包真的位元組印出來。
// 位元組是 engine/pcap.js 的 frameBytes 組出來的那一份：和 tcpdump、Wireshark、匯出的 pcap 看到的是同一個封包（識別碼、序號、檢查碼都一樣）。
// LOW_DETAIL 是預設的；-d2 是 MEDIUM_DETAIL，-d3 以上是 HIGH_DETAIL（nmap_format_ippacket）。
import { frameBytes } from './pcap.js';

export const LOW = 1, MEDIUM = 2, HIGH = 3;

/** 訊框 → IP 封包的位元組（去掉 Ethernet 標頭與補到 60 位元組的填充） */
export function ipBytes(f) {
  const b = frameBytes(f), off = 14 + (f.tag != null ? 4 : 0);
  const len = (b[off + 2] << 8) | b[off + 3];
  return b.slice(off, off + len);
}

const u16 = (p, i) => ((p[i] << 8) | p[i + 1]) >>> 0;
const u32 = (p, i) => (((p[i] << 24) | (p[i + 1] << 16) | (p[i + 2] << 8) | p[i + 3]) >>> 0);
const ip4 = (p, i) => `${p[i]}.${p[i + 1]}.${p[i + 2]}.${p[i + 3]}`;
const hex4 = (n) => n.toString(16).padStart(4, '0');

/** tcppacketoptinfo：<mss 1460,sackOK,timestamp 1 0,nop,wscale 7>；解析不完就整個不印 */
function tcpOpts(p, start, len) {
  let s = '', ch = '<', q = start;
  while (len > 0) {
    s += ch;
    const op = p[q++];
    if (op === 0) { s += 'eol'; len--; }
    else if (op === 1) { s += 'nop'; len--; }
    else if (op === 2) { if (len < 4) break; s += `mss ${u16(p, q + 1)}`; q += 3; len -= 4; }
    else if (op === 3) { if (len < 3) break; s += `wscale ${p[q + 1]}`; q += 2; len -= 3; }
    else if (op === 4) { if (len < 2) break; s += 'sackOK'; q += 1; len -= 2; }
    else if (op === 5) {
      const n = p[q];
      if (len < n || n < 2) break;
      if (n - 2 === 0 || (n - 2) % 8 !== 0) s += 'malformed sack';
      else { s += `sack ${(n - 2) / 8} `; for (let i = 0; i < n - 2; i += 8) s += `{${u32le(p, q + 1 + i)}:${u32le(p, q + 5 + i)}}`; }
      q += n - 1; len -= n;
    } else if (op === 8) { if (len < 10) break; s += `timestamp ${u32(p, q + 1)} ${u32(p, q + 5)}`; q += 9; len -= 10; }
    ch = ',';
  }
  return len > 0 ? '' : s + '>';
}
// SACK 的邊界是直接 memcpy 到 u32 再 %u 印（沒有 ntohl）：x86 上是反過來的
const u32le = (p, i) => (((p[i + 3] << 24) | (p[i + 2] << 16) | (p[i + 1] << 8) | p[i]) >>> 0);

const UNREACH = {
  0: (d) => `Network ${d} unreachable`, 1: (d) => `Host ${d} unreachable`, 4: () => 'Fragmentation required', 5: () => 'Source route failed',
  6: (d) => `Destination network ${d} unknown`, 7: (d) => `Destination host ${d} unknown`, 8: () => 'Source host isolated',
  9: (d) => `Destination network ${d} administratively prohibited`, 10: (d) => `Destination host ${d} administratively prohibited`,
  11: (d) => `Network ${d} unreachable for TOS`, 12: (d) => `Host ${d} unreachable for TOS`, 13: () => 'Communication administratively prohibited by filtering',
  14: () => 'Host precedence violation', 15: () => 'Precedence cutoff in effect',
};

/** ippackethdrinfo（IPv4）：一個 IP 封包的一行說明 */
export function hdrInfo(p, detail = LOW) {
  if (!p || p.length < 20 || p[0] >> 4 !== 4) return "BOGUS!  Can't parse supposed IP packet";
  const ihl = p[0] & 15, tos = p[1], iplen = u16(p, 2), id = u16(p, 4), off = u16(p, 6), ttl = p[8], proto = p[9], sum = u16(p, 10);
  const src = ip4(p, 12), dst = ip4(p, 16);
  const fragOff = 8 * (off & 8191), mf = off & 0x2000, df = off & 0x4000, rf = off & 0x8000;
  const fragnfo = fragOff || mf ? ` frag offset=${fragOff}${mf ? '+' : ''}` : '';
  const data = p.slice(ihl * 4, Math.min(p.length, iplen)), dl = data.length;
  let ipinfo;
  if (detail === LOW) ipinfo = `ttl=${ttl} id=${id} iplen=${iplen}${fragnfo} `;
  else if (detail === MEDIUM) ipinfo = `ttl=${ttl} id=${id} proto=${proto} csum=0x${hex4(sum)} iplen=${iplen}${fragnfo} `;
  else ipinfo = `ver=4 ihl=${ihl} tos=0x${tos.toString(16).padStart(2, '0')} iplen=${iplen} id=${id}${rf || df || mf ? ' flg=' : ''}${rf ? 'x' : ''}${df ? 'D' : ''}${mf ? 'M' : ''} foff=${fragOff}${mf ? '+' : ''} ttl=${ttl} proto=${proto} csum=0x${hex4(sum)}`;

  if (proto === 6) {
    if (fragOff > 8 || dl < 8) return `TCP ${src}:?? > ${dst}:?? ?? ${ipinfo} (incomplete)`;
    const sp = u16(data, 0), dp = u16(data, 2), seq = u32(data, 4);
    if (dl < 20) return `TCP ${src}:${sp} > ${dst}:${dp} ?? ${ipinfo} seq=${seq} (incomplete)`;
    const ack = u32(data, 8), thoff = data[12] >> 4, x2 = data[12] & 15, fl = data[13], win = u16(data, 14), csum = u16(data, 16), urp = u16(data, 18);
    let tf = '';
    if (fl & 0x02) tf += 'S';
    if (fl & 0x01) tf += 'F';
    if (fl & 0x04) tf += 'R';
    if (fl & 0x08) tf += 'P';
    if (fl & 0x10) tf += 'A';
    if (fl & 0x20) tf += 'U';
    if (fl & 0x40) tf += 'E';
    if (fl & 0x80) tf += 'C';
    const opt = thoff * 4 > 20 ? (dl < thoff * 4 ? 'option incomplete' : tcpOpts(data, 20, thoff * 4 - 20)) : '';
    const sp2 = opt ? ' ' : '';
    if (detail === LOW) return `TCP ${src}:${sp} > ${dst}:${dp} ${tf} ${ipinfo} seq=${seq} win=${win} ${opt}`;
    if (detail === MEDIUM) return `TCP [${src}:${sp} > ${dst}:${dp} ${tf} seq=${seq} win=${win} csum=0x${hex4(csum).toUpperCase()}${sp2}${opt}] IP [${ipinfo}]`;
    return `TCP [${src}:${sp} > ${dst}:${dp} ${tf} seq=${seq} ack=${ack} off=${thoff} res=${x2} win=${win} csum=0x${hex4(csum).toUpperCase()} urp=${urp}${sp2}${opt}] IP [${ipinfo}]`;
  }
  if (proto === 17) {
    if (fragOff) return `UDP ${src}:?? > ${dst}:?? fragment ${ipinfo} (incomplete)`;
    const sp = u16(data, 0), dp = u16(data, 2), ulen = u16(data, 4), csum = u16(data, 6);
    if (detail === LOW) return `UDP ${src}:${sp} > ${dst}:${dp} ${ipinfo}`;
    if (detail === MEDIUM) return `UDP [${src}:${sp} > ${dst}:${dp} csum=0x${hex4(csum).toUpperCase()}] IP [${ipinfo}]`;
    return `UDP [${src}:${sp} > ${dst}:${dp} len=${ulen} csum=0x${hex4(csum).toUpperCase()}] IP [${ipinfo}]`;
  }
  if (proto === 1) {
    if (fragOff) return `ICMP ${src} > ${dst} fragment ${ipinfo} (incomplete)`;
    let need = 8, type = '', fields = '';
    if (dl < 8) return `ICMP ${src} > ${dst} [??] ${ipinfo}`;
    const t = data[0], c = data[1], pid = u16(data, 4), pseq = u16(data, 6);
    let bad = false;
    switch (t) {
      case 0: type = 'Echo reply'; fields = `id=${pid} seq=${pseq}`; break;
      case 3: {
        const hl = dl > 8 ? (data[8] & 15) * 4 : 0;
        need += Math.max(hl, 20);
        if (need > dl) { type = 'Destination unreachable' + (detail !== LOW ? (dl === 8 ? ' (original datagram missing)' : ' (part of original datagram missing)') : ''); bad = true; break; }
        if (data[8] >> 4 !== 4 || hl < 20 || hl > 60) { type = 'Destination unreachable (bogus original datagram)'; bad = true; break; }
        const inner = 8 + hl, ip2p = data[8 + 9], ip2dst = ip4(data, 8 + 16), l4 = need + 8 < dl;
        if (c === 2) type = `Protocol ${ip2p} unreachable`;
        else if (c === 3) type = l4 ? (ip2p === 17 || ip2p === 6 || ip2p === 132 ? `Port ${u16(data, inner + 2)} unreachable` : `Port unreachable (unknown protocol ${ip2p})`) : 'Port unreachable';
        else if (c === 4) { type = 'Fragmentation required'; fields = `Next-Hop-MTU=${u16(data, 6)}`; }
        else type = UNREACH[c] ? UNREACH[c](ip2dst) : 'Destination unreachable (unknown code)';
        break;
      }
      case 4: type = 'Source quench'; break;
      case 5: type = c === 0 ? 'Network redirect' : c === 1 ? 'Host redirect' : 'Redirect (unknown code)'; fields = `addr=${ip4(data, 4)}`; break;
      case 8: type = 'Echo request'; fields = `id=${pid} seq=${pseq}`; break;
      case 9: type = c === 16 ? 'Router advertisement (Mobile Agent Only)' : 'Router advertisement'; fields = `addrs=${data[4]} addrlen=${data[5]} lifetime=${u16(data, 6)}`; break;
      case 10: type = 'Router solicitation'; break;
      case 11: type = c === 0 ? 'TTL=0 during transit' : c === 1 ? 'TTL=0 during reassembly' : 'TTL exceeded (unknown code)'; break;
      case 12: type = c === 0 ? 'Parameter problem (pointer indicates error)' : c === 1 ? 'Parameter problem (option missing)' : c === 2 ? 'Parameter problem (bad length)' : 'Parameter problem (unknown code)'; fields = `pointer=${data[4]}`; break;
      case 13: case 14:
        type = `Timestamp ${t === 13 ? 'request' : 'reply'}`;
        fields = `id=${pid} seq=${pseq} orig=${dl >= 12 ? u32(data, 8) : 0} recv=${dl >= 16 ? u32(data, 12) : 0} trans=${dl >= 20 ? u32(data, 16) : 0}`;
        break;
      case 15: type = 'Information request'; fields = `id=${pid} seq=${pseq}`; break;
      case 16: type = 'Information reply'; fields = `id=${pid} seq=${pseq}`; break;
      case 17: case 18: type = `Address mask ${t === 17 ? 'request' : 'reply'}`; fields = `id=${pid} seq=${pseq} mask=${dl >= 12 ? ip4(data, 8) : '0.0.0.0'}`; break;
      case 30: type = 'Traceroute'; break;
      case 37: type = 'Domain name request'; break;
      case 38: type = 'Domain name reply'; break;
      case 40: type = 'Security failures'; break;
      default: type = 'Unknown type';
    }
    if (bad || need > dl) return `ICMP ${src} > ${dst} ${type} (type=${t}/code=${c}) ${ipinfo}`;
    return `ICMP [${src} > ${dst} ${type} (type=${t}/code=${c}) ${fields}] IP [${ipinfo}]`;
  }
  return `Unknown protocol (${proto}) ${src} > ${dst}: ${ipinfo}`;
}

/** PacketTrace::traceArp：ARP 要求與回覆（MAC 是大寫） */
export const arpInfo = (req, who, tell, mac) => (req ? `who-has ${who} tell ${tell}` : `reply ${who} is-at ${String(mac).toUpperCase()}`);
