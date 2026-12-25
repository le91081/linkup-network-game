// 網站與 HTTPS 憑證
//
// 伺服器：d.web = { title, redirect（HTTP 轉到 HTTPS）, cert: { cn, san: [名稱], issuer, from, to（毫秒）} }
//   issuer 是簽發的 CA；和 cn 一樣（或 'self'）就是自簽憑證
// 用戶端：d.trust = [信任的 CA]（加入公司網域的電腦會自動裝好公司的根憑證），公開的 CA 每台都信任
// 驗證的順序和瀏覽器、curl 一樣：誰簽的（信不信任）→ 有效期間（用「用戶端自己的時鐘」判斷）→ 名稱對不對
import { parseIp, fmtIp } from './ip.js';
import { deviceTime, SIM_EPOCH, INET_WIKI } from './ops.js';
import { hostOf } from './hostname.js';
import { PLATFORM } from './files.js';
import { DNS_BLOCK_IP } from './utm.js';

// Ubuntu 24.04 的 ca-certificates 也有 ISRG Root X2（Let's Encrypt 的 ECDSA 根憑證）
export const PUBLIC_CAS = ['DigiCert Global Root G2', 'ISRG Root X1', 'GlobalSign Root R3', 'ISRG Root X2'];
export const CORP_CA = 'Corp Root CA';
/**
 * 中繼 CA：根 CA 平常離線保管，實際簽發網站憑證的是它簽出來的中繼 CA。
 * 網站要把中繼憑證一起送出去（完整的憑證鏈 fullchain），用戶端才接得到自己信任的根憑證
 */
export const INTERMEDIATES = { 'Corp Issuing CA': CORP_CA, 'DigiCert Global G2 TLS RSA SHA256 2020 CA1': 'DigiCert Global Root G2', "Let's Encrypt R11": 'ISRG Root X1', "Let's Encrypt E8": 'ISRG Root X2' };
/**
 * 沒有瀏覽器的主機（自動化、容器、備份用的伺服器）：上面驗證憑證的是程式（curl、OpenSSL），不會自己去下載缺少的中繼憑證、也不查撤銷。
 * 一般電腦的「開網頁」目標代表使用者用瀏覽器：瀏覽器會照憑證裡的 AIA 網址補上中繼憑證，也會查 CRL / OCSP。
 * 終端機裡的 curl 不管在哪一台都是 OpenSSL（ui/terminal.js 會指定 aia: false）
 */
export const isHeadless = (d) => !!(d && (d.ansible || d.docker || d.tf || d.git || d.os === 'linux'));
const DAY = 86400000;
export const certSelf = (c) => !c.issuer || c.issuer === 'self' || c.issuer === c.cn;

/** 名稱比對：支援萬用字元 *.corp.local（只比對一層） */
export function nameMatch(pattern, host) {
  const p = String(pattern).toLowerCase(), h = String(host).toLowerCase();
  if (p.startsWith('*.')) { const rest = p.slice(2); return h.endsWith('.' + rest) && !h.slice(0, -rest.length - 1).includes('.'); }
  return p === h;
}

/** 網際網路上的網站用的憑證：公開 CA 簽的，前後都還有很久 */
const PUBLIC_CERT = (host) => ({ cn: host, san: [host], issuer: PUBLIC_CAS[0], from: SIM_EPOCH - 60 * DAY, to: SIM_EPOCH + 300 * DAY });
/**
 * Wikimedia（www.wikipedia.org）在遊戲的日期（2026-01-05）送的憑證：crt.sh 上 Let's Encrypt E8 簽的那一張（2025-12-08 簽發、90 天）。
 * ECDSA P-256、E8 用 P-384 簽（ecdsa-with-SHA384）；SAN 是 Wikimedia 所有計畫的網域；中繼 E8 跟著一起送。CT 的 SCT 沒有做
 */
export const WIKI_SAN = ['*.m.mediawiki.org', '*.m.wikibooks.org', '*.m.wikidata.org', '*.m.wikimedia.org', '*.m.wikinews.org', '*.m.wikipedia.org', '*.m.wikiquote.org', '*.m.wikisource.org',
  '*.m.wikiversity.org', '*.m.wikivoyage.org', '*.m.wiktionary.org', '*.mediawiki.org', '*.planet.wikimedia.org', '*.wikibooks.org', '*.wikidata.org', '*.wikifunctions.org', '*.wikimedia.org',
  '*.wikimediafoundation.org', '*.wikinews.org', '*.wikipedia.org', '*.wikiquote.org', '*.wikisource.org', '*.wikiversity.org', '*.wikivoyage.org', '*.wiktionary.org', '*.wmfusercontent.org',
  'mediawiki.org', 'w.wiki', 'wikibooks.org', 'wikidata.org', 'wikifunctions.org', 'wikimedia.org', 'wikimediafoundation.org', 'wikinews.org', 'wikipedia.org', 'wikiquote.org', 'wikisource.org',
  'wikiversity.org', 'wikivoyage.org', 'wiktionary.org', 'wmfusercontent.org'];
