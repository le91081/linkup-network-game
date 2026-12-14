// 主機上的 uptime、free、w（procps-ng 4.0.4）與 who、users（coreutils 9.4）—— Ubuntu 24.04 的版本，照原始碼的格式。
// 資料都從 engine/proctab.js 來：開機多久、負載平均、/proc/meminfo、程式表、systemd-logind 的 session。
// uptime 與 w 的「幾個 user」數的是 logind 的 session（sd_get_sessions：scp / sftp 也算）；who 與 users 讀的是 utmp（只有 tty 上的登入）。
import { strftime } from './term-date.js';
import { getopt } from './term-id.js';
import { HZ, loadText, sessionsOf } from '../engine/proctab.js';

export const PROCPS_PROGS = new Set(['uptime', 'free', 'w', 'who', 'users']);

// procps 的 local/c.h
const U_HEAD = ['', 'Usage:'], U_OPTS = ['', 'Options:'], U_HELP = ' -h, --help     display this help and exit', U_VER = ' -V, --version  output version information and exit';
const TAIL = (m) => ['', `For more details see ${m}.`];
const VER = (p) => `${p} from procps-ng 4.0.4`;
const USAGE = {
  uptime: [...U_HEAD, ' uptime [options]', ...U_OPTS, ' -p, --pretty   show uptime in pretty format', U_HELP, ' -s, --since    system up since', U_VER, ...TAIL('uptime(1)')],
  free: [...U_HEAD, ' free [options]', ...U_OPTS,
    ' -b, --bytes         show output in bytes', '     --kilo          show output in kilobytes', '     --mega          show output in megabytes', '     --giga          show output in gigabytes',
    '     --tera          show output in terabytes', '     --peta          show output in petabytes', ' -k, --kibi          show output in kibibytes', ' -m, --mebi          show output in mebibytes',
    ' -g, --gibi          show output in gibibytes', '     --tebi          show output in tebibytes', '     --pebi          show output in pebibytes', ' -h, --human         show human-readable output',
    '     --si            use powers of 1000 not 1024', ' -l, --lohi          show detailed low and high memory statistics', ' -L, --line          show output on a single line',
    ' -t, --total         show total for RAM + swap', ' -v, --committed     show committed memory and commit limit', ' -s N, --seconds N   repeat printing every N seconds',
    ' -c N, --count N     repeat printing N times, then exit', ' -w, --wide          wide output', '', '     --help     display this help and exit', U_VER, ...TAIL('free(1)')],
  w: [...U_HEAD, ' w [options] [user]', ...U_OPTS, ' -h, --no-header     do not print header', ' -u, --no-current    ignore current process username', ' -s, --short         short format',
    ' -f, --from          show remote hostname field', ' -o, --old-style     old style output', ' -i, --ip-addr       display IP address instead of hostname (if possible)',
    ' -p, --pids          show the PID(s) of processes in WHAT', '', '     --help     display this help and exit', U_VER, ...TAIL('w(1)')],
};
const res = (out, err = [], code = 0) => ({ out, err, code });
const usageErr = (p, e) => res([], [...(e ? [e] : []), ...USAGE[p]], 1);
const pad2 = (n) => String(n).padStart(2, '0');

/** 現在的時間與開機的時間（毫秒）：c.now 是這台的時鐘（engine/ops.js 的 deviceTime） */
const bootMs = (c) => c.now - c.tab.up * 1000;
const local = (c, ms, f) => strftime(f, ms, c.zone);

