/**
 * GNU coreutils 9.4 的 date（Ubuntu 24.04）：+FORMAT（gnulib strftime：旗標 - _ 0 ^ # +、欄寬、%:z）、-u、-R、-I[FMT]、--rfc-3339=FMT、
 * -d / --date（parse_datetime 常用的寫法：@秒數、now、yesterday、3 days ago、next friday、2026-01-05 10:00、10:30 …）、-r FILE、-f FILE、
 * -s / MMDDhhmm[[CC]YY][.ss]（要 root）、--resolution、--help、--version。getopt_long：長選項可以只打開頭（--utc 打 --ut）。
 * 純函式：dateCmd(args, ctx) → { lines: [{ t, err（寫到 stderr） }]（照印出來的順序）, code, set（要設定的時間，毫秒；只有 root 才有）, info（--help / --version：印的不是時間）, hints: [] }
 *   ctx = { now（這台電腦現在的時間，毫秒）, tz（時區：{ name, off（小時） }，或 engine/tz.js 的區域物件 { at(ms) → { name, off } }：有夏令時間）,
 *           root, readFile(name) → 字串或 null, fileTime(name) → 毫秒或 null }
 */

const TRY = "Try 'date --help' for more information.";
export const DATE_HELP = [
  'Usage: date [OPTION]... [+FORMAT]',
  '  or:  date [-u|--utc|--universal] [MMDDhhmm[[CC]YY][.ss]]',
  'Display date and time in the given FORMAT.',
  'With -s, or with [MMDDhhmm[[CC]YY][.ss]], set the date and time.',
  '',
  'Mandatory arguments to long options are mandatory for short options too.',
  "  -d, --date=STRING          display time described by STRING, not 'now'",
  '      --debug                annotate the parsed date,',
  '                              and warn about questionable usage to stderr',
  '  -f, --file=DATEFILE        like --date; once for each line of DATEFILE',
  '  -I[FMT], --iso-8601[=FMT]  output date/time in ISO 8601 format.',
  "                               FMT='date' for date only (the default),",
  "                               'hours', 'minutes', 'seconds', or 'ns'",
  '                               for date and time to the indicated precision.',
  '                               Example: 2006-08-14T02:34:56-06:00',
  '  --resolution               output the available resolution of timestamps',
  '                               Example: 0.000000001',
  '  -R, --rfc-email            output date and time in RFC 5322 format.',
  '                               Example: Mon, 14 Aug 2006 02:34:56 -0600',
  '      --rfc-3339=FMT         output date/time in RFC 3339 format.',
  "                               FMT='date', 'seconds', or 'ns'",
  '                               for date and time to the indicated precision.',
  '                               Example: 2006-08-14 02:34:56-06:00',
  '  -r, --reference=FILE       display the last modification time of FILE',
  '  -s, --set=STRING           set time described by STRING',
  '  -u, --utc, --universal     print or set Coordinated Universal Time (UTC)',
  '      --help        display this help and exit',
  '      --version     output version information and exit',
  '',
  'All options that specify the date to display are mutually exclusive.',
  'I.e.: --date, --file, --reference, --resolution.',
  '',
  'FORMAT controls the output.  Interpreted sequences are:',
  '',
  '  %%   a literal %',
  "  %a   locale's abbreviated weekday name (e.g., Sun)",
  "  %A   locale's full weekday name (e.g., Sunday)",
  "  %b   locale's abbreviated month name (e.g., Jan)",
  "  %B   locale's full month name (e.g., January)",
  "  %c   locale's date and time (e.g., Thu Mar  3 23:05:25 2005)",
  '  %C   century; like %Y, except omit last two digits (e.g., 20)',
  '  %d   day of month (e.g., 01)',
  '  %D   date; same as %m/%d/%y',
  '  %e   day of month, space padded; same as %_d',
  '  %F   full date; like %+4Y-%m-%d',
  '  %g   last two digits of year of ISO week number (see %G)',
  '  %G   year of ISO week number (see %V); normally useful only with %V',
  '  %h   same as %b',
  '  %H   hour (00..23)',
  '  %I   hour (01..12)',
  '  %j   day of year (001..366)',
  '  %k   hour, space padded ( 0..23); same as %_H',
  '  %l   hour, space padded ( 1..12); same as %_I',
  '  %m   month (01..12)',
  '  %M   minute (00..59)',
  '  %n   a newline',
  '  %N   nanoseconds (000000000..999999999)',
  "  %p   locale's equivalent of either AM or PM; blank if not known",
  '  %P   like %p, but lower case',
  '  %q   quarter of year (1..4)',
  "  %r   locale's 12-hour clock time (e.g., 11:11:04 PM)",
  '  %R   24-hour hour and minute; same as %H:%M',
  '  %s   seconds since the Epoch (1970-01-01 00:00 UTC)',
  '  %S   second (00..60)',
  '  %t   a tab',
  '  %T   time; same as %H:%M:%S',
  '  %u   day of week (1..7); 1 is Monday',
  '  %U   week number of year, with Sunday as first day of week (00..53)',
  '  %V   ISO week number, with Monday as first day of week (01..53)',
  '  %w   day of week (0..6); 0 is Sunday',
  '  %W   week number of year, with Monday as first day of week (00..53)',
  "  %x   locale's date representation (e.g., 12/31/99)",
  "  %X   locale's time representation (e.g., 23:13:48)",
  '  %y   last two digits of year (00..99)',
  '  %Y   year',
  '  %z   +hhmm numeric time zone (e.g., -0400)',
  '  %:z  +hh:mm numeric time zone (e.g., -04:00)',
  '  %::z  +hh:mm:ss numeric time zone (e.g., -04:00:00)',
  '  %:::z  numeric time zone with : to necessary precision (e.g., -04, +05:30)',
  '  %Z   alphabetic time zone abbreviation (e.g., EDT)',
  '',
  'By default, date pads numeric fields with zeroes.',
  "The following optional flags may follow '%':",
  '',
  '  -  (hyphen) do not pad the field',
  '  _  (underscore) pad with spaces',
  '  0  (zero) pad with zeros',
  "  +  pad with zeros, and put '+' before future years with >4 digits",
  '  ^  use upper case if possible',
  '  #  use opposite case if possible',
  '',
  'After any flags comes an optional field width, as a decimal number;',
  'then an optional modifier, which is either',
  "E to use the locale's alternate representations if available, or",
  "O to use the locale's alternate numeric symbols if available.",
  '',
  'Examples:',
  'Convert seconds since the Epoch (1970-01-01 UTC) to a date',
  "  $ date --date='@2147483647'",
  '',
  'Show the time on the west coast of the US (use tzselect(1) to find TZ)',
  "  $ TZ='America/Los_Angeles' date",
  '',
  'Show the local time for 9AM next Friday on the west coast of the US',
  "  $ date --date='TZ=\"America/Los_Angeles\" 09:00 next Fri'",
  '',
  'GNU coreutils online help: <https://www.gnu.org/software/coreutils/>',
  'Report any translation bugs to <https://translationproject.org/team/>',
  'Full documentation <https://www.gnu.org/software/coreutils/date>',
  "or available locally via: info '(coreutils) date invocation'",
];
export const DATE_VERSION = ['date (GNU coreutils) 9.4', 'Copyright (C) 2023 Free Software Foundation, Inc.', 'License GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.',
  'This is free software: you are free to change and redistribute it.', 'There is NO WARRANTY, to the extent permitted by law.', '', 'Written by David MacKenzie.'];

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const q = (s) => `‘${s}’`;

