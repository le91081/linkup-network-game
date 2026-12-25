// 主機終端機的 wget：選項照 GNU Wget 1.21.4（Ubuntu 24.04，src/main.c 的 getopt_long），HTTP / HTTPS 的那一半照 src/http.c、retr.c、openssl.c。
// 伺服器回答的內容和 curl 是同一套（ui/term-curl.js）；這裡是 wget 自己的樣子 ——
//   --日期--  網址、Resolving 主機 (主機)... 位址、Connecting to 主機 (主機)|位址|:埠... connected.、HTTP request sent, awaiting response... 200 OK、
//   Length: 338 [text/html]、Saving to: ‘index.html’、進度列、‘index.html’ saved [338/338]；轉址是 Location: … [following] 接著抓下一個；
//   4xx / 5xx 是 ERROR 404: Not Found.（結束狀態 8）、連不上 4、憑證驗證不過 5。wget 的訊息都在 stderr，只有 -O - 的內容是 stdout。
// ftp:// 在 ui/term-ftpget.js（同一個 wget 指令，選項在這裡一起解析）
import { fmtIp } from '../engine/ip.js';
import { fmtIp6 } from '../engine/ip6.js';
import { CONN_ERR, closeFlow, connErrno, httpExchange, resolveAll, transact } from '../engine/sim.js';
import { transact6 } from '../engine/sim6.js';
import { connHangs, neighHangs } from '../engine/connjob.js';
import { tlsCheck, certSelf } from '../engine/web.js';
import { homeFiles, homePut } from '../engine/hostxfer.js';
import { md5Of } from '../engine/files.js';
import { plainStamp, SIM_EPOCH } from '../engine/ops.js';
import { parseUrl, loopServe, loopWhy, serverFor, replyFor, absLocation, ctrSpeaks, headLines, httpText } from './term-curl.js';
import { wgetBar, wgetHuman, wgetRate } from './term-ftpget.js';

export const WGET_UA = 'Wget/1.21.4';
export const WGET_USAGE = ['Usage: wget [OPTION]... [URL]...', '', "Try `wget --help' for more options."];
export const WGET_MAX_REDIRS = 20;

// ───────────────────────── 選項 ─────────────────────────

// 不用值的：短的、長的
const FLAG_S = { q: 'quiet', v: 'verbose', S: 'serverResponse', 4: 'v4', 6: 'v6', c: 'cont', N: 'timestamping', h: 'help', V: 'version', d: 'debug', k: 'convertLinks', r: 'recursive', x: 'forceDirs', p: 'pageReq', m: 'mirror' };
const FLAG_L = {
  '--quiet': 'quiet', '--verbose': 'verbose', '--no-verbose': 'noVerbose', '--server-response': 'serverResponse', '--spider': 'spider', '--no-check-certificate': 'insecure', '--check-certificate': 'checkCert',
  '--inet4-only': 'v4', '--inet6-only': 'v6', '--continue': 'cont', '--timestamping': 'timestamping', '--help': 'help', '--version': 'version', '--debug': 'debug', '--no-remove-listing': 'keepList',
  '--passive-ftp': 'passiveFtp', '--no-passive-ftp': 'activeFtp', '--no-proxy': 'noProxy', '--content-disposition': 'contentDisposition', '--convert-links': 'convertLinks', '--recursive': 'recursive',
  '--retry-connrefused': 'retryRefused', '--mirror': 'mirror', '--page-requisites': 'pageReq', '--force-directories': 'forceDirs', '--no-clobber': 'noClobber', '--show-progress': 'showProgress', '--no-hsts': 'noHsts',
};
// 要一個值的
const VAL_S = { O: 'out', t: 'tries', T: 'timeout', U: 'ua', P: 'prefix', o: 'logFile', a: 'appendLog', e: 'execute', i: 'inputFile', l: 'level', w: 'wait', A: 'accept', R: 'reject' };
const VAL_L = {
  '--output-document': 'out', '--tries': 'tries', '--timeout': 'timeout', '--connect-timeout': 'connTimeout', '--read-timeout': 'readTimeout', '--dns-timeout': 'dnsTimeout', '--user-agent': 'ua',
  '--header': 'header', '--method': 'method', '--post-data': 'postData', '--body-data': 'bodyData', '--max-redirect': 'maxRedirect', '--user': 'user', '--password': 'pass', '--http-user': 'user',
  '--http-password': 'pass', '--ftp-user': 'ftpUser', '--ftp-password': 'ftpPass', '--directory-prefix': 'prefix', '--output-file': 'logFile', '--append-output': 'appendLog', '--referer': 'referer',
  '--waitretry': 'waitretry', '--execute': 'execute', '--input-file': 'inputFile', '--level': 'level', '--wait': 'wait', '--limit-rate': 'limitRate', '--accept': 'accept', '--reject': 'reject', '--progress': 'progress',
};
// 認得、這個模擬沒有做的（照沒有這個選項執行，說一聲）
const UNMODELED = new Set(['timestamping', 'cont', 'debug', 'convertLinks', 'recursive', 'mirror', 'pageReq', 'forceDirs', 'prefix', 'logFile', 'appendLog', 'execute', 'inputFile', 'level', 'wait', 'limitRate', 'accept', 'reject', 'contentDisposition', 'noProxy']);
const NUMERIC = new Set(['tries', 'timeout', 'connTimeout', 'readTimeout', 'dnsTimeout', 'maxRedirect', 'waitretry']);

