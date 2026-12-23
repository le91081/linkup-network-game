// DNS：伺服器上的記錄（A / AAAA / CNAME / MX / PTR，各自有 TTL）與用戶端的快取
//
// 伺服器：d.dnsZone = { records: [{ name, type, value, ttl, pref? }] }（相容舊的 d.dnsRecords：名稱 → IP）
//   名稱一律寫完整的網域名稱，例如 www.corp.local；PTR 的名稱是 10.0.10.20.in-addr.arpa
// 用戶端：查到之後依 TTL 記在快取裡，TTL 到之前都直接用快取，不會再問伺服器。
//   所以伺服器上的記錄改了，用戶端要等 TTL 到期（或 resolvectl flush-caches）才會看到新的位址。
//   state.dyn.dnsCache[設備] = { 名稱: { ip, exp, alias?, srv } }
import { parseIp, fmtIp } from './ip.js';
import { parseIp6 } from './ip6.js';

export const DNS_TTL = 3600;
export const INET_TTL = 300;
export const DNS_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'PTR'];
const norm = (s) => String(s || '').trim().toLowerCase().replace(/\.$/, '');

// ── 區域轉送與 DNSSEC ──
// 主要伺服器 (primary)：d.dnsZone 另外有 origin（區域，例如 corp.example）、serial、refresh / retry / expire、notify（改了就通知次要伺服器）、
//   xfer（允許區域轉送的位址清單，空的 = 拒絕），dnssec = { on, ksk, zsk, alg, until（簽章到期的模擬時間）, auto（自動重新簽章）}
// 次要伺服器 (secondary)：d.dnsSecondary = { origin, master: '主要伺服器的 IP', zone: { serial, records, dnssec, at（上次轉送成功的時間） } }
//   照 refresh 的間隔問主要伺服器的 SOA；serial 比較大才用 TCP 53 做 AXFR 整份拿過來（serial 沒變就不會拿 — 改了記錄忘記加 serial，次要伺服器永遠是舊的）。
//   失敗就照 retry 再試；超過 expire 都沒有成功，次要伺服器不再回答 (SERVFAIL)。主要伺服器開了 notify，改了之後次要伺服器馬上來拿
// 簽章：開了 auto 的話一直有效（每次快到期就自動重簽、serial 加一）；沒有的話過了 until 就失效。次要伺服器拿到的是轉送那一刻的簽章
export const SOA_DEF = { refresh: 3600, retry: 600, expire: 604800, minimum: 300 };
export const SIG_LIFE = 30 * 86400;
export const isSecondary = (d) => !!(d && d.dnsSecondary && d.dnsSecondary.master);
export const soaOf = (d) => ({ ...SOA_DEF, ...Object.fromEntries(['refresh', 'retry', 'expire', 'minimum'].filter((k) => +((d.dnsZone || {})[k]) > 0).map((k) => [k, +d.dnsZone[k]])) });
/** 區域的 serial：主要伺服器是設定的值（沒寫就是 1），次要伺服器是最後一次轉送拿到的（還沒拿過是 0） */
export const zoneSerial = (d) => (isSecondary(d) ? +((d.dnsSecondary.zone || {}).serial || 0) : +((d.dnsZone || {}).serial || 1));
export const zoneOrigin = (d) => norm((isSecondary(d) ? d.dnsSecondary.origin : (d.dnsZone || {}).origin) || '');
/** 這台伺服器回答時帶的簽章（主要伺服器：自動重簽就一直有效；次要伺服器：轉送那一刻拿到的） */
export function sigOf(state, d) {
  const z = isSecondary(d) ? (d.dnsSecondary.zone || {}).dnssec : (d.dnsZone || {}).dnssec;
  if (!z || !z.on) return null;
  return { ksk: +z.ksk, zsk: +z.zsk, alg: +z.alg || 13, until: z.auto && !isSecondary(d) ? Math.max(+z.until || 0, (state.clock || 0) + SIG_LIFE) : +z.until, auto: !!z.auto };
}
/** 次要伺服器的資料過期了（超過 expire 都沒有轉送成功）：不再回答 */
export function secExpired(state, d) {
  if (!isSecondary(d)) return false;
  const z = d.dnsSecondary.zone;
  return !z || (state.clock || 0) > (+z.at || 0) + +(z.expire || SOA_DEF.expire);
}
/** DNSSEC 驗證：父網域的 DS 對上區域的 KSK、簽章還沒過期才是 secure；DS 存在卻不成立就是 bogus（驗證的 resolver 回 SERVFAIL） */
export function dnssecCheck(state, ds, sig) {
  if (!ds) return { status: 'insecure' };
  if (!sig) return { status: 'bogus', ede: 10, edeText: 'RRSIGs Missing', why: '父網域有 DS 記錄，這個區域的回答卻沒有簽章 (RRSIG)：驗證的 resolver 把它當成被竄改' };
  if (+ds.tag !== sig.ksk) return { status: 'bogus', ede: 9, edeText: 'DNSKEY Missing', why: `父網域的 DS 指向 key tag ${ds.tag}，區域的 DNSKEY 裡卻只有 ${sig.ksk}（換了 KSK 卻沒有更新註冊商的 DS）` };
  if ((state.clock || 0) > sig.until) return { status: 'bogus', ede: 7, edeText: 'Signature Expired', why: `簽章 (RRSIG) 已經過期了（${Math.floor(((state.clock || 0) - sig.until) / 86400)} 天前）：沒有人重新簽章` };
  return { status: 'secure' };
}

