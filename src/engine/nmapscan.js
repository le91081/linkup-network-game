// nmap 的探測（ui/term-nmap.js 用）：每一個探測都是真的封包 —— 走 transact / forward，擷取、ACL 與防火牆的計數、連線表、
// 對方的 iptables / nft / ufw 都照算；被擋下的是真的沒有回應（filtered），被拒絕的是真的回 RST 或 ICMP 錯誤。
//   SYN 掃描（-sS）：nmap 用 raw socket 送 SYN（視窗 1024、只有 MSS、TTL 37–59 隨機），收到 SYN-ACK 是自己的核心回 RST（連線沒有建立）
//   connect 掃描（-sT）：一般的 connect()，連上了就用 SO_LINGER 0 關掉（RST, ACK）
//   ACK 探測（-PA、-sA）：沒有連線的 ACK，對方不管埠開不開都回 RST
//   UDP（-sU）：送 nmap-service-probes 裡那個埠的協定內容（沒有就是空的 UDP）；對方的程式真的看內容決定回不回、回什麼（engine/udpsrv.js）
//   ICMP Echo（-PE）、Timestamp（-PP）；同一個網段用 ARP（-PR，不過 iptables）
import { forward, transact, lookupRoute } from './sim.js';
import { UNREACH_CODE } from './sim/forward.js';
import { rttSamples, arpRttMs } from './latency.js';
import { hostSockets } from './hostsock.js';
import { udpServe } from './udpsrv.js';
import { NSP } from './nmapprobes.js';
import { osOf } from './sim/core.js';
import { exactDone } from './wire.js';
import { osEcho, osTcp, osUnreach, stackOf } from './osstack.js';

/** nmap 的探測在封包上的記號（擷取裡畫成 nmap 送的樣子） */
const NM = { tool: 'nmap' };

/** 這個位址是不是自己（lo 或自己網卡上的位址） */
export const isOwn = (dev, ip) => (ip >>> 24) === 127 || dev.ifaces.some((i) => i.rt && i.rt.ip === ip);

/** 目的地在不在直接連著的乙太網路上（nmap 以 root 執行時對這種目標用 ARP ping，也印得出對方的 MAC） */
export function onLink(dev, ip) {
  if (isOwn(dev, ip)) return false;
  const r = lookupRoute(dev, ip);
  return !!(r && !r.null0 && r.iface && r.via == null && r.iface.rt && r.iface.rt.mac && r.iface.rt.ip != null);
}

/** 從哪個位址送出去（Starting 之後、-e / -S 沒有指定的時候） */
export function srcFor(dev, ip) {
  if ((ip >>> 24) === 127) return ip;
  if (isOwn(dev, ip)) return ip;
  const r = lookupRoute(dev, ip);
  return r && r.iface && r.iface.rt ? r.iface.rt.ip : null;
}

/** 自己在聽的埠（掃自己的時候）：綁在 0.0.0.0、[::]（沒有 v6only）或就是這個位址上的 socket */
export function selfPorts(state, dev, ip, user) {
  const { socks } = hostSockets(state, dev, { user });
  const tcp = new Set(), udp = new Set();
  for (const s of socks) {
    const l = s.local;
    if (!l || !l.a) continue;
    const mine = l.a.v === 4 ? l.a.n === 0 || l.a.n >>> 0 === ip >>> 0 : l.a.n === 0n && s.v6only === false;
    if (!mine) continue;
    if (s.db === 'tcp' && s.st === 'LISTEN') tcp.add(l.port);
    if (s.db === 'udp' && s.st === 'UNCONN') udp.add(l.port);
  }
  return { tcp, udp };
}

/**
 * payload.cc 的 init_payloads：nmap-service-probes 裡每一個 UDP 探測（no-payload 的 Sqlping 除外）照檔案的順序放進它的每一個 ports。
 * -sU 對一個埠把這些內容全部送出去（同一個來源埠）；沒有的埠送空的 UDP
 */
