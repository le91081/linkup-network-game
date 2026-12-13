// 第 39 階段：Wi-Fi 很慢（10-16，空中時間）—— 筆電的連線速率 144 Mbps 卻只跑得到 1 Mbps 左右；
// 基地台「無線電」分頁列出空中時間被誰佔掉（8 個 SSID 的信標、連線速率只有 2 Mbps 的舊攝影機）；
// 調高最低資料速率、攝影機改接網路線、刪掉沒在用的 SSID 之後恢復。兩種螢幕大小都跑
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
const panel = (page) => page.locator('#panel');

test('10-16：空中時間被舊攝影機與一堆 SSID 的信標佔掉；調最低資料速率、攝影機接線、清掉 SSID，六個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l206');
  await expect(page.locator('#topbar')).toContainText('10-16');
  expect(await runAll(page)).toEqual([false, false, false, false, false, false]);
  // 筆電：訊號好、連線速率高，量出來卻只有 1 Mbps 左右，而且說得出時間被誰佔掉
  await pick(page, 'nb', '終端機');
  await typeCmd(page, 'iperf3 -c 10.0.0.20');
  await expect(out(page)).toContainText(/ 1\.\d\d Mbits\/sec/, { timeout: 20000 }); // iperf3 的 unit_snprintf：小於 10 是兩位小數
  await expect(out(page)).toContainText('Wi-Fi 連線速率 144 Mbps，但 AP 有 98% 的空中時間被佔掉了');
  await expect(out(page)).toContainText('停車場的攝影機 用 2 Mbps 的連線速率在送 0.8 Mbps 的資料（佔 79%）');
  await expect(out(page)).toContainText('8 個 SSID 的信標用 1 Mbps 送（佔 21%）');
  expect(await scan(page, '#panel', '筆電的終端機（iperf3，空中時間）')).toEqual([]);
  // NVR：攝影機的影像只收到一部分
  await pick(page, 'nvr', '錄影');
  await expect(panel(page)).toContainText('0.8 / 2 Mbps');
  // 基地台的「無線電」分頁：空中時間的說明與最低資料速率
  await pick(page, 'ap', '無線電');
  await expect(panel(page)).toContainText('2.4 GHz 的空中時間：信標 20.8%（8 個 SSID，用 1 Mbps 送）、停車場的攝影機 佔 79%（連線速率 2 Mbps，在送 0.8 Mbps）。合計 98%');
  expect(await scan(page, '#panel', '基地台的無線電分頁（空中時間）')).toEqual([]);
  const minSel = page.locator('#panel .field', { hasText: '最低資料速率' }).locator('select');
  await expect(minSel).toHaveValue('1');
  await minSel.selectOption('12');
  await expect(panel(page)).toContainText('2.4 GHz 的空中時間：信標 3.2%（8 個 SSID，用 12 Mbps 送）');
  expect(await page.evaluate(() => window.linkup.state.devices.ap.wifi.minRate)).toBe(12);
  // 撐不到 12 Mbps 的攝影機被基地台拒絕：筆電恢復了，錄影卻斷了
  expect(await runAll(page)).toEqual([false, true, false, true, false, false]);
  await pick(page, 'cam', '網路設定');
  await expect(panel(page)).toContainText('AP 的最低資料速率是 12 Mbps，停車場的攝影機 在這個位置（-74 dBm）只撐得起 2 Mbps：基地台不讓這麼慢的設備連上來');
  expect(await scan(page, '#panel', '攝影機的網路設定（被最低資料速率擋下）')).toEqual([]);
  expect(await page.evaluate(() => window.linkup.level.objectives[2].test(window.linkup.state))).toContain('NVR 收不到攝影機的影像');
  // 攝影機有網路孔：接到交換器，有線優先、Wi-Fi 自己關掉
  await page.evaluate(() => { const app = window.linkup; app.connect('cam', 'eth0', 'sw', 'Gi0/5'); app.settleNow(); });
  await pick(page, 'cam', '網路設定');
  await expect(panel(page)).toContainText('已經接了網路線：這台設備有線優先，Wi-Fi 自動關閉');
  await pick(page, 'nvr', '錄影');
  await expect(panel(page)).toContainText('2 / 2 Mbps');
  expect(await runAll(page)).toEqual([false, true, true, true, false, false]);
  // 「無線網路」分頁：把沒在用的 SSID 一個一個刪掉，只留 Corp 與 Guest
  await pick(page, 'ap', '無線網路');
  await expect(page.locator('#panel .card-h b', { hasText: /^SSID \d$/ })).toHaveCount(8);
  for (let left = 8; left > 2; left--) {
    await page.locator('#panel .card', { has: page.locator('.card-h b', { hasText: /^SSID 3$/ }) }).locator('.card-h button.danger').click();
    await expect(page.locator('#panel .card-h b', { hasText: /^SSID \d$/ })).toHaveCount(left - 1);
  }
  expect(await page.evaluate(() => window.linkup.state.devices.ap.wifi.ssids.map((x) => x.name).join())).toBe('Corp,Guest');
  expect(await scan(page, '#panel', '基地台的無線網路分頁（剩兩個 SSID）')).toEqual([]);
  await pick(page, 'ap', '無線電');
  await expect(panel(page)).toContainText('2.4 GHz 的空中時間：信標 0.8%（2 個 SSID，用 12 Mbps 送）');
  await expect(panel(page)).not.toContainText('其他用戶端只拿得到剩下的');
  // 筆電恢復到連線速率的一半左右（Wi-Fi 的實際吞吐量）
  await pick(page, 'nb', '終端機');
  await typeCmd(page, 'clear', 'iperf3 -c 10.0.0.20');
  await expect(out(page)).toContainText(/72\.\d Mbits\/sec/, { timeout: 20000 });
  await expect(out(page)).not.toContainText('空中時間被佔掉了');
  await page.evaluate(() => { window.linkup.settleNow(); window.linkup.state.answers = { air: 'air', min: 'both' }; });
  expect(await runAll(page)).toEqual([true, true, true, true, true, true]);
});
