// HUD：頂端列、任務面板、封包追蹤主控台、各種對話框
import { h, fill, icon, button, toast, faceplate } from './dom.js';
import { applyLayout, foldMission, missionFolded, wideButton, setWide } from './layout.js';
export { foldMission, setWide };
import { LEVELS, CHAPTERS } from '../levels/catalog.js';
import { CATALOG, CABLES, cableKinds, cableKind, cableMax, mediaFits, pairDist, cableAt, portOf, portSpeed, removeCable, linkInfo, fiberLink } from '../engine/model.js';
import { OPTICS, FIBER, formFits } from '../engine/optics.js';
import { fmtIp } from '../engine/ip.js';
import { pendingOf, fmtDur } from '../engine/sim.js';
import { renderSandbox } from './sandbox.js';
import { kbState, kbView, missionTabs, linkText, levelHint, levelKb, openConcept, kbDocked, toggleKb as kbToggle } from './kb.js';
import { LEVEL_CERTS } from '../data/certs.js';
import { openQuiz, openCerts, openLevelQuiz, hasLevelQuiz, updateReviewBadge } from './quiz.js';
import { openRacks } from './rackview.js';
import { openDrillPicker, randomSeed } from './drill.js';
import { openCustomLevels } from './editor.js';
import { drillable } from '../engine/faults.js';
import { openSolution } from './solution.js';
import { startTutorial } from './tutorial.js';
import { askOptions, askText, askGot } from '../engine/ask.js';
import { openLevelMenu } from './levels-menu.js';

const LOGO =
  '<svg viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#111a38"/><path d="M9 21c5 0 4-10 14-10" stroke="#4fd8c4" stroke-width="3" fill="none" stroke-linecap="round"/><circle cx="9" cy="21" r="3.5" fill="#6ea8ff"/><circle cx="23" cy="11" r="3.5" fill="#4fd8c4"/></svg>';

export const levelNo = (lv) => (lv.drill ? '演練' : lv.custom ? '自訂' : lv.sandbox ? '∞' : `${lv.chapter}-${LEVELS.filter((l) => l.chapter === lv.chapter).indexOf(lv) + 1}`);

// ───────────── 頂端列 ─────────────
/** 上方列的關卡名稱。故障演練的名稱本身就是「故障演練：…」，前面不再重複「故障演練」「演練」 */
const crumbTitle = (lv, ch) => (lv.drill ? lv.title : ch || lv.custom ? `${levelNo(lv)}　${lv.title}` : lv.subtitle);

export function renderTopbar(app) {
  const lv = app.level;
  const ch = CHAPTERS.find((c) => c.id === lv.chapter);
  app.el.topbar.replaceChildren(
    h('div', { class: 'brand', html: LOGO + '<span>Link<em>Up</em></span>' }),
    h('div', { class: 'crumb' }, h('span', { text: ch ? `第 ${ch.id} 章 · ${ch.title}` : lv.custom ? '自訂關卡' : '自由模式' }), h('b', { text: crumbTitle(lv, ch), title: crumbTitle(lv, ch) })),
    h('div', { class: 'spacer' }),
    h('div', { class: 'histbtns' },
      h('button', { class: 'btn ghost icon', id: 'btn-undo', type: 'button', title: '復原上一個變更（Ctrl + Z）', disabled: !app.undoStack.length, onclick: () => app.undo() }, icon('undo', 16)),
      h('button', { class: 'btn ghost icon', id: 'btn-redo', type: 'button', title: '重做（Ctrl + Y）', disabled: !app.redoStack.length, onclick: () => app.redo() }, icon('redo', 16)),
      h('button', { class: 'btn ghost icon' + (app.scene && app.scene.survey ? ' on' : ''), id: 'btn-survey', type: 'button', title: '訊號量測：滑鼠移到地板上，看那個位置收到每台基地台的訊號（像現場勘測的 App）', onclick: (e) => { app.scene.survey = !app.scene.survey; e.currentTarget.classList.toggle('on', app.scene.survey); if (!app.scene.survey) app.scene.surveyEl.style.display = 'none'; } }, icon('bolt', 16)),
      h('button', { class: 'btn ghost icon', id: 'btn-rack', type: 'button', title: '實體配置：機櫃立面圖（設備裝在第幾 U）與樓層平面圖（牆、線路、Wi-Fi 訊號熱圖）', onclick: () => openRacks(app) }, icon('rack', 16)),
      h('button', { class: 'btn ghost icon' + (app.view2d ? ' on' : ''), id: 'btn-view', type: 'button', title: app.view2d ? '回到 3D 場景' : '切換成 2D 邏輯拓撲圖（埠、VLAN、IP 一目了然）', onclick: () => app.toggle2d() }, icon(app.view2d ? 'cube' : 'topo', 16))),
    button('測驗', { ic: 'book', kind: 'ghost quiz-btn', onclick: () => openQuiz(app) }),
    button('證照', { ic: 'award', kind: 'ghost', onclick: () => openCerts(app) }),
    button('提示', { ic: 'bulb', kind: 'ghost', onclick: () => openHints(app) }),
    button('重置', { ic: 'reset', kind: 'ghost tb-min', title: '重置這一關', onclick: () => confirmReset(app) }),
    button('說明', { ic: 'help', kind: 'ghost tb-min', title: '說明與操作方式', onclick: () => openHelp(app) }),
    button('關卡', { ic: 'grid', onclick: () => openLevels(app) }),
  );
  updateReviewBadge(app);
}

/** 復原 / 重做按鈕能不能按 */
export function updateHistory(app) {
  for (const [id, stack] of [['btn-undo', app.undoStack], ['btn-redo', app.redoStack]]) {
    const b = document.getElementById(id);
    if (b) b.disabled = !stack.length;
  }
}

// ───────────── 任務面板 ─────────────
/** 目標現在的狀態：'pass'、'fail'、'running'、'old'（設定改過，結果過期）或 ''（還沒測） */
const objState = (app, i) => {
  const r = app.results[i];
  return r === 'running' ? 'running' : !r ? '' : r.stale ? 'old' : r.pass ? 'pass' : 'fail';
};
const passCount = (app, objs) => objs.filter((_, i) => objState(app, i) === 'pass').length;

/**
 * 任務說明拆成「情境」與「要做的事」：從第一個以「請」開頭的句子切開（後面的規定、限制跟著要做的事）。
 * 沒有這種句子，或一開頭就是，整段照原樣顯示
 */
export function briefParts(text) {
  const t = String(text ?? '');
  const s = t.match(/[^。！？]+[。！？]+[」』）)]*|[^。！？]+$/g) || [t];
  if (s.join('').length !== t.length) return [t, ''];
  const i = s.findIndex((x) => /^\s*請/.test(x));
  return i > 0 ? [s.slice(0, i).join('').trim(), s.slice(i).join('').trim()] : [t, ''];
}

/** 分頁列（任務 / 知識庫）最右邊多一顆「收起來」 */
function missionBar(app) {
  const bar = missionTabs(app);
  bar.append(h('button', { type: 'button', class: 'mini m-fold', title: '收起任務面板，讓場景寬一點（收起來之後還是可以執行測試）', 'aria-label': '收起任務面板', onclick: () => foldMission(app, true) }, icon('chevron', 15)));
  return bar;
}

/** 目標的小圓點：一眼看出幾項過了；點一下跳到那一項 */
function objDots(app, objs, vertical) {
  return h('div', { class: 'm-dots' + (vertical ? ' v' : '') }, objs.map((o, i) => h('button', {
    type: 'button', class: 'm-dot ' + objState(app, i), title: `目標 ${i + 1}：${o.label}`, 'aria-label': `目標 ${i + 1}`, onclick: () => showObjective(app, i),
  })));
}

