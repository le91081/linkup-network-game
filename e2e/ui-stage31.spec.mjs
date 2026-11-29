// 第 31 階段：400G 的線材與 FEC（22-5）—— 線材選單換線材與 MPO 極性、show interface fec、ethtool --show-fec、400G 拆成 4 × 100G，兩種螢幕大小都跑
import { test, expect, boot, scan, waitScene } from './helpers.mjs';

async function open(page, id) {
  await page.evaluate((id) => { const app = window.linkup; app.openLevel(app.levels.find((l) => l.id === id), { fresh: true }); app.settleNow(); }, id);
  await waitScene(page);
}
async function pick(page, id) {
  await page.evaluate((i) => window.linkup.select(i), id);
  await expect(page.locator('#panel .p-title h2')).toHaveText(await page.evaluate((i) => window.linkup.state.devices[i].name, id));
}
const tab = (page, name) => page.locator('#panel .tab', { hasText: name }).first().click();
async function typeCmd(page, ...cmds) {
  const input = page.locator('#panel .term-input');
  for (const cmd of cmds) { await input.click(); await input.fill(cmd); await input.press('Enter'); }
}
const runAll = async (page) => page.evaluate(async () => {
  const app = window.linkup, sim = app.engine;
  sim.settle(app.state);
  return app.level.objectives.map((o) => (o.type === 'check' ? o.test(app.state) === true : sim.runObjective(app.state, o).pass));
});
/** 打開 Leaf-1 某個埠那條線的選單（點線的操作在別的測試裡驗過了，這裡直接叫出選單） */
async function cableMenu(page, pid) {
  await page.mouse.click(8, 8); // 關掉上一個選單
  await page.evaluate((p) => { const app = window.linkup, c = app.state.cables.find((x) => x.a.dev === 'l1' && x.a.port === p); app.scene.h.onCable(c.id, 420, 260); }, pid);
  const pop = page.locator('.popover.cable');
  await expect(pop).toBeVisible();
  return pop;
}
const flows = (page) => page.evaluate(() => window.linkup.state.rt.roce.flows.map((f) => (f.ok ? `${Math.round(f.gbps)}/${f.state}` : 'X')).join(' '));

