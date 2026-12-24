// nmap -sV 連過去的時候，對方那個程式怎麼回答（ui/nmap-sv.js 的服務偵測用）。
// 每一種程式照它真的原始碼與 Ubuntu 24.04 的套件版本回應：連上之後先說什麼、收到 nmap 的探測（nmap-service-probes 的 q|…|）回什麼、什麼時候關掉連線。
// nmap 拿回應去比對 nmap-service-probes 的 match 規則，比對的結果（VERSION 欄）完全由這裡回的位元組決定。
//
// 一條連線上的伺服器（session）：open() 連線建立的時候、data(位元組) 收到資料的時候，回傳接下來要做的事：
//   [{ dt（從這一刻算起幾秒之後）, d（送出去的位元組，latin1 字串）, close: 'fin' | 'rst' }]
// srvAt() 回傳 { key（程式）, tls（這個埠先講 TLS：{ lib, cert, … }）, app()（TLS 之後 / 明文的那個 session）, raw()（還沒 TLS 交握時收到的東西） }
import { parseIp, fmtIp } from '../engine/ip.js';
import { daemonOf, hasPort } from '../engine/procs.js';
import { dockerDeliver, imageBase } from '../engine/docker.js';
import { httpReply, containerReply, serverSoft, httpDate } from './term-curl.js';
import { isIos } from '../engine/ios.js';
import { CATALOG } from '../engine/model.js';
import { vtyMode } from '../engine/remote.js';
import { certOf, snakeoilCert, portainerCert, mysqlCerts, fsaCert } from '../engine/web.js';
import { certChain, certInfo, certDer } from '../engine/x509.js';
import { zoneRecords } from '../engine/dns.js';
import { hash } from '../engine/sim/core.js';
import { deviceTime, SIM_EPOCH, INET_WIKI } from '../engine/ops.js';
import { wmfReply, HAPROXY_400 } from './wmf-web.js';
import { VERS, bindAnswer, dnsLookup, pjsipOptions, pjsipCfg, udpServe } from '../engine/udpsrv.js';
import { hostOf } from '../engine/hostname.js';
import { rpcDaemonAt, rpcTcpSession } from '../engine/oncrpc.js';
import { hostKeyBlob } from '../engine/sshkeys.js';
import { PLATFORM, xe1710, iosSshVer } from '../engine/files.js';
import { ftpServerAt, listenAdd, listenDrop } from '../engine/hostftp.js';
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
// VERS（各套件的版本）和 UDP 的伺服器模型共用（engine/udpsrv.js）
export { VERS };

// ───────────────────────── 一行一行的文字協定（FTP、SMTP、rsync…） ─────────────────────────
/**
 * greet：連上就送的；line(那一行, 伺服器處理到這一行的時間) → 回應（字串、{ d, dt, close }、事件的陣列，或 null 不回）。
 * o.max：一行的上限；o.skip：照 Postfix 的 smtp_get（SMTP_GET_FLAG_SKIP）—— 一行最多讀 max 個字元，沒讀到換行的話後面的丟掉直到換行，
 * 換行到了才把前面那 max 個字元當成一行處理；沒有 skip 的話超過 max 就是 line(null)
 */