/** 把某一項目標捲到看得到的地方（面板收著、或正在看知識庫時先切回任務） */
export function showObjective(app, i) {
  const k = kbState(app);
  if (missionFolded(app)) foldMission(app, false);
  if (k.tab !== 'mission') { k.tab = 'mission'; renderMission(app); }
  const el = app.el.mission.querySelectorAll('.objs .obj')[i];
  if (!el) return;
  // 兩欄的時候目標那一欄自己捲；一欄的時候捲的是整個面板
  const side = el.closest('.m-side');
  const box = side && getComputedStyle(side).overflowY !== 'visible' ? side : el.closest('.m-scroll');
  // 不用 scrollIntoView：它會連固定版面的頁面本身一起捲
  const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
  box.scrollTop = Math.max(0, top - 14);
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
}

/** 收起來的任務面板：一條窄邊，留著進度與「執行測試」 */
function missionRail(app) {
  const lv = app.level, objs = lv.sandbox ? [] : app.objectives(), pass = passCount(app, objs);
  return [
    h('button', { type: 'button', class: 'm-unfold', title: '展開任務面板', onclick: () => foldMission(app, false) },
      icon('chevron', 14), h('span', { text: lv.sandbox ? '自由模式' : '任務' }),
      objs.length > 0 && h('em', { class: 'm-rail-n' + (pass === objs.length ? ' all' : ''), text: `${pass}/${objs.length}` })),
    objs.length > 0 && objDots(app, objs, true),
    !lv.sandbox && h('button', {
      type: 'button', class: 'm-rail-run' + (app.running ? ' on' : ''), title: app.running ? '測試中… 按一下快轉' : '執行測試（Ctrl + Enter）', 'aria-label': '執行測試',
      onclick: () => (app.running ? app.fastForward() : app.run()),
    }, icon(app.running ? 'fast' : 'play', 16)),
  ];
}

export function renderMission(app) {
  const lv = app.level;
  const root = app.el.mission, k = kbState(app);
  if (missionFolded(app)) { fill(root, missionRail(app)); applyLayout(app); return; }
  // 知識庫釘在左側的時候才顯示在這個面板裡（預設是開閱讀視窗）
  if (k.tab === 'kb' && kbDocked(app)) {
    fill(root, missionBar(app), kbView(app), !lv.sandbox && missionFoot(app));
    applyLayout(app);
    return;
  }
  if (lv.sandbox) { renderSandbox(app); root.prepend(missionBar(app)); applyLayout(app); return; }
  const keep = ['.m-scroll:not(.kb-scroll)', '.m-main', '.m-side'].map((s) => root.querySelector(s)?.scrollTop || 0);
  const folds = (app.secFold ||= {});
  /** 可以收合的小節（這一關看過的說明可以先收起來，目標就不用一直往下捲） */
  const sec = (id, title, count, content) => {
    const shut = !!folds[id];
    return h('section', { class: 'm-sec' + (shut ? ' shut' : ''), 'data-sec': id },
      h('h3', { class: 'sec' }, h('button', { type: 'button', class: 'sec-h', 'aria-expanded': String(!shut), title: shut ? '展開' : '收起來', onclick: () => { folds[id] = !shut; renderMission(app); } },
        icon('chevron', 12), h('span', { text: title }), count != null && h('em', { text: count }))),
      !shut && content);
  };
  let anyStale = false;
  const objs = lv.objectives.map((o, i) => {
    const r = app.results[i];
    const st = r === 'running' ? 'running' : !r ? '' : r.pass ? 'pass' : 'fail';
    if (r && r.stale) anyStale = true;
    const why = st !== 'fail' ? '' : o.expect === false ? '這條連線應該被擋下來，但現在是通的。' : r.reason;
    // 觀察題：點一下是作答，不是測試；答對之後把說明留在下面
    if (o.type === 'ask') {
      const mine = askText(app.state, o);
      return h('button', { type: 'button', class: `obj ask ${st} ${r && r.stale ? 'old' : ''}`, title: '點一下作答', onclick: () => openAsk(app, i) },
        h('span', { class: 'st' }, st === 'pass' ? icon('check', 13) : st === 'fail' ? icon('x', 13) : icon('edit', 11)),
        h('span', { class: 'lb', text: o.label }),
        h('span', { class: 'ans' + (mine ? '' : ' none') }, mine ? ['你的答案：', h('b', { text: mine })] : '觀察題 · 點一下作答'),
        why && !(r && r.empty) && h('span', { class: 'why', text: why }),
        st === 'pass' && o.explain && h('span', { class: 'why ok', text: o.explain }));
    }
    return h('button', { type: 'button', class: `obj ${st} ${r && r.stale ? 'old' : ''}`, title: '點一下只測試這一項', onclick: () => app.run([i]) },
      h('span', { class: 'st' }, st === 'pass' ? icon('check', 13) : st === 'fail' ? icon('x', 13) : null),
      h('span', { class: 'lb', text: o.label }),
      why && h('span', { class: 'why', text: why }));
  });
  const copy = (v) => () => navigator.clipboard?.writeText(v).then(() => toast('已複製：' + v), () => {});
  // 已知資訊的值常常是「A · B · C」好幾段：每一段自己成一塊，換行的時候從段與段之間斷，不會把位址切成兩半
  const givenValue = (v) => {
    const segs = String(v).split(/\s*·\s*/);
    return h('b', { class: 'mono gv', title: '點一下複製', onclick: copy(v) },
      segs.length > 1 ? segs.map((s, n) => [n > 0 && ' ', h('span', { class: 'gseg' }, s, n < segs.length - 1 && h('i', { class: 'gsep', text: ' ·' }))]) : String(v));
  };
  const hint = levelHint(lv), [story, ask] = briefParts(lv.brief);
  const main = h('div', { class: 'm-main' },
    h('div', { class: 'm-head' }, h('span', { class: 'm-no', text: levelNo(lv) }), h('div', null, h('h1', { text: lv.title }), h('p', { text: lv.subtitle }))),
    lv.drill && h('div', { class: 'drill-bar' }, icon('clock', 14), h('span', { id: 'drill-timer', text: '' }), h('button', { class: 'mini', type: 'button', title: '放棄這次演練，看答案', onclick: () => giveUp(app) }, '看答案')),
    h('div', { class: 'm-chips' },
      h('div', { class: 'chips' }, lv.tags.map((t) => h('span', { class: 'chip', text: t }))),
      LEVEL_CERTS[lv.id] && h('div', { class: 'chips', title: '這一關對應的證照考試條目（點一下開啟證照地圖）', onclick: () => openCerts(app) },
        LEVEL_CERTS[lv.id].slice(0, 4).map((t) => h('span', { class: 'chip cert', text: t })),
        LEVEL_CERTS[lv.id].length > 4 && h('span', { class: 'chip cert', text: `+${LEVEL_CERTS[lv.id].length - 4}` }))),
    sec('brief', '任務說明', null, h('div', { class: 'brief' },
      h('p', { class: 'b-story' }, linkText(story, null, hint)),
      ask && h('p', { class: 'b-ask' }, linkText(ask, null, hint)))),
    lv.given && sec('given', '已知資訊', lv.given.length, h('div', { class: 'given' }, lv.given.map(([k, v]) => h('div', { class: 'g-row' }, h('span', { text: k }), givenValue(v))))),
  );
  const side = h('div', { class: 'm-side' },
    h('section', { class: 'm-sec', 'data-sec': 'objs' },
      h('h3', { class: 'sec' }, h('span', { class: 'sec-h still' }, h('span', { text: '任務目標' }), h('em', { text: `${passCount(app, lv.objectives)} / ${lv.objectives.length}` }))),
      h('div', { class: 'objs' }, objs),
      anyStale && h('div', { class: 'stale-note', text: '設定已經變更，變淡的結果需要重新測試。' })));
  const scroll = h('div', { class: 'm-scroll cols' }, main, side);
  fill(root, missionBar(app), scroll, missionFoot(app));
  applyLayout(app);
  [scroll, main, side].forEach((el, n) => { el.scrollTop = keep[n]; });
}

