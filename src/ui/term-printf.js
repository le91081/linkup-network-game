// bash 5.2 的 printf 內建指令（builtins/printf.def）與 echo（builtins/echo.def，-e 的跳脫是 lib/sh/strtrans.c 的 ansicstr）。
// 跟 C 一樣用位元組處理（UTF-8）：欄寬、精確度算位元組，\xHH 是一個位元組，最後才解碼成字（不完整的變成 �，跟終端機一樣）。
// 浮點數照 strtold 讀成 x86 的 long double（64 位元的尾數），再用 ui/term-text.js 的 cfmtV 精確地印
import { cfmtV, divRound } from './term-text.js';

const enc = new TextEncoder();
const bytesOf = (s) => Array.from(enc.encode(String(s ?? '')));
export const textOf = (b) => new TextDecoder('utf-8').decode(Uint8Array.from(b));
const ISOCTAL = (c) => c >= 48 && c <= 55;
const ISXDIGIT = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
const HEXVALUE = (c) => (c <= 57 ? c - 48 : (c | 32) - 87);
const DIGIT = (c) => c >= 48 && c <= 57;
const B = (ch) => ch.charCodeAt(0);
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const INT_MAX = 2147483647;
/** 欄寬、精確度的上限（真的 bash 是 INT_MAX：printf "%2000000000d" 會印 2 GB 的空白） */
export const WIDTH_MAX = 10000;

/** u32cconv（UTF-8 的語系）：程式碼點編成 UTF-8（超過 U+10FFFF 的照舊的 UTF-8 規則，最多 6 個位元組） */
function utf8(v) {
  if (v <= 0x7f) return [v];
  const out = [];
  const n = v <= 0x7ff ? 2 : v <= 0xffff ? 3 : v <= 0x1fffff ? 4 : v <= 0x3ffffff ? 5 : 6;
  for (let k = n - 1; k > 0; k--) { out.unshift(0x80 | (v & 0x3f)); v = Math.floor(v / 64); }
  out.unshift(((0xff00 >> n) & 0xff) | v);
  return out;
}

/**
 * tescape：反斜線後面的一個跳脫（b[k] 是反斜線後面那個字元）。forB：%b 的參數（認得 \c、\0 後面可以有三個八進位數字、\' \" \? 不算跳脫）。
 * 回傳 { out（位元組）, n（用掉幾個字元，0 是不認得：照樣印反斜線）, sawc, err }
 */
function tescape(b, k, forB) {
  const c = b[k];
  let p = k + 1;
  const one = (x) => ({ out: [x], n: p - k });
  switch (c) {
    case B('a'): return one(7);
    case B('b'): return one(8);
    case B('e'): case B('E'): return one(27);
    case B('f'): return one(12);
    case B('n'): return one(10);
    case B('r'): return one(13);
    case B('t'): return one(9);
    case B('v'): return one(11);
    case B('0'): case B('1'): case B('2'): case B('3'): case B('4'): case B('5'): case B('6'): case B('7'): {
      let ev = c - 48;
      for (let t = 2 + (!ev && forB ? 1 : 0); ISOCTAL(b[p]) && t--; p++) ev = ev * 8 + (b[p] - 48);
      return one(ev & 0xff);
    }
    case B('x'): {
      let ev = 0;
      for (let t = 2; ISXDIGIT(b[p]) && t--; p++) ev = ev * 16 + HEXVALUE(b[p]);
      if (p === k + 1) return { out: [92], n: 0, err: 'missing hex digit for \\x' };
      return one(ev & 0xff);
    }
    case B('u'): case B('U'): {
      let uv = 0;
      for (let t = c === B('u') ? 4 : 8; ISXDIGIT(b[p]) && t--; p++) uv = uv * 16 + HEXVALUE(b[p]);
      if (p === k + 1) return { out: [92], n: 0, err: `missing unicode digit for \\${String.fromCharCode(c)}` };
      return { out: utf8(uv), n: p - k };
    }
    case 92: return one(92);
    case 39: case 34: case 63: return forB ? { out: [92], n: 0 } : one(c);
    case B('c'): if (forB) return { out: [], n: p - k, sawc: true };
    // falls through
    default: return { out: [92], n: 0 };
  }
}

