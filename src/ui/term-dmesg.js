// util-linux 2.39.3 的 dmesg（Ubuntu 24.04：util-linux 2.39.3-9ubuntu6）：讀核心的訊息緩衝區（/dev/kmsg）。
// 照 sys-utils/dmesg.c：getopt_long 的 "CcDdEeF:f:HhJkL::l:n:iPprSs:TtuVWwx"、互斥的選項（err_exclusive_options）、時間的格式
// （[%5ld.%06ld]、-T 的 ctime、-e / -H 的相對時間、-d 的間隔、--time-format iso）、-x 的 facility:level、-r 的 <pri>、-J（lib/jsonwrt.c）、
// 顏色（預設開：輸出到終端機的時候。時間綠色、冒號前面的子系統棕色、err 紅色、warn 粗體…）。
// Ubuntu 的核心是 kernel.dmesg_restrict = 1：一般帳號開 /dev/kmsg 與 syslog(2) 都是 EPERM（read kernel buffer failed: Operation not permitted）。
// 緩衝區的內容是這一次開機核心寫的那幾筆（engine/journal.js 的 _TRANSPORT=kernel：開機的訊息、x_tables 的拒絕、LOG 規則、SYN flood 的警告…）。
import { Getopt } from './term-getopt.js';
import { strftime } from './term-date.js';
import { parseStamp } from './term-journal.js';
import { bootsOf } from '../engine/journal.js';

const LEVELS = [['emerg', 'system is unusable'], ['alert', 'action must be taken immediately'], ['crit', 'critical conditions'], ['err', 'error conditions'], ['warn', 'warning conditions'],
  ['notice', 'normal but significant condition'], ['info', 'informational'], ['debug', 'debug-level messages']];
const FACS = [['kern', 'kernel messages'], ['user', 'random user-level messages'], ['mail', 'mail system'], ['daemon', 'system daemons'], ['auth', 'security/authorization messages'],
  ['syslog', 'messages generated internally by syslogd'], ['lpr', 'line printer subsystem'], ['news', 'network news subsystem'], ['uucp', 'UUCP subsystem'], ['cron', 'clock daemon'],
  ['authpriv', 'security/authorization messages (private)'], ['ftp', 'FTP daemon']];
const C = { reset: '\x1b[0m', subsys: '\x1b[33m', time: '\x1b[32m', timebreak: '\x1b[32m\x1b[1m', alert: '\x1b[7m\x1b[31m', crit: '\x1b[1m\x1b[31m', err: '\x1b[31m', warn: '\x1b[1m', segfault: '\x1b[2m\x1b[31m' };
const L = (name, has, val) => ({ name, has, val: typeof val === 'string' ? val.charCodeAt(0) : val });
const OPT = { TIME_FORMAT: 128, NOESC: 129, SINCE: 130, UNTIL: 131 };
const LONGS = [L('buffer-size', 1, 's'), L('clear', 0, 'C'), L('color', 2, 'L'), L('console-level', 1, 'n'), L('console-off', 0, 'D'), L('console-on', 0, 'E'), L('decode', 0, 'x'),
  L('file', 1, 'F'), L('facility', 1, 'f'), L('follow', 0, 'w'), L('follow-new', 0, 'W'), L('human', 0, 'H'), L('help', 0, 'h'), L('json', 0, 'J'), L('kernel', 0, 'k'), L('level', 1, 'l'),
  L('since', 1, OPT.SINCE), L('syslog', 0, 'S'), L('raw', 0, 'r'), L('read-clear', 0, 'c'), L('reltime', 0, 'e'), L('show-delta', 0, 'd'), L('ctime', 0, 'T'), L('noescape', 0, OPT.NOESC),
  L('notime', 0, 't'), L('nopager', 0, 'P'), L('until', 1, OPT.UNTIL), L('userspace', 0, 'u'), L('version', 0, 'V'), L('time-format', 1, OPT.TIME_FORMAT), L('force-prefix', 0, 'p')];
