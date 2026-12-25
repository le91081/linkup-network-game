// 主機終端機的 curl（HTTP / HTTPS 那一半）：照 Ubuntu 24.04 的 curl 8.5.0 —— 選項的寫法與錯誤、伺服器回來的內容（狀態列、標頭、網頁本身）、
// -w 的變數、進度表的時機。連線本身（DNS、三向交握、逾時、憑證）在 ui/terminal.js 的 webCurl；ftp:// 在 ui/term-ftpget.js
import { CURL_HEAD, curlMeterLine } from './term-ftpget.js';
import { dockerDeliver, imagePorts, imageBase } from '../engine/docker.js';
import { FG_CATS, isBlockIp, rate, catName } from '../engine/utm.js';
import { INET_WIKI } from '../engine/ops.js';
import { isWikiHost } from '../engine/web.js';
import { parseIp, fmtIp } from '../engine/ip.js';
import { fmtIp6 } from '../engine/ip6.js';
import { wmfReply } from './wmf-web.js';

export const CURL_UA = 'curl/8.5.0';
export const CURL_TRY = "curl: try 'curl --help' or 'curl --manual' for more information";
/** 沒有 -L 也會跟著轉的上限（--max-redirs 的預設：curl 這支程式設的是 50） */
export const MAX_REDIRS = 50;

// 帶值的選項：短的可以黏著值（-ofile）或接下一個字；長的只能接下一個字（curl 不認得 --output=file）
const VAL_S = { o: 'out', w: 'writeOut', X: 'method', H: 'header', A: 'ua', d: 'data', e: 'referer', u: 'user', m: 'maxTime', b: 'cookie', c: 'cookieJar', D: 'dumpHeader', T: 'upload', F: 'form', r: 'range', x: 'proxy', C: 'continueAt', E: 'cert', K: 'config', P: 'ftpPort', Q: 'quote', t: 'telnetOpt', U: 'proxyUser', y: 'speedTime', Y: 'speedLimit', z: 'timeCond' };
const VAL_L = {
  '--output': 'out', '--write-out': 'writeOut', '--request': 'method', '--header': 'header', '--user-agent': 'ua', '--data': 'data', '--data-raw': 'data', '--data-binary': 'data', '--data-ascii': 'data',
  '--data-urlencode': 'dataUrl', '--referer': 'referer', '--user': 'user', '--max-time': 'maxTime', '--connect-timeout': 'connTime', '--max-redirs': 'maxRedirs', '--cookie': 'cookie', '--cookie-jar': 'cookieJar',
  '--dump-header': 'dumpHeader', '--upload-file': 'upload', '--form': 'form', '--range': 'range', '--proxy': 'proxy', '--resolve': 'resolve', '--cacert': 'cacert', '--retry': 'retry', '--interface': 'iface',
  '--dns-servers': 'dnsServers', '--retry-delay': 'retryDelay', '--retry-max-time': 'retryMaxTime', '--continue-at': 'continueAt', '--cert': 'cert', '--key': 'key', '--config': 'config', '--limit-rate': 'limitRate', '--output-dir': 'outDir',
};
const FLAG_S = { s: 'silent', S: 'showErr', f: 'fail', L: 'follow', i: 'include', I: 'head', v: 'verbose', k: 'insecure', O: 'remoteName', 4: 'v4', 6: 'v6', G: 'get', '#': 'bar', N: 'noBuffer', g: 'globoff', q: 'noRc', n: 'netrc', l: 'listOnly', R: 'remoteTime', j: 'junkSession', J: 'remoteHeaderName', Z: 'parallel', 0: 'http10', 1: 'tlsv1', 2: 'sslv2', 3: 'sslv3', a: 'append', B: 'ascii', p: 'proxyTunnel', M: 'manual', h: 'help', V: 'version' };
const FLAG_L = {
  '--silent': 'silent', '--show-error': 'showErr', '--fail': 'fail', '--fail-with-body': 'failBody', '--location': 'follow', '--location-trusted': 'follow', '--include': 'include', '--head': 'head',
  '--verbose': 'verbose', '--insecure': 'insecure', '--remote-name': 'remoteName', '--ipv4': 'v4', '--ipv6': 'v6', '--get': 'get', '--progress-bar': 'bar', '--compressed': 'compressed', '--http1.1': 'http11',
  '--http2': 'http2', '--no-progress-meter': 'noMeter', '--globoff': 'globoff', '--no-buffer': 'noBuffer', '--help': 'help', '--version': 'version', '--manual': 'manual', '--remote-header-name': 'remoteHeaderName',
  '--retry-connrefused': 'retryConnrefused', '--retry-all-errors': 'retryAll', '--fail-early': 'failEarly', '--no-keepalive': 'noKeepalive', '--tcp-nodelay': 'tcpNodelay', '--create-dirs': 'createDirs', '--remote-time': 'remoteTime', '--parallel': 'parallel',
};
/** 這個模擬沒有做的選項：認得、照樣執行，告訴使用者被略過了 */
const UNMODELED = new Set(['cookie', 'cookieJar', 'dumpHeader', 'upload', 'form', 'range', 'proxy', 'continueAt', 'cert', 'key', 'config', 'ftpPort', 'quote', 'telnetOpt', 'proxyUser', 'speedTime', 'speedLimit', 'timeCond', 'resolve', 'cacert', 'iface', 'dnsServers', 'limitRate', 'outDir', 'netrc', 'listOnly', 'remoteTime', 'junkSession', 'remoteHeaderName', 'parallel', 'http10', 'tlsv1', 'sslv2', 'sslv3', 'append', 'ascii', 'proxyTunnel', 'http2', 'createDirs']);
const NUMERIC = new Set(['maxTime', 'connTime', 'maxRedirs', 'retry', 'retryDelay', 'retryMaxTime', 'speedTime', 'speedLimit']);
/** curl 用 str2unum 讀的（只收整數）：--retry 1.5 也是 expected a proper numerical parameter */
const INTEGER = new Set(['retry', 'retryDelay', 'retryMaxTime']);

