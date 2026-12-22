// Linux 主機的 DNS 工具：dig @伺服器 / +dnssec / +cd / soa / axfr / dnskey、delv（DNSSEC 驗證），以及 DNS 伺服器上的 rndc（BIND）
// 一般的 dig <名稱>（沒有這些選項）照舊由 terminal.js 的 dnsTool 處理
import { fmtIp, parseIp } from '../engine/ip.js';
import { fmtIp6 } from '../engine/ip6.js';
import { resolveName, dnsSoa, dnsAxfr, dnsXferTick, recompute } from '../engine/sim.js';
import { isDnsServer, isSecondary, zoneOrigin, zoneSerial, sigOf, secExpired, SIG_LIFE } from '../engine/dns.js';
import { plainStamp } from '../engine/ops.js';
import { resolverOf, resolverEdns, resolverNeg, realSoa, BIND_EDNS } from '../engine/dnsneg.js';
import { SIM_EPOCH } from '../engine/ops.js';
import { digOpt, printOpt, printAuthority, printStats, digSize } from './dig-out.js';

const TYPES = ['a', 'aaaa', 'soa', 'axfr', 'dnskey', 'ns', 'mx', 'ptr', 'txt', 'cname', 'any'];
export const DNSX_HELP = [
  '  dig @<伺服器> <名稱> [soa|axfr|dnskey] [+dnssec] [+cd]   直接問某一台；+dnssec 看簽章、+cd 不做驗證；axfr 要整個區域',
  '  delv @<伺服器> <名稱>                     DNSSEC 驗證的結果（fully validated / unsigned / resolution failed）',
];
export const DNSX_SERVER_HELP = ['  sudo rndc zonestatus | refresh | retransfer | notify | sign | signing -list <區域>    BIND 的管理指令'];
/** 這一行要不要交給這裡：dig 帶了 @、+dnssec、+cd 或 soa / axfr / dnskey；delv；rndc */
export function isDnsxLine(c, args) {
  if (c === 'delv' || c === 'rndc') return true;
  if (c !== 'dig') return false;
  return args.some((a) => a.startsWith('@') || /^\+(dnssec|cd|nocd)$/i.test(a) || /^(soa|axfr|dnskey|ns)$/i.test(a));
}

