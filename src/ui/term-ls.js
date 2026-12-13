// GNU coreutils 9.4 的 ls（src/ls.c），照原始碼：選項照 glibc 的 getopt_long（長選項可以縮寫、選項可以寫在檔名後面）；
// 檔名照 gnulib quotearg 加引號（終端機上預設 shell-escape：'my file.txt'、"it's"、'a'$'\n''b'），同一次列出來的有加引號的話，
// 沒加的前面多一個空白對齊；終端機上排成直的幾欄（calculate_columns），-x 橫的、-m 逗號、-1 一行一個；-l 的欄位寬度、-i / -s / -Z、
// 排序（-t -S -X -v -U、--group-directories-first、-r）、--time-style、--block-size（gnulib human.c）、--dired、--zero。
// 這裡不碰檔案系統：要列的東西由呼叫的地方（ui/term-xfer.js）透過 fsi 給（stat / list / dots）
import { DATE_VERSION, strftime } from './term-date.js';
import { ANCILLARY } from './term-text.js';
import { colorOf, isColored, parseLsColors } from './term-dircolors.js';

const TRY = "Try 'ls --help' for more information.";

// ───────────────────────── 字寬（wcwidth） ─────────────────────────

/** 一個字在終端機上佔幾格：中日韓的全形字、全形標點、emoji 是 2，組合用的符號是 0，控制字元是 -1 */
export function charWidth(cp) {
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return -1;
  if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0x20d0 && cp <= 0x20ff)) return 0;
  if ((cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0x303e) || (cp >= 0x3041 && cp <= 0x33ff) || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0x4e00 && cp <= 0x9fff)
    || (cp >= 0xa000 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60)
    || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1f64f) || (cp >= 0x1f900 && cp <= 0x1f9ff) || (cp >= 0x20000 && cp <= 0x3fffd)) return 2;
  return 1;
}
/** 一串字的顯示寬度（mbsnwidth；印不出來的算 0） */
export const dispWidth = (s) => { let w = 0; for (const ch of String(s)) w += Math.max(0, charWidth(ch.codePointAt(0))); return w; };
const printable = (cp) => charWidth(cp) >= 0 && !(cp >= 0xd800 && cp <= 0xdfff);
const utf8 = (ch) => [...new TextEncoder().encode(ch)];
const bytesOf = (s) => new TextEncoder().encode(String(s)).length;

// ───────────────────────── gnulib quotearg ─────────────────────────

export const QUOTING_STYLES = ['literal', 'shell', 'shell-always', 'shell-escape', 'shell-escape-always', 'c', 'c-maybe', 'escape', 'locale', 'clocale'];
const FORCE = { force: true };
const C_ESC = { '\x07': 'a', '\b': 'b', '\f': 'f', '\n': 'n', '\r': 'r', '\t': 't', '\v': 'v' };
const SPECIAL = new Set([...'!"$&()*;<=>[^`|']);
const COMPAT = /^[%+,\-./0-9:A-Z\]_a-z]$/;

/** quotearg_buffer_restyled：cs 是一個一個字（code point），these 是另外也要加引號的字（Set） */
function restyled(cs, style, these) {
  let qs = style, backslash = false, elide = false, qstr = '', out = '';
  switch (style) {
    case 'c-maybe': qs = 'c'; elide = true; // falls through
    case 'c': if (!elide) out += '"'; backslash = true; qstr = '"'; break;
    case 'escape': backslash = true; break;
    case 'locale': case 'clocale': out += '‘'; backslash = true; qstr = '’'; break; // UTF-8 的語系：gettext_quote 給 ‘ ’
    case 'shell-escape': backslash = true; elide = true; qs = 'shell-always'; break;
    case 'shell': elide = true; qs = 'shell-always'; break;
    case 'shell-escape-always': backslash = true; qs = 'shell-always'; out += "'"; qstr = "'"; break;
    case 'shell-always': out += "'"; qstr = "'"; break;
    default: break; // literal
  }
  if (qs === 'shell-always' && elide) qstr = "'";
  let pending = false, encSingle = false, allCompat = true;
  try {
    for (let i = 0; i < cs.length; i++) {
      let ch = cs[i], isRight = false, escaping = false, compat = false, mode = 'check';
      const startEsc = () => { if (elide) throw FORCE; escaping = true; if (qs === 'shell-always' && !pending) { out += "'$'"; pending = true; } out += '\\'; };
      const endEsc = () => { if (pending && !escaping) { out += "''"; pending = false; } };
      if (backslash && qs !== 'shell-always' && qstr && ch === qstr) { if (elide) throw FORCE; isRight = true; }
      if (ch === '?') { if (qs === 'shell-always' && elide) throw FORCE; }
      else if (C_ESC[ch]) {
        if ('\n\r\t'.includes(ch) && qs === 'shell-always' && elide) throw FORCE;
        if (backslash) { ch = C_ESC[ch]; mode = 'escape'; }
      } else if (ch === '\\') {
        if (qs === 'shell-always') { if (elide) throw FORCE; mode = 'store'; } else if (backslash && elide && qstr) mode = 'store'; else if (backslash) mode = 'escape';
      } else if (ch === '{' || ch === '}' || ch === '#' || ch === '~' || ch === ' ' || SPECIAL.has(ch)) {
        // { } 只有自己一個字的時候、# ~ 只有在開頭的時候才特別
        const lone = (ch === '{' || ch === '}') ? cs.length === 1 : true, first = (ch === '{' || ch === '}' || ch === '#' || ch === '~') ? i === 0 : true;
        if (lone && first) {
          if (!SPECIAL.has(ch)) compat = true;
          if (qs === 'shell-always' && elide) throw FORCE;
        }
      } else if (ch === "'") {
        encSingle = true; compat = true;
        if (qs === 'shell-always') { if (elide) throw FORCE; out += "'\\'"; pending = false; }
      } else if (COMPAT.test(ch)) compat = true;
      else {
        const cp = ch.codePointAt(0), ok = printable(cp);
        compat = ok;
        if (cp > 0x7f || (backslash && !ok)) {
          if (backslash && !ok) {
            const bs = utf8(ch);
            for (let b = 0; b < bs.length; b++) {
              startEsc();
              out += `${bs[b] >> 6}${(bs[b] >> 3) & 7}`;
              if (b === bs.length - 1) { ch = String(bs[b] & 7); break; }
              endEsc();
              out += String(bs[b] & 7);
            }
          } else if (isRight) { out += '\\'; isRight = false; }
          mode = 'store';
        }
      }
      if (mode === 'check') mode = !(((backslash && qs !== 'shell-always') || elide) && these && these.has(ch)) && !isRight ? 'store' : 'escape';
      if (mode === 'escape') startEsc();
      endEsc();
      out += ch;
      if (!compat) allCompat = false;
    }
    if (out === '' && qs === 'shell-always' && elide) throw FORCE;
    // 有單引號、其他的字又都很單純：改用 "…"（"it's" 比 'it'\''s' 好讀）
    if (qs === 'shell-always' && !elide && encSingle && allCompat) return restyled(cs, 'c', these);
    if (qstr && !elide) out += qstr;
    return out;
  } catch (e) {
    if (e !== FORCE) throw e;
    // 不加外面的引號不行：shell → shell-always、shell-escape → shell-escape-always、c-maybe → c
    return restyled(cs, qs === 'shell-always' ? (backslash ? 'shell-escape-always' : 'shell-always') : qs, null);
  }
}
/** gnulib 的 quotearg_buffer（style 是 QUOTING_STYLES 之一） */
export const quotearg = (s, style, these = null) => restyled([...String(s)], style, these);
/** quote()：locale 的樣式（UTF-8 是 ‘…’） */
export const quote = (s) => quotearg(s, 'locale');
/** quoteaf()：錯誤訊息裡的檔名（shell-escape-always：'a b'、"it's"） */
export const quoteaf = (s) => quotearg(s, 'shell-escape-always');

// ───────────────────────── gnulib human.c ─────────────────────────