/**
 * wget 的參數（不含 wget 本身）：回傳 { o, urls, err（照 wget 印的錯誤，後面接 Usage，結束狀態 2）, skipped（認得、沒有做的選項） }。
 * 短選項可以合在一起（-qO-、-qO 檔名）；長選項的值可以用 = 也可以分開寫（--header="X: 1"、--header "X: 1"）
 */
export function parseWget(args) {
  const o = { headers: [] }, urls = [], skipped = [];
  const bad = (m) => ({ o, urls, skipped, err: [m, ...WGET_USAGE] });
  const set = (key, v, name) => {
    if (NUMERIC.has(key) && !/^(\d+(\.\d+)?|inf)$/i.test(v)) return `wget: ${name}: Invalid number ‘${v}’.`;
    if (key === 'header') o.headers.push(v); else o[key] = v;
    if (UNMODELED.has(key) && !skipped.includes(name)) skipped.push(name);
    return '';
  };
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === '--') { urls.push(...args.slice(k + 1)); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('='), name = eq > 0 ? a.slice(0, eq) : a, val = eq > 0 ? a.slice(eq + 1) : null;
      if (FLAG_L[name]) {
        if (val != null) return bad(`wget: option '${name}' doesn't allow an argument`);
        o[FLAG_L[name]] = true;
        if (UNMODELED.has(FLAG_L[name]) && !skipped.includes(name)) skipped.push(name);
        continue;
      }
      if (VAL_L[name]) {
        const v = val != null ? val : k + 1 < args.length ? args[++k] : null;
        if (v == null) return bad(`wget: option '${name}' requires an argument`);
        const e = set(VAL_L[name], v, name);
        if (e) return { o, urls, skipped, err: [e] };
        continue;
      }
      return bad(`wget: unrecognized option '${a}'`);
    }
    if (a === '-nv') { o.noVerbose = true; continue; }
    if (a.startsWith('-') && a.length > 1) {
      for (let i = 1; i < a.length; i++) {
        const ch = a[i];
        if (VAL_S[ch]) {
          const v = a.slice(i + 1) || (k + 1 < args.length ? args[++k] : null);
          if (v == null) return bad(`wget: option requires an argument -- '${ch}'`);
          const e = set(VAL_S[ch], v, '-' + ch);
          if (e) return { o, urls, skipped, err: [e] };
          break;
        }
        if (!FLAG_S[ch]) return bad(`wget: invalid option -- '${ch}'`);
        o[FLAG_S[ch]] = true;
        if (UNMODELED.has(FLAG_S[ch]) && !skipped.includes('-' + ch)) skipped.push('-' + ch);
      }
      continue;
    }
    urls.push(a);
  }
  if (!urls.length && !o.help && !o.version) return { o, urls, skipped, err: ['wget: missing URL', ...WGET_USAGE] };
  return { o, urls, skipped, err: [] };
}

