// GNU coreutils 9.4 的 touch（src/touch.c）：選項照 glibc 的 getopt_long（長選項可以縮寫、選項可以寫在檔名後面、-- 之後都是檔名），
// -d 用 date 的 parse_datetime（ui/term-date.js 的 parseDate）、-t 照 gnulib 的 posixtime（[[CC]YY]MMDDhhmm[.ss]）、-r 拿參考檔案的時間；
// -t 不能和 -d / -r 一起用，-d 和 -r 一起是「參考檔案的時間再加減」。錯誤訊息照原始碼（quote 是 ‘…’，檔名的 quoteaf 是 '…'）。
// 這裡只解析參數；真的建檔案、改時間的是 ui/term-xfer.js
import { DATE_VERSION, localToUtc, parseDate } from './term-date.js';
import { ANCILLARY } from './term-text.js';

const TRY = "Try 'touch --help' for more information.";
export const TOUCH_HELP = [
  'Usage: touch [OPTION]... FILE...',
  'Update the access and modification times of each FILE to the current time.',
  '',
  'A FILE argument that does not exist is created empty, unless -c or -h',
  'is supplied.',
  '',
  'A FILE argument string of - is handled specially and causes touch to',
  'change the times of the file associated with standard output.',
  '',
  'Mandatory arguments to long options are mandatory for short options too.',
  '  -a                     change only the access time',
  '  -c, --no-create        do not create any files',
  '  -d, --date=STRING      parse STRING and use it instead of current time',
  '  -f                     (ignored)',
  '  -h, --no-dereference   affect each symbolic link instead of any referenced',
  '                         file (useful only on systems that can change the',
  '                         timestamps of a symlink)',
  '  -m                     change only the modification time',
  "  -r, --reference=FILE   use this file's times instead of current time",
  '  -t STAMP               use [[CC]YY]MMDDhhmm[.ss] instead of current time',
  '      --time=WORD        change the specified time:',
  '                           WORD is access, atime, or use: equivalent to -a',
  '                           WORD is modify or mtime: equivalent to -m',
  '      --help        display this help and exit',
  '      --version     output version information and exit',
  '',
  'Note that the -d and -t options accept different time-date formats.',
  ...ANCILLARY('touch'),
];
export const TOUCH_VERSION = ['touch (GNU coreutils) 9.4', ...DATE_VERSION.slice(1, 6), 'Written by Paul Rubin, Arnold Robbins, Jim Kingdon,', 'David MacKenzie, and Randy Smith.'];

