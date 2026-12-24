// 網際網路上的權威伺服器（dig +trace、dig @a.root-servers.net）：根、TLD、各網域自己的伺服器，照問的是哪個位址決定它負責哪些區域。
// 權威伺服器不替人遞迴：名稱在它底下的子區域就回委派 (referral)，AUTHORITY 是子區域的 NS；在自己的區域裡才回答案或「沒有」；都不是就 REFUSED。
// 真的區域（engine/dnstree.js）照實際問到的；遊戲裡虛構的網域用編的委派：.example 這個 TLD、每個網域自己的 ns1 / ns2（198.18.0.0/15，真的網路上不會有人用）。
// 關卡裡自己架權威伺服器的網域（inet.zones）委派給那幾台模擬的伺服器，之後就是一般的查詢（engine/sim/resolve.js）
//
// 有帶 DO（dig +dnssec、+trace 預設就有）的話多了 DS、RRSIG 與 NSEC / NSEC3：authSec() 照真的伺服器的順序排好。
// 簽章的內容是編的；NSEC3 的雜湊是真的照名稱算的（RFC 5155），它後面那一個名稱是編的
import { INET_TTL, dnsNorm } from './dns.js';
import { fmtIp, parseIp } from './ip.js';
import { sha1 } from './hash.js';
import { SIM_EPOCH } from './ops.js';
import { REAL_ZONES, realSoa, dnsMsgSize } from './dnsneg.js';
import { TREE, SIGNER, NSEC_NEXT, ROOT_GAP, AUTH_MS, AUTH_MS_DEF } from './dnstree.js';

const inZone = (n, z) => z === '' || n === z || n.endsWith('.' + z);
const fnv = (s) => { let h = 0x811c9dc5; for (let n = 0; n < s.length; n++) { h ^= s.charCodeAt(n); h = Math.imul(h, 0x01000193) >>> 0; } return h >>> 0; };
const simMs = (state) => SIM_EPOCH + (state.clock || 0) * 1000;

// ── 網際網路那台設備上的 DNS 資料（關卡的 inet.dns、dns6、rr、mx、zones、hosts）──
/**
 * 有完整紀錄的名稱（inet.rr = { 名稱: { cname, a, aaaa, ttl } }）：沿著 CNAME 走到最後。
 * 回傳 { chain（別名，依序）, ttls（每一筆 CNAME 的 TTL）, final, a, aaaa, ttl（最後那個名稱的 TTL）}；不是這種名稱回傳 null
 */
