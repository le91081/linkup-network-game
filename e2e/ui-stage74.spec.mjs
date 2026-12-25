// 第 72 階段：Port-channel 只停用設定不一樣的那一個成員 —— 圖形介面、線材的選單與 CLI 都說得出是哪一個、哪一項不同
import { test, expect, boot, scan, waitScene } from './helpers.mjs';

test('8-2：一個成員的 native VLAN 改掉，只有那一條停用、網路照通；改回來兩條都在用', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => {
    const app = window.linkup;
    app.openLevel(app.levels.find((l) => l.id === 'l24'), { fresh: true });
    app.level.solve(app.state); app.changed(); app.settleNow();
    app.paused = true;
  });
  await waitScene(page);
  const goals = () => page.evaluate(() => { const app = window.linkup, sim = app.engine; app.settleNow(); return app.level.objectives.map((o) => (o.type === 'check' ? o.test(app.state) === true : sim.runObjective(app.state, o).pass)); });
  const pick = async (tab) => { await page.evaluate(() => window.linkup.select('sw-a')); await expect(page.locator('#panel .p-title h2')).toHaveText('SW-Access'); await page.locator('#panel .tab', { hasText: tab }).first().click(); };
  const input = page.locator('#panel .term-input'), out = page.locator('#panel .term-out').first();
  const typeCmd = async (...cmds) => { for (const cmd of cmds) { await input.click(); await input.fill(cmd); await input.press('Enter'); } };
  expect(await goals()).toEqual([true, true, true]);

  await pick('CLI');
  await typeCmd('enable', 'configure terminal', 'interface Gi0/9', 'switchport trunk native vlan 10', 'end', 'show etherchannel summary');
  await expect(out).toContainText('Gi0/9(s) Gi0/10(P)');
  await expect(out).toContainText('native VLAN 是 10，Po1 是 1');
  expect(await goals()).toEqual([true, false, true]);
  await typeCmd('show interfaces Gi0/9', 'show logging');
  await expect(out).toContainText('line protocol is down (suspended)');
  await expect(out).toContainText('%EC-5-CANNOT_BUNDLE2: Gi0/9 is not compatible with Po1');
  expect(await scan(page, '#panel', '停用的成員（CLI）')).toEqual([]);

  // 線材的選單說得出原因
  await page.evaluate(() => { const app = window.linkup, c = app.state.cables.find((x) => [x.a, x.b].some((e) => e.dev === 'sw-a' && e.port === 'Gi0/9')); app.hud.openCableMenu(app, c.id, 300, 200); });
  await expect(page.locator('.popover.cable')).toContainText('這條線在 Port-channel 裡被停用：Gi0/9 的設定和 Port-channel 不一樣');
  expect(await scan(page, '.popover.cable', '停用的成員（線材的選單）')).toEqual([]);
  await page.locator('#panel .p-title h2').click();

  await typeCmd('configure terminal', 'interface Gi0/9', 'no switchport trunk native vlan', 'end', 'show etherchannel summary');
  await expect(out).toContainText('Gi0/9(P) Gi0/10(P)');
  expect(await goals()).toEqual([true, true, true]);
});