test('22-5：線材選單換成 AEC / AOC、MPO 換成 Type-B、網路卡的 FEC 改回 RS，六個目標通過', async ({ page }) => {
  await boot(page);
  await open(page, 'l198');
  expect(await runAll(page)).toEqual([false, false, false, false, false, false]);
  expect(await flows(page)).toBe('25/crc X');
  // Leaf-1 的 CLI：一條 connected、兩條 notconnect；FEC 的表
  await pick(page, 'l1');
  await tab(page, 'CLI');
  await typeCmd(page, 'enable', 'show interface fec', 'show running-config | include breakout');
  const out = page.locator('#panel .term-out');
  await expect(out).toContainText(/Eth1\/29 +0x1a\w+ +auto +Rs-fec +connected +400G +QSFP-DD-400G-CR/);
  await expect(out).toContainText(/Eth1\/31 +0x1a\w+ +auto +auto +notconnect +400G +QSFP-DD-400G-DR4/);
  await expect(out).toContainText('Eth1/1/2：兩端的 FEC 不一致');
  await expect(out).toContainText('interface breakout module 1 port 1 map 100g-4x');
  expect(await scan(page, '#panel', 'Nexus 的 CLI（FEC）')).toEqual([]);
  // 往 Spine-1 的被動銅纜：3.5 公尺，超過 400G 的 3 公尺
  let pop = await cableMenu(page, 'Eth1/29');
  await expect(pop).toContainText('這種線材在 400G 最長 3 公尺');
  await expect(pop).toContainText('被動銅纜拉了 3.5 公尺');
  expect(await scan(page, '.popover.cable', '線材的選單（被動銅纜太長）')).toEqual([]);
  await pop.locator('select[data-kind]').selectOption('aec');
  await expect(page.locator('.popover.cable')).toContainText('AEC 主動式銅纜');
  await expect(page.locator('.popover.cable')).not.toContainText('被動銅纜拉了');
  // 往 Spine-2：15 公尺，換 AOC
  pop = await cableMenu(page, 'Eth1/30');
  await expect(pop).toContainText('沒有燈號：DAC 直連銅纜在 400G 最長只能拉 3 公尺，但這兩台設備相距 15 公尺');
  await pop.locator('select[data-kind]').selectOption('aoc');
  await expect(page.locator('.popover.cable')).toContainText('自動協商：400 Gbps');
  // 往 Spine-3：光纖，MPO 的極性
  pop = await cableMenu(page, 'Eth1/31');
  await expect(pop).toContainText('MPO 跳線的極性不對（Type-A，直通）');
  await expect(pop.locator('select[data-kind]')).toHaveValue('smf');
  await expect(pop.locator('select.xcvr-sel').first()).toHaveValue('QDD-400G-DR4-S');
  expect(await scan(page, '.popover.cable', '線材的選單（光纖與 MPO 極性）')).toEqual([]);
  await pop.locator('[data-polarity] select').selectOption('B');
  await expect(page.locator('.popover.cable')).toContainText('收到 -3.7 dBm');
  await page.mouse.click(8, 8);
  expect(await page.evaluate(() => ['Eth1/29', 'Eth1/30', 'Eth1/31'].map((p) => (window.linkup.state.rt.links['l1:' + p] ? 1 : 0)).join(''))).toBe('111');
  // GPU-2 的網路卡：FEC 是關的
  await pick(page, 'gpu2');
  await tab(page, '終端機');
  await typeCmd(page, 'ethtool --show-fec rdma1', 'ethtool --set-fec rdma1 encoding rs', 'sudo ethtool --set-fec rdma1 encoding rs', 'ethtool --show-fec rdma1');
  const term = page.locator('#panel .term-out');
  await expect(term).toContainText('Supported/Configured FEC encodings: Off');
  await expect(term).toContainText('Operation not permitted');
  await expect(term).toContainText('Active FEC encoding: RS');
  expect(await scan(page, '#panel', 'GPU 伺服器的終端機（FEC）')).toEqual([]);
  await page.evaluate(() => { const app = window.linkup; app.settleNow(); app.state.answers = { reach: ['aoc', 'smf'], watts: '320' }; });
  expect(await flows(page)).toBe('100/full 100/full');
  expect(await runAll(page)).toEqual([true, true, true, true, true, true]);
});

test('400G 的埠：breakout 卡片拆成 4 × 100G；fec 指令在 400G 上關不掉', async ({ page }) => {
  await boot(page);
  await open(page, 'l198');
  await pick(page, 's1');
  await tab(page, '連接埠');
  const card = page.locator('#panel .card.breakout');
  await expect(card).toContainText('一個 400G 的 QSFP-DD 埠可以拆成 4 個 100G 的埠');
  const row = card.locator('.field', { hasText: 'Eth1/5' }).first();
  await expect(row.locator('select option')).toHaveText(['不拆（400G）', '拆成 4 × 100G（100g-4x）']);
  await row.locator('select').selectOption('100g-4x');
  await expect.poll(() => page.evaluate(() => window.linkup.state.devices.s1.ports.filter((p) => p.parent === 'Eth1/5').map((p) => p.media + p.speed).join())).toBe('qsfp100000,qsfp100000,qsfp100000,qsfp100000');
  expect(await scan(page, '#panel', 'Nexus 9332D 的連接埠分頁（breakout）')).toEqual([]);
  await tab(page, 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'interface ethernet 1/1', 'fec off', 'fec rs-fec', 'end', 'show running-config | include fec|breakout');
  const out = page.locator('#panel .term-out');
  await expect(out).toContainText('ERROR: FEC validation failed on eth1/1 due to incompatible configured speed or transceiver type');
  await expect(out).toContainText('interface breakout module 1 port 5 map 100g-4x');
  await expect(out).toContainText(' fec rs-fec');
});
