// 知識庫的查詢：在一段文字裡找出提到的觀念（給「名詞連結」用）、某一關會用到哪些觀念、某個觀念在哪些關卡出現
// 純函式，沒有 DOM，Node 的單元測試也能跑

const ASCII = /^[\x20-\x7e]+$/;
const WORD = /[A-Za-z0-9]/;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();
/** 判斷上下文時，關鍵字前後各看幾個字 */
const WINDOW = 18;

/**
 * 建立索引：每個關鍵字對應到哪個觀念；長的關鍵字先比對（Native VLAN 先於 VLAN）。
 * context：同一個詞在不同的上下文是不同意思時的規則（見 context.js）
 */
export function buildIndex(concepts, context = {}) {
  const map = new Map();
  const command = (k) => /^[a-z0-9 ./:-]+$/.test(k); // 指令或小寫的英文（ping、spanning-tree）：只給搜尋用，不在文字裡連結
  for (const c of concepts) for (const k of [c.t, ...(c.keys || [])]) if (k && !map.has(k) && (k === c.t || !command(k))) map.set(k, c.id);
  const keys = [...map.keys()].sort((a, b) => b.length - a.length);
  // 關卡的標籤對到哪些觀念（標題、關鍵字、標籤都算）。一個標籤對到好幾則時是有歧義的，見 score()
  const owners = new Map();
  for (const c of concepts) for (const n of new Set([c.t, ...(c.keys || []), ...(c.tags || [])].map(norm))) (owners.get(n) || owners.set(n, []).get(n)).push(c.id);
  return { map, re: new RegExp(keys.map(esc).join('|'), 'g'), ctx: context, owners };
}

/** 關卡的主題：標籤、標題與副標題。有些詞光看前後十幾個字分不出來（「位址池用完」是 DHCP 還是 NAT 的），要看這一關在講什麼 */
export const levelHint = (lv) => (lv ? [...(lv.tags || []), lv.title || '', lv.subtitle || ''].join(' | ') : '');

/**
 * 英文的關鍵字是不是某個名稱的一部分：用連字號和別的英數字接在一起（設備名稱 SW-RD、route-map PBR-BACKUP、
 * 紀錄訊息 %PKI-3-CERT…、DC-PE）。本身就帶連字號的名詞（NAT-T、SD-WAN、E-LAN）是完整的關鍵字，比對時會先被整個吃掉，不受影響
 */
function hyphenated(text, a, b) {
  return (a >= 2 && text[a - 1] === '-' && WORD.test(text[a - 2])) || (text[b] === '-' && WORD.test(text[b + 1] || ''));
}

/** 這個位置的關鍵字要連到哪一則：照上下文的規則決定，null 表示這裡不是那個意思、不要連。hint 是這段文字所在的關卡或文章的主題 */
function resolve(index, k, text, a, b, hint) {
  const id = index.map.get(k), rules = index.ctx && index.ctx[k];
  if (!rules) return id;
  const win = text.slice(Math.max(0, a - WINDOW), Math.min(text.length, b + WINDOW));
  for (const r of rules) {
    if (r.not && r.not.test(win)) return null;
    if (r.when && r.when.test(win)) return r.to;
    if (r.need && !r.need.test(win)) return null;
    if (r.tag && hint && r.tag.test(hint)) return r.to;
  }
  return id;
}

/**
 * 把一段文字切成 [{ text }, { text, id }]：提到觀念的地方帶 id。
 * 同一段文字裡，每個觀念只連結第一次出現的地方；英文的關鍵字前後不能緊接著英數字（NAT 不會連到 NATT 裡），
 * 也不能是用連字號接起來的名稱的一部分（SW-RD 的 RD、PBR-BACKUP 的 PBR）。
 * 同一個詞在別的意思下出現（VLAN 的名稱 RD、「依權重分配」裡的重分配、光功率的 dBm…）照 context.js 的規則不連或改連。
 * skip：不要連結的觀念（例如文章自己）；hint：這段文字所在的關卡或文章的主題（levelHint），給 context.js 的 tag 規則用
 */