/** 那一刻的時區：{ name（縮寫）, off（小時） }；區域物件（engine/tz.js）照那一刻算夏令時間 */
const zoneAt = (tz, ms) => (tz && typeof tz.at === 'function' ? tz.at(ms) : tz);
/**
 * 當地的時鐘（當成 UTC 的毫秒）→ 真正的那一刻。夏令時間開始時跳過的那一段（美國 3 月 02:30）不存在：回傳 null（mktime 對不上，date 說 invalid date）；
 * 結束時重複的那一小時取先的那一個（還在夏令時間）
 */
export function localToUtc(local, tz) {
  const offs = [...new Set([zoneAt(tz, local - 14 * 3600000).off, zoneAt(tz, local + 14 * 3600000).off, zoneAt(tz, local).off])].sort((a, b) => b - a);
  for (const o of offs) { const t = local - o * 3600000; if (zoneAt(tz, t).off === o) return t; }
  return null;
}

/** 毫秒 → 這個時區的各個欄位 */
function fields(ms, tz, nsOver) {
  const z = zoneAt(tz, ms), x = new Date(Math.floor(ms) + z.off * 3600000);
  const Y = x.getUTCFullYear(), m = x.getUTCMonth(), d = x.getUTCDate(), w = x.getUTCDay();
  const jan1 = Date.UTC(Y, 0, 1), yday = Math.floor((Date.UTC(Y, m, d) - jan1) / 86400000);
  // ISO 8601 的週：週一開始，包含那一年第一個星期四的那一週是第 1 週
  const wd = (w + 6) % 7; // 週一是 0
  const thu = new Date(Date.UTC(Y, m, d - wd + 3));
  const gy = thu.getUTCFullYear(), V = 1 + Math.floor((thu - Date.UTC(gy, 0, 1)) / 86400000 / 7);
  const frac = ms - Math.floor(ms / 1000) * 1000; // 這一秒過了幾毫秒（可以有小數）
  return { Y, m, d, w, yday, H: x.getUTCHours(), M: x.getUTCMinutes(), S: x.getUTCSeconds(), s: Math.floor(ms / 1000), ns: nsOver ?? Math.min(999999999, Math.round(frac * 1000) * 1000), G: gy, V }; // 模擬的時鐘只到微秒
}
const tzNum = (off, colons) => {
  const sign = off < 0 ? '-' : '+', a = Math.abs(off), h = Math.floor(a), mi = Math.round((a - h) * 60);
  const hh = String(h).padStart(2, '0'), mm = String(mi).padStart(2, '0');
  if (colons === 0) return `${sign}${hh}${mm}`;
  if (colons === 1) return `${sign}${hh}:${mm}`;
  if (colons === 2) return `${sign}${hh}:${mm}:00`;
  return mi ? `${sign}${hh}:${mm}` : `${sign}${hh}`;
};

