// DNS 伺服器回答裡的 EDNS（OPT）與查不到的時候 AUTHORITY 放的 SOA（NXDOMAIN 與 NODATA）。
// 公共 DNS 的值是 2026-12-23 用 dig 9.18 的查法（RD、OPT udp 1232、8 位元組的 COOKIE）實際問 Google、Cloudflare、HiNet 量到的；
// 各區域的 SOA 是同一天直接問權威伺服器（RD=0）拿的（TTL 是區域裡原本的值，不是快取剩下的）。
// BIND 9.18 照 bin/named/server.c（內建的空區域、max-ncache-ttl）與 lib/ns 的 COOKIE；dnsmasq 2.89 照 forward.c（轉送的回答照上游的原樣）
import { fmtIp } from './ip.js';
import { fmtIp6 } from './ip6.js';

/** 公共 DNS 是哪一家：IPv4 與 IPv6 的位址 */
const RESOLVERS = {
  '8.8.8.8': 'google', '8.8.4.4': 'google', '2001:4860:4860::8888': 'google', '2001:4860:4860::8844': 'google',
  '1.1.1.1': 'cloudflare', '1.0.0.1': 'cloudflare', '2606:4700:4700::1111': 'cloudflare', '2606:4700:4700::1001': 'cloudflare',
  '168.95.1.1': 'hinet', '168.95.192.1': 'hinet', '2001:b000:168::1': 'hinet',
};
export const resolverOf = (ip) => (ip == null ? null : RESOLVERS[typeof ip === 'bigint' ? fmtIp6(ip) : typeof ip === 'number' ? fmtIp(ip) : String(ip)] || null);

/**
 * 回答裡的 OPT：udp 是伺服器自己的 EDNS 大小，cookie 是會回 RFC 7873 的伺服器 COOKIE（BIND 的格式，RFC 9018）。
 * Google 512、Cloudflare 1232，兩家都不回 COOKIE；HiNet 1232 + COOKIE（BIND 的格式）；沒量過的公共 DNS 當成 1232、不回 COOKIE。
 * BIND 9.18：edns-udp-size 1232、answer-cookie yes。dnsmasq 2.89：自己（快取）回答的是 EDNS_PKTSZ 4096、沒有 COOKIE；轉送的照上游的（大於 4096 才改成 4096）
 */
const RESOLVER_EDNS = { google: { udp: 512 }, cloudflare: { udp: 1232 }, hinet: { udp: 1232, cookie: true } };
export const resolverEdns = (who) => RESOLVER_EDNS[who] || { udp: 1232 };
export const BIND_EDNS = { udp: 1232, cookie: true };
export const DNSMASQ_EDNS = { udp: 4096 };
export const dnsmasqPass = (up) => (up ? { ...up, udp: Math.min(up.udp, 4096) } : DNSMASQ_EDNS);

