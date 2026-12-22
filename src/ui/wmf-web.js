// Wikimedia 新加坡 eqsin 的邊緣節點（text-lb.eqsin.wikimedia.org，engine/ops.js 的 INET_WIKI）對 HTTP 的回答：
// 照 2026-12-23 用 curl、openssl s_client 真的問過的樣子（第 66 階段 (k14)）。
//   80：HAProxy，GET / HEAD 回 301 轉到 https://<Host><路徑>（沒有 Host 就是 https:///…），其他方法回 403（Insecure request forbidden），connection: close
//   443（HTTP/1.1；curl 的 HTTP/2 見 PLAN）：HAProxy 先檢查 —— Host 不是 www.wikipedia.org（沒有 Host、用 IP）回 400，
//     沒有 User-Agent 回 403（機器人政策）；首頁 / 是 ATS 快取的 200，POST 這些其他方法直接交給 MediaWiki（pass），
//     別的路徑是 MediaWiki 轉到 en.wikipedia.org 的 301（Apache 的 301 頁）
// 標頭一律小寫（HAProxy 2.x 送的就是這樣）、順序照真的；首頁的內容只放開頭幾行（真的是 12 萬位元組的入口頁）。
// 每次都會變的值（date、age、x-cache 的次數、cookie、x-request-id、co_id）照模擬時鐘與這個要求算出來。
// 看不懂的要求（不是「方法 路徑 版本」）HAProxy 自己回內建的 400（標頭是大寫開頭的那一套）。

/** HAProxy 內建的 400（http_err_msgs）：兩個埠一樣 */
export const HAPROXY_400 = 'HTTP/1.1 400 Bad request\r\nContent-length: 90\r\nCache-Control: no-cache\r\nConnection: close\r\nContent-Type: text/html\r\n\r\n<html><body><h1>400 Bad request</h1>\nYour browser sent an invalid request.\n</body></html>\n';

const HTTP_DATE = (ms) => new Date(ms).toUTCString();
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n) => String(n).padStart(2, '0');
const bytesOf = (lines) => lines.reduce((a, l) => a + new TextEncoder().encode(l).length + 1, 0);

/** 入口頁最後一次部署的時間（週四；真的 12-10 那次是 23:06:39）：last-modified 與 etag 的後半（微秒的十六進位） */
const PORTAL_MTIME = Date.UTC(2025, 11, 18, 23, 6, 39);
/** ATS 上一次跟 MediaWiki 重新要入口頁是一天裡的第幾秒（s-maxage=86400，一天換一次） */
const PORTAL_PHASE = 67515;
/** 回答的 MediaWiki 是主要機房 codfw 的 mw-web 容器（Kubernetes 的 Pod，真的看到的幾個） */
const MW_PODS = ['76449cc8c8-7m5gx', '76449cc8c8-nb2mh', '76449cc8c8-hsqt7', '76449cc8c8-27q2n', '76449cc8c8-lprnw', '776c95c87b-rt967'];
const STS = 'max-age=106384710; includeSubDomains; preload';
const REPORT_TO = '{ "group": "wm_nel", "max_age": 604800, "endpoints": [{ "url": "https://intake-logging.wikimedia.org/v1/events?stream=w3c.reportingapi.network_error&schema_uri=/w3c/reportingapi/network_error/1.0.0" }] }';
const NEL = '{ "report_to": "wm_nel", "max_age": 604800, "failure_fraction": 0.05, "success_fraction": 0.0}';
/** 80 收到 GET / HEAD 以外的方法：Wikimedia 的錯誤頁（真的有樣式表、標誌與頁尾，三千多個位元組；這裡只放骨架與那一句） */
const API_NOTE = 'https://lists.wikimedia.org/hyperkitty/list/mediawiki-api-announce@lists.wikimedia.org/message/VKQJRS36NXLIMHOWBOXJPUH35KETQCG5/';
const INSECURE = ['<!DOCTYPE html>', '<html lang="en">', '<meta charset="utf-8">', '<title>Wikimedia Error</title>', '<div class="content" role="main">', '<div class="content-text">', '<h1>Error</h1>', '',
  `<p>Insecure request forbidden, use HTTPS instead. For details see <a href="${API_NOTE}">${API_NOTE}</a>.</p>`, '</div>', '</div>', '</html>'];
