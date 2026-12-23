// 第 67 階段：第 66 階段查到的 26 項（做了 16 項）。curl -v 的 HTTP/2 與票、Wikipedia 的轉址，IOS XE 的 show ip arp、NX-OS 的 show version，
// dig、nslookup、host 照線路上的回答印，Wi-Fi 的 nmcli connection up 與 journal 的欄位，主機名稱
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
/** 一直讓模擬時間往前走，直到畫面上有一行符合 re（打的指令那一行也算，所以 re 要錨定）；回傳走了幾秒 */
async function tickUntil(page, re, step = 0.25, max = 120) {
  let t = 0;
  for (; t < max; t += step) {
    if (await out(page).evaluate((e, s) => [...e.children].some((c) => new RegExp(s).test(c.textContent)), re.source)) return t;
    await tick(page, step);
  }
  return t;
}
const lines = (page) => page.locator('#panel .term-out > *').evaluateAll((es) => es.map((e) => e.textContent));
/** clear 之後打一個指令（馬上有結果的），回傳它印的每一行 */
async function ask(page, cmd) {
  await typeCmd(page, 'clear', cmd);
  await expect(out(page).locator('> *').first()).toContainText(cmd);
  return (await lines(page)).slice(1);
}

test('curl -v：ALPN 挑 h2、TLS 1.3 的票在要求之後印；www.wikipedia.org 的其他路徑轉到 en.wikipedia.org', async ({ page }) => {
  await boot(page);
  await open(page, 'l20');
  await pick(page, 'hq-pc', '終端機');
  await typeCmd(page, 'clear', 'curl -v https://www.wikipedia.org/ -o /dev/null');
  await tickUntil(page, /^< HTTP\/2 200 $/, 0.1, 20);
  const ls = await lines(page), at = (l) => ls.indexOf(l);
  expect(ls).toContain('* ALPN: server accepted h2');
  expect(at('* using HTTP/2')).toBeLessThan(at('> GET / HTTP/2'));
  expect(ls).toContain('* [HTTP/2] [1] [:authority: www.wikipedia.org]');
  const tk = at('* TLSv1.3 (IN), TLS handshake, Newsession Ticket (4):');
  expect(tk).toBeGreaterThan(at('> GET / HTTP/2'));
  expect(tk).toBeLessThan(at('< HTTP/2 200 '));
  await typeCmd(page, 'clear', 'curl -sIL https://www.wikipedia.org/wiki/Router');
  await tickUntil(page, /^content-language: en$/, 0.1, 20);
  const l2 = await lines(page);
  expect(l2).toContain('HTTP/2 301 ');
  expect(l2).toContain('location: https://en.wikipedia.org/wiki/Router');
  expect(l2.filter((l) => l === 'HTTP/2 200 ')).toHaveLength(1);
});

test('dig、nslookup、host 照線路上的回答印：.local 與不遞迴的警告、反查、NODATA、NXDOMAIN 的 SOA', async ({ page }) => {
  await boot(page);
  await open(page, 'l71');
  await pick(page, 'pc-a', '終端機');
  const a = await ask(page, 'dig www.corp.local'), g = a.indexOf(';; Got answer:');
  expect(a.slice(g + 1, g + 3)).toEqual([';; WARNING: .local is reserved for Multicast DNS', ';; You are currently testing what happens when an mDNS query is leaked to DNS']);
  expect(a[a.indexOf(';; flags: qr aa rd; QUERY: 1, ANSWER: 2, AUTHORITY: 0, ADDITIONAL: 1') + 1]).toBe(';; WARNING: recursion requested but not available');
  expect(await ask(page, 'dig @10.0.2.53 -x 10.0.2.20')).toContain('20.2.0.10.in-addr.arpa.\t3600\tIN\tPTR\tweb.corp.local.');
  const nx = await ask(page, 'dig nope.corp.local');
  expect(nx.some((l) => /status: NXDOMAIN/.test(l))).toBe(true);
  expect(nx).toContain('corp.local.\t\t300\tIN\tSOA\tns1.corp.local. hostmaster.corp.local. 1 3600 600 604800 300');
  const nd = await ask(page, 'dig corp.local');
  expect(nd.some((l) => /status: NOERROR/.test(l))).toBe(true);
  expect(nd).toContain(';; flags: qr aa rd; QUERY: 1, ANSWER: 0, AUTHORITY: 1, ADDITIONAL: 1');
  expect(await ask(page, 'nslookup corp.local')).toContain("*** Can't find corp.local: No answer");
  expect((await ask(page, 'host corp.local'))[0]).toBe('corp.local mail is handled by 10 mail.corp.local.');
  expect(await ask(page, 'host -t mx www.corp.local')).toContain('www.corp.local has no MX record');
});