/** 任務面板最下面：目標的進度與執行測試（知識庫分頁也看得到） */
function missionFoot(app) {
  const lv = app.level, objs = lv && !lv.sandbox ? lv.objectives : [], pass = passCount(app, objs);
  return h('div', { class: 'm-foot' },
    objs.length > 0 && h('div', { class: 'm-prog' + (pass === objs.length ? ' all' : '') }, objDots(app, objs), h('span', { text: `${pass} / ${objs.length} 通過` })),
    button(app.running ? '測試中… 按空白鍵快轉' : '執行測試', { ic: app.running ? 'fast' : 'play', kind: 'primary big', onclick: () => (app.running ? app.fastForward() : app.run()) }),
    h('small', { text: objs.some((o) => o.type === 'ask') ? '點目標可以只測試那一項；觀察題點一下作答' : '點單一目標可以只測試那一項' }));
}

/** 觀察題的作答視窗：選擇題（單選 / 複選）或填空 */
export function openAsk(app, i) {
  const o = app.objectives()[i];
  if (!o || o.type !== 'ask') return;
  if (app.running) { toast('測試還在進行，等它跑完（或按空白鍵快轉）再作答'); return; }
  const opts = askOptions(app.state, o), cur = askGot(app.state, o);
  let pick = o.multi ? new Set([].concat(cur || []).map(String)) : cur != null ? String(cur) : null;
  const send = button('送出答案', { ic: 'check', kind: 'primary', onclick: () => submit() });
  const HINT = { mac: '例如 00:1A:2B:3C:4D:5E（分隔符號與大小寫都可以）', ip: '例如 192.168.1.10', number: '填數字', port: '例如 Gi0/3', text: '' };
  const input = !opts && h('input', {
    class: 'inp mono ask-inp', type: 'text', spellcheck: 'false', autocomplete: 'off', value: cur != null ? String(cur) : '', placeholder: HINT[o.input] || '',
    oninput: () => { send.disabled = !input.value.trim(); },
    onkeydown: (e) => { if (e.key === 'Enter' && input.value.trim()) { e.preventDefault(); submit(); } else if (e.key !== 'Escape') e.stopPropagation(); },
  });
  const list = h('div', { class: 'qopts' });
  const draw = () => {
    if (!opts) return;
    list.replaceChildren(...opts.map((x, n) => {
      const on = o.multi ? pick.has(String(x.v)) : pick === String(x.v);
      return h('button', { type: 'button', class: 'qopt' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false', onclick: () => {
        if (o.multi) { if (on) pick.delete(String(x.v)); else pick.add(String(x.v)); } else pick = String(x.v);
        send.disabled = o.multi ? !pick.size : pick == null;
        draw();
      } }, h('span', { class: 'ql', text: o.multi ? (on ? '✓' : '') : 'ABCDEFGH'[n] }), h('span', { text: x.t }));
    }));
  };
  function submit() {
    const v = opts ? (o.multi ? opts.map((x) => String(x.v)).filter((k) => pick.has(k)) : (opts.find((x) => String(x.v) === pick) || {}).v) : input.value.trim();
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) return;
    closeModal();
    app.answer(i, v);
  }
  send.disabled = opts ? (o.multi ? !pick.size : pick == null) : !(cur != null);
  draw();
  modal([
    h('div', { class: 'ask-top' }, h('span', { class: 'p-badge', text: o.multi ? '觀察題 · 複選' : '觀察題' }), h('span', { class: 'muted', text: `目標 ${i + 1}` })),
    h('h2', { class: 'qq' }, linkText(o.q || o.label, null, levelHint(app.level))),
    o.tip && h('div', { class: 'ask-tip' }, icon('search', 14), h('span', null, linkText(o.tip, null, levelHint(app.level)))),
    opts ? list : h('label', { class: 'field' }, h('span', { class: 'f-label', text: '你的答案' }), input),
    h('div', { class: 'd-actions' }, button('先去觀察', { kind: 'ghost', onclick: closeModal }), send),
  ]);
  if (input) setTimeout(() => input.focus(), 30);
}

// ───────────── 右側：沒有選取設備時顯示學習筆記 ─────────────
export function renderGuide(app, root) {
  const lv = app.level;
  root.dataset.view = '';
  const fold = (v) => { app.store.guideFold = v; app.saveStore(); app.renderPanel(); };
  // 收起來：只留一條窄窄的邊，場景多出一大塊空間；點設備時設定頁面照樣會展開
  if (app.store.guideFold) {
    root.replaceChildren(h('button', { type: 'button', class: 'p-unfold', title: '展開學習筆記', onclick: () => fold(false) }, icon('book', 16), h('span', { text: '學習筆記' }), icon('chevron', 14)));
    return;
  }
  root.replaceChildren(
    h('div', { class: 'p-head' }, h('div', { class: 'p-badge', text: '學習筆記' }),
      wideButton(app),
      h('button', { type: 'button', class: 'mini p-fold', title: '收起學習筆記，讓場景寬一點（點設備時，設定頁面照樣會出現）', onclick: () => fold(true) }, icon('chevron', 15)),
      h('div', { class: 'p-title' }, h('h2', { text: '這一關的新觀念' }), h('p', { class: 'muted', text: '點場景中的設備，這裡會變成它的設定頁面' }))),
    h('div', { class: 'p-body guide' }, h('div', { class: 'g-cols' },
      lv.learn.map((c) => h('div', { class: 'card learn' }, h('b', { text: c.t }), h('p', null, linkText(c.d, null, levelHint(lv))))),
      levelKb(lv).length > 0 && h('div', { class: 'card kb-more' }, h('div', { class: 'card-h' }, icon('book', 15), h('b', { text: '想知道更多？' })),
        h('p', { class: 'muted', text: '底線的名詞滑鼠移上去看摘要、點一下開完整的說明。這一關用到的觀念：' }),
        h('div', { class: 'chips' }, levelKb(lv).slice(0, 8).map((c) => h('button', { type: 'button', class: 'chip kb-see', title: c.sum, onclick: () => openConcept(app, c.id) }, c.t)))),
      h('div', { class: 'card' }, h('div', { class: 'card-h' }, h('b', { text: '操作方式' })),
        h('div', { class: 'keys' },
          h('div', null, h('kbd', { text: '拖曳設備' }), '拉到另一台設備上放開 → 接上網路線'),
          h('div', null, h('kbd', { text: '點設備' }), '開啟設定頁面'),
          h('div', null, h('kbd', { text: '點網路線' }), '查看速率與距離、拔除'),
          h('div', null, h('kbd', { text: '選取設備' }), '它的每條線中間會標出兩端的埠名；滑鼠移到線上也看得到'),
          h('div', null, h('kbd', { text: '點追蹤紀錄' }), '標著「封包」的那幾行可以打開，看 MAC / IP / 埠號'),
          h('div', null, h('kbd', { text: 'Ctrl + Z' }), '復原上一個變更，Ctrl + Y 重做'),
          h('div', null, h('kbd', { text: '時鐘' }), '場景上方的時鐘可以暫停、加速，或快轉到網路穩定'),
          h('div', null, h('kbd', { text: '拖曳空白處' }), '平移畫面，滾輪縮放，右鍵拖曳旋轉'),
          h('div', null, h('kbd', { text: '空白鍵' }), '快轉封包動畫'))),
      h('div', { class: 'card' }, h('div', { class: 'card-h' }, h('b', { text: '圖例' })),
        h('div', { class: 'legend' },
          h('span', null, h('i', { style: { background: '#4f9cf9' } }), 'Cat6 銅纜'),
          h('span', null, h('i', { class: 'dotp', style: { background: '#7df3ff' } }), '請求封包'),
          h('span', null, h('i', { style: { background: '#f5b547' } }), 'DAC 直連銅纜'),
          h('span', null, h('i', { class: 'dotp', style: { background: '#7dffb0' } }), '回應封包'),
          h('span', null, h('i', { style: { background: '#35d6c1' } }), '多模光纖'),
          h('span', null, h('i', { class: 'dotp', style: { background: '#c9b0ff' } }), 'DNS 查詢'),
          h('span', null, h('i', { style: { background: '#f7e04a' } }), '單模光纖'),
          h('span', null, h('i', { class: 'dotp', style: { background: '#ffc857' } }), 'VPN 加密封包'),
          h('span', null, h('i', { style: { background: '#4a5470' } }), '沒有燈號的線'),
          h('span', null, h('i', { style: { background: '#9a7a2e' } }), '被 STP 封鎖'),
          h('span', null, h('i', { class: 'dotp', style: { background: '#ff9f5a' } }), 'ARP（詢問 MAC）'),
          h('span', null, h('i', { class: 'dotp', style: { background: '#ff8fd0' } }), 'DHCP 交握'),
          h('span', null, h('i', { style: { background: '#f5a623' } }), 'STP 還在等待（閃爍）'))))),
  );
}