export function inetRr(sd, name) {
  const rr = (sd.inet && sd.inet.rr) || {};
  let n = dnsNorm(String(name));
  if (!rr[n]) return null;
  const chain = [], ttls = [];
  for (let k = 0; rr[n] && rr[n].cname && k < 8; k++) { chain.push(n); ttls.push(rr[n].ttl ?? INET_TTL); n = dnsNorm(rr[n].cname); }
  const x = rr[n] || {};
  return { chain, ttls, final: n, a: x.a ?? sd.inet.dns[n] ?? null, aaaa: x.aaaa ?? (sd.inet.dns6 || {})[n] ?? null, ttl: x.ttl ?? INET_TTL };
}
/** 委派出去的區域（公司自己架權威伺服器的網域）：inet.zones = { 區域: { ns: [IP…], ds: { tag, alg } | null } } */
export function delegationOf(sd, name) {
  const q = dnsNorm(name), zones = (sd.inet && sd.inet.zones) || {};
  const hit = Object.keys(zones).filter((z) => inZone(q, dnsNorm(z))).sort((a, b) => b.length - a.length)[0];
  return hit ? { origin: dnsNorm(hit), ...zones[hit] } : null;
}
/** 網際網路上有沒有這個名稱（有任何一種位址、是量過的區域、是權威伺服器的名稱，或底下還有名稱）：有的話沒有那一種記錄是 NODATA，不是 NXDOMAIN */
export function inetHas(sd, name) {
  const q = dnsNorm(String(name)), t = sd.inet || {};
  return !!q && (!!REAL_ZONES[q] || !!TREE[q] || nsAddr(sd, q) != null || [t.dns, t.dns6, t.rr, t.mx].some((o) => o && Object.keys(o).some((n) => inZone(n, q))));
}
/** 網際網路上的反查：公共 DNS 的名稱、224.0.0.x（IANA 的 mcast.net），還有關卡裡網際網路主機的名稱（主機有 ptr 的照它，例如 Wikimedia 的 text-lb.eqsin.wikimedia.org） */
const PUBLIC_PTR = {
  '8.8.8.8': 'dns.google', '8.8.4.4': 'dns.google', '1.1.1.1': 'one.one.one.one', '1.0.0.1': 'one.one.one.one', '9.9.9.9': 'dns9.quad9.net',
  '224.0.0.1': 'all-systems.mcast.net', '224.0.0.2': 'all-routers.mcast.net', '224.0.0.5': 'ospf-all.mcast.net', '224.0.0.6': 'ospf-dsig.mcast.net',
  '224.0.0.9': 'rip2-routers.mcast.net', '224.0.0.10': 'igrp-routers.mcast.net', '224.0.0.13': 'pim-routers.mcast.net', '224.0.0.18': 'vrrp.mcast.net',
  '224.0.0.22': 'igmp.mcast.net', '224.0.0.251': 'mdns.mcast.net',
};
export function inetPtr(sd, name) {
  const m = String(name).toLowerCase().match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)\.in-addr\.arpa\.?$/);
  if (!m) return null;
  const ip = `${m[4]}.${m[3]}.${m[2]}.${m[1]}`;
  const own = Object.entries((sd.inet && sd.inet.dns) || {}).find(([, v]) => v === ip);
  const host = (sd.inet && sd.inet.hosts || []).find((h) => h.ip === ip && h.name && h.name.includes('.'));
  const ptrOf = (sd.inet && sd.inet.hosts || []).find((h) => h.ip === ip && h.ptr);
  const v = (ptrOf && ptrOf.ptr) || (own && own[0]) || (host && host.name) || PUBLIC_PTR[ip];
  // 名稱跟區域裡的記錄一樣不帶最後的點（dig、host 印的時候自己加）
  return v ? [{ name: String(name).replace(/\.$/, ''), type: 'PTR', value: String(v).replace(/\.$/, ''), ttl: 3600 }] : null;
}

// ── 哪個位址是哪些區域的權威伺服器 ──
/** 虛構的 .example（真的根沒有這個 TLD）與虛構的網域：伺服器的位址 */
const TLD_NS = [['a.nic.example', '198.18.0.30'], ['b.nic.example', '198.18.1.30']];
const DOM_IP = ['198.18.0.53', '198.18.1.53'];
/** 台灣的第二層（com.tw 這些）跟 tw 是同一批伺服器：問 tw 的伺服器，回的直接是 com.tw 底下那個網域的委派 */
const TW2 = ['com.tw', 'net.tw', 'org.tw', 'edu.tw', 'gov.tw', 'idv.tw'];
const byIp = new Map(), byName = new Map();
for (const [z, t] of Object.entries(TREE)) for (const n of t.ns) {
  byName.set(n.name, n.ip);
  const ip = parseIp(n.ip);
  if (!byIp.has(ip)) byIp.set(ip, new Set());
  byIp.get(ip).add(z);
  if (z === 'tw') for (const x of TW2) byIp.get(ip).add(x);
}
/** 172.16.0.0/12 的另外 15 段跟 172.16 一樣委派給 AS112（blackhole-1.iana.org）：真的反查區域一段一筆 */
for (let k = 17; k < 32; k++) TREE[`${k}.172.in-addr.arpa`] ||= TREE['16.172.in-addr.arpa'];
for (const n of TREE['16.172.in-addr.arpa'].ns) for (let k = 17; k < 32; k++) byIp.get(parseIp(n.ip)).add(`${k}.172.in-addr.arpa`);
const TLD_IPS = new Set(TLD_NS.map((x) => parseIp(x[1]))), DOM_IPS = new Set(DOM_IP.map(parseIp));
/** 這個位址是不是網際網路上的權威伺服器（engine/sim/forward.js：網際網路那台設備收它的 UDP / TCP 53） */
export const isAuthIp = (ip) => typeof ip === 'number' && (byIp.has(ip) || TLD_IPS.has(ip) || DOM_IPS.has(ip));

