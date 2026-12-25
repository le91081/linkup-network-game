// 第 70 階段：關卡選單搜尋內文、複選題、Nexus 上的 Python 與 Bash、MDS 的 install all 與登入、UCS Manager 的使用者、三個綜合情境
import { test, expect, boot, scan, waitScene, closeDialog } from './helpers.mjs';
import { QUESTIONS } from '../src/data/quiz.js';
import { qKey } from '../src/ui/review.js';

async function open(page, id, solve = false) {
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
const out = (page) => page.locator('#panel .term-out').first();

test('關卡選單：關鍵字只在內文出現的關卡排在後面，標出是在內文找到的', async ({ page }) => {
  await boot(page);
  await page.locator('#topbar button', { hasText: '關卡' }).click();
  const dlg = page.locator('#modal-root .dialog.lvp');
  await expect(dlg).toBeVisible();
  await dlg.locator('.lvp-q').fill('TFTP');
  const hit = dlg.locator('.lv[data-lv="l69"]');
  await expect(hit).toBeVisible();
  await expect(hit.locator('.chip.hit').first()).toHaveText('內文：tftp');
  await expect(dlg.locator('.lv[data-lv="l40"] .chip.hit').first()).toHaveText('TFTP');
  const order = await dlg.locator('.lv[data-lv]').evaluateAll((l) => l.map((x) => x.dataset.lv));
  expect(order.indexOf('l40')).toBeLessThan(order.indexOf('l69'));
  await dlg.locator('.lvp-q').fill('zzqqxx');
  await expect(dlg.locator('.lv[data-lv]')).toHaveCount(0);
});

test('Nexus：Python 分頁執行 bootflash 上的腳本；CLI 進 Bash 再回來', async ({ page }) => {
  await boot(page);
  await open(page, 'l232');
  await pick(page, 'l1', 'Python');
  await page.locator('#panel button', { hasText: '執行' }).first().click();
  await expect(page.locator('#panel .py-out')).toContainText('TypeError');
  expect(await scan(page, '#panel', 'Nexus 的 Python')).toEqual([]);
  await pick(page, 'l1', 'CLI');
  await typeCmd(page, 'show scheduler logfile');
  await expect(out(page)).toContainText('Failed (1)');
  await typeCmd(page, 'configure terminal', 'feature bash-shell', 'end', 'run bash', 'whoami', 'ls /bootflash/backup-2024*.cfg | wc -l', 'exit', 'show clock');
  await expect(out(page)).toContainText('24');
  await expect(out(page)).toContainText('UTC');
});

test('MDS：install all 先問再做，等升級完版本才換；登出之後用密碼登入，角色不允許的指令被擋', async ({ page }) => {
  test.setTimeout(60_000);
  await boot(page);
  await open(page, 'l233');
  await pick(page, 'ma', 'CLI');
  const K = 'kickstart bootflash:m9148-s6ek9-kickstart-mz.9.4.1a.bin system bootflash:m9148-s6ek9-mz.9.4.1a.bin';
  await typeCmd(page, 'configure terminal', 'no feature analytics', 'end', `install all ${K}`);
  await expect(page.locator('#panel .term').first()).toContainText('Do you want to continue with the installation (y/n)?');
  const ver = () => page.evaluate(() => window.linkup.state.devices.ma.mfw.ver);
  expect(await ver()).not.toBe('9.4(1a)');
  await typeCmd(page, 'y');
  await page.evaluate(() => { for (let t = 0; t < 600; t += 0.25) window.linkup.tick(0.25); });
  expect(await ver()).toBe('9.4(1a)');
  expect(await page.evaluate(() => window.linkup.state.devices.ma.mfw.log.at(-1).disr)).toBeFalsy(); // 不中斷

  await open(page, 'l234', true);
  await pick(page, 'm2', 'CLI');
  await typeCmd(page, 'configure terminal', 'role name t-ops', 'rule 1 permit show', 'rule 2 permit config feature zone', 'exit', 'username tt password Test#2026 role t-ops', 'end', 'exit', 'tt');
  await expect(page.locator('#panel .term-input')).toHaveAttribute('type', 'password');
  await typeCmd(page, 'Test#2026', 'configure terminal', 'interface fc1/1');
  await expect(out(page)).toContainText('Permission denied');
  await expect(out(page)).not.toContainText('Password: Test#2026');
});

test('UCS Manager 的使用者：建立 Provider 之前 AD 帳號登入不了；照解答設好之後拿到對應的角色；刀鋒寫的是從本機的磁碟開機', async ({ page }) => {
  await boot(page);
  await open(page, 'l235');
  await pick(page, 'fia', 'UCS Manager');
  await expect(page.locator('#panel .ucs-eq')).toContainText('從本機的磁碟開機');
  const sec = (t) => page.locator('#panel .ucs-nav button', { hasText: t }).click();
  const login = async (user, pass) => {
    await sec('試登入');
    const box = page.locator('#panel .ucs-try');
    await box.locator('input').first().fill(user);
    await box.locator('input').first().press('Tab');
    await box.locator('input[type="password"]').fill(pass);
    await box.locator('input[type="password"]').press('Tab');
    await box.getByRole('button', { name: 'Log In' }).click();
    return page.locator('#panel .ucs-try');
  };
  await sec('使用者');
  for (const t of ['本機帳號', '角色', 'Locale', 'LDAP', '驗證', '試登入']) { await sec(t); expect(await scan(page, '#panel', `使用者：${t}`)).toEqual([]); }
  const who = await page.evaluate(() => window.linkup.state.devices.dc.ad.users.filter((x) => ['wendy', 'sam'].includes(x.user)).map((x) => [x.user, x.pass]));
  await expect((await login(...who[0])).locator('.note.bad')).toBeVisible();
  await open(page, 'l235', true);
  await pick(page, 'fia', 'UCS Manager');
  await sec('使用者');
  await expect(await login(...who[0])).toContainText('登入成功');
  await expect(await login(...who[1])).not.toContainText('登入成功'); // 沒有對應到任何角色的人
});

test('複選題：選滿才能送出，選錯一個就不算對，解說標出全部的正確答案', async ({ page }) => {
  await boot(page);
  const item = QUESTIONS.security.find((q) => Array.isArray(q.c) && q.c.length === 2), wrong = item.a.map((_, i) => i).find((i) => !item.c.includes(i));
  // 直接把這一題放進錯題本（今天到期），從錯題本開始複習
  await page.evaluate((q) => { const app = window.linkup; app.store.review = { [q]: { box: 1, due: 0, wrong: 1, topic: 'security' } }; app.saveStore(); }, qKey(item));
  const dlg = page.locator('#modal-root .dialog'), opt = (i) => dlg.locator('.qopt', { has: page.getByText(item.a[i], { exact: true }) });
  const review = async () => { await page.locator('#topbar .quiz-btn').click(); await dlg.locator('.review-card').click(); await expect(dlg.locator('.qmulti')).toHaveText('選兩項'); };
  await review();
  const send = dlg.getByRole('button', { name: '對答案' });
  await expect(send).toBeDisabled();
  await opt(item.c[0]).click();
  await expect(send).toBeDisabled();
  await opt(wrong).click();
  await send.click();
  await expect(dlg.locator('.qexp')).toContainText('要全部選對才算對');
  await expect(dlg.locator('.qopt.right')).toHaveCount(2);
  await expect(dlg.locator('.qopt.wrong')).toHaveCount(1);
  expect(await scan(page, '#modal-root', '複選題')).toEqual([]);
  await closeDialog(page);
  await review();
  for (const i of item.c) await opt(i).click();
  await send.click();
  await expect(dlg.locator('.qexp')).toContainText('答對了');
});

for (const [id, n] of [['l236', 7], ['l237', 7], ['l238', 7]]) {
  test(`綜合情境 ${id}：開始與解完都能執行完整的測試，2D 拓撲圖畫得出來`, async ({ page }) => {
    await boot(page);
    await open(page, id);
    await expect(page.locator('#mission')).toContainText(`0 / ${n}`);
    await page.keyboard.press('t');
    await waitScene(page);
    expect(await scan(page, '#mission', id)).toEqual([]);
  });
}
