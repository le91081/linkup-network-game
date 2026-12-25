// 第 32 階段：維護一台 Spine（21-3）—— NX-OS 的維護模式、流量熱圖看流量走開、重開機、快照對照；沒有引流就重開機會被記下來。兩種螢幕大小都跑
import { test, expect, boot, scan, waitScene } from './helpers.mjs';

async function open(page, id) {
  await page.evaluate((id) => { const app = window.linkup; app.openLevel(app.levels.find((l) => l.id === id), { fresh: true }); app.settleNow(); }, id);
  await waitScene(page);
}
async function pick(page, id) {
  await page.evaluate((i) => window.linkup.select(i), id);
  await expect(page.locator('#panel .p-title h2')).toHaveText(await page.evaluate((i) => window.linkup.state.devices[i].name, id));
  await page.locator('#panel .tab', { hasText: 'CLI' }).first().click();
}
async function typeCmd(page, ...cmds) {
  const input = page.locator('#panel .term-input');
  for (const cmd of cmds) { await input.click(); await input.fill(cmd); await input.press('Enter'); }
}
const runAll = async (page) => page.evaluate(async () => {
  const app = window.linkup, sim = app.engine;
  return app.level.objectives.map((o) => (o.type === 'check' ? o.test(app.state) === true : sim.runObjective(app.state, o).pass));
});
const via = (page) => page.evaluate(() => window.linkup.state.flows.map((f) => (f.rt.mbps >= 1900 ? f.rt.via.filter((x) => x[0] === 's').join('+') : 'X')).join(','));
const cuts = (page) => page.evaluate(() => (window.linkup.state.dyn.outages || []).map((o) => o.id + ':' + o.how).join(' '));
const forward = (page) => page.evaluate(() => { const app = window.linkup; app.settleNow(); app.settleNow(); });
/** 流量熱圖上標著某個數字的線：n = 0 是一條都沒有，其他是至少 n 條（畫面窄的時候，擠在一起的標籤只留一個） */
async function heat(page, text, n) {
  await page.evaluate(() => window.linkup.toggle2d(true));
  const btn = page.locator('#topo2d .t2-tools button', { hasText: '流量熱圖' });
  if (!(await btn.evaluate((b) => b.classList.contains('on')))) await btn.click();
  const hit = page.locator('#topo2d .t2-heat').filter({ hasText: text });
  if (n === 0) { await expect(page.locator('#topo2d .t2-heat').first()).toBeAttached(); await expect(hit).toHaveCount(0); }
  else await expect.poll(() => hit.count()).toBeGreaterThanOrEqual(n);
  await page.evaluate(() => window.linkup.toggle2d(false));
}

test('21-3：維護模式把流量引走、存檔後重開機、回來檢查過再放流量，五個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l199');
  expect(await runAll(page)).toEqual([false, false, false, false, false]);
  expect(await via(page)).toBe('s1,s2,s2,s1');
  await heat(page, '4.0 Gbps · 4%', 3); // 兩台 Leaf 往兩台 Spine 的四條線各一半
  // Spine-2 進維護模式
  await pick(page, 's2');
  await typeCmd(page, 'enable', 'show system mode', 'configure terminal', 'system mode maintenance');
  const out = page.locator('#panel .term-out');
  await expect(out).toContainText('System Mode: Normal');
  await expect(out).toContainText('Do you want to continue (y/n)? [no]');
  await typeCmd(page, 'y');
  await expect(out).toContainText('Applying :   isolate');
  await expect(out).toContainText('Maintenance mode operation successful.');
  await expect(page.locator('#panel .prompt')).toHaveText('Spine-2(maint-mode)(config)#');
  await typeCmd(page, 'end', 'show system mode', 'show maintenance profile', 'show snapshots');
  await expect(out).toContainText('System Mode: Maintenance');
  await expect(out).toContainText('[Maintenance Mode]');
  await expect(out).toContainText(/before_maintenance +\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4} +system-internal-snapshot/);
  expect(await scan(page, '#panel', 'Nexus 的 CLI（維護模式）')).toEqual([]);
  // 流量全部改走 Spine-1，沒有連線被切斷
  expect(await via(page)).toBe('s1,s1,s1,s1');
  expect(await cuts(page)).toBe('');
  await heat(page, '8.0 Gbps · 8%', 1);
  await heat(page, '4.0 Gbps · 4%', 0);
  await pick(page, 'l1');
  await typeCmd(page, 'enable', 'show ip bgp summary', 'show ip route 10.1.2.0');
  await expect(page.locator('#panel .term-out')).toContainText(/10\.0\.2\.0 +4 +65000 .* 0\s/);
  await expect(page.locator('#panel .term-out')).toContainText('* 10.0.1.0, from 10.0.1.0');
  await expect(page.locator('#panel .term-out')).not.toContainText('* 10.0.2.0, from 10.0.2.0');
  // 存檔、重開機：沒有流量經過，不會提醒有連線被切斷
  await pick(page, 's2');
  await typeCmd(page, 'copy running-config startup-config', 'reload', 'y');
  await expect(page.locator('#panel .term-out')).toContainText('設備重新開機中');
  await expect(page.locator('#panel .term-out')).not.toContainText('被切斷');
  expect(await runAll(page)).toEqual([false, false, true, false, false]);
  await forward(page);
  expect(await cuts(page)).toBe('');
  // 開機回來還在維護模式：檢查、放流量、存檔
  await pick(page, 's2');
  await typeCmd(page, 'enable', 'show system mode', 'show ip bgp summary');
  await expect(page.locator('#panel .prompt')).toHaveText('Spine-2(maint-mode)#');
  await expect(page.locator('#panel .term-out')).toContainText('System Mode: Maintenance');
  expect(await via(page)).toBe('s1,s1,s1,s1');
  await typeCmd(page, 'configure terminal', 'no system mode maintenance', 'y', 'end', 'copy running-config startup-config', 'show snapshots compare before_maintenance after_maintenance');
  await expect(page.locator('#panel .term-out')).toContainText('The after_maintenance snapshot will be generated in 120 seconds');
  await expect(page.locator('#panel .term-out')).toContainText('% Snapshot after_maintenance not found');
  await expect(page.locator('#panel .prompt')).toHaveText('Spine-2#');
  await forward(page);
  await typeCmd(page, 'show snapshots compare before_maintenance after_maintenance summary');
  await expect(page.locator('#panel .term-out')).toContainText(/# of eth interfaces up +2 +2/);
  await expect(page.locator('#panel .term-out')).toContainText('兩張快照一樣');
  expect(await scan(page, '#panel', 'Nexus 的 CLI（快照對照）')).toEqual([]);
  expect(await via(page)).toBe('s1,s2,s2,s1');
  await heat(page, '4.0 Gbps · 4%', 3);
  await page.evaluate(() => { window.linkup.state.answers = { nbr: 'est0', boot: 'normal' }; });
  expect(await runAll(page)).toEqual([true, true, true, true, true]);
});