// ───────────── 模擬時鐘 ─────────────
export const fmtClock = (t) => {
  const s = Math.floor(t), d = Math.floor(s / 86400);
  const two = (n) => String(n).padStart(2, '0');
  return (d ? `${d} 天 ` : '') + `${two(Math.floor((s % 86400) / 3600))}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`;
};

export function initClock(app) {
  const time = h('b', { class: 'mono ck-time' });
  const play = h('button', { class: 'mini', type: 'button', onclick: () => { app.paused = !app.paused; updateClock(app); } });
  const speeds = h('div', { class: 'ck-speeds' }, [1, 10, 60].map((v) => h('button', {
    type: 'button', class: 'ck-sp', data: { v }, text: v + '×', title: `時間以 ${v} 倍速前進`,
    onclick: () => { app.speed = v; app.paused = false; updateClock(app); },
  })));
  const skip = h('button', { class: 'btn sm ghost ck-skip', type: 'button', title: '讓時間直接前進 30 秒', onclick: () => app.skip(30) }, '+30 秒');
  const pend = h('button', { class: 'btn sm ck-pend', type: 'button', onclick: () => app.settleNow() });
  const el = h('div', { id: 'clock', class: 'glass', title: '模擬時間：STP、OSPF、VRRP、DHCP 租約、ARP 快取都照這個時鐘走' }, play, time, speeds, skip, pend);
  document.body.append(el);
  app.clockUi = { el, time, play, speeds, pend, avail: 9999, fitKey: '' };
  updateClock(app);
}

/** 場景上方的空間不夠寬時，逐級收起次要的內容，不要蓋到兩側的面板 */
export function fitClock(app) {
  const u = app.clockUi;
  if (!u) return;
  const key = [u.avail, u.time.textContent.length, u.pend.style.display, u.pend.textContent.length].join('|');
  if (key === u.fitKey) return;
  u.fitKey = key;
  u.el.classList.remove('c1', 'c2', 'c3');
  for (const c of ['c1', 'c2', 'c3']) {
    if (u.el.offsetWidth <= u.avail) break;
    u.el.classList.add(c);
  }
}

export function updateClock(app) {
  const u = app.clockUi;
  if (!u || !app.state) return;
  u.time.textContent = 'T+' + fmtClock(app.state.clock || 0);
  u.play.replaceChildren(icon(app.paused ? 'play' : 'pause', 13));
  u.play.title = app.paused ? '時間暫停中，點一下繼續' : '暫停時間';
  for (const b of u.speeds.children) b.classList.toggle('on', !app.paused && +b.dataset.v === app.speed);
  u.el.classList.toggle('paused', !!app.paused);
  const p = pendingOf(app.state);
  u.pend.style.display = p.length ? '' : 'none';
  if (p.length) {
    const left = p[p.length - 1].at - app.state.clock;
    u.pend.replaceChildren(icon('fast', 13), h('span', { class: 'ck-long', text: '收斂中，' }), h('span', { text: `還要 ${fmtDur(left)}` }));
    u.pend.title = '網路還在收斂。點一下讓時間快轉到穩定為止\n\n' + [...new Set(p.map((x) => x.text))].slice(0, 8).join('\n');
  }
  u.el.classList.toggle('pending', !!p.length);
  fitClock(app);
}

// ───────────── 封包追蹤主控台 ─────────────
export function initConsole(app) {
  const root = app.el.console;
  const body = h('div', { class: 'c-body' });
  const sub = h('span', { class: 'c-sub' });
  root.replaceChildren(
    h('div', { class: 'c-head', title: '收合 / 展開', onclick: () => root.classList.toggle('min') }, icon('terminal', 15), h('b', { text: '封包追蹤' }), sub, h('span', { class: 'mini' }, icon('down', 14))),
    body,
  );
  const end = () => { body.scrollTop = body.scrollHeight; };
  return {
    clear() { body.replaceChildren(); sub.textContent = ''; },
    empty() {
      body.replaceChildren(h('div', { class: 'c-empty', text: '按「執行測試」，或在電腦的終端機輸入 ping，這裡會列出封包一站一站怎麼走、在哪裡被丟掉。' }));
      sub.textContent = '';
    },
    group(title) { body.append(h('div', { class: 'cg', text: title })); sub.textContent = title; end(); },
    lines(log, state) {
      for (const l of log) {
        body.append(h('div', {
          class: 'cl k-' + l.kind + (l.frame ? ' has-frame' : ''), title: l.frame ? '點一下檢視這個封包的標頭' : null,
          onclick: (e) => { app.scene.pulse(l.dev, 0xffffff); if (l.frame) openFrame(l, state, e.clientX, e.clientY); },
        },
          h('span', { class: 'who', text: state.devices[l.dev]?.name || '' }),
          h('span', { class: 'msg' }, l.text, l.frame && h('i', { class: 'fr-chip', text: '封包' }))));
      }
      end();
    },
    result(ok, text) { body.append(h('div', { class: 'cr ' + (ok ? 'pass' : 'fail'), text })); end(); },
  };
}

// ───────────── 對話框 ─────────────
let modalClose = null;
export function modal(content, { wide, onClose } = {}) {
  closeModal();
  const dlg = h('div', { class: 'dialog' + (wide ? ' wide' : '') }, content);
  const bd = h('div', { class: 'backdrop', onpointerdown: (e) => { if (e.target === bd) closeModal(); } }, dlg);
  document.getElementById('modal-root').append(bd);
  modalClose = () => { bd.remove(); modalClose = null; onClose?.(); };
  return dlg;
}
export function closeModal() { if (modalClose) modalClose(); }
export const modalOpen = () => !!modalClose;

let popover = null;
/** 這條線為什麼在 Port-channel 裡被停用：先看設定不相容的那一端，對端只是跟著停用 */
function suspWhy(st, c) {
  const l = [c.a, c.b].map((e) => ((st.devices[e.dev].rt.lag || {})[e.port])).filter((x) => x && x.state === 'suspended');
  return (l.find((x) => x.ios) || l[0] || {}).why || '兩端的設定不相容';
}
function onDocDown(e) { if (popover && !popover.contains(e.target)) closePopover(); }
export function closePopover() {
  if (!popover) return;
  popover.remove(); popover = null;
  document.removeEventListener('pointerdown', onDocDown, true);
}

const PORT_NAMES = { 22: 'SSH', 23: 'Telnet', 53: 'DNS', 67: 'DHCP', 80: 'HTTP', 123: 'NTP', 161: 'SNMP', 443: 'HTTPS', 500: 'IKE', 514: 'Syslog', 1812: 'RADIUS', 3306: 'MySQL', 3389: 'RDP', 4500: 'IPsec NAT-T' };
const PROTO_NO = { icmp: 1, tcp: 6, udp: 17, esp: 50, gre: 47 };