export const WGET_VERSION = [
  'GNU Wget 1.21.4 built on linux-gnu.', '', '-cares +digest -gpgme +https +ipv6 +iri +large-file -metalink +nls ', '+ntlm +opie +psl +ssl/openssl ', '',
  'Wgetrc: ', '    /etc/wgetrc (system)', 'Locale: ', '    /usr/share/locale ', '',
  'Copyright (C) 2015 Free Software Foundation, Inc.', 'License GPLv3+: GNU GPL version 3 or later', '<http://www.gnu.org/licenses/gpl.html>.',
  'This is free software: you are free to change and redistribute it.', 'There is NO WARRANTY, to the extent permitted by law.', '',
  'Originally written by Hrvoje Niksic <hniksic@xemacs.org>.', 'Please send bug reports and questions to <bug-wget@gnu.org>.',
];
export const WGET_HELP = [
  'GNU Wget 1.21.4, a non-interactive network retriever.', 'Usage: wget [OPTION]... [URL]...', '', 'Mandatory arguments to long options are mandatory for short options too.', '',
  'Startup:', '  -V,  --version                   display the version of Wget and exit', '  -h,  --help                      print this help', '',
  'Logging and input file:', '  -q,  --quiet                     quiet (no output)', '  -v,  --verbose                   be verbose (this is the default)', '  -nv, --no-verbose                turn off verboseness, without being quiet', '',
  'Download:', '  -t,  --tries=NUMBER              set number of retries to NUMBER (0 unlimits)', '       --retry-connrefused         retry even if connection is refused', '  -O,  --output-document=FILE      write documents to FILE', '  -S,  --server-response           print server response',
  '       --spider                    don\'t download anything', '       --waitretry=SECONDS         wait 1..SECONDS between retries of a retrieval', '  -T,  --timeout=SECONDS           set all timeout values to SECONDS', '       --connect-timeout=SECS      set the connect timeout to SECS',
  '  -4,  --inet4-only                connect only to IPv4 addresses', '  -6,  --inet6-only                connect only to IPv6 addresses', '       --user=USER                 set both ftp and http user to USER',
  '       --password=PASS             set both ftp and http password to PASS', '', 'HTTP options:', '       --header=STRING             insert STRING among the headers',
  '       --max-redirect              maximum redirections allowed per page', '  -U,  --user-agent=AGENT          identify as AGENT instead of Wget/VERSION', '       --post-data=STRING          use the POST method; send STRING as the data',
  '       --method=HTTPMethod         use method "HTTPMethod" in the request', '', 'HTTPS (SSL/TLS) options:', '       --no-check-certificate      don\'t validate the server\'s certificate', '',
  'Mail bug reports and suggestions to <bug-wget@gnu.org>',
];

/** 存成什麼檔名：網址的最後一段（空的是 index.html），查詢字串也算在檔名裡 */
export function wgetName(path) {
  const q = path.indexOf('?'), p = q < 0 ? path : path.slice(0, q), seg = decodeURIComponent(p.split('/').pop() || '');
  return (seg || 'index.html') + (q < 0 ? '' : path.slice(q));
}

/**
 * wget 1.21.4 送出的要求（http.c 的 gethttp）：Referer、User-Agent、Accept、Accept-Encoding: identity（沒有 --compression）、Host（不是預設的埠才帶埠號，IPv6 加中括號）、
 * Connection: Keep-Alive；--post-data / --body-data 再帶 Content-Type 與 Content-Length；--header 最後加上去，名稱一樣的直接換掉原本那一個（request_set_user_header）。
 * -U "" 就不送 User-Agent。帳號密碼要等伺服器回 401 才送（這裡的伺服器都不要求），所以一開始沒有 Authorization
 */
export function wgetRequest(o, U, method) {
  const host = U.v6lit ? `[${U.host}]` : U.host, def = U.https ? 443 : 80, H = [];
  if (o.referer) H.push(['Referer', o.referer]);
  if (o.ua !== '') H.push(['User-Agent', o.ua != null ? o.ua : WGET_UA]);
  H.push(['Accept', '*/*'], ['Accept-Encoding', 'identity'], ['Host', host + (U.port !== def ? ':' + U.port : '')], ['Connection', 'Keep-Alive']);
  const body = o.postData ?? o.bodyData ?? null;
  if (body != null) H.push(['Content-Type', 'application/x-www-form-urlencoded'], ['Content-Length', String(new TextEncoder().encode(body).length)]);
  for (const h of o.headers || []) {
    const m = /^([^:\s]+):\s*(.*)$/.exec(h);
    if (!m) continue;
    const i = H.findIndex(([n]) => n.toLowerCase() === m[1].toLowerCase());
    if (i >= 0) H[i] = [m[1], m[2]]; else H.push([m[1], m[2]]);
  }
  return `${method} ${U.path} HTTP/1.1\r\n` + H.map(([n, v]) => `${n}: ${v}`).join('\r\n') + '\r\n\r\n' + (body ?? '');
}

/** 憑證驗證不過的原因（openssl.c 的 ssl_check_certificate）：curl 的訊息換成 wget 的那一句 */
export function wgetCertWhy(msg) {
  if (/expired/.test(msg)) return 'Issued certificate has expired.';
  if (/not yet valid/.test(msg)) return 'Issued certificate not yet valid.';
  if (/self-signed/.test(msg)) return 'Self-signed certificate encountered.';
  if (/revoked/.test(msg)) return 'certificate revoked';
  return 'Unable to locally verify the issuer\'s authority.';
}

