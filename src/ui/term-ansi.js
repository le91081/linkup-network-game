/**
 * 終端機怎麼顯示程式印出來的控制字元（照 xterm / GNOME Terminal 用的 VTE）：
 *   CSI … m 的 SGR（ECMA-48：粗體、底線、反白、8 / 16 / 256 / 24 位元的前景與背景色）、\r 回到行首、\b 退一格、\t 跳到下一個 8 的倍數、
 *   CSI K 清除（0 到行尾、1 到行首、2 整行）、CSI C / D / G 移動游標；OSC（\e]8;;網址\a 的超連結、\e]0;標題\a）不顯示，
 *   其他的 ESC 序列與控制字元也不顯示。
 * 顏色的狀態跨行保留（\e[31m 之後換行，下一行還是紅的），直到 \e[0m 或提示字元（Ubuntu 的 PS1 自己會先重設）。
 * 色盤是 GNOME Terminal 的 Tango，粗體用亮的顏色（01;34 的目錄是 #729fcf）。
 */
import { charWidth } from './term-ls.js';

/** Tango：0–7 一般、8–15 亮的 */
export const PALETTE = ['#2e3436', '#cc0000', '#4e9a06', '#c4a000', '#3465a4', '#75507b', '#06989a', '#d3d7cf',
  '#555753', '#ef2929', '#8ae234', '#fce94f', '#729fcf', '#ad7fa8', '#34e2e2', '#eeeeec'];
/** 終端機本來的字與背景（style.css 的 .tl 與 .term） */
export const TERM_FG = '#c8d2ea', TERM_BG = '#05080f';

const hex2 = (n) => n.toString(16).padStart(2, '0');
/** xterm 的 256 色：0–15 照色盤，16–231 是 6×6×6 的立方體，232–255 是灰階 */
export function xterm256(n) {
  if (n < 16) return PALETTE[n];
  if (n < 232) {
    const k = n - 16, lv = [0, 95, 135, 175, 215, 255];
    return '#' + hex2(lv[Math.floor(k / 36)]) + hex2(lv[Math.floor(k / 6) % 6]) + hex2(lv[k % 6]);
  }
  const g = 8 + (n - 232) * 10;
  return '#' + hex2(g) + hex2(g) + hex2(g);
}

/**
 * 套用一段 SGR 參數（CSI 與 m 中間的那一段；空的是 0）→ 新的狀態。
 * 狀態：{ b 粗體, d 暗, i 斜體, u 底線, k 閃爍, r 反白, h 隱藏, s 刪除線, fg / bg（0–255 的色號，或 '#rrggbb'） }；什麼都沒有是預設
 */
export function sgr(st, params) {
  const p = String(params ?? '').split(/[;:]/).map((x) => (x === '' ? 0 : Number.parseInt(x, 10)));
  let s = { ...(st || {}) };
  for (let k = 0; k < p.length; k++) {
    const v = p[k];
    if (Number.isNaN(v)) continue;
    if (v === 0) s = {};
    else if (v === 1) s.b = true;
    else if (v === 2) s.d = true;
    else if (v === 3) s.i = true;
    else if (v === 4 || v === 21) s.u = true;
    else if (v === 5 || v === 6) s.k = true;
    else if (v === 7) s.r = true;
    else if (v === 8) s.h = true;
    else if (v === 9) s.s = true;
    else if (v === 22) { delete s.b; delete s.d; }
    else if (v === 23) delete s.i;
    else if (v === 24) delete s.u;
    else if (v === 25) delete s.k;
    else if (v === 27) delete s.r;
    else if (v === 28) delete s.h;
    else if (v === 29) delete s.s;
    else if (v >= 30 && v <= 37) s.fg = v - 30;
    else if (v === 39) delete s.fg;
    else if (v >= 40 && v <= 47) s.bg = v - 40;
    else if (v === 49) delete s.bg;
    else if (v >= 90 && v <= 97) s.fg = v - 90 + 8;
    else if (v >= 100 && v <= 107) s.bg = v - 100 + 8;
    else if (v === 38 || v === 48) {
      const key = v === 38 ? 'fg' : 'bg';
      if (p[k + 1] === 5 && p[k + 2] >= 0 && p[k + 2] <= 255) { s[key] = p[k + 2]; k += 2; }
      else if (p[k + 1] === 2 && k + 4 < p.length) { s[key] = '#' + [p[k + 2], p[k + 3], p[k + 4]].map((x) => hex2(Math.max(0, Math.min(255, x || 0)))).join(''); k += 4; }
      else break; // 格式不對：後面的都不算（VTE 也是）
    }
  }
  return s;
}

const keyOf = (s) => (s && Object.keys(s).length ? JSON.stringify(s) : '');

/**
 * 一行文字（不含換行）在終端機上的樣子：{ t: 看得到的字, spans: [{ t, st }], st: 這一行結束時的顏色狀態（下一行接著用） }。
 * st：上一行留下來的狀態
 */
