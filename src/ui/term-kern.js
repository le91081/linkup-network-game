// Linux 主機上和 TCP 連線佇列有關的指令：sysctl（net.ipv4.tcp_syncookies…）、dmesg、nstat、ss -ltn
// 設定存在 dev.sysctl（見 engine/dos.js 的 sysctlOf）；被 SYN flood 打的狀況從 state.rt.dos 讀。
import { SYSCTL_KEYS, sysctlOf, synFloodOn } from '../engine/dos.js';
import { synSchedule } from '../engine/connjob.js';
import { ip6Mtu } from '../engine/mtu.js';

export const KERN_CMDS = new Set(['sysctl', 'dmesg', 'nstat', 'ss']);
export const isKernLine = (c, args) => KERN_CMDS.has(c) || (c === 'cat' && /^\/proc\/sys\/net\/ipv4\/tcp_/.test(args[0] || ''));
export const KERN_HELP = [
  '  sysctl net.ipv4.tcp_syncookies            SYN cookie 有沒有開（1 = 佇列滿了才用）；sudo sysctl -w net.ipv4.tcp_syncookies=1 打開',
  '  ss -ltn、nstat、dmesg                     在聽的埠、SYN 被丟掉或改發 cookie 的計數、核心的警告（Possible SYN flooding）',
];
const fmt = (n) => String(Math.round(n));