let PAYLOADS = null;
export function udpPayloads(port) {
  if (!PAYLOADS) {
    PAYLOADS = new Map();
    for (const p of NSP.probes) {
      if (p.proto !== 'UDP' || p.noPayload) continue;
      for (const [lo, hi] of p.ports) for (let x = lo; x <= hi; x++) { if (!PAYLOADS.has(x)) PAYLOADS.set(x, []); PAYLOADS.get(x).push(p); }
    }
  }
  return PAYLOADS.get(port) || [];
}

/**
 * 對方核心的 ICMP 錯誤訊息速率限制（nmap -sU 慢的原因）：Linux 的 net.ipv4.icmp_ratelimit 是 1000 毫秒，每個目的地一個權杖桶、最多累積 6 個
 * （inet_peer_xrlim_allow；第一次是滿的），Destination Unreachable 都算（icmp_ratemask）；lo 不限。Cisco IOS 是 ip icmp rate-limit unreachable 500 毫秒一個。
 * 桶子記在 state.dyn 裡（連著跑兩次 nmap -sU，第二次一開始就沒有存量）。回傳 nmapProbe 的 icmpGate
 */
export function icmpLimiter(state, srcIp) {
  const bag = (state.dyn.icmpRl ||= {});
  return (d) => {
    const cisco = osOf(d) === 'net' && !/^(fg|bigip|metro)/.test(d.model || '');
    const iv = cisco ? 0.5 : 1, burst = cisco ? 1 : 6, now = state.clock || 0, k = `${d.id}>${srcIp}`;
    const x = bag[k] || { tok: burst * iv, t: now - 60 };
    x.tok = Math.min(burst * iv, x.tok + Math.max(0, now - x.t));
    x.t = now;
    bag[k] = x;
    if (x.tok + 1e-9 < iv) return `${d.name} 的核心限制 ICMP 錯誤訊息的速率（${cisco ? 'ip icmp rate-limit unreachable：500 毫秒一個' : 'net.ipv4.icmp_ratelimit = 1000：每秒一個，最多累積 6 個'}）：這一個 Port Unreachable 不回`;
    x.tok -= iv;
    return false;
  };
}

const letterCode = (c) => (typeof c === 'number' ? c : UNREACH_CODE[c] ?? 3);

/**
 * nmap -O（osscan2.cc）的一個探測。q 是組好的封包：
 *   { proto: 'tcp', dport, sport, ttl, df, ipid, th: { seq, ack, flags, win, urp, x2, opts } }
 *   { proto: 'icmp', ttl, df, ipid, ih: { code, id, seq, dlen, tos } }
 *   { proto: 'udp', dport, sport, ttl, ipid（0x1042）, payload（300 個 'C'） }
 * o = { t（送出的時間）, open（掃自己的時候：那個 TCP 埠有沒有程式在聽）, icmpGate, rawEth }。
 * 回傳 { got, rtt（毫秒）, ttl, os（收到的回應：df、id、ttl，TCP 的 th、Echo 的 ih、Port Unreachable 的 ipl 與 uq）, from, code, res }：
 *   got 是 'tcp' | 'echo' | 'unreach'（Port Unreachable：U1 的回答）| 'icmperr'（路上的設備回的其他 ICMP 錯誤）| 'eperm' | null
 */