/**
 * gnulib 的 strftime（C locale）：%[旗標][欄寬][E|O][:]轉換字元。數字預設補 0、文字補空白；- 不補、_ 補空白、0 補 0、^ 轉大寫、# 大小寫相反；
 * 認不得的轉換照原樣印出來。ns：指定奈秒（--resolution 的 1 ns）
 */
export function strftime(fmt, ms, tz, ns) {
  const f = fields(ms, tz, ns), z = zoneAt(tz, ms);
  let out = '';
  for (let k = 0; k < fmt.length; k++) {
    const ch = fmt[k];
    if (ch !== '%') { out += ch; continue; }
    const start = k;
    let flags = '', width = '', colons = 0;
    k++;
    while (k < fmt.length && '-_0^#+'.includes(fmt[k])) flags += fmt[k++];
    while (k < fmt.length && /\d/.test(fmt[k])) width += fmt[k++];
    if (k < fmt.length && (fmt[k] === 'E' || fmt[k] === 'O')) k++;
    while (k < fmt.length && fmt[k] === ':') { colons++; k++; }
    if (k >= fmt.length) { out += fmt.slice(start); break; }
    const c = fmt[k];
    const pad = flags.includes('-') ? '-' : flags.includes('_') ? '_' : flags.includes('0') || flags.includes('+') ? '0' : null;
    const up = flags.includes('^'), swap = flags.includes('#');
    const w = width ? +width : null;
    // 數字：n 是值，dw 是預設的寬度，dp 是預設補什麼
    const num = (n, dw, dp = '0') => {
      const p = pad === '-' ? '' : pad === '_' ? ' ' : pad === '0' ? '0' : dp;
      const ww = w ?? dw, s = String(Math.abs(n)), neg = n < 0 ? '-' : '';
      if (!p) return neg + s;
      return neg + s.padStart(ww - neg.length, p);
    };
    const txt = (s, swapLower = false, lower = false) => {
      let v = s;
      if (lower) v = v.toLowerCase();
      else if (up) v = v.toUpperCase();
      else if (swap) v = swapLower ? v.toLowerCase() : v.toUpperCase();
      if (w && pad !== '-' && v.length < w) v = v.padStart(w, pad === '0' ? '0' : ' ');
      return v;
    };
    const h12 = f.H % 12 || 12, ampm = f.H < 12 ? 'AM' : 'PM';
    if (colons && c !== 'z') { out += fmt.slice(start, k + 1); continue; }
    switch (c) {
      case '%': out += '%'; break;
      case 'a': out += txt(DAYS[f.w].slice(0, 3)); break;
      case 'A': out += txt(DAYS[f.w]); break;
      case 'b': case 'h': out += txt(MONTHS[f.m].slice(0, 3)); break;
      case 'B': out += txt(MONTHS[f.m]); break;
      case 'c': out += txt(strftime('%a %b %e %H:%M:%S %Y', ms, tz)); break;
      case 'C': out += num(Math.floor(f.Y / 100), 2); break;
      case 'd': out += num(f.d, 2); break;
      case 'D': out += txt(strftime('%m/%d/%y', ms, tz)); break;
      case 'e': out += num(f.d, 2, ' '); break;
      case 'F': out += txt(strftime('%Y-%m-%d', ms, tz)); break;
      case 'g': out += num(f.G % 100, 2); break;
      case 'G': out += num(f.G, 1); break;
      case 'H': out += num(f.H, 2); break;
      case 'I': out += num(h12, 2); break;
      case 'j': out += num(f.yday + 1, 3); break;
      case 'k': out += num(f.H, 2, ' '); break;
      case 'l': out += num(h12, 2, ' '); break;
      case 'm': out += num(f.m + 1, 2); break;
      case 'M': out += num(f.M, 2); break;
      case 'n': out += '\n'; break;
      case 'N': {
        // 預設 9 位；給了欄寬就只取前面幾位（%3N 是毫秒）
        const digits = String(f.ns).padStart(9, '0');
        out += w ? (w <= 9 ? digits.slice(0, w) : digits.padEnd(w, '0')) : digits;
        break;
      }
      case 'p': out += txt(ampm, true); break;
      case 'P': out += txt(ampm, true, true); break;
      case 'q': out += num(Math.floor(f.m / 3) + 1, 1); break;
      case 'r': out += txt(strftime('%I:%M:%S %p', ms, tz)); break;
      case 'R': out += txt(strftime('%H:%M', ms, tz)); break;
      case 's': out += num(f.s, 1); break;
      case 'S': out += num(f.S, 2); break;
      case 't': out += '\t'; break;
      case 'T': out += txt(strftime('%H:%M:%S', ms, tz)); break;
      case 'u': out += num(((f.w + 6) % 7) + 1, 1); break;
      case 'U': out += num(Math.floor((f.yday + 7 - f.w) / 7), 2); break;
      case 'V': out += num(f.V, 2); break;
      case 'w': out += num(f.w, 1); break;
      case 'W': out += num(Math.floor((f.yday + 7 - ((f.w + 6) % 7)) / 7), 2); break;
      case 'x': out += txt(strftime('%m/%d/%y', ms, tz)); break;
      case 'X': out += txt(strftime('%H:%M:%S', ms, tz)); break;
      case 'y': out += num(f.Y % 100, 2); break;
      case 'Y': out += num(f.Y, 1); break;
      case 'z': if (colons > 3) out += fmt.slice(start, k + 1); else out += tzNum(z.off, colons); break;
      case 'Z': out += txt(z.name, true); break;
      default: out += fmt.slice(start, k + 1);
    }
  }
  return out;
}

