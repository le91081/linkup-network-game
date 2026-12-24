// 第 69 階段：第 68 階段查到的 2 項。IOS 的 show ip arp 與 VRF、dig 的 +tcp、+norecurse、+trace 與網際網路上的權威伺服器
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
const A1 = 'www.example.com.\t300\tIN\tA\t93.184.216.34';
const received = (ls) => ls.map((l) => /^;; Received (\d+) bytes from ([\d.]+)#53\((.+)\) in \d+ ms$/.exec(l)).filter(Boolean);

test('IOS 的 show ip arp：沒寫 vrf 只有全域路由表，VRF 的要指定，也可以只看一個位址', async ({ page }) => {
  await boot(page);
  await open(page, 'l171');
  await pick(page, 'pe1', 'CLI');
  await typeCmd(page, 'show ip arp');
  await expect(out(page)).toContainText('Protocol  Address');
  await expect(out(page)).toContainText(/筆在 VRF 裡/);
  await expect(out(page)).not.toContainText('172.16.1.1');
  await typeCmd(page, 'show ip arp vrf CUST-A');
  await expect(out(page)).toContainText(/Internet {2}172\.16\.1\.1 .*GigabitEthernet0\/0\/1/);
  await typeCmd(page, 'show ip arp vrf NOPE');
  await expect(out(page)).toContainText('沒有 NOPE 這個 VRF');
});

test('dig +tcp 與 +norecurse：TCP 53、旗標沒有 rd、快取裡沒有就不替人問', async ({ page }) => {
  await boot(page);
  await open(page, 'l20');
  await pick(page, 'hq-pc', '終端機');
  const t = await ask(page, 'dig +tcp www.example.com');
  expect(t).toContain(A1);
  expect(t).toContain(';; SERVER: 8.8.8.8#53(8.8.8.8) (TCP)');
  expect((await ask(page, 'dig +tcp @93.184.216.34 example.com'))[0]).toBe(';; Connection to 93.184.216.34#53(93.184.216.34) for example.com failed: connection refused.');
  const n = await ask(page, 'dig +norecurse @8.8.8.8 mx.partner.com');
  expect(n.some((l) => /status: SERVFAIL/.test(l))).toBe(true);
  expect(n.some((l) => /^;; flags: qr ra;/.test(l))).toBe(true);
  expect(await ask(page, 'dig +norecurse +noall +authority @168.95.1.1 mx.partner.com')).toHaveLength(13);
});

test('dig +trace：根 → com → example.com，直接問根伺服器，內部的名稱在根就沒有了', async ({ page }) => {
  await boot(page);
  await open(page, 'l20');
  await pick(page, 'hq-pc', '終端機');
  const t = await ask(page, 'dig +trace www.example.com'), r = received(t);
  expect(r.map((m) => +m[1])).toEqual([525, 1175, 510, 167]);
  expect(r[3][3]).toMatch(/\.ns\.cloudflare\.com$/);
  expect(t).toContain(A1);
  expect(t).toContain('com.\t\t\t172800\tIN\tNS\ta.gtld-servers.net.');
  await expect(out(page)).toContainText('根 → com → example.com');
  // 簽章很長：在面板裡折行，不會把整頁或終端機撐寬（NS 那幾行照欄位排，窄的面板裡可以左右捲）
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(await page.evaluate(() => document.querySelector('#panel .term-out').scrollWidth)).toBeLessThan(700);
  // 管線照樣可以用
  expect(await ask(page, 'dig +trace +nodnssec www.example.com | grep -c Received')).toEqual(['4']);
  const root = await ask(page, 'dig @a.root-servers.net www.example.com');
  expect(root).toContain(';; flags: qr rd; QUERY: 1, ANSWER: 0, AUTHORITY: 13, ADDITIONAL: 14');
  expect(root).toContain(';; WARNING: recursion requested but not available');
  expect(received(await ask(page, 'dig +trace erp.corp.local'))).toHaveLength(2);
  await expect(out(page)).toContainText('沒有 .local 這個 TLD');
  // 權威伺服器是真的在網際網路上：ping 得到
  await typeCmd(page, 'clear', 'ping -c 1 a.root-servers.net');
  await page.evaluate(() => { const a = window.linkup; for (let k = 0; k < 40 && (a.jobs || {})['hq-pc']; k++) a.tick(1); });
  await expect(out(page)).toContainText('PING a.root-servers.net (198.41.0.4)');
  await expect(out(page)).toContainText('1 received');
});

test('dig +trace 走不過去：防火牆只讓內部 DNS 出去、DNS 過濾、自己架的權威伺服器', async ({ page }) => {
  await boot(page);
  await open(page, 'l178');
  await pick(page, 'pc-1', '終端機');
  const b = await ask(page, 'dig +trace www.example.com');
  expect(b.filter((l) => /^;; communications error to [\d.]+#53: timed out$/.test(l))).toHaveLength(13);
  expect(b).toContain(';; no servers could be reached');
  expect(await ask(page, 'dig +short www.example.com')).toEqual(['93.184.216.34']);
  await open(page, 'l133');
  await pick(page, 'pc1', '終端機');
  expect((await ask(page, 'dig +trace login.micr0soft-verify.example')).some((l) => /\t208\.91\.112\.55$/.test(l))).toBe(true);
  await expect(out(page)).toContainText('DNS 過濾');
  await open(page, 'l212');
  await pick(page, 'cg', '終端機');
  const c = await ask(page, 'dig +trace www.corp.example'), r = received(c);
  expect(r).toHaveLength(4);
  expect(r[3][3]).toMatch(/^ns[12]\.corp\.example$/);
  expect(c.some((l) => /^corp\.example\.\t\t3600\tIN\tDS\t31877 13 2 /.test(l))).toBe(true);
});