export function osProbe(state, fromId, dst, q, o = {}) {
  if (o.t == null) return osProbeAt(state, fromId, dst, q, o);
  const now = state.clock || 0, keep = state.dyn.replay, e = { from: fromId, t: o.t, phase: 0 };
  state.clock = o.t;
  state.dyn.replay = { exact: e };
  let r;
  try { r = osProbeAt(state, fromId, dst, q, o); } finally { state.clock = now; if (keep) state.dyn.replay = keep; else delete state.dyn.replay; }
  exactDone(e, (r.rtt ?? r.quietRtt ?? 0) / 1000);
  return r;
}
function osProbeAt(state, fromId, dst, q, o) {
  const dev = state.devices[fromId], own = isOwn(dev, dst);
  const NMI = q.ipid != null && q.proto === 'udp' ? { ...NM, ipid: q.ipid } : NM;
  const spec = q.proto === 'tcp' ? { proto: 'tcp', dst, dport: q.dport, sport: q.sport, ttl: q.ttl, nm: NMI, size: 40 + q.th.opts.length, th: q.th, ...(q.df ? { df: true } : {}), ipid: q.ipid, ...(q.tos != null ? { tos: q.tos } : {}) }
    : q.proto === 'icmp' ? { proto: 'icmp', dst, sport: q.ih.id, ttl: q.ttl, nm: NMI, size: 28 + (q.ih.dlen || 0), ih: q.ih, ...(q.df ? { df: true } : {}), ipid: q.ipid }
      : { proto: 'udp', dst, dport: q.dport, sport: q.sport, ttl: q.ttl, nm: NMI, size: 28 + q.payload.length, data: { kind: 'raw', b: q.payload }, u1: true, rawUdp: true,
        mute: (d) => `${d.name} 的 ${q.dport} 埠有程式在聽，它收到 300 個 'C' 不知道是什麼，不回` };
  if (o.icmpGate && q.proto === 'udp') spec.icmpGate = o.icmpGate;
  if (o.rawEth) spec.rawEth = true;
  const r = transact(state, fromId, spec);
  const rtt = () => { if (own) return 0.05 + Math.random() * 0.06; const k = (r.hops || []).findIndex((h) => !h.wave && h.proto !== 'arp' && (h.reply || h.err)); return rttSamples(state, { ...r, hops: k < 0 ? r.hops : r.hops.slice(0, k) }, 1)[0]; };
  if (r.eperm) return { got: 'eperm', res: r };
  // 掃自己：封包走 lo（iptables 的規則照算），回答照自己的堆疊（lo 的 MTU 65536：MSS 65495）
  if (own && r.ok) {
    const at = (dst >>> 24) === 127 ? dst : dst, st = stackOf(dev, at), mine = { src: at, dst: at }, ports = selfPorts(state, dev, at, o.user);
    if (o.open == null) o = { ...o, open: q.proto === 'tcp' ? ports.tcp.has(q.dport) : q.proto === 'udp' ? ports.udp.has(q.dport) : true };
    if (q.proto === 'tcp') {
      const a = osTcp(state, dev, { ...mine, sport: q.sport, dport: q.dport, ...q.th, open: !!o.open, mtu: 65536 }, st);
      return a ? { got: 'tcp', ttl: 64, rtt: rtt(), os: { df: a.df, id: a.id, ttl: 64, th: a.tcp }, res: r } : { got: null, quietRtt: rtt(), res: r };
    }
    if (q.proto === 'icmp') {
      const a = osEcho(state, dev, { ...mine, code: q.ih.code, df: !!q.df, tos: q.ih.tos }, st);
      return a ? { got: 'echo', ttl: 64, rtt: rtt(), os: { df: a.df, id: a.id, ttl: 64, ih: { ...q.ih, code: a.code } }, res: r } : { got: null, quietRtt: rtt(), res: r };
    }
    if (o.open) return { got: null, quietRtt: rtt(), res: r };
    const u = osUnreach(state, dev, { ...mine, len: 28 + q.payload.length }, st);
    return { got: 'unreach', code: 3, from: at, ttl: 64, rtt: rtt(), os: { df: u.df, id: u.id, ttl: 64, ipl: u.ipl, uq: u, qttl: q.ttl }, res: r };
  }
  if (r.os) return { got: q.proto === 'icmp' ? 'echo' : 'tcp', ttl: r.os.ttl, rtt: rtt(), os: r.os, res: r };
  if (r.unr) {
    const code = r.unr.code === 'T' ? 0 : letterCode(r.unr.code);
    if (r.unr.os) return { got: 'unreach', code, from: r.unr.from, by: r.unr.dev, ttl: r.unr.rttl, rtt: rtt(), os: r.unr.os, res: r };
    return { got: 'icmperr', type: r.unr.code === 'T' ? 11 : 3, code, from: r.unr.from, by: r.unr.dev, ttl: r.unr.rttl, rtt: rtt(), res: r };
  }
  return { got: null, quietRtt: rtt(), res: r };
}