// ───────────── uptime ─────────────
/** procps_uptime_sprint：「 09:12:01 up 3 days,  4:12,  1 user,  load average: 0.00, 0.00, 0.00」 */
export function uptimeLine(c) {
  const up = Math.floor(c.tab.up), d = Math.floor(up / 86400), h = Math.floor(up / 3600) % 24, m = Math.floor(up / 60) % 60;
  const users = c.sessions.length, la = c.load.avg.map(loadText);
  return ` ${local(c, c.now, '%H:%M:%S')} up ${d ? `${d} ${d > 1 ? 'days' : 'day'}, ` : ''}${h ? `${String(h).padStart(2)}:${pad2(m)}, ` : `${m} min, `}${String(users).padStart(2)} ${users > 1 ? 'users' : 'user'},  load average: ${la.join(', ')}`;
}
/** uptime -p：「up 3 days, 4 hours, 12 minutes」（十年、年、週、日、時、分） */
function pretty(secs) {
  let s = secs;
  const parts = [];
  for (const [n, one, many] of [[315360000, 'decade', 'decades'], [31536000, 'year', 'years'], [604800, 'week', 'weeks'], [86400, 'day', 'days'], [3600, 'hour', 'hours']]) {
    if (s > n) { const k = Math.floor(s / n); s -= k * n; parts.push(`${k} ${k > 1 ? many : one}`); }
  }
  let mins = 0;
  if (s > 60) { mins = Math.floor(s / 60); s -= mins * 60; }
  if (mins || s < 60) parts.push(`${mins} ${mins !== 1 ? 'minutes' : 'minute'}`);
  return 'up ' + parts.join(', ');
}
export function uptimeCmd(argv, c) {
  const g = getopt('uptime', argv, 'phsV', [['pretty', 'p'], ['help', 'h'], ['since', 's'], ['version', 'V']]);
  let p = false;
  for (const o of g.opts) {
    if (o.err) return usageErr('uptime', o.err);
    if (o.id === 'p') p = true;
    else if (o.id === 'h') return res(USAGE.uptime);
    else if (o.id === 's') return res([local(c, Math.floor(bootMs(c) / 1000) * 1000, '%Y-%m-%d %H:%M:%S')]);
    else if (o.id === 'V') return res([VER('uptime')]);
  }
  if (g.ops.length) return usageErr('uptime');
  return res([p ? pretty(c.tab.up) : uptimeLine(c)]);
}

