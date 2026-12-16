// PCRE2（10.42，Ubuntu 24.04 的 libpcre2-8）的比對，只做 nmap-service-probes 用得到的那些語法，連「走了幾步」都照 PCRE2 的直譯器數：
//   nmap 對每一條 match 規則設了 match limit 100000（service_scan.cc 的 pcre2_set_match_limit），超過就是 PCRE2_ERROR_MATCHLIMIT ——
//   當成沒有比對到，-d 或 -vv 時印「Warning: Hit PCRE_ERROR_MATCHLIMIT when probing for service …」。
//   會指數回溯的規則（像 (?:[^<]+|<(?!/head>))*?）在 JavaScript 的 RegExp 裡會跑不完，這裡一定停得下來。
// 照 pcre2_match.c 數的地方（RMATCH，每一個起點重新從 0 開始數）：
//   進入 match() 一次；整個樣式外面那一層的每一個分支；括號（不捕捉、只有一個分支以外）除了最後一個分支以外的每一個分支；
//   捕捉的括號、atomic、會配到空字串的重複括號、lookaround 的每一個分支；單一字元的重複往回退的每一個位置（貪婪）或每多吃一個之前（非貪婪）；
//   括號的 ?、*、{n,m} 的 BRAZERO / BRAMINZERO，以及每多重複一次的 KETRMAX / KETRMIN。
// 編譯時照 pcre2_auto_possess.c 把後面接不上的單一字元重複改成佔有式（不回退），比對前照 pcre2_match.c 先做起點的檢查：
//   錨定（^、\A、dotall 的 .* 開頭）、第一個字元的集合、最短長度、一定要出現的最後一個字元（req_cu：找不到就直接不比）。
// 字元一律當成一個位元組（回應用 latin1 的字串表示）；不分大小寫只認 ASCII 的英文字母（PCRE2 預設的字元表）。

export const MATCH_LIMIT = 100000;
/** exec 撞到 match limit 時回傳的值 */
export const LIMIT = Symbol('PCRE2_ERROR_MATCHLIMIT');
const REQ_CU_MAX = 5000;

// ───────────────────────── 字元集合（256 個位元） ─────────────────────────
const newSet = () => new Uint32Array(8);
const setHas = (s, c) => (s[c >>> 5] >>> (c & 31)) & 1;
const setAdd = (s, c) => { s[c >>> 5] |= 1 << (c & 31); };
const setRange = (s, a, b) => { for (let c = a; c <= b; c++) setAdd(s, c); };
const setOr = (s, t) => { for (let k = 0; k < 8; k++) s[k] |= t[k]; };
const setNot = (s) => { const t = newSet(); for (let k = 0; k < 8; k++) t[k] = ~s[k]; return t; };
const setDisjoint = (a, b) => { for (let k = 0; k < 8; k++) if (a[k] & b[k]) return false; return true; };
const setCount = (s) => { let n = 0; for (let c = 0; c < 256; c++) n += setHas(s, c); return n; };
const setOf = (...cs) => { const s = newSet(); for (const c of cs) setAdd(s, c); return s; };
const isAlpha = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const flip = (c) => (isAlpha(c) ? c ^ 32 : c);
function fold(s) { const t = newSet(); setOr(t, s); for (let c = 65; c <= 122; c++) if (isAlpha(c) && setHas(s, c)) setAdd(t, flip(c)); return t; }
const CLS = (() => {
  const d = newSet(); setRange(d, 48, 57);
  const w = newSet(); setRange(w, 48, 57); setRange(w, 65, 90); setRange(w, 97, 122); setAdd(w, 95);
  const s = setOf(9, 10, 11, 12, 13, 32);
  const h = setOf(9, 32, 0xa0);
  const v = setOf(10, 11, 12, 13, 0x85);
  return { d, w, s, h, v, D: setNot(d), W: setNot(w), S: setNot(s), H: setNot(h), V: setNot(v) };
})();
const POSIX = {
  alpha: [[65, 90], [97, 122]], digit: [[48, 57]], alnum: [[48, 57], [65, 90], [97, 122]], space: [[9, 13], [32, 32]], xdigit: [[48, 57], [65, 70], [97, 102]],
  upper: [[65, 90]], lower: [[97, 122]], punct: [[33, 47], [58, 64], [91, 96], [123, 126]], print: [[32, 126]], graph: [[33, 126]], cntrl: [[0, 31], [127, 127]],
  blank: [[9, 9], [32, 32]], word: [[48, 57], [65, 90], [97, 122], [95, 95]], ascii: [[0, 127]],
};

