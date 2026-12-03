// 設定面板的欄位寬度跟著內容走（面板可以拖寬、拖窄，欄位裡的字不能因此看不到）：
// - 兩欄的表單（.grid2）：欄位的內容（提示文字、目前的值、下拉選單最長的選項）在半欄放不下，就佔滿整列（.span2）
// - 一列好幾個輸入框（.addrow）：每個輸入框的基本寬度是它的內容（--need），一列放不下就換行，不再把字切掉
// - 表格（.thead + .trow，ui/tables.js 加過標籤的）：有任何一格在自己那一欄放不下，整張表改成一格一格帶標籤的排法（.stack），
//   每格半列寬；連半列也放不下的那一格佔滿整列（.full）
// - 整列也放不下的：只差一點點就把字縮小一級（.sq）；差很多的（很長的說明）滑鼠移上去看得到完整的內容（title），
//   下拉選單再把目前選項的完整文字寫在欄位（或表格的那一列）下面（data-full，用 CSS 的 ::after 顯示）：觸控螢幕沒有滑鼠可以移上去
// - 會換行的單行輸入框（.autogrow，例如 API 的網址）：高度跟著內容
// 寬度用 canvas 量字，不改 DOM 的結構；結果只跟內容與面板的寬度有關，打字的時候版面不會跳。

const cv = document.createElement('canvas').getContext('2d');
const widths = new Map();
function textW(font, s) {
  const k = font + '\n' + s;
  let w = widths.get(k);
  if (w == null) {
    cv.font = font;
    w = cv.measureText(s).width;
    if (widths.size > 6000) widths.clear();
    widths.set(k, w);
  }
  return w;
}
let sans = null;
const sansFont = () => (sans ||= getComputedStyle(document.documentElement).getPropertyValue('--sans').trim() || 'sans-serif');

const NO_TEXT = new Set(['checkbox', 'radio', 'range', 'file', 'color', 'hidden']);
const isCtl = (el) => (el.tagName === 'SELECT' || el.tagName === 'INPUT') && el.classList.contains('inp');
const isWrap = (el) => el.tagName === 'TEXTAREA' && el.classList.contains('autogrow');
const isBtn = (el) => el.tagName === 'BUTTON' || el.classList.contains('btn') || el.classList.contains('mini');

/** 控制項的字體與內距（同一輪裡同一個元素只算一次） */
function metrics(el, memo) {
  let m = memo.get(el);
  if (!m) {
    // 縮小過的（.sq）用縮小之前記下來的數字：版面的判斷永遠看原本的大小，不會因為縮小又跳回去
    const kept = el.classList.contains('sq') && base.get(el);
    const cs = getComputedStyle(el);
    if (kept) m = { ...kept, hidden: cs.display === 'none' };
    else {
      const fs = parseFloat(cs.fontSize) || 13, pl = parseFloat(cs.paddingLeft), pr = parseFloat(cs.paddingRight);
      m = {
        hidden: cs.display === 'none',
        font: `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`,
        // 提示文字的字體和輸入的字不一樣（style.css 的 .inp::placeholder：12px 的內文字體）
        hint: `${cs.fontStyle} ${cs.fontWeight} 12px ${sansFont()}`,
        box: pl + pr + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth),
        fs, pl, pr,
        small: `${cs.fontStyle} ${cs.fontWeight} ${fs - 1}px ${cs.fontFamily}`, // 縮小一級的字
      };
    }
    memo.set(el, m);
  }
  return m;
}
const base = new WeakMap();

/** 這個輸入框 / 下拉選單要多寬，裡面的字才不會被切掉（含內距與框線） */
function needOf(el, memo) {
  const m = metrics(el, memo);
  if (m.hidden) return 0;
  let w = 0;
  if (el.tagName === 'SELECT') {
    // 用最長的選項：選別的選項時版面不會跟著變
    for (const o of el.options) w = Math.max(w, textW(m.font, o.textContent));
  } else {
    if (NO_TEXT.has(el.type)) return el.offsetWidth;
    if (el.value && el.type !== 'password') w = textW(m.font, el.value);
    if (el.placeholder) w = Math.max(w, textW(m.hint, el.placeholder));
    if (el.type === 'number') w += 16; // 上下的小箭頭
  }
  return Math.ceil(w + m.box + 2);
}

