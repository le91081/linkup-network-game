// 主機上的 rpcinfo（rpcbind 1.2.6 的 rpcinfo.c）與 showmount（nfs-utils 2.6.4 的 showmount.c），用 libtirpc 1.3.4 的用戶端送真的 ONC RPC 封包：
//   clnt_create / clnt_tp_create：先問對方的 rpcbind（GETADDR 版本 4、3，都不認得才退回 portmapper 版本 2 的 GETPORT），再去連那個程式的埠。
//     問 rpcbind 的那一條 TCP 連線問完就關；UDP 的 client 沿用同一個 socket（同一個來源埠、xid 接著加）去呼叫那個程式。
//   用 sudo 跑：每一個新的 socket 都 bindresvport —— 從 600 + pid % 424 開始找沒人用的保留埠（還在 TIME-WAIT 的不行），跳過 /etc/bindresvport.blacklist；
//     一般帳號綁保留埠會 EACCES，就用核心給的臨時埠。
//   TCP 的 connect（clnt_vc_create）：收到 RST 是 ECONNREFUSED；什麼都沒回就照核心的 SYN 重送等到 127 秒（ETIMEDOUT）；同網段問不到 MAC 是 3 秒之後 EHOSTUNREACH。
//   UDP（clnt_dg_call）：同一個 xid 每 15 秒重送一次，到了總時限是 RPC_TIMEDOUT；IP_RECVERR 收到的 ICMP 錯誤是 RPC_CANTRECV（errno 照 ICMP 的種類）。
//   錯誤訊息照 clnt_perror.c（clnt_sperror、clnt_spcreateerror）。
// rpcinfo 不帶主機的那幾種（rpcinfo、rpcinfo -p、rpcinfo -s、rpcinfo -d）走 rpcbind 的 unix socket（/run/rpcbind.sock），沒有封包。
import { fmtIp, parseIp } from '../engine/ip.js';
import { transact, flowSend, flowPush, closeFlow, connErrno, connHangs, neighHangs, NEIGH_FAIL } from '../engine/sim.js';
import { connStart, connStep, connOver } from '../engine/connjob.js';
import { udpServe } from '../engine/udpsrv.js';
import { hasRpcbind, rpcDaemonAt, rpcAnswer, rpcCallBytes, rpcReply, rpcbLists, rpcbUnset, rpcByName, rpcByNumber, recMark, xstr, be32, u32, xdrReader, authSys, uaddrOf, rpcSocks, PROG } from '../engine/oncrpc.js';

export const RPC_CMDS = new Set(['rpcinfo', 'showmount']);
/** 這台有沒有裝：rpcinfo 在 rpcbind 套件裡，showmount 在 nfs-common 裡（NFS 伺服器的 nfs-kernel-server 與用戶端都會裝，也都帶著 rpcbind） */
export const rpcInstalled = (dev) => hasRpcbind(dev);
export const rpcPkg = (c) => (c === 'showmount' ? 'nfs-common' : 'rpcbind');
export const RPC_HELP = [
  '  rpcinfo -p [主機]       那台的 rpcbind 登記了哪些 RPC 程式、各在哪個埠（rpcinfo -s 是精簡的；不給主機是問自己）',
  '  showmount -e <主機>     NFS 伺服器匯出了哪些目錄（先問 rpcbind 的 mountd 在哪個埠，再問 mountd）',
  '  rpcinfo -t <主機> <程式> [版本]   對那個程式呼叫 NULL（RPC 的 ping）；-u 是走 UDP',
];

// ───────────────────────── libtirpc 的錯誤 ─────────────────────────
const S = { SUCCESS: 0, CANTENCODEARGS: 1, CANTDECODERES: 2, CANTSEND: 3, CANTRECV: 4, TIMEDOUT: 5, VERSMISMATCH: 6, AUTHERROR: 7, PROGUNAVAIL: 8, PROGVERSMISMATCH: 9,
  PROCUNAVAIL: 10, CANTDECODEARGS: 11, SYSTEMERROR: 12, UNKNOWNHOST: 13, PMAPFAILURE: 14, PROGNOTREGISTERED: 15, FAILED: 16, UNKNOWNPROTO: 17, N2AXLATEFAILURE: 22 };
const ERRLIST = ['RPC: Success', "RPC: Can't encode arguments", "RPC: Can't decode result", 'RPC: Unable to send', 'RPC: Unable to receive', 'RPC: Timed out',
  'RPC: Incompatible versions of RPC', 'RPC: Authentication error', 'RPC: Program unavailable', 'RPC: Program/version mismatch', 'RPC: Procedure unavailable',
  "RPC: Server can't decode arguments", 'RPC: Remote system error', 'RPC: Unknown host', 'RPC: Port mapper failure', 'RPC: Program not registered',
  'RPC: Failed (unspecified error)', 'RPC: Unknown protocol'];
const AUTH_ERR = ['Authentication OK', 'Invalid client credential', 'Server rejected credential', 'Invalid client verifier', 'Server rejected verifier', 'Client credential too weak', 'Invalid server verifier', 'Failed (unspecified error)'];
const sperrno = (s) => ERRLIST[s] || 'RPC: (unknown error code)';
// connect / sendto / ICMP 錯誤的 errno（Linux 的編號與 strerror）
const ERRNO = { refused: [111, 'Connection refused'], netunreach: [101, 'Network is unreachable'], hostunreach: [113, 'No route to host'], timeout: [110, 'Connection timed out'],
  noproto: [92, 'Protocol not available'], denied: [13, 'Permission denied'], reset: [104, 'Connection reset by peer'], perm: [1, 'Operation not permitted'] };
const errOf = (k) => { const e = ERRNO[k] || ERRNO.timeout; return { en: e[0], errno: e[1], ek: k }; };
/** clnt_sperror：呼叫失敗（clnt_perror 印的） */
export function clntSperror(e, s) {
  let t = `${s}: ${sperrno(e.stat)}`;
  if (e.stat === S.CANTSEND || e.stat === S.CANTRECV) t += `; errno = ${e.errno}`;
  else if (e.stat === S.VERSMISMATCH || e.stat === S.PROGVERSMISMATCH) t += `; low version = ${e.low}, high version = ${e.high}`;
  else if (e.stat === S.AUTHERROR) t += `; why = ${AUTH_ERR[e.why] || `(unknown authentication error - ${e.why})`}`;
  return t;
}
/** clnt_spcreateerror：建不起 client（clnt_pcreateerror 印的） */
export function clntSpcreateerror(ce, s) {
  let t = `${s}: ${sperrno(ce.stat)}`;
  if (ce.stat === S.PMAPFAILURE) {
    const sub = ce.sub || {};
    t += ' - ' + sperrno(sub.stat).slice(5);
    if (sub.stat === S.CANTSEND || sub.stat === S.CANTRECV) t += `: errno ${sub.en} (${sub.errno})`;
  } else if (ce.stat === S.SYSTEMERROR) t += ` - ${ce.errno}`;
  return t;
}