function lineSrv(greet, line, o = {}) {
  let buf = '', ready = 0, head = null;
  return {
    // 先送歡迎訊息（vsftpd 的 ftp_greeting、Postfix 的 smtpd_proto 一開始的 220）才開始讀：ready 是送出去的時刻
    open: (t = 0) => {
      if (greet == null) return [];
      const dt = o.greetDt ?? work(0.0008);
      ready = t + dt;
      return [ev(greet, dt)];
    },
    data(b, t = 0) {
      buf += b;
      const out = [];
      // 歡迎訊息送出去之前就到的（用戶端一連上就送的）：在核心的緩衝區裡等，程式送完歡迎訊息才讀
      const wait = Math.max(0, ready - t);
      const at = () => t + wait + out.reduce((a, e) => a + (e.dt || 0), 0);
      for (;;) {
        let l;
        if (head != null) {
          // 跳過太長的那一行後面的部分：讀到換行才處理前面那段
          const j = buf.indexOf('\n');
          if (j < 0) { buf = ''; break; }
          buf = buf.slice(j + 1);
          l = head;
          head = null;
        } else {
          const k = buf.indexOf('\n');
          if (o.skip && (k < 0 ? buf.length >= o.max : k >= o.max)) {
            // 前 max 個字元裡沒有換行。剛好停在 CR LF 中間（第 max 個字元是 CR）：再讀一個字元，是 LF 就是完整的一行
            if (buf[o.max - 1] === '\r' && buf.length === o.max) break;
            if (buf[o.max - 1] === '\r' && buf[o.max] === '\n') { l = buf.slice(0, o.max - 1); buf = buf.slice(o.max + 1); }
            else { head = buf.slice(0, o.max); buf = buf.slice(o.max); continue; }
          } else {
            if (k < 0) break;
            l = buf.slice(0, k).replace(/\r$/, '');
            buf = buf.slice(k + 1);
          }
        }
        const r = line(l, at());
        if (r == null) continue;
        // 好幾個事件（vsftpd 的 LIST：150，資料送完才 226；Postfix 第 20 次錯的回應接著 421）：有關掉的，後面的不處理
        if (Array.isArray(r)) { out.push(...r); if (r.some((e) => e.close || e.stop)) { buf = ''; break; } continue; }
        const x = typeof r === 'string' ? { d: r } : r;
        out.push(ev(x.d, x.dt ?? work(), x.close));
        // close：關掉；stop：之後的不是明文了（答應了 STARTTLS，同一次收到的明文丟掉）
        if (x.close || x.stop) { buf = ''; break; }
      }
      // 一行太長還沒有換行：照程式的上限處理（vsftpd 4096；Postfix 的 line_length_limit 2048 是上面的 skip）
      if (o.max && !o.skip && buf.length > o.max) { buf = ''; const r = line(null, at()); if (r) out.push(ev(r.d, work(), r.close)); }
      if (wait && out.length) out[0] = { ...out[0], dt: (out[0].dt || 0) + wait };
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
/** vsftpd 的回應（ftpcmdio.c：代碼、空白、內容、CRLF） */
const ftpRsp = (code, text) => `${code} ${text}\r\n`;
/** FEAT（features.c）：ssl_enable=NO、utf8_filesystem 沒設、PASV 與 PORT 都開著 */
const VSFTPD_FEAT = '211-Features:\r\n EPRT\r\n EPSV\r\n MDTM\r\n PASV\r\n REST STREAM\r\n SIZE\r\n TVFS\r\n211 End\r\n';
// 每一個遊戲狀態自己的（測試與產生器一次開好幾個狀態）：
/** 被動模式開著的埠：`設備/埠` → 那條控制連線（資料連線連進來的時候找它，srvAt） */
let ftpPasvPorts = new WeakMap();
/** 每一台 vsftpd 的連線（standalone 模式的子行程）：`設備/位址` → [{ start, end }]，STAT 的 client count 用 */
let ftpKids = new WeakMap();
const perState = (wm, state) => { let m = wm.get(state); if (!m) wm.set(state, (m = new Map())); return m; };
/**
 * vsftpd 3.0.5（Ubuntu 24.04）。登入前（prelogin.c 的 parse_username_password）只認 USER、PASS、QUIT、FEAT、OPTS：
 *   空行不回；GET / POST / HEAD / OPTIONS / CONNECT 回 500 關掉；其他的（SYST、STAT、HELP、AUTH… ssl_enable=NO）都是 530 Please login，
 *   算一次錯，第 11 次只回 500 Too many errors. 就關掉；PASS 失敗先等 delay_failed_login（1 秒）才回 530 Login incorrect.，第 3 次回完就關（max_login_fails）。
 * 帳號照 engine/hostftp.js 的規則（ftpServerAt）：公開的伺服器（local_enable=NO）只收 anonymous / ftp，別的帳號 USER 就回 530；
 * 區網的 Ubuntu（anonymous_enable=NO）anonymous 也只是一個本機的帳號。
 * 登入之後（postlogin.c）：SYST、STAT、PASV / P@SW / EPSV、PORT / EPRT、LIST、TYPE、PWD、NOOP、HELP、FEAT、OPTS、QUIT；其他的回 500 Unknown command.（見 docs/limits.md）。
 * PORT（handle_port）：先清掉被動與主動模式；六個用逗號分開的數字（ipaddrparse.c：atoi，0–255），port_promiscuous=NO（預設）的話位址要是控制連線的對方、
 *   埠不能小於 1024（IPPORT_RESERVED），不然 500 Illegal PORT command.；EPSV ALL 之後是 550 Permission denied.。答應之後的主動模式資料連線沒有做：LIST 當成連不上（見 docs/limits.md）。
 * EPRT（handle_eprt）：不看 epsv_all；|1|IPv4|埠| 或 |2|IPv6|埠|（listen_ipv6=YES，IPv4 的用戶端也是 AF_INET6，所以 2 也收），位址與埠的檢查跟 PORT 一樣。
 * 被動模式（privops.c 的 vsf_privop_pasv_listen）：在 5001–65535（pasv_min_port 的預設 5001）之間挑一個埠，資料連線只收控制連線那個位址連來的（pasv_promiscuous=NO）。
 * o = { state, devId, ip（連的位址）, env（srvAt 的：src 是對方看到的用戶端位址、local 是伺服器自己這端的位址）, seed }
 */
/** C 的 atoi（vsftpd 的 str_atoi）：前面的空白、正負號，接著的數字；不是數字的部分是 0 */
const vsfAtoi = (x) => { const m = /^[ \t\n\v\f\r]*([+-]?\d+)/.exec(x); return m ? parseInt(m[1], 10) : 0; };
/** ipaddrparse.c 的 vsf_sysutil_parse_ipv4（parse_uchar_string_sep）：四段，前三段後面要還有東西、第四段後面不能有；每段 atoi 0 – 255。看不懂是 null */
function vsfIp4(s) {
  const out = [];
  let tmp = s;
  for (let i = 0; i < 4; i++) {
    const j = tmp.indexOf('.'), f = j < 0 ? tmp : tmp.slice(0, j), rhs = j < 0 ? '' : tmp.slice(j + 1);
    if ((i < 3 && rhs === '') || (i === 3 && rhs !== '')) return null;
    const n = vsfAtoi(f);
    if (n < 0 || n > 255) return null;
    out.push(n);
    tmp = rhs;
  }
  return out;
}
/**
 * ipaddrparse.c 的 vsf_sysutil_parse_ipv6：切在第一個 ::，兩邊各自一段一段讀（每段 16 進位最多 FFFF，有句點的是內嵌的 IPv4：
 * ipv4_parse_dotquad，正好三個句點、每段 0 – 255、只能是數字），加起來不能超過 16 個位元組，中間補 0。看不懂是 null。
 * 沒有 :: 又不滿 16 個位元組的，真的 vsftpd 後面是緩衝區裡原本的東西；這裡當成 0
 */
function vsfIp6(s) {
  const quad = (f) => {
    const out = [];
    let val = 0, seen = false;
    for (const ch of f) {
      if (ch === '.') { if (!seen || out.length === 3) return null; out.push(val); val = 0; seen = false; }
      else if (ch >= '0' && ch <= '9') { val = val * 10 + (ch.charCodeAt(0) - 48); if (val > 255) return null; seen = true; }
      else return null;
    }
    return out.length === 3 && seen ? [...out, val] : null;
  };
  const main = (x) => {
    const out = [];
    let cur = x;
    while (cur !== '') {
      const j = cur.indexOf(':'), f = j < 0 ? cur : cur.slice(0, j);
      cur = j < 0 ? '' : cur.slice(j + 1);
      if (f === '') return null;
      if (f.includes('.')) { const q = quad(f); if (!q) return null; out.push(...q); continue; }
      let v = 0;
      for (const ch of f.toUpperCase()) { const d = '0123456789ABCDEF'.indexOf(ch); if (d < 0) return null; v = v * 16 + d; if (v > 0xffff) return null; }
      out.push(v >> 8, v & 255);
    }
    return out;
  };
  const k = s.indexOf('::'), L = main(k < 0 ? s : s.slice(0, k)), R = main(k < 0 ? '' : s.slice(k + 2));
  if (!L || !R || L.length + R.length > 16) return null;
  return [...L, ...Array(16 - L.length - R.length).fill(0), ...R];
}
function vsftpdSrv(o = {}) {
  const srv = o.state ? ftpServerAt(o.state, o.devId, o.ip) : { pub: false, anon: () => false, login: () => false, list: () => [] };
  const env = o.env || {}, key = `${o.devId}/${o.ip}`, st = o.state || {}, ports = perState(ftpPasvPorts, st), kidsOf = perState(ftpKids, st);
  // listen_ipv6=YES（Ubuntu 的預設）：IPv4 的用戶端在 IPv6 的 socket 上，inet_ntop 印成 ::ffff:a.b.c.d（STAT）；PASV 寫的是對應到的 IPv4 位址
  const remote = typeof env.src === 'number' ? `::ffff:${fmtIp(env.src)}` : String(env.src ?? '');
  const local = env.local ?? o.ip;
  let user = '', anon = false, who = null, fails = 0, errs = 0, ascii = true, pasv = null, wait = null, kids = 0, me = null, push = null, npv = 0, actv = null, epsvAll = false;
  const base = lineSrv(`220 (vsFTPd ${VERS.vsftpd})\r\n`, (l, t) => step(l, t), { max: 4096 });
  // 被動模式的埠關掉（資料連線接起來了、又送了一次 PASV、連線結束）
  const unpasv = () => {
    if (!pasv) return;
    if (o.state) listenDrop(o.state, o.devId, pasv.port);
    if (ports.get(`${o.devId}/${pasv.port}`) === pasv) ports.delete(`${o.devId}/${pasv.port}`);
    pasv = null;
  };
  // 這個行程結束（關掉控制連線）
  const bye = (t) => { if (me && me.end == null) me.end = t; unpasv(); wait = null; };
  // LIST：資料連線接起來（accept）就先回 150，目錄送完、資料連線關掉才回 226。dc 是資料連線，t 是開始處理的時間；回傳控制連線上的回應
  const transfer = (dc, path, t) => {
    unpasv();
    // 連來的不是控制連線的那個位址：vsf_ftpdataio_get_pasv_fd 直接關掉
    if (dc.src !== env.src) { dc.push([fin(work())], t); return [ev(ftpRsp(425, 'Security: Bad IP connecting.'), work())]; }
    const rows = srv.list(who, path), w1 = work(), w2 = work(0.0004), w3 = 0.0002;
    const body = rows && rows.length ? rows.map((x) => x + '\r\n').join('') : '';
    dc.push(body ? [ev(body, w1 + w2), fin(w3)] : [fin(w1 + w2 + w3)], t);
    // 打不開的目錄（anonymous 的 /upload 只能寫）：一樣 150，什麼都不送，226 說沒開成
    return [ev(ftpRsp(150, 'Here comes the directory listing.'), w1), ev(ftpRsp(226, rows ? 'Directory send OK.' : 'Transfer done (but failed to open directory).'), w2 + w3 + work())];
  };
  // 資料連線連進來（srvAt 的被動模式埠）：LIST 已經在等的話現在開始送
  const api = {
    ip: o.ip,
    up(dc, t) {
      if (!pasv || pasv.dc) return; // 第二條連線：vsftpd 只 accept 一條，其他的放在 backlog 裡
      pasv.dc = dc;
      if (wait && !wait.done) { wait.done = true; const w = wait; wait = null; if (push) push(transfer(dc, w.path, t), t); }
    },
  };
  function step(l, t) {
    if (l == null) { bye(t); return { d: ftpRsp(500, 'Input line too long.'), close: 'fin' }; }
    const sp = l.indexOf(' '), cmd = (sp < 0 ? l : l.slice(0, sp)).toUpperCase(), arg = sp < 0 ? '' : l.slice(sp + 1);
    if (cmd === 'QUIT') { bye(t); return { d: ftpRsp(221, 'Goodbye.'), close: 'fin' }; }
    if (cmd === 'FEAT') return VSFTPD_FEAT;
    if (cmd === 'OPTS') return arg.toUpperCase() === 'UTF8 ON' ? ftpRsp(200, 'Always in UTF8 mode.') : ftpRsp(501, 'Option not understood.');
    if (!who) {
      if (cmd === 'USER') {
        const isAnon = srv.anon(arg);
        // local_enable=NO：不是 anonymous 的帳號 USER 就拒絕（不算錯、不關）
        if (srv.pub && !isAnon) { user = ''; return ftpRsp(530, 'This FTP server is anonymous only.'); }
        user = arg; anon = srv.pub && isAnon;
        return ftpRsp(331, 'Please specify the password.');
      }
      if (cmd === 'PASS') {
        if (!user) return ftpRsp(503, 'Login with USER first.');
        // anonymous 的 user_str 換成 ftp_username（ftp）：STAT 的 Logged in as
        if (anon || srv.login(user, arg)) { who = { anon, user: anon ? 'ftp' : user }; return ftpRsp(230, 'Login successful.'); }
        user = ''; anon = false;
        const dt = 1 + work();
        if (++fails >= 3) { bye(t + dt); return { d: ftpRsp(530, 'Login incorrect.'), dt, close: 'fin' }; }
        return { d: ftpRsp(530, 'Login incorrect.'), dt };
      }
      if (cmd === '' && arg === '') return null;
      if (['GET', 'POST', 'HEAD', 'OPTIONS', 'CONNECT'].includes(cmd)) { bye(t); return { d: ftpRsp(500, 'HTTP protocol commands not allowed.'), close: 'fin' }; }
      if (++errs > 10) { bye(t); return { d: ftpRsp(500, 'Too many errors.'), close: 'fin' }; }
      return ftpRsp(530, 'Please login with USER and PASS.');
    }
    switch (cmd) {
      case 'USER': return ftpRsp(530, "Can't change to another user.");
      case 'PASS': return ftpRsp(230, 'Already logged in.');
      case 'SYST': return ftpRsp(215, 'UNIX Type: L8');
      case 'NOOP': return ftpRsp(200, 'NOOP ok.');
      case 'HELP': return VSFTPD_HELP;
      case 'PWD': case 'XPWD': return ftpRsp(257, `"${who.anon ? '/' : `/home/${who.user}`}" is the current directory`);
      case 'TYPE': {
        const a = arg.toUpperCase();
        if (a === 'I' || a === 'L8' || a === 'L 8') { ascii = false; return ftpRsp(200, 'Switching to Binary mode.'); }
        if (a === 'A' || a === 'A N') { ascii = true; return ftpRsp(200, 'Switching to ASCII mode.'); }
        return ftpRsp(500, 'Unrecognised TYPE command.');
      }
      case 'STAT': return ['211-FTP server status:', `     Connected to ${remote}`, `     Logged in as ${who.user}`, `     TYPE: ${ascii ? 'ASCII' : 'BINARY'}`,
        '     No session bandwidth limit', '     Session timeout in seconds is 300', '     Control connection is plain text', '     Data connections will be plain text',
        ...(kids > 0 ? [`     At session startup, client count was ${kids}`] : []), `     vsFTPd ${VERS.vsftpd} - secure, fast, stable`, '211 End of status', ''].join('\r\n');
      case 'PASV': case 'P@SW': case 'EPSV': {
        const epsv = cmd === 'EPSV';
        // postlogin.c：PASV 與 P@SW（同一個分支）有 !p_sess->epsv_all，EPSV ALL 之後 PASV 走到最後的 550 Permission denied.；
        // P@SW 不在那份清單裡，是 500 Unknown command.（EPSV 照常）
        if (!epsv && epsvAll) return cmd === 'PASV' ? ftpRsp(550, 'Permission denied.') : ftpRsp(500, 'Unknown command.');
        if (epsv && arg) {
          if (arg.toUpperCase() === 'ALL') { epsvAll = true; return ftpRsp(200, 'EPSV ALL ok.'); }
          const n = parseInt(arg, 10);
          if (!(n >= 1 && n <= 2)) return ftpRsp(522, 'Bad network protocol.');
        }
        unpasv(); actv = null;
        // 兩個隨機的位元組縮放到 5001–65535
        const r16 = hash(`${o.seed}/pasv/${++npv}`) & 0xffff, port = Math.floor(5001 + (r16 / 65536) * (65535 - 5001 + 1));
        pasv = { port, dc: null, api };
        ports.set(`${o.devId}/${port}`, pasv);
        if (o.state) listenAdd(o.state, o.devId, port, 300, t);
        if (epsv) return ftpRsp(229, `Entering Extended Passive Mode (|||${port}|)`);
        const a4 = typeof local === 'number' ? fmtIp(local).split('.').join(',') : '0,0,0,0';
        return ftpRsp(227, `Entering Passive Mode (${a4},${port >> 8},${port & 255}).`);
      }
      case 'PORT': {
        if (epsvAll) return ftpRsp(550, 'Permission denied.');
        unpasv(); actv = null;
        // vsf_sysutil_parse_uchar_string_sep：照逗號切成六段（少一段、多一段都不行），每一段是 atoi（前面的空白、正負號；不是數字的部分是 0）
        const f = arg.split(','), v = f.length === 6 ? f.map(vsfAtoi) : null;
        if (!v || v.some((n) => n < 0 || n > 255)) return ftpRsp(500, 'Illegal PORT command.');
        const ip = ((v[0] << 24) | (v[1] << 16) | (v[2] << 8) | v[3]) >>> 0, p = (v[4] << 8) | v[5];
        // vsf_sysutil_sockaddr_addr_equal（IPv4-mapped 的比對 IPv4 的部分）、vsf_sysutil_is_port_reserved
        if (typeof env.src !== 'number' || ip !== env.src >>> 0 || p < 1024) return ftpRsp(500, 'Illegal PORT command.');
        actv = { ip, port: p };
        return ftpRsp(200, 'PORT command successful. Consider using PASV.');
      }
      case 'EPRT': {
        // postlogin.c 的 handle_eprt：不看 epsv_all（EPSV ALL 之後照樣收）；先清掉被動與主動模式
        unpasv(); actv = null;
        // str_split_char：切在第一個 |，沒有的話右邊是空的（RFC 2428 的分隔字元可以換別的，vsftpd 只認 |）
        const cut = (x) => { const j = x.indexOf('|'); return j < 0 ? [x, ''] : [x.slice(0, j), x.slice(j + 1)]; };
        const bad = () => ftpRsp(500, 'Bad EPRT command.');
        let [a, b] = cut(arg);
        if (a !== '') return bad();
        [a, b] = cut(b);
        // listen_ipv6=YES：控制連線的 socket 是 AF_INET6（IPv4 的用戶端是 ::ffff:a.b.c.d），所以協定 2 也收
        const proto = vsfAtoi(a);
        if (proto < 1 || proto > 2) return ftpRsp(500, 'Bad EPRT protocol.');
        [a, b] = cut(b);
        const raw = proto === 2 ? vsfIp6(a.split('%')[0]) : vsfIp4(a);
        if (!raw) return bad();
        // 埠後面的 | 可以省略，再後面有東西就不行
        const [ps, rest] = cut(b);
        if (rest !== '' || ps === '') return bad();
        const p = vsfAtoi(ps);
        if (p < 0 || p > 65535) return bad();
        // port_promiscuous=NO：位址要是控制連線的對方（16 個位元組比，IPv4 的寫成 ::ffff:a.b.c.d）、埠不能小於 1024（IPPORT_RESERVED）
        const mapped = (n) => [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
        const want = typeof env.src === 'number' ? mapped(env.src >>> 0) : null;
        const got = raw.length === 4 ? mapped(((raw[0] << 24) | (raw[1] << 16) | (raw[2] << 8) | raw[3]) >>> 0) : raw;
        if (!want || got.some((x, i) => x !== want[i]) || p < 1024) return ftpRsp(500, 'Illegal EPRT command.');
        actv = { ip: env.src >>> 0, port: p };
        return ftpRsp(200, 'EPRT command successful. Consider using EPSV.');
      }
      case 'LIST': {
        // 主動模式（PORT 答應了）：vsftpd 從 20 埠連過去，這個模擬當成連不上（vsf_ftpdataio_get_port_fd 失敗）
        if (!pasv) return actv ? ftpRsp(425, 'Failed to establish connection.') : ftpRsp(425, 'Use PORT or PASV first.');
        // ls 的選項（-la）後面才是路徑
        const path = arg.startsWith('-') ? arg.replace(/^-\S*\s*/, '') : arg;
        if (pasv.dc) return transfer(pasv.dc, path, t);
        // 資料連線還沒連來：等 accept_timeout（60 秒），等不到回 425
        const w = (wait = { path, done: false });
        return [{ dt: 60, d: ftpRsp(425, 'Failed to establish connection.'), when: () => { if (w.done) return false; w.done = true; if (wait === w) wait = null; unpasv(); return true; } }];
      }
      default: return ftpRsp(500, 'Unknown command.');
    }
  }
  return {
    ...base,
    attach(p) { push = p; },
    open(t) {
      // standalone.c：accept 之後子行程的數目（含這一個）
      const list = (kidsOf.get(key) || []).filter((k) => (k.end ?? k.start + 300) > t);
      kids = list.length + 1;
      me = { start: t, end: null };
      list.push(me);
      kidsOf.set(key, list);
      return base.open(t);
    },
    end(t) { bye(t); },
  };
}
/** 被動模式的資料連線（vsftpd 那一端）：連上的時候告訴控制連線；之後只送目錄（控制連線收到 LIST 的時候） */
function ftpDataSrv(pv, env) {
  const dc = { src: env.src, push: () => {} };
  return {
    attach(p) { dc.push = p; },
    open(t) { pv.api.up(dc, t); return []; },
    data: () => [],
  };
}

// ───────────────────────── SMTP ─────────────────────────
/**
 * Postfix smtpd 3.8：220 <myhostname> ESMTP Postfix (Ubuntu)；HELO / EHLO、QUIT 照常。smtpd_proto 對一行的順序：不是合法的 UTF-8（smtputf8_enable = yes）回
 * 500 bad UTF-8 syntax；切不出字回 500 bad syntax；不認得的指令：像標頭（is_header）或在 smtpd_forbidden_commands（CONNECT GET POST，加上
 * regexp:{{/^[^A-Z]/ Bogus}}：第一個字元不是英文字母）回 221 2.7.0 就關（不算錯），其他的回 500 5.5.2 command not recognized（3.8 從 502 改成 500）。
 * o.tls：TLS 的設定（Ubuntu 的 postinst 有 snakeoil 就加上 main.cf.tls：smtpd_tls_security_level = may）—— STARTTLS（smtpd.c 的 starttls_cmd）：
 * 有參數 501、已經是 TLS 554，不然回 220 再交握（同一次收到的明文丟掉）；交握之後 EHLO 不再列 STARTTLS。
 * AUTH：Ubuntu 預設沒有開 SASL（smtpd_sasl_auth_enable = no），smtpd_sasl_auth_cmd 回 503 5.5.1 Error: authentication not enabled，算一次錯；每一個錯都算（HELO / EHLO 沒有名稱、bad syntax、不認得的…），
 * 第 20 次錯的回應之後馬上 421，錯了 10 次以上每個回應先等 1 秒。
 * 一行太長（smtpd_chat_query_limit 用 SMTP_GET_FLAG_SKIP 讀）：只讀前 line_length_limit（2048）個字元，後面的丟掉直到換行，
 * 前面那段照一般的指令處理（不回錯誤、不算錯；真的 Postfix 另外記一筆 warning：request longer than 2048）
 */
/** is_header.c 的 is_header_buf：一個以上不是控制字元的 ASCII（空白與 Tab 之後不能再有字），接著 `:` */
const isHeader = (s) => /^[\x21-\x39\x3b-\x7e]+[ \t]*:/.test(s || '');
/** valid_utf8_string：照 RFC 3629 的 UTF-8（行裡的位元組是 latin1 字串） */
const utf8ok = (s) => { try { new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(s, (c) => c.charCodeAt(0) & 255)); return true; } catch { return false; } };
function postfixSrv(host, o = {}) {
  let bad = 0;
  const g = o.tls ? tlsGate(o.tls) : null;
  // smtpd_chat.c 的 vsmtpd_chat_reply：錯了 10 次（smtpd_soft_error_limit）以上，每一個回應（421、221 也是）先睡 1 秒（smtpd_error_sleep_time）才送
  const say = (d, more = {}) => ({ d, dt: (bad >= 10 ? 1 : 0) + work(), ...more });
  // 指令回 -1（或 bad syntax、bad UTF-8、不認得）：回完再算一次錯。smtpd_proto 讀下一行之前檢查 smtpd_hard_error_limit（20）——
  // 第 20 次錯的那個指令照常回它的錯誤，接著馬上送 421 關掉（不等用戶端再送）
  const err = (d) => {
    const r = [say(d)];
    if (++bad >= 20) r.push({ d: `421 4.7.0 ${host} Error: too many errors\r\n`, dt: 1 + work(0.00005), close: 'fin' });
    return r;
  };
  const base = lineSrv(`220 ${host} ESMTP Postfix (Ubuntu)\r\n`, (l) => {
    if (!utf8ok(l)) return err('500 5.5.2 Error: bad UTF-8 syntax\r\n');
    const w = l.trim().split(/\s+/), cmd = (w[0] || '').toUpperCase();
    if (!cmd) return err('500 5.5.2 Error: bad syntax\r\n');
    if (cmd === 'QUIT') return say('221 2.0.0 Bye\r\n', { close: 'fin' });
    if (cmd === 'HELO') return w[1] ? say(`250 ${host}\r\n`) : err('501 Syntax: HELO hostname\r\n');
    if (cmd === 'STARTTLS' && g) {
      if (w.length > 1) return err('501 5.5.4 Syntax: STARTTLS\r\n');
      if (g.on) return err('554 5.5.1 Error: TLS already active\r\n');
      g.pend();
      return say('220 2.0.0 Ready to start TLS\r\n', { stop: true });
    }
    if (cmd === 'EHLO') return w[1] ? say(`250-${host}\r\n250-PIPELINING\r\n250-SIZE 10240000\r\n250-VRFY\r\n250-ETRN\r\n${g && g.on ? '' : '250-STARTTLS\r\n'}250-ENHANCEDSTATUSCODES\r\n250-8BITMIME\r\n250-DSN\r\n250-SMTPUTF8\r\n250 CHUNKING\r\n`) : err('501 Syntax: EHLO hostname\r\n');
    // 沒開 TLS（smtpd_use_tls = no）：starttls_cmd 回 502 5.5.1
    if (cmd === 'STARTTLS') return err('502 5.5.1 Error: command not implemented\r\n');
    if (cmd === 'AUTH') return err('503 5.5.1 Error: authentication not enabled\r\n');
    // 不認得的指令：像標頭（is_header）或在 smtpd_forbidden_commands 裡的，Postfix 當成攻擊（記一筆 warning：non-SMTP command）就關掉，不算錯
    if (isHeader(w[0]) || /^(CONNECT|GET|POST)$/.test(cmd) || /^[^A-Za-z]/.test(w[0])) return say('221 2.7.0 Error: I can break rules, too. Goodbye.\r\n', { close: 'fin' });
    return err('500 5.5.2 Error: command not recognized\r\n');
  }, { max: 2048, skip: true });
  if (!g) return base;
  return { open: base.open, data: (b, t) => (g.waiting ? g.feed(b) : base.data(b, t)), starttls: () => g.starttls() };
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
  if (!v) return { bad: true, proto: m[3], rline: { method: m[1], uri: m[2] } };
  const end = s.search(/\r?\n\r?\n/);
  if (end < 0) return { need: true };
  const headers = {};
  for (const h of s.slice(nl + 1, end).split(/\r?\n/)) { const k = h.indexOf(':'); if (k > 0) headers[h.slice(0, k).trim().toLowerCase()] = h.slice(k + 1).trim(); }
  return { method: m[1], uri: m[2], ver: `${v[1]}.${v[2]}`, headers, host: headers.host || '', rest: s.slice(end).replace(/^\r?\n\r?\n/, '') };
}

/** Content-Length 讀得懂嗎：nginx 的 ngx_atoof、Apache 的 ap_parse_strict_length、Go 的 strconv.ParseUint(…, 10, 63) 都一樣：只有數字、不超過 2^63 - 1 */
const MAX_OFF_T = BigInt('9223372036854775807');
const goodLength = (v) => /^\d+$/.test(v) && BigInt(v) <= MAX_OFF_T;
/**
 * HTTP 伺服器。answer(req) → 回應的文字（狀態列、標頭、本體），close：回完就關（HTTP/1.0、Connection: close、錯誤）。
 * bad(req) → 不合法的要求怎麼回（nginx 是 400 加關掉；Apache 也是 400）。
 * o.badLength(req)：讀完標頭就檢查 Content-Length，讀不懂（例如 nmap 的 ip-https-discover、sstp-discover 送的 2^64 - 1）回什麼、然後關掉
 * （nginx 的 ngx_http_process_request_header、Apache 的 ap_read_request、Go 的 readTransfer；沒有給的程式不檢查）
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
        const cl = q.headers['content-length'];
        if (o.badLength && cl != null && !goodLength(cl)) { closed = true; out.push(ev(o.badLength(q), work()), fin()); break; }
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
  }, (q) => err(q.long ? 414 : 400).text, { nginx: true, badLength: (q) => err(400, q).text });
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
  }, () => err(400, null, o.port).text, { badLength: (q) => err(400, q, o.port).text });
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
/** Go 的 conn.serve 讀要求失敗（不是 statusError 的那些，例如讀不懂的 Content-Length）：直接寫這幾個位元組，沒有 Date 與 Content-Length */
const goBad = () => `HTTP/1.1 400 Bad Request${CRLF}Content-Type: text/plain; charset=utf-8${CRLF}Connection: close${CRLF}${CRLF}400 Bad Request`;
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
  }, goBad, { ...o, badLength: goBad });
}

