// 第 54 階段：Nexus Dashboard 與 streaming telemetry（21-8）。兩種螢幕大小都跑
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
  return app.level.objectives.map((o) => (o.type === 'check' ? o.test(app.state) === true : false));
});
const out = (page) => page.locator('#panel .term-out');

test('21-8：Nexus Dashboard 看不到 Leaf-2；use-vrf management 之後出現 MTU 異常，改成 9216', async ({ page }) => {
  await boot(page);
  await open(page, 'l224');
  await expect(page.locator('#topbar')).toContainText('21-8');
  expect(await runAll(page)).toEqual([false, false, false, false, false]);
  await pick(page, 'nd', 'Nexus Dashboard');
  await expect(page.locator('#panel .nd-sum')).toContainText('遙測 3 / 4 台');
  await expect(page.locator('#panel .nd-sw')).toContainText('從 VRF default 連不到 10.99.0.50:57500');
  await expect(page.locator('#panel .nd-an')).toContainText('只是在有送資料的交換器上');
  expect(await scan(page, '#panel', 'Nexus Dashboard 分頁')).toEqual([]);
  await pick(page, 'l2', 'CLI');
  await typeCmd(page, 'show telemetry transport');
  await expect(out(page)).toContainText('Transient Failure');
  await typeCmd(page, 'configure terminal', 'telemetry', 'destination-profile', 'use-vrf management', 'end', 'show telemetry transport');
  await expect(out(page).locator('.tl').last()).toBeVisible();
  await expect(out(page)).toContainText('Connected');
  await pick(page, 'nd', 'Nexus Dashboard');
  await expect(page.locator('#panel .nd-sum')).toContainText('遙測 4 / 4 台');
  await expect(page.locator('#panel .nd-an')).toContainText('Interface MTU mismatch');
  await expect(page.locator('#panel .nd-an')).toContainText('Leaf-2 Eth1/49 是 1500');
  expect(await scan(page, '#panel', 'Nexus Dashboard 的異常清單')).toEqual([]);
  await pick(page, 'l2', 'CLI');
  await typeCmd(page, 'configure terminal', 'interface ethernet 1/49-50', 'mtu 9216', 'end');
  await pick(page, 'nd', 'Nexus Dashboard');
  await expect(page.locator('#panel .nd-an')).toContainText('沒有異常');
  expect(await runAll(page)).toEqual([false, true, true, true, true]);
});
