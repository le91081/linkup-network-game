// 瀏覽器用的關卡清單與延遲載入。
// - 一開始只有清單（manifest.js，由 scripts/levels-manifest.mjs 從 index.js 產生）：編號、章節、標題、副標題、標籤、
//   在哪一個檔案、能不能拿來演練、知識庫的哪些觀念用到它。選單、搜尋、證照地圖、知識庫只看這些
// - 打開一關時才載入它所在的檔案（Vite 的動態 import；vite.config.js 把同一章的檔案打包成一個分塊）。
//   import.meta.glob 寫在 main.js（只在瀏覽器執行）再交給 setLevelFiles：題庫與演練的模組也會在 Node 的引擎測試裡載入
//   載入之後，關卡的內容補進清單裡的同一個物件：別的地方拿著的參照（選單的按鈕、app.level）照樣有效
// - loadAll() 在背景把其他章節也載入（main.js 等畫面閒下來才開始）；離線使用時快取裡就有全部的關卡
import { MANIFEST } from './manifest.js';
import { levelDefaults } from './util.js';

let FILES = {}; // 檔名（不含 .js）→ () => import(…)
/** main.js 交給這裡：import.meta.glob 找到的關卡檔案 */
export function setLevelFiles(glob) {
  FILES = Object.fromEntries(Object.entries(glob).map(([path, get]) => [path.replace(/^.*\/|\.js$/g, ''), get]));
}

export const CHAPTERS = MANIFEST.chapters;
export const LEVELS = MANIFEST.levels.map((m) => ({ ...m }));
const BY_ID = new Map(LEVELS.map((lv) => [lv.id, lv]));
const done = new Set(); // 已經載入的檔案
const loading = new Map(); // 正在載入的檔案 → promise（同一個檔案只抓一次）

/** 關卡的內容載入了沒有（自訂關卡、自由模式、演練本來就是完整的） */
export const isLoaded = (lv) => !lv || typeof lv.setup === 'function';

function loadFile(mod) {
  if (done.has(mod)) return Promise.resolve();
  if (!loading.has(mod)) {
    const get = FILES[mod];
    if (!get) return Promise.reject(new Error(`找不到關卡檔案 ${mod}.js（關卡清單過期了？）`));
    loading.set(mod, get().then((m) => {
      for (const v of Object.values(m)) {
        if (!Array.isArray(v)) continue;
        for (const x of v) {
          const lv = x && typeof x.id === 'string' && typeof x.setup === 'function' && BY_ID.get(x.id);
          if (!lv || isLoaded(lv)) continue;
          // 和 index.js 一樣：設備帶著「前任管理員」留下的設定（改在原本的物件上，別的關卡拿它的 setup 來用時也一樣）
          const setup = x.setup;
          x.setup = () => levelDefaults(setup());
          Object.assign(lv, x);
        }
      }
      done.add(mod);
      loading.delete(mod);
    }, (e) => { loading.delete(mod); throw e; }));
  }
  return loading.get(mod);
}

/** 確定這一關的內容已經載入（回傳同一個關卡物件） */
export const ensureLevel = (lv) => (isLoaded(lv) ? Promise.resolve(lv) : loadFile(lv.mod).then(() => {
  if (!isLoaded(lv)) throw new Error(`${lv.mod}.js 裡沒有關卡 ${lv.id}（關卡清單過期了？）`);
  return lv;
}));

/**
 * 依章節的順序載入全部的關卡，一次一個分塊（同一個分塊的檔案一起）；pause() 在分塊之間等一下，讓畫面保持順暢。
 * 有分塊載入失敗（離線而且快取裡沒有）時，其他的照樣載入，最後才回報失敗
 */
export async function loadAll(pause = () => Promise.resolve()) {
  const chunks = new Map();
  for (const ch of CHAPTERS) chunks.set(ch.id, []);
  for (const [mod, ch] of Object.entries(MANIFEST.files)) if (!done.has(mod)) chunks.get(ch).push(mod);
  const failed = [];
  for (const mods of chunks.values()) {
    if (!mods.length) continue;
    await pause();
    for (const r of await Promise.allSettled(mods.map(loadFile))) if (r.status === 'rejected') failed.push(r.reason);
  }
  if (failed.length) throw failed[0];
}

/** 全部載入了沒有 */
export const allLoaded = () => LEVELS.every(isLoaded);
