// 主機 bash 的大括號展開與迴圈（照 bash 5.2）：{a,b}、{1..5}、{01..10}、{a..e}、{1..10..3}；
// for NAME in WORDS; do LIST; done、for NAME; do …（沒有 in：位置參數，互動的 shell 是空的）、while / until LIST; do LIST; done、
// if LIST; then LIST; [elif LIST; then LIST;]… [else LIST;] fi、! 指令（結束狀態反過來）、break / continue [N]。
// 這裡只有字串的處理（切開、檢查語法）；執行在 ui/terminal.js 的 runList。
// 算術：(( 式子 )) 與 for (( 初始; 條件; 每一圈 ))（式子在 ui/term-arith.js 算）
import { arithFor } from './term-arith.js';

const META = /[\s|&;<>()]/;

/** s[k] === '(' 的對應 )：引號裡的、\ 後面的不算 */
function matchParen(s, k) {
  let depth = 0, q = '';
  for (let i = k; i < s.length; i++) {
    const ch = s[i];
    if (q === "'") { if (ch === "'") q = ''; continue; }
    if (ch === '\\') { i++; continue; }
    if (q === '"') { if (ch === '"') q = ''; continue; }
    if (ch === "'" || ch === '"') { q = ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i;
  }
  return -1;
}
/** 從 k 開始是 $( … )、$(( … )) 或 `…` 的話，回傳最後一個字元的位置（沒有收尾就是字串的最後）；不是的話 -1 */
export function subEnd(s, k) {
  if (s[k] === '$' && s[k + 1] === '(') { const e = matchParen(s, k + 1); return e < 0 ? s.length - 1 : e; }
  if (s[k] === '`') {
    let e = k + 1;
    while (e < s.length && s[e] !== '`') { if (s[e] === '\\') e++; e++; }
    return e >= s.length ? s.length - 1 : e;
  }
  return -1;
}
/**
 * 一行裡最外層的指令替換：單引號裡的不算，雙引號裡的算。回傳 [{ at, end（不含）, inner, arith（$(( ))）, open（少了 ) 或 `） }]
 */
export function substSpans(s) {
  const out = [];
  let q = '';
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if (q === "'") { if (ch === "'") q = ''; continue; }
    if (ch === '\\') { k++; continue; }
    if (q === '"' && ch === '"') { q = ''; continue; }
    if (!q && (ch === "'" || ch === '"')) { q = ch; continue; }
    const e = subEnd(s, k);
    if (e < 0) continue;
    const tick = ch === '`', close = tick ? s[e] === '`' && e > k : s[e] === ')';
    const inner = tick ? s.slice(k + 1, close ? e : e + 1).replace(/\\([`$\\])/g, (m, c) => c) : s.slice(k + 2, close ? e : e + 1);
    out.push({ at: k, end: e + 1, inner, arith: !tick && s[k + 2] === '(', open: !close });
    k = e;
  }
  return out;
}
/**
 * 一行裡的 $名稱、${名稱}、$?（單引號裡、\ 跳脫的、spans 裡面的不算）：[{ at, end, name }]。
 * 有算術展開的時候照順序先取值（bash 從左到右展開：echo $((x++)) $x 的 $x 是加過的值）
 */
export function varRefs(s, spans = []) {
  const out = [];
  let q = '', si = 0;
  for (let k = 0; k < s.length; k++) {
    while (si < spans.length && spans[si].end <= k) si++;
    if (si < spans.length && k >= spans[si].at) { k = spans[si].end - 1; continue; }
    const ch = s[k];
    if (q === "'") { if (ch === "'") q = ''; continue; }
    if (ch === '\\') { k++; continue; }
    if (q === '"' && ch === '"') { q = ''; continue; }
    if (!q && (ch === "'" || ch === '"')) { q = ch; continue; }
    if (ch !== '$') continue;
    const m = s.slice(k + 1).match(/^(?:\{(\w+|\?)\}|(\w+|\?))/);
    if (m) { out.push({ at: k, end: k + 1 + m[0].length, name: m[1] || m[2] }); k += m[0].length; }
  }
  return out;
}
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 一個字（還帶著引號）裡第一個能展開的大括號：回傳 { pre, alts（還沒展開的各個選項）, post } 或 null */
function braceAt(w) {
  for (let k = 0; k < w.length; k++) {
    const ch = w[k];
    if (ch === '\\') { k++; continue; }
    if (ch === "'" || ch === '"') { const e = closeQuote(w, k); if (e < 0) return null; k = e; continue; }
    { const e = subEnd(w, k); if (e >= 0) { k = e; continue; } }
    // ${…} 是變數，不是大括號展開
    if (ch === '$' && w[k + 1] === '{') { const e = matchBrace(w, k + 1); if (e < 0) return null; k = e; continue; }
    if (ch !== '{') continue;
    const e = matchBrace(w, k);
    if (e < 0) continue;
    const inner = w.slice(k + 1, e), alts = splitCommas(inner);
    if (alts.length > 1) return { pre: w.slice(0, k), alts, post: w.slice(e + 1) };
    const seq = seqOf(inner);
    if (seq) return { pre: w.slice(0, k), alts: seq, post: w.slice(e + 1), lit: true };
  }
  return null;
}
function closeQuote(w, k) {
  const q = w[k];
  for (let i = k + 1; i < w.length; i++) {
    if (q === '"' && w[i] === '\\') { i++; continue; }
    if (w[i] === q) return i;
  }
  return -1;
}
/** 對應的 }（引號裡的、\ 後面的不算）；沒有就是 -1 */
function matchBrace(w, k) {
  let depth = 0;
  for (let i = k; i < w.length; i++) {
    const ch = w[i];
    if (ch === '\\') { i++; continue; }
    if (ch === "'" || ch === '"') { const e = closeQuote(w, i); if (e < 0) return -1; i = e; continue; }
    if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i;
  }
  return -1;
}
/** 最外層的逗號切開（引號裡、裡面那層大括號裡的不算） */
function splitCommas(s) {
  const out = [];
  let depth = 0, cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') { cur += ch + (s[i + 1] ?? ''); i++; continue; }
    if (ch === "'" || ch === '"') { const e = closeQuote(s, i); if (e < 0) { cur += s.slice(i); break; } cur += s.slice(i, e + 1); i = e; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}
/** {1..5}、{5..1}、{01..10}（有一邊補了 0 就照最寬的補）、{1..10..3}（間隔的正負不管）、{a..e}；不合規則的是 null */
function seqOf(s) {
  let m = /^(-?\d+)\.\.(-?\d+)(?:\.\.(-?\d+))?$/.exec(s);
  if (m) {
    const a = +m[1], b = +m[2], step = Math.abs(+(m[3] || 1)) || 1, dir = a <= b ? 1 : -1;
    const zero = (x) => /^-?0\d/.test(x), width = zero(m[1]) || zero(m[2]) ? Math.max(m[1].length, m[2].length) : 0;
    const out = [];
    for (let x = a; dir > 0 ? x <= b : x >= b; x += dir * step) {
      if (out.length >= 100000) break;
      out.push(width ? (x < 0 ? '-' + String(-x).padStart(width - 1, '0') : String(x).padStart(width, '0')) : String(x));
    }
    return out;
  }
  m = /^([A-Za-z])\.\.([A-Za-z])(?:\.\.(-?\d+))?$/.exec(s);
  if (m) {
    const a = m[1].charCodeAt(0), b = m[2].charCodeAt(0), step = Math.abs(+(m[3] || 1)) || 1, dir = a <= b ? 1 : -1, out = [];
    for (let x = a; dir > 0 ? x <= b : x >= b; x += dir * step) out.push(String.fromCharCode(x));
    return out;
  }
  return null;
}

/** 一個字的大括號展開（照 bash 的 brace_expand：前面 + 每一個選項 + 後面，選項與後面再各自展開） */
export function braceExpand(w) {
  const b = braceAt(w);
  if (!b) return [w];
  const out = [];
  for (const a of b.alts) {
    for (const x of b.lit ? [a] : braceExpand(a)) for (const y of braceExpand(b.post)) out.push(b.pre + x + y);
  }
  // 前面那一段也可能還有沒展開的（{a}{b,c} 的 {a} 不展開，展開的是 {b,c}）：已經在 pre 裡，原樣保留
  return out;
}

/**
 * 一行指令的大括號展開：只動「字」（引號、\ 照原樣留給後面處理），運算子與空白原樣；展開成好幾個的用空白隔開。
 * 指令前面的變數設定（X={a,b}）不展開
 */
export function braceLine(text) {
  const s = String(text ?? '');
  if (!s.includes('{')) return s;
  let out = '', k = 0, cmdStart = true;
  while (k < s.length) {
    const ch = s[k];
    if (META.test(ch)) { out += ch; if (/[|&;()]/.test(ch)) cmdStart = true; k++; continue; }
    let e = k;
    while (e < s.length && !META.test(s[e])) {
      { const c = subEnd(s, e); if (c >= 0) { e = c + 1; continue; } }
      if (s[e] === '\\') { e += 2; continue; }
      if (s[e] === "'" || s[e] === '"') { const c = closeQuote(s, e); e = c < 0 ? s.length : c + 1; continue; }
      if (s[e] === '$' && s[e + 1] === '{') { const c = matchBrace(s, e + 1); e = c < 0 ? s.length : c + 1; continue; }
      e++;
    }
    const w = s.slice(k, e);
    const assign = cmdStart && /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(w);
    out += assign ? w : braceExpand(w).join(' ');
    if (!assign) cmdStart = false;
    k = e;
  }
  return out;
}

/** 後面可以直接接 (( 的保留字 */
const DPAREN_AFTER = new Set(['for', 'while', 'until', 'if', 'elif', 'then', 'do', 'else', '!']);
/**
 * s[k] 開始的 ((：parse.y 的 parse_arith_cmd —— 讀到第二個 ( 對應的 )，緊接著還要一個 )。回傳 { end（不含）, open（還沒打完） }；
 * 不是 ((…)) 的話（( (a); (b) ) 這種巢狀的子 shell）回傳 null
 */
function dparenEnd(s, k) {
  const e = matchParen(s, k + 1);
  if (e < 0 || e + 1 >= s.length) return { end: s.length, open: true };
  return s[e + 1] === ')' ? { end: e + 2, open: false } : null;
}
/**
 * 這個指令是不是 (( 式子 ))：回傳 { expr（兩層括號裡面的）, open, rest（)) 後面還有的東西）, next（)) 後面的第一個記號） }，不是的話 null
 */
export function arithCmdOf(text) {
  const s = String(text ?? ''), toks = shTokens(s), t = toks[0];
  if (!t || !t.arith) return null;
  return { expr: t.open ? s.slice(t.at + 2) : t.w.slice(2, -2), open: t.open, rest: s.slice(t.end).trim(), next: toks[1] };
}

/**
 * 切成一個一個的字與運算子（引號、\ 照原樣）：[{ w（字）| op（; && || | & 換行）, at（開始的位置）, end }]；
 * 指令開頭的 ((…)) 是一個字（arith: true）
 */
export function shTokens(line) {
  const s = String(line ?? ''), out = [];
  let k = 0;
  while (k < s.length) {
    const ch = s[k];
    if (ch === ' ' || ch === '\t') { k++; continue; }
    const two = s.slice(k, k + 2);
    if (two === '&&' || two === '||' || two === ';;') { out.push({ op: two, at: k, end: k + 2 }); k += 2; continue; }
    if (ch === ';' || ch === '|' || ch === '&' || ch === '\n') { out.push({ op: ch, at: k, end: k + 1 }); k++; continue; }
    const dp = ch === '(' && s[k + 1] === '(' ? dparenEnd(s, k) : null;
    if (dp) { out.push({ w: s.slice(k, dp.end), at: k, end: dp.end, arith: true, open: dp.open }); k = dp.end; continue; }
    let e = k;
    while (e < s.length && !/[\s|&;]/.test(s[e])) {
      // for((i=0; …))、while((…))、if((…))：保留字後面直接接 ((
      if (s[e] === '(' && s[e + 1] === '(' && DPAREN_AFTER.has(s.slice(k, e))) break;
      { const c = subEnd(s, e); if (c >= 0) { e = c + 1; continue; } }
      if (s[e] === '\\') { e += 2; continue; }
      if (s[e] === "'" || s[e] === '"') { const c = closeQuote(s, e); e = c < 0 ? s.length : c + 1; continue; }
      e++;
    }
    out.push({ w: s.slice(k, Math.min(e, s.length)), at: k, end: Math.min(e, s.length) });
    k = e;
  }
  return out;
}

/** 複合指令的開頭與它的結尾 */
const OPEN = { for: 'done', while: 'done', until: 'done', if: 'fi' };
const CLOSE = new Set(['done', 'fi']);
/** 這些字後面的那個字還是指令的開頭（for 的名稱、in 後面的字不是） */
const AFTER_CMD = new Set(['do', 'then', 'else', 'elif', '!', 'while', 'until', 'if']);
/** 只能出現在複合指令裡面的字：在外面（指令的開頭）是語法錯誤（in 只有在 for NAME 後面才是保留字，開頭的 in 是 command not found） */
const RESERVED = new Set(['do', 'done', 'then', 'else', 'elif', 'fi', 'esac', '}']);

/**
 * 指令串照 ; && || 切開，可是 for / while / until … done、if … fi 裡面的不切（整個是一個指令）。
 * 回傳的樣子跟 term-pipe.js 的 splitList 一樣：null（沒有運算子）或 { parts: [{ text, op }], bad, open }；
 * open：最後是 && / ||，或複合指令還沒打完（少了 done / fi）
 */
export function splitTop(line) {
  const s = String(line ?? ''), toks = shTokens(s), parts = [];
  let depth = 0, cmd = true, start = 0, op = '', n = 0, bad = '';
  for (const t of toks) {
    if (t.w != null) {
      if (cmd && OPEN[t.w]) depth++;
      else if (cmd && CLOSE.has(t.w) && depth > 0) depth--;
      cmd = cmd && AFTER_CMD.has(t.w);
      continue;
    }
    cmd = true;
    if (depth > 0 || t.op === '|' || t.op === '&' || t.op === '\n') continue;
    parts.push({ text: s.slice(start, t.at).trim(), op });
    op = t.op; start = t.end; n++;
  }
  parts.push({ text: s.slice(start).trim(), op });
  if (!n && depth === 0) return null;
  for (let k = 0; k < parts.length && !bad; k++) {
    if (parts[k].op === ';;') bad = ';;';
    else if (!parts[k].text && k < parts.length - 1) bad = parts[k + 1].op;
  }
  const last = parts[parts.length - 1], open = !bad && ((!last.text && last.op !== ';' && last.op !== '') || depth > 0);
  if (!last.text && parts.length > 1) parts.pop();
  return { parts, bad, open };
}

/** 這個指令是不是複合指令（for / while / until / if 開頭） */
export const isCompound = (text) => { const t = shTokens(text)[0]; return !!t && !!OPEN[t.w]; };
/** 開頭是只能在複合指令裡面出現的字（done、fi、then…）：bash 說 syntax error near unexpected token */
export const strayWord = (text) => { const t = shTokens(text)[0]; return t && RESERVED.has(t.w) ? t.w : ''; };

/**
 * 從 i 開始找同一層、在指令開頭的關鍵字（keys 之一）：{ at }（找不到是 -1）或 { bad }（指令的開頭出現運算子、
 * 不成對的 done / fi、別的關鍵字）
 */
function scanTo(toks, i, keys) {
  let depth = 0, cmd = true;
  for (; i < toks.length; i++) {
    const t = toks[i];
    if (t.w != null) {
      if (cmd) {
        if (depth === 0 && keys.has(t.w)) return { at: i };
        if (OPEN[t.w]) depth++;
        else if (CLOSE.has(t.w)) { if (depth === 0) return { bad: t.w }; depth--; }
        else if (depth === 0 && RESERVED.has(t.w)) return { bad: t.w };
      }
      cmd = cmd && AFTER_CMD.has(t.w);
      continue;
    }
    if (t.op === '\n') { cmd = true; continue; }
    if (cmd) return { bad: t.op };
    cmd = true;
  }
  return { at: -1 };
}

/**
 * 一個複合指令（splitTop 切出來的一段）：
 * { kind: 'for', name, words（in 後面原樣的字，沒有 in 是 null）, body }、{ kind: 'while' | 'until', cond, body }、
 * { kind: 'if', arms: [{ cond, body }], els }；
 * { bad: 'token' }（syntax error near unexpected token）、{ open: true }（還沒打完）、{ badName }（for 的名稱不對）、
 * { trail }（done / fi 後面還有東西：| 或重新導向，這個模擬沒有做）
 */
export function parseLoop(text) {
  const s = String(text ?? ''), toks = shTokens(s);
  const tokText = (t) => (t ? (t.op != null ? (t.op === '\n' ? 'newline' : t.op) : t.w) : 'newline');
  // 從 from 到關鍵字 at 之前的那一段指令（拿掉最後的 ; 或換行）
  const listOf = (from, at) => s.slice(toks[from].at, toks[at].at).trim().replace(/[;\n]\s*$/, '').trim();
  /** 找下一段：{ at, text } 或錯誤（空的也是錯誤：bash 抱怨的是那個關鍵字） */
  const take = (from, keys) => {
    const r = scanTo(toks, from, keys);
    if (r.bad) return { err: { bad: r.bad } };
    if (r.at < 0) return { err: { open: true } };
    const text = r.at > from ? listOf(from, r.at) : '';
    if (!text) return { err: { bad: toks[r.at].w } };
    return { at: r.at, text };
  };
  const kind = toks[0].w;
  let i = 1, end = -1;
  const out = { kind };
  if (kind === 'for' && toks[i] && toks[i].arith) {
    // for (( 初始; 條件; 每一圈 )) [;] do … done：三段不對的錯誤（make_arith_for_command）在整個迴圈讀完以後才說
    const n = toks[i];
    if (n.open) return { open: true };
    const a = arithFor(n.w.slice(2, -2));
    i++;
    if (toks[i] && (toks[i].op === ';' || toks[i].op === '\n')) i++;
    while (toks[i] && toks[i].op === '\n') i++;
    if (i >= toks.length) return { open: true };
    if (toks[i].w !== 'do') return { bad: tokText(toks[i]) };
    const b = take(i + 1, new Set(['done']));
    if (b.err) return b.err;
    if (a.perr) return { perr: a.perr };
    out.arith = a; out.body = b.text; end = b.at;
  } else if (kind === 'for') {
    const n = toks[i];
    if (!n || n.op != null) return { bad: tokText(n) };
    out.name = n.w; i++;
    if (!NAME.test(out.name)) return { badName: out.name };
    out.words = null;
    const t = toks[i];
    if (t && t.w === 'in') {
      i++;
      const from = i;
      while (i < toks.length && toks[i].w != null) i++;
      out.words = toks.slice(from, i).map((x) => x.w);
      if (i >= toks.length) return { open: true };
      if (toks[i].op !== ';' && toks[i].op !== '\n') return { bad: tokText(toks[i]) };
      i++;
    } else if (t && (t.op === ';' || t.op === '\n')) i++;
    else if (!t) return { open: true };
    else if (t.w !== 'do') return { bad: tokText(t) };
    while (toks[i] && toks[i].op === '\n') i++;
    if (i >= toks.length) return { open: true };
    if (toks[i].w !== 'do') return { bad: tokText(toks[i]) };
    const b = take(i + 1, new Set(['done']));
    if (b.err) return b.err;
    out.body = b.text; end = b.at;
  } else if (kind === 'while' || kind === 'until') {
    const c = take(i, new Set(['do']));
    if (c.err) return c.err;
    const b = take(c.at + 1, new Set(['done']));
    if (b.err) return b.err;
    out.cond = c.text; out.body = b.text; end = b.at;
  } else {
    // if：條件 then 指令，可以有好幾個 elif，最後可以有 else，fi 結束
    out.arms = []; out.els = null;
    for (;;) {
      const c = take(i, new Set(['then']));
      if (c.err) return c.err;
      const b = take(c.at + 1, new Set(['elif', 'else', 'fi']));
      if (b.err) return b.err;
      out.arms.push({ cond: c.text, body: b.text });
      const kw = toks[b.at].w;
      if (kw === 'elif') { i = b.at + 1; continue; }
      if (kw === 'else') {
        const e = take(b.at + 1, new Set(['fi']));
        if (e.err) return e.err;
        out.els = e.text; end = e.at;
      } else end = b.at;
      break;
    }
  }
  const trail = s.slice(toks[end].end).trim();
  if (trail) {
    const t = toks[end + 1];
    if (t && t.w != null && !/^\d*[<>]/.test(t.w)) return { bad: t.w };
    return { trail };
  }
  return out;
}

/**
 * break / continue [N]（bash 5.2 的 break.def）：回傳 { kind, n, code, err, fatal }；不是的話 null。
 * N 不是數字：get_numeric_arg 印 numeric argument required 之後 throw_to_top_level（整行都不做了，$? 是原本的值 | 128）；
 * N 小於 1：loop count out of range，跳出所有的迴圈、結束狀態 1
 */
export function loopCtl(text) {
  const m = /^\s*(break|continue)(?:\s+(\S+))?(?:\s+\S+)*\s*$/.exec(String(text ?? ''));
  if (!m) return null;
  if (m[2] == null) return { kind: m[1], n: 1, code: 0 };
  if (!/^[-+]?\d+$/.test(m[2])) return { kind: m[1], fatal: true, err: `bash: ${m[1]}: ${m[2]}: numeric argument required` };
  if (+m[2] < 1) return { kind: 'break', n: Infinity, code: 1, err: `bash: ${m[1]}: ${m[2]}: loop count out of range` };
  return { kind: m[1], n: +m[2], code: 0 };
}