// ───────────── free ─────────────
const fround = Math.fround;
/** scale_size：預設 KiB；-h 用 B、Ki、Mi、Gi…（四個字放得下就有一位小數），--si 用 1000 */
function scale(kb, f) {
  const base = f.si ? 1000 : 1024, bytes = kb * 1024;
  if (!f.human) {
    if (f.exp === 0) return String(Math.floor(bytes / base));
    if (f.exp === 1) return String(bytes);
    return String(Math.floor(bytes / base ** (f.exp - 1)));
  }
  if (String(bytes).length + 1 <= 4) return bytes + 'B';
  const up = 'BKMGTP';
  let buf = '';
  for (let i = 1; i < up.length; i++) {
    const v = bytes / base ** i, suf = up[i] + (f.si ? '' : 'i'), lim = f.si ? 4 : 5;
    buf = fround(v).toFixed(1) + suf;
    if (buf.length <= lim) return buf;
    buf = Math.floor(v) + suf;
    if (buf.length <= lim) return buf;
  }
  return buf;
}
const col = (s) => s.padStart(11);
const head = (s) => s.padEnd(9);
export function freeCmd(argv, c) {
  const longs = [['bytes', 'b'], ['kilo', 'K'], ['mega', 'M'], ['giga', 'G'], ['tera', 'T'], ['peta', 'P'], ['kibi', 'k'], ['mebi', 'm'], ['gibi', 'g'], ['tebi', 'E'], ['pebi', 'F'],
    ['human', 'h'], ['si', 'S'], ['lohi', 'l'], ['line', 'L'], ['total', 't'], ['committed', 'v'], ['seconds', 's', true], ['count', 'c', true], ['wide', 'w'], ['help', 'H'], ['version', 'V']];
  const g = getopt('free', argv, 'bkmghlLtvc:ws:V', longs);
  const f = { exp: 0, si: false, human: false }, set = {};
  let unit = false, count = 0, repeat = false, every = 1;
  const units = { b: [1, 0], k: [2, 0], m: [3, 0], g: [4, 0], E: [5, 0], F: [6, 0], K: [2, 1], M: [3, 1], G: [4, 1], T: [5, 1], P: [6, 1] };
  for (const o of g.opts) {
    if (o.err) return usageErr('free', o.err);
    if (units[o.id]) {
      if (unit) return res([], ["free: Multiple unit options don't make sense."], 1);
      unit = true; f.exp = units[o.id][0]; if (units[o.id][1]) f.si = true;
    } else if (o.id === 'h') f.human = true;
    else if (o.id === 'S') f.si = true;
    else if (o.id === 's') {
      repeat = true;
      const v = /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(o.arg) ? parseFloat(o.arg) : NaN;
      if (Number.isNaN(v)) return res([], [`free: seconds argument failed: '${o.arg}'`], 1);
      if (v * 1e6 < 1) return res([], [`free: seconds argument \`${o.arg}' is not positive number`], 1);
      every = v;
    } else if (o.id === 'c') {
      repeat = true;
      if (!/^\s*[+-]?\d+\s*$/.test(o.arg)) return res([], [`free: failed to parse count argument: '${o.arg}'`], 1);
      count = parseInt(o.arg, 10);
      if (count < 1) return res([], [`free: failed to parse count argument: '${o.arg}': Numerical result out of range`], 1);
    } else if (o.id === 'H') return res(USAGE.free);
    else if (o.id === 'V') return res([VER('free')]);
    else set[o.id] = true;
  }
  if (g.ops.length) return usageErr('free');
  const m = c.mem, S = (kb) => scale(kb, f);
  const used = Math.max(0, m.MemTotal - m.MemAvailable), cache = m.Cached + m.SReclaimable, swapUsed = m.SwapTotal - m.SwapFree;
  const once = () => {
    if (set.L) return [`SwapUse ${col(S(swapUsed))} CachUse ${col(S(m.Buffers + cache))}  MemUse ${col(S(used))} MemFree ${col(S(m.MemFree))} `];
    const o = [set.w ? '               total        used        free      shared     buffers       cache   available' : '               total        used        free      shared  buff/cache   available'];
    o.push(head('Mem:') + col(S(m.MemTotal)) + ' ' + col(S(used)) + ' ' + col(S(m.MemFree)) + ' ' + col(S(m.Shmem))
      + (set.w ? ' ' + col(S(m.Buffers)) + ' ' + col(S(cache)) : ' ' + col(S(m.Buffers + cache))) + ' ' + col(S(m.MemAvailable)));
    if (set.l) {
      // 64 位元的核心沒有 HighMem：Low 就是全部
      o.push(head('Low:') + col(S(m.MemTotal)) + ' ' + col(S(m.MemTotal - m.MemFree)) + ' ' + col(S(m.MemFree)));
      o.push(head('High:') + col(S(0)) + ' ' + col(S(0)) + ' ' + col(S(0)));
    }
    o.push(head('Swap:') + col(S(m.SwapTotal)) + ' ' + col(S(swapUsed)) + ' ' + col(S(m.SwapFree)));
    if (set.t) o.push(head('Total:') + col(S(m.MemTotal + m.SwapTotal)) + ' ' + col(S(used + swapUsed)) + ' ' + col(S(m.MemFree + m.SwapFree)));
    if (set.v) o.push(head('Comm:') + col(S(m.CommitLimit)) + ' ' + col(S(m.Committed_AS)) + ' ' + col(S(m.CommitLimit - m.Committed_AS)));
    return o;
  };
  if (!repeat) return res(once());
  // -c N：印 N 次，每次之間空一行（-L 的一行一次，不空行）；-s 是間隔。沒有 -c 就一直印到按 Ctrl+C：先印第一次，之後交給呼叫的那一層
  if (!count) return { ...res(once()), every, frame: once, line: !!set.L };
  const out = [];
  for (let i = 0; i < count; i++) { out.push(...once()); if (i < count - 1 && !set.L) out.push(''); }
  return { ...res(out), every, count, frame: once, line: !!set.L };
}

