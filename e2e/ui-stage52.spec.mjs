// 第 52 階段：Fibre Channel 的儲存網路（4-11）。兩種螢幕大小都跑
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
  return app.level.objectives.map((o) => (o.type === 'check' ? o.test(app.state) === true : sim.runObjective(app.state, o).pass));
});
const out = (page) => page.locator('#panel .term-out');

test('4-11：multipath -ll 是空的；MDS-A 的 zoneset 重新 activate、MDS-B 開 feature npiv，四條路徑', async ({ page }) => {
  await boot(page);
  await open(page, 'l222');
  await expect(page.locator('#topbar')).toContainText('4-11');
  expect(await runAll(page)).toEqual([false, false, false, true, false, false]);
  await pick(page, 'db', '終端機');
  await typeCmd(page, 'multipath -ll');
  await expect(out(page)).toContainText('沒有 feature npiv');
  await pick(page, 'ma', 'CLI');
  await typeCmd(page, 'show zoneset active vsan 10');
  await expect(out(page)).toContainText('zone name OLD_BACKUP vsan 10');
  await typeCmd(page, 'configure terminal', 'zoneset activate name ZS_FABRIC_A vsan 10', 'end', 'show zoneset active vsan 10');
  await expect(out(page)).toContainText('zone name DB01_A vsan 10');
  await pick(page, 'mbe', 'CLI');
  await typeCmd(page, 'show npv status');
  await expect(out(page)).toContainText('Waiting for FDISC response');
  await pick(page, 'mb', 'CLI');
  await typeCmd(page, 'configure terminal', 'feature npiv', 'end', 'show flogi database');
  await expect(out(page)).toContainText('（NPIV）');
  await pick(page, 'mb', 'Fibre Channel');
  await expect(page.locator('#panel')).toContainText('feature npiv');
  expect(await scan(page, '#panel', 'MDS-B 的 Fibre Channel 分頁')).toEqual([]);
  await pick(page, 'mb', '狀態');
  await pick(page, 'db', '網路設定');
  await expect(page.locator('#panel .hba-card')).toContainText('4 條路徑');
  expect(await scan(page, '#panel', 'DB-01 的 HBA 卡片')).toEqual([]);
  await pick(page, 'st', 'LUN');
  await expect(page.locator('#panel .lun-card')).toContainText('ORADATA');
  expect(await runAll(page)).toEqual([true, true, true, true, true, true]);
});