/** RRSIG 的時間：20261231235959 */
function sigTime(st, dev, at) {
  const now = plainStamp(st, dev);
  const base = Date.UTC(now.yyyy, ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(now.mon), now.dd, ...now.time.split(':').map(Number));
  const x = new Date(base + (at - (st.clock || 0)) * 1000);
  const two = (n) => String(n).padStart(2, '0');
  return `${x.getUTCFullYear()}${two(x.getUTCMonth() + 1)}${two(x.getUTCDate())}${two(x.getUTCHours())}${two(x.getUTCMinutes())}${two(x.getUTCSeconds())}`;
}
const b64 = (seed, n = 44) => { let s = '', h = seed >>> 0; const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'; for (let k = 0; k < n; k++) { h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0; s += A[h % 64]; } return s; };

export function dnsxCmd(app, dev, c, args, sudo, line, print, commit) {
  const st = app.state, hint = (t) => print('  ↳ ' + t, 'hint');
  if (c === 'rndc') return rndc(app, dev, args, sudo, print, commit);
  // 參數：@伺服器、+選項、類型、名稱
  const at = args.find((a) => a.startsWith('@'));
  const flags = args.filter((a) => a.startsWith('+')).map((a) => a.toLowerCase());
  const words = args.filter((a) => !a.startsWith('@') && !a.startsWith('+') && !a.startsWith('-'));
  const tIdx = args.indexOf('-t');
  let type = tIdx >= 0 ? (args[tIdx + 1] || 'a').toLowerCase() : (words.find((w) => TYPES.includes(w.toLowerCase())) || 'a').toLowerCase();
  const name = (words.find((w) => !TYPES.includes(w.toLowerCase()) && (tIdx < 0 || w !== args[tIdx + 1])) || '').replace(/\.$/, '');
  if (c === 'delv') type = 'a';
  if (!name) { print(c === 'delv' ? '用法：delv @<伺服器> <名稱>' : '用法：dig @<伺服器> <名稱> [a|aaaa|soa|axfr|dnskey] [+dnssec] [+cd]', 'warn'); return true; }
  let server = null, srvTxt = '';
  if (at) {
    const v = at.slice(1);
    if (v === 'localhost' || v === '127.0.0.1') server = dev.ifaces.map((i) => i.rt && i.rt.ip).find((x) => x != null);
    else server = parseIp(v);
    if (server == null) {
      const r = resolveName(st, dev.id, v, 0, { nocache: true });
      if (!r.ok) { print(`dig: couldn't get address for '${v}': not found`, 'bad'); hint(r.reason); return true; }
      server = r.ip;
    }
    srvTxt = fmtIp(server);
  }
  const cd = flags.includes('+cd'), dnssec = flags.includes('+dnssec') || c === 'delv';
  const head = () => { print(''); print(`; <<>> DiG 9.18.28-0ubuntu0.24.04.1-Ubuntu <<>> ${args.join(' ')}`, 'dim'); print(';; global options: +cmd', 'dim'); };
  // 最後的統計（ui/dig-out.js）：size 是整個回答的位元組數，AXFR 印 XFR size
  const tail = (r, size, xfr = null) => printStats(print, st, dev, { ms: r && r.auth ? 1 : 24, server: srvTxt || (r && r.serverIp != null ? fmtIp(r.serverIp) : '?'), proto: type === 'axfr' ? 'TCP' : 'UDP', size, xfr });
  // 伺服器回的 OPT：問的是公共 DNS 就照它，其他是 BIND
  const ednsAt = (ip) => (resolverOf(ip) ? resolverEdns(resolverOf(ip)) : BIND_EDNS);
  const id = 10000 + (Math.floor((st.clock || 0) * 7 + name.length * 131) % 50000);

  if (type === 'axfr') {
    if (server == null) { print('; Transfer failed.', 'bad'); hint('dig axfr 要指定伺服器：dig axfr <區域> @<主要伺服器>'); return true; }
    head();
    const r = dnsAxfr(st, dev.id, name, server);
    app.showTrace(`${dev.name}> ${line}`, r.log || [], r.hops || [], r);
    if (!r.ok) { print(r.conn ? `;; communications error to ${srvTxt}#53: connection refused` : '; Transfer failed.', 'bad'); hint(r.reason + (r.conn ? '（區域轉送用 TCP 53，不是 UDP：防火牆只開 UDP 53 的話，查詢會通、轉送不會通）' : '')); return true; }
    const o = r.origin;
    const soaLine = `${o}.\t\t3600\tIN\tSOA\tns1.${o}. hostmaster.${o}. ${r.serial} ${r.soa.refresh} ${r.soa.retry} ${r.soa.expire} ${r.soa.minimum}`;
    print(soaLine, 'ok');
    for (const x of r.records) print(`${x.name}.\t\t${x.ttl ?? 3600}\tIN\t${x.type}\t${x.type === 'MX' ? `${x.pref ?? 10} ${x.value}.` : x.type === 'A' || x.type === 'AAAA' ? x.value : x.value + '.'}`, 'ok');
    if (r.sig) print(`${o}.\t\t3600\tIN\tDNSKEY\t257 3 ${r.sig.alg} ${b64(r.sig.ksk)}`, 'ok');
    print(soaLine, 'ok');
    // 整個區域放在一個訊息裡：SOA、記錄、（DNSKEY）、SOA，加上 OPT（xfrout.c：查詢有 EDNS 就加，BIND 帶 COOKIE）
    const soaRec = { type: 'SOA', name: o, ttl: 3600, value: { mname: `ns1.${o}`, rname: `hostmaster.${o}`, serial: r.serial, ...r.soa } };
    const xq = { name, ans: [soaRec, ...r.records.map((x) => ({ type: x.type, name: x.name, value: x.value, pref: x.pref, ttl: x.ttl ?? 3600 })), soaRec] };
    tail({ auth: true, serverIp: server }, null, { records: r.records.length + 2 + (r.sig ? 1 : 0), messages: 1, bytes: digSize(xq, digOpt(st, dev, BIND_EDNS, { seed: name }), r.sig ? [o.length + 2 + 10 + 4 + 33] : []) });
    hint(`serial ${r.serial}：次要伺服器就是用 serial 判斷要不要重新拿 — 改了記錄沒有把 serial 加一，次要伺服器永遠是舊的`);
    return true;
  }
  if (type === 'soa' || type === 'dnskey') {
    let r = dnsSoa(st, dev.id, name, server != null ? { server } : {});
    app.showTrace(`${dev.name}> ${line}`, r.log || [], r.hops || [], r);
    head();
    const so = r.dead ? null : digOpt(st, dev, ednsAt(r.serverIp), { seed: name });
    // 公共 DNS 沒有關卡裡的這個區域：量過的真的區域照真的回它的 SOA；名稱存在（遊戲的網際網路查得到）但不是區域是 NODATA；都不是就 NXDOMAIN。後兩種 Authority 是量過的區域的 SOA
    const ms = SIM_EPOCH + (st.clock || 0) * 1000, real = r.nx && type === 'soa' ? realSoa(name, ms) : null;
    if (real) r = { ok: true, auth: false, origin: real.name, serial: real.value.serial, soa: real.value, real, serverIp: r.serverIp, log: r.log, hops: r.hops };
    const nodata = r.nx && resolveName(st, dev.id, name, 0, { nocache: true, ...(server != null ? { server } : {}) }).ok;
    const sns = r.nx ? [resolverNeg(resolverOf(r.serverIp), name, ms)].filter(Boolean) : [];
    if (!r.ok && r.dead) { print(`;; communications error to ${srvTxt || (r.serverIp != null ? fmtIp(r.serverIp) : '?')}#53: ${r.connRefused ? 'connection refused' : 'timed out'}`, 'bad'); hint(r.reason + (r.connRefused ? '（對方回了 ICMP Port Unreachable：馬上就知道那個埠沒有程式在聽，不用等到逾時）' : '')); return true; }
    print(';; Got answer:', 'dim');
    print(`;; ->>HEADER<<- opcode: QUERY, status: ${r.ok || nodata ? 'NOERROR' : r.servfail ? 'SERVFAIL' : r.refused ? 'REFUSED' : 'NXDOMAIN'}, id: ${id}`, r.ok || nodata ? 'dim' : 'bad');
    const nAns = r.ok ? (type === 'soa' ? 1 : r.sig ? 2 : 0) : 0;
    print(`;; flags: qr${r.ok && r.auth ? ' aa' : ''} rd${r.auth ? '' : ' ra'}; QUERY: 1, ANSWER: ${nAns}, AUTHORITY: ${sns.length}, ADDITIONAL: ${so ? 1 : 0}`, 'dim');
    print(''); printOpt(print, so); print(';; QUESTION SECTION:', 'dim'); print(`;${name}.\t\t\tIN\t${type.toUpperCase()}`, 'pre');
    if (r.ok) {
      print(''); print(';; ANSWER SECTION:', 'dim');
      if (type === 'soa') print(r.real ? `${r.origin}.\t\t${r.real.ttl}\tIN\tSOA\t${r.soa.mname}. ${r.soa.rname}. ${r.serial} ${r.soa.refresh} ${r.soa.retry} ${r.soa.expire} ${r.soa.minimum}`
        : `${r.origin}.\t\t3600\tIN\tSOA\tns1.${r.origin}. hostmaster.${r.origin}. ${r.serial} ${r.soa.refresh} ${r.soa.retry} ${r.soa.expire} ${r.soa.minimum}`, 'ok');
      else if (r.sig) { print(`${r.origin}.\t\t3600\tIN\tDNSKEY\t257 3 ${r.sig.alg} ${b64(r.sig.ksk)} ; KSK; key id = ${r.sig.ksk}`, 'ok'); print(`${r.origin}.\t\t3600\tIN\tDNSKEY\t256 3 ${r.sig.alg} ${b64(r.sig.zsk)} ; ZSK; key id = ${r.sig.zsk}`, 'ok'); }
      else print('（這個區域沒有簽章：沒有 DNSKEY）', 'hint');
    }
    printAuthority(print, sns, '\t\t');
    // 回答的位元組數：SOA 一筆，DNSKEY 是 KSK 與 ZSK 兩筆（旗標、協定、演算法 4 個位元組加上 33 個位元組的公鑰）
    const sq = { name, ans: r.ok && type === 'soa' ? [r.real || { type: 'SOA', name: r.origin, ttl: 3600, value: { mname: `ns1.${r.origin}`, rname: `hostmaster.${r.origin}`, serial: r.serial, ...r.soa } }] : [], ns: sns };
    tail(r, digSize(sq, so, r.ok && type === 'dnskey' && r.sig ? [2 + 10 + 4 + 33, 2 + 10 + 4 + 33] : []));
    if (nodata) hint(`${name} 這個名稱存在，但不是一個區域（沒有自己的 SOA）：NOERROR、沒有答案（NODATA），Authority 是它所在的區域的 SOA`);
    else if (!r.ok) hint(r.reason);
    else if (type === 'soa') hint(`SOA 的數字依序是 serial ${r.serial}、refresh ${r.soa.refresh}、retry ${r.soa.retry}、expire ${r.soa.expire}、minimum ${r.soa.minimum}（秒）。主要和次要伺服器的 serial 一樣，資料才是一樣的`);
    return true;
  }
  // A / AAAA（+dnssec、+cd、delv）
  const six = type === 'aaaa';
  const r = resolveName(st, dev.id, name, 0, { nocache: true, ...(six ? { type: 'AAAA' } : {}), ...(server != null ? { server } : {}), ...(cd ? { cd: true } : {}) });
  app.showTrace(`${dev.name}> ${line}`, r.log, r.hops, r);
  const dead = !r.ok && !r.servfail && !/NXDOMAIN|找不到/.test(r.reason || '');
  const sec = r.dnssec, sig = sec && sec.sig;
  if (c === 'delv') {
    if (dead) { print(';; resolution failed: timed out', 'bad'); hint(r.reason); return true; }
    if (!r.ok) {
      print(`;; resolution failed: ${r.servfail ? 'SERVFAIL' : 'ncache nxdomain'}`, 'bad');
      if (r.dnssecWhy) print(`;; validating ${name}/A: ${r.ede === 7 ? 'RRSIG has expired' : r.ede === 9 ? 'no valid signature found (DS)' : 'insecurity proof failed'}`, 'bad');
      hint(r.dnssecWhy || r.reason);
      return true;
    }
    print(sec && sec.status === 'secure' ? '; fully validated' : '; unsigned answer', sec && sec.status === 'secure' ? 'ok' : 'warn');
    print(`${name}.\t\t${r.ttl}\tIN\t${six ? 'AAAA' : 'A'}\t${six ? fmtIp6(r.ip6) : fmtIp(r.ip)}`, 'ok');
    if (sig) print(`${name}.\t\t${r.ttl}\tIN\tRRSIG\t${six ? 'AAAA' : 'A'} ${sig.alg} ${name.split('.').length} ${r.ttl} ${sigTime(st, dev, sig.until)} ${sigTime(st, dev, sig.until - SIG_LIFE)} ${sig.zsk} ${zoneOf(st, sec)}. ${b64(sig.zsk + name.length)}`, 'ok');
    if (!(sec && sec.status === 'secure')) hint(sec && sec.status === 'auth' ? 'delv 要問會做遞迴的 resolver 才能驗證整條信任鏈（例如 @8.8.8.8）' : '這個名稱的區域沒有 DS（父網域沒有委派信任）：不驗證，照樣回答');
    return true;
  }
  head();
  if (dead) { print(`;; communications error to ${srvTxt || (r.serverIp != null ? fmtIp(r.serverIp) : '?')}#53: ${r.connRefused ? 'connection refused' : 'timed out'}`, 'bad'); print(';; no servers could be reached', 'bad'); hint(r.reason + (r.connRefused ? '（對方回了 ICMP Port Unreachable：馬上就知道那個埠沒有程式在聽，不用等到逾時）' : '')); return true; }
  const ok = r.ok, status = ok ? 'NOERROR' : r.servfail ? 'SERVFAIL' : 'NXDOMAIN';
  const ad = ok && sec && sec.status === 'secure';
  const ans = ok ? [{ t: six ? 'AAAA' : 'A', v: six ? fmtIp6(r.ip6) : fmtIp(r.ip) }] : [];
  print(';; Got answer:', 'dim');
  print(`;; ->>HEADER<<- opcode: QUERY, status: ${status}, id: ${id}`, ok ? 'dim' : 'bad');
  // 線路上的回答：AA、查不到的時候 Authority 的 SOA；OPT 照回答的伺服器（DO 照抄、驗證失敗的 EDE）
  const w = r.wire || { name, ans: [] }, ns = w.ns || [], aa = r.wire ? !!w.aa : !!r.auth;
  const o = digOpt(st, dev, r.edns, { seed: name, dnssec, ede: !ok && r.ede ? { code: r.ede, text: r.edeText } : null });
  print(`;; flags: qr${aa ? ' aa' : ''} rd${aa ? '' : ' ra'}${ad ? ' ad' : ''}${cd ? ' cd' : ''}; QUERY: 1, ANSWER: ${ans.length + (ok && dnssec && sig ? 1 : 0)}, AUTHORITY: ${ns.length}, ADDITIONAL: ${o ? 1 : 0}`, 'dim');
  print(''); printOpt(print, o); print(';; QUESTION SECTION:', 'dim'); print(`;${name}.\t\t\tIN\t${six ? 'AAAA' : 'A'}`, 'pre');
  if (ok) {
    print(''); print(';; ANSWER SECTION:', 'dim');
    for (const x of ans) print(`${name}.\t\t${r.ttl}\tIN\t${x.t}\t${x.v}`, 'ok');
    if (dnssec && sig) print(`${name}.\t\t${r.ttl}\tIN\tRRSIG\t${six ? 'AAAA' : 'A'} ${sig.alg} ${name.split('.').length} ${r.ttl} ${sigTime(st, dev, sig.until)} ${sigTime(st, dev, sig.until - SIG_LIFE)} ${sig.zsk} ${zoneOf(st, sec)}. ${b64(sig.zsk + name.length)}`, (st.clock || 0) > sig.until ? 'warn' : 'ok');
  }
  printAuthority(print, ns, '\t\t');
  // RRSIG 不在線路上的回答裡：名稱壓縮 2、固定 10、資料 18 + 簽署者的名稱（不壓縮）+ 33 個位元組的簽章
  tail(r, digSize(w, o, ok && dnssec && sig ? [2 + 10 + 18 + zoneOf(st, sec).length + 2 + 33] : []));
  if (!ok) hint(r.dnssecWhy ? `${r.dnssecWhy}。加 +cd（不驗證）再查一次：答案拿得到的話，就是 DNSSEC 驗證失敗，不是名稱不存在` : r.reason);
  else if (dnssec && sig) hint(`RRSIG 的兩個時間是簽章的到期與生效 (${sigTime(st, dev, sig.until)} / ${sigTime(st, dev, sig.until - SIG_LIFE)})。${ad ? 'flags 有 ad：resolver 驗證過整條信任鏈' : sec.status === 'auth' ? '直接問權威伺服器不會有 ad：它只負責回答，驗證是 resolver 的事' : cd ? '+cd 叫 resolver 不要驗證' : '這個 resolver 不做 DNSSEC 驗證（沒有 ad）'}`);
  else if (dnssec) hint('沒有 RRSIG：這個區域沒有簽章');
  return true;
}
const zoneOf = (st, sec) => { const d = st.devices[sec.nsDev]; return d ? zoneOrigin(d) : ''; };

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