// ───────────── w ─────────────
/** print_time_ival7：7 個字寬的時間長度 */
function ival7(t, centi, old) {
  if (t < 0) return '   ?   ';
  const sp2 = (n) => String(n).padStart(2);
  if (old) {
    if (t >= 172800) return ` ${sp2(Math.floor(t / 86400))}days`;
    if (t >= 3600) return ` ${sp2(Math.floor(t / 3600))}:${pad2(Math.floor(t / 60) % 60)} `;
    if (t > 60) return ` ${sp2(Math.floor(t / 60))}:${pad2(t % 60)}m`;
    return '       ';
  }
  if (t >= 172800) return ` ${sp2(Math.floor(t / 86400))}days`;
  if (t >= 3600) return ` ${sp2(Math.floor(t / 3600))}:${pad2(Math.floor(t / 60) % 60)}m`;
  if (t > 60) return ` ${sp2(Math.floor(t / 60))}:${pad2(t % 60)} `;
  return ` ${sp2(t)}.${pad2(centi)}s`;
}
/** print_logintime：今天（或 12 小時內）印時:分，一週內印星期幾與小時，再早印日月年 */
function loginTime(c, ms) {
  const today = local(c, c.now, '%j') === local(c, ms, '%j') && local(c, c.now, '%Y') === local(c, ms, '%Y'), dt = (c.now - ms) / 1000;
  if (dt > 43200 && !today) {
    if (dt > 6 * 86400) return ` ${local(c, ms, '%d')}${local(c, ms, '%b').padStart(3)}${local(c, ms, '%y')}`;
    return ` ${local(c, ms, '%a').padStart(3)}${local(c, ms, '%H')}  `;
  }
  return ` ${local(c, ms, '%H:%M')}  `;
}
const ticks = (p) => Math.floor((p.cpu || 0) * HZ + 1e-9);
/** print_host：沒有就印 -，不可列印的字元換成 - 就停，補到 fromlen */
const hostCol = (h, len) => { let s = ''; for (const ch of String(h || '').slice(0, len)) { if (ch > ' ' && ch <= '~') s += ch; else { s += '-'; break; } } return (s || '-').padEnd(len); };

