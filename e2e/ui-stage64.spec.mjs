// 第 64 階段：模擬更接近真的設備。主機的 ping（一直送到 Ctrl+C）與 SNMP 工具、改網卡的 MAC、
// MAC 位址表決定訊框送到哪裡、FHRP 的驗證、傳統的 PVST+（listening / learning / max age）與擷取到的 BPDU、IPv6 的鄰居快取與擷取得到的 IPv6 封包。兩種螢幕大小都跑
import { test, expect, boot, scan, waitScene } from './helpers.mjs';

async function open(page, id, solve = true) {
  await page.evaluate(([id, solve]) => {
    const app = window.linkup;
    app.openLevel(app.levels.find((l) => l.id === id), { fresh: true });
    if (solve) { app.level.solve(app.state); app.changed(); }
    app.settleNow();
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
const tick = (page, n) => page.evaluate((n) => window.linkup.tick(n), n);
const out = (page) => page.locator('#panel .term-out');
const RST = new RegExp('RST[.] (TC [+] )?Root = 4096/1/'); // 剛解完這一關（STP 重新啟用）：前 35 秒的 BPDU 帶著 TC 旗標
const cut = (page, a, b) => page.evaluate(([a, b]) => {
  const app = window.linkup, s = app.state;
  s.cables = s.cables.filter((c) => !((c.a.dev === a && c.b.dev === b) || (c.a.dev === b && c.b.dev === a)));
  app.changed();
}, [a, b]);

test('主機的終端機：ping 一直送到 Ctrl+C 才印統計；改了網卡的 MAC 冒用別台，交換器的記錄檔看得到 MAC flapping', async ({ page }) => {
  await boot(page);
  await open(page, 'l174');
  await pick(page, 'pc-a', '終端機');
  // 一秒一個，沒有 -c 就不會自己停
  await typeCmd(page, 'ping 192.168.10.20');
  await expect(out(page)).toContainText('64 bytes from 192.168.10.20: icmp_seq=1');
  await tick(page, 3);
  await expect(out(page)).toContainText('icmp_seq=3');
  await expect(out(page)).not.toContainText('ping statistics');
  await page.locator('#panel .term-input').press('Control+c');
  await expect(out(page)).toContainText('--- 192.168.10.20 ping statistics ---');
  await expect(out(page)).toContainText(/\d+ packets transmitted, \d+ received, 0% packet loss/);
  await typeCmd(page, 'clear', 'ping -c 2 192.168.10.20');
  await tick(page, 2);
  await expect(out(page)).toContainText('2 packets transmitted, 2 received, 0% packet loss');
  // 改 MAC：要 root；ip link 看得到燒在網卡上的那一個
  const macB = await page.evaluate(() => window.linkup.state.devices['pc-b'].ifaces[0].rt.mac);
  await typeCmd(page, 'clear', `ip link set dev eth0 address ${macB}`);
  await expect(out(page)).toContainText('RTNETLINK answers: Operation not permitted');
  await typeCmd(page, `sudo ip link set dev eth0 address ${macB}`, 'ip link show eth0', 'ethtool -P eth0');
  await expect(out(page)).toContainText(`link/ether ${macB} brd ff:ff:ff:ff:ff:ff permaddr `);
  await expect(out(page)).toContainText('Permanent address: ');
  // 和 PC-B 同一個 MAC：送給它的訊框，交換器以為目的地就在進來的那個埠
  await typeCmd(page, 'clear', 'ping -c 1 192.168.10.12');
  await tick(page, 1);
  await expect(out(page)).toContainText('用的是同一個 MAC 位址');
  // 其他設備照樣通；PC-B 再送訊框，交換器的表就指回去，記錄檔印 MACFLAP
  await typeCmd(page, 'clear', 'ping -c 1 192.168.10.20');
  await tick(page, 1);
  await expect(out(page)).toContainText('1 packets transmitted, 1 received');
  await pick(page, 'pc-b', '終端機');
  await typeCmd(page, 'ping -c 1 192.168.10.20');
  await tick(page, 3);
  await expect(out(page)).toContainText('1 packets transmitted, 1 received');
  expect(await page.evaluate(() => ((window.linkup.state.dyn.log || {}).sw || []).some((e) => /SW_MATM-4-MACFLAP_NOTIF: Host .* in vlan 1 is flapping between port/.test(e.line)))).toBe(true);
  // 設定畫面標出這張網卡的 MAC 改過
  await pick(page, 'pc-a', '網路設定');
  await expect(page.locator('#panel .chip', { hasText: '改過' })).toBeVisible();
  expect(await scan(page, '#panel', 'PC-A・網路設定')).toEqual([]);
});

test('主機的 snmpwalk / snmpget / snmpset：問得到 system 與介面表；唯讀的 community 不能改', async ({ page }) => {
  await boot(page);
  await open(page, 'l43', false);
  const ip = await page.evaluate(() => {
    const app = window.linkup, d = app.state.devices.core;
    Object.assign(d.mgmt, { snmp: 'v2c', community: 'public' });
    app.changed(); app.settleNow();
    const n = d.ifaces.find((i) => i.rt.ip != null).rt.ip;
    return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
  });
  await pick(page, 'nms', '終端機');
  await typeCmd(page, `snmpwalk -v2c -c public ${ip} system`);
  await expect(out(page)).toContainText('SNMPv2-MIB::sysName.0 = STRING: SW-Core');
  await expect(out(page)).toContainText('DISMAN-EVENT-MIB::sysUpTimeInstance = Timeticks: (');
  await typeCmd(page, 'clear', `snmpget -v2c -c public ${ip} ifDescr.1 sysName.0`);
  await expect(out(page)).toContainText('IF-MIB::ifDescr.1 = STRING: ');
  await typeCmd(page, 'clear', `snmpset -v2c -c public ${ip} sysName.0 s Hacked`);
  await expect(out(page)).toContainText('Reason: noAccess');
  expect(await page.evaluate(() => window.linkup.state.devices.core.name)).toBe('SW-Core');
  expect(await scan(page, '#panel', 'NMS・終端機')).toEqual([]);
});

test('FHRP 的驗證：只有一台設了 MD5，兩台都聽不到對方，卡片上說明原因', async ({ page }) => {
  await boot(page);
  await open(page, 'l183');
  await pick(page, 'dsw1', 'L3 介面');
  const btn = page.locator('#panel .advbtn', { hasText: '驗證與計時器' }).first();
  await btn.scrollIntoViewIfNeeded();
  await btn.click();
  const blk = page.locator('#panel .mtu-blk', { hasText: '驗證與計時器' }).first();
  await blk.locator('select').first().selectOption('md5');
  const key = page.locator('#panel .mtu-blk', { hasText: '驗證與計時器' }).first().locator('input').first();
  await key.fill('S3cret');
  await key.press('Enter');
  await tick(page, 15);
  await expect(page.locator('#panel .card', { hasText: '驗證與計時器' }).first()).toContainText('的驗證和這台不一樣');
  await expect(page.locator('#panel .advbtn', { hasText: '驗證與計時器' }).first()).toContainText('MD5 驗證');
  await page.locator('#panel .tab', { hasText: 'CLI' }).first().click();
  await typeCmd(page, 'show standby');
  await expect(out(page)).toContainText('Authentication MD5, key-string');
  expect(await scan(page, '#panel', 'DSW-1・CLI')).toEqual([]);
});

test('傳統的 PVST+：模式改成 pvst，別的地方斷線要先等 max age、再 listening、learning；計時器與 UplinkFast 在「安全」分頁', async ({ page }) => {
  await boot(page);
  await open(page, 'l23');
  await pick(page, 'sw-b', '安全');
  const card = page.locator('#panel .card', { hasText: '生成樹協定' }).first();
  await expect(card).toContainText('被封鎖的連接埠：Gi0/10');
  // 三台都改成 pvst（另外兩台直接改設定），等它收斂
  await page.evaluate(() => { const app = window.linkup; for (const id of ['sw-c', 'sw-a']) app.state.devices[id].sw.stp.mode = 'pvst'; app.changed(); });
  await card.locator('select').first().selectOption('pvst');
  await expect(page.locator('#panel .card', { hasText: '生成樹協定' }).first()).toContainText('傳統的 STP 靠計時器收斂');
  expect(await page.evaluate(() => window.linkup.state.devices['sw-b'].rt.wait['Gi0/9'] > 20)).toBe(true); // 換模式：每個埠重新走一次
  await page.evaluate(() => window.linkup.settleNow());
  // 計時器與快速收斂
  const adv = page.locator('#panel .advbtn', { hasText: '計時器與快速收斂' });
  await adv.click();
  const blk = page.locator('#panel .mtu-blk', { hasText: '計時器與快速收斂' }).first();
  await expect(blk.locator('.field')).toHaveCount(3);
  await blk.locator('label, .toggle', { hasText: 'UplinkFast' }).first().click();
  await expect(page.locator('#panel .advbtn', { hasText: '計時器與快速收斂' })).toContainText('UplinkFast');
  await expect(page.locator('#panel .mtu-blk', { hasText: '計時器與快速收斂' }).first()).toContainText('會變成 49152');
  expect(await scan(page, '#panel', 'SW-B・安全')).toEqual([]);
  await page.locator('#panel .mtu-blk', { hasText: '計時器與快速收斂' }).first().locator('label, .toggle', { hasText: 'UplinkFast' }).first().click();
  await page.evaluate(() => window.linkup.settleNow());
  // 拔掉 SW-Core — SW-A：SW-B 自己什麼都沒斷（間接的故障）
  await cut(page, 'sw-c', 'sw-a');
  await expect(page.locator('#panel .card', { hasText: '生成樹協定' }).first()).toContainText('正在從備援改成轉送：Gi0/10（VLAN 1）在等原本記著的 BPDU 過期');
  await page.locator('#panel .tab', { hasText: 'CLI' }).first().click();
  await typeCmd(page, 'show spanning-tree');
  await expect(out(page)).toContainText('Spanning tree enabled protocol ieee');
  await expect(out(page)).toContainText(/Gi0\/10 +Altn +BLK +P2p/);
  await tick(page, 22);
  await typeCmd(page, 'clear', 'show spanning-tree');
  await expect(out(page)).toContainText(/Gi0\/10 +Desg +LSN +P2p/);
  // PC-A 這段時間到不了伺服器，說明裡寫出是哪個埠還在等
  await pick(page, 'pc-a', '終端機');
  await typeCmd(page, 'ping -c 1 192.168.1.10');
  await expect(out(page)).toContainText('原本被 STP 擋下當備援，正在改成轉送');
  await tick(page, 30);
  await typeCmd(page, 'clear', 'ping -c 1 192.168.1.10');
  await tick(page, 1);
  await expect(out(page)).toContainText('1 packets transmitted, 1 received');
  expect(await scan(page, '#panel', 'PC-A・終端機')).toEqual([]);
});

test('擷取到的 BPDU 跟著模式變：Rapid PVST+ 是 RST BPDU，傳統的 PVST+ 是設定 BPDU（版本 0），帶著根橋的計時器', async ({ page }) => {
  await boot(page);
  await open(page, 'l23');
  await pick(page, 'pc-b', '封包擷取');
  await page.locator('#panel .btn', { hasText: '開始擷取' }).click();
  await tick(page, 6);
  const list = page.locator('#panel .cap-list');
  await expect(list.locator('.cap-row', { hasText: RST }).first()).toBeVisible();
  await list.locator('.cap-row', { hasText: RST }).first().click();
  await expect(page.locator('#panel .cap-detail')).toContainText('2 (Rapid Spanning Tree)');
  // 根橋的 hello time 改成 1 秒、三台改成 pvst
  await page.evaluate(() => {
    const app = window.linkup;
    for (const id of ['sw-c', 'sw-a', 'sw-b']) app.state.devices[id].sw.stp.mode = 'pvst';
    app.state.devices['sw-c'].sw.stp.tm = { hello: 1 };
    app.changed(); app.settleNow();
  });
  await tick(page, 5);
  const conf = page.locator('#panel .cap-list .cap-row', { hasText: /Conf\. (TC \+ )?Root = 4096\/1\// }).first();
  await expect(conf).toBeVisible();
  await conf.click();
  const det = page.locator('#panel .cap-detail');
  await expect(det).toContainText('0 (Spanning Tree)');
  await expect(det).toContainText('Configuration (0x00)');
  await expect(det).toContainText('每 1 秒（根橋設定的 hello time）');
  expect(await scan(page, '#panel', 'PC-B・封包擷取')).toEqual([]);
});

test('IPv6 的封包擷取：第一次 ping 先用 Neighbor Solicitation 問、Neighbor Advertisement 回，才送 Echo；定期的 Router Advertisement；主機的 ip -6 neigh', async ({ page }) => {
  await boot(page);
  await open(page, 'l34');
  await pick(page, 'pc-a', '封包擷取');
  await page.locator('#panel .btn', { hasText: '開始擷取' }).click();
  await pick(page, 'pc-a', '終端機');
  // 還沒送過任何 IPv6 封包：快取裡只有 RA 帶來的路由器
  await typeCmd(page, 'ip -6 neigh');
  await expect(out(page)).toContainText(/fe80::[0-9a-f:]+ dev eth0 lladdr [0-9a-f:]{17} router STALE/);
  await expect(out(page)).not.toContainText('2001:db8:a::10 dev eth0');
  await typeCmd(page, 'ping -c 2 2001:db8:a::10');
  await expect(out(page)).toContainText('64 bytes from 2001:db8:a::10: icmp_seq=1');
  await tick(page, 2);
  await expect(out(page)).toContainText('2 packets transmitted, 2 received');
  await typeCmd(page, 'ip -6 neigh');
  await expect(out(page)).toContainText(/2001:db8:a::10 dev eth0 lladdr [0-9a-f:]{17} REACHABLE/);
  expect(await scan(page, '#panel', 'PC-A・終端機')).toEqual([]);
  // 擷取：NS（多點傳送）→ NA（單點傳送）→ Echo
  await pick(page, 'pc-a', '封包擷取');
  const list = page.locator('#panel .cap-list'), det = page.locator('#panel .cap-detail');
  const ns = list.locator('.cap-row', { hasText: 'Neighbor Solicitation for 2001:db8:a::10 from' });
  await expect(ns).toHaveCount(1); // 第二個 ping 不用再問
  await expect(list.locator('.cap-row', { hasText: 'Neighbor Advertisement 2001:db8:a::10 (sol, ovr) is at' })).toHaveCount(1);
  await expect(list.locator('.cap-row', { hasText: /Echo \(ping\) request\s+id=0x[0-9a-f]{4}, seq=2, hop limit=64/ })).toBeVisible();
  await expect(list.locator('.cap-row', { hasText: /Echo \(ping\) reply\s+id=0x[0-9a-f]{4}, seq=1/ })).toBeVisible();
  await ns.click();
  await expect(det).toContainText('0x86dd (IPv6)');
  await expect(det).toContainText('33:33:ff:00:00:10（多點傳送）');
  await expect(det).toContainText('ff02::1:ff00:10（多點傳送）');
  await expect(det).toContainText('Neighbor Solicitation (135)');
  await expect(det).toContainText('Source link-layer address');
  await expect(det).toContainText('IPv6 沒有 ARP，也沒有廣播');
  await list.locator('.cap-row', { hasText: 'Neighbor Advertisement 2001:db8:a::10' }).click();
  await expect(det).toContainText('Neighbor Advertisement (136)');
  await expect(det).toContainText('Router 0、Solicited 1、Override 1');
  // 顯示篩選認得 IPv6
  const filter = page.locator('#panel input[placeholder^="篩選"]');
  await filter.fill('ipv6.dst == ff02::1:ff00:10');
  await expect(page.locator('#panel .cap-sum')).toContainText('符合篩選的 1 個');
  await filter.fill('icmpv6 && ipv6.addr == 2001:db8:a::10');
  await expect(list.locator('.cap-row', { hasText: 'Echo (ping) request' }).first()).toBeVisible();
  await filter.fill('');
  // 路由器每 200 秒送一次 RA
  await tick(page, 205);
  const ra = list.locator('.cap-row', { hasText: 'Router Advertisement from' }).first();
  await expect(ra).toBeVisible();
  await ra.click();
  await expect(det).toContainText('Router Advertisement (134)');
  await expect(det).toContainText('33:33:00:00:00:01（多點傳送）');
  await expect(det).toContainText('Prefix information：2001:db8:a::/64');
  await expect(det).toContainText('Prf (預設路由器的優先權)：Medium');
  expect(await scan(page, '#panel', 'PC-A・封包擷取')).toEqual([]);
  // 追蹤紀錄的「封包檢視」也有 IPv6 的標頭
  await pick(page, 'pc-a', '終端機');
  await typeCmd(page, 'ping -c 1 2001:db8:a::10');
  await expect(out(page)).toContainText('1 packets transmitted, 1 received');
  await page.locator('.cl.has-frame').first().click();
  const pop = page.locator('.popover.frame');
  await expect(pop).toContainText('Hop Limit 64 · Next Header 58（ICMPv6） · EtherType 0x86dd');
  await expect(pop).toContainText('Echo Request（type 128）');
  await page.keyboard.press('Escape');
});

test('路由器的 IPv6 鄰居快取：替別人轉送之後兩邊的主機都在裡面；show ipv6 neighbors、clear ipv6 neighbors', async ({ page }) => {
  await boot(page);
  await open(page, 'l34');
  // PC-B 的位址是 SLAAC 組出來的：從它的終端機讀出來
  await pick(page, 'pc-b', '終端機');
  await typeCmd(page, 'ip -6 addr');
  await expect(out(page)).toContainText('scope global');
  const addr = ((await out(page).innerText()).match(/inet6 (2001:db8:b:[0-9a-f:]+)\/64 scope global/) || [])[1];
  expect(addr).toBeTruthy();
  await pick(page, 'rt', '狀態');
  const card = page.locator('#panel .card', { hasText: 'IPv6 鄰居快取 (NDP)' });
  await expect(card).toContainText('IPv6 沒有 ARP');
  await pick(page, 'pc-a', '終端機');
  await typeCmd(page, `ping -c 1 ${addr}`);
  await expect(out(page)).toContainText('1 packets transmitted, 1 received');
  // 不同網段：主機問的是預設閘道（link-local），不是目的地
  await typeCmd(page, 'ip -6 neigh');
  await expect(out(page)).toContainText(/fe80::[0-9a-f:]+ dev eth0 lladdr [0-9a-f:]{17} router (REACHABLE|DELAY)/);
  await expect(out(page)).not.toContainText(`${addr} dev eth0`);
  await pick(page, 'rt', '狀態');
  await expect(card.locator('.nd-line')).toHaveCount(2);
  await expect(card.locator('.nd-line', { hasText: addr })).toContainText('REACHABLE');
  await expect(card.locator('.nd-line', { hasText: '2001:db8:a:' })).toContainText('REACHABLE');
  await card.scrollIntoViewIfNeeded();
  expect(await scan(page, '#panel', 'Router・狀態')).toEqual([]);
  await pick(page, 'rt', 'CLI');
  await typeCmd(page, 'enable', 'show ipv6 neighbors');
  await expect(out(page)).toContainText(/IPv6 Address\s+Age Link-layer Addr State Interface/);
  await expect(out(page)).toContainText(new RegExp(addr.toUpperCase() + '\\s+0 [0-9a-f]{4}[.][0-9a-f]{4}[.][0-9a-f]{4}\\s+REACH Gi0/0/1'));
  await typeCmd(page, 'clear ipv6 neighbors', 'show ipv6 neighbors');
  await expect(out(page)).toContainText('鄰居快取是空的');
  expect(await scan(page, '#panel', 'Router・CLI')).toEqual([]);
});
