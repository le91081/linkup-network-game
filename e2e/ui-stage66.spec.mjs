// 第 66 階段：第 65 階段查到的 18 項。nmcli 的裝置順序、netplan 的連線名稱、connection up 等連好；dig 的 OPT 與 AUTHORITY、Wikipedia、2960-CX 的 show version 與 SNMP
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
/** 一直讓模擬時間往前走，直到畫面上有一行符合 re（每次 step 秒，最多 max 秒；打的指令那一行也算，所以 re 要錨定）；回傳走了幾秒 */
async function tickUntil(page, re, step = 0.25, max = 120) {
  let t = 0;
  for (; t < max; t += step) {
    if (await out(page).evaluate((e, s) => [...e.children].some((c) => new RegExp(s).test(c.textContent)), re.source)) return t;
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
  expect((await lines(page)).some((l) => /^exit=/.test(l))).toBe(false);
  await tickUntil(page, /^exit=\d+$/);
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
  expect(await tickUntil(page, /^exit=\d+$/)).toBeLessThan(40);
  await expect(out(page)).toContainText('Connection successfully activated (D-Bus active path: /org/freedesktop/NetworkManager/ActiveConnection/');
  await expect(out(page)).toContainText('exit=0');
  // DHCP 本來就拿得到：DORA 那一秒之後
  await open(page, 'l04');
  await pick(page, 'pc-1', '終端機');
  await typeCmd(page, 'clear', 'sudo nmcli connection up netplan-eth0; echo "exit=$?"');
  const t = await tickUntil(page, /^exit=0$/, 0.1);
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

test('dig 的 OPT、AUTHORITY 與 MSG SIZE：Google 512、HiNet 帶 COOKIE，查不到的時候 AUTHORITY 是區域的 SOA，WHEN 是 Jan 05', async ({ page }) => {
  await boot(page);
  await open(page, 'l20');
  await pick(page, 'hq-pc', '終端機');
  await typeCmd(page, 'clear', 'dig www.example.com');
  let ls = await lines(page);
  const h = ls.indexOf(';; flags: qr rd ra ad; QUERY: 1, ANSWER: 1, AUTHORITY: 0, ADDITIONAL: 1');
  expect(h).toBeGreaterThan(0);
  // 標頭後面空一行才是 OPT PSEUDOSECTION，接著不空行就是 QUESTION
  expect(ls[h + 1].trim()).toBe('');
  expect(ls.slice(h + 2, h + 5)).toEqual([';; OPT PSEUDOSECTION:', '; EDNS: version: 0, flags:; udp: 512', ';; QUESTION SECTION:']);
  expect(ls.some((l) => /^;; WHEN: \w{3} Jan 05 \d\d:\d\d:\d\d CST 2026$/.test(l))).toBe(true);
  expect(ls).toContain(';; MSG SIZE  rcvd: 60');
  // 名稱不存在：AUTHORITY 是根的 SOA（「.」）
  await typeCmd(page, 'clear', 'dig nosuch-k15.invalid');
  ls = await lines(page);
  expect(ls).toContain(';; flags: qr rd ra ad; QUERY: 1, ANSWER: 0, AUTHORITY: 1, ADDITIONAL: 1');
  expect(ls).toContain(';; AUTHORITY SECTION:');
  expect(ls.some((l) => /^\.\t+86400\tIN\tSOA\ta\.root-servers\.net\. nstld\.verisign-grs\.com\. \d{10} 1800 900 604800 86400$/.test(l))).toBe(true);
  // HiNet：udp 1232 加上伺服器的 COOKIE；查不到的網域是那個區域的 SOA，最多快取 3600 秒
  await typeCmd(page, 'clear', 'dig @168.95.1.1 nosuch.example.com');
  ls = await lines(page);
  expect(ls).toContain('; EDNS: version: 0, flags:; udp: 1232');
  expect(ls.some((l) => /^; COOKIE: [0-9a-f]{16}01000000[0-9a-f]{24} \(good\)$/.test(l))).toBe(true);
  expect(ls.some((l) => /^example\.com\.\t+1800\tIN\tSOA\telliott\.ns\.cloudflare\.com\. dns\.cloudflare\.com\. \d+ 10000 2400 604800 1800$/.test(l))).toBe(true);
  // dig soa 問公共 DNS：真的區域回它的 SOA
  await typeCmd(page, 'clear', 'dig @1.1.1.1 example.com soa');
  await expect(out(page)).toContainText('status: NOERROR');
  await expect(out(page)).toContainText('elliott.ns.cloudflare.com. dns.cloudflare.com.');
  await expect(out(page)).not.toContainText('undefined');
});

test('Wikipedia：80 是 HAProxy 轉到 https，443 是 ATS；反查是 text-lb.eqsin.wikimedia.org', async ({ page }) => {
  await boot(page);
  await open(page, 'l20');
  await pick(page, 'hq-pc', '終端機');
  await typeCmd(page, 'clear', 'curl -sI http://www.wikipedia.org');
  await tickUntil(page, /^server: HAProxy$/, 0.1, 20);
  let ls = await lines(page);
  expect(ls).toContain('HTTP/1.1 301 Moved Permanently');
  expect(ls).toContain('location: https://www.wikipedia.org/');
  await typeCmd(page, 'clear', 'curl -sI https://www.wikipedia.org');
  await tickUntil(page, /^server: ATS\//, 0.1, 20);
  ls = await lines(page);
  expect(ls).toContain('HTTP/2 200 '); // ALPN 挑 h2（第 67 階段 (m5)）
  expect(ls.some((l) => /^server: ATS\/9\.2\.\d+$/.test(l))).toBe(true);
  await typeCmd(page, 'clear', 'dig +short www.wikipedia.org');
  ls = await lines(page);
  const ip = ls.find((l) => /^\d+\.\d+\.\d+\.\d+$/.test(l));
  expect(ls).toContain('dyna.wikimedia.org.');
  await typeCmd(page, 'clear', `dig -x ${ip} +short`);
  await expect(out(page)).toContainText('text-lb.eqsin.wikimedia.org.');
});

test('Catalyst 2960-CX：show version 的開頭是 sysDescr 那四行與真的映像檔名；SNMP 的 ifIndex 照 Cisco 的編法、IP-MIB 的 ipForwarding', async ({ page }) => {
  await boot(page);
  await open(page, 'l43', false);
  await pick(page, 'core', 'CLI');
  await typeCmd(page, 'show version');
  let ls = await lines(page);
  const v = ls.findIndex((l) => l.startsWith('Cisco IOS Software, C2960CX Software (C2960CX-UNIVERSALK9-M), Version 15.2(7)E'));
  expect(v).toBeGreaterThan(-1);
  expect(ls[v + 1]).toBe('Technical Support: http://www.cisco.com/techsupport');
  expect(ls[v + 2]).toMatch(/^Copyright \(c\) 1986-20\d\d by Cisco Systems, Inc\.$/);
  expect(ls[v + 3]).toMatch(/^Compiled \w{3} \d\d-\w{3}-\d\d \d\d:\d\d by mcpre$/);
  expect(ls.some((l) => /^System image file is "flash:c2960cx-universalk9-mz\.152-7\.E\d+\.bin"$/.test(l))).toBe(true);
  // 打開 SNMP v2c，從網管伺服器問
  await page.evaluate(() => { const app = window.linkup; Object.assign(app.state.devices.core.mgmt, { snmp: 'v2c', community: 'public' }); app.changed(); app.settleNow(); });
  await pick(page, 'nms', '終端機');
  await typeCmd(page, 'clear', 'snmpwalk -v2c -c public 10.0.50.2 ifDescr');
  await tickUntil(page, /= STRING: Null0$/, 0.1, 20);
  ls = await lines(page);
  expect(ls).toContain('IF-MIB::ifDescr.1 = STRING: Vlan1');
  expect(ls).toContain('IF-MIB::ifDescr.10101 = STRING: GigabitEthernet0/1');
  expect(ls).toContain('IF-MIB::ifDescr.10501 = STRING: Null0');
  await typeCmd(page, 'clear', 'snmpget -v2c -c public 10.0.50.2 ipForwarding.0 ipDefaultTTL.0 ipReasmTimeout.0');
  await tickUntil(page, /^IP-MIB::ipReasmTimeout\.0 = /, 0.1, 20);
  ls = await lines(page);
  expect(ls.slice(-3)).toEqual(['IP-MIB::ipForwarding.0 = INTEGER: notForwarding(2)', 'IP-MIB::ipDefaultTTL.0 = INTEGER: 255', 'IP-MIB::ipReasmTimeout.0 = INTEGER: 30']);
});