// ───────────────────────── 這一次執行的程式（pid、帳號、socket） ─────────────────────────
// /etc/bindresvport.blacklist（libc-bin）：bindresvport 不拿這些埠
const RESV_BLACKLIST = new Set([631, 636, 655, 774, 783, 873, 921, 993, 995]);
const ABORT = { aborted: true };
const newCid = (state) => 'c' + (state.dyn.cseq = (state.dyn.cseq || 0) + 1);
const rand32 = () => (Math.random() * 0x100000000) >>> 0;

function mkProc(io, comm) {
  const st = io.state();
  return { io, st, from: io.devId, comm, pid: io.pid || 2000, root: !!io.root, held: new Set(), udpOpen: new Set(), notes: [] };
}
const devOf = (p) => p.st.devices[p.from];
const nowS = (p) => p.st.clock || 0;
async function sleepUntil(p, t) {
  if (t <= nowS(p) + 1e-9) return;
  const r = await p.io.sleepUntil(t);
  if (r && r.aborted) throw ABORT;
}
const sleepFor = (p, secs) => sleepUntil(p, nowS(p) + secs);
/** __RPC_GETXID：pid ^ 秒 ^ 微秒 */
const getxid = (p) => { const ms = p.io.msNow(); return ((p.pid ^ Math.floor(ms / 1000) ^ Math.floor((ms % 1000) * 1000 + Math.random() * 1000)) >>> 0); };

/**
 * bindresvport（libtirpc 的 bindresvport_sa）：root 才綁得到；回傳埠號，或 null（一般帳號 EACCES：連線時由核心挑臨時埠）。
 * 埠號是程式裡 static 的計數器：第一次從 600 + pid % 424 開始，每試一個往後一個（1023 之後回到 600），所以同一個程式的下一個 socket 從下一個埠開始；
 * 黑名單的跳過，bind 失敗（EADDRINUSE：別的 socket 在用、還在 TIME-WAIT）試下一個；600–1023 都不行才試 512–599
 */
function resvPort(p, proto) {
  if (!p.root) return null;
  const d = devOf(p), now = nowS(p), rs = rpcSocks(d);
  const socks = ((p.st.dyn.socks || {})[p.from]) || [];
  const busy = (port) => RESV_BLACKLIST.has(port) || (proto === 'tcp' ? p.held.has(port) || socks.some((e) => +e.l.port === port && (e.st === 'ESTAB' || now - (e.t ?? e.t0 ?? 0) < 60))
    : p.udpOpen.has(port) || (rs && rs.notify === port));
  if (p.resv == null) p.resv = 600 + (p.pid % 424);
  for (let i = 0; i < 424; i++) {
    const port = p.resv;
    p.resv = port >= 1023 ? 600 : port + 1;
    if (!busy(port)) return port;
  }
  for (let port = 512; port < 600; port++) if (!busy(port)) return port;
  return null;
}
const ephem = () => 32768 + Math.floor(Math.random() * 28232);

// ───────────────────────── 自己連自己（lo） ─────────────────────────
// 127.0.0.0/8 與這台自己的位址都走 lo：不經過網路卡，擷取裡沒有（和 curl localhost 一樣）。程式直接拿到自己這台的 rpcbind、mountd 的回答
const isLocal = (p, ip) => ip >>> 24 === 127 || devOf(p).ifaces.some((i) => i.rt && i.rt.ip === ip);
/** 這台在那個埠上有沒有程式在聽：RPC 的程式，或別的服務 */
const localListen = (p, proto, port) => !!rpcDaemonAt(devOf(p), proto, port) || (devOf(p).services || []).some((s) => s.proto === proto && +s.port === +port);
function localAnswer(p, proto, ip, port, sport, msg) {
  const d = devOf(p), who = rpcDaemonAt(d, proto, port);
  if (!who) return null;
  return rpcAnswer(who, msg, { dev: d, state: p.st, netid: proto, src: ip >>> 24 === 127 ? 0x7f000001 : ip, sport, nowMs: p.io.msNow() });
}

// ───────────────────────── TCP ─────────────────────────
/** connect()：{ conn } 或 { err }（errno） */
async function tcpConnect(p, ip, port) {
  if (isLocal(p, ip)) {
    if (!localListen(p, 'tcp', port)) { p.notes.push({ k: 'lo-refused', ip, port, proto: 'tcp' }); return { err: errOf('refused') }; }
    return { conn: { kind: 'tcp', local: true, to: p.from, ip, dport: port, sport: resvPort(p, 'tcp') ?? ephem(), cs: 0, sr: 0, xid: rand32() } };
  }
  const st = p.st, cid = newCid(st), sport = resvPort(p, 'tcp');
  const spec = { proto: 'tcp', dst: ip, dport: port, keep: cid, comm: p.comm, ...(sport != null ? { sport } : {}) };
  let res = transact(st, p.from, spec);
  if (!res.ok && neighHangs(res, p.from)) {
    p.notes.push({ k: 'arp', ip });
    await sleepFor(p, NEIGH_FAIL);
    return { err: errOf('hostunreach') };
  }
  if (connHangs(res, p.from)) {
    // SYN 沒有回應：核心照 tcp_syn_retries 重送，到了還是沒有就 ETIMEDOUT（127 秒）
    p.notes.push({ k: 'syn', ip, port, why: res.reason });
    const job = connStart(st, p.from, { spec: { ...spec, sport: res.sport }, first: res });
    for (;;) {
      const next = job.sent < job.at.length ? Math.min(job.at[job.sent], job.giveUp) : job.giveUp;
      await sleepUntil(p, job.t0 + next);
      if (connOver(st, job)) return { err: errOf('timeout') };
      const r = connStep(st, job);
      if (r.done) { res = r.res; break; }
    }
  }
  if (!res.ok) { p.notes.push({ k: 'rst', ip, port, why: res.reason }); return { err: errOf(connErrno(res, p.from) || 'timeout') }; }
  p.held.add(res.sport);
  return { conn: { kind: 'tcp', cid, to: res.responder, ip, dport: port, src: res.srcIp, sport: res.sport, back: res.back, cs: 0, sr: 0, xid: rand32() } };
}
/** 用戶端先送 FIN（clnt_destroy、程式結束） */
function tcpClose(p, c) {
  if (!c || c.closed) return;
  c.closed = true;
  if (c.local) return;
  closeFlow(p.st, c.cid, { from: p.from, to: c.to, src: c.src, sport: c.sport, dst: c.ip, dport: c.dport, back: c.back, sent: c.cs, got: c.sr });
}
/** 一個 TCP 區段最多裝多少（MSS 1460 減掉時間戳記選項的 12 個位元組） */
const SEG = 1448;
/** clnt_vc_call：送一個 record，等回應（secs 秒的時限）；回應比一個區段大的話分好幾段送來，用戶端每段回一個 ACK */
async function tcpCall(p, c, msg, secs) {
  const st = p.st, b = recMark(msg), xid = u32(msg, 0);
  if (c.local) {
    const a = localAnswer(p, 'tcp', c.ip, c.dport, c.sport, msg), rr = a != null ? rpcReply(a) : null;
    if (rr && rr.xid === xid) return { ...statOf(rr), rep: rr, b: a };
    await sleepFor(p, secs);
    return { stat: S.TIMEDOUT };
  }
  let rest = '';
  const r = flowSend(st, p.from, {
    cid: c.cid, to: c.to, src: c.src, sport: c.sport, dst: c.ip, dport: c.dport, data: { kind: 'raw', b },
    echo: (d) => {
      const srv = st.devices[c.to], sp = c.back ? c.back.sport : c.dport;
      const who = srv && srv.kind === 'host' ? rpcDaemonAt(srv, 'tcp', sp) : null;
      if (!who || !d || d.kind !== 'raw' || d.b.length < 4) return null;
      const rsp = rpcAnswer(who, d.b.slice(4), { dev: srv, state: st, netid: 'tcp', src: c.back ? c.back.dst : c.src, sport: c.back ? c.back.dport : c.sport, nowMs: p.io.msNow() });
      if (rsp == null) return null;
      const all = recMark(rsp);
      rest = all.slice(SEG);
      return { kind: 'raw', b: all.slice(0, SEG) };
    },
    tcp: { seq: 1 + c.cs, ackno: 1 + c.sr }, rtcp: { seq: 1 + c.sr, ackno: 1 + c.cs + b.length },
  });
  c.cs += b.length;
  let got = r.ok && r.got && r.got.kind === 'raw' ? r.got.b : null;
  if (got) {
    c.sr += got.length;
    for (let i = 0; i < rest.length; i += SEG) {
      const d = rest.slice(i, i + SEG);
      const q = flowPush(st, { cid: c.cid, from: p.from, to: c.to, src: c.src, sport: c.sport, dst: c.ip, dport: c.dport, back: c.back, data: { kind: 'raw', b: d },
        tcp: { seq: 1 + c.sr, ackno: 1 + c.cs }, atcp: { seq: 1 + c.cs, ackno: 1 + c.sr + d.length } });
      if (!q.ok) { got = null; break; }
      c.sr += d.length; got += d;
    }
  }
  if (got) {
    const rr = rpcReply(got.slice(4));
    if (rr && rr.xid === xid) return { ...statOf(rr), rep: rr, b: got.slice(4) };
  }
  if (!r.ok) p.notes.push({ k: 'lost', why: r.reason });
  else p.notes.push({ k: 'silent', port: c.dport });
  await sleepFor(p, secs);
  return { stat: S.TIMEDOUT };
}

