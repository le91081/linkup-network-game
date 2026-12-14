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
export const ptrName = (ip) => fmtIp(ip).split('.').reverse().join('.') + '.in-addr.arpa';

/**
 * 在這台伺服器上找答案（CNAME 會在同一台伺服器上一路追下去）。
 * 回傳 { ip, ttl, chain: [別名…], final } 或 { nx: true }；type 是 MX / PTR 時回傳 { records }
 */
export function serverAnswer(d, name, type = 'A') {
  const recs = zoneRecords(d);
  let q = norm(name), ttl = Infinity;
  const chain = [];
  if (type === 'AAAA') {
    // AAAA 也會沿著 CNAME 追下去；回傳 { ip6, ttl, chain, final }
    for (let k = 0; k < 8; k++) {
      const a = recs.find((r) => norm(r.name) === q && r.type === 'AAAA');
      if (a) { const ip6 = parseIp6(a.value); return ip6 == null ? { nx: true } : { ip6, ttl: Math.min(ttl, +a.ttl || DNS_TTL), chain, final: q }; }
      const c = recs.find((r) => norm(r.name) === q && r.type === 'CNAME');
      if (!c) return { nx: true, nodata: recs.some((r) => norm(r.name) === q) };
      chain.push(q);
      ttl = Math.min(ttl, +c.ttl || DNS_TTL);
      q = norm(c.value);
    }
    return { nx: true, loop: true };
  }
  if (type !== 'A') {
    const rs = recs.filter((r) => norm(r.name) === q && r.type === type);
    return rs.length ? { records: rs } : { nx: true };
  }
  for (let k = 0; k < 8; k++) {
    const a = recs.find((r) => norm(r.name) === q && r.type === 'A');
    if (a) { const ip = parseIp(a.value); return ip == null ? { nx: true } : { ip, ttl: Math.min(ttl, +a.ttl || DNS_TTL), chain, final: q }; }
    const c = recs.find((r) => norm(r.name) === q && r.type === 'CNAME');
    if (!c) return { nx: true };
    chain.push(q);
    ttl = Math.min(ttl, +c.ttl || DNS_TTL);
    q = norm(c.value);
  }
  return { nx: true, loop: true };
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
