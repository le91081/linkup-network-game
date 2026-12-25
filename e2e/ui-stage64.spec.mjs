// 第 64 階段：模擬更接近真的設備。主機的 ping（一直送到 Ctrl+C）與 SNMP 工具、改網卡的 MAC、
// 家目錄的子目錄（cd、scp -r、sftp / ftp 的目錄指令）、MAC 位址表決定訊框送到哪裡、FHRP 的驗證、傳統的 PVST+（listening / learning / max age）與擷取到的 BPDU、IPv6 的鄰居快取與擷取得到的 IPv6 封包、ICMP / ICMPv6 的錯誤訊息（真的封包）與 IOS / FortiGate 的 IPv6 ping、IPv6 的 MTU（Packet Too Big、來源分段、路徑 MTU）、traceroute（真的探測封包、Time Exceeded、Port Unreachable、路由迴圈）、ACL 的埠條件、IPv6 的業者骨幹、主機的 tracepath 與 mtr、TCP 的 RST / FIN / SYN 重送、主機的 scp / sftp / tftp、Null0 與 NX-OS 的 ICMP unreachable、主機的 ftp 與設備的 copy ftp://、FortiGate 的 SCP、主機的 tcpdump、ss、lsof 與 nmap，沒有 DHCP 時的 169.254。兩種螢幕大小都跑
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

test('ICMPv6 的錯誤訊息：主機的 ping / traceroute / curl 看得到路由器回的 Destination Unreachable，封包擷取裡有這個封包', async ({ page }) => {
  await boot(page);
  await open(page, 'l34');
  await pick(page, 'pc-a', '封包擷取');
  await page.locator('#panel .btn', { hasText: '開始擷取' }).click();
  await pick(page, 'pc-a', '終端機');
  // 另一個網段上沒有這個位址：路由器問不到鄰居，回 address unreachable
  await typeCmd(page, 'ping -c 1 2001:db8:b::99');
  await expect(out(page)).toContainText('From 2001:db8:a::1 icmp_seq=1 Destination unreachable: Address unreachable');
  await expect(out(page)).toContainText('1 packets transmitted, 0 received, +1 errors, 100% packet loss');
  // 同一台路由器出現兩次：第一列是它回的 Time Exceeded，第二列才是錯誤
  await typeCmd(page, 'traceroute 2001:db8:b::99');
  await expect(out(page)).toContainText(/1\s+2001:db8:a::1 \(2001:db8:a::1\)\s+[\d.]+ ms\s+[\d.]+ ms\s+[\d.]+ ms\s+（Router）/);
  await expect(out(page)).toContainText(/2\s+2001:db8:a::1 \(2001:db8:a::1\)\s+[\d.]+ ms !H\s+[\d.]+ ms !H\s+[\d.]+ ms !H/);
  // 路由器沒有往那裡的路由：no route，那一站只出現一次
  await typeCmd(page, 'ping -c 1 2001:db8:ffff::1');
  await expect(out(page)).toContainText('From 2001:db8:a::1 icmp_seq=1 Destination unreachable: No route');
  await typeCmd(page, 'traceroute 2001:db8:ffff::1');
  await expect(out(page)).toContainText(/1\s+2001:db8:a::1 \(2001:db8:a::1\)\s+[\d.]+ ms !N\s+[\d.]+ ms !N\s+[\d.]+ ms !N/);
  // TCP 連線馬上就知道連不上，不用等逾時
  await typeCmd(page, 'curl http://[2001:db8:b::99]/');
  await expect(out(page)).toContainText(/curl: \(7\) Failed to connect to 2001:db8:b::99 port 80 after \d+ ms: Couldn't connect to server/);
  await expect(out(page)).toContainText('No route to host（curl 不印原因，加 -v 才看得到）');
  await typeCmd(page, 'curl http://[2001:db8:ffff::1]/');
  await expect(out(page)).toContainText(/curl: \(7\) Failed to connect to 2001:db8:ffff::1 port 80 after \d+ ms: Couldn't connect to server/);
  await expect(out(page)).toContainText('Network is unreachable（curl 不印原因，加 -v 才看得到）');
  await typeCmd(page, 'curl -v http://[2001:db8:a::10]:8081/');
  await expect(out(page)).toContainText(/[*] connect to 2001:db8:a::10 port 8081 from 2001:db8:a:[0-9a-f:]+ port \d+ failed: Connection refused/);
  await expect(out(page)).toContainText(/curl: \(7\) Failed to connect to 2001:db8:a::10 port 8081 after \d+ ms: Couldn't connect to server/);
  expect(await scan(page, '#panel', 'PC-A・終端機')).toEqual([]);
  // 擷取：錯誤訊息裡帶著原本那個封包
  await pick(page, 'pc-a', '封包擷取');
  const list = page.locator('#panel .cap-list'), det = page.locator('#panel .cap-detail');
  await expect(list.locator('.cap-row', { hasText: 'Destination Unreachable (no route to destination)' }).first()).toBeVisible();
  const row = list.locator('.cap-row', { hasText: 'Destination Unreachable (Address unreachable)' }).first();
  await expect(row).toBeVisible();
  await row.click();
  await expect(det).toContainText('Destination Unreachable (1)');
  await expect(det).toContainText('3 (Address unreachable)');
  await expect(det).toContainText(/原本的封包\s*2001:db8:a:[0-9a-f:]+ → 2001:db8:b::99/);
  await expect(det).toContainText('用 Neighbor Solicitation 問了三次都沒有人回答');
  const filter = page.locator('#panel input[placeholder^="篩選"]');
  await filter.fill('icmpv6.type == 1');
  // 兩次 ping、兩次 curl 各收到一個，兩次 traceroute 最後那一站的三個探測封包各一個（Connection refused 是對方的 TCP RST，不是 ICMPv6）
  await expect(page.locator('#panel .cap-sum')).toContainText('符合篩選的 10 個');
  // 第一次 traceroute 的第一站：三個 Hop Limit = 1 的探測封包，各換回一個 Time Exceeded
  await filter.fill('icmpv6.type == 3');
  await expect(page.locator('#panel .cap-sum')).toContainText('符合篩選的 3 個');
  await filter.fill('ipv6.hlim == 1 && udp');
  await expect(page.locator('#panel .cap-sum')).toContainText('符合篩選的 6 個');
  expect(await scan(page, '#panel', 'PC-A・封包擷取')).toEqual([]);
});

test('IOS 的 ping / traceroute 可以用 IPv6 位址：U 沒有路由、H 問不到位址；FortiGate 的 execute ping6 / tracert6', async ({ page }) => {
  await boot(page);
  await open(page, 'l52');
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'enable', 'ping 2001:db8:3::1');
  await expect(out(page)).toContainText('Sending 5, 100-byte ICMP Echos to 2001:DB8:3::1, timeout is 2 seconds:');
  await expect(out(page)).toContainText(/!!!!!\s*Success rate is 100 percent \(5\/5\), round-trip min\/avg\/max = \d+\/\d+\/\d+ ms/);
  await typeCmd(page, 'ping ipv6 2001:db8:3::1 source GigabitEthernet0/0/0');
  await expect(out(page)).toContainText('Packet sent with a source address of 2001:DB8:1::1');
  // R3 的區域網路上沒有這個位址：R3 回 address unreachable
  await typeCmd(page, 'ping 2001:db8:3::dead');
  await expect(out(page)).toContainText(/\.H\.H\.\s*Success rate is 0 percent \(0\/5\)/);
  await expect(out(page)).toContainText('H 代表 2001:DB8:13::3 回了 ICMPv6 Destination Unreachable');
  await typeCmd(page, 'traceroute 2001:db8:3::dead');
  await expect(out(page)).toContainText('Tracing the route to 2001:DB8:3::DEAD');
  await expect(out(page)).toContainText(/1 2001:DB8:13::3 \d+ msec \d+ msec \d+ msec\s*2 2001:DB8:13::3 !H\s+!H\s+!H/);
  // 自己的路由表裡就沒有：一個都沒送出去
  await typeCmd(page, 'ping 2001:db8:ffff::1');
  await expect(out(page)).toContainText('% No valid route for destination');
  await expect(out(page)).toContainText('Success rate is 0 percent (0/1)');
  expect(await scan(page, '#panel', 'R1・CLI')).toEqual([]);
  // FortiGate
  await open(page, 'l119');
  await pick(page, 'fg', 'CLI');
  await typeCmd(page, 'execute ping6 2001:4860:4860::8888');
  await expect(out(page)).toContainText('PING 2001:4860:4860::8888(2001:4860:4860::8888) 56 data bytes');
  await expect(out(page)).toContainText('5 packets transmitted, 5 packets received, 0% packet loss');
  await typeCmd(page, 'execute ping6 2001:db8:dead::1');
  await expect(out(page)).toContainText(/From [0-9a-f:]+ icmp_seq=5 Destination unreachable: No route/);
  await typeCmd(page, 'execute tracert6 2001:db8:dead::1');
  await expect(out(page)).toContainText(/1\s+[0-9a-f:]+\s+[\d.]+ ms !N\s+[\d.]+ ms !N\s+[\d.]+ ms !N/);
  expect(await scan(page, '#panel', 'FortiGate・CLI')).toEqual([]);
});

test('IPv4 的 Destination Unreachable 是真的封包：路由器回的錯誤訊息擷取得到，追蹤紀錄看得到它送回來', async ({ page }) => {
  await boot(page);
  await open(page, 'l35');
  await pick(page, 'pc1', '封包擷取');
  await page.locator('#panel .btn', { hasText: '開始擷取' }).click();
  await pick(page, 'pc1', '終端機');
  // 對面的網段上沒有這台主機：R2 的 ARP 問不到，回 host unreachable
  await typeCmd(page, 'ping -c 1 10.2.0.99');
  await expect(out(page)).toContainText('From 10.0.12.2 icmp_seq=1 Destination Host Unreachable');
  // 追蹤紀錄：錯誤訊息經過 R1 送回來，「封包檢視」是 ICMP type 3
  await expect(page.locator('.cl', { hasText: '回報 ICMP Destination Unreachable（type 3 code 1，host unreachable）給 10.1.0.50' })).toBeVisible();
  await expect(page.locator('.cl', { hasText: '收到 10.0.12.2（R2）的 ICMP Destination Unreachable（host unreachable）' })).toBeVisible();
  await page.locator('.cl.has-frame').last().click();
  await expect(page.locator('.popover.frame')).toContainText('Destination Unreachable（type 3，code 1）');
  await page.keyboard.press('Escape');
  // 沒有路由：network unreachable
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'ping -c 1 203.0.113.9');
  await expect(out(page)).toContainText('From 10.1.0.1 icmp_seq=1 Destination Net Unreachable');
  expect(await scan(page, '#panel', 'PC-1・終端機')).toEqual([]);
  // 擷取
  await pick(page, 'pc1', '封包擷取');
  const list = page.locator('#panel .cap-list'), det = page.locator('#panel .cap-detail');
  await expect(list.locator('.cap-row', { hasText: 'Destination unreachable (Network unreachable)' })).toHaveCount(1);
  const row = list.locator('.cap-row', { hasText: 'Destination unreachable (Host unreachable)' });
  await expect(row).toHaveCount(1);
  await row.click();
  await expect(det).toContainText('3 (Destination unreachable)');
  await expect(det).toContainText('1 (Host unreachable)');
  await expect(det).toContainText(/原本的封包\s*10\.1\.0\.50 → 10\.2\.0\.99，ICMP Echo request/);
  await expect(det).toContainText('ARP 問不到這台主機');
  const filter = page.locator('#panel input[placeholder^="篩選"]');
  await filter.fill('icmp.type == 3');
  await expect(page.locator('#panel .cap-sum')).toContainText('符合篩選的 2 個');
  expect(await scan(page, '#panel', 'PC-1・封包擷取')).toEqual([]);
});

test('IPv6 的路由器不分段：Packet Too Big 是真的封包，來源記下路徑 MTU 之後自己切成幾片；IOS 的 ping ipv6 … size 與 show ipv6 mtu', async ({ page }) => {
  await boot(page);
  await open(page, 'l52');
  const G1 = 'interface GigabitEthernet0/0/1';
  // 兩台 PC 的位址是 SLAAC 組出來的：從終端機讀出來
  const addrOf = async (id, net) => {
    await pick(page, id, '終端機');
    await typeCmd(page, 'ip -6 addr');
    await expect(out(page)).toContainText('scope global');
    return ((await out(page).innerText()).match(new RegExp(`inet6 (2001:db8:${net}:[0-9a-f:]+)/64 scope global`)) || [])[1];
  };
  const a1 = await addrOf('pc1', '1'), a2 = await addrOf('pc2', '2');
  expect(a1 && a2).toBeTruthy();
  // 只改一端的 ipv6 mtu：OSPFv3 的 DBD 裡寫的 MTU 不一樣，鄰居卡在 EXSTART
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', G1, 'ipv6 mtu 1200', 'ipv6 mtu 1400', 'end', 'show ipv6 ospf neighbor');
  await expect(out(page)).toContainText('% ipv6 mtu 的範圍是 1280 – 1500');
  await expect(out(page)).toContainText(/10\.2\.0\.1\s+1\s+EXSTART\/DR/);
  await expect(out(page)).toContainText('IPv6 MTU 不一致（這一端 1400，對面 1500）');
  await pick(page, 'r2', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', G1, 'ipv6 mtu 1400', 'end', 'show ipv6 interface GigabitEthernet0/0/1', 'show ipv6 ospf neighbor');
  await expect(out(page)).toContainText('MTU is 1400 bytes');
  await expect(out(page)).toContainText(/10\.1\.0\.1\s+1\s+FULL\//);
  expect(await scan(page, '#panel', 'R2・CLI')).toEqual([]);
  // 主機的 ping：第一個被 R1 丟掉並回 Packet Too Big；第二個到得了，但一樣大的回應在回程被 R2 丟掉（Packet Too Big 是回給對方的）；第三個起就通了
  await pick(page, 'pc1', '封包擷取');
  await page.locator('#panel .btn', { hasText: '開始擷取' }).click();
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'sysctl net.ipv6.conf.eth0.mtu', `ping -c 4 -s 1400 ${a2}`);
  await tick(page, 4);
  await expect(out(page)).toContainText('net.ipv6.conf.eth0.mtu = 1500');
  await expect(out(page)).toContainText('From 2001:db8:1::1 icmp_seq=1 Packet too big: mtu=1400');
  await expect(out(page)).toContainText(`1408 bytes from ${a2}: icmp_seq=3 ttl=62`);
  await expect(out(page)).toContainText('4 packets transmitted, 2 received, +1 errors, 50% packet loss');
  // 核心記下往那個位址的路徑 MTU（10 分鐘）
  await typeCmd(page, `ip -6 route get ${a2}`, 'ip -6 route show cache');
  await expect(out(page)).toContainText(new RegExp(`${a2} from :: via fe80::[0-9a-f:]+ dev eth0 proto ra src 2001:db8:1:[0-9a-f:]+ metric 100 expires \\d+sec mtu 1400 pref medium`));
  await expect(out(page)).toContainText(new RegExp(`${a2} via fe80::[0-9a-f:]+ dev eth0 metric 100 expires \\d+sec mtu 1400 pref medium`));
  // 指定不可分段：已經知道路徑 MTU，本機就送不出去
  await typeCmd(page, `ping -c 1 -M do -s 1400 ${a2}`);
  await expect(out(page)).toContainText('ping: local error: message too long, mtu: 1400');
  // 清掉快取要 root；nc 也可以直接用 IPv6 位址
  await typeCmd(page, 'ip -6 route flush cache', 'sudo ip -6 route flush cache', 'ip -6 route show cache', `nc -zv ${a2} 22`);
  await expect(out(page)).toContainText('Failed to send flush request: Operation not permitted');
  await expect(out(page)).toContainText('沒有例外的路由');
  await expect(out(page)).toContainText(`nc: connect to ${a2} port 22 (tcp) failed: Connection refused`);
  expect(await scan(page, '#panel', '總部 PC・終端機')).toEqual([]);
  // 擷取：Packet Too Big 帶著下一段的 MTU 與原本的封包；來源切過的封包是兩片，第一片只看得到 Fragment 標頭
  await pick(page, 'pc1', '封包擷取');
  const list = page.locator('#panel .cap-list'), det = page.locator('#panel .cap-detail');
  const ptb = list.locator('.cap-row', { hasText: /Packet Too Big\s+MTU=1400/ });
  await expect(ptb).toHaveCount(1);
  await ptb.click();
  await expect(det).toContainText('Packet Too Big (2)');
  await expect(det).toContainText(/MTU\s*1400/);
  await expect(det).toContainText(new RegExp(`原本的封包\\s*2001:db8:1:[0-9a-f:]+ → ${a2}，ICMPv6 Echo request（seq=1），1448 個位元組`));
  await expect(det).toContainText('IPv6 的路由器不會分段');
  // 第二個請求、第三與第四個的請求與回應：五個封包各切成兩片
  const frag = list.locator('.cap-row', { hasText: /IPv6 fragment \(off=0 more=y ident=0x[0-9a-f]{8} nxt=58\)/ });
  await expect(frag).toHaveCount(5);
  await frag.first().click();
  await expect(det).toContainText('44 (Fragment Header for IPv6)');
  await expect(det).toContainText(/More Fragments\s*1/);
  await expect(det).toContainText('原本的封包有 1448 個位元組');
  const filter = page.locator('#panel input[placeholder^="篩選"]');
  await filter.fill('icmpv6.type == 2');
  await expect(page.locator('#panel .cap-sum')).toContainText('符合篩選的 1 個');
  await filter.fill('ipv6.fraghdr');
  await expect(page.locator('#panel .cap-sum')).toContainText('符合篩選的 10 個');
  expect(await scan(page, '#panel', '總部 PC・封包擷取')).toEqual([]);
  // IOS：R1 — R3 的線斷掉之後，R3 往總部要經過 R2 那條 MTU 1400 的線。B 是收到 Packet Too Big，. 是回應在回程被丟掉
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'interface GigabitEthernet0/0/2', 'shutdown', 'end');
  await tick(page, 60);
  await pick(page, 'r3', 'CLI');
  await typeCmd(page, 'enable', `ping ipv6 ${a1} size 1450`, 'show ipv6 mtu');
  await expect(out(page)).toContainText(/Sending 5, 1450-byte ICMP Echos to 2001:DB8:1:[0-9A-F:]+, timeout is 2 seconds:\s*B\.!!!\s*Success rate is 60 percent \(3\/5\)/);
  await expect(out(page)).toContainText('B 代表 2001:DB8:23::2 回了 ICMPv6 Packet Too Big');
  await expect(out(page)).toContainText(new RegExp(`MTU\\s+Since\\s+Destination Address\\s*1400\\s+00:00:\\d\\d\\s+${a1.toUpperCase()}`));
  await typeCmd(page, 'clear ipv6 mtu', 'show ipv6 mtu');
  await expect(out(page)).toContainText('空的：這台自己送出去的 IPv6 封包還沒有收過 ICMPv6 Packet Too Big');
  expect(await scan(page, '#panel', 'R3・CLI')).toEqual([]);
});

test('traceroute 是真的探測封包：一站一個 TTL，UDP / ICMP / TCP 三種探測；擷取得到 Time Exceeded 與 Port Unreachable；ACL 擋掉 UDP 的那一站是 !X', async ({ page }) => {
  await boot(page);
  await open(page, 'l35');
  await pick(page, 'pc1', '封包擷取');
  await page.locator('#panel .btn', { hasText: '開始擷取' }).click();
  await pick(page, 'pc1', '終端機');
  const row = (n, who, tail = '') => new RegExp(`${n}\\s+${who}\\s+[\\d.]+ ms\\s+[\\d.]+ ms\\s+[\\d.]+ ms${tail}`);
  const last = row(3, '10[.]2[.]0[.]50 [(]10[.]2[.]0[.]50[)]');
  // 預設送 UDP（目的埠 33434 起）：路由器回 Time Exceeded，目的地回 Port Unreachable
  await typeCmd(page, 'traceroute 10.2.0.50');
  await expect(out(page)).toContainText('traceroute to 10.2.0.50 (10.2.0.50), 30 hops max, 60 byte packets');
  await expect(out(page)).toContainText(row(1, '_gateway [(]10[.]1[.]0[.]1[)]', '\\s+（R1）'));
  await expect(out(page)).toContainText(row(2, '10[.]0[.]12[.]2 [(]10[.]0[.]12[.]2[)]', '\\s+（R2）'));
  await expect(out(page)).toContainText(last);
  // -n 不反查名稱、-q 每一站幾個、-m 最多幾站
  await typeCmd(page, 'clear', 'traceroute -n -q 1 -m 2 10.2.0.50');
  await expect(out(page)).toContainText(/1\s+10[.]1[.]0[.]1\s+[\d.]+ ms\s+（R1）\s*2\s+10[.]0[.]12[.]2\s+[\d.]+ ms\s+（R2）/);
  await expect(out(page)).toContainText('走了 2 站還沒到');
  // TCP SYN 的探測封包要 root；不認得的選項照 traceroute 的寫法報錯
  await typeCmd(page, 'clear', 'traceroute -T -p 22 10.2.0.50', 'traceroute -x 10.2.0.50');
  await expect(out(page)).toContainText('You do not have enough privileges to use this traceroute method.');
  await expect(out(page)).toContainText("Bad option `-x' (argc 1)");
  await typeCmd(page, 'sudo traceroute -T -p 22 10.2.0.50');
  await expect(out(page)).toContainText(last);
  // ping -t：TTL 不夠走到，那一站回 Time Exceeded
  await typeCmd(page, 'clear', 'ping -c 1 -t 2 10.2.0.50');
  await expect(out(page)).toContainText('From 10.0.12.2 icmp_seq=1 Time to live exceeded');
  await expect(out(page)).toContainText('-t 2：封包的 TTL 只有 2');
  await expect(out(page)).toContainText('1 packets transmitted, 0 received, +1 errors, 100% packet loss');
  expect(await scan(page, '#panel', 'PC-1・終端機')).toEqual([]);
  // 擷取：Time Exceeded 帶著原本那個探測封包；到了目的地是 Port Unreachable
  await pick(page, 'pc1', '封包擷取');
  const list = page.locator('#panel .cap-list'), det = page.locator('#panel .cap-detail'), sum = page.locator('#panel .cap-sum');
  await list.locator('.cap-row', { hasText: 'Time-to-live exceeded (Time to live exceeded in transit)' }).first().click();
  await expect(det).toContainText('11 (Time-to-live exceeded)');
  await expect(det).toContainText(/原本的封包\s*10[.]1[.]0[.]50 → 10[.]2[.]0[.]50，ICMP Echo request，TTL 1/);
  await expect(det).toContainText('traceroute 就是靠它');
  await list.locator('.cap-row', { hasText: 'Destination unreachable (Port unreachable)' }).first().click();
  await expect(det).toContainText('3 (Port unreachable)');
  await expect(det).toContainText(/原本的封包\s*10[.]1[.]0[.]50 → 10[.]2[.]0[.]50，UDP \d+ → 3344\d/);
  await expect(det).toContainText('那個 UDP 埠沒有程式在聽');
  const filter = page.locator('#panel input[placeholder^="篩選"]');
  // 兩次 UDP 的 traceroute 各從 33434 開始；TTL 1 的 UDP 探測：第一次三個、第二次一個；Port Unreachable 只有走完的那一次（三個）
  await filter.fill('udp.dstport == 33434');
  await expect(sum).toContainText('符合篩選的 2 個');
  await filter.fill('ip.ttl == 1 && udp');
  await expect(sum).toContainText('符合篩選的 4 個');
  await filter.fill('icmp.type == 3');
  await expect(sum).toContainText('符合篩選的 3 個');
  expect(await scan(page, '#panel', 'PC-1・封包擷取')).toEqual([]);
  // IOS：自己不算一站；probe 每一站幾個、ttl 從第幾站到第幾站
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'enable', 'traceroute 10.2.0.50');
  await expect(out(page)).toContainText('Tracing the route to 10.2.0.50');
  await expect(out(page)).toContainText(/1 10[.]0[.]12[.]2 \d+ msec \d+ msec \d+ msec\s*2 10[.]2[.]0[.]50 \d+ msec \d+ msec \d+ msec/);
  await typeCmd(page, 'traceroute 10.2.0.50 probe 2 ttl 2 3');
  await expect(out(page)).toContainText(/ttl 2 3\s*Type escape sequence to abort[.]\s*Tracing the route to 10[.]2[.]0[.]50\s*VRF info: [(]vrf in name\/id, vrf out name\/id[)]\s*2 10[.]2[.]0[.]50 \d+ msec \d+ msec\s*$/);
  // 進來的方向擋掉 UDP：主機的 traceroute 第一站就是 !X（中間的 * 是 IOS 對 unreachable 的速率限制），改用 ICMP Echo 就走得完
  await typeCmd(page, 'configure terminal', 'access-list 101 deny udp any any', 'access-list 101 permit ip any any', 'interface GigabitEthernet0/0/0', 'ip access-group 101 in', 'end');
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'traceroute 10.2.0.50');
  await expect(out(page)).toContainText(/1\s+_gateway [(]10[.]1[.]0[.]1[)]\s+[\d.]+ ms !X \*\s+[\d.]+ ms !X\s+（R1）/);
  await expect(out(page)).toContainText('traceroute 預設送的是 UDP');
  await typeCmd(page, 'traceroute -I 10.2.0.50');
  await expect(out(page)).toContainText(last);
  expect(await scan(page, '#panel', 'PC-1・終端機（ACL）')).toEqual([]);
  // 刪掉編號的 ACL：介面上那一行還在，但 ACL 不存在了，等於全部放行
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'configure terminal', 'no access-list 101', 'end', 'show access-lists', 'show running-config interface GigabitEthernet0/0/0');
  await expect(out(page)).toContainText('沒有設定任何 ACL');
  await expect(out(page)).toContainText(/沒有設定任何 ACL[\s\S]*ip access-group 101 in/);
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'traceroute 10.2.0.50');
  await expect(out(page)).toContainText(last);
  expect(await scan(page, '#panel', 'R1・CLI')).toEqual([]);
});

test('路由迴圈：traceroute 看得到同樣的兩站輪流出現到第 30 站，ping 收到 Time to live exceeded（IOS 印 &）；網際網路上的那幾站；FortiGate 的 execute traceroute', async ({ page }) => {
  await boot(page);
  await open(page, 'l186', false);
  await pick(page, 'mon', '終端機');
  await typeCmd(page, 'traceroute 192.168.50.10');
  await expect(out(page)).toContainText(/29\s+10[.]0[.]14[.]2 [(]10[.]0[.]14[.]2[)]\s+[\d.]+ ms\s+[\d.]+ ms\s+[\d.]+ ms\s+（DC-Core）\s*30\s+10[.]0[.]14[.]1 [(]10[.]0[.]14[.]1[)]\s+[\d.]+ ms\s+[\d.]+ ms\s+[\d.]+ ms\s+（ASBR-1）/);
  await expect(out(page)).toContainText('同樣的幾台路由器一再出現，就是路由迴圈');
  // 追蹤紀錄：重複出現的站只留一行，不會把 30 站的每一步都列出來
  await expect(page.locator('.cl', { hasText: '同樣的幾站一再出現，封包在繞圈' })).not.toHaveCount(0);
  await typeCmd(page, 'clear', 'ping -c 2 192.168.50.10');
  await tick(page, 2);
  await expect(out(page)).toContainText('From 10.0.14.1 icmp_seq=2 Time to live exceeded');
  await expect(out(page)).toContainText('2 packets transmitted, 0 received, +2 errors, 100% packet loss');
  await expect(page.locator('.cl', { hasText: '路由迴圈：封包又從' })).not.toHaveCount(0);
  expect(await scan(page, '#panel', '監控主機・終端機')).toEqual([]);
  // IOS 的 ping：& 是 TTL 用完；traceroute 的 ttl 選項只看前四站
  await pick(page, 'r4', 'CLI');
  await typeCmd(page, 'enable', 'ping 192.168.50.10');
  await expect(out(page)).toContainText(/&&&&&\s*Success rate is 0 percent \(0\/5\)/);
  await expect(out(page)).toContainText('& 代表 10.0.14.1 回了 ICMP Time Exceeded');
  await typeCmd(page, 'traceroute 192.168.50.10 ttl 1 4');
  await expect(out(page)).toContainText(/1 10[.]0[.]14[.]1 \d+ msec \d+ msec \d+ msec\s*2 10[.]0[.]14[.]2 \d+ msec \d+ msec \d+ msec\s*3 10[.]0[.]14[.]1 \d+ msec \d+ msec \d+ msec\s*4 10[.]0[.]14[.]2 \d+ msec \d+ msec \d+ msec/);
  expect(await scan(page, '#panel', 'DC-Core・CLI')).toEqual([]);
  // 網際網路：業者的閘道之後是骨幹裡的路由器，有的不回應（* * *）；TTL 只給 3 的 ping 死在骨幹的第一台
  await open(page, 'l05');
  await pick(page, 'pc-1', '終端機');
  await typeCmd(page, 'traceroute -n 8.8.8.8');
  await expect(out(page)).toContainText(/1\s+192[.]168[.]10[.]1\s+[\d.]+ ms\s+[\d.]+ ms\s+[\d.]+ ms\s+（Router）\s*2\s+203[.]0[.]113[.]9\s+[\d.]+ ms\s+[\d.]+ ms\s+[\d.]+ ms\s+（業者的閘道）\s*3\s+100[.]\d+[.]\d+[.]\d+\s+[\d.]+ ms/);
  await expect(out(page)).toContainText(/\d\s+\* \* \*\s/);
  await expect(out(page)).toContainText(/7\s+8[.]8[.]8[.]8\s+[\d.]+ ms\s+[\d.]+ ms\s+[\d.]+ ms/);
  await expect(out(page)).toContainText('第 2–6 站在網際網路上');
  await typeCmd(page, 'clear', 'ping -c 1 -t 3 8.8.8.8');
  await expect(out(page)).toContainText(/From 100[.]\d+[.]\d+[.]\d+ icmp_seq=1 Time to live exceeded/);
  expect(await scan(page, '#panel', 'PC-1・終端機（網際網路）')).toEqual([]);
  // FortiGate：busybox 風格的輸出，最多 32 站
  await open(page, 'l119');
  await pick(page, 'fg', 'CLI');
  await typeCmd(page, 'execute traceroute 8.8.8.8');
  await expect(out(page)).toContainText('traceroute to 8.8.8.8 (8.8.8.8), 32 hops max, 3 probe packets per hop, 84 byte packets');
  await expect(out(page)).toContainText(/1\s+203[.]0[.]113[.]33\s+[\d.]+ ms\s+[\d.]+ ms\s+[\d.]+ ms\s*2\s+100[.]\d+[.]\d+[.]\d+\s+[\d.]+ ms/);
  await expect(out(page)).toContainText(/\d\s+8[.]8[.]8[.]8\s+[\d.]+ ms\s+[\d.]+ ms\s+[\d.]+ ms/);
  expect(await scan(page, '#panel', 'FortiGate・CLI')).toEqual([]);
});

test('ACL 的埠條件：range / gt / lt / neq / eq 好幾個埠；圖形介面的欄位放得下、來源埠在「進階」；show access-lists <名稱>、clear access-list counters、no <整條規則>', async ({ page }) => {
  await boot(page);
  await open(page, 'l35');
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'ip access-list extended EDGE', 'deny udp any any range 33434 33534', 'permit tcp any gt 1023 any eq 22 443', 'deny tcp any any lt 1024', 'permit udp any any neq 53', 'permit icmp any any', 'exit',
    'ipv6 access-list V6EDGE', 'deny udp any any range 33434 33534', 'permit tcp any gt 1023 any eq 22 443', 'permit ipv6 any any');
  // IPv6 ACL 模式的提示字元
  await expect(out(page)).toContainText('R1(config-ipv6-acl)# permit ipv6 any any');
  await typeCmd(page, 'exit', 'interface GigabitEthernet0/0/0', 'ip access-group EDGE in', 'ipv6 traffic-filter V6EDGE in', 'end', 'clear', 'show access-lists EDGE', 'show ipv6 access-list V6EDGE');
  await expect(out(page)).toContainText(/Extended IP access list EDGE\s*10 deny udp any any range 33434 33534\s*20 permit tcp any gt 1023 any eq 22 443\s*30 deny tcp any any lt 1024\s*40 permit udp any any neq 53\s*50 permit icmp any any/);
  await expect(out(page)).toContainText(/IPv6 access list V6EDGE\s*deny udp any any range 33434 33534 sequence 10\s*permit tcp any gt 1023 any eq 22 443 sequence 20\s*permit ipv6 any any sequence 30/);
  // 主機：預設的 traceroute（UDP 33434 起）被擋掉，-I 走得完；IPv6 也一樣
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'traceroute -n 10.2.0.50');
  await expect(out(page)).toContainText(/1\s+10[.]1[.]0[.]1\s+[\d.]+ ms !X \*\s+[\d.]+ ms !X/);
  await typeCmd(page, 'clear', 'traceroute -n -I 10.2.0.50');
  await expect(out(page)).toContainText(/3\s+10[.]2[.]0[.]50\s+[\d.]+ ms\s+[\d.]+ ms\s+[\d.]+ ms/);
  await typeCmd(page, 'clear', 'traceroute -n 2001:db8:2:0:7691:c2f6:62b:e62e');
  await expect(out(page)).toContainText(/1\s+2001:db8:1::1\s+[\d.]+ ms !X\s+[\d.]+ ms !X\s+[\d.]+ ms !X/);
  expect(await scan(page, '#panel', 'PC-1・終端機（ACL 的埠條件）')).toEqual([]);
  // 命中次數、只清一份、用內容刪規則
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'clear', 'show access-lists EDGE');
  await expect(out(page)).toContainText(/10 deny udp any any range 33434 33534 \(3 matches\)/);
  await expect(out(page)).toContainText(/50 permit icmp any any \(\d+ matches\)/);
  await typeCmd(page, 'clear access-list counters EDGE', 'clear', 'show access-lists', 'show access-lists NOPE');
  await expect(out(page)).toContainText(/10 deny udp any any range 33434 33534\s*20 permit tcp/);
  await expect(out(page)).not.toContainText('matches');
  await expect(out(page)).toContainText('這台設備沒有叫「NOPE」的 ACL');
  await typeCmd(page, 'configure terminal', 'ip access-list extended EDGE', 'no deny tcp any any lt 1024', 'no deny tcp any any lt 1024', 'end', 'clear', 'show access-lists EDGE');
  await expect(out(page)).toContainText(/20 permit tcp any gt 1023 any eq 22 443\s*40 permit udp any any neq 53/);
  expect(await scan(page, '#panel', 'R1・CLI（ACL 的埠條件）')).toEqual([]);
  // 圖形介面：長的埠條件換到第二行、整個看得到；來源埠在「進階」裡
  await pick(page, 'r1', 'ACL');
  const port = (n) => page.locator('#panel .acl-l1 input.inp').nth(n);
  await expect(port(0)).toHaveValue('33434-33534');
  await expect(port(0)).not.toHaveClass(/bad/);
  expect(await port(0).evaluate((e) => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().width > 100)).toBe(true);
  await expect(port(1)).toHaveValue('22,443');
  await expect(port(2)).toHaveValue('!53');
  await expect(page.locator('#panel .acl-adv summary').nth(1)).toContainText('來源埠 gt 1023');
  await expect(page.locator('#panel .acl-l2.note', { hasText: '來源埠 gt 1023（用指令設定的條件）' })).toHaveCount(1);
  expect(await scan(page, '#panel', 'R1・ACL（埠條件）')).toEqual([]);
  await page.locator('#panel .acl-adv summary').nth(1).click();
  const sport = page.locator('#panel .acl-adv[open] .field', { hasText: '來源埠' }).locator('input');
  await expect(sport).toHaveValue('>1023');
  await sport.fill('1024-65535'); await sport.press('Enter');
  await port(0).fill('abc');
  await expect(port(0)).toHaveClass(/bad/);
  await port(0).fill('>1023'); await port(0).press('Enter');
  await expect(port(0)).toHaveValue('>1023');
  expect(await port(0).evaluate((e) => Math.round(e.getBoundingClientRect().width))).toBeLessThan(100);
  expect(await scan(page, '#panel', 'R1・ACL（改過之後）')).toEqual([]);
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'clear', 'show access-lists EDGE');
  await expect(out(page)).toContainText(/10 deny udp any any gt 1023\s*20 permit tcp any range 1024 65535 any eq 22 443/);
});

