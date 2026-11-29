// 第 29 階段：ECMP 的雜湊（22-4 八條大象流）與超額訂閱（21-2 機櫃塞滿之後）—— NX-OS 的 ip load-sharing、每個 QP 的 UDP 來源埠、動態負載平衡、兩台之間好幾條上行，兩種螢幕大小都跑
import { test, expect, boot, scan, waitScene } from './helpers.mjs';

async function open(page, id) {
  await page.evaluate((id) => { const app = window.linkup; app.openLevel(app.levels.find((l) => l.id === id), { fresh: true }); app.settleNow(); }, id);
  await waitScene(page);
}
async function pick(page, id) {
  await page.evaluate((i) => window.linkup.select(i), id);
  await expect(page.locator('#panel .p-title h2')).toHaveText(await page.evaluate((i) => window.linkup.state.devices[i].name, id));
}
const tab = (page, name) => page.locator('#panel .tab', { hasText: name }).first().click();
async function typeCmd(page, ...cmds) {
  const input = page.locator('#panel .term-input');
  for (const cmd of cmds) { await input.click(); await input.fill(cmd); await input.press('Enter'); }
}
const runAll = async (page) => page.evaluate(async () => {
  const app = window.linkup, sim = app.engine;
  sim.settle(app.state);
  return app.level.objectives.map((o) => (o.type === 'check' ? o.test(app.state) === true : sim.runObjective(app.state, o).pass));
});
/** Leaf-1 的四條上行各有幾條流（從引擎目前的結果算） */
const uplinks = (page) => page.evaluate(() => ['Eth1/49', 'Eth1/50', 'Eth1/51', 'Eth1/52'].map((p) => window.linkup.state.rt.roce.subs.filter((x) => x.links.some((l) => l.from === 'l1' && l.fromPort === p)).length).join('-'));

test('22-4：熱圖看得出只用了兩條上行；改雜湊、加 QP 之後四條都用到，五個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l195');
  expect(await runAll(page)).toEqual([false, false, false, false, false]);
  expect(await uplinks(page)).toBe('4-4-0-0');
  // 2D 拓撲圖的流量熱圖：線很多的時候只標使用率，數字不會疊在一起
  await page.evaluate(() => window.linkup.toggle2d(true));
  await page.locator('#topo2d .t2-tools button', { hasText: '流量熱圖' }).click();
  await expect(page.locator('#topo2d .t2-heat').filter({ hasText: /^98%$/ })).toHaveCount(2); // Leaf-1 → Spine-1、Spine-2
  await expect(page.locator('#topo2d .t2-heat').filter({ hasText: /Gbps/ })).toHaveCount(0);
  await page.evaluate(() => window.linkup.toggle2d(false));
  // Leaf-1 的 CLI：模式少了 port
  await pick(page, 'l1');
  await tab(page, 'CLI');
  await typeCmd(page, 'enable', 'show ip load-sharing', 'show routing hash 10.20.1.11 10.20.2.11 49811 4791', 'show hardware profile dlb');
  const out = page.locator('#panel .term-out');
  await expect(out).toContainText('Universal-id (Random Seed): 2913458696');
  await expect(out).toContainText('Load-share mode : address source-destination');
  await expect(out).toContainText('Hashing to path *10.0.1.0');
  await expect(out).toContainText('10.20.2.0/24, ubest/mbest: 4/0');
  await expect(out).toContainText('埠不算在雜湊裡');
  await expect(out).toContainText(/Applied Interface-list +: None/);
  expect(await scan(page, '#panel', 'Nexus 的 CLI（ECMP）')).toEqual([]);
  // GPU-1：每條連線的 QP
  await pick(page, 'gpu1');
  await tab(page, '網路設定');
  const nccl = page.locator('#panel [data-nccl]');
  await expect(nccl).toContainText('8 條連線 · 8 個 QP');
  await tab(page, '終端機');
  await typeCmd(page, 'rdma res show qp', 'ip route', 'export NCCL_IB_QPS_PER_CONNECTION=4', 'echo $NCCL_IB_QPS_PER_CONNECTION');
  const term = page.locator('#panel .term-out');
  await expect(term).toContainText('link mlx5_0/1 lqpn 351 rqpn 422 type RC state RTS');
  await expect(term).toContainText('rdma1 → GPU-2（10.20.2.11）：1 個 QP，UDP 來源埠 49811');
  await expect(term).toContainText('10.20.0.0/16 via 10.20.1.1 dev rdma4');
  await expect(term).toContainText('每條連線開 4 個 QP');
  await expect.poll(() => page.evaluate(() => (window.linkup.state.devices.gpu1.nccl || {}).qps)).toBe(4);
  expect(await scan(page, '#panel', 'GPU 伺服器的終端機（QP）')).toEqual([]);
  // 只加 QP：雜湊不看埠，還是兩條
  await page.evaluate(() => window.linkup.settleNow());
  expect(await uplinks(page)).toBe('16-16-0-0');
  await tab(page, '網路設定');
  await expect(page.locator('#panel [data-nccl]')).toContainText('8 條連線 · 32 個 QP');
  await expect(page.locator('#panel [data-nccl] select')).toHaveValue('4');
  expect(await scan(page, '#panel', 'GPU 伺服器的網路設定（訓練工作）')).toEqual([]);
  // 三台 Leaf 改雜湊
  for (const id of ['l1', 'l2', 'l3']) {
    await pick(page, id);
    await tab(page, 'CLI');
    await typeCmd(page, 'enable', 'configure terminal', 'ip load-sharing address source-destination port source-destination', 'end');
  }
  await typeCmd(page, 'show ip load-sharing');
  await expect(page.locator('#panel .term-out')).toContainText('Load-share mode : address source-destination port source-destination');
  await page.evaluate(() => window.linkup.settleNow());
  expect(await uplinks(page)).toBe('8-8-9-7');
  await page.evaluate(() => { window.linkup.state.answers = { used: '2', sport: '49811', entropy: 'same' }; });
  expect(await runAll(page)).toEqual([true, true, true, true, true]);
});

