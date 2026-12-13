// coreutils 9.4 的 seq 與 tr（src/seq.c、src/tr.c）：參數照 glibc 的 getopt_long、錯誤訊息與結束狀態照原始碼；
// seq 的數字照 glibc 的 printf 印（BigInt 算精確的十進位、四捨六入五成雙），tr 照位元組處理（Ubuntu 的 tr 沒有多位元組的修補）

const Q = (s) => `‘${s}’`;
const TRY = (p) => `Try '${p} --help' for more information.`;
const HELP_OPT = ['      --help        display this help and exit', '      --version     output version information and exit'];
/** coreutils 的 emit_ancillary_info：LC_MESSAGES 不是 en_ 開頭（C.UTF-8 也算）就有 Report any translation bugs 那一行 */
export const ANCILLARY = (p) => ['', 'GNU coreutils online help: <https://www.gnu.org/software/coreutils/>', 'Report any translation bugs to <https://translationproject.org/team/>', `Full documentation <https://www.gnu.org/software/coreutils/${p}>`,
  `or available locally via: info '(coreutils) ${p} invocation'`];
const VERSION = (p, by) => [`${p} (GNU coreutils) 9.4`, 'Copyright (C) 2023 Free Software Foundation, Inc.', 'License GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.',
  'This is free software: you are free to change and redistribute it.', 'There is NO WARRANTY, to the extent permitted by law.', '', `Written by ${by}.`];

/**
 * glibc 的 getopt_long，optstring 開頭是 '+'：遇到第一個不是選項的參數就停（後面都是運算元）。
 * short：{ 字母: 0 沒有參數 / 1 要參數 }；long：[[名稱, 代號, 0 / 1]]；neg(a)：這個參數直接當運算元（seq 的負數）。
 * 回傳 { opts: [[代號, 值]], ops } 或 { err }（印完要接 Try，結束狀態 1）；--help / --version 一遇到就回傳（後面的不看）
 */
export function getoptLong(prog, args, short, long, neg = () => false) {
  const opts = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (neg(a)) return { opts, ops: args.slice(k) };
    if (a === '--') return { opts, ops: args.slice(k + 1) };
    if (a.startsWith('--')) {
      const eq = a.indexOf('='), name = eq < 0 ? a.slice(2) : a.slice(2, eq), val = eq < 0 ? null : a.slice(eq + 1);
      const exact = long.find((x) => x[0] === name), cands = exact ? [exact] : long.filter((x) => x[0].startsWith(name));
      if (!cands.length) return { err: `${prog}: unrecognized option '${a}'` };
      if (cands.length > 1) return { err: `${prog}: option '--${name}' is ambiguous; possibilities:${cands.map((x) => ` '--${x[0]}'`).join('')}` };
      const [full, id, has] = cands[0];
      if (!has && val != null) return { err: `${prog}: option '--${full}' doesn't allow an argument` };
      let v = val;
      if (has && v == null) { if (k + 1 >= args.length) return { err: `${prog}: option '--${full}' requires an argument` }; v = args[++k]; }
      opts.push([id, v]);
      if (id === 'help' || id === 'version') return { opts, ops: [] };
      continue;
    }
    if (a.length < 2 || a[0] !== '-') return { opts, ops: args.slice(k) };
    for (let j = 1; j < a.length; j++) {
      const ch = a[j];
      if (!(ch in short)) return { err: `${prog}: invalid option -- '${ch}'` };
      if (!short[ch]) { opts.push([ch, null]); continue; }
      if (j + 1 < a.length) opts.push([ch, a.slice(j + 1)]);
      else if (k + 1 < args.length) opts.push([ch, args[++k]]);
      else return { err: `${prog}: option requires an argument -- '${ch}'` };
      break;
    }
  }
  return { opts, ops: [] };
}

// ───────────────────────── printf（glibc 的 %f %e %g %a） ─────────────────────────
// 數值一律是精確的 m × 2^e（m 是非負的 BigInt）：double 是 53 位元的尾數，long double（bash 的 printf 用 strtold）是 64 位元

