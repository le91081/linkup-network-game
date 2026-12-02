// 第 42 階段：OSPF 的 point-to-multipoint（13-15，業者的 E-Tree）。兩種螢幕大小都跑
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

test('13-15：E-Tree 上的 OSPF：DR 選到 leaf、下一站到不了；改成 point-to-multipoint（三台用 CLI、一台用圖形介面），五個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l209');
  await expect(page.locator('#topbar')).toContainText('13-15');
  expect(await runAll(page)).toEqual([false, false, true, false, true]);
  await pick(page, 'br1', 'CLI');
  await typeCmd(page, 'enable', 'show ip ospf interface Gi0/0/0');
  await expect(out(page)).toContainText('Network Type BROADCAST');
  await expect(out(page)).toContainText('聽不到 DR（BR-3）');
  for (const id of ['hq', 'br1', 'br2']) {
    await pick(page, id, 'CLI');
    await typeCmd(page, 'enable', 'configure terminal', 'interface Gi0/0/0', 'ip ospf network point-to-multipoint', 'end');
  }
  // BR-3 用圖形介面：介面的 OSPF 網路類型
  await pick(page, 'br3', '介面');
  const sel = page.locator('#panel .field', { hasText: '網路類型' }).first().locator('select');
  await sel.selectOption('p2mp');
  expect(await page.evaluate(() => window.linkup.state.devices.br3.ifaces[0].ospfNet)).toBe('p2mp');
  expect(await runAll(page)).toEqual([true, true, true, true, true]);
  await pick(page, 'br1', 'CLI');
  await typeCmd(page, 'show ip ospf neighbor', 'show ip route 10.12.0.0', 'show ip ospf interface Gi0/0/0');
  await expect(out(page)).toContainText('FULL/ -');
  await expect(out(page)).toContainText('00:01:5');
  await expect(out(page)).toContainText('* 10.0.50.1, from 12.12.12.12');
  await expect(out(page)).toContainText('Network Type POINT_TO_MULTIPOINT');
  await expect(out(page)).toContainText('Hello 30, Dead 120');
  expect(await scan(page, '#panel', 'BR-1 的 CLI（point-to-multipoint）')).toEqual([]);
});