test('IPv6 的業者骨幹：traceroute6 過了業者的閘道還有幾站（3fff:…，有的不回應）；ping -t 停在骨幹裡；IOS 與 FortiGate 的 traceroute 也看得到', async ({ page }) => {
  await boot(page);
  await open(page, 'l118');
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'traceroute -6 -n 2606:2800:220:1:248:1893:25c8:1946');
  await expect(out(page)).toContainText(/1\s+2001:db8:[0-9a-f:]+::1\s+[\d.]+ ms\s+[\d.]+ ms\s+[\d.]+ ms\s+（R1）\s*2\s+2001:db8:ff00:12::1\s+[\d.]+ ms\s+[\d.]+ ms\s+[\d.]+ ms\s+（業者的閘道）\s*3\s+3fff:[0-9a-f:]+\s+[\d.]+ ms/);
  await expect(out(page)).toContainText(/\d\s+\* \* \*\s/);
  await expect(out(page)).toContainText(/7\s+2606:2800:220:1:248:1893:25c8:1946\s+[\d.]+ ms\s+[\d.]+ ms\s+[\d.]+ ms/);
  await expect(out(page)).toContainText('第 2–6 站在網際網路上');
  await expect(out(page)).toContainText('3fff:… 是保留給文件用的位址（RFC 9637）');
  // 名稱有 AAAA：自己選 IPv6，最後一站印名稱
  await typeCmd(page, 'clear', 'traceroute www.example.com');
  await expect(out(page)).toContainText(/7\s+www[.]example[.]com [(]2606:2800:220:1:248:1893:25c8:1946[)]\s+[\d.]+ ms/);
  // Hop Limit 只給 3：死在骨幹的第一台，它回 Time Exceeded；給 5：那一站不回應，只有逾時
  await typeCmd(page, 'clear', 'ping -c 1 -t 3 2606:2800:220:1:248:1893:25c8:1946');
  await expect(out(page)).toContainText(/From 3fff:[0-9a-f:]+ icmp_seq=1 Time exceeded: Hop limit/);
  await expect(out(page)).toContainText('那一站回了 Time Exceeded');
  // 沒有回覆：-c 1 送完了再等 -W（1 秒）才印統計
  await typeCmd(page, 'clear', 'ping -c 1 -W 1 -t 5 2606:2800:220:1:248:1893:25c8:1946');
  await tick(page, 2);
  await expect(out(page)).toContainText('沒有收到那一站的 Time Exceeded');
  await expect(out(page)).not.toContainText('From 3fff');
  await expect(out(page)).toContainText('1 packets transmitted, 0 received, 100% packet loss');
  expect(await scan(page, '#panel', '辦公室 PC・終端機（IPv6 的骨幹）')).toEqual([]);
  // 封包擷取：骨幹路由器回的 Time Exceeded 是真的封包
  await pick(page, 'pc1', '封包擷取');
  await page.locator('#panel .btn', { hasText: '開始擷取' }).click();
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'traceroute -6 -n -q 1 2606:2800:220:1:248:1893:25c8:1946');
  await expect(out(page)).toContainText(/7\s+2606:2800:220:1:248:1893:25c8:1946/);
  await pick(page, 'pc1', '封包擷取');
  await page.locator('#panel input[placeholder^="篩選"]').fill('icmpv6.type == 3');
  // 七站一站一個探測封包：R1、業者的閘道、骨幹三台有回（一台不回應），目的地回的是 Port Unreachable
  await expect(page.locator('#panel .cap-sum')).toContainText('符合篩選的 5 個');
  await expect(page.locator('#panel .cap-list .cap-row', { hasText: '3fff:' })).toHaveCount(3);
  expect(await scan(page, '#panel', '辦公室 PC・封包擷取（IPv6 的骨幹）')).toEqual([]);
  // IOS：位址是大寫
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'enable', 'traceroute ipv6 2606:2800:220:1:248:1893:25c8:1946');
  await expect(out(page)).toContainText(/1 2001:DB8:FF00:12::1 \d+ msec \d+ msec \d+ msec\s*2 3FFF:[0-9A-F:]+ \d+ msec \d+ msec \d+ msec/);
  await expect(out(page)).toContainText(/6 2606:2800:220:1:248:1893:25C8:1946 \d+ msec \d+ msec \d+ msec/);
  expect(await scan(page, '#panel', 'R1・CLI（IPv6 的骨幹）')).toEqual([]);
  // FortiGate
  await open(page, 'l119');
  await pick(page, 'fg', 'CLI');
  await typeCmd(page, 'execute tracert6 2001:4860:4860::8888');
  await expect(out(page)).toContainText(/1\s+2001:db8:ff00:61::1\s+[\d.]+ ms\s+[\d.]+ ms\s+[\d.]+ ms\s*2\s+\* \* \*\s*3\s+3fff:[0-9a-f:]+\s+[\d.]+ ms/);
  await expect(out(page)).toContainText(/5\s+2001:4860:4860::8888\s+[\d.]+ ms\s+[\d.]+ ms\s+[\d.]+ ms/);
  expect(await scan(page, '#panel', 'FortiGate・CLI（IPv6 的骨幹）')).toEqual([]);
});

test('主機的 tracepath 與 mtr：tracepath 一站一站量出路徑 MTU（[LOCALHOST]、pmtu、reached、Resume），探測封包擷取得到；mtr -r 的報表（??? 是不回應的那一站）；help 列得出來', async ({ page }) => {
  await boot(page);
  await open(page, 'l35');
  // R1 往 R2 的介面 MTU 改小：路徑 MTU 變成 1400
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'interface GigabitEthernet0/0/1', 'ip mtu 1400', 'ipv6 mtu 1400', 'end');
  await pick(page, 'pc1', '封包擷取');
  await page.locator('#panel .btn', { hasText: '開始擷取' }).click();
  await pick(page, 'pc1', '終端機');
  const ms = '\\d+[.]\\d{3}ms';
  await typeCmd(page, 'tracepath 10.2.0.50');
  await expect(out(page)).toContainText(/1[?]: \[LOCALHOST\]\s+pmtu 1500/);
  await expect(out(page)).toContainText(new RegExp(`1:\\s+_gateway\\s+${ms}\\s+（R1）\\s*1:\\s+_gateway\\s+${ms}\\s+（R1）\\s*2:\\s+_gateway\\s+${ms} pmtu 1400\\s+（R1）\\s*2:\\s+10[.]0[.]12[.]2\\s+${ms}\\s+（R2）\\s*3:\\s+10[.]2[.]0[.]50\\s+${ms} reached`));
  await expect(out(page)).toContainText('Resume: pmtu 1400 hops 3 back 3');
  await expect(out(page)).toContainText('所以第 1 站出現兩次');
  await expect(out(page)).toContainText('第 2 站那一行的 pmtu 1400：R1（10.1.0.1）');
  // 面板一行放不到 80 個字：名稱那一欄縮短，每一站還是一行（不折成兩行）
  const heights = await page.evaluate(() => [...document.querySelectorAll('#panel .term-out .tl')].filter((e) => /^\s*\d+[:?]/.test(e.textContent)).map((e) => Math.round(e.getBoundingClientRect().height)));
  expect(heights.length).toBe(6);
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(2);
  // 探測封包的動畫與追蹤紀錄
  await expect(page.locator('.cl', { hasText: '送出 1400 位元組、不准分段、TTL = 2 的探測封包' })).not.toHaveCount(0);
  await expect(page.locator('.cl', { hasText: '回報 ICMP「需要分段」(type 3 code 4，下一段的 MTU 是 1400) 給 10.1.0.50' })).not.toHaveCount(0);
  // IPv6：回的是 Packet Too Big；-n 只印位址
  const pc2 = '2001:db8:2:0:7691:c2f6:62b:e62e';
  await typeCmd(page, 'clear', `tracepath -6 -n ${pc2}`);
  await expect(out(page)).toContainText(new RegExp(`2:\\s+2001:db8:1::1\\s+${ms} pmtu 1400\\s+（R1）\\s*2:\\s+2001:db8:12::2\\s+${ms}\\s+（R2）\\s*3:\\s+${pc2}\\s+${ms} reached`));
  await expect(out(page)).toContainText('ICMPv6 Packet Too Big');
  await expect(out(page)).toContainText('Resume: pmtu 1400 hops 3 back 3');
  // 同一個網段上沒有這台、選項寫錯
  await typeCmd(page, 'clear', 'tracepath 10.1.0.222', 'tracepath -x 10.2.0.50', 'tracepath -m 999 10.2.0.50');
  await expect(out(page)).toContainText(new RegExp('1:\\s+pc-1\\s+3052[.]\\d{3}ms !H'));
  await expect(out(page)).toContainText("tracepath: invalid option -- 'x'");
  await expect(out(page)).toContainText("tracepath: invalid argument: '999': out of range: 1 <= value <= 255");
  expect(await scan(page, '#panel', 'PC-1・終端機（tracepath）')).toEqual([]);
  // mtr：每一站 10 輪的統計
  await typeCmd(page, 'clear', 'mtr -r 10.2.0.50');
  await expect(out(page)).toContainText(/Start: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+]0800/);
  await expect(out(page)).toContainText(/HOST: pc-1\s+Loss%\s+Snt\s+Last\s+Avg\s+Best\s+Wrst\s+StDev/);
  await expect(out(page)).toContainText(/1[.][|]-- _gateway\s+0[.]0%\s+10(\s+\d+[.]\d){5}\s+（R1）\s*2[.][|]-- 10[.]0[.]12[.]2\s+0[.]0%\s+10(\s+\d+[.]\d){5}\s+（R2）\s*3[.][|]-- 10[.]2[.]0[.]50\s+0[.]0%\s+10(\s+\d+[.]\d){5}/);
  await expect(out(page)).toContainText('每一站送的是 ICMP Echo');
  // 報表不折行：比面板寬就左右捲動，並提示
  await expect(page.locator('#panel .term-out .tl.pre', { hasText: '|-- _gateway' })).toHaveCount(1);
  await expect(out(page)).toContainText('這張表比面板寬');
  await typeCmd(page, 'clear', 'mtr -rnc3 -u 10.2.0.50', 'mtr -r 10.1.0.222', 'mtr 10.2.0.50', 'mtr -r -k 10.2.0.50');
  await expect(out(page)).toContainText(/1[.][|]-- 10[.]1[.]0[.]1\s+0[.]0%\s+3\s/);
  await expect(out(page)).toContainText(/1[.][|]-- [?]{3}\s+100[.]0\s+10\s+0[.]0\s+0[.]0\s+0[.]0\s+0[.]0\s+0[.]0/);
  await expect(out(page)).toContainText('真的 mtr 不加 -r 是全螢幕');
  await expect(out(page)).toContainText("mtr: invalid option -- 'k'");
  expect(await scan(page, '#panel', 'PC-1・終端機（mtr）')).toEqual([]);
  // help 與 Windows 的 pathping
  await typeCmd(page, 'clear', 'help', 'pathping 10.2.0.50');
  await expect(out(page)).toContainText('tracepath <IP 或網域>');
  await expect(out(page)).toContainText('mtr -r <IP 或網域>');
  await expect(out(page)).toContainText('pathping: command not found');
  await expect(out(page)).toContainText('那是 Windows 的指令。這台是 Linux：mtr -r');
  // 封包擷取：1500 位元組、不准分段的 UDP 探測封包（目的埠 44444 起），R1 回「需要分段」
  await pick(page, 'pc1', '封包擷取');
  const list = page.locator('#panel .cap-list'), det = page.locator('#panel .cap-detail');
  await page.locator('#panel input[placeholder^="篩選"]').fill('udp.dstport == 44444');
  // IPv4 與 IPv6 的 tracepath 各一個（每送一個埠就加 1；本機就被拒絕的那一次沒有上線路）
  await expect(page.locator('#panel .cap-sum')).toContainText('符合篩選的 2 個');
  await list.locator('.cap-row', { hasText: '→ 44444 Len=1472' }).first().click();
  await expect(det).toContainText(/Total Length\s*1500/);
  await expect(det).toContainText("0x2, Don't fragment");
  await page.locator('#panel input[placeholder^="篩選"]').fill('icmp.type == 3');
  await expect(list.locator('.cap-row', { hasText: 'Destination unreachable (Fragmentation needed)  next-hop MTU=1400' }).first()).toBeVisible();
  expect(await scan(page, '#panel', 'PC-1・封包擷取（tracepath）')).toEqual([]);
  // 往網際網路：PPPoE 的 1492、骨幹裡不回應的那一站
  await open(page, 'l04');
  await pick(page, 'pc-1', '終端機');
  await typeCmd(page, 'tracepath -n 8.8.8.8');
  await expect(out(page)).toContainText(new RegExp(`2:\\s+192[.]168[.]50[.]1\\s+${ms} pmtu 1492`));
  await expect(out(page)).toContainText(/\d:\s+no reply/);
  await expect(out(page)).toContainText(new RegExp(`7:\\s+8[.]8[.]8[.]8\\s+${ms} reached`));
  await expect(out(page)).toContainText('Resume: pmtu 1492 hops 7 back 7');
  await typeCmd(page, 'clear', 'mtr -rn 8.8.8.8');
  await expect(out(page)).toContainText(/4[.][|]-- [?]{3}\s+100[.]0\s+10/);
  await expect(out(page)).toContainText(/7[.][|]-- 8[.]8[.]8[.]8\s+0[.]0%\s+10/);
  await expect(out(page)).toContainText('中間的 ???（Loss 100%）：那一站不回 Time Exceeded');
  expect(await scan(page, '#panel', 'PC-1・終端機（往網際網路的 tracepath / mtr）')).toEqual([]);
});

test('TCP 連不上的原因：對方回的 RST 擷取得到（Connection refused）；被 ACL 擋掉、介面設了 no ip unreachables 是逾時，改回 ip unreachables 是 No route to host', async ({ page }) => {
  await boot(page);
  await open(page, 'l176');
  await pick(page, 'pc', '封包擷取');
  await page.locator('#panel .btn', { hasText: '開始擷取' }).click();
  await pick(page, 'pc', '終端機');
  // 22 沒有開：伺服器回 RST，馬上知道
  await typeCmd(page, 'telnet 10.2.2.80 22');
  await expect(out(page)).toContainText('telnet: Unable to connect to remote host: Connection refused');
  // 追蹤紀錄：RST 是真的封包，走回 PC；「封包檢視」是 RST + ACK
  await expect(page.locator('.cl', { hasText: '那個埠不接受連線，回覆 TCP RST（來自埠 22）' })).toBeVisible();
  await expect(page.locator('.cl', { hasText: '收到 10.2.2.80 的 RST：連線被拒絕 (Connection refused)' })).toBeVisible();
  await page.locator('.cl.has-frame').last().click();
  await expect(page.locator('.popover.frame')).toContainText('旗標 RST + ACK：那個埠不接受連線');
  await page.keyboard.press('Escape');
  // 3389 被 R1 的 ACL 擋掉，介面又設了 no ip unreachables：什麼都沒收到，等到逾時
  await pick(page, 'pc', '終端機');
  // telnet 印了 Trying 就停在那裡：核心在第 1、3、7、15、31、63 秒重送 SYN，第 127 秒才放棄
  const input = page.locator('#panel .term-input');
  await typeCmd(page, 'telnet 10.2.2.80 3389');
  await expect(out(page)).toContainText('Trying 10.2.2.80...');
  await expect(out(page)).toContainText('R1 的 Gi0/0/0 設了 no ip unreachables：不回 ICMP Destination Unreachable，PC 什麼都收不到');
  await expect(out(page)).toContainText('連線卡住了（connect 還沒回來）：SYN 送出去之後什麼都沒收到。Linux 會在第 1、3、7、15、31、63 秒重送 SYN');
  await expect(out(page)).not.toContainText('Connection timed out');
  await expect(input).toHaveAttribute('placeholder', 'Ctrl+C 停止'); // 指令還在跑：沒有提示字元
  await expect(page.locator('#panel .prompt')).toHaveText('');
  await tick(page, 127);
  await expect(out(page)).toContainText('telnet: Unable to connect to remote host: Connection timed out');
  await expect(out(page)).toContainText('等了 127 秒，SYN 重送了 6 次都沒有回答：核心放棄了（ETIMEDOUT）');
  await expect(input).toHaveAttribute('placeholder', 'ping 192.168.1.1');
  // 程式自己的期限：nc -w、curl --connect-timeout
  await typeCmd(page, 'clear', 'nc -zv -w 3 10.2.2.80 3389');
  await tick(page, 3);
  await expect(out(page)).toContainText('nc: connect to 10.2.2.80 port 3389 (tcp) timed out: Operation now in progress');
  await expect(out(page)).toContainText('等了 3 秒（-w 3），這段時間 SYN 重送了 1 次，都沒有回答');
  await typeCmd(page, 'curl --connect-timeout 5 http://10.2.2.80:3389/');
  await tick(page, 5);
  await expect(out(page)).toContainText(/curl: \(28\) Connection timed out after 500\d milliseconds/);
  // Ctrl+C：不等了
  await typeCmd(page, 'nc -zv 10.2.2.80 3389');
  await expect(input).toHaveAttribute('placeholder', 'Ctrl+C 停止');
  await input.press('Control+c');
  await expect(out(page)).toContainText('^C');
  await expect(input).toHaveAttribute('placeholder', 'ping 192.168.1.1');
  // 被拒絕的馬上就知道（nc 給的是位址的時候不重複印一次；curl 8 只說花了多久，原因在 -v 或下面的提示）
  await typeCmd(page, 'nc -zv 10.2.2.80 22', 'curl http://10.2.2.80:8081/');
  await expect(out(page)).toContainText('nc: connect to 10.2.2.80 port 22 (tcp) failed: Connection refused');
  await expect(out(page)).toContainText(/curl: \(7\) Failed to connect to 10.2.2.80 port 8081 after \d+ ms: Couldn't connect to server/);
  await expect(out(page)).toContainText('Connection refused（curl 不印原因，加 -v 才看得到）');
  expect(await scan(page, '#panel', 'PC・終端機（Connection refused / timed out）')).toEqual([]);
  // R1：介面上是 never sent；改回預設
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'enable', 'show ip interface GigabitEthernet0/0/0');
  await expect(out(page)).toContainText('ICMP unreachables are never sent');
  await typeCmd(page, 'configure terminal', 'interface GigabitEthernet0/0/0', 'ip unreachables', 'end', 'show ip interface GigabitEthernet0/0/0');
  await expect(out(page)).toContainText('ICMP unreachables are always sent');
  // R1 回 ICMP administratively prohibited：馬上就知道，訊息是 No route to host
  await pick(page, 'pc', '終端機');
  await typeCmd(page, 'clear', 'telnet 10.2.2.80 3389');
  await expect(out(page)).toContainText('telnet: Unable to connect to remote host: No route to host');
  await expect(out(page)).toContainText('10.1.1.1（R1）回了 ICMP Destination Unreachable，所以馬上就知道連不上，不用等到逾時');
  await typeCmd(page, 'curl http://10.2.2.80:3389/', 'nc -zv 10.9.9.9 80', 'ssh admin@10.2.2.99');
  await expect(out(page)).toContainText(/curl: \(7\) Failed to connect to 10.2.2.80 port 3389 after \d+ ms: Couldn't connect to server/);
  await expect(out(page)).toContainText('No route to host（curl 不印原因，加 -v 才看得到）');
  await expect(out(page)).toContainText('nc: connect to 10.9.9.9 port 80 (tcp) failed: Network is unreachable');
  await expect(out(page)).toContainText('ssh: connect to host 10.2.2.99 port 22: No route to host');
  expect(await scan(page, '#panel', 'PC・終端機（No route to host）')).toEqual([]);
  // 擷取：RST, ACK 那一列與它的細節；用旗標篩選
  await pick(page, 'pc', '封包擷取');
  const list = page.locator('#panel .cap-list'), det = page.locator('#panel .cap-detail');
  const filter = page.locator('#panel input[placeholder^="篩選"]');
  await filter.fill('tcp.flags.reset == 1');
  // 兩次 telnet / nc 到 22、一次 curl 到 8081
  await expect(page.locator('#panel .cap-sum')).toContainText('符合篩選的 3 個');
  const row = list.locator('.cap-row', { hasText: /22 → \d+ \[RST, ACK\] Seq=1 Ack=1 Win=0 Len=0/ }).first();
  await expect(row).toBeVisible();
  await row.click();
  await expect(det).toContainText('RST, ACK（那個埠不接受連線');
  await filter.fill('icmp.type == 3');
  await expect(list.locator('.cap-row', { hasText: 'Destination unreachable (Communication administratively filtered)' }).first()).toBeVisible();
  // 重送的 SYN：[TCP Retransmission]，同一個來源埠、同一個序號
  await filter.fill('tcp.analysis.retransmission');
  const again = list.locator('.cap-row', { hasText: /\[TCP Retransmission\] \d+ → 3389 \[SYN\] Seq=0 Win=64240 Len=0/ }).last(); // 清單是最新的在上面：最下面那一個是第一次重送
  await expect(again).toBeVisible();
  await again.click();
  await expect(det).toContainText('這個 SYN 是重送的（第 1 次）：前一個送出去之後什麼都沒收到');
  expect(await scan(page, '#panel', 'PC・封包擷取（RST、重送的 SYN）')).toEqual([]);
});

test('TCP 的結束與重設：連線做完的 FIN, ACK 擷取得到；BIG-IP 沒有成員時先交握再 RST（nc 說成功、curl 是 Connection reset by peer）', async ({ page }) => {
  await boot(page);
  await open(page, 'l176');
  await pick(page, 'pc', '封包擷取');
  await page.locator('#panel .btn', { hasText: '開始擷取' }).click();
  await pick(page, 'pc', '終端機');
  await typeCmd(page, 'nc -zv 10.2.2.80 80');
  await expect(out(page)).toContainText('Connection to 10.2.2.80 80 port [tcp/http] succeeded!');
  // 追蹤紀錄最後多一行：FIN 不播動畫
  await expect(page.locator('.cl', { hasText: '連線結束：FIN, ACK → FIN, ACK → ACK（這三個封包不播動畫，封包擷取裡看得到）' })).toBeVisible();
  await pick(page, 'pc', '封包擷取');
  const list = page.locator('#panel .cap-list'), det = page.locator('#panel .cap-detail');
  const filter = page.locator('#panel input[placeholder^="篩選"]');
  await filter.fill('tcp.flags.fin == 1');
  await expect(page.locator('#panel .cap-sum')).toContainText('符合篩選的 2 個');
  const fin = list.locator('.cap-row', { hasText: /\d+ → 80 \[FIN, ACK\] Seq=1 Ack=1449 Win=64256 Len=0/ }).first();
  await expect(fin).toBeVisible();
  await expect(list.locator('.cap-row', { hasText: /80 → \d+ \[FIN, ACK\] Seq=1449 Ack=2 Win=65152 Len=0/ }).first()).toBeVisible();
  await fin.click();
  await expect(det).toContainText('FIN, ACK（這一端沒有資料要送了，結束連線');
  await expect(det).toContainText('1 / 1449（相對值）');
  expect(await scan(page, '#panel', 'PC・封包擷取（FIN）')).toEqual([]);

  // BIG-IP：成員全部離線。它先收下連線（三向交握），才發現沒有成員可以接 → RST
  await open(page, 'l152');
  await page.evaluate(() => {
    const app = window.linkup;
    for (const m of app.state.devices.lb.ltm.pools[0].members) m.state = 'offline';
    app.changed();
    app.settleNow();
  });
  await pick(page, 'pc', '封包擷取');
  await page.locator('#panel .btn', { hasText: '開始擷取' }).click();
  await pick(page, 'pc', '終端機');
  await typeCmd(page, 'nc -zv 10.0.20.100 80');
  await expect(out(page)).toContainText('Connection to 10.0.20.100 80 port [tcp/http] succeeded!');
  await expect(out(page)).toContainText('nc -z 只看三向交握有沒有完成，所以它說成功');
  await expect(page.locator('.cl', { hasText: 'BIG-IP 先收下連線（還沒挑成員），回覆 TCP SYN-ACK' })).toBeVisible();
  await expect(page.locator('.cl', { hasText: '三向交握已經完成，BIG-IP 把這條連線重設：回覆 TCP RST' })).toBeVisible();
  await expect(page.locator('.cl', { hasText: '收到 10.0.20.100 的 RST：連線剛建立就被重設 (Connection reset by peer)' })).toBeVisible();
  // 封包檢視：這個 RST 是交握之後的
  await page.locator('.cl.has-frame').last().click();
  await expect(page.locator('.popover.frame')).toContainText('旗標 RST + ACK：三向交握已經完成，連線剛建立就被對方重設');
  await page.keyboard.press('Escape');
  await pick(page, 'pc', '終端機');
  await typeCmd(page, 'clear', 'telnet 10.0.20.100 80', 'curl http://10.0.20.100/');
  await expect(out(page)).toContainText('Connected to 10.0.20.100.');
  await expect(out(page)).toContainText('Connection closed by foreign host.');
  await expect(out(page)).toContainText('curl: (56) Recv failure: Connection reset by peer');
  expect(await scan(page, '#panel', '使用者 PC・終端機（Connection reset by peer）')).toEqual([]);
  await pick(page, 'pc', '封包擷取');
  await page.locator('#panel input[placeholder^="篩選"]').fill('tcp.flags.reset == 1');
  const rst = page.locator('#panel .cap-list .cap-row', { hasText: /80 → \d+ \[RST, ACK\] Seq=1 Ack=1 Win=0 Len=0/ }).first();
  await expect(rst).toBeVisible();
  await rst.click();
  await expect(page.locator('#panel .cap-detail')).toContainText('RST, ACK（連線剛建立就被對方重設：三向交握已經完成');
  expect(await scan(page, '#panel', '使用者 PC・封包擷取（RST）')).toEqual([]);
});

test('SYN 的重送：連線卡住的時候去 R1 把 ACL 拿掉，下一次重送的 SYN 就連上；ssh -o ConnectTimeout、暫停時的提示、Ctrl+C 之後 && 後面的不做', async ({ page }) => {
  await boot(page);
  await open(page, 'l176');
  await pick(page, 'pc', '終端機');
  const input = page.locator('#panel .term-input');
  // 3389 被 R1 的 ACL 擋掉（介面是 no ip unreachables）：nc 什麼都不印，停在那裡
  await typeCmd(page, 'nc -zv 10.2.2.80 3389');
  await expect(input).toHaveAttribute('placeholder', 'Ctrl+C 停止');
  await expect(out(page)).toContainText('連線卡住了（connect 還沒回來）');
  await expect(out(page)).toContainText('或是用 nc -zv -w 3 10.2.2.80 3389 只等 3 秒');
  await expect(out(page)).not.toContainText('nc: connect to');
  // nc 還在跑：到 R1 把 ACL 從介面上拿掉
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'interface GigabitEthernet0/0/0', 'no ip access-group NO-RDP in', 'end');
  await tick(page, 8);
  // 回到 PC：這段時間裡重送的 SYN 連上了，結果已經印在終端機裡；追蹤紀錄是那一次重送
  await pick(page, 'pc', '終端機');
  await expect(out(page)).toContainText(/第 \d+ 秒重送的 SYN（第 \d 次重送）有了結果/);
  await expect(out(page)).toContainText('Connection to 10.2.2.80 3389 port [tcp/ms-wbt-server] succeeded!');
  await expect(input).toHaveAttribute('placeholder', 'ping 192.168.1.1');
  await expect(page.locator('.cl', { hasText: /等了 \d+ 秒沒有回答，重送 TCP SYN → 埠 3389（第 \d 次重送）/ })).toBeVisible();
  await page.locator('.cl.has-frame').first().click();
  await expect(page.locator('.popover.frame')).toContainText(/旗標 SYN：三向交握的第一步，請求建立連線（第 \d 次重送：前一個 SYN 送出去之後什麼都沒收到）/);
  await page.keyboard.press('Escape');
  // ssh：10.2.2.99 沒有人用，R1 問不到它的 MAC 又不回 ICMP —— 等到 ConnectTimeout
  await pick(page, 'pc', '終端機');
  await typeCmd(page, 'clear', 'ssh -o ConnectTimeout=5 admin@10.2.2.99');
  await expect(input).toHaveAttribute('placeholder', 'Ctrl+C 停止');
  await expect(out(page)).not.toContainText('ssh: connect to host');
  await tick(page, 5);
  await expect(out(page)).toContainText('ssh: connect to host 10.2.2.99 port 22: Connection timed out');
  await expect(out(page)).toContainText('等了 5 秒（ConnectTimeout=5），這段時間 SYN 重送了 2 次，都沒有回答');
  // 模擬時間暫停的時候：提醒重送的 SYN 要等按了繼續才會送
  await page.evaluate(() => { window.linkup.paused = true; });
  await typeCmd(page, 'clear', 'curl http://10.2.2.99/ && date');
  await expect(out(page)).toContainText('模擬時間暫停中：按上方的繼續，重送的 SYN 才會送出去');
  await page.evaluate(() => { window.linkup.paused = false; });
  // Ctrl+C：curl 不等了，&& 後面的 date 也不會做
  await input.press('Control+c');
  await expect(out(page)).toContainText('^C');
  await expect(input).toHaveAttribute('placeholder', 'ping 192.168.1.1');
  await expect(out(page)).not.toContainText('CST');
  await expect(out(page)).not.toContainText('curl: (');
  // 沒有卡住的照舊：-v 看得到連上的那一行
  await typeCmd(page, 'curl -v --connect-timeout 3 http://10.2.2.80/');
  await expect(out(page)).toContainText('*   Trying 10.2.2.80:80...');
  await expect(out(page)).toContainText('* Connected to 10.2.2.80 (10.2.2.80) port 80');
  await expect(out(page)).toContainText('HTTP/1.1 200 OK');
  expect(await scan(page, '#panel', 'PC・終端機（SYN 的重送）')).toEqual([]);
});

test('主機的 scp / sftp / tftp：家目錄的檔案、主機金鑰與密碼、連 IOS 要 -O 與 ip scp server enable、sftp 的互動模式、tftp 卡住時重送與 Ctrl+C', async ({ page }) => {
  await boot(page);
  await open(page, 'l143', false);
  // 檔案伺服器加上 SCP / SFTP（TCP 22）；帳號和 FTP 共用
  const svc = (on) => page.evaluate((on) => {
    const app = window.linkup, d = app.state.devices.srv;
    d.services = d.services.filter((x) => x.port !== 69);
    if (on) d.services.push({ proto: 'udp', port: 69, name: 'TFTP' });
    if (!d.services.some((x) => x.port === 22)) d.services.push({ proto: 'tcp', port: 22, name: 'SCP / SFTP 伺服器' });
    app.changed();
  }, on);
  await svc(true);
  await pick(page, 'pc1', '終端機');
  const input = page.locator('#panel .term-input'), prompt = page.locator('#panel .term-line');
  await typeCmd(page, 'ls -l');
  await expect(out(page)).toContainText(/-rw-rw-r-- 1 user user +1338 .* corp-root-ca[.]crt/);
  await expect(out(page)).toContainText(/drwxr-xr-x 2 user user +4096 .* Downloads/);
  // scp 下載：第一次連要確認主機金鑰；密碼不顯示，打錯一次再打對
  await typeCmd(page, 'scp netadmin@10.10.99.30:cat9k_iosxe.17.12.04.SPA.bin .');
  await expect(out(page)).toContainText("The authenticity of host '10.10.99.30 (10.10.99.30)' can't be established.");
  await expect(out(page)).toContainText('ED25519 key fingerprint is SHA256:');
  await expect(out(page)).toContainText('This key is not known by any other names.');
  await expect(prompt).toContainText('(yes/no/[fingerprint])?');
  // 看不懂的回答：再問一次
  await typeCmd(page, 'maybe');
  await expect(prompt).toContainText("Please type 'yes', 'no' or the fingerprint:");
  await typeCmd(page, 'yes');
  await expect(out(page)).toContainText("Warning: Permanently added '10.10.99.30' (ED25519) to the list of known hosts.");
  await expect(prompt).toContainText('Password:');
  await expect(input).toHaveAttribute('type', 'password');
  await typeCmd(page, 'wrong');
  await expect(out(page)).toContainText('Permission denied, please try again.');
  await typeCmd(page, 'Fw#Upgrade2026');
  await expect(out(page)).toContainText(/100% 1191MB +\d+[.]\dMB\/s +00:1\d/);
  await expect(out(page)).not.toContainText('Fw#Upgrade2026');
  await expect(input).toHaveAttribute('type', 'text');
  await typeCmd(page, 'ls -lh', 'md5sum cat9k_iosxe.17.12.04.SPA.bin');
  await expect(out(page)).toContainText(/1[.]2G .* cat9k_iosxe[.]17[.]12[.]04[.]SPA[.]bin/);
  await expect(out(page)).toContainText(/[0-9a-f]{32} {2}cat9k_iosxe[.]17[.]12[.]04[.]SPA[.]bin/);
  // 伺服器上沒有的檔案；本機沒有的檔案（連上、登入之後才發現）
  await typeCmd(page, 'clear', 'scp netadmin@10.10.99.30:nope.bin .', 'Fw#Upgrade2026');
  await expect(out(page)).toContainText('scp: nope.bin: No such file or directory');
  await typeCmd(page, 'scp nothere.txt netadmin@10.10.99.30:', 'Fw#Upgrade2026');
  await expect(out(page)).toContainText('scp: stat local "nothere.txt": No such file or directory');
  // Cisco IOS：OpenSSH 9 的 scp 預設走 SFTP 協定，IOS 沒有 SFTP 伺服器；加了 -O，設備還要 ip scp server enable
  await typeCmd(page, 'clear', 'scp admin@10.10.99.1:running-config core.cfg', 'yes', 'admin');
  await expect(out(page)).toContainText('RSA key fingerprint is SHA256:');
  await expect(out(page)).toContainText('subsystem request failed on channel 0');
  await expect(out(page)).toContainText('scp: Connection closed');
  await expect(out(page)).toContainText('連 IOS 要加 -O 改用舊的 SCP 協定');
  await typeCmd(page, 'scp -O admin@10.10.99.1:running-config core.cfg', 'admin');
  await expect(out(page)).toContainText('Administratively disabled.');
  // 到交換器的「管理」分頁把 SCP 伺服器打開：和 CLI 的 ip scp server enable 是同一個設定
  await pick(page, 'core', /^管理$/);
  const sw = page.locator('#panel label.switch', { hasText: 'SCP 伺服器（ip scp server enable）' });
  await expect(sw.locator('input')).not.toBeChecked();
  await sw.click();
  expect(await scan(page, '#panel', 'Core-SW・管理（SCP 伺服器）')).toEqual([]);
  await pick(page, 'core', 'CLI');
  await typeCmd(page, 'enable', 'show running-config | include scp');
  await expect(out(page)).toContainText('ip scp server enable');
  // 回到 PC：scp -O 抓得到 running-config；&& 後面的指令等它傳完才做
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'scp -O admin@10.10.99.1:running-config core.cfg && head -n 2 core.cfg', 'admin');
  await expect(out(page)).toContainText(/100% +\d+ +\d+[.]\d[KM]B\/s +00:00/);
  await expect(out(page)).toContainText('hostname Core-SW');
  await expect(out(page)).not.toContainText('Building configuration');
  // sftp：互動模式
  await typeCmd(page, 'clear', 'sftp netadmin@10.10.99.30', 'Fw#Upgrade2026');
  await expect(out(page)).toContainText('Connected to 10.10.99.30.');
  await expect(prompt).toContainText('sftp>');
  await typeCmd(page, 'pwd', 'put core.cfg', 'ls -l', 'get core.cfg Downloads/', 'get nope', 'frob');
  await expect(out(page)).toContainText('Remote working directory: /home/netadmin');
  await expect(out(page)).toContainText('Uploading core.cfg to /home/netadmin/core.cfg');
  await expect(out(page)).toContainText(/-rw-r--r-- +1 netadmin netadmin +\d+ .* core[.]cfg/);
  await expect(out(page)).toContainText('Fetching /home/netadmin/core.cfg to Downloads/core.cfg');
  await expect(out(page)).toContainText('File "/home/netadmin/nope" not found.');
  await expect(out(page)).toContainText('Invalid command.');
  // Ctrl+C 在 sftp> 只是丟掉打到一半的那一行；bye 才離開
  await input.click();
  await input.fill('get half');
  await input.press('Control+c');
  await expect(out(page)).toContainText('sftp> get half^C');
  await expect(prompt).toContainText('sftp>');
  await typeCmd(page, 'bye', 'clear', 'ls -l Downloads');
  await expect(prompt).toContainText(':~$');
  await expect(out(page)).toContainText(/-rw-rw-r-- 1 user user +\d+ .* core[.]cfg/);
  // tftp：-v 才說傳了多少；成功的時候什麼都不印（第一次有一行說明）；沒有的檔案是伺服器回的錯誤
  await typeCmd(page, 'clear', 'tftp -v 10.10.99.30 -c put core.cfg', 'tftp 10.10.99.30 -c get core.cfg c2.cfg', 'tftp 10.10.99.30 -c get nope.bin');
  await expect(out(page)).toContainText('putting core.cfg to 10.10.99.30:core.cfg [netascii]');
  await expect(out(page)).toContainText(/Sent \d+ bytes in 0[.]\d seconds \[\d+ bit\/s\]/);
  await expect(out(page)).toContainText('tftp 成功的時候什麼都不印');
  await expect(out(page)).toContainText('Error code 1: File not found');
  await expect(out(page)).toContainText('留下一個 0 位元組的 nope.bin');
  // 伺服器的 TFTP 服務關掉：要求沒有回答，tftp 停在那裡每 5 秒重送一次；等的時候把服務開回來，下一次重送就成功
  await svc(false);
  await typeCmd(page, 'clear', 'tftp 10.10.99.30');
  await expect(prompt).toContainText('tftp>');
  await typeCmd(page, 'verbose', 'get core.cfg c3.cfg');
  await expect(out(page)).toContainText('Verbose mode on.');
  await expect(out(page)).toContainText('getting from 10.10.99.30:core.cfg to c3.cfg [netascii]');
  await expect(input).toHaveAttribute('placeholder', 'Ctrl+C 停止');
  await expect(out(page)).toContainText('每 5 秒重送一次');
  await svc(true);
  await tick(page, 5);
  await expect(out(page)).toContainText('第 5 秒重送的要求（第 1 次重送）有了結果');
  await expect(out(page)).toContainText(/Received \d+ bytes in 5[.]\d seconds/);
  await expect(prompt).toContainText('tftp>');
  // 再關掉，這一次不等了：Ctrl+C 回到 tftp>，本機留下一個 0 位元組的檔案
  await svc(false);
  await typeCmd(page, 'get core.cfg c4.cfg');
  await expect(input).toHaveAttribute('placeholder', 'Ctrl+C 停止');
  await input.press('Control+c');
  await expect(out(page)).toContainText('^C');
  await expect(prompt).toContainText('tftp>');
  await typeCmd(page, 'quit', 'ls -l c4.cfg');
  await expect(prompt).toContainText(':~$');
  await expect(out(page)).toContainText(/-rw-rw-r-- 1 user user +0 .* c4[.]cfg/);
  expect(await scan(page, '#panel', 'PC・終端機（scp / sftp / tftp）')).toEqual([]);
});