/** 註冊的網域：最後兩段，com.tw 這種是三段 */
function regDomain(n) {
  const l = n.split('.');
  return l.length < 2 ? null : l.slice(TW2.includes(l.slice(-2).join('.')) ? -3 : -2).join('.');
}
/**
 * 這一關網際網路上虛構的區域：{ 區域: { ns: [{ name, ip }], ttl, ds（TLD 才有）, own（關卡自己架的權威伺服器）} }。
 * 名稱來自 inet.dns、dns6、rr、mx（真的區域底下的不算），委派給關卡伺服器的（inet.zones），反查是有名稱的位址所在的 /24
 */
function madeUp(sd) {
  const t = sd.inet || {}, out = {};
  const dom = (z) => { out[z] ||= { ttl: z.endsWith('.example') ? 3600 : TREE[z.split('.').pop()].ttl, ns: DOM_IP.map((ip, k) => ({ name: `ns${k + 1}.${z}`, ip })), ds: [] }; };
  for (const o of [t.dns, t.dns6, t.rr, t.mx]) for (const n of Object.keys(o || {})) {
    const z = regDomain(dnsNorm(n)), tld = z && z.split('.').pop();
    if (z && !TREE[z] && (tld === 'example' || TREE[tld])) dom(z);
  }
  for (const [n, x] of Object.entries(t.zones || {})) {
    const z = dnsNorm(n);
    out[z] = { ttl: 3600, own: true, ns: x.ns.map((ip, k) => ({ name: `ns${k + 1}.${z}`, ip })), ds: x.ds ? [`${x.ds.tag} ${x.ds.alg || 13} 2 ${fakeHex(z, 64)}`] : [] };
  }
  const rev = new Set([...Object.values(t.dns || {}), ...(t.hosts || []).filter((h) => h.ptr).map((h) => h.ip)].map((ip) => String(ip).split('.').slice(0, 3).reverse().join('.') + '.in-addr.arpa'));
  for (const z of rev) if (!TREE[z]) out[z] = { ttl: 86400, ns: DOM_IP.map((ip, k) => ({ name: `ns${k + 1}.isp.example`, ip })), ds: [] };
  if (rev.size && Object.values(out).some((x) => x.ns[0].name.endsWith('.isp.example'))) dom('isp.example');
  if (Object.keys(out).some((z) => z.endsWith('.example'))) out.example = { ttl: 172800, ns: TLD_NS.map(([name, ip]) => ({ name, ip })), ds: [`${FAKE_TLD.ksk} 13 2 ${fakeHex('example', 64)}`] };
  return out;
}
const FAKE_TLD = { ksk: 20461 };
SIGNER.example = { alg: 13, tag: 58213, len: 64, val: 1209600, ttl: 900, n3: { hash: 1, flags: 1, iter: 0, salt: '-', next: null, up: false, types: 'NS SOA RRSIG DNSKEY NSEC3PARAM' } };

/** 權威伺服器的名稱 → 位址：公共 DNS 查得到（真的委派裡的，與這一關虛構的網域）；沒有是 null */
export function nsAddr(sd, name) {
  const q = dnsNorm(String(name)), real = byName.get(q);
  if (real) return parseIp(real);
  if (!/^(ns\d|[ab]\.nic\.example$)/.test(q)) return null;
  for (const z of Object.values(madeUp(sd))) for (const n of z.ns) if (n.name === q) return parseIp(n.ip);
  return null;
}

/** 一個區域的權威資料：真的照 TREE，虛構的照這一關的 */
const zoneInfo = (sd, z, fake) => TREE[z] || fake[z] || null;
/** 這個位址負責哪些區域 */
function zonesAt(ip, fake) {
  const out = [...(byIp.get(ip) || [])];
  for (const [z, x] of Object.entries(fake)) if (!x.own && x.ns.some((n) => parseIp(n.ip) === ip)) out.push(z);
  return out;
}

