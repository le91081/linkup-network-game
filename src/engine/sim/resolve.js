// 名稱解析：DNS 查詢、用戶端快取、CNAME
// （從 sim.js 拆出來的一部分；其他程式一律從 engine/sim.js 引入，不直接引入這裡）
import { INET_TTL, cacheGet, cachePut, isDnsServer, serverAnswer, isSecondary, secExpired, sigOf, dnssecCheck, zoneOrigin, zoneSerial, soaOf, dnsNorm, SIG_LIFE } from '../dns.js';
import { fmtIp, parseIp } from '../ip.js';
import { fmtIp6, parseIp6, parseCidr6, net6 } from '../ip6.js';
import { transact6 } from '../sim6.js';
import { noRouteReason } from './forward.js';
import { transact } from './transact.js';
import { dnsfVerdict, DNS_BLOCK_IP } from '../utm.js';
import { dnsSized } from '../wire.js';
import { SIM_EPOCH } from '../ops.js';
import { resolverOf, resolverEdns, BIND_EDNS, DNSMASQ_EDNS, dnsmasqPass, resolverNeg, bindEmptyNeg, bindNegCap } from '../dnsneg.js';

/** 查詢送到了，但那台沒有在聽 UDP 53，而且它回的 ICMP Port Unreachable 送得回來：馬上就知道（connection refused），不用等到逾時 */
const refusedBy = (r) => !!(r && r.closed && r.unr && r.unr.code === 'U');

function devDns(dev) {
  for (const i of dev.ifaces) if (i.rt.dns && i.rt.dns.length && i.rt.link) return i.rt.dns;
  return [];
}
/** IPv6 的 DNS 伺服器（DHCPv6 給的）：只有 IPv6 的電腦就用它 */
function devDns6(dev) {
  for (const i of dev.ifaces) if (i.rt.v6 && i.rt.v6.dns && i.rt.v6.dns.length && i.rt.link) return i.rt.v6.dns;
  return [];
}

/**
 * 網際網路上有完整紀錄的名稱（inet.rr = { 名稱: { cname, a, aaaa, ttl } }）：沿著 CNAME 走到最後。
 * 回傳 { chain（別名，依序）, ttls（每一筆 CNAME 的 TTL）, final, a, aaaa, ttl（最後那個名稱的 TTL）}；不是這種名稱回傳 null
 */
function inetRr(sd, name) {
  const rr = (sd.inet && sd.inet.rr) || {};
  let n = dnsNorm(String(name));
  if (!rr[n]) return null;
  const chain = [], ttls = [];
  for (let k = 0; rr[n] && rr[n].cname && k < 8; k++) { chain.push(n); ttls.push(rr[n].ttl ?? INET_TTL); n = dnsNorm(rr[n].cname); }
  const x = rr[n] || {};
  return { chain, ttls, final: n, a: x.a ?? sd.inet.dns[n] ?? null, aaaa: x.aaaa ?? (sd.inet.dns6 || {})[n] ?? null, ttl: x.ttl ?? INET_TTL };
}

const fnv = (s) => { let h = 0x811c9dc5; for (let n = 0; n < s.length; n++) { h ^= s.charCodeAt(n); h = Math.imul(h, 0x01000193) >>> 0; } return h >>> 0; };
/** 網際網路上委派出去的區域（公司自己架權威伺服器的網域）：inet.zones = { 區域: { ns: [IP…], ds: { tag } | null } } */
function delegationOf(inet, name) {
  const q = dnsNorm(name);
  const hit = Object.keys((inet.inet && inet.inet.zones) || {}).filter((z) => q === dnsNorm(z) || q.endsWith('.' + dnsNorm(z))).sort((a, b) => b.length - a.length)[0];
  return hit ? { origin: dnsNorm(hit), ...inet.inet.zones[hit] } : null;
}
/** 會做 DNSSEC 驗證的公共 resolver（Google Public DNS、Cloudflare）；關卡可以用 inet.validate 改 */
const validators = (inet) => (inet.inet.validate || ['8.8.8.8', '1.1.1.1']).map(parseIp);

// ── 線路上的 DNS 內容 ──
// tcpdump 與匯出的 .pcap 要看得到查的是什麼、回了什麼：查詢的這段時間送出去的 UDP 53 都標上同一個物件（engine/wire.js 的 onHop），
// 查完再把答案（或 NXDOMAIN、SERVFAIL）補上去，訊框的長度跟著重算（engine/pcap.js 的 dnsPayload 照它組出位元組）。
// 伺服器轉送給上游的那一段是另一次查詢，標的是它自己的物件

function dnsMark(state, name, qtype) {
  const q = { name: dnsNorm(String(name)), qtype, ans: null, ns: null, rcode: 0, aa: false };
  Object.defineProperty(q, 'refs', { value: [], enumerable: false }); // 記下來的訊框（不存檔）
  const dyn = (state.dyn ||= {}), prev = dyn.dnsQ;
  dyn.dnsQ = q;
  return { q, done: () => { dyn.dnsQ = prev; } };
}
/**
 * 查不到的時候 Authority 放的 SOA（NXDOMAIN 與 NODATA 都是）：權威伺服器自己的區域裡的名稱才有。
 * TTL 是 min(SOA 的 TTL 3600, minimum)（RFC 2308）；cap：替別人遞迴的伺服器快取的上限（HiNet 3600、BIND 的 max-ncache-ttl 10800）
 */
