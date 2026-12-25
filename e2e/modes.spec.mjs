// 各種模式從頭到尾用滑鼠操作一輪：故障演練、模擬考、自由模式（放設備、拖曳接線、設定 IP、存目標）→ 做成自訂關卡 → 試玩
import { test, expect, boot, closeDialog, scan, waitScene } from './helpers.mjs';

const openMenu = async (page) => {
  await page.locator('#topbar button', { hasText: '關卡' }).click();
  await expect(page.locator('#modal-root .dialog')).toBeVisible();
};
const center = async (loc) => { const b = await loc.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
const label = (page, id) => page.locator(`.dev-label[data-dev="${id}"]`);

test('故障演練：選網路、限時、計時器在跑，重新整理後接著做，看答案', async ({ page }) => {
  await boot(page);
  await openMenu(page);
  await page.locator('#modal-root .mode-card', { hasText: '故障演練' }).click();
  const dlg = page.locator('#modal-root .dialog');
  await expect(dlg).toContainText('壞幾個地方');
  expect(await scan(page, '#modal-root', '演練選單')).toEqual([]);
  await dlg.locator('.seg button', { hasText: '1 個' }).click();
  await dlg.locator('.seg button', { hasText: '10 分鐘' }).click();
  await expect(dlg.locator('.seg button.on', { hasText: '10 分鐘' })).toHaveCount(1);
  await dlg.locator('.lvchip', { hasText: '跨 VLAN 路由' }).click();
  await expect(page.locator('#modal-root .backdrop')).toHaveCount(0);
  await expect(page.locator('#topbar .crumb')).toContainText('故障演練');
  await expect(page.locator('#drill-timer')).toHaveText(/剩下 \d+:\d\d/);
  expect(await scan(page, '#mission', '演練的任務面板')).toEqual([]);
  // 改壞了：至少一個目標不會過
  await page.locator('#mission .m-foot button', { hasText: '執行' }).click();
  await expect(page.locator('#mission .obj.fail').first()).toBeVisible({ timeout: 30000 });

  // 重新整理：同一次演練（同樣的故障）還在
  const faultsBefore = await page.evaluate(() => window.linkup.level.faults.map((f) => f.text).join('|'));
  await page.reload();
  await page.waitForFunction(() => window.linkup && window.linkup.state);
  await page.evaluate(() => window.linkup.ready); // 背景載入其他章節的關卡（延遲載入）
  await closeDialog(page);
  await expect(page.locator('#topbar .crumb')).toContainText('故障演練');
  expect(await page.evaluate(() => window.linkup.level.faults.map((f) => f.text).join('|'))).toBe(faultsBefore);

  // 提示會指出故障在哪台設備
  await page.locator('#topbar button', { hasText: '提示' }).click();
  expect(await scan(page, '#modal-root', '演練的提示')).toEqual([]);
  await closeDialog(page);
  await page.locator('#mission button', { hasText: '看答案' }).click();
  await expect(page.locator('#modal-root .dialog')).toContainText('被改壞的地方');
  expect(await scan(page, '#modal-root', '演練的答案')).toEqual([]);
});

test('模擬考：作答每一題、交卷、看成績與各領域分析', async ({ page }) => {
  await boot(page);
  await openMenu(page);
  await page.locator('#modal-root .mode-card', { hasText: '模擬考' }).click();
  const dlg = page.locator('#modal-root .dialog');
  expect(await scan(page, '#modal-root', '模擬考選單')).toEqual([]);
  await dlg.locator('button', { hasText: '開始作答' }).click();
  await expect(dlg.locator('.exam-clock')).toHaveText(/\d+:\d\d/);
  for (let k = 0; k < 200; k++) {
    // 複選題（標著「選兩項」「選三項」）：選滿了就不能再加
    const multi = await dlg.locator('.qmulti').count() ? { 選兩項: 2, 選三項: 3 }[await dlg.locator('.qmulti').innerText()] : 0;
    if (multi) for (let i = 0; i <= multi; i++) await dlg.locator('.qopt').nth(i).click(); else await dlg.locator('.qopt').nth(k % 4 === 3 ? 1 : 0).click();
    await expect(dlg.locator('.qopt.picked')).toHaveCount(multi || 1);
    expect(await scan(page, '#modal-root', `第 ${k + 1} 題`)).toEqual([]);
    const next = dlg.locator('.d-actions button', { hasText: '下一題' });
    if (await next.count()) { await next.click(); continue; }
    await dlg.locator('.d-actions button', { hasText: '交卷' }).click();
    break;
  }
  await expect(dlg.locator('.done-top h2')).toHaveText(/\d+ 分/);
  await expect(dlg).toContainText('答對');
  await dlg.locator('details.exam-review summary').click();
  expect(await scan(page, '#modal-root', '模擬考成績')).toEqual([]);
  // 成績留在選單的「最近的成績」
  await dlg.locator('button', { hasText: '再考一次' }).click();
  await expect(dlg).toContainText('最近的成績');
});

test('自由模式：放設備、拖曳接線、設定 IP、存目標並通過，做成自訂關卡再試玩', async ({ page }) => {
  await boot(page);
  await openMenu(page);
  await page.locator('#modal-root .sbx-card').click();
  await expect(page.locator('#topbar .crumb')).toContainText('自由模式');
  const pal = page.locator('#mission .palette');
  await pal.locator('.k-host').first().click();
  await pal.locator('.k-host').first().click();
  await pal.locator('.k-switch').first().click();
  await waitScene(page);
  const ids = await page.evaluate(() => Object.values(window.linkup.state.devices).map((d) => [d.id, d.kind]));
  expect(ids.length).toBe(3);
  const hosts = ids.filter(([, k]) => k === 'host').map(([id]) => id), sw = ids.find(([, k]) => k === 'switch')[0];

  // 從電腦拖到交換器：接上線
  for (const [n, pc] of hosts.entries()) {
    await waitScene(page);
    const [x0, y0] = await center(label(page, pc)), [x1, y1] = await center(label(page, sw));
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 8 });
    await page.mouse.move(x1, y1, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => window.linkup.state.cables.length)).toBe(n + 1);
  }

  // 兩台電腦設定同網段的 IP（用面板的輸入框）
  for (const [n, pc] of hosts.entries()) {
    await waitScene(page);
    const [x, y] = await center(label(page, pc));
    await page.mouse.click(x, y);
    await expect(page.locator('#panel .tab.on')).toHaveText('網路設定');
    const card = page.locator('#panel .card').first();
    const manual = card.getByRole('button', { name: '手動設定' });
    if (await manual.count()) await manual.click();
    const inputs = card.locator('input');
    await inputs.nth(0).fill(`192.168.77.${n + 10}`);
    await inputs.nth(0).press('Enter');
    await inputs.nth(1).fill('255.255.255.0');
    await inputs.nth(1).press('Enter');
    await expect.poll(() => page.evaluate((id) => window.linkup.state.devices[id].ifaces[0].rt.ip != null, pc)).toBe(true);
  }
  expect(await scan(page, '#panel', '自由模式的設備面板')).toEqual([]);

  // 存成「應該要通」的目標，再一鍵執行；最上面的「任務／知識庫」要還在
  const parts = () => page.locator('#mission').evaluate((e) => [...e.children].map((c) => c.classList[c.classList.length - 1]));
  const before = await parts();
  expect(before).toContain('m-tabs');
  await page.locator('#mission button', { hasText: '應該要通' }).click();
  await expect(page.locator('#mission .goal')).toHaveCount(1);
  expect(await parts()).toEqual(before);
  await page.locator('#mission .m-foot button', { hasText: '執行全部目標' }).click();
  await expect(page.locator('#mission .goal .obj.pass')).toHaveCount(1, { timeout: 30000 });

  // 關卡設計：取名字、存成自訂關卡
  const box = page.locator('#mission details.ed-box');
  if (!(await box.getAttribute('open'))) await box.locator('summary').click();
  const title = box.locator('input').first();
  await title.fill('E2E 小辦公室');
  await title.press('Tab');
  await expect(page.locator('#mission details.ed-box .note.warn')).toHaveCount(0);
  await page.locator('#mission details.ed-box button', { hasText: '存成自訂關卡' }).click();
  await expect(page.locator('#toasts')).toContainText('已存成自訂關卡');
  expect(await scan(page, '#mission', '自由模式的任務面板')).toEqual([]);

  // 試玩：變成關卡，目標通過就過關
  await page.locator('#mission details.ed-box button', { hasText: '試玩' }).click();
  await expect(page.locator('#topbar .crumb')).toContainText('自訂關卡');
  await expect(page.locator('#mission h1')).toHaveText('E2E 小辦公室');
  await page.locator('#mission .m-foot button', { hasText: '執行' }).click();
  await expect(page.locator('#modal-root .dialog')).toContainText('任務完成', { timeout: 30000 });
  expect(await scan(page, '#modal-root', '自訂關卡過關')).toEqual([]);
  await page.locator('#modal-root button', { hasText: '回到自由模式' }).click();
  await expect(page.locator('#topbar .crumb')).toContainText('自由模式');

  // 關卡選單出現「自訂關卡」
  await openMenu(page);
  await page.locator('#modal-root .mode-card', { hasText: '自訂關卡' }).click();
  await expect(page.locator('#modal-root .dialog')).toContainText('E2E 小辦公室');
  expect(await scan(page, '#modal-root', '自訂關卡清單')).toEqual([]);
});

