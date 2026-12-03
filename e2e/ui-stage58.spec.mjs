// 第 58 階段：Cisco SD-Access（15-8）。兩種螢幕大小都跑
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

test('15-8：Edge-2 的金鑰不對、外包的座位沒有指定 pool、群組政策沒有擋；在 Catalyst Center 重新佈建、Host Onboarding、部署政策', async ({ page }) => {
  await boot(page);
  await open(page, 'l228');
  await expect(page.locator('#topbar')).toContainText('15-8');
  expect(await runAll(page)).toEqual([false, false, false, false, false, false]);
  // CP 上看得到：Edge-2 的端點沒有註冊、Authentication failures
  await pick(page, 'bdr', 'CLI');
  await typeCmd(page, 'show lisp site', 'show lisp service ipv4 statistics');
  await expect(out(page)).toContainText('10.50.0.21/32');
  await expect(out(page)).not.toContainText('10.50.0.22/32');
  await expect(out(page)).toContainText(/Authentication failures:\s+[1-9]/);
  await typeCmd(page, 'show ip route vrf CORP_VN');
  await expect(out(page)).toContainText('10.50.0.0/24 [250/1]');
  await pick(page, 'e2', 'CLI');
  await typeCmd(page, 'show lisp instance-id 4099 ipv4 database');
  await expect(out(page)).toContainText('Authentication failure');
  // Catalyst Center：重新佈建 Edge-2
  await pick(page, 'dnac', 'SD-Access');
  const node = page.locator('#panel .sda-node', { hasText: 'Edge-2' });
  await expect(node).toContainText('有問題');
  await node.getByRole('button', { name: '重新佈建' }).click();
  await expect(page.locator('#panel .sda-out')).toContainText('SUCCESS');
  await expect(page.locator('#panel .sda-node', { hasText: 'Edge-2' })).toContainText('正常');
  // Host Onboarding：Edge-1 Gi1/0/11 → CONTRACTORS
  const add = page.locator('#panel .sda-add');
  await add.locator('select').nth(0).selectOption('e1');
  await page.locator('#panel .sda-add select').nth(1).selectOption('Gi1/0/11');
  await page.locator('#panel .sda-add select').nth(2).selectOption('CONTRACTORS');
  await page.locator('#panel .sda-add').getByRole('button', { name: '指定' }).click();
  await expect(page.locator('#panel .sda-onb')).toContainText('Edge-1 Gi1/0/11');
  expect(await runAll(page)).toEqual([false, true, true, true, true, false]);
  // Group-Based Access Control：Contractors → Employees 設 Deny，部署
  const m = page.locator('#panel .sda-matrix select');
  await expect(m).toHaveCount(4);
  await m.nth(2).selectOption('deny'); // 第二列（Contractors）第一欄（Employees）
  await expect(page.locator('#panel .sda-gbac')).toContainText('有還沒部署的變更');
  await page.locator('#panel .sda-gbac').getByRole('button', { name: '部署政策' }).click();
  await expect(page.locator('#panel .sda-out')).toContainText('2 / 2 SUCCESS');
  await expect(page.locator('#panel .sda-gbac')).toContainText('已部署');
  expect(await scan(page, '#panel', 'Catalyst Center 的 SD-Access 分頁')).toEqual([]);
  await pick(page, 'e1', 'CLI');
  await typeCmd(page, 'show cts role-based permissions', 'show lisp instance-id 4099 ipv4 map-cache');
  await expect(out(page)).toContainText('from group 5 to group 4');
  await expect(out(page)).toContainText('10.50.0.22/32');
  expect(await runAll(page)).toEqual([false, true, true, true, true, true]);
});