function zoneNeg(sd, name, cap = Infinity) {
  const origin = sd && isDnsServer(sd) ? zoneOrigin(sd) : '', q = dnsNorm(String(name));
  if (!origin || !(q === origin || q.endsWith('.' + origin))) return null;
  const soa = soaOf(sd);
  return { type: 'SOA', name: origin, value: { mname: `ns1.${origin}`, rname: `hostmaster.${origin}`, serial: zoneSerial(sd), ...soa }, ttl: Math.min(soa.minimum, 3600, cap) };
}
/** 回答的 Authority（r.neg：查不到的時候的 SOA；r.negAa：是權威伺服器自己的區域） */
function negAuth(q, r) {
  if (!r.neg) return;
  q.ns = [r.neg];
  if (r.negAa) q.aa = true;
}
/** 回答的伺服器的 EDNS（engine/dnsneg.js）：公共 DNS 照是哪一家、關卡的 BIND、家用路由器的 dnsmasq（轉送的再照上游的換掉） */
const ednsOf = (sd, ip) => (sd.kind === 'internet' ? resolverEdns(resolverOf(ip)) : isDnsServer(sd) ? BIND_EDNS : sd.dnsProxy ? DNSMASQ_EDNS : { udp: 1232 });
const simMs = (state) => SIM_EPOCH + (state.clock || 0) * 1000;
function dnsAnswer(state, q, r, six) {
  if (r.ok && !r.cached && !r.doh) {
    const ttl = Math.max(0, Math.round(r.ttl ?? INET_TTL)), c = r.dnsChain || { chain: [], final: r.canonical || q.name };
    const seq = [...c.chain, c.final || q.name].map((x) => dnsNorm(String(x)));
    // CNAME 有自己的 TTL 的話用它的（dnsChain.ttls），不然跟位址一樣
    q.ans = seq.slice(0, -1).map((n, k) => ({ type: 'CNAME', name: n, value: seq[k + 1], ttl: c.ttls && c.ttls[k] != null ? c.ttls[k] : ttl }));
    q.ans.push({ type: six ? 'AAAA' : 'A', name: seq[seq.length - 1], value: six ? fmtIp6(r.ip6) : fmtIp(r.ip), ttl });
    q.aa = !!r.auth;
  } else if (!r.ok) {
    q.rcode = r.servfail ? 2 : r.nodata ? 0 : /NXDOMAIN|找不到/.test(r.reason || '') ? 3 : 2;
    if (q.rcode !== 2) negAuth(q, r);
  }
  dnsSized(q);
}