// ───────────────────────── 剖析 ─────────────────────────
// 節點：{ t: 'set', s }（一個字元）、{ t: 'seq', items }、{ t: 'grp', kind: 'bra'|'cap'|'once'|'la'|'nla'|'lb'|'nlb', n, br: [seq] }、
// { t: 'rep', min, max, mode: 'g'|'l'|'p', item }、{ t: 'bol' }、{ t: 'eol' }（$、\Z）、{ t: 'sod' }、{ t: 'eod' }、{ t: 'wb' }、{ t: 'nwb' }、{ t: 'ref', n }
class PcreError extends Error {}
function parse(src, flags) {
  let i = 0, ncap = 0;
  const opt = { i: flags.includes('i'), s: flags.includes('s') };
  const code = (k) => src.charCodeAt(k);
  const lit = (c, o) => ({ t: 'set', s: o.i && isAlpha(c) ? setOf(c, flip(c)) : setOf(c) });
  function hexEsc() { // i 指向 x 後面
    if (src[i] === '{') { const e = src.indexOf('}', i); const v = parseInt(src.slice(i + 1, e), 16); i = e + 1; if (!(v <= 255)) throw new PcreError('\\x{} > 255'); return v; }
    let v = 0, n = 0;
    while (n < 2 && /[0-9a-fA-F]/.test(src[i] || '')) { v = v * 16 + parseInt(src[i], 16); i++; n++; }
    return v;
  }
  // 跳脫字元：回傳 { set } 或 { node }
  function escape(inClass, o) {
    const c = src[i++];
    if (c === undefined) throw new PcreError('\\ at end');
    switch (c) {
      case 'd': case 'D': case 'w': case 'W': case 's': case 'S': case 'h': case 'H': case 'v': case 'V': return { set: CLS[c] };
      case 'n': return { ch: 10 }; case 'r': return { ch: 13 }; case 't': return { ch: 9 }; case 'f': return { ch: 12 }; case 'e': return { ch: 27 }; case 'a': return { ch: 7 };
      case 'x': return { ch: hexEsc() };
      case 'c': { const x = code(i++); return { ch: (x >= 97 && x <= 122 ? x - 32 : x) ^ 64 }; }
      case '0': { let v = 0, n = 0; while (n < 2 && /[0-7]/.test(src[i] || '')) { v = v * 8 + +src[i++]; n++; } return { ch: v }; }
      default: break;
    }
    if (/[1-9]/.test(c)) {
      let d = c;
      while (/[0-9]/.test(src[i] || '')) d += src[i++];
      if (!inClass && (+d < 10 || +d <= ncapTotal)) return { node: { t: 'ref', n: +d } };
      // 八進位
      i -= d.length - 1;
      let v = 0, n = 0, k = i - 1;
      while (n < 3 && /[0-7]/.test(src[k] || '')) { v = v * 8 + +src[k++]; n++; }
      if (!n) return { ch: code(i - 1) };
      i = k;
      return { ch: v & 255 };
    }
    if (!inClass) {
      if (c === 'b') return { node: { t: 'wb' } };
      if (c === 'B') return { node: { t: 'nwb' } };
      if (c === 'A') return { node: { t: 'sod' } };
      if (c === 'Z') return { node: { t: 'eol' } };
      if (c === 'z') return { node: { t: 'eod' } };
      if (c === 'R') return { node: newlineSeq() };
      if ('GKXCpPNkgu'.includes(c)) throw new PcreError('unsupported \\' + c);
    } else if (c === 'b') return { ch: 8 };
    else if ('pPXRNCu'.includes(c)) throw new PcreError('unsupported \\' + c + ' in class');
    if (/[A-Za-z]/.test(c) && !'ELlUQ'.includes(c)) throw new PcreError('unknown escape \\' + c);
    return { ch: code(i - 1) };
  }
  function newlineSeq() {
    const s = (...cs) => ({ t: 'set', s: setOf(...cs) });
    return { t: 'grp', kind: 'once', br: [{ t: 'seq', items: [s(13), s(10)] }, { t: 'seq', items: [s(10, 11, 12, 13, 0x85)] }] };
  }
  function cls(o) { // i 指向 [ 後面
    let neg = false;
    const s = newSet();
    if (src[i] === '^') { neg = true; i++; }
    let first = true;
    for (;;) {
      if (i >= src.length) throw new PcreError('missing ]');
      let c = src[i];
      if (c === ']' && !first) { i++; break; }
      first = false;
      if (c === '[' && src[i + 1] === ':') {
        const e = src.indexOf(':]', i + 2);
        let name = src.slice(i + 2, e), pneg = false;
        if (name[0] === '^') { pneg = true; name = name.slice(1); }
        const t = newSet();
        for (const [a, b] of POSIX[name] || (() => { throw new PcreError('posix ' + name); })()) setRange(t, a, b);
        setOr(s, pneg ? setNot(t) : t);
        i = e + 2;
        continue;
      }
      if (c === '\\' && src[i + 1] === 'Q') { // \Q…\E
        const e = src.indexOf('\\E', i + 2);
        for (const ch of src.slice(i + 2, e < 0 ? src.length : e)) setAdd(s, ch.charCodeAt(0));
        i = e < 0 ? src.length : e + 2;
        continue;
      }
      if (c === '\\' && src[i + 1] === 'E') { i += 2; continue; }
      let lo;
      i++;
      if (c === '\\') { const e = escape(true, o); if (e.set) { setOr(s, e.set); continue; } lo = e.ch; } else lo = c.charCodeAt(0);
      if (src[i] === '-' && src[i + 1] !== ']' && i + 1 < src.length) {
        const save = i;
        i++;
        let hi;
        c = src[i];
        if (c === '[' && src[i + 1] === ':') { i = save; setAdd(s, lo); continue; }
        i++;
        if (c === '\\') { const e = escape(true, o); if (e.set) { setAdd(s, lo); setAdd(s, 45); setOr(s, e.set); continue; } hi = e.ch; } else hi = c.charCodeAt(0);
        if (hi < lo) throw new PcreError('range out of order');
        setRange(s, lo, hi);
        continue;
      }
      setAdd(s, lo);
    }
    const f = o.i ? fold(s) : s;
    return { t: 'set', s: neg ? setNot(f) : f };
  }
  function quant(node) {
    const c = src[i];
    let min, max;
    if (c === '*') { min = 0; max = Infinity; i++; }
    else if (c === '+') { min = 1; max = Infinity; i++; }
    else if (c === '?') { min = 0; max = 1; i++; }
    else if (c === '{') {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(src.slice(i));
      if (!m) return node;
      min = +m[1]; max = m[2] ? (m[3] === '' ? Infinity : +m[3]) : min;
      i += m[0].length;
    } else return node;
    let mode = 'g';
    if (src[i] === '?') { mode = 'l'; i++; } else if (src[i] === '+') { mode = 'p'; i++; }
    if (node.t === 'bol' || node.t === 'eol' || node.t === 'sod' || node.t === 'eod' || node.t === 'wb' || node.t === 'nwb') return min === 0 ? { t: 'seq', items: [] } : node; // PCRE 允許重複斷言（最多一次）
    return { t: 'rep', min, max, mode, item: node };
  }
  function alternation(o, endCh) {
    const br = [];
    let items = [];
    const oo = { ...o };
    for (;;) {
      if (i >= src.length) { if (endCh) throw new PcreError('missing )'); br.push({ t: 'seq', items }); return br; }
      const c = src[i];
      if (c === ')') { if (!endCh) throw new PcreError('unmatched )'); i++; br.push({ t: 'seq', items }); return br; }
      if (c === '|') { i++; br.push({ t: 'seq', items }); items = []; continue; }
      let node;
      if (c === '(') {
        i++;
        let kind = 'cap', n = 0, sub = oo;
        if (src[i] === '?') {
          const r = src.slice(i);
          if (r.startsWith('?:')) { kind = 'bra'; i += 2; }
          else if (r.startsWith('?>')) { kind = 'once'; i += 2; }
          else if (r.startsWith('?=')) { kind = 'la'; i += 2; }
          else if (r.startsWith('?!')) { kind = 'nla'; i += 2; }
          else if (r.startsWith('?<=')) { kind = 'lb'; i += 3; }
          else if (r.startsWith('?<!')) { kind = 'nlb'; i += 3; }
          else if (/^\?P?<[A-Za-z_]\w*>/.test(r) || /^\?'[A-Za-z_]\w*'/.test(r)) { i = src.indexOf(src[i + 1] === 'P' ? '>' : r[1] === "'" ? "'" : '>', i + 3) + 1; }
          else if (r.startsWith('?#')) { i = src.indexOf(')', i) + 1; continue; }
          else {
            const m = /^\?([a-zA-Z]*)(?:-([a-zA-Z]*))?([):])/.exec(r);
            if (!m) throw new PcreError('group syntax');
            const set = { ...oo };
            for (const f of m[1]) { if (f === 'i') set.i = true; else if (f === 's') set.s = true; else throw new PcreError('flag ' + f); }
            for (const f of m[2] || '') { if (f === 'i') set.i = false; else if (f === 's') set.s = false; else throw new PcreError('flag ' + f); }
            i += m[0].length;
            if (m[3] === ')') { Object.assign(oo, set); continue; } // (?i) 從這裡到這一層結束
            kind = 'bra'; sub = set;
          }
        }
        if (kind === 'cap') n = ++ncap;
        node = { t: 'grp', kind, n, br: alternation(sub, true) };
      } else if (c === '[') { i++; node = cls(oo); }
      else if (c === '\\') {
        if (src[i + 1] === 'Q') {
          const e = src.indexOf('\\E', i + 2);
          const s = src.slice(i + 2, e < 0 ? src.length : e);
          i = e < 0 ? src.length : e + 2;
          if (!s) continue;
          for (let k = 0; k < s.length - 1; k++) items.push(lit(s.charCodeAt(k), oo));
          node = lit(s.charCodeAt(s.length - 1), oo);
        } else if (src[i + 1] === 'E') { i += 2; continue; }
        else { i++; const e = escape(false, oo); node = e.node || (e.set ? { t: 'set', s: e.set } : lit(e.ch, oo)); }
      } else if (c === '.') { i++; node = { t: 'set', s: oo.s ? setNot(newSet()) : setNot(setOf(10)) }; }
      else if (c === '^') { i++; node = { t: 'bol' }; }
      else if (c === '$') { i++; node = { t: 'eol' }; }
      else if (c === '*' || c === '+' || c === '?') throw new PcreError('quantifier does not follow a repeatable item');
      else { i++; node = lit(c.charCodeAt(0), oo); }
      items.push(quant(node));
    }
  }
  // 先數有幾個捕捉的括號（\10 這種是反向參照還是八進位要看這個）
  const ncapTotal = (() => { let n = 0; for (let k = 0; k < src.length; k++) { if (src[k] === '\\') { k++; continue; } if (src[k] === '(' && (src[k + 1] !== '?' || /^\(\?P?<[A-Za-z_]/.test(src.slice(k)) || src.startsWith("(?'", k))) n++; } return n; })();
  const br = alternation(opt, false);
  return { root: { t: 'grp', kind: 'top', n: 0, br }, ncap };
}