test('22-4：DLB 要重新開機才生效；flowlet 把八條流平分，per-packet 讓 RDMA 亂序', async ({ page }) => {
  await boot(page);
  await open(page, 'l195');
  await pick(page, 'l1');
  await tab(page, 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'hardware profile dlb', 'dlb-interface Eth1/1', 'dlb-interface Eth1/49,Eth1/50,Eth1/51,Eth1/52', 'end', 'show hardware profile dlb', 'show system config reload-pending');
  const out = page.locator('#panel .term-out');
  await expect(out).toContainText('Eth1/1 不是第三層的實體埠');
  await expect(out).toContainText(/Configured Interface-list : Eth1\/49,Eth1\/50,Eth1\/51,Eth1\/52/);
  await expect(out).toContainText(/Applied Interface-list +: None/);
  await expect(out).toContainText('Configuration pending reload:');
  expect(await uplinks(page)).toBe('4-4-0-0');
  expect(await scan(page, '#panel', 'Nexus 的 CLI（DLB）')).toEqual([]);
  await typeCmd(page, 'copy running-config startup-config', 'reload', 'y');
  await page.evaluate(() => { const app = window.linkup; app.tick(300); app.settleNow(); });
  expect(await uplinks(page)).toBe('2-2-2-2');
  await pick(page, 'l1');
  await tab(page, 'CLI');
  await typeCmd(page, 'enable', 'show hardware profile dlb');
  await expect(page.locator('#panel .term-out')).toContainText(/Applied Interface-list +: Eth1\/49,Eth1\/50,Eth1\/51,Eth1\/52/);
  // 規範：三台要一致
  expect((await runAll(page))[3]).toBe(true);
  expect((await runAll(page))[4]).toBe(false);
  // per-packet：封包亂序
  await typeCmd(page, 'configure terminal', 'hardware profile dlb', 'mode per-packet', 'end', 'copy running-config startup-config', 'reload', 'y');
  await page.evaluate(() => { const app = window.linkup; app.tick(300); app.settleNow(); });
  expect(await page.evaluate(() => window.linkup.state.rt.roce.flows.map((f) => f.state).join())).toBe(Array(8).fill('reorder').join());
  expect((await runAll(page))[3]).toBe(false);
});

