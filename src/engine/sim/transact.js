// 一次請求 + 回應（ping、TCP、UDP）：TCP 交握、資料區段與 PMTUD、長時間保持的連線
// （從 sim.js 拆出來的一部分；其他程式一律從 engine/sim.js 引入，不直接引入這裡）
import { fmtIp, isPrivate, parseIp } from '../ip.js';
import { ipMtu } from '../mtu.js';
import { QUIET, ephPort, hash, initTtl, ipLen, osOf, selMatch, setQuiet, vrfOf } from './core.js';
// initTtl 的第三個參數：這個封包是哪一種（有些設備的 TCP / UDP 與 ICMP 不是同一套堆疊送的）
const ttlKind = (proto) => (proto === 'icmp' ? 'echo' : proto === 'udp' ? 'udp' : 'tcp');
import { dropCode, forward, isLocal, mutedWhy, noRouteReason, pktDesc, portUnreachMuted, REJECT_CODE, sessionTtl, SYN_RTO, unreachWould, UNREACH_CODE, UNREACH_NAME } from './forward.js';
import { hasNf, nfHook, nfWhy } from '../netfilter.js';
import { debugOf } from '../wire.js';
import { debugLog } from '../ops.js';
import { lookupRoute } from './l3.js';
import { pmtu4Learn, pmtu4Plan } from '../pmtu4.js';
import { closeFlow6, flowBulk6, flowPush6, flowSend6, httpExchange6 } from '../sim6.js';
import { sockAccepted, sockEstab, sockFin, sockTimeWait } from '../socks.js';
import { tftpPlan, tftpText } from './tftp.js';
import { osEcho, osTcp, osUnreach, rejectReset, TH } from '../osstack.js';

let pktSeq = 0;

/**
 * 網際網路裡面的那幾站。目的地是網際網路上的主機時，封包到了業者的閘道 (edge) 之後，還要在業者與上游的骨幹裡走幾站才到：
 * 骨幹的路由器常用 100.64.0.0/10（電信業者內部的共用位址）這種不對外公告的位址，也常常不回應 traceroute（null，畫面上是 * * *）。
 * 每個目的地的站數與位址是固定的（由目的位址算出來）。回傳 { edge: 業者閘道的位址, hops: [位址 | null] }
 */
function ispPath(resp, dst, back) {
  const r = lookupRoute(resp, back), s = fmtIp(dst), h = hash('isp/' + s), n = 2 + (h % 4);
  const quiet = (h >>> 8) % (n + 1); // 哪一站不回應（等於 n 就是每一站都回應）
  const hops = Array.from({ length: n }, (_, k) => {
    const x = hash(s + '/' + k);
    return k === quiet ? null : parseIp(`100.${64 + (x % 64)}.${(x >>> 8) % 256}.${1 + ((x >>> 16) % 254)}`);
  });
  return { edge: r && r.iface && r.iface.rt ? r.iface.rt.ip : null, hops };
}

/**
 * 模擬一次「請求 + 回應」。spec: { proto:'icmp'|'tcp'|'udp', dst:number, dport?, srcIp? }
 * 回傳 { ok, reason, failDev, phase, responder, srcIp, seenSrc, seenPort, log, hops, l3 }（seenSrc、seenPort：對方看到的來源與埠，路上的 NAT 轉換過）
 */
export function transact(state, fromId, spec) {
  const prev = setQuiet(QUIET || !!spec.quiet);
  try { return transactInner(state, fromId, spec); } finally { setQuiet(prev); }
}

/** 還沒過期的連線（每台設備一份），給「在既有的連線上繼續送資料」用 */
function liveSessions(state) {
  const out = {};
  for (const [id, list] of Object.entries(state.dyn.ct || {})) {
    const d = state.devices[id];
    if (d) out[id] = list.filter((e) => state.clock - e.t < sessionTtl(d, e));
  }
  return out;
}

/**
 * 在一條已經建立的 TCP 連線上再送一次資料並等對方回應（例如在 SSH 裡打了一行指令）。
 * flow: { cid, to, src, sport, dst, dport, data, echo }。路上有狀態的設備如果已經把這條連線忘了，封包會被丟掉。
 * echo 可以是函式：(對方實際收到的內容) => 回應 —— 路上的設備可能改過內容（FTP 的 ALG）。tcp / rtcp：這個區段、回應的序號 { seq, ackno }。
 * 回傳的 heard 是對方實際收到的內容，got 是回應到這裡時的內容
 */
export function flowSend(state, fromId, flow) {
  if (typeof flow.dst === 'bigint') return flowSend6(state, fromId, flow); // IPv6 的連線（ssh、sftp、ftp 連 IPv6 的位址）
  const ctx = { ct: liveSessions(state), log: [], hops: [], l3: [], mid: true, cid: flow.cid };
  const done = (r) => ({ ...r, log: ctx.log, hops: ctx.hops, l3: ctx.l3 });
  const pkt = { proto: 'tcp', src: flow.src, dst: flow.dst, sport: flow.sport, dport: flow.dport, ttl: initTtl(state.devices[fromId], null, 'tcp'), reply: false, ack: true, data: flow.data || null, ...(flow.tcp || {}) };
  const a = forward(state, ctx, fromId, pkt);
  if (!a.ok) return done({ ok: false, reason: a.reason, failDev: a.dev, phase: 'request' });
  if (a.dev !== flow.to) return done({ ok: false, reason: `封包被送到 ${state.devices[a.dev].name}，不是原本連線的那一台`, failDev: a.dev, phase: 'request' });
  const echo = typeof flow.echo === 'function' ? flow.echo(pkt.data) : flow.echo;
  const rp = { proto: 'tcp', src: pkt.dst, dst: pkt.src, sport: pkt.dport, dport: pkt.sport, ttl: initTtl(state.devices[a.dev], pkt.dst, 'tcp'), reply: true, ack: true, data: echo || null, ...(flow.rtcp || {}) };
  const b = forward(state, ctx, a.dev, rp);
  if (!b.ok) return done({ ok: false, reason: '回程失敗：' + b.reason, failDev: b.dev, phase: 'reply' });
  if (b.dev !== fromId) return done({ ok: false, reason: `回應被送到 ${state.devices[b.dev].name}`, failDev: b.dev, phase: 'reply' });
  return done({ ok: true, heard: pkt.data, got: rp.data });
}

/**
 * 在一條已經建立的 TCP 連線上，對方（伺服器）先送資料過來，用戶端回一個 ACK：FTP 伺服器的歡迎訊息、「150 …」「226 …」，資料連線上的目錄清單。
 * flow: { cid, from, to, src, sport, dst, dport, back（對方看到的這條連線：transact 回傳的 back）, data, tcp / atcp（資料、ACK 的序號 { seq, ackno }） }
 * 回傳的 got 是資料到這裡時的內容
 */
export function flowPush(state, flow) {
  if (typeof flow.dst === 'bigint') return flowPush6(state, flow);
  const ctx = { ct: liveSessions(state), log: [], hops: [], l3: [], mid: true, cid: flow.cid };
  const done = (r) => ({ ...r, log: ctx.log, hops: ctx.hops, l3: ctx.l3 });
  const peer = state.devices[flow.to], me = state.devices[flow.from];
  if (!peer || !me) return done({ ok: false, reason: '連線的另一端已經不存在', failDev: flow.to, phase: 'reply' });
  const rp = { proto: 'tcp', ...flow.back, ttl: initTtl(peer, flow.back.src, 'tcp'), reply: true, ack: true, data: flow.data || null, ...(flow.tcp || {}) };
  const a = forward(state, ctx, flow.to, rp);
  if (!a.ok) return done({ ok: false, reason: a.reason, failDev: a.dev, phase: 'reply' });
  if (a.dev !== flow.from) return done({ ok: false, reason: `對方送的資料被送到 ${state.devices[a.dev].name}`, failDev: a.dev, phase: 'reply' });
  forward(state, ctx, flow.from, { proto: 'tcp', src: flow.src, dst: flow.dst, sport: flow.sport, dport: flow.dport, ttl: initTtl(me, null, 'tcp'), reply: false, ack: true, ...(flow.atcp || {}) });
  return done({ ok: true, got: rp.data });
}

/**
 * 連線結束：用戶端的 FIN, ACK → 對方的 FIN, ACK → 用戶端的 ACK。三個都是真的封包 —— 擷取、計數器、ACL 的命中次數都算，
 * 路上有連線紀錄的設備（NAT、防火牆）看到 FIN 才把那一筆標成關閉中；FIN 過不去的話，那一筆要等閒置逾時才會清掉。
 * 動畫與追蹤紀錄不播這三個封包，只留一行說明。
 * o = { from, to, fwd: 用戶端送出去的位址與埠（還沒被 NAT 改過）, back: 對方看到的這條連線（回程用）, sent / got: 用戶端送了 / 收了多少位元組的資料 }
 */
function tcpClose(state, ctx, o) {
  if (QUIET) return { ok: true };
  const sub = { ...ctx, log: [], hops: [], l3: [] };
  const sent = o.sent || 0, got = o.got || 0, note = (text) => ctx.log.push({ dev: o.from, kind: 'info', text });
  const fin = { proto: 'tcp', ...o.fwd, reply: false, ack: true, fin: true, seq: 1 + sent, ackno: 1 + got };
  const a = forward(state, sub, o.from, fin);
  if (!a.ok || a.dev !== o.to) {
    note(`連線結束：${state.devices[o.from].name} 送出的 FIN 沒有到對方（${a.ok ? `被送到 ${state.devices[a.dev].name}` : a.reason}）。路上的 NAT / 連線表沒看到 FIN，這條連線的紀錄要等閒置逾時才會清掉`);
    return { ok: false };
  }
  const back = { proto: 'tcp', ...o.back, reply: true, ack: true, fin: true, seq: 1 + got, ackno: 2 + sent };
  const b = forward(state, sub, o.to, back);
  if (!b.ok || b.dev !== o.from) {
    note(`連線結束：${state.devices[o.from].name} 的 FIN 送到了，對方回的 FIN, ACK 沒有回來（${b.ok ? `被送到 ${state.devices[b.dev].name}` : b.reason}）`);
    return { ok: false };
  }
  forward(state, sub, o.from, { proto: 'tcp', ...o.fwd, reply: false, ack: true, seq: 2 + sent, ackno: 2 + got });
  note('連線結束：FIN, ACK → FIN, ACK → ACK（這三個封包不播動畫，封包擷取裡看得到）。路上的 NAT 與連線表看到 FIN，把這條連線標成關閉中');
  // 先送 FIN 的用戶端進 TIME-WAIT（ss -tan 看得到 60 秒）
  sockTimeWait(state, o.from, { l: { ip: o.fwd.src, port: o.fwd.sport }, r: { ip: o.fwd.dst, port: o.fwd.dport } });
  return { ok: true };
}

/**
 * 長時間保持的連線（SSH / Telnet）結束。flow：{ from, to, src, sport, dst, dport } —— 有給的話 FIN 是真的封包（用戶端先送），
 * 路上看到 FIN 的設備把連線紀錄標成關閉中；沒有給（設備那一端因為閒置把登入切斷）就直接把這條連線的紀錄標成關閉中。
 * flow.peerFirst（要有 flow.back）：對方先送 FIN（FTP 的資料連線：伺服器送完檔案就關）；flow.sent / flow.got：用戶端送了 / 收了多少位元組（序號接在資料後面）
 */
