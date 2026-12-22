// 第 65 階段：第 64 階段查到的 18 項。nmap 執行中按鍵（nmap_tty.cc：v / V、d / D、p / P、?，其他鍵印進度；按的鍵不顯示、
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
  await expect(lines.filter({ hasText: /^user@pc:~\$ echo hi$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^hi$/ })).toHaveCount(1);
  await expect(input).toHaveValue('ls');
  expect(await scan(page, '#panel', 'nmap 執行中按鍵')).toEqual([]);
});