test('ICMP 的錯誤訊息：往 Null0 的封包 IOS 回 host unreachable（!H、No route to host），interface Null0 設了 no ip unreachables 就默默丟掉；Nexus 的介面預設不回，設了 ip unreachables 才回', async ({ page }) => {
  await boot(page);
  await open(page, 'l35');
  // R1 加一條丟棄路由
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'ip route 10.9.9.0 255.255.255.0 Null0', 'end', 'show ip route 10.9.9.9');
  await expect(out(page)).toContainText('* directly connected, via Null0');
  // IOS 丟掉之後回 host unreachable：ping、nc、traceroute 都馬上知道
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'ping -c 1 10.9.9.9');
  await expect(out(page)).toContainText('From 10.1.0.1 icmp_seq=1 Destination Host Unreachable');
  await expect(out(page)).toContainText('最符合的路由是 10.9.9.0/24 → Null0（靜態的丟棄路由），封包在這裡丟掉');
  await typeCmd(page, 'nc -zv 10.9.9.9 80', 'traceroute 10.9.9.9');
  await expect(out(page)).toContainText('nc: connect to 10.9.9.9 port 80 (tcp) failed: No route to host');
  await expect(out(page)).toContainText('10.1.0.1（R1）回了 ICMP Destination Unreachable，所以馬上就知道連不上，不用等到逾時');
  await expect(out(page)).toContainText(/ 2 {2}_gateway \(10\.1\.0\.1\) {2}[\d.]+ ms !H \* {2}[\d.]+ ms !H/);
  await expect(out(page)).toContainText('!H：那一站找不到目的主機（host unreachable）');
  expect(await scan(page, '#panel', 'PC-1・終端機（Null0 回 host unreachable）')).toEqual([]);
  // interface Null0：底下只有 ip unreachables 可以設
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'configure terminal', 'interface Null0');
  await expect(page.locator('#panel .prompt')).toHaveText('R1(config-if)#');
  await typeCmd(page, 'shutdown');
  await expect(out(page)).toContainText('不認識的指令「shutdown」');
  await typeCmd(page, '?');
  await expect(out(page)).toContainText('no ip unreachables   封包被丟棄路由丟掉時不回 ICMP host unreachable（預設會回）');
  await typeCmd(page, 'no ip unreachables', 'end', 'show running-config interface Null0', 'show interfaces Null0', 'show ip interface Null0');
  await expect(out(page)).toContainText(/interface Null0\s*no ip unreachables\s*end/);
  await expect(out(page)).toContainText('Null0 is up, line protocol is up');
  await expect(out(page)).toContainText('現在是 no ip unreachables，被丟棄路由丟掉的封包不回 ICMP');
  await expect(out(page)).toContainText('Internet protocol processing disabled');
  expect(await scan(page, '#panel', 'R1・CLI（interface Null0）')).toEqual([]);
  // 默默丟掉：ping 沒有 From …，只有逾時
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'ping -c 1 -W 1 10.9.9.9');
  await tick(page, 1);
  await expect(out(page)).toContainText('R1 的 Null0 設了 no ip unreachables：不回 ICMP Destination Unreachable，PC-1 什麼都收不到，只能等到逾時');
  await expect(out(page)).toContainText('1 packets transmitted, 0 received, 100% packet loss');
  await expect(out(page)).not.toContainText('Destination Host Unreachable');

  // ── Nexus：介面預設不回 ICMP unreachable ──
  await open(page, 'l11');
  await pick(page, 'web-1', '終端機');
  await typeCmd(page, 'ping -c 1 -W 1 10.9.9.9');
  await tick(page, 1);
  await expect(out(page)).toContainText('1 packets transmitted, 0 received, 100% packet loss');
  await expect(out(page)).toContainText('Core 的 Vlan100 沒有設 ip unreachables（NX-OS 的介面預設不回這種 ICMP 錯誤訊息）：不回 ICMP Destination Unreachable，web-1 什麼都收不到，只能等到逾時');
  await expect(out(page)).not.toContainText('From 10.10.100.1');
  // traceroute 不受影響（Time Exceeded 照樣回）
  await typeCmd(page, 'traceroute 10.10.200.11');
  await expect(out(page)).toContainText(/ 1 {2}_gateway \(10\.10\.100\.1\)/);
  await expect(out(page)).toContainText(/ 2 {2}10\.10\.200\.11 \(10\.10\.200\.11\)/);
  // show ip interface 是 NX-OS 的格式
  await pick(page, 'core', 'CLI');
  await typeCmd(page, 'enable', 'show ip interface Vlan100');
  await expect(out(page)).toContainText('IP Interface Status for VRF "default"(1)');
  await expect(out(page)).toContainText('IP icmp unreachables (except port): disabled');
  await expect(out(page)).toContainText('IP icmp port-unreachable: enabled');
  await expect(out(page)).toContainText('NX-OS 的介面預設不回 ICMP unreachable');
  await typeCmd(page, 'clear', 'configure terminal', 'interface Vlan100', 'ip unreachables', 'end', 'show running-config interface Vlan100', 'show ip interface Vlan100');
  await expect(out(page)).toContainText(/ip address 10\.10\.100\.1\/24\s*ip unreachables\s*no shutdown/);
  await expect(out(page)).toContainText('IP icmp unreachables (except port): enabled');
  expect(await scan(page, '#panel', 'Core・CLI（NX-OS 的 show ip interface）')).toEqual([]);
  // 設了 ip unreachables：馬上知道
  await pick(page, 'web-1', '終端機');
  await typeCmd(page, 'clear', 'ping -c 1 10.9.9.9', 'nc -zv 10.9.9.9 80');
  await expect(out(page)).toContainText('From 10.10.100.1 icmp_seq=1 Destination Net Unreachable');
  await expect(out(page)).toContainText('nc: connect to 10.9.9.9 port 80 (tcp) failed: Network is unreachable');
  expect(await scan(page, '#panel', 'web-1・終端機（Nexus 設了 ip unreachables）')).toEqual([]);
});

test('主機的 ftp：登入（密碼是明文）、被動模式的 ls / get / put、指令可以縮寫；ACL 只放行 21 埠時改用主動模式、卡住的時候去改 ACL、Ctrl+C；擷取到的 FTP 與 FTP-DATA；家用路由器的 FTP ALG 開關', async ({ page }) => {
  await boot(page);
  await open(page, 'l143');
  await pick(page, 'pc1', '封包擷取');
  await page.locator('#panel .btn', { hasText: '開始擷取' }).click();
  await pick(page, 'pc1', '終端機');
  const input = page.locator('#panel .term-input'), prompt = page.locator('#panel .term-line');
  const IMG = 'cat9k_iosxe.17.12.04.SPA.bin';
  // 連線：伺服器的歡迎訊息，接著問帳號；密碼不顯示，打錯了是 530
  await typeCmd(page, 'ftp 10.10.99.30');
  await expect(out(page)).toContainText('Connected to 10.10.99.30.');
  await expect(out(page)).toContainText('220 (vsFTPd 3.0.5)');
  await expect(prompt).toContainText('Name (10.10.99.30:user):');
  await typeCmd(page, 'netadmin');
  await expect(out(page)).toContainText('331 Please specify the password.');
  await expect(prompt).toContainText('Password:');
  await expect(input).toHaveAttribute('type', 'password');
  await typeCmd(page, 'wrong');
  await expect(out(page)).toContainText('530 Login incorrect.');
  await expect(out(page)).toContainText('ftp: Login failed');
  await expect(prompt).toContainText('ftp>');
  await expect(input).toHaveAttribute('type', 'text');
  // 還沒登入就列目錄：PASV、EPRT、PORT 都是 530，tnftp 最後說 Can't bind
  await typeCmd(page, 'ls');
  await expect(out(page)).toContainText('530 Please login with USER and PASS.');
  await expect(out(page)).toContainText("ftp: Can't bind for data connection: Address already in use");
  await expect(out(page)).toContainText('還沒登入（或剛才登入失敗）：伺服器只收 USER 和 PASS');
  // user 再登入一次；passive auto 改回預設。clear 不是 ftp 的指令
  await typeCmd(page, 'clear', 'user netadmin Fw#Upgrade2026', 'passive auto', 'status');
  await expect(out(page)).toContainText('?Invalid command.');
  await expect(out(page)).toContainText('230 Login successful.');
  await expect(out(page)).toContainText('Remote system type is UNIX.');
  await expect(out(page)).toContainText('Using binary mode to transfer files.');
  await expect(out(page)).toContainText('Passive mode: on; fallback to active mode: on.');
  // 剛才 EPSV 被拒絕過一次（還沒登入）：tnftp 在這條連線上之後都用舊的 PASV
  await expect(out(page)).toContainText('Use of EPSV/EPRT cmds for IPv4: on (disabled for this connection).');
  await typeCmd(page, 'ls');
  await expect(out(page)).toContainText(/227 Entering Passive Mode \(10,10,99,30,\d+,\d+\)[.]/);
  await expect(out(page)).toContainText('150 Here comes the directory listing.');
  await expect(out(page)).toContainText(/-rw-r--r-- {4}1 1000 {5}1000 {5}1249050624 \w{3} \d\d \d\d:\d\d cat9k_iosxe[.]17[.]12[.]04[.]SPA[.]bin/);
  await expect(out(page)).toContainText('226 Directory send OK.');
  await expect(out(page)).toContainText('FTP 每列一次目錄、每傳一個檔案都另外開一條 TCP 連線（資料連線）：這一次是被動模式');
  // epsv4 on 重新允許 EPSV。get：進度列與傳完的那一行；檔案放進家目錄
  await typeCmd(page, 'epsv4 on', `get ${IMG} fw.bin`);
  await expect(out(page)).toContainText('EPSV/EPRT on IPv4 on.');
  await expect(out(page)).toContainText(/229 Entering Extended Passive Mode \([|]{3}\d+[|]\)/);
  await expect(out(page)).toContainText(`local: fw.bin remote: ${IMG}`);
  await expect(out(page)).toContainText(`150 Opening BINARY mode data connection for ${IMG} (1249050624 bytes).`);
  await expect(out(page)).toContainText(/100% .*1191 MiB +\d+[.]\d\d MiB\/s +00:00 ETA/);
  await expect(out(page)).toContainText('226 Transfer complete.');
  await expect(out(page)).toContainText(/1249050624 bytes received in 00:\d\d \(\d+[.]\d\d MiB\/s\)/);
  // put、rename、delete、size、pwd、cd；指令可以只打前幾個字
  await typeCmd(page, 'put corp-root-ca.crt ca.crt', 'ren ca.crt ca2.crt', 'size ca2.crt', 'del ca2.crt', 'pwd', 'cd /tmp', 'p', 'foo');
  await expect(out(page)).toContainText('local: corp-root-ca.crt remote: ca.crt');
  await expect(out(page)).toContainText('150 Ok to send data.');
  await expect(out(page)).toContainText(/1338 bytes sent in 00:00 \(\d+[.]\d\d [KM]iB\/s\)/);
  await expect(out(page)).toContainText('350 Ready for RNTO.');
  await expect(out(page)).toContainText('250 Rename successful.');
  await expect(out(page)).toContainText(/ca2[.]crt\s+1338/);
  await expect(out(page)).toContainText('250 Delete operation successful.');
  await expect(out(page)).toContainText('Remote directory: /home/netadmin');
  await expect(out(page)).toContainText('550 Failed to change directory.');
  await expect(out(page)).toContainText('?Ambiguous command.');
  await expect(out(page)).toContainText('?Invalid command.');
  await typeCmd(page, 'status', 'bye', 'ls -l fw.bin');
  await expect(out(page)).toContainText('Use of EPSV/EPRT cmds for IPv4: on.');
  await expect(out(page)).toContainText('Version: tnftp 20230507');
  await expect(out(page)).toContainText('221 Goodbye.');
  await expect(prompt).toContainText(':~$');
  await expect(out(page)).toContainText(/-rw-rw-r-- 1 user user 1249050624 .* fw[.]bin/);
  expect(await scan(page, '#panel', 'PC・終端機（ftp）')).toEqual([]);

  // ── 核心交換器的 ACL 只放行 TCP 21：登入可以，資料連線過不去 ──
  await pick(page, 'core', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'ip access-list extended OFFICE-IN', 'permit tcp any host 10.10.99.30 eq 21', 'permit icmp any any', 'deny ip any any', 'exit', 'interface Vlan10', 'ip access-group OFFICE-IN in', 'end');
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'ftp netadmin@10.10.99.30');
  await expect(prompt).toContainText('Password:');
  await typeCmd(page, 'Fw#Upgrade2026');
  await expect(out(page)).toContainText('230 Login successful.');
  // 被動模式連不上（No route to host）→ tnftp 自己改用主動模式 → 伺服器連不回來，停在那裡
  await typeCmd(page, 'ls');
  await expect(out(page)).toContainText(/ftp: Can't connect to `10[.]10[.]99[.]30:\d+': No route to host/);
  await expect(out(page)).toContainText('tnftp 的預設是 passive auto：被動模式連不上就改用主動模式');
  await expect(out(page)).toContainText('200 EPRT command successful. Consider using EPSV.');
  await expect(input).toHaveAttribute('placeholder', 'Ctrl+C 停止');
  await expect(out(page)).toContainText('主動模式是伺服器從 20 埠連回這台電腦的');
  await expect(out(page)).not.toContainText('150 Here comes the directory listing.');
  // ls 還在等：到核心交換器加一條 established，下一次重送的 SYN 就連得回來
  await pick(page, 'core', 'CLI');
  await typeCmd(page, 'configure terminal', 'ip access-list extended OFFICE-IN', '15 permit tcp any any established', 'end');
  await tick(page, 8);
  await pick(page, 'pc1', '終端機');
  await expect(out(page)).toContainText(/第 \d+ 秒重送的 SYN（第 \d 次重送）有了結果/);
  await expect(out(page)).toContainText('150 Here comes the directory listing.');
  await expect(out(page)).toContainText('226 Directory send OK.');
  await expect(prompt).toContainText('ftp>');
  // passive on：只用被動模式，連不上就是連不上（不再改用主動模式）
  const count = async (text) => (await out(page).innerText()).split(text).length - 1;
  await typeCmd(page, 'passive on', 'ls');
  await expect(out(page)).toContainText('Passive mode: on; fallback to active mode: off.');
  await expect.poll(() => count("': No route to host")).toBe(2);
  await expect(prompt).toContainText('ftp>');
  expect(await count('200 EPRT command successful')).toBe(1);
  // 把 established 拿掉、改回主動模式：卡住的時候按 Ctrl+C，伺服器回 425
  await pick(page, 'core', 'CLI');
  await typeCmd(page, 'configure terminal', 'ip access-list extended OFFICE-IN', 'no 15', 'end');
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'passive off', 'ls');
  await expect(out(page)).toContainText('Passive mode: off; fallback to active mode: off.');
  await expect(input).toHaveAttribute('placeholder', 'Ctrl+C 停止');
  await input.press('Control+c');
  await expect(out(page)).toContainText('^C');
  await expect(out(page)).toContainText('receive aborted. Waiting for remote to finish abort.');
  await expect(out(page)).toContainText('425 Failed to establish connection.');
  await expect(prompt).toContainText('ftp>');
  // 再一次，這一次等到 vsftpd 放棄（60 秒）
  await typeCmd(page, 'ls');
  await expect(input).toHaveAttribute('placeholder', 'Ctrl+C 停止');
  await tick(page, 61);
  await expect.poll(() => count('425 Failed to establish connection.')).toBe(2);
  await expect(out(page)).toContainText('等了 60 秒，伺服器重送了 5 次 SYN 都連不回來：vsftpd 放棄了（connect_timeout）');
  await typeCmd(page, 'bye');
  await expect(prompt).toContainText(':~$');
  expect(await scan(page, '#panel', 'PC・終端機（ftp 遇到 ACL）')).toEqual([]);

  // ── 擷取：指令、回應、密碼都是明文；資料連線是 FTP-DATA ──
  await pick(page, 'pc1', '封包擷取');
  const list = page.locator('#panel .cap-list'), det = page.locator('#panel .cap-detail');
  const filter = page.locator('#panel input[placeholder^="篩選"]');
  await filter.fill('ftp');
  const pass = list.locator('.cap-row', { hasText: 'Request: PASS Fw#Upgrade2026' }).first();
  await expect(pass).toBeVisible();
  await pass.click();
  await expect(det).toContainText('File Transfer Protocol（明文）');
  await expect(det).toContainText('FTP 不加密：帳號（USER）和密碼（PASS）就這樣寫在封包裡');
  const eprt = list.locator('.cap-row', { hasText: /Request: EPRT [|]1[|]10[.]10[.]10[.]21[|]\d+[|]/ }).first();
  await eprt.click();
  await expect(det).toContainText('主動模式：用戶端告訴伺服器「連回這個位址的這個埠」');
  await expect(list.locator('.cap-row', { hasText: /Response: 229 Entering Extended Passive Mode/ }).first()).toBeVisible();
  await filter.fill('ftp-data');
  await expect(list.locator('.cap-row', { hasText: 'FTP Data: 88 bytes (PASV) (LIST)' }).first()).toBeVisible();
  await expect(list.locator('.cap-row', { hasText: `FTP Data: 1448 bytes (EPASV) (RETR ${IMG})` })).toHaveCount(1);
  await expect(list.locator('.cap-row', { hasText: 'FTP Data: 1338 bytes (EPASV) (STOR ca.crt)' })).toHaveCount(1);
  const act = list.locator('.cap-row', { hasText: 'FTP Data: 88 bytes (EPRT) (LIST)' }).first();
  await act.click();
  await expect(det).toContainText('主動模式：伺服器從 20 埠連回用戶端開的埠');
  await expect(det).toContainText(IMG);
  expect(await scan(page, '#panel', 'PC・封包擷取（FTP）')).toEqual([]);

  // ── 家用路由器：「連接埠轉發」分頁的 FTP ALG 開關 ──
  await open(page, 'l04');
  await pick(page, 'rt', '連接埠轉發');
  const alg = page.locator('#panel .card', { hasText: 'NAT 的 ALG' });
  await expect(alg).toContainText('FTP ALG（改寫 FTP 控制連線裡寫的位址，資料連線跟著做同樣的位址轉換）');
  await expect(alg).toContainText('關掉之後，內部的用戶端只剩被動模式能用');
  const sw = alg.locator('input[type=checkbox]');
  await expect(sw).toBeChecked();
  await alg.locator('.switch').click();
  await expect(page.locator('#panel .card', { hasText: 'NAT 的 ALG' }).locator('input[type=checkbox]')).not.toBeChecked();
  expect(await page.evaluate(() => window.linkup.state.devices.rt.ftpAlgOff)).toBe(true);
  await page.locator('#panel .card', { hasText: 'NAT 的 ALG' }).locator('.switch').click();
  await expect(page.locator('#panel .card', { hasText: 'NAT 的 ALG' }).locator('input[type=checkbox]')).toBeChecked();
  expect(await page.evaluate(() => window.linkup.state.devices.rt.ftpAlgOff)).toBeUndefined();
  expect(await scan(page, '#panel', '家用路由器・連接埠轉發（FTP ALG）')).toEqual([]);
});

test('設備的 copy ftp://：debug ip ftp 印出控制連線上的每一句（密碼是明文），伺服器那一端擷取得到 PASV、SIZE、RETR 與 FTP-DATA；no ip ftp passive 改用主動模式（PORT）', async ({ page }) => {
  await boot(page);
  await open(page, 'l41', false);
  const NEW = 'isr4300-universalk9.17.09.05a.SPA.bin';
  await pick(page, 'srv', '封包擷取');
  await page.locator('#panel .btn', { hasText: '開始擷取' }).click();
  await pick(page, 'rt', 'CLI');
  await typeCmd(page, 'enable', 'delete bootflash:isr4300-universalk9.17.03.04a.SPA.bin', '', '', 'debug ip ftp');
  await expect(out(page)).toContainText('FTP transactions debugging is on');
  await typeCmd(page, 'show debugging');
  await expect(out(page)).toContainText('FTP:');
  // 下載：整段是真的封包，時鐘走過傳檔案花的時間
  const t0 = await page.evaluate(() => window.linkup.state.clock);
  await typeCmd(page, `copy ftp://netadmin:Fw#Upgrade2026@10.0.99.30/${NEW} bootflash:`, '');
  await expect(out(page)).toContainText('[OK - 722546688 bytes]');
  await expect(out(page)).toContainText('FTP: ---> USER netadmin');
  await expect(out(page)).toContainText('FTP: ---> PASS Fw#Upgrade2026');
  await expect(out(page)).toContainText('FTP: ---> PASV');
  await expect(out(page)).toContainText(/FTP: 227 Entering Passive Mode \(10,0,99,30,\d+,\d+\)[.]/);
  await expect(out(page)).toContainText(`FTP: ---> SIZE ${NEW}`);
  await expect(out(page)).toContainText('FTP: 226 Transfer complete.');
  await expect(out(page)).toContainText('FTP: 221 Goodbye.');
  await expect.poll(() => page.evaluate(() => window.linkup.state.clock)).toBeGreaterThan(t0 + 20);
  // 密碼不對
  await typeCmd(page, 'undebug all', `copy ftp://netadmin:nope@10.0.99.30/${NEW} bootflash:x.bin`, '');
  await expect(out(page)).toContainText(`%Error opening ftp://10.0.99.30/${NEW} (Incorrect Login/Password)`);
  // 主動模式：上傳設定檔
  await typeCmd(page, 'configure terminal', 'no ip ftp passive', 'ip ftp username netadmin', 'ip ftp password Fw#Upgrade2026', 'end', 'show running-config | include ftp');
  await expect(out(page)).toContainText('no ip ftp passive');
  await typeCmd(page, 'copy running-config ftp://10.0.99.30/rt-confg', '', '');
  await expect(out(page)).toContainText(/\d+ bytes copied in/);
  expect(await page.evaluate(() => (window.linkup.state.devices.srv.files['rt-confg'] || {}).kind)).toBe('config');
  expect(await scan(page, '#panel', 'IOS・CLI（copy ftp:// 與 debug ip ftp）')).toEqual([]);
  // 伺服器那一端的擷取
  await pick(page, 'srv', '封包擷取');
  const list = page.locator('#panel .cap-list');
  await page.locator('#panel input[placeholder^="篩選"]').fill('ftp || ftp-data');
  await expect(list.locator('.cap-row', { hasText: 'Request: PASS Fw#Upgrade2026' }).first()).toBeVisible();
  await expect(list.locator('.cap-row', { hasText: 'Request: PASV' }).first()).toBeVisible();
  await expect(list.locator('.cap-row', { hasText: `Request: SIZE ${NEW}` }).first()).toBeVisible();
  await expect(list.locator('.cap-row', { hasText: `FTP Data: 1448 bytes (PASV) (RETR ${NEW})` })).toHaveCount(1);
  await expect(list.locator('.cap-row', { hasText: 'Response: 530 Login incorrect.' }).first()).toBeVisible();
  await expect(list.locator('.cap-row', { hasText: /Request: PORT 10,0,99,1,\d+,\d+/ }).first()).toBeVisible();
  await expect(list.locator('.cap-row', { hasText: /FTP Data: \d+ bytes \(PORT\) \(STOR rt-confg\)/ })).toHaveCount(1);
  expect(await scan(page, '#panel', '伺服器・封包擷取（設備的 FTP）')).toEqual([]);
});

test('FortiGate 的 SCP：不加 -O 是 subsystem request failed，沒開 admin-scp 是 501-Permission Denied；「管理」分頁打開之後抓 sys_config，用 fgt-restore-config 還原之後 FortiGate 馬上重新開機', async ({ page }) => {
  await boot(page);
  await open(page, 'l124');
  const pass = await page.evaluate(() => window.linkup.state.devices.fg.mgmt.pass);
  await pick(page, 'pc1', '終端機');
  // OpenSSH 9 的 scp 預設走 SFTP：FortiOS 沒有 SFTP 伺服器
  await typeCmd(page, 'scp admin@192.168.1.1:sys_config fw.conf', 'yes', pass);
  await expect(out(page)).toContainText('subsystem request failed on channel 0');
  await expect(out(page)).toContainText('連 FortiGate 要加 -O 改用舊的 SCP 協定');
  // 加了 -O：SCP 出廠是關的
  await typeCmd(page, 'scp -O admin@192.168.1.1:sys_config fw.conf', pass);
  await expect(out(page)).toContainText('501-Permission Denied');
  await expect(out(page)).toContainText('config system global → set admin-scp enable → end');
  // 「管理」分頁的開關和 CLI 的 set admin-scp enable 是同一個設定
  await pick(page, 'fg', /^管理$/);
  const sw = page.locator('#panel label.switch', { hasText: 'SCP（config system global 的 set admin-scp enable）' });
  await expect(sw.locator('input')).not.toBeChecked();
  await sw.click();
  await expect(page.locator('#panel label.switch', { hasText: 'SCP（config system global 的 set admin-scp enable）' }).locator('input')).toBeChecked();
  expect(await scan(page, '#panel', 'FortiGate・管理（SCP）')).toEqual([]);
  await pick(page, 'fg', 'CLI');
  await typeCmd(page, 'show system global');
  await expect(out(page)).toContainText('set admin-scp enable');
  // 抓設定檔：名字是固定的 sys_config
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'scp -O admin@192.168.1.1:sys_config fw.conf && head -n 3 fw.conf', pass);
  await expect(out(page)).toContainText(/100% +\d+ +\d+[.]\d[KM]B\/s +00:00/);
  await expect(out(page)).toContainText('config system global');
  await expect(out(page)).toContainText('set admin-scp enable');
  await typeCmd(page, 'scp -O admin@192.168.1.1:backup.conf .', pass);
  await expect(out(page)).toContainText('scp: backup.conf: No such file or directory');
  await expect(out(page)).toContainText('FortiGate 的 SCP 只認得幾個固定的名字');
  // 不是設定檔：scp 這一端只知道傳完了，FortiGate 不會套用
  await typeCmd(page, 'clear', 'scp -O corp-root-ca.crt admin@192.168.1.1:fgt-restore-config', pass);
  await expect(out(page)).toContainText(/100% +1338/);
  await expect(out(page)).toContainText('沒有套用，也沒有重新開機');
  await expect(out(page)).toContainText('File check failed.');
  // 還原：傳完就整份換掉、重新開機；開機完才連得上
  await typeCmd(page, 'clear', 'scp -O fw.conf admin@192.168.1.1:fgt-restore-config', pass);
  await expect(out(page)).toContainText('馬上重新開機（大約 70 秒）');
  await typeCmd(page, 'ping -c 1 192.168.1.1');
  await expect(out(page)).toContainText('ping: connect: Network is unreachable');
  await tick(page, 80);
  await typeCmd(page, 'clear', 'ping -c 1 192.168.1.1');
  await expect(out(page)).toContainText('1 received');
  expect(await page.evaluate(() => window.linkup.state.devices.fg.mgmt.adminScp)).toBe(true);
  expect(await scan(page, '#panel', 'PC・終端機（scp 到 FortiGate）')).toEqual([]);
});

test('SSH 的金鑰登入：ssh-keygen 的問答與 randomart、ssh-copy-id 把公鑰裝到檔案伺服器之後 scp 不用密碼；IOS 的 ip ssh pubkey-chain 貼上折行的 RSA 公鑰，關掉密碼驗證之後只有金鑰進得去；有通關密語的私鑰與 BatchMode', async ({ page }) => {
  await boot(page);
  await open(page, 'l143', false);
  await page.evaluate(() => {
    const app = window.linkup, d = app.state.devices.srv;
    if (!d.services.some((x) => x.port === 22)) d.services.push({ proto: 'tcp', port: 22, name: 'SCP / SFTP 伺服器' });
    app.changed();
  });
  await pick(page, 'pc1', '終端機');
  const input = page.locator('#panel .term-input'), prompt = page.locator('#panel .term-line');
  // ssh-keygen：一句一句問（放哪裡、通關密語兩次）；直接按 Enter 用預設值；兩次打的不一樣要重來
  await typeCmd(page, 'ssh-keygen');
  await expect(out(page)).toContainText('Generating public/private ed25519 key pair.');
  await expect(prompt).toContainText('Enter file in which to save the key (/home/user/.ssh/id_ed25519):');
  await typeCmd(page, '');
  await expect(out(page)).toContainText("Created directory '/home/user/.ssh'.");
  await expect(prompt).toContainText('Enter passphrase (empty for no passphrase):');
  await expect(input).toHaveAttribute('type', 'password');
  await typeCmd(page, 'one two', 'one 2');
  await expect(out(page)).toContainText('Passphrases do not match.');
  await expect(prompt).toContainText('Enter passphrase (empty for no passphrase):');
  await typeCmd(page, '');
  await expect(prompt).toContainText('Enter same passphrase again:');
  await typeCmd(page, '');
  await expect(out(page)).toContainText('Your identification has been saved in /home/user/.ssh/id_ed25519');
  await expect(out(page)).toContainText('Your public key has been saved in /home/user/.ssh/id_ed25519.pub');
  await expect(out(page)).toContainText(/SHA256:[A-Za-z0-9+/]{43} user@pc/);
  await expect(out(page)).toContainText('+--[ED25519 256]--+');
  await expect(out(page)).toContainText('+----[SHA256]-----+');
  await expect(out(page)).not.toContainText('one two');
  await expect(input).toHaveAttribute('type', 'text');
  await expect(prompt).toContainText(':~$');
  // 家目錄多了 .ssh：私鑰只有自己能讀（600），公鑰是 644
  await typeCmd(page, 'clear', 'ls -la', 'ls -l ~/.ssh', 'cat ~/.ssh/id_ed25519.pub');
  await expect(out(page)).toContainText(/drwx------ 2 user user +4096 .* [.]ssh/);
  await expect(out(page)).toContainText(/-rw------- 1 user user +\d+ .* id_ed25519/);
  await expect(out(page)).toContainText(/-rw-r--r-- 1 user user +\d+ .* id_ed25519[.]pub/);
  await expect(out(page)).toContainText(/ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43} user@pc/);
  // ssh-copy-id：先拿這把金鑰試著登入（還沒裝過，進不去），再用密碼登入，把公鑰接到 authorized_keys 後面
  await typeCmd(page, 'clear', 'ssh-copy-id netadmin@10.10.99.30');
  await expect(out(page)).toContainText('/usr/bin/ssh-copy-id: INFO: Source of key(s) to be installed: "/home/user/.ssh/id_ed25519.pub"');
  await expect(prompt).toContainText('(yes/no/[fingerprint])?');
  await typeCmd(page, 'yes');
  await expect(out(page)).toContainText('INFO: 1 key(s) remain to be installed -- if you are prompted now it is to install the new keys');
  await expect(prompt).toContainText('Password:');
  await expect(input).toHaveAttribute('type', 'password');
  await typeCmd(page, 'Fw#Upgrade2026');
  await expect(out(page)).toContainText('Number of key(s) added: 1');
  await expect(out(page)).toContainText('Now try logging into the machine, with:');
  await expect(prompt).toContainText(':~$');
  // 之後 scp 不用打密碼
  await typeCmd(page, 'clear', 'scp netadmin@10.10.99.30:cat9k_iosxe.17.12.04.SPA.bin .');
  await expect(out(page)).toContainText(/100% 1191MB/);
  await expect(out(page)).not.toContainText('password:');
  await expect(prompt).toContainText(':~$');
  // 再裝一次：對方已經有這一把
  await typeCmd(page, 'ssh-copy-id netadmin@10.10.99.30');
  await expect(out(page)).toContainText('WARNING: All keys were skipped because they already exist on the remote system.');
  expect(await scan(page, '#panel', 'PC・終端機（ssh-keygen / ssh-copy-id）')).toEqual([]);
  // 伺服器的「檔案」分頁：帳號底下看得到這把公鑰
  await pick(page, 'srv', '檔案');
  await expect(page.locator('#panel')).toContainText(/authorized_keys：ED25519 SHA256:[A-Za-z0-9+/]{43} user@pc/);
  expect(await scan(page, '#panel', '檔案伺服器・檔案（authorized_keys）')).toEqual([]);

  // Cisco IOS：只收 RSA。公鑰一行超過 254 個字，要先 fold 折行再貼進 key-string
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'ssh-keygen -q -t rsa -b 2048 -N "" -f ~/.ssh/id_rsa', 'ssh-keygen -l -E md5 -f ~/.ssh/id_rsa', 'fold -b -w 72 ~/.ssh/id_rsa.pub');
  await expect(out(page)).toContainText(/2048 MD5:([0-9a-f]{2}:){15}[0-9a-f]{2} user@pc \(RSA\)/);
  const info = await page.evaluate(() => ({
    md5: document.querySelector('#panel .term-out').textContent.match(/MD5:([0-9a-f:]+)/)[1].split(':').join('').toUpperCase(),
    pub: window.linkup.state.devices.pc1.home['.ssh/id_rsa.pub'].lines[0],
  }));
  const folded = info.pub.match(/.{1,72}/g);
  expect(folded.length).toBeGreaterThan(5);
  await expect(out(page)).toContainText(folded[1]);
  await pick(page, 'core', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'ip ssh pubkey-chain');
  await expect(page.locator('#panel .prompt')).toHaveText('Core-SW(conf-ssh-pubkey)#');
  await typeCmd(page, 'username admin', 'key-string');
  await expect(page.locator('#panel .prompt')).toHaveText('Core-SW(conf-ssh-pubkey-data)#');
  // 整段貼上（好幾行），最後的 exit 結束 key-string
  await page.evaluate((text) => {
    const el = document.querySelector('#panel .term-input'), dt = new DataTransfer();
    dt.setData('text/plain', text);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, folded.join('\n') + '\nexit\n');
  await expect(page.locator('#panel .prompt')).toHaveText('Core-SW(conf-ssh-pubkey-user)#');
  await typeCmd(page, 'end', 'show running-config | include key-hash');
  await expect(out(page)).toContainText(`key-hash ssh-rsa ${info.md5} user@pc`);
  // 「管理」分頁看得到這把公鑰（IOS 只存指紋）
  await pick(page, 'core', /^管理$/);
  await expect(page.locator('#panel')).toContainText(`key-hash ssh-rsa ${info.md5} user@pc`);
  expect(await scan(page, '#panel', 'Core-SW・管理（SSH 公鑰）')).toEqual([]);
  // 回到 PC：-v 看得到拿了哪一把出來、對方收不收；沒有問密碼就進去了
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'ssh -v admin@10.10.99.1', 'yes');
  await expect(out(page)).toContainText('debug1: Authentications that can continue: publickey,keyboard-interactive,password');
  await expect(out(page)).toContainText(/debug1: Server accepts key: \/home\/user\/[.]ssh\/id_rsa RSA SHA256:/);
  await expect(out(page)).toContainText('using "publickey"');
  await expect(out(page)).not.toContainText('password:');
  await expect(prompt).toContainText('Core-SW');
  await typeCmd(page, 'exit');
  await expect(out(page)).toContainText('Connection to 10.10.99.1 closed.');
  // 「管理」分頁把密碼驗證關掉：只剩公開金鑰
  await pick(page, 'core', /^管理$/);
  await page.locator('#panel label.switch', { hasText: 'SSH 收密碼' }).click();
  await pick(page, 'core', 'CLI');
  await typeCmd(page, 'enable', 'show ip ssh', 'show running-config | include authenticate');
  await expect(out(page)).toContainText(/Authentication methods:publickey\s*Authentication Publickey Algorithms/);
  await expect(out(page)).toContainText('no ip ssh server authenticate user password');
  await expect(out(page)).toContainText('no ip ssh server authenticate user keyboard');
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'ssh -o PubkeyAuthentication=no admin@10.10.99.1');
  await expect(out(page)).toContainText('admin@10.10.99.1: Permission denied (publickey).');
  await expect(out(page)).toContainText('對方只收公開金鑰（密碼驗證關掉了），而這次連線也不用金鑰（PubkeyAuthentication=no）');
  await expect(prompt).toContainText(':~$');
  // 私鑰加上通關密語：問的是通關密語（不是對方的密碼），打錯再問；BatchMode 不會停下來問，所以進不去
  await typeCmd(page, 'ssh-keygen -p -f ~/.ssh/id_rsa -N "open sesame"');
  await expect(out(page)).toContainText('Your identification has been saved with the new passphrase.');
  await typeCmd(page, 'clear', 'ssh admin@10.10.99.1');
  await expect(prompt).toContainText("Enter passphrase for key '/home/user/.ssh/id_rsa':");
  await expect(input).toHaveAttribute('type', 'password');
  await typeCmd(page, 'wrong');
  await expect(prompt).toContainText("Enter passphrase for key '/home/user/.ssh/id_rsa':");
  await typeCmd(page, 'open sesame');
  await expect(prompt).toContainText('Core-SW');
  await expect(out(page)).not.toContainText('open sesame');
  await typeCmd(page, 'exit');
  await expect(prompt).toContainText(':~$');
  await typeCmd(page, 'clear', 'ssh -o BatchMode=yes admin@10.10.99.1');
  await expect(out(page)).toContainText('admin@10.10.99.1: Permission denied (publickey).');
  await expect(out(page)).toContainText('金鑰 ~/.ssh/id_rsa 對方收，可是私鑰有通關密語，BatchMode=yes 不會停下來問；金鑰 ~/.ssh/id_ed25519 對方不收');
  await expect(prompt).toContainText(':~$');
  await typeCmd(page, 'ssh-keygen -R 10.10.99.1');
  await expect(out(page)).toContainText('/home/user/.ssh/known_hosts updated.');
  expect(await scan(page, '#panel', 'PC・終端機（金鑰登入 IOS）')).toEqual([]);
});

