// 第 63 階段：版面 2.0。兩側面板的寬度跟著視窗、可以拖曳；任務面板收成窄邊；設定面板加寬；
// 任務面板拉寬之後分成兩欄；設定頁面的欄位寬度跟著內容；擠在一起的設備標籤只留名稱。兩種螢幕大小都跑
import { test, expect, boot, closeDialog, waitScene } from './helpers.mjs';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const GAP = 14, RAIL = 44, MIN_SCENE = 300;

/** 用關卡編號（例如 20-1）打開關卡；dev 是要選取的設備（第幾台，或設備的 id） */
async function open(page, no, dev) {
  await page.evaluate(([no, dev]) => {
    const app = window.linkup, lv = app.levels.find((l) => app.hud.levelNo(l) === no);
    app.openLevel(lv, { fresh: true });
    if (dev != null) app.select(typeof dev === 'number' ? Object.keys(app.state.devices)[dev] : dev);
  }, [no, dev]);
  await waitScene(page);
}
const geo = (page) => page.evaluate(() => {
  const b = (id) => document.getElementById(id).getBoundingClientRect();
  const m = b('mission'), p = b('panel'), c = b('console');
  return { l: Math.round(m.width), r: Math.round(p.width), mr: m.right, pl: p.left, cw: Math.round(c.width), W: innerWidth, ui: { ...(window.linkup.store.ui || {}) } };
});
const drag = async (page, sel, dx) => {
  const b = await page.locator(sel).boundingBox();
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y, { steps: 4 });
  await page.mouse.move(x + dx, y, { steps: 4 });
  await page.mouse.up();
};
/** 設備的名稱標籤都在兩側面板之間 */
const labelsInside = (page) => page.evaluate(() => {
  const m = document.getElementById('mission').getBoundingClientRect(), p = document.getElementById('panel').getBoundingClientRect();
  return [...document.querySelectorAll('.dev-label')].filter((el) => { const r = el.getBoundingClientRect(); return r.width && (r.left < m.right - 2 || r.right > p.left + 2); }).map((el) => el.dataset.dev);
});
const reload = async (page) => {
  await page.reload();
  await page.waitForFunction(() => window.linkup && window.linkup.state);
  await page.evaluate(() => window.linkup.ready);
  await closeDialog(page);
  await waitScene(page);
};

test('兩側面板的寬度跟著視窗；拖曳把手可以調整、重新整理後還記得；點兩下回到預設；鍵盤也能調', async ({ page }) => {
  await boot(page);
  await open(page, '2-1', 0);
  const g0 = await geo(page), W = g0.W, room = W - GAP * 4 - MIN_SCENE;
  expect(g0.l).toBe(clamp(Math.round(W * 0.235), 280, 400));
  expect(g0.r).toBe(clamp(Math.round(W * 0.295), 350, 500));
  expect(g0.ui.l).toBeUndefined();
  // 往右拖任務面板的把手：變寬（不會擠掉場景最少要留的寬度）
  await drag(page, '.rz-l', 60);
  const g1 = await geo(page), l1 = Math.min(g0.l + 60, room - g0.r);
  expect(g1.l).toBe(l1);
  expect(g1.ui.l).toBe(l1);
  expect(g1.r).toBe(g0.r);
  // 往左拖設定面板的把手：變寬
  await drag(page, '.rz-r', -70);
  const g2 = await geo(page), r2 = Math.min(g0.r + 70, room - l1);
  expect(g2.r).toBe(r2);
  expect(g2.pl - g2.mr, '場景至少留 300px').toBeGreaterThanOrEqual(MIN_SCENE + GAP * 2 - 1);
  await waitScene(page);
  expect(await labelsInside(page), '拖完之後鏡頭重新對焦，標籤都在面板之間').toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // 重新整理：寬度還在
  await reload(page);
  const g3 = await geo(page);
  expect([g3.l, g3.ui.l]).toEqual([l1, l1]);
  await page.evaluate(() => window.linkup.select(Object.keys(window.linkup.state.devices)[0]));
  expect((await geo(page)).r).toBe(r2);
  // 點兩下：回到跟著視窗的預設
  await page.locator('.rz-l').dblclick();
  await page.locator('.rz-r').dblclick();
  const g4 = await geo(page);
  expect([g4.l, g4.r]).toEqual([g0.l, g0.r]);
  expect(g4.ui.l).toBeUndefined();
  expect(g4.ui.r).toBeUndefined();
  // 鍵盤：把手拿到焦點之後用方向鍵（設定面板的把手往左是變寬）
  await page.locator('.rz-r').focus();
  await page.keyboard.press('ArrowLeft');
  expect((await geo(page)).r).toBe(Math.min(g0.r + 16, room - g0.l));
  await page.keyboard.press('Home');
  expect((await geo(page)).r).toBe(g0.r);
  await expect(page.locator('.rz-r')).toHaveAttribute('aria-valuenow', String(g0.r));
});

