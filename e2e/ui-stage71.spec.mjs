// 照真機改的 10 項（2026-12-25）：Private VLAN 與 VTP 模式、動態埠不能開 Port Security、沒有 VLAN 的子介面、Nexus 鄰居的 address-family、TFTP 的資料走新的埠。兩種螢幕大小都跑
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
const out = (page) => page.locator('#panel .term-out');
const bad = (page, text) => expect(page.locator('#toasts .toast.bad', { hasText: text })).toBeVisible();
const tick = (page, secs) => page.evaluate((n) => { for (let t = 0; t < n; t += 0.25) window.linkup.tick(0.25); }, secs);
const results = (page) => page.evaluate(() => {
  const app = window.linkup, sim = app.engine;
  sim.settle(app.state);
  return app.level.objectives.map((o) => (o.type === 'check' ? o.test(app.state) === true : sim.runObjective(app.state, o).pass));
});

test('Private VLAN：VTP 的 server 模式不收，改成 transparent 之後才設得了；有 Private VLAN 時不能改回去', async ({ page }) => {
  await boot(page);
  await open(page, 'l86');
  await pick(page, 'sw', 'VLAN');
  const kind = page.locator('#panel select', { has: page.locator('option', { hasText: 'secondary：isolated' }) }).last();
  await kind.selectOption('isolated');
  await bad(page, 'transparent');
  await expect(kind).toHaveValue('');
  const mode = page.locator('#panel .card.vtp .field', { hasText: '模式' });
  await mode.locator('button', { hasText: /transparent/i }).click();
  await kind.selectOption('isolated');
  await expect(kind).toHaveValue('isolated');
  await mode.locator('button', { hasText: /server/i }).click();
  expect(await page.evaluate(() => window.linkup.state.devices.sw.sw.vtp.mode)).toBe('transparent');
  expect(await scan(page, '#panel', 'Private VLAN 與 VTP')).toEqual([]);
});

test('動態模式的埠不能開 Port Security：面板會說先改成 Access，CLI 是 Command rejected', async ({ page }) => {
  await boot(page);
  await open(page, 'l17');
  await pick(page, 'sw', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'interface gi0/1', 'switchport mode dynamic auto', 'switchport port-security', 'end');
  await expect(out(page)).toContainText('Command rejected: GigabitEthernet0/1 is a dynamic port.');
  await pick(page, 'sw', '連接埠');
  await page.locator('#panel .advbtn').first().click();
  const toggle = page.locator('#panel').getByText('Port Security（限制這個埠後面最多幾個 MAC）').first();
  await toggle.click();
  await bad(page, '動態模式');
  expect(await page.evaluate(() => !!(window.linkup.state.devices.sw.sw.ports['Gi0/1'].ps || {}).on)).toBe(false);
});

test('子介面沒有 encapsulation dot1Q：不收 IP 位址，面板顯示「還沒有 VLAN」，補上之後才能設', async ({ page }) => {
  await boot(page);
  await open(page, 'l22');
  await pick(page, 'rt', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'interface gi0/0/2.10', 'ip address 10.9.0.1 255.255.255.0', 'end');
  await expect(out(page)).toContainText('only allowed if that subinterface is already configured');
  await pick(page, 'rt', '介面');
  const card = page.locator('#panel .card.nested', { hasText: '還沒有 VLAN' });
  await expect(card).toContainText('不能設 IP 位址');
  expect(await scan(page, '#panel', '沒有 VLAN 的子介面')).toEqual([]);
  await card.locator('input').fill('5000');
  await card.locator('button', { hasText: '設定 VLAN' }).click();
  await bad(page, '1 – 4094');
  await card.locator('input').fill('77');
  await card.locator('button', { hasText: '設定 VLAN' }).click();
  await expect(card).toHaveCount(0);
  expect(await page.evaluate(() => window.linkup.state.devices.rt.ifaces.find((i) => i.id === 'Gi0/0/2.10').bind.vlan)).toBe(77);
  await pick(page, 'rt', 'CLI');
  await typeCmd(page, 'clear', 'show interfaces gi0/0/2.10');
  await expect(out(page)).toContainText('Encapsulation 802.1Q Virtual LAN, Vlan ID  77.');
});

