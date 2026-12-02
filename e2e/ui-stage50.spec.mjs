// 第 50 階段：八卡 GPU 節點（XE9680）與三相 PDU 的每一相電流（22-9）。兩種螢幕大小都跑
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
const runAll = async (page) => page.evaluate(async () => {
  const app = window.linkup, sim = app.engine;
  sim.settle(app.state);
  return app.level.objectives.filter((o) => o.type !== 'ask').map((o) => (o.type === 'check' ? o.test(app.state) === true : sim.runObjective(app.state, o).pass));
});

test('22-9：電源線全插在 L1，PDU 才 37% 就跳；電源分頁選插座、機櫃看每一相，復歸之後訓練照常', async ({ page }) => {
  await boot(page);
  await open(page, 'l220');
  await expect(page.locator('#topbar')).toContainText('22-9');
  expect(await runAll(page)).toEqual([false, false, false, false, false]);
  // GPU-A 的電源分頁：六個電源供應器，每個有插座的選單
  await pick(page, 'ga', '電源');
  const card = page.locator('#panel .card.power');
  await expect(card.locator('.psu-row')).toHaveCount(6);
  await expect(card).toContainText('L1 相 36.2 A，超過每相的 32 A');
  for (const [n, outlet] of [[0, '1'], [1, '9'], [2, '17']]) await card.locator('.psu-row').nth(n).locator('.field', { hasText: '插座' }).locator('select').selectOption(outlet);
  expect(await page.evaluate(() => window.linkup.state.devices.ga.psu.map((p) => p.outlet).join(','))).toBe('1,9,17,1,2,3');
  expect(await scan(page, '#panel', 'XE9680 的電源分頁（六個電源供應器與插座）')).toEqual([]);
  // 其他的電源線用同樣的方法分到三相
  await page.evaluate(() => {
    const app = window.linkup, s = app.state;
    ['ga', 'gb'].forEach((id, k) => s.devices[id].psu.forEach((p, n) => { p.outlet = 1 + k + (n % 3) * 8; }));
    app.changed();
  });
  // 機櫃立面圖：兩路都推回去，看每一相的電流
  await page.locator('#btn-rack').click();
  const dlg = page.locator('#modal-root .dialog');
  const pdu = (k) => dlg.locator(`.r-pdu[data-pdu="${k}"]`);
  for (const k of ['A:A', 'A:B']) { await pdu(k).getByRole('button', { name: '復歸' }).click(); await expect(pdu(k)).not.toHaveClass(/trip/); }
  await page.evaluate(() => { const app = window.linkup; app.state.clock += 600; app.engine.recompute(app.state); app.changed(); });
  await expect(pdu('A:A')).toHaveText(/L1 ([\d.]+)A · L2 \1A · L3 \1A/); // 三相平均（節點開機時是閒置的電流）
  expect(await scan(page, '#modal-root', '機櫃立面圖（三相的電流）')).toEqual([]);
  await page.keyboard.press('Escape');
  expect(await runAll(page)).toEqual([true, true, true, true, true]);
});
