// 第 43 階段：VTP 版本 3 與 pruning（10-17）。兩種螢幕大小都跑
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
const panel = (page) => page.locator('#panel');

test('10-17：VTP 升級到版本 3（三台用 CLI、一台用圖形介面），Core 當 primary、加 VLAN 70、每一台各自開 pruning，八個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l210');
  await expect(page.locator('#topbar')).toContainText('10-17');
  expect(await runAll(page)).toEqual([true, true, false, false, false, false, true, false]);
  // WH-SW：VLAN 60 也被送到倉庫的上行
  await pick(page, 'wh', 'CLI');
  await typeCmd(page, 'enable', 'show interfaces trunk');
  await expect(out(page)).toContainText('1,10,20,40,60,100');
  for (const id of ['core', 'acc1', 'acc2']) {
    await pick(page, id, 'CLI');
    await typeCmd(page, 'enable', 'configure terminal', 'vtp version 3', 'end');
  }
  // WH-SW 用圖形介面切到版本 3
  await pick(page, 'wh', 'VLAN');
  const card = page.locator('#panel .card.vtp');
  await card.locator('.field', { hasText: '版本' }).locator('button', { hasText: '3' }).click();
  await expect(card).toContainText('Primary server');
  expect(await page.evaluate(() => window.linkup.state.devices.wh.sw.vtp.ver)).toBe(3);
  // Core：還不是 primary 時建 VLAN 被拒絕；vtp primary vlan 之後才行
  await pick(page, 'core', 'CLI');
  await typeCmd(page, 'configure terminal', 'vlan 70', 'end');
  await expect(out(page)).toContainText('not the primary server for vlan database');
  await typeCmd(page, 'vtp primary vlan', '');
  await expect(out(page)).toContainText('No conflicting VTP3 devices found.');
  await typeCmd(page, 'configure terminal', 'vlan 70', 'name CAMERA', 'exit', 'end', 'show vtp status');
  await expect(out(page)).toContainText('VTP Operating Mode                : Primary Server');
  // Core 的 VLAN 分頁：pruning 開關（版本 3 每一台各自開）
  await pick(page, 'core', 'VLAN');
  await page.locator('#panel .card.vtp').getByText('VTP pruning（版本 3 每一台各自開').click();
  // ACC1 是 client：VLAN 分頁沒有新增 VLAN 的卡片
  await pick(page, 'acc1', 'VLAN');
  await expect(page.locator('#panel .card', { hasText: '新增 VLAN' })).toHaveCount(0);
  // 只有 Core 開：對面沒有開的 Trunk 照送
  expect((await runAll(page))[7]).toBe(false);
  expect(await page.evaluate(() => window.linkup.state.devices.core.rt.vtp.pruned.size)).toBe(0);
  // 另外三台：ACC1 用圖形介面（client 也有自己的開關），其他兩台用 CLI
  await page.locator('#panel .card.vtp').getByText('VTP pruning（版本 3 每一台各自開').click();
  expect(await page.evaluate(() => ['core', 'acc1', 'acc2', 'wh'].map((d) => !!window.linkup.state.devices[d].rt.vtp.pruning))).toEqual([true, true, false, false]);
  for (const id of ['acc2', 'wh']) { await pick(page, id, 'CLI'); await typeCmd(page, 'enable', 'configure terminal', 'vtp pruning', 'end'); }
  await pick(page, 'core', 'VLAN');
  await expect(panel(page)).toContainText('被 prune 掉的 VLAN：');
  await expect(panel(page)).toContainText('Gi1/0/3 不送');
  expect(await scan(page, '#panel', 'Core 的 VLAN 分頁（VTP 版本 3、pruning）')).toEqual([]);
  expect(await runAll(page)).toEqual([true, true, true, true, true, true, true, true]);
});