test('21-2：上行塞滿時伺服器的「持續傳輸」會寫出來；接上 100G、退掉 25G 之後六個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l196');
  expect(await runAll(page)).toEqual([false, false, false, false, false, true]);
  // 伺服器的設定頁：備份被上行卡住；線上流量有拿到，但經過塞滿的線
  await pick(page, 'app1');
  await tab(page, '網路設定');
  const flows = page.locator('#panel .card', { hasText: '持續傳輸' });
  await expect(flows).toContainText('目前 8750 Mbps，想要 25000：瓶頸在 Leaf-1 ↔ Spine');
  await pick(page, 'web1');
  await tab(page, '網路設定');
  await expect(page.locator('#panel .card', { hasText: '持續傳輸' })).toContainText(/目前 6000 Mbps。但它經過的 Leaf-1 的 Eth1\/4[78] 已經塞滿（3 條流量在搶）/);
  expect(await scan(page, '#panel', '伺服器的持續傳輸（塞滿的線路）')).toEqual([]);
  // 熱圖：兩條 25G 的上行都是 94%
  await page.evaluate(() => window.linkup.toggle2d(true));
  await page.locator('#topo2d .t2-tools button', { hasText: '流量熱圖' }).click();
  await expect(page.locator('#topo2d .t2-heat').filter({ hasText: /^94%$/ })).toHaveCount(2);
  await page.evaluate(() => window.linkup.toggle2d(false));
  // 接上兩條 100G，設位址與 BGP（接線的操作在別的測試裡驗過了）
  expect(await page.evaluate(() => { const app = window.linkup; return [app.connect('l1', 'Eth1/49', 's1', 'Eth1/49'), app.connect('l1', 'Eth1/50', 's2', 'Eth1/49')].filter(Boolean); })).toEqual([]);
  const cfg = async (id, ...cmds) => { await pick(page, id); await tab(page, 'CLI'); await typeCmd(page, 'enable', 'configure terminal', ...cmds, 'end'); };
  await cfg('l1', 'interface ethernet 1/49', 'no switchport', 'ip address 10.0.1.5/31', 'no shutdown', 'interface ethernet 1/50', 'no switchport', 'ip address 10.0.2.5/31', 'no shutdown',
    'router bgp 65101', 'neighbor 10.0.1.4', 'remote-as 65000', 'address-family ipv4 unicast', 'exit', 'exit', 'neighbor 10.0.2.4', 'remote-as 65000', 'address-family ipv4 unicast');
  for (const k of [1, 2]) await cfg('s' + k, 'interface ethernet 1/49', 'no switchport', `ip address 10.0.${k}.4/31`, 'no shutdown', 'router bgp 65000', `neighbor 10.0.${k}.5`, 'remote-as 65101', 'address-family ipv4 unicast');
  await page.evaluate(() => window.linkup.settleNow());
  // 四條等價：25G 的那條還是滿的
  await pick(page, 'l1');
  await tab(page, 'CLI');
  await typeCmd(page, 'enable', 'show ip route 10.1.2.0', 'show ip bgp summary');
  const out = page.locator('#panel .term-out');
  for (const nh of ['10.0.1.0', '10.0.1.4', '10.0.2.0', '10.0.2.4']) await expect(out).toContainText(`${nh}, from ${nh}`);
  expect(await page.evaluate(() => window.linkup.level.objectives[4].test(window.linkup.state))).toMatch(/Eth1\/48.*使用率 94%：往 Spine 的等價路徑裡有 25G 也有 100G/);
  expect(await scan(page, '#panel', 'Nexus 的 CLI（四個下一站）')).toEqual([]);
  // 舊的上行退出
  await typeCmd(page, 'configure terminal', 'interface ethernet 1/47-48', 'shutdown', 'end');
  await page.evaluate(() => { const app = window.linkup; app.settleNow(); app.state.answers = { ratio: '3', full: '6' }; });
  expect(await runAll(page)).toEqual([true, true, true, true, true, true]);
  await pick(page, 'web1');
  await tab(page, '網路設定');
  await expect(page.locator('#panel .card', { hasText: '持續傳輸' })).toContainText('目前 6000 Mbps');
  await expect(page.locator('#panel .card', { hasText: '持續傳輸' })).not.toContainText('已經塞滿');
});