export const HUMAN = { ceiling: 0, round: 1, floor: 2, group: 4, suppress0: 8, autoscale: 16, base1024: 32, space: 64, SI: 128, B: 256 };
const adjust = (inexact, v) => { if (inexact !== HUMAN.round) { const u = Math.trunc(v); return u + (inexact === HUMAN.ceiling && u !== v ? 1 : 0); } return v; };
const fix0 = (v) => { const r = Math.round(v); return Math.abs(v - Math.trunc(v)) === 0.5 && r % 2 ? r - 1 : r; }; // %.0f：剛好一半的話取偶數

/** human_readable：n 是 from 位元組為單位的數，換成 to 位元組為單位（autoscale 的話自己挑 K / M / G） */
export function humanReadable(n, opts, from, to) {
  const inexact = opts & 3, base = opts & HUMAN.base1024 ? 1024 : 1000, expMax = 10;
  let amt, tenths, rounding, exponent = -1, str = null;
  if (to <= from) { if (from % to === 0) { amt = n * (from / to); if (Number.isSafeInteger(amt)) { tenths = 0; rounding = 0; } else amt = null; } }
  else if (from !== 0 && to % from === 0) {
    const div = to / from, r10 = (n % div) * 10, r2 = (r10 % div) * 2;
    amt = Math.floor(n / div); tenths = Math.floor(r10 / div); rounding = r2 < div ? (r2 > 0 ? 1 : 0) : 2 + (div < r2 ? 1 : 0);
  }
  if (amt == null) {
    // 整數算不剛好：用浮點數
    let damt = n * (from / to);
    if (!(opts & HUMAN.autoscale)) str = String(fix0(adjust(inexact, damt)));
    else {
      let e = 1;
      exponent = 0;
      do { e *= base; exponent++; } while (e * base <= damt && exponent < expMax);
      damt /= e;
      str = adjust(inexact, damt).toFixed(1);
      if (1 + 2 + (opts & HUMAN.base1024 ? 0 : 1) < str.length || ((opts & HUMAN.suppress0) && str.endsWith('0'))) str = String(fix0(adjust(inexact, damt * 10) / 10));
    }
  } else {
    let frac = '';
    if (opts & HUMAN.autoscale) {
      exponent = 0;
      if (base <= amt) {
        do {
          const r10 = (amt % base) * 10 + tenths, r2 = (r10 % base) * 2 + (rounding >> 1);
          amt = Math.floor(amt / base); tenths = Math.floor(r10 / base);
          rounding = r2 < base ? ((r2 + rounding) !== 0 ? 1 : 0) : 2 + (base < r2 + rounding ? 1 : 0);
          exponent++;
        } while (base <= amt && exponent < expMax);
        if (amt < 10) {
          if (inexact === HUMAN.round ? 2 < rounding + (tenths & 1) : inexact === HUMAN.ceiling && 0 < rounding) { tenths++; rounding = 0; if (tenths === 10) { amt++; tenths = 0; } }
          if (amt < 10 && (tenths || !(opts & HUMAN.suppress0))) { frac = '.' + tenths; tenths = rounding = 0; }
        }
      }
    }
    if (inexact === HUMAN.round ? 5 < tenths + (0 < rounding + (amt & 1) ? 1 : 0) : inexact === HUMAN.ceiling && 0 < tenths + rounding) {
      amt++;
      if ((opts & HUMAN.autoscale) && amt === base && exponent < expMax) { exponent++; if (!(opts & HUMAN.suppress0)) frac = '.0'; amt = 1; }
    }
    str = String(amt) + frac;
  }
  let suf = '';
  if (opts & HUMAN.SI) {
    if (exponent < 0) { exponent = 0; for (let power = 1; power < to; power *= base) if (++exponent === expMax) break; }
    if ((exponent || (opts & HUMAN.B)) && (opts & HUMAN.space)) suf += ' ';
    if (exponent) suf += !(opts & HUMAN.base1024) && exponent === 1 ? 'k' : ' KMGTPEZYRQ'[exponent];
    if (opts & HUMAN.B) { if ((opts & HUMAN.base1024) && exponent) suf += 'i'; suf += 'B'; }
  }
  return str + suf;
}

// ───────────────────────── gnulib xstrtol ─────────────────────────

const UMAX = (1n << 64n) - 1n;
/**
 * xstrtoumax（base 0：0x 是十六進位、0 開頭是八進位）：回傳 { err（'ok' / 'invalid' / 'overflow' / 'suffix'）, val（BigInt） }。
 * suffixes 是可以接的單位字母（'' 是不能接；字串裡有 '0' 的話 KB 是 1000、KiB 是 1024）
 */
export function xstrtoumax(s, suffixes) {
  const t = String(s);
  let k = 0;
  while (k < t.length && /\s/.test(t[k])) k++;
  if (t[k] === '-') return { err: 'invalid', val: 0n };
  let j = k;
  if (t[j] === '+') j++;
  let base = 10;
  if (t[j] === '0' && /[xX]/.test(t[j + 1] || '') && /[0-9a-fA-F]/.test(t[j + 2] || '')) { base = 16; j += 2; } else if (t[j] === '0') base = 8;
  const digit = base === 16 ? /[0-9a-fA-F]/ : base === 8 ? /[0-7]/ : /[0-9]/;
  const st = j;
  let v = 0n, over = false;
  while (j < t.length && digit.test(t[j])) { v = v * BigInt(base) + BigInt(parseInt(t[j], 16)); if (v > UMAX) over = true; j++; }
  let err = 'ok';
  if (j === st) {
    // 沒有數字：strtol 停在字串的最開頭，那個字是單位的話當成 1（--block-size=M）
    if (suffixes && t.length && suffixes.includes(t[0])) { v = 1n; j = 0; } else return { err: 'invalid', val: 0n };
  } else if (over) { err = 'overflow'; v = UMAX; }
  if (j >= t.length) return { err, val: v };
  if (!suffixes.includes(t[j])) return { err: 'suffix', val: v };
  let b = 1024n, n = 1;
  if ('EGgkKMmPQRTtYZ'.includes(t[j]) && suffixes.includes('0')) {
    if (t[j + 1] === 'i' && t[j + 2] === 'B') n += 2;
    else if (t[j + 1] === 'B' || t[j + 1] === 'D') { b = 1000n; n++; }
  }
  const pow = { E: 6, G: 3, g: 3, k: 1, K: 1, M: 2, m: 2, P: 5, Q: 10, R: 9, T: 4, t: 4, Y: 8, Z: 7 }[t[j]];
  const scale = t[j] === 'b' ? 512n : t[j] === 'B' ? 1024n : t[j] === 'c' ? 1n : t[j] === 'w' ? 2n : pow != null ? b ** BigInt(pow) : null;
  if (scale == null) return { err: 'suffix', val: v };
  v *= scale;
  if (v > UMAX) { v = UMAX; err = 'overflow'; }
  if (j + n < t.length) return { err: 'suffix', val: v };
  return { err, val: v };
}
const PTRDIFF_MAX = (1n << 63n) - 1n;
/** decode_line_length：-w / COLUMNS 的值，不合法是 -1，0 是沒有限制（太大的也當成 0） */
function lineLength(s) {
  const r = xstrtoumax(s, '');
  if (r.err === 'ok') return r.val <= PTRDIFF_MAX ? Number(r.val) : 0;
  return r.err === 'overflow' ? 0 : -1;
}

// ───────────────────────── gnulib filevercmp（-v） ─────────────────────────