/** 封包檢視：追蹤紀錄裡某一段訊框的第二、三、四層標頭 */
function openFrame(l, state, x, y) {
  closePopover();
  const f = l.frame;
  const port = (p) => (PORT_NAMES[p] ? `${p}（${PORT_NAMES[p]}）` : String(p));
  const layer = (no, name, text, extra) => h('div', { class: 'fr-layer l' + no },
    h('span', { class: 'fr-no', text: 'L' + no }),
    h('div', null, h('b', { text: name }), h('span', { class: 'mono', text }), extra && h('em', { text: extra })));
  const upper = f.v6
    ? (f.err
      ? layer(3, 'ICMPv6', f.err.type === 'timex' ? 'Time Exceeded（type 3）' : f.err.type === 'toobig' ? `Packet Too Big（type 2，MTU ${f.err.mtu}）` : `Destination Unreachable（type 1，code ${f.err.code}）`,
        f.err.type === 'toobig' ? `封包比下一段的 MTU 大：IPv6 的路由器不會分段，只能丟掉，並把那一段的 MTU 告訴來源（${f.err.orig.src6}）。來源收到之後自己改小` : `路由器丟掉封包之後回給來源的錯誤訊息，裡面帶著原本那個封包（${f.err.orig.src6} → ${f.err.orig.dst6}）的開頭`)
      : f.proto === 'icmp'
      ? layer(3, 'ICMPv6', f.reply ? 'Echo Reply（type 129）' : 'Echo Request（type 128）', `識別碼 ${f.id || 1} · IPv6 的 ping。${f.frag ? `整個封包 ${f.len} 個位元組，來源切成 ${f.pieces} 片（每一片最大 ${f.frag}，各自帶著 Fragment 標頭）：IPv6 只有來源可以分段` : '鄰居探索（NS / NA）與 RA 也都是 ICMPv6：IPv6 沒有 ARP'}`)
      : layer(4, f.proto.toUpperCase(), `埠 ${port(f.sport)}  →  埠 ${port(f.dport)}`, f.proto === 'tcp'
        ? (f.rst ? (f.seq != null ? '旗標 RST + ACK：三向交握已經完成，連線剛建立就被對方重設。用戶端看到的是 Connection reset by peer' : '旗標 RST + ACK：那個埠不接受連線，對方的核心直接重設。用戶端收到之後馬上知道被拒絕（Connection refused），不用等到逾時') : f.fin ? '旗標 FIN + ACK：這一端沒有資料要送了，結束連線' : f.bulk ? `旗標 ACK：資料區段，整個封包 ${f.len} 個位元組（資料 ${f.len - 60}）。IPv6 的封包在路上不能分段` : f.ack ? '旗標 ACK：三向交握的第三步，連線建立完成'
          : `${f.reply ? '旗標 SYN + ACK：三向交握的第二步' + (f.retx ? '（重送：上一個 SYN-ACK 沒有送到用戶端）' : '') : '旗標 SYN：三向交握的第一步，請求建立連線' + (f.retx ? `（第 ${f.retx} 次重送：前一個 SYN 送出去之後什麼都沒收到）` : '')}${f.mss ? ` · MSS ${f.mss}` : ''}`) : 'UDP 不建立連線，直接送出'))
    : f.proto === 'icmp' && f.icmpErr
    ? layer(3, 'ICMP', f.icmpErr === 'timex' ? 'Time Exceeded（type 11，code 0）' : f.icmpErr === 'unreach' ? `Destination Unreachable（type 3，code ${f.code}）` : `需要分段（type 3，code 4，下一段的 MTU ${f.mtu}）`,
      f.icmpErr === 'timex' ? 'TTL 減到 0 的那一台路由器回給來源的訊息（traceroute 靠它知道每一站是誰），裡面帶著原本那個封包的 IP 標頭和後面 8 個位元組'
        : f.icmpErr === 'unreach' && f.code === 3 ? '目的地回的：那個 UDP 埠沒有程式在聽（traceroute 靠它知道到了）。裡面帶著原本那個封包的 IP 標頭和後面 8 個位元組'
          : '路由器丟掉封包之後回給來源的錯誤訊息，裡面帶著原本那個封包的 IP 標頭和後面 8 個位元組')
    : f.proto === 'icmp'
    ? layer(3, 'ICMP', f.reply ? 'Echo Reply（type 0）' : 'Echo Request（type 8）', `識別碼 ${f.reply ? f.dport : f.sport} · ICMP 沒有埠號，靠識別碼配對請求與回應`)
    : f.proto === 'esp' && f.ssl
      ? layer(4, 'TCP + TLS（SSL-VPN）', '加密的內容', '原本的封包包在用戶端與 VPN 伺服器之間的 TLS 連線裡。對中途的設備來說，這只是一條普通的 TCP 連線，所以可以穿過 NAT')
      : f.proto === 'esp' || f.natt
      ? layer(3, f.natt ? 'UDP 4500 + ESP（NAT-T）' : 'ESP（IPsec）', '加密的內容', f.natt ? '中間有 NAT：ESP 再包進 UDP 4500，PAT 才有埠號可以轉換。裡面的內容一樣是加密的' : '原本的 IP 標頭、埠號與資料都包在裡面，中途的設備只看得到兩端 VPN 閘道的位址')
      : f.vx3
      ? layer(4, 'UDP 4789 + VXLAN', `VNI ${f.vx3.vni} · 裡面：${fmtIp(f.vx3.inner.src)}  →  ${fmtIp(f.vx3.inner.dst)}`, `進來的 Leaf 查完路由，把整個封包包進 VXLAN：VNI ${f.vx3.vni} 是 VRF ${f.vx3.vrf} 的 L3VNI，對面的 Leaf 靠它知道要用哪個 VRF 的路由表。中間的 Spine 只看得到外層的兩個 VTEP 位址`)
      : f.proto === 'gre'
      ? layer(3, 'GRE', `裡面：${fmtIp((f.gre && f.gre.inner && f.gre.inner.src) || 0)}  →  ${fmtIp((f.gre && f.gre.inner && f.gre.inner.dst) || 0)}`, '原本的封包外面再包一層 IP + GRE 標頭（多 24 位元組），沒有加密：中途的設備看得到裡面的位址與內容')
      : layer(4, f.proto.toUpperCase(), `埠 ${port(f.sport)}  →  埠 ${port(f.dport)}`,
        f.proto === 'tcp' ? (f.rst ? (f.seq != null ? '旗標 RST + ACK：三向交握已經完成，連線剛建立就被對方重設。用戶端看到的是 Connection reset by peer' : '旗標 RST + ACK：那個埠不接受連線，對方的核心直接重設。用戶端收到之後馬上知道被拒絕（Connection refused），不用等到逾時') : f.fin ? '旗標 FIN + ACK：這一端沒有資料要送了，結束連線' : f.ack ? '旗標 ACK：三向交握的第三步，連線建立完成' : f.reply ? '旗標 SYN + ACK：三向交握的第二步' + (f.retx ? '（重送：上一個 SYN-ACK 沒有送到用戶端）' : '') : '旗標 SYN：三向交握的第一步，請求建立連線' + (f.retx ? `（第 ${f.retx} 次重送：前一個 SYN 送出去之後什麼都沒收到）` : '')) : 'UDP 不建立連線，直接送出');
  popover = h('div', { class: 'popover frame', style: { left: Math.max(12, Math.min(x - 60, innerWidth - 404)) + 'px' } },
    h('div', { class: 'fr-head' }, h('b', { text: '封包檢視' }), h('span', { text: `${state.devices[l.dev]?.name || ''} 送出的這一段` })),
    // VXLAN：兩台 VTEP 之間多了一層外層標頭，中間的設備只看得到這一層
    f.vx && layer(3, 'VXLAN 的外層（兩台 VTEP 之間才有）', `${fmtIp(f.vx.src)}  →  ${fmtIp(f.vx.dst)} · UDP 4789 · VNI ${f.vx.vni}`, '進來的 Leaf 把下面這整個訊框包進 UDP，中間的 Spine 只看得到這一層，照一般的路由轉送；對面的 Leaf 拆開之後才是原本的訊框。外層一共多 50 位元組'),
    layer(2, f.wifi ? '乙太網路 / 802.11 無線' : '乙太網路', `${f.smac}  →  ${f.dmac}`,
      f.tags.length ? `經過 Trunk 時帶著 802.1Q 標籤：VLAN ${f.tags.join('、')}` : '來源 MAC → 目的 MAC，只在這一段線路上有效'),
    f.v6
      ? layer(3, 'IPv6', `${f.src6}  →  ${f.dst6}`, `Hop Limit ${f.hl} · Next Header ${f.proto === 'icmp' ? '58（ICMPv6）' : f.proto === 'tcp' ? '6（TCP）' : '17（UDP）'} · EtherType 0x86dd`)
      : layer(3, 'IPv4', `${fmtIp(f.src)}  →  ${fmtIp(f.dst)}`, `TTL ${f.ttl} · 協定號 ${f.ssl ? '6（TCP）' : `${PROTO_NO[f.proto]}（${f.proto.toUpperCase()}）`}`),
    upper,
    h('p', { class: 'fr-note', text: f.v6 ? '每經過一台路由器，MAC 位址就換成下一段的；IPv6 位址從頭到尾不變，Hop Limit 每一站減 1。IPv6 的標頭固定 40 個位元組，沒有檢查碼，路由器也不替封包分段。'
      : '每經過一台路由器，MAC 位址就換成下一段的；IP 位址從頭到尾不變（經過 NAT 除外），TTL 每一站減 1。' }));
  document.body.append(popover);
  // 盡量放在點擊位置的上方，但不能超出視窗
  const ph = popover.offsetHeight;
  popover.style.top = Math.max(8, Math.min(y - ph - 14, innerHeight - ph - 8)) + 'px';
  setTimeout(() => document.addEventListener('pointerdown', onDocDown, true), 0);
}