/** 一列（輸入框與按鈕排成一排）合起來要多寬 */
function rowNeed(row, memo) {
  const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
  let sum = 0, n = 0;
  for (const c of row.children) {
    const w = isCtl(c) ? needOf(c, memo) : isBtn(c) ? Math.ceil(c.getBoundingClientRect().width) : 0;
    if (w) { sum += w; n++; }
  }
  return sum + gap * Math.max(0, n - 1);
}

/** 一個欄位（標籤 + 控制項，或標籤 + 一列控制項）要多寬。控制項可能再包一層，所以往下找兩層 */
function fieldNeed(f, memo, depth = 0) {
  if (isCtl(f) || isWrap(f)) return needOf(f, memo); // 會換行的輸入框：一行放得下最好，所以也照內容的寬度決定要不要佔滿整列
  if (f.classList.contains('addrow') || f.classList.contains('row') || f.classList.contains('sda-add')) return rowNeed(f, memo);
  if (depth > 2 || f.classList.contains('grid2') || f.classList.contains('sub')) return 0;
  let need = 0;
  for (const c of f.children) need = Math.max(need, fieldNeed(c, memo, depth + 1));
  return need;
}

function fitGrid(g, memo) {
  if (!g.clientWidth) return; // 收合起來的區塊：展開的時候再排
  const cs = getComputedStyle(g);
  if (cs.display !== 'grid') return;
  const gap = parseFloat(cs.columnGap) || 0;
  const half = (g.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - gap) / 2;
  for (const f of g.children) f.classList.toggle('span2', fieldNeed(f, memo) > half + 0.5);
}

function fitRow(row, memo) {
  for (const c of row.children) {
    if (!isCtl(c)) continue;
    const need = needOf(c, memo) + 'px';
    if (c.style.getPropertyValue('--need') !== need) c.style.setProperty('--need', need);
  }
}

/**
 * 目前的值在整列也放不下的：
 * - 只差一點點（字小一級、內距收一點就放得下）→ 縮小（.sq），整串看得到
 * - 還是放不下 → 把完整的內容放在 title（原本就有 title 的不動它）；下拉選單另外把完整的文字寫在下面（傳回那段文字，fit 來寫）
 */
function tip(el, memo) {
  if (el.type === 'password' || NO_TEXT.has(el.type)) return;
  const m = metrics(el, memo);
  const isSel = el.tagName === 'SELECT';
  const text = isSel ? ((el.selectedOptions[0] || {}).textContent || '') : el.value;
  const w = el.offsetWidth;
  let cut = !!text && !m.hidden && w > 0 && textW(m.font, text) + m.box > w + 1;
  let sq = false;
  if (cut && m.fs >= 12.5) {
    // 內距：左邊收到 8px；下拉選單右邊（箭頭那一側）收到 24px。本來就比較小的不動
    const pad = Math.max(0, m.pl - 8) + (isSel ? Math.max(0, m.pr - 24) : 0);
    sq = textW(m.small, text) + m.box - pad <= w + 1;
    if (sq) cut = false;
  }
  if (sq !== el.classList.contains('sq')) {
    if (sq) {
      base.set(el, m);
      el.style.setProperty('--sq-fs', m.fs - 1 + 'px');
      el.style.setProperty('--sq-pl', Math.min(m.pl, 8) + 'px');
      el.style.setProperty('--sq-pr', (isSel ? Math.min(m.pr, 24) : m.pr) + 'px');
    } else for (const k of ['--sq-fs', '--sq-pl', '--sq-pr']) el.style.removeProperty(k);
    el.classList.toggle('sq', sq);
  }
  if (!el.title || el.dataset.fitTip) {
    if (cut) { if (el.title !== text) el.title = text; el.dataset.fitTip = '1'; }
    else if (el.dataset.fitTip) { el.removeAttribute('title'); delete el.dataset.fitTip; }
  }
  return cut && isSel ? text : '';
}

/** 下拉選單被切掉的時候，完整的文字寫在哪個元素下面：欄位、表格的一格（一格一格的排法），或一整列 */
const FULL_AT = ['field', 'tcell', 'trow'];
const fullHost = (el) => {
  const p = el.parentElement;
  return p && FULL_AT.some((c) => p.classList.contains(c)) ? p : null;
};

