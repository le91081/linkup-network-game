// grep -P：PCRE2 10.42（Ubuntu 24.04 的 libpcre2-8）的樣式轉成 JavaScript 的 RegExp。
// 照 grep 3.11 的 Pcompile：C.UTF-8 是 UTF 模式（u 旗標）、PCRE2_DOLLAR_ENDONLY、-i 是 PCRE2_CASELESS、-w 包成 (?<!\w)(?:…)(?!\w)、-x 是 PCRE2_EXTRA_MATCH_LINE；
// 10.42 還沒有 PCRE2_EXTRA_ASCII_BSD，grep 不開 PCRE2_UCP：\d \w \s \b 與 POSIX 類別都只認 ASCII。錯誤訊息照 pcre2_error.c 的 compile_error_texts。
// JavaScript 沒有的：原子群組與佔有量詞用「(?=(?<名>…))\k<名>」做出來，\K 用一個空的具名群組記下位置（d 旗標）再從那裡算比對到的字；
// 遞迴、子程序呼叫、條件式、(?| 、callout、大部分的 (*VERB) 做不到（說沒有模擬）

const ERR = {
  1: '\\ at end of pattern', 2: '\\c at end of pattern', 3: 'unrecognized character follows \\', 4: 'numbers out of order in {} quantifier',
  5: 'number too big in {} quantifier', 6: 'missing terminating ] for character class', 7: 'escape sequence is invalid in character class',
  8: 'range out of order in character class', 9: 'quantifier does not follow a repeatable item', 11: 'unrecognized character after (? or (?-',
  12: 'POSIX named classes are supported only within a class', 13: 'POSIX collating elements are not supported', 14: 'missing closing parenthesis',
  15: 'reference to non-existent subpattern', 18: 'missing ) after (?# comment', 22: 'unmatched closing parenthesis', 25: 'lookbehind assertion is not fixed length',
  26: 'a relative value of zero is not allowed', 30: 'unknown POSIX class name', 34: 'character code point value in \\x{} or \\o{} is too large',
  37: 'PCRE2 does not support \\F, \\L, \\l, \\N{name}, \\U, or \\u', 41: 'unrecognized character after (?P', 42: 'syntax error in subpattern name (missing terminator?)',
  43: 'two named subpatterns have the same name (PCRE2_DUPNAMES not set)', 44: 'subpattern name must start with a non-digit', 46: 'malformed \\P or \\p sequence',
  47: 'unknown property after \\P or \\p', 50: 'invalid range in character class', 55: 'missing opening brace after \\o',
  57: '\\g is not followed by a braced, angle-bracketed, or quoted name/number or by a plain number', 60: '(*VERB) not recognized or malformed', 62: 'subpattern name expected',
  64: 'non-octal character in \\o{} (closing brace missing?)', 67: 'non-hex character in \\x{} (closing brace missing?)', 68: '\\c must be followed by a printable ASCII character',
  69: '\\k is not followed by a braced, angle-bracketed, or quoted name', 71: '\\N is not supported in a class', 73: 'disallowed Unicode code point (>= 0xd800 && <= 0xdfff)',
  78: 'digits missing in \\x{} or \\o{} or \\N{U+}', 94: 'invalid hyphen in option setting', 99: '\\K is not allowed in lookarounds (but see PCRE2_EXTRA_ALLOW_LOOKAROUND_BSK)',
};
class PErr { constructor(n) { this.n = n; } }
class PUnsup { constructor(what) { this.what = what; } }

// 沒有 PCRE2_UCP 的 \s（Perl 的空白，含 VT）、UTF 模式的 \h 與 \v
const SP = '\\t\\n\\v\\f\\r ', HS = '\\t \\u00a0\\u1680\\u180e\\u2000-\\u200a\\u202f\\u205f\\u3000', VS = '\\n\\v\\f\\r\\u0085\\u2028\\u2029';
const POSIX = { alpha: 'A-Za-z', digit: '0-9', alnum: 'A-Za-z0-9', space: SP, upper: 'A-Z', lower: 'a-z', punct: '!-\\/:-@\\[-`{-~', xdigit: '0-9A-Fa-f', blank: ' \\t',
  cntrl: '\\u{0}-\\u{1f}\\u{7f}', graph: '!-~', print: ' -~', word: 'A-Za-z0-9_', ascii: '\\u{0}-\\u{7f}' };
