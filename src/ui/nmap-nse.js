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
/** format_table：表格（陣列或 Map）縮排成多行 */
export function fmtTable(v, ind = '  ') {
  if (v instanceof Tostr) return v.str;
  if (v == null || typeof v !== 'object') return String(v);
  let s = '';
  if (Array.isArray(v)) for (const x of v) s += '\n' + ind + fmtTable(x, ind + '  ');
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
/** 這個模擬照著做的腳本（其他的 portrule 對不到遊戲裡的 TCP 埠） */
/** 執行緒的種類 → SCRIPTS 裡規則的名稱（portrule 寫成 rule） */
const RULE_FN = { portrule: 'rule', hostrule: 'hostrule', prerule: 'prerule', postrule: 'postrule' };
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
/** sslcert 的 STARTTLS 表（SPECIALIZED_PREPARE_TLS 與 WITHOUT_RECONNECT 的鍵一樣，多一個包起來的 ms-sql-s） */
const STARTTLS_SVCS = ['ftp', 'nntp', 'imap', 'ldap', 'lmtp', 'pop3', 'postgresql', 'smtp', 'mysql', 'xmpp', 'vnc', 'ms-sql-s'];
const STARTTLS_PORTS = [21, 119, 143, 389, 110, 5432, 25, 587, 3306, 5222, 5269, 5900];
const starttls = (P) => P.protocol !== 'udp' && P.ver.tunnel !== 'ssl' && (STARTTLS_SVCS.includes(P.ver.name) || STARTTLS_PORTS.includes(P.number));
/** shortport.ssl 有 host 的時候：沒有 -sV（信心 ≤ 3）又沒被 Exclude 的埠會自己送 TLSSessionReq / SSLSessionReq 去探 */
const sslProbe = (H, P, S) => shortSsl(P) || ((P.protocol === 'tcp' || P.protocol === 'sctp') && (P.ver.conf || 0) <= 3 && !S.excluded(P.number, P.protocol));
/** hadoop 那幾個：自己的埠或服務，或「像 HTTP 的服務卻不在常見的 HTTP 埠」 */
const httpOdd = (port, svc) => (H, P) => pos([port], [svc])(H, P) || (P.protocol === 'tcp' && OF.includes(P.state) && HTTP_SVCS.includes(P.ver.name) && !HTTP_PORTS.includes(P.number));
const SNMP = pos([161], ['snmp'], ['udp']);
const HTTP = (H, P) => shortHttp(P);
const MISSING_PORT = {
  'afp-serverinfo': pos([548], ['afp']), 'ajp-auth': pos([8009], ['ajp13']), 'ajp-methods': pos([8009], ['ajp13']), 'amqp-info': vpos([5672], ['amqp'], ['tcp'], ['open']),
  'auth-owners': (H, P) => pstate(H, 113, 'tcp') === 'open' && P.protocol === 'tcp' && P.state === 'open',
  'backorifice-info': pos([31337], ['BackOrifice'], ['udp']), 'bitcoinrpc-info': pnum([8332]), 'cassandra-info': pos([9160], ['cassandra']),
  'dicom-ping': pos([104, 2345, 2761, 2762, 4242, 11112], ['dicom'], ['tcp'], ['open']),
  // dns-nsid：TCP 的只有在 UDP 那個沒開的時候才跑
  'dns-nsid': (H, P) => pos([53], ['domain'], ['tcp', 'udp'])(H, P) && !(P.protocol === 'tcp' && /^open/.test(pstate(H, P.number, 'udp') || '')),
  'dns-recursion': pnum([53], ['udp']), 'dns-service-discovery': pnum([5353], ['udp']), 'epmd-info': pos([4369], ['epmd']), finger: pos([79], ['finger']),
  'flume-master-info': httpOdd(35871, 'flume-master'), 'freelancer-info': vpos([2302], ['freelancer'], ['udp']),
  'ftp-anon': pos([21, 990], ['ftp', 'ftps']), 'ftp-bounce': pos([21, 990], ['ftp', 'ftps']), 'ftp-syst': pos([21, 990], ['ftp', 'ftps']),
  'ganglia-info': pos([8649, 8651], ['ganglia']), 'giop-info': pos([2809, 1050, 1049], ['giop'], ['tcp'], ['open']), 'gopher-ls': pos([70], ['gopher']),
  'hadoop-datanode-info': httpOdd(50075, 'hadoop-datanode'), 'hadoop-jobtracker-info': httpOdd(50030, 'hadoop-jobtracker'), 'hadoop-namenode-info': httpOdd(50070, 'hadoop-namenode'),
  'hadoop-secondary-namenode-info': httpOdd(50090, 'hadoop-secondary-namenode'), 'hadoop-tasktracker-info': httpOdd(50060, 'hadoop-tasktracker'),
  'hbase-master-info': httpOdd(60010, 'hbase-master'), 'hbase-region-info': httpOdd(60030, 'hbase-region'), 'hddtemp-info': pos([7634], ['hddtemp']),
  'http-auth': HTTP, 'http-cookie-flags': HTTP, 'http-cors': HTTP, 'http-favicon': HTTP, 'http-generator': HTTP, 'http-git': HTTP, 'http-ls': HTTP, 'http-methods': HTTP,
  'http-ntlm-info': HTTP, 'http-robots.txt': HTTP, 'http-svn-enum': HTTP, 'http-svn-info': HTTP, 'http-title': HTTP, 'xmlrpc-methods': HTTP,
  'http-cisco-anyconnect': (H, P, S) => sslProbe(H, P, S) && shortHttp(P), 'http-webdav-scan': HTTP,
  'ip-https-discover': (H, P, S) => shortHttp(P) && sslProbe(H, P, S), 'sstp-discover': (H, P, S) => shortHttp(P) && sslProbe(H, P, S),
  'http-open-proxy': pos([8123, 3128, 8000, 8080], ['polipo', 'squid-http', 'http-proxy']),
  'imap-capabilities': pos([143, 993], ['imap', 'imaps']), 'imap-ntlm-info': pos([143, 993], ['imap', 'imaps']),
  'irc-info': pos([6667, 6666, 6664, 6665, 6668, 6669, 6679, 6697, 7000, 8067], ['irc', 'ircs', 'ircs-u', 'ircd', 'irc-serv']),
  'iscsi-info': pnum([3260]),
  'jdwp-info': (H, P, S) => P.ver.name === 'tcpwrapped' && P.protocol === 'tcp' && P.state === 'open' && !S.excluded(P.number, P.protocol),
  'knx-gateway-info': pos([3671], ['efcp'], ['udp']), 'maxdb-info': vpos([7210], ['maxdb']), 'mongodb-databases': pos([27017], ['mongodb', 'mongod']), 'mongodb-info': pos([27017], ['mongodb', 'mongod']),
  // mssql.Helper.GetTargetInstances：規則裡就先做 Helper.Discover（問 1434/udp 的 SSRP、SMB 的具名管道）
  'ms-sql-ntlm-info': () => true,
  'mysql-info': (H, P) => (P.number === 3306 || P.ver.name === 'mysql') && P.protocol === 'tcp' && P.state === 'open' && !/[Uu]nauthorized|[Tt]oo many connection/.test(P.ver.extrainfo || ''),
  'nat-pmp-info': pos([5351], ['nat-pmp'], ['udp']), 'nbns-interfaces': pnum([137], ['udp']), 'ncp-serverinfo': pos([524], ['ncp']), 'netbus-info': pos([12345], ['netbus']),
  'nntp-ntlm-info': pos([119, 433, 563], ['nntp', 'snews']), 'ntp-info': pos([123], ['ntp'], ['udp', 'tcp']), 'openflow-info': vpos([6633, 6653], ['openflow']), 'openlookup-info': vpos([5850], ['openlookup']),
  'pop3-capabilities': pos([110, 995], ['pop3', 'pop3s']), 'pop3-ntlm-info': pos([110, 995], ['pop3', 'pop3s']),
  'quake1-info': (H, P, S) => OF.includes(P.state) && P.protocol === 'udp' && ((P.number >= 26000 && P.number <= 26004) || P.ver.name === 'quake') && S.intensity >= 7,
  'quake3-info': vpos(range(27960, 27970), ['quake3'], ['udp']), 'quake3-master-getservers': pos([20110, 20510, 27950, 30710], ['quake3-master'], ['udp']),
  'rdp-ntlm-info': pos([3389], ['ms-wbt-server']), 'rmi-dumpregistry': pos([1098, 1099, 1090, 8901, 8902, 8903], ['java-rmi', 'rmiregistry']),
  'rtsp-methods': pos([554], ['rtsp'], ['tcp'], ['open']), servicetags: pnum([6481], ['udp']), 'sip-methods': pos([5060], ['sip'], ['tcp', 'udp']),
  'smtp-commands': pos([25, 465, 587], ['smtp', 'smtps', 'submission']), 'smtp-ntlm-info': pos([25, 465, 587], ['smtp', 'smtps', 'submission']),
  'snmp-hh3c-logins': SNMP, 'snmp-interfaces': SNMP, 'snmp-netstat': SNMP, 'snmp-processes': SNMP, 'snmp-sysdescr': SNMP,
  'snmp-win32-services': SNMP, 'snmp-win32-shares': SNMP, 'snmp-win32-software': SNMP, 'snmp-win32-users': SNMP,
  'socks-auth-info': pos([1080, 9050], ['socks', 'socks5', 'tor-socks']), 'socks-open-proxy': pos([1080, 9050], ['socks', 'socks4', 'socks5', 'tor-socks']),

  'ssl-cert': (H, P, S) => sslProbe(H, P, S) || starttls(P), 'ssl-date': (H, P, S) => sslProbe(H, P, S) || starttls(P), sslv2: (H, P, S) => sslProbe(H, P, S) || starttls(P),
  'tls-alpn': (H, P, S) => sslProbe(H, P, S) || starttls(P), 'tls-nextprotoneg': (H, P, S) => sslProbe(H, P, S) || starttls(P), 'ssl-known-key': sslProbe,
  'telnet-ntlm-info': pos([23], ['telnet']), 'ubiquiti-discovery': pos([10001], ['ubiquiti-discovery'], ['udp']), 'upnp-info': pnum([1900], ['udp']),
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
  nbstat: (H) => ['open'].includes(pstate(H, 135, 'tcp')) || pstate(H, 139, 'tcp') === 'open' || pstate(H, 445, 'tcp') === 'open' || OF.includes(pstate(H, 137, 'udp')),
  'p2p-conficker': (H) => smbPort(H) != null, 'smb-os-discovery': (H) => smbPort(H) != null, 'smb-security-mode': (H) => smbPort(H) != null,
  'smb2-security-mode': (H) => smbPort(H) != null, 'smb2-time': (H) => smbPort(H) != null,
  'clock-skew': (H) => (H.registry.datetime_skew || []).length > 0,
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
  const trace = S.nsock || null;
  const L = (fn, msg) => { if (trace) trace(now, fn, msg); };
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
    else if (k.err) { k.wait = null; L(CB, `Callback: READ ERROR ${errStr(k.err)}for EID ${w.eid} [${peer(k)}]`); resume(w.th, { ok: false, err: k.err }); }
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
    k.iod = { id: ++iodSeq, svc: { host: k.host.h, ip: k.host.ip, port: k.port.number, proto }, sock: k, lport: k.lport || 0 };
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
        L(CB, `Callback: ${what} ${late ? 'TIMEOUT' : r.status} ${late ? '' : errStr(r.errno)}for EID ${ce} [${peer(k)}]`);
        strace(k, 'CONNECT', '>');
        close(k);
        resume(th, { ok: false, err: late ? 'TIMEOUT' : r.errno || r.status });
      } else {
        L(CB, `Callback: ${what} SUCCESS for EID ${ce} [${peer(k)}]`);
        k.up = true;
        strace(k, 'CONNECT', '>');
        resume(th, { ok: true });
      }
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
    // 主機逾時了（--host-timeout）：這個執行緒不跑了
    if (th.host && S.timedOut && S.timedOut(th.host, now)) { thD(th, '%THREAD_AGAINST timed out'); closeThread(th); return; }
    // Thread:start_time_out_clock：每次 resume 之前（已經在走就不管）
    if (th.host && S.hostStart) S.hostStart(th.host, now);
    let r;
    try {
      if (!th.gen) {
        // forced（+腳本）：不管規則的結果都跑（腳本要有這一種規則才會有執行緒）
        if (!(th.sc && th.sc.forced) && !SCRIPTS[th.id][RULE_FN[th.type]](th.host, th.port, S)) { closeThread(th); return; }
        thD(th, 'Starting %THREAD_AGAINST.');
        th.gen = SCRIPTS[th.id].action(api(th), th.host, th.port);
      }
      r = th.gen.next(val);
    } catch (e) {
      if (S.debugging > 0) S.out(now, `NSE: ${(S.debugging > 1 ? th.info : th.id) + against(th)} threw an error!\n${String(e && e.stack || e)}\n`);
      else if (!th.worker) setOutput(th, { str: 'ERROR: Script execution failed (use -d to debug)' });
      closeThread(th);
      return;
    }
    if (r.done) {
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
    else if (op.op === 'recv') opRecv(th, op.sock, op.min);
    else if (op.op === 'pcap') opPcap(th, op.pk, op.tmo);
    else if (op.op === 'lock') { const m = mutexes.get(op.name); m.q.push(th); }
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
    const reqTmo = () => 6000 + connectTmo();
    function* opencon(data, proto) {
      const k = newSock(H, P);
      const r = yield { op: 'connect', sock: k, ssl: proto === 'ssl', tmo: connectTmo() };
      if (!r.ok) return { sd: null };
      k.tmo = reqTmo();
      if (data) {
        send(k, data);
        const x = yield { op: 'recv', sock: k };
        if (!x.ok) { close(k); return { sd: null }; }
        return { sd: k, response: x.data };
      }
      return { sd: k, response: null };
    }
    // comm.bestoption：已經知道是 SSL、或很確定不是（信心 > 6）、或常見的 SSL 埠
    const best = () => (P.ver.tunnel === 'ssl' ? ['ssl', 'tcp'] : P.ver.conf > 6 ? ['tcp', 'ssl'] : shortSsl(P) ? ['ssl', 'tcp'] : ['tcp', 'ssl']);
    function* tryssl(data) {
      const [o1, o2] = best();
      let c = yield* opencon(data, o1), b = o1;
      if (!c.sd) { c = yield* opencon(data, o2); b = o2; }
      return { sd: c.sd, response: c.response, best: c.sd ? b : 'none' };
    }
    function* exchange(data, bytes) {
      const k = newSock(H, P);
      const r = yield { op: 'connect', sock: k, ssl: false, tmo: connectTmo() };
      if (!r.ok) return { ok: false, err: r.err };
      k.tmo = reqTmo();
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
    // http.lua 的 get_host_field：80 與 443 用預設的配法就只寫名稱，不然加上埠號
    const hostField = () => {
      const name = hostnameOf(H), scheme = { 80: 'http', 443: 'https' }[P.number];
      if (scheme) { const ssl = shortSsl(P); if ((ssl && scheme === 'https') || (!ssl && scheme === 'http')) return name; }
      return `${name}:${P.number}`;
    };
    // build_request：標頭用 pairs 走，順序是雜湊的順序
    const build = (method, path, body) => {
      const hdr = { Connection: 'close', Host: hostField(), 'User-Agent': NSE_UA };
      if (body != null || method === 'POST') hdr['Content-Length'] = String((body || '').length);
      return `${method} ${path} HTTP/1.1\r\n` + order(Object.keys(hdr)).map((n) => `${n}: ${hdr[n]}`).join('\r\n') + '\r\n\r\n' + (body || '');
    };
    // next_response：狀態列、標頭，內容照 Content-Length、chunked、或讀到對方關掉
    function* readResponse(k, first, method) {
      let buf = first || '';
      const more = function* () { const x = yield { op: 'recv', sock: k }; if (!x.ok) return false; buf += x.data; return true; };
      let he = -1, sep = 0;
      for (;;) {
        const a = buf.indexOf('\r\n\r\n'), b = buf.indexOf('\n\n');
        if (a >= 0 && (b < 0 || a <= b)) { he = a; sep = 4; break; }
        if (b >= 0) { he = b; sep = 2; break; }
        if (!(yield* more())) return { status: null, statusLine: null, header: {}, body: null };
      }
      const lines = buf.slice(0, he).split(/\r?\n/);
      const statusLine = lines[0], sm = /^HTTP\/\d\.\d\s+(\d\d\d)/.exec(statusLine);
      if (!sm) return { status: null, statusLine: null, header: {}, body: null };
      const header = {};
      for (const l of lines.slice(1)) { const m = /^([^:]+):\s*(.*)$/.exec(l); if (m) { const n = m[1].toLowerCase(); header[n] = header[n] != null ? `${header[n]}, ${m[2]}` : m[2]; } }
      const status = Number(sm[1]);
      let body = buf.slice(he + sep);
      if (method === 'HEAD' || (status >= 100 && status < 200) || status === 204 || status === 304) return { status, statusLine: statusLine + '\r\n', header, body: '' };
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
        return { status, statusLine: statusLine + '\r\n', header, body: out };
      }
      if (header['content-length'] != null) {
        const n = Number(header['content-length']);
        while (body.length < n) { if (!(yield* more())) return { status: null, statusLine: null, header: {}, body: null }; body = buf.slice(he + sep); }
        return { status, statusLine: statusLine + '\r\n', header, body: body.slice(0, n) };
      }
      while (yield* more()) body = buf.slice(he + sep);
      return { status, statusLine: statusLine + '\r\n', header, body: buf.slice(he + sep) };
    }
    function* request(method, path, body) {
      const c = yield* tryssl(build(method, path, body));
      if (!c.sd) return { status: null, statusLine: null, header: {}, body: null };
      const r = yield* readResponse(c.sd, c.response, method);
      close(c.sd);
      return r;
    }
    // http.get：同一台、同一個埠的轉址跟著走（最多 5 次）
    function* httpGet(path, o = {}) {
      let p = path;
      for (let n = 0; ; n++) {
        const r = yield* request('GET', p);
        if (o.noRedirect || n >= 5 || !/^30[12378]$/.test(String(r.status)) || !r.header.location) return r;
        const u = parseUrl(r.header.location);
        const host = u.host || hostnameOf(H);
        if (host !== hostnameOf(H).toLowerCase() && host !== H.ip) return r;
        if ((u.port || { http: 80, https: 443 }[u.scheme] || P.number) !== P.number) return r;
        if (u.scheme && !u.port && u.scheme !== P.ver.name) return r;
        const np = absPath(p, u.path || '/') + (u.query != null ? `?${u.query}` : '');
        if (np === '/' && host === (H.targetname || H.ip)) return r;
        p = np;
      }
    }
    const statusStr = (d) => (d.statusLine == null ? (d.status != null ? String(d.status) : '<unknown status>') : d.statusLine.slice(d.statusLine.indexOf(' ') + 1).replace(/\r?\n/g, ''));
    // http.identify_404：找不到的網址回什麼（結果記在 host.registry，同一台同一個埠只問一次）
    function* identify404() {
      const reg = (H.registry.http404 ||= new Map());
      if (reg.has(P.number)) return reg.get(P.number);
      const keep = (v) => { reg.set(P.number, v); return v; };
      const ts = Math.floor(S.epoch(now));
      const d = yield* httpGet(`/nmaplowercheck${ts}`, { noRedirect: true });
      if (d.status === 404) { A.debug(1, 'HTTP: Host returns proper 404 result.'); return keep([true, 404]); }
      if (d.status === 200) {
        A.debug(1, 'HTTP: Host returns 200 instead of 404.');
        if (!d.body) { A.debug(1, "HTTP: The 200 response didn't contain a body."); return keep([true, 200]); }
        const d2 = yield* httpGet(`/NmapUpperCheck${ts}`), d3 = yield* httpGet(`/Nmap/folder/check${ts}`);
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
      if (!r.ok) return { ok: false, err: `${prog} connect error: ${r.err === 'TIMEOUT' ? 'TIMEOUT' : STRERR[r.err] || r.err}` };
      k.tmo = tmo;
      (owner.socks ||= []).push(k);
      return { ok: true, k };
    }
    // Comm:ReceivePacket：UDP 收一個資料包（receive_bytes(1)）；TCP 照記錄標記一段一段收，收到最後一段（最多 400 段）
    function* rpcRecv(k) {
      const more = function* () { const x = yield { op: 'recv', sock: k }; return x.ok ? x.data : null; };
      if (P.protocol === 'udp') { const x = yield { op: 'recv', sock: k }; return x.ok ? { ok: true, data: x.data } : { ok: false, err: x.err === 'TIMEOUT' ? 'TIMEOUT' : STRERR[x.err] || x.err }; }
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
      tryssl, exchange, close, identify404, httpGet, udpListen, ikeSend, verbose: S.verbose + ((owner.sc && owner.sc.named) ? 1 : 0), debugging: S.debugging,
      rpcConnect, rpcRecv, rpcInfo, isRpc, proto: P ? P.protocol : null,
      send: (k, d) => send(k, d),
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
      httpPost: (path, body) => request('POST', path, body),
      setVersion: (state) => setVersion(P.real, P.ver, state),
      // stdnse.debug：[腳本 IP:埠] 訊息（-d2 以上用執行緒的名稱）
      debug: (lv, msg) => { if (S.debugging >= lv) S.out(now, `NSE: [${S.debugging >= 2 ? th.info : th.id}${H ? ' ' + H.ip + (P ? ':' + P.number : '') : ''}] ${msg}`); },
      // stdnse.get_script_args（--script-args）
      arg: (name) => argValue(S.args, name.includes('.') ? name : `${th.id}.${name}`),
      // nmap.registry.args 的一個鍵（不是 get_script_args）
      rawArg: (name) => (S.args ? S.args.keys.get(name) : undefined),
      // nmap.registry（整次執行共用：Pre-scanning、每一組主機、Post-scanning）
      registry: (S.registry ||= {}), type: th.type, rbytes: (n) => Array.from({ length: n }, () => String.fromCharCode(Math.floor(rnd() * 256))).join(''),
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
      *recvBytes(k, n) { const x = yield { op: 'recv', sock: k, min: n }; return x; },
      // socket:receive_buf(函式, true)：函式說到哪裡結束；後面多的留在這個 socket 的緩衝區
      *recvBuf(k, fn) {
        k.rest ||= '';
        for (;;) {
          const e = fn(k.rest);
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
    // 這個 runlevel 的執行緒都結束了就換下一個（還在排隊的逾時不用等）
    while (Q.length && threads.size) {
      let k = 0;
      for (let i = 1; i < Q.length; i++) if (Q[i].t < Q[k].t || (Q[i].t === Q[k].t && Q[i].s < Q[k].s)) k = i;
      const e = Q.splice(k, 1)[0];
      if (e.t > now) { now = e.t; yield now; }
      e.fn();
    }
    now += 0.0002 + list.length * 0.00005;
    S.finish(now);
  }
  return { end: now };
}