/** bexpand：%b 的參數展開跳脫；\c 之後的都不要了（sawc） */
function bexpand(b, errs) {
  const out = [];
  for (let k = 0; k < b.length;) {
    const c = b[k++];
    if (c !== 92 || k >= b.length) { out.push(c); continue; }
    const r = tescape(b, k, true);
    if (r.err) errs.push(r.err);
    k += r.n;
    if (r.sawc) return { out, sawc: true };
    out.push(...r.out);
  }
  return { out, sawc: false };
}

/**
 * ansicstr(…, flags = 1)：echo -e 的跳脫。\1 到 \7 不是八進位（反斜線留著）、\0 後面最多三個八進位數字、\x 沒有數字的話照原樣、
 * \' \" \? 反斜線留著、\c 之後的都不要了；不認得的跳脫照原樣
 */
function ansicEcho(b) {
  const out = [];
  for (let k = 0; k < b.length;) {
    let c = b[k++];
    if (c !== 92 || k >= b.length) { out.push(c); continue; }
    c = b[k++];
    switch (c) {
      case B('a'): c = 7; break;
      case B('v'): c = 11; break;
      case B('b'): c = 8; break;
      case B('e'): case B('E'): c = 27; break;
      case B('f'): c = 12; break;
      case B('n'): c = 10; break;
      case B('r'): c = 13; break;
      case B('t'): c = 9; break;
      case B('1'): case B('2'): case B('3'): case B('4'): case B('5'): case B('6'): case B('7'): out.push(92); break;
      case B('0'): {
        let v = 0;
        for (let t = 3; ISOCTAL(b[k]) && t--; k++) v = v * 8 + (b[k] - 48);
        c = v & 0xff;
        break;
      }
      case B('x'): {
        let v = 0, t = 2;
        for (; ISXDIGIT(b[k]) && t--; k++) v = v * 16 + HEXVALUE(b[k]);
        if (t === 2) { out.push(92); c = B('x'); } else c = v & 0xff;
        break;
      }
      case B('u'): case B('U'): {
        const max = c === B('u') ? 4 : 8;
        let v = 0, t = max;
        for (; ISXDIGIT(b[k]) && t--; k++) v = v * 16 + HEXVALUE(b[k]);
        if (t === max) { out.push(92); break; }
        if (v > 0x7f) { out.push(...utf8(v)); continue; }
        c = v;
        break;
      }
      case 92: break;
      case 39: case 34: case 63: out.push(92); break;
      case B('c'): return { out, sawc: true };
      default: out.push(92); break;
    }
    out.push(c);
  }
  return { out, sawc: false };
}

/**
 * bash 的 echo（echo.def，Ubuntu 編的 V9_ECHO、xpg_echo 關著）：開頭只有 n / e / E 的 -字 是選項（- 自己、有別的字母的照樣印）。
 * 回傳印出來的文字（-n 或 \c 的話最後沒有換行）
 */
export function echoText(words) {
  let k = 0, nl = true, esc = false;
  for (; k < words.length && words[k][0] === '-'; k++) {
    const o = words[k].slice(1);
    if (!o || !/^[neE]+$/.test(o)) break;
    for (const ch of o) { if (ch === 'n') nl = false; else if (ch === 'e') esc = true; else esc = false; }
  }
  const out = [];
  for (let i = k; i < words.length; i++) {
    if (esc) {
      const r = ansicEcho(bytesOf(words[i]));
      out.push(...r.out);
      if (r.sawc) return textOf(out);
    } else out.push(...bytesOf(words[i]));
    if (i < words.length - 1) out.push(32);
  }
  if (nl) out.push(10);
  return textOf(out);
}

// ───────────────────────── 數字（strtoimax、strtoumax、strtold） ─────────────────────────