/**
 * curl 8.5.0 的 voutf（tool_msgs.c）：前綴（Warning: 、Note: 、curl: ）加上訊息；超過 79 - 前綴長度就從那個位置往回找空白折行
 * （空白留在行尾），每一行都再印一次前綴
 */
export function voutf(prefix, msg) {
  const width = 79 - prefix.length, out = [];
  let s = String(msg ?? '');
  while (s.length > 0) {
    if (s.length > width) {
      let cut = width - 1;
      while (cut && !/[ \t]/.test(s[cut])) cut--;
      if (!cut) cut = width - 1;
      out.push(prefix + s.slice(0, cut + 1));
      s = s.slice(cut + 1);
    } else { out.push(prefix + s); s = ''; }
  }
  return out;
}

/** --retry 的等待（毫秒，tool_main.h）：第一次 1 秒，之後加倍到 10 分鐘為止；--retry-delay 是固定的秒數、不加倍 */
export const RETRY_SLEEP_DEFAULT = 1000, RETRY_SLEEP_MAX = 600000;
/**
 * 這次的結果要不要再試（post_per_transfer）：回傳 m[] 的那一句（': timeout' …）或 null。
 * code 是 curl 的結束狀態（0 是成功），last = { http（狀態碼）, errno（連不上的原因：refused …）, ftp（FTP 的回應碼） }，scheme 是 http / https / ftp
 */
export function retryWhy(code, last, o, scheme) {
  let why = null;
  // CURLE_OPERATION_TIMEDOUT（28）、COULDNT_RESOLVE_HOST（6）、COULDNT_RESOLVE_PROXY（5）、FTP_ACCEPT_TIMEOUT（12）：一律當成逾時再試
  if ([28, 6, 5, 12].includes(code)) why = ': timeout';
  else if (o.retryConnrefused && code === 7) { if (last.errno === 'refused') why = ': connection refused'; }
  else if ((code === 0 || ((o.fail || o.failBody) && code === 22)) && /^https?$/.test(scheme) && [408, 429, 500, 502, 503, 504].includes(last.http)) why = ': HTTP error';
  else if (code && /^ftps?$/.test(scheme) && Math.floor((last.ftp || 0) / 100) === 4) why = ': FTP error';
  if (code && !why && o.retryAll) why = '(retrying all errors)';
  return why;
}

/**
 * curl 的參數（不含 curl 本身）：回傳 { o, urls, err（照 curl 印的錯誤，結束狀態 2）, skipped（認得、沒有做的選項）, secs / by（連線的期限） }。
 * o：silent showErr fail failBody follow include head verbose insecure remoteName v4 v6 get bar noMeter compressed help version
 *    out writeOut method ua referer user maxRedirs headers[] data[]
 */
export function parseCurl(args) {
  const o = { headers: [], data: [] }, urls = [], skipped = [];
  const bad = (...m) => ({ err: [...m, CURL_TRY], o, urls, skipped });
  const setVal = (key, v, name) => {
    if (NUMERIC.has(key) && !(INTEGER.has(key) ? /^\d+$/ : /^\d+(\.\d+)?$/).test(v)) return `curl: option ${name}: expected a proper numerical parameter`;
    if (key === 'header') o.headers.push(v);
    else if (key === 'data' || key === 'dataUrl') o.data.push(key === 'dataUrl' ? encodeURIComponent(v).replace(/%3D/i, '=') : v);
    else o[key] = v;
    if (UNMODELED.has(key) && !skipped.includes(name)) skipped.push(name);
    return '';
  };
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a.startsWith('--')) {
      if (FLAG_L[a]) { o[FLAG_L[a]] = true; if (UNMODELED.has(FLAG_L[a]) && !skipped.includes(a)) skipped.push(a); continue; }
      if (a.startsWith('--no-') && FLAG_L['--' + a.slice(5)]) { o[FLAG_L['--' + a.slice(5)]] = false; continue; }
      if (VAL_L[a]) {
        if (k + 1 >= args.length) return bad(`curl: option ${a}: requires parameter`);
        const e = setVal(VAL_L[a], args[++k], a);
        if (e) return bad(e);
        continue;
      }
      return bad(`curl: option ${a}: is unknown`);
    }
    if (a.startsWith('-') && a.length > 1) {
      for (let i = 1; i < a.length; i++) {
        const ch = a[i];
        if (VAL_S[ch]) {
          const v = a.slice(i + 1) || (k + 1 < args.length ? args[++k] : null);
          if (v == null) return bad(`curl: option -${ch}: requires parameter`);
          const e = setVal(VAL_S[ch], v, '-' + ch);
          if (e) return bad(e);
          break;
        }
        if (!FLAG_S[ch]) return bad(`curl: option -${a.slice(i)}: is unknown`);
        o[FLAG_S[ch]] = true;
        if (UNMODELED.has(FLAG_S[ch]) && !skipped.includes('-' + ch)) skipped.push('-' + ch);
      }
      continue;
    }
    urls.push(a);
  }
  const ct = +o.connTime || 0, mt = +o.maxTime || 0, secs = ct && mt ? Math.min(ct, mt) : ct || mt;
  const by = ct && secs === ct ? `--connect-timeout ${o.connTime}` : `--max-time ${o.maxTime}`;
  if (!urls.length && !o.help && !o.version && !o.manual) return { ...bad('curl: no URL specified!'), secs, by };
  return { o, urls, err: [], skipped, secs, by };
}