const isAlpha = (c) => /[A-Za-z]/.test(c), isDigitC = (c) => c >= '0' && c <= '9', isAlnum = (c) => isAlpha(c) || isDigitC(c);
function prefixLen(s) {
  let prefix = 0;
  for (let i = 0; ;) {
    if (i === s.length) return prefix;
    i++;
    prefix = i;
    while (i + 1 < s.length && s[i] === '.' && (isAlpha(s[i + 1]) || s[i + 1] === '~')) for (i += 2; i < s.length && (isAlnum(s[i]) || s[i] === '~'); i++);
  }
}
const order = (s, pos, len) => { if (pos === len) return -1; const c = s[pos]; if (isDigitC(c)) return 0; if (isAlpha(c)) return c.charCodeAt(0); if (c === '~') return -2; return s.charCodeAt(pos) + 256; };
function verrevcmp(a, al, b, bl) {
  let i = 0, j = 0;
  while (i < al || j < bl) {
    let first = 0;
    while ((i < al && !isDigitC(a[i])) || (j < bl && !isDigitC(b[j]))) { const x = order(a, i, al), y = order(b, j, bl); if (x !== y) return x - y; i++; j++; }
    while (i < al && a[i] === '0') i++;
    while (j < bl && b[j] === '0') j++;
    while (i < al && j < bl && isDigitC(a[i]) && isDigitC(b[j])) { if (!first) first = a.charCodeAt(i) - b.charCodeAt(j); i++; j++; }
    if (i < al && isDigitC(a[i])) return 1;
    if (j < bl && isDigitC(b[j])) return -1;
    if (first) return first;
  }
  return 0;
}
/** filevercmp：. 最前、再來 ..、再來其他 . 開頭的；file-1.10 排在 file-1.9 後面 */
export function filevercmp(a0, b0) {
  // 照位元組比（UTF-8）：多位元組的字當成一個一個 0x80 以上的字元
  const a = String.fromCharCode(...new TextEncoder().encode(a0)), b = String.fromCharCode(...new TextEncoder().encode(b0));
  if (!a.length) return b.length ? -1 : 0;
  if (!b.length) return 1;
  if (a[0] === '.') {
    if (b[0] !== '.') return -1;
    const ad = a.length === 1, bd = b.length === 1;
    if (ad) return bd ? 0 : -1;
    if (bd) return 1;
    const add = a[1] === '.' && a.length === 2, bdd = b[1] === '.' && b.length === 2;
    if (add) return bdd ? 0 : -1;
    if (bdd) return 1;
  } else if (b[0] === '.') return 1;
  const ap = prefixLen(a), bp = prefixLen(b), one = ap === a.length && bp === b.length;
  const r = verrevcmp(a, ap, b, bp);
  return r || one ? r : verrevcmp(a, a.length, b, b.length);
}
/** C.UTF-8 的 strcoll：照 code point 比（就是 UTF-8 位元組的順序） */
export function strcoll(a, b) {
  const x = [...a], y = [...b];
  for (let k = 0; k < Math.min(x.length, y.length); k++) { const d = x[k].codePointAt(0) - y[k].codePointAt(0); if (d) return d; }
  return x.length - y.length;
}

// ───────────────────────── 選項 ─────────────────────────

const LONG = [['all', 0, 'a'], ['escape', 0, 'b'], ['directory', 0, 'd'], ['dired', 0, 'D'], ['full-time', 0, 'full-time'], ['group-directories-first', 0, 'gdf'],
  ['human-readable', 0, 'h'], ['inode', 0, 'i'], ['kibibytes', 0, 'k'], ['numeric-uid-gid', 0, 'n'], ['no-group', 0, 'G'], ['hide-control-chars', 0, 'q'],
  ['reverse', 0, 'r'], ['size', 0, 's'], ['width', 1, 'w'], ['almost-all', 0, 'A'], ['ignore-backups', 0, 'B'], ['classify', 2, 'F'], ['file-type', 0, 'file-type'],
  ['si', 0, 'si'], ['dereference-command-line', 0, 'H'], ['dereference-command-line-symlink-to-dir', 0, 'dcl-dir'], ['hide', 1, 'hide'], ['ignore', 1, 'I'],
  ['indicator-style', 1, 'indicator-style'], ['dereference', 0, 'L'], ['literal', 0, 'N'], ['quote-name', 0, 'Q'], ['quoting-style', 1, 'quoting-style'],
  ['recursive', 0, 'R'], ['format', 1, 'format'], ['show-control-chars', 0, 'show-control-chars'], ['sort', 1, 'sort'], ['tabsize', 1, 'T'], ['time', 1, 'time'],
  ['time-style', 1, 'time-style'], ['zero', 0, 'zero'], ['color', 2, 'color'], ['hyperlink', 2, 'hyperlink'], ['block-size', 1, 'block-size'], ['context', 0, 'Z'],
  ['author', 0, 'author'], ['help', 0, 'help'], ['version', 0, 'version']];
const SHORT_ARG = new Set(['w', 'I', 'T']), SHORT = new Set([...'abcdfghiklmnopqrstuvwxABCDFGHILNQRSTUXZ1']);
// argmatch 的表：[字, 值]（同一個值的寫在一起，Valid arguments 印在同一行）
const FORMAT_ARGS = [['verbose', 'long'], ['long', 'long'], ['commas', 'commas'], ['horizontal', 'horizontal'], ['across', 'horizontal'], ['vertical', 'many'], ['single-column', 'one']];
const SORT_ARGS = [['none', 'none'], ['time', 'time'], ['size', 'size'], ['extension', 'extension'], ['version', 'version'], ['width', 'width']];
const TIME_ARGS = [['atime', 'atime'], ['access', 'atime'], ['use', 'atime'], ['ctime', 'ctime'], ['status', 'ctime'], ['mtime', 'mtime'], ['modification', 'mtime'], ['birth', 'btime'], ['creation', 'btime']];
const WHEN_ARGS = [['always', 'always'], ['yes', 'always'], ['force', 'always'], ['never', 'never'], ['no', 'never'], ['none', 'never'], ['auto', 'tty'], ['tty', 'tty'], ['if-tty', 'tty']];
const INDICATOR_ARGS = [['none', 'none'], ['slash', 'slash'], ['file-type', 'file-type'], ['classify', 'classify']];
const QUOTING_ARGS = QUOTING_STYLES.map((s) => [s, s]);
const BLOCK_ARGS = [['human-readable', HUMAN.autoscale + HUMAN.SI + HUMAN.base1024], ['si', HUMAN.autoscale + HUMAN.SI]];
const TIME_STYLES = ['full-iso', 'long-iso', 'iso', 'locale'];

/** gnulib argmatch：完全一樣的優先；不然看開頭，開頭符合的都是同一個值才算。回傳索引、-1（沒有）或 -2（不只一個） */
function argmatch(w, table) {
  let hit = -1, amb = false;
  for (let i = 0; i < table.length; i++) {
    if (!table[i][0].startsWith(w)) continue;
    if (table[i][0].length === w.length) return i;
    if (hit === -1) hit = i; else if (table[hit][1] !== table[i][1]) amb = true;
  }
  return amb ? -2 : hit;
}
const invalidArg = (ctx, w, r) => `ls: ${r === -1 ? 'invalid' : 'ambiguous'} argument ${quote(w)} for ${quote(ctx)}`;
/** argmatch_valid：同一個值的寫在同一行 */
function validArgs(table) {
  const out = ['Valid arguments are:'];
  table.forEach(([w, v], i) => { if (i === 0 || table[i - 1][1] !== v) out.push(`  - ${quote(w)}`); else out[out.length - 1] += `, ${quote(w)}`; });
  return out;
}