/** 區域的 SOA（否定回答的 AUTHORITY：TTL 是 min(SOA 的 TTL, minimum)）；real 是量過的，AS112 與虛構的自己組 */
function soaAt(state, sd, z, fake) {
  const real = realSoa(z, simMs(state));
  if (real) return real;
  const rec = (ttl, mname, rname, serial, refresh, retry, expire, minimum) => ({ type: 'SOA', name: z, ttl, value: { mname, rname, serial, refresh, retry, expire, minimum } });
  const ns = zoneInfo(sd, z, fake).ns[0].name;
  if (/^blackhole-\d\.iana\.org$/.test(ns)) return rec(604800, 'prisoner.iana.org', 'hostmaster.root-servers.org', 1, 604800, 60, 604800, 604800);
  if (/\.awsdns-/.test(ns)) return rec(900, ns, 'awsdns-hostmaster.amazon.com', 1, 7200, 900, 1209600, 86400);
  if (/\.ns\.cloudflare\.com$/.test(ns)) return rec(3600, ns, 'dns.cloudflare.com', 2288625500, 10000, 2400, 604800, 3600);
  return rec(3600, ns, `hostmaster.${ns.split('.').slice(-2).join('.')}`, 2026010101, 3600, 900, 1209600, z === 'example' ? 900 : 300);
}
/** 委派的回答附的位址（ADDITIONAL 的 glue）：根的回答全部都附，其他的只附自己區域裡的名稱（com 與 net 是同一批伺服器） */
const glueFor = (z, ns) => ns.filter((n) => z === '' || inZone(n.name, z) || (/^(com|net)$/.test(z) && /\.(com|net)$/.test(n.name))).map((n) => ({ type: 'A', name: n.name, value: n.ip }));

/**
 * 問網際網路上位址是 ip 的權威伺服器：不是權威伺服器的位址回 null（公共 DNS 照一般的方式）。回傳
 * { ok, nodata, refused, referral（委派的區域）, reason, ra: false, edns, wireAns: { ans, ns, ar, rcode, aa, ad }, inet: { zone, cut, name, type } }
 */