/** 網址拆開：scheme、主機（IPv6 去掉中括號）、埠、路徑（含查詢字串）。沒寫 scheme 的是 HTTP；看不懂的 scheme 是 (1) */
export function parseUrl(u) {
  const m = String(u).match(/^([a-z][a-z0-9+.-]*):\/\//i);
  const scheme = m ? m[1].toLowerCase() : 'http';
  if (m && scheme !== 'http' && scheme !== 'https') return { err: 1, msg: `Protocol "${m[1]}" not supported`, scheme };
  const rest = m ? u.slice(m[0].length) : u;
  const slash = rest.search(/[/?#]/), hostPort = slash < 0 ? rest : rest.slice(0, slash);
  let path = slash < 0 ? '/' : rest.slice(slash);
  if (path.startsWith('?')) path = '/' + path;
  path = path.replace(/#.*$/, '') || '/';
  const auth = hostPort.lastIndexOf('@'), hp = auth >= 0 ? hostPort.slice(auth + 1) : hostPort;
  let host = hp, port = scheme === 'https' ? 443 : 80;
  const b6 = hp.match(/^\[([^\]]+)\](?::(\d*))?$/);
  if (b6) { host = b6[1]; if (b6[2]) port = +b6[2]; } else {
    const pm = hp.match(/^(.*):(\d*)$/);
    if (pm && !pm[1].includes(':')) { host = pm[1]; if (pm[2]) port = +pm[2]; }
  }
  if (!host) return { err: 3, msg: `URL rejected: No host part in the URL`, scheme };
  if (port > 65535) return { err: 3, msg: 'URL rejected: Port number was not a decimal number between 0 and 65535', scheme };
  return { scheme, https: scheme === 'https', host: host.toLowerCase(), v6lit: !!b6, port, path, url: `${scheme}://${b6 ? `[${host}]` : host}${(scheme === 'https' ? port !== 443 : port !== 80) ? ':' + port : ''}${path}` };
}

// ───────────────────────── 伺服器回來的內容 ─────────────────────────

const REASON = { 200: 'OK', 201: 'Created', 204: 'No Content', 301: 'Moved Permanently', 302: 'Found', 304: 'Not Modified', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Not Allowed', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Temporarily Unavailable', 504: 'Gateway Time-out' };
const APACHE_REASON = { ...REASON, 405: 'Method Not Allowed', 503: 'Service Unavailable', 504: 'Gateway Timeout' };
const APACHE_TEXT = {
  301: (x) => [`<p>The document has moved <a href="${x.location}">here</a>.</p>`],
  403: () => ["<p>You don't have permission to access this resource.</p>"],
  404: () => ['<p>The requested URL was not found on this server.</p>'],
  405: (x) => [`<p>The requested method ${x.method} is not allowed for this URL.</p>`],
  500: () => ['<p>The server encountered an internal error or', 'misconfiguration and was unable to complete', 'your request.</p>'],
  503: () => ['<p>The server is temporarily unable to service your', 'request due to maintenance downtime or capacity', 'problems. Please try again later.</p>'],
};

/** 伺服器軟體：{ name（Server 標頭）, fam: 'nginx' | 'apache' | 'edge' } */
export function serverSoft(x) {
  if (x.kind === 'internet') return { name: 'ECAcc (sec/96EE)', fam: 'edge' };
  if (x.kind === 'docker') return { name: 'nginx/1.27.3', fam: 'nginx' };
  const s = String(x.server || '');
  if (/apache/i.test(s)) return { name: s.includes('/') ? s : 'Apache/2.4.58 (Ubuntu)', fam: 'apache' };
  if (s && !/nginx/i.test(s)) return { name: s, fam: 'nginx' };
  return { name: s.includes('/') ? s : 'nginx/1.24.0 (Ubuntu)', fam: 'nginx' };
}

/** 錯誤頁（301、404、500…）：nginx 與 Apache 2.4 預設的那一頁 */
function errorPage(soft, code, x) {
  const reason = (soft.fam === 'apache' ? APACHE_REASON : REASON)[code] || '';
  if (soft.fam === 'apache') {
    return ['<!DOCTYPE HTML PUBLIC "-//IETF//DTD HTML 2.0//EN">', '<html><head>', `<title>${code} ${reason}</title>`, '</head><body>', `<h1>${code === 301 ? 'Moved Permanently' : reason}</h1>`,
      ...(APACHE_TEXT[code] || (() => []))(x), '<hr>', `<address>${soft.name} Server at ${x.host} Port ${x.port}</address>`, '</body></html>'];
  }
  return ['<html>', `<head><title>${code} ${reason}</title></head>`, '<body>', `<center><h1>${code} ${reason}</h1></center>`, `<hr><center>${soft.fam === 'edge' ? 'ECAcc' : soft.name}</center>`, '</body>', '</html>'];
}

/** 首頁：網際網路上的範例網站、Docker 的 nginx 預設首頁、關卡裡的網站（標題用 d.web.title） */
function indexPage(x) {
  if (x.kind === 'internet') {
    return ['<!doctype html>', '<html>', '<head>', '    <title>Example Domain</title>', '    <meta charset="utf-8" />', '    <meta name="viewport" content="width=device-width, initial-scale=1" />', '</head>', '', '<body>', '<div>',
      '    <h1>Example Domain</h1>', '    <p>Reserved for documentation (RFC 2606): safe to use in examples without asking anyone.</p>', '</div>', '</body>', '</html>'];
  }
  if (x.kind === 'docker') {
    return ['<!DOCTYPE html>', '<html>', '<head>', '<title>Welcome to nginx!</title>', '</head>', '<body>', '<h1>Welcome to nginx!</h1>', '<p>The nginx web server in this container is up and serving its default page.</p>', '</body>', '</html>'];
  }
  return ['<!DOCTYPE html>', '<html lang="zh-Hant">', '<head>', '<meta charset="utf-8">', `<title>${x.title}</title>`, '</head>', '<body>', `<h1>${x.title}</h1>`, `<p>${x.name}</p>`, '</body>', '</html>'];
}

/** 網際網路上的主機放的檔案（關卡用 hosts[].zeroday.file 標示）：ZIP 的開頭是 PK，內容是壓縮過的 */
const zipBody = (name) => { let h = 7, s = `PK\u0003\u0004\u0014${name.replace(/\.zip$/, '.exe')}`; while (s.length < 2300) { h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) + s.length | 0; s += String.fromCharCode(33 + ((h >>> 5) % 94)); } return [s + `PK\u0005\u0006${name}`]; };
const fileAt = (srv, host, path) => { const t = srv && srv.kind === 'internet' && srv.inet.hosts.find((o) => o.zeroday && (o.name === host || o.ip === host)); return t && decodeURIComponent(path.replace(/^\/|\?.*$/g, '')) === t.zeroday.file ? t.zeroday.file : null; };
const bytesOf = (lines) => lines.reduce((a, l) => a + new TextEncoder().encode(l).length + 1, 0);
export const httpDate = (ms) => new Date(ms).toUTCString();

/**
 * 伺服器對一個要求的回應。x = { kind: 'internet' | 'docker' | 'web', server, title, name, status（d.web.status）, redirect（HTTP 轉 HTTPS）,
 *   host, port, path, https, method, now（毫秒） }。回傳 { code, reason, headers: [[名稱, 值]], body: [行], location }
 */
export function httpReply(x) {
  const soft = serverSoft(x), method = (x.method || 'GET').toUpperCase(), path = x.path.replace(/\?.*$/, '');
  let code = 200, body = null, location = null, type = 'text/html';
  if (x.redirect && !x.https) { code = 301; location = `https://${x.host}${x.path}`; }
  else if (/^\/(health|healthz)\/?$/.test(path) && x.kind === 'web') { code = +x.status || 200; if (code === 200) { body = ['OK']; type = 'text/plain'; } }
  else if (x.file) { body = zipBody(x.file); type = 'application/zip'; }
  else if (path !== '/' && path !== '/index.html') code = 404;
  else if (method !== 'GET' && method !== 'HEAD') code = 405; // 靜態網頁：POST / PUT / DELETE 都不收
  else code = +x.status || 200;
  if (!body) body = code === 200 ? indexPage(x) : errorPage(soft, code, { ...x, location, method });
  const reason = (soft.fam === 'apache' ? APACHE_REASON : REASON)[code] || '';
  const len = bytesOf(body), headers = soft.fam === 'apache' ? [['Date', httpDate(x.now)], ['Server', soft.name]] : [['Server', soft.name], ['Date', httpDate(x.now)]];
  if (soft.fam === 'apache') {
    if (location) headers.push(['Location', location]);
    if (code === 200) headers.push(['Last-Modified', httpDate(x.now - 86400000 * 30)], ['ETag', `"${len.toString(16)}-60b8f1a2c3d40"`], ['Accept-Ranges', 'bytes']);
    headers.push(['Content-Length', String(len)], ['Content-Type', type + (code === 200 ? '' : '; charset=iso-8859-1')]);
  } else {
    headers.push(['Content-Type', type + (soft.fam === 'edge' ? '; charset=UTF-8' : '')], ['Content-Length', String(len)]);
    if (code === 200 && soft.fam === 'nginx') headers.push(['Last-Modified', httpDate(x.now - 86400000 * 30)]);
    headers.push(['Connection', 'keep-alive']);
    if (location) headers.push(['Location', location]);
    if (code === 200 && soft.fam === 'nginx') headers.push(['ETag', `"6744e2b1-${len.toString(16)}"`], ['Accept-Ranges', 'bytes']);
  }
  if (x.https && x.hsts) headers.push(['Strict-Transport-Security', 'max-age=31536000']);
  return { code, reason, headers, body, location, bytes: len, type, ...(x.file && code === 200 ? { binary: true } : {}) };
}

/** 回應的狀態列與標頭（-i / -I / -v 的「<」）：每一行；最後一行是空的 */
// HTTP/2 的狀態列是 curl 自己湊的（lib/http2.c 的 on_header：「HTTP/2 」、狀態碼、一個空白，沒有原因片語）
export const headLines = (r) => [r.proto === 'HTTP/2' ? `HTTP/2 ${r.code} ` : `${r.proto || 'HTTP/1.1'} ${r.code} ${r.reason}`.trim(), ...r.headers.map(([k, v]) => `${k}: ${v}`), ''];
/** 回應在線路上的樣子（封包裡的文字）：狀態列、標頭、空行（都是 CRLF），再接本體（HEAD 沒有本體） */
export const httpText = (r, method) => headLines(r).join('\r\n') + '\r\n' + (String(method).toUpperCase() === 'HEAD' ? '' : r.body.map((l) => l + '\n').join(''));

// ───────────────────────── Docker 容器裡的程式 ─────────────────────────

/** 容器裡的程式在那個埠講什麼協定：http、https（Portainer 的 9443）、或根本不是 HTTP（資料庫） */
export function ctrSpeaks(image) {
  const b = String(image || '').replace(/:[\w.-]+$/, '');
  if (b === 'portainer/portainer-ce') return 'https';
  if (b === 'mysql' || b === 'postgres' || b === 'redis') return b;
  return 'http';
}

// Go 的 net/http（Grafana、Portainer）每個回應都帶的安全標頭
const GO_SEC = [['X-Content-Type-Options', 'nosniff'], ['X-Frame-Options', 'deny'], ['X-Xss-Protection', '1; mode=block']];
const NGINX_INDEX = ['<!DOCTYPE html>', '<html>', '<head>', '<title>Welcome to nginx!</title>', '<style>', 'html { color-scheme: light dark; }', 'body { width: 35em; margin: 0 auto;', 'font-family: Tahoma, Verdana, Arial, sans-serif; }', '</style>', '</head>', '<body>',
  '<h1>Welcome to nginx!</h1>', '<p>If you see this page, the nginx web server is successfully installed and', 'working. Further configuration is required.</p>', '', '<p>For online documentation and support please refer to', '<a href="http://nginx.org/">nginx.org</a>.<br/>',
  'Commercial support is available at', '<a href="http://nginx.com/">nginx.com</a>.</p>', '', '<p><em>Thank you for using nginx.</em></p>', '</body>', '</html>'];

/**
 * 容器裡的程式收到一個 HTTP 要求。x = { image, path, method, https, host, port, now }。
 * 回傳 httpReply 的格式，或 { fail: { code, msg, v（-v 的那一行）, why } }：
 *   MySQL 一連上就先送自己的問候封包，curl 看到的第一行不是 HTTP（(1) Received HTTP/0.9 when not allowed）；
 *   Redis 把「GET / HTTP/1.1」當成 GET 指令回錯誤，看到「Host:」這一行就當成攻擊、關掉連線（同樣是 (1)）；
 *   PostgreSQL 把開頭的四個字元當成封包長度，太長了就直接關掉（(52) Empty reply from server）
 */
export function containerReply(x) {
  const sp = ctrSpeaks(x.image), b = String(x.image).replace(/:[\w.-]+$/, ''), path = x.path.replace(/\?.*$/, ''), method = (x.method || 'GET').toUpperCase();
  const date = ['Date', httpDate(x.now)];
  const done = (code, reason, headers, body, location = null) => ({ code, reason, headers, body, location, bytes: bytesOf(body) });
  // h09：對方實際送來的位元組（wget 當成 HTTP/0.9 照存）—— MySQL 是問候封包加上「Got packets out of order」的錯誤封包
  if (sp === 'mysql') return { fail: { code: 1, msg: 'Received HTTP/0.9 when not allowed', v: 'Received HTTP/0.9 when not allowed', why: 'MySQL 不講 HTTP：一連上它就先送自己的問候封包（版本、驗證方式），curl 看到的第一行不是「HTTP/1.1 …」', h09: { size: 115 } } };
  if (sp === 'redis') return { fail: { code: 1, msg: 'Received HTTP/0.9 when not allowed', v: 'Received HTTP/0.9 when not allowed', why: 'Redis 不講 HTTP：它把「GET / HTTP/1.1」當成 GET 指令，回了 -ERR wrong number of arguments；接著看到「Host:」這一行，認定是從網頁發起的攻擊，直接關掉連線', h09: { size: 50, lines: ["-ERR wrong number of arguments for 'get' command"] } } };
  if (sp === 'postgres') return { fail: { code: 52, msg: 'Empty reply from server', v: 'Empty reply from server', why: 'PostgreSQL 不講 HTTP：它把「GET 」這四個字元當成封包長度（1195725856），不合理就直接關掉連線（日誌裡是 invalid length of startup packet）' } };
  if (sp === 'https' && !x.https) {
    // Go 的 TLS 伺服器收到明文：回一個 HTTP/1.0 的 400 就關掉
    const body = ['Client sent an HTTP request to an HTTPS server.'];
    return { ...done(400, 'Bad Request', [], body), proto: 'HTTP/1.0' };
  }
  const len = (body) => ['Content-Length', String(bytesOf(body))];
  if (b === 'httpd') {
    // 官方的 httpd 映像檔：htdocs/index.html 只有一行
    if (path !== '/' && path !== '/index.html') {
      const body = ['<!DOCTYPE HTML PUBLIC "-//IETF//DTD HTML 2.0//EN">', '<html><head>', '<title>404 Not Found</title>', '</head><body>', '<h1>Not Found</h1>', '<p>The requested URL was not found on this server.</p>', '</body></html>'];
      return done(404, 'Not Found', [date, ['Server', 'Apache/2.4.62 (Unix)'], len(body), ['Content-Type', 'text/html; charset=iso-8859-1']], body);
    }
    const body = ['<html><body><h1>It works!</h1></body></html>'];
    return done(200, 'OK', [date, ['Server', 'Apache/2.4.62 (Unix)'], ['Last-Modified', 'Mon, 11 Jun 2007 18:53:14 GMT'], ['ETag', '"2d-432a5e4a73a80"'], ['Accept-Ranges', 'bytes'], len(body), ['Content-Type', 'text/html']], body);
  }
  if (b === 'grafana/grafana') {
    // 還沒登入：網頁都先轉到 /login；/api/health 不用登入（監控常拿它來檢查）；其他 API 是 401
    if (path === '/api/health') {
      const body = ['{', '  "commit": "b58701869e1a11b696010a6f28bd96b68a2cf0d0",', '  "database": "ok",', '  "version": "11.4.0"', '}'];
      return done(200, 'OK', [['Cache-Control', 'no-store'], ['Content-Type', 'application/json; charset=utf-8'], ...GO_SEC, date, len(body)], body);
    }
    if (path.startsWith('/api/')) {
      const body = ['{"message":"Unauthorized","messageId":"auth.unauthorized","statusCode":401,"traceID":""}'];
      return done(401, 'Unauthorized', [['Cache-Control', 'no-store'], ['Content-Type', 'application/json'], ...GO_SEC, date, len(body)], body);
    }
    // public/robots.txt（http_server.go 的 mapStatic）：不用登入
    if (path === '/robots.txt') {
      const body = ['User-agent: *', 'Disallow: /'];
      return done(200, 'OK', [['Accept-Ranges', 'bytes'], ['Cache-Control', 'public, max-age=3600'], len(body), ['Content-Type', 'text/plain; charset=utf-8'], ['Last-Modified', 'Thu, 05 Dec 2024 09:12:44 GMT'], ...GO_SEC, date], body);
    }
    if (path === '/login') {
      const body = ['<!DOCTYPE html>', '<html lang="en-US">', '  <head>', '    <meta charset="utf-8" />', '    <title>Grafana</title>', '    <base href="/" />', '  </head>', '  <body class="theme-dark app-grafana">', '    <div id="reactRoot"></div>', '  </body>', '</html>'];
      return done(200, 'OK', [['Cache-Control', 'no-store'], ['Content-Type', 'text/html; charset=UTF-8'], ...GO_SEC, date, ['Transfer-Encoding', 'chunked']], body);
    }
    const body = ['<a href="/login">Found</a>.', ''];
    return done(302, 'Found', [['Cache-Control', 'no-store'], ['Content-Type', 'text/html; charset=utf-8'], ['Location', '/login'], ...GO_SEC, date, len(body)], body, '/login');
  }
  if (b === 'portainer/portainer-ce') {
    const body = ['<!doctype html>', '<html lang="en" ng-app="portainer">', '  <head>', '    <meta charset="utf-8" />', '    <title>Portainer</title>', '  </head>', '  <body>', '    <div id="view" ui-view="content"></div>', '  </body>', '</html>'];
    return done(200, 'OK', [['Accept-Ranges', 'bytes'], ['Cache-Control', 'max-age=31536000'], len(body), ['Content-Type', 'text/html; charset=utf-8'], ['Last-Modified', 'Tue, 03 Dec 2024 02:11:38 GMT'], ...GO_SEC.filter(([k]) => k !== 'X-Frame-Options'), date], body);
  }
  // nginx（官方映像檔 1.27）：/usr/share/nginx/html 只有預設首頁
  const soft = { name: 'nginx/1.27.3', fam: 'nginx' };
  if (path !== '/' && path !== '/index.html') return httpReply({ kind: 'docker', host: x.host, port: x.port, path: x.path, https: x.https, method, now: x.now });
  if (method !== 'GET' && method !== 'HEAD') return httpReply({ kind: 'docker', host: x.host, port: x.port, path: x.path, https: x.https, method, now: x.now });
  const body = NGINX_INDEX, n = bytesOf(body);
  return done(200, 'OK', [['Server', soft.name], date, ['Content-Type', 'text/html'], ['Content-Length', String(n)], ['Last-Modified', 'Tue, 26 Nov 2024 15:55:00 GMT'], ['Connection', 'keep-alive'], ['ETag', `"6745ef54-${n.toString(16)}"`], ['Accept-Ranges', 'bytes']], body);
}

// ───────────────────────── 連上之後是誰回答（curl 與 wget 共用） ─────────────────────────

/** 那台設備的網站：網際網路上的範例網站、或關卡裡的網站伺服器（d.web） */
const webOf = (srv, host, wmf) => {
  const web = (srv && srv.web) || {};
  return { kind: srv && srv.kind === 'internet' ? 'internet' : 'web', server: web.server, title: web.title || (srv && srv.name) || host, name: (srv && srv.name) || host, status: web.status, redirect: web.redirect, srv, hsts: !!web.cert,
    ...(wmf ? { wmf } : {}) };
};

/**
 * 自己連自己（loopback）：Docker 發佈的埠由 docker-proxy 收下（它只聽 IPv4，docker ps 上是 0.0.0.0:埠），這台自己在聽的服務兩種位址都聽。
 * 回傳 { dk, up4, up6, x（連上之後誰回答：容器、被重設、自己的網站）, inner（容器裡有在聽、可是沒有發佈到主機的那個容器） }
 */
export function loopServe(dev, port) {
  const dk = dev.docker ? dockerDeliver(dev, { proto: 'tcp', dport: port, src: 0x7f000001 }, true) : null;
  const own = !dk && (dev.services || []).find((s) => s.proto === 'tcp' && +s.port === port);
  const up4 = !!((dk && (dk.ok || dk.reset)) || own), up6 = !!own;
  const x = dk && dk.reset ? { kind: 'reset', reason: dk.reason } : dk && dk.ok ? { kind: 'ctr', image: dk.ctr.image, note: `（${dk.text}）` } : own ? webOf(dev, 'localhost') : null;
  const inner = !up4 && dev.docker ? (dev.docker.containers || []).find((c) => c.state === 'running' && imagePorts(c.image).includes(port)) || null : null;
  return { dk, up4, up6, x, inner, bind: dk && dk.ctr ? ((dk.ctr.publish.find((p) => p.host === port) || {}).hostIp || '0.0.0.0') : '' };
}
/** loopback 連不上的說明（curl 與 wget 共用） */
export function loopWhy(L, port, host) {
  if (L.dk && host === '::1' && (L.dk.ok || L.dk.reset)) return `docker-proxy 只聽 IPv4（docker ps 上是 ${L.bind}:${port}），::1 連不到；改用 127.0.0.1 或 localhost（會再試 IPv4）`;
  if (L.dk) return L.dk.reason;
  if (L.inner) return `容器 ${L.inner.name}（${imageBase(L.inner.image)}）在容器裡聽 ${port}，但是沒有發佈到主機（docker ps 的 PORTS 沒有 …:${port}->）。要從主機連就 docker run -p ${port}:${port}`;
  return `這台自己沒有程式在聽 TCP/${port}（ss -ltn 看得到在聽哪些埠）`;
}

/** 從別台連進來、TCP 連上了：回答的是誰。Docker 主機發佈的埠是容器裡的程式；其他是那台的網站 */
export function serverFor(state, res, port, src, host) {
  const srv = state.devices[res.responder];
  const dk = srv && srv.docker ? dockerDeliver(srv, { proto: 'tcp', dport: port, src: src || 0 }) : null;
  if (dk && dk.ok) return { kind: 'ctr', image: dk.ctr.image };
  // DNS 過濾換成的封鎖頁面：回答的是 FortiGuard 的伺服器（TLS 的憑證也是它的，所以留著 srv）
  if (srv && srv.kind === 'internet' && isBlockIp(src)) { const cat = rate(state, host, null); return { kind: 'block', srv, cat, reason: `查到的位址是 FortiGuard 的封鎖頁面：FortiGate 的 DNS 過濾把 ${host} 的答案換掉了（${catName(cat)}）` }; }
  // 網際網路上的 Wikimedia（ui/wmf-web.js）：x-client-ip 是它看到的來源（中間有 NAT 的話是轉換後的）
  const wmf = srv && srv.kind === 'internet' && (src === parseIp(INET_WIKI.ip) || isWikiHost(host)) ? { seen: res.seenSrc ?? res.srcIp } : null;
  return webOf(srv, host, wmf);
}
/** 要求裡的一個標頭（名稱不分大小寫；沒有是 null） */
const reqHead = (req, name) => { for (const l of String(req || '').split(/\r?\n/).slice(1)) { const m = /^([^:\s]+):\s*(.*)$/.exec(l); if (m && m[1].toLowerCase() === name) return m[2]; } return null; };
/** curl -v 的「SSL connection using」：Wikimedia 照伺服器的順序挑 AES_128_GCM；最後一欄是伺服器簽章的種類（ECDSA 的憑證是 id-ecPublicKey） */
export const sslUsing = (x, cert) => `* SSL connection using TLSv1.3 / ${x && x.wmf ? 'TLS_AES_128_GCM_SHA256' : 'TLS_AES_256_GCM_SHA384'} / X25519 / ${cert && cert.key && cert.key.type === 'ec' ? 'id-ecPublicKey' : 'RSASSA-PSS'}`;
/** 回應之後連線還在不在：送了 connection: close（或回應本身要關）curl -v 印 Closing connection */
export const connLine = (rep, host) => (rep.close || rep.headers.some(([k, v]) => k.toLowerCase() === 'connection' && /close/i.test(v)) ? '* Closing connection' : `* Connection #0 to host ${host} left intact`);

/**
 * 送出要求之後的回應。x 是誰回答（serverFor / loopServe，或 { kind: 'block', cat }：FortiGate 的網頁過濾），
 * q = { host（Host 標頭寫的）, port, path, https, method, now, plain443（明文的 HTTP 送到 443） }
 */
export function replyFor(x, q) {
  if (x.kind === 'block') {
    const body = ['<html><body>', '<h1>Web Page Blocked!</h1>', `<p>The page you have requested has been blocked because the URL is categorized as ${FG_CATS[x.cat] || x.cat}.</p>`, '</body></html>'];
    return { code: 403, reason: 'Forbidden', headers: [['Content-Type', 'text/html'], ['Content-Length', String(bytesOf(body))], ['Connection', 'close']], body, location: null, bytes: bytesOf(body) };
  }
  if (x.wmf) {
    // Wikimedia 的 443 收到明文：HAProxy 什麼都不回就把連線關掉
    if (q.plain443) return { fail: { code: 52, msg: 'Empty reply from server', v: 'Empty reply from server', why: 'Wikimedia 的 443 是 TLS（HAProxy），收到明文的 HTTP 一個位元組都不回就關掉連線；網址要用 https://' } };
    const seen = x.wmf.seen, v6 = typeof seen === 'bigint';
    return wmfReply({ https: q.https, host: q.req != null ? reqHead(q.req, 'host') : q.host, path: q.path, method: q.method, ua: q.req != null ? reqHead(q.req, 'user-agent') : 'curl/8.5.0', now: q.now,
      client: v6 ? fmtIp6(seen) : seen != null ? fmtIp(seen >>> 0) : '', v6 });
  }
  if (q.plain443) {
    const soft = serverSoft(x), body = ['<html>', '<head><title>400 The plain HTTP request was sent to HTTPS port</title></head>', '<body>', '<center><h1>400 Bad Request</h1></center>', '<center>The plain HTTP request was sent to HTTPS port</center>', `<hr><center>${soft.name}</center>`, '</body>', '</html>'];
    return { code: 400, reason: 'Bad Request', headers: [['Server', soft.name], ['Date', httpDate(q.now)], ['Content-Type', 'text/html'], ['Content-Length', String(bytesOf(body))], ['Connection', 'close']], body, location: null, bytes: bytesOf(body) };
  }
  if (x.kind === 'ctr') return containerReply({ image: x.image, host: q.host, port: q.port, path: q.path, https: q.https, method: q.method, now: q.now });
  if (x.kind === 'reset') return { fail: { code: 56, msg: 'Recv failure: Connection reset by peer', v: 'Recv failure: Connection reset by peer', why: x.reason, reset: true } };
  return httpReply({ ...x, file: fileAt(x.srv, q.host, q.path), host: q.host, port: q.port, path: q.path, https: q.https, method: q.method, now: q.now });
}
/** 轉址的 Location 可以是相對的（Grafana 的 /login）：照目前的網址補成完整的 */
export function absLocation(loc, U) {
  if (!loc || /^\w+:\/\//.test(loc)) return loc;
  const host = U.v6lit ? `[${U.host}]` : U.host, def = U.https ? 443 : 80;
  return `${U.scheme}://${host}${U.port !== def ? ':' + U.port : ''}${loc.startsWith('/') ? '' : '/'}${loc}`;
}

// ───────────────────────── -w / --write-out ─────────────────────────

const TIME_VARS = ['time_namelookup', 'time_connect', 'time_appconnect', 'time_pretransfer', 'time_redirect', 'time_starttransfer', 'time_total'];
const fmtTime = (s) => { const us = Math.max(0, Math.round(s * 1e6)); return `${Math.floor(us / 1e6)}.${String(us % 1e6).padStart(6, '0')}`; };

/**
 * -w 的格式：%{變數}、%{header{名稱}}、%%、\n \r \t。v：這次傳輸的數值。回傳 { out: [行], err: [行] }（%{stderr} 之後寫到 stderr）。
 * 不認得的變數：curl: unknown --write-out variable: 'x'（印在 stderr，其他照常）
 */
export function writeOut(fmt, v) {
  let cur = '', toErr = false;
  const out = [], err = [], warn = [];
  const flush = (nl) => { (toErr ? err : out).push(cur); cur = ''; return nl; };
  const s = String(fmt);
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if (ch === '\\' && k + 1 < s.length && 'nrt\\'.includes(s[k + 1])) {
      const e = s[++k];
      if (e === 'n') flush();
      else if (e === 't') cur += '\t';
      else if (e === '\\') cur += '\\';
      continue;
    }
    if (ch === '%' && s[k + 1] === '%') { cur += '%'; k++; continue; }
    if (ch === '%' && s[k + 1] === '{') {
      const end = s.indexOf('}', k + 2);
      if (end < 0) { cur += ch; continue; }
      const name = s.slice(k + 2, end);
      if (name.startsWith('header{')) {
        // %{header{Content-Type}}：回應裡那個標頭的值（大小寫不拘），沒有就是空的
        const hn = name.slice(7).toLowerCase(), h = (v.headers || []).find(([n]) => n.toLowerCase() === hn);
        cur += h ? h[1] : '';
        k = s[end + 1] === '}' ? end + 1 : end;
        continue;
      }
      k = end;
      if (name === 'stderr') { if (cur) flush(); toErr = true; continue; }
      if (name === 'stdout') { if (cur) flush(); toErr = false; continue; }
      if (name === 'onerror') { if (!v.exitcode) break; continue; }
      if (TIME_VARS.includes(name)) { cur += fmtTime(v[name] || 0); continue; }
      if (name === 'http_code' || name === 'response_code' || name === 'http_connect') { cur += String(name === 'http_connect' ? 0 : v.code || 0).padStart(3, '0'); continue; }
      const map = {
        size_download: v.size_download || 0, size_upload: v.size_upload || 0, size_header: v.size_header || 0, size_request: v.size_request || 0,
        speed_download: Math.round(v.speed_download || 0), speed_upload: 0, remote_ip: v.remote_ip || '', remote_port: v.remote_port || 0, local_ip: v.local_ip || '', local_port: v.local_port || 0,
        url_effective: v.url_effective || '', url: v.url || '', content_type: v.content_type || '', num_redirects: v.num_redirects || 0, redirect_url: v.redirect_url || '', scheme: v.scheme || '',
        method: v.method || 'GET', exitcode: v.exitcode || 0, errormsg: v.errormsg || '', http_version: v.code ? v.httpv || '1.1' : '0', num_connects: v.code ? 1 : 0, num_headers: v.num_headers || 0,
        filename_effective: v.filename_effective || '', ssl_verify_result: 0, proxy_ssl_verify_result: 0, urlnum: 0, conn_id: 0, xfer_id: 0, num_certs: v.https ? 2 : 0, referer: v.referer || '',
        'url.scheme': v.scheme || '', 'url.host': v.host || '', 'url.port': String(v.remote_port || ''), 'url.path': v.path || '/',
      };
      if (name in map) { cur += String(map[name]); continue; }
      warn.push(`curl: unknown --write-out variable: '${name}'`);
      continue;
    }
    cur += ch;
  }
  // open：最後一行沒有換行（-w '%{http_code}'）
  const open = !!cur && !toErr;
  if (cur) flush();
  return { out, err: [...warn, ...err], open };
}

/** 進度表（stdout 不是終端機、又沒有 -s 的時候印在 stderr）：傳輸一開始先印兩行標頭（-# 的進度條沒有標頭） */
export const meterHead = (bar) => (bar ? [] : CURL_HEAD);
/** 進度表最後留下來的那一行：傳完是 100、還沒收到東西就失敗是 0；-# 傳完是一整條 # */
export function curlMeter(bytes, secs, bar, known = true) {
  if (bar) return known ? ['######################################################################## 100.0%'] : [];
  return [curlMeterLine(bytes, secs > 0 ? bytes / secs : bytes, secs, false, known)];
}

/** 憑證上的時間（OpenSSL 的 ASN1_TIME_print）：Jan  5 01:00:00 2026 GMT */
export function asn1Date(ms) {
  const d = new Date(ms), two = (n) => String(n).padStart(2, '0');
  return `${'JanFebMarAprMayJunJulAugSepOctNovDec'.substr(d.getUTCMonth() * 3, 3)} ${String(d.getUTCDate()).padStart(2, ' ')} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} ${d.getUTCFullYear()} GMT`;
}

export const CURL_VERSION = [
  'curl 8.5.0 (x86_64-pc-linux-gnu) libcurl/8.5.0 OpenSSL/3.0.13 zlib/1.3 brotli/1.1.0 zstd/1.5.5 libidn2/2.3.7 libpsl/0.21.2 (+libidn2/2.3.7) libssh/0.10.6/openssl/zlib nghttp2/1.59.0 librtmp/2.3 OpenLDAP/2.6.7',
  'Release-Date: 2023-12-06, security patched: 8.5.0-2ubuntu10.6',
  'Protocols: dict file ftp ftps gopher gophers http https imap imaps ldap ldaps mqtt pop3 pop3s rtmp rtsp scp sftp smb smbs smtp smtps telnet tftp',
  'Features: alt-svc AsynchDNS brotli GSS-API HSTS HTTP2 HTTPS-proxy IDN IPv6 Kerberos Largefile libz NTLM PSL SPNEGO SSL threadsafe TLS-SRP UnixSockets zstd',
];
export const CURL_HELP = [
  'Usage: curl [options...] <url>',
  ' -d, --data <data>           HTTP POST data',
  ' -f, --fail                  Fail fast with no output on HTTP errors',
  ' -h, --help <category>       Get help for commands',
  ' -i, --include               Include protocol response headers in the output',
  ' -o, --output <file>         Write to file instead of stdout',
  ' -O, --remote-name           Write output to a file named as the remote file',
  ' -s, --silent                Silent mode',
  ' -T, --upload-file <file>    Transfer local FILE to destination',
  ' -u, --user <user:password>  Server user and password',
  ' -A, --user-agent <name>     Send User-Agent <name> to server',
  ' -v, --verbose               Make the operation more talkative',
  ' -V, --version               Show version number and quit',
  '',
  'This is not the full help, this menu is stripped into categories.',
  'Use "--help category" to get an overview of all categories.',
  'For all options use the manual or "--help all".',
];