/** 正的有限 double 拆成 { m, e }：m × 2^e */
export function decompose(x) {
  if (x === 0) return { m: 0n, e: 0 };
  const v = new DataView(new ArrayBuffer(8));
  v.setFloat64(0, x);
  const hi = v.getUint32(0), lo = v.getUint32(4), ex = (hi >>> 20) & 0x7ff;
  let m = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  if (ex) m |= 1n << 52n;
  return { m, e: (ex || 1) - 1075 };
}
/** num / den 四捨六入五成雙（glibc 的 printf 照目前的捨入模式：預設是 round-to-nearest-even） */
export const divRound = (num, den) => { let q = num / den; const r2 = 2n * (num % den); if (r2 > den || (r2 === den && (q & 1n))) q += 1n; return q; };
/** round(v × 10^k)；k 可以是負的；v 是 { m, e } 或非負的 double（seq 的 seq_fast） */
function scaled(v0, k) {
  const v = typeof v0 === 'number' ? decompose(v0) : v0;
  let num = v.m, den = 1n;
  if (v.e >= 0) num <<= BigInt(v.e); else den <<= BigInt(-v.e);
  if (k >= 0) num *= 10n ** BigInt(k); else den *= 10n ** BigInt(-k);
  return divRound(num, den);
}
/** log10(v) 的估計（決定 %e 的指數從哪裡開始試） */
const log10Of = (v) => { const s = v.m.toString(2).length, top = Number(v.m >> BigInt(Math.max(0, s - 53))); return Math.log10(top) + (Math.max(0, s - 53) + v.e) * LOG10_2; };
const LOG10_2 = Math.log10(2);
function fixed(v, p, alt) {
  const s = scaled(v, p).toString();
  if (!p) return s + (alt ? '.' : '');
  const d = s.padStart(p + 1, '0');
  return `${d.slice(0, d.length - p)}.${d.slice(d.length - p)}`;
}
/** %e 的數字與指數：{ d（p + 1 位）, E } */
function sci(v, p) {
  if (v.m === 0n) return { d: '0'.repeat(p + 1), E: 0 };
  let E = Math.floor(log10Of(v));
  for (let n = 0; n < 4; n++) {
    const q = scaled(v, p - E), d = q.toString();
    if (d.length > p + 1) { E++; continue; }
    if (d.length < p + 1) { E--; continue; }
    return { d, E };
  }
  const d = scaled(v, p - E).toString();
  return { d: d.slice(0, p + 1).padEnd(p + 1, '0'), E };
}
const expo = (E, up) => `${up ? 'E' : 'e'}${E < 0 ? '-' : '+'}${String(Math.abs(E)).padStart(2, '0')}`;
function expForm(v, p, alt, up) {
  const { d, E } = sci(v, p);
  return d[0] + (p || alt ? '.' : '') + d.slice(1) + expo(E, up);
}
/** %g：精確度 P（0 當成 1）；指數 X 在 [-4, P) 用 %f，不然 %e；沒有 # 的話拿掉小數後面的 0 */
function general(v, P, alt, up) {
  P = P || 1;
  const { E } = sci(v, P - 1);
  let s = P > E && E >= -4 ? fixed(v, P - 1 - E, alt) : expForm(v, P - 1, alt, up);
  if (!alt) {
    const k = s.search(/[eE]/), m = k < 0 ? s : s.slice(0, k), tail = k < 0 ? '' : s.slice(k);
    s = (m.includes('.') ? m.replace(/0+$/, '').replace(/\.$/, '') : m) + tail;
  }
  return s;
}
/** %La（x86 的 long double：64 位元的尾數，第一個十六進位數字是 8 到 f，例如 1 → 0x8p-3） */
function hexForm(v, p, alt, up) {
  let lead, rest, E;
  if (v.m === 0n) { lead = 0n; rest = 0n; E = 0; } else {
    let { m, e } = v;
    const sh = 64 - m.toString(2).length;
    m <<= BigInt(sh); e -= sh;
    lead = m >> 60n; rest = m & ((1n << 60n) - 1n); E = e + 60;
  }
  let frac = rest.toString(16).padStart(15, '0');
  if (p == null) frac = v.m === 0n ? '' : frac.replace(/0+$/, '');
  else if (p < 15) {
    let q = divRound(rest, 1n << BigInt(4 * (15 - p)));
    if (q >> BigInt(4 * p)) { q = 0n; lead += 1n; }
    frac = p ? q.toString(16).padStart(p, '0') : '';
  } else frac = frac.padEnd(p, '0');
  const s = `0x${lead.toString(16)}${frac || alt ? '.' : ''}${frac}p${E < 0 ? '-' : '+'}${Math.abs(E)}`;
  return up ? s.toUpperCase() : s;
}
/**
 * 一個轉換：spec = { flags, width, prec（null 是沒寫）, conv }；x = { neg, kind（'num' | 'inf' | 'nan'）, v（{ m, e }） }。
 * inf / nan 不補 0（glibc 補空白），nan 的正負號照符號位元（-nan）
 */
export function cfmtV(spec, x) {
  const { flags, width, prec, conv } = spec, up = conv === conv.toUpperCase(), alt = flags.includes('#'), fin = x.kind === 'num';
  let body;
  if (x.kind === 'inf') body = up ? 'INF' : 'inf';
  else if (x.kind === 'nan') body = up ? 'NAN' : 'nan';
  else if (/[fF]/.test(conv)) body = fixed(x.v, prec ?? 6, alt);
  else if (/[eE]/.test(conv)) body = expForm(x.v, prec ?? 6, alt, up);
  else if (/[gG]/.test(conv)) body = general(x.v, prec ?? 6, alt, up);
  else body = hexForm(x.v, prec, alt, up);
  const sign = x.neg ? '-' : flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '';
  const len = sign.length + body.length;
  if (width <= len) return sign + body;
  if (flags.includes('-')) return (sign + body).padEnd(width);
  if (flags.includes('0') && fin) {
    const pre = /^0x/i.test(body) ? body.slice(0, 2) : '';
    return sign + pre + body.slice(pre.length).padStart(width - len + body.length - pre.length, '0');
  }
  return (sign + body).padStart(width);
}
/** double 的轉換（seq 用的） */
export function cfmt(spec, x) {
  const neg = x < 0 || Object.is(x, -0), a = Math.abs(x);
  return cfmtV(spec, Number.isNaN(x) ? { neg: false, kind: 'nan' } : !Number.isFinite(a) ? { neg, kind: 'inf' } : { neg, kind: 'num', v: decompose(a) });
}

