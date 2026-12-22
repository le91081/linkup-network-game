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
const tick = (page, n) => page.evaluate((n) => window.linkup.tick(n), n);
/** 一直讓模擬時間往前走，直到畫面上出現 re（每次 step 秒，最多 max 秒）；回傳走了幾秒 */
async function tickUntil(page, re, step = 0.25, max = 120) {
  let t = 0;
  for (; t < max; t += step) {
    if (await out(page).evaluate((e, s) => new RegExp(s).test(e.textContent), re.source)) return t;
    await tick(page, step);
  }
  return t;
}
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
  // 重新啟用（connecting）：有連線了，回到 lo 前面（connection up 會等 DHCP：Ctrl+C 不等）
  await typeCmd(page, 'clear', 'sudo nmcli connection up netplan-eth0');
  await tick(page, 0.5);
  await page.locator('#panel .term-input').press('Control+c');
  await typeCmd(page, 'clear', 'nmcli device status');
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

test('nmcli 的連線名稱照 netplan：netplan-eth0、Wi-Fi 是 netplan-wlan0-<SSID>，UUID 跟 journal 一樣；打網卡名稱照樣認得、說明提醒', async ({ page }) => {
  await boot(page);
  await open(page, 'l162', false);
  await pick(page, 'web', '終端機');
  await typeCmd(page, 'clear', 'nmcli connection show');
  const ls = await lines(page);
  expect(ls).toContain('NAME          UUID                                  TYPE      DEVICE');
  const row = ls.find((l) => l.startsWith('netplan-eth0  '));
  expect(row).toMatch(/^netplan-eth0 {2}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12} {2}ethernet {2}eth0$/);
  const uuid = row.split(/ +/)[1];
  await typeCmd(page, 'clear', 'journalctl -b -u NetworkManager --no-pager | grep -m1 auto-activating');
  await expect(out(page)).toContainText(`policy: auto-activating connection 'netplan-eth0' (${uuid})`);
  await typeCmd(page, 'clear', 'nmcli device');
  await expect(page.locator('#panel .term-out > *').filter({ hasText: /^eth0 {4}ethernet {2}connected {15}netplan-eth0$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', `nmcli connection show ${uuid}`);
  await expect(out(page)).toContainText(/connection\.id: +netplan-eth0/);
  await typeCmd(page, 'clear', 'nmcli connection show eth0');
  await expect(out(page)).toContainText(/connection\.uuid: +[0-9a-f-]{36}/);
  await expect(out(page)).toContainText('打 eth0 是 Error: eth0 - no such connection profile.');
  await typeCmd(page, 'clear', 'sudo nmcli connection modify eth0 ipv4.method manual ipv4.addresses 10.0.20.15/24 ipv4.gateway 10.0.20.1');
  await expect(out(page)).toContainText('要 sudo nmcli connection up netplan-eth0 才會套用到網卡');
  await expect(out(page)).toContainText("打 eth0 是 Error: unknown connection 'eth0'.");
  await typeCmd(page, 'clear', 'sudo nmcli connection up netplan-eth0');
  await expect(out(page)).toContainText('Connection successfully activated');
  await expect(out(page)).not.toContainText('打 netplan-eth0');
  // Wi-Fi：每個基地台一個連線
  await open(page, 'l13');
  await pick(page, 'nb', '終端機');
  await typeCmd(page, 'clear', 'nmcli connection show', 'nmcli device');
  const w = await lines(page);
  expect(w.some((l) => /^netplan-wlan0-MyHome {2}[0-9a-f-]{36} {2}wifi {6}wlan0$/.test(l))).toBe(true);
  expect(w.some((l) => /^wlan0 {3}wifi {6}connected {15}netplan-wlan0-MyHome$/.test(l))).toBe(true);
});

test('nmcli connection up 等這一次啟用有結果才回來：DHCP 逾時 45 秒是錯誤與 Hint（4），Ctrl+C 是 130，拿到租約、沒接線、不是 root、找不到連線', async ({ page }) => {
  await boot(page);
  await open(page, 'l26', false);
  await pick(page, 'pc-a', '終端機');
  // 要不到位址：等這一次的 DHCP 逾時（45 秒），等的時候什麼都不印
  await typeCmd(page, 'clear', 'sudo nmcli connection up netplan-eth0; echo "exit=$?"');
  await tick(page, 44);
  await expect(out(page)).not.toContainText('Error:');
  await expect(out(page)).not.toContainText('exit=');
  await tickUntil(page, /exit=/);
  const ls = await lines(page);
  expect(ls).toContain('Error: Connection activation failed: IP configuration could not be reserved (no available address, timeout, etc.)');
  expect(ls.some((l) => /^Hint: use 'journalctl -xe NM_CONNECTION=[0-9a-f-]{36} \+ NM_DEVICE=eth0' to get more details\.$/.test(l))).toBe(true);
  expect(ls).toContain('exit=4');
  // Ctrl+C：nmcli 自己接住 SIGINT，bash 照樣做分號後面的
  await typeCmd(page, 'clear', 'sudo nmcli connection up netplan-eth0; echo "exit=$?"');
  await tick(page, 3);
  await page.locator('#panel .term-input').press('Control+c');
  await expect(out(page)).toContainText('Error: nmcli terminated by signal Interrupt (2)');
  await expect(out(page)).toContainText('exit=130');
  // 修好 DHCP Relay：等的時候拿到租約就印成功
  await typeCmd(page, 'clear', 'sudo nmcli connection up netplan-eth0; echo "exit=$?"');
  await tick(page, 2);
  await page.evaluate(() => { const app = window.linkup; app.level.solve(app.state); app.changed(); });
  expect(await tickUntil(page, /exit=/)).toBeLessThan(40);
  await expect(out(page)).toContainText('Connection successfully activated (D-Bus active path: /org/freedesktop/NetworkManager/ActiveConnection/');
  await expect(out(page)).toContainText('exit=0');
  // DHCP 本來就拿得到：DORA 那一秒之後
  await open(page, 'l04');
  await pick(page, 'pc-1', '終端機');
  await typeCmd(page, 'clear', 'sudo nmcli connection up netplan-eth0; echo "exit=$?"');
  const t = await tickUntil(page, /exit=0/, 0.1);
  expect(t).toBeGreaterThan(0.9);
  expect(t).toBeLessThan(1.6);
  await typeCmd(page, 'clear', 'nmcli connection up netplan-eth0; echo "exit=$?"');
  await expect(out(page)).toContainText('Error: Connection activation failed: Not authorized to control networking.');
  await expect(out(page)).toContainText('exit=4');
  await typeCmd(page, 'clear', 'sudo nmcli connection up nosuch; echo "exit=$?"');
  await expect(out(page)).toContainText("Error: unknown connection 'nosuch'.");
  await expect(out(page)).toContainText('exit=10');
  // 沒有接線：馬上失敗，沒有 Hint
  await page.evaluate(() => { const app = window.linkup; app.state.cables = app.state.cables.filter((c) => !(c.a.dev === 'pc-1' || c.b.dev === 'pc-1')); app.changed(); app.settleNow(); });
  await typeCmd(page, 'clear', 'sudo nmcli connection up netplan-eth0; echo "exit=$?"');
  await expect(out(page)).toContainText('Error: Connection activation failed: No suitable device found for this connection (device eth0 not available because device has no carrier).');
  await expect(out(page)).toContainText('exit=4');
  await expect(out(page)).not.toContainText('Hint:');
});