// ───────────────────────── TLS ─────────────────────────
/**
 * 還沒交握的 TLS 伺服器收到的東西（nmap 的 SSLSessionReq、TLSSessionReq、NSE 的 tls.lua 的 ClientHello，或根本不是 TLS 的探測）：
 *   ClientHello → tlsServerFlight：照這個伺服器程式的設定（TLS_PROGS）挑版本、加密套件、群組與 ALPN，回 ServerHello 那一串、
 *     HelloRetryRequest 或 Alert（版本不對是 protocol_version、沒有共同的套件是 handshake_failure；slapd 不送 Alert 直接關）
 *   SSLv2 格式的 ClientHello（SSLv23SessionReq）：OpenSSL 與 Cisco、RouterOS 回 protocol_version；Go 與 slapd 直接關
 *   不是 ClientHello 的 Handshake：unexpected_message
 *   不是 TLS：OpenSSL 不送 Alert 直接關（SSL_R_HTTP_REQUEST / WRONG_VERSION_NUMBER）；nginx 改成當作明文 HTTP；Go 的 HTTP 伺服器回一個 HTTP 的 400
 *   Alert 的紀錄層版本：OpenSSL 用用戶端的版本（statem_srvr.c 的「send alert using remote version number」），其他用 TLS 1.0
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
        const v = (buf.charCodeAt(3) << 8) | buf.charCodeAt(4), P = tlsProf(t);
        // Go：第一個紀錄不像 TLS 就關（RecordHeaderError，不送 alert）；slapd 不送 alert
        if (P.quiet || P.lib === 'go') return [fin(work())];
        return [ev(alert(P.lib === 'openssl' && v >= 0x0300 ? v : 0x0301, 70), work()), fin()];
      }
      if (buf.length < 5) return [];
      const rv = (buf.charCodeAt(1) << 8) | buf.charCodeAt(2), len = (buf.charCodeAt(3) << 8) | buf.charCodeAt(4);
      if (buf.length < 5 + len) return [];
      mode = 'done';
      const hs = buf.slice(5, 5 + len);
      const P = tlsProf(t);
      if (hs.charCodeAt(0) !== 1) return P.quiet ? [fin(work())] : [ev(alert(P.lib === 'openssl' ? rv : 0x0301, 10), work()), fin()];
      return tlsServerFlight(t, hs, (hs.charCodeAt(4) << 8) | hs.charCodeAt(5));
    },
  };
}
/**
 * 答應了 STARTTLS、在等交握的伺服器（Postfix 的 220、slapd 的 StartTLS、MySQL 的 SSL request、PostgreSQL 的 S）。prof()：這個程式的 TLS 設定
 *   pend()：答應了；之後收到的是 TLS —— 腳本自己送的 ClientHello（tls.lua）照這個程式的 TLS 回（tlsRaw），交握不成就關
 *   starttls()：nsock 的 reconnect_ssl 要交握了：回 TLS 設定（nmap-svnet.js 照它模擬整個交握），之後收到的是解密過的明文；不在等交握回 null
 *   on：交握完了（on = true：本來就是 TLS 的埠，例如 636）；waiting：在等交握（收到的東西交給 feed）
 */
function tlsGate(prof, on = false) {
  let st = on ? 'tls' : 'plain', raw = null;
  return {
    get on() { return st === 'tls'; },
    get waiting() { return st === 'pending' || st === 'raw'; },
    pend() { st = 'pending'; },
    feed(b) { st = 'raw'; raw ||= tlsRaw(prof(), null); return raw.data(b); },
    starttls() { if (st !== 'pending') return null; st = 'tls'; return prof(); },
  };
}
const be24 = (n) => C((n >> 16) & 255, (n >> 8) & 255, n & 255);
const rec = (type, ver, body) => C(type) + be16(ver) + be16(body.length) + body;
const alert = (ver, desc) => rec(0x15, ver, C(2, desc));
/**
 * 伺服器把 ClientHello（handshake 的內容，從類型那個位元組開始）整個拆開：版本、亂數、session ID、加密套件、壓縮、延伸欄位（照順序），
 * 再把常用的整理好：supported_versions、supported_groups、key_share 的群組、ALPN 的清單、有沒有 NPN / SNI / renegotiation_info（或 SCSV）/
 * extended_master_secret / encrypt_then_mac / session_ticket / ec_point_formats。格式不對回 null（伺服器當作 decode_error）
 */
export function clientHello(hs) {
  try {
    const u16 = (i) => { if (i + 2 > hs.length) throw new Error('short'); return (hs.charCodeAt(i) << 8) | hs.charCodeAt(i + 1); };
    let p = 4;
    const legacy = u16(p); p += 2;
    const random = hs.slice(p, p + 32); p += 32;
    const sidLen = hs.charCodeAt(p), sid = hs.slice(p + 1, p + 1 + sidLen); p += 1 + sidLen;
    const cl = u16(p), ciphers = [];
    for (let k = p + 2; k + 1 < p + 2 + cl; k += 2) ciphers.push(u16(k));
    p += 2 + cl;
    const ml = hs.charCodeAt(p), comp = [...hs.slice(p + 1, p + 1 + ml)].map((c) => c.charCodeAt(0));
    p += 1 + ml;
    if (p > hs.length) return null;
    const ext = [];
    if (p + 2 <= hs.length) {
      const end = p + 2 + u16(p);
      p += 2;
      while (p + 4 <= end) { const type = u16(p), len = u16(p + 2); ext.push({ type, data: hs.slice(p + 4, p + 4 + len) }); p += 4 + len; }
    }
    const get = (t) => { const e = ext.find((x) => x.type === t); return e ? e.data : null; };
    const list16 = (s, off) => { const out = []; if (s == null) return out; for (let k = off; k + 1 < s.length; k += 2) out.push((s.charCodeAt(k) << 8) | s.charCodeAt(k + 1)); return out; };
    const sv = get(0x2b), ks = get(0x33), al = get(0x10);
    const shares = [];
    if (ks != null) for (let k = 2; k + 4 <= ks.length;) { const g = (ks.charCodeAt(k) << 8) | ks.charCodeAt(k + 1), n = (ks.charCodeAt(k + 2) << 8) | ks.charCodeAt(k + 3); shares.push(g); k += 4 + n; }
    let alpn = null;
    if (al != null) { alpn = []; for (let k = 2; k < al.length;) { const n = al.charCodeAt(k); alpn.push(al.slice(k + 1, k + 1 + n)); k += 1 + n; } }
    const has = (t) => ext.some((x) => x.type === t);
    return {
      legacy, random, sid, ciphers, comp, ext, get, has,
      versions: sv != null ? list16(sv, 1) : null, // supported_versions：TLS 1.3 的用戶端才有（長度只有 1 個位元組）
      groups: list16(get(0x0a), 2), shares, keyShare: ks != null, alpn,
      npn: has(13172), sni: get(0), reneg: has(0xff01) || ciphers.includes(0x00ff), ems: has(0x17), etm: has(0x16), ticket: has(0x23), ecpf: has(0x0b),
    };
  } catch { return null; }
}
// ───────────────────────── TLS 伺服器：各家程式怎麼回 ClientHello ─────────────────────────
/** TLS 1.2 以前的加密套件：[金鑰交換, 憑證, 加密模式, 強度（位元）, 只有 TLS 1.2 有] */
const CS12 = {
  0x0004: ['rsa', 'rsa', 'stream', 128], 0x000a: ['rsa', 'rsa', 'cbc', 112], 0x0013: ['dhe', 'dss', 'cbc', 112],
  0x002f: ['rsa', 'rsa', 'cbc', 128], 0x0033: ['dhe', 'rsa', 'cbc', 128], 0x0035: ['rsa', 'rsa', 'cbc', 256], 0x0039: ['dhe', 'rsa', 'cbc', 256],
  0x003c: ['rsa', 'rsa', 'cbc', 128, 1], 0x003d: ['rsa', 'rsa', 'cbc', 256, 1], 0x0067: ['dhe', 'rsa', 'cbc', 128, 1], 0x006b: ['dhe', 'rsa', 'cbc', 256, 1],
  0x009c: ['rsa', 'rsa', 'aead', 128, 1], 0x009d: ['rsa', 'rsa', 'aead', 256, 1], 0x009e: ['dhe', 'rsa', 'aead', 128, 1], 0x009f: ['dhe', 'rsa', 'aead', 256, 1],
  0xc009: ['ecdhe', 'ecdsa', 'cbc', 128], 0xc00a: ['ecdhe', 'ecdsa', 'cbc', 256], 0xc013: ['ecdhe', 'rsa', 'cbc', 128], 0xc014: ['ecdhe', 'rsa', 'cbc', 256],
  0xc023: ['ecdhe', 'ecdsa', 'cbc', 128, 1], 0xc024: ['ecdhe', 'ecdsa', 'cbc', 256, 1], 0xc027: ['ecdhe', 'rsa', 'cbc', 128, 1], 0xc028: ['ecdhe', 'rsa', 'cbc', 256, 1],
  0xc02b: ['ecdhe', 'ecdsa', 'aead', 128, 1], 0xc02c: ['ecdhe', 'ecdsa', 'aead', 256, 1], 0xc02f: ['ecdhe', 'rsa', 'aead', 128, 1], 0xc030: ['ecdhe', 'rsa', 'aead', 256, 1],
  0xcca8: ['ecdhe', 'rsa', 'aead', 256, 1], 0xcca9: ['ecdhe', 'ecdsa', 'aead', 256, 1], 0xccaa: ['dhe', 'rsa', 'aead', 256, 1],
};
/**
 * OpenSSL 3.0 的 HIGH / DEFAULT 照 ssl_create_cipher_list 的預設排序（kRSA 排最後、(EC)DHE 往前）；只列出遊戲裡有用戶端會送的與常見的，
 * ARIA、CAMELLIA、CCM 沒列。3DES 與 RC4 在 OPENSSL_NO_WEAK_SSL_CIPHERS 裡面，Ubuntu 的套件沒有編進去
 */
