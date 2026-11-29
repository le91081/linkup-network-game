// 第 30 階段：GPU 機櫃的電（22-6 一櫃四十千瓦）—— 機櫃的 PDU 與斷路器、四個電源供應器、斷電之後重新開機，兩種螢幕大小都跑
import { test, expect, boot, scan, waitScene } from './helpers.mjs';

async function open(page, id) {
  await page.evaluate((id) => { const app = window.linkup; app.openLevel(app.levels.find((l) => l.id === id), { fresh: true }); app.settleNow(); }, id);
  await waitScene(page);
}
async function pick(page, id) {
  await page.evaluate((i) => window.linkup.select(i), id);
  await expect(page.locator('#panel .p-title h2')).toHaveText(await page.evaluate((i) => window.linkup.state.devices[i].name, id));
}
const tab = (page, name) => page.locator('#panel .tab', { hasText: name }).first().click();
async function typeCmd(page, ...cmds) {
  const input = page.locator('#panel .term-input');
  for (const cmd of cmds) { await input.click(); await input.fill(cmd); await input.press('Enter'); }
}
const runAll = async (page) => page.evaluate(async () => {
  const app = window.linkup, sim = app.engine;
  sim.settle(app.state);
  return app.level.objectives.map((o) => (o.type === 'check' ? o.test(app.state) === true : sim.runObjective(app.state, o).pass));
});
const pduState = (page) => page.evaluate(() => Object.entries(window.linkup.state.rt.pdus).map(([k, p]) => `${k}:${p.tripped ? 'trip' : Math.round(p.load / 100) / 10}`).join(' '));
const EVEN = [{ on: true, feed: 'A' }, { on: true, feed: 'A' }, { on: true, feed: 'B' }, { on: true, feed: 'B' }];

test('22-6：A 路的斷路器跳脫；電源線平均分、復歸、分到兩個機櫃之後七個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l197');
  expect(await runAll(page)).toEqual([false, false, false, false, false, false, false]);
  expect(await pduState(page)).toBe('A:A:trip A:B:0.3 B:A:0 B:B:0');
  // 節點的「電源」分頁：四個電源供應器，三個接在跳脫的 A 路
  await pick(page, 'gpu1');
  await tab(page, '電源');
  const card = page.locator('#panel .card.power');
  await expect(card.locator('.psu-row')).toHaveCount(4);
  await expect(card).toContainText('電源不夠');
  await expect(card).toContainText('要 2 個有電的才供得起整台');
  await expect(card).toContainText('機櫃 A 的 A 路 PDU 的斷路器跳脫：負載 23.6 kW，超過額定的 23.0 kW（32 A）');
  await expect(card).toContainText('裝在機櫃 A：電源線接的是這個機櫃的 PDU（A 路跳脫');
  expect(await scan(page, '#panel', 'GPU 伺服器的電源分頁')).toEqual([]);
  // 第三個電源供應器改接 B 路（其餘五台用同樣的接法）
  await card.locator('.psu-row').nth(2).locator('.seg button', { hasText: 'B 路' }).click();
  await expect.poll(() => page.evaluate(() => window.linkup.state.devices.gpu1.psu.map((p) => p.feed).join(''))).toBe('AABB');
  await page.evaluate((even) => { const app = window.linkup; for (const n of [2, 3, 4, 5, 6]) app.state.devices['gpu' + n].psu = JSON.parse(JSON.stringify(even)); app.changed(); }, EVEN);
  // 機櫃立面圖：A 路跳脫，推回去
  await page.locator('#btn-rack').click();
  const dlg = page.locator('#modal-root .dialog');
  const pdu = (k) => dlg.locator(`.r-pdu[data-pdu="${k}"]`);
  await expect(pdu('A:A')).toHaveClass(/trip/);
  await expect(pdu('A:A')).toContainText('斷路器跳脫');
  await expect(dlg.locator('.rack', { hasText: '機櫃 A' }).locator('.r-head')).toContainText('滿載 31.5 kW');
  await expect(pdu('B:A').locator('select')).toBeDisabled(); // 這一關 PDU 的規格是鎖住的
  expect(await scan(page, '#modal-root', '機櫃立面圖（PDU 跳脫）')).toEqual([]);
  await pdu('A:A').getByRole('button', { name: '復歸' }).click();
  await expect(pdu('A:A')).not.toHaveClass(/trip/);
  await expect(pdu('A:A')).toContainText('/ 23.0 kW');
  // 把三台搬到機櫃 B
  const rackB = dlg.locator('.rack', { hasText: '機櫃 B' });
  for (const [name, top] of [['GPU-6', 4], ['GPU-5', 8], ['GPU-4', 12]]) {
    await dlg.locator('.r-unit', { hasText: name }).first().click();
    await rackB.locator('.r-u').nth(top - 1).click({ force: true });
  }
  expect(await page.evaluate(() => [4, 5, 6].map((n) => { const d = window.linkup.state.devices['gpu' + n]; return d.rack + d.u; }).join(' '))).toBe('B9 B5 B1');
  await expect(dlg).toContainText('條線跨機櫃');
  expect(await scan(page, '#modal-root', '機櫃立面圖（兩個機櫃）')).toEqual([]);
  await page.keyboard.press('Escape');
  await page.evaluate(() => { const app = window.linkup; app.settleNow(); app.state.answers = { kw: '31', cool: 'air' }; });
  expect(await pduState(page)).toBe('A:A:8 A:B:8 B:A:7.8 B:B:7.8');
  expect(await runAll(page)).toEqual([true, true, true, true, true, true, true]);
  // 節點的終端機：BMC 量到的耗電
  await pick(page, 'gpu1');
  await tab(page, '終端機');
  await typeCmd(page, 'ipmitool dcmi power reading', 'sudo ipmitool dcmi power reading', 'sudo ipmitool sdr type "Power Supply"');
  const term = page.locator('#panel .term-out');
  await expect(term).toContainText('Permission denied');
  await expect(term).toContainText(/Instantaneous power reading: +5200 Watts/);
  await expect(term).toContainText('Fully Redundant');
  expect(await scan(page, '#panel', 'GPU 伺服器的終端機（ipmitool）')).toEqual([]);
});

