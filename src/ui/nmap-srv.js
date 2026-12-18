// nmap -sV 連過去的時候，對方那個程式怎麼回答（ui/nmap-sv.js 的服務偵測用）。
// 每一種程式照它真的原始碼與 Ubuntu 24.04 的套件版本回應：連上之後先說什麼、收到 nmap 的探測（nmap-service-probes 的 q|…|）回什麼、什麼時候關掉連線。
// nmap 拿回應去比對 nmap-service-probes 的 match 規則，比對的結果（VERSION 欄）完全由這裡回的位元組決定。
//
// 一條連線上的伺服器（session）：open() 連線建立的時候、data(位元組) 收到資料的時候，回傳接下來要做的事：
//   [{ dt（從這一刻算起幾秒之後）, d（送出去的位元組，latin1 字串）, close: 'fin' | 'rst' }]
// srvAt() 回傳 { key（程式）, tls（這個埠先講 TLS：{ lib, cert, … }）, app()（TLS 之後 / 明文的那個 session）, raw()（還沒 TLS 交握時收到的東西） }
import { parseIp, fmtIp } from '../engine/ip.js';
import { daemonOf } from '../engine/procs.js';
import { dockerDeliver, imageBase } from '../engine/docker.js';
import { httpReply, containerReply, serverSoft, httpDate } from './term-curl.js';
import { isIos } from '../engine/ios.js';
import { CATALOG } from '../engine/model.js';
import { vtyMode } from '../engine/remote.js';
import { certOf, snakeoilCert, portainerCert } from '../engine/web.js';
import { certChain, certInfo } from '../engine/x509.js';
import { zoneRecords } from '../engine/dns.js';
import { hash } from '../engine/sim/core.js';
import { VERS, hostOf, bindAnswer, pjsipOptions } from '../engine/udpsrv.js';
import { rpcDaemonAt, rpcTcpSession } from '../engine/oncrpc.js';
import { hostKeyBlob } from '../engine/sshkeys.js';
import { PLATFORM, xe1710, iosSshVer } from '../engine/files.js';
import { SSH_PROFILES, sshBinary, ssh1PublicKey, iosSshProf } from './ssh-wire.js';

