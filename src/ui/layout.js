// 兩側面板的版面：寬度跟著視窗大小、可以拖曳調整（記在進度裡）；
// 任務面板可以收成一條窄邊；設定面板可以一鍵加寬（CLI 的輸出不換行、分頁改成左邊的直排選單）。
//
// 寬度寫在 <html> 的 --side-l / --side-r 這兩個 CSS 變數上，其他東西（封包追蹤、時鐘、場景的邊界）都跟著它們排。
// 面板裡面的排版看的是面板自己的寬度（CSS 的 container query，以及這裡加的 .wide），不是視窗的寬度。
import { h, icon, toast } from './dom.js';

const GAP = 14;        // 和 style.css 的 --gap 一樣
const RAIL = 44;       // 收起來之後剩下的窄邊
const MIN_SCENE = 300; // 兩側面板中間至少留這麼寬給場景
const LIM = { l: [264, 640], r: [330, 980] };
const WIDE_MIN = 560;  // 「加寬」至少要有這麼寬才有意義；不夠的話先把任務面板收起來
const NAV_AT = 700;    // 設定面板到這個寬度，分頁改成左邊的直排選單
const COLS_AT = 600;   // 任務面板到這個寬度，說明與目標分成左右兩欄

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
/** 沒有調整過的寬度：跟著視窗（1024 → 280 / 350，1440 → 338 / 425，1920 以上 → 400 / 500） */
export const defaultWidth = (side, W = window.innerWidth) => (side === 'l' ? clamp(Math.round(W * 0.235), 280, 400) : clamp(Math.round(W * 0.295), 350, 500));

let hooks = { changed() {}, settled() {} };
let bars = null;

export const layoutOf = (app) => (app.store.ui ||= {});
const folded = (app, side) => (side === 'l' ? !!layoutOf(app).mfold : document.body.classList.contains('guide-fold'));
const save = (app) => app.saveStore();

/** 算出兩側現在應該多寬（收起來的那一側是窄邊），並保留場景的空間 */
export function measure(app, W = window.innerWidth) {
  const ui = layoutOf(app);
  const fl = folded(app, 'l'), fr = folded(app, 'r');
  const room = W - GAP * 4 - MIN_SCENE; // 兩側面板合計最多可以多寬
  let l = fl ? RAIL : clamp(ui.l || defaultWidth('l', W), ...LIM.l);
  let r = fr ? RAIL : ui.wide ? clamp(Math.round(W * 0.56), 640, 920) : clamp(ui.r || defaultWidth('r', W), ...LIM.r);
  // 放不下：加寬中的設定面板先讓到放得下；再不行就照「右、左」的順序縮到各自的下限
  if (l + r > room) {
    if (!fr) r = Math.max(LIM.r[0], Math.min(r, room - l));
    if (l + r > room && !fl) l = Math.max(LIM.l[0], Math.min(l, room - r));
  }
  return { l, r, fl, fr, room };
}

/** 把寬度套到頁面上。回傳這次有沒有變 */
export function applyLayout(app) {
  if (!app.el) return false;
  const m = measure(app), root = document.documentElement, body = document.body;
  const key = `${m.l}|${m.r}|${m.fl}|${m.fr}`;
  body.classList.toggle('mission-fold', m.fl);
  root.style.setProperty('--side-l', m.l + 'px');
  root.style.setProperty('--side-r', m.r + 'px');
  app.el.panel.classList.toggle('wide', !m.fr && m.r >= NAV_AT);
  app.el.mission.classList.toggle('wide', !m.fl && m.l >= COLS_AT);
  body.classList.toggle('panel-wide', !m.fr && !!layoutOf(app).wide);
  if (bars) {
    bars.l.hidden = m.fl; bars.r.hidden = m.fr;
    for (const s of ['l', 'r']) {
      bars[s].setAttribute('aria-valuenow', String(m[s]));
      bars[s].setAttribute('aria-valuemin', String(LIM[s][0]));
      bars[s].setAttribute('aria-valuemax', String(Math.max(LIM[s][0], Math.min(LIM[s][1], m.room - (s === 'l' ? m.r : m.l)))));
    }
  }
  const moved = key !== applyLayout.key;
  applyLayout.key = key;
  if (moved) hooks.changed();
  return moved;
}

/** 拖曳或按鍵調整某一側的寬度 */
function setWidth(app, side, w) {
  const ui = layoutOf(app), m = measure(app);
  const other = side === 'l' ? m.r : m.l;
  const v = Math.round(clamp(w, LIM[side][0], Math.max(LIM[side][0], Math.min(LIM[side][1], m.room - other))));
  ui[side] = v;
  if (side === 'r') ui.wide = false; // 自己拉過寬度就不算「加寬」模式了
  applyLayout(app);
}

