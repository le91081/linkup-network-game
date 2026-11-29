// 第 28 階段：AI 資料中心的兩關 —— GPU 伺服器的四張網路、無損乙太網路（PFC、ECN、PFC watchdog），兩種螢幕大小都跑
import { test, expect, boot, scan, waitScene } from './helpers.mjs';

async function open(page, id) {
  await page.evaluate((id) => { const app = window.linkup; app.openLevel(app.levels.find((l) => l.id === id), { fresh: true }); app.settleNow(); }, id);
  await waitScene(page);
}
// 小螢幕上設備的標籤會互相蓋住，所以直接選取（點標籤的行為在別的測試裡驗過了）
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

test('無損乙太網路：用 Nexus 的 QoS 分頁與網路卡的設定把 22-3 修到全部通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l194');
  expect(await runAll(page)).toEqual([false, false, false, false, false]);
  // Leaf-R1 的 QoS 分頁：無損乙太網路的卡片
  await pick(page, 'r1');
  await tab(page, 'QoS');
  const card = page.locator('#panel [data-card="roce"]');
  await expect(card).toContainText('priority 3 不丟封包');
  const row = (name) => card.locator('.trow.c-roce', { hasText: name });
  await expect(row('Eth1/1')).toContainText('無損');
  await expect(row('Eth1/2')).toContainText('對面不理 pause'); // GPU-2 的網路卡還是 trust pcp
  await expect(row('Eth1/3')).toContainText('PFC 沒運作');
  await expect(card).toContainText('接伺服器的埠請改成 on');
  await row('Eth1/3').locator('select').selectOption('on');
  await expect(row('Eth1/3')).toContainText('沒有分類');
  await row('Eth1/3').locator('.switch').click();
  await expect(row('Eth1/3')).toContainText('無損');
  await card.locator('.toggles .switch', { hasText: 'ECN' }).click();
  await card.locator('.toggles .switch', { hasText: 'watchdog' }).click();
  await expect(page.locator('#panel [data-card="nxq-policies"] pre')).toContainText('random-detect minimum-threshold 150 kbytes maximum-threshold 3000 kbytes drop-probability 7 weight 0 ecn');
  await expect(page.locator('#panel [data-card="nxq-policies"] pre')).toContainText('pause pfc-cos 3');
  expect(await scan(page, '#panel', 'Nexus 的 QoS 分頁')).toEqual([]);
  // CLI 看到的是同一份設定
  await tab(page, 'CLI');
  await typeCmd(page, 'enable', 'show running-config', 'show interface priority-flow-control', 'show queuing interface ethernet 1/4', 'show queuing pfc-queue');
  const out = page.locator('#panel .term-out');
  await expect(out).toContainText('priority-flow-control watch-dog-interval on');
  await expect(out).toContainText('service-policy type queuing output QOS_EGRESS');
  await expect(out).toContainText(/Ethernet1\/3 +On +On +\(8\)/);
  await expect(out).toContainText('QOS GROUP 3');
  await expect(out).toContainText('Global watch-dog interval [Enabled]');
  expect(await scan(page, '#panel', 'Nexus 的 CLI（QoS）')).toEqual([]);
  // GPU-2 的網路卡：trust 還是出廠的 pcp
  await pick(page, 'gpu2');
  await tab(page, '網路設定');
  const nic = page.locator('#panel [data-roce="rdma1"]');
  await expect(nic).toContainText('還不是無損');
  await nic.locator('.seg button', { hasText: 'dscp' }).click();
  await expect(page.locator('#panel [data-roce="rdma1"]')).toContainText('priority 3 · PFC');
  await tab(page, '終端機');
  await typeCmd(page, 'mlnx_qos -i rdma1', 'ibdev2netdev', 'cma_roce_tos -d mlx5_0', 'mlnx_qos -i rdma1 --pfc 0,0,0,0,0,0,0,0');
  const term = page.locator('#panel .term-out');
  await expect(term).toContainText('Priority trust state: dscp');
  await expect(term).toContainText('mlx5_0 port 1 ==> rdma1 (Up)');
  await expect(term).toContainText('Operation not permitted');
  await typeCmd(page, 'sudo mlnx_qos -i rdma1 --pfc 0,0,0,0,0,0,0,0');
  await expect.poll(() => page.evaluate(() => window.linkup.state.devices.gpu2.ifaces.find((i) => i.id === 'rdma1').roce.pfc.length)).toBe(0);
  await typeCmd(page, 'sudo mlnx_qos -i rdma1 --pfc 0,0,0,1,0,0,0,0', 'rdma statistic show');
  await expect.poll(() => page.evaluate(() => window.linkup.state.devices.gpu2.ifaces.find((i) => i.id === 'rdma1').roce.pfc.join())).toBe('3');
  await expect(term).toContainText('np_cnp_sent');
  expect(await scan(page, '#panel', 'GPU 伺服器的終端機（RDMA）')).toEqual([]);
  await page.evaluate(() => { window.linkup.state.answers = { qg: '0' }; });
  expect(await runAll(page)).toEqual([true, true, true, true, true]);
});

test('四張網路：GPU 伺服器有九個網路孔，LLDP 看得到後端的埠，接好線設好位址之後 ip route get 走 stor1', async ({ page }) => {
  await boot(page);
  await open(page, 'l193');
  await pick(page, 'r3');
  await tab(page, 'CLI');
  await typeCmd(page, 'enable', 'show lldp neighbors');
  await expect(page.locator('#panel .term-out')).toContainText(/GPU-2 +Eth1\/2 +120 +S +rdma3/);
  await pick(page, 'gpu2');
  await tab(page, '網路設定');
  for (const t of ['前端 eth0', '後端 rdma4（GPU 4）', '儲存 stor1', 'BMC']) await expect(page.locator('#panel')).toContainText(t);
  await expect(page.locator('#panel [data-roce]')).toHaveCount(6); // 後端四張 + 儲存兩張是 RDMA 的網路卡
  expect(await scan(page, '#panel', 'GPU 伺服器的網路設定')).toEqual([]);
  // 接線與位址（用引擎的函式，接線的操作在別的測試裡驗過了）
  await page.evaluate(() => {
    const app = window.linkup;
    app.connect('gpu2', 'eth0', 'fe', 'Eth1/2'); app.connect('gpu2', 'stor1', 'st', 'Eth1/50'); app.connect('gpu2', 'bmc', 'oob', 'Gi0/3');
    const set = (id, v) => Object.assign(app.state.devices.gpu2.ifaces.find((i) => i.id === id), { mode: 'static', mask: '255.255.255.0', ...v });
    set('eth0', { ip: '10.10.0.12', gateway: '10.10.0.1' }); set('stor1', { ip: '10.30.0.12', mtu: 9000 }); set('bmc', { ip: '10.99.0.12' });
    app.state.answers = { lldp: 'rdma3', path: 'stor1' };
    app.changed(); app.settleNow();
  });
  await tab(page, '終端機');
  await typeCmd(page, 'ip route get 10.30.0.5', 'ping -c 1 -M do -s 8972 10.30.0.5');
  const term = page.locator('#panel .term-out');
  await expect(term).toContainText(/10\.30\.0\.5 dev stor1 src 10\.30\.0\.12/);
  await expect(term).toContainText('8980 bytes from 10.30.0.5');
  expect(await runAll(page)).toEqual([true, true, true, true, true, true, true]);
});
