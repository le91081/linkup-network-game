// Linux 主機的 DNS 工具：dig、delv（DNSSEC 驗證）、nslookup、host（BIND 9.18），以及 DNS 伺服器上的 rndc。
// 它們自己就是 DNS 用戶端，直接問 /etc/resolv.conf 裡的伺服器，不看、也不寫本機（systemd-resolved）的快取；ping、curl 這些才會用快取。
// dig 印的都是線路上的回答（engine/sim/resolve.js 標的 q：ans、ns、rcode、aa、ra、ad），不管是問 resolv.conf 的伺服器還是 @指定的
import { fmtIp, parseIp } from '../engine/ip.js';
import { fmtIp6, parseIp6 } from '../engine/ip6.js';
import { resolveName, eaiAgain, dnsQuery, dnsSoa, dnsAxfr, dnsXferTick, recompute } from '../engine/sim.js';
import { isDnsServer, isSecondary, zoneOrigin, zoneSerial, sigOf, secExpired, ptrName, SIG_LIFE } from '../engine/dns.js';
import { plainStamp } from '../engine/ops.js';
import { BIND_EDNS } from '../engine/dnsneg.js';
import { digOpt, printOpt, printAuthority, printStats, digSize, rrLine, questionLine, rdText, isDotLocal } from './dig-out.js';

