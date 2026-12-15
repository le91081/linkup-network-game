// less 590（Ubuntu 24.04）當 systemd 的分頁程式：journalctl、hostnamectl 之類輸出到終端機時，systemd 用 LESS=FRSXMK 開 less ——
//   F：一頁放得下就直接印完結束；R：顏色（SGR）原樣送到終端機；S：太長的行截掉不換行（← → 左右捲）；X：不切換到另一個畫面，
//   結束之後畫面上的字留著；M：長的提示列（lines 1-23/753 3%、(END)）；K：Ctrl+C 直接結束。
// util-linux（dmesg -H）的 pager 用的是 LESS=FRSX：沒有 M 是短的提示列（從管線讀進來、沒有檔名：只有一個冒號，到底才是 (END)），
//   沒有 K 的 Ctrl+C 不會結束 less（只是中斷正在做的事）。
// 終端機是一行一行的紀錄（logs）：往下捲就是在後面接新的行（舊的捲進上面的紀錄，和真的終端機一樣）；往回捲、跳頁時 less 重畫
// 整個畫面：換掉最後一頁。提示列是最後一行（反白），離開時擦掉。
import { charWidth } from './term-ls.js';

// eslint-disable-next-line no-control-regex
const ESC_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/y;
const plain = (s) => String(s).replace(new RegExp(ESC_RE.source, 'g'), '');
const bytes = (s) => new TextEncoder().encode(plain(s)).length + 1;

/** 一行（可能有色碼）從第 from 欄開始取 width 欄（-S 截掉的行；色碼都留著，顏色才接得上） */
export function chop(s, from, width) {
  const str = String(s);
  let out = '', col = 0, k = 0;
  while (k < str.length) {
    ESC_RE.lastIndex = k;
    const m = ESC_RE.exec(str);
    if (m) { out += m[0]; k += m[0].length; continue; }
    const cp = str.codePointAt(k), ch = String.fromCodePoint(cp), w = Math.max(0, charWidth(cp));
    k += ch.length;
    if (w === 0) { if (col > from && col <= from + width) out += ch; continue; }
    if (col >= from && col + w <= from + width) out += ch;
    col += w;
    if (col >= from + width) {
      // 後面剩下的色碼還是要送（重設顏色），字不要了
      for (let j = k; j < str.length;) { ESC_RE.lastIndex = j; const e = ESC_RE.exec(str); if (e) { out += e[0]; j += e[0].length; } else j += String.fromCodePoint(str.codePointAt(j)).length; }
      break;
    }
  }
  return out;
}

const SO = '\x1b[7m', SE = '\x1b[27m\x1b[0m'; // standout（反白）

/**
 * 開始分頁。lines：程式印的每一行；rows：畫面幾行（最後一行是提示列）；cols：幾欄；end：一開始就跳到最後（journalctl -e 給 less 的 +G）。
 * 放得下一頁（F）：回傳 null，照一般的印。否則回傳分頁的狀態（之後的按鍵交給 pagerKey）
 */
export function pagerStart(lines, { rows = 24, cols = 80, end = false, less = 'FRSXMK' } = {}) {
  const page = Math.max(1, rows - 1);
  if (lines.length <= page) return null; // F：一頁放得下（+G 也一樣）
  const p = { lines, rows, cols, page, top: 0, shift: 0, known: false, long: less.includes('M'), intrQuit: less.includes('K'), num: '', mode: null, buf: '', pat: null, dir: 1, msg: null, onScreen: 0, sizes: lines.map(bytes) };
  p.total = p.sizes.reduce((a, b) => a + b, 0);
  if (end) { p.top = Math.max(0, lines.length - page); p.known = true; }
  return p;
}

/** 提示列（-M 的長提示：?ltlines %lt-%lb?L/%L. :byte %bB?s/%s. .?e(END) ?x- Next\: %x.:?pB%pB\%..%t） */
export function pagerPrompt(p) {
  if (p.mode) return p.mode + p.buf;
  if (p.msg) return SO + p.msg + SE;
  const n = p.lines.length, bot = Math.min(n, p.top + p.page);
  if (bot >= n) p.known = true;
  // 短的提示列：?n?f%f .?m(%T %i of %m) ..?e(END) ?x- Next\: %x..%t —— 管線沒有檔名，算出來是空的時候 less 印一個冒號（不反白）
  if (!p.long) return bot >= n ? SO + '(END)' + SE : ':';
  let s = `lines ${p.top + 1}-${bot}${p.known ? '/' + n : ''} `;
  if (bot >= n) s += '(END) ';
  else if (p.known) { let b = 0; for (let k = 0; k < bot; k++) b += p.sizes[k]; s += `${Math.floor((b * 100) / p.total)}% `; }
  return SO + s.trimEnd() + SE;
}

/** 這一頁的每一行（過了檔尾的行是 ~；搜尋到的字反白） */
function screen(p) {
  const out = [];
  for (let k = p.top; k < p.top + p.page; k++) {
    if (k >= p.lines.length) { out.push('~'); continue; }
    let l = p.lines[k];
    if (p.pat) l = mark(l, p.pat);
    out.push(chop(l, p.shift, p.cols || 4096));
  }
  return out;
}
/** 搜尋到的字用反白（色碼之間的字照純文字比對） */
function mark(l, re) {
  const t = plain(l);
  if (!re.test(t)) return l;
  if (t === l) return l.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'), (x) => (x ? SO + x + SE : x));
  return l;
}