export function closeFlow(state, cid, flow) {
  // ss 看到的兩端：先送 FIN 的那一端留下 TIME-WAIT，另一端消失；沒有 FIN（連線就這樣斷了）兩端都拿掉
  if (!QUIET) sockFin(state, cid, flow && state.devices[flow.from] && state.devices[flow.to] ? (flow.peerFirst ? flow.to : flow.from) : null);
  if (flow && typeof flow.dst === 'bigint') { if (!QUIET) closeFlow6(state, flow); return; } // IPv6：路上的設備不記連線，只有 FIN 封包
  const mark = () => { for (const list of Object.values((state.dyn && state.dyn.ct) || {})) for (const e of list) if (e.cid === cid) { e.st = 'fin'; e.t = state.clock; } };
  if (!flow || QUIET || !state.devices[flow.from] || !state.devices[flow.to]) return mark();
  const ctx = { ct: liveSessions(state), log: [], hops: [], l3: [], mid: true, cid };
  // 第一個 FIN 走過去之後才知道對方看到的位址與埠（路上的 NAT 會改）
  const fwd = { src: flow.src, dst: flow.dst, sport: flow.sport, dport: flow.dport, ttl: initTtl(state.devices[flow.from], null, 'tcp') };
  const sent = flow.sent || 0, got = flow.got || 0;
  if (flow.peerFirst && flow.back) {
    const bk = { ...flow.back, ttl: initTtl(state.devices[flow.to], flow.back.src, 'tcp') };
    const p = forward(state, ctx, flow.to, { proto: 'tcp', ...bk, reply: true, ack: true, fin: true, seq: 1 + got, ackno: 1 + sent });
    if (!p.ok || p.dev !== flow.from) return;
    const q = forward(state, ctx, flow.from, { proto: 'tcp', ...fwd, reply: false, ack: true, fin: true, seq: 1 + sent, ackno: 2 + got });
    if (!q.ok || q.dev !== flow.to) return;
    forward(state, ctx, flow.to, { proto: 'tcp', ...bk, reply: true, ack: true, seq: 2 + got, ackno: 2 + sent });
    return;
  }
  const fin = { proto: 'tcp', ...fwd, reply: false, ack: true, fin: true, seq: 1 + sent, ackno: 1 + got };
  const a = forward(state, ctx, flow.from, fin);
  if (!a.ok || a.dev !== flow.to) return;
  const back = { proto: 'tcp', src: fin.dst, dst: fin.src, sport: fin.dport, dport: fin.sport, ttl: initTtl(state.devices[a.dev], fin.dst, 'tcp'), reply: true, ack: true, fin: true, seq: 1 + got, ackno: 2 + sent };
  const b = forward(state, ctx, a.dev, back);
  if (!b.ok || b.dev !== flow.from) return;
  forward(state, ctx, flow.from, { proto: 'tcp', ...fwd, reply: false, ack: true, seq: 2 + sent, ackno: 2 + got });
}

/**
 * 路由器把 ICMP 錯誤訊息送回給原本送封包的那一台：回傳 { ok, srcIp } 或 { ok:false, reason, failDev }。
 * ptb.mtu：「需要分段」(type 3 code 4)，中途的 ACL 擋掉 ICMP 就會送不到（PMTUD 黑洞）；
 * ptb.unreach（'N' | 'H' | 'A' | 'U'）：Destination Unreachable —— 沒有路由、ARP 問不到、被 ACL 擋掉、目的地的那個 UDP 埠沒有程式在聽；
 * ptb.timex：Time Exceeded (type 11 code 0) —— TTL 在這一站減到 0（traceroute 靠它知道每一站是誰）。
 * ptb.srcIp：錯誤訊息的來源位址（沒有給就是往來源那個方向的介面位址）；ptb.name：畫面上怎麼稱呼回報的那一台（業者骨幹裡的路由器沒有自己的設備）。
 * ptb.ttl：錯誤訊息一開始的 TTL（沒有給就照那台設備的系統：64 或 255）—— 骨幹深處的路由器、網際網路上的主機回的，到業者的閘道時已經少了幾站。
 * 回傳的 ttl 是它送到來源時還剩多少（tracepath 靠這個回推回程走了幾站）。
 * 錯誤訊息是真的封包：照那台路由器的路由表走回去，路上的 ACL、NAT（還原成內部的位址）、防火牆都照樣算
 */
function icmpBack(state, ctx, ptb, senderId) {
  const r = state.devices[ptb.at], p = ptb.pkt, un = ptb.unreach, tx = !!ptb.timex, code = tx ? 0 : un ? UNREACH_CODE[un] : 4, who = ptb.name || r.name;
  if (ptb.muted) return { ok: false, muted: true, reason: `${mutedWhy(r, ptb.muted)}：連「需要分段」這種 ICMP 錯誤訊息也不送`, failDev: r.id };
  const route = lookupRoute(r, p.src, undefined, ptb.vrf || '');
  if (!route || route.null0 || !route.iface || !route.iface.rt || route.iface.rt.ip == null) return { ok: false, reason: `${r.name} 沒有回到 ${fmtIp(p.src)} 的路由`, failDev: r.id };
  const srcIp = ptb.srcIp ?? route.iface.rt.ip;
  ctx.log.push({ dev: r.id, kind: 'tx', text: tx
    ? `${ptb.name ? ptb.name + ' ' : ''}回報 ICMP Time Exceeded（type 11 code 0，TTL 在轉送途中用完）給 ${fmtIp(p.src)}，來源位址 ${fmtIp(srcIp)}`
    : un ? `回報 ICMP Destination Unreachable（type 3 code ${code}，${UNREACH_NAME[code]}）給 ${fmtIp(p.src)}`
      : `回報 ICMP「需要分段」(type 3 code 4，下一段的 MTU 是 ${ptb.mtu}) 給 ${fmtIp(p.src)}` });
  if ((un || tx) && !QUIET && !ptb.name) {
    // debug ip icmp
    const dbg = debugOf(state, r.id);
    if (dbg && dbg.icmp) debugLog(state, r, tx ? `ICMP: time exceeded (time to live) sent to ${fmtIp(p.src)} (dest was ${fmtIp(p.dst)}), topology BASE, dscp 0 topoid 0`
      : `ICMP: dst (${fmtIp(p.dst)}) ${un === 'A' ? 'administratively prohibited unreachable' : un === 'H' ? 'host unreachable' : un === 'U' ? 'port unreachable' : 'net unreachable'} sent to ${fmtIp(p.src)}`);
  }
  const ic = { proto: 'icmp', icmpErr: tx ? 'timex' : un ? 'unreach' : 'frag', ...(tx ? {} : un ? { code } : { mtu: ptb.mtu }), src: srcIp, dst: p.src, sport: 0, dport: 0, ttl: ptb.ttl ?? initTtl(r, null, 'err'), reply: false, len: 56, inner: { proto: p.proto, src: p.src, sport: p.sport, dst: p.dst, dport: p.dport, ttl: p.ttl } };
  // 可能被切開的封包（來源給了識別碼，沒有 DF）：引用的 IP 標頭照原本的識別碼與長度。目的地回的（埠不通）是拼回來之後的整個封包；
  // 路上的路由器回的（TTL、沒有路由）是第一片（只有第一片會回 ICMP 錯誤），它的 MF 還在
  if (p.ipid != null && !p.nm) {
    const atDst = un && (code === 3 || code === 2), F = p.frag4;
    ic.inner = { ...ic.inner, ipid: p.ipid, len: F ? (atDst ? F.total : 20 + F.pieces[0].n) : ipLen(p), ...(F ? { whole: F.total, ...(atDst ? {} : { mf: F.pieces.length > 1 }) } : {}) };
  }
  // nmap 的探測（大小是知道的）：Linux 的 icmp_send 引用整個原本的封包（整個錯誤訊息最多 576 個位元組），Cisco 這些只引用 IP 標頭加 8 個位元組
  if (p.nm && p.len) { ic.inner = { ...ic.inner, len: p.len, nm: p.nm, ...(p.ack ? { ack: true } : {}), ...(p.data && p.data.kind === 'raw' ? { data: p.data } : {}), ...(p.th ? { th: p.th } : {}), ...(p.ih ? { ih: p.ih } : {}), ...(p.df ? { df: true } : {}), ...(p.ipid != null ? { ipid: p.ipid } : {}), ...(p.tos != null ? { tos: p.tos } : {}) }; if (osOf(r) !== 'net') ic.len = Math.min(576, 28 + p.len); }
  // nmap -O 的 U1（送到關著的 UDP 埠）：Port Unreachable 引用多少、引用的欄位有沒有被改過、DF 與 IP ID，照回的那一台的堆疊（engine/osstack.js）
  if (p.u1 && un === 'U') {
    const u = osUnreach(state, r, { src: p.src, dst: p.dst, len: p.len });
    ic.len = u.ipl; ic.df = u.df; ic.ipid = u.id; ic.uq = u;
  }
  const f = forward(state, ctx, r.id, ic);
  if (f.ok && f.dev === senderId) {
    ctx.log.push({ dev: senderId, kind: 'rx', text: tx
      ? `收到 ${fmtIp(srcIp)}（${who}）的 ICMP Time Exceeded：封包的 TTL 在它那裡減到 0`
      : un ? `收到 ${fmtIp(srcIp)}（${who}）的 ICMP Destination Unreachable（${UNREACH_NAME[code]}）`
      : `收到 ${r.name} 的 ICMP「需要分段」：通往 ${fmtIp(p.dst)} 的路徑 MTU 是 ${ptb.mtu}` });
    return { ok: true, srcIp, ttl: ic.ttl, ...(ic.uq ? { os: { df: !!ic.df, id: ic.ipid, ttl: ic.ttl, ipl: ic.len, uq: ic.uq, qttl: p.ttl } } : {}) };
  }
  return { ok: false, reason: f.ok ? `送到了 ${state.devices[f.dev].name}，不是原本送封包的那一台` : f.reason, failDev: f.dev };
}

/**
 * TCP 的資料區段：照 MSS 裝滿、設了 DF。路由器回報「需要分段」就照它說的 MTU 改小再送（PMTUD），最多重試幾次。
 * o = { from: 送資料的設備, seg: 位址與埠 }；回傳 { ok, mss } 或 { ok:false, reason, dev }
 */
/** TCP 的時間戳記選項（nop, nop, TS val, ecr）：交握之後每個區段都帶，裝資料的空間比 MSS 少這麼多 */
export const TS_OPT = 12;
function bulkSend(state, ctx, o, mss) {
  let len = mss + 40;
  for (let k = 0; k < 4; k++) {
    const seg = { proto: 'tcp', ...o.seg, ttl: initTtl(state.devices[o.from], o.seg.src, 'tcp'), ack: true, bulk: true, df: true, len };
    ctx.log.push({ dev: o.from, kind: 'tx', text: `送出資料：TCP 區段 ${len} 位元組（MSS ${len - 40}，設了 DF 不可分段）` });
    const f = forward(state, ctx, o.from, seg);
    if (f.ok) return { ok: true, mss: len - 40 };
    if (f.ptb) {
      const back = icmpBack(state, ctx, f.ptb, o.from);
      if (back.ok && !ctx.nopm) pmtu4Learn(state, state.devices[o.from], o.seg.dst, f.ptb.mtu, len);
      if (back.ok && f.ptb.mtu < len) { len = f.ptb.mtu; ctx.log.push({ dev: o.from, kind: 'info', text: `Path MTU Discovery：改送 ${len} 位元組的區段再試一次` }); continue; }
      const who = state.devices[f.ptb.at].name, me = state.devices[o.from].name;
      return { ok: false, dev: back.failDev || f.dev, reason: `PMTUD 黑洞：TCP 連線建立得起來，但 ${len} 位元組的資料區段到了 ${who} 就過不去（下一段的 MTU 只有 ${f.ptb.mtu}，封包又設了 DF）。${back.muted ? back.reason : `${who} 回報的 ICMP「需要分段」送不回 ${me}：${back.reason}`}。${me} 不知道要改小，一直重送一樣大的封包` };
    }
    if (f.l2) return { ok: false, dev: f.dev, reason: `TCP 連線建立了（交握的封包都很小），但 ${len} 位元組的資料區段被丟掉：${f.reason}。兩端協商出來的 MSS 是 ${len - 40}，中間卻有設備收不下這麼大的訊框——同一個網段裡每一台的 MTU 要一致` };
    return { ok: false, dev: f.dev, reason: '資料送不過去：' + f.reason };
  }
  return { ok: false, dev: o.from, reason: '資料一直送不過去（路徑上的 MTU 一再變小）' };
}

