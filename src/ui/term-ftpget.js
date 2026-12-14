// 主機的 curl ftp:// 與 wget ftp://：伺服器那一邊和 ftp 指令是同一套（engine/hostftp.js，照 vsftpd 3.0.5），
// 用戶端照 curl 8.5.0 與 GNU Wget 1.21.4（Ubuntu 24.04）：一次抓完（或傳完）就結束，不進互動模式。
//
// curl（lib/ftp.c）：沒寫帳號就是 anonymous / ftp@example.com；登入之後 PWD（記下 entry path），路徑一段一段 CWD（--ftp-method 的預設 multicwd），
//   資料連線先試 EPSV、被拒絕才 PASV；接著 TYPE I、SIZE、RETR（列目錄是 TYPE A、LIST，-l 是 NLST；-T 上傳是 TYPE I、STOR）。
//   沒有 -o / -O 就寫到 stdout（終端機：不印進度表，二進位檔不印）；出錯是「curl: (代碼) 原因」，伺服器的回應要加 -v 才看得到。
// wget（src/ftp.c）：沒寫帳號就是 anonymous / -wget@；印出 ==> SYST、PWD、TYPE I、CWD（一次，從 PWD 算的絕對路徑）、SIZE、PASV（IPv6 是 EPSV）、RETR，
//   Length、進度列、「… saved [位元組]」；同名的檔案不蓋掉（存成 檔名.1）；網址是目錄的話列出來（.listing）做成 index.html。
import { fmtIp } from '../engine/ip.js';
import { fmtIp6, parseIp6 } from '../engine/ip6.js';
import { CONN_ERR, connErrno, resolveAll } from '../engine/sim.js';
import { connHangs } from '../engine/connjob.js';
import { addrText, nextNote } from './term-addrs.js';
import { homeFiles, homePut, isBuiltin } from '../engine/hostxfer.js';
import { md5Of } from '../engine/files.js';
import { plainStamp, SIM_EPOCH } from '../engine/ops.js';
import { parseWget, wgetHttpTool, WGET_VERSION, WGET_HELP } from './term-wget.js';
import {
  ftpCommand, ftpDataAbort, ftpDrop, ftpFinish, ftpOpen, ftpPass, ftpPasv, ftpPasvConnect, ftpPasvDrop, ftpQuit, ftpSimple, ftpTransfer, ftpUser,
} from '../engine/hostftp.js';

const K = 1024, M = K * K, G = M * K;
const two = (n) => String(n).padStart(2, '0');

// ───────────────────────── curl 的進度表（lib/progress.c） ─────────────────────────

