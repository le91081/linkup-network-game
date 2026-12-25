// 主機上另外兩個看路徑的工具（traceroute 在 terminal.js）：
//   tracepath（iputils）：不用 root，一站一站走，順便量出這條路徑的 MTU
//   mtr：traceroute 加上 ping —— 每一站送好幾輪，報表上是每一站的掉包率與來回時間
// 探測封包都是真的走一次（engine/traceroute.js 的 tracepath / mtrReport）；這裡只管選項與印出來的樣子。
import { eaiAgain, lookupRoute, resolveName, transact } from '../engine/sim.js';
import { gaiText } from './term-addrs.js';
import { transact6 } from '../engine/sim6.js';
import { fmtIp, parseIp } from '../engine/ip.js';
import { fmtIp6, parseIp6 } from '../engine/ip6.js';
import { TRACEPATH_PORT, mtrReport, tracepath, unrWhy, ADMIN_UNR } from '../engine/traceroute.js';
import { deviceTime } from '../engine/ops.js';
import { strftime } from './term-date.js';

export const PATH_CMDS = new Set(['tracepath', 'tracepath6', 'mtr']);
export const PATH_HELP = [
  '  tracepath <IP 或網域>   一站一站走，順便量出這條路徑的 MTU（不用 root；-n 只印位址、-b 名稱和位址都印、-l 一開始的封包大小、-m 最多幾站）',
  '  mtr -r <IP 或網域>      traceroute 加 ping：每一站送 10 輪，列出掉包率與來回時間（-c 幾輪、-n、-w 不截斷名稱、-u 用 UDP、-T -P 443 用 TCP）',
];

/** !H 是這台電腦自己回報的：問不到下一站的 MAC。目的地不在同一個網段的話，下一站是閘道，不是目的地 */
export function noMacWhy(dev, dst, v6) {
  const a = v6 ? fmtIp6(dst) : fmtIp(dst), how = `（${v6 ? '鄰居探索' : 'ARP'} 等了 3 秒沒有回應），核心自己回報 Host Unreachable`;
  let gw = null;
  if (v6) {
    const ifs = dev.ifaces.filter((i) => i.rt && i.rt.v6), same = (x) => x.bits > 0 && (x.ip >> BigInt(128 - x.bits)) === (dst >> BigInt(128 - x.bits));
    if ((dst >> 118n) !== 0x3fan && !ifs.some((i) => (i.rt.v6.addrs || []).some(same))) gw = (ifs.find((i) => i.rt.v6.gw != null) || { rt: { v6: {} } }).rt.v6.gw;
  } else { const r = lookupRoute(dev, dst); if (r && r.via != null) gw = r.via; }
  return gw != null
    ? `!H：${a} 不在這台電腦的網段，要先交給閘道 ${v6 ? fmtIp6(gw) : fmtIp(gw)}，可是問不到閘道的 MAC${how}`
    : `!H：${a} 和這台電腦在同一個網段，但是問不到它的 MAC${how}`;
}

/**
 * 目的地：位址，或名稱（這台電腦有全域的 IPv6 位址、名稱又有 AAAA 記錄時優先用 IPv6；-4 / -6 可以指定）。
 * 回傳 { v6, dst, named, pre（查名稱的追蹤紀錄）, viaAAAA } 或 { err（getaddrinfo 的錯誤訊息）, why }
 */
function pickDst(st, dev, target, fam) {
  const none = { log: [], hops: [] };
  if (target.includes(':')) {
    const ip = parseIp6(target);
    if (ip == null) return { err: 'Name or service not known', why: 'IPv6 位址的格式不正確' };
    return fam === 4 ? { err: 'Address family for hostname not supported', why: '-4 是只用 IPv4，但是給的是 IPv6 位址' } : { v6: true, dst: ip, named: false, pre: none };
  }
  if (parseIp(target) != null) return fam === 6 ? { err: 'Address family for hostname not supported', why: '-6 是只用 IPv6，但是給的是 IPv4 位址' } : { v6: false, dst: parseIp(target), named: false, pre: none };
  const has6 = dev.ifaces.some((i) => i.rt && i.rt.v6 && i.rt.v6.addrs.length);
  const r6 = fam !== 4 && st.v6 && (fam === 6 || has6) ? resolveName(st, dev.id, target, 0, { type: 'AAAA' }) : null;
  if (fam === 6 && !(r6 && r6.ok)) return { err: r6 ? gaiText(r6) : 'Name or service not known', why: r6 ? r6.reason : '這台電腦沒有 IPv6' };
  if (r6 && r6.ok) return { v6: true, dst: r6.ip6, named: true, pre: r6, viaAAAA: fam !== 6 };
  const r = resolveName(st, dev.id, target);
  if (!r.ok) return { err: eaiAgain(r) ? 'Temporary failure in name resolution' : 'Name or service not known', why: r.reason };
  return { v6: false, dst: r.ip, named: true, pre: r };
}

