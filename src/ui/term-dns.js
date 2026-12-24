// Linux 主機的 DNS 工具：dig、delv（DNSSEC 驗證）、nslookup、host（BIND 9.18），以及 DNS 伺服器上的 rndc。
// 它們自己就是 DNS 用戶端，直接問 /etc/resolv.conf 裡的伺服器，不看、也不寫本機（systemd-resolved）的快取；ping、curl 這些才會用快取。
// dig 印的都是線路上的回答（engine/sim/resolve.js 標的 q：ans、ns、rcode、aa、ra、ad），不管是問 resolv.conf 的伺服器還是 @指定的
import { fmtIp, parseIp } from '../engine/ip.js';
import { fmtIp6, parseIp6 } from '../engine/ip6.js';
import { resolveName, eaiAgain, dnsQuery, dnsSoa, dnsAxfr, dnsXferTick, recompute } from '../engine/sim.js';
import { isDnsServer, isSecondary, zoneOrigin, zoneSerial, sigOf, secExpired, ptrName, SIG_LIFE } from '../engine/dns.js';
import { plainStamp } from '../engine/ops.js';
import { BIND_EDNS, resolverOf } from '../engine/dnsneg.js';
import { authSec, authMs, rootNsSig } from '../engine/dnsauth.js';
import { digOpt, printMessage, printStats, digSize, rrLine, rdText } from './dig-out.js';
import { digArgs } from './dig-args.js';
import { digTrace } from './dig-trace.js';

const TYPES = ['a', 'aaaa', 'soa', 'axfr', 'dnskey', 'ns', 'mx', 'ptr', 'txt', 'cname', 'any'];
export const DNSX_HELP = [
  '  dig @<伺服器> <名稱> [mx|soa|axfr|dnskey] [+dnssec] [+cd]   直接問某一台（反查是 dig @<伺服器> -x <IP>）；+dnssec 看簽章、+cd 不做驗證；axfr 要整個區域',
  '  dig +tcp <名稱>、dig +norecurse @<伺服器> <名稱>   用 TCP 53 問；不請伺服器遞迴（只回自己的區域與快取裡有的）',
  '  dig +trace <名稱>   不靠 DNS 伺服器的快取，從根伺服器開始一層一層問到權威伺服器（看委派在哪一層斷掉）',
  '  dig +noall +answer <名稱> [<名稱>…]      只印答案那幾行，可以一次查好幾個；+[no]all、answer、question、authority、comments、cmd、stats 決定印哪幾段',
  '  delv @<伺服器> <名稱>                     DNSSEC 驗證的結果（fully validated / unsigned / resolution failed）',
];
export const DNSX_SERVER_HELP = ['  sudo rndc zonestatus | refresh | retransfer | notify | sign | signing -list <區域>    BIND 的管理指令'];
const DNS_PROGS = ['dig', 'delv', 'nslookup', 'host', 'rndc'];
export const isDnsxLine = (c) => DNS_PROGS.includes(c);
const ONLY = '這個模擬支援的查詢類型：A（預設）、AAAA、MX、SOA，以及用 IP 反查 (PTR)';

