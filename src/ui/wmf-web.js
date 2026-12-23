// Wikimedia 新加坡 eqsin 的邊緣節點（text-lb.eqsin.wikimedia.org，engine/ops.js 的 INET_WIKI）對 HTTP 的回答：
// 照 2026-12-23 用 curl、openssl s_client 真的問過的樣子（第 66 階段 (k14)）。
//   80：HAProxy，GET / HEAD 回 301 轉到 https://<Host><路徑>（沒有 Host 就是 https:///…），其他方法回 403（Insecure request forbidden），connection: close
//   443（HTTP/1.1；curl 的 HTTP/2 見 PLAN）：HAProxy 先檢查 —— Host 不是遊戲有的名稱（沒有 Host、用 IP）回 400，
//     沒有 User-Agent 回 403（機器人政策）；接著看是哪個名稱：
//     www.wikipedia.org：首頁 / 是 ATS 快取的 200，POST 這些其他方法直接交給 MediaWiki（pass），別的路徑是 MediaWiki 轉到 en.wikipedia.org 的 301（Apache 的 301 頁）
//     wikipedia.org：一律 301 轉到 www.wikipedia.org 的同一個路徑（第 67 階段 (m4)）
//     en.wikipedia.org：MediaWiki 的轉址、文章、沒有的文章與 errorpages/404.php（第 67 階段 (m4)，enWiki）
// 標頭一律小寫（HAProxy 2.x 送的就是這樣）、順序照真的；首頁的內容只放開頭幾行（真的是 12 萬位元組的入口頁）。
// 每次都會變的值（date、age、x-cache 的次數、cookie、x-request-id、co_id）照模擬時鐘與這個要求算出來。
// 看不懂的要求（不是「方法 路徑 版本」）HAProxy 自己回內建的 400（標頭是大寫開頭的那一套）。

import { SIM_EPOCH } from '../engine/ops.js';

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

/**
 * ATS 的前端快取（cp5018 front）：很少人要的網址，第一次來前端沒有 —— 後端有（backAge 秒前放進去的）是 hit-local，後端也沒有是 miss，
 * 之後 ttl 秒之內都從前端拿（hit-front、hit/1、hit/2…，只算這個遊戲送的要求）。模擬時鐘倒退（重開關卡）就當作沒來過
 */
