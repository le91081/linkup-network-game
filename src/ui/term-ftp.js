// 主機終端機的 ftp 用戶端：Ubuntu 24.04 的 ftp 就是 tnftp 20230507，這裡連的是 vsftpd 3.0.5。
// 引擎在 engine/hostftp.js（控制連線、資料連線都是真的封包）；這裡只管指令怎麼打、畫面上印什麼。
//
// tnftp 的幾個習慣（照它的原始碼）：
//   預設是「passive auto」：先用被動模式（EPSV），資料連線連不上就改用主動模式（EPRT）再試一次，之後也都用主動模式；
//   EPSV / EPRT 被伺服器拒絕過一次，這條連線之後就只用舊的 PASV / PORT；
//   EPSV 的回應只有成功才印；TYPE、SIZE、MDTM、FEAT 這些自己問的不印（擷取裡看得到）。
import { fmtIp, parseIp } from '../engine/ip.js';
import { fmtIp6, parseIp6 } from '../engine/ip6.js';
import { connErrno, CONN_ERR, resolveAll } from '../engine/sim.js';
import { gaiText, nextNote } from './term-addrs.js';
import { connHangs } from '../engine/connjob.js';
import { homeFiles, homePut, isBuiltin } from '../engine/hostxfer.js';
import {
  FTP_ACTIVE_RETX, FTP_IDLE, FTP_MAX_FAILS, FTP_WAIT, ftpActiveConnect, ftpActiveFail, ftpCommand, ftpDataAbort, ftpDrop, ftpFinish, ftpMeter, ftpOpen, ftpPass,
  ftpPasv, ftpPasvConnect, ftpPasvDrop, ftpPort, ftpPortDrop, ftpPost, ftpPrep, ftpQuit, ftpSimple, ftpSummary, ftpTransfer, ftpUser, ftpAddr, ftpServerOf,
} from '../engine/hostftp.js';

export const FTP_HELP = '  ftp <IP>                    FTP（帳號、密碼、內容都是明文）：ls、get、put、passive、status、bye；列目錄、傳檔案都另外開一條資料連線';

/** tnftp 的指令表（cmdtab.c）：指令可以只打前幾個字，只要不會和別的指令搞混 */
const CMDS = ['!', '$', 'account', 'append', 'ascii', 'bell', 'binary', 'bye', 'case', 'cd', 'cdup', 'chmod', 'close', 'cr', 'debug', 'delete', 'dir', 'disconnect', 'edit', 'epsv', 'epsv4', 'epsv6',
  'exit', 'features', 'fget', 'form', 'ftp', 'gate', 'get', 'glob', 'hash', 'help', 'idle', 'image', 'lcd', 'less', 'lpage', 'lpwd', 'ls', 'macdef', 'mdelete', 'mdir', 'mget', 'mkdir', 'mls', 'mlsd',
  'mlst', 'mode', 'modtime', 'more', 'mput', 'mreget', 'msend', 'newer', 'nlist', 'nmap', 'ntrans', 'open', 'page', 'passive', 'pdir', 'pls', 'pmlsd', 'preserve', 'progress', 'prompt', 'proxy', 'put',
  'pwd', 'quit', 'quote', 'rate', 'rcvbuf', 'recv', 'reget', 'remopts', 'rename', 'reset', 'restart', 'rhelp', 'rmdir', 'rstatus', 'runique', 'send', 'sendport', 'set', 'site', 'size', 'sndbuf',
  'status', 'struct', 'sunique', 'system', 'tenex', 'throttle', 'trace', 'type', 'umask', 'unset', 'usage', 'user', 'verbose', 'xferbuf', '?'];
/** tnftp 的 anonpass 預設值（main.c：anonuser 後面接 @；環境變數 FTPANONPASS 可以改） */
const ANONPASS = 'anonymous@';
/** 這個模擬做了的 */
const DONE = 'ls、dir、nlist、get、put、mget、mput、prompt、cd、cdup、pwd、mkdir、rmdir、lcd、lpwd、delete、rename、size、passive、epsv4、epsv6、preserve、binary、ascii、system、status、user、open、close、bye';
/** 打的那個字是哪一個指令：完全一樣的優先，不然看是不是只有一個指令以它開頭。null：沒有這個指令；''：不只一個 */
function lookup(word) {
  if (CMDS.includes(word)) return word;
  const hit = CMDS.filter((c) => c.startsWith(word));
  return hit.length === 1 ? hit[0] : hit.length ? '' : null;
}
const NOAUTH = '還沒登入（或剛才登入失敗）：伺服器只收 USER 和 PASS，其他指令一律回 530。用 user <帳號> 再登入一次';
const onOff = (v) => (v ? 'on' : 'off');

const dec = (s) => String(s).replace(/%([0-9a-f]{2})/gi, (_, hh) => String.fromCharCode(parseInt(hh, 16)));
/** 拆一個參數（parse_url）。回傳 { ok, host, user, pass, port, dirs: [每一次 CWD 的參數], file, type: 'I' | 'A' } 或 { ok: false, lines } */
export function parseFetch(arg) {
  const m = /^ftp:\/\/([^/]*)(?:\/(.*))?$/i.exec(arg), url = !!m, bad1 = (t) => ({ ok: false, lines: [t, `ftp: Invalid URL \`${arg}'`] });
  let host, path, user = null, pass = null, port = null, type = 'I';
  if (url) {
    host = m[1]; path = m[2] ?? '';
    const at = host.lastIndexOf('@');
    if (at >= 0) { const ui = host.slice(0, at), c = ui.indexOf(':'); user = dec(c >= 0 ? ui.slice(0, c) : ui); pass = c >= 0 ? dec(ui.slice(c + 1)) : null; host = host.slice(at + 1); }
    if (host.startsWith('[')) {
      const j = host.indexOf(']'), lit = j > 0 ? host.slice(1, j) : '';
      if (j < 0 || parseIp6(lit) == null) return bad1(`ftp: Invalid IPv6 address \`${lit || host}' in URL \`${arg}'`);
      if (host.slice(j + 1).startsWith(':')) port = host.slice(j + 2);
      host = lit;
    } else if (host.includes(':')) { port = host.slice(host.indexOf(':') + 1); host = host.slice(0, host.indexOf(':')); }
    const sx = /;type=([aid])$/i.exec(path);
    // ;type=d（列目錄）：tnftp 不支援
    if (sx && sx[1].toLowerCase() === 'd') return { ok: false, lines: ['ftp: Directory listing via a URL is not supported'] };
    if (sx) { type = sx[1].toLowerCase() === 'a' ? 'A' : 'I'; path = path.slice(0, sx.index); }
  } else {
    // 主機:路徑（CLASSIC_URL_T）：帳號@ 也可以寫在前面，沒有密碼
    const at = arg.indexOf('@'), k = arg.indexOf(':', at + 1);
    if (at >= 0 && at < k) user = arg.slice(0, at);
    host = arg.slice(at >= 0 && at < k ? at + 1 : 0, k); path = arg.slice(k + 1);
  }
  if (port != null && (!/^\d+$/.test(port) || +port < 1 || +port > 65535)) return bad1(`ftp: Unknown port \`${port}' in URL \`${arg}'`);
  if (!host) return bad1(`ftp: Invalid URL \`${arg}'`);
  const cut = path.lastIndexOf('/');
  let dir = null, file = path;
  if (cut === 0 && !url) { dir = '/'; file = path.slice(1); } else if (cut >= 0) { dir = path.slice(0, cut); file = path.slice(cut + 1); }
  const dirs = dir == null ? [] : url ? dir.split('/').map(dec) : [dir];
  return { ok: true, host, user, pass, port: port == null ? null : +port, dirs, file: url ? dec(file) : file, type };
}