test('子介面照編號排；同一個 VLAN 用兩次會被拒絕；改成 Routed 再改回來，Port Security 不會留著', async ({ page }) => {
  await boot(page);
  await open(page, 'l22');
  await pick(page, 'rt', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'interface gi0/0/2.30', 'encapsulation dot1Q 30', 'interface gi0/0/2.20', 'encapsulation dot1Q 30');
  await expect(out(page)).toContainText('same VID (30) is not permitted. This VID is already configured on GigabitEthernet0/0/2.30.');
  await typeCmd(page, 'interface gi0/0/2.5', 'encapsulation dot1Q 5', 'end');
  await pick(page, 'rt', '介面');
  const names = await page.locator('#panel .card.nested').allInnerTexts();
  const order = names.map((t) => (t.match(/Gi0\/0\/2\.(\d+)/) || [])[1]).filter(Boolean);
  expect(order).toEqual(['5', '20', '30']);
  await open(page, 'l86');
  await pick(page, 'sw', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'interface gi1/0/1', 'switchport mode access', 'switchport port-security', 'end');
  await pick(page, 'sw', '連接埠');
  const ps = () => page.evaluate(() => window.linkup.state.devices.sw.sw.ports['Gi1/0/1'].ps || null);
  expect((await ps()).on).toBe(true);
  const mode = page.locator('#panel .card', { hasText: 'Gi1/0/1' }).first().locator('select', { has: page.locator('option', { hasText: 'Routed (L3)' }) }).first();
  await mode.selectOption('routed');
  await mode.selectOption('dynamic-auto');
  await expect(mode).toHaveValue('dynamic-auto');
  expect(await ps()).toBe(null);
});

test('Nexus：設定模式不用 do；鄰居沒有 address-family 就停在 Idle，BGP 分頁的按鈕補上', async ({ page }) => {
  await boot(page);
  await open(page, 'l191', true);
  await pick(page, 'l1', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'router bgp 65101', 'no neighbor 10.0.2.0', 'neighbor 10.0.2.0', 'remote-as 65000', 'show ip bgp neighbors 10.0.2.0');
  await expect(out(page)).toContainText('No address family configured');
  await tick(page, 30);
  expect((await results(page)).every(Boolean)).toBe(false);
  await pick(page, 'l1', '路由');
  expect(await scan(page, '#panel', '沒有 address-family 的鄰居')).toEqual([]);
  await page.locator('#panel button', { hasText: '加上 address-family ipv4 unicast' }).click();
  await expect(page.locator('#panel button', { hasText: '加上 address-family ipv4 unicast' })).toHaveCount(0);
  await tick(page, 60);
  expect((await results(page)).every(Boolean)).toBe(true);
});

test('6-9：只放行 eq tftp 時備份逾時，再放行 gt 1023 就成功；擷取看得到新的埠', async ({ page }) => {
  await boot(page);
  await open(page, 'l69');
  await pick(page, 'rt', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'ip access-list extended TO-SERVERS', 'permit udp 10.10.10.0 0.0.0.255 host 10.10.20.53 eq domain', 'permit udp host 10.10.10.2 host 10.10.20.69 eq tftp', 'permit udp host 10.10.10.2 host 10.10.20.14 eq syslog', 'end');
  expect(await results(page)).toEqual([true, true, true, false, true, true]);
  await pick(page, 'sw', 'CLI');
  await typeCmd(page, 'enable', 'copy running-config tftp://10.10.20.69/sw-confg', '');
  await tick(page, 120);
  await expect(out(page)).toContainText('%Error writing tftp://10.10.20.69/sw-confg (Timed out)');
  await pick(page, 'rt', 'CLI');
  await typeCmd(page, 'configure terminal', 'ip access-list extended TO-SERVERS', 'permit udp host 10.10.10.2 host 10.10.20.69 gt 1023', 'end');
  await pick(page, 'sw', 'CLI');
  await typeCmd(page, 'clear', 'copy running-config tftp://10.10.20.69/sw-confg', '');
  await tick(page, 60);
  await expect(out(page)).toContainText('bytes copied');
  expect(await results(page)).toEqual([true, true, true, true, true, true]);
});