/** 光纖的兩端：收發器（可以更換）、量到的光功率、清潔接頭 */
function fiberBox(app, c, A, B, x, y) {
  const st = app.state, f = fiberLink(st, c);
  if (!f) return null;
  const reopen = () => { app.changed(); app.renderPanel(); openCableMenu(app, c.id, x, y); };
  const end = (k, D) => {
    const o = OPTICS[f.optics[k]] || {}, media = portOf(D, c[k].port).media, sp = portSpeed(D, portOf(D, c[k].port));
    const sel = h('select', { class: 'inp sel xcvr-sel', title: '更換這一端的收發器' }, Object.entries(OPTICS).filter(([, x]) => formFits(x.form, media) && x.speed <= sp && x.fiber === c.kind).map(([pn, x]) =>
      h('option', { value: pn, selected: pn === f.optics[k], text: `${pn}（${x.type}${x.vendor !== 'Cisco' ? '・第三方' : ''}）` })));
    sel.addEventListener('change', () => { c.optics = { ...(c.optics || {}), ...f.optics, [k]: sel.value }; toast(`${D.name}：換上 ${sel.value}`); reopen(); });
    const rx = !f.link.down && f.link.rx ? f.link.rx[k] : null;
    return h('div', { class: 'xcvr-end' }, h('span', { class: 'mono', text: `${D.name} [${portOf(D, c[k].port).label}]` }), sel,
      h('span', { class: 'muted', style: { fontSize: '12px' }, text: `${o.nm || '?'} nm · ${o.fiber === 'smf' ? '單模' : '多模'} · 最長 ${o.reach >= 1000 ? o.reach / 1000 + ' 公里' : o.reach + ' 公尺'}${rx != null ? ` · 收到 ${rx} dBm（靈敏度 ${o.rx} dBm）` : ''}` }));
  };
  return h('div', { class: 'xcvr-box' },
    end('a', A), end('b', B),
    f.link.marginal && h('span', { class: 'note warn', text: '收到的光太弱：燈有亮，但訊框有 CRC 錯誤、會掉封包。常見的原因是接頭髒了、光纖彎太多或太長。' }),
    // 平行光纖的收發器（MPO 接頭）：跳線的極性
    (OPTICS[f.optics.a] || {}).mpo || (OPTICS[f.optics.b] || {}).mpo ? h('label', { class: 'xcvr-end', 'data-polarity': '1' }, h('span', { class: 'mono', text: 'MPO 跳線的極性' }),
      (() => { const ps = h('select', { class: 'inp sel kind-sel', title: '平行光纖的收發器之間要用 Type-B（交叉）' }, [['B', 'Type-B（交叉：一端的第 1 芯接到另一端的第 12 芯）'], ['A', 'Type-A（直通：第 1 芯接第 1 芯）']].map(([v, t]) => h('option', { value: v, selected: (c.polarity || 'B') === v, text: t })));
        ps.addEventListener('change', () => { if (ps.value === 'B') delete c.polarity; else c.polarity = 'A'; toast(`換成 Type-${ps.value} 的 MPO 跳線`); reopen(); }); return ps; })()) : null,
    button('清潔兩端的光纖接頭', { ic: 'check', small: true, onclick: () => { const was = c.dirty && Object.keys(c.dirty).length; delete c.dirty; toast(was ? '用光纖清潔筆清過兩端的接頭：髒污清掉了' : '用光纖清潔筆清過兩端的接頭（本來就是乾淨的）'); reopen(); } }));
}

export function openCableMenu(app, cableId, x, y) {
  closePopover();
  const st = app.state;
  const c = st.cables.find((k) => k.id === cableId);
  if (!c) return;
  const A = st.devices[c.a.dev], B = st.devices[c.b.dev];
  const li = !st.rt.why[c.id] && st.rt.cable[c.id] !== 'down' && linkInfo(st, c.a.dev, c.a.port);
  const fiber = !!fiberLink(st, c);
  const pA = portOf(A, c.a.port), pB = portOf(B, c.b.port), spd = pA && pB ? Math.min(portSpeed(A, pA), portSpeed(B, pB)) : 0;
  const lim = cableMax(cableKind(c), spd);
  // 換線材：同一種接頭可以用的線（銅纜、主動式、光纖）
  const kinds = cableKinds(c.media || 'rj45');
  const kindSel = kinds.length > 1 ? h('select', { class: 'inp sel kind-sel', 'data-kind': '1', title: '換成另一種線材' }, kinds.map((k) => { const m = cableMax(k, spd); return h('option', { value: k, selected: k === cableKind(c), text: `${CABLES[k].name}（${k === 'mmf' || k === 'smf' ? '距離看收發器' : `最長 ${m} 公尺`}）` }); })) : null;
  if (kindSel) kindSel.addEventListener('change', () => { c.kind = kindSel.value; delete c.optics; delete c.polarity; delete c.dirty; toast(`換成 ${CABLES[c.kind].name}`); app.changed(); app.renderPanel(); openCableMenu(app, c.id, x, y); });
  popover = h('div', { class: 'popover cable', style: { left: Math.max(8, Math.min(x + 6, innerWidth - 412)) + 'px', top: Math.min(y + 10, innerHeight - 190) + 'px' } },
    h('b', { text: fiber ? FIBER[c.kind] : CABLES[cableKind(c)].name }),
    h('span', { class: 'mono', text: `${A.name} [${portOf(A, c.a.port).label}]  ↔  ${B.name} [${portOf(B, c.b.port).label}]` }),
    h('span', { class: 'muted', style: { fontSize: '12px' }, text: `兩端相距 ${pairDist(st, A.id, B.id)} 公尺 · ${fiber ? '能跑多遠由兩端的收發器決定' : `這種線材${lim !== CABLES[cableKind(c)].max ? `在 ${spd / 1000}G ` : ''}最長 ${lim} 公尺`}` }),
    kindSel,
    li && li.longDac && h('span', { class: 'note warn', text: `被動銅纜拉了 ${li.longDac.meters} 公尺，這個速率最長 ${li.longDac.max} 公尺：燈有亮，但訊號太弱，錯誤多到 FEC 修不完，訊框有 CRC 錯誤。換成主動式的線（AEC、AOC）或光纖。` }),
    li && h('span', { class: 'muted', style: { fontSize: '12px' }, text: `自動協商：${li.text}` }),
    +c.cir > 0 && h('span', { class: 'note warn', text: `電信業者的線路（例如 Metro Ethernet）：實體連線 ${li ? li.speed + ' Mbps' : ''}，合約頻寬只有 ${c.cir} Mbps。送超過合約的量，多出來的會在業者那端被管制丟掉 (policing)，語音也不例外；要在自己這端整形 (shape) 到合約以內。` }),
    li && li.half && h('span', { class: 'note warn', text: '半雙工：同一時間只能有一端傳送，否則會碰撞 (CSMA/CD)。' }),
    li && li.mismatch && h('span', { class: 'note warn', text: '雙工不一致 (duplex mismatch)：線是通的，但全雙工的那一端不會等對方，會造成大量碰撞與 CRC 錯誤，實際速度極慢。兩端都改成自動協商，或兩端寫死成一樣。' }),
    st.rt.why[c.id] && h('span', { class: 'note warn', text: '沒有燈號：' + st.rt.why[c.id] }),
    st.rt.cable[c.id] === 'blocked' && h('span', { class: 'note muted', text: '這條線被 STP 封鎖當作備援，其他路徑斷掉時會自動啟用。' }),
    fiberBox(app, c, A, B, x, y),
    st.rt.cable[c.id] === 'susp' && h('span', { class: 'note warn', text: `這條線在 Port-channel 裡被停用：${suspWhy(st, c)}` }),
    button('拔除這條線', { ic: 'unplug', small: true, onclick: () => { removeCable(st, cableId); closePopover(); toast('已拔除網路線'); app.changed(); app.renderPanel(); } }));
  document.body.append(popover);
  // 光纖的選單比較高：超出視窗下緣就往上移
  const r = popover.getBoundingClientRect();
  if (r.bottom > innerHeight - 8) popover.style.top = Math.max(8, innerHeight - r.height - 8) + 'px';
  setTimeout(() => document.addEventListener('pointerdown', onDocDown, true), 0);
}