export const LS_HELP = [
  'Usage: ls [OPTION]... [FILE]...',
  'List information about the FILEs (the current directory by default).',
  'Sort entries alphabetically if none of -cftuvSUX nor --sort is specified.',
  '',
  'Mandatory arguments to long options are mandatory for short options too.',
  '  -a, --all                  do not ignore entries starting with .',
  '  -A, --almost-all           do not list implied . and ..',
  '      --author               with -l, print the author of each file',
  '  -b, --escape               print C-style escapes for nongraphic characters',
  '      --block-size=SIZE      with -l, scale sizes by SIZE when printing them;',
  "                             e.g., '--block-size=M'; see SIZE format below",
  '',
  '  -B, --ignore-backups       do not list implied entries ending with ~',
  '  -c                         with -lt: sort by, and show, ctime (time of last',
  '                             change of file status information);',
  '                             with -l: show ctime and sort by name;',
  '                             otherwise: sort by ctime, newest first',
  '',
  '  -C                         list entries by columns',
  '      --color[=WHEN]         color the output WHEN; more info below',
  '  -d, --directory            list directories themselves, not their contents',
  "  -D, --dired                generate output designed for Emacs' dired mode",
  '  -f                         list all entries in directory order',
  '  -F, --classify[=WHEN]      append indicator (one of */=>@|) to entries WHEN',
  "      --file-type            likewise, except do not append '*'",
  '      --format=WORD          across -x, commas -m, horizontal -x, long -l,',
  '                             single-column -1, verbose -l, vertical -C',
  '',
  '      --full-time            like -l --time-style=full-iso',
  '  -g                         like -l, but do not list owner',
  '      --group-directories-first',
  '                             group directories before files;',
  '                             can be augmented with a --sort option, but any',
  '                             use of --sort=none (-U) disables grouping',
  '',
  "  -G, --no-group             in a long listing, don't print group names",
  '  -h, --human-readable       with -l and -s, print sizes like 1K 234M 2G etc.',
  '      --si                   likewise, but use powers of 1000 not 1024',
  '  -H, --dereference-command-line',
  '                             follow symbolic links listed on the command line',
  '      --dereference-command-line-symlink-to-dir',
  '                             follow each command line symbolic link',
  '                             that points to a directory',
  '',
  '      --hide=PATTERN         do not list implied entries matching shell PATTERN',
  '                             (overridden by -a or -A)',
  '',
  '      --hyperlink[=WHEN]     hyperlink file names WHEN',
  '      --indicator-style=WORD',
  '                             append indicator with style WORD to entry names:',
  '                             none (default), slash (-p),',
  '                             file-type (--file-type), classify (-F)',
  '',
  '  -i, --inode                print the index number of each file',
  '  -I, --ignore=PATTERN       do not list implied entries matching shell PATTERN',
  '  -k, --kibibytes            default to 1024-byte blocks for file system usage;',
  '                             used only with -s and per directory totals',
  '',
  '  -l                         use a long listing format',
  '  -L, --dereference          when showing file information for a symbolic',
  '                             link, show information for the file the link',
  '                             references rather than for the link itself',
  '',
  '  -m                         fill width with a comma separated list of entries',
  '  -n, --numeric-uid-gid      like -l, but list numeric user and group IDs',
  '  -N, --literal              print entry names without quoting',
  '  -o                         like -l, but do not list group information',
  '  -p, --indicator-style=slash',
  '                             append / indicator to directories',
  '  -q, --hide-control-chars   print ? instead of nongraphic characters',
  '      --show-control-chars   show nongraphic characters as-is (the default,',
  "                             unless program is 'ls' and output is a terminal)",
  '',
  '  -Q, --quote-name           enclose entry names in double quotes',
  '      --quoting-style=WORD   use quoting style WORD for entry names:',
  '                             literal, locale, shell, shell-always,',
  '                             shell-escape, shell-escape-always, c, escape',
  '                             (overrides QUOTING_STYLE environment variable)',
  '',
  '  -r, --reverse              reverse order while sorting',
  '  -R, --recursive            list subdirectories recursively',
  '  -s, --size                 print the allocated size of each file, in blocks',
  '  -S                         sort by file size, largest first',
  '      --sort=WORD            sort by WORD instead of name: none (-U), size (-S),',
  '                             time (-t), version (-v), extension (-X), width',
  '',
  '      --time=WORD            select which timestamp used to display or sort;',
  '                               access time (-u): atime, access, use;',
  '                               metadata change time (-c): ctime, status;',
  '                               modified time (default): mtime, modification;',
  '                               birth time: birth, creation;',
  '                             with -l, WORD determines which time to show;',
  '                             with --sort=time, sort by WORD (newest first)',
  '',
  '      --time-style=TIME_STYLE',
  '                             time/date format with -l; see TIME_STYLE below',
  '  -t                         sort by time, newest first; see --time',
  '  -T, --tabsize=COLS         assume tab stops at each COLS instead of 8',
  '  -u                         with -lt: sort by, and show, access time;',
  '                             with -l: show access time and sort by name;',
  '                             otherwise: sort by access time, newest first',
  '',
  '  -U                         do not sort; list entries in directory order',
  '  -v                         natural sort of (version) numbers within text',
  '  -w, --width=COLS           set output width to COLS.  0 means no limit',
  '  -x                         list entries by lines instead of by columns',
  '  -X                         sort alphabetically by entry extension',
  '  -Z, --context              print any security context of each file',
  '      --zero                 end each output line with NUL, not newline',
  '  -1                         list one file per line',
  '      --help        display this help and exit',
  '      --version     output version information and exit',
  '',
  'The SIZE argument is an integer and optional unit (example: 10K is 10*1024).',
  'Units are K,M,G,T,P,E,Z,Y,R,Q (powers of 1024) or KB,MB,... (powers of 1000).',
  'Binary prefixes can be used, too: KiB=K, MiB=M, and so on.',
  '',
  'The TIME_STYLE argument can be full-iso, long-iso, iso, locale, or +FORMAT.',
  'FORMAT is interpreted like in date(1).  If FORMAT is FORMAT1<newline>FORMAT2,',
  'then FORMAT1 applies to non-recent files and FORMAT2 to recent files.',
  "TIME_STYLE prefixed with 'posix-' takes effect only outside the POSIX locale.",
  'Also the TIME_STYLE environment variable sets the default style to use.',
  '',
  "The WHEN argument defaults to 'always' and can also be 'auto' or 'never'.",
  '',
  'Using color to distinguish file types is disabled both by default and',
  'with --color=never.  With --color=auto, ls emits color codes only when',
  'standard output is connected to a terminal.  The LS_COLORS environment',
  'variable can change the settings.  Use the dircolors(1) command to set it.',
  '',
  'Exit status:',
  ' 0  if OK,',
  ' 1  if minor problems (e.g., cannot access subdirectory),',
  ' 2  if serious trouble (e.g., cannot access command-line argument).',
  ...ANCILLARY('ls'),
];
export const LS_VERSION = ['ls (GNU coreutils) 9.4', ...DATE_VERSION.slice(1, 6), 'Written by Richard M. Stallman and David MacKenzie.'];

/** gnulib hard_locale：語系是 C 或 POSIX 以外的（C.UTF-8 也算） */
const hardLocale = (env) => { const l = env.LC_ALL || env.LC_TIME || env.LANG || 'C'; return !(l === 'C' || l === 'POSIX'); };

/**
 * 解析參數（decode_switches）。ctx = { tty, cols（終端機的寬度；0 是量不出來）, env }。
 * 回傳 { o（設定）, ops（檔名）, out（--help / --version 印的）, err（錯誤訊息）, code（有的話就結束了） }
 */