// ───────────────────────── UDP ─────────────────────────
function udpSock(p) {
  const port = resvPort(p, 'udp') ?? ephem();
  p.udpOpen.add(port);
  return { kind: 'udp', port, xid: getxid(p), wait: 15 };
}
const udpClose = (p, s) => { if (s) p.udpOpen.delete(s.port); };
/** clnt_dg_call：同一個 xid 每 wait 秒重送，total 秒還沒有回應就 RPC_TIMEDOUT */
async function udpCall(p, s, ip, port, msg, total) {
  const st = p.st, t0 = nowS(p), xid = u32(msg, 0);
  if (isLocal(p, ip)) {
    // lo 上沒有程式在聽：核心馬上回 ICMP Port Unreachable，IP_RECVERR 讀到 ECONNREFUSED
    if (!localListen(p, 'udp', port)) { p.notes.push({ k: 'lo-refused', ip, port, proto: 'udp' }); return { stat: S.CANTRECV, ...errOf('refused') }; }
    const a = localAnswer(p, 'udp', ip, port, s.port, msg), rr = a != null ? rpcReply(a) : null;
    if (rr && rr.xid === xid) { s.resp = p.from; return { ...statOf(rr), rep: rr, b: a }; }
    await sleepFor(p, total);
    return { stat: S.TIMEDOUT };
  }
  for (;;) {
    const sent = nowS(p);
    const r = transact(st, p.from, { proto: 'udp', dst: ip, dport: port, sport: s.port, size: 28 + msg.length, data: { kind: 'raw', b: msg }, comm: p.comm,
      serve: (d, q) => udpServe(st, d.id, q.dst, q.dport, msg, { src: q.src, sport: q.sport }) });
    if (r.ok && r.data != null) {
      const rr = rpcReply(r.data);
      if (rr && rr.xid === xid) { s.resp = r.responder; return { ...statOf(rr), rep: rr, b: r.data }; }
    } else if (!r.ok) {
      const mine = r.failDev === p.from && r.phase === 'request' && !r.unr;
      // 自己沒有往那裡的路由：sendto 馬上失敗
      if (mine && r.failCode === 'N') { p.notes.push({ k: 'noroute', ip }); return { stat: S.CANTSEND, ...errOf('netunreach') }; }
      // 同網段問不到 MAC：三秒之後核心把 EHOSTUNREACH 放進 socket 的錯誤佇列
      if (mine && r.failCode === 'H') { p.notes.push({ k: 'arp', ip }); await sleepFor(p, NEIGH_FAIL); return { stat: S.CANTRECV, ...errOf('hostunreach') }; }
      if (r.unr) { const k = connErrno(r, p.from); p.notes.push({ k: 'icmp', ip, port, code: r.unr.code }); return { stat: S.CANTRECV, ...errOf(k === 'timeout' ? 'hostunreach' : k) }; }
      p.notes.push({ k: 'udp-silent', ip, port, why: r.reason });
    }
    const left = total - (nowS(p) - t0);
    if (left <= 1e-9) return { stat: S.TIMEDOUT };
    await sleepUntil(p, sent + Math.min(s.wait, left));
    if (nowS(p) - t0 >= total - 1e-9) return { stat: S.TIMEDOUT };
  }
}

/** 回應 → clnt_stat（_seterr_reply） */
function statOf(r) {
  if (r.denied === 'rpc') return { stat: S.VERSMISMATCH, low: r.low, high: r.high };
  if (r.denied === 'auth') return { stat: S.AUTHERROR, why: r.auth };
  if (r.stat === 0) return { stat: S.SUCCESS };
  if (r.stat === 1) return { stat: S.PROGUNAVAIL };
  if (r.stat === 2) return { stat: S.PROGVERSMISMATCH, low: r.low, high: r.high };
  if (r.stat === 3) return { stat: S.PROCUNAVAIL };
  if (r.stat === 4) return { stat: S.CANTDECODEARGS };
  return { stat: S.SYSTEMERROR, errno: 'Unknown error' };
}

// ───────────────────────── CLIENT ─────────────────────────
// cl = { kind: 'tcp', conn… } | { kind: 'udp', port（來源埠）, ip, dport, xid, wait }；prog / vers 是 CLSET_PROG / CLSET_VERS 之後的
/** CLNT_CALL：clnt_vc 的 xid 每次減一，clnt_dg 的每次加一 */
async function clntCall(p, cl, proc, args, secs, cred = null) {
  if (cl.kind === 'bad') return cl.fail;
  if (cl.kind === 'tcp') {
    cl.xid = (cl.xid - 1) >>> 0;
    return tcpCall(p, cl, rpcCallBytes(cl.xid, cl.prog, cl.vers, proc, args, cred), secs);
  }
  cl.xid = (cl.xid + 1) >>> 0;
  return udpCall(p, cl, cl.ip, cl.dport, rpcCallBytes(cl.xid, cl.prog, cl.vers, proc, args, cred), secs);
}
const clntDestroy = (p, cl) => { if (!cl) return; if (cl.kind === 'tcp') tcpClose(p, cl); else if (cl.kind === 'udp') udpClose(p, cl); };
/** clnt_tli_create（RPC_ANYFD）：TCP 要 connect，UDP 只是開一個 socket */
async function tliCreate(p, netid, ip, port, prog, vers) {
  if (netid === 'udp') return { cl: { ...udpSock(p), ip, dport: port, prog, vers } };
  const c = await tcpConnect(p, ip, port);
  if (c.err) return { ce: { stat: S.SYSTEMERROR, ...c.err } };
  return { cl: Object.assign(c.conn, { prog, vers }) };
}

