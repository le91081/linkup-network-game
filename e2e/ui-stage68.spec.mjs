// 第 68 階段：第 67 階段查到的 5 項。nslookup / host 指定伺服器、不遞迴的 DNS 回 REFUSED、dig 的輸出選項與好幾個名稱、
// NX-OS 的 show ip arp、同一關裡一樣的主機名稱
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
/** clear 之後打一個指令（馬上有結果的），回傳它印的每一行（不含 ↳ 的說明） */
async function ask(page, cmd) {
  await typeCmd(page, 'clear', cmd);
  await expect(out(page).locator('> *').first()).toContainText(cmd);
  return (await page.locator('#panel .term-out > *').evaluateAll((es) => es.map((e) => e.textContent))).slice(1).filter((l) => !/^\s*↳/.test(l));
}
const A1 = 'www.example.com.\t300\tIN\tA\t93.184.216.34', A2 = 'example.com.\t\t300\tIN\tA\t93.184.216.34';

test('nslookup 與 host 指定伺服器；不遞迴的 DNS 對別的名稱回 REFUSED，nslookup 先說 recursion not available', async ({ page }) => {
  await boot(page);
  await open(page, 'l20');
  await pick(page, 'hq-pc', '終端機');
  expect((await ask(page, 'nslookup www.example.com dns.google')).slice(0, 2)).toEqual(['Server:\t\tdns.google', 'Address:\t8.8.8.8#53']);
  expect((await ask(page, 'host www.example.com 1.1.1.1')).slice(0, 3)).toEqual(['Using domain server:', 'Name: 1.1.1.1', 'Address: 1.1.1.1#53']);
  await open(page, 'l71');
  await pick(page, 'pc-a', '終端機');
  const d = await ask(page, 'dig www.example.com');
  expect(d.some((l) => /status: REFUSED/.test(l))).toBe(true);
  expect(d).toContain('; EDE: 18 (Prohibited)');
  const n = await ask(page, 'nslookup www.example.com');
  expect(n[0]).toBe(';; Got recursion not available from 10.0.2.53');
  expect(n).toContain("** server can't find www.example.com: REFUSED");
});

test('dig 的輸出選項與好幾個名稱：+noall +answer、+short、管線、打錯的選項', async ({ page }) => {
  await boot(page);
  await open(page, 'l20');
  await pick(page, 'hq-pc', '終端機');
  expect(await ask(page, 'dig +noall +answer www.example.com example.com')).toEqual([A1, A2]);
  expect(await ask(page, 'dig www.example.com example.com +short')).toEqual(['93.184.216.34', '93.184.216.34']);
  const two = await ask(page, 'dig www.example.com example.com');
  expect(two.filter((l) => /<<>> DiG/.test(l))).toHaveLength(1);
  expect(two.filter((l) => l === ';; Got answer:')).toHaveLength(2);
  expect(await ask(page, 'dig +nocmd +nocomments +nostats +noquestion www.example.com')).toEqual([A1]);
  // 管線：記錄進 awk；打錯的選項寫到 stderr，$? 是 1
  expect(await ask(page, "dig +noall +answer www.example.com example.com | awk '{print $5}' | sort -u")).toEqual(['93.184.216.34']);
  const bad = await ask(page, 'dig +anwser example.com 2>/dev/null; echo "rc=$?"');
  expect(bad).toEqual(['rc=1']);
  expect((await ask(page, 'dig +anwser example.com'))[0]).toBe('Invalid option: +anwser');
  // 記錄用 Tab 對齊，不折行、不擠出面板
  await ask(page, 'dig +noall +answer www.example.com');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('NX-OS 的 show ip arp：Flags 的說明、context default、vrf all、租戶的 VRF', async ({ page }) => {
  await boot(page);
  await open(page, 'l204');
  await pick(page, 'l1', 'CLI');
  await typeCmd(page, 'show ip arp');
  await expect(out(page)).toContainText('Flags: * - Adjacencies learnt on non-active FHRP router');
  await expect(out(page)).toContainText('IP ARP Table for context default');
  await expect(out(page)).toContainText(/10\.0\.1\.0 +00:\d\d:\d\d +[0-9a-f.]{14} +Ethernet1\/49/);
  await expect(out(page)).not.toContainText('ARPA');
  await typeCmd(page, 'show ip arp vrf all');
  await expect(out(page)).toContainText('IP ARP Table for all contexts');
  await typeCmd(page, 'show ip arp vrf TENANT-A');
  await expect(out(page)).toContainText('IP ARP Table for context TENANT-A');
});

test('同一關裡一樣的主機名稱：業務 PC 是 pc-s、研發 PC 是 pc-r，提示字元分得出來', async ({ page }) => {
  await boot(page);
  await open(page, 'l08');
  await pick(page, 'pc-s', '終端機');
  await expect(page.locator('#panel .prompt')).toHaveText('user@pc-s:~$');
  expect(await ask(page, 'hostname')).toEqual(['pc-s']);
  await pick(page, 'pc-r', '終端機');
  await expect(page.locator('#panel .prompt')).toHaveText('user@pc-r:~$');
  expect(await ask(page, 'cat /etc/hostname')).toEqual(['pc-r']);
});
