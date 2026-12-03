// 第 62 階段：依章節延遲載入。兩種螢幕大小都跑
// 這裡不用 boot()：boot() 會等背景載入全部完成，這裡要看的就是還沒載入完的時候
import { test, expect, closeDialog } from './helpers.mjs';

const CHUNK = /\/assets\/levels-(\d\d)-[\w-]+\.js$/;
/** 攔住關卡的分塊：hold 的章節等 release() 才給，abort 的章節直接失敗。seen 是抓過的章節（照順序） */
async function gate(page, { hold = () => false, abort = () => false } = {}) {
  const seen = [], waiting = [];
  await page.route(CHUNK, async (route) => {
    const ch = +route.request().url().match(CHUNK)[1];
    seen.push(ch);
    if (abort(ch)) return route.abort();
    if (hold(ch)) await new Promise((ok) => waiting.push(ok));
    return route.continue();
  });
  return { seen, release: () => { hold = () => false; waiting.splice(0).forEach((ok) => ok()); } };
}
const started = (page) => page.waitForFunction(() => window.linkup && window.linkup.state && document.querySelector('#topbar .crumb'));
const loaded = (page) => page.evaluate(() => window.linkup.levels.filter((l) => typeof l.setup === 'function').map((l) => l.id));

test('一開始只載入第一關所在的章節，其他章節一次一個在背景載入；選單列得出全部的關卡；打開還沒載入的關卡先載入它的分塊', async ({ page }) => {
  const g = await gate(page, { hold: (ch) => ch !== 1 });
  await page.goto('/?profile=e2e');
  await started(page);
  await expect(page.locator('#topbar')).toContainText('1-1');
  // 背景載入停在第二章（還沒給）：只抓了第一章與第二章的分塊
  await expect.poll(() => g.seen.includes(2)).toBe(true);
  expect([...new Set(g.seen)].sort((a, b) => a - b)).toEqual([1, 2]);
  const first = await loaded(page);
  expect(first).toContain('l01');
  expect(first).not.toContain('l231');
  expect(await page.evaluate(() => window.linkup.allLoaded())).toBe(false);
  // 關卡選單只看清單：22 章、每一章的關卡數都在
  const dlg = page.locator('#modal-root .dialog.lvp');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.lvp-row[data-ch]')).toHaveCount(22);
  await expect(dlg.locator('.lvp-row[data-ch="4"] .c')).toHaveText('0/14');
  await expect(dlg.locator('.lvp-row[data-ch="22"] .c')).toHaveText('0/9');
  // 搜尋還沒載入的關卡，點下去：先顯示載入中，分塊到了才打開
  await dlg.locator('.lvp-q').fill('4-14');
  await expect(dlg.locator('.lv-grid .lv')).toHaveCount(1);
  await dlg.locator('.lv-grid .lv').click();
  await expect(page.locator('#toasts')).toContainText('載入「維護時段：先備份，再升級 UCS」…');
  await expect.poll(() => g.seen.includes(4)).toBe(true);
  await expect(page.locator('#topbar')).toContainText('1-1');
  g.release();
  await expect(page.locator('#topbar')).toContainText('4-14');
  await closeDialog(page);
  expect(await page.evaluate(() => Object.keys(window.linkup.state.devices).sort().join())).toBe('b1,b2,bk,cl,fia,fib,msw,nx');
  // 背景載入完成：每一章的分塊都只抓一次
  expect(await page.evaluate(() => window.linkup.ready)).toBe(true);
  expect(await page.evaluate(() => window.linkup.allLoaded())).toBe(true);
  expect([...new Set(g.seen)].sort((a, b) => a - b)).toEqual(Array.from({ length: 22 }, (_, i) => i + 1));
  expect(g.seen.length).toBe(22);
});

test('有一章的分塊載入失敗（離線而且快取裡沒有）：說明要重新整理，原本的關卡還在，其他章節照樣載入', async ({ page }) => {
  const g = await gate(page, { abort: (ch) => ch === 4 });
  await page.goto('/?profile=e2e');
  await started(page);
  await closeDialog(page);
  // 背景載入：第四章失敗，其他章節照樣載入完，最後回報沒有全部載入
  expect(await page.evaluate(() => window.linkup.ready)).toBe(false);
  expect(g.seen).toContain(22);
  const ok = await loaded(page);
  expect(ok).toContain('l01');
  expect(ok).not.toContain('l231');
  expect(ok.length).toBeGreaterThan(150);
  // 打開那一章的關卡：說明原因，還是原本的關卡
  await page.evaluate(() => { const app = window.linkup; app.openLevel(app.levels.find((l) => l.id === 'l231')); });
  await expect(page.locator('#toasts')).toContainText('「維護時段：先備份，再升級 UCS」沒有載入成功：檢查網路連線之後重新整理頁面');
  await expect(page.locator('#topbar')).toContainText('1-1');
  // 別章的關卡照樣打得開
  await page.evaluate(() => { const app = window.linkup; app.openLevel(app.levels.find((l) => l.chapter === 22)); });
  await expect(page.locator('#topbar')).toContainText('22-1');
  // 這個測試故意讓分塊載入失敗：主控台只會有「資源載入失敗」，不算頁面上的錯誤
  expect(page.errors.filter((e) => !/Failed to load resource|ERR_FAILED/.test(e))).toEqual([]);
  page.errors.length = 0;
});

test('等待載入的時候又打開了別的關卡：以最後一次為準，晚到的分塊不會把畫面換掉', async ({ page }) => {
  const g = await gate(page, { hold: (ch) => ch === 22 });
  await page.goto('/?profile=e2e');
  await started(page);
  await closeDialog(page);
  await page.evaluate(() => { const app = window.linkup; app.openLevel(app.levels.find((l) => l.chapter === 22)); });
  await expect.poll(() => g.seen.includes(22)).toBe(true);
  await page.evaluate(() => { const app = window.linkup; app.openLevel(app.levels.find((l) => l.id === 'l02')); });
  await expect(page.locator('#topbar')).toContainText('1-2');
  g.release();
  expect(await page.evaluate(() => window.linkup.ready)).toBe(true);
  expect(await page.evaluate(() => window.linkup.level.id)).toBe('l02');
  await expect(page.locator('#topbar')).toContainText('1-2');
});
