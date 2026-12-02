// 第 56 階段：Cisco UCS 的 UCS Manager（4-12）。兩種螢幕大小都跑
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
const runAll = async (page) => page.evaluate(async () => {
  const app = window.linkup, sim = app.engine;
  sim.settle(app.state);
  return app.level.objectives.map((o) => (o.type === 'check' ? o.test(app.state) === true : o.type === 'ask' ? false : sim.runObjective(app.state, o).pass));
});
const sec = (page, name) => page.locator('#panel .ucs-nav button', { hasText: name }).click();

test('4-12：UCS Manager 把 DB-01 改關聯到 Blade 1/4，新增 VLAN 20 並設成 vNIC-REP-B 的 native', async ({ page }) => {
  await boot(page);
  await open(page, 'l226');
  await expect(page.locator('#topbar')).toContainText('4-12');
  expect(await runAll(page)).toEqual([false, false, false, true, false, false]);
  await pick(page, 'fia', 'UCS Manager');
  await expect(page.locator('#panel .ucs-eq')).toContainText('Inoperable（沒有電）');
  await expect(page.locator('#panel .ucs-eq')).toContainText('Unassociated');
  expect(await scan(page, '#panel', 'UCS Manager 的設備')).toEqual([]);
  await sec(page, '服務設定檔');
  await page.locator('#panel .ucs-sp select').selectOption('b4');
  await expect(page.locator('#panel .ucs-sp')).toContainText('從 SAN 開機（2 條路徑）');
  expect(await scan(page, '#panel', 'UCS Manager 的服務設定檔')).toEqual([]);
  await sec(page, 'LAN');
  const add = page.locator('#panel .ucs-vlans .addrow input');
  await add.nth(0).fill('20');
  await add.nth(0).press('Enter');
  await add.nth(1).fill('REPL');
  await add.nth(1).press('Enter');
  await page.locator('#panel .ucs-vlans button', { hasText: '新增 VLAN' }).click();
  await expect(page.locator('#panel .ucs-vlans')).toContainText('VLAN 20');
  const rep = page.locator('#panel .ucs-tpl', { hasText: 'vNIC-REP-B' });
  await rep.locator('label.chk', { hasText: '20 REPL' }).locator('input').check();
  await page.locator('#panel .ucs-tpl', { hasText: 'vNIC-REP-B' }).locator('select').selectOption('20');
  expect(await scan(page, '#panel', 'UCS Manager 的 LAN')).toEqual([]);
  await pick(page, 'b4', '網路設定');
  await expect(page.locator('#panel .ucs-blade')).toContainText('從 SAN 開機');
  expect(await runAll(page)).toEqual([false, true, true, true, true, true]);
});