const OSSL_ORDER = [0xc02c, 0xc030, 0x009f, 0xcca9, 0xcca8, 0xccaa, 0xc02b, 0xc02f, 0x009e, 0xc024, 0xc028, 0x006b, 0xc023, 0xc027, 0x0067, 0xc00a, 0xc014, 0x0039,
  0xc009, 0xc013, 0x0033, 0x009d, 0x009c, 0x003d, 0x003c, 0x0035, 0x002f];
/** @STRENGTH：照強度排（同樣強度的保持原來的順序） */
const byStrength = (list) => [...list].sort((a, b) => CS12[b][3] - CS12[a][3]);
/** GnuTLS 3.8 的 NORMAL：金鑰交換（ECDHE_ECDSA、ECDHE_RSA、RSA、DHE_RSA）在外層、加密在中間、MAC（SHA1、AEAD）在內層 */
const GNUTLS_NORMAL = [0xc02c, 0xcca9, 0xc00a, 0xc02b, 0xc009, 0xc030, 0xcca8, 0xc014, 0xc02f, 0xc013, 0x009d, 0x0035, 0x009c, 0x002f, 0x009f, 0xccaa, 0x0039, 0x009e, 0x0033];
/** OpenSSL 3.0 的 supported_groups_default（GOST 的沒列）：X25519、P-256、X448、P-521、P-384、ffdhe2048 – 8192 */
const OSSL_GROUPS = [29, 23, 30, 25, 24, 256, 257, 258, 259, 260];
/** 各群組的公開金鑰長度（key_share、ServerKeyExchange） */
const GROUP_KEY = { 23: 65, 24: 97, 25: 133, 29: 32, 30: 56, 256: 256, 257: 384, 258: 512, 259: 768, 260: 1024, 0x6399: 1216 };
/** OpenSSL 3.0 伺服器的 TLS 1.2 簽章演算法（tls12_sigalgs 的順序；SECLEVEL 2 拿掉 SHA-1）：ECDSA、RSA-PSS、RSA PKCS#1 */
const OSSL_SIGALGS = [0x0403, 0x0503, 0x0603, 0x0807, 0x0808, 0x0809, 0x080a, 0x080b, 0x0804, 0x0805, 0x0806, 0x0401, 0x0501, 0x0601, 0x0303, 0x0301];
const SIG_RSA = new Set([0x0804, 0x0805, 0x0806, 0x0401, 0x0501, 0x0601, 0x0301, 0x0201]), SIG_EC = new Set([0x0403, 0x0503, 0x0603, 0x0303, 0x0203]);
/** RFC 3526 的 2048 位元 MODP 群組（group 14）：OpenSSL 自動挑 DH 參數時給 2048 位元的 RSA 憑證用的質數，產生元是 2 */
const MODP2048 = [
  'FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DD', 'EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED',
  'EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F', '83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B',
  'E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA0510', '15728E5A8AACAA68FFFFFFFFFFFFFFFF',
].join('').match(/../g).map((h) => C(parseInt(h, 16))).join('');
/** RFC 7919 的 ffdhe2048（MySQL 8 的 dh_ecdh_config.h 固定用它），產生元是 2 */
const FFDHE2048 = [
  'FFFFFFFFFFFFFFFFADF85458A2BB4A9AAFDC5620273D3CF1D8B9C583CE2D3695A9E13641146433FBCC939DCE249B3EF9', '7D2FE363630C75D8F681B202AEC4617AD3DF1ED5D5FD65612433F51F5F066ED0856365553DED1AF3B557135E7F57C935',
  '984F0C70E0E68B77E2A689DAF3EFE8721DF158A136ADE73530ACCA4F483A797ABC0AB182B324FB61D108A94BB2C8E3FB', 'B96ADAB760D7F4681D4F42A3DE394DF4AE56EDE76372BB190B07A7C8EE0A6D709E02FCE1CDF7E2ECC03404CD28342F61',
  '9172FE9CE98583FF8E4F1232EEF28183C3FE3B1B4C6FAD733BB5FCBC2EC22005C58EF1837D1683B2C6F34A26C1B2EFFA', '886B423861285C97FFFFFFFFFFFFFFFF',
].join('').match(/../g).map((h) => C(parseInt(h, 16))).join('');
/** OpenSSL 3.0 的 TLS 1.3 加密套件（OSSL_default_ciphersuites）：AES-256-GCM、CHACHA20、AES-128-GCM */
const OSSL_TLS13 = [0x1302, 0x1303, 0x1301];
const TLS_HRR_RANDOM = '\xcf\x21\xad\x74\xe5\x9a\x61\x11\xbe\x1d\x8c\x02\x1e\x65\xb8\x91\xc2\xa2\x11\x16\x7a\xbb\x8c\x5e\x07\x9e\x09\xe2\xc8\xa8\x33\x9c';
/**
 * 每個伺服器程式的 TLS（沒寫的照 lib 的預設；查不到、照推測的見 docs/limits.md）：
 *   lib：openssl、gnutls、go、cisco（IOS 15.2 自己的）、ros（RouterOS 7 自己的）
 *   vers：[最低, 最高]；byClient：照用戶端 supported_versions 的順序挑（Go），不然挑最高的
 *   tls13 / ciphers：TLS 1.3 / 1.2 的加密套件（伺服器的順序）；prefer：伺服器優先；dhe：有 DH 參數；groups：群組（伺服器的順序）
 *   alpn：{ list（伺服器的順序）, miss：'alert'（no_application_protocol）、'http/1.1'（還是回 http/1.1）、'ignore'（不回） }；沒有是程式沒有設 ALPN
 *   sid：TLS 1.2 的 session ID 長度；tickets：有開 session ticket；time：亂數的前 4 個位元組是伺服器的時間；quiet：交握失敗不送 alert 直接關
 *   dh：固定的 DH 質數（沒有就照憑證的強度自動挑）；certReq：一定要求用戶端憑證（CertificateRequest）
 *   nst：TLS 1.3 交握之後送幾張 NewSessionTicket（SSL_CTX_set_num_tickets；沒有是 OpenSSL 的預設 2）；nstLen：一張的長度（handshake 訊息，含 4 個位元組的標頭）；
 *   nstFirst：跟伺服器的第一批一起送（Finished 後面，不等用戶端的 Finished）；nstPsk：用戶端的 psk_key_exchange_modes 有 psk_dhe_ke 才送
 */
const TLS_LIB = {
  openssl: { vers: [0x0303, 0x0304], tls13: OSSL_TLS13, ciphers: OSSL_ORDER, groups: OSSL_GROUPS, sid: 32, tickets: true },
  gnutls: { vers: [0x0303, 0x0304], tls13: [0x1302, 0x1303, 0x1301], ciphers: GNUTLS_NORMAL, groups: [23, 24, 25, 29, 30, 256, 257, 258, 259, 260], sid: 32 },
  // Go 的 crypto/tls（handshake_server_tls13.go）：一次只送一張（shouldSendSessionTickets：用戶端要有 psk_dhe_ke）；沒有要求用戶端憑證的話在 sendServerFinished 裡
  // 先算好用戶端的 Finished、跟第一批一起 flush。票是 IV 16 + SessionState 57 + HMAC 32，lifetime 604800、nonce 是空的 → 訊息 122 個位元組
  go: { vers: [0x0303, 0x0304], byClient: true, prefer: true, tls13: [0x1301, 0x1302, 0x1303], groups: [0x6399, 29, 23, 24, 25], sid: 0, tickets: true, nst: 1, nstLen: 122, nstFirst: true, nstPsk: true },
  cisco: { vers: [0x0301, 0x0303], sid: 32 },
  ros: { vers: [0x0301, 0x0303], sid: 32 },
};
const TLS_PROGS = {
  // nginx 1.24（Ubuntu 的 nginx.conf 有 ssl_prefer_server_ciphers on；沒設 ssl_dhparam 就沒有 DHE；ALPN 照自己的順序，對不到回 no_application_protocol；1.21.4 起沒有 NPN）
  nginx: { lib: 'openssl', prefer: true, alpn: { list: ['http/1.1', 'http/1.0', 'http/0.9'], miss: 'alert' } },
  // Apache 2.4.58（ssl.conf：SSLHonorCipherOrder 沒開、SSLSessionTickets off；DH 參數自動；ALPN 對不到也回 http/1.1；沒有 mod_http2）
  apache2: { lib: 'openssl', dhe: true, tickets: false, alpn: { list: ['http/1.1'], miss: 'http/1.1' } },
  // Postfix 3.8 的 smtpd（tls_preempt_cipherlist = no、medium 的清單加 @STRENGTH、DH 參數自動；沒有 ALPN；tls_server.c 的 SSL_CTX_set_num_tickets(ctx, 1)）
  postfix: { lib: 'openssl', dhe: true, strength: true, groups: [29, 30, 23, 25, 24, 256, 257], nst: 1 },
  // Mosquitto 2.0.18（SSL_OP_CIPHER_SERVER_PREFERENCE、DEFAULT:…:@STRENGTH、DH 參數自動；沒有 ALPN）
  mosquitto: { lib: 'openssl', prefer: true, dhe: true, strength: true },
  // 網際網路上的網站（CDN 的邊緣伺服器）：TLS 的設定查不到，照 OpenSSL 的預設加上 h2
  edge: { lib: 'openssl', prefer: true, alpn: { list: ['h2', 'http/1.1'], miss: 'ignore' } },
  // Wikimedia 的邊緣節點（HAProxy 解 TLS；2026-12-23 用 openssl s_client 量的）：TLS 1.2、1.3（1.1 交握失敗）；1.3 照伺服器的順序 AES_128_GCM、CHACHA20、AES_256_GCM，
  // 1.2 只有 ECDSA 的三個 AEAD（AES_256_GCM、CHACHA20、AES_128_GCM）；群組 X25519、P-256、P-384（沒有 P-521；1.2 挑哪一個量不出規則，這裡照這個順序）；
  // ALPN h2、http/1.1，對不到就不回。用戶端第一個放 CHACHA20 的時候真的會挑 CHACHA20（PRIORITIZE_CHACHA），這裡沒有做
  wmf: { lib: 'openssl', prefer: true, tls13: [0x1301, 0x1303, 0x1302], ciphers: [0xc02c, 0xcca9, 0xc02b], groups: [29, 23, 24], alpn: { list: ['h2', 'http/1.1'], miss: 'ignore' } },
  // FortiOS 7.4 的管理網頁（strong-crypto：只有 TLS 1.2、1.3，TLS 1.2 沒有 SHA-1 的套件；sslscan 看到的順序）與 SSL-VPN（banned-cipher SHA1 SHA256 SHA384：只剩 AEAD）
  fortigui: { lib: 'openssl', prefer: true, ciphers: [0x003d, 0xc030, 0xc028, 0x003c, 0xc02f, 0xc027] },
  fortivpn: { lib: 'openssl', prefer: true, ciphers: [0xc030, 0xc02f, 0xcca8] },
  // IOS XE 17.9 的網頁（nginx 加 Cisco 的 OpenSSL；ip http secure-ciphersuite 的預設只剩 SHA-2 與 AEAD；ECDHE 只有 secp256r1）
  // （群組沒有 X25519：nsock 的交握先 HelloRetryRequest 要 secp256r1，多一趟來回）
  iosxe: { lib: 'openssl', dhe: true, groups: [23], tls13: [0x1301, 0x1302, 0x1303],
    ciphers: [0x003c, 0x003d, 0x009c, 0x009d, 0x0067, 0x006b, 0x009e, 0x009f, 0xc027, 0xc028, 0xc02f, 0xc030, 0xc02b, 0xc02c], alpn: { list: ['http/1.1'], miss: 'alert' } },
  // IOS 15.2(7)E（2960-CX）：TLS 1.0 – 1.2、照用戶端的順序；預設的套件與亂數裡有沒有時間查不到
  ios: { lib: 'cisco', dhe: true, groups: [23], ciphers: [0x002f, 0x0035, 0x0033, 0xc014, 0xc013], time: true },
  // RouterOS 7.16 的 www-ssl（MikroTik 自己的 TLS，any = TLS 1.0 – 1.2；套件的順序與亂數查不到）
  ros: { lib: 'ros', groups: [23], ciphers: [0x002f, 0x0035, 0x000a, 0xc013, 0xc014, 0xc02f, 0xc030], time: true },
  // slapd（OpenLDAP 2.6.7 加 GnuTLS 3.8.3 的 NORMAL；沒有 TLSDHParamFile 就沒有 DHE；slapd 不送 alert；延伸欄位的順序每次打亂）
  slapd: { lib: 'gnutls', tickets: false, quiet: true },
  // MySQL 8.0（viosslfactories.cc：tls_version 是 TLSv1.2,TLSv1.3，沒有伺服器優先；dh_ecdh_config.h：群組只有 P-256、P-384、P-521，DH 固定 ffdhe2048；
  // SSL_VERIFY_PEER 一定送 CertificateRequest；session cache 與 ticket 開著）。加密套件是 8.0 的清單裡 OpenSSL 3 還有的
  mysql80: { lib: 'openssl', groups: [23, 24, 25], dhe: true, dh: FFDHE2048, certReq: true,
    ciphers: [0xc02b, 0xc02c, 0xc02f, 0xc023, 0xc027, 0xc030, 0xc024, 0xc028, 0x009e, 0x0067, 0x006b, 0x009f, 0xc013, 0xc009, 0xc014, 0xc00a, 0x0033, 0x0039, 0x009c, 0x009d, 0x003c, 0x003d, 0x0035, 0x002f] },
  // MySQL 8.4（tls_ciphers.h 的 default_tls12_ciphers、default_tls13_ciphers；群組與 DH 跟 8.0 一樣）；9.x 的 DH 改成自動挑
  mysql84: { lib: 'openssl', groups: [23, 24, 25], dhe: true, dh: FFDHE2048, certReq: true, tls13: [0x1301, 0x1302, 0x1303, 0x1304],
    ciphers: [0xc02b, 0xc02c, 0xc02f, 0xc030, 0xcca9, 0xcca8, 0xc0ad, 0xc0ac, 0x009e, 0x009f, 0xc09f, 0xc09e, 0xccaa] },
  mysql9: { lib: 'openssl', groups: [23, 24, 25], dhe: true, certReq: true, tls13: [0x1301, 0x1302, 0x1303, 0x1304],
    ciphers: [0xc02b, 0xc02c, 0xc02f, 0xc030, 0xcca9, 0xcca8, 0xc0ad, 0xc0ac, 0x009e, 0x009f, 0xc09f, 0xc09e, 0xccaa] },
  // PostgreSQL 16（be-secure-openssl.c 與 guc_tables.c 的預設：TLS 1.2 起；ssl_ciphers HIGH:MEDIUM:+3DES:!aNULL、ssl_prefer_server_ciphers on；
  // ssl_ecdh_curve prime256v1 用 SSL_CTX_set_tmp_ecdh，群組就只剩它；DH 是 libpq-be.h 的 FILE_DH2048（RFC 3526）；SSL_OP_NO_TICKET、session cache 關掉、不送 NewSessionTicket）
  postgres: { lib: 'openssl', prefer: true, groups: [23], dhe: true, dh: MODP2048, tickets: false, sid: 0 },
  // Portainer（Go 1.23 的 crypto/tls：MinVersion TLS 1.2、自己的加密套件清單（ECDHE 與 TLS_RSA 的 GCM，沒有 TLS_RSA 的 CBC 與 DHE）；net/http 關掉 HTTP/2，ALPN 只有 http/1.1）
  portainer: { lib: 'go', ciphers: [0xc02b, 0xc02f, 0xc02c, 0xc030, 0xcca9, 0xcca8, 0x009c, 0x009d, 0xc009, 0xc00a, 0xc013, 0xc014], alpn: { list: ['http/1.1'], miss: 'alert' } },
};
const tlsProf = (t) => {
  const p = TLS_PROGS[t.prog] || { lib: t.lib || 'openssl' }, base = TLS_LIB[p.lib] || TLS_LIB.openssl;
  const o = { ...base, ...p };
  if (p.strength) o.ciphers = byStrength(o.ciphers);
  if (o.ciphers == null) o.ciphers = OSSL_ORDER;
  if (t.min) o.vers = [t.min, o.vers[1]];
  return o;
};
/** 真的亂數（每次交握都不一樣） */
const rndBytes = (n) => Array.from({ length: n }, () => C(Math.floor(Math.random() * 256))).join('');
const tlsExt = (type, data) => be16(type) + be16(data.length) + data;
const list16 = (s, off) => { const out = []; for (let k = off; k + 1 < s.length; k += 2) out.push((s.charCodeAt(k) << 8) | s.charCodeAt(k + 1)); return out; };
/** 這張憑證的公開金鑰：{ type: 'rsa' | 'ec', bits } */
function certKey(t) {
  const c = t.chain && t.chain.length ? certInfo(t.chain[0]) : null;
  return c ? c.pubkey : { type: 'rsa', bits: 2048 };
}
/**
 * 伺服器收到一個完整的 ClientHello（hs：handshake 的內容，從類型那個位元組開始；cv：legacy_version）之後送出去的東西：
 * 先挑版本（supported_versions 或 legacy_version），TLS 1.3 挑加密套件、ALPN、key_share（沒有可以用的就 HelloRetryRequest），
 * TLS 1.2 以前挑加密套件、ALPN，回 ServerHello、Certificate、（DHE / ECDHE 的）ServerKeyExchange、ServerHelloDone；不行的回 alert（程式不送 alert 的直接關）
 */