test('任務面板可以收成一條窄邊（B）：留著進度與執行測試；點目標的圓點會展開並跳到那一項；重新整理後還記得', async ({ page }) => {
  await boot(page);
  await open(page, '2-1');
  const g0 = await geo(page);
  const n = await page.evaluate(() => window.linkup.objectives().length);
  await expect(page.locator('#mission .m-foot .m-dot')).toHaveCount(n);
  await page.keyboard.press('b');
  await expect(page.locator('body')).toHaveClass(/mission-fold/);
  const g1 = await geo(page);
  expect(g1.l).toBe(RAIL);
  expect(g1.cw, '封包追蹤跟著變寬').toBeGreaterThan(g0.cw + 200);
  await expect(page.locator('#mission .m-unfold')).toContainText('任務');
  await expect(page.locator('#mission .m-rail-n')).toHaveText(`0/${n}`);
  await expect(page.locator('#mission .m-dots.v .m-dot')).toHaveCount(n);
  await expect(page.locator('.rz-l')).toBeHidden();
  await waitScene(page);
  expect(await labelsInside(page)).toEqual([]);
  // 收著也能執行測試：圓點跟著變色
  await page.evaluate(() => { const a = window.linkup; a.level.solve(a.state); a.changed(); a.settleNow(); });
  const ff = page.evaluate(async () => { const a = window.linkup; for (let i = 0; i < 400 && !a.running; i++) await new Promise((ok) => setTimeout(ok, 10)); while (a.running) { a.fastForward(); await new Promise((ok) => setTimeout(ok, 25)); } });
  await page.locator('#mission .m-rail-run').click();
  await ff;
  await closeDialog(page);
  await expect(page.locator('#mission .m-dots.v .m-dot.pass')).toHaveCount(n);
  await expect(page.locator('#mission .m-rail-n')).toHaveClass(/all/);
  // 點圓點：展開，並把那一項捲到看得到的地方
  await page.locator('#mission .m-dots.v .m-dot').nth(n - 1).click();
  await expect(page.locator('body')).not.toHaveClass(/mission-fold/);
  await expect(page.locator('#mission .objs .obj').nth(n - 1)).toHaveClass(/flash/);
  await expect(page.locator('#mission .objs .obj').nth(n - 1)).toBeInViewport();
  expect((await geo(page)).l).toBe(g0.l);
  // 收合記在進度裡
  await page.locator('#mission .m-fold').click();
  await expect(page.locator('body')).toHaveClass(/mission-fold/);
  await reload(page);
  await expect(page.locator('body')).toHaveClass(/mission-fold/);
  expect((await geo(page)).l).toBe(RAIL);
  await page.locator('#mission .m-unfold').click();
  await expect(page.locator('body')).not.toHaveClass(/mission-fold/);
  await expect(page.locator('#mission .m-tabs .tab').first()).toBeVisible();
});

test('設定面板可以加寬（W）：寬螢幕分頁變成左邊的直排選單；小螢幕先把任務面板收起來，還原時一起展開', async ({ page }) => {
  await boot(page);
  await open(page, '2-4', 'rt');
  const g0 = await geo(page), small = g0.W < 1200;
  const btn = page.locator('#panel .p-wide');
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('w');
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  const g1 = await geo(page);
  expect(g1.ui.wide).toBe(true);
  expect(g1.r, '加寬之後至少 560px').toBeGreaterThanOrEqual(560);
  expect(g1.pl - g1.mr).toBeGreaterThanOrEqual(MIN_SCENE + GAP * 2 - 1);
  if (small) {
    // 放不下：任務面板自動收起來，並說一聲
    await expect(page.locator('body')).toHaveClass(/mission-fold/);
    await expect(page.locator('.toast').last()).toContainText('任務面板先收到左邊');
  } else {
    await expect(page.locator('body')).not.toHaveClass(/mission-fold/);
    await expect(page.locator('#panel')).toHaveClass(/wide/);
    // 分頁排成直的一欄，在內容的左邊
    const t = await page.evaluate(() => {
      const tabs = [...document.querySelectorAll('#panel > .tabs .tab')].map((b) => b.getBoundingClientRect());
      const body = document.querySelector('#panel > .p-body').getBoundingClientRect();
      return { n: tabs.length, sameLeft: new Set(tabs.map((r) => Math.round(r.left))).size === 1, rows: new Set(tabs.map((r) => Math.round(r.top))).size, right: Math.max(...tabs.map((r) => r.right)), bodyLeft: body.left };
    });
    expect(t.n).toBeGreaterThan(1);
    expect(t.sameLeft).toBe(true);
    expect(t.rows).toBe(t.n);
    expect(t.right).toBeLessThanOrEqual(t.bodyLeft + 1);
  }
  await waitScene(page);
  expect(await labelsInside(page)).toEqual([]);
  // 切分頁照常
  await page.locator('#panel > .tabs .tab').nth(1).click();
  await expect(page.locator('#panel > .tabs .tab').nth(1)).toHaveClass(/on/);
  // 重新整理還是加寬的；再按一次還原（小螢幕把任務面板一起展開）
  await reload(page);
  await page.evaluate(() => window.linkup.select('rt'));
  expect((await geo(page)).r).toBe(g1.r);
  await page.locator('#panel .p-wide').click();
  await expect(page.locator('#panel .p-wide')).toHaveAttribute('aria-pressed', 'false');
  const g2 = await geo(page);
  expect([g2.l, g2.r]).toEqual([g0.l, g0.r]);
  await expect(page.locator('body')).not.toHaveClass(/mission-fold/);
  await expect(page.locator('#panel')).not.toHaveClass(/wide/);
  // 自己把任務面板收起來之後再加寬、還原：不會被偷偷展開
  await page.keyboard.press('Escape');
  await page.keyboard.press('b');
  await page.keyboard.press('w');
  await page.keyboard.press('w');
  await expect(page.locator('body')).toHaveClass(/mission-fold/);
  await page.keyboard.press('b');
  await expect(page.locator('body')).not.toHaveClass(/mission-fold/);
});