// ── parse_datetime 常用的寫法 ──
const UNIT = { year: 'Y', month: 'm', fortnight: 'f', week: 'w', day: 'd', hour: 'H', minute: 'M', min: 'M', second: 'S', sec: 'S' };
const unitOf = (w) => UNIT[w.replace(/s$/, '')] || null;
const dayOf = (w) => { const i = DAYS.findIndex((d) => d.toLowerCase() === w || d.slice(0, 3).toLowerCase() === w || (w.length >= 3 && d.toLowerCase().startsWith(w) && w.length > 3) || (w === 'tues' && d === 'Tuesday') || (w === 'wednes' && d === 'Wednesday') || (w === 'thur' && d === 'Thursday') || (w === 'thurs' && d === 'Thursday')); return i; };
const monOf = (w) => MONTHS.findIndex((m) => m.toLowerCase() === w || m.slice(0, 3).toLowerCase() === w || (w === 'sept' && m === 'September'));
const NUMW = { last: -1, this: 0, next: 1, first: 1, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12 };

/**
 * 把 -d 的字串變成毫秒（以 now 為基準，在 tz 這個時區）；看不懂回傳 null（date: invalid date ‘…’）。
 * 支援：@秒數、now / today、yesterday / tomorrow、N 單位 [ago]、next / last 單位、星期幾、YYYY-MM-DD、MM/DD/YYYY、月份名稱、HH:MM[:SS] [am|pm]、
 * T 連接的 ISO 8601、時區（UTC、Z、GMT、+08:00、+0800）
 */