/**
 * 在一條已經建立的 TCP 連線上傳一大筆資料（scp / sftp 的檔案內容）：先送一個小封包（要求），再送一個裝滿的資料區段（設了 DF）——
 * MTU 的問題（PMTUD 黑洞）到這一步才會出現。up：資料是用戶端送出去的（上傳），否則是對方送過來的（下載）。
 * flow: { cid, to, src, sport, dst, dport, data, echo, clamp（建立連線時路上的設備改過的 MSS：{ both, up, down }）,
 *         back（對方看到的這條連線：有給就不先送那個小封包 —— FTP 的資料連線上用戶端不用先開口）, mark（資料區段上多帶的欄位：{ ftpd } 讓擷取認得是 FTP-DATA）,
 *         bytes（總共要傳多少位元組：比 MSS 小的話只有一個小區段，MTU 再小也過得去 —— 「小檔案可以，大檔案卡住」） }
 * 回傳 { ok, mss, reason, failDev, phase: 'request' | 'data' | 'reply', log, hops, l3 }
 */
export function flowBulk(state, fromId, flow, up) {
  if (typeof flow.dst === 'bigint') return flowBulk6(state, fromId, flow, up);
  const ctx = { ct: liveSessions(state), log: [], hops: [], l3: [], mid: true, cid: flow.cid };
  const done = (r) => ({ ...r, log: ctx.log, hops: ctx.hops, l3: ctx.l3 });
  const me = state.devices[fromId], mark = flow.mark || {};
  let rv = flow.back || null;
  if (!rv) {
    const pkt = { proto: 'tcp', src: flow.src, dst: flow.dst, sport: flow.sport, dport: flow.dport, ttl: initTtl(me, null, 'tcp'), reply: false, ack: true, data: flow.data || null };
    const a = forward(state, ctx, fromId, pkt);
    if (!a.ok) return done({ ok: false, reason: a.reason, failDev: a.dev, phase: 'request' });
    if (a.dev !== flow.to) return done({ ok: false, reason: `封包被送到 ${state.devices[a.dev].name}，不是原本連線的那一台`, failDev: a.dev, phase: 'request' });
    // pkt 走過去之後就是對方看到的位址與埠（路上的 NAT 會改）
    rv = { src: pkt.dst, dst: pkt.src, sport: pkt.dport, dport: pkt.sport };
  }
  const peer = state.devices[flow.to];
  const myIf = me.ifaces.find((i) => i.rt && i.rt.ip === flow.src), peerIf = peer.ifaces.find((i) => i.rt && i.rt.ip === rv.src), c = flow.clamp || {};
  const mss = Math.min(ipMtu(state, me, myIf) - 40, ipMtu(state, peer, peerIf) - 40, c.both ?? Infinity, (up ? c.up : c.down) ?? Infinity);
  // 比一個區段還小的檔案只送一個小區段：資料加上 12 個位元組的時間戳記選項（裝滿的區段實際裝 MSS − 12 個位元組）
  const first = flow.bytes > 0 && flow.bytes < mss - 12 ? flow.bytes + 12 : mss;
  const d = bulkSend(state, ctx, up ? { from: fromId, seg: { src: flow.src, dst: flow.dst, sport: flow.sport, dport: flow.dport, reply: false, ...mark } } : { from: flow.to, seg: { ...rv, reply: true, ...mark } }, first);
  if (!d.ok) return done({ ok: false, reason: d.reason, failDev: d.dev, phase: 'data' });
  if (up) {
    // 上傳：對方的確認要回得來
    const b = forward(state, ctx, flow.to, { proto: 'tcp', ...rv, ttl: initTtl(peer, rv.src, 'tcp'), reply: true, ack: true, data: flow.echo || null });
    if (!b.ok || b.dev !== fromId) return done({ ok: false, reason: '回程失敗：' + (b.ok ? `回應被送到 ${state.devices[b.dev].name}` : b.reason), failDev: b.dev, phase: 'reply' });
  }
  return done({ ok: true, mss: first < mss ? mss : d.mss });
}

/** 一個回應最多送幾個區段（大約 90 KB）：再大的只送前面這些，序號照實際送了多少算 */
export const HTTP_SEGS = 64;
/**
 * 一次 HTTP 的要求與回應（主機的 curl / wget 連 http://），走在 transact（keep）建立好的連線上：
 *  1. 用戶端送出要求（PSH, ACK，裝的是要求的文字）
 *  2. 伺服器回的狀態列、標頭與本體照 MSS 切成幾個區段：第一個設了 DF、走 PMTUD（bulkSend）—— 回應比一個區段大才會卡在 PMTUD 黑洞，小的回應過得去；
 *     後面的區段照路徑 MTU 裝滿，只有最後一個帶 PSH（pcap.js）
 *  3. 用戶端每收到兩個區段回一個 ACK（最後一個也回）
 *  4. 結束：回應說 Connection: close 的話伺服器先送 FIN，否則用戶端（curl 用完就關）先送；序號接在雙方送的資料後面
 * io（IPv4 / IPv6 各自的做法）= { hdr: IP 標頭的長度, name(dev), send(dev, pkt), ttl(dev, src), mss(rv), bulk(from, seg, mss), close(sent, got, peerFirst, rv) }；
 * flow = { from, to, src, sport, dst, dport, req, rsp, at（這條連線上之前已經送了多少：{ sent, got }，wget 重複用同一條連線）, open（做完先不關） }。
 * 回傳 { ok, sent, got（到目前為止的總數）, closed } 或 { ok: false, reason, failDev, phase: 'request' | 'data' }。
 * 回應說 Connection: close 的話，open 也照樣關（伺服器先關）
 */
export function httpConv(io, flow) {
  const enc = new TextEncoder(), rq = enc.encode(flow.req).length, rs = enc.encode(flow.rsp).length;
  const s0 = (flow.at && flow.at.sent) || 0, g0 = (flow.at && flow.at.got) || 0;
  const fwd = { src: flow.src, dst: flow.dst, sport: flow.sport, dport: flow.dport };
  const req = { proto: 'tcp', ...fwd, ...io.ttl(flow.from, flow.src), reply: false, ack: true, seq: 1 + s0, ackno: 1 + g0, data: { kind: 'http', text: flow.req, off: 0 }, len: io.hdr + 20 + TS_OPT + rq };
  const a = io.send(flow.from, req);
  if (!a.ok) return { ok: false, reason: a.reason, failDev: a.dev, phase: 'request' };
  if (a.dev !== flow.to) return { ok: false, reason: `要求被送到 ${io.name(a.dev)}，不是原本連線的那一台`, failDev: a.dev, phase: 'request' };
  // req 走過去之後就是對方看到的位址與埠（路上的 NAT 會改）
  const rv = { src: req.dst, dst: req.src, sport: req.dport, dport: req.sport };
  const ack = (upto) => io.send(flow.from, { proto: 'tcp', ...fwd, ...io.ttl(flow.from, flow.src), reply: false, ack: true, seq: 1 + s0 + rq, ackno: 1 + g0 + upto });
  let got = 0;
  if (rs > 0) {
    const mss = io.mss(rv), first = Math.min(mss, rs + TS_OPT);
    const d = io.bulk(flow.to, { ...rv, reply: true, seq: 1 + g0, ackno: 1 + s0 + rq, data: { kind: 'http', text: flow.rsp, off: 0 } }, first);
    if (!d.ok) return { ok: false, reason: d.reason, failDev: d.dev, phase: 'data' };
    // PMTUD 把第一個區段改小了：之後的區段都照這個大小
    const per = (d.mss < first ? d.mss : mss) - TS_OPT;
    got = d.mss - TS_OPT;
    let n = 1;
    while (got < rs && n < HTTP_SEGS) {
      if (n % 2 === 0) ack(got);
      const k = Math.min(per, rs - got);
      const f = io.send(flow.to, { proto: 'tcp', ...rv, ...io.ttl(flow.to, rv.src), reply: true, ack: true, df: true, seq: 1 + g0 + got, ackno: 1 + s0 + rq, data: { kind: 'http', text: flow.rsp, off: got }, len: io.hdr + 20 + TS_OPT + k });
      if (!f.ok || f.dev !== flow.from) return { ok: false, reason: '回應的資料送不過來：' + (f.ok ? `被送到 ${io.name(f.dev)}` : f.reason), failDev: f.dev, phase: 'data' };
      got += k; n++;
    }
    ack(got);
  }
  const sent = s0 + rq, all = g0 + got, peerFirst = /\r\nconnection:\s*close\r\n/i.test(flow.rsp.split('\r\n\r\n')[0] + '\r\n');
  if (!flow.open || peerFirst) io.close(sent, all, peerFirst, rv);
  return { ok: true, sent, got: all, closed: !flow.open || peerFirst, back: rv };
}

/** IPv4 的 httpConv：路上的 NAT、防火牆照這條連線（cid）的紀錄放行；flow 另外帶 cid、clamp（建立連線時路上的設備改過的 MSS） */
export function httpExchange(state, fromId, flow) {
  if (typeof flow.dst === 'bigint') return httpExchange6(state, fromId, flow);
  const ctx = { ct: liveSessions(state), log: [], hops: [], l3: [], mid: true, cid: flow.cid };
  const me = state.devices[fromId], peer = state.devices[flow.to], c = flow.clamp || {};
  const io = {
    hdr: 20,
    name: (id) => (state.devices[id] || {}).name || id,
    send: (dev, pkt) => forward(state, ctx, dev, pkt),
    ttl: (dev, src) => ({ ttl: initTtl(state.devices[dev], src, 'tcp') }),
    mss: (rv) => {
      const myIf = me.ifaces.find((i) => i.rt && i.rt.ip === flow.src), peerIf = peer.ifaces.find((i) => i.rt && i.rt.ip === rv.src);
      return Math.min(ipMtu(state, me, myIf) - 40, ipMtu(state, peer, peerIf) - 40, c.both ?? Infinity, c.down ?? Infinity);
    },
    bulk: (from, seg, mss) => bulkSend(state, ctx, { from, seg }, mss),
    close: (sent, got, peerFirst, rv) => closeFlow(state, flow.cid, { from: fromId, to: flow.to, src: flow.src, sport: flow.sport, dst: flow.dst, dport: flow.dport, sent, got, peerFirst, back: rv }),
  };
  const r = httpConv(io, { ...flow, from: fromId });
  return { ...r, log: ctx.log, hops: ctx.hops, l3: ctx.l3 };
}

/**
 * TFTP 的要求到了伺服器之後（engine/sim/tftp.js）：伺服器從新的埠送第一個封包給用戶端，用戶端再回到那個新的埠。兩個都是真的封包：
 * 對路上的設備來說，伺服器送來的是另一條 UDP 連線的第一個封包（不是要求的回覆）—— 有狀態的設備要看得懂 TFTP 才認得（ctx.rel）
 */