export function openPortPick(app, aId, bId) {
  const st = app.state;
  const A = st.devices[aId], B = st.devices[bId];
  const free = (d) => d.ports.filter((p) => !cableAt(st, d.id, p.id));
  const first = (d, media) => free(d).find((p) => p.media === media) || free(d).find((p) => mediaFits(p.media, media));
  const pick = { a: null, b: null };
  let kind = null;
  for (const pa of free(A)) {
    const pb = first(B, pa.media);
    if (pb) { pick.a = pa.id; pick.b = pb.id; break; }
  }
  const dlg = modal([]);
  dlg.classList.add('pp'); // 比一般的視窗寬一點：24 埠 + 上行埠 + 管理埠的面板圖放得下一排
  const draw = () => {
    const side = (d, key, od, okey) => h('div', { class: 'pp-dev' },
      h('div', { class: 'ttl' }, h('b', { text: d.name }), h('span', { text: CATALOG[d.model].title }), h('em', { text: pick[key] ? portOf(d, pick[key]).label : '請選擇連接埠' })),
      faceplate(st, d, {
        selected: pick[key],
        pickable: (p) => (cableAt(st, d.id, p.id) ? '已經插了線' : free(od).some((q) => mediaFits(q.media, p.media)) ? true : '對方沒有相同規格的空埠'),
        onPick: (p) => {
          pick[key] = p.id;
          const o = pick[okey] && portOf(od, pick[okey]);
          if (!o || !mediaFits(o.media, p.media)) pick[okey] = first(od, p.media)?.id || null;
          draw();
        },
      }));
    const ok = pick.a && pick.b;
    const ma = ok ? portOf(A, pick.a) : null, mb = ok ? portOf(B, pick.b) : null;
    const spd = ok ? Math.min(portSpeed(A, ma), portSpeed(B, mb)) : 0;
    const kinds = ok ? cableKinds(ma.media === mb.media ? ma.media : 'qsfp') : [];
    if (!kinds.includes(kind)) kind = kinds[0];
    const dist = pairDist(st, aId, bId);
    const maxOf = (k) => cableMax(k, spd);
    const kindSel = kinds.length > 1 && h('select', { class: 'inp sel', onchange: (e) => { kind = e.target.value; draw(); } },
      kinds.map((k) => h('option', { value: k, selected: k === kind, text: `${CABLES[k].name}（最長 ${maxOf(k) >= 1000 ? maxOf(k) / 1000 + ' 公里' : maxOf(k) + ' 公尺'}）` })));
    const tooFar = ok && dist > maxOf(kind);
    const go = button('接上網路線', { ic: 'cable', kind: 'primary', onclick: () => { closeModal(); app.connect(aId, pick.a, bId, pick.b, kind); } });
    go.disabled = !ok;
    dlg.replaceChildren(...[
      h('h2', { text: '選擇連接埠' }),
      h('p', { class: 'muted', text: '亮綠燈的埠已經插了線。不同規格的接頭（RJ45 / SFP / QSFP）不能互接；QSFP28 的線可以插在 QSFP-DD 的埠上（跑 100G）。' }),
      side(A, 'a', B, 'b'), side(B, 'b', A, 'a'),
      ok && h('div', { class: 'pp-cable' },
        h('label', { class: 'field' }, h('span', { class: 'f-label', text: `線材 · 這兩台設備相距 ${dist} 公尺` }),
          kindSel || h('div', { class: 'inp', style: { display: 'flex', alignItems: 'center' }, text: `${CABLES[kind].name}（最長 ${maxOf(kind)} 公尺）` })),
        tooFar && h('div', { class: 'note warn', text: `${CABLES[kind].name}${maxOf(kind) !== CABLES[kind].max ? `在 ${spd / 1000}G ` : ''}最長只能拉 ${maxOf(kind)} 公尺，${kind === 'dac' && dist <= maxOf(kind) * 1.2 && spd >= 400000 ? '超過一點點：燈會亮，但會一直有 CRC 錯誤。' : '接上去也不會有燈號。'}${kinds.length > 1 ? '請換一種線材。' : '這個距離需要改用光纖（SFP 埠）。'}` })),
      h('div', { class: 'd-actions' }, button('取消', { kind: 'ghost', onclick: closeModal }), go)].filter(Boolean));
  };
  draw();
}

/** 演練放棄：揭曉被改壞的地方 */
function giveUp(app) {
  const lv = app.level;
  modal([
    h('h2', { text: '被改壞的地方' }),
    h('div', { class: 'recap' }, lv.faults.map((f) => h('div', null, icon('x', 14), h('span', { text: f.text })))),
    h('div', { class: 'd-actions' }, button('繼續修', { kind: 'ghost', onclick: closeModal }),
      button('換一個網路', { ic: 'shuffle', kind: 'primary', onclick: () => { closeModal(); openDrillPicker(app, { modal, closeModal, levelNo }); } })),
  ]);
}

export function openLevels(app) {
  openLevelMenu(app, { modal, closeModal, levelNo, openHelp, logo: LOGO });
}