export const WIKI_CERT = { cn: '*.wikipedia.org', san: WIKI_SAN, issuer: "Let's Encrypt E8", from: Date.UTC(2025, 11, 8, 22, 27, 50), to: Date.UTC(2026, 2, 8, 22, 27, 49),
  serial: '054604f19accfa089f2215f0e2f2a4708c82', key: { type: 'ec', bits: 256 }, sig: 'ecdsa-with-SHA384', policy: '2.23.140.1.2.1', crl: 'http://e8.c.lencr.org/3.crl', chain: true, keySeed: 'wmf' };
/** 連的是 Wikimedia：位址是 eqsin 的那一個，或名稱在它的憑證上 */
export const isWikiHost = (host) => { const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, ''); return h === INET_WIKI.ip || h === INET_WIKI.ip6 || WIKI_SAN.some((n) => nameMatch(n, h)); };

/** FortiGuard 封鎖頁面（208.91.112.55）的憑證：名稱是封鎖頁面自己的，不是使用者要去的網站（Fortinet 的說明 TA-227243）；簽發的 CA 不在公開的信任清單裡 */
const blockCert = () => ({ cn: 'FortiGuard SDNS Blocked Page', san: [], issuer: 'Fortinet', from: SIM_EPOCH - 400 * DAY, to: SIM_EPOCH + 1000 * DAY, keySeed: 'fg-sdns' });

/**
 * 用戶端 client 連到 server 的 HTTPS（網址的主機名稱是 host）：憑證可不可以接受
 * 回傳 { ok, cert, code（curl 的錯誤號碼）, msg（curl 的訊息）, why（中文說明）}
 */
/**
 * 伺服器出示的憑證：
 * - 網際網路上的網站：公開 CA 簽的
 * - 有設定 d.web 的伺服器：它安裝的那一張（沒有就是 null）
 * - 網路設備的管理網頁（Cisco、ESXi、FortiGate）：出廠時自己產生的自簽憑證
 * - 其他沒有特別設定的網站：當作已經裝好正確的憑證
 */