function tftpRun(state, ctx, { spec, pkt, rv, resp, fromId, srcIp }) {
  const src = state.devices[fromId], q = pkt.data && pkt.data.kind === 'tftp' ? pkt.data : null;
  const plan = tftpPlan(state, resp, `${rv.dst}:${rv.dport}`, q, spec.tftp ? spec.tftp(resp) : null), Y = plan.port;
  const ctl = Object.fromEntries(Object.entries(ctx.ct).map(([k, l]) => [k, l.filter((x) => x.proto === 'udp').pop()]));
  const c2 = { ct: ctx.ct, log: ctx.log, hops: [], l3: [], cid: null, vrf: '', vrfDev: null, rel: { tftp: true, rev: true, ctl } };
  // 動畫與吞吐量照「要求往伺服器、資料往用戶端」看：伺服器送出的算回程
  const fin = (r) => { ctx.hops.push(...c2.hops.map((h) => ({ ...h, reply: !h.reply, ...(h.port === rv.dport ? { port: Y } : {}) }))); return { responder: resp.id, srcIp, seenSrc: rv.dst, tftp: { port: Y, op: plan.first.data.op }, ...r }; };
  const deep = ctx.isp ? ctx.isp.hops.length + 1 : 0;
  const mk = (p) => ({ proto: 'udp', data: p.data, len: 28 + p.pay });
  const one = { ...mk(plan.first), src: rv.src, dst: rv.dst, sport: Y, dport: rv.dport, ttl: initTtl(resp, rv.src, 'udp') - deep, reply: false, toSock: true };
  ctx.log.push({ dev: resp.id, kind: 'rx', text: `收到 TFTP 的要求。${resp.name} 替這次傳輸另外開一個新的埠 ${Y}（不是從 69 回），送出 ${tftpText(plan.first.data)}：${fmtIp(one.src)}:${Y} → ${fmtIp(one.dst)}:${one.dport}` });
  const a = forward(state, c2, resp.id, one);
  if (!a.ok || a.dev !== fromId) {
    const why = a.ok ? `被送到 ${state.devices[a.dev].name}，不是 ${src.name}` : a.reason;
    return fin({ ok: false, delivered: true, phase: 'data', failDev: a.dev, reason: `要求到了 ${resp.name} 的 UDP 69，但是它從新的埠 ${Y} 送回來的封包到不了 ${src.name}：${why}` });
  }
  if (plan.nak) {
    ctx.log.push({ dev: fromId, kind: 'info', text: `收到 ${tftpText(plan.first.data)}` });
    return fin({ ok: true, nak: plan.nak });
  }
  const two = { ...mk(plan.second), src: one.dst, dst: one.src, sport: one.dport, dport: one.sport, ttl: initTtl(src, null, 'udp'), reply: true, toSock: true };
  ctx.log.push({ dev: fromId, kind: 'tx', text: `收到 ${tftpText(plan.first.data)}，送出 ${tftpText(plan.second.data)} 到 ${fmtIp(two.dst)}:${two.dport}（伺服器的新埠）` });
  const b = forward(state, c2, fromId, two);
  if (!b.ok || b.dev !== resp.id) {
    if (plan.whole) { ctx.log.push({ dev: fromId, kind: 'ok', text: '檔案只有一塊：用戶端已經收完了，最後的確認沒有送到，只有伺服器不知道' }); return fin({ ok: true }); }
    const why = b.ok ? `被送到 ${state.devices[b.dev].name}，不是 ${resp.name}` : b.reason;
    return fin({ ok: false, delivered: true, mid: true, phase: 'data', failDev: b.dev, reason: `${resp.name} 收下要求之後改用新的埠 ${Y}，${src.name} 送往那個埠的${plan.put ? '資料' : '確認'}到不了：${why}` });
  }
  ctx.log.push({ dev: resp.id, kind: 'ok', text: `${resp.name} 收到${plan.put ? '第一塊資料' : '確認'}：TFTP 的傳輸走得通（用戶端的埠 ${two.sport} ↔ 伺服器的新埠 ${Y}）` });
  return fin({ ok: true });
}