const TYPES = ['a', 'aaaa', 'soa', 'axfr', 'dnskey', 'ns', 'mx', 'ptr', 'txt', 'cname', 'any'];
export const DNSX_HELP = [
  '  dig @<伺服器> <名稱> [mx|soa|axfr|dnskey] [+dnssec] [+cd]   直接問某一台（反查是 dig @<伺服器> -x <IP>）；+dnssec 看簽章、+cd 不做驗證；axfr 要整個區域',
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
const rcodeOf = (r) => (r.servfail ? 'SERVFAIL' : r.refused ? 'REFUSED' : r.ok || r.nodata ? 'NOERROR' : 'NXDOMAIN');

export function dnsxCmd(app, dev, c, args, sudo, line, print, commit) {
  if (c === 'rndc') return rndc(app, dev, args, sudo, print, commit);
  if (c === 'nslookup') return nslookup(app, dev, args, line, print);
  if (c === 'host') return hostCmd(app, dev, args, line, print);
  return dig(app, dev, c, args, line, print);
}

// ── dig 與 delv ──
function dig(app, dev, c, args, line, print) {
  const st = app.state, hint = (t) => print('  ↳ ' + t, 'hint');
  // 參數：@伺服器、+選項、-x 反查、-t 類型、類型、名稱
  let at = null, type = '', name = '', rev = null;
  const flags = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k], lo = a.toLowerCase();
    if (a.startsWith('@')) at = a;
    else if (a.startsWith('+')) flags.push(lo);
    else if (/^-x/.test(a)) rev = a.slice(2) || args[++k] || '';
    else if (a === '-t') type = (args[++k] || 'a').toLowerCase();
    else if (a.startsWith('-')) continue;
    else if (!type && TYPES.includes(lo)) type = lo;
    else name ||= a;
  }
  if (c === 'delv') type = 'a'; else if (rev != null) { type = 'ptr'; name = rev; }
  type ||= 'a';
  name = name.replace(/(.)\.$/, '$1');
  if (!name) { print(c === 'delv' ? '用法：delv @<伺服器> <名稱>' : '用法：dig [@<伺服器>] <網域> [a|aaaa|mx|soa|axfr|dnskey] [+short] [+dnssec] [+cd]、dig [@<伺服器>] -x <IP>', 'warn'); return true; }
  if (type === 'ptr' && parseIp(name) != null) name = ptrName(parseIp(name));
  if (!['a', 'aaaa', 'mx', 'ptr', 'soa', 'axfr', 'dnskey'].includes(type) || (type === 'ptr' && !/\.in-addr\.arpa$/i.test(name))) { print(ONLY, 'warn'); return true; }
  let server = null;
  if (at) {
    server = serverArg(st, dev, 'dig', at.slice(1), print, hint);
    if (server == null) return true;
  }
  const cd = flags.includes('+cd'), dnssec = flags.includes('+dnssec') || c === 'delv', short = flags.includes('+short'), T = type.toUpperCase();
  const srvOf = (r) => (server != null ? ipTxt(server) : r.serverIp != null ? ipTxt(r.serverIp) : dev.ifaces.flatMap((i) => (i.rt && i.rt.dns) || []).map(ipTxt)[0] || '');
  const head = () => { if (short) return; print(''); print(`; <<>> DiG 9.18.28-0ubuntu0.24.04.1-Ubuntu <<>> ${args.join(' ')}`, 'dim'); print(';; global options: +cmd', 'dim'); };
  const trace = (r) => app.showTrace(`${dev.name}> ${line}`, r.log || [], r.hops || [], r);
  if (type === 'axfr') return axfr(st, dev, name, server, head, trace, print);

  // 查詢：回傳的 q 是線路上的回答
  let r, q;
  if (type === 'soa' || type === 'dnskey') {
    r = dnsSoa(st, dev.id, name, { ...(server != null ? { server } : {}), cd, type: T });
    q = { name, ans: r.ok && type === 'soa' ? [{ type: 'SOA', name: r.origin, ttl: r.ttl, value: { ...r.soa, serial: r.serial } }] : [], ns: r.neg ? [r.neg] : [], aa: !!r.auth && !r.refused && !r.servfail, ra: r.ra !== false, ad: !!r.ad };
  } else if (type === 'mx' || type === 'ptr') { r = dnsQuery(st, dev.id, name, T, 0, server, { cd }); q = r.q; }
  else { r = resolveName(st, dev.id, name, 0, { nocache: true, raw: true, ...(type === 'aaaa' ? { type: 'AAAA' } : {}), ...(server != null ? { server } : {}), ...(cd ? { cd: true } : {}) }); q = r.wire || { name, ans: [], ns: [], ra: true }; }
  trace(r);
  const srv = srvOf(r), sec = r.dnssec, sig = r.ok && sec && sec.sig;
  if (c === 'delv') return delv(st, dev, name, r, print);
  head();
  if (r.dead) {
    if (srv) print(`;; communications error to ${srv}#53: ${deadHow(r)}`, 'bad');
    if (!short) print(';; no servers could be reached', 'bad');
    hint(deadWhy(r));
    return true;
  }
  const ans = q.ans || [], ns = q.ns || [], status = rcodeOf(r);
  if (short) {
    for (const x of ans) print(rdText(x), x.type === 'CNAME' ? 'pre' : 'ok');
    if (!r.ok) hint(r.reason);
    return true;
  }
  // 要另外加的列：+dnssec 的 RRSIG、dnskey 的 KSK 與 ZSK（不在線路上標的回答裡，大小另外算）
  const rows = ans.map((x) => [rrLine(x.name, x.ttl, x.type, rdText(x)), 'ok']), extra = [];
  if (dnssec && sig && ['a', 'aaaa'].includes(type)) {
    const z = zoneOf(st, sec), x = ans.at(-1);
    rows.push([rrLine(x.name, x.ttl, 'RRSIG', `${T} ${sig.alg} ${x.name.split('.').length} ${x.ttl} ${sigTime(st, dev, sig.until)} ${sigTime(st, dev, sig.until - SIG_LIFE)} ${sig.zsk} ${z}. ${b64(sig.zsk + name.length)}`), (st.clock || 0) > sig.until ? 'warn' : 'ok']);
    extra.push(2 + 10 + 18 + z.length + 2 + 33); // 名稱壓縮 2、固定 10、資料 18 + 簽署者的名稱（不壓縮）+ 33 個位元組的簽章
  }
  if (type === 'dnskey' && r.ok && r.sig) for (const [fl, tag, n] of [[257, r.sig.ksk, 'KSK'], [256, r.sig.zsk, 'ZSK']]) {
    rows.push([rrLine(r.origin, 3600, 'DNSKEY', `${fl} 3 ${r.sig.alg} ${b64(tag)} ; ${n}; key id = ${tag}`), 'ok']);
    extra.push(2 + 10 + 4 + 33);
  }
  // 伺服器回的 OPT（ui/dig-out.js）：DO 照抄、驗證失敗的 EDE
  const o = digOpt(st, dev, r.edns, { seed: name, dnssec, ede: !r.ok && r.ede ? { code: r.ede, text: r.edeText } : null });
  print(';; Got answer:', 'dim');
  if (isDotLocal(name)) { print(';; WARNING: .local is reserved for Multicast DNS', 'warn'); print(';; You are currently testing what happens when an mDNS query is leaked to DNS', 'warn'); }
  print(`;; ->>HEADER<<- opcode: QUERY, status: ${status}, id: ${10000 + (Math.floor((st.clock || 0) * 7 + name.length * 131) % 50000)}`, status === 'NOERROR' ? 'dim' : 'bad');
  print(`;; flags: qr${q.aa ? ' aa' : ''} rd${q.ra ? ' ra' : ''}${q.ad ? ' ad' : ''}${cd ? ' cd' : ''}; QUERY: 1, ANSWER: ${rows.length}, AUTHORITY: ${ns.length}, ADDITIONAL: ${o ? 1 : 0}`, 'dim');
  if (!q.ra) print(';; WARNING: recursion requested but not available', 'warn');
  print('');
  printOpt(print, o);
  print(';; QUESTION SECTION:', 'dim');
  print(questionLine(name, T), 'pre');
  if (rows.length) { print(''); print(';; ANSWER SECTION:', 'dim'); for (const [t, cls] of rows) print(t, cls); }
  printAuthority(print, ns);
  printStats(print, st, dev, { ms: q.aa ? 1 : at ? 24 : 12, server: srv, size: digSize(q, o, extra) });
  // 說明
  if (r.nodata) hint(nodataWhy(name, T) + (type === 'soa' ? '；它在別的區域裡，自己不是一個區域，Authority 是那個區域的 SOA' : ''));
  else if (!r.ok && type === 'a' && parseIp(name) != null) hint(`dig 把 ${name} 當成名稱去查 A 記錄：要從 IP 查名稱（反查）是 dig -x ${name}`);
  else if (!r.ok) hint(r.dnssecWhy ? `${r.dnssecWhy}。加 +cd（不驗證）再查一次：答案拿得到的話，就是 DNSSEC 驗證失敗，不是名稱不存在` : r.reason);
  else if (type === 'soa') hint(`SOA 的數字依序是 serial ${r.serial}、refresh ${r.soa.refresh}、retry ${r.soa.retry}、expire ${r.soa.expire}、minimum ${r.soa.minimum}（秒）。主要和次要伺服器的 serial 一樣，資料才是一樣的`);
  else if (type === 'dnskey' && !r.sig) hint('沒有 DNSKEY：這個區域沒有簽章');
  else if (dnssec && sig) hint(`RRSIG 的兩個時間是簽章的到期與生效 (${sigTime(st, dev, sig.until)} / ${sigTime(st, dev, sig.until - SIG_LIFE)})。${q.ad ? 'flags 有 ad：resolver 驗證過整條信任鏈' : sec.status === 'auth' ? '直接問權威伺服器不會有 ad：它只負責回答，驗證是 resolver 的事' : 'flags 沒有 ad：這個 resolver 沒有驗證'}`);
  else if (dnssec) hint(q.ad ? 'flags 有 ad：resolver 驗證過簽章（這個模擬沒有收真的網域的 RRSIG，所以沒有印）' : '沒有 RRSIG：這個區域沒有簽章');
  else if (!at) hint(`第二欄是 TTL（秒）：用戶端會把答案記在快取裡這麼久。${q.aa ? 'flags 裡的 aa 代表這台伺服器就是這個網域的權威伺服器' : '沒有 aa：這台伺服器是幫你去問別人再轉述的（遞迴查詢）'}${q.ad ? '；ad 是 resolver 驗證過 DNSSEC 的簽章' : ''}`);
  return true;
}