test('任務面板：小節可以收合；拉到夠寬，說明與目標分成左右兩欄', async ({ page }) => {
  await boot(page);
  await open(page, '20-1');
  // 小節收合：這一關的說明收起來，換一關又是展開的
  const brief = page.locator('#mission .m-sec[data-sec="brief"]');
  await expect(brief.locator('.brief')).toBeVisible();
  await brief.locator('.sec-h').click();
  await expect(brief).toHaveClass(/shut/);
  await expect(brief.locator('.brief')).toHaveCount(0);
  await expect(brief.locator('.sec-h')).toHaveAttribute('aria-expanded', 'false');
  await brief.locator('.sec-h').click();
  await expect(brief.locator('.brief')).toBeVisible();
  // 拉寬：學習筆記先收起來讓出空間（小螢幕才放得下兩欄）
  await page.locator('#panel .p-fold').click();
  await page.locator('.rz-l').focus();
  for (let i = 0; i < 8; i++) await page.keyboard.press('Shift+ArrowRight');
  const g = await geo(page);
  expect(g.l).toBe(Math.min(640, g.W - GAP * 4 - MIN_SCENE - RAIL));
  await expect(page.locator('#mission')).toHaveClass(/wide/);
  const cols = await page.evaluate(() => {
    const a = document.querySelector('#mission .m-main').getBoundingClientRect(), b = document.querySelector('#mission .m-side').getBoundingClientRect();
    const sc = document.querySelector('#mission .m-scroll');
    return { side: b.left >= a.right - 1, top: Math.abs(a.top - b.top) < 2, noX: sc.scrollWidth <= sc.clientWidth + 1 };
  });
  expect(cols).toEqual({ side: true, top: true, noX: true });
  // 兩欄各自捲動：目標那一欄捲到底，說明那一欄不動
  const moved = await page.evaluate(() => {
    const a = document.querySelector('#mission .m-main'), b = document.querySelector('#mission .m-side');
    b.scrollTop = 9999;
    return [a.scrollTop, b.scrollTop > 0 || b.scrollHeight <= b.clientHeight];
  });
  expect(moved).toEqual([0, true]);
  // 拉回去：又是上下排
  await page.locator('.rz-l').dblclick();
  await expect(page.locator('#mission')).not.toHaveClass(/wide/);
  await page.locator('#panel .p-unfold').click();
});

/** 設定頁面裡看得到的輸入框與下拉選單：字（或提示文字）比框寬的有哪些 */
const cutControls = (page) => page.evaluate(() => {
  const cv = document.createElement('canvas').getContext('2d'), out = [];
  const sans = getComputedStyle(document.documentElement).getPropertyValue('--sans');
  for (const el of document.querySelectorAll('#panel .p-body select.inp, #panel .p-body input.inp')) {
    if (!el.offsetWidth || ['checkbox', 'radio', 'range', 'file', 'password'].includes(el.type) || el.closest('details:not([open])')) continue;
    const cs = getComputedStyle(el);
    let text = el.tagName === 'SELECT' ? (el.selectedOptions[0] || {}).textContent || '' : el.value;
    cv.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    if (!text && el.placeholder) { text = el.placeholder; cv.font = `${cs.fontStyle} ${cs.fontWeight} 12px ${sans}`; }
    const room = el.tagName === 'SELECT' ? el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) : el.clientWidth;
    const w = cv.measureText(text).width;
    if (w > room + 1.5) out.push(`${text.slice(0, 30)}（${Math.round(w)} > ${Math.round(room)}）`);
  }
  return out;
});
const tab = async (page, name) => { await page.locator('#panel > .tabs .tab', { hasText: name }).first().click(); await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok())))); };

test('設定頁面的欄位寬度跟著內容：兩欄的表單裡放不下的欄位佔滿整列；表格放不下就改成一格一格帶標籤；字不會被切掉', async ({ page }) => {
  await boot(page);
  const wide = page.viewportSize().width >= 1200;
  // 路由器的介面、路由、管理：提示文字與選項都看得到
  await open(page, '2-4', 'rt');
  for (const name of ['介面', '路由', '管理']) {
    await tab(page, name);
    expect(await cutControls(page), `rt 的「${name}」分頁`).toEqual([]);
  }
  await tab(page, '介面');
  if (wide) {
    // 兩欄：DHCP Relay 的提示文字半欄放不下 → 佔滿整列；IP 位址與遮罩還是並排
    const r = await page.evaluate(() => {
      const w = (el) => Math.round(el.getBoundingClientRect().width);
      const full = [...document.querySelectorAll('#panel .grid2 > .span2')].find((x) => x.offsetWidth);
      const half = [...document.querySelectorAll('#panel .grid2 > :not(.span2)')].find((x) => x.offsetWidth);
      return { full: w(full), fullGrid: w(full.parentElement), half: w(half), halfGrid: w(half.parentElement), label: full.textContent.trim().slice(0, 10) };
    });
    expect(r.label).toContain('DHCP Relay');
    expect(r.full).toBe(r.fullGrid);
    expect(r.half).toBeLessThan(r.halfGrid / 2);
  }
  // DNS 記錄：名稱很長（intranet.corp.example），表格的欄位放不下 → 一格一格，名稱佔滿整列
  await open(page, '9-11');
  await page.evaluate(() => { const a = window.linkup; a.select(Object.values(a.state.devices).find((d) => d.dnsZone || d.name === 'DNS 伺服器').id); });
  await tab(page, 'DNS');
  const dns = page.locator('#panel .trow.c-dns').first();
  await expect(dns).toHaveClass(/stack/);
  await expect(page.locator('#panel .thead.c-dns')).toBeHidden();
  const cell = dns.locator('.tcell').first();
  await expect(cell).toHaveClass(/full/);
  expect(await cell.evaluate((el) => getComputedStyle(el, '::before').content)).toContain('名稱');
  expect(await cutControls(page), 'DNS 記錄').toEqual([]);
  expect(await page.evaluate(() => { const b = document.querySelector('#panel .p-body'); return b.scrollWidth <= b.clientWidth + 1; })).toBe(true);
  // 靜態路由：位址短的那一台照表頭排成表格，放不下的才改成一格一格（兩種都不會切字）
  await open(page, '3-2', 'br');
  await page.evaluate(() => { const a = window.linkup; a.level.solve(a.state); a.changed(); a.settleNow(); a.renderPanel(); });
  await tab(page, '路由');
  await expect(page.locator('#panel .trow.c-route').first()).toBeVisible();
  expect(await cutControls(page), '靜態路由').toEqual([]);
  if (wide) {
    await expect(page.locator('#panel .trow.c-route').first()).not.toHaveClass(/stack/);
    await expect(page.locator('#panel .thead.c-route').first()).toBeVisible();
    // 面板拉到最窄：欄位放不下了，同一張表改成一格一格
    await page.locator('.rz-r').focus();
    for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowRight');
    await expect(page.locator('#panel .trow.c-route').first()).toHaveClass(/stack/);
    expect(await cutControls(page), '最窄的靜態路由').toEqual([]);
    await page.locator('.rz-r').dblclick();
    await expect(page.locator('#panel .trow.c-route').first()).not.toHaveClass(/stack/);
  }
});