// ───────────────────────── wget http(s):// ─────────────────────────

/**
 * env：terminal.js 給檔案傳輸工具的那一份（app, dev(), st, print, commit, waitConn, sleep（照模擬時鐘等）, amend（接在同一行後面印）, cols, unrHint, exit）；
 * h：{ hint, spend, hp, cwd, localSpot（存得下去嗎）, outText（-O - 的內容印在 stdout） }
 */
export function wgetHttpTool(env, h) {
  const { app, print, st } = env, { hint } = h;
  const dev = () => env.dev();

  /** 一個網址（跟著轉址一直抓到最後）。o 是 parseWget 的選項；被 Ctrl+C 打斷回傳 false */
  async function one(url0, o, line) {
    const quiet = !!o.quiet, nv = !!o.noVerbose && !o.verbose;
    const out = (t, c) => { if (!quiet && !nv) print(t, c); }; // 一般的訊息（LOG_VERBOSE）：-q、-nv 都不印
    const err = (t) => { if (!quiet) print(t, 'bad'); }; // 錯誤（LOG_NOTQUIET）：-nv 照印，-q 不印
    const now = () => { const t = plainStamp(st(), dev()); return `${t.date} ${t.time}`; };
    const title = `${dev().name}> ${line}`;
    const method = o.method ? o.method.toUpperCase() : o.spider ? 'HEAD' : o.postData != null || o.bodyData != null ? 'POST' : 'GET';
    const maxR = o.maxRedirect != null ? +o.maxRedirect : WGET_MAX_REDIRS;
    const fam = o.v4 ? 4 : o.v6 ? 6 : 0, secs = +o.connTimeout || +o.timeout || 0, by = o.connTimeout ? `--connect-timeout=${o.connTimeout}` : `--timeout=${o.timeout}`;
    // 再試（http.c 的 http_loop）：--tries 預設 20（0 或 inf 是一直試），第 n 次之前等 n−1 秒、最多 --waitretry 秒（預設 10）
    const tries = o.tries == null ? 20 : /^inf/i.test(o.tries) || +o.tries === 0 ? Infinity : Math.max(1, Math.floor(+o.tries));
    const wr = o.waitretry != null ? +o.waitretry : 10;
    let url = /^[a-z][a-z0-9+.-]*:\/\//i.test(url0) ? url0 : 'http://' + url0;
    let last = null; // 上一個連線（同一台主機、同一個埠：Reusing existing connection）
    // 明文的 HTTP：連線保持著（Connection: Keep-Alive），要求與回應是真的封包；換到別台主機、或 wget 結束的時候才關（FIN 接在送過的資料後面）
    const shut = (c) => { if (c) closeFlow(st(), c.cid, { from: dev().id, to: c.to, src: c.src, sport: c.sport, dst: c.dst, dport: c.dport, sent: c.sent, got: c.got }); };
    try {
    const seen = new Set(); // 查過的名稱（wget 有自己的 DNS 快取：再試、轉址到同一台都不會再印 Resolving）
    for (let hop = 0; ; hop++) {
      const U = parseUrl(url);
      if (U.err) { err(U.err === 1 ? `${url}: Unsupported scheme ‘${U.scheme}’.` : `${url}: Invalid host name.`); env.exit(1); return undefined; }
      const { host, port, https } = U, shownUrl = U.url;
      let x = null, res = null, ipShown = '', rep = null, conn = null, gone = false;
      for (let n = 1; ; n++) {
        if (n > 1 && (await env.sleep(Math.min(n - 1, wr))).aborted) return false;
        out(n > 1 ? `--${now()}--  (try:${String(n).padStart(2)})  ${shownUrl}` : `--${now()}--  ${shownUrl}`);
        // 這一次沒成功（連線逾時、讀不到回應）：還能再試印 Retrying.，試滿了印 Giving up.
        const again = () => {
          if (n >= tries) { out('Giving up.'); out(''); return false; }
          out('Retrying.'); out('');
          if (n === 1 && !quiet) hint(`wget 會再試：第 n 次之前等 n−1 秒（最多 ${wr} 秒，--waitretry），${tries === Infinity ? '一直試下去' : `一共試 ${tries} 次`}（--tries${o.tries == null ? '，預設 20' : ''}）。按 Ctrl+C 停止；-t 1 只試一次`);
          return true;
        };
        // ── 連線 ──
        const reuse = n === 1 && last && last.host === host && last.port === port && last.https === https;
        if (reuse) { out(`Reusing existing connection to ${U.v6lit ? `[${host}]` : host}:${port}.`); ({ x, res, ip: ipShown, conn } = last); last = null; }
        else {
          // 要連別台（或上一條已經關了）：之前保持著的那一條先關掉
          if (last) { shut(last.conn); last = null; }
          const c = await connect(U, { out, err, quiet, nv, title, fam, secs, by, seen, url: shownUrl, n, retryRefused: !!o.retryRefused });
          if (c === false) return false;
          if (c.fail) { if (c.retry && again()) continue; env.exit(c.code || 4); return undefined; }
          ({ x, res, ip: ipShown, conn } = c);
          // ── TLS ──（交握失敗、憑證驗證不過都不再試）
          if (https) {
            const t = tls(x, res, host, port, o, ipShown);
            if (t.fail) {
              for (const l of t.lines) err(l);
              if (t.why) hint(t.why);
              env.exit(t.code); return undefined;
            }
            for (const l of t.warn || []) err(l);
          }
        }
        // ── 要求與回應 ──
        const plain443 = !https && port === 443 && x.kind !== 'block' && x.kind !== 'ctr' && x.kind !== 'reset';
        rep = replyFor(x, { host: U.v6lit ? `[${host}]` : host, port, path: U.path, https, method, now: SIM_EPOCH + (st().clock || 0) * 1000, plain443, req: wgetRequest(o, U, method) });
        if (conn) {
          // 要求與回應真的送：回應比一個區段大才會卡在 PMTUD 黑洞；回的不是 HTTP 就只有要求，接著關掉
          const ex = httpExchange(st(), dev().id, { ...conn, at: { sent: conn.sent, got: conn.got }, open: !rep.fail, req: wgetRequest(o, U, method), rsp: rep.fail ? '' : httpText(rep, method) });
          if (!ex.ok) {
            closeFlow(st(), conn.cid);
            out('HTTP request sent, awaiting response... ');
            print('（卡住不動：wget 等回應最多 900 秒（--read-timeout）。按 Ctrl+C 中斷）', 'warn');
            print('^C', 'dim');
            hint((ex.phase === 'data' ? 'TCP 連線有建立起來（SYN、SYN-ACK、ACK 都很小），要求也送出去了，卡住的是伺服器回的、裝滿的資料封包：' : 'TCP 連線有建立起來，送出去的要求卻沒有到：') + ex.reason);
            env.exit(4); return undefined;
          }
          gone = ex.closed; // 伺服器說 Connection: close：下一個要求要重新連
          conn = gone ? null : { ...conn, sent: ex.sent, got: ex.got };
        }
        if (rep.fail && !rep.fail.h09) {
          // 連上了、讀不到回應（被重設、對方一個字都沒送就關掉）：這條連線關掉，再試的時候重新連
          const f = rep.fail, msg = f.code === 52 ? 'No data received.' : `Read error (${f.reset ? 'Connection reset by peer' : 'Connection timed out'}) in headers.`;
          if (nv) err(msg); else out(`HTTP request sent, awaiting response... ${msg}`);
          if (n === 1) hint(f.why);
          last = null;
          if (again()) continue;
          env.exit(4); return undefined;
        }
        break;
      }
      const status = (t) => out(`HTTP request sent, awaiting response... ${t}`);
      const k = { out, err, now, nv, quiet, method, url: shownUrl, status };
      if (rep.fail) return http09(rep, U, x, o, k);
      if (o.serverResponse) { status(''); for (const l of headLines(rep).slice(0, -1)) out('  ' + l); }
      else status(`${rep.code} ${rep.reason}`);
      last = gone ? null : { host, port, https, x, res, ip: ipShown, conn };
      // 轉址：Location 補成完整的網址，跟過去（--max-redirect）；再試的次數每個網址重新算
      if (rep.location && rep.code >= 300 && rep.code < 400) {
        const next = absLocation(rep.location, U);
        out(`Location: ${rep.location} [following]`);
        if (hop + 1 > maxR) { err(`${maxR} redirections exceeded.`); env.exit(8); return undefined; }
        url = next;
        continue;
      }
      return finish(rep, U, x, o, k);
    }
    } finally {
      // wget 結束（存好檔、出錯、Ctrl+C）：核心關掉還保持著的連線，用戶端先送 FIN
      if (last) shut(last.conn);
    }
  }

  /**
   * 查位址、照順序一個一個連（getaddrinfo 的順序：有全域 IPv6 的電腦 AAAA 在前），連不上的那個印 failed: 原因. 再換下一個。
   * k.n 是第幾次試（第二次起不再說明原因）。回傳 { x（誰回答）, res, ip（印出來的位址） }、{ fail, code, retry（這種失敗會再試） }，或 false（Ctrl+C）
   */
  async function connect(U, k) {
    const { host, port } = U, d = dev(), lit = U.v6lit || /^\d+\.\d+\.\d+\.\d+$/.test(host);
    const nameShown = `${host} (${host})`;
    // 被拒絕、沒有路由不再試（connect.c 的 retryable_socket_connect_error），加 --retry-connrefused 才會；逾時與其他的會
    const retryable = (e) => k.retryRefused || !['refused', 'netunreach', 'hostunreach'].includes(e);
    // 自己連自己：localhost 是 ::1 與 127.0.0.1
    if (/^(localhost|127\.\d+\.\d+\.\d+|::1)$/i.test(host)) {
      const L = loopServe(d, port), addrs = host === 'localhost' ? (k.fam === 4 ? ['127.0.0.1'] : k.fam === 6 ? ['::1'] : ['::1', '127.0.0.1']) : [host];
      if (host === 'localhost' && !k.seen.has(host)) k.out(`Resolving ${nameShown}... ${addrs.join(', ')}`);
      k.seen.add(host);
      for (let i = 0; i < addrs.length; i++) {
        const a = addrs[i], v6 = a.includes(':'), conning = host === 'localhost' ? `Connecting to ${nameShown}|${a}|:${port}... ` : `Connecting to ${v6 ? `[${a}]` : a}:${port}... `;
        if (v6 ? L.up6 : L.up4) { k.out(conning + 'connected.'); return { x: L.x, res: { ok: true, hops: [] }, ip: a }; }
        k.err(`${k.nv ? '' : conning}failed: Connection refused.`);
      }
      if (k.n === 1) hint(loopWhy(L, port, host));
      return { fail: true, code: 4, retry: retryable('refused') };
    }
    const r0 = resolveAll(st(), d.id, host, k.fam);
    if (!lit) {
      if (!r0.ok) { k.out(`Resolving ${nameShown}... failed: ${r0.nodata ? 'No address associated with hostname' : r0.servfail || r0.refused || r0.noServer ? 'Temporary failure in name resolution' : 'Name or service not known'}.`); k.err(`wget: unable to resolve host address ‘${host}’`); hint(r0.reason); return { fail: true, code: 4 }; }
      if (!k.seen.has(host)) k.out(`Resolving ${nameShown}... ${r0.addrs.slice(0, 3).map((a) => (a.v6 ? fmtIp6(a.ip) : fmtIp(a.ip))).join(', ')}${r0.addrs.length > 3 ? ', ...' : ''}`);
      k.seen.add(host);
    }
    for (let i = 0; i < r0.addrs.length; i++) {
      const a = r0.addrs[i], v6 = a.v6, shown = v6 ? fmtIp6(a.ip) : fmtIp(a.ip), lastAddr = i === r0.addrs.length - 1;
      const conning = lit ? `Connecting to ${v6 ? `[${shown}]` : shown}:${port}... ` : `Connecting to ${nameShown}|${shown}|:${port}... `;
      // 明文的 HTTP：連線建立之後先不關（keep），要求與回應之後才送（httpExchange）
      const cid = U.https ? null : 'c' + (st().dyn.cseq = (st().dyn.cseq || 0) + 1), kp = cid ? { keep: cid } : {};
      const spec = v6 ? { proto: 'tcp', dport: port, ...kp } : { proto: 'tcp', dst: a.ip, dport: port, ...(lit ? {} : { host }), ...kp };
      let res = v6 ? transact6(st(), d.id, a.ip, spec) : transact(st(), d.id, spec);
      app.showTrace(k.title, [...(i || k.n > 1 ? [] : r0.log), ...res.log], [...(i || k.n > 1 ? [] : r0.hops), ...res.hops], res);
      // connect() 卡住：真的 wget 停在「Connecting to …... 」這一行，有了結果才接著印 connected. / failed: …
      const hang = !k.quiet && !k.nv && (connHangs(res, d.id, v6) || neighHangs(res, d.id));
      if (hang) print(conning, '');
      const w = await env.waitConn(res, { v6, dst: v6 ? a.ip : undefined, spec, timeout: k.secs, by: k.by, opt: `wget --connect-timeout=3 ${k.url}`, title: k.title, quiet: k.n > 1, tail: hang ? conning : undefined });
      if (w.aborted) return false;
      res = w.res;
      const say = (t, bad) => {
        if (hang) env.amend(conning, conning + t, bad ? 'bad' : '');
        else if (bad) k.err(`${k.nv ? '' : conning}${t}`);
        else k.out(conning + t);
      };
      // FortiGate 的網頁過濾：HTTP 收到封鎖頁；HTTPS（沒有解密）連線被重設
      if (!res.ok && res.wfBlock) {
        say('connected.');
        if (!res.wfBlock.http) { k.err('Unable to establish SSL connection.'); hint(res.reason); return { fail: true, code: 4 }; }
        hint(res.reason);
        return { x: { kind: 'block', reason: res.reason, cat: res.wfBlock.cat }, res, ip: shown };
      }
      if (!res.ok && res.phase === 'data') {
        say('connected.');
        k.out('HTTP request sent, awaiting response... ');
        print('（卡住不動：wget 等回應最多 900 秒（--read-timeout）。按 Ctrl+C 中斷）', 'warn');
        print('^C', 'dim');
        hint('TCP 連線有建立起來（SYN、SYN-ACK、ACK 都很小），卡住的是後面裝滿的資料封包：' + res.reason);
        return { fail: true, code: 4 };
      }
      if (res.ok) {
        say('connected.');
        const conn = cid ? { cid, to: res.responder, src: res.srcIp, sport: res.sport, dst: a.ip, dport: port, clamp: res.clamp, mss6: res.mss6, sent: 0, got: 0 } : null;
        return { x: serverFor(st(), res, port, v6 ? 0 : a.ip, host), res, ip: shown, conn };
      }
      const e = connErrno(res, d.id, v6);
      say(`failed: ${CONN_ERR[e] || CONN_ERR.timeout}.`, true);
      if (!v6 && k.n === 1) env.unrHint(res);
      if (!lastAddr) continue;
      if (k.n === 1) hint(w.note || res.reason);
      return { fail: true, code: 4, retry: retryable(e) };
    }
    return { fail: true, code: 4 };
  }

  /** TLS 交握與憑證：回傳 {}（過了）、{ warn }（--no-check-certificate 照樣連）或 { fail, lines, why, code } */
  function tls(x, res, host, port, o, ip) {
    const sp = x.kind === 'ctr' ? ctrSpeaks(x.image) : 'http';
    if (x.kind === 'ctr' && sp !== 'https') {
      // 對方不講 TLS：nginx 回的明文錯誤頁、MySQL 的問候封包都不是 TLS 的格式；PostgreSQL 直接關掉
      return { fail: true, code: 4, lines: [...(sp === 'postgres' ? [] : ['OpenSSL: error:0A00010B:SSL routines::wrong version number']), 'Unable to establish SSL connection.'], why: `容器 ${x.image} 講的不是 TLS：${sp === 'http' ? '要用 http://' : '它根本不是網頁伺服器'}` };
    }
    if (x.kind === 'ctr') {
      const lines = [`${o.insecure ? 'WARNING' : 'ERROR'}: cannot verify ${host}'s certificate, issued by ‘CN=localhost,O=Portainer.io’:`, '  Self-signed certificate encountered.'];
      if (o.insecure) return { warn: lines };
      return { fail: true, code: 5, lines: [...lines, `To connect to ${host} insecurely, use \`--no-check-certificate'.`], why: 'Portainer 第一次啟動時自己產生的憑證（自己簽的）：測試用 --no-check-certificate 略過，正式的做法是換成公司 CA 簽的憑證' };
    }
    if (x.kind === 'reset' || (x.kind === 'block' && !x.srv)) return {};
    // 80 是明文的 HTTP：TLS 的 Client Hello 換來 nginx 的 400 錯誤頁，不是 TLS 的格式
    if (port === 80) return { fail: true, code: 4, lines: ['OpenSSL: error:0A00010B:SSL routines::wrong version number', 'Unable to establish SSL connection.'], why: '80 是明文的 HTTP：要用 https:// 就連 443，或把網址改成 http://' };
    const srv = x.srv;
    if (!srv) return {};
    const t = tlsCheck(st(), dev(), srv, host, res.deep && st().devices[res.deep.dev], { aia: false, ip });
    if (t.ok) return {};
    if (t.code === 35) return { fail: true, code: 4, lines: ['Unable to establish SSL connection.'], why: t.why };
    const sev = o.insecure ? 'WARNING' : 'ERROR';
    const lines = /no alternative/.test(t.msg)
      ? [`${sev}: no certificate subject alternative name matches`, `\trequested host name ‘${host}’.`]
      : [`${sev}: cannot verify ${host}'s certificate, issued by ‘CN=${certSelf(t.cert) ? t.cert.cn : t.cert.issuer}’:`, `  ${wgetCertWhy(t.msg)}`];
    if (o.insecure) return { warn: lines };
    return { fail: true, code: 5, lines: [...lines, `To connect to ${host} insecurely, use \`--no-check-certificate'.`], why: t.why };
  }

  /** 回應好了：錯誤的狀態碼、--spider、存成檔案或印在 stdout */
  function finish(rep, U, x, o, k) {
    const ctype = ((rep.headers.find(([n]) => n.toLowerCase() === 'content-type') || [])[1] || '').split(';')[0].trim();
    const clen = rep.headers.find(([n]) => n.toLowerCase() === 'content-length'), size = clen ? +clen[1] : null;
    if (rep.code >= 400) {
      if (o.spider) { k.out('Remote file does not exist -- broken link!!!'); }
      else { if (k.nv) k.err(`${k.url}:`); k.err(`${k.now()} ERROR ${rep.code}: ${rep.reason}.`); }
      if (x.kind === 'block') hint(x.reason);
      else if (!k.quiet) hint(`伺服器回 ${rep.code} ${rep.reason}：wget 不存錯誤頁（curl 會照印），結束狀態是 8（伺服器回了錯誤）`);
      k.out('');
      env.exit(8); return undefined;
    }
    const lenText = size != null ? `${size}${size >= 1024 ? ` (${wgetHuman(size)})` : ''}` : 'unspecified';
    k.out(`Length: ${lenText}${ctype ? ` [${ctype}]` : ''}`);
    if (o.spider) {
      k.out(ctype === 'text/html' ? 'Remote file exists and could contain further links,' : 'Remote file exists.');
      if (ctype === 'text/html') k.out('but recursion is disabled -- not retrieving.');
      k.out('');
      env.exit(0);
      return undefined;
    }
    return save(rep.body, rep.bytes, size, U, o, k, x);
  }

  /** 對方不講 HTTP（MySQL、Redis）：wget 當成 HTTP/0.9，照樣把收到的位元組存下來 */
  function http09(rep, U, x, o, k) {
    k.status('200 No headers, assuming HTTP/0.9');
    k.out('Length: unspecified');
    const raw = rep.fail.h09 || { size: 0 };
    hint(rep.fail.why + '。wget 把它當成沒有標頭的 HTTP/0.9，收到的位元組照存');
    return save(raw.lines || null, raw.size, null, U, o, k, x);
  }

  /** 存檔（-O 檔名；沒寫就是網址的最後一段，已經有了存成 .1、.2…）或 -O - 印在 stdout */
  function save(body, bytes, size, U, o, k, x) {
    const stdout = o.out === '-';
    let name = o.out;
    if (!stdout && name == null) {
      const base = wgetName(U.path), files = homeFiles(dev());
      name = base;
      for (let n = 1; files[h.hp(name, h.cwd()).key]; n++) name = `${base}.${n}`;
    }
    const spot = stdout ? null : h.localSpot(name, 'wget');
    if (!stdout && !spot) { env.exit(3); return undefined; }
    k.out(`Saving to: ‘${stdout ? 'STDOUT' : name}’`);
    k.out('');
    const hops = 2, secs = 0.0002 + 0.00025 * hops + bytes / 11.5e6, rate = bytes / Math.max(secs, 0.0001);
    if (stdout) h.outText(body, bytes);
    k.out(wgetBar(stdout ? '-' : name, bytes, size, secs, rate, env.cols()), 'pre');
    k.out('');
    const tm = k.now(), got = size != null ? `${bytes}/${size}` : `${bytes}`;
    k.out(stdout ? `${tm} (${wgetRate(rate)}) - written to stdout [${got}]` : `${tm} (${wgetRate(rate)}) - ‘${name}’ saved [${got}]`);
    k.out('');
    if (k.nv && !k.quiet) print(`${tm} URL:${k.url} [${got}] -> "${stdout ? '-' : name}" [1]`);
    if (!stdout && !spot.sink) {
      const f = body ? { size: bytes, md5: md5Of(body.join('\n')), kind: 'other', lines: body } : { size: bytes, md5: md5Of(`bin:${bytes}:${U.url}`), kind: 'other' };
      homePut(st(), dev(), spot.key, f);
    }
    if (x && x.note && !o.quiet) print(x.note, 'hint');
    env.commit();
    env.exit(0);
    return undefined;
  }

  return { one };
}
