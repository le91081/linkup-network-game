// nmap -sV 的網路這一層（ui/nmap-sv.js 的 net）：nsock 的 connect / write / read / close，對方是 ui/nmap-srv.js 的伺服器模型。
//   makeNet(連線的方式, 線路, 找伺服器)：伺服器什麼時候回什麼（往返時間、程式處理的時間）、SSL 的交握、TLS 紀錄的大小、誰先關
//   gameNet(...)：遊戲裡用的 —— 每一個區段都是真的封包（transact 建立連線、flowSend / flowPush 送資料、closeFlow 關掉），
//     擷取、ACL 與防火牆的計數、路上的連線表、對方的 ss 與 journal 都照算，時間照 nmap 送出的那一刻排（wire.js 的 exactDone）
//   offNet(...)：產生器用的 —— 不走網路，直接叫伺服器模型（固定的往返時間）
import { transact, flowSend, flowPush, closeFlow, connErrno } from '../engine/sim.js';
import { UNREACH_CODE } from '../engine/sim/forward.js';
import { udpServe, dtlsRecords, dtlsClientHello, dtlsClientFlight } from '../engine/udpsrv.js';
import { rttSamples } from '../engine/latency.js';
import { exactDone } from '../engine/wire.js';
import { isOwn, srcFor, icmpLimiter } from '../engine/nmapscan.js';
import { sockMark, sockSshDie } from '../engine/socks.js';
import { srvAt, tlsShake, tlsWrap, TLS_CLOSE } from './nmap-srv.js';

/** 一個 TCP 區段最多裝多少（MSS 1460 減掉時間戳記選項的 12 個位元組） */
const SEG = 1448;
const ERRNO_OF = { refused: 'ECONNREFUSED', netunreach: 'ENETUNREACH', hostunreach: 'EHOSTUNREACH', denied: 'EACCES', noproto: 'ENOPROTOOPT', reset: 'ECONNRESET' };

/**
 * net 的共同部分。connect(iod, t) → { ok, rtt, at, status, errno, reset, w }（TCP 層：w 是線路上的這條連線），
 * wire = { send(c, 位元組, t) → 送到了沒, push(c, 位元組, 到達的時間), close(c, t, { peerFin, rst }) }，modelFor(iod, 連線) → srvAt 的結果
 */
/** nsock_iod_set_hostname：-sV 是目標用名稱指定的才帶（TargetName），NSE 是 host.targetname；明文連線沒有 SNI */
const sniOf = (iod) => (!iod.ssl ? null : iod.svc.sni !== undefined ? iod.svc.sni : (iod.svc.host && iod.svc.host.typed) || null);

