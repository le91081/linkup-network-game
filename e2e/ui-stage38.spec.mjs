// 第 38 階段：線路被灌滿了（6-22，流量型的 DoS）—— 專線的 input rate 貼著上限、iperf3 -R 只剩幾十 Mbps、
// 主機的 dmesg / sysctl（SYN cookie）、R1 用 BGP 發布帶 65535:666 的 /32 請業者丟掉（RTBH）之後恢復。兩種螢幕大小都跑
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

test('6-22：專線被 UDP 洪水灌滿，請業者黑洞被打的位址；API 伺服器打開 SYN cookie，六個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l205');
  await expect(page.locator('#topbar')).toContainText('6-22');
  expect(await runAll(page)).toEqual([false, false, false, false, false, false]);
  // 專線進來的方向是滿的
  await page.evaluate(() => window.linkup.tick(30));
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'enable', 'show interfaces GigabitEthernet0/0/0');
  await expect(out(page)).toContainText('rxload 255/255');
  await expect(out(page)).toContainText(/5 minute input rate 10\d{8} bits\/sec/);
  expect(await scan(page, '#panel', 'Cisco CLI（show interfaces，被灌滿的專線）')).toEqual([]);
  // 辦公室的電腦：下載只剩幾十 Mbps
  await pick(page, 'pc', '終端機');
  await typeCmd(page, 'iperf3 -c 93.184.216.50 -R');
  await expect(out(page)).toContainText('Reverse mode, remote host 93.184.216.50 is sending', { timeout: 20000 });
  await expect(out(page)).toContainText(/ \d{1,2}\.\d{1,2} Mbits\/sec/);
  await expect(out(page)).toContainText('整條線被洪水流量灌滿了');
  // API 伺服器：SYN flood，SYN cookie 是關著的
  await pick(page, 'api', '終端機');
  await typeCmd(page, 'dmesg');
  await expect(out(page)).toContainText('dmesg: read kernel buffer failed: Operation not permitted');
  await typeCmd(page, 'sudo dmesg', 'sysctl net.ipv4.tcp_syncookies', 'nstat');
  await expect(out(page)).toContainText('TCP: request_sock_TCP: Possible SYN flooding on port 0.0.0.0:443. Dropping request.');
  await expect(out(page)).toContainText('net.ipv4.tcp_syncookies = 0');
  await expect(out(page)).toContainText(/TcpExtListenDrops +450000/);
  await typeCmd(page, 'sysctl -w net.ipv4.tcp_syncookies=1');
  await expect(out(page)).toContainText('permission denied on key "net.ipv4.tcp_syncookies"');
  await typeCmd(page, 'sudo sysctl -w net.ipv4.tcp_syncookies=1', 'nstat');
  await expect(out(page)).toContainText('net.ipv4.tcp_syncookies = 1');
  await expect(out(page)).toContainText(/TcpExtSyncookiesSent +450000/);
  expect(await scan(page, '#panel', '主機的終端機（sysctl、dmesg、nstat）')).toEqual([]);
  expect(await runAll(page)).toEqual([false, false, false, true, false, false]);
  // R1：把被打的位址指到 Null0，帶著黑洞的 community 發布給業者
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'configure terminal', 'ip route 192.0.2.10 255.255.255.255 Null0 tag 666', 'route-map RTBH permit 10');
  await expect(prompt(page)).toHaveText('R1(config-route-map)#');
  await typeCmd(page, 'match tag 666', 'set community 65535:666', 'exit', 'router bgp 65010', 'redistribute static route-map RTBH', 'end');
  await page.evaluate(() => window.linkup.settleNow());
  // 少了 send-community：業者收到 /32，但上面沒有 community
  expect(await page.evaluate(() => window.linkup.level.objectives[1].test(window.linkup.state))).toContain('neighbor 203.0.113.1 send-community');
  await typeCmd(page, 'configure terminal', 'router bgp 65010', 'neighbor 203.0.113.1 send-community', 'end');
  await page.evaluate(() => window.linkup.settleNow());
  await typeCmd(page, 'show ip bgp 192.0.2.10', 'show ip route 192.0.2.10');
  await expect(out(page)).toContainText('Community: 4294902426');
  await expect(out(page)).toContainText('Tag 666');
  await expect(out(page)).toContainText('directly connected, via Null0');
  expect(await scan(page, '#panel', 'Cisco CLI（RTBH 的路由）')).toEqual([]);
  // 專線空出來了；被打的位址從外面連不到
  await pick(page, 'pc', '終端機');
  await typeCmd(page, 'clear', 'iperf3 -c 93.184.216.50 -R');
  await expect(out(page)).toContainText(/9\d\d Mbits\/sec/, { timeout: 20000 });
  const why = await page.evaluate(() => { const app = window.linkup; return app.engine.runObjective(app.state, { type: 'tcp', from: 'inet', ip: '192.0.2.10', port: 443 }).reason; });
  expect(why).toContain('帶著黑洞的 community 65535:666（RTBH）');
  await page.evaluate(() => { window.linkup.settleNow(); window.linkup.state.answers = { acl: 'no', cost: 'no', cookie: 'state' }; });
  expect(await runAll(page)).toEqual([true, true, true, true, true, true]);
});