/** 名稱解析：回傳 { ok, ip, reason, failDev, log, hops }。opts.server：直接問這台（dig @伺服器）；opts.cd：不做 DNSSEC 驗證（dig +cd）；opts.at：查詢已經在這台伺服器上了（回傳多一個 wire） */
export function resolveName(state, devId, name, depth = 0, opts = {}) {
  const six = opts.type === 'AAAA';
  if (!six && parseIp(name) != null) return resolveName0(state, devId, name, depth, opts);
  const m = dnsMark(state, name, six ? 'AAAA' : 'A');
  let r;
  try { r = resolveName0(state, devId, name, depth, opts); } finally { m.done(); }
  dnsAnswer(state, m.q, r, six);
  // 線路上的回答（RCODE、記錄、AA、Authority）：engine/udpsrv.js 照它組位元組（opts.at），dig 照它算 MSG SIZE
  Object.defineProperty(r, 'wire', { value: m.q, enumerable: false, configurable: true });
  return r;
}
function resolveName0(state, devId, name, depth = 0, opts = {}) {
  const dev = state.devices[devId];
  const log = [], hops = [];
  const six = opts.type === 'AAAA'; // 查 AAAA（IPv6 位址）
  const lit = parseIp(name);
  if (lit != null && !six) return { ok: true, ip: lit, log, hops };
  const lit6 = six ? parseIp6(name) : null;
  if (lit6 != null) return { ok: true, ip6: lit6, log, hops };
  const show = (x) => (six ? fmtIp6(x.ip6) : fmtIp(x.ip));
  name = String(name).trim().toLowerCase();
  // edns：回答的伺服器的 OPT；neg / negAa：查不到的時候 Authority 的 SOA（engine/dnsneg.js）
  let edns = null, neg = null, negAa = false;
  const more = () => ({ ...(edns ? { edns } : {}), ...(neg ? { neg, negAa } : {}) });
  const fail = (reason, failDev = devId) => {
    log.push({ dev: failDev, kind: 'drop', text: reason });
    return { ok: false, reason, failDev, log, hops, ...more() };
  };
  if (depth > 3) return fail('DNS 查詢迴圈');
  // 瀏覽器自己的 DNS over HTTPS（Firefox 的 DoH）：名稱改用 HTTPS 送到 DoH 伺服器，不看系統的快取。路上的防火牆只看到一條 TCP 443：
  // DNS 過濾看不到裡面的查詢（FortiOS 7.0 起，政策開了 deep-inspection 才解得開）。連不上 DoH 伺服器就退回系統的 DNS（strict 的除外）
  // dev.doh = { app, host, ip, strict }；只有瀏覽器（opts.browser）會用，dig / nslookup / ping 照樣用系統的 DNS
  const doh = opts.browser && opts.server == null && !six && dev.doh && dev.doh.on !== false ? dev.doh : null;
  if (doh) {
    const dip = parseIp(doh.ip || ''), app = doh.app || '瀏覽器';
    log.push({ dev: devId, kind: 'dns', text: `${app} 開了 DNS over HTTPS：用 HTTPS 向 ${doh.host}（${doh.ip}）查詢 ${name}` });
    const t = dip == null ? null : transact(state, devId, { proto: 'tcp', dst: dip, dport: 443, host: doh.host });
    if (t) { log.push(...t.log); hops.push(...t.hops); }
    const sd = t && t.ok ? state.devices[t.responder] : null;
    if (sd && sd.kind === 'internet') {
      let ip = parseIp(sd.inet.dns[name] || '');
      if (ip == null) return fail(`DoH 伺服器回覆：找不到 ${name} (NXDOMAIN)`, sd.id);
      const fg = t.deep && state.devices[t.deep.dev], pol = fg && fg.policies[t.deep.rule - 1];
      const v = pol && pol.dnsf ? dnsfVerdict(state, fg, pol, t.deep.rule, name) : null;
      if (v) { log.push({ dev: fg.id, kind: v.block ? 'drop' : 'dns', text: `deep-inspection 解開了 DoH 的 HTTPS，${v.note}` }); if (v.block) ip = parseIp(DNS_BLOCK_IP); }
      else log.push({ dev: devId, kind: 'dns', text: `${name} = ${fmtIp(ip)}（經由 DoH 查到：路上的 DNS 過濾看不到這個查詢）` });
      return { ok: true, ip, ttl: 60, doh: true, log, hops };
    }
    const why = t ? t.reason : `DoH 伺服器的位址「${doh.ip}」不對`;
    if (doh.strict) return fail(`${app} 只用 DoH（不退回系統的 DNS），可是連不上 ${doh.host}：${why}`, t ? t.failDev : devId);
    log.push({ dev: devId, kind: 'dns', text: `連不上 DoH 伺服器（${why}）：${app} 退回系統的 DNS` });
  }
  // 快取：TTL 還沒到就直接用，不會再問伺服器（伺服器上的記錄改了也看不到）
  // nslookup 不看快取，直接問伺服器（所以 nslookup 看到新的位址，瀏覽器卻還連到舊的）
  const hit = !opts.nocache && cacheGet(state, dev, name, six ? 'AAAA' : 'A');
  if (hit) {
    log.push({ dev: devId, kind: 'dns', text: `${name} 的 ${six ? 'AAAA' : 'A'} 在 DNS 快取裡：${show(hit)}（還有 ${Math.ceil(hit.exp - state.clock)} 秒才到期，不會向伺服器查詢）` });
    return { ok: true, ip: hit.ip, ...(six ? { ip6: hit.ip6 } : {}), cached: true, alias: hit.alias, canonical: hit.canonical || name, log, hops };
  }
  const servers = opts.server != null ? [opts.server] : devDns(dev), servers6 = servers.length ? [] : devDns6(dev);
  if (!servers.length && !servers6.length) {
    // 沒有 DNS 伺服器可問（systemd-resolved 沒有上游）：getaddrinfo 回 EAI_AGAIN（Temporary failure in name resolution），不是「找不到」
    const up4 = dev.ifaces.some((i) => i.rt.ip != null && i.rt.link && i.rt.src !== 'apipa'), up6 = hasGlobal6(state, dev);
    const f = fail(up4 || up6
      ? `${dev.name} 沒有設定 DNS 伺服器，無法把 ${name} 轉成 IP 位址${up4 ? '' : '（只有 IPv6 的話，DNS 伺服器要由 RA 的 RDNSS 選項或 DHCPv6 給，或自己設定）'}`
      : noRouteReason(state, dev, 0));
    f.noServer = true;
    return f;
  }
  const server = servers[0] ?? servers6[0], v6t = !servers.length;
  log.push({ dev: devId, kind: 'dns', text: `向 DNS 伺服器 ${v6t ? fmtIp6(server) : fmtIp(server)} 查詢 ${name}${six ? ' 的 AAAA（IPv6 位址）' : ''}${v6t ? '（用 IPv6 查詢）' : ''}` });
  // opts.at：查詢已經送到這台了（nmap 的腳本自己組的 DNS 封包，engine/udpsrv.js 的 dnsLookup），不再走一次用戶端到伺服器的路
  const r = opts.at != null ? { ok: true, log: [], hops: [], responder: opts.at } : v6t ? transact6(state, devId, server, { proto: 'udp', dport: 53 }) : transact(state, devId, { proto: 'udp', dst: server, dport: 53, qname: name });
  log.push(...r.log); hops.push(...r.hops);
  if (!r.ok) return { ok: false, reason: `DNS 查詢失敗：${r.reason}`, failDev: r.failDev, log, hops, ...(refusedBy(r) ? { connRefused: true, serverIp: server } : {}) };
  const sd = state.devices[r.responder], who = sd.kind === 'internet' ? resolverOf(server) : null;
  edns = ednsOf(sd, server);
  if (sd.kind === 'internet') neg = resolverNeg(who, name, simMs(state));
  let ip = null, ip6 = null, ttl = INET_TTL, alias = null, auth = false, canonical = name, nodata = false, fwdNodata = false, sec = null;
  let dnsChain = null; // 回答裡的 CNAME 一路到最後的名稱（線路上的 DNS 內容用）
  const servfail = (reason, extra = {}) => { log.push({ dev: sd.id, kind: 'drop', text: reason }); return { ok: false, servfail: true, reason, failDev: sd.id, log, hops, serverIp: server, ...(edns ? { edns } : {}), ...extra }; };
  const del = sd.kind === 'internet' ? delegationOf(sd, name) : null;
  if (del) {
    // 公共 resolver 遞迴查詢：去問這個區域的權威伺服器（每台用戶端照雜湊固定先問其中一台，問不到或驗證失敗再換下一台）
    const validating = !opts.cd && validators(sd).includes(server);
    const host = (sd.inet.hosts || []).find((h) => parseIp(h.ip) === server);
    const start = fnv(devId + '|' + name) % del.ns.length, order = [...del.ns.slice(start), ...del.ns.slice(0, start)];
    const tried = [];
    let got = null, bogus = null;
    for (const nsTxt of order) {
      const t = transact(state, sd.id, { proto: 'udp', dst: parseIp(nsTxt), dport: 53, srcIp: server, quiet: true });
      if (!t.ok) { tried.push(`${nsTxt} 問不到（${t.reason}）`); continue; }
      const ad = state.devices[t.responder];
      if (!isDnsServer(ad) || zoneOrigin(ad) !== del.origin) { tried.push(`${nsTxt}（${ad.name}）不是 ${del.origin} 的權威伺服器 (REFUSED)`); continue; }
      if (secExpired(state, ad)) { tried.push(`${nsTxt}（${ad.name}）回 SERVFAIL：次要伺服器超過 expire 都沒有轉送成功，資料不再有效`); continue; }
      const sig = sigOf(state, ad), v = validating ? dnssecCheck(state, del.ds, sig) : { status: 'unchecked' };
      if (v.status === 'bogus') { bogus ||= v; tried.push(`${nsTxt}（${ad.name}）的回答 DNSSEC 驗證失敗：${v.why}`); continue; }
      got = { ad, nsTxt, sig, v };
      break;
    }
    log.push({ dev: sd.id, kind: 'dns', text: `${host ? host.name : fmtIp(server)} 遞迴查詢：${del.origin} 委派給 ${del.ns.join('、')}${validating ? '（這個 resolver 會做 DNSSEC 驗證）' : ''}` });
    for (const x of tried) log.push({ dev: sd.id, kind: 'dns', text: x });
    if (!got) return servfail(`${host ? host.name : fmtIp(server)} 回 SERVFAIL：${tried.join('；')}`, bogus ? { ede: bogus.ede, edeText: bogus.edeText, dnssecWhy: bogus.why } : {});
    const a = serverAnswer(got.ad, name, six ? 'AAAA' : 'A');
    neg = zoneNeg(got.ad, name, who === 'hinet' ? 3600 : Infinity); // 公共 DNS 轉述權威伺服器的否定回答（不是 aa）
    log.push({ dev: got.ad.id, kind: 'dns', text: `權威伺服器 ${got.ad.name}（${got.nsTxt}，serial ${zoneSerial(got.ad)}）回答${got.v.status === 'secure' ? '，簽章驗證通過 (AD)' : ''}` });
    sec = { status: got.v.status, sig: got.sig, ds: del.ds || null, ns: got.nsTxt, nsDev: got.ad.id };
    if (a.nx) return fail(`DNS 伺服器回覆：找不到 ${name} (NXDOMAIN)`, got.ad.id);
    ip = a.ip ?? null; ip6 = a.ip6 ?? null; ttl = a.ttl; canonical = a.final; if (a.chain.length) alias = a.chain[0];
    dnsChain = { chain: a.chain, final: a.final };
  } else if (isSecondary(sd) && secExpired(state, sd)) {
    return servfail(`${sd.name} 回 SERVFAIL：它是 ${zoneOrigin(sd)} 的次要伺服器，超過 expire（${Math.round((sd.dnsSecondary.zone ? +sd.dnsSecondary.zone.expire || 604800 : 604800) / 86400)} 天）都沒有從主要伺服器轉送成功，資料不再有效`);
  } else if (sd.kind === 'internet' && inetRr(sd, name)) {
    // 有 CNAME 的名稱：回答裡先是別名（各自的 TTL），最後是位址
    const w = inetRr(sd, name);
    if (six) ip6 = parseIp6(w.aaaa || ''); else ip = parseIp(w.a || '');
    nodata = six && w.a != null && w.aaaa == null;
    ttl = w.ttl; canonical = w.final;
    if (w.chain.length) { alias = w.chain[0]; dnsChain = { chain: w.chain, final: w.final, ttls: w.ttls }; log.push({ dev: sd.id, kind: 'dns', text: `${w.chain.join(' → ')} 是 ${w.final} 的別名 (CNAME)` }); }
  } else if (sd.kind === 'internet') { if (six) ip6 = parseIp6((sd.inet.dns6 || {})[name] || ''); else ip = parseIp(sd.inet.dns[name] || ''); nodata = six && !!sd.inet.dns[name]; }
  else if (sd.dnsProxy) {
    log.push({ dev: sd.id, kind: 'dns', text: `${sd.name} 代為向上游 DNS 查詢` });
    const up = resolveName(state, sd.id, name, depth + 1, six ? { type: 'AAAA' } : {});
    log.push(...up.log); hops.push(...up.hops);
    // dnsmasq：快取裡有的自己回答（它自己的 OPT），轉送的回答照上游的原樣（OPT、Authority 都是上游的）
    edns = up.cached ? DNSMASQ_EDNS : dnsmasqPass(up.edns); neg = up.neg || null; negAa = false;
    // 上游問不到（不是 NXDOMAIN / 沒有 AAAA 這種真的回答）：代理回給用戶端的是 SERVFAIL
    if (!up.ok) return { ok: false, reason: up.reason, failDev: up.failDev, log, hops, nodata: up.nodata, ...(upServfail(up) ? { servfail: true } : {}), ...more() };
    ip = up.ip; ip6 = up.ip6 ?? null; dnsChain = up.dnsChain || null;
  } else if (isDnsServer(sd)) {
    const a = serverAnswer(sd, name, six ? 'AAAA' : 'A');
    neg = zoneNeg(sd, name); negAa = !!neg;
    if (!a.nx) {
      ip = a.ip ?? null; ip6 = a.ip6 ?? null; ttl = a.ttl; auth = true;
      canonical = a.final; dnsChain = { chain: a.chain, final: a.final };
      if (a.chain.length) { alias = a.chain[0]; log.push({ dev: sd.id, kind: 'dns', text: `${a.chain.join(' → ')} 是 ${a.final} 的別名 (CNAME)` }); }
    } else {
      // 自己的區域裡沒有：開了轉送 (forwarder) 的話，用伺服器自己的 DNS 設定往上游查
      if (sd.dnsForward && serverAnswer(sd, name).nx) {
        log.push({ dev: sd.id, kind: 'dns', text: `${sd.name} 的區域裡沒有 ${name}，轉送給上游的 DNS 伺服器查詢` });
        const up = resolveName(state, sd.id, name, depth + 1, six ? { type: 'AAAA', nocache: true } : { nocache: true });
        log.push(...up.log); hops.push(...up.hops);
        // 自己區域以外的名稱：上游的否定回答（BIND 快取最多 max-ncache-ttl）
        if (!up.ok && !negAa) neg = bindNegCap(up.neg);
        if (up.ok) { ip = up.ip ?? null; ip6 = up.ip6 ?? null; dnsChain = up.dnsChain || null; } else if (!six) { const f = fail(up.reason, up.failDev); if (upServfail(up)) f.servfail = true; return f; }
        else {
          // 上游說「名稱存在，但沒有 AAAA」：照實回給用戶端（DNS64 也許還能用 A 記錄合成）
          fwdNodata = !!up.nodata;
          const last = log[log.length - 1];
          if (last && last.kind === 'drop') last.kind = 'dns';
        }
      }
      if (six && ip6 == null) nodata = !!a.nodata || !serverAnswer(sd, name).nx || fwdNodata;
    }
    // DNS64：名稱只有 IPv4（A）的話，用 NAT64 的前綴 + IPv4 位址合成一個 AAAA
    if (six && ip6 == null && sd.dns64) {
      const c = parseCidr6(sd.dns64);
      const a4 = serverAnswer(sd, name, 'A');
      let v4 = a4.nx ? null : a4.ip;
      if (v4 == null && sd.dnsForward) {
        const upA = resolveName(state, sd.id, name, depth + 1, { nocache: true });
        log.push(...upA.log); hops.push(...upA.hops);
        if (upA.ok) v4 = upA.ip;
      }
      if (c && c.bits === 96 && v4 != null) {
        ip6 = net6(c.ip, c.bits) | BigInt(v4 >>> 0);
        nodata = false;
        log.push({ dev: sd.id, kind: 'dns', text: `DNS64：${name} 沒有 AAAA，用 A 記錄 ${fmtIp(v4)} 合成 ${fmtIp6(ip6)}（前綴 ${sd.dns64}）` });
      }
    }
  }
  if (r.dnsf && !six && ip != null) {
    const fg = state.devices[r.dnsf.dev], v = fg && dnsfVerdict(state, fg, fg.policies[r.dnsf.rule - 1], r.dnsf.rule, name);
    if (v) { log.push({ dev: fg.id, kind: v.block ? 'drop' : 'dns', text: v.note }); if (v.block) { ip = parseIp(DNS_BLOCK_IP); ttl = 60; } }
  }
  if (six ? ip6 == null : ip == null) {
    if (six) { const r = fail(`DNS 伺服器回覆：${name} 沒有 IPv6 位址（${nodata ? '名稱存在，但沒有 AAAA 記錄' : '找不到這個名稱'}）`, sd.id); r.nodata = nodata; return r; }
    return fail(`DNS 伺服器回覆：找不到 ${name} (NXDOMAIN)`, sd.id);
  }
  log.push({ dev: devId, kind: 'dns', text: `${name} ${six ? 'AAAA ' : ''}= ${six ? fmtIp6(ip6) : fmtIp(ip)}（TTL ${ttl} 秒${opts.nocache ? '' : '，記進快取'}）` });
  if (!opts.nocache) cachePut(state, dev, name, six ? { ip6, ttl, alias, canonical, srv: sd.id } : { ip, ttl, alias, canonical, srv: sd.id });
  // 直接問權威伺服器：帶著它自己的簽章（dig +dnssec 印得出 RRSIG）
  if (!sec && isDnsServer(sd)) { const sig = sigOf(state, sd); if (sig) sec = { status: 'auth', sig, ns: fmtIp(server), nsDev: sd.id }; }
  return { ok: true, ip, ...(six ? { ip6 } : {}), ttl, alias, canonical, auth, server: sd.id, serverIp: server, log, hops, ...(sec ? { dnssec: sec } : {}), ...(dnsChain ? { dnsChain } : {}), ...(edns ? { edns } : {}) };
}