export function openHelp(app) {
  app.store.seenHelp = true;
  app.saveStore();
  const step = (ic, t, d) => h('div', { class: 'step' }, h('i', null, icon(ic, 18)), h('div', null, h('b', { text: t }), h('p', { text: d })));
  modal([
    h('h2', { text: '怎麼玩' }),
    h('p', { class: 'muted', text: '你是網路工程師。每一關都有客戶的需求，想辦法讓封包抵達目的地。' }),
    h('div', { class: 'steps' },
      step('cable', '1. 接線', '在一台設備上按住滑鼠，拖曳到另一台設備再放開。需要選擇連接埠時會跳出設備的面板圖。'),
      step('mouse', '2. 設定', '點一下設備，右側會出現它的管理頁面：IP、DHCP、VLAN、路由、NAT、防火牆政策…'),
      step('play', '3. 測試', '按「執行測試」，看封包沿著網路線一站一站前進。卡住的地方會直接告訴你原因。'),
      step('terminal', '4. 除錯', '打開電腦的「終端機」分頁，用 ping、traceroute、ip addr、nslookup 自己找問題。')),
    h('p', { class: 'muted', text: '不知道先玩哪一關？關卡選單左邊的「學習路線」有排好順序的路（新手入門、CCNA 重點、故障排除…）。場景太擠的話，學習筆記右上角的箭頭可以把它收起來。' }),
    h('p', { class: 'muted', text: '面板太擠？兩側面板和場景之間的把手可以拖曳調整寬度（點兩下回到預設）；設定面板右上角的「加寬」（W）會把分頁變成左邊的選單、表格不再擠；任務面板可以收成一條窄邊（B），拉寬之後說明與目標分成兩欄。' }),
    h('p', { class: 'muted', text: '鍵盤：按 ? 看所有快捷鍵（Ctrl + Enter 執行測試、[ ] 切換設備、T 切換 2D 拓撲圖、W 加寬設定面板、B 收起任務面板、M 開關音效）。' }),
    h('div', { class: 'd-actions' }, button('從第 1-1 關跟著做一次（互動導覽）', { ic: 'mouse', kind: 'ghost', onclick: () => { closeModal(); startTutorial(app); } }), button('開始', { kind: 'primary', onclick: closeModal })),
  ]);
}

export function openHints(app) {
  const lv = app.level;
  const draw = () => modal([
    h('h2', { text: '提示' }),
    h('p', { class: 'muted', text: app.hintsShown ? '每看一個提示會少一顆星，最少保留一顆。' : '卡住了嗎？建議先按「執行測試」，看封包追蹤卡在哪一站。每看一個提示會少一顆星，最少保留一顆。' }),
    lv.hints.slice(0, app.hintsShown).map((t, i) => h('div', { class: 'hint-item' }, h('b', { text: i + 1 }), h('span', null, linkText(t, null, levelHint(lv))))),
    // 提示都看完了還是卡住：可以看參考解法（演練與自訂關卡沒有參考解法）
    app.hintsShown >= lv.hints.length && typeof lv.solve === 'function' && !lv.drill && !lv.custom
      && h('p', { class: 'muted', style: { fontSize: '12.5px' }, text: '提示都看完了。還是卡住的話，可以看參考解法改了哪些地方，或讓它示範一次（示範不計星）。' }),
    h('div', { class: 'd-actions' }, button('關閉', { kind: 'ghost', onclick: closeModal }),
      app.hintsShown >= lv.hints.length && typeof lv.solve === 'function' && !lv.drill && !lv.custom && button('看參考解法', { ic: 'route', onclick: () => openSolution(app, { modal, closeModal }) }),
      app.hintsShown < lv.hints.length && button(app.hintsShown ? '再給一個提示' : '顯示第一個提示', { ic: 'bulb', kind: 'primary', onclick: () => { app.useHint(); draw(); } })),
  ]);
  draw();
}

/** 示範跑完：不計星，可以重置後自己做一次 */
export function openDemoDone(app) {
  const lv = app.level;
  modal([
    h('div', { class: 'done-top' }, h('div', { class: 'done-ring soft' }, icon('route', 32)),
      h('h2', { text: '示範完成' }), h('p', { class: 'muted', text: `${levelNo(lv)}　${lv.title} · 示範不計星、不計分` })),
    h('div', { class: 'recap' }, lv.recap.map((t) => h('div', null, icon('check', 14), h('span', { text: t })))),
    h('div', { class: 'd-actions' }, button('留在這裡看看', { kind: 'ghost', onclick: closeModal }),
      button('重置，自己做一次', { ic: 'reset', kind: 'primary', onclick: () => { closeModal(); app.openLevel(lv, { fresh: true }); } })),
  ]);
}

export function confirmReset(app) {
  modal([
    h('h2', { text: '重置這一關？' }),
    h('p', { class: 'muted', text: '所有接線與設定都會回到關卡一開始的狀態。' }),
    h('div', { class: 'd-actions' }, button('取消', { kind: 'ghost', onclick: closeModal }),
      button('重置', { ic: 'reset', kind: 'primary', onclick: () => { closeModal(); app.openLevel(app.level, { fresh: true }); toast(app.level.sandbox ? '已清空桌面' : '已重置關卡'); } })),
  ]);
}

/** IOS 設備有尚未存檔的設定時，關機前先問清楚 */
export function confirmPowerOff(name, onSave, onDiscard) {
  modal([
    h('h2', { text: `${name} 有尚未儲存的設定` }),
    h('p', { class: 'muted', text: '這台設備的 running-config 和 startup-config 不一樣。真實的設備斷電後，只有存進 startup-config 的設定會留下來 — 沒有下過 write memory 的變更會全部消失。' }),
    h('div', { class: 'd-actions' },
      button('取消', { kind: 'ghost', onclick: closeModal }),
      button('直接關機（放棄變更）', { onclick: () => { closeModal(); onDiscard(); } }),
      button('先存檔再關機', { ic: 'save', kind: 'primary', onclick: () => { closeModal(); onSave(); } })),
  ]);
}

export function openComplete(app, stars, sc) {
  const lv = app.level;
  const next = lv.custom ? null : LEVELS[app.levelIdx + 1];
  modal([
    h('div', { class: 'done-top' }, h('div', { class: 'done-ring' }, icon('check', 34)),
      h('h2', { text: next || lv.custom ? '任務完成！' : '全部破關！' }),
      h('p', { class: 'muted', text: `${levelNo(lv)}　${lv.title}` }),
      h('div', { class: 'big-stars' }, [1, 2, 3].map((s) => { const i = icon('star', 30); if (stars >= s) i.classList.add('on'); return i; }))),
    sc && h('div', { class: 'score-box' },
      h('div', { class: 'grade g-' + sc.grade }, h('b', { text: sc.grade }), h('span', { class: 'mono', text: `${sc.score} 分` }), sc.prevBest ? h('em', { text: sc.score > sc.prevBest ? `新紀錄（原本 ${sc.prevBest}）` : `最佳 ${sc.prevBest}` }) : null),
      h('div', { class: 'score-rows' }, sc.rows.map(([k, v, p]) => h('div', null, h('span', { text: k }), h('span', { class: 'muted', text: v }), h('b', { class: 'mono', text: p ? String(p) : '—' }))))),
    h('div', { class: 'recap' }, lv.recap.map((t) => h('div', null, icon('check', 14), h('span', { text: t })))),
    h('div', { class: 'd-actions' }, button('留在這一關', { kind: 'ghost', onclick: closeModal }),
      hasLevelQuiz(lv.id) && button('觀念小考 3 題', { ic: 'book', onclick: () => openLevelQuiz(app, lv.id) }),
      !lv.custom && drillable(lv) && button('故障演練', { ic: 'bolt', onclick: () => { closeModal(); app.openDrill({ base: lv.id, count: 2, seed: randomSeed(), timed: 0 }); } }),
      next ? button('下一關：' + next.title, { ic: 'chevron', kind: 'primary', onclick: () => { closeModal(); app.loadLevel(app.levelIdx + 1); } })
        : lv.custom && lv.test ? button('回到自由模式', { ic: 'edit', kind: 'primary', onclick: () => { closeModal(); app.openSandbox(); } })
          : lv.custom ? button('自訂關卡', { ic: 'grid', kind: 'primary', onclick: () => openCustomLevels(app) })
            : button('回到關卡選單', { ic: 'grid', kind: 'primary', onclick: () => openLevels(app) })),
  ]);
}

/** K 鍵：開 / 關知識庫的閱讀視窗（釘在左側時是切換「任務」與「知識庫」） */
export function toggleKb(app) { kbToggle(app); }