/** 畫到 logs：full 是重畫整頁（往回、跳頁），否則從 from 行開始往下接（往下捲） */
export function pagerPaint(p, logs, full) {
  if (p.onScreen) logs.splice(logs.length - 1, 1); // 舊的提示列
  const rows = screen(p);
  if (full || !p.onScreen) {
    if (p.onScreen) logs.splice(logs.length - p.onScreen, p.onScreen);
    for (const l of rows) logs.push({ t: l, c: 'pre stdout pg' });
    p.onScreen = rows.length;
  } else {
    const add = Math.min(p.page, p.top - p.shownTop);
    for (const l of rows.slice(rows.length - add)) logs.push({ t: l, c: 'pre stdout pg' });
  }
  p.shownTop = p.top;
  logs.push({ t: pagerPrompt(p), c: 'pre pgp' });
}

/** 離開：擦掉提示列，畫面上的字留著（X） */
export function pagerQuit(p, logs) {
  if (p.onScreen) logs.splice(logs.length - 1, 1);
  p.done = true;
}

/**
 * 一個按鍵（KeyboardEvent 的 key 與 ctrl）。回傳 { quit } 或 { bell }（不認得的鍵：less 會嗶一聲）；畫面已經更新到 logs
 */
export function pagerKey(p, logs, key, ctrl = false) {
  const n = p.lines.length, maxTop = Math.max(0, n - p.page);
  const go = (top, full) => { const t = Math.max(0, Math.min(maxTop, top)); const back = t < p.top || full; p.top = t; pagerPaint(p, logs, back || t - p.shownTop >= p.page); return {}; };
  const redraw = () => { pagerPaint(p, logs, true); return {}; };
  // 搜尋的那一列（/ 或 ?）：打字、Backspace、Enter；空的時候 Backspace 取消
  if (p.mode) {
    if (key === 'Enter') { const pat = p.buf, dir = p.mode === '/' ? 1 : -1; p.mode = null; p.buf = ''; return search(p, logs, pat, dir, 1); }
    if (key === 'Backspace') { if (!p.buf) { p.mode = null; return redraw(); } p.buf = p.buf.slice(0, -1); return redraw(); }
    if (key === 'Escape' || (ctrl && (key === 'c' || key === 'u'))) { p.mode = null; p.buf = ''; return redraw(); }
    if (key.length === 1 && !ctrl) { p.buf += key; return redraw(); }
    return {};
  }
  if (p.msg) { p.msg = null; if (key === 'Enter' || key === ' ') return redraw(); pagerPaint(p, logs, true); }
  if (ctrl && key === 'c') { if (!p.intrQuit) return {}; pagerQuit(p, logs); return { quit: true, intr: true }; } // K
  if (/^[0-9]$/.test(key) && !ctrl) { p.num += key; return {}; }
  const cnt = p.num ? parseInt(p.num, 10) : null;
  p.num = '';
  const k = ctrl ? '^' + key.toLowerCase() : key;
  switch (k) {
    case 'q': case 'Q': pagerQuit(p, logs); return { quit: true };
    case ' ': case 'f': case '^f': case '^v': case 'PageDown': case 'z': return go(p.top + (cnt || p.page));
    case 'b': case '^b': case 'PageUp': case 'w': return go(p.top - (cnt || p.page));
    case 'Enter': case 'j': case 'e': case '^n': case '^e': case '^j': case 'ArrowDown': return go(p.top + (cnt || 1));
    case 'k': case 'y': case '^y': case '^p': case '^k': case 'ArrowUp': return go(p.top - (cnt || 1));
    case 'd': case '^d': return go(p.top + (cnt || Math.floor(p.page / 2)));
    case 'u': case '^u': return go(p.top - (cnt || Math.floor(p.page / 2)));
    case 'g': case '<': case 'Home': return go(cnt ? cnt - 1 : 0, true);
    case 'G': case '>': case 'End': p.known = true; return go(cnt ? cnt - 1 : maxTop, true);
    case 'ArrowRight': p.shift += cnt || Math.floor(p.cols / 2); return redraw();
    case 'ArrowLeft': p.shift = Math.max(0, p.shift - (cnt || Math.floor(p.cols / 2))); return redraw();
    case 'r': case '^r': case '^l': case 'R': return redraw();
    case '/': case '?': p.mode = key; p.buf = ''; return redraw();
    case 'n': return p.last ? search(p, logs, p.last, p.dir, cnt || 1) : nopat(p, logs);
    case 'N': return p.last ? search(p, logs, p.last, -p.dir, cnt || 1, true) : nopat(p, logs);
    default: return { bell: true };
  }
}
const nopat = (p, logs) => { p.msg = 'No previous regular expression'; pagerPaint(p, logs, true); return {}; };

/** 搜尋：從畫面的第二行開始往下找（? 從第一行往上），找到的那一行放到畫面的最上面；所有找到的字反白 */
function search(p, logs, pat, dir, cnt, keepDir = false) {
  let re;
  if (pat === '') { if (!p.last) return nopat(p, logs); pat = p.last; }
  try { re = new RegExp(pat); } catch { p.msg = 'Invalid pattern  (press RETURN)'; pagerPaint(p, logs, true); return {}; }
  if (!keepDir) p.dir = dir;
  p.last = pat;
  let at = p.top, found = -1;
  for (let c = 0; c < cnt; c++) {
    found = -1;
    if (dir > 0) { for (let k = at + 1; k < p.lines.length; k++) if (re.test(plain(p.lines[k]))) { found = k; break; } }
    else for (let k = at - 1; k >= 0; k--) if (re.test(plain(p.lines[k]))) { found = k; break; }
    if (found < 0) break;
    at = found;
  }
  p.pat = re;
  if (found < 0) { if (dir > 0) p.known = true; p.msg = 'Pattern not found  (press RETURN)'; pagerPaint(p, logs, true); return {}; }
  p.top = found;
  if (p.top + p.page > p.lines.length) p.known = true;
  pagerPaint(p, logs, true);
  return {};
}