// ───────────────────────── 分析：長度、第一個字元、能不能配到空字串 ─────────────────────────
function minLen(n) {
  switch (n.t) {
    case 'set': return 1;
    case 'seq': return n.items.reduce((a, x) => a + minLen(x), 0);
    case 'grp': return n.kind === 'la' || n.kind === 'nla' || n.kind === 'lb' || n.kind === 'nlb' ? 0 : Math.min(...n.br.map(minLen));
    case 'rep': return n.min * minLen(n.item);
    default: return 0; // 斷言、反向參照（可能是空的）
  }
}
/** 固定長度（lookbehind 用）：不是固定的回傳 -1 */
function fixLen(n) {
  switch (n.t) {
    case 'set': return 1;
    case 'seq': { let a = 0; for (const x of n.items) { const l = fixLen(x); if (l < 0) return -1; a += l; } return a; }
    case 'grp': {
      if (n.kind === 'la' || n.kind === 'nla' || n.kind === 'lb' || n.kind === 'nlb') return 0;
      const ls = n.br.map(fixLen);
      return ls.every((l) => l === ls[0]) ? ls[0] : -1;
    }
    case 'rep': { const l = fixLen(n.item); return l >= 0 && n.min === n.max ? l * n.min : -1; }
    case 'ref': return -1;
    default: return 0;
  }
}
const canEmpty = (n) => minLen(n) === 0;
/** 一個序列從 k 開始可能的第一個字元（null：不知道，可能是任何東西或空字串） */
function firstSet(items, k = 0) {
  const s = newSet();
  for (; k < items.length; k++) {
    const n = items[k];
    if (n.t === 'set') { setOr(s, n.s); return s; }
    if (n.t === 'rep') {
      const f = firstOf(n.item);
      if (!f) return null;
      setOr(s, f);
      if (n.min > 0 && !canEmpty(n.item)) return s;
      continue;
    }
    if (n.t === 'grp' && (n.kind === 'bra' || n.kind === 'cap' || n.kind === 'once')) {
      for (const b of n.br) { const f = firstSet(b.items); if (!f) return null; setOr(s, f); }
      if (!canEmpty(n)) return s;
      return null; // 可能是空的括號：保守一點
    }
    if (n.t === 'bol' || n.t === 'sod') continue;
    return null;
  }
  return null; // 整個可能是空的
}
const firstOf = (n) => (n.t === 'set' ? n.s : n.t === 'seq' ? firstSet(n.items) : n.t === 'grp' && n.kind !== 'la' && n.kind !== 'nla' && n.kind !== 'lb' && n.kind !== 'nlb' ? firstSet([n]) : null);
/** 錨定：每一個分支都從 ^ / \A 開始，或是 dotall 的 .*（pcre2_compile.c 的 is_anchored） */
function anchored(items) {
  const n = items[0];
  if (!n) return false;
  if (n.t === 'bol' || n.t === 'sod') return true;
  if (n.t === 'grp' && (n.kind === 'bra' || n.kind === 'cap' || n.kind === 'once')) return n.br.every((b) => anchored(b.items));
  if (n.t === 'rep' && n.min === 0 && n.max === Infinity && n.mode !== 'l' && n.item.t === 'set' && setCount(n.item.s) === 256) return true;
  return false;
}
/** 只能從行首開始（非 dotall 的 .* 開頭：is_startline） */
function startline(items) {
  const n = items[0];
  if (!n) return false;
  if (n.t === 'grp' && (n.kind === 'bra' || n.kind === 'cap' || n.kind === 'once')) return n.br.every((b) => startline(b.items));
  return n.t === 'rep' && n.min === 0 && n.max === Infinity && n.mode !== 'l' && n.item.t === 'set' && setCount(n.item.s) === 255 && !setHas(n.item.s, 10);
}
/**
 * 一定要出現的最後一個字元（req_cu）：序列裡最後一個一定要配的單一字元（不分大小寫的話是一對）；括號的每個分支都一樣才算。
 * 回傳 { s（字元集合）, j（在序列裡的位置） }
 */