export function certOf(server, host) {
  if (server.kind === 'internet') return host === DNS_BLOCK_IP ? blockCert() : isWikiHost(host) ? WIKI_CERT : PUBLIC_CERT(host);
  // 有開 HTTPS 的埠卻沒有安裝憑證：Ubuntu 的 snakeoil（ssl-cert 套件裝好就有，nginx 的 snippets/snakeoil.conf 用的就是它）
  if (server.web) return server.web.cert || (httpsListens(server) ? snakeoilCert(server) : null);
  if (server.kind !== 'host') {
    const vendor = server.vendor || '';
    // FortiOS 7.2.1 之後管理網頁預設的 Fortinet_GUI_Server：裝置自己的 Fortinet_CA_SSL 簽的，SAN 是所有介面的 IP
    if (server.kind === 'firewall') {
      const ips = (server.ifaces || []).filter((i) => i.rt && i.rt.ip != null).map((i) => fmtIp(i.rt.ip));
      return { cn: 'FortiGate', san: ips.length ? ips : ['FortiGate'], issuer: 'Fortinet_CA_SSL', from: SIM_EPOCH - 400 * DAY, to: SIM_EPOCH + 3000 * DAY, factory: true, profile: 'forti' };
    }
    // RouterOS 的 www-ssl 一定要先自己做一張（/certificate add common-name=… 再 sign，預設 365 天、RSA 2048）
    if (server.ros) return { cn: server.name, san: [], issuer: 'self', from: SIM_EPOCH - 200 * DAY, to: SIM_EPOCH + 165 * DAY, vendor: 'MikroTik', profile: 'ros' };
    if (server.kind === 'hypervisor') { const cn = server.name || 'localhost.localdomain'; return { cn, san: [cn], issuer: 'self', from: SIM_EPOCH - 400 * DAY, to: SIM_EPOCH + 3000 * DAY, factory: true, vendor }; }
    // IOS 的 ip http secure-server 自己產生的 TP-self-signed-N（N 跟著設備的序號）：IOS 15 的 2960 是 1024 位元、SHA-1，IOS XE 是 2048、SHA-256
    const n = idNum(server.id), classic = PLATFORM[server.model] === 'c2960cx';
    const cn = `IOS-Self-Signed-Certificate-${n}`;
    return { cn, san: [cn], issuer: 'self', from: SIM_EPOCH - 400 * DAY, to: SIM_EPOCH + 3000 * DAY, factory: true, vendor, profile: 'ios', serial: '01', key: { type: 'rsa', bits: classic ? 1024 : 2048 }, sig: classic ? 'sha1WithRSAEncryption' : 'sha256WithRSAEncryption' };
  }
  return { ...PUBLIC_CERT(host), assumed: true };
}
const idNum = (id) => { let h = 2166136261; for (const c of 'sn:' + id) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const httpsListens = (d) => (d.services || []).some((s) => s.proto === 'tcp' && (+s.port === 443 || +s.port === 8443 || (d.web && +d.web.httpsPort === +s.port)));
/** Portainer 第一次啟動時自己產生的自簽憑證（Go 的 crypto/x509）：O=Portainer.io、CN=localhost，一年 */
export const portainerCert = () => ({ cn: 'localhost', dn: [['O', 'Portainer.io'], ['CN', 'localhost']], san: ['localhost'], issuer: 'self', from: SIM_EPOCH - 40 * DAY, to: SIM_EPOCH + 325 * DAY, profile: 'go' });
/**
 * mysqld 第一次啟動時自己產生的憑證（sql_authentication.cc 的 auto_generate_certs、X509_gen）：datadir 裡的 ca.pem 與 server-cert.pem。
 * CN 是 MySQL_Server_<MYSQL_SERVER_VERSION>_Auto_Generated_CA_Certificate / …_Server_Certificate（版本不含套件的尾巴；超過 64 個字就不放版本），
 * CA 自簽、序號 1，伺服器的序號 2、CA 簽的；從產生的時候起 10 年，RSA 2048、SHA-256，延伸欄位只有 critical 的 basicConstraints
 */
export function mysqlCerts(ver, keySeed, from = SIM_EPOCH - 400 * DAY) {
  const v = String(ver).replace(/-.*/, '');
  const name = (k) => { const n = `MySQL_Server_${v}_Auto_Generated_${k}_Certificate`; return n.length > 64 ? `MySQL_Server_Auto_Generated_${k}_Certificate` : n; };
  const to = from + 3650 * DAY;
  const ca = { cn: name('CA'), san: [], issuer: 'self', from, to, serial: '01', profile: 'mysql-ca', keySeed: keySeed + ':ca' };
  return { ca, server: { cn: name('Server'), san: [], issuer: ca.cn, from, to, serial: '02', profile: 'mysql', keySeed } };
}
/** FortiSandbox 的序號：型號的代碼（1000F 是 FSA1KF）、T、9 個數字（像 3000E 的 FSA3KET321000049） */
export const fsaSerial = (d) => `FSA1KFT${String(idNum(d.id) % 1000000000).padStart(9, '0')}`;
/**
 * FortiSandbox 的 OFTP（TCP 514）出示的裝置憑證：5.0.6 起預設是 Fortinet 的 CA2（fortinet-subca2001）簽的，CN 是這台的序號（FortiGate 從這裡讀出序號、存成 set cn）。
 * 主旨照 FortiGate 的出廠憑證（OU 換成 FortiSandbox）；OU、效期與延伸欄位都沒有查證
 */
export function fsaCert(d) {
  const sn = fsaSerial(d);
  return { cn: sn, dn: [['C', 'US'], ['ST', 'California'], ['L', 'Sunnyvale'], ['O', 'Fortinet'], ['OU', 'FortiSandbox'], ['CN', sn], ['emailAddress', 'support@fortinet.com']],
    san: [], issuer: 'fortinet-subca2001', from: SIM_EPOCH - 400 * DAY, to: Date.UTC(2038, 0, 19, 3, 14, 7), factory: true, keySeed: 'fsa:' + d.id };
}
/** Ubuntu 的 ssl-cert-snakeoil.pem：make-ssl-cert 在裝套件的時候產生，CN 與 SAN 是 hostname -f，10 年 */
export function snakeoilCert(d) {
  const h = hostOf(d), from = SIM_EPOCH - 400 * DAY;
  return { cn: h, san: [h], issuer: 'self', from, to: from + 3650 * DAY, profile: 'snakeoil', keySeed: d.id };
}

export function tlsCheck(state, client, server, host, deepBy, opts = {}) {
  // opts.ip：實際連到的位址。名稱被 DNS 過濾換成封鎖頁面的話，出示的是封鎖頁面的憑證
  const portal = server.kind === 'internet' && opts.ip === DNS_BLOCK_IP, real = portal ? blockCert() : certOf(server, host);
  // SSL deep inspection：FortiGate 先和網站完成 TLS，再用自己的 CA 簽一張同名的憑證給電腦
  const cert = deepBy && real ? { cn: host, san: [host], issuer: 'Fortinet_CA_SSL', from: real.from, to: real.to, resigned: deepBy.name } : real;
  if (!cert) return { ok: false, code: 35, msg: 'OpenSSL SSL_connect: SSL_ERROR_SYSCALL', why: `${server.name} 的 443 有在聽，但沒有設定 HTTPS 憑證，TLS 交握失敗` };
  const trust = new Set([...PUBLIC_CAS, ...(client.trust || [])]);
  if (portal && !cert.resigned) return { ok: false, cert, code: 60, msg: 'SSL certificate problem: unable to get local issuer certificate', why: `連到的是 FortiGuard 的封鎖頁面 ${DNS_BLOCK_IP}：它的憑證是「${cert.cn}」，不是 ${host} 的，瀏覽器會跳憑證警告` };
  if (certSelf(cert)) return { ok: false, cert, code: 60, msg: 'SSL certificate problem: self-signed certificate', why: `${server.name} 的憑證是自簽的（簽發者就是它自己），${client.name} 不信任${cert.factory ? '。網路設備的管理網頁出廠都是自簽憑證，正式環境要換成內部 CA 簽的' : ''}` };
  // 中繼 CA 簽的：要接得到信任的根憑證，伺服器又要把中繼憑證一起送出來（或用戶端自己去 AIA 抓）
  const root = !cert.resigned && INTERMEDIATES[cert.issuer];
  if (root) {
    if (!trust.has(root)) return { ok: false, cert, code: 60, msg: 'SSL certificate problem: unable to get local issuer certificate', why: `${server.name} 的憑證是中繼 CA「${cert.issuer}」簽的，它的根憑證「${root}」不在 ${client.name} 的信任清單裡` };
    const sent = !!((server.web && server.web.chain) || cert.chain);
    if (!sent && !(opts.aia ?? !isHeadless(client))) return { ok: false, cert, code: 60, msg: 'SSL certificate problem: unable to get local issuer certificate', why: `${server.name} 只送出網站自己的憑證，沒有附上中繼 CA「${cert.issuer}」的憑證：${client.name} 接不上信任鏈（瀏覽器會照 AIA 自己去下載，所以看起來正常；curl、Java、手機 App 這些用 OpenSSL 的程式就會失敗）。網站要安裝完整的憑證鏈 (fullchain)` };
  } else if (!trust.has(cert.issuer)) return { ok: false, cert, code: 60, msg: 'SSL certificate problem: unable to get local issuer certificate', why: cert.resigned ? `${cert.resigned} 做 SSL deep inspection：連線被它解密，電腦收到的是 FortiGate 用「Fortinet_CA_SSL」重新簽發的憑證，${client.name}沒有安裝這張 CA（要用群組原則發給每台電腦，或改用 certificate-inspection）` : `${server.name} 的憑證是「${cert.issuer}」簽的，${client.name} 的信任清單裡沒有這個 CA` };
  const now = deviceTime(state, client).ms;
  if (now < cert.from) return { ok: false, cert, code: 60, msg: 'SSL certificate problem: certificate is not yet valid', why: `${client.name} 的時鐘是 ${fmtDate(now)}，憑證 ${fmtDate(cert.from)} 才開始生效（用戶端的時間不對，也會讓憑證「還沒生效」）` };
  if (now > cert.to) return { ok: false, cert, code: 60, msg: 'SSL certificate problem: certificate has expired', why: `${server.name} 的憑證 ${fmtDate(cert.to)} 就到期了` };
  // 已經被撤銷：瀏覽器會查 CRL / OCSP；curl (OpenSSL) 預設不查
  if (cert.revoked && !(opts.aia === false || isHeadless(client))) return { ok: false, cert, code: 60, msg: 'SSL certificate problem: certificate revoked', why: `${server.name} 的憑證已經被 CA 撤銷（${cert.revoked}），${client.name} 查 CRL / OCSP 發現了。要重新申請一張新的憑證` };
  const names = cert.san && cert.san.length ? cert.san : [cert.cn];
  // 名稱很多（Wikimedia 的 41 個）的時候說明只列前五個
  const shown = names.length > 6 ? `${names.slice(0, 5).join('、')} 等 ${names.length} 個` : names.join('、');
  if (!names.some((n) => nameMatch(n, host))) return { ok: false, cert, code: 60, msg: `SSL: no alternative certificate subject name matches target host name '${host}'`, why: `憑證上的名稱是 ${shown}，網址用的是 ${host}` };
  return { ok: true, cert };
}

export function fmtDate(ms) {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`;
}
/** 憑證還有幾天到期（用模擬世界的時間） */
export const certDaysLeft = (state, cert) => Math.floor((cert.to - (SIM_EPOCH + (state.clock || 0) * 1000)) / DAY);
/** 由某個 CA 簽發一張新的憑證（有效一年） */
/**
 * ACME（Let's Encrypt）的 HTTP-01 驗證與續約：CA 從網際網路連 http://<網域>/.well-known/acme-challenge/<token>，
 * 一定要連到「這台」伺服器的 TCP 80（防火牆只開 443 的話就會 Timeout during connect）。
 * server.web.acme = { domain, publicIp }；成功就換成一張新的 90 天憑證（Let's Encrypt R11 簽的、送出完整的憑證鏈）
 * 回傳 { ok, lines: [certbot 的輸出] }
 */
export function acmeRenew(state, server, transact, { dry = false } = {}) {
  const a = server.web && server.web.acme;
  if (!a) return { ok: false, lines: ['No certificates found.'] };
  const inet = Object.values(state.devices).find((d) => d.kind === 'internet');
  const head = [`Processing /etc/letsencrypt/renewal/${a.domain}.conf`, dry ? `Simulating renewal of an existing certificate for ${a.domain}` : `Renewing an existing certificate for ${a.domain}`];
  const fail = (type, detail) => ({ ok: false, why: detail, lines: [...head, '', 'Certbot failed to authenticate some domains (authenticator: nginx). The Certificate Authority reported these problems:', `  Domain: ${a.domain}`, `  Type:   ${type}`, `  Detail: ${a.publicIp}: Fetching http://${a.domain}/.well-known/acme-challenge/kZb3yJ7p: ${detail}`, '', 'Hint: The Certificate Authority failed to download the challenge files from the temporary standalone webserver started by Certbot on port 80. Ensure that the listed domains point to this machine and that it can accept inbound connections from the internet.'] });
  if (!inet) return fail('dns', 'DNS problem: NXDOMAIN looking up A for ' + a.domain);
  const r = transact(state, inet.id, { proto: 'tcp', dst: parseIp(a.publicIp), dport: 80, srcIp: parseIp(inet.inet.client), quiet: true, bulk: false });
  if (!r.ok) return fail('connection', r.rst ? 'Connection refused' : 'Timeout during connect (likely firewall problem)');
  if (r.responder !== server.id) return fail('unauthorized', 'Invalid response from http://' + a.domain + '/.well-known/acme-challenge/kZb3yJ7p: 404（連到的是別台機器）');
  // 一定要轉到 nginx 用明碼聽的 80：轉到 443 的話，nginx 對沒有加密的要求回 400
  if (r.seenPort !== 80) return fail('unauthorized', `Invalid response from http://${a.domain}/.well-known/acme-challenge/kZb3yJ7p: ${r.seenPort === 443 ? '400（TCP 80 被轉到 443：那個埠只收 HTTPS，CA 送的是明碼的 HTTP）' : `404（TCP 80 被轉到 ${r.seenPort}，不是 nginx 的 80）`}`);
  if (!dry) { server.web.cert = issueCert(state, { cn: a.domain, san: [a.domain], issuer: "Let's Encrypt R11", days: 90 }); server.web.chain = true; }
  return { ok: true, lines: [...head, '', dry ? 'Congratulations, all simulated renewals succeeded:' : 'Congratulations, all renewals succeeded:', `  /etc/letsencrypt/live/${a.domain}/fullchain.pem (success)`] };
}

export function issueCert(state, { cn, san, issuer, days = 365 }) {
  const now = SIM_EPOCH + (state.clock || 0) * 1000;
  return { cn, san: san && san.length ? san : [cn], issuer, from: now - 3600000, to: now + days * DAY };
}
