// 第 71 階段：常用的指令 —— Catalyst、路由器、Nexus 的查看指令，NX-OS 的 OSPF 寫法，clear line 把遠端登入的人踢掉
import { test, expect, boot, scan, waitScene } from './helpers.mjs';

async function open(page, id, solve = false) {
  await page.evaluate(([id, solve]) => {
    const app = window.linkup;
    app.openLevel(app.levels.find((l) => l.id === id), { fresh: true });
    if (solve) { app.level.solve(app.state); app.changed(); }
    app.settleNow();
    app.paused = true;
  }, [id, solve]);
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
const out = (page) => page.locator('#panel .term-out').first();
const idOf = (page, model) => page.evaluate((m) => Object.values(window.linkup.state.devices).find((d) => d.model === m).id, model);

test('Catalyst 與路由器：show vlan id、show lacp neighbor、show ip cef、show ip dhcp pool', async ({ page }) => {
  await boot(page);
  await open(page, 'l236', true);
  await pick(page, await idOf(page, 'c9300'), 'CLI');
  await typeCmd(page, 'enable', 'show vlan id 10');
  await expect(out(page)).toContainText('USERS');
  await expect(out(page)).not.toContainText('ROOMS');
  await typeCmd(page, 'show lacp neighbor');
  await expect(out(page)).toContainText('Channel group 1 neighbors');
  expect(await scan(page, '#panel', 'Catalyst 的 show lacp neighbor')).toEqual([]);
  await open(page, 'l29', true);
  await pick(page, await idOf(page, 'isr4331'), 'CLI');
  await typeCmd(page, 'show privilege', 'enable', 'show ip cef 8.8.8.8', 'show ip dhcp pool');
  await expect(out(page)).toContainText('Current privilege level is 1');
  await expect(out(page)).toContainText('nexthop 203.0.113.9 GigabitEthernet0/0/0');
  await expect(out(page)).toContainText('Leased addresses');
});

test('Nexus 的 OSPF 寫在介面底下：拿掉一個介面少一個鄰居、加回來又過關；IOS 的寫法會說明怎麼改', async ({ page }) => {
  await boot(page);
  await open(page, 'l12', true);
  await pick(page, 'leaf1', 'CLI');
  const input = page.locator('#panel .term-input'), nbrs = () => page.evaluate(() => (window.linkup.state.devices.leaf1.rt.nbrs || []).filter((n) => n.state === 'full').length);
  await typeCmd(page, 'enable', 'show feature', 'configure terminal', 'interface ethernet1/49', 'ip ospf 1 area 0');
  await expect(out(page)).toContainText('interface-vlan');
  await expect(out(page)).toContainText('NX-OS 是 ip router ospf 1 area 0');
  await typeCmd(page, 'no ip router ospf 1 area 0');
  await page.evaluate(() => window.linkup.settleNow());
  expect(await nbrs()).toBe(1);
  // Tab 補得完整
  await input.click();
  await input.fill('ip router os');
  await input.press('Tab');
  await expect(input).toHaveValue(/^ip router ospf/);
  await typeCmd(page, 'ip router ospf 1 area 0', 'show running-config ospf');
  await page.evaluate(() => window.linkup.settleNow());
  expect(await nbrs()).toBe(2);
  await expect(out(page)).toContainText('ip router ospf 1 area 0.0.0.0');
  expect(await scan(page, '#panel', 'Nexus 的 show running-config ospf')).toEqual([]);
});

test('clear line vty：另一個人的 SSH 被踢掉，show line 的 * 也不見', async ({ page }) => {
  await boot(page);
  await open(page, 'l143');
  // 帳號與密碼用這一次測試自己設定的
  await page.evaluate(() => { const app = window.linkup, m = app.state.devices.core.mgmt; m.user = 'ops'; m.pass = 'demo-pass'; app.changed(); });
  await pick(page, 'pc1', '終端機');
  const prompt = page.locator('#panel .term-line');
  await typeCmd(page, 'ssh ops@10.10.99.1', 'yes', 'demo-pass');
  await expect(prompt).toContainText('Core-SW');
  await pick(page, 'core', 'CLI');
  await typeCmd(page, 'enable', 'show line');
  await expect(out(page)).toContainText(/\*\s+2\s+2 VTY/);
  await typeCmd(page, 'clear', 'clear line vty 0', 'show line');
  await expect(out(page)).toContainText('[OK]');
  await expect(out(page)).not.toContainText(/\*\s+2\s+2 VTY/);
  // 被踢掉的那一端：下一行打下去才發現斷線
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'show clock');
  await expect(out(page)).toContainText('Connection to 10.10.99.1 closed by remote host.');
  await expect(prompt).toContainText(':~$');
});
