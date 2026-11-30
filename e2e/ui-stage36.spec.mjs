// 第 36 階段：閘道跟著虛擬機走（21-5，BGP EVPN 與 anycast gateway）—— 開場封包繞到 Leaf-1、Leaf-3 的鄰居是 Established 但路由是 0
// （route-target 對不上）、evpn → vni 的模式、show bgp l2vpn evpn、三台 Leaf 設成 anycast gateway 之後封包就地轉送。兩種螢幕大小都跑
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
const GW = ['fabric forwarding anycast-gateway-mac 0000.2222.3333', 'interface vlan 10', 'no shutdown', 'ip address 10.10.0.1/24', 'fabric forwarding mode anycast-gateway',
  'interface vlan 20', 'no shutdown', 'ip address 10.20.0.1/24', 'fabric forwarding mode anycast-gateway', 'end'];

test('21-5：Leaf-3 的 route-target 改對、三台 Leaf 設成 anycast gateway，八個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l203');
  await expect(page.locator('#topbar')).toContainText('21-5');
  expect(await runAll(page)).toEqual([false, false, false, false, false, false, false, false]);
  // 開場：Web-VM 到同一台 Leaf 底下的 DB-1，封包繞到 Leaf-1
  await pick(page, 'web', '終端機');
  await typeCmd(page, 'ping -c 2 10.20.0.11');
  await expect(out(page)).toContainText('2 received', { timeout: 20000 });
  const trace = page.locator('#console');
  await expect(trace).toContainText(/Web-VM → Leaf-2 → Spine-[12] → Leaf-1\s*\[VXLAN VNI 10010：10\.255\.1\.2 → 10\.255\.1\.1\]/);
  await expect(trace).toContainText(/Leaf-1 → Spine-[12] → Leaf-2 → DB-1\s*\[VXLAN VNI 10020：10\.255\.1\.1 → 10\.255\.1\.2\]/);
  await expect(trace).not.toContainText('unknown unicast');
  // Leaf-3：鄰居關係建立了，路由一筆都沒有
  await pick(page, 'l3', 'CLI');
  await typeCmd(page, 'enable', 'show bgp l2vpn evpn summary', 'show nve peers');
  await expect(out(page)).toContainText('BGP summary information for VRF default, address family L2VPN EVPN');
  await expect(out(page)).toContainText('鄰居關係是 Established，但沒有留下任何路由');
  await expect(out(page)).toContainText('route-target 對不上：Leaf-1 匯出的是 65000:10010，Leaf-3 的 VNI 10010 匯入的是 65103:10010');
  expect(await scan(page, '#panel', 'Nexus 的 CLI（show bgp l2vpn evpn summary）')).toEqual([]);
  await typeCmd(page, 'configure terminal', 'evpn');
  await expect(prompt(page)).toHaveText('Leaf-3(config-evpn)#');
  await typeCmd(page, 'vni 10010 l2');
  await expect(prompt(page)).toHaveText('Leaf-3(config-evpn-evi)#');
  await typeCmd(page, 'route-target both 65000:10010', 'vni 10020 l2', 'route-target both 65000:10020', 'end');
  await page.evaluate(() => window.linkup.settleNow());
  await typeCmd(page, 'show nve peers', 'show bgp l2vpn evpn');
  await expect(out(page)).toContainText(/nve1 +10\.255\.1\.1 +Up +CP/);
  await expect(out(page)).toContainText(/nve1 +10\.255\.1\.2 +Up +CP/);
  await expect(out(page)).toContainText('Route Distinguisher: 10.255.1.3:32777    (L2VNI 10010)');
  await expect(out(page)).toContainText('*>e[3]:[0]:[32]:[10.255.1.1]/88');
  expect(await scan(page, '#panel', 'Nexus 的 CLI（show bgp l2vpn evpn）')).toEqual([]);
  expect(await runAll(page)).toEqual([false, true, true, false, false, true, false, false]);
  // anycast gateway：沒有全域的虛擬 MAC 之前不能設
  await pick(page, 'l1', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'interface vlan 10', 'fabric forwarding mode anycast-gateway');
  await expect(out(page)).toContainText('先在全域設定 anycast gateway 的 MAC');
  await typeCmd(page, ...GW);
  for (const d of ['l2', 'l3']) {
    await pick(page, d, 'CLI');
    await typeCmd(page, 'enable', 'configure terminal', ...GW);
  }
  await page.evaluate(() => window.linkup.settleNow());
  await typeCmd(page, 'show running-config | section anycast');
  await expect(out(page)).toContainText('fabric forwarding anycast-gateway-mac 0000.2222.3333');
  await expect(out(page)).toContainText('fabric forwarding mode anycast-gateway');
  // Web-VM 到 DB-1：在 Leaf-2 就轉好了，閘道的 MAC 是共用的那一個
  await pick(page, 'web', '終端機');
  await typeCmd(page, 'ping -c 2 10.20.0.11');
  await expect(trace).toContainText('10.10.0.1 的 MAC 位址是 00:00:22:22:33:33', { timeout: 20000 });
  await expect(trace).not.toContainText('Spine');
  await typeCmd(page, 'ip neigh');
  await expect(out(page)).toContainText('10.10.0.1 dev eth0 lladdr 00:00:22:22:33:33');
  await pick(page, 'l2', 'CLI');
  await typeCmd(page, 'show l2route evpn mac all', 'show l2route evpn mac-ip all', 'show nve vni');
  await expect(out(page)).toContainText(/10 +[0-9a-f.]+ +Local +Eth1\/1/);
  await expect(out(page)).toContainText(/10 +[0-9a-f.]+ +HMM +10\.10\.0\.12 +N\/A/);
  await expect(out(page)).toContainText(/nve1 +10010 +UnicastBGP +Up +CP +L2 \[10\]/);
  expect(await scan(page, '#panel', 'Nexus 的 CLI（show l2route evpn）')).toEqual([]);
  await page.evaluate(() => { window.linkup.settleNow(); window.linkup.state.answers = { tromb: 'l1', gwmac: 'any' }; });
  expect(await runAll(page)).toEqual([true, true, true, true, true, true, true, true]);
});