const WSP = ' \t\n\v\f\r';
const I64MAX = 2n ** 63n - 1n, U64MAX = 2n ** 64n - 1n;
/** strtoimax / strtoumax（base 0：0x 十六進位、0 八進位）：{ v, end（沒讀到數字是 0）, range（ERANGE） } */
function strtoint(s, unsigned) {
  let k = 0;
  while (k < s.length && WSP.includes(s[k])) k++;
  let neg = false;
  if (s[k] === '+' || s[k] === '-') { neg = s[k] === '-'; k++; }
  let base = 10;
  if (s[k] === '0' && (s[k + 1] === 'x' || s[k + 1] === 'X') && /[0-9a-fA-F]/.test(s[k + 2] || '')) { base = 16; k += 2; } else if (s[k] === '0') base = 8;
  const re = base === 16 ? /[0-9a-fA-F]/ : base === 8 ? /[0-7]/ : /[0-9]/, start = k;
  let v = 0n;
  while (k < s.length && re.test(s[k])) { v = v * BigInt(base) + BigInt(parseInt(s[k], 16)); k++; }
  if (k === start) return { v: 0n, end: 0, range: false };
  if (unsigned) {
    if (v > U64MAX) return { v: U64MAX, end: k, range: true };
    return { v: neg ? (2n ** 64n - v) % 2n ** 64n : v, end: k, range: false };
  }
  if (neg) return v > I64MAX + 1n ? { v: -(I64MAX + 1n), end: k, range: true } : { v: -v, end: k, range: false };
  return v > I64MAX ? { v: I64MAX, end: k, range: true } : { v, end: k, range: false };
}

/** long double 的範圍：最大的指數（2^16384 以上是 inf）與最小的次正規數 2^-16445 */
const LD_EMAX = 16384, LD_EMIN = -16445;
/** 精確的有理數 num / den（> 0）變成 64 位元尾數的 { m, e }（四捨六入五成雙）；超出範圍的回傳 { inf } 或 { zero } */
function ldFromRatio(num, den) {
  const bl = (x) => x.toString(2).length;
  let e = bl(num) - bl(den) - 64;
  for (;;) {
    if (e < LD_EMIN) e = LD_EMIN;
    const n = e < 0 ? num << BigInt(-e) : num, d = e > 0 ? den << BigInt(e) : den;
    let m = divRound(n, d);
    if (m >= 2n ** 64n && e < LD_EMAX) { e++; continue; }
    if (m < 2n ** 63n && e > LD_EMIN) { e--; continue; }
    if (m === 0n) return { zero: true };
    if (e + bl(m) > LD_EMAX) return { inf: true };
    return { v: { m, e } };
  }
}
/**
 * strtold（C 語系）：讀最長的那一段 —— inf / infinity / nan(…)、十六進位（0x1.8p3）、十進位（1.5e3）。
 * 回傳 { x（{ neg, kind, v }）, end（沒讀到數字是 0）, range }
 */