/** 一站的名稱：Ubuntu 把預設閘道顯示成 _gateway、自己是主機名稱；其他的站沒有反解，名稱就是位址 */
function namer(st, dev, p, target, host) {
  const { v6, dst } = p;
  const out = v6 ? null : lookupRoute(dev, dst), gw = out && out.iface && out.iface.rt ? out.iface.rt.gw : null;
  const ip = (a) => (v6 ? fmtIp6(a) : fmtIp(a));
  const name = (x) => (x.self ? host : x.reached && p.named ? target : !v6 && gw != null && x.from === gw ? '_gateway' : ip(x.from));
  return { ip, name };
}

/** 畫面上佔幾個字寬：中文與全形的符號算兩個 */
const wid = (s) => { let n = 0; for (const ch of s) n += ch.codePointAt(0) > 0x2e7f ? 2 : 1; return n; };

/**
 * 名稱那一欄要多寬：真的工具是固定的（full）。知道終端機一行放得下幾個字（cols）、照原樣又放不下的時候，縮到剛好放得下，
 * 但是至少比最長的名稱多一個空白。cells：每一行的 { s（名稱）, right（名稱後面的東西） }；lead：名稱前面有幾個字
 */
function hostWidth(cols, full, lead, cells) {
  if (!cols) return full;
  const need = 1 + Math.max(0, ...cells.map((c) => c.s.length)), rest = Math.max(0, ...cells.map((c) => wid(c.right.trimEnd())));
  return Math.max(need, Math.min(full, cols - lead - rest));
}

/**
 * tracepath [-4 | -6] [-n | -b] [-l 封包大小] [-m 最多幾站] [-p 埠] <目的地>[/埠]
 * 印出來的樣子照 iputils：「 1?: [LOCALHOST]                      pmtu 1500」、「 1:  名稱（補到 52 個字）  0.432ms 」、
 * 後面接 pmtu N / reached / asymm N / !H；最後一行「     Resume: pmtu 1500 hops 4 back 4 」
 */
