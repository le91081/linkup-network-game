// 第 34 階段：一次上線八台 Leaf（21-6）—— Ansible 分頁有五個檔案（inventory、兩個 playbook、變數檔、範本），--check / --diff / --limit，
// 先套一台、驗證、修範本、再全部；終端機的 ls / cat / ansible-playbook。兩種螢幕大小都跑
import { test, expect, boot, scan, waitScene } from './helpers.mjs';

async function open(page, id) {
  await page.evaluate((id) => { const app = window.linkup; app.openLevel(app.levels.find((l) => l.id === id), { fresh: true }); app.settleNow(); }, id);
  await waitScene(page);
}
const runAll = async (page) => page.evaluate(async () => {
  const app = window.linkup, sim = app.engine;
  return app.level.objectives.map((o) => (o.type === 'check' ? o.test(app.state) === true : sim.runObjective(app.state, o).pass));
});
async function ansibleTab(page) {
  await page.evaluate(() => window.linkup.select('ctl'));
  await expect(page.locator('#panel .p-title h2')).toHaveText('Ansible 控制主機');
  await page.locator('#panel .tab', { hasText: 'Ansible' }).first().click();
}
const file = (page, name) => page.locator('#panel .seg button', { hasText: name }).first().click();
async function setSw(page, text, on) {
  const lab = page.locator('#panel label.switch', { hasText: text });
  if ((await lab.locator('input').isChecked()) !== on) await lab.locator('i').click();
  await expect(lab.locator('input')).toBeChecked({ checked: on });
}
const cmdLine = (page) => page.locator('#panel .ans-bar .api-curl');
const out = (page) => page.locator('#panel .ans-out .term-out');
async function run(page, expectCmd) {
  await expect(cmdLine(page)).toHaveText('$ ' + expectCmd);
  await page.locator('#panel .ans-bar button', { hasText: '執行' }).click();
  await expect(out(page).locator('.tl.cmd')).toHaveText('$ ' + expectCmd);
}
/** 把編輯框裡的一段文字換掉（和使用者改完離開編輯框一樣） */
async function edit(page, from, to) {
  const area = page.locator('#panel textarea.ans-edit');
  const v = await area.inputValue();
  expect(v).toContain(from);
  await area.fill(v.replace(from, to));
  await area.dispatchEvent('change');
}
const limit = (page, v) => page.locator('#panel label.field input.inp').fill(v);

