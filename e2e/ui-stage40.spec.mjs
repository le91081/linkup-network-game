// 第 40 階段：知識庫補齊與觀念連結的整理 —— 每一篇文章都打得開（標題、沒有怪字、內文不超出閱讀區、都有常見的錯誤或深入了解）；
// 逐關修正過的「這一關會用到」清單；名詞連結照上下文連到對的那一則。兩種螢幕大小都跑
import { test, expect, boot, scan, waitScene } from './helpers.mjs';

async function open(page, id) {
  await page.evaluate((id) => { const app = window.linkup; app.openLevel(app.levels.find((l) => l.id === id), { fresh: true }); app.settleNow(); }, id);
  await waitScene(page);
}
const kbTab = (page) => page.locator('#mission .m-tabs .tab', { hasText: '知識庫' });
const dlg = (page) => page.locator('#modal-root .dialog.kbr');
/** 打開閱讀視窗，回傳「這一關會用到」的文章標題 */
async function mine(page, id) {
  await open(page, id);
  // 閱讀視窗會記得上次看到哪一篇：回到首頁再開
  await page.evaluate(() => { const k = window.linkup.kb; if (k) { k.id = null; k.q = ''; k.back = []; } });
  await kbTab(page).click();
  await expect(dlg(page).locator('.kbr-sec').first().locator('.kbr-h2')).toContainText('這一關會用到');
  const names = await dlg(page).locator('.kbr-sec').first().locator('.kbr-card .kbr-card-h b').evaluateAll((els) => els.map((e) => e.firstChild.textContent));
  return names;
}
const closeKb = async (page) => { await page.keyboard.press('Escape'); await expect(page.locator('#modal-root .backdrop')).toHaveCount(0); };

test('知識庫的每一篇文章都打得開：標題對、沒有怪字、內文不超出閱讀區，而且有「常見的錯誤」或「深入了解」', async ({ page }) => {
  test.setTimeout(120000);
  await boot(page);
  await open(page, 'l08');
  await kbTab(page).click();
  await expect(dlg(page)).toBeVisible();
  const total = await dlg(page).locator('.kbr-sec').evaluateAll((secs) => secs.slice(1).reduce((n, s) => n + s.querySelectorAll('.kbr-card').length, 0));
  expect(total).toBeGreaterThanOrEqual(190);
  const res = await page.evaluate(async () => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
    const root = () => document.querySelector('#modal-root .dialog.kbr');
    const cat = (i) => root().querySelectorAll('.kbr-nav .kbr-cat')[i];
    const out = { n: 0, bad: [], table: 0, cmd: 0, steps: 0 };
    const cats = root().querySelectorAll('.kbr-nav .kbr-cat').length;
    for (let c = 0; c < cats; c++) {
      if (!cat(c).classList.contains('open')) { cat(c).querySelector('.kbr-cat-h').click(); await frame(); }
      const n = cat(c).querySelectorAll('.kbr-item').length;
      for (let i = 0; i < n; i++) {
        const item = cat(c).querySelectorAll('.kbr-item')[i], name = item.textContent;
        item.click();
        await frame();
        const d = root(), h1 = d.querySelector('.kbr-art .kb-title h1'), text = d.querySelector('.kbr-text');
        out.n++;
        if (!h1 || h1.textContent !== name) { out.bad.push(name + '：標題是「' + (h1 && h1.textContent) + '」'); continue; }
        out.bad.push(...window.__scan(d, name));
        if (text.scrollWidth > text.clientWidth + 1) out.bad.push(name + '：內文超出閱讀區 ' + text.scrollWidth + ' > ' + text.clientWidth);
        if (!d.querySelector('.kb-pit') && !d.querySelector('.kbr-toc')) out.bad.push(name + '：沒有常見的錯誤，也沒有深入了解');
        if (!d.querySelector('.kbr-rail .kbr-rel')) out.bad.push(name + '：沒有相關的觀念');
        if (d.querySelector('.kb-table')) out.table++;
        if (d.querySelector('.kb-cmd')) out.cmd++;
        if (d.querySelector('.kb-steps')) out.steps++;
        if (!cat(c).classList.contains('open')) out.bad.push(name + '：所在的分類沒有展開');
      }
    }
    return out;
  });
  expect(res.bad).toEqual([]);
  expect(res.n).toBe(total);
  expect(res.table).toBeGreaterThan(70);
  expect(res.cmd).toBeGreaterThan(120);
});

