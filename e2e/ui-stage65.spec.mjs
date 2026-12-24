// 第 65 階段：第 64 階段查到的 18 項。NetworkManager 要不到位址的狀態與重試（engine/netman.js）、nmap 執行中按鍵（nmap_tty.cc：v / V、d / D、p / P、?，其他鍵印進度；按的鍵不顯示、
// nmap 結束後還沒讀的交給 bash）
import { test, expect, boot, scan, waitScene } from './helpers.mjs';

async function open(page, id, solve = true) {
  await page.evaluate(([id, solve]) => {
    const app = window.linkup;
    app.openLevel(app.levels.find((l) => l.id === id), { fresh: true });
    if (solve) { app.level.solve(app.state); app.changed(); }
    app.settleNow();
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
const tick = (page, n) => page.evaluate((n) => window.linkup.tick(n), n);
const out = (page) => page.locator('#panel .term-out');
async function tickUntil(page, text, max = 400) {
  for (let k = 0; k < max; k++) {
    if (await out(page).evaluate((e, t) => e.textContent.includes(t), text)) return;
    await tick(page, 0.25);
  }
}

test('nmap 執行中按鍵：v / V、d / D、p / P、? 改設定或印說明，其他鍵（Enter）印進度；按的鍵不顯示；Ctrl+C 停掉；nmap 結束後還沒讀的鍵交給 bash', async ({ page }) => {
  await boot(page);
  await open(page, 'l20');
  await page.evaluate(() => { window.linkup.paused = true; });
  await pick(page, 'hq-pc', '終端機');
  const lines = page.locator('#panel .term-out .tl'), input = page.locator('#panel .term-input');
  await typeCmd(page, 'sudo nmap -sU -p 1-500 10.1.0.10');
  await tickUntil(page, 'Starting Nmap');
  // tty_init 關掉 ECHO：按的鍵不進輸入框；輸入框的提示換成 nmap 讀的鍵
  await expect(input).toHaveAttribute('placeholder', /^nmap 讀鍵（不顯示）：v \/ V 詳細、d \/ D 除錯、p \/ P 封包追蹤、\? 說明、其他鍵看進度；Ctrl\+C 停止$/);
  const key = async (k, text) => { await input.press(k); await expect(input).toHaveValue(''); await tickUntil(page, text); };
  await key('v', 'Verbosity Increased to 1.');
  await key('d', 'Debugging Increased to 1.');
  await key('D', 'Debugging Decreased to 0.');
  await key('?', 'More help: https://nmap.org/book/man-runtime-interaction.html');
  await expect(lines.filter({ hasText: /^Interactive keyboard commands:$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^v\/V {13}Increase\/decrease verbosity$/ })).toHaveCount(1);
  await key('Enter', 'UDP Scan Timing');
  await expect(lines.filter({ hasText: /^Stats: \d:\d\d:\d\d elapsed; 0 hosts completed \(1 up\), 1 undergoing UDP Scan$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^UDP Scan Timing: About \d+\.\d\d% done; ETC: \d\d:\d\d \(\d:\d\d:\d\d remaining\)$/ })).toHaveCount(1);
  await key('p', 'Packet Tracing enabled.');
  await tickUntil(page, 'SENT (');
  await expect(lines.filter({ hasText: /^SENT \(\d+\.\d{4}s\) UDP 10\.1\.0\.50:\d+ > 10\.1\.0\.10:\d+ ttl=\d+ id=\d+ iplen=28 $/ }).first()).toBeVisible();
  await key('P', 'Packet Tracing disabled.');
  // Ctrl+C 還是中斷（130），tty 還原：輸入框的提示換回來
  await input.press('Control+c');
  for (let k = 0; k < 4; k++) await tick(page, 0.25);
  await expect(input).toHaveAttribute('placeholder', 'ping 192.168.1.1');
  await typeCmd(page, 'echo $?');
  await expect(page.locator('#panel .term-out > *').filter({ hasText: /^130$/ })).toHaveCount(1);
  // --noninteractive：nmap 不打開 /dev/tty，打的字照樣進輸入框
  await typeCmd(page, 'clear', 'sudo nmap --noninteractive -sU -p 1-500 10.1.0.10');
  await tickUntil(page, 'Starting Nmap');
  await input.press('v');
  await expect(input).toHaveValue('v');
  await expect(input).toHaveAttribute('placeholder', 'Ctrl+C 停止');
  await input.press('Control+c');
  for (let k = 0; k < 4; k++) await tick(page, 0.25);
  await input.fill('');
  await typeCmd(page, 'clear');
  // nmap 最後一次讀鍵之後才按的（例如 OS 偵測的時候；這裡直接放進 tty 的佇列）留在終端機：回到提示字元時 bash 讀，Enter 就執行，沒按 Enter 的留在這一行
  await page.evaluate(() => {
    const app = window.linkup, t = app.state.clock;
    app.ttyQ['hq-pc'].push(...[...'echo hi'].map((k) => ({ key: k, c: k.charCodeAt(0), t })), { key: 'Enter', c: 10, t }, { key: 'l', c: 108, t }, { key: 's', c: 115, t });
  });
  await typeCmd(page, 'true');
  await expect(lines.filter({ hasText: /^user@hq-pc:~\$ echo hi$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^hi$/ })).toHaveCount(1);
  await expect(input).toHaveValue('ls');
  expect(await scan(page, '#panel', 'nmap 執行中按鍵')).toEqual([]);
});

test('NetworkManager 要不到位址：nmcli 的狀態跟著時間（封鎖 30、重試 70），DHCP 修好之後等下一次送 DISCOVER；journal 有每一次的失敗與拿到租約', async ({ page }) => {
  await boot(page);
  await open(page, 'l26', false);
  await page.evaluate(() => { window.linkup.paused = true; });
  await pick(page, 'pc-a', '終端機');
  // 開機（三天多以前）就要不到：現在是四次都失敗之後的封鎖期
  await typeCmd(page, 'nmcli device show eth0');
  await expect(out(page)).toContainText(/GENERAL\.STATE: +30 \(disconnected\)/);
  await expect(out(page)).toContainText(/GENERAL\.CONNECTION: +--/);
  await expect(out(page)).toContainText(/eth0：四次都要不到位址，NetworkManager 暫停自動連線，再 \d+ 分 \d+ 秒後才重試/);
  await typeCmd(page, 'clear', 'nmcli device | cat');
  const L = page.locator('#panel .term-out > *');
  await expect(L.filter({ hasText: /^DEVICE {2}TYPE {6}STATE {19}CONNECTION$/ })).toHaveCount(1);
  await expect(L.filter({ hasText: /^eth0 {4}ethernet {2}disconnected {12}--$/ })).toHaveCount(1);
  await expect(L.filter({ hasText: /^lo {6}loopback {2}connected \(externally\) {2}lo$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'nmcli connection show | cat');
  await expect(L.filter({ hasText: /^netplan-eth0 .* ethernet {2}--$/ })).toHaveCount(1);
  // 馬上重試：重新啟用一次，這一輪的第 1 次（nmcli connection up 等到這一次有結果才回來：Ctrl+C 不等，啟用照樣在 NetworkManager 裡繼續）
  await typeCmd(page, 'clear', 'sudo nmcli connection up netplan-eth0');
  await tick(page, 0.5);
  await page.locator('#panel .term-input').press('Control+c');
  await expect(out(page)).toContainText('Error: nmcli terminated by signal Interrupt (2)');
  await typeCmd(page, 'nmcli device | cat');
  await expect(L.filter({ hasText: /^eth0 {4}ethernet {2}connecting \(getting IP configuration\) {2}netplan-eth0$/ })).toHaveCount(1);
  await expect(out(page)).toContainText('這是這一輪的第 1 次');
  // 設好 DHCP Relay：還要等下一個 DISCOVER
  await page.evaluate(() => { const app = window.linkup; app.level.solve(app.state); app.changed(); });
  await typeCmd(page, 'clear', 'nmcli device show eth0');
  await expect(out(page)).toContainText(/GENERAL\.STATE: +70 \(connecting \(getting IP configuration\)\)/);
  await expect(out(page)).toContainText(/eth0 沒有 IPv4 位址：DHCP 伺服器現在有回應了：NetworkManager 下一次送 DHCPDISCOVER 才拿得到位址（再 \d+ 秒）/);
  await expect(out(page)).not.toContainText('IP4.ADDRESS[1]');
  for (let k = 0; k < 16; k++) await tick(page, 0.25);
  await typeCmd(page, 'clear', 'nmcli device show eth0');
  await expect(out(page)).toContainText(/GENERAL\.STATE: +100 \(connected\)/);
  await expect(out(page)).toContainText(/IP4\.ADDRESS\[1\]: +10\.0\.10\.\d+\/24/);
  // journal：開機那一段的失敗、手動啟用、拿到租約
  await typeCmd(page, 'clear', 'journalctl -u NetworkManager -o cat --no-pager | grep -c "Activation: failed for connection"');
  await expect(L.filter({ hasText: /^2\d{3}$/ })).toHaveCount(1);
  // -o cat 印的是 NetworkManager 自己的訊息：開頭是等級與時間戳記（<info>  [秒.毫秒的四位]）
  await typeCmd(page, 'clear', 'journalctl -u NetworkManager -o cat --no-pager -n 16');
  await expect(L.filter({ hasText: /^<info>\s+\[\d+\.\d{4}\] device \(eth0\): Activation: starting connection 'netplan-eth0' \([0-9a-f-]{36}\)$/ })).toHaveCount(1);
  await expect(L.filter({ hasText: /^<info>\s+\[\d+\.\d{4}\] dhcp4 \(eth0\): state changed new lease, address=10\.0\.10\.\d+$/ })).toHaveCount(1);
  await expect(L.filter({ hasText: /^<info>\s+\[\d+\.\d{4}\] device \(eth0\): Activation: successful, device activated\.$/ })).toHaveCount(1);
  await expect(L.filter({ hasText: /policy: auto-activating/ })).toHaveCount(0);
  expect(await scan(page, '#panel', 'nmcli')).toEqual([]);
});