// ───────────────────────── seq ─────────────────────────

export const SEQ_HELP = ['Usage: seq [OPTION]... LAST', '  or:  seq [OPTION]... FIRST LAST', '  or:  seq [OPTION]... FIRST INCREMENT LAST',
  'Print numbers from FIRST to LAST, in steps of INCREMENT.', '', 'Mandatory arguments to long options are mandatory for short options too.',
  '  -f, --format=FORMAT      use printf style floating-point FORMAT', '  -s, --separator=STRING   use STRING to separate numbers (default: \\n)',
  '  -w, --equal-width        equalize width by padding with leading zeroes', ...HELP_OPT, '',
  'If FIRST or INCREMENT is omitted, it defaults to 1.  That is, an', 'omitted INCREMENT defaults to 1 even when LAST is smaller than FIRST.',
  'The sequence of numbers ends when the sum of the current number and', 'INCREMENT would become greater than LAST.',
  'FIRST, INCREMENT, and LAST are interpreted as floating point values.', 'INCREMENT is usually positive if FIRST is smaller than LAST, and',
  'INCREMENT is usually negative if FIRST is greater than LAST.', 'INCREMENT must not be 0; none of FIRST, INCREMENT and LAST may be NaN.',
  "FORMAT must be suitable for printing one argument of type 'double';", 'it defaults to %.PRECf if FIRST, INCREMENT, and LAST are all fixed point',
  'decimal numbers with maximum precision PREC, and to %g otherwise.', ...ANCILLARY('seq')];
export const SEQ_VERSION = VERSION('seq', 'Ulrich Drepper');
/** 一次最多印幾個數字（真的 seq 會一直印下去：seq inf） */
export const SEQ_MAX = 100000;
const PMAX = 2147483647; // INT_MAX：「沒有固定的精確度」

