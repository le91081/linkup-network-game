// dig 9.18 的輸出（ui/term-dns.js 用）：記錄的欄位、
// OPT PSEUDOSECTION（message.c 的 dns_message_pseudosectiontotext）、整個回答（dig.c 的 printmessage）、最後的統計（received）
import { cookieHex, dnsMsgSize } from '../engine/dnsneg.js';
import { deviceTime, SIM_EPOCH } from '../engine/ops.js';
import { strftime } from './term-date.js';

/** 伺服器回的 OPT 要印的東西：edns 是 engine/dnsneg.js 的 { udp, cookie }；dig 每次都送自己的 COOKIE，伺服器有回才印 */
export function digOpt(st, dev, edns, { seed = '', dnssec = false, ede = null } = {}) {
  if (!edns) return null;
  const c = edns.cookie ? cookieHex(`${dev.id}|${seed}|${Math.floor(st.clock || 0)}`, Math.floor((SIM_EPOCH + (st.clock || 0) * 1000) / 1000)) : null;
  return { udp: edns.udp, do: dnssec, cookie: c, ede };
}
/**
 * 印 OPT PSEUDOSECTION：dig 在標頭後面先空一行，這一段後面不空行就接 QUESTION SECTION。
 * COOKIE 是用戶端的 8 個位元組接伺服器的 16 個位元組、(good)：用戶端的那一半跟送出去的一樣、伺服器的有 16 個位元組
 */
function printOpt(print, o) {
  if (!o) return;
  print(';; OPT PSEUDOSECTION:', 'dim');
  print(`; EDNS: version: 0, flags:${o.do ? ' do' : ''}; udp: ${o.udp}`, 'dim');
  if (o.cookie) print(`; COOKIE: ${o.cookie.client}${o.cookie.server} (good)`, 'dim');
  if (o.ede) print(`; EDE: ${o.ede.code} (${o.ede.text})${o.ede.extra ? `: (${o.ede.extra})` : ''}`, 'bad');
}
/** 根是「.」，其他名稱後面加點 */
const fq = (n) => (n === '' || n === '.' ? '.' : String(n).replace(/\.$/, '') + '.');
/** masterdump.c 的 indent()：從第 from 欄補到第 to 欄，先用 Tab（8 欄）再用空格；已經超過的話至少空一格 */
function indent(from, to) {
  to = Math.max(to, from + 1);
  const n = Math.floor(to / 8) - Math.floor(from / 8);
  return n > 0 ? '\t'.repeat(n) + ' '.repeat(to % 8) : ' '.repeat(to - from);
}
/** 照欄位排好的一行：[[文字, 從第幾欄開始]…]（dig.c 的 dns_master_stylecreate：TTL 24、類別 32、類型 40、資料 48） */
function columns(cells) {
  let s = '', col = 0;
  for (const [t, at] of cells) { if (at) { s += indent(col, at); col = Math.max(at, col + 1); } s += t; col += String(t).length; }
  return s;
}
const LONG = new Set(['DS', 'RRSIG', 'NSEC', 'NSEC3']);
export const rrLine = (name, ttl, type, data) => columns([[fq(name), 0], [ttl, 24], ['IN', 32], [type, 40], [data, 48]]);
/** QUESTION SECTION 的那一行（前面的分號不算在欄位裡） */
const questionLine = (name, type) => ';' + columns([[fq(name), 0], ['IN', 32], [type, 40]]);
const soaText = (v) => `${fq(v.mname)} ${fq(v.rname)} ${v.serial} ${v.refresh} ${v.retry} ${v.expire} ${v.minimum}`;
/** 線路上的一筆記錄（engine/sim/resolve.js 的 q.ans、q.ns）的資料欄 */
export const rdText = (x) => (x.type === 'SOA' ? soaText(x.value) : x.type === 'MX' ? `${x.pref ?? 10} ${fq(x.value)}` : ['CNAME', 'PTR', 'NS'].includes(x.type) ? fq(x.value) : String(x.value));
/** .local 是 mDNS 用的網域：dig 在標頭前面提醒（dig.c 的 isdotlocal） */
const isDotLocal = (name) => /(^|\.)local\.?$/i.test(name);
/**
 * 印一個回答（dig.c 的 printmessage、message.c 的 dns_message_sectiontotext）。L 是那一個名稱的開關（ui/dig-args.js）；
 * m：{ name, type, status, id, flags, noRa, rows: [{ name, ttl, type, data, cls }], ns, ar（委派附的位址，glue）, opt }。
 * +nocomments 的時候沒有標頭、OPT、各段的標題與空行，只剩記錄；AXFR 預設就是這樣
 */
