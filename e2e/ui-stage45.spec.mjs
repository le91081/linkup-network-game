// 第 45 階段：Wi-Fi 7（320 MHz、MLO）、上行的速度、band steering、airtime fairness、OFDMA（14-7）。兩種螢幕大小都跑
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

test('14-7：Wi-Fi 7 筆電卡在 1 Gbps；無線電分頁開 320 MHz、MLO、band steering、airtime fairness、OFDMA，iw 看到 MLO 的兩條', async ({ page }) => {
  await boot(page);
  await open(page, 'l213');
  await expect(page.locator('#topbar')).toContainText('14-7');
  expect(await runAll(page)).toEqual([false, false, false, false, true, false]);
  await pick(page, 'nb7', '終端機');
  await typeCmd(page, 'iw dev wlan0 link', 'iperf3 -c 10.0.0.20 -R');
  await expect(out(page)).toContainText('160MHz HE-MCS 11');
  await expect(out(page)).toContainText('基地台沒有打開 MLO');
  await expect(out(page)).toContainText('舊的 PoE 交換器');
  await pick(page, 'nbold', '終端機');
  await typeCmd(page, 'iw dev wlan0 link');
  await expect(out(page)).toContainText('freq: 2437.0');
  await expect(out(page)).toContainText('band steering');
  // 基地台的「無線電」分頁
  await pick(page, 'ap', '無線電');
  const card = page.locator('#panel .card', { hasText: '無線電' }).first();
  await expect(card).toContainText('40 台用戶端搶同一個頻道');
  await card.locator('.field', { hasText: '6GHz 頻道寬度' }).locator('select').selectOption('320');
  for (const t of ['Band steering', 'Airtime fairness', 'OFDMA（Wi-Fi 6）', 'MLO（Wi-Fi 7 多鏈路）']) await card.getByText(t).click();
  expect(await page.evaluate(() => { const w = window.linkup.state.devices.ap.wifi; return [w.width6, w.bandSteer, w.atf, w.ofdma, w.mlo]; })).toEqual([320, true, true, true, true]);
  await expect(card).toContainText('OFDMA 打開了');
  await expect(page.locator('#panel')).toContainText('airtime fairness：每台最多');
  expect(await scan(page, '#panel', 'U7 Pro 的無線電分頁（320 MHz、MLO、band steering、ATF、OFDMA）')).toEqual([]);
  // 上行改接 2.5G 的交換器、新增純 WPA3 的 SSID 給 Wi-Fi 7 筆電
  await page.evaluate(() => {
    const app = window.linkup, s = app.state;
    s.cables = s.cables.filter((c) => !(c.a.dev === 'ap' || c.b.dev === 'ap'));
    s.cables.push({ id: 'c-ap-mg', a: { dev: 'mg', port: '1' }, b: { dev: 'ap', port: 'eth0' } });
    s.devices.ap.wifi.ssids.push({ ...s.devices.ap.wifi.ssids[0], id: 'corp7', name: 'Corp-7', sec: 'wpa3' });
    s.devices.nb7.ifaces.find((x) => x.bind.t === 'wlan').wifi.ssid = 'Corp-7';
    app.settleNow();
  });
  await pick(page, 'nb7', '終端機');
  await typeCmd(page, 'iw dev wlan0 link');
  await expect(out(page)).toContainText('Link 1 BSSID');
  await expect(out(page)).toContainText('320MHz EHT-MCS 13');
  await expect(out(page)).toContainText('合計 6631 Mbps');
  expect(await scan(page, '#panel', 'Wi-Fi 7 筆電的終端機（iw dev wlan0 link）')).toEqual([]);
  expect(await runAll(page)).toEqual([true, true, true, true, true, true]);
});