/** max5data：五個字寬的數字（587、1024k、10.0M、 100M、1024M） */
export function curl5(n) {
  n = Math.max(0, Math.floor(n));
  if (n < 100000) return String(n).padStart(5);
  if (n < 10000 * K) return `${String(Math.floor(n / K)).padStart(4)}k`;
  if (n < 100 * M) return `${String(Math.floor(n / M)).padStart(2)}.${Math.floor((n % M) / (M / 10))}M`;
  if (n < 10000 * M) return `${String(Math.floor(n / M)).padStart(4)}M`;
  if (n < 10000 * G) return `${String(Math.floor(n / G)).padStart(4)}G`;
  return `${String(Math.floor(n / (G * K))).padStart(4)}T`;
}
/** time2str：0 秒是 --:--:-- */
const curlTime = (secs) => {
  const s = Math.floor(secs);
  if (s <= 0) return '--:--:--';
  return `${String(Math.floor(s / 3600)).padStart(2)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
};
export const CURL_HEAD = ['  % Total    % Received % Xferd  Average Speed   Time    Time     Time  Current', '                                 Dload  Upload   Total   Spent    Left  Speed'];
/** 傳完的那一行。known：事先知道總共多大（下載有 SIZE、上傳是本機的檔案）；不知道的話百分比是 0 */
export function curlMeterLine(bytes, rate, secs, up, known = true) {
  const z = curl5(0), r = curl5(rate), t = curlTime(secs), pc = known ? '100' : '  0';
  return `${pc} ${curl5(bytes)}  ${up ? '  0' : pc} ${up ? z : curl5(bytes)}  ${up ? pc : '  0'} ${up ? curl5(bytes) : z}  ${up ? z : r}  ${up ? r : z} ${t} ${t} --:--:-- ${r}`;
}

// ───────────────────────── wget 的長度、進度列、速度（src/utils.c、progress.c、retr.c） ─────────────────────────

/** human_readable(n, acc, decimals)：Length 後面的 (1.0M) 是 (10, 1)，進度列的 1.00M 是 (1000, 2) */
export function wgetHuman(n, acc = 10, dec = 1) {
  if (n < K) return String(n);
  let v = n / K, i = 0;
  while (v >= K && i < 4) { v /= K; i++; }
  return v.toFixed(v < acc ? dec : 0) + 'KMGTP'[i];
}
/** 每秒多少（calc_rate，1024 進位）：[數字, 單位的序號 0 B/s、1 KB/s…] */
const calcRate = (rate) => { let v = rate, u = 0; while (v >= K && u < 3) { v /= K; u++; } return [v, u]; };
const wgetPrec = (v) => (v >= 99.95 ? 0 : v >= 9.995 ? 1 : 2);
/** retr_rate：saved 那一行括號裡的速度（50.0 MB/s） */
export function wgetRate(rate) { const [v, u] = calcRate(rate); return `${v.toFixed(wgetPrec(v))} ${['B/s', 'KB/s', 'MB/s', 'GB/s'][u]}`; }
/** print_decimal：傳完花的時間（0.02、2.1、0） */
const wgetDecimal = (s) => (s >= 9.95 ? s.toFixed(0) : s >= 0.95 ? s.toFixed(1) : s >= 0.001 ? String(+s.toPrecision(1)) : s >= 0.0005 ? s.toFixed(3) : '0');
const wgetElapsed = (s) => (s >= 10 ? (Math.round(s) >= 60 ? `${Math.floor(Math.round(s) / 60)}m ${Math.round(s) % 60}s` : `${Math.round(s)}s`) : `${wgetDecimal(s)}s`);
/**
 * 傳完的那一格進度列（bar 的最後一張圖）：檔名（寬度的四分之一）、100%、[====>]、大小、速度、in 多久。
 * size 是 null（不知道總共多大，例如 .listing）：沒有百分比，中間是 <=>
 */
export function wgetBar(name, bytes, size, secs, rate, cols = 80) {
  const w = Math.max(45, Math.min(160, cols)) - 1, nameW = Math.floor(w / 4);
  const nm = (name.length >= nameW ? name.slice(0, nameW - 1) : name).padEnd(nameW) + ' ';
  const inner = w - (nameW + 1) - 4 - 2 - 8 - 10 - 15;
  // 終端機太窄（放不下五格）：wget 就不畫中間那一條
  const bar = inner < 5 ? '' : `[${size == null ? ' <=>'.padEnd(inner) : '='.repeat(inner - 1) + '>'}]`;
  const [v, u] = calcRate(rate);
  const rt = secs < 0.2 ? '  --.-KB/s' : `  ${v.toFixed(wgetPrec(v)).padStart(4)}${[' B/s', 'KB/s', 'MB/s', 'GB/s'][u]}`;
  return `${nm}${size == null ? '    ' : '100%'}${bar}${wgetHuman(bytes, 1000, 2).padStart(8)}${rt}${('    in ' + wgetElapsed(secs)).padEnd(15)}`;
}

// ───────────────────────── 網址 ─────────────────────────

const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
/**
 * ftp://[帳號[:密碼]@]主機[:埠]/路徑[;type=a|i]。回傳 { ok, host, user, pass, port, path（解開 %xx 的整段路徑）, dirs（curl 的 multicwd：空的那段不算，// 開頭是 /）, file, type } 或 { ok: false }
 */
export function ftpUrl(u) {
  const m = /^ftp:\/\/([^/]*)(\/.*)?$/i.exec(u);
  if (!m) return { ok: false };
  let host = m[1], user = null, pass = null, port = null, raw = (m[2] || '/').slice(1), type = 'I';
  const at = host.lastIndexOf('@');
  if (at >= 0) { const ui = host.slice(0, at), c = ui.indexOf(':'); user = dec(c >= 0 ? ui.slice(0, c) : ui); pass = c >= 0 ? dec(ui.slice(c + 1)) : null; host = host.slice(at + 1); }
  if (host.startsWith('[')) { const j = host.indexOf(']'); if (j < 0) return { ok: false, host }; if (host[j + 1] === ':') port = host.slice(j + 2); host = host.slice(1, j); }
  else if (host.includes(':')) { port = host.slice(host.indexOf(':') + 1); host = host.slice(0, host.indexOf(':')); }
  const sx = /;type=([aid])$/i.exec(raw);
  if (sx) { type = sx[1].toUpperCase(); raw = raw.slice(0, sx.index); }
  const parts = raw.split('/'), file = dec(parts.pop()), dirs = parts.filter(Boolean).map(dec);
  if (raw.startsWith('/')) dirs.unshift('/');
  return { ok: !!host, host, user, pass, port: port == null || port === '' ? null : +port, badPort: port != null && port !== '' && !/^\d+$/.test(port), path: dec(raw), dir: dec(parts.join('/')), dirs, file, type };
}
/** 網址的寫法（wget 的 --日期-- 那一行）：密碼換成 *password* */
const shownUrl = (u) => u.replace(/^(ftp:\/\/[^/:@]*):[^/@]*@/i, '$1:*password*@');

export function ftpGetTool(env, h) {
  const { app, print, st } = env, { hint } = h;
  const dev = () => env.dev();
  const bad = (t) => print(t, 'bad');
  /** 伺服器回應的每一行（多行的回應用 \n 接在一起） */
  const each = (lines) => (lines || []).flatMap((l) => String(l).split('\n'));
  const trace = (title, r) => { if (r && r.log) app.showTrace(title, r.log, r.hops, r); };

  /**
   * 連到 21 埠，等 220。名稱有好幾個位址（AAAA 與 A，getaddrinfo 的順序）就一個一個試。被 Ctrl+C 打斷回傳 null。
   * k = { resolved(r)：查到位址之後（wget 的 Resolving 那一行）, before(shown, v6)：開始連每一個位址之前（Trying / Connecting to）,
   *       failed(f)：不是最後一個的位址連不上（f.hang：卡住沒有回答）, happy：curl 的 Happy Eyeballs —— 還有下一個位址的話，卡住的這個不等核心重送，200 毫秒後就改試下一個 }
   */
  async function open(host, title, k = {}) {
    const d = dev(), r0 = resolveAll(st(), d.id, host);
    if (!r0.ok) return { fail: 'resolve', reason: r0.reason };
    if (k.resolved) k.resolved(r0);
    for (let i = 0; i < r0.addrs.length; i++) {
      const a = r0.addrs[i], v6 = a.v6, shown = addrText(a), last = i === r0.addrs.length - 1;
      if (k.before) k.before(shown, v6);
      let o = ftpOpen(st(), d.id, a.ip);
      app.showTrace(title, [...(i ? [] : r0.log), ...o.res.log], [...(i ? [] : r0.hops), ...o.res.hops], o.res);
      if (k.happy && !last && !o.ok && !o.mute && connHangs(o.res, d.id, v6)) {
        h.spend(0.2);
        if (k.failed) k.failed({ hang: true, v6, shown, res: o.res, reason: o.reason, r0, i });
        continue;
      }
      const w = await env.waitConn(o.res, { v6, dst: v6 ? a.ip : undefined, run: (s, extra) => (o = ftpOpen(s, d.id, a.ip, extra)).res, title });
      if (w.aborted) return null;
      if (o.ok) { env.commit(); return { ok: true, conn: o.conn, v6, shown, lines: o.lines, r0, i }; }
      const f = { fail: o.mute ? 'mute' : 'connect', res: o.res, w, v6, shown, reason: o.reason, r0, i };
      if (o.mute || last) return f;
      if (k.failed) k.failed(f);
    }
    return { fail: 'resolve', reason: host };
  }
  /** 被動模式的資料連線。回傳 { ok, data, pv } 或 { fail: 'cmd' | 'connect' | 'gone', … }；被 Ctrl+C 打斷回傳 null */
  async function passive(c, ext, title) {
    const pv = ftpPasv(st(), c, ext);
    if (pv.gone) return { fail: 'gone', r: pv };
    if (!pv.ok) return { fail: 'cmd', pv };
    let dc = ftpPasvConnect(st(), c, pv);
    trace(title, dc.res);
    const w = await env.waitConn(dc.res, { v6: !!c.v6, dst: c.v6 ? pv.ip : undefined, run: (s, extra) => (dc = ftpPasvConnect(s, c, pv, extra)).res, title });
    if (w.aborted) { ftpPasvDrop(st(), c, pv); env.commit(); return null; }
    if (!dc.ok) { ftpPasvDrop(st(), c, pv); env.commit(); return { fail: 'connect', pv, dc, w }; }
    return { ok: true, pv, data: dc.data };
  }
  /** 資料連線好了：送指令、傳、等 226。回傳 { ok, xf, fin } 或 { fail: 'cmd' | 'refused' | 'stall' | 'lost' | 'gone', … } */
  function transfer(c, op, data, title) {
    const cm = ftpCommand(st(), c, op, { data });
    if (cm.gone) return { fail: 'gone', r: cm };
    if (!cm.ok) return { fail: 'cmd', cm };
    const xf = ftpTransfer(st(), c, data, op, cm);
    if (xf.gone) return { fail: 'gone', r: xf };
    trace(title, xf.res);
    if (!xf.ok && !xf.stall) return { fail: 'refused', xf };
    if (xf.stall) { const ab = ftpDataAbort(st(), c, data, op); env.commit(); return { fail: 'stall', xf, ab }; }
    h.spend(xf.secs);
    const fin = ftpFinish(st(), c, data, op, xf);
    if (fin.gone) return { fail: 'lost', xf, fin };
    env.commit();
    return { ok: true, xf, fin };
  }
  const quit = (c) => { if (c && !c.dead) { ftpQuit(st(), c); env.commit(); } };
  const drop = (c) => { if (c && !c.dead) { ftpDrop(st(), c); env.commit(); } };
  /** 資料傳到一半卡住（裝滿的封包過不去）：兩個程式都就這樣等下去 */
  const stalled = (r) => {
    print('（卡住不動。按 Ctrl+C 中斷）', 'warn');
    print('^C', 'dim');
    hint('登入、指令、連資料連線都沒問題（那些封包都很小），卡住的是裝滿的資料封包：' + r.xf.reason);
  };
  /** 本機的檔案：存得下去嗎。回傳 { key, name } 或 null（已經印了原因） */
  const localSpot = (name, tool) => {
    if (name === '/dev/null') return { sink: true, name }; // 寫進 /dev/null：照樣下載，內容丟掉
    const lp = h.hp(name, h.cwd());
    if (!lp.ok || isBuiltin(lp.key) || !lp.name) {
      bad(tool === 'curl' ? `Warning: Failed to open the file ${name}: ${!lp.ok && lp.why === 'nodir' ? 'No such file or directory' : lp.ok && !lp.name ? 'Is a directory' : 'Permission denied'}` : `${name}: ${!lp.ok && lp.why === 'nodir' ? 'No such file or directory' : lp.ok && !lp.name ? 'Is a directory' : 'Permission denied'}`);
      return null;
    }
    return lp;
  };
  /** 文字檔照行印；二進位檔不印 */
  const outLines = (f, cls = 'pre') => {
    if (f && f.lines) f.lines.forEach((l) => print(l, cls));
    else if (f) print(`（這是二進位檔，${f.size} 位元組：內容不是文字，這裡不印出來）`, 'hint');
  };

  // ═════════════════════════ curl ═════════════════════════

  /**
   * curl [-o 檔名 | -O] [-s] [-S] [-v] [-l] [-R] [-T 檔名] [-u 帳號:密碼] [--ftp-method multicwd|singlecwd|nocwd] ftp://…
   * args 已經拿掉了 --connect-timeout / -m（co 是那兩個的值）。被 Ctrl+C 打斷回傳 false
   */
  async function curl(args, line, co, curlFail) {
    const o = { out: null, O: false, silent: false, showErr: false, v: false, list: false, R: false, up: null, user: null, method: 'multicwd' };
    const urls = [];
    const VAL = { o: 'out', T: 'up', u: 'user' }, FLAG = { O: 'O', s: 'silent', S: 'showErr', v: 'v', l: 'list', R: 'R' };
    const LONG = { '--output': 'out', '--upload-file': 'up', '--user': 'user', '--ftp-method': 'method' };
    const LFLAG = { '--remote-name': 'O', '--silent': 'silent', '--show-error': 'showErr', '--verbose': 'v', '--list-only': 'list', '--remote-time': 'R' };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (LONG[a]) { o[LONG[a]] = args[++i]; continue; }
      if (LFLAG[a]) { o[LFLAG[a]] = true; continue; }
      if (/^-[a-zA-Z]+$/.test(a)) {
        let ok = true;
        for (let k = 1; k < a.length; k++) {
          const ch = a[k];
          if (VAL[ch]) { o[VAL[ch]] = k < a.length - 1 ? a.slice(k + 1) : args[++i]; break; }
          if (FLAG[ch]) o[FLAG[ch]] = true;
          else if (!'kL4'.includes(ch)) { ok = false; break; }
        }
        if (ok) continue;
      }
      if (a.startsWith('-')) {
        bad(`curl: option ${a}: is unknown`);
        bad("curl: try 'curl --help' or 'curl --manual' for more information");
        hint('這個模擬的 curl 的 ftp:// 認得 -o 檔名、-O、-s、-S、-v、-l（只列檔名）、-R（保留伺服器上的時間）、-T 檔名（上傳）、-u 帳號:密碼、--ftp-method');
        return undefined;
      }
      urls.push(a);
    }
    if (!['multicwd', 'singlecwd', 'nocwd'].includes(o.method)) { bad(`curl: unrecognized ftp file method '${o.method}', using default`); o.method = 'multicwd'; }
    // -u 只寫帳號（沒有冒號）：開始傳之前先問一次密碼，每個網址都用這一個
    if (o.user != null && !o.user.includes(':') && urls.some((u) => /^ftp:\/\//i.test(u))) {
      const pw = await h.ask(`Enter host password for user '${o.user}':`);
      if (pw === null) return false;
      o.user = `${o.user}:${pw}`;
    }
    for (const u of urls) {
      if (!/^ftp:\/\//i.test(u)) { print('（這個模擬的 curl 一次只做一種：ftp:// 的網址和 http(s):// 分開打）', 'warn'); continue; }
      if ((await curlOne(u, o, line, co, curlFail)) === false) return false;
    }
    return undefined;
  }

  async function curlOne(url, o, line, co, curlFail) {
    const title = `${dev().name}> ${line}`, v = o.v, say = (t) => { if (v) print(t, 'dim'); };
    const send = (t) => say(`> ${t}`), recv = (lines) => { if (v) each(lines).forEach((l) => print(`< ${l}`, 'dim')); };
    const err = (code, text, why) => { if (!o.silent || o.showErr) bad(`curl: (${code}) ${text}`); if (why) hint(why); };
    const u = ftpUrl(url);
    if (!u.ok || u.badPort) { err(3, 'URL rejected: ' + (u.badPort ? 'Port number was not a decimal number between 0 and 65535' : 'Bad hostname')); return undefined; }
    if (u.port && u.port !== 21) { print('（這個模擬的 FTP 伺服器只在 21 埠：網址裡不用寫埠號）', 'warn'); return undefined; }
    let user = u.user, pass = u.pass;
    if (o.user != null) { const c = o.user.indexOf(':'); user = c >= 0 ? o.user.slice(0, c) : o.user; pass = c >= 0 ? o.user.slice(c + 1) : null; }
    if (user != null && pass == null) pass = ''; // 網址裡只寫帳號：密碼是空的（curl 不會問）
    if (u.type === 'D') u.file = ''; // ;type=d：列目錄（只列檔名）
    // 要傳的本機檔案、要存的地方
    const upName = o.up != null ? o.up : null;
    let upFile = null;
    if (upName != null) {
      const lp = h.hp(upName, h.cwd());
      upFile = lp.ok && lp.name ? homeFiles(dev())[lp.key] : null;
      if (!upFile) { bad(`Warning: Failed to open ${upName}`); err(26, 'Failed to open/read local data from file/application'); return undefined; }
    }
    const list = upName == null && !u.file;
    const remote = upName != null && !u.file ? upName.slice(upName.lastIndexOf('/') + 1) : u.file;
    const outName = o.out != null ? o.out : o.O ? remote : null;
    if (o.O && !remote) { bad('curl: Remote file name has no length!'); err(23, 'Failed writing received data to disk/application'); return undefined; }
    const spot = outName != null && outName !== '-' && upName == null ? localSpot(outName, 'curl') : null;
    if (outName != null && outName !== '-' && upName == null && !spot) { err(23, 'Failure writing output to destination'); return undefined; }

    // ── 連線、登入 ──
    const op0 = await open(u.host, title, {
      happy: true,
      before: (shown, v6) => say(`*   Trying ${v6 ? `[${shown}]` : shown}:21...`),
      failed: (f) => {
        if (!f.hang) { const res = f.res, from = res.srcIp != null && res.sport ? ` from ${f.v6 ? fmtIp6(res.srcIp) : fmtIp(res.srcIp)} port ${res.sport}` : ''; say(`* connect to ${f.shown} port 21${from} failed: ${CONN_ERR[connErrno(res, dev().id, f.v6)] || CONN_ERR.timeout}`); }
        hint(nextNote('curl', u.host, f) + (f.hang ? '（Happy Eyeballs：先連的那一個 200 毫秒沒有回答，就同時試下一個）' : ''));
      },
    });
    if (op0 === null) return false;
    if (op0.fail === 'resolve') { err(6, `Could not resolve host: ${u.host}`, op0.reason); return undefined; }
    if (op0.fail === 'mute') { say(`* Connected to ${u.host} (${op0.shown}) port 21`); print('（伺服器的歡迎訊息一直沒有來，卡住不動。按 Ctrl+C 中斷）', 'warn'); print('^C', 'dim'); hint(op0.reason); return undefined; }
    if (op0.fail) { curlFail(op0.res, op0.w, { host: u.host, shown: op0.shown, port: 21, v6: op0.v6, verbose: v }); return undefined; }
    const c = op0.conn, host = u.host;
    say(`* Connected to ${host} (${op0.shown}) port 21`);
    recv(op0.lines);
    const name = user == null ? 'anonymous' : user, pw = user == null ? 'ftp@example.com' : pass;
    send(`USER ${name}`);
    const ru = ftpUser(st(), c, name);
    if (ru.gone) { err(8, 'Weird server reply'); return undefined; }
    recv(ru.lines);
    let denied = !ru.ok ? ru : null;
    if (!denied) {
      send(`PASS ${pw}`);
      const rp = ftpPass(st(), c, pw);
      if (rp.gone) { err(8, 'Weird server reply'); return undefined; }
      if (rp.delay) h.spend(rp.delay);
      recv(rp.lines);
      if (!rp.ok) denied = rp;
    }
    env.commit();
    if (denied) {
      err(67, `Access denied: ${String(each(denied.lines).pop() || '530').slice(0, 3)}`, `${denied.reason || '帳號或密碼不對'}${user == null ? '（curl 沒寫帳號就用 anonymous 登入，密碼是 ftp@example.com）' : ''}`);
      quit(c);
      return undefined;
    }
    send('PWD');
    const pwd = ftpSimple(st(), c, 'PWD');
    recv(pwd.lines);
    const entry = (/"(.*)"/.exec(each(pwd.lines)[0] || '') || [])[1] || '/';
    say(`* Entry path is '${entry}'`);
    // ── 換目錄（multicwd：一段一段；singlecwd：一次；nocwd：不換，路徑寫在指令裡） ──
    const cwds = o.method === 'multicwd' ? u.dirs : o.method === 'singlecwd' && u.dir ? [u.dir] : [];
    for (const d of cwds) {
      send(`CWD ${d}`);
      const r = ftpSimple(st(), c, 'CWD', d);
      if (r.gone) { err(8, 'Weird server reply'); return undefined; }
      recv(r.lines);
      env.commit();
      if (!r.ok) { err(9, 'Server denied you to change to the given directory', r.reason); quit(c); return undefined; }
    }
    const at = (p) => (o.method === 'nocwd' && u.dir ? `${u.dir}/${p}` : p);
    // -R：先問伺服器上的時間
    let mt = null;
    if (o.R && !list && upName == null) {
      send(`MDTM ${at(remote)}`);
      const r = ftpSimple(st(), c, 'MDTM', at(remote));
      recv(r.lines);
      if (r.ok) mt = r;
    }
    // ── 資料連線：EPSV，被拒絕才 PASV ──
    say('* Connect data stream passively');
    send('EPSV');
    let pa = await passive(c, true, `${title}（被動模式的資料連線）`);
    if (pa === null) { drop(c); return false; }
    if (pa.fail === 'cmd') {
      recv(pa.pv.lines);
      send('PASV');
      pa = await passive(c, false, `${title}（被動模式的資料連線）`);
      if (pa === null) { drop(c); return false; }
    }
    if (pa.fail === 'cmd') { recv(pa.pv.lines); err(13, 'Weird PASV reply'); quit(c); return undefined; }
    if (pa.fail === 'gone') { err(8, 'Weird server reply'); return undefined; }
    recv(pa.pv.lines);
    const dataShown = c.v6 ? `[${fmtIp6(pa.pv.ip)}]` : fmtIp(pa.pv.ip);
    say(`*   Trying ${dataShown}:${pa.pv.port}...`);
    if (pa.fail === 'connect') {
      curlFail(pa.dc.res, pa.w, { host: c.v6 ? fmtIp6(pa.pv.ip) : fmtIp(pa.pv.ip), shown: c.v6 ? fmtIp6(pa.pv.ip) : fmtIp(pa.pv.ip), port: pa.pv.port, v6: !!c.v6, verbose: v });
      hint(`控制連線（TCP 21）是通的，另外開的資料連線卻連不上伺服器臨時開的 ${pa.pv.port} 埠：路上只放行 TCP 21 的話，資料連線會過不去（curl 只會用被動模式，主動模式要加 -P）`);
      quit(c);
      return undefined;
    }
    say(`* Connected 2nd connection to ${c.v6 ? fmtIp6(pa.pv.ip) : fmtIp(pa.pv.ip)} port ${pa.pv.port}`);
    // ── TYPE、SIZE、RETR / LIST / STOR ──
    const type = list ? 'A' : u.type === 'A' ? 'A' : 'I';
    send(`TYPE ${type}`);
    const tr = ftpSimple(st(), c, 'TYPE', type);
    recv(tr.lines);
    let size = null;
    if (!list && upName == null) {
      send(`SIZE ${at(remote)}`);
      const r = ftpSimple(st(), c, 'SIZE', at(remote));
      recv(r.lines);
      if (r.ok) size = +each(r.lines)[0].slice(4);
    }
    const op = list ? { cmd: o.list || u.type === 'D' ? 'NLST' : 'LIST', path: o.method === 'nocwd' ? u.dir : '', type: 'A' } : upName != null ? { cmd: 'STOR', path: at(remote), file: upFile, type } : { cmd: 'RETR', path: at(remote), type };
    send([op.cmd, op.path].filter(Boolean).join(' '));
    const t = transfer(c, op, pa.data, `${title}（${list ? '目錄清單' : '傳檔案'}）`);
    if (t.fail === 'gone') { err(8, 'Weird server reply'); return undefined; }
    if (t.fail === 'cmd') {
      recv(t.cm.lines);
      const code = String(each(t.cm.lines).pop() || '').slice(0, 3);
      if (op.cmd === 'RETR') err(code === '550' ? 78 : 19, `RETR response: ${code}`, t.cm.reason);
      else if (op.cmd === 'STOR') err(25, `Failed FTP upload: ${code}`, t.cm.reason);
      else err(19, `${op.cmd} response: ${code}`, t.cm.reason);
      quit(c);
      return undefined;
    }
    if (t.fail === 'refused') { recv(t.xf.lines); err(19, 'FTP: couldn\'t retrieve (RETR failed) the specified file', t.xf.reason); quit(c); return undefined; }
    if (t.fail === 'stall') { recv(t.xf.lines); stalled(t); drop(c); return undefined; }
    recv(t.xf.lines);
    if (t.fail === 'lost') {
      print('（資料傳完了，伺服器的「226 Transfer complete.」卻一直沒有來。按 Ctrl+C 中斷）', 'warn');
      print('^C', 'dim');
      hint('檔案其實已經傳完。傳檔案的這段時間控制連線上沒有任何封包 —— 路上有設備（防火牆、NAT）把這條閒置的連線忘了：' + t.fin.reason);
      return undefined;
    }
    const xf = t.xf;
    if (upName == null && !list) { say(`* Getting file with size: ${size != null ? size : -1}`); }
    if (v && (xf.bytes || list)) print(`${upName != null ? '}' : '{'} [${xf.bytes || 0} bytes data]`, 'dim');
    // 寫到哪裡：沒有 -o / -O 是 stdout（這個終端機）
    const toTty = upName == null && (outName == null || outName === '-');
    if (toTty && !list && !(xf.file && xf.file.lines) && outName == null) {
      // 二進位的內容要印到終端機：curl 先擋下來（tool_cb_wrt.c）
      print('Warning: Binary output can mess up your terminal. Use "--output -" to tell ', 'warn');
      print('Warning: curl to output it to your terminal anyway, or consider "--output ', 'warn');
      print('Warning: <FILE>" to save to a file.', 'warn');
      hint('檔案是二進位的：curl 不把它印到終端機。存成檔案用 -O（照伺服器上的檔名）或 -o <檔名>');
      quit(c);
      return undefined;
    }
    say(`* Remembering we are in dir "${o.method === 'nocwd' ? '' : cwds.length ? `${u.dir}/` : ''}"`);
    recv(t.fin.lines);
    say(`* Connection #0 to host ${host} left intact`);
    if (toTty) {
      if (list) (xf.rows || []).forEach((l) => print(l, 'pre'));
      else outLines(xf.file);
    } else if (spot && !spot.sink) {
      homePut(st(), dev(), spot.key, xf.file, mt ? fromMdtm(mt) : undefined);
    }
    // 進度表：輸出不是終端機（存成檔案、上傳）才印，-s 不印
    if (!toTty && !o.silent) { CURL_HEAD.forEach((l) => print(l, 'pre')); print(curlMeterLine(xf.bytes || 0, xf.rate || 0, xf.secs || 0, upName != null, upName != null || size != null), 'pre'); }
    if (xf.note && !app.ftpPubNoteTold) { app.ftpPubNoteTold = true; hint(xf.note); }
    quit(c);
    env.commit();
    return undefined;
  }
  /** MDTM 的 213 20241102031500 → 檔案的時間（跟 hostftp.js 的 stamp 對應：負的是 SIM_EPOCH 以前的秒數） */
  const fromMdtm = (r) => {
    const m = /^213 (\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/.exec(each(r.lines)[0] || '');
    if (!m) return undefined;
    const v = Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - SIM_EPOCH) / 1000);
    return v === -1 ? -2 : v; // -1 是「三天前」的記號
  };

  // ═════════════════════════ wget ═════════════════════════

  // 好幾個網址的結束狀態（exits.c 的 inform_exit_status）：有錯的蓋過成功的；都是錯的時候 1（一般的錯誤）之外數字小的優先
  let wexit = null;
  const wgetExit = (n) => { wexit = wexit == null || wexit === 0 ? n : n === 0 ? wexit : wexit === 1 ? n : n === 1 ? wexit : Math.min(wexit, n); env.exit(wexit); };
  // http(s):// 的那一半（ui/term-wget.js）：存檔、-O - 用這裡的
  const web = wgetHttpTool({ ...env, exit: wgetExit }, { hint, spend: h.spend, hp: h.hp, cwd: h.cwd, localSpot,
    outText: (body, bytes) => (body ? body.forEach((l) => print(l, 'pre stdout')) : print(`（收到的是二進位的資料，${bytes} 位元組：內容不是文字，這裡不印出來）`, 'hint')) });

  /** wget [選項] 網址…（選項照 GNU Wget 1.21.4，ui/term-wget.js 的 parseWget）：ftp:// 在這裡，http(s)://（沒寫 scheme 也是）交給 term-wget.js。被 Ctrl+C 打斷回傳 false */
  async function wget(args, line) {
    const P = parseWget(args);
    wexit = null;
    for (const e of P.err) print(e, /^wget: /.test(e) ? 'bad' : '');
    if (P.err.length) { env.exit(2); return undefined; }
    const W = P.o;
    if (W.version) { WGET_VERSION.forEach((l) => print(l, 'pre')); return undefined; }
    if (W.help) { WGET_HELP.forEach((l) => print(l, 'pre')); return undefined; }
    if (P.skipped.length) hint(`這個模擬的 wget 沒有做 ${P.skipped.join('、')}：照沒有${P.skipped.length > 1 ? '這些' : '這個'}選項執行`);
    if (W.spider && !W.quiet) print('Spider mode enabled. Check if remote file exists.');
    const o = { out: W.out ?? null, q: !!W.quiet, user: W.ftpUser ?? W.user ?? null, pass: W.ftpPass ?? W.pass ?? null, keepList: !!W.keepList };
    for (const u of P.urls) {
      if (/^ftp:\/\//i.test(u)) { if ((await wgetOne(u, o, line)) === false) return false; continue; }
      const sm = /^([a-z][a-z0-9+.-]*):\/\//i.exec(u);
      if (sm && !/^https?$/i.test(sm[1])) { print(`${u}: Unsupported scheme ‘${sm[1].toLowerCase()}’.`, 'bad'); wgetExit(1); continue; }
      if ((await web.one(u, W, line)) === false) return false;
    }
    return undefined;
  }

  async function wgetOne(url, o, line) {
    const title = `${dev().name}> ${line}`, out = (t, c) => { if (!o.q) print(t, c); }, bad = (t) => out(t, 'bad'); // -q：連錯誤也不印
    const now = () => { const t = plainStamp(st(), dev()); return `${t.date} ${t.time}`; };
    const u = ftpUrl(url);
    if (!u.ok || u.badPort) { bad(`${url}: Bad port number.`); return undefined; }
    if (u.port && u.port !== 21) { print('（這個模擬的 FTP 伺服器只在 21 埠：網址裡不用寫埠號）', 'warn'); return undefined; }
    const list = !u.file;
    // 存成什麼名字：-O；不然是網址最後那一段，同名的已經有了就是 檔名.1、檔名.2…（目錄是 .listing）
    const files = homeFiles(dev());
    const uniq = (n) => { if (!files[h.hp(n, h.cwd()).key]) return n; for (let k = 1; ; k++) if (!files[h.hp(`${n}.${k}`, h.cwd()).key]) return `${n}.${k}`; };
    const locf = list ? '.listing' : o.out != null ? o.out : uniq(u.file);
    const stdout = o.out === '-';
    const spot = stdout ? null : localSpot(locf, 'wget');
    if (!stdout && !spot) return undefined;
    out(`--${now()}--  ${shownUrl(url)}`);
    out(`           => ‘${locf}’`);
    // ── 查位址、連線 ──
    const isLit = parseIp6(u.host) != null || /^\d+\.\d+\.\d+\.\d+$/.test(u.host), nameShown = `${u.host} (${u.host})`;
    // Connecting to … 和結果（connected. / failed: …）在同一行
    let conning = '';
    const op0 = await open(u.host, title, {
      // Resolving 那一行列出所有的位址（getaddrinfo 的順序，最多三個）
      resolved: (r) => { if (!isLit) out(`Resolving ${nameShown}... ${r.addrs.slice(0, 3).map(addrText).join(', ')}${r.addrs.length > 3 ? ', ...' : ''}`); },
      before: (shown, v6) => { conning = `Connecting to ${isLit ? (v6 ? `[${shown}]` : shown) : `${nameShown}|${shown}|`}:21... `; },
      // 連不上就換下一個位址（connect_to_host 的迴圈），failed: 那一行一樣印出來
      failed: (f) => { bad(`${conning}failed: ${CONN_ERR[connErrno(f.res, dev().id, f.v6)] || CONN_ERR.timeout}.`); hint(nextNote('wget', u.host, f)); },
    });
    if (op0 === null) return false;
    if (op0.fail === 'resolve') { out(`Resolving ${nameShown}... failed: Name or service not known.`); bad(`wget: unable to resolve host address ‘${u.host}’`); hint(op0.reason); return undefined; }
    if (op0.fail === 'mute') { print('（TCP 連上了，伺服器的歡迎訊息一直沒有來，卡住不動。按 Ctrl+C 中斷）', 'warn'); print('^C', 'dim'); hint(op0.reason); return undefined; }
    if (op0.fail) {
      const e = connErrno(op0.res, dev().id, op0.v6);
      bad(`${conning}failed: ${CONN_ERR[e] || CONN_ERR.timeout}.`);
      if (e !== 'refused') { out('Retrying.'); hint('wget 連不上（不是被拒絕）會再試，預設最多 20 次（--tries）：這個模擬只試一次就停下來'); }
      env.unrHint(op0.res, op0.v6);
      hint(op0.w.note || op0.reason);
      return undefined;
    }
    out(conning + 'connected.');
    const c = op0.conn;
    let user = u.user != null ? u.user : o.user, pass = u.pass != null ? u.pass : o.pass;
    if (user == null) user = 'anonymous';
    if (pass == null) pass = user === 'anonymous' ? '-wget@' : '';
    const step = [];
    const flush = () => { if (step.length) { out(step.join('')); step.length = 0; } };
    step.push(`Logging in as ${user} ... `);
    const ru = ftpUser(st(), c, user);
    let rp = null;
    if (ru.ok) { rp = ftpPass(st(), c, pass); if (rp.delay) h.spend(rp.delay); }
    env.commit();
    if (!ru.ok || !rp.ok || ru.gone || (rp && rp.gone)) {
      flush();
      bad('Login incorrect.');
      const r = !ru.ok ? ru : rp;
      hint(`${r.reason || '帳號或密碼不對'}${u.user == null && o.user == null ? '（wget 沒寫帳號就用 anonymous 登入，密碼是 -wget@）' : ''}`);
      quit(c);
      return undefined;
    }
    step.push('Logged in!'); flush();
    ftpSimple(st(), c, 'SYST');
    step.push('==> SYST ... done.    ');
    const pwd = ftpSimple(st(), c, 'PWD');
    const entry = (/"(.*)"/.exec(each(pwd.lines)[0] || '') || [])[1] || '/';
    step.push('==> PWD ... done.'); flush();
    ftpSimple(st(), c, 'TYPE', u.type === 'A' ? 'A' : 'I');
    step.push(`==> TYPE ${u.type === 'A' ? 'A' : 'I'} ... done.  `);
    // CWD：一次，從 PWD 算的絕對路徑
    if (u.dir) {
      const target = u.dir.startsWith('/') ? u.dir : `${entry.replace(/\/$/, '')}/${u.dir}`;
      step.push(`==> CWD (1) ${target} ... `);
      const r = ftpSimple(st(), c, 'CWD', target);
      env.commit();
      if (!r.ok) { flush(); out(''); bad(`No such directory ‘${u.dir}’.`); out(''); hint(r.reason); quit(c); return undefined; }
      step.push('done.'); flush();
    } else { step.push('==> CWD not needed.'); flush(); }
    let size = null;
    if (!list) {
      const r = ftpSimple(st(), c, 'SIZE', u.file);
      if (r.ok) size = +each(r.lines)[0].slice(4);
      out(`==> SIZE ${u.file} ... ${size != null ? size : 'done.'}`);
    }
    // ── 資料連線：IPv4 是 PASV，IPv6 是 EPSV ──
    step.push(`==> ${c.v6 ? 'EPSV' : 'PASV'} ... `);
    const pa = await passive(c, !!c.v6, `${title}（被動模式的資料連線）`);
    if (pa === null) { flush(); drop(c); return false; }
    if (pa.fail === 'cmd' || pa.fail === 'gone') { flush(); bad('Cannot initiate PASV transfer.'); quit(c); return undefined; }
    step.push('done.    ');
    if (pa.fail === 'connect') {
      const e = connErrno(pa.dc.res, dev().id, !!c.v6);
      flush();
      bad(`couldn't connect to ${c.v6 ? fmtIp6(pa.pv.ip) : fmtIp(pa.pv.ip)} port ${pa.pv.port}: ${CONN_ERR[e] || CONN_ERR.timeout}`);
      hint(`控制連線（TCP 21）是通的，另外開的資料連線卻連不上伺服器臨時開的 ${pa.pv.port} 埠：${pa.w.note || pa.dc.reason}（wget 會再試，這個模擬只試一次）`);
      quit(c);
      return undefined;
    }
    const op = list ? { cmd: 'LIST', opts: '-a', path: '', type: 'A' } : { cmd: 'RETR', path: u.file, type: u.type === 'A' ? 'A' : 'I' };
    step.push(list ? '==> LIST ... ' : `==> RETR ${u.file} ... `);
    const t = transfer(c, op, pa.data, `${title}（${list ? '目錄清單' : '傳檔案'}）`);
    if (t.fail === 'cmd' || t.fail === 'refused') {
      flush(); out('');
      if (list) bad('No such file or directory ‘.’.'); else bad(`No such file ‘${u.file}’.`);
      out('');
      hint((t.cm || t.xf).reason);
      quit(c);
      return undefined;
    }
    if (t.fail === 'gone') { flush(); bad('Error in server response, closing control connection.'); return undefined; }
    step.push('done.'); flush();
    // 目錄清單一下子就傳完：wget 算速度時把 0 秒當成計時器的最小單位，所以是一個很大的數字
    const xf = t.xf, bytes = xf.bytes || 0, rate0 = xf.rate || bytes / 0.0001;
    if (!list) out(`Length: ${size != null ? `${size}${size >= K ? ` (${wgetHuman(size)})` : ''}` : 'unspecified'}${size != null ? ' (unauthoritative)' : ''}`);
    out('');
    if (t.fail === 'stall') { print(wgetBar(locf, 0, size, 0, 0, env.cols()).replace('100%', '  0%').replace(/\[=*>\]/, (m) => `[${' '.repeat(m.length - 2)}]`), 'pre'); stalled(t); drop(c); return undefined; }
    if (t.fail === 'lost') {
      print('（資料傳完了，伺服器的「226 Transfer complete.」卻一直沒有來。按 Ctrl+C 中斷）', 'warn');
      print('^C', 'dim');
      hint('檔案其實已經傳完。傳檔案的這段時間控制連線上沒有任何封包 —— 路上有設備（防火牆、NAT）把這條閒置的連線忘了：' + t.fin.reason);
      return undefined;
    }
    if (stdout && !list) { if (!o.q) outLines(xf.file, 'pre stdout'); }
    out(wgetBar(locf, bytes, list ? null : size ?? bytes, xf.secs || 0, rate0, env.cols()), 'pre');
    out('');
    const tm = now(), rate = wgetRate(rate0);
    out(stdout && !list ? `${tm} (${rate}) - written to stdout [${bytes}]` : `${tm} (${rate}) - ‘${locf}’ saved [${bytes}]`);
    out('');
    quit(c);
    if (list) {
      // .listing 存起來（--no-remove-listing 才留著），做成 index.html
      const rows = xf.rows || [], lf = { size: rows.reduce((s, l) => s + l.length + 2, 0), md5: md5Of(rows.join('\r\n')), kind: 'other', lines: rows };
      if (o.keepList && !spot.sink) homePut(st(), dev(), spot.key, lf);
      else out(`Removed ‘${locf}’.`);
      const html = wgetIndex(u.host, u.dir, rows), idx = uniq('index.html'), ip = h.hp(idx, h.cwd());
      const f = { size: html.join('\n').length + 1, md5: md5Of(html.join('\n')), kind: 'other', lines: html };
      homePut(st(), dev(), ip.key, f);
      out(`Wrote HTML-ized index to ‘${idx}’ [${f.size}].`);
    } else if (!stdout) {
      if (!spot.sink) homePut(st(), dev(), spot.key, xf.file);
    }
    if (xf.note && !app.ftpPubNoteTold) { app.ftpPubNoteTold = true; hint(xf.note); }
    env.commit();
    return undefined;
  }

  return { curl, wget };
}