test('22-6：原因沒排除就推回去，訓練一起來又跳；只平均分不分櫃，一路斷電時另一路跟著跳', async ({ page }) => {
  await boot(page);
  await open(page, 'l197');
  await page.locator('#btn-rack').click();
  const dlg = page.locator('#modal-root .dialog');
  await dlg.locator('.r-pdu[data-pdu="A:A"]').getByRole('button', { name: '復歸' }).click();
  await expect(dlg.locator('.r-pdu[data-pdu="A:A"]')).not.toHaveClass(/trip/);
  // 節點開機完成、訓練起來：又跳了，畫面跳通知
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.linkup.tick(250));
  expect(await pduState(page)).toBe('A:A:trip A:B:0.3 B:A:0 B:B:0');
  await expect(page.locator('.toast', { hasText: '斷路器跳脫：負載 23.6 kW' }).first()).toBeVisible();
  // 電源線平均分、兩路都有電：平常沒事，但一路斷電的演練過不了
  await page.evaluate((even) => { const app = window.linkup; for (const n of [1, 2, 3, 4, 5, 6]) app.state.devices['gpu' + n].psu = JSON.parse(JSON.stringify(even)); app.changed(); }, EVEN);
  await page.locator('#btn-rack').click();
  await dlg.locator('.r-pdu[data-pdu="A:A"]').getByRole('button', { name: '復歸' }).click();
  await expect(dlg).toContainText('A 路一斷電，B 路的 PDU 要扛 31.5 kW，超過額定的 23.0 kW');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.linkup.settleNow());
  expect(await pduState(page)).toBe('A:A:15.8 A:B:15.8 B:A:0 B:B:0');
  const res = await runAll(page);
  expect(res.slice(1, 6)).toEqual([true, true, false, false, false]);
});
