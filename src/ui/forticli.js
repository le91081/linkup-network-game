// FortiGate 的 CLI 分頁：FortiOS 的 config → edit → set → next → end
import { h, ownKeys, escLine } from './dom.js';
import { parseIp, fmtIp } from '../engine/ip.js';
import { transact } from '../engine/sim.js';
import { transact6 } from '../engine/sim6.js';
import { parseIp6, fmtIp6 } from '../engine/ip6.js';
import { PING6_ERR } from '../engine/pingjob.js';
import { pingStats } from '../engine/latency.js';
import { traceroute } from '../engine/traceroute.js';
import { fortiSession } from '../engine/fortios.js';
import { sniffing, stopSniff } from '../engine/wire.js';
import { consoleFollow } from './cli.js';
// 互相 import：ioshop.js 也用這個檔案的 fortiRun（都是 function 宣告，呼叫的時候早就初始化好了）
import { hopStart, hopInput, isFortiHop } from './ioshop.js';

const HELP = {
  config: '進入一個設定區段，例如 config firewall policy',
  show: '顯示設定；在最外層可以接區段名稱，例如 show firewall policy',
  get: 'get system status / get system interface / get system ha status / get router info routing-table all / get vpn ipsec tunnel summary / get system info admin status',
  diagnose: "diagnose sniffer packet any 'host <IP>' 4 / diagnose debug flow … / diagnose sys session list | stat / diagnose vpn tunnel list / diagnose hardware deviceinfo nic <埠> / diagnose sys ntp status",
  execute: 'execute ping / traceroute <IP> / ping6 / tracert6 <IPv6 位址> / ssh <帳號>@<IP> / ssh6 <帳號>@<IPv6> / telnet <IP> / ssh-options source <IP> / backup config tftp <檔名> <IP> / restore config tftp <檔名> <IP> / restore image tftp <檔名> <IP> / log display / date / reboot',
  edit: '編輯或新增一筆，例如 edit 1、edit "HQ"；edit 0 會自動用下一個編號',
  delete: '刪除一筆',
  move: 'move <政策編號> before|after <政策編號>（政策由上往下比對）',
  set: '設定欄位，例如 set srcintf "internal"',
  unset: '把欄位還原成預設值',
  next: '儲存這一筆，回到表格',
  end: '儲存並離開這個區段',
  abort: '不儲存就離開',
};
const isError = (l) => /parse error|Command fail|not found in datasource|operator error|incomplete command|Unknown action|The entry is used/.test(l);

/**
 * 執行一行 FortiOS 指令。CLI 分頁和遠端登入 (SSH / Telnet) 共用。
 * 回傳 { clear：要清空畫面, changed：設定有變動, renamed：設備改名了 }
 */