/** C 語系的 strtold 整個字串都要讀完（xstrtold）；回傳數值或 null */
export function strtold(s) {
  const m = /^[ \t\n\v\f\r]*([+-]?)(.*)$/s.exec(s), sign = m[1] === '-' ? -1 : 1, t = m[2];
  if (/^(inf|infinity)$/i.test(t)) return sign * Infinity;
  if (/^nan(\([0-9A-Za-z_]*\))?$/i.test(t)) return NaN;
  const h = /^0[xX]([0-9a-fA-F]*)(?:\.([0-9a-fA-F]*))?(?:[pP]([+-]?\d+))?$/.exec(t);
  if (h && (h[1] || h[2])) {
    const digits = (h[1] || '') + (h[2] || ''), shift = -4 * (h[2] || '').length + (h[3] ? parseInt(h[3], 10) : 0);
    let v = 0;
    for (const d of digits) v = v * 16 + parseInt(d, 16);
    return sign * v * 2 ** shift;
  }
  if (/^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return sign * Number(t);
  return null;
}

/** seq.c 的 scan_arg：數值、寬度、精確度（PMAX 是不固定） */
function scanArg(arg) {
  const value = strtold(arg);
  if (value == null) return { err: `seq: invalid floating point argument: ${Q(arg)}` };
  if (Number.isNaN(value)) return { err: `seq: invalid ${Q('not-a-number')} argument: ${Q(arg)}` };
  const a = arg.replace(/^[ \t\n\v\f\r+]*/, '');
  let width = 0, precision = PMAX;
  const dp = a.indexOf('.');
  if (dp < 0 && !a.includes('p')) precision = 0;
  if (!/[xX]/.test(a) && Number.isFinite(value)) {
    let frac = 0;
    width = a.length;
    if (dp >= 0) {
      const rest = a.slice(dp + 1), k = rest.search(/[eE]/);
      frac = k < 0 ? rest.length : k;
      precision = frac;
      width += frac === 0 ? -1 : (dp === 0 || !/\d/.test(a[dp - 1])) ? 1 : 0;
    }
    let e = a.indexOf('e');
    if (e < 0) e = a.indexOf('E');
    if (e >= 0) {
      let exponent = parseInt(a.slice(e + 1), 10) || 0;
      precision += exponent < 0 ? -exponent : -Math.min(precision, exponent);
      width -= a.length - e;
      if (exponent < 0) {
        if (dp >= 0) { if (e === dp + 1) width++; } else width++;
        exponent = -exponent;
      } else {
        if (dp >= 0 && precision === 0 && frac) width--;
        exponent -= Math.min(frac, exponent);
      }
      width += exponent;
    }
  }
  return { value, width, precision };
}

/** seq.c 的 long_double_format：檢查 -f 的格式；回傳 { pre, spec, post } 或 { err } */
export function seqFormat(fmt) {
  const lit = (s) => s.split('%%').join('%');
  let i = 0;
  while (!(fmt[i] === '%' && fmt[i + 1] !== '%')) {
    if (i >= fmt.length) return { err: `seq: format ${Q(fmt)} has no % directive` };
    i += fmt[i] === '%' ? 2 : 1;
  }
  const start = i;
  i++;
  const fl = /^[-+#0 ']*/.exec(fmt.slice(i))[0]; i += fl.length;
  const wd = /^\d*/.exec(fmt.slice(i))[0]; i += wd.length;
  let prec = null;
  if (fmt[i] === '.') { i++; const p = /^\d*/.exec(fmt.slice(i))[0]; i += p.length; prec = p ? parseInt(p, 10) : 0; }
  if (fmt[i] === 'L') i++;
  if (i >= fmt.length) return { err: `seq: format ${Q(fmt)} ends in %` };
  if (!'efgaEFGA'.includes(fmt[i])) return { err: `seq: format ${Q(fmt)} has unknown %${fmt[i]} directive` };
  const conv = fmt[i], end = ++i;
  for (; i < fmt.length; i += fmt[i] === '%' ? 2 : 1) if (fmt[i] === '%' && fmt[i + 1] !== '%') return { err: `seq: format ${Q(fmt)} has too many % directives` };
  return { pre: lit(fmt.slice(0, start)), spec: { flags: fl, width: wd ? parseInt(wd, 10) : 0, prec, conv }, post: lit(fmt.slice(end)) };
}

const bytes = (s) => new TextEncoder().encode(s).length;

/**
 * seq [OPTION]... [FIRST [INCREMENT]] LAST。回傳 { out: [行], err: [行], code, hint }（hint：印到 SEQ_MAX 個就停了）
 */
export function seqCmd(args) {
  const r = getoptLong('seq', args, { f: 1, s: 1, w: 0 }, [['format', 'f', 1], ['separator', 's', 1], ['equal-width', 'w', 0], ['help', 'help', 0], ['version', 'version', 0]],
    (a) => a[0] === '-' && /^[.\d]$/.test(a[1] || ''));
  const usage = (...m) => ({ out: [], err: [...m, TRY('seq')], code: 1 });
  if (r.err) return usage(r.err);
  let fmt = null, sep = '\n', w = false;
  for (const [o, v] of r.opts) {
    if (o === 'help') return { out: SEQ_HELP, err: [], code: 0, info: true };
    if (o === 'version') return { out: SEQ_VERSION, err: [], code: 0, info: true };
    if (o === 'f') fmt = v; else if (o === 's') sep = v; else if (o === 'w') w = true;
  }
  const ops = r.ops, n = ops.length;
  if (n < 1) return usage('seq: missing operand');
  if (n > 3) return usage(`seq: extra operand ${Q(ops[3])}`);
  let layout = null;
  if (fmt != null) {
    layout = seqFormat(fmt);
    if (layout.err) return { out: [], err: [layout.err], code: 1 };
  }
  if (layout && w) return usage('seq: format string may not be specified when printing equal width strings');
  const emit = (nums) => {
    const text = nums.join(sep) + '\n', lines = text.split('\n');
    lines.pop();
    return lines;
  };
  // seq_fast：都是正整數的字串（間隔 1 到 200）、沒有 -w / -f、分隔字元是一個位元組 —— 用字串加法，多大的整數都精確
  const dig = (s) => /^\d+$/.test(s ?? '');
  const fastOk = !w && !layout && bytes(sep) === 1;
  const fast = (a, step, b) => {
    const nums = [];
    let hint = false;
    if (b == null || a <= b) for (let x = a; b == null || x <= b; x += step) { if (nums.length >= SEQ_MAX) { hint = true; break; } nums.push(x.toString()); }
    return { out: nums.length ? emit(nums) : [], err: [], code: 0, hint };
  };
  if (fastOk && dig(ops[0]) && (n === 1 || dig(ops[1])) && (n < 3 || (dig(ops[1]) && +ops[1] > 0 && +ops[1] <= 200 && dig(ops[2])))) {
    const [a, st, b] = n === 1 ? ['1', '1', ops[0]] : n === 2 ? [ops[0], '1', ops[1]] : ops;
    return fast(BigInt(a), BigInt(st), BigInt(b));
  }
  let first = { value: 1, width: 1, precision: 0 }, step = { value: 1, width: 1, precision: 0 }, last = scanArg(ops[0]);
  if (last.err) return usage(last.err);
  if (n > 1) {
    first = last;
    last = scanArg(ops[1]);
    if (last.err) return usage(last.err);
    if (n > 2) {
      step = last;
      if (step.value === 0) return usage(`seq: invalid Zero increment value: ${Q(ops[1])}`);
      last = scanArg(ops[2]);
      if (last.err) return usage(last.err);
    }
  }
  // 第二次檢查（數字讀完以後）：%.0Lf 印出來是 -0 的不走這條（seq -0 1 印 -0）
  if (fastOk && first.precision === 0 && step.precision === 0 && last.precision === 0 && Number.isFinite(first.value) && first.value >= 0 && last.value >= 0
    && !Object.is(first.value, -0) && !Object.is(last.value, -0)
    && step.value > 0 && step.value <= 200) {
    return fast(scaled(first.value, 0), scaled(step.value, 0), Number.isFinite(last.value) ? scaled(last.value, 0) : null);
  }
  if (!layout) {
    // get_default_format
    const prec = Math.max(first.precision, step.precision);
    let spec = { flags: '', width: 0, prec: null, conv: 'g' };
    if (prec !== PMAX && last.precision !== PMAX) {
      if (w) {
        const fw = first.width + (prec - first.precision) + (first.precision === 0 && prec ? 1 : 0);
        let lw = last.width + (prec - last.precision);
        if (last.precision && prec === 0) lw--;
        if (last.precision === 0 && prec) lw++;
        spec = { flags: '0', width: Math.max(fw, lw), prec, conv: 'f' };
      } else spec = { flags: '', width: 0, prec, conv: 'f' };
    }
    layout = { pre: '', spec, post: '' };
  }
  const show = (x) => layout.pre + cfmt(layout.spec, x) + layout.post;
  const core = (x) => cfmt(layout.spec, x);
  // print_numbers：x = FIRST + i × INCREMENT（不是一直加，誤差不會累積）；剛超過 LAST、印出來卻等於 LAST 的那一個也印（0 0.1 1 的 1.0）
  const f = first.value, s = step.value, l = last.value, nums = [];
  let hint = false;
  let out = s < 0 ? f < l : l < f;
  if (!out) {
    let x = f;
    for (let i = 1; ; i++) {
      if (nums.length >= SEQ_MAX) { hint = true; break; }
      const x0 = x;
      nums.push(show(x));
      x = f + i * s;
      out = s < 0 ? x < l : l < x;
      if (out) {
        const xs = core(x), xv = strtold(xs);
        if (!(xv === l && core(x0) !== xs)) break;
      }
    }
  }
  return { out: nums.length ? emit(nums) : [], err: [], code: 0, hint };
}

// ───────────────────────── tr ─────────────────────────

export const TR_HELP = ['Usage: tr [OPTION]... STRING1 [STRING2]', 'Translate, squeeze, and/or delete characters from standard input,',
  'writing to standard output.  STRING1 and STRING2 specify arrays of', 'characters ARRAY1 and ARRAY2 that control the action.', '',
  '  -c, -C, --complement    use the complement of ARRAY1', '  -d, --delete            delete characters in ARRAY1, do not translate',
  '  -s, --squeeze-repeats   replace each sequence of a repeated character', '                            that is listed in the last specified ARRAY,',
  '                            with a single occurrence of that character', '  -t, --truncate-set1     first truncate ARRAY1 to length of ARRAY2', ...HELP_OPT, '',
  'ARRAYs are specified as strings of characters.  Most represent themselves.', 'Interpreted sequences are:', '',
  '  \\NNN            character with octal value NNN (1 to 3 octal digits)', '  \\\\              backslash', '  \\a              audible BEL',
  '  \\b              backspace', '  \\f              form feed', '  \\n              new line', '  \\r              return', '  \\t              horizontal tab',
  '  \\v              vertical tab', '  CHAR1-CHAR2     all characters from CHAR1 to CHAR2 in ascending order',
  '  [CHAR*]         in ARRAY2, copies of CHAR until length of ARRAY1', '  [CHAR*REPEAT]   REPEAT copies of CHAR, REPEAT octal if starting with 0',
  '  [:alnum:]       all letters and digits', '  [:alpha:]       all letters', '  [:blank:]       all horizontal whitespace', '  [:cntrl:]       all control characters',
  '  [:digit:]       all digits', '  [:graph:]       all printable characters, not including space', '  [:lower:]       all lower case letters',
  '  [:print:]       all printable characters, including space', '  [:punct:]       all punctuation characters', '  [:space:]       all horizontal or vertical whitespace',
  '  [:upper:]       all upper case letters', '  [:xdigit:]      all hexadecimal digits', '  [=CHAR=]        all characters which are equivalent to CHAR', '',
  'Translation occurs if -d is not given and both STRING1 and STRING2 appear.', '-t is only significant when translating.  ARRAY2 is extended to length of',
  'ARRAY1 by repeating its last character as necessary.  Excess characters', 'of ARRAY2 are ignored.  Character classes expand in unspecified order;',
  'while translating, [:lower:] and [:upper:] may be used in pairs to', 'specify case conversion.  Squeezing occurs after translation or deletion.', ...ANCILLARY('tr')];
export const TR_VERSION = VERSION('tr', 'Jim Meyering');

// C.UTF-8 的 ctype：0x80 以上的位元組都不屬於任何一類
const isUp = (c) => c >= 65 && c <= 90, isLo = (c) => c >= 97 && c <= 122, isDi = (c) => c >= 48 && c <= 57;
const CLASS = {
  alnum: (c) => isUp(c) || isLo(c) || isDi(c), alpha: (c) => isUp(c) || isLo(c), blank: (c) => c === 9 || c === 32, cntrl: (c) => c < 32 || c === 127,
  digit: isDi, graph: (c) => c > 32 && c < 127, lower: isLo, print: (c) => c >= 32 && c < 127,
  punct: (c) => c > 32 && c < 127 && !(isUp(c) || isLo(c) || isDi(c)), space: (c) => (c >= 9 && c <= 13) || c === 32, upper: isUp,
  xdigit: (c) => isDi(c) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102),
};
const classChars = (name) => { const o = []; for (let c = 0; c < 256; c++) if (CLASS[name](c)) o.push(c); return o; };
/** make_printable_char（範圍的錯誤訊息）：看得到的字照印，其他的是三位數的八進位 */
const printable = (c) => (c >= 32 && c < 127 ? String.fromCharCode(c) : '\\' + c.toString(8).padStart(3, '0'));
/** make_printable_str（類別名稱、重複次數）：\a \b \f \n \r \t \v 用跳脫，反斜線印一個 */
const printableStr = (arr) => arr.map((c) => ({ 7: '\\a', 8: '\\b', 12: '\\f', 10: '\\n', 13: '\\r', 9: '\\t', 11: '\\v', 92: '\\' })[c] ?? printable(c)).join('');

/** tr.c 的 unquote：位元組與「是不是跳脫來的」；警告放進 warn */
function unquote(str, warn) {
  const s = [...new TextEncoder().encode(str)], b = [], esc = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== 92) { b.push(s[i]); esc.push(false); continue; }
    if (i + 1 >= s.length) { warn.push('tr: warning: an unescaped backslash at end of string is not portable'); b.push(92); esc.push(false); continue; }
    const n = s[++i], ch = String.fromCharCode(n);
    let c = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11 }[ch];
    if (c == null && n >= 48 && n <= 55) {
      c = n - 48;
      const o = (k) => (s[k] >= 48 && s[k] <= 55 ? s[k] - 48 : -1);
      if (o(i + 1) >= 0) {
        c = 8 * c + o(i + 1); i++;
        if (o(i + 1) >= 0) {
          if (8 * c + o(i + 1) < 256) { c = 8 * c + o(i + 1); i++; }
          else {
            const d = String.fromCharCode(s[i - 1], s[i], s[i + 1]);
            warn.push(`tr: warning: the ambiguous octal escape \\${d} is being`, `\tinterpreted as the 2-byte sequence \\0${d.slice(0, 2)}, ${d[2]}`);
          }
        }
      }
    }
    b.push(c ?? n); esc.push(true);
  }
  return { b, esc };
}