/**
 * 送一個探測。kind：'syn' | 'connect' | 'ack' | 'udp' | 'echo' | 'timestamp' | 'arp'。
 * o = { port, sport, ttl, user（掃自己時看 socket）, icmpGate（對方的 ICMP 速率限制：(設備) => 不回的原因 | false）, t（送出的時間，模擬時鐘的秒，可以有小數）,
 *   payload（UDP 的內容）, ipid（IP 標頭的識別碼：同一個探測的幾個 UDP 內容用同一個）, tos（IP 標頭的 TOS）,
 *   rawEth（--send-eth：從 packet socket 送乙太網路訊框，自己的 iptables OUTPUT 看不到；預設是 raw IP socket，會經過 OUTPUT） }
 * 回傳 { got, code, from, by（回 ICMP 錯誤的設備）, ttl, rtt（毫秒）, mac, data（UDP 回應的內容）, stray（從別的埠回來、nmap 不當作回答的 UDP：{ src, sport, ttl, d }）, res }：
 *   got 是 'synack' | 'rst' | 'unreach' | 'timex' | 'udp' | 'echo' | 'tsreply' | 'arp' | 'eperm' | null（沒有回應）
 * 有 o.t：時鐘暫時撥到那一刻送（連線表、計數照那個時間），擷取裡的訊框排在 t 與 t + 往返時間
 */