export function authReply(state, sd, ip, name, type) {
  if (sd.kind !== 'internet' || !isAuthIp(ip)) return null;
  const q = name === '.' ? '' : dnsNorm(String(name)), fake = madeUp(sd), at = fmtIp(ip);
  const zone = zonesAt(ip, fake).filter((z) => inZone(q, z)).sort((a, b) => b.length - a.length)[0];
  const out = (o, ans, ns, more = {}) => ({ ra: false, edns: { udp: zone != null && /^(com|net|edu|cc|cn)$/.test(zone) ? 4096 : 1232 }, ...o, wireAns: { ans, ns, ar: [], rcode: 0, aa: true, ad: false, ...more }, inet: { zone, cut: null, name: q, type, ip } });
  if (zone == null) return out({ ok: false, refused: true, reason: `${at} 不是 ${q || '根'} 的權威伺服器，也不替人遞迴：回 REFUSED` }, [], [], { rcode: 5, aa: false });
  // 往下一段一段看：第一個有委派的就是子區域
  const labels = q ? q.split('.') : [], depth = zone ? zone.split('.').length : 0;
  let cut = null;
  for (let k = labels.length - depth - 1; k >= 0 && cut == null; k--) { const z = labels.slice(k).join('.'); if (zoneInfo(sd, z, fake)) cut = z; }
  const at0 = zone ? `${zone} 的權威伺服器` : '根伺服器';
  if (cut != null) {
    const c = zoneInfo(sd, cut, fake), ns = c.ns.map((n) => ({ type: 'NS', name: cut, value: n.name, ttl: c.ttl }));
    const r = out({ ok: false, nodata: true, referral: cut, reason: `${at0}不替人遞迴，只說往下問誰：${cut} 委派給 ${c.ns.slice(0, 2).map((n) => n.name).join('、')}${c.ns.length > 2 ? ` 等 ${c.ns.length} 台` : ''}。AUTHORITY 的 NS 就是下一步要問的伺服器` }, [], ns, { aa: false, ar: glueFor(zone, c.ns).map((x) => ({ ...x, ttl: c.ttl })) });
    r.inet.cut = cut;
    return r;
  }
  if (type === 'NS' && q === zone) { const c = zoneInfo(sd, zone, fake); return out({ ok: true }, c.ns.map((n) => ({ type: 'NS', name: zone, value: n.name, ttl: c.ttl })), []); }
  const soa = soaAt(state, sd, zone, fake), neg = { ...soa, ttl: Math.min(soa.ttl, soa.value.minimum) };
  if (type === 'SOA' && q === zone) return out({ ok: true, origin: zone, serial: soa.value.serial, soa: soa.value, ttl: soa.ttl }, [soa], []);
  const ans = answersOf(sd, zone, q, type);
  // Route 53 連平常的回答也在 AUTHORITY 附上區域的 NS
  const mine = zoneInfo(sd, zone, fake), aws = /\.awsdns-/.test(mine.ns[0].name) ? mine.ns.map((n) => ({ type: 'NS', name: zone, value: n.name, ttl: 172800 })) : [];
  if (ans.length) return out({ ok: true }, ans, aws);
  const nodata = q === zone || inetHas(sd, q);
  return out({ ok: false, ...(nodata ? { nodata: true } : { nx: true }), neg, reason: nodata ? `${q || '.'} 這個名稱存在，但沒有 ${type} 記錄` : `${at0}說沒有 ${q} (NXDOMAIN)：這是負責這個區域的伺服器自己回的，不是快取` }, [], [neg], { rcode: nodata ? 0 : 3 });
}
/** 名稱在這個區域裡的記錄：CNAME 指到別的區域的，只給得出 CNAME */
function answersOf(sd, zone, q, type) {
  const t = sd.inet || {}, w = inetRr(sd, q), out = [];
  if (type === 'PTR') return inetPtr(sd, q) || [];
  let last = q, ttl = INET_TTL, a = (t.dns || {})[q] ?? null, aaaa = (t.dns6 || {})[q] ?? null;
  if (w) {
    for (let k = 0; k < w.chain.length; k++) {
      last = w.chain[k + 1] ?? w.final;
      out.push({ type: 'CNAME', name: w.chain[k], value: last, ttl: w.ttls[k] });
      if (!inZone(last, zone)) return out;
    }
    ({ a, aaaa, ttl } = w);
  }
  if (type === 'MX' && (t.mx || {})[last]) out.push({ type: 'MX', name: last, value: dnsNorm(t.mx[last]), pref: 10, ttl: INET_TTL });
  if (type === 'A') { if (a == null && nsAddr(sd, last) != null) a = fmtIp(nsAddr(sd, last)); if (a != null) out.push({ type: 'A', name: last, value: a, ttl }); }
  if (type === 'AAAA' && aaaa != null) out.push({ type: 'AAAA', name: last, value: aaaa, ttl });
  return out;
}