export function tlsServerFlight(t, hs, cv) {
  const P = tlsProf(t), lib = P.lib;
  const ch = clientHello(hs);
  const bye = (desc, ver) => (P.quiet ? [fin(work())] : [ev(alert(ver, desc), work()), fin()]);
  // 還沒定版本的 alert：OpenSSL 用用戶端的版本當紀錄層的版本，其他的用 TLS 1.0
  const early = (desc) => bye(desc, lib === 'openssl' ? cv : 0x0301);
  if (!ch) return early(50);
  // ── 版本 ──
  const [vmin, vmax] = P.vers;
  let v;
  if (vmax >= 0x0304 && ch.versions) {
    const ok = ch.versions.filter((x) => x >= vmin && x <= vmax);
    v = !ok.length ? null : P.byClient ? ok[0] : Math.max(...ok);
  } else v = Math.min(cv, vmax) >= vmin ? Math.min(cv, vmax) : null;
  if (v == null) return early(70);
  const rv = Math.min(v, 0x0303); // TLS 1.3 的紀錄層寫 TLS 1.2
  const late = (desc) => bye(desc, rv);
  const pick = (mine, theirs) => (P.prefer ? mine.find((c) => theirs.includes(c)) : theirs.find((c) => mine.includes(c)));
  const key = certKey(t);
  // ALPN：伺服器的清單照順序找用戶端也有的
  const alpnSel = () => {
    if (!P.alpn || !ch.alpn) return { proto: null };
    const p = P.alpn.list.find((x) => ch.alpn.includes(x));
    if (p) return { proto: p };
    return P.alpn.miss === 'alert' ? { alert: true } : { proto: P.alpn.miss === 'http/1.1' ? 'http/1.1' : null };
  };
  const alpnExt = (p) => tlsExt(0x10, be16(p.length + 1) + C(p.length) + p);
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const exts = (list) => (lib === 'gnutls' ? shuffle(list) : list).join('');
  if (v === 0x0304) {
    const cs = pick(P.tls13, ch.ciphers);
    if (cs == null) return late(40);
    // OpenSSL 在 key_share 之前先處理 ALPN（final_alpn）；選到的協定在加密過的 EncryptedExtensions 裡（長度沒有跟著變）
    if (lib === 'openssl' && alpnSel().alert) return late(120);
    // key_share：OpenSSL 照用戶端送的順序找伺服器也有的；Go 照自己的順序；GnuTLS 只認它挑好的群組（用戶端的順序裡第一個它認得的）
    const mineIn = (g) => P.groups.includes(g) && (!ch.groups.length || ch.groups.includes(g));
    const cand = lib === 'gnutls' ? ch.groups.find((g) => P.groups.includes(g)) : null;
    const share = lib === 'go' ? P.groups.find((g) => ch.shares.includes(g)) : lib === 'gnutls' ? ch.shares.find((g) => g === cand) : ch.shares.find(mineIn);
    const sv = tlsExt(0x2b, '\x03\x04');
    if (share == null) {
      if (!ch.keyShare) return late(109);
      const g = lib === 'gnutls' ? cand : P.groups.find((x) => ch.groups.includes(x));
      if (g == null) return late(40);
      // HelloRetryRequest：版本 TLS 1.2、固定的亂數、照抄用戶端的 session ID；之後一定接一個 ChangeCipherSpec（RFC 8446 D.4 的相容模式）
      const b = '\x03\x03' + TLS_HRR_RANDOM + C(ch.sid.length) + ch.sid + be16(cs) + '\0' + (() => { const e = exts([sv, tlsExt(0x33, be16(g))]); return be16(e.length) + e; })();
      const hrr = rec(0x16, 0x0303, C(2) + be24(b.length) + b), ccs = rec(0x14, 0x0303, C(1));
      // OpenSSL 寫在同一次 flush；Go 與 GnuTLS 是兩次寫
      return lib === 'openssl' ? [ev(hrr + ccs, work())] : [ev(hrr, work()), ev(ccs, 0.00003)];
    }
    // 對得上的 key_share：ServerHello、ChangeCipherSpec，之後的都加密了（長度照 nsock 那邊的模型）
    const e = exts([sv, tlsExt(0x33, be16(share) + be16(GROUP_KEY[share] || 32) + rndBytes(GROUP_KEY[share] || 32))]);
    const b = '\x03\x03' + rndBytes(32) + C(ch.sid.length) + ch.sid + be16(cs) + '\0' + be16(e.length) + e;
    // psk_key_exchange_modes（1 個位元組的長度 + 模式）裡有 psk_dhe_ke（1）：Go 才送票
    const km = ch.get(0x2d), psk = km != null && [...km.slice(1)].some((x) => x.charCodeAt(0) === 1);
    const rest = tlsShake(t, t.seed + ':' + Math.random(), { hrr: false, psk }).sf.slice(5 + 4 + 118);
    return [ev(rec(0x16, 0x0303, C(2) + be24(b.length) + b) + rest, work(0.0012))];
  }
  // ── TLS 1.2 以前 ──
  let proto = null;
  if (lib === 'go') { const a = alpnSel(); if (a.alert) return late(120); proto = a.proto; } // Go 先看 ALPN 才挑加密套件
  const ffdhe = ch.groups.some((g) => g >= 256 && g <= 260);
  // ECDHE 的群組（tls1_shared_group）：用戶端沒送 supported_groups 就是伺服器的第一個；不然照伺服器或用戶端的順序找兩邊都有的
  const ecs = (g) => g < 256;
  const ecGroup = !ch.groups.length ? P.groups.find(ecs) : P.prefer ? P.groups.find((g) => ecs(g) && ch.groups.includes(g)) : ch.groups.find((g) => ecs(g) && P.groups.includes(g));
  const usable = (c) => {
    const s = CS12[c];
    if (!s || (s[4] && v < 0x0303)) return false;
    if (s[1] === 'rsa' && key.type !== 'rsa') return false;
    if (s[1] === 'ecdsa' && key.type !== 'ec') return false;
    if (s[1] === 'dss') return false;
    if (s[0] === 'rsa' && key.type !== 'rsa') return false;
    if (s[0] === 'dhe' && !(P.dhe || (lib === 'gnutls' && ffdhe))) return false;
    if (s[0] === 'ecdhe' && ecGroup == null) return false;
    return true;
  };
  const cs = pick(P.ciphers.filter(usable), ch.ciphers.filter(usable));
  if (cs == null) return late(40);
  if (lib !== 'go') { const a = alpnSel(); if (a.alert) return late(120); proto = a.proto; }
  const S = CS12[cs];
  // 亂數：有 TLS 1.3 的伺服器談成 TLS 1.2 以下，最後 8 個位元組是 RFC 8446 的「DOWNGRD」；前 4 個位元組是時間的只有舊的實作
  let random = P.time ? be32(Math.floor((t.clock ? t.clock() : t.now ? t.now() : Date.now()) / 1000)) + rndBytes(28) : rndBytes(32);
  if (vmax >= 0x0304) random = random.slice(0, 24) + 'DOWNGRD' + (v === 0x0303 ? '\x01' : '\x00');
  const ticket = ch.ticket && !!P.tickets;
  const sid = lib === 'openssl' && ticket ? '' : rndBytes(P.sid);
  const E = [];
  const ecc = S[0] === 'ecdhe' || S[1] === 'ecdsa';
  const ecpf = ecc && ch.ecpf ? tlsExt(0x0b, lib === 'openssl' ? '\x03\x00\x01\x02' : '\x01\x00') : null;
  const ri = ch.reneg ? tlsExt(0xff01, '\0') : null, tk = ticket ? tlsExt(0x23, '') : null, al = proto ? alpnExt(proto) : null;
  const etm = ch.etm && S[2] === 'cbc' && lib !== 'go' ? tlsExt(0x16, '') : null, ems = ch.ems ? tlsExt(0x17, '') : null;
  // 延伸欄位的順序：OpenSSL 是 ext_defs 的順序；Go 是 serverHelloMsg.marshal 的順序；GnuTLS 每次打亂
  if (lib === 'go') E.push(tk, ri, ems, al, ecpf);
  else E.push(ri, ecpf, tk, al, etm, ems);
  const e = exts(E.filter(Boolean));
  const b = be16(v) + random + C(sid.length) + sid + be16(cs) + '\0' + (e.length ? be16(e.length) + e : '');
  const sh = C(2) + be24(b.length) + b;
  const chain = t.chain && t.chain.length ? t.chain : [noiseBytes('cert' + t.seed, t.certLen || 900)];
  const list = chain.map((d) => be24(d.length) + d).join('');
  let out = rec(0x16, v, sh) + rec(0x16, v, C(11) + be24(list.length + 3) + be24(list.length) + list);
  if (S[0] !== 'rsa') {
    // ServerKeyExchange：DH 的 p、g、Ys 或 ECDH 的群組與公開金鑰，加上簽章（TLS 1.2 前面有簽章演算法）
    let params;
    if (S[0] === 'dhe') {
      const sec = key.bits >= 7680 ? 192 : key.bits >= 4096 ? 152 : key.bits >= 3072 ? 128 : 112; // OpenSSL 的 ssl_get_auto_dh：照憑證的安全強度
      const plen = P.dh ? P.dh.length : { 112: 256, 128: 384, 152: 512, 192: 1024 }[sec];
      const p = P.dh || plen === 256 ? P.dh || MODP2048 : '\xff\xff\xff\xff\xff\xff\xff\xff' + noiseBytes('modp' + plen, plen - 16) + '\xff\xff\xff\xff\xff\xff\xff\xff';
      params = be16(p.length) + p + be16(1) + '\x02' + be16(plen) + C(1 + Math.floor(Math.random() * 254)) + rndBytes(plen - 1);
    } else {
      const n = GROUP_KEY[ecGroup] || 65;
      params = C(3) + be16(ecGroup) + C(n) + (ecGroup === 29 || ecGroup === 30 ? '' : '\x04') + rndBytes(ecGroup === 29 || ecGroup === 30 ? n : n - 1);
    }
    const theirs = ch.get(13) != null ? list16(ch.get(13), 2) : [key.type === 'ec' ? 0x0203 : 0x0201];
    const fits = key.type === 'ec' ? SIG_EC : SIG_RSA;
    const mine = OSSL_SIGALGS.filter((x) => fits.has(x));
    const sa = (P.prefer ? mine.find((x) => theirs.includes(x)) : theirs.find((x) => mine.includes(x))) ?? (key.type === 'ec' ? 0x0403 : 0x0401);
    const sig = key.type === 'ec' ? '\x30\x45' + rndBytes(69) : rndBytes((key.bits || 2048) / 8);
    const ske = params + (v >= 0x0303 ? be16(sa) : '') + be16(sig.length) + sig;
    out += rec(0x16, v, C(12) + be24(ske.length) + ske);
  }
  if (P.certReq) {
    // CertificateRequest（OpenSSL 的 tls_construct_certificate_request）：憑證的種類 rsa_sign、dss_sign、ecdsa_sign，TLS 1.2 的簽章演算法，CA 的清單是空的
    const sa = OSSL_SIGALGS.map(be16).join('');
    const cr = C(3, 1, 2, 64) + (v >= 0x0303 ? be16(sa.length) + sa : '') + be16(0);
    out += rec(0x16, v, C(13) + be24(cr.length) + cr);
  }
  out += rec(0x16, v, C(14, 0, 0, 0));
  return [ev(out, work(S[0] === 'rsa' ? 0.0012 : 0.0025))];
}
/**
 * nmap（nsock 的 SSL 連線，OpenSSL 3.0）與伺服器的 TLS 交握：各段在線路上的大小（內容是加密過的，看起來是亂數）。
 * TLS 1.3：ClientHello → ServerHello + ChangeCipherSpec + 加密的（EncryptedExtensions、（CertificateRequest、）Certificate、CertificateVerify、Finished）→
 * ChangeCipherSpec +（空的 Certificate +）Finished；伺服器之後再送 NewSessionTicket（OpenSSL 的預設兩張，程式的設定見 nst；Go 的跟第一批一起送）。
 * 伺服器的群組沒有 X25519（OpenSSL 的用戶端只送 X25519 的 key_share）：先回 HelloRetryRequest + ChangeCipherSpec（hrr），
 * 用戶端再送 ChangeCipherSpec + 第二個 ClientHello（ch2，key_share 換成伺服器要的群組），之後的 ServerHello 後面就沒有 ChangeCipherSpec。
 * o.hrr = false：不管群組（腳本自己送 ClientHello 的時候，用它的後半段）；o.psk = false：用戶端沒有送 psk_dhe_ke（tls.lua 自己組的 ClientHello；nsock 的 OpenSSL 有）
 */