/** dig axfr：整個區域（TCP 53） */
function axfr(st, dev, name, server, head, trace, print) {
  const hint = (t) => print('  ↳ ' + t, 'hint');
  if (server == null) { print('; Transfer failed.', 'bad'); hint('dig axfr 要指定伺服器：dig axfr <區域> @<主要伺服器>'); return true; }
  head();
  const r = dnsAxfr(st, dev.id, name, server);
  trace(r);
  if (!r.ok) { print(r.conn ? `;; communications error to ${fmtIp(server)}#53: connection refused` : '; Transfer failed.', 'bad'); hint(r.reason + (r.conn ? '（區域轉送用 TCP 53，不是 UDP：防火牆只開 UDP 53 的話，查詢會通、轉送不會通）' : '')); return true; }
  const o = r.origin, soa = { type: 'SOA', name: o, ttl: 3600, value: { mname: `ns1.${o}`, rname: `hostmaster.${o}`, serial: r.serial, ...r.soa } };
  const recs = [soa, ...r.records.map((x) => ({ type: x.type, name: x.name, value: x.value, pref: x.pref, ttl: x.ttl ?? 3600 })), soa];
  recs.forEach((x, k) => {
    if (r.sig && k === recs.length - 1) print(rrLine(o, 3600, 'DNSKEY', `257 3 ${r.sig.alg} ${b64(r.sig.ksk)}`), 'ok');
    print(rrLine(x.name, x.ttl, x.type, rdText(x)), 'ok');
  });
  // 整個區域放在一個訊息裡：SOA、記錄、（DNSKEY）、SOA，加上 OPT（xfrout.c：查詢有 EDNS 就加，BIND 帶 COOKIE）
  const bytes = digSize({ name, ans: recs }, digOpt(st, dev, BIND_EDNS, { seed: name }), r.sig ? [o.length + 2 + 10 + 4 + 33] : []);
  printStats(print, st, dev, { ms: 1, server: fmtIp(server), proto: 'TCP', xfr: { records: recs.length + (r.sig ? 1 : 0), messages: 1, bytes } });
  hint(`serial ${r.serial}：次要伺服器就是用 serial 判斷要不要重新拿 — 改了記錄沒有把 serial 加一，次要伺服器永遠是舊的`);
  return true;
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
    else if (!r.ok) { print(`*** Can't find ${dflt ? fin : target}: No answer`, 'bad'); hint(nodataWhy(fin, dflt ? 'A 與 AAAA' : type)); }
    else if (noRa) hint(NO_RA);
    return true;
  }
  for (const x of r.ok ? r.records : []) print(type === 'MX' ? `${fin}\tmail exchanger = ${x.pref ?? 10} ${x.value}.` : `${qname}\tname = ${x.value}.`, 'ok');
  if (!r.ok) print(`*** Can't find ${target}: No answer`, 'bad');
  if (!q.aa && type === 'MX') {
    print(''); print('Authoritative answers can be found from:');
    for (const x of q.ns || []) { print(x.name || '.'); for (const [k, v] of [['origin', x.value.mname], ['mail addr', x.value.rname], ...['serial', 'refresh', 'retry', 'expire', 'minimum'].map((n) => [n, x.value[n]])]) print(`\t${k} = ${v}`); }
  }
  if (!r.ok) hint(nodataWhy(target, type));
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
    if (!n) hint(`${target} 這個名稱存在，但 A、AAAA、MX 都沒有記錄（NODATA）：真的 host 這時什麼都不印`);
  } else if (!r.ok) { print(`${qname} has no ${type} record`, 'bad'); hint(nodataWhy(qname, type)); }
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