// ── DO：DS、RRSIG、NSEC、NSEC3 ──
const fakeHex = (seed, n) => { let s = '', h = fnv(seed); for (let k = 0; s.length < n; k++) { h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) + k >>> 0; s += (h >>> 0).toString(16).toUpperCase().padStart(8, '0'); } return s.slice(0, n); };
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** 編的簽章：len 個位元組的 base64（最後一個字補零的位元跟真的一樣），dig 每 56 個字空一格 */
export function fakeSig(seed, len) {
  let s = '', h = fnv(seed) || 1;
  const n = Math.ceil((len * 4) / 3), keep = len % 3 === 1 ? 48 : len % 3 === 2 ? 60 : 63;
  for (let k = 0; k < n; k++) { h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0; s += B64[(h >>> 26) & (k === n - 1 ? keep : 63)]; }
  return group(s.padEnd(Math.ceil(len / 3) * 4, '='));
}
const group = (s) => s.match(/.{1,56}/g).join(' ');
/** 名稱的線路格式（NSEC3 的雜湊用） */
const wireName = (n) => dnsNorm(n).split('.').filter(Boolean).map((l) => String.fromCharCode(l.length) + l).join('') + '\0';
const B32 = '0123456789ABCDEFGHIJKLMNOPQRSTUV';
const b32hex = (s) => { let bits = '', o = ''; for (const c of s) bits += c.charCodeAt(0).toString(2).padStart(8, '0'); for (let k = 0; k < bits.length; k += 5) o += B32[parseInt(bits.slice(k, k + 5), 2)]; return o; };
/** NSEC3 的雜湊（RFC 5155：SHA-1，再加鹽重複 iter 次），base32hex */
export function nsec3Hash(name, salt = '-', iter = 0) {
  const x = salt === '-' ? '' : salt.match(/../g).map((v) => String.fromCharCode(parseInt(v, 16))).join('');
  let h = sha1(wireName(name) + x);
  for (let k = 0; k < iter; k++) h = sha1(h + x);
  return b32hex(h);
}
/** 雜湊附近的另一個（NSEC3 夾住一個名稱的前後兩筆）：第 4 個字（到頂了就再後面一個）往前或往後一個，再後面是編的 */
function near(h, d, seed) {
  let k = 3;
  while (h[k] === (d < 0 ? '0' : 'V')) k++;
  return h.slice(0, k) + B32[B32.indexOf(h[k]) + d] + b32hex(sha1(seed)).slice(k + 1);
}

const two = (n) => String(n).padStart(2, '0');
/** RRSIG 的時間（UTC）：20260105040000 */
const stamp = (sec) => { const x = new Date(sec * 1000); return `${x.getUTCFullYear()}${two(x.getUTCMonth() + 1)}${two(x.getUTCDate())}${two(x.getUTCHours())}${two(x.getUTCMinutes())}${two(x.getUTCSeconds())}`; };
/**
 * 簽一組記錄。生效的時間照各區域重簽的習慣：Cloudflare 的線上簽章是「前後 25 小時」，根一天兩次（04:00、16:00 UTC），
 * 其他的每過有效期的三分之一左右重簽一次（同一組記錄在重簽之前看到的都一樣）
 */
function rrsig(state, signer, name, type, ttl, orig = ttl) {
  const s = SIGNER[signer], now = Math.floor(simMs(state) / 1000), seed = `${signer}|${name}|${type}`;
  const every = s.val === 180000 ? 0 : signer === '' || signer === 'arpa' ? 43200 : Math.floor(s.val / 3), ph = every === 43200 ? 28800 : fnv(seed);
  const inc = every ? now - ((now + ph) % every) : now - 90000, exp = inc + s.val;
  const labels = name ? name.split('.').filter((x) => x !== '*').length : 0;
  return { type: 'RRSIG', name, ttl, value: `${type} ${s.alg} ${labels} ${orig} ${stamp(exp)} ${stamp(inc)} ${s.tag} ${signer}. ${fakeSig(seed + inc, s.len)}`, bytes: 18 + (signer ? signer.length + 2 : 1) + s.len };
}
const TYPE_NO = { A: 1, NS: 2, SOA: 6, PTR: 12, HINFO: 13, MX: 15, TXT: 16, AAAA: 28, LOC: 29, SRV: 33, NAPTR: 35, DS: 43, SSHFP: 44, RRSIG: 46, NSEC: 47, DNSKEY: 48, NSEC3PARAM: 51, TLSA: 52, CDS: 59, CDNSKEY: 60, ZONEMD: 63, SVCB: 64, HTTPS: 65, CAA: 257 };
/** 類型清單的位元圖有幾個位元組（RFC 4034 4.1.2：每 256 個類型一塊，開頭 2 個位元組） */
function typeBits(types) {
  const top = {};
  for (const t of types.split(' ')) { const n = TYPE_NO[t] ?? +t.slice(4), w = n >> 8; top[w] = Math.max(top[w] || 0, n & 255); }
  return Object.values(top).reduce((s, n) => s + 3 + (n >> 3), 0);
}
const nsec = (name, next, types, ttl) => ({ type: 'NSEC', name, ttl, value: `${next}. ${types}`, bytes: next.length + 2 + typeBits(types) });
/** 一筆 NSEC3 與它的簽章：of 是頂端（雜湊剛好相等）或被夾住的名稱 */
function nsec3(state, zone, of, apex) {
  const { ttl, n3 } = SIGNER[zone], h = nsec3Hash(of, n3.salt, n3.iter);
  const own = apex ? h : near(h, -1, 'a' + of), next = apex ? n3.next || near(h, 1, 'n' + of) : near(h, 1, 'b' + of);
  const name = `${n3.up ? own : own.toLowerCase()}.${zone}`, types = apex ? n3.types : n3.flags ? 'NS DS RRSIG' : 'NS';
  return [{ type: 'NSEC3', name, ttl, value: `${n3.hash} ${n3.flags} ${n3.iter} ${n3.salt} ${next} ${types}`, bytes: 6 + (n3.salt === '-' ? 0 : n3.salt.length / 2) + 20 + typeBits(types) }, rrsig(state, zone, name, 'NSEC3', ttl)];
}
/** NSEC3 的否定證明：頂端那一筆在前面；google、dev、app 的伺服器放在最後 */
const n3Proof = (state, zone, names) => { const a = nsec3(state, zone, zone, true), b = names.map((n) => nsec3(state, zone, n, false)); return (SIGNER[zone].n3.flags ? [a, ...b] : [...b, a]).flat(); };

