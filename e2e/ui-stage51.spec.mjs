// 第 51 階段：EVPN 的 ESI 多重歸屬（21-7）。兩種螢幕大小都跑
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

test('21-7：ACC 的 Port-channel 只綁得起一條；兩台 Leaf 設同一個 ethernet-segment 與 system-mac，show nve ethernet-segment 看到 DF', async ({ page }) => {
  await boot(page);
  await open(page, 'l221');
  await expect(page.locator('#topbar')).toContainText('21-7');
  expect(await runAll(page)).toEqual([true, false, true, true, false]); // 平常只有一條在用，頻寬少一半
  await pick(page, 'acc', 'CLI');
  await typeCmd(page, 'enable', 'show etherchannel summary');
  await expect(out(page)).toContainText('(s)');
  for (const id of ['l1', 'l2']) {
    await pick(page, id, 'CLI');
    await typeCmd(page, 'enable', 'configure terminal', 'evpn esi multihoming', 'interface port-channel 10', 'ethernet-segment 2011', 'system-mac 0000.0000.2011', 'end');
  }
  await typeCmd(page, 'show nve ethernet-segment');
  await expect(out(page)).toContainText('DF: Leaf-1');
  await expect(out(page)).toContainText('Active VTEPs: 10.255.1.1, 10.255.1.2*');
  expect(await scan(page, '#panel', 'Leaf-2 的 CLI（show nve ethernet-segment）')).toEqual([]);
  expect(await runAll(page)).toEqual([true, true, true, true, true]);
});