/** 回到跟著視窗的預設寬度 */
function resetWidth(app, side) {
  const ui = layoutOf(app);
  delete ui[side];
  if (side === 'r') ui.wide = false;
  applyLayout(app);
  save(app);
  hooks.settled();
}

/** 設定面板的「加寬」：再按一次回到原本的寬度。空間不夠時先把任務面板收起來。回傳現在是不是加寬的 */
export function toggleWide(app, on) {
  const ui = layoutOf(app);
  ui.wide = on == null ? !ui.wide : !!on;
  let foldedNow = false;
  if (ui.wide && !ui.mfold) {
    const m = measure(app);
    if (m.r < WIDE_MIN) { ui.mfold = true; ui.autoFold = true; foldedNow = true; }
  } else if (!ui.wide && ui.autoFold) {
    // 是加寬的時候順手收起來的：還原時一起展開
    ui.mfold = false; delete ui.autoFold; foldedNow = true;
  }
  save(app);
  if (foldedNow) app.renderMissionNow(); // 會呼叫 applyLayout
  app.renderPanel();
  applyLayout(app);
  hooks.settled();
  return { wide: ui.wide, folded: foldedNow && ui.wide };
}

/** 任務面板收起來 / 展開 */
export function foldMission(app, on) {
  const ui = layoutOf(app);
  ui.mfold = on == null ? !ui.mfold : !!on;
  delete ui.autoFold;
  save(app);
  app.renderMissionNow();
  applyLayout(app);
  hooks.settled();
}

/** 右側面板標頭的「加寬 / 還原」按鈕（設備的設定頁面與學習筆記共用） */
export function wideButton(app) {
  const on = isWide(app);
  return h('button', {
    type: 'button', class: 'mini p-wide' + (on ? ' on' : ''), 'aria-pressed': String(on),
    title: on ? '還原面板的寬度（W）' : '加寬這個面板（W）：CLI 的輸出不換行、表單不擠，分頁改成左邊的選單。也可以拖曳面板的邊緣自己調整',
    onclick: () => setWide(app),
  }, icon(on ? 'narrow' : 'widen', 15));
}
/** 切換加寬；空間不夠、順手把任務面板收起來的時候說一聲 */
export function setWide(app, on) {
  const r = toggleWide(app, on);
  if (r.folded) toast('設定面板加寬了；任務面板先收到左邊，點左邊的窄條可以展開', 'info', 4200);
}

export const isWide = (app) => !!layoutOf(app).wide;
export const missionFolded = (app) => !!layoutOf(app).mfold;

/**
 * 裝上兩條拖曳用的把手（放在面板與場景之間的空隙裡，不會蓋到面板的捲軸）。
 * hook.changed：寬度變了（場景的邊界、時鐘、2D 圖要跟著排）；hook.settled：調整告一段落（鏡頭重新對焦）
 */
export function installLayout(app, hook) {
  hooks = { ...hooks, ...hook };
  const make = (side) => {
    const dir = side === 'l' ? 1 : -1;
    const el = h('div', {
      class: 'rz rz-' + side, role: 'separator', tabindex: '0', 'aria-orientation': 'vertical',
      'aria-label': side === 'l' ? '調整任務面板的寬度' : '調整設定面板的寬度',
      title: '拖曳調整面板的寬度；點兩下回到預設（鍵盤：← →）',
    });
    let start = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      start = { x: e.clientX, w: measure(app)[side], moved: false };
      el.setPointerCapture(e.pointerId);
      el.classList.add('drag');
      document.body.classList.add('resizing');
      e.preventDefault();
    });
    el.addEventListener('pointermove', (e) => {
      if (!start) return;
      const dx = (e.clientX - start.x) * dir;
      if (!start.moved && Math.abs(dx) < 3) return;
      start.moved = true;
      setWidth(app, side, start.w + dx);
    });
    const end = (e) => {
      if (!start) return;
      const moved = start.moved;
      start = null;
      try { el.releasePointerCapture(e.pointerId); } catch { /* 已經放開 */ }
      el.classList.remove('drag');
      document.body.classList.remove('resizing');
      if (moved) { save(app); app.renderPanel(); hooks.settled(); }
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('dblclick', () => resetWidth(app, side));
    el.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 48 : 16;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        setWidth(app, side, measure(app)[side] + (e.key === 'ArrowRight' ? step : -step) * dir);
        save(app); hooks.settled();
      } else if (e.key === 'Home' || e.key === 'Enter') resetWidth(app, side);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    return el;
  };
  bars = { l: make('l'), r: make('r') };
  document.body.append(bars.l, bars.r);
  window.addEventListener('resize', () => applyLayout(app));
  applyLayout(app);
}