/** 伺服器上的所有記錄 */
export function zoneRecords(d) {
  if (isSecondary(d)) return ((d.dnsSecondary.zone || {}).records) || [];
  const out = (d.dnsZone && d.dnsZone.records) || [];
  const legacy = Object.entries(d.dnsRecords || {}).map(([name, value]) => ({ name, type: 'A', value, ttl: DNS_TTL }));
  return [...out, ...legacy.filter((x) => !out.some((r) => norm(r.name) === norm(x.name)))];
}
export const isDnsServer = (d) => !!(d.dnsZone || d.dnsRecords || isSecondary(d));

// ── 區域 ──
const inZone = (n, z) => n === z || n.endsWith('.' + z);
const SLD = /^(com|net|org|edu|gov|idv|co|ac|or|ne|go)$/;
/** 一筆記錄應該放在哪個區域：名稱的最後兩段（corp.local），corp.com.tw 這種是三段；反查是 /24（2.0.10.in-addr.arpa），IPv6 的反查是 /64 */
function zoneOfName(n) {
  const l = n.split('.');
  if (n.endsWith('.in-addr.arpa')) return l.slice(-5).join('.');
  if (n.endsWith('.ip6.arpa')) return l.slice(-18).join('.');
  return l.slice(l.length >= 3 && l.at(-1).length === 2 && SLD.test(l.at(-2)) ? -3 : -2).join('.');
}
/** 這台伺服器的區域：設定的 origin，加上不在裡面的記錄照名稱推出來的（BIND 的每一筆記錄都在某個區域裡） */
export function zonesOf(d) {
  const o = zoneOrigin(d), out = o ? [o] : [];
  for (const r of zoneRecords(d)) { const n = norm(r.name); if (n && !out.some((z) => inZone(n, z))) out.push(zoneOfName(n)); }
  return out;
}
/** 名稱落在這台伺服器的哪個區域（最深的那一個）；都不是就是 null */
export const zoneFor = (d, name) => zonesOf(d).filter((z) => inZone(norm(name), z)).sort((a, b) => b.length - a.length)[0] || null;
/** 名稱存在：有任何一種記錄、是區域本身（一定有 SOA 與 NS），或底下還有名稱 */
const nameExists = (d, recs, q) => { const z = zoneFor(d, q); return !!z && (q === z || recs.some((r) => inZone(norm(r.name), q))); };
export const ptrName = (ip) => fmtIp(ip).split('.').reverse().join('.') + '.in-addr.arpa';

/**
 * 在這台伺服器上找答案（CNAME 會在同一台伺服器上一路追下去）。
 * 回傳 { ip（AAAA 是 ip6）, ttl, chain: [別名…], final }；type 是 MX / PTR 時回傳 { records, chain, final, cttl }。
 * 沒有答案是 { nx: true, nodata（名稱存在，只是沒有這一種記錄）, chain, final, cttl（每一筆 CNAME 的 TTL）}
 */
export function serverAnswer(d, name, type = 'A') {
  const recs = zoneRecords(d), chain = [], cttl = [];
  let q = norm(name), ttl = Infinity;
  for (let k = 0; k < 8; k++) {
    const rs = recs.filter((r) => norm(r.name) === q && r.type === type);
    if (rs.length) {
      if (type !== 'A' && type !== 'AAAA') return { records: rs, chain, final: q, cttl };
      const ip = type === 'A' ? parseIp(rs[0].value) : parseIp6(rs[0].value);
      return ip == null ? { nx: true, chain, final: q, cttl } : { [type === 'A' ? 'ip' : 'ip6']: ip, ttl: Math.min(ttl, +rs[0].ttl || DNS_TTL), chain, final: q };
    }
    const c = recs.find((r) => norm(r.name) === q && r.type === 'CNAME');
    // 別名指到別人的區域：這台只給得出 CNAME，名稱本身存在
    if (!c) return { nx: true, nodata: nameExists(d, recs, q) || (chain.length > 0 && !zoneFor(d, q)), chain, final: q, cttl };
    chain.push(q);
    cttl.push(+c.ttl || DNS_TTL);
    ttl = Math.min(ttl, +c.ttl || DNS_TTL);
    q = norm(c.value);
  }
  return { nx: true, loop: true, chain: [], final: norm(name), cttl: [] };
}

/** 快取裡還有效的那一筆 */
export function cacheGet(state, dev, name, type = 'A') {
  const c = ((state.dyn && state.dyn.dnsCache) || {})[dev.id];
  const k = norm(name) + (type === 'AAAA' ? '|AAAA' : '');
  const e = c && c[k];
  if (!e) return null;
  if (e.exp <= state.clock) { delete c[k]; return null; }
  return type === 'AAAA' ? { ...e, ip6: BigInt(e.ip6) } : e;
}
export function cachePut(state, dev, name, e) {
  if (!state.dyn || !(e.ttl > 0)) return;
  const all = (state.dyn.dnsCache ||= {});
  (all[dev.id] ||= {})[norm(name) + (e.ip6 != null ? '|AAAA' : '')] = { ip: e.ip ?? null, ...(e.ip6 != null ? { ip6: e.ip6.toString() } : {}), exp: state.clock + e.ttl, alias: e.alias || null, ...(e.canonical ? { canonical: e.canonical } : {}), srv: e.srv };
}
export function cacheFlush(state, dev) { if (state.dyn && state.dyn.dnsCache) delete state.dyn.dnsCache[dev.id]; }
/** resolvectl show-cache 用：[{ name, ip, left, alias }] */
export function cacheRows(state, dev) {
  const c = ((state.dyn && state.dyn.dnsCache) || {})[dev.id] || {};
  return Object.entries(c).filter(([, e]) => e.exp > state.clock).map(([name, e]) => ({ name: name.replace(/\|AAAA$/, ''), ip: e.ip, ...(e.ip6 != null ? { ip6: BigInt(e.ip6) } : {}), left: Math.ceil(e.exp - state.clock), alias: e.alias }));
}
export { norm as dnsNorm };