/** 訪客入口：還沒同意的 Wi-Fi 用戶端只能連入口網頁與認證前允許的位址 */
import { portalGate } from '../portal.js';
function transactInner(state, fromId, spec) {
  // vsLater：負載平衡器沒有成員可以接 TCP 連線時，原因等它交握完、回 RST 的那一步才寫進追蹤紀錄
  // retx：這是重送的 SYN（connect 卡住時 Linux 照 1、3、7… 秒重送，engine/connjob.js）—— 路上有連線紀錄的設備不會多一筆
  const ctx = { ct: {}, log: [], hops: [], l3: [], cid: spec.keep || null, vrf: spec.vrf || '', vrfDev: fromId, vsLater: spec.proto === 'tcp', ...(spec.retx ? { retx: true } : {}), ...(spec.rel ? { rel: spec.rel } : {}) };
  const src = state.devices[fromId];
  // sport / srcIp：TCP / UDP 沒有成功的時候也回傳用了哪個來源位址與來源埠（重送的 SYN、tftp 重送的要求要用同一個埠）
  const done = (r) => ({ ...(ctx.sport != null ? { sport: ctx.sport, srcIp: ctx.srcIp } : {}), ...r, log: ctx.log, hops: ctx.hops, l3: ctx.l3, ...(ctx.deep ? { deep: ctx.deep } : {}), ...(ctx.wfBlock ? { wfBlock: ctx.wfBlock } : {}), ...(ctx.l7 ? { l7: true } : {}), ...(ctx.dnsf ? { dnsf: ctx.dnsf } : {}), ...(ctx.mailTag ? { mailTag: ctx.mailTag } : {}), ...(ctx.utm ? { utm: ctx.utm } : {}), ...(ctx.isp ? { isp: ctx.isp } : {}), ...(ctx.rttl != null ? { rttl: ctx.rttl } : {}) });
  let srcIp = spec.srcIp;
  if (srcIp == null) {
    if (isLocal(src, spec.dst, spec.vrf || '') || ((spec.dst >>> 24) === 127 && src.kind !== 'internet')) {
      // 送給自己的封包（自己的位址或 127.0.0.0/8）走 lo：一樣要過 OUTPUT（-o lo）再過 INPUT（-i lo），回應也是
      const lo = hasNf(src) ? loopNf(state, src, spec, ctx) : null;
      if (lo) return done(lo);
      ctx.log.push({ dev: fromId, kind: 'ok', text: `${fmtIp(spec.dst)} 就是自己，本機迴路成功` });
      return done({ ok: true, responder: fromId });
    }
    const t = src.rt.tunnels.find((x) => x.up && x.vip != null && selMatch(x.remote, spec.dst) && !(x.exclude && selMatch(x.exclude, spec.dst)));
    const r0 = t ? null : lookupRoute(src, spec.dst, undefined, spec.vrf || '', true), r = r0 && r0.null0 ? null : r0;
    if (!t && !r) {
      const reason = state.rt.off[fromId] ? (state.rt.offWhy || {})[fromId] || `${src.name} 沒有電`
        : r0 ? `${src.name}：往 ${fmtIp(spec.dst)} 最符合的路由是 ${fmtIp(r0.net)}/${r0.bits} → Null0（${r0.type === 'S' ? '靜態的丟棄路由' : '彙總自動產生的丟棄路由：彙總的範圍裡沒有這個位址更明確的路'}），封包直接丟掉`
          : noRouteReason(state, src, spec.dst);
      ctx.log.push({ dev: fromId, kind: 'drop', text: reason });
      return done({ ok: false, reason, failDev: fromId, phase: 'request', failCode: 'N' });
    }
    // VPNv4 的路由出口是骨幹的介面：來源用這個 VRF 自己的介面位址（對面的客戶才回得來）
    const own = !t && r.mpls && spec.vrf ? src.ifaces.find((i) => vrfOf(i) === spec.vrf && i.rt && i.rt.ip != null && i.rt.link) : null;
    srcIp = t ? t.vip : (own || r.iface).rt.ip;
  }
  const gate = portalGate(state, src, spec);
  if (gate) {
    ctx.log.push({ dev: fromId, kind: 'drop', text: gate.reason });
    return done({ ok: false, reason: gate.reason, failDev: fromId, phase: 'request', portal: gate.redirect ?? true });
  }
  const id = 1000 + (pktSeq++ % 20000);
  const icmp = spec.proto === 'icmp';
  const sp = icmp ? (spec.nm && spec.sport ? spec.sport : id) : spec.sport ?? ephPort(src, id); // ICMP 沒有埠，這裡放的是識別碼（nmap 的探測自己給）
  // 從網際網路上的用戶端連進來：到業者的閘道之前，已經在骨幹裡走了幾站
  const far = src.kind === 'internet' && !src.ifaces.some((i) => i.rt && i.rt.ip === srcIp) ? ispPath(src, srcIp, spec.dst).hops.length + 1 : 0;
  const pkt = { proto: spec.proto, src: srcIp, dst: spec.dst, sport: sp, dport: icmp ? 0 : spec.dport, ttl: spec.ttl || initTtl(src, srcIp, ttlKind(spec.proto)) - far, reply: false, data: spec.data || null, ...(spec.size ? { len: +spec.size } : {}), ...(spec.df ? { df: true } : {}), ...(spec.host ? { host: spec.host } : {}), ...(spec.qname ? { qname: spec.qname } : {}), ...(spec.attack ? { attack: spec.attack } : {}), ...(spec.mail ? { mail: spec.mail } : {}), ...(spec.flood ? { flood: true } : {}), ...(spec.ecmp ? { ecmp: spec.ecmp } : {}), ...(spec.oif ? { oif: spec.oif } : {}), ...(spec.retx && spec.proto === 'tcp' ? { retx: +spec.retx } : {}), ...(icmp && spec.icmpSeq != null ? { icmpId: spec.icmpId, icmpSeq: spec.icmpSeq, icmpT: state.clock || 0 } : {}),
    ...(spec.nm ? { nm: spec.nm } : {}), ...(spec.rawEth ? { rawEth: true } : {}), ...(spec.tcpAck && spec.proto === 'tcp' ? { ack: true, lone: true } : {}), ...(icmp && spec.icmpType ? { icmp: spec.icmpType } : {}),
    // nmap -O 的探測：TCP 標頭照給的組（th：序號、確認號、旗標、視窗、緊急指標、保留位元、選項）—— 沒有 SYN 的不屬於任何連線（lone），有 ACK 的 ACL 的 established 比對得到；
    // ICMP Echo 照給的 code、識別碼、序號、資料長度與 TOS（ih）；U1 是送到關著的 UDP 埠的那一個（u1）
    ...(spec.th ? { th: spec.th, ...(spec.th.flags & TH.SYN ? {} : { lone: true }), ...(spec.th.flags & TH.ACK ? { ack: true } : {}) } : {}), ...(spec.ih ? { ih: spec.ih } : {}), ...(spec.u1 ? { u1: true } : {}),
    ...(spec.ipid != null ? { ipid: spec.ipid } : {}), ...(spec.tos != null ? { tos: spec.tos } : {}) };
  if (spec.proto === 'tcp' || spec.proto === 'udp') { ctx.sport = sp; ctx.srcIp = srcIp; }
  // Linux 主機的 ping 與 UDP：socket 的 IP_MTU_DISCOVER（預設 want，ping -M do / dont / probe）決定設不設 DF、要不要照記下來的路徑 MTU 先切（engine/pmtu4.js）
  // 關卡目標的檢查（spec.obj）與引擎內部的控制流量（quiet）：不記、也不看路徑 MTU —— 照「已經收斂」的樣子判斷（路由器替它切），不會因為檢查留下快取
  const nopm = ctx.nopm = !!spec.obj || QUIET;
  const sockMode = !nopm && src.kind === 'host' && !spec.nm && !spec.rawEth && ((icmp && !spec.icmpType) || spec.proto === 'udp') ? spec.pmtu || (spec.df ? 'do' : 'want') : null;
  let curMtu = null;
  if (sockMode) {
    const rt = lookupRoute(src, spec.dst, undefined, spec.vrf || ''), im = rt && rt.iface ? ipMtu(state, src, rt.iface) : 1500;
    const plan = pmtu4Plan(state, src, spec.dst, ipLen(pkt), im, sockMode);
    curMtu = Math.min(im, plan.tooBig || plan.fragMtu || im);
    if (plan.tooBig && plan.tooBig < im) {
      const reason = `往 ${fmtIp(spec.dst)} 的路徑 MTU 是 ${plan.tooBig}（之前收到「需要分段」記下的）：${ipLen(pkt)} 位元組的封包又設了 DF（ping -M do），在本機就送不出去（EMSGSIZE）`;
      ctx.log.push({ dev: fromId, kind: 'drop', text: reason });
      return done({ ok: false, reason, failDev: fromId, phase: 'request', dfLocal: plan.tooBig });
    }
    pkt.df = !!plan.df; // false：socket 決定不設 DF（擷取裡的 Echo request 也就沒有 DF）
    if (plan.fragMtu) pkt.fragMtu = plan.fragMtu;
  }
  ctx.log.push({ dev: fromId, kind: 'tx', text: `${pkt.retx ? `等了 ${SYN_RTO[pkt.retx - 1] || 64} 秒沒有回答，重送` : '送出'} ${pktDesc(pkt)}` });
  const a = forward(state, ctx, fromId, pkt);
  if (!a.ok && a.local) return done({ ok: false, reason: a.reason, failDev: fromId, phase: 'request', dfLocal: a.mtu });
  // 自己的 iptables 擋下了要送出去的封包（OUTPUT）：DROP 是送出的程式馬上拿到 EPERM；REJECT 是核心回給自己的 ICMP 錯誤或 RST
  if (!a.ok && a.eperm) return done({ ok: false, reason: a.reason, failDev: fromId, phase: 'request', eperm: true });
  if (!a.ok && a.selfRej) return done(selfReject(a, srcIp, fromId));
  // 對方的 iptables 用 REJECT 拒絕：它的核心回 ICMP Destination Unreachable（照 --reject-with 的種類）或 TCP RST。那也是真的封包，要回得來才知道
  if (!a.ok && a.fwRej) {
    const res = { ok: false, reason: a.reason, failDev: a.dev, phase: 'request', responder: a.dev, fwRej: a.fwRej };
    if (a.fwRej === 'tcp-reset' && pkt.proto === 'tcp') {
      const who = state.devices[a.dev];
      // nf_send_reset：照探測的旗標組 RST（有 ACK 的回只有 RST、序號是它的確認號；其他的回 RST, ACK），設 DF、IP ID 0
      const rr = pkt.th ? rejectReset(pkt.th) : null;
      const rst = { proto: 'tcp', src: pkt.dst, dst: pkt.src, sport: pkt.dport, dport: pkt.sport, ttl: initTtl(who, pkt.dst, 'tcp'), reply: true, rst: true, ...(pkt.lone || (rr && !(rr.flags & TH.ACK)) ? { rstOnly: true } : {}), ...(pkt.nm ? { nm: pkt.nm } : {}),
        ...(rr ? { th: rr, df: true, ipid: 0, len: 40 } : {}) };
      ctx.log.push({ dev: a.dev, kind: 'rx', text: `REJECT --reject-with tcp-reset：${who.name} 的核心回覆 ${pktDesc(rst)}` });
      const b = forward(state, ctx, a.dev, rst);
      if (b.ok && b.dev === fromId) { res.rst = true; ctx.rttl = rst.ttl; if (rr) res.os = { df: true, id: 0, ttl: rst.ttl, th: rr }; ctx.log.push({ dev: fromId, kind: 'drop', text: `收到 ${fmtIp(spec.dst)} 的 RST：連線被拒絕 (Connection refused)` }); }
      else { res.phase = 'reply'; res.failDev = b.dev; res.rstLost = true; res.reason += `。它回的 RST 沒有回到 ${src.name}：${b.ok ? `被送到 ${state.devices[b.dev].name}` : b.reason}`; }
      return done(res);
    }
    const code = REJECT_CODE[a.fwRej] || 'U';
    const back = icmpBack(state, ctx, { at: a.dev, unreach: code, vrf: a.vrf, srcIp: pkt.dst, pkt: { ...pkt } }, fromId);
    if (back.ok) { res.unr = { code, from: back.srcIp, dev: a.dev, rttl: back.ttl, ...(back.os ? { os: back.os } : {}) }; if (code === 'U' && pkt.proto === 'udp') res.closed = true; }
    else res.reason += `；它回的 ICMP Destination Unreachable 送不回來（${back.reason}）`;
    return done(res);
  }
  if (!a.ok && a.ptb) {
    // 路由器回報「需要分段」：ping -f 會直接顯示這個訊息
    const back = icmpBack(state, ctx, a.ptb, fromId);
    // Linux 的核心收到之後替那個目的地記一筆路徑 MTU（不管是哪一種 socket 送的）
    const learned = back.ok && !nopm ? pmtu4Learn(state, src, spec.dst, a.ptb.mtu, curMtu ?? ipLen(pkt)) : null;
    if (learned) ctx.log.push({ dev: fromId, kind: 'info', text: `${src.name} 的核心記下往 ${fmtIp(spec.dst)} 的路徑 MTU 是 ${learned.mtu}${learned.lock ? '（比 552 小：照 552 記，而且鎖住 —— 之後不再設 DF）' : ''}，600 秒後過期（ip route get ${fmtIp(spec.dst)} 看得到）：之後比它大的封包${sockMode === 'do' ? '在本機就送不出去' : '先照它切好再送'}` });
    const who = state.devices[a.ptb.at].name;
    if (back.ok) return done({ ok: false, reason: `${who} 回報 ICMP「需要分段，但設定了 DF」：往下一段的 MTU 只有 ${a.ptb.mtu}`, failDev: a.dev, phase: 'request', ptb: { mtu: a.ptb.mtu, from: back.srcIp, dev: a.ptb.at, rttl: back.ttl } });
    if (back.muted) return done({ ok: false, reason: a.reason.includes('ip unreachables') ? a.reason : `${a.reason}。${back.reason}`, failDev: a.dev, phase: 'request' });
    return done({ ok: false, reason: `${a.reason}；它回報的 ICMP「需要分段」也送不回來（${back.reason}）`, failDev: back.failDev || a.dev, phase: 'request' });
  }
  // traceroute 的探測封包：spec.probe 是這一站的第幾個（0 起）。IOS 的 ICMP unreachable 有速率限制（ip icmp rate-limit unreachable，預設 500 毫秒一個）：
  // 第一個探測的回答一到，traceroute 馬上送第二個 —— 它就得不到回答（等 3 秒逾時之後送的第三個又有了）：熟悉的「1 msec * 1 msec」。Time Exceeded 不受這個限制
  // spec.icmpGate（nmap -sU）：送的人自己記著對方的 ICMP 速率限制（Linux 每秒一個、可以累積 6 個；IOS 500 毫秒一個），回傳原因就是這一個不回
  const limited = (id) => {
    const d = state.devices[id];
    if (spec.icmpGate) { const why = spec.icmpGate(d); if (why) ctx.log.push({ dev: id, kind: 'info', text: why }); return !!why; }
    if (spec.probe !== 1 || !(d.kind === 'router' || d.kind === 'l3switch' || d.kind === 'mswitch')) return false;
    ctx.log.push({ dev: id, kind: 'info', text: `${d.name} 的 ICMP unreachable 有速率限制（500 毫秒一個）：緊接著的這一個不回` });
    return true;
  };
  // TTL 在某一台路由器減到 0：它丟掉封包，回 ICMP Time Exceeded（來源位址是封包進來的那個介面）
  if (!a.ok && a.ttlx) {
    const x = a.ttlx, who = state.devices[x.at];
    const res = { ok: false, reason: a.reason, failDev: a.dev, phase: 'request', ttlx: true };
    if (x.ip == null) { res.noIp = true; res.reason += `。${who.name} 收到封包的那個介面沒有 IP 位址，回不了 ICMP Time Exceeded`; }
    else {
      const back = icmpBack(state, ctx, { ...x, timex: true, srcIp: x.ip }, fromId);
      if (back.ok) res.unr = { code: 'T', from: back.srcIp, dev: x.at, rttl: back.ttl };
      else res.reason += `；${who.name} 回報的 ICMP Time Exceeded 也送不回來（${back.reason}）`;
    }
    return done(res);
  }
  // 目的地在網際網路上（不是業者的閘道自己）：到了業者的閘道之後，骨幹裡還有幾站。TTL 不夠走完的話，停在其中一站
  const net = a.ok || a.closed ? state.devices[a.dev] : null;
  if (net && net.kind === 'internet' && !net.ifaces.some((i) => i.rt && i.rt.ip === pkt.dst)) {
    ctx.isp = ispPath(net, pkt.dst, pkt.src);
    const list = [ctx.isp.edge, ...ctx.isp.hops].filter((x, k) => k > 0 || x != null);
    if (pkt.ttl <= list.length) {
      const at = list[pkt.ttl - 1], edge = pkt.ttl === 1 && ctx.isp.edge != null;
      const res = { ok: false, failDev: a.dev, phase: 'request', ttlx: true, ispHop: true, ispIdx: pkt.ttl - 1, reason: `TTL 用完了：封包停在${edge ? `業者的閘道（${net.name}）` : '業者骨幹裡的一台路由器'}，還沒到 ${fmtIp(pkt.dst)}` };
      if (at == null) {
        res.reason += '。這一站不回應 traceroute（骨幹的路由器常常不回 ICMP Time Exceeded，不代表不通）';
        ctx.log.push({ dev: a.dev, kind: 'drop', text: res.reason });
        return done(res);
      }
      ctx.log.push({ dev: a.dev, kind: 'drop', text: res.reason });
      // 骨幹裡第幾站回的：它的 Time Exceeded（一開始 255）回到業者的閘道時已經少了這麼多
      const deep = pkt.ttl - (ctx.isp.edge != null ? 1 : 0);
      const back = icmpBack(state, ctx, { at: a.dev, timex: true, srcIp: at, ttl: 255 - deep, ...(edge ? {} : { name: '業者骨幹裡的路由器' }), pkt: { ...pkt, ttl: 1 } }, fromId);
      if (back.ok) res.unr = { code: 'T', from: at, dev: a.dev, isp: true, rttl: back.ttl };
      else res.reason += `；它回報的 ICMP Time Exceeded 送不回來（${back.reason}）`;
      return done(res);
    }
  }
  // 到了目的地，但那個埠沒有程式在聽：TCP 是對方回 RST；UDP 是對方回 ICMP Port Unreachable（type 3 code 3）—— traceroute 靠它知道到了
  if (!a.ok && a.closed) {
    const res = { ok: false, reason: a.reason, failDev: a.dev, phase: 'request', closed: true };
    if (pkt.proto === 'udp') {
      // 封包進來的那個介面設了 no ip unreachables（NX-OS 是 no ip port-unreachable）：不回 Port Unreachable，送的人只能等到逾時
      if (portUnreachMuted(state.devices[a.dev], a.rxIf)) {
        res.muted = true;
        const note = `${mutedWhy(state.devices[a.dev], a.rxIf, true)}：不回 ICMP Port Unreachable，${src.name} 什麼都收不到，只能等到逾時`;
        ctx.log.push({ dev: a.dev, kind: 'info', text: note });
        res.reason += '。' + note;
      } else if (limited(a.dev)) res.limited = true;
      else {
        // 網際網路上的主機（Linux，一開始 64）回的：回到業者的閘道時已經過了骨幹裡的那幾站
        const back = icmpBack(state, ctx, { at: a.dev, unreach: 'U', vrf: a.vrf, srcIp: pkt.dst, ...(ctx.isp ? { ttl: initTtl(net, pkt.dst, 'err') - ctx.isp.hops.length - 1 } : {}), pkt: { ...pkt } }, fromId);
        if (back.ok) res.unr = { code: 'U', from: back.srcIp, dev: a.dev, rttl: back.ttl, ...(back.os ? { os: back.os } : {}) };
      }
    } else if (pkt.proto === 'tcp' && pkt.th) {
      Object.assign(res, osAnswer(state, ctx, { spec, pkt, dev: a.dev, fromId, src, srcIp, open: false }));
      if (!res.os) delete res.closed;
    } else if (pkt.proto === 'tcp') {
      // RST 是真的封包：對方的核心回 RST, ACK，沿著回程的路走回來 —— 路上的 ACL（established 比對得到）、NAT、防火牆的連線表照樣算。
      // 回得來，用戶端才知道「被拒絕」（Connection refused）；回不來的話它什麼都沒收到，只能一直重送 SYN 到逾時
      const who = state.devices[a.dev];
      const rst = { proto: 'tcp', src: pkt.dst, dst: pkt.src, sport: pkt.dport, dport: pkt.sport, ttl: initTtl(who, pkt.dst, 'tcp') - (ctx.isp ? ctx.isp.hops.length + 1 : 0), reply: true, rst: true, ...(pkt.lone ? { rstOnly: true } : {}), ...(pkt.nm ? { nm: pkt.nm } : {}) };
      ctx.log.push({ dev: a.dev, kind: 'rx', text: `那個埠不接受連線，回覆 ${pktDesc(rst)}：重設這條連線` });
      const b = forward(state, ctx, a.dev, rst);
      if (b.ok && b.dev === fromId && rst.src === spec.dst) {
        res.rst = true;
        res.responder = a.dev;
        ctx.rttl = rst.ttl;
        ctx.log.push({ dev: fromId, kind: 'drop', text: `收到 ${fmtIp(spec.dst)} 的 RST：連線被拒絕 (Connection refused)。封包到得了那一台，只是那個埠不接受連線` });
      } else {
        // 用戶端沒有收到 RST：不知道被拒絕
        const lost = !b.ok ? b.reason : b.dev !== fromId ? `被送到 ${state.devices[b.dev].name}，不是 ${src.name}` : `來源是 ${fmtIp(rst.src)}，不是當初連的 ${fmtIp(spec.dst)}（回程沒有經過做 NAT 的那台設備），${src.name} 不認得`;
        if (b.ok) ctx.log.push({ dev: b.dev, kind: 'drop', text: `RST ${lost}` });
        delete res.closed;
        Object.assign(res, { phase: 'reply', failDev: b.dev, responder: a.dev, rstLost: true, reason: `${a.reason.replace(/（連線被拒絕）$/, '')}，它回了 RST，但是 RST 沒有回到 ${src.name}：${lost}。${src.name} 什麼都沒收到，只能等到逾時` });
      }
    }
    return done(res);
  }
  if (!a.ok) {
    let reason = a.reason;
    const v = src.rt.vpn;
    if (v && !v.up && v.why && isPrivate(spec.dst) && src.vpnClient && a.dev !== fromId) {
      reason = `${src.name} 的 VPN 沒有連上（${v.why}），所以封包沒有走加密通道`;
      ctx.log.push({ dev: fromId, kind: 'drop', text: reason });
    }
    // silent：被第二層的設備默默丟掉，沒有任何回應；failCode：為什麼丟掉（'A' ACL、'H' 問不到下一站的 MAC、'N' 沒有路由）；reset：TCP 連線建立之後馬上被對方重設
    const fc = dropCode(a.reason);
    const res = { ok: false, reason, failDev: a.dev, phase: 'request', ...(a.l2 ? { silent: true } : {}), ...(fc ? { failCode: fc } : {}), ...(a.reset ? { reset: true } : {}) };
    // 負載平衡器是 full proxy：先和用戶端完成三向交握，才挑成員；沒有成員可以用，就把剛建立的連線重設。SYN-ACK、ACK、RST 都是真的封包：
    // RST 回得來，用戶端看到的是 Connection reset by peer；SYN-ACK 或 RST 在回程被丟掉，它只能等到逾時
    if (a.reset && pkt.proto === 'tcp' && state.devices[a.dev].kind === 'lb') {
      const lb = state.devices[a.dev], view = { src: pkt.dst, dst: pkt.src, sport: pkt.dport, dport: pkt.sport }, t0 = initTtl(lb, view.src, 'tcp');
      const lost = (what, f, phase) => {
        const why = !f.ok ? f.reason : f.dev !== fromId ? `被送到 ${state.devices[f.dev].name}，不是 ${src.name}` : `來源不是當初連的 ${fmtIp(spec.dst)}，${src.name} 不認得`;
        delete res.reset;
        Object.assign(res, { phase, failDev: f.dev, responder: a.dev, rstLost: true, ...(what === 'SYN-ACK' ? { saLost: true } : {}), reason: `${a.reason}。但是 ${lb.name} 回的 ${what} 沒有回到 ${src.name}：${why}。${src.name} 什麼都沒收到，只能等到逾時` });
      };
      const sa = { proto: 'tcp', ...view, ttl: t0, reply: true, ...(spec.retxBack ? { retx: true } : {}) };
      ctx.log.push({ dev: a.dev, kind: 'rx', text: `${lb.name} 先收下連線（還沒挑成員），回覆 ${pktDesc(sa)}` });
      const b = forward(state, ctx, a.dev, sa);
      if (!(b.ok && b.dev === fromId && sa.src === spec.dst)) { lost('SYN-ACK', b, 'reply'); return done(res); }
      const ack = { proto: 'tcp', src: srcIp, dst: spec.dst, sport: sp, dport: spec.dport, ttl: initTtl(src, null, 'tcp'), reply: false, ack: true };
      ctx.log.push({ dev: fromId, kind: 'tx', text: `收到 SYN-ACK，送出 ${pktDesc(ack)}（三向交握的第三步）` });
      ctx.vsHold = true;
      const c = forward(state, ctx, fromId, ack);
      delete ctx.vsHold;
      if (!(c.held && c.dev === a.dev)) {
        delete res.reset;
        Object.assign(res, { phase: 'ack', failDev: c.dev, responder: a.dev, reason: '三向交握的最後一步 (ACK) 沒有送達：' + c.reason });
        return done(res);
      }
      const rst = { proto: 'tcp', ...view, ttl: t0, reply: true, rst: true, seq: 1, ackno: 1 };
      ctx.log.push({ dev: a.dev, kind: 'drop', text: a.reason });
      ctx.log.push({ dev: a.dev, kind: 'rx', text: `三向交握已經完成，${lb.name} 把這條連線重設：回覆 ${pktDesc(rst)}` });
      const d = forward(state, ctx, a.dev, rst);
      if (!(d.ok && d.dev === fromId && rst.src === spec.dst)) { lost('RST', d, 'reply'); return done(res); }
      res.responder = a.dev;
      ctx.rttl = rst.ttl;
      ctx.log.push({ dev: fromId, kind: 'drop', text: `收到 ${fmtIp(spec.dst)} 的 RST：連線剛建立就被重設 (Connection reset by peer)` });
      return done(res);
    }
    // 路由器丟掉轉送中的封包時回的 ICMP Destination Unreachable：真的送回來了，來源才會知道（ping 的 U、Destination Host Unreachable）
    const un = unreachWould(state, fromId, { ...res, l3: ctx.l3, rxIf: a.rxIf, null0: a.null0 });
    if (un && un.muted) {
      // 介面上的 no ip unreachables（NX-OS 的介面預設就是這樣）：路由器照樣丟掉封包，只是不告訴來源 —— ping 看到的是逾時，TCP 要等到重送的次數用完
      res.muted = true;
      const note = `${mutedWhy(state.devices[un.dev], un.muted)}：不回 ICMP Destination Unreachable，${src.name} 什麼都收不到，只能等到逾時`;
      ctx.log.push({ dev: un.dev, kind: 'info', text: note });
      res.reason += '。' + note;
    } else if (un && limited(un.dev)) res.limited = true;
    else if (un) {
      const back = icmpBack(state, ctx, { at: un.dev, unreach: un.code, vrf: a.vrf, pkt: { ...pkt } }, fromId);
      if (back.ok) res.unr = { code: un.code, from: back.srcIp, dev: un.dev, rttl: back.ttl };
    }
    return done(res);
  }

  const rv = { src: pkt.dst, dst: pkt.src, sport: pkt.dport, dport: pkt.sport }; // 回應方看到的這條連線（rp 送出去之後會被 NAT 改掉）
  const resp = state.devices[a.dev];
  // 目的地是網際網路上的主機（不是業者的閘道自己）：業者的骨幹裡還有幾站，回應回到業者的閘道時 TTL 已經少了這麼多
  if (resp.kind === 'internet' && !resp.ifaces.some((i) => i.rt && i.rt.ip === rv.src)) ctx.isp = ispPath(resp, rv.src, rv.dst);
  // nmap -O 的探測：回什麼由那台設備的 TCP/IP 堆疊決定
  if (pkt.th || pkt.ih) return done(osAnswer(state, ctx, { spec, pkt, dev: a.dev, fromId, src, srcIp, open: true }));
  // ACK 探測（nmap 的 -PA、-sA）：對方沒有這條連線，不管那個埠有沒有程式在聽，核心都回 RST（只有 RST，序號是探測的確認號）
  if (pkt.lone) {
    const rst = { proto: 'tcp', ...rv, ttl: initTtl(resp, rv.src, 'tcp') - (ctx.isp ? ctx.isp.hops.length + 1 : 0), reply: true, rst: true, rstOnly: true, ...(pkt.nm ? { nm: pkt.nm } : {}) };
    ctx.log.push({ dev: a.dev, kind: 'rx', text: `沒有這條連線（只有 ACK 的封包），回覆 ${pktDesc(rst)}` });
    const b = forward(state, ctx, a.dev, rst);
    if (b.ok && b.dev === fromId && rst.src === spec.dst) { ctx.rttl = rst.ttl; return done({ ok: false, rst: true, unfiltered: true, responder: a.dev, phase: 'request', reason: `${resp.name} 回了 RST：封包到得了（沒有被過濾）` }); }
    return done({ ok: false, phase: 'reply', failDev: b.dev, responder: a.dev, rstLost: true, reason: `${resp.name} 回的 RST 沒有回到 ${src.name}：${b.ok ? `被送到 ${state.devices[b.dev].name}` : b.reason}` });
  }
  // mute 也可以是函式：(收到的設備, 封包) => 不回的原因（字串）或 false（照樣回）
  const mute = typeof spec.mute === 'function' ? spec.mute(resp, pkt) : spec.mute;
  if (mute && spec.proto !== 'tcp') {
    const why = typeof mute === 'string' ? mute : `${resp.name} 收到了，但是那個程式不回這種內容`;
    ctx.log.push({ dev: a.dev, kind: 'info', text: why });
    return done({ ok: false, delivered: true, silentApp: true, responder: a.dev, phase: 'reply', reason: why });
  }
  // TFTP：伺服器收下 UDP 69 的要求之後，從新的埠回來
  if (pkt.proto === 'udp' && pkt.dport === 69 && !spec.serve && !spec.nm && !(pkt.data && pkt.data.kind === 'raw')) return done(tftpRun(state, ctx, { spec, pkt, rv, resp, fromId, srcIp }));
  // UDP 伺服器真的回的內容（spec.serve(收到的設備, 封包)，engine/udpsrv.js）：{ silent: 原因 } 不回；{ d } 從同一個埠回；{ d, sport } 從另一個埠回（tftpd 的子程序）
  const served = spec.serve && spec.proto === 'udp' ? spec.serve(resp, pkt) : null;
  if (served && served.silent) {
    ctx.log.push({ dev: a.dev, kind: 'info', text: served.silent });
    return done({ ok: false, delivered: true, silentApp: true, responder: a.dev, phase: 'reply', reason: served.silent });
  }
  const rp = { proto: pkt.proto, ...rv, ...(served ? { sport: served.sport ?? rv.sport, len: 28 + served.d.length, data: { kind: 'raw', b: served.d, ...(served.dis ? { dis: served.dis } : {}) } } : {}), ttl: initTtl(resp, rv.src, ttlKind(pkt.proto)) - (ctx.isp ? ctx.isp.hops.length + 1 : 0), reply: true, ...(icmp && spec.size ? { len: +spec.size } : {}), ...(spec.retxBack && spec.proto === 'tcp' ? { retx: true } : {}), ...(pkt.icmpSeq != null ? { icmpId: pkt.icmpId, icmpSeq: pkt.icmpSeq, icmpT: pkt.icmpT } : {}), ...(pkt.nm ? { nm: pkt.nm } : {}), ...(pkt.icmp ? { icmp: pkt.icmp } : {}) };
  ctx.log.push({ dev: a.dev, kind: 'rx', text: `收到請求，回覆 ${pktDesc(rp)}` });
  // 回應的那一台是 Linux 主機：UDP 的 socket 是 want（放得下就設 DF），核心回的 Echo reply 是 dont（不設 DF，但照記下來的路徑 MTU 切）
  let rpMtu = null;
  if (!ctx.nopm && resp && resp.kind === 'host' && (rp.proto === 'udp' || (rp.proto === 'icmp' && !rp.icmpErr))) {
    const rt = lookupRoute(resp, rp.dst), im = rt && rt.iface ? ipMtu(state, resp, rt.iface) : 1500;
    // DNS 伺服器（BIND、dnsmasq）的 UDP socket 設 IP_PMTUDISC_OMIT / DONT：回應不設 DF
    const plan = pmtu4Plan(state, resp, rp.dst, ipLen(rp), im, rp.proto !== 'udp' ? 'dont' : rp.sport === 53 ? 'omit' : 'want');
    rpMtu = Math.min(im, plan.fragMtu || im);
    if (plan.df) rp.df = true;
    if (plan.fragMtu) rp.fragMtu = plan.fragMtu;
  }
  const b = forward(state, ctx, a.dev, rp);
  if (b.ok) ctx.rttl = rp.ttl; // 回應到達時剩下的 TTL（ping 顯示的就是這個）
  if (!b.ok && b.ptb && rp.df) {
    // 回應設了 DF、路上放不下：「需要分段」回給回應的那一台，它記下路徑 MTU；這一次的回應就這樣掉了，用戶端要等逾時重送
    const back = icmpBack(state, ctx, b.ptb, a.dev);
    const learned = back.ok ? pmtu4Learn(state, resp, rp.dst, b.ptb.mtu, rpMtu ?? ipLen(rp)) : null;
    const why = `回程失敗：${b.reason}${learned ? `。${resp.name} 收到「需要分段」，記下往 ${fmtIp(rp.dst)} 的路徑 MTU 是 ${learned.mtu}：下一次的回應會先切好` : ''}`;
    return done({ ok: false, reason: why, failDev: b.dev, phase: 'reply', responder: a.dev, ...(learned ? { replyPmtu: learned.mtu } : {}) });
  }
  if (!b.ok) return done({ ok: false, reason: '回程失敗：' + b.reason, failDev: b.dev, phase: 'reply', responder: a.dev });
  if (b.dev !== fromId) {
    const reason = `回應被送到 ${state.devices[b.dev].name}，而不是 ${src.name}（IP 位址衝突？）`;
    ctx.log.push({ dev: b.dev, kind: 'drop', text: reason });
    return done({ ok: false, reason, failDev: b.dev, phase: 'reply', responder: a.dev });
  }
  if (served) {
    const match = rp.src === spec.dst && rp.sport === spec.dport;
    // 用戶端的核心收到這個 UDP：nmap 是用 raw socket 送的（沒有 socket 綁著那個來源埠，spec.rawUdp），或回應不是從剛才送去的那個位址與埠來的
    // （連線過的 UDP socket 只收那一個對象的）—— 核心找不到 socket，回 ICMP Port Unreachable（一樣有速率限制，spec.backGate）
    if (spec.rawUdp || !match) {
      const why = spec.backGate ? spec.backGate(state.devices[fromId], rp) : false;
      if (why) ctx.log.push({ dev: fromId, kind: 'info', text: why });
      else {
        ctx.log.push({ dev: fromId, kind: 'info', text: `${src.name} 的核心收到 ${pktDesc(rp)}：${rp.dport} 埠沒有 socket 在收${spec.rawUdp && match ? '（nmap 是用 raw socket 送的，收回應靠的是擷取）' : ''}` });
        icmpBack(state, ctx, { at: fromId, unreach: 'U', pkt: { ...rp } }, a.dev);
      }
    }
    if (!match) {
      const reason = `回應來自 ${fmtIp(rp.src)}:${rp.sport}，不是剛才送去的 ${fmtIp(spec.dst)}:${spec.dport}：${src.name} 不把它當成這個要求的回答`;
      ctx.log.push({ dev: fromId, kind: 'drop', text: reason });
      return done({ ok: false, delivered: true, silentApp: true, stray: { src: rp.src, sport: rp.sport, ttl: rp.ttl, d: served.d }, responder: a.dev, phase: 'reply', reason });
    }
    ctx.log.push({ dev: fromId, kind: 'ok', text: `收到回應（${served.d.length} 個位元組）` });
    return done({ ok: true, responder: a.dev, srcIp, seenSrc: pkt.src, data: served.d });
  }
  // 回應的來源要是剛才連的那個位址：NAT 只轉了一個方向（例如同一個網段的 hairpin 沒有換來源），用戶端收到不認得的回應就丟掉（TCP 回 RST）
  if (rp.src !== spec.dst) {
    const reason = `${src.name} 連的是 ${fmtIp(spec.dst)}，回應卻來自 ${fmtIp(rp.src)}：回程沒有經過做 NAT 的那台設備（伺服器直接回給用戶端），用戶端不認得這個回應，丟掉${spec.proto === 'tcp' ? '（回一個 RST）' : ''}`;
    ctx.log.push({ dev: fromId, kind: 'drop', text: reason });
    return done({ ok: false, reason, failDev: fromId, phase: 'reply', responder: a.dev });
  }
  const seenSrc = pkt.src;
  if (spec.proto === 'tcp' && spec.half) {
    const r = { proto: 'tcp', src: srcIp, dst: spec.dst, sport: sp, dport: spec.dport, ttl: initTtl(src, null, 'tcp'), reply: false, rst: true, rstOnly: true };
    ctx.log.push({ dev: fromId, kind: 'tx', text: `收到 SYN-ACK：那個埠開著。SYN 是 nmap 自己用 raw socket 送的，${src.name} 的核心不認得這條連線，回 ${pktDesc(r)}（連線沒有建立，對方的程式什麼都不知道）` });
    forward(state, ctx, fromId, r);
    return done({ ok: true, half: true, responder: a.dev, srcIp, seenSrc: pkt.src, sport: sp });
  }
  if (spec.proto === 'tcp') {
    // TCP 要三個封包才算建立連線：SYN → SYN-ACK → ACK
    const ack = { proto: 'tcp', src: srcIp, dst: spec.dst, sport: sp, dport: spec.dport, ttl: initTtl(src, null, 'tcp'), reply: false, ack: true };
    ctx.log.push({ dev: fromId, kind: 'tx', text: `收到 SYN-ACK，送出 ${pktDesc(ack)}（三向交握的第三步）` });
    const c = forward(state, ctx, fromId, ack);
    if (!c.ok) return done({ ok: false, reason: '三向交握的最後一步 (ACK) 沒有送達：' + c.reason, failDev: c.dev, phase: 'ack', responder: a.dev });
    ctx.log.push({ dev: c.dev, kind: 'ok', text: 'TCP 連線建立完成（SYN → SYN-ACK → ACK），可以開始傳送資料' });
    if (!QUIET) sockAccepted(state, a.dev, spec.dport);
    if (spec.abort) {
      const r = { proto: 'tcp', src: srcIp, dst: spec.dst, sport: sp, dport: spec.dport, ttl: initTtl(src, null, 'tcp'), reply: false, ack: true, rst: true, seq: 1, ackno: 1 };
      ctx.log.push({ dev: fromId, kind: 'tx', text: `連上了就關掉（SO_LINGER 是 0）：送出 ${pktDesc(r)}，不留 TIME-WAIT` });
      forward(state, ctx, fromId, r);
      return done({ ok: true, aborted: true, responder: a.dev, srcIp, seenSrc: pkt.src, sport: sp });
    }
    // 測試用的連線建立之後就由用戶端關閉 (FIN)：連線表裡的項目進入關閉中的狀態，很快就會被清掉
    // 要保持的連線（SSH / Telnet）不關閉，之後每送一次資料，閒置的計時就重新開始
    // 交握完成之後送一個裝滿的資料區段（設了 DF）：MTU 的問題要到這一步才會出現
    let mss;
    if (spec.bulk !== false && !spec.keep) {
      const resp = state.devices[a.dev];
      const myIf = src.ifaces.find((i) => i.rt && i.rt.ip === srcIp), peerIf = resp.ifaces.find((i) => i.rt && i.rt.ip === rv.src);
      // 經過的設備改過 SYN / SYN-ACK 裡的 MSS：ip tcp adjust-mss、介面的 tcp-mss 兩個方向都改；FortiGate 政策的 tcp-mss-sender / receiver 各管一個方向
      mss = Math.min(ipMtu(state, src, myIf) - 40, ipMtu(state, resp, peerIf) - 40, ctx.mssClamp ?? Infinity, (spec.bulk === 'up' ? ctx.mssUp : ctx.mssDown) ?? Infinity);
      const d = bulkSend(state, ctx, spec.bulk === 'up' ? { from: fromId, seg: { src: srcIp, dst: spec.dst, sport: sp, dport: spec.dport, reply: false } } : { from: a.dev, seg: { ...rv, reply: true } }, mss);
      if (!d.ok) return done({ ok: false, reason: d.reason, failDev: d.dev, phase: 'data', responder: a.dev, mss });
      mss = d.mss;
    }
    // 測試用的連線做完就關掉：FIN, ACK → FIN, ACK → ACK 也是真的封包（序號接在資料後面：送了多少位元組，對方就確認到哪裡）。
    // Linux 的每個區段都帶時間戳記的選項（12 個位元組）：MSS 1460 的區段實際裝的是 1448 個位元組
    if (!spec.keep) {
      const seg = mss ? mss - TS_OPT : 0, sent = spec.bulk === 'up' ? seg : 0, got = spec.bulk !== 'up' ? seg : 0;
      tcpClose(state, ctx, { from: fromId, to: a.dev, fwd: { src: srcIp, dst: spec.dst, sport: sp, dport: spec.dport, ttl: initTtl(src, null, 'tcp') }, back: { ...rv, ttl: initTtl(resp, rv.src, 'tcp') - (ctx.isp ? ctx.isp.hops.length + 1 : 0) }, sent, got });
    }
    // 要保持的連線（SSH）：建立的時候路上的設備把 MSS 改成多少，之後在這條連線上傳檔案（flowBulk）要照這個算
    const clamp = spec.keep && (ctx.mssClamp != null || ctx.mssUp != null || ctx.mssDown != null) ? { both: ctx.mssClamp, up: ctx.mssUp, down: ctx.mssDown } : null;
    // 保持的連線：兩端各記一筆 ESTAB（ss 看得到；伺服器那端看到的是 NAT 之後的位址）
    if (spec.keep && !QUIET) {
      sockEstab(state, fromId, { cid: spec.keep, l: { ip: srcIp, port: sp }, r: { ip: spec.dst, port: spec.dport }, comm: spec.comm || null, login: spec.login || null });
      sockEstab(state, a.dev, { cid: spec.keep, l: { ip: rv.src, port: rv.sport }, r: { ip: rv.dst, port: rv.dport }, server: true, login: spec.login || null });
    }
    // back：對方看到的這條連線（路上的 NAT 改過之後的位址與埠）—— 對方先開口的時候（FTP 伺服器的回應、主動關閉）要從這一組位址送
    return done({ ok: true, responder: a.dev, srcIp, seenSrc, seenPort: pkt.dport, sport: sp, ...(mss ? { mss } : {}), ...(clamp ? { clamp } : {}), ...(spec.keep ? { back: rv } : {}) });
  }
  ctx.log.push({ dev: fromId, kind: 'ok', text: '收到回應，連線成功' });
  return done({ ok: true, responder: a.dev, srcIp, seenSrc, seenPort: pkt.dport });
}