function tracepathCmd(app, dev, c, args, line, print, env) {
  const st = app.state, hint = (t) => print('  ↳ ' + t, 'hint');
  const USAGE = '用法：tracepath [-4 | -6] [-n | -b] [-l 封包大小] [-m 最多幾站] [-p 埠] <IP 或網域>';
  let target = '', max = 30, len = null, port = 0, bad = null, numeric = false, both = false, fam = c.endsWith('6') ? 6 : 0;
  const num = (v, lo, hi) => {
    if (!/^-?\d+$/.test(String(v ?? ''))) { bad ||= `tracepath: invalid argument: '${v ?? ''}'`; return null; }
    if (+v < lo || +v > hi) { bad ||= `tracepath: invalid argument: '${v}': out of range: ${lo} <= value <= ${hi}`; return null; }
    return +v;
  };
  for (let k = 0; k < args.length; k++) {
    const x = args[k];
    if (x === '-m') max = num(args[++k], 1, 255) ?? max;
    else if (x === '-l') len = num(args[++k], 0, 2147483647);
    else if (x === '-p') port = num(args[++k], 0, 65535) ?? 0;
    else if (x === '-n') numeric = true;
    else if (x === '-b') both = true;
    else if (x === '-4') fam = 4;
    else if (x === '-6') fam = 6;
    else if (x === '-V') { print('tracepath from iputils 20240117'); return; }
    else if (x.startsWith('-') && x.length > 1) bad ||= `tracepath: invalid option -- '${x.replace(/^-+/, '')}'`;
    else if (!target) target = x;
  }
  if (bad) { print(bad, 'bad'); if (/invalid option/.test(bad)) print(USAGE, 'warn'); return; }
  if (!target) { print(USAGE, 'warn'); return; }
  // 目的地後面可以直接接埠：tracepath 8.8.8.8/33434
  const slash = /^(.+)\/(\d+)$/.exec(target);
  if (slash) { target = slash[1]; port = port || +slash[2]; }
  const p = pickDst(st, dev, target, fam);
  if (p.err) { print(`tracepath: ${target}: ${p.err}`, 'bad'); if (p.why) hint(p.why); return; }
  const { v6, dst, named, pre } = p, a = v6 ? fmtIp6(dst) : fmtIp(dst), over = v6 ? 48 : 28, start = v6 ? 128000 : 65535;
  if (len != null && len <= over) {
    print(`tracepath: pktlen must be within: ${over} < value <= 2147483647`, 'bad');
    hint(`-l 是整個 IP 封包的大小：光是 ${v6 ? 'IPv6 標頭（40）' : 'IP 標頭（20）'}加上 UDP 標頭（8）就 ${over} 個位元組了`);
    return;
  }
  const t = tracepath(st, dev.id, { dst, v6, max, ...(len ? { len } : {}), ...(port ? { port } : {}) });
  const res = t.res || {}, devName = (id) => (st.devices[id] ? st.devices[id].name : '');
  app.showTrace(`${dev.name}> ${line}`, [...pre.log, ...t.log], [...pre.hops, ...t.hops], { ...res, ok: t.reached });
  if (p.viaAAAA) hint(`${target} 有 AAAA 記錄，這台電腦也有 IPv6 位址，所以用 IPv6；要用 IPv4 請加 -4`);
  const { ip, name } = namer(st, dev, p, target, env.host);
  // -n 只印位址；預設印名稱（查不到反解的就是位址）；-b 兩個都印
  const label = (x) => (numeric ? ip(x.from) + (both ? ` (${name(x)})` : '') : name(x) + (both ? ` (${ip(x.from)})` : ''));
  const tm = (ms) => { const us = Math.max(1, Math.round(ms * 1000)); return `${String(Math.floor(us / 1000)).padStart(3)}.${String(us % 1000).padStart(3, '0')}ms `; };
  // tracepath 看的是 errno（核心的 icmp_err_convert / icmpv6_err_convert）：IPv4 的 13（filtered）、10 是 EHOSTUNREACH → !H，9 是 ENETUNREACH → !N，
  // 2（protocol）是 ENOPROTOOPT → 沒有記號、印 NET ERROR；IPv6 的 1、5、6 是 EACCES → !A
  const MARK = v6 ? { N: '!N', H: '!H', A: '!A', PF: '!A', RR: '!A' } : { N: '!N', H: '!H', A: '!H', NP: '!N', HP: '!H', PR: '' };
  const lastRow = t.rows[t.rows.length - 1], lastTtl = lastRow ? lastRow.ttl : 0;
  const ispFirst = (t.rows.find((x) => x.isp) || {}).ttl || 0;
  // 每一站那一行：主機、後面的時間與標記；括號裡的設備名稱是遊戲加的註解（真的 tracepath 只有名稱或位址）
  const cell = (x) => {
    const tail = x.pmtu ? `pmtu ${x.pmtu}` : x.reached ? 'reached' : x.code ? MARK[x.code] : x.asymm != null ? `asymm ${String(x.asymm).padStart(2)} ` : '';
    const note = x.reached || x.self ? '' : x.isp ? (x.ttl === ispFirst && res.isp && res.isp.edge === x.from ? '  （業者的閘道）' : '') : `  （${devName(x.dev)}）`;
    return { s: label(x), right: `${tm(x.ms)}${tail}${note}` };
  };
  const cells = new Map(t.rows.filter((x) => x.kind === 'hop').map((x) => [x, cell(x)]));
  // 主機那一欄真的是固定 52 個字（一般的終端機一行有 80 個字）。這裡的面板比較窄：放不下的時候把那一欄縮到剛好放得下，
  // 免得每一站都折成兩行；面板夠寬（或在 Node 裡，不知道寬度）就照原樣
  const HW = hostWidth(env.cols, 52, 5, [...cells.values()]);
  const host = (s) => s + ' '.repeat(Math.max(1, HW - s.length));
  let firstIsp = 0, lastIsp = 0, lost = null, shrink = null, asym = null, twice = false;
  for (const x of t.rows) {
    const n = String(x.ttl).padStart(2);
    if (x.isp) { firstIsp ||= x.ttl; lastIsp = x.ttl; }
    if (x.kind === 'local') print(`${n}?: ${'[LOCALHOST]'.padEnd(Math.min(32, HW))} pmtu ${x.pmtu}`);
    else if (x.kind === 'sendfail') print(`${n}:  send failed`, 'bad');
    else if (x.kind === 'reply') print(`${n}?: reply received 8)`, 'ok');
    else if (x.kind === 'none') {
      if (!x.isp && !x.noIp && x.why && !lost && !(t.stuck && x === lastRow)) lost = x;
      print(`${n}:  no reply` + (x.noIp ? `  （VPN 通道裡的那一站：${devName(x.dev)}）` : ''), t.stuck && x === lastRow ? 'bad' : undefined);
    } else {
      if (x.pmtu) shrink ||= x;
      if (x.asymm != null) asym ||= x;
      if (x.reached && lastRow !== x) twice = true;
      const c = cells.get(x);
      print(`${n}:  ${host(c.s)}${c.right}`, x.reached ? 'ok' : x.code ? 'bad' : undefined);
      if (x.code && !MARK[x.code]) print('tracepath: NET ERROR: Protocol not available', 'bad stderr');
    }
  }
  if (t.stuck) {
    for (let n = lastTtl + 1; n <= Math.min(max, lastTtl + 2); n++) print(`${String(n).padStart(2)}:  no reply`, 'bad');
    if (lastTtl + 2 < max) hint(`之後一直到第 ${max} 站都是 no reply：真的 tracepath 每一站要試三次、每次等一秒才換下一站，這裡省略`);
  }
  if (t.stuck || t.tooMany) print(`     Too many hops: pmtu ${t.pmtu}`);
  print(`     Resume: pmtu ${t.pmtu} ${t.hopsTo >= 0 ? `hops ${t.hopsTo} ` : ''}${t.hopsFrom >= 0 ? `back ${t.hopsFrom} ` : ''}`, t.reached ? 'ok' : undefined);

  const first = t.rows[0];
  if (first && first.kind === 'local') hint(`[LOCALHOST] pmtu ${first.pmtu}：tracepath 一開始不知道 MTU，先送一個 ${len || start} 位元組、不准分段的封包，核心回報出口的 MTU 是 ${first.pmtu}。封包的大小一變，那一站就重新探測一次，所以第 1 站出現兩次`);
  if (shrink) hint(`第 ${shrink.ttl} 站那一行的 pmtu ${shrink.pmtu}：${devName(shrink.dev)}（${ip(shrink.from)}）往下一段送的時候放不下 —— 探測封包不准分段，它丟掉並回報${v6 ? ' ICMPv6 Packet Too Big' : ' ICMP「需要分段」'}（下一段的 MTU ${shrink.pmtu}）。tracepath 改用 ${shrink.pmtu} 位元組再探測同一站`);
  if (asym) hint(`asymm ${asym.asymm}：去的時候這是第 ${asym.ttl} 站，它的回答卻走了 ${asym.asymm} 站才回來 —— 去和回走的不是同一條路（tracepath 是從回答剩下的 ${v6 ? 'Hop Limit' : 'TTL'} 回推的，猜對方一開始是 64、128 或 255）`);
  if (lastIsp > firstIsp) hint(`第 ${firstIsp}–${lastIsp} 站在網際網路上：業者與上游骨幹的路由器。${v6 ? '3fff:… 是保留給文件用的位址（RFC 9637），這裡代表骨幹路由器的全域位址' : '100.64.x.x 是電信業者內部共用的位址（RFC 6598）'}，no reply 是那一站不回應 —— 都很常見，不代表不通`);
  if (lost) hint(`第 ${lost.ttl} 站的 no reply：探測封包到了那一站，它回的錯誤訊息卻沒有回到這裡 —— ${lost.why}`);
  if (t.reached) {
    if (twice) hint('目的地出現兩次：封包的大小從一開始的猜測改成真正的 MTU 之後，同一站會重新探測一次');
    if (first && first.self) hint(`${a} 是這台電腦自己的位址：封包走 loopback（MTU 65536），沒有離開這台電腦`);
    else hint(`Resume：這條路徑的 MTU 是 ${t.pmtu}（不用分段、一次送得過去的最大 IP 封包）；去 ${t.hopsTo} 站${t.hopsFrom >= 0 ? `、回 ${t.hopsFrom} 站` : ''}`);
    return;
  }
  if (t.sendFail) {
    print('  ↳ send failed：這台電腦自己就沒有往那裡的路由（sendto 回 Network is unreachable），探測封包根本沒有送出去', 'hint');
    if (lastRow.why) hint(lastRow.why);
    return;
  }
  if (t.stop) {
    const m = [...t.rows].reverse().find((x) => x.code);
    if (m && m.self) hint(noMacWhy(dev, dst, v6));
    else {
      const ERRNO = { '!H': 'EHOSTUNREACH', '!N': 'ENETUNREACH', '!A': 'EACCES' }, mk = MARK[t.stop];
      // tracepath 不看 ICMP 的種類、只看核心轉成的 errno：被擋掉的（IPv4 的 13、10）和找不到主機一樣是 !H
      hint(`${mk || 'NET ERROR'}：${unrWhy(t.stop, v6)}${!v6 && t.stop !== 'N' && t.stop !== 'H' ? `—— tracepath 只看核心轉成的 errno：${mk ? `這種 ICMP 是 ${ERRNO[mk]}，所以印 ${mk}（traceroute 會印 ${t.stop === 'PR' ? '!P' : '!X'}）` : 'protocol unreachable 是 ENOPROTOOPT，沒有記號，印成 NET ERROR（traceroute 會印 !P）'}` : ''}`);
    }
    if (res.reason) hint(res.reason);
  } else if (t.stuck) { if (res.reason) hint(res.reason); }
  else if (t.tooMany) hint(`走了 ${max} 站還沒到（-m 可以調整最多幾站，預設 30）`);
  // tracepath 只會送 UDP：只放行 ping 的防火牆 / ACL 會把它擋掉
  if (t.stuck || ADMIN_UNR.includes(t.stop)) {
    const icmp = v6 ? transact6(st, dev.id, dst, { quiet: true }) : transact(st, dev.id, { proto: 'icmp', dst, quiet: true });
    if (icmp.ok) hint(`ping 得到 ${a}，tracepath 卻走不完：tracepath 只會送 UDP（目的埠 ${port || TRACEPATH_PORT} 起），路上的防火牆或 ACL 只放行了 ICMP。改用 traceroute -I ${named ? target : a}（ICMP Echo），或 sudo traceroute -T -p 443（TCP SYN）`);
  }
}