const FRONT = new Map();
/** 單元測試用：清掉前端快取 */
export function wmfCacheClear() { FRONT.clear(); }
function front(key, sec, ttl, backAge) {
  let e = FRONT.get(key);
  if (e && (sec < e.t0 || sec - e.born >= ttl)) e = null;
  if (!e) {
    const back = backAge != null && backAge > 0;
    FRONT.set(key, (e = { t0: sec, born: back ? sec - backAge : sec, back, hits: 0 }));
    return { age: sec - e.born, date: e.born, xc: back ? 'cp5018 hit, cp5018 miss' : 'cp5018 miss, cp5018 miss', st: back ? 'hit-local' : 'miss' };
  }
  e.t0 = Math.max(e.t0, sec);
  return { age: sec - e.born, date: e.born, xc: `cp5018 ${e.back ? 'hit' : 'miss'}, cp5018 hit/${++e.hits}`, st: 'hit-front' };
}
/** 很多人要的網址：一直都在前端快取裡，每 period 秒重新跟後面要一次（phase 是一天裡的第幾秒），rate 是一秒大約幾次命中 */
function warm(sec, period, phase, rate) {
  const age = (((sec - phase) % period) + period) % period;
  return { age, date: sec - age, xc: `cp5018 miss, cp5018 hit/${1 + Math.floor(age * rate)}`, st: 'hit-front' };
}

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
  const host = String(q.host || '').toLowerCase().replace(/:443$/, '');
  const r = rng(`${now}|${q.client}|${method}|${host}|${path}`), hex = (n, up) => { let s = ''; while (s.length < n) s += (r() & 15).toString(16); return up ? s.toUpperCase() : s; };
  const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[r() & 3]}${hex(3)}-${hex(12)}`;
  if (!WIKI_HOSTS.includes(host)) {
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
  if (host === 'wikipedia.org') {
    // wikipedia.org 本身：MediaWiki 那一層的 Apache 轉到 www（首頁一直在快取裡；其他的路徑很少人要）
    const loc = `https://www.wikipedia.org${path}`, c = path === '/' ? warm(sec, 86400, 83320, 6.28) : front(`apex ${path}`, sec, 86400, null);
    const body = apache301(loc);
    return R(301, 'Moved Permanently', [['date', HTTP_DATE(c.date * 1000)], ['server', podAt(c.date, `apex ${path}`)], ['location', loc], ['content-length', String(bytesOf(body))], ['content-type', 'text/html; charset=iso-8859-1'],
      ['age', String(c.age)], ['vary', 'X-Forwarded-Proto'], ['x-cache', c.xc], ['x-cache-status', c.st], ...edge, ...cookies, ...tail(c.st)], body);
  }
  if (host === 'en.wikipedia.org') return enWiki({ method, path, sec, pod, edge, cookies, tail, R, r });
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
  const body = apache301(loc);
  return R(301, 'Moved Permanently', [['date', HTTP_DATE((sec - age) * 1000)], ['server', pod], ['location', loc], ['content-length', String(bytesOf(body))], ['content-type', 'text/html; charset=iso-8859-1'],
    ['age', String(age)], ['x-cache', `cp5018 miss, cp5018 hit/${1 + (Math.floor(sec / 47) % 9)}`], ['x-cache-status', 'hit-front'], ...edge,
    ['cache-control', 'private, s-maxage=0, max-age=0, must-revalidate, no-transform'], ['vary', 'X-Forwarded-Proto,User-Agent'], ...cookies, ...tail('hit-front')], body);
}

/** HAProxy 認得的名稱：遊戲的 DNS 有的這三個（真的認得 Wikimedia 所有的網域，見 PLAN 的「其他語言的 Wikipedia」） */
const WIKI_HOSTS = ['www.wikipedia.org', 'en.wikipedia.org', 'wikipedia.org'];

/** MediaWiki 前面的 Apache 送的 301 頁：路徑裡的 & " < > 跳脫 */
function apache301(loc) {
  return ['<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd">', '<html><head>', '<title>301 Moved Permanently</title>', '</head><body>', '<h1>Moved Permanently</h1>',
    `<p>The document has moved <a href="${loc.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}">here</a>.</p>`, '</body></html>'];
}

// ───────────── en.wikipedia.org（第 67 階段 (m4)：2026-12-23 用 curl 與 Wikipedia 的 API 真的問過） ─────────────
// MediaWiki 的 MediaWiki::tryNormaliseRedirect（標題不是正規的寫法就 301）、OutputPage::checkLastModified（last-modified 不早於 $wgCdnMaxAge 的 14 天前）、
// operations/mediawiki-config 的 errorpages/404.php（/wiki/ 與 /w/ 以外的路徑）。

/** 遊戲裡有的文章：網路相關的 37 篇（API 查過都存在；Router、TCP、UDP、Arp、Nat、Firewall、NTP、TLS、Ping 是消歧義頁） */
const EN_PAGES = ['Main Page', 'Router', 'Router (computing)', 'Network switch', 'Ethernet', 'Internet Protocol', 'IPv4', 'IPv6', 'Domain Name System', 'Dynamic Host Configuration Protocol',
  'Transmission Control Protocol', 'TCP', 'User Datagram Protocol', 'UDP', 'Address Resolution Protocol', 'Arp', 'VLAN', 'Spanning Tree Protocol', 'Open Shortest Path First', 'Border Gateway Protocol',
  'Network address translation', 'Nat', 'Wi-Fi', 'Firewall (computing)', 'Firewall', 'Simple Network Management Protocol', 'Network Time Protocol', 'NTP', 'SSH', 'HTTP', 'HTTPS',
  'Transport Layer Security', 'TLS', 'Ping (networking utility)', 'Ping', 'Traceroute', 'Wikipedia'];