export function ttySpans(text, st) {
  const s = String(text ?? '');
  let cur = st && Object.keys(st).length ? { ...st } : {};
  // 沒有控制字元：整行一個樣式
  // eslint-disable-next-line no-control-regex
  if (!/[\x00-\x08\x0b-\x1f\x7f\x9b]/.test(s)) return { t: s, spans: s ? [{ t: s, st: cur }] : [], st: cur };
  const row = [];
  let col = 0;
  const put = (ch, w) => {
    // 蓋到寬字的後半或前半：整個字換成空白
    if (row[col] && row[col].cont && col > 0) row[col - 1] = { ch: ' ', st: row[col - 1].st };
    if (row[col] && row[col].w === 2 && row[col + 1]) row[col + 1] = { ch: ' ', st: row[col + 1].st };
    row[col] = { ch, st: cur, w };
    if (w === 2) row[col + 1] = { ch: '', st: cur, cont: true };
    col += w;
  };
  for (let k = 0; k < s.length; k++) {
    const ch = s[k], code = ch.codePointAt(0);
    if (ch === '\x1b') {
      const nx = s[k + 1];
      if (nx === '[') {
        const m = /^([0-?]*)([ -/]*)([@-~])/.exec(s.slice(k + 2));
        if (!m) { k = s.length; break; }
        k += 1 + m[0].length;
        const ps = m[1], fin = m[3];
        if (m[2]) continue;
        const n = Number.parseInt(ps, 10);
        if (fin === 'm') cur = sgr(cur, ps);
        else if (fin === 'K') {
          if (!ps || ps === '0') row.length = Math.min(row.length, col);
          else if (ps === '1') for (let i = 0; i <= col && i < row.length; i++) row[i] = { ch: ' ', st: {} };
          else if (ps === '2') row.length = 0;
        } else if (fin === 'C') col += Number.isNaN(n) || n < 1 ? 1 : n;
        else if (fin === 'D') col = Math.max(0, col - (Number.isNaN(n) || n < 1 ? 1 : n));
        else if (fin === 'G') col = Math.max(0, (Number.isNaN(n) || n < 1 ? 1 : n) - 1);
        continue;
      }
      if (nx === ']') {
        // OSC：到 BEL 或 ST（ESC \）為止
        let e = k + 2;
        while (e < s.length && s[e] !== '\x07' && !(s[e] === '\x1b' && s[e + 1] === '\\')) e++;
        k = e < s.length && s[e] === '\x1b' ? e + 1 : e;
        continue;
      }
      // ESC ( B 這種三個字的、其他兩個字的
      if (nx && '()*+#%'.includes(nx)) k += 2; else k += 1;
      continue;
    }
    if (ch === '\r') { col = 0; continue; }
    if (ch === '\b') { col = Math.max(0, col - 1); continue; }
    if (ch === '\t') { const to = Math.floor(col / 8) * 8 + 8; while (col < to) { if (row[col] == null) row[col] = { ch: ' ', st: cur, w: 1 }; col++; } continue; }
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code < 0xa0)) continue;
    const full = s.codePointAt(k), c2 = String.fromCodePoint(full);
    if (c2.length === 2) k++;
    const w = charWidth(full);
    // 不佔寬度的（組合字元、VS16 的 U+FE0F）接在前一個字後面；前一個是全形字的話，接在它本身那一格（不是後半格）
    if (w === 0) { const b = col > 1 && row[col - 1] && row[col - 1].cont ? col - 2 : col - 1; if (b >= 0 && row[b]) row[b] = { ...row[b], ch: row[b].ch + c2 }; continue; }
    put(c2, w);
  }
  const spans = [];
  let t = '';
  for (let i = 0; i < row.length; i++) {
    const c = row[i] || { ch: ' ', st: {} };
    if (c.cont) continue;
    t += c.ch;
    const last = spans[spans.length - 1];
    if (last && keyOf(last.st) === keyOf(c.st)) last.t += c.ch; else spans.push({ t: c.ch, st: c.st });
  }
  return { t, spans, st: cur };
}

/** 一段狀態 → 顯示用的 CSS（給 dom.js 的 h 的 style）；沒有樣式回傳 null（照那一行本來的顏色） */
export function spanStyle(st) {
  if (!st || !Object.keys(st).length) return null;
  const col = (c) => (typeof c === 'string' ? c : xterm256(c));
  let fg = st.fg != null ? (st.b && typeof st.fg === 'number' && st.fg < 8 ? st.fg + 8 : st.fg) : null;
  let bg = st.bg != null ? st.bg : null;
  const o = {};
  if (st.r) { const f = fg, b = bg; fg = b ?? null; bg = f ?? null; o.color = fg != null ? col(fg) : TERM_BG; o.background = bg != null ? col(bg) : TERM_FG; }
  else { if (fg != null) o.color = col(fg); if (bg != null) o.background = col(bg); }
  if (st.b) o.fontWeight = '700';
  if (st.d) o.opacity = '0.6';
  if (st.i) o.fontStyle = 'italic';
  const dec = [st.u ? 'underline' : '', st.s ? 'line-through' : ''].filter(Boolean).join(' ');
  if (dec) o.textDecoration = dec;
  if (st.h) o.color = 'transparent';
  return o;
}

/**
 * Ubuntu 的 ~/.bashrc 在 TERM 是 xterm-color 或 *-256color 的時候用有顏色的 PS1：
 * \[\033[01;32m\]\u@\h\[\033[00m\]:\[\033[01;34m\]\w\[\033[00m\]\$ 。一行開頭是這樣的提示字元的話回傳分好段的樣子，不是的話 null
 */
export function promptSpans(text) {
  const m = /^([^\s@:]+@[^\s:]+)(:)(.*?)(\$(?: |$))([\s\S]*)$/.exec(String(text ?? ''));
  if (!m) return null;
  const g = { b: true, fg: 2 }, bl = { b: true, fg: 4 };
  return [{ t: m[1], st: g }, { t: m[2], st: {} }, { t: m[3], st: bl }, { t: m[4] + m[5], st: {} }].filter((p) => p.t);
}

/** 拿掉所有的控制序列（\r、\b 照終端機的方式處理）：只要看得到的字 */
export const stripAnsi = (text) => ttySpans(text, null).t;