test('自由模式：在任務面板打字的時候，時間前進不會把輸入框重畫掉（離開輸入框之後才補畫）', async ({ page }) => {
  await boot(page);
  await openMenu(page);
  await page.locator('#modal-root .sbx-card').click();
  await expect(page.locator('#topbar .crumb')).toContainText('自由模式');
  const box = page.locator('#mission details.ed-box');
  if (!(await box.getAttribute('open'))) await box.locator('summary').click();
  const title = box.locator('input').first();
  await title.click();
  await page.keyboard.type('打到一半');
  // 收斂完成之類的事情要重畫任務面板：正在打字，先不畫
  await page.evaluate(() => { const a = window.linkup; a.renderMissionIdle(); a.tick(1); });
  await expect(title).toBeFocused();
  await expect(title).toHaveValue('打到一半');
  expect(await page.evaluate(() => window.linkup.missionLater)).toBe(true);
  await page.keyboard.type('的名稱');
  // Tab 到任務說明：還在打字，繼續等；離開輸入框才補畫
  await title.press('Tab');
  await expect(box.locator('textarea')).toBeFocused();
  expect(await page.evaluate(() => window.linkup.missionLater)).toBe(true);
  await page.locator('#topbar .crumb').click();
  await expect.poll(() => page.evaluate(() => window.linkup.missionLater)).toBe(false);
  await expect(box.locator('input').first()).toHaveValue('打到一半的名稱');
  await expect(page.locator('#mission details.ed-box .note.warn')).toContainText('還沒有任何目標');
  await expect(page.locator('#mission details.ed-box .note.warn')).not.toContainText('還沒有關卡名稱');
});

