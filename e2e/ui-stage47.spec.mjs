// 第 47 階段：DDoS —— 業者的 Flowspec 與清洗中心、FortiGate 的連線表滿了（6-26）。兩種螢幕大小都跑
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
// 觀察題（ask）不算：只跑會動到網路的目標
const runAll = async (page) => page.evaluate(async () => {
  const app = window.linkup, sim = app.engine;
  sim.settle(app.state);
  return app.level.objectives.filter((o) => o.type !== 'ask').map((o) => (o.type === 'check' ? o.test(app.state) === true : sim.runObjective(app.state, o).pass));
});
const out = (page) => page.locator('#panel .term-out');

test('6-26：連線表滿了、專線被反射放大灌滿；業者入口送 Flowspec 規則（圖形介面）、wan1 的 DoS 政策', async ({ page }) => {
  await boot(page);
  await open(page, 'l216');
  await expect(page.locator('#topbar')).toContainText('6-26');
  expect(await runAll(page)).toEqual([false, false, false, true, true]);
  await pick(page, 'fw', 'CLI');
  await typeCmd(page, 'diagnose sys session stat');
  await expect(out(page)).toContainText('session_count=700000');
  await expect(out(page)).toContainText('已經滿了');
  // 業者的 DDoS 防護入口：先寫錯成別人的網段，再改成 API 的 /32
  await pick(page, 'inet', 'DDoS 防護');
  await expect(page.locator('#panel')).toContainText('192.0.2.0/24');
  await page.locator('#panel .fs-card').getByRole('button', { name: '新增規則' }).click();
  const rule = page.locator('#panel .fs-rule').first();
  const dst = rule.locator('.field', { hasText: '目的位址' }).locator('input');
  await dst.fill('198.51.100.0/24');
  await dst.press('Enter');
  await expect(rule).toContainText('業者不接受這條規則');
  await dst.fill('192.0.2.20/32');
  await dst.press('Enter');
  const sp = rule.locator('.field', { hasText: '來源埠' }).locator('input');
  await sp.fill('53');
  await sp.press('Enter');
  await expect(rule).toContainText('192.0.2.20/32 UDP 來源埠 53 → 丟棄');
  await expect(rule).not.toContainText('業者不接受');
  await expect(page.locator('#panel')).toContainText('在業者這裡就處理掉了');
  expect(await scan(page, '#panel', '業者的 DDoS 防護入口（Flowspec、清洗中心、攻擊清單）')).toEqual([]);
  expect(await runAll(page)).toEqual([false, false, false, true, true]);
  // FortiGate：wan1 的 DoS 政策把 SYN flood 擋在進來的介面
  await pick(page, 'fw', 'CLI');
  await typeCmd(page, 'config firewall DoS-policy', 'edit 1', 'set interface "wan1"', 'config anomaly', 'edit "tcp_syn_flood"', 'set status enable', 'set action block', 'set threshold 2000', 'next', 'end', 'next', 'end', 'diagnose sys session stat');
  await expect(out(page)).toContainText('session_count=0');
  expect(await runAll(page)).toEqual([true, true, true, true, true]);
});

test('6-26：另一條路 —— 打開清洗中心，兩種攻擊都在業者那裡濾掉', async ({ page }) => {
  await boot(page);
  await open(page, 'l216');
  await pick(page, 'inet', 'DDoS 防護');
  const sc = page.locator('#panel .scrub-card');
  await sc.getByText('啟用清洗').click();
  await expect(sc).toContainText('清洗中');
  await expect(page.locator('#panel')).toContainText('清洗中心濾掉了');
  expect(await runAll(page)).toEqual([true, true, true, true, true]);
});