test('家目錄的子目錄：mkdir -p、cd 之後提示字元跟著變、ls -l 的欄寬；scp -r 整個目錄傳上去，sftp 的 cd / mkdir / rename / get -R，ftp 的 cd / mkdir / mget 的確認；伺服器的「檔案」分頁列出目錄', async ({ page }) => {
  await boot(page);
  await open(page, 'l143');
  await page.evaluate(() => {
    const app = window.linkup, d = app.state.devices.srv;
    if (!d.services.some((x) => x.port === 22)) d.services.push({ proto: 'tcp', port: 22, name: 'SCP / SFTP 伺服器' });
    app.changed();
  });
  await pick(page, 'pc1', '終端機');
  const prompt = page.locator('#panel .term-line');
  // 本機：建目錄、進去、複製檔案；提示字元是現在所在的目錄
  await typeCmd(page, 'mkdir lab/r1');
  await expect(out(page)).toContainText("mkdir: cannot create directory 'lab/r1': No such file or directory");
  await typeCmd(page, 'mkdir -p lab/r1', 'cd lab/r1', 'cp ~/corp-root-ca.crt a.crt', 'cp a.crt b.crt', 'ls -l');
  await expect(prompt).toContainText(':~/lab/r1$');
  await expect(out(page)).toContainText('-rw-rw-r-- 1 user user 1338 ');
  await typeCmd(page, 'cd ..', 'ls -l');
  await expect(prompt).toContainText(':~/lab$');
  await expect(out(page)).toContainText(/drwxrwxr-x 2 user user 4096 .* r1/);
  // scp 沒有 -r 不傳目錄；-r 一個一個檔案傳上去（主機金鑰的問題是提示字元本身，回答打在同一行）
  await typeCmd(page, 'scp r1 netadmin@10.10.99.30:');
  await expect(prompt).toContainText('Are you sure you want to continue connecting (yes/no/[fingerprint])?');
  await typeCmd(page, 'yes', 'Fw#Upgrade2026');
  await expect(out(page)).toContainText('Are you sure you want to continue connecting (yes/no/[fingerprint])? yes');
  await expect(out(page)).toContainText('scp: local "r1" is not a regular file');
  await expect(out(page)).toContainText('scp: failed to upload file r1 to .');
  await typeCmd(page, 'clear', 'scp -r r1 netadmin@10.10.99.30:', 'Fw#Upgrade2026');
  await expect(out(page)).toContainText(/b[.]c[a-z]* +100% 1338 /); // 面板窄的時候檔名被截短
  // sftp：伺服器上的目錄
  await typeCmd(page, 'clear', 'sftp netadmin@10.10.99.30', 'Fw#Upgrade2026');
  await expect(prompt).toContainText('sftp>');
  await typeCmd(page, 'cd r1', 'pwd', 'mkdir old', 'mkdir old', 'rename a.crt old/a.crt', 'ls -l');
  await expect(out(page)).toContainText('Remote working directory: /home/netadmin/r1');
  await expect(out(page)).toContainText('remote mkdir "/home/netadmin/r1/old": Failure');
  await expect(out(page)).toContainText(/-rw-r--r-- +1 netadmin netadmin +1338 .* b[.]crt/);
  await expect(out(page)).toContainText(/drwxr-xr-x +2 netadmin netadmin +4096 .* old/);
  await typeCmd(page, 'get old', 'get -R old', 'rmdir old', 'lls');
  await expect(out(page)).toContainText('download /home/netadmin/r1/old/: not a regular file');
  await expect(out(page)).toContainText('Fetching /home/netadmin/r1/old/ to old');
  await expect(out(page)).toContainText('Retrieving /home/netadmin/r1/old');
  await expect(out(page)).toContainText('remote rmdir "/home/netadmin/r1/old": Failure');
  await expect(out(page)).toContainText('sftp> llsold  r1');
  await typeCmd(page, 'bye');
  await expect(prompt).toContainText(':~/lab$');
  // ftp：CWD / PWD / MKD 與 mget 的確認（? 列出選項、y 抓這一個）
  await typeCmd(page, 'clear', 'ftp 10.10.99.30', 'netadmin', 'Fw#Upgrade2026', 'cd r1', 'pwd', 'mkdir logs');
  await expect(out(page)).toContainText('250 Directory successfully changed.');
  await expect(out(page)).toContainText('Remote directory: /home/netadmin/r1');
  await expect(out(page)).toContainText('257 "/home/netadmin/r1/logs" created');
  await typeCmd(page, 'ls');
  await expect(out(page)).toContainText(/drwxr-xr-x +2 1000 +1000 +4096 .* logs/);
  await expect(out(page)).toContainText(/-rw-r--r-- +1 1000 +1000 +1338 .* b[.]crt/);
  await typeCmd(page, 'mget *.crt');
  await expect(prompt).toContainText('mget b.crt [anpqy?]?');
  await typeCmd(page, '?');
  await expect(out(page)).toContainText("a  answer `yes' for the duration of mget");
  await typeCmd(page, 'y');
  await expect(out(page)).toContainText('1338 bytes received in');
  await typeCmd(page, 'cdup', 'cdup');
  await expect(out(page)).toContainText('550 Failed to change directory.');
  await typeCmd(page, 'bye', 'ls');
  await expect(out(page)).toContainText('$ lsb.crt  old  r1');
  expect(await scan(page, '#panel', 'PC・終端機（子目錄）')).toEqual([]);
  // 伺服器的「檔案」分頁：目錄是一行，後面是裡面有幾個檔案
  await pick(page, 'srv', '檔案');
  await expect(page.locator('#panel')).toContainText('r1/');
  await expect(page.locator('#panel')).toContainText('目錄 · 1 個檔案');
  await expect(page.locator('#panel')).toContainText('r1/logs/');
  expect(await scan(page, '#panel', '伺服器・檔案（目錄）')).toEqual([]);
});

test('IPv6 的 ssh / scp / sftp / ftp / tftp：scp 與 sftp 的位址要中括號、ssh 不加；ftp 走 EPSV 與 EPRT |2|，關掉 epsv6 之後 vsftpd 不認得 LPSV；封包擷取看得到 IPv6 的 FTP 指令與 FTP-DATA', async ({ page }) => {
  await boot(page);
  await open(page, 'l34');
  await page.evaluate(() => {
    const app = window.linkup, d = app.state.devices.srv;
    d.services = [...(d.services || []), { proto: 'tcp', port: 22, name: 'SSH' }, { proto: 'tcp', port: 21, name: 'FTP' }, { proto: 'udp', port: 69, name: 'TFTP' }];
    d.files = { 'a.cfg': { size: 1200, md5: 'abc', kind: 'config', lines: ['hostname A'], t: 0 } };
    d.ftpUsers = [{ user: 'u', pass: 'p' }];
    app.changed();
  });
  await pick(page, 'pc-b', '封包擷取');
  await page.locator('#panel .btn', { hasText: '開始擷取' }).click();
  await pick(page, 'pc-b', '終端機');
  const prompt = page.locator('#panel .term-line');
  // ssh 不用中括號；scp 沒加中括號的話，第一個冒號前面的 2001 被當成主機
  await typeCmd(page, 'ssh u@[2001:db8:a::10]');
  // PC-B 沒有 DNS 伺服器：中括號那一整串被當成名稱去問，問不到是 Temporary failure in name resolution
  await expect(out(page)).toContainText('ssh: Could not resolve hostname [2001:db8:a::10]: Temporary failure in name resolution');
  await typeCmd(page, 'scp a.cfg u@2001:db8:a::10:');
  await expect(out(page)).toContainText('ssh: Could not resolve hostname 2001: Name or service not known');
  await typeCmd(page, 'scp u@[2001:db8:a::10]:a.cfg .');
  await expect(out(page)).toContainText("The authenticity of host '2001:db8:a::10 (2001:db8:a::10)' can't be established.");
  await typeCmd(page, 'yes', 'p');
  await expect(out(page)).toContainText("Warning: Permanently added '2001:db8:a::10' (ED25519) to the list of known hosts.");
  await expect(out(page)).toContainText(/100% +1200/);
  await typeCmd(page, 'sftp u@[2001:db8:a::10]', 'p');
  await expect(out(page)).toContainText('Connected to 2001:db8:a::10.');
  await typeCmd(page, 'ls -l', 'bye');
  await expect(out(page)).toContainText(/-rw-r--r-- +1 u +u +1200 .* a[.]cfg/);
  // ftp：IPv6 上是 EPSV（vsftpd 的回應「(|||埠|)」後面沒有句點）與 EPRT |2|；epsv6 off 改送 LPSV / LPRT，vsftpd 不認得
  await typeCmd(page, 'clear', 'ftp 2001:db8:a::10', 'u', 'p', 'ls');
  await expect(out(page)).toContainText('230 Login successful.');
  await expect(out(page)).toContainText(/229 Entering Extended Passive Mode \([|]{3}\d+[|]\)(?![.])/);
  await expect(out(page)).toContainText('226 Directory send OK.');
  await typeCmd(page, 'passive off', 'get a.cfg');
  await expect(out(page)).toContainText('200 EPRT command successful. Consider using EPSV.');
  await expect(out(page)).toContainText('226 Transfer complete.');
  await typeCmd(page, 'passive on', 'epsv6 off', 'ls');
  await expect(out(page)).toContainText('EPSV/EPRT on IPv6 off.');
  await expect(out(page)).toContainText('500 Unknown command.');
  await expect(out(page)).toContainText('Passive mode refused.');
  await typeCmd(page, 'status');
  await expect(out(page)).toContainText('Use of EPSV/EPRT cmds for IPv6: off.');
  await typeCmd(page, 'bye');
  await expect(prompt).toContainText('user@pc-b:~$');
  // tftp：-4 配 IPv6 的位址是錯的；不加就走 IPv6
  await typeCmd(page, 'clear', 'tftp -4 2001:db8:a::10 -c get a.cfg', 'tftp -v 2001:db8:a::10 -c get a.cfg b.cfg', 'ls');
  await expect(out(page)).toContainText('Address family for hostname not supported');
  await expect(out(page)).toContainText('getting from 2001:db8:a::10:a.cfg to b.cfg [netascii]');
  await expect(out(page)).toContainText('Received 1200 bytes in');
  expect(await scan(page, '#panel', 'PC・終端機（IPv6 的檔案傳輸）')).toEqual([]);
  await pick(page, 'pc-b', '封包擷取');
  await expect(page.locator('#panel')).toContainText('Request: EPSV');
  await expect(page.locator('#panel')).toContainText(/Request: EPRT [|]2[|]2001:db8:b:/);
  await expect(page.locator('#panel')).toContainText('(EPASV)');
  await expect(page.locator('#panel')).toContainText('Encrypted packet');
  await expect(page.locator('#panel')).toContainText('Read Request, File: a.cfg');
});

test('NX-OS 的 copy … vrf management：Enter vrf 等問題、TFTP / SCP / FTP 的 NX-OS 輸出、ping 的 vrf 寫在最後；密碼不會出現在封包追蹤的標題', async ({ page }) => {
  await boot(page);
  await open(page, 'l159');
  await page.evaluate(() => {
    const app = window.linkup, nb = app.state.devices.nb;
    nb.services = [...(nb.services || []), { proto: 'tcp', port: 22, name: 'SSH' }, { proto: 'tcp', port: 21, name: 'FTP' }, { proto: 'udp', port: 69, name: 'TFTP' }];
    nb.files = { 'readme.txt': { size: 1523, md5: 'x', kind: 'other', t: -1 } };
    nb.ftpUsers = [{ user: 'u', pass: 'Ftp#Secret9' }];
    app.changed(); app.settleNow();
  });
  await pick(page, 'leaf', 'CLI');
  const prompt = page.locator('#panel .term-line .prompt'), input = page.locator('#panel .term-input');
  // 沒寫 vrf：問 Enter vrf，直接按 Enter 是 default（mgmt0 在 management）
  await typeCmd(page, 'enable', 'copy running-config tftp:');
  await expect(prompt).toHaveText('Enter destination filename: [Leaf-1-running-config]');
  await expect(input).toHaveAttribute('placeholder', '');
  await typeCmd(page, 'leaf1.cfg');
  await expect(prompt).toHaveText("Enter vrf (If no input, current vrf 'default' is considered):");
  await typeCmd(page, '', '10.99.0.50');
  await expect(out(page)).toContainText('Could not connect to tftp server:No route to host');
  await typeCmd(page, 'copy running-config tftp://10.99.0.50/leaf1.cfg vrf management');
  await expect(out(page)).toContainText(/Connection to Server Established\.\s*TFTP put operation was successful\s*Copy complete, now saving to disk \(please wait\)\.\.\.\s*Copy complete\./);
  // scp：主機金鑰、密碼（不顯示）、OpenSSH 的進度列；網址的路徑從根目錄算起
  await typeCmd(page, 'clear', 'copy scp://u@10.99.0.50/home/u/readme.txt bootflash: vrf management');
  await expect(prompt).toHaveText('Are you sure you want to continue connecting (yes/no/[fingerprint])?');
  await typeCmd(page, 'yes');
  await expect(prompt).toHaveText("u@10.99.0.50's password:");
  await expect(input).toHaveAttribute('type', 'password');
  await typeCmd(page, 'Ftp#Secret9');
  await expect(out(page)).toContainText(/readme\.txt +100% 1523 /);
  await expect(out(page)).not.toContainText('Ftp#Secret9');
  // ftp：帳號、密碼都問；成功是 ***** Transfer of file Completed Successfully *****
  await typeCmd(page, 'clear', 'copy running-config ftp://10.99.0.50/leaf.cfg', 'management', 'u');
  await expect(prompt).toHaveText('Password:');
  await typeCmd(page, 'Ftp#Secret9');
  await expect(out(page)).toContainText('***** Transfer of file Completed Successfully *****');
  await expect(page.locator('#console')).toContainText('Leaf-1# copy running-config ftp://10.99.0.50/leaf.cfg');
  await expect(page.locator('#console')).not.toContainText('Ftp#Secret9');
  // ping / traceroute：NX-OS 的輸出，vrf 寫在最後
  await typeCmd(page, 'clear', 'ping 10.99.0.50', 'ping 10.99.0.50 vrf management count 3');
  await expect(out(page)).toContainText('ping: sendto 10.99.0.50 64 chars, No route to host');
  await expect(out(page)).toContainText(/64 bytes from 10\.99\.0\.50: icmp_seq=0 ttl=64 time=[\d.]+ ms/);
  await expect(out(page)).toContainText('3 packets transmitted, 3 packets received, 0.00% packet loss');
  await expect(out(page)).not.toContainText('Success rate');
  expect(await scan(page, '#panel', 'Nexus・CLI（copy … vrf management）')).toEqual([]);
});

test('設備自己連到別台：IOS 的 ssh -l（密碼不顯示、提示換成對方的、exit 回來）、telnet 被拒絕、copy 的 IPv6 網址', async ({ page }) => {
  await boot(page);
  await open(page, 'l142');
  await pick(page, 'ort', 'CLI');
  const prompt = page.locator('#panel .term-line .prompt'), input = page.locator('#panel .term-input');
  await typeCmd(page, 'enable', 'ssh -l netadmin 192.168.100.2');
  await expect(prompt).toHaveText('Password:');
  await expect(input).toHaveAttribute('type', 'password');
  await expect(input).toHaveAttribute('placeholder', '');
  await typeCmd(page, 'Oob-Admin#26');
  await expect(prompt).toHaveText('Core-SW#');
  await expect(out(page)).not.toContainText('Oob-Admin#26');
  await expect(page.locator('#console')).not.toContainText('Oob-Admin#26');
  await typeCmd(page, 'show users');
  await expect(out(page)).toContainText(/vty 0 +netadmin/);
  await typeCmd(page, 'exit');
  await expect(out(page)).toContainText('[Connection to 192.168.100.2 closed by foreign host]');
  await expect(prompt).toHaveText('OOB-RT#');
  await typeCmd(page, 'telnet 192.168.100.2');
  await expect(out(page)).toContainText('% Connection refused by remote host');
  expect(await scan(page, '#panel', 'Router・CLI（ssh -l / telnet）')).toEqual([]);
  // IPv6：copy 的網址要加中括號
  await open(page, 'l34');
  await page.evaluate(() => {
    const app = window.linkup, srv = app.state.devices.srv;
    srv.services = [...(srv.services || []), { proto: 'udp', port: 69, name: 'TFTP' }];
    srv.files = { 'ios.bin': { size: 40000, md5: 'x', kind: 'other', t: -1 } };
    app.changed(); app.settleNow();
  });
  await pick(page, 'rt', 'CLI');
  await typeCmd(page, 'enable', 'copy tftp://2001:db8:a::10/ios.bin flash:');
  await expect(out(page)).toContainText('%Error parsing tftp://2001:db8:a::10/ios.bin (Invalid IP address)');
  await typeCmd(page, 'copy tftp://[2001:db8:a::10]/ios.bin flash:', '');
  await expect(out(page)).toContainText('Loading ios.bin from 2001:db8:a::10 (via Gi0/0/0)');
  await expect(out(page)).toContainText('[OK - 40000 bytes]');
});

test('ZBF 也管 IPv6：ping6 由 inspect 放行、TCP 80 被 class-default 丟掉、show policy-map type inspect zone-pair sessions 列出 IPv6 的連線', async ({ page }) => {
  await boot(page);
  await open(page, 'l123');
  await page.evaluate(() => {
    const app = window.linkup, s = app.state;
    s.v6 = true;
    app.level.solve(s);
    Object.assign(s.devices.pc1.ifaces[0], { mode6: 'static', ip6: '2001:db8:10::21/64', gw6: '2001:db8:10::1' });
    Object.assign(s.devices.web.ifaces[0], { mode6: 'static', ip6: '2001:db8:20::10/64', gw6: '2001:db8:20::1' });
    app.changed(); app.settleNow();
  });
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'ipv6 unicast-routing', 'interface gi0/0/1', 'ipv6 address 2001:db8:10::1/64', 'exit', 'interface gi0/0/2', 'ipv6 address 2001:db8:20::1/64', 'end');
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'ping -c 1 2001:db8:20::10');
  await expect(out(page)).toContainText('1 packets transmitted, 1 received, 0% packet loss');
  await typeCmd(page, 'nc -zv -w 1 2001:db8:20::10 80');
  await expect(out(page)).toContainText('R1 的 zone-pair IN-DMZ（INSIDE → DMZ）沒有任何 class 符合這個封包，class-default 丟掉 (drop)');
  await expect(out(page)).toContainText('timed out');
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'show policy-map type inspect zone-pair sessions');
  await expect(out(page)).toContainText(/Session ID 0x00000001 \[2001:DB8:10::21\]:128=>\[2001:DB8:20::10\]:\d+ icmp SIS_OPEN/);
  await typeCmd(page, 'show policy-map type inspect zone-pair');
  await expect(out(page)).toContainText(/Drop\s+[1-9]\d* packets/);
  expect(await scan(page, '#panel', 'Router・CLI（ZBF 與 IPv6）')).toEqual([]);
});

test('FortiGate 的 execute ssh：不問主機金鑰、密碼欄不顯示、提示換成對方的、exit 回到 FortiGate；telnet 到自己不行', async ({ page }) => {
  await boot(page);
  await open(page, 'l76');
  await page.evaluate(() => { const app = window.linkup; app.level.solve(app.state); app.changed(); app.settleNow(); });
  await pick(page, 'hq', 'CLI');
  const prompt = page.locator('#panel .term-line .prompt'), input = page.locator('#panel .term-input');
  await typeCmd(page, 'execute ssh admin@10.1.0.2');
  await expect(out(page)).toContainText("Warning: Permanently added '10.1.0.2' (RSA) to the list of known hosts.");
  await expect(prompt).toHaveText("admin@10.1.0.2's password:");
  await expect(input).toHaveAttribute('type', 'password');
  await typeCmd(page, 'admin');
  await expect(prompt).toHaveText('HQ-Core#');
  await expect(input).toHaveAttribute('type', 'text');
  await typeCmd(page, 'show users');
  await expect(out(page)).toContainText('HQ-Core# show users');
  await expect(out(page)).toContainText(/vty 0 +admin/);
  await expect(page.locator('#console')).not.toContainText('# admin');
  await typeCmd(page, 'exit');
  await expect(out(page)).toContainText('Connection to 10.1.0.2 closed.');
  await expect(prompt).toHaveText('HQ-FW #');
  await typeCmd(page, 'execute telnet 10.1.0.1');
  await expect(out(page)).toContainText('Telnet to local telnet server is not allowed');
  expect(await scan(page, '#panel', 'FortiGate・CLI（execute ssh）')).toEqual([]);
});

test('網際網路上的公開 FTP 伺服器：ftp -a 用 anonymous 登入、cd 進去先印 .message、抓回來保留伺服器上的時間、只能下載、/upload 列不出來', async ({ page }) => {
  await boot(page);
  await open(page, 'l04');
  await pick(page, 'pc-1', '終端機');
  const prompt = page.locator('#panel .term-line');
  await typeCmd(page, 'ftp -a ftp.example.org');
  await expect(out(page)).toContainText('Connected to ftp.example.org.');
  await expect(out(page)).toContainText('331 Please specify the password.');
  await expect(out(page)).toContainText('230 Login successful.');
  await expect(out(page)).toContainText('看到的 / 其實是伺服器上的 /srv/ftp');
  await expect(prompt).toContainText('ftp>');
  await typeCmd(page, 'ls');
  await expect(out(page)).toContainText(/-rw-r--r-- +1 ftp +ftp +587 Mar 18 {2}2025 README/);
  await expect(out(page)).toContainText(/drwx-wx-wx +2 ftp +ftp +4096 Jun 20 {2}2023 upload/);
  await typeCmd(page, 'cd pub/test');
  await expect(out(page)).toContainText('250-The sizes are exact: 1MB.bin is 1048576 bytes');
  await expect(out(page)).toContainText('250 Directory successfully changed.');
  await typeCmd(page, 'get 1MB.bin');
  await expect(out(page)).toContainText('150 Opening BINARY mode data connection for 1MB.bin (1048576 bytes).');
  await expect(out(page)).toContainText('1048576 bytes received in');
  await typeCmd(page, 'delete MD5SUMS');
  await expect(out(page)).toContainText('550 Permission denied.');
  await typeCmd(page, 'ls /upload');
  await expect(out(page)).toContainText('226 Transfer done (but failed to open directory).');
  await typeCmd(page, 'bye');
  await expect(out(page)).toContainText('221 Goodbye.');
  await typeCmd(page, 'ls -l 1MB.bin');
  await expect(out(page)).toContainText(/1048576 Nov {2}2 {2}2024 1MB\.bin/);
  expect(await scan(page, '#panel', '主機・終端機（公開的 FTP 伺服器）')).toEqual([]);
});

test('ftp 直接抓檔：ftp ftp://主機/路徑 一段一段 CWD、抓完 221 回到 shell；-o - 印在螢幕上；帳號沒有密碼會問 Password:；網址最後是 / 停在 ftp>', async ({ page }) => {
  await boot(page);
  await open(page, 'l04');
  await pick(page, 'pc-1', '終端機');
  const prompt = page.locator('#panel .term-line');
  await typeCmd(page, 'ftp ftp://ftp.example.org/pub/test/1MB.bin');
  await expect(out(page)).toContainText('200 Switching to Binary mode.');
  await expect(out(page)).toContainText('250-The sizes are exact: 1MB.bin is 1048576 bytes');
  await expect(out(page)).toContainText('local: 1MB.bin remote: 1MB.bin');
  await expect(out(page)).toContainText('1048576 bytes received in');
  await expect(out(page)).toContainText('221 Goodbye.');
  await expect(prompt).toContainText('user@pc-1:~$');
  await typeCmd(page, 'ftp -o - ftp.example.org:/pub/test/MD5SUMS');
  await expect(out(page)).toContainText('local: - remote: MD5SUMS');
  await expect(out(page)).toContainText(/[0-9a-f]{32} {2}1MB\.bin/);
  await typeCmd(page, 'ftp ftp://ftp.example.org//README');
  await expect(out(page)).toContainText('550 Failed to change directory.');
  await expect(out(page)).toContainText('chdir("") 失敗');
  await typeCmd(page, 'ftp ftp://anonymous@ftp.example.org/README');
  await expect(prompt).toContainText('Password:');
  await typeCmd(page, 'me@example.com');
  await expect(out(page)).toContainText('587 bytes received in');
  await typeCmd(page, 'ftp ftp://ftp.example.org/pub/');
  await expect(prompt).toContainText('ftp>');
  await typeCmd(page, 'pwd');
  await expect(out(page)).toContainText('Remote directory: /pub');
  await typeCmd(page, 'bye');
  await expect(prompt).toContainText('user@pc-1:~$');
  await typeCmd(page, 'ls -l 1MB.bin README');
  await expect(out(page)).toContainText(/1048576 Nov {2}2 {2}2024 1MB\.bin/);
  await expect(out(page)).toContainText(/587 Mar 18 {2}2025 README/);
  expect(await scan(page, '#panel', '主機・終端機（ftp 直接抓檔）')).toEqual([]);
});

test('curl ftp:// 與 wget ftp://：curl 沒寫帳號是 anonymous、-O 存檔印進度表、-v 看每一句、錯誤碼；wget 的 ==> 那一串、同名存成 .1、目錄做成 index.html', async ({ page }) => {
  await boot(page);
  await open(page, 'l04');
  await pick(page, 'pc-1', '終端機');
  await typeCmd(page, 'curl ftp://ftp.example.org/README');
  await expect(out(page)).toContainText('Welcome to ftp.example.org');
  await typeCmd(page, 'curl -v -O ftp://ftp.example.org/pub/test/1MB.bin');
  await expect(out(page)).toContainText('> PASS ftp@example.com');
  await expect(out(page)).toContainText("* Entry path is '/'");
  await expect(out(page)).toContainText('> CWD test');
  await expect(out(page)).toContainText('< 150 Opening BINARY mode data connection for 1MB.bin (1048576 bytes).');
  await expect(out(page)).toContainText('100 1024k  100 1024k    0     0  50.0M      0 --:--:-- --:--:-- --:--:-- 50.0M');
  await typeCmd(page, 'curl ftp://ftp.example.org/pub/test/10MB.bin');
  await expect(out(page)).toContainText('Warning: Binary output can mess up your terminal.');
  await typeCmd(page, 'curl ftp://ftp.example.org/pub/nope.bin');
  await expect(out(page)).toContainText('curl: (78) RETR response: 550');
  await typeCmd(page, 'curl -T 1MB.bin ftp://ftp.example.org/');
  await expect(out(page)).toContainText('curl: (25) Failed FTP upload: 553');
  await typeCmd(page, 'wget ftp://ftp.example.org/pub/test/1MB.bin');
  await expect(out(page)).toContainText("=> ‘1MB.bin.1’");
  await expect(out(page)).toContainText('Connecting to ftp.example.org (ftp.example.org)|93.184.215.21|:21... connected.');
  await expect(out(page)).toContainText('==> TYPE I ... done.  ==> CWD (1) /pub/test ... done.');
  await expect(out(page)).toContainText('==> PASV ... done.    ==> RETR 1MB.bin ... done.');
  await expect(out(page)).toContainText('Length: 1048576 (1.0M) (unauthoritative)');
  await expect(out(page)).toContainText("- ‘1MB.bin.1’ saved [1048576]");
  await typeCmd(page, 'wget ftp://ftp.example.org/');
  await expect(out(page)).toContainText("Removed ‘.listing’.");
  await expect(out(page)).toContainText("Wrote HTML-ized index to ‘index.html’");
  await typeCmd(page, 'cat index.html');
  await expect(out(page)).toContainText('<a href="ftp://ftp.example.org:21/pub/">pub/</a>');
  await typeCmd(page, 'ls');
  await expect(out(page)).toContainText('1MB.bin.1');
  expect(await scan(page, '#panel', '主機・終端機（curl / wget 的 ftp://）')).toEqual([]);
});

test('名稱有 IPv6 與 IPv4 兩個位址：ftp、wget、curl、ssh 先試 IPv6，連不上就換 IPv4（getaddrinfo 的順序）', async ({ page }) => {
  await boot(page);
  await open(page, 'l118');
  await pick(page, 'pc1', '終端機');
  // PC 有全域的 IPv6 位址：AAAA 排在前面，IPv6 連得上就用 IPv6
  await typeCmd(page, 'ftp -a ftp.example.org');
  await expect(out(page)).toContainText('Trying [2606:2800:220:1::21]:21 ...');
  await expect(out(page)).toContainText('230 Login successful.');
  await typeCmd(page, 'bye');
  // R1 擋掉 IPv6 的 FTP（ACL 預設回 ICMPv6 administratively prohibited）
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'configure terminal', 'ipv6 access-list NOFTP6', 'deny tcp any any eq 21', 'permit ipv6 any any', 'exit',
    'interface GigabitEthernet0/0/0', 'ipv6 traffic-filter NOFTP6 out', 'end');
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'ftp -a ftp.example.org');
  await expect(out(page)).toContainText("ftp: Can't connect to `2606:2800:220:1::21:21': Permission denied");
  await expect(out(page)).toContainText('ftp 接著試下一個位址 —— 這台有全域的 IPv6 位址，getaddrinfo 把 IPv6 排在 IPv4 前面');
  await expect(out(page)).toContainText('Trying 93.184.215.21:21 ...');
  await expect(out(page)).toContainText('230 Login successful.');
  await typeCmd(page, 'bye', 'clear', 'wget ftp://ftp.example.org/README');
  await expect(out(page)).toContainText('Resolving ftp.example.org (ftp.example.org)... 2606:2800:220:1::21, 93.184.215.21');
  await expect(out(page)).toContainText('Connecting to ftp.example.org (ftp.example.org)|2606:2800:220:1::21|:21... failed: Permission denied.');
  await expect(out(page)).toContainText('Connecting to ftp.example.org (ftp.example.org)|93.184.215.21|:21... connected.');
  await expect(out(page)).toContainText("- ‘README’ saved [587]");
  await typeCmd(page, 'clear', 'curl -v -s -o r2 ftp://ftp.example.org/README');
  await expect(out(page)).toContainText('*   Trying [2606:2800:220:1::21]:21...');
  await expect(out(page)).toContainText('* connect to 2606:2800:220:1::21 port 21 from 2001:db8:');
  await expect(out(page)).toContainText('* Connected to ftp.example.org (93.184.215.21) port 21');
  // ssh：連不上的位址只有 -v 才看得到；全部都連不上的話，錯誤寫的是名稱
  await typeCmd(page, 'clear', 'ssh -v admin@ftp.example.org');
  await expect(out(page)).toContainText('debug1: Connecting to ftp.example.org [2606:2800:220:1::21] port 22.');
  await expect(out(page)).toContainText('debug1: connect to address 93.184.215.21 port 22: Connection refused');
  await expect(out(page)).toContainText('ssh: connect to host ftp.example.org port 22: Connection refused');
  await typeCmd(page, 'clear', 'ssh -6 admin@93.184.215.21');
  await expect(out(page)).toContainText('ssh: Could not resolve hostname 93.184.215.21: Address family for hostname not supported');
  expect(await scan(page, '#panel', '主機・終端機（名稱有好幾個位址）')).toEqual([]);
});

test('nc 一個位址一個位址試；curl -u 只寫帳號會問 Enter host password（不顯示、Ctrl+C 中斷）', async ({ page }) => {
  await boot(page);
  await open(page, 'l118');
  await pick(page, 'r1', 'CLI');
  await typeCmd(page, 'configure terminal', 'ipv6 access-list NOFTP6', 'deny tcp any any eq 21', 'permit ipv6 any any', 'exit',
    'interface GigabitEthernet0/0/0', 'ipv6 traffic-filter NOFTP6 out', 'end');
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'nc -zv ftp.example.org 21');
  await expect(out(page)).toContainText('nc: connect to ftp.example.org (2606:2800:220:1::21) port 21 (tcp) failed: Permission denied');
  await expect(out(page)).toContainText('Connection to ftp.example.org (93.184.215.21) 21 port [tcp/ftp] succeeded!');
  await typeCmd(page, 'clear', 'nc -zv6 ftp.example.org 21');
  await expect(out(page)).toContainText('nc: connect to ftp.example.org (2606:2800:220:1::21) port 21 (tcp) failed: Permission denied');
  await expect(out(page)).not.toContainText('93.184.215.21');
  // curl -u bob：先問密碼（輸入框是密碼欄），問完才連線
  const input = page.locator('#panel .term-input');
  await typeCmd(page, 'clear', 'curl -u bob ftp://ftp.example.org/README');
  await expect(page.locator('#panel .prompt')).toHaveText("Enter host password for user 'bob':");
  await expect(input).toHaveAttribute('type', 'password');
  await typeCmd(page, 'not-shown-pw');
  await expect(out(page)).toContainText('curl: (67) Access denied: 530');
  await expect(out(page)).not.toContainText('not-shown-pw');
  await expect(input).toHaveAttribute('type', 'text');
  await typeCmd(page, 'clear', 'curl -u bob ftp://ftp.example.org/README');
  await expect(page.locator('#panel .prompt')).toHaveText("Enter host password for user 'bob':");
  await input.press('Control+c');
  await expect(out(page)).toContainText("Enter host password for user 'bob':^C");
  await expect(page.locator('#panel .prompt')).toHaveText('user@pc:~$');
  expect(await scan(page, '#panel', '主機・終端機（nc 與 curl -u 的密碼）')).toEqual([]);
});

test('net.ipv4.tcp_syn_retries：sudo sysctl -w 改成 2 之後，卡住的連線第 1、3 秒重送、第 7 秒就放棄', async ({ page }) => {
  await boot(page);
  await open(page, 'l176');
  await pick(page, 'pc', '終端機');
  await typeCmd(page, 'sysctl net.ipv4.tcp_syn_retries');
  await expect(out(page)).toContainText('net.ipv4.tcp_syn_retries = 6');
  await typeCmd(page, 'sudo sysctl -w net.ipv4.tcp_syn_retries=200');
  await expect(out(page)).toContainText('sysctl: setting key "net.ipv4.tcp_syn_retries": Invalid argument');
  await typeCmd(page, 'sudo sysctl -w net.ipv4.tcp_syn_retries=2');
  await expect(out(page)).toContainText('net.ipv4.tcp_syn_retries = 2');
  await expect(out(page)).toContainText('第 1、3 秒重送，第 7 秒放棄（Connection timed out）');
  await typeCmd(page, 'clear', 'nc -zv 10.2.2.80 3389');
  await expect(out(page)).toContainText('Linux 會在第 1、3 秒重送 SYN（封包擷取看得到；net.ipv4.tcp_syn_retries = 2），到第 7 秒才放棄');
  await tick(page, 7);
  await expect(out(page)).toContainText('nc: connect to 10.2.2.80 port 3389 (tcp) failed: Connection timed out');
  await expect(out(page)).toContainText('等了 7 秒，SYN 重送了 2 次都沒有回答：核心放棄了（ETIMEDOUT；net.ipv4.tcp_syn_retries = 2）');
  await typeCmd(page, 'cat /proc/sys/net/ipv4/tcp_syn_retries');
  await expect(page.locator('#panel .term-out > *').last()).toHaveText('2');
  expect(await scan(page, '#panel', '主機・終端機（tcp_syn_retries）')).toEqual([]);
});