/** gnulib 的 quote（UTF-8 的語系）：‘…’ */
const quote = (s) => `‘${s}’`;
/** quoteaf（shell-escape-always）：'檔名'；有 ' 的用 "…"（裡面還有 $ ` " \ ! 的話用 '…'\''…'） */
export const quoteaf = (s) => (!s.includes("'") ? `'${s}'` : !/[$`"\\!]/.test(s) ? `"${s}"` : `'${s.split("'").join("'\\''")}'`);

const zoneAt = (tz, ms) => (tz && typeof tz.at === 'function' ? tz.at(ms) : tz) || { off: 0 };
/**
 * gnulib 的 posixtime（PDS_LEADING_YEAR | PDS_CENTURY | PDS_SECONDS）：[[CC]YY]MMDDhhmm[.ss] → 毫秒，不合法回傳 null。
 * 8 / 10 / 12 個數字、.ss 剛好兩個數字；YY 是 00–68 的話是 20YY、69–99 是 19YY，沒寫年是今年；
 * mktime 會改掉的日期（9 月 31 日、25:61、夏令時間跳過的那一小時）不合法，秒數 60 當成下一秒
 */
export function posixStamp(s, zone, nowMs) {
  let len = s.length;
  const dot = s.indexOf('.');
  if (dot >= 0) { len = dot; if (s.length - len !== 3) return null; }
  if (!(len >= 8 && len <= 12 && len % 2 === 0)) return null;
  for (let i = 0; i < len; i++) if (s[i] < '0' || s[i] > '9') return null;
  const n = len / 2, pair = [];
  for (let i = 0; i < n; i++) pair.push(+s.slice(2 * i, 2 * i + 2));
  const yn = n - 4;
  const year = yn === 1 ? (pair[0] <= 68 ? 2000 : 1900) + pair[0] : yn === 2 ? pair[0] * 100 + pair[1] : new Date(nowMs + zoneAt(zone, nowMs).off * 3600000).getUTCFullYear();
  const [mon, day, hour, min] = [pair[yn] - 1, pair[yn + 1], pair[yn + 2], pair[yn + 3]];
  let sec = 0;
  if (dot >= 0) { if (!/^[0-9]{2}$/.test(s.slice(dot + 1))) return null; sec = +s.slice(dot + 1); }
  for (let leap = 0; ; leap = 1) {
    const x = new Date(0);
    x.setUTCFullYear(year, mon, day);
    x.setUTCHours(hour, min, sec, 0);
    const same = x.getUTCFullYear() === year && x.getUTCMonth() === mon && x.getUTCDate() === day && x.getUTCHours() === hour && x.getUTCMinutes() === min && x.getUTCSeconds() === sec;
    if (same) { const t = localToUtc(x.getTime(), zone); return t == null ? null : t + leap * 1000; }
    if (sec !== 60) return null;
    sec = 59;
  }
}

const LONG = ['time', 'no-create', 'date', 'reference', 'no-dereference', 'help', 'version'];
const WITH_ARG = new Set(['time', 'date', 'reference']);
const TIME_ARGS = [['atime', 'a'], ['access', 'a'], ['use', 'a'], ['mtime', 'm'], ['modify', 'm']];
/** gnulib 的 argmatch：完全一樣的優先，不然看開頭；開頭符合的都是同一個值才算數 */
function timeWord(w) {
  const exact = TIME_ARGS.find(([k]) => k === w);
  if (exact) return { v: exact[1] };
  const hits = TIME_ARGS.filter(([k]) => k.startsWith(w));
  if (hits.length && hits.every(([, v]) => v === hits[0][1])) return { v: hits[0][1] };
  return {
    err: [`touch: ${hits.length ? 'ambiguous' : 'invalid'} argument ${quote(w)} for ${quote('--time')}`, 'Valid arguments are:',
      `  - ${['atime', 'access', 'use'].map(quote).join(', ')}`, `  - ${['mtime', 'modify'].map(quote).join(', ')}`, TRY],
  };
}

/**
 * 解析 touch 的參數。ctx = { zone（時區）, nowMs（現在，這台電腦的時鐘）, refMs(名稱) → 毫秒或 null（-r 的參考檔案） }。
 * ctx.opsOnly：只要檔名（不檢查時間、不讀參考檔案）。
 * 回傳 { ops（檔名）, out（--help / --version 印的）, err（錯誤訊息）, code（有的話就是結束了：選項錯誤、日期不合法、沒有檔名）,
 *        noCreate（-c / -h：沒有的檔案不建）, when（毫秒；null 是現在）, whenA（存取時間；-r 的時候和 when 不一樣）,
 *        mtime（要不要改修改時間：只有 -a 的話不改）, atime（要不要改存取時間：只有 -m 的話不改） }
 */
export function touchParse(args, ctx = {}) {
  const r = { ops: [], out: [], err: [], code: null, noCreate: false, when: null, whenA: null, mtime: true, atime: true };
  const stop = (lines, code = 1) => { r.err.push(...lines); r.code = code; return r; };
  let a = false, m = false, d = null, t = null, ref = null;
  for (let k = 0; k < args.length; k++) {
    const x = args[k];
    if (x === '--') { r.ops.push(...args.slice(k + 1)); break; }
    if (x === '-' || x[0] !== '-') { r.ops.push(x); continue; }
    if (x.startsWith('--')) {
      const eq = x.indexOf('='), name = x.slice(2, eq < 0 ? undefined : eq), val = eq < 0 ? null : x.slice(eq + 1);
      const hits = LONG.includes(name) ? [name] : LONG.filter((l) => l.startsWith(name));
      if (!hits.length) return stop([`touch: unrecognized option '${x}'`, TRY]);
      if (hits.length > 1) return stop([`touch: option '${x}' is ambiguous; possibilities:${hits.map((l) => ` '--${l}'`).join('')}`, TRY]);
      const L = hits[0];
      let v = val;
      if (WITH_ARG.has(L)) { if (v == null) { if (k + 1 >= args.length) return stop([`touch: option '--${L}' requires an argument`, TRY]); v = args[++k]; } } else if (v != null) return stop([`touch: option '--${L}' doesn't allow an argument`, TRY]);
      if (L === 'help') { r.out = TOUCH_HELP; r.code = 0; return r; }
      if (L === 'version') { r.out = TOUCH_VERSION; r.code = 0; return r; }
      if (L === 'no-create' || L === 'no-dereference') r.noCreate = true;
      else if (L === 'date') d = v;
      else if (L === 'reference') ref = v;
      else { const w = timeWord(v); if (w.err) return stop(w.err); if (w.v === 'a') a = true; else m = true; }
      continue;
    }
    for (let i = 1; i < x.length; i++) {
      const ch = x[i];
      if ('acfhm'.includes(ch)) { if (ch === 'a') a = true; else if (ch === 'm') m = true; else if (ch === 'c' || ch === 'h') r.noCreate = true; continue; }
      if ('dtr'.includes(ch)) {
        let v = x.slice(i + 1);
        if (!v) { if (k + 1 >= args.length) return stop([`touch: option requires an argument -- '${ch}'`, TRY]); v = args[++k]; }
        if (ch === 'd') d = v;
        else if (ch === 'r') ref = v;
        else if (!ctx.opsOnly) { const ms = posixStamp(v, ctx.zone, ctx.nowMs ?? 0); if (ms == null) return stop([`touch: invalid date format ${quote(v)}`]); t = ms; }
        break;
      }
      return stop([`touch: invalid option -- '${ch}'`, TRY]);
    }
  }
  r.mtime = m || !a;
  r.atime = a || !m;
  if (ctx.opsOnly) return r;
  if (t != null && (ref != null || d != null)) return stop(['touch: cannot specify times from more than one source', TRY]);
  if (t != null) r.when = t;
  if (ref != null) {
    const base = ctx.refMs ? ctx.refMs(ref) : null;
    if (base == null) return stop([`touch: failed to get attributes of ${quoteaf(ref)}: No such file or directory`]);
    // 存取時間與修改時間各自照參考檔案的（-d 的話各自再加減）
    const baseA = (ctx.refAtMs ? ctx.refAtMs(ref) : null) ?? base;
    r.when = base;
    r.whenA = baseA;
    if (d != null) { const ms = parseDate(d, base, ctx.zone); if (ms == null) return stop([`touch: invalid date format ${quote(d)}`]); r.when = ms; r.whenA = parseDate(d, baseA, ctx.zone) ?? ms; }
  } else if (d != null) {
    const ms = parseDate(d, ctx.nowMs ?? 0, ctx.zone);
    if (ms == null) return stop([`touch: invalid date format ${quote(d)}`]);
    r.when = ms;
  }
  if (!r.ops.length) return stop(['touch: missing file operand', TRY]);
  if (r.whenA == null) r.whenA = r.when;
  return r;
}