export function fortiRun(app, devId, sess, line, print) {
  const text = line.trim(), low = text.toLowerCase();
  const booting = (app.state.rt.booting || {})[devId];
  if (booting > 0) { print(`設備還在開機中，還要 ${Math.ceil(booting)} 秒才能下指令`, 'warn'); return {}; }
  // sniffer 執行中：輸入任何東西都等於按了 Ctrl-C
  if (sniffing(app.state, devId)) stopSniff(app.state, devId);
  // execute ssh / telnet 連到別台：之後打的每一行送到對方（ui/ioshop.js）
  if (sess.hop) return hopInput(app, devId, sess, line, print);
  if (!sess.depth && isFortiHop(text)) return hopStart(app, devId, sess, text, print);
  const before = app.state.devices[devId].name;
  if (text.endsWith('?')) {
    const r = sess.complete(text.slice(0, -1));
    if (!r.options.length) print('  （這裡要輸入的是數值、名稱或位址）', 'dim');
    else if (text === '?') r.options.forEach((w) => print(`  ${w.padEnd(10)} ${HELP[w] || ''}`, 'dim'));
    else print('  ' + r.options.join('   '), 'dim');
    return {};
  }
  if (low === 'cls' || low === 'clear') return { clear: true };
  const r = sess.exec(text);
  r.out.forEach((l) => print(l, isError(l) ? 'warn' : /^（.*）$/.test(l) ? 'hint' : 'pre'));
  if (r.ping) {
    const st = app.state, d = st.devices[devId], ip = parseIp(r.ping);
    if (!d.ifaces.some((i) => i.rt && i.rt.ip != null)) print('這台設備沒有任何 IP 位址，無法送出封包', 'warn');
    else {
      const res = transact(st, d.id, { proto: 'icmp', dst: ip });
      app.showTrace(`${d.name} # ${text}`, res.log, res.hops, res);
      print(`PING ${fmtIp(ip)} (${fmtIp(ip)}): 56 data bytes`);
      const t = pingStats(st, res, 5, 98);
      if (res.ok) for (let n = 0; n < 5; n++) print(`64 bytes from ${fmtIp(ip)}: icmp_seq=${n} ttl=${res.rttl ?? 64 - res.l3.length} time=${t.list[n].toFixed(1)} ms`, 'ok');
      print(`--- ${fmtIp(ip)} ping statistics ---`);
      print(`5 packets transmitted, ${res.ok ? 5 : 0} packets received, ${res.ok ? 0 : 100}% packet loss`, res.ok ? 'ok' : 'bad');
      if (res.ok) print(`round-trip min/avg/max = ${[t.min, t.avg, t.max].map((v) => v.toFixed(1)).join('/')} ms`);
      if (!res.ok) print('  ↳ ' + res.reason, 'hint');
    }
  }
  // execute traceroute / tracert6：busybox 那一套 —— UDP 的探測封包（目的埠 33434 起），一站一站送，每一站三個
  if (r.trace || r.trace6) {
    const st = app.state, d = st.devices[devId], v6 = !!r.trace6, dst = v6 ? parseIp6(r.trace6) : parseIp(r.trace);
    const fa = (x) => (v6 ? fmtIp6(x) : fmtIp(x)), a = fa(dst);
    if (v6 && !st.v6) { print('connect: Network is unreachable', 'bad'); print(`  ↳ ${d.name} 沒有任何介面設定 IPv6 位址`, 'hint'); }
    else {
      const max = v6 ? 30 : 32, t = traceroute(st, d.id, { dst, v6, max, bytes: v6 ? 56 : 84 }), res = t.res;
      app.showTrace(`${d.name} # ${text}`, t.log, t.hops, { ...res, ok: t.reached });
      if (v6 && !t.reached && res.failDev === d.id && res.failCode === 'N') { print('connect: Network is unreachable', 'bad'); print('  ↳ ' + res.reason, 'hint'); }
      else {
        print(v6 ? `traceroute to ${a} (${a}) from ${fmtIp6(res.srcIp)}, 30 hops max, 16 byte packets` : `traceroute to ${a} (${a}), 32 hops max, 3 probe packets per hop, 84 byte packets`);
        const MARK = { N: '!N', H: '!H', A: '!X' }, row = (n, s, cls) => print(`${String(n).padStart(2)}  ${s}`, cls);
        let mark = null;
        for (const x of t.rows) {
          // 位址只印一次，後面每個探測封包一格；沒有回答的是 *
          let shown = false, s = '', prevStar = false;
          x.probes.forEach((p, k) => {
            const star = p.from == null;
            if (k) s += star && prevStar ? ' ' : '  ';
            if (star) s += '*';
            else { s += `${shown ? '' : fa(p.from) + '  '}${p.ms.toFixed(3)} ms${p.code ? ' ' + MARK[p.code] : ''}`; shown = true; }
            prevStar = star;
          });
          const m = x.probes.find((p) => p.code), hit = x.probes.some((p) => p.reached);
          if (m) mark = m;
          row(x.ttl, s, hit ? 'ok' : m || (t.stuck && !shown && x === t.rows[t.rows.length - 1]) ? 'bad' : 'pre');
        }
        const last = t.rows.length ? t.rows[t.rows.length - 1] : null, n = last ? last.ttl : 0;
        if (t.reached) {
          if (last.probes.some((p) => p.from == null)) print('  ↳ 最後一站中間的 *：目的地（Cisco IOS）的 ICMP unreachable 有速率限制（預設 500 毫秒一個），緊接著送的那個探測封包沒有得到回答 —— 不是掉封包', 'hint');
        } else if (mark) {
          print(`  ↳ ${MARK[mark.code]}：${mark.code === 'A' ? '被那一站的 ACL 擋掉（administratively prohibited）' : mark.code === 'N' ? '那一站沒有通往目的地的路由' : '那一站找不到目的主機'}`, 'hint');
          print('  ↳ ' + res.reason, 'hint');
        } else if (t.stuck) {
          for (let j = n + 1; j <= Math.min(max, n + 2); j++) row(j, '* * *', 'bad');
          if (n + 2 < max) print(`  ↳ 之後一直到第 ${max} 站都是 * * *：真的設備每一站都要等到逾時才換下一站，這裡省略`, 'hint');
          print('  ↳ ' + res.reason, 'hint');
          const icmp = v6 ? transact6(st, d.id, dst, { quiet: true }) : transact(st, d.id, { proto: 'icmp', dst, quiet: true });
          if (icmp.ok) print(`  ↳ ping 得到 ${a}，traceroute 卻走不完：traceroute 送的是 UDP（目的埠 33434 起），路上的防火牆或 ACL 只放行了 ICMP`, 'hint');
        } else if (n >= max) print(t.looped ? `  ↳ 走了 ${max} 站還沒到：同樣的幾台路由器一再出現，就是路由迴圈 —— 封包在它們之間繞到 TTL 用完` : `  ↳ 走了 ${max} 站還沒到`, 'hint');
      }
    }
  }
  // IPv6：FortiOS 的 ping6 是 Linux 那一套的輸出
  if (r.ping6) {
    const st = app.state, d = st.devices[devId], ip = parseIp6(r.ping6), a = fmtIp6(ip);
    const res = st.v6 ? transact6(st, d.id, ip) : { ok: false, failDev: d.id, failCode: 'N', reason: `${d.name} 沒有任何介面設定 IPv6 位址`, log: [], hops: [], l3: [] };
    app.showTrace(`${d.name} # ${text}`, res.log, res.hops, res);
    const u = res.unr;
    if (!res.ok && res.failDev === d.id && res.failCode === 'N') { print('connect: Network is unreachable', 'bad'); print('  ↳ ' + res.reason, 'hint'); }
    else {
      print(`PING ${a}(${a}) 56 data bytes`);
      const t = pingStats(st, res, 5, 118);
      for (let n = 1; n <= 5; n++) {
        if (res.ok) print(`64 bytes from ${a}: icmp_seq=${n} ttl=${64 - res.l3.length} time=${t.list[n - 1].toFixed(2)} ms`, 'ok');
        else if (u) print(`From ${fmtIp6(u.from)} icmp_seq=${n} ${PING6_ERR[u.code]}`, 'bad');
      }
      print('');
      print(`--- ${a} ping statistics ---`);
      print(`5 packets transmitted, ${res.ok ? 5 : 0} packets received, ${u ? '+5 errors, ' : ''}${res.ok ? 0 : 100}% packet loss, time 4005ms`, res.ok ? 'ok' : 'bad');
      if (res.ok) { const dev = Math.sqrt(t.list.reduce((x, v) => x + (v - t.avg) ** 2, 0) / t.list.length); print(`rtt min/avg/max/mdev = ${[t.min, t.avg, t.max, dev].map((v) => v.toFixed(3)).join('/')} ms`); }
      if (!res.ok) print('  ↳ ' + res.reason, 'hint');
    }
  }
  const d = app.state.devices[devId];
  return { changed: !!r.changed, reloaded: !!r.reloaded, renamed: !!r.changed && (!!r.reloaded || !d || d.name !== before), wait: r.wait || 0, xfer: r.xfer || null };
}