test('21-6：先 --check、先套一台、驗證抓到範本的錯、修好再套八台，七個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l201');
  expect(await runAll(page)).toEqual([false, false, false, false, false, false, false]);
  await ansibleTab(page);
  await expect(page.locator('#panel .seg button')).toHaveText(['inventory.ini', 'site.yml', 'validate.yml', 'group_vars/leaf.yml', 'templates/leaf.j2']);
  await file(page, 'templates/leaf.j2');
  await expect(page.locator('#panel .api-lint')).toContainText('範本的區塊都有成對');
  await expect(page.locator('#panel textarea.ans-edit')).toHaveValue(/router bgp \{\{ 65100 \+ id \| int \}\}/);
  expect(await scan(page, '#panel', 'Ansible 分頁（範本）')).toEqual([]);
  // 1. --check --diff：leaf7 連不上，其他的列出會多哪幾行
  await file(page, 'site.yml');
  await setSw(page, '--check', true);
  await setSw(page, '--diff', true);
  await run(page, 'ansible-playbook -i inventory.ini site.yml --check --diff');
  await expect(out(page)).toContainText('fatal: [leaf7]: UNREACHABLE!');
  await expect(out(page)).toContainText('+router bgp 65101');
  await expect(out(page)).toContainText('+  neighbor 10.0.2.0');
  expect(await page.evaluate(() => !!window.linkup.state.devices.l1.bgp)).toBe(false);
  expect(await scan(page, '#panel', 'Ansible 分頁（--check --diff 的輸出）')).toEqual([]);
  await file(page, 'inventory.ini');
  await edit(page, '10.99.0.71', '10.99.0.17');
  await file(page, 'site.yml');
  await setSw(page, '--diff', false);
  await run(page, 'ansible-playbook -i inventory.ini site.yml --check');
  await expect(out(page).locator('.tl.recap')).toHaveCount(8);
  await expect(out(page)).not.toContainText('UNREACHABLE');
  // 2. 先套一台，驗證
  await setSw(page, '--check', false);
  await limit(page, 'leaf1');
  await run(page, 'ansible-playbook -i inventory.ini site.yml --limit leaf1');
  await expect(out(page)).toContainText('changed: [leaf1]');
  await expect(out(page).locator('.tl.recap')).toHaveCount(1);
  await file(page, 'validate.yml');
  await run(page, 'ansible-playbook -i inventory.ini validate.yml --limit leaf1');
  await expect(out(page)).toContainText('往 10.1.9.0/24 沒有同時用到兩台 Spine');
  expect(await runAll(page)).toEqual([false, true, false, false, false, false, false]);
  // 3. 修範本：少了 maximum-paths
  await file(page, 'templates/leaf.j2');
  await edit(page, '    network 10.1.{{ id }}.0/24\n', '    network 10.1.{{ id }}.0/24\n    maximum-paths 4\n');
  await file(page, 'site.yml');
  await run(page, 'ansible-playbook -i inventory.ini site.yml --limit leaf1');
  await file(page, 'validate.yml');
  await run(page, 'ansible-playbook -i inventory.ini validate.yml --limit leaf1');
  await expect(out(page)).toContainText('All assertions passed');
  // 4. 八台
  await limit(page, '');
  await file(page, 'site.yml');
  await run(page, 'ansible-playbook -i inventory.ini site.yml');
  await expect(out(page)).toContainText('changed: [leaf8]');
  await file(page, 'validate.yml');
  await run(page, 'ansible-playbook -i inventory.ini validate.yml');
  await expect(out(page).locator('.tl.recap')).toHaveCount(8);
  await expect(out(page)).not.toContainText('fatal');
  await file(page, 'site.yml');
  await run(page, 'ansible-playbook -i inventory.ini site.yml');
  await expect(out(page)).toContainText('ok: [leaf8]');
  await expect(out(page)).not.toContainText('changed: [');
  expect(await scan(page, '#panel', 'Ansible 分頁（PLAY RECAP）')).toEqual([]);
  await page.evaluate(() => { window.linkup.state.answers = { check: 'no', blast: 'all' }; });
  expect(await runAll(page)).toEqual([true, true, true, true, true, true, true]);
});

test('21-6：終端機 ls / cat 看得到範本與變數檔；ansible-playbook 可以跑第二個 playbook 與 --diff', async ({ page }) => {
  await boot(page);
  await open(page, 'l201');
  await page.evaluate(() => window.linkup.select('ctl'));
  await page.locator('#panel .tab', { hasText: '終端機' }).first().click();
  const input = page.locator('#panel .term-input'), term = page.locator('#panel .term-out');
  for (const c of ['ls', 'ls templates', 'cat group_vars/leaf.yml', 'ansible-galaxy collection list', 'ansible-playbook -i inventory.ini site.yml --check --diff --limit leaf2', 'ansible-playbook -i inventory.ini validate.yml --limit leaf2', 'ansible-playbook -i inventory.ini nope.yml']) {
    await input.click(); await input.fill(c); await input.press('Enter');
  }
  await expect(term).toContainText('group_vars  inventory.ini  site.yml  templates  validate.yml');
  await expect(term).toContainText('spine_asn: 65000');
  await expect(term).toContainText('cisco.nxos');
  await expect(term).toContainText('+router bgp 65102');
  await expect(term).toContainText('+  ip address 10.0.1.3/31');
  // 還沒有設定的 Leaf：鄰居一直建立不起來，until 試完次數之後失敗
  await expect(term).toContainText('FAILED - RETRYING: [leaf2]');
  await expect(term).toContainText('Retries exhausted');
  await expect(term).toContainText('這台主機上的 playbook 是 site.yml、validate.yml');
  expect(await scan(page, '#panel', 'Ansible 控制主機的終端機')).toEqual([]);
  expect(await page.evaluate(() => { const a = window.linkup.state.dyn.ansible; return [a.checked, !!a.firstApply].join(); })).toBe('true,false');
});