export function parseDate(str, now, tz) {
  const s = String(str).trim();
  if (/^@[+-]?\d+(?:\.\d+)?$/.test(s)) return +s.slice(1) * 1000;
  let src = s.toLowerCase().replace(/(\d{4}-\d{1,2}-\d{1,2})t(\d)/, '$1 $2').replace(/,/g, ' ');
  const f = fields(now, tz);
  if (!src) return localToUtc(Date.UTC(f.Y, f.m, f.d), tz); // 空字串是今天的 00:00（parse_datetime 的行為）
  let Y = f.Y, m = f.m, d = f.d, H = f.H, M = f.M, S = f.S, frac = now - Math.floor(now / 1000) * 1000;
  let haveDate = false, haveTime = false, dayWant = null, dayOrd = 0, zone = null;
  const rel = { Y: 0, m: 0, d: 0, H: 0, M: 0, S: 0 };
  // 先把日期的寫法整段拿掉：YYYY-MM-DD、MM/DD/YYYY
  const iso = /(?:^|\s)(\d{4})-(\d{1,2})-(\d{1,2})(?=\s|$)/.exec(src);
  if (iso) { Y = +iso[1]; m = +iso[2] - 1; d = +iso[3]; haveDate = true; src = src.replace(iso[0], ' '); }
  const us = /(?:^|\s)(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?=\s|$)/.exec(src);
  if (us) { m = +us[1] - 1; d = +us[2]; if (us[3]) Y = us[3].length === 2 ? 2000 + +us[3] - (+us[3] >= 69 ? 100 : 0) : +us[3]; haveDate = true; src = src.replace(us[0], ' '); }
  const words = src.match(/[a-z]+|[+-]?\d+(?::\d{1,2}(?::\d{1,2}(?:\.\d+)?)?)?|[+-]\d{2}:\d{2}/g) || [];
  if (src.replace(/[a-z]+|[+-]?\d+(?::\d{1,2}(?::\d{1,2}(?:\.\d+)?)?)?|[+-]\d{2}:\d{2}|\s+|\./g, '') !== '') return null;
  for (let i = 0; i < words.length; i++) {
    const w = words[i], nx = words[i + 1];
    if (w === 'now' || w === 'today') continue;
    if (w === 'yesterday') { rel.d -= 1; continue; }
    if (w === 'tomorrow') { rel.d += 1; continue; }
    if (w === 'ago') { for (const k of Object.keys(rel)) rel[k] = -rel[k]; continue; }
    if (w === 'utc' || w === 'gmt' || w === 'z' || w === 'ut') { zone = 0; continue; }
    const here = zoneAt(tz, now);
    if (w === here.name.toLowerCase()) { zone = here.off; continue; }
    if (/^[+-]\d{2}:\d{2}$/.test(w) || (/^[+-]\d{4}$/.test(w) && haveTime)) { const v = w.replace(':', ''); zone = (v[0] === '-' ? -1 : 1) * (+v.slice(1, 3) + +v.slice(3, 5) / 60); continue; }
    if (w === 'am' || w === 'pm') { if (!haveTime || H > 12 || H === 0) return null; if (w === 'pm' && H < 12) H += 12; if (w === 'am' && H === 12) H = 0; continue; }
    // 8am、8 pm：只有小時
    if (/^\d{1,2}$/.test(w) && (nx === 'am' || nx === 'pm')) { H = +w; M = 0; S = 0; frac = 0; haveTime = true; continue; }
    const tm = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2})(\.\d+)?)?$/.exec(w);
    if (tm) { H = +tm[1]; M = +tm[2]; S = tm[3] ? +tm[3] : 0; frac = tm[4] ? +tm[4] * 1000 : 0; if (H > 23 || M > 59 || S > 60) return null; haveTime = true; continue; }
    if (w in NUMW && nx) {
      const u = unitOf(nx);
      if (u) { const n = NUMW[w]; if (u === 'f') rel.d += 14 * n; else if (u === 'w') rel.d += 7 * n; else rel[u] += n; i++; continue; }
      const dw = dayOf(nx);
      if (dw >= 0) { dayWant = dw; dayOrd = NUMW[w]; i++; continue; }
    }
    if (/^[+-]?\d+$/.test(w) && nx && unitOf(nx)) {
      const n = +w, u = unitOf(nx);
      if (u === 'f') rel.d += 14 * n; else if (u === 'w') rel.d += 7 * n; else rel[u] += n;
      i++; continue;
    }
    if (unitOf(w)) { const u = unitOf(w); if (u === 'f') rel.d += 14; else if (u === 'w') rel.d += 7; else rel[u] += 1; continue; }
    const mo = monOf(w);
    if (mo >= 0) {
      // Jan 5 [2026]、5 Jan [2026] 在前面那個數字的情況下處理
      m = mo; haveDate = true;
      if (nx && /^\d{1,2}$/.test(nx)) { d = +nx; i++; if (words[i + 1] && /^\d{4}$/.test(words[i + 1])) { Y = +words[i + 1]; i++; } }
      continue;
    }
    if (/^\d{1,2}$/.test(w) && nx && monOf(nx) >= 0) { d = +w; m = monOf(nx); haveDate = true; i++; if (words[i + 1] && /^\d{4}$/.test(words[i + 1])) { Y = +words[i + 1]; i++; } continue; }
    const dw = dayOf(w);
    if (dw >= 0) { dayWant = dw; continue; }
    if (/^\d{4}$/.test(w) && haveDate) { Y = +w; continue; }
    return null;
  }
  if (haveDate && (m < 0 || m > 11 || d < 1 || d > new Date(Date.UTC(Y, m + 1, 0)).getUTCDate())) return null;
  // 給了日期或星期幾、沒有給時間：當天的 00:00:00
  if ((haveDate || dayWant != null) && !haveTime) { H = 0; M = 0; S = 0; frac = 0; }
  let base = Date.UTC(Y, m, d, H, M, S) + frac;
  if (dayWant != null) {
    // 星期幾：這一週（今天就是那一天的話是今天）往後找；next friday 是再下一個、last friday 是前一個
    const cur = new Date(Date.UTC(Y, m, d)).getUTCDay();
    let diff = (dayWant - cur + 7) % 7;
    if (dayOrd > 0) diff += 7 * (dayOrd - (diff ? 1 : 0));
    else if (dayOrd < 0) diff = diff ? diff - 7 : -7;
    base += diff * 86400000;
  }
  // 年、月、日加在當地的日曆上（mktime 會進位：1 月 31 日加一個月是 3 月 3 日）；時、分、秒加在真正的時間上
  if (rel.Y || rel.m || rel.d) {
    const x = new Date(base);
    x.setUTCFullYear(x.getUTCFullYear() + rel.Y, x.getUTCMonth() + rel.m, x.getUTCDate() + rel.d);
    base = x.getTime();
  }
  const t = zone != null ? base - zone * 3600000 : localToUtc(base, tz);
  if (t == null) return null;
  return t + rel.H * 3600000 + rel.M * 60000 + rel.S * 1000;
}