/**
 * nmap -O 的探測到了目的地（x.open：TCP 的那個埠有程式在聽；Echo 一律是 true）：回不回、回什麼由那台設備的 TCP/IP 堆疊決定（engine/osstack.js）。
 * 回應是真的封包，沿著回程走回來（路上的 ACL、NAT、防火牆照算）。收到 SYN-ACK 的話，nmap 是用 raw socket 送的，自己的核心不認得這條連線，回一個 RST。
 * 回傳要併進結果的欄位：os 是收到的回應（IP 的 DF、識別碼、剩下的 TTL，TCP 標頭 th 或 ICMP 的 ih）
 */
function osAnswer(state, ctx, x) {
  const { spec, pkt, fromId, src, srcIp } = x, resp = state.devices[x.dev];
  const rv = { src: pkt.dst, dst: pkt.src, sport: pkt.dport, dport: pkt.sport };
  const ttl = initTtl(resp, rv.src, ttlKind(spec.proto)) - (ctx.isp ? ctx.isp.hops.length + 1 : 0);
  let rp;
  if (pkt.proto === 'tcp') {
    const myIf = resp.ifaces.find((i) => i.rt && i.rt.ip === rv.src);
    const r = osTcp(state, resp, { src: pkt.src, dst: pkt.dst, sport: pkt.sport, dport: pkt.dport, ...pkt.th, open: x.open, mtu: myIf ? ipMtu(state, resp, myIf) : 1500 });
    if (!r) {
      const why = `${resp.name} 的 TCP/IP 堆疊收到 ${pktDesc(pkt)}，${x.open ? '那個埠有程式在聽，' : ''}但是不回（這種旗標組合它直接丟掉）`;
      ctx.log.push({ dev: x.dev, kind: 'info', text: why });
      return { ok: false, delivered: true, silentApp: true, responder: x.dev, phase: 'reply', reason: why };
    }
    const t = r.tcp, rst = t.flags & TH.RST;
    rp = { proto: 'tcp', ...rv, ttl, reply: true, th: t, df: r.df, ipid: r.id, len: 40 + t.opts.length, ...(pkt.nm ? { nm: pkt.nm } : {}), ...(rst ? { rst: true, ...(t.flags & TH.ACK ? {} : { rstOnly: true }) } : {}) };
  } else {
    const r = osEcho(state, resp, { src: pkt.src, dst: pkt.dst, code: pkt.ih.code, df: !!pkt.df, tos: pkt.ih.tos });
    if (!r) {
      const why = `${resp.name} 的 TCP/IP 堆疊不回這種 Echo request（code ${pkt.ih.code}）`;
      ctx.log.push({ dev: x.dev, kind: 'info', text: why });
      return { ok: false, delivered: true, silentApp: true, responder: x.dev, phase: 'reply', reason: why };
    }
    rp = { proto: 'icmp', ...rv, ttl, reply: true, ih: { ...pkt.ih, code: r.code, tos: r.tos ?? 0 }, df: r.df, ipid: r.id, len: pkt.len, ...(pkt.nm ? { nm: pkt.nm } : {}) };
  }
  ctx.log.push({ dev: x.dev, kind: 'rx', text: `${x.open || pkt.proto !== 'tcp' ? '收到' : '那個埠沒有程式在聽，收到'} ${pktDesc(pkt)}，回覆 ${pktDesc(rp)}` });
  const b = forward(state, ctx, x.dev, rp);
  if (!(b.ok && b.dev === fromId && rp.src === spec.dst)) {
    const lost = !b.ok ? b.reason : b.dev !== fromId ? `被送到 ${state.devices[b.dev].name}` : `來源是 ${fmtIp(rp.src)}，不是 ${fmtIp(spec.dst)}`;
    return { ok: false, phase: 'reply', failDev: b.dev, responder: x.dev, reason: `${resp.name} 回的 ${pktDesc(rp)} 沒有回到 ${src.name}：${lost}` };
  }
  ctx.rttl = rp.ttl;
  const os = { df: !!rp.df, id: rp.ipid, ttl: rp.ttl, ...(rp.th ? { th: rp.th } : { ih: rp.ih }) };
  if (rp.th && (rp.th.flags & (TH.SYN | TH.ACK)) === (TH.SYN | TH.ACK)) {
    const r = { proto: 'tcp', src: srcIp, dst: spec.dst, sport: pkt.sport, dport: pkt.dport, ttl: initTtl(src, null, 'tcp'), reply: false, rst: true, rstOnly: true, df: true, ipid: 0, len: 40, th: { seq: rp.th.ack, ack: 0, flags: TH.RST, win: 0, urp: 0, x2: 0, opts: [] } };
    ctx.log.push({ dev: fromId, kind: 'tx', text: `收到 SYN-ACK。探測是 nmap 自己用 raw socket 送的，${src.name} 的核心不認得這條連線，回 ${pktDesc(r)}` });
    forward(state, ctx, fromId, r);
  }
  return { ok: !(rp.th && rp.th.flags & TH.RST), ...(rp.th && rp.th.flags & TH.RST ? { rst: true, phase: 'request', reason: `${resp.name} 回了 RST` } : {}), os, responder: x.dev, srcIp, seenSrc: pkt.src };
}

