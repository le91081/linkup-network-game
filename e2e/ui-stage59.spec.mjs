// 第 59 階段：Cisco ACI（21-10）。兩種螢幕大小都跑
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
const sec = (page, name) => page.locator('#panel .aci-nav button', { hasText: name }).click();

test('21-10：Leaf-102 沒有註冊、EPG App 的 encap 不在 VLAN pool、App 沒有 provide contract；在 APIC 註冊、改 VLAN pool、加上 contract', async ({ page }) => {
  await boot(page);
  await open(page, 'l229');
  await expect(page.locator('#topbar')).toContainText('21-10');
  expect(await runAll(page)).toEqual([false, false, false, false, false, false]);
  // Leaf-102 還沒有註冊：提示字元是 (none)#，不能設定
  await pick(page, 'lf2', 'CLI (ACI)');
  await expect(page.locator('#panel .term-line .prompt')).toHaveText('(none)#');
  await typeCmd(page, 'show discoveryissues', 'configure terminal');
  await expect(out(page)).toContainText('Checking if node is registered...........FAILED');
  await expect(out(page)).toContainText("% Invalid command at '^' marker.");
  // APIC → Fabric：註冊
  await pick(page, 'apic', 'APIC');
  const pend = page.locator('#panel .aci-pend');
  await expect(pend).toContainText(/FDO\w+/);
  const inputs = pend.locator('.aci-add input');
  await inputs.nth(0).fill('102');
  await inputs.nth(1).fill('leaf102');
  await pend.getByRole('button', { name: 'Register' }).click();
  await expect(page.locator('#panel .aci-fab')).toContainText('102 · leaf102');
  await expect(page.locator('#panel .aci-pend')).toContainText('0 台');
  expect(await scan(page, '#panel', 'APIC 的 Fabric')).toEqual([]);
  // Faults：F0467 invalid-vlan
  await sec(page, 'Faults');
  await expect(page.locator('#panel .aci-faults')).toContainText('F0467');
  await expect(page.locator('#panel .aci-faults')).toContainText('invalid-vlan: vlan-120');
  expect(await runAll(page)).toEqual([false, true, false, false, false, false]);
  // Access Policies：VLAN pool 改成 100–199
  await sec(page, 'Access Policies');
  const blk = page.locator('#panel .aci-acc').first().locator('.aci-indent').first().locator('input');
  await blk.nth(1).fill('199');
  await blk.nth(1).press('Enter');
  await expect(page.locator('#panel .aci-acc').first()).toContainText('[vlan-100]-[vlan-199]');
  expect(await scan(page, '#panel', 'APIC 的 Access Policies')).toEqual([]);
  expect(await runAll(page)).toEqual([false, true, true, false, false, false]);
  // Leaf-101 上看得到被 implicit deny 擋下的封包
  await page.evaluate(() => { const app = window.linkup; app.engine.runObjective(app.state, app.level.objectives[3]); });
  await pick(page, 'lf1', 'CLI (ACI)');
  await typeCmd(page, 'show logging ip access-list internal packet-log deny');
  await expect(out(page)).toContainText('DIP: 10.10.20.11, SPort:');
  // Tenants：EPG App provide web-to-app
  await pick(page, 'apic', 'APIC');
  await sec(page, 'Tenants');
  const app = page.locator('#panel .aci-epg', { hasText: 'EPG App' });
  await expect(app).toContainText('deployed');
  await app.locator('.aci-ctadd select').nth(0).selectOption('prov');
  await app.locator('.aci-ctadd select').nth(1).selectOption('web-to-app');
  await app.getByRole('button', { name: '加上' }).click();
  await expect(page.locator('#panel .aci-epg', { hasText: 'EPG App' }).locator('.aci-chip', { hasText: 'web-to-app' })).toHaveCount(1);
  expect(await scan(page, '#panel', 'APIC 的 Tenants')).toEqual([]);
  expect(await runAll(page)).toEqual([false, true, true, true, true, true]);
  // Leaf 的 zoning rule 與 APIC 的 CLI
  await pick(page, 'lf1', 'CLI (ACI)');
  await expect(page.locator('#panel .term-line .prompt')).toHaveText('leaf101#');
  await typeCmd(page, 'show zoning-rule');
  await expect(out(page)).toContainText('web-to-app');
  await pick(page, 'apic', 'CLI');
  await typeCmd(page, 'acidiag fnvread');
  await expect(out(page)).toContainText('leaf102');
  await expect(out(page)).toContainText('Total 4 nodes');
});