/** RRSIG 的時間：20261231235959 */
function sigTime(st, dev, at) {
  const now = plainStamp(st, dev);
  const base = Date.UTC(now.yyyy, ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(now.mon), now.dd, ...now.time.split(':').map(Number));
  const x = new Date(base + (at - (st.clock || 0)) * 1000);
  const two = (n) => String(n).padStart(2, '0');
  return `${x.getUTCFullYear()}${two(x.getUTCMonth() + 1)}${two(x.getUTCDate())}${two(x.getUTCHours())}${two(x.getUTCMinutes())}${two(x.getUTCSeconds())}`;
}
const b64 = (seed, n = 44) => { let s = '', h = seed >>> 0; const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'; for (let k = 0; k < n; k++) { h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0; s += A[h % 64]; } return s; };
const zoneOf = (st, sec) => { const d = st.devices[sec.nsDev]; return d ? zoneOrigin(d) : ''; };
const ipTxt = (ip) => (typeof ip === 'bigint' ? fmtIp6(ip) : fmtIp(ip));
/** 問不到伺服器的原因：那台沒有在聽 UDP 53 的話回了 ICMP Port Unreachable，馬上就知道，不是等到逾時 */
const deadHow = (r) => (r.connRefused ? 'connection refused' : 'timed out');
const deadWhy = (r) => (r.reason || '') + (r.connRefused ? '（對方回了 ICMP Port Unreachable：馬上就知道那個埠沒有程式在聽，不用等到逾時）' : '');
const nodataWhy = (name, T) => `${name} 這個名稱存在，但沒有 ${T} 記錄：狀態是 NOERROR、沒有答案（這叫 NODATA）。NXDOMAIN 才是沒有這個名稱`;
/** 回答的狀態（RCODE 的名稱） */
const rcodeOf = (r) => (r.servfail ? 'SERVFAIL' : r.refused ? 'REFUSED' : r.ok || r.nodata || r.referral ? 'NOERROR' : 'NXDOMAIN');
/** dig +tcp 連不上：connect() 的錯誤（isc_result_totext） */
const TCP_ERR = { refused: 'connection refused', timeout: 'timed out', hostunreach: 'host unreachable', netunreach: 'network unreachable', reset: 'connection reset' };
const tcpWhy = (r) => (r.reason || '') + (r.tcpErr === 'refused' ? '（對方回了 TCP RST：馬上就知道那個埠沒有程式在聽）' : '（+tcp 用 TCP 53 問，防火牆要和平常的 UDP 53 分開放行；不加 +tcp 再問一次就知道是不是只擋了 TCP）');

const FILTERED = (st, r) => `權威伺服器不會這樣回答：路上的 ${st.devices[r.filtered].name} 做 DNS 過濾，把這個名稱的回答換成擋住頁面的位址（不管問的是哪一台 DNS 伺服器，經過它的 53 都會被改）`;
/** 問不到一台伺服器的那一行（TCP 的是連線失敗） */
const commErr = (L, name, srv, named, r) => (L.tcp ? `;; Connection to ${srv}#53(${named}) for ${name} failed: ${TCP_ERR[r.tcpErr] || 'timed out'}.` : `;; communications error to ${srv}#53: ${deadHow(r)}`);

export function dnsxCmd(app, dev, c, args, sudo, line, print, commit) {
  if (c === 'rndc') return rndc(app, dev, args, sudo, print, commit);
  if (c === 'nslookup') return nslookup(app, dev, args, line, print);
  if (c === 'host') return hostCmd(app, dev, args, line, print);
  if (c === 'delv') return delvCmd(app, dev, args, line, print);
  return dig(app, dev, args, line, print);
}

// ── dig 與 delv ──
const DIG_TYPES = ['A', 'AAAA', 'MX', 'PTR', 'SOA', 'AXFR', 'DNSKEY'];
/** 設定的第一台 DNS 伺服器（還沒問就知道的） */
const confServer = (dev) => dev.ifaces.flatMap((i) => (i.rt && i.rt.dns) || [])[0] ?? null;

/** 每一個名稱查一次、各自一段輸出（參數怎麼讀見 ui/dig-args.js）；給玩家看的說明放在全部的輸出後面 */
function dig(app, dev, args, line, print) {
  const st = app.state, hints = [], note = (t) => { if (!hints.includes(t)) hints.push(t); };
  const o = digArgs(args, (v) => { const ip = serverArg(st, dev, 'dig', v, print, note); return ip == null ? null : { ip, named: v }; });
  const flush = () => { for (const t of hints) print('  ↳ ' + t, 'hint'); return true; };
  if (o.abort) return flush();
  if (o.err) { for (const l of o.err) print(l, 'bad stderr'); return true; }
  if (o.version) { print(o.version); return true; }
  if (o.batch) { print('這個模擬沒有做 dig -f（從檔案讀要查的名稱）：一次查好幾個就直接寫在後面，dig <名稱> <名稱>', 'warn'); return true; }
  if (o.help || !o.lookups.length) { print('用法：dig [@<伺服器>] <網域> [a|aaaa|mx|soa|axfr|dnskey] [+short] [+noall +answer] [+dnssec] [+cd]、dig [@<伺服器>] -x <IP>', 'warn'); return true; }
  if (o.port !== 53) { print('這個模擬的 DNS 伺服器只聽 53：dig -p 只能是 53', 'warn'); return true; }
  for (const w of o.warn) print(w, 'warn stderr');
  const many = o.lookups.length > 1;
  // +trace 的 NS 名稱全部查不到位址的時候整個 dig 直接結束（fatal），後面的名稱不查
  o.lookups.some((L, k) => digOne(app, dev, { ...o, greeting: k ? [] : o.greeting, many }, L, line, print, (t) => note(many && !t.includes(L.name) ? `${L.name}：${t}` : t)) === 'fatal');
  return flush();
}

/** 問一台伺服器：回傳 { r, q }，q 是線路上的回答 */
function digAsk(st, dev, { name, type, cd, tcp, recurse }, server) {
  const srv = server != null ? { server } : {}, how = { ...(tcp ? { tcp: true } : {}), ...(recurse ? {} : { rd: false }) };
  if (type === 'SOA' || type === 'DNSKEY') { const r = dnsSoa(st, dev.id, name, { ...srv, cd, type, ...how }); return { r, q: r.q || { name, ans: [], ns: [], ra: true } }; }
  if (type === 'MX' || type === 'PTR' || type === 'NS') { const r = dnsQuery(st, dev.id, name, type, 0, server, { cd, ...how }); return { r, q: r.q }; }
  const r = resolveName(st, dev.id, name, 0, { nocache: true, raw: true, ...(type === 'AAAA' ? { type } : {}), ...srv, ...(cd ? { cd: true } : {}), ...how });
  return { r, q: r.wire || { name, ans: [], ns: [], ra: true } };
}

/**
 * 一個回答要印的東西：{ rows（ANSWER）, ns（AUTHORITY）, ar（ADDITIONAL 的 glue）, opt, size, status, ms }。
 * 線路上只標了一般的記錄；有帶 DO（L.dnssec）的 RRSIG、DS、NSEC 在這裡加
 */
function replyOf(st, dev, L, r, q, server) {
  const { name, type } = L, ede = !r.ok && r.ede != null ? { code: r.ede, text: r.edeText, extra: r.edeExtra } : null;
  const opt = digOpt(st, dev, r.edns, { seed: name, dnssec: L.dnssec, ede }), asRow = (x) => ({ name: x.name, ttl: x.ttl, type: x.type, data: rdText(x), cls: 'ok' });
  const status = rcodeOf(r), sec = r.dnssec, sig = r.ok && sec && sec.sig;
  const ms = r.inet ? authMs(r) : q.aa ? 1 : L.servers.length ? 24 : 12;
  // 網際網路上的權威伺服器（engine/dnsauth.js）
  if (r.inet && L.dnssec) { const f = authSec(st, st.devices[r.via.dev], r); return { rows: f.ans.map(asRow), ns: f.ns, ar: q.ar || [], opt, size: f.size, status: f.rcode ? status : 'NOERROR', ms }; }
  let ns = q.ns || [];
  const rows = (q.ans || []).map(asRow), extra = []; // extra：不在線路上標的回答裡的記錄，大小另外算
  const sigBytes = (z) => 2 + 10 + 18 + z.length + 2 + 33; // 名稱壓縮 2、固定 10、資料 18 + 簽署者的名稱（不壓縮）+ 33 個位元組的簽章
  const rrsig = (x, z) => `${x.type} ${sig.alg} ${x.name.split('.').length} ${x.ttl} ${sigTime(st, dev, sig.until)} ${sigTime(st, dev, sig.until - SIG_LIFE)} ${sig.zsk} ${z}. ${b64(sig.zsk + x.name.length)}`;
  if (L.dnssec && sig && ['A', 'AAAA'].includes(type)) {
    const z = zoneOf(st, sec), x = q.ans.at(-1);
    rows.push({ name: x.name, ttl: x.ttl, type: 'RRSIG', data: rrsig(x, z), cls: (st.clock || 0) > sig.until ? 'warn' : 'ok' });
    extra.push(sigBytes(z));
    if (ns.length && ns[0].type === 'NS') { ns = [...ns, { type: 'RRSIG', name: ns[0].name, ttl: ns[0].ttl, value: rrsig(ns[0], z) }]; extra.push(sigBytes(z)); }
  }
  if (L.dnssec && type === 'NS' && r.ok && rows.length) { // 根的 NS（dig +trace 的第一步）
    const x = rootNsSig(st, rows[0].ttl);
    rows.push(asRow(x)); extra.push(1 + 10 + x.bytes);
    if (resolverOf(server) === 'hinet') extra.push(13 * 16 + 13 * 28); // HiNet 還附上 13 台的 IPv4、IPv6 位址（+trace 不印 ADDITIONAL）
  }
  if (type === 'DNSKEY' && r.ok && r.sig) for (const [fl, tag, n] of [[257, r.sig.ksk, 'KSK'], [256, r.sig.zsk, 'ZSK']]) {
    rows.push({ name: r.origin, ttl: 3600, type, data: `${fl} 3 ${r.sig.alg} ${b64(tag)} ; ${n}; key id = ${tag}`, cls: 'ok' });
    extra.push(2 + 10 + 4 + 33);
  }
  return { rows, ns, ar: q.ar || [], opt, size: digSize(q, opt, extra), status, ms };
}
/** 印回答要的旗標與標頭（printMessage 的 m） */
const digMsg = (st, L, r, q, p) => ({
  name: L.name, type: L.type, status: p.status, id: digId(st, L.name), flags: `qr${q.aa ? ' aa' : ''}${L.recurse ? ' rd' : ''}${q.ra ? ' ra' : ''}${q.ad ? ' ad' : ''}${L.cd ? ' cd' : ''}`, noRa: L.recurse && !q.ra, rows: p.rows, ns: p.ns, ar: p.ar, opt: p.opt,
});

/** 一個名稱：查、印。o 是整個指令的（short、cmd、標頭），L 是這個名稱的類型、伺服器與開關 */
function digOne(app, dev, o, L, line, print, hint) {
  const st = app.state, { name, type } = L;
  if (L.cls !== 'IN' || L.rev6 || !DIG_TYPES.includes(type) || (type === 'PTR' && !/\.in-addr\.arpa$/i.test(name))) {
    print(ONLY, 'warn');
    if (type === 'PTR' && parseIp(name) != null) hint(`從 IP 查名稱（反查）是 dig -x ${name}`);
    return;
  }
  const trace = (r) => app.showTrace(`${dev.name}> ${line}`, r.log || [], r.hops || [], r);
  // 標頭（+cmd）在印第一個回答的時候才印；問不到伺服器的話，不管 +nocmd、+short 都會印（dighost.c 直接 printf）
  const head = () => { for (const l of o.greeting) print(l, 'dim'); };
  const dead = (cmd = true) => { if (cmd) head(); print(';; no servers could be reached', 'bad'); print(''); };
  if (type === 'AXFR') return digAxfr(st, dev, o, L, { trace, head, dead, print, hint });
  if (L.trace) return digTrace(st, dev, o, L, { ask: (l, ip) => digAsk(st, dev, l, ip), reply: (l, r, q, ip) => replyOf(st, dev, l, r, q, ip), msg: (l, r, q, p) => digMsg(st, l, r, q, p), confServer, commErr, filtered: (r) => FILTERED(st, r), trace, head, dead, print, hint, why: (r) => (L.tcp ? tcpWhy(r) : deadWhy(r)) });

  // 好幾個 @伺服器：前一台問不到才問下一台
  let r, q, srv, named;
  for (const s of L.servers.length ? L.servers : [null]) {
    ({ r, q } = digAsk(st, dev, L, s && s.ip));
    trace(r);
    const ip = s ? s.ip : r.serverIp ?? confServer(dev);
    srv = ip != null ? ipTxt(ip) : ''; named = s ? s.named : srv;
    if (!r.dead) break;
    if (srv) print(commErr(L, name, srv, named, r), 'bad');
  }
  // TCP 連不上的不印標頭（tcp_connected 直接說 no servers）
  if (r.dead) { dead(!L.tcp || !!r.noServer); hint(L.tcp && !r.noServer ? tcpWhy(r) : deadWhy(r)); return; }
  const sec = r.dnssec, sig = r.ok && sec && sec.sig, p = replyOf(st, dev, L, r, q, parseIp(srv));
  if (o.short) { if (L.answer) for (const x of p.rows) print(x.data, x.type === 'CNAME' ? 'pre' : x.cls); if (!r.ok) hint(r.reason); return; }
  if (o.cmd) head();
  printMessage(print, L, digMsg(st, L, r, q, p));
  if (L.stats) printStats(print, st, dev, { ms: p.ms, server: srv, named, proto: L.tcp ? 'TCP' : 'UDP', size: p.size });
  // 說明：查不到的一定說；看懂欄位與旗標的只在查一個名稱、而且印得出旗標的時候
  if (r.filtered) return hint(FILTERED(st, r));
  if (r.referral && r.inet) return hint(r.reason);
  if (r.cnameOnly) return hint(`${name} 是 ${r.cnameOnly} 的別名 (CNAME)，那個名稱在別的區域裡：權威伺服器不替人去問，只給得出別名。要知道位址就再查 ${r.cnameOnly}`);
  if (r.nodata) return hint(nodataWhy(name, type) + (type === 'SOA' ? '；它在別的區域裡，自己不是一個區域，Authority 是那個區域的 SOA' : ''));
  if (!r.ok && type === 'A' && parseIp(name) != null) return hint(`dig 把 ${name} 當成名稱去查 A 記錄：要從 IP 查名稱（反查）是 dig -x ${name}`);
  if (!r.ok) return hint(r.dnssecWhy ? `${r.dnssecWhy}。加 +cd（不驗證）再查一次：答案拿得到的話，就是 DNSSEC 驗證失敗，不是名稱不存在` : r.reason);
  if (type === 'DNSKEY' && !r.sig) return hint('沒有 DNSKEY：這個區域沒有簽章');
  if (o.many || !L.comments) return;
  if (!L.recurse) return hint(q.aa ? '權威伺服器自己的區域：有沒有請它遞迴都一樣回答，AUTHORITY 多附上這個區域的 NS' : r.fromCache ? 'flags 沒有 rd（沒有請它遞迴），還是有答案：這是它快取裡的，之前有人請它查過。第二欄的 TTL 是還剩幾秒' : 'flags 沒有 rd（沒有請它遞迴），還是有答案：這個名稱一直有人在查，它的快取裡就有');
  if (type === 'SOA') hint(`SOA 的數字依序是 serial ${r.serial}、refresh ${r.soa.refresh}、retry ${r.soa.retry}、expire ${r.soa.expire}、minimum ${r.soa.minimum}（秒）。主要和次要伺服器的 serial 一樣，資料才是一樣的`);
  else if (L.dnssec && sig) hint(`RRSIG 的兩個時間是簽章的到期與生效 (${sigTime(st, dev, sig.until)} / ${sigTime(st, dev, sig.until - SIG_LIFE)})。${q.ad ? 'flags 有 ad：resolver 驗證過整條信任鏈' : sec.status === 'auth' ? '直接問權威伺服器不會有 ad：它只負責回答，驗證是 resolver 的事' : 'flags 沒有 ad：這個 resolver 沒有驗證'}`);
  else if (L.dnssec) hint(q.ad ? 'flags 有 ad：resolver 驗證過簽章（這個模擬沒有收真的網域的 RRSIG，所以沒有印）' : '沒有 RRSIG：這個區域沒有簽章');
  else if (!L.servers.length) hint(`第二欄是 TTL（秒）：用戶端會把答案記在快取裡這麼久。${q.aa ? 'flags 裡的 aa 代表這台伺服器就是這個網域的權威伺服器' : '沒有 aa：這台伺服器是幫你去問別人再轉述的（遞迴查詢）'}${q.ad ? '；ad 是 resolver 驗證過 DNSSEC 的簽章' : ''}`);
}
const digId = (st, name) => 10000 + (Math.floor((st.clock || 0) * 7 + name.length * 131) % 50000);

/** dig axfr：整個區域（TCP 53）。預設沒有註解（L.comments），記錄後面直接接統計 */
function digAxfr(st, dev, o, L, { trace, head, dead, print, hint }) {
  const { name } = L, s = L.servers[0], top = () => { if (o.cmd && !o.short) head(); };
  if (!s) { top(); print('; Transfer failed.', 'bad'); hint('dig axfr 要指定伺服器：dig axfr <區域> @<主要伺服器>'); return; }
  const r = dnsAxfr(st, dev.id, name, s.ip), srv = ipTxt(s.ip);
  trace(r);
  if (r.conn) {
    print(`;; Connection to ${srv}#53(${srv}) for ${name} failed: ${r.connRefused ? 'connection refused' : 'timed out'}.`, 'bad');
    dead(false);
    hint(`${r.reason}（區域轉送用 TCP 53，不是 UDP：防火牆只開 UDP 53 的話，查詢會通、轉送不會通）`);
    return;
  }
  const z = r.origin || name, soa = r.ok && { type: 'SOA', name: z, ttl: 3600, value: { mname: `ns1.${z}`, rname: `hostmaster.${z}`, serial: r.serial, ...r.soa } };
  const recs = r.ok ? [soa, ...r.records.map((x) => ({ type: x.type, name: x.name, value: x.value, pref: x.pref, ttl: x.ttl ?? 3600 })), soa] : [];
  const rows = recs.map((x) => ({ name: x.name, ttl: x.ttl, type: x.type, data: rdText(x), cls: 'ok' }));
  if (r.ok && r.sig) rows.splice(-1, 0, { name: z, ttl: 3600, type: 'DNSKEY', data: `257 3 ${r.sig.alg} ${b64(r.sig.ksk)}`, cls: 'ok' });
  // 整個區域放在一個訊息裡：SOA、記錄、（DNSKEY）、SOA，加上 OPT（xfrout.c：查詢有 EDNS 就加，BIND 帶 COOKIE）
  const opt = digOpt(st, dev, BIND_EDNS, { seed: name, dnssec: L.dnssec });
  if (o.short) { if (L.answer) for (const x of rows) print(x.data, x.cls); }
  else { top(); printMessage(print, L, { name, type: 'AXFR', status: r.ok ? 'NOERROR' : 'REFUSED', id: digId(st, name), flags: r.ok ? 'qr aa' : 'qr', noRa: false, rows, ns: [], opt }); }
  if (!r.ok) { print('; Transfer failed.', 'bad'); hint(r.reason); return; }
  if (L.stats && !o.short) printStats(print, st, dev, { ms: 1, server: srv, named: s.named, proto: 'TCP', xfr: { records: rows.length, messages: 1, bytes: digSize({ name, ans: recs }, opt, r.sig ? [z.length + 2 + 10 + 4 + 33] : []) } });
  if (!o.many) hint(`serial ${r.serial}：次要伺服器就是用 serial 判斷要不要重新拿 — 改了記錄沒有把 serial 加一，次要伺服器永遠是舊的`);
}

/** delv [@伺服器] <名稱>：只看 A 記錄的驗證結果 */
function delvCmd(app, dev, args, line, print) {
  const st = app.state, hint = (t) => print('  ↳ ' + t, 'hint');
  const at = args.find((a) => a.startsWith('@')), name = (args.find((a) => !/^[@+-]/.test(a) && !TYPES.includes(a.toLowerCase())) || '').replace(/(.)\.$/, '$1');
  if (!name) { print('用法：delv @<伺服器> <名稱>', 'warn'); return true; }
  const server = at ? serverArg(st, dev, 'delv', at.slice(1), print, hint) : null;
  if (at && server == null) return true;
  const r = resolveName(st, dev.id, name, 0, { nocache: true, raw: true, ...(server != null ? { server } : {}) });
  app.showTrace(`${dev.name}> ${line}`, r.log || [], r.hops || [], r);
  return delv(st, dev, name, r, print);
}

function delv(st, dev, name, r, print) {
  const hint = (t) => print('  ↳ ' + t, 'hint'), sec = r.dnssec, sig = sec && sec.sig, secure = (sec && sec.status === 'secure') || !!r.ad;
  if (r.dead) { print(';; resolution failed: timed out', 'bad'); hint(r.reason); return true; }
  if (!r.ok) {
    print(`;; resolution failed: ${r.servfail ? 'SERVFAIL' : r.nodata ? 'ncache nxrrset' : 'ncache nxdomain'}`, 'bad');
    if (r.dnssecWhy) print(`;; validating ${name}/A: ${r.ede === 7 ? 'RRSIG has expired' : r.ede === 9 ? 'no valid signature found (DS)' : 'insecurity proof failed'}`, 'bad');
    hint(r.dnssecWhy || r.reason);
    return true;
  }
  print(secure ? '; fully validated' : '; unsigned answer', secure ? 'ok' : 'warn');
  print(rrLine(name, r.ttl, 'A', fmtIp(r.ip)), 'ok');
  if (sig) print(rrLine(name, r.ttl, 'RRSIG', `A ${sig.alg} ${name.split('.').length} ${r.ttl} ${sigTime(st, dev, sig.until)} ${sigTime(st, dev, sig.until - SIG_LIFE)} ${sig.zsk} ${zoneOf(st, sec)}. ${b64(sig.zsk + name.length)}`), 'ok');
  if (!secure) hint(sec && sec.status === 'auth' ? 'delv 要問會做遞迴的 resolver 才能驗證整條信任鏈（例如 @8.8.8.8）' : '這個名稱的區域沒有 DS（父網域沒有委派信任）：不驗證，照樣回答');
  return true;
}

// ── nslookup 與 host ──
/**
 * 指定要問的伺服器（dig 的 @、nslookup 與 host 的第二個參數）：IP 或名稱。名稱走系統的解析（getaddrinfo）；
 * 查不到印 bind9_getaddresses 的錯誤（EAI_NONAME 是 not found，其他是 failure）、回傳 null
 */
function serverArg(st, dev, prog, v, print, hint) {
  if (v === 'localhost' || v === '127.0.0.1') return dev.ifaces.map((i) => i.rt && i.rt.ip).find((x) => x != null) ?? parseIp('127.0.0.1');
  const lit = parseIp(v) ?? parseIp6(v);
  if (lit != null) return lit;
  const r = resolveName(st, dev.id, v, 0, { nocache: true });
  if (r.ok) return r.ip;
  print(`${prog}: couldn't get address for '${v}': ${eaiAgain(r) ? 'failure' : 'not found'}`, 'bad');
  hint(prog !== 'dig' && TYPES.includes(v.toLowerCase()) ? `最後面的「${v}」是要問的伺服器，不是類型：類型寫在前面，${prog === 'host' ? `host -t ${v} <名稱>` : `nslookup -type=${v} <名稱>`}` : r.reason);
  return null;
}

/** 兩個指令共用的查詢：type 是 A / AAAA / MX / PTR；qname 是真的拿去問的名稱（反查是 in-addr.arpa） */
function lookup(st, dev, target, type, server = null) {
  if (type === 'A' || type === 'AAAA') { const r = resolveName(st, dev.id, target, 0, { nocache: true, ...(type === 'AAAA' ? { type } : {}), ...(server != null ? { server } : {}) }); return { r, qname: target, q: r.wire || { ans: r.ok ? [{ type, name: target, value: ipTxt(type === 'AAAA' ? r.ip6 : r.ip) }] : [], ns: [] } }; }
  const qname = type === 'PTR' ? ptrName(parseIp(target)) : target, r = dnsQuery(st, dev.id, qname, type, 0, server);
  return { r, qname, q: r.q || { ans: [], ns: [] } };
}
const badType = (type, target) => !['A', 'AAAA', 'MX', 'PTR'].includes(type) || (type === 'PTR' && parseIp(target) == null);
/** 走過 CNAME 之後的名稱：nslookup 與 host 接下來問 AAAA（與 MX）用的是它 */
const chased = (q, name) => { const c = (q.ans || []).filter((x) => x.type === 'CNAME').at(-1); return c ? c.value : name; };

const NO_RA = 'recursion not available：這台 DNS 伺服器只回答自己的區域，不替人去問別的名稱（遞迴）。它自己的名稱照樣查得到，不是錯誤';

function nslookup(app, dev, args, line, print) {
  const st = app.state, hint = (t) => print('  ↳ ' + t, 'hint');
  const tm = (args.find((a) => /^-(type|q|query|querytype)=/i.test(a)) || '').split('=')[1], [target = '', named, more] = args.filter((a) => !a.startsWith('-'));
  // 沒有指定類型：A 之後再問 AAAA（nslookup.c 的 default_lookups）
  const dflt = !tm, type = (tm || '').toUpperCase() || (parseIp(target) != null ? 'PTR' : 'A');
  if (!target) { print('用法：nslookup <網域> [<伺服器>]、nslookup -type=mx <網域>、nslookup <IP>', 'warn'); return true; }
  if (more != null) {
    for (const l of ['Usage:', '   nslookup [-opt ...]             # interactive mode using default server', "   nslookup [-opt ...] - server    # interactive mode using 'server'", "   nslookup [-opt ...] host        # just look up 'host' using default server", "   nslookup [-opt ...] host server # just look up 'host' using 'server'"]) print(l, 'bad');
    return true;
  }
  // 第二個參數：要問的伺服器（parse_args 的 set_nameserver）
  const server = named != null ? serverArg(st, dev, 'nslookup', named, print, hint) : null;
  if (named != null && server == null) return true;
  if (badType(type, target)) { print(ONLY.replace('、SOA', ''), 'warn'); return true; }
  const { r, qname, q } = lookup(st, dev, target, type, server);
  app.showTrace(`${dev.name}> ${line}`, r.log, r.hops, r);
  const srv = r.serverIp != null ? ipTxt(r.serverIp) : dev.ifaces.flatMap((i) => (i.rt && i.rt.dns) || []).map(ipTxt)[0] || '';
  if (r.dead) { if (srv) print(`;; communications error to ${srv}#53: ${deadHow(r)}`, 'bad'); print(';; no servers could be reached', 'bad'); hint(deadWhy(r)); return true; }
  // 伺服器回 SERVFAIL、或回答沒有 RA（check_ra：沒有指定伺服器的時候才看）：沒有下一台可以問，先說一聲再印結果（dighost.c）
  const noRa = named == null && r.ra === false && !r.servfail, got = () => { if (noRa) print(`;; Got recursion not available from ${srv}`, 'warn'); };
  if (r.servfail) print(`;; Got SERVFAIL reply from ${srv}`, 'bad');
  got();
  print(`Server:\t\t${named ?? srv}`);
  print(`Address:\t${srv}#53`);
  print('');
  if (!r.ok && !r.nodata) { print(`** server can't find ${qname}: ${rcodeOf(r)}`, 'bad'); hint(r.dnssecWhy || r.reason); return true; }
  const aliases = () => { for (const x of q.ans || []) if (x.type === 'CNAME') print(`${x.name}\tcanonical name = ${x.value}.`); };
  const addr = (n, ip) => { print(`Name:\t${n}`); print(`Address: ${ip}`, 'ok'); };
  if (!q.aa && type !== 'PTR') print('Non-authoritative answer:');
  aliases();
  const fin = chased(q, target);
  if (type === 'A' || type === 'AAAA') {
    if (r.ok) addr(fin, ipTxt(type === 'AAAA' ? r.ip6 : r.ip));
    const r6 = dflt && st.v6 ? resolveName(st, dev.id, fin, 0, { nocache: true, type: 'AAAA', ...(server != null ? { server } : {}) }) : null;
    if (dflt) got(); // AAAA 的那一次也沒有 RA
    if (r6 && r6.ok) addr(fin, fmtIp6(r6.ip6));
    else if (!r.ok) { print(`*** Can't find ${dflt ? fin : target}: No answer`, 'bad'); hint(r.referral ? r.reason : nodataWhy(fin, dflt ? 'A 與 AAAA' : type)); }
    else if (noRa) hint(NO_RA);
    return true;
  }
  for (const x of r.ok ? r.records : []) print(type === 'MX' ? `${fin}\tmail exchanger = ${x.pref ?? 10} ${x.value}.` : `${qname}\tname = ${x.value}.`, 'ok');
  if (!r.ok) print(`*** Can't find ${target}: No answer`, 'bad');
  if (!q.aa && type === 'MX') {
    print(''); print('Authoritative answers can be found from:');
    for (const x of q.ns || []) { print(x.name || '.'); for (const [k, v] of [['origin', x.value.mname], ['mail addr', x.value.rname], ...['serial', 'refresh', 'retry', 'expire', 'minimum'].map((n) => [n, x.value[n]])]) print(`\t${k} = ${v}`); }
  }
  if (!r.ok) hint(r.referral ? r.reason : nodataWhy(target, type));
  return true;
}

function hostCmd(app, dev, args, line, print) {
  const st = app.state, hint = (t) => print('  ↳ ' + t, 'hint');
  const ti = args.indexOf('-t'), [target = '', named] = args.filter((a, k) => !a.startsWith('-') && (ti < 0 || k !== ti + 1));
  // 沒有指定類型：A 之後再問 AAAA 與 MX（host.c 的 default_lookups）；反查不算
  const type = ti >= 0 ? (args[ti + 1] || '').toUpperCase() : parseIp(target) != null ? 'PTR' : 'A', dflt = ti < 0 && type === 'A';
  if (!target) { print('用法：host <網域> [<伺服器>]、host -t mx <網域>、host <IP>', 'warn'); return true; }
  const server = named != null ? serverArg(st, dev, 'host', named, print, hint) : null;
  if (named != null && server == null) return true;
  if (badType(type, target)) { print(ONLY.replace('、SOA', ''), 'warn'); return true; }
  const { r, qname, q } = lookup(st, dev, target, type, server);
  app.showTrace(`${dev.name}> ${line}`, r.log, r.hops, r);
  if (r.dead) { print(`;; communications error to ${r.serverIp != null ? ipTxt(r.serverIp) : '?'}#53: ${deadHow(r)}`, 'bad'); print(';; no servers could be reached', 'bad'); hint(deadWhy(r)); return true; }
  // 指定了伺服器：第一個回答前面先說問的是哪一台（host.c 的 listed_server）
  if (named != null) for (const l of ['Using domain server:', `Name: ${named}`, `Address: ${ipTxt(server)}#53`, 'Aliases: ', '']) print(l);
  if (!r.ok && !r.nodata) { const rc = rcodeOf(r); print(`Host ${qname} not found: ${{ SERVFAIL: 2, NXDOMAIN: 3, REFUSED: 5 }[rc]}(${rc})`, 'bad'); hint(r.dnssecWhy || r.reason); return true; }
  let n = 0;
  const show = (x) => { n++; print(x.type === 'CNAME' ? `${x.name} is an alias for ${x.value}.` : x.type === 'MX' ? `${x.name} mail is handled by ${x.pref ?? 10} ${x.value}.` : x.type === 'PTR' ? `${x.name} domain name pointer ${x.value}.` : `${x.name} has ${x.type === 'AAAA' ? 'IPv6 ' : ''}address ${x.value}`, x.type === 'CNAME' ? '' : 'ok'); };
  for (const x of q.ans || []) show(x);
  const fin = chased(q, target);
  if (dflt) {
    const r6 = st.v6 ? resolveName(st, dev.id, fin, 0, { nocache: true, type: 'AAAA', ...(server != null ? { server } : {}) }) : null, mx = dnsQuery(st, dev.id, fin, 'MX', 0, server);
    if (r6 && r6.ok) show({ type: 'AAAA', name: fin, value: fmtIp6(r6.ip6) });
    for (const x of mx.ok ? mx.records : []) show({ ...x, type: 'MX', name: fin });
    if (!n) hint(r.referral ? r.reason : `${target} 這個名稱存在，但 A、AAAA、MX 都沒有記錄（NODATA）：真的 host 這時什麼都不印`);
  } else if (!r.ok) { print(`${qname} has no ${type} record`, 'bad'); hint(r.referral ? r.reason : nodataWhy(qname, type)); }
  return true;
}

/** BIND 的 rndc：只有 DNS 伺服器上有 */
function rndc(app, dev, args, sudo, print, commit) {
  const st = app.state, hint = (t) => print('  ↳ ' + t, 'hint');
  if (!isDnsServer(dev)) { print('rndc: connect failed: 127.0.0.1#953: connection refused', 'bad'); hint('這台沒有在跑 DNS 伺服器 (BIND)'); return true; }
  if (!sudo) { print('rndc: open: /etc/bind/rndc.key: permission denied', 'bad'); print('rndc: could not load rndc configuration', 'bad'); hint('rndc 要讀 BIND 的金鑰：前面加 sudo'); return true; }
  const sub = (args[0] || '').toLowerCase(), zone = (args.slice(1).find((a) => !a.startsWith('-')) || '').replace(/\.$/, '');
  const origin = zoneOrigin(dev);
  if (!sub) { print('Usage: rndc [-b address] [-c config] [-s server] [-p port] [-k key-file] [-y key] [-r] [-V] [-4 | -6] command', 'warn'); hint('常用的：zonestatus、refresh、retransfer、notify、sign、signing -list、reload'); return true; }
  if (sub === 'reload') { print('server reload successful', 'ok'); return true; }
  if (zone && origin && zone.toLowerCase() !== origin) { print(`rndc: '${sub}' failed: not found`, 'bad'); print(`no matching zone '${zone}' in any view`, 'bad'); return true; }
  const x = ((st.dyn && st.dyn.dnsX) || {})[dev.id] || {};
  if (sub === 'zonestatus') {
    const sec = isSecondary(dev), z = sec ? dev.dnsSecondary.zone : null, sig = sigOf(st, dev);
    print(`name: ${origin || zone}`); print(`type: ${sec ? 'secondary' : 'primary'}`); print(`files: /var/lib/bind/${origin}.db${sig ? `, /var/lib/bind/${origin}.db.signed` : ''}`);
    print(`serial: ${zoneSerial(dev)}`); print('nodes: ' + ((sec ? (z || {}).records : (dev.dnsZone || {}).records) || []).length);
    if (sec) {
      print(`last loaded: ${z ? Math.max(0, Math.round((st.clock - z.at) / 60)) + ' minutes ago' : 'never'}`);
      print(`next refresh: in ${Math.max(0, Math.round(((x.check ?? 0) + (x.err ? 600 : 3600) - st.clock) / 60))} minutes`);
      print(`expires: ${z ? 'in ' + Math.max(0, Math.round(((+z.at || 0) + (+z.expire || 604800) - st.clock) / 86400)) + ' days' : 'expired'}`, secExpired(st, dev) ? 'bad' : '');
    }
    print(`secure: ${sig ? 'yes' : 'no'}`); print('dynamic: no'); print('reconfigurable via modzone: no');
    if (sig) print(`next resign: ${sig.auto ? 'in ' + Math.round((sig.until - st.clock - SIG_LIFE / 2) / 86400) + ' days' : 'none (no dnssec-policy)'}`, sig.auto ? '' : 'warn');
    if (sec && x.err) hint(`上一次和主要伺服器的交換：${x.err}`);
    return true;
  }
  if (sub === 'refresh' || sub === 'retransfer') {
    if (!isSecondary(dev)) { print(`rndc: '${sub}' failed: not a secondary zone`, 'bad'); hint(`${sub} 只能在次要伺服器上用；主要伺服器改完記錄要把 serial 加一，再 rndc notify`); return true; }
    dnsXferTick(st, { force: dev.id, axfr: sub === 'retransfer' });
    recompute(st);
    const y = st.dyn.dnsX[dev.id] || {};
    print(sub === 'refresh' ? 'zone refresh queued' : '', 'ok');
    for (const l of (y.log || []).slice(-2)) print(`${l.text}`, /失敗|拒絕|不是/.test(l.text) ? 'bad' : 'pre');
    commit();
    return true;
  }
  if (sub === 'notify') {
    if (isSecondary(dev)) { print("rndc: 'notify' failed: not a primary zone", 'bad'); return true; }
    const X = (st.dyn.dnsX ||= {});
    for (const [id, v] of Object.entries(X)) { const S = st.devices[id]; if (S && isSecondary(S) && dev.ifaces.some((i) => i.rt && i.rt.ip === parseIp(S.dnsSecondary.master))) delete v.notified; }
    recompute(st);
    print('zone notify queued', 'ok');
    if (!(dev.dnsZone || {}).notify) hint('這個區域的 notify 是關的：次要伺服器要等自己的 refresh 時間到才會來問');
    commit();
    return true;
  }
  if (sub === 'sign') {
    const z = (dev.dnsZone || {}).dnssec;
    if (isSecondary(dev) || !z || !z.on) { print("rndc: 'sign' failed: not found", 'bad'); hint('這台沒有簽章的區域（次要伺服器不簽章，簽章是主要伺服器的事）'); return true; }
    z.until = (st.clock || 0) + SIG_LIFE;
    dev.dnsZone.serial = zoneSerial(dev) + 1;
    recompute(st);
    print('zone sign queued', 'ok');
    hint(`重新簽了一次：簽章有效 30 天，serial 變成 ${dev.dnsZone.serial}${dev.dnsZone.notify ? '，次要伺服器會收到 NOTIFY' : ''}。沒有開自動簽章的話，30 天後還是會過期`);
    commit();
    return true;
  }
  if (sub === 'signing') {
    const sig = sigOf(st, dev);
    if (!sig) { print('No signing records found', 'warn'); return true; }
    print(`Done signing with key ${sig.ksk}/ECDSAP256SHA256`); print(`Done signing with key ${sig.zsk}/ECDSAP256SHA256`);
    hint(`簽章有效到 ${sigTime(st, dev, sig.until)}${(st.clock || 0) > sig.until ? '（已經過期）' : ''}；${sig.auto ? '開了自動簽章，快到期會自己重簽' : '沒有自動簽章'}`);
    return true;
  }
  print(`rndc: '${sub}' failed: unknown command`, 'bad');
  return true;
}