/** __rpcb_findaddr_timed（IPv4 的 udp / tcp）：{ ip, port, cl（UDP 的話沿用的 client） } 或 { ce } */
async function rpcbFindaddr(p, ip, prog, vers, netid, keepUdp) {
  const ra = uaddrOf(netid, 111, fmtIp(ip)), args = be32(prog) + be32(vers) + xstr(netid) + xstr(ra) + xstr('libtirpc');
  const h = await tliCreate(p, netid, ip, 111, PROG.PMAP, 4);
  if (h.ce) return h;
  const cl = h.cl;
  for (let v = 4; v >= 3; v--) {
    cl.vers = v;
    const r = await clntCall(p, cl, 3, args, 60);
    if (r.stat === S.SUCCESS) {
      let ua = null;
      try { ua = xdrReader(r.b, r.rep.body).str(); } catch { ua = null; }
      if (!ua) { if (ua === '') p.notes.push({ k: 'notreg', dev: cl.to || cl.resp, prog, vers, netid }); clntDestroy(p, cl); return { ce: { stat: ua == null ? S.CANTDECODERES : S.PROGNOTREGISTERED } }; }
      const m = ua.match(/^(\d+\.\d+\.\d+\.\d+)\.(\d+)\.(\d+)$/);
      if (!m) { clntDestroy(p, cl); return { ce: { stat: 19 } }; } // RPC_N2AXLATEFAILURE 的前一號：uaddr2taddr 失敗
      let aip = parseIp(m[1]);
      if (aip === 0) aip = ip; // __rpc_fixup_addr：對方回 0.0.0.0 就用剛才連的位址
      const out = { ip: aip, port: (+m[2] << 8) | +m[3] };
      if (netid === 'udp' && keepUdp) return { ...out, cl };
      clntDestroy(p, cl);
      return out;
    }
    if (r.stat === S.PROGVERSMISMATCH && r.low > 4) { clntDestroy(p, cl); return { ce: { stat: S.SUCCESS } }; }
    if (r.stat === S.PROGVERSMISMATCH || r.stat === S.PROGUNAVAIL || r.stat === S.CANTDECODEARGS) continue;
    clntDestroy(p, cl);
    return { ce: { stat: r.stat, sub: r } };
  }
  clntDestroy(p, cl);
  // 對方的 rpcbind 不認得 3、4：portmapper 版本 2 的 GETPORT（新的 client）
  const h2 = await tliCreate(p, netid, ip, 111, PROG.PMAP, 2);
  if (h2.ce) return h2;
  const r = await clntCall(p, h2.cl, 3, be32(prog) + be32(vers) + be32(netid === 'tcp' ? 6 : 17) + be32(0), 60);
  clntDestroy(p, h2.cl);
  if (r.stat !== S.SUCCESS) return { ce: { stat: S.PMAPFAILURE, sub: r } };
  const port = u32(r.b, r.rep.body);
  if (!port) p.notes.push({ k: 'notreg', dev: h2.cl.to || h2.cl.resp, prog, vers, netid });
  return port ? { ip, port } : { ce: { stat: S.PROGNOTREGISTERED } };
}
/** clnt_tp_create（IPv4 的 udp / tcp）：{ cl } 或 { ce } */
async function tpCreate(p, ip, prog, vers, netid) {
  const a = await rpcbFindaddr(p, ip, prog, vers, netid, true);
  if (a.ce) return a;
  if (a.cl) { Object.assign(a.cl, { ip: a.ip, dport: a.port, prog, vers }); return { cl: a.cl }; }
  return tliCreate(p, netid, a.ip, a.port, prog, vers);
}
/** 主機名稱 → IPv4（getaddrinfo AF_INET）；null 是解析不了 */
function addr4(p, host) {
  const n = parseIp(host);
  if (n != null && /^\d+\.\d+\.\d+\.\d+$/.test(host)) return n >>> 0;
  const r = (p.io.resolve && p.io.resolve(host)) || [];
  const a = r.find((x) => x.v === 4);
  return a ? a.n >>> 0 : null;
}
/** clnt_create（nettype 是 tcp 或 udp：先 IPv4 的那一個 netconfig，IPv6 的那一個對 IPv4 的位址只會是 Unknown host，留下前一個錯誤） */
async function clntCreate(p, host, prog, vers, nettype) {
  const ip = addr4(p, host);
  if (ip == null) return { ce: { stat: S.UNKNOWNHOST } };
  return tpCreate(p, ip, prog, vers, nettype);
}

// ───────────────────────── 參數（getopt） ─────────────────────────
/** glibc 的 getopt（會重排：選項可以放在後面）；long：{ 名稱: 短的字母或 0 } */
function getopt(argv, spec, long = null, prog = 'rpcinfo') {
  const opts = [], pos = [], errs = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    if (long && a.startsWith('--')) {
      const name = a.slice(2).split('=')[0], hit = Object.keys(long).filter((k) => k.startsWith(name));
      const exact = hit.find((k) => k === name);
      if (!exact && hit.length > 1) { errs.push(`${prog}: option '${a}' is ambiguous; possibilities:${hit.map((k) => ` '--${k}'`).join('')}`); continue; }
      if (!hit.length) { errs.push(`${prog}: unrecognized option '${a}'`); continue; }
      opts.push({ c: long[exact || hit[0]], long: exact || hit[0] });
      continue;
    }
    if (a.length > 1 && a[0] === '-') {
      for (let j = 1; j < a.length; j++) {
        const c = a[j], k = spec.indexOf(c);
        if (k < 0 || c === ':') { errs.push(`${prog}: invalid option -- '${c}'`); continue; }
        if (spec[k + 1] === ':') {
          const v = j + 1 < a.length ? a.slice(j + 1) : argv[++i];
          if (v == null) errs.push(`${prog}: option requires an argument -- '${c}'`);
          else opts.push({ c, v });
          break;
        }
        opts.push({ c });
      }
      continue;
    }
    pos.push(a);
  }
  return { opts, pos, errs };
}

// ───────────────────────── showmount ─────────────────────────
const SHOWMOUNT_USAGE = (n) => [`Usage: ${n} [-adehv]`, '       [--all] [--directories] [--exports]', '       [--no-headers] [--help] [--version] [host]'];
/**
 * showmount。io = { state(), devId, root, pid, host（gethostname）, msNow(), resolve(名稱), sleepUntil(秒) → { aborted }, out(行), err(行), hint(文字) }。
 * 回傳結束碼（130：Ctrl+C）
 */