/**
 * env：ui/term-xfer.js 的那一份（app, dev, st, print, commit, resolve, waitConn, cols, unrHint, USER）；
 * h = { begin, end, sess, hint, spend, hp, cwd, dirThere, absOf }：term-xfer.js 管「正在等使用者輸入的那一段對話」的那幾個函式，
 *     與家目錄的路徑（hp(路徑, 從哪個目錄算)、shell 現在所在的目錄、那個目錄在不在、絕對路徑的寫法）
 * 回傳 { start, input, prompt, blankOk, ctrlC }
 */
export function ftpTool(env, h) {
  const { app, print, st, USER } = env, { hint } = h;
  const dev = () => env.dev();
  const bad = (t) => print(t, 'bad');
  /** 伺服器的回應（多行的照行印）：4xx / 5xx 是錯誤 */
  const reply = (lines) => (lines || []).forEach((l) => String(l).split('\n').forEach((y) => print(y, /^[45]\d\d[ -]/.test(y) ? 'bad' : 'pre')));
  const title = (x, what) => `${dev().name}> ${x.line}${what ? `（${what}）` : ''}`;
  const trace = (x, what, r) => { if (r && r.log) app.showTrace(title(x, what), r.log, r.hops, r); };

  /** 控制連線沒了（r.gone 是原因）：tnftp 印 421，回到 ftp>（沒有連線） */
  function lost(x, r) {
    if (r.gone === 'idle') {
      bad('421 Timeout.');
      hint(`vsftpd 的控制連線閒置 ${FTP_IDLE} 秒（idle_session_timeout）就會被伺服器切斷。open ${x.host} 再連一次`);
    } else if (r.gone === 'closed') {
      bad('421 Service not available, remote server has closed connection.');
      hint(`登入失敗 ${FTP_MAX_FAILS} 次（vsftpd 的 max_login_fails），伺服器把連線關了。open ${x.host} 再連一次`);
    } else if (r.gone === 'lost') {
      print('（沒有回應，卡住不動。按 Ctrl+C 中斷）', 'warn');
      print('^C', 'dim');
      bad('421 Service not available, remote server has closed connection.');
      hint('這條控制連線已經不通：' + r.reason);
    }
    x.conn = null;
    x.stage = 'cmd';
    env.commit();
  }

  // ───────────────────────── 連線與登入 ─────────────────────────

  /** 連到伺服器的 TCP 21，等它的歡迎訊息。回傳 true（連上了）、false（等的時候被 Ctrl+C 打斷）或 undefined（連不上） */
  async function connect(x, host) {
    const d = dev(), lit6 = parseIp6(host);
    // IPv6 的位址直接寫（ftp 2001:db8::10）；-4 / -6 限定只用那一種位址（getaddrinfo 的 AI_FAMILY）
    if ((x.fam === 4 && lit6 != null) || (x.fam === 6 && parseIp(host) != null)) { bad(`ftp: Can't lookup \`${host}:ftp': Address family for hostname not supported`); hint(`加了 -${x.fam} 只用 IPv${x.fam}：拿掉 -${x.fam}，或改用 -${10 - x.fam}`); return undefined; }
    if (/[[\]]/.test(host)) { bad(`ftp: Can't lookup \`${host}:ftp': Name or service not known`); hint('ftp 的 IPv6 位址直接寫，不用中括號：ftp ' + host.replace(/[[\]]/g, '')); return undefined; }
    // getaddrinfo（AF_UNSPEC）：名稱的 IPv6（AAAA）與 IPv4（A）位址都拿回來，照 RFC 6724 排好；hookup 一個一個試
    const r0 = resolveAll(st(), d.id, host, x.fam);
    if (!r0.ok) {
      bad(`ftp: Can't lookup \`${host}:ftp': ${gaiText(r0)}`);
      hint(r0.nodata && x.fam ? `${r0.reason}。加了 -${x.fam} 只用 IPv${x.fam}：拿掉 -${x.fam} 就會改用 IPv4` : r0.reason);
      return undefined;
    }
    const many = r0.addrs.length > 1;
    for (let i = 0; i < r0.addrs.length; i++) {
      const a = r0.addrs[i], v6 = a.v6, ip = v6 ? fmtIp6(a.ip) : fmtIp(a.ip), last = i === r0.addrs.length - 1;
      // 位址不只一個的時候，tnftp 每試一個先印 Trying（IPv6 加中括號）
      if (many) print(`Trying ${v6 ? `[${ip}]` : ip}:21 ...`);
      let o = ftpOpen(st(), d.id, a.ip);
      app.showTrace(title(x), [...(i ? [] : r0.log), ...o.res.log], [...(i ? [] : r0.hops), ...o.res.hops], o.res);
      // SYN 沒有回答：停在這裡等重送
      const w = await env.waitConn(o.res, { v6, dst: v6 ? a.ip : undefined, run: (s, extra) => (o = ftpOpen(s, d.id, a.ip, extra)).res, title: title(x) });
      if (w.aborted) return false;
      if (o.ok) {
        Object.assign(x, { conn: o.conn, host, ip, epsvBad: false, epsv6Bad: false, type: 'ascii' });
        print(`Connected to ${host}.`);
        reply(o.lines);
        env.commit();
        return true;
      }
      if (o.mute) {
        // TCP 連上了，伺服器的 220 卻回不來：tnftp 會一直等
        print(`Connected to ${host}.`);
        print('（伺服器的歡迎訊息一直沒有來，卡住不動。按 Ctrl+C 中斷）', 'warn');
        print('^C', 'dim');
        hint(o.reason);
        return undefined;
      }
      const e = connErrno(o.res, d.id, v6);
      bad(`ftp: Can't connect to \`${ip}:21': ${CONN_ERR[e] || CONN_ERR.timeout}`);
      if (!last) { hint(nextNote('ftp', host, { v6, shown: ip, w, reason: o.reason, r0 })); continue; }
      bad(`ftp: Can't connect to \`${host}:ftp'`);
      env.unrHint(o.res, v6);
      hint(w.note || o.reason);
      return undefined;
    }
    return undefined;
  }
  const askName = (x) => { x.stage = 'name'; x.ask = `Name (${x.host}:${USER}):`; };
  /** 連上之後登入：ftp -a 是 anonymous（密碼是 tnftp 的 anonpass，預設「anonymous@」；有寫帳號也一樣），有寫帳號就直接送，不然問 */
  const login = (x, user) => (x.anon ? sendUser(x, 'anonymous', 'login', ANONPASS) : user ? sendUser(x, user, 'login') : askName(x));
  /** USER：伺服器要密碼（331）就接著問。how：'login'（一開始 / open）或 'user'（user 指令）—— 失敗時 tnftp 說的話不一樣 */
  function sendUser(x, name, how, pass) {
    x.how = how;
    const r = ftpUser(st(), x.conn, name);
    if (r.gone) { lost(x, r); return; }
    reply(r.lines);
    env.commit();
    if (!r.ok) { loginFailed(x); if (r.reason) hint(r.anonOnly ? `${r.reason}。ftp -a 會自動用 anonymous 登入` : r.reason); return; }
    if (pass != null) sendPass(x, pass); else x.stage = 'pass';
  }
  const loginFailed = (x) => { x.stage = 'cmd'; if (x.how === 'user') print('Login failed.'); else bad('ftp: Login failed'); };
  function sendPass(x, pass) {
    const r = ftpPass(st(), x.conn, pass);
    x.stage = 'cmd';
    if (r.gone) { lost(x, r); return; }
    if (r.delay) h.spend(r.delay); // vsftpd 的 delay_failed_login：失敗的回應慢 1 秒才來
    reply(r.lines);
    env.commit();
    if (!r.ok) { loginFailed(x); hint(r.reason); return; }
    // 登入之後 tnftp 自己問伺服器是什麼系統（SYST）、會哪些擴充指令（FEAT）
    const p = ftpPost(st(), x.conn);
    if (p.gone) { lost(x, p); return; }
    p.lines.forEach((l) => print(l));
    x.type = 'binary';
    if (r.note && !app.ftpAnonTold) { app.ftpAnonTold = true; hint(r.note); }
    env.commit();
  }

  /** ftp [-p] [-A] [-n] [-a] [[帳號@]主機 [埠]]：沒有寫主機就直接進 ftp>。被 Ctrl+C 打斷回傳 false */
  async function start(args, line) {
    const x = { tool: 'ftp', stage: 'busy', conn: null, host: '', ip: '', passive: true, fallback: true, epsv: true, epsvBad: false, epsv6: true, epsv6Bad: false, fam: 0, type: 'ascii', line, how: 'login', lcwd: h.cwd(), prompting: true };
    const pos = [];
    let auto = true, out = null;
    // 選項可以合在一起寫（-ap）。-a：anonymous 登入；-d -e -f -g -i -t -V -v 這個模擬不管
    const flag = (ch) => {
      if (ch === 'p') { x.passive = true; x.fallback = false; }
      else if (ch === 'A') { x.passive = false; x.fallback = false; }
      else if (ch === 'n') auto = false;
      else if (ch === 'a') x.anon = true;
      else if (ch === '4' || ch === '6') x.fam = +ch;
      else if (!'defgitVv'.includes(ch)) return false;
      return true;
    };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      // -o：直接抓檔的時候，第一個網址存成這個名字（之後的照自己的檔名）
      // getopt 的寫法：-o 後面的字（-ospeed.bin）或下一個參數；也可以跟別的選項合在一起（-ao speed.bin）
      const oi = a.indexOf('o');
      if (/^-[^-]/.test(a) && oi > 0 && [...a.slice(1, oi)].every(flag) && (a.length > oi + 1 || args[i + 1] != null)) { out = a.length > oi + 1 ? a.slice(oi + 1) : args[++i]; continue; }
      if (/^-[^-]/.test(a) && [...a.slice(1)].every(flag)) continue;
      if (a.startsWith('-')) {
        print('usage: ftp [-46AadefginpRtVv] [-N netrc] [-o outfile] [-P port] [-q quittime]', 'warn');
        print('           [-r retry] [-s srcaddr] [-T dir,max[,inc]] [-x xferbufsize]', 'warn');
        print('           [[user@]host [port]] [host:path[/]] [file:///file]', 'warn');
        print('           [ftp://[user[:pass]@]host[:port]/path[/]]', 'warn');
        hint('例如 ftp 10.0.99.30（-p：只用被動模式；-A：只用主動模式；-n：先不登入；-a：用 anonymous 登入公開的伺服器，例如 ftp -a ftp.example.org；直接抓一個檔案：ftp ftp://ftp.example.org/pub/test/1MB.bin）');
        return undefined;
      }
      pos.push(a);
    }
    let host = pos[0] || '', user = '';
    const bareHost = host.slice(host.lastIndexOf('@') + 1);
    // 第一個參數裡有 : 而且不是 IPv6 的位址：直接抓檔（auto-fetch：ftp ftp://主機/路徑、ftp 主機:路徑）
    if (host.includes(':') && parseIp6(bareHost) == null && !/^\[.*\]$/.test(bareHost)) {
      if (/^(https?|file):\/\//i.test(host)) { print('（這個模擬的 ftp 只做了 ftp:// 的直接抓檔：http:// 用 curl）', 'warn'); return undefined; }
      return autoFetch(x, pos, out);
    }
    if (pos[1] && +pos[1] !== 21) { print(`（這個模擬的 FTP 伺服器只在 21 埠：不用另外寫埠號）`, 'warn'); return undefined; }
    if (host.includes('@')) { user = host.slice(0, host.lastIndexOf('@')); host = host.slice(host.lastIndexOf('@') + 1); }
    if (host) {
      const ok = await connect(x, host);
      if (ok === false) return false; // 一開始連線的時候按 Ctrl+C：tnftp 直接結束，回到 shell
      h.begin(x);
      x.stage = 'cmd';
      if (ok && auto) login(x, user);
    } else { h.begin(x); x.stage = 'cmd'; }
    return x;
  }

  // ───────────────────────── 直接抓檔（auto-fetch）：ftp ftp://主機/路徑、ftp 主機:路徑 ─────────────────────────
  //
  // 照 tnftp 的 fetch.c（fetch_ftp / auto_fetch）：
  //   每一個網址都重新連線（前一個先 QUIT）；網址裡沒有帳號就用 anonymous（密碼是 anonpass），有帳號沒有密碼就問 Password:；
  //   登入之後一定送 TYPE I（;type=a 是 ASCII），路徑照 / 一段一段 CWD（%2F 是 /；主機:路徑 的寫法整段一次 CWD，開頭的 / 保留），
  //   接著 get（local: … remote: …，存在 ftp 開始時所在的目錄；-o 只給第一個網址）；
  //   網址最後是 /（沒有檔名）：換到那個目錄就停在 ftp>；有一個失敗就不做後面的；全部做完送 QUIT、回到 shell
  const ctl = (x, verb, arg) => { const r = ftpSimple(st(), x.conn, verb, arg); if (r.gone) { lost(x, r); return null; } reply(r.lines); env.commit(); return r; };
  const quitConn = (x) => { const r = ftpQuit(st(), x.conn); if (!r.gone) reply(r.lines); x.conn = null; env.commit(); };
  async function autoFetch(x, args, out) {
    x.fetch = { args, i: 0, out, rval: 0, cur: null };
    x.how = 'login';
    h.begin(x);
    return fetchLoop(x);
  }
  /** 一個一個網址做；停下來等密碼的時候回傳 x（這段對話還在），做完回到 shell */
  async function fetchLoop(x) {
    const f = x.fetch;
    while (f.rval === 0 && f.i < f.args.length && f.args[f.i].includes(':')) {
      const r = await fetchOne(x, f.args[f.i], f.i === 0 || f.out === '-' ? f.out : null);
      if (r === 'wait') return x;
      if (h.sess() !== x) { x.fetch = null; return false; }
      if (r === false) { x.fetch = null; if (x.conn) { ftpDrop(st(), x.conn); env.commit(); } h.end(x); return false; } // 連線的時候按 Ctrl+C
      f.rval = r > 0 ? f.i + 1 : r;
      f.i++;
    }
    x.fetch = null;
    // 網址最後是 /：停在 ftp>（連線還在，在那個目錄）
    if (f.rval === -1 && x.conn) { x.stage = 'cmd'; x.opened = true; env.commit(); return x; }
    if (x.conn) quitConn(x);
    h.end(x);
    return undefined;
  }
  async function resumeFetch(x) {
    const f = x.fetch, it = f.cur;
    f.cur = null;
    x.stage = 'busy';
    const r = await afterLogin(x, it, f.i === 0 || f.out === '-' ? f.out : null);
    if (h.sess() !== x) { x.fetch = null; return; }
    f.rval = r > 0 ? f.i + 1 : r;
    f.i++;
    await fetchLoop(x);
  }
  async function fetchOne(x, arg, out) {
    const it = parseFetch(arg);
    if (!it.ok) { it.lines.forEach((l) => bad(l)); return 1; }
    if (it.port && it.port !== 21) { print('（這個模擬的 FTP 伺服器只在 21 埠：網址裡不用寫埠號）', 'warn'); return 1; }
    if (x.conn) quitConn(x); // fetch_ftp：if (connected) disconnect
    x.stage = 'busy';
    const ok = await connect(x, it.host);
    if (ok === false) return false;
    if (!ok) { bad(`ftp: Can't connect or login to host \`${it.host}:ftp'`); return 1; }
    if (it.user == null) sendUser(x, 'anonymous', 'login', ANONPASS);
    else if (it.pass != null) sendUser(x, it.user, 'login', it.pass);
    else { sendUser(x, it.user, 'login'); if (x.stage === 'pass') { x.fetch.cur = it; return 'wait'; } }
    return afterLogin(x, it, out);
  }
  /** 登入之後：TYPE、一段一段 CWD、get。回傳 0（抓到了）、1（失敗）、-1（網址沒有檔名：停在 ftp>） */
  async function afterLogin(x, it, out) {
    if (!x.conn || !x.conn.authed) { bad(`ftp: Can't connect or login to host \`${it.host}:ftp'`); return 1; }
    x.stage = 'busy';
    const t = ctl(x, 'TYPE', it.type);
    if (!t) return 1;
    if (t.ok) x.type = it.type === 'A' ? 'ascii' : 'binary';
    for (const d of it.dirs) { const r = ctl(x, 'CWD', d); if (!r) return 1; if (!r.ok) { hint(r.reason); return 1; } }
    if (!it.file) return -1;
    x.xferOk = false;
    await getOne(x, it.file, out || it.file.slice(it.file.lastIndexOf('/') + 1), true);
    return x.xferOk && x.conn ? 0 : 1;
  }

  // ───────────────────────── 資料連線：ls / get / put ─────────────────────────

  /**
   * 列目錄或傳一個檔案。op = { cmd: 'LIST' | 'NLST' | 'RETR' | 'STOR', path, file（STOR）, type }；
   * save（RETR）：傳完之後放進家目錄的哪裡
   */
  /** 下載到 stdout（get <檔案> -、ftp -o - ftp://…）：文字檔照印；二進位檔不印 */
  function outLines(f) {
    if (f && f.lines) f.lines.forEach((l) => print(l, 'pre'));
    else if (f) print(`（這是二進位檔，${f.size} 位元組：內容不是文字，這裡不印出來）`, 'hint');
  }
  async function dataOp(x, op, save, quiet) {
    // quiet（mget 的 NLST）：伺服器的回應只印錯誤的 5xx，清單收進 quiet 不印
    const rp = quiet ? (lines) => (lines || []).forEach((l) => String(l).split('\n').forEach((y) => { if (/^5\d\d[ -]/.test(y)) print(y, 'bad'); })) : reply;
    const c = x.conn, list = op.cmd === 'LIST' || op.cmd === 'NLST', up = op.cmd === 'STOR', v6 = !!c.v6;
    // 這條連線用不用 EPSV / EPRT：IPv4 看 epsv4、IPv6 看 epsv6（被伺服器拒絕過一次，這條連線之後就不用）
    const useE = () => (v6 ? x.epsv6 && !x.epsv6Bad : x.epsv && !x.epsvBad), setBad = () => { if (v6) x.epsv6Bad = true; else x.epsvBad = true; };
    // 開始之前 tnftp 自己先送的：TYPE（列目錄用 ASCII，檔案照現在設的）、SIZE（下載：進度列要知道總共多大）
    const pr = ftpPrep(st(), c, op);
    if (pr.gone) { lost(x, pr); return; }
    let data = null, cm = null, port = 0, flipped = false;
    // ── 被動模式：請伺服器開一個埠，自己連過去 ──
    if (x.passive) {
      let pv = null;
      if (useE()) {
        pv = ftpPasv(st(), c, true);
        if (pv.gone) { lost(x, pv); return; }
        if (pv.ok) rp(pv.lines); else { setBad(); pv = null; } // EPSV 被拒絕不印，改用 PASV（IPv6 是 LPSV）
      }
      if (!pv) {
        pv = ftpPasv(st(), c, false);
        if (pv.gone) { lost(x, pv); return; }
        rp(pv.lines);
      }
      if (!pv.ok) {
        if (!x.fallback) { print('Passive mode refused.'); if (pv.noauth) hint(NOAUTH); return; }
        x.passive = false; flipped = true; // 伺服器不肯開埠：改用主動模式（passive auto），這條連線之後也都用主動模式
      } else {
        if (pv.priv) hint(`伺服器在 227 裡寫的是它自己的位址 ${fmtIp(pv.ip)}，不是你連的 ${x.ip}：伺服器在 NAT 後面，路上做位址轉換的設備又沒有把回應裡的位址改掉（沒有 FTP 的 ALG）。tnftp 照它說的位址去連`);
        let dc = ftpPasvConnect(st(), c, pv);
        trace(x, '被動模式的資料連線', dc.res);
        const w = await env.waitConn(dc.res, { v6, dst: v6 ? pv.ip : undefined, run: (s, extra) => (dc = ftpPasvConnect(s, c, pv, extra)).res, title: title(x, '被動模式的資料連線') });
        if (w.aborted) { ftpPasvDrop(st(), c, pv); env.commit(); return; }
        if (dc.ok) {
          data = dc.data; port = pv.port;
          cm = ftpCommand(st(), c, op, { data });
          if (cm.gone) { lost(x, cm); return; }
          if (!cm.ok) { rp(cm.lines); hint(cm.reason); env.commit(); return; }
        } else {
          ftpPasvDrop(st(), c, pv);
          bad(`ftp: Can't connect to \`${ftpAddr(pv.ip)}:${pv.port}': ${CONN_ERR[connErrno(dc.res, dev().id, v6)] || CONN_ERR.timeout}`);
          env.unrHint(dc.res, v6);
          hint(`控制連線（TCP 21）是通的，另外開的資料連線卻連不上伺服器臨時開的 ${pv.port} 埠：${w.note || dc.reason}`);
          env.commit();
          if (!x.fallback) return;
          x.passive = false;
          if (!app.ftpFellBack) { app.ftpFellBack = true; hint('tnftp 的預設是 passive auto：被動模式連不上就改用主動模式（叫伺服器連回來）再試一次，這條連線之後也都用主動模式。打 passive auto 改回來；passive on 是只用被動模式'); }
        }
      }
    }
    // ── 主動模式：自己開一個埠，叫伺服器連回來 ──
    if (!data) {
      const pt = ftpPort(st(), c, useE());
      if (pt.gone) { lost(x, pt); return; }
      rp(pt.lines);
      if (!pt.ok) {
        // EPRT 被拒絕 → 改送 PORT → 還是被拒絕：tnftp 接著想用控制連線的那個埠等伺服器連回來，那個埠正在用
        if (v6 ? x.epsv6 : x.epsv) setBad();
        bad('ftp: Can\'t bind for data connection: Address already in use');
        hint(pt.noauth ? `${NOAUTH}${flipped ? '。tnftp 先試被動模式、被拒絕就改用主動模式，這條連線之後也都用主動模式（登入之後打 passive auto 改回來）' : ''}` : pt.reason || '伺服器不收 EPRT / PORT：資料連線開不起來');
        env.commit();
        return;
      }
      if (pt.alg && !app.ftpAlgTold) { app.ftpAlgTold = true; hint(`這台電腦在 NAT 後面：指令裡寫的是自己的 ${fmtIp(c.src)}，路上的 ${pt.alg.join('、')} 看得懂 FTP（ALG），替你改成了對外的 ${fmtIp(pt.target)}，伺服器才肯連回來（在 ${pt.alg[0]} 的兩邊各擷取一次，EPRT 那一行不一樣）`); }
      cm = ftpCommand(st(), c, op, {});
      if (cm.gone) { ftpPortDrop(st(), c, pt); lost(x, cm); return; }
      if (!cm.ok) { ftpPortDrop(st(), c, pt); rp(cm.lines); hint(cm.reason); env.commit(); return; }
      let ac = ftpActiveConnect(st(), c, pt);
      trace(x, '主動模式的資料連線', ac.res);
      const srv = ftpServerOf(st(), c);
      const w = await env.waitConn(ac.res, {
        hangs: (r) => connHangs(r, c.to, v6), at: FTP_ACTIVE_RETX, giveUp: FTP_WAIT, title: title(x, '主動模式的資料連線'),
        run: (s, extra) => (ac = ftpActiveConnect(s, c, pt, extra)).res,
        tip: { flag: 'ftpActTold', text: `主動模式是伺服器從 20 埠連回這台電腦的 ${pt.port} 埠：它的 SYN（或這台電腦回的 SYN-ACK）在路上不見了。${srv ? srv.name : '伺服器'} 的核心會在第 1、3、7、15、31 秒重送 SYN，vsftpd 等到第 ${FTP_WAIT} 秒放棄，回 425。不想等就按 Ctrl+C；等的時候可以去改別台設備` },
        giveNote: (q) => `等了 ${FTP_WAIT} 秒，伺服器重送了 ${q.retx} 次 SYN 都連不回來：vsftpd 放棄了（connect_timeout）`,
      });
      if (w.aborted) {
        // 等伺服器連回來的時候按 Ctrl+C：tnftp 告訴伺服器不傳了
        print(`${up ? 'send' : 'receive'} aborted. Waiting for remote to finish abort.`);
        const f = ftpActiveFail(st(), c, pt);
        if (f.gone) lost(x, f); else rp(f.lines);
        env.commit();
        return;
      }
      if (!ac.ok) {
        const f = ftpActiveFail(st(), c, pt);
        if (f.gone) { lost(x, f); return; }
        rp(f.lines);
        hint(`伺服器連不回這台電腦的 ${pt.port} 埠：${w.note || ac.reason}`);
        env.commit();
        return;
      }
      data = ac.data; port = pt.port;
    }
    // ── 資料連線好了：伺服器回 150，開始傳 ──
    const xf = ftpTransfer(st(), c, data, op, cm);
    if (xf.gone) { lost(x, xf); return; }
    rp(xf.lines);
    trace(x, list ? '目錄清單' : '傳檔案', xf.res);
    if (!xf.ok && !xf.stall) { hint(xf.reason); env.commit(); return; } // 425 Security: Bad IP connecting.
    if (xf.stall) {
      // 資料過不去：進度列停在 0%
      if (!list) print(ftpMeter(0, 0, env.cols(), true), 'pre');
      print('（卡住不動。按 Ctrl+C 中斷）', 'warn');
      print('^C', 'dim');
      print(`${up ? 'send' : 'receive'} aborted. Waiting for remote to finish abort.`);
      const ab = ftpDataAbort(st(), c, data, op);
      if (ab.gone) lost(x, ab); else rp(ab.lines);
      hint('登入、指令、連資料連線都沒問題（那些封包都很小），卡住的是裝滿的資料封包：' + xf.reason);
      env.commit();
      return;
    }
    if (!app.ftpDataTold) {
      app.ftpDataTold = true;
      hint(`FTP 每列一次目錄、每傳一個檔案都另外開一條 TCP 連線（資料連線）：這一次是${data.active ? `主動模式，伺服器從 20 埠連回這台電腦的 ${port} 埠` : `被動模式，這台電腦連到伺服器臨時開的 ${port} 埠`}，傳完就關。封包擷取裡看得到（FTP-DATA）；路上只放行 TCP 21 的話，這一條會過不去`);
    }
    if (list && quiet) quiet.push(...xf.rows); else if (list) xf.rows.forEach((l) => print(l, 'pre')); else if (save === '-') outLines(xf.file); else print(ftpMeter(xf.bytes, xf.rate, env.cols()), 'pre');
    h.spend(xf.secs); // 傳檔案花掉的時間：模擬時鐘跟著走
    const fin = ftpFinish(st(), c, data, op, xf);
    // 檔案的時間：preserve（tnftp 的預設）照伺服器上的修改時間（傳完之後問的 MDTM），關掉的話是傳完的那一刻
    if (save && save !== '-' && xf.file) homePut(st(), dev(), save, xf.file, x.preserve !== false ? (xf.file.t ?? -1) : undefined);
    if (fin.gone) {
      // 資料傳完了，控制連線上的 226 卻回不來
      print('（資料傳完了，伺服器的「226 Transfer complete.」卻一直沒有來。按 Ctrl+C 中斷）', 'warn');
      print('^C', 'dim');
      bad('421 Service not available, remote server has closed connection.');
      hint(`檔案其實已經傳完。傳檔案的這段時間控制連線上沒有任何封包 —— 路上有設備（防火牆、NAT）把這條閒置的連線忘了：${fin.reason}`);
      x.conn = null;
      env.commit();
      return;
    }
    rp(fin.lines);
    if (xf.note) hint(xf.note);
    if (!list) x.xferOk = true;
    if (!list) print(ftpSummary(xf.bytes, xf.secs, up));
    env.commit();
  }

  // ───────────────────────── ftp> 的指令 ─────────────────────────

  function status(x) {
    print(x.conn ? `Connected to ${x.host}.` : 'Not connected.');
    ['No proxy connection.', 'Gate ftp: off, server (none), port ftpgate.', `Passive mode: ${onOff(x.passive)}; fallback to active mode: ${onOff(x.fallback)}.`,
      `Mode: stream; Type: ${x.type}; Form: non-print; Structure: file.`, `Verbose: on; Bell: off; Prompting: ${onOff(x.prompting)}; Globbing: on.`, 'Store unique: off; Receive unique: off.',
      `Preserve modification times: ${onOff(x.preserve !== false)}.`, 'Case: off; CR stripping: on.', 'Ntrans: off.', 'Nmap: off.', 'Hash mark printing: off; Mark count: 1024; Progress bar: on.',
      'Get transfer rate throttle: off; maximum: 0; increment 1024.', 'Put transfer rate throttle: off; maximum: 0; increment 1024.', 'Socket buffer sizes: send 16384, receive 131072.',
      'Use of PORT cmds: on.', `Use of EPSV/EPRT cmds for IPv4: ${onOff(x.epsv)}${x.epsv && x.epsvBad ? ' (disabled for this connection)' : ''}.`, `Use of EPSV/EPRT cmds for IPv6: ${onOff(x.epsv6)}${x.epsv6 && x.epsv6Bad ? ' (disabled for this connection)' : ''}.`,
      'Command line editing: on.', 'Version: tnftp 20230507'].forEach((l) => print(l));
  }
  function help(a) {
    if (a[0]) { const c = lookup(a[0].toLowerCase()); print(c === null ? `?Invalid help command \`${a[0]}'` : c === '' ? `?Ambiguous help command \`${a[0]}'` : `${c.padEnd(16)}${DONE.split('、').includes(c) || ['help', '?', 'quit', 'exit', 'disconnect', 'recv', 'send', 'image', 'features', 'quote', 'type', 'epsv'].includes(c) ? '（這個模擬有做）' : '（這個模擬沒有做）'}`); return; }
    print('Commands may be abbreviated.  Commands are:');
    print('');
    const colsN = Math.max(1, Math.floor(Math.min(env.cols() || 80, 96) / 16)), rows = Math.ceil(CMDS.length / colsN);
    for (let r = 0; r < rows; r++) print(Array.from({ length: colsN }, (_, k) => CMDS[k * rows + r] || '').map((c) => c.padEnd(16)).join('').trimEnd(), 'pre');
    hint(`這個模擬做了的：${DONE}`);
  }

  async function command(x, line) {
    const parts = line.trim().split(/\s+/).filter(Boolean), a = parts.slice(1), s = () => st();
    if (!parts.length) return;
    const c = parts[0].startsWith('!') ? '!' : lookup(parts[0].toLowerCase());
    if (c === null) { print('?Invalid command.'); return; }
    if (c === '') { print('?Ambiguous command.'); return; }
    const need = () => { if (!x.conn) print('Not connected.'); return !!x.conn; };
    /** 只用控制連線的指令：印出伺服器的回應，回傳結果（連線沒了回傳 null） */
    const simple = (verb, arg) => { const r = ftpSimple(s(), x.conn, verb, arg); if (r.gone) { lost(x, r); return null; } reply(r.lines); env.commit(); return r; };
    if (c === 'bye' || c === 'quit' || c === 'exit') {
      if (x.conn) { const r = ftpQuit(s(), x.conn); if (!r.gone) reply(r.lines); env.commit(); }
      h.end(x);
      return;
    }
    if (c === 'close' || c === 'disconnect') {
      if (!need()) return;
      const r = ftpQuit(s(), x.conn);
      if (r.gone) { lost(x, r); return; }
      reply(r.lines);
      x.conn = null;
      env.commit();
      return;
    }
    if (c === 'open' || c === 'ftp') {
      if (x.conn) { print(`Already connected to ${x.host}, use close first.`); return; }
      if (!a[0]) { print(`usage: ${c} host-name [port]`); return; }
      if (a[1] && +a[1] !== 21) { print('（這個模擬的 FTP 伺服器只在 21 埠：不用另外寫埠號）', 'warn'); return; }
      x.stage = 'busy';
      const ok = await connect(x, a[0]);
      x.stage = 'cmd';
      x.opened = true; // 之後問帳號 / 密碼的時候按 Ctrl+C：回到 ftp>，不是整個結束
      if (ok) login(x, '');
      return;
    }
    if (c === 'user') {
      if (!need()) return;
      if (!a[0]) { print('usage: user username [password [account]]'); return; }
      sendUser(x, a[0], 'user', a[1]);
      return;
    }
    if (c === 'help' || c === '?') { help(a); return; }
    if (c === 'status') { status(x); return; }
    if (c === 'passive') {
      if (!a[0]) { x.passive = !x.passive; x.fallback = x.passive; }
      else if (a[0] === 'on') { x.passive = true; x.fallback = false; }
      else if (a[0] === 'off') { x.passive = false; x.fallback = false; }
      else if (a[0] === 'auto') { x.passive = true; x.fallback = true; }
      else { print('usage: passive [ on | off | auto ]'); return; }
      print(`Passive mode: ${onOff(x.passive)}; fallback to active mode: ${onOff(x.fallback)}.`);
      return;
    }
    if (c === 'epsv' || c === 'epsv4' || c === 'epsv6') {
      // epsv 是兩個都切（tnftp 的 setepsv 先做 epsv4 再做 epsv6）
      if (a[0] && a[0] !== 'on' && a[0] !== 'off') { print(`usage: ${c} [ on | off ]`); return; }
      for (const f of c === 'epsv' ? ['4', '6'] : [c.slice(-1)]) {
        const k = f === '4' ? 'epsv' : 'epsv6';
        x[k] = a[0] ? a[0] === 'on' : !x[k];
        x[k + 'Bad'] = false;
        print(`EPSV/EPRT on IPv${f} ${onOff(x[k])}.`);
      }
      return;
    }
    if (c === 'lpwd') { print(`Local directory: ${h.absOf(x.lcwd)}`); return; }
    if (c === 'lcd') {
      // 沒寫就回到家目錄；~ 照樣展開。換的是 ftp 自己的本機目錄，離開 ftp 之後 shell 還在原來的地方
      const lp = h.hp(a[0] || '~', x.lcwd);
      if (!lp.ok || lp.name || !h.dirThere(lp.dir)) {
        bad(`ftp: Can't chdir \`${a[0]}': ${lp.ok && lp.name && homeFiles(dev())[lp.key] ? 'Not a directory' : !lp.ok && lp.why === 'outside' ? 'Permission denied' : 'No such file or directory'}`);
        if (!lp.ok && lp.why === 'outside') hint('這個模擬的電腦只有家目錄（~）和它底下的目錄');
        return;
      }
      x.lcwd = lp.dir;
      print(`Local directory now: ${h.absOf(x.lcwd)}`);
      return;
    }
    if (c === 'prompt') { x.prompting = !x.prompting; print(`Interactive mode ${onOff(x.prompting)}.`); return; }
    if (c === 'preserve') {
      // 抓回來的檔案要不要照伺服器上的修改時間（tnftp 的 togglevar）
      if (a[0] && a[0] !== 'on' && a[0] !== 'off') { print('usage: preserve [ on | off ]'); return; }
      x.preserve = a[0] ? a[0] === 'on' : x.preserve === false;
      print(`Preserve modification times ${onOff(x.preserve)}.`);
      return;
    }
    if (c === 'type') {
      if (!a[0]) { print(`Using ${x.type} mode to transfer files.`); return; }
      if (!['ascii', 'binary', 'image'].includes(a[0])) { print(`${a[0]}: unknown mode.`); return; }
    }
    if (c === 'binary' || c === 'image' || c === 'ascii' || c === 'type') {
      if (!need()) return;
      const bin = c === 'type' ? a[0] !== 'ascii' : c !== 'ascii', r = simple('TYPE', bin ? 'I' : 'A');
      if (r && r.ok) x.type = bin ? 'binary' : 'ascii';
      return;
    }
    if (c === 'system') { if (need()) simple('SYST'); return; }
    if (c === 'features') { if (need()) simple('FEAT'); return; }
    if (c === 'pwd') {
      if (!need()) return;
      const r = ftpSimple(s(), x.conn, 'PWD');
      if (r.gone) { lost(x, r); return; }
      env.commit();
      const m = r.ok ? r.lines[0].match(/^257 "(.*)"/) : null;
      print(m ? `Remote directory: ${m[1]}` : 'Unable to determine remote directory');
      return;
    }
    if (c === 'cd') {
      if (!need()) return;
      if (!a[0]) { print('usage: cd remote-directory'); return; }
      const r = simple('CWD', a[0]);
      if (r && !r.ok) hint(r.reason);
      return;
    }
    if (c === 'cdup') { if (need()) { const r = simple('CDUP'); if (r && !r.ok) hint(r.reason); } return; }
    if (c === 'delete') {
      if (!need()) return;
      if (!a[0]) { print('usage: delete remote-file'); return; }
      const r = simple('DELE', a[0]);
      if (r && !r.ok) hint(r.reason);
      return;
    }
    if (c === 'rename') {
      if (!need()) return;
      if (a.length < 2) { print('usage: rename from-name to-name'); return; }
      const r = simple('RNFR', a[0]);
      if (r && r.ok) simple('RNTO', a[1]); else if (r) hint(r.reason);
      return;
    }
    if (c === 'mkdir' || c === 'rmdir') {
      if (!need()) return;
      if (!a[0]) { print(`usage: ${c} directory-name`); return; }
      const r = simple(c === 'mkdir' ? 'MKD' : 'RMD', a[0]);
      if (r && !r.ok) hint(r.reason);
      return;
    }
    if (c === 'size') {
      if (!need()) return;
      if (!a[0]) { print('usage: size remote-file'); return; }
      const r = ftpSimple(s(), x.conn, 'SIZE', a[0]);
      if (r.gone) { lost(x, r); return; }
      env.commit();
      if (r.ok) print(`${a[0]}\t${r.lines[0].slice(4)}`, 'pre'); else { reply(r.lines); hint(r.reason); }
      return;
    }
    if (c === 'quote') {
      if (!need()) return;
      if (!a[0]) { print('usage: quote line-to-send'); return; }
      const verb = a[0].toUpperCase();
      if (['USER', 'PASS', 'PASV', 'EPSV', 'PORT', 'EPRT', 'LIST', 'NLST', 'RETR', 'STOR', 'QUIT', 'ABOR'].includes(verb)) { print(`（這個模擬的 quote 不送 ${verb}：登入用 user，傳檔案用 ls / get / put，離開用 bye）`, 'warn'); return; }
      simple(verb, a.slice(1).join(' '));
      return;
    }
    if (c === 'ls' || c === 'dir' || c === 'nlist') {
      if (!need()) return;
      // ls -la 之類的選項 tnftp 原樣送給伺服器，vsftpd 的清單格式不變
      await dataOp(x, { cmd: c === 'nlist' ? 'NLST' : 'LIST', path: a.find((y) => !y.startsWith('-')) || '', opts: a.filter((y) => y.startsWith('-')).join(' '), type: 'A' });
      return;
    }
    if (c === 'get' || c === 'recv') {
      if (!need()) return;
      if (!a[0]) { print(`usage: ${c} remote-file [local-file]`); return; }
      // 本機的名稱沒寫就和遠端寫的一樣（連目錄一起：get backup/r1.cfg 放在本機的 backup/r1.cfg）
      await getOne(x, a[0], a[1] || a[0], true);
      return;
    }
    if (c === 'put' || c === 'send') {
      if (!need()) return;
      if (!a[0]) { print(`usage: ${c} local-file [remote-file]`); return; }
      await putOne(x, a[0], a[1] || a[0], true);
      return;
    }
    if (c === 'mget' || c === 'mput') {
      if (!need()) return;
      if (!a.length) { print(`usage: ${c} ${c === 'mget' ? 'remote-files' : 'local-files'}`); return; }
      // mget：每一個樣式先用 NLST 問伺服器有哪些（不印出來）；mput：本機自己展開（沒有符合的就用原來的字）
      const items = [];
      for (const p of a) {
        if (c === 'mput') { items.push(...h.expand([p], x.lcwd)); continue; }
        const names = await nlst(x, p);
        if (names == null) return;
        items.push(...names);
      }
      x.mq = { verb: c, items, all: false };
      await mrun(x);
      return;
    }
    print(`（這個模擬的 ftp 沒有 ${c}：有 ${DONE}）`, 'warn');
  }

  // ───────────────────────── get / put 一個檔案；mget / mput ─────────────────────────

  /**
   * 下載一個檔案（tnftp 的 recvrequest）：先檢查本機那個位置寫不寫得進去（access），不行就什麼都不送。
   * names：要不要印「local: … remote: …」（get 一定印；mget 在 prompt 開著的時候不印）
   */
  async function getOne(x, remote, local, names) {
    if (names) print(`local: ${local} remote: ${remote}`);
    if (local === '-') { await dataOp(x, { cmd: 'RETR', path: remote, type: x.type === 'binary' ? 'I' : 'A', noMdtm: true }, '-'); return; }
    const lp = h.hp(local, x.lcwd);
    if (!lp.ok || isBuiltin(lp.key)) { bad(`ftp: Can't access \`${local}': ${!lp.ok && lp.why === 'nodir' ? 'No such file or directory' : 'Permission denied'}`); if (!lp.ok && lp.why === 'outside') hint('這個模擬的電腦只有家目錄（~）和它底下的目錄'); else if (!lp.ok) hint(`本機沒有 ${local} 的上一層目錄：先在 shell 用 mkdir，或 get 的第二個參數寫別的檔名`); return; }
    if (!lp.name) { bad(`ftp: Can't open \`${local}': Is a directory`); return; }
    await dataOp(x, { cmd: 'RETR', path: remote, type: x.type === 'binary' ? 'I' : 'A', ...(x.preserve === false ? { noMdtm: true } : {}) }, lp.key);
  }
  /** 上傳一個檔案（sendrequest）：本機打不開、不是一般的檔案，就什麼都不送 */
  async function putOne(x, local, remote, names) {
    const lp = h.hp(local, x.lcwd), f = lp.ok && lp.name ? homeFiles(dev())[lp.key] : null;
    if (names) print(`local: ${local} remote: ${remote}`);
    if (!f) { if (lp.ok && !lp.name && h.dirThere(lp.dir)) print(`${local}: not a plain file.`); else bad(`ftp: Can't open \`${local}': No such file or directory`); return; }
    await dataOp(x, { cmd: 'STOR', path: remote, file: f, type: x.type === 'binary' ? 'I' : 'A' });
  }
  /** mget 的那一次 NLST：tnftp 先把 verbose 關掉，所以 150 / 226 都不印（錯誤的 5xx 還是會印）。回傳名稱，連線沒了回傳 null */
  async function nlst(x, pat) {
    const got = [];
    await dataOp(x, { cmd: 'NLST', path: pat, type: 'A' }, null, got);
    return x.conn ? got : null;
  }
  /** 一個一個傳：prompt 開著的話每個先問一次（mget r1.cfg [anpqy?]?），等使用者回答 */
  async function mrun(x) {
    while (x.mq && x.mq.items.length && x.conn) {
      if (x.prompting && !x.mq.all) { x.stage = 'mask'; x.ask = `${x.mq.verb} ${x.mq.items[0]} [anpqy?]?`; return; }
      const it = x.mq.items.shift(), names = !x.prompting || x.mq.all;
      if (x.mq.verb === 'mget') await getOne(x, it, it, names); else await putOne(x, it, it, names);
    }
    x.mq = null;
    x.stage = 'cmd';
  }
  /** 回答 [anpqy?]：a 剩下的都要、n 這個不要、p 把 prompt 關掉、q 整個停掉、? 說明，其他（包括直接按 Enter）是要 */
  async function manswer(x, line) {
    print(`${x.ask} ${line}`, 'cmd');
    const k = (line.trim()[0] || '').toLowerCase(), q = x.mq, verb = q.verb;
    if (k === '?') {
      ['  confirmation options:', `\ta  answer \`yes' for the duration of ${verb}`, "\tn  answer `no' for this file", "\tp  turn off `prompt' mode", `\tq  stop the current ${verb}`, "\ty  answer `yes' for this file", '\t?  this help list'].forEach((l) => print(l, 'pre'));
      return;
    }
    x.stage = 'cmd';
    if (k === 'q') { print(`${verb} aborted.`); x.mq = null; return; }
    if (k === 'n') { q.items.shift(); await mrun(x); return; }
    if (k === 'a') { q.all = true; print(`Prompting off for duration of ${verb}.`); }
    if (k === 'p') { x.prompting = false; print('Interactive mode: off.'); }
    const it = q.items.shift(), names = !x.prompting || q.all;
    if (verb === 'mget') await getOne(x, it, it, names); else await putOne(x, it, it, names);
    await mrun(x);
  }

  // ───────────────────────── 給 term-xfer.js 用的介面 ─────────────────────────

  /** 這段對話收到一行：帳號、密碼，或 ftp> 的指令。前一個指令還在等（資料連線卡住）就等它先收尾 */
  async function input(x, line) {
    const prev = x.pending;
    const job = (async () => {
      if (prev) await prev.catch(() => {});
      if (h.sess() !== x) return;
      if (x.stage === 'name') { print(`${x.ask} ${line}`, 'cmd'); sendUser(x, line.trim() || USER, 'login'); return; }
      if (x.stage === 'pass') { print('Password: ', 'cmd'); sendPass(x, line); if (x.fetch && x.fetch.cur) await resumeFetch(x); return; }
      if (x.stage === 'mask' && x.mq) { await manswer(x, line); return; }
      if (x.stage !== 'cmd') return;
      print('ftp> ' + line, 'cmd');
      await command(x, line);
    })();
    x.pending = job;
    await job;
    if (x.pending === job) x.pending = null;
  }
  return {
    start,
    input,
    prompt: (x) => (x.stage === 'name' || x.stage === 'mask' ? x.ask : x.stage === 'pass' ? 'Password:' : x.stage === 'cmd' ? 'ftp>' : ''),
    /** 問帳號的時候可以直接按 Enter（用本機的帳號） */
    blankOk: (x) => x.stage === 'name' || x.stage === 'mask',
    /** Ctrl+C：ftp> 只是丟掉這一行；問帳號 / 密碼的時候是不登入了（一開始就問的那一次：整個 ftp 結束） */
    ctrlC: (x, typed) => {
      if (x.stage === 'cmd') { print(`ftp> ${typed || ''}^C`, 'cmd'); return; }
      if (x.stage === 'mask') { print(`${x.ask} ${typed || ''}^C`, 'cmd'); print(`${x.mq ? x.mq.verb : 'mget'} aborted.`); x.mq = null; x.stage = 'cmd'; return; }
      print('^C');
      if (x.how === 'login' && !x.opened) { if (x.conn) { ftpDrop(st(), x.conn); env.commit(); } h.end(x); return; }
      x.stage = 'cmd';
    },
  };
}