test('逐關修正過的觀念清單：撞名的標籤不連錯，補上的文章出現在用得到的關卡', async ({ page }) => {
  await boot(page);
  // Juniper 那一關：多了「不同廠牌的命令列」；文章有對照表與 Junos 的指令，旁邊列出這一關
  let names = await mine(page, 'l161');
  expect(names).toContain('不同廠牌的命令列');
  expect(names).toContain('Trunk');
  await dlg(page).locator('.kbr-sec').first().locator('.kbr-card', { hasText: '不同廠牌的命令列' }).click();
  await expect(dlg(page).locator('.kbr-art .kb-title h1')).toHaveText('不同廠牌的命令列');
  await expect(dlg(page).locator('.kb-table')).toContainText('native-vlan-id 99');
  await expect(dlg(page).locator('.kb-cmd', { hasText: 'Junos' }).locator('pre')).toContainText('commit check');
  await expect(dlg(page).locator('.kb-pit')).toContainText('Junos 改完忘了 commit');
  await expect(dlg(page).locator('.kbr-rail .lvchip.done')).toHaveText('10-13');
  await expect(dlg(page).locator('.kbr-rail .lvchip', { hasText: /^10-15$/ })).toHaveCount(1);
  expect(await scan(page, '#modal-root', '知識庫：不同廠牌的命令列')).toEqual([]);
  await closeKb(page);
  // EVPN：route-target 是 EVPN 的，不是 MPLS L3VPN；Nexus 的關卡都有 NX-OS 那一篇
  names = await mine(page, 'l203');
  expect(names).toContain('EVPN 控制層');
  expect(names).toContain('NX-OS 和 IOS 哪裡不一樣');
  expect(names).not.toContain('MPLS L3VPN');
  await closeKb(page);
  // MST 的 revision 不是 VTP 的
  names = await mine(page, 'l138');
  expect(names).toContain('MST');
  expect(names).not.toContain('VTP');
  await closeKb(page);
  // 政策路由：route-map 那一篇是關卡自己指定的（kbAdd），重分配不該出現
  names = await mine(page, 'l78');
  expect(names).toContain('政策路由');
  expect(names).toContain('route-map、prefix-list 與路由過濾');
  expect(names).not.toContain('路由重分配');
  await closeKb(page);
  // 升級韌體那一關：劇情裡的「VLAN 30」不算這一關的觀念（kbDrop）
  names = await mine(page, 'l143');
  expect(names).toContain('韌體升級與 ROMMON');
  expect(names).not.toContain('VLAN');
  await closeKb(page);
  // RTBH：Null0 是請業者丟掉，不是路由彙總；「故障排除」的標籤連到排查的方法
  names = await mine(page, 'l205');
  expect(names).toContain('DoS 與 DDoS');
  expect(names).not.toContain('路由彙總');
  await closeKb(page);
  names = await mine(page, 'l206');
  expect(names).toEqual(expect.arrayContaining(['Wi-Fi 為什麼慢', '故障排除的方法']));
  expect(names).not.toContain('VLAN');
  await closeKb(page);
});

test('名詞連結照上下文：Wi-Fi 的預先共用金鑰連到 WPA2 與 WPA3；補強過的舊文章有新的段落、對照表與指令', async ({ page }) => {
  await boot(page);
  await open(page, 'l107');
  const term = page.locator('#panel .card.learn .kterm', { hasText: '預先共用金鑰' });
  await expect(term).toHaveAttribute('data-k', 'wifi-security');
  await term.click();
  await expect(dlg(page).locator('.kbr-art .kb-title h1')).toHaveText('WPA2 與 WPA3');
  // 補上的內容：歷史順序那一段與常見的錯誤
  await expect(dlg(page).locator('.kbr-text')).toContainText('WEP（早就破解了）');
  await expect(dlg(page).locator('.kb-pit')).toContainText('混合模式開著就以為是 WPA3');
  // 從相關的觀念走到新的文章
  await dlg(page).locator('.kbr-rel', { hasText: 'Wi-Fi 的世代' }).click();
  await expect(dlg(page).locator('.kbr-art .kb-title h1')).toHaveText('Wi-Fi 的世代：802.11n 到 Wi-Fi 7');
  await expect(dlg(page).locator('.kb-table')).toContainText('4096-QAM、MLO');
  expect(await scan(page, '#modal-root', '知識庫：Wi-Fi 的世代')).toEqual([]);
  // 搜尋找得到補上的文章與補強的內容
  await dlg(page).locator('.kb-q').fill('sAMAccountName');
  await expect(dlg(page).locator('.kbr-card').first()).toContainText('LDAP 與 Active Directory');
  await dlg(page).locator('.kb-q').fill('giaddr');
  const relay = dlg(page).locator('.kbr-card').filter({ has: page.locator('.kbr-card-h b', { hasText: /^DHCP Relay$/ }) });
  await expect(relay).toHaveCount(1);
  await relay.click();
  await expect(dlg(page).locator('.kbr-art .kb-title h1')).toHaveText('DHCP Relay');
  await expect(dlg(page).locator('.kb-steps')).toContainText('把自己這個介面的位址填進 giaddr');
  expect(await scan(page, '#modal-root', '知識庫：DHCP Relay')).toEqual([]);
});