export function makeNet(connect, wire, modelFor) {
  const net = { io: null };
  const io = () => net.io;
  // 伺服器的回應：dt 是一個接一個的（處理完上一個才做下一個），到 nmap 這台再加半個往返時間
  function serve(c, evs, t0) {
    let t = t0;
    for (const e of evs || []) {
      t += e.dt || 0;
      const T = t + c.rtt / 2;
      // when：到了那一刻伺服器才決定送不送（vsftpd 等資料連線，等到逾時才回 425）
      if (e.when) { const tw = t; io().at(T, () => { if (!c.closed && e.when(tw)) { wire.push(c, c.tls ? tlsWrap(e.d, `${c.seed}:s${c.ns++}`) : e.d, T); io().push(c.iod, { d: e.d }); } }); continue; }
      // 排好的回應（reconnect_ssl 要知道還在路上的資料與關掉）
      if ((e.d != null && e.d !== '') || e.close) (c.sched ||= []).push({ T, data: e.d != null && e.d !== '', close: e.close || null });
      if (e.d != null && e.d !== '') io().at(T, () => { if (c.closed) return; wire.push(c, c.tls ? tlsWrap(e.d, `${c.seed}:s${c.ns++}`) : e.d, T); io().push(c.iod, { d: e.d }); });
      if (e.close) {
        io().at(T, () => {
          if (c.closed || c.peerFin != null) return;
          if (e.close === 'rst') { c.reset = true; io().push(c.iod, { err: 'ECONNRESET' }); return; }
          if (c.tls) wire.push(c, TLS_CLOSE(`${c.seed}:z`), T); // SSL_shutdown：先送 close_notify
          c.peerFin = T;
          if (wire.fin) wire.fin(c, T);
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
    if (cn.reset) {
      c.reset = true;
      const rstAt = t + rtt + 0.0002;
      // SSL 連線：TCP 連上、ClientHello 送出去就被重設 → SSL_connect 是 SSL_ERROR_SYSCALL（錯誤佇列是空的），nsock 當作 EIO 失敗
      if (ssl) return { at: rstAt + 0.0004, ok: false, status: 'ERROR', errno: 'EIO', sslErr: SSL_ERR.none };
      io().at(rstAt, () => { if (!c.closed) io().push(iod, { err: 'ECONNRESET' }); });
      return { at: t + rtt, ok: true };
    }
    iod.ssl = !!ssl; // SSL 連線才有 SNI
    const m = modelFor(iod, cn);
    if (!m) return { at: t + rtt, ok: true };
    c.key = m.key;
    const accept = t + rtt + rtt / 2; // 第三個封包（ACK）到了對方，accept() 才回來
    if (!ssl) {
      c.sess = m.raw();
      // 伺服器自己在別的時候送的（FTP 的資料連線：控制連線收到 LIST 才送目錄）
      if (c.sess.attach) c.sess.attach((evs, t0) => serve(c, evs, t0));
      serve(c, c.sess.open(accept), accept);
      return { at: t + rtt, ok: true };
    }
    if (!m.tls) {
      // 對方根本不講 TLS：ClientHello 送過去，回來的不是 ServerHello（先講話的服務一連上就送歡迎訊息、HTTP 回 400…）—— SSL_connect 失敗；
      // 什麼都不回的服務就一直等到逾時（nsock 的 SSL 連線逾時）
      c.sess = m.raw();
      const hs = tlsShake({ certLen: 900, sni: sniOf(iod) }, c.seed);
      const t1 = t + rtt + 0.00004, tr = t1 + rtt / 2;
      io().at(t1, () => { if (!c.closed) wire.send(c, hs.ch, t1); });
      const openEv = c.sess.open(accept) || [];
      serve(c, openEv, accept);
      let errAt = firstAt(c, openEv, accept), evs = openEv;
      if (errAt == null) { const dataEv = c.sess.data(hs.ch, tr) || []; serve(c, dataEv, tr); errAt = firstAt(c, dataEv, tr); evs = dataEv; }
      if (errAt == null) return { at: t + (tmo ?? 8), ok: false, status: 'TIMEOUT' };
      // OpenSSL 的錯誤（nsock 在 handle_connect_result 印出來）：回來的不是 TLS 紀錄 → wrong version number；
      // 先關掉 → unexpected eof while reading；被重設是 SSL_ERROR_SYSCALL，錯誤佇列是空的
      const e = evs.find((x) => (x.d != null && x.d !== '') || x.close);
      const sslErr = e.d != null && e.d !== '' ? SSL_ERR.version : e.close === 'rst' ? SSL_ERR.none : SSL_ERR.eof;
      return { at: Math.max(errAt, t1 + rtt) + 0.0004, ok: false, status: 'ERROR', errno: 'EIO', sslErr };
    }
    // nsock_connect_ssl：TCP 連上之後 OpenSSL 的 TLS 1.3 交握，之後伺服器送 NewSessionTicket（OpenSSL 的伺服器兩張；Go 的一張，跟第一批一起）
    const t2 = shake(c, tlsShake(m.tls, c.seed), m.tls, t + rtt + 0.00004);
    c.tls = m.tls;
    c.sess = m.app();
    serve(c, c.sess.open(t2 + rtt / 2), t2 + rtt / 2);
    return { at: t2, ok: true };
  };
  /**
   * nsock_reconnect_ssl（socket:reconnect_ssl，STARTTLS 之後）：在連好的 TCP 上做 OpenSSL 的交握。伺服器在等交握（伺服器模型的 starttls() 回它的 TLS 設定）
   * 就跟 SSL 連線的交握一樣；不在等的話 ClientHello 只是一般的資料，回來的不是 ServerHello、先關掉或被重設就失敗，什麼都沒回就等到逾時。
   * consumed：失敗的時候 OpenSSL 從 socket 讀走了幾個位元組（一個紀錄的標頭，5 個），剩下的還在核心的緩衝區裡（關掉的時候是 RST）
   */
  net.reconnect = (iod, t, tmo) => {
    const c = iod.c;
    if (!c || c.closed) return { at: t, ok: false, status: 'ERROR', errno: 'EBADF', sslErr: SSL_ERR.none };
    const rtt = c.rtt, t1 = t + 0.00004;
    // 已經被重設：送 ClientHello 失敗（EPIPE / ECONNRESET），SSL_ERROR_SYSCALL；對方先關了：讀到 EOF
    if (c.reset) return { at: t1, ok: false, status: 'ERROR', errno: 'EIO', sslErr: SSL_ERR.none };
    iod.ssl = true; // 有 SNI 了
    const up = c.sess && c.sess.starttls ? c.sess.starttls() : null;
    if (c.peerFin != null) {
      const ch = tlsShake({ certLen: 900, sni: sniOf(iod) }, `${c.seed}:r`).ch;
      io().at(t1, () => { if (!c.closed) wire.send(c, ch, t1); });
      return { at: t1 + rtt + 0.0004, ok: false, status: 'ERROR', errno: 'EIO', sslErr: SSL_ERR.eof };
    }
    if (!up) {
      // OpenSSL 讀到的第一個東西：socket 裡還沒讀的資料、之前的回應還在路上的、ClientHello 引起的回應
      const hs = tlsShake({ certLen: 900, sni: sniOf(iod) }, `${c.seed}:r`), tr = t1 + rtt / 2;
      io().at(t1, () => { if (!c.closed) wire.send(c, hs.ch, t1); });
      const evs = (c.sess && c.sess.data(hs.ch, tr)) || [];
      const was = (c.sched || []).filter((x) => x.T > t);
      serve(c, evs, tr);
      const unread = iod.sock && iod.sock.buf ? iod.sock.buf.length : 0;
      const fresh = firstAt(c, evs, tr), e = evs.find((x) => (x.d != null && x.d !== '') || x.close);
      const cand = [...(unread ? [{ T: t1, data: true }] : []), ...was, ...(fresh != null ? [{ T: fresh, data: e.d != null && e.d !== '', close: e.close || null }] : [])].sort((a, b) => a.T - b.T);
      if (!cand.length) return { at: t + (tmo ?? 8), ok: false, status: 'TIMEOUT' };
      const f = cand[0];
      return { at: Math.max(f.T, t1 + rtt) + 0.0004, ok: false, status: 'ERROR', errno: 'EIO', sslErr: f.data ? SSL_ERR.version : f.close === 'rst' ? SSL_ERR.none : SSL_ERR.eof, consumed: f.data ? 5 : 0 };
    }
    const tl = { ...up, sni: sniOf(iod) };
    const t2 = shake(c, tlsShake(tl, `${c.seed}:r`), tl, t1);
    c.tls = tl;
    return { at: t2, ok: true };
  };
  /**
   * OpenSSL 的 TLS 1.3 交握在線路上（t1 送 ClientHello）：伺服器在 HelloRetryRequest 的話先一趟（HelloRetryRequest + ChangeCipherSpec →
   * ChangeCipherSpec + 第二個 ClientHello），再來是伺服器的整批（簽章要一點時間）→ 用戶端的 Finished，之後伺服器送 NewSessionTicket。回傳用戶端交握完的時間
   */
  const shake = (c, hs, tl, t1) => {
    const rtt = c.rtt;
    io().at(t1, () => { if (!c.closed) wire.send(c, hs.ch, t1); });
    let tc = t1;
    if (hs.hrr) {
      const tH = t1 + rtt + 0.0003;
      tc = tH + 0.0002;
      io().at(tH, () => { if (!c.closed) wire.push(c, hs.hrr, tH); });
      io().at(tc, () => { if (!c.closed) wire.send(c, hs.ch2, tc); });
    }
    const tSF = tc + rtt + 0.0008 + (tl.certLen || 900) / 2e6, t2 = tSF + 0.00025;
    io().at(tSF, () => { if (!c.closed) wire.push(c, hs.sf, tSF); });
    io().at(t2, () => { if (!c.closed) wire.send(c, hs.cf, t2); });
    if (hs.tk) io().at(t2 + rtt + 0.0001, () => { if (!c.closed) wire.push(c, hs.tk, t2 + rtt + 0.0001); });
    return t2;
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
    // 伺服器那邊知道連線關了的那一刻（vsftpd 的連線數）
    if (c.sess && c.sess.end) c.sess.end(t + c.rtt / 2);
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

/** OpenSSL 3.0 的 ERR_error_string（收到的警告：SSL_AD_REASON_OFFSET 1000 加上警告的代碼） */
export const SSL_ERR = {
  version: 'error:0A00010B:SSL routines::wrong version number', eof: 'error:0A000126:SSL routines::unexpected eof while reading', none: 'error:00000000:lib(0)::reason(0)',
  alert: (desc) => `error:${(0x0a000000 + 1000 + desc).toString(16).toUpperCase().padStart(8, '0')}:SSL routines::${{ 10: 'sslv3 alert unexpected message', 40: 'sslv3 alert handshake failure', 42: 'sslv3 alert bad certificate', 46: 'sslv3 alert certificate unknown', 48: 'tlsv1 alert unknown ca', 70: 'tlsv1 alert protocol version', 80: 'tlsv1 alert internal error' }[desc] || 'reason(' + (1000 + desc) + ')'}`,
};
/**
 * connect() 過的 UDP socket 收到 ICMP 錯誤：Linux 只把「硬」錯誤交給程式（__udp4_lib_err 的 icmp_err_convert 裡 fatal 的那幾種），
 * 下一次讀的時候讀到這個錯誤；Network / Host Unreachable、Time Exceeded 這些不算，程式什麼都不知道
 */
const UDP_ERR = { 2: 'ENOPROTOOPT', 3: 'ECONNREFUSED', 6: 'ENETUNREACH', 7: 'EHOSTDOWN', 8: 'ENONET', 9: 'ENETUNREACH', 10: 'EHOSTUNREACH', 13: 'EHOSTUNREACH', 14: 'EHOSTUNREACH', 15: 'EHOSTUNREACH' };
/**
 * nsock 的 UDP（nsock_connect_udp）：connect() 只是在核心裡記下對方（選一個暫時的來源埠），不送封包，馬上成功。
 * 每一次 write 是一個真的 UDP 封包（transact：對方的程式看內容決定回不回，engine/udpsrv.js）；回應從對方的那個埠回來才收得到，
 * 從別的埠回來的（tftpd 的子程序）核心不交給這個 socket、回 ICMP Port Unreachable
 */
function udpNet(st, devId, io) {
  // 一個資料包送出去：{ r（transact 的結果）, rtt（秒）, err（connect 過的 socket 讀得到的 ICMP 錯誤） }
  function xmit(iod, data, t) {
    const s = st(), u = iod.u, svc = iod.svc, me = s.devices[devId], own = isOwn(me, svc.host.ip);
    let rtt = 0.0005;
    const r = exact(s, devId, t, () => transact(s, devId, { proto: 'udp', dst: svc.host.ip, dport: svc.port, sport: u.sport, size: 28 + data.length, data: { kind: 'raw', b: data }, comm: 'nmap',
      serve: (d, p) => udpServe(s, d.id, p.dst, p.dport, data, { src: p.src, sport: p.sport, from: devId }), icmpGate: icmpLimiter(s, srcFor(me, svc.host.ip)),
      backGate: (dev, rp) => icmpLimiter(s, rp.src)(dev) }), (x) => (rtt = rttOf(s, x, own)));
    const code = !r.ok && r.unr ? (typeof r.unr.code === 'number' ? r.unr.code : UNREACH_CODE[r.unr.code]) : null;
    return { r, rtt, err: code != null ? UDP_ERR[code] || null : null };
  }
  /**
   * nsock_connect_ssl 走 UDP：OpenSSL 的 DTLS 交握。一批送出去沒有回應就整批重送，計時器從 1 秒開始加倍（dtls1_double_timeout）；
   * nsock 的 SSL 連線逾時是 8 秒（DEFAULT_CONNECT_SSL_TIMEOUT）。伺服器要憑證、nmap 沒有：對方回致命的警告，SSL_connect 失敗
   */
  function dtlsConnect(iod, t0) {
    const svc = iod.svc, seed = `${svc.ip}:${svc.port}#${iod.id}`;
    let flight = dtlsClientHello(seed), at = t0, wait = 1;
    for (let n = 0; n < 12; n++) {
      const { r, rtt, err } = xmit(iod, flight, at);
      if (err) return { at: at + rtt + 0.00005, ok: false, status: 'ERROR', errno: 'EIO', sslErr: SSL_ERR.none };
      const recs = r.ok ? dtlsRecords(r.data) : null;
      if (!recs) {
        if (at + wait - t0 >= 8) return { at: t0 + 8, ok: false, status: 'TIMEOUT' };
        at += wait; wait *= 2;
        continue;
      }
      const first = recs[0], hs = first.type === 0x16 && first.epoch === 0 ? first.body.charCodeAt(0) : -1;
      if (first.type === 0x15) return { at: at + rtt + 0.00005, ok: false, status: 'ERROR', errno: 'EIO', sslErr: SSL_ERR.alert(first.body.charCodeAt(1) & 255) };
      if (hs === 3) { // HelloVerifyRequest：帶著 cookie 再送一次 ClientHello
        const b = first.body, cookie = b.slice(15, 15 + (b.charCodeAt(14) & 255));
        flight = dtlsClientHello(seed, cookie); at += rtt + 0.00003; wait = 1;
        continue;
      }
      if (hs === 2) { // ServerHello…ServerHelloDone：驗伺服器的簽章、算 ECDHE，送出第二批（這個 nmap 沒有用戶端憑證）
        flight = dtlsClientFlight(seed); at += rtt + 0.0009 + 0.0003; wait = 1;
        continue;
      }
      return { at: at + rtt + 0.00005, ok: false, status: 'ERROR', errno: 'EIO', sslErr: SSL_ERR.alert(10) };
    }
    return { at: at + 0.00005, ok: false, status: 'ERROR', errno: 'EIO', sslErr: SSL_ERR.none };
  }
  return {
    connect(iod, t, ssl) {
      // 綁過埠的（NSE 的 socket:bind，rpc.lua 的保留埠）用那個，不然是核心給的暫時埠
      iod.u = { sport: iod.lport || 32768 + Math.floor(Math.random() * 28232), closed: false };
      return ssl ? dtlsConnect(iod, t + 0.00004) : { at: t + 0.00002, ok: true };
    },
    send(iod, data, t) {
      const u = iod.u;
      if (!u || u.closed) return;
      const { r, rtt, err } = xmit(iod, data, t), T = t + rtt;
      if (r.ok) io().at(T, () => { if (!u.closed) io().push(iod, { d: r.data }); });
      else if (err) io().at(T, () => { if (!u.closed) io().push(iod, { err }); });
      // 同一台主機上開著的 pcap（NSE 的 pcap_open）：送到這個埠的 UDP 都收得到，連 socket 收不到的（從別的埠回來的）也是
      if (iod.pcap) {
        if (r.ok) iod.pcap(T, r.data, iod.svc.port, iod.svc.host.ip);
        else if (r.stray) iod.pcap(T, r.stray.d, r.stray.sport, r.stray.src >>> 0);
      }
    },
    close(iod) { if (iod.u) iod.u.closed = true; },
    local: (iod) => (iod.u ? iod.u.sport : 0),
  };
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
    const r = exact(s, devId, t, () => transact(s, devId, { proto: 'tcp', dst: svc.host.ip, dport: svc.port, keep: cid, comm: 'nmap', ...(iod.lport ? { sport: iod.lport } : {}) }), (x) => (rtt = rttOf(s, x, own)));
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
    // 伺服器先關（送 FIN）的那一刻：sshd 是自己結束的（主版本不對、協商失敗），log 在這時候寫
    fin(c, T) {
      const s = st(), w = c.w;
      if (!w || c.key !== 'sshd' || !c.sess || !c.sess.kexEv) return;
      exact(s, devId, T - c.rtt, () => sockSshDie(s, w.cid, c.sess.kexEv), c.rtt);
    },
    close(c, t, { peerFin, rst }) {
      const s = st(), w = c.w;
      if (!w) return;
      // sshd（Ubuntu 24.04 的 OpenSSH 9.6）：用戶端還沒送自己的版本字串就關了，或送來的第一行不是 SSH- 開頭（engine/journal.js）
      // 主版本不對、演算法協商失敗（ui/ssh-wire.js）也是
      if (c.key === 'sshd') sockMark(s, w.cid, { kex: c.sess && c.sess.kexEv ? c.sess.kexEv : !c.sent ? { closed: true } : /^SSH-/.test(c.sent) ? null : { bad: c.sent.split(/\r?\n/)[0] } });
      const ends = { from: devId, to: w.to, src: w.src, sport: w.sport, dst: w.dst, dport: w.dport, sent: w.cs, got: w.sr };
      if (rst) { exact(s, devId, t, () => closeFlow(s, w.cid), c.rtt); return; }
      if (peerFin != null) exact(s, devId, peerFin - c.rtt, () => closeFlow(s, w.cid, { ...ends, peerFirst: true, back: w.back }), c.rtt);
      else exact(s, devId, t, () => closeFlow(s, w.cid, ends), c.rtt);
    },
  };
  const net = makeNet(connect, wire, (iod, cn) => {
    const svc = iod.svc;
    return srvAt(st(), cn.w.to, svc.host.ip, svc.port, { now: () => msAt(cur), from: devId, src: cn.w.seen, sport: cn.w.back ? cn.w.back.dport : cn.w.sport, local: cn.w.back ? cn.w.back.src : null, sni: sniOf(iod) });
  });
  // 伺服器模型處理資料的那一刻（HTTP 的 Date）
  const send = net.send, conn = net.connect, close = net.close, recon = net.reconnect, udp = udpNet(st, devId, () => net.io);
  net.send = (iod, data, t) => { cur = t; return iod.svc.proto === 'udp' ? udp.send(iod, data, t) : send(iod, data, t); };
  net.reconnect = (iod, t, tmo) => { cur = t; return recon(iod, t, tmo); };
  net.connect = (iod, t, ssl, tmo) => { cur = t; return iod.svc.proto === 'udp' ? udp.connect(iod, t, ssl) : conn(iod, t, ssl, tmo); };
  net.close = (iod, t, rst) => (iod.svc.proto === 'udp' ? udp.close(iod, t) : close(iod, t, rst));
  // 本機的埠：UDP 是 socket 綁的，TCP 是連線的來源埠（NAT 之前的）
  net.local = (iod) => (iod.svc.proto === 'udp' ? udp.local(iod) : iod.c && iod.c.w ? iod.c.w.sport : 0);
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
  const net = makeNet(connect, wire, (iod, cn) => cn.m);
  // UDP：model(svc) 是「收到的內容 → 回應（字串）或 null（不回）」；DTLS 的交握一律失敗（要用戶端憑證）
  const send = net.send, conn = net.connect, close = net.close;
  net.connect = (iod, t, ssl, tmo) => {
    if (iod.svc.proto !== 'udp') return conn(iod, t, ssl, tmo);
    if (ssl) return { at: t + 3 * rtt, ok: false, status: 'ERROR', errno: 'EIO' };
    iod.u = { closed: false };
    return { at: t + 0.00002, ok: true };
  };
  net.send = (iod, data, t) => {
    if (iod.svc.proto !== 'udp') return send(iod, data, t);
    const f = model(iod.svc), r = f && iod.u && !iod.u.closed ? f(data) : null;
    if (r != null) net.io.at(t + rtt, () => { if (!iod.u.closed) net.io.push(iod, { d: r }); });
  };
  net.close = (iod, t, rst) => (iod.svc.proto !== 'udp' ? close(iod, t, rst) : iod.u && (iod.u.closed = true));
  return net;
}