/**
 * 帶 DO 的回答：照真的伺服器回的順序（委派是 NS、DS 與它的簽章，沒有 DS 的話是 NSEC / NSEC3 證明；NXDOMAIN 是 SOA、簽章、NSEC…）。
 * r 是 authReply 的結果；回傳 { ans, ns, size（位元組數，含 OPT）}
 */
export function authSec(state, sd, r) {
  const { zone, cut, name, type } = r.inet, { ans, ns, ar } = r.wireAns, S = SIGNER[zone], fake = madeUp(sd);
  if (zone == null || !S) return sized(r, ans, ns, ar);
  if (cut != null) {
    const c = zoneInfo(sd, cut, fake), out = [...ns];
    if (c.ds.length) {
      const ttl = c.dsTtl || 3600;
      for (const d of c.ds) { const [tag, alg, kind, dig] = d.split(' '); out.push({ type: 'DS', name: cut, ttl, value: `${tag} ${alg} ${kind} ${group(dig)}`, bytes: 4 + dig.length / 2 }); }
      out.push(rrsig(state, zone, cut, 'DS', ttl));
    } else if (S.n3) out.push(...n3Proof(state, zone, [cut]));
    else out.push(nsec(cut, NSEC_NEXT[cut] || revNext(cut), 'NS RRSIG NSEC', S.ttl), rrsig(state, zone, cut, 'NSEC', S.ttl));
    const real = TREE[cut];
    return { ans: [], ns: out, size: real && real.size ? real.size + wireName(name).length : sized(r, [], out, ar).size };
  }
  // 自己的區域：一組記錄（同一個名稱、同一種）後面接它的簽章
  if (ans.length) return sized(r, ans.flatMap((x, k) => (ans[k + 1] && ans[k + 1].name === x.name && ans[k + 1].type === x.type ? [x] : [x, rrsig(state, zone, x.name, x.type, x.ttl)])), ns, ar);
  if (!ns.length) return sized(r, ans, ns, ar);
  const soa = ns[0], sSoa = rrsig(state, zone, zone, 'SOA', soa.ttl, (REAL_ZONES[zone] || {}).ttl || 3600), nx = r.wireAns.rcode === 3;
  if (zone === '') {
    const gap = nx && ROOT_GAP[name.split('.').pop()], [a, b] = gap ? gap.split(' ') : [];
    const top = [nsec('', 'aaa', 'NS SOA RRSIG NSEC DNSKEY ZONEMD', 86400), rrsig(state, '', '', 'NSEC', 86400)];
    return sized(r, [], [soa, sSoa, ...(gap ? [nsec(a, b, 'NS DS RRSIG NSEC', 86400), rrsig(state, '', a, 'NSEC', 86400)] : []), ...top], ar);
  }
  if (S.n3) return sized(r, [], [soa, sSoa, ...(nx ? n3Proof(state, zone, [name.split('.').slice(-1 - zone.split('.').length).join('.'), `*.${zone}`]) : nsec3(state, zone, zone, true))], ar);
  // Cloudflare 的線上簽章：不回 NXDOMAIN，回「這個名稱有，但沒有你要的類型」(RFC 4470 的做法)，下一個名稱是 \000.<名稱>
  if (S.val === 180000) return sized({ ...r, wireAns: { ...r.wireAns, rcode: 0 } }, [], [soa, nsec(name, `\\000.${name}`, nx ? 'RRSIG NSEC TYPE128' : 'A PTR HINFO TXT AAAA LOC SRV NAPTR TYPE37 SSHFP RRSIG NSEC TLSA TYPE53 TYPE55 TYPE61 SVCB HTTPS TYPE256 CAA'.split(' ').filter((t) => t !== type).join(' '), S.ttl || 1800), sSoa, rrsig(state, zone, name, 'NSEC', S.ttl || 1800)], ar);
  const ttl = S.ttl || soa.ttl, one = (n, next, types) => [nsec(n, next, types, ttl), rrsig(state, zone, n, 'NSEC', ttl)];
  if (zone === 'dns.google') return sized(r, [], [soa, sSoa, ...one(zone, '_dmarc.dns.google', 'A NS SOA TXT AAAA RRSIG NSEC DNSKEY CDS CAA'), ...(nx ? one('dns64.dns.google', '*.p.dns.google', 'AAAA RRSIG NSEC') : [])], ar);
  const sub = name.split('.').slice(-1 - zone.split('.').length).join('.'), gap = nx && (REV_GAP[name.split('.').slice(1).join('.')] || [revNext(sub, -1), revNext(sub)]);
  return sized(r, [], [soa, sSoa, ...one(zone, `0.0.${zone}`, 'NS SOA RRSIG NSEC DNSKEY'), ...(gap ? one(gap[0], gap[1], 'NS RRSIG NSEC') : [])], ar);
}
/** 文件用的位址（RFC 5737）在 /8 的區域裡前後是誰（實際問到的） */
const REV_GAP = {
  '2.0.192.in-addr.arpa': ['199.0.192.in-addr.arpa', '20.0.192.in-addr.arpa'], '100.51.198.in-addr.arpa': ['99.50.198.in-addr.arpa', '102.51.198.in-addr.arpa'], '113.0.203.in-addr.arpa': ['103.0.203.in-addr.arpa', '12.0.203.in-addr.arpa'],
};
/** 反查區域裡的下一個名稱（文字的順序）：10 → 100、16 → 160、30 → 31；d = -1 是上一個 */
function revNext(z, d = 1) { const [a, ...rest] = z.split('.'), n = +a; return [d < 0 ? Math.max(0, n - 1) : n && n * 10 < 256 ? n * 10 : n + 1, ...rest].join('.'); }
/** 根的 NS 的簽章（公共 DNS 回 `. NS` 的時候帶的，dig +trace 的第一段） */
export const rootNsSig = (state, ttl) => rrsig(state, '', '', 'NS', ttl, 518400);
/** 問權威伺服器的往返時間（毫秒）：照量的，同一個區域的每一台差一點 */
export const authMs = (r) => { const m = r.inet && r.inet.zone != null ? AUTH_MS[r.inet.zone] ?? (/^198\.18\./.test(fmtIp(r.inet.ip)) ? 12 : AUTH_MS_DEF) : AUTH_MS_DEF; return m + (fnv(String(r.inet && r.inet.ip)) % 5); };
/** 整個回答的位元組數：名稱照真的壓縮，DO 多的那幾筆照各自的資料 */
function sized(r, ans, ns, ar) {
  return { ans, ns, size: dnsMsgSize({ name: r.inet.name, ans, ns, ar }, { udp: 1232 }), rcode: r.wireAns.rcode };
}