const litSet = (s) => { const n = setCount(s); return n === 1 || (n === 2 && isCasePair(s)); };
function reqOf(items) {
  let r = null;
  for (let j = 0; j < items.length; j++) {
    const n = items[j];
    let x = null;
    if (n.t === 'set') x = litSet(n.s) ? n.s : null;
    else if (n.t === 'rep' && n.min > 0 && n.item.t === 'set') x = litSet(n.item.s) ? n.item.s : null;
    else if (n.t === 'grp' && (n.kind === 'bra' || n.kind === 'cap' || n.kind === 'once')) x = grpReq(n);
    else if (n.t === 'rep' && n.min > 0 && n.item.t === 'grp' && (n.item.kind === 'bra' || n.item.kind === 'cap' || n.item.kind === 'once')) x = grpReq(n.item);
    if (x) r = { s: x, j };
  }
  return r;
}
function grpReq(g) {
  const rs = g.br.map((b) => reqOf(b.items));
  if (rs.some((x) => !x)) return null;
  return rs.every((x) => x.s.every((v, k) => v === rs[0].s[k])) ? rs[0].s : null;
}
function isCasePair(s) { for (let c = 65; c <= 90; c++) if (setHas(s, c) && setHas(s, c + 32)) return true; return false; }

// ───────────────────────── 自動改成佔有式（pcre2_auto_possess.c） ─────────────────────────
// 單一字元的重複：後面接的東西一定配不到它能配的字元，就不必回退
function autoPossess(root) {
  // ctx：從裡面往外的一串 { items, k（下一個）, grp（所在的括號）, rep（括號外面的重複） }
  function walk(node, ctx) {
    if (node.t === 'seq') { node.items.forEach((x, k) => walk(x, [{ items: node.items, k: k + 1, grp: null }, ...ctx])); return; }
    if (node.t === 'grp') { for (const b of node.br) walk(b, [{ items: [], k: 0, grp: node, rep: node.rep || null }, ...ctx]); return; }
    if (node.t === 'rep') {
      if (node.item.t === 'set' && node.mode !== 'p' && node.min !== node.max) {
        if (follows(node.item.s, node.mode === 'g', ctx, 0, false)) node.mode = 'p';
      } else if (node.item.t === 'grp') { node.item.rep = node; walk(node.item, ctx); }
      else walk(node.item, ctx);
    }
  }
  // 從 ctx[d] 的下一個東西往後看：都配不到 base 的字元（而且遇到一定要配一個字元的東西）就是 true
  function follows(base, greedy, ctx, d, entered) {
    for (; d < ctx.length; d++) {
      const { items, k, grp, rep } = ctx[d];
      if (grp) {
        // 括號的結尾：重複的括號（KETRMAX / KETRMIN）不行；斷言與 atomic 可以（沒有從前面進來的話）；其他的跳過括號往後看
        if (grp.kind === 'top') return greedy;
        if (rep && rep.max === Infinity) return false; // KETRMAX / KETRMIN：後面可能是再一次
        if (!greedy) return false;
        if (grp.kind === 'la' || grp.kind === 'nla' || grp.kind === 'lb' || grp.kind === 'nlb' || grp.kind === 'once') return !entered;
        continue;
      }
      for (let j = k; j < items.length; j++) {
        const r = compare(base, greedy, items[j], items, j, ctx, d, entered);
        if (r === true) return true;
        if (r === false) return false;
        if (r === 'entered') entered = true;
      }
    }
    return greedy;
  }
  // 'skip'：這一個配得到空字串，而且和 base 不衝突，繼續看下一個
  function compare(base, greedy, n, items, j, ctx, d, entered) {
    if (n.t === 'set') return setDisjoint(base, n.s);
    if (n.t === 'rep' && n.item.t === 'set') { if (!setDisjoint(base, n.item.s)) return false; return n.min > 0 ? true : 'skip'; }
    if (n.t === 'grp' && (n.kind === 'bra' || n.kind === 'cap' || n.kind === 'once') && !n.rep) {
      // 每一個分支（加上括號後面的東西）都要成立
      const rest = [{ items, k: j + 1, grp: null }, ...ctx.slice(d + 1)];
      // 前面的分支是另外遞迴（entered_a_group 從 FALSE 開始），最後一個分支接著做（已經進了括號）
      for (let b = 0; b < n.br.length - 1; b++) if (!follows(base, greedy, [{ items: n.br[b].items, k: 0, grp: null }, { items: [], k: 0, grp: n }, ...rest], 0, false)) return false;
      return follows(base, greedy, [{ items: n.br[n.br.length - 1].items, k: 0, grp: null }, { items: [], k: 0, grp: n }, ...rest], 0, true);
    }
    if (n.t === 'rep' && n.item.t === 'grp' && (n.item.kind === 'bra' || n.item.kind === 'cap' || n.item.kind === 'once') && n.min === 0 && n.max === 1) {
      // BRAZERO：括號後面的東西要成立，括號裡面也要
      const rest = [{ items, k: j + 1, grp: null }, ...ctx.slice(d + 1)];
      if (!follows(base, greedy, rest, 0, false)) return false;
      for (const b of n.item.br) if (!follows(base, greedy, [{ items: b.items, k: 0, grp: null }, { items: [], k: 0, grp: n.item }, ...rest], 0, true)) return false;
      return true;
    }
    return false;
  }
  walk(root, []);
}

