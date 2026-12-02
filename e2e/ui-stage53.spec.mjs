// 第 53 階段：Python 腳本（15-7）。兩種螢幕大小都跑
import { test, expect, boot, scan, waitScene } from './helpers.mjs';

async function open(page, id) {
  await page.evaluate((id) => { const app = window.linkup; app.openLevel(app.levels.find((l) => l.id === id), { fresh: true }); app.settleNow(); }, id);
  await waitScene(page);
}
async function pick(page, id, tab) {
  await page.evaluate((i) => window.linkup.select(i), id);
  await expect(page.locator('#panel .p-title h2')).toHaveText(await page.evaluate((i) => window.linkup.state.devices[i].name, id));
  await page.locator('#panel .tab', { hasText: tab }).first().click();
}
async function typeCmd(page, ...cmds) {
  const input = page.locator('#panel .term-input');
  for (const cmd of cmds) { await input.click(); await input.fill(cmd); await input.press('Enter'); }
}
const runAll = async (page) => page.evaluate(async () => {
  const app = window.linkup, sim = app.engine;
  sim.settle(app.state);
  return app.level.objectives.map((o) => (o.type === 'check' ? o.test(app.state) === true : o.type === 'ask' ? false : sim.runObjective(app.state, o).pass));
});
const out = (page) => page.locator('#panel .term-out');

test('15-7：Python 分頁執行 check_links.py → HTTPError；BR-2 開 RESTCONF、修好腳本三個錯，PATCH 204', async ({ page }) => {
  await boot(page);
  await open(page, 'l223');
  await expect(page.locator('#topbar')).toContainText('15-7');
  expect(await runAll(page)).toEqual([false, false, false, false, false, true]);
  await pick(page, 'auto', 'Python');
  const area = page.locator('#panel textarea.py-edit');
  await expect(area).toBeVisible();
  await expect(page.locator('#panel .py-gutter')).toContainText('45');
  await expect(page.locator('#panel .api-lint')).toContainText('語法正確');
  await page.locator('#panel button', { hasText: '執行' }).click();
  await expect(page.locator('#panel .py-out')).toContainText('requests.exceptions.HTTPError: 404 Client Error');
  await expect(page.locator('#panel .py-out')).toContainText('BR-2 沒有啟用 RESTCONF');
  await expect(page.locator('#panel')).toContainText('結束代碼 1');
  expect(await scan(page, '#panel', '自動化工作站的 Python 分頁')).toEqual([]);
  // 語法錯誤：編輯器下面馬上提示（還沒有執行）
  const orig = await area.inputValue();
  await area.fill('if x = 5:\n    pass\n');
  await expect(page.locator('#panel .api-lint')).toContainText("Maybe you meant '=='");
  await pick(page, 'br2', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'restconf', 'end');
  await pick(page, 'auto', 'Python');
  const fixed = orig
    .replace('"Content-Type": "application/json"', '"Content-Type": "application/yang-data+json"')
    .replace('"host": "10.20.0.3"', '"ip": "10.20.0.3"')
    .replace('interface={name}"', 'interface={name.replace("/", "%2F")}"');
  await page.locator('#panel textarea.py-edit').fill(fixed);
  await page.locator('#panel button', { hasText: '執行' }).click();
  await expect(page.locator('#panel .py-out')).toContainText('GigabitEthernet0/0/2: PATCH 204');
  await expect(page.locator('#panel .py-out')).toContainText('共 2 個介面有開卻沒有通');
  await expect(page.locator('#panel')).toContainText('結束代碼 0');
  await pick(page, 'auto', '終端機');
  await typeCmd(page, 'pip list');
  await expect(out(page)).toContainText('netmiko');
  await typeCmd(page, 'python3 check_links.py');
  await expect(out(page)).toContainText('GigabitEthernet0/0/1: PATCH 204');
  expect(await runAll(page)).toEqual([false, false, true, true, true, true]);
});