export function lsParse(args, ctx = {}) {
  const env = ctx.env || {}, tty = !!ctx.tty, r = { ops: [], out: [], err: [], code: null, o: null };
  const stop = (lines, code) => { r.err.push(...lines); r.code = code; return r; };
  const st = { ignore: 'default', dirs: false, timeType: 'mtime', format: null, color: false, hyperlink: false, indicator: 'none', owner: true, group: true, author: false,
    numeric: false, inode: false, blocks: false, kib: false, hideCtrl: null, reverse: false, sort: null, width: -1, tab: -1, qs: null, recursive: false, dirsFirst: false,
    timeStyle: null, zero: false, dired: false, scontext: false, ignorePats: [], hidePats: [], humanOpts: 0, outBlock: 0, fileHumanOpts: 0, fileOutBlock: 1 };
  /** 套用一個選項；回傳 null 或結束的結果 */
  const apply = (c, v, name) => {
    const xarg = (table, what) => { const i = argmatch(v, table); if (i < 0) return { e: stop([invalidArg(what, v, i), ...validArgs(table), TRY], 1) }; return { v: table[i][1] }; };
    let m;
    switch (c) {
      case 'a': st.ignore = 'minimal'; break;
      case 'b': st.qs = 'escape'; break;
      case 'c': st.timeType = 'ctime'; break;
      case 'd': st.dirs = true; break;
      case 'f': st.ignore = 'minimal'; st.sort = 'none'; if (st.format === 'long') st.format = null; st.color = false; st.hyperlink = false; st.blocks = false; break;
      case 'file-type': st.indicator = 'file-type'; break;
      case 'g': st.format = 'long'; st.owner = false; break;
      case 'h': st.humanOpts = st.fileHumanOpts = HUMAN.autoscale | HUMAN.SI | HUMAN.base1024; st.outBlock = st.fileOutBlock = 1; break;
      case 'i': st.inode = true; break;
      case 'k': st.kib = true; break;
      case 'l': st.format = 'long'; break;
      case 'm': st.format = 'commas'; break;
      case 'n': st.numeric = true; st.format = 'long'; break;
      case 'o': st.format = 'long'; st.group = false; break;
      case 'p': st.indicator = 'slash'; break;
      case 'q': st.hideCtrl = true; break;
      case 'r': st.reverse = true; break;
      case 's': st.blocks = true; break;
      case 't': st.sort = 'time'; break;
      case 'u': st.timeType = 'atime'; break;
      case 'v': st.sort = 'version'; break;
      case 'w': st.width = lineLength(v); if (st.width < 0) return stop([`ls: invalid line width: ${quote(v)}`], 2); break;
      case 'x': st.format = 'horizontal'; break;
      case 'A': st.ignore = 'dotdot'; break;
      case 'B': st.ignorePats.push('*~', '.*~'); break;
      case 'C': st.format = 'many'; break;
      case 'D': st.dired = true; break;
      case 'F': { let w = 'always'; if (v != null) { if ((m = xarg(WHEN_ARGS, '--classify')).e) return m.e; w = m.v; } if (w === 'always' || (w === 'tty' && tty)) st.indicator = 'classify'; break; }
      case 'G': st.group = false; break;
      case 'H': case 'dcl-dir': case 'L': break; // 這裡沒有符號連結：跟不跟著都一樣
      case 'I': st.ignorePats.push(v); break;
      case 'N': st.qs = 'literal'; break;
      case 'Q': st.qs = 'c'; break;
      case 'R': st.recursive = true; break;
      case 'S': st.sort = 'size'; break;
      case 'T': {
        const x = xstrtoumax(v, '');
        if (x.err !== 'ok' || x.val > PTRDIFF_MAX) return stop([`ls: invalid tab size: ${quote(v)}${x.err === 'overflow' || x.val > PTRDIFF_MAX ? ': Value too large for defined data type' : ''}`], 2);
        st.tab = Number(x.val);
        break;
      }
      case 'U': st.sort = 'none'; break;
      case 'X': st.sort = 'extension'; break;
      case '1': if (st.format !== 'long') st.format = 'one'; break;
      case 'author': st.author = true; break;
      case 'hide': st.hidePats.push(v); break;
      case 'sort': if ((m = xarg(SORT_ARGS, '--sort')).e) return m.e; st.sort = m.v; break;
      case 'gdf': st.dirsFirst = true; break;
      case 'time': if ((m = xarg(TIME_ARGS, '--time')).e) return m.e; st.timeType = m.v; break;
      case 'format': if ((m = xarg(FORMAT_ARGS, '--format')).e) return m.e; st.format = m.v; break;
      case 'full-time': st.format = 'long'; st.timeStyle = 'full-iso'; break;
      case 'color': { let w = 'always'; if (v != null) { if ((m = xarg(WHEN_ARGS, '--color')).e) return m.e; w = m.v; } st.color = w === 'always' || (w === 'tty' && tty); break; }
      case 'hyperlink': { let w = 'always'; if (v != null) { if ((m = xarg(WHEN_ARGS, '--hyperlink')).e) return m.e; w = m.v; } st.hyperlink = w === 'always' || (w === 'tty' && tty); break; }
      case 'indicator-style': if ((m = xarg(INDICATOR_ARGS, '--indicator-style')).e) return m.e; st.indicator = m.v; break;
      case 'quoting-style': if ((m = xarg(QUOTING_ARGS, '--quoting-style')).e) return m.e; st.qs = m.v; break;
      case 'time-style': st.timeStyle = v; break;
      case 'show-control-chars': st.hideCtrl = false; break;
      case 'block-size': {
        const h = humanOptions(v);
        if (h.err) return stop([h.err === 'suffix' ? `ls: invalid suffix in --${name} argument ${quote(v)}` : h.err === 'overflow' ? `ls: --${name} argument ${quote(v)} too large` : `ls: invalid --${name} argument ${quote(v)}`], 2);
        st.humanOpts = st.fileHumanOpts = h.opts; st.outBlock = st.fileOutBlock = h.size;
        break;
      }
      case 'si': st.humanOpts = st.fileHumanOpts = HUMAN.autoscale | HUMAN.SI; st.outBlock = st.fileOutBlock = 1; break;
      case 'Z': st.scontext = true; break;
      case 'zero': st.zero = true; st.hideCtrl = false; if (st.format !== 'long') st.format = 'one'; st.color = false; st.qs = 'literal'; break;
      case 'help': r.out = LS_HELP; r.code = 0; return r;
      case 'version': r.out = LS_VERSION; r.code = 0; return r;
      default: break;
    }
    return null;
  };
  // glibc getopt_long：選項和檔名可以交錯（-- 之後都是檔名）
  for (let k = 0; k < args.length; k++) {
    const x = args[k];
    if (x === '--') { r.ops.push(...args.slice(k + 1)); break; }
    if (x === '-' || x[0] !== '-') { r.ops.push(x); continue; }
    if (x.startsWith('--')) {
      const eq = x.indexOf('='), name = x.slice(2, eq < 0 ? undefined : eq), val = eq < 0 ? null : x.slice(eq + 1);
      const exact = LONG.find((l) => l[0] === name), hits = exact ? [exact] : LONG.filter((l) => l[0].startsWith(name));
      if (!hits.length) return stop([`ls: unrecognized option '${x}'`, TRY], 2);
      if (hits.length > 1) return stop([`ls: option '${x}' is ambiguous; possibilities:${hits.map((l) => ` '--${l[0]}'`).join('')}`, TRY], 2);
      const [L, has, code] = hits[0];
      let v = val;
      if (has === 1) { if (v == null) { if (k + 1 >= args.length) return stop([`ls: option '--${L}' requires an argument`, TRY], 2); v = args[++k]; } } else if (has === 0 && v != null) return stop([`ls: option '--${L}' doesn't allow an argument`, TRY], 2);
      const e = apply(code, v, L);
      if (e) return e;
      continue;
    }
    for (let i = 1; i < x.length; i++) {
      const ch = x[i];
      if (!SHORT.has(ch)) return stop([`ls: invalid option -- '${ch}'`, TRY], 2);
      if (SHORT_ARG.has(ch)) {
        let v = x.slice(i + 1);
        if (!v) { if (k + 1 >= args.length) return stop([`ls: option requires an argument -- '${ch}'`, TRY], 2); v = args[++k]; }
        const e = apply(ch, v, ch);
        if (e) return e;
        break;
      }
      const e = apply(ch, null, ch);
      if (e) return e;
    }
  }
  // decode_switches 後面的部分：格式、寬度、tab、引號、排序、時間的樣式
  const o = { ...st, tty };
  o.format = st.format || (tty ? 'many' : 'one');
  let len = st.width;
  if (o.format === 'many' || o.format === 'horizontal' || o.format === 'commas' || st.color) {
    if (len < 0 && tty && ctx.cols > 0) len = ctx.cols;
    if (len < 0 && env.COLUMNS) { len = lineLength(env.COLUMNS); if (len < 0) r.err.push(`ls: ignoring invalid width in environment variable COLUMNS: ${quote(env.COLUMNS)}`); }
  }
  o.lineLength = len < 0 ? 80 : len;
  o.maxIdx = Math.floor(o.lineLength / 3) + (o.lineLength % 3 !== 0 ? 1 : 0);
  o.tabsize = 0;
  if (o.format === 'many' || o.format === 'horizontal' || o.format === 'commas') {
    if (st.tab >= 0) o.tabsize = st.tab;
    else {
      o.tabsize = 8;
      if (env.TABSIZE != null) { const x = xstrtoumax(env.TABSIZE, ''); if (x.err === 'ok' && x.val <= UMAX) o.tabsize = Number(x.val); else r.err.push(`ls: ignoring invalid tab size in environment variable TABSIZE: ${quote(env.TABSIZE)}`); }
    }
  }
  o.qmark = st.hideCtrl == null ? tty : st.hideCtrl;
  let qs = st.qs;
  if (qs == null && env.QUOTING_STYLE != null) {
    const i = argmatch(env.QUOTING_STYLE, QUOTING_ARGS);
    if (i < 0) r.err.push(`ls: ignoring invalid value of environment variable QUOTING_STYLE: ${quote(env.QUOTING_STYLE)}`); else qs = QUOTING_ARGS[i][1];
  }
  if (qs == null) qs = tty ? 'shell-escape' : 'literal';
  o.qs = qs;
  o.align = (o.format === 'long' || ((o.format === 'many' || o.format === 'horizontal') && o.lineLength > 0)) && ['shell', 'shell-escape', 'c-maybe'].includes(qs);
  o.dired = st.dired && o.format === 'long' && !st.hyperlink;
  if (st.zero && o.dired) return stop(['ls: --dired and --zero are incompatible'], 2);
  o.sortType = st.sort != null ? st.sort : o.format !== 'long' && st.timeType !== 'mtime' ? 'time' : 'name';
  // 區塊的大小（-s 與 total；-l 的檔案大小另外算）：沒有用 -h / --si / --block-size 指定的話看 LS_BLOCK_SIZE、BLOCK_SIZE
  if (!st.outBlock) {
    const spec = env.LS_BLOCK_SIZE, h = humanOptions(spec ?? env.BLOCK_SIZE ?? env.BLOCKSIZE ?? null, env);
    o.humanOpts = h.opts; o.outBlock = h.size;
    if (spec != null || env.BLOCK_SIZE != null) { o.fileHumanOpts = h.opts; o.fileOutBlock = h.size; }
    if (st.kib) { o.humanOpts = 0; o.outBlock = 1024; }
  }
  if (o.format === 'long') {
    let style = st.timeStyle ?? env.TIME_STYLE ?? 'locale';
    let posixOut = false;
    while (style.startsWith('posix-')) { if (!hardLocale(env)) { posixOut = true; break; } style = style.slice(6); }
    o.timeFmt = ['%b %e  %Y', '%b %e %H:%M'];
    if (!posixOut) {
      if (style[0] === '+') {
        const p0 = style.slice(1), nl = p0.indexOf('\n');
        if (nl >= 0 && p0.indexOf('\n', nl + 1) >= 0) return stop([`ls: invalid time style format ${quote(p0)}`], 2);
        o.timeFmt = nl < 0 ? [p0, p0] : [p0.slice(0, nl), p0.slice(nl + 1)];
      } else {
        const i = argmatch(style, TIME_STYLES.map((s) => [s, s]));
        if (i < 0) return stop([invalidArg('time style', style, i), 'Valid arguments are:', ...TIME_STYLES.map((s) => `  - [posix-]${s}`), "  - +FORMAT (e.g., +%H:%M) for a 'date'-style format", TRY], 2);
        const s = TIME_STYLES[i];
        if (s === 'full-iso') o.timeFmt = ['%Y-%m-%d %H:%M:%S.%N %z', '%Y-%m-%d %H:%M:%S.%N %z'];
        else if (s === 'long-iso') o.timeFmt = ['%Y-%m-%d %H:%M', '%Y-%m-%d %H:%M'];
        else if (s === 'iso') o.timeFmt = ['%Y-%m-%d ', '%m-%d %H:%M'];
      }
    }
  }
  // main：要上色的話讀 LS_COLORS（parse_ls_color；讀不懂或是沒有 LS_COLORS、TERM 也不認得的話不上色）；有顏色就不用 tab
  if (o.color) {
    const pc = parseLsColors(env);
    r.err.push(...pc.err);
    if (pc.on) o.colors = pc; else o.color = false;
  }
  if (o.color) o.tabsize = 0;
  r.o = o;
  return r;
}

