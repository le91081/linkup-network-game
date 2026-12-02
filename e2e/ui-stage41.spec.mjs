// 第 41 階段：EIGRP 的 stub、named mode、Active / stuck in active（13-14）；EIGRP for IPv6 與 RIPng（9-12）。兩種螢幕大小都跑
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

test('13-14：分公司停電、線又斷，Hub-1 卡在 Active；三台分公司設成 stub（圖形介面與 named mode 的 CLI），五個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l207');
  await expect(page.locator('#topbar')).toContainText('13-14');
  expect(await runAll(page)).toEqual([true, true, true, false, false]);
  // Hub-1：named mode 的 running-config 與 wide metric
  await pick(page, 'hub1', 'CLI');
  await typeCmd(page, 'enable', 'show running-config | section router eigrp');
  await expect(out(page)).toContainText('address-family ipv4 unicast autonomous-system 100');
  await expect(out(page)).toContainText('exit-af-topology');
  await typeCmd(page, 'show ip eigrp topology 10.9.0.0/24');
  await expect(out(page)).toContainText('FD is 1966080, RIB is 15360');
  await expect(out(page)).toContainText('Total delay is 20000000 picoseconds');
  await expect(out(page)).toContainText('不符合可行條件');
  expect(await scan(page, '#panel', 'Hub-1 的 CLI（named mode、wide metric）')).toEqual([]);
  // 路由分頁的 EIGRP 卡片：named mode 的說明
  await pick(page, 'hub1', '路由');
  await expect(panel(page)).toContainText('EIGRP · WAN · AS 100');
  await expect(panel(page)).toContainText('wide metric');
  // BR-1：在圖形介面設成 stub connected static
  await pick(page, 'br1', '路由');
  const stub = page.locator('#panel .field', { hasText: 'stub（末端路由器）' }).locator('select');
  await stub.selectOption('conn,sum');
  expect(await runAll(page)).toEqual([true, false, true, false, false]); // POS 網段（靠 redistribute static）不見了
  await stub.selectOption('conn,static');
  expect(await page.evaluate(() => window.linkup.state.devices.br1.eigrp.stub)).toEqual({ conn: true, static: true });
  expect(await scan(page, '#panel', 'BR-1 的路由分頁（stub）')).toEqual([]);
  // BR-3：圖形介面；BR-2：named mode 的 CLI
  await pick(page, 'br3', '路由');
  await page.locator('#panel .field', { hasText: 'stub（末端路由器）' }).locator('select').selectOption('conn,sum');
  await pick(page, 'br2', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'router eigrp BRANCH', 'address-family ipv4 unicast autonomous-system 100', 'eigrp stub', 'end', 'write memory');
  await pick(page, 'hub1', 'CLI');
  await typeCmd(page, 'show ip eigrp neighbors detail');
  await expect(out(page)).toContainText('Stub Peer Advertising (CONNECTED STATIC ) Routes');
  await expect(out(page).locator('text=Suppressing queries')).toHaveCount(3);
  expect(await runAll(page)).toEqual([true, true, true, true, true]);
});

test('13-14：故障演練當下看得到 Active 與 Remaining replies，3 分鐘後 %DUAL-3-SIA', async ({ page }) => {
  await boot(page);
  await open(page, 'l207');
  await page.evaluate(() => {
    const app = window.linkup, s = app.state, sim = app.engine;
    s.down = { br3: true }; sim.recompute(s); s.clock += 10; sim.recompute(s);
    const c = s.cables.find((x) => [x.a.dev, x.b.dev].sort().join() === 'dc,hub1');
    s.cut = { [c.id]: true }; sim.recompute(s); s.clock += 30; sim.recompute(s);
  });
  await pick(page, 'hub1', '路由');
  await expect(panel(page)).toContainText('Active（在等鄰居回覆 Query');
  await expect(panel(page)).toContainText('10.9.0.0/24 等 BR-3');
  await pick(page, 'hub1', 'CLI');
  await typeCmd(page, 'enable', 'show ip eigrp topology active');
  await expect(out(page)).toContainText('A 10.9.0.0/24, 0 successors, FD is Inaccessible');
  await expect(out(page)).toContainText('Remaining replies:');
  await page.evaluate(() => { const app = window.linkup; app.state.clock += 160; app.engine.recompute(app.state); });
  await typeCmd(page, 'show logging | include DUAL');
  await expect(out(page)).toContainText('%DUAL-3-SIA: Route 10.9.0.0/24 stuck-in-active state in IP-EIGRP(0) 100.  Cleaning up');
  await expect(out(page)).toContainText('is down: stuck in active');
});

test('9-12：純 IPv6 的 BLD-RT 選不出 Router ID；EIGRP for IPv6 的卡片、RIPng 與重分配，三個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l208');
  await expect(page.locator('#topbar')).toContainText('9-12');
  expect(await runAll(page)).toEqual([false, false, false]);
  // BLD-RT：路由分頁的 EIGRP for IPv6 卡片說明 Router ID 的問題，在這裡填好
  await pick(page, 'bld', '路由');
  await expect(panel(page)).toContainText('EIGRP for IPv6 · CAMPUS · AS 10');
  await expect(panel(page)).toContainText('選不出 Router ID');
  expect(await scan(page, '#panel', 'BLD-RT 的路由分頁（EIGRP for IPv6）')).toEqual([]);
  const card = page.locator('#panel .card', { hasText: 'EIGRP for IPv6' });
  const rid = card.locator('.field', { hasText: 'Router ID' }).locator('input');
  await rid.fill('10.255.0.20');
  await rid.press('Enter');
  await expect(card).toContainText('目前的 Router ID');
  await expect(card).toContainText('fe80::');
  expect(await runAll(page)).toEqual([true, false, false]);
  // FAC-GW：RIPng 學到工廠的網段，重分配進 EIGRP；往工廠只送預設路由
  await pick(page, 'facgw', 'CLI');
  await typeCmd(page, 'enable', 'show ipv6 route rip');
  await expect(out(page)).toContainText('R   2001:DB8:30::/64 [120/2]');
  await typeCmd(page, 'configure terminal', 'ipv6 router eigrp 10', 'redistribute rip FACTORY metric 100000 100 255 1 1500', 'exit', 'interface Gi0/0/1', 'ipv6 rip FACTORY default-information originate', 'end');
  await pick(page, 'core', 'CLI');
  await typeCmd(page, 'enable', 'show ipv6 route eigrp');
  await expect(out(page)).toContainText('EX  2001:DB8:30::/64 [170/568320]');
  await pick(page, 'facrt', 'CLI');
  await typeCmd(page, 'enable', 'show ipv6 rip database');
  await expect(out(page)).toContainText('::/0, metric 2, installed');
  expect(await scan(page, '#panel', 'FAC-RT 的 CLI（RIPng）')).toEqual([]);
  expect(await runAll(page)).toEqual([true, true, true]);
});