// ── 各區域的 SOA ──
// serial：e 是 Unix 時間（com 這種每幾分鐘換一次）、d 是 YYYYMMDDnn、m 是 YYMMDDHHMM（sg、kr），照遊戲的時間往前推（跟量的那一刻差多少就差多少）；沒寫的是固定的數字
const MEASURED = Date.UTC(2026, 11, 23, 6, 20, 51); // 量的那一刻（1797961251）
const Z = (ttl, mname, rname, serial, refresh, retry, expire, minimum, kind) => ({ ttl, mname, rname, serial, refresh, retry, expire, minimum, kind });
const VS = 'nstld.verisign-grs.com', DONUTS = 'hostmaster.donuts.email', CRR = 'ns-tld1.charlestonroadregistry.com', GCD = 'cloud-dns-hostmaster.google.com', GD = 'admin.tldns.godaddy', TWN = 'snw.twnic.net.tw', CNIC = 'hostmaster.centralnic.net';
export const REAL_ZONES = {
  '': Z(86400, 'a.root-servers.net', VS, 2026122201, 1800, 900, 604800, 86400, 'd'),
  arpa: Z(86400, 'a.root-servers.net', VS, 2026122201, 1800, 900, 604800, 86400, 'd'),
  'in-addr.arpa': Z(3600, 'b.in-addr-servers.arpa', 'nstld.iana.org', 2026120324, 1800, 900, 604800, 3600, 'd'),
  com: Z(900, 'a.gtld-servers.net', VS, 1797960919, 1800, 900, 604800, 900, 'e'),
  net: Z(900, 'a.gtld-servers.net', VS, 1797960919, 1800, 900, 604800, 900, 'e'),
  org: Z(3600, 'v0n0.pir-ns.org', DONUTS, 1797960865, 7200, 900, 1209600, 3600, 'e'),
  io: Z(3600, 'a0.nic.io', DONUTS, 1797960835, 7200, 900, 1209600, 3600, 'e'),
  edu: Z(900, 'a.edu-servers.net', VS, 1797961234, 1800, 900, 604800, 900, 'e'),
  gov: Z(300, 'a.ns.gov', 'dns.cloudflare.com', 1797960905, 3600, 900, 604800, 300, 'e'),
  info: Z(3600, 'a0.info.afilias-nst.info', DONUTS, 1797960781, 7200, 900, 1209600, 3600, 'e'),
  biz: Z(900, 'a.gtld.biz', GD, 1797960848, 1800, 300, 604800, 1800, 'e'),
  ai: Z(3600, 'v0n0.nic.ai', DONUTS, 1797960631, 7200, 900, 1209600, 3600, 'e'),
  me: Z(3600, 'a0.nic.me', DONUTS, 1797960703, 7200, 900, 1209600, 3600, 'e'),
  tv: Z(900, 'a.nic.tv', GD, 1797960932, 1800, 300, 604800, 1800, 'e'),
  cc: Z(86400, 'ac1.nstld.com', 'info.verisign-grs.com', 1797961207, 1800, 900, 604800, 86400, 'e'),
  us: Z(900, 'a.cctld.us', GD, 1797960533, 1800, 300, 604800, 1800, 'e'),
  uk: Z(172800, 'dns1.nic.uk', 'hostmaster.nic.uk', 1797961222, 7200, 900, 2419200, 10800, 'e'),
  jp: Z(86400, 'z.dns.jp', 'root.dns.jp', 1797960602, 3600, 900, 1814400, 900, 'e'),
  de: Z(86400, 'f.nic.de', 'dns-operations.denic.de', 1797961236, 7200, 7200, 3600000, 7200, 'e'),
  google: Z(21600, CRR, GCD, 1, 21600, 3600, 259200, 900),
  dev: Z(21600, CRR, GCD, 1, 21600, 3600, 259200, 300),
  app: Z(21600, CRR, GCD, 101427, 21600, 3600, 259200, 900),
  co: Z(900, 'ns0.centralnic.net', CNIC, 1759830569, 900, 1800, 6048000, 3600),
  xyz: Z(900, 'ns0.centralnic.net', CNIC, 3000869663, 900, 1800, 6048000, 3600),
  cn: Z(86400, 'a.dns.cn', 'root.cnnic.cn', 2035736158, 7200, 3600, 2419200, 21600),
  hk: Z(900, 'ns3.hkirc.net.hk', 'hostmaster.hkirc.net.hk', 2075055440, 1800, 900, 1209600, 86400),
  sg: Z(86400, 'ds.sgnic.sg', 'dna.sgnic.sg', 2612221730, 2700, 1800, 2419200, 3600, 'm'),
  kr: Z(86400, 'g.dns.kr', 'domain-manager.nic.or.kr', 2612221208, 3600, 900, 604800, 900, 'm'),
  tw: Z(900, 'a.dns.tw', TWN, 2011116457, 3600, 900, 1296000, 900),
  'com.tw': Z(900, 'a.twnic.net.tw', TWN, 2006429706, 3600, 900, 604800, 900),
  'net.tw': Z(900, 'a.twnic.net.tw', TWN, 1999213934, 3600, 900, 604800, 900),
  'org.tw': Z(900, 'a.twnic.net.tw', TWN, 1999648130, 6600, 900, 604800, 900),
  'edu.tw': Z(300, 'edudns-m1.edu.tw', 'abuse.moe.edu.tw', 2013554264, 14400, 1440, 3600000, 300),
  'gov.tw': Z(86400, 'a.twnic.net.tw', 'hostmaster.hinet.net', 2013045075, 600, 1800, 2419200, 43200),
  'idv.tw': Z(900, 'a.twnic.net.tw', TWN, 201432826, 3600, 900, 3600000, 900),
  // 遊戲照真的做的網域
  'example.com': Z(1800, 'elliott.ns.cloudflare.com', 'dns.cloudflare.com', 2422151317, 10000, 2400, 604800, 1800),
  'example.org': Z(1800, 'katelyn.ns.cloudflare.com', 'dns.cloudflare.com', 2422149896, 10000, 2400, 604800, 1800),
  'google.com': Z(60, 'ns1.google.com', 'dns-admin.google.com', 1049791880, 900, 900, 1800, 60),
  'dns.google': Z(21600, 'ns1.zdns.google', GCD, 1, 21600, 3600, 259200, 300),
  'wikipedia.org': Z(3600, 'ns0.wikimedia.org', 'hostmaster.wikimedia.org', 2026112518, 43200, 7200, 1209600, 3600, 'd'),
  'wikimedia.org': Z(600, 'ns0.wikimedia.org', 'hostmaster.wikimedia.org', 2026122209, 43200, 7200, 1209600, 600, 'd'),
  'cloudflare-dns.com': Z(1800, 'ns1.cloudflare-dns.com', 'dns.cloudflare.com', 2423026026, 10000, 2400, 604800, 1800),
  'amazonaws.com': Z(900, 'dns-external-route53.us-east-1.amazonaws.com', 'hostmaster.amazon.com', 2017224478, 180, 60, 604800, 900),
  'terraform.io': Z(900, 'ns-1228.awsdns-25.org', 'awsdns-hostmaster.amazon.com', 1, 7200, 900, 1209600, 86400),
  // 反查：文件用的位址所在的 /8（Google 帶這個；Cloudflare 什麼都不帶）
  '192.in-addr.arpa': Z(86400, 'z.arin.net', 'dns-ops.arin.net', 2017042137, 1800, 900, 691200, 10800),
  '198.in-addr.arpa': Z(86400, 'z.arin.net', 'dns-ops.arin.net', 2017042957, 1800, 900, 691200, 10800),
  '203.in-addr.arpa': Z(3600, 'ns.apnic.net', 'read-txt-record-of-zone-first-dns-admin.apnic.net', 3006154554, 7200, 1800, 604800, 3600),
  '64.100.in-addr.arpa': Z(3600, 'sns.dns.icann.org', 'noc.dns.icann.org', 2026120300, 7200, 3600, 604800, 3600, 'd'),
};