export function splitTerms(index, text, skip = null, hint = '') {
  const out = [], seen = new Set(skip ? [skip] : []);
  if (!text) return out;
  let last = 0;
  index.re.lastIndex = 0;
  for (let m = index.re.exec(text); m; m = index.re.exec(text)) {
    const k = m[0], a = m.index, b = a + k.length;
    if (ASCII.test(k) && ((a > 0 && WORD.test(text[a - 1]) && WORD.test(k[0])) || (b < text.length && WORD.test(text[b]) && WORD.test(k[k.length - 1])) || hyphenated(text, a, b))) {
      index.re.lastIndex = a + 1;
      continue;
    }
    const id = resolve(index, k, text, a, b, hint);
    if (id == null) { index.re.lastIndex = a + 1; continue; }
    if (seen.has(id)) continue;
    seen.add(id);
    if (a > last) out.push({ text: text.slice(last, a) });
    out.push({ text: k, id });
    last = b;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** 一段文字提到了哪些觀念（依出現順序，不重複） */
export const termsIn = (index, text, hint = '') => splitTerms(index, text, null, hint).filter((x) => x.id).map((x) => x.id);

/**
 * 某一關的每一段文字各提到哪些觀念：{ titles: [學習卡標題提到的…], bodies: [說明、每張學習卡內文提到的…] }
 * 一關算一次就好（每個觀念都要查）
 */
function mentions(index, lv) {
  const cache = (index.lvCache ||= new WeakMap());
  let m = cache.get(lv);
  if (!m) {
    const hint = levelHint(lv);
    m = { titles: (lv.learn || []).map((x) => termsIn(index, x.t, hint)), bodies: [termsIn(index, lv.brief || '', hint), ...(lv.learn || []).map((x) => termsIn(index, x.d, hint))] };
    cache.set(lv, m);
  }
  return m;
}

/**
 * 某個觀念和某一關的關聯程度：
 *   關卡的標籤對到它（3 分）。標籤同時對到好幾則時（AI、MTU、community、VPC…）是有歧義的，文字裡也提到它才算；
 *   學習卡的標題提到它（每張 2 分，最多 4 分）；說明或學習卡的內文提到它（每段 1 分，最多 3 分）。
 * 只在內文帶到一次是 1 分：那通常只是順口提到，不算「這一關會用到」。
 */
function score(index, c, lv) {
  const m = mentions(index, lv);
  const inTitle = m.titles.filter((ids) => ids.includes(c.id)).length, inBody = m.bodies.filter((ids) => ids.includes(c.id)).length;
  let s = Math.min(inTitle * 2, 4) + Math.min(inBody, 3);
  const tags = (lv.tags || []).map(norm).filter((t) => (index.owners.get(t) || []).includes(c.id));
  if (tags.some((t) => index.owners.get(t).length === 1) || (tags.length && (inTitle || inBody))) s += 3;
  return s;
}
/**
 * 關卡可以自己修正算出來的結果（人看過之後確定的）：
 *   kbAdd：這一關確實在用、但標籤和文字都對不上的觀念（政策路由那一關的 route-map）；
 *   kbDrop：文字裡提到好幾次、但只是劇情的一部分，不是這一關在教的（升級韌體那一關的「昨天新增的 VLAN 30」）
 */
function levelScore(index, c, lv) {
  if ((lv.kbDrop || []).includes(c.id)) return 0;
  return Math.max(score(index, c, lv), (lv.kbAdd || []).includes(c.id) ? 4 : 0);
}
/** 這個觀念在這一關的文字裡最早出現在第幾段（排序用：照關卡講的順序） */
function firstAt(index, c, lv) {
  const m = mentions(index, lv);
  const t = m.titles.findIndex((ids) => ids.includes(c.id)), b = m.bodies.findIndex((ids) => ids.includes(c.id));
  return Math.min(t < 0 ? 999 : t + 1, b < 0 ? 999 : b);
}

/** 這一關每個觀念的分數（大於 0 的；分數高的在前面，一樣高的照關卡裡出現的順序） */
export function levelConceptScores(index, concepts, lv) {
  return concepts.map((c) => ({ c, s: levelScore(index, c, lv), at: firstAt(index, c, lv) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.at - b.at);
}

/**
 * 這一關會用到的觀念：2 分以上的（標籤對得上、學習卡的標題提到、或內文好幾段都提到）。
 * 這樣的不到三個時，才用只提到一次的補到三個
 */
export function levelConcepts(index, concepts, lv, max = 12) {
  const all = levelConceptScores(index, concepts, lv), strong = all.filter((x) => x.s >= 2);
  const list = strong.length >= 3 ? strong : [...strong, ...all.filter((x) => x.s < 2).slice(0, 3 - strong.length)];
  return list.slice(0, max).map((x) => x.c);
}

/** 這個觀念在哪些關卡出現（標籤或學習卡標題對得上的才算，免得太多） */
export function conceptLevels(index, c, levels) {
  return levels.filter((lv) => !lv.sandbox && !lv.drill && levelScore(index, c, lv) >= 2);
}

/** 搜尋：標題、英文名稱、關鍵字、摘要、內文；標題命中的排前面 */
export function searchConcepts(concepts, q) {
  const words = norm(q).split(' ').filter(Boolean);
  if (!words.length) return [];
  const rows = [];
  for (const c of concepts) {
    const head = norm([c.t, c.en || '', ...(c.keys || [])].join(' '));
    const deep = (c.deep || []).flatMap((s) => [s.h, ...(s.p || []), ...(s.list || []), s.note || '']);
    const all = head + ' ' + norm([c.sum, ...(c.body || []), ...((c.steps && c.steps.items) || []), ...(c.pit || []), ...deep].join(' '));
    if (!words.every((w) => all.includes(w))) continue;
    rows.push({ c, s: words.reduce((t, w) => t + (head.includes(w) ? 2 : 0), 0) + (norm(c.t).startsWith(words[0]) ? 3 : 0) });
  }
  return rows.sort((a, b) => b.s - a.s).map((x) => x.c);
}