/**
 * TCP 連不上的時候，Linux 的 connect() 回哪一個 errno（r 是 transact / transact6 的結果，fromId 是用戶端，v6：是不是 IPv6）：
 *  'refused'：收到對方的 RST（ECONNREFUSED）
 *  'netunreach'：自己就沒有往那裡的路由，或收到 ICMP network unreachable / ICMPv6 no route（ENETUNREACH）
 *  'hostunreach'：自己問不到下一站的 MAC，或收到 ICMP host unreachable、administratively prohibited（code 13）/ ICMPv6 address unreachable（EHOSTUNREACH）
 *  'denied'：收到 ICMPv6 administratively prohibited（EACCES；IPv4 的 code 13 是 EHOSTUNREACH）
 *  'reset'：連線建立之後馬上被對方重設（ECONNRESET）—— 防火牆的安全設定檔看到內容之後才擋掉的（r.l7：網頁過濾、應用程式控管、IPS、防毒）也算這一種
 *  'timeout'：什麼都沒收到，SYN 重送到放棄（ETIMEDOUT）
 * 用戶端只看得到「自己收到了什麼」：封包在路上被丟掉、對方的 RST 或路由器的 ICMP 錯誤送不回來，結果都是逾時
 */
export function connErrno(r, fromId, v6 = false) {
  if (!r || r.ok) return null;
  // 自己的 iptables OUTPUT 把 SYN DROP 掉（r.eperm）：送出去的時候拿到 EPERM，但 tcp_connect() 不理它（只看 ECONNREFUSED），照樣等著重送 SYN，最後是逾時
  if (r.rst) return 'refused';
  if (r.reset || r.l7) return 'reset';
  const u = r.unr, mine = r.failDev === fromId && r.phase === 'request';
  if ((u && u.code === 'N') || (mine && r.failCode === 'N')) return 'netunreach';
  if ((u && u.code === 'H') || (mine && r.failCode === 'H')) return 'hostunreach';
  if (u && u.code === 'A') return v6 ? 'denied' : 'hostunreach';
  // 以下只有 iptables 的 REJECT 會送（Linux 6.8 net/ipv4/icmp.c 的 icmp_err_convert、net/ipv6/icmp.c 的 tab_unreach；SYN_SENT 收到就失敗）
  if (u && u.code === 'U') return 'refused';
  if (u && u.code === 'PR') return 'noproto';
  if (u && u.code === 'NP') return 'netunreach';
  if (u && u.code === 'HP') return 'hostunreach';
  if (u && (u.code === 'PF' || u.code === 'RR')) return 'denied';
  return 'timeout';
}
/**
 * 這個結果是不是「connect() 還卡著」：SYN、或對方回的 SYN-ACK / RST 在路上不見了，用戶端什麼都沒收到。
 * 自己就送不出去（沒有路由、問不到下一站的 MAC）、收到 RST 或 ICMP 錯誤訊息都是馬上知道；交握完成之後資料才卡住的不算
 */