export function nmapProbe(state, fromId, kind, dst, o = {}) {
  if (o.t == null) return probe(state, fromId, kind, dst, o);
  const now = state.clock || 0, keep = state.dyn.replay, e = { from: fromId, t: o.t, phase: 0, arp: kind === 'arp' };
  state.clock = o.t;
  state.dyn.replay = { exact: e };
  let r;
  try { r = probe(state, fromId, kind, dst, o); } finally { state.clock = now; if (keep) state.dyn.replay = keep; else delete state.dyn.replay; }
  // 沒有回應的探測：路上的設備（與丟掉它的那一台）收到的時間照這條路的往返時間排（不然會排在有回應的探測前面）
  exactDone(e, (r.rtt ?? r.strayRtt ?? r.quietRtt ?? 0) / 1000);
  return r;
}
function probe(state, fromId, kind, dst, o) {
  const dev = state.devices[fromId];
  if (kind === 'arp') {
    const src = srcFor(dev, dst), ctx = { ct: {}, log: [], hops: [], l3: [] };
    const a = forward(state, ctx, fromId, { proto: 'arp', arpProbe: true, src, dst, sport: 0, dport: 0, ttl: 64 });
    return a.ok ? { got: 'arp', mac: a.mac, dev: a.dev, rtt: arpRttMs(state, ctx.hops), res: { log: ctx.log, hops: ctx.hops } } : { got: null, res: { log: ctx.log, hops: ctx.hops, reason: a.reason } };
  }
  const own = isOwn(dev, dst);
  let spec;
  // size 是 IP 封包的大小：SYN 帶 MSS 選項 44、ACK 40、UDP 28 加上內容、Echo 28（沒有資料）、Timestamp 40
  if (kind === 'syn' || kind === 'ack') spec = { proto: 'tcp', dst, dport: o.port, sport: o.sport, ttl: o.ttl, nm: o.nmx ? { ...NM, ...o.nmx } : NM, size: kind === 'syn' ? 44 : 40, ...(kind === 'syn' ? { half: true } : { tcpAck: true }) };
  else if (kind === 'connect') spec = { proto: 'tcp', dst, dport: o.port, abort: true, bulk: false };
  else if (kind === 'udp') {
    // 對方的程式看內容決定回不回（serve）；nmap 是用 raw socket 送的，自己的核心收到回應找不到 socket，回 ICMP Port Unreachable（也有速率限制）
    const pay = o.payload || '';
    spec = { proto: 'udp', dst, dport: o.port, sport: o.sport, ttl: o.ttl, nm: o.ipid != null ? { ...NM, ipid: o.ipid } : NM, size: 28 + pay.length, data: { kind: 'raw', b: pay },
      serve: (d, p) => udpServe(state, d.id, p.dst, p.dport, pay, { src: p.src, sport: p.sport }), rawUdp: true, backGate: (me, rp) => icmpLimiter(state, rp.src)(me) };
  }
  else spec = { proto: 'icmp', dst, nm: NM, ttl: o.ttl, ...(o.sport ? { sport: o.sport } : {}), size: kind === 'timestamp' ? 40 : 28, ...(kind === 'timestamp' ? { icmpType: 'timestamp' } : {}) };
  if (o.icmpGate) spec.icmpGate = o.icmpGate;
  if (o.rawEth && kind !== 'connect') spec.rawEth = true;
  if (o.tos != null && kind !== 'connect') spec.tos = o.tos; // IP 標頭的 TOS（nmap --traceroute 的探測每次亂數）
  const r = transact(state, fromId, spec);
  // 往返時間只算探測本身與它的回應（SYN 掃描之後自己回的 RST、connect 的 ACK 不算）：去程是第一個回應之前的那幾段
  const rtt = () => { if (own) return 0.05 + Math.random() * 0.06; const k = (r.hops || []).findIndex((h) => !h.wave && h.proto !== 'arp' && (h.reply || h.err)); return rttSamples(state, { ...r, hops: k < 0 ? r.hops : r.hops.slice(0, k) }, 1)[0]; };
  // 掃自己：封包走 lo（iptables 的規則照算），有沒有程式在聽看自己的 socket
  if (own && r.ok) {
    if (kind === 'echo' || kind === 'timestamp') return { got: kind === 'echo' ? 'echo' : 'tsreply', ttl: 64, rtt: rtt(), res: r };
    const ports = selfPorts(state, dev, dst, o.user);
    if (kind === 'udp') {
      if (!ports.udp.has(o.port)) return { got: 'unreach', code: 3, from: dst, ttl: 64, rtt: rtt(), res: r };
      const sv = udpServe(state, fromId, dst, o.port, o.payload || '', { src: dst, sport: o.sport });
      if (sv.silent) return { got: null, res: r };
      if (sv.sport != null && sv.sport !== o.port) return { got: null, stray: { src: dst, sport: sv.sport, ttl: 64, d: sv.d }, strayRtt: rtt(), res: r };
      return { got: 'udp', ttl: 64, rtt: rtt(), data: sv.d, res: r };
    }
    if (kind === 'ack') return { got: 'rst', ttl: 64, rtt: rtt(), res: r };
    return ports.tcp.has(o.port) ? { got: 'synack', ttl: 64, rtt: rtt(), res: r } : { got: 'rst', ttl: 64, rtt: rtt(), res: r };
  }
  if (r.ok) return { got: kind === 'udp' ? 'udp' : kind === 'echo' ? 'echo' : kind === 'timestamp' ? 'tsreply' : 'synack', ttl: r.rttl, rtt: rtt(), ...(kind === 'udp' ? { data: r.data ?? '' } : {}), res: r };
  // 負載平衡器（full proxy）先完成交握才重設：connect() 是成功的
  if (kind === 'connect' && r.reset && r.responder) return { got: 'synack', ttl: r.rttl, rtt: rtt(), res: r };
  if (r.rst) return { got: 'rst', ttl: r.rttl ?? 64, rtt: rtt(), res: r };
  if (r.unr) return { got: r.unr.code === 'T' ? 'timex' : 'unreach', code: r.unr.code === 'T' ? 0 : letterCode(r.unr.code), from: r.unr.from, by: r.unr.dev, ttl: r.unr.rttl, rtt: rtt(), res: r };
  if (r.eperm) return { got: 'eperm', res: r };
  if (r.stray) return { got: null, stray: r.stray, strayRtt: rtt(), res: r };
  return { got: null, quietRtt: rtt(), res: r };
}