/**
 * 次要伺服器的區域轉送（每次重算時看一次）：照 refresh / retry 的間隔用 UDP 53 問主要伺服器的 SOA，
 * serial 比自己的大才用 TCP 53 做 AXFR；主要伺服器開了 notify，serial 一變就送 NOTIFY 叫次要伺服器馬上來拿。
 * 結果寫回次要伺服器的 d.dnsSecondary.zone（等於它存在硬碟上的區域檔），過程記在 state.dyn.dnsX[設備]
 */
export function dnsXferTick(state, { force = null, axfr = false } = {}) {
  const now = state.clock || 0, X = (state.dyn.dnsX ||= {}), down = state.down || {};
  for (const S of Object.values(state.devices)) {
    if (!isSecondary(S)) { delete X[S.id]; continue; }
    if (down[S.id]) continue;
    const c = S.dnsSecondary, x = (X[S.id] ||= { check: -1e9, err: '', log: [] });
    const mIp = parseIp(c.master || '');
    const note = (t) => { x.log = [...(x.log || []).slice(-7), { t: now, text: t }]; };
    if (mIp == null) { x.err = `master 的位址「${c.master}」格式不對`; continue; }
    const soa = c.zone ? { ...soaOf({}), ...Object.fromEntries(['refresh', 'retry', 'expire'].filter((k) => +c.zone[k] > 0).map((k) => [k, +c.zone[k]])) } : soaOf({});
    // NOTIFY：主要伺服器上的 serial 變了，而且它開了 notify，就送一個 NOTIFY 給次要伺服器（UDP 53）
    let due = force === S.id || now >= x.check + (x.err ? soa.retry : soa.refresh);
    // 主要伺服器是誰、它看到的次要伺服器位址（中間有 VIP / NAT）：上一次 SOA 查詢記下來的
    const M0 = x.mdev && state.devices[x.mdev];
    if (!due && M0 && M0.dnsZone && M0.dnsZone.notify && zoneSerial(M0) > zoneSerial(S) && x.notified !== zoneSerial(M0) && !down[M0.id]) {
      const sIp = x.seen != null ? x.seen : S.ifaces.map((i) => i.rt && i.rt.ip).find((v) => v != null);
      const n = sIp != null && transact(state, M0.id, { proto: 'udp', dst: sIp, dport: 53, quiet: true });
      x.notified = zoneSerial(M0);
      if (n && n.ok) { due = true; note(`收到 ${M0.name} 的 NOTIFY（serial ${zoneSerial(M0)}）`); } else note(`${M0.name} 送出的 NOTIFY 沒有送到（${n ? n.reason : '這台沒有 IP'}）`);
    }
    if (!due) { state.rt.pending.push({ at: x.check + (x.err ? soa.retry : soa.refresh), dev: S.id, kind: 'dns', text: `${S.name}：下一次問主要伺服器的 SOA` }); continue; }
    x.check = now;
    // 1. SOA 查詢（UDP 53）
    const q = transact(state, S.id, { proto: 'udp', dst: mIp, dport: 53, quiet: true });
    if (!q.ok) { x.err = `SOA 查詢失敗：${q.reason}`; note(x.err); continue; }
    const M = state.devices[q.responder];
    if (!isDnsServer(M) || zoneOrigin(M) !== dnsNorm(c.origin)) { x.err = `${M.name} 不是 ${c.origin} 的主要伺服器（REFUSED）`; note(x.err); continue; }
    x.mdev = M.id; x.seen = q.seenSrc ?? q.srcIp ?? null;
    const ms = zoneSerial(M), mine = zoneSerial(S);
    // 主要伺服器自動重新簽章過（BIND 重簽時 serial 會加一）：次要伺服器手上的簽章已經舊了，也要重新拿
    const msig = sigOf(state, M), resigned = !!(c.zone && msig && msig.auto && (!c.zone.dnssec || +c.zone.dnssec.until < msig.until - SIG_LIFE / 2));
    if (c.zone && ms <= mine && !resigned && !(axfr && force === S.id)) {
      // serial 沒變：不用轉送，但主要伺服器還在，expire 的計時重新開始
      c.zone.at = now; x.err = '';
      note(`SOA serial ${ms}，和自己的一樣${ms < mine ? '（主要伺服器的 serial 比較小！次要伺服器不會倒回去）' : ''}：不轉送`);
      continue;
    }
    // 2. AXFR（TCP 53）：主要伺服器的 allow-transfer 要有這台的位址
    const t = transact(state, S.id, { proto: 'tcp', dst: mIp, dport: 53, quiet: true });
    if (!t.ok) { x.err = `AXFR 失敗（TCP 53）：${t.reason}`; note(x.err); continue; }
    const src = t.seenSrc ?? t.srcIp ?? S.ifaces.map((i) => i.rt && i.rt.ip).find((v) => v != null); // 主要伺服器看到的來源（中間有 NAT 的話是轉換後的）
    const allow = M.dnsZone ? (M.dnsZone.xfer || []) : [];
    if (!allow.some((a) => a === 'any' || parseIp(a) === src)) { x.err = `AXFR 被拒絕：${M.name} 的 allow-transfer 沒有 ${fmtIp(src)}（Transfer refused / REFUSED）`; note(x.err); continue; }
    const sig = sigOf(state, M), msoa = soaOf(M);
    c.zone = { serial: ms, records: JSON.parse(JSON.stringify(serverRecords(M))), at: now, refresh: msoa.refresh, retry: msoa.retry, expire: msoa.expire, ...(sig ? { dnssec: { on: true, ksk: sig.ksk, zsk: sig.zsk, alg: sig.alg, until: sig.until } } : {}) };
    x.err = ''; x.last = now;
    note(`從 ${M.name} 做 AXFR：serial ${mine} → ${ms}，${c.zone.records.length} 筆記錄（Transfer status: success）`);
  }
}
/** 在這台的終端機問某台伺服器某個區域的 SOA（dig soa）；問的是公共 resolver 的話，它替你問權威伺服器 */
export function dnsSoa(state, devId, zone, opts = {}) {
  const dev = state.devices[devId];
  const server = opts.server ?? devDns(dev)[0];
  if (server == null) return { ok: false, reason: `${dev.name} 沒有設定 DNS 伺服器`, log: [], hops: [] };
  const r = transact(state, devId, { proto: 'udp', dst: server, dport: 53, quiet: true });
  if (!r.ok) return { ok: false, dead: true, reason: `DNS 查詢失敗：${r.reason}`, log: r.log, hops: r.hops, serverIp: server, ...(refusedBy(r) ? { connRefused: true } : {}) };
  let sd = state.devices[r.responder], auth = true;
  if (sd.kind === 'internet') {
    const del = delegationOf(sd, zone);
    if (!del) return { ok: false, nx: true, reason: `找不到 ${zone} 的 SOA`, log: r.log, hops: r.hops, serverIp: server };
    auth = false;
    let hit = null;
    for (const ns of del.ns) { const t = transact(state, sd.id, { proto: 'udp', dst: parseIp(ns), dport: 53, srcIp: server, quiet: true }); if (t.ok && isDnsServer(state.devices[t.responder]) && !secExpired(state, state.devices[t.responder])) { hit = state.devices[t.responder]; break; } }
    if (!hit) return { ok: false, servfail: true, reason: `${del.origin} 的權威伺服器都問不到`, log: r.log, hops: r.hops, serverIp: server };
    sd = hit;
  }
  if (!isDnsServer(sd) || zoneOrigin(sd) !== dnsNorm(zone)) return { ok: false, refused: true, reason: `${sd.name} 不是 ${zone} 的權威伺服器`, log: r.log, hops: r.hops, serverIp: server };
  if (secExpired(state, sd)) return { ok: false, servfail: true, reason: `${sd.name} 是次要伺服器，資料已經過了 expire`, log: r.log, hops: r.hops, serverIp: server };
  const z = isSecondary(sd) ? sd.dnsSecondary.zone : null, soa = z ? { refresh: +z.refresh || 3600, retry: +z.retry || 600, expire: +z.expire || 604800, minimum: 300 } : soaOf(sd);
  return { ok: true, auth, serial: zoneSerial(sd), soa, origin: zoneOrigin(sd), server: sd.id, serverIp: server, log: r.log, hops: r.hops, sig: sigOf(state, sd) };
}
/** dig axfr：從這台用 TCP 53 向伺服器要整個區域（伺服器的 allow-transfer 要有這台的位址） */
export function dnsAxfr(state, devId, zone, server) {
  const dev = state.devices[devId];
  const r = transact(state, devId, { proto: 'tcp', dst: server, dport: 53, quiet: true });
  if (!r.ok) return { ok: false, conn: true, reason: `TCP 53 連不上：${r.reason}`, log: r.log, hops: r.hops };
  const sd = state.devices[r.responder];
  if (!isDnsServer(sd) || zoneOrigin(sd) !== dnsNorm(zone)) return { ok: false, refused: true, reason: `${sd.name} 不是 ${zone} 的權威伺服器`, log: r.log, hops: r.hops };
  const src = r.seenSrc ?? r.srcIp ?? dev.ifaces.map((i) => i.rt && i.rt.ip).find((v) => v != null);
  const allow = isSecondary(sd) ? sd.dnsSecondary.xfer || [] : (sd.dnsZone && sd.dnsZone.xfer) || [];
  if (!allow.some((a) => a === 'any' || parseIp(a) === src)) return { ok: false, refused: true, reason: `${sd.name} 的 allow-transfer 沒有 ${src != null ? fmtIp(src) : '這台'}：拒絕區域轉送 (REFUSED)`, log: r.log, hops: r.hops };
  return { ok: true, records: serverRecords(sd), serial: zoneSerial(sd), soa: soaOf(sd), origin: zoneOrigin(sd), sig: sigOf(state, sd), server: sd.id, log: r.log, hops: r.hops };
}
const serverRecords = (d) => (d.dnsZone && d.dnsZone.records) || (isSecondary(d) ? (d.dnsSecondary.zone || {}).records || [] : []);