export function connHangs(res, fromId, v6 = false) {
  if (!res || res.ok || res.portal || res.dfLocal || res.sport == null) return false;
  if (res.phase !== 'request' && res.phase !== 'reply') return false;
  return connErrno(res, fromId, v6) === 'timeout';
}
// 問不到鄰居要多久才放棄：Linux 的 ARP 與 NDP 都是每秒問一次（retrans_time_ms 1000）、問三次（mcast_solicit 3）
export const NEIGH_FAIL = 3;
/**
 * 這個 TCP 的結果是不是「自己問不到下一站的 MAC」（同一個網段上的對方或閘道沒有回 ARP / NDP）：
 * 真的核心不會馬上說，SYN 先排隊，每秒再問一次，問了三次（NEIGH_FAIL 秒）都沒有回答，connect() 才回 EHOSTUNREACH
 */
export function neighHangs(res, fromId) {
  if (!res || res.ok || res.sport == null || res.unr) return false;
  return res.failDev === fromId && res.phase === 'request' && res.failCode === 'H';
}
/** errno 的文字（strerror） */
export const CONN_ERR = { perm: 'Operation not permitted', noproto: 'Protocol not available', refused: 'Connection refused', netunreach: 'Network is unreachable', hostunreach: 'No route to host', denied: 'Permission denied', reset: 'Connection reset by peer', timeout: 'Connection timed out' };

/** 自己的 OUTPUT 用 REJECT 拒絕：核心把 ICMP 錯誤（或 RST）送回給自己的 socket */
export function selfReject(a, srcIp, fromId) {
  const res = { ok: false, reason: a.reason, failDev: fromId, phase: 'request', responder: fromId, selfRej: a.selfRej };
  if (a.selfRej === 'tcp-reset') return { ...res, rst: true };
  return { ...res, unr: { code: REJECT_CODE[a.selfRej] || 'U', from: srcIp, dev: fromId, rttl: 64 } };
}
/** 送給自己（lo）：要求與回應都過一次 OUTPUT 與 INPUT。回傳 null（都放行）或要回傳的結果 */
function loopNf(state, dev, spec, ctx) {
  const ip = spec.srcIp ?? spec.dst;
  const req = { proto: spec.proto, src: ip, dst: spec.dst, sport: spec.sport ?? 40000, dport: spec.proto === 'icmp' ? 0 : spec.dport, ttl: 64, reply: false };
  const rep = { ...req, src: req.dst, dst: req.src, sport: req.dport, dport: req.sport, reply: true };
  for (const [pkt, phase] of [[req, 'request'], [rep, 'reply']]) {
    const o = nfHook(state, dev, 'out', pkt, { out: 'lo' });
    if (o && o.v !== 'ACCEPT') {
      const reason = nfWhy(dev, o);
      ctx.log.push({ dev: dev.id, kind: 'drop', text: reason });
      if (phase === 'reply') return { ok: false, reason, failDev: dev.id, phase };
      return o.v === 'DROP' ? { ok: false, reason, failDev: dev.id, phase, eperm: true } : selfReject({ reason, selfRej: o.x.with || 'icmp-port-unreachable' }, ip, dev.id);
    }
    const i = nfHook(state, dev, 'in', pkt, { in: 'lo' });
    if (i && i.v !== 'ACCEPT') {
      const reason = nfWhy(dev, i);
      ctx.log.push({ dev: dev.id, kind: 'drop', text: reason });
      if (i.v === 'REJECT' && phase === 'request') return selfReject({ reason, selfRej: i.x.with || 'icmp-port-unreachable' }, spec.dst, dev.id);
      return { ok: false, reason, failDev: dev.id, phase };
    }
  }
  return null;
}