export function strtoldPrefix(s) {
  let k = 0;
  while (k < s.length && WSP.includes(s[k])) k++;
  let neg = false;
  if (s[k] === '+' || s[k] === '-') { neg = s[k] === '-'; k++; }
  const rest = s.slice(k), zero = { neg, kind: 'num', v: { m: 0n, e: 0 } };
  let m = /^(?:infinity|inf)/i.exec(rest);
  if (m) return { x: { neg, kind: 'inf' }, end: k + m[0].length, range: false };
  m = /^nan(?:\([0-9A-Za-z_]*\))?/i.exec(rest);
  if (m) return { x: { neg, kind: 'nan' }, end: k + m[0].length, range: false };
  const fin = (r, end) => (r.inf ? { x: { neg, kind: 'inf' }, end, range: true } : r.zero ? { x: zero, end, range: true } : { x: { neg, kind: 'num', v: r.v }, end, range: false });
  m = /^0[xX]([0-9a-fA-F]*)(?:\.([0-9a-fA-F]*))?/.exec(rest);
  if (m && (m[1] || m[2])) {
    let end = k + m[0].length, p = 0;
    const pm = /^[pP]([+-]?\d+)/.exec(s.slice(end));
    if (pm) { p = parseInt(pm[1], 10); end += pm[0].length; }
    const digits = (m[1] + (m[2] || '')).replace(/^0+/, '');
    if (!digits) return { x: zero, end, range: false };
    const N = BigInt('0x' + digits), e2 = p - 4 * (m[2] || '').length;
    if (e2 + 4 * digits.length > LD_EMAX + 8) return fin({ inf: true }, end);
    if (e2 + 4 * digits.length < LD_EMIN - 8) return fin({ zero: true }, end);
    return fin(e2 >= 0 ? ldFromRatio(N << BigInt(e2), 1n) : ldFromRatio(N, 1n << BigInt(-e2)), end);
  }
  m = /^(\d+)?(?:\.(\d*))?/.exec(rest);
  if (!m || (!m[1] && !m[2])) return { x: zero, end: 0, range: false };
  let end = k + m[0].length, ex = 0;
  const em = /^[eE]([+-]?\d+)/.exec(s.slice(end));
  if (em) { ex = parseInt(em[1], 10); end += em[0].length; }
  const frac = m[2] || '', digits = ((m[1] || '') + frac).replace(/^0+/, '');
  if (!digits) return { x: zero, end, range: false };
  const q = ex - frac.length, mag = digits.length + q;
  if (mag > 4934) return fin({ inf: true }, end);
  if (mag < -4952) return fin({ zero: true }, end);
  const N = BigInt(digits);
  return fin(q >= 0 ? ldFromRatio(N * 10n ** BigInt(q), 1n) : ldFromRatio(N, 10n ** BigInt(-q)), end);
}
/** 一個整數（'A 的字元碼）變成 long double */
const ldOfInt = (n) => (n === 0 ? { neg: false, kind: 'num', v: { m: 0n, e: 0 } } : { neg: n < 0, kind: 'num', v: ldFromRatio(BigInt(Math.abs(n)), 1n).v });

// ───────────────────────── 輸出的格式 ─────────────────────────

/** 整數（glibc 的 %d %i %o %u %x %X）：v 是 BigInt（%d 有正負，其他是 0 到 2^64-1） */
function intFmt(flags, width, prec, conv, v) {
  const neg = v < 0n, a = neg ? -v : v, base = conv === 'o' ? 8 : conv === 'x' || conv === 'X' ? 16 : 10;
  let d = a.toString(base);
  if (conv === 'X') d = d.toUpperCase();
  if (prec != null) { if (prec === 0 && a === 0n) d = ''; d = d.padStart(prec, '0'); }
  if (flags.includes('#') && conv === 'o' && d[0] !== '0') d = '0' + d;
  let pre = '';
  if (flags.includes('#') && a !== 0n && (conv === 'x' || conv === 'X')) pre = conv === 'x' ? '0x' : '0X';
  if (conv === 'd' || conv === 'i') pre = neg ? '-' : flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '';
  const len = pre.length + d.length;
  if (width <= len) return pre + d;
  if (flags.includes('-')) return (pre + d).padEnd(width);
  if (flags.includes('0') && prec == null) return pre + d.padStart(width - pre.length, '0');
  return (pre + d).padStart(width);
}
/** %s、%c（glibc）：欄寬、精確度算位元組；有 0 的話補 0（glibc 的字串也是），- 靠左 */
function bytesFmt(flags, width, prec, b) {
  const s = prec != null && prec < b.length ? b.slice(0, prec) : b, pad = Math.max(0, width - s.length);
  if (!pad) return s;
  if (flags.includes('-')) return [...s, ...Array(pad).fill(32)];
  return [...Array(pad).fill(flags.includes('0') ? 48 : 32), ...s];
}
/** printstr（%b、%q、%(…)T）：自己讀格式裡的旗標、欄寬、精確度，補的一律是空白 */
function printstr(spec, b, fieldwidth, precision) {
  let k = 1, ljust = false, fw = 0, pr = -1;
  while (k < spec.length && "#'-+ 0".includes(spec[k])) { if (spec[k] === '-') ljust = true; k++; }
  if (spec[k] === '*') { k++; fw = fieldwidth; if (fw < 0) { fw = -fw; ljust = true; } } else if (DIGIT(B(spec[k] || ' '))) {
    let v = 0;
    while (DIGIT(B(spec[k] || ' '))) v = v * 10 + (B(spec[k++]) - 48);
    fw = Math.min(v, INT_MAX);
  }
  if (spec[k] === '.') {
    k++;
    if (spec[k] === '*') { k++; pr = precision; } else if (DIGIT(B(spec[k] || ' '))) {
      let v = 0;
      while (DIGIT(B(spec[k] || ' '))) v = v * 10 + (B(spec[k++]) - 48);
      pr = Math.min(v, INT_MAX);
      if (pr < precision && precision < INT_MAX) pr = precision;
    } else pr = 0;
  }
  fw = Math.min(fw, WIDTH_MAX);
  const nc = pr >= 0 && pr <= b.length ? pr : b.length, pad = Math.max(0, fw - nc), s = b.slice(0, nc);
  return ljust ? [...s, ...Array(pad).fill(32)] : [...Array(pad).fill(32), ...s];
}

