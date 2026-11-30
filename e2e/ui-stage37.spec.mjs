// 第 37 階段：兩個團隊共用一個叢集（22-8，VRF 與 L3VNI）—— 閘道介面放錯 VRF、L3VNI 沒有掛到 nve1、共用儲存的 VRF 沒有匯入租戶的
// route-target（去得了、回不來）；vrf context 與 nve 的模式、show nve vni / vrf、show ip route vrf 的 VXLAN 欄位、封包檢視的外層。兩種螢幕大小都跑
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
  return app.level.objectives.map((o) => (o.type === 'ask' ? (app.state.answers || {})[o.id] === o.answer : o.type === 'check' ? o.test(app.state) === true : sim.runObjective(app.state, o).pass));
});
const out = (page) => page.locator('#panel .term-out');
const prompt = (page) => page.locator('#panel .prompt');

test('22-8：Vlan22 搬回 TENANT-B、補上 L3VNI、共用儲存匯入兩個租戶的 route-target，八個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l204');
  await expect(page.locator('#topbar')).toContainText('22-8');
  expect(await runAll(page)).toEqual([false, false, false, false, false, false, false, false]);
  // 開場：B-GPU-2 連得到 A 團隊的節點，走的是 TENANT-A 的 L3VNI
  await pick(page, 'b2', '終端機');
  await typeCmd(page, 'ping -c 2 10.1.1.10');
  await expect(out(page)).toContainText('2 received', { timeout: 20000 });
  const trace = page.locator('#console');
  await expect(trace).toContainText('VXLAN 路由：VRF TENANT-A 往 10.1.1.10 的路是 Leaf-1（VTEP 10.255.1.1）用 BGP EVPN 發布的');
  await expect(trace).toContainText('Leaf-1 拆開 VXLAN：VNI 50001 是 VRF TENANT-A 的 L3VNI');
  // 封包檢視：Spine 上看到的是 VTEP 之間的 UDP 4789
  await trace.locator('.tl, div', { hasText: /查路由 → 下一站 10\.0\.\d\.1：Spine-[12] → Leaf-1/ }).last().getByText('封包', { exact: true }).click();
  const pop = page.locator('.popover.frame');
  await expect(pop).toContainText('UDP 4789 + VXLAN');
  await expect(pop).toContainText('10.255.1.2  →  10.255.1.1');
  await expect(pop).toContainText('VNI 50001 · 裡面：10.2.2.10  →  10.1.1.10');
  expect(await scan(page, '.popover.frame', '封包檢視（L3VNI 的外層）')).toEqual([]);
  await page.evaluate(() => window.linkup.hud.closePopover());
  await expect(page.locator('.popover.frame')).toHaveCount(0);
  // Leaf-2：Vlan22 在 TENANT-A 底下；TENANT-B 的 L3VNI 沒有掛到 nve1
  await pick(page, 'l2', 'CLI');
  await typeCmd(page, 'enable', 'show vrf', 'show nve vni', 'show nve vrf');
  await expect(out(page)).toContainText(/TENANT-A +auto +ipv4 +Vlan2501\s+Vlan12\s+Vlan22/);
  await expect(out(page)).toContainText(/nve1 +50001 +n\/a +Up +CP +L3 \[TENANT-A\]/);
  await expect(out(page)).toContainText('VRF TENANT-B 的 VNI 50002 還沒有掛到 nve1');
  expect(await scan(page, '#panel', 'Nexus 的 CLI（show vrf、show nve vrf）')).toEqual([]);
  await typeCmd(page, 'configure terminal', 'interface vlan 22', 'vrf member TENANT-B');
  await expect(out(page)).toContainText('Warning: Deleted all L3 config on interface Vlan22');
  await typeCmd(page, 'ip address 10.2.2.1/24', 'interface nve1');
  await expect(prompt(page)).toHaveText('Leaf-2(config-if-nve)#');
  await typeCmd(page, 'member vni 50002 associate-vrf');
  await expect(prompt(page)).toHaveText('Leaf-2(config-if-nve)#');
  await typeCmd(page, 'end');
  await page.evaluate(() => window.linkup.settleNow());
  await typeCmd(page, 'show nve vni', 'show ip route vrf TENANT-B');
  await expect(out(page)).toContainText(/nve1 +50002 +n\/a +Up +CP +L3 \[TENANT-B\]/);
  await expect(out(page)).toContainText(/B +10\.2\.1\.0\/24 \[20\/0\] via 10\.255\.1\.1, \d\d:\d\d:\d\d, segid: 50002 tunnelid: 0xaff0101 encap: VXLAN/);
  await expect(out(page)).toContainText(/B +10\.9\.0\.0\/24 \[20\/0\] via 10\.255\.1\.3, \d\d:\d\d:\d\d, segid: 50999 \(Asymmetric\)/);
  expect(await scan(page, '#panel', 'Nexus 的 CLI（show ip route vrf）')).toEqual([]);
  expect(await runAll(page)).toEqual([false, true, true, false, false, true, false, false]);
  // 共用儲存：封包到得了，回不來
  await pick(page, 'a1', '終端機');
  await typeCmd(page, 'ping -c 2 10.9.0.10');
  await expect(out(page)).toContainText('回程失敗：Leaf-3 的 VRF SHARED 裡沒有往 10.1.1.10 的路由', { timeout: 20000 });
  await pick(page, 'l3', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'vrf context SHARED');
  await expect(prompt(page)).toHaveText('Leaf-3(config-vrf)#');
  await typeCmd(page, 'address-family ipv4 unicast');
  await expect(prompt(page)).toHaveText('Leaf-3(config-vrf-af-ipv4)#');
  await typeCmd(page, 'route-target import 65000:50001 evpn', 'route-target import 65000:50002 evpn', 'end');
  await page.evaluate(() => window.linkup.settleNow());
  await typeCmd(page, 'show ip route vrf SHARED', 'show bgp l2vpn evpn');
  await expect(out(page)).toContainText(/B +10\.2\.2\.0\/24 \[20\/0\] via 10\.255\.1\.2, \d\d:\d\d:\d\d, segid: 50002 \(Asymmetric\)/);
  await expect(out(page)).toContainText(/Route Distinguisher: 10\.255\.1\.3:\d+ {4}\(L3VNI 50999\)/);
  await expect(out(page)).toContainText('*>l[5]:[0]:[0]:[24]:[10.9.0.0]/224');
  expect(await scan(page, '#panel', 'Nexus 的 CLI（show bgp l2vpn evpn 的 Type-5）')).toEqual([]);
  // A 掛得到儲存（去程用 SHARED 的 VNI），還是連不到 B
  await pick(page, 'a1', '終端機');
  await typeCmd(page, 'ping -c 2 10.9.0.10');
  await expect(trace).toContainText('VNI 寫 50999（Leaf-3 的 VRF SHARED 的 L3VNI：和自己這個 VRF 的不一樣', { timeout: 20000 });
  await expect(out(page)).toContainText('2 received', { timeout: 20000 });
  await typeCmd(page, 'ping -c 2 10.2.1.10');
  await expect(out(page)).toContainText('10.2.1.0/24 在同一台的 VRF TENANT-B 裡', { timeout: 20000 });
  await page.evaluate(() => { window.linkup.settleNow(); window.linkup.state.answers = { why: 'svi', vni: '50999', leak: 'table' }; });
  expect(await runAll(page)).toEqual([true, true, true, true, true, true, true, true]);
});
