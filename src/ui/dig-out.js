// dig 9.18 共用的輸出（ui/terminal.js 的 dig 與 ui/term-dns.js 的 dig @伺服器 / +dnssec / soa）：
// OPT PSEUDOSECTION（message.c 的 dns_message_pseudosectiontotext）、AUTHORITY SECTION、最後的統計（dig.c 的 received）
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
export function printOpt(print, o) {
  if (!o) return;
  print(';; OPT PSEUDOSECTION:', 'dim');
  print(`; EDNS: version: 0, flags:${o.do ? ' do' : ''}; udp: ${o.udp}`, 'dim');
  if (o.cookie) print(`; COOKIE: ${o.cookie.client}${o.cookie.server} (good)`, 'dim');
  if (o.ede) print(`; EDE: ${o.ede.code} (${o.ede.text})`, 'bad');
}
/** 根是「.」，其他名稱後面加點 */
const fq = (n) => (n === '' || n === '.' ? '.' : String(n).replace(/\.$/, '') + '.');
/** AUTHORITY SECTION：查不到的時候的 SOA（q.ns） */
export function printAuthority(print, ns, tabs = '\t') {
  if (!ns || !ns.length) return;
  print('');
  print(';; AUTHORITY SECTION:', 'dim');
  for (const r of ns) {
    const v = r.value;
    print(`${fq(r.name)}${tabs}${r.ttl}\tIN\tSOA\t${fq(v.mname)} ${fq(v.rname)} ${v.serial} ${v.refresh} ${v.retry} ${v.expire} ${v.minimum}`, 'pre');
  }
}
/** ;; WHEN:（strftime 的 %a %b %d %H:%M:%S %Z %Y：日期是兩位數，Jan 05） */
export const digWhen = (st, dev) => { const t = deviceTime(st, dev); return strftime('%a %b %d %H:%M:%S %Z %Y', t.ms, t.tz); };
/** 最後的統計：Query time、SERVER、WHEN、MSG SIZE rcvd（AXFR 是 XFR size），再空一行 */
export function printStats(print, st, dev, { ms, server, proto = 'UDP', size = null, xfr = null }) {
  print('');
  print(`;; Query time: ${ms} msec`, 'dim');
  print(`;; SERVER: ${server}#53(${server}) (${proto})`, 'dim');
  print(`;; WHEN: ${digWhen(st, dev)}`, 'dim');
  if (xfr) print(`;; XFR size: ${xfr.records} records (messages ${xfr.messages}, bytes ${xfr.bytes})`, 'dim');
  else print(`;; MSG SIZE  rcvd: ${size}`, 'dim');
  print('');
}
/** 回答的位元組數：線路上的回答（q）加上 OPT */
export const digSize = (q, o, extra = []) => dnsMsgSize(q, o ? { udp: o.udp, cookie: !!o.cookie, ede: o.ede } : null, extra);