export async function showmountRun(argv, io) {
  const name = argv[0] || 'showmount';
  const g = getopt(argv.slice(1), 'adehv', { all: 'a', directories: 'd', exports: 'e', 'no-headers': 0, version: 'v', help: 'h' }, name);
  let a = 0, d = 0, e = 0, headers = true;
  for (const x of g.errs) io.err(x);
  if (g.errs.length) { SHOWMOUNT_USAGE(name).forEach((l) => io.err(l)); return 1; }
  for (const o of g.opts) {
    if (o.c === 'h') { SHOWMOUNT_USAGE(name).forEach((l) => io.out(l)); return 0; }
    if (o.c === 'v') { io.out('showmount for 2.6.4'); return 0; }
    if (o.c === 'a') a = 1; else if (o.c === 'd') d = 1; else if (o.c === 'e') e = 1; else if (o.long === 'no-headers') headers = false;
  }
  if (a + d + e > 1) { io.err(`${name}: only one of -a, -d or -e is allowed`); return 1; }
  if (g.pos.length > 1) { io.err(`${name}: only one hostname is allowed`); return 1; }
  const host = g.pos[0] || io.host;
  const p = mkProc(io, 'showmount');
  try {
    // nfs_get_mount_client：getrpcbyname（/etc/rpc 的 mountd，別名 mount、showmount）、版本 3，先 TCP 再 UDP
    let r = await clntCreate(p, host, PROG.MOUNT, 3, 'tcp');
    if (r.ce && r.ce.stat !== S.UNKNOWNHOST) { p.notes.push({ k: 'fallback' }); r = await clntCreate(p, host, PROG.MOUNT, 3, 'udp'); }
    if (r.ce) { io.err(clntSpcreateerror(r.ce, 'clnt_create')); explain(p, io, r.ce, host); return 1; }
    const cl = r.cl, ms = io.msNow();
    const cred = authSys(Math.floor(ms / 1000), io.host, p.root ? 0 : 1000, p.root ? 0 : 1000, [p.root ? 0 : 1000]);
    for (const vers of [3, 2, 1]) {
      cl.vers = vers;
      const x = await clntCall(p, cl, e ? 5 : 2, '', 20, cred);
      if (x.stat === S.PROGVERSMISMATCH && vers > 1) continue;
      if (x.stat !== S.SUCCESS) { io.err(clntSperror(x, e ? 'rpc mount export' : 'rpc mount dump')); explain(p, io, x, host); clntDestroy(p, cl); return 1; }
      const rd = xdrReader(x.b, x.rep.body);
      if (e) {
        const list = [];
        while (rd.u32()) { const dir = rd.str(); const gs = []; while (rd.u32()) gs.push(rd.str()); list.push({ dir, gs }); }
        if (headers) io.out(`Export list for ${host}:`);
        const w = Math.max(0, ...list.map((x2) => x2.dir.length));
        for (const x2 of list) io.out(`${x2.dir.padEnd(w)} ${x2.gs.length ? x2.gs.join(',') : '(everyone)'}`);
        clntDestroy(p, cl);
        return 0;
      }
      const ml = [];
      while (rd.u32()) ml.push({ host: rd.str(), dir: rd.str() });
      clntDestroy(p, cl);
      if (headers) io.out(a ? `All mount points on ${host}:` : d ? `Directories on ${host}:` : `Hosts on ${host}:`);
      const v = ml.map((m) => (a ? `${m.host}:${m.dir}` : d ? m.dir : m.host)).sort();
      v.forEach((s, k) => { if (!k || s !== v[k - 1]) io.out(s); });
      if (!ml.length) io.hint('mountd 的掛載紀錄（rmtab）是空的：用戶端用 NFSv4 掛（vers=4.2），不經過 mountd，所以這裡看不到誰掛了。看匯出了哪些目錄用 showmount -e');
      return 0;
    }
    return 1;
  } catch (x) {
    if (x === ABORT) return 130;
    throw x;
  }
}

// ───────────────────────── rpcinfo ─────────────────────────
const RPCINFO_USAGE = ['Usage: rpcinfo [-m | -s] [host]', '       rpcinfo -p [host]', '       rpcinfo -T netid host prognum [versnum]', '       rpcinfo -l host prognum versnum',
  '       rpcinfo [-n portnum] -u | -t host prognum [versnum]', '       rpcinfo -a serv_address -T netid prognum [version]', '       rpcinfo -b prognum versnum', '       rpcinfo -d [-T netid] prognum versnum'];
const NETCONFIG = ['udp', 'tcp', 'udp6', 'tcp6', 'rawip', 'local', 'unix'];
class Exit { constructor(code) { this.code = code; } }