test('ssh 帳號@設備 <指令>：登入之後只執行這一條、印出結果就回到本機；引號裡的 | 在設備上過濾，沒加引號是本機的管線；-t、-v', async ({ page }) => {
  await boot(page);
  await open(page, 'l116');
  await pick(page, 'ops', '終端機');
  const prompt = page.locator('#panel .prompt');
  await typeCmd(page, 'ssh vendor@10.1.99.11 "show running-config | include aaa new"');
  if (await page.locator('#panel .prompt', { hasText: 'yes/no' }).count()) await typeCmd(page, 'yes');
  await typeCmd(page, 'V3nd0r#Read');
  await expect(out(page)).toContainText('aaa new-model');
  await expect(prompt).toHaveText('user@netops:~$');
  await expect(out(page)).not.toContainText('SW-1#');
  // 沒加引號：| 後面是本機的程式
  await typeCmd(page, 'clear', 'ssh vendor@10.1.99.11 show version | include uptime');
  await expect(out(page)).toContainText('include: command not found');
  await expect(out(page)).toContainText('整條指令加引號：ssh vendor@10.1.99.11 "show version | include uptime"');
  await typeCmd(page, 'V3nd0r#Read');
  await expect(prompt).toHaveText('user@netops:~$');
  // -t 要了終端機：結束時印 Connection to … closed.；-v 印 Sending command；選項寫在主機後面也可以
  await typeCmd(page, 'clear', 'ssh -t -v 10.1.99.11 -l vendor show ip interface brief', 'V3nd0r#Read');
  await expect(out(page)).toContainText('debug1: Sending command: show ip interface brief');
  await expect(out(page)).toContainText('Vlan99                  10.1.99.11      YES manual up');
  await expect(out(page)).toContainText('Connection to 10.1.99.11 closed.');
  // TACACS+ 的指令授權照樣管
  await typeCmd(page, 'clear', 'ssh vendor@10.1.99.11 configure terminal', 'V3nd0r#Read');
  await expect(out(page)).toContainText('Command authorization failed.');
  await expect(prompt).toHaveText('user@netops:~$');
  expect(await scan(page, '#panel', '主機・終端機（ssh 帶著指令）')).toEqual([]);
});

test('ssh 帳號@設備 "show running-config" > 檔名：輸出存進本機的檔案（>> 接在後面）；bash 先開檔案，開不了 ssh 就不跑', async ({ page }) => {
  await boot(page);
  await open(page, 'l116');
  await pick(page, 'ops', '終端機');
  await typeCmd(page, 'ssh vendor@10.1.99.11 "show running-config" > sw1.cfg');
  if (await page.locator('#panel .prompt', { hasText: 'yes/no' }).count()) await typeCmd(page, 'yes');
  await typeCmd(page, 'V3nd0r#Read');
  await expect(out(page)).toContainText('輸出存進了本機的 sw1.cfg');
  await expect(out(page)).not.toContainText('hostname SW-1');
  await typeCmd(page, 'clear', 'head -4 sw1.cfg');
  await expect(page.locator('#panel .term-out > *').last()).toHaveText('hostname SW-1');
  expect(await page.evaluate(() => window.linkup.state.devices.ops.home['sw1.cfg'].kind)).toBe('config');
  await typeCmd(page, 'ssh vendor@10.1.99.11 show clock >> sw1.cfg', 'V3nd0r#Read', 'clear', 'tail -2 sw1.cfg');
  await expect(page.locator('#panel .term-out > *').nth(1)).toHaveText('end');
  await expect(page.locator('#panel .term-out > *').last()).toContainText('UTC');
  await typeCmd(page, 'clear', 'ssh vendor@10.1.99.11 show clock > /etc/clock.txt', 'ssh vendor@10.1.99.11 show clock > Documents', 'ssh vendor@10.1.99.11 show clock >');
  await expect(out(page)).toContainText('bash: /etc/clock.txt: Permission denied');
  await expect(out(page)).toContainText('bash: Documents: Is a directory');
  await expect(out(page)).toContainText("bash: syntax error near unexpected token `newline'");
  await expect(out(page)).not.toContainText('password:');
  expect(await scan(page, '#panel', '主機・終端機（ssh 的輸出存成檔案）')).toEqual([]);
});

test('iperf3 3.16：IPv6 位址與名稱、每秒一行（Retr、Cwnd）、sender / receiver、iperf Done.；名稱只連第一個位址；-R、-p、-t 的錯誤', async ({ page }) => {
  await boot(page);
  await open(page, 'l118');
  await pick(page, 'pc1', '終端機');
  const v6 = await page.evaluate(() => {
    const d = window.linkup.state.devices.pc2, a = d.ifaces.flatMap((i) => ((i.rt && i.rt.v6 && i.rt.v6.addrs) || []))[0];
    // 不壓縮的寫法（每段去掉前面的 0）：iperf3 的 Connecting to host 印的是打的字
    return a.ip.toString(16).padStart(32, '0').match(/.{4}/g).map((x) => x.replace(/^0+(?=.)/, '')).join(':');
  });
  await typeCmd(page, `iperf3 -c ${v6} -t 3`);
  await expect(out(page)).toContainText(`Connecting to host ${v6}, port 5201`, { timeout: 20000 });
  await expect(out(page)).toContainText('[ ID] Interval           Transfer     Bitrate         Retr  Cwnd');
  await expect(out(page)).toContainText(/\[  5\]   2\.00-3\.00   sec   11\d MBytes   9\d\d Mbits\/sec    0    \d+ KBytes/);
  await expect(out(page)).toContainText('- - - - - - - - - - - - - - - - - - - - - - - - -');
  await expect(out(page)).toContainText(/0\.00-3\.00   sec   3\d\d MBytes   9\d\d Mbits\/sec    0             sender/);
  await expect(out(page)).toContainText(/0\.00-3\.0\d   sec   3\d\d MBytes   9\d\d Mbits\/sec                  receiver/);
  await expect(page.locator('#panel .term-out > *', { hasText: 'iperf Done.' })).toHaveCount(1);
  // 名稱有 IPv6 與 IPv4：iperf3 只連第一個位址（IPv6），失敗了不換
  await typeCmd(page, 'clear', 'iperf3 -c ftp.example.org');
  await expect(out(page)).toContainText('firewall issue, etc.: Connection refused');
  await expect(out(page)).toContainText('iperf3 只連 getaddrinfo 給的第一個位址（2606:2800:220:1::21）');
  // -R：這台收，每秒那幾行沒有 Retr / Cwnd
  await typeCmd(page, 'clear', 'iperf3 -c 192.168.2.31 -R -t 2');
  await expect(out(page)).toContainText('Reverse mode, remote host 192.168.2.31 is sending', { timeout: 20000 });
  await expect(page.locator('#panel .term-out > *', { hasText: /^\[ ID\] Interval           Transfer     Bitrate$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'iperf3 -c 192.168.2.31 -p 5202', 'iperf3 -c 192.168.2.31 -t 100000', 'iperf3 192.168.2.31');
  await expect(out(page)).toContainText('-p 5202 那裡沒有伺服器');
  await expect(out(page)).toContainText('iperf3: parameter error - test duration too long (maximum = 86400 seconds)');
  await expect(out(page)).toContainText('iperf3: parameter error - must either be a client (-c) or server (-s)');
  expect(await scan(page, '#panel', '主機・終端機（iperf3 的報表）')).toEqual([]);
});

test('ssh-copy-id 走 IPv6、名稱查不到是 gai 的文字、-o AddressFamily=inet 配 IPv6 位址是 Address family for hostname not supported；ssh 也認得 AddressFamily', async ({ page }) => {
  await boot(page);
  await open(page, 'l34');
  await page.evaluate(() => {
    const app = window.linkup, d = app.state.devices.srv;
    d.services = [...(d.services || []), { proto: 'tcp', port: 22, name: 'SCP / SFTP 伺服器' }];
    d.files = { 'a.cfg': { size: 1200, md5: 'abc', kind: 'config', lines: ['hostname A'], t: 0 } };
    d.ftpUsers = [{ user: 'u', pass: 'p' }];
    app.changed();
  });
  await pick(page, 'pc-b', '終端機');
  const prompt = page.locator('#panel .term-line');
  await typeCmd(page, 'ssh-keygen', '', '', '');
  await expect(out(page)).toContainText('Your public key has been saved in /home/user/.ssh/id_ed25519.pub');
  await typeCmd(page, 'clear', 'ssh-copy-id -o AddressFamily=inet u@2001:db8:a::10', 'ssh-copy-id u@nosuch.example.net');
  await expect(out(page)).toContainText('/usr/bin/ssh-copy-id: ERROR: ssh: Could not resolve hostname 2001:db8:a::10: Address family for hostname not supported');
  // PC-B 只有 IPv6、沒有 DNS 伺服器：EAI_AGAIN，說明 RDNSS / DHCPv6
  await expect(out(page)).toContainText('/usr/bin/ssh-copy-id: ERROR: ssh: Could not resolve hostname nosuch.example.net: Temporary failure in name resolution');
  await expect(out(page)).toContainText('DNS 伺服器要由 RA 的 RDNSS 選項或 DHCPv6 給');
  await typeCmd(page, 'clear', 'ssh-copy-id u@2001:db8:a::10');
  await expect(prompt).toContainText('(yes/no/[fingerprint])?');
  await typeCmd(page, 'yes');
  await expect(out(page)).toContainText("u@2001:db8:a::10's password:");
  await typeCmd(page, 'p');
  await expect(out(page)).toContainText('Number of key(s) added: 1');
  // 裝好之後 scp 走 IPv6 也不用密碼
  await typeCmd(page, 'clear', 'scp u@[2001:db8:a::10]:a.cfg .');
  await expect(out(page)).toContainText(/100% +1200/);
  await expect(out(page)).not.toContainText('password:');
  await typeCmd(page, 'clear', 'ssh -o AddressFamily=inet6 u@10.0.0.10');
  await expect(out(page)).toContainText('ssh: Could not resolve hostname 10.0.0.10: Address family for hostname not supported');
  expect(await scan(page, '#panel', 'PC・終端機（ssh-copy-id 走 IPv6）')).toEqual([]);
});

test('bash 的管線與重新導向：ip addr | grep inet | wc -l、> 檔名、2>/dev/null、traceroute 的標頭在 stderr；ping 接 tail 等到結束、接 head 收夠就停、Ctrl+C 中斷整條管線；echo、history', async ({ page }) => {
  await boot(page);
  await open(page, 'l35');
  await pick(page, 'pc1', '終端機');
  const lines = page.locator('#panel .term-out > *');
  await typeCmd(page, 'clear', "ip -4 addr show | grep inet | awk '{print $2}'");
  await expect(lines.nth(1)).toHaveText('127.0.0.1/8');
  await expect(lines.nth(2)).toHaveText('10.1.0.50/24');
  await typeCmd(page, 'clear', 'ip route | wc -l');
  await expect(lines.nth(1)).toHaveText('2');
  // > 檔名：輸出不上畫面，存進家目錄；ls 接在管線的時候一行一個
  await typeCmd(page, 'clear', 'ip addr > ip.txt', 'ls | grep txt', 'grep -n "inet " ip.txt');
  await expect(out(page)).toContainText('ip.txt');
  await expect(out(page)).toContainText('9:    inet 10.1.0.50/24 brd 10.1.0.255 scope global eth0');
  // traceroute 的標頭寫到 stderr：grep 過濾不掉；2>/dev/null 丟掉；行尾遊戲標的設備名稱不進管線
  await typeCmd(page, 'clear', 'traceroute -n 10.2.0.50 | grep " 3 "');
  await expect(lines.nth(1)).toHaveText('traceroute to 10.2.0.50 (10.2.0.50), 30 hops max, 60 byte packets');
  await expect(lines.nth(2)).toHaveText(/^ 3 {2}10\.2\.0\.50 {2}[\d.]+ ms {2}[\d.]+ ms {2}[\d.]+ ms$/);
  await typeCmd(page, 'clear', 'traceroute -n 10.2.0.50 2>/dev/null | wc -l');
  await expect(lines.nth(1)).toHaveText('3');
  // ping -c 3 | tail -1：tail 要讀到結尾，ping 結束才印統計那一行
  await typeCmd(page, 'clear', 'ping -c 3 10.2.0.50 | tail -1');
  await expect(lines).toHaveCount(1);
  await tick(page, 3);
  await expect(lines.nth(1)).toHaveText(/^rtt min\/avg\/max\/mdev = /);
  // head -3 收夠了就結束：ping 收到 SIGPIPE，沒有統計
  await typeCmd(page, 'clear', 'ping 10.2.0.50 | head -3');
  await tick(page, 4);
  await expect(page.locator('#panel .term-out > *', { hasText: /icmp_seq=2 / })).toHaveCount(1);
  await expect(page.locator('#panel .term-out > *', { hasText: /icmp_seq=3 / })).toHaveCount(0);
  await expect(out(page)).toContainText('SIGPIPE');
  await expect(out(page)).not.toContainText('packets transmitted');
  expect(await page.evaluate(() => !!(window.linkup.jobs || {}).pc1)).toBe(false);
  // Ctrl+C 中斷整條管線：sort 還沒讀到結尾，什麼都沒印
  await typeCmd(page, 'clear', 'ping 10.2.0.50 | sort');
  await tick(page, 2);
  await page.locator('#panel .term-input').press('Control+c');
  await expect(out(page)).toContainText('sort 要讀到結尾才會輸出');
  await expect(out(page)).not.toContainText('icmp_seq');
  // echo 與變數、>>、history | grep；bash 的錯誤
  await typeCmd(page, 'clear', 'echo "hi $USER" > note.txt', 'echo again >> note.txt', 'cat note.txt');
  await expect(out(page)).toContainText('hi user');
  await expect(lines.last()).toHaveText('again');
  await typeCmd(page, 'clear', 'history | grep note');
  await expect(out(page)).toContainText(/ {2}echo "hi \$USER" > note\.txt/);
  await typeCmd(page, 'clear', 'ip addr | include inet', 'ip addr > /etc/x', 'ip route >', 'grep inet');
  await expect(out(page)).toContainText('include: command not found');
  await expect(out(page)).toContainText('bash: /etc/x: Permission denied');
  await expect(out(page)).toContainText("bash: syntax error near unexpected token `newline'");
  await expect(out(page)).toContainText('它讀的是「標準輸入」');
  expect(await scan(page, '#panel', '主機・終端機（管線與重新導向）')).toEqual([]);
});

test('ssh 的輸出接本機的 grep / wc：沒加引號的 | 在這台電腦上過濾整份輸出；密碼錯到連線切斷，wc -l 讀到的是空的（印 0）', async ({ page }) => {
  await boot(page);
  await open(page, 'l116');
  await pick(page, 'ops', '終端機');
  await typeCmd(page, 'ssh vendor@10.1.99.11 show running-config | grep hostname');
  if (await page.locator('#panel .prompt', { hasText: 'yes/no' }).count()) await typeCmd(page, 'yes');
  await typeCmd(page, 'V3nd0r#Read');
  await expect(out(page)).toContainText('grep 在這台電腦上執行，過濾的是 ssh 帶回來的整份輸出');
  await expect(page.locator('#panel .term-out > *', { hasText: /^hostname SW-1$/ })).toHaveCount(1);
  await expect(out(page)).not.toContainText('interface Vlan99');
  await typeCmd(page, 'clear', 'ssh vendor@10.1.99.11 show ip interface brief | wc -l', 'nope1', 'nope2', 'nope3');
  await expect(out(page)).toContainText('Permission denied (publickey,keyboard-interactive,password).');
  await expect(page.locator('#panel .term-out > *').last()).toHaveText('0');
  await expect(page.locator('#panel .prompt')).toHaveText('user@netops:~$');
});

test('known_hosts 記的是打的名稱（小寫）：同一台用名稱和用 IP 連是兩筆，第二次列出 other names；ssh 問 yes/no、密碼的時候 Ctrl+C 直接結束', async ({ page }) => {
  await boot(page);
  await open(page, 'l116');
  // 這一關沒有 DNS：讓 Core 回答 sw1.corp.lan
  await page.evaluate(() => {
    const app = window.linkup, s = app.state, core = s.devices.core;
    core.dnsZone = { records: [{ name: 'sw1.corp.lan', type: 'A', value: '10.1.99.11', ttl: 300 }] };
    (core.services ||= []).push({ proto: 'udp', port: 53, name: 'DNS' });
    s.devices.ops.ifaces[0].dns = '10.1.98.1';
    app.changed(); app.settleNow();
  });
  await pick(page, 'ops', '終端機');
  const input = page.locator('#panel .term-input'), prompt = page.locator('#panel .prompt');
  await typeCmd(page, 'ssh vendor@SW1.corp.lan');
  await expect(out(page)).toContainText("The authenticity of host 'sw1.corp.lan (10.1.99.11)' can't be established.");
  await expect(out(page)).toContainText('This key is not known by any other names.');
  await typeCmd(page, 'yes');
  await expect(out(page)).toContainText("Warning: Permanently added 'sw1.corp.lan' (RSA) to the list of known hosts.");
  await expect(out(page)).toContainText("vendor@sw1.corp.lan's password:");
  // 問密碼的時候 Ctrl+C：本機的 ssh 收到 SIGINT 就結束，回到 bash
  await input.press('Control+c');
  await expect(prompt).toHaveText('user@netops:~$');
  // 用 IP 連：known_hosts 裡沒有 10.1.99.11（CheckHostIP 預設是 no），再問一次，並列出同一把金鑰記過的名稱
  await typeCmd(page, 'clear', 'ssh vendor@10.1.99.11');
  await expect(out(page)).toContainText("The authenticity of host '10.1.99.11 (10.1.99.11)' can't be established.");
  await expect(out(page)).toContainText('This host key is known by the following other names/addresses:');
  await expect(out(page)).toContainText('~/.ssh/known_hosts:1: [hashed name]');
  await input.fill('ye');
  await input.press('Control+c');
  await expect(out(page)).toContainText('(yes/no/[fingerprint])? ye^C');
  await expect(prompt).toHaveText('user@netops:~$');
  // ssh-keygen 照打的名稱找：-F 印那一行（雜湊過的），-l 印指紋；-R 用 IP 找不到，提示是用哪個名稱記的
  await typeCmd(page, 'clear', 'ssh-keygen -F sw1.corp.lan', 'ssh-keygen -l -F sw1.corp.lan');
  await expect(out(page)).toContainText('# Host sw1.corp.lan found: line 1');
  await expect(page.locator('#panel .term-out > *', { hasText: /^\|1\|[^ ]+ ssh-rsa / })).toHaveCount(1);
  await expect(out(page)).toContainText(/sw1[.]corp[.]lan RSA SHA256:/);
  await typeCmd(page, 'clear', 'ssh-keygen -R 10.1.99.11');
  await expect(out(page)).toContainText('Host 10.1.99.11 not found in /home/user/.ssh/known_hosts');
  await expect(out(page)).toContainText('要刪就 ssh-keygen -R sw1.corp.lan');
  await typeCmd(page, 'clear', 'ssh-keygen -R sw1.corp.lan');
  await expect(out(page)).toContainText('/home/user/.ssh/known_hosts updated.');
  expect(await scan(page, '#panel', '主機・終端機（known_hosts 記名稱）')).toEqual([]);
});

test('bash 的指令串 ; && || 與 $?：看結束狀態決定做不做；後面還有指令就等 ping 跑完；Ctrl+C 停掉 ping 後面照做、停掉 curl 後面不做；curl -s 不印錯誤', async ({ page }) => {
  await boot(page);
  await open(page, 'l35');
  await pick(page, 'pc1', '終端機');
  // 模擬時鐘只照 tick 走：真的時間跑得慢的機器上，ping -c 2 可能在檢查「還沒做 echo」之前就自己跑完了
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out > *'), input = page.locator('#panel .term-input');
  await typeCmd(page, 'false; echo "rc=$?"', 'true && echo yes || echo no', 'false && echo yes || echo no', 'nosuchcmd; echo "st=$?"');
  await expect(lines.filter({ hasText: /^rc=1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^yes$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^no$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^st=127$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'grep zzz /etc/os-release || echo "grep rc=$?"', 'ip route | grep -q default && echo has-default', 'echo one;echo two&&echo three');
  await expect(lines.filter({ hasText: /^grep rc=1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^has-default$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^three$/ })).toHaveCount(1);
  // 語法錯誤：整行一個都不做
  await typeCmd(page, 'clear', 'echo a ;; echo b', 'ip route | ; echo x');
  await expect(out(page)).toContainText("bash: syntax error near unexpected token `;;'");
  await expect(out(page)).toContainText("bash: syntax error near unexpected token `;'");
  await expect(lines.filter({ hasText: /^(a|x)$/ })).toHaveCount(0);
  // 後面還有指令：等 ping 送完、印完統計才做
  await typeCmd(page, 'clear', 'ping -c 2 10.1.0.1 && echo "done: $?"');
  await expect(lines.filter({ hasText: /^done: 0$/ })).toHaveCount(0);
  await tick(page, 3);
  await expect(out(page)).toContainText('2 packets transmitted, 2 received');
  await expect(lines.last()).toHaveText('done: 0');
  // Ctrl+C：ping 自己接住、印完統計正常結束，後面的照做
  await typeCmd(page, 'clear', 'ping 10.1.0.1; echo "after: $?"');
  await tick(page, 2);
  await input.press('Control+c');
  await expect(out(page)).toContainText('ping statistics');
  await expect(lines.last()).toHaveText('after: 0');
  // ping -c 3 | grep -l：找到就結束，ping 收到 SIGPIPE
  await typeCmd(page, 'clear', 'ping -c 3 10.1.0.1 | grep -l ttl; echo "st=$?"');
  await tick(page, 3);
  await expect(lines.filter({ hasText: /^\(standard input\)$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^st=0$/ })).toHaveCount(1);
  await expect(out(page)).not.toContainText('ping statistics');
  expect(await scan(page, '#panel', '主機・終端機（指令串）')).toEqual([]);
});

test('curl 在指令串裡：Ctrl+C 停掉卡住的連線（130）後面都不做；curl -s 連錯誤訊息都不印、-sS 才印，結束狀態照樣是 6', async ({ page }) => {
  await boot(page);
  await open(page, 'l04');
  await pick(page, 'pc-1', '終端機');
  const lines = page.locator('#panel .term-out > *'), input = page.locator('#panel .term-input');
  await typeCmd(page, 'curl http://203.0.113.77 && echo ok; echo next');
  await expect(out(page)).toContainText('連線卡住了');
  await input.press('Control+c');
  await expect(out(page)).toContainText('^C');
  await typeCmd(page, 'echo "status=$?"');
  await expect(lines.last()).toHaveText('status=130');
  await expect(lines.filter({ hasText: /^(ok|next)$/ })).toHaveCount(0);
  await typeCmd(page, 'clear', 'curl -s http://nosuch.invalid || echo "rc=$?"');
  await expect(lines.last()).toHaveText('rc=6');
  await expect(lines.filter({ hasText: /^curl: \(6\)/ })).toHaveCount(0);
  await expect(out(page)).toContainText('-s 讓 curl 連錯誤訊息都不印');
  await typeCmd(page, 'clear', 'curl -sS http://nosuch.invalid; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^curl: \(6\) Could not resolve host: nosuch\.invalid$/ })).toHaveCount(1);
  await expect(lines.last()).toHaveText('rc=6');
});

test('curl 照 curl 8.5：預設只印網頁本身，-I 只要標頭、-o 存檔印進度表、-f 是 (22)、-w 印狀態碼；-L 跟著 301；Docker 的 Grafana 先轉到 /login', async ({ page }) => {
  await boot(page);
  await open(page, 'l04');
  await pick(page, 'pc-1', '終端機');
  const lines = page.locator('#panel .term-out > *');
  await typeCmd(page, 'curl http://www.example.com');
  await expect(lines.filter({ hasText: /^ {4}<title>Example Domain<\/title>$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^HTTP\/1\.1 / })).toHaveCount(0);
  await typeCmd(page, 'clear', 'curl -I http://www.example.com');
  await expect(lines.filter({ hasText: /^HTTP\/1\.1 200 OK$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Content-Length: 338$/ })).toHaveCount(1);
  await expect(out(page)).not.toContainText('Example Domain');
  // 存成檔案：stdout 不是終端機，stderr 印進度表；接在管線裡的也是
  await typeCmd(page, 'clear', 'curl -o page.html http://www.example.com && wc -l page.html');
  await expect(lines.filter({ hasText: /^ {2}% Total {4}% Received % Xferd/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^100 {3}338 {2}100 {3}338 {4}0 {5}0 / })).toHaveCount(1);
  await expect(lines.last()).toHaveText('15 page.html');
  await typeCmd(page, 'clear', 'curl http://www.example.com 2>/dev/null | grep -c Example');
  await expect(lines.last()).toHaveText('2');
  await expect(lines.filter({ hasText: /% Total/ })).toHaveCount(0);
  // 錯誤的狀態碼：curl 照樣印錯誤頁、結束狀態 0；-f 才是 (22)；-w 只印狀態碼
  await typeCmd(page, 'clear', 'curl -f http://www.example.com/nope; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^curl: \(22\) The requested URL returned error: 404$/ })).toHaveCount(1);
  await expect(lines.last()).toHaveText('rc=22');
  await typeCmd(page, 'clear', 'curl -s -o /dev/null -w "%{http_code} %{remote_ip}\\n" http://www.example.com/nope');
  await expect(lines.last()).toHaveText('404 93.184.216.34');
  await typeCmd(page, 'clear', 'curl -s -w "%{http_code}\\n" http://nosuch.invalid');
  await expect(lines.last()).toHaveText('000');
  await typeCmd(page, 'clear', 'curl -v -o /dev/null http://www.example.com');
  await expect(out(page)).toContainText('* Host www.example.com:80 was resolved.');
  await expect(lines.filter({ hasText: /^> GET \/ HTTP\/1\.1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^> User-Agent: curl\/8\.5\.0$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^< HTTP\/1\.1 200 OK$/ })).toHaveCount(1);
  await expect(out(page)).toContainText('* Connection #0 to host www.example.com left intact');
  // HTTP 轉 HTTPS：-I 看得到 Location，-IL 每一站的標頭都印
  await open(page, 'l74');
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'curl -kIL http://intranet.corp.local');
  await expect(lines.filter({ hasText: /^HTTP\/1\.1 301 Moved Permanently$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Location: https:\/\/intranet\.corp\.local\/$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^HTTP\/1\.1 200 OK$/ })).toHaveCount(1);
  // Docker：Grafana 還沒登入先 302 到 /login（相對的網址），-L 跟過去；MySQL 不講 HTTP
  await open(page, 'l73');
  await pick(page, 'dk', '終端機');
  await typeCmd(page, 'curl -sL -w "%{num_redirects} %{url_effective}\\n" localhost:3000 | tail -1');
  await expect(lines.filter({ hasText: /^1 http:\/\/localhost:3000\/login$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'docker run -d --name db2 -p 13306:3306 mysql', 'clear', 'curl localhost:13306; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^curl: \(1\) Received HTTP\/0\.9 when not allowed$/ })).toHaveCount(1);
  await expect(lines.last()).toHaveText('rc=1');
  expect(await scan(page, '#panel', 'Docker・curl')).toEqual([]);
});

test('wget http(s)://：Resolving、Connecting、200 OK、Length、saved；-qO- 的內容進管線；404 是 ERROR 結束狀態 8；轉址跟過去、憑證過期是 5；Grafana 的 /login 重複用同一條連線', async ({ page }) => {
  await boot(page);
  await open(page, 'l04');
  await pick(page, 'pc-1', '終端機');
  const lines = page.locator('#panel .term-out > *');
  await typeCmd(page, 'wget http://www.example.com');
  await expect(lines.filter({ hasText: /^--\d{4}-\d\d-\d\d \d\d:\d\d:\d\d-- {2}http:\/\/www\.example\.com\/$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Resolving www\.example\.com \(www\.example\.com\)\.\.\. 93\.184\.216\.34$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Connecting to www\.example\.com \(www\.example\.com\)\|93\.184\.216\.34\|:80\.\.\. connected\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^HTTP request sent, awaiting response\.\.\. 200 OK$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Length: 338 \[text\/html\]$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /- ‘index\.html’ saved \[338\/338\]$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'wget -qO- http://www.example.com | grep -c Example', 'wget -nv www.example.com && ls');
  await expect(lines.filter({ hasText: /^2$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /URL:http:\/\/www\.example\.com\/ \[338\/338\] -> "index\.html\.1" \[1\]$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'wget www.example.com/nope; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d ERROR 404: Not Found\.$/ })).toHaveCount(1);
  await expect(lines.last()).toHaveText('rc=8');
  await typeCmd(page, 'clear', 'wget --bogus; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^wget: unrecognized option '--bogus'$/ })).toHaveCount(1);
  await expect(lines.last()).toHaveText('rc=2');
  // 轉到 HTTPS：第二站不再 Resolving；憑證過期是 ERROR，結束狀態 5
  await open(page, 'l74', false);
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'wget http://intranet.corp.local; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^Location: https:\/\/intranet\.corp\.local\/ \[following\]$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Resolving / })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ERROR: cannot verify intranet\.corp\.local's certificate, issued by ‘CN=Corp Root CA’:$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ {2}Issued certificate has expired\.$/ })).toHaveCount(1);
  await expect(lines.last()).toHaveText('rc=5');
  // Docker：localhost 先試 ::1；Grafana 302 到 /login，同一台同一個埠重複用連線，存成 login
  await open(page, 'l73');
  await pick(page, 'dk', '終端機');
  await typeCmd(page, 'wget localhost:3000');
  await expect(lines.filter({ hasText: /^Connecting to localhost \(localhost\)\|::1\|:3000\.\.\. failed: Connection refused\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Reusing existing connection to localhost:3000\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Length: unspecified \[text\/html\]$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /- ‘login’ saved \[\d+\]$/ })).toHaveCount(1);
  expect(await scan(page, '#panel', 'Docker・wget')).toEqual([]);
});

test('wget 照實機再試：連線卡住先印 Connecting to 那一行，逾時 Retrying.、等 1 秒、(try: 2)，試滿了 Giving up.（4）；被拒絕不再試；sleep 照模擬時間數、Ctrl+C 是 130', async ({ page }) => {
  await boot(page);
  await open(page, 'l176');
  await pick(page, 'pc', '終端機');
  const lines = page.locator('#panel .term-out > *');
  const input = page.locator('#panel .term-input');
  // 3389 被 ACL 擋掉、又不回 ICMP：connect() 卡住，真的 wget 就停在這一行（中間的每一步都要看，先停住自己走的時鐘，只用 tick 前進）
  await page.evaluate(() => { window.linkup.paused = true; });
  await typeCmd(page, 'wget -t 2 --connect-timeout=2 http://10.2.2.80:3389/');
  await expect(lines.filter({ hasText: /^Connecting to 10\.2\.2\.80:3389\.\.\.\s*$/ })).toHaveCount(1);
  await expect(input).toHaveAttribute('placeholder', 'Ctrl+C 停止');
  await tick(page, 2);
  await expect(lines.filter({ hasText: /^Connecting to 10\.2\.2\.80:3389\.\.\. failed: Connection timed out\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Retrying\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /\(try: 2\)/ })).toHaveCount(0);
  await tick(page, 1); // 第 2 次之前等 1 秒
  await expect(lines.filter({ hasText: /^--\d{4}-\d\d-\d\d \d\d:\d\d:\d\d-- {2}\(try: 2\) {2}http:\/\/10\.2\.2\.80:3389\/$/ })).toHaveCount(1);
  await tick(page, 2);
  await expect(lines.filter({ hasText: /^Connecting to 10\.2\.2\.80:3389\.\.\. failed: Connection timed out\.$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: /^Giving up\.$/ })).toHaveCount(1);
  await page.evaluate(() => { window.linkup.paused = false; });
  await expect(input).toHaveAttribute('placeholder', 'ping 192.168.1.1');
  await typeCmd(page, 'echo "rc=$?"');
  await expect(lines.last()).toHaveText('rc=4');
  // 22 回 RST：被拒絕不再試（加 --retry-connrefused 才會）
  await typeCmd(page, 'clear', 'wget http://10.2.2.80:22/; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^Connecting to 10\.2\.2\.80:22\.\.\. failed: Connection refused\.$/ })).toHaveCount(1);
  await expect(lines.last()).toHaveText('rc=4');
  await expect(lines.filter({ hasText: /^Retrying\.$/ })).toHaveCount(0);
  // sleep：照模擬時間數，數完才做下一個
  await typeCmd(page, 'clear', 'sleep 5; echo done');
  await expect(input).toHaveAttribute('placeholder', 'Ctrl+C 停止');
  await tick(page, 5);
  await expect(lines.last()).toHaveText('done');
  await typeCmd(page, 'sleep 1x; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^sleep: invalid time interval ‘1x’$/ })).toHaveCount(1);
  await expect(lines.last()).toHaveText('rc=1');
  await typeCmd(page, 'clear', 'sleep inf');
  await expect(input).toHaveAttribute('placeholder', 'Ctrl+C 停止');
  await input.press('Control+c');
  await expect(lines.filter({ hasText: /^\^C$/ })).toHaveCount(1);
  await typeCmd(page, 'echo "rc=$?"');
  await expect(lines.last()).toHaveText('rc=130');
  expect(await scan(page, '#panel', 'wget 再試・sleep')).toEqual([]);
});

test('ping 問不到同一個網段的鄰居：ARP 每秒問一次、問三次，排隊的封包三秒後一起回報 Destination Host Unreachable；統計有 +N errors、pipe 4；-w 收到錯誤就結束', async ({ page }) => {
  await boot(page);
  await open(page, 'l04');
  await pick(page, 'pc-1', '終端機');
  const lines = page.locator('#panel .term-out > *');
  const input = page.locator('#panel .term-input');
  // 每一秒送出幾個、統計的 time 都要剛好：先停住自己走的時鐘，只用 tick 前進（機器忙的時候自己走的時鐘會多走一秒）
  await page.evaluate(() => { window.linkup.paused = true; });
  await typeCmd(page, 'ping -c 5 192.168.50.99');
  await expect(lines.filter({ hasText: '核心還在問 ARP（每秒問一次、問三次）' })).toHaveCount(1);
  await expect(lines.filter({ hasText: /Destination Host Unreachable$/ })).toHaveCount(0);
  await tick(page, 3);
  await expect(lines.filter({ hasText: /^From 192\.168\.50\.100 icmp_seq=[123] Destination Host Unreachable$/ })).toHaveCount(3);
  await expect(input).toHaveAttribute('placeholder', 'Ctrl+C 停止');
  await tick(page, 3);
  await expect(lines.filter({ hasText: /^From 192\.168\.50\.100 icmp_seq=[45] Destination Host Unreachable$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: /^5 packets transmitted, 0 received, \+5 errors, 100% packet loss, time 400\dms$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^pipe 4$/ })).toHaveCount(1);
  await expect(input).toHaveAttribute('placeholder', 'ping 192.168.1.1');
  // -w：有期限的 ping 收到錯誤就結束，不等到期限
  await typeCmd(page, 'clear', 'ping -w 10 192.168.50.99; echo "rc=$?"');
  await tick(page, 3);
  await expect(lines.filter({ hasText: /^4 packets transmitted, 0 received, \+3 errors, 100% packet loss, time 300\dms$/ })).toHaveCount(1);
  await expect(lines.last()).toHaveText('rc=1');
  expect(await scan(page, '#panel', 'ping・ARP 排隊')).toEqual([]);
});

test('connect() 問不到同一個網段的對方：SYN 在核心裡排隊等 ARP，3 秒後才是 No route to host（nc、curl 的 after 3xxx ms、wget 不再試）', async ({ page }) => {
  await boot(page);
  await open(page, 'l04');
  await pick(page, 'pc-1', '終端機');
  const lines = page.locator('#panel .term-out > *');
  const input = page.locator('#panel .term-input');
  await typeCmd(page, 'nc -zv 192.168.50.99 22');
  await expect(lines.filter({ hasText: '核心還在問 ARP（每秒問一次、問三次）：SYN 在核心裡排隊' })).toHaveCount(1);
  await expect(input).toHaveAttribute('placeholder', 'Ctrl+C 停止');
  await expect(lines.filter({ hasText: /No route to host$/ })).toHaveCount(0);
  await tick(page, 3);
  await expect(lines.filter({ hasText: /^nc: connect to 192\.168\.50\.99 port 22 \(tcp\) failed: No route to host$/ })).toHaveCount(1);
  await expect(input).toHaveAttribute('placeholder', 'ping 192.168.1.1');
  await typeCmd(page, 'clear', 'curl http://192.168.50.99/');
  await tick(page, 3);
  await expect(lines.filter({ hasText: /^curl: \(7\) Failed to connect to 192\.168\.50\.99 port 80 after 300\d ms: Couldn't connect to server$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'wget 192.168.50.99; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^Connecting to 192\.168\.50\.99:80\.\.\.\s*$/ })).toHaveCount(1);
  await tick(page, 3);
  await expect(lines.filter({ hasText: /^Connecting to 192\.168\.50\.99:80\.\.\. failed: No route to host\.$/ })).toHaveCount(1);
  await expect(lines.last()).toHaveText('rc=4');
  await expect(lines.filter({ hasText: /^Retrying\.$/ })).toHaveCount(0);
  expect(await scan(page, '#panel', 'connect()・ARP 排隊')).toEqual([]);
});

test('ip neigh 列出問不到的位址：還在問 ARP 是 INCOMPLETE，問了三次都沒有回答是 FAILED；flush all 一起清掉', async ({ page }) => {
  await boot(page);
  await open(page, 'l04');
  await pick(page, 'pc-1', '終端機');
  const lines = page.locator('#panel .term-out > *');
  await typeCmd(page, 'ping -c 1 -w 1 192.168.50.99; ip neigh');
  await tick(page, 1);
  await expect(lines.filter({ hasText: /^192\.168\.50\.99 dev eth0 INCOMPLETE $/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'INCOMPLETE：ARP 已經問出去了、還在等回答' })).toHaveCount(1);
  await tick(page, 3);
  await typeCmd(page, 'clear', 'ip neigh');
  await expect(lines.filter({ hasText: /^192\.168\.50\.99 dev eth0 FAILED $/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'FAILED：問了三次 ARP 都沒有回答' })).toHaveCount(1);
  await typeCmd(page, 'clear', 'sudo ip neigh flush all', 'ip neigh');
  await expect(lines.filter({ hasText: /FAILED|INCOMPLETE/ })).toHaveCount(0);
  expect(await scan(page, '#panel', 'ip neigh・INCOMPLETE / FAILED')).toEqual([]);
});

test('ping 的選項照 iputils：-c2、寫在目的地後面的 -qc2；沒有回覆的時候 -c 送完了再等 10 秒（-W）；-c 1 -w 5 一直送到期限；不認得的選項印 usage、結束狀態 2', async ({ page }) => {
  await boot(page);
  await open(page, 'l05');
  await pick(page, 'pc-1', '終端機');
  const lines = page.locator('#panel .term-out > *');
  await typeCmd(page, 'ping -c2 8.8.8.8');
  await tick(page, 1);
  await expect(lines.filter({ hasText: /^2 packets transmitted, 2 received, 0% packet loss, time 1003ms$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'ping 8.8.8.8 -qc2');
  await tick(page, 1);
  await expect(lines.filter({ hasText: /^2 packets transmitted, 2 received/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /icmp_seq=/ })).toHaveCount(0);
  // NAT 關掉：封包默默不見，沒有任何錯誤訊息（要看第 9 秒還沒結束：停住自己走的時鐘，只用 tick 前進）
  await page.evaluate(() => { const a = window.linkup; a.paused = true; a.state.devices.rt.ifaces[0].nat = false; a.changed(); a.settleNow(); });
  await typeCmd(page, 'clear', 'ping -c 2 8.8.8.8; echo "rc=$?"');
  await tick(page, 1);
  await expect(lines.filter({ hasText: '-c 2 都送出去了，一個回覆都還沒收到：ping 再等 10 秒（-W 可以改）才印統計' })).toHaveCount(1);
  await tick(page, 9);
  await expect(lines.filter({ hasText: /packets transmitted/ })).toHaveCount(0);
  await tick(page, 1);
  await expect(lines.filter({ hasText: /^2 packets transmitted, 0 received, 100% packet loss, time 1003ms$/ })).toHaveCount(1);
  await expect(lines.last()).toHaveText('rc=1');
  await typeCmd(page, 'clear', 'ping -c 1 -w 5 8.8.8.8; echo "rc=$?"');
  await tick(page, 5);
  await expect(lines.filter({ hasText: /^5 packets transmitted, 0 received, 100% packet loss, time 4006ms$/ })).toHaveCount(1);
  await expect(lines.last()).toHaveText('rc=1');
  await page.evaluate(() => { window.linkup.paused = false; });
  await typeCmd(page, 'clear', 'ping -z 8.8.8.8; echo "rc=$?"');
  await expect(lines.filter({ hasText: "ping: invalid option -- 'z'" })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^For more details see ping\(8\)\.$/ })).toHaveCount(1);
  await expect(lines.last()).toHaveText('rc=2');
  await typeCmd(page, 'clear', 'ping -c 0 8.8.8.8; echo "rc=$?"', 'ping -i 0.001 8.8.8.8; echo "rc=$?"', 'ping; echo "rc=$?"');
  await expect(lines.filter({ hasText: "ping: invalid argument: '0': out of range: 1 <= value <= 9223372036854775807" })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'ping: cannot flood, minimal interval for user must be >= 2 ms, use -i 0.002 (or higher)' })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'ping: usage error: Destination address required' })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=\d$/ })).toHaveText(['rc=1', 'rc=2', 'rc=1']);
  expect(await scan(page, '#panel', 'ping・iputils 的選項')).toEqual([]);
});

test('ping -D 每一行前面印時間戳記、-O 上一個沒有回覆就說 no answer yet（照 iputils）', async ({ page }) => {
  await boot(page);
  await open(page, 'l05');
  await pick(page, 'pc-1', '終端機');
  const lines = page.locator('#panel .term-out > *');
  await typeCmd(page, 'ping -c 2 -D 8.8.8.8');
  await tick(page, 1);
  await expect(lines.filter({ hasText: /^\[17\d{8}\.\d{6}\] 64 bytes from 8\.8\.8\.8: icmp_seq=[12] ttl=\d+ time=[\d.]+ ms$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: /^2 packets transmitted, 2 received/ })).toHaveCount(1);
  await page.evaluate(() => { const a = window.linkup; a.state.devices.rt.ifaces[0].nat = false; a.changed(); a.settleNow(); });
  await typeCmd(page, 'clear', 'ping -c 3 -O -W 1 8.8.8.8');
  await tick(page, 2);
  await expect(lines.filter({ hasText: /^no answer yet for icmp_seq=[12]$/ })).toHaveCount(2);
  await tick(page, 1);
  await expect(lines.filter({ hasText: /^3 packets transmitted, 0 received, 100% packet loss/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'no answer yet for icmp_seq=3' })).toHaveCount(0);
  expect(await scan(page, '#panel', 'ping -D / -O')).toEqual([]);
});

test('date 照 GNU coreutils 9.4：+FORMAT、-d、-u、-I、寫錯的選項；不是 root 不能改時間，sudo 而且關掉自動校時才改得動', async ({ page }) => {
  await boot(page);
  await open(page, 'l04');
  await pick(page, 'pc-1', '終端機');
  const lines = page.locator('#panel .term-out .tl');
  await typeCmd(page, 'date +%F', "date -u -d @0 '+%Y-%m-%d %H:%M:%S %Z'", 'date -Iseconds');
  await expect(lines.filter({ hasText: /^2026-01-05$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^1970-01-01 00:00:00 UTC$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^2026-01-05T09:\d\d:\d\d\+08:00$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'date -x; echo "rc=$?"', 'date 010512002026; echo "rc=$?"', 'date --help | head -1');
  await expect(lines.filter({ hasText: "date: invalid option -- 'x'" })).toHaveCount(1);
  await expect(lines.filter({ hasText: "Try 'date --help' for more information." })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'date: cannot set date: Operation not permitted' })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Mon Jan {2}5 12:00:00 CST 2026$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=1$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: /^Usage: date \[OPTION\]\.\.\. \[\+FORMAT\]$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Display date and time/ })).toHaveCount(0);
  await typeCmd(page, 'clear', 'sudo timedatectl set-ntp false', 'sudo date -s "2026-01-05 12:00"', 'date +%H:%M');
  await expect(lines.filter({ hasText: /^12:00$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: '時鐘改好了：這台電腦的自動校時是關的' })).toHaveCount(1);
  expect(await scan(page, '#panel', 'date・GNU coreutils')).toEqual([]);
});

test('bash 的變數：X=1 只有這個 shell 看得到、X=2 echo $X 還是舊的值、export 了 date 才看得到 TZ；timedatectl set-timezone 改系統的時區，夏令時間照 tzdata', async ({ page }) => {
  await boot(page);
  await open(page, 'l04');
  await pick(page, 'pc-1', '終端機');
  const lines = page.locator('#panel .term-out .tl');
  await typeCmd(page, 'X=1', 'X=2 echo "x=$X"', 'TZ=UTC', 'date +%Z', 'printenv TZ; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^x=1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'TZ 現在只是這個 shell 的變數：沒有 export' })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^CST$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=1$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'export TZ=Asia/Tokyo; date +%Z', "TZ=America/New_York date -d '2026-07-04 12:00' '+%Z %z'", "TZ=America/New_York date -d '2026-03-08 02:30'", 'export | grep TZ');
  await expect(lines.filter({ hasText: /^JST$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^EDT -0400$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'date: invalid date ‘2026-03-08 02:30’' })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^declare -x TZ="Asia\/Tokyo"$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'unset TZ', 'timedatectl set-timezone Europe/London; echo "rc=$?"', 'sudo timedatectl set-timezone Europe/Londn', 'sudo timedatectl set-timezone Europe/London', 'timedatectl | grep "Time zone"', 'date +%Z');
  await expect(lines.filter({ hasText: 'Failed to set time zone: Interactive authentication required.' })).toHaveCount(1);
  await expect(lines.filter({ hasText: "Failed to set time zone: Invalid or not installed time zone 'Europe/Londn'" })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ {16}Time zone: Europe\/London \(GMT, \+0000\)$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^GMT$/ })).toHaveCount(1);
  expect(await scan(page, '#panel', 'bash 的變數・時區')).toEqual([]);
});

test('curl --retry 照 curl 8.5.0：HTTP 500 等 1 秒、2 秒再試（每次都印進度表那一行，-w 只在最後）；連線被拒絕不算暫時性的；--retry-all-errors 的警告照 79 個字折行', async ({ page }) => {
  await boot(page);
  await open(page, 'l152');
  await pick(page, 'pc', '終端機');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl');
  await typeCmd(page, 'curl --retry 2 -o page.html -w "code=%{http_code}\\n" http://10.0.20.13/; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^Warning: Problem : HTTP error\. Will retry in 1 seconds\. 2 retries left\.$/ })).toHaveCount(1);
  await tick(page, 1);
  await expect(lines.filter({ hasText: /^Warning: Problem : HTTP error\. Will retry in 2 seconds\. 1 retries left\.$/ })).toHaveCount(1);
  await tick(page, 2);
  await expect(lines.filter({ hasText: /^rc=0$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^code=500$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /% Total/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^100 +\d+ +100 +\d+/ })).toHaveCount(3);
  await typeCmd(page, 'clear', 'curl --retry 1 http://10.0.20.11:81/; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^rc=7$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: '--retry 不會再試。要連這種也再試，加 --retry-connrefused' })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Warning:/ })).toHaveCount(0);
  await typeCmd(page, 'clear', 'curl --retry 1 --retry-all-errors http://10.0.20.11:81/; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^Warning: Problem \(retrying all errors\)\. Will retry in 1 seconds\. 1 retries $/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Warning: left\.$/ })).toHaveCount(1);
  await tick(page, 1);
  await expect(lines.filter({ hasText: /^rc=7$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^curl: \(7\) Failed to connect to 10\.0\.20\.11 port 81/ })).toHaveCount(2);
  await page.evaluate(() => { window.linkup.paused = false; });
  expect(await scan(page, '#panel', 'curl --retry')).toEqual([]);
});

test('bash 的迴圈與指令替換：{11..14} 展開、for + if 掃一排主機、$( curl -w ) 拿狀態碼、x=$(false) 的 $?、while + sleep 按 Ctrl+C 整個停掉；[ ] 與語法錯誤照 bash 5.2', async ({ page }) => {
  await boot(page);
  await open(page, 'l152');
  await pick(page, 'pc', '終端機');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl'), input = page.locator('#panel .term-input');
  // 模擬時間一秒一秒往前走，直到看到 n 行（迴圈的每一圈要等 ping / sleep）
  const until = async (re, n) => {
    for (let k = 0; k < 30 && (await lines.filter({ hasText: re }).count()) < n; k++) { await tick(page, 1); await page.waitForTimeout(80); }
    await expect(lines.filter({ hasText: re })).toHaveCount(n);
  };
  await typeCmd(page, 'echo {1..3} 10.0.20.{11..13} "{a,b}"');
  await expect(lines.filter({ hasText: /^1 2 3 10\.0\.20\.11 10\.0\.20\.12 10\.0\.20\.13 \{a,b\}$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'for h in 10.0.20.{11..14}; do if ping -c 1 -W 1 $h > /dev/null; then echo "$h up"; else echo "$h down"; fi; done');
  await until(/^10\.0\.20\.\d+ (up|down)$/, 4);
  await expect(lines.filter({ hasText: /^10\.0\.20\.(11|12|13) up$/ })).toHaveCount(3);
  await expect(lines.filter({ hasText: /^10\.0\.20\.14 down$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'for h in 10.0.20.{11..13}; do echo "$h $(curl -s -o /dev/null -w "%{http_code}" http://$h/)"; done', 'x=$(false); echo "rc=$?"; echo "I am $(hostname)"');
  await expect(lines.filter({ hasText: /^10\.0\.20\.13 500$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^10\.0\.20\.1[12] 200$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: /^rc=1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^I am pc$/ })).toHaveCount(1);
  // Ctrl+C 在 sleep 的時候：整個迴圈停掉，$? 是 130
  await typeCmd(page, 'clear', 'while true; do echo tick; sleep 1; done');
  await until(/^tick$/, 3);
  await input.press('Control+c');
  await expect(lines.filter({ hasText: /^\^C$/ })).toHaveCount(1);
  await typeCmd(page, 'echo "rc=$?"');
  await expect(lines.filter({ hasText: /^rc=130$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: '模擬時間暫停中' })).toHaveCount(1); // 一樣的說明，迴圈裡只印一次
  await typeCmd(page, 'clear', 'for i in 1 2; echo $i; done', '[ 1 -eq x ]; echo "rc=$?"', '[ -f /etc/hosts ] && [ -d /tmp ] && echo files-ok', 'for i in 1 2 3; do [ $i = 2 ] && continue; echo "n$i"; done');
  await expect(lines.filter({ hasText: "bash: syntax error near unexpected token `echo'" })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'bash: [: x: integer expression expected' })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=2$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^files-ok$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^n[13]$/ })).toHaveCount(2);
  await page.evaluate(() => { window.linkup.paused = false; });
  expect(await scan(page, '#panel', 'bash 的迴圈與指令替換')).toEqual([]);
});

test('seq 與 tr（coreutils 9.4）：for i in $(seq 11 13) 掃主機、-w / -s / -f、tr 換字與刪字、沒有換行結尾的輸出（tr \'\\n\' ,、curl -w）下一個提示字元接在同一行，錯誤訊息照原始碼', async ({ page }) => {
  await boot(page);
  await open(page, 'l152');
  await pick(page, 'pc', '終端機');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl');
  await typeCmd(page, 'for i in $(seq 11 13); do ping -c 1 -W 1 10.0.20.$i > /dev/null && echo "10.0.20.$i up"; done');
  for (let k = 0; k < 30 && (await lines.filter({ hasText: /^10\.0\.20\.1[1-3] up$/ }).count()) < 3; k++) { await tick(page, 1); await page.waitForTimeout(80); }
  await expect(lines.filter({ hasText: /^10\.0\.20\.1[1-3] up$/ })).toHaveCount(3);
  await typeCmd(page, 'clear', 'seq -w 8 10', 'seq -s, 5', 'seq -f "web-%02g" 1 2', 'seq 1 0 3', 'seq -f %d 1');
  await expect(lines.filter({ hasText: /^(08|09|10)$/ })).toHaveCount(3);
  await expect(lines.filter({ hasText: /^1,2,3,4,5$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^web-0[12]$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: 'seq: invalid Zero increment value: ‘0’' })).toHaveCount(1);
  await expect(lines.filter({ hasText: "Try 'seq --help' for more information." })).toHaveCount(1); // -f 的格式錯誤沒有 Try
  await expect(lines.filter({ hasText: 'seq: format ‘%d’ has unknown %d directive' })).toHaveCount(1);
  await typeCmd(page, 'clear', 'hostname | tr a-z A-Z', 'echo "hi   there" | tr -s " "', 'ip -4 addr | grep inet | tr -s " " | cut -d" " -f3', 'echo x | tr -d a b');
  await expect(lines.filter({ hasText: /^PC$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^hi there$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^10\.0\.10\.50\/24$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'tr: extra operand ‘b’' })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'Only one string may be given when deleting without squeezing repeats.' })).toHaveCount(1);
  // 沒有換行：下一個提示字元接在後面（真的終端機也是）
  await typeCmd(page, 'clear', 'seq 3 | tr "\\n" ,', 'curl -s -o /dev/null -w "%{http_code}" http://10.0.20.13/', 'seq 5 | tr -d "\\n" | wc -c', 'seq inf | head -2');
  await expect(lines.filter({ hasText: /^1,2,3,user@pc:~\$ curl -s/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^500user@pc:~\$ seq 5/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^5$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^[12]$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: '個數字就停了' })).toHaveCount(0); // head 不讀了：seq 收到 SIGPIPE 安靜地結束
  await page.evaluate(() => { window.linkup.paused = false; });
  expect(await scan(page, '#panel', 'seq 與 tr')).toEqual([]);
});

test('bash 的算術（expr.c）：for (( )) 掃主機、((ok++)) 數幾台通、$(( )) 從左到右展開、除以 0 放棄整行、(( )) 與 let 的結束狀態、for (( )) 的語法錯誤', async ({ page }) => {
  await boot(page);
  await open(page, 'l152');
  await pick(page, 'pc', '終端機');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl');
  await typeCmd(page, 'for ((h=11; h<=13; h++)); do curl -s -o /dev/null -w "web-0$((h-10)) %{http_code}\\n" http://10.0.20.$h/; done');
  for (let k = 0; k < 30 && (await lines.filter({ hasText: /^web-0[1-3] [25]00$/ }).count()) < 3; k++) { await tick(page, 1); await page.waitForTimeout(80); }
  await expect(lines.filter({ hasText: /^web-0[12] 200$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: /^web-03 500$/ })).toHaveCount(1);
  await typeCmd(page, 'ok=0; for h in 11 12 13; do ping -c 1 -W 1 10.0.20.$h > /dev/null && ((ok++)); done; echo "$ok/3 up"');
  for (let k = 0; k < 30 && (await lines.filter({ hasText: /^3\/3 up$/ }).count()) < 1; k++) { await tick(page, 1); await page.waitForTimeout(80); }
  await expect(lines.filter({ hasText: /^3\/3 up$/ })).toHaveCount(1);
  // bash 從左到右展開：$((x++)) 後面的 $x 已經加過了
  await typeCmd(page, 'clear', 'x=5; echo $((x*2)) $((x++)) $x $((++x))', 'echo $((2**63)) $((0x1f + 2#101)) $((7 / 2))');
  await expect(lines.filter({ hasText: /^10 5 6 7$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^-9223372036854775808 36 3$/ })).toHaveCount(1);
  // $(( )) 算錯是展開的錯誤：整行都不做了，$? 是 1；(( )) 算錯只是那個指令失敗
  await typeCmd(page, 'clear', 'echo $((1/0)); echo after1', 'echo "status=$?"', '((1/0)); echo "after2 $?"');
  await expect(lines.filter({ hasText: 'bash: 1/0: division by 0 (error token is "0")' })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^after1$/ })).toHaveCount(0);
  await expect(lines.filter({ hasText: /^status=1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'bash: ((: 1/0: division by 0 (error token is "0")' })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^after2 1$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', '(( 3 > 2 )) && echo yes; (( 0 )) || echo "zero $?"', 'let a=3*4 b=a+1; echo "$a $b $?"', 'let x = 1', 'echo $((1.5))');
  await expect(lines.filter({ hasText: /^yes$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^zero 1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^12 13 0$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'bash: let: =: syntax error: operand expected (error token is "=")' })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'bash: 1.5: syntax error: invalid arithmetic operator (error token is ".5")' })).toHaveCount(1);
  await typeCmd(page, 'clear', 'for ((i=0; i<3)); do echo; done', 'echo "rc=$?"', 'for ((k=0; k<10; k++)); do (( k % 2 )) && continue; (( k > 6 )) && break; echo "k=$k"; done');
  await expect(lines.filter({ hasText: 'bash: syntax error: arithmetic expression required' })).toHaveCount(1);
  await expect(lines.filter({ hasText: "bash: syntax error: `((i=0; i<3))'" })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=2$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^k=[0246]$/ })).toHaveCount(4);
  await expect(lines.filter({ hasText: /^k=8$/ })).toHaveCount(0);
  await page.evaluate(() => { window.linkup.paused = false; });
  expect(await scan(page, '#panel', 'bash 的算術')).toEqual([]);
});