export function tlsShake(t, seed, o = {}) {
  const P = t.prog ? tlsProf(t) : null;
  // HelloRetryRequest 挑的群組：OpenSSL 用戶端預設的 supported_groups 裡伺服器也有的（伺服器優先的照伺服器的順序）
  const hrrG = o.hrr === false || !P || P.vers[1] < 0x0304 || !P.groups || P.groups.includes(29) ? null
    : P.prefer ? P.groups.find((g) => OSSL_GROUPS.includes(g)) : OSSL_GROUPS.find((g) => P.groups.includes(g));
  const share = hrrG != null ? GROUP_KEY[hrrG] || 65 : 32;
  const certReq = !!(P && P.certReq);
  // 有 SNI 的話 ClientHello 多一個 server_name 延伸欄位：類型 2 + 長度 2 + 清單長度 2 + 名稱類型 1 + 名稱長度 2 + 名稱
  const chLen = 0x1fb - 4 + (t.sni ? 9 + t.sni.length : 0);
  const ch = rec(0x16, 0x0301, C(1) + be24(chLen) + noiseBytes('ch' + seed, chLen));
  // HelloRetryRequest：版本 2 + 亂數 32 + session ID（1 + 32）+ 套件 2 + 壓縮 1 + 延伸欄位（2 + supported_versions 6 + key_share 的群組 6）
  const hrr = hrrG == null ? null : rec(0x16, 0x0303, C(2) + be24(84) + noiseBytes('hr' + seed, 84)) + rec(0x14, 0x0303, C(1));
  const ch2 = hrrG == null ? null : rec(0x14, 0x0303, C(1)) + rec(0x16, 0x0303, C(1) + be24(chLen + share - 32) + noiseBytes('c2' + seed, chLen + share - 32));
  // TLS 1.3 的 Certificate：標頭 4 + context 1 + 清單長度 3 + 每張（長度 3 + DER + 延伸欄位的長度 2）
  const cert = t.chain && t.chain.length ? 4 + 1 + 3 + t.chain.reduce((a, d) => a + 3 + d.length + 2, 0) : (t.certLen || 900) + 120;
  // CertificateVerify：標頭 4 + 演算法 2 + 長度 2 + 簽章（RSA 是金鑰的位元組數，ECDSA 的 DER 大約 71）
  const pk = t.chain && t.chain.length && certInfo(t.chain[0]) ? certInfo(t.chain[0]).pubkey : null;
  const cv = 4 + 2 + 2 + (pk ? (pk.type === 'ec' ? 71 : pk.bits / 8) : 256);
  // CertificateRequest：標頭 4 + context 1 + 延伸欄位的長度 2 + signature_algorithms（4 + 2 + 每個演算法 2）
  const cr = certReq ? rec(0x17, 0x0303, noiseBytes('cr' + seed, 4 + 1 + 2 + 4 + 2 + OSSL_SIGALGS.length * 2 + 17)) : '';
  // ServerHello：版本 2 + 亂數 32 + session ID 33 + 套件 2 + 壓縮 1 + 延伸欄位（2 + supported_versions 6 + key_share 8 + 金鑰）
  const sh = 86 + share;
  const sf = rec(0x16, 0x0303, C(2) + be24(sh) + noiseBytes('sh' + seed, sh)) + (hrr ? '' : rec(0x14, 0x0303, C(1)))
    + rec(0x17, 0x0303, noiseBytes('ee' + seed, 27 + 17)) + cr + rec(0x17, 0x0303, noiseBytes('ct' + seed, cert + 17)) + rec(0x17, 0x0303, noiseBytes('cv' + seed, cv + 17)) + rec(0x17, 0x0303, noiseBytes('fn' + seed, 52 + 17));
  // 用戶端：ChangeCipherSpec（HelloRetryRequest 之後已經送過了）、沒有憑證就回空的 Certificate（標頭 4 + context 1 + 清單長度 3）、Finished
  const cf = (hrr ? '' : rec(0x14, 0x0303, C(1))) + (certReq ? rec(0x17, 0x0303, noiseBytes('cc' + seed, 8 + 17)) : '') + rec(0x17, 0x0303, noiseBytes('cf' + seed, 52 + 17));
  const nst = t.tickets === 0 || (P && P.nstPsk && o.psk === false) ? 0 : (P && P.nst) || 2;
  // 一張是一筆紀錄：handshake 訊息 + 內容的種類 1 + AEAD 的標籤 16（OpenSSL 的票 216）
  const tk = ['t1', 't2'].slice(0, nst).map((k) => rec(0x17, 0x0303, noiseBytes(k + seed, ((P && P.nstLen) || 216) + 17))).join('');
  if (P && P.nstFirst && !certReq) return { ch, sf: sf + tk, cf, tk: '', hrr, ch2 };
  return { ch, sf, cf, tk, hrr, ch2 };
}
/**
 * TLS 1.3 交握之後，respId 在 dst:port 的那個程式送幾張 NewSessionTicket（用戶端是 OpenSSL：psk_key_exchange_modes 有 psk_dhe_ke，
 * Go 的伺服器也會送）：OpenSSL 的預設兩張、Postfix 與 Go 一張、關掉的（PostgreSQL、IOS）不送。找不到程式或那個埠不講 TLS 是 null
 */
export function tlsTickets(state, respId, dst, port) {
  if (!state || respId == null || typeof dst !== 'number') return null;
  const s = srvAt(state, respId, dst, port, { now: () => SIM_EPOCH + (state.clock || 0) * 1000 });
  if (!s || !s.tls) return null;
  return s.tls.tickets === 0 ? 0 : tlsProf(s.tls).nst || 2;
}
/**
 * 用戶端提 offers（ALPN）的時候，那台的那個埠挑哪一個：跟 nmap 的 tls-alpn 用同一份設定（TLS_PROGS 的 alpn：照伺服器的順序挑第一個對得到的）。
 * 回傳 'h2'、'http/1.1' 這些；null 是伺服器沒有設 ALPN（不回）；'alert' 是對不到、送 no_application_protocol；找不到程式或不講 TLS 是 undefined
 */