/** 印得出來的字（iswprint）：控制字元（C0、DEL、C1）不是 */
const printable = (cp) => !(cp < 0x20 || (cp >= 0x7f && cp < 0xa0));
/** b[k] 開始的一個 UTF-8 字：{ cp, n }，不完整的是 null */
function utf8At(b, k) {
  const c = b[k];
  const n = c >= 0xf0 && c < 0xf8 ? 4 : c >= 0xe0 ? 3 : c >= 0xc2 ? 2 : 0;
  if (!n || c >= 0xf8 || k + n > b.length) return null;
  let cp = c & (0xff >> (n + 1));
  for (let i = 1; i < n; i++) { if ((b[k + i] & 0xc0) !== 0x80) return null; cp = cp * 64 + (b[k + i] & 0x3f); }
  if ((n === 3 && cp < 0x800) || (n === 4 && (cp < 0x10000 || cp > 0x10ffff)) || (cp >= 0xd800 && cp <= 0xdfff)) return null;
  return { cp, n };
}
/** %q：空的是 ''；有印不出來的字用 $'…'（ansic_quote），不然在特殊字元前面加反斜線（sh_backslash_quote，flags 3） */
function shQuote(b) {
  if (!b.length) return bytesOf("''");
  let ansi = false;
  for (let k = 0; k < b.length && !ansi;) {
    if (b[k] < 0x80) { if (!printable(b[k])) ansi = true; k++; continue; }
    const u = utf8At(b, k);
    if (!u || !printable(u.cp)) ansi = true; else k += u.n;
  }
  const out = [];
  if (ansi) {
    out.push(36, 39);
    const named = { 27: 'E', 7: 'a', 11: 'v', 8: 'b', 12: 'f', 10: 'n', 13: 'r', 9: 't' };
    for (let k = 0; k < b.length; k++) {
      const c = b[k];
      if (named[c]) { out.push(92, B(named[c])); continue; }
      if (c === 92 || c === 39) { out.push(92, c); continue; }
      if (c < 0x80 && printable(c)) { out.push(c); continue; }
      const u = c >= 0x80 ? utf8At(b, k) : null;
      if (u && printable(u.cp)) { out.push(...b.slice(k, k + u.n)); k += u.n - 1; continue; }
      out.push(92, 48 + ((c >> 6) & 7), 48 + ((c >> 3) & 7), 48 + (c & 7));
    }
    out.push(39);
    return out;
  }
  const BS = new Set(bytesOf(' !"$&\'()*,;<>?[\\]^`{|}\t\n'));
  for (let k = 0; k < b.length; k++) {
    const c = b[k];
    if (c >= 0x80) { const u = utf8At(b, k); const n = u ? u.n : 1; out.push(...b.slice(k, k + n)); k += n - 1; continue; }
    if (BS.has(c) || (c === 35 && k === 0) || (c === 126 && (k === 0 || b[k - 1] === 58 || b[k - 1] === 61))) out.push(92);
    out.push(c);
  }
  return out;
}

// ───────────────────────── printf ─────────────────────────