/**
 * mtr [-r] [-w] [-c 幾輪] [-n | -b] [-u | -T] [-P 埠] [-4 | -6] [-m 最多幾站] [-f 從第幾站] [-s 封包大小] <目的地>
 * 報表的樣子照 mtr 0.95：「Start: 2026-01-05T09:00:12+0800」、「HOST: 主機名稱 … Loss%   Snt   Last   Avg  Best  Wrst StDev」、
 * 每一站「  1.|-- 名稱 …  0.0%    10    0.4   0.4   0.3   0.5   0.1」；不加 -w 的時候統計欄位固定從第 34 個字開始，名稱太長會被蓋掉。
 */
function mtrCmd(app, dev, args, line, print, env) {
  const st = app.state, hint = (t) => print('  ↳ ' + t, 'hint');
  const USAGE = '用法：mtr [-r | -w] [-c 幾輪] [-n | -b] [-u | -T] [-P 埠] [-4 | -6] [-m 最多幾站] [-f 從第幾站] [-s 封包大小] <IP 或網域>';
  const LONG = { '--report': 'r', '--report-wide': 'w', '--report-cycles': 'c', '--no-dns': 'n', '--show-ips': 'b', '--udp': 'u', '--tcp': 'T', '--port': 'P', '--max-ttl': 'm', '--first-ttl': 'f', '--psize': 's', '--interval': 'i', '--curses': 't', '--json': 'j', '--xml': 'x', '--csv': 'C', '--raw': 'l', '--version': 'v', '--help': 'h' };
  const TAKES = 'cPmfsi';
  let target = '', cycles = 10, report = false, wide = false, numeric = false, both = false, method = 'icmp', port = 0, max = 30, first = 1, size = 64, fam = 0, bad = null, other = '', ver = false, help = false;
  const int = (v, lo, hi) => { if (!/^\d+$/.test(String(v ?? '')) || +v < lo || +v > hi) { bad ||= `mtr: invalid argument: '${v ?? ''}'`; return null; } return +v; };
  const set = (s, v) => {
    if (s === 'r') report = true;
    else if (s === 'w') { report = true; wide = true; }
    else if (s === 'c') cycles = int(v, 1, 100000) ?? cycles;
    else if (s === 'n') numeric = true;
    else if (s === 'b') both = true;
    else if (s === 'u') method = 'udp';
    else if (s === 'T') method = 'tcp';
    else if (s === 'P') port = int(v, 1, 65535) ?? port;
    else if (s === 'm') max = int(v, 1, 255) ?? max;
    else if (s === 'f') first = int(v, 1, 255) ?? first;
    else if (s === 's') size = int(v, 28, 4470) ?? size;
    else if (s === 'i') { if (!(+v > 0)) bad ||= `mtr: invalid argument: '${v ?? ''}'`; }
    else if (s === '4') fam = 4;
    else if (s === '6') fam = 6;
    else if ('jxCl'.includes(s)) other = s;
    else if (s === 'v') ver = true;
    else if (s === 'h') help = true;
    else if (s !== 't') bad ||= `mtr: invalid option -- '${s}'`;
  };
  for (let k = 0; k < args.length; k++) {
    const x = args[k];
    if (x.startsWith('--')) {
      const [nm, val] = x.split('='), s = LONG[nm];
      if (!s) bad ||= `mtr: unrecognized option '${nm}'`;
      else set(s, TAKES.includes(s) ? val ?? args[++k] : undefined);
    } else if (x.startsWith('-') && x.length > 1) {
      // 短的選項可以黏在一起：-rw、-rwc 20、-rnc5
      for (let j = 1; j < x.length; j++) {
        const s = x[j];
        if (TAKES.includes(s)) { set(s, x.slice(j + 1) || args[++k]); break; }
        set(s);
      }
    } else if (!target) target = x;
  }
  if (ver) { print('mtr 0.95'); return; }
  if (help) { print(USAGE, 'warn'); return; }
  if (bad) { print(bad, 'bad'); if (/option/.test(bad)) print(USAGE, 'warn'); return; }
  if (other) { print('mtr: 這個模擬只有文字的報表（-r、-w），沒有 JSON / XML / CSV / raw 的輸出格式', 'warn'); return; }
  if (!target) { print(USAGE, 'warn'); return; }
  if (first > max) { print('mtr: first ttl is greater than max ttl', 'bad'); return; }
  const p = pickDst(st, dev, target, fam);
  if (p.err) { print(`mtr: Failed to resolve host: ${target}: ${p.err}`, 'bad'); if (p.why) hint(p.why); return; }
  const { v6, dst, pre } = p, a = v6 ? fmtIp6(dst) : fmtIp(dst);
  // 每一輪每一站都真的送一個：輪數太多會算很久，這裡最多 100 輪
  const asked = cycles;
  cycles = Math.min(cycles, 100);
  // UDP 從 33000 起每送一個加 1；TCP 預設打 80
  const rep = mtrReport(st, dev.id, { dst, v6, cycles, method, max, first, bytes: size, ...(port ? { port } : method === 'udp' ? { port: 33000 } : {}) });
  const res = rep.res || {}, devName = (id) => (st.devices[id] ? st.devices[id].name : '');
  app.showTrace(`${dev.name}> ${line}`, [...pre.log, ...rep.log], [...pre.hops, ...rep.hops], { ...res, ok: rep.reached });
  if (p.viaAAAA) hint(`${target} 有 AAAA 記錄，這台電腦也有 IPv6 位址，所以用 IPv6；要用 IPv4 請加 -4`);
  if (!report) hint(`真的 mtr 不加 -r 是全螢幕、每秒更新一次的畫面（按 q 離開）；這裡直接給送完 ${cycles} 輪之後的報表，和 mtr -r 一樣`);
  if (asked > cycles) hint(`這個模擬最多送 100 輪（-c ${asked} 當成 -c 100）`);
  const { ip, name } = namer(st, dev, p, target, env.host);
  const label = (x) => (x.from == null ? '???' : numeric ? ip(x.from) : name(x) + (both && name(x) !== ip(x.from) ? ` (${ip(x.from)})` : ''));
  const names = rep.rows.map(label);
  // -w：名稱的欄位照最長的那一個放寬；不加的話統計欄位固定從第 34 個字開始，放不下的名稱被蓋掉
  const W = Math.max(env.host.length, ...names.map((s) => s.length));
  const HEAD = ' Loss%   Snt   Last   Avg  Best  Wrst StDev', rowHead = (x, k) => ` ${String(x.ttl).padStart(2)}.|-- ${names[k]}`;
  // 這裡的面板比一般的終端機（一行 80 個字）窄：不加 -w 的時候，統計欄位往前縮到最長的名稱後面（面板夠寬或在 Node 裡就照原樣的 33）；
  // 還是放不下的話整張表橫向捲動，不折行
  const HC = env.cols ? Math.min(33, Math.max(env.cols - HEAD.length, `HOST: ${env.host}`.length, ...rep.rows.map((x, k) => rowHead(x, k).length))) : 33;
  const lay = (head, pad, body) => (wide ? head.padEnd(pad) : head.padEnd(HC).slice(0, HC)) + body;
  const f1 = (v) => ' ' + v.toFixed(1).padStart(5);
  const ts = deviceTime(st, dev);
  print(`Start: ${strftime('%Y-%m-%dT%H:%M:%S%z', ts.ms, ts.tz)}`);
  print(lay(`HOST: ${env.host}`, 6 + W, HEAD), 'pre');
  const lastRow = rep.rows[rep.rows.length - 1];
  let firstIsp = 0, lastIsp = 0, quiet = null, cut = false;
  rep.rows.forEach((x, k) => {
    if (x.isp) { firstIsp ||= x.ttl; lastIsp = x.ttl; }
    if (x.from == null && x !== lastRow) quiet ||= x;
    if (!wide && names[k].length > 25) cut = true;
    // Loss% 的欄位只有 6 個字：100.0% 的百分比符號放不下（真的 mtr 也是這樣）
    const body = (' ' + x.loss.toFixed(1).padStart(4) + '%').slice(0, 6) + ' ' + String(x.snt).padStart(5) + ' ' + f1(x.last) + f1(x.avg) + f1(x.best) + f1(x.wrst) + f1(x.stdev);
    const note = x.from == null ? (x.noIp ? `  （VPN 通道裡的那一站：${devName(x.dev)}）` : '') : x.reached ? '' : x.isp ? (x.ttl === firstIsp && res.isp && res.isp.edge === x.from ? '  （業者的閘道）' : '') : `  （${devName(x.dev)}）`;
    print(lay(rowHead(x, k), 8 + W, body) + note, (x.reached ? 'ok ' : (x.from == null && x === lastRow && !rep.reached) || x.code ? 'bad ' : '') + 'pre');
  });
  hint(`Loss% 掉了幾成、Snt 送了幾個、Last / Avg / Best / Wrst 是最近一次 / 平均 / 最快 / 最慢的來回時間（毫秒）、StDev 是標準差。每一站送的是${method === 'icmp' ? (v6 ? ' ICMPv6 Echo' : ' ICMP Echo') : method === 'udp' ? ' UDP' : ` TCP SYN（埠 ${port || 80}）`}，一輪一個`);
  if (env.cols && (wide ? 8 + W : HC) + HEAD.length > env.cols) hint('這張表比面板寬：在終端機裡左右捲動（Shift + 滾輪）看後面的欄位，或拖面板邊緣的把手把面板拉寬');
  if (cut) hint('名稱太長、後面被統計欄位蓋掉了：加 -w（--report-wide）就不會截斷');
  if (lastIsp > firstIsp) hint(`第 ${firstIsp}–${lastIsp} 站在網際網路上：業者與上游骨幹的路由器。${v6 ? '3fff:… 是保留給文件用的位址（RFC 9637）' : '100.64.x.x 是電信業者內部共用的位址（RFC 6598）'}`);
  if (quiet) hint('中間的 ???（Loss 100%）：那一站不回 Time Exceeded。後面的站照樣有回答，就表示封包有過去 —— 只是那一站不回，不是斷在那裡。判斷掉包要看最後一站');
  if (rep.reached) return;
  const m = rep.rows.find((x) => x.code);
  if (m) hint(`最後一站 ${ip(m.from)} 回的是 Destination Unreachable：${unrWhy(m.code, v6, '它')}，所以到這裡為止`);
  else hint(`沒有到 ${a}：最後一列的 ??? 之後就沒有任何回答了（真的 mtr 也只多列這一行）`);
  if (res.reason) hint(res.reason);
  if (rep.looped) hint('同樣的幾台路由器一再出現，就是路由迴圈：封包在它們之間繞到 TTL 用完');
}

export function pathCmd(app, dev, c, args, line, print, env) {
  if (c === 'mtr') mtrCmd(app, dev, args, line, print, env);
  else tracepathCmd(app, dev, c, args, line, print, env);
}