test('終端機的提示字元很長時輸入框換到下一行；ACL 與路由表在窄的面板不會擠在一起', async ({ page }) => {
  await boot(page);
  const small = page.viewportSize().width < 1200;
  // 提示字元 netops@backup:~/network-configs$：小螢幕輸入框換到下一行，至少有半個終端機寬
  await open(page, '15-6');
  await page.evaluate(() => { const a = window.linkup; a.select(Object.values(a.state.devices).find((d) => d.name === '備份伺服器').id); });
  await tab(page, '終端機');
  const t = await page.evaluate(() => {
    const line = document.querySelector('#panel .term-line').getBoundingClientRect(), p = document.querySelector('#panel .term-line .prompt').getBoundingClientRect(), i = document.querySelector('#panel .term-input').getBoundingClientRect();
    return { line: line.width, input: i.width, below: i.top >= p.bottom - 2 };
  });
  expect(t.input).toBeGreaterThan(small ? t.line * 0.6 : 120);
  if (small) expect(t.below).toBe(true);
  // ACL：動作、協定的選單與位址都看得到
  await open(page, '6-3');
  await page.evaluate(() => { const a = window.linkup; a.level.solve(a.state); a.changed(); a.settleNow(); a.select(Object.values(a.state.devices).find((d) => d.name === 'Router').id); });
  await tab(page, 'ACL');
  await expect(page.locator('#panel .acl-row').first()).toBeVisible();
  expect(await cutControls(page), 'ACL').toEqual([]);
  // 路由表：每一列的文字互不重疊
  await open(page, '4-2');
  await page.evaluate(() => { const a = window.linkup; a.level.solve(a.state); a.changed(); a.settleNow(); a.select(Object.values(a.state.devices).find((d) => d.name === 'Leaf-2').id); });
  await tab(page, '狀態');
  await expect(page.locator('#panel .rrow').first()).toBeVisible();
  const overlap = await page.evaluate(() => [...document.querySelectorAll('#panel .rrow')].filter((row) => {
    const rs = [...row.children].map((c) => { const g = document.createRange(); g.selectNodeContents(c); return g.getBoundingClientRect(); });
    return rs.some((a, i) => rs.some((b, j) => j > i && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 3));
  }).length);
  expect(overlap).toBe(0);
});