const SYN = new Set('\\^$.*+?()[]{}|/');
const cpEsc = (n) => `\\u{${n.toString(16)}}`;
const ctl = (n) => n < 0x20 || n === 0x7f || (n >= 0x80 && n < 0xa0) || n === 0x2028 || n === 0x2029;
const litEsc = (n) => { const ch = String.fromCodePoint(n); return SYN.has(ch) ? '\\' + ch : ctl(n) ? cpEsc(n) : ch; };
const clsEsc = (n) => { const ch = String.fromCodePoint(n); return '\\]^-['.includes(ch) ? '\\' + ch : ctl(n) ? cpEsc(n) : ch; };
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function translate(pat, icase0) {
  const N = pat.length;
  // (?i) 這種只改一部分的話，不用 i 旗標，自己把字母寫成 [aA]
  const manual = /\(\?\^?[a-zA-Z-]*i/.test(pat);
  let out = '', i = 0, atom = null, nAux = 0, hasK = false;
  const names = [], userNames = new Set();
  const frames = [{ kind: 'top', o: { i: !!icase0, s: false, x: false, xx: false, n: false, U: false }, alts: [], cur: 0, start: 0 }];
  const top = () => frames[frames.length - 1];
  const opt = () => top().o;
  const fold = (n) => {
    const ch = String.fromCodePoint(n), l = ch.toLowerCase(), u = ch.toUpperCase();
    return manual && opt().i && l !== u && [...l].length === 1 && [...u].length === 1 ? [l.codePointAt(0), u.codePointAt(0)] : [n];
  };
  const emit = (s, len, q = 'yes') => { atom = { start: out.length, len, q }; out += s; top().cur += len; };
  const assert = (s) => { atom = { start: out.length, len: 0, q: 'no' }; out += s; };
  const lit = (n) => { const f = fold(n); emit(f.length > 1 ? `[${f.map(clsEsc).join('')}]` : litEsc(n), 1); };
  const charAt = () => { const n = pat.codePointAt(i); i += n > 0xffff ? 2 : 1; return n; };
  const readName = (end) => {
    const e = pat.indexOf(end, i);
    const nm = e < 0 ? pat.slice(i) : pat.slice(i, e);
    if (/^\d/.test(nm)) throw new PErr(44);
    if (e < 0 || !NAME.test(nm)) throw new PErr(nm === '' && e >= 0 ? 62 : 42);
    i = e + end.length;
    return nm;
  };
  const backref = (key) => { emit(`\u0000${key}\u0000`, NaN); };
  const inLook = () => frames.some((f) => f.kind === 'ahead' || f.kind === 'behind');

  /** 反斜線後面：{ ch } 一個字、{ set, neg } 一類字、{ prop, neg }、{ quote } \Q…\E、{ none } \E；外面才有的：{ assert }、{ ref }、{ any } */
  function escape(inClass) {
    if (i >= N) throw new PErr(1);
    const c = pat[i++];
    const SIMPLE = { a: 7, e: 0x1b, f: 12, n: 10, r: 13, t: 9 };
    if (SIMPLE[c] != null) return { ch: SIMPLE[c] };
    const SETS = { d: '0-9', w: 'A-Za-z0-9_', s: SP, h: HS, v: VS };
    if (SETS[c.toLowerCase()] && /[dwshvDWSHV]/.test(c)) return { set: SETS[c.toLowerCase()], neg: c === c.toUpperCase() };
    if (c === 'x') {
      if (pat[i] === '{') {
        let j = i + 1, h = '';
        while (j < N && /[0-9a-fA-F]/.test(pat[j])) h += pat[j++];
        if (pat[j] !== '}') throw new PErr(67);
        if (!h) throw new PErr(78);
        i = j + 1;
        const v = parseInt(h, 16);
        if (v > 0x10ffff) throw new PErr(34);
        if (v >= 0xd800 && v <= 0xdfff) throw new PErr(73);
        return { ch: v };
      }
      let h = '';
      while (h.length < 2 && /[0-9a-fA-F]/.test(pat[i] || '')) h += pat[i++];
      return { ch: h ? parseInt(h, 16) : 0 };
    }
    if (c === 'o') {
      if (pat[i] !== '{') throw new PErr(55);
      let j = i + 1, d = '';
      while (j < N && /[0-7]/.test(pat[j])) d += pat[j++];
      if (pat[j] !== '}') throw new PErr(64);
      if (!d) throw new PErr(78);
      i = j + 1;
      const v = parseInt(d, 8);
      if (v > 0x10ffff) throw new PErr(34);
      return { ch: v };
    }
    if (c === '0') { let d = ''; while (d.length < 2 && /[0-7]/.test(pat[i] || '')) d += pat[i++]; return { ch: parseInt('0' + d, 8) }; }
    if (/[1-9]/.test(c)) {
      if (inClass) {
        if (!/[0-7]/.test(c)) return { ch: c.codePointAt(0) };
        let d = c; while (d.length < 3 && /[0-7]/.test(pat[i] || '')) d += pat[i++];
        return { ch: parseInt(d, 8) };
      }
      // 外面：十進位的數字；小於 10、8 或 9 開頭、或前面已經有這麼多個群組的話是回頭參照，不然最多三位的八進位
      let j = i, d = c;
      while (j < N && /\d/.test(pat[j])) d += pat[j++];
      const n = +d;
      if (n < 10 || c === '8' || c === '9' || n <= names.length) { i = j; return { ref: n }; }
      let o = c; while (o.length < 3 && /[0-7]/.test(pat[i] || '')) o += pat[i++];
      return { ch: parseInt(o, 8) };
    }
    if (c === 'c') {
      if (i >= N) throw new PErr(2);
      const x = pat.codePointAt(i);
      if (x < 0x20 || x > 0x7e) throw new PErr(68);
      i++;
      return { ch: String.fromCharCode(x).toUpperCase().charCodeAt(0) ^ 0x40 };
    }
    if (c === 'p' || c === 'P') {
      let name;
      if (pat[i] === '{') { const e = pat.indexOf('}', i); if (e < 0) throw new PErr(46); name = pat.slice(i + 1, e); i = e + 1; }
      else { if (i >= N) throw new PErr(46); name = pat[i++]; }
      let neg = c === 'P';
      if (name[0] === '^') { neg = !neg; name = name.slice(1); }
      name = name.replace(/[\s-]/g, '');
      if (/^any$/i.test(name)) return { set: '\\s\\S', neg };
      if (!name) throw new PErr(47);
      // 一般類別（L、Lu、Nd、L&）或文字（Greek、Han）：名稱不分大小寫
      const title = name[0].toUpperCase() + name.slice(1).toLowerCase();
      const cands = /^[A-Za-z&]{1,2}$/.test(name) ? [name === 'L&' ? 'LC' : name.toUpperCase() === 'LC' ? 'LC' : title] : [`Script=${name}`, `Script=${title}`];
      const js = cands.find((x) => { try { new RegExp(`\\p{${x}}`, 'u'); return true; } catch { return false; } });
      if (!js) throw new PErr(47);
      return { prop: js, neg };
    }
    if (c === 'Q') {
      const e = pat.indexOf('\\E', i), s = e < 0 ? pat.slice(i) : pat.slice(i, e);
      i = e < 0 ? N : e + 2;
      return { quote: [...s].map((x) => x.codePointAt(0)) };
    }
    if (c === 'E') return { none: true };
    if ('FLlUu'.includes(c)) throw new PErr(37);
    if (c === 'N') {
      if (inClass) throw new PErr(71);
      if (pat[i] === '{') {
        const m = /^\{U\+([0-9a-fA-F]*)\}/.exec(pat.slice(i));
        if (!m) throw new PErr(37);
        if (!m[1]) throw new PErr(78);
        i += m[0].length;
        return { ch: parseInt(m[1], 16) };
      }
      return { set: '\\n', neg: true };
    }
    if (c === 'b' && inClass) return { ch: 8 };
    if ('bBAzZGKRX'.includes(c)) { if (inClass) throw new PErr(7); return { assert: c }; }
    if (c === 'C') { if (inClass) throw new PErr(7); return { set: '\\s\\S', neg: false }; }
    if (c === 'g') {
      if (inClass) throw new PErr(7);
      let m = /^\{(-?\d+)\}/.exec(pat.slice(i)) || /^(-?\d+)/.exec(pat.slice(i));
      if (m) {
        i += m[0].length;
        let n = +m[1];
        if (n === 0) throw new PErr(m[1].startsWith('-') ? 26 : 15);
        if (n < 0) { n = names.length + n + 1; if (n <= 0) throw new PErr(15); }
        return { ref: n };
      }
      m = /^\{([^}]*)\}/.exec(pat.slice(i));
      if (m) { if (!NAME.test(m[1])) throw new PErr(42); i += m[0].length; return { ref: m[1] }; }
      if (pat[i] === '<' || pat[i] === "'") throw new PUnsup('子程序呼叫（\\g<…>）');
      throw new PErr(57);
    }
    if (c === 'k') {
      if (inClass) throw new PErr(7);
      const close = { '<': '>', "'": "'", '{': '}' }[pat[i]];
      if (!close) throw new PErr(69);
      i++;
      return { ref: readName(close) };
    }
    if (/[A-Za-z0-9]/.test(c)) throw new PErr(3);
    i--;
    return { ch: charAt() };
  }

  /** [ … ]：回傳 JavaScript 的寫法；有 [:^digit:]、\D 這種反過來的類別一起放的話改成 (?:…|…) */
  function charClass() {
    let neg = false;
    if (pat[i] === '^') { neg = true; i++; }
    const pos = [], negs = [], o = opt();
    const one = (n) => fold(n).map(clsEsc).join('');
    const foldRange = (a, b) => {
      let s = `${clsEsc(a)}-${clsEsc(b)}`;
      if (manual && o.i) {
        const lo = Math.max(a, 0x61), hi = Math.min(b, 0x7a), LO = Math.max(a, 0x41), HI = Math.min(b, 0x5a);
        if (lo <= hi) s += `${clsEsc(lo - 32)}-${clsEsc(hi - 32)}`;
        if (LO <= HI) s += `${clsEsc(LO + 32)}-${clsEsc(HI + 32)}`;
      }
      return s;
    };
    const item = () => {
      if (pat[i] === '\\') { i++; return escape(true); }
      return { ch: charAt() };
    };
    let first = true;
    for (;;) {
      if (i >= N) throw new PErr(6);
      if (o.xx && (pat[i] === ' ' || pat[i] === '\t')) { i++; continue; }
      if (pat[i] === ']' && !first) { i++; break; }
      first = false;
      if (pat[i] === '[' && ':.='.includes(pat[i + 1] || '#')) {
        const term = pat[i + 1], close = pat.indexOf(term + ']', i + 2), stop = pat.indexOf(']', i + 2);
        if (close >= 0 && (stop < 0 || stop >= close + 1)) {
          if (term !== ':') throw new PErr(13);
          let nm = pat.slice(i + 2, close), nn = false;
          if (nm[0] === '^') { nn = true; nm = nm.slice(1); }
          if (!Object.hasOwn(POSIX, nm)) throw new PErr(30);
          const set = manual && o.i && (nm === 'upper' || nm === 'lower') ? 'A-Za-z' : POSIX[nm];
          (nn ? negs : pos).push(set);
          i = close + 2;
          if (pat[i] === '-' && pat[i + 1] !== ']') throw new PErr(50);
          continue;
        }
      }
      const a = item();
      if (a.none) continue;
      if (a.quote) { for (const n of a.quote) pos.push(one(n)); continue; }
      if (a.set != null || a.prop) {
        if (pat[i] === '-' && i + 1 < N && pat[i + 1] !== ']') throw new PErr(50);
        if (a.prop) pos.push(`\\${a.neg ? 'P' : 'p'}{${a.prop}}`);
        else (a.neg ? negs : pos).push(a.set);
        continue;
      }
      if (pat[i] === '-' && i + 1 < N && pat[i + 1] !== ']') {
        i++;
        const b = item();
        if (b.ch == null) { if (b.set != null || b.prop) throw new PErr(50); throw new PErr(50); }
        if (b.ch < a.ch) throw new PErr(8);
        pos.push(foldRange(a.ch, b.ch));
        continue;
      }
      pos.push(one(a.ch));
    }
    if (!negs.length) return `[${neg ? '^' : ''}${pos.join('')}]`;
    const alts = (pos.length ? [`[${pos.join('')}]`] : []).concat(negs.map((n) => `[^${n}]`)), u = `(?:${alts.join('|')})`;
    return neg ? `(?:(?!${u})[\\s\\S])` : u;
  }

  const open = (kind, prefix, o2, extra = {}) => { frames.push({ kind, o: o2 || { ...opt() }, alts: [], cur: 0, start: out.length, ...extra }); out += prefix; atom = null; };
  const capture = (name, o2) => {
    if (name != null) { if (userNames.has(name)) throw new PErr(43); userNames.add(name); }
    names.push(name ?? `$g${names.length + 1}`);
    open('group', `(?<${names[names.length - 1]}>`, o2);
  };

  while (i < N) {
    const o = opt(), c = pat[i];
    if (o.x && /[ \t\n\v\f\r]/.test(c)) { i++; continue; }
    if (o.x && c === '#') { const e = pat.indexOf('\n', i); i = e < 0 ? N : e + 1; continue; }
    if (c === '\\') {
      i++;
      const e = escape(false);
      if (e.none) continue;
      if (e.ch != null) lit(e.ch);
      else if (e.quote) { for (const n of e.quote) lit(n); }
      else if (e.set != null) emit(`[${e.neg ? '^' : ''}${e.set}]`, 1);
      else if (e.prop) emit(`\\${e.neg ? 'P' : 'p'}{${e.prop}}`, 1);
      else if (e.ref != null) backref(typeof e.ref === 'number' ? `#${e.ref}` : `@${e.ref}`);
      else if (e.assert === 'R') emit('(?:\\r\\n|[\\n\\v\\f\\r\\u0085\\u2028\\u2029])', NaN);
      else if (e.assert === 'X') emit('(?:\\P{M}\\p{M}*)', NaN);
      else if (e.assert === 'K') { if (inLook()) throw new PErr(99); hasK = true; assert(`(?<$K${++nAux}>)`); }
      else assert({ b: '\\b', B: '\\B', A: '^', G: '^', z: '$', Z: '$' }[e.assert]);
      continue;
    }
    if (c === '[') { i++; if (pat[i] === ':' || pat[i] === '.' || pat[i] === '=') { const t = pat[i], e = pat.indexOf(t + ']', i + 1); if (e >= 0 && pat.indexOf(']', i + 1) === e + 1) throw new PErr(t === ':' ? 12 : 13); } emit(charClass(), 1); continue; }
    if (c === '.') { i++; emit(o.s ? '[\\s\\S]' : '[^\\n]', 1); continue; }
    if (c === '^' || c === '$') { i++; assert(c); continue; }
    if (c === '|') { i++; const f = top(); f.alts.push(f.cur); f.cur = 0; out += '|'; atom = null; continue; }
    if (c === ')') {
      i++;
      if (frames.length === 1) throw new PErr(22);
      const f = frames.pop(), alts = [...f.alts, f.cur];
      if (f.kind === 'behind' && alts.some((x) => Number.isNaN(x))) throw new PErr(25);
      const len = f.kind === 'ahead' || f.kind === 'behind' ? 0 : alts.every((x) => x === alts[0]) ? alts[0] : NaN;
      out += f.kind === 'atomic' ? `))\\k<${f.aux}>` : ')';
      // 前後看的與原子群組（做出來是兩段）要再包一層才能加量詞
      atom = { start: f.start, len, q: f.kind === 'ahead' || f.kind === 'behind' || f.kind === 'atomic' ? 'look' : 'yes' };
      top().cur += len;
      continue;
    }
    if (c === '(') {
      i++;
      if (pat[i] === '*') {
        const e = pat.indexOf(')', i), v = e < 0 ? null : pat.slice(i + 1, e);
        if (v == null) throw new PErr(60);
        i = e + 1;
        if (v === 'F' || v === 'FAIL') { assert('(?!)'); continue; }
        throw new PUnsup(`(*${v})`);
      }
      if (pat[i] !== '?') { if (o.n) open('group', '(?:'); else capture(null); continue; }
      i++;
      const d = pat[i];
      if (d === '#') { const e = pat.indexOf(')', i); if (e < 0) throw new PErr(18); i = e + 1; continue; }
      if (d === ':') { i++; open('group', '(?:'); continue; }
      if (d === '=' || d === '!') { i++; open('ahead', `(?${d}`); continue; }
      if (d === '<' && (pat[i + 1] === '=' || pat[i + 1] === '!')) { open('behind', `(?<${pat[i + 1]}`); i += 2; continue; }
      if (d === '<') { i++; capture(readName('>')); continue; }
      if (d === "'") { i++; capture(readName("'")); continue; }
      if (d === 'P') {
        i++;
        if (pat[i] === '<') { i++; capture(readName('>')); continue; }
        if (pat[i] === '=') { i++; backref('@' + readName(')')); continue; }
        if (pat[i] === '>') throw new PUnsup('子程序呼叫（(?P>名稱)）');
        throw new PErr(41);
      }
      if (d === '>') { i++; const aux = `$a${++nAux}`; open('atomic', `(?=(?<${aux}>`, null, { aux }); continue; }
      if (d === '|') throw new PUnsup('(?| 重設群組編號');
      if (d === '(') throw new PUnsup('條件式（(?(…)…|…)）');
      if (d === 'C') throw new PUnsup('callout（(?C…)）');
      if (d === 'R' || d === '&' || /[0-9+]/.test(d || '') || (d === '-' && /[0-9]/.test(pat[i + 1] || ''))) throw new PUnsup('遞迴與子程序呼叫（(?R)、(?1)、(?&名稱)）');
      // (?i)、(?-i)、(?^)、(?i: … )：只改這個群組裡後面的部分
      const o2 = { ...o };
      let on = true, hy = false, j = i;
      if (pat[j] === '^') { Object.assign(o2, { i: false, s: false, x: false, xx: false, n: false }); j++; }
      while (j < N && pat[j] !== ')' && pat[j] !== ':') {
        const l = pat[j];
        if (l === '-') { if (hy) throw new PErr(94); hy = true; on = false; }
        else if (l === 'x' && pat[j + 1] === 'x') { o2.x = o2.xx = on; j++; }
        else if (l === 'x') { o2.x = on; if (!on) o2.xx = false; }
        else if ('isnU'.includes(l)) o2[l] = on;
        else if (l !== 'm' && l !== 'J') throw new PErr(11);
        j++;
      }
      if (j >= N) throw new PErr(11);
      i = j + 1;
      if (pat[j] === ')') { top().o = o2; continue; }
      open('group', '(?:', o2);
      continue;
    }
    if ('*+?{'.includes(c)) {
      let min, max, qs;
      if (c === '{') {
        const m = /^\{(\d+)(?:(,)(\d*))?\}/.exec(pat.slice(i));
        if (!m) { i++; lit(0x7b); continue; }
        min = +m[1]; max = m[2] ? (m[3] === '' ? Infinity : +m[3]) : min;
        if (min > 65535 || (max !== Infinity && max > 65535)) throw new PErr(5);
        if (max < min) throw new PErr(4);
        qs = m[2] ? `{${min},${max === Infinity ? '' : max}}` : `{${min}}`;
        i += m[0].length;
      } else { i++; qs = c; min = c === '+' ? 1 : 0; max = c === '?' ? 1 : Infinity; }
      if (!atom || atom.q === 'no') throw new PErr(9);
      let lazy = false, poss = false;
      if (pat[i] === '?') { lazy = true; i++; } else if (pat[i] === '+') { poss = true; i++; }
      if (o.U && !poss) lazy = !lazy;
      let body = out.slice(atom.start);
      out = out.slice(0, atom.start);
      if (atom.q === 'look') body = `(?:${body})`;
      let piece = body + qs + (lazy ? '?' : '');
      if (poss) { const aux = `$a${++nAux}`; piece = `(?=(?<${aux}>${piece}))\\k<${aux}>`; }
      out += piece;
      const f = top();
      f.cur = f.cur - atom.len + (min === max ? atom.len * min : NaN);
      atom = null;
      continue;
    }
    lit(charAt());
  }
  if (frames.length > 1) throw new PErr(14);
  // 回頭參照最後才換成具名的（群組編號不會被這裡加的輔助群組打亂；往後參照也可以）
  // eslint-disable-next-line no-control-regex
  const src = out.replace(/\u0000([#@])([^\u0000]*)\u0000/g, (_, t, k) => {
    if (t === '#') { if (+k > names.length) throw new PErr(15); return `\\k<${names[+k - 1]}>`; }
    if (!userNames.has(k)) throw new PErr(15);
    return `\\k<${k}>`;
  });
  return { src, flags: 'u' + (icase0 && !manual ? 'i' : '') + (hasK ? 'd' : ''), k: hasK };
}

/** \K：比對到的字從最後一個 \K 的位置開始（RegExp 要有 g 與 d 旗標）。給 grep 的 print_line_middle 用：lastIndex / exec 跟 RegExp 一樣 */
function kExec(re) {
  return {
    lastIndex: 0,
    exec(t) {
      re.lastIndex = this.lastIndex;
      const m = re.exec(t);
      if (!m) return null;
      let start = m.index;
      for (const [k, v] of Object.entries(m.indices.groups || {})) if (k.startsWith('$K') && v && v[0] > start) start = v[0];
      const r = [t.slice(start, m.index + m[0].length)];
      r.index = start;
      this.lastIndex = re.lastIndex;
      return r;
    },
  };
}

/** grep -P 的樣式 → { re（選行用）, reG（找每一段比對到的字用）} 或 { err }（照 grep：PCRE2 的錯誤訊息前面加 grep:） */
export function pcreRegex(pat, o = {}) {
  let p = String(pat);
  if (o.word && !o.line) p = `(?<!\\w)(?:${p})(?!\\w)`;
  try {
    const t = translate(p, !!o.icase);
    const src = o.line ? `^(?:${t.src})$` : t.src;
    const re = new RegExp(src, t.flags), g = new RegExp(src, t.flags + 'g');
    return { re, reG: t.k ? kExec(g) : g };
  } catch (e) {
    if (e instanceof PErr) return { err: `grep: ${ERR[e.n]}` };
    if (e instanceof PUnsup) return { err: `grep: 這個模擬的 -P 沒有 ${e.what}：JavaScript 的 RegExp 做不到（真的 grep 用的 PCRE2 可以）` };
    return { err: 'grep: 這個模擬的 -P 看不懂這個樣式（真的 grep 用的 PCRE2 也許可以）' };
  }
}