/** date MMDDhhmm[[CC]YY][.ss]（posixtime）：看不懂回傳 null */
function posixTime(str, now, tz) {
  const m = /^(\d{2})(\d{2})(\d{2})(\d{2})((?:\d{2}){0,2})(?:\.(\d{2}))?$/.exec(str);
  if (!m) return null;
  const f = fields(now, tz);
  let Y = f.Y;
  if (m[5].length === 4) Y = +m[5];
  else if (m[5].length === 2) Y = +m[5] + (+m[5] < 69 ? 2000 : 1900);
  const mo = +m[1] - 1, d = +m[2], H = +m[3], M = +m[4], S = m[6] ? +m[6] : 0;
  if (mo > 11 || d < 1 || d > new Date(Date.UTC(Y, mo + 1, 0)).getUTCDate() || H > 23 || M > 59 || S > 60) return null;
  return localToUtc(Date.UTC(Y, mo, d, H, M, S), tz);
}

const LONG = [['date', 'd', 1], ['debug', 'debug', 0], ['file', 'f', 1], ['iso-8601', 'I', 2], ['reference', 'r', 1], ['resolution', 'resolution', 0],
  ['rfc-email', 'R', 0], ['rfc-822', 'R', 0], ['rfc-2822', 'R', 0], ['rfc-3339', 'rfc3339', 1], ['set', 's', 1], ['uct', 'u', 0], ['utc', 'u', 0], ['universal', 'u', 0],
  ['help', 'help', 0], ['version', 'version', 0]];