export function wCmd(argv, c) {
  const longs = [['no-header', 'h'], ['no-current', 'u'], ['short', 's'], ['from', 'f'], ['old-style', 'o'], ['ip-addr', 'i'], ['pids', 'p'], ['help', 'H'], ['version', 'V']];
  const g = getopt('w', argv, 'husfoVip', longs);
  let header = true, long = true, from = true, old = false, pids = false, ignoreUser = false;
  for (const o of g.opts) {
    if (o.err) return usageErr('w', o.err);
    if (o.id === 'h') header = false;
    else if (o.id === 's') long = false;
    else if (o.id === 'f') from = !from;
    else if (o.id === 'V') return res([VER('w')]);
    else if (o.id === 'u') ignoreUser = true;
    else if (o.id === 'o') old = true;
    else if (o.id === 'i') from = true;
    else if (o.id === 'p') pids = true;
    else if (o.id === 'H') return res(USAGE.w);
  }
  const only = g.ops[0] || null, env = c.env || {}, out = [], err = [];
  let userlen = 8, fromlen = 16;
  if (env.PROCPS_USERLEN != null) { userlen = parseInt(env.PROCPS_USERLEN, 10) || 0; if (userlen < 8 || userlen > 32) { err.push('w: User length environment PROCPS_USERLEN must be between 8 and 32, ignoring.', ''); userlen = 8; } }
  if (env.PROCPS_FROMLEN != null) { fromlen = parseInt(env.PROCPS_FROMLEN, 10) || 0; if (fromlen < 8 || fromlen > 256) { err.push('w: from length environment PROCPS_FROMLEN must be between 8 and 256, ignoring', ''); fromlen = 16; } }
  const clamp = (x) => Math.min(512, Math.max(7, x));
  let maxcmd = clamp(c.cols || (env.COLUMNS ? parseInt(env.COLUMNS, 10) || 0 : 512));
  maxcmd = clamp(maxcmd - (21 + userlen + (from ? fromlen : 0) + (long ? 20 : 0)));
  if (header) {
    out.push(uptimeLine(c));
    out.push(`${'USER'.padEnd(userlen)} TTY      ${from ? 'FROM'.padEnd(fromlen - 1) : ''}${long ? '  LOGIN@   IDLE   JCPU   PCPU WHAT' : '   IDLE WHAT'}`);
  }
  const list = c.tab.list.filter((p) => !p.kthread);
  for (const s of c.sessions) {
    if (only && s.user !== only) continue;
    // find_best_proc：那個 tty 上的程式加總 JCPU；前景、屬於這個帳號、最晚啟動的那個是 WHAT（沒有 tty 的 session：/dev/ 找不到裝置，只剩 leader）
    const leader = list.find((p) => p.pid === s.leader);
    if (!leader) continue;
    let best = leader, bestT = leader.t, jcpu = 0;
    for (const p of list) {
      if (!s.tty || p.tty !== s.tty) continue;
      jcpu += ticks(p);
      if ((!ignoreUser && s.uid !== p.uid && s.uid !== p.ruid) || p.pgid !== p.tpgid || p.t <= bestT) continue;
      best = p; bestT = p.t;
    }
    const pcpu = ticks(best);
    // IDLE：tty 最後一次被讀的時間（剛按下 Enter）；沒有 tty 的看的是 /dev 這個目錄（開機時 udev 建好裝置之後就沒變過）
    const idle = s.tty ? 0 : Math.max(0, Math.floor(c.tab.up - 9));
    let row = String(s.user).slice(0, userlen).padEnd(userlen + 1) + String(s.tty || '').slice(0, 8).padEnd(9);
    if (from) row += hostCol(s.remote, fromlen);
    if (long) row += loginTime(c, bootMs(c) + s.t * 1000) + ival7(idle, 0, old) + ival7(Math.floor(jcpu / HZ), jcpu % HZ, old) + (pcpu > 0 ? ival7(Math.floor(pcpu / HZ), pcpu % HZ, old) : '   ?   ');
    else row += ival7(idle, 0, old);
    let mc = maxcmd;
    if (pids) { const t = ` ${s.leader}/${best.pid}`; row += t; mc = t.length > mc ? 0 : mc - t.length; }
    out.push(row + ' ' + (best.cmd || `[${best.comm}]`).slice(0, mc));
  }
  return res(out, err);
}

// ───────────── who、users（utmp） ─────────────
/**
 * utmp 的紀錄：systemd-update-utmp 寫的開機（BOOT_TIME）與 run level（graphical.target：5，之前的不知道），tty1 上 login 寫的登入（USER_PROCESS）。
 * scp / sftp 沒有 pty，sshd 不寫 utmp。回傳 [{ type, user, line, ms, pid, host }]
 */
function utmpOf(c) {
  const b = bootMs(c), out = [{ type: 'boot', user: 'reboot', line: '~', ms: b + 1300, pid: 0 }, { type: 'runlvl', user: 'runlevel', line: '~', ms: b + 9100, pid: 0x35 }];
  const tty = c.sessions.find((s) => s.tty);
  if (tty) out.push({ type: 'user', user: tty.user, line: tty.tty, ms: b + tty.t * 1000, pid: tty.leader, host: '' });
  return out;
}
const WHO_VERSION = ['who (GNU coreutils) 9.4', 'Copyright (C) 2023 Free Software Foundation, Inc.', 'License GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.',
  'This is free software: you are free to change and redistribute it.', 'There is NO WARRANTY, to the extent permitted by law.', '', 'Written by Joseph Arceneaux, David MacKenzie, and Michael Stone.'];