/** gnulib human_options（humblock）：--block-size、LS_BLOCK_SIZE、BLOCK_SIZE 的值。回傳 { opts, size, err } */
function humanOptions(spec0, env = {}) {
  let opts = 0, spec = spec0;
  const dflt = env.POSIXLY_CORRECT != null ? 512 : 1024;
  if (spec == null) return { opts: 0, size: dflt };
  if (spec[0] === "'") { opts |= HUMAN.group; spec = spec.slice(1); }
  const i = argmatch(spec, BLOCK_ARGS);
  if (i >= 0) return { opts: opts | BLOCK_ARGS[i][1], size: 1 };
  const x = xstrtoumax(spec, 'eEgGkKmMpPtTyYzZ0');
  if (x.err !== 'ok') return { opts: 0, size: dflt, err: x.err };
  if (x.val === 0n) return { opts: 0, size: dflt, err: 'invalid' };
  // 前面沒有數字（M、KB、MiB）：照單位印（1M）；有數字（1M）只印數字
  if (!/^\s*[+]?[0-9]/.test(spec)) {
    opts |= HUMAN.SI;
    const last = spec[spec.length - 1];
    if (last === 'B') opts |= HUMAN.B;
    if (last !== 'B' || spec[spec.length - 2] === 'i') opts |= HUMAN.base1024;
  }
  return { opts, size: Number(x.val) };
}

// ───────────────────────── 列出來 ─────────────────────────

/** file_escape：RFC 3986 保留以外的位元組寫成 %xx（path 的話 / 不變） */
function fileEscape(str, path) {
  let out = '';
  for (const b of new TextEncoder().encode(String(str))) {
    const ch = String.fromCharCode(b);
    if (path && ch === '/') out += '/';
    else if (/[A-Za-z0-9~._-]/.test(ch)) out += ch;
    else out += '%' + b.toString(16).padStart(2, '0');
  }
  return out;
}

/** ext4 的目錄順序（-U / -f）：照檔名的雜湊值（每個檔案系統的種子不一樣），不是建立的順序 */
function dirHash(seed, name) {
  let h = 2166136261 ^ seed;
  for (const ch of String(name)) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return h >>> 0;
}

/**
 * 跑一次 ls。fsi = {
 *   stat(名稱) → 條目或 { err }（指令列上的名稱，相對於現在的目錄），
 *   list(目錄的條目) → 裡面的條目（不含 . 與 ..），dots(目錄的條目) → [.、..]
 * }。條目 = { name, type（'d' / '-'）, mode, nlink, uid, gid, user, group, size, blocks（512 位元組）, ino, exec, abs,
 *            time: { mtime, atime, ctime, btime }（毫秒）, ns: { … }（奈秒，沒有就是 0） }。
 * ctx = { tty, cols, env, now（毫秒）, zone, seed, host }。回傳 { out（標準輸出的文字，每一行結尾是換行或 NUL）, err（錯誤訊息）, code, o }
 */
