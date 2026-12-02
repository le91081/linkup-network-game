// 第 48 階段：MACsec（MKA）與 TrustSec（SGT、inline tagging、SGACL）（6-27）。兩種螢幕大小都跑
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

test('6-27：只開一端的 MACsec 讓 B 棟斷線；B 棟補上 MKA、兩端 cts manual，SGACL 擋下攝影機', async ({ page }) => {
  await boot(page);
  await open(page, 'l217');
  await expect(page.locator('#topbar')).toContainText('6-27');
  expect(await runAll(page)).toEqual([false, false, false, true, true, false]);
  // A 棟：MKA 是 Pending，安全頁籤的卡片寫出原因
  await pick(page, 'a', '安全');
  const card = page.locator('#panel .cts-card');
  await expect(card).toContainText('MKA 沒有建立，資料一律丟掉');
  await expect(card).toContainText('30 → 10：DENY-ALL');
  expect(await scan(page, '#panel', 'A 棟核心的安全頁籤（MACsec 與 TrustSec）')).toEqual([]);
  await pick(page, 'a', 'CLI');
  await typeCmd(page, 'enable', 'show mka sessions');
  await expect(out(page)).toContainText('Pending');
  // B 棟：MACsec
  await pick(page, 'b', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'key chain BLDG-KC macsec', 'key 01', 'cryptographic-algorithm aes-128-cmac', 'key-string 9f3c1a7e5b2d4c6f8a0e1b3d5f7a9c2e', 'exit', 'exit',
    'mka policy BLDG-MKA', 'macsec-cipher-suite gcm-aes-128', 'exit', 'interface Te1/1/1', 'macsec network-link', 'mka policy BLDG-MKA', 'mka pre-shared-key key-chain BLDG-KC', 'end', 'show mka sessions');
  await expect(out(page)).toContainText('Secured');
  expect(await runAll(page)).toEqual([true, true, true, false, false, false]);
  // 兩端 inline tagging
  await typeCmd(page, 'configure terminal', 'interface Te1/1/1', 'cts manual', 'policy static sgt 2 trusted', 'end');
  await pick(page, 'a', 'CLI');
  await typeCmd(page, 'configure terminal', 'interface Te1/1/1', 'cts manual', 'policy static sgt 2 trusted', 'end');
  expect(await runAll(page)).toEqual([true, true, true, true, true, true]);
  await typeCmd(page, 'show cts role-based counters');
  await expect(out(page)).toHaveText(/30\s+10\s+0\s+[1-9]/);
  await pick(page, 'a', '安全');
  await expect(page.locator('#panel .cts-card')).toContainText('MKA Secured');
});