const SHORT = { d: 1, f: 1, I: 2, r: 1, R: 0, s: 1, u: 0 };
const ISO = ['hours', 'minutes', 'date', 'seconds', 'ns'];
const ISO_FMT = { date: '%Y-%m-%d', hours: '%Y-%m-%dT%H%:z', minutes: '%Y-%m-%dT%H:%M%:z', seconds: '%Y-%m-%dT%H:%M:%S%:z', ns: '%Y-%m-%dT%H:%M:%S,%N%:z' };
const RFC_FMT = { date: '%Y-%m-%d', seconds: '%Y-%m-%d %H:%M:%S%:z', ns: '%Y-%m-%d %H:%M:%S.%N%:z' };

/** XARGMATCH：完整的名稱或不會搞混的開頭；不行就印 invalid / ambiguous argument 與可以用的值 */
function argmatch(opt, val, list) {
  const exact = list.indexOf(val);
  if (exact >= 0) return { v: list[exact] };
  const hit = list.filter((x) => val && x.startsWith(val));
  if (hit.length === 1) return { v: hit[0] };
  return { err: [`date: ${hit.length ? 'ambiguous' : 'invalid'} argument ${q(val)} for ${q(opt)}`, 'Valid arguments are:', ...list.map((x) => `  - ${q(x)}`), TRY] };
}

