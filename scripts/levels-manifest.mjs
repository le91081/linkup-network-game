// 產生關卡清單 src/levels/manifest.js（延遲載入用）。
// 瀏覽器一開始只載入這份清單：關卡選單（含依目標數估計的時間）、搜尋、證照地圖、知識庫的「在這些關卡練習」、故障演練的關卡清單都只看它；
// 關卡的內容（設備、目標、提示、解答）在打開那一關時才載入它所在的檔案（src/levels/catalog.js）。
//
// 用法：npm run levels:manifest（npm run build 之前會自動執行）。
// 清單和關卡對不上的時候（加了關卡、改了標題或標籤、改了學習卡），引擎測試會失敗並提醒重新產生。
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DIR = fileURLToPath(new URL('../src/levels/', import.meta.url));
// 寫成 JS 模組而不是 JSON：引擎測試在 Node 裡會載入介面的模組（題庫、演練），Node 載入 JSON 要另外加 import attributes
export const MANIFEST_FILE = fileURLToPath(new URL('../src/levels/manifest.js', import.meta.url));
/** 不是關卡的檔案：全部接起來的 index.js、瀏覽器的 catalog.js、清單本身、共用的工具 */
export const NOT_LEVEL_FILES = ['index.js', 'catalog.js', 'manifest.js', 'util.js'];

/** 一個模組匯出的關卡（陣列裡有 id 與 setup 的物件） */
export const levelsOf = (mod) => Object.values(mod).filter(Array.isArray).flat().filter((x) => x && typeof x.id === 'string' && typeof x.setup === 'function');

export async function buildManifest() {
  const { LEVELS, CHAPTERS } = await import('../src/levels/index.js');
  const { drillable, drillGoals, injectFaults } = await import('../src/engine/faults.js');
  const { recompute, settle } = await import('../src/engine/sim.js');
  const { CONCEPTS, KB_INDEX } = await import('../src/data/kb/index.js');
  const { conceptLevels } = await import('../src/data/kb/match.js');

  // 每一關在哪一個檔案
  const modOf = new Map();
  for (const f of fs.readdirSync(DIR).filter((f) => f.endsWith('.js') && !NOT_LEVEL_FILES.includes(f)).sort()) {
    for (const lv of levelsOf(await import(pathToFileURL(DIR + f).href))) {
      if (modOf.has(lv.id) && modOf.get(lv.id) !== f) throw new Error(`關卡 ${lv.id} 同時在 ${modOf.get(lv.id)}.js 與 ${f}`);
      modOf.set(lv.id, f.slice(0, -3));
    }
  }
  // 知識庫的「在這些關卡練習」：每一關列出它用到的觀念（標籤或學習卡的標題對得上的）
  const kb = new Map(LEVELS.map((lv) => [lv.id, []]));
  for (const c of CONCEPTS) for (const lv of conceptLevels(KB_INDEX, c, LEVELS)) kb.get(lv.id).push(c.id);

  const levels = LEVELS.map((lv) => {
    if (!modOf.has(lv.id)) throw new Error(`關卡 ${lv.id} 不在 src/levels/ 的任何一個檔案的匯出裡`);
    // 故障演練：要有參考解法、兩個以上的目標，而且真的挑得到會讓目標失敗的故障（只看機櫃、標籤或設定內容的關卡挑不到）
    let canDrill = false;
    if (drillable(lv)) {
      const s = lv.setup();
      recompute(s);
      lv.solve(s);
      settle(s);
      canDrill = injectFaults(s, drillGoals(lv), { count: 1, seed: 1 }).faults.length > 0;
    }
    return { id: lv.id, chapter: lv.chapter, title: lv.title, subtitle: lv.subtitle || '', tags: lv.tags || [], goals: lv.objectives.length, mod: modOf.get(lv.id), canDrill, kbIds: kb.get(lv.id) };
  });
  // 分塊：一章一個（vite.config.js 照這個打包）。一個檔案有好幾章的關卡時，跟著關卡最多的那一章（一樣多就跟前面的那一章）
  const count = {};
  for (const lv of levels) (count[lv.mod] ||= {})[lv.chapter] = (count[lv.mod][lv.chapter] || 0) + 1;
  const files = Object.fromEntries(Object.keys(count).sort().map((f) => [f, +Object.keys(count[f]).sort((a, b) => count[f][b] - count[f][a] || a - b)[0]]));
  return { chapters: CHAPTERS.map(({ id, title, desc }) => ({ id, title, desc })), files, levels };
}

/** 一章、一關一行：改了一關，差異只有那一行 */
export const formatManifest = (m) => [
  '// 關卡清單：由 scripts/levels-manifest.mjs 從 index.js 產生（npm run levels:manifest），不要手動修改',
  'export const MANIFEST = {',
  '  "chapters": [',
  m.chapters.map((c) => '    ' + JSON.stringify(c)).join(',\n'),
  '  ],',
  '  "files": ' + JSON.stringify(m.files) + ',',
  '  "levels": [',
  m.levels.map((l) => '    ' + JSON.stringify(l)).join(',\n'),
  '  ]',
  '};',
  '',
].join('\n');

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const m = await buildManifest();
  fs.writeFileSync(MANIFEST_FILE, formatManifest(m));
  console.log(`關卡清單：${m.chapters.length} 章、${m.levels.length} 關、${new Set(m.levels.map((l) => l.mod)).size} 個檔案 → src/levels/manifest.js`);
}