export const PRINTF_USAGE = 'printf: usage: printf [-v var] format [arguments]';
export const PRINTF_HELP = ['printf: printf [-v var] format [arguments]', '    Formats and prints ARGUMENTS under control of the FORMAT.', '    ', '    Options:',
  '      -v var\tassign the output to shell variable VAR rather than', '    \t\tdisplay it on the standard output', '    ',
  '    FORMAT is a character string which contains three types of objects: plain', '    characters, which are simply copied to standard output; character escape',
  '    sequences, which are converted and copied to the standard output; and', '    format specifications, each of which causes printing of the next successive', '    argument.', '    ',
  '    In addition to the standard format specifications described in printf(1),', '    printf interprets:', '    ',
  '      %b\texpand backslash escape sequences in the corresponding argument', '      %q\tquote the argument in a way that can be reused as shell input',
  '      %Q\tlike %q, but apply any precision to the unquoted argument before', '    \t\tquoting',
  '      %(fmt)T\toutput the date-time string resulting from using FMT as a format', '    \t        string for strftime(3)', '    ',
  '    The format is re-used as necessary to consume all of the arguments.  If', '    there are fewer arguments than the format requires,  extra format',
  '    specifications behave as if a zero value or null string, as appropriate,', '    had been supplied.', '    ', '    Exit Status:',
  '    Returns success unless an invalid option is given or a write or assignment', '    error occurs.'];

/** sh_invalidnum 的訊息 */
const invalidNum = (s) => `${s}: ${s[0] === '0' && /[0-9]/.test(s[1] || '') ? 'invalid octal number' : s[0] === '0' && s[1] === 'x' ? 'invalid hex number' : 'invalid number'}`;

/**
 * bash 的 printf。ctx = { strftime(格式, 毫秒) → 字串, now（毫秒）, start（shell 開始的毫秒） }。
 * 回傳 { events: [{ out（文字） } | { err（bash: printf: …） }]（順序跟真的一樣：stdout 一行一行送出、stderr 馬上），
 * code, assign（-v：[名稱, 值]）, vars（%n 設的：[[名稱, 值]]）, help（--help 的那幾行）, arrayRef（-v a[1] 這種） }
 */