/** build_spec_list：把一個字串變成元素 [{ t: 'c' | 'r' | 'cls' | 'eq' | 'rep', … }]；回傳 { list } 或 { err } */
function specList(es) {
  const { b, esc } = es, len = b.length, list = [];
  const is = (i, c) => i < len && b[i] === c.charCodeAt(0) && !esc[i];
  const closing = (from, c) => { for (let i = from; i + 1 < len; i++) if (is(i, c) && is(i + 1, ']')) return i; return -1; };
  const starDigitsClose = (i) => {
    if (!is(i, '*')) return false;
    for (let k = i + 1; k < len; k++) if (esc[k] || !(b[k] >= 48 && b[k] <= 57)) return is(k, ']');
    return false;
  };
  /** find_bracketed_repeat：[c*n]、[c*]；回傳 { c, n, end } / null（不是） / { err } */
  const repeat = (start) => {
    if (!is(start + 1, '*')) return null;
    for (let i = start + 2; i < len && !esc[i]; i++) {
      if (b[i] !== 93) continue;
      const ds = b.slice(start + 2, i).map((x) => String.fromCharCode(x)).join('');
      let n = 0;
      if (ds) {
        const ok = ds[0] === '0' ? /^[0-7]+$/.test(ds) : /^\d+$/.test(ds);
        n = ok ? (ds[0] === '0' ? parseInt(ds, 8) : Number(ds)) : NaN;
        if (!ok || !Number.isSafeInteger(n)) return { err: `tr: invalid repeat count ${Q(printableStr(b.slice(start + 2, i)))} in [c*n] construct` };
      }
      return { c: b[start], n, end: i };
    }
    return null;
  };
  let i = 0;
  while (i + 2 < len) {
    if (is(i, '[')) {
      let tryRepeat = true;
      if (is(i + 1, ':') || is(i + 1, '=')) {
        const d = String.fromCharCode(b[i + 1]), k = closing(i + 2, d);
        if (k >= 0) {
          const opnd = b.slice(i + 2, k);
          if (!opnd.length) return { err: d === ':' ? "tr: missing character class name '[::]'" : "tr: missing equivalence class character '[==]'" };
          const name = opnd.map((x) => String.fromCharCode(x)).join('');
          if (d === ':' ? Object.hasOwn(CLASS, name) : opnd.length === 1) {
            list.push(d === ':' ? { t: 'cls', name } : { t: 'eq', c: opnd[0] });
            i = k + 2;
            continue;
          }
          if (!starDigitsClose(i + 2)) return { err: d === ':' ? `tr: invalid character class ${Q(printableStr(opnd))}` : `tr: ${printableStr(opnd)}: equivalence class operand must be a single character` };
        }
      }
      if (tryRepeat) {
        const r = repeat(i + 1);
        if (r && r.err) return r;
        if (r) { list.push({ t: 'rep', c: r.c, n: r.n }); i = r.end + 1; continue; }
      }
    }
    if (is(i + 1, '-')) {
      if (b[i] > b[i + 2]) return { err: `tr: range-endpoints of '${printable(b[i])}-${printable(b[i + 2])}' are in reverse collating sequence order` };
      list.push({ t: 'r', a: b[i], z: b[i + 2] });
      i += 3;
    } else list.push({ t: 'c', c: b[i++] });
  }
  for (; i < len; i++) list.push({ t: 'c', c: b[i] });
  return { list };
}
const elLen = (e) => (e.t === 'r' ? e.z - e.a + 1 : e.t === 'cls' ? classChars(e.name).length : e.t === 'rep' ? e.n : 1);
const elChars = (e) => (e.t === 'r' ? Array.from({ length: e.z - e.a + 1 }, (_, k) => e.a + k) : e.t === 'cls' ? classChars(e.name) : e.t === 'rep' ? null : [e.c]);
/** 第 k 個字元（元素可能是很長的 [c*n]，不展開） */
const charAt = (list, k) => { for (const e of list) { const n = elLen(e); if (k < n) return e.t === 'rep' ? e.c : elChars(e)[k]; k -= n; } return -1; };
const setOf = (list) => { const s = new Set(); for (const e of list) { if (e.t === 'rep') s.add(e.c); else for (const c of elChars(e)) s.add(c); } return s; };