export function buildFortiCli(ctx, body) {
  const { app, dev } = ctx;
  const sess = ((app.cliSess ||= {})['fg:' + dev.id] ||= fortiSession(() => app.state.devices[dev.id] || dev, () => app.state));
  const logs = (app.termLog['fg:' + dev.id] ||= [{
    t: 'FortiOS 風格的 CLI。設定是階層式的：config 進入區段 → edit 選一筆 → set 改欄位 → next 存檔 → end 離開。改的和其他分頁是同一份設定。輸入 ? 查看可用的指令，按 Tab 可以補齊。', c: 'dim',
  }]);
  const hist = (app.termHist['fg:' + dev.id] ||= []);
  let hi = hist.length;
  const out = h('div', { class: 'term-out' });
  const input = h('input', { class: 'term-input', spellcheck: 'false', autocomplete: 'off', placeholder: 'config firewall policy' });
  const promptEl = h('span', { class: 'prompt', text: sess.prompt() });
  const draw = () => {
    out.replaceChildren(...logs.map((l) => h('div', { class: 'tl ' + (l.c || ''), text: l.t || ' ' })));
    out.scrollTop = out.scrollHeight;
    promptEl.textContent = sess.prompt();
    const pd = sess.pending;
    input.type = pd && pd.secret ? 'password' : 'text';
    input.placeholder = pd ? '' : 'config firewall policy';
  };
  const print = (t, c) => logs.push({ t, c });

  const follow = () => consoleFollow(app, dev.id, 'cli:' + dev.id, print);
  follow();
  let asked = '';
  const run = (line) => {
    // 在回答問題（execute ssh 的密碼…）：密碼不顯示，封包追蹤的標題用問問題的那一個指令
    const pd = sess.pending, pr = sess.prompt();
    if (!(pd && pd.secret)) print(pr + (pr && !/\s$/.test(pr) ? ' ' : '') + line, 'cmd');
    if (!pd) asked = line;
    const r = fortiRun(app, dev.id, sess, line, print);
    if (r.clear) logs.length = 0;
    if (r.changed) ctx.commit(false);
    if (r.xfer) app.showTrace(`${dev.name} # ${asked}`, r.xfer.log, r.xfer.hops, r.xfer);
    if (r.wait > 0) app.tick(Math.ceil(r.wait));
    follow();
    if (r.renamed) app.renderPanel();
    else draw();
  };
  // sniffer 與 debug flow 的輸出：在別的地方產生流量時，也會即時出現在這裡
  app.refreshers.push(() => { if (follow()) draw(); });
  input.addEventListener('keydown', (e) => {
    if (escLine(e, input)) return;
    if (e.key === 'Enter') {
      const line = input.value.trim();
      input.value = '';
      if (!line && !sess.pending) return;
      if (line && !(sess.pending && sess.pending.secret)) { hist.push(line); hi = hist.length; }
      run(line);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const r = sess.complete(input.value);
      if (r.line) input.value = r.line;
      if (r.options.length > 1) { print(sess.prompt() + input.value, 'cmd'); print('  ' + r.options.join('   '), 'dim'); draw(); }
    } else if (e.key === 'ArrowUp') { if (hi > 0) { hi--; input.value = hist[hi]; } e.preventDefault(); }
    else if (e.key === 'ArrowDown') { hi = Math.min(hist.length, hi + 1); input.value = hist[hi] || ''; e.preventDefault(); }
    ownKeys(e);
  });
  const quick = ['show firewall policy', 'get system interface', 'get router info routing-table all', 'diagnose vpn tunnel list', 'config firewall policy', 'end'];
  body.append(h('div', { class: 'term', onclick: () => input.focus() }, out, h('div', { class: 'term-line' }, promptEl, input)),
    h('div', { class: 'chips' }, quick.map((x) => h('button', { class: 'chip btnchip', type: 'button', text: x, onclick: () => { hist.push(x); hi = hist.length; run(x); input.focus(); } }))));
  draw();
  setTimeout(() => input.focus(), 30);
}