// ───────────────────────── 比對（照 pcre2_match.c 數步數） ─────────────────────────
class Limit { }
const HIT = new Limit();

function build(node, st, ctxKind) {
  const rm = () => { if (st.count++ >= st.limit) throw HIT; };
  switch (node.t) {
    case 'set': { const s = node.s; return (i, k) => i < st.n && setHas(s, st.c[i]) === 1 && k(i + 1); }
    case 'seq': {
      const fs = node.items.map((x) => build(x, st));
      if (!fs.length) return (i, k) => k(i);
      if (fs.length === 1) return fs[0];
      let f = fs[fs.length - 1];
      for (let j = fs.length - 2; j >= 0; j--) { const a = fs[j], b = f; f = (i, k) => a(i, (x) => b(x, k)); }
      return f;
    }
    case 'bol': return (i, k) => i === 0 && k(i);
    case 'sod': return (i, k) => i === 0 && k(i);
    case 'eol': return (i, k) => (i === st.n || (i === st.n - 1 && st.c[i] === 10)) && k(i);
    case 'eod': return (i, k) => i === st.n && k(i);
    case 'wb': case 'nwb': {
      const w = CLS.w, want = node.t === 'wb';
      return (i, k) => { const a = i > 0 && setHas(w, st.c[i - 1]) === 1, b = i < st.n && setHas(w, st.c[i]) === 1; return (a !== b) === want && k(i); };
    }
    case 'ref': {
      const a = 2 * node.n, ci = st.ci;
      return (i, k) => {
        const s = st.caps[a], e = st.caps[a + 1];
        if (s < 0) return false;
        const len = e - s;
        if (i + len > st.n) return false;
        for (let x = 0; x < len; x++) { const p = st.c[s + x], q = st.c[i + x]; if (p !== q && !(ci && isAlpha(p) && flip(p) === q)) return false; }
        return k(i + len);
      };
    }
    case 'grp': return group(node, st, rm, ctxKind);
    case 'rep': return repeat(node, st, rm);
    default: throw new PcreError('node ' + node.t);
  }
}
/** 一組括號進去一次：分支一個一個試（哪些分支要數一步照括號的種類） */
function group(g, st, rm, rkind) {
  const brs = g.br.map((b) => build(b, st));
  const last = brs.length - 1;
  const kind = g.kind;
  // 不捕捉的括號：重複而且可能配到空字串的是 SBRA（每個分支都數），不然最後一個分支直接接著做
  const loopAll = kind === 'top' || kind === 'cap' || kind === 'once' || rkind === 'sbra';
  if (kind === 'bra') {
    if (!loopAll) return (i, k) => { for (let b = 0; b < last; b++) { rm(); if (brs[b](i, k)) return true; } return brs[last](i, k); };
    return (i, k) => { for (let b = 0; b <= last; b++) { rm(); if (brs[b](i, k)) return true; } return false; };
  }
  if (kind === 'top') return (i, k) => { for (let b = 0; b <= last; b++) { rm(); if (brs[b](i, k)) return true; } return false; };
  if (kind === 'cap') {
    const a = 2 * g.n;
    return (i, k) => {
      for (let b = 0; b <= last; b++) {
        rm();
        if (brs[b](i, (j) => { const o0 = st.caps[a], o1 = st.caps[a + 1]; st.caps[a] = i; st.caps[a + 1] = j; if (k(j)) return true; st.caps[a] = o0; st.caps[a + 1] = o1; return false; })) return true;
      }
      return false;
    };
  }
  if (kind === 'once') {
    return (i, k) => {
      for (let b = 0; b <= last; b++) {
        rm();
        const snap = st.caps.slice();
        let end = -1;
        if (brs[b](i, (j) => { end = j; return true; })) {
          if (k(end)) return true;
          st.caps.set(snap);
          return false; // 其他分支不再試
        }
      }
      return false;
    };
  }
  if (kind === 'la' || kind === 'lb') {
    const lens = g.br.map(fixLen);
    if (kind === 'lb' && lens.some((l) => l < 0)) throw new PcreError('lookbehind assertion is not fixed length');
    return (i, k) => {
      const snap = st.caps.slice();
      let ok = false;
      for (let b = 0; b <= last && !ok; b++) {
        rm();
        const at = kind === 'lb' ? i - lens[b] : i;
        if (at < 0) continue;
        ok = brs[b](at, (j) => (kind === 'lb' ? j === i : true));
      }
      if (!ok) return false;
      if (k(i)) return true;
      st.caps.set(snap);
      return false;
    };
  }
  if (kind === 'nla' || kind === 'nlb') {
    const lens = g.br.map(fixLen);
    if (kind === 'nlb' && lens.some((l) => l < 0)) throw new PcreError('lookbehind assertion is not fixed length');
    return (i, k) => {
      const snap = st.caps.slice();
      for (let b = 0; b <= last; b++) {
        rm();
        const at = kind === 'nlb' ? i - lens[b] : i;
        if (at < 0) continue;
        if (brs[b](at, (j) => (kind === 'nlb' ? j === i : true))) { st.caps.set(snap); return false; }
      }
      return k(i);
    };
  }
  throw new PcreError('group ' + kind);
}
function repeat(r, st, rm) {
  const { min, max, mode } = r, it = r.item;
  // 單一字元：先吃到最多，再一個一個退（每退一個位置數一步）；非貪婪的每多吃一個之前數一步
  if (it.t === 'set') {
    const s = it.s;
    if (mode === 'p') return (i, k) => { let j = i, c = 0; while (c < max && j < st.n && setHas(s, st.c[j]) === 1) { j++; c++; } return c >= min && k(j); };
    if (mode === 'g') {
      return (i, k) => {
        let j = i, c = 0;
        while (c < min) { if (j < st.n && setHas(s, st.c[j]) === 1) { j++; c++; } else return false; }
        const start = j;
        while (c < max && j < st.n && setHas(s, st.c[j]) === 1) { j++; c++; }
        while (j > start) { rm(); if (k(j)) return true; j--; }
        return k(start);
      };
    }
    return (i, k) => {
      let j = i, c = 0;
      while (c < min) { if (j < st.n && setHas(s, st.c[j]) === 1) { j++; c++; } else return false; }
      for (;;) {
        rm();
        if (k(j)) return true;
        if (c++ >= max) return false;
        if (j < st.n && setHas(s, st.c[j]) === 1) j++; else return false;
      }
    };
  }
  // 括號（或反向參照）：pcre2_compile.c 把 {n,m} 展開成 n 份，再接 m-n 份可有可無的（BRAZERO），沒有上限的最後一份是 KETRMAX
  const g = it.t === 'grp' ? it : { t: 'grp', kind: 'bra', n: 0, br: [{ t: 'seq', items: [it] }] };
  const sbra = g.kind === 'bra' && canEmpty(g) ? 'sbra' : null;
  const enter = group(g, st, rm, sbra);
  const plain = g.kind === 'bra' && !sbra; // OP_BRA：KET 不檢查這一次是不是空的
  const once = (i, k) => enter(i, k);
  // 一份 KETRMAX（貪婪）
  const iterG = (i, k) => enter(i, (j) => { if (plain || j !== i) { rm(); if (iterG(j, k)) return true; } return k(j); });
  // 一份 KETRMIN（非貪婪）
  const iterL = (i, k) => enter(i, (j) => { if (plain || j !== i) { rm(); if (k(j)) return true; return iterL(j, k); } return k(j); });
  let tail;
  if (max === Infinity) {
    if (min === 0) tail = mode === 'l' ? (i, k) => { rm(); if (k(i)) return true; return iterL(i, k); } : (i, k) => { rm(); if (iterG(i, k)) return true; return k(i); };
    else tail = mode === 'l' ? iterL : iterG;
  } else {
    const opt = max - min;
    const chain = (left) => (left === 0 ? null : mode === 'l'
      ? ((nx) => (i, k) => { rm(); if (k(i)) return true; return enter(i, nx ? (j) => nx(j, k) : k); })(chain(left - 1))
      : ((nx) => (i, k) => { rm(); if (enter(i, nx ? (j) => nx(j, k) : k)) return true; return k(i); })(chain(left - 1)));
    tail = chain(opt);
  }
  const need = max === Infinity && min > 0 ? min - 1 : min;
  let f = tail || ((i, k) => k(i));
  for (let c = 0; c < need; c++) { const nx = f; f = (i, k) => once(i, (j) => nx(j, k)); }
  if (mode === 'p') { const inner = f; f = (i, k) => { const snap = st.caps.slice(); let end = -1; if (!inner(i, (j) => { end = j; return true; })) return false; if (k(end)) return true; st.caps.set(snap); return false; }; }
  return f;
}