test('bash 的 printf（printf.def）與 echo -e：排成表格、上色的 OK / FAIL、格式重複用、錯誤訊息印在哪裡、-v 存進變數、%q、echo -e 的 \\c 與 \\r', async ({ page }) => {
  await boot(page);
  await open(page, 'l152');
  await pick(page, 'pc', '終端機');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl');
  // 每台的 HTTP 狀態碼排成表格，狀態上色：\e[32m 這類的控制序列終端機上看不到，只有 OK / FAIL 那一段是綠的或紅的（顏色碼放在 %-6s 外面，欄寬才不會算到它）
  await typeCmd(page, 'printf "%-6s %-8s %s\\n" STATE HOST CODE; for h in 11 12 13; do c=$(curl -s -o /dev/null -w "%{http_code}" http://10.0.20.$h/); if [ "$c" = 200 ]; then s=OK; col=32; else s=FAIL; col=31; fi; printf "\\e[%sm%-6s\\e[0m %-8s %s\\n" $col $s web-0$((h-10)) "$c"; done');
  for (let k = 0; k < 30 && (await lines.filter({ hasText: /^(OK|FAIL) .*web-0[1-3] {3}[25]00$/ }).count()) < 3; k++) { await tick(page, 1); await page.waitForTimeout(80); }
  await expect(lines.filter({ hasText: /^STATE  HOST     CODE$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^OK {5}web-0[12] {3}200$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: /^OK / }).first().locator('span').first()).toHaveText('OK    ');
  await expect(lines.filter({ hasText: /^OK / }).first().locator('span').first()).toHaveCSS('color', 'rgb(78, 154, 6)');
  await expect(lines.filter({ hasText: /^FAIL {3}web-03 {3}500$/ }).locator('span').first()).toHaveCSS('color', 'rgb(204, 0, 0)');
  await expect(lines.filter({ hasText: /^FAIL {3}web-03 {3}500$/ }).locator('span')).toHaveCount(1);
  // 格式重複用到參數用完；不是數字的參數：錯誤訊息在 stderr 馬上出現（還沒印完的那一行在後面），當 0 用、結束狀態 1
  await typeCmd(page, 'clear', 'printf "%s=%d\\n" a 1 b 2', 'printf "top\\n%d %d\\n" x 5; echo "rc=$?"', 'printf "%.2f%%|%5.1f|%x\\n" 99.456 3.14159 255');
  await expect(lines.filter({ hasText: /^a=1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^b=2$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=1$/ })).toHaveCount(1);
  const all = await lines.allTextContents(), at = (re) => all.findIndex((t) => re.test(t));
  expect(at(/^top$/)).toBeGreaterThan(-1);
  expect(at(/^bash: printf: x: invalid number$/)).toBe(at(/^top$/) + 1);
  expect(at(/^0 5$/)).toBe(at(/^top$/) + 2);
  await expect(lines.filter({ hasText: /^99\.46%\|  3\.1\|ff$/ })).toHaveCount(1);
  // -v 存進變數不印出來；%q 加上反斜線；%(…)T 是模擬的時鐘；格式錯誤
  await typeCmd(page, 'clear', 'printf -v pad "%05.1f" 3.14159; echo "[$pad]"', 'printf "%q\\n" "my file.txt"', 'printf "%(%Y)T\\n" -1', 'printf "%y"; echo " rc=$?"');
  await expect(lines.filter({ hasText: /^\[003\.1\]$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^my\\ file\.txt$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^20\d\d$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: "bash: printf: `y': invalid format character" })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ rc=1$/ })).toHaveCount(1);
  // echo -e：\t、\c 之後都不印（也不換行，下一個輸出接在後面）、\r 回到行首蓋過去；不是選項的 -x 照樣印
  await typeCmd(page, 'clear', 'echo -e "a\\tb\\c" tail; echo END', 'echo -e "50%\\r100%"', 'echo -x -n', 'echo -e "\\x41\\0102\\103"');
  await expect(lines.filter({ hasText: /^a\tbEND$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^100%$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^-x -n$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^AB\\103$/ })).toHaveCount(1);
  await page.evaluate(() => { window.linkup.paused = false; });
  expect(await scan(page, '#panel', 'bash 的 printf')).toEqual([]);
});

test('/tmp 與 touch（coreutils 9.4）：輸出存進 /tmp、/tmp 是 root 的 1777、touch 建檔與 -d / -t / -r 改時間、家目錄以外的路徑照一般使用者的權限', async ({ page }) => {
  await boot(page);
  await open(page, 'l152');
  await pick(page, 'pc', '終端機');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl');
  // 腳本常見的寫法：結果先寫進 /tmp，再拿出來看
  await typeCmd(page, 'for h in 11 12 13; do curl -s -o /dev/null -w "10.0.20.$h %{http_code}\\n" http://10.0.20.$h/ >> /tmp/codes.txt; done');
  for (let k = 0; k < 30 && !(await page.evaluate(() => Object.keys(window.linkup.state.devices.pc.home || {}).includes('/tmp/codes.txt') && window.linkup.state.devices.pc.home['/tmp/codes.txt'].lines.length === 3)); k++) { await tick(page, 1); await page.waitForTimeout(80); }
  await typeCmd(page, 'clear', 'grep -c 200 /tmp/codes.txt', 'ls -ld /tmp', '[ -k /tmp ] && [ -w /tmp ] && [ ! -O /tmp ] && echo sticky');
  await expect(lines.filter({ hasText: /^2$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^drwxrwxrwt \d+ root root 4096 .* \/tmp$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^sticky$/ })).toHaveCount(1);
  // cd /tmp：提示字元是 /tmp；mkdir -p 與 touch 在裡面建目錄、檔案；.. 是根目錄
  await typeCmd(page, 'clear', 'cd /tmp', 'mkdir -p run/logs && touch run/logs/app.log', 'ls -la run');
  await expect(lines.filter({ hasText: /^user@pc:\/tmp\$ mkdir -p run\/logs/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^drwxrwxrwt \d+ root root 4096 .* \.\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^drwxrwxr-x 2 user user 4096 .* logs$/ })).toHaveCount(1);
  // touch 的時間：-d 用 date 的格式、-t 是 [[CC]YY]MMDDhhmm、-r 照參考檔案再加一天
  await typeCmd(page, 'clear', 'cd', 'touch -d "2025-12-25 10:00" old.txt', 'touch -t 202501011200 older.txt', 'touch -r old.txt -d "+1 day" new.txt', 'ls -l old.txt older.txt new.txt', '[ new.txt -nt old.txt ] && echo newer');
  await expect(lines.filter({ hasText: /^-rw-rw-r-- 1 user user 0 Dec 25 10:00 old\.txt$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^-rw-rw-r-- 1 user user 0 Jan  1  2025 older\.txt$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^-rw-rw-r-- 1 user user 0 Dec 26 10:00 new\.txt$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^newer$/ })).toHaveCount(1);
  // 錯誤訊息照 touch.c
  await typeCmd(page, 'clear', 'touch', 'touch -t 202602300000 x', 'touch -c nothere; echo "rc=$?"', 'touch nodir/x');
  await expect(lines.filter({ hasText: /^touch: missing file operand$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: "Try 'touch --help' for more information." })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'touch: invalid date format ‘202602300000’' })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=0$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: "touch: cannot touch 'nodir/x': No such file or directory" })).toHaveCount(1);
  // 家目錄、/tmp 以外：一般使用者寫不進系統目錄；讀的說沒有模擬（不是 command not found）
  await typeCmd(page, 'clear', 'touch /etc/x', 'cp new.txt /etc/', 'rm /etc/hosts', 'cat /etc/crontab; echo "rc=$?"');
  await expect(lines.filter({ hasText: "touch: cannot touch '/etc/x': Permission denied" })).toHaveCount(1);
  await expect(lines.filter({ hasText: "cp: cannot create regular file '/etc/new.txt': Permission denied" })).toHaveCount(1);
  await expect(lines.filter({ hasText: "rm: cannot remove '/etc/hosts': Permission denied" })).toHaveCount(1);
  await expect(lines.filter({ hasText: /\/etc\/crontab 沒有模擬/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /command not found/ })).toHaveCount(0);
  await expect(lines.filter({ hasText: /^rc=1$/ })).toHaveCount(1);
  await page.evaluate(() => { window.linkup.paused = false; });
  expect(await scan(page, '#panel', '/tmp 與 touch')).toEqual([]);
});

test('ls（coreutils 9.4 的 ls.c）：終端機上分欄、進管線一行一個、-l 的 total 與對齊、檔名的引號、萬用字元與 ~、排序與時間格式、錯誤訊息與結束狀態', async ({ page }) => {
  await boot(page);
  await open(page, 'l152');
  await pick(page, 'pc', '終端機');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl');
  // 有空白的檔名：其他檔名前面多一個空白對齊引號；進管線的話一行一個、不加引號
  await typeCmd(page, 'touch "my file.txt" a1 a10 a2', 'clear', 'ls', 'ls | grep my', 'ls -v -1 a*');
  await expect(lines.filter({ hasText: "'my file.txt'" })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ Desktop/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^my file\.txt$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^a2$/ })).toHaveCount(1);
  expect(await lines.allTextContents()).toContain('a10');
  // -l：total 是 1K 的區塊數（空的檔案 0 塊）；目錄 4096；家目錄是 750、/tmp 是 root 的 1777
  await typeCmd(page, 'clear', 'ls -la', 'ls -ld ~ /tmp');
  await expect(lines.filter({ hasText: /^total 24$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^drwxr-x--- 6 user user 4096 .* \.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^drwxr-xr-x 3 root root 4096 .* \.\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^-rw-rw-r-- 1 user user    0 .* a1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^drwxr-x--- 6 user user 4096 .* \/home\/user$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^drwxrwxrwt 2 root root 4096 .* \/tmp$/ })).toHaveCount(1);
  // 加了引號的萬用字元照字面；找不到的是 cannot access、結束狀態 2；選項的值不對是 1
  await typeCmd(page, 'clear', 'ls "a*"; echo "rc=$?"', 'ls --sort=foo; echo "rc=$?"', 'ls -j');
  await expect(lines.filter({ hasText: "ls: cannot access 'a*': No such file or directory" })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=2$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'ls: invalid argument ‘foo’ for ‘--sort’' })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: "ls: invalid option -- 'j'" })).toHaveCount(1);
  await expect(lines.filter({ hasText: "Try 'ls --help' for more information." })).toHaveCount(2);
  // 時間：-t 照修改時間、--time-style、--full-time 有奈秒與時區
  await typeCmd(page, 'clear', 'touch -d "2025-12-25 10:00" old.txt', 'ls -lt --time-style=long-iso old.txt a1', 'ls --full-time old.txt');
  await expect(lines.filter({ hasText: /^-rw-rw-r-- 1 user user 0 2025-12-25 10:00 old\.txt$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^-rw-rw-r-- 1 user user 0 2025-12-25 10:00:00\.000000000 \+\d{4} old\.txt$/ })).toHaveCount(1);
  await page.evaluate(() => { window.linkup.paused = false; });
  expect(await scan(page, '#panel', 'ls')).toEqual([]);
});