/** 自由模式：兩台電腦（沒有接線）、一個「應該不通」的目標（會通過）；關卡設計打開 */
async function designer(page) {
  await boot(page);
  await openMenu(page);
  await page.locator('#modal-root .sbx-card').click();
  await expect(page.locator('#topbar .crumb')).toContainText('自由模式');
  const pal = page.locator('#mission .palette');
  await pal.locator('.k-host').first().click();
  await pal.locator('.k-host').first().click();
  await waitScene(page);
  await page.locator('#mission button', { hasText: '應該不通' }).click();
  await expect(page.locator('#mission .goal')).toHaveCount(1);
  const box = page.locator('#mission details.ed-box');
  await box.locator('summary').click();
  return { box, title: box.locator('input').first(), warn: box.locator('.note.warn'), brief: box.locator('textarea') };
}
const meta = (page) => page.evaluate(() => window.linkup.state.meta);

test('自由模式：測試還在跑的時候填關卡名稱，結果出來也不會把輸入框換掉', async ({ page }) => {
  const { box, title, warn } = await designer(page);
  await expect(warn).toContainText('還沒有關卡名稱');
  await page.locator('#mission .m-foot button', { hasText: '執行全部目標' }).click();
  await title.click();
  await page.keyboard.type('分公司');
  // 結果出來、測試結束（結束的時候還會再重畫一次）：都在打字的途中
  await expect.poll(() => page.evaluate(() => window.linkup.running), { timeout: 30000 }).toBe(false);
  await page.evaluate(() => new Promise((r) => { setTimeout(r, 100); }));
  await expect(title).toBeFocused();
  await page.keyboard.type('斷線了');
  await expect(title).toHaveValue('分公司斷線了');
  await expect(warn).toHaveCount(0);
  // 離開之後補畫：看得到測試的結果，名稱與「關卡設計」照舊；填名稱不會讓結果過期
  await page.locator('#topbar .crumb').click();
  await expect(page.locator('#mission .goal .obj.pass')).toHaveCount(1);
  await expect(page.locator('#mission .goal .obj.old')).toHaveCount(0);
  await expect(title).toHaveValue('分公司斷線了');
  expect(await box.evaluate((e) => e.open)).toBe(true);
  expect((await meta(page)).title).toBe('分公司斷線了');
});

