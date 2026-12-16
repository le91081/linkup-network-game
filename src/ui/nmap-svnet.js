// nmap -sV 的網路這一層（ui/nmap-sv.js 的 net）：nsock 的 connect / write / read / close，對方是 ui/nmap-srv.js 的伺服器模型。
//   makeNet(連線的方式, 線路, 找伺服器)：伺服器什麼時候回什麼（往返時間、程式處理的時間）、SSL 的交握、TLS 紀錄的大小、誰先關
//   gameNet(...)：遊戲裡用的 —— 每一個區段都是真的封包（transact 建立連線、flowSend / flowPush 送資料、closeFlow 關掉），
//     擷取、ACL 與防火牆的計數、路上的連線表、對方的 ss 與 journal 都照算，時間照 nmap 送出的那一刻排（wire.js 的 exactDone）
//   offNet(...)：產生器用的 —— 不走網路，直接叫伺服器模型（固定的往返時間）
import { transact, flowSend, flowPush, closeFlow, connErrno } from '../engine/sim.js';
import { rttSamples } from '../engine/latency.js';
import { exactDone } from '../engine/wire.js';
import { isOwn } from '../engine/nmapscan.js';
import { sockMark } from '../engine/socks.js';
import { srvAt, tlsShake, tlsWrap, TLS_CLOSE } from './nmap-srv.js';

/** 一個 TCP 區段最多裝多少（MSS 1460 減掉時間戳記選項的 12 個位元組） */
const SEG = 1448;
const ERRNO_OF = { refused: 'ECONNREFUSED', netunreach: 'ENETUNREACH', hostunreach: 'EHOSTUNREACH', denied: 'EACCES', noproto: 'ENOPROTOOPT', reset: 'ECONNRESET' };

/**
 * net 的共同部分。connect(iod, t) → { ok, rtt, at, status, errno, reset, w }（TCP 層：w 是線路上的這條連線），
 * wire = { send(c, 位元組, t) → 送到了沒, push(c, 位元組, 到達的時間), close(c, t, { peerFin, rst }) }，modelFor(iod, 連線) → srvAt 的結果
 */