/** 入口頁（開頭幾行） */
const PORTAL = ['<!DOCTYPE html>', '<html lang="en" class="no-js">', '<head>', '<meta charset="utf-8">', '<title>Wikipedia</title>', '<meta name="viewport" content="initial-scale=1,user-scalable=yes">', '</head>',
  '<body id="www-wikipedia-org">', '<h1 class="central-textlogo-wrapper">Wikipedia</h1>', '</body>', '</html>'];

/** 可以重現的亂數（同一個要求每次算出來一樣） */
function rng(seed) {
  let x = 2166136261;
  for (let i = 0; i < seed.length; i++) x = Math.imul(x ^ seed.charCodeAt(i), 16777619);
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x; };
}
const B64U = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * 一個要求的回應。q = { https, host（Host 標頭，沒有是 null）, path（要求的 URI）, method, ua（User-Agent，沒有是 null）, now（毫秒）, client（伺服器看到的來源位址）, v6 }
 * 回傳 { code, reason, headers: [[名稱, 值]], body: [行], bytes（內容的位元組數）, location, close }；HEAD 也照樣帶著內容，不印是呼叫的那一邊的事（跟 httpReply 一樣）
 */
export function wmfReply(q) {
  const method = String(q.method || 'GET').toUpperCase(), path = q.path || '/', now = q.now;
  const R = (code, reason, headers, body, close) => ({ code, reason, headers, body, bytes: bytesOf(body), location: (headers.find(([k]) => k === 'location') || [])[1] || null, close: !!close });
  if (!q.https) {
    const hp = [['server', 'HAProxy'], ['x-cache', 'cp5026 int'], ['x-cache-status', 'int-tls'], ['connection', 'close']];
    if (method !== 'GET' && method !== 'HEAD') return R(403, 'Forbidden', [['content-length', String(bytesOf(INSECURE))], ['content-type', 'text/html'], ...hp], INSECURE, true);
    const loc = `https://${q.host || ''}${path}`;
    return R(301, 'Moved Permanently', [['content-length', '0'], ['location', loc], ['server', 'HAProxy'], ['x-cache', 'cp5026 int'], ['x-cache-status', 'int-tls'], ['connection', 'close']], [], true);
  }
  const r = rng(`${now}|${q.client}|${method}|${path}`), hex = (n, up) => { let s = ''; while (s.length < n) s += (r() & 15).toString(16); return up ? s.toUpperCase() : s; };
  const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[r() & 3]}${hex(3)}-${hex(12)}`;
  const host = String(q.host || '').toLowerCase().replace(/:443$/, '');
  if (host !== 'www.wikipedia.org') {
    const body = ['<html><body><h1>400 Bad request</h1>', 'Your browser sent an invalid request.', '</body></html>'];
    return R(400, 'Bad request', [['content-length', String(bytesOf(body))], ['cache-control', 'no-cache'], ['content-type', 'text/html'], ['x-request-id', ''], ['server', 'HAProxy'], ['x-cache', 'cp5018 int'], ['x-cache-status', 'int-tls'], ['connection', 'close']], body, true);
  }
  if (!q.ua) {
    const body = ['Please set a user-agent and respect our robot policy https://w.wiki/4wJS. See also https://phabricator.wikimedia.org/T400119.'];
    return R(403, 'Forbidden', [['content-length', String(bytesOf(body))], ['content-type', 'text/plain'], ['x-request-id', uuid()], ['server', 'HAProxy'], ['x-cache', 'cp5018 int'], ['x-cache-status', 'int-tls'], ['x-analytics', ''], ['connection', 'close']], body, true);
  }
  // 每個回應都有的：HSTS、NEL、追蹤與地區的 cookie（這台在台灣：GeoIP 是台北）
  const d = new Date(now), y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate();
  const access = `${two(day)}-${MON[m]}-${y}`, accessExp = HTTP_DATE(Date.UTC(y, m, day + 32, 12));
  let uniq = ''; for (let i = 0; i < 22; i++) uniq += B64U[r() & 63]; uniq += 'Q-AAAAAFvd'; for (let i = 0; i < 32; i++) uniq += B64U[r() & 63];
  const edge = [['strict-transport-security', STS], ['report-to', REPORT_TO], ['nel', NEL],
    ['set-cookie', `WMF-Last-Access=${access};Path=/;HttpOnly;secure;Expires=${accessExp}`], ['set-cookie', `WMF-Last-Access-Global=${access};Path=/;Domain=.wikipedia.org;HttpOnly;secure;Expires=${accessExp}`],
    ['x-client-ip', q.client]];
  const cookies = [['set-cookie', `GeoIP=TW:TPE:Taipei:25.05:121.53:${q.v6 ? 'v6' : 'v4'}; Path=/; secure; Domain=.wikipedia.org`], ['set-cookie', 'NetworkProbeLimit=0.001;Path=/;Secure;SameSite=None;Max-Age=3600'],
    ['set-cookie', `WMF-Uniq=${uniq};Domain=.wikipedia.org;Path=/;HttpOnly;secure;SameSite=None;Expires=${HTTP_DATE(Date.UTC(y + 1, m, day))}`]];
  const tail = (cache) => [['x-request-id', uuid()], ['x-analytics', ''], ['server-timing', `cache;desc="${cache}", host;desc="cp5018",co_id;desc="${hex(40, true)}"`]];
  const sec = Math.floor(now / 1000), pod = `mw-web.codfw.main-${MW_PODS[r() % MW_PODS.length]}`;
  const bare = path.replace(/[?#].*$/, '');
  if (bare === '/') {
    const len = String(bytesOf(PORTAL)), etag = `${bytesOf(PORTAL).toString(16)}-${(PORTAL_MTIME * 1000).toString(16)}`;
    if (method !== 'GET' && method !== 'HEAD') {
      // 不是 GET / HEAD：ATS 不查快取，直接交給 MediaWiki（x-cache 是 pass）
      return R(200, 'OK', [['date', HTTP_DATE(now)], ['server', pod], ['last-modified', HTTP_DATE(PORTAL_MTIME)], ['etag', `"${etag}"`], ['accept-ranges', 'bytes'], ['content-length', len],
        ['cache-control', 's-maxage=86400, must-revalidate, max-age=3600'], ['content-type', 'text/html'], ['age', '0'], ['x-cache', 'cp5018 miss, cp5018 pass'], ['x-cache-status', 'pass'], ...edge, ...cookies, ...tail('pass')], PORTAL);
    }
    // ATS 快取裡的那一份：date 是它跟 MediaWiki 要的時刻、age 是放了多久，命中次數一秒大約 12 次
    const age = (((sec - PORTAL_PHASE) % 86400) + 86400) % 86400;
    return R(200, 'OK', [['date', HTTP_DATE((sec - age) * 1000)], ['cache-control', 's-maxage=86400, must-revalidate, max-age=3600'], ['server', 'ATS/9.2.17'], ['etag', `W/"${etag}"`],
      ['last-modified', HTTP_DATE(PORTAL_MTIME)], ['content-type', 'text/html'], ['age', String(age)], ['accept-ranges', 'bytes'], ['x-cache', `cp5018 miss, cp5018 hit/${1 + Math.floor(age * 11.82)}`],
      ['x-cache-status', 'hit-front'], ...edge, ...cookies, ['content-length', len], ...tail('hit-front')], PORTAL);
  }
  // 首頁以外：www.wikipedia.org 只有入口頁，MediaWiki 把其他路徑轉到英文版（快取裡放了一下子）
  const loc = `https://en.wikipedia.org${path}`, age = sec % 47;
  const body = ['<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd">', '<html><head>', '<title>301 Moved Permanently</title>', '</head><body>', '<h1>Moved Permanently</h1>',
    `<p>The document has moved <a href="${loc.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}">here</a>.</p>`, '</body></html>'];
  return R(301, 'Moved Permanently', [['date', HTTP_DATE((sec - age) * 1000)], ['server', pod], ['location', loc], ['content-length', String(bytesOf(body))], ['content-type', 'text/html; charset=iso-8859-1'],
    ['age', String(age)], ['x-cache', `cp5018 miss, cp5018 hit/${1 + (Math.floor(sec / 47) % 9)}`], ['x-cache-status', 'hit-front'], ...edge,
    ['cache-control', 'private, s-maxage=0, max-age=0, must-revalidate, no-transform'], ['vary', 'X-Forwarded-Proto,User-Agent'], ...cookies, ...tail('hit-front')], body);
}