test('dig 的 ad：Google 對有簽章的 example.com 有，HiNet 沒有；簽章過期是 SERVFAIL，nslookup 印 Got SERVFAIL reply', async ({ page }) => {
  await boot(page);
  await open(page, 'l20');
  await pick(page, 'hq-pc', '終端機');
  expect(await ask(page, 'dig example.com')).toContain(';; flags: qr rd ra ad; QUERY: 1, ANSWER: 1, AUTHORITY: 0, ADDITIONAL: 1');
  expect(await ask(page, 'dig @168.95.1.1 example.com')).toContain(';; flags: qr rd ra; QUERY: 1, ANSWER: 1, AUTHORITY: 0, ADDITIONAL: 1');
  expect(await ask(page, 'dig www.wikipedia.org')).toContain(';; flags: qr rd ra; QUERY: 1, ANSWER: 2, AUTHORITY: 0, ADDITIONAL: 1');
  await open(page, 'l212', false);
  await pick(page, 'cg', '終端機');
  const n = await ask(page, 'nslookup www.corp.example');
  expect(n[0]).toBe(';; Got SERVFAIL reply from 8.8.8.8');
  expect(n).toContain("** server can't find www.corp.example: SERVFAIL");
});

test('沒有連上的 Wi-Fi 是 disconnected；nmcli connection up 等到失敗，照 Hint 打 journalctl 看得到每一步；密碼改對了連得上', async ({ page }) => {
  await boot(page);
  await open(page, 'l33');
  await page.evaluate(() => { const app = window.linkup, w = app.state.devices.nb.ifaces.find((i) => i.id === 'wlan0').wifi; app.oldPw = w.pass; w.pass = 'nope'; app.changed(); app.settleNow(); });
  await pick(page, 'nb', '終端機');
  expect(await ask(page, 'nmcli device')).toContainEqual(expect.stringMatching(/^wlan0 {3}wifi {6}disconnected {12}--$/));
  // 802.1X 沒過：25 秒之後要密碼，nmcli 沒加 --ask
  await typeCmd(page, 'clear', 'sudo nmcli connection up netplan-wlan0-Corp');
  const t = await tickUntil(page, /^Error: /, 0.5, 60);
  expect(t).toBeGreaterThan(24);
  expect(t).toBeLessThan(27);
  const ls = await lines(page), k = ls.indexOf("Passwords or encryption keys are required to access the wireless network 'Corp'.");
  expect(ls[k + 1]).toBe("Warning: password for '802-1x.identity' not given in 'passwd-file' and nmcli cannot ask without '--ask' option.");
  expect(ls[k + 2]).toBe('Error: Connection activation failed: Secrets were required, but not provided');
  const hint = /^Hint: use '(journalctl -xe NM_CONNECTION=\S+ \+ NM_DEVICE=wlan0)' to get more details\.$/.exec(ls[k + 3]);
  expect(hint).not.toBeNull();
  const j = await ask(page, `sudo ${hint[1]} --no-pager -o cat`);
  expect(j.some((l) => /device \(wlan0\): Activation: \(wifi\) association took too long$/.test(l))).toBe(true);
  expect(j.at(-1)).toMatch(/device \(wlan0\): state change: failed -> disconnected/);
  // 等的時候密碼改對了：連得上
  await typeCmd(page, 'clear', 'sudo nmcli connection up netplan-wlan0-Corp');
  await tick(page, 5);
  await page.evaluate(() => { const app = window.linkup; app.state.devices.nb.ifaces.find((i) => i.id === 'wlan0').wifi.pass = app.oldPw; app.changed(); app.settleNow(); });
  expect(await tickUntil(page, /^Connection successfully activated/, 0.5, 60)).toBeLessThan(10);
  expect(await ask(page, 'nmcli device')).toContainEqual(expect.stringMatching(/^wlan0 {3}wifi {6}connected {15}netplan-wlan0-Corp$/));
});

test('IOS XE 的 show ip arp 有介面的全名；NX-OS 的 show version 照實機的區塊', async ({ page }) => {
  await boot(page);
  await open(page, 'l171');
  await pick(page, 'pe1', 'CLI');
  await typeCmd(page, 'show ip arp');
  await expect(out(page)).toContainText('Protocol  Address          Age (min)  Hardware Addr   Type   Interface');
  expect(await lines(page)).toContainEqual(expect.stringMatching(/^Internet {2}10\.0\.12\.1 {15}- {3}[0-9a-f.]{14} {2}ARPA {3}GigabitEthernet0\/0\/0$/));
  await open(page, 'l202');
  await pick(page, 'l1', 'CLI');
  await typeCmd(page, 'show version');
  await expect(out(page)).toContainText('Cisco Nexus Operating System (NX-OS) Software');
  const ls = await lines(page), v = ls.indexOf('Cisco Nexus Operating System (NX-OS) Software');
  expect(ls[v + 1]).toBe('TAC support: http://www.cisco.com/tac');
  expect(ls).toContain('  NXOS: version 10.3(4a) [Maintenance Release]');
});

test('名稱裡只有數字的主機用設備的代號當主機名稱；NetworkManager 的 journal 帶 NM_DEVICE', async ({ page }) => {
  await boot(page);
  await open(page, 'l219', false);
  await pick(page, 'eng1', '終端機');
  expect(await ask(page, 'hostname')).toEqual(['eng1']);
  await open(page, 'l71');
  await pick(page, 'pc-a', '終端機');
  const j = await ask(page, 'sudo journalctl NM_DEVICE=eth0 -n 1 -o verbose --no-pager');
  for (const f of ['    NM_DEVICE=eth0', '    NM_LOG_LEVEL=INFO', '    NM_LOG_DOMAINS=DEVICE', '    _TRANSPORT=journal']) expect(j).toContain(f);
  expect(j.some((l) => /^ {4}NM_CONNECTION=/.test(l))).toBe(false);
});