export function lsRun(args, fsi, ctx = {}) {
  const p = lsParse(args, ctx), res = { out: '', err: [...p.err], code: 0, o: p.o };
  if (p.code != null) { res.code = p.code; if (p.out.length) res.out = p.out.join('\n') + '\n'; return res; }
  const o = p.o, eol = o.zero ? '\0' : '\n', dired = [], subdired = [];
  let pos = 0;
  const emit = (s) => { res.out += s; pos += bytesOf(s); };
  // 顏色的控制序列（put_indicator）：不算在 --dired 的位置裡；第一次用顏色之前先重設（prep_non_filename_text）
  const pc = o.colors;
  let usedColor = false;
  const raw = (x) => { res.out += x ?? ''; };
  const prep = () => { if (pc.ind.ec != null) putInd(pc.ind.ec); else { putInd(pc.ind.lc); putInd(pc.ind.rs); putInd(pc.ind.rc); } };
  const putInd = (x) => { if (!usedColor) { usedColor = true; prep(); } raw(x); };
  /** set_normal_color：no= 有設定的話，檔名以外的字用它 */
  const normal = () => { if (o.color && isColored(pc, 'no')) { putInd(pc.ind.lc); putInd(pc.ind.no); putInd(pc.ind.rc); } };
  const ignored = (name) => {
    const fnm = (pat) => fnmatch(pat, name);
    return (o.ignore !== 'minimal' && name[0] === '.' && (o.ignore === 'default' || name.slice(1 + (name[1] === '.' ? 1 : 0)) === ''))
      || (o.ignore === 'default' && o.hidePats.some(fnm)) || o.ignorePats.some(fnm);
  };
  /** 檔名在這次列出來的樣子：{ text, width, quoted } */
  // -F / --file-type 的時候，檔名裡的 *=>@| 也要加引號（不然看起來像是類型的記號）
  const fileThese = new Set([...(o.qs === 'escape' ? ' ' : ''), ...(o.indicator === 'classify' ? '*=>@|' : o.indicator === 'file-type' ? '=>@|' : '')]);
  const qname = (name) => {
    let text = quotearg(name, o.qs, fileThese.size ? fileThese : null);
    const quoted = text !== name;
    if (o.qmark && ['shell', 'shell-always', 'literal'].includes(o.qs)) text = [...text].map((ch) => (printable(ch.codePointAt(0)) ? ch : '?')).join('');
    return { text, width: dispWidth(text), quoted };
  };
  const typeChar = (f) => (f.e.type === 'd' ? '/' : f.e.type === '-' ? (o.indicator === 'classify' && f.e.exec ? '*' : '') : '');
  const ind = (f) => (o.indicator !== 'none' ? typeChar(f) : '');
  const timeOf = (e) => ({ ms: e.time[o.timeType] ?? e.time.mtime, ns: (e.ns || {})[o.timeType] ?? 0 });
  const cmpTime = (a, b) => { const x = timeOf(a.e), y = timeOf(b.e); return (y.ms - x.ms) || (y.ns - x.ns); };
  const keyCmp = {
    name: (a, b) => strcoll(a.name, b.name),
    time: (a, b) => cmpTime(a, b) || strcoll(a.name, b.name),
    size: (a, b) => (b.e.size - a.e.size) || strcoll(a.name, b.name),
    extension: (a, b) => { const x = a.name.lastIndexOf('.'), y = b.name.lastIndexOf('.'); return strcoll(x < 0 ? '' : a.name.slice(x), y < 0 ? '' : b.name.slice(y)) || strcoll(a.name, b.name); },
    version: (a, b) => filevercmp(a.name, b.name) || strcoll(a.name, b.name),
    width: (a, b) => (a.nw - b.nw) || strcoll(a.name, b.name),
  };
  const sortFiles = (fs, dirOrder) => {
    if (o.sortType === 'none') return dirOrder ? fs.sort((a, b) => dirHash(ctx.seed || 0, a.name) - dirHash(ctx.seed || 0, b.name)) : fs;
    const k = keyCmp[o.sortType], c = o.reverse ? (a, b) => k(b, a) : k;
    return fs.sort(o.dirsFirst ? (a, b) => ((b.e.type === 'd') - (a.e.type === 'd')) || c(a, b) : c);
  };
  /** 一組一起印的（同一個目錄的、或指令列上的那些檔案）：每個的引號、寬度（--sort=width 排序之前就要知道） */
  const prepare = (fs) => {
    const some = o.align && fs.some((f) => (f.q ||= qname(f.name)).quoted);
    for (const f of fs) { f.q ||= qname(f.name); f.pad = o.align && some && !f.q.quoted; f.nw = f.q.width + (f.pad ? 1 : 0); f.some = some; }
    return fs;
  };
  /** 照格式印一組 */
  const printGroup = (fs) => {
    const commas = o.format === 'commas';
    const W = { ino: 0, blk: 0, nl: 0, own: 0, grp: 0, au: 0, sc: 0, sz: 0 };
    for (const f of fs) {
      const e = f.e;
      f.blk = humanReadable(e.blocks, o.humanOpts, 512, o.outBlock);
      if (o.format === 'long' || o.blocks) W.blk = Math.max(W.blk, dispWidth(f.blk));
      if (o.inode) W.ino = Math.max(W.ino, String(e.ino).length);
      if (o.scontext) W.sc = Math.max(W.sc, 1);
      if (o.format === 'long') {
        const uw = String(o.numeric ? e.uid : e.user).length, gw = String(o.numeric ? e.gid : e.group).length;
        if (o.owner) W.own = Math.max(W.own, uw);
        if (o.group) W.grp = Math.max(W.grp, gw);
        if (o.author) W.au = Math.max(W.au, uw);
        W.nl = Math.max(W.nl, String(e.nlink).length);
        f.sz = humanReadable(e.size, o.fileHumanOpts, 1, o.fileOutBlock);
        W.sz = Math.max(W.sz, dispWidth(f.sz));
      }
    }
    /**
     * 名稱（print_name_with_quoting 與 quote_name）：對齊的空白、顏色、--hyperlink 的 OSC 8、--dired 記下名稱的位置；
     * 用了顏色的話名稱後面重設，名稱可能跨到下一行的時候再清到行尾（\e[K）。startCol：這一項從第幾欄開始
     */
    const nameOut = (f, stack, startCol = 0) => {
      const color = o.color ? colorOf(pc, f.e, f.name) : null, usedThis = o.color && (color != null || isColored(pc, 'no'));
      if (f.pad) emit(' ');
      if (color != null) { if (isColored(pc, 'no')) { putInd(pc.ind.lc); putInd(pc.ind.rc); } putInd(pc.ind.lc); putInd(color); putInd(pc.ind.rc); }
      const text = f.q.text, link = o.hyperlink && f.e.abs != null, skip = link && o.align && f.some && !f.pad;
      if (skip) emit(text[0]);
      if (link) raw(`\x1b]8;;file://${fileEscape(ctx.host || '', false)}${f.e.abs.startsWith('/') ? '' : '/'}${fileEscape(f.e.abs, true)}\x07`);
      const a = pos;
      emit(skip ? text.slice(1, -1) : text);
      if (stack) stack.push(skip ? a - 1 : a, skip ? pos + 1 : pos);
      if (link) { raw('\x1b]8;;\x07'); if (skip) emit(text[text.length - 1]); }
      if (usedThis) {
        prep();
        const len = bytesOf(text) + (f.pad ? 1 : 0), L = o.lineLength;
        if (L && Math.floor(startCol / L) !== Math.floor((startCol + len - 1) / L)) putInd(pc.ind.cl);
      }
    };
    const frills = (f) => {
      let s = '';
      if (o.inode) s += String(f.e.ino).padStart(commas ? 0 : W.ino) + ' ';
      if (o.blocks) s += f.blk.padStart(commas ? 0 : W.blk) + ' ';
      if (o.scontext) s += '?'.padStart(commas ? 0 : W.sc) + ' ';
      return s;
    };
    const lenOf = (f) => (o.inode ? 1 + (commas ? String(f.e.ino).length : W.ino) : 0) + (o.blocks ? 1 + (commas ? dispWidth(f.blk) : W.blk) : 0)
      + (o.scontext ? 1 + (commas ? 1 : W.sc) : 0) + f.nw + (ind(f) ? 1 : 0);
    const plain = (f, col = 0) => { normal(); emit(frills(f)); nameOut(f, null, col); emit(ind(f)); };
    if (o.format === 'long') {
      for (const f of fs) {
        const e = f.e, t = timeOf(e), now = ctx.now ?? Date.now();
        let s = o.dired ? '  ' : '';
        if (o.inode) s += String(e.ino).padStart(W.ino) + ' ';
        if (o.blocks) s += f.blk.padStart(W.blk) + ' ';
        s += `${e.mode} ${String(e.nlink).padStart(W.nl)} `;
        const ug = (name, id, w) => (o.numeric ? String(id).padStart(w) + ' ' : name + ' '.repeat(Math.max(0, w - dispWidth(name)) + 1));
        if (o.owner) s += ug(e.user, e.uid, W.own);
        if (o.group) s += ug(e.group, e.gid, W.grp);
        if (o.author) s += ug(e.user, e.uid, W.au);
        if (o.scontext) s += '?' + ' '.repeat(W.sc);
        s += f.sz.padStart(W.sz) + ' ';
        // 半年之內（也不在未來）的寫時刻，其他的寫年份。檔案的時間比 ls 開始的時候還新的話，ls.c 會再讀一次現在的時間：
        // 剛剛才建的檔案（模擬的時鐘還是同一刻）也算是過去的
        const recent = now - 15778476000 < t.ms && t.ms <= now;
        s += strftime(o.timeFmt[recent ? 1 : 0], t.ms, ctx.zone, t.ns) + ' ';
        normal();
        emit(s);
        nameOut(f, dired, bytesOf(s) - (o.dired ? 2 : 0));
        emit(ind(f) + eol);
      }
      return;
    }
    if (o.format === 'one') { for (const f of fs) { plain(f); emit(eol); } return; }
    if (o.format === 'commas') {
      let col = 0;
      fs.forEach((f, k) => {
        const len = o.lineLength ? lenOf(f) : 0;
        if (k) { if (!o.lineLength || col + len + 2 < o.lineLength) { col += 2; emit(', '); } else { col = 0; emit(',' + eol); } }
        plain(f, col);
        col += len;
      });
      emit(eol);
      return;
    }
    if (!o.lineLength) { fs.forEach((f, k) => { if (k) emit('  '); plain(f); }); emit(eol); return; }
    const lens = fs.map(lenOf), { cols, widths } = columnsOf(lens, o.lineLength, o.maxIdx, o.format === 'many'), n = fs.length;
    const indent = (from, to) => {
      let s = '';
      while (from < to) { if (o.tabsize && Math.floor(to / o.tabsize) > Math.floor((from + 1) / o.tabsize)) { s += '\t'; from += o.tabsize - (from % o.tabsize); } else { s += ' '; from++; } }
      emit(s);
    };
    if (o.format === 'many') {
      const rows = Math.floor(n / cols) + (n % cols !== 0 ? 1 : 0);
      for (let r = 0; r < rows; r++) {
        let col = 0, f = r, at = 0;
        for (;;) {
          plain(fs[f], at);
          const w = widths[col++], len = lens[f];
          f += rows;
          if (f >= n) break;
          indent(at + len, at + w);
          at += w;
        }
        emit(eol);
      }
      return;
    }
    let at = 0;
    plain(fs[0]);
    for (let f = 1; f < n; f++) {
      const c = f % cols;
      if (c === 0) { emit(eol); at = 0; } else { indent(at + lens[f - 1], at + widths[c - 1]); at += widths[c - 1]; }
      plain(fs[f], at);
    }
    emit(eol);
  };

  // 指令列上的：一個一個 stat（失敗的印 cannot access，結束狀態 2）
  const ops = p.ops.length ? p.ops : null, files = [], pending = [];
  if (!ops) {
    const e = fsi.stat('.');
    if (o.dirs) prepare(files).push(...prepare([{ name: '.', e }])); else pending.push({ name: '.', e, top: true });
  } else {
    for (const a of ops) {
      const e = fsi.stat(a);
      if (!e || e.err) { res.err.push(`ls: cannot access ${quoteaf(a)}: ${(e && e.err) || 'No such file or directory'}`); res.code = 2; continue; }
      files.push({ name: a, e });
    }
    sortFiles(prepare(files), false);
    if (!o.dirs) for (let k = files.length - 1; k >= 0; k--) if (files[k].e.type === 'd') { pending.unshift({ name: files[k].name, e: files[k].e, top: true }); files.splice(k, 1); }
  }
  let showName = true, first = true;
  if (files.length) { printGroup(files); if (pending.length) emit('\n'); }
  else if ((ops ? ops.length : 0) <= 1 && pending.length === 1) showName = false;
  // 目錄：一個一個列（-R 的子目錄放在最前面，所以是深度優先）
  while (pending.length) {
    const d = pending.shift();
    const kids = [...(o.ignore !== 'default' ? fsi.dots(d.e) : []), ...fsi.list(d.e)].filter((e) => !ignored(e.name)).map((e) => ({ name: e.name, e }));
    if (o.recursive || showName) {
      if (!first) emit('\n');
      first = false;
      if (o.dired) emit('  ');
      const h = quotearg(d.name, o.qs, new Set([':']));
      const a = pos;
      emit(o.qmark && ['shell', 'shell-always', 'literal'].includes(o.qs) ? [...h].map((ch) => (printable(ch.codePointAt(0)) ? ch : '?')).join('') : h);
      subdired.push(a, pos);
      emit(':\n');
    }
    sortFiles(prepare(kids), true);
    if (o.recursive) {
      const subs = kids.filter((f) => f.e.type === 'd' && f.name !== '.' && f.name !== '..')
        .map((f) => ({ name: d.name.endsWith('/') ? d.name + f.name : d.name + '/' + f.name, e: f.e }));
      pending.unshift(...subs);
    }
    if (o.format === 'long' || o.blocks) {
      const total = kids.reduce((s, f) => s + f.e.blocks, 0);
      emit(`${o.dired ? '  ' : ''}total ${humanReadable(total, o.humanOpts, 512, o.outBlock)}${eol}`);
    }
    if (kids.length) printGroup(kids);
    showName = true;
  }
  if (o.dired) {
    if (dired.length) res.out += `//DIRED// ${dired.join(' ')}\n`;
    if (subdired.length) res.out += `//SUBDIRED// ${subdired.join(' ')}\n`;
    res.out += `//DIRED-OPTIONS// --quoting-style=${o.qs}\n`;
  }
  // 最後把顏色恢復成預設（lc 是 \e[、rc 是 m 的話就不用：前面每一個名稱後面都已經重設了）
  if (o.color && usedColor && !(pc.ind.lc === '\x1b[' && pc.ind.rc === 'm')) { raw(pc.ind.lc); raw(pc.ind.rc); }
  return res;
}