export function makeNet(connect, wire, modelFor) {
  const net = { io: null };
  const io = () => net.io;
  // 伺服器的回應：dt 是一個接一個的（處理完上一個才做下一個），到 nmap 這台再加半個往返時間
  function serve(c, evs, t0) {
    let t = t0;
    for (const e of evs || []) {
      t += e.dt || 0;
      const T = t + c.rtt / 2;
      if (e.d != null && e.d !== '') io().at(T, () => { if (c.closed) return; wire.push(c, c.tls ? tlsWrap(e.d, `${c.seed}:s${c.ns++}`) : e.d, T); io().push(c.iod, { d: e.d }); });
      if (e.close) {
        io().at(T, () => {
          if (c.closed || c.peerFin != null) return;
          if (e.close === 'rst') { c.reset = true; io().push(c.iod, { err: 'ECONNRESET' }); return; }
          if (c.tls) wire.push(c, TLS_CLOSE(`${c.seed}:z`), T); // SSL_shutdown：先送 close_notify
          c.peerFin = T;
          io().push(c.iod, { eof: true });
        });
      }
    }
  }
  // 伺服器回的第一個東西（資料或關掉）什麼時候到 nmap 這台；都沒有是 null
  const firstAt = (c, evs, t0) => {
    let t = t0;
    for (const e of evs || []) { t += e.dt || 0; if ((e.d != null && e.d !== '') || e.close) return t + c.rtt / 2; }
    return null;
  };
  net.connect = (iod, t, ssl, tmo) => {
    const cn = connect(iod, t, ssl, tmo);
    if (!cn.ok) return { at: cn.at, ok: false, status: cn.status, errno: cn.errno };
    const rtt = cn.rtt, c = (iod.c = { iod, w: cn.w, rtt, closed: false, peerFin: null, tls: null, key: 'none', seed: `${iod.svc.ip}:${iod.svc.port}#${iod.id}`, ns: 0, sent: '' });
    // 連上了馬上被重設（負載平衡器那種 full proxy 後面沒有伺服器、Docker 的 docker-proxy 連不到容器）
    if (cn.reset) { c.reset = true; io().at(t + rtt + 0.0002, () => { if (!c.closed) io().push(iod, { err: 'ECONNRESET' }); }); return { at: t + rtt, ok: true }; }
    const m = modelFor(iod, cn);
    if (!m) return { at: t + rtt, ok: true };
    c.key = m.key;
    const accept = t + rtt + rtt / 2; // 第三個封包（ACK）到了對方，accept() 才回來
    if (!ssl) { c.sess = m.raw(); serve(c, c.sess.open(accept), accept); return { at: t + rtt, ok: true }; }
    if (!m.tls) {
      // 對方根本不講 TLS：ClientHello 送過去，回來的不是 ServerHello（先講話的服務一連上就送歡迎訊息、HTTP 回 400…）—— SSL_connect 失敗；
      // 什麼都不回的服務就一直等到逾時（nsock 的 SSL 連線逾時）
      c.sess = m.raw();
      const hs = tlsShake({ certLen: 900 }, c.seed);
      const t1 = t + rtt + 0.00004, tr = t1 + rtt / 2;
      io().at(t1, () => { if (!c.closed) wire.send(c, hs.ch, t1); });
      const openEv = c.sess.open(accept) || [];
      serve(c, openEv, accept);
      let errAt = firstAt(c, openEv, accept);
      if (errAt == null) { const dataEv = c.sess.data(hs.ch, tr) || []; serve(c, dataEv, tr); errAt = firstAt(c, dataEv, tr); }
      if (errAt == null) return { at: t + (tmo ?? 8), ok: false, status: 'TIMEOUT' };
      return { at: Math.max(errAt, t1 + rtt) + 0.0004, ok: false, status: 'ERROR', errno: 'EIO' };
    }
    // nsock_connect_ssl：TCP 連上之後 OpenSSL 的 TLS 1.3 交握（ClientHello → 伺服器的整批 → ChangeCipherSpec + Finished），之後伺服器送兩張 NewSessionTicket
    const hs = tlsShake(m.tls, c.seed);
    const t1 = t + rtt + 0.00004;
    const tSF = t1 + rtt + 0.0008 + (m.tls.certLen || 900) / 2e6; // 伺服器簽章（RSA 2048）要一點時間
    const t2 = tSF + 0.00025;
    io().at(t1, () => { if (!c.closed) wire.send(c, hs.ch, t1); });
    io().at(tSF, () => { if (!c.closed) wire.push(c, hs.sf, tSF); });
    io().at(t2, () => { if (!c.closed) wire.send(c, hs.cf, t2); });
    if (hs.tk) io().at(t2 + rtt + 0.0001, () => { if (!c.closed) wire.push(c, hs.tk, t2 + rtt + 0.0001); });
    c.tls = m.tls;
    c.sess = m.app();
    serve(c, c.sess.open(t2 + rtt / 2), t2 + rtt / 2);
    return { at: t2, ok: true };
  };
  net.send = (iod, data, t) => {
    const c = iod.c;
    if (!c || c.closed || c.reset) return;
    if (c.sent.length < 512) c.sent += data.slice(0, 512 - c.sent.length);
    const ok = wire.send(c, c.tls ? tlsWrap(data, `${c.seed}:c${c.ns++}`) : data, t);
    if (!ok || !c.sess || c.peerFin != null) return;
    serve(c, c.sess.data(data, t + c.rtt / 2), t + c.rtt / 2);
  };
  net.close = (iod, t, rst) => {
    const c = iod.c;
    if (!c || c.closed) return;
    c.closed = true;
    if (c.reset) return;
    if (c.tls && c.peerFin == null) wire.send(c, TLS_CLOSE(`${c.seed}:y`), t);
    wire.close(c, t, { peerFin: c.peerFin, rst });
  };
  return net;
}

/** 時鐘暫時撥到 t、這一段的封包照 nmap 的精確時間排（engine/wire.js）；rtt 是往返時間（秒），或從結果算出來的函式 */
function exact(state, from, t, fn, rtt) {
  const now = state.clock || 0, keep = state.dyn.replay, e = { from, t, phase: 0 };
  state.clock = t;
  state.dyn.replay = { exact: e };
  let r;
  try { r = fn(); } finally { state.clock = now; if (keep) state.dyn.replay = keep; else delete state.dyn.replay; }
  exactDone(e, typeof rtt === 'function' ? rtt(r) : rtt);
  return r;
}
/** 這條連線的往返時間（秒）：SYN 與 SYN-ACK 那一趟（engine/nmapscan.js 的算法） */
function rttOf(state, r, own) {
  if (own) return (0.05 + Math.random() * 0.06) / 1000;
  const k = (r.hops || []).findIndex((h) => !h.wave && h.proto !== 'arp' && (h.reply || h.err));
  return rttSamples(state, { ...r, hops: k < 0 ? r.hops : r.hops.slice(0, k) }, 1)[0] / 1000;
}

/**
 * 遊戲裡的 net：st() 是現在的狀態，devId 是跑 nmap 的這台，msAt(t) 把模擬時間換成毫秒（HTTP 的 Date 標頭）
 */
