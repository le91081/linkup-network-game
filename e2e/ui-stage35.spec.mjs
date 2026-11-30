// 第 35 階段：兩個機櫃要同一個網段（21-4，VXLAN）—— interface nve1 的幾層模式、show nve peers 說出對端為什麼沒起來、
// 封包追蹤與封包檢視標出外層、underlay 的 MTU 少 50 時大封包被丟。兩種螢幕大小都跑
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
const prompt = (page) => page.locator('#panel .prompt');

test('21-4：照 Leaf-1 把 Leaf-2 的 VXLAN 設起來、發布 loopback、fabric 開大 MTU，八個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l202');
  expect(await runAll(page)).toEqual([false, false, false, false, false, false, false, false]);
  // Leaf-1 已經設好，但對面還不是 VTEP
  await pick(page, 'l1', 'CLI');
  await typeCmd(page, 'enable', 'show nve peers', 'show vxlan', 'show nve interface');
  await expect(out(page)).toContainText('Leaf-2 不是 VTEP（上面沒有 interface nve1）');
  await expect(out(page)).toContainText(/50 +10050/);
  await expect(out(page)).toContainText('Interface: nve1, State: Up, encapsulation: VXLAN');
  expect(await scan(page, '#panel', 'Nexus 的 CLI（show nve）')).toEqual([]);
  // Leaf-2：照著做一遍，三層模式的提示字元
  await pick(page, 'l2', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'vlan 50', 'vn-segment 10050');
  await expect(out(page)).toContainText('先啟用 feature vn-segment-vlan-based');
  await typeCmd(page, 'feature nv overlay', 'feature vn-segment-vlan-based', 'vlan 50', 'vn-segment 10050', 'exit', 'interface nve1');
  await expect(prompt(page)).toHaveText('Leaf-2(config-if-nve)#');
  await typeCmd(page, 'no shutdown', 'source-interface loopback0', 'member vni 10050');
  await expect(prompt(page)).toHaveText('Leaf-2(config-if-nve-vni)#');
  await typeCmd(page, 'ingress-replication protocol static');
  await expect(prompt(page)).toHaveText('Leaf-2(config-if-nve-vni-ingr-rep)#');
  await typeCmd(page, 'peer-ip 10.255.1.1', 'end', 'show nve peers', 'show nve vni', 'show running-config | section nve');
  await expect(out(page)).toContainText(/nve1 +10\.255\.1\.1 +Up +DP/);
  await expect(out(page)).toContainText(/nve1 +10050 +UnicastStatic +Up +DP +L2 \[50\]/);
  await expect(out(page)).toContainText('peer-ip 10.255.1.1');
  expect(await scan(page, '#panel', 'Nexus 的 CLI（interface nve1）')).toEqual([]);
  // Leaf-1 還是看不到 Leaf-2：它的 loopback 沒有發布
  await pick(page, 'l1', 'CLI');
  await typeCmd(page, 'show nve peers');
  await expect(out(page)).toContainText('underlay 到不了 10.255.1.2');
  await pick(page, 'l2', 'CLI');
  await typeCmd(page, 'configure terminal', 'router bgp 65102', 'address-family ipv4 unicast', 'network 10.255.1.2/32', 'end');
  await page.evaluate(() => window.linkup.settleNow());
  expect(await runAll(page)).toEqual([true, true, true, false, false, false, false, false]);
  // DB-1 ping DB-2：封包追蹤與封包檢視都看得到外層
  await pick(page, 'db1', '終端機');
  await typeCmd(page, 'ping -c 2 10.50.0.12');
  await expect(out(page)).toContainText('2 received', { timeout: 20000 });
  const trace = page.locator('#console');
  await expect(trace).toContainText(/DB-1 → Leaf-1 → Spine-[12] → Leaf-2 → DB-2\s*\[VXLAN VNI 10050：10\.255\.1\.1 → 10\.255\.1\.2\]/);
  await trace.locator('.tl, div', { hasText: '[VXLAN VNI 10050：10.255.1.1 → 10.255.1.2]' }).last().getByText('封包', { exact: true }).click();
  const pop = page.locator('.popover.frame');
  await expect(pop).toContainText('VXLAN 的外層');
  await expect(pop).toContainText('10.255.1.1  →  10.255.1.2 · UDP 4789 · VNI 10050');
  await expect(pop).toContainText('10.50.0.11  →  10.50.0.12');
  expect(await scan(page, '.popover.frame', '封包檢視（VXLAN 的外層）')).toEqual([]);
  await page.evaluate(() => window.linkup.hud.closePopover());
  await expect(page.locator('.popover.frame')).toHaveCount(0);
  // 裝滿的封包：underlay 還是 1500
  await pick(page, 'db1', '終端機');
  await typeCmd(page, 'ping -M do -s 1472 -c 2 10.50.0.12');
  await expect(out(page)).toContainText('VXLAN 封裝之後多了 50', { timeout: 20000 });
  await pick(page, 'l1', 'CLI');
  await typeCmd(page, 'show mac address-table');
  await expect(out(page)).toContainText(/50 +[0-9a-f.]+ +DYNAMIC +nve1\(10\.255\.1\.2\)/);
  for (const [d, ports] of [['l1', '1/49-50'], ['l2', '1/49-50'], ['s1', '1/1-2'], ['s2', '1/1-2']]) {
    await pick(page, d, 'CLI');
    await typeCmd(page, 'enable', 'configure terminal', `interface ethernet ${ports}`, 'mtu 9216', 'end');
  }
  await page.evaluate(() => { window.linkup.settleNow(); window.linkup.state.answers = { outer: 'vtep', mtu: '1550' }; });
  expect(await runAll(page)).toEqual([true, true, true, true, true, true, true, true]);
});