/** calculate_columns：最多排得下幾欄（每一欄的寬度是那一欄最長的加 2，最後一欄不加；整行要比 lineLength 短） */
function columnsOf(lens, lineLength, maxIdx, byColumns) {
  const n = lens.length, maxCols = maxIdx > 0 && maxIdx < n ? maxIdx : n;
  const info = Array.from({ length: maxCols }, (_, i) => ({ valid: true, len: (i + 1) * 3, arr: Array(i + 1).fill(3) }));
  lens.forEach((w, f) => {
    for (let i = 0; i < maxCols; i++) {
      const c = info[i];
      if (!c.valid) continue;
      const idx = byColumns ? Math.floor(f / Math.floor((n + i) / (i + 1))) : f % (i + 1);
      const real = w + (idx === i ? 0 : 2);
      if (c.arr[idx] < real) { c.len += real - c.arr[idx]; c.arr[idx] = real; c.valid = c.len < lineLength; }
    }
  });
  let cols = maxCols;
  for (; cols > 1; cols--) if (info[cols - 1].valid) break;
  return { cols, widths: info[cols - 1].arr };
}

/** fnmatch(pattern, name, FNM_PERIOD)：* ? [...]，. 開頭的名稱要樣式自己寫 .；\ 讓下一個字照字面 */
export function fnmatch(pat, name) {
  let re = '';
  for (let k = 0; k < pat.length; k++) {
    const ch = pat[k];
    if (ch === '\\' && k + 1 < pat.length) { re += pat[++k].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'); continue; }
    if (ch === '*') re += '.*';
    else if (ch === '?') re += '.';
    else if (ch === '[') {
      let j = k + 1;
      if (pat[j] === '!' || pat[j] === '^') j++;
      if (pat[j] === ']') j++;
      while (j < pat.length && pat[j] !== ']') j++;
      if (j >= pat.length) { re += '\\['; continue; }
      let body = pat.slice(k + 1, j);
      const neg = body[0] === '!' || body[0] === '^';
      if (neg) body = body.slice(1);
      re += '[' + (neg ? '^' : '') + body.replace(/[\\\]^]/g, '\\$&') + ']';
      k = j;
    } else re += ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }
  if (name[0] === '.' && pat[0] !== '.') return false;
  return new RegExp('^' + re + '$', 'su').test(name);
}