/** 照遊戲的時間換 serial（見上面 REAL_ZONES 的說明） */
function serialAt(z, ms) {
  const dt = Math.round((ms - MEASURED) / 1000), two = (n) => String(n).padStart(2, '0');
  if (z.kind === 'e') return Math.max(1, z.serial + dt);
  if (z.kind === 'd' || z.kind === 'm') {
    const s = String(z.serial);
    const at = z.kind === 'd' ? Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)) : Date.UTC(2000 + +s.slice(0, 2), +s.slice(2, 4) - 1, +s.slice(4, 6), +s.slice(6, 8), +s.slice(8, 10));
    const x = new Date(Math.min(at + (ms - MEASURED), ms));
    return z.kind === 'd' ? +(`${x.getUTCFullYear()}${two(x.getUTCMonth() + 1)}${two(x.getUTCDate())}` + s.slice(8))
      : +`${two(x.getUTCFullYear() % 100)}${two(x.getUTCMonth() + 1)}${two(x.getUTCDate())}${two(x.getUTCHours())}${two(x.getUTCMinutes())}`;
  }
  return z.serial;
}

// 私有、本機、CGNAT 與文件用的反查（BIND 的 empty_zones 裡 IPv4 的那些；0、127、255 是 Ubuntu 的 named.conf.default-zones 自己的區域，不在這裡）
const EMPTY4 = [
  '10', ...Array.from({ length: 16 }, (_, k) => `${16 + k}.172`), '168.192', ...Array.from({ length: 64 }, (_, k) => `${64 + k}.100`),
  '254.169', '2.0.192', '100.51.198', '113.0.203',
].map((x) => x + '.in-addr.arpa');
/** 這個反查的名稱落在哪一個「不該送上網際網路」的區域（BIND 的空區域；沒有就是 null） */
export const emptyZoneOf = (name) => EMPTY4.find((z) => name === z || name.endsWith('.' + z)) || null;
const PRIVATE4 = (z) => /^(10|(1[6-9]|2\d|3[01])\.172|168\.192|254\.169)\.in-addr\.arpa$/.test(z);

