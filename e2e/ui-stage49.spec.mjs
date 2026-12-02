// 第 49 階段：GLBP 的權重（8-16）、FortiGate 叢集的 heartbeat 經過交換器、保留的管理介面與 Active-Active（8-17）。兩種螢幕大小都跑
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

test('8-16：GLBP 從 round-robin 改成 weighted，權重與門檻、weighting track；show glbp 看得到誰接手', async ({ page }) => {
  await boot(page);
  await open(page, 'l218');
  await expect(page.locator('#topbar')).toContainText('8-16');
  expect(await runAll(page)).toEqual([false, false, false]);
  for (const [id, w] of [['r1', 'glbp 1 weighting 150 lower 100 upper 140'], ['r2', 'glbp 1 weighting 50 lower 20 upper 45']]) {
    await pick(page, id, 'CLI');
    await typeCmd(page, 'enable', 'configure terminal', 'track 1 interface GigabitEthernet0/0/0 line-protocol', 'exit', 'interface Gi0/0/1', 'glbp 1 load-balancing weighted', w, 'glbp 1 weighting track 1 decrement 60', 'end');
  }
  await page.evaluate(() => { const s = window.linkup.state; for (const n of [1, 2, 3, 4, 5, 6]) delete s.dyn.arp['pc' + n]; for (const g of Object.values(s.dyn.glbp || {})) delete g.assign; window.linkup.settleNow(); });
  await typeCmd(page, 'show glbp');
  await expect(out(page)).toContainText('Weighting 50 (configured 50), thresholds: lower 20, upper 45');
  expect(await runAll(page)).toEqual([true, true, true]);
  // 圖形介面：R1 的介面卡片顯示權重與門檻
  await pick(page, 'r1', '介面');
  await expect(page.locator('#panel')).toContainText('權重 150（最大 150）；門檻 lower 100、upper 140');
  expect(await scan(page, '#panel', 'R1 的介面（GLBP 的權重與 weighting track）')).toEqual([]);
});

test('8-17：heartbeat 的 VLAN、HA 分頁開 Active-Active 與保留的管理介面，FG-B 改回自己的 wan2', async ({ page }) => {
  await boot(page);
  await open(page, 'l219');
  await expect(page.locator('#topbar')).toContainText('8-17');
  expect(await runAll(page)).toEqual([false, true, true, false, false]);
  await pick(page, 'fga', 'HA');
  await expect(page.locator('#panel .ha-status')).toContainText('同一個廣播網域裡找不到另一台 FortiGate');
  await pick(page, 'core', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'interface Gi1/0/4', 'switchport access vlan 99', 'end');
  // FG-A 的 HA 分頁：Active-Active、保留的管理介面 wan2
  await pick(page, 'fga', 'HA');
  await expect(page.locator('#panel .ha-status')).toContainText('主要機 (primary)');
  await page.locator('#panel .ha-cfg').getByRole('button', { name: 'Active-Active', exact: true }).first().click();
  await page.locator('#panel .ha-cfg .field', { hasText: 'ha-mgmt-interfaces' }).locator('select').selectOption('wan2');
  await expect(page.locator('#panel .ha-status')).toContainText('Active-Active');
  expect(await scan(page, '#panel', 'FG-A 的 HA 分頁（Active-Active、保留的管理介面）')).toEqual([]);
  await pick(page, 'fgb', 'CLI');
  await typeCmd(page, 'config system interface', 'edit "wan2"', 'set ip 10.99.0.12 255.255.255.0', 'next', 'end', 'get system ha status');
  expect(await runAll(page)).toEqual([true, true, true, true, true]);
  await pick(page, 'fgb', 'HA');
  await expect(page.locator('#panel .ha-status')).toContainText('保留的管理介面：wan2');
});