const USERS_VERSION = ['users (GNU coreutils) 9.4', ...WHO_VERSION.slice(1, 6), 'Written by Joseph Arceneaux and David MacKenzie.'];
const WHO_HELP = ['Usage: who [OPTION]... [ FILE | ARG1 ARG2 ]', 'Print information about users who are currently logged in.', '',
  '  -a, --all         same as -b -d --login -p -r -t -T -u', '  -b, --boot        time of last system boot', '  -d, --dead        print dead processes', '  -H, --heading     print line of column headings',
  '  -l, --login       print system login processes', '      --lookup      attempt to canonicalize hostnames via DNS', '  -m                only hostname and user associated with stdin',
  '  -p, --process     print active processes spawned by init', '  -q, --count       all login names and number of users logged on', '  -r, --runlevel    print current runlevel',
  '  -s, --short       print only name, line, and time (default)', '  -t, --time        print last system clock change', '  -T, -w, --mesg    add user\'s message status as +, - or ?',
  '  -u, --users       list users logged in', '      --message     same as -T', '      --writable    same as -T', '      --help        display this help and exit', '      --version     output version information and exit', '',
  'If FILE is not specified, use /var/run/utmp.  /var/log/wtmp as FILE is common.', 'If ARG1 ARG2 given, -m presumed: \'am i\' or \'mom likes\' are usual.', '',
  'GNU coreutils online help: <https://www.gnu.org/software/coreutils/>', 'Report any translation bugs to <https://translationproject.org/team/>',
  'Full documentation <https://www.gnu.org/software/coreutils/who>', "or available locally via: info '(coreutils) who invocation'"];
const USERS_HELP = ['Usage: users [OPTION]... [FILE]', 'Output who is currently logged in according to FILE.', 'If FILE is not specified, use /var/run/utmp.  /var/log/wtmp as FILE is common.', '',
  '      --help        display this help and exit', '      --version     output version information and exit', '',
  'GNU coreutils online help: <https://www.gnu.org/software/coreutils/>', 'Report any translation bugs to <https://translationproject.org/team/>',
  'Full documentation <https://www.gnu.org/software/coreutils/users>', "or available locally via: info '(coreutils) users invocation'"];
const UTMP_FILES = new Set(['/var/run/utmp', '/run/utmp', '/var/log/wtmp']);