// ───────────────────────── 位元組 ─────────────────────────
const C = String.fromCharCode;
const be16 = (n) => C((n >> 8) & 255, n & 255);
const be32 = (n) => C((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const le16 = (n) => C(n & 255, (n >> 8) & 255);
const le32 = (n) => C(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
const u8 = (s) => new TextEncoder().encode(s).reduce((a, b) => a + C(b), ''); // UTF-8 → latin1 字串
/** 可以重現的亂數位元組（金鑰、加密過的內容、MySQL 的 salt） */
export function noiseBytes(seed, n, lo = 0, hi = 255) {
  let x = (hash(String(seed)) || 1) >>> 0, s = '';
  for (let i = 0; i < n; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; s += C(lo + (x % (hi - lo + 1))); }
  return s;
}
const ev = (d, dt = 0, close = null) => ({ dt, d, ...(close ? { close } : {}) });
const fin = (dt = 0.0002) => ({ dt, close: 'fin' });
/** 伺服器程式處理一個要求要多久（秒）：一點點，每次不太一樣 */
const work = (base = 0.0003) => base * (0.8 + Math.random() * 0.6);

// ───────────────────────── 版本（Ubuntu 24.04 noble 的套件） ─────────────────────────
// VERS（各套件的版本）與 hostOf 和 UDP 的伺服器模型共用（engine/udpsrv.js）
export { VERS };

// ───────────────────────── 一行一行的文字協定（FTP、SMTP、rsync…） ─────────────────────────
/** greet：連上就送的；line(那一行) → 回應（字串、{ d, close }、或 null 不回） */
function lineSrv(greet, line, o = {}) {
  let buf = '';
  return {
    open: () => (greet == null ? [] : [ev(greet, o.greetDt ?? work(0.0008))]),
    data(b) {
      buf += b;
      const out = [];
      let k;
      while ((k = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, k).replace(/\r$/, '');
        buf = buf.slice(k + 1);
        const r = line(l);
        if (r == null) continue;
        const x = typeof r === 'string' ? { d: r } : r;
        out.push(ev(x.d, x.dt ?? work(), x.close));
        if (x.close) { buf = ''; break; }
      }
      // 一行太長還沒有換行：照程式的上限處理（vsftpd 4096、Postfix line_length_limit 2048）
      if (o.max && buf.length > o.max) { buf = ''; const r = line(null); if (r) out.push(ev(r.d, work(), r.close)); }
      return out;
    },
  };
}
/** 什麼都不說、也不關：收到的東西放著（python3 寫的小服務、還在等完整封包的程式） */
const silent = () => ({ open: () => [], data: () => [] });

// ───────────────────────── SSH ─────────────────────────
/**
 * SSH 伺服器（OpenSSH kex.c 的 kex_exchange_identification）：先送自己的版本字串；對方的第一行不是 SSH- 開頭（或解不出版本）回
 * 「Invalid SSH identification string.」關掉；主版本對不上（SSH-1.5，1.99 算 2）OpenSSH 回「Protocol major versions differ.」關掉 ——
 * IOS 沒有 ip ssh version 2 的話是 1.99，SSH-1.5 的用戶端照 SSH 1 走（送 SSH_SMSG_PUBLIC_KEY）。之後是二進位的封包（ui/ssh-wire.js）。
 * o = { greetDt, badLine, verMsg（主版本不對回的那一行，沒有就直接關）, prof, keys, v1（SSH 1 用的 RSA 金鑰）, seed }；
 * kexEv 給 journal（engine/journal.js）：{ ver }（主版本不對）、{ fail }（演算法協商失敗）
 */
function sshSrv(ident, o = {}) {
  let buf = '', done = false, bin = null, ready = 0, busy = 0;
  // 先送自己的版本字串才讀對方的（用戶端一連上就先送的也一樣），一件做完才做下一件（先送自己的 KEXINIT 才處理對方的）：
  // 在那之前到的資料，處理的時間往後延
  const later = (evs, t = 0) => {
    if (!evs.length) return evs;
    const start = Math.max(t, ready, busy);
    evs[0] = { ...evs[0], dt: (evs[0].dt || 0) + (start - t) };
    busy = t + evs.reduce((a, e) => a + (e.dt || 0), 0);
    return evs;
  };
  const sess = {
    kexEv: null,
    open: (t) => { const dt = o.greetDt ?? work(0.006); ready = (t || 0) + dt; return [ev(ident + '\r\n', dt)]; },
    data(b, t) { return later(sess.step(b), t); },
    step(b) {
      if (bin) { const r = bin.feed(b); if (bin.fail) sess.kexEv = { fail: bin.fail }; return r; }
      if (done) return [];
      buf += b;
      const k = buf.indexOf('\n');
      if (k < 0) return buf.length > 255 ? (done = true, [ev('Invalid SSH identification string.\r\n', work()), fin()]) : [];
      done = true;
      const line = buf.slice(0, k), m = /^SSH-(\d+)\.(\d+)-/.exec(line);
      if (!m) return [ev(o.badLine || 'Invalid SSH identification string.\r\n', work()), fin()];
      const major = +m[1], minor = +m[2];
      if (!(major === 2 || (major === 1 && minor === 99))) {
        if (major === 1 && o.v1) return [ev(ssh1PublicKey(o.v1.raw, o.v1.bits, o.seed), work(0.0015))];
        sess.kexEv = { ver: major };
        return o.verMsg ? [ev(o.verMsg, work()), fin()] : [fin(work())];
      }
      if (!o.prof) return [ev(noiseBytes('kexinit' + ident, 1080), work(0.0004))];
      bin = sshBinary(o.prof, o.keys, o.seed || ident);
      const out = [ev(bin.kexinit(), work(0.0004))], rest = buf.slice(k + 1);
      if (rest) { out.push(...bin.feed(rest)); if (bin.fail) sess.kexEv = { fail: bin.fail }; }
      return out;
    },
  };
  return sess;
}
/** 設備的主機金鑰（照這種伺服器預設有的那幾把） */
const sshKeys = (d, prof, list) => (list || prof.keys).map(([type, bits]) => hostKeyBlob(d, type, bits));
/** OpenSSH 9.6（Ubuntu 24.04 的 sshd）*/
const opensshSrv = (d, ident, seed, o = {}) => sshSrv(ident, { prof: SSH_PROFILES.openssh, keys: sshKeys(d, SSH_PROFILES.openssh), verMsg: 'Protocol major versions differ.\r\n', seed, ...o });

// ───────────────────────── FTP ─────────────────────────
const VSFTPD_HELP = '214-The following commands are recognized.\r\n ABOR ACCT ALLO APPE CDUP CWD  DELE EPRT EPSV FEAT HELP LIST MDTM MKD\r\n MODE NLST NOOP OPTS PASS PASV PORT PWD  QUIT REIN REST RETR RMD  RNFR\r\n RNTO SITE SIZE SMNT STAT STOR STOU STRU SYST TYPE USER XCUP XCWD XMKD\r\n XPWD XRMD\r\n214 Help OK.\r\n';
/** vsftpd 3.0.5：還沒登入只認 USER、PASS、QUIT、HELP、FEAT…，其他的回 530 */
function vsftpdSrv() {
  return lineSrv(`220 (vsFTPd ${VERS.vsftpd})\r\n`, (l) => {
    if (l == null) return { d: '500 Input line too long.\r\n', close: 'fin' };
    const cmd = l.trim().split(/\s+/)[0].toUpperCase();
    if (cmd === 'HELP') return VSFTPD_HELP;
    if (cmd === 'QUIT') return { d: '221 Goodbye.\r\n', close: 'fin' };
    if (cmd === 'USER') return '331 Please specify the password.\r\n';
    if (cmd === 'FEAT') return '211-Features:\r\n EPRT\r\n EPSV\r\n MDTM\r\n PASV\r\n REST STREAM\r\n SIZE\r\n TVFS\r\n211 End\r\n';
    if (cmd === 'SYST') return '215 UNIX Type: L8\r\n';
    return '530 Please login with USER and PASS.\r\n';
  }, { max: 4096 });
}

// ───────────────────────── SMTP ─────────────────────────
/** Postfix smtpd 3.8：220 <myhostname> ESMTP Postfix (Ubuntu)；不認得的指令 502，HELO / EHLO、QUIT 照常 */
function postfixSrv(host) {
  let bad = 0;
  return lineSrv(`220 ${host} ESMTP Postfix (Ubuntu)\r\n`, (l) => {
    if (l == null) return { d: '500 5.5.0 Error: line too long\r\n' };
    const w = l.trim().split(/\s+/), cmd = (w[0] || '').toUpperCase();
    if (!cmd) return '500 5.5.2 Error: bad syntax\r\n';
    if (cmd === 'QUIT') return { d: '221 2.0.0 Bye\r\n', close: 'fin' };
    if (cmd === 'HELO') return w[1] ? `250 ${host}\r\n` : '501 Syntax: HELO hostname\r\n';
    if (cmd === 'EHLO') return w[1] ? `250-${host}\r\n250-PIPELINING\r\n250-SIZE 10240000\r\n250-VRFY\r\n250-ETRN\r\n250-STARTTLS\r\n250-ENHANCEDSTATUSCODES\r\n250-8BITMIME\r\n250-DSN\r\n250-SMTPUTF8\r\n250 CHUNKING\r\n` : '501 Syntax: EHLO hostname\r\n';
    if (cmd === 'HELP') return '502 5.5.2 Error: command not recognized\r\n';
    // 看起來像 HTTP 的要求（GET / POST / CONNECT 開頭）：Postfix 當成攻擊，記一筆就關掉（smtpd_forbidden_commands）
    if (/^(CONNECT|GET|POST)$/.test(cmd) || /^[A-Za-z-]+:$/.test(w[0] || '')) return { d: '421 4.7.0 ' + host + ' Error: I can break rules, too. Goodbye.\r\n', close: 'fin' };
    // 錯太多次（smtpd_hard_error_limit 20）就關掉
    if (++bad >= 20) return { d: '421 4.7.0 ' + host + ' Error: too many errors\r\n', close: 'fin' };
    return '502 5.5.2 Error: command not recognized\r\n';
  }, { max: 2048 });
}

// ───────────────────────── HTTP ─────────────────────────
const CRLF = '\r\n';
const NGX_REASON = { 200: 'OK', 301: 'Moved Permanently', 302: 'Moved Temporarily', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Not Allowed', 408: 'Request Time-out', 414: 'Request-URI Too Large', 500: 'Internal Server Error', 503: 'Service Temporarily Unavailable' };
const APACHE_REASON = { 200: 'OK', 301: 'Moved Permanently', 400: 'Bad Request', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 501: 'Not Implemented' };
/** nginx 的錯誤頁（ngx_http_special_response.c：每一行以 CRLF 結尾） */
function ngxErr(code, soft, extra) {
  const r = NGX_REASON[code];
  const title = extra ? `${code} ${extra}` : `${code} ${r}`;
  return `<html>${CRLF}<head><title>${title}</title></head>${CRLF}<body>${CRLF}<center><h1>${code} ${r}</h1></center>${CRLF}${extra ? `<center>${extra}</center>${CRLF}` : ''}<hr><center>${soft}</center>${CRLF}</body>${CRLF}</html>${CRLF}`;
}
/** Apache 2.4 的錯誤頁（ap_send_error_response：\n 換行） */
function apacheErr(code, soft, host, port, x = {}) {
  const r = APACHE_REASON[code] || '';
  const text = {
    400: '<p>Your browser sent a request that this server could not understand.<br />\n</p>',
    404: '<p>The requested URL was not found on this server.</p>',
    405: `<p>The requested method ${x.method} is not allowed for this URL.</p>`,
    501: `<p>${x.method} not supported for current URL.<br />\n</p>`,
  }[code] || '';
  return `<!DOCTYPE HTML PUBLIC "-//IETF//DTD HTML 2.0//EN">\n<html><head>\n<title>${code} ${r}</title>\n</head><body>\n<h1>${code === 405 ? 'Method Not Allowed' : code === 501 ? 'Not Implemented' : r}</h1>\n${text}\n<hr>\n<address>${soft} Server at ${host} Port ${port}</address>\n</body></html>\n`;
}
const head = (status, hs) => status + CRLF + hs.map(([k, v]) => `${k}: ${v}`).join(CRLF) + (hs.length ? CRLF : '') + CRLF;

/**
 * 解析 HTTP 要求（nginx 的 ngx_http_parse_request_line 規則：開頭的空行跳過；方法只能是大寫字母與底線；看到不合法的字元就馬上回 400）。
 * 回傳 { need: true }（還沒收完）、{ bad: true }、或 { method, uri, ver: '1.0' | '1.1' | '0.9', headers, host }
 */
function parseReq(buf, strictNginx) {
  const s = buf.replace(/^(\r?\n)+/, '');
  if (!s) return { need: true };
  // 方法：大寫字母（nginx 在第一個不合法的字元就判定）
  const m0 = s.match(/^[A-Z_]*/)[0];
  if (s.length > m0.length && s[m0.length] !== ' ') return strictNginx || s.includes('\n') ? { bad: true } : { need: true };
  const nl = s.indexOf('\n');
  if (nl < 0) return s.length > 8192 ? { bad: true, long: true } : { need: true };
  const line = s.slice(0, nl).replace(/\r$/, '');
  const m = line.match(/^([A-Z_]+) (\S+)(?: (\S+))?$/);
  if (!m) return { bad: true };
  if (!m[3]) return m[1] === 'GET' ? { method: 'GET', uri: m[2], ver: '0.9', headers: {} } : { bad: true };
  const v = m[3].match(/^HTTP\/(\d)\.(\d)$/);
  if (!v) return { bad: true, proto: m[3] };
  const end = s.search(/\r?\n\r?\n/);
  if (end < 0) return { need: true };
  const headers = {};
  for (const h of s.slice(nl + 1, end).split(/\r?\n/)) { const k = h.indexOf(':'); if (k > 0) headers[h.slice(0, k).trim().toLowerCase()] = h.slice(k + 1).trim(); }
  return { method: m[1], uri: m[2], ver: `${v[1]}.${v[2]}`, headers, host: headers.host || '', rest: s.slice(end).replace(/^\r?\n\r?\n/, '') };
}

/**
 * HTTP 伺服器。answer(req) → 回應的文字（狀態列、標頭、本體），close：回完就關（HTTP/1.0、Connection: close、錯誤）。
 * bad(req) → 不合法的要求怎麼回（nginx 是 400 加關掉；Apache 也是 400）
 */
function httpSrv(answer, bad, o = {}) {
  let buf = '', closed = false;
  return {
    open: () => [],
    data(b) {
      if (closed) return [];
      buf += b;
      const out = [];
      for (;;) {
        const q = parseReq(buf, o.nginx);
        if (q.need) break;
        if (q.bad) { closed = true; const r = bad(q); return r ? [ev(r, work()), fin()] : [fin()]; }
        const r = answer(q);
        out.push(ev(r.text, r.dt ?? work(0.0004)));
        if (r.close || q.ver !== '1.1' || /close/i.test(q.headers.connection || '')) { closed = true; out.push(fin()); break; }
        buf = q.rest || '';
      }
      return out;
    },
  };
}

/** nginx（Ubuntu 的 1.24.0，或容器裡的官方映像）：靜態網站。x 是 httpReply 用的網站資料；plainTls：這是 HTTPS 的埠收到明文 */
function nginxSrv(x, soft, o = {}) {
  const now = () => o.now();
  const hdr = (code, len, extra = [], keep = true) => [['Server', soft], ['Date', httpDate(now())], ['Content-Type', 'text/html'], ['Content-Length', String(len)], ...extra, ['Connection', keep ? 'keep-alive' : 'close']];
  const err = (code, q, extra) => {
    const body = ngxErr(code, soft, extra);
    return { text: head(`HTTP/1.1 ${code} ${NGX_REASON[code]}`, hdr(code, body.length, [], false)) + (q && q.method === 'HEAD' ? '' : body), close: true };
  };
  return httpSrv((q) => {
    if (o.plainTls) return err(400, q, 'The plain HTTP request was sent to HTTPS port');
    const keep = q.ver === '1.1' && !/close/i.test(q.headers.connection || '');
    if (q.ver === '1.1' && !q.host) return err(400, q);
    const path = q.uri.replace(/^https?:\/\/[^/]*/i, '') || '/';
    if (!['GET', 'HEAD', 'POST'].includes(q.method)) return err(405, q);
    const r = o.reply ? o.reply({ ...q, path }) : httpReply({ ...x, host: q.host || o.ip, port: o.port, path, https: !!o.https, method: q.method === 'POST' ? 'PUT' : q.method, now: now() });
    if (q.ver === '0.9') return { text: r.code === 200 ? r.body.map((l) => l + '\n').join('') : ngxErr(r.code, soft), close: true };
    if (r.code !== 200) {
      // 轉址（HTTP 轉 HTTPS）：301 的頁面也是 nginx 的錯誤頁格式
      const body = ngxErr(r.code, soft);
      const extra = r.location ? [['Location', r.location]] : [];
      return { text: head(`HTTP/1.1 ${r.code} ${NGX_REASON[r.code]}`, [['Server', soft], ['Date', httpDate(now())], ['Content-Type', 'text/html'], ['Content-Length', String(body.length)], ['Connection', keep ? 'keep-alive' : 'close'], ...extra]) + (q.method === 'HEAD' ? '' : body) };
    }
    const body = u8(r.body.map((l) => l + '\n').join(''));
    const hs = r.headers.filter(([k]) => k !== 'Connection').map(([k, v]) => [k, k === 'Content-Length' ? String(body.length) : v]);
    const at = hs.findIndex(([k]) => k === 'ETag');
    hs.splice(at < 0 ? hs.length : at, 0, ['Connection', keep ? 'keep-alive' : 'close']);
    return { text: head('HTTP/1.1 200 OK', hs) + (q.method === 'HEAD' ? '' : body) };
  }, (q) => err(q.long ? 414 : 400).text, { nginx: true });
}
/** Apache httpd 2.4（Ubuntu 的 2.4.58，或官方映像的 2.4.62 (Unix)） */
function apacheSrv(x, soft, o = {}) {
  const now = () => o.now(), host = o.hostName || '127.0.1.1';
  const tail = (keep) => (keep ? [['Keep-Alive', 'timeout=5, max=100'], ['Connection', 'Keep-Alive']] : [['Connection', 'close']]);
  const err = (code, q, port) => {
    const body = apacheErr(code, soft, host, port, q || {});
    return { text: head(`HTTP/1.1 ${code} ${APACHE_REASON[code]}`, [['Date', httpDate(now())], ['Server', soft], ...(code === 405 ? [['Allow', 'GET,POST,OPTIONS,HEAD']] : []), ['Content-Length', String(body.length)], ['Connection', 'close'], ['Content-Type', 'text/html; charset=iso-8859-1']]) + body, close: true };
  };
  return httpSrv((q) => {
    const keep = (q.ver === '1.1' && !/close/i.test(q.headers.connection || '')) || /keep-alive/i.test(q.headers.connection || '');
    if (q.ver === '1.1' && !q.host) return err(400, q, o.port);
    const path = q.uri.replace(/^https?:\/\/[^/]*/i, '') || '/';
    if (q.method === 'OPTIONS') return { text: head('HTTP/1.1 200 OK', [['Date', httpDate(now())], ['Server', soft], ['Allow', 'OPTIONS,HEAD,GET,POST'], ['Content-Length', '0'], ...tail(keep), ['Content-Type', 'text/html']]), close: !keep };
    if (!['GET', 'HEAD', 'POST'].includes(q.method)) return err(q.method === 'PUT' || q.method === 'DELETE' ? 405 : 501, q, o.port);
    const r = o.reply ? o.reply({ ...q, path }) : httpReply({ ...x, server: soft, host: q.host || host, port: o.port, path, https: !!o.https, method: q.method === 'POST' ? 'GET' : q.method, now: now() });
    if (q.ver === '0.9') return { text: r.body.map((l) => l + '\n').join(''), close: true };
    if (r.code !== 200) {
      const body = r.code === 301 ? `<!DOCTYPE HTML PUBLIC "-//IETF//DTD HTML 2.0//EN">\n<html><head>\n<title>301 Moved Permanently</title>\n</head><body>\n<h1>Moved Permanently</h1>\n<p>The document has moved <a href="${r.location}">here</a>.</p>\n<hr>\n<address>${soft} Server at ${host} Port ${o.port}</address>\n</body></html>\n` : apacheErr(r.code, soft, host, o.port, q);
      return { text: head(`HTTP/1.1 ${r.code} ${APACHE_REASON[r.code]}`, [['Date', httpDate(now())], ['Server', soft], ...(r.location ? [['Location', r.location]] : []), ['Content-Length', String(body.length)], ...tail(keep), ['Content-Type', 'text/html; charset=iso-8859-1']]) + (q.method === 'HEAD' ? '' : body), close: !keep };
    }
    const body = u8(r.body.map((l) => l + '\n').join(''));
    if (o.reply) {
      const hs = r.headers.filter(([k]) => k !== 'Date').map(([k, v]) => [k, k === 'Content-Length' ? String(body.length) : v]);
      const at = hs.findIndex(([k]) => k === 'Content-Type');
      hs.splice(at < 0 ? hs.length : at, 0, ...tail(keep));
      return { text: head('HTTP/1.1 200 OK', [['Date', httpDate(now())], ...hs]) + (q.method === 'HEAD' ? '' : body), close: !keep };
    }
    const hs = [['Date', httpDate(now())], ['Server', soft], ['Last-Modified', httpDate(now() - 86400000 * 30)], ['ETag', `"${body.length.toString(16)}-60b8f1a2c3d40"`], ['Accept-Ranges', 'bytes'], ['Content-Length', String(body.length)], ['Vary', 'Accept-Encoding'], ...tail(keep), ['Content-Type', 'text/html']];
    return { text: head('HTTP/1.1 200 OK', hs) + (q.method === 'HEAD' ? '' : body), close: !keep };
  }, () => err(400, null, o.port).text);
}
/** 網際網路上的網站（範例網站的 CDN 節點：Server: ECAcc） */
function edgeSrv(x, o) {
  const now = () => o.now();
  return httpSrv((q) => {
    const path = q.uri.replace(/^https?:\/\/[^/]*/i, '') || '/';
    const r = httpReply({ ...x, kind: 'internet', host: q.host || o.ip, port: o.port, path, https: !!o.https, method: q.method === 'OPTIONS' ? 'OPTIONS' : q.method, now: now() });
    const allow = q.method === 'OPTIONS';
    const body = allow ? '' : u8(r.body.map((l) => l + '\n').join(''));
    const code = allow ? 200 : r.code, reason = allow ? 'OK' : r.reason;
    const hs = allow ? [['Allow', 'OPTIONS, GET, HEAD, POST'], ['Cache-Control', 'max-age=604800'], ['Date', httpDate(now())], ['Expires', httpDate(now() + 604800000)], ['Server', 'EOS (vny/0453)'], ['Content-Length', '0']]
      : [['Age', String(300000 + (hash(o.ip) % 200000))], ['Cache-Control', 'max-age=604800'], ['Content-Type', 'text/html; charset=UTF-8'], ['Date', httpDate(now())], ['Etag', '"3147526947+ident"'], ['Expires', httpDate(now() + 604800000)], ['Last-Modified', 'Thu, 17 Oct 2019 07:18:26 GMT'], ['Server', 'ECAcc (sec/96EE)'], ['Vary', 'Accept-Encoding'], ['X-Cache', 'HIT'], ['Content-Length', String(body.length)]];
    return { text: head(`HTTP/1.${q.ver === '1.0' ? '0' : '1'} ${code} ${reason}`, [...hs, ...(q.ver === '1.0' ? [['Connection', 'close']] : [])]) + (q.method === 'HEAD' ? '' : body), close: q.ver !== '1.1' };
  }, () => `HTTP/1.0 400 Bad Request${CRLF}Content-Type: text/html${CRLF}Content-Length: 349${CRLF}Connection: close${CRLF}Date: ${httpDate(now())}${CRLF}Server: ECSF (vny/0453)${CRLF}${CRLF}<?xml version="1.0" encoding="iso-8859-1"?>\n<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN"\n         "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">\n<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en" lang="en">\n\t<head>\n\t\t<title>400 - Bad Request</title>\n\t</head>\n\t<body>\n\t\t<h1>400 - Bad Request</h1>\n\t</body>\n</html>\n`);
}

/** Tomcat 10.1（Ubuntu 的 tomcat10：ROOT 是 Debian 的「It works !」頁；狀態列沒有原因片語、沒有 Server 標頭） */
const TOMCAT_INDEX = '<?xml version="1.0" encoding="ISO-8859-1"?>\n<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN"\n   "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd">\n<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en" lang="en">\n<head>\n    <title>Apache Tomcat</title>\n</head>\n\n<body>\n<h1>It works !</h1>\n\n<p>If you\'re seeing this page via a web browser, it means you\'ve setup Tomcat successfully. Congratulations!</p>\n \n<p>This is the default Tomcat home page. It can be found on the local filesystem at: <code>/var/lib/tomcat10/webapps/ROOT/index.html</code></p>\n\n<p>Tomcat veterans might be pleased to learn that this system instance of Tomcat is installed with <code>CATALINA_HOME</code> in <code>/usr/share/tomcat10</code> and <code>CATALINA_BASE</code> in <code>/var/lib/tomcat10</code>, following the rules from <code>/usr/share/doc/tomcat10-common/RUNNING.txt.gz</code>.</p>\n\n<p>You might consider installing the following packages, if you haven\'t already done so:</p>\n\n<p><b>tomcat10-docs</b>: This package installs a web application that allows to browse the Tomcat 10 documentation locally. Once installed, you can access it by clicking <a href="docs/">here</a>.</p>\n\n<p><b>tomcat10-examples</b>: This package installs a web application that allows to access the Tomcat 10 Servlet and JSP examples. Once installed, you can access it by clicking <a href="examples/">here</a>.</p>\n\n<p><b>tomcat10-admin</b>: This package installs two web applications that can help managing this Tomcat instance. Once installed, you can access the <a href="manager/html">manager webapp</a> and the <a href="host-manager/html">host-manager webapp</a>.</p>\n\n<p>NOTE: For security reasons, using the manager webapp is restricted to users with role "manager-gui". The host-manager webapp is restricted to users with role "admin-gui". Users are defined in <code>/etc/tomcat10/tomcat-users.xml</code>.</p>\n\n</body>\n</html>\n';
function tomcatSrv(o) {
  const now = () => o.now(), mod = now() - 86400000 * 40;
  const page = (code, msg) => `<!doctype html><html lang="en"><head><title>HTTP Status ${code} – ${msg}</title><style type="text/css">body {font-family:Tahoma,Arial,sans-serif;} h1, h2, h3, b {color:white;background-color:#525D76;} h1 {font-size:22px;} h2 {font-size:16px;} h3 {font-size:14px;} p {font-size:12px;} a {color:black;} .line {height:1px;background-color:#525D76;border:none;}</style></head><body><h1>HTTP Status ${code} – ${msg}</h1><hr class="line" /><p><b>Type</b> Status Report</p><hr class="line" /><h3>Apache Tomcat/10.1.16 (Ubuntu)</h3></body></html>`;
  return httpSrv((q) => {
    const path = q.uri.replace(/\?.*$/, '');
    const close = q.ver !== '1.1' ? [['Connection', 'close']] : [];
    if (q.method === 'OPTIONS') return { text: head('HTTP/1.1 200 ', [['Allow', 'GET, HEAD, POST, OPTIONS'], ['Content-Length', '0'], ['Date', httpDate(now())], ...close]), close: q.ver !== '1.1' };
    if (path !== '/' && path !== '/index.html') {
      const b = u8(page(404, 'Not Found'));
      return { text: head('HTTP/1.1 404 ', [['Content-Type', 'text/html;charset=utf-8'], ['Content-Language', 'en'], ['Content-Length', String(b.length)], ['Date', httpDate(now())], ...close]) + b, close: q.ver !== '1.1' };
    }
    const b = TOMCAT_INDEX;
    return { text: head('HTTP/1.1 200 ', [['Accept-Ranges', 'bytes'], ['ETag', `W/"${b.length}-${Math.floor(mod / 1000)}000"`], ['Last-Modified', httpDate(mod)], ['Content-Type', 'text/html'], ['Content-Length', String(b.length)], ['Date', httpDate(now())], ...close]) + (q.method === 'HEAD' ? '' : b), close: q.ver !== '1.1' };
  }, () => {
    const b = u8(page(400, 'Bad Request'));
    return head('HTTP/1.1 400 ', [['Content-Type', 'text/html;charset=utf-8'], ['Content-Language', 'en'], ['Content-Length', String(b.length)], ['Date', httpDate(now())], ['Connection', 'close']]) + b;
  });
}
/** CUPS 2.4.7（cupsd 的網頁介面；HTTP/1.0 的要求回 HTTP/1.0） */
function cupsSrv(o) {
  const now = () => o.now();
  const home = '<!DOCTYPE HTML>\n<html>\n  <head>\n    <link rel="stylesheet" href="/cups.css" type="text/css">\n    <link rel="shortcut icon" href="/apple-touch-icon.png" type="image/png">\n    <meta charset="utf-8">\n    <meta http-equiv="X-UA-Compatible" content="IE=9">\n    <meta name="viewport" content="width=device-width">\n    <title>Home - CUPS 2.4.7</title>\n  </head>\n  <body>\n    <div class="header">\n      <ul>\n\t<li><a href="http://www.cups.org/" target="_blank">CUPS.org</a></li>\n\t<li><a class="active" href="/">Home</a></li>\n\t<li><a href="/admin">Administration</a></li>\n\t<li><a href="/classes/">Classes</a></li>\n\t<li><a href="/help/">Help</a></li>\n\t<li><a href="/jobs/">Jobs</a></li>\n\t<li><a href="/printers/">Printers</a></li>\n      </ul>\n    </div>\n  </body>\n</html>\n';
  return httpSrv((q) => {
    const v = q.ver === '1.0' ? '1.0' : '1.1';
    if (q.method === 'OPTIONS') return { text: head(`HTTP/${v} 200 OK`, [['Connection', v === '1.0' ? 'close' : 'Keep-Alive'], ['Content-Length', '0'], ['Allow', 'GET, HEAD, OPTIONS, POST, PUT'], ['Date', httpDate(now())], ['Server', 'CUPS/2.4 IPP/2.1'], ['X-Frame-Options', 'DENY'], ['Content-Security-Policy', "frame-ancestors 'none'"]]), close: v === '1.0' };
    // doc-root 的 robots.txt（不要讓搜尋引擎收錄）
    if (q.uri === '/robots.txt') {
      const txt = '#\n# This file tells search engines not to index your CUPS server.\n#\n\nUser-agent: *\nDisallow: /\n';
      return { text: head(`HTTP/${v} 200 OK`, [['Connection', v === '1.0' ? 'close' : 'Keep-Alive'], ['Content-Language', 'en_US'], ['Content-Length', String(txt.length)], ['Content-Type', 'text/plain'], ['Date', httpDate(now())], ['Accept-Encoding', 'gzip, deflate, identity'], ['Last-Modified', httpDate(now() - 86400000 * 200)], ['Server', 'CUPS/2.4 IPP/2.1'], ['X-Frame-Options', 'DENY'], ['Content-Security-Policy', "frame-ancestors 'none'"]]) + (q.method === 'HEAD' ? '' : txt), close: v === '1.0' };
    }
    const ok = q.uri === '/' || q.uri === '/index.html';
    const body = ok ? home : '<!DOCTYPE HTML>\n<html>\n  <head>\n    <title>Not Found - CUPS v2.4.7</title>\n  </head>\n  <body>\n    <h1>Not Found</h1>\n  </body>\n</html>\n';
    return { text: head(`HTTP/${v} ${ok ? '200 OK' : '404 Not Found'}`, [['Connection', v === '1.0' ? 'close' : 'Keep-Alive'], ['Content-Language', 'en_US'], ['Content-Length', String(body.length)], ['Content-Type', 'text/html; charset=utf-8'], ['Date', httpDate(now())], ['Accept-Encoding', 'gzip, deflate, identity'], ['Server', 'CUPS/2.4 IPP/2.1'], ['X-Frame-Options', 'DENY'], ['Content-Security-Policy', "frame-ancestors 'none'"]]) + (q.method === 'HEAD' ? '' : body), close: v === '1.0' };
  }, () => `HTTP/1.0 400 Bad Request${CRLF}Connection: close${CRLF}Content-Length: 0${CRLF}Date: ${httpDate(now())}${CRLF}Server: CUPS/2.4 IPP/2.1${CRLF}${CRLF}`);
}
/** Go 的 net/http（Grafana、Portainer 等容器）：HTTP/1.0 的要求回 HTTP/1.0；不合法的要求「400 Bad Request」加上原因 */
function goHttpSrv(reply, o = {}) {
  return httpSrv((q) => {
    const r = reply(q);
    const v = q.ver === '1.0' ? 'HTTP/1.0' : 'HTTP/1.1';
    let body = u8(r.body.map((l) => l + '\n').join(''));
    // 沒有 Content-Length 的回應（樣板產生的頁面）：HTTP/1.1 用 chunked 送，HTTP/1.0 不能 chunked，送完就關
    const chunked = r.headers.some(([k, v2]) => k === 'Transfer-Encoding' && v2 === 'chunked');
    const hs = r.headers.filter(([k]) => !(chunked && q.ver !== '1.1' && k === 'Transfer-Encoding')).map(([k, v2]) => [k, k === 'Content-Length' ? String(body.length) : v2]);
    if (chunked && q.ver === '1.1' && body.length) body = `${body.length.toString(16)}\r\n${body}\r\n0\r\n\r\n`;
    else if (chunked && q.ver === '1.1') body = '0\r\n\r\n';
    if (q.ver === '1.0' && !hs.some(([k]) => k === 'Connection')) hs.push(['Connection', 'close']);
    return { text: head(`${v} ${r.code} ${r.reason}`, hs) + (q.method === 'HEAD' ? '' : body), close: q.ver !== '1.1' };
  }, () => `HTTP/1.1 400 Bad Request${CRLF}Content-Type: text/plain; charset=utf-8${CRLF}Connection: close${CRLF}${CRLF}400 Bad Request`, o);
}

// ───────────────────────── TLS ─────────────────────────
/**
 * 還沒交握的 TLS 伺服器收到的東西（nmap 的 SSLSessionReq、TLSSessionReq，或根本不是 TLS 的探測）：
 *   ClientHello 的版本太舊（Ubuntu 的 OpenSSL 在 SECLEVEL 2 不收 TLS 1.0 / 1.1，SSLv3 根本沒有編進去）→ Alert protocol_version，關掉
 *     （OpenSSL 用 ClientHello 的版本當紀錄層的版本，見 statem_srvr.c 的「send alert using remote version number」；Go 與 GnuTLS 用 TLS 1.0）
 *   可以接受的 ClientHello → ServerHello、Certificate、ServerHelloDone（之後等用戶端）
 *   不是 TLS：OpenSSL 不送 Alert 直接關（SSL_R_HTTP_REQUEST / WRONG_VERSION_NUMBER）；nginx 改成當作明文 HTTP；Go 的 HTTP 伺服器回一個 HTTP 的 400
 */
function tlsRaw(t, plain) {
  let buf = '', mode = null, inner = null;
  return {
    open: () => [],
    data(b) {
      if (mode === 'plain') return inner.data(b);
      if (mode === 'done') return [];
      buf += b;
      const c0 = buf.charCodeAt(0);
      // 第一個位元組不是 Handshake（0x16）也不是 SSLv2（最高位元）：nginx 當作明文的 HTTP
      if (c0 !== 0x16 && !(c0 & 0x80)) {
        if (t.plain === 'nginx') { mode = 'plain'; inner = plain(); return inner.data(buf); }
        if (t.lib === 'go' && buf.length >= 5) {
          mode = 'done';
          return /^[A-Z]{3,7} /.test(buf) ? [ev(`HTTP/1.0 400 Bad Request${CRLF}${CRLF}Client sent an HTTP request to an HTTPS server.\n`, work()), fin()] : [fin()];
        }
        if (buf.length >= 5) { mode = 'done'; return [fin(work())]; }
        return [];
      }
      if (c0 & 0x80) { // SSLv2 格式的 ClientHello（SSLv23SessionReq）：版本在第 4、5 個位元組
        if (buf.length < 5) return [];
        mode = 'done';
        const v = (buf.charCodeAt(3) << 8) | buf.charCodeAt(4);
        return [ev(alert(t.lib === 'openssl' && v >= 0x0300 ? v : 0x0301, 70), work()), fin()];
      }
      if (buf.length < 5) return [];
      const rv = (buf.charCodeAt(1) << 8) | buf.charCodeAt(2), len = (buf.charCodeAt(3) << 8) | buf.charCodeAt(4);
      if (buf.length < 5 + len) return [];
      mode = 'done';
      const hs = buf.slice(5, 5 + len);
      if (hs.charCodeAt(0) !== 1) return [ev(alert(t.lib === 'openssl' ? rv : 0x0301, 10), work()), fin()];
      const cv = (hs.charCodeAt(4) << 8) | hs.charCodeAt(5);
      const sv = helloVersions(hs);
      const best = sv.length ? Math.max(...sv.filter((x) => x <= 0x0304)) : cv;
      if (best < (t.min || 0x0303)) return [ev(alert(t.lib === 'openssl' ? cv : 0x0301, 70), work()), fin()];
      // 可以接受：ServerHello（TLS 1.2）＋ Certificate ＋ ServerHelloDone
      const ver = Math.min(best, 0x0303);
      const shb = be16(ver) + noiseBytes('sh' + t.seed, 32) + C(32) + noiseBytes('sid' + t.seed, 32) + '\0\x2f' + '\0' + '\0\x05\xff\x01\0\x01\0';
      const sh = C(2) + be24(shb.length) + shb;
      // Certificate：伺服器的憑證鏈（每張前面 3 個位元組的長度）
      const chain = t.chain && t.chain.length ? t.chain : [noiseBytes('cert' + t.seed, t.certLen || 900)];
      const list = chain.map((d) => be24(d.length) + d).join('');
      const recs = rec(0x16, ver, sh) + rec(0x16, ver, C(11) + be24(list.length + 3) + be24(list.length) + list) + rec(0x16, ver, C(14, 0, 0, 0));
      return [ev(recs, work(0.0012))];
    },
  };
}
const be24 = (n) => C((n >> 16) & 255, (n >> 8) & 255, n & 255);
const rec = (type, ver, body) => C(type) + be16(ver) + be16(body.length) + body;
const alert = (ver, desc) => rec(0x15, ver, C(2, desc));
/** ClientHello 的 supported_versions 擴充（TLS 1.3 的用戶端才有） */
function helloVersions(hs) {
  try {
    let p = 4 + 2 + 32;
    p += 1 + hs.charCodeAt(p);
    p += 2 + ((hs.charCodeAt(p) << 8) | hs.charCodeAt(p + 1));
    p += 1 + hs.charCodeAt(p);
    if (p + 2 > hs.length) return [];
    const end = p + 2 + ((hs.charCodeAt(p) << 8) | hs.charCodeAt(p + 1));
    p += 2;
    while (p + 4 <= end) {
      const type = (hs.charCodeAt(p) << 8) | hs.charCodeAt(p + 1), len = (hs.charCodeAt(p + 2) << 8) | hs.charCodeAt(p + 3);
      if (type === 0x2b) { const out = []; for (let k = p + 5; k + 1 < p + 4 + len; k += 2) out.push((hs.charCodeAt(k) << 8) | hs.charCodeAt(k + 1)); return out; }
      p += 4 + len;
    }
  } catch { /* 格式不對 */ }
  return [];
}
/**
 * nmap（nsock 的 SSL 連線，OpenSSL 3.0）與伺服器的 TLS 交握：各段在線路上的大小（內容是加密過的，看起來是亂數）。
 * TLS 1.3：ClientHello → ServerHello + ChangeCipherSpec + 加密的（EncryptedExtensions、Certificate、CertificateVerify、Finished）→ ChangeCipherSpec + Finished；
 * 伺服器之後再送兩張 NewSessionTicket（OpenSSL 的預設）
 */
export function tlsShake(t, seed) {
  // 有 SNI 的話 ClientHello 多一個 server_name 延伸欄位：類型 2 + 長度 2 + 清單長度 2 + 名稱類型 1 + 名稱長度 2 + 名稱
  const chLen = 0x1fb - 4 + (t.sni ? 9 + t.sni.length : 0);
  const ch = rec(0x16, 0x0301, C(1) + be24(chLen) + noiseBytes('ch' + seed, chLen));
  // TLS 1.3 的 Certificate：標頭 4 + context 1 + 清單長度 3 + 每張（長度 3 + DER + 延伸欄位的長度 2）
  const cert = t.chain && t.chain.length ? 4 + 1 + 3 + t.chain.reduce((a, d) => a + 3 + d.length + 2, 0) : (t.certLen || 900) + 120;
  // CertificateVerify：標頭 4 + 演算法 2 + 長度 2 + 簽章（RSA 是金鑰的位元組數，ECDSA 的 DER 大約 71）
  const pk = t.chain && t.chain.length && certInfo(t.chain[0]) ? certInfo(t.chain[0]).pubkey : null;
  const cv = 4 + 2 + 2 + (pk ? (pk.type === 'ec' ? 71 : pk.bits / 8) : 256);
  const sf = rec(0x16, 0x0303, C(2) + be24(118) + noiseBytes('sh' + seed, 118)) + rec(0x14, 0x0303, C(1))
    + rec(0x17, 0x0303, noiseBytes('ee' + seed, 27 + 17)) + rec(0x17, 0x0303, noiseBytes('ct' + seed, cert + 17)) + rec(0x17, 0x0303, noiseBytes('cv' + seed, cv + 17)) + rec(0x17, 0x0303, noiseBytes('fn' + seed, 52 + 17));
  const cf = rec(0x14, 0x0303, C(1)) + rec(0x17, 0x0303, noiseBytes('cf' + seed, 52 + 17));
  const tk = t.tickets === 0 ? '' : rec(0x17, 0x0303, noiseBytes('t1' + seed, 233)) + rec(0x17, 0x0303, noiseBytes('t2' + seed, 233));
  return { ch, sf, cf, tk };
}
/** TLS 1.3 的應用資料在線路上：每一筆紀錄是 5 個位元組的標頭＋內容＋1（內容的種類）＋16（AEAD 的標籤） */
export function tlsWrap(data, seed) {
  let out = '';
  for (let i = 0; i < data.length; i += 16384) { const n = Math.min(16384, data.length - i); out += rec(0x17, 0x0303, noiseBytes(seed + ':' + i, n + 17)); }
  return out;
}
export const TLS_CLOSE = (seed) => rec(0x17, 0x0303, noiseBytes('cn' + seed, 19));

// ───────────────────────── 資料庫 ─────────────────────────
// 每一台 mysqld 自己的連線編號（thread id）：開機後背景執行緒先用掉前幾個，之後每一條連線加 1
const mysqlConns = new Map();
/** 把伺服器那邊累積的狀態（MySQL 的連線編號）清掉：測試與產生探測資料庫的工具用，讓每次跑出來的位元組一樣 */
export function srvReset() { mysqlConns.clear(); }
/** MySQL 8.0：連上就送 Handshake v10（版本、連線編號、20 個位元組的 salt、caching_sha2_password）；收到不是 HandshakeResponse 的東西回錯誤關掉 */
function mysqlSrv(ver, seed) {
  const n = (mysqlConns.get(seed) || 0) + 1;
  mysqlConns.set(seed, n);
  const id = 8 + n;
  const salt = noiseBytes('salt' + seed + id, 20, 0x21, 0x7e);
  const p = C(10) + ver + '\0' + le32(id) + salt.slice(0, 8) + '\0' + '\xff\xff' + C(0xff) + '\x02\0' + '\xff\xdf' + C(21) + '\0'.repeat(10) + salt.slice(8) + '\0' + 'caching_sha2_password\0';
  let buf = '', done = false;
  return {
    open: () => [ev(le16(p.length) + '\0' + '\0' + p, work(0.0009))],
    data(b) {
      if (done) return [];
      buf += b;
      if (buf.length < 4) return [];
      done = true;
      // 序號不是 1：Got packets out of order（ER_NET_PACKETS_OUT_OF_ORDER 1156）；序號對、內容太短：Bad handshake（1043）
      const seq = buf.charCodeAt(3);
      const msg = seq !== 1 ? '\xff' + le16(1156) + '#08S01Got packets out of order' : '\xff' + le16(1043) + '#08S01Bad handshake';
      return [ev(le16(msg.length) + '\0' + C(seq !== 1 ? 1 : 2) + msg, work()), fin()];
    },
  };
}
/**
 * PostgreSQL（postmaster.c 的 ProcessStartupPacket）：先讀 4 個位元組的長度，不合理（< 8 或 > 10000）就直接關（記一筆 invalid length of startup packet）；
 * 協定版本不是 3：回 FATAL 的 ErrorResponse（0A000 unsupported frontend protocol）再關；SSLRequest 回 'S'（Ubuntu 預設 ssl = on）
 */
function pgSrv(major, file, line) {
  let buf = '', done = false;
  return {
    open: () => [],
    data(b) {
      if (done) return [];
      buf += b;
      if (buf.length < 4) return [];
      const len = ((buf.charCodeAt(0) << 24) | (buf.charCodeAt(1) << 16) | (buf.charCodeAt(2) << 8) | buf.charCodeAt(3)) >>> 0;
      if (len < 8 || len > 10000) { done = true; return [fin(work())]; }
      if (buf.length < len) return [];
      done = true;
      const ma = (buf.charCodeAt(4) << 8) | buf.charCodeAt(5), mi = (buf.charCodeAt(6) << 8) | buf.charCodeAt(7);
      if (ma === 1234 && mi === 5679) { done = false; buf = buf.slice(len); return [ev('S', work())]; }
      if (ma === 1234 && mi === 5680) { done = false; buf = buf.slice(len); return [ev('N', work())]; }
      if (ma === 1234 && mi === 5678) return [fin(work())];
      if (ma === 3) return [ev(pgErr('FATAL', '28000', 'no PostgreSQL user name specified in startup packet', file, line + 74, 'ProcessStartupPacket'), work()), fin()];
      return [ev(pgErr('FATAL', '0A000', `unsupported frontend protocol ${ma}.${mi}: server supports 3.0 to 3.0`, file, line, 'ProcessStartupPacket'), work()), fin()];
    },
  };
  function pgErr(sev, code, msg, f, l, fn) {
    const body = `S${sev}\0V${sev}\0C${code}\0M${msg}\0F${f}\0L${l}\0R${fn}\0\0`;
    return 'E' + be32(body.length + 4) + body;
  }
}
/** Redis（容器）：一行一行的 inline 指令；看到 POST 或 Host: 當成從網頁來的攻擊，直接關掉 */
function redisSrv() {
  return lineSrv(null, (l) => {
    if (l == null) return { d: '-ERR Protocol error: too big inline request\r\n', close: 'fin' };
    const w = l.trim().split(/\s+/).filter(Boolean);
    if (!w.length) return null;
    const cmd = w[0].toLowerCase();
    if (cmd === 'post' || cmd === 'host:') return { d: '', close: 'fin' };
    if (cmd === 'get') return w.length === 2 ? '$-1\r\n' : "-ERR wrong number of arguments for 'get' command\r\n";
    if (cmd === 'ping') return '+PONG\r\n';
    if (cmd === 'info') return '-NOAUTH Authentication required.\r\n';
    return `-ERR unknown command '${w[0]}', with args beginning with: ${w.slice(1).map((x) => `'${x}' `).join('')}\r\n`;
  }, { max: 65536 });
}

// ───────────────────────── Samba、LDAP、RDP ─────────────────────────
/**
 * Samba smbd 4.19（server min protocol = SMB2_02）：NetBIOS 的工作階段訊息；SMB1 的 Negotiate 裡沒有 SMB2 的方言 →
 * 回 DialectIndex 0xFFFF（沒有可以用的方言）就斷線（reply_negprot 的 exit_server_cleanly）。其他看不懂的封包直接斷線。139 埠的 Session Request 回 Positive Session Response
 */
function smbSrv() {
  let buf = '', done = false;
  return {
    open: () => [],
    data(b) {
      if (done) return [];
      buf += b;
      if (buf.length < 4) return [];
      const type = buf.charCodeAt(0), len = ((buf.charCodeAt(1) & 1) << 16) | (buf.charCodeAt(2) << 8) | buf.charCodeAt(3);
      if (type === 0x81) { if (buf.length < 4 + len) return []; buf = buf.slice(4 + len); return [ev('\x82\0\0\0', work())]; }
      if (type === 0x85) { buf = buf.slice(4); return []; } // keepalive
      if (type !== 0) { done = true; return [fin(work())]; }
      if (len > 0x1ffff || buf.length < 4 + len) return len > 0x1ffff ? (done = true, [fin(work())]) : [];
      const pkt = buf.slice(4, 4 + len);
      done = true;
      if (pkt.slice(0, 4) === '\xffSMB' && pkt.charCodeAt(4) === 0x72) {
        // 回應：SMB 標頭（旗標 0x88、Flags2 0xc001），照抄 PID（PIDLow）與 MID；WordCount 1、DialectIndex 0xffff、ByteCount 0
        const pid = pkt.slice(26, 28), mid = pkt.slice(30, 32);
        const smb = '\xffSMBr' + '\0\0\0\0' + '\x88' + '\x01\xc0' + '\0'.repeat(14) + pid + '\0\0' + mid + '\x01\xff\xff\0\0';
        return [ev('\0' + be24(smb.length) + smb, work(0.0006)), fin(0.0004)];
      }
      return [fin(work())];
    },
  };
}
/** BER 的長度（短格式與長格式） */
function berLen(s, p) {
  const b = s.charCodeAt(p);
  if (b < 0x80) return [b, 1];
  const n = b & 0x7f;
  if (n > 4 || p + n >= s.length) return n > 4 ? [-1, 1] : null;
  let v = 0;
  for (let i = 1; i <= n; i++) v = v * 256 + s.charCodeAt(p + i);
  return [v, 1 + n];
}
const ber = (tag, body) => C(tag) + (body.length < 128 ? C(body.length) : body.length < 256 ? '\x81' + C(body.length) : '\x82' + be16(body.length)) + body;
/**
 * OpenLDAP slapd 2.6（liblber 用 DER，長度都是最短的寫法）：
 *   搜尋 rootDSE（base ""、沒有指定屬性）→ 匿名可以讀：objectClass: top、OpenLDAProotDSE，再一個 searchResDone
 *   LDAPv2 的 bind → protocolError「historical protocol version requested, use LDAPv3 instead」（連線不關）
 *   不是 LDAPMessage（第一個位元組不是 0x30）→ 收完那一段就斷線
 */
function slapdSrv() {
  let buf = '';
  return {
    open: () => [],
    data(b) {
      buf += b;
      const out = [];
      while (buf.length >= 2) {
        const L = berLen(buf, 1);
        if (!L) break;
        if (L[0] < 0) return [fin(work())];
        const total = 1 + L[1] + L[0];
        if (buf.length < total) break;
        const pdu = buf.slice(0, total);
        buf = buf.slice(total);
        if (pdu.charCodeAt(0) !== 0x30) return [...out, fin(work())];
        const r = ldapOp(pdu.slice(1 + L[1]));
        if (!r) return [...out, fin(work())];
        out.push(...r.map((d, k) => ev(d, work(0.0004) + k * 0.00005)));
      }
      return out;
    },
  };
  function ldapOp(body) {
    // messageID
    if (body.charCodeAt(0) !== 2) return null;
    const idLen = body.charCodeAt(1), id = body.slice(2, 2 + idLen), rest = body.slice(2 + idLen);
    const op = rest.charCodeAt(0), msg = (b2) => ber(0x30, ber(2, id) + b2);
    if (op === 0x60) { // BindRequest
      const L = berLen(rest, 1), inner = rest.slice(1 + L[1]);
      const ver = inner.charCodeAt(2);
      const res = ver < 3 ? ber(0x0a, '\x02') + ber(4, '') + ber(4, 'historical protocol version requested, use LDAPv3 instead') : ber(0x0a, '\0') + ber(4, '') + ber(4, '');
      return [msg(ber(0x61, res))];
    }
    if (op === 0x63) { // SearchRequest（只答 rootDSE）
      const attrs = ber(0x30, ber(0x30, ber(4, 'objectClass') + ber(0x31, ber(4, 'top') + ber(4, 'OpenLDAProotDSE'))));
      return [msg(ber(0x64, ber(4, '') + attrs)), msg(ber(0x65, ber(0x0a, '\0') + ber(4, '') + ber(4, '')))];
    }
    if (op === 0x42) return null; // unbind
    return [msg(ber(0x65 + 0, ber(0x0a, '\x02') + ber(4, '') + ber(4, 'unknown operation')))];
  }
}
/** xrdp 0.9.24（xrdp_iso.c）：X.224 Connection Request → Connection Confirm（SRC-REF 0x1234）；用戶端要了 TLS 而且有憑證就選 TLS。TPKT 的版本不是 3 就斷線 */
function xrdpSrv() {
  let buf = '', done = false;
  return {
    open: () => [],
    data(b) {
      if (done) return [];
      buf += b;
      if (buf.length < 4) return [];
      if (buf.charCodeAt(0) !== 3) { done = true; return [fin(work())]; }
      const len = (buf.charCodeAt(2) << 8) | buf.charCodeAt(3);
      if (buf.length < len) return [];
      done = true;
      const x = buf.slice(4, len);
      if ((x.charCodeAt(1) & 0xf0) !== 0xe0) return [fin(work())];
      // rdpNegReq 在最後 8 個位元組（type 1、flags、length 8、requestedProtocols）
      const tail = x.slice(-8), neg = x.length >= 14 && tail.charCodeAt(0) === 1 && tail.charCodeAt(2) === 8;
      const req = neg ? tail.charCodeAt(4) | (tail.charCodeAt(5) << 8) : 0;
      const nd = neg ? '\x02\x01\x08\0' + le32(req & 1 ? 1 : 0) : '';
      const cc = C(6 + nd.length) + '\xd0' + '\0\0' + '\x12\x34' + '\0' + nd;
      return [ev('\x03\0' + be16(4 + cc.length) + cc, work(0.0007))];
    },
  };
}

// ───────────────────────── 其他 ─────────────────────────
/** named（BIND 9.18）走 TCP：每個訊息前面兩個位元組的長度；回答和 UDP 一樣（engine/udpsrv.js 的 bindAnswer）。看不懂的訊息就關掉連線 */
function bindSrv(ver, host) {
  let buf = '';
  return {
    open: () => [],
    data(b) {
      buf += b;
      const out = [];
      while (buf.length >= 2) {
        const n = (buf.charCodeAt(0) << 8) | buf.charCodeAt(1);
        if (buf.length < 2 + n) break;
        const q = buf.slice(2, 2 + n);
        buf = buf.slice(2 + n);
        const r = q.length < 12 ? null : bindAnswer(q, ver, host);
        if (r == null) return [...out, fin(work())];
        out.push(ev(be16(r.length) + r, work()));
      }
      return out;
    },
  };
}
/** rsync daemon 3.2（協定 31）：先送 @RSYNCD 與支援的雜湊；對方說的不是 @RSYNCD 就回錯誤斷線 */
function rsyncSrv() {
  return lineSrv(`@RSYNCD: ${VERS.rsync}.0 sha512 sha256 sha1 md5 md4\n`, (l) => (l != null && /^@RSYNCD: /.test(l) ? null : { d: '@ERROR: protocol startup error\n', close: 'fin' }));
}
/** iperf3 3.16 的伺服器：先讀 37 個位元組的 cookie，再送 PARAM_EXCHANGE（9） */
function iperfSrv() {
  let n = 0, done = false;
  return { open: () => [], data(b) { if (done) return []; n += b.length; if (n < 37) return []; done = true; return [ev('\t', work())]; } };
}
/** Asterisk 20（chan_pjsip 的 TCP 5060）：SIP 的 OPTIONS 回 200 OK；不是 SIP 的內容不理 */
function asteriskSrv(ver, src, sport) {
  let buf = '';
  return {
    open: () => [],
    data(b) {
      buf += b;
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return [];
      const req = buf.slice(0, end + 4);
      buf = buf.slice(end + 4);
      // 回答和 UDP 一樣（engine/udpsrv.js 的 pjsipOptions：PJSIP 的 Via 參數順序、UUID 的 To tag）
      const r = pjsipOptions(req, src, sport, ver);
      return r == null ? [] : [ev(r, work(0.0008))];
    },
  };
}
/** Mosquitto 2.0（MQTT）：CONNECT 之後回 CONNACK；沒有設定帳號的話 2.0 預設不讓匿名連（回碼 5：not authorized） */
function mqttSrv() {
  let buf = '', done = false;
  return {
    open: () => [],
    data(b) {
      if (done) return [];
      buf += b;
      if (buf.length < 2) return [];
      done = true;
      if ((buf.charCodeAt(0) & 0xf0) !== 0x10) return [fin(work())];
      return [ev('\x20\x02\0\x05', work()), fin(0.0003)];
    },
  };
}
/** MediaMTX（RTSP 554，gortsplib）：OPTIONS 回 200 與支援的方法；沒有 CSeq 回 400；不是 RTSP 就斷線 */
function rtspSrv() {
  let buf = '';
  return {
    open: () => [],
    data(b) {
      buf += b;
      const end = buf.search(/\r?\n\r?\n/);
      if (end < 0) return buf.length > 4 && !/^[A-Z_]+ /.test(buf) ? [fin(work())] : [];
      const req = buf.slice(0, end);
      buf = '';
      const m = req.match(/^([A-Z_]+) (\S+) (\S+)/);
      if (!m || !/^RTSP\/1\.0$/.test(m[3])) return [fin(work())];
      const cseq = (req.match(/^CSeq:\s*(\d+)/im) || [])[1];
      if (cseq == null) return [ev('RTSP/1.0 400 Bad Request\r\nServer: gortsplib\r\n\r\n', work())];
      if (m[1] === 'OPTIONS') return [ev(`RTSP/1.0 200 OK\r\nCSeq: ${cseq}\r\nPublic: DESCRIBE, ANNOUNCE, SETUP, PLAY, RECORD, PAUSE, GET_PARAMETER, TEARDOWN\r\nServer: gortsplib\r\n\r\n`, work())];
      return [ev(`RTSP/1.0 404 Not Found\r\nCSeq: ${cseq}\r\nServer: gortsplib\r\n\r\n`, work())];
    },
  };
}
/** Linux 的 telnetd（inetutils-telnetd 2.5，Debian 編譯時有 Kerberos：AUTHENTICATION 與 ENCRYPTION）：getterminaltype() 一次送出這幾個選項，之後等用戶端回答 */
function telnetdSrv() {
  return { open: () => [ev('\xff\xfb\x25\xff\xfb\x26\xff\xfd\x18\xff\xfd\x20\xff\xfd\x23\xff\xfd\x27\xff\xfd\x24', work(0.004))], data: () => [] };
}
/** oftpd（只給 anonymous 的 FTP） */
function oftpdSrv() {
  return lineSrv('220 Service ready for new user.\r\n', (l) => {
    const cmd = String(l || '').trim().split(/\s+/)[0].toUpperCase();
    if (cmd === 'QUIT') return { d: '221 Service closing control connection.\r\n', close: 'fin' };
    if (cmd === 'USER') return '331 Send e-mail address as password.\r\n';
    if (cmd === 'HELP') return '214-The following commands are recognized.\r\n   USER   PASS   QUIT   CWD    CDUP   PWD    PORT   PASV\r\n   TYPE   STRU   MODE   RETR   LIST   NLST   NOOP   SYST\r\n214 Direct comments to root.\r\n';
    return '530 Please log in with USER and PASS.\r\n';
  });
}
/**
 * ONC RPC 的程式（TCP，record marking）：rpcbind（111）、rpc.mountd、rpc.statd、核心的 lockd 與 nfsd（2049）。
 * 怎麼回見 engine/oncrpc.js：nfsd 不是 NFS（100003）/ NFS_ACL（100227）的程式回 PROG_UNAVAIL，版本不對回 PROG_MISMATCH 3–4 / 3–3
 */
function rpcSrv(who, x) {
  const s = rpcTcpSession(who, x);
  return { open: () => [], data: (b) => s.data(b).map((e) => (e.close ? fin(work()) : ev(e.d, work()))) };
}
// ───────────────────────── Cisco IOS ─────────────────────────
/** IOS 的 Telnet：WILL ECHO、WILL SGA、DO TTYPE、DO NAWS，接著印 User Access Verification 與 Username: / Password:（login local 或 line 的密碼） */
function iosTelnet(d) {
  const ask = vtyMode(d) === 'line' ? 'Password: ' : 'Username: ';
  const b = (d.mgmt || {}).banner;
  return {
    open: () => [ev('\xff\xfb\x01\xff\xfb\x03\xff\xfd\x18\xff\xfd\x1f', work(0.002)), ev(`\r\n${b ? `\r\n${b}\r\n\r\n` : ''}\r\nUser Access Verification\r\n\r\n${ask}`, 0.0042)],
    data: () => [],
  };
}
/** IOS 的 HTTP 伺服器（ip http server）：沒有帳號密碼一律 401（realm level_15_access 或 level_15 or view_access） */
function iosHttp(o) {
  return httpSrv((q) => {
    const body = '401 Unauthorized\r\n';
    return { text: head('HTTP/1.1 401 Unauthorized', [['Date', httpDate(o.now())], ['Server', 'cisco-IOS'], ['Accept-Ranges', 'none'], ['WWW-Authenticate', 'Basic realm="level_15_access"']]) + body, close: true };
  }, () => `HTTP/1.1 400 Bad Request${CRLF}Date: ${httpDate(o.now())}${CRLF}Server: cisco-IOS${CRLF}Accept-Ranges: none${CRLF}${CRLF}400 Bad Request${CRLF}`);
}

/**
 * 跑 IOS / IOS-XE 的設備：可以設定的 IOS 路由器與交換器、業者鎖住的 Cisco 路由器（一樣是 IOS-XE，只是玩家進不去）、C9800（IOS-XE 17）。
 * UCS 的 FI（UCS Manager）與 ACI 的交換器不是
 */
const iosLike = (d) => isIos(d) || (CATALOG[d.model].vendor === 'Cisco' && !CATALOG[d.model].ucsfi && !CATALOG[d.model].aci && (d.kind === 'wlc' || (d.locked && ['router', 'mswitch', 'l3switch'].includes(d.kind))));

// ───────────────────────── FortiGate（FortiOS 7） ─────────────────────────
/**
 * FortiOS 的 SSH 伺服器不是 OpenSSH：識別字串是一串亂數（英文字母、數字，7.4 起也有 _ 與 -），每一條連線都不一樣 ——
 * nmap 的 FortiSSH 規則（nmap-service-probes 3766、3768）只認得 5–15 個字、大小寫與數字交錯的那一些
 */
const FGT_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
function fortiSshId(seed) {
  const n = 6 + (hash('len' + seed) % 9), raw = noiseBytes('fssh' + seed, n, 0, 63);
  let s = '';
  for (let i = 0; i < n; i++) { const k = raw.charCodeAt(i); s += FGT_ALPHA[(i === 0 || i === n - 1) && k >= 62 ? k - 10 : k]; } // 頭尾不是 _ -
  return s;
}
/** FortiOS 的管理網頁與 SSL-VPN：Server 標頭照 http-obfuscate 的預設遮成 xxxxxxxx-xxxxx；HTTP 的管理頁面轉到 HTTPS（admin-https-redirect） */
const FGT_SERVER = 'xxxxxxxx-xxxxx';
function fortiHttp(o) {
  const hdr = (status, extra) => head(status, [['Date', httpDate(o.now())], ['Server', FGT_SERVER], ...extra]);
  return httpSrv((q) => {
    if (!o.https) return { text: hdr('HTTP/1.1 301 Moved Permanently', [['Location', `https://${o.ip}/`], ['Content-Length', '0'], ['Connection', 'close']]), close: true };
    const to = o.vpn ? '/remote/login' : '/login', body = `<html><script type="text/javascript">\nif (window!=top) top.location=window.location;top.location="${to}";\n</script></html>\n`;
    if (q.method !== 'GET' && q.method !== 'HEAD') return { text: hdr('HTTP/1.1 405 Method Not Allowed', [['Content-Length', '0'], ['Connection', 'close']]), close: true };
    return { text: hdr('HTTP/1.1 200 OK', [['Last-Modified', httpDate(o.boot)], ['ETag', `"${(hash(to + o.seed) >>> 0).toString(16).slice(0, 3)}_${body.length.toString(16)}_${(o.boot / 1000 >>> 0).toString(16)}"`], ['Accept-Ranges', 'bytes'], ['Content-Length', String(body.length)], ['Content-Type', 'text/html']]) + (q.method === 'HEAD' ? '' : body) };
  }, () => hdr('HTTP/1.1 400 Bad Request', [['Content-Length', '0'], ['Connection', 'close']]));
}
/**
 * FortiOS 的 Telnet（管理介面要在 allowaccess 開 telnet）：協商（WILL ECHO、WILL SGA、DO NAWS）與「主機名稱 login: 」一起送 ——
 * 協商的位元組沒有找到來源（見 docs/limits.md）；nmap 只認得出是 telnet（soft match），會印指紋
 */
function fortiTelnet(d) {
  return { open: () => [ev(`\xff\xfb\x01\xff\xfb\x03\xff\xfd\x1f\r\n${d.name.replace(/\s+/g, '-')} login: `, work(0.003))], data: () => [] };
}

// ───────────────────────── MikroTik RouterOS 7 ─────────────────────────
const ROS_VER = '7.16';
/** RouterOS 的 Telnet：問終端機的種類與視窗大小，先印一行有 MikroTik 的版本，再問 Login:（Nessus 30213 的判斷：banner 裡有 MikroTik、等 ogin:） */
function rosTelnet() {
  return { open: () => [ev('\xff\xfd\x18\xff\xfd\x1f', work(0.002)), ev(`MikroTik v${ROS_VER} (stable)\r\nLogin: `, 0.004)], data: () => [] };
}
/** RouterOS 的 www 服務（WebFig）：HTTP/1.0、每個要求回完就關 */
function rosHttp(o) {
  const page = `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd">\n<html>\n<head>\n<title>RouterOS router configuration page</title>\n<meta http-equiv="Content-Type" content="text/html; charset=utf-8" />\n<link rel="stylesheet" type="text/css" href="/webfig/main.css" />\n<script type="text/javascript" src="/webfig/engine.js"></script>\n</head>\n<body onload="startup()">\n<noscript>JavaScript is required to use WebFig.</noscript>\n</body>\n</html>\n`;
  const hdr = (status, len) => head(status, [['Connection', 'close'], ['Content-Length', String(len)], ['Content-Type', 'text/html'], ['Date', httpDate(o.now())], ['Expires', '0']]);
  return httpSrv((q) => {
    if (q.uri !== '/' && q.uri !== '/index.html') { const b = '<html><head><title>Error 404: Not Found</title></head><body><h1>Error 404: Not Found</h1></body></html>\n'; return { text: hdr('HTTP/1.0 404 Not Found', b.length) + b, close: true }; }
    return { text: hdr('HTTP/1.0 200 OK', page.length) + (q.method === 'HEAD' ? '' : page), close: true };
  }, () => { const b = '<html><head><title>Error 400: Bad Request</title></head><body><h1>Error 400: Bad Request</h1></body></html>\n'; return hdr('HTTP/1.0 400 Bad Request', b.length) + b; });
}

// ───────────────────────── 哪一個程式在聽 ─────────────────────────
const webX = (d) => { const w = d.web || {}; return { kind: 'web', server: w.server, title: w.title || d.name, name: d.name, status: w.status, redirect: w.redirect, hsts: !!w.cert }; };
/** 沒有 SNI 的時候伺服器出示的那張憑證的名稱：關卡的 DNS 裡第一個指到這個位址的名稱，沒有就是主機名稱 */
function certName(state, d, ip) {
  for (const x of Object.values(state.devices)) for (const r of zoneRecords(x)) if (String(r.type || 'A').toUpperCase() === 'A' && r.value === ip) return String(r.name).replace(/\.$/, '');
  return d ? hostOf(d) : ip;
}

/**
 * 連到 respId（transact 的 responder）的 dst:port，回答的是哪一個程式。env = { now()（毫秒）, src（nmap 這台的位址，對方看到的） }。
 * 回傳 { key, tls?, app(), raw() } 或 null（沒有程式在聽：連線不會成功，不會問到這裡）
 */
export function srvAt(state, respId, dst, port, env) {
  const d = state.devices[respId];
  if (!d) return null;
  const now = env.now, ip = fmtIp(dst);
  const seed = `${respId}/${port}`;
  const plain = (key, app) => ({ key, app, raw: app });
  const sni = env.sni || null;
  // 伺服器送出去的憑證鏈（真的 DER）；certLen 是整條鏈的大小
  const withCert = (t, cert, send) => { const chain = certChain(cert, send); return { ...t, chain, sni, certLen: chain.reduce((a, x) => a + x.length, 0) || t.certLen }; };
  const tls = (key, t, app, plainApp) => ({ key, tls: { seed, sni, ...t }, app, raw: () => tlsRaw({ seed, sni, ...t }, plainApp || app) });
  // 網際網路上的主機
  if (d.kind === 'internet') {
    const h = (d.inet.hosts || []).find((x) => parseIp(x.ip) === dst) || {};
    const x = { kind: 'internet', title: h.name || ip, name: h.name || ip };
    if (port === 80) return plain('edge', () => edgeSrv(x, { now, ip, port }));
    // 名稱（h.name）是給人看的；沒有 SNI 的話是 DNS 裡指到這個位址的名稱，沒有就是 IP 的憑證（公開 CA 也簽 IP，例如 1.1.1.1）
    if (port === 443) return tls('edge', withCert({ lib: 'openssl', min: 0x0303 }, certOf(d, sni || certName(state, null, ip))), () => edgeSrv(x, { now, ip, port, https: true }));
    if (port === 25 && h.mail) return plain('postfix', () => postfixSrv(h.name && /\./.test(h.name) ? h.name : `mx.${h.mail.domain}`));
    if (port === 5201) return plain('iperf3', iperfSrv);
    if (port === 21 && h.ftp) return plain('vsftpd', vsftpdSrv);
    if (port === 22) return plain('sshd', () => opensshSrv({ id: `${d.id}/${ip}`, kind: 'internet' }, 'SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13.13', seed + '/' + now()));
    return plain('unknown', silent);
  }
  // Cisco IOS / IOS-XE 的管理服務（NETCONF 的 830 是同一個 SSH 伺服器）
  if (d.mgmt && iosLike(d) && [22, 23, 80, 443, 830].includes(port)) {
    if (port === 22 || port === 830) {
      // ip ssh version 2 沒設是 1.99（SSH 1 與 2 都收；IOS XE 17.10 以後只有 2.0）；NETCONF（RFC 6242）一定是 SSH 2；主機金鑰是 crypto key generate rsa 的那一把
      const m = d.mgmt, bits = (m.sshKey && m.sshKey.bits) || 2048, rsa = hostKeyBlob(d, 'ssh-rsa', bits);
      const prof = iosSshProf(PLATFORM[d.model], xe1710((d.fw || {}).ver)), v2 = port === 830 || iosSshVer(d) === '2.0';
      return plain('ios-ssh', () => sshSrv(`SSH-${v2 ? '2.0' : '1.99'}-Cisco-1.25`, { badLine: 'Protocol mismatch.\n', verMsg: 'Protocol mismatch.\n', prof, keys: [rsa], v1: v2 ? null : { raw: rsa.raw, bits }, seed: seed + '/' + now() }));
    }
    if (port === 23) return plain('ios-telnet', () => iosTelnet(d));
    if (port === 80) return plain('ios-http', () => iosHttp({ now }));
    return tls('ios-http', withCert({ lib: 'cisco', min: 0x0301, tickets: 0 }, certOf(d, ip)), () => iosHttp({ now }));
  }
  // FortiGate：管理服務（SSH、Telnet、HTTP、HTTPS）與 SSL-VPN 的埠
  if (d.kind === 'firewall' && CATALOG[d.model].vendor === 'Fortinet') {
    const boot = now() - ((state.clock || 0) + 86400 * 3) * 1000;
    const vpn = d.vpnServer && d.vpnServer.on && port === (+d.vpnServer.port || 10443);
    if (port === 22) return plain('fortissh', () => sshSrv(`SSH-2.0-${fortiSshId(seed + '/' + now())}`, { prof: SSH_PROFILES.fortios, keys: sshKeys(d, SSH_PROFILES.fortios), seed: seed + '/' + now() }));
    if (port === 23) return plain('fortitelnet', () => fortiTelnet(d));
    if (port === 80) return plain('fortihttp', () => fortiHttp({ now, ip, boot, seed }));
    if (port === 443 || vpn) return tls('fortihttp', withCert({ lib: 'openssl', min: 0x0303 }, certOf(d, ip)), () => fortiHttp({ now, ip, boot, seed, https: true, vpn: vpn && port !== 443 }));
  }
  // MikroTik RouterOS 7：ssh、telnet、www、www-ssl（/ip service）
  if (d.ros) {
    if (port === 22) return plain('rossh', () => sshSrv('SSH-2.0-ROSSSH', { prof: SSH_PROFILES.ros, keys: sshKeys(d, SSH_PROFILES.ros), seed: seed + '/' + now() }));
    if (port === 23) return plain('rostelnet', rosTelnet);
    if (port === 80) return plain('roshttp', () => rosHttp({ now }));
    if (port === 443) return tls('roshttp', withCert({ lib: 'openssl', min: 0x0303 }, certOf(d, ip)), () => rosHttp({ now }));
  }
  if (d.mgmt && d.kind !== 'host' && d.kind !== 'server') return plain('device', silent); // Juniper、EdgeRouter、NX-OS（ACI、UCS）：找不到可靠的 banner，見 docs/limits.md
  // 暫時在聽的埠（FTP 被動模式的資料連線）：程式不說話
  // Docker 發佈給容器的埠
  if (d.docker) {
    const dk = dockerDeliver(d, { proto: 'tcp', dport: port, src: env.src || 0 });
    if (dk && dk.ok) return ctrModel(dk.ctr, port, { now, ip, seed, sni });
  }
  if (port === 5201 && d.kind === 'host' && !(d.services || []).some((s) => s.proto === 'tcp' && +s.port === 5201)) return plain('iperf3', iperfSrv);
  const rw = d.kind === 'host' ? rpcDaemonAt(d, 'tcp', port) : null;
  if (rw) return plain(rw, () => rpcSrv(rw, { dev: d, state, netid: 'tcp', src: env.src || 0, sport: env.sport || 0, nowMs: now() }));
  if (!(d.services || []).some((s) => s.proto === 'tcp' && +s.port === port)) return plain('unknown', silent);
  const k = daemonOf(d, 'tcp', port), host = hostOf(d);
  const domain = (d.mail && d.mail.domain) || '';
  switch (k) {
    case 'sshd': return plain('sshd', () => opensshSrv(d, `SSH-2.0-${VERS.ssh}`, seed + '/' + now(), { greetDt: sshFirst(state, d) }));
    case 'vsftpd': return plain('vsftpd', vsftpdSrv);
    case 'telnetd': return plain('telnetd', telnetdSrv);
    case 'master': {
      const fq = host.includes('.') ? host : domain ? `${host}.${domain}` : host;
      if (port === 465) return tls('postfix', withCert({ lib: 'openssl' }, snakeoilCert(d)), () => postfixSrv(fq));
      return plain('postfix', () => postfixSrv(fq));
    }
    case 'named': return plain('named', () => bindSrv(VERS.bind, host));
    case 'nginx': case 'apache2': {
      const soft = serverSoft(webX(d)).name, ap = k === 'apache2';
      const mk = (https) => () => (ap ? apacheSrv(webX(d), soft, { now, port, https, hostName: host }) : nginxSrv(webX(d), soft, { now, port, https, ip }));
      const httpsPort = port === 443 || port === 8443 || (d.web && d.web.httpsPort === port);
      if (!httpsPort) return plain(k, mk(false));
      // 安裝的憑證；沒有網站設定的主機當作裝好了公開 CA 的憑證：有 SNI 就是那個名稱，沒有就是預設的那張（DNS 裡指到它的名稱）
      const cert = certOf(d, sni || certName(state, d, ip));
      const plainApp = ap ? mk(false) : () => nginxSrv(webX(d), soft, { now, port, ip, plainTls: true });
      return tls(k, withCert({ lib: 'openssl', plain: ap ? null : 'nginx' }, cert, !!(d.web && d.web.chain)), mk(true), plainApp);
    }
    case 'slapd': return port === 636 ? tls('slapd', withCert({ lib: 'gnutls', tickets: 0 }, snakeoilCert(d)), slapdSrv) : plain('slapd', slapdSrv);
    case 'smbd': return plain('smbd', smbSrv);
    case 'mysqld': return plain('mysqld', () => mysqlSrv(VERS.mysql, seed));
    case 'postgres': return plain('postgres', () => pgSrv(16, 'postmaster.c', 2186));
    case 'xrdp': return plain('xrdp', xrdpSrv);
    case 'rsync': return plain('rsync', rsyncSrv);
    case 'cupsd': return plain('cupsd', () => cupsSrv({ now }));
    case 'java': return plain('tomcat', () => tomcatSrv({ now }));
    case 'asterisk': return plain('asterisk', () => asteriskSrv(VERS.asterisk, env.src != null ? fmtIp(env.src) : ip, env.sport || 0));
    case 'mosquitto': return port === 8883 ? tls('mosquitto', withCert({ lib: 'openssl' }, snakeoilCert(d)), mqttSrv) : plain('mosquitto', mqttSrv);
    case 'iperf3': return plain('iperf3', iperfSrv);
    case 'mediamtx': return plain('mediamtx', rtspSrv);
    case 'oftpd': return plain('oftpd', oftpdSrv);
    case 'p910nd': return plain('p910nd', silent);
    default: return plain(k || 'unknown', silent);
  }
}
/** Ubuntu 24.04 的 ssh.socket：第一條連線進來才把 sshd 叫起來（多等一下）；之後每條連線 sshd 都 fork 再 exec 一次 */
function sshFirst(state, d) {
  const m = (state.dyn && state.dyn.sshd) || {};
  return m[d.id] && m[d.id] !== true ? 0.004 + Math.random() * 0.006 : 0.06 + Math.random() * 0.03;
}
/** 容器裡的程式（官方映像） */
function ctrModel(ctr, port, o) {
  const b = imageBase(ctr.image), tag = (String(ctr.image).match(/:([\w.-]+)$/) || [])[1] || 'latest';
  const plain = (key, app) => ({ key, app, raw: app });
  const now = o.now;
  if (b === 'nginx') return plain('ctr-nginx', () => nginxSrv(null, 'nginx/1.27.3', { now, port, ip: o.ip, reply: (q) => containerReply({ image: ctr.image, host: q.host || o.ip, port, path: q.path, https: false, method: q.method, now: now() }) }));
  if (b === 'httpd') return plain('ctr-httpd', () => apacheSrv(null, 'Apache/2.4.62 (Unix)', { now, port, hostName: ctr.ip, reply: (q) => containerReply({ image: ctr.image, host: q.host || o.ip, port, path: q.path, https: false, method: q.method, now: now() }) }));
  if (b === 'grafana/grafana') return plain('ctr-grafana', () => goHttpSrv((q) => containerReply({ image: ctr.image, host: q.host || o.ip, port, path: q.uri, https: false, method: q.method, now: now() })));
  if (b === 'portainer/portainer-ce') {
    const chain = certChain(portainerCert()), t = { seed: o.seed, lib: 'go', chain, sni: o.sni || null, certLen: chain[0].length };
    return { key: 'ctr-portainer', tls: { ...t, tickets: 1 }, app: () => goHttpSrv((q) => containerReply({ image: ctr.image, host: q.host || o.ip, port, path: q.uri, https: true, method: q.method, now: now() })), raw: () => tlsRaw(t, null) };
  }
  if (b === 'mysql') return plain('ctr-mysql', () => mysqlSrv(/^\d+\.\d+\.\d+$/.test(tag) ? tag : /^8\.0/.test(tag) ? '8.0.40' : /^8/.test(tag) ? '8.4.3' : '9.1.0', o.seed));
  if (b === 'postgres') return plain('ctr-postgres', () => pgSrv(17, 'backend_startup.c', 425));
  if (b === 'redis') return plain('ctr-redis', redisSrv);
  return plain('ctr', silent);
}
