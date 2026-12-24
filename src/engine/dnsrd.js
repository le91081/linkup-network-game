// 不遞迴的查詢（dig +norecurse：查詢的標頭沒有 RD）：伺服器只回自己的區域與快取裡有的，不替人去問別人。
// 快取裡沒有的話每一種伺服器不一樣（公共 DNS 是 2026-12-24 實際問到的）：Google 回 SERVFAIL；Cloudflare 回 SERVFAIL，OPT 帶 EDE 0 說明原因；
// HiNet 與 BIND 回「最接近的委派」（NOERROR、沒有答案，AUTHORITY 是它知道的最深那個區域的 NS：BIND 的 query.c，快取裡連根都沒有就用 root hints）；
// dnsmasq 不從快取回答（怕被人試出快取裡有什麼），照樣把查詢轉給上游。
//
// 伺服器快取了什麼：state.dyn.dnsSrv[哪一台] = { '名稱|類型': { exp, … } }，有人請它遞迴查過、TTL 還沒到的都算。
// 哪一台：公共 DNS 是 'ip:<位址>'，關卡的 DNS 伺服器（有轉送的 BIND）是 'dev:<設備>'
import { isDnsServer, isSecondary, zoneFor, zoneOrigin, dnsNorm } from './dns.js';
import { fmtIp } from './ip.js';
import { fmtIp6 } from './ip6.js';
import { resolverOf } from './dnsneg.js';
import { TREE, cutOf, nsRecs } from './dnstree.js';

const ipKey = (ip) => 'ip:' + (typeof ip === 'bigint' ? fmtIp6(ip) : fmtIp(ip));
const KEEP = 60; // 一台伺服器最多記幾筆
/** 請伺服器遞迴的查詢有了答案（或確定沒有）：回答的公共 DNS、替用戶端轉送的 BIND 都會記進快取。via 是回答的那一台 { dev, ip } */
export function remember(state, devId, name, type, r, q) {
  if (!r.via || r.dead || r.servfail || r.refused || r.referral || r.wireAns) return;
  const dev = state.devices[devId], sd = state.devices[r.via.dev], keys = [];
  if (sd && sd.kind === 'internet' && r.via.ip != null) keys.push(ipKey(r.via.ip));
  if (dev && isDnsServer(dev) && dev.dnsForward && !zoneFor(dev, name)) keys.push('dev:' + devId);
  if (!keys.length) return;
  const ans = q.ans || [], ns = ans.length && r.ok ? [] : q.ns || [], now = state.clock || 0;
  const ttl = Math.min(...[...ans, ...ns].map((x) => +x.ttl || 0));
  if (!(ttl > 0) || ttl === Infinity) return;
  const all = ((state.dyn ||= {}).dnsSrv ||= {});
  for (const k of keys) {
    const c = (all[k] ||= {});
    delete c[`${dnsNorm(name)}|${type}`]; // 重新放到最後面
    c[`${dnsNorm(name)}|${type}`] = { t: now, exp: now + ttl, ok: !!r.ok, nodata: !!r.nodata, ans, ns, rcode: r.ok || r.nodata ? 0 : 3, ad: !!r.ad, ...(r.dnssec ? { dnssec: r.dnssec } : {}), ...(r.ok ? {} : { reason: r.reason }) };
    for (const x of Object.keys(c)) if (c[x].exp <= now) delete c[x];
    for (const x of Object.keys(c).slice(0, -KEEP)) delete c[x];
  }
}
/** 快取裡還有效的回答：TTL 是還剩幾秒 */
function cached(state, key, name, type) {
  const now = state.clock || 0, e = (((state.dyn || {}).dnsSrv || {})[key] || {})[`${dnsNorm(name)}|${type}`];
  if (!e || e.exp <= now) return null;
  const age = Math.floor(now - e.t), dec = (rs) => rs.map((x) => ({ ...x, ttl: Math.max(0, x.ttl - age) }));
  return { ok: e.ok, nodata: e.nodata, fromCache: true, reason: e.reason, ...(e.dnssec ? { dnssec: e.dnssec } : {}), wireAns: { ans: dec(e.ans), ns: dec(e.ns), rcode: e.rcode, aa: false, ad: e.ad } };
}
/** 快取裡根或上層區域的 NS 還剩多久：HiNet 最多記一天，BIND 照原本的 */
export const cutNs = (state, zone, cap) => { const t = Math.min(TREE[zone].ttl, cap); return nsRecs(zone, t - (Math.floor(state.clock || 0) % Math.floor(t / 2))); };
const ZTXT = (z) => (z ? ` ${z} 的` : '根') + '伺服器';
/** 公共 DNS 上這個名稱是不是一直都有人在查（照真的做的網域）：快取裡一定有 */
const popular = (name) => { const z = cutOf(name); return z.includes('.') && z !== 'in-addr.arpa'; };