export function whoCmd(argv, c) {
  const longs = [['all', 'a'], ['boot', 'b'], ['count', 'q'], ['dead', 'd'], ['heading', 'H'], ['login', 'l'], ['lookup', 'L'], ['message', 'T'], ['mesg', 'T'], ['process', 'p'],
    ['runlevel', 'r'], ['short', 's'], ['time', 't'], ['users', 'u'], ['writable', 'T'], ['help', 'h'], ['version', 'v']];
  const g = getopt('who', argv, 'abdlmpqrstuwHT', longs);
  const n = { users: false, run: false, boot: false, login: false, dead: false, init: false, clock: false };
  let heading = false, mine = false, shortList = false, shortOut = false, mesg = false, idle = false, exit = false, assume = true;
  for (const o of g.opts) {
    if (o.err) return res([], [o.err, "Try 'who --help' for more information."], 1);
    switch (o.id) {
      case 'a': Object.assign(n, { boot: true, dead: true, login: true, init: true, run: true, clock: true, users: true }); mesg = idle = exit = true; assume = false; break;
      case 'b': n.boot = true; assume = false; break;
      case 'd': n.dead = true; idle = exit = true; assume = false; break;
      case 'H': heading = true; break;
      case 'l': n.login = true; idle = true; assume = false; break;
      case 'm': mine = true; break;
      case 'p': n.init = true; assume = false; break;
      case 'q': shortList = true; break;
      case 'r': n.run = true; idle = true; assume = false; break;
      case 's': shortOut = true; break;
      case 't': n.clock = true; assume = false; break;
      case 'T': case 'w': mesg = true; break;
      case 'u': n.users = true; idle = true; assume = false; break;
      case 'h': return res(WHO_HELP);
      case 'v': return res(WHO_VERSION);
      default: break;
    }
  }
  if (assume) { n.users = true; shortOut = true; }
  if (exit) shortOut = false;
  if (g.ops.length > 2) return res([], [`who: extra operand '${g.ops[2]}'`, "Try 'who --help' for more information."], 1);
  if (g.ops.length === 2) mine = true;
  if (g.ops.length === 1 && !UTMP_FILES.has(g.ops[0])) return res([], [`who: ${g.ops[0]}: No such file or directory`], 1);
  const recs = utmpOf(c);
  if (shortList) {
    const names = recs.filter((r) => r.type === 'user').map((r) => r.user);
    return res([names.join(' '), `# users=${names.length}`]);
  }
  // C.UTF-8 / en_US.UTF-8 不是 C locale（hard_locale）：時間印成 ISO 的樣子
  const tfmt = '%Y-%m-%d %H:%M';
  const line = (user, state, ln, time, idl, pid, comment, ex) => {
    const xi = idle && !shortOut ? ` ${String(idl).padEnd(6)}` : '', xp = !shortOut ? ` ${String(pid).padStart(10)}` : '', xe = exit ? ` ${String(ex).padEnd(12)}` : '';
    return `${String(user ?? '   .').padEnd(8)}${mesg ? ' ' + state : ''} ${String(ln).padEnd(12)} ${String(time).padEnd(16)}${xi}${xp} ${String(comment).padEnd(8)}${xe}`.replace(/ +$/, '');
  };
  const out = [];
  if (heading) out.push(line('NAME', ' ', 'LINE', 'TIME', 'IDLE', 'PID', 'COMMENT', 'EXIT'));
  if (mine && !c.stdinTty) return res(out);
  for (const r of recs) {
    if (mine && r.line !== c.stdinTty) continue;
    const t = local(c, r.ms, tfmt);
    // tty1：login 照 login.defs 的 TTYPERM 0600 設好權限（群組不能寫：mesg 是 -）；IDLE 看 tty 最後被讀的時間（剛打完這一行）
    if (n.users && r.type === 'user') out.push(line(r.user, '-', r.line, t, '  .  ', r.pid, r.host ? `(${r.host})` : '', ''));
    else if (n.run && r.type === 'runlvl') out.push(line('', ' ', `run-level ${String.fromCharCode(r.pid % 256)}`, t, '', '', '', ''));
    else if (n.boot && r.type === 'boot') out.push(line('', ' ', 'system boot', t, '', '', '', ''));
  }
  return res(out);
}
export function usersCmd(argv, c) {
  const g = getopt('users', argv, '', [['help', 'h'], ['version', 'v']]);
  for (const o of g.opts) {
    if (o.err) return res([], [o.err, "Try 'users --help' for more information."], 1);
    if (o.id === 'h') return res(USERS_HELP);
    if (o.id === 'v') return res(USERS_VERSION);
  }
  if (g.ops.length > 1) return res([], [`users: extra operand '${g.ops[1]}'`, "Try 'users --help' for more information."], 1);
  if (g.ops.length === 1 && !UTMP_FILES.has(g.ops[0])) return res([], [`users: ${g.ops[0]}: No such file or directory`], 1);
  const names = utmpOf(c).filter((r) => r.type === 'user').map((r) => r.user).sort();
  return res(names.length ? [names.join(' ')] : []);
}

/** 給 terminal.js：組好這幾個指令要的資料（程式表、session、記憶體、負載）再執行 */
export function procpsRun(prog, argv, c) {
  c.sessions = c.sessions || sessionsOf(c.state, c.dev, c.tab);
  if (prog === 'uptime') return uptimeCmd(argv, c);
  if (prog === 'free') return freeCmd(argv, c);
  if (prog === 'w') return wCmd(argv, c);
  if (prog === 'who') return whoCmd(argv, c);
  return usersCmd(argv, c);
}