export function gameNet(st, devId, msAt) {
  let cur = 0;
  const newCid = (s) => 'c' + (s.dyn.cseq = (s.dyn.cseq || 0) + 1);
  const connect = (iod, t, ssl, tmo) => {
    const s = st(), svc = iod.svc, cid = newCid(s), own = isOwn(s.devices[devId], svc.host.ip);
    let rtt = 0.0005;
    cur = t;
    const r = exact(s, devId, t, () => transact(s, devId, { proto: 'tcp', dst: svc.host.ip, dport: svc.port, keep: cid, comm: 'nmap' }), (x) => (rtt = rttOf(s, x, own)));
    if (r.ok) return { ok: true, rtt, w: { cid, to: r.responder, dst: svc.host.ip, dport: svc.port, src: r.srcIp, sport: r.sport, back: r.back, seen: r.seenSrc ?? r.srcIp, cs: 0, sr: 0 } };
    // 負載平衡器（full proxy）先完成交握，後面沒有伺服器才重設
    if (r.reset && r.responder) return { ok: true, rtt, reset: true };
    if (r.eperm) return { ok: false, at: t + 0.00002, status: 'ERROR', errno: 'EPERM' };
    const e = connErrno(r, devId);
    // 什麼都沒收到：nsock 等到逾時（服務偵測是 5 秒、SSL 8 秒；NSE 是腳本自己給的）就放棄
    if (e === 'timeout') return { ok: false, at: t + (tmo ?? (ssl ? 8 : 5)), status: 'TIMEOUT' };
    // 同一個網段上問不到 MAC：核心問三次（3 秒）才讓 connect() 失敗
    if (e === 'hostunreach' && r.failDev === devId && r.failCode === 'H') return { ok: false, at: t + 3, status: 'ERROR', errno: 'EHOSTUNREACH' };
    return { ok: false, at: t + rtt, status: 'ERROR', errno: ERRNO_OF[e] || 'ECONNREFUSED' };
  };
  const wire = {
    send(c, bytes, t) {
      const s = st(), w = c.w;
      if (!w) return true;
      for (let i = 0, k = 0; i < bytes.length; i += SEG, k++) {
        const d = bytes.slice(i, i + SEG), at = t + k * 0.000012;
        const r = exact(s, devId, at, () => flowSend(s, devId, { cid: w.cid, to: w.to, src: w.src, sport: w.sport, dst: w.dst, dport: w.dport, data: { kind: 'raw', b: d, ...(c.tls ? { tls13: true } : {}) }, echo: null,
          tcp: { seq: 1 + w.cs, ackno: 1 + w.sr }, rtcp: { seq: 1 + w.sr, ackno: 1 + w.cs + d.length } }), c.rtt);
        w.cs += d.length;
        if (!r.ok) return false;
      }
      return true;
    },
    push(c, bytes, T) {
      const s = st(), w = c.w;
      if (!w) return;
      for (let i = 0, k = 0; i < bytes.length; i += SEG, k++) {
        const d = bytes.slice(i, i + SEG), at = T + k * 0.000012;
        exact(s, devId, at - c.rtt, () => flowPush(s, { cid: w.cid, from: devId, to: w.to, src: w.src, sport: w.sport, dst: w.dst, dport: w.dport, back: w.back, data: { kind: 'raw', b: d, ...(c.tls ? { tls13: true } : {}) },
          tcp: { seq: 1 + w.sr, ackno: 1 + w.cs }, atcp: { seq: 1 + w.cs, ackno: 1 + w.sr + d.length } }), c.rtt);
        w.sr += d.length;
      }
    },
    close(c, t, { peerFin, rst }) {
      const s = st(), w = c.w;
      if (!w) return;
      // sshd（Ubuntu 24.04 的 OpenSSH 9.6）：用戶端還沒送自己的版本字串就關了，或送來的第一行不是 SSH- 開頭（engine/journal.js）
      if (c.key === 'sshd') sockMark(s, w.cid, { kex: !c.sent ? { closed: true } : /^SSH-/.test(c.sent) ? null : { bad: c.sent.split(/\r?\n/)[0] } });
      const ends = { from: devId, to: w.to, src: w.src, sport: w.sport, dst: w.dst, dport: w.dport, sent: w.cs, got: w.sr };
      if (rst) { exact(s, devId, t, () => closeFlow(s, w.cid), c.rtt); return; }
      if (peerFin != null) exact(s, devId, peerFin - c.rtt, () => closeFlow(s, w.cid, { ...ends, peerFirst: true, back: w.back }), c.rtt);
      else exact(s, devId, t, () => closeFlow(s, w.cid, ends), c.rtt);
    },
  };
  const net = makeNet(connect, wire, (iod, cn) => {
    const svc = iod.svc;
    return srvAt(st(), cn.w.to, svc.host.ip, svc.port, { now: () => msAt(cur), src: cn.w.seen });
  });
  // 伺服器模型處理資料的那一刻（HTTP 的 Date）
  const send = net.send, conn = net.connect;
  net.send = (iod, data, t) => { cur = t; return send(iod, data, t); };
  net.connect = (iod, t, ssl, tmo) => { cur = t; return conn(iod, t, ssl, tmo); };
  return net;
}

/** 產生器用的 net：model(svc) 給伺服器模型（null 是連不上），往返時間固定 */
export function offNet(model, rtt = 0.0008) {
  const connect = (iod, t) => {
    const m = model(iod.svc);
    if (m === null) return { ok: false, at: t + rtt, status: 'ERROR', errno: 'ECONNREFUSED' };
    return { ok: true, rtt, w: null, m, reset: m && m.reset };
  };
  const wire = { send: () => true, push: () => {}, close: () => {} };
  return makeNet(connect, wire, (iod, cn) => cn.m);
}
