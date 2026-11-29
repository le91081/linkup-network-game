// 第 33 階段：檢查點一寫，訓練就停住（22-7）—— 終端機的 NFS 指令、「儲存」分頁改掛載來源、儲存節點看誰在寫、補上 MTU。兩種螢幕大小都跑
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
  return app.level.objectives.map((o) => (o.type === 'check' ? o.test(app.state) === true : sim.runObjective(app.state, o).pass));
});
const ckpt = (page) => page.evaluate(() => Object.entries(window.linkup.state.rt.ckpt).map(([id, r]) => `${id.replace('gpu', '')}:${r.nic || '-'}:${Math.round(r.mbps / 100) / 10}`).join(' '));
/** 在「儲存」分頁把 /ckpt 的來源改掉 */
async function remount(page, id, src) {
  await pick(page, id, '儲存');
  const box = page.locator('#panel .card.nfs-mounts input.inp').first();
  await box.fill(src);
  await box.press('Enter');
  await expect(page.locator('#panel .card.nfs-mounts input.inp').first()).toHaveValue(src);
}

test('22-7：重新掛到儲存網路、分散到兩個資料埠、補上 MTU，七個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l200');
  expect(await runAll(page)).toEqual([false, false, false, true, false, false, false]);
  expect(await ckpt(page)).toBe('1:eth0:5.1 2:eth0:5.1 3:eth0:5.1 4:eth0:5.1');
  // GPU-1 的終端機：看掛的是哪個位址、量寫入的速率、重新掛載
  await pick(page, 'gpu1', '終端機');
  await typeCmd(page, 'df -h /ckpt', 'mount', 'dd if=/dev/zero of=/ckpt/test bs=1M count=10000 oflag=direct');
  const out = page.locator('#panel .term-out');
  await expect(out).toContainText(/10\.10\.0\.50:\/export\/ckpt +80T +31T +49T +39% \/ckpt/);
  await expect(out).toContainText('clientaddr=10.10.0.11');
  await expect(out).toContainText('10.10.0.11 是 eth0 的位址');
  await expect(out).toContainText('641 MB/s');
  await expect(out).toContainText('400 GB 的 checkpoint 要 10 分 24 秒');
  await typeCmd(page, 'umount /ckpt', 'sudo umount /ckpt', 'sudo mount -t nfs 10.30.0.5:/export/nope /ckpt', 'sudo mount -t nfs 10.30.0.5:/export/ckpt /ckpt', 'showmount -e 10.30.0.5');
  await expect(out).toContainText('must be superuser to unmount');
  await expect(out).toContainText('access denied by server while mounting 10.30.0.5:/export/nope');
  await expect(out).toContainText('掛上了：從 stor1（10.30.0.11）');
  await expect(out).toContainText('/export/datasets *');
  expect(await scan(page, '#panel', 'GPU 伺服器的終端機（NFS）')).toEqual([]);
  // 「儲存」分頁：掛載的狀態與這台的 checkpoint
  await pick(page, 'gpu1', '儲存');
  await expect(page.locator('#panel .card.nfs-mounts')).toContainText('已掛載：儲存節點（10.30.0.5），讀寫的流量從「儲存 stor1」出去');
  await expect(page.locator('#panel .card.ckpt')).toContainText('現在的寫入速率 94 Gbps：400 GB 要 34 秒');
  expect(await scan(page, '#panel', 'GPU 伺服器的儲存分頁')).toEqual([]);
  // 其他三台用分頁改：全部掛 data1 還是不夠
  await remount(page, 'gpu2', '10.30.0.5:/export/ckpt');
  await remount(page, 'gpu3', '10.30.0.5:/export/ckpt');
  await remount(page, 'gpu4', '10.30.0.5:/export/ckpt');
  expect(await ckpt(page)).toBe('1:stor1:23.5 2:stor1:23.5 3:stor1:23.5 4:stor1:23.5');
  await expect(page.locator('#panel .card.ckpt')).toContainText('2 分 16 秒');
  expect(await runAll(page)).toEqual([false, false, true, true, false, false, true]);
  // 分到 data2：那個埠的 MTU 沒開，寫不進去
  await remount(page, 'gpu3', '10.30.0.6:/export/ckpt');
  await remount(page, 'gpu4', '10.30.0.6:/export/ckpt');
  await expect(page.locator('#panel .card.ckpt')).toContainText('寫不進去');
  await expect(page.locator('#panel .card.ckpt')).toContainText('從 Eth1/32 送出去，但那個埠的 MTU 只有 1500');
  expect(await scan(page, '#panel', 'GPU 伺服器的儲存分頁（寫不進去）')).toEqual([]);
  await pick(page, 'stor', '儲存');
  const who = page.locator('#panel .card.nfs-writers');
  await expect(who).toContainText('GPU-1、GPU-2：共 94 Gbps');
  await expect(who).toContainText('GPU-3、GPU-4：寫不進去');
  await expect(page.locator('#panel .card.nfs-exports')).toContainText('/export/ckpt');
  expect(await scan(page, '#panel', '儲存節點的儲存分頁')).toEqual([]);
  // ST-Leaf：data2 那個埠補上 mtu 9216
  await pick(page, 'st', 'CLI');
  await typeCmd(page, 'enable', 'show interface ethernet 1/32', 'configure terminal', 'interface ethernet 1/32', 'mtu 9216', 'end');
  await expect(page.locator('#panel .term-out')).toContainText('MTU 1500 bytes');
  await expect.poll(() => ckpt(page)).toBe('1:stor1:47 2:stor1:47 3:stor1:47 4:stor1:47');
  await pick(page, 'stor', '儲存');
  await expect(page.locator('#panel .card.nfs-writers')).toContainText('GPU-3、GPU-4：共 94 Gbps');
  await page.evaluate(() => { window.linkup.state.answers = { nic: 'eth0', need: '107' }; });
  expect(await runAll(page)).toEqual([true, true, true, true, true, true, true]);
});

test('自由模式：儲存節點放得進來，預設開著 NFS、匯出一個目錄，有「儲存」分頁', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => { const app = window.linkup; app.openSandbox(); });
  await waitScene(page);
  const id = await page.evaluate(() => { const app = window.linkup, before = new Set(Object.keys(app.state.devices)); app.sandboxAdd('stornode'); return Object.keys(app.state.devices).find((k) => !before.has(k)); });
  expect(await page.evaluate((i) => { const d = window.linkup.state.devices[i]; return [d.model, d.ports.map((p) => p.id).join('/'), d.services.some((s) => s.port === 2049), d.exports[0].path].join(); }, id)).toBe('stornode,data1/data2/eth0/eth1,true,/export/data');
  await page.evaluate((i) => window.linkup.select(i), id);
  await page.locator('#panel .tab', { hasText: '儲存' }).first().click();
  await expect(page.locator('#panel .card.nfs-exports')).toContainText('/export/data');
  await expect(page.locator('#panel .p-title')).toContainText('Dell PowerScale F710');
  expect(await scan(page, '#panel', '自由模式的儲存節點')).toEqual([]);
});