/** rpcinfo。io 同 showmountRun */
export async function rpcinfoRun(argv, io) {
  const g = getopt(argv.slice(1), 'a:bdlmn:pstT:u');
  const out = (l) => io.out(l), err = (l) => io.err(l);
  let fn = null, netid = null, address = null, portnum = 0, errflg = g.errs.length > 0;
  g.errs.forEach(err);
  const set = (f) => { if (fn) errflg = true; else fn = f; };
  for (const o of g.opts) {
    if (o.c === 'p') set('pmapdump'); else if (o.c === 't') set('tcpping'); else if (o.c === 'u') set('udpping');
    else if (o.c === 'n') {
      const m = String(o.v).match(/^([+-]?\d+)/);
      if (!m || m[1].length !== String(o.v).length) { err(`rpcinfo: ${o.v} is illegal port number`); return 1; }
      portnum = +m[1] & 0xffff;
    } else if (o.c === 'a') { address = o.v; set('addrping'); } else if (o.c === 'b') set('broadcast'); else if (o.c === 'd') set('deletes');
    else if (o.c === 'l') set('addrlist'); else if (o.c === 'm') set('getstat'); else if (o.c === 's') set('dumpshort'); else if (o.c === 'T') netid = o.v;
  }
  if (errflg || (fn === 'addrping' && !netid)) { RPCINFO_USAGE.forEach(err); return 1; }
  const args = g.pos;
  if (!fn) fn = args.length > 1 ? 'progping' : 'dump';
  const usage = () => { RPCINFO_USAGE.forEach(err); throw new Exit(1); };
  const p = mkProc(io, 'rpcinfo'), dev = devOf(p);
  // getprognum / getvers
  const prognum = (s) => {
    if (/^\d+$/.test(s)) return +s >>> 0;
    if (!/^\d/.test(s) || /\D/.test(s)) {
      const e = rpcByName(s);
      if (!e) { err(`rpcinfo: ${s} is unknown service`); throw new Exit(1); }
      return e.n;
    }
    err(`rpcinfo: ${s} is illegal program number`); throw new Exit(1);
  };
  const getvers = (s) => { if (!/^[+-]?\d+$/.test(s)) { err(`rpcinfo: ${s} is illegal version number`); throw new Exit(1); } return (+s | 0) >>> 0; };
  const pstatus = (r, prog, vers) => {
    if (r.stat !== S.SUCCESS) { err(clntSperror(r, 'rpcinfo')); out(`program ${prog} version ${vers} is not available`); return -1; }
    out(`program ${prog} version ${vers} ready and waiting`);
    return 0;
  };
  try {
    switch (fn) {
      case 'pmapdump': {
        if (portnum) usage();
        if (args.length > 1) usage();
        let list;
        if (!args.length) list = rpcbLists(dev, p.st).pml;
        else {
          const cl = await ipGetclient(p, args[0], PROG.PMAP, 2, 'tcp', err);
          const r = await clntCall(p, cl, 4, '', 60);
          if (r.stat !== S.SUCCESS) {
            if (r.stat === S.PROGVERSMISMATCH || r.stat === S.PROGUNAVAIL) {
              if (r.low > 2) err(`${args[0]} does not support portmapper.  Try rpcinfo ${args[0]} instead`);
              throw new Exit(1);
            }
            err(clntSperror(r, "rpcinfo: can't contact portmapper"));
            explain(p, io, r, args[0]);
            throw new Exit(1);
          }
          list = [];
          const rd = xdrReader(r.b, r.rep.body);
          while (rd.u32()) list.push({ prog: rd.u32(), vers: rd.u32(), prot: rd.u32(), port: rd.u32() });
          clntDestroy(p, cl);
        }
        if (!list.length) { out('No remote programs registered.'); break; }
        out('   program vers proto   port  service');
        for (const e of list) {
          const nm = rpcByNumber(e.prog);
          out(`${String(e.prog).padStart(10)}${String(e.vers).padStart(5)}${(e.prot === 17 ? 'udp' : e.prot === 6 ? 'tcp' : String(e.prot)).padStart(6)}${String(e.port).padStart(7)}${nm ? '  ' + nm.name : ''}`);
        }
        break;
      }
      case 'udpping': case 'tcpping': {
        // rpcbind 1.2.6 的 ip_ping 收了 -n 卻沒有用到（照樣問 rpcbind）
        if (args.length < 2 || args.length > 3) usage();
        const proto = fn === 'udpping' ? 'udp' : 'tcp', host = args[0], prog = prognum(args[1]);
        const vers = args.length === 3 ? getvers(args[2]) : 0;
        const cl = await ipGetclient(p, host, prog, vers, proto, err);
        cl.vers = vers;
        let r = await clntCall(p, cl, 0, '', 10);
        if (args.length === 3) { const s = pstatus(r, prog, vers); explainPing(p, io, r); clntDestroy(p, cl); if (s < 0) throw new Exit(1); break; }
        await versLoop(p, io, cl, prog, r, pstatus);
        clntDestroy(p, cl);
        break;
      }
      case 'progping': {
        if (args.length < 2 || args.length > 3 || !netid) usage();
        const prog = prognum(args[1]), vers = args.length === 3 ? getvers(args[2]) : 0;
        if (!NETCONFIG.includes(netid)) { err(`rpcinfo: Could not find ${netid}`); throw new Exit(1); }
        const cr = await tpCreateNetid(p, args[0], prog, vers, netid, io);
        if (cr.ce) { err(clntSpcreateerror(cr.ce, 'rpcinfo')); explain(p, io, cr.ce, args[0]); throw new Exit(1); }
        const cl = cr.cl;
        const r = await clntCall(p, cl, 0, '', 10);
        if (args.length === 3) { const s = pstatus(r, prog, vers); explainPing(p, io, r); clntDestroy(p, cl); if (s < 0) throw new Exit(1); break; }
        await versLoop(p, io, cl, prog, r, pstatus);
        clntDestroy(p, cl);
        break;
      }
      case 'addrping': {
        if (args.length < 1 || args.length > 2 || !netid) usage();
        if (!NETCONFIG.includes(netid)) { err(`rpcinfo: Could not find ${netid}`); throw new Exit(1); }
        const prog = prognum(args[0]), vers = args.length === 2 ? getvers(args[1]) : 0;
        if (netid !== 'tcp' && netid !== 'udp') { unsupportedNetid(io, netid); throw new Exit(1); }
        const m = String(address).match(/^(\d+\.\d+\.\d+\.\d+)\.(\d+)\.(\d+)$/);
        if (!m || parseIp(m[1]) == null || +m[2] > 255 || +m[3] > 255) { err('rpcinfo: rpcinfo: no address for client handle'); throw new Exit(1); }
        const ip = parseIp(m[1]) >>> 0, port = (+m[2] << 8) | +m[3];
        // clnt_addr_create：fd 是 static 的，同一個 socket（TCP 是同一條連線）給每一個版本用
        const h = await tliCreate(p, netid, ip, port, prog, vers);
        if (h.ce) { err(clntSpcreateerror(h.ce, 'rpcinfo')); explain(p, io, h.ce, m[1]); throw new Exit(1); }
        const cl = h.cl;
        const r = await clntCall(p, cl, 0, '', 10);
        if (args.length === 2) { const s = pstatus(r, prog, vers); explainPing(p, io, r); clntDestroy(p, cl); if (s < 0) throw new Exit(1); break; }
        await versLoop(p, io, cl, prog, r, pstatus);
        clntDestroy(p, cl);
        break;
      }
      case 'dump': case 'dumpshort': {
        if (args.length > 1) usage();
        let list;
        if (!args.length) list = rpcbLists(dev, p.st).rbl;
        else {
          let cl;
          if (!netid) cl = await rpcbindCreate(p, args[0], 3);
          else {
            if (!NETCONFIG.includes(netid)) { err('rpcinfo: invalid transport: Netid not found in netconfig database'); throw new Exit(1); }
            cl = await rpcGetclnthandle(p, args[0], netid, 3, io);
          }
          if (cl.ce) { err(clntSpcreateerror(cl.ce, "rpcinfo: can't contact rpcbind")); explain(p, io, cl.ce, args[0]); throw new Exit(1); }
          const r = await clntCall(p, cl.cl, 4, '', 60);
          if (r.stat !== S.SUCCESS) { err(clntSperror(r, "rpcinfo: can't contact rpcbind: ")); explain(p, io, r, args[0]); throw new Exit(1); }
          list = [];
          const rd = xdrReader(r.b, r.rep.body);
          while (rd.u32()) list.push({ prog: rd.u32(), vers: rd.u32(), netid: rd.str(), addr: rd.str(), owner: rd.str() });
          clntDestroy(p, cl.cl);
        }
        if (!list.length) { out('No remote programs registered.'); break; }
        if (fn === 'dump') {
          out('   program version netid     address                service    owner');
          for (const e of list) {
            const nm = rpcByNumber(e.prog);
            out(`${String(e.prog).padStart(10)}${String(e.vers).padStart(5)}    ${e.netid.padEnd(9)} ${e.addr.padEnd(22)} ${(nm ? nm.name : '-').padEnd(10)} ${e.owner}`);
          }
        } else {
          // add_version / add_netid 都是插在最前面
          const rs = [];
          for (const e of list) {
            let x = rs.find((y) => y.prog === e.prog);
            if (!x) { x = { prog: e.prog, owner: e.owner, vl: [], nl: [] }; rs.push(x); }
            if (!x.vl.includes(e.vers)) x.vl.unshift(e.vers);
            if (!x.nl.includes(e.netid)) x.nl.unshift(e.netid);
          }
          out('   program version(s) netid(s)                         service     owner');
          for (const x of rs) {
            const nm = rpcByNumber(x.prog);
            out(`${String(x.prog).padStart(10)}  ${x.vl.join(',').padEnd(10)}${x.nl.join(',').padEnd(32)} ${(nm ? nm.name : '-').padEnd(11)} ${x.owner}`);
          }
        }
        break;
      }
      case 'addrlist': {
        if (args.length !== 3) usage();
        let cl;
        if (!netid) cl = await rpcbindCreate(p, args[0], 4);
        else {
          if (!NETCONFIG.includes(netid)) { err('rpcinfo: invalid transport: Netid not found in netconfig database'); throw new Exit(1); }
          cl = await rpcGetclnthandle(p, args[0], netid, 4, io);
        }
        if (cl.ce) { err(clntSpcreateerror(cl.ce, "rpcinfo: can't contact rpcbind")); explain(p, io, cl.ce, args[0]); throw new Exit(1); }
        const prog = prognum(args[1]), vers = getvers(args[2]), c = cl.cl;
        const ra = uaddrOf(c.kind, 111, fmtIp(c.ip));
        const r = await clntCall(p, c, 11, be32(prog) + be32(vers) + xstr(c.kind) + xstr(ra) + xstr(''), 60);
        if (r.stat !== S.SUCCESS) { err(clntSperror(r, "rpcinfo: can't contact rpcbind: ")); explain(p, io, r, args[0]); throw new Exit(1); }
        const list = [], rd = xdrReader(r.b, r.rep.body);
        while (rd.u32()) list.push({ maddr: rd.str(), netid: rd.str(), sem: rd.u32(), fam: rd.str(), proto: rd.str() });
        if (!list.length) out('No remote programs registered.');
        else {
          out('   program vers  tp_family/name/class    address\t\t  service');
          const nm = rpcByNumber(prog);
          for (const e of list) out(`${String(prog).padStart(10)}${String(vers).padStart(3)}    ${`${e.fam}/${e.proto}/${e.sem === 1 ? 'clts' : e.sem === 2 ? 'cots' : 'cots_ord'} `.padEnd(24)}${e.maddr.padEnd(24)} ${(nm ? nm.name : '-').padEnd(13)}`);
        }
        clntDestroy(p, c);
        break;
      }
      case 'deletes': {
        if (args.length !== 2) usage();
        if (netid && !NETCONFIG.includes(netid)) { err(`rpcinfo: netid ${netid} not supported`); throw new Exit(1); }
        const prog = prognum(args[0]), vers = getvers(args[1]);
        // rpcb_unset：走 unix socket，rpcbind 用 SO_PEERCRED 認是誰（root 是 superuser）
        if (!rpcbUnset(p.st, dev, prog, vers, netid || '', p.root ? 'superuser' : '1000')) {
          err(`rpcinfo: Could not delete registration for prog ${args[0]} version ${args[1]}`);
          io.hint(p.root ? '這個登記不能拿掉' : '只有登記的那個帳號或 root 可以拿掉一筆登記（這些是 root 的程式或核心登記的）：要 sudo');
          throw new Exit(1);
        }
        if (rpcbLists(dev, p.st).rbl.length) io.hint(`拿掉了 rpcbind 裡 ${args[0]} 版本 ${args[1]} 的登記（程式本身還在聽它的埠）：別人問 rpcbind 就找不到它。rpcbind 帶著 -w，重新啟動也不會回來，要重新開機或讓那個程式重新登記（重新啟動它）`);
        break;
      }
      case 'broadcast': {
        if (args.length !== 2) usage();
        prognum(args[0]); getvers(args[1]);
        io.hint('這個模擬沒有做 rpcinfo -b（送到每一個網段的廣播位址，靠各台 rpcbind 的 CALLIT 轉呼叫）。Ubuntu 的 rpcbind 預設沒有開 remote calls，真的跑也只會等 12 秒、什麼都沒印');
        throw new Exit(1);
      }
      case 'getstat': {
        if (args.length > 1) usage();
        io.hint('這個模擬沒有做 rpcinfo -m（rpcbind 從開機到現在每一種呼叫的次數）。看登記了哪些程式用 rpcinfo 或 rpcinfo -p');
        throw new Exit(1);
      }
      default: break;
    }
    return 0;
  } catch (x) {
    if (x === ABORT) return 130;
    if (x instanceof Exit) return x.code;
    throw x;
  }
}