/** 互斥的選項（每一列照 ASCII 排好） */
const EXCL = ['CDEcnr', 'Hr', 'Lr', 'Sw', 'Tr', 'dr', 'er', 'rx', 'rt'];
const USAGE = (prog) => ['', 'Usage:', ` ${prog} [options]`, '', 'Display or control the kernel ring buffer.', '', 'Options:',
  ' -C, --clear                 clear the kernel ring buffer', ' -c, --read-clear            read and clear all messages', ' -D, --console-off           disable printing messages to console',
  ' -E, --console-on            enable printing messages to console', ' -F, --file <file>           use the file instead of the kernel log buffer', ' -f, --facility <list>       restrict output to defined facilities',
  ' -H, --human                 human readable output', ' -J, --json                  use JSON output format', ' -k, --kernel                display kernel messages',
  ' -L, --color[=<when>]        colorize messages (auto, always or never)', '                               colors are enabled by default', ' -l, --level <list>          restrict output to defined levels',
  ' -n, --console-level <level> set level of messages printed to console', ' -P, --nopager               do not pipe output into a pager', ' -p, --force-prefix          force timestamp output on each line of multi-line messages',
  ' -r, --raw                   print the raw message buffer', '     --noescape              don\'t escape unprintable character', ' -S, --syslog                force to use syslog(2) rather than /dev/kmsg',
  ' -s, --buffer-size <size>    buffer size to query the kernel ring buffer', ' -u, --userspace             display userspace messages', ' -w, --follow                wait for new messages',
  ' -W, --follow-new            wait and print only new messages', ' -x, --decode                decode facility and level to readable string', ' -d, --show-delta            show time delta between printed messages',
  ' -e, --reltime               show local time and time delta in readable format', ' -T, --ctime                 show human-readable timestamp (may be inaccurate!)', ' -t, --notime                don\'t show any timestamp with messages',
  '     --time-format <format>  show timestamp using the given format:', '                               [delta|reltime|ctime|notime|iso]', 'Suspending/resume will make ctime and iso timestamps inaccurate.',
  '     --since <time>          display the lines since the specified time', '     --until <time>          display the lines until the specified time', '',
  ' -h, --help                   display this help', ' -V, --version                display version', '', 'Supported log facilities:', ...FACS.map(([n, h]) => ` ${n.padStart(7)} - ${h}`), '',
  'Supported log levels (priorities):', ...LEVELS.map(([n, h]) => ` ${n.padStart(7)} - ${h}`), '', 'For more details see dmesg(1).'];

/**
 * 這台這一次開機的核心訊息緩衝區：[{ mono（開機後幾秒）, fac, lvl, m }]。jc 是 ui/term-journal.js 的 journalCtx 給的
 * （entries 裡 _TRANSPORT=kernel、boot 是現在這一次的）；dmesg -C 清過的話只留之後的
 */
export function kmsgOf(state, dev, jc) {
  const boots = bootsOf(state, dev), cur = boots[boots.length - 1];
  const recs = jc.entries.filter((e) => e.tr === 'kernel' && e.boot === cur.key).map((e) => ({ mono: e.mono, fac: 0, lvl: e.p ?? 6, m: e.m }));
  const clr = ((state && state.dyn && state.dyn.kclr) || {})[dev.id];
  return clr && clr.boot === cur.key ? recs.filter((r) => r.mono > clr.mono) : recs;
}
/** dmesg -C / -c：清掉緩衝區（之後的 dmesg 從這裡開始；journal 裡的不受影響） */
export function kmsgClear(state, dev) {
  const boots = bootsOf(state, dev), cur = boots[boots.length - 1];
  ((state.dyn ||= {}).kclr ||= {})[dev.id] = { boot: cur.key, mono: ((state.clock || 0) - cur.b) };
}

/** lib/jsonwrt.c */
class Json {
  constructor() { this.s = ''; this.indent = 0; this.after = false; }
  ind() { this.s += '   '.repeat(this.indent); }
  open(name, type) {
    if (name != null) { if (this.after) this.s += ',\n'; this.ind(); this.s += JSON.stringify(String(name).toLowerCase()); }
    else if (this.after) this.s += ',';
    else this.ind();
    this.s += type === 'v' ? (name != null ? ': ' : ' ') : type === 'o' ? (name != null ? ': {\n' : '{\n') : (name != null ? ': [\n' : '[\n');
    if (type !== 'v') this.indent++;
    this.after = false;
  }
  close(type) {
    if (this.indent === 1) { this.s += '\n}\n'; this.indent--; this.after = true; return; }
    if (type !== 'v') { this.indent--; this.s += '\n'; this.ind(); this.s += type === 'o' ? '}' : ']'; }
    this.after = true;
  }
  raw(name, v) { this.open(name, 'v'); this.s += v; this.close('v'); }
  str(name, v) { this.open(name, 'v'); this.s += v ? jsonQ(v) : 'null'; this.close('v'); }
}
const jsonQ = (s) => '"' + [...s].map((ch) => (ch === '"' || ch === '\\' ? '\\' + ch : ch.charCodeAt(0) < 0x20 ? `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}` : ch)).join('') + '"';