// 同一個回應會拿去比很多條規則：換成位元組一次就好
let lastStr = null, lastBytes = null;
function bytesOf(str) {
  if (str === lastStr) return lastBytes;
  const c = new Uint8Array(str.length);
  for (let k = 0; k < str.length; k++) c[k] = str.charCodeAt(k) & 255;
  lastStr = str; lastBytes = c;
  return c;
}

/**
 * 編譯一條 nmap 的規則（m|…|si 中間的那一段與旗標）。轉不了的語法丟 PcreError。
 * 回傳的 exec(字串)：比對到 → 像 RegExp 的結果（[整個, $1, …]，index）；沒有 → null；撞到 match limit → LIMIT
 */
export function pcre(src, flags = '', limit = MATCH_LIMIT) {
  const { root, ncap } = parse(src, flags);
  autoPossess(root);
  const st = { c: null, n: 0, caps: new Int32Array(2 * (ncap + 1)), count: 0, limit, ci: flags.includes('i') };
  const top = build(root, st);
  const items = root.br.length === 1 ? root.br[0].items : null;
  const isAnch = root.br.every((b) => anchored(b.items));
  const isLine = !isAnch && root.br.every((b) => startline(b.items));
  let first = newSet();
  for (const b of root.br) { const f = firstSet(b.items); if (!f) { first = null; break; } setOr(first, f); }
  const ml = minLen(root);
  const firstLit = !!(items && items.length && items[0].t === 'set' && litSet(items[0].s));
  // 第一個字元是 first_cu，不是 req_cu：樣式裡只有那一個字元的話沒有 req_cu
  const rq = items ? reqOf(items) : null;
  const req = rq ? (firstLit && rq.j === 0 ? null : rq.s) : grpReq(root);
  return {
    source: src, flags,
    exec(str) {
      const n = str.length, c = bytesOf(str);
      st.c = c; st.n = n;
      let reqAt = -1;
      try {
        for (let start = 0; start <= n; start++) {
          if (isAnch && start > 0) break;
          if (isLine && start > 0 && c[start - 1] !== 10) continue;
          if (first) {
            if (isAnch) { if (start >= n || !setHas(first, c[start])) return null; }
            else { while (start < n && !setHas(first, c[start])) start++; if (start >= n) return null; }
          }
          if (n - start < ml) return null;
          // req_cu：從這個起點（有第一個字元的話是下一個）往後找不到就整個不用比了
          if (req) {
            const p = start + (firstLit ? 1 : 0);
            if (p > reqAt && (n - start < REQ_CU_MAX || (!isAnch && n - start < REQ_CU_MAX * 1000))) {
              let q = -1;
              for (let x = p; x < n; x++) if (setHas(req, c[x])) { q = x; break; }
              if (q < 0) return null;
              reqAt = q;
            }
          }
          st.caps.fill(-1);
          st.count = 1; // 進入 match() 那一次
          let end = -1;
          if (top(start, (j) => { end = j; return true; })) {
            const out = [str.slice(start, end)];
            for (let g = 1; g <= ncap; g++) { const a = st.caps[2 * g], b = st.caps[2 * g + 1]; out.push(a < 0 ? undefined : str.slice(a, b)); }
            out.index = start;
            out.input = str;
            return out;
          }
        }
      } catch (e) {
        if (e === HIT) return LIMIT;
        // 非常深的回溯（每個字元一層的重複括號）：JavaScript 的堆疊不夠，PCRE2 用的是堆積 —— 當成撞到上限
        if (e instanceof RangeError) return LIMIT;
        throw e;
      } finally { st.c = null; }
      return null;
    },
    test(str) { const r = this.exec(str); return r !== null && r !== LIMIT; },
  };
}
export { PcreError };
