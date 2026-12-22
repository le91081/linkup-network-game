// 第 66 階段：第 65 階段查到的 18 項。nmcli 的裝置順序（devices.c 的 compare_devices）
import { test, expect, boot, waitScene } from './helpers.mjs';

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
/** 終端機裡的每一行（clear 之後打的指令的輸出） */
const lines = (page) => page.locator('#panel .term-out > *').evaluateAll((es) => es.map((e) => e.textContent));
/** nmcli device 的 DEVICE 欄，照印出來的順序 */
async function devOrder(page) {
  const ls = await lines(page), h = ls.findIndex((l) => /^DEVICE {2}TYPE/.test(l));
  const rows = [];
  for (let k = h + 1; k < ls.length && /^\S+ +(ethernet|wifi|loopback) /.test(ls[k]); k++) rows.push(ls[k].split(/ +/)[0]);
  return rows;
}

test('nmcli device 的順序：有連線的在前（自己啟用的 > 外部的 lo），一樣的時候有預設路由的、名稱；沒有連線的排在 lo 後面', async ({ page }) => {
  await boot(page);
  // 筆電：eth0 連著、wlan0 沒有連上
  await open(page, 'l04');
  await pick(page, 'nb', '終端機');
  await typeCmd(page, 'clear', 'nmcli device');
  expect(await devOrder(page)).toEqual(['eth0', 'lo', 'wlan0']);
  // 拔掉 PC-1 的網路線：eth0 沒有連線（unavailable），排到 lo 後面
  await page.evaluate(() => { const app = window.linkup; app.state.cables = app.state.cables.filter((c) => !(c.a.dev === 'pc-1' || c.b.dev === 'pc-1')); app.changed(); app.settleNow(); });
  await pick(page, 'pc-1', '終端機');
  await typeCmd(page, 'clear', 'nmcli device');
  expect(await devOrder(page)).toEqual(['lo', 'eth0']);
  await expect(page.locator('#panel .term-out > *').filter({ hasText: /^eth0 {4}ethernet {2}unavailable {13}--$/ })).toHaveCount(1);
  // 四次都要不到位址（disconnected）：也在 lo 後面
  await open(page, 'l26', false);
  await pick(page, 'pc-a', '終端機');
  await typeCmd(page, 'clear', 'nmcli d');
  expect(await devOrder(page)).toEqual(['lo', 'eth0']);
  // 重新啟用（connecting）：有連線了，回到 lo 前面
  await typeCmd(page, 'clear', 'sudo nmcli connection up eth0', 'nmcli device status');
  expect(await devOrder(page)).toEqual(['eth0', 'lo']);
  // GPU 伺服器：持有預設路由的 eth0 最前面，其他連著的照名稱，lo，最後是沒接線的照名稱
  await open(page, 'l193');
  await pick(page, 'gpu1', '終端機');
  await typeCmd(page, 'clear', 'nmcli device');
  expect(await devOrder(page)).toEqual(['eth0', 'bmc', 'rdma1', 'rdma2', 'rdma3', 'rdma4', 'stor1', 'lo', 'eth1', 'stor2']);
  // 沒有指定介面的 nmcli device show 也是同一個順序
  await typeCmd(page, 'clear', 'nmcli device show');
  const shown = (await lines(page)).filter((l) => l.startsWith('GENERAL.DEVICE:')).map((l) => l.split(/ +/)[1]);
  expect(shown).toEqual(['eth0', 'bmc', 'rdma1', 'rdma2', 'rdma3', 'rdma4', 'stor1', 'eth1', 'stor2']);
  await expect(out(page)).not.toContainText('undefined');
});