const usec = (mono) => Math.round(mono * 1e6);
const tsTime = (mono) => { const u = usec(mono); return `${String(Math.floor(u / 1e6)).padStart(5)}.${String(u % 1e6).padStart(6, '0')}`; };
const f12 = (d) => d.toFixed(6).padStart(12);
/** get_subsys_delimiter：第一個後面接著空白的冒號（後面至少還有兩個字） */
function subsysEnd(m) {
  let p = 0;
  for (;;) {
    const d = m.indexOf(':', p);
    if (d < 0) return -1;
    const sz = m.length - d - 1;
    if (!sz) return -1;
    if (sz >= 2 && (m[d + 1] === ' ' || m[d + 1] === '\t')) return d + 2;
    p = d + 1;
  }
}

/**
 * 跑一次 dmesg。argv 不含 dmesg 本身。ctx：{ recs（kmsgOf）, root, tty（輸出是終端機）, env, zone（時區，-T / -e 用）, bootMs（開機那一刻的時間）, nowMs }
 * 回傳 { out, err, code, pager（-H：交給 less）, follow（-w / -W）, clear（-C / -c：要清掉緩衝區）, hint }
 */
export function dmesgRun(argv, ctx) {
  const out = [], err = [], prog = 'dmesg';
  const res = (code, x = {}) => ({ out, err, code, ...x });
  const st = { last: null, lasttm: null };
  const g = new Getopt(['dmesg', ...argv], 'CcDdEeF:f:HhJkL::l:n:iPprSs:TtuVWwx');
  const exclSt = EXCL.map(() => 0);
  const longOf = (c) => { const x = LONGS.find((l) => l.val === c.charCodeAt(0)); return x ? x.name : null; };
  const o = { action: 'read', time: 'time', delta: false, decode: false, raw: false, json: false, colormode: 'undef', pager: false, nopager: false, follow: false, end: false,
    levels: null, facs: null, since: null, until: null, noesc: false, prefix: false, file: null };
  const parseList = (s, kind) => {
    const set = new Set(), T = kind === 'level' ? LEVELS : FACS;
    for (const w of String(s).split(',')) {
      if (w === '') continue;
      let v = -1;
      if (/^\d/.test(w)) { if (/^\d+$/.test(w) && +w < T.length) v = +w; }
      else v = T.findIndex(([n]) => n === w.toLowerCase());
      if (v < 0) { err.push(`${prog}: unknown ${kind} '${w}'`); return null; }
      set.add(v);
    }
    return set;
  };
  for (;;) {
    const c = g.next(LONGS);
    for (const t of g.errs) err.push(t);
    g.errs = [];
    if (c === -1) break;
    const ch = c < 128 ? String.fromCharCode(c) : '';
    // err_exclusive_options
    for (let k = 0; k < EXCL.length; k++) {
      if (!ch || !EXCL[k].includes(ch)) continue;
      if (!exclSt[k]) exclSt[k] = ch;
      else if (exclSt[k] !== ch) {
        err.push(`${prog}: mutually exclusive arguments:` + [...EXCL[k]].map((x) => { const n = longOf(x); return n ? ` --${n}` : ` -${x}`; }).join(''));
        return res(1);
      }
    }
    switch (c) {
      case 67: o.action = 'clear'; break; // C
      case 99: o.action = 'read-clear'; break; // c
      case 68: o.action = 'console-off'; break; // D
      case 100: o.delta = true; break; // d
      case 69: o.action = 'console-on'; break; // E
      case 101: o.time = 'reltime'; break; // e
      case 70: o.file = g.optarg; break; // F
      case 102: { const s = parseList(g.optarg, 'facility'); if (!s) return res(1); o.facs = new Set([...(o.facs || []), ...s]); break; }
      case 72: o.time = 'reltime'; o.colormode = 'auto'; o.pager = true; break; // H
      case 74: o.json = true; break; // J
      case 107: o.facs = new Set([...(o.facs || []), 0]); break; // k
      case 76: { // L
        o.colormode = 'auto';
        if (g.optarg != null) {
          const p = g.optarg[0] === '=' ? g.optarg.slice(1) : g.optarg, m = ['auto', 'never', 'always'].find((x) => x === p.toLowerCase());
          if (!m) { err.push(`${prog}: unsupported color mode: '${p}'`); return res(1); }
          o.colormode = m;
        }
        break;
      }
      case 108: { const s = parseList(g.optarg, 'level'); if (!s) return res(1); o.levels = new Set([...(o.levels || []), ...s]); break; }
      case 110: { // n：-n 的數字是 1..8（console_loglevel 是「比它小的才印」）
        const s = g.optarg, n = /^\d+$/.test(s) ? +s : LEVELS.findIndex(([x]) => x === s.toLowerCase()) + 1;
        if (!(n >= 1 && n <= 8)) { err.push(`${prog}: unknown level '${s}'`); return res(1); }
        o.action = 'console-level';
        break;
      }
      case 80: o.nopager = true; break; // P
      case 112: o.prefix = true; break; // p
      case 114: o.raw = true; break; // r
      case 83: break; // S：syslog(2) 讀到的一樣
      case 115: // s：strtou32_or_err（不是數字是 errx；超過 32 位元是 err，後面接 strerror(ERANGE)）
        if (!/^\d+$/.test(g.optarg)) { err.push(`${prog}: invalid buffer size argument: '${g.optarg}'`); return res(1); }
        if (BigInt(g.optarg) > 4294967295n) { err.push(`${prog}: invalid buffer size argument: '${g.optarg}': Numerical result out of range`); return res(1); }
        break;
      case 84: o.time = 'ctime'; break; // T
      case 116: o.time = 'none'; break; // t
      case 117: o.facs = new Set([...(o.facs || []), ...FACS.map((x, i) => i).slice(1)]); break; // u
      case 119: o.follow = true; break; // w
      case 87: o.follow = true; o.end = true; break; // W
      case 120: o.decode = true; break; // x
      case OPT.TIME_FORMAT: {
        const m = { notime: 'none', ctime: 'ctime', delta: 'delta', reltime: 'reltime', iso: 'iso' }[g.optarg];
        if (!m) { err.push(`${prog}: unknown time format: ${g.optarg}`); return res(1); }
        o.time = m;
        break;
      }
      case OPT.NOESC: o.noesc = true; break;
      case OPT.SINCE: case OPT.UNTIL: {
        const ms = parseStamp(g.optarg, ctx.nowMs, ctx.zone && ctx.zone.at ? ctx.zone.at(ctx.nowMs).off * 3600000 : 0);
        if (ms == null) { err.push(`${prog}: invalid time value "${g.optarg}"`); return res(1); }
        if (c === OPT.SINCE) o.since = ms; else o.until = ms;
        break;
      }
      case 104: out.push(...USAGE(prog)); return res(0); // h
      case 86: out.push(`${prog} from util-linux 2.39.3`); return res(0); // V
      default: err.push(`Try '${prog} --help' for more information.`); return res(1);
    }
  }
  if (g.optind < argv.length + 1) { err.push(`${prog}: bad usage`, `Try '${prog} --help' for more information.`); return res(1); }
  if (o.json) { o.time = 'time'; o.delta = false; o.prefix = false; o.raw = false; o.noesc = true; o.nopager = true; }
  if (o.delta) o.time = o.time === 'ctime' ? 'ctime-delta' : o.time === 'time' ? 'time-delta' : o.time === 'iso' ? (err.push(`${prog}: --show-delta is ignored when used together with iso8601 time format`), 'iso') : 'delta';
  // colors_init：預設（UL_COLORMODE_UNDEF）是 auto —— 輸出是終端機、TERM 有顏色才開；always 一律開
  const env = ctx.env || {}, termOk = ctx.tty && env.TERM !== 'dumb' && env.TERM !== '';
  const color = !o.json && (o.colormode === 'always' || (o.colormode !== 'never' && termOk));
  if (o.follow) o.nopager = true;
  const pager = o.pager && !o.nopager;
  // 權限：kernel.dmesg_restrict = 1（Ubuntu 的預設）。讀要 CAP_SYSLOG；清、改 console 的層級要 CAP_SYSLOG / CAP_SYS_ADMIN
  if (o.action === 'console-off' || o.action === 'console-on' || o.action === 'console-level') {
    if (!ctx.root) { err.push(`${prog}: klogctl failed: Operation not permitted`); return res(1); }
    return res(0);
  }
  if (o.action === 'clear') {
    if (!ctx.root) { err.push(`${prog}: clear kernel buffer failed: Operation not permitted`); return res(1); }
    return res(0, { clear: true });
  }
  if (o.file != null) return res(0, { hint: `這個模擬沒有做 dmesg -F（讀 kdump 留下來的緩衝區檔案）` });
  if (!ctx.root) { err.push(`${prog}: read kernel buffer failed: Operation not permitted`); return res(1, { restricted: true }); }

  const recs = (o.end ? [] : ctx.recs).filter((r) => accept(o, ctx, r));
  const js = o.json ? new Json() : null, lines = [], one = printer(o, ctx, color, st, lines, js);
  if (js) { js.open(null, 'o'); js.open('dmesg', 'a'); }
  for (const r of recs) one(r);
  if (js) {
    if (recs.length) { js.close('a'); js.close('o'); out.push(...js.s.replace(/\n$/, '').split('\n')); }
  } else out.push(...lines);
  return res(0, { pager, color, follow: o.follow ? { st, seen: ctx.recs.length, o, color } : null, clear: o.action === 'read-clear' });
}
/** dmesg -w：之後新進來的（ctx 和 dmesgRun 的一樣，recs 是現在的整個緩衝區）。回傳 { out, follow } */
export function dmesgFollow(ctx, f) {
  const lines = [], one = printer(f.o, ctx, f.color, f.st, lines, null);
  for (const r of ctx.recs.slice(f.seen)) if (accept(f.o, ctx, r)) one(r);
  return { out: lines, follow: { ...f, seen: ctx.recs.length } };
}
const wallOf = (ctx, mono) => ctx.bootMs + mono * 1000;
/** accept_record：-l、-f（-k、-u）、--since、--until */
const accept = (o, ctx, r) => !(o.levels && !o.levels.has(r.lvl)) && !(o.facs && !o.facs.has(r.fac))
  && !(o.since != null && o.since >= wallOf(ctx, r.mono)) && !(o.until != null && o.until <= wallOf(ctx, r.mono));
