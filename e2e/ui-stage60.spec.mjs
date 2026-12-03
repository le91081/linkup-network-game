// 第 60 階段：Cisco Intersight Managed Mode（4-13）。兩種螢幕大小都跑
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
const sec = (page, name) => page.locator('#panel .imm-nav button', { hasText: name }).click();
const card = (page, cls, text) => page.locator(`#panel .${cls}`, { hasText: text });
/** 改設定（防火牆的政策、接線）：這兩個在別的階段已經測過畫面 */
const mutate = (page, fn) => page.evaluate((src) => { const app = window.linkup; new Function('s', src)(app.state); app.changed(); app.settleNow(); }, fn);

test('4-13：FI 連不到 Intersight、C220 接錯 VIC 的埠、port policy 漏了 Eth1/5、VLAN policy 沒有 VLAN 30；claim、Deploy domain profile 與 server profile', async ({ page }) => {
  await boot(page);
  await open(page, 'l230');
  await expect(page.locator('#topbar')).toContainText('4-13');
  expect(await runAll(page)).toEqual([false, false, false, false, false, false, false, false]);
  // FI-A 的 Device Console：連不到 Intersight，沒有 Claim Code
  await pick(page, 'fia', 'Device Console');
  await expect(page.locator('#panel .imm-dc')).toContainText('Intersight Network Error');
  await expect(page.locator('#panel .imm-code')).toContainText('Device Connector 連上 Intersight 才會有');
  expect(await scan(page, '#panel', 'FI 的 Device Console')).toEqual([]);
  // 防火牆讓 FI 的 mgmt0 用 HTTPS 出去
  await mutate(page, "s.devices.fw.policies.push({ name: 'FI 連 Intersight', srcIf: 'internal', dstIf: 'wan1', src: '10.99.0.11, 10.99.0.12', dst: 'any', service: 'HTTPS', action: 'accept', nat: true });");
  await pick(page, 'fia', 'Device Console');
  await expect(page.locator('#panel .imm-dc')).toContainText('Connected');
  const devId = await page.locator('#panel .imm-devid').textContent(), code = await page.locator('#panel .imm-code').textContent();
  expect(devId).toMatch(/^FDO\w+&FDO\w+$/);
  expect(code).toMatch(/^[0-9A-Z]{8}$/);
  // 維運筆電的 Intersight → Targets：claim
  await pick(page, 'adm', 'Intersight');
  const claim = page.locator('#panel .imm-claim input');
  await claim.nth(0).fill(devId);
  await claim.nth(1).fill(code);
  await page.locator('#panel .imm-claim').getByRole('button', { name: 'Claim' }).click();
  await expect(page.locator('#panel .imm-targets')).toContainText('UCS-DC1');
  expect(await scan(page, '#panel', 'Intersight 的 Targets')).toEqual([]);
  expect(await runAll(page)).toEqual([false, true, false, false, false, false, false, false]);
  // Profiles：DC1-DOMAIN 指定給 UCS-DC1、Deploy
  await sec(page, 'Profiles');
  await card(page, 'imm-dp', 'DC1-DOMAIN').locator('select').first().selectOption('UCS-DC1');
  await card(page, 'imm-dp', 'DC1-DOMAIN').getByRole('button', { name: 'Deploy' }).click();
  await expect(card(page, 'imm-dp', 'DC1-DOMAIN').locator('.card-h')).toContainText('OK');
  // Servers：C220 是 Discovery Failed（VIC 1457 的埠 1、2）
  await sec(page, 'Servers');
  await expect(card(page, 'imm-servers', 'UCS-DC1')).toContainText('UCS-DC1-1-1');
  await expect(card(page, 'imm-servers', 'UCS-DC1')).toContainText('Discovery Failed');
  await expect(card(page, 'imm-servers', 'UCS-DC1')).toContainText('VIC 1457');
  expect(await scan(page, '#panel', 'Intersight 的 Servers')).toEqual([]);
  // 接線改到 vic-3；Policies：DC1-PORT-B 的 Eth1/5 設成 Server、DC1-VLAN 加 VLAN 30
  await mutate(page, "const c = s.cables.find((x) => (x.a.dev === 'c1' && x.a.port === 'vic-2') || (x.b.dev === 'c1' && x.b.port === 'vic-2')); if (c.a.dev === 'c1') c.a.port = 'vic-3'; else c.b.port = 'vic-3';");
  await pick(page, 'adm', 'Intersight');
  await sec(page, 'Policies');
  await card(page, 'imm-portpol', 'DC1-PORT-B').locator('.imm-role').filter({ has: page.locator('b', { hasText: /^Eth1\/5$/ }) }).locator('select').selectOption('server');
  const vp = card(page, 'imm-vlanpol', 'DC1-VLAN');
  await vp.locator('.aci-add input').nth(0).fill('30');
  await vp.locator('.aci-add input').nth(1).fill('DB');
  await vp.getByRole('button', { name: 'Add VLAN' }).click();
  await expect(card(page, 'imm-vlanpol', 'DC1-VLAN')).toContainText('30 DB');
  expect(await scan(page, '#panel', 'Intersight 的 Policies')).toEqual([]);
  await sec(page, 'Profiles');
  await expect(card(page, 'imm-dp', 'DC1-DOMAIN').locator('.card-h')).toContainText('Inconsistent');
  await card(page, 'imm-dp', 'DC1-DOMAIN').getByRole('button', { name: 'Deploy' }).click();
  await expect(card(page, 'imm-dp', 'DC1-DOMAIN').locator('.card-h')).toContainText('OK');
  // server profile：Assign、Deploy
  for (const [name, srv] of [['WEB-01', 'x1'], ['WEB-02', 'x2'], ['DB-01', 'c1']]) {
    const c = card(page, 'imm-sp', `Server Profile ${name}`);
    await c.locator('select').first().selectOption(srv);
    await card(page, 'imm-sp', `Server Profile ${name}`).getByRole('button', { name: 'Deploy' }).click();
    await expect(card(page, 'imm-sp', `Server Profile ${name}`).locator('.card-h')).toContainText('OK');
  }
  await expect(card(page, 'imm-sp', 'Server Profile DB-01')).toContainText('Veth802 up');
  expect(await scan(page, '#panel', 'Intersight 的 Profiles')).toEqual([]);
  await page.evaluate(() => { window.linkup.state.answers = { claim: 'dc' }; });
  expect(await runAll(page)).toEqual([false, true, true, true, true, true, true, true]);
  // FI 的 CLI（唯讀）與伺服器的說明卡
  await pick(page, 'fia', 'CLI');
  await typeCmd(page, 'connect nxos', 'show pinning border-interfaces');
  await expect(page.locator('#panel .term-line .prompt')).toHaveText('UCS-DC1-A(nx-os)#');
  await expect(out(page)).toContainText('Veth800 Veth801 Veth802');
  await typeCmd(page, 'configure terminal');
  await expect(out(page)).toContainText("% Invalid command at '^' marker.");
  await pick(page, 'c1', '網路設定');
  await expect(page.locator('#panel .imm-srv')).toContainText('server profile DB-01');
  expect(await scan(page, '#panel', 'C220 的網路設定')).toEqual([]);
});