test('終端機的顏色與別名：ls 照 LS_COLORS 上色（目錄亮藍、/tmp 黑字綠底、壓縮檔亮紅）、提示字元照 Ubuntu 的 PS1、ll / la 與 alias、\\ls 與管線不上色、dircolors', async ({ page }) => {
  await boot(page);
  await open(page, 'l152');
  await pick(page, 'pc', '終端機');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl');
  // 提示字元：user@pc 是亮綠色、~ 是亮藍色（粗體）
  await typeCmd(page, 'touch backup.tar.gz notes.txt', 'clear', 'ls');
  const prompt = lines.filter({ hasText: /^user@pc:~\$ ls$/ }).locator('span');
  await expect(prompt.first()).toHaveText('user@pc');
  await expect(prompt.first()).toHaveCSS('color', 'rgb(138, 226, 52)');
  await expect(prompt.nth(1)).toHaveText('~');
  await expect(prompt.nth(1)).toHaveCSS('color', 'rgb(114, 159, 207)');
  // ls 是 ls --color=auto 的別名：目錄亮藍、.tar.gz 亮紅、一般檔案沒有顏色
  await expect(lines.locator('span', { hasText: /^Desktop$/ })).toHaveCSS('color', 'rgb(114, 159, 207)');
  await expect(lines.locator('span', { hasText: /^backup\.tar\.gz$/ })).toHaveCSS('color', 'rgb(239, 41, 41)');
  await expect(lines.locator('span', { hasText: /^notes\.txt$/ })).toHaveCount(0);
  // ll 是 ls -alF：目錄後面有 /；/tmp 是 sticky 又人人可寫，黑字綠底
  await typeCmd(page, 'clear', 'll', 'ls -ld /tmp');
  await expect(lines.filter({ hasText: /^drwxr-xr-x 2 user user 4096 .* Desktop\/$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^-rw-rw-r-- 1 user user    0 .* notes\.txt$/ })).toHaveCount(1);
  await expect(lines.locator('span', { hasText: /^\/tmp$/ })).toHaveCSS('background-color', 'rgb(78, 154, 6)');
  // \ls 不用別名（沒有顏色）；進管線的 --color=auto 也沒有顏色；--color=always 存進檔案、cat 出來還是有顏色
  await typeCmd(page, 'clear', '\\ls -d Desktop', 'ls -d Desktop | cat', 'ls --color=always -d Desktop > c.txt', 'cat c.txt');
  await expect(lines.filter({ hasText: /^Desktop$/ })).toHaveCount(3);
  await expect(lines.locator('span', { hasText: /^Desktop$/ })).toHaveCount(1);
  // alias：Ubuntu 的 .bashrc 設好的、自己設、unalias；找不到的結束狀態 1
  await typeCmd(page, 'clear', 'alias ll', 'alias gs="git status"; alias gs', 'unalias gs; alias gs; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^alias ll='ls -alF'$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^alias gs='git status'$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: '-bash: alias: gs: not found' })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=1$/ })).toHaveCount(1);
  // dircolors -b：~/.bashrc 用 eval 設定 LS_COLORS 的那兩行；echo $LS_COLORS 是同一串
  await typeCmd(page, 'clear', 'dircolors -b | tail -n 1', 'echo $LS_COLORS | cut -c1-14');
  await expect(lines.filter({ hasText: /^export LS_COLORS$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rs=0:di=01;34:$/ })).toHaveCount(1);
  await page.evaluate(() => { window.linkup.paused = false; });
  expect(await scan(page, '#panel', '顏色與別名')).toEqual([]);
});

test('grep 的顏色（grep 3.11）：別名的 --color=auto 只在終端機上上色（比對到的字粗體紅、行號綠、分隔字元青、檔名紫）、管線中間與 \\grep 不上色、GREP_COLORS、--help / -V、-e 好幾個樣式、less 沒有 -R 看到 ESC', async ({ page }) => {
  await boot(page);
  await open(page, 'l152');
  await pick(page, 'pc', '終端機');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl');
  const span = (re) => lines.locator('span', { hasText: re });
  // ip addr | grep inet：grep 是 grep --color=auto 的別名，最後一段直接上畫面，inet 是粗體紅色（亮紅）
  await typeCmd(page, 'clear', 'ip addr | grep inet');
  await expect(lines.filter({ hasText: /^\s+inet 10\.0\.10\.50\/24 / })).toHaveCount(1);
  await expect(span(/^inet$/).first()).toHaveCSS('color', 'rgb(239, 41, 41)');
  // grep 後面還有管線（| head）：輸出不是終端機，不上色
  await typeCmd(page, 'clear', 'ip addr | grep inet | head -1');
  await expect(lines.filter({ hasText: /^\s+inet 127\.0\.0\.1\/8/ })).toHaveCount(1);
  await expect(span(/^inet$/)).toHaveCount(0);
  // -n -A1：行號綠色、分隔字元青色（前後文的那一行用 -）；-c 兩個檔案：檔名紫色
  await typeCmd(page, 'printf "boot ok\\nerror: disk full\\nlink up\\nerror: timeout\\n" > log.txt', 'clear', 'grep -n -A1 error log.txt');
  await expect(lines.filter({ hasText: /^3-link up$/ })).toHaveCount(1);
  await expect(span(/^2$/)).toHaveCSS('color', 'rgb(78, 154, 6)');
  await expect(span(/^-$/)).toHaveCSS('color', 'rgb(6, 152, 154)');
  await expect(span(/^error$/)).toHaveCount(2);
  await typeCmd(page, 'clear', 'grep -c error log.txt log.txt');
  await expect(lines.filter({ hasText: /^log\.txt:2$/ })).toHaveCount(2);
  await expect(span(/^log\.txt$/).first()).toHaveCSS('color', 'rgb(117, 80, 123)');
  // \grep 不用別名：沒有顏色；GREP_COLORS='mt=01;32' 只給這一個指令：比對到的字是亮綠色
  await typeCmd(page, 'clear', '\\grep error log.txt', 'GREP_COLORS="mt=01;32" grep timeout log.txt');
  await expect(span(/^error$/)).toHaveCount(0);
  await expect(span(/^timeout$/)).toHaveCSS('color', 'rgb(138, 226, 52)');
  // -e 好幾個樣式：任何一個比對到就算
  await typeCmd(page, 'clear', 'grep -e boot -e link log.txt');
  await expect(lines.filter({ hasText: /^(boot ok|link up)$/ })).toHaveCount(2);
  // --help、-V；--color 的值認不得的話 grep 印出 --help
  await typeCmd(page, 'clear', 'grep --colour=maybe x | head -2', 'grep -V | head -1');
  await expect(lines.filter({ hasText: /^Usage: grep \[OPTION\]\.\.\. PATTERNS \[FILE\]\.\.\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^grep \(GNU grep\) 3\.11$/ })).toHaveCount(1);
  // less 沒有 -R：顏色碼印成反白的 ESC；less -R 才是顏色
  await typeCmd(page, 'clear', 'ls --color=always -d Desktop | less', 'ls --color=always -d Desktop | less -R');
  await expect(lines.filter({ hasText: /^ESC\[0mESC\[01;34mDesktopESC\[0m$/ })).toHaveCount(1);
  await expect(span(/^ESC$/).first()).toHaveCSS('background-color', 'rgb(200, 210, 234)');
  await expect(span(/^Desktop$/)).toHaveCSS('color', 'rgb(114, 159, 207)');
  await page.evaluate(() => { window.linkup.paused = false; });
  expect(await scan(page, '#panel', 'grep 的顏色')).toEqual([]);
});

test('grep -P（PCRE2）：ip addr | grep -oP 取出位址（(?<=inet ) 與 \\K）、比對到的那一段上色、往回看不是固定長度的錯誤、-E -F 混用、-P 只能一個樣式', async ({ page }) => {
  await boot(page);
  await open(page, 'l152');
  await pick(page, 'pc', '終端機');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl');
  // (?<=inet ) 只取出位址：127.0.0.1 與 10.0.10.50 各一行（inet6 的不算），別名的 --color=auto 讓它們是紅色
  await typeCmd(page, 'clear', 'ip addr | grep -oP "(?<=inet )[\\d.]+"');
  await expect(lines.filter({ hasText: /^127\.0\.0\.1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^10\.0\.10\.50$/ })).toHaveCount(1);
  await expect(lines.locator('span', { hasText: /^10\.0\.10\.50$/ })).toHaveCSS('color', 'rgb(239, 41, 41)');
  // \K：前面的 inet 不算在比對到的字裡；(?=/24) 往前看
  await typeCmd(page, 'clear', 'ip addr | grep -oP "inet \\K[\\d.]+(?=/24)"', 'x=$(ip -4 addr show eth0 | grep -oP "inet \\K[\\d.]+"); echo "IP=$x"');
  await expect(lines.filter({ hasText: /^10\.0\.10\.50$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^127\.0\.0\.1$/ })).toHaveCount(0);
  await expect(lines.filter({ hasText: /^IP=10\.0\.10\.50$/ })).toHaveCount(1);
  // PCRE2 的錯誤：往回看的長度不固定；-E 與 -F 混用；-P 只能一個樣式（結束狀態都是 2）
  await typeCmd(page, 'clear', 'ip addr | grep -P "(?<=inet\\s+)\\d+"; echo "rc=$?"', 'grep -E -F x /etc/hostname', 'grep -P -e a -e b /etc/hostname');
  await expect(lines.filter({ hasText: /^grep: lookbehind assertion is not fixed length$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=2$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^grep: conflicting matchers specified$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^grep: the -P option only supports a single pattern$/ })).toHaveCount(1);
  await page.evaluate(() => { window.linkup.paused = false; });
  expect(await scan(page, '#panel', 'grep -P')).toEqual([]);
});

test('ip 照 iproute2 6.1：物件與子指令只打開頭（ip a、ip r s）、-c 上色、-o 一個位址一行、-4 不印 link/ether、ip link 有 mode DEFAULT、table local、ip rule、錯誤的結束狀態', async ({ page }) => {
  await boot(page);
  await open(page, 'l152');
  await pick(page, 'pc', '終端機');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl');
  // -c：介面名稱（連冒號）青色、IPv4 紫紅色、UP 綠色、MAC 黃色（GNOME Terminal 沒設 COLORFGBG，用淺色背景那一組）
  await typeCmd(page, 'clear', 'ip -c a');
  await expect(lines.locator('span', { hasText: /^eth0: $/ })).toHaveCSS('color', 'rgb(6, 152, 154)');
  await expect(lines.locator('span', { hasText: /^10\.0\.10\.50$/ })).toHaveCSS('color', 'rgb(117, 80, 123)');
  await expect(lines.locator('span', { hasText: /^UP\s*$/ })).toHaveCSS('color', 'rgb(78, 154, 6)');
  await expect(lines.locator('span', { hasText: /^ff:ff:ff:ff:ff:ff$/ })).toHaveCSS('color', 'rgb(196, 160, 0)');
  // -o -4：一個位址一行（\ 接起來）、沒有網路卡那兩行；-4 a 不印 link/ether
  await typeCmd(page, 'clear', 'ip -o -4 a', 'ip -4 a s eth0');
  await expect(lines.filter({ hasText: /^2: eth0 {4}inet 10\.0\.10\.50\/24 brd 10\.0\.10\.255 scope global eth0\\ {7}valid_lft forever preferred_lft forever$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^2: eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc fq_codel state UP group default qlen 1000$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: 'link/ether' })).toHaveCount(0);
  // ip l：mode DEFAULT；ip r s table local：自己的位址與廣播位址；ip rule：核心預設的三條規則
  await typeCmd(page, 'clear', 'ip l', 'ip r s table local', 'ip rule');
  await expect(lines.filter({ hasText: /^2: eth0: .* state UP mode DEFAULT group default qlen 1000$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^local 10\.0\.10\.50 dev eth0 proto kernel scope host src 10\.0\.10\.50\s*$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^broadcast 10\.0\.10\.255 dev eth0 proto kernel scope link src 10\.0\.10\.50\s*$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^32766:\s+from all lookup main$/ })).toHaveCount(1);
  // 錯誤：不認得的選項（255）、物件（1）、子指令（255）、沒有這張網卡（1）；-V
  await typeCmd(page, 'clear', 'ip -v; echo "rc=$?"', 'ip foo; echo "rc=$?"', 'ip a foo; echo "rc=$?"', 'ip a s dev nope; echo "rc=$?"', 'ip -V');
  await expect(lines.filter({ hasText: /^Option "-v" is unknown, try "ip -help"\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Object "foo" is unknown, try "ip help"\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Command "foo" is unknown, try "ip address help"\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Device "nope" does not exist\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=255$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: /^rc=1$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: /^ip utility, iproute2-6\.1\.0, libbpf 1\.3\.0$/ })).toHaveCount(1);
  await page.evaluate(() => { window.linkup.paused = false; });
  expect(await scan(page, '#panel', 'ip iproute2')).toEqual([]);
});

test('type / which / command / hash 照 bash 5.2 與 debianutils：別名、內建、merged /usr 的路徑、執行過的程式記進 hash 表、PATH 改掉之後 command-not-found 說少了哪個目錄', async ({ page }) => {
  await boot(page);
  await open(page, 'l152');
  await pick(page, 'pc', '終端機');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl');
  // type：Ubuntu 的 ~/.bashrc 把 ls 設成別名；cd 是內建、if 是保留字、ip 在 /usr/sbin（PATH 裡排在 /usr/bin 前面）
  await typeCmd(page, 'clear', 'type ls cd if ip nosuch; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^ls is aliased to `ls --color=auto'$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^cd is a shell builtin$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^if is a shell keyword$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ip is \/usr\/sbin\/ip$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^-bash: type: nosuch: not found$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=1$/ })).toHaveCount(1);
  // merged /usr：/bin 是 usr/bin 的連結，which -a 兩個都列；command -v 印別名的定義
  await typeCmd(page, 'clear', 'which -a ls', 'command -v ls cd', 'which -x; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^\/usr\/bin\/ls$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^\/bin\/ls$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^alias ls='ls --color=auto'$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^cd$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Illegal option -x$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Usage: \/usr\/bin\/which \[-a\] args$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=2$/ })).toHaveCount(1);
  // hash：執行過的程式記住在哪裡（次數）；管線裡的 ip 不算（子程序記的）；type 也查表
  await typeCmd(page, 'clear', 'hash -r', 'ip r > /dev/null', 'ip -br a > /dev/null', 'ip a | grep -c inet', 'hash', 'type ip');
  await expect(lines.filter({ hasText: /^hits\tcommand$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ {3}2\t\/usr\/sbin\/ip$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ip is hashed \(\/usr\/sbin\/ip\)$/ })).toHaveCount(1);
  // PATH 改掉（hash 表跟著清掉）：ethtool 在 sbin，command-not-found 說 PATH 少了哪些目錄、結束狀態 127
  await typeCmd(page, 'clear', 'export PATH=/usr/bin:/bin', 'hash', 'ethtool eth0; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^hash: hash table empty$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Command 'ethtool' is available in the following places$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ \* \/usr\/sbin\/ethtool$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^The command could not be located because '\/sbin:\/usr\/sbin' is not included in the PATH environment variable\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ethtool: command not found$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=127$/ })).toHaveCount(1);
  // sudo 用 secure_path：找得到 sbin 的程式
  await typeCmd(page, 'clear', 'sudo which ethtool', 'help hash');
  await expect(lines.filter({ hasText: /^\/usr\/sbin\/ethtool$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^hash: hash \[-lr\] \[-p pathname\] \[-dt\] \[name \.\.\.\]$/ })).toHaveCount(1);
  expect(await scan(page, '#panel', 'type・which・hash')).toEqual([]);
});

test('uname / id / groups / whoami 照 coreutils：uname -a 是 Ubuntu 24.04 的核心、id 列出 sudo 群組、sudo id 是 root、指定帳號與錯誤', async ({ page }) => {
  await boot(page);
  await open(page, 'l152');
  await pick(page, 'pc', '終端機');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl');
  await typeCmd(page, 'clear', 'uname -a', 'uname -sr', 'uname -x; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^Linux \S+ 6\.8\.0-45-generic #45-Ubuntu SMP PREEMPT_DYNAMIC Fri Aug 30 12:02:04 UTC 2024 x86_64 x86_64 x86_64 GNU\/Linux$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Linux 6\.8\.0-45-generic$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^uname: invalid option -- 'x'$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Try 'uname --help' for more information\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=1$/ })).toHaveCount(1);
  // id：登入的帳號是 1000，在 sudo 群組（所以 sudo 可以用）；sudo id 是 root
  await typeCmd(page, 'clear', 'id', 'sudo id', 'id -Gn', 'groups root', 'id nosuch; echo "rc=$?"', 'whoami; sudo whoami');
  await expect(lines.filter({ hasText: /^uid=1000\(user\) gid=1000\(user\) groups=1000\(user\),4\(adm\),24\(cdrom\),27\(sudo\),30\(dip\),46\(plugdev\),101\(lxd\)$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^uid=0\(root\) gid=0\(root\) groups=0\(root\)$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^user adm cdrom sudo dip plugdev lxd$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^root : root$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^id: ‘nosuch’: no such user$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^user$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^root$/ })).toHaveCount(1);
  expect(await scan(page, '#panel', 'uname・id・groups')).toEqual([]);
});

test('hostname 3.23 與 getent：-I 是網路卡的位址、-i / -f 照 /etc/hosts；sudo hostname 改名之後 sudo 查不到自己的名稱；/etc/passwd、/etc/group、/etc/shadow', async ({ page }) => {
  await boot(page);
  await open(page, 'l152');
  await pick(page, 'pc', '終端機');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl');
  await typeCmd(page, 'clear', 'hostname -I', 'hostname -i', 'hostname -f; echo "rc=$?"', 'hostname lab-pc; echo "rc=$?"', 'hostname --help >/dev/null; echo "help=$?"');
  await expect(lines.filter({ hasText: /^10\.0\.10\.50\s*$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^127\.0\.1\.1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^pc$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^hostname: you must be root to change the host name$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^help=255$/ })).toHaveCount(1);
  // 改了核心的主機名稱，/etc/hosts 沒有新的名稱、這台又沒有 DNS 伺服器：sudo 每次都先說查不到，hostname -f 也是
  await typeCmd(page, 'clear', 'sudo hostname lab-pc', 'hostname; uname -n', 'sudo whoami', 'hostname -f; echo "rc=$?"', 'cat /etc/hostname');
  await expect(lines.filter({ hasText: /^lab-pc$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: /^sudo: unable to resolve host lab-pc: Temporary failure in name resolution$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^root$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^hostname: Temporary failure in name resolution$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^pc$/ })).toHaveCount(1);
  // /etc/hosts、getent、/etc/passwd、/etc/group、/etc/shadow
  await typeCmd(page, 'clear', 'head -n 2 /etc/hosts', 'getent hosts', 'getent passwd user; getent group sudo', 'grep -c user /etc/group', 'cat /etc/shadow; echo "rc=$?"', 'getent nosuch; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^127\.0\.1\.1 pc$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^127\.0\.0\.1 {7}ip6-localhost ip6-loopback$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^user:x:1000:1000:user:\/home\/user:\/bin\/bash$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^sudo:x:27:user$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^8$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^cat: \/etc\/shadow: Permission denied$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Unknown database: nosuch$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=1$/ })).toHaveCount(2);
  expect(await scan(page, '#panel', 'hostname・getent')).toEqual([]);
});

test('tcpdump 4.99.4：要 sudo；-D 列網路卡；抓到別台 ping 過來的封包、-c 抓滿就停；沒有 -n 的時候反查名稱的 PTR 查詢也被抓到；-w 存檔、Ctrl+C 的統計接在 ^C 後面、-r 讀回來；網站伺服器上抓得到 curl / wget 的 HTTP 要求與回應', async ({ page }) => {
  await boot(page);
  await open(page, 'l71');
  await page.evaluate(() => { window.linkup.paused = true; });
  await pick(page, 'pc-a', '終端機');
  const lines = page.locator('#panel .term-out .tl');
  await typeCmd(page, 'clear', 'tcpdump -i eth0; echo "rc=$?"', 'tcpdump -D | head -3', 'which tcpdump');
  await expect(lines.filter({ hasText: /^tcpdump: eth0: You don't have permission to perform this capture on that device$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^\(socket: Operation not permitted\)$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^rc=1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^2\.any \(Pseudo-device that captures on all interfaces\) \[Up, Running\]$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^\/usr\/bin\/tcpdump$/ })).toHaveCount(1);
  // PC-B ping 過來：一問一答，-c 4 抓滿就自己結束
  await typeCmd(page, 'clear', 'sudo tcpdump -n -c 4 icmp');
  await expect(lines.filter({ hasText: /^listening on eth0, link-type EN10MB \(Ethernet\), snapshot length 262144 bytes$/ })).toHaveCount(1);
  await pick(page, 'pc-b', '終端機');
  await typeCmd(page, 'clear', 'ping -c 2 10.0.1.21');
  await tick(page, 2);
  await pick(page, 'pc-a', '終端機');
  await expect(lines.filter({ hasText: /^\d\d:\d\d:\d\d\.\d{6} IP 10\.0\.1\.22 > 10\.0\.1\.21: ICMP echo request, id \d+, seq 1, length 64$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^\d\d:\d\d:\d\d\.\d{6} IP 10\.0\.1\.21 > 10\.0\.1\.22: ICMP echo reply, id \d+, seq 2, length 64$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^4 packets captured$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^0 packets dropped by kernel$/ })).toHaveCount(1);
  // 沒有 -n：PC-B 的位址要反查，tcpdump 自己送給 DNS 伺服器的 PTR 查詢也被抓到；預設閘道是 _gateway
  await typeCmd(page, 'clear', 'sudo tcpdump -c 8');
  await pick(page, 'pc-b', '終端機');
  await typeCmd(page, 'clear', 'ping -c 1 10.0.1.21');
  await tick(page, 3);
  await pick(page, 'pc-a', '終端機');
  await expect(lines.filter({ hasText: / IP pc-a\.\d+ > 10\.0\.2\.53\.domain: \d+\+ PTR\? 22\.1\.0\.10\.in-addr\.arpa\. \(40\)$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: / IP 10\.0\.2\.53\.domain > pc-a\.\d+: \d+ Refused- 0\/0\/0 \(40\)$/ }).first()).toBeVisible(); // 這台不替人遞迴：REFUSED，- 是沒有 RA
  await expect(lines.filter({ hasText: /ARP, Request who-has _gateway tell pc-a, length 28$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^8 packets captured$/ })).toHaveCount(1);
  // -w：檔案、Ctrl+C 的統計直接接在 ^C 後面（-w 不補換行）；-r 讀回來不用 sudo
  await typeCmd(page, 'clear', 'sudo tcpdump -n -w cap.pcap icmp');
  await expect(lines.filter({ hasText: /^tcpdump: listening on eth0, link-type EN10MB \(Ethernet\), snapshot length 262144 bytes$/ })).toHaveCount(1);
  await pick(page, 'pc-b', '終端機');
  await typeCmd(page, 'clear', 'ping -c 1 10.0.1.21');
  await tick(page, 2);
  await pick(page, 'pc-a', '終端機');
  await page.locator('#panel .term-input').press('Control+c');
  await expect(lines.filter({ hasText: /^\^C2 packets captured$/ })).toHaveCount(1);
  await typeCmd(page, 'ls -l cap.pcap', 'tcpdump -r cap.pcap -n -tt', 'tcpdump -r notes.txt; echo "rc=$?"');
  await expect(lines.filter({ hasText: / 252 Jan  5 \d\d:\d\d cap\.pcap$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^reading from file cap\.pcap, link-type EN10MB \(Ethernet\), snapshot length 262144$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^\d{10}\.\d{6} IP 10\.0\.1\.22 > 10\.0\.1\.21: ICMP echo request, id \d+, seq 1, length 64$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^tcpdump: notes\.txt: Permission denied$/ })).toHaveCount(1);
  // 網站伺服器上抓 HTTP：curl 的要求與 nginx 的回應是真的封包內容（-A 印出文字）；wget 的要求帶 Keep-Alive
  await pick(page, 'new', '終端機');
  await typeCmd(page, 'clear', 'sudo tcpdump -n -c 9 -A tcp port 80');
  await pick(page, 'pc-a', '終端機');
  await typeCmd(page, 'clear', 'curl -s -o /dev/null http://www.corp.local/');
  await tick(page, 1);
  await pick(page, 'new', '終端機');
  await expect(lines.filter({ hasText: / IP 10\.0\.1\.21\.\d+ > 10\.0\.2\.20\.80: Flags \[P\.\], seq 1:78, ack 1, win 502, options \[nop,nop,TS val \d+ ecr \d+\], length 77: HTTP: GET \/ HTTP\/1\.1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^User-Agent: curl\/8\.5\.0$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: / IP 10\.0\.2\.20\.80 > 10\.0\.1\.21\.\d+: Flags \[P\.\], seq 1:425, ack 78, .* length 424: HTTP: HTTP\/1\.1 200 OK$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Server: nginx\/1\.24\.0 \(Ubuntu\)$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^9 packets captured$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', "sudo tcpdump -n -c 2 -A 'tcp[tcpflags] & tcp-push != 0'");
  await pick(page, 'pc-a', '終端機');
  await typeCmd(page, 'clear', 'wget -q -O /dev/null http://www.corp.local/; echo "rc=$?"');
  await expect(lines.filter({ hasText: /^rc=0$/ })).toHaveCount(1);
  await tick(page, 1);
  await pick(page, 'new', '終端機');
  await expect(lines.filter({ hasText: /length 129: HTTP: GET \/ HTTP\/1\.1$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^User-Agent: Wget\/1\.21\.4$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Connection: Keep-Alive$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^2 packets captured$/ })).toHaveCount(1);
  expect(await scan(page, '#panel', 'tcpdump')).toEqual([]);
});

test('ss（iproute2 6.1.0）：在聽的埠是哪個程式要 sudo 才看得到、22 埠是 systemd 先聽著（ssh.socket）；sftp 連進來之後伺服器上是 ESTAB（sshd 兩個程式），離開之後用戶端是 TIME-WAIT；ss -s、一般帳號的 -K', async ({ page }) => {
  await boot(page);
  await open(page, 'l143', false);
  // 檔案伺服器加上 SFTP（TCP 22）；帳號和 FTP 共用
  await page.evaluate(() => {
    const app = window.linkup, d = app.state.devices.srv;
    if (!d.services.some((x) => x.port === 22)) d.services.push({ proto: 'tcp', port: 22, name: 'SCP / SFTP 伺服器' });
    app.paused = true;
    app.changed();
  });
  const lines = page.locator('#panel .term-out .tl');
  await pick(page, 'srv', '終端機');
  // 一般帳號：Process 欄是空的（看不到 root 的程式）；sudo 之後每個埠是哪個程式、哪個 fd
  await typeCmd(page, 'clear', 'ss -tlnp');
  await expect(out(page)).toContainText('Process 欄是空的');
  await typeCmd(page, 'clear', 'sudo ss -tlnp | cat');
  await expect(lines.filter({ hasText: /^LISTEN 0 +4096 +127\.0\.0\.53%lo:53 +0\.0\.0\.0:\* +users:\(\("systemd-resolve",pid=\d+,fd=15\)\) *$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^LISTEN 0 +4096 +0\.0\.0\.0:22 +0\.0\.0\.0:\* +users:\(\("systemd",pid=1,fd=\d+\)\) *$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^LISTEN 0 +32 +\*:21 +\*:\* +users:\(\("vsftpd",pid=\d+,fd=3\)\) *$/ })).toHaveCount(1);
  await typeCmd(page, 'sudo ss -tlp4 sport = :ssh');
  await expect(out(page)).toContainText('22 埠是 systemd 在聽（ssh.socket）');
  // PC 用 sftp 連進來：伺服器上的連線是 sshd 的（特權的那個與登入帳號的子程式），netadmin 的程式 user 看不到
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'sftp netadmin@10.10.99.30', 'yes', 'Fw#Upgrade2026');
  await expect(out(page)).toContainText('Connected to 10.10.99.30.');
  await pick(page, 'srv', '終端機');
  await typeCmd(page, 'clear', 'ss -tnp | cat', 'sudo ss -tnpo | cat', 'sudo ss -tlnp sport = :22 | cat');
  await expect(lines.filter({ hasText: /^ESTAB 0 +0 +10\.10\.99\.30:22 +10\.10\.10\.21:\d+ *$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ESTAB 0 +0 +10\.10\.99\.30:22 +10\.10\.10\.21:\d+ +users:\(\("sshd",pid=\d+,fd=4\),\("sshd",pid=\d+,fd=4\)\) timer:\(keepalive,\d+min,0\) *$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^LISTEN 0 +4096 +0\.0\.0\.0:22 +0\.0\.0\.0:\* +users:\(\("sshd",pid=\d+,fd=3\),\("systemd",pid=1,fd=\d+\)\) *$/ })).toHaveCount(1);
  // 離開：先關的用戶端那一端留在 TIME-WAIT（60 秒）；一般帳號的 -K 被拒絕，又照樣列出來
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'bye');
  await expect(page.locator('#panel .term-line')).toContainText(':~$');
  await typeCmd(page, 'clear', 'ss -tano state time-wait | cat', 'ss -s', 'ss -K state time-wait');
  await expect(lines.filter({ hasText: /^0 +0 +10\.10\.10\.21:\d+ +10\.10\.99\.30:22 +timer:\(timewait,\d+sec,0\) *$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^TCP: +3 \(estab 0, closed 1, orphaned 0, timewait 1\)$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^SOCK_DESTROY answers: Operation not permitted$/ })).toHaveCount(1);
  await expect(out(page)).toContainText('看起來像關掉了，其實一個也沒關');
  expect(await scan(page, '#panel', 'ss')).toEqual([]);
});

test('ps / uptime / free / w / who（procps-ng 4.0.4、coreutils 9.4）：ps 是 tty1 上的 bash 與 ps 自己、sudo ps 在 sudo 開的 pts/0；sftp 連進來之後 ps 看得到 sshd 的三個程式、w 與 uptime 多一個 session（who 照 utmp 沒有）；free 跟 /proc/meminfo 同一份數字，free -s 照模擬時鐘重印到 Ctrl+C', async ({ page }) => {
  await boot(page);
  await open(page, 'l143', false);
  await page.evaluate(() => {
    const app = window.linkup, d = app.state.devices.srv;
    if (!d.services.some((x) => x.port === 22)) d.services.push({ proto: 'tcp', port: 22, name: 'SCP / SFTP 伺服器' });
    app.paused = true;
    app.changed();
  });
  const lines = page.locator('#panel .term-out .tl');
  await pick(page, 'srv', '終端機');
  // 自己的、在這個終端機上的：登入的 bash 與 ps；sudo 開一個新的 pty
  await typeCmd(page, 'clear', 'ps');
  await expect(lines.filter({ hasText: /^ +PID TTY +TIME CMD$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ +\d+ tty1 +00:00:00 (bash|ps)$/ })).toHaveCount(2);
  await typeCmd(page, 'clear', 'sudo ps');
  await expect(lines.filter({ hasText: /^ +\d+ pts\/0 +00:00:00 (sudo|ps)$/ })).toHaveCount(2);
  await typeCmd(page, 'clear', 'ps aux | head -3', 'ps -e --forest -o pid,cmd | tail -5');
  await expect(lines.filter({ hasText: /^USER +PID %CPU %MEM +VSZ +RSS TTY +STAT START +TIME COMMAND$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^root +1 .* Ss .* \/sbin\/init$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ +\d+ +\\_ ps -e --forest -o pid,cmd$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ +\d+ +\\_ tail -5$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ +\d+  \\_ -bash$/ })).toHaveCount(1);
  // 使用者的 systemd --user 比 login 晚啟動：PID 1 的子程式照啟動的時間排，印在最後
  await expect(lines.filter({ hasText: /^ +\d+ \/usr\/lib\/systemd\/systemd --user$/ })).toHaveCount(1);
  // 畫面窄：COMMAND 切在畫面的寬度
  await typeCmd(page, 'clear', 'ps -ef');
  await expect(out(page)).toContainText('最後一欄（COMMAND）切在畫面的寬度');
  // PC 用 sftp 連進來：sshd 的 listener、[priv]、登入帳號的子程式與 sftp-server；w 與 uptime 多一個 session
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'sftp netadmin@10.10.99.30', 'yes', 'Fw#Upgrade2026');
  await expect(out(page)).toContainText('Connected to 10.10.99.30.');
  await pick(page, 'srv', '終端機');
  await typeCmd(page, 'clear', 'ps -e --forest -o user,cmd | grep -A3 listener', 'w | cat', 'who', 'uptime');
  await expect(lines.filter({ hasText: /^root +sshd: \/usr\/sbin\/sshd -D \[listener\] 0 of 10-100 startups$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^root +\\_ sshd: netadmin \[priv\]$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^netadmin +\\_ sshd: netadmin@notty$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^netadmin +\\_ \/usr\/lib\/openssh\/sftp-server$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^netadmin +10\.10\.10\.21 +\d\d:\d\d .* sshd: netadmin \[priv\]$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^user +tty1 +\d{4}-\d\d-\d\d \d\d:\d\d$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ \d\d:\d\d:\d\d up .*,  2 users,  load average: / })).toHaveCount(2);
  // free 與 /proc/meminfo；free -s 1 照模擬時鐘再印一次，Ctrl+C 停（結束狀態 130）
  await typeCmd(page, 'clear', 'free', 'grep MemTotal /proc/meminfo', 'cat /proc/loadavg');
  const total = (await lines.filter({ hasText: /^Mem:/ }).first().innerText()).split(/\s+/)[1];
  await expect(lines.filter({ hasText: new RegExp(`^MemTotal: +${total} kB$`) })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^\d+\.\d\d \d+\.\d\d \d+\.\d\d \d+\/\d+ \d+$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'free -m -s 1');
  await expect(lines.filter({ hasText: /^Mem:/ })).toHaveCount(1);
  await tick(page, 1);
  await expect(lines.filter({ hasText: /^Mem:/ })).toHaveCount(2);
  await page.locator('#panel .term-input').press('Control+c');
  await typeCmd(page, 'echo $?');
  await expect(lines.filter({ hasText: /^130$/ })).toHaveCount(1);
  expect(await scan(page, '#panel', 'ps')).toEqual([]);
});

test('lsb_release 與 hostnamectl（systemd 255）：hostnamectl 的表格（直立式的 PowerEdge 照 DMI 的 chassis type 算 desktop、韌體的日期與年紀）；一般帳號改名稱被 polkit 擋下；sudo hostnamectl hostname 改 /etc/hostname 與核心的名稱，提示字元要重新開機才變，/etc/hosts 沒有跟著改所以 sudo 抱怨；/etc/machine-info、/sys/class/dmi/id', async ({ page }) => {
  await boot(page);
  await open(page, 'l143');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl');
  await pick(page, 'srv', '終端機');
  // lsb-release-minimal 只要輸出是終端機就在 stderr 印 No LSB modules（-cs 也印）；接到管線或 $( ) 裡就沒有
  await typeCmd(page, 'clear', 'lsb_release -a', 'lsb_release -cs', 'echo "[$(lsb_release -cs)]"');
  await expect(lines.filter({ hasText: /^No LSB modules are available\.$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: /^\[noble\]$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Description:\s+Ubuntu 24\.04\.1 LTS$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^noble$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'hostnamectl | cat');
  await expect(lines.filter({ hasText: /^ Static hostname: srv$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ +Chassis: desktop 🖥️$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ +Machine ID: [0-9a-f]{32}$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ +Kernel: Linux 6\.8\.0-45-generic$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ +Hardware Model: PowerEdge T150$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ +Firmware Age: \d+y( \d+month)?( \d+w)?( \d+d)?$/ })).toHaveCount(1);
  const mid = (await lines.filter({ hasText: /Machine ID:/ }).innerText()).trim().split(' ').at(-1);
  await typeCmd(page, 'clear', 'cat /etc/machine-id', 'hostnamectl set-hostname files01');
  await expect(lines.filter({ hasText: new RegExp(`^${mid}$`) })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Could not set static hostname: Interactive authentication required\.$/ })).toHaveCount(1);
  await expect(out(page)).toContainText('前面加 sudo');
  // root 改：/etc/hostname 與核心的名稱馬上換；提示字元的名稱是 bash 登入時讀的
  await typeCmd(page, 'clear', 'sudo hostnamectl hostname "Files 01"', 'hostname', 'cat /etc/hostname', 'hostnamectl --pretty', 'cat /etc/machine-info');
  await expect(lines.filter({ hasText: /^Files01$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: /^Files 01$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^PRETTY_HOSTNAME="Files 01"$/ })).toHaveCount(1);
  await expect(page.locator('#panel .prompt')).toContainText('user@srv:~$');
  await typeCmd(page, 'clear', 'echo "h=$HOSTNAME"', 'sudo true');
  await expect(lines.filter({ hasText: /^h=srv$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^sudo: unable to resolve host Files01: Temporary failure in name resolution$/ })).toHaveCount(1);
  // 序號只有 root 讀得到
  await typeCmd(page, 'clear', 'cat /sys/class/dmi/id/product_serial', 'sudo cat /sys/class/dmi/id/product_serial');
  await expect(lines.filter({ hasText: /^cat: \/sys\/class\/dmi\/id\/product_serial: Permission denied$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^[0-9B-DF-HJ-NP-TV-Z]{7}$/ })).toHaveCount(1);
  // 重新開機之後：提示字元是新的名稱，boot_id 換了，machine-id 一樣
  await typeCmd(page, 'clear', 'cat /proc/sys/kernel/random/boot_id');
  const boot1 = await lines.filter({ hasText: /^[0-9a-f-]{36}$/ }).innerText();
  await page.evaluate(() => { window.linkup.togglePower('srv'); window.linkup.tick(2); window.linkup.togglePower('srv'); window.linkup.tick(200); });
  await pick(page, 'srv', '終端機');
  await expect(page.locator('#panel .prompt')).toContainText('user@Files01:~$');
  await typeCmd(page, 'clear', 'cat /proc/sys/kernel/random/boot_id /etc/machine-id', 'hostnamectl hostname', 'echo "h=$HOSTNAME"');
  await expect(lines.filter({ hasText: /^h=Files01$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^[0-9a-f-]{36}$/ })).not.toHaveText(boot1);
  await expect(lines.filter({ hasText: new RegExp(`^${mid}$`) })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Files01$/ })).toHaveCount(1);
  expect(await scan(page, '#panel', 'hostnamectl')).toEqual([]);
});

test('journalctl（systemd 255）：輸出超過一頁交給 less（空白鍵、G、q）；--list-boots；sftp 打錯一次密碼再登入，sshd、PAM、logind 與 netadmin 自己的 user@1001.service 都記進 journal；sudo 的 COMMAND 與 hostnamed；-f 到 Ctrl+C；--rotate 要 root、--vacuum-time 刪封存的', async ({ page }) => {
  await boot(page);
  await open(page, 'l143');
  await page.evaluate(() => {
    const app = window.linkup, d = app.state.devices.srv;
    if (!d.services.some((x) => x.port === 22)) d.services.push({ proto: 'tcp', port: 22, name: 'SCP / SFTP 伺服器' });
    app.paused = true;
    app.changed();
  });
  const lines = page.locator('#panel .term-out .tl'), input = page.locator('#panel .term-input');
  await pick(page, 'srv', '終端機');
  // 到終端機：systemd 交給 less（LESS=FRSXMK），最後一行是提示
  await typeCmd(page, 'clear', 'journalctl');
  await expect(lines.last()).toHaveText(/^lines 1-\d+$/);
  await expect(input).toHaveAttribute('placeholder', /less/);
  await input.press(' ');
  await expect(lines.last()).toHaveText(/^lines \d+-\d+$/);
  await input.press('G');
  await expect(lines.last()).toHaveText(/^lines \d+-(\d+)\/\1 \(END\)$/);
  // 太長的行切在畫面的寬度（S），不換行
  await expect(lines.nth(-2)).toHaveText(/^Jan 05 \d\d:\d\d:\d\d srv /);
  expect(await lines.nth(-2).innerText()).not.toContain('\n');
  await input.press('q');
  await expect(out(page)).toContainText('輸出超過一頁');
  await expect(page.locator('#panel .prompt')).toContainText('user@srv:~$');
  // 兩次開機：安裝那一次（apt upgrade 之後 sudo reboot）與現在這一次
  await typeCmd(page, 'clear', 'journalctl --list-boots | cat', 'journalctl -b -1 -k -n 1 -r -o cat | cat', 'journalctl -b -1 -t sudo -o cat | cat');
  await expect(lines.filter({ hasText: /^IDX BOOT ID +FIRST ENTRY +LAST ENTRY$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ *-1 [0-9a-f]{32} \w{3} \d{4}-\d\d-\d\d \d\d:\d\d:\d\d CST / })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ +user : TTY=tty1 ; PWD=\/home\/user ; USER=root ; COMMAND=\/usr\/sbin\/reboot$/ })).toHaveCount(1);
  // PC 用 sftp 連進來：先打錯一次密碼
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'sftp netadmin@10.10.99.30', 'yes', 'wrongpass', 'Fw#Upgrade2026');
  await expect(out(page)).toContainText('Connected to 10.10.99.30.');
  await pick(page, 'srv', '終端機');
  await typeCmd(page, 'clear', 'journalctl -u ssh -o cat | cat', 'ps -u netadmin -o pid,cmd | cat');
  await expect(lines.filter({ hasText: /^Server listening on (0\.0\.0\.0|::) port 22\.$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: /^Failed password for netadmin from 10\.10\.10\.21 port \d+ ssh2$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Accepted password for netadmin from 10\.10\.10\.21 port \d+ ssh2$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ +\d+ \/usr\/lib\/systemd\/systemd --user$/ })).toHaveCount(1);
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'bye');
  await tick(page, 12);
  await pick(page, 'srv', '終端機');
  await typeCmd(page, 'clear', 'journalctl -S -1min -o cat | grep -E "session|user@1001"');
  await expect(lines.filter({ hasText: /^New session 2 of user netadmin\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Started user@1001\.service - User Manager for UID 1001\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Removed session 2\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Stopped user@1001\.service - User Manager for UID 1001\.$/ })).toHaveCount(1);
  // sudo：COMMAND 那一行、PAM 的 session 包住 hostnamed 自己的紀錄；alert 的是找不到的指令
  await typeCmd(page, 'clear', 'sudo hostnamectl set-location "Rack 3"', 'sudo nosuchcmd', 'journalctl -n 8 -o cat | cat', 'journalctl -p alert -n 1 -o cat | cat');
  await expect(lines.filter({ hasText: /^ +user : TTY=tty1 ; PWD=\/home\/user ; USER=root ; COMMAND=\/usr\/bin\/hostnamectl set-location Rack 3$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Changed location to 'Rack 3'$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Started systemd-hostnamed\.service - Hostname Service\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ +user : command not found ; TTY=tty1 ; PWD=\/home\/user ; USER=root ; COMMAND=nosuchcmd$/ })).toHaveCount(2);
  // -f：一直等新的紀錄，Ctrl+C 結束（130）
  await typeCmd(page, 'clear', 'journalctl -f -n 1');
  await expect(input).toHaveAttribute('placeholder', 'Ctrl+C 停止');
  await input.press('Control+c');
  await typeCmd(page, 'echo "rc=$?"');
  await expect(lines.filter({ hasText: /^rc=130$/ })).toHaveCount(1);
  // 檔案：--rotate 要連 journald（只有 root）；封存之後 --vacuum-time 刪掉
  await typeCmd(page, 'clear', 'journalctl --rotate', 'sudo journalctl --rotate', 'journalctl --disk-usage');
  await expect(lines.filter({ hasText: /^Failed to connect to \/run\/systemd\/journal\/io\.systemd\.journal: Permission denied$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Archived and active journals take up 48\.0M in the file system\.$/ })).toHaveCount(1);
  await tick(page, 2);
  await typeCmd(page, 'clear', 'sudo journalctl --vacuum-time=1s');
  await expect(lines.filter({ hasText: /^Deleted archived journal \/var\/log\/journal\/[0-9a-f]{32}\/system@[0-9a-f]{32}-0000000000000001-[0-9a-f]{16}\.journal \(8\.0M\)\.$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Vacuuming done, freed 24\.0M of archived journals from \/var\/log\/journal\/[0-9a-f]{32}\.$/ })).toHaveCount(1);
  expect(await scan(page, '#panel', 'journalctl')).toEqual([]);
});

test('iptables 1.8.10（nf_tables）與 dmesg：一般帳號不行；加了 LOG 與 DROP 之後 pc1 ping 不到、計數器在走、核心的紀錄有 PING-IN；iptables-save 存檔再 restore 回來', async ({ page }) => {
  await boot(page);
  await open(page, 'l143');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl');
  await pick(page, 'srv', '終端機');
  await typeCmd(page, 'clear', 'iptables -L', 'dmesg | tail -1');
  await expect(lines.filter({ hasText: /^iptables v1\.8\.10 \(nf_tables\): .*you must be root/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^dmesg: read kernel buffer failed: Operation not permitted$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'sudo iptables -A INPUT -p icmp -j LOG --log-prefix "PING-IN: "', 'sudo iptables -A INPUT -p icmp -j DROP', 'sudo iptables -S INPUT');
  await expect(lines.filter({ hasText: /^-A INPUT -p icmp -j LOG --log-prefix "PING-IN: "$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^-A INPUT -p icmp -j DROP$/ })).toHaveCount(1);
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'ping -c 1 -W 1 10.10.99.30');
  await tick(page, 3);
  await expect(out(page)).toContainText('1 packets transmitted, 0 received, 100% packet loss');
  await expect(out(page)).toContainText('iptables：INPUT 鏈的第 2 條規則（-A INPUT -p icmp -j DROP）');
  await pick(page, 'srv', '終端機');
  await typeCmd(page, 'clear', 'sudo iptables -L INPUT -v -n --line-numbers', 'sudo dmesg | tail -1');
  await expect(lines.filter({ hasText: /^num +pkts bytes target +prot opt in +out +source +destination/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^2 +1 +84 DROP +1 +-- +\* +\* +0\.0\.0\.0\/0 +0\.0\.0\.0\/0/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^\[ *\d+\.\d{6}\] PING-IN: IN=eth0 OUT= MAC=[0-9a-f:]{41} SRC=10\.10\.10\.21 DST=10\.10\.99\.30 LEN=84 / })).toHaveCount(1);
  // 存檔、清掉、再載入：規則回來（計數器從存檔裡的數字開始）
  await typeCmd(page, 'clear', 'sudo iptables-save > rules.v4', 'sudo iptables -F', 'sudo iptables -S INPUT', 'sudo iptables-restore < rules.v4', 'sudo iptables -S INPUT');
  await expect(lines.filter({ hasText: /^-P INPUT ACCEPT$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: /^-A INPUT -p icmp -j DROP$/ })).toHaveCount(1);
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'ping -c 1 -W 1 10.10.99.30');
  await tick(page, 3);
  await expect(out(page)).toContainText('100% packet loss');
  expect(await scan(page, '#panel', 'iptables')).toEqual([]);
});

test('nft（nftables 1.0.9）：自己的 inet 表擋 FTP（reject）、-a 印 handle、照 handle 刪掉；錯誤訊息的 ^^^ 指著寫錯的地方；iptables 的規則 nft 也看得到', async ({ page }) => {
  await boot(page);
  await open(page, 'l143');
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl');
  await pick(page, 'srv', '終端機');
  await typeCmd(page, 'clear', 'nft list ruleset');
  await expect(lines.filter({ hasText: /^Operation not permitted \(you must be root\)$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'sudo nft add table inet t', "sudo nft 'add chain inet t in { type filter hook input priority 0; policy accept; }'", 'sudo nft add rule inet t in tcp dport 21 counter reject',
    'sudo nft add rule inet t in tcp dport 22 acept', 'sudo nft -a list table inet t');
  await expect(lines.filter({ hasText: /^Error: syntax error, unexpected newline$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^add rule inet t in tcp dport 22 acept$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ +\^$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^table inet t \{ # handle \d+$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^\t\ttcp dport 21 counter packets 0 bytes 0 reject # handle \d+$/ })).toHaveCount(1);
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'nc -zv -w 2 10.10.99.30 21');
  await tick(page, 3);
  await expect(out(page)).toContainText('Connection refused');
  await pick(page, 'srv', '終端機');
  const h = await page.evaluate(() => { const t = window.linkup.state.devices.srv.netfilter.inet.t; return t.chains[0].rules[0].h; });
  await typeCmd(page, 'clear', 'sudo nft list chain inet t in', `sudo nft delete rule inet t in handle ${h}`, 'sudo iptables -A INPUT -p tcp --dport 69 -j ACCEPT', 'sudo iptables -A INPUT -p icmp -j LOG', 'sudo nft list chain ip filter INPUT');
  await expect(lines.filter({ hasText: /^\t\ttcp dport 21 counter packets 1 bytes \d+ reject$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^\t\ttcp dport 69 counter packets 0 bytes 0 accept$/ })).toHaveCount(1);
  // -j LOG 在核心裡是 xt 的運算式：nft 先在 stderr 警告（印在表格前面）
  const warn = lines.filter({ hasText: /^# Warning: table ip filter is managed by iptables-nft, do not touch!$/ });
  await expect(warn).toHaveCount(1);
  await expect(warn.locator('xpath=following-sibling::div[1]')).toHaveText('table ip filter {');
  await expect(lines.filter({ hasText: /^\t\tip protocol icmp counter packets 0 bytes 0 log$/ })).toHaveCount(1);
  await pick(page, 'pc1', '終端機');
  await typeCmd(page, 'clear', 'nc -zv -w 2 10.10.99.30 21');
  await tick(page, 3);
  await expect(out(page)).toContainText('succeeded!');
  expect(await scan(page, '#panel', 'nft')).toEqual([]);
});

test('ufw 0.36.2：要 sudo；enable 之後 pc 連不到 80（說明講 ufw 的 Default: deny 與怎麼放行），allow 80/tcp 就通；delete 編號要回答 y；/etc/ufw 的檔案要 sudo；重新開機照樣載入', async ({ page }) => {
  await boot(page);
  await open(page, 'l205', false);
  await page.evaluate(() => { window.linkup.paused = true; });
  const lines = page.locator('#panel .term-out .tl'), input = page.locator('#panel .term-input');
  await pick(page, 'web', '終端機');
  await typeCmd(page, 'clear', 'ufw status', 'sudo ufw status', 'sudo ufw app list', 'sudo ufw enable', 'sudo ufw status verbose');
  await expect(lines.filter({ hasText: /^ERROR: You need to be root to run this script$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Status: inactive$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ +Nginx Full$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Firewall is active and enabled on system startup$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Default: deny \(incoming\), allow \(outgoing\), disabled \(routed\)$/ })).toHaveCount(1);
  await pick(page, 'pc', '終端機');
  await typeCmd(page, 'clear', "curl -sS -m 3 -o /dev/null -w '%{http_code}\\n' http://192.0.2.10/");
  await tick(page, 5);
  await expect(out(page)).toContainText(/curl: \(28\) Connection timed out after 30\d\d milliseconds/);
  await expect(out(page)).toContainText('這台的 ufw 啟用中：沒有放行它的規則');
  await expect(out(page)).toContainText('要放行：sudo ufw allow 80/tcp');
  await pick(page, 'web', '終端機');
  await typeCmd(page, 'clear', 'sudo ufw allow 80/tcp', 'sudo ufw status numbered');
  await expect(lines.filter({ hasText: /^Rule added \(v6\)$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^\[ 1\] 80\/tcp +ALLOW IN +Anywhere +$/ })).toHaveCount(1);
  await pick(page, 'pc', '終端機');
  await typeCmd(page, 'clear', "curl -sS -m 3 -o /dev/null -w '%{http_code}\\n' http://192.0.2.10/");
  await tick(page, 2);
  await expect(lines.filter({ hasText: /^200$/ })).toHaveCount(1);
  // ufw 自己下的 iptables 規則；用編號刪要回答 y|n（提示字元換成問題）
  await pick(page, 'web', '終端機');
  await typeCmd(page, 'clear', 'sudo iptables -S ufw-user-input', 'cat /etc/ufw/user.rules', 'sudo grep tuple /etc/ufw/user.rules', 'sudo ufw delete 2');
  await expect(lines.filter({ hasText: /^-A ufw-user-input -p tcp -m tcp --dport 80 -j ACCEPT$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^cat: \/etc\/ufw\/user\.rules: Permission denied$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^### tuple ### allow tcp 80 0\.0\.0\.0\/0 any 0\.0\.0\.0\/0 in$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^ allow 80\/tcp$/ })).toHaveCount(1);
  await expect(page.locator('#panel .prompt')).toHaveText('Proceed with operation (y|n)?');
  await input.fill('y');
  await input.press('Enter');
  await expect(lines.filter({ hasText: /^Proceed with operation \(y\|n\)\? y$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Rule deleted \(v6\)$/ })).toHaveCount(1);
  await expect(page.locator('#panel .prompt')).toContainText('user@web:~$');
  await typeCmd(page, 'clear', 'sudo ufw show listening');
  await expect(lines.filter({ hasText: /^ +80 \* \(nginx\)$/ })).toHaveCount(2);
  await expect(lines.filter({ hasText: /^ +\[ 1\] allow 80\/tcp$/ })).toHaveCount(1);
  // 重新開機：ufw.service 照 /etc/ufw 再載入一次
  await page.evaluate(() => { const app = window.linkup; app.togglePower('web', true); app.tick(5); app.togglePower('web', true); app.tick(200); });
  await pick(page, 'web', '終端機');
  await typeCmd(page, 'clear', 'sudo ufw status', 'sudo journalctl -b -u ufw -o cat | cat');
  await expect(lines.filter({ hasText: /^80\/tcp +ALLOW +Anywhere +$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^Finished ufw\.service - Uncomplicated firewall\.$/ })).toHaveCount(1);
  expect(await scan(page, '#panel', 'ufw')).toEqual([]);
});

test('IPv4 的分段與路徑 MTU：Branch-RT 往外只有 1200，PC 第一個 ping 收到 Frag needed、核心記下 1200（ip route get 印 cache expires … mtu 1200），之後自己切成兩片；Wireshark 把兩片拼回來', async ({ page }) => {
  await boot(page);
  await open(page, 'l76', false);
  await pick(page, 'br', 'CLI');
  await typeCmd(page, 'enable', 'configure terminal', 'interface gi0/0/0', 'ip mtu 1200', 'end');
  await pick(page, 'pc', '封包擷取');
  await page.locator('#panel button', { hasText: '開始擷取' }).click();
  await pick(page, 'pc', '終端機');
  await typeCmd(page, 'ping -c 2 -s 1372 203.0.113.17');
  await tick(page, 3);
  await expect(out(page)).toContainText('From 10.2.0.1 icmp_seq=1 Frag needed and DF set (mtu = 1200)');
  await expect(out(page)).toContainText('1380 bytes from 203.0.113.17: icmp_seq=2 ttl=254');
  await typeCmd(page, 'ip route get 203.0.113.17', 'ping -c 1 -M do -s 1372 203.0.113.17');
  const tl = out(page).locator('.tl');
  await expect(tl.filter({ hasText: /^203\.0\.113\.17 via 10\.2\.0\.1 dev eth0 src 10\.2\.0\.50 uid 1000\s*$/ })).toHaveCount(1);
  await expect(tl.filter({ hasText: /cache expires 5\d\dsec mtu 1200/ })).toHaveCount(1);
  await expect(out(page)).toContainText('ping: local error: message too long, mtu=1200');
  await typeCmd(page, 'sudo ip route flush cache', 'ip route show cache', 'ip route get 203.0.113.17');
  await expect(tl.filter({ hasText: /^203\.0\.113\.17 via 10\.2\.0\.1 dev eth0 src 10\.2\.0\.50 uid 1000\s*$/ })).toHaveCount(2);
  await expect(tl.filter({ hasText: /cache expires/ })).toHaveCount(1); // flush 之後 show cache 什麼都沒有，ip route get 只剩 cache
  await pick(page, 'pc', '封包擷取');
  const rows = page.locator('#panel .cap-row');
  const frag = rows.filter({ hasText: /Fragmented IP protocol \(proto=ICMP 1, off=0, ID=[0-9a-f]{4}\) \[Reassembled in #\d+\]/ });
  await expect(frag).toHaveCount(1);
  await expect(rows.filter({ hasText: /Destination unreachable \(Fragmentation needed\)/ })).toHaveCount(1);
  await frag.first().click();
  await expect(page.locator('#panel .cap-layer').filter({ hasText: '[Reassembled IPv4 in frame]' })).toHaveCount(1);
  expect(await scan(page, '#panel', 'IPv4 分段')).toEqual([]);
});

test('HTTPS 憑證：FortiGate 的 Fortinet_GUI_Server 的 SAN 是介面的 IP（curl -v 印 matched cert\'s IP address!）', async ({ page }) => {
  await boot(page);
  await open(page, 'l147');
  await pick(page, 'amy', '終端機');
  await typeCmd(page, 'curl -kv https://192.168.1.1');
  await expect(out(page)).toContainText('*  subjectAltName: host "192.168.1.1" matched cert\'s IP address!');
  await expect(out(page)).toContainText('*  subject: CN=FortiGate');
});

test('curl -v 的 subject / issuer 照憑證裡的 DN（公開 CA 的根憑證是 C=US; O=DigiCert Inc; OU=www.digicert.com; CN=…）', async ({ page }) => {
  await boot(page);
  await open(page, 'l147');
  await pick(page, 'amy', '終端機');
  await typeCmd(page, 'curl -sv -o /dev/null https://www.example.com');
  await expect(out(page)).toContainText('*  subject: CN=www.example.com');
  await expect(out(page)).toContainText('*  issuer: C=US; O=DigiCert Inc; OU=www.digicert.com; CN=DigiCert Global Root G2');
});

test('dhcpcd 10.0.6：Ubuntu 24.04 沒有 dhclient；sudo dhcpcd 照模擬時間印要位址的過程，拿到位址回到提示字元，-U 看租約、-k 歸還、Ctrl+C 停掉', async ({ page }) => {
  await boot(page);
  await open(page, 'l04');
  await pick(page, 'pc-1', '終端機');
  // 沒有裝 isc-dhcp-client：command-not-found 的建議
  await typeCmd(page, 'dhclient -v eth0');
  await expect(out(page)).toContainText("Command 'dhclient' not found, but can be installed with:");
  await expect(out(page)).toContainText('sudo apt install isc-dhcp-client');
  await typeCmd(page, 'clear', 'dhcpcd eth0');
  await expect(out(page)).toContainText('main: pidfile_lock: /run/dhcpcd/eth0.pid: No such file or directory');
  // 一行一行照時間印：DHCP 的租約、路由；RA 還沒來就已經有 IPv4 位址，回到提示字元。
  // 模擬時鐘只照 tick 走：真的時間跑得慢的機器上，dhcpcd 可能在檢查「還沒拿到租約」之前就拿到位址了
  await page.evaluate(() => { window.linkup.paused = true; });
  await typeCmd(page, 'clear', 'sudo dhcpcd eth0');
  await expect(out(page)).toContainText('dhcpcd-10.0.6 starting');
  await expect(out(page)).toContainText('eth0: IAID ');
  await expect(out(page)).not.toContainText('eth0: leased');
  for (let k = 0; k < 8; k++) await tick(page, 0.25);
  await expect(out(page)).toContainText('eth0: offered 192.168.50.100 from 192.168.50.1');
  await expect(out(page)).toContainText('eth0: leased 192.168.50.100 for 86400 seconds');
  await expect(out(page)).toContainText('eth0: adding default route via 192.168.50.1');
  await expect(out(page)).toContainText('dhcpcd 留在背景');
  await typeCmd(page, 'clear', 'echo $?', 'dhcpcd -U eth0');
  await expect(out(page)).toContainText('reason=BOUND');
  await expect(out(page)).toContainText('ip_address=192.168.50.100');
  await expect(out(page)).toContainText('dhcp_lease_time=86400');
  // RS 四次都沒有回應（這一關沒有 IPv6）：之後的訊息只在 journal
  await tick(page, 15);
  await typeCmd(page, 'clear', 'journalctl -t dhcpcd --no-pager');
  await expect(out(page)).toContainText('eth0: no IPv6 Routers available');
  await expect(out(page)).toContainText('control command: dhcpcd -U eth0');
  // -k：送 SIGALRM 給在背景的那一個（要 root），它歸還租約之後結束
  await typeCmd(page, 'clear', 'dhcpcd -k eth0');
  await expect(out(page)).toContainText('kill: Operation not permitted');
  await typeCmd(page, 'clear', 'sudo dhcpcd -k eth0');
  for (let k = 0; k < 8; k++) await tick(page, 0.25);
  await expect(out(page)).toContainText(/sending signal ALRM to pid \d+/);
  await expect(out(page)).toContainText(/waiting for pid \d+ to exit/);
  await typeCmd(page, 'clear', 'ip -4 -br addr show eth0', 'sudo dhcpcd -x eth0');
  await expect(out(page)).not.toContainText('192.168.50.100');
  await expect(out(page)).toContainText('dhcpcd is not running');
  // 新的位址要先做 ARP 探測；Ctrl+C：dhcpcd 接住 SIGINT，停掉網卡才結束
  await typeCmd(page, 'clear', 'sudo dhcpcd -4 eth0');
  for (let k = 0; k < 6; k++) await tick(page, 0.25);
  await expect(out(page)).toContainText('eth0: probing address 192.168.50.100/24');
  await page.locator('#panel .term-input').press('Control+c');
  for (let k = 0; k < 4; k++) await tick(page, 0.25);
  await expect(out(page)).toContainText('received SIGINT, stopping');
  await expect(out(page)).toContainText('eth0: removing interface');
  await expect(out(page)).toContainText('dhcpcd exited');
  // 接住 SIGINT、自己結束的：結束狀態 1（不是被訊號殺掉的 130）。clear 會把 $? 變成 0，所以直接 echo
  await typeCmd(page, 'echo $?');
  await expect(page.locator('#panel .term-out > *').filter({ hasText: /^1$/ })).toHaveCount(1);
});

test('dhcpcd：只有 IPv6 的網路（RA 的 A 旗標）照樣拿到 SLAAC 位址回到提示字元；-t 5 拿不到位址 timed out', async ({ page }) => {
  await boot(page);
  await open(page, 'l51');
  await pick(page, 'pc1', '終端機');
  // RS 之前等 0 – 1 秒，路由器 0.5 秒之內回 RA
  await typeCmd(page, 'sudo dhcpcd eth0');
  for (let k = 0; k < 8; k++) await tick(page, 0.25);
  await expect(out(page)).toContainText(/eth0: Router Advertisement from fe80::/);
  await expect(out(page)).toContainText(/eth0: adding address 2001:db8:10:0:[0-9a-f:]+\/64/);
  await expect(out(page)).toContainText(/eth0: adding default route via fe80::/);
  await expect(out(page)).toContainText('dhcpcd 留在背景');
  // 已經在跑：新的 dhcpcd 只是把指令送過去
  await typeCmd(page, 'clear', 'sudo dhcpcd eth0');
  await expect(out(page)).toContainText('sending commands to dhcpcd process');
  await typeCmd(page, 'clear', 'sudo dhcpcd -x eth0', 'sudo dhcpcd -4 -t 5 eth0');
  await expect(out(page)).toContainText(/sending signal TERM to pid \d+/);
  for (let k = 0; k < 24; k++) await tick(page, 0.25);
  await expect(out(page)).toContainText('timed out');
  await typeCmd(page, 'echo $?');
  await expect(page.locator('#panel .term-out > *').filter({ hasText: /^1$/ })).toHaveCount(1);
});

test('lsof 4.95.0：一般帳號的 -i 什麼都沒有（結束碼 1，說明要 sudo）、-p 1 是 Permission denied；sudo 之後 nginx 的五個程式拿著同一個 socket、-t -c 只印 PID、-a 的條件全部要對、誰開著 /var/log/syslog', async ({ page }) => {
  await boot(page);
  await open(page, 'l205');
  await pick(page, 'web', '終端機');
  const lines = page.locator('#panel .term-out .tl');
  await typeCmd(page, 'lsof -i', 'echo $?');
  await expect(out(page)).toContainText('一般帳號的 lsof 只看得到自己的程式開的 socket');
  await expect(page.locator('#panel .term-out > *').filter({ hasText: /^1$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'lsof -p 1');
  await expect(lines.filter({ hasText: /^systemd +1 root +cwd +unknown +\/proc\/1\/cwd \(readlink: Permission denied\)$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^systemd +1 root NOFD +\/proc\/1\/fd \(opendir: Permission denied\)$/ })).toHaveCount(1);
  // master（root）與四個 worker（www-data）：fd 5 是同一個 socket（DEVICE 一樣）
  await typeCmd(page, 'clear', 'sudo lsof -i -sTCP:LISTEN');
  await expect(lines.filter({ hasText: /^COMMAND +PID +USER +FD +TYPE DEVICE SIZE\/OFF NODE NAME$/ })).toHaveCount(1);
  const http = lines.filter({ hasText: /^nginx +\d+ +(root|www-data) +5u +IPv4 +\d+ +0t0 +TCP \*:http \(LISTEN\)$/ });
  await expect(http).toHaveCount(5);
  expect(new Set(await http.evaluateAll((es) => es.map((e) => e.textContent.trim().split(/\s+/)[5]))).size).toBe(1);
  await expect(lines.filter({ hasText: /^nginx +\d+ +www-data +8u +IPv6 +\d+ +0t0 +TCP \*:https \(LISTEN\)$/ })).toHaveCount(4);
  await typeCmd(page, 'clear', 'sudo lsof -t -c nginx');
  await expect(lines.filter({ hasText: /^\d+$/ })).toHaveCount(5);
  // -a：條件全部要對（nginx、root、fd 0 – 4），只剩 master 的 stdin、stdout 與紀錄檔
  await typeCmd(page, 'clear', 'sudo lsof -a -c nginx -u root -d 0-4');
  await expect(lines.filter({ hasText: /^nginx +\d+ root +0u +CHR +1,3 +0t0 +5 \/dev\/null$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^nginx +\d+ root +3w +REG +252,0 +\d+ +\d+ \/var\/log\/nginx\/access\.log$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^nginx / })).toHaveCount(5);
  await typeCmd(page, 'clear', 'sudo lsof /var/log/syslog');
  await expect(lines.filter({ hasText: /^rsyslogd +\d+ +syslog +7w +REG +252,0 +\d+ +\d+ \/var\/log\/syslog$/ })).toHaveCount(1);
  expect(await scan(page, '#panel', 'lsof')).toEqual([]);
});

// 模擬時鐘只照 tick 走：一次 0.25 秒，直到終端機印出 text
async function tickUntil(page, text, max = 400) {
  for (let k = 0; k < max; k++) {
    if (await out(page).evaluate((e, t) => e.textContent.includes(t), text)) return;
    await tick(page, 0.25);
  }
}

test('nmap 7.94：一般帳號是 connect() 掃描（conn-refused）；sudo -sV 認得出 nginx、MAC 位址的廠商；-sn 掃整個網段、-oN 存檔；--stats-every 照模擬時間印進度；Ctrl+C 停掉是 130', async ({ page }) => {
  await boot(page);
  await open(page, 'l20');
  await page.evaluate(() => { window.linkup.paused = true; });
  await pick(page, 'hq-pc', '終端機');
  const lines = page.locator('#panel .term-out .tl');
  await typeCmd(page, 'nmap 10.1.0.10');
  await expect(out(page)).toContainText('模擬時間暫停中：nmap 的探測照模擬時鐘送');
  await tickUntil(page, 'Nmap done');
  await expect(lines.filter({ hasText: /^Starting Nmap 7\.94SVN \( https:\/\/nmap\.org \) at 2026-\d\d-\d\d \d\d:\d\d CST$/ })).toHaveCount(1);
  await expect(out(page)).toContainText('Not shown: 998 closed tcp ports (conn-refused)');
  await expect(lines.filter({ hasText: /^80\/tcp +open +http$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^MAC Address: / })).toHaveCount(0);
  await expect(lines.filter({ hasText: /^Nmap done: 1 IP address \(1 host up\) scanned in \d+\.\d\d seconds$/ })).toHaveCount(1);
  // root：SYN 掃描、服務偵測（nginx 的版本）、同一個網段的 MAC 位址與廠商
  await typeCmd(page, 'clear', 'sudo nmap -sV -p 22,80,443 10.1.0.10');
  await tickUntil(page, 'Nmap done');
  await expect(lines.filter({ hasText: /^PORT +STATE +SERVICE +VERSION$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^22\/tcp +closed +ssh$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^80\/tcp +open +http +nginx 1\.24\.0 \(Ubuntu\)$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^443\/tcp +open +ssl\/http +nginx 1\.24\.0 \(Ubuntu\)$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^MAC Address: [0-9A-F:]{17} \(Dell\)$/ })).toHaveCount(1);
  await expect(out(page)).toContainText('Service detection performed. Please report any incorrect results at https://nmap.org/submit/ .');
  // -sn：整個 /24 用 ARP 問；-oN 存的檔案有開頭與結尾的註解
  await typeCmd(page, 'clear', 'sudo nmap -sn -oN sweep.txt 10.1.0.0/24');
  await tickUntil(page, 'Nmap done');
  await expect(lines.filter({ hasText: /^Nmap done: 256 IP addresses \(3 hosts up\) scanned in \d+\.\d\d seconds$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^MAC Address: [0-9A-F:]{17} \(Fortinet\)$/ })).toHaveCount(1);
  await typeCmd(page, 'clear', 'cat sweep.txt');
  await expect(lines.filter({ hasText: /^# Nmap 7\.94SVN scan initiated .* as: nmap -sn -oN sweep\.txt 10\.1\.0\.0\/24$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^# Nmap done at .* -- 256 IP addresses \(3 hosts up\) scanned in \d+\.\d\d seconds$/ })).toHaveCount(1);
  // --stats-every：UDP 掃描很慢（Linux 每秒只回一個 Port Unreachable），每 5 秒印一次進度；Ctrl+C 停掉
  await typeCmd(page, 'clear', 'sudo nmap --stats-every 5s -sU -p 1-500 10.1.0.10');
  await tickUntil(page, 'UDP Scan Timing');
  await expect(lines.filter({ hasText: /^Stats: 0:00:0[5-9] elapsed; 0 hosts completed \(1 up\), 1 undergoing UDP Scan$/ })).toHaveCount(1);
  await expect(lines.filter({ hasText: /^UDP Scan Timing: About \d+\.\d\d% done; ETC: \d\d:\d\d \(\d:\d\d:\d\d remaining\)$/ })).toHaveCount(1);
  await page.locator('#panel .term-input').press('Control+c');
  for (let k = 0; k < 4; k++) await tick(page, 0.25);
  await typeCmd(page, 'echo $?');
  await expect(page.locator('#panel .term-out > *').filter({ hasText: /^130$/ })).toHaveCount(1);
  expect(await scan(page, '#panel', 'nmap')).toEqual([]);
});

test('沒有 DHCP 時的 169.254：Ubuntu 的 NetworkManager 要不到位址就沒有 IPv4 位址（場景寫「要不到 IP」）；手動跑的 dhcpcd 照樣用 IPv4LL，-k 停掉就拿掉', async ({ page }) => {
  await boot(page);
  await open(page, 'l26', false);
  await page.evaluate(() => { window.linkup.paused = true; });
  // 還沒設定 DHCP Relay：場景上的電腦是琥珀色的「要不到 IP」，不是 169.254
  await expect(page.locator('.dev-label[data-dev="pc-a"]')).toHaveAttribute('data-s', 'warn');
  await expect(page.locator('.dev-label[data-dev="pc-a"] .sub')).toHaveText('要不到 IP（DHCP 沒有回應）');
  await pick(page, 'pc-a', '終端機');
  await typeCmd(page, 'ip addr show eth0');
  await expect(out(page)).toContainText('link/ether');
  await expect(out(page)).not.toContainText('inet 169.254.');
  await expect(out(page)).toContainText('eth0 沒有 IPv4 位址：DHCP 沒有回應');
  // NetworkManager 從開機（三天多以前）就要不到：現在是四次都失敗之後的封鎖期（engine/netman.js）
  await typeCmd(page, 'clear', 'nmcli device show eth0');
  await expect(out(page)).toContainText('30 (disconnected)');
  await expect(out(page)).not.toContainText('IP4.ADDRESS[1]');
  // 手動跑 dhcpcd：DISCOVER 沒有回應，5 秒後開始 IPv4LL，ARP 探測過才用
  await typeCmd(page, 'clear', 'sudo dhcpcd -4 eth0');
  await tickUntil(page, 'probing for an IPv4LL address', 60);
  await expect(out(page)).not.toContainText('using IPv4LL address');
  await tickUntil(page, 'dhcpcd 留在背景', 60);
  await expect(out(page)).toContainText(/eth0: using IPv4LL address 169\.254\.\d+\.\d+/);
  await expect(out(page)).toContainText('eth0: adding route to 169.254.0.0/16');
  const ll = await out(page).evaluate((e) => e.textContent.match(/using IPv4LL address (169\.254\.\d+\.\d+)/)[1]);
  await typeCmd(page, 'clear', 'ip -4 -br addr show eth0');
  await expect(out(page)).toContainText(`${ll}/16`);
  await expect(page.locator('.dev-label[data-dev="pc-a"] .sub')).toHaveText(ll);
  await expect(page.locator('.dev-label[data-dev="pc-a"]')).toHaveAttribute('data-s', 'warn');
  // 停掉（-k 歸還、刪掉 dhcpcd 加的路由）：169.254 跟著拿掉，又回到沒有 IPv4 位址
  await typeCmd(page, 'clear', 'sudo dhcpcd -4 -k eth0'); // 跑的是 -4：pidfile 是 eth0-4.pid
  for (let k = 0; k < 4; k++) await tick(page, 0.25);
  await typeCmd(page, 'clear', 'ip -4 -br addr show eth0');
  await expect(out(page)).not.toContainText(ll);
  await expect(page.locator('.dev-label[data-dev="pc-a"] .sub')).toHaveText('要不到 IP（DHCP 沒有回應）');
  await scan(page);
});

test('dhcpcd 的舊租約：第二次執行、重新開機之後先 rebinding（沒有 soliciting、offered）；-n 是 RENEW；伺服器拒絕是 NAK 再重來，沒有回應就放棄、改用 IPv4LL', async ({ page }) => {
  await boot(page);
  await open(page, 'l04');
  await page.evaluate(() => { window.linkup.paused = true; });
  await pick(page, 'pc-1', '終端機');
  const pool = (fn) => page.evaluate((src) => { const app = window.linkup; for (const i of app.state.devices.rt.ifaces) if (i.dhcp && i.dhcp.start) Object.assign(i.dhcp, src); app.changed(); }, fn);
  await typeCmd(page, 'sudo dhcpcd -4 eth0');
  await tickUntil(page, 'dhcpcd 留在背景', 20);
  await expect(out(page)).toContainText('eth0: soliciting a DHCP lease');
  await expect(out(page)).toContainText('eth0: offered 192.168.50.100 from 192.168.50.1');
  // -x 留著 /var/lib/dhcpcd/eth0.lease：下一次先問舊的位址還能不能用
  await typeCmd(page, 'sudo dhcpcd -4 -x eth0');
  await tick(page, 0.5);
  await typeCmd(page, 'clear', 'sudo dhcpcd -4 eth0');
  await tickUntil(page, '↳ rebinding', 20);
  await expect(out(page)).toContainText('eth0: rebinding lease of 192.168.50.100');
  await expect(out(page)).toContainText('eth0: leased 192.168.50.100 for 86400 seconds');
  await expect(out(page)).toContainText('/var/lib/dhcpcd/eth0.lease 裡還有上次的租約');
  await expect(out(page)).not.toContainText('soliciting a DHCP lease');
  await expect(out(page)).not.toContainText('eth0: offered');
  await typeCmd(page, 'clear', 'dhcpcd -4 -U eth0');
  await expect(out(page)).toContainText('reason=REBOOT');
  await typeCmd(page, 'clear', 'sudo dhcpcd -4 -n eth0');
  await tick(page, 0.5);
  await typeCmd(page, 'dhcpcd -4 -U eth0', 'journalctl -t dhcpcd --no-pager -n 5');
  await expect(out(page)).toContainText('reason=RENEW');
  await expect(out(page)).toContainText('received SIGHUP, rebinding');
  // 重新開機：/run 清掉了（沒有在跑的），租約檔還在
  await page.evaluate(() => { const a = window.linkup; a.togglePower('pc-1', true); a.tick(2); a.togglePower('pc-1', true); for (let k = 0; k < 60; k++) a.tick(1); });
  await pick(page, 'pc-1', '終端機');
  await typeCmd(page, 'clear', 'sudo dhcpcd -4 -x eth0', 'sudo dhcpcd -4 eth0');
  await tickUntil(page, 'adding default route via', 20);
  await tick(page, 0.25); // 印完最後一行、回到提示字元
  await expect(out(page)).toContainText('dhcpcd is not running');
  await expect(out(page)).toContainText('eth0: rebinding lease of 192.168.50.100');
  // 位址池改了：伺服器不讓它用舊的位址
  await typeCmd(page, 'sudo dhcpcd -4 -x eth0');
  await tick(page, 0.5);
  await pool({ start: '192.168.50.150', end: '192.168.50.180' });
  await typeCmd(page, 'clear', 'sudo dhcpcd -4 eth0');
  await tickUntil(page, 'adding default route via', 40);
  await tick(page, 0.25);
  await expect(out(page)).toContainText('eth0: NAK: from 192.168.50.1');
  await expect(out(page)).toContainText('eth0: soliciting a DHCP lease');
  await expect(out(page)).toContainText('eth0: leased 192.168.50.150 for 86400 seconds');
  // 伺服器不回應：5 秒之後放棄，網卡上的位址也拿掉，改用 169.254
  await typeCmd(page, 'sudo dhcpcd -4 -x eth0');
  await tick(page, 0.5);
  await pool({ on: false });
  await typeCmd(page, 'clear', 'sudo dhcpcd -4 eth0');
  await tickUntil(page, 'eth0: DHCP lease expired', 40);
  await expect(out(page)).toContainText('eth0: probing for an IPv4LL address');
  await tickUntil(page, 'adding default route', 60);
  await expect(out(page)).toContainText(/eth0: using IPv4LL address 169\.254\./);
  await typeCmd(page, 'clear', 'ip -4 -br addr show eth0');
  await expect(out(page)).toContainText(/169\.254\.\d+\.\d+\/16/);
  await expect(out(page)).not.toContainText('192.168.50.');
  expect(await scan(page, '#panel', 'dhcpcd rebinding')).toEqual([]);
});

test('dhcpcd -k 歸還之後：場景寫「已經歸還」、nmcli device 還是 connected；nmcli connection up 或重新接線，NetworkManager 會再要位址', async ({ page }) => {
  await boot(page);
  await open(page, 'l04');
  await page.evaluate(() => { window.linkup.paused = true; });
  await pick(page, 'pc-1', '終端機');
  const sub = page.locator('.dev-label[data-dev="pc-1"] .sub');
  const release = async () => {
    await typeCmd(page, 'clear', 'sudo dhcpcd -4 eth0');
    await tickUntil(page, 'adding default route via', 40);
    await tick(page, 0.25); // 印完最後一行、回到提示字元
    await typeCmd(page, 'sudo dhcpcd -4 -k eth0');
    await tick(page, 0.5);
    await expect(sub).toHaveText('沒有 IP（已經歸還）');
  };
  await release();
  await tick(page, 600);
  await typeCmd(page, 'clear', 'ip addr show eth0', 'nmcli device');
  await expect(out(page)).toContainText('位址已經用 dhcpcd -k 歸還');
  await expect(out(page)).toContainText(/eth0 +ethernet +connected +netplan-eth0/);
  await expect(sub).toHaveText('沒有 IP（已經歸還）');
  await typeCmd(page, 'clear', 'sudo nmcli connection up netplan-eth0');
  await tickUntil(page, 'Connection successfully activated', 20);
  await expect(sub).toHaveText('192.168.50.100');
  await release();
  await page.evaluate(() => {
    const a = window.linkup, s = a.state, k = s.cables.findIndex((c) => c.a.dev === 'pc-1' || c.b.dev === 'pc-1'), c = s.cables.splice(k, 1)[0];
    a.changed(); a.tick(1); s.cables.push(c); a.changed(); a.settleNow();
  });
  await expect(sub).toHaveText('192.168.50.100');
});