const html = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/**
 * wget 的 ftp_index（src/ftp-ls.c）：把 LIST 的每一行做成 HTML 的目錄清單。
 * LIST 的一行：-rw-r--r--    1 ftp      ftp           587 Mar 18  2025 README（半年以內的寫時間：Jan 05 08:00）
 */
export function wgetIndex(host, dir, rows) {
  const where = `/${dir || ''}`.replace(/\/+$/, '') || '/';
  const head = `Index of ${where === '/' ? '/' : where} on ${host}:21`;
  const out = ['<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN">', '<html>', '<head>', `<title>${head}</title>`, '</head>', '<body>', `<h1>${head}</h1>`, '<hr>', '<pre>'];
  for (const r of rows) {
    const m = /^([dl-])\S+\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\w{3})\s+(\d+)\s+(\d{4}|\d\d:\d\d)\s+(.+)$/.exec(r);
    if (!m) continue;
    const [, kind, size, mon, day, yt, name0] = m;
    if (name0 === '.' || name0 === '..') continue;
    const name = kind === 'l' ? name0.split(' -> ')[0] : name0, isDir = kind === 'd';
    const year = /:/.test(yt) ? 2026 : +yt, time = /:/.test(yt) ? `${yt}  ` : '       ';
    const href = `ftp://${host}:21${where === '/' ? '' : where}/${encodeURI(name)}${isDir ? '/' : ''}`;
    out.push(`  ${year} ${mon} ${two(+day)} ${time}${isDir ? 'Directory   ' : kind === 'l' ? 'Link        ' : 'File        '}<a href="${href}">${html(name)}${isDir ? '/' : ''}</a> ${kind === '-' ? ` (${size} bytes)` : ''}`);
  }
  out.push('</pre>', '</body>', '</html>');
  return out;
}