export function tlsAlpn(state, respId, dst, port, offers) {
  if (!state || respId == null || typeof dst !== 'number') return undefined;
  const s = srvAt(state, respId, dst, port, { now: () => SIM_EPOCH + (state.clock || 0) * 1000 });
  if (!s || !s.tls) return undefined;
  const P = tlsProf(s.tls);
  if (!P.alpn) return null;
  const p = P.alpn.list.find((x) => offers.includes(x));
  return p || (P.alpn.miss === 'alert' ? 'alert' : P.alpn.miss === 'http/1.1' ? 'http/1.1' : null);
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
export function srvReset() { mysqlConns.clear(); ftpPasvPorts = new WeakMap(); ftpKids = new WeakMap(); }
/** 單元測試直接拿幾個 HTTP 伺服器來用（關卡裡不一定有用 Apache 或 Go 的 HTTPS 伺服器） */
export const HTTP_MODELS = { nginxSrv, apacheSrv, goHttpSrv };
/** mysqld 的 TLS：版本挑設定，憑證鏈是自己產生的伺服器憑證加上 CA（OpenSSL 用 ca.pem 自動補上憑證鏈） */
const mysqlProg = (ver) => (/^8\.0\./.test(ver) ? 'mysql80' : /^8\./.test(ver) ? 'mysql84' : 'mysql9');
function mysqlTls(ver, certs, sni) {
  const chain = [certDer(certs.server), certDer(certs.ca)];
  return { lib: 'openssl', prog: mysqlProg(ver), chain, sni, certLen: chain.reduce((a, x) => a + x.length, 0) };
}
/**
 * MySQL 8.0：連上就送 Handshake v10（版本、連線編號、20 個位元組的 salt、caching_sha2_password）；收到不是 HandshakeResponse 的東西回錯誤關掉。
 * 跟 lineSrv 一樣送完 Handshake 才讀（server_mpvio_write_packet 之後才 read_packet）：在那之前到的資料在核心的緩衝區裡等，回應比 Handshake 晚。
 * o.tls：SSL request（32 個位元組、能力旗標有 CLIENT_SSL）之後 SSL_accept（parse_client_handshake_packet），之後的封包在 TLS 裡、序號從 2 起
 */
function mysqlSrv(ver, seed, o = {}) {
  const n = (mysqlConns.get(seed) || 0) + 1;
  mysqlConns.set(seed, n);
  const id = 8 + n;
  // generate_user_salt（crypt_genhash_impl.cc）：亂數的每個位元組 & 0x7f，0 變 1、$ 變 %（要是合法的 UTF-8）
  const salt = noiseBytes('salt' + seed + id, 20, 0, 0x7f).replace(/[\0$]/g, (c) => (c === '\0' ? '\x01' : '%'));
  const p = C(10) + ver + '\0' + le32(id) + salt.slice(0, 8) + '\0' + '\xff\xff' + C(0xff) + '\x02\0' + '\xff\xdf' + C(21) + '\0'.repeat(10) + salt.slice(8) + '\0' + 'caching_sha2_password\0';
  let buf = '', done = false, want = 1, ready = 0;
  const g = o.tls ? tlsGate(o.tls) : null;
  const step = (b) => {
    if (g && g.waiting) return g.feed(b);
    if (done) return [];
    buf += b;
    if (buf.length < 4) return [];
    const seq = buf.charCodeAt(3), len = buf.charCodeAt(0) | (buf.charCodeAt(1) << 8) | (buf.charCodeAt(2) << 16);
    if (g && !g.on && seq === 1 && len >= 32 && buf.length >= 4 + len && (buf.charCodeAt(5) & 0x08)) {
      const rest = buf.slice(4 + len);
      buf = ''; want = 2; g.pend();
      return rest ? g.feed(rest) : [];
    }
    done = true;
    // 序號不對：Got packets out of order（ER_NET_PACKETS_OUT_OF_ORDER 1156）；序號對、內容太短：Bad handshake（1043）
    const msg = seq !== want ? '\xff' + le16(1156) + '#08S01Got packets out of order' : '\xff' + le16(1043) + '#08S01Bad handshake';
    return [ev(le16(msg.length) + '\0' + C(seq !== want ? want : want + 1) + msg, work()), fin()];
  };
  return {
    open: (t = 0) => { const dt = work(0.0009); ready = t + dt; return [ev(le16(p.length) + '\0' + '\0' + p, dt)]; },
    starttls: () => (g ? g.starttls() : null),
    data(b, t = 0) {
      const out = step(b), wait = Math.max(0, ready - t);
      if (wait && out.length) out[0] = { ...out[0], dt: (out[0].dt || 0) + wait };
      return out;
    },
  };
}
/**
 * PostgreSQL（postmaster.c 的 ProcessStartupPacket）：先讀 4 個位元組的長度，不合理（< 8 或 > 10000）就直接關（記一筆 invalid length of startup packet）；
 * 協定版本不是 3：回 FATAL 的 ErrorResponse（0A000 unsupported frontend protocol）再關。
 * SSLRequest：o.tls（Ubuntu 的 pg_createcluster 設了 ssl = on、snakeoil）回 'S' 再交握（之後的封包在 TLS 裡，交握之後再送 SSLRequest 就是不支援的協定）；
 * 沒有（Docker 的映像檔，ssl 預設 off）回 'N'
 */
function pgSrv(major, file, line, o = {}) {
  let buf = '', done = false;
  const g = o.tls ? tlsGate(o.tls) : null;
  return {
    open: () => [],
    starttls: () => (g ? g.starttls() : null),
    data(b) {
      if (g && g.waiting) return g.feed(b);
      if (done) return [];
      buf += b;
      if (buf.length < 4) return [];
      const len = ((buf.charCodeAt(0) << 24) | (buf.charCodeAt(1) << 16) | (buf.charCodeAt(2) << 8) | buf.charCodeAt(3)) >>> 0;
      if (len < 8 || len > 10000) { done = true; return [fin(work())]; }
      if (buf.length < len) return [];
      done = true;
      const ma = (buf.charCodeAt(4) << 8) | buf.charCodeAt(5), mi = (buf.charCodeAt(6) << 8) | buf.charCodeAt(7);
      if (ma === 1234 && mi === 5679 && !(g && g.on)) {
        done = false; buf = buf.slice(len);
        if (!g) return [ev('N', work())];
        g.pend();
        const rest = buf; buf = '';
        return [ev('S', work()), ...(rest ? g.feed(rest) : [])];
      }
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
const le64 = (v) => { let s = ''; v = BigInt(v); for (let i = 0; i < 8; i++) { s += C(Number(v & 255n)); v >>= 8n; } return s; };
/**
 * Samba 4.19 的 SMB2 NEGOTIATE（smb2_negprot.c 的 smbd_smb2_request_process_negprot，預設的 smb.conf、standalone server）：
 *   方言照伺服器的順序（3.1.1、3.0.2、3.0、2.1、2.0.2）挑第一個用戶端也有的；SecurityMode 只有 signing enabled（signing_mandatory 是 AD DC 才有）；
 *   ServerGuid 是 negprot_spnego 的前 16 個位元組：小寫的 NetBIOS 名稱補 0；Capabilities：DFS（host msdfs）、LEASING（2.1 以上，smb2 leases、oplocks）、
 *   LARGE_MTU（2.1 以上而且不是 139 埠的 NBT；MULTI_CHANNEL、ENCRYPTION 要用戶端的 Capabilities 也有）；三個上限是 smb2 max read / write / trans 的 8 MiB
 *   （沒有 LARGE_MTU 是 64 KiB）；SystemTime 是收到要求的時間，ServerStartTime 一定是 0；
 *   安全性緩衝區是 gensec 的 SPNEGO NegTokenInit（沒有 Kerberos：只有 NTLMSSP，mechListMIC 的位置放 not_defined_in_RFC4178@please_ignore，從 0x80 開始）；
 *   3.1.1 的 negotiate context：PREAUTH_INTEGRITY（SHA-512、32 位元組的亂數 salt），補到 8 的倍數之後接在緩衝區後面。
 * 回應的 SMB2 標頭照抄要求的 CreditCharge、MessageId、PID、TreeId、SessionId、Signature，Flags 加上 SERVER_TO_REDIR，給 1 個 credit
 */
function smb2Negprot(pkt, o) {
  const u16 = (s, i) => (s.charCodeAt(i) & 255) | ((s.charCodeAt(i + 1) & 255) << 8);
  const u32 = (s, i) => (u16(s, i) + u16(s, i + 2) * 65536) >>> 0;
  const ber = (tag, body) => C(tag) + (body.length < 128 ? C(body.length) : body.length < 256 ? '\x81' + C(body.length) : '\x82' + be16(body.length)) + body;
  const hdr = (status) => '\xfeSMB' + le16(64) + pkt.slice(6, 8) + le32(status) + '\0\0' + le16(Math.max(1, u16(pkt, 6))) + le32((u32(pkt, 16) | 1) >>> 0) + le32(0) + pkt.slice(24, 64);
  // smbd_smb2_request_error：錯誤的本體是 StructureSize 9、ErrorContextCount 0、ByteCount 0 再一個位元組
  const error = (status) => hdr(status) + le16(9) + '\0\0' + le32(0) + '\0';
  const body = pkt.slice(64);
  if (body.length < 36 || u16(body, 0) !== 36) return error(0xc000000d);
  const count = u16(body, 2), caps = u32(body, 8);
  if (!count || body.length < 36 + count * 2) return error(0xc000000d);
  const offered = Array.from({ length: count }, (_, i) => u16(body, 36 + i * 2));
  const dialect = [0x0311, 0x0302, 0x0300, 0x0210, 0x0202].find((x) => offered.includes(x));
  if (dialect == null) return error(0xc00000bb); // NT_STATUS_NOT_SUPPORTED
  let preauth = null, cipher = false;
  if (dialect === 0x0311) {
    // smb2_negotiate_context_parse：NegotiateContextOffset 從標頭算，每個 context 補到 8 的倍數
    let p = u32(body, 28);
    const n = u16(body, 32);
    for (let i = 0; i < n; i++) {
      if (p + 8 > pkt.length) return error(0xc000000d);
      const type = u16(pkt, p), dl = u16(pkt, p + 2);
      if (p + 8 + dl > pkt.length) return error(0xc000000d);
      if (type === 1 && !preauth) preauth = pkt.slice(p + 8, p + 8 + dl);
      if (type === 2) cipher = true;
      p += 8 + dl + ((8 - (dl % 8)) % 8);
    }
    if (!preauth || preauth.length < 4) return error(0xc000000d);
    const hc = u16(preauth, 0), sl = u16(preauth, 2);
    if (!hc || preauth.length < 4 + hc * 2 + sl) return error(0xc000000d);
    if (!Array.from({ length: hc }, (_, i) => u16(preauth, 4 + i * 2)).includes(1)) return error(0xc05d0000); // NO_PREAUTH_INTEGRITY_HASH_OVERLAP
  }
  const nbt = o.port === 139, big = dialect >= 0x0210 && !nbt;
  const capsOut = 0x1 | (dialect >= 0x0210 ? 0x2 : 0) | (big ? 0x4 : 0) | (dialect >= 0x0300 && caps & 0x8 ? 0x8 : 0) | (dialect >= 0x0300 && caps & 0x40 && !cipher ? 0x40 : 0);
  const max = big ? 8388608 : 65536;
  const blob = ber(0x60, ber(6, '\x2b\x06\x01\x05\x05\x02') + ber(0xa0, ber(0x30, ber(0xa0, ber(0x30, ber(6, '\x2b\x06\x01\x04\x01\x82\x37\x02\x02\x0a')))
    + ber(0xa3, ber(0x30, ber(0xa0, ber(0x1b, 'not_defined_in_RFC4178@please_ignore')))))));
  const guid = String(o.name || '').toLowerCase().slice(0, 15).padEnd(16, '\0');
  const nt = BigInt(Math.floor(o.nowMs * 1000)) * 10n + 116444736000000000n;
  let ctx = '', ctxOff = 0;
  if (dialect === 0x0311) {
    const end = 0x80 + blob.length;
    ctxOff = end + ((8 - (end % 8)) % 8);
    const data = le16(1) + le16(32) + le16(1) + noiseBytes(o.seed + '/salt', 32);
    ctx = '\0'.repeat(ctxOff - end) + le16(1) + le16(data.length) + le32(0) + data;
  }
  const fixed = le16(0x41) + le16(1) + le16(dialect) + le16(dialect === 0x0311 ? 1 : 0) + guid + le32(capsOut) + le32(max) + le32(max) + le32(max)
    + le64(nt) + le64(0) + le16(0x80) + le16(blob.length) + le32(ctxOff);
  return hdr(0) + fixed + blob + ctx;
}
/**
 * Samba smbd 4.19（server min protocol = SMB2_02）：NetBIOS 的工作階段訊息。第一個封包是 SMB2 的 NEGOTIATE → smb2Negprot（連線不關）；
 * SMB1 的 Negotiate 裡沒有 SMB2 的方言 → 回 DialectIndex 0xFFFF（沒有可以用的方言）就斷線（reply_negprot 的 exit_server_cleanly）。
 * 其他看不懂的封包直接斷線。139 埠的 Session Request 回 Positive Session Response
 */
function smbSrv(o = {}) {
  let buf = '', done = false, neg = false;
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
      // SMB2：第一個 NEGOTIATE 回應之後，這個模擬不再處理別的要求（SESSION_SETUP 之後的部分沒有做）
      if (pkt.slice(0, 4) === '\xfeSMB') {
        buf = buf.slice(4 + len);
        if (neg || pkt.length < 64 || pkt.charCodeAt(12) !== 0 || pkt.charCodeAt(13) !== 0) return [];
        neg = true;
        const r = smb2Negprot(pkt, { ...o, nowMs: o.now ? o.now() : 0 });
        return [ev('\0' + be24(r.length) + r, work(0.0006))];
      }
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
function slapdSrv(o = {}) {
  let buf = '';
  // StartTLS（starttls.c）：TLS 設好了才有（main.c 的 LDAP_OPT_X_TLS_NEWCTX 成功才 load_extop）
  const g = o.tls ? tlsGate(o.tls, !!o.on) : null;
  return {
    open: () => [],
    starttls: () => (g ? g.starttls() : null),
    data(b) {
      if (g && g.waiting) return g.feed(b);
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
        // StartTLS 答應了：connection_read 下一次讀就是 TLS 的 accept（已經收到的也算）
        if (g && g.waiting) { const rest = buf; buf = ''; if (rest) out.push(...g.feed(rest)); return out; }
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
    if (op === 0x77) { // ExtendedRequest（extended.c 的 do_extended、fe_extended）：requestName [0]、requestValue [1]
      const L = berLen(rest, 1), inner = rest.slice(1 + L[1], 1 + L[1] + L[0]);
      if (inner.charCodeAt(0) !== 0x80) return null; // 解不開：send_ldap_discon（decoding error）
      const L2 = berLen(inner, 1), oid = inner.slice(1 + L2[1], 1 + L2[1] + L2[0]), after = inner.slice(1 + L2[1] + L2[0]);
      // ExtendedResponse：沒有 responseName、responseValue（starttls_extop 沒設 sr_rspoid）
      const xr = (code, text) => [msg(ber(0x78, ber(0x0a, C(code)) + ber(4, '') + ber(4, text)))];
      if (oid !== '1.3.6.1.4.1.1466.20037' || !g) return xr(2, 'unsupported extended operation');
      if (after.length) return xr(2, 'no request data expected');
      if (g.on) return xr(1, 'TLS already started');
      g.pend();
      return xr(0, '');
    }
    return [msg(ber(0x65 + 0, ber(0x0a, '\x02') + ber(4, '') + ber(4, 'unknown operation')))];
  }
}
/**
 * xrdp 0.9.24（xrdp_iso.c）：X.224 Connection Request → Connection Confirm（SRC-REF 0x1234）；用戶端要了 TLS 而且有憑證就選 TLS。TPKT 的版本不是 3 就斷線。
 * o.tls：TLS 的設定（Ubuntu 的 /etc/xrdp/cert.pem 是 snakeoil 的連結，xrdp.ini 的 ssl_protocols=TLSv1.2, TLSv1.3）—— 選了 TLS 就等用戶端交握；
 * 交握之後收到的第一個 PDU（libxrdp_get_pdu_bytes：第一個位元組是 3 是 TPKT 的長度，不然是 fast-path 的長度）不是 TPKT：xrdp_iso_recv_msg 回錯、斷線
 */
function xrdpSrv(o = {}) {
  let buf = '', done = false, tbuf = '';
  const g = o.tls ? tlsGate(o.tls) : null;
  const base = {
    open: () => [],
    data(b) {
      if (g && g.on) {
        if (tbuf === null) return [];
        tbuf += b;
        if (tbuf.length < 4) return [];
        const b1 = tbuf.charCodeAt(1), need = tbuf.charCodeAt(0) === 3 ? (tbuf.charCodeAt(2) << 8) | tbuf.charCodeAt(3) : b1 & 0x80 ? ((b1 & 0x7f) << 8) | tbuf.charCodeAt(2) : b1;
        if (tbuf.length < need) return [];
        const bad = tbuf.charCodeAt(0) !== 3;
        tbuf = null;
        // TPKT（MCS Connect Initial）之後的 RDP 交握沒有做：不回
        return bad ? [fin(work())] : [];
      }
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
      if (neg && req & 1 && g) g.pend();
      return [ev('\x03\0' + be16(4 + cc.length) + cc, work(0.0007))];
    },
  };
  if (!g) return base;
  return { open: base.open, data: (b, t) => (g.waiting ? g.feed(b) : base.data(b, t)), starttls: () => g.starttls() };
}

// ───────────────────────── 其他 ─────────────────────────
/** named（BIND 9.18）走 TCP：每個訊息前面兩個位元組的長度；回答和 UDP 一樣（engine/udpsrv.js 的 bindAnswer）。看不懂的訊息就關掉連線 */
const bindSrv = (ver, host, ctx) => dnsTcpSrv((q) => (q.length < 12 ? null : bindAnswer(q, ver, host, ctx)));
/** DNS over TCP：每個訊息前面有 2 個位元組的長度；answer(查詢) 回傳回答，null 是看不懂（關掉連線） */
function dnsTcpSrv(answer) {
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
        const r = answer(q);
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
/** Asterisk 20（chan_pjsip 的 TCP 5060）：跟 UDP 一樣回 SIP 的要求；不是 SIP 的內容不理 */
function asteriskSrv(ver, src, sport, clock, host, cfg) {
  let buf = '';
  return {
    open: () => [],
    data(b) {
      buf += b;
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return [];
      const req = buf.slice(0, end + 4);
      buf = buf.slice(end + 4);
      // 回答和 UDP 一樣（engine/udpsrv.js 的 pjsipOptions：endpoint、驗證、OPTIONS 與 REGISTER，PJSIP 的 Via 參數順序）；要求沒有 rport，Via 只加 received
      const r = pjsipOptions(req, src, sport, ver, { ms: clock(), host }, cfg);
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
  // FTP 被動模式開著的埠（vsftpd 的資料連線）
  const pv = perState(ftpPasvPorts, state).get(`${respId}/${port}`);
  if (pv && pv.api.ip === dst) return plain('vsftpd-data', () => ftpDataSrv(pv, env));
  const sni = env.sni || null;
  // 伺服器送出去的憑證鏈（真的 DER）；certLen 是整條鏈的大小
  const withCert = (t, cert, send) => { const chain = certChain(cert, send); return { ...t, chain, sni, certLen: chain.reduce((a, x) => a + x.length, 0) || t.certLen }; };
  // clock()：這台設備自己的時鐘（毫秒；沒對時的 IOS 交換器從 1993 年算起），亂數裡放時間的 TLS 實作用
  const clock = () => deviceTime(state, d).ms + (now() - SIM_EPOCH - (state.clock || 0) * 1000);
  const tls = (key, t, app, plainApp) => ({ key, tls: { seed, sni, ...t }, app, raw: () => tlsRaw({ seed, sni, now, clock, ...t }, plainApp || app) });
  // STARTTLS 之後的 TLS 設定（伺服器模型的 tlsGate 用）
  const stls = (t) => () => ({ seed, sni, now, clock, ...t });
  // 公共 DNS 與家用路由器的 dnsmasq 用 TCP 53 回答的內容和 UDP 的一樣（engine/udpsrv.js）
  const overUdp = (q) => { const r = udpServe(state, respId, dst, 53, q, env); return (r && r.d) || null; };
  if (port === 53 && d.dnsProxy) return plain('dnsmasq', () => dnsTcpSrv(overUdp));
  // 網際網路上的主機
  if (d.kind === 'internet') {
    const h = (d.inet.hosts || []).find((x) => parseIp(x.ip) === dst) || {};
    // Wikimedia（ui/wmf-web.js）：80 是 HAProxy（轉到 HTTPS），443 解開 TLS 之後同樣的規則；看不懂的要求 HAProxy 回 400
    if (h.ip === INET_WIKI.ip && (port === 80 || port === 443)) {
      const client = typeof env.src === 'number' ? fmtIp(env.src >>> 0) : String(env.src ?? '');
      const wiki = (https) => {
        const out = (r, m) => head(`HTTP/1.1 ${r.code} ${r.reason}`, r.headers) + (m === 'HEAD' ? '' : u8(r.body.map((l) => l + '\n').join('')));
        return httpSrv((q) => {
          const r = wmfReply({ https, host: q.headers.host ?? null, path: q.uri.replace(/^https?:\/\/[^/]*/i, '') || '/', method: q.method, ua: q.headers['user-agent'] ?? null, now: now(), client });
          return { text: out(r, q.method), close: r.close };
        }, (q) => (q && q.rline
          // 版本不是 HTTP（nmap 的 OPTIONS / RTSP/1.0）：HAProxy 照樣當成一個要求（沒有 Host）；其他看不懂的回內建的 400
          ? out(wmfReply({ https, host: null, path: q.rline.uri, method: q.rline.method, ua: null, now: now(), client }), q.rline.method) : HAPROXY_400));
      };
      if (port === 80) return plain('haproxy', () => wiki(false));
      return tls('wmf', withCert({ lib: 'openssl', prog: 'wmf' }, certOf(d, sni || ip)), () => wiki(true));
    }
    const x = { kind: 'internet', title: h.name || ip, name: h.name || ip };
    if (port === 80) return plain('edge', () => edgeSrv(x, { now, ip, port }));
    // 名稱（h.name）是給人看的；沒有 SNI 的話是 DNS 裡指到這個位址的名稱，沒有就是 IP 的憑證（公開 CA 也簽 IP，例如 1.1.1.1）
    if (port === 443) return tls('edge', withCert({ lib: 'openssl', prog: 'edge' }, certOf(d, sni || certName(state, null, ip))), () => edgeSrv(x, { now, ip, port, https: true }));
    if (port === 25 && h.mail) {
      // 郵件主機的憑證也是公開 CA 簽的，名稱是 MX 的名稱；EHLO 列了 STARTTLS，答應了就照 Postfix 的設定交握
      const fq = h.name && /\./.test(h.name) ? h.name : `mx.${h.mail.domain}`;
      return plain('postfix', () => postfixSrv(fq, { tls: stls(withCert({ lib: 'openssl', prog: 'postfix' }, certOf(d, fq))) }));
    }
    if (port === 53) return plain('resolver', () => dnsTcpSrv(overUdp));
    if (port === 5201) return plain('iperf3', iperfSrv);
    if (port === 21 && h.ftp) return plain('vsftpd', () => vsftpdSrv({ state, devId: respId, ip: dst, env, seed: seed + '/' + now() }));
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
    return tls('ios-http', withCert({ lib: 'cisco', prog: PLATFORM[d.model] === 'c2960cx' ? 'ios' : 'iosxe', tickets: 0 }, certOf(d, ip)), () => iosHttp({ now }));
  }
  // FortiGate：管理服務（SSH、Telnet、HTTP、HTTPS）與 SSL-VPN 的埠
  if (d.kind === 'firewall' && CATALOG[d.model].vendor === 'Fortinet') {
    const boot = now() - ((state.clock || 0) + 86400 * 3) * 1000;
    const vpn = d.vpnServer && d.vpnServer.on && port === (+d.vpnServer.port || 10443);
    if (port === 22) return plain('fortissh', () => sshSrv(`SSH-2.0-${fortiSshId(seed + '/' + now())}`, { prof: SSH_PROFILES.fortios, keys: sshKeys(d, SSH_PROFILES.fortios), seed: seed + '/' + now() }));
    if (port === 23) return plain('fortitelnet', () => fortiTelnet(d));
    if (port === 80) return plain('fortihttp', () => fortiHttp({ now, ip, boot, seed }));
    if (port === 443 || vpn) return tls('fortihttp', withCert({ lib: 'openssl', prog: vpn && port !== 443 ? 'fortivpn' : 'fortigui' }, certOf(d, ip)), () => fortiHttp({ now, ip, boot, seed, https: true, vpn: vpn && port !== 443 }));
  }
  // MikroTik RouterOS 7：ssh、telnet、www、www-ssl（/ip service）
  if (d.ros) {
    if (port === 22) return plain('rossh', () => sshSrv('SSH-2.0-ROSSSH', { prof: SSH_PROFILES.ros, keys: sshKeys(d, SSH_PROFILES.ros), seed: seed + '/' + now() }));
    if (port === 23) return plain('rostelnet', rosTelnet);
    if (port === 80) return plain('roshttp', () => rosHttp({ now }));
    if (port === 443) return tls('roshttp', withCert({ lib: 'ros', prog: 'ros' }, certOf(d, ip)), () => rosHttp({ now }));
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
  if (!hasPort(d.services, 'tcp', port)) return plain('unknown', silent);
  const k = daemonOf(d, 'tcp', port), host = hostOf(d);
  const domain = (d.mail && d.mail.domain) || '';
  switch (k) {
    case 'sshd': return plain('sshd', () => opensshSrv(d, `SSH-2.0-${VERS.ssh}`, seed + '/' + now(), { greetDt: sshFirst(state, d) }));
    case 'vsftpd': return plain('vsftpd', () => vsftpdSrv({ state, devId: respId, ip: dst, env, seed: seed + '/' + now() }));
    case 'telnetd': return plain('telnetd', telnetdSrv);
    case 'master': {
      const fq = host.includes('.') ? host : domain ? `${host}.${domain}` : host;
      const t = withCert({ lib: 'openssl', prog: 'postfix' }, snakeoilCert(d));
      if (port === 465) return tls('postfix', t, () => postfixSrv(fq));
      return plain('postfix', () => postfixSrv(fq, { tls: stls(t) }));
    }
    case 'named': return plain('named', () => bindSrv(VERS.bind, host, { lookup: dnsLookup(state, d, dst, env.from, !!d.dnsForward) }));
    case 'nginx': case 'apache2': {
      const soft = serverSoft(webX(d)).name, ap = k === 'apache2';
      const mk = (https) => () => (ap ? apacheSrv(webX(d), soft, { now, port, https, hostName: host }) : nginxSrv(webX(d), soft, { now, port, https, ip }));
      const httpsPort = port === 443 || port === 8443 || (d.web && d.web.httpsPort === port);
      if (!httpsPort) return plain(k, mk(false));
      // 安裝的憑證；沒有網站設定的主機當作裝好了公開 CA 的憑證：有 SNI 就是那個名稱，沒有就是預設的那張（DNS 裡指到它的名稱）
      const cert = certOf(d, sni || certName(state, d, ip));
      const plainApp = ap ? mk(false) : () => nginxSrv(webX(d), soft, { now, port, ip, plainTls: true });
      return tls(k, withCert({ lib: 'openssl', prog: k, plain: ap ? null : 'nginx' }, cert, !!(d.web && d.web.chain)), mk(true), plainApp);
    }
    case 'slapd': {
      // 開著 636 的有設 TLS（同一份 snakeoil）：389 的 StartTLS 也用它；沒有設的（Ubuntu 的預設）沒有 StartTLS
      const t = withCert({ lib: 'gnutls', prog: 'slapd', tickets: 0 }, snakeoilCert(d));
      const tlsOk = (d.services || []).some((s) => s.proto === 'tcp' && +s.port === 636);
      return port === 636 ? tls('slapd', t, () => slapdSrv({ tls: stls(t), on: true })) : plain('slapd', () => slapdSrv(tlsOk ? { tls: stls(t) } : {}));
    }
    case 'smbd': return plain('smbd', () => smbSrv({ port, now, name: host.split('.')[0].toUpperCase(), seed: seed + '/' + now() }));
    case 'mysqld': { const t = mysqlTls(VERS.mysql, mysqlCerts(VERS.mysql, d.id), sni); return plain('mysqld', () => mysqlSrv(VERS.mysql, seed, { tls: stls(t) })); }
    case 'postgres': { const t = withCert({ lib: 'openssl', prog: 'postgres', tickets: 0 }, snakeoilCert(d)); return plain('postgres', () => pgSrv(16, 'postmaster.c', 2186, { tls: stls(t) })); }
    case 'xrdp': { const t = withCert({ lib: 'openssl', prog: 'xrdp', min: 0x0303 }, snakeoilCert(d)); return plain('xrdp', () => xrdpSrv({ tls: stls(t) })); }
    case 'rsync': return plain('rsync', rsyncSrv);
    case 'cupsd': return plain('cupsd', () => cupsSrv({ now }));
    case 'java': return plain('tomcat', () => tomcatSrv({ now }));
    case 'asterisk': return plain('asterisk', () => asteriskSrv(VERS.asterisk, env.src != null ? fmtIp(env.src) : ip, env.sport || 0, clock, respId, pjsipCfg(state, d)));
    case 'mosquitto': return port === 8883 ? tls('mosquitto', withCert({ lib: 'openssl', prog: 'mosquitto' }, snakeoilCert(d)), mqttSrv) : plain('mosquitto', mqttSrv);
    case 'iperf3': return plain('iperf3', iperfSrv);
    case 'mediamtx': return plain('mediamtx', rtspSrv);
    // FortiSandbox 的 OFTP（FortiGate 送檔案來）：Fortinet 自己的 oftpd，一開始就是 TLS（OpenSSL 3；5.x 預設最高 TLS 1.3、也收 1.2），連上之後不先送任何東西；
    // 第一個紀錄不像 TLS 就關掉、不送 alert（OpenSSL 的 WRONG_VERSION_NUMBER）。交握完等 FortiGate 的 OFTP 登入：格式沒有公開，這裡什麼都不回
    case 'oftpd': return /^fsa/.test(d.model) ? tls('oftpd', withCert({ lib: 'openssl' }, fsaCert(d)), silent) : plain('oftpd', oftpdSrv);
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
    const chain = certChain(portainerCert()), t = { seed: o.seed, lib: 'go', prog: 'portainer', now: o.now, chain, sni: o.sni || null, certLen: chain[0].length };
    return { key: 'ctr-portainer', tls: { ...t, tickets: 1 }, app: () => goHttpSrv((q) => containerReply({ image: ctr.image, host: q.host || o.ip, port, path: q.uri, https: true, method: q.method, now: now() })), raw: () => tlsRaw(t, null) };
  }
  if (b === 'mysql') {
    // 容器第一次啟動時（docker-entrypoint.sh 的 mysqld --initialize-insecure）自己產生憑證
    const ver = /^\d+\.\d+\.\d+$/.test(tag) ? tag : /^8\.0/.test(tag) ? '8.0.40' : /^8/.test(tag) ? '8.4.3' : '9.1.0';
    const t = mysqlTls(ver, mysqlCerts(ver, 'ctr:' + ctr.id, SIM_EPOCH + (ctr.created || 0) * 1000), o.sni || null);
    return plain('ctr-mysql', () => mysqlSrv(ver, o.seed, { tls: () => ({ seed: o.seed, now: o.now, ...t }) }));
  }
  if (b === 'postgres') return plain('ctr-postgres', () => pgSrv(17, 'backend_startup.c', 425));
  if (b === 'redis') return plain('ctr-redis', redisSrv);
  return plain('ctr', silent);
}