test('API 用戶端的網址比面板寬時自己換行、跟著長高，整串都看得到；Enter 是送出，不會插入換行', async ({ page }) => {
  await boot(page);
  await open(page, '15-1');
  await page.evaluate(() => { const a = window.linkup; a.select(Object.values(a.state.devices).find((d) => d.name === '自動化工作站').id); });
  await tab(page, 'API');
  const url = page.locator('#panel .api-line textarea.api-url');
  await expect(url).toHaveValue(/^https:\/\//);
  const m = () => url.evaluate((t) => ({ sh: t.scrollHeight, ch: t.clientHeight, sw: t.scrollWidth, cw: t.clientWidth, h: t.offsetHeight }));
  const a = await m();
  expect(a.sh, '整串網址都在框裡').toBeLessThanOrEqual(a.ch + 1);
  expect(a.sw).toBeLessThanOrEqual(a.cw + 1);
  // 打得更長：框跟著長高，一樣沒有被切掉
  await url.fill('https://10.20.0.1/restconf/data/ietf-interfaces:interfaces/interface=GigabitEthernet1%2F0%2F1/ietf-ip:ipv4/address=10.20.0.1/netmask');
  await expect.poll(async () => (await m()).h).toBeGreaterThan(a.h);
  const b = await m();
  expect(b.sh).toBeLessThanOrEqual(b.ch + 1);
  // 等效的 curl 跟著變
  await expect(page.locator('#panel .api-curl')).toContainText('address=10.20.0.1/netmask');
  // Enter：送出（出現回應），網址裡沒有換行
  await url.press('Enter');
  await expect(page.locator('#panel .card.api-resp')).toBeVisible();
  const after = page.locator('#panel .api-line textarea.api-url');
  await expect(after).toHaveValue(/netmask$/);
  const c = await after.evaluate((t) => ({ sh: t.scrollHeight, ch: t.clientHeight }));
  expect(c.sh, '重畫之後高度還是跟著內容').toBeLessThanOrEqual(c.ch + 1);
});

test('加寬的學習筆記排成兩欄，內容多的時候往下捲（不會往右邊長出第三欄）', async ({ page }) => {
  await boot(page);
  await open(page, '6-22');
  await page.keyboard.press('w');
  const r = await page.evaluate(() => {
    const b = document.querySelector('#panel .p-body.guide'), p = document.querySelector('#panel').getBoundingClientRect();
    const cards = [...b.querySelectorAll('.card')].map((c) => c.getBoundingClientRect());
    return { noX: b.scrollWidth <= b.clientWidth + 1, inside: cards.every((c) => c.left >= p.left - 1 && c.right <= p.right + 1), cols: new Set(cards.map((c) => Math.round(c.left))).size, wide: document.querySelector('#panel').classList.contains('wide'), scrollY: b.scrollHeight > b.clientHeight };
  });
  expect(r.noX).toBe(true);
  expect(r.inside).toBe(true);
  expect(r.cols).toBe(r.wide ? 2 : 1);
  await page.keyboard.press('w');
});

test('擠在一起的設備標籤只留名稱，選取的那一台照樣顯示第二行；空間夠的關卡標籤是完整的', async ({ page }) => {
  await boot(page);
  await open(page, '1-1');
  expect(await page.locator('.dev-label.tight').count()).toBe(0);
  // （畫面很小的時候整個場景的標籤都只留名稱，那是另一個機制：.scene-labels.compact）
  if (!(await page.evaluate(() => document.querySelector('.scene-labels').classList.contains('compact')))) await expect(page.locator('.dev-label[data-dev] .sub').nth(1)).toBeVisible();
  // 八支攝影機排在一起：完整的標籤會互相蓋住 → 只留名稱
  await open(page, '12-5');
  const st = await page.evaluate(() => ({
    compact: document.querySelector('.scene-labels').classList.contains('compact'),
    tight: document.querySelectorAll('.dev-label.tight').length,
    subs: [...document.querySelectorAll('.dev-label.tight .sub')].filter((e) => e.offsetWidth).length,
  }));
  if (!st.compact) {
    expect(st.tight).toBeGreaterThanOrEqual(6);
    expect(st.subs).toBe(0);
    // 留下名稱之後不再互相蓋住
    const hit = await page.evaluate(() => {
      const rs = [...document.querySelectorAll('.dev-label.tight')].map((e) => e.getBoundingClientRect());
      let n = 0;
      for (let a = 0; a < rs.length; a++) for (let b = a + 1; b < rs.length; b++) if (Math.min(rs[a].right, rs[b].right) - Math.max(rs[a].left, rs[b].left) > 12 && Math.min(rs[a].bottom, rs[b].bottom) - Math.max(rs[a].top, rs[b].top) > 8) n++;
      return n;
    });
    expect(hit).toBe(0);
  }
  // 選取：那一台的位址看得到
  const id = await page.evaluate(() => { const a = window.linkup; const d = Object.values(a.state.devices).find((x) => x.name === 'CAM-3'); a.select(d.id); return d.id; });
  await waitScene(page);
  await expect(page.locator(`.dev-label[data-dev="${id}"] .sub`)).toBeVisible();
  await expect(page.locator(`.dev-label[data-dev="${id}"]`)).toContainText('10.10.50.103');
});

/** 互相蓋住的標籤有幾組（角落輕輕碰到的不算） */
const labelHits = (page) => page.evaluate(() => {
  const rs = [...document.querySelectorAll('.dev-label')].filter((e) => e.offsetWidth).map((e) => e.getBoundingClientRect());
  let n = 0;
  for (let a = 0; a < rs.length; a++) for (let b = a + 1; b < rs.length; b++) if (Math.min(rs[a].right, rs[b].right) - Math.max(rs[a].left, rs[b].left) > 12 && Math.min(rs[a].bottom, rs[b].bottom) - Math.max(rs[a].top, rs[b].top) > 8) n++;
  return n;
});

test('只留名稱還是互相蓋住的標籤連圖示也收起來；選取的那一台照樣完整；小螢幕的大拓撲鏡頭拉遠到標籤都在面板之間', async ({ page }) => {
  await boot(page);
  const small = page.viewportSize().width < 1200;
  // 八台 Leaf 排成一排：只留名稱還是會碰在一起 → 圖示收起來，互不遮住
  await open(page, small ? '3-4' : '21-6');
  await expect.poll(() => page.locator('.dev-label.noicon').count()).toBeGreaterThanOrEqual(4);
  expect(await page.evaluate(() => [...document.querySelectorAll('.dev-label.noicon:not(.sel):not(.hov):not([data-s="warn"]) .dot')].filter((e) => e.offsetWidth).length), '圖示收起來了').toBe(0);
  expect(await labelHits(page)).toBe(0);
  // 每一台的名稱都還看得到
  expect(await page.evaluate(() => [...document.querySelectorAll('.dev-label.noicon .nm')].every((e) => e.offsetWidth > 8 && e.textContent.trim()))).toBe(true);
  // 選取其中一台：圖示與位址回來
  const id = await page.evaluate(() => { const el = document.querySelector('.dev-label.noicon'); window.linkup.select(el.dataset.dev); return el.dataset.dev; });
  await waitScene(page);
  await expect(page.locator(`.dev-label[data-dev="${id}"] .dot`)).toBeVisible();
  await expect(page.locator(`.dev-label[data-dev="${id}"] .sub`)).toBeVisible();
  await page.evaluate(() => window.linkup.select(null));
  // 設備很多的關卡：兩側面板之間放得下每一個標籤（小螢幕會把鏡頭拉得比較遠）
  for (const no of ['12-2', '13-7', '20-1']) {
    await open(page, no);
    expect(await labelsInside(page), no + ' 的標籤都在面板之間').toEqual([]);
    const span = await page.evaluate(() => window.linkup.scene.view.span);
    expect(span).toBeLessThanOrEqual(86.01);
  }
});

/** 把設定面板（r）或任務面板（l）設成指定的寬度 */
const setW = async (page, side, w) => {
  await page.evaluate(([side, w]) => { const a = window.linkup, ui = (a.store.ui ||= {}); ui[side] = w; if (side === 'r') ui.wide = false; a.renderMissionNow(); a.renderPanel(); window.dispatchEvent(new Event('resize')); }, [side, w]);
  await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok()))));
};
const pick = async (page, no, name, tabName, solve) => {
  await open(page, no);
  await page.evaluate(([name, solve]) => { const a = window.linkup; if (solve) { a.level.solve(a.state); a.changed(); a.settleNow(); } a.select(Object.values(a.state.devices).find((d) => d.name === name).id); }, [name, !!solve]);
  if (tabName) await tab(page, tabName);
};