/**
 * 不遞迴的查詢問到 sd（server 是問的位址）：回傳 null 是照一般的方式回答（自己的區域、大家都在查的名稱、dnsmasq 轉給上游），
 * 不然是 { ok, nodata, servfail, referral（委派的區域）, ede…, reason, wireAns（線路上的 ans、ns、rcode、aa、ad）}
 */
export function nonRecursive(state, sd, server, name, type) {
  if (sd.kind === 'internet') {
    const hit = cached(state, ipKey(server), name, type), who = resolverOf(server);
    if (hit) return hit;
    if (popular(name)) return null;
    if (who !== 'hinet') {
      const text = who === 'cloudflare' ? { ede: 0, edeText: 'Other', edeExtra: 'no local cache to fulfill non recursive (RD=0) request' } : {};
      return { ok: false, servfail: true, ...text, reason: `這台公共 DNS 的快取裡沒有 ${name}：查詢沒有請它遞迴（+norecurse），它就不去問別人，回 SERVFAIL。先照一般的方式查一次，答案進了快取就問得到`, wireAns: { ans: [], ns: [], rcode: 2, aa: false, ad: false } };
    }
    return referral(state, name, cutOf(name), 86400, '這台公共 DNS');
  }
  if (!isDnsServer(sd) || !sd.dnsForward || zoneFor(sd, name)) return null;
  const hit = cached(state, 'dev:' + sd.id, name, type);
  // BIND 對不遞迴的查詢會在 AUTHORITY 附上它知道的最接近的 NS（minimal-responses 的預設是 no-auth-recursive）；轉送器的回答裡沒有 NS，只有開機時問過的根
  if (hit) return { ...hit, wireAns: { ...hit.wireAns, ns: hit.ok ? cutNs(state, '', 518400) : hit.wireAns.ns } };
  return referral(state, name, '', 518400, sd.name);
}
const referral = (state, name, zone, cap, who) => ({
  ok: false, referral: zone || '.', wireAns: { ans: [], ns: cutNs(state, zone, cap), rcode: 0, aa: false, ad: false },
  reason: `${who} 的快取裡沒有 ${name}：查詢沒有請它遞迴（+norecurse），它就不去問別人，只回最接近的委派 (referral)。AUTHORITY 的 NS 是${ZTXT(zone)}：要自己往下問的話，下一步就是問它們`,
});

/** 這台伺服器自己的區域的 NS：主要伺服器是 ns1，每台次要伺服器再多一個（權威伺服器回答不遞迴的查詢時放在 AUTHORITY） */
export function zoneNs(state, sd, name) {
  const z = sd && isDnsServer(sd) ? zoneFor(sd, name) : null;
  if (!z) return null;
  const n = 1 + Object.values(state.devices).filter((d) => isSecondary(d) && zoneOrigin(d) === z).length;
  return Array.from({ length: n }, (_, k) => ({ type: 'NS', name: z, value: `ns${k + 1}.${z}`, ttl: 3600 }));
}