test('自由模式：關卡設計用 Tab 一格一格填，焦點不會不見；重畫、復原之後內容都對', async ({ page }) => {
  const { box, title, warn, brief } = await designer(page);
  // 還沒有名稱的時候按「新增提示」會重畫：「關卡設計」還是打開的
  await box.locator('button', { hasText: '新增提示' }).click();
  await expect(box.locator('.ed-hint')).toHaveCount(1);
  expect(await box.evaluate((e) => e.open)).toBe(true);
  await title.click();
  await page.keyboard.type('連不上總部');
  await expect(warn).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(brief).toBeFocused();
  await page.keyboard.type('把它修好');
  await page.keyboard.press('Tab');
  await expect(box.locator('.ed-hint input')).toBeFocused();
  await page.keyboard.type('先看線');
  // 正在打字的時候硬是重畫一次（例如視窗變窄）：打的字都在
  await page.evaluate(() => window.linkup.renderMissionNow());
  await expect(title).toHaveValue('連不上總部');
  await expect(brief).toHaveValue('把它修好');
  await expect(box.locator('.ed-hint input')).toHaveValue('先看線');
  expect(await meta(page)).toMatchObject({ title: '連不上總部', brief: '把它修好', hints: ['先看線'] });
  // 復原一次是一整格，不是一個字
  await page.locator('#topbar .crumb').click();
  await page.keyboard.press('Control+z');
  await expect(box.locator('.ed-hint input')).toHaveValue('');
  await expect(brief).toHaveValue('把它修好');
});

test('自由模式：填完關卡名稱直接按「存成自訂關卡」，第一下就存', async ({ page }) => {
  const { box, title } = await designer(page);
  await title.click();
  await page.keyboard.type('一次就存');
  // 還有一次延後的重畫在等：不能在按下與放開之間把按鈕換掉
  await page.evaluate(() => window.linkup.renderMissionIdle());
  const save = box.locator('button', { hasText: '存成自訂關卡' });
  await save.scrollIntoViewIfNeeded(); // 下面直接用座標按，要先捲到看得到的地方
  const b = await save.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.evaluate(() => { window.linkup.tick(1); return new Promise((r) => { setTimeout(r, 120); }); });
  await page.mouse.up();
  await expect(page.locator('#toasts')).toContainText('已存成自訂關卡「一次就存」');
  expect(await page.evaluate(() => window.linkup.store.custom.map((c) => c.title))).toEqual(['一次就存']);
  await expect.poll(() => page.evaluate(() => window.linkup.missionLater)).toBe(false);
});