/**
 * nslookup -type=mx / 反查 (PTR)：直接問設定的第一台 DNS 伺服器（srv：指定問哪一台，nmap 的反查）。
 * 回傳 { ok, records, server, serverIp, reason, log, hops, q（DNS 的內容：擷取裡的訊框照它組位元組） }
 */
export function dnsQuery(state, devId, name, type, depth = 0, srv = null) {
  const m = dnsMark(state, name, type);
  let r;
  try { r = dnsQuery0(state, devId, name, type, depth, srv); } finally { m.done(); }
  if (r.ok) { m.q.ans = r.records.map((x) => ({ type: x.type || type, name: dnsNorm(String(x.name || name)), value: x.value, ttl: +x.ttl || INET_TTL, ...(x.pref != null ? { pref: x.pref } : {}) })); m.q.aa = !!r.auth; }
  else { m.q.rcode = r.servfail ? 2 : 3; if (!r.servfail) negAuth(m.q, r); }
  dnsSized(m.q);
  r.q = m.q;
  return r;
}
/** 網際網路上的反查：公共 DNS 的名稱、224.0.0.x（IANA 的 mcast.net），還有關卡裡網際網路主機的名稱（主機有 ptr 的照它，例如 Wikimedia 的 text-lb.eqsin.wikimedia.org） */
const PUBLIC_PTR = {
  '8.8.8.8': 'dns.google', '8.8.4.4': 'dns.google', '1.1.1.1': 'one.one.one.one', '1.0.0.1': 'one.one.one.one', '9.9.9.9': 'dns9.quad9.net',
  '224.0.0.1': 'all-systems.mcast.net', '224.0.0.2': 'all-routers.mcast.net', '224.0.0.5': 'ospf-all.mcast.net', '224.0.0.6': 'ospf-dsig.mcast.net',
  '224.0.0.9': 'rip2-routers.mcast.net', '224.0.0.10': 'igrp-routers.mcast.net', '224.0.0.13': 'pim-routers.mcast.net', '224.0.0.18': 'vrrp.mcast.net',
  '224.0.0.22': 'igmp.mcast.net', '224.0.0.251': 'mdns.mcast.net',
};
function inetPtr(sd, name) {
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
function dnsQuery0(state, devId, name, type, depth, srv) {
  const dev = state.devices[devId];
  const servers = srv != null ? [srv] : devDns(dev);
  if (!servers.length) return { ok: false, reason: `${dev.name} 沒有設定 DNS 伺服器`, log: [], hops: [] };
  const r = transact(state, devId, { proto: 'udp', dst: servers[0], dport: 53 });
  if (!r.ok) return { ok: false, reason: `DNS 查詢失敗：${r.reason}`, log: r.log, hops: r.hops, serverIp: servers[0], ...(refusedBy(r) ? { connRefused: true } : {}) };
  const sd = state.devices[r.responder];
  let edns = ednsOf(sd, servers[0]), neg = null, negAa = false;
  let a = isDnsServer(sd) ? serverAnswer(sd, name, type) : { nx: true };
  if (a.nx && isDnsServer(sd)) { neg = zoneNeg(sd, name); negAa = !!neg; }
  if (a.nx && sd.kind === 'internet' && type === 'PTR') { const rs = inetPtr(sd, name); if (rs) a = { records: rs }; }
  if (a.nx && sd.kind === 'internet') neg = resolverNeg(resolverOf(servers[0]), name, simMs(state));
  // BIND 有遞迴（設了轉送）的時候私有位址、CGNAT、文件用位址的反查由它內建的空區域回答（aa），不轉送（server.c 的 empty_zones）
  const empty = a.nx && !neg && isDnsServer(sd) && sd.dnsForward && type === 'PTR' ? bindEmptyNeg(name) : null;
  if (empty) { neg = empty; negAa = true; }
  // 自己的區域裡沒有、開了轉送：照伺服器自己的 DNS 設定往上游問（反查 224.0.0.5 這種公共的名稱）
  if (a.nx && !empty && depth < 3 && (sd.dnsForward || sd.dnsProxy) && sd.id !== devId) {
    const up = dnsQuery(state, sd.id, name, type, depth + 1);
    r.log.push(...up.log); r.hops.push(...up.hops);
    if (up.ok) a = { records: up.records, fwd: true };
    else if (!negAa) { neg = sd.dnsProxy ? up.neg || null : bindNegCap(up.neg); negAa = false; }
    if (sd.dnsProxy) edns = dnsmasqPass(up.edns); // dnsmasq 轉送的回答照上游的 OPT
  }
  if (!a.nx && !a.fwd && isDnsServer(sd)) a.auth = true;
  const more = { ...(edns ? { edns } : {}), ...(neg ? { neg, negAa } : {}) };
  return a.nx ? { ok: false, reason: `${sd.name} 找不到 ${name} 的 ${type} 記錄 (Non-existent domain)`, log: r.log, hops: r.hops, server: sd.id, serverIp: servers[0], ...more }
    : { ok: true, records: a.records, server: sd.id, serverIp: servers[0], log: r.log, hops: r.hops, ...(a.auth ? { auth: true } : {}), ...more };
}

/** 這台有沒有可以用的全域 IPv6 位址（RFC 6724 選來源位址：只有 link-local 的話，連全域的 IPv6 位址排在 IPv4 後面） */
/** 上游的失敗是不是「問不到」（轉送 / 代理的伺服器這時回 SERVFAIL），而不是 NXDOMAIN 或沒有 AAAA 這種真的回答 */
const upServfail = (up) => !up.nodata && !/NXDOMAIN|沒有 IPv6 位址/.test(up.reason || '');
/**
 * getaddrinfo 會不會回 EAI_AGAIN（Temporary failure in name resolution）：沒有 DNS 伺服器、DNS 伺服器問不到或拒絕、回了 SERVFAIL。
 * 其他的失敗（NXDOMAIN）是 EAI_NONAME（Name or service not known）
 */
export const eaiAgain = (r) => !!r && !r.ok && !r.nodata && (!!r.dead || !!r.noServer || !!r.servfail || !!r.connRefused || /逾時|沒有回應|連不到|失敗/.test(r.reason || ''));
export const hasGlobal6 = (state, dev) => !!state.v6 && dev.ifaces.some((i) => i.rt.v6 && i.rt.v6.addrs.some((a) => !a.rogue));

/**
 * getaddrinfo（AF_UNSPEC、沒有 AI_ADDRCONFIG —— tnftp、OpenSSH、wget 都這樣問）：一個名稱的所有位址，照 RFC 6724 的預設順序排好。
 * 這台有全域的 IPv6 位址就 IPv6（AAAA）在前、IPv4（A）在後；沒有的話 IPv4 在前（IPv6 的位址還是列出來，輪到它的時候連不出去）。
 * fam：4 / 6 只問那一種（-4 / -6）。有 IPv6 的關卡（state.v6）才問 AAAA。直接寫位址的話就是那一個。
 * 回傳 { ok, addrs: [{ v6, ip }], has6, log, hops } 或 { ok: false, reason, nodata（名稱存在，只是沒有那一種位址：No address associated with hostname）, dead（DNS 伺服器問不到：Temporary failure in name resolution）, log, hops }
 */
export function resolveAll(state, devId, name, fam = 0) {
  const dev = state.devices[devId], log = [], hops = [], has6 = hasGlobal6(state, dev);
  const lit = parseIp(String(name)), lit6 = parseIp6(String(name));
  if (lit != null || lit6 != null) return { ok: true, addrs: [lit6 != null ? { v6: true, ip: lit6 } : { v6: false, ip: lit }], has6, log, hops };
  const want4 = fam !== 6, want6 = fam === 6 || (fam !== 4 && !!state.v6);
  const r4 = want4 ? resolveName(state, devId, name) : null;
  if (r4) { log.push(...r4.log); hops.push(...r4.hops); }
  // DNS 伺服器根本問不到（逾時、被拒絕）：AAAA 也一樣問不到，不再問一次
  const dead = r4 && !r4.ok && (r4.connRefused || r4.noServer || /^DNS 查詢失敗/.test(r4.reason || '') || /沒有設定 DNS 伺服器/.test(r4.reason || ''));
  const r6 = want6 && !dead ? resolveName(state, devId, name, 0, { type: 'AAAA' }) : null;
  if (r6) { log.push(...r6.log); hops.push(...r6.hops); }
  const a4 = r4 && r4.ok ? [{ v6: false, ip: r4.ip }] : [], a6 = r6 && r6.ok ? [{ v6: true, ip: r6.ip6 }] : [];
  const addrs = has6 ? [...a6, ...a4] : [...a4, ...a6];
  if (addrs.length) return { ok: true, addrs, has6, log, hops };
  const why = fam === 6 ? r6 : r4 || r6;
  return { ok: false, reason: why ? why.reason : '找不到 ' + name, noServer: !!(why && why.noServer), servfail: !!(why && why.servfail), nodata: fam === 6 ? !!(r6 && r6.nodata) : false, dead: !!dead || (fam === 6 && !!r6 && /^DNS 查詢失敗/.test(r6.reason || '')), connRefused: !!(why && why.connRefused), failDev: why && why.failDev, log, hops };
}

/**
 * 用名稱連線（雙協定）：電腦有全域 IPv6 位址、名稱又有 AAAA 時優先用 IPv6（RFC 6724 的預設政策）。
 * spec.happy：瀏覽器 / curl 的 Happy Eyeballs（RFC 8305）— IPv6 連不上就改用 IPv4，會通但慢一點；ping 不會改用 IPv4。
 * spec.family：4 或 6 強制只用一種（ping -4 / ping -6）。
 * 回傳 { ok, family, ip, ip6, fallback, why, reason, res, log, hops }
 */
export function dualStack(state, devId, name, spec = {}) {
  const dev = state.devices[devId];
  const log = [], hops = [];
  const has6 = hasGlobal6(state, dev);
  const want6 = spec.family === 6 || (spec.family !== 4 && has6);
  const proto = spec.proto || 'icmp';
  // keep：連線建立之後先不關（curl 的明文 HTTP：要求與回應之後才送，sim/transact.js 的 httpExchange）
  const kp = spec.keep ? { keep: spec.keep } : {};
  const go4 = (r4, note) => {
    const res = transact(state, devId, { proto, dst: r4.ip, ...(proto !== 'icmp' ? { dport: spec.dport } : {}), ...kp });
    log.push(...res.log); hops.push(...res.hops);
    return { ok: res.ok, family: 4, ip: r4.ip, reason: res.reason, res, log, hops, ...note };
  };
  let r6 = null;
  if (want6) {
    r6 = resolveName(state, devId, name, 0, { type: 'AAAA', nocache: spec.nocache });
    log.push(...r6.log); hops.push(...r6.hops);
  }
  if (spec.family === 6) {
    if (!r6.ok) return { ok: false, family: 6, reason: r6.reason, log, hops };
  }
  if (r6 && r6.ok) {
    const t = transact6(state, devId, r6.ip6, proto === 'icmp' ? {} : { proto, dport: spec.dport, ...kp });
    log.push(...t.log); hops.push(...t.hops);
    // Happy Eyeballs 只看「連不連得上」：TCP 已經建立、之後資料過不來（PMTUD 黑洞）的話不會改用 IPv4
    if (t.ok || !spec.happy || t.phase === 'data') return { ok: t.ok, family: 6, ip6: r6.ip6, reason: t.reason, res: t, log, hops };
    // Happy Eyeballs：IPv6 等不到回應，兩百多毫秒後改試 IPv4
    log.push({ dev: devId, kind: 'info', text: `Happy Eyeballs：IPv6 ${fmtIp6(r6.ip6)} 沒有回應（${t.reason}），250 毫秒後改用 IPv4` });
    const r4 = resolveName(state, devId, name, 0, { nocache: spec.nocache });
    log.push(...r4.log); hops.push(...r4.hops);
    if (!r4.ok) return { ok: false, family: 6, ip6: r6.ip6, reason: t.reason, log, hops };
    return go4(r4, { ip6: r6.ip6, fallback: t.reason });
  }
  const r4 = resolveName(state, devId, name, 0, { nocache: spec.nocache });
  log.push(...r4.log); hops.push(...r4.hops);
  if (!r4.ok) return { ok: false, family: 4, reason: r4.reason, log, hops };
  return go4(r4, { why: !has6 ? '這台電腦沒有全域的 IPv6 位址' : r6 && !r6.ok ? `沒有 AAAA（${r6.reason}）` : '' });
}
