// 第 57 階段：Cisco SD-WAN（7-20）。兩種螢幕大小都跑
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

test('7-20：Branch-3 改 organization-name、Manager 改成 valid、LAN 放進 VPN 10，分公司連得到總部', async ({ page }) => {
  await boot(page);
  await open(page, 'l227');
  await expect(page.locator('#topbar')).toContainText('7-20');
  expect(await runAll(page)).toEqual([false, false, false, false, false]);
  await pick(page, 'b3', 'CLI');
  await typeCmd(page, 'show sdwan control connection-history');
  await expect(out(page)).toContainText('CTORGNMMIS');
  await typeCmd(page, 'configure terminal', 'system', 'organization-name LinkUp-Lab', 'end', 'show sdwan control connections');
  await expect(out(page)).toContainText('CRTREJSER');
  await pick(page, 'mgr', 'SD-WAN');
  await expect(page.locator('#panel .sdw-list')).toContainText('Branch-3');
  await page.locator('#panel .sdw-list .sdw-row', { hasText: 'Branch-3' }).locator('select').selectOption('valid');
  await expect(page.locator('#panel .sdw-edges .sdw-row', { hasText: 'Branch-3' })).toContainText('上線');
  expect(await scan(page, '#panel', 'SD-WAN Manager 的分頁')).toEqual([]);
  await pick(page, 'b3', 'CLI');
  await typeCmd(page, 'configure terminal', 'interface GigabitEthernet0/0/1', 'vrf forwarding 10', 'ip address 10.13.0.1 255.255.255.0', 'end', 'show sdwan bfd sessions');
  await expect(out(page)).toContainText(/10\.255\.255\.1\s+1\s+up/);
  await pick(page, 'hq', 'CLI');
  await typeCmd(page, 'show ip route vrf 10');
  await expect(out(page)).toContainText('10.13.0.0/24 [251/0] via 10.255.255.13');
  expect(await runAll(page)).toEqual([false, true, true, true, true]);
});