/** 重新導向的頁：MediaWiki 直接回目標的文章（網址不變），多一行 Redirected from */
const EN_REDIRECTS = { DNS: 'Domain Name System', DHCP: 'Dynamic Host Configuration Protocol', BGP: 'Border Gateway Protocol', OSPF: 'Open Shortest Path First', SNMP: 'Simple Network Management Protocol',
  WiFi: 'Wi-Fi', ARP: 'Arp', NAT: 'Nat', 'Secure Shell': 'SSH' };

/** 文章頁的兩個 CSP（真的送的；網域清單是共用的幾段） */
const CSP_WM = '*.wikimedia.org *.wikipedia.org *.wikinews.org *.wiktionary.org *.wikibooks.org *.wikiversity.org *.wikisource.org wikisource.org *.wikiquote.org *.wikidata.org *.wikifunctions.org ' +
  '*.wikivoyage.org *.mediawiki.org mediawiki.org wikimedia.org *.wmflabs.org *.wmcloud.org *.toolforge.org wss://*.toolforge.org';
const CSP_LOCAL = 'localhost https://localhost:* http://localhost:* wss://localhost:* ws://localhost:*';
const CSP_EXT = '*.jsdelivr.net unpkg.com cdnjs.cloudflare.com raw.githubusercontent.com *.github.com code.jquery.com cdn.mathjax.org use.typekit.net fonts.cdnfonts.com use.fontawesome.com i.ytimg.com rsms.me doi.org';
const CSP_EXT2 = '*.google.com *.gstatic.com *.googleapis.com *.translate.yandex.net yastatic.net ya.ru radically.github.io cdn.sammdot.ca cdn.fontshare.com viaf.org publicai-proxy.alaexis.workers.dev ' +
  'iiif.archive.org api.flickr.com live.staticflickr.com api.anthropic.com api.openai.com api.publicai.co catalogo.pusc.it parsifal.urbe.it opac.sbn.it overpass-api.de api.openrouteservice.org archive.org ' +
  '*.openstreetmap.org *.waymarkedtrails.org *.thunderforest.com registry.ipe.wiki analytics.ipe.wiki qlever.dev app.goacoustic.com wikipedia-archive.ourworldindata.org api.inaturalist.org ' +
  'inaturalist-open-data.s3.amazonaws.com validator.w3.org db.onlinewebfonts.com fontlibrary.org';
const CSP_SITES = 'en.wikibooks.org en.wikinews.org en.wikiquote.org en.wikisource.org en.wikiversity.org en.wikivoyage.org en.wiktionary.org www.mediawiki.org commons.wikimedia.org ' +
  'foundation.wikimedia.org incubator.wikimedia.org species.wikimedia.org wikimania.wikimedia.org www.wikidata.org www.wikifunctions.org';
const CSP_MEDIA = "'self' data: blob: upload.wikimedia.org thumb.wikimedia.org https://commons.wikimedia.org meta.wikimedia.org";
const CSP = [`script-src 'unsafe-eval' blob: 'self' meta.wikimedia.org ${CSP_WM} ${CSP_EXT} ${CSP_LOCAL} ${CSP_EXT2} 'unsafe-inline' auth.wikimedia.org`,
  `default-src ${CSP_MEDIA} ${CSP_WM} ${CSP_EXT} ${CSP_LOCAL} ${CSP_EXT2} ${CSP_SITES} auth.wikimedia.org`, `style-src ${CSP_MEDIA} ${CSP_WM} ${CSP_EXT} ${CSP_LOCAL} ${CSP_EXT2} 'unsafe-inline'`,
  "object-src 'none'", 'report-uri /w/api.php?action=cspreport&format=json', 'report-to csp-report-to-endpoint'].join('; ');
