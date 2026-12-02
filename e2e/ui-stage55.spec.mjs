// 第 55 階段：VXLAN EVPN multi-site（21-9）。兩種螢幕大小都跑
import { test, expect, boot, waitScene } from './helpers.mjs';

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

test('21-9：BGW-A 補 dci-tracking、BGW-B 補 multisite ingress-replication，兩個機房的同一個網段通了', async ({ page }) => {
  await boot(page);
  await open(page, 'l225');
  await expect(page.locator('#topbar')).toContainText('21-9');
  expect(await runAll(page)).toEqual([false, false, false, false, false]);
  await pick(page, 'ba', 'CLI');
  await typeCmd(page, 'show nve interface nve1 detail');
  await expect(out(page)).toContainText('Multisite bgw-if oper down reason');
  await expect(out(page)).toContainText('dci-tracking');
  await typeCmd(page, 'configure terminal', 'interface ethernet 1/53', 'evpn multisite dci-tracking', 'end', 'show nve multisite dci-links');
  await expect(out(page)).toContainText(/Ethernet1\/53\s+Up/);
  await pick(page, 'bb', 'CLI');
  await typeCmd(page, 'show nve vni');
  await expect(out(page)).toContainText('沒有 MS-IR');
  await typeCmd(page, 'configure terminal', 'interface nve1', 'member vni 10010', 'multisite ingress-replication', 'end', 'show nve vni');
  await expect(out(page)).toContainText(/L2 \[10\]\s+MS-IR/);
  await pick(page, 'ha', '終端機');
  await typeCmd(page, 'ping -c 1 10.10.0.12');
  await expect(out(page)).toContainText('1 received');
  await pick(page, 'la', 'CLI');
  await typeCmd(page, 'show l2route evpn mac all');
  await expect(out(page)).toContainText('10.255.100.1');
  expect(await runAll(page)).toEqual([false, true, true, true, true]);
});
