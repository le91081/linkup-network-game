// 第 46 階段：NGFW —— DoH 繞過 DNS 過濾與 FortiSandbox（6-24）、郵件過濾（6-25）。兩種螢幕大小都跑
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
const panel = (page) => page.locator('#panel');
async function addProfile(page, title, name) {
  const add = page.locator('#panel .card', { hasText: title }).locator('input');
  await add.fill(name);
  await add.press('Enter');
}

test('6-24：BYOD 的 Firefox 用 DoH 繞過 DNS 過濾；應用程式控管擋 DNS.Over.HTTPS、FortiSandbox 改 inline（圖形介面）', async ({ page }) => {
  await boot(page);
  await open(page, 'l214');
  await expect(page.locator('#topbar')).toContainText('6-24');
  expect(await runAll(page)).toEqual([false, true, false, true, true, true]);
  await pick(page, 'pc2', '網路設定');
  await expect(page.locator('#panel .doh-card')).toContainText('mozilla.cloudflare-dns.com');
  await pick(page, 'pc2', '終端機');
  await typeCmd(page, 'dig lucky-spin.example');
  await expect(out(page)).toContainText('208.91.112.55');
  // FortiGate 的安全設定檔
  await pick(page, 'fg', '安全設定檔');
  await addProfile(page, '新增應用程式控管清單', 'block-doh');
  await page.locator('#panel .card.appList-prof', { hasText: 'block-doh' }).getByText('DNS.Over.HTTPS（應用程式 47816）').click();
  const av = page.locator('#panel .card.av-prof', { hasText: 'corp-av' });
  await expect(av).toContainText('事後分析');
  await av.locator('.field', { hasText: 'fortisandbox-mode' }).locator('select').selectOption('inline');
  await expect(page.locator('#panel')).toContainText('inline 模式還要在下面的「FortiSandbox」卡片打開 inline 掃描');
  const fsb = page.locator('#panel .fsb-card');
  await expect(fsb).toContainText('已連線');
  await fsb.getByText('inline 掃描 (inline-scan)').click();
  expect(await page.evaluate(() => { const d = window.linkup.state.devices.fg; return [d.appList['block-doh'].apps, d.av['corp-av'].sandbox, d.fsb.inline]; })).toEqual([[47816], 'inline', true]);
  expect(await scan(page, '#panel', 'FortiGate 的安全設定檔（應用程式 ID、FortiSandbox）')).toEqual([]);
  // 政策 #1：掛上應用程式控管、SSL 檢查改 certificate-inspection
  await page.evaluate(() => { const app = window.linkup, p = app.state.devices.fg.policies[0]; p.app = 'block-doh'; p.ssl = 'certificate-inspection'; app.settleNow(); });
  expect(await runAll(page)).toEqual([true, true, true, true, true, true]);
});

test('6-25：釣魚信照樣進來、請款單被 DNSBL 丟掉；釣魚網址、tag、允許清單（圖形介面），信箱看得到標記過的主旨', async ({ page }) => {
  await boot(page);
  await open(page, 'l215');
  await expect(page.locator('#topbar')).toContainText('6-25');
  expect(await runAll(page)).toEqual([false, true, true, false, true, false, true]);
  await pick(page, 'fw', '安全設定檔');
  const ef = page.locator('#panel .card.ef-prof', { hasText: 'corp-mail' });
  await ef.getByText('FortiGuard 的釣魚網址（信裡的連結）（spamfsphish）').click();
  await ef.locator('.field', { hasText: 'SMTP 的動作' }).locator('select').selectOption('tag');
  await page.locator('#panel .ef-bal').getByRole('button', { name: '新增清單' }).click();
  const bal = page.locator('#panel .ef-bal');
  await bal.locator('input[placeholder^="寄件者"]').fill('*@supplier.example');
  await bal.getByRole('button', { name: '加入' }).click();
  await ef.locator('.field', { hasText: 'spam-bwl-table' }).locator('select').selectOption('1');
  await expect(ef).toContainText('還要勾「自己的允許 / 封鎖清單 (spambal)」');
  await ef.getByText('自己的允許 / 封鎖清單 (block-allow-list)（spambal）').click();
  expect(await page.evaluate(() => { const d = window.linkup.state.devices.fw, p = d.ef['corp-mail']; return [p.action, p.bal, p.opts.includes('spamfsphish'), p.opts.includes('spambal'), d.efBal[1].entries]; }))
    .toEqual(['tag', 1, true, true, [{ pattern: '*@supplier.example', action: 'clear' }]]);
  expect(await scan(page, '#panel', 'HQ-FW 的郵件過濾與允許清單')).toEqual([]);
  expect(await runAll(page)).toEqual([true, true, true, true, true, true, true]);
  await pick(page, 'mx', '郵件伺服器');
  await expect(panel(page)).toContainText('Spam 恭喜中獎');
  await expect(panel(page)).toContainText('被標記的原因');
  expect(await scan(page, '#panel', '郵件伺服器的信箱（標記過的信）')).toEqual([]);
});