/** print_record：一筆一行（-J 的話寫進 js） */
function printer(o, ctx, color, st, lines, js) {
  const zone = ctx.zone, wall = (mono) => wallOf(ctx, mono);
  const tm = (ms) => strftime('%j %H %M', ms, zone); // tm_yday、tm_hour、tm_min 變了就是新的一段（timebreak）
  const one = (r) => {
    let ts = '', fp = '', timebreak = false;
    const delta = () => { const d = st.last == null ? 0 : r.mono - st.last; st.last = r.mono; return d; };
    if (o.raw) ts = `<${(r.fac << 3) | r.lvl}>[${tsTime(r.mono)}] `;
    else {
      if (o.decode && !o.json) fp = `${FACS[r.fac][0].padEnd(6)}:${LEVELS[r.lvl][0].padEnd(6)}: `;
      switch (o.time) {
        case 'none': break;
        case 'ctime': ts = `[${strftime('%a %b %e %H:%M:%S %Y', wall(r.mono), zone)}] `; break;
        case 'ctime-delta': ts = `[${strftime('%a %b %e %H:%M:%S %Y', wall(r.mono), zone)} <${f12(delta())}>] `; break;
        case 'delta': ts = `[<${f12(delta())}>] `; break;
        case 'reltime': {
          const cur = tm(wall(r.mono)), d = delta();
          if (cur !== st.lasttm) { timebreak = true; ts = `[${strftime('%b%e %H:%M', wall(r.mono), zone)}] `; }
          else ts = d < 10 ? `[  +${d.toFixed(6)}] ` : `[ +${d.toFixed(6).padStart(9)}] `;
          st.lasttm = cur;
          break;
        }
        case 'time': ts = o.json ? tsTime(r.mono) : `[${tsTime(r.mono)}] `; break;
        case 'time-delta': ts = `[${tsTime(r.mono)} <${f12(delta())}>] `; break;
        case 'iso': {
          const ms = wall(r.mono), off = zone && zone.at ? zone.at(ms).off * 60 : 0, sgn = off < 0 ? '-' : '+', a = Math.abs(off);
          ts = `${strftime('%Y-%m-%dT%H:%M:%S', ms, zone)},${String(usec(r.mono) % 1e6).padStart(6, '0')}${sgn}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(Math.round(a % 60)).padStart(2, '0')} `;
          break;
        }
        default: break;
      }
    }
    if (js) {
      js.open(null, 'o');
      if (o.decode) { js.str('fac', FACS[r.fac][0]); js.str('pri', LEVELS[r.lvl][0]); } else js.raw('pri', String((r.fac << 3) | r.lvl));
      js.raw('time', ts);
      js.str('msg', r.m);
      js.close('o');
      return;
    }
    let s = fp + (ts ? (color ? (timebreak ? C.timebreak : C.time) + ts + C.reset : ts) : '');
    let m = r.m;
    if (color) {
      const k = subsysEnd(m);
      if (k > 0) { s += C.subsys + m.slice(0, k) + C.reset; m = m.slice(k); }
      const lc = r.lvl === 1 ? C.alert : r.lvl === 2 ? C.crit : r.lvl === 3 ? C.err : r.lvl === 4 ? C.warn : /segfault at/.test(m) ? C.segfault : '';
      s += lc ? lc + m + C.reset : m;
    } else s += m;
    lines.push(s);
  };
  return one;
}