const CSP_RO = [`script-src 'unsafe-eval' blob: 'self' meta.wikimedia.org spenden.wikimedia.de ${CSP_WM} ${CSP_LOCAL} 'unsafe-inline' auth.wikimedia.org`,
  `default-src ${CSP_MEDIA} spenden.wikimedia.de ${CSP_WM} ${CSP_LOCAL} ${CSP_SITES} auth.wikimedia.org`, `style-src ${CSP_MEDIA} spenden.wikimedia.de ${CSP_WM} ${CSP_LOCAL} 'unsafe-inline'`,
  "object-src 'none'", 'report-uri /w/api.php?action=cspreport&format=json&reportonly=1', 'report-to csp-report-to-report-only-endpoint', "base-uri 'none'",
  `form-action 'self' spenden.wikimedia.de ${CSP_WM} ${CSP_LOCAL}`, `frame-ancestors 'self' spenden.wikimedia.de ${CSP_WM} ${CSP_LOCAL}`, "script-src-attr 'none'"].join('; ');
const REPORTING = "csp-report-to-endpoint='/w/api.php?action=cspreport&format=json'; csp-report-to-report-only-endpoint='/w/api.php?action=cspreport&format=json&reportonly=1';";

/** MediaWiki 的標題：網址解碼、底線當空白、連續的空白併成一個、前後去掉、第一個字大寫（$wgCapitalLinks） */
function mwTitle(raw) {
  let t;
  try { t = decodeURIComponent(raw); } catch { t = raw; }
  t = t.replace(/_/g, ' ').replace(/ +/g, ' ').trim();
  return t && t[0].toUpperCase() + t.slice(1);
}
const dbKey = (t) => t.replace(/ /g, '_');
/** wfUrlencode：rawurlencode，但 ; @ $ ! * ( ) , / ~ : 不跳脫 */
const wfUrl = (s) => encodeURIComponent(s).replace(/'/g, '%27').replace(/%3B/g, ';').replace(/%40/g, '@').replace(/%24/g, '$').replace(/%2C/g, ',').replace(/%2F/g, '/').replace(/%3A/g, ':');
/** Sanitizer::escapeClass：body 的 page-… class（不能用的字元換成底線、連續的併成一個、去掉最後的底線） */
// eslint-disable-next-line no-control-regex -- escapeClass 真的就是把 0x00–0x20 換掉
const escClass = (s) => s.replace(/(^[0-9-])|[\x00-\x20!"#$%&'()*+,./:;<=>?@[\]^`{|}~]|\xA0/g, '_').replace(/_+/g, '_').replace(/_+$/, '');
/** PHP 的 htmlspecialchars（ENT_QUOTES） */
const hsc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#039;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** 文章的 <html> class（Vector 2022；首頁的內容不限寬度，首頁與沒有的文章沒有目錄） */
const htmlClass = (main, toc) => 'client-nojs vector-feature-language-in-header-enabled vector-feature-language-in-main-menu-disabled vector-feature-language-in-main-page-header-disabled ' +
  'vector-feature-page-tools-pinned-disabled vector-feature-toc-pinned-clientpref-1 vector-feature-main-menu-pinned-disabled vector-feature-limited-width-clientpref-1 ' +
  `vector-feature-limited-width-content-${main ? 'disabled' : 'enabled'} vector-feature-custom-font-size-clientpref-1 vector-feature-appearance-pinned-clientpref-1 skin-theme-clientpref-day ` +
  `vector-sticky-header-enabled vector-toc-${toc ? 'available' : 'not-available'} skin-thumbsize-clientpref-standard skin-underline-clientpref-browser`;
const bodyClass = (key, editable) => `mediawiki ltr sitedir-ltr mw-hide-empty-elt action-view skin-vector-2022 ns-0 ns-subject${editable ? ' mw-editable' : ''} page-${escClass(key)} rootpage-${escClass(key)} skin--responsive skin-vector skin-vector-search-vue`;
const h1 = (title, hide) => `<h1 id="firstHeading" class="firstHeading mw-first-heading"${hide ? ' style="display: none"' : ''}><span lang="en" dir="ltr"><span class="mw-page-title-main">${esc(title)}</span></span></h1>`;

/** 文章頁（開頭幾行）：from 是重新導向過來的那個標題 */
function articleBody(page, from) {
  const main = page === 'Main Page', key = dbKey(page);
  return ['<!DOCTYPE html>', `<html class="${htmlClass(main, !main)}" lang="en" dir="ltr">`, '<head>', '<meta charset="UTF-8">', `<title>${main ? 'Wikipedia, the free encyclopedia' : `${esc(page)} - Wikipedia`}</title>`,
    `<link rel="canonical" href="https://en.wikipedia.org/wiki/${wfUrl(key)}">`, '</head>', `<body class="${bodyClass(key, !main)}">`, h1(page, main),
    ...(main ? ['<h1 class="html-heading mw-html-heading" id="Welcome_to_Wikipedia">Welcome to <a rel="mw:WikiLink" href="https://en.wikipedia.org/wiki/Wikipedia" title="Wikipedia" id="mwBg">Wikipedia</a></h1>'] : []),
    ...(from ? [`<span class="mw-redirectedfrom">(Redirected from <a href="/w/index.php?title=${wfUrl(dbKey(from))}&amp;redirect=no" class="mw-redirect" title="${esc(from).replace(/"/g, '&quot;')}">${esc(from)}</a>)</span>`] : []),
    '</body>', '</html>'];
}
/** 沒有的文章（404） */
const missingBody = (title) => ['<!DOCTYPE html>', `<html class="${htmlClass(false, false)}" lang="en" dir="ltr">`, '<head>', '<meta charset="UTF-8">', `<title>${esc(title)} - Wikipedia</title>`, '</head>',
  `<body class="${bodyClass(dbKey(title), false)}">`, h1(title, false), '<b>Wikipedia does not have an article with this exact name.</b>', '</body>', '</html>'];
/** errorpages/404.php（Wikipedia 的網域：地球寶寶的圖、下載 App 的那一塊；樣式表與倒數的 script 省略） */
function notFoundBody(path) {
  const redirect = !/[./]/.test(path.slice(1)) && !/%2f/i.test(path);
  const m1 = /(%2f)/i.exec(path), m2 = /^\/(?:upload|style|wiki|w|extensions)\/(.*)/i.exec(path);
  const target = hsc(m1 ? `/wiki/${m1[1]}` : m2 ? `/wiki/${m2[1]}` : `/wiki${path}`);
  return ['<!DOCTYPE html>', '<html lang="en" dir="ltr">', '<meta charset="utf-8">', '<meta name="viewport" content="width=device-width,initial-scale=1" />', '<title>Not Found</title>',
    '<link rel="shortcut icon" href="/favicon.ico">', '<meta name="color-scheme" content="light dark">', ...(redirect ? [`<meta http-equiv="refresh" content="3;url=${target}" />`] : []),
    '<div class="content" role="main">',
    redirect ? '<div id="countdown" role="timer">3</div>'
      : '<a id="logoContainer" href="https://www.wikimedia.org"><img id="logo" class="globe" src="https://www.wikimedia.org/static/images/errorpages/baby-globe-dreaming-250px.png" alt="Wikipedia" width="120" height="120"></a>',
    '<div class="text">', '<h1>Page not found.</h1>', `<p><em>${hsc(path)}</em> was not found on our servers.</p>`,
    redirect ? `<p>Redirecting to <a href="${target}">${target}</a>…</p>` : `<p>Did you mean <a href="${target}">${target}</a>?</p>`, '</div>', ...(redirect ? [] : ['<a class="home" href="/">Go back home</a>']),
    '<a href="https://wikimediafoundation.org/"><img id="wmfLogo" src="https://www.wikimedia.org/static/images/wmf.png" srcset="https://www.wikimedia.org/static/images/wmf-2x.png 2x" alt="Wikimedia Foundation" width="86" height="86"></a>',
    '<div class="app">', '<img src="/static/apple-touch/wikipedia.png" alt="" width="40" height="40">', '<h2>Get the Wikipedia app</h2>', '<p>Save articles, sync reading lists, customize your reading experience.</p>',
    '<a class="download" href="https://en.wikipedia.org/wiki/Special:MobileAppRedirect?wprov=nfaw1">Download</a>', '</div>', '</div>', '</html>', '<!-- 404.php -->'];
}

/** 一個數字（同一個字串每次一樣） */
const hashN = (s) => rng(s)();
/** 回答的 MediaWiki Pod：快取裡的那一份是當初（born 那一秒）產生它的那一台，之後每次都一樣 */
const podAt = (born, key) => `mw-web.codfw.main-${MW_PODS[hashN(`${born}|${key}`) % MW_PODS.length]}`;

/** en.wikipedia.org 的一個要求（HAProxy 的檢查已經過了）；edge、cookies、tail 是 wmfReply 算好的那幾個標頭 */
function enWiki({ method, path, sec, edge, cookies, tail, R }) {
  const q = path.indexOf('?'), bare = q < 0 ? path : path.slice(0, q), query = q < 0 ? '' : path.slice(q + 1);
  const D = (t) => HTTP_DATE(t * 1000), posted = method !== 'GET' && method !== 'HEAD';
  const pod = (c) => podAt(c.date, `en ${path}`);
  // 不是 GET / HEAD：ATS 不查前端快取直接往後送（pass），後端有這一份的話 x-cache 前半是 hit
  const pass = (backHit) => ({ age: 0, date: sec, xc: `cp5018 ${backHit ? 'hit' : 'miss'}, cp5018 pass`, st: backHit ? 'hit-local' : 'pass' });
  // 長度：快取沒有的時候 MediaWiki 一邊產生一邊送（GET 是 chunked，HEAD 沒有長度）
  const len = (c, body) => (c.st === 'miss' || c.st === 'pass' || (posted && c.st === 'hit-local') ? (method === 'HEAD' ? [] : [['transfer-encoding', 'chunked']]) : [['content-length', String(bytesOf(body))]]);
  const PRIV = ['cache-control', 'private, s-maxage=0, max-age=0, must-revalidate, no-transform'], NOSNIFF = ['x-content-type-options', 'nosniff'], HTML = ['content-type', 'text/html; charset=UTF-8'];
  const loc = (key) => `https://en.wikipedia.org/wiki/${wfUrl(key)}`;
  // 「/」與「/wiki」：轉到首頁，CDN 可以放 20 分鐘（「/」大家都在要，一直在快取裡）
  if (bare === '/' || bare === '/wiki') {
    const c = posted ? pass(false) : path === '/' ? warm(sec, 1200, 729, 6.68) : front(`en ${path}`, sec, 1200, null);
    return R(301, 'Moved Permanently', [['date', D(c.date)], ['server', pod(c)], NOSNIFF, ['cache-control', 's-maxage=1200, must-revalidate, max-age=0'], ['last-modified', D(c.date)], ['location', loc('Main_Page')],
      ['content-length', '0'], HTML, ['age', String(c.age)], ['vary', 'Accept-Encoding,X-Forwarded-Proto,Cookie,Authorization'], ['x-cache', c.xc], ['x-cache-status', c.st], ...edge, ...cookies, ...tail(c.st)], []);
  }
  let raw = null;
  const params = query ? query.split('&').filter(Boolean).map((kv) => { const i = kv.indexOf('='); return [i < 0 ? kv : kv.slice(0, i), i < 0 ? '' : kv.slice(i + 1)]; }) : [];
  if (bare.startsWith('/wiki/')) raw = bare.slice(6);
  else if (bare === '/w/index.php') { const t = params.find(([k]) => k === 'title'); raw = t ? t[1].replace(/\+/g, ' ') : null; }
  if (raw != null || bare === '/w/index.php') {
    const title = raw == null ? '' : mwTitle(raw), key = dbKey(title || 'Main Page');
    let sent;
    try { sent = raw == null ? null : decodeURIComponent(raw); } catch { sent = raw; }
    // 標題不是正規的寫法（或是沒有標題）：只有單純看文章（沒有別的參數、不是 POST）才轉到正規的網址
    if (sent !== key && !posted && params.every(([k]) => k === 'title')) {
      const c = front(`en ${path}`, sec, 86400, null);
      return R(301, 'Moved Permanently', [['date', D(c.date)], ['server', pod(c)], NOSNIFF, ['last-modified', D(c.date)], ['location', loc(key)], ['content-length', '0'], HTML,
        ['age', String(c.age)], ['x-cache', c.xc], ['x-cache-status', c.st], ...edge, PRIV, ['vary', 'Accept-Encoding,X-Forwarded-Proto,Cookie,Authorization,User-Agent'], ...cookies, ...tail(c.st)], []);
    }
    const t = title || 'Main Page', target = EN_REDIRECTS[t] || null, page = target || (EN_PAGES.includes(t) ? t : null);
    const top = [['server', null], NOSNIFF, ['content-language', 'en'], ['accept-ch', ''], ['reporting-endpoints', REPORTING], ['content-security-policy', CSP], ['content-security-policy-report-only', CSP_RO]];
    const vary = ['vary', 'Accept-Encoding,X-Subdomain,Cookie,Authorization,User-Agent'];
    if (!page) {
      const c = posted ? pass(false) : front(`en ${path}`, sec, 86400, null), body = missingBody(t);
      return R(404, 'Not Found', [['date', D(c.date)], ...top.map((h) => (h[0] === 'server' ? ['server', pod(c)] : h)), HTML, ['age', String(c.age)], ['x-cache', c.xc], ['x-cache-status', c.st],
        ...edge, PRIV, vary, ...cookies, ...len(c, body), ...tail(c.st)], body);
    }
    // 首頁每天 00:00（UTC）換內容、一直在快取裡；其他的文章後端放了一陣子（一天之內），前端第一次沒有
    let c, lm;
    if (page === 'Main Page' && !target) {
      const born = Math.floor((sec - 12) / 86400) * 86400 + 12, age = sec - born;
      c = posted ? pass(true) : { age, date: born, xc: `cp5018 miss, cp5018 hit/${1 + Math.floor(age * 4.34)}`, st: 'hit-front' };
      lm = born - 12;
    } else {
      const backAge = (((sec - (hashN(`back ${path}`) % 86400)) % 86400) + 86400) % 86400;
      c = posted ? pass(backAge > 0) : front(`en ${path}`, sec, 86400, backAge);
      // 最後修改的時間：遊戲開始前的 20 天之內（固定的），但不早於產生的那一刻的 14 天前（$wgCdnMaxAge）
      lm = Math.max(Math.floor(SIM_EPOCH / 1000) - 3600 - (hashN(`touched ${page}`) % (20 * 86400)), c.date - 14 * 86400);
    }
    const body = articleBody(page, target ? t : null), d = new Date(sec * 1000);
    const dp = ['set-cookie', `WMF-DP=${(hashN(`dp ${page}`) & 0xfff).toString(16).padStart(3, '0')};Path=/;HttpOnly;secure;Expires=${HTTP_DATE(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1))}`];
    return R(200, 'OK', [['date', D(c.date)], ...top.map((h) => (h[0] === 'server' ? ['server', pod(c)] : h)), ['last-modified', D(lm)], HTML, ['age', String(c.age)], ['accept-ranges', 'bytes'],
      ['x-cache', c.xc], ['x-cache-status', c.st], ...edge.slice(0, 5), dp, ...edge.slice(5), PRIV, vary, ...cookies, ...len(c, body), ...tail(c.st)], body);
  }
  // 其他的路徑：Apache 交給 errorpages/404.php（CDN 放 10 分鐘）
  const c = posted ? pass(false) : front(`en ${path}`, sec, 600, null), body = notFoundBody(path);
  return R(404, 'Not Found', [['date', D(c.date)], ['server', pod(c)], ['cache-control', 's-maxage=600'], ['content-type', 'text/html; charset=utf-8'], ['age', String(c.age)], ['vary', 'Accept-Encoding'],
    ['x-cache', c.xc], ['x-cache-status', c.st], ...edge, ...cookies, ...len(c, body), ...tail(c.st)], body);
}