export function printfCmd(args, ctx = {}) {
  const events = [], vars = [];
  const err = (t) => events.push({ err: `bash: printf: ${t}` });
  let k = 0, vname = null;
  const usage = (code = 2) => { events.push({ err: PRINTF_USAGE }); return { events, code, assign: null, vars }; };
  // internal_getopt "v:"：-v 名稱、-v名稱；-- 結束；--help
  while (k < args.length) {
    const a = args[k];
    if (a === '--') { k++; break; }
    if (a === '--help') return { events, code: 2, assign: null, vars, help: PRINTF_HELP };
    if (a[0] !== '-' || a.length < 2) break;
    if (a[1] !== 'v') { err(`-${a[1]}: invalid option`); return usage(); }
    const name = a.length > 2 ? a.slice(2) : args[k + 1];
    if (name == null) { err('-v: option requires an argument'); return usage(); }
    k += a.length > 2 ? 1 : 2;
    const arr = /^[A-Za-z_][A-Za-z0-9_]*\[.*\]$/.test(name);
    if (!IDENT.test(name) && !arr) { err(`\`${name}': not a valid identifier`); return { events, code: 2, assign: null, vars }; }
    vname = name;
  }
  if (k >= args.length) return usage();
  const done = (code, vbuf) => {
    const r = { events, code, assign: null, vars };
    if (vname != null) { if (/\[/.test(vname)) r.arrayRef = vname; else r.assign = [vname, textOf(vbuf)]; }
    return r;
  };
  if (vname != null && args[k] === '') return done(0, []);
  if (args[k] === '') return done(0, []);
  const format = bytesOf(args[k]), first = k + 1, n = args.length;
  let g = first, convErr = false, tw = 0;
  // stdout 是一行一行送的（bash 把 stdout 設成 line buffered）：錯誤訊息會出現在還沒送出去的那一行前面
  let buf = [];
  const vbuf = [];
  const put = (bytes) => {
    tw += bytes.length;
    if (vname != null) { vbuf.push(...bytes); return; }
    buf.push(...bytes);
    const nl = buf.lastIndexOf(10);
    if (nl >= 0) { events.push({ out: textOf(buf.slice(0, nl + 1)) }); buf = buf.slice(nl + 1); }
  };
  const finish = (code) => { if (buf.length) events.push({ out: textOf(buf) }); return done(code, vbuf); };
  const getstr = () => (g < n ? args[g++] : '');
  const asciicode = (s) => { g++; const cp = s.codePointAt(1); return cp == null ? 0 : cp; };
  const getnum = (unsigned) => {
    if (g >= n) return 0n;
    const s = args[g];
    if (s[0] === "'" || s[0] === '"') return BigInt(asciicode(s));
    const r = strtoint(s, unsigned);
    if (r.end < s.length) { err(invalidNum(s)); convErr = true; } else if (r.range) err(`warning: ${s}: Numerical result out of range`);
    g++;
    return r.v;
  };
  const getint = () => {
    let v = getnum(false);
    if (g >= n) return Number(BigInt.asIntN(32, v));
    if (v > BigInt(INT_MAX)) { err(`warning: ${args[g]}: Numerical result out of range`); v = BigInt(INT_MAX); } else if (v < -BigInt(INT_MAX) - 1n) { err(`warning: ${args[g]}: Numerical result out of range`); v = -BigInt(INT_MAX) - 1n; }
    return Number(v);
  };
  const getfloat = () => {
    if (g >= n) return ldOfInt(0);
    const s = args[g];
    if (s[0] === "'" || s[0] === '"') return ldOfInt(asciicode(s));
    const r = strtoldPrefix(s);
    if (r.end < s.length) { err(invalidNum(s)); convErr = true; } else if (r.range) err(`warning: ${s}: Numerical result out of range`);
    g++;
    return r.x;
  };
  do {
    tw = 0;
    for (let f = 0; f < format.length; f++) {
      const c = format[f];
      if (c === 92) {
        const r = tescape(format, f + 1, false);
        if (r.err) err(r.err);
        put(r.out);
        f = f + r.n;
        continue;
      }
      if (c !== 37) { put([c]); continue; }
      const start = f++;
      if (format[f] === 37) { put([37]); continue; }
      let flags = '', width = 0, prec = null, fieldwidth = 0, precision = 0;
      while (f < format.length && "#'-+ 0".includes(String.fromCharCode(format[f]))) flags += String.fromCharCode(format[f++]);
      if (format[f] === 42) { f++; fieldwidth = getint(); width = fieldwidth; } else while (DIGIT(format[f])) width = Math.min(width * 10 + (format[f++] - 48), INT_MAX);
      let precstart = -1;
      if (format[f] === 46) {
        f++;
        if (format[f] === 42) { f++; precision = getint(); prec = precision < 0 ? null : precision; } else {
          let negp = false;
          if (format[f] === 45) { f++; negp = true; }
          if (DIGIT(format[f])) precstart = f;
          let v = 0;
          while (DIGIT(format[f])) v = Math.min(v * 10 + (format[f++] - 48), INT_MAX);
          prec = negp ? null : v;
        }
      }
      while (f < format.length && 'hjlLtz'.includes(String.fromCharCode(format[f]))) f++;
      if (f >= format.length) { err(`\`${textOf(format.slice(start))}': missing format character`); return finish(1); }
      if (width < 0) { flags += '-'; width = -width; }
      width = Math.min(width, WIDTH_MAX);
      if (prec != null) prec = Math.min(prec, WIDTH_MAX);
      const conv = String.fromCharCode(format[f]), spec = textOf(format.slice(start, f + 1));
      switch (conv) {
        case 'c': { const s = g < n ? bytesOf(args[g++]) : []; put(bytesFmt(flags, width, null, [s.length ? s[0] : 0])); break; }
        case 's': put(bytesFmt(flags, width, prec, bytesOf(getstr()))); break;
        case '(': {
          // %(strftime 的格式)T
          let d = 1, e = f + 1;
          for (; e < format.length; e++) { if (format[e] === 40) d++; else if (format[e] === 41 && --d === 0) break; }
          if (format[e + 1] !== B('T')) {
            const ch = e + 1 < format.length ? String.fromCharCode(format[e + 1]) : '';
            err(`warning: \`${ch}': invalid time format specification`);
            put([37]);
            f = start;
            break;
          }
          const tf = textOf(format.slice(f + 1, e)) || '%X';
          let arg = -1n;
          if (g < n) arg = getnum(false);
          const ms = arg === -1n ? ctx.now ?? Date.now() : arg === -2n ? ctx.start ?? ctx.now ?? Date.now() : Number(arg) * 1000;
          const t = ctx.strftime ? ctx.strftime(tf, ms) : new Date(ms).toISOString();
          put(printstr(textOf(format.slice(start, f)) + 's', bytesOf(t), fieldwidth, precision));
          f = e + 1;
          break;
        }
        case 'n': {
          const v = getstr();
          if (v) {
            if (!IDENT.test(v)) { err(`\`${v}': not a valid identifier`); return finish(1); }
            vars.push([v, String(tw)]);
          }
          break;
        }
        case 'b': {
          const errs = [], r = bexpand(bytesOf(getstr()), errs);
          errs.forEach(err);
          put(printstr(spec, r.out, fieldwidth, precision));
          if (r.sawc) return finish(0);
          break;
        }
        case 'q': case 'Q': {
          let p = bytesOf(getstr());
          if (conv === 'Q' && precstart >= 0) { let v = 0; for (let i = precstart; DIGIT(format[i]); i++) v = v * 10 + (format[i] - 48); if (v < p.length) p = p.slice(0, v); }
          const xp = shQuote(p);
          if (conv === 'Q' && xp.length > precision) precision = xp.length;
          put(printstr(spec, xp, fieldwidth, precision));
          break;
        }
        case 'd': case 'i': put(bytesOf(intFmt(flags, width, prec, conv, getnum(false)))); break;
        case 'o': case 'u': case 'x': case 'X': put(bytesOf(intFmt(flags, width, prec, conv, getnum(true)))); break;
        case 'e': case 'E': case 'f': case 'F': case 'g': case 'G': case 'a': case 'A':
          put(bytesOf(cfmtV({ flags, width, prec, conv }, getfloat())));
          break;
        default:
          err(`\`${conv}': invalid format character`);
          return finish(1);
      }
    }
  } while (g < n && g !== first);
  return finish(convErr ? 1 : 0);
}

/**
 * 終端機怎麼顯示一行：\r 回到行首（後面的字蓋過去）、\b 退一格、ESC [ … 字母（顏色這類的控制序列）不顯示、其他控制字元不顯示。
 * 回傳 { t, color（'bad' / 'ok' / 'warn'：第一個看得到的字的 SGR 顏色是紅、綠、黃的話，沒有是 ''） }
 */
export function ttyLine(s) {
  const row = [];
  let col = 0, cur = '', color = '', seen = false;
  const sgr = { 31: 'bad', 91: 'bad', 32: 'ok', 92: 'ok', 33: 'warn', 93: 'warn' };
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if (ch === '\r') { col = 0; continue; }
    if (ch === '\b') { col = Math.max(0, col - 1); continue; }
    if (ch === '\x1b') {
      const m = /^\[([0-9;?]*)([@-~])/.exec(s.slice(k + 1));
      if (m) {
        if (m[2] === 'm') for (const p of (m[1] || '0').split(';')) { const v = +p || 0; if (sgr[v]) cur = sgr[v]; else if (v === 0 || v === 39) cur = ''; }
        k += m[0].length;
      } else k++;
      continue;
    }
    if ((ch < ' ' && ch !== '\t') || ch === '\x7f') continue;
    // 一行只有一個顏色：看第一個看得到的字（\e[31mERROR\e[0m: … 是紅的；只有中間一段有顏色的不上色）
    if (!seen && ch !== ' ' && ch !== '\t') { seen = true; color = cur; }
    row[col++] = ch;
  }
  for (let i = 0; i < row.length; i++) if (row[i] == null) row[i] = ' ';
  return { t: row.join(''), color };
}