export function kernCmd(app, dev, c, args, sudo, line, print, commit) {
  const st = app.state, hint = (t) => print('  ↳ ' + t, 'hint');
  const floods = synFloodOn(st, dev); // 正在打這台的 SYN flood：[{ port, pps }]
  const cookies = +sysctlOf(dev, 'net.ipv4.tcp_syncookies') > 0;
  if (c === 'cat') {
    const k = 'net.ipv4.' + args[0].split('/').pop();
    if (!SYSCTL_KEYS[k]) { print(`cat: ${args[0]}: No such file or directory`, 'bad'); return true; }
    print(String(sysctlOf(dev, k)), 'pre');
    return true;
  }
  if (c === 'sysctl') {
    const flags = args.filter((a) => a.startsWith('-')), rest = args.filter((a) => !a.startsWith('-'));
    if (flags.includes('-a') || flags.includes('--all')) {
      for (const k of Object.keys(SYSCTL_KEYS)) print(`${k} = ${sysctlOf(dev, k)}`, 'pre');
      hint('只列出和 TCP 連線有關的幾個。tcp_syncookies：0 關、1 佇列滿了才用、2 一律使用；tcp_syn_retries：connect() 的 SYN 重送幾次才放棄');
      return true;
    }
    if (!rest.length) { print('usage:  sysctl [options] [variable[=value] ...]', 'warn'); return true; }
    for (const a of rest) {
      const [k, v] = a.split('=');
      // 這張網卡的 IPv6 MTU：路由器的 RA 公告了比較小的 MTU（MTU 選項）的話，核心會照它的
      const m6 = st.v6 && k.match(/^net\.ipv6\.conf\.([\w.-]+)\.mtu$/), i6 = m6 && dev.ifaces.find((x) => x.id === m6[1]);
      if (i6) {
        if (v != null) { print(`sysctl: setting key "${k}": 這個模擬只能看，不能改（它跟著網卡的 MTU 與路由器的 RA）`, 'warn'); continue; }
        const mine = +i6.mtu || 1500, now = ip6Mtu(st, dev, i6);
        print(`${k} = ${now}`, 'pre');
        if (now < mine) hint(`網卡的 MTU 是 ${mine}，但路由器的 RA 公告這個網段的 MTU 是 ${now}：這台送 IPv6 封包時不會超過它（IPv4 不受影響）`);
        continue;
      }
      if (!SYSCTL_KEYS[k]) { print(`sysctl: cannot stat /proc/sys/${k.replace(/\./g, '/')}: No such file or directory`, 'bad'); continue; }
      if (v == null) { print(`${k} = ${sysctlOf(dev, k)}`, 'pre'); continue; }
      if (!flags.includes('-w') && !a.includes('=')) continue;
      if (!sudo) { print(`sysctl: permission denied on key "${k}", ignoring`, 'bad'); hint('改核心參數要 root：前面加 sudo'); continue; }
      const [lo, hi] = SYSCTL_KEYS[k].range;
      if (!/^\d+$/.test(v) || +v < lo || +v > hi) { print(`sysctl: setting key "${k}": Invalid argument`, 'bad'); continue; }
      (dev.sysctl ||= {})[k] = +v;
      print(`${k} = ${+v}`, 'pre');
      if (k === 'net.ipv4.tcp_syn_retries') { const sc = synSchedule(+v); hint(`之後這台用 connect() 連不上（SYN 沒有回答）的時候：第 ${sc.at.length > 8 ? sc.at.slice(0, 8).join('、') + '…' : sc.at.join('、')} 秒重送，第 ${sc.giveUp} 秒放棄（Connection timed out）。nc -w、curl --connect-timeout、ssh -o ConnectTimeout 這些程式自己的期限比較短的話照它們的`); }
      if (k === 'net.ipv4.tcp_syncookies') hint(+v > 0 ? 'SYN cookie 開了：半開連線的佇列滿了之後，伺服器不再替每個 SYN 留位置，而是把狀態編進回覆的序號裡，對方真的回 ACK 才建立連線。sysctl -w 只到下次重新開機，要留著得寫進 /etc/sysctl.d/' : 'SYN cookie 關掉了：佇列一滿，新的 SYN 直接被丟掉');
      commit();
    }
    return true;
  }
  if (c === 'dmesg') {
    if (!floods.length) { print('[    0.000000] Linux version 6.8.0-45-generic (buildd@lcy02-amd64-075) #45-Ubuntu SMP PREEMPT_DYNAMIC', 'dim'); hint('沒有和網路有關的核心警告'); return true; }
    for (const f of floods) print(`[${(st.clock + 1000).toFixed(6).padStart(12)}] TCP: request_sock_TCP: Possible SYN flooding on port ${f.port}. ${cookies ? 'Sending cookies.' : 'Dropping request.'}  Check SNMP counters.`, cookies ? 'warn' : 'bad');
    hint(cookies ? '核心發現這個埠的半開連線佇列滿了，改用 SYN cookie 回應：正常的客人照樣連得上' : '核心發現這個埠的半開連線佇列滿了，而且 SYN cookie 是關的：新進來的 SYN 直接被丟掉，客人連不上（sysctl net.ipv4.tcp_syncookies）');
    return true;
  }
  if (c === 'nstat') {
    const secs = 30, n = floods.reduce((a, f) => a + f.pps, 0) * secs;
    print('#kernel', 'dim');
    const row = (k, v) => print(k.padEnd(32) + fmt(v).padEnd(19) + '0.0', 'pre');
    row('TcpExtSyncookiesSent', cookies ? n : 0);
    row('TcpExtSyncookiesRecv', cookies && n ? secs * 40 : 0);
    row('TcpExtSyncookiesFailed', 0);
    row('TcpExtListenOverflows', 0);
    row('TcpExtListenDrops', cookies ? 0 : n);
    row('TcpExtTCPReqQFullDrop', cookies ? 0 : n);
    row('TcpExtTCPReqQFullDoCookies', cookies ? n : 0);
    if (n) hint(cookies ? 'SyncookiesSent 一直增加：佇列滿了，核心用 cookie 回 SYN。SyncookiesRecv 是真的回了 ACK、建立起來的連線（正常的客人）' : 'ListenDrops / TCPReqQFullDrop 一直增加：SYN 因為佇列滿了被丟掉');
    return true;
  }
  if (c === 'ss') {
    if (!args.some((a) => /^-\w*l/.test(a))) { print('Netid State  Recv-Q Send-Q Local Address:Port  Peer Address:Port', 'dim'); hint('這個模擬的 ss 只看在聽的埠：ss -ltn'); return true; }
    print('State    Recv-Q   Send-Q     Local Address:Port      Peer Address:Port', 'dim');
    const backlog = sysctlOf(dev, 'net.core.somaxconn');
    for (const s of (dev.services || []).filter((x) => x.proto === 'tcp')) print(`LISTEN   0        ${String(backlog).padEnd(10)} 0.0.0.0:${String(s.port).padEnd(15)} 0.0.0.0:*`, 'pre');
    if (floods.length) hint(`Recv-Q 是「已經完成交握、等程式接走」的連線；SYN flood 塞的是另一個佇列（半開連線，上限 tcp_max_syn_backlog = ${sysctlOf(dev, 'net.ipv4.tcp_max_syn_backlog')}），這裡看不到，要看 nstat 或 dmesg`);
    return true;
  }
  return false;
}
