// NSE（Nmap Scripting Engine）在 -sV 的時候：nmap 載入 script.db 裡 version 類的 46 個腳本，服務偵測之後對這一組主機跑（nse_main.lua 的 SCRIPT_SCAN）。
//   有相依的腳本排到後面的 runlevel（http-server-header 等 https-redirect、rpc-grind 等 rpcinfo），每個 runlevel 一個「NSE」進度（Initiating / Completed NSE）。
//   每個腳本拿到的是這個埠當時的一份複本（tcopy）；nmap.set_port_version 才會改到真正的結果（下一個 runlevel 與輸出看得到）。
// 照腳本與 nselib（comm、http、shortport、lpeg-utility、stdnse）的原始碼做了遊戲裡的埠會跑到的：
//   https-redirect、http-server-header、http-trane-info、hnap-info（先 http.identify_404）、vmware-version、skypev2-version、jdwp-version、fingerprint-strings，
//   UDP 的 snmp-info（SNMPv3 的 engine ID）與 tftp-version（pcap 收 tftpd 從另一個埠回的封包），
//   ONC RPC 的 rpcinfo（rpc.lua 的 Helper.RpcInfo：DUMP v4 → v3 → v2，結果記在 registry，用 Lua table 的順序把版本寫到其他埠）
//   與 rpc-grind（四個工作執行緒照 nmap-rpc 的順序送 NULL 呼叫，PROG_MISMATCH 的就是這個程式）。
//   ike-version（ike.lua：Aggressive Mode 三種、Main Mode 一種，回來的不是 Informational 才查 Vendor ID）。
//   其他腳本的 portrule 對不到遊戲裡的埠（mqtt-subscribe 還沒做）。
// 網路一樣走 net（ui/nmap-svnet.js）：connect / send / close，伺服器的回應由 net.io 排進來。

import { fmtIp } from '../engine/ip.js';
import { be32, u32 } from '../engine/oncrpc.js';
import { NSE_DB } from './nse-db.js';
import { NSE_SCRIPTS_DIR, runlevelsOf, argValue } from './nse-select.js';
import { nmapKexinit, sshPacket, parseKexinit, getU32 as sshU32, mpint as sshMpint } from './ssh-wire.js';
import { fpMd5Hex, fpSha256, fpSha1Hex } from '../engine/sshkeys.js';
import { md5Of } from '../engine/files.js';
import { certInfo } from '../engine/x509.js';
import { toHex } from '../engine/hash.js';
import { MAC_VENDOR } from '../engine/nmapsvc.js';

export { NSE_SCRIPTS_DIR };
/** script.db 裡 categories 有 version 的（照檔案裡的順序；-sV 一定會載入） */
export const VERSION_SCRIPTS = NSE_DB.filter((e) => e.cats.includes('version')).map((e) => e.name);
export const runlevels = runlevelsOf;
export const NSE_UA = 'Mozilla/5.0 (compatible; Nmap Scripting Engine; https://nmap.org/book/nse.html)';

// ───────────────────────── shortport ─────────────────────────
const HTTP_PORTS = [80, 443, 631, 7080, 8080, 8443, 8088, 5800, 3872, 8180, 8000];
const HTTP_SVCS = ['http', 'https', 'ipp', 'http-alt', 'https-alt', 'vnc-http', 'oem-agent', 'soap', 'http-proxy', 'caldav', 'carddav', 'webdav'];
const SSL_PORTS = [261, 271, 324, 443, 465, 563, 585, 636, 853, 989, 990, 992, 993, 994, 995, 2221, 2252, 2376, 3269, 3389, 4433, 4911, 5061, 5986, 6679, 6697, 8443, 9001, 8883];
const SSL_SVCS = ['ftps', 'ftps-data', 'ftps-control', 'https', 'https-alt', 'imaps', 'ircs', 'ldapssl', 'ms-wbt-server', 'pop3s', 'sip-tls', 'smtps', 'telnets', 'tor-orport'];
const okState = (P) => P.state === 'open' || P.state === 'open|filtered';
/** shortport.version_port_or_service(ports, services, protos)：埠號或服務名稱對得上、open 或 open|filtered、沒有被 Exclude、強度至少 7 */
const versionPort = (P, S, ports, svcs, protos) => protos.includes(P.protocol) && okState(P) && (ports.includes(P.number) || svcs.includes(P.ver.name))
  && !S.excluded(P.number, P.protocol) && S.intensity >= 7;
/** shortport.http：port_or_service(LIKELY_HTTP_PORTS, LIKELY_HTTP_SERVICES)，TCP、open 或 open|filtered */
const shortHttp = (P) => P.protocol === 'tcp' && okState(P) && (HTTP_PORTS.includes(P.number) || HTTP_SVCS.includes(P.ver.name));
/** shortport.ssl（沒有 host 的時候：不自己去探） */
const shortSsl = (P) => P.ver.tunnel === 'ssl' || ((P.protocol === 'tcp' || P.protocol === 'sctp') && okState(P) && (SSL_PORTS.includes(P.number) || SSL_SVCS.includes(P.ver.name)));

// ───────────────────────── lpeg-utility ─────────────────────────
const flat = (fp) => fp.split('\nSF:').join('');
/** escaped_quote：s[i] 是 " 的話，取出到下一個沒跳脫的 " 為止（\\ 與 \" 變成一個字，其他的 \x 原樣留著） */
function quoted(s, i) {
  if (s[i] !== '"') return null;
  let out = '';
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (c === '"') return { text: out, end: j + 1 };
    if (c === '\\') {
      const n = s[j + 1];
      if (n === '\\' || n === '"') { out += n; j++; continue; }
      if (n == null) return null;
      out += c + n; j++; continue;
    }
    out += c;
  }
  return null;
}
/** unescape：\t \r \n \0、\xHH，其他的 \ 拿掉 */
function unesc(q) {
  let out = '';
  for (let i = 0; i < q.length; i++) {
    const c = q[i];
    if (c !== '\\' || i + 1 >= q.length) { out += c; continue; }
    const n = q[++i];
    if (n === 't') out += '\t';
    else if (n === 'r') out += '\r';
    else if (n === 'n') out += '\n';
    else if (n === '0') out += '\0';
    else if (n === 'x') { let h = ''; while (h.length < 2 && /[0-9a-fA-F]/.test(q[i + 1] || '')) h += q[++i]; out += String.fromCharCode(parseInt(h || '0', 16)); }
    else out += n;
  }
  return out;
}
/** get_response：指紋裡某一個探測收到的回應（沒有是 null） */
export function fpResponse(fp, probe) {
  const s = flat(fp);
  const m = new RegExp(probe.replace(/[^\w]/g, '\\$&') + ',[0-9A-Fa-f]+,').exec(s);
  if (!m) return null;
  const q = quoted(s, m.index + m[0].length);
  return q ? unesc(q.text) : null;
}
/** parse_fp：指紋裡每一個 %r(探測,長度,"回應") */
export function parseFp(fp) {
  const s = flat(fp), out = new Map();
  let i = s.indexOf('%r(');
  if (i < 0) return out;
  i += 3;
  for (;;) {
    const c1 = s.indexOf(',', i);
    if (c1 <= i) break;
    let j = c1 + 1;
    const h0 = j;
    while (j < s.length && /[0-9A-F]/.test(s[j])) j++;
    if (j === h0 || s[j] !== ',') break;
    const q = quoted(s, j + 1);
    if (!q) break;
    out.set(s.slice(i, c1), unesc(q.text));
    if (!s.startsWith(')%r(', q.end)) break;
    i = q.end + 4;
  }
  return out;
}
/**
 * fingerprint-strings 的 strings()：連續至少 n 個「可以印的字元或一串空白（算一個，換成一個空白）」留下來，
 * 其他的（不到 n 個的可以印的字元接著控制字元）換成「\n    」；從頭比對到比不下去為止，一個都比不到是 null
 */
export function fpStrings(blob, n) {
  const pr = (x) => x >= 0x21 && x <= 0x7e, sp = (c) => c === ' ' || c === '\t';
  let pos = 0, out = '', any = false;
  for (;;) {
    let p = pos, units = 0, s = '';
    while (p < blob.length) {
      const c = blob[p];
      if (pr(c.charCodeAt(0))) { s += c; p++; units++; } else if (sp(c)) { while (p < blob.length && sp(blob[p])) p++; s += ' '; units++; } else break;
    }
    if (units >= n) { out += s; pos = p; any = true; continue; }
    p = pos;
    let k = 0;
    for (;;) {
      let q = p, m = 0;
      while (m < n - 1 && q < blob.length && pr(blob.charCodeAt(q))) { q++; m++; }
      let r = q;
      while (r < blob.length && !pr(blob.charCodeAt(r))) r++;
      if (r === q) break;
      p = r; k++;
    }
    if (!k) break;
    out += '\n    '; pos = p; any = true;
  }
  return any ? out : null;
}

// ───────────────────────── 輸出的格式 ─────────────────────────
/** 有 __tostring 的 Lua table：format_table 直接用 str（不再縮排），XML 照 tab（欄位）輸出 */
export class Tostr {
  constructor(tab, str) { this.tab = tab; this.str = str; }
}
/** format_table：表格（陣列或 Map）縮排成多行；陣列上另外掛的字串鍵（Lua table 同時有兩種鍵）排在陣列的元素後面 */
export function fmtTable(v, ind = '  ') {
  if (v instanceof Tostr) return v.str;
  if (v == null || typeof v !== 'object') return String(v);
  let s = '';
  if (Array.isArray(v)) {
    for (const x of v) s += '\n' + ind + fmtTable(x, ind + '  ');
    for (const k of Object.keys(v)) if (!/^\d+$/.test(k) && v[k] != null) s += '\n' + ind + k + ': ' + fmtTable(v[k], ind + '  ');
  }
  else for (const [k, x] of v) s += '\n' + ind + k + ': ' + fmtTable(x, ind + '  ');
  return s;
}
/** 腳本的輸出字串（ScriptResult::get_output_str）：有字串用字串，不然把表格排出來 */
export const scriptStr = (r) => (r.str != null ? r.str : r.tab != null ? fmtTable(r.tab) : '');
/** escape_for_screen：\t、\n 與可以印的留著，其他的寫成 \xHH */
const screenEsc = (s) => [...s].map((c) => { const x = c.charCodeAt(0); return c === '\t' || c === '\n' || (x >= 0x20 && x <= 0x7e) ? c : '\\x' + x.toString(16).toUpperCase().padStart(2, '0'); }).join('');
/** formatScriptOutput：「| 」開頭，最後一行「|_」，第一行接腳本名稱 */
export function scriptLines(r) {
  const s = screenEsc(scriptStr(r));
  if (!s) return null;
  const lines = s.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines.map((l, i) => (i < lines.length - 1 ? '| ' : '|_') + (i === 0 ? r.id + ': ' : '') + l).join('\n');
}
/** protect_xml：\t \r \n 與可以印的留著，其他的寫成 \xHH */
export const protectXml = (s) => [...s].map((c) => { const x = c.charCodeAt(0); return c === '\t' || c === '\r' || c === '\n' || (x >= 0x20 && x <= 0x7e) ? c : '\\x' + x.toString(16).toUpperCase().padStart(2, '0'); }).join('');

// ───────────────────────── 其他 ─────────────────────────
const ERRNO = { ECONNREFUSED: 111, ECONNRESET: 104, EHOSTUNREACH: 113, ENETUNREACH: 101, ETIMEDOUT: 110, EPIPE: 32, EIO: 5 };
const STRERR = { ECONNREFUSED: 'Connection refused', ECONNRESET: 'Connection reset by peer', EHOSTUNREACH: 'No route to host', ENETUNREACH: 'Network is unreachable', ETIMEDOUT: 'Connection timed out', EPIPE: 'Broken pipe', EIO: 'Input/output error' };
const errStr = (e) => (e && e !== 'TIMEOUT' ? `[${STRERR[e] || e} (${ERRNO[e] || 0})] ` : '');
const isPrint = (c) => { const x = c.charCodeAt(0); return x >= 0x20 && x <= 0x7e; };
const shown = (d) => (d.length < 80 ? ': ' + [...d].map((c) => (isPrint(c) ? c : '.')).join('') : '');
/**
 * nse_nsock.cc 的 hexify：95% 以上可以印就照原樣（不能印也不是空白的寫成 setw(3) 的「  \」加十進位），
 * 不然 16 個位元組一行：位移、十六進位、可以看的字元（每行後面換行）
 */
export function hexify(s) {
  const n = s.length;
  let pr = 0;
  for (const c of s) if (isPrint(c)) pr++;
  if (pr / n >= 0.95) return [...s].map((c) => (isPrint(c) || /[\t\n\v\f\r ]/.test(c) ? c : '  \\' + c.charCodeAt(0))).join('');
  let out = '';
  for (let i = 0; i < n; i += 16) {
    out += i.toString(16).padStart(8, '0') + ': ';
    for (let j = i; j < i + 16; j++) out += j < n ? s.charCodeAt(j).toString(16).padStart(2, '0') + ' ' : '   ';
    for (let j = i; j < i + 16 && j < n; j++) { const x = s.charCodeAt(j); out += x >= 0x21 && x <= 0x7e ? s[j] : ' '; }
    out += '\n';
  }
  return out;
}
/** stdnse.get_hostname */
const hostnameOf = (H) => H.targetname || (H.name !== '' && H.name) || H.ip;
/** url.parse 夠用的部分 */
function parseUrl(s) {
  const m = /^([a-zA-Z][\w+.-]*):\/\/(?:[^@/]*@)?(\[[^\]]*\]|[^/:?#]*)(?::(\d+))?([^?#]*)?(?:\?([^#]*))?/.exec(s);
  if (m) return { scheme: m[1].toLowerCase(), host: m[2].toLowerCase(), port: m[3] ? Number(m[3]) : null, path: m[4] || null, query: m[5] ?? null };
  const r = /^([^?#]*)(?:\?([^#]*))?/.exec(s);
  return { scheme: null, host: null, port: null, path: r[1] || null, query: r[2] ?? null };
}
/** url.parse：fragment、scheme、//authority（userinfo@host:port）、?query、;params，剩下的是 path（可能是空字串） */
function urlParse(str) {
  const o = { scheme: null, host: null, port: null, userinfo: null, query: null, params: null, path: '' };
  let s = String(str);
  s = s.replace(/#([\s\S]*)$/, () => '');
  s = s.replace(/^([A-Za-z0-9][A-Za-z0-9.+-]*):/, (m, x) => { o.scheme = x.toLowerCase(); return ''; });
  let auth = null;
  s = s.replace(/^\/\/([^/]*)/, (m, x) => { auth = x; return ''; });
  s = s.replace(/\?([\s\S]*)/, (m, x) => { o.query = x; return ''; });
  s = s.replace(/;([\s\S]*)/, (m, x) => { o.params = x; return ''; });
  o.path = s;
  if (auth != null) {
    auth = auth.replace(/^([^@]*)@/, (m, x) => { o.userinfo = x; return ''; });
    auth = auth.replace(/:(\d+)$/, (m, x) => { o.port = Number(x); return ''; });
    if (auth !== '') o.host = auth;
  }
  return o;
}
/** url.get_default_port */
const DEF_PORT = { http: 80, https: 443 };
/** url.escape：英文字母、數字與 _ . ~ - 以外的寫成 %xx */
const urlEscape = (s) => s.replace(/[^A-Za-z0-9_.~-]/g, (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'));
/** http.lua 的 parse_set_cookie：NAME=VALUE，後面的屬性名稱轉小寫，沒有值的（Secure、HttpOnly）是 true */
function parseSetCookie(v) {
  const parts = v.split(';'), m = /^\s*([^=]+?)\s*=\s*(.*?)\s*$/.exec(parts[0] || '');
  if (!m) return null;
  const c = { name: m[1], value: m[2] };
  for (const p of parts.slice(1)) {
    const x = /^\s*([^=]+?)\s*(?:=\s*(.*?)\s*)?$/.exec(p);
    if (x && x[1]) c[x[1].toLowerCase()] = x[2] ?? true;
  }
  return c;
}
/** url.absolute 的簡單版：相對路徑接在原來路徑的目錄後面 */
const absPath = (base, p) => (p.startsWith('/') ? p : base.replace(/[^/]*$/, '') + p);
/** clean_404：拿掉時間、日期、路徑（比較兩個「找不到」的頁面一不一樣） */
const clean404 = (b) => (b == null ? b : b.replace(/\d?\d:\d\d:\d\d/g, '').replace(/\d\d:\d\d/g, '').replace(/AM/g, '').replace(/am/g, '').replace(/PM/g, '').replace(/pm/g, '')
  .replace(/\d{8}/g, '').replace(/\d{4}-\d\d-\d\d/g, '').replace(/\d{4}\/\d\d\/\d\d/g, '').replace(/\d\d-\d\d-\d{4}/g, '').replace(/\d\d\/\d\d\/\d{4}/g, '')
  .replace(/\d{6}/g, '').replace(/\d\d-\d\d-\d\d/g, '').replace(/\d\d\/\d\d\/\d\d/g, '').replace(/\/[^ ]+/g, '').replace(/[a-zA-Z]:\\[^ ]+/g, ''));
const VMWARE_SOAP = '<soap:Envelope xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Header><operationID>00000001-00000001</operationID></soap:Header><soap:Body><RetrieveServiceContent xmlns="urn:internalvim25"><_this xsi:type="ManagedObjectReference" type="ServiceInstance">ServiceInstance</_this></RetrieveServiceContent></soap:Body></soap:Envelope>';
const HNAP_EL = { Type: 'Type', DeviceName: 'Device', VendorName: 'Vendor', ModelDescription: 'Description', ModelName: 'Model', FirmwareVersion: 'Firmware', PresentationURL: 'Presentation URL', string: 'SOAPACTIONS', SubDeviceURLs: 'Sub Device URLs' };

// ── ike.lua ──
const IKE_ENC = { des: [0x80010001], '3des': [0x80010005], 'aes/128': [0x80010007, 0x800e0080], 'aes/192': [0x80010007, 0x800e00c0], 'aes/256': [0x80010007, 0x800e0100] };
const IKE_AUTH = { psk: 0x80030001, rsa: 0x80030003, Hybrid: 0x8003fadd, XAUTH: 0x8003fde9 };
const IKE_HASH = { md5: 0x80020001, sha1: 0x80020002 };
const IKE_GROUP = { 768: 0x80040001, 1024: 0x80040002, 1536: 0x80040005 };
const be16s = (n) => String.fromCharCode((n >> 8) & 255, n & 255);
const be32s = (n) => String.fromCharCode((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const BYTES = Array.from({ length: 256 }, (_, i) => String.fromCharCode(i)).join('');
/** ike.request：ISAKMP 標頭、SA（一個提案、所有的轉換）、Aggressive mode 再加上 KE、Nonce、ID（USER_FQDN） */
function ikeRequest(A, port, mode, ts, dh, id) {
  let tr = '';
  ts.forEach((t, i) => {
    const e = IKE_ENC[t.enc], last = i === ts.length - 1;
    const x = String.fromCharCode(last ? 0 : 3, 0) + be16s(e.length > 1 ? 0x28 : 0x24) + String.fromCharCode(i + 1, 1, 0, 0)
      + be32s(e[0]) + be32s(IKE_HASH[t.hash]) + be32s(IKE_AUTH[t.auth]) + be32s(IKE_GROUP[t.group]) + (e.length > 1 ? be32s(e[1]) : '')
      + be32s(0x800b0001) + be32s(0x000c0004) + be32s(0x00007080);
    tr += x;
  });
  let ag = '';
  if (mode === 'Aggressive') {
    const kl = dh === 1 ? 96 : dh === 2 ? 128 : 192;
    ag = '\x0a\0' + be16s(kl + 4) + A.randomString(kl, BYTES) + '\x05\0' + be16s(24) + A.randomString(20, BYTES)
      + '\0\0' + be16s(id.length + 8) + String.fromCharCode(3, 17) + be16s(port) + id;
  }
  const l = 48 + tr.length + ag.length;
  return A.randomString(8, BYTES) + '\0'.repeat(8) + String.fromCharCode(1, 0x10, mode === 'Main' ? 2 : 4, 0) + be32s(0) + be32s(l)
    + String.fromCharCode(mode === 'Aggressive' ? 4 : 0, 0) + be16s(20 + tr.length) + be32s(1) + be32s(1)
    + String.fromCharCode(0, 0) + be16s(8 + tr.length) + String.fromCharCode(1, 1, 0, ts.length) + tr + ag;
}

/** ike-version 在 action 的 for 迴圈出錯時，nse_main 用 debug.traceback 印的（-d） */
const IKE_NIL_TRACE = "attempt to index a nil value\nstack traceback:\n\t[C]: in for iterator 'for iterator'\n"
  + '\t/usr/bin/../share/nmap/scripts/ike-version.nse:147: in function </usr/bin/../share/nmap/scripts/ike-version.nse:117>\n\t(...tail calls...)';
/**
 * nselib/data/ike-fingerprints.lua（Simplified BSD；Jesper Kueckelhahn、Roy Hills）裡遊戲的設備回得出來、對得上的幾列，照檔案的順序。
 * vendor 類的對上了只記第一個；attribute 類的對上了換下一個 Vendor ID；vid_ordering 類（Cisco 的順序）遊戲裡沒有對得上的
 */
const IKE_FP = [
  { category: 'vendor', vendor: 'Fortinet FortiGate', version: 'v5', ostype: 'Fortigate v5', devicetype: 'Network Security Appliance', cpe: 'cpe:/h:fortinet:fortigate', fp: /^8299031757a36082c6a621de..../ },
  { category: 'attribute', text: 'IKE FRAGMENTATION', fp: /^4048b7d56ebce88525e7de7f00d6c2d3/ },
  { category: 'attribute', text: 'Dead Peer Detection v1.0', fp: /^afcad71368a1f1c96b8696fc77570100/ },
];
const IKE_PAYLOAD = { 0: 'None', 1: 'SA', 3: 'Transform', 4: 'Key Exchange', 5: 'ID', 8: 'Hash', 10: 'Nonce', 13: 'VID' };
/** ike.lua 的 response：交換的類型不是 Informational 就算成功；extract_payloads 沿著 next payload 走（-d2 印每個酬載），VID 查指紋 */
function ikeResponse(A, pkt) {
  if (pkt.length <= 19) return { success: false };
  const mode = { 2: 'Main', 4: 'Aggressive', 5: 'Informational' }[pkt.charCodeAt(18)];
  if (mode === 'Informational') return { success: false };
  const hdrs = {};
  if (pkt.length >= 29) {
    let txt = IKE_PAYLOAD[pkt.charCodeAt(16)], i = 28;
    while (txt && txt !== 'None' && i < pkt.length) {
      const np = pkt.charCodeAt(i), len = (pkt.charCodeAt(i + 2) << 8) | pkt.charCodeAt(i + 3);
      const hex = Array.from(pkt.slice(i + 4, i + len), (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
      A.debug(2, txt === 'VID' ? `IKE: Found IKE Header: ${txt} - ${hex}` : `IKE: Found IKE Header: ${txt}`);
      (hdrs[txt] ||= []).push(hex);
      i += len; txt = IKE_PAYLOAD[np];
    }
  }
  return { success: true, mode, info: ikeLookup(A, hdrs.VID) };
}
/** ike.lua 的 lookup：沒有 Vendor ID 回傳空的表；每個 Vendor ID 走過整個指紋檔，最後看 Vendor ID 的順序 */
function ikeLookup(A, vids) {
  if (!vids) return {};
  A.debug(1, 'ike: Loading fingerprints: /usr/bin/../share/nmap/nselib/data/ike-fingerprints.lua');
  const info = { vendor: null, attribs: [] };
  for (const v of vids) {
    for (const r of IKE_FP) {
      if (!r.fp.test(v)) continue;
      if (r.category === 'vendor') {
        A.debug(2, `IKE: Fingerprint: ${v} matches ${(r.vendor ? r.vendor + ' ' : '') + (r.version || '')}`);
        if (!info.vendor) info.vendor = r;
      } else { info.attribs.push(r); A.debug(2, `IKE: Attribute: ${v} matches ${r.text}`); break; }
    }
  }
  return info;
}

/** snmp-info 送的（取自 nmap-service-probes 的 SNMPv3GetRequest） */
const SNMPV3_GET = '\x30\x3a\x02\x01\x03\x30\x0f\x02\x02\x4a\x69\x02\x03\0\xff\xe3\x04\x01\x04\x02\x01\x03\x04\x10\x30\x0e\x04\0\x02\x01\0\x02\x01\0\x04\0\x04\0\x04\0\x30\x12\x04\0\x04\0\xa0\x0c\x02\x02\x37\xf0\x02\x01\0\x02\x01\0\x30\0';
/** nselib/data/enterprise_numbers.txt 裡遊戲用得到的幾家 */
const ENTERPRISE = { 9: 'ciscoSystems', 318: 'American Power Conversion Corp.', 2636: 'Juniper Networks, Inc.', 8072: 'net-snmp', 12356: 'Fortinet, Inc.' };
/** snmp.decode（asn1.lua）：SEQUENCE 是陣列、INTEGER 是數字、OCTET STRING 是字串；其他的照原樣（內容的字串） */
function snmpDecode(buf) {
  const dec = (b, p) => {
    if (p + 2 > b.length) return null;
    const tag = b.charCodeAt(p) & 255;
    let len = b.charCodeAt(p + 1) & 255, q = p + 2;
    if (len & 0x80) { const n = len & 0x7f; len = 0; for (let i = 0; i < n; i++) len = len * 256 + (b.charCodeAt(q + i) & 255); q += n; }
    if (q + len > b.length) return null;
    const body = b.slice(q, q + len);
    let v = body;
    if (tag === 0x02 || tag === 0x41 || tag === 0x42 || tag === 0x43) {
      v = 0;
      for (let i = 0; i < body.length; i++) v = v * 256 + (body.charCodeAt(i) & 255);
      if (tag === 0x02 && body.length && body.charCodeAt(0) & 0x80) v -= 2 ** (8 * body.length);
    } else if (tag === 0x30 || (tag & 0xe0) === 0xa0) {
      v = [];
      for (let k = 0; k < body.length;) { const r = dec(body, k); if (!r) break; v.push(r.v); k = r.end; }
    }
    return { v, end: q + len };
  };
  const r = dec(buf, 0);
  return r && Array.isArray(r.v) ? r.v : null;
}
/** datetime.format_time：1d02h03m04s，前面是 0 的單位不印 */
function formatTime(sec) {
  const s = sec % 60, m = Math.floor(sec / 60) % 60, h = Math.floor(sec / 3600) % 24, d = Math.floor(sec / 86400);
  const t = `${d}d${String(h).padStart(2, '0')}h${String(m).padStart(2, '0')}m${String(s).padStart(2, '0')}s`;
  const k = t.search(/[1-9]/);
  return k < 0 ? '0s' : t.slice(k);
}
/** nselib/data/tftp-fingerprints.lua 裡遊戲的 tftpd 會對到的（tftpd-hpa 是從 netkit 改的，找不到檔案的訊息一樣） */
const TFTP_FP = { 5: [{ errcode: 1, errmsg: 'File not found.', product: { p: 'Enistic zone controller tftpd' } }, { errcode: 1, errmsg: 'File not found', product: { p: 'Netkit tftpd or atftpd', cpe: ['cpe:/a:netkit:netkit', 'cpe:/a:lefebvre:atftpd'] } }] };
/** tftp-version 的 parse：至少 4 個位元組；ERROR 的訊息到 0 為止 */
function tftpParse(buf, rport, A) {
  if (buf.length < 4) { A.debug(1, `Packet was ${buf.length} bytes, but TFTP packets are a minimum of 4 bytes.`); return null; }
  const op = ((buf.charCodeAt(0) & 255) << 8) | (buf.charCodeAt(1) & 255), num = ((buf.charCodeAt(2) & 255) << 8) | (buf.charCodeAt(3) & 255);
  const ret = new Map([['opcode', op], ['errcode', num], ['length', buf.length], ['rport', rport]]);
  if (op === 3) { if (num !== 1) A.debug(1, `DATA packet should have a block number of 1, not ${num}.`); if (buf.length > 516) A.debug(1, `DATA packet should be 0 to 512 bytes, but is ${buf.length} bytes.`); else ret.set('errmsg', buf.slice(4)); }
  else if (op === 5 || op === 4) { const z = buf.indexOf('\0', 4); ret.set('errmsg', buf.slice(4, z < 0 ? buf.length : z)); if (z !== buf.length - 1) A.debug(1, 'ERROR packet does not end with a zero byte.'); }
  else if (op === 1 || op === 2) { const z = buf.indexOf('\0', 2); ret.set('errmsg', buf.slice(2, z < 0 ? buf.length : z)); }
  else { A.debug(1, `Unexpected opcode ${op} received.`); return null; }
  return ret;
}

// ───────────────────────── ONC RPC（nselib/rpc.lua） ─────────────────────────
/**
 * nmap-rpc（rpc-grind 一行一行照順序試）：檔案最前面的 25 筆是 100000–100024 連號的，遊戲裡的 RPC 程式都在這裡面（nfs_acl 只有 rpcinfo 要名稱）；
 * 名稱（Util.ProgNumberToName）只帶遊戲裡的 RPC 程式用得到的
 */
const NMAP_RPC_HEAD = Array.from({ length: 25 }, (_, i) => 100000 + i);
const NMAP_RPC_NAME = { 100000: 'rpcbind', 100003: 'nfs', 100005: 'mountd', 100021: 'nlockmgr', 100024: 'status', 100227: 'nfs_acl' };
/** Portmap.AcceptMsg / RejectMsg */
const RPC_ACCEPT_MSG = ['RPC executed successfully.', "remote hasn't exported program.", "remote can't support version.", "program can't support procedure.", "procedure can't decode params.", 'errors like memory allocation failure.'];
const RPC_REJECT_MSG = ['RPC version number != 2.', "remote can't authenticate caller."];
/** Comm:EncodePacket（CreateHeader 的 AUTH_NULL；TCP 前面加記錄標記，只有一段） */
const rpcPacket = (proto, xid, prog, vers, proc) => {
  const b = be32(xid) + be32(0) + be32(2) + be32(prog) + be32(vers) + be32(proc) + be32(0) + be32(0) + be32(0) + be32(0);
  return proto === 'udp' ? b : be32(0x80000000 + b.length) + b;
};
/**
 * Lua 5.4（Ubuntu 的 nmap 用系統的 liblua5.4）的 table 用 pairs 走整數鍵的順序（ltable.c）：RPC 的程式號碼離 1 太遠，都放在雜湊的部分；
 * 主位置是 k % ((節點數 - 1) | 1)（hashint）。撞到了從 lastfree 往前找空的節點（getfreepos）：原來那個在自己的主位置就留著、新的放到空的接在鏈上，
 * 不在自己主位置的那個搬到空的、新的拿主位置；找不到空的就 rehash（節點數是放得下全部的 2 的次方，舊的照節點的順序重新插入）。
 * pairs（luaH_next）照節點的順序走。keys 是第一次插入的順序
 */
export function luaIntOrder(keys) {
  let size = 0, nodes = [], lastfree = 0;
  const mp = (k) => (size ? k % ((size - 1) | 1) : 0);
  const insert = (k) => {
    let m = mp(k);
    if (size === 0 || nodes[m].key != null) {
      let f = -1;
      while (size && lastfree > 0) { lastfree--; if (nodes[lastfree].key == null) { f = lastfree; break; } }
      if (f < 0) { // rehash：totaluse 是現有的加這一個（luaO_ceillog2 取 2 的次方）
        const old = nodes, n = old.filter((x) => x.key != null).length + 1;
        size = 1; while (size < n) size *= 2;
        nodes = Array.from({ length: size }, () => ({ key: null, next: 0 }));
        lastfree = size;
        for (const o of old) if (o.key != null) insert(o.key);
        insert(k);
        return;
      }
      const other = mp(nodes[m].key);
      if (other !== m) { // 撞到的不在自己的主位置：搬到空的節點，接好鏈
        let prev = other;
        while (prev + nodes[prev].next !== m) prev += nodes[prev].next;
        nodes[prev].next = f - prev;
        nodes[f] = { key: nodes[m].key, next: nodes[m].next };
        if (nodes[m].next !== 0) { nodes[f].next += m - f; nodes[m].next = 0; }
        nodes[m].key = null;
      } else {
        if (nodes[m].next !== 0) nodes[f].next = m + nodes[m].next - f;
        nodes[m].next = f - m;
        m = f;
      }
    }
    nodes[m].key = k;
  };
  for (const k of keys) insert(k);
  return nodes.filter((x) => x.key != null).map((x) => x.key);
}
/** rpcinfo 那一行（"%-7d %-10s %5d/%-4s  %s"） */
const rpcHeader = (d) => {
  // Comm:DecodeHeader：被拒絕的只有 denied_state；驗證器的長度照原始碼減 8 才跳過（AUTH_NULL 是 0：不跳）
  if (d.length < 12) return null;
  const h = { xid: u32(d, 0), type: u32(d, 4), state: u32(d, 8), denied: null, accept: null };
  if (h.state === 1) { h.denied = u32(d, 12); return h; }
  const vl = u32(d, 16), a = u32(d, 20 + Math.max(0, vl - 8));
  h.accept = a < 0 ? null : a;
  return h;
};
/**
 * rpc-grind 的 rpcGrinder（一個工作執行緒）：自己一條連線（有 root 綁保留埠），xid 是 math.random(123456789) 每送一次加 1，
 * 版本是 math.random(12345, 123456789)（幾乎不可能支援：對的程式回 PROG_MISMATCH 與最低、最高版本）；程式號碼照 nmap-rpc 的順序跟其他執行緒輪流拿
 */
function* rpcGrinder(W, next, result) {
  let xid = W.random(123456789);
  const version = W.random(12345, 123456789);
  const c = yield* W.rpcConnect();
  if (!c.ok) { W.debug(1, `Connect(): ${c.err}`); return; }
  for (let number; (number = next()) != null;) {
    if (result.found) break;
    xid += 1;
    if (!W.send(c.k, rpcPacket(W.proto, xid, number, version, 0))) { W.debug(1, 'SendPacket(): Socket closed'); return; }
    const r = yield* W.rpcRecv(c.k);
    if (!r.ok) { W.debug(1, `ReceivePacket(): ${r.err}`); return; }
    const h = rpcHeader(r.data);
    if (!h) continue;
    if (h.xid !== xid) W.debug(1, 'XID mismatch.');
    if (h.accept === 2) result.found = { number, low: u32(r.data, r.data.length - 8), high: u32(r.data, r.data.length - 4) };
    else if (h.accept !== 1) W.debug(1, `returned ${h.accept ?? 'nil'} accept state for ${number} program number.`);
  }
}
const rpcRow = (prog, vers, port, proto) => `${String(prog).padEnd(7)} ${vers.join(',').padEnd(10)} ${String(port).padStart(5)}/${proto.padEnd(4)}  ${NMAP_RPC_NAME[prog] || ''}`;

// ───────────────────────── 腳本 ─────────────────────────
// rule(H, P, S) → 要不要跑；action(A, H, P) 是產生器（yield* A 的網路函式），回傳 { tab?, str? } 或 undefined（沒有輸出）
// ───────────────────────── SSH（nselib/ssh1.lua、ssh2.lua） ─────────────────────────
/** shortport.ssh：22、2222、55554、22222、2382、830 或服務是 ssh / netconf-ssh */
const SSH_PORTS = [22, 2222, 55554, 22222, 2382, 830];
const shortSsh = (H, P) => P.protocol === 'tcp' && okState(P) && (SSH_PORTS.includes(P.number) || ['ssh', 'netconf-ssh'].includes(P.ver.name));
/** ssh2.lua 的 check_packet_length（整個封包），ssh1.lua 的（SSH 1：padding 湊到 8 的倍數） */
const ssh2Len = (b) => (b.length < 4 ? null : sshU32(b, 0) + 4 > b.length ? null : sshU32(b, 0) + 4);
const ssh1Len = (b) => { if (b.length < 4) return null; const n = sshU32(b, 0), t = 4 + n + 8 - (n % 8); return t > b.length ? null : t; };
/** transport.payload：長度對不上是 null */
const sshPayload = (pk) => { const len = sshU32(pk, 0), pad = pk.charCodeAt(4); return len !== pk.length - 4 ? null : pk.slice(5, 5 + len - pad - 1); };
const hexOf = (s) => [...s].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
const bnTobin = (s) => s.replace(/^\0+/, '');
const bnDec = (s) => (bnTobin(s) ? BigInt('0x' + hexOf(bnTobin(s))).toString() : '0');
const bnBits = (s) => { const b = bnTobin(s); return b ? (b.length - 1) * 8 + b.charCodeAt(0).toString(2).length : 0; };
/** 主機金鑰的摘要：MD5（16 個位元組）、SHA256（base64，去掉 =）、SHA-1（20 個位元組）—— engine/sshkeys.js 的同一套，和 ssh、ssh-keygen 看到的一樣 */
const keyMd5 = (raw) => fpMd5Hex(btoa(raw)).toLowerCase();
const keySha256 = (raw) => fpSha256(btoa(raw)).slice(7);
/** ssh1.fetch_host_key：送 SSH-1.5 的版本字串，收 SSH_SMSG_PUBLIC_KEY 的主機金鑰（只有 SSH 1 的伺服器會給） */
function* sshFetch1(A) {
  const k = yield* A.sock();
  if (!k) return null;
  let r = yield* A.recvLines(k, 1);
  if (!r.ok) { A.close(k); return null; }
  A.send(k, 'SSH-1.5-Nmap-SSH1-Hostkey\r\n');
  r = yield* A.recvBuf(k, ssh1Len);
  A.close(k);
  if (!r.ok) return null;
  const d = r.data, len = sshU32(d, 0), pad = 8 - (len % 8);
  if (pad + len + 4 !== d.length) return null;
  let q = 4 + pad;
  if (d.charCodeAt(q) !== 2) return null;
  q += 1 + 8 + 4;
  const mp = () => { const bits = (d.charCodeAt(q) << 8) | d.charCodeAt(q + 1), v = d.slice(q + 2, q + 2 + Math.ceil(bits / 8)); q += 2 + Math.ceil(bits / 8); return v; };
  mp(); mp();
  const bits = sshU32(d, q); q += 4;
  const e = mp(), n = mp(), fp = bnTobin(n) + bnTobin(e);
  return { type: 'rsa1', alg: 'RSA1', bits, fp, key: `${bnDec(e)} ${bnDec(n)}`, full: `${bits} ${bnDec(e)} ${bnDec(n)}` };
}
const NMAP_HOSTKEY_KEX = 'diffie-hellman-group1-sha1,diffie-hellman-group14-sha1,diffie-hellman-group14-sha256,diffie-hellman-group16-sha512,diffie-hellman-group-exchange-sha1,diffie-hellman-group-exchange-sha256';
/**
 * ssh2.fetch_host_key：只提出這一種主機金鑰的 KEXINIT；伺服器的清單裡沒有就算了（socket 沒關，等垃圾回收）。
 * 金鑰交換照伺服器的清單挑 group1 → group14 → group16 → group-exchange（ssh2.lua 看的是伺服器的清單，不是協商的結果）
 */
function* sshFetch2(A, keyType) {
  const k = yield* A.sock();
  if (!k) return null;
  let r = yield* A.recvLines(k, 1);
  if (!r.ok) { A.close(k); return null; }
  A.send(k, 'SSH-2.0-Nmap-SSH2-Hostkey\r\n');
  A.send(k, nmapKexinit({ hk: keyType, kex: NMAP_HOSTKEY_KEX }, A.rbytes));
  r = yield* A.recvBuf(k, ssh2Len);
  if (!r.ok) { A.close(k); return null; }
  const ki = parseKexinit(sshPayload(r.data)) || {};
  if (!String(ki.server_host_key_algorithms ?? 'nil').includes(keyType)) { A.debug(2, `Hostkey type '${keyType}' not supported by server.`); A.keep(k); return null; }
  const kex = String(ki.kex_algorithms);
  let size = 0, gex = false;
  if (kex.includes('diffie-hellman-group1-')) size = 128;
  else if (kex.includes('diffie-hellman-group14-')) size = 256;
  else if (kex.includes('diffie-hellman-group16-')) size = 512;
  else if (kex.includes('diffie-hellman-group-exchange-')) {
    // SSH_MSG_KEX_DH_GEX_REQUEST：min 1024、n 1024、max 8192
    A.send(k, sshPacket(String.fromCharCode(34) + '\0\0\x04\0' + '\0\0\x04\0' + '\0\0\x20\0', A.rbytes(8)));
    r = yield* A.recvBuf(k, ssh2Len);
    if (!r.ok) { A.close(k); return null; }
    const g = sshPayload(r.data);
    if (!g || g.charCodeAt(0) !== 31) { A.close(k); return null; }
    size = sshU32(g, 1); gex = true;
  } else { A.debug(2, 'No shared KEX methods supported by server'); A.keep(k); return null; }
  // e = g^x mod p（x 是 q 位元的亂數）
  const e = String.fromCharCode(A.random(254)) + A.rbytes(size - 1);
  A.send(k, sshPacket(String.fromCharCode(gex ? 32 : 30) + sshMpint(e), A.rbytes(8)));
  r = yield* A.recvBuf(k, ssh2Len);
  if (!r.ok) { A.close(k); return null; }
  const rep = sshPayload(r.data) || '';
  if (rep.charCodeAt(0) !== (gex ? 33 : 31)) { A.close(k); return null; }
  const klen = sshU32(rep, 1), raw = rep.slice(5, 5 + klen);
  const field = (n) => { let q = 0, v = ''; for (let i = 0; i <= n; i++) { const l = sshU32(raw, q); v = raw.slice(q + 4, q + 4 + l); q += 4 + l; } return v; };
  let alg = null, bits = null;
  if (keyType === 'ssh-dss') { alg = 'DSA'; bits = bnBits(field(1)); }
  else if (keyType === 'ssh-rsa') { alg = 'RSA'; bits = bnBits(field(2)); }
  else if (/^ecdsa-sha2-nistp/.test(keyType)) { alg = 'ECDSA'; bits = keyType.slice(-3); }
  else if (keyType === 'ssh-ed25519') { alg = 'ED25519'; bits = '256'; }
  A.close(k);
  return { type: keyType, alg, bits, fp: raw, key: btoa(raw), full: `${keyType} ${btoa(raw)}` };
}
/** ssh1.fingerprint_hex / fingerprint_base64 / fingerprint_bubblebabble / fingerprint_visual */
const fpHex = (key) => `${key.bits} ${keyMd5(key.fp).match(/../g).join(':')} (${key.alg})`;
const fpB64 = (key) => `${key.bits} SHA256:${keySha256(key.fp)} (${key.alg})`;
function fpBubble(key) {
  const fp = fpSha1Hex(btoa(key.fp)).match(/../g).map((h) => parseInt(h, 16)), V = 'aeiouy', K = 'bcdfghklmnprstvzx';
  let s = 'x', seed = 1;
  for (let i = 0; i < fp.length + 2; i += 2) {
    if (i < fp.length - 1 || (fp.length / 2) % 2 !== 0) {
      const a = fp[i];
      s += V[(((a >> 6) & 3) + seed) % 6] + K[(a >> 2) & 15] + V[((a & 3) + Math.floor(seed / 6)) % 6];
      if (i < fp.length - 1) { const b = fp[i + 1]; s += K[(b >> 4) & 15] + '-' + K[b & 15]; seed = (seed * 5 + a * 7 + b) % 36; }
    } else s += V[seed % 6] + K[16] + V[Math.floor(seed / 6)];
  }
  return `${key.bits} ${s}x (${key.alg})`;
}
function fpVisual(key) {
  const fp = keyMd5(key.fp).match(/../g).map((h) => parseInt(h, 16)), X = 17, Y = 9, ch = ' .o+=*BOX@%&#/^SE';
  const f = Array.from({ length: X }, () => new Array(Y).fill(0));
  let x = 8, y = 4;
  f[x][y] = ch.length - 2;
  for (let input of fp) {
    for (let j = 0; j < 4; j++) {
      x += input & 1 ? 1 : -1; y += input & 2 ? 1 : -1;
      x = Math.min(Math.max(x, 0), X - 1); y = Math.min(Math.max(y, 0), Y - 1);
      if (f[x][y] < ch.length - 3) f[x][y]++;
      input >>= 2;
    }
  }
  f[x][y] = ch.length - 1;
  let s = `\n+--[${String(key.alg).padStart(4)} ${String(key.bits).padStart(4)}]----+\n`;
  for (let j = 0; j < Y; j++) { s += '|'; for (let i = 0; i < X; i++) s += ch[f[i][j]]; s += '|\n'; }
  return s + '+-----------------+\n';
}
/** ipOps.compare_ip(a, "lt", b) */
const ipNum = (s) => s.split('.').reduce((a, b) => a * 256 + +b, 0);

// ───────────────────────── http 腳本共用 ─────────────────────────
/** tonumber：不是數字是 null */
const tonum = (v) => (v == null || typeof v === 'object' || String(v).trim() === '' || isNaN(Number(v)) ? null : Number(v));
/** stdnse.format_output 的內層：name 是標題，字串一行一行縮兩格（照「([^\r\n]-)\n」切，\r 前面的字會掉），子表格再縮兩格 */
function fmtOutSub(dbg, ok, data, indent) {
  if (!data.length) return '';
  let out = indent ? '' : '\n', prefix = '';
  if (!ok) { if (dbg < 1) return null; prefix = 'ERROR: '; }
  const ind = '  '.repeat((indent || []).length);
  if (data.name != null) out += data.warning != null && dbg > 0 ? `${ind}${prefix}${data.name} (WARNING: ${data.warning})\n` : `${ind}${prefix}${data.name}\n`;
  else if (data.warning != null && dbg > 0) out += `${ind}${prefix}(WARNING: ${data.warning})\n`;
  data.forEach((v, i) => {
    if (v != null && typeof v === 'object') out += fmtOutSub(dbg, ok, v, [...(indent || []), i === data.length - 1]) ?? '';
    else if (typeof v === 'string') { const s = v.endsWith('\n') ? v : v + '\n'; for (const m of s.matchAll(/([^\r\n]*?)\n/g)) out += `${ind}  ${prefix}${m[1]}\n`; }
  });
  return out;
}
/** stdnse.format_output(status, data)：status 是 false 的只有 -d 才印（每行前面加 ERROR:） */
export function formatOutput(dbg, ok, data) {
  const d = typeof data === 'string' ? [data] : data;
  if (!(typeof data === 'string' ? data.length : d.length)) return null;
  const r = fmtOutSub(dbg, ok, d, null);
  return r == null || r === '' || r === '\n' ? null : r;
}
/** tab.dump：每一欄補空白到那一欄最寬（每一列最後一格不補），格子之間兩個空白，每列一個換行 */
function tabDump(rows) {
  const w = [];
  for (const r of rows) r.forEach((c, x) => { if (c != null && (w[x] == null || c.length > w[x])) w[x] = c.length; });
  return rows.map((r) => r.map((c, x) => { const e = c ?? ''; return x < r.length - 1 ? e + ' '.repeat(w[x] - e.length) : e; }).join('  ') + '\n').join('');
}
/** http.parse_www_authenticate（RFC 2617 的 challenge 清單）：不合格式是 null */
// eslint-disable-next-line no-control-regex
const AUTH_TOKEN = /[^\x00-\x1f()<>@,;:\\"/?={} \t[\]\x7f-\xff]+/y;
function authChallenges(s) {
  const skip = (p) => { while (p < s.length && (s[p] === ' ' || s[p] === '\t')) p++; return p; };
  const token = (p) => { p = skip(p); AUTH_TOKEN.lastIndex = p; const m = AUTH_TOKEN.exec(s); return m ? [p + m[0].length, m[0]] : null; };
  const quoted = (p) => {
    if (s[p] !== '"') return null;
    p = skip(p + 1);
    let out = '';
    while (p < s.length && s[p] !== '"') {
      let c = s[p];
      if (c === '\\') { if (p < s.length - 1) { p++; c = s[p]; } else return null; }
      out += c; p++;
    }
    return p >= s.length ? null : [p + 1, out];
  };
  const one = (p) => {
    const t = token(p);
    if (!t) return null;
    const scheme = t[1], params = {};
    let q = skip(t[0]);
    while (q < s.length - 1) {
      const n = token(q);
      if (!n) return [skip(q + 1), { scheme, params: null }];
      let tp = skip(n[0]);
      if (s[tp] !== '=') break;
      tp = skip(tp + 1);
      const v = s[tp] === '"' ? quoted(tp) : token(tp);
      if (!v || Object.prototype.hasOwnProperty.call(params, n[1])) return null;
      params[n[1]] = v[1];
      q = skip(v[0]);
      if (s[q] === ',') { q = skip(q + 1); if (q >= s.length) return null; }
    }
    return [q, { scheme, params }];
  };
  const out = [];
  for (let p = 0; p < s.length;) { const r = one(p); if (!r) return null; out.push(r[1]); p = r[0]; }
  return out;
}
/** http-favicon 的 parseIcon：每個 <link …> 讀屬性（rel 與 href 是整個函式共用的，上一個 link 的值會留著），rel 裡有 icon 這個字就用它的 href */
function parseIcon(body) {
  const LINK = /<\s*[Ll][Ii][Nn][Kk]\s/g, ATTR = /\s*([A-Za-z0-9]+)\s*=\s*(["'])([\s\S]*?)\2/y;
  let i = 0, rel = null, href = null;
  for (;;) {
    LINK.lastIndex = i;
    const m = LINK.exec(body);
    if (!m) return null;
    i = m.index + m[0].length;
    for (let j = i; ;) {
      ATTR.lastIndex = j;
      const a = ATTR.exec(body);
      if (!a) break;
      j = ATTR.lastIndex;
      const n = a[1].toLowerCase();
      if (n === 'rel') rel = a[3]; else if (n === 'href') href = a[3];
    }
    for (const w of (rel || '').split(/\s+/)) if (w.toLowerCase() === 'icon') return href;
  }
}
/** http-favicon 的 parse_url_relative：相對的路徑接在 favicon.root 的目錄後面；埠是 scheme 的預設埠（不是現在這個埠） */
function iconRel(u, host, root) {
  const p = urlParse(u), scheme = p.scheme || 'http';
  if (scheme !== 'http' && scheme !== 'https') return null;
  let abs = p.path || '';
  if (!abs.startsWith('/')) abs = (/^(.*)\//.exec(root) || [null, ''])[1] + '/' + abs;
  return { host: p.host || host, port: p.port || DEF_PORT[scheme], path: abs };
}
/** nselib/data/favicon-db 裡對得到遊戲裡這幾種伺服器的幾筆（遊戲裡的伺服器現在都沒有放圖示，查不到就是 Unknown） */
const FAVICON_DB = { '4644F2D45601037B8423D45E13194C93': 'Apache Tomcat', E462005902F81094AB3DE44E4381DE19: 'Fortinet', FF2C8612B75B5F9A6175E016FE4AA609: 'Apache on Linux' };
/** Lua 的樣式（使用者給的 proxy.pattern）轉成正規表示式 */
function luaRe(p) {
  const C = { a: 'A-Za-z', d: '0-9', l: 'a-z', u: 'A-Z', s: '\\s', w: 'A-Za-z0-9', x: '0-9A-Fa-f', p: '!-\\/:-@\\[-`{-~', c: '\\x00-\\x1f\\x7f' };
  const esc = (n) => (/[A-Za-z0-9]/.test(n) ? n : '\\' + n);
  let out = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '%') { const n = p[++i] ?? ''; out += C[n] ? `[${C[n]}]` : C[n.toLowerCase()] ? `[^${C[n.toLowerCase()]}]` : esc(n); }
    else if (c === '[') {
      let j = i + 1, set = '[';
      if (p[j] === '^') { set += '^'; j++; }
      for (; j < p.length && (p[j] !== ']' || j === i + 1); j++) set += p[j] === '%' ? (C[p[++j]] ?? esc(p[j])) : p[j] === '\\' ? '\\\\' : p[j];
      out += set + ']'; i = j;
    } else if (c === '-') out += '*?';
    else if (c === '.') out += '[\\s\\S]';
    else if ('{}|\\/'.includes(c)) out += '\\' + c;
    else out += c;
  }
  try { return new RegExp(out); } catch { return /$^/; }
}
/** slaxml 的 parseSAX（stripWhitespace）：每段文字交給最近一個還沒關掉的元素（名稱不含前置詞） */
function saxTexts(body, cb) {
  let cur = null;
  for (const m of String(body).matchAll(/<(\/?)([A-Za-z_][\w.:-]*)[^>]*?(\/?)>|<[!?][^>]*>|([^<]+)/g)) {
    if (m[4] != null) { const t = m[4].trim(); if (t && cur) cb(cur, t); continue; }
    if (m[2] == null) continue;
    const name = m[2].replace(/^[^:]*:/, '');
    if (m[1] || m[3]) { if (m[1]) cb.close?.(name); cur = null; }
    else { cur = name; cb.start?.(name); }
  }
}
/** smbauth.get_host_info_from_security_blob：NTLM 的 CHALLENGE 訊息（目標名稱、AV 配對、版本） */
function ntlmInfo(d) {
  const u16 = (o) => (d.charCodeAt(o) | (d.charCodeAt(o + 1) << 8)) >>> 0, u32 = (o) => (u16(o) + u16(o + 2) * 65536);
  const utf16 = (s) => { let o = ''; for (let i = 0; i + 1 < s.length; i += 2) o += String.fromCharCode(s.charCodeAt(i) | (s.charCodeAt(i + 1) << 8)); return o; };
  const r = {};
  if (d.length < 32) return r;
  const flags = u32(20);
  r.target_realm = utf16(d.substr(u32(16), u16(12)));
  if (d.length >= 48) {
    const io = u32(44), end = io + u16(40);
    for (let p = io; p + 4 <= end;) {
      const t = u16(p), l = u16(p + 2), v = d.substr(p + 4, l);
      p += 4 + l;
      if (t === 0) break;
      if (t === 1) r.netbios_computer_name = utf16(v);
      else if (t === 2) r.netbios_domain_name = utf16(v);
      else if (t === 3) r.fqdn = utf16(v);
      else if (t === 4) r.dns_domain_name = utf16(v);
      else if (t === 5) r.dns_forest_name = utf16(v);
      else if (t === 7 && l === 8) r.timestamp = (v.charCodeAt(0) | (v.charCodeAt(1) << 8) | (v.charCodeAt(2) << 16)) + v.charCodeAt(3) * 2 ** 24 + ((v.charCodeAt(4) | (v.charCodeAt(5) << 8) | (v.charCodeAt(6) << 16)) + v.charCodeAt(7) * 2 ** 24) * 2 ** 32;
    }
  }
  if (flags & 0x02000000 && d.length >= 56) { r.os_major_version = d.charCodeAt(48); r.os_minor_version = d.charCodeAt(49); r.os_build = u16(50); }
  return r;
}
/** smbauth.get_security_blob 只帶旗標的 NEGOTIATE（Unicode、OEM、Request Target、NTLM、Always Sign、NTLM2 Key、128、56；網域與工作站是空的） */
const NTLM_NEG_RAW = 'NTLMSSP\0' + String.fromCharCode(1, 0, 0, 0, 0x07, 0x82, 0x08, 0xa0) + '\0'.repeat(16);
/** http-ntlm-info、smtp-ntlm-info 送的（base64） */
const NTLM_NEGOTIATE = btoa(NTLM_NEG_RAW);
/** smtp-、telnet-、rdp-ntlm-info 的輸出：CHALLENGE 裡的名稱（空的不印）與版本 */
function ntlmTable(d) {
  const out = new Map();
  if (d.target_realm != null) out.set('Target_Name', d.target_realm);
  if (d.netbios_domain_name) out.set('NetBIOS_Domain_Name', d.netbios_domain_name);
  if (d.netbios_computer_name) out.set('NetBIOS_Computer_Name', d.netbios_computer_name);
  if (d.dns_domain_name) out.set('DNS_Domain_Name', d.dns_domain_name);
  if (d.fqdn) out.set('DNS_Computer_Name', d.fqdn);
  if (d.dns_forest_name) out.set('DNS_Tree_Name', d.dns_forest_name);
  if (d.os_major_version != null) out.set('Product_Version', `${d.os_major_version}.${d.os_minor_version}.${d.os_build}`);
  return out;
}
/** hadoop 那幾個腳本：-d 印「HTTP GET 主機:埠路徑」與狀態列（狀態列本身帶著換行） */
function* hadoopGet(A, H, P, uri, none = 'No Response') {
  A.debug(1, `HTTP GET ${H.targetname || H.ip}:${P.number}${uri}`);
  const r = yield* A.http.get(uri);
  A.debug(1, `Status ${r.statusLine ?? none}`);
  return r;
}
const hadoopOk = (r) => r.statusLine != null && /200\s+OK/.test(r.statusLine) && r.body != null;
/** body:gsub("%%", "%%%%")：除錯印出來的內容每個 % 都變兩個 */
const pct = (b) => String(b).replace(/%/g, '%%');
/** shortport.ssl 自己去探的兩個 ClientHello（TLS 1.2 與 SSLv3 的格式） */
const SSL_RULE_PROBES = [
  '\x16\x03\x00\x00\x69\x01\x00\x00\x65\x03\x03U\x1c\xa7\xe4random1random2random3random4\x00\x00\x0c\x00/\x00\x0a\x00\x13\x009\x00\x04\x00\xff\x01\x00\x00\x30\x00\x0d\x00,\x00*\x00'
    + '\x01\x00\x03\x00\x02\x06\x01\x06\x03\x06\x02\x02\x01\x02\x03\x02\x02\x03\x01\x03\x03\x03\x02\x04\x01\x04\x03\x04\x02\x01\x01\x01\x03\x01\x02\x05\x01\x05\x03\x05\x02',
  '\x16\x03\x00\x00S\x01\x00\x00O\x03\x00?G\xd7\xf7\xba,\xee\xea\xb2`~\xf3\x00\xfd\x82{\xb9\xd5\x96\xc8w\x9b\xe6\xc4\xdb<=\xdbo\xef\x10n\x00\x00(\x00\x16\x00\x13'
    + '\x00\x0a\x00f\x00\x05\x00\x04\x00e\x00d\x00c\x00b\x00a\x00`\x00\x15\x00\x12\x00\x09\x00\x14\x00\x11\x00\x08\x00\x06\x00\x03\x01\x00',
];
/**
 * shortport.ssl(host, port)：已知是 SSL、或常見的 SSL 埠／服務就是；不然 -sV 沒有認出來（信心 ≤ 3）的話，在規則裡真的連上去送 ClientHello
 * （結果記在 host.registry.ssl，同一台主機的腳本共用；用 mutex 一次只探一個）
 */
function* sslRule(A, H, P, S) {
  if (shortSsl(P)) return true;
  if (!H) return false;
  if ((P.ver.conf ?? 0) > 3 || !H.registry || S.excluded(P.number, P.protocol)) return false;
  const reg = (H.registry.ssl ||= {}), key = `${P.number}${P.protocol}`, mu = `shortport.ssl ${H.ip}`;
  yield* A.lock(mu);
  let v = reg[key];
  if (v === undefined) {
    for (const probe of SSL_RULE_PROBES) {
      const x = yield* A.exchange(probe);
      if (x.ok && x.data) {
        // eslint-disable-next-line no-control-regex
        if (/^\x16\x03[\x00-\x03][\s\S]{2}\x02[\s\S]{3}\x03[\x00-\x03]/.test(x.data) || /^\x15\x03[\x00-\x03]\x00\x02\x02[F\x28]/.test(x.data)) { v = true; break; }
        // eslint-disable-next-line no-control-regex
        if (!/^[\x16\x15]\x03/.test(x.data)) { v = false; break; }
      }
    }
    reg[key] = v || false;
  }
  A.unlock(mu);
  return v;
}

// ───────────────────────── sslcert / tls（憑證） ─────────────────────────
const TLS_CT = [20, 21, 22, 23, 24, 25, 26], TLS_VER = [0x0300, 0x0301, 0x0302, 0x0303, 0x0304];
const u16 = (s, i) => (s.charCodeAt(i) << 8) | s.charCodeAt(i + 1);
const u24 = (s, i) => (s.charCodeAt(i) << 16) | (s.charCodeAt(i + 1) << 8) | s.charCodeAt(i + 2);
const p16 = (n) => String.fromCharCode((n >> 8) & 255, n & 255);
const p24 = (n) => String.fromCharCode((n >> 16) & 255, (n >> 8) & 255, n & 255);
const p32 = (n) => String.fromCharCode((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
/** tls.lua 的 PROTOCOLS */
export const TLS_PROTOCOLS = { SSLv3: 0x0300, 'TLSv1.0': 0x0301, 'TLSv1.1': 0x0302, 'TLSv1.2': 0x0303, 'TLSv1.3': 0x0304 };
/** tls.lua 的 EXTENSIONS（ServerHello 拆延伸欄位時 find_key 用；13 有兩個名字，pairs 先碰到的是 signature_algorithms） */
const TLS_EXTENSIONS = {
  server_name: 0, max_fragment_length: 1, client_certificate_url: 2, trusted_ca_keys: 3, truncated_hmac: 4, status_request: 5, user_mapping: 6, client_authz: 7,
  server_authz: 8, cert_type: 9, elliptic_curves: 10, ec_point_formats: 11, srp: 12, signature_algorithms: 13, use_srtp: 14, heartbeat: 15,
  application_layer_protocol_negotiation: 16, status_request_v2: 17, signed_certificate_timestamp: 18, client_certificate_type: 19, server_certificate_type: 20,
  padding: 21, encrypt_then_mac: 22, extended_master_secret: 23, token_binding: 24, cached_info: 25, tls_lts: 26, compress_certificate: 27, record_size_limit: 28,
  pwd_protect: 29, pwd_clear: 30, password_salt: 31, ticket_pinning: 32, tls_cert_with_extern_psk: 33, delegated_credentials: 34, TLMSP: 35, TLMSP_proxying: 36,
  TLMSP_delegate: 37, supported_ekt_ciphers: 38, 'SessionTicket TLS': 39, pre_shared_key: 41, early_data: 42, supported_versions: 43, cookie: 44,
  psk_key_exchange_modes: 45, certificate_authorities: 47, oid_filters: 48, post_handshake_auth: 49, signature_algorithms_cert: 50, key_share: 51,
  transparency_info: 52, 'connection_id-deprecated': 53, connection_id: 54, external_id_hash: 55, external_session_id: 56, quic_transport_parameters: 57,
  ticket_request: 58, dnssec_chain: 59, next_protocol_negotiation: 13172, renegotiation_info: 65281,
};
const TLS_EXT_NAME = new Map(Object.entries(TLS_EXTENSIONS).reverse().map(([k, v]) => [v, k]));
/** tls.lua 的 CIPHERS 裡遊戲用得到的（tls.lua 預設的 ClientHello 只送這幾個，伺服器只會從裡面挑） */
const TLS_CIPHERS = {
  TLS_RSA_WITH_RC4_128_MD5: 0x0004, TLS_RSA_WITH_3DES_EDE_CBC_SHA: 0x000a, TLS_DHE_DSS_WITH_3DES_EDE_CBC_SHA: 0x0013, TLS_RSA_WITH_AES_128_CBC_SHA: 0x002f,
  TLS_DHE_RSA_WITH_AES_256_CBC_SHA: 0x0039, TLS_AKE_WITH_AES_128_GCM_SHA256: 0x1301, TLS_AKE_WITH_AES_256_GCM_SHA384: 0x1302, TLS_AKE_WITH_CHACHA20_POLY1305_SHA256: 0x1303,
};
const TLS_COMPRESSORS = { NULL: 0, DEFLATE: 1, LZS: 64 };
const TLS_CIPHER_NAME = new Map(Object.entries(TLS_CIPHERS).map(([k, v]) => [v, k]));
const DEFAULT_TLS12_CIPHERS = ['TLS_RSA_WITH_AES_128_CBC_SHA', 'TLS_RSA_WITH_3DES_EDE_CBC_SHA', 'TLS_DHE_DSS_WITH_3DES_EDE_CBC_SHA', 'TLS_DHE_RSA_WITH_AES_256_CBC_SHA', 'TLS_RSA_WITH_RC4_128_MD5'];
const DEFAULT_TLS13_CIPHERS = ['TLS_AKE_WITH_AES_128_GCM_SHA256', 'TLS_AKE_WITH_AES_256_GCM_SHA384', 'TLS_AKE_WITH_CHACHA20_POLY1305_SHA256'];
/** DEFAULT_ELLIPTIC_CURVES：secp256r1、secp384r1、secp521r1、ecdh_x25519、ffdhe2048 */
const DEFAULT_CURVES = [23, 24, 25, 29, 0x0100];
/** tls.lua 的 DEFAULT_SIGALGS（TLSv1.2 的 signature_algorithms：雜湊 × 簽章，md5/sha1/sha224 只配 rsa） */
const TLS12_SIGALGS = [[1, 1], [2, 1], [3, 1], [4, 1], [4, 2], [4, 3], [4, 7], [4, 8], [6, 1], [6, 2], [6, 3], [6, 7], [6, 8]].map(([h, s]) => String.fromCharCode(h, s)).join('');
/** DEFAULT_SIGSCHEMES（TLSv1.3 的 SignatureScheme） */
const TLS13_SIGSCHEMES = [0x0401, 0x0601, 0x0403, 0x0603, 0x0804, 0x0806, 0x0807, 0x0808, 0x0809, 0x080b, 0x0201, 0x0203].map(p16).join('');
const s1 = (s) => String.fromCharCode(s.length) + s;
const s2 = (s) => p16(s.length) + s;
/** tls.EXTENSION_HELPERS 裡腳本用得到的 */
export const TLS_EXT_HELPERS = {
  application_layer_protocol_negotiation: (protos) => s2(protos.map(s1).join('')),
  next_protocol_negotiation: (s) => String(s),
  server_name: (name) => s2('\0' + s2(name)),
};
/**
 * tls.client_hello(t)：t = { protocol（預設 TLSv1.3）, record_protocol, ciphers, compressors, session_id, extensions: [[名稱或編號, 資料], …] }
 * （Lua 是表格，pairs 的順序；腳本裡只有一個鍵，所以照陣列的順序就一樣）。
 * 版本是 legacy_version（TLS 1.3 也寫 0x0303）、os.time() 加 28 個亂數；TLS 1.2 以上自動加 signature_algorithms，TLS 1.3 再加
 * supported_versions（TLSv1.2、TLSv1.1、TLSv1.3、SSLv3 這個順序）、空的 key_share、elliptic_curves；紀錄層是 TLSv1.0（SSLv3 的就是 SSLv3）
 */
export function tlsClientHello(A, t = {}, unix) {
  const protocol = t.protocol || 'TLSv1.3', pv = TLS_PROTOCOLS[protocol];
  const recProto = t.record_protocol;
  let b = p16(Math.min(pv, 0x0303)) + p32(unix) + A.rbytes(28) + s1(t.session_id || '');
  const list = t.ciphers || (recProto === 'TLSv1.3' ? DEFAULT_TLS13_CIPHERS : pv < 0x0304 ? DEFAULT_TLS12_CIPHERS : [...DEFAULT_TLS13_CIPHERS, ...DEFAULT_TLS12_CIPHERS]);
  b += s2(list.map((c) => (typeof c === 'number' ? c : TLS_CIPHERS[c])).filter((c) => c != null && c >= 0 && c <= 0xffff).map(p16).join(''));
  b += s1([...(t.compressors || []).filter((c) => c !== 'NULL').map((c) => String.fromCharCode(TLS_COMPRESSORS[c])), '\0'].join('')); // NULL 一定放最後
  if (pv && protocol !== 'SSLv3') {
    let ext = '', needVer = pv >= 0x0304, needKey = needVer, needCurves = needVer, needSig = pv >= 0x0303;
    for (const [name, data] of t.extensions || []) {
      if (typeof name === 'number') ext += p16(name);
      else {
        if (name === 'signature_algorithms' || name === 'signature_algorithms_13') needSig = false;
        else if (name === 'supported_versions') needVer = false;
        else if (name === 'key_share') needKey = false;
        else if (name === 'elliptic_curves') needCurves = false;
        ext += p16(TLS_EXTENSIONS[name] ?? (name === 'signature_algorithms_13' ? 13 : 0));
      }
      ext += s2(data);
    }
    if (needVer) ext += p16(43) + s2(s1([0x0303, 0x0302, 0x0304, 0x0300].map(p16).join('')));
    if (needSig) ext += p16(13) + s2(s2(pv >= 0x0304 ? TLS13_SIGSCHEMES : TLS12_SIGALGS));
    if (needKey) ext += p16(51) + s2('\0\0');
    if (needCurves) ext += p16(10) + s2(s2(DEFAULT_CURVES.map(p16).join('')));
    if (ext.length) b += s2(ext);
  }
  const hs = '\x01' + p24(b.length) + b;
  const rp = !recProto ? (t.protocol === 'SSLv3' ? 0x0300 : 0x0301) : recProto === 'TLSv1.3' ? 0x0303 : TLS_PROTOCOLS[recProto];
  return '\x16' + p16(rp) + s2(hs);
}
/** tls.client_hello({ protocol = "TLSv1.2" })：sslcert 自己交握、tls-alpn 與 tls-nextprotoneg 用的 */
const tlsHello12 = (A, unix, extensions) => tlsClientHello(A, { protocol: 'TLSv1.2', extensions }, unix);
const TLS_HRR = '\xcf\x21\xad\x74\xe5\x9a\x61\x11\xbe\x1d\x8c\x02\x1e\x65\xb8\x91\xc2\xa2\x11\x16\x7a\xbb\x8c\x5e\x07\x9e\x09\xe2\xc8\xa8\x33\x9c';
const protoName = (v) => Object.keys(TLS_PROTOCOLS).find((k) => TLS_PROTOCOLS[k] === v) ?? null;
/**
 * handshake_parse.server_hello：版本、時間（亂數的前 4 個位元組）、28 個亂數、session ID、加密套件、壓縮，TLS 才有的延伸欄位（名字 → 內容，
 * 迴圈照原始碼：num_exts 其實是延伸欄位的總長度，一直讀到訊息結尾）；亂數是 HelloRetryRequest 的那一個就是 helloretry，
 * supported_versions 是 0x0304 的 TLSv1.2 改成 TLSv1.3
 */
export function tlsServerHello(d, recProto) {
  const b = { type: 'server_hello' };
  const pv = u16(d, 0);
  b.time = ((d.charCodeAt(2) << 24) | (d.charCodeAt(3) << 16) | (d.charCodeAt(4) << 8) | d.charCodeAt(5)) >>> 0;
  b.random = d.slice(6, 34);
  const sl = d.charCodeAt(34);
  b.session_id = d.slice(35, 35 + sl);
  let j = 35 + sl;
  const cipher = u16(d, j), comp = d.charCodeAt(j + 2);
  j += 3;
  if (j < d.length && recProto !== 'SSLv3') {
    b.extensions = {};
    j += 2;
    while (j < d.length) {
      const code = u16(d, j), len = u16(d, j + 2);
      b.extensions[TLS_EXT_NAME.get(code) ?? code] = d.slice(j + 4, j + 4 + len);
      j += 4 + len;
    }
  }
  b.protocol = protoName(pv);
  b.cipher = TLS_CIPHER_NAME.get(cipher) ?? null;
  b.cipherCode = cipher;
  b.compressor = Object.keys(TLS_COMPRESSORS).find((k) => TLS_COMPRESSORS[k] === comp) ?? null;
  if (b.protocol === 'TLSv1.2' && d.slice(2, 34) === TLS_HRR) b.helloretry = true;
  if (b.protocol === 'TLSv1.2' && b.extensions && b.extensions.supported_versions === '\x03\x04') b.protocol = 'TLSv1.3';
  return b;
}
/** tls.lua 的 parse_messages（handshake 的 type 與內容，server_hello 再拆開；alert 的 level 與 description） */
function tlsMessages(type, b, recProto) {
  const out = [];
  let i = 0;
  if (type === 22) {
    while (b.length - i >= 4) {
      const len = u24(b, i + 1);
      if (b.length - i - 4 < len) break;
      const m = { type: b.charCodeAt(i), data: b.slice(i + 4, i + 4 + len) };
      if (m.type === 2) m.sh = tlsServerHello(m.data, recProto);
      out.push(m);
      i += 4 + len;
    }
  } else if (type === 21) {
    while (b.length - i >= 2) { out.push({ level: b.charCodeAt(i), desc: b.charCodeAt(i + 1) }); i += 2; }
  } else i = b.length;
  return { out, i };
}
/** tls.record_read(buffer, i, fragment)：Lua 是「#buffer - i < 5」（i 從 1 起算），所以要 6 個位元組才讀標頭 */
function tlsRecordRead(A, buf, i, frag) {
  if (buf.length - (i + 1) < 5) return { i, rec: null, more: true };
  const typ = buf.charCodeAt(i), proto = u16(buf, i + 1), len = u16(buf, i + 3), j = i + 5;
  if (!TLS_CT.includes(typ)) { A.debug(1, `Unknown TLS ContentType: ${typ}`); return { i: j, rec: null, more: false }; }
  if (!TLS_VER.includes(proto)) { A.debug(1, `Unknown TLS Protocol: 0x${proto.toString(16).padStart(4, '0')}`); return { i: j, rec: null, more: false }; }
  if (buf.length < j + len) return { i, rec: null, more: true };
  const mb = (frag || '') + buf.slice(j, j + len + 1); // buffer:sub(j, j + rlength)：多拿了一個位元組
  const m = tlsMessages(typ, mb, protoName(proto));
  return { i: j + len, rec: { type: typ, body: m.out, fragment: m.i < mb.length - 1 ? mb.slice(m.i) : null }, more: true };
}
/** tls.record_buffer：先湊滿 5 個位元組的標頭，認得內容類型與版本才照長度讀完整個紀錄（receive_bytes） */
function* tlsRecordBuffer(A, k, buf, i) {
  const atLeast = function* (n) {
    let got = '';
    while (got.length < n) {
      const x = yield* A.recvBytes(k, n - got.length);
      if (!x.ok) return { ok: false, err: x.err, rem: got };
      got += x.data;
    }
    return { ok: true, data: got };
  };
  let count = buf.length - i;
  if (count < 5) {
    const r = yield* atLeast(5 - count);
    if (!r.ok) return { ok: false, buf: buf + r.rem, err: r.err };
    buf += r.data; count += r.data.length;
  }
  if (!TLS_VER.includes(u16(buf, i + 1)) || !TLS_CT.includes(buf.charCodeAt(i))) return { ok: false, buf, err: 'Unknown TLS protocol version or content type' };
  const len = u16(buf, i + 3);
  if (count < 5 + len) {
    const r = yield* atLeast(5 + len - count);
    if (!r.ok) return { ok: false, buf, err: r.err };
    buf += r.data;
  }
  return { ok: true, buf };
}
/** sslcert 的 handshake_cert：自己送 TLSv1.2 的 ClientHello，收到 ServerHelloDone 或致命的 alert 為止，拿 Certificate 的第一張 */
function* handshakeCert(A, k, unix) {
  A.send(k, tlsHello12(A, unix));
  let buf = '', i = 0, frag = null;
  const hs = [];
  let sawHs = false;
  for (let done = false; !done;) {
    let r = tlsRecordRead(A, buf, i, frag);
    if (!r.rec) {
      if (!r.more) { A.debug(1, 'no record: no more'); break; }
      const b = yield* tlsRecordBuffer(A, k, buf, i);
      if (!b.ok) { A.debug(1, `no record: ${b.err}`); break; }
      buf = b.buf;
      r = tlsRecordRead(A, buf, i, frag);
      if (!r.rec) { A.debug(1, 'no record: done'); break; }
    }
    i = r.i; frag = r.rec.fragment;
    for (const m of r.rec.body) {
      done = (r.rec.type === 21 && m.level === 2) || (r.rec.type === 22 && m.type === 14);
      if (r.rec.type === 22) hs.push(m);
    }
    if (r.rec.type === 22) sawHs = true;
  }
  if (!sawHs) return { ok: false, err: 'Server did not handshake' };
  const cm = hs.find((m) => m.type === 11);
  const certs = [];
  if (cm) for (let j = 3; j + 3 <= cm.data.length;) { const n = u24(cm.data, j); certs.push(cm.data.slice(j + 3, j + 3 + n)); j += 3 + n; }
  if (!certs.length) return { ok: false, err: 'Server sent no certificate' };
  const cert = certInfo(certs[0]);
  // 遊戲裡的伺服器送的都是真的 DER，解不開只會是對方送了別的東西（d2i_X509 失敗）
  return cert ? { ok: true, cert } : { ok: false, err: 'Unable to parse cert: Error parsing cert: error:0680007B:asn1 encoding routines::header too long' };
}
// ───────────────────────── sslcert.lua 的 StartTLS ─────────────────────────
/** Lua 執行時的錯誤（遊戲裡的伺服器走不到這些地方）：訊息照 Lua 5.4，traceback 只有第一行 */
const luaErr = (where, msg) => Object.assign(new Error(msg), { stack: `/usr/bin/../share/nmap/nselib/${where}: ${msg}\nstack traceback:\n\t[C]: in ?` });
/** 腳本自己那一行出的錯（scripts/檔名:行號） */
const scriptErr = (where, msg) => Object.assign(new Error(msg), { stack: `/usr/bin/../share/nmap/scripts/${where}: ${msg}\nstack traceback:\n\t[C]: in ?` });
/** Lua 的 %s：nil 是「nil」 */
/** 幾個位元組、4 個位元組的大端數字 */
const chr = (...b) => String.fromCharCode(...b);
const be32u = (s, i) => ((s.charCodeAt(i) << 24) >>> 0) + u24(s, i + 1);
const luaS = (v) => (v == null ? 'nil' : v === false ? 'false' : String(v));
/** string.format("%q")（Lua 5.4）：雙引號、反斜線、換行前面加反斜線，其他控制字元寫成 \十進位（後面是數字的話補到三位） */
// eslint-disable-next-line no-control-regex
const luaQ = (s) => '"' + s.replace(/[\0-\x1f\x7f"\\]/g, (c, i) => {
  if (c === '"' || c === '\\' || c === '\n') return '\\' + c;
  const n = c.charCodeAt(0);
  return /\d/.test(s[i + 1] || '') ? '\\' + String(n).padStart(3, '0') : '\\' + n;
}) + '"';
/** socket:send 對已經關掉的 socket：NSOCK_UDATA_ENSURE_OPEN 的 luaL_error（C 函式，沒有位置） */
function sendOpen(A, k, d) {
  if (k.dead) throw Object.assign(new Error('socket must be connected'), { stack: "socket must be connected\nstack traceback:\n\t[C]: in method 'send'" });
  A.send(k, d);
}

/** stdnse.make_buffer(socket, "\r?\n")：每次回一行（不含換行）；收不到的時候先把剩下的回出去，下一次才回錯誤 */
function lineBuffer(A, k) {
  let point = 0, left = '', buffer = null, done = false, msg = null;
  return function* next() {
    for (;;) {
      if (done) return { line: null, err: msg };
      if (buffer == null) {
        const x = yield* A.receive(k);
        if (!x.ok) {
          if (left.length) { done = true; msg = x.err; return { line: left }; }
          return { line: false, err: x.err };
        }
        buffer = left + x.data;
        continue;
      }
      const m = /\r?\n/.exec(buffer.slice(point));
      if (m) { const ret = buffer.slice(point, point + m.index); point += m.index + m[0].length; return { line: ret }; }
      left = buffer.slice(point); point = 0; buffer = null;
    }
  };
}
const noLine = (r) => r.line == null || r.line === false;

// ── ftp.lua ──
/** ftp.read_reply：一則回應（「123 文字」，或「123-」開頭的多行，到「123 文字」為止） */
function* ftpReadReply(next) {
  const r = yield* next();
  if (noLine(r)) return { code: r.line, msg: r.err };
  let m = /^(\d\d\d) ([\s\S]*)$/.exec(r.line);
  if (m) return { code: +m[1], msg: m[2] };
  m = /^(\d\d\d)-([\s\S]*)$/.exec(r.line);
  if (!m) return { code: null, msg: `Unparseable response: ${luaQ(r.line)}` };
  let message = m[2];
  for (;;) {
    const x = yield* next();
    if (noLine(x)) return { code: x.line, msg: x.err };
    const t = /^\d\d\d ([\s\S]*)$/.exec(x.line);
    if (t) { message += '\n' + t[1]; break; }
    message += '\n' + x.line;
  }
  return { code: +m[1], msg: message };
}
/**
 * ftp.connect：comm.tryssl 先收歡迎訊息（recv_before），第一則回應先從收到的那一段一行一行拿（剩不到兩個位元組就改用 socket 的緩衝區，最後一個位元組丟掉）。
 * 連不上：ERROR_MESSAGES[early_resp]，tryssl 失敗的時候沒有 early_resp，一律 unspecified error
 */
function* ftpConnect(A, o = {}) {
  const c = yield* A.tryssl('', { ...o, recvBefore: true });
  if (!c.sd) return { sock: null, code: 'unspecified error' };
  const next = lineBuffer(A, c.sd), ret = c.early;
  let pos = 0, usebuf = false;
  const first = function* () {
    if (usebuf) return yield* next();
    const m = /\r?\n/.exec(ret.slice(pos));
    if (!m) {
      usebuf = true;
      const chunk = yield* next();
      if (noLine(chunk)) throw luaErr('ftp.lua:54', `attempt to concatenate a ${chunk.line === false ? 'boolean' : 'nil'} value (local 'chunk')`);
      return { line: ret.slice(pos) + chunk.line };
    }
    const old = pos, i = pos + m.index;
    pos = i + m[0].length;
    if (pos >= ret.length - 1) usebuf = true;
    return { line: ret.slice(old, i) };
  };
  const r = yield* ftpReadReply(first);
  return { sock: c.sd, code: r.code, msg: r.msg, next };
}

// ── smtp.lua ──
/** SMTP_CMD 的 success（sslcert 與 smtp-commands 用到的指令） */
const SMTP_OK = { EHLO: [250], STARTTLS: [220], HELP: [211, 214] };
const SMTP_ERR = { EOF: 'connection closed', TIMEOUT: 'connection timeout', ERROR: 'failed to receive data' };
/** smtp.get_domain：smtp.domain 參數，不然 host.targetname、host.name，都沒有是 nmap.scanme.org */
const smtpDomain = (A, H) => { const a = A.arg('smtp.domain'); return a != null && a !== false ? String(a) : H.targetname || H.name || 'nmap.scanme.org'; };
/** smtp.query：送一行、receive_lines；失敗的時候關掉 socket */
function* smtpQuery(A, k, cmd, data, lines) {
  if (data != null) cmd = `${cmd} ${data}`;
  sendOpen(A, k, `${cmd}\r\n`);
  const x = yield* A.recvLines(k, lines || 1);
  if (!x.ok) {
    A.close(k);
    const m = SMTP_ERR[x.err] || 'unspecified error';
    A.debug(3, `SMTP ${cmd}: failed to receive data: ${m}.`);
    return { ok: false, err: `SMTP ${cmd}: failed to receive data: ${m}` };
  }
  return { ok: true, data: x.data };
}
/** smtp.check_reply：開頭的數字在 SMTP_CMD[指令].success 裡 */
function smtpCheck(A, cmd, reply) {
  const m = /^(\d+)\s*/.exec(reply);
  if (m) {
    cmd = cmd.toUpperCase();
    if (SMTP_OK[cmd]) { if (SMTP_OK[cmd].includes(+m[1])) return { ok: true, data: reply }; }
    else { A.debug(3, `SMTP: check_smtp_reply failed: ${cmd} not supported`); return { ok: false, err: `SMTP: ${cmd} ${reply}` }; }
  }
  A.debug(3, `SMTP: check_smtp_reply failed: ${cmd} ${reply}`);
  return { ok: false, err: `SMTP: ${cmd} ${reply}` };
}
/** smtp.quit：送 QUIT 就關（socket 已經關了的話 send 出錯） */
function smtpQuit(A, k) { A.debug(3, "SMTP: sending 'QUIT'."); sendOpen(A, k, 'QUIT\r\n'); A.close(k); }
/** smtp.connect（ssl = false）：comm.opencon 先收一行歡迎訊息；失敗的時候 ERROR_MESSAGES[early_resp] 對不上，一律 unspecified error */
function* smtpConnect(A) {
  const c = yield* A.opencon(null, { lines: 1, recvBefore: true });
  return c.sd ? { sock: c.sd, banner: c.early } : { sock: null, err: 'unspecified error' };
}
/** lmtp 與 smtp 的 STARTTLS：hello 是 EHLO 或 LHLO */
function* smtpStarttls(A, H, P, lmtp) {
  const name = lmtp ? 'LMTP' : 'SMTP';
  const c = yield* smtpConnect(A);
  if (!c.sock) return { ok: false, err: `Failed to connect to ${name} server: ${c.err}` };
  const k = c.sock;
  if (lmtp) {
    let q = yield* smtpQuery(A, k, 'LHLO', smtpDomain(A, H));
    if (!q.ok) { A.debug(1, 'LHLO with errors or timeout.  Enable --script-trace to see what is happening.'); return { ok: false, err: `Failed to LHLO: ${q.err}` }; }
    q = smtpCheck(A, 'EHLO', q.data);
    if (!q.ok) { A.keep(k); return { ok: false, err: `Received LHLO error: ${q.err}` }; }
  } else {
    // smtp.ehlo：回的不是 250 就送 QUIT 關掉
    let q = yield* smtpQuery(A, k, 'EHLO', smtpDomain(A, H));
    if (q.ok) { q = smtpCheck(A, 'EHLO', q.data); if (!q.ok) smtpQuit(A, k); }
    if (!q.ok) { A.debug(1, 'EHLO with errors or timeout.  Enable --script-trace to see what is happening.'); return { ok: false, err: `Failed to connect to SMTP server: ${q.err}` }; }
  }
  let q = yield* smtpQuery(A, k, 'STARTTLS');
  if (q.ok) q = smtpCheck(A, 'STARTTLS', q.data);
  if (!q.ok) {
    stlsSupported(A, H, P, false);
    A.debug(1, 'STARTTLS failed or unavailable.  Enable --script-trace to see what is happening.');
    smtpQuit(A, k);
    return { ok: false, err: `Failed to connect to SMTP server: ${q.err}` };
  }
  stlsSupported(A, H, P, true);
  return { ok: true, sock: k };
}

// ── asn1.lua / ldap.lua ──
/** string.unpack 讀過頭（Lua 的錯誤） */
const unpackAt = (s, i, n, where) => { if (i + n > s.length) throw luaErr(where, "bad argument #2 to 'unpack' (data string too short)"); return s.slice(i, i + n); };
/** ASN1Decoder.decodeLength：第一個位元組大於 128 就是後面幾個位元組的長度 */
function berLength(s, i, where) {
  let n = unpackAt(s, i++, 1, where).charCodeAt(0);
  if (n > 128) { let v = 0; for (let j = n - 128; j > 0; j--) v = v * 256 + unpackAt(s, i++, 1, where).charCodeAt(0); n = v; }
  return [n, i];
}
/** ldap.decode：INTEGER（0x02）與 ENUMERATED（0x0A）是有號的大端數字（超過 16 個位元組不解），其他的這裡用不到 */
function ldapDecode(A, s, i, where) {
  const t = unpackAt(s, i++, 1, where).charCodeAt(0);
  const [len, p] = berLength(s, i, where);
  if (t !== 0x02 && t !== 0x0a) {
    if ([0x01, 0x04, 0x05, 0x06, 0x30, 0x8a].includes(t)) return [null, p + len];
    if (t !== 0x31) A.debug(1, `no decoder for etype: ${t.toString(16).padStart(2, '0')}`);
    return [null, p];
  }
  if (len > 16) { A.debug(2, `asn1: Unable to decode ${len}-byte integer at ${p + 1}`); return [null, p]; }
  if (len < 1) throw luaErr(where, "bad argument #1 to 'unpack' (integral size (0) out of limits [1,16])");
  const b = unpackAt(s, p, len, where);
  let v = 0n;
  for (const ch of b) v = v * 256n + BigInt(ch.charCodeAt(0));
  if (b.charCodeAt(0) & 0x80) v -= 1n << BigInt(8 * len);
  return [Number(v), p + len];
}
/** StartTLS 的 ExtendedRequest（RFC 2830）：SEQUENCE { messageID 1, [APPLICATION 23] { [0] "1.3.6.1.4.1.1466.20037" } } */
const LDAP_STARTTLS = '\x30\x1d\x02\x01\x01\x77\x18\x80\x16' + '1.3.6.1.4.1.1466.20037';

// ── mysql.lua ──
/** SSL request（HandshakeResponse 的前 32 個位元組，序號 1）：CLIENT_SSL 與 sslcert 選的旗標、最大封包 16 MiB、latin1_swedish_ci */
const MYSQL_SSLREQ = '\x20\0\0\x01' + '\x85\xae\0\0' + '\0\0\0\x01' + '\x08' + '\0'.repeat(23);
/**
 * mysql.receiveGreeting：4 個位元組的標頭（長度只看最低的位元組），收不到是 nmap.new_try 的例外（先關 socket、印 receiveGreeting(): failed）。
 * 回傳 { ok, proto, version, threadid, salt, caps, charset, status, ext, plugin }（v10 以外 caps 是 null），錯誤封包是 { ok: false, err }
 */
function* mysqlGreeting(A, k) {
  const fail = (err) => { A.close(k); A.debug(1, 'receiveGreeting(): failed'); return A.tryFail(err); };
  let x = yield* A.recvBytes(k, 4);
  if (!x.ok) throw fail(x.err);
  let data = x.data;
  const len = data.charCodeAt(0);
  if (data.length - 4 < len) { x = yield* A.recvBytes(k, len - data.length + 4); if (!x.ok) throw fail(x.err); data += x.data; }
  const W = 'mysql.lua:160';
  let p = 4;
  const proto = unpackAt(data, p++, 1, W).charCodeAt(0);
  if (proto === 0xff) { unpackAt(data, p, 2, W); return { ok: false, err: data.slice(p + 2) }; }
  const z = data.indexOf('\0', p);
  if (z < 0) throw luaErr(W, "bad argument #2 to 'unpack' (unfinished string for format 'z')");
  const version = data.slice(p, z);
  p = z + 1; unpackAt(data, p, 4, W);
  const threadid = (data.charCodeAt(p) | (data.charCodeAt(p + 1) << 8) | (data.charCodeAt(p + 2) << 16) | (data.charCodeAt(p + 3) << 24)) >>> 0;
  p += 4;
  const info = { ok: true, proto, version, threadid, caps: null };
  if (proto !== 10) {
    if (proto === 9) { if (data.indexOf('\0', p) < 0) throw luaErr(W, "bad argument #2 to 'unpack' (unfinished string for format 'z')"); }
    else A.debug(2, `Unknown MySQL protocol version: ${proto}`);
    return info;
  }
  unpackAt(data, p, 11, W);
  info.salt = data.slice(p, p + 8);
  const caps = (info.caps = data.charCodeAt(p + 9) | (data.charCodeAt(p + 10) << 8));
  p += 11;
  if (p + 1 < data.length) {
    unpackAt(data, p, 16, W);
    info.charset = data.charCodeAt(p); info.status = data.charCodeAt(p + 1) | (data.charCodeAt(p + 2) << 8);
    const ext = (info.ext = data.charCodeAt(p + 3) | (data.charCodeAt(p + 4) << 8)), apl = data.charCodeAt(p + 5);
    if (data.slice(p + 6, p + 16) !== '\0'.repeat(10)) A.debug(2, 'reserved bytes are not nulls');
    p += 16;
    // 後半的 salt：max(13, 長度 - 8) - 1 個位元組，後面跳過一個（結尾的 0）
    if (caps & 0x8000) { const n = Math.max(13, apl - 8) - 1; unpackAt(data, p, n + 1, W); info.salt += data.slice(p, p + n); p += n + 1; }
    if (ext & 0x08) {
      const e = data.indexOf('\0', p);
      if (e < 0) throw luaErr(W, "bad argument #2 to 'unpack' (unfinished string for format 'z')");
      info.plugin = data.slice(p, e);
    }
  }
  return info;
}

// ── vnc.lua ──
const VNC_VERSIONS = { 'RFB 003.003': '3.3', 'RFB 003.007': '3.7', 'RFB 003.008': '3.8', 'RFB 003.889': '3.889' };
/** match.numbytes(n) / match.pattern_limit(樣式, n)：receive_buf 的結束位置 */
const numBytes = (n) => (b) => (b.length >= n ? n : null);
const patLimit = (re, n) => (b) => { const m = re.exec(b); return m ? m.index + m[0].length : b.length >= n ? n : null; };
/** vnc.lua 的 process_error：4 個位元組的長度加錯誤訊息 */
function* vncError(A, k) {
  let x = yield* A.recvBuf(k, numBytes(4));
  if (!x.ok) return { ok: false, err: 'VNC:handshake failed to retrieve error message' };
  const n = be32u(x.data, 0);
  x = yield* A.recvBuf(k, numBytes(n));
  if (!x.ok) return { ok: false, err: 'VNC:handshake failed to retrieve error message' };
  return { ok: false, err: x.data };
}
/** VNC:handshake：讀版本（16 個位元組內要有換行）、回自己的版本，3.3 收 4 個位元組的安全類型，其他收清單 */
function* vncHandshake(A, k) {
  let x = yield* A.recvBuf(k, patLimit(/[\r\n]+/, 16));
  const data0 = x.ok ? x.data : x.err;
  if (!x.ok || !/^RFB \d\d\d\.\d\d\d[\r\n]/.test(data0)) { A.debug(1, `ERROR: Not a VNC port. Banner: ${data0}`); return { ok: false, err: 'Not a VNC port.' }; }
  const data = data0.slice(0, 11);
  let cli = data;
  if (!VNC_VERSIONS[data]) {
    A.debug(1, `ERROR: VNC:handshake unsupported version (${data})`);
    for (const v of ['RFB 003.003', 'RFB 003.007', 'RFB 003.008', 'RFB 003.889']) { if (v >= data) break; cli = v; }
  }
  const cv = VNC_VERSIONS[cli || 'RFB 003.889'];
  A.send(k, `${cli || 'RFB 003.889'}\n`);
  const types = [];
  if (cv === '3.3') {
    x = yield* A.recvBuf(k, numBytes(4));
    if (!x.ok) return { ok: false, err: 'VNC:handshake failed to receive security data' };
    types.push(be32u(x.data, 0));
    if (types[0] === 0) return yield* vncError(A, k);
  } else {
    x = yield* A.recvBuf(k, numBytes(1));
    if (!x.ok) { A.debug(1, 'ERROR: VNC:handshake failed to receive security data'); return { ok: false, err: 'ERROR: VNC:handshake failed to receive security data' }; }
    const n = x.data.charCodeAt(0);
    if (n === 0) return yield* vncError(A, k);
    x = yield* A.recvBuf(k, numBytes(n));
    if (!x.ok) { A.debug(1, 'ERROR: VNC:handshake failed to receive security data'); return { ok: false, err: 'ERROR: VNC:handshake failed to receive security data' }; }
    for (let i = 0; i < n; i++) types.push(x.data.charCodeAt(i));
  }
  return { ok: true, types };
}
/** VNC:handshake_vencrypt：版本 0.2、子類型清單（每個 4 個位元組） */
function* vncVencrypt(A, k) {
  let x = yield* A.recvBuf(k, numBytes(2));
  const b = x.ok ? x.data : x.err;
  const maj = b.charCodeAt(0), min = b.charCodeAt(1);
  if (maj !== 0 || min !== 2) return { ok: false, err: `Unknown VeNCrypt version: ${maj}.${min}` };
  A.send(k, '\0\x02');
  x = yield* A.recvBuf(k, numBytes(1));
  if ((x.ok ? x.data : x.err).charCodeAt(0) !== 0) return { ok: false, err: `Server refused VeNCrypt version ${maj}.${min}` };
  x = yield* A.recvBuf(k, numBytes(1));
  const n = (x.ok ? x.data : x.err).charCodeAt(0);
  if (n === 0) return { ok: false, err: 'No VeNCrypt auth subtypes received' };
  x = yield* A.recvBuf(k, numBytes(n * 4));
  const d = x.ok ? x.data : x.err, types = [];
  for (let i = 0; i < n; i++) types.push(be32u(unpackAt(d, i * 4, 4, 'vnc.lua:595'), 0));
  return { ok: true, types };
}
/** VeNCrypt 的子類型（vnc.lua 的編號）：有憑證的 X509VNC、X509SASL、X509NONE、X509PLAIN 先，再來是匿名 DH 的 TLSVNC、TLSSASL、TLSNONE、TLSPLAIN（PLAIN 不用 TLS） */
const VENCRYPT_ORDER = [261, 263, 260, 262, 258, 264, 257, 259];

// ── xmpp.lua ──
/** XML.parse_tag：第一個標籤的名稱、屬性（單引號與雙引號）、是不是結束標籤 */
function xmlTag(s) {
  const m = /([^<]*)<(\/?)([?:\w-]+)/.exec(s);
  if (!m) return null;
  const attrs = {};
  for (const a of s.matchAll(/\s([\w:]+)='([^']+)'/g)) attrs[a[1]] = a[2];
  for (const a of s.matchAll(/\s([\w:]+)="([^"]+)"/g)) attrs[a[1]] = a[2];
  return { name: m[3], attrs, start: m[2] === '', contents: m[1], finish: m[2] !== '' || s.slice(-2) === '/>' };
}

// ── mssql.lua ──
/** PreLoginPacket:ToBytes（要加密、版本 9.00.1399.00、沒有 instance 名稱），TDSStream:Send 加上 8 個位元組的標頭（第 1 個封包） */
const TDS_PRELOGIN = '\x12\x01\x00\x29\x00\x00\x01\x00' + '\x00\x00\x15\x00\x06' + '\x01\x00\x1b\x00\x01' + '\x02\x00\x1c\x00\x01' + '\x03\x00\x1d\x00\x04' + '\xff'
  + '\x09\x00\x05\x77\x00\x00' + '\x01' + '\x00' + '\x00\x00\x00\x00';
/** TDSStream:Receive：讀 TDS 封包（型態要是 0x04 Response），照 EndOfMessage 接起來；封包的序號存起來（之後送的接著加） */
function* tdsReceive(A, k, name) {
  let combined = '', rb = '', pid = 0;
  for (let more = true; more;) {
    let x = { ok: true, data: '' };
    if (rb.length < 8) { x = yield* A.recvBytes(k, 8 - rb.length); rb += x.ok ? x.data : x.err; }
    if (!x.ok) return { ok: false, err: x.err };
    if (rb.length < 8) { A.debug(2, `MSSQL: Receiving (${name}): packet is invalid length`); return { ok: false, err: 'Server returned invalid packet' }; }
    const type = rb.charCodeAt(0), st = rb.charCodeAt(1), len = (rb.charCodeAt(2) << 8) | rb.charCodeAt(3);
    pid = rb.charCodeAt(6);
    if (type !== 4) { A.debug(2, `MSSQL: Receiving (${name}): Expected type 0x4 (response), but received type 0x${type.toString(16)}`); return { ok: false, err: 'Server returned invalid packet' }; }
    while (len - rb.length > 0) { x = yield* A.receive(k); if (!x.ok) return { ok: false, err: x.err }; rb += x.data; }
    const pd = rb.slice(8, len);
    combined += pd;
    rb = rb.slice(len);
    if (len !== pd.length + 8) { A.debug(2, `MSSQL: Receiving (${name}): Header reports length ${len}, actual length is ${pd.length}`); return { ok: false, err: 'Server returned invalid packet' }; }
    more = (st & 1) !== 1;
  }
  return { ok: true, data: combined, pid };
}
/** PreLoginPacket.FromBytes：選項表（型態、位置、長度）到 0xFF；回 Encryption 的值（之後 sslcert 自己再找一次） */
function tdsPrelogin(A, b) {
  const LEN = { 0: 6, 1: 1, 2: -1, 3: 0, 4: 1 };
  for (let p = 0; ;) {
    if (p >= b.length) { A.debug(2, 'MSSQL: Could not extract optionType.'); return false; }
    const t = b.charCodeAt(p++);
    if (t === 0xff) return true;
    let want = LEN[t];
    if (want == null) { A.debug(2, `MSSQL: Unrecognized pre-login option type: ${t}`); want = -1; }
    if (p + 4 > b.length) { A.debug(2, 'MSSQL: Could not unpack optionPos and optionLength.'); return false; }
    const at = (b.charCodeAt(p) << 8) | b.charCodeAt(p + 1), len = (b.charCodeAt(p + 2) << 8) | b.charCodeAt(p + 3);
    p += 4;
    if (len !== want && want !== -1) { A.debug(2, 'MSSQL: Option data is incorrect size in pre-login response. '); A.debug(2, `MSSQL:   (optionType: ${t}) (optionLength: ${len})`); return false; }
    if (b.slice(at, at + len).length !== len) { A.debug(2, 'MSSQL: Could not read sufficient bytes from version data.'); return false; }
  }
}

// ── registry 與 mutex ──
/** host.registry.starttls：「埠/協定」STARTTLS 成功過（true）、失敗過（false）；nmap.mutex(這個表) 一個表一把鎖 */
let stlsSeq = 0;
const STLS_MU = Symbol('mutex');
const stlsReg = (H) => (H.registry.starttls ||= {});
const stlsMu = (reg) => (reg[STLS_MU] ||= `starttls#${++stlsSeq}`);
const stlsKey = (P) => `${P.number}/${P.protocol}`;
/** starttls_supported：記下來（記過了就不改），放開 mutex（沒拿著的話 pcall 把錯誤吞掉） */
function stlsSupported(A, H, P, state) {
  const reg = stlsReg(H), key = stlsKey(P);
  if (reg[key] != null) return;
  A.unlock(stlsMu(reg));
  reg[key] = state;
}
/** check_starttls_failed：先鎖上；別人試過了就放開、回是不是失敗過；還不知道就一直鎖著，讓同一個埠的其他腳本等這一個試完 */
function* stlsFailed(A, H, P) {
  const reg = stlsReg(H), key = stlsKey(P), mu = stlsMu(reg);
  yield* A.lock(mu);
  if (reg[key] != null) { A.unlock(mu); return !reg[key]; }
  return null;
}
/** wrap_special_with_reg_check：之前 STARTTLS 失敗過就不再試；做完放開 mutex */
const stlsChecked = (special) => special && function* (A, H, P) {
  if (yield* stlsFailed(A, H, P)) return { ok: false, err: 'Previous STARTTLS attempt failed' };
  const r = yield* special(A, H, P);
  A.unlock(stlsMu(stlsReg(H)));
  return r;
};
/** tls_reconnect：STARTTLS 成功之後 socket:reconnect_ssl */
const tlsReconnect = (name) => function* (A, H, P) {
  const r = yield* STARTTLS[name](A, H, P);
  if (!r.ok) return { ok: false, err: `Failed to connect to server: ${r.err == null ? 'unknown error' : r.err}` };
  const x = yield* A.reconnectSsl(r.sock);
  if (!x.ok) { A.debug(1, 'Could not establish SSL session after STARTTLS command.'); A.close(r.sock); return { ok: false, err: 'Failed to connect to server' }; }
  return { ok: true, sock: r.sock };
};
/** 一行一行的協定（IMAP、POP3、NNTP）：comm.opencon 先收一行 */
function* lineStarttls(A, name) {
  const c = yield* A.opencon('', { lines: 1, recvBefore: true });
  return c.sd ? { sock: c.sd, banner: c.early } : { sock: null, err: `Failed to connect to ${name} server: ${oopsStr(A, c.err)}` };
}
const lineOf = (x) => (x.ok ? x.data : x.err);

/** sslcert.lua 的 StartTLS 表（*_prepare_tls_without_reconnect）：成功回 { ok, sock }（socket 準備好收 TLS 的交握），失敗回 { ok: false, err } */
const STARTTLS = {
  *ftp(A, H, P) {
    const c = yield* ftpConnect(A);
    if (!c.sock) return { ok: false, err: `Failed to connect to FTP server: ${c.code}` };
    if (c.code !== 220) { A.keep(c.sock); return { ok: false, err: `FTP protocol error: ${c.code != null && c.code !== false ? c.code : luaS(c.msg)}` }; }
    // ftp.starttls：AUTH TLS，回 234 才算
    sendOpen(A, c.sock, 'AUTH TLS\r\n');
    const r = yield* ftpReadReply(c.next);
    if (r.code !== 234) {
      stlsSupported(A, H, P, false);
      // ftp.close：送 QUIT 就關
      sendOpen(A, c.sock, 'QUIT\r\n'); A.close(c.sock);
      return { ok: false, err: `FTP AUTH TLS error: ${luaS(r.msg)}` };
    }
    stlsSupported(A, H, P, true);
    return { ok: true, sock: c.sock };
  },
  *imap(A, H, P) {
    const c = yield* lineStarttls(A, 'IMAP');
    if (!c.sock) return { ok: false, err: c.err };
    const k = c.sock;
    A.keep(k);
    if (!/^\* OK/.test(c.banner)) return { ok: false, err: 'IMAP protocol mismatch' };
    sendOpen(A, k, 'A001 CAPABILITY\r\n');
    let res = lineOf(yield* A.recvLines(k, 1));
    if (!/STARTTLS/.test(res)) { stlsSupported(A, H, P, false); A.debug(1, "Server doesn't support STARTTLS"); return { ok: false, err: 'Failed to connect to IMAP server' }; }
    sendOpen(A, k, 'A002 STARTTLS\r\n');
    res = lineOf(yield* A.recvLines(k, 1));
    if (!/^A002 OK/.test(res)) { stlsSupported(A, H, P, false); A.debug(1, `Error: ${res}`); return { ok: false, err: 'Failed to connect to IMAP server' }; }
    stlsSupported(A, H, P, true);
    return { ok: true, sock: k };
  },
  *ldap(A, H, P) {
    // nmap.new_socket()、connect(host, port, "tcp")：預設的 30 秒
    const s = yield* A.connect();
    if (!s.sock) return { ok: false, err: 'Failed to connect to LDAP server' };
    const k = s.sock;
    A.keep(k);
    sendOpen(A, k, LDAP_STARTTLS);
    const x = yield* A.receive(k);
    if (!x.ok) return { ok: false, err: 'STARTTLS failed' };
    const r = x.data, W = 'sslcert.lua:322';
    let [, p] = berLength(r, 1, W);
    [, p] = ldapDecode(A, r, p, W);
    const op = unpackAt(r, p++, 1, W).charCodeAt(0);
    // asn1.intToBER：先看 Application（0x40），再看 ContextSpecific、Private
    const cls = op & 0x40 ? 0x40 : op & 0x80 ? 0x80 : 0, num = op - cls - (op & 0x20);
    if (num !== 24) { stlsSupported(A, H, P, false); A.debug(1, `STARTTLS failed (got wrong op number: ${num})`); return { ok: false, err: 'STARTTLS failed' }; }
    [, p] = berLength(r, p, W);
    const [code] = ldapDecode(A, r, p, W);
    if (code !== 0) { stlsSupported(A, H, P, false); A.debug(1, `STARTTLS failed (LDAP error code is: ${code == null ? 'not a number' : code})`); return { ok: false, err: 'STARTTLS failed' }; }
    stlsSupported(A, H, P, true);
    return { ok: true, sock: k };
  },
  *lmtp(A, H, P) { return yield* smtpStarttls(A, H, P, true); },
  *mysql(A, H, P) {
    const c = yield* A.opencon(null);
    if (!c.sd) return { ok: false, err: `Failed to connect to MySQL server: ${oopsStr(A, c.err)}` };
    A.keep(c.sd);
    const g = yield* mysqlGreeting(A, c.sd);
    if (!g.ok) return { ok: false, err: `MySQL handshake error: ${g.err}` };
    if (g.caps == null) throw luaErr('sslcert.lua:408', "attempt to perform bitwise operation on a nil value (field 'capabilities')");
    if (!(g.caps & 0x800)) return { ok: false, err: 'MySQL server does not support SSL' };
    A.send(c.sd, MYSQL_SSLREQ);
    return { ok: true, sock: c.sd };
  },
  *nntp(A, H, P) {
    const c = yield* lineStarttls(A, 'NNTP');
    if (!c.sock) return { ok: false, err: c.err };
    const k = c.sock;
    A.keep(k);
    if (!/^200/.test(c.banner)) return { ok: false, err: 'NNTP protocol mismatch' };
    sendOpen(A, k, 'STARTTLS\r\n');
    const res = lineOf(yield* A.recvLines(k, 1));
    if (!/^382 /.test(res)) { stlsSupported(A, H, P, false); A.debug(1, `Error: ${res}`); sendOpen(A, k, 'QUIT\r\n'); A.close(k); return { ok: false, err: 'NNTP server does not support STARTTLS' }; }
    stlsSupported(A, H, P, true);
    return { ok: true, sock: k };
  },
  *pop3(A, H, P) {
    const c = yield* lineStarttls(A, 'POP3');
    if (!c.sock) return { ok: false, err: c.err };
    const k = c.sock;
    A.keep(k);
    if (!/^\+OK/.test(c.banner)) return { ok: false, err: 'POP3 protocol mismatch' };
    sendOpen(A, k, 'STLS\r\n');
    const res = lineOf(yield* A.recvLines(k, 1));
    if (!/^\+OK/.test(res)) { stlsSupported(A, H, P, false); A.debug(1, `Error: ${res}`); sendOpen(A, k, 'QUIT\r\n'); return { ok: false, err: 'Failed to connect to POP3 server' }; }
    stlsSupported(A, H, P, true);
    return { ok: true, sock: k };
  },
  *postgres(A, H, P) {
    // SSLRequest：長度 8、80877103
    const c = yield* A.opencon('\0\0\0\x08\x04\xd2\x16\x2f');
    if (!c.sd) return { ok: false, err: `Failed to connect to Postgres server: ${oopsStr(A, c.err)}` };
    A.keep(c.sd);
    if (/^[SY]/.test(c.response)) { stlsSupported(A, H, P, true); return { ok: true, sock: c.sd }; }
    if (/^N/.test(c.response)) { stlsSupported(A, H, P, false); return { ok: false, err: 'Postgres server does not support SSL' }; }
    return { ok: false, err: 'Unknown response from Postgres server' };
  },
  *smtp(A, H, P) { return yield* smtpStarttls(A, H, P, false); },
  *tds(A, H, P) {
    // TDSStream:Connect：5 秒連線，之後用 mssql.timeout（預設 30 秒）
    const s = yield* A.connect(5000);
    if (!s.sock) { A.debug(2, `MSSQL: Socket connection failed on ${H.ip}:${P.number}`); return { ok: false, err: 'Socket connection failed' }; }
    const k = s.sock, name = `${H.ip}:${P.number}`;
    A.keep(k);
    A.setTimeout(k, 30000);
    A.send(k, TDS_PRELOGIN);
    const x = yield* tdsReceive(A, k, name);
    if (!x.ok) return { ok: false, err: x.err };
    if (!tdsPrelogin(A, x.data)) return { ok: false, err: 'Invalid pre-login response' };
    const b = x.data;
    let enc = null;
    for (let p = 0; ;) {
      const t = unpackAt(b, p, 1, 'sslcert.lua:563').charCodeAt(0);
      if (t === 0xff) break;
      unpackAt(b, p + 1, 4, 'sslcert.lua:563');
      const at = (b.charCodeAt(p + 1) << 8) | b.charCodeAt(p + 2);
      p += 5;
      if (t === 1) { enc = unpackAt(b, at, 1, 'sslcert.lua:566').charCodeAt(0); break; }
    }
    if (enc == null) { stlsSupported(A, H, P, false); return { ok: false, err: 'no encryption option found' }; }
    if (enc === 0) { stlsSupported(A, H, P, false); return { ok: false, err: 'Server refused encryption' }; }
    if (enc === 3) { stlsSupported(A, H, P, false); return { ok: false, err: 'Server does not support encryption' }; }
    stlsSupported(A, H, P, true);
    // WrappedSocket：送的包成 PRELOGIN 的 TDS 封包（序號接著加），收的拆掉 TDS 的標頭（型態 0x12）
    let pid = x.pid;
    const wrap = {
      close: () => A.close(k),
      send: (d) => { pid = (pid + 1) & 255; A.send(k, chr(0x12, 1, ((d.length + 8) >> 8) & 255, (d.length + 8) & 255, 0, 0, pid, 0) + d); return true; },
      *receive() {
        let combined = '', rb = '';
        for (let more = true; more;) {
          if (rb.length < 8) { const y = yield* A.recvBytes(k, 8 - rb.length); if (!y.ok) return y; rb += y.data; }
          if (rb.length < 8) return { ok: false, err: 'Server returned short packet' };
          const st = rb.charCodeAt(1), len = (rb.charCodeAt(2) << 8) | rb.charCodeAt(3);
          if (len > rb.length) { const y = yield* A.recvBytes(k, len - rb.length); if (!y.ok) return y; rb += y.data; }
          combined += rb.slice(8, len);
          rb = rb.slice(len);
          more = (st & 1) !== 1;
        }
        return { ok: true, data: combined };
      },
    };
    return { ok: true, sock: { wrap } };
  },
  *vnc(A, H, P) {
    // VNC:new 的 socket：5 秒
    const s = yield* A.connect(5000);
    if (!s.sock) return { ok: false, err: `Failed to connect to VNC server: ${s.err}` };
    const k = s.sock;
    A.keep(k);
    const h = yield* vncHandshake(A, k);
    if (!h.ok) return { ok: false, err: `Failed VNC handshake: ${h.err}` };
    if (h.types.includes(19)) {
      const v = yield* vncVencrypt(A, k);
      if (!v.ok) return { ok: false, err: `Failed VeNCrypt handshake: ${v.err}` };
      const best = VENCRYPT_ORDER.find((t) => v.types.includes(t));
      if (best == null) { stlsSupported(A, H, P, false); return { ok: false, err: 'No TLS VeNCrypt auth subtype received' }; }
      A.send(k, chr(best >>> 24, (best >> 16) & 255, (best >> 8) & 255, best & 255));
      const x = yield* A.recvBuf(k, numBytes(1));
      if (!x.ok || x.data.charCodeAt(0) !== 1) { stlsSupported(A, H, P, false); return { ok: false, err: 'VeNCrypt auth subtype refused' }; }
      stlsSupported(A, H, P, true);
      return { ok: true, sock: k };
    }
    if (h.types.includes(18)) { A.send(k, '\x12'); stlsSupported(A, H, P, true); return { ok: true, sock: k }; }
    stlsSupported(A, H, P, false);
    return { ok: false, err: 'No TLS auth types supported' };
  },
  *xmpp(A, H, P) {
    const start = `<?xml version='1.0' ?>\r\n<stream:stream xmlns:stream='http://etherx.jabber.org/streams' xmlns='jabber:client' to='${H.name || ''}' version='1.0'>\r\n`;
    // set_timeout(5000) 之後才 connect：連線也是 5 秒
    const s = yield* A.connect(5000);
    if (!s.sock) { A.debug(1, `Can't send: ${s.err}`); return { ok: false, err: 'Failed to connect to XMPP server' }; }
    const k = s.sock;
    A.send(k, start);
    let x = yield* A.receive(k);
    // 印的是上一次 send 的 err（成功的 send 沒有第二個回傳值）
    if (!x.ok) { A.debug(1, "Couldn't receive: nil"); A.close(k); return { ok: false, err: 'Failed to connect to XMPP server' }; }
    A.send(k, "<starttls xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>\r\n");
    x = yield* A.receive(k);
    if (!x.ok) { A.debug(1, "Couldn't receive: nil"); A.close(k); return { ok: false, err: 'Failed to connect to XMPP server' }; }
    if (x.data.includes('proceed')) { stlsSupported(A, H, P, true); return { ok: true, sock: k }; }
    x = yield* A.receive(k);
    if (!x.ok) { A.debug(1, "Couldn't receive: nil"); A.close(k); return { ok: false, err: 'Failed to connect to XMPP server' }; }
    if (x.data.includes('proceed')) { stlsSupported(A, H, P, true); return { ok: true, sock: k }; }
    A.keep(k);
    stlsSupported(A, H, P, false);
    return { ok: false, err: 'Failed to connect to XMPP server' };
  },
};
/** xmpp_prepare_tls（要 reconnect 的那一份）：xmpp.XMPP 的 connect（starttls 選項），收到 proceed 就 reconnect_ssl、再 connect 一次 */
function* xmppTls(A, H, P) {
  const server = H.targetname || H.name || H.ip;
  const s = yield* A.connect(10000);
  if (!s.sock) return { ok: null };
  const k = s.sock;
  A.keep(k);
  let starttls = true;
  // XMPP:send：先用 1 毫秒的逾時把等著的資料（到 \0 為止）讀掉，再送
  const xsend = function* (d) {
    A.setTimeout(k, 1);
    for (;;) { const y = yield* A.recvBuf(k, (b) => { const i = b.indexOf('\0'); return i < 0 ? null : i + 1; }); if (!y.ok) break; }
    A.setTimeout(k, 10000);
    A.send(k, d);
  };
  const tag = function* () {
    for (;;) {
      const y = yield* A.recvBuf(k, patLimit(/>/, 2048));
      if (!y.ok) return null;
      const t = xmlTag(y.data);
      if (!t) throw luaErr('xmpp.lua:180', "attempt to index a nil value (local 'result')");
      return t;
    }
  };
  const connect = function* () {
    yield* xsend(`<?xml version='1.0' ?><stream:stream to='${server}' xmlns='jabber:client' xmlns:stream='http://etherx.jabber.org/streams' version='1.0'>`);
    let version = null, start = null;
    for (;;) {
      let t = yield* tag();
      if (!t) return { ok: false, err: 'ERROR: Failed to connect to server' };
      if (t.name === 'stream:stream') version = t.attrs.version ?? null;
      else if (t.name === 'starttls' && t.start) {
        t = yield* tag();
        if (!t) return { ok: false, err: 'ERROR: Failed to connect to server' };
        start = t.name !== 'starttls' ? t.name : 'optional';
      }
      if (t.name === 'stream:features' && t.finish) break;
    }
    if (version !== '1.0') return { ok: false, err: 'ERROR: Only version 1.0 is supported' };
    if (start === 'required' || starttls) {
      yield* xsend("<starttls xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>");
      const t = yield* tag();
      if (!t) return { ok: false, err: 'ERROR: Failed to receive from server' };
      if (t.name === 'proceed') { yield* A.reconnectSsl(k); starttls = false; return yield* connect(); }
    }
    return { ok: true };
  };
  const r = yield* connect();
  if (!r.ok) return { ok: false, err: 'Failed to connected' };
  stlsSupported(A, H, P, true);
  return { ok: true, sock: k };
}
/** SPECIALIZED_PREPARE_TLS（服務名稱或埠號；有 OpenSSL，getCertificate 用這一份）、WITHOUT_RECONNECT 與 TDS 包起來的 */
const stlsTable = (fn) => ({ ftp: fn('ftp'), 21: fn('ftp'), nntp: fn('nntp'), 119: fn('nntp'), imap: fn('imap'), 143: fn('imap'), ldap: fn('ldap'), 389: fn('ldap'), lmtp: fn('lmtp'), pop3: fn('pop3'), 110: fn('pop3'),
  postgresql: fn('postgres'), 5432: fn('postgres'), smtp: fn('smtp'), 25: fn('smtp'), 587: fn('smtp'), mysql: fn('mysql'), 3306: fn('mysql'), xmpp: fn('xmpp'), 5222: fn('xmpp'), 5269: fn('xmpp'), vnc: fn('vnc'), 5900: fn('vnc') });
// eslint-disable-next-line require-yield
const PREPARE_TLS = { ...stlsTable((n) => (n === 'xmpp' ? xmppTls : tlsReconnect(n))), 'ms-sql-s': function* () { return { ok: false, err: 'Full SSL connection over TDS not supported' }; } };
const PREPARE_TLS_NR = stlsTable((n) => STARTTLS[n]);
const WRAPPED_TLS_NR = { 'ms-sql-s': STARTTLS.tds };
const pick = (t, P) => (Object.hasOwn(t, P.ver.name) ? t[P.ver.name] : null) || (Object.hasOwn(t, P.number) ? t[P.number] : null);
/** sslcert.getPrepareTLSWithoutReconnect：要先 STARTTLS 的埠（UDP、已經知道是 SSL 的不用），先看 registry 有沒有失敗過 */
function prepareTlsNr(P) {
  if (P.protocol === 'udp' || P.ver.tunnel === 'ssl') return null;
  return stlsChecked(pick(PREPARE_TLS_NR, P) || pick(WRAPPED_TLS_NR, P)) || null;
}
/** sslcert.isPortSupported：STARTTLS 之後 reconnect_ssl 的那一份 */
function portSupported(P) {
  if (P.protocol === 'udp' || P.ver.tunnel === 'ssl') return null;
  return stlsChecked(pick(PREPARE_TLS, P)) || null;
}
/**
 * sslcert.getCertificate：先看 host.registry["ssl-cert"]；不知道是 SSL 的埠先試 TDS 包起來的（ms-sql-s）、再試 STARTTLS 之後 reconnect_ssl，
 * 再來是 nsock 的 SSL 連線、自己交握（sslcert-cache-mutex 是整次執行共用的一把鎖）
 */
function* getCertificate(A, H, P) {
  const mu = 'sslcert-cache-mutex';
  yield* A.lock(mu);
  const reg = H.registry['ssl-cert'];
  if (reg && reg[P.number]) { A.debug(2, 'sslcert: Returning cached SSL certificate'); A.unlock(mu); return { ok: true, cert: reg[P.number] }; }
  let cert = null;
  const wrapper = pick(WRAPPED_TLS_NR, P), special = pick(PREPARE_TLS, P);
  if (wrapper && P.ver.tunnel !== 'ssl') {
    const w = yield* wrapper(A, H, P);
    if (!w.ok) A.debug(1, `Wrapper function error: ${luaS(w.err)}`);
    else { const h = yield* handshakeCert(A, w.sock, Math.floor(A.unixNow())); if (h.ok) cert = h.cert; A.close(w.sock); }
  }
  if (!cert && special && P.ver.tunnel !== 'ssl') {
    const s = yield* special(A, H, P);
    if (!s.ok) A.debug(1, `Specialized function error: ${luaS(s.err)}`);
    else { cert = A.peerCert(s.sock); A.close(s.sock); }
  }
  if (!cert) {
    const s = yield* A.sslConnect();
    if (!s.sock) A.debug(1, `SSL connect error: ${s.err}`);
    else { cert = A.peerCert(s.sock); A.close(s.sock); }
  }
  if (!cert) {
    const c = yield* A.connect();
    if (!c.sock) A.debug(1, `Connect error: ${c.err}`);
    else { const h = yield* handshakeCert(A, c.sock, Math.floor(A.unixNow())); if (h.ok) cert = h.cert; A.close(c.sock); }
  }
  if (!cert) { A.unlock(mu); return { ok: false, err: 'No certificate found' }; }
  (H.registry['ssl-cert'] ||= {})[P.number] = cert;
  A.unlock(mu);
  return { ok: true, cert };
}
/** tls.servername：--script-args tls.servername 優先，不然是 host.targetname */
const tlsServername = (A, H) => A.arg('tls.servername') ?? (H.targetname || null);
/** ssl-cert 的 stringify_name：commonName、organizationName、stateOrProvinceName、countryName 照這個順序；-vv 再照 pairs 的順序加其他欄位 */
const SSL_NAME_FIELDS = ['commonName', 'organizationName', 'stateOrProvinceName', 'countryName'];
function sslName(A, pairs, vb) {
  const t = {};
  for (const [k, v] of pairs) t[k] = v; // 同一個欄位有好幾個：後面的蓋掉前面的（lua_settable）
  const f = SSL_NAME_FIELDS.filter((k) => t[k] != null).map((k) => `${k}=${t[k]}`);
  if (vb > 1) for (const k of A.pairs(Object.keys(t))) if (!SSL_NAME_FIELDS.includes(k)) f.push(`${k}=${t[k]}`);
  return f.join('/');
}
/** outlib.sorted_by_key：照鍵排好 */
const sortedName = (pairs) => { const t = {}; for (const [k, v] of pairs) t[k] = v; return new Map(Object.keys(t).sort().map((k) => [k, t[k]])); };
/** datetime.format_timestamp(表)：ASN1_TIME 解出來的年月日時分秒（UTC），沒有時區 */
const asnStamp = (ms) => new Date(Math.floor(ms / 1000) * 1000).toISOString().slice(0, 19);
const hexGroups = (s) => toHex(s).match(/.{1,4}/g).join(' ');

const SCRIPTS = {
  // address-info：IPv6 位址裡藏的資訊（EUI-64 的 MAC、6to4、Teredo…）；IPv4 的 do_ipv4 是空的（intentionally empty）
  'address-info': {
    hostrule: () => true,
    // eslint-disable-next-line require-yield
    *action() { return undefined; },
  },
  // creds-summary：其他腳本（暴力破解之類）記下來的帳號密碼；遊戲裡選得到的腳本都不會記，postrule 是 false
  'creds-summary': {
    postrule: () => false,
    // eslint-disable-next-line require-yield
    *action() { return undefined; },
  },
  // ipv6-node-info：要 root、而且是 IPv6 的目標（#host.bin_ip == 16）
  'ipv6-node-info': {
    hostrule: () => false,
    // eslint-disable-next-line require-yield
    *action() { return undefined; },
  },
  // ssl-cert：sslcert.getCertificate 拿到的憑證；有 -v（用名稱選的腳本本來就 +1）加簽發者、公鑰、簽章演算法、MD5 / SHA-1，-vv 再加其他欄位與 PEM
  'ssl-cert': {
    *rule(A, H, P, S) { return (yield* sslRule(A, H, P, S)) || starttls(P); },
    *action(A, H, P) {
      H.targetname = tlsServername(A, H);
      const r = yield* getCertificate(A, H, P);
      if (!r.ok) { if (!r.skip) A.debug(1, `getCertificate error: ${r.err || 'unknown'}`); return undefined; }
      const c = r.cert, vb = A.verbose;
      const tab = new Map([['subject', sortedName(c.subject)], ['issuer', sortedName(c.issuer)]]);
      tab.set('pubkey', new Map(c.pubkey.type === 'rsa' ? [['type', 'rsa'], ['bits', c.pubkey.bits], ['modulus', c.pubkey.modulus], ['exponent', c.pubkey.exponent]]
        : [['type', c.pubkey.type], ['bits', c.pubkey.bits], ['ecdhparams', { curve_params: new Map([['ec_curve_type', 'namedcurve'], ['curve', c.pubkey.ecdhparams.curve_params.curve]]) }]]));
      if (c.extensions.length) tab.set('extensions', c.extensions.map((e) => new Map([['name', e.name], ['value', e.value], ...(e.critical ? [['critical', true]] : [])])));
      tab.set('sig_algo', c.sig_algorithm);
      tab.set('validity', new Map([['notBefore', asnStamp(c.validity.notBefore)], ['notAfter', asnStamp(c.validity.notAfter)]]));
      tab.set('md5', toHex(c.md5)); tab.set('sha1', toHex(c.sha1)); tab.set('pem', c.pem);
      const lines = [`Subject: ${sslName(A, c.subject, vb)}`];
      const san = c.extensions.find((e) => e.name === 'X509v3 Subject Alternative Name');
      if (san) lines.push(`Subject Alternative Name: ${san.value}`);
      if (vb > 0) lines.push(`Issuer: ${sslName(A, c.issuer, vb)}`, `Public Key type: ${c.pubkey.type}`, `Public Key bits: ${c.pubkey.bits}`, `Signature Algorithm: ${c.sig_algorithm}`);
      lines.push(`Not valid before: ${asnStamp(c.validity.notBefore)}`, `Not valid after:  ${asnStamp(c.validity.notAfter)}`);
      if (vb > 0) lines.push(`MD5:   ${hexGroups(c.md5)}`, `SHA-1: ${hexGroups(c.sha1)}`);
      if (vb > 1) lines.push(c.pem);
      return { tab, str: lines.join('\n') };
    },
  },
  // ssl-known-key：憑證的 SHA-1 在 nselib/data/ssl-fingerprints（各家設備出廠共用的金鑰）裡就報出來
  'ssl-known-key': {
    *rule(A, H, P, S) { return yield* sslRule(A, H, P, S); },
    *action(A, H, P) {
      H.targetname = tlsServername(A, H);
      if (A.arg('ssl-known-key.fingerprintfile') != null) { A.hint('ssl-known-key 的 fingerprintfile 參數（用自己的指紋檔）還沒有做'); return undefined; }
      // get_fingerprints：第一次讀檔、存在 nmap.registry.ssl_fingerprints（之後的執行緒用快取）
      if (A.registry.ssl_fingerprints) A.debug(2, 'Using cached SSL fingerprints.');
      else {
        A.debug(2, `Loading SSL fingerprints from ${NSE_SCRIPTS_DIR.replace(/scripts\/$/, '')}nselib/data/ssl-fingerprints.`);
        if (A.debugging >= 4) A.hint('ssl-known-key：遊戲沒有帶 nmap 的指紋資料庫（ssl-fingerprints），-d4 逐筆載入的「Starting new section」「Added key」不會印；遊戲裡的憑證也都不在那個資料庫裡');
        A.registry.ssl_fingerprints = true;
      }
      const r = yield* getCertificate(A, H, P);
      if (!r.ok) { if (!r.skip) A.debug(1, `sslcert.getCertificate error: ${r.err}`); return undefined; }
      A.debug(2, `${hexGroups(r.cert.sha1)} was not in the database.`);
      return undefined;
    },
  },
  // ssh-hostkey：SSH 1 一次、SSH 2 每一種主機金鑰各一次（ssh-dss、ssh-rsa、ECDSA 三種、ED25519），每次一條新的連線；
  // 結果記在 nmap.registry.sshhostkey，postrule 找出用同一把金鑰的主機（同一台設備的好幾個位址）
  'ssh-hostkey': {
    rule: (H, P) => shortSsh(H, P),
    postrule: (H, P, S) => !!(S.registry && S.registry.sshhostkey),
    *action(A, H, P) {
      if (A.type === 'postrule') {
        const hostkeys = new Map(), revmap = new Map();
        for (const ip of A.pairs(Object.keys(A.registry.sshhostkey))) {
          for (const key of A.registry.sshhostkey[ip]) {
            const fp = fpHex(key);
            if (!hostkeys.has(fp)) { hostkeys.set(fp, []); revmap.set(fp, { fingerprint: keyMd5(key.fp).match(/../g).join(':'), type: key.type, bits: key.bits }); }
            if (!hostkeys.get(fp).includes(ip)) hostkeys.get(fp).push(ip);
          }
        }
        const out = [], tab = [];
        for (const fp of A.pairs([...hostkeys.keys()])) {
          const hosts = hostkeys.get(fp);
          if (hosts.length < 2) continue;
          hosts.sort((a, b) => ipNum(a) - ipNum(b));
          out.push([`Key ${fp} used by:`, ...hosts].join('\n  '));
          tab.push({ key: revmap.get(fp), hosts: [...hosts] });
        }
        return out.length ? { tab, str: 'Possible duplicate hosts\n' + out.join('\n') } : undefined;
      }
      // 沒有 -sV（或 -sV 不覺得是 ssh）：先 comm.opencon 看第一行是不是 SSH 開頭（這條連線也沒關）
      if ((P.ver.conf || 0) < 8 || P.ver.name !== 'ssh') {
        const k = yield* A.sock(Math.min(8000, Math.max(1000, H.toSec * (8000 + 6000) / 7)));
        let banner = 'Failed to connect';
        if (k) { k.tmo = 6000 + Math.min(8000, Math.max(1000, H.toSec * (8000 + 6000) / 7)); const x = yield { op: 'recv', sock: k }; banner = x.ok ? x.data : 'receive failed'; if (x.ok) A.keep(k); else A.close(k); }
        if (!/^SSH/.test(banner)) { A.debug(1, 'Service does not appear to be SSH: quitting.'); return undefined; }
      }
      const fmt = String(A.rawArg('ssh_hostkey') ?? 'md5'), BITS = { md5: 1, hex: 1, sha256: 2, bubble: 4, visual: 8, full: 16, all: 0xffff };
      let mask = 0;
      for (const w of fmt.match(/[A-Za-z0-9]+/g) || []) mask |= BITS[w] || 0;
      const keys = [];
      const k1 = yield* sshFetch1(A);
      if (k1) keys.push(k1);
      for (const t of ['ssh-dss', 'ssh-rsa', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-ed25519']) { const k = yield* sshFetch2(A, t); if (k) keys.push(k); }
      if (!keys.length) return undefined;
      const reg = (A.registry.sshhostkey ||= {});
      const tab = [];
      for (const key of keys) {
        (reg[H.ip] ||= []).push(key);
        const lines = [];
        if (mask & 1) lines.push(fpHex(key));
        if (mask & 2) lines.push(fpB64(key));
        if (mask & 4) lines.push(fpBubble(key));
        if (mask & 8) lines.push(fpVisual(key));
        if (A.verbose > 1 || mask & 16) lines.push(key.full);
        tab.push(new Tostr({ fingerprint: keyMd5(key.fp), type: key.type, bits: key.bits, key: key.key }, lines.join('\n')));
      }
      if (A.arg('known-hosts') != null) A.hint('ssh-hostkey 的 known-hosts 參數（和 known_hosts 檔比對）還沒有做');
      return { tab };
    },
  },
  // sshv1：送 SSH-1.5 的版本字串，回來的是 SSH 1 的封包（padding 是 0、型別 2）就是還接受 SSH 1
  sshv1: {
    rule: (H, P) => shortSsh(H, P),
    *action(A) {
      const k = yield* A.sock();
      if (!k) return undefined;
      let r = yield* A.recvLines(k, 1);
      if (!r.ok || !/^SSH-[\s\S]+\n$/.test(r.data)) { A.close(k); return undefined; }
      A.send(k, 'SSH-1.5-NmapNSE_1.0\n');
      r = yield* A.recvBytes(k, 13);
      // eslint-disable-next-line no-control-regex
      if (!r.ok || !/^[\s\S]{4}\0+\x02/.test(r.data)) { A.close(k); return undefined; }
      A.close(k);
      return { str: 'Server supports SSHv1' };
    },
  },
  // ssh2-enum-algos：送預設的 KEXINIT（diffie-hellman-group1-sha1、ssh-dss…），只看伺服器的 KEXINIT；兩個方向一樣的合成一欄
  'ssh2-enum-algos': {
    rule: (H, P) => shortSsh(H, P),
    *action(A) {
      const k = yield* A.sock();
      if (!k) return undefined;
      A.send(k, 'SSH-2.0-Nmap_SSH2_Enum_Algos\r\n');
      let r = yield* A.recvBuf(k, (b) => { const i = b.indexOf('\n'); return i < 0 ? null : i + 1; });
      if (!r.ok) { A.close(k); return undefined; }
      A.send(k, nmapKexinit({}, A.rbytes));
      r = yield* A.recvBuf(k, ssh2Len);
      A.close(k);
      if (!r.ok) return undefined;
      const p = parseKexinit(sshPayload(r.data));
      if (!p) return undefined;
      const lists = ['kex_algorithms', 'server_host_key_algorithms'];
      for (const t of ['encryption_algorithms', 'mac_algorithms', 'compression_algorithms']) {
        const c2s = p[t + '_client_to_server'], s2c = p[t + '_server_to_client'];
        if (c2s === s2c) { p[t] = c2s; lists.push(t); } else lists.push(t + '_client_to_server', t + '_server_to_client');
      }
      const out = new Map();
      for (const l of lists) {
        const a = p[l].length ? p[l].split(',') : [];
        out.set(l, new Tostr(a, A.verbose > 0 ? `(${a.length})\n      ${a.join('\n      ')}` : `(${a.length})`));
      }
      return { tab: out };
    },
  },
  'fingerprint-strings': {
    rule: (H, P) => !!P.ver.fp,
    // eslint-disable-next-line require-yield
    *action(A, H, P) {
      const responses = parseFp(P.ver.fp);
      const probes = [...responses.keys()].sort();
      if (!probes.length) return undefined;
      const invert = new Map();
      for (const p of probes) {
        let plain = fpStrings(responses.get(p), 4);
        if (plain == null) continue;
        plain = plain.replace(/^[\n ]*/, '\n    ').replace(/[\n ]+$/, '');
        if (plain === '') continue;
        if (invert.has(plain)) invert.get(plain).push(p); else invert.set(plain, [p]);
      }
      if (!invert.size) return undefined;
      const lookup = new Map();
      for (const [plain, list] of invert) lookup.set(list.join(', '), plain);
      return { tab: new Map([...lookup.keys()].sort().map((l) => [l, lookup.get(l)])) };
    },
  },
  'hnap-info': {
    rule: (H, P, S) => shortHttp(P) && S.intensity >= 7,
    *action(A, H, P) {
      const [ok404, res404] = yield* A.identify404();
      if (ok404 && res404 === 200) { A.debug(1, `Exiting due to ambiguous response from web server on ${H.ip}:${P.number}. All URIs return status 200.`); return undefined; }
      const r = yield* A.httpGet('/HNAP1');
      if (r.status !== 200) return undefined;
      const out = new Map();
      for (const m of String(r.body || '').matchAll(/<(?:\w+:)?(\w+)[^>]*>\s*([^<]*?)\s*</g)) {
        const name = HNAP_EL[m[1]];
        if (!name || m[2] === '') continue;
        if (name === 'SOAPACTIONS' || name === 'Sub Device URLs' || name === 'Type') { if (!out.has(name)) out.set(name, []); out.get(name).push(m[2]); } else out.set(name, m[2]);
      }
      if (!out.size) return undefined;
      P.ver.name = 'hnap'; P.ver.conf = 10;
      P.ver.product = out.get('Description') ?? null; P.ver.version = out.get('Model') ?? null;
      P.ver.devicetype = out.has('Type') ? out.get('Type')[0] : null;
      if (out.has('Vendor') && out.has('Model')) P.ver.cpe.push(`cpe:/h:${out.get('Vendor').toLowerCase()}:${out.get('Model').toLowerCase()}`);
      A.setVersion('hardmatched');
      return { tab: out };
    },
  },
  // ───── http 的預設腳本（每個要求都真的送到伺服器；http.get 有整次執行共用的快取） ─────
  'http-title': {
    rule: (H, P) => shortHttp(P),
    *action(A) {
      const r = yield* A.http.get(A.arg('url') ?? '/');
      let redirect = null;
      if (r.location) {
        redirect = r.location[r.location.length - 1];
        if (/30\d/.test(String(r.status))) return { tab: new Map([['redirect_url', redirect]]), str: `Did not follow redirect to ${redirect}` };
      }
      if (r.body == null) return undefined;
      const m = /<[Tt][Ii][Tt][Ll][Ee][^>]*>([^<]*)<\/[Tt][Ii][Tt][Ll][Ee]>/.exec(r.body), title = m ? m[1] : null;
      let shown;
      if (title != null && title !== '') { shown = title.replace(/[\n\r\t]/g, ''); if (shown.length > 65) shown = shown.slice(0, 62) + '...'; }
      else shown = "Site doesn't have a title" + (r.header['content-type'] ? ` (${r.header['content-type']}).` : '.');
      const tab = new Map();
      if (title != null) tab.set('title', title);
      if (redirect != null) tab.set('redirect_url', redirect);
      return { tab, str: shown + (redirect != null ? `\nRequested resource was ${redirect}` : '') };
    },
  },
  'http-methods': {
    rule: (H, P) => shortHttp(P),
    *action(A) {
      const SAFE = ['GET', 'HEAD', 'POST', 'OPTIONS'], UNSAFE = ['DELETE', 'PUT', 'CONNECT', 'TRACE'];
      const path = A.arg('url-path') ?? '/', retest = A.arg('retest') ?? false, testAll = A.arg('test-all') ?? false;
      let r = yield* A.http.generic('OPTIONS', path), optLine = null;
      if (r.status == null) A.debug(1, `OPTIONS ${path} failed.`);
      else {
        optLine = r.statusLine;
        A.debug(1, `HTTP Status for OPTIONS is ${r.status}`);
        if (!(r.header.allow || r.header.public)) A.debug(1, `No Allow or Public header in OPTIONS response (status code ${r.status})`);
      }
      // merge_headers：Allow 與 Public 照「,%s*」切開，去掉重複的
      const methods = [], seen = new Set();
      for (const n of ['allow', 'public']) if (r.header[n] != null) for (const v of r.header[n].split(/,\s*/)) { if (!seen.has(v)) methods.push(v); seen.add(v); }
      const toTest = SAFE.filter((m) => !methods.includes(m));
      if (testAll) toTest.push(...UNSAFE.filter((m) => !methods.includes(m)));
      const rnd = yield* A.http.generic(A.randomString(4, 'abcdefghijklmnopqrstuvwxyz').toUpperCase(), path);
      if (rnd.status != null) A.debug(1, `Response Code to Random Method is ${rnd.status}`); else A.debug(1, `Random Method ${path} failed.`);
      // check_allowed：405、501 不算；4xx、5xx 跟亂編的方法一樣的也不算
      const lines = {};
      for (const m of toTest) {
        r = yield* A.http.generic(m, path);
        if (r.status == null || r.status === 405 || r.status === 501 || (r.status >= 400 && r.status < 600 && r.status === rnd.status)) continue;
        A.debug(2, `Method ${m} not in OPTIONS found to exist. STATUS ${r.status}`);
        methods.push(m); lines[m] = r.statusLine;
      }
      const out = new Map();
      if (A.verbose > 0 && methods.length) out.set('Supported Methods', new Tostr([...methods], methods.join(' ')));
      const risky = methods.filter((m) => !SAFE.includes(m));
      if (risky.length) out.set('Potentially risky methods', new Tostr(risky, risky.join(' ')));
      if (path !== '/') out.set('Path tested', path);
      if (retest) {
        const sl = new Map();
        for (const m of methods) {
          let s;
          if (m === 'OPTIONS') s = optLine;
          else if (toTest.includes(m)) s = lines[m];
          else { const x = yield* A.http.generic(m, path); s = x.status == null ? 'Error getting response' : x.statusLine; }
          sl.set(m, String(s).replace(/\r|\n/g, ''));
        }
        out.set('Status Lines', sl);
      }
      return out.size ? { tab: out } : undefined;
    },
  },
  'http-robots.txt': {
    rule: (H, P) => shortHttp(P),
    *action(A) {
      const r = yield* A.http.get('/robots.txt');
      if (r.status !== 200) return undefined;
      const v = A.verbose + A.debugging * 2, out = [];
      // buildOutput：重複的（或只差第一個字）不要；一行湊到 50 個字就在下一個前面換行（last_len 是這個執行緒的區域變數）
      let last = 0;
      const add = (w) => {
        if (!w.length) return;
        for (const x of out) if (w === x || w === x.slice(1)) return;
        if (last === 0 || last + w.length <= 50) { last += w.length; out.push(w); } else { last = 0; out.push('\n' + w); }
      };
      for (const line of String(r.body).split(/[\r\n]+/)) for (const m of line.matchAll(/[Dd]isallow:\s*(.*)/g)) add(m[1].replace(/\s*#.*/, ''));
      const n = out.length;
      if (n === 0) return undefined;
      let detail = v > 1 && v < 5 ? 40 : v >= 5 ? n : 15;
      if (detail > n) detail = n;
      return { str: `${n} disallowed ${n === 1 ? 'entry ' : 'entries '}${detail === 0 || detail === n ? '\n' : `(${detail} shown)\n`}${out.slice(0, detail).join(' ')}` };
    },
  },
  'http-favicon': {
    rule: (H, P) => shortHttp(P),
    *action(A, H, P) {
      const root = A.arg('favicon.root') ?? '', uri = A.arg('favicon.uri');
      let ans = null;
      if (uri != null) { ans = yield* A.http.get(root + '/' + uri); A.debug(4, `Using URI ${uri}`); }
      else {
        const idx = yield* A.http.get(root + '/');
        if (idx.status === 200 || idx.status === 503) {
          const icon = parseIcon(idx.body || '');
          if (icon) {
            A.debug(1, `Got icon URL ${icon}.`);
            const u = iconRel(icon, hostnameOf(H), root);
            if (u && (u.host === H.ip || u.host === H.targetname || u.host === (H.name !== '' && H.name)) && u.port === P.number) ans = yield* A.http.get(u.path, {}, u.host);
          }
        }
        if (!ans || ans.status !== 200) { ans = yield* A.http.get(root + '/favicon.ico'); A.debug(4, 'Using default URI.'); }
      }
      if (!ans || ans.status !== 200) { A.debug(1, 'No favicon found.'); return undefined; }
      const sum = md5Of(ans.body).toUpperCase();
      if (FAVICON_DB[sum]) return { str: FAVICON_DB[sum] };
      return A.verbose > 0 ? { str: `Unknown favicon MD5: ${sum}` } : undefined;
    },
  },
  'http-auth': {
    rule: (H, P) => shortHttp(P),
    *action(A) {
      const r = yield* A.http.get(A.arg('path') ?? '/', { bypass_cache: true });
      if (r.status !== 401) return undefined;
      // 狀態列用「^(.*)\r?\n$」取：.* 是貪婪的，\r 留在標題裡（螢幕上印成 \x0D）
      const res = [];
      res.name = (/^([\s\S]*)\r?\n$/.exec(r.statusLine) || [])[1];
      const wa = r.header['www-authenticate'];
      if (wa == null) { res.push(`Server returned status ${r.status} but no WWW-Authenticate header.`); return { str: formatOutput(A.debugging, true, res) }; }
      const ch = authChallenges(wa);
      if (!ch) { res.push(`Server returned status ${r.status} but the WWW-Authenticate header could not be parsed.`, `WWW-Authenticate: ${wa}`); return { str: formatOutput(A.debugging, true, res) }; }
      const tab = [];
      for (const c of ch) {
        let line = c.scheme;
        const keys = c.params ? A.pairs(Object.keys(c.params)) : [];
        for (const k of keys) line += ` ${k}=${c.params[k]}`;
        res.push(line);
        tab.push(new Map(A.pairs(['scheme', ...(c.params ? ['params'] : [])]).map((k) => [k, k === 'scheme' ? c.scheme : new Map(keys.map((x) => [x, c.params[x]]))])));
      }
      return { tab, str: formatOutput(A.debugging, true, res) };
    },
  },
  'http-generator': {
    rule: (H, P) => shortHttp(P),
    *action(A) {
      const path = A.arg('http-generator.path') ?? '/', red = tonum(A.arg('http-generator.redirects')) ?? 3;
      const r = yield* A.http.get(path, { redirect_ok: red });
      const m = r && r.body != null ? /<meta name=["']?generator["']? content=["']([^"']*)["'] ?\/?>/i.exec(r.body) : null;
      return m ? { str: m[1] } : undefined;
    },
  },
  'http-git': {
    rule: (H, P) => shortHttp(P),
    *action(A, H, P) {
      const ra = A.arg('http-git.root');
      const roots = Array.isArray(ra) ? ra : ra == null ? ['/'] : typeof ra === 'object' ? [] : [String(ra)];
      let out = null;
      const FP = [[/\.scala_dependencies/, 'Scala application'], [/npm-debug\.log/, 'node.js application'], [/joomla\.xml/, 'Joomla! site'], [/jboss\/server/, 'JBoss Java web application'],
        [/wp-\*\.php/, 'WordPress site'], [/app\/config\/database\.php/, 'CakePHP web application'], [/sites\/default\/settings\.php/, 'Drupal site'], [/local_settings\.py/, 'Django web application'],
        [/\/\.bundle/, 'Ruby on Rails web application'], [/\.py[dco]/, 'Python application'], [/\.jsp/, 'JSP web application'], [/\.bundle/, 'Ruby application'], [/\.class/, 'Java application'], [/\.php/, 'PHP application']];
      for (let root of roots) {
        root = String(root);
        if (!root.endsWith('/')) root += '/';
        if (!root.startsWith('/')) root = '/' + root;
        const head = yield* A.http.get(root + '.git/HEAD');
        if (!(head.status === 200 && (/^ref: /.test(head.body) || /^[0-9A-Fa-f]{40}/.test(head.body)))) continue;
        out ||= new Map();
        const repo = ['.gitignore', '.git/COMMIT_EDITMSG', '.git/config', '.git/description', '.git/info/exclude'];
        const got = yield* A.http.pipeline(repo.map((n) => ({ path: root + n })));
        const rep = {};
        repo.forEach((n, i) => { rep[n] = got[i]; });
        const ok = (n) => rep[n].status === 200;
        const loc = new Map(), names = A.pairs(repo);
        out.set(`${H.ip}:${P.number}${root}.git/`, loc);
        loc.set('files-found', new Map(names.map((n) => [n, ok(n)])));
        for (const n of names) if (ok(n)) for (const pat of ['bug', 'key', 'passw', 'pw', 'user', 'secret', 'uid']) if (String(rep[n].body).includes(pat)) {
          if (!loc.has('interesting-matches')) loc.set('interesting-matches', new Map());
          const im = loc.get('interesting-matches');
          if (!im.has(n)) im.set(n, []);
          im.get(n).push(pat);
        }
        if (ok('.git/COMMIT_EDITMSG')) loc.set('last-commit-message', rep['.git/COMMIT_EDITMSG'].body);
        if (ok('.git/description')) loc.set('repository-description', rep['.git/description'].body);
        if (ok('.git/config')) { const rm = [...String(rep['.git/config'].body).matchAll(/\n\s*url\s*=\s*(\S*\/\S*)/g)].map((m) => m[1]); if (rm.length) loc.set('remotes', rm); }
        for (const f of ['.gitignore', '.git/info/exclude']) if (ok(f)) for (const [re, name] of FP) if (re.test(rep[f].body)) {
          if (!loc.has('project-type')) loc.set('project-type', new Map());
          const pt = loc.get('project-type');
          if (!pt.has(f)) pt.set(f, []);
          pt.get(f).push(name);
        }
      }
      if (!out) return undefined;
      // eslint-disable-next-line no-control-regex
      const summarize = (s) => { s = s == null || s === '' ? '<unknown>' : String(s); const n = s.length; s = s.slice(0, 60).replace(/[\x00-\x1f\x7f]/g, ' '); return n > 60 ? s + '...' : s; };
      const normal = [];
      for (const [location, info] of out) {
        const nw = [];
        nw.name = location;
        let tried = 0, okc = 0;
        for (const v of info.get('files-found').values()) { tried++; if (v) okc++; }
        nw.push(tried - okc <= 2 ? 'Git repository found!' : `Potential Git repository found (found ${okc + 1}/${tried + 1} expected files)`);
        for (const [n, ms] of info.get('interesting-matches') || []) nw.push(`${n} matched patterns '${ms.join("' '")}'`);
        if (info.has('repository-description')) nw.push('Repository description: ' + summarize(info.get('repository-description')));
        if (info.has('last-commit-message')) nw.push('Last commit message: ' + summarize(info.get('last-commit-message')));
        if (info.has('remotes')) { const rm = [...info.get('remotes')]; rm.name = 'Remotes:'; nw.push(formatOutput(A.debugging, true, rm).replace(/^\n/, '')); }
        for (const [n, types] of info.get('project-type') || []) nw.push(`Project type: ${types[0]} (guessed from ${n})`);
        normal.push(nw);
      }
      return { tab: out, str: formatOutput(A.debugging, true, normal) };
    },
  },
  'http-cookie-flags': {
    rule: (H, P) => shortHttp(P),
    *action(A, H, P) {
      const SESS = [/^PHPSESSID$/, /^CFID$/, /^CFTOKEN$/, /^VOXSQSESS$/, /^CAKEPHP$/, /^FedAuth$/, /^ASPXAUTH$/, /^session$/, /[Ss][Ee][Ss][Ss][Ii][Oo][Nn][^A-Za-z]*[Ii][Dd]/];
      const spPath = A.arg('path'), spCookie = A.arg('cookie');
      const isSess = spCookie == null ? (n) => SESS.some((re) => re.test(n)) : (n) => n === spCookie;
      const paths = [];
      if (spPath == null) {
        A.debug(2, 'path script-arg is nil; checking / and anything from http-enum');
        paths.push('/', ...((((A.registry[H.ip] || {}).www || {})[P.number] || {}).all_pages || []));
      } else { if (A.verbose >= 1) A.debug(0, `path script-arg is ${spPath}; checking only that path`); paths.push(spPath); }
      const all = new Map();
      for (const path of paths) {
        A.debug(1, `start check of ${path}`);
        const r = yield* A.http.get(path);
        if (r.status == null) { A.debug(1, `Error retrieving ${path}: ${r.statusLine}`); continue; }
        const pi = new Map();
        for (const c of r.cookies) {
          A.debug(2, `  cookie: ${c.name}`);
          const iss = [];
          if (isSess(c.name)) {
            A.debug(2, '    IS a session cookie');
            // port.service：-sV 認成 ssl/http 的服務名稱還是 http，只有沒做 -sV 的 443（https）才會檢查 secure
            if (P.ver.name === 'https' && !c.secure) { A.debug(2, '    * no secure flag and https'); iss.push('secure flag not set and HTTPS in use'); }
            if (!c.httponly) { A.debug(2, '    * no httponly'); iss.push('httponly flag not set'); }
          }
          if (iss.length) pi.set(c.name, iss);
        }
        A.debug(1, `end check of ${path} : ${pi.size} issues found`);
        if (pi.size) all.set(path, pi);
      }
      return all.size ? { tab: all } : undefined;
    },
  },
  'http-cors': {
    rule: (H, P) => shortHttp(P),
    *action(A) {
      const origin = A.rawArg('http-cors.origin') ?? 'example.com', allowed = [];
      for (const m of ['HEAD', 'GET', 'POST', 'PUT', 'DELETE', 'TRACE', 'OPTIONS', 'CONNECT', 'PATCH']) {
        const r = yield* A.http.generic('OPTIONS', '/', { header: { Origin: origin, 'Access-Control-Request-Method': m } });
        const ao = r.header['access-control-allow-origin'], am = r.header['access-control-allow-methods'];
        // origin_ok(aorigins, response)：拿去比的是整個回應（不是 Origin），所以只有「*」算數
        if (ao === '*' && am != null && am.split(' ').join('').split(',').includes(m)) allowed.push(m);
      }
      return allowed.length ? { str: allowed.join(' ') } : undefined;
    },
  },
  'http-webdav-scan': {
    rule: (H, P) => shortHttp(P),
    *action(A) {
      const path = A.arg('path') ?? '/', out = new Map(), put = (m, k, v) => { if (v != null) m.set(k, v); };
      let enabled = false;
      let r = yield* A.http.generic('OPTIONS', path);
      if (r.status === 200) {
        const info = new Map();
        put(info, 'Server Type', r.header.server); put(info, 'Allowed Methods', r.header.allow); put(info, 'Public Options', r.header.public);
        info.set('WebDAV', false); put(info, 'Server Date', r.header.date);
        // X-MSDAVEXT：腳本用大寫去查（標頭名稱都轉成小寫了），永遠查不到
        if (r.header.dav && r.header.dav.includes('1')) { info.set('WebDAV', true); info.set('WebDAV type', /apache/.test(r.header.dav) ? 'Apache DAV' : 'Unknown'); }
        if (info.get('WebDAV')) { enabled = true; A.debug(1, 'Target has WebDAV enabled.'); for (const k of A.pairs([...info.keys()])) if (k !== 'WebDAV') out.set(k, info.get(k)); }
        else A.debug(1, "Target isn't reporting WebDAV");
      }
      r = yield* A.http.generic('PROPFIND', path, { header: { Depth: 1, 'Content-Length': 0 } });
      if (r.status === 207) {
        const dav = new Map(), body = String(r.body);
        dav.set('WebDAV', body.includes('<D:status>HTTP/1.1 200 OK</D:status>'));
        put(dav, 'Server Type', r.header.server); put(dav, 'Server Date', r.header.date);
        const ips = new Set();
        for (const re of [/(?<![0-9])192\.168\.\d+\.\d+/g, /(?<![0-9])10\.\d+\.\d+\.\d+/g, /(?<![0-9])172\.1[6-9]\.\d+\.\d+/g, /(?<![0-9])172\.2\d\.\d+\.\d+/g, /(?<![0-9])172\.3[01]\.\d+\.\d+/g]) {
          for (const m of body.matchAll(re)) if (m[0].split('.').every((o) => Number(o) <= 255)) ips.add(m[0]);
        }
        if (ips.size) dav.set('Exposed Internal IPs', A.pairs([...ips]));
        dav.set('Directory Listing', [...body.matchAll(/<.*?[hH][rR][eE][fF][^>]*?>(.*?)<\/.*?[hH][rR][eE][fF]>/gs)].map((m) => m[1]));
        if (dav.get('WebDAV')) {
          for (const k of A.pairs([...dav.keys()])) if (!out.has(k) && k !== 'WebDAV') out.set(k, dav.get(k));
          if (!enabled) A.debug(1, 'Target has WebDAV enabled.');
        }
      }
      return out.size ? { tab: out } : undefined;
    },
  },
  'xmlrpc-methods': {
    rule: (H, P) => shortHttp(P),
    *action(A) {
      const url = A.arg('url') ?? '/', o = { header: { 'Content-Type': 'application/x-www-form-urlencoded' } };
      const r = yield* A.http.post(url, o, '<methodCall> <methodName>system.listMethods</methodName> <params></params> </methodCall>');
      if (!(r && r.status != null && r.body != null)) { A.debug(1, 'HTTP POST failed'); return undefined; }
      if (r.status === 200 && r.body.includes('<value><string>system.listMethods</string></value>')) {
        const list = [];
        saxTexts(r.body, (name, t) => { if (name === 'string') list.push(t); });
        const out = new Map([['Supported Methods', list]]);
        if (A.verbose > 1 && list.includes('system.methodHelp')) {
          const help = new Map();
          for (const m of list) {
            const x = yield* A.http.post(url, o, `<methodCall> <methodName>system.methodHelp</methodName> <params> <param><value> <string>${m}</string> </value></param> </params> </methodCall>`);
            let d = null;
            if (x && x.status === 200) saxTexts(x.body, (name, t) => { if (name === 'string') d = t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'); });
            help.set(m, d ?? 'Empty system.methodHelp output.');
          }
          // set_80_columns：每個方法一段，說明的字湊到 78 個字以內換行
          let s = '';
          for (const m of A.pairs([...help.keys()])) {
            s += `    ${m}:\n\n`;
            let line = [], ll = 0;
            for (const w of help.get(m).split(/\s+/).filter(Boolean)) { if (w.length + ll + 1 < 78) { line.push(w); ll += w.length + 1; } else { s += line.join(' ') + '\n'; ll = w.length + 1; line = [w]; } }
            s += line.join(' ') + '\n\n';
          }
          out.set('Supported Methods', new Tostr(help, '\n' + s));
        }
        return { tab: out };
      }
      if (r.body.includes('<name>faultCode</name>')) return { tab: new Map([['error', "XMLRPC instance doesn't support introspection."]]), str: "XMLRPC instance doesn't support introspection." };
      return undefined;
    },
  },
  'http-ls': {
    rule: (H, P) => shortHttp(P),
    *action(A) {
      // ls.lua 的設定：http-ls.maxdepth（1）、maxfiles（10）、empty（false）
      const cfg = (n, def) => { const v = A.arg(n); if (v == null) return def; if (typeof def === 'number') return tonum(v) ?? def; return !/^(false|0|no)$/i.test(String(v)); };
      const url = A.arg('url') ?? '/', maxfiles = cfg('maxfiles', 10), rows = [['SIZE', 'TIME', 'FILENAME']], info = [];
      const PATS = [/<[Aa] [Hh][Rr][Ee][Ff]="([^"]+)">[^<]+<\/[Aa]> *<\/[Tt][Dd]><[Tt][Dd][^>]*> *([0-9]+-[A-Za-z0-9]+-[0-9]+ [0-9]+:[0-9]+) *<\/[Tt][Dd]><[Tt][Dd][^>]*> *([^<]*?) *<\/[Tt][Dd]>/g,
        /<[Aa] [Hh][Rr][Ee][Ff]="([^"]+)">[^<]+<\/[Aa]> *([0-9]+-[A-Za-z0-9]+-[0-9]+ [0-9]+:[0-9]+) *([^ \r\n]+)/g];
      const add = (f) => { rows.push(f); return maxfiles === 0 || maxfiles > rows.length - 1; };
      function* list(u, depth, base) {
        const r = yield* A.http.get(u);
        if (r.location || r.body == null) return true;
        if (!/<[Tt][Ii][Tt][Ll][Ee][^>]*> *[Ii][Nn][Dd][Ee][Xx] +[Oo][Ff]/.test(r.body)) return true;
        for (const re of PATS) for (const m of r.body.matchAll(re)) {
          let f = m[1];
          const size = m[3], dir = f.endsWith('/') || size === '' || size === '-';
          if (!add([size, m[2], base + f])) return false;
          if (dir) {
            if (!f.endsWith('/')) f += '/';
            const c = depth > 0 ? yield* list(u + f, depth - 1, base + f) : depth < 0 ? yield* list(u + f, -1, base + f) : true;
            if (!c) return false;
          }
        }
        return true;
      }
      if (!(yield* list(url, cfg('maxdepth', 1), ''))) { const t = `maxfiles limit reached (${maxfiles})`; A.debug(1, `info [${url}]: ${t}`); info.push(t); }
      if (rows.length === 1 && !info.length && !cfg('empty', false)) return undefined;
      const text = [`Volume ${url}`, ...info.map((l) => `  ${l}`), ...(rows.length > 1 ? [tabDump(rows)] : []), ''].join('\n');
      const vol = new Map([['volume', url]]);
      if (info.length) vol.set('info', info);
      if (rows.length > 1) vol.set('files', rows.slice(1).map((r) => new Map([['size', r[0]], ['time', r[1]], ['filename', r[2]]])));
      return { tab: new Map([['volumes', [vol]], ['total', new Map([['files', String(rows.length - 1)], ['bytes', '0']])]]), str: text };
    },
  },
  'http-ntlm-info': {
    rule: (H, P) => shortHttp(P),
    *action(A, H) {
      // http.get 有快取：同一個路徑別的腳本問過了，就拿快取的回應（帶 NTLM 的這個要求根本沒送出去）
      const r = yield* A.http.get(A.arg('root') ?? '/', { header: { Authorization: 'NTLM ' + NTLM_NEGOTIATE } });
      const m = /NTLM ([a-zA-Z0-9/+=]*)/.exec(r.header['www-authenticate'] || '');
      if (!m) return undefined;
      let blob = '';
      try { blob = atob(m[1]); } catch { blob = ''; }
      const d = ntlmInfo(blob), out = new Map();
      // datetime.record_skew（遊戲裡沒有用 NTLM 的網站伺服器，時間差沒有記）
      out.set('Target_Name', d.target_realm);
      if (d.netbios_domain_name) out.set('NetBIOS_Domain_Name', d.netbios_domain_name);
      if (d.netbios_computer_name) out.set('NetBIOS_Computer_Name', d.netbios_computer_name);
      if (d.dns_domain_name) out.set('DNS_Domain_Name', d.dns_domain_name);
      if (d.fqdn) out.set('DNS_Computer_Name', d.fqdn);
      if (d.dns_forest_name) out.set('DNS_Tree_Name', d.dns_forest_name);
      if (d.os_major_version != null) out.set('Product_Version', `${d.os_major_version}.${d.os_minor_version}.${d.os_build}`);
      return { tab: out };
    },
  },
  'http-svn-info': {
    rule: (H, P) => shortHttp(P),
    *action(A, H, P) {
      const EL = { 'repository-uuid': 'Repository UUID', 'version-name': 'Last Changed Rev', 'creator-displayname': 'Last Changed Author', getlastmodified: 'Last Changed Date',
        'baseline-relative-path': 'Relative URL', href: 'Repository Root', getcontentlength: 'file' };
      const url = A.arg('url') ?? '/', o = { header: { Depth: 0 } };
      let r = yield* A.http.generic('PROPFIND', url, o);
      if (r.status !== 207) return undefined;
      const got = {};
      saxTexts(r.body, (name, t) => { if (EL[name]) got[EL[name]] = t; });
      if (!Object.keys(got).length) return undefined;
      const out = new Map(), svc = P.ver.name;
      const tail = (/\/([^/]*)$/.exec(url) || [])[1];
      out.set('Path', tail != null && tail.length > 0 ? tail : (/\/([^/]*)\/$/.exec(url) || [])[1] ?? '.');
      if (got.file != null && tail != null) out.set('Name', tail);
      if (H.targetname) out.set('URL', svc + '://' + H.targetname + url);
      out.set('Relative URL', got['Relative URL'] != null ? '^/' + got['Relative URL'] : '^/');
      const rr = String(got['Repository Root'] ?? '').replace(/\/!svn[\s\S]*/, '');
      got['Repository Root'] = rr.length > 0 ? rr : '/';
      if (H.targetname == null) throw new Error("attempt to concatenate a nil value (field 'targetname')");
      out.set('Repository Root', svc + '://' + H.targetname + got['Repository Root']);
      if (got['Repository UUID'] != null) out.set('Repository UUID', got['Repository UUID']);
      if (url !== got['Repository Root']) {
        const tmp = {};
        r = yield* A.http.generic('PROPFIND', got['Repository Root'], o);
        if (r.status === 207) { saxTexts(r.body, (name, t) => { if (EL[name]) tmp[EL[name]] = t; }); if (tmp['Last Changed Rev'] != null) out.set('Revision', tmp['Last Changed Rev']); }
      } else if (got['Last Changed Rev'] != null) out.set('Revision', got['Last Changed Rev']);
      out.set('Node Kind', got.file == null ? 'directory' : 'file');
      for (const k of ['Last Changed Author', 'Last Changed Rev', 'Last Changed Date']) if (got[k] != null) out.set(k, got[k]);
      return { tab: out };
    },
  },
  'http-svn-enum': {
    rule: (H, P) => shortHttp(P),
    *action(A) {
      const count = tonum(A.arg('count')) ?? 1000, url = A.arg('url') ?? '/';
      let r = yield* A.http.generic('PROPFIND', url, { header: { Depth: 0 } });
      if (r.status !== 207) return undefined;
      let rev = null;
      saxTexts(r.body, (name, t) => { if (name === 'version-name') rev = tonum(t); });
      if (rev == null) return undefined;
      const start = rev > count ? rev - count : 1;
      r = yield* A.http.generic('REPORT', url, { header: { Depth: 1 }, content: `<?xml version="1.0"?> <S:log-report xmlns:S="svn:"> <S:start-revision>${start}</S:start-revision> <S:discover-changed-paths/> </S:log-report>` });
      if (r.status !== 200) return undefined;
      const EL = { 'creator-displayname': 'author', 'version-name': 'version', date: 'date' }, users = new Map();
      let tmp = {};
      const cb = (name, t) => {
        if (!EL[name]) return;
        tmp[EL[name]] = name === 'date' ? t.slice(0, 10) : t;
        if (tmp.date && tmp.version && tmp.author) { const u = users.get(tmp.author); users.set(tmp.author, [u ? u[0] + 1 : 1, tmp.version, tmp.date]); }
      };
      cb.close = (name) => { if (name === 'log-item') tmp = {}; };
      saxTexts(r.body, cb);
      if (!users.size) return undefined;
      const rows = [[], ['Author', 'Count', 'Revision', 'Date'], ...A.pairs([...users.keys()]).map((a) => [a, ...users.get(a).map(String)])];
      return { str: tabDump(rows) };
    },
  },
  'http-open-proxy': {
    rule: (H, P) => pos([8123, 3128, 8000, 8080], ['polipo', 'squid-http', 'http-proxy'])(H, P),
    *action(A) {
      // proxy.lua：自己開 socket（逾時 10 秒），送一個要求、收一次就關
      function* test(req, pattern) {
        const k = yield* A.sock(10000);
        if (!k) return [false, null, null];
        A.send(k, req);
        const x = yield { op: 'recv', sock: k };
        A.close(k);
        if (!x.ok) return [false, null, null];
        const res = x.data, headPart = /\r?\n\r?\n/.test(res) ? /^([\s\S]*?)\r?\n\r?\n/.exec(res)[1] : res;
        const code = /^http\/\d\.\d\s*200/.test(headPart.toLowerCase()) || /^http\/\d\.\d\s*30[12]/.test(headPart.toLowerCase());
        if (pattern) return [code && res.split('\n').some((l) => luaRe(pattern.toLowerCase()).test(l.toLowerCase())), res, code];
        return [code, res, null];
      }
      function* get(url, host, pat) { A.debug(1, `GET Request: GET ${url} HTTP/1.0\r\nHost: ${host}\r\n\r\n`); return yield* test(`GET ${url} HTTP/1.0\r\nHost: ${host}\r\n\r\n`, pat); }
      function* head(url, host, pat) { A.debug(1, `HEAD Request: HEAD ${url} HTTP/1.0\r\nHost: ${host}\r\n\r\n`); return yield* test(`HEAD ${url} HTTP/1.0\r\nHost: ${host}\r\n\r\n`, pat); }
      function* conn(host) { A.debug(1, `CONNECT Request: CONNECT ${host}:80 HTTP/1.0\r\n\r\n`); return (yield* test(`CONNECT ${host}:80 HTTP/1.0\r\n\r\n`, false))[0]; }
      const testUrl = A.rawArg('proxy.url') ?? false;
      let pattern = A.rawArg('proxy.pattern') ?? false;
      if (pattern) pattern = '.*' + pattern + '.*';
      if (testUrl) {
        const u = /^http:\/\/.*/.test(testUrl) ? testUrl : 'http://' + testUrl;
        if (u !== testUrl) A.debug(1, 'URL missing scheme. URL concatenated to http://');
        const hn = urlParse(u).host, res = [];
        if ((yield* get(u, hn, pattern))[0]) res.push('GET');
        if ((yield* head(u, hn, pattern))[0]) res.push('HEAD');
        if (yield* conn(hn)) res.push('CONNECTION');
        return res.length ? { str: 'Potentially OPEN proxy.\nMethods supported: ' + res.join(' ') } : undefined;
      }
      // default_test：先試 Google（Server: gws），狀態碼對但內容不對再試 Wikipedia、Computer History Museum
      const res = [];
      let ok = false, cok = false;
      const g1 = yield* get('http://www.google.com', 'www.google.com', '^server: gws'), h1 = yield* head('http://www.google.com', 'www.google.com', '^server: gws'), c1 = yield* conn('www.google.com');
      if (g1[0]) { ok = true; res.push('GET'); }
      if (h1[0]) { ok = true; res.push('HEAD'); }
      if (c1) { cok = true; res.push('CONNECTION'); }
      if (ok) return { str: 'Potentially OPEN proxy.\nMethods supported: ' + res.join(' ') };
      if (!(g1[2] || h1[2] || c1)) return undefined;
      A.debug(1, 'Test 1 - Google Web Server\nReceived valid status codes, but pattern does not match');
      const g2 = yield* get('http://www.wikipedia.org', 'www.wikipedia.org', 'wikimedia'), h2 = yield* head('http://www.wikipedia.org', 'www.wikipedia.org', 'wikimedia'), c2 = yield* conn('www.wikipedia.org');
      if (g2[0]) { ok = true; res.push('GET'); }
      if (h2[0]) { ok = true; res.push('HEAD'); }
      if (c2) { if (!cok) res.push('CONNECTION'); cok = true; }
      if (ok) return { str: 'Potentially OPEN proxy.\nMethods supported: ' + res.join(' ') };
      if (!(g2[2] || h2[2] || c2)) return undefined;
      A.debug(1, 'Test 2 - Wikipedia.org\nReceived valid status codes, but pattern does not match');
      const g3 = yield* get('http://www.computerhistory.org', 'www.computerhistory.org', 'museum'), c3 = yield* conn('www.computerhistory.org');
      if (g3[0]) { ok = true; res.push('GET'); }
      if (c3) { if (!cok) res.push('CONNECTION'); cok = true; }
      if (ok) return { str: 'Potentially OPEN proxy.\nMethods supported:' + res.join(' ') };
      if (!g3[2]) A.debug(1, 'Test 3 - Computer History\nReceived valid status codes, but pattern does not match');
      const body = (s) => (s && /\r?\n\r?\n/.test(s) ? /^[\s\S]*?\r?\n\r?\n([\s\S]*)$/.exec(s)[1] : null);
      const same = (a, b) => body(a) != null && body(b) != null && body(a) === body(b);
      if (same(g1[1], g2[1]) && same(g2[1], g3[1])) return { str: 'Proxy might be redirecting requests' };
      if (cok) return { str: 'Potentially OPEN proxy.\nMethods supported:' + res.join(' ') };
      return undefined;
    },
  },
  'http-cisco-anyconnect': {
    // shortport.ssl（必要的話在規則裡真的去探）而且 shortport.http
    *rule(A, H, P, S) { return (yield* sslRule(A, H, P, S)) && shortHttp(P); },
    *action(A, H, P) {
      const ver = A.arg('anyconnect.version') ?? '3.1.05160', grp = A.arg('anyconnect.group') ?? 'VPN', ua = A.arg('anyconnect.ua') ?? `AnyConnect Darwin_i386 ${ver}`;
      // args_mac 是模組層級的：同一次執行只產生一次
      const mac = A.arg('anyconnect.mac') ?? (A.mod.anyconnectMac ||= A.rbytes(6).split('').map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join(':'));
      const data = `<?xml version="1.0" encoding="UTF-8"?>\n<config-auth client="vpn" type="init" aggregate-auth-version="2">\n<version who="vpn">${ver}</version>\n`
        + `<device-id device-type="MacBookAir4,1" platform-version="10.9.2" unique-id="${A.randomString(128, '0123456789ABCDEF')}">mac-intel</device-id>\n<mac-address-list>\n<mac-address>${mac}</mac-address></mac-address-list>\n`
        + `<group-select>${grp}</group-select>\n<group-access>https://${H.ip}:${P.number}</group-access>\n</config-auth>`;
      const o = { header: { 'User-Agent': ua, Accept: '*/*', 'Accept-Encoding': 'identity', 'X-Transcend-Version': 1, 'X-Aggregate-Auth': 1, 'X-AnyConnect-Platform': 'mac-intel' }, no_cache: true,
        redirect_ok: () => { let c = 5; return () => { if (c === 0) return false; c--; return true; }; } };
      let path = '/', hn = hostnameOf(H), err = null, attr = {};
      let r = yield* A.http.head(path, o);
      if (r.status !== 200) err = 'Failed to connect to SSL VPN server';
      else if (r.location) { const u = urlParse(r.location[r.location.length - 1]); if (u.host) hn = u.host; path = u.path; }
      if (!err) {
        r = yield* A.http.post(path, o, data, hn);
        if (r.status !== 200 || r.body == null) err = 'Not a Cisco ASA or unsupported version';
        else {
          const body = r.body.replace(/\r?\n/g, '');
          for (const tag of ['version', 'tunnel-group', 'group-alias', 'config-hash', 'host-scan-ticket', 'host-scan-token', 'host-scan-base-uri', 'host-scan-wait-uri', 'banner']) {
            const m = new RegExp(`<${tag}[\\s\\S]*?>([\\s\\S]*)</${tag}>`).exec(body);
            if (m) attr[tag] = m[1];
          }
          if (attr.version == null) err = 'Not a Cisco ASA or unsupported version'; else attr.host = hn;
        }
      }
      if (err) { const s = formatOutput(A.debugging, false, err); return s == null ? undefined : { str: s }; }
      const tags = ['version', 'tunnel-group', 'group-alias', 'config-hash', 'host-scan-ticket', 'host-scan-token', 'host-scan-base-uri', 'host-scan-wait-uri', 'host'];
      if (A.verbose > 2) tags[tags.length - 1] = 'banner';
      return { tab: new Map(tags.filter((t) => attr[t] != null).map((t) => [t, attr[t]])) };
    },
  },
  // ───── Hadoop、HBase、Flume 的網頁介面（自己的埠，或 HTTP 的服務開在不常見的埠上都會去問） ─────
  'hadoop-datanode-info': {
    rule: (H, P) => httpOdd(50075, 'hadoop-datanode')(H, P),
    *action(A, H, P) {
      const r = yield* hadoopGet(A, H, P, '/browseDirectory.jsp'), out = new Map();
      if (hadoopOk(r)) {
        const m = /([^\]["]+)">Log/.exec(pct(r.body));
        if (m) { P.ver.name = 'hadoop-datanode'; P.ver.product = 'Apache Hadoop'; A.setVersion('hardmatched'); A.debug(1, `Logs ${m[1]}`); out.set('Logs', m[1]); }
      }
      return out.size ? { tab: out } : undefined;
    },
  },
  'hadoop-tasktracker-info': {
    rule: (H, P) => httpOdd(50060, 'hadoop-tasktracker')(H, P),
    *action(A, H, P) {
      const r = yield* hadoopGet(A, H, P, '/tasktracker.jsp'), out = new Map();
      if (!hadoopOk(r)) return undefined;
      const body = pct(r.body);
      A.debug(2, `Body ${body}\n`);
      const v = /Version:<\/b>\s*([^\][<]+)/.exec(r.body);
      if (v) {
        const no = (/([^\][,]+)/.exec(v[1]) || [])[1], hash = (/[^\][,]+\s+([A-Za-z0-9]+)/.exec(v[1]) || [])[1];
        A.debug(1, `Version ${no} (${hash})`);
        out.set('Version', `${no} (${hash})`); P.ver.version = v[1];
      }
      const c = /Compiled:<\/b>\s*([^\][<]+)/.exec(r.body);
      if (c) { const s = c[1].replace(/\s+/g, ' '); A.debug(1, `Compiled ${s}`); out.set('Compiled', s); }
      const l = /([^\]["]+)">Log/.exec(body);
      if (l) { A.debug(1, `Logs ${l[1]}`); out.set('Logs', l[1]); }
      if (!out.size) return undefined;
      P.ver.name = 'hadoop-tasktracker'; P.ver.product = 'Apache Hadoop'; A.setVersion('hardmatched');
      return { tab: out };
    },
  },
  'hadoop-secondary-namenode-info': {
    rule: (H, P) => httpOdd(50090, 'hadoop-secondary-namenode')(H, P),
    *action(A, H, P) {
      // 這個腳本的「沒有回應」拼錯了（No Resposne）
      const r = yield* hadoopGet(A, H, P, '/status.jsp', 'No Resposne'), out = new Map();
      if (!hadoopOk(r)) return undefined;
      const body = pct(r.body), stats = [...body.matchAll(/\n[A-Za-z0-9\s]+:\s+[^\][\n]+/g)].map((m) => (/:\s+([^\][\n]+)/.exec(m[0]) || [])[1]);
      A.debug(2, `Body ${body}\n`);
      if (stats.length === 5) {
        A.debug(1, `namenode ${stats[0]}`); A.debug(1, `Start ${stats[1]}`); A.debug(1, `Last Checkpoint ${stats[2]}`); A.debug(1, `Checkpoint Period ${stats[3]}`); A.debug(1, `Checkpoint Size ${stats[4]}`);
        out.set('Start', stats[1]);
      }
      const v = /Version:\s*<\/td><td>([^\][\n]+)/.exec(body);
      if (v) { A.debug(1, `Version ${v[1]}`); out.set('Version', v[1]); P.ver.version = v[1]; }
      const c = /Compiled:\s*<\/td><td>([^\][\n]+)/.exec(body);
      if (c) { A.debug(1, `Compiled ${c[1]}`); out.set('Compiled', c[1]); }
      const l = /([^\]["]+)">Logs/.exec(body);
      if (l) { A.debug(1, `Logs ${l[1]}`); out.set('Logs', l[1]); }
      if (stats.length === 5) { out.set('Namenode', stats[0]); out.set('Last Checkpoint', stats[2]); out.set('Checkpoint Period', stats[3]); out.set('Checkpoint', stats[4]); }
      if (!out.size) return undefined;
      P.ver.name = 'hadoop-secondary-namenode'; P.ver.product = 'Apache Hadoop'; A.setVersion('hardmatched');
      return { tab: out };
    },
  },
  'hadoop-jobtracker-info': {
    rule: (H, P) => httpOdd(50030, 'hadoop-jobtracker')(H, P),
    *action(A, H, P) {
      const r = yield* hadoopGet(A, H, P, '/jobtracker.jsp'), out = new Map();
      if (!hadoopOk(r)) return undefined;
      A.debug(2, `Body ${r.body}\n`);
      const one = (re, name, f = (s) => s) => { const m = re.exec(r.body); if (m) { const v = f(m[1]); A.debug(1, `${name} ${v}`); out.set(name, v); } };
      one(/State:<\/b>\s*([^\][<]+)/, 'State');
      one(/Started:<\/b>\s*([^\][<]+)/, 'Started');
      const v = /Version:<\/b>\s*([^\][<]+)/.exec(r.body);
      if (v) {
        const no = (/([^\][,]+)/.exec(v[1]) || [])[1], hash = (/[^\][,]+\s+([A-Za-z0-9]+)/.exec(v[1]) || [])[1];
        A.debug(1, `Version ${no} (${hash})`); out.set('Version', `${no} (${hash})`); P.ver.version = no;
      }
      one(/Compiled:<\/b>\s*([^\][<]+)/, 'Compiled', (s) => s.replace(/\s+/g, ' '));
      one(/Identifier:<\/b>\s*([^\][<]+)/, 'Identifier');
      if (/([A-Za-z0-9/]+)">Log</.test(r.body)) {
        // 第二個樣式的 [%w/-_:%%]：「/-_」是一段範圍（/ 到 _）
        const lf = (/([A-Za-z0-9/-_:%]+)">Log</.exec(r.body) || [])[1];
        A.debug(1, `Log Files ${lf}`); out.set('Log Files', lf);
      }
      // get_tasktrackers：/jobtracker.jsp 是 200 就一定會問
      const t = yield* hadoopGet(A, H, P, '/machines.jsp?type=active'), trackers = [];
      if (hadoopOk(t)) {
        A.debug(2, `Body ${t.body}\n`);
        for (const line of t.body.split(/\n+/).filter(Boolean)) {
          A.debug(3, `Line ${line}\n`);
          if (/href="[A-Za-z0-9]+:\/\/([A-Za-z0-9.:]+)\/">tracker/.test(line)) { const tt = (/href=".*\/\/([A-Za-z0-9.:]+)\/">tracker/.exec(line) || [])[1]; A.debug(1, `taskstracker ${tt}`); trackers.push(tt); }
        }
      }
      if (trackers.length) out.set('Tasktrackers', trackers);
      if (A.arg('hadoop-jobtracker-info.userinfo')) {
        const u = yield* hadoopGet(A, H, P, '/jobhistory.jsp?pageno=-1&search='), hist = [];
        if (hadoopOk(u)) {
          const body = pct(u.body);
          A.debug(2, `Body ${body}\n`);
          for (const line of body.split(/\n+/).filter(Boolean)) {
            A.debug(3, `Line ${line}\n`);
            if (/job_[\d_]+/.test(line)) { const user = (/<td>([^\][<>]+)<\/td><\/tr>/.exec(line) || [])[1], jt = (/<\/td><td>([^\][<]+)/.exec(line) || [])[1]; A.debug(1, `User: ${user} (${jt})`); hist.push(`User: ${user} (${jt})`); }
          }
        }
        if (hist.length) out.set('Userhistory', hist);
      }
      if (!out.size) return undefined;
      P.ver.name = 'hadoop-jobtracker'; P.ver.product = 'Apache Hadoop'; A.setVersion('hardmatched');
      return { tab: out };
    },
  },
  'hadoop-namenode-info': {
    rule: (H, P) => httpOdd(50070, 'hadoop-namenode')(H, P),
    *action(A, H, P) {
      const r = yield* hadoopGet(A, H, P, '/dfshealth.jsp'), out = new Map();
      if (!hadoopOk(r)) return undefined;
      const body = pct(r.body);
      A.debug(2, `Body ${body}\n`);
      const one = (re, name) => { const m = re.exec(body); if (m) { A.debug(1, `${name} ${m[1]}`); out.set(name, m[1]); } return m; };
      one(/Started:\s*<td>([^\][<]+)/, 'Started');
      const v = one(/Version:\s*<td>([^\][<]+)/, 'Version');
      if (v) P.ver.version = v[1];
      one(/Compiled:\s*<td>([^\][<]+)/, 'Compiled');
      one(/Upgrades:\s*<td>([^\][<]+)/, 'Upgrades');
      const fs = /([^\]["]+)">Browse/.exec(body);
      if (fs) { A.debug(1, `Filesystem ${fs[1]}`); out.set('Filesystem', fs[1]); }
      const lg = /([^\]["]+)">Namenode/.exec(body);
      if (lg) { A.debug(1, `Logs ${lg[1]}`); out.set('Logs', lg[1]); }
      const cap = [...body.matchAll(/[\d.]+\s[KMGTP]B/g)].map((m) => m[0]);
      if (cap.length >= 6) {
        A.debug(1, `Total ${cap[2]}`); A.debug(1, `Used DFS (NonDFS) ${cap[3]} (${cap[4]})`); A.debug(1, `Remaining ${cap[5]}`);
        const st = tabDump([['', '', 'Total', 'Used (DFS)', 'Used (Non DFS)', 'Remaining'], ['', '', cap[2], cap[3], cap[4], cap[5]]]);
        out.set('Storage', new Tostr(new Map(A.pairs(['Total', 'Used (DFS)', 'Used (Non DFS)', 'Remaining']).map((k) => [k, { Total: cap[2], 'Used (DFS)': cap[3], 'Used (Non DFS)': cap[4], Remaining: cap[5] }[k]])), '\n' + st));
      }
      for (const [what, key] of [['LIVE', 'Datanodes (Live)'], ['DEAD', 'Datanodes (Dead)']]) {
        const x = yield* hadoopGet(A, H, P, '/dfsnodelist.jsp?whatNodes=' + what), nodes = [];
        if (hadoopOk(x)) {
          const b = pct(x.body);
          A.debug(2, `Body ${b}\n`);
          // [%w%.:-_]：「:-_」是一段範圍
          for (const m of b.matchAll(/[A-Za-z0-9.:-_]+\/browseDirectory\.jsp/g)) { const dn = m[0].split('/browseDirectory.jsp').join(''); A.debug(1, `Datanode ${dn}`); nodes.push(dn); }
        }
        if (nodes.length) out.set(key, nodes);
      }
      if (!out.size) return undefined;
      P.ver.name = 'hadoop-namenode'; P.ver.product = 'Apache Hadoop'; A.setVersion('hardmatched');
      return { tab: out };
    },
  },
  'hbase-master-info': {
    rule: (H, P) => httpOdd(60010, 'hbase-master')(H, P),
    *action(A, H, P) {
      const r = yield* hadoopGet(A, H, P, '/master.jsp'), out = new Map(), rs = [];
      if (!hadoopOk(r)) return undefined;
      const body = pct(r.body);
      A.debug(2, `Body ${body}\n`);
      const one = (re, dbg, name) => { const m = re.exec(body); if (m) { const v = m[1].replace(/\s+/g, ' '); A.debug(1, `${dbg} ${v}`); out.set(name, v); return v; } return null; };
      const v = one(/HBase\s+Version<\/td><td>([^\][<]+)/, 'Hbase  Version', 'Hbase Version');
      if (v != null) P.ver.version = v;
      one(/HBase\s+Compiled<\/td><td>([^\][<]+)/, 'Hbase Compiled', 'Hbase Compiled');
      one(/Directory<\/td><td>([^\][<]+)/, 'HBase RootDirectory', 'HBase Root Directory');
      one(/Hadoop\s+Version<\/td><td>([^\][<]+)/, 'Hadoop Version', 'Hadoop Version');
      one(/Hadoop\s+Compiled<\/td><td>([^\][<]+)/, 'Hadoop Compiled', 'Hadoop Compiled');
      one(/average<\/td><td>([^\][<]+)/, 'Average Load', 'Average Load');
      one(/Quorum<\/td><td>([^\][<]+)/, 'Zookeeper Quorum', 'Zookeeper Quorum');
      for (const line of body.split(/\n+/).filter(Boolean)) {
        A.debug(3, `Line ${line}\n`);
        if (line.includes('maxHeap')) { const s = (/">([^\][<]+)<\/a>/.exec(line) || [])[1]; A.debug(1, `Region Server ${s}`); rs.push(s); }
      }
      if (rs.length) out.set('Region Servers', rs);
      if (!out.size) return undefined;
      P.ver.name = 'hbase-master'; P.ver.product = 'Apache Hadoop Hbase'; A.setVersion('hardmatched');
      return { tab: out };
    },
  },
  'hbase-region-info': {
    rule: (H, P) => httpOdd(60030, 'hbase-region')(H, P),
    *action(A, H, P) {
      const r = yield* hadoopGet(A, H, P, '/rs-status'), out = new Map();
      if (!hadoopOk(r)) return undefined;
      const body = pct(r.body);
      A.debug(2, `Body ${body}\n`);
      const one = (re, dbg, name) => { const m = re.exec(body); if (m) { const v = m[1].replace(/\s+/g, ' '); A.debug(1, `${dbg} ${v}`); out.set(name, v); return v; } return null; };
      const v = one(/HBase\s+Version<\/td><td>([^\][<]+)/, 'Hbase  Version', 'Hbase Version');
      if (v != null) P.ver.version = v;
      one(/HBase\s+Compiled<\/td><td>([^\][<]+)/, 'Hbase Compiled', 'Hbase Compiled');
      one(/Metrics<\/td><td>([^\][<]+)/, 'Metrics', 'Metrics');
      one(/Quorum<\/td><td>([^\][<]+)/, 'Zookeeper Quorum', 'Zookeeper Quorum');
      if (!out.size) return undefined;
      P.ver.name = 'hbase-region'; P.ver.product = 'Apache Hadoop Hbase'; A.setVersion('hardmatched');
      return { tab: out };
    },
  },
  'flume-master-info': {
    rule: (H, P) => httpOdd(35871, 'flume-master')(H, P),
    *action(A, H, P) {
      const ENV = ['java.runtime', 'java.version', 'java.vm.name', 'java.vm.vendor', 'java.vm.version', 'os', 'user.name', 'user.country', 'user.language,user.timezone'];
      const CONF = ['dfs.datanode.address', 'dfs.datanode.http.address', 'dfs.datanode.https.address', 'dfs.datanode.ipc.address', 'dfs.http.address', 'dfs.https.address', 'dfs.secondary.http.address',
        'flume.collector.dfs.dir', 'flume.collector.event.host', 'flume.master.servers', 'fs.default.name', 'mapred.job.tracker', 'mapred.job.tracker.http.address', 'mapred.task.tracker.http.address', 'mapred.task.tracker.report.address'];
      const r = yield* hadoopGet(A, H, P, '/flumemaster.jsp'), out = new Map();
      if (!hadoopOk(r)) return undefined;
      const body = pct(r.body);
      A.debug(2, `Body ${body}\n`);
      const v = /Version:\s*<\/b>([^\][,]+)/.exec(body);
      if (v) { A.debug(1, `Version ${v[1]}`); out.set('Version', v[1]); P.ver.version = v[1]; }
      const c = /Compiled:\s*<\/b>([^\][<]+)/.exec(body);
      if (c) { A.debug(1, `Compiled ${c[1]}`); out.set('Compiled', c[1]); }
      const id = /ServerID:\s*([^\][<]+)/.exec(body);
      if (id) { A.debug(1, `ServerID ${id[1]}`); out.set('ServerID', id[1]); }
      const nodes = [], zks = [], hms = [];
      // [%w%.-_:]：「.-_」是一段範圍
      for (const m of body.matchAll(/<tr><td>([A-Za-z0-9.-_:]+)<\/td><td>([A-Za-z0-9.]+)<\/td><td>([A-Za-z0-9.]+)<\/td>/g)) { A.debug(2, `${m[2]} (${m[1]}) ${m[3]}`); if (!nodes.includes(m[3])) nodes.push(m[3]); }
      if (nodes.length) out.set('Flume nodes', nodes);
      for (const m of body.matchAll(/Dhbase\.zookeeper\.quorum=([^\]["]+)/g)) if (!zks.includes(m[1])) zks.push(m[1]);
      if (zks.length) out.set('Zookeeper Master', zks);
      for (const m of body.matchAll(/Dhbase\.rootdir=([^\]["]+)/g)) if (!hms.includes(m[1])) hms.push(m[1]);
      if (hms.length) out.set('Hbase Masters', hms);
      // parse_page：-vv 以上全部列，不然只列有興趣的
      function* page(uri, keys) {
        const x = yield* A.http.get(uri), res = new Map();
        A.debug(1, `Status ${x.statusLine ?? 'No Response'}`);
        if (hadoopOk(x)) for (const m of pct(x.body).matchAll(/<tr><th>([^\][<]+)<\/th>\s*<td><div\sclass=[^\][>]+>([^\][<]+)/g)) {
          const val = m[2].replace(/^\s*([\s\S]*?)\s*$/, '$1');
          A.debug(1, `${m[1]}=${val} `);
          if (A.verbose > 1 || keys.some((k) => m[1].startsWith(k))) res.set(m[1], val);
        }
        return res;
      }
      const env = yield* page('/masterenv.jsp', ENV);
      if (env.size) out.set('Environment', env);
      const conf = yield* page('/masterstaticconfig.jsp', CONF);
      if (conf.size) out.set('Config', conf);
      if (!out.size) return undefined;
      P.ver.name = 'flume-master'; P.ver.product = 'Apache Flume'; A.setVersion('hardmatched');
      return { tab: out };
    },
  },
  'jdwp-info': {
    rule: (H, P, S) => P.ver.name === 'tcpwrapped' && P.protocol === 'tcp' && P.state === 'open' && !S.excluded(P.number, P.protocol),
    *action(A) {
      // stdnse.sleep(5)：等對方從 connect() 掃描恢復
      yield { op: 'sleep', sec: 5 };
      const { sock: k, err } = yield* A.connect(10000);
      if (!k) { A.debug(2, `JDWP could not connect: ${err}`); A.debug(1, `error, ${err}`); return undefined; }
      A.send(k, 'JDWP-Handshake');
      const x = yield { op: 'recv', sock: k };
      if (!x.ok) { A.debug(2, `JDWP could not receive handshake: ${x.err}`); A.debug(1, `error, ${x.err}`); A.keep(k); return undefined; }
      if (x.data !== 'JDWP-Handshake') { A.debug(1, 'error, JDWP handshake unsuccessful.'); A.keep(k); return undefined; }
      A.debug(1, 'JDWP handshake successful.');
      A.keep(k);
      // 之後要把 JDWPSystemInfo.class 注入到對方的 JVM 執行：遊戲裡沒有開著 JDWP 的 JVM
      A.hint('jdwp-info：JDWP 交握成功之後注入類別、執行 run() 這一段遊戲裡沒有做（遊戲裡沒有開著 JDWP 的 Java 程式）');
      return undefined;
    },
  },
  'http-server-header': {
    rule: (H, P, S) => shortHttp(P) && S.intensity >= 7,
    *action(A, H, P) {
      const responses = [];
      if (P.ver.fp) for (const p of ['GetRequest', 'GenericLines', 'HTTPOptions', 'FourOhFourRequest', 'NULL', 'RTSPRequest', 'Help', 'SIPOptions']) { const r = fpResponse(P.ver.fp, p); if (r != null) responses.push(r); }
      if (!responses.length) {
        const c = yield* A.tryssl('GET / HTTP/1.0\r\n\r\n');
        if (!c.sd) return undefined;
        A.close(c.sd);
        responses.push(c.response);
      }
      // IIS 有沒有 Host 標頭回的 Server 不一樣：再送一個有 Host 的
      const c2 = yield* A.tryssl(`GET / HTTP/1.1\r\nHost: ${hostnameOf(H)}\r\n\r\n`);
      if (c2.sd) { A.close(c2.sd); responses.push(c2.response); }
      const headers = new Set();
      for (const r of responses) {
        if (!/^HTTP\/1[\s\S][01] \d\d\d/.test(r)) continue;
        const m = /\n[Ss][Ee][Rr][Vv][Ee][Rr]:[ \t]*([\s\S]*?)\r?\n/.exec(r);
        let srv = m ? m[1] : null;
        if (P.ver.product == null && (P.ver.conf || 0) <= 3) { P.ver.product = srv; A.setVersion('softmatched'); } // port.version.service = "http" 改的不是 name
        else if (P.ver.product === srv) srv = null;
        if (srv != null) headers.add(srv);
      }
      const out = [...headers].sort();
      if (!out.length) return undefined;
      return { tab: out, str: (out.length > 1 ? '\n  ' : '') + out.map((s) => (s === '' ? '<empty>' : s)).sort().join('\n  ') };
    },
  },
  'http-trane-info': {
    rule: (H, P, S) => shortHttp(P) && S.intensity >= 7,
    *action(A) {
      const r = yield* A.httpGet('/evox/about');
      if (!(r.statusLine && /200/.test(r.statusLine))) return undefined;
      if (!/serverName" val=([^<]*)\/>/.test(r.body || '')) { A.debug(1, 'Problem with XML parsing of /evox/about'); return { str: 'Problem with XML parsing of /evox/about' }; }
      return undefined; // 真的 Trane Tracer SC 才有：遊戲裡沒有
    },
  },
  'https-redirect': {
    rule: (H, P, S) => P.ver.tunnel !== 'ssl' && shortHttp(P) && S.intensity >= 7,
    *action(A, H, P) {
      const responses = [];
      if (P.ver.fp) for (const p of ['GetRequest', 'HTTPOptions', 'FourOhFourRequest', 'NULL']) { const r = fpResponse(P.ver.fp, p); if (r != null) responses.push(r); }
      if (!responses.length) {
        const c = yield* A.tryssl('GET / HTTP/1.0\r\n\r\n');
        if (!c.sd) return undefined;
        A.close(c.sd);
        if (c.best === 'ssl') { P.ver.tunnel = 'ssl'; A.setVersion('softmatched'); return undefined; }
        responses.push(c.response);
      }
      for (const r of responses) {
        if (!/^HTTP\/1[\s\S][01] 3\d\d/.test(r)) continue;
        const m = /\n[Ll][Oo][Cc][Aa][Tt][Ii][Oo][Nn]:[ \t]*([\s\S]*?)\r?\n/.exec(r);
        if (!m) continue;
        const u = parseUrl(m[1]);
        const same = !u.host || [H.ip, H.targetname, H.name].some((x) => x && x.toLowerCase() === u.host);
        if (u.scheme === 'https' && (u.port || 443) === P.number && same) { P.ver.tunnel = 'ssl'; A.setVersion('softmatched'); return undefined; }
      }
      return undefined;
    },
  },
  'jdwp-version': {
    rule: (H, P, S) => P.ver.name === 'tcpwrapped' && P.protocol === 'tcp' && P.state === 'open' && !S.excluded(P.number, P.protocol) && S.intensity >= 7,
    *action(A, H, P) {
      const x = yield* A.exchange('JDWP-Handshake\0\0\0\x0b\0\0\0\x01\0\x01\x01', 18);
      if (!x.ok) return undefined;
      // eslint-disable-next-line no-control-regex
      const m = /^JDWP-Handshake\0\0[\s\S]{2}\0\0\0\x01\x80\0\0\0\0[\s\S]{2}([^\0\n]*)\n([^\0]*)\0\0[\s\S]{2}\0\0[\s\S]{2}\0\0[\s\S]{2}([0-9._]+)\0\0[\s\S]{2}([^\0]*)/.exec(x.data);
      if (m) { P.ver.name = 'jdwp'; P.ver.product = m[1]; P.ver.version = m[3]; A.setVersion('hardmatched'); }
      else if (x.data.startsWith('JDWP-Handshake\0') && x.data.indexOf('\x80', 15) >= 0) { P.ver.name = 'jdwp'; P.ver.product = 'unknown'; A.setVersion('hardmatched'); }
      return undefined;
    },
  },
  'rpc-grind': {
    // 被排除的埠不做；已經認出是別的（不是 rpcbind、也不是查表猜的）也不做
    rule: (H, P, S) => !S.excluded(P.number, P.protocol) && !(P.ver.name != null && P.ver.dtype !== 'table' && P.ver.name !== 'rpcbind') && S.intensity >= 7,
    *action(A, H, P) {
      if (!(yield* A.isRpc())) { A.debug(1, `Target port ${P.number} is not a RPC port.`); return undefined; }
      // rpc-grind.threads 預設 4 個工作執行緒，共用一個 nmap-rpc 的 iterator；找到了其他的就不再送
      const result = { found: null };
      let line = 0;
      const next = () => (line < NMAP_RPC_HEAD.length ? NMAP_RPC_HEAD[line++] : null);
      for (let i = 0; i < 4; i++) A.newThread((W) => rpcGrinder(W, next, result));
      yield { op: 'join' };
      const f = result.found;
      if (!f) { A.debug(1, "Couldn't determine the target RPC service. Running a service not in nmap-rpc ?"); return undefined; }
      P.ver.name = NMAP_RPC_NAME[f.number] ?? null;
      P.ver.extrainfo = `RPC #${f.number}`;
      P.ver.version = f.high !== f.low ? `${f.low}-${f.high}` : String(f.high);
      A.setVersion('hardmatched');
      return undefined;
    },
  },
  rpcinfo: {
    // shortport.portnumber(111, {"tcp", "udp"})：open 或 open|filtered；版本偵測的強度至少 7
    rule: (H, P, S) => S.intensity >= 7 && P.number === 111 && (P.protocol === 'tcp' || P.protocol === 'udp') && okState(P),
    *action(A, H, P) {
      const r = yield* A.rpcInfo();
      if (!r.ok) return undefined; // stdnse.format_output(false, 字串)：沒有輸出
      const T = r.table, rows = [], xml = new Map();
      for (const prog of luaIntOrder([...T.keys()])) {
        const v = T.get(prog);
        xml.set(String(prog), v);
        for (const proto of A.pairs([...v.keys()])) {
          const e = v.get(proto);
          if ((proto === 'tcp' || proto === 'udp') && e.port != null) {
            // nmap.get_port_state：有掃到、open 或 open|filtered；還不知道是什麼、查表猜的、或 111 是 rpcbind（一定是）就改
            const np = A.portState(e.port, proto);
            if (np && okState(np) && (np.ver.name == null || np.ver.dtype === 'table' || P.ver.name === 'rpcbind')) {
              np.ver.name = NMAP_RPC_NAME[prog] ?? null;
              np.ver.extrainfo = `RPC #${prog}`;
              np.ver.version = e.version.length > 1 ? `${e.version[0]}-${e.version[e.version.length - 1]}` : String(e.version[0]);
              A.setPortVersion(np, 'softmatched');
            }
          }
          if (e.port != null) rows.push(rpcRow(prog, e.version, e.port, proto));
        }
      }
      rows.sort();
      if (rows.length) rows.unshift('program version    port/proto  service');
      return rows.length ? { tab: xml, str: fmtTable(rows) } : { tab: xml };
    },
  },
  'skypev2-version': {
    rule: (H, P, S) => (P.number === 80 || P.number === 443 || !P.ver.name || P.ver.name === 'unknown') && P.protocol === 'tcp' && P.state === 'open' && P.ver.conf < 10
      && !S.excluded(P.number, P.protocol) && S.intensity >= 7,
    *action(A, H, P) {
      let result = null, rand = null;
      if (P.ver.fp) {
        result = fpResponse(P.ver.fp, 'GetRequest');
        for (const p of ['HTTPOptions', 'RTSPRequest']) { rand = fpResponse(P.ver.fp, p); if (rand != null) break; }
      }
      if (result == null) { const x = yield* A.exchange('GET / HTTP/1.0\r\n\r\n', 26); if (!x.ok) return undefined; result = x.data; }
      if (result !== 'HTTP/1.0 404 Not Found\r\n\r\n') return undefined;
      if (rand == null) { const x = yield* A.exchange('random data\r\n\r\n', 15); if (!x.ok) return undefined; rand = x.data; }
      if (/[^\t\n\v\f\r !-~][\s\S]*[^\t\n\v\f\r !-~][\s\S]*[^\t\n\v\f\r !-~]/.test(rand)) { P.ver.name = 'skype2'; P.ver.product = 'Skype'; A.setVersion('hardmatched'); }
      return undefined;
    },
  },
  'ike-version': {
    rule: (H, P, S) => versionPort(P, S, [500], ['isakmp'], ['udp']),
    *action(A, H, P) {
      // get_version：Aggressive mode（DH 2、ID vpngroup）、Aggressive（DH 1）、Aggressive（DH 2、沒有 ID，有些 Check Point 只回這個）、Main mode；有回 Informational 以外的才算
      const t = [];
      for (const auth of ['psk', 'rsa', 'Hybrid', 'XAUTH']) for (const enc of ['des', '3des', 'aes/128', 'aes/192', 'aes/256']) for (const hash of ['md5', 'sha1']) for (const group of ['768', '1024', '1536']) t.push({ auth, enc, hash, group });
      const tries = [['Aggressive', 2, 'vpngroup', 'Aggressive mode (dh 2) failed'], ['Aggressive', 1, 'vpngroup', 'Aggressive mode (dh 1) failed'], ['Aggressive', 2, '', 'Aggressive mode (dh 2, no id) failed'], ['Main', 0, '', 'Main mode failed']];
      let v = null;
      for (const [mode, dh, id, failed] of tries) {
        A.debug(1, `Sending ${mode} mode packet ...`);
        const r = yield* A.ikeSend(ikeRequest(A, P.number, mode, t, dh, id));
        if (r.success) { v = r; break; }
        A.debug(1, failed);
      }
      if (!v) { A.debug(1, 'Version detection not possible'); return undefined; }
      const info = v.info;
      A.setPortState('open');
      const out = new Map();
      let setv = false;
      if (info.vendor) {
        setv = true;
        if (info.vendor.vendor) { out.set('vendor_id', info.vendor.vendor); P.ver.product = info.vendor.vendor; }
        if (info.vendor.version) { P.ver.version = info.vendor.version; out.set('vendor_id', `${out.get('vendor_id') || ''} ${info.vendor.version}`); }
        P.ver.ostype = info.vendor.ostype || null; P.ver.devicetype = info.vendor.devicetype || null;
        if (info.vendor.cpe) P.ver.cpe.push(info.vendor.cpe);
      }
      // 回應裡沒有 Vendor ID：lookup(nil) 回傳空的表，info.attribs 是 nil，ipairs 的迭代器在 C 裡索引 nil（Lua 5.4 的錯誤訊息沒有位置）
      if (!info.attribs) throw Object.assign(new Error('attempt to index a nil value'), { stack: IKE_NIL_TRACE });
      const attribs = [];
      for (const a of info.attribs) {
        attribs.push(a.text);
        if (a.ostype || a.devicetype || a.cpe) {
          setv = true;
          P.ver.ostype = P.ver.ostype || a.ostype || null; P.ver.devicetype = P.ver.devicetype || a.devicetype || null;
          if (a.cpe) P.ver.cpe.push(a.cpe);
        }
      }
      // 腳本讀的是 info.unmatched_ids，lookup 放的是 unknown_ids：永遠是 nil，不會出現在輸出裡
      if (attribs.length) out.set('attributes', attribs);
      if (setv) A.setVersion('hardmatched');
      A.debug(1, `Version: ${P.ver.product ?? 'nil'}`);
      return { tab: out };
    },
  },
  'snmp-info': {
    rule: (H, P, S) => versionPort(P, S, [161], ['snmp'], ['udp']),
    *action(A, H, P) {
      // 服務偵測已經送過（有指紋）就拿指紋裡 SNMPv3GetRequest 的回應，不然自己送（comm.exchange）
      let response = P.ver.fp ? fpResponse(P.ver.fp, 'SNMPv3GetRequest') : null;
      if (response == null) {
        const x = yield* A.exchange(SNMPV3_GET, 1);
        if (!x.ok) { A.debug(1, `Couldn't get a response: ${x.err || 'TIMEOUT'}`); return undefined; }
        response = x.data;
      }
      const msg = snmpDecode(response);
      if (!msg || msg[0] !== 3 || !Array.isArray(msg[1]) || msg[1][0] !== 0x4a69) { A.debug(1, 'Service is not SNMPv3, or packet structure not recognized'); return undefined; }
      if (msg[1][3] !== 3) { A.debug(1, 'SNMP service not using User-based Security Model'); return undefined; }
      const usm = snmpDecode(msg[2]);
      if (!usm || typeof usm[0] !== 'string' || usm[0].length < 5) return undefined;
      const id = usm[0], ent = ((id.charCodeAt(0) << 24) | (id.charCodeAt(1) << 16) | (id.charCodeAt(2) << 8) | id.charCodeAt(3)) >>> 0;
      const hex = (s, sep) => Array.from(s, (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join(sep || '');
      const out = new Map();
      if (ent > 0x80000000) {
        out.set('enterprise', ENTERPRISE[ent - 0x80000000]);
        const fmt = id.charCodeAt(4), data = id.slice(5);
        if (fmt === 1) { out.set('engineIDFormat', 'ipv4'); out.set('engineIDData', Array.from(data.slice(0, 4), (c) => c.charCodeAt(0)).join('.')); }
        else if (fmt === 3) { out.set('engineIDFormat', 'mac'); out.set('engineIDData', hex(data.slice(0, 6), ':')); }
        else if (fmt === 4) { out.set('engineIDFormat', 'text'); out.set('engineIDData', data); }
        else if (fmt === 5) { out.set('engineIDFormat', 'octets'); out.set('engineIDData', hex(data)); }
        else { out.set('engineIDFormat', 'unknown'); out.set('engineIDData', hex(data)); }
      } else {
        out.set('enterprise', ENTERPRISE[ent] ?? String(ent)); out.set('engineIDFormat', 'unknown'); out.set('engineIDData', hex(id.slice(4)));
      }
      out.set('snmpEngineBoots', String(usm[1])); out.set('snmpEngineTime', formatTime(usm[2]));
      P.ver.name = 'snmp';
      P.ver.product = P.ver.product && P.ver.product !== 'SNMPv3 server' ? `${P.ver.product}; ${out.get('enterprise')} SNMPv3 server` : `${out.get('enterprise')} SNMPv3 server`;
      A.setVersion('hardmatched');
      return { tab: out };
    },
  },
  'tftp-version': {
    rule: (H, P, S) => versionPort(P, S, [69], ['tftp'], ['udp']),
    *action(A, H, P) {
      // 隨便取一個 8.3 的檔名送 RRQ；回應從 tftpd 新開的埠回來（TID），connect 過的 socket 收不到，所以用 pcap 收（有 root 的時候）
      const path = A.randomString(8, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_') + '.' + A.randomString(3, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz');
      const got = yield* A.udpListen('\0\x01' + path + '\0octet\0');
      if (!got) { A.debug(1, 'Failed to receive response from server'); return undefined; }
      if (got.rhost !== H.ip) { A.debug(1, `UDP response came from unexpected host: ${got.rhost} (expected ${H.ip})`); return undefined; }
      const pkt = tftpParse(got.d, got.rport, A);
      if (!pkt) return undefined;
      A.setPortState('open');
      P.ver.name = 'tftp';
      const sw = (TFTP_FP[pkt.get('opcode')] || []).find((f) => f.errcode === pkt.get('errcode') && f.errmsg === pkt.get('errmsg') && !(f.rport && f.rport !== got.rport));
      if (!sw) {
        A.setVersion('hardmatched');
        return { tab: new Map([['If you know the name or version of the software running on this port, please submit it to dev@nmap.org along with the following information', pkt]]) };
      }
      let emit = A.verbose > 0;
      for (const [k, s] of [['product', 'p'], ['version', 'v'], ['extrainfo', 'i'], ['hostname', 'h'], ['ostype', 'o'], ['devicetype', 'd']]) {
        if (!P.ver[k]) P.ver[k] = sw.product[s] ?? null;
        else if (sw.product[s] && P.ver[k] !== sw.product[s]) emit = true;
      }
      for (const c of sw.product.cpe || []) if (!P.ver.cpe.includes(c)) P.ver.cpe.push(c);
      A.setVersion('hardmatched');
      // 回傳的是指紋檔裡那個 Lua 表格：pairs 走的順序
      if (emit) return { tab: new Map(A.pairs(Object.keys(sw.product)).map((k) => [k, sw.product[k]])) };
      return undefined;
    },
  },
  'vmware-version': {
    rule: (H, P, S) => S.intensity >= 7 && !S.excluded(P.number, P.protocol) && shortHttp(P),
    *action(A) {
      const r = yield* A.httpPost('/sdk', VMWARE_SOAP);
      if (r.status !== 200) { A.debug(1, "Couldn't download file: /sdk"); return undefined; }
      if (!/<name>([^<]*)<\/name>/.test(r.body || '')) { A.debug(1, 'Problem with XML parsing.'); return undefined; }
      return undefined; // 真的 VMware ESXi / vCenter 才有：遊戲裡沒有
    },
  },
};
// ───────────── ssl-date、tls-alpn、tls-nextprotoneg、sslv2：自己送 ClientHello、只讀第一個紀錄 ─────────────
/** Lua 5.4 的 tostring(浮點數)：%.14g，看起來像整數的後面加 .0 */
function luaFloat(x) {
  if (Number.isNaN(x)) return 'nan';
  if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf';
  if (x === 0) return Object.is(x, -0) ? '-0.0' : '0.0';
  const [m, ex] = x.toExponential(13).split('e'), E = Number(ex);
  let s;
  if (E < -4 || E >= 14) s = m.replace(/\.?0+$/, '') + 'e' + (E < 0 ? '-' : '+') + String(Math.abs(E)).padStart(2, '0');
  else s = x.toFixed(13 - E).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return /^-?\d+$/.test(s) ? s + '.0' : s;
}
/**
 * tls-alpn 與 tls-nextprotoneg 的 client_hello：要先 STARTTLS 的埠（sslcert.getPrepareTLSWithoutReconnect）先 STARTTLS，
 * 不然 new_socket 預設 30 秒連線；之後 set_timeout(5000)，送 TLSv1.2 的 ClientHello、tls.record_buffer 讀第一個紀錄。失敗回 null
 */
function* helloFirstRecord(A, H, P, extensions) {
  const sp = prepareTlsNr(P);
  let k;
  if (sp) {
    const r = yield* sp(A, H, P);
    if (!r.ok) { A.debug(1, `Connection to server failed: ${luaS(r.err)}`); return null; }
    k = r.sock;
  } else {
    const c = yield* A.connect();
    if (!c.sock) { A.debug(1, `Connection to server failed: ${c.err}`); return null; }
    k = c.sock;
  }
  k.tmo = 5000;
  A.send(k, tlsHello12(A, Math.floor(A.unixNow()), extensions));
  const b = yield* tlsRecordBuffer(A, k, '', 0);
  if (!b.ok) { A.debug(1, `Couldn't receive: ${b.err}`); A.close(k); return null; }
  A.keep(k); // 成功的時候腳本沒有關（垃圾回收才關）
  return b.buf;
}
/** record_read 拿到的第一個紀錄是 handshake、第一個訊息是 server_hello 才回 ServerHello（不然印「Server response was not server_hello」） */
function firstServerHello(A, buf) {
  const r = tlsRecordRead(A, buf, 0, null);
  if (!r.rec) { A.debug(1, 'Unknown response from server'); return null; }
  // record.body[1] 是 nil 的時候 Lua 會出錯；遊戲裡的伺服器 ServerHello 一定整個放在第一個紀錄裡，碰不到
  if (r.rec.type === 22 && r.rec.body[0] && r.rec.body[0].type === 2) return r.rec.body[0].sh;
  A.debug(1, 'Server response was not server_hello');
  return null;
}
/** tls-alpn 一開始問的 31 個（照腳本裡的順序） */
const ALPN_PROTOS = ['http/0.9', 'http/1.0', 'http/1.1', 'spdy/1', 'spdy/2', 'spdy/3', 'stun.turn', 'stun.nat-discovery', 'h2', 'h2c', 'webrtc', 'c-webrtc', 'ftp', 'imap',
  'pop3', 'managesieve', 'coap', 'xmpp-client', 'xmpp-server', 'acme-tls/1', 'mqtt', 'dot', 'ntske/1', 'sunrpc', 'h3', 'smb', 'irc', 'nntp', 'nnsp', 'doq', 'grpc-exp'];
/** sslv2.lua 的 SSL_CIPHERS（3 個位元組的代碼 → 名稱）；SSL_CIPHER_CODES 是反過來的 */
const SSL2_CIPHERS = [['\x01\x00\x80', 'SSL2_RC4_128_WITH_MD5'], ['\x02\x00\x80', 'SSL2_RC4_128_EXPORT40_WITH_MD5'], ['\x03\x00\x80', 'SSL2_RC2_128_CBC_WITH_MD5'],
  ['\x04\x00\x80', 'SSL2_RC2_128_CBC_EXPORT40_WITH_MD5'], ['\x05\x00\x80', 'SSL2_IDEA_128_CBC_WITH_MD5'], ['\x06\x00\x40', 'SSL2_DES_64_CBC_WITH_MD5'],
  ['\x07\x00\xc0', 'SSL2_DES_192_EDE3_CBC_WITH_MD5'], ['\x00\x00\x00', 'SSL2_NULL_WITH_MD5'], ['\x08\x00\x80', 'SSL2_RC4_64_WITH_MD5']];
const SSL2_CODE = new Map(SSL2_CIPHERS.map(([c, n]) => [n, c])), SSL2_NAME = new Map(SSL2_CIPHERS);
/** sslv2.lua 的 read_header：最高位元是 1 是 2 個位元組的標頭（長度 15 位元），不然是 3 個位元組（長度 14 位元加一個 padding 長度） */
function ssl2Header(buf, i) {
  if (buf.length - i < 2) return { i, h: null };
  const len = u16(buf, i);
  if (len & 0x8000) return { i: i + 2, h: { record_length: len & 0x7fff, padding_length: 0 } };
  if (buf.length - i - 2 < 1) return { i, h: null };
  return { i: i + 3, h: { record_length: len & 0x3fff, is_escape: !!(len & 0x4000), padding_length: buf.charCodeAt(i + 2) } };
}
/**
 * sslv2.test_sslv2：逾時 get_timeout(host, 10000, 5000)；SSLv2 的 CLIENT-HELLO（版本 2、tableaux.keys(SSL_CIPHER_CODES) 的順序、16 個位元組的 challenge），
 * record_buffer 照 SSLv2 的標頭讀一個紀錄；SERVER-HELLO 才回加密套件（伺服器沒給的是空陣列）
 */
function* testSslv2(A, H, P) {
  const tmo = H.toSec == null ? 10000 : Math.min(10000, Math.max(5000, H.toSec * (10000 + 6000) / 7));
  // 要先 STARTTLS 的埠先 STARTTLS（失敗印「Can't connect using STARTTLS」），之後一樣 set_timeout
  const sp = prepareTlsNr(P);
  let k;
  if (sp) {
    const r = yield* sp(A, H, P);
    if (!r.ok) { A.debug(1, `Can't connect using STARTTLS: ${luaS(r.err)}`); return null; }
    k = r.sock;
    k.tmo = tmo;
  } else {
    const c = yield* A.connect(tmo);
    if (!c.sock) { A.debug(1, `Can't connect: ${c.err}`); return null; }
    k = c.sock;
  }
  const codes = A.pairs(SSL2_CIPHERS.map(([, n]) => n)).map((n) => SSL2_CODE.get(n)).join('');
  const challenge = A.rbytes(16); // rand.random_string(16)：0 – 255 的位元組
  const hello = '\x01\x00\x02' + p16(codes.length) + p16(0) + p16(challenge.length) + codes + challenge;
  A.send(k, p16(hello.length | 0x8000) + hello);
  let buf = '';
  const more = function* (n) {
    let got = '';
    while (got.length < n) { const x = yield* A.recvBytes(k, n - got.length); if (!x.ok) return false; got += x.data; }
    buf += got;
    return true;
  };
  let ok = buf.length >= 2 || (yield* more(2));
  let hd = ok ? ssl2Header(buf, 0) : null;
  if (ok && !hd.h) ok = false;
  if (ok && buf.length - hd.i < hd.h.record_length) ok = yield* more(hd.h.record_length - (buf.length - hd.i));
  A.close(k);
  if (!ok) return null;
  // record_read：紀錄不夠長是 nil；SERVER-HELLO（4）才拆加密套件
  hd = ssl2Header(buf, 0);
  if (!hd.h || buf.length - hd.i < hd.h.record_length || buf.charCodeAt(hd.i) !== 4) return null;
  let j = hd.i + 1;
  const certLen = u16(buf, j + 4), ciphersLen = u16(buf, j + 6);
  j += 10 + certLen;
  const out = [];
  for (const end = j + ciphersLen; j < end; j += 3) { const c = buf.slice(j, j + 3); out.push(SSL2_NAME.get(c) ?? '0x' + toHex(c)); }
  return out;
}
/** datetime.format_time(秒)：「1d02h03m04s」去掉前面的 0；全是 0 是「0s」 */
function fmtDuration(d) {
  const sign = d < 0 ? '-' : '';
  let n = Math.abs(d);
  const sec = n % 60; n = Math.floor(n / 60);
  const min = n % 60; n = Math.floor(n / 60);
  const hr = n % 24; n = Math.floor(n / 24);
  const s = `${n.toFixed(0)}d${String(hr).padStart(2, '0')}h${String(min).padStart(2, '0')}m${String(Math.round(sec)).padStart(2, '0')}s`;
  const m = s.match(/[1-9].*/);
  return sign + (m ? m[0] : '0s');
}
/** datetime.format_difftime(os.date("!*t", t2), os.date("!*t", t1))：差一年以上先算整年（「1y…」），符號在最前面 */
function fmtDifftime(t2, t1) {
  let d = t2 - t1, sign = '';
  if (d > 0) sign = '+';
  else if (d < 0) { sign = '-'; [t2, t1] = [t1, t2]; d = -d; }
  const a = new Date(t2 * 1000), b = new Date(t1 * 1000);
  let yeardiff = 0;
  if (a.getUTCFullYear() > b.getUTCFullYear()) {
    const shift = (y) => Date.UTC(y, b.getUTCMonth(), b.getUTCDate(), b.getUTCHours(), b.getUTCMinutes(), b.getUTCSeconds()) / 1000;
    let y = a.getUTCFullYear();
    d = t2 - shift(y);
    if (d < 0) { y -= 1; d = t2 - shift(y); }
    yeardiff = y - b.getUTCFullYear();
  }
  const s = fmtDuration(d);
  return sign + (yeardiff ? `${yeardiff}y` : '') + s;
}
/** datetime.format_timestamp(秒, 0)：UTC 的 2026-12-19T10:00:00+00:00 */
const fmtStamp = (t) => new Date(Math.floor(t) * 1000).toISOString().slice(0, 19) + '+00:00';
/**
 * ssl-date 的 get_time_sample：預設的 client_hello（TLSv1.3、空的 key_share），set_timeout(5000) 再連；收完就關。
 * 要先 STARTTLS 的埠先 STARTTLS（失敗不印東西；socket 的逾時是 STARTTLS 留下來的，沒有再設）。
 * 伺服器的時間是 ServerHello 亂數的前 4 個位元組；掃描機的時間是收到之後的 os.time()
 */
function* sslDateSample(A, H, P) {
  const sp = prepareTlsNr(P);
  let k;
  if (sp) {
    const r = yield* sp(A, H, P);
    if (!r.ok) return null;
    k = r.sock;
  } else {
    const c = yield* A.connect(5000);
    if (!c.sock) { A.debug(1, `Can't connect: ${c.err}`); return null; }
    k = c.sock;
  }
  A.send(k, tlsClientHello(A, {}, Math.floor(A.unixNow())));
  const b = yield* tlsRecordBuffer(A, k, '', 0);
  if (!b.ok) A.debug(1, `Couldn't receive: ${b.err}`);
  A.close(k);
  const stm = Math.floor(A.unixNow());
  if (!b.ok) return null;
  const r = tlsRecordRead(A, b.buf, 0, null);
  if (!r.rec) { A.debug(1, 'Unknown response from server'); return null; }
  const sh = r.rec.type === 22 ? r.rec.body.find((m) => m.type === 2) : null;
  if (!sh) { A.debug(1, 'Server response was not server_hello'); return null; }
  const ttm = sh.sh.time;
  A.debug(2, `TLS sample: ${fmtStamp(ttm)}`);
  return { target: ttm, scanner: stm, delta: ttm - stm };
}
const TLS_HELLO_SCRIPTS = {
  // ssl-date：時間差超過 90 分鐘再取一次樣，看伺服器的「時間」有沒有跟著走（往回走或差超過 5 秒是 rejected；沒動是 stagnant，等 1.1 秒再一次）
  'ssl-date': {
    *rule(A, H, P, S) { return (yield* sslRule(A, H, P, S)) || starttls(P); },
    *action(A, H, P) {
      let tm = yield* sslDateSample(A, H, P);
      if (!tm) { const s = formatOutput(A.debugging, false, 'Unable to obtain data from the target'); return s == null ? undefined : { str: s }; }
      if (Math.abs(tm.delta) > 90 * 60) {
        const ref = tm;
        const test = function* () {
          const t = yield* sslDateSample(A, H, P);
          if (!t) return { status: null, t };
          const tchange = t.target - ref.target, schange = t.scanner - ref.scanner;
          const status = tchange < 0 || Math.abs(tchange - schange) > 5 ? 'rejected' : tchange === 0 ? 'stagnant' : 'accepted';
          A.debug(2, `TLS sample verdict: ${status}`);
          return { status, t };
        };
        let v = yield* test();
        if (v.status === 'stagnant') { yield { op: 'sleep', sec: 1.1 }; v = yield* test(); }
        if (!v.status) return undefined;
        if (v.status !== 'accepted') return { tab: new Map(), str: 'TLS randomness does not represent time' };
        tm = v.t;
      }
      // datetime.record_skew：減掉一半的 srtt
      const srtt = H.h && H.h.to && H.h.to.srtt > 0 ? H.h.to.srtt / 1e6 : 0;
      const adjusted = (Math.floor(tm.target) - Math.floor(tm.scanner)) - srtt / 2;
      (H.registry.datetime_skew ||= []).push(adjusted);
      A.debug(2, `record_skew: ${luaFloat(adjusted)}`);
      const date = fmtStamp(tm.target);
      return { tab: new Map([['date', date], ['delta', luaFloat(tm.delta)]]), str: `${date}; ${fmtDifftime(tm.target, tm.scanner)} from scanner time.` };
    },
  },
  // tls-alpn：每次把伺服器挑的那個拿掉再問，問到伺服器不挑為止
  'tls-alpn': {
    *rule(A, H, P, S) { return (yield* sslRule(A, H, P, S)) || starttls(P); },
    *action(A, H, P) {
      const protos = [...ALPN_PROTOS], chosen = [], unique = new Set();
      while (protos.length) {
        const buf = yield* helloFirstRecord(A, H, P, [['application_layer_protocol_negotiation', TLS_EXT_HELPERS.application_layer_protocol_negotiation(protos)]]);
        if (buf == null) { A.debug(1, `Client hello failed with ${protos.length} protocols`); break; }
        // check_alpn
        let result = null;
        const sh = firstServerHello(A, buf);
        if (sh) {
          const ad = sh.extensions ? sh.extensions.application_layer_protocol_negotiation : undefined;
          if (ad == null) A.debug(1, 'Server did not return TLS ALPN extension.');
          else {
            const list = ad.slice(2, 2 + u16(ad, 0)), got = [];
            for (let i = 0; i < list.length;) { if (i > 0) A.debug(1, 'Server sent multiple protocols but RFC only permits 1'); const n = list.charCodeAt(i); got.push(list.slice(i + 1, i + 1 + n)); i += 1 + n; }
            if (got.length) result = got;
            else A.debug(1, 'Server supports TLS ALPN extension, but no protocols were offered.');
          }
        }
        if (!result) { A.debug(1, `None of ${protos.length} protocols chosen`); break; }
        let stop = false;
        result.forEach((p, i) => {
          if (stop) return;
          if (i > 0) { A.vlog(1, `Server violates RFC: sent additional protocol ${p}`); return; }
          if (!unique.has(p)) chosen.push(p);
          unique.add(p);
          const at = protos.indexOf(p);
          if (at < 0) { A.debug(1, `Chosen ALPN protocol ${p} was not offered`); stop = true; return; }
          protos.splice(at, 1);
        });
        if (stop) break;
      }
      return chosen.length ? { tab: chosen } : undefined;
    },
  },
  // tls-nextprotoneg：送空的 NPN，伺服器回它支援的協定清單
  'tls-nextprotoneg': {
    *rule(A, H, P, S) { return (yield* sslRule(A, H, P, S)) || starttls(P); },
    *action(A, H, P) {
      const buf = yield* helloFirstRecord(A, H, P, [['next_protocol_negotiation', '']]);
      if (buf == null) return undefined;
      const sh = firstServerHello(A, buf);
      if (!sh) return undefined;
      const nd = sh.extensions ? sh.extensions.next_protocol_negotiation : undefined;
      if (nd == null) { A.debug(1, 'Server does not support TLS NPN extension.'); return undefined; }
      const out = [];
      for (let i = 0; i < nd.length;) { const n = nd.charCodeAt(i); out.push(nd.slice(i + 1, i + 1 + n)); i += 1 + n; }
      if (out.length) return { tab: out };
      A.debug(1, 'Server supports TLS NPN extension, but no protocols were offered.');
      return { str: '<empty>' };
    },
  },
  // sslv2：伺服器回 SERVER-HELLO 才有輸出（記在 host.registry.sslv2）
  sslv2: {
    *rule(A, H, P, S) { return (yield* sslRule(A, H, P, S)) || starttls(P); },
    *action(A, H, P) {
      const ciphers = yield* testSslv2(A, H, P);
      if (!ciphers) return undefined;
      (H.registry.sslv2 ||= {})[`${P.number}${P.protocol}`] = ciphers;
      return { tab: Object.assign(['SSLv2 supported'], { ciphers: ciphers.length ? ciphers : 'none' }) };
    },
  },
};
Object.assign(SCRIPTS, TLS_HELLO_SCRIPTS);

// ───────────────────────── FTP（ftp-anon、ftp-syst） ─────────────────────────
/** ftp.lua 的 is_ssl：pcall(socket.get_ssl_certificate) 不出錯（不是 SSL 的 socket 是 luaL_argerror「not a SSL socket」） */
const sslOn = (k) => !!(k && k.iod && k.iod.c && k.iod.c.tls);
/** ftp.lua 的 should_try_ssl：4xx、5xx 的訊息提到 SSL、TLS 或 secur */
const ftpWantsSsl = (code, msg) => typeof code === 'number' && code >= 400 && /[Ss][Ss][Ll]|[Tt][Ll][Ss]|[Ss][Ee][Cc][Uu][Rr]/.test(msg || '');
/** ftp.lua 的 reconnect_ssl：AUTH TLS 回 234 才 reconnect_ssl */
function* ftpReconnectSsl(A, k, next) {
  sendOpen(A, k, 'AUTH TLS\r\n');
  const r = yield* ftpReadReply(next);
  if (r.code !== 234) return false;
  return (yield* A.reconnectSsl(k)).ok;
}
/**
 * ftp.auth：USER；331 再 PASS。回應要 SSL、這條連線還不是 SSL 的，AUTH TLS、reconnect_ssl 之後從 USER 重來（失敗三個值都是 nil）。
 * 332（要 ACCT）：原始碼寫成 socket:send("ACCT %s\r\n"):format(…)，送出去之後拿 send 回的 true 去 :format，Lua 出錯。回 { ok, code, msg }
 */
function* ftpAuth(A, k, next, user, pass) {
  let already = sslOn(k);
  for (;;) {
    sendOpen(A, k, `USER ${user}\r\n`);
    let r = yield* ftpReadReply(next);
    if (r.code === 331) { sendOpen(A, k, `PASS ${pass}\r\n`); r = yield* ftpReadReply(next); }
    else if (!already && ftpWantsSsl(r.code, r.msg)) {
      if (!(yield* ftpReconnectSsl(A, k, next))) return { ok: null, code: null, msg: null };
      already = true;
      continue;
    }
    if (r.code === 332) { sendOpen(A, k, 'ACCT %s\r\n'); throw luaErr('ftp.lua:201', 'attempt to index a boolean value'); }
    if (typeof r.code === 'number' && r.code >= 200 && r.code < 300) return { ok: true, code: r.code, msg: r.msg };
    if (!already && ftpWantsSsl(r.code, r.msg)) {
      if (!(yield* ftpReconnectSsl(A, k, next))) return { ok: null, code: null, msg: null };
      already = true;
      continue;
    }
    return { ok: null, code: r.code, msg: r.msg };
  }
}
/** ftp.close：送 QUIT 就關（不等回應） */
function ftpClose(A, k) { sendOpen(A, k, 'QUIT\r\n'); A.close(k); }
/** ipOps.compare_ip(a, "eq", b)（IPv4：一段一段當數字比） */
const ip4Eq = (a, b) => { const x = a.split('.').map(Number), y = String(b).split('.').map(Number); return x.length === 4 && y.length === 4 && x.every((v, i) => v === y[i]); };
/**
 * ftp.pasv：目標是 IPv6 的先送 EPSV（不是 229、或解不出「(|||埠|)」就改 PASV），IPv4 送 PASV；227 裡的位址要是目標本身或 0.0.0.0。
 * 接著用 nmap.new_socket() 連到那個埠（預設的逾時 30 秒）。回傳 { sock } 或 { sock: null, err }
 */
function* ftpPasv(A, H, k, next) {
  let epsv = String(H.ip).includes(':');
  for (;;) {
    sendOpen(A, k, epsv ? 'EPSV\r\n' : 'PASV\r\n');
    const r = yield* ftpReadReply(next);
    let port;
    if (epsv) {
      if (typeof r.code !== 'number') return { sock: null, err: `EPSV failed: socket ${luaS(r.msg)}` };
      if (r.code !== 229) { A.debug(2, `Falling back to PASV. EPSV: ${r.code} ${r.msg}`); epsv = false; continue; }
      const m = /\(([\s\S])\1\1(\d+)\1\)/.exec(r.msg);
      if (!m) { A.debug(2, `Can't parse EPSV response: ${r.msg}`); epsv = false; continue; }
      port = +m[2];
    } else {
      if (typeof r.code !== 'number' || r.code >= 300) return { sock: null, err: `PASV failed: ${typeof r.code === 'number' ? r.code : 'socket'} ${luaS(r.msg)}` };
      const m = /\((\d+,\d+,\d+,\d+),(\d+),(\d+)\)/.exec(r.msg);
      if (!m) return { sock: null, err: `Can't parse PASV response: ${luaQ(r.msg)}` };
      const ip = m[1].split(',').join('.');
      if (!(ip4Eq(ip, H.ip) || ip4Eq(ip, '0.0.0.0'))) return { sock: null, err: `PASV IP ${ip} is not the same as ${H.ip}` };
      port = +m[2] * 256 + +m[3];
    }
    const c = yield* A.sockTo(port);
    return c.sock ? { sock: c.sock } : { sock: null, err: c.err };
  }
}
/** match.pattern_limit("\r?\n", 2048)：找到換行回 Lua 的 [頭, 尾]（從 1 算、含尾），2048 個位元組內都沒有就切在第 2048 個 */
const lineLimit = (buf) => { const m = /\r?\n/.exec(buf); return m ? [m.index + 1, m.index + m[0].length] : buf.length >= 2048 ? [2048, 2048] : null; };
/**
 * ftp-anon 的 list：PASV 連上資料連線，控制連線送 LIST（回應不讀），資料連線一行一行收到 EOF（空行也停），最多 max 行。
 * 資料連線沒有關（垃圾回收才關）。回傳 { ok, listing } 或 { ok: false, err }
 */
function* ftpList(A, H, k, next, max) {
  const p = yield* ftpPasv(A, H, k, next);
  if (!p.sock) return { ok: false, err: p.err };
  A.keep(p.sock);
  sendOpen(A, k, 'LIST\r\n');
  const listing = [];
  while (max == null || listing.length < max) {
    const x = yield* A.recvBuf(p.sock, lineLimit, false);
    if ((!x.ok && x.err === 'EOF') || (x.ok && x.data === '')) break;
    if (!x.ok) return { ok: false, err: x.err };
    listing.push(x.data);
  }
  return { ok: true, listing };
}
/** ftp.connect 之後歡迎訊息的檢查（ftp-anon、ftp-syst 一樣）：連不上或不是 220 印除錯行；這時候 socket 沒有關（垃圾回收才關） */
function* ftpOpen(A, o) {
  const c = yield* ftpConnect(A, o);
  if (!c.sock) { A.debug(1, `Couldn't connect: ${c.code}`); return null; }
  if (typeof c.code === 'number' && c.code !== 220) { A.debug(1, `banner code ${c.code} ${luaQ(c.msg)}.`); A.keep(c.sock); return null; }
  return c;
}
const FTP_RULE = (H, P) => pos([21, 990], ['ftp', 'ftps'])(H, P);
/** mysql.lua 的 Capabilities 與 ExtCapabilities（mysql-info 的 bitset 用 pairs 走） */
const MYSQL_CAPS = { LongPassword: 0x1, FoundRows: 0x2, LongColumnFlag: 0x4, ConnectWithDatabase: 0x8, DontAllowDatabaseTableColumn: 0x10, SupportsCompression: 0x20, ODBCClient: 0x40,
  SupportsLoadDataLocal: 0x80, IgnoreSpaceBeforeParenthesis: 0x100, Speaks41ProtocolNew: 0x200, InteractiveClient: 0x400, SwitchToSSLAfterHandshake: 0x800, IgnoreSigpipes: 0x1000,
  SupportsTransactions: 0x2000, Speaks41ProtocolOld: 0x4000, Support41Auth: 0x8000 };
const MYSQL_EXTCAPS = { SupportsMultipleStatments: 0x1, SupportsMultipleResults: 0x2, SupportsAuthPlugins: 0x8 };
const FTP_SCRIPTS = {
  // ftp-anon：用 anonymous / IEUser@ 登入；成功再 PASV、LIST 列目錄（預設最多 20 行，-v 不限）
  'ftp-anon': {
    rule: (H, P) => FTP_RULE(H, P),
    *action(A, H, P) {
      let max = A.arg('ftp-anon.maxlist');
      if (max == null) max = A.verbose === 0 ? 20 : null;
      else {
        max = tonum(max);
        if (max == null) throw Object.assign(new Error('attempt to compare nil with number'), { stack: '/usr/bin/../share/nmap/scripts/ftp-anon.nse:89: attempt to compare nil with number\nstack traceback:\n\t[C]: in ?' });
        if (max < 0) max = null;
      }
      const c = yield* ftpOpen(A, { requestTimeout: 8000 });
      if (!c) return undefined;
      const a = yield* ftpAuth(A, c.sock, c.next, 'anonymous', 'IEUser@');
      if (!a.ok) {
        A.keep(c.sock);
        // 421（服務不能用）與 530（沒有登入）是常見的，不印
        if (typeof a.code !== 'number') A.debug(1, `got socket error ${a.msg == null ? 'nil' : luaQ(a.msg)}.`);
        else if (a.code !== 421 && a.code !== 530) { const s = `got code ${a.code} ${luaQ(a.msg)}.`; A.debug(1, s); return { str: s }; }
        return undefined;
      }
      const result = [`Anonymous FTP login allowed (FTP code ${a.code})`];
      if (max == null || max > 0) {
        const l = yield* ftpList(A, H, c.sock, c.next, max);
        ftpClose(A, c.sock);
        if (!l.ok) result.push(`Can't get directory listing: ${luaS(l.err)}`);
        else {
          // 看權限的第 9 個字（其他人可以寫）：只是猜的
          for (const item of l.listing) result.push(/^[d-][\s\S]{7}w/.test(item) ? item + ' [NSE: writeable]' : item);
          if (max != null && l.listing.length === max) result.push(`Only ${l.listing.length} shown. Use --script-args ftp-anon.maxlist=-1 to see all.`);
        }
      } else A.keep(c.sock);
      return { str: result.join('\n') };
    },
  },
  // ftp-syst：SYST（要登入的先用 anonymous 試一次）與 STAT
  'ftp-syst': {
    rule: (H, P) => FTP_RULE(H, P),
    *action(A, H, P) {
      const c = yield* ftpOpen(A);
      if (!c) return undefined;
      const k = c.sock, next = c.next;
      let authDone = false, syst = null;
      do {
        sendOpen(A, k, 'SYST\r\n');
        const r = yield* ftpReadReply(next);
        if (typeof r.code !== 'number') { A.debug(1, `SYST error: ${luaS(r.msg)}`); break; }
        if (r.code === 215) { const s = r.msg.replace(/^UNIX Type: L8 */, ''); if (s !== '') syst = s; break; }
        if (r.code < 300) { syst = `${r.code} ${r.msg}`; break; }
        // 503（連上了還不接受 SYST）、521（要安全的登入）、x3x（跟登入有關的）：還沒試過就登入一次
        if (!authDone && (r.code === 503 || r.code === 521 || Math.floor((r.code % 100) / 10) === 3)) {
          const a = yield* ftpAuth(A, k, next, 'anonymous', 'IEUser@');
          if (a.ok) authDone = true;
        } else { A.debug(1, `SYST error: ${r.code} ${r.msg}`); break; }
      } while (authDone);
      sendOpen(A, k, 'STAT\r\n');
      const out = new Map();
      if (syst != null) out.set('SYST', syst);
      const r = yield* ftpReadReply(next);
      if (typeof r.code === 'number') {
        if (r.code === 211) out.set('STAT', '\n' + r.msg);
        else if (r.code < 300) out.set('STAT', `${r.code}\n${r.msg}`);
      }
      ftpClose(A, k);
      return out.size ? { tab: out } : undefined;
    },
  },
  // ftp-bounce：登入（預設 anonymous / IEUser@）之後 PORT 到 checkhost（預設 scanme.nmap.org）的 20560 埠，再試 80 埠；伺服器都答應（2xx）才算能 bounce
  'ftp-bounce': {
    rule: (H, P) => FTP_RULE(H, P),
    *action(A, H, P) {
      const sarg = (n, d) => { const v = A.arg(n); return v != null && v !== false ? String(v) : d; };
      const user = sarg('ftp-bounce.username', 'anonymous'), pass = sarg('ftp-bounce.password', 'IEUser@');
      const c = yield* ftpConnect(A, { requestTimeout: 10000 });
      if (!c.sock) return undefined;
      if (typeof c.code !== 'number') throw scriptErr('ftp-bounce.nse:61', `attempt to compare ${luaType(c.code)} with number`);
      if (c.code < 200 || c.code > 299) { A.close(c.sock); return undefined; }
      const k = c.sock, next = c.next;
      A.setTimeout(k, 5000);
      const a = yield* ftpAuth(A, k, next, user, pass);
      if (!a.ok) { A.debug(1, `Authentication rejected: ${a.code ?? 'socket'} ${luaS(a.msg)}`); ftpClose(A, k); return undefined; }
      // get_portfmt：nmap.registry["ftp-bounce"] 記住每個 checkhost 的位址（整次執行共用）
      const arghost = sarg('ftp-bounce.checkhost', 'scanme.nmap.org'), reg = (A.registry['ftp-bounce'] ||= {});
      let addr = reg[arghost];
      if (!addr) {
        const addrs = A.resolve(arghost, 'inet');
        if (!addrs || addrs.length < 1) { A.vlog(1, `Couldn't resolve ${arghost}, scanning 10.0.0.1 instead.`); addr = '10.0.0.1'; }
        else addr = addrs[0];
        reg[arghost] = addr;
      }
      const portCmd = (p) => `PORT ${addr.split('.').join(',')},${p}\r\n`;
      // 256 × 80 + 80 = 20560
      sendOpen(A, k, portCmd('80,80'));
      let r = yield* ftpReadReply(next);
      if (typeof r.code !== 'number') { A.debug(1, `Error after PORT: ${luaS(r.msg)}`); A.keep(k); return undefined; }
      if (r.code < 200 || r.code > 299) { A.vlog(1, `PORT response: ${r.code} ${r.msg}`); ftpClose(A, k); return undefined; }
      sendOpen(A, k, portCmd('0,80'));
      r = yield* ftpReadReply(next);
      if (typeof r.code !== 'number') { A.debug(1, `Error after PORT: ${luaS(r.msg)}`); A.keep(k); return undefined; }
      if (r.code < 200 || r.code > 299) { A.vlog(1, `PORT (low port) response: ${r.code} ${r.msg}`); ftpClose(A, k); return { str: 'server forbids bouncing to low ports <1025' }; }
      ftpClose(A, k);
      return { str: 'bounce working!' };
    },
  },
};
Object.assign(SCRIPTS, FTP_SCRIPTS);

// ───────────────────────── MySQL（mysql-info） ─────────────────────────
Object.assign(SCRIPTS, {
  // mysql-info：連上就收到的 Handshake（receiveGreeting）；-sV 的 extrainfo 說不給連（unauthorized、too many connections）就不跑
  'mysql-info': {
    rule: (H, P) => (P.number === 3306 || P.ver.name === 'mysql') && P.protocol === 'tcp' && P.state === 'open' && !/[Uu]nauthorized|[Tt]oo many connection/.test(P.ver.extrainfo || ''),
    *action(A, H, P) {
      const c = yield* A.connect();
      if (!c.sock) { A.debug(1, `error connecting: ${c.err}`); return undefined; }
      A.keep(c.sock); // 沒有關：垃圾回收才關
      const g = yield* mysqlGreeting(A, c.sock);
      // 錯誤封包（Host '…' is not allowed to connect…）：-vv 以上才輸出
      if (!g.ok) { A.debug(1, `MySQL error: ${g.err}`); return A.verbose > 1 ? { tab: new Map([['MySQL Error', g.err]]) } : undefined; }
      const out = new Map([['Protocol', g.proto], ['Version', g.version], ['Thread ID', g.threadid]]);
      if (g.proto === 10) {
        out.set('Capabilities flags', g.caps);
        const caps = A.pairs(Object.keys(MYSQL_CAPS)).filter((k) => g.caps & MYSQL_CAPS[k]);
        if (g.ext != null) caps.push(...A.pairs(Object.keys(MYSQL_EXTCAPS)).filter((k) => g.ext & MYSQL_EXTCAPS[k]));
        if (caps.length) out.set('Some Capabilities', new Tostr(caps, caps.join(', ')));
        if (g.status != null) out.set('Status', g.status === 2 ? 'Autocommit' : g.status);
        out.set('Salt', g.salt);
        if (g.plugin != null) out.set('Auth Plugin Name', g.plugin);
      }
      return { tab: out };
    },
  },
});

// ───────────────────────── SMTP（smtp-commands） ─────────────────────────
/** Lua 的 %s（空白、\t、\n、\v、\f、\r） */
const LWS = '[\\t\\n\\v\\f\\r ]';
/**
 * smtp-commands 整理回應：拿掉 \r、頭尾的空白，每一行開頭的「250-」「250 」（照 %f[^\0\n]，字串開頭或 \n、\0 之後；後面連著的空白一起拿掉），
 * EHLO 的換行換成「, 」，連續的空白變一個
 */
function smtpTidy(s, code, comma) {
  let t = s.replace(/\r/g, '').replace(new RegExp(`^${LWS}*([\\s\\S]*?)${LWS}*$`), '$1').replace(new RegExp(`(?<=^|[\\0\\n])${code}[-\\t\\n\\v\\f\\r ]+`, 'g'), '');
  if (comma) t = t.replace(/\n/g, ', ');
  return t.replace(new RegExp(`${LWS}+`, 'g'), ' ');
}
const SMTP_SCRIPTS = {
  // smtp-commands：EHLO 列的與 HELP 回的；EHLO 失敗的時候輸出就是錯誤訊息
  'smtp-commands': {
    rule: (H, P) => pos([25, 465, 587], ['smtp', 'smtps', 'submission'])(H, P),
    *action(A, H, P) {
      const a = A.arg('smtp-commands.domain');
      const domain = a != null && a !== false ? String(a) : smtpDomain(A, H);
      // smtp.connect（opts.ssl）：comm.tryssl，逾時 10 秒，連上先收一次
      const c = yield* A.tryssl('', { timeout: 10000, recvBefore: true });
      if (!c.sd) return { str: `Couldn't establish connection on port ${P.number}` };
      const k = c.sd;
      // smtp.ehlo：回的不是 250 就送 QUIT 關掉
      let q = yield* smtpQuery(A, k, 'EHLO', domain);
      if (q.ok) { q = smtpCheck(A, 'EHLO', q.data); if (!q.ok) smtpQuit(A, k); }
      if (!q.ok) return { str: q.err };
      const result = [smtpTidy(q.data, '250', true)];
      // smtp.help：回的不是 211、214 一樣送 QUIT 關掉，結果只有 EHLO 那一段
      let h = yield* smtpQuery(A, k, 'HELP');
      if (h.ok) { h = smtpCheck(A, 'HELP', h.data); if (!h.ok) smtpQuit(A, k); }
      if (h.ok) { result.push(smtpTidy(h.data, '214', false)); smtpQuit(A, k); }
      return { str: result.join('\n ') };
    },
  },
  // smtp-ntlm-info：EHLO；不是 SSL 的埠先 STARTTLS 再 EHLO（STARTTLS 不行就重連一次）；AUTH NTLM，再送 NEGOTIATE（base64）；回 334 加上 CHALLENGE 才有輸出
  'smtp-ntlm-info': {
    rule: (H, P) => pos([25, 465, 587], ['smtp', 'smtps', 'submission'])(H, P),
    *action(A, H, P, S) {
      const a = A.arg('smtp-ntlm-info.domain');
      const domain = a != null && a !== false ? String(a) : smtpDomain(A, H);
      // do_connect：smtp.connect（ssl = true：comm.tryssl，連上先收一次）、smtp.ehlo（不是 250 就 QUIT 關掉）
      const connect = function* () {
        const c = yield* A.tryssl('', { recvBefore: true });
        if (!c.sd) return null;
        let q = yield* smtpQuery(A, c.sd, 'EHLO', domain);
        if (q.ok) { q = smtpCheck(A, 'EHLO', q.data); if (!q.ok) smtpQuit(A, c.sd); }
        return q.ok ? c.sd : null;
      };
      let k = yield* connect();
      if (!k) return undefined;
      if (!(yield* sslRule(A, H, P, S))) {
        // smtp.starttls：回的不是 220 就 QUIT 關掉，reconnect_ssl 失敗就關；成功再 EHLO 一次（結果不看）
        let q = yield* smtpQuery(A, k, 'STARTTLS'), up = false;
        if (q.ok) { q = smtpCheck(A, 'STARTTLS', q.data); if (!q.ok) smtpQuit(A, k); else { up = (yield* A.reconnectSsl(k)).ok; if (!up) A.close(k); } }
        if (up) { let e = yield* smtpQuery(A, k, 'EHLO', domain); if (e.ok) { e = smtpCheck(A, 'EHLO', e.data); if (!e.ok) smtpQuit(A, k); } }
        else k = yield* connect();
      }
      if (!k) throw scriptErr('smtp-ntlm-info.nse:118', "attempt to index a nil value (local 'socket')");
      // 關掉的 socket：send、receive 都只回錯誤（不送東西），收到的不會是 334
      if (k.dead) return undefined;
      A.send(k, 'AUTH NTLM\r\n');
      yield* A.receive(k);
      A.send(k, NTLM_NEGOTIATE + '\r\n');
      const x = yield* A.receive(k);
      A.close(k);
      const m = /^334 ([\s\S]*)/.exec(x.ok ? x.data : luaS(x.err));
      if (!m) return undefined;
      let blob = '';
      try { blob = atob(m[1].replace(/[^A-Za-z0-9+/=]/g, '')); } catch { blob = ''; }
      if (!blob.startsWith('NTLMSSP')) return undefined;
      const d = ntlmInfo(blob);
      if (d.timestamp && d.timestamp > 0) A.debug(1, `timestamp is ${d.timestamp}`);
      return { tab: ntlmTable(d) };
    },
  },
  // telnet-ntlm-info：連上先收一次（伺服器的選項協商），送 MS-TNAP 的 IAC SB AUTHENTICATION IS NTLM NEGOTIATE IAC SE，再收一次；裡面有 NTLMSSP 才有輸出
  'telnet-ntlm-info': {
    rule: (H, P) => pos([23], ['telnet'])(H, P),
    *action(A) {
      const tnap = String.fromCharCode(0xff, 0xfa, 0x25, 0x00, 0x0f, 0x00, 0x00) + smbLe32(NTLM_NEG_RAW.length) + smbLe32(2) + NTLM_NEG_RAW + String.fromCharCode(0xff, 0xf0);
      const c = yield* A.opencon(tnap, { recvBefore: true });
      if (!c.sd) return undefined;
      A.close(c.sd);
      const m = /(NTLMSSP[\s\S]*)\xff\xf0/.exec(c.response || '');
      if (!m) return undefined;
      return { tab: ntlmTable(ntlmInfo(m[1])) };
    },
  },
  // rdp-ntlm-info：X.224 Connection Request 要 TLS 與 CredSSP，Connection Confirm 之後 reconnect_ssl，送 TSRequest 包著的 NEGOTIATE；回的裡面有 NTLMSSP 才有輸出
  'rdp-ntlm-info': {
    rule: (H, P) => pos([3389], ['ms-wbt-server'])(H, P),
    *action(A) {
      const hx = (s) => s.split(/\s+/).filter(Boolean).map((h) => String.fromCharCode(parseInt(h, 16))).join('');
      // rdp.Comm:connect：逾時 5 秒
      const c = yield* A.connect(5000);
      if (!c.sock) return undefined;
      const k = c.sock;
      // ConnectionRequest（PROTOCOL_SSL | PROTOCOL_HYBRID | PROTOCOL_HYBRID_EX）：TPKT、X.224 CR（參照與類別都是 0）、Cookie: mstshash=nmap、RDP_NEG_REQ
      const cr = '\0\0\0\0\0' + 'Cookie: mstshash=nmap\r\n' + String.fromCharCode(1, 0, 8, 0) + smbLe32(1 | 2 | 8), itut = String.fromCharCode(cr.length + 1, 0xe0) + cr;
      A.send(k, String.fromCharCode(3, 0) + p16(itut.length + 4) + itut);
      // comm:exch：收一次（失敗的時候拿到的是錯誤訊息）；不到 5 個位元組是 Packet too short；第 6 個位元組 0xD0 是 Connection Confirm、0xF0 是 MCS 的回應
      const x = yield* A.receive(k), data = x.ok ? x.data : luaS(x.err);
      if (data.length < 5) { A.close(k); return undefined; }
      const code = data.length >= 6 ? data.charCodeAt(5) : null;
      if (code === 0xd0) A.debug(2, 'RDP: Received ConnectionConfirm response');
      else if (code !== 0xf0) { if (code != null) A.debug(1, `comm:exch - Unknown itut_code: ${code}`); A.close(k); return undefined; }
      if (!(yield* A.reconnectSsl(k)).ok) { A.close(k); A.debug(1, 'Unable to establish a TLS connection which is required to negotiation CredSSP.'); return undefined; }
      A.debug(1, 'Sending NTLM NEGOTIATE..');
      // TSRequest（CredSSP）裡的 negoTokens：NEGOTIATE 的旗標 0xe20882b7、版本 10.0.17763、NTLMSSP_REVISION_W2K3
      A.send(k, hx('30 37 A0 03 02 01 60 A1 30 30 2E 30 2C A0 2A 04 28') + 'NTLMSSP\0' + hx('01 00 00 00 B7 82 08 E2 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 0A 00 63 45 00 00 00 0F'));
      const r = yield* A.receive(k), resp = r.ok ? r.data : luaS(r.err), at = resp.indexOf('NTLMSSP');
      // 沒有 NTLMSSP：socket 沒有關（垃圾回收才關）
      if (at < 0) { A.keep(k); return undefined; }
      const d = ntlmInfo(resp.slice(at)), out = ntlmTable(d);
      if (d.timestamp && d.timestamp > 0) out.set('System_Time', fmtStamp(Math.floor(d.timestamp / 1e7) - 11644473600));
      return { tab: out };
    },
  },
};
Object.assign(SCRIPTS, SMTP_SCRIPTS);

// ───────────────────────── dns.lua ─────────────────────────
const DNS_TYPES = { A: 1, NS: 2, CNAME: 5, SOA: 6, PTR: 12, MX: 15, TXT: 16, AAAA: 28, SRV: 33, OPT: 41, ANY: 255 };
// string.unpack 讀過頭（Lua 的錯誤）
const luaShort = () => new Error("bad argument #2 to 'unpack' (data string too short)");
const dU16 = (d, p) => { if (p < 0 || p + 2 > d.length) throw luaShort(); return (d.charCodeAt(p) << 8) | d.charCodeAt(p + 1); };
/** decStr：標籤與壓縮指標（最多追 10 層）；標籤比剩下的資料長的話名稱是 nil。位置從 0 算 */
function dnsDecStr(d, pos, limit = 10) {
  if (pos < 0) throw new Error('assertion failed!');
  if (limit < 0) return [pos, null];
  const parts = [];
  if (pos >= d.length) throw luaShort();
  let len = d.charCodeAt(pos++);
  while (len !== 0) {
    if (len < 64) {
      if (d.length - pos < len) return [pos, null];
      parts.push(d.slice(pos, pos + len));
      pos += len;
      if (pos >= d.length) throw luaShort();
      len = d.charCodeAt(pos++);
    } else {
      const ptr = dU16(d, pos - 1);
      pos += 1;
      const [, part] = dnsDecStr(d, ptr - 0xc000, limit - 1);
      if (part == null) return [pos, null];
      parts.push(part);
      len = 0;
    }
  }
  return [pos, parts.join('.')];
}
/** decodeRR：名稱、類型、類別、TTL、資料；TXT、OPT、A、NS / CNAME / PTR 再照類型解（decoder 表） */
function dnsRRs(d, count, pos) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const r = {};
    [pos, r.dname] = dnsDecStr(d, pos);
    r.dtype = dU16(d, pos); r.class = dU16(d, pos + 2); r.ttl = dU16(d, pos + 4) * 65536 + dU16(d, pos + 6);
    const n = dU16(d, pos + 8);
    pos += 10;
    if (pos + n > d.length) throw luaShort();
    r.data = d.slice(pos, pos + n);
    pos += n;
    if (r.dtype === 16) {
      if (n > 0) r.TXT = { text: [] };
      for (let np = pos - n; np < pos;) { const l = d.charCodeAt(np); if (np + 1 + l > d.length) throw luaShort(); r.TXT.text.push(d.slice(np + 1, np + 1 + l)); np += 1 + l; }
    } else if (r.dtype === 41) {
      // decoder[types.OPT]：從 TTL 的位置讀 >BBI2s2（延伸的 RCODE、版本、旗標、資料）
      const np = pos - n - 6;
      r.OPT = { bufsize: r.class, rcode: d.charCodeAt(np), version: d.charCodeAt(np + 1), zflags: dU16(d, np + 2), data: r.data };
    } else if (r.dtype === 1) {
      if (n >= 4) r.ip = [0, 1, 2, 3].map((k) => d.charCodeAt(pos - n + k)).join('.');
    } else if (r.dtype === 2 || r.dtype === 5 || r.dtype === 12) {
      [, r.domain] = dnsDecStr(d, pos - n);
    }
    out.push(r);
  }
  return [pos, out];
}
/** dns.decode：標頭的旗標、問題、answer、authority、additional（QR 加 OC2 的是 UPDATE 的回應，只解標頭） */
function dnsDecode(d) {
  if (d.length < 12) throw luaShort();
  const fl = dU16(d, 2), bit = (m) => (fl & m) !== 0;
  const pkt = { id: dU16(d, 0), flags: { QR: bit(0x8000), OC1: bit(0x4000), OC2: bit(0x2000), OC3: bit(0x1000), OC4: bit(0x800), AA: bit(0x400), TC: bit(0x200), RD: bit(0x100), RA: bit(0x80), RC1: bit(8), RC2: bit(4), RC3: bit(2), RC4: bit(1) } };
  if ((fl & 0xf000) === 0xa000) return pkt;
  const cq = dU16(d, 4), ca = dU16(d, 6), cn = dU16(d, 8), cd = dU16(d, 10);
  let pos = 12;
  pkt.questions = [];
  for (let i = 0; i < cq; i++) { const q = {}; [pos, q.dname] = dnsDecStr(d, pos); q.dtype = dU16(d, pos); q.class = dU16(d, pos + 2); pos += 4; pkt.questions.push(q); }
  [pos, pkt.answers] = dnsRRs(d, ca, pos);
  [pos, pkt.auth] = dnsRRs(d, cn, pos);
  [pos, pkt.add] = dnsRRs(d, cd, pos);
  return pkt;
}
const luaNilLen = (f) => new Error(`attempt to get length of a nil value (field '${f}')`);
/** gotAnswer：有答案（問 A 的要有一個 A，CNAME 不算）；沒有答案的 NXDOMAIN 也算 */
function dnsGotAnswer(pkt) {
  if (!pkt.answers) throw luaNilLen('answers');
  if (pkt.answers.length > 0) {
    if (!pkt.questions[0]) return true;
    if (pkt.questions[0].dtype === 1) return pkt.answers.some((v) => v.dtype === 1);
    return true;
  }
  return pkt.flags.RC3 && pkt.flags.RC4;
}
/**
 * getAuthDns：authority 是空的、answer 第一筆是 CNAME 就去問 CNAME；authority 是 NS 的話是轉介（遊戲裡的伺服器不會回，
 * 要另外問別台，這裡不做：回 false，見 docs/limits.md）。authority 是空的、answer 又不是 CNAME：rPkt.auth[1].dtype 索引 nil（Lua 的錯誤）
 */
function dnsAuthDns(pkt) {
  if (pkt.auth.length === 0) {
    if (pkt.answers.length === 0) return false;
    if (pkt.answers[0].dtype === 5) return { cname: pkt.answers[0].domain };
  }
  if (!pkt.auth[0]) throw new Error("attempt to index a nil value (field '?')");
  return false;
}
/** rr_filter（dns-nsid）：第一筆有那種解碼、資料不是空的：OPT 只認一個選項（長度要剛好）、TXT 拿第一個字串 */
function dnsRRFilter(rrs, label) {
  for (const rec of rrs) {
    if (rec[label] && rec.data.length > 0) {
      if (rec.dtype === 41) {
        if (rec.data.length < 4) return { status: false, val: 'Failed to decode NSID' };
        const len = dU16(rec.data, 2);
        if (len !== rec.data.length - 4) return { status: false, val: 'Failed to decode NSID' };
        return { status: true, val: rec.data.slice(4, 4 + len) };
      }
      const l = rec.data.charCodeAt(0);
      if (1 + l > rec.data.length) throw luaShort();
      return { status: true, val: rec.data.slice(1, 1 + l) };
    }
  }
  return { status: null };
}
const DNS_SCRIPTS = {
  'dns-nsid': {
    // 53 / domain，TCP 或 UDP；TCP 只在 UDP 的 53 沒掃、或不是 open / open|filtered 的時候
    rule: (H, P) => pos([53], ['domain'], ['tcp', 'udp'])(H, P) && !(P.protocol === 'tcp' && /^open/.test(pstate(H, P.number, 'udp') || '')),
    *action(A, H, P) {
      const out = new Map();
      let flag = false;
      const base = { host: H.ip, port: P.number, proto: P.protocol, dtype: 'TXT', class: 3 };
      // dig +nsid CH TXT id.server：retPkt，additional 的 OPT 裡的 NSID、answer 的 TXT
      const r1 = yield* A.dnsQuery('id.server', { ...base, retAll: true, retPkt: true, nsid: true, dnssec: true });
      if (r1.ok) {
        const ns = dnsRRFilter(r1.pkt.add, 'OPT');
        if (ns.status) { flag = true; out.set('NSID', new Tostr(new Map([['raw', ns.val], ['hex', hexOf(ns.val)]]), `${ns.val} (${hexOf(ns.val)})`)); }
        const id = dnsRRFilter(r1.pkt.answers, 'TXT');
        if (id.status) { flag = true; out.set('id.server', id.val); }
      }
      // dig CH TXT version.bind：findNiceAnswer 拿第一筆 TXT 的資料（去掉第一個長度位元組）
      const r2 = yield* A.dnsQuery('version.bind', base);
      if (r2.ok) { flag = true; out.set('bind.version', r2.val); }
      return flag ? { tab: out } : undefined;
    },
  },
  'dns-recursion': {
    rule: (H, P) => pnum([53], ['udp'])(H, P),
    *action(A, H, P) {
      // ID 0xdead、RD、www.wikipedia.org 的 A（comm.exchange 走 UDP）；有回應就把埠改成 open
      const x = yield* A.exchange('\xde\xad\x01\0\0\x01\0\0\0\0\0\0\x03www\x09wikipedia\x03org\0\0\x01\0\x01');
      if (!x.ok) return undefined;
      A.setPortState('open');
      const r = x.data;
      if (r.length < 4) throw new Error('attempt to perform bitwise operation on a nil value');
      // QR 有設；第四個位元組 RA 有設、RCODE 的 4 與 1 這兩個位元沒設（NOERROR 與 SERVFAIL 都算，AA 不看）
      if ((r.charCodeAt(2) & 0x80) === 0x80 && (r.charCodeAt(3) & 0x85) === 0x80) return { str: 'Recursion appears to be enabled' };
      return undefined;
    },
  },
};
Object.assign(SCRIPTS, DNS_SCRIPTS);

// ───────────────────────── ntp-info ─────────────────────────
/**
 * kvmatch（LPeg）：空白、key（英數字與 _-.）、可有可無的 =、值（雙引號括起來的，\\ 與 \" 還原；不然到下一個逗號為止）、可有可無的逗號；
 * 對不上就停（kvmatch^0）。回傳 [key, value]…（同一個 key 後面的蓋掉前面的）
 */
function ntpKv(data) {
  const out = [], sp = /[ \t\n\v\f\r]/, kc = /[A-Za-z0-9_.-]/;
  let i = 0;
  for (;;) {
    let j = i;
    while (j < data.length && sp.test(data[j])) j++;
    let k = j;
    while (k < data.length && kc.test(data[k])) k++;
    if (k === j) break;
    const key = data.slice(j, k);
    if (data[k] === '=') k++;
    let val = null, e = k;
    if (data[k] === '"') {
      let m = k + 1, s = '';
      while (m < data.length && data[m] !== '"') {
        if (data[m] !== '\\') { s += data[m]; m += 1; continue; }
        const n = data[m + 1];
        if (n === undefined) break;
        s += n === '\\' || n === '"' ? n : '\\' + n;
        m += 2;
      }
      if (data[m] === '"') { val = s; e = m + 1; }
    }
    if (val == null) { e = k; while (e < data.length && data[e] !== ',') e++; val = data.slice(k, e); }
    if (data[e] === ',') e++;
    out.push([key, val]);
    i = e;
  }
  return out;
}
const NTP_DEFAULT_FIELDS = ['version', 'processor', 'system', 'refid', 'stratum'];
const NTP_SCRIPTS = {
  'ntp-info': {
    rule: (H, P) => pos([123], ['ntp'], ['udp', 'tcp'])(H, P),
    *action(A, H, P) {
      const out = new Map();
      // NTPv2 mode 3（client）的時間要求，transmit timestamp 是 ff ff ff ff ff ff ff 00；comm.exchange 的逾時 5 秒（連線 5 秒、收 5 + 5 秒）
      const treq = '\xd3\0\x04\xfa\0\x01\0\0\0\x01' + '\0'.repeat(30) + '\xff'.repeat(7) + '\0';
      const t = yield* A.exchange(treq, undefined, { timeout: 5000 });
      if (t.ok) {
        const recv = Math.floor(A.unixNow()), b = t.data;
        if (b.length < 40) throw scriptErr('ntp-info.nse:106', "bad argument #2 to 'unpack' (data string too short)");
        const u32 = (i) => ((b.charCodeAt(i) << 24) >>> 0) + (b.charCodeAt(i + 1) << 16) + (b.charCodeAt(i + 2) << 8) + b.charCodeAt(i + 3);
        // receive timestamp；小數的部分除以 0x10000000（原始碼就是這樣：多出 0 到 16 秒）
        const ts = u32(32) - 2208988800 + u32(36) / 0x10000000;
        const srtt = H.h && H.h.to && H.h.to.srtt > 0 ? H.h.to.srtt / 1e6 : 0;
        const adjusted = (Math.floor(ts) - recv) - srtt / 2;
        (H.registry.datetime_skew ||= []).push(adjusted);
        A.debug(2, `record_skew: ${luaFloat(adjusted)}`);
        out.set('receive time stamp', new Date(Math.floor(ts) * 1000).toISOString().slice(0, 19));
      }
      // NTPv2 mode 6（control）的 READVAR（opcode 2）：只看第一個片段，第 11、12 個位元組是資料的長度
      const r = yield* A.exchange('\x16\x02\0\x01' + '\0'.repeat(8), undefined, { timeout: 5000 });
      if (r.ok) {
        const b = r.data;
        const n = b.length < 12 ? 0 : (b.charCodeAt(10) << 8) | b.charCodeAt(11);
        if (b.length < 12 + n || b.length < 12) throw scriptErr('ntp-info.nse:125', "bad argument #2 to 'unpack' (data string too short)");
        for (const [k, v] of ntpKv(b.slice(12, 12 + n))) out.set(k, v);
      }
      if (!out.size) return undefined;
      A.debug(1, `Test len: ${out.size}`);
      A.setPortState('open');
      if (out.has('version')) {
        const m = /^ntpd ([^ ]+)/.exec(out.get('version'));
        if (m) { P.ver.version = 'v' + m[1]; A.setVersion('hardmatched'); }
      }
      if (out.has('system')) { P.ver.ostype = out.get('system'); A.setVersion('hardmatched'); }
      // 沒有 -v：__tostring 只印這五個欄位（receive time stamp 不在裡面）
      if (A.verbose < 1) return { tab: out, str: '\n  ' + NTP_DEFAULT_FIELDS.filter((k) => out.has(k)).map((k) => `${k}: ${out.get(k)}`).join('\n  ') };
      return { tab: out };
    },
  },
};
Object.assign(SCRIPTS, NTP_SCRIPTS);

// ───────────────────────── rtsp.lua（rtsp-methods） ─────────────────────────
/**
 * rtsp.Response:new：第一行的狀態碼（^RTSP/1.0 (%d*) ），之後用 \r\n 切開，一行一個「名稱: 值」，空行結束；
 * 只有一行的沒有 headers（之後拿 headers 會出錯），對不上「(.-): (.*)$」的那一行 Lua 拿 nil 當鍵也會出錯
 */
function rtspResponse(data) {
  const st = /^RTSP\/1\.0 (\d*) /.exec(data);
  const tmp = data.split('\r\n');
  let headers = null;
  if (tmp.length > 1) {
    headers = new Map();
    for (let i = 1; i < tmp.length; i++) {
      if (!tmp[i].length) break;
      const m = /^([\s\S]*?): ([\s\S]*)$/.exec(tmp[i]);
      if (!m) throw luaErr('rtsp.lua:116', 'table index is nil');
      headers.set(m[1], m[2]);
    }
  }
  return { status: st && st[1] !== '' ? +st[1] : null, headers };
}
const RTSP_SCRIPTS = {
  'rtsp-methods': {
    rule: (H, P) => pos([554], ['rtsp'], ['tcp'], ['open'])(H, P),
    *action(A, H, P) {
      const path = A.arg('rtsp-methods.path') ?? '*';
      // rtsp.Client：socket 的逾時 10 秒；收不到就關掉重連、再送一次，最多三次
      const open = function* () {
        const c = yield* A.connect(10000);
        if (!c.sock) A.debug(2, `Failed to connect to the server: ${H.ip}`);
        return c.sock;
      };
      let k = yield* open();
      if (!k) { A.debug(2, 'ERROR: Failed to connect to RTSP server'); return undefined; }
      // Request 的 __tostring：方法、URL、RTSP/1.0，CSeq 從 1 開始；Client 沒有別的標頭
      const req = `OPTIONS ${path} RTSP/1.0\r\nCSeq: 1\r\n\r\n`;
      let retries = 3, got = null, err = null;
      do {
        A.send(k, req);
        const x = yield* A.receive(k);
        if (x.ok) { got = x.data; break; }
        err = x.err;
        A.close(k);
        k = yield* open();
        if (!k) { A.debug(2, `Failed to reconnect socket to server (Failed to connect to the server: ${H.ip})`); return undefined; }
        retries -= 1;
      } while (retries !== 0);
      A.close(k);
      if (got == null) { A.debug(2, `Failed to receive response from server (${err})`); return undefined; }
      const res = rtspResponse(got);
      if (!res.headers) throw scriptErr('rtsp-methods.nse:55', "attempt to index a nil value (field 'headers')");
      const opts = res.headers.get('Public');
      // stringaux.strsplit(",%s*", opts)：沒有 Public 的回應（狀態碼不管）在 string.find 出錯
      if (opts == null) throw luaErr('stringaux.lua:58', "bad argument #1 to 'find' (string expected, got nil)");
      return { tab: opts.split(/,[\t\n\v\f\r ]*/), str: opts };
    },
  },
};
Object.assign(SCRIPTS, RTSP_SCRIPTS);

// ───────────────────────── sip.lua（sip-methods） ─────────────────────────
const SIP_RAND = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_';
/** sip.Response:getHeader：用 \r\n 切開的每一行（第一行也算）比「(.-): (.*)$」，名稱不分大小寫，第一個對上的 */
function sipHeader(data, name) {
  for (const line of data.split('\r\n')) {
    const m = /^([\s\S]*?): ([\s\S]*)$/.exec(line);
    if (m && m[1].toLowerCase() === name.toLowerCase()) return m[2];
  }
  return null;
}
const SIP_SCRIPTS = {
  'sip-methods': {
    rule: (H, P) => pos([5060], ['sip'], ['tcp', 'udp'])(H, P),
    *action(A, H, P) {
      // sip.Session:new：socket 的逾時 5 秒；CSeq 1234、Expires 300
      const c = yield* A.connect(5000);
      if (!c.sock) { const s = formatOutput(A.debugging, false, 'Failed to connect to the SIP server.'); return s == null ? undefined : { str: s }; }
      const k = c.sock, lhost = H.src, lport = A.localPort(k), rhost = H.ip;
      // Request:new 先抽 Call-ID（60 個字），__tostring 再抽 branch（25）與 From 的 tag（20）
      const cid = A.randomString(60, SIP_RAND), branch = 'z9hG4bK' + A.randomString(25, SIP_RAND), tag = A.randomString(20, SIP_RAND);
      const req = [`OPTIONS sip:${rhost} SIP/2.0`, `Via: SIP/2.0/${P.protocol.toUpperCase()} ${lhost}:${lport};rport;branch=${branch}`, 'Max-Forwards: 70',
        `From: "Nmap NSE" <sip:user@${rhost}>;tag=${tag}`, `To: "Nmap NSE" <sip:user@${rhost}>`, `Call-ID: ${cid}`, 'CSeq: 1234 OPTIONS', 'User-Agent: Nmap NSE',
        `Contact: "Nmap NSE" <sip:user@${lhost}:${lport}>`, 'Expires: 300', 'Allow: PRACK, INVITE ,ACK, BYE, CANCEL, UPDATE, SUBSCRIBE,NOTIFY, REFER, MESSAGE, OPTIONS',
        'Accept: application/sdp', 'Content-Length:  0', '', ''].join('\r\n');
      A.send(k, req);
      // Connection:recv 是 socket:receive()：收不到（5 秒）就沒有輸出；socket 沒有關（垃圾回收才關）
      const x = yield* A.receive(k);
      A.keep(k);
      if (!x.ok) return undefined;
      A.setPortState('open');
      const allow = sipHeader(x.data, 'allow');
      if (allow == null) return undefined;
      return { tab: allow.split(/,[\t\n\v\f\r ]*/), str: allow };
    },
  },
};
Object.assign(SCRIPTS, SIP_SCRIPTS);

// ───────────────────────── snmp.lua（snmp-sysdescr、Helper:walk 的那幾個） ─────────────────────────
/** asn1.ASN1Encoder.encodeLength 與 encodeInt（這裡只用到非負的整數：最高的位元組大於 127 前面補 0） */
const asnLen = (n) => { if (n < 128) return chr(n); let s = ''; while (n > 0) { s = chr(n & 255) + s; n = Math.floor(n / 256); } return chr(0x80 + s.length) + s; };
const asnInt = (v) => { if (v === 0) return '\0'; let s = '', lsb = 0; while (v > 0) { lsb = v % 256; s = chr(lsb) + s; v = Math.floor(v / 256); } return lsb > 127 ? '\0' + s : s; };
const asnTlv = (t, v) => chr(t) + asnLen(v.length) + v;
/** snmp.encode(buildPacket(buildGetRequest / buildGetNextRequest({reqId}, oid), 版本, community))：varbind 的值是 false，snmp 的 boolean 編碼器把它編成 NULL */
const snmpGetPacket = (ver, community, reqId, oid) => snmpPacket(0xa0, ver, community, reqId, oid);
function snmpPacket(tag, ver, community, reqId, oid) {
  const p = (String(oid).match(/\d+/g) || []).map(Number), comp = (n) => { let s = chr(n % 128); while (n >= 128) { n = Math.floor(n / 128); s = chr((n % 128) + 0x80) + s; } return s; };
  const o = chr(p[0] * 40 + p[1]) + p.slice(2).map(comp).join('');
  const pdu = asnTlv(tag, asnTlv(2, asnInt(reqId)) + asnTlv(2, '\0') + asnTlv(2, '\0') + asnTlv(0x30, asnTlv(0x30, asnTlv(6, o) + '\x05\0')));
  return asnTlv(0x30, asnTlv(2, asnInt(ver)) + asnTlv(4, community) + pdu);
}
/**
 * snmp.decode（asn1.ASN1Decoder 加上 SNMP 的標籤）解出來的 Lua 值：INTEGER、Counter、Gauge、TimeTicks、Counter64 都是有號整數（>i 長度），
 * OCTET STRING 與 Opaque 是字串，NULL 是 false，OID 是 { oid }，IpAddress 是 { ip }，SEQUENCE 與 PDU 是陣列（Response 的 PDU 帶 tag 0xa2）；
 * 沒有解碼器的標籤（v2c 的 noSuchObject 這些）是 nil，-d 印 no decoder for etype，位置只跳過標籤與長度。
 * 長度的第一個位元組大於 128 才是長格式（剛好 0x80 當成 128）；SEQUENCE 裡位置 < 長度（從 1 算）才繼續解
 */
function snmpLuaDecode(A, buf) {
  const need = (str, pos, n, line) => {
    if (pos > str.length) throw luaErr(`asn1.lua:${line}`, "bad argument #3 to 'unpack' (initial position out of string)");
    if (pos + n > str.length) throw luaErr(`asn1.lua:${line}`, "bad argument #2 to 'unpack' (data string too short)");
  };
  const byte = (str, i) => str.charCodeAt(i) & 255;
  const decLen = (str, pos) => {
    need(str, pos, 1, 153);
    let e = byte(str, pos++);
    if (e > 128) { const n = e - 128; e = 0; for (let i = 0; i < n; i++) { need(str, pos, 1, 160); e = e * 256 + byte(str, pos++); } }
    return [e, pos];
  };
  const dec = (str, pos) => {
    need(str, pos, 1, 133);
    const t = byte(str, pos), [len, p] = decLen(str, pos + 1);
    if (t === 0x01) return [p < str.length ? byte(str, p) !== 0 : true, p + 1];
    if ([0x02, 0x41, 0x42, 0x43, 0x46, 0x47].includes(t)) {
      if (len > 16) { A.debug(2, `asn1: Unable to decode ${len}-byte integer at ${p + 1}`); return [undefined, p]; }
      if (len === 0) throw luaErr('asn1.lua:249', 'integral size (0) out of limits [1,16]');
      need(str, p, len, 249);
      let v = 0;
      for (let i = 0; i < len; i++) v = v * 256 + byte(str, p + i);
      if (byte(str, p) & 0x80) v -= 2 ** (8 * len);
      return [v, p + len];
    }
    if (t === 0x04 || t === 0x44) { need(str, p, len, 73); return [str.slice(p, p + len), p + len]; }
    if (t === 0x05) return [false, p];
    if (t === 0x06 || t === 0x45) {
      const end = p + len, oid = [];
      let q = p;
      if (q < end) { need(str, q, 1, 221); const o = byte(str, q++); oid.push(Math.floor((o - (o % 40)) / 40), o % 40); }
      while (q < end) { let n = 0, o; do { need(str, q, 1, 199); o = byte(str, q++); n = n * 128 + (o & 0x7f); } while (o >= 128); oid.push(n); }
      return [{ oid }, q];
    }
    if (t === 0x40) { if (p + 4 > str.length) throw luaErr('snmp.lua:97', "bad argument #2 to 'unpack' (data string too short)"); return [{ ip: [0, 1, 2, 3].map((i) => byte(str, p + i)) }, p + 4]; }
    if (t === 0x30 || (t >= 0xa0 && t <= 0xa8)) {
      need(str, p, len, 179);
      const sub = str.slice(p, p + len), seq = [];
      for (let sp = 0; sp + 1 < len;) { const [v, np] = dec(sub, sp); if (v !== undefined) seq.push(v); sp = np; }
      if (t === 0xa2) seq.tag = 0xa2;
      return [seq, p + len];
    }
    A.debug(1, `no decoder for etype: ${t.toString(16).padStart(2, '0')}`);
    return [undefined, p];
  };
  return dec(buf, 0)[0];
}
/** snmp.fetchResponseValues：Response 的 PDU（最外層或第三個欄位）的每個 varbind 的值（IpAddress 變成 a.b.c.d）與 OID（oid2str：不是表的是 invalid oid）；不是的話是空的 */
function snmpFetch(A, buf) {
  const r = snmpLuaDecode(A, buf);
  if (!Array.isArray(r)) return [];
  const vb = r.tag === 0xa2 ? r[3] : Array.isArray(r[2]) && r[2].tag === 0xa2 ? r[2][3] : undefined;
  if (!Array.isArray(vb)) return [];
  return vb.map((v) => {
    if (typeof v === 'number' || typeof v === 'boolean') throw luaErr('snmp.lua:427', `attempt to index a ${typeof v} value (local 'v')`);
    let val = Array.isArray(v) ? v[1] : undefined;
    if (val && typeof val === 'object' && val.ip) val = val.ip.join('.');
    const o = Array.isArray(v) ? v[0] : undefined;
    const oid = o && typeof o === 'object' ? (o.oid || o.ip || o).join('.') : 'invalid oid';
    return { val, oid };
  });
}
/**
 * snmp.Helper:new(host, port)＋connect()＋walk(base_oid)：逾時 5 秒；GetNext 一路走，同一次 walk 的 options 是同一個表 —— request-id 是第一個 GetNext 的 nmap.clock_ms() % 65000，之後都一樣
 * （再 walk 一次是新的 options、新的 request-id；socket 是同一個）。
 * 回來的第一個 varbind 沒有值（v1 的 noSuchName 回的是 NULL、v2c 的 endOfMibView 沒有解碼器）、OID 對不上 base_oid（Lua 的樣式：. 是任何字元、不必從頭）
 * 或等於 base_oid 就停。第一次收不到：status 是 false；之後收不到只是停下來。socket 沒有關（垃圾回收才關）
 */
function* snmpWalk(A, P, base, more = []) {
  const community = snmpCommunity(A, P), ver = snmpVersion(A);
  const c = yield* A.connect(5000);
  const k = c.sock;
  if (k) A.keep(k);
  const walk = function* (b) {
    const tbl = [], reqId = Math.ceil(A.unixNow() * 1000) % 65000;
    const getnext = function* (oid) {
      if (!k) return { ok: false };
      A.send(k, snmpPacket(0xa1, ver, community, reqId, oid));
      const x = yield* A.recvBytes(k, 1);
      return x.ok ? { ok: true, r: snmpFetch(A, x.data) } : { ok: false };
    };
    const re = new RegExp(b);
    let g = yield* getnext(b);
    const status = g.ok;
    while (g.ok && g.r[0] && g.r[0].val !== undefined && g.r[0].val !== null && g.r[0].val !== false) {
      const oid = g.r[0].oid;
      if (!re.test(oid) || b === oid) break;
      tbl.push({ oid, value: g.r[0].val });
      g = yield* getnext(oid);
    }
    return { status, tbl };
  };
  const first = yield* walk(base);
  if (!more.length) return first;
  return { ...first, walk };
}
/** snmp-interfaces 的 iana_types 裡，網路設備常見的幾種（遊戲的代理現在只回 6；腳本的表有兩百多種，其他的沒有放，查不到是 Unknown） */
const IANA_IF = { 1: 'other', 6: 'ethernetCsmacd', 23: 'ppp', 24: 'softwareLoopback', 53: 'propVirtual', 71: 'ieee80211', 131: 'tunnel', 135: 'l2vlan', 136: 'l3ipvlan', 161: 'ieee8023adLag', 166: 'mpls', 209: 'bridge' };
/** Lua 的 string.format('%.f') 與 '%.2f'：C 的 printf 照二進位的真正的值四捨五入，剛好一半的進到偶數（2.5 → 2）；JavaScript 的 toFixed 剛好一半的進位，只有這種要自己處理 */
const cFix = (v, n) => {
  if (typeof v !== 'number') throw luaErr('snmp-interfaces.nse', `bad argument #2 to 'format' (number expected, got ${luaType(v)})`);
  const s = Math.abs(v).toFixed(100), dot = s.indexOf('.');
  if (!/^50*$/.test(s.slice(dot + 1 + n))) return v.toFixed(n);
  const cut = s.slice(0, n ? dot + 1 + n : dot);
  return +cut.slice(-1) % 2 === 0 ? (v < 0 ? '-' : '') + cut : v.toFixed(n);
};
/** snmp-* 的 get_value_from_table：第一個 OID 一樣的值 */
const snmpValueOf = (tbl, oid) => { const v = tbl.find((x) => x.oid === oid); return v ? v.value : undefined; };
/** Lua 的 table.sort（字串、數字各自比；混在一起是錯誤） */
const luaSort = (arr, where) => arr.sort((a, b) => {
  if (typeof a !== typeof b || (typeof a !== 'string' && typeof a !== 'number')) throw luaErr(where, `attempt to compare ${luaType(a)} with ${luaType(b)}`);
  return a < b ? -1 : a > b ? 1 : 0;
});
/**
 * snmp.Helper:new 的 community：creds 的 PARAM（--script-args creds.<服務>，後面接 creds.global，逗號切開的第一筆；
 * 有冒號的是「帳號:密碼」），密碼不是空的（也不是 <empty>）用密碼、不然用帳號；都沒有是 public（遊戲裡沒有腳本會記 VALID 的帳號）
 */
function snmpCommunity(A, P) {
  const svc = P.ver && P.ver.name, sv = svc ? A.arg('creds.' + svc) : undefined, g = A.arg('creds.global');
  let params = sv != null ? String(sv) : null;
  if (g != null) params = params != null ? params + ',' + String(g) : String(g);
  if (params == null) return 'public';
  const cred = params.split(',')[0], i = cred.indexOf(':');
  const user = i < 0 ? cred : cred.slice(0, i), pass = i < 0 ? null : cred.slice(i + 1);
  return pass != null && pass !== '<empty>' && pass !== '' ? pass : user;
}
/** snmp.version（v1、v2c 或 0、1）：其他的值當成 v1 */
function snmpVersion(A) {
  const v = A.arg('snmp.version');
  if (v == null) return 0;
  if (v === 'v1' || v === 'v2c') return v === 'v1' ? 0 : 1;
  const n = typeof v === 'string' && v.trim() === '' ? NaN : Number(v);
  return n === 0 || n === 1 ? n : 0;
}
/** datetime.format_time(數值, 100)：秒是 %02.2f（不補 0），前面是 0 的單位拿掉（從第一個 1 – 9 開始，所以 0.50s 變成 50s） */
function fmtTicks(iv) {
  let sign = '';
  if (iv < 0) { sign = '-'; iv = Math.abs(iv); }
  const sec = (iv % 6000) / 100;
  iv = Math.floor(iv / 6000);
  const min = iv % 60;
  iv = Math.floor(iv / 60);
  const hr = iv % 24;
  iv = Math.floor(iv / 24);
  const s = `${iv.toFixed(0)}d${String(hr).padStart(2, '0')}h${String(min).padStart(2, '0')}m${sec.toFixed(2).padStart(2, '0')}s`;
  const m = /[1-9][\s\S]*/.exec(s);
  return sign + (m ? m[0] : '0.00s');
}
const luaType = (v) => (v === undefined || v === null ? 'nil' : typeof v === 'object' ? 'table' : typeof v);
const SNMP_SCRIPTS = {
  'snmp-sysdescr': {
    rule: (H, P) => pos([161], ['snmp'], ['udp'], ['open', 'open|filtered'])(H, P),
    *action(A, H, P) {
      // snmp.Helper：逾時 5 秒；兩次 get 的 request-id 都是 28428，同一個 socket（沒有關）
      const community = snmpCommunity(A, P), ver = snmpVersion(A);
      const c = yield* A.connect(5000);
      if (!c.sock) return undefined;
      const k = c.sock;
      A.keep(k);
      const get = function* (oid) {
        A.send(k, snmpGetPacket(ver, community, 28428, oid));
        const x = yield* A.recvBytes(k, 1);
        return x.ok ? snmpFetch(A, x.data) : null;
      };
      let r = yield* get('1.3.6.1.2.1.1.1.0');
      if (!r) return undefined;
      A.setPortState('open');
      const result = r[0] ? r[0].val : undefined;
      r = yield* get('1.3.6.1.2.1.1.3.0');
      if (!r) return typeof result === 'string' ? { str: result } : undefined;
      const up = r[0] ? r[0].val : undefined;
      if (up === undefined || up === false) return undefined;
      if (typeof up !== 'number') throw luaErr('datetime.lua:174', `attempt to compare ${luaType(up)} with number`);
      if (typeof result !== 'string' && typeof result !== 'number') throw scriptErr('snmp-sysdescr.nse:65', `attempt to concatenate a ${luaType(result)} value (local 'result')`);
      return { str: `${result}\n  System uptime: ${fmtTicks(up)} (${up} timeticks)` };
    },
  },
  // snmp-interfaces：walk IF-MIB 的 ifEntry 與 IP-MIB 的 ipAddrTable，照 build_results 印每個介面；詳細等級 0（-sC）只印 up 的、不印 Status
  'snmp-interfaces': {
    rule: (H, P) => pos([161], ['snmp'], ['udp'], ['open', 'open|filtered'])(H, P),
    *action(A, H, P) {
      const w = yield* snmpWalk(A, P, '1.3.6.1.2.1.2.2.1', ['ip']);
      if (!w.status || !w.tbl.length) return undefined;
      A.debug(1, `SNMP walk of IF-MIB returned ${w.tbl.length} lines`);
      const tbl = w.tbl, val = (oid) => snmpValueOf(tbl, oid), len = (v) => (typeof v === 'string' ? v.length : typeof v === 'number' ? String(v).length : null);
      const ifIdx = /^1.3.6.1.2.1.2.2.1.1\./, col = (oid, c) => oid.replace(ifIdx, '1.3.6.1.2.1.2.2.1.' + c + '.');
      const list = [], ifs = new Map();
      // process_interfaces
      for (const v of tbl) {
        if (!ifIdx.test(v.oid)) continue;
        const it = { index: val(v.oid) };
        let x = val(col(v.oid, 2));
        if (x !== undefined && x !== false && len(x) > 0) it.descr = x;
        x = val(col(v.oid, 3));
        if (x !== undefined && x !== false) it.type = IANA_IF[x] || 'Unknown';
        x = val(col(v.oid, 5));
        if (x !== undefined && x !== false) it.speed = x >= 1e9 ? `${cFix(x / 1e9, 0)} Gbps` : x >= 1e6 ? `${cFix(x / 1e6, 0)} Mbps` : `${cFix(x / 1e3, 0)} Kbps`;
        x = val(col(v.oid, 6));
        if (x !== undefined && x !== false && len(x) > 0) {
          const m = String(x);
          it.phys = m.length !== 6 ? 'Unknown' : `${[...m].map((c) => (c.charCodeAt(0) & 255).toString(16).padStart(2, '0')).join(':')} (${MAC_VENDOR.get(toHex(m.slice(0, 3)).toUpperCase()) || 'Unknown'})`;
        }
        x = val(col(v.oid, 8));
        if (x === 1) it.status = 'up'; else if (x === 2) it.status = 'down';
        const traffic = (n) => (n >= 1e9 ? `${cFix(n / 1e9, 2)} Gb` : n >= 1e6 ? `${cFix(n / 1e6, 2)} Mb` : `${cFix(n / 1e3, 2)} Kb`);
        x = val(col(v.oid, 10));
        if (x !== undefined && x !== false) it.received = traffic(x);
        x = val(col(v.oid, 16));
        if (x !== undefined && x !== false) it.sent = traffic(x);
        ifs.set(it.index, it);
        list.push(it.index);
      }
      // process_ips：status 是 false 也照樣跑（拿到的是空的表）
      const ip = yield* w.walk('1.3.6.1.2.1.4.20');
      if (!ip.status || ip.tbl.length) {
        const ipIdx = /^1.3.6.1.2.1.4.20.1.2./;
        for (const v of ip.tbl) {
          if (!ipIdx.test(v.oid)) continue;
          const index = snmpValueOf(ip.tbl, v.oid);
          if (index === undefined || index === false) continue;
          const it = ifs.get(index);
          if (!it) { A.debug(1, `Unknown interface index ${luaS(index)}`); continue; }
          const a = snmpValueOf(ip.tbl, v.oid.replace(ipIdx, '1.3.6.1.2.1.4.20.1.1.'));
          if (a !== undefined && a !== false) it.ip = a;
          const m = snmpValueOf(ip.tbl, v.oid.replace(ipIdx, '1.3.6.1.2.1.4.20.1.3.'));
          if (m !== undefined && m !== false) it.mask = m;
        }
      }
      // build_results
      const out = [];
      for (const index of list) {
        const it = ifs.get(index), item = [];
        item.name = it.descr != null ? it.descr : `Interface ${index}`;
        if (it.ip != null && it.mask != null) item.push(`IP address: ${it.ip}  Netmask: ${it.mask}`);
        if (it.phys != null) item.push(`MAC address: ${it.phys}`);
        if (it.type != null && it.speed != null) item.push(`Type: ${it.type}  Speed: ${it.speed}`);
        if (A.verbose > 0 && it.status != null) item.push(`Status: ${it.status}`);
        if (it.sent != null && it.received != null) item.push(`Traffic stats: ${it.sent} sent, ${it.received} received`);
        if (A.verbose > 0 || it.status === 'up') out.push(item);
      }
      const str = formatOutput(A.debugging, true, out);
      A.setPortState('open');
      return str == null ? undefined : { str };
    },
  },
  // snmp-netstat：walk tcpConnState 與 udpLocalAddress，兩個都有東西才印；OID 後面的數字拆成本機與對方的位址、埠（UDP 沒有對方：*:*）
  'snmp-netstat': {
    rule: (H, P) => pos([161], ['snmp'], ['udp'], ['open', 'open|filtered'])(H, P),
    *action(A, H, P) {
      const TCP = '1.3.6.1.2.1.6.13.1.1', UDP = '1.3.6.1.2.1.7.5.1.1';
      const w = yield* snmpWalk(A, P, TCP, [UDP]);
      if (!w.status) return undefined;
      const u = yield* w.walk(UDP);
      if (!u.status) return undefined;
      if (!w.tbl.length || !u.tbl.length) return undefined;
      // process_answer：Lua 的樣式（base_oid 裡的點是任何字元，正規表示式的點也是）
      const answer = (tbl, base) => tbl.map((v) => {
        const g = (re) => { const x = new RegExp('^' + base + re).exec(v.oid); return x ? x.slice(1).join('.') : null; };
        const D = '\\.\\d+', N = '\\.(\\d+)';
        const lip = g(N + N + N + N) ?? '', lport = g(D.repeat(4) + N), fip = g(D.repeat(5) + N + N + N + N) ?? '*:*', fport = g(D.repeat(9) + N);
        return { left: lport != null ? lip + ':' + lport : lip, right: fport != null ? fip + ':' + fport : fip };
      });
      // format_output：string.format('%-4s %s', prefix, string.format('%-20s %s', left, right))
      const fmt = (tbl, prefix) => tbl.map((v) => prefix.padEnd(4) + ' ' + v.left.padEnd(20) + ' ' + v.right);
      const out = [...fmt(answer(w.tbl, TCP), 'TCP'), ...fmt(answer(u.tbl, UDP), 'UDP')];
      A.setPortState('open');
      const str = formatOutput(A.debugging, true, out);
      return str == null ? undefined : { str };
    },
  },
  // snmp-win32-services：LanManager MIB 的 svSvcName（只有 Windows 的 SNMP 服務有），值照字母排
  'snmp-win32-services': {
    rule: (H, P) => pos([161], ['snmp'], ['udp'], ['open', 'open|filtered'])(H, P),
    *action(A, H, P) {
      const w = yield* snmpWalk(A, P, '1.3.6.1.4.1.77.1.2.3.1.1');
      if (!w.status || !w.tbl.length) return undefined;
      const out = luaSort(w.tbl.map((v) => v.value), 'snmp-win32-services.nse:59');
      A.setPortState('open');
      return { tab: out };
    },
  },
  // snmp-win32-shares：LanManager MIB 的 svShareName 與 svSharePath
  'snmp-win32-shares': {
    rule: (H, P) => pos([161], ['snmp'], ['udp'], ['open', 'open|filtered'])(H, P),
    *action(A, H, P) {
      const w = yield* snmpWalk(A, P, '1.3.6.1.4.1.77.1.2.27');
      if (!w.status || !w.tbl.length) return undefined;
      const name = '1.3.6.1.4.1.77.1.2.27.1.1', path = '1.3.6.1.4.1.77.1.2.27.1.2', out = new Map();
      for (const v of w.tbl) {
        if (!new RegExp('^' + name).test(v.oid)) continue;
        const p = snmpValueOf(w.tbl, v.oid.replace(new RegExp('^' + name), path));
        if (p === undefined) out.delete(String(v.value)); else out.set(String(v.value), p);
      }
      A.setPortState('open');
      return { tab: out };
    },
  },
  // snmp-win32-software：HOST-RESOURCES-MIB 的 hrSWInstalledName 與 hrSWInstalledDate（DateAndTime 的前 7 個位元組），照名稱排
  'snmp-win32-software': {
    rule: (H, P) => pos([161], ['snmp'], ['udp'], ['open', 'open|filtered'])(H, P),
    *action(A, H, P) {
      const w = yield* snmpWalk(A, P, '1.3.6.1.2.1.25.6.3.1');
      if (!w.status || !w.tbl.length) return undefined;
      const nm = '^1.3.6.1.2.1.25.6.3.1.2', dt = '1.3.6.1.2.1.25.6.3.1.5', items = [];
      for (const v of w.tbl) {
        if (!new RegExp(nm).test(v.oid)) continue;
        const d = snmpValueOf(w.tbl, v.oid.replace(new RegExp(nm), dt));
        if (typeof d !== 'string') throw luaErr('snmp-win32-software.nse:70', `bad argument #2 to 'unpack' (string expected, got ${luaType(d)})`);
        if (d.length < 7) throw luaErr('snmp-win32-software.nse:70', "bad argument #2 to 'unpack' (data string too short)");
        const b = (i) => d.charCodeAt(i) & 255, two = (n) => String(n).padStart(2, '0');
        const date = `${(b(0) << 8) | b(1)}-${two(b(2))}-${two(b(3))}T${two(b(4))}:${two(b(5))}:${two(b(6))}`;
        items.push({ name: v.value, date });
      }
      items.sort((a, b) => { if (typeof a.name !== typeof b.name) throw luaErr('snmp-win32-software.nse:84', `attempt to compare ${luaType(a.name)} with ${luaType(b.name)}`); return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; });
      A.setPortState('open');
      return { tab: items.map((x) => new Tostr(new Map([['name', x.name], ['install_date', x.date]]), `${x.name}; ${x.date}`)) };
    },
  },
  // snmp-win32-users：LanManager MIB 的 svUserName，照字母排
  'snmp-win32-users': {
    rule: (H, P) => pos([161], ['snmp'], ['udp'], ['open', 'open|filtered'])(H, P),
    *action(A, H, P) {
      const w = yield* snmpWalk(A, P, '1.3.6.1.4.1.77.1.2.25');
      if (!w.status) return undefined;
      const out = luaSort(w.tbl.map((v) => v.value), 'snmp-win32-users.nse:58');
      if (!out.length) return undefined;
      A.setPortState('open');
      return { tab: out };
    },
  },
  // snmp-hh3c-logins：先走 H3C 舊的（2011.10.2.12.1.1.1），沒有再走 HH3C 新的（25506.2.12.1.1.1）；同一個 socket、同一個 request-id
  'snmp-hh3c-logins': {
    rule: (H, P) => pos([161], ['snmp'], ['udp'], ['open', 'open|filtered'])(H, P),
    *action(A, H, P) {
      let w = yield* snmpWalk(A, P, '1.3.6.1.4.1.2011.10.2.12.1.1.1', ['new']);
      let tbl = w.tbl;
      if (!w.status || !tbl.length) {
        const n = yield* w.walk('1.3.6.1.4.1.25506.2.12.1.1.1');
        if (!n.status || !n.tbl.length) return undefined;
        tbl = n.tbl;
      }
      A.setPortState('open');
      const oN = '^1.3.6.1.4.1.2011.10.2.12.1.1.1.1', oP = '1.3.6.1.4.1.2011.10.2.12.1.1.1.2', oL = '1.3.6.1.4.1.2011.10.2.12.1.1.1.4';
      const nN = '^1.3.6.1.4.1.25506.2.12.1.1.1.1', nP = '1.3.6.1.4.1.25506.2.12.1.1.1.2';
      const users = [];
      for (const v of tbl) {
        if (!new RegExp(oN).test(v.oid)) continue;
        let pw = snmpValueOf(tbl, v.oid.replace(new RegExp(oN), oP));
        if (pw === undefined || (typeof pw === 'string' && !pw.length)) pw = snmpValueOf(tbl, v.oid.replace(new RegExp(nN), nP));
        // 原始碼的 level：新的 OID 算出來了，查的還是舊的那個
        const level = snmpValueOf(tbl, v.oid.replace(new RegExp(oN), oL));
        const u = new Map([['username', v.value]]);
        if (pw !== undefined) u.set('password', pw);
        if (level !== undefined) u.set('level', level);
        users.push(u);
      }
      return { tab: new Map([['users', users]]) };
    },
  },
  // snmp-processes：HOST-RESOURCES-MIB 的 hrSWRunTable，每個 PID 一個表（Name、Path、Params）
  'snmp-processes': {
    rule: (H, P) => pos([161], ['snmp'], ['udp'], ['open', 'open|filtered'])(H, P),
    *action(A, H, P) {
      const w = yield* snmpWalk(A, P, '1.3.6.1.2.1.25.4.2');
      if (!w.status || !w.tbl.length) return undefined;
      const pid = '^1.3.6.1.2.1.25.4.2.1.1', out = new Map();
      const at = (v, col) => snmpValueOf(w.tbl, v.oid.replace(new RegExp(pid), '1.3.6.1.2.1.25.4.2.1.' + col));
      for (const v of w.tbl) {
        if (!new RegExp(pid).test(v.oid)) continue;
        const item = new Map(), name = at(v, 2), path = at(v, 4), params = at(v, 5);
        if (name !== undefined && name !== false) item.set('Name', name);
        if (path !== undefined && path !== false && String(path).length > 0) item.set('Path', path);
        if (params !== undefined && params !== false && String(params).length > 0) item.set('Params', params);
        out.set(String(v.value), item);
      }
      A.setPortState('open');
      return { tab: out };
    },
  },
};
Object.assign(SCRIPTS, SNMP_SCRIPTS);

// ───────────────────────── SMB（netbios.lua、smb.lua、smbauth.lua、smb2.lua） ─────────────────────────
const smbLe16 = (n) => chr(n & 255, (n >> 8) & 255);
const smbLe32 = (n) => chr(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
const smbU16 = (s, i) => (s.charCodeAt(i) & 255) | ((s.charCodeAt(i + 1) & 255) << 8);
const smbU32 = (s, i) => (smbU16(s, i) + smbU16(s, i + 2) * 65536) >>> 0;
const smbU64 = (s, i) => BigInt(smbU32(s, i)) + (BigInt(smbU32(s, i + 4)) << 32n);
const nbU16 = (s, i) => ((s.charCodeAt(i) & 255) << 8) | (s.charCodeAt(i + 1) & 255);
/** netbios.name_encode：補到 16 個字元（"*" 補 0，其他補空白）、string.upper（只有 a – z），每個位元組拆成兩個字母（加 0x41），前面一個位元組的長度 32 */
function nbEncode(A, name) {
  A.debug(3, `Encoding name '${name}'`);
  let n = name.length >= 16 ? name.slice(0, 16) : name + (name === '*' ? '\0' : ' ').repeat(16 - name.length);
  n = n.replace(/[a-z]/g, (c) => c.toUpperCase());
  const enc = ' ' + [...n].map((c) => chr(((c.charCodeAt(0) & 0xf0) >> 4) + 0x41, (c.charCodeAt(0) & 0x0f) + 0x41)).join('');
  A.debug(3, `=> '${enc}'`);
  return enc;
}
/**
 * netbios.do_nbstat：給 IP 字串的（smb.lua）結果記在 nmap.registry.netbios[IP]；給主機的（nbstat）記在 host.registry.netbios，
 * 那時候 nmap.registry 已經有這個 IP 的表就直接拿來用（同一個表）。記過了直接用。NBSTAT 查詢（交易代號 0x1337、名稱 "*"）送到 UDP 137，
 * 等 1 秒（set_timeout(1000)、receive_bytes(1)）；逾時的 socket 沒有關。回應的交易代號、答案數、旗標、名稱、類別、種類都要對
 */
function* nbStat(A, who) {
  const enc = nbEncode(A, '*');
  let reg;
  if (typeof who === 'string') {
    A.debug(3, `Performing nbstat on host '${who}'`);
    const nbr = (A.registry.netbios ||= {});
    reg = (nbr[who] ||= {});
  } else {
    A.debug(3, `Performing nbstat on host '${who.ip}'`);
    if (who.registry.netbios == null && A.registry.netbios && A.registry.netbios[who.ip]) who.registry.netbios = A.registry.netbios[who.ip];
    reg = (who.registry.netbios ||= {});
  }
  if (reg.nbstat_names) { A.debug(3, ' |_ [using cached value]'); return { ok: true, names: reg.nbstat_names, stats: reg.nbstat_statistics }; }
  const q = be16s(0x1337) + be16s(0) + be16s(1) + be16s(0) + be16s(0) + be16s(0) + enc + '\0' + be16s(0x21) + be16s(1);
  const c = yield* A.sockTo(137, 30000, 'udp');
  if (!c.sock) return { ok: false, err: c.err };
  const k = c.sock;
  A.send(k, q);
  A.setTimeout(k, 1000);
  const x = yield* A.recvBytes(k, 1);
  if (!x.ok) { A.keep(k); return { ok: false, err: x.err }; }
  A.close(k);
  const r = x.data;
  const need = (p, n, line) => { if (p + n > r.length) throw luaErr(`netbios.lua:${line}`, "bad argument #2 to 'unpack' (data string too short)"); };
  need(0, 12, 356);
  const fl = nbU16(r, 2);
  if (nbU16(r, 0) !== 0x1337) return { ok: false, err: `Invalid transaction ID returned: 0x${nbU16(r, 0).toString(16).padStart(4, '0')}` };
  if (nbU16(r, 6) !== 1) return { ok: false, err: 'Server returned an invalid number of answers' };
  if (!(fl & 0x8000)) return { ok: false, err: "Server's flags didn't indicate a response" };
  if (fl & 7) return { ok: false, err: `Server returned a NetBIOS error: 0x${(fl & 7).toString(16).padStart(2, '0')}` };
  const z = r.indexOf('\0', 12);
  if (z < 0) throw luaErr('netbios.lua:373', "bad argument #2 to 'unpack' (unfinished string for format 'z')");
  let p = z + 1;
  need(p, 8, 373);
  const rrName = r.slice(12, z), type = nbU16(r, p), cls = nbU16(r, p + 2);
  p += 8;
  if (rrName !== enc) return { ok: false, err: 'Server returned incorrect name' };
  if (cls !== 1) return { ok: false, err: 'Server returned incorrect class' };
  if (type !== 0x21) return { ok: false, err: 'Server returned incorrect query type' };
  need(p, 3, 386);
  let rrlen = nbU16(r, p);
  const count = r.charCodeAt(p + 2) & 255, names = [];
  p += 3;
  for (let i = 0; i < count; i++) {
    need(p, 18, 394);
    names.push({ name: r.slice(p, p + 15).replace(/ *$/, ''), suffix: r.charCodeAt(p + 15) & 255, flags: nbU16(r, p + 16) });
    p += 18;
    rrlen -= 18;
  }
  if (rrlen > 0) rrlen -= 1;
  if (rrlen < 0) throw luaErr('netbios.lua:409', "invalid format option '-'");
  need(p, rrlen, 409);
  reg.nbstat_names = names;
  reg.nbstat_statistics = r.slice(p, p + rrlen);
  return { ok: true, names, stats: reg.nbstat_statistics };
}
/** netbios.get_server_name：第一個類型 0x20（檔案伺服器）的名稱；沒有的話還是成功、名稱是 nil */
function* nbServerName(A, ip) {
  const r = yield* nbStat(A, ip);
  if (!r.ok) return r;
  const n = r.names.find((x) => x.suffix === 0x20);
  return { ok: true, name: n ? n.name : undefined };
}
/** smbauth.init_account：這台主機第一次才做；有 smbuser 卻沒有密碼或雜湊，-d 印一行 */
function smbInitAccount(A, H) {
  if (H.registry.smbaccounts) return;
  H.registry.smbaccounts = [];
  const user = A.rawArg('smbusername') ?? A.rawArg('smbuser');
  if (user == null) return;
  if ((A.rawArg('smbpassword') ?? A.rawArg('smbpass')) == null && A.rawArg('smbhash') == null) A.debug(1, 'SMB: Either smbpass, smbpassword, or smbhash have to be passed as script arguments to use an account');
}
/**
 * smb.start_netbios（139 埠）：要先送 NetBIOS 的 Session Request。名稱照順序試：udp/137 問到的伺服器名稱、*SMBSERVER、DNS 名稱的每一段（大寫）；
 * 每個名稱連一次（逾時 10 秒），回 0x82（Positive Session Response）才算
 */
function* smbStartNetbios(A, H, port) {
  const names = [];
  const r = yield* nbServerName(A, H.ip);
  if (r.ok && r.name != null) names.push(r.name);
  names.push('*SMBSERVER');
  if (H.name) { const parts = H.name.split('.'); for (let i = 1; i <= parts.length; i++) names.push(parts.slice(0, i).join('.').replace(/[a-z]/g, (c) => c.toUpperCase())); }
  for (const name of names) {
    A.debug(1, `SMB: Trying to start NetBIOS session with name = '${name}'`);
    const req = chr(0x81, 0) + be16s(0x44) + nbEncode(A, name) + '\0' + nbEncode(A, 'NMAP') + '\0';
    A.debug(3, `SMB: Connecting to ${H.ip}`);
    const c = yield* A.sockTo(port, 10000);
    if (!c.sock) return { ok: false, err: `SMB: Failed to connect: ${c.err}` };
    A.debug(3, `SMB: Sending NetBIOS session request with name ${name}`);
    A.send(c.sock, req);
    A.debug(3, 'SMB: Receiving NetBIOS session response');
    const x = yield* A.recvBuf(c.sock, (b) => (b.length >= 4 ? 4 : null));
    if (!x.ok) { A.close(c.sock); return { ok: false, err: `SMB: Failed to close socket: ${x.err}` }; }
    if ((x.data.charCodeAt(0) & 255) === 0x82) { A.debug(3, `SMB: Successfully established NetBIOS session with server name ${name}`); return { ok: true, sock: c.sock }; }
    A.debug(1, 'SMB: Session request failed, trying next name');
    A.close(c.sock);
  }
  A.debug(1, 'SMB: None of the NetBIOS names worked!');
  return { ok: false, err: "SMB: Couldn't find a NetBIOS name that works for the server. Sorry!" };
}
/**
 * smb.start：pid 是 math.random(32766) + 1；NetBIOS 名稱在「Netbios lookup mutex」裡問（這台主機問到過就用 host.registry 的）；
 * 445 直接連（smb.lua 的 TIMEOUT 10 秒），139 走 start_netbios。失敗的時候 err 是給腳本的訊息
 */
function* smbStart(A, H) {
  const port = smbPort(H);
  const st = { uid: 0, tid: 0, mid: 1, pid: A.random(32766) + 1, ip: H.ip, sequence: -1, extended_security: A.rawArg('smbbasic') == null, sock: null, start_time: 0 };
  yield* A.lock('Netbios lookup mutex');
  if (H.registry.netbios_name == null) {
    const r = yield* nbServerName(A, H.ip);
    if (r.ok && r.name != null) { H.registry.netbios_name = r.name; st.name = r.name; }
  } else {
    A.debug(2, 'SMB: Resolved netbios name from cache');
    st.name = H.registry.netbios_name;
  }
  A.unlock('Netbios lookup mutex');
  A.debug(2, `SMB: Starting SMB session for ${H.name} (${H.ip})`);
  smbInitAccount(A, H);
  st.port = port;
  if (port !== 139) {
    const c = yield* A.sockTo(port, 10000);
    if (!c.sock) return { ok: false, err: `SMB: Failed to connect to host: ${c.err}` };
    st.sock = c.sock;
    return { ok: true, st };
  }
  const n = yield* smbStartNetbios(A, H, port);
  if (!n.ok) return n;
  st.sock = n.sock;
  return { ok: true, st };
}
/** smb.stop：沒有 tree / session，只關 socket */
function smbStop(A, st) {
  A.debug(2, 'SMB: Closing socket');
  if (st.sock) A.close(st.sock);
}
const SMB2_DIALECT_NAMES = { 0x0202: '2:0:2', 0x0210: '2:1:0', 0x0300: '3:0:0', 0x0302: '3:0:2', 0x0311: '3:1:1' };
/**
 * smb2.negotiate_v2：五個方言（2.0.2 – 3.1.1），SecurityMode 是 signing enabled、Capabilities 0、ClientGuid 與簽章都是「1234567890123456」。
 * 3.1.1 的兩個 negotiate context：ENCRYPTION（AES-128-GCM、AES-128-CCM），PREAUTH 的資料前面多接了上一個 context 的資料（原始碼就是這樣），
 * salt 是 16 個 0 位元組加上 I16 的 1。smb2_read 先收 4 個位元組的長度再收那麼多；收不到的時候錯誤訊息被當成標頭，變成「invalid SMBv2 packet」
 */
function* smb2Negotiate(A, st) {
  const hdr = '\xfeSMB' + smbLe16(64) + smbLe16(0) + smbLe32(0) + smbLe16(0) + smbLe16(0) + smbLe32(0) + smbLe32(0) + '\0'.repeat(8) + smbLe32(0) + smbLe32(0) + '\0'.repeat(8) + '1234567890123456';
  const dialects = [0x0202, 0x0210, 0x0300, 0x0302, 0x0311];
  let data = smbLe16(36) + smbLe16(dialects.length) + smbLe16(1) + smbLe16(0) + smbLe32(0) + '1234567890123456';
  let total = hdr.length + data.length + dialects.length * 2;
  const pad = '\0'.repeat((8 - (total % 8)) % 8);
  total += pad.length;
  data += smbLe32(total + 8) + smbLe16(2) + smbLe16(0);
  for (const d of dialects) data += smbLe16(d);
  data += pad;
  let ctx = smbLe16(2) + smbLe16(2) + smbLe16(1);
  data += smbLe16(2) + smbLe16(ctx.length) + smbLe32(0) + ctx;
  total = hdr.length + data.length;
  data += '\0'.repeat((8 - (total % 8)) % 8);
  ctx += smbLe16(1) + smbLe16(0x20) + smbLe16(1) + '\0'.repeat(16) + '\x01' + '\0'.repeat(15);
  data += smbLe16(1) + smbLe16(ctx.length) + smbLe32(0) + ctx;
  // smb2_send：>s4 包起來，送失敗最多試 5 次
  const out = be32s(hdr.length + data.length) + hdr + data;
  let attempts = 5, sent;
  do {
    attempts--;
    A.debug(3, `SMB: Sending SMB packet (len: ${out.length}, attempts remaining: ${attempts})`);
    if (!st.sock) throw luaErr('smb2.lua:155', "attempt to index a nil value (field 'socket')");
    sent = A.send(st.sock, out);
  } while (!sent && attempts !== 0);
  if (attempts === 0) A.debug(1, 'SMB: Sending packet failed after 5 tries! Giving up.');
  if (!sent) return { ok: false, err: 'ERROR' };
  // smb2_read
  A.debug(3, 'SMB2: Receiving SMB2 packet');
  A.setTimeout(st.sock, 10000);
  let header, body;
  const x = yield* A.recvBuf(st.sock, (b) => (b.length >= 4 ? 4 : null));
  if (!x.ok) header = `SMB2: Failed to receive bytes: ${x.err}`;
  else {
    const len = be32u(x.data, 0) & 0xffffff;
    const y = yield* A.recvBuf(st.sock, (b) => (b.length >= len ? len : null));
    if (!y.ok) header = `SMB2: Failed to receive bytes after 5 attempts: ${y.err}`;
    else {
      const result = x.data + y.data;
      if (5 + 64 > result.length) {
        A.debug(2, `SMB2: SMB2 packet too small. Size needed to be at least '69' but we got '${result.length}' bytes`);
        header = 'SMB2: ERROR: Header packet too small.';
      } else {
        header = result.slice(4, 68);
        body = result.slice(68);
        A.debug(3, `SMB2: smb2_read() received ${result.length} bytes`);
      }
    }
  }
  if (header.length < 12) throw luaErr('smb2.lua:341', "bad argument #2 to 'unpack' (data string too short)");
  if (header.slice(0, 4) !== '\xfeSMB' || smbU16(header, 4) !== 64) return { ok: false, err: 'SMB: Server returned an invalid SMBv2 packet' };
  const status = smbU32(header, 8);
  A.debug(2, `SMB2_COM_NEGOTIATE returned status '${status}'`);
  if (status !== 0) { A.debug(2, 'SMB2_COM_NEGOTIATE command failed: Dialect not supported.'); return { ok: false, err: 'SMB2: Dialect is not supported. Exiting.' }; }
  if (body.length < 56) return { ok: false, err: 'SMB2: ERROR: Server returned less data than it was supposed to (one or more fields are missing)' };
  st.security_mode = smbU16(body, 2);
  st.dialect = smbU16(body, 4);
  if (smbU16(body, 0) !== 65) return { ok: false, err: 'Server returned an unknown structure size in SMB2 NEGOTIATE response' };
  // FILETIME（1601 年起的 100 奈秒）換成 Unix 時間
  const t = smbU64(body, 40), s0 = smbU64(body, 48);
  st.time = Number(t / 10000000n) - 11644473600;
  st.date = new Date(st.time * 1000).toISOString().slice(0, 19);
  if (s0 !== 0n) { st.start_time = Number(s0 / 10000000n) - 11644473600; st.start_date = new Date(st.start_time * 1000).toISOString().slice(0, 19); }
  else st.start_date = 'N/A';
  return { ok: true, dialect: st.dialect };
}
/**
 * smb.smb_encode_header（SMB1）：旗標 0x18（CANONICAL、CASELESS），flags2 是 32BIT_STATUS、EXECUTE_ONLY_READS、IS_LONG_NAME、KNOWS_LONG_NAMES，
 * smbsign 不是 disable 再加 SECURITY_SIGNATURE，extended_security 再加 EXTENDED_SECURITY；pid_high、簽章都是 0
 */
function smb1Header(A, st, cmd) {
  let f2 = 0x4000 | 0x2000 | 0x0040 | 0x0001;
  if (A.rawArg('smbsign') !== 'disable') f2 |= 0x0004;
  if (st.extended_security) f2 |= 0x0800;
  return '\xffSMB' + chr(cmd) + smbLe32(0) + chr(0x18) + smbLe16(f2) + smbLe16(0) + '\0'.repeat(8) + smbLe16(0) + smbLe16(st.tid) + smbLe16(st.pid) + smbLe16(st.uid) + smbLe16(st.mid);
}
/** smb.smb_send：WordCount、參數、ByteCount、資料；message_sign 沒有 mac_key 不簽（sequence 照樣加一） */
function smb1Send(A, st, header, params, data) {
  const body = header + chr(params.length / 2) + params + smbLe16(data.length) + data;
  st.sequence++;
  A.debug(3, 'SMB: Not signing message (missing mac_key)');
  const out = be32s(body.length) + body;
  A.debug(3, `SMB: Sending SMB packet (len: ${out.length})`);
  const ok = A.send(st.sock, out);
  if (!ok) A.debug(1, 'SMB: Sending packet failed.');
  return ok;
}
/** smb.smb_read：先收 4 個位元組的長度再收那麼多；message_check_signature 沒有 mac_key 不檢查；標頭 32 個位元組、WordCount、參數、ByteCount、資料 */
function* smb1Read(A, st) {
  A.debug(3, 'SMB: Receiving SMB packet');
  A.setTimeout(st.sock, 10000);
  const x = yield* A.recvBuf(st.sock, (b) => (b.length >= 4 ? 4 : null));
  if (!x.ok) return { ok: false, err: `SMB: Failed to receive bytes: ${x.err}` };
  const len = be32u(x.data, 0) & 0xffffff;
  const y = yield* A.recvBuf(st.sock, (b) => (b.length >= len ? len : null));
  if (!y.ok) return { ok: false, err: `SMB: Failed to receive bytes: ${y.err}` };
  const r = x.data + y.data, length = len + 4;
  st.sequence++;
  A.debug(3, 'SMB: Not signing message (missing mac_key)');
  if (r.length - 4 < 33) return { ok: false, err: 'SMB: ERROR: Server returned less data than needed for header' };
  const header = r.slice(4, 36), plen = r.charCodeAt(36) & 255;
  let p = 37;
  if (length - p < plen * 2) return { ok: false, err: 'SMB: ERROR: parameter_length greater than response length' };
  const params = r.slice(p, p + plen * 2);
  p += plen * 2;
  if (p + 2 > r.length) throw luaErr('smb.lua:893', "bad argument #2 to 'unpack' (data string too short)");
  const dlen = smbU16(r, p);
  p += 2;
  if (length - p < dlen) return { ok: false, err: 'SMB: ERROR: data_length greater than response length' };
  A.debug(3, `SMB: Received ${r.length} bytes`);
  return { ok: true, header, params, data: r.slice(p, p + dlen) };
}
/**
 * smb.negotiate_v1：只送「NT LM 0.12」一個方言。回應的參數不夠 23 個位元組（Samba 4.19 沒有 SMB1，回 WordCount 1 的 DialectIndex 0xFFFF）
 * 就是「aborting [9]」，這一步在看方言之前
 */
function* smb1Negotiate(A, st) {
  const header = smb1Header(A, st, 0x72), data = '\x02NT LM 0.12\0\x02\0';
  A.debug(2, 'SMB: Sending SMB_COM_NEGOTIATE');
  if (!smb1Send(A, st, header, '', data)) return { ok: false, err: 'ERROR' };
  const r = yield* smb1Read(A, st);
  if (!r.ok) return r;
  if (r.header.length < 32) return { ok: false, err: 'SMB: ERROR: Server returned less data than it was supposed to (one or more fields are missing); aborting [8]' };
  if (r.header.slice(0, 4) === '\xfeSMB') return { ok: false, err: "SMB: Server returned a SMBv2 packet, don't know how to handle" };
  if (!(smbU16(r.header, 10) & 0x0800)) st.extended_security = false;
  if (r.params.length < 23) return { ok: false, err: 'SMB: ERROR: Server returned less data than it was supposed to (one or more fields are missing); aborting [9]' };
  st.dialect = smbU16(r.params, 0);
  if (st.dialect !== 0) {
    A.debug(2, `Server negotiated an unknown protocol (#${st.dialect}) -- aborting`);
    return { ok: false, err: `Server negotiated an unknown protocol (#${st.dialect}) -- aborting` };
  }
  // 遊戲裡沒有開 SMB1 的伺服器：談成之後的 SESSION_SETUP（start_session）這個模擬沒有做
  return { ok: false, smb1: true };
}
const SMB_SCRIPTS = {
  // nbstat：do_nbstat 叫四次（原始碼就是這樣，後面三次用快取）；名稱、使用者（類型 0x03、不是伺服器名稱的）、統計資料前 6 個位元組的 MAC（全是 0 就是 <unknown>）。
  // 回的是 tostring 過的字串（沒有結構化的輸出）：-v 加上名稱，-vv 再加上統計資料（每行從 i 取到 i+16，17 個位元組）
  // nbns-interfaces：netbios.get_server_name（Node Status 裡第一個類型 0x20 的名稱），再用 netbios.nbquery 問這個名稱（dns.query 送到 UDP 137，NB、RD 設著），RDATA 每 6 個位元組一個 IP
  'nbns-interfaces': {
    rule: (H, P) => !String(H.ip).includes(':') && pnum([137], ['udp'])(H, P),
    *action(A, H) {
      const st = yield* nbStat(A, H);
      const nm = st.ok ? st.names.find((n) => n.suffix === 0x20) : null;
      if (!nm) return A.debugging > 0 ? { str: formatOutput(A.debugging, false, 'Failed to get NetBIOS server name of the target') } : undefined;
      const r = yield* A.dnsQuery(nbEncode(A, nm.name).slice(1), { port: 137, retPkt: true, dtype: 0x20, id: A.random(0xffff) });
      if (!r.ok) return A.debugging > 0 ? { str: formatOutput(A.debugging, false, 'Failed to get remote network interfaces') } : undefined;
      const a = r.pkt.answers[0];
      if (!a) throw luaErr('netbios.lua:452', "attempt to index a nil value (field '?')");
      const ips = [];
      for (let i = 0; i < a.data.length; i += 6) ips.push([...a.data.slice(i + 2, i + 6)].map((c) => c.charCodeAt(0) & 255).join('.'));
      return { tab: new Map([['hostname', nm.name], ['interfaces', ips]]) };
    },
  },
  'nbstat': {
    hostrule: (H) => pstate(H, 135, 'tcp') === 'open' || pstate(H, 139, 'tcp') === 'open' || pstate(H, 445, 'tcp') === 'open' || ['open', 'open|filtered'].includes(pstate(H, 137, 'udp')),
    *action(A, H) {
      let r;
      for (let i = 0; i < 4; i++) r = yield* nbStat(A, H);
      if (!r.ok) { const str = formatOutput(A.debugging, false, String(r.err)); return str == null ? undefined : { str }; }
      const names = r.names, stats = r.stats;
      const pick = (f) => { const n = names.find(f); return n ? n.name : undefined; };
      const server = pick((x) => x.suffix === 0x20), ws = pick((x) => x.suffix === 0x00 && !(x.flags & 0x8000)), user = pick((x) => x.suffix === 0x03 && x.name !== server);
      let mac = { address: '<unknown>', manuf: 'unknown' };
      if (stats.length >= 6) {
        mac = { address: [...stats.slice(0, 6)].map((c) => (c.charCodeAt(0) & 255).toString(16).padStart(2, '0')).join(':'), manuf: MAC_VENDOR.get(toHex(stats.slice(0, 3)).toUpperCase()) || 'unknown' };
        H.registry.nbstat = { server_name: server, workstation_name: ws, mac: mac.address };
        if (mac.address === '00:00:00:00:00:00') mac = { address: '<unknown>', manuf: 'unknown' };
      }
      // netbios.flags_to_string
      const flags = (f) => (f & 0x8000 ? '<group>' : '<unique>') + (f & 0x1000 ? '<deregister>' : '') + (f & 0x0800 ? '<conflict>' : '') + (f & 0x0400 ? '<active>' : '') + (f & 0x0200 ? '<permanent>' : '');
      const ret = [`NetBIOS name: ${server ?? ws ?? 'nil'}, NetBIOS user: ${user ?? '<unknown>'}, NetBIOS MAC: ${mac.address} (${mac.manuf})`];
      if (A.verbose >= 1) {
        ret.push('Names:\n  ' + names.map((n) => `${n.name}<${n.suffix.toString(16).padStart(2, '0')}>${' '.repeat(Math.max(0, 17 - n.name.length))}Flags: ${flags(n.flags)}`).join('\n  '));
        if (A.verbose >= 2) {
          const lines = [];
          for (let i = 0; i < stats.length; i += 16) lines.push([...stats.slice(i, i + 17)].map((c) => (c.charCodeAt(0) & 255).toString(16).padStart(2, '0')).join(':'));
          ret.push('Statistics:\n  ' + lines.join('\n  '));
        }
      }
      return { str: ret.join('\n') };
    },
  },
  // smb-os-discovery：smb.get_os 的 start_ex（關掉 extended security、SMB1 的 negotiate 與 session）；失敗的時候 stdnse.format_output(false, …)，只有 -d 才印
  'smb-os-discovery': {
    hostrule: (H) => smbPort(H) != null,
    *action(A, H) {
      const s = yield* smbStart(A, H);
      let err;
      if (!s.ok) err = s.err;
      else {
        const st = s.st;
        st.extended_security = false;
        const r = yield* smb1Negotiate(A, st);
        if (r.smb1) { A.hint('smb-os-discovery：這台伺服器開著 SMB1，SMB1 談成之後的 SESSION_SETUP 這個模擬沒有做'); smbStop(A, st); return undefined; }
        A.debug(1, `Couldn't negotiate a SMBv1 connection:${r.err}`);
        err = `Could not negotiate a connection:${r.err}`;
        smbStop(A, st);
      }
      const str = formatOutput(A.debugging, false, err);
      return str == null ? undefined : { str };
    },
  },
  // smb2-security-mode：簽章的設定是整台伺服器的，只看談成的第一個方言
  'smb2-security-mode': {
    hostrule: (H) => smbPort(H) != null,
    *action(A, H) {
      const s = yield* smbStart(A, H);
      if (!s.ok) return { str: s.err };
      const st = s.st, out = new Map();
      const r = yield* smb2Negotiate(A, st);
      if (r.ok) {
        const en = (st.security_mode & 1) === 1, req = (st.security_mode & 2) === 2;
        const msg = en && req ? 'Message signing enabled and required' : en ? 'Message signing enabled but not required' : !req ? 'Message signing is disabled and not required!' : 'Message signing is disabled!';
        const name = SMB2_DIALECT_NAMES[r.dialect];
        if (name == null) throw luaErr('stdnse.lua:960', 'index is nil');
        out.set(name, [msg]);
      }
      smbStop(A, st);
      if (out.size) return { tab: out };
      A.debug(1, 'No SMB2/SMB3 dialects were accepted.');
      if (A.verbose > 1) return { str: "Couldn't establish a SMBv2 connection." };
      return undefined;
    },
  },
  // smb2-time：NEGOTIATE 回應的 SystemTime 與 ServerStartTime（0 是 N/A）；時間差記到 datetime_skew。smb.start 失敗了照樣 negotiate，也不呼叫 smb.stop
  'smb2-time': {
    hostrule: (H) => smbPort(H) != null,
    *action(A, H) {
      const s = yield* smbStart(A, H);
      const st = s.ok ? s.st : { sock: null, start_time: 0 };
      const r = yield* smb2Negotiate(A, st);
      if (st.sock) A.keep(st.sock);
      if (!r.ok) { A.debug(2, 'Negotiation failed'); return { str: 'Protocol negotiation failed (SMB2)' }; }
      // datetime.record_skew：減掉一半的 srtt
      const srtt = H.h && H.h.to && H.h.to.srtt > 0 ? H.h.to.srtt / 1e6 : 0;
      const adjusted = (st.time - Math.floor(A.unixNow())) - srtt / 2;
      (H.registry.datetime_skew ||= []).push(adjusted);
      A.debug(2, `record_skew: ${luaFloat(adjusted)}`);
      A.debug(2, `SMB2: Date: ${st.date} (${st.time}) Start date:${st.start_date} (${st.start_time})`);
      return { tab: new Map([['date', st.date], ['start_date', st.start_date]]) };
    },
  },
};
Object.assign(SCRIPTS, SMB_SCRIPTS);

// ───────────────────────── clock-skew ─────────────────────────
/**
 * Lua 5.4 的 #t：空表照順序放進這些鍵（ltable.c：雜湊部分滿了才 rehash，computesizes 算陣列部分多大，luaH_getn 找邊界）。
 * 鍵不是從 1 連下去的時候答案要看表格的內部長相，clock-skew 的 #groups 就是這樣
 */
function luaLen(keys) {
  let asize = 0, hsize = 0;
  const arr = new Set(), hash = new Set();
  const inArr = (k) => Number.isInteger(k) && k >= 1 && k <= asize;
  for (const k of keys) {
    if (arr.has(k) || hash.has(k)) continue;
    if (inArr(k)) { arr.add(k); continue; }
    if (hash.size < hsize) { hash.add(k); continue; }
    // rehash：所有的鍵（加上新的）重新分
    const all = [...arr, ...hash, k], ints = all.filter((x) => Number.isInteger(x) && x >= 1 && x <= 2 ** 31);
    let opt = 0, na = 0;
    for (let two = 1; ints.length > Math.floor(two / 2); two *= 2) {
      const a = ints.filter((x) => x <= two).length;
      if (a > Math.floor(two / 2)) { opt = two; na = a; }
    }
    asize = opt; arr.clear(); hash.clear();
    for (const x of all) (inArr(x) ? arr : hash).add(x);
    const hn = all.length - na;
    hsize = hn ? 2 ** Math.ceil(Math.log2(hn)) : 0;
  }
  const has = (k) => arr.has(k) || hash.has(k);
  if (asize > 0 && !arr.has(asize)) {
    if (asize >= 2 && arr.has(asize - 1)) return asize - 1;
    let i = 0, j = asize;
    while (j - i > 1) { const m = Math.floor((i + j) / 2); if (!arr.has(m)) j = m; else i = m; }
    return i;
  }
  if (!has(asize + 1)) return asize;
  // hash_search
  let i, j = asize || 1;
  do { i = j; j *= 2; } while (has(j));
  while (j - i > 1) { const m = Math.floor((i + j) / 2); if (!has(m)) j = m; else i = m; }
  return i;
}
/** math.modf 的整數部分（浮點數：往 0 取整，-0.3 是 -0.0） */
const modfInt = (x) => (x < 0 ? Math.ceil(x) : Math.floor(x));
const CLOCK_SCRIPTS = {
  // clock-skew：其他腳本 record_skew 記在 host.registry.datetime_skew 的時間差（都是浮點數）：formulas.mean_stddev 的平均與標準差（只有一筆標準差是整數 0）、
  // formulas.median（quickselect 取第 ceil(n/2) 小的），都用 math.modf 取整數部分；平均與標準差都是 0、verbosity 又沒有大於 1 就不輸出。
  // 結果一律記在 nmap.registry.clock_skews；postrule 把中位數相差小於兩台 rttvar 的平均的主機分一組，用平均當鍵
  'clock-skew': {
    hostrule: (H) => (H.registry.datetime_skew || []).length > 0,
    postrule: (H, P, S) => !!(S.registry && S.registry.clock_skews && S.registry.clock_skews.length),
    // eslint-disable-next-line require-yield
    *action(A, H) {
      if (A.type === 'postrule') {
        const skews = A.registry.clock_skews, cnt = skews.length, groups = new Map(), keys = [];
        for (let i = 0; i < cnt; i++) {
          const cur = skews[i];
          if (cur.grouped) continue;
          cur.grouped = true;
          const group = [cur.ip], key = cur.mean === 0 ? 0 : cur.mean; // -0.0 當鍵也是整數 0
          groups.set(key, group); keys.push(key);
          for (let j = i + 1; j < cnt; j++) {
            const chk = skews[j];
            if (!chk.grouped && Math.abs(chk.median - cur.median) < (chk.variance + cur.variance) / 2) { chk.grouped = true; group.push(chk.ip); }
          }
        }
        // #groups 是 Lua 的邊界：鍵（平均的秒數）剛好是 1、2… 才會大於 1，所以「Majority」很少出現
        const len = luaLen(keys), out = new Map();
        for (const [mean, group] of groups) {
          if (len > 1 && group.length > Math.floor(cnt / 2)) out.set(fmtDuration(mean), 'Majority of systems scanned');
          else if (group.length > 1) out.set(fmtDuration(mean), group);
        }
        if (!out.size) return undefined;
        // outlib.sorted_by_key：照鍵的字串排
        return { tab: new Map([...out.keys()].sort().map((k) => [k, out.get(k)])) };
      }
      const sk = H.registry.datetime_skew || [], n = sk.length;
      if (n < 1) return undefined;
      let mean = sk[0], sd = 0;
      if (n > 1) {
        let m = sk[0], s = 0;
        for (let i = 1; i < n; i++) { const mp = m; m += (sk[i] - m) / (i + 1); s += (sk[i] - mp) * (sk[i] - m); }
        mean = m; sd = Math.sqrt(s / (n - 1));
      }
      const median = [...sk].sort((a, b) => a - b)[Math.ceil(n / 2) - 1];
      const mT = modfInt(mean), sT = modfInt(sd), dT = modfInt(median);
      // record_stats：stdnse.get_hostname 跟 IP 不一樣的話寫成「IP (名稱)」；variance 是 host.times.rttvar（秒）乘 2
      const name = H.targetname || (H.name !== '' && H.name) || H.ip, rttvar = H.h && H.h.to && H.h.to.rttvar != null ? H.h.to.rttvar : -1;
      (A.registry.clock_skews ||= []).push({ ip: name === H.ip ? H.ip : `${H.ip} (${name})`, mean: mT, stddev: sT, median: dT, variance: (rttvar / 1e6) * 2 });
      if (mT === 0 && sT === 0 && A.verbose <= 1) return undefined;
      // 一般的 Lua table（XML 照 pairs 的順序）；浮點數 tostring 是「-0.0」這樣，只有一筆的標準差是整數 0
      const tab = { count: String(n), mean: luaFloat(mT), stddev: n === 1 ? '0' : luaFloat(sT), median: luaFloat(dT) };
      return { tab, str: n === 1 ? fmtDuration(mT) : `mean: ${fmtDuration(mT)}, deviation: ${fmtDuration(sT)}, median: ${fmtDuration(dT)}` };
    },
  },
};
Object.assign(SCRIPTS, CLOCK_SCRIPTS);

// ───────────────────────── Microsoft 的 HTTPS 服務（ip-https-discover、sstp-discover） ─────────────────────────
/** oops.lua 的 Oops 物件變成字串：-d 印整串（最上面的先），只有 -v 印最上面那一個，不然是空的 */
const oopsStr = (A, chain) => (A.debugging > 0 ? `The script encountered an error:\n- ${chain.join(':\n- ')}` : A.verbose > 0 ? `The script encountered an error: ${chain[0]}` : '');
// 兩個腳本送的要求：Content-Length 是 2^64 - 1（伺服器不會真的等這麼多），只看回應的第一段
const IPHTTPS_REQ = (t) => `POST /IPHTTPS HTTP/1.1\r\nHost: ${t}\r\nContent-Length: 18446744073709551615\r\n\r\n`;
const SSTP_REQ = (t) => `SSTP_DUPLEX_POST /sra_{BA195980-CD49-458b-9E23-C84EE0ADCD75}/ HTTP/1.1\r\nHost: ${t}\r\nSSTPCORRELATIONID: {5a433238-8781-11e3-b2e4-4e6d617021}\r\nContent-Length: 18446744073709551615\r\n\r\n`;
const MS_HTTPS_SCRIPTS = {
  // ip-https-discover：DirectAccess 的 IP-HTTPS。Host 用 host.targetname，沒有的話用憑證的 commonName（sslcert.getCertificate），拿不到憑證用反查的名稱；
  // 回 200 而且後面有 HTTPAPI/2.0（Windows 的 http.sys）才算。遊戲裡沒有 Windows 的伺服器，一定沒有輸出
  'ip-https-discover': {
    *rule(A, H, P, S) { return shortHttp(P) && (yield* sslRule(A, H, P, S)); },
    *action(A, H, P) {
      let target = H.targetname;
      if (!target) {
        const r = yield* getCertificate(A, H, P);
        if (!r.ok) target = H.name;
        else { target = undefined; for (const [k, v] of r.cert.subject) if (k === 'commonName') target = v; }
      }
      if (!target) return undefined;
      const c = yield* A.tryssl(IPHTTPS_REQ(target), { lines: 4 });
      if (!c.sd) { A.debug(1, `Problem establishing connection: ${oopsStr(A, c.err)}`); return undefined; }
      A.close(c.sd);
      // Lua 的 'HTTP/1.1 200%s.+HTTPAPI/2.0'：. 什麼字元都對得上（包括換行）
      if (/HTTP.1.1 200\s[\s\S]+HTTPAPI.2.0/.test(c.response || '')) return { tab: true, str: 'IP-HTTPS is supported. This indicates that this host supports Microsoft DirectAccess.' };
      return undefined;
    },
  },
  // sstp-discover：Windows RRAS 的 SSTP VPN。Host 是 host.targetname 或 IP；comm.tryssl 的逾時 3 秒（連線 3 秒、等回應 3 + 3 秒）
  'sstp-discover': {
    *rule(A, H, P, S) { return shortHttp(P) && (yield* sslRule(A, H, P, S)); },
    *action(A, H, P) {
      const c = yield* A.tryssl(SSTP_REQ(H.targetname || H.ip), { timeout: 3000, lines: 4 });
      if (!c.sd) { A.debug(1, `Problem establishing connection: ${oopsStr(A, c.err)}`); return undefined; }
      A.close(c.sd);
      if (/HTTP.1.1 200/.test(c.response || '')) return { tab: true, str: 'SSTP is supported.' };
      return undefined;
    },
  },
};
Object.assign(SCRIPTS, MS_HTTPS_SCRIPTS);
/** 這個模擬照著做的腳本（其他的 portrule 對不到遊戲裡的 TCP 埠） */
/** 執行緒的種類 → SCRIPTS 裡規則的名稱（portrule 寫成 rule） */
const RULE_FN = { portrule: 'rule', hostrule: 'hostrule', prerule: 'prerule', postrule: 'postrule' };
/** generator 規則回傳 false：沒有輸出、不印 Finished */
const NO_RULE = Symbol('no-rule');
/** nmap.new_try 的例外（error({errtype = "nmap.new_try", message = …})）：nse_main 當作腳本結束，-d 印 Finished … Reason，沒有輸出 */
class NseTry extends Error {}
/**
 * 選到了、但遊戲裡沒有做的腳本：照原始碼的 portrule / hostrule 寫成判斷式。遊戲裡的服務對不到才可以只載入不跑；
 * 對得上（有人加了新的服務）就記在 S.missing，終端機印提示，不假裝跑過。
 */
// shortport：port_or_service(埠, 服務, 協定 = tcp, 狀態 = open / open|filtered)、portnumber、version_port_or_service（沒有被 Exclude、強度至少 7）
const OF = ['open', 'open|filtered'];
const pos = (ports, svcs, protos = ['tcp'], st = OF) => (H, P) => protos.includes(P.protocol) && st.includes(P.state) && (ports.includes(P.number) || svcs.includes(P.ver.name));
const pnum = (ports, protos = ['tcp'], st = OF) => pos(ports, [], protos, st);
const vpos = (ports, svcs, protos = ['tcp'], st = OF) => (H, P, S) => pos(ports, svcs, protos, st)(H, P) && !S.excluded(P.number, P.protocol) && S.intensity >= 7;
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
/** nmap.get_port_state(host, { number, protocol })：沒掃過是 null */
const pstate = (H, number, protocol) => { const p = H.ports.find((x) => x.number === number && x.protocol === protocol); return p ? p.state : null; };
/** smb.get_port：445 開著、或 139 開著而 137/udp 沒掃或 open / open|filtered */
const smbPort = (H) => (pstate(H, 445, 'tcp') === 'open' ? 445 : pstate(H, 139, 'tcp') === 'open' && [null, 'open', 'open|filtered'].includes(pstate(H, 137, 'udp')) ? 139 : null);
/** 規則裡的 sslcert.isPortSupported(port) or sslcert.getPrepareTLSWithoutReconnect(port)：這個埠有 STARTTLS 的函式（只看有沒有，還沒連） */
const starttls = (P) => !!(portSupported(P) || prepareTlsNr(P));
/** hadoop 那幾個：自己的埠或服務，或「像 HTTP 的服務卻不在常見的 HTTP 埠」 */
const httpOdd = (port, svc) => (H, P) => pos([port], [svc])(H, P) || (P.protocol === 'tcp' && OF.includes(P.state) && HTTP_SVCS.includes(P.ver.name) && !HTTP_PORTS.includes(P.number));
const MISSING_PORT = {
  'afp-serverinfo': pos([548], ['afp']), 'ajp-auth': pos([8009], ['ajp13']), 'ajp-methods': pos([8009], ['ajp13']), 'amqp-info': vpos([5672], ['amqp'], ['tcp'], ['open']),
  'auth-owners': (H, P) => pstate(H, 113, 'tcp') === 'open' && P.protocol === 'tcp' && P.state === 'open',
  'backorifice-info': pos([31337], ['BackOrifice'], ['udp']), 'bitcoinrpc-info': pnum([8332]), 'cassandra-info': pos([9160], ['cassandra']),
  'dicom-ping': pos([104, 2345, 2761, 2762, 4242, 11112], ['dicom'], ['tcp'], ['open']),
  // dns-nsid：TCP 的只有在 UDP 那個沒開的時候才跑
  'dns-service-discovery': pnum([5353], ['udp']), 'epmd-info': pos([4369], ['epmd']), finger: pos([79], ['finger']),
  'freelancer-info': vpos([2302], ['freelancer'], ['udp']),
  'ganglia-info': pos([8649, 8651], ['ganglia']), 'giop-info': pos([2809, 1050, 1049], ['giop'], ['tcp'], ['open']), 'gopher-ls': pos([70], ['gopher']),
  'hddtemp-info': pos([7634], ['hddtemp']),
  'imap-capabilities': pos([143, 993], ['imap', 'imaps']), 'imap-ntlm-info': pos([143, 993], ['imap', 'imaps']),
  'irc-info': pos([6667, 6666, 6664, 6665, 6668, 6669, 6679, 6697, 7000, 8067], ['irc', 'ircs', 'ircs-u', 'ircd', 'irc-serv']),
  'iscsi-info': pnum([3260]),
  'knx-gateway-info': pos([3671], ['efcp'], ['udp']), 'maxdb-info': vpos([7210], ['maxdb']), 'mongodb-databases': pos([27017], ['mongodb', 'mongod']), 'mongodb-info': pos([27017], ['mongodb', 'mongod']),
  // mssql.Helper.GetTargetInstances：規則裡就先做 Helper.Discover（問 1434/udp 的 SSRP、SMB 的具名管道）
  'ms-sql-ntlm-info': () => true,
  'nat-pmp-info': pos([5351], ['nat-pmp'], ['udp']), 'ncp-serverinfo': pos([524], ['ncp']), 'netbus-info': pos([12345], ['netbus']),
  'nntp-ntlm-info': pos([119, 433, 563], ['nntp', 'snews']), 'openflow-info': vpos([6633, 6653], ['openflow']), 'openlookup-info': vpos([5850], ['openlookup']),
  'pop3-capabilities': pos([110, 995], ['pop3', 'pop3s']), 'pop3-ntlm-info': pos([110, 995], ['pop3', 'pop3s']),
  'quake1-info': (H, P, S) => OF.includes(P.state) && P.protocol === 'udp' && ((P.number >= 26000 && P.number <= 26004) || P.ver.name === 'quake') && S.intensity >= 7,
  'quake3-info': vpos(range(27960, 27970), ['quake3'], ['udp']), 'quake3-master-getservers': pos([20110, 20510, 27950, 30710], ['quake3-master'], ['udp']),
  'rmi-dumpregistry': pos([1098, 1099, 1090, 8901, 8902, 8903], ['java-rmi', 'rmiregistry']),
  servicetags: pnum([6481], ['udp']),
  'socks-auth-info': pos([1080, 9050], ['socks', 'socks5', 'tor-socks']), 'socks-open-proxy': pos([1080, 9050], ['socks', 'socks4', 'socks5', 'tor-socks']),

  'ubiquiti-discovery': pos([10001], ['ubiquiti-discovery'], ['udp']), 'upnp-info': pnum([1900], ['udp']),
  'uptime-agent-info': pos([9998], ['uptime-agent']), 'ventrilo-info': vpos([3784], ['ventrilo'], ['tcp', 'udp']), 'vnc-info': pos([5900, 5901, 5902], ['vnc'], ['tcp'], ['open']),
  'wdb-version': vpos([17185], ['wdbrpc'], ['udp']), 'wsdd-discover': pnum([3702], ['udp']),
  'weblogic-t3-info': (H, P, S) => ((P.ver.conf || 0) > 3 && P.ver.product != null ? /WebLogic/.test(P.ver.product) && S.intensity >= 7 : vpos([7001, 7002, 7003], ['http'])(H, P, S)),
  // x11-access：6000–6009 或 X11 開頭的服務，-sV 沒有認出產品（認出了就是 -sV 已經試過）
  'x11-access': (H, P) => ((P.number >= 6000 && P.number <= 6009) || /^X11/.test(P.ver.name || '')) && P.ver.product == null,
  'xmpp-info': vpos([5222, 5269], ['jabber', 'xmpp-client', 'xmpp-server']),
  // version 類（-sV 一定會載入）
  'allseeingeye-info': vpos([1258, 2126, 3123, 12444, 13200, 23196, 26000, 27138, 27244, 27777, 28138], ['allseeingeye'], ['udp']),
  'bacnet-info': vpos([47808], ['bacnet'], ['udp', 'tcp']), 'cccam-version': vpos([10000, 10001, 12000, 12001, 16000, 16001], ['cccam']),
  'db2-das-info': vpos([523], [], ['tcp', 'udp']), 'docker-version': vpos([2375, 2376], ['docker', 'docker-s']), 'drda-info': vpos([50000, 60000, 9090, 1526, 1527], ['drda', 'ibm-db2']),
  'enip-info': vpos([44818], ['EtherNet-IP-2', 'EtherNet/IP-2'], ['tcp', 'udp']), 'fox-info': vpos([1911, 4911], ['niagara-fox']), 'iax2-version': vpos([4569], [], ['udp']),
  'mcafee-epo-agent': (H, P, S) => (P.ver.product != null ? /[eE][pP]olicy Orch|[eE]PO [aA]gent/.test(P.ver.product) && S.intensity >= 7 : P.number === 8081 && P.protocol === 'tcp' && S.intensity >= 7),
  'mqtt-subscribe': vpos([1883, 8883], ['mqtt', 'secure-mqtt']), 'murmur-version': vpos([64738], ['murmur'], ['tcp', 'udp']), 'ndmp-version': vpos([10000], ['ndmp']),
  'netbus-version': vpos([], ['netbus']), 'omron-info': vpos([9600], ['fins'], ['tcp', 'udp']),
  'oracle-tns-version': (H, P, S) => !P.ver.version && vpos([1521, 1522, 1523], ['oracle-tns'])(H, P, S),
  'ovs-agent-version': vpos([8899], []), 'pptp-version': vpos([1723], []), 'rfc868-time': vpos([37], ['time'], ['tcp', 'udp']), 's7-info': vpos([102], ['iso-tsap']),
  'stun-version': vpos([3478], ['stun'], ['udp']), 'teamspeak2-version': vpos([8767], ['teamspeak2'], ['udp']),
};
const MISSING_HOST = {
  // mssql.Helper.GetTargetInstances：hostrule 每台主機都先做一次 Discover
  'ms-sql-info': () => true,
  'p2p-conficker': (H) => smbPort(H) != null, 'smb-security-mode': (H) => smbPort(H) != null,
};
/** prerule：snmp-interfaces 有給 snmp-interfaces.host（或 host）才跑 */
const MISSING_PRE = { 'snmp-interfaces': (S) => argValue(S.args, 'snmp-interfaces.host') !== undefined || argValue(S.args, 'host') !== undefined };
/** 選到的腳本裡，遊戲裡沒有、也沒有寫規則的（不能只載入不跑）：nmap 指令要先說明 */
export const unknownScripts = (ids) => ids.filter((id) => !SCRIPTS[id] && !MISSING_PORT[id] && !MISSING_HOST[id] && !MISSING_PRE[id]);
export const IMPLEMENTED = Object.keys(SCRIPTS);
export { SCRIPTS as NSE_SCRIPTS };

// ───────────────────────── 執行（nse_main.lua 的 run） ─────────────────────────
/**
 * 跑 NSE 的 SCRIPT_SCAN：產生器，yield 下一個事件的時間，結束時回傳 { end }。
 * S = {
 *   net（同 nmap-sv 的；net.io 會被換成這裡的）, start（秒）, intensity, verbose, debugging, excluded(port, proto),
 *   hosts: [{ h（net 用的主機）, ip, targetname, name（反查到的名稱，沒有是 ''）, toSec（逾時，秒）, registry: {},
 *            ports: [{ number, protocol, state, sd（服務偵測的結果，會被改）, scripts: []（腳本的結果放這裡：{ id, tab?, str? }） }] }],
 *   out(t, 文字)（LOG_STDOUT）, begin(t)（Initiating NSE）、finish(t)（Completed NSE）、epoch(t)（秒）、nsock(t, 函式, 訊息)（NSOCK 的紀錄；沒有就不記）、random()、
 *   timedOut(H, t)（--host-timeout 到了沒）、hostStart(H, t)（執行緒要跑了：主機的時鐘在走）、hostDone(H, t)（這台主機的執行緒都結束了）
 * }
 */
export function* nseScan(S) {
  let now = S.start;
  const Q = [];
  let qs = 0, iodSeq = 0, evSerial = 1;
  const at = (t, fn) => { Q.push({ t: Math.max(t, now), s: qs++, fn }); };
  const rnd = S.random || Math.random;
  const L = (fn, msg) => { const tr = S.nsock; if (tr) tr(now, fn, msg); };
  const CB = 'nsock_trace_handler_callback';
  const eid = (type) => (evSerial++ << 3) | type;
  const peer = (k) => `${k.host.ip}:${k.port.number}`;
  // nse_nsock.cc 的 trace：NSE: TCP 本機位址:埠 > 對方:埠 | 動作或資料（--script-trace，--packet-trace 也算）
  const strace = (k, msg, dir) => {
    if (!S.scriptTrace || !k.iod) return;
    const lp = S.net.local ? S.net.local(k.iod) : 0;
    S.out(now, `NSE: ${k.iod.svc.proto === 'udp' ? 'UDP' : 'TCP'} ${k.host.src || '0.0.0.0'}:${lp} ${dir} ${peer(k)} | ${msg}`);
  };
  // Lua 的 table 用 pairs 走的順序跟字串的雜湊有關（Lua 5.4 每次執行的種子不一樣）：這一次執行固定一個順序
  const rank = {};
  const order = (names) => names.map((n) => [n, rank[n] ?? (rank[n] = rnd())]).sort((a, b) => a[1] - b[1]).map((x) => x[0]);

  // ── 網路（nse_nsock.cc） ──
  const check = (k) => {
    const w = k.wait;
    if (!w) return;
    if (k.buf.length >= w.min || (k.buf.length && (k.eof || k.err))) {
      const d = k.buf;
      k.buf = ''; k.wait = null;
      L(CB, `Callback: READ SUCCESS for EID ${w.eid} [${peer(k)}] ${k.eof ? '[EOF]' : ''}(${d.length} bytes)${shown(d)}`);
      strace(k, hexify(d), '<');
      resume(w.th, { ok: true, data: d });
    } else if (k.eof) { k.wait = null; L(CB, `Callback: READ EOF for EID ${w.eid} [${peer(k)}]`); resume(w.th, { ok: false, err: 'EOF' }); }
    else if (k.err) { k.wait = null; L(CB, `Callback: READ ERROR ${errStr(k.err)}for EID ${w.eid} [${peer(k)}]`); resume(w.th, { ok: false, err: 'ERROR' }); }
  };
  S.net.io = {
    at,
    push(iod, ev) {
      const k = iod.sock;
      if (!k || k.dead) return;
      if (ev.d != null) k.buf += ev.d; else if (ev.eof) k.eof = true; else if (ev.err) k.err = ev.err;
      check(k);
    },
  };
  const newSock = (H, P) => ({ host: H, port: P, iod: null, buf: '', eof: false, err: null, dead: false, wait: null, tmo: 0 });
  // close()：還有沒讀的資料就是 RST
  const close = (k) => {
    if (!k.iod || k.dead) return;
    if (k.up) strace(k, 'CLOSE', '>');
    k.dead = true;
    L('nsock_iod_delete', `nsock_iod_delete (IOD #${k.iod.id})`);
    if (k.wait) { L('nevent_delete', `nevent_delete on event #${k.wait.eid} (type READ)`); k.wait = null; }
    S.net.close(k.iod, now, k.buf.length > 0);
  };
  const send = (k, data) => {
    if (k.dead) return false;
    const e = eid(3);
    L('nsock_write', `Write request for ${data.length} bytes to IOD #${k.iod.id} EID ${e} [${peer(k)}]`);
    strace(k, hexify(data), '>');
    S.net.send(k.iod, data, now);
    at(now, () => { if (!k.dead) { L(CB, `Callback: WRITE SUCCESS for EID ${e} [${peer(k)}]`); strace(k, 'SEND', '>'); } });
    return true;
  };
  function opConnect(th, k, ssl, tmoMs) {
    const proto = k.port.protocol === 'udp' ? 'udp' : 'tcp';
    // SNI：nse_nsock.cc 用 host.targetname（ssl-cert 這類會先換成 tls.servername）
    k.iod = { id: ++iodSeq, svc: { host: k.host.h, ip: k.host.ip, port: k.port.number, proto, sni: k.host.targetname || null }, sock: k, lport: k.lport || 0 };
    L('nsock_iod_new2', `nsock_iod_new (IOD #${k.iod.id})`);
    const ce = eid(ssl ? 1 : 0);
    if (ssl) L('nsock_connect_ssl', proto === 'udp' ? `DTLS connection requested to ${peer(k)}/udp (IOD #${k.iod.id}) EID ${ce}` : `SSL connection requested to ${peer(k)}/tcp (IOD #${k.iod.id}) EID ${ce}`);
    else if (proto === 'udp') L('nsock_connect_udp', `UDP connection requested to ${peer(k)} (IOD #${k.iod.id}) EID ${ce}`);
    else L('nsock_connect_tcp', `TCP connection requested to ${peer(k)} (IOD #${k.iod.id}) EID ${ce}`);
    // socket:bind 之後 nsock 建 socket 的時候才 bind（SO_REUSEADDR）；不是真的 root 綁不到保留埠：記一個錯誤，照樣用暫時的埠連
    if (k.lport) {
      L('mksock_bind_addr', `Binding to 0.0.0.0:${k.lport} (IOD #${k.iod.id})`);
      if (!S.realRoot && k.lport < 1024) {
        if (S.nsockErr) S.nsockErr(now, 'mksock_bind_addr', `Bind to 0.0.0.0:${k.lport} failed (IOD #${k.iod.id}): Permission denied (13)`);
        k.iod.lport = 0;
      }
    }
    const r = S.net.connect(k.iod, now, ssl, tmoMs / 1000);
    const late = !r.ok && r.status === 'TIMEOUT' ? true : r.at > now + tmoMs / 1000 + 1e-9;
    at(late ? now + tmoMs / 1000 : r.at, () => {
      const what = ssl ? 'SSL-CONNECT' : 'CONNECT';
      if (late || !r.ok) {
        if (!late && r.sslErr) L('handle_connect_result', `EID ${ce} ${r.sslErr}`);
        L(CB, `Callback: ${what} ${late ? 'TIMEOUT' : r.status} ${late ? '' : errStr(r.errno)}for EID ${ce} [${peer(k)}]`);
        strace(k, 'CONNECT', '>');
        close(k);
        // 腳本拿到的是 nse_nsock.cc 的 status()：nse_status2str（ERROR、TIMEOUT），不是 errno 的說明
        resume(th, { ok: false, err: late ? 'TIMEOUT' : 'ERROR' });
      } else {
        L(CB, `Callback: ${what} SUCCESS for EID ${ce} [${peer(k)}]`);
        k.up = true;
        strace(k, 'CONNECT', '>');
        resume(th, { ok: true });
      }
    });
  }
  // socket:reconnect_ssl（nse_nsock.cc 的 l_reconnect_ssl → nsock_reconnect_ssl）：在連好的 TCP 上做 SSL 的交握，逾時是這個 socket 的逾時；
  // 事件的種類是 SSL-CONNECT，--script-trace 印 SSL RECONNECT。失敗的時候 socket 不會關（腳本自己關）
  function opReconnect(th, k) {
    const e = eid(1);
    L('nsock_reconnect_ssl', `SSL reconnection requested (IOD #${k.iod.id}) EID ${e}`);
    const r = S.net.reconnect(k.iod, now, k.tmo / 1000);
    const late = !r.ok && r.status === 'TIMEOUT' ? true : r.at > now + k.tmo / 1000 + 1e-9;
    at(late ? now + k.tmo / 1000 : r.at, () => {
      if (!late && r.sslErr) L('handle_connect_result', `EID ${e} ${r.sslErr}`);
      L(CB, `Callback: SSL-CONNECT ${late ? 'TIMEOUT' : r.ok ? 'SUCCESS' : r.status} ${late || r.ok ? '' : errStr(r.errno)}for EID ${e} [${peer(k)}]`);
      strace(k, 'SSL RECONNECT', '>');
      if (!late && r.consumed) k.buf = k.buf.slice(r.consumed);
      resume(th, late || !r.ok ? { ok: false, err: late ? 'TIMEOUT' : 'ERROR' } : { ok: true });
    });
  }
  function opRecv(th, k, min) {
    if (k.dead) { at(now, () => resume(th, { ok: false, err: 'EOF' })); return; }
    const w = (k.wait = { th, min: min || 1, eid: eid(2) });
    L('nsock_read', `Read request from IOD #${k.iod.id} [${peer(k)}] (timeout: ${Math.round(k.tmo)}ms) EID ${w.eid}`);
    at(now + k.tmo / 1000, () => { if (k.wait !== w) return; k.wait = null; L(CB, `Callback: READ TIMEOUT for EID ${w.eid} [${peer(k)}]`); resume(th, { ok: false, err: 'TIMEOUT' }); });
    at(now, () => check(k));
  }

  // pcap_receive：等第一個符合過濾條件的封包，或 to（毫秒）到了
  function opPcap(th, pk, tmoMs) {
    const w = (pk.wait = { th, eid: eid(5) });
    L('nsock_pcap_read_packet', `Pcap read request from IOD #${pk.id}  EID ${w.eid}`);
    const fire = (val) => { if (pk.wait !== w) return; pk.wait = null; L(CB, `Callback: READ-PCAP ${val ? 'SUCCESS' : 'TIMEOUT'} for EID ${w.eid} `); resume(th, val); };
    pk.deliver = (val) => fire(val);
    if (pk.got.length) at(now, () => fire(pk.got.shift()));
    at(now + tmoMs / 1000, () => fire(null));
  }

  // ── 腳本的執行緒（Thread） ──
  const threads = new Set();
  let total = 1;
  // --stats-every：nse_main.lua 的主迴圈每一圈先看要不要印（cnse.key_was_pressed），再跑 running 裡的執行緒，然後 loop(50)（nsock 跑滿 50 毫秒）。
  // 遊戲的執行緒在回呼的那一刻就跑；每 50 毫秒算一圈：上一圈之後醒過來的（新開的、被回呼叫醒的）是 running，其他的是 waiting
  const woke = new Set();
  const keyCounts = () => {
    const names = new Map(), add = (th, k) => { const c = names.get(th.id) || [0, 0]; c[k]++; names.set(th.id, c); };
    let nw = 0;
    for (const th of woke) add(th, 0);
    for (const th of threads) if (!woke.has(th)) { nw++; add(th, 1); }
    return { nr: woke.size, nw, total, names };
  };
  // against_name：主機與埠（hostrule 沒有埠，prerule / postrule 什麼都沒有）
  const against = (th) => {
    const H = th.host, P = th.port, ipport = H ? (P ? `${H.ip}:${P.number}` : H.ip) : null;
    const name = H && H.targetname;
    return name && ipport ? ` against ${name} (${ipport})` : name ? ` against ${name}` : ipport ? ` against ${ipport}` : '';
  };
  const thD = (th, text) => { if (S.debugging >= 1) S.out(now, `NSE: ${text.replace('%THREAD_AGAINST', (S.debugging > 1 ? th.info : th.id) + against(th))}`); };
  // Thread:set_output：portrule 的放在埠上、hostrule 的放在主機上（Host script results）、prerule / postrule 的另外收（Pre-scan / Post-scan script results）
  const setOutput = (th, res) => {
    const r = { id: th.id, ...res };
    if (th.type === 'portrule') th.port.scripts.push(r);
    else if (th.type === 'hostrule') th.host.scripts.push(r);
    else (S.results ||= []).push(r);
  };
  // Thread:close：這台主機的執行緒都結束了，計時停下來（主機的結束時間）
  function closeThread(th) {
    if (th.closed) return;
    th.closed = true;
    threads.delete(th);
    for (const n of [...(th.locks || [])]) unlock(th, n); // mutex 的 close handler
    if (th.worker) {
      const p = th.parent;
      if (--p.kids === 0 && p.joining) { p.joining = false; at(now, () => resume(p, undefined)); }
    } else {
      // 腳本沒有關掉的 socket（rpc-grind 的連線）：Lua 的垃圾回收收掉的時候才關
      for (const k of th.socks || []) if (!k.dead) close(k);
    }
    if (th.host && --th.host.live === 0 && S.hostDone) S.hostDone(th.host, now);
    // progress("printStatsIfNecessary")：還沒結束的執行緒占多少
    if (S.progress) S.progress(1 - threads.size / total, now);
  }
  // nmap.mutex：拿得到馬上拿；拿不到的排隊，放開的時候交給排第一個的（nse_restore）
  const mutexes = new Map();
  const tryLock = (th, name) => {
    const m = mutexes.get(name) || mutexes.set(name, { owner: null, q: [] }).get(name);
    if (m.owner && m.owner !== th) return false;
    m.owner = th; (th.locks ||= new Set()).add(name);
    return true;
  };
  function unlock(th, name) {
    const m = mutexes.get(name);
    if (!m || m.owner !== th) return;
    th.locks.delete(name);
    m.owner = null;
    for (let w; (w = m.q.shift());) {
      if (w.closed) continue;
      m.owner = w; (w.locks ||= new Set()).add(name);
      at(now, () => resume(w, undefined));
      break;
    }
  }
  // Thread:resume：第一次跑先跑 portrule，對得上才印 Starting、開始跑 action
  function resume(th, val) {
    if (th.closed) return;
    woke.add(th);
    // 主機逾時了（--host-timeout）：這個執行緒不跑了
    if (th.host && S.timedOut && S.timedOut(th.host, now)) { thD(th, '%THREAD_AGAINST timed out'); closeThread(th); return; }
    // Thread:start_time_out_clock：每次 resume 之前（已經在走就不管）
    if (th.host && S.hostStart) S.hostStart(th.host, now);
    let r;
    try {
      if (!th.gen) {
        // forced（+腳本）：不管規則的結果都跑（腳本要有這一種規則才會有執行緒）
        const rf = SCRIPTS[th.id][RULE_FN[th.type]], forced = th.sc && th.sc.forced;
        if (!forced && rf.constructor && rf.constructor.name === 'GeneratorFunction') {
          // 規則裡也會連線（shortport.ssl 自己去探）：規則在協程裡跑，對得上才印 Starting、開始跑 action
          const A0 = api(th);
          th.gen = (function* () { if (!(yield* rf(A0, th.host, th.port, S))) return NO_RULE; thD(th, 'Starting %THREAD_AGAINST.'); return yield* SCRIPTS[th.id].action(A0, th.host, th.port, S); })();
        } else {
          if (!forced && !rf(th.host, th.port, S)) { closeThread(th); return; }
          thD(th, 'Starting %THREAD_AGAINST.');
          th.gen = SCRIPTS[th.id].action(api(th), th.host, th.port, S);
        }
      }
      r = th.gen.next(val);
    } catch (e) {
      // nmap.new_try 的例外：腳本就此結束（Thread:resume 的 errtype 那一段）
      if (e instanceof NseTry) { thD(th, `Finished %THREAD_AGAINST. Reason: ${e.message}\n`); closeThread(th); return; }
      if (S.debugging > 0) S.out(now, `NSE: ${(S.debugging > 1 ? th.info : th.id) + against(th)} threw an error!\n${String(e && e.stack || e)}\n`);
      else if (!th.worker) setOutput(th, { str: 'ERROR: Script execution failed (use -d to debug)' });
      closeThread(th);
      return;
    }
    if (r.done) {
      if (r.value === NO_RULE) { closeThread(th); return; }
      // 工作執行緒（stdnse.new_thread）：沒有輸出，-d2 也不印 Finished（action_started 沒設）
      if (th.worker) { closeThread(th); return; }
      const res = r.value;
      if (res && (res.tab != null || res.str != null)) setOutput(th, res);
      thD(th, 'Finished %THREAD_AGAINST.');
      closeThread(th);
      return;
    }
    const op = r.value;
    if (op.op === 'connect') opConnect(th, op.sock, op.ssl, op.tmo);
    else if (op.op === 'reconnect') opReconnect(th, op.sock);
    else if (op.op === 'recv') opRecv(th, op.sock, op.min);
    else if (op.op === 'pcap') opPcap(th, op.pk, op.tmo);
    else if (op.op === 'lock') { const m = mutexes.get(op.name); m.q.push(th); }
    // stdnse.sleep
    else if (op.op === 'sleep') at(now + op.sec, () => resume(th, undefined));
    // condvar "wait" 等到工作執行緒都結束
    else if (op.op === 'join') { if (!th.kids) at(now, () => resume(th, undefined)); else th.joining = true; }
  }
  // nmap.set_port_version：把腳本那份複本寫回真正的結果（setServiceProbeResults）
  function setVersion(P, ver, state) {
    const hard = state === 'hardmatched', soft = state === 'softmatched', wrapped = state === 'tcpwrapped';
    const sd = P.sd;
    sd.conf = hard || soft ? 10 : wrapped ? 8 : 3;
    sd.method = hard || soft || wrapped ? 'probed' : 'table';
    sd.name = ver.name || (wrapped ? 'tcpwrapped' : sd.name);
    sd.tunnel = ver.tunnel || 'none';
    const cut = (s, n) => (s == null ? null : [...String(s).slice(0, n)].map((c) => (isPrint(c) ? c : '.')).join(''));
    sd.product = cut(ver.product, 80); sd.version = cut(ver.version, 80); sd.extrainfo = cut(ver.extrainfo, 256);
    sd.hostname = cut(ver.hostname, 80); sd.ostype = cut(ver.ostype, 32); sd.devicetype = cut(ver.devicetype, 32);
    sd.cpe = (ver.cpe || []).map((c) => cut(c, 80));
    sd.fp = hard ? null : ver.fp || null;
  }
  // comm.lua / http.lua：這一個執行緒用的
  function api(th) {
    const H = th.host, P = th.port;
    const connectTmo = () => Math.min(8000, Math.max(1000, H.toSec * (8000 + 6000) / 7)); // stdnse.get_timeout(host)
    // comm.opencon：逾時照 get_timeouts（連線是 opts.connect_timeout 或 opts.timeout，不然 stdnse.get_timeout；等回應是 opts.request_timeout、
    // opts.timeout 或 6 秒，再加上連線的逾時）；有資料就送出、收一次
    // （opts.lines / bytes 只用在 recv_before）。失敗的時候 err 是 oops 的錯誤堆疊（最上面的在前）
    function* opencon(data, proto, o = {}) {
      const k = newSock(H, P);
      const ct = o.connectTimeout ?? o.timeout ?? connectTmo();
      const r = yield { op: 'connect', sock: k, ssl: proto === 'ssl', tmo: ct };
      if (!r.ok) return { sd: null, err: ['Failed to connect', 'Could not connect', r.err] };
      k.tmo = (o.requestTimeout ?? o.timeout ?? 6000) + ct;
      // opts.recv_before：連上先收一次（opts.lines 用 receive_lines、opts.bytes 用 receive_bytes），early_resp；
      // 失敗了還是照樣送 data、再收一次（status 被後面的蓋掉）
      let ok = true, early = null, response = null, err = null;
      if (o.recvBefore) {
        const x = o.lines ? yield* A.recvLines(k, o.lines) : yield { op: 'recv', sock: k, min: o.bytes || 1 };
        ok = x.ok;
        if (x.ok) early = x.data; else early = err = ['read failed', o.lines ? 'receive_lines failed' : o.bytes ? 'receive_bytes failed' : 'receive failed', x.err];
      }
      if (data) {
        send(k, data);
        const x = yield { op: 'recv', sock: k };
        ok = x.ok;
        if (x.ok) { response = x.data; err = null; } else response = err = ['receive failed', x.err];
      } else response = early;
      if (!ok) { close(k); return { sd: null, response, early, err }; }
      return { sd: k, response, early };
    }
    // comm.bestoption：已經知道是 SSL、或很確定不是（信心 > 6）、或常見的 SSL 埠
    const best = () => (P.ver.tunnel === 'ssl' ? ['ssl', 'tcp'] : P.ver.conf > 6 ? ['tcp', 'ssl'] : shortSsl(P) ? ['ssl', 'tcp'] : ['tcp', 'ssl']);
    function* tryssl(data, o = {}) {
      if (data == null && !o.recvBefore) A.debug(1, 'Using comm.tryssl without either first data payload or opts.recv_before.\nImpossible to test the connection for the correct protocol!');
      const [o1, o2] = best();
      let c = yield* opencon(data, o1, o), b = o1;
      if (!c.sd) { c = yield* opencon(data, o2, o); b = o2; }
      // 失敗的時候 oops.raise 只回兩個值：early_resp 沒有了
      return { sd: c.sd, response: c.response, best: c.sd ? b : 'none', early: c.sd ? c.early : null, err: c.sd ? null : [`${b} failed`, ...c.err] };
    }
    // comm.exchange：opts.timeout 的話連線等 timeout、收等 timeout 再加連線的 timeout（get_timeouts）
    function* exchange(data, bytes, o = {}) {
      const k = newSock(H, P);
      const ct = o.timeout ?? connectTmo();
      const r = yield { op: 'connect', sock: k, ssl: false, tmo: ct };
      if (!r.ok) return { ok: false, err: r.err };
      k.tmo = (o.timeout ?? 6000) + ct;
      send(k, data);
      const x = yield { op: 'recv', sock: k, min: bytes };
      close(k);
      return x.ok ? { ok: true, data: x.data } : { ok: false, err: x.err };
    }
    // UDP socket connect、送出、關掉，再用 pcap 收送到本機這個埠的封包（過濾條件 udp and dst host 本機 and dst port 本機的埠）
    function* udpListen(data) {
      const k = newSock(H, P);
      const r = yield { op: 'connect', sock: k, ssl: false, tmo: connectTmo() };
      if (!r.ok) return null;
      const lport = S.net.local ? S.net.local(k.iod) : 0;
      const pk = { id: ++iodSeq, got: [], wait: null, deliver: null };
      k.iod.pcap = (T, d, rport, rhost) => at(T, () => { const v = { d, rport, rhost: typeof rhost === 'number' ? fmtIp(rhost >>> 0) : rhost }; if (pk.deliver && pk.wait) pk.deliver(v); else pk.got.push(v); });
      send(k, data);
      close(k);
      L('nsock_iod_new2', `nsock_iod_new (IOD #${pk.id})`);
      L('nsock_pcap_open', `PCAP requested on device '${H.iface || 'eth0'}' with berkeley filter 'udp and dst host ${H.src} and dst port ${lport}' (promisc=0 snaplen=256 to_ms=200) (IOD #${pk.id})`);
      L('nsock_pcap_open', `PCAP created successfully on device '${H.iface || 'eth0'}' (pcap_desc=${4 + pk.id} bsd_hack=0 to_valid=1 l3_offset=14) (IOD #${pk.id})`);
      const v = yield { op: 'pcap', pk, tmo: connectTmo() };
      L('nsock_iod_delete', `nsock_iod_delete (IOD #${pk.id})`);
      if (!v) A.debug(1, 'Failed to get a response: TIMEOUT');
      return v;
    }
    // ── dns.lua ──
    // dns.query：newPacket 的 ID 是 1、設 RD；nsid 加 OPT（大小 4096、dnssec 的話 DO、一個空的 NSID 選項），只有 dnssec 的話 OPT 只有 DO。
    // UDP 送 sendCount（2）次、每次等 timeout（get_default_timeout：-T0 10 秒、-T1 7 秒、-T2 5 秒，其他 4 秒）；
    // TCP 前面加兩個位元組的長度（'\0' 與 string.char(#data)），一直收到出錯（逾時或對方關掉）為止
    function* dnsQuery(dname, o = {}) {
      const dtype = (typeof o.dtype === 'string' ? DNS_TYPES[o.dtype] : o.dtype) || 1;
      if (o.tries == null) o.tries = 10;
      const cnt = o.sendCount ?? 2, tmo = typeof o.timeout === 'number' ? o.timeout : ({ 0: 10000, 1: 7000, 2: 5000 }[S.timing ?? 3] ?? 4000);
      const port = +(o.port ?? 53), proto = o.proto || 'udp';
      const fq = String(dname || '').split('.').filter(Boolean).map((p) => String.fromCharCode(p.length) + p).join('') + '\0';
      const add = o.nsid ? '\0' + be16s(41) + be16s(4096) + be32s(o.dnssec ? 0x8000 : 0) + be16s(4) + be16s(3) + be16s(0) : o.dnssec ? '\0' + be16s(41) + be16s(4096) + be32s(0x8000) + be16s(0) : '';
      const data = be16s(o.id ?? 1) + be16s(o.flags ?? (o.norecurse ? 0 : 0x0100)) + be16s(1) + be16s(0) + be16s(0) + be16s(add ? 1 : 0) + fq + be16s(dtype) + be16s(o.class || 1) + add;
      let resp = null;
      const k = newSock(H, { number: port, protocol: proto === 'udp' ? 'udp' : 'tcp' });
      const r = yield { op: 'connect', sock: k, ssl: false, tmo };
      if (proto === 'udp') {
        if (r.ok) {
          k.tmo = tmo;
          for (let i = 0; i < cnt && resp == null; i++) { send(k, data); const x = yield { op: 'recv', sock: k }; if (x.ok) resp = x.data; }
          close(k);
        }
      } else {
        if (data.length > 255) throw new Error("bad argument #1 to 'char' (value out of range)");
        let buf = '', got = false;
        if (r.ok) {
          k.tmo = tmo;
          send(k, '\0' + String.fromCharCode(data.length) + data);
          for (;;) { const x = yield { op: 'recv', sock: k, min: 1 }; if (!x.ok) break; got = true; buf += x.data; }
          close(k);
        }
        if (got) resp = buf.slice(2);
      }
      const nm = dname ? ': ' + dname : '.';
      if (resp == null) { A.debug(1, `dns.query() got zero responses attempting to resolve query${nm}`); return { ok: false, err: 'No Answers' }; }
      // processResponse
      const pkt = dnsDecode(resp);
      if (dnsGotAnswer(pkt)) {
        if (o.retPkt) return { ok: true, pkt };
        // findNiceAnswer：腳本只問 TXT（answerFetcher[types.TXT]）
        if (pkt.answers.length > 0) {
          if (dtype !== 16) throw new Error('dns.findNiceAnswer: only TXT is modelled');
          if (!o.retAll) return { ok: true, val: pkt.answers[0].data.slice(1) };
          const all = [];
          for (const v of pkt.answers) if (v.TXT && v.TXT.text) all.push(...v.TXT.text);
          if (!all.length) { A.debug(1, 'dns.answerFetcher found no records of the required type: TXT'); return { ok: false, err: 'No Answers' }; }
          return { ok: true, val: all };
        }
        if (pkt.flags.RC3 && pkt.flags.RC4) return { ok: false, err: 'No Such Name' };
        A.debug(1, 'dns.findNiceAnswer() found zero answers in a response, but got an unexpected flags.replycode');
        return { ok: false, err: 'No Answers' };
      }
      if (!o.noauth) {
        const next = dnsAuthDns(pkt);
        if (next && next.cname) { o.tries -= 1; return yield* dnsQuery(next.cname, o); }
      } else if (o.retPkt) return { ok: true, pkt };
      A.debug(1, `dns.query() failed to resolve the requested query${nm}`);
      return { ok: false, err: 'No Answers' };
    }
    // ── http.lua ──
    // 整個 http 模組共用的腳本參數：http.useragent、http.host
    const UA = () => { const v = argValue(S.args, 'http.useragent'); return typeof v === 'string' ? v : NSE_UA; };
    // get_host_field：轉址之後有 scheme 就看是不是那個 scheme 的預設埠；沒有的話 80 與 443 用預設的配法（shortport.ssl 對得上）就只寫名稱，不然加上埠號
    const hostField = (hn, number, scheme) => {
      const hh = argValue(S.args, 'http.host');
      if (typeof hh === 'string') return hh;
      if (scheme) return number === DEF_PORT[scheme] ? hn : `${hn}:${number}`;
      const sc = { 80: 'http', 443: 'https' }[number];
      if (sc) { const ssl = shortSsl(P); if ((ssl && sc === 'https') || (!ssl && sc === 'http')) return hn; }
      return `${hn}:${number}`;
    };
    // build_request：Connection、Host、User-Agent，Basic 的 auth、content（表格就照 x-www-form-urlencoded 編）與 Content-Length，
    // 再用 table_augment 把 options.header 蓋上去；標頭用 pairs 走，順序是雜湊的順序（同一次執行固定）
    const build = (method, path, o, hn, number) => {
      const hdr = { Connection: 'close', Host: hostField(hn, number, o.scheme), 'User-Agent': UA() };
      if (o.auth && !o.auth.digest && !o.auth.ntlm) hdr.Authorization = 'Basic ' + btoa(`${o.auth.username}:${o.auth.password}`);
      let body = null;
      if (o.content != null && typeof o.content === 'object') {
        body = order(Object.keys(o.content)).map((k) => `${urlEscape(k)}=${urlEscape(String(o.content[k]))}`).join('&');
        hdr['Content-Type'] = 'application/x-www-form-urlencoded';
      } else if (o.content != null) body = String(o.content);
      else if (method === 'POST') body = '';
      if (body != null) hdr['Content-Length'] = String(body.length);
      for (const [k, v] of Object.entries(o.header || {})) hdr[k] = String(v);
      return `${method} ${path} HTTP/1.1\r\n` + order(Object.keys(hdr)).map((n) => `${n}: ${hdr[n]}`).join('\r\n') + '\r\n\r\n' + (body ?? '');
    };
    // next_response：狀態列、標頭（名稱轉小寫，重複的用「, 」接起來；Set-Cookie 另外解成 cookies），內容照 Content-Length、chunked、或讀到對方關掉
    function* readResponse(k, first, method) {
      let buf = first || '';
      const fail = (why) => ({ status: null, statusLine: why, header: {}, rawheader: [], cookies: [], body: null });
      const more = function* () { const x = yield { op: 'recv', sock: k }; if (!x.ok) return false; buf += x.data; return true; };
      let he = -1, sep = 0;
      for (;;) {
        const a = buf.indexOf('\r\n\r\n'), b = buf.indexOf('\n\n');
        if (a >= 0 && (b < 0 || a <= b)) { he = a; sep = 4; break; }
        if (b >= 0) { he = b; sep = 2; break; }
        if (!(yield* more())) return fail('Error in next_response function; EOF');
      }
      const lines = buf.slice(0, he).split(/\r?\n/);
      const statusLine = lines[0], rawStatus = buf.slice(0, buf.indexOf('\n') + 1), sm = /^HTTP\/(\d+\.\d+) +(\d+)(?=[ \r\n]|$)/.exec(statusLine);
      if (!sm) return fail(`Error in next_response function; Error parsing status-line "${statusLine}".`);
      const header = {}, cookies = [];
      for (const l of lines.slice(1)) {
        const m = /^([^:\s]+):\s*(.*)$/.exec(l);
        if (!m) continue;
        const n = m[1].toLowerCase(), v = m[2].replace(/[ \t]+/g, ' ').trim();
        header[n] = header[n] != null ? `${header[n]}, ${v}` : v;
        if (n === 'set-cookie') { const c = parseSetCookie(v); if (c) cookies.push(c); }
      }
      const status = Number(sm[2]), r = { status, version: sm[1], statusLine: rawStatus, header, rawheader: lines.slice(1), cookies, body: '' };
      let body = buf.slice(he + sep);
      if (method === 'HEAD' || (status >= 100 && status < 200) || status === 204 || status === 304) return r;
      if (/chunked/i.test(header['transfer-encoding'] || '')) {
        while (!/(?:^|\n)0\r?\n\r?\n/.test(body) && (yield* more())) body = buf.slice(he + sep);
        let out = '', i = 0;
        for (;;) {
          const e = body.indexOf('\n', i);
          if (e < 0) break;
          const n = parseInt(body.slice(i, e), 16);
          if (!(n > 0)) break;
          out += body.slice(e + 1, e + 1 + n); i = e + 1 + n + 2;
        }
        r.body = out;
        return r;
      }
      if (header['content-length'] != null) {
        const n = Number(header['content-length']);
        while (body.length < n) { if (!(yield* more())) return fail('Error in next_response function; EOF'); body = buf.slice(he + sep); }
        r.body = body.slice(0, n);
        return r;
      }
      while (yield* more()) body = buf.slice(he + sep);
      r.body = buf.slice(he + sep);
      return r;
    }
    const httpErr = (why) => { A.debug(2, `HTTP response error: ${why}`); return { status: null, statusLine: why, header: {}, rawheader: [], cookies: [], body: null }; };
    // request / do_connect：轉址到 http 或 https 之後用 opencon 指定協定，不然 comm.tryssl（照 bestoption 先試一種、不行換另一種）
    function* generic(method, path, o = {}, hn = hostnameOf(H)) {
      if (P.protocol !== 'tcp') { A.debug(1, `http.request() supports the TCP protocol only, your request to ${H.ip} cannot be completed.`); return httpErr('Unsupported protocol.'); }
      const data = build(method, path, o, hn, P.number);
      let c, ssl;
      if (o.scheme === 'https' || o.scheme === 'http') { c = yield* opencon(data, o.scheme === 'https' ? 'ssl' : 'tcp'); ssl = o.scheme === 'https'; }
      else { c = yield* tryssl(data); ssl = c.best === 'ssl'; }
      if (!c.sd) { A.debug(1, 'http.request socket error: Failed to connect'); return httpErr('Error creating socket.'); }
      const r = yield* readResponse(c.sd, c.response, method);
      close(c.sd);
      if (r.status == null) return httpErr(r.statusLine);
      r.ssl = ssl;
      return r;
    }
    // 快取（lookup_cache / insert_cache）：鍵是「主機名稱:埠:路徑」，整次執行、所有腳本共用；同一個鍵同時只有一個執行緒在問（nmap.mutex），
    // 其他的等它問完拿複本。方法不一樣、bypass_cache 就重新問；沒有狀態碼、206、401 不存
    const cache = (S.httpCache ||= new Map());
    function* lookupCache(method, hn, number, path, o) {
      const key = `${hn}:${number}:${path}`, mu = `http-cache ${key}`;
      if (!tryLock(th, mu)) yield { op: 'lock', name: mu };
      const rec = cache.get(key), st = { key, mu, method, noCache: !!o.no_cache, noBody: !!o.no_cache_body, old: rec };
      if (o.bypass_cache || !rec || rec.method !== method) return { resp: null, st };
      unlock(th, mu);
      return { resp: structuredClone(rec.result), st: null };
    }
    const cacheable = (r) => r.status != null && r.status !== 206 && r.status !== 401 && !r.truncated;
    function insertCache(st, r) {
      if (!r || st.noCache || !cacheable(r)) { if (st.old) cache.set(st.key, st.old); else cache.delete(st.key); }
      else { const result = structuredClone(r); if (st.noBody) result.body = ''; cache.set(st.key, { result, method: st.method }); }
      unlock(th, st.mu);
    }
    // redirect_ok 的五條規則：網址裡沒有帳號密碼、同一台（用 IP 掃的要一模一樣，不然同一個網域）、同一個埠、scheme 和服務對得上、真的換了地方；最多 5 次
    const domainOf = (h) => { const m = /\..+\..+/.exec(String(h)); return (m ? m[0] : String(h)).toLowerCase(); };
    const redirectOk = (opt) => {
      if (opt === false) return () => false;
      if (typeof opt === 'function') return opt();
      let counter = typeof opt === 'number' ? opt : 5;
      return (u) => {
        if (counter === 0) return false;
        counter -= 1;
        if (u.userinfo != null) return false;
        const hn = hostnameOf(H);
        if (hn === H.ip ? u.host !== hn : domainOf(hn) !== domainOf(u.host)) return false;
        const up = u.port ?? DEF_PORT[u.scheme];
        if (up != null && up !== P.number) return false;
        if (u.scheme && u.port == null && u.scheme !== P.ver.name) return false;
        if (u.path == null) return false;
        if (u.path === '/' && u.host === (H.targetname || H.ip)) return false;
        return true;
      };
    };
    // parse_redirect：30[01237] 而且有 Location；相對的網址補上主機名稱，埠照 scheme 的預設、不然是這個埠；路徑照「原來要求的路徑」換成絕對的
    const parseRedirect = (path, r) => {
      if (!/^30[01237]$/.test(String(r.status)) || !r.header.location) return null;
      const u = urlParse(r.header.location);
      if (u.host == null) u.host = hostnameOf(H);
      u.port = u.port ?? DEF_PORT[u.scheme] ?? P.number;
      u.path = absPath(path, u.path);
      if (u.query != null) u.path += `?${u.query}`;
      return u;
    };
    // http.get：先查快取、沒有才真的問；轉址每一次都記到 location（不管有沒有跟過去），跟過去的時候 options.scheme 換成新網址的
    function* fetch(method, path, o = {}, host = null) {
      const ok = redirectOk(o.redirect_ok);
      let r, loc = null, hn = host ?? hostnameOf(H), p = path;
      for (;;) {
        const c = yield* lookupCache(method, hn, P.number, p, o);
        r = c.resp;
        if (!r) { r = yield* generic(method, p, o, hn); insertCache(c.st, r); }
        const u = parseRedirect(path, r);
        if (!u) break;
        o.scheme = u.scheme || o.scheme;
        (loc ||= []).push(r.header.location);
        if (!ok(u)) break;
        hn = u.host; p = u.path;
      }
      r.location = loc;
      return r;
    }
    // http.post(host, port, path, options, ignored, postdata)：不查快取
    const get = (path, o, host) => fetch('GET', path, o, host), head = (path, o, host) => fetch('HEAD', path, o, host);
    const post = (path, o, data, host) => generic('POST', path, { ...(o || {}), content: data }, host ?? hostnameOf(H));
    // http.pipeline_go：一個一個問（真的是同一條 keep-alive 連線一次送好幾個）
    function* pipeline(reqs) {
      const out = [];
      for (const q of reqs) out.push(yield* generic(q.method || 'GET', q.path, q.options || {}));
      return out;
    }
    const statusStr = (d) => (d.statusLine == null ? (d.status != null ? String(d.status) : '<unknown status>') : d.statusLine.slice(d.statusLine.indexOf(' ') + 1).replace(/\r?\n/g, ''));
    // http.identify_404：找不到的網址回什麼（結果記在 host.registry，同一台同一個埠只問一次）
    function* identify404() {
      const reg = (H.registry.http404 ||= new Map());
      if (reg.has(P.number)) return reg.get(P.number);
      const keep = (v) => { reg.set(P.number, v); return v; };
      const ts = Math.floor(S.epoch(now));
      const d = yield* get(`/nmaplowercheck${ts}`, (S.http404opts ||= { redirect_ok: false }));
      if (d.status === 404) { A.debug(1, 'HTTP: Host returns proper 404 result.'); return keep([true, 404]); }
      if (d.status === 200) {
        A.debug(1, 'HTTP: Host returns 200 instead of 404.');
        if (!d.body) { A.debug(1, "HTTP: The 200 response didn't contain a body."); return keep([true, 200]); }
        const d2 = yield* get(`/NmapUpperCheck${ts}`), d3 = yield* get(`/Nmap/folder/check${ts}`);
        if (d2.status !== 200) { A.debug(1, `HTTP: HTTP 404 status changed for second request (became ${d2.status ?? -1}).`); return keep([false, `HTTP 404 status changed for second request (became ${d2.status ?? -1}).`]); }
        if (d3.status !== 200) { A.debug(1, `HTTP: HTTP 404 status changed for third request (became ${d3.status ?? -1}).`); return keep([false, `HTTP 404 status changed for third request (became ${d3.status ?? -1}).`]); }
        const c1 = clean404(d.body);
        if (c1 !== clean404(d2.body)) {
          A.debug(1, 'HTTP: Two known 404 pages returned valid and different pages; unable to identify valid response.');
          A.debug(1, "HTTP: If you investigate the server and it's possible to clean up the pages, please post to nmap-dev mailing list.");
          return keep([false, 'Two known 404 pages returned valid and different pages; unable to identify valid response.']);
        }
        if (c1 !== clean404(d3.body)) {
          A.debug(1, 'HTTP: Two known 404 pages returned valid and different pages; unable to identify valid response (happened when checking a folder).');
          A.debug(1, "HTTP: If you investigate the server and it's possible to clean up the pages, please post to nmap-dev mailing list.");
          return keep([false, 'Two known 404 pages returned valid and different pages; unable to identify valid response (happened when checking a folder).']);
        }
        return keep([true, 200, c1]);
      }
      if ([301, 302, 400, 401, 403, 499, 501, 503].includes(d.status)) { A.debug(1, `HTTP: Host returns ${statusStr(d)} instead of 404 File Not Found.`); return keep([true, d.status]); }
      A.debug(1, `Unexpected response returned for 404 check: ${statusStr(d)}`);
      return keep([true, d.status]);
    }
    // ── rpc.lua ──
    const rpcTmo = () => Math.min(10000, Math.max(1000, H.toSec * (10000 + 6000) / 7)); // stdnse.get_timeout(host, 10000)
    const owner = th.worker ? th.parent : th;
    // Comm:Connect：socket 的逾時是 get_timeout(host, 10000)；有 root（nmap.is_privileged）先 bind 一個 math.random(512, 1023) 的保留埠，
    // 連不上換一個再試（最多 10 次；連上或逾時就停）
    function* rpcConnect(prog = 'rpcbind') {
      const tmo = rpcTmo();
      let r = null, k = null;
      for (let i = 0; i < (S.privileged ? 10 : 1); i++) {
        k = newSock(H, P);
        if (S.privileged) k.lport = 512 + Math.floor(rnd() * 512);
        r = yield { op: 'connect', sock: k, ssl: false, tmo };
        if (r.ok || r.err === 'TIMEOUT') break;
      }
      if (!r.ok) return { ok: false, err: `${prog} connect error: ${r.err}` };
      k.tmo = tmo;
      (owner.socks ||= []).push(k);
      return { ok: true, k };
    }
    // Comm:ReceivePacket：UDP 收一個資料包（receive_bytes(1)）；TCP 照記錄標記一段一段收，收到最後一段（最多 400 段）
    function* rpcRecv(k) {
      const more = function* () { const x = yield { op: 'recv', sock: k }; return x.ok ? x.data : null; };
      if (P.protocol === 'udp') { const x = yield { op: 'recv', sock: k }; return x.ok ? { ok: true, data: x.data } : { ok: false, err: x.err }; }
      const fail = { ok: false, err: 'Comm.ReceivePacket: failed to call GetAdditionalBytes' };
      let buf = '', out = '';
      for (let n = 0; n < 400; n++) {
        while (buf.length < 4) { const d = yield* more(); if (d == null) return fail; buf += d; }
        const mark = u32(buf, 0), len = mark & 0x7fffffff;
        while (buf.length < 4 + len) { const d = yield* more(); if (d == null) return fail; buf += d; }
        out += buf.slice(4, 4 + len); buf = buf.slice(4 + len);
        if (mark >= 0x80000000) return { ok: true, data: out + buf };
      }
      return { ok: false, err: 'Aborted after too many retries' };
    }
    // Portmap:Dump：DUMP（程序 4）；v3 / v4 是 rpcb 的清單（netid、uaddr、owner），v2 是 pmap 的（協定號碼、埠）
    function* rpcDump(k, vers) {
      const xid = 1 + Math.floor(rnd() * 1234567890);
      if (!send(k, rpcPacket(P.protocol, xid, 100000, vers, 4))) return { ok: false, err: 'Portmap.Dump: Failed to send data' };
      const r = yield* rpcRecv(k);
      if (!r.ok) return { ok: false, err: 'Portmap.Dump: Failed to read data from socket' };
      const d = r.data, h = rpcHeader(d);
      if (!h) return { ok: false, err: 'Portmap.Dump: Failed to decode RPC header' };
      if (h.type !== 1) return { ok: false, err: 'Portmap.Dump: Packet was not a reply' };
      if (h.state !== 0) return { ok: false, err: RPC_REJECT_MSG[h.denied] ? `Portmap.Dump: RPC call failed: ${RPC_REJECT_MSG[h.denied]}` : `Portmap.Dump: RPC call failed: code ${h.state}` };
      if (h.accept !== 0) return { ok: false, err: RPC_ACCEPT_MSG[h.accept] ? `Portmap.Dump: RPC accepted state: ${RPC_ACCEPT_MSG[h.accept]}` : `Portmap.Dump: RPC accepted state code ${h.accept}` };
      // program_table[程式][協定] = { port（同一個協定最後一筆的）, addr, owner, version（排好的） }
      const T = new Map();
      let p = 24;
      const str = () => { const n = u32(d, p); const s = d.slice(p + 4, p + 4 + n); p += 4 + n + ((4 - (n % 4)) % 4); return s; };
      for (;;) {
        if (p + 4 > d.length) return { ok: false, err: 'Portmap.Dump: Failed to call GetAdditionalBytes' };
        const follows = u32(d, p); p += 4;
        if (follows === 0) break;
        const prog = u32(d, p), v = u32(d, p + 4);
        p += 8;
        let proto, port = null, addr = null, own = null;
        if (vers > 2) {
          proto = str().replace(/\0[\s\S]*$/, ''); addr = str(); own = str();
          if (/^[tu][cd]p6?$/.test(proto)) {
            const m = /^([\s\S]*?)\.(\d+)\.(\d+)$/.exec(addr);
            if (m) { addr = m[1]; port = Number(m[2]) * 256 + Number(m[3]); }
          }
        } else {
          const pr = u32(d, p); port = u32(d, p + 4); p += 8;
          proto = pr === 6 ? 'tcp' : pr === 17 ? 'udp' : pr;
        }
        if (!T.has(prog)) T.set(prog, new Map());
        const byProto = T.get(prog);
        if (!byProto.has(proto)) byProto.set(proto, { port: null, addr: null, owner: null, version: [] });
        const e = byProto.get(proto);
        e.port = port; e.addr = addr; e.owner = own;
        e.version.push(v); e.version.sort((a, b) => a - b);
      }
      H.registry.portmapper = T;
      return { ok: true, table: T };
    }
    // Helper.RpcInfo：mutex("rpc") 鎖著問；這台已經問到的（registry 裡不是空的）直接用。DUMP 用 v4、v3、v2 依序試，同一個埠（這個執行緒的）
    function* rpcInfo() {
      if (!tryLock(th, 'rpc')) yield { op: 'lock', name: 'rpc' };
      const reg = H.registry;
      if (reg.portmapper && reg.portmapper.size) { unlock(th, 'rpc'); return { ok: true, table: reg.portmapper }; }
      reg.portmapper ||= new Map();
      let res = null;
      for (let v = 4; v >= 2; v--) {
        const c = yield* rpcConnect();
        if (!c.ok) { unlock(th, 'rpc'); A.debug(4, `rpc.Helper.RpcInfo: ${c.err}`); return c; }
        res = yield* rpcDump(c.k, v);
        close(c.k);
        if (res.ok) break;
        A.debug(4, `rpc.Helper.RpcInfo: ${res.err}`);
      }
      unlock(th, 'rpc');
      return res;
    }
    // rpc-grind 的 isRPC：-sV 已經認成 rpcbind 就是；不然送一個 rpcbind v2 的 NULL 呼叫，收到東西就把埠設成 open，xid 對、是回應才算
    function* isRpc() {
      if (P.ver.name === 'rpcbind') return true;
      const c = yield* rpcConnect();
      if (!c.ok) { A.debug(1, c.err); return false; }
      const xid = 1 + Math.floor(rnd() * 1234567890);
      if (!send(c.k, rpcPacket(P.protocol, xid, 100000, 2, 0))) { A.debug(1, 'SendPacket(): Socket closed'); return false; }
      const r = yield* rpcRecv(c.k);
      if (!r.ok) { A.debug(1, "isRPC didn't receive response."); return false; }
      A.setPortState('open');
      if (u32(r.data, 0) === xid && u32(r.data, 4) === 1) return true;
      A.debug(1, 'RPC checking function response data is not RPC.');
      return false;
    }
    // ike.send_request：mutex("ike_port_500") 鎖著；socket 的逾時 1000 ms、bind 本機的 500（要真的 root）、connect、送、receive_bytes(1)
    // 回來的不是 Informational（NO-PROPOSAL-CHOSEN 這類）才算成功
    function* ikeSend(packet) {
      if (!tryLock(th, 'ike_port_500')) yield { op: 'lock', name: 'ike_port_500' };
      const k = newSock(H, P);
      k.lport = P.number;
      const r = yield { op: 'connect', sock: k, ssl: false, tmo: 1000 };
      let res = { success: false };
      if (r.ok) {
        k.tmo = 1000;
        send(k, packet);
        const x = yield { op: 'recv', sock: k };
        close(k);
        if (x.ok) res = ikeResponse(A, x.data);
      }
      unlock(th, 'ike_port_500');
      return res;
    }
    const A = {
      // nmap.verbosity()：用名稱選到的腳本多 1
      tryssl, exchange, dnsQuery, identify404, httpGet: get,
      // comm.opencon(host, port, data, opts)：opts.proto、timeout、recv_before、lines、bytes
      opencon: (data, o = {}) => opencon(data, o.proto, o),
      // socket:close；sslcert 的 WrappedSocket（TDS 包起來的）照它自己的 wrap_close
      close: (k) => (k && k.wrap ? k.wrap.close() : close(k)), http: { get, head, generic, post, pipeline, parseRedirect }, udpListen, ikeSend, verbose: S.verbose + ((owner.sc && owner.sc.named) ? 1 : 0), debugging: S.debugging,
      rpcConnect, rpcRecv, rpcInfo, isRpc, proto: P ? P.protocol : null,
      send: (k, d) => (k.wrap ? k.wrap.send(d) : send(k, d)),
      // socket:receive()：收一次（有多少拿多少）
      *receive(k) { return k.wrap ? yield* k.wrap.receive() : yield { op: 'recv', sock: k }; },
      // socket:reconnect_ssl()
      *reconnectSsl(k) { return yield { op: 'reconnect', sock: k }; },
      // socket:set_timeout(毫秒)
      setTimeout: (k, ms) => { k.tmo = ms; },
      // nmap.new_try 的例外
      tryFail: (msg) => new NseTry(msg),
      // math.random(m) / math.random(m, n)
      random: (a, b) => (b == null ? 1 + Math.floor(rnd() * a) : a + Math.floor(rnd() * (b - a + 1))),
      // nmap.get_port_state：這台主機掃過的埠（沒掃到是 null）；version 是一份複本，nmap.set_port_version 才寫回去
      portState: (number, protocol) => {
        const real = H.ports.find((x) => x.number === number && x.protocol === protocol);
        if (!real) return null;
        const sd = real.sd;
        return { real, number, protocol, state: real.state, ver: { name: sd.name, dtype: sd.method, conf: sd.conf, tunnel: sd.tunnel, product: sd.product, version: sd.version, extrainfo: sd.extrainfo,
          hostname: sd.hostname, ostype: sd.ostype, devicetype: sd.devicetype, cpe: [...(sd.cpe || [])], fp: sd.fp } };
      },
      setPortVersion: (np, state) => setVersion(np.real, np.ver, state),
      // stdnse.new_thread：工作執行緒（同一個腳本、主機、埠）；-d2 印 spawning
      newThread: (fn) => {
        const hx = hex(), w = { id: th.id, host: H, port: P, info: `${th.id} W:${hx}`, gen: null, closed: false, worker: true, parent: owner };
        if (S.debugging >= 2) S.out(now, `NSE: ${owner.info} spawning new thread (thread: 0x${hx}).`);
        w.gen = fn(api(w));
        threads.add(w); total++; H.live = (H.live || 0) + 1; owner.kids = (owner.kids || 0) + 1;
        at(now, () => resume(w, undefined));
      },
      // rand.random_string、pairs 走的順序、nmap.set_port_state
      randomString: (n, set) => Array.from({ length: n }, () => set[Math.floor(rnd() * set.length)]).join(''),
      pairs: order,
      setPortState: (st) => { if (P.real.state !== st) { P.real.state = st; if (P.real.setState) P.real.setState(st); } P.state = st; },
      httpPost: (path, body, o) => post(path, o, body),
      setVersion: (state) => setVersion(P.real, P.ver, state),
      // stdnse.debug：[腳本 IP:埠] 訊息（-d2 以上用執行緒的名稱）
      debug: (lv, msg) => { if (S.debugging >= lv) S.out(now, `NSE: [${S.debugging >= 2 ? th.info : th.id}${H ? ' ' + H.ip + (P ? ':' + P.number : '') : ''}] ${msg}`); },
      // stdnse.verbose：[腳本名稱]，-vv 以上再加 IP:埠
      vlog: (lv, msg) => { const v = S.verbose + ((owner.sc && owner.sc.named) ? 1 : 0); if (v >= lv) S.out(now, `NSE: [${th.id}${v >= 2 && H ? ' ' + H.ip + (P ? ':' + P.number : '') : ''}] ${msg}`); },
      // stdnse.get_script_args（--script-args）
      arg: (name) => argValue(S.args, name.includes('.') ? name : `${th.id}.${name}`),
      // nmap.registry.args 的一個鍵（不是 get_script_args）
      rawArg: (name) => (S.args ? S.args.keys.get(name) : undefined),
      // nmap.resolve(名稱, "inet" | "inet6" | "unspec")：resolve_all（getaddrinfo，問系統的 DNS）；回位址的字串陣列，問不到回 null
      resolve: (name, fam = 'unspec') => (S.resolve ? S.resolve(now, name, fam) : null),
      // nmap.registry（整次執行共用：Pre-scanning、每一組主機、Post-scanning）
      registry: (S.registry ||= {}), type: th.type, rbytes: (n) => Array.from({ length: n }, () => String.fromCharCode(Math.floor(rnd() * 256))).join(''),
      // socket:connect 失敗的時候要錯誤訊息（nsock 的狀態：ERROR、TIMEOUT）
      *connect(tmo = 30000) {
        const k = newSock(H, P);
        k.tmo = tmo;
        const r = yield { op: 'connect', sock: k, ssl: false, tmo };
        return r.ok ? { sock: k, err: null } : { sock: null, err: r.err };
      },
      // socket:connect(host, port, "ssl")：nsock 的 SSL 連線；失敗的時候 NSE 回的是 nsock 的狀態（ERROR、TIMEOUT）
      *sslConnect(tmo = 30000) {
        const k = newSock(H, P);
        k.tmo = tmo;
        const r = yield { op: 'connect', sock: k, ssl: true, tmo };
        return r.ok ? { sock: k, err: null } : { sock: null, err: r.err };
      },
      // socket:get_ssl_certificate()：OpenSSL 收到的對方憑證鏈的第一張（nse_ssl_cert.cc 解出來的）
      peerCert: (k) => { const t = k && k.iod && k.iod.c && k.iod.c.tls; return t && t.chain && t.chain[0] ? certInfo(t.chain[0]) : null; },
      // os.time()
      unixNow: () => S.epoch(now),
      // socket:get_info() 的本機埠
      localPort: (k) => (S.net.local && k.iod ? S.net.local(k.iod) : 0),
      // nmap.new_socket() 連到同一台主機的另一個埠（ftp.pasv 的資料連線、smb.lua 的 445 / 139、netbios.lua 的 udp/137）：失敗回 nsock 的狀態
      *sockTo(port, tmo = 30000, proto = 'tcp') {
        const k = newSock(H, { number: port, protocol: proto });
        k.tmo = tmo;
        const r = yield { op: 'connect', sock: k, ssl: false, tmo };
        return r.ok ? { sock: k, err: null } : { sock: null, err: r.err };
      },
      // nmap.new_socket() 與 connect（預設 30 秒）：失敗是 null
      *sock(tmo = 30000) {
        const k = newSock(H, P);
        k.tmo = tmo;
        const r = yield { op: 'connect', sock: k, ssl: false, tmo };
        return r.ok ? k : null;
      },
      // socket:receive_lines(n)：讀到有 n 個換行（回傳讀到的全部）
      *recvLines(k, n = 1) {
        let d = '';
        for (;;) {
          const x = yield { op: 'recv', sock: k };
          if (!x.ok) return d ? { ok: true, data: d } : { ok: false, err: x.err };
          d += x.data;
          if ((d.match(/\n/g) || []).length >= n) return { ok: true, data: d };
        }
      },
      // socket:receive_bytes(n)
      *recvBytes(k, n) {
        // WrappedSocket.receive_bytes：一直 receive 到夠了
        if (k.wrap) { let d = ''; while (d.length < n) { const x = yield* k.wrap.receive(); if (!x.ok) return x; d += x.data; } return { ok: true, data: d }; }
        const x = yield { op: 'recv', sock: k, min: n };
        return x;
      },
      // socket:receive_buf(函式, keep)：函式說到哪裡結束（數字：結束的位置，含分隔；[頭, 尾]：Lua 的 find 回的，keep 是 false 就不含分隔）；
      // 後面多的留在這個 socket 的緩衝區
      *recvBuf(k, fn, keep = true) {
        k.rest ||= '';
        for (;;) {
          const e = fn(k.rest);
          if (Array.isArray(e)) { const d = keep ? k.rest.slice(0, e[1]) : k.rest.slice(0, e[0] - 1); k.rest = k.rest.slice(e[1]); return { ok: true, data: d }; }
          if (e != null) { const d = k.rest.slice(0, e); k.rest = k.rest.slice(e); return { ok: true, data: d }; }
          const x = yield { op: 'recv', sock: k };
          if (!x.ok) return { ok: false, err: x.err };
          k.rest += x.data;
        }
      },
      // 腳本沒有關掉的 socket：Lua 的垃圾回收收掉的時候才關（這裡是執行緒結束的時候）
      keep: (k) => { if (k) (owner.socks ||= []).push(k); },
      // 遊戲裡還沒做的參數：終端機最後印一行提示
      hint: (t) => (S.hints ||= new Set()).add(t),
      // nmap.mutex(物件) "lock" / "done"
      *lock(name) { if (!tryLock(th, name)) yield { op: 'lock', name }; },
      unlock: (name) => unlock(th, name),
      // 函式庫模組層級的變數（同一次執行共用）
      mod: (S.mods ||= {}),
    };
    return A;
  }

  // ── 每個 runlevel（nse_main.lua 的 main：Pre-scanning、Script scanning、Post-scanning） ──
  const chosen = S.scripts || VERSION_SCRIPTS.map((id) => ({ id, forced: false, named: false }));
  const phase = S.phase || 'scan';
  const rl = runlevelsOf(chosen.map((x) => x.id)), nrl = chosen.length ? Math.max(...Object.values(rl)) : 0;
  const hosts = S.hosts || [];
  const vb = S.verbose >= 1 || S.debugging > 0;
  if (phase === 'pre') { if (vb) S.out(now, 'NSE: Script Pre-scanning.'); }
  else if (phase === 'post') { if (vb) S.out(now, 'NSE: Script Post-scanning.'); }
  else if (hosts.length > 1) { if (vb) S.out(now, `NSE: Script scanning ${hosts.length} hosts.`); }
  else if (hosts.length === 1 && vb) S.out(now, `NSE: Script scanning ${hosts[0].ip}.`);
  // tostring(coroutine)：「thread: 0x55…」（堆積上的位址）
  const hex = () => '55' + Array.from({ length: 10 }, () => Math.floor(rnd() * 16).toString(16)).join('');
  for (let level = 1; level <= nrl; level++) {
    if (S.verbose >= 2 || S.debugging > 0) S.out(now, `NSE: Starting runlevel ${level} (of ${nrl}) scan.`);
    S.begin(now);
    now += 0.0004; // 建立執行緒（Lua）
    // Script:new_thread：這一種規則的函式腳本有才建；SCAN 是每台主機先 hostrule、再每個埠（open、open|filtered、unfiltered）的 portrule；埠的資料是建立的時候複製的一份（tcopy）
    const lv = chosen.filter((x) => rl[x.id] === level);
    const list = [];
    const mk = (sc, type, H, P) => ({ id: sc.id, sc, type, host: H || null, port: P || null, info: `${sc.id} M:${hex()}`, gen: null, closed: false });
    if (phase !== 'scan') {
      const fn = phase === 'pre' ? 'prerule' : 'postrule';
      for (const sc of lv) {
        if (SCRIPTS[sc.id] && SCRIPTS[sc.id][fn]) list.push(mk(sc, fn));
        else if (!SCRIPTS[sc.id] && fn === 'prerule' && MISSING_PRE[sc.id] && MISSING_PRE[sc.id](S)) (S.missing ||= []).push({ id: sc.id });
      }
    } else {
      for (const H of hosts) {
        H.scripts ||= [];
        for (const sc of lv) {
          if (SCRIPTS[sc.id] && SCRIPTS[sc.id].hostrule) list.push(mk(sc, 'hostrule', H));
          else if (!SCRIPTS[sc.id] && MISSING_HOST[sc.id] && MISSING_HOST[sc.id](H, S)) (S.missing ||= []).push({ id: sc.id, ip: H.ip });
        }
        for (const real of H.ports) {
          for (const sc of lv) {
            const sd = real.sd;
            const ver = { name: sd.name, dtype: sd.method, conf: sd.conf, tunnel: sd.tunnel, product: sd.product, version: sd.version, extrainfo: sd.extrainfo, hostname: sd.hostname,
              ostype: sd.ostype, devicetype: sd.devicetype, cpe: [...(sd.cpe || [])], fp: sd.fp };
            const P = { number: real.number, protocol: real.protocol, state: real.state, ver, real, scripts: real.scripts };
            if (SCRIPTS[sc.id] && SCRIPTS[sc.id].rule) list.push(mk(sc, 'portrule', H, P));
            // 遊戲裡沒有做的腳本：規則對得上就記下來（印提示，不假裝跑過）
            else if (!SCRIPTS[sc.id] && MISSING_PORT[sc.id] && MISSING_PORT[sc.id](H, P, S)) (S.missing ||= []).push({ id: sc.id, ip: H.ip, port: `${P.number}/${P.protocol}` });
          }
        }
      }
    }
    total = Math.max(1, list.length);
    for (const th of list) { threads.add(th); if (th.host) th.host.live = (th.host.live || 0) + 1; }
    for (const th of list) at(now, () => resume(th, undefined));
    woke.clear();
    let lap = now;
    // 這個 runlevel 的執行緒都結束了就換下一個（還在排隊的逾時不用等）
    while (Q.length && threads.size) {
      let k = 0;
      for (let i = 1; i < Q.length; i++) if (Q[i].t < Q[k].t || (Q[i].t === Q[k].t && Q[i].s < Q[k].s)) k = i;
      const e = Q.splice(k, 1)[0];
      if (e.t > now) {
        // 到下一個事件之前經過的每一圈
        if (S.keyDue) for (; lap < e.t - 1e-9; lap += 0.05) {
          if (S.keyDue(lap)) { now = lap; yield now; S.key(lap, keyCounts); }
          woke.clear();
        }
        now = e.t; yield now;
      }
      e.fn();
    }
    now += 0.0002 + list.length * 0.00005;
    S.finish(now);
  }
  return { end: now };
}