export function dateCmd(args, ctx) {
  const seq = [], hints = [];
  const out = { push: (...l) => { for (const t of l) seq.push({ t }); } }, err = { push: (...l) => { for (const t of l) seq.push({ t, err: true }); } };
  const done = (code, set = null, info = false) => ({ lines: seq, code, set, info, hints });
  const fail = (lines) => { err.push(...lines); return done(1); };
  let fmt = null, utc = false, dstr = null, setStr = null, file = null, ref = null, resolution = false;
  const ops = [];
  const setFormat = (f) => { if (fmt != null) return false; fmt = f; return true; };
  const take = (o, val) => {
    if (o === 'd') dstr = val;
    else if (o === 'f') file = val;
    else if (o === 'r') ref = val;
    else if (o === 'resolution') resolution = true;
    else if (o === 's') setStr = val;
    else if (o === 'u') utc = true;
    else if (o === 'R') { if (!setFormat('%a, %d %b %Y %H:%M:%S %z')) return ['date: multiple output formats specified']; }
    else if (o === 'I') {
      const r = val == null ? { v: 'date' } : argmatch('--iso-8601', val, ISO);
      if (r.err) return r.err;
      if (!setFormat(ISO_FMT[r.v])) return ['date: multiple output formats specified'];
    } else if (o === 'rfc3339') {
      const r = argmatch('--rfc-3339', val, ISO.slice(2));
      if (r.err) return r.err;
      if (!setFormat(RFC_FMT[r.v])) return ['date: multiple output formats specified'];
    } else if (o === 'debug') hints.push('--debug：真的 date 會把怎麼解讀日期的過程印到 stderr，這裡沒有模擬');
    return null;
  };
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === '--') { ops.push(...args.slice(k + 1)); break; }
    if (a.startsWith('--')) {
      const [name, ...rest] = a.slice(2).split('='), val = rest.length ? rest.join('=') : null;
      const exact = LONG.find((x) => x[0] === name), cands = exact ? [exact] : LONG.filter((x) => x[0].startsWith(name));
      if (!cands.length) return fail([`date: unrecognized option '${a}'`, TRY]);
      const amb = cands.filter((x, i) => !i || x[1] !== cands[0][1] || x[2] !== cands[0][2]);
      if (amb.length > 1) return fail([`date: option '--${name}' is ambiguous; possibilities:${amb.map((x) => ` '--${x[0]}'`).join('')}`, TRY]);
      const [full, id, has] = cands[0];
      if (id === 'help') { out.push(...DATE_HELP); return done(0, null, true); }
      if (id === 'version') { out.push(...DATE_VERSION); return done(0, null, true); }
      let v = val;
      if (has === 0 && val != null) return fail([`date: option '--${full}' doesn't allow an argument`, TRY]);
      if (has === 1 && val == null) { if (k + 1 < args.length) v = args[++k]; else return fail([`date: option '--${full}' requires an argument`, TRY]); }
      const e = take(id, v);
      if (e) return fail(e);
      continue;
    }
    if (a.startsWith('-') && a !== '-') {
      for (let j = 1; j < a.length; j++) {
        const ch = a[j];
        if (!(ch in SHORT)) return fail([`date: invalid option -- '${ch}'`, TRY]);
        let v = null;
        if (SHORT[ch] === 1) {
          if (j + 1 < a.length) v = a.slice(j + 1);
          else if (k + 1 < args.length) v = args[++k];
          else return fail([`date: option requires an argument -- '${ch}'`, TRY]);
          j = a.length;
        } else if (SHORT[ch] === 2) { if (j + 1 < a.length) v = a.slice(j + 1); j = a.length; }
        const e = take(ch, v);
        if (e) return fail(e);
      }
      continue;
    }
    ops.push(a);
  }
  const specified = (dstr != null) + (file != null) + (ref != null) + resolution;
  if (specified > 1) return fail(['date: the options to specify dates for printing are mutually exclusive', TRY]);
  if (setStr != null && specified) return fail(['date: the options to print and set the time may not be used together', TRY]);
  if (ops.length > 1) return fail([`date: extra operand ${q(ops[1])}`, TRY]);
  if (ops.length) {
    if (ops[0].startsWith('+')) { if (fmt != null) return fail(['date: multiple output formats specified']); fmt = ops[0].slice(1); }
    else if (setStr != null || specified) return fail([`date: the argument ${q(ops[0])} lacks a leading '+';`, 'when using an option to specify date(s), any non-option', "argument must be a format string beginning with '+'", TRY]);
  }
  const tz = utc ? { name: 'UTC', off: 0 } : ctx.tz;
  const show = fmt ?? (resolution ? '%s.%N' : '%a %b %e %H:%M:%S %Z %Y');
  const print = (ms) => out.push(...strftime(show, ms, tz).split('\n'));
  if (resolution) { out.push(...strftime(fmt ?? '%s.%N', 0, tz, 1).split('\n')); return done(0); }
  if (ref != null) {
    const t = ctx.fileTime ? ctx.fileTime(ref) : null;
    if (t == null) return fail([`date: ${ref}: No such file or directory`]);
    print(t);
    return done(0);
  }
  if (file != null) {
    const text = ctx.readFile ? ctx.readFile(file) : null;
    if (text == null) return fail([`date: ${file}: No such file or directory`]);
    let ok = true;
    for (const line of text.split('\n').filter((x, i, all) => x !== '' || i < all.length - 1)) {
      const t = parseDate(line, ctx.now, tz);
      if (t == null) { err.push(`date: invalid date ${q(line)}`); ok = false; } else print(t);
    }
    return done(ok ? 0 : 1);
  }
  let when = ctx.now, setting = false;
  if (dstr != null || setStr != null) {
    const str = dstr ?? setStr, t = parseDate(str, ctx.now, tz);
    if (t == null) return fail([`date: invalid date ${q(str)}`]);
    when = t; setting = setStr != null;
  } else if (ops.length && !ops[0].startsWith('+')) {
    const t = posixTime(ops[0], ctx.now, tz);
    if (t == null) return fail([`date: invalid date ${q(ops[0])}`]);
    when = t; setting = true;
  }
  let code = 0, set = null;
  if (setting) {
    if (!ctx.root) { err.push('date: cannot set date: Operation not permitted'); code = 1; }
    else set = when;
  }
  print(when);
  return done(code, set);
}