/** 表格的每一列：這一格的控制項（包在 .tcell 裡，或直接就是） */
const cellCtl = (cell) => {
  const c = cell.classList.contains('tcell') ? cell.firstElementChild : cell;
  return c && isCtl(c) ? c : null;
};

/**
 * 表格要排成表格，還是一格一格帶標籤（.stack）：用表頭量每一欄的寬度（表頭和每一列用同一組欄寬），
 * 任何一列有一格的內容比那一欄寬，整張表就改成一格一格的；同一張表的每一列排法一樣
 */
function fitTables(root, memo) {
  const tables = new Map();
  for (const row of root.querySelectorAll('.trow.lab')) {
    const head = row.tableHead;
    if (!head || !head.isConnected) continue;
    if (!tables.has(head)) tables.set(head, []);
    tables.get(head).push(row);
  }
  for (const [head, rows] of tables) {
    const was = head.classList.contains('stack');
    if (was) head.classList.remove('stack'); // 表頭回到表格的樣子才量得到欄寬
    const cols = [...head.children].map((c) => c.getBoundingClientRect().width);
    if (!cols.some((w) => w > 0)) { if (was) head.classList.add('stack'); continue; } // 收合起來的區塊：展開的時候再排
    let stack = false;
    for (const row of rows) {
      let i = 0;
      for (const cell of row.children) {
        const ctl = cellCtl(cell), w = cols[i++];
        if (ctl && w != null && needOf(ctl, memo) > w + 0.5) { stack = true; break; }
      }
      if (stack) break;
    }
    head.classList.toggle('stack', stack);
    for (const row of rows) row.classList.toggle('stack', stack);
    if (!stack) continue;
    for (const row of rows) {
      const cs = getComputedStyle(row);
      const half = (row.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - (parseFloat(cs.columnGap) || 0)) / 2 - 21; // 和 style.css 的 .tcell 寬度一樣
      for (const cell of row.children) {
        if (!cell.classList.contains('tcell')) continue;
        const ctl = cellCtl(cell);
        cell.classList.toggle('full', !!ctl && needOf(ctl, memo) > half + 0.5);
      }
    }
  }
}

/** 會換行的單行輸入框（例如 API 的網址）：高度跟著內容，整串都看得到 */
export function grow(t) {
  if (!t.clientWidth) return;
  if (!t.growing) { t.growing = true; t.addEventListener('input', () => grow(t)); }
  t.style.height = 'auto';
  t.style.height = t.scrollHeight + (t.offsetHeight - t.clientHeight) + 'px';
}

const ROWS = '.addrow, .sda-add, .aci-add, .api-line';             // 一列控制項，可以換行
const GRIDS = '.grid2, .bo-list, .ctr-new';     // 兩欄的表單

/** 把 root 裡的表單排一遍 */
export function fit(root) {
  if (!root || !root.isConnected) return;
  const memo = new Map();
  for (const r of root.querySelectorAll(ROWS)) fitRow(r, memo);
  for (const g of root.querySelectorAll(GRIDS)) fitGrid(g, memo);
  fitTables(root, memo);
  const full = new Map(); // 元素 → 它裡面被切掉的下拉選單的完整文字（一列可能不只一個）
  for (const el of root.querySelectorAll('select.inp, input.inp')) {
    const text = tip(el, memo);
    const host = el.tagName === 'SELECT' ? fullHost(el) : null;
    if (!host) continue;
    if (!full.has(host)) full.set(host, []);
    if (text) full.get(host).push(text);
  }
  for (const [host, texts] of full) {
    const text = texts.join(' ／ ');
    if (!text) { if (host.dataset.full != null) delete host.dataset.full; } else if (host.dataset.full !== text) host.dataset.full = text;
  }
  for (const t of root.querySelectorAll('textarea.autogrow')) grow(t);
}

/** 面板的寬度變了、收合的區塊展開了、字體載入好了：重排一遍 */
export function installFit(root) {
  if (!root) return;
  let queued = false;
  const later = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; fit(root); });
  };
  if (typeof ResizeObserver === 'function') new ResizeObserver(later).observe(root);
  root.addEventListener('toggle', later, true); // <details> 的 toggle 不會往上傳：在捕捉階段聽
  // 選了別的選項、打了字：只更新 title（版面不動）；有重畫的話 tables.js 會再排一遍
  root.addEventListener('change', later);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { widths.clear(); sans = null; later(); });
}