/** rpcinfo 的 ip_getclient：/etc/netconfig 裡 proto 一樣的（udp、udp6 或 tcp、tcp6）一個一個試 rpcb_getaddr；失敗就印出來結束 */
async function ipGetclient(p, host, prog, vers, proto, err) {
  const ip = addr4(p, host);
  if (ip == null) { err(clntSpcreateerror({ stat: S.UNKNOWNHOST }, host)); throw new Exit(1); }
  const a = await rpcbFindaddr(p, ip, prog, vers, proto, false);
  if (a.ce) { err(clntSpcreateerror(a.ce, host)); explain(p, p.io, a.ce, host); throw new Exit(1); }
  const h = await tliCreate(p, proto, a.ip, a.port, prog, vers);
  if (h.ce) { err(clntSpcreateerror(h.ce, host)); explain(p, p.io, h.ce, host); throw new Exit(1); }
  return h.cl;
}
/** rpcinfo 的 clnt_rpcbind_create：circuit_n（tcp、tcp6）、circuit_v（tcp、tcp6）、datagram_v（udp：建 UDP 的 client 不送封包，一定成功） */
async function rpcbindCreate(p, host, vers) {
  const ip = addr4(p, host);
  if (ip == null) return { ce: { stat: S.N2AXLATEFAILURE } };
  for (let round = 0; round < 2; round++) {
    const h = await tliCreate(p, 'tcp', ip, 111, PROG.PMAP, vers);
    if (h.cl) return h;
    // tcp6：AF_INET6 的 socket 拿 IPv4 的位址去 connect，EINVAL，沒有封包
  }
  return tliCreate(p, 'udp', ip, 111, PROG.PMAP, vers);
}
/** rpcinfo -T netid 的 getclnthandle：直接連對方的 rpcbind */
async function rpcGetclnthandle(p, host, netid, vers, io) {
  const ip = addr4(p, host);
  if (ip == null) return { ce: { stat: S.N2AXLATEFAILURE } };
  // getaddrinfo 沒有指定 family：IPv4 的位址。tcp6 的 socket 拿它去 connect 是 EINVAL；udp6 的 client 建得起來（不連），sendto 的時候才 EINVAL
  if (netid === 'tcp6' || netid === 'udp6') p.notes.push({ k: 'v6', netid, host });
  if (netid === 'tcp6') return { ce: { stat: S.SYSTEMERROR, en: 22, errno: 'Invalid argument' } };
  if (netid === 'udp6') return { cl: { kind: 'bad', fail: { stat: S.CANTSEND, en: 22, errno: 'Invalid argument' }, ip, prog: PROG.PMAP, vers } };
  if (netid !== 'tcp' && netid !== 'udp') { unsupportedNetid(io, netid); throw new Exit(1); }
  return tliCreate(p, netid, ip, 111, PROG.PMAP, vers);
}
/** rpcinfo -T netid host prog：clnt_tp_create */
async function tpCreateNetid(p, host, prog, vers, netid, io) {
  if (netid === 'tcp6' || netid === 'udp6') return { ce: { stat: S.UNKNOWNHOST } };
  if (netid !== 'tcp' && netid !== 'udp') { unsupportedNetid(io, netid); throw new Exit(1); }
  const ip = addr4(p, host);
  if (ip == null) return { ce: { stat: S.UNKNOWNHOST } };
  return tpCreate(p, ip, prog, vers, netid);
}
const unsupportedNetid = (io, netid) => io.hint(`這個模擬的 rpcinfo 只做了 IPv4 的 tcp 與 udp：netid ${netid}（${netid === 'local' || netid === 'unix' ? 'unix socket' : netid === 'rawip' ? '沒有 RPC 會用的 raw IP' : 'IPv6'}）沒有做`);
/** 沒給版本：先呼叫版本 0 拿到對方支援的範圍（PROG_MISMATCH 的 low、high），再每一個版本 ping 一次 */
async function versLoop(p, io, cl, prog, r, pstatus) {
  let lo, hi;
  if (r.stat === S.PROGVERSMISMATCH) { lo = r.low; hi = r.high; }
  else if (r.stat === S.SUCCESS) {
    cl.vers = 0xffffffff;
    const r2 = await clntCall(p, cl, 0, '', 10);
    if (r2.stat === S.PROGVERSMISMATCH) { lo = r2.low; hi = r2.high; }
    else if (r2.stat === S.SUCCESS) { lo = 0; hi = 0xffffffff; }
    else { pstatus(r2, prog, 0xffffffff); clntDestroy(p, cl); throw new Exit(1); }
  } else { pstatus(r, prog, 0); explainPing(p, io, r); clntDestroy(p, cl); throw new Exit(1); }
  let fail = false;
  for (let v = lo; v <= hi && v - lo < 64; v++) {
    cl.vers = v;
    const x = await clntCall(p, cl, 0, '', 10);
    if (pstatus(x, prog, v) < 0) fail = true;
  }
  if (fail) { clntDestroy(p, cl); throw new Exit(1); }
}

