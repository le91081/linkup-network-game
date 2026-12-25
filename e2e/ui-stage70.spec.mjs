// 逐關檢查（2026-12-25）：終端機的 nmcli device reapply、ip -6 route 的 pref、traceroute 的 !H；面板上只有 CLI 設得出來的東西（好幾個介面的政策、沒有政策的 RA Guard、route-map 的 NAT、追蹤路由、standby track shutdown）
import { test, expect, boot, scan, waitScene } from './helpers.mjs';

async function open(page, id, solve = true) {
  await page.evaluate(([id, solve]) => {
    const app = window.linkup;
    app.openLevel(app.levels.find((l) => l.id === id), { fresh: true });
    if (solve) { app.level.solve(app.state); app.changed(); }
    app.settleNow();
    app.paused = true;
  }, [id, solve]);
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
const out = (page) => page.locator('#panel .term-out');
const tick = (page, secs) => page.evaluate((n) => { for (let t = 0; t < n; t += 0.25) window.linkup.tick(0.25); }, secs);
const results = (page) => page.evaluate(() => {
  const app = window.linkup, sim = app.engine;
  sim.settle(app.state);
  return app.level.objectives.map((o) => (o.type === 'check' ? o.test(app.state) === true : sim.runObjective(app.state, o).pass));
});

test('nmcli device reapply：modify 之後不用重新啟用連線就套用到網卡；沒有做的動詞會說改用什麼', async ({ page }) => {
  await boot(page);
  await open(page, 'l162', false);
  await pick(page, 'web', '終端機');
  await typeCmd(page, 'sudo nmcli connection modify netplan-eth0 ipv4.method manual ipv4.addresses 10.0.20.15/24 ipv4.gateway 10.0.20.1', 'clear', 'nmcli device reapply eth0');
  await expect(out(page)).toContainText('Not authorized to reapply configuration to device');
  await typeCmd(page, 'clear', 'sudo nmcli device reapply eth0');
  await expect(out(page)).toContainText("Connection successfully reapplied to device 'eth0'.");
  expect(await page.evaluate(() => window.linkup.state.devices.web.ifaces[0].ip)).toBe('10.0.20.15');
  await typeCmd(page, 'clear', 'sudo nmcli connection down netplan-eth0', 'nmcli connection foo');
  await expect(out(page)).toContainText('這個模擬沒有 nmcli connection down');
  await expect(out(page)).toContainText("Error: argument 'foo' not understood.");
  expect(await scan(page, '#panel', 'nmcli device reapply')).toEqual([]);
});

test('冒牌的 RA：ip -6 route 看得到 pref high；連接埠上沒有政策的 ipv6 nd raguard，面板顯示預設政策', async ({ page }) => {
  await boot(page);
  await open(page, 'l87', false);
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'ip -6 route');
  await expect(out(page)).toContainText(/default via fe80::\S+ dev eth0 proto ra .*pref high/);
  await pick(page, 'sw', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'interface range Gi0/1 - 8', 'ipv6 nd raguard', 'end', 'show running-config interface Gi0/6');
  await expect(out(page)).toContainText('ipv6 nd raguard');
  await typeCmd(page, 'clear');
  await pick(page, 'sw', '連接埠');
  await page.locator('#panel .advbtn', { hasText: '進階：停用' }).nth(2).click({ timeout: 10_000 }); // 有接線的埠：Gi0/1、0/2、0/6、0/9
  const guard = page.locator('#panel .field', { hasText: 'RA Guard（IPv6）' }).locator('select');
  await expect(guard).toHaveValue('true');
  await expect(guard.locator('option:checked')).toHaveText('預設政策（device-role host）');
  expect(await scan(page, '#panel', '連接埠進階（RA Guard 預設政策）')).toEqual([]);
  expect(await page.evaluate(() => window.linkup.state.devices.sw.sw.ports['Gi0/6'].raGuard)).toBe(true);
  expect((await results(page)).every(Boolean)).toBe(true);
});

test('traceroute 的 !H：目的地在別的網段，說的是問不到閘道的 MAC', async ({ page }) => {
  await boot(page);
  await open(page, 'l38', false);
  await pick(page, 'br-pc', '終端機');
  await typeCmd(page, 'traceroute -n 10.1.0.10');
  await tick(page, 6);
  await expect(out(page)).toContainText('10.1.0.10 不在這台電腦的網段，要先交給閘道 10.2.0.254，可是問不到閘道的 MAC');
});

test('FortiGate：一條政策有好幾個介面（CLI 設的），政策卡片照樣列得出來', async ({ page }) => {
  await boot(page);
  await open(page, 'l54');
  await pick(page, 'hq', 'CLI');
  await typeCmd(page, 'config firewall policy', 'edit 20', 'set name branch', 'set srcintf "Taichung" "Kaohsiung"', 'set dstintf "Taichung" "Kaohsiung"', 'set srcaddr all', 'set dstaddr all', 'set service ALL', 'set schedule always', 'set action accept', 'next', 'end', 'show firewall policy 20');
  await expect(out(page)).toContainText('set srcintf "Taichung" "Kaohsiung"');
  await page.locator('#panel .tab', { hasText: '政策' }).first().click();
  const picked = await page.locator('#panel select').evaluateAll((es) => es.map((e) => (e.selectedOptions[0] || {}).textContent).filter((t) => /Taichung.*、.*Kaohsiung/.test(t)));
  expect(picked).toHaveLength(2);
  expect(picked.join()).not.toContain('不存在');
  expect(await scan(page, '#panel', '好幾個介面的政策')).toEqual([]);
});

test('追蹤路由：track … ip route … reachability 與 standby … track … shutdown，面板看得到也不會改壞', async ({ page }) => {
  await boot(page);
  await open(page, 'l64', false);
  await pick(page, 'gw-a', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'track 1 ip route 0.0.0.0 0.0.0.0 reachability', 'exit', 'interface Gi0/0/1', 'standby 1 track 1 shutdown', 'end', 'show track 1');
  await expect(out(page)).toContainText('IP route 0.0.0.0 0.0.0.0 reachability');
  await page.locator('#panel .tab', { hasText: '路由' }).first().click();
  await expect(page.locator('#panel .card', { hasText: '物件追蹤與 IP SLA' })).toContainText(/0\.0\.0\.0/);
  expect(await scan(page, '#panel', '追蹤路由的卡片')).toEqual([]);
  await page.locator('#panel .tab', { hasText: '介面' }).first().click();
  await expect(page.locator('#panel')).toContainText('Down 就整組停下來（shutdown）');
  await pick(page, 'gw-b', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'interface Gi0/0/1', 'standby 1 preempt', 'end');
  expect((await results(page)).every(Boolean)).toBe(true);
});

test('NAT 用 route-map 決定：介面卡片說明是哪一個 route-map，過得了關', async ({ page }) => {
  await boot(page);
  await open(page, 'l68');
  await pick(page, 'br', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'no ip nat inside source list NAT interface Gi0/0/0 overload', 'route-map NONAT permit 10', 'match ip address NAT', 'exit', 'ip nat inside source route-map NONAT interface Gi0/0/0 overload', 'end');
  await page.locator('#panel .tab', { hasText: '介面' }).first().click();
  await expect(page.locator('#panel')).toContainText('由 route-map「NONAT」決定');
  expect((await results(page)).every(Boolean)).toBe(true);
});