export function printMessage(print, L, m) {
  const c = L.comments;
  if (c) {
    print(';; Got answer:', 'dim');
    if (isDotLocal(m.name)) { print(';; WARNING: .local is reserved for Multicast DNS', 'warn'); print(';; You are currently testing what happens when an mDNS query is leaked to DNS', 'warn'); }
    print(`;; ->>HEADER<<- opcode: QUERY, status: ${m.status}, id: ${m.id}`, m.status === 'NOERROR' ? 'dim' : 'bad');
    print(`;; flags: ${m.flags}; QUERY: 1, ANSWER: ${m.rows.length}, AUTHORITY: ${m.ns.length}, ADDITIONAL: ${(m.ar || []).length + (m.opt ? 1 : 0)}`, 'dim');
    if (m.noRa) print(';; WARNING: recursion requested but not available', 'warn');
    print('');
    printOpt(print, m.opt);
  }
  const section = (on, title, lines) => {
    if (!on || !lines.length) return;
    if (c) print(`;; ${title} SECTION:`, 'dim');
    for (const [t, cls] of lines) print(t, cls);
    if (c) print('');
  };
  section(L.question, 'QUESTION', [[questionLine(m.name, m.type), 'pre']]);
  section(L.answer, 'ANSWER', m.rows.map((x) => [rrLine(x.name, x.ttl, x.type, x.data), x.cls]));
  // 簽章那幾種很長：在面板裡折行（真的終端機也會折），其他的照欄位排好不折
  section(L.authority, 'AUTHORITY', m.ns.map((x) => [rrLine(x.name, x.ttl, x.type, rdText(x)), LONG.has(x.type) ? '' : 'pre']));
  section(L.additional, 'ADDITIONAL', (m.ar || []).map((x) => [rrLine(x.name, x.ttl, x.type, rdText(x)), 'pre']));
}
/** ;; WHEN:（strftime 的 %a %b %d %H:%M:%S %Z %Y：日期是兩位數，Jan 05） */
export const digWhen = (st, dev) => { const t = deviceTime(st, dev); return strftime('%a %b %d %H:%M:%S %Z %Y', t.ms, t.tz); };
/** 最後的統計：Query time、SERVER（括號裡是打的字）、WHEN、MSG SIZE rcvd（AXFR 是 XFR size），再空一行 */
export function printStats(print, st, dev, { ms, server, named = server, proto = 'UDP', size = null, xfr = null }) {
  print(`;; Query time: ${ms} msec`, 'dim');
  print(`;; SERVER: ${server}#53(${named}) (${proto})`, 'dim');
  print(`;; WHEN: ${digWhen(st, dev)}`, 'dim');
  if (xfr) print(`;; XFR size: ${xfr.records} records (messages ${xfr.messages}, bytes ${xfr.bytes})`, 'dim');
  else print(`;; MSG SIZE  rcvd: ${size}`, 'dim');
  print('');
}
/** 回答的位元組數：線路上的回答（q）加上 OPT */
export const digSize = (q, o, extra = []) => dnsMsgSize(q, o ? { udp: o.udp, cookie: !!o.cookie, ede: o.ede } : null, extra);