/** 一筆 SOA（線路上的 q.ns 用的格式） */
const soaRec = (name, ttl, z, ms) => ({ type: 'SOA', name, value: { mname: z.mname, rname: z.rname, serial: serialAt(z, ms), refresh: z.refresh, retry: z.retry, expire: z.expire, minimum: z.minimum }, ttl });

/**
 * 公共 DNS 查不到的時候 AUTHORITY 放的 SOA（RFC 2308：TTL 是 min(SOA 的 TTL, minimum)）；回傳 null 是不放。
 * 名稱：照量過的區域找最深的那一個（TLD 不存在的 .example、.local、.invalid 這些是根）；遊戲裡虛構的網域沒有自己的區域，用 TLD 的。
 * 反查：私有位址 Google、Cloudflare 都不放；HiNet 是它自己的空區域（localhost. . 1 28800 7200 604800 86400，TTL 86400）；
 * 文件用的位址與 CGNAT：Google 放 /8 那一層（或 64.100.in-addr.arpa），Cloudflare 不放，HiNet 是空區域。HiNet 的 TTL 最多 3600（它的 max-ncache-ttl）
 */
export function resolverNeg(who, name, ms) {
  const q = String(name).toLowerCase().replace(/\.$/, '');
  const empty = emptyZoneOf(q);
  if (empty) {
    if (who === 'hinet') return soaRec(empty, 86400, { mname: 'localhost', rname: '', serial: 1, refresh: 28800, retry: 7200, expire: 604800, minimum: 86400 }, ms);
    if (who !== 'google' || PRIVATE4(empty)) return null;
  }
  const labels = q.split('.');
  let zone = '';
  for (let k = 0; k < labels.length; k++) { const z = labels.slice(k).join('.'); if (REAL_ZONES[z]) { zone = z; break; } }
  const z = REAL_ZONES[zone];
  const ttl = Math.min(z.ttl, z.minimum, who === 'hinet' ? 3600 : Infinity);
  return soaRec(zone, ttl, z, ms);
}

/** BIND 9.18 內建的空區域（server.c 的 add_soa）：SOA 是 <區域>. . 0 28800 7200 604800 86400、TTL 86400，名稱是大寫的 IN-ADDR.ARPA */
export function bindEmptyNeg(name) {
  const z = emptyZoneOf(String(name).toLowerCase().replace(/\.$/, ''));
  if (!z) return null;
  const up = z.replace(/in-addr\.arpa$/, 'IN-ADDR.ARPA');
  return { type: 'SOA', name: up, value: { mname: up, rname: '', serial: 0, refresh: 28800, retry: 7200, expire: 604800, minimum: 86400 }, ttl: 86400 };
}
/** BIND 做轉送 / 遞迴時快取的否定回答：TTL 最多 max-ncache-ttl（預設 10800） */
export const bindNegCap = (rec) => (rec ? { ...rec, ttl: Math.min(rec.ttl, 10800) } : null);

/**
 * 伺服器 COOKIE（RFC 9018，BIND 與 HiNet 的格式）：版本 1、保留 3 個位元組、時間（秒）、8 個位元組的雜湊；用戶端 COOKIE 是 dig 每次執行自己挑的 8 個位元組。
 * 回傳十六進位（小寫，dig 照 %02x 印）
 */
export function cookieHex(seed, sec) {
  let h = 2166136261;
  for (let k = 0; k < seed.length; k++) h = Math.imul(h ^ seed.charCodeAt(k), 16777619) >>> 0;
  // xorshift32：先把整個種子雜湊過，每個位元組才不會只有種子不一樣的那幾個跟著變
  const hex = (n) => { let s = ''; for (let k = 0; k < n; k++) { h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0; s += (h >>> 24).toString(16).padStart(2, '0'); } return s; };
  const client = hex(8);
  return { client, server: '01000000' + (sec >>> 0).toString(16).padStart(8, '0') + hex(8) };
}

