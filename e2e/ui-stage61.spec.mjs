// 第 61 階段：UCS 的韌體升級與備份（4-14）。兩種螢幕大小都跑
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
  return app.level.objectives.map((o) => (o.type === 'check' ? o.test(app.state) === true : o.type === 'ask' ? false : sim.runObjective(app.state, o).pass));
});
const sec = (page, name) => page.locator('#panel .ucs-nav button', { hasText: name }).click();
const tick = (page, n) => page.evaluate((n) => window.linkup.tick(n), n);

test('4-14：先設定 Password Encryption Key、做兩種備份，改維護政策，修好往 FI-B 的 trunk，再用 Auto Install 升級兩台 FI', async ({ page }) => {
  await boot(page);
  await open(page, 'l231');
  await expect(page.locator('#topbar')).toContainText('4-14');
  expect(await runAll(page)).toEqual([false, false, false, false, false, false, true, true]);
  // 備份：沒有 Password Encryption Key 不能備份
  await pick(page, 'fia', 'UCS Manager');
  await sec(page, '備份');
  const form = page.locator('#panel .ucs-bk');
  await form.locator('input').nth(0).fill('10.0.0.50');
  await form.locator('input').nth(2).fill('ucsbackup');
  await form.locator('input').nth(3).fill('Bkup#2026');
  await form.getByRole('button', { name: 'Backup Now' }).click();
  await expect(page.locator('#panel .ucs-jobs')).toContainText('Password Encryption Key');
  await page.locator('#panel .ucs-pek input').fill('Tpe-Ucs-Key-2026');
  await page.locator('#panel .ucs-pek').getByRole('button', { name: 'Set' }).click();
  await expect(page.locator('#panel .ucs-pek .card-h')).toContainText('已經設定');
  await page.locator('#panel .ucs-bk').getByRole('button', { name: 'Backup Now' }).click();
  await expect(page.locator('#panel .ucs-jobs .ucs-row').first()).toContainText('Success');
  await page.locator('#panel .ucs-bk select').first().selectOption('config-all');
  await page.locator('#panel .ucs-bk').getByRole('button', { name: 'Backup Now' }).click();
  await expect(page.locator('#panel .ucs-jobs .ucs-row').first()).toContainText('All configuration');
  await expect(page.locator('#panel .ucs-jobs .ucs-row').first()).toContainText('Success');
  expect(await scan(page, '#panel', 'UCS Manager 的備份')).toEqual([]);
  await pick(page, 'bk', '檔案');
  await expect(page.locator('#panel')).toContainText('/backups/ucs-tpe-config-all.xml');
  await expect(page.locator('#panel')).toContainText('UCS 備份');
  // 韌體：維護政策改成 User Ack
  await pick(page, 'fia', 'UCS Manager');
  await sec(page, '韌體');
  await page.locator('#panel .ucs-host select').nth(1).selectOption('user-ack');
  expect(await runAll(page)).toEqual([false, true, true, true, false, false, true, true]);
  // 往 FI-B 的 trunk 少了 VLAN 10
  await pick(page, 'nx', 'CLI');
  await typeCmd(page, 'enable', 'show interface trunk');
  await typeCmd(page, 'configure terminal', 'interface ethernet 1/50', 'switchport trunk allowed vlan add 10', 'end');
  // Auto Install：FI-B 先重開
  await pick(page, 'fia', 'UCS Manager');
  await sec(page, '韌體');
  await page.locator('#panel .ucs-ai select').selectOption('4.3(4c)');
  await page.locator('#panel .ucs-ai').getByRole('button', { name: 'Install' }).click();
  await expect(page.locator('#panel .ucs-fis')).toContainText('重新開機中');
  expect(await scan(page, '#panel', 'UCS Manager 的韌體')).toEqual([]);
  await tick(page, 620);
  await pick(page, 'fia', 'UCS Manager');
  await expect(page.locator('#panel .ucs-nav')).toContainText('韌體（1）');
  await sec(page, '韌體');
  await expect(page.locator('#panel .ucs-pend')).toContainText('FI-A（primary）');
  await page.locator('#panel .ucs-pend').getByRole('button', { name: 'Reboot Now' }).click();
  await expect(page.locator('#panel .ucs-fis')).toContainText('Primary');
  await tick(page, 620);
  await pick(page, 'fia', 'UCS Manager');
  await sec(page, '韌體');
  await expect(page.locator('#panel .ucs-fis')).toContainText('執行 4.3(4c)');
  await expect(page.locator('#panel .ucs-watch')).toContainText('沒有斷過');
  await page.evaluate(() => { window.linkup.state.answers = { restore: 'full' }; });
  expect(await runAll(page)).toEqual([false, true, true, true, true, true, true, true]);
});