// ───────────────────────── 說明 ─────────────────────────
const ICMP_TXT = { U: 'Port Unreachable（那個埠沒有程式在聽）', H: 'Host Unreachable', N: 'Network Unreachable', A: 'Communication Administratively Prohibited（防火牆擋掉）' };
/** 為什麼失敗：照發生的順序，一樣的只說一次 */
function explain(p, io, e, host) {
  const nr = p.notes.find((x) => x.k === 'notreg');
  if (e.stat === S.PROGNOTREGISTERED && nr) { io.hint(notregText(p, nr, host)); return; }
  if (e.stat === S.UNKNOWNHOST || e.stat === S.N2AXLATEFAILURE) { io.hint(`${host} 解析不出 IPv4 位址`); return; }
  const parts = [], whys = new Set();
  // 一樣的原因（路上丟掉了）第二次只說「同一個原因」
  const why = (w) => { if (!w) return ''; if (whys.has(w)) return '（同一個原因）'; whys.add(w); return `（${w}）`; };
  for (const x of p.notes) {
    let t = null;
    if (x.k === 'arp') t = `問不到 ${fmtIp(x.ip)} 的 MAC（ARP 問了三次都沒有人回：那個位址上沒有主機，或主機沒開）`;
    else if (x.k === 'syn') t = `TCP ${x.port} 的 SYN 一直沒有回應${why(x.why || '路上有東西把封包丟掉了')}，connect() 照核心的重送等到放棄（127 秒）`;
    else if (x.k === 'rst') t = `TCP ${x.port} 被拒絕：${x.why || '那台沒有程式在聽'}`;
    else if (x.k === 'icmp') t = `UDP ${x.port} 收到 ICMP ${ICMP_TXT[x.code] || 'Destination Unreachable'}：libtirpc 從 socket 的錯誤佇列（IP_RECVERR）讀到，就是 Unable to receive`;
    else if (x.k === 'udp-silent') t = `UDP ${x.port} 送出去沒有回應${why(x.why)}：每 15 秒用同一個 xid 重送，到了時限就放棄`;
    else if (x.k === 'noroute') t = `沒有往 ${fmtIp(x.ip)} 的路由：sendto() 馬上失敗`;
    else if (x.k === 'lost') t = `連線建立了，送出去的 RPC 呼叫或回應在路上不見了${why(x.why)}`;
    else if (x.k === 'fallback') t = 'TCP 不行，改用 UDP 再試一次';
    else if (x.k === 'lo-refused') t = `連的是自己（${fmtIp(x.ip)}，走 lo）：這台的 ${x.proto.toUpperCase()} ${x.port} 沒有程式在聽${x.port === 111 ? '（沒有 rpcbind）' : ''}`;
    else if (x.k === 'v6') t = `rpcinfo 用 getaddrinfo 查 ${x.host} 拿到的是 IPv4 的位址，${x.netid} 的 socket 是 IPv6 的：送不出去（EINVAL）。問 IPv4 的位址用 -T ${x.netid.slice(0, 3)}`;
    if (t && !parts.includes(t)) parts.push(t);
  }
  if (parts.length) io.hint(parts.join('；'));
}
/** rpcbind 回答了，但那個程式（這個版本、這個 transport）沒有登記：看那一台到底登記了什麼 */
function notregText(p, nr, host) {
  const d = nr.dev && p.st.devices[nr.dev], L = d ? rpcbLists(d, p.st) : null, nm = rpcByNumber(nr.prog), name = nm ? nm.name : String(nr.prog);
  const base = `${host} 的 rpcbind 回答了，但 ${name}（${nr.prog}）版本 ${nr.vers} 沒有在 ${nr.netid} 上登記`;
  if (!L) return base + `（rpcinfo -p ${host} 看它登記了哪些）`;
  const mine = L.rbl.filter((x) => x.prog === nr.prog && !x.netid.endsWith('6') && x.netid !== 'local');
  if (!mine.length) {
    if (nr.prog === PROG.MOUNT && !rpcSocks(d).nfs) return base + `：${d.name} 不是 NFS 伺服器，只有 nfs-common 帶的 rpcbind，沒有 mountd`;
    return base + `：${d.name} 的 rpcbind 裡根本沒有這個程式（rpcinfo -p ${host} 看它登記了哪些）`;
  }
  const nets = [...new Set(mine.map((x) => x.netid))], vers = [...new Set(mine.map((x) => x.vers))].sort((x, y) => x - y);
  if (!nets.includes(nr.netid)) return base + `：它只登記了 ${nets.join('、')}${nr.prog === PROG.NFS || nr.prog === PROG.NFS_ACL ? '（Ubuntu 24.04 的 nfsd 預設不開 UDP：/etc/nfs.conf 的 [nfsd] udp=n）' : ''}`;
  return base + `：它登記的版本是 ${vers.join('、')}`;
}
function explainPing(p, io, r) {
  if (r.stat === S.PROGVERSMISMATCH) io.hint(`那個程式在，但不支援這個版本：它支援 ${r.low} 到 ${r.high}`);
  else if (r.stat === S.PROGUNAVAIL) io.hint('那個埠上的程式不是這個程式號碼（rpcbind 的登記可能過時了）');
}
