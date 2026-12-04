// time-range 的 periodic 參數（沒有任何相依：ios.js 也要用，避免循環載入）
export const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const GROUP = { daily: [0, 1, 2, 3, 4, 5, 6], weekdays: [1, 2, 3, 4, 5], weekend: [0, 6] };
const hhmm = (s) => { const m = String(s || '').match(/^(\d{1,2}):(\d{2})$/); return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null; };
export const fmtHm = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

/** periodic 後面的參數 → { days, from, to } 或錯誤訊息 */
export function parsePeriodic(words) {
  const t = words.map((x) => String(x).toLowerCase());
  const k = t.indexOf('to');
  if (k < 2 || k !== t.length - 2) return '用法：periodic daily | weekdays | weekend | <星期幾…> <hh:mm> to <hh:mm>，例如 periodic weekdays 12:00 to 13:00';
  const from = hhmm(t[k - 1]), to = hhmm(t[k + 1]);
  if (from == null || to == null) return '時間要寫成 hh:mm（24 小時制），例如 8:00、18:30';
  if (to <= from) return '結束時間要比開始時間晚（這個模擬不支援跨過午夜的區間：拆成兩條 periodic）';
  const days = new Set();
  for (const w of t.slice(0, k - 1)) {
    if (GROUP[w]) GROUP[w].forEach((x) => days.add(x));
    else { const n = DAYS.findIndex((d) => d.startsWith(w) && w.length >= 3); if (n < 0) return `看不懂「${w}」：可以寫 daily、weekdays、weekend 或 Monday … Sunday`; days.add(n); }
  }
  const txt = t.slice(0, k - 1).map((w) => (GROUP[w] ? w : DAYS.find((d) => d.startsWith(w)).replace(/^./, (c) => c.toUpperCase()))).join(' ');
  return { days: [...days].sort(), from, to, text: `${txt} ${fmtHm(from)} to ${fmtHm(to)}` };
}


const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const two = (n) => String(n).padStart(2, '0');
/** 設備上的當地時間（當成 UTC 來存的毫秒）→ 08:00 01 January 2026 */
export const fmtAbs = (ms) => { const x = new Date(ms); return `${two(x.getUTCHours())}:${two(x.getUTCMinutes())} ${two(x.getUTCDate())} ${MONTHS[x.getUTCMonth()].replace(/^./, (c) => c.toUpperCase())} ${x.getUTCFullYear()}`; };
/**
 * absolute 後面的參數：[start hh:mm <日> <月> <年>] [end hh:mm <日> <月> <年>]，兩個至少要有一個
 * → { abs: true, start, end, text }（start / end 是設備當地時間的毫秒，沒寫的是 null），或錯誤訊息
 */
export function parseAbsolute(words) {
  const t = words.map((x) => String(x).toLowerCase()).filter(Boolean);
  const usage = '用法：absolute [start <hh:mm> <日> <月份> <年>] [end <hh:mm> <日> <月份> <年>]，例如 absolute start 8:00 1 January 2026 end 18:00 31 March 2026';
  const out = { abs: true, start: null, end: null };
  let k = 0;
  while (k < t.length) {
    const key = t[k];
    if (key !== 'start' && key !== 'end') return usage;
    if (out[key] != null) return usage;
    const hm = hhmm(t[k + 1]), day = +t[k + 2], mon = MONTHS.findIndex((m) => t[k + 3] && t[k + 3].length >= 3 && m.startsWith(t[k + 3])), year = +t[k + 4];
    if (hm == null || !/^\d{1,2}$/.test(t[k + 2] || '') || mon < 0 || !/^\d{4}$/.test(t[k + 4] || '')) return usage;
    if (year < 1993 || year > 2035) return '年份要在 1993 – 2035 之間';
    const ms = Date.UTC(year, mon, day, Math.floor(hm / 60), hm % 60);
    if (day < 1 || new Date(ms).getUTCDate() !== day) return `${MONTHS[mon].replace(/^./, (c) => c.toUpperCase())} 沒有 ${day} 日`;
    out[key] = ms;
    k += 5;
  }
  if (out.start == null && out.end == null) return usage;
  if (out.start != null && out.end != null && out.end <= out.start) return '% 結束時間要比開始時間晚';
  out.text = [out.start != null ? 'start ' + fmtAbs(out.start) : '', out.end != null ? 'end ' + fmtAbs(out.end) : ''].filter(Boolean).join(' ');
  return out;
}
/** time-range 裡的一行：absolute … 或 periodic … */
export const rangeLine = (p) => `${p.abs ? 'absolute' : 'periodic'} ${p.text}`;

/**
 * 在一個 time-range 裡加一行（CLI 的 absolute … / periodic … 與設定面板共用）。
 * absolute 最多一條（再下一次是換掉原本那一條）；一樣的 periodic 不重複加。回傳錯誤訊息，沒有錯是 null
 */
export function addRangeLine(d, name, text) {
  const w = String(text).trim().split(' ').filter(Boolean), kind = (w.shift() || '').toLowerCase();
  if (kind !== 'absolute' && kind !== 'periodic') return '開頭要寫 absolute 或 periodic，例如 periodic weekdays 9:00 to 18:00';
  const p = kind === 'absolute' ? parseAbsolute(w) : parsePeriodic(w);
  if (typeof p === 'string') return p;
  const tr = (d.timeRanges ||= {}), l = (tr[name] ||= []);
  if (p.abs) tr[name] = [p, ...l.filter((x) => !x.abs)];
  else if (!l.some((x) => !x.abs && x.text === p.text)) l.push(p);
  return null;
}
