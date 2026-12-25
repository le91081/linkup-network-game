// 第 44 階段：DNS 的次要伺服器與區域轉送（11-18）、DNSSEC（6-23）。兩種螢幕大小都跑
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

test('11-18：NS2 還在回舊的位址；serial +1、allow-transfer、notify（圖形介面）、TCP 53 的 VIP，NS2 用 rndc retransfer 拿到新的', async ({ page }) => {
  await boot(page);
  await open(page, 'l211');
  await expect(page.locator('#topbar')).toContainText('11-18');
  expect(await runAll(page)).toEqual([true, false, false, false]); // allow-transfer 只有分公司以前的位址
  await pick(page, 'adm', '終端機');
  await typeCmd(page, 'dig @198.51.100.53 corp.example soa', 'dig @198.51.100.53 www.corp.example');
  await expect(out(page)).toContainText('2025112801 3600 600 1209600 300');
  await expect(out(page)).toContainText('www.corp.example.\t300\tIN\tA\t203.0.113.51');
  // NS1 的 DNS 分頁：serial +1、allow-transfer、notify
  await pick(page, 'ns1', 'DNS');
  const soa = page.locator('#panel .card', { hasText: 'SOA 與區域轉送' });
  await soa.getByRole('button', { name: '+1' }).click();
  const xfer = soa.locator('.field', { hasText: 'allow-transfer' }).locator('input');
  await xfer.fill('198.51.100.53');
  await xfer.press('Enter');
  await soa.getByText('改了 serial 就送 NOTIFY').click();
  expect(await page.evaluate(() => { const z = window.linkup.state.devices.ns1.dnsZone; return [z.serial, z.xfer, z.notify]; })).toEqual([2025112802, ['198.51.100.53'], true]);
  expect(await scan(page, '#panel', 'NS1 的 DNS 分頁（SOA 與區域轉送、DNSSEC）')).toEqual([]);
  // NS2：轉送還是失敗（TCP 53 沒有轉）
  await pick(page, 'ns2', '終端機');
  await typeCmd(page, 'sudo rndc retransfer corp.example');
  await expect(out(page)).toContainText('AXFR 失敗（TCP 53）');
  // FortiGate 加一條 TCP 53 的 VIP
  await page.evaluate(() => { const app = window.linkup; app.state.devices.fg.portForwards.push({ name: 'NS1-AXFR', proto: 'tcp', port: 53, toIp: '192.168.20.53', toPort: 53, extIp: '203.0.113.53' }); app.settleNow(); });
  await typeCmd(page, 'sudo rndc retransfer corp.example', 'sudo rndc zonestatus corp.example');
  await expect(out(page)).toContainText('Transfer status: success');
  await expect(out(page)).toContainText('serial: 2025112802');
  await pick(page, 'ns2', 'DNS');
  await expect(panel(page)).toContainText('次要伺服器 · corp.example');
  await expect(panel(page)).toContainText('轉送來的記錄');
  expect(await runAll(page)).toEqual([true, true, true, true]);
});

test('6-23：簽章過期，用 Google DNS 的客人 SERVFAIL；NS1 打開自動重新簽章，dig 有 ad、五個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l212');
  await expect(page.locator('#topbar')).toContainText('6-23');
  expect(await runAll(page)).toEqual([true, false, false, false, true]);
  await pick(page, 'cg', '終端機');
  await typeCmd(page, 'dig www.corp.example +dnssec');
  await expect(out(page)).toContainText('status: SERVFAIL');
  await expect(out(page)).toContainText('EDE: 7 (Signature Expired)');
  await typeCmd(page, 'dig www.corp.example +cd');
  await expect(out(page)).toContainText('203.0.113.52');
  await pick(page, 'ns1', 'DNS');
  const card = page.locator('#panel .card', { hasText: 'DNSSEC 簽章' });
  await expect(card).toContainText('已經過期');
  await card.getByText('自動重新簽章 (dnssec-policy)').click();
  await expect(card).toContainText('還有 30 天');
  await pick(page, 'cg', '終端機');
  await typeCmd(page, 'dig www.corp.example +dnssec', 'delv @8.8.8.8 www.corp.example');
  await expect(out(page)).toContainText('flags: qr rd ra ad');
  await expect(out(page)).toContainText('; fully validated');
  expect(await scan(page, '#panel', '客人 A 的終端機（dig +dnssec、delv）')).toEqual([]);
  expect(await runAll(page)).toEqual([true, true, true, true, true]);
});