test('面板拖到很窄：選單的字差一點放不下就縮小一級；卡片標題、快速指令、題目換行；表格列不擠在一起，沒有水平捲軸', async ({ page }) => {
  await boot(page);
  // 選單目前的值只差一點點：字小一級（.sq），整串看得到；面板夠寬就還原
  await pick(page, '6-2', 'Switch', '連接埠', true);
  await setW(page, 'r', 350);
  const sel = page.locator('#panel select.inp', { has: page.locator('option:checked', { hasText: 'Restrict' }) });
  await expect(sel).toHaveClass(/\bsq\b/);
  expect(await sel.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeLessThan(13);
  expect(await cutControls(page), '連接埠').toEqual([]);
  await setW(page, 'r', 520);
  await expect(sel).not.toHaveClass(/\bsq\b/);
  // 選項的說明很長、整列都放不下：完整的文字寫在選單下面（不用靠滑鼠移上去）；面板拉寬、放得下就收掉
  await pick(page, '7-8', 'HQ-RT', 'VPN', true);
  await setW(page, 'r', 350);
  const long = page.locator('#panel .field[data-full]', { has: page.locator('option:checked', { hasText: 'transport' }) });
  await expect(long).toHaveAttribute('data-full', 'transport（GRE over IPsec 常用，少 20 位元組）');
  const under = await long.evaluate((f) => ({ text: getComputedStyle(f, '::after').content, below: f.getBoundingClientRect().bottom - f.querySelector('select').getBoundingClientRect().bottom }));
  expect(under.text).toContain('少 20 位元組');
  expect(under.below, '選單下面多了一行').toBeGreaterThan(12);
  await setW(page, 'r', 760);
  await expect(page.locator('#panel .field[data-full]')).toHaveCount(0);
  // 表格列裡的選單（FHRP 追蹤的物件）一樣：完整的文字寫在那一列的下面，佔一整行
  await pick(page, '8-7', 'GW-A', '介面', true);
  await setW(page, 'r', 330);
  const trk = page.locator('#panel .trow.c-trk[data-full]').first();
  await expect(trk).toHaveAttribute('data-full', 'track 1：Interface GigabitEthernet0/0/0 line-protocol');
  const row = await trk.evaluate((r) => ({ text: getComputedStyle(r, '::after').content, below: r.getBoundingClientRect().bottom - Math.max(...[...r.children].map((c) => c.getBoundingClientRect().bottom)) }));
  expect(row.text).toContain('line-protocol');
  expect(row.below, '那一列下面多了一行').toBeGreaterThan(12);
  // OSPF 區域的種類：最窄的面板也看得到整個選項（詳細的說明在下面的註解）
  await pick(page, '13-7', 'Dist-RT（ABR）', '路由', true);
  await setW(page, 'r', 330);
  await expect(page.locator('#panel .sub > .line > select.inp option:checked').first()).toHaveText('totally stubby（只剩預設路由）');
  expect(await cutControls(page), 'OSPF 區域的種類').toEqual([]);
  // 卡片的標題放不下就換行（不用省略號切掉）
  await pick(page, '2-1', 'Router', 'VPN');
  await setW(page, 'r', 330);
  const heads = await page.evaluate(() => [...document.querySelectorAll('#panel .card-h > b')].filter((b) => b.offsetWidth).map((b) => ({ t: b.textContent.slice(0, 16), cut: b.scrollWidth > b.clientWidth + 1, lines: Math.round(b.getBoundingClientRect().height / parseFloat(getComputedStyle(b).lineHeight)) })));
  expect(heads.filter((x) => x.cut)).toEqual([]);
  expect(heads.some((x) => x.lines >= 2), '有標題換成兩行').toBe(true);
  // 封包擷取的篩選框：提示文字看得到
  await pick(page, '1-1', 'PC-A', '封包擷取');
  await setW(page, 'r', 330);
  expect(await cutControls(page), '封包擷取').toEqual([]);
  // OSPFv3 鄰居的 link-local 位址自己一行；沒有水平捲軸
  await pick(page, '9-8', 'HQ-RT', '路由', true);
  await setW(page, 'r', 350);
  await expect(page.locator('#panel .rrow.long4').first()).toBeVisible();
  const nb = await page.evaluate(() => {
    const row = document.querySelector('#panel .rrow.long4'), k = [...row.children].map((c) => c.getBoundingClientRect()), body = document.querySelector('#panel .p-body');
    return { below: k[3].top >= k[2].bottom - 1, inside: k[3].right <= row.getBoundingClientRect().right + 1, scroll: body.scrollWidth - body.clientWidth };
  });
  expect(nb).toEqual({ below: true, inside: true, scroll: 0 });
  // VRF 的靜態路由：路由表與出口各佔一行，選項看得到
  await pick(page, '13-10', 'DC-PE', '路由', true);
  await setW(page, 'r', 350);
  const rx = await page.evaluate(() => [...document.querySelector('#panel .trow.c-routex').querySelectorAll('select')].map((s) => Math.round(s.getBoundingClientRect().top)));
  expect(rx[1]).toBeGreaterThan(rx[0] + 20);
  expect(await cutControls(page), 'VRF 的靜態路由').toEqual([]);
  // 負載平衡器的 Send String（一整行 HTTP 請求）會換行，整串看得到
  await pick(page, '4-8', 'BIG-IP', 'Monitors', true);
  await setW(page, 'r', 350);
  const send = page.locator('#panel textarea.inp.autogrow').first();
  await expect(send).toHaveValue(/^GET \/health HTTP\/1\.1/);
  expect(await send.evaluate((t) => t.scrollHeight - t.clientHeight)).toBeLessThanOrEqual(1);
  expect(await cutControls(page), 'Monitors').toEqual([]);
  // IPv6 的 ACL：動作與協定（ipv6（全部））都看得到
  await pick(page, '9-5', 'R1', 'ACL');
  await setW(page, 'r', 330);
  expect(await cutControls(page), 'IPv6 ACL').toEqual([]);
  // 終端機的快速指令：很長的指令換行，一個參數一個參數換；都在面板裡
  await pick(page, '15-2', 'Ansible 控制主機', '終端機');
  await setW(page, 'r', 350);
  const chips = await page.evaluate(() => {
    const body = document.querySelector('#panel .p-body').getBoundingClientRect();
    return [...document.querySelectorAll('#panel .chips .btnchip')].map((b) => ({ out: b.getBoundingClientRect().right > body.right + 1, h: Math.round(b.getBoundingClientRect().height), tok: [...b.querySelectorAll('.tok')].every((s) => s.getBoundingClientRect().height < 22), text: b.textContent }));
  });
  expect(chips.filter((c) => c.out)).toEqual([]);
  expect(chips.every((c) => c.tok), '參數不會從中間斷開').toBe(true);
  expect(chips.find((c) => c.text.includes('--check')).h).toBeGreaterThan(30);
  expect(chips.find((c) => c.text.includes('--check')).text).toMatch(/^ansible-playbook -i inventory\.ini \S+ --check -v$/);
  // 任務面板拖到最窄：題目裡很長的網址會斷行，不撐出水平捲軸
  await open(page, '15-7');
  await setW(page, 'l', 264);
  const m = await page.evaluate(() => {
    const box = document.querySelector('#mission .m-scroll'), right = document.getElementById('mission').getBoundingClientRect().right;
    return { scroll: Math.max(0, ...[box, ...box.querySelectorAll('.m-main, .m-side')].map((e) => e.scrollWidth - e.clientWidth)), out: [...document.querySelectorAll('#mission .obj .lb, #mission .obj .ans')].filter((e) => e.getBoundingClientRect().right > right).length };
  });
  expect(m).toEqual({ scroll: 0, out: 0 });
});

test('設備的面板圖：每一個埠都看得到（面板窄的時候埠縮小、放不下的群組換到下一排），不用往右捲；選擇連接埠的視窗也是', async ({ page }) => {
  await boot(page);
  const plates = () => page.evaluate(() => [...document.querySelectorAll('.faceplate')].filter((f) => f.offsetWidth).map((f) => {
    const r = f.getBoundingClientRect(), ps = [...f.querySelectorAll('.fp-port')];
    return { n: ps.length, over: f.scrollWidth - f.clientWidth, out: ps.filter((p) => { const q = p.getBoundingClientRect(); return q.left < r.left - 0.5 || q.right > r.right + 0.5; }).length, minW: Math.round(Math.min(...ps.map((p) => p.getBoundingClientRect().width))) };
  }));
  // 24 埠 + 上行埠 + 管理埠、48 埠 + QSFP、32 個 QSFP
  for (const [no, name] of [['20-1', 'Core'], ['4-2', 'Leaf-2'], ['22-6', 'Leaf-R1']]) {
    await pick(page, no, name);
    for (const w of [0, 330]) {
      if (w) await setW(page, 'r', w);
      const fp = await plates();
      expect(fp.length, `${no} ${name}`).toBe(1);
      expect(fp[0].n).toBeGreaterThan(24);
      expect({ over: fp[0].over, out: fp[0].out }, `${no} ${name}（面板 ${w || '預設'}）：沒有藏在右邊的埠`).toEqual({ over: 0, out: 0 });
      expect(fp[0].minW, '埠還點得到').toBeGreaterThanOrEqual(17);
    }
  }
  // 選擇連接埠：兩台的面板圖都完整
  await open(page, '20-1');
  await page.evaluate(() => { const a = window.linkup, id = (n) => Object.values(a.state.devices).find((d) => d.name === n).id; a.hud.openPortPick(a, id('Core'), id('DC-RT')); });
  await expect(page.locator('#modal-root .dialog.pp .faceplate')).toHaveCount(2);
  for (const f of await plates()) expect({ over: f.over, out: f.out }).toEqual({ over: 0, out: 0 });
  await closeDialog(page);
});

test('選取設備時線上的連接埠小標籤不蓋住設備的名稱、不被選取的名稱蓋住、不互相疊在一起，也不跑到面板底下', async ({ page }) => {
  await boot(page);
  // 線很短的關卡：以前小標籤一律放在線的正中間，常常就是對面那台設備的名稱
  for (const no of ['8-2', '8-10', '13-15', '4-11']) {
    await open(page, no);
    const ids = await page.evaluate(() => Object.keys(window.linkup.state.devices));
    let tags = 0;
    for (const id of ids) {
      await page.evaluate((id) => window.linkup.select(id), id);
      await waitScene(page);
      const r = await page.evaluate(() => {
        const box = (e) => e.getBoundingClientRect(), area = (q) => q.width * q.height;
        const ov = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        const m = box(document.getElementById('mission')), p = box(document.getElementById('panel'));
        const ts = [...document.querySelectorAll('.port-tag')].map((e) => ({ r: box(e), t: e.textContent }));
        const ls = [...document.querySelectorAll('.dev-label')].map((e) => ({ r: box(e), sel: e.classList.contains('sel'), t: e.textContent.slice(0, 12) })).filter((l) => l.r.width);
        const bad = [];
        ts.forEach((t, k) => {
          if (t.r.left < m.right - 1 || t.r.right > p.left + 1) bad.push(`${t.t} 在面板底下`);
          for (const l of ls) {
            const o = ov(t.r, l.r);
            if (l.sel ? o / area(t.r) > 0.4 : o / Math.min(area(t.r), area(l.r)) > 0.3) bad.push(`${t.t} ${l.sel ? '被選取的名稱蓋住' : '蓋住 ' + l.t}`);
          }
          for (const u of ts.slice(k + 1)) if (ov(t.r, u.r) / Math.min(area(t.r), area(u.r)) > 0.3) bad.push(`${t.t} 和 ${u.t} 疊在一起`);
        });
        return { n: ts.length, bad };
      });
      expect(r.bad, `${no} 選取 ${id}`).toEqual([]);
      tags += r.n;
    }
    expect(tags, `${no} 有小標籤`).toBeGreaterThan(2);
  }
});

test('面板加寬到場景只剩一條窄邊、整張圖放不下的時候，正在設定的那台設備（連同名稱）留在看得到的地方', async ({ page }) => {
  await boot(page);
  // 一整排機櫃的大拓撲：最左邊與最右邊的設備
  for (const name of ['FE-ToR', '管理工作站']) {
    await open(page, '22-2');
    const id = await page.evaluate((n) => { const a = window.linkup, d = Object.values(a.state.devices).find((x) => x.name === n) || Object.values(a.state.devices).at(-1); a.select(d.id); return d.id; }, name);
    await waitScene(page);
    await page.keyboard.press('w');
    await expect(page.locator('#panel .p-wide')).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(700); // 鏡頭移動的動畫
    await waitScene(page);
    const g = await geo(page);
    expect(g.pl - g.mr, '場景只剩窄窄一條').toBeLessThan(420);
    const r = await page.evaluate((id) => {
      const q = document.querySelector(`.dev-label[data-dev="${id}"]`).getBoundingClientRect();
      const m = document.getElementById('mission').getBoundingClientRect(), p = document.getElementById('panel').getBoundingClientRect();
      return { left: q.left >= m.right - 2, right: q.right <= p.left + 2, all: document.querySelectorAll('.dev-label').length };
    }, id);
    expect(r, name).toMatchObject({ left: true, right: true });
    // 整張圖真的放不下（不然這個測試沒有意義）
    expect((await labelsInside(page)).length, '有別的設備在面板底下').toBeGreaterThan(0);
    await page.keyboard.press('w');
  }
});

test('視窗：測驗的主題清單不用捲；平面圖放在正中間、整張看得到；有視窗開著時通知移到最上面；上方列的徽章不蓋住字、很長的關卡名稱排成兩行、故障演練的名稱不重複', async ({ page }) => {
  await boot(page);
  // 上方列：全遊戲最長的關卡名稱整串看得到（一行放不下就排成兩行），而且還在上方列裡面
  await open(page, '6-25');
  const crumb = await page.evaluate(() => {
    const b = document.querySelector('#topbar .crumb b'), q = b.getBoundingClientRect(), t = document.getElementById('topbar').getBoundingClientRect();
    return { cut: Math.max(b.scrollHeight - b.clientHeight, b.scrollWidth - b.clientWidth), inside: q.top >= t.top && q.bottom <= t.bottom, text: b.textContent };
  });
  expect(crumb.text).toContain('垃圾信過濾開了');
  expect({ cut: crumb.cut, inside: crumb.inside }).toEqual({ cut: 0, inside: true });
  await open(page, '5-4');
  const scrolls = () => page.locator('#modal-root .dialog').evaluate((d) => d.scrollHeight - d.clientHeight);
  // 測驗：錯題本 + 14 張主題卡片一頁放得下
  await page.locator('#topbar .quiz-btn').click();
  await expect(page.locator('#modal-root .qz-grid .lv').first()).toBeVisible();
  expect(await page.locator('#modal-root .qz-grid .lv').count()).toBeGreaterThan(10);
  expect(await scrolls(), '測驗清單不用捲').toBeLessThanOrEqual(1);
  await closeDialog(page);
  // 機櫃立面圖按「自動上架」會跳通知：視窗開著時通知在視窗標題的上面，不蓋住標題說明與分頁
  await page.locator('#btn-rack').click();
  await page.locator('#modal-root button', { hasText: '自動上架' }).click();
  await expect(page.locator('#toasts .toast').last()).toContainText('裝好了');
  const t = await page.evaluate(() => {
    const r = [...document.querySelectorAll('#toasts .toast')].at(-1).getBoundingClientRect(), h1 = document.querySelector('#modal-root .dialog h1').getBoundingClientRect();
    return { bottom: Math.round(r.bottom), title: Math.round(h1.top) };
  });
  expect(t.bottom, '通知在標題上面').toBeLessThanOrEqual(t.title + 2);
  // 樓層平面圖：圖在框的正中間，視窗不用捲，框裡也不用捲
  await page.locator('#modal-root .seg button', { hasText: '樓層平面圖' }).click();
  const fp = await page.evaluate(() => {
    const w = document.querySelector('#modal-root .fp-wrap'), s = w.querySelector('svg'), a = w.getBoundingClientRect(), b = s.getBoundingClientRect();
    return { off: Math.round(Math.abs((b.left - a.left) - (a.right - b.right))), inner: Math.max(w.scrollWidth - w.clientWidth, w.scrollHeight - w.clientHeight) };
  });
  expect(fp.off, '左右留的空間一樣').toBeLessThanOrEqual(3);
  expect(fp.inner, '平面圖的框不用捲').toBeLessThanOrEqual(1);
  expect(await scrolls(), '平面圖的視窗不用捲').toBeLessThanOrEqual(1);
  await closeDialog(page);
  // 沒有視窗時通知在時鐘列下面（原本的位置）
  await page.keyboard.press('m');
  await expect(page.locator('#toasts .toast').last()).toContainText('音效');
  expect(await page.evaluate(() => Math.round(document.querySelector('#toasts').getBoundingClientRect().top))).toBeGreaterThan(100);
  await page.keyboard.press('m');
  // 錯題本有兩位數的題目到期：徽章掛在「測驗」按鈕的角上，不蓋住字
  await page.evaluate(() => {
    const a = window.linkup, R = (a.store.review = {});
    for (let i = 0; i < 12; i++) R['t' + i] = { box: 1, due: 0, wrong: 1, topic: 'ip', item: { q: '題目 ' + i, options: ['a', 'b'], answer: 0, why: '' } };
    a.hud.renderTopbar(a);
  });
  const badge = page.locator('#topbar .quiz-btn .rv-dot');
  await expect(badge).toHaveText('12');
  const hit = await page.evaluate(() => {
    const b = document.querySelector('#topbar .quiz-btn'), d = b.querySelector('.rv-dot').getBoundingClientRect();
    const tw = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      if (n.parentElement.classList.contains('rv-dot') || !n.nodeValue.trim()) continue;
      const g = document.createRange(); g.selectNodeContents(n);
      const r = g.getBoundingClientRect();
      // 文字的外框是整行的高度（比字高）：上下各扣 3px 才是字本身
      if (r.width && r.left < d.right && d.left < r.right && r.top + 3 < d.bottom && d.top < r.bottom - 3) return true;
    }
    return false;
  });
  expect(hit, '徽章沒有蓋住按鈕的字').toBe(false);
  await page.evaluate(() => { const a = window.linkup; a.store.review = {}; a.hud.renderTopbar(a); });
  // 故障演練：上方列只寫一次「故障演練」
  await page.keyboard.press('l');
  await page.locator('#modal-root .mode-cards .lv', { hasText: '故障演練' }).click();
  await page.locator('#modal-root .chip, #modal-root button').filter({ hasText: '2-4 跨 VLAN 路由' }).first().click();
  await expect(page.locator('#topbar .crumb b')).toHaveText('故障演練：跨 VLAN 路由');
  expect((await page.locator('#topbar .crumb').textContent()).split('演練').length - 1).toBe(1);
});