/**
 * tr 的參數：回傳 { ok: true, run(bytes) → bytes, warn: [行] } 或 { ok: false, err: [行], status }（--help / --version 是 { info: [行] }）
 */
export function trParse(args) {
  const r = getoptLong('tr', args, { A: 0, c: 0, C: 0, d: 0, s: 0, t: 0 },
    [['complement', 'c', 0], ['delete', 'd', 0], ['squeeze-repeats', 's', 0], ['truncate-set1', 't', 0], ['help', 'help', 0], ['version', 'version', 0]]);
  const usage = (...m) => ({ ok: false, err: [...m, TRY('tr')], status: 1 });
  if (r.err) return usage(r.err);
  let comp = false, del = false, sq = false, trunc = false;
  for (const [o] of r.opts) {
    if (o === 'help') return { ok: true, info: TR_HELP };
    if (o === 'version') return { ok: true, info: TR_VERSION };
    if (o === 'c' || o === 'C') comp = true; else if (o === 'd') del = true; else if (o === 's') sq = true; else if (o === 't') trunc = true;
  }
  const ops = r.ops, n = ops.length, translating = n === 2 && !del;
  const min = 1 + (del === sq ? 1 : 0), max = 1 + (del <= sq ? 1 : 0);
  if (n < min) {
    if (!n) return usage('tr: missing operand');
    return usage(`tr: missing operand after ${Q(ops[n - 1])}`, sq ? 'Two strings must be given when both deleting and squeezing repeats.' : 'Two strings must be given when translating.');
  }
  if (n > max) return usage(`tr: extra operand ${Q(ops[max])}`, ...(n === 2 ? ['Only one string may be given when deleting without squeezing repeats.'] : []));
  const warn = [], fail = (m) => ({ ok: false, err: [...warn, ...m.split('\n')], status: 1 });
  const p1 = specList(unquote(ops[0], warn));
  if (p1.err) return fail(p1.err);
  let p2 = null;
  if (n === 2) { p2 = specList(unquote(ops[1], warn)); if (p2.err) return fail(p2.err); }
  // validate
  const s1 = p1.list, s2 = p2 && p2.list;
  if (s1.some((e) => e.t === 'rep' && !e.n)) return fail('tr: the [c*] repeat construct may not appear in string1');
  const set1 = setOf(s1);
  const len1 = comp ? 256 - set1.size : s1.reduce((a, e) => a + elLen(e), 0);
  if (s2) {
    const ind = s2.filter((e) => e.t === 'rep' && !e.n);
    let len2 = s2.reduce((a, e) => a + elLen(e), 0);
    if (len1 >= len2 && ind.length === 1) { ind[0].n = len1 - len2; len2 = len1; }
    if (ind.length > 1) return fail('tr: only one [c*] repeat construct may appear in string2');
    if (translating) {
      if (s2.some((e) => e.t === 'eq')) return fail('tr: [=c=] expressions may not appear in string2 when translating');
      if (s2.some((e) => e.t === 'cls' && e.name !== 'upper' && e.name !== 'lower')) return fail("tr: when translating, the only character classes that may appear in\nstring2 are 'upper' and 'lower'");
      // validate_case_classes：string2 的 [:upper:] / [:lower:] 要對到 string1 同一個位置開始的 [:upper:] / [:lower:]
      if (!comp && s2.some((e) => e.t === 'cls')) {
        const starts = new Map();
        let k = 0;
        for (const e of s1) { starts.set(k, e); k += elLen(e); }
        k = 0;
        for (const e of s2) {
          if (k > len1) break;
          if (e.t === 'cls') { const a = starts.get(k); if (!a || a.t !== 'cls' || (a.name !== 'upper' && a.name !== 'lower')) return fail('tr: misaligned [:upper:] and/or [:lower:] construct'); }
          k += elLen(e);
        }
      }
      if (len1 > len2 && !trunc) {
        if (!len2) return fail('tr: when not truncating set1, string2 must be non-empty');
        const t = s2[s2.length - 1];
        if (t.t === 'cls') return fail('tr: when translating with string1 longer than string2,\nthe latter string must not end with a character class');
        s2.push({ t: 'rep', c: t.t === 'r' ? t.z : t.c, n: len1 - len2 });
        len2 = len1;
      }
      if (comp && s1.some((e) => e.t === 'cls')) {
        const c0 = charAt(s2, 0);
        let same = len2 === len1;
        for (let j = 0; same && j < len2; j++) same = charAt(s2, j) === c0;
        if (!same) return fail('tr: when translating with complemented character classes,\nstring2 must map all characters in the domain to one');
      }
    } else if (ind.length) return fail('tr: the [c*] construct may appear in string2 only when translating');
  }
  const inSet = (set, c) => (comp ? !set.has(c) : set.has(c));
  let xlate = null, delSet = null, sqSet = null;
  if (translating) {
    xlate = Array.from({ length: 256 }, (_, c) => c);
    if (comp) {
      let j = 0;
      for (let c = 0; c < 256; c++) if (!set1.has(c)) { const d = charAt(s2, j++); if (d < 0) break; xlate[c] = d; }
    } else {
      // 照順序對應（後面的蓋過前面的）；[c*n] 不展開：同一個字對到它最後一個位置
      let k = 0;
      const len2 = s2.reduce((a, e) => a + elLen(e), 0);
      for (const e of s1) {
        if (k >= len2) break;
        if (e.t === 'rep') { const last = Math.min(k + e.n, len2) - 1; if (last >= k) xlate[e.c] = charAt(s2, last); k += e.n; continue; }
        for (const c of elChars(e)) { if (k >= len2) break; xlate[c] = charAt(s2, k++); }
      }
    }
    if (sq) sqSet = setOf(s2);
  } else if (del) { delSet = set1; if (sq) sqSet = setOf(s2); }
  else sqSet = comp ? new Set([...Array(256).keys()].filter((c) => !set1.has(c))) : set1;
  const delOn = !!delSet;
  return {
    ok: true, warn,
    run(input) {
      const out = [];
      let prev = -1;
      for (let c of input) {
        if (delOn && inSet(delSet, c)) continue;
        if (xlate) c = xlate[c];
        if (sqSet && c === prev && sqSet.has(c)) continue;
        out.push(c);
        prev = c;
      }
      return out;
    },
  };
}

/**
 * 管線裡的 tr：行（{ t, c, nonl }）變成位元組流（每一行後面是 \n，nonl 的那一行沒有）處理完再切回行；
 * 最後沒有換行的那一段：還沒讀完（final 是 false）的時候先不印，讀完了是 nonl 的一行。行數沒變的話保留每一行原本的顏色
 */
export function trLines(t, lines, final) {
  const enc = new TextEncoder(), parts = [];
  for (const l of lines) { parts.push(...enc.encode(l.t)); if (!l.nonl) parts.push(10); }
  const text = new TextDecoder().decode(new Uint8Array(t.run(parts))), seg = text.split('\n'), tail = seg.pop();
  const same = seg.length + (tail && final ? 1 : 0) === lines.length;
  const out = seg.map((s, k) => ({ t: s, c: same ? lines[k].c : 'pre' }));
  if (tail && final) out.push({ t: tail, c: same ? lines[lines.length - 1].c : 'pre', nonl: true });
  return out;
}