/**
 * 整個 DNS 回答的位元組數（dig 的 MSG SIZE rcvd）：標頭、問題、ANSWER、AUTHORITY 與 ADDITIONAL（q.ans、q.ns、q.ar：engine/sim/resolve.js 標在線路上的），最後是 OPT。
 * 名稱照真的伺服器壓縮（RFC 1035 4.1.4：後面一樣的部分用指標指回前面出現過的，不分大小寫；CNAME、PTR、NS、MX、SOA 的資料裡的名稱也壓）。
 * opt：{ udp, cookie, ede: { code, text }, nsid }；extra：沒有標在線路上的記錄（dig +dnssec 的 RRSIG、dnskey）各自的位元組數
 */
export function dnsMsgSize(q, opt = null, extra = []) {
  const dict = new Map();
  let len = 12;
  const name = (n) => {
    const labels = String(n || '').toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
    for (let k = 0; k < labels.length; k++) {
      const suf = labels.slice(k).join('.');
      if (dict.has(suf)) { len += 2; return; }
      if (len < 0x4000) dict.set(suf, len);
      len += 1 + labels[k].length;
    }
    len += 1;
  };
  name(q.name); len += 4;
  for (const r of [...(q.ans || []), ...(q.ns || []), ...(q.ar || [])]) {
    name(r.name); len += 10;
    const v = r.value;
    if (r.bytes != null) len += r.bytes; // DS、RRSIG、NSEC…（engine/dnsauth.js）：資料裡的名稱不壓縮
    else if (r.type === 'A') len += 4;
    else if (r.type === 'AAAA') len += 16;
    else if (r.type === 'MX') { len += 2; name(v); }
    else if (r.type === 'TXT') len += 1 + Math.min(255, String(v).length);
    else if (r.type === 'SOA') { name(v.mname); name(v.rname); len += 20; }
    else name(v); // CNAME、PTR、NS
  }
  for (const n of extra) len += n;
  if (opt) len += 11 + (opt.cookie ? 4 + 8 + 16 : 0) + (opt.ede ? 4 + 2 + (opt.ede.extra || '').length : 0) + (opt.nsid ? 4 + opt.nsid.length : 0);
  return len;
}

// ── 有沒有簽章（回答的 ad 旗標）：2026-12-23 問 Google 與 Cloudflare 量的，兩家一樣 ──
const SIGNED = ['example.com', 'example.org', 'dns.google', 'cloudflare-dns.com', 'one.one.one.one'];
// 沒有簽章的區域；其他量過的區域自己的 SOA 都驗證得過
const UNSIGNED = ['google.com', 'wikipedia.org', 'wikimedia.org', 'amazonaws.com', 'terraform.io', '64.100.in-addr.arpa'];
// NXDOMAIN 也驗證得過的區域；com、tw 這些 TLD 用 NSEC3 opt-out，沒有委派的名稱驗證不了
const SIGNED_NEG = [...SIGNED, '', 'arpa', 'in-addr.arpa', 'gov', 'google', 'dev', 'app', 'edu.tw', '192.in-addr.arpa', '198.in-addr.arpa', '203.in-addr.arpa'];
/** 這個名稱的記錄有沒有簽章（反查只有 Quad9 的 9.9.9.9 與 IANA 的 224.0.0.x 有） */
export const signedName = (n) => { const q = String(n).toLowerCase().replace(/\.$/, ''); return SIGNED.some((z) => q === z || q.endsWith('.' + z)) || /^(9\.9\.9\.9|\d+\.0\.0\.224)\.in-addr\.arpa$/.test(q); };
/** 否定回答（AUTHORITY 是這個區域的 SOA）驗不驗證得過；沒有 SOA 的（私有位址的反查）不行 */
export const signedNeg = (rec) => !!rec && SIGNED_NEG.includes(rec.name);
/** 區域自己的 SOA 有沒有簽章 */
export const signedSoa = (zone) => REAL_ZONES[zone] != null && !UNSIGNED.includes(zone);

/** 量過的區域自己的 SOA（dig soa 問公共 DNS 的回答）：TTL 是區域裡的 SOA 的 TTL；沒有這個區域是 null */
export function realSoa(zone, ms) {
  const k = String(zone).toLowerCase().replace(/\.$/, ''), z = REAL_ZONES[k];
  return z ? soaRec(k, z.ttl, z, ms) : null;
}