test('21-3：沒有引流就重開機，CLI 與任務面板都說出哪兩條連線被切斷', async ({ page }) => {
  await boot(page);
  await open(page, 'l199');
  await pick(page, 's2');
  await typeCmd(page, 'enable', 'reload', 'y');
  await expect(page.locator('#panel .term-out')).toContainText('重開機的那一刻還有 2 條流量正從這台經過，被切斷了：交易連線 Web-1 → DB-2、交易連線 Web-2 → DB-1');
  expect(await cuts(page)).toBe('tx12:boot tx21:boot');
  await forward(page);
  expect(await runAll(page)).toEqual([false, true, false, false, true]);
  // 任務面板：點第三個目標，原因寫出是哪兩條
  await page.locator('#mission .obj').nth(2).click();
  await expect(page.locator('#mission .obj').nth(2)).toHaveClass(/\bfail\b/, { timeout: 20000 });
  await expect(page.locator('#mission .obj').nth(2).locator('.why')).toContainText('Spine-2 重新開機的那一刻，還有 2 條連線正走那條路，被切斷了：交易連線 Web-1 → DB-2、交易連線 Web-2 → DB-1');
  expect(await scan(page, '#mission', '任務面板（連線被切斷）')).toEqual([]);
  // 按電源鈕關機也一樣
  await open(page, 'l199');
  await page.evaluate(() => window.linkup.togglePower('s2', true));
  expect(await cuts(page)).toBe('tx12:off tx21:off');
});

test('21-3：「路由」分頁的維護模式卡片和 CLI 是同一份設定；還有流量經過時會提醒', async ({ page }) => {
  await boot(page);
  await open(page, 'l199');
  await page.evaluate((i) => window.linkup.select(i), 's2');
  await page.locator('#panel .tab', { hasText: '路由' }).first().click();
  const card = page.locator('#panel .card.gir');
  await expect(card).toContainText('Normal');
  await expect(card).toContainText('現在還有 2 條流量經過這台：交易連線 Web-1 → DB-2、交易連線 Web-2 → DB-1。這時候重新開機，它們會被切斷');
  expect(await scan(page, '#panel', 'Nexus 的路由分頁（維護模式卡片）')).toEqual([]);
  await card.locator('button', { hasText: '進入維護模式' }).click();
  await expect(page.locator('#panel .card.gir')).toContainText('Maintenance');
  await expect(page.locator('#panel .card.gir')).toContainText('現在沒有流量經過這台');
  expect(await page.evaluate(() => { const d = window.linkup.state.devices.s2; return [d.mmode, d.bgp.isolate, !!d.snapshots.before_maintenance].join(); })).toBe('true,true,true');
  expect(await via(page)).toBe('s1,s1,s1,s1');
  expect(await cuts(page)).toBe('');
  expect(await scan(page, '#panel', 'Nexus 的路由分頁（維護模式中）')).toEqual([]);
  // CLI 看到的是同一件事
  await page.locator('#panel .tab', { hasText: 'CLI' }).first().click();
  await expect(page.locator('#panel .prompt')).toHaveText(/^Spine-2\(maint-mode\)[>#]$/);
  await typeCmd(page, 'enable', 'show system mode', 'show running-config | section bgp');
  await expect(page.locator('#panel .term-out')).toContainText('System Mode: Maintenance');
  await expect(page.locator('#panel .term-out')).toContainText('  isolate');
  // Leaf：自己的網段還在發布，所以進了維護模式還是有流量經過（後面的伺服器只有這一條路）
  await page.evaluate((i) => window.linkup.select(i), 'l2');
  await page.locator('#panel .tab', { hasText: '路由' }).first().click();
  await page.locator('#panel .card.gir button', { hasText: '進入維護模式' }).click();
  await expect(page.locator('#panel .card.gir')).toContainText('現在還有 4 條流量經過這台');
  await expect(page.locator('#panel .card.gir')).toContainText('別台沒有其他的路可以走');
  expect(await cuts(page)).toBe('');
  await page.locator('#panel .card.gir button', { hasText: '離開維護模式' }).click();
  await expect(page.locator('#panel .card.gir')).toContainText('Normal');
  expect(await page.evaluate(() => { const d = window.linkup.state.devices.l2; return [!!d.mmode, !!d.bgp.isolate, d.snapDue.name].join(); })).toBe('false,false,after_maintenance');
});
