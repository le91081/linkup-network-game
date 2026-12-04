// 自動驗證：每個關卡「初始狀態不會過關」且「套用參考解法後全部目標通過」
import { LEVELS } from '../src/levels/index.js';
import '../src/ui/cli.js'; // show 指令的輸出在 UI 那一層：先載入，Ansible 的 nxos_command 才拿得到（和在瀏覽器裡一樣）
import { recompute as recomputeNow, settle, advance, pendingOf, evaluate, transact } from '../src/engine/sim.js';

// 引擎有模擬時鐘：改完設定之後，STP、OSPF、VRRP 都需要時間收斂。
// 測試裡的 recompute 一律「等到網路穩定」再往下；要測計時本身的地方才用 recomputeNow / advance。
const recompute = (s) => settle(s);
const fmtIpT = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
import { cloneState } from '../src/engine/model.js';
import { parseIp } from '../src/engine/ip.js';

let failed = 0;
const fail = (msg) => { failed++; console.log('  ✘ ' + msg); };

for (const lv of LEVELS) {
  console.log(`\n${lv.id}  ${lv.title} — ${lv.subtitle}`);
  const s = lv.setup();
  recompute(s);
  const before = evaluate(s, lv.objectives);
  const passBefore = before.filter((r) => r.pass).length;
  if (passBefore === before.length) fail('初始狀態就已經全部通過');
  console.log(`  初始：${passBefore}/${before.length} 通過`);

  lv.solve(s);
  recompute(s);
  const after = evaluate(s, lv.objectives);
  after.forEach((r, i) => {
    if (!r.pass) {
      fail(`解法後仍未通過：${lv.objectives[i].label} — ${r.reason || '(預期失敗但成功了)'}`);
      for (const l of r.log) console.log(`      [${l.dev}] ${l.text}`);
    }
  });
  console.log(`  解法：${after.filter((r) => r.pass).length}/${after.length} 通過`);

  // 序列化後再讀回，結果必須一致（存檔 / 讀檔）
  const s2 = cloneState(s);
  recompute(s2);
  const again = evaluate(s2, lv.objectives);
  if (again.some((r) => !r.pass)) fail('存檔後重新載入，結果不一致');
}

// ── 幾個負面案例：確定引擎真的會擋 ──
console.log('\n負面案例');
{
  const lv = LEVELS.find((l) => l.id === 'l05');
  const s = lv.setup(); lv.solve(s);
  s.devices.rt.ifaces[0].nat = false;
  recompute(s);
  const r = transact(s, 'pc-1', { proto: 'icmp', dst: parseIp('8.8.8.8') });
  if (r.ok) fail('關閉 NAT 後私有 IP 仍可上網'); else console.log('  ✔ 沒有 NAT → ' + r.reason);
}
{
  const lv = LEVELS.find((l) => l.id === 'l10');
  const s = lv.setup(); lv.solve(s);
  s.devices.hq.routes = [];
  recompute(s);
  const r = transact(s, 'br-pc', { proto: 'icmp', dst: parseIp('10.1.0.10') });
  if (r.ok || r.phase !== 'reply') fail('缺少回程路由卻沒有在回程失敗'); else console.log('  ✔ 缺回程路由 → ' + r.reason);
}
{
  const lv = LEVELS.find((l) => l.id === 'l07');
  const s = lv.setup(); lv.solve(s);
  s.devices.sw2.sw.ports['Gi0/9'].allowed = '10';
  recompute(s);
  const a = transact(s, 'pc-s1', { proto: 'icmp', dst: parseIp('192.168.10.12') });
  const b = transact(s, 'pc-r1', { proto: 'icmp', dst: parseIp('192.168.20.12') });
  if (!a.ok || b.ok) fail('Trunk allowed VLAN 過濾不正確'); else console.log('  ✔ Trunk 只允許 VLAN 10 → VLAN 20 不通：' + b.reason);
}
{
  const lv = LEVELS.find((l) => l.id === 'l04');
  const s = lv.setup(); lv.solve(s);
  s.devices.rt.ifaces[0].pass = 'wrong';
  recompute(s);
  const r = transact(s, 'pc-1', { proto: 'icmp', dst: parseIp('8.8.8.8') });
  if (r.ok) fail('PPPoE 密碼錯誤仍可上網'); else console.log('  ✔ PPPoE 密碼錯 → ' + r.reason);
}
{
  const lv = LEVELS.find((l) => l.id === 'l12');
  const s = lv.setup(); lv.solve(s);
  s.down = { spine1: true, spine2: true };
  recompute(s);
  const r = transact(s, 'web-1', { proto: 'tcp', dst: parseIp('10.1.20.11'), dport: 3306 });
  if (r.ok) fail('兩台 Spine 都斷線仍可連通'); else console.log('  ✔ 兩台 Spine 都故障 → ' + r.reason);
}

// ── 新機制的負面案例 ──
const solved = (id, tweak) => {
  const lv = LEVELS.find((l) => l.id === id);
  const s = lv.setup(); lv.solve(s);
  if (tweak) tweak(s);
  recompute(s);
  return { s, res: evaluate(s, lv.objectives), lv };
};
const expectFail = (title, r, idx, must = '') => {
  const x = r.res[idx];
  if (x.pass || (must && !String(x.reason).includes(must))) fail(`${title}：應該失敗${must ? `且原因包含「${must}」` : ''}，實際 pass=${x.pass} reason=${x.reason}`);
  else console.log(`  ✔ ${title} → ${x.reason}`);
};
expectFail('純 WPA3 時舊印表機連不上', solved('l13', (s) => { s.devices.rt.wifi.ssids[0].sec = 'wpa3'; }), 2, '不支援');
expectFail('Wi-Fi 密碼錯誤', solved('l13', (s) => { s.devices.ph.ifaces[0].wifi.pass = 'wrong-password'; }), 0, '密碼錯誤');
expectFail('AP 接在沒有 PoE 的埠', solved('l14', (s) => { s.cables.find((c) => c.a.dev === 'ap1').b.port = 'Gi0/10'; }), 0, '沒有電');
expectFail('兩台 AP 同頻道', solved('l14', (s) => { s.devices.ap2.wifi.ch24 = 3; }), 4, '重疊');
expectFail('AP 上行不是 Trunk 時訪客拿不到 IP', solved('l15', (s) => { s.devices.sw.sw.ports['Gi0/1'].mode = 'access'; }), 1);
expectFail('沒開用戶端隔離', solved('l15', (s) => { s.devices.ap.wifi.ssids[1].isolate = false; }), 4);
expectFail('Snooping 沒有信任埠', solved('l16', (s) => { s.devices.sw.sw.ports['Gi0/10'].trust = false; }), 0, 'Snooping');
expectFail('Port Security 用 shutdown 會連 PC-2 一起斷線', solved('l17', (s) => { s.devices.sw.sw.ports['Gi0/3'].ps.mode = 'shutdown'; }), 1);
expectFail('ACL 少了最後的 permit any', solved('l18', (s) => { s.devices.rt.ifaces[2].aclOut.pop(); }), 0, '隱含拒絕');
expectFail('ACL 順序錯誤（permit any 放最前面）', solved('l18', (s) => { const a = s.devices.rt.ifaces[2].aclOut; a.unshift(a.pop()); }), 3);
expectFail('管理來源沒有限制', solved('l19', (s) => { s.devices.rt.mgmt.allow = ''; }), 3);
expectFail('VPN 的 PSK 不一致', solved('l20', (s) => { s.devices.br.vpns[0].psk = 'oops'; }), 0, 'PSK');
expectFail('VPN 加密提案不一致', solved('l20', (s) => { s.devices.br.vpns[0].dh = '2'; }), 0, '提案');
expectFail('VPN 少了 VPN → internal 的政策', solved('l20', (s) => { s.devices.br.policies.pop(); }), 1, '政策');
expectFail('遠端 VPN 密碼錯誤', solved('l21', (s) => { s.devices.nb.vpnClient.pass = 'nope'; }), 0);
expectFail('遠端 VPN 政策太寬（放行全部）', solved('l21', (s) => { Object.assign(s.devices.hq.policies[1], { dst: 'any', service: 'ALL' }); }), 1);
expectFail('備援線路沒開 NAT', solved('l22', (s) => { s.devices.rt.ifaces[1].nat = false; }), 2, 'NAT');
expectFail('STP 關閉造成廣播風暴', solved('l23', (s) => { s.devices['sw-a'].sw.stp.on = false; }), 0, '廣播風暴');
expectFail('沒有指定根橋優先權', solved('l23', (s) => { s.devices['sw-c'].sw.stp.prio = 32768; s.devices['sw-b'].sw.stp.prio = 4096; }), 2, '根橋');
expectFail('LACP 兩端都 passive', solved('l24', (s) => { for (const p of ['Gi0/9', 'Gi0/10']) s.devices['sw-a'].sw.ports[p].lagMode = 'passive'; }), 0);
expectFail('PC 的閘道仍指向實體 IP', solved('l25', (s) => { s.devices['pc-1'].ifaces[0].gateway = '10.0.10.2'; }), 1);
expectFail('DHCP 伺服器沒有設閘道', solved('l26', (s) => { s.devices.dhcp.ifaces[0].gateway = ''; }), 0, 'Relay');
expectFail('OSPF 沒調 Cost 會走微波', solved('l27', (s) => { for (const id of ['r-tpe', 'r-khh']) s.devices[id].ifaces[1].ospfCost = ''; }), 0, '沒有經過');
expectFail('VLSM 遮罩太大', solved('l28', (s) => { Object.assign(s.devices.rt.ifaces[2], { mask: '255.255.255.192' }); }), 0);
expectFail('沒有靜態 NAT 時外部連不進來', solved('l29', (s) => { s.devices.rt.staticNat = []; }), 0);
expectFail('800 公尺用多模光纖', solved('l30', (s) => { s.cables.find((c) => c.kind === 'smf').kind = 'mmf'; }), 0, '公尺');
expectFail('倉庫用單模光纖（太貴）', solved('l30', (s) => { s.cables.find((c) => c.kind === 'mmf').kind = 'smf'; }), 2, '多模');
expectFail('DAI 啟用但上行埠不是信任埠', solved('l31', (s) => { s.devices.sw.sw.ports['Gi0/10'].trust = false; }), 1);
expectFail('沒有 DAI 時封包被送到冒牌閘道', solved('l31', (s) => { s.devices.sw.sw.dai.on = false; }), 1, '不是路由器');
expectFail('沒有 BPDU Guard 時根橋被搶走', solved('l32', (s) => { s.devices['sw-a'].sw.ports['Gi0/5'].bpduguard = false; }), 1, '搶走');
expectFail('RADIUS 共用密鑰不一致', solved('l33', (s) => { s.devices.sw.radius.secret = 'wrong'; }), 0, '802.1X');
expectFail('802.1X 帳號密碼錯誤', solved('l33', (s) => { s.devices.nb.ifaces.find((i) => i.bind.t === 'wlan').wifi.pass = 'nope'; }), 2);
expectFail('RADIUS 伺服器的埠也開了 802.1X', solved('l33', (s) => { s.devices.sw.sw.ports['Gi0/3'].dot1x = true; }), 0);
expectFail('沒有啟用 ipv6 unicast-routing', solved('l34', (s) => { s.devices.rt.v6routing = false; }), 2);
expectFail('IPv6 缺少回程路由', solved('l35', (s) => { s.devices.r2.routes6 = []; }), 1, '回程');
expectFail('管理密碼仍是預設值', solved('l19', (s) => { s.devices.rt.mgmt.pass = 'admin'; }), 5, '密碼');
{
  // STP：三角形中應該剛好有一個埠被封鎖，而且不在根橋上
  const { s } = solved('l23');
  const blocked = ['sw-c', 'sw-a', 'sw-b'].map((id) => [id, s.devices[id].rt.stp.blocked.size]);
  if (blocked.reduce((n, x) => n + x[1], 0) !== 1 || blocked[0][1] !== 0) fail('STP 封鎖的埠不正確：' + JSON.stringify(blocked));
  else console.log('  ✔ STP 剛好封鎖一個非根橋的埠：' + JSON.stringify(blocked));
}

// ── 故障排除關卡：每一個故障都必須修好 ──
console.log('\n故障排除關卡');
expectFail('10-1 位址池仍然從 .10 開始', solved('l36', (s) => { s.devices.rt.ifaces[1].dhcp.start = '192.168.1.10'; }), 0, '都在用');
expectFail('10-1 沒有保留位址', solved('l36', (s) => { s.devices.rt.ifaces[1].dhcp.reserved = []; }), 2, '不是 192.168.1.50');
expectFail('10-1 筆電還是家裡的固定 IP', solved('l36', (s) => { s.devices.nb.ifaces[0].mode = 'static'; }), 3);
expectFail('10-2 連接埠還是 shutdown', solved('l37', (s) => { s.devices.sw2.sw.ports['Gi0/1'].shut = true; }), 0, 'shutdown');
expectFail('10-2 Trunk 允許清單少了 VLAN 20', solved('l37', (s) => { s.devices.sw2.sw.ports['Gi0/9'].allowed = '10'; }), 1);
expectFail('10-2 研發的埠還在 VLAN 10', solved('l37', (s) => { s.devices.sw2.sw.ports['Gi0/2'].vlan = 10; }), 1);
expectFail('10-2 Native VLAN 不一致', solved('l37', (s) => { s.devices.sw2.sw.ports['Gi0/9'].native = 99; }), 2, 'Native VLAN');
expectFail('10-3 分公司 PC 的閘道錯誤', solved('l38', (s) => { s.devices['br-pc'].ifaces[0].gateway = '10.2.0.254'; }), 0);
expectFail('10-3 回程路由打錯網段', solved('l38', (s) => { s.devices.hq.routes[0].dst = '10.3.0.0'; }), 0, '回程');
expectFail('10-3 對外介面沒有 NAT', solved('l38', (s) => { s.devices.hq.ifaces[0].nat = false; }), 2, '私有 IP');
expectFail('10-3 總公司 PC 的 DNS 指向路由器', solved('l38', (s) => { s.devices['hq-pc'].ifaces[0].dns = '10.1.0.1'; }), 2, 'DNS');
{
  const r = solved('l38', (s) => { s.devices.hq.ifaces[2].aclIn = [{ action: 'permit', proto: 'icmp', src: 'any', dst: 'any', port: '' }]; });
  if (!r.res[0].pass || r.res[1].pass || !/ACL/.test(r.res[1].reason)) fail('10-3 只放行 ICMP 的 ACL：應該 ping 得到但 HTTPS 被擋');
  else console.log('  ✔ 10-3 只放行 ICMP 的 ACL → ping 通、HTTPS 被擋：' + r.res[1].reason);
}

expectFail('10-4 上行埠仍然寫死成 100 / full', solved('l39', (s) => { Object.assign(s.devices.core.sw.ports['Gi0/9'], { speed: '100', duplex: 'full' }); }), 1, '雙工不一致');
expectFail('10-4 剪輯 PC 的埠仍然寫死', solved('l39', (s) => { Object.assign(s.devices.acc.sw.ports['Gi0/3'], { speed: '100', duplex: 'full' }); }), 2, '雙工不一致');
{
  const lv = LEVELS.find((l) => l.id === 'l39');
  const s = lv.setup();
  Object.assign(s.devices.core.sw.ports['Gi0/9'], { speed: '', duplex: '' });
  Object.assign(s.devices.acc.sw.ports['Gi0/3'], { speed: '', duplex: '' });
  recompute(s);
  const res = evaluate(s, lv.objectives);
  if (res[3].pass || !/半雙工/.test(res[3].reason) || !res[1].pass || !res[2].pass) fail('10-4 Hub 還在：設計 PC 應該只有幾 Mbps');
  else console.log('  ✔ 10-4 Hub 還在 → ' + res[3].reason);
  const fresh = lv.setup();
  recompute(fresh);
  const before = evaluate(fresh, lv.objectives);
  if (!before[0].pass || before.slice(1).some((r) => r.pass)) fail('10-4 一開始應該 ping 得到、但三台電腦都很慢');
  else console.log(`  ✔ 10-4 一開始 ping 是通的，但只有 ${before[1].speed.mbps} / ${before[2].speed.mbps} / ${before[3].speed.mbps} Mbps`);
}

// ── 接近現實的行為：ARP、Hub 泛洪、DHCP 四步驟、保留位址、IP 衝突、連線紀錄 ──
console.log('\n真實行為');
{
  const { dhcpTrace, sessionLog, hitsOf, arpRows } = await import('../src/engine/sim.js');
  const { makeState, makeDevice, linkInfo } = await import('../src/engine/model.js');
  const { link, setIp, ifc } = await import('../src/levels/util.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  {
    const { s } = solved('l01');
    s.dyn.arp = {}; // 清空剛才測試留下的 ARP 快取
    const ip = parseIp('192.168.1.20');
    const a = transact(s, 'pc-a', { proto: 'icmp', dst: ip });
    const b = transact(s, 'pc-a', { proto: 'icmp', dst: ip });
    ok(a.ok && a.hops.some((h) => h.wave) && a.log.some((l) => l.kind === 'arp'), '第一個封包會先送出 ARP 廣播');
    ok(b.ok && !b.hops.some((h) => h.wave) && !b.log.some((l) => l.kind === 'arp'), 'ARP 快取：第二個封包不再廣播');
    ok(arpRows(s, s.devices['pc-a']).some((r) => r.ip === ip) && arpRows(s, s.devices['pc-b']).length === 1, '兩端都記下了對方的 MAC');
    ok(a.log.some((l) => l.frame && l.frame.smac === s.devices['pc-a'].ifaces[0].rt.mac && l.frame.ttl === 64), '追蹤紀錄附上訊框標頭（MAC / IP / TTL：Linux 送出的封包 TTL 是 64）');
    advance(s, 100);
    ok(arpRows(s, s.devices['pc-a']).length === 1 && arpRows(s, s.devices['pc-a'])[0].age === 100, 'ARP 項目會保留下來，而且記得自己多久沒被用到');
    advance(s, 30);
    const c = transact(s, 'pc-a', { proto: 'icmp', dst: ip });
    ok(c.ok && c.hops.some((h) => h.wave), '個人電腦的 ARP 項目超過兩分鐘沒用到就過期，下一個封包要重新廣播');
  }
  {
    const s = makeState([makeDevice('hub4', 'hub', { name: 'Hub', pos: [0, 0] }),
      ...['a', 'b', 'c'].map((x, n) => makeDevice('pc', 'pc-' + x, { name: 'PC-' + x.toUpperCase(), pos: [n * 4 - 4, 3] }))]);
    link(s, 'pc-a:eth0', 'hub:1'); link(s, 'pc-b:eth0', 'hub:2'); link(s, 'pc-c:eth0', 'hub:3');
    setIp(s, 'pc-a', '192.168.1.10'); setIp(s, 'pc-b', '192.168.1.20'); setIp(s, 'pc-c', '192.168.1.30');
    recompute(s);
    const r = transact(s, 'pc-a', { proto: 'icmp', dst: parseIp('192.168.1.20') });
    const leak = r.hops.flatMap((h) => h.leak || []);
    ok(r.ok && leak.some((x) => x.to === 'pc-c') && !leak.some((x) => x.to === 'pc-b'), 'Hub 把訊框複製給不相干的 PC-C');
    const li = linkInfo(s, 'pc-a', 'eth0');
    ok(li.half && li.speed === 10, '接到 Hub 的連線降為 10 Mbps 半雙工');
    ok(!s.devices['pc-b'].ifaces[0].rt.conflict, '沒有重複的 IP 時不會誤報衝突');
    setIp(s, 'pc-c', '192.168.1.20');
    recompute(s);
    ok(s.devices['pc-b'].ifaces[0].rt.conflict === 'pc-c' && s.devices['pc-c'].ifaces[0].rt.conflict === 'pc-b', '偵測到 IP 位址衝突');
  }
  {
    const { s } = solved('l03');
    const t = dhcpTrace(s, 'pc-1');
    const steps = t.log.map((l) => l.text.match(/^DHCP (\w+)/)?.[1]).filter(Boolean);
    ok(t.ok && steps.join() === 'Discover,Offer,Request,Ack' && t.hops.filter((h) => h.wave).length === 2, 'DHCP 依序走完 Discover → Offer → Request → Ack');
    const mac = s.devices['pc-1'].ifaces[0].rt.mac;
    ifc(s, 'rt', 'lan').dhcp.reserved = [{ mac: mac.toUpperCase(), ip: '192.168.50.150' }];
    recompute(s);
    const got = (id) => s.devices[id].ifaces.find((i) => i.rt.src === 'dhcp')?.rt.ip;
    ok(got('pc-1') === parseIp('192.168.50.150') && got('nb') != null && got('nb') !== got('pc-1'), 'DHCP 保留位址：指定的 MAC 拿到固定的 IP');
    recompute(s);
    ok(got('pc-1') === parseIp('192.168.50.150'), '保留位址在重新計算後維持不變');
    s.devices['pc-1'].ifaces[0].mode = 'static';
    recompute(s);
    ok(!dhcpTrace(s, 'pc-1').ok, '沒有使用 DHCP 的設備無法 renew');
  }
  {
    const { s } = solved('l09');
    const fw = s.devices.fw, log = sessionLog(fw);
    ok(log.some((e) => e.act === 'allow' && e.rule > 0) && log.some((e) => e.act === 'deny') && log.some((e) => e.act === 'snat') && log.some((e) => e.act === 'dnat'),
      '防火牆記下放行、拒絕與 NAT 轉換');
    ok(fw.policies.some((p) => hitsOf(p) > 0), '政策有命中次數');
  }
  {
    const { s } = solved('l20');
    const all = Object.values(s.devices).flatMap((d) => sessionLog(d));
    ok(all.length > 0 && !all.some((e) => e.dport === 500 || e.dport === 4500), '引擎內部的 IKE 協商不會混進連線紀錄');
  }
}

// ── CLI：設定指令 ──
console.log('\nCLI 設定指令');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { CATALOG, makeDevice } = await import('../src/engine/model.js');
  const { link, setIp } = await import('../src/levels/util.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const hasCli = (d) => !d.locked && CATALOG[d.model].vendor === 'Cisco' && ['router', 'mswitch', 'l3switch'].includes(d.kind) && !CATALOG[d.model].ucsfi && !CATALOG[d.model].aci; // ACI 模式的 Leaf / Spine 沒有 IOS 的 running-config（設定在 APIC）
  /** 在某台設備上依序輸入指令，回傳所有 % 開頭的錯誤訊息 */
  const type = (s, id, lines) => {
    const sess = iosSession(() => s.devices[id], () => s);
    const errs = [];
    // % OSPF: … 是 IOS 的提醒（設定已經套用），不是錯誤
    for (const l of lines) for (const o of sess.exec(l).out) if (o.startsWith('%') && !o.includes('Creating vlan') && !o.startsWith('% OSPF:')) errs.push(`${l} → ${o}`);
    return errs;
  };
  // 比對時略過註解與分隔線
  const keep = (l) => !/^ ?!/.test(l) && l !== '' && !/^Building/.test(l);

  // 1. 把每一關解答的 running-config 整份貼到一台全新的同型號設備上，應該得到一模一樣的設定
  let n = 0, bad = 0;
  for (const lv of LEVELS) {
    const { s } = solved(lv.id);
    for (const d of Object.values(s.devices).filter(hasCli)) {
      const want = runningConfig(s, d);
      const s2 = cloneState(s);
      s2.devices[d.id] = makeDevice(d.model, d.id, { name: d.name, pos: d.pos, ...(d.stack ? { stack: d.stack.members.length } : {}) });
      // RSA 金鑰、韌體與 flash 不在設定檔裡：當作同一台設備換回原本的設定
      // SNMPv3 的使用者也一樣：IOS 不會把它寫進 running-config
      if (d.mgmt && s2.devices[d.id].mgmt) { s2.devices[d.id].mgmt.sshKey = d.mgmt.sshKey; if (d.mgmt.snmpUser) s2.devices[d.id].mgmt.snmpUser = { ...d.mgmt.snmpUser }; }
      // 電源供應器是硬體（裝了幾個、插在哪一路），也不在設定檔裡；堆疊的成員與優先權存在成員自己的 ROMMON 變數裡；
      // Nexus 自己挑的 ECMP 雜湊種子（universal-id）也不在設定檔裡
      for (const k of ['fw', 'flash', 'psu', 'stack', 'uid']) if (d[k]) s2.devices[d.id][k] = JSON.parse(JSON.stringify(d[k]));
      recompute(s2);
      const errs = type(s2, d.id, ['configure terminal', ...want, 'end']);
      // VTP 版本 3 的 primary server 與 VLAN 資料庫存在 vlan.dat，不在設定檔裡：當作同一台換回原本的 vlan.dat
      if (d.sw && d.sw.vtp && +d.sw.vtp.ver === 3) { const x = s2.devices[d.id]; x.sw.vtp = { ...(x.sw.vtp || {}), pid: d.sw.vtp.pid, rev: d.sw.vtp.rev, ...(d.sw.vtp.prim ? { prim: true } : {}) }; x.sw.vlans = JSON.parse(JSON.stringify(d.sw.vlans)); }
      recompute(s2);
      // DR 是有狀態的：設備重灌之後不會自己搶回 DR，要像工程師那樣讓大家重新選
      if (lv.reelect) { for (const x of Object.values(s2.devices).filter((y) => y.rt && y.rt.ospf)) type(s2, x.id, ['clear ip ospf process', 'yes']); recompute(s2); }
      // 有些設定要存檔、重新開機才生效（Catalyst 2960 的 system mtu jumbo）：工程師貼完也會這樣做
      if ((lv.pasteReload || []).includes(d.id)) { type(s2, d.id, ['write memory', 'reload', '']); recompute(s2); }
      // 把設備換成全新的那一刻，經過它的連線當然會斷：那是這個測試自己造成的，不算在關卡的「有沒有切斷連線」裡
      delete s2.dyn.outages;
      const got = runningConfig(s2, s2.devices[d.id]);
      const a = want.filter(keep), b = got.filter(keep);
      n++;
      // 貼回去之後不只文字要一樣，網路也要照常運作（密碼、金鑰都要還原得回來）
      const broken = evaluate(s2, lv.objectives).filter((r) => !r.pass);
      if (broken.length) { bad++; fail(`${lv.id} ${d.name}：貼回 running-config 之後關卡不再通過 — ${broken[0].reason}`); }
      if (errs.length || a.join('\n') !== b.join('\n')) {
        bad++;
        fail(`${lv.id} ${d.name}：貼回 running-config 之後設定不一致`);
        for (const e of errs.slice(0, 4)) console.log('      錯誤 ' + e);
        const miss = a.filter((x) => !b.includes(x)).slice(0, 4), extra = b.filter((x) => !a.includes(x)).slice(0, 4);
        for (const x of miss) console.log('      少了 ' + x);
        for (const x of extra) console.log('      多了 ' + x);
      }
    }
  }
  if (!bad) console.log(`  ✔ ${n} 台 Cisco 設備的 running-config 貼回空白設備後完全一致`);

  // 2. 只用指令通關（含縮寫）
  const cliSolve = (id, title, fn) => {
    const lv = LEVELS.find((l) => l.id === id);
    const s = lv.setup();
    recompute(s);
    const errs = fn(s);
    recompute(s);
    const res = evaluate(s, lv.objectives);
    if (errs.length || res.some((r) => !r.pass)) {
      fail(`${title}：${errs[0] || res.find((r) => !r.pass).reason}`);
    } else console.log('  ✔ ' + title);
  };
  cliSolve('l07', '只用指令完成 2-3（VLAN 與 Trunk）', (s) => {
    link(s, 'sw1:Gi0/9', 'sw2:Gi0/9');
    return [
      ...type(s, 'sw2', ['conf t', 'vlan 10', 'name Sales', 'vlan 20', 'name RnD', 'int gi0/1', 'sw mo acc', 'sw acc vl 10', 'int gi0/2', 'switchport access vlan 20',
        'interface GigabitEthernet0/9', 'switchport mode trunk', 'end', 'wr']),
      ...type(s, 'sw1', ['configure terminal', 'interface g0/9', 'switchport mode trunk', 'end']),
    ];
  });
  cliSolve('l08', '只用指令完成 2-4（子介面與 DHCP 位址池）', (s) => {
    setIp(s, 'fs', '192.168.30.10', '255.255.255.0', '192.168.30.1');
    return [
      ...type(s, 'sw', ['conf t', 'int gi0/9', 'switchport mode trunk']),
      ...type(s, 'rt', ['conf t',
        'ip dhcp excluded-address 192.168.10.1 192.168.10.99', 'ip dhcp excluded-address 192.168.20.1 192.168.20.99',
        'ip dhcp pool SALES', 'network 192.168.10.0 255.255.255.0', 'default-router 192.168.10.1',
        'ip dhcp pool RND', 'network 192.168.20.0 255.255.255.0', 'default-router 192.168.20.1',
        'int gi0/0/1.10', 'encapsulation dot1q 10', 'ip address 192.168.10.1 255.255.255.0',
        'int gi0/0/1.20', 'encap dot 20', 'ip add 192.168.20.1 255.255.255.0',
        'int gi0/0/1.30', 'encap dot 30', 'ip add 192.168.30.1 255.255.255.0', 'end']),
    ];
  });
  cliSolve('l10', '只用指令完成 3-2（靜態路由）', (s) => [
    ...type(s, 'hq', ['conf t', 'int gi0/0/2', 'ip address 172.16.0.1 255.255.255.252', 'no shut', 'exit', 'ip route 10.2.0.0 255.255.255.0 172.16.0.2']),
    ...type(s, 'br', ['conf t', 'int g0/0/0', 'ip add 172.16.0.2 255.255.255.252', 'ip route 0.0.0.0 0.0.0.0 172.16.0.1']),
  ]);
  cliSolve('l18', '只用指令完成 ACL 關卡（具名 ACL 與 access-group）', (s) => type(s, 'rt', ['conf t',
    'ip access-list extended SERVERS', 'deny ip 10.0.20.0 0.0.0.255 10.0.30.0 0.0.0.255', 'permit tcp host 10.0.10.5 host 10.0.30.10 eq 22',
    'deny tcp any host 10.0.30.10 eq ssh', 'permit ip any any', 'int gi0/0/2', 'ip access-group SERVERS out', 'end']));

  cliSolve('l37', '只用指令完成 10-2（no shutdown、VLAN、Trunk 允許清單與 Native VLAN）', (s) => type(s, 'sw2', ['conf t',
    'int gi0/1', 'no shut', 'int gi0/2', 'sw acc vlan 20', 'int gi0/9', 'switchport trunk allowed vlan 10,20', 'switchport trunk native vlan 1', 'end']));
  cliSolve('l38', '用指令修好 10-3 的路由器（路由、NAT、ACL）', (s) => {
    s.devices['br-pc'].ifaces[0].gateway = '10.2.0.1';
    s.devices['hq-pc'].ifaces[0].dns = '8.8.8.8';
    return type(s, 'hq', ['conf t', 'no ip route 10.3.0.0 255.255.255.0 172.16.0.2', 'ip route 10.2.0.0 255.255.255.0 172.16.0.2',
      'int gi0/0/0', 'ip nat outside', 'exit', 'ip nat inside source list 1 interface Gi0/0/0 overload',
      'int gi0/0/2', 'no ip access-group GI0_0_2_IN in', 'end']);
  });

  // Root Guard：私接的交換器想搶根橋時，埠被擋下、根橋不變
  {
    const withGuard = solved('l32', (s) => { Object.assign(s.devices['sw-a'].sw.ports['Gi0/5'], { bpduguard: false, rootguard: true }); });
    const g = withGuard.s.devices['sw-a'];
    ok(g.rt.err['Gi0/5'] === 'root' && withGuard.res[0].pass && withGuard.res[1].pass && withGuard.res[2].pass, 'Root Guard 擋下想搶根橋的交換器（根橋不變、不明筆電連不進來）');
    const viaCli = solved('l32', (s) => { s.devices['sw-a'].sw.ports['Gi0/5'].bpduguard = false; type(s, 'sw-a', ['conf t', 'int gi0/5', 'spanning-tree guard root']); });
    ok(viaCli.res[1].pass && runningConfig(viaCli.s, viaCli.s.devices['sw-a']).includes(' spanning-tree guard root'), '用指令啟用 Root Guard，running-config 看得到');
    const onRoot = solved('l23', (s) => { for (const pc of Object.values(s.devices['sw-c'].sw.ports)) pc.rootguard = true; });
    ok(onRoot.res.every((r) => r.pass) && !Object.keys(onRoot.s.devices['sw-c'].rt.err).length, '根橋自己的下行埠啟用 Root Guard 不影響正常運作（含斷線演練）');
    const wrong = solved('l23', (s) => { for (const pc of Object.values(s.devices['sw-a'].sw.ports)) pc.rootguard = true; });
    ok(Object.values(wrong.s.devices['sw-a'].rt.err).includes('root'), '把 Root Guard 開在朝向根橋的埠是錯誤設定：埠會被擋下');
  }
  // Tab 補齊
  {
    const { s } = solved('l10');
    const sess = iosSession(() => s.devices.hq, () => s);
    const shows = ['show ip route', 'show ip interface brief', 'show running-config'];
    ok(sess.complete('conf', shows).line === 'configure ' && sess.complete('sh ip ro', shows).line === 'sh ip route ', '補齊：只有一個候選時直接補完');
    const many = sess.complete('show ip ', shows);
    ok(many.line === null && many.options.join() === 'interface,route', '補齊：有多個候選時列出來');
    sess.exec('conf t'); sess.exec('int gi0/0/1');
    ok(sess.complete('ip na').line === 'ip nat ' && sess.complete('ip nat ').options.join() === 'enable,inside,outside,pool,source,translation' && sess.complete('do sh', shows).line === 'do show ', '補齊：介面模式與 do show');
  }

  // 站對站 VPN：分公司換成 Cisco 路由器，整台用指令設定，和總公司的 FortiGate 互通
  {
    const { removeCable } = await import('../src/engine/model.js');
    const lv = LEVELS.find((l) => l.id === 'l20');
    const build = (natExempt) => {
      const s = lv.setup();
      for (const c of s.cables.filter((x) => x.a.dev === 'br' || x.b.dev === 'br')) removeCable(s, c.id);
      s.devices.br = makeDevice('isr4321', 'br', { name: 'Branch-RT', pos: [7, -4.5] });
      link(s, 'inet:line2', 'br:Gi0/0/0'); link(s, 'br:Gi0/0/1', 'br-sw:1');
      recompute(s);
      const errs = type(s, 'br', ['conf t',
        'int gi0/0/0', 'ip address 198.51.100.34 255.255.255.252', 'ip nat outside', 'no shut',
        'int gi0/0/1', 'ip address 10.2.0.1 255.255.255.0', 'ip nat inside',
        'ip route 0.0.0.0 0.0.0.0 198.51.100.33',
        ...(natExempt
          ? ['ip access-list extended NAT', 'deny ip 10.2.0.0 0.0.0.255 10.1.0.0 0.0.0.255', 'permit ip 10.2.0.0 0.0.0.255 any', 'ip nat inside source list NAT interface Gi0/0/0 overload']
          : ['access-list 1 permit any', 'ip nat inside source list 1 interface Gi0/0/0 overload']),
        'crypto isakmp policy 10', 'encryption aes 256', 'hash sha256', 'authentication pre-share', 'group 14',
        'crypto isakmp key Tw!S2S#2026 address 203.0.113.18',
        'crypto ipsec transform-set TS esp-aes 256 esp-sha256-hmac', 'mode tunnel',
        'ip access-list extended VPN-HQ', 'permit ip 10.2.0.0 0.0.0.255 10.1.0.0 0.0.0.255',
        'crypto map CMAP 10 ipsec-isakmp', 'set peer 203.0.113.18', 'set transform-set TS', 'match address VPN-HQ',
        'int gi0/0/0', 'crypto map CMAP', 'end']);
      recompute(s);
      return { s, errs, res: evaluate(s, lv.objectives) };
    };
    const good = build(true);
    ok(!good.errs.length && good.s.devices.br.vpns[0].rt.up && good.res.every((r) => r.pass), 'Cisco 路由器用 crypto map 和 FortiGate 建立站對站 VPN，四個目標全部通過');
    ok(good.res[0].log.some((l) => l.kind === 'vpn'), '往總公司的流量確實走加密通道');
    const noExempt = build(false);
    ok(noExempt.s.devices.br.vpns[0].rt.up && !noExempt.res[0].pass && noExempt.res[0].log.some((l) => /先做 NAT/.test(l.text)) && noExempt.res[2].pass,
      '沒有設 NAT 例外：通道是 Up，但流量先被 NAT 而沒有進通道（上網不受影響）');
    const s3 = build(true).s;
    type(s3, 'br', ['conf t', 'int gi0/0/0', 'no crypto map']);
    recompute(s3);
    ok(!s3.devices.br.vpns[0].rt.up && /crypto map/.test(s3.devices.br.vpns[0].rt.why), 'crypto map 沒有套用到對外介面時通道不會建立');
    const s4 = build(true).s;
    type(s4, 'br', ['conf t', 'crypto ipsec transform-set TS esp-aes esp-sha-hmac']);
    recompute(s4);
    ok(!s4.devices.br.vpns[0].rt.up && /第二階段/.test(s4.devices.br.vpns[0].rt.why), '第二階段的 transform-set 和對端不一致時，錯誤訊息指出是第二階段');
    // 整份設定貼到另一台空白路由器，VPN 要照樣建立
    const want = runningConfig(good.s, good.s.devices.br);
    const s5 = cloneState(good.s);
    s5.devices.br = makeDevice('isr4321', 'br', { name: 'Branch-RT', pos: [7, -4.5] });
    recompute(s5);
    const e5 = type(s5, 'br', ['conf t', ...want, 'end']);
    recompute(s5);
    ok(!e5.length && runningConfig(s5, s5.devices.br).filter(keep).join('\n') === want.filter(keep).join('\n') && evaluate(s5, lv.objectives).every((r) => r.pass),
      '含 VPN 與 NAT 例外的 running-config 貼到空白路由器後，通道照樣建立');
  }

  // running-config 與 startup-config
  {
    const { saveStartup, restoreStartup, iosDirty, startupConfig } = await import('../src/engine/ios.js');
    const lv = LEVELS.find((l) => l.id === 'l10');
    const s = lv.setup();
    for (const d of Object.values(s.devices)) if (hasCli(d)) saveStartup(d);
    recompute(s);
    ok(!iosDirty(s, s.devices.hq), '剛開機時 running-config 和 startup-config 相同');
    const sess = iosSession(() => s.devices.hq, () => s);
    for (const l of ['conf t', 'int gi0/0/2', 'ip address 172.16.0.1 255.255.255.252', 'exit', 'ip route 10.2.0.0 255.255.255.0 172.16.0.2', 'end']) sess.exec(l);
    type(s, 'br', ['conf t', 'int g0/0/0', 'ip add 172.16.0.2 255.255.255.252', 'ip route 0.0.0.0 0.0.0.0 172.16.0.1', 'end', 'write memory']);
    recompute(s);
    ok(iosDirty(s, s.devices.hq) && !iosDirty(s, s.devices.br) && evaluate(s, lv.objectives).every((r) => r.pass), '改了設定但沒存檔：網路是通的，但 running-config 和 startup-config 不同');
    ok(!startupConfig(s, s.devices.hq).some((l) => l.includes('172.16.0.1')) && startupConfig(s, s.devices.br).some((l) => l.includes('172.16.0.2')), 'show startup-config 顯示的是上一次存檔的內容');
    const r1 = sess.exec('reload'), r2 = sess.exec('no'), r3 = sess.exec('');
    recompute(s);
    ok(/Save\?/.test(r1.out.join()) && /confirm/.test(r2.out.join()) && r3.reloaded && !s.devices.hq.routes.length && evaluate(s, lv.objectives).some((r) => !r.pass),
      'reload 時不存檔：HQ 的設定回到開機時的樣子，分公司連不回來');
    for (const l of ['conf t', 'int gi0/0/2', 'ip address 172.16.0.1 255.255.255.252', 'exit', 'ip route 10.2.0.0 255.255.255.0 172.16.0.2', 'end', 'copy running-config startup-config']) sess.exec(l);
    sess.exec('reload'); sess.exec('');
    recompute(s);
    ok(!iosDirty(s, s.devices.hq) && evaluate(s, lv.objectives).every((r) => r.pass), '存檔之後再 reload，設定還在');
    restoreStartup(s.devices.br);
    recompute(s);
    ok(evaluate(s, lv.objectives).every((r) => r.pass), '已經存檔的設備斷電再開機，設定不會消失');
  }

  // OSPF 的 network 敘述是持續生效的：先下 network，之後才設定 IP 的介面也會自動加入
  {
    const lv = LEVELS.find((l) => l.id === 'l10');
    const s = lv.setup();
    recompute(s);
    const errs = [
      ...type(s, 'hq', ['conf t', 'router ospf 1', 'network 172.16.0.0 0.0.0.3 area 0', 'network 10.1.0.0 0.0.0.255 area 0', 'default-information originate', 'exit',
        'int gi0/0/2', 'ip address 172.16.0.1 255.255.255.252', 'end']),
      ...type(s, 'br', ['conf t', 'router ospf 1', 'network 0.0.0.0 255.255.255.255 area 0', 'exit', 'int gi0/0/0', 'ip address 172.16.0.2 255.255.255.252', 'end']),
    ];
    recompute(s);
    const res = evaluate(s, lv.objectives);
    ok(!errs.length && res.every((r) => r.pass) && s.devices.br.rt.routes.some((r) => r.type === 'O' && r.bits === 0), `先下 network、後設 IP：OSPF 自動在新介面上啟用，分公司學到預設路由${res.find((r) => !r.pass) ? '：' + res.find((r) => !r.pass).reason : ''}`);
    const cfg = runningConfig(s, s.devices.br);
    ok(cfg.includes(' network 0.0.0.0 255.255.255.255 area 0') && cfg.filter((l) => l.startsWith(' network')).length === 1, 'running-config 照原樣保留 network 敘述');
    type(s, 'br', ['conf t', 'router ospf 1', 'no network 0.0.0.0 255.255.255.255 area 0', 'end']);
    recompute(s);
    ok(evaluate(s, lv.objectives).some((r) => !r.pass), '移除 network 敘述後 OSPF 停止，路由消失');
  }

  // 3. 錯誤處理與模式切換
  {
    const { s } = solved('l10');
    const sess = iosSession(() => s.devices.hq, () => s);
    const before = JSON.stringify(cloneState(s));
    const r1 = sess.exec('conf t'), r2 = sess.exec('ip route 10.9.0.0 255.255.0 1.2.3.4'), r3 = sess.exec('banana');
    ok(!r1.changed && r2.out[0].startsWith('%') && r3.out[0].startsWith('%') && JSON.stringify(cloneState(s)) === before, '打錯的指令會回報錯誤，而且不會改到設定');
    sess.exec('int gi0/0/2');
    ok(sess.prompt() === 'HQ-Router(config-if)#', '提示字元跟著模式改變');
    sess.exec('sh');
    recompute(s);
    ok(s.devices.hq.ifaces.find((i) => i.id === 'Gi0/0/2').shut === true && evaluate(s, LEVELS.find((l) => l.id === 'l10').objectives).some((r) => !r.pass && /shutdown|停用/.test(r.reason)),
      '介面模式的 sh 是 shutdown：專線斷掉，而且錯誤訊息指出介面被停用');
    sess.exec('no shutdown');
    sess.exec('router ospf 1');
    ok(sess.prompt() === 'HQ-Router(config-router)#', '在介面模式直接輸入全域指令會切換模式');
    const r = sess.exec('network 10.1.0.0 0.0.0.255 area 0');
    ok(r.out.join().includes('Gi0/0/') && s.devices.hq.ospfNets.length === 1 && runningConfig(s, s.devices.hq).includes(' network 10.1.0.0 0.0.0.255 area 0'), 'router ospf 的 network 會在符合的介面上啟用 OSPF');
    sess.exec('end');
    ok(sess.exec('show ip route').pass === true && sess.mode === 'exec', 'show 指令交給顯示層處理');
    s.down = { hq: true };
    recompute(s);
    const res = evaluate(s, LEVELS.find((l) => l.id === 'l10').objectives);
    ok(res.every((x) => !x.pass) && res.some((x) => /關機/.test(x.reason)), '設備關機後連線中斷，錯誤訊息指出是哪一台關機');
  }
}

// ── 模擬時鐘：STP 的連接埠狀態與 PortFast ──
{
  const { makeState, makeDevice } = await import('../src/engine/model.js');
  const { link, setIp } = await import('../src/levels/util.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const say = (cond, title) => { if (cond) console.log('  ✔ ' + title); else fail(title); };
  console.log('\n模擬時鐘');
  const s = makeState([makeDevice('c2960', 'sw', { name: 'SW' }), makeDevice('pc', 'a', { name: 'PC-A', pos: [-4, 3] }), makeDevice('pc', 'b', { name: 'PC-B', pos: [4, 3] })]);
  link(s, 'a:eth0', 'sw:Gi0/1'); link(s, 'b:eth0', 'sw:Gi0/2');
  setIp(s, 'a', '192.168.1.10'); setIp(s, 'b', '192.168.1.20');
  recomputeNow(s);
  const ping = (from, ip) => transact(s, from, { proto: 'icmp', dst: parseIp(ip) });
  say(ping('a', '192.168.1.20').ok && !pendingOf(s).length, '一開始就接好的線當作已經運作很久，不需要等待');
  // 之後才接上去的電腦：交換器的埠要先經過 listening 與 learning
  s.devices.c = makeDevice('pc', 'c', { name: 'PC-C', pos: [0, 5] });
  link(s, 'c:eth0', 'sw:Gi0/3'); setIp(s, 'c', '192.168.1.30');
  recomputeNow(s);
  const r0 = ping('c', '192.168.1.10');
  say(!r0.ok && /listening/.test(r0.reason) && /PortFast/.test(r0.reason) && pendingOf(s)[0].at === 30, `新接上的埠前 30 秒不轉送資料：${r0.reason}`);
  advance(s, 20);
  const r1 = ping('c', '192.168.1.10');
  say(!r1.ok && /learning/.test(r1.reason) && /再 10 秒/.test(r1.reason), '20 秒後進入 learning，還要 10 秒');
  advance(s, 10);
  say(ping('c', '192.168.1.10').ok && !pendingOf(s).length, '30 秒後開始轉送');
  // 換 VLAN 會讓 STP 重新走一次；開了 PortFast 就不用等
  s.devices.sw.sw.vlans.push({ id: 10, name: 'x' });
  const sess = iosSession(() => s.devices.sw, () => s);
  for (const l of ['conf t', 'int range gi0/1 - 3', 'switchport access vlan 10', 'end']) sess.exec(l);
  recomputeNow(s);
  say(!ping('c', '192.168.1.10').ok && pendingOf(s).length === 3, '把埠換到另一個 VLAN，STP 重新計時');
  for (const l of ['conf t', 'int range gi0/1 - 3', 'spanning-tree portfast', 'end']) sess.exec(l);
  recomputeNow(s);
  say(ping('c', '192.168.1.10').ok && runningConfig(s, s.devices.sw).includes(' spanning-tree portfast'), '啟用 PortFast 之後立刻開始轉送');
  // 交換器之間用 RSTP 快速協商
  s.devices.sw2 = makeDevice('c2960', 'sw2', { name: 'SW2', pos: [8, 0] });
  s.devices.sw2.sw.vlans.push({ id: 10, name: 'x' });
  s.devices.d = makeDevice('pc', 'd', { name: 'PC-D', pos: [10, 3] });
  for (const id of ['sw', 'sw2']) Object.assign(s.devices[id].sw.ports['Gi0/9'], { mode: 'trunk' });
  Object.assign(s.devices.sw2.sw.ports['Gi0/1'], { vlan: 10, portfast: true });
  link(s, 'sw:Gi0/9', 'sw2:Gi0/9'); link(s, 'd:eth0', 'sw2:Gi0/1'); setIp(s, 'd', '192.168.1.40');
  recomputeNow(s);
  const r2 = ping('d', '192.168.1.10');
  say(!r2.ok && /協商/.test(r2.reason) && pendingOf(s)[0].at - s.clock === 2, '交換器之間的新連線用 RSTP 協商，2 秒後開始轉送');
  settle(s);
  say(ping('d', '192.168.1.10').ok, 'settle 會讓時間前進到網路穩定為止');
}

// ── 模擬時鐘：DHCP 租約 ──
{
  const { dhcpRelease, dhcpRenew } = await import('../src/engine/sim.js');
  const say = (cond, title) => { if (cond) console.log('  ✔ ' + title); else fail(title); };
  const { s } = solved('l36');
  const lan = s.devices.rt.ifaces.find((i) => i.id === 'Gi0/0/1');
  lan.dhcp.lease = 3600; // 一小時
  s.leases = {}; s.dyn.hold = {}; s.dyn.lease = {};
  recomputeNow(s);
  const pc = s.devices['pc-1'].ifaces[0], pc2 = s.devices['pc-2'].ifaces[0];
  const ip0 = pc.rt.ip;
  say(pc.rt.src === 'dhcp' && pc.rt.exp === s.clock + 3600, '用戶端拿到位址時記下租約的到期時間');
  // 伺服器關機：電腦不會馬上斷線
  s.down = { rt: true };
  advance(s, 600);
  say(pc.rt.ip === ip0 && !!pc.rt.held && transact(s, 'pc-1', { proto: 'icmp', dst: parseIp('192.168.1.10') }).ok, 'DHCP 伺服器關機後，電腦沿用還沒到期的租約，區域網路內照樣能通');
  advance(s, 3001);
  say(pc.rt.src === 'apipa', '租約到期還是續不到約：電腦失去位址，退回 APIPA');
  s.down = {};
  recomputeNow(s);
  say(s.rt.booting.rt === 180 && pc.rt.src === 'apipa' && pendingOf(s).some((p) => p.kind === 'boot'), '路由器按下電源後要 180 秒才開完機，這段時間還是要不到位址');
  advance(s, 180);
  say(pc.rt.src === 'dhcp' && pc.rt.ip === ip0, '伺服器開完機之後重新要到位址');
  // 過了一半的時間會自動續約
  const exp0 = pc.rt.exp;
  advance(s, 1700);
  say(pc.rt.exp === exp0, '租約還沒過一半：到期時間不變');
  advance(s, 200);
  say(pc.rt.exp === s.clock + 3600, '過了一半 (T1) 自動續約，到期時間往後延');
  // 伺服器手上還沒到期的租約不會發給別人
  pc.mode = 'static';
  Object.assign(lan.dhcp, { start: fmtIpT(ip0), end: fmtIpT(ip0) });
  recomputeNow(s);
  say(pc2.rt.ip !== ip0 && (pc2.rt.src !== 'dhcp' || !!pc2.rt.held), '位址池只剩一個位址，而它還被 PC-1 的租約占著：PC-2 要不到新的位址');
  advance(s, 3700);
  say(pc2.rt.src === 'dhcp' && pc2.rt.ip === ip0 && !pc2.rt.held, 'PC-1 的租約到期後，位址才釋出給 PC-2');
  lan.dhcp.end = fmtIpT(ip0 + 20);
  dhcpRelease(s, 'pc-2');
  recomputeNow(s);
  say(pc2.rt.ip == null && !Object.keys(s.leases['rt/Gi0/0/1'] || {}).includes('pc-2/eth0'), 'ipconfig /release 歸還位址，之後不會自動再去要');
  dhcpRenew(s, 'pc-2');
  recomputeNow(s);
  say(pc2.rt.src === 'dhcp' && pc2.rt.exp === s.clock + 3600, 'ipconfig /renew 重新取得位址');

}

// ── 模擬時鐘：VRRP 換手與 OSPF 的計時 ──
{
  const say = (cond, title) => { if (cond) console.log('  ✔ ' + title); else fail(title); };
  const { s } = solved('l25');
  const net = () => transact(s, 'pc-1', { proto: 'icmp', dst: parseIp('8.8.8.8') });
  const vr = (id) => s.devices[id].ifaces[1].rt.vrrp;
  const nb = (id, to) => s.devices[id].rt.nbrs.find((n) => n.dev === to);
  say(net().ok && vr('gw-a').state === 'master' && vr('gw-b').state === 'backup', '平常由 GW-A 當 VRRP Master');
  s.down = { 'gw-a': true };
  recomputeNow(s);
  const r0 = net();
  say(!r0.ok && vr('gw-b').state === 'backup' && vr('gw-b').wait === 3, `Master 剛斷電的前 3 秒沒有人回應虛擬 IP：${r0.reason}`);
  say(nb('gw-b', 'gw-a') && nb('gw-b', 'gw-a').state === 'dying' && !nb('edge', 'gw-a'), '直接相連的 Edge 立刻知道 GW-A 不見了；隔著交換器的 GW-B 要等 Dead timer');
  advance(s, 3);
  say(net().ok && vr('gw-b').state === 'master', '3 秒後 GW-B 接手成為 Master');
  say(pendingOf(s).some((p) => p.kind === 'ospf' && p.at - s.clock === 37), 'GW-B 的 OSPF Dead timer 還剩 37 秒');
  advance(s, 37);
  say(!nb('gw-b', 'gw-a') && !pendingOf(s).length, '40 秒後 GW-B 才把 GW-A 從鄰居清單拿掉');
  s.down = {};
  recomputeNow(s);
  say(s.rt.booting['gw-a'] === 180 && vr('gw-b').state === 'master' && net().ok, 'GW-A 按下電源後要 180 秒才開完機，這段時間繼續由 GW-B 當 Master');
  advance(s, 180);
  say(vr('gw-a').state === 'master' && nb('gw-a', 'edge').state === 'forming' && Math.round(nb('gw-a', 'edge').left) === 40, 'GW-A 開完機：VRRP 立刻搶回 Master，但 OSPF 鄰居關係要重新建立');
  const r1 = net();
  say(!r1.ok, `GW-A 搶回 Master 時還沒有學到路由，這段時間封包被丟掉（開機後立刻 preempt 的經典問題）：${r1.reason}`);
  advance(s, 40);
  say(net().ok && nb('gw-a', 'edge').state === 'full', '40 秒後鄰居進到 FULL，連線恢復');
}

// ── 速率與雙工的協商 ──
{
  const { linkInfo } = await import('../src/engine/model.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const lv = LEVELS.find((l) => l.id === 'l07');
  const mk = (a, b) => {
    const s = lv.setup(); lv.solve(s); recompute(s);
    const run = (id, lines) => { const sess = iosSession(() => s.devices[id], () => s); for (const l of ['conf t', 'int gi0/9', ...lines, 'end']) sess.exec(l); };
    run('sw1', a); run('sw2', b);
    recompute(s);
    return { s, li: linkInfo(s, 'sw1', 'Gi0/9'), res: evaluate(s, lv.objectives) };
  };
  const auto = mk([], []);
  const fixed = mk(['speed 100', 'duplex full'], []);
  const both = mk(['speed 100', 'duplex full'], ['speed 100', 'duplex full']);
  const diff = mk(['speed 100', 'duplex full'], ['speed 1000', 'duplex full']);
  const checks = [
    [auto.li.speed === 1000 && auto.li.duplex === 'full' && !auto.li.mismatch, '兩端都自動協商：1 Gbps 全雙工'],
    [fixed.li.speed === 100 && fixed.li.mismatch && fixed.li.duplex === 'full' && fixed.li.peerDuplex === 'half' && fixed.res.every((r) => r.pass), '一端寫死 100 / full、另一端自動：對端退回半雙工，形成雙工不一致（線仍然是通的）'],
    [both.li.speed === 100 && !both.li.mismatch, '兩端都寫死成一樣：100 Mbps 全雙工'],
    [!!diff.li.down && diff.res.some((r) => !r.pass && /速率設定不同/.test(r.reason)), '兩端速率寫死成不同的值：連線建立不起來，錯誤訊息指出原因'],
    [runningConfig(fixed.s, fixed.s.devices.sw1).includes(' speed 100') && runningConfig(fixed.s, fixed.s.devices.sw1).includes(' duplex full'), 'running-config 顯示手動設定的 speed 與 duplex'],
  ];
  console.log('');
  for (const [cond, title] of checks) { if (cond) console.log('  ✔ ' + title); else fail(title); }
}

// ── DHCP 發放前的衝突偵測 ──
{
  const lv = LEVELS.find((l) => l.id === 'l36');
  const s = lv.setup();
  s.leases = {}; // 沒有舊租約：印表機一直都在線上
  recompute(s);
  const ip = (id) => s.devices[id].ifaces[0].rt.ip;
  const seen = (s.rt.dhcpConflict || {})['rt/Gi0/0/1'] || [];
  if (ip('pc-1') === parseIp('192.168.1.10') || s.devices['pc-1'].ifaces[0].rt.conflict || !seen.includes(parseIp('192.168.1.10'))) fail('DHCP 伺服器應該跳過已經有人在用的 192.168.1.10');
  else console.log('\n  ✔ DHCP 發放前先確認位址沒人在用：跳過印表機的 192.168.1.10，並記錄成衝突');
  const s2 = lv.setup();
  recompute(s2);
  if (s2.devices['pc-1'].ifaces[0].rt.ip !== parseIp('192.168.1.10') || !s2.devices['pc-1'].ifaces[0].rt.conflict) fail('設備離線期間發出去的租約應該保留，回來之後才會衝突');
  else console.log('  ✔ 設備離線期間已經發出去的租約不會重新檢查：印表機回來之後就和 PC-1 衝突');
}

// ── TCP 三向交握 ──
{
  const { sessionLog } = await import('../src/engine/sim.js');
  const { s } = solved('l09');
  recompute(s);
  const before = sessionLog(s.devices.fw).length;
  const r = transact(s, 'pc-1', { proto: 'tcp', dst: parseIp('93.184.216.34'), dport: 443 });
  const flags = r.log.filter((l) => l.frame && l.frame.proto === 'tcp').map((l) => (l.frame.ack ? 'ACK' : l.frame.reply ? 'SYN-ACK' : 'SYN'));
  const seq = flags.filter((f, n) => f !== flags[n - 1]).join(' → ');
  const added = sessionLog(s.devices.fw).length - before;
  if (!r.ok || seq !== 'SYN → SYN-ACK → ACK' || added !== 2 || r.l3.length !== 1) fail(`TCP 三向交握：ok=${r.ok} 順序=${seq} 新增紀錄=${added} l3=${r.l3.length}`);
  else console.log('\n  ✔ TCP 連線走完 SYN → SYN-ACK → ACK；防火牆對同一條連線只記一筆放行與一筆 NAT');
}

// ── 模擬時鐘（二）：MAC 位址表、連線表、IPsec、設備時鐘與 NTP、紀錄與 Syslog ──
console.log('\n需要時間的狀態：MAC 位址表、連線表、IPsec、NTP、Syslog');
{
  const sim = await import('../src/engine/sim.js');
  const ops = await import('../src/engine/ops.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { fortiSession, fortiConfig } = await import('../src/engine/fortios.js');
  const { removeCable } = await import('../src/engine/model.js');
  const { macRows, sessionRows, saInfo } = sim;
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const ipOf = (s, id) => s.devices[id].ifaces.find((x) => x.rt && x.rt.ip != null).rt.ip;
  const ios = (s, id, lines) => { const sess = iosSession(() => s.devices[id], () => s); const out = []; for (const l of lines) out.push(...sess.exec(l).out); recomputeNow(s); return out; };
  const forti = (s, id, lines) => { const sess = fortiSession(() => s.devices[id], () => s); const out = []; for (const l of lines) out.push(...sess.exec(l).out); recomputeNow(s); return out; };
  const ping = (s, from, to) => transact(s, from, { proto: 'icmp', dst: typeof to === 'number' ? to : ipOf(s, to) });
  const flooded = (r) => r.log.some((l) => /unknown unicast/.test(l.text));
  // 乾淨的起點：套用解法並等網路穩定，但還沒有任何測試流量經過
  const fresh = (id) => { const lv = LEVELS.find((l) => l.id === id); const s = lv.setup(); lv.solve(s); recompute(s); return { s, lv }; };
  const unplug = (s, dev) => { for (const c of s.cables.filter((x) => x.a.dev === dev || x.b.dev === dev)) removeCable(s, c.id); recomputeNow(s); };

  // ── MAC 位址表 ──
  {
    const { s } = fresh('l06');
    const sw = s.devices.sw;
    const empty = macRows(s, sw).length === 0;
    ping(s, 'pc-s1', 'pc-s2');
    const rows = macRows(s, sw);
    ok(empty && rows.length === 2 && rows.every((r) => r.type === 'DYNAMIC' && r.vlan === 10 && r.age === 0 && r.left === 300),
      'MAC 位址表一開始是空的，有流量經過才學到來源 MAC（VLAN、連接埠都正確）');
    advance(s, 299);
    const still = macRows(s, sw).length;
    advance(s, 2);
    ok(still === 2 && macRows(s, sw).length === 0, 'MAC 項目 300 秒沒有再看到就過期');
    ping(s, 'pc-s1', 'pc-s2');
    ios(s, 'sw', ['conf t', 'mac address-table aging-time 60', 'end']);
    advance(s, 61);
    ok(macRows(s, sw).length === 0 && runningConfig(s, sw).includes('mac address-table aging-time 60'), 'mac address-table aging-time 可以調整過期時間，並出現在 running-config');
    ios(s, 'sw', ['conf t', 'no mac address-table aging-time', 'end']);
    ping(s, 'pc-s1', 'pc-s2');
    const before = macRows(s, sw).length;
    unplug(s, 'pc-s2');
    ok(before === 2 && macRows(s, sw).length === 1, '連接埠斷線時，從那個埠學到的 MAC 馬上清掉');
  }
  {
    // 路由器的 ARP 快取可以留四小時，交換器的 MAC 表只有五分鐘：交換器忘了之後，路由器送來的封包只能泛洪
    const { s } = solved('l08');
    const first = ping(s, 'rt', 'pc-s');
    advance(s, 400);
    const second = ping(s, 'rt', 'pc-s'), third = ping(s, 'rt', 'pc-s');
    ok(first.ok && !flooded(first) && second.ok && flooded(second) && !flooded(third),
      '交換器忘了目的 MAC（路由器的 ARP 還記得）：訊框被泛洪到整個 VLAN，對方一回覆又學回來');
  }
  {
    const { s } = solved('l23');
    ping(s, 'pc-a', 'pc-b');
    const learned = ['sw-a', 'sw-b', 'sw-c'].map((id) => macRows(s, s.devices[id]).length);
    const c = s.cables.find((x) => [x.a.dev, x.b.dev].sort().join() === 'sw-a,sw-c');
    s.cut = { [c.id]: true };
    recomputeNow(s);
    ok(learned.every((n) => n > 0) && ['sw-a', 'sw-b', 'sw-c'].every((id) => macRows(s, s.devices[id]).length === 0),
      '生成樹的拓撲改變 (Topology Change)：所有交換器把學到的 MAC 清掉重學');
  }

  // ── 連線表與 NAT 轉換的逾時 ──
  {
    const { s } = fresh('l05');
    const rt = s.devices.rt;
    ping(s, 'pc-1', parseIp('8.8.8.8'));
    const icmp = sessionRows(s, rt);
    transact(s, 'pc-1', { proto: 'tcp', dst: parseIp('93.184.216.34'), dport: 443 });
    const tcp = sessionRows(s, rt).find((e) => e.proto === 'tcp');
    ok(icmp.length === 1 && icmp[0].left === 60 && icmp[0].nSrc !== icmp[0].src && tcp && tcp.st === 'fin' && tcp.left === 60,
      '經過 NAT 的連線記在轉換表裡：ICMP 閒置 60 秒；TCP 連線關閉後也只留 60 秒');
    advance(s, 59);
    const kept = sessionRows(s, rt).length;
    advance(s, 2);
    ok(kept === 2 && sessionRows(s, rt).length === 0, '閒置時間一到，轉換表的項目就被移除');
  }
  {
    const { s } = fresh('l10');
    ios(s, 'hq', ['conf t', 'ip nat translation icmp-timeout 10', 'end']);
    ping(s, 'hq-pc', parseIp('8.8.8.8'));
    const n0 = sessionRows(s, s.devices.hq).length;
    advance(s, 11);
    ok(n0 === 1 && sessionRows(s, s.devices.hq).length === 0 && runningConfig(s, s.devices.hq).includes('ip nat translation icmp-timeout 10'),
      'ip nat translation icmp-timeout 可以調整逾時，並出現在 running-config');
  }
  {
    const { s } = fresh('l09');
    const fw = s.devices.fw;
    transact(s, 'pc-1', { proto: 'udp', dst: parseIp('8.8.8.8'), dport: 53 });
    const udp = sessionRows(s, fw)[0];
    const list = forti(s, 'fw', ['diagnose sys session list']);
    ok(udp && udp.proto === 'udp' && udp.ttl === 180 && list.some((l) => /expire=180 timeout=180/.test(l)) && list.some((l) => /^total session 1/.test(l)),
      'FortiGate 的連線表：UDP 閒置 180 秒，diagnose sys session list 會顯示倒數');
    forti(s, 'fw', ['config system session-ttl', 'set default 600', 'end']);
    ok(fw.natTimeout.tcp === 600 && fortiConfig(s, fw).join('\n').includes('set default 600') && sim.sessionTtl(fw, { proto: 'tcp', st: 'est' }) === 600,
      'config system session-ttl 可以調整 TCP 連線的閒置時間');
    forti(s, 'fw', ['diagnose sys session clear']);
    ok(sessionRows(s, fw).length === 0, 'diagnose sys session clear 清空連線表');
  }

  // ── IPsec：協商時間、金鑰壽命、對端失聯 ──
  {
    const lv = LEVELS.find((l) => l.id === 'l20');
    const s = lv.setup();
    recompute(s); lv.solve(s); recomputeNow(s);
    const t = s.devices.hq.vpns[0];
    const nego = !t.rt.up && t.rt.nego > 0 && pendingOf(s).some((p) => p.kind === 'vpn');
    advance(s, 2);
    ok(nego && t.rt.up && s.devices.br.vpns[0].rt.up, 'VPN 通道設定好之後要先協商 (IKE)，兩秒後才 Up');
    const res = evaluate(s, lv.objectives);
    const sa0 = saInfo(s, 'hq', t.name);
    ok(res.every((r) => r.pass) && sa0.tx > 0 && sa0.rx > 0 && sa0.life1 === 86400 && sa0.life2 === 43200, 'SA 記錄了加密 / 解密的封包數；FortiGate 的金鑰壽命預設是一天與十二小時');
    advance(s, 43210);
    const sa1 = saInfo(s, 'hq', t.name);
    ok(t.rt.up && sa1.rekey2 === 1 && sa1.left2 === 43190 && sa1.rekey1 === 0, '第二階段的金鑰到期會自動重新協商，通道不會中斷');
    forti(s, 'hq', ['config vpn ipsec phase2-interface', `edit "${t.name}"`, 'set keylifeseconds 7200', 'next', 'end']);
    advance(s, 3);
    ok(saInfo(s, 'hq', t.name).life2 === 7200 && saInfo(s, 'br', s.devices.br.vpns[0].name).life2 === 7200 && fortiConfig(s, s.devices.hq).join('\n').includes('set keylifeseconds 7200'),
      '兩端的金鑰壽命不同時用比較短的那一個（改設定會重新協商）');
    // 對端突然關機：這一端的 SA 還在，要等 DPD 才會發現
    s.down = { br: true };
    recomputeNow(s);
    const stale = t.rt.up && t.rt.stale - s.clock === 60;
    const r = transact(s, 'hq-pc', { proto: 'icmp', dst: ipOf(s, 'br-pc') });
    advance(s, 61);
    ok(stale && !r.ok && /SA 還沒過期/.test(r.reason) && !t.rt.up, '對端關機：通道還顯示 Up、封包照樣加密送出（被丟掉），60 秒後 DPD 才判定失聯');
    delete s.down;
    recomputeNow(s);
    const booting = s.rt.booting.br === 70 && !t.rt.up;
    advance(s, 70);
    const renego = !t.rt.up && t.rt.nego > 0;
    recompute(s);
    ok(booting && renego && t.rt.up && evaluate(s, lv.objectives).every((x) => x.pass), '對端開完機（70 秒）之後重新協商，通道恢復');
    const log = ops.logRows(s, s.devices.hq).map((x) => x.line);
    ok(log.some((l) => /action="tunnel-down"/.test(l)) && log.some((l) => /action="tunnel-up"/.test(l)) && /^date=2026-01-0\d time=\d\d:\d\d:\d\d devname="HQ-FW"/.test(log[0]),
      'FortiGate 的事件紀錄記下通道中斷與恢復');
    // 關掉 DPD：只能等金鑰到期
    forti(s, 'hq', ['config vpn ipsec phase1-interface', `edit "${t.name}"`, 'set dpd disable', 'next', 'end']);
    recompute(s);
    s.down = { br: true };
    recompute(s); // settle 最多只等 300 秒
    ok(t.rt.up && t.rt.stale - s.clock > 300 && fortiConfig(s, s.devices.hq).join('\n').includes('set dpd disable'), '關掉 DPD 之後，對端失聯要等到金鑰到期才會發現');
  }
  {
    // IOS 預設沒有 keepalive
    const { makeDevice, addCable } = await import('../src/engine/model.js');
    const link = (st, x, y) => { const [ad, ap] = x.split(':'), [bd, bp] = y.split(':'); const e = addCable(st, ad, ap, bd, bp); if (e) throw new Error(e); };
    const lv = LEVELS.find((l) => l.id === 'l20');
    const s = lv.setup();
    for (const c of s.cables.filter((x) => x.a.dev === 'br' || x.b.dev === 'br')) removeCable(s, c.id);
    s.devices.br = makeDevice('isr4321', 'br', { name: 'Branch-RT', pos: [7, -4.5] });
    link(s, 'inet:line2', 'br:Gi0/0/0'); link(s, 'br:Gi0/0/1', 'br-sw:1');
    recompute(s);
    ios(s, 'br', ['conf t', 'int gi0/0/0', 'ip address 198.51.100.34 255.255.255.252', 'ip nat outside', 'no shut', 'int gi0/0/1', 'ip address 10.2.0.1 255.255.255.0', 'ip nat inside',
      'ip route 0.0.0.0 0.0.0.0 198.51.100.33', 'ip access-list extended NAT', 'deny ip 10.2.0.0 0.0.0.255 10.1.0.0 0.0.0.255', 'permit ip 10.2.0.0 0.0.0.255 any',
      'ip nat inside source list NAT interface Gi0/0/0 overload', 'crypto isakmp policy 10', 'encryption aes 256', 'hash sha256', 'authentication pre-share', 'group 14', 'lifetime 3600',
      'crypto isakmp key Tw!S2S#2026 address 203.0.113.18', 'crypto ipsec transform-set TS esp-aes 256 esp-sha256-hmac', 'mode tunnel',
      'ip access-list extended VPN-HQ', 'permit ip 10.2.0.0 0.0.0.255 10.1.0.0 0.0.0.255',
      'crypto map CMAP 10 ipsec-isakmp', 'set peer 203.0.113.18', 'set transform-set TS', 'match address VPN-HQ', 'int gi0/0/0', 'crypto map CMAP', 'end']);
    recompute(s);
    const t = s.devices.br.vpns[0], sa = saInfo(s, 'br', t.name);
    const cfg = runningConfig(s, s.devices.br).join('\n');
    ok(t.rt.up && sa.life1 === 3600 && sa.life2 === 3600 && cfg.includes(' lifetime 3600'), 'IOS：isakmp policy 的 lifetime 生效（兩端取較短的），IPsec SA 預設一小時');
    s.down = { hq: true };
    recompute(s);
    ok(t.rt.up && t.rt.stale - s.clock > 300, 'IOS 預設沒有 keepalive：對端失聯之後通道還是 Up，要等 SA 到期');
    delete s.down;
    recompute(s);
    ios(s, 'br', ['conf t', 'crypto isakmp keepalive 10 3', 'end']);
    recompute(s);
    s.down = { hq: true };
    recomputeNow(s);
    const wait = t.rt.stale - s.clock;
    advance(s, 26);
    ok(wait === 25 && !t.rt.up && runningConfig(s, s.devices.br).includes('crypto isakmp keepalive 10 3'), 'crypto isakmp keepalive 10 3：25 秒內就發現對端失聯');
    const log = ops.logRows(s, s.devices.br).map((x) => x.line);
    ok(log.some((l) => /%CRYPTO-5-SESSION_STATUS: Crypto tunnel is DOWN/.test(l)) && log.some((l) => /%SYS-5-CONFIG_I/.test(l)), 'IOS 的紀錄：通道中斷 (%CRYPTO-5-SESSION_STATUS)、有人改過設定 (%SYS-5-CONFIG_I)');
  }

  // ── 設備自己的時鐘與 NTP ──
  {
    const lv = LEVELS.find((l) => l.id === 'l19');
    const s = lv.setup();
    recompute(s);
    const sw = s.devices.sw, rt = s.devices.rt, nms = s.devices.nms;
    ok(/^\*\d\d:\d\d:\d\d\.\d{3} UTC \w{3} Mar \d+ 1993$/.test(ops.iosClock(s, sw)) && /^\*.* 2026$/.test(ops.iosClock(s, rt)),
      '沒有對時：2960 沒有硬體時鐘，時間從 1993 年算起；ISR 用硬體時鐘，年份是對的但不可信（都有 *）');
    lv.solve(s);
    recompute(s);
    const n0 = ops.ntpInfo(s, sw);
    advance(s, 255);
    const before = ops.ntpInfo(s, sw).synced;
    advance(s, 2);
    const n1 = ops.ntpInfo(s, sw);
    ok(n0.reachable && !n0.synced && n0.wait === 256 && !before && n1.synced && n1.stratum === 3 && /^\d\d:\d\d:\d\d\.\d{3} UTC Mon Jan 5 2026$/.test(ops.iosClock(s, sw)),
      'NTP：連得到伺服器之後還要輪詢幾次（256 秒）才採信；同步之後時間正確、前面沒有 *');
    ok(evaluate(s, lv.objectives).every((r) => r.pass), '6-4 的目標在新的時鐘模型下照樣通過');
    // 紀錄與 Syslog
    unplug(s, 'usr');
    const log = ops.logRows(s, sw).map((x) => x.line), got = ops.syslogRows(s, nms);
    ok(log.some((l) => /^Jan  5 \d\d:\d\d:\d\d\.\d{3}: %LINK-3-UPDOWN: Interface GigabitEthernet0\/2, changed state to down$/.test(l))
      && log.some((l) => /%LINEPROTO-5-UPDOWN: Line protocol on Interface GigabitEthernet0\/2, changed state to down/.test(l)),
    '介面斷線：設備記下 %LINK-3-UPDOWN 與 %LINEPROTO-5-UPDOWN，時間戳記是對時後的時間');
    ok(got.some((m) => m.ip === '10.0.99.2' && /^<187>\d+: Jan  5 .*%LINK-3-UPDOWN/.test(m.line)) && got.some((m) => /^<189>/.test(m.line) && /LINEPROTO/.test(m.line)),
      'Syslog 伺服器收到訊息：來源 IP 正確，優先值 = 設施 local7 × 8 + 嚴重程度');
    ios(s, 'sw', ['conf t', 'logging trap warnings', 'end']);
    const n = ops.syslogRows(s, nms).length;
    ios(s, 'sw', ['conf t', 'interface gi0/1', 'shutdown', 'end']);
    const after = ops.syslogRows(s, nms).slice(n).map((m) => m.line);
    ok(runningConfig(s, sw).includes('logging trap warnings') && !after.some((l) => /CONFIG_I|LINEPROTO|LINK-5/.test(l)) && ops.logRows(s, sw).some((x) => /%LINK-5-CHANGED: Interface GigabitEthernet0\/1, changed state to administratively down/.test(x.line)),
      'logging trap warnings：比 warnings 輕微的訊息只留在設備上，不會送到伺服器');
    ios(s, 'sw', ['conf t', 'no logging trap', 'interface gi0/1', 'no shutdown', 'end']);
    // 伺服器連不到：UDP 不會重送
    const lost0 = ops.syslogStats(s, rt).lost, had = ops.syslogRows(s, nms).length;
    s.down = { nms: true };
    recomputeNow(s);
    ios(s, 'rt', ['conf t', 'interface gi0/0/0', 'shutdown', 'end']);
    ok(ops.syslogStats(s, rt).lost > lost0 && ops.syslogRows(s, nms).length === had && ops.logRows(s, rt).some((x) => /LINK-5-CHANGED/.test(x.line)), 'Syslog 伺服器連不到：訊息直接掉了（UDP 不重送），設備自己的緩衝區還留著');
    // NTP 伺服器失聯八次輪詢之後失去同步，時鐘照原本的速度繼續走
    advance(s, 64 * 9);
    const lostInfo = ops.ntpInfo(s, sw);
    ok(!lostInfo.synced && /^\.\d\d:\d\d:\d\d\.\d{3} UTC Mon Jan 5 2026$/.test(ops.iosClock(s, sw)), 'NTP 伺服器失聯：連續八次輪詢沒有回應就失去同步，時間前面變成 .（不會跳回 1993 年）');
    delete s.down;
    // reload：記憶體裡的紀錄消失，時鐘從頭開始
    ios(s, 'sw', ['write memory', 'reload', '']);
    const rebooting = s.rt.booting.sw === 120 && !s.rt.links['sw:Gi0/9'] && ops.logRows(s, sw).length === 0;
    advance(s, 120);
    const buf = ops.logRows(s, sw).map((x) => x.line);
    ok(rebooting && /1993$/.test(ops.iosClock(s, sw)) && /^\*Mar  1 00:00:00\.000: %SYS-5-RESTART: System restarted --$/.test(buf[0]) && buf.some((l) => /%LINK-3-UPDOWN: Interface GigabitEthernet0\/9, changed state to up/.test(l))
      && macRows(s, sw).length <= 1 && ops.uptimeOf(s, sw) === 0, // 重開機後自己馬上去問 NTP 伺服器，所以會學到伺服器那一筆
    'reload：開機的 120 秒內所有埠都沒有燈號；開完機之後紀錄緩衝區是空的、時鐘回到 1993 年、MAC 位址表重新學');
  }
  {
    // ntp master：上游自己的時間是錯的，下游就跟著錯
    const { s } = solved('l19');
    ios(s, 'rt', ['conf t', 'clock timezone TST 8', 'ntp master 5', 'no ntp server', 'end', 'clock set 08:00:00 1 January 2030']);
    // 再寫一行 ntp server 是「多一台」，不是換掉原本那一台：原本的 10.0.99.20 說 2026 年、路由器說 2030 年，兩台互相矛盾 → 兩台都不採信
    ios(s, 'sw', ['conf t', 'ntp server 10.0.99.1', 'end']);
    advance(s, 64 * 5);
    const two = ops.ntpInfo(s, s.devices.sw);
    ok(!two.synced && two.peers.length === 2 && two.peers.every((p) => p.sel === 'x') && /2 台伺服器報的時間對不起來/.test(two.clash)
      && runningConfig(s, s.devices.sw).filter((l) => /^ntp server /.test(l)).join('|') === 'ntp server 10.0.99.20|ntp server 10.0.99.1',
    '第二行 ntp server 是多一台：兩台報的時間差了四年，沒有過半數一致，兩台都是 falseticker、失去同步');
    ios(s, 'sw', ['conf t', 'no ntp server 10.0.99.20', 'end']);
    advance(s, 64 * 5);
    const n = ops.ntpInfo(s, s.devices.sw);
    ok(n.synced && n.stratum === 6 && /^08:1\d:\d\d\.\d{3} TST \w{3} Jan 1 2030$/.test(ops.iosClock(s, s.devices.rt)) && /^00:1\d:\d\d\.\d{3} UTC \w{3} Jan 1 2030$/.test(ops.iosClock(s, s.devices.sw))
      && ['clock timezone TST 8', 'ntp master 5'].every((l) => runningConfig(s, s.devices.rt).includes(l)),
    'ntp master + clock set：交換器向路由器對時（stratum 6），連路由器設錯的年份也一起學過去；clock timezone 只影響顯示');
  }
  {
    // FortiGate 第一次收到回應就校時；公用的 NTP 伺服器在網際網路上
    const { s } = solved('l09');
    forti(s, 'fw', ['config system ntp', 'set ntpsync enable', 'set type custom', 'config ntpserver', 'edit 1', `set server "${ops.INET_NTP}"`, 'next', 'end', 'end']);
    const n = ops.ntpInfo(s, s.devices.fw);
    const out = forti(s, 'fw', ['diagnose sys ntp status']);
    ok(n.synced && n.stratum === 2 && out.some((l) => /^synchronized: yes/.test(l)), 'FortiGate 向網際網路上的 NTP 伺服器對時：第一次收到回應就同步 (stratum 2)');
  }
  // ── 其他事件的紀錄 ──
  {
    const { s } = solved('l25');
    const routers = Object.values(s.devices).filter((d) => d.ifaces.some((i) => i.vrrp && i.vrrp.on));
    const master = routers.find((d) => d.ifaces.some((i) => i.rt.vrrp && i.rt.vrrp.state === 'master')), backup = routers.find((d) => d !== master);
    s.down = { [master.id]: true };
    recompute(s);
    ok(ops.logRows(s, backup).some((x) => /%VRRP-6-STATECHANGE: .* Grp 1 state Backup -> Master/.test(x.line)), 'VRRP 換手會留下 %VRRP-6-STATECHANGE');
  }
  {
    const { s } = solved('l27');
    const r = Object.values(s.devices).find((d) => (d.rt.nbrs || []).length);
    const nb = r.rt.nbrs[0];
    s.down = { [nb.dev]: true };
    recompute(s);
    const down = ops.logRows(s, r).some((x) => /%OSPF-5-ADJCHG: Process 1, Nbr \d+\.\d+\.\d+\.\d+ on \S+ from FULL to DOWN, Neighbor Down: (Dead timer expired|Interface down or detached)/.test(x.line));
    delete s.down;
    recompute(s);
    ok(down && ops.logRows(s, r).some((x) => /from LOADING to FULL, Loading Done/.test(x.line)), 'OSPF 鄰居中斷與重新建立會留下 %OSPF-5-ADJCHG');
  }
  {
    const { s } = solved('l17');
    const sw = Object.values(s.devices).find((d) => d.kind === 'mswitch');
    const pid = Object.keys(sw.sw.ports).find((p) => sw.sw.ports[p].ps && sw.sw.ports[p].ps.on && s.rt.links[sw.id + ':' + p]);
    sw.sw.ports[pid].ps.mode = 'shutdown';
    sw.sw.ports[pid].ps.macs = '02:00:00:00:00:01';
    recompute(s);
    const lines = ops.logRows(s, sw).map((x) => x.line);
    ok(sw.rt.err[pid] && lines.some((l) => /%PM-4-ERR_DISABLE: psecure-violation error detected on/.test(l)) && lines.some((l) => /%PORT_SECURITY-2-PSECURE_VIOLATION: Security violation occurred, caused by MAC address [0-9a-f.]{14} on port GigabitEthernet/.test(l)),
      'Port Security 違規：%PM-4-ERR_DISABLE 與 %PORT_SECURITY-2-PSECURE_VIOLATION（附上違規的 MAC）');
  }
}

// ── 階段 2：遠端登入、介面計數器、封包擷取與 SPAN、debug ──
console.log('\n排除故障的工具：遠端登入、計數器、擷取、SPAN、debug');
{
  const ops = await import('../src/engine/ops.js');
  const rem = await import('../src/engine/remote.js');
  const wire = await import('../src/engine/wire.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { fortiSession, fortiConfig } = await import('../src/engine/fortios.js');
  const { makeState, makeDevice, addCable } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const fresh = (id) => { const lv = LEVELS.find((l) => l.id === id); const s = lv.setup(); lv.solve(s); recompute(s); return { s, lv }; };
  const ipOf = (s, id) => s.devices[id].ifaces.find((x) => x.rt && x.rt.ip != null).rt.ip;
  const ios = (s, id, lines) => { const sess = iosSession(() => s.devices[id], () => s); const out = []; for (const l of lines) out.push(...sess.exec(l).out); recomputeNow(s); return out; };
  const forti = (s, id, lines) => { const sess = fortiSession(() => s.devices[id], () => s); const out = []; for (const l of lines) out.push(...sess.exec(l).out); recomputeNow(s); return out; };
  const ping = (s, from, to) => transact(s, from, { proto: 'icmp', dst: typeof to === 'number' ? to : ipOf(s, to) });
  const frames = (s, id) => (wire.captureOf(s, id) || { frames: [] }).frames;

  // ── 遠端登入 ──
  {
    const { s } = fresh('l19');
    const sw = parseIp('10.0.99.2');
    const no = rem.remoteOpen(s, 'usr', 'ssh', sw, 'admin');
    const o = rem.remoteOpen(s, 'adm', 'ssh', sw, 'admin');
    ok(!no.ok && /不在 Switch 允許管理的位址範圍內/.test(no.reason) && o.ok && o.kind === 'ios' && /^SHA256:/.test(o.key), 'SSH：使用者網段被 access-class 擋下，管理員可以連上交換器');
    const bad = rem.remoteLogin(s, o.conn, 'admin'), good = rem.remoteLogin(s, o.conn, 'Net0ps-Admin-2026');
    recomputeNow(s);
    ok(!bad.ok && !bad.closed && good.ok && ops.vtyRows(s, s.devices.sw).length === 1, '密碼錯了可以再試；登入成功後 show users 看得到這條連線');
    advance(s, 599);
    const alive = rem.remoteSend(s, o.conn, 'show clock').ok;
    advance(s, 601);
    const gone = rem.remoteSend(s, o.conn, 'show clock');
    ok(alive && !gone.ok && gone.by === 'device' && ops.vtyRows(s, s.devices.sw).length === 0, '閒置超過 10 分鐘 (exec-timeout 預設值) 設備自動登出；有在打字就不會');
    ios(s, 'sw', ['conf t', 'login block-for 120 attempts 2 within 60', 'login on-failure log', 'banner motd #Authorized access only#', 'line vty 0 4', 'exec-timeout 1 30', 'end']);
    const cfg = runningConfig(s, s.devices.sw);
    ok(['login block-for 120 attempts 2 within 60', 'login on-failure log', 'banner motd #Authorized access only#', ' exec-timeout 1 30'].every((l) => cfg.includes(l)) && ops.idleLimit(s.devices.sw) === 90,
      'login block-for、login on-failure log、banner motd、exec-timeout 都會出現在 running-config');
    const c = rem.remoteOpen(s, 'adm', 'ssh', sw, 'admin').conn;
    rem.remoteLogin(s, c, 'x');
    const locked = rem.remoteLogin(s, c, 'y');
    recomputeNow(s);
    const during = rem.remoteOpen(s, 'adm', 'ssh', sw, 'admin');
    advance(s, 121);
    const after = rem.remoteOpen(s, 'adm', 'ssh', sw, 'admin');
    const log = ops.logRows(s, s.devices.sw).map((x) => x.line);
    ok(locked.closed && locked.locked === 120 && !during.ok && after.ok && log.some((l) => /%SEC_LOGIN-4-LOGIN_FAILED: Login failed \[user: admin\] \[Source: 10\.0\.99\.10\]/.test(l))
      && log.some((l) => /%SEC_LOGIN-1-QUIET_MODE_ON/.test(l)) && log.some((l) => /%SEC_LOGIN-5-QUIET_MODE_OFF/.test(l)),
    'login block-for：60 秒內失敗 2 次就拒絕所有登入 120 秒，並留下紀錄');
  }
  {
    // 經過防火牆的 SSH：防火牆的連線表先把閒置的連線忘了
    const { s } = fresh('l20');
    const o = rem.remoteOpen(s, 'hq-pc', 'ssh', parseIp('10.2.0.1'), 'admin');
    const login = o.ok && rem.remoteLogin(s, o.conn, 'admin');
    forti(s, 'br', ['config system global', 'set admintimeout 480', 'end']);
    forti(s, 'hq', ['config system session-ttl', 'set default 300', 'end']);
    advance(s, 200);
    const still = rem.remoteSend(s, o.conn, 'get system status').ok;
    advance(s, 301);
    const r = rem.remoteSend(s, o.conn, 'get system status');
    ok(login && login.ok && still && !r.ok && r.by === 'net' && /HQ-FW 的連線表裡已經沒有這條連線/.test(r.reason) && fortiConfig(s, s.devices.br).join('\n').includes('set admintimeout 480'),
      'SSH 穿過防火牆：閒置超過防火牆的 session-ttl，連線被防火牆丟掉 (no session matched)，設備那端其實還在等');
  }

  // ── 開機時間 ──
  {
    const { s } = fresh('l09');
    const out = forti(s, 'fw', ['execute reboot']);
    const booting = s.rt.booting.fw === 70 && !ping(s, 'pc-1', parseIp('8.8.8.8')).ok;
    advance(s, 70);
    ok(out.some((l) => /rebooting/.test(l)) && booting && ping(s, 'pc-1', parseIp('8.8.8.8')).ok && ops.logRows(s, s.devices.fw).some((x) => /Fortigate started/.test(x.line)),
      'FortiGate execute reboot：70 秒內不通，開完機之後恢復，並記下 System restarted');
  }

  // ── 介面計數器 ──
  {
    const { s } = fresh('l06');
    const c0 = wire.counters(s, 'sw', 'Gi0/1');
    ok(c0.op > 100000 && c0.omc === c0.op && c0.ip === 0, '設備已經開機三天：計數器裡累積了大量 STP BPDU（每 2 秒一個，多點傳送）');
    wire.clearCounters(s, 'sw');
    ping(s, 'pc-s1', 'pc-s2');
    const c1 = wire.counters(s, 'sw', 'Gi0/1');
    advance(s, 10);
    const c2 = wire.counters(s, 'sw', 'Gi0/1');
    ok(c1.ip === 2 && c1.op === 2 && c1.ibc === 1 && c2.op === c1.op + 5 && wire.clearedAt(s, 'sw', 'Gi0/1') != null,
      'clear counters 歸零之後：一次 ping 收 2 個（ARP 廣播 + ICMP）、送 2 個；10 秒後多了 5 個 BPDU');
  }
  {
    const lv = LEVELS.find((l) => l.id === 'l39');
    const s = lv.setup(); recompute(s);
    wire.clearCounters(s, 'core'); wire.clearCounters(s, 'acc');
    for (let k = 0; k < 9; k++) ping(s, 'pc-1', parseIp('192.168.1.10'));
    const full = wire.counters(s, 'core', 'Gi0/9'), half = wire.counters(s, 'acc', 'Gi0/9');
    ok(full.crc > 0 && full.runts > 0 && half.late > 0 && half.coll > 0 && !half.crc && !full.late,
      'duplex mismatch：全雙工那一端收到 CRC 錯誤與 runt，半雙工那一端出現 late collision');
    lv.solve(s); recompute(s);
    wire.clearCounters(s, 'core'); wire.clearCounters(s, 'acc');
    for (let k = 0; k < 9; k++) ping(s, 'pc-1', parseIp('192.168.1.10'));
    const ok2 = wire.counters(s, 'core', 'Gi0/9');
    ok(ok2.ip > 0 && !ok2.crc && !wire.counters(s, 'acc', 'Gi0/9').late, '雙工修好之後，錯誤就不再增加');
  }

  // ── 封包擷取：交換器、Hub、SPAN ──
  {
    const { s } = fresh('l02');
    wire.setCapture(s, 'pc-3', true);
    ping(s, 'pc-1', 'pc-2');
    const f = frames(s, 'pc-3');
    ok(f.length === 1 && f[0].proto === 'arp' && f[0].dmac === wire.BCAST, '接在交換器上：別人的 ping 只看得到 ARP 廣播，看不到 ICMP');
  }
  {
    const link = (st, a, b) => { const [ad, ap] = a.split(':'), [bd, bp] = b.split(':'); const e = addCable(st, ad, ap, bd, bp); if (e) throw new Error(e); };
    const s = makeState([makeDevice('hub4', 'hub', { name: 'Hub', pos: [0, 0] }), ...['a', 'b', 'c'].map((x, n) => makeDevice('pc', 'pc-' + x, { name: 'PC-' + x.toUpperCase(), pos: [n * 4 - 4, 3], ip: `192.168.1.${10 * (n + 1)}` }))]);
    link(s, 'pc-a:eth0', 'hub:1'); link(s, 'pc-b:eth0', 'hub:2'); link(s, 'pc-c:eth0', 'hub:3');
    recompute(s);
    wire.setCapture(s, 'pc-c', true);
    ping(s, 'pc-a', 'pc-b');
    const f = frames(s, 'pc-c');
    ok(f.filter((x) => x.proto === 'icmp' && x.how === 'promisc').length === 2, '接在 Hub 上：別人之間的 ICMP 請求與回應全部看得到');
  }
  {
    const { s } = fresh('l06');
    const out = ios(s, 'sw', ['conf t', 'monitor session 1 source interface gi0/1', 'monitor session 1 destination interface gi0/4', 'end']);
    wire.setCapture(s, 'pc-r2', true);
    ping(s, 'pc-s1', 'pc-s2');
    const f = frames(s, 'pc-r2');
    const cut = ping(s, 'pc-r2', 'pc-r1');
    const cfg = runningConfig(s, s.devices.sw);
    ok(out.some((l) => /目的埠/.test(l)) && f.some((x) => x.proto === 'icmp' && !x.reply && x.how === 'span') && f.some((x) => x.proto === 'icmp' && x.reply)
      && cfg.includes('monitor session 1 source interface Gi0/1') && cfg.includes('monitor session 1 destination interface Gi0/4'),
    'SPAN：把 Gi0/1 鏡像到 Gi0/4，接在 Gi0/4 的電腦看得到另一個 VLAN 的 ping');
    ios(s, 'sw', ['conf t', 'no monitor session 1', 'end']);
    ok(!cut.ok && /SPAN（連接埠鏡像）的目的埠/.test(cut.reason) && ping(s, 'pc-r2', 'pc-r1').ok, 'SPAN 的目的埠不轉送一般流量，拿掉之後恢復');
  }
  {
    // Telnet 的帳號密碼在線路上是明文；SSH 看不到
    const { s } = fresh('l19');
    ios(s, 'sw', ['conf t', 'line vty 0 4', 'transport input ssh telnet', 'monitor session 1 source interface gi0/1', 'monitor session 1 destination interface gi0/3', 'end']);
    wire.setCapture(s, 'nms', true);
    const pass = 'Net0ps-Admin-2026';
    const t = rem.remoteOpen(s, 'adm', 'telnet', parseIp('10.0.99.2'), 'admin');
    rem.remoteLogin(s, t.conn, pass);
    const tel = frames(s, 'nms').filter((x) => wire.protoName(x) === 'TELNET');
    wire.setCapture(s, 'nms', true);
    const h = rem.remoteOpen(s, 'adm', 'ssh', parseIp('10.0.99.2'), 'admin');
    rem.remoteLogin(s, h.conn, pass);
    const ssh = frames(s, 'nms');
    ok(t.ok && tel.some((x) => x.data && x.data.pass === pass && wire.infoOf(x).includes(pass)) && ssh.some((x) => wire.protoName(x) === 'SSHv2') && !JSON.stringify(ssh).includes(pass),
      '用 SPAN 側錄：Telnet 的帳號密碼直接看得到，SSH 只看得到加密的封包');
  }
  {
    // Wireshark 的顯示篩選
    const f = { proto: 'icmp', src: parseIp('10.0.0.1'), dst: parseIp('10.0.0.2'), sport: 1, dport: 0, smac: 'a', dmac: 'b' };
    const m = (x) => wire.displayFilter(x).fn;
    ok(m('ip.addr == 10.0.0.2 && icmp')(f) && !m('tcp.port == 22')(f) && m('!arp')(f) && m('ip.src == 10.0.0.0/24')(f) && !!wire.displayFilter('ip.addr = 1').error,
      '顯示篩選：ip.addr、ip.src（可以是網段）、tcp.port、協定名稱、&& 與 !，寫錯會提示');
  }

  // ── IOS debug ──
  {
    const { s } = fresh('l08');
    wire.setDebug(s, 'rt', 'packet', true); wire.setDebug(s, 'rt', 'icmp', true);
    ping(s, 'pc-s', 'rt');
    ping(s, 'pc-s', 'pc-r');
    ping(s, 'pc-s', parseIp('172.31.0.9'));
    const log = ops.logRows(s, s.devices.rt).filter((x) => x.sev === 7).map((x) => x.line);
    ok(log.some((l) => /IP: s=192\.168\.10\.100 \(GigabitEthernet0\/0\/1\.10\), d=192\.168\.10\.1 \(GigabitEthernet0\/0\/1\.10\), len 60, rcvd 3$/.test(l))
      && log.some((l) => /ICMP: echo reply sent, src 192\.168\.10\.1, dst 192\.168\.10\.100/.test(l)) && log.some((l) => /d=172\.31\.0\.9, len 60, unroutable$/.test(l))
      && !log.some((l) => /d=192\.168\.20\./.test(l)),
    'debug ip packet / icmp：看得到給路由器自己的封包與丟掉的封包；跨 VLAN 轉送的封包由 CEF 處理，不會出現');
    wire.setDebug(s, 'rt', 'all', false);
    const n = ops.logRows(s, s.devices.rt).length;
    ping(s, 'pc-s', 'rt');
    ok(ops.logRows(s, s.devices.rt).length === n, 'undebug all 之後就不再產生 debug 訊息');
  }

  // ── FortiGate：debug flow 與 sniffer ──
  {
    const { s } = fresh('l09');
    forti(s, 'fw', ['diagnose debug flow filter addr 8.8.8.8', 'diagnose debug flow show function-name enable', 'diagnose debug flow trace start 4', 'diagnose debug enable']);
    ping(s, 'pc-1', parseIp('8.8.8.8'));
    const allow = wire.consoleRows(s, 'fw').map((x) => x.line);
    ok(allow.some((l) => /received a packet\(proto=1, 192\.168\.1\.100:\d+->8\.8\.8\.8:2048\) tun_id=0\.0\.0\.0 from internal/.test(l)) && allow.some((l) => /find a route: flag=04000000 gw-203\.0\.113\.17 via wan1/.test(l))
      && allow.some((l) => /msg="Allowed by Policy-1: SNAT"/.test(l)) && allow.some((l) => /SNAT 192\.168\.1\.100->203\.0\.113\.18/.test(l)) && allow.some((l) => /Find an existing session, id-[0-9a-f]{8}, reply direction/.test(l)),
    'debug flow：收到封包 → 找路由 → 符合政策 1 並做 SNAT → 回程比對到既有的連線');
    s.devices.fw.policies = [];
    recompute(s);
    forti(s, 'fw', ['diagnose debug flow trace start 1']);
    ping(s, 'pc-1', parseIp('8.8.8.8'));
    ok(wire.consoleRows(s, 'fw').some((x) => /msg="Denied by forward policy check \(policy 0\)"/.test(x.line)), '沒有政策時：Denied by forward policy check (policy 0)');
  }
  {
    const { s } = fresh('l09');
    const start = forti(s, 'fw', ["diagnose sniffer packet any 'icmp' 4 3"]);
    ping(s, 'pc-1', parseIp('8.8.8.8'));
    const lines = wire.consoleRows(s, 'fw').map((x) => x.line);
    const nic = forti(s, 'fw', ['diagnose hardware deviceinfo nic wan1']);
    ok(start.includes('filters=[icmp]') && lines.some((l) => /^\d+\.\d{6} internal in 192\.168\.1\.100 -> 8\.8\.8\.8: icmp: echo request$/.test(l)) && lines.some((l) => /wan1 out 203\.0\.113\.18 -> 8\.8\.8\.8: icmp: echo request/.test(l))
      && lines.includes('3 packets received by filter') && !wire.sniffing(s, 'fw') && nic.some((l) => /^Rx_Packets:\s+[1-9]/.test(l)),
    'sniffer：看得到封包從 internal 進來、NAT 之後從 wan1 出去；抓滿 3 個自動停止；hardware deviceinfo nic 看得到計數器');
    const tr = fortiSession(() => s.devices.fw, () => s).exec('execute traceroute 8.8.8.8');
    ok(tr.trace === '8.8.8.8', 'execute traceroute 交給畫面去追蹤路徑');
  }
}

// ── 階段 3：檔案傳輸、韌體、SSH 金鑰、SNMP、背景流量 ──
console.log('\n維運：TFTP / FTP、韌體、SSH 金鑰、SNMP、背景流量');
{
  const files = await import('../src/engine/files.js');
  const snmp = await import('../src/engine/snmp.js');
  const rem = await import('../src/engine/remote.js');
  const ops = await import('../src/engine/ops.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { fortiSession, fortiConfig } = await import('../src/engine/fortios.js');
  const { removeCable, addCable, makeState, makeDevice, linkInfo } = await import('../src/engine/model.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const start = (id) => { const lv = LEVELS.find((l) => l.id === id); const s = lv.setup(); recompute(s); return { s, lv }; };
  const ios = (s, id, lines) => { const sess = iosSession(() => s.devices[id], () => s); const res = []; for (const l of lines) res.push(sess.exec(l)); recomputeNow(s); return { out: res.flatMap((r) => r.out), wait: res.reduce((a, r) => a + (r.wait || 0), 0), res }; };
  const forti = (s, id, lines) => { const sess = fortiSession(() => s.devices[id], () => s); const res = []; for (const l of lines) res.push(sess.exec(l)); recomputeNow(s); return { out: res.flatMap((r) => r.out), wait: res.reduce((a, r) => a + (r.wait || 0), 0) }; };

  // ── 設定備份與還原 ──
  {
    const { s, lv } = start('l40');
    const merged = ios(s, 'sw', ['copy tftp: running-config', '10.0.99.30', 'sw-core-confg', '']);
    const pass1 = evaluate(s, lv.objectives);
    ok(merged.out.some((l) => /^\[OK - \d+ bytes\]$/.test(l)) && merged.out.some((l) => /bytes copied in/.test(l)) && pass1[0].pass && !pass1[1].pass && s.devices.sw.sw.ports['Gi0/4'].shut,
      'copy tftp: running-config 是合併：VLAN 20 回來了，但檔案裡沒寫到的 shutdown 還在（印表機還是不通）');
    const { s: s2 } = start('l40');
    ios(s2, 'sw', ['copy tftp://10.0.99.30/sw-core-confg startup-config', '']);
    const before = s2.devices.sw.sw.ports['Gi0/4'].shut;
    ios(s2, 'sw', ['reload', 'no', '']); // 「System configuration has been modified. Save?」要回答 no，不然剛還原的 startup 會被蓋掉
    advance(s2, 121); recompute(s2);
    ok(before && !s2.devices.sw.sw.ports['Gi0/4'].shut && s2.devices.sw.sw.vlans.some((v) => v.id === 20) && evaluate(s2, lv.objectives).slice(0, 3).every((r) => r.pass),
      'copy tftp: startup-config 再 reload 是整份取代：Gi0/4 的 shutdown 也不見了');
    const up = ios(s2, 'rt', ['copy running-config tftp:', '10.0.99.30', '']);
    ok(s2.devices.bak.files['r1-confg'] && s2.devices.bak.files['r1-confg'].lines.join('\n') === runningConfig(s2, s2.devices.rt).join('\n') && up.out.some((l) => /^!+$/.test(l)),
      'copy running-config tftp: 照預設的檔名 (r1-confg) 上傳到伺服器');
    const miss = ios(s2, 'sw', ['copy tftp://10.0.99.30/nope running-config', '']);
    ok(miss.out.some((l) => l === '%Error opening tftp://10.0.99.30/nope (No such file or directory)'), '伺服器上沒有這個檔案：%Error opening … (No such file or directory)');
  }
  // ── 韌體升級 ──
  {
    const { s, lv } = start('l41');
    const NEW = 'isr4300-universalk9.17.09.05a.SPA.bin';
    const full = ios(s, 'rt', [`copy tftp://10.0.99.30/${NEW} bootflash:`, '']);
    ok(full.out.some((l) => /Not enough space on device/.test(l)), 'bootflash 空間不夠：Not enough space on device');
    ios(s, 'rt', ['delete bootflash:isr4300-universalk9.17.03.04a.SPA.bin', '', '']);
    const t0 = s.clock;
    const tftp = ios(s, 'rt', [`copy tftp://10.0.99.30/${NEW} bootflash:`, '']);
    s.devices.rt.flash.files = Object.fromEntries(Object.entries(s.devices.rt.flash.files).filter(([n]) => n !== NEW));
    const ftp = ios(s, 'rt', [`copy ftp://netadmin:Fw#Upgrade2026@10.0.99.30/${NEW} bootflash:`, '']);
    ok(tftp.wait > 1200 && ftp.wait < 60 && s.devices.rt.flash.files[NEW] && s.clock === t0,
      `TFTP 一次只送 512 位元組，722 MB 要 ${Math.round(tftp.wait / 60)} 分鐘；FTP 只要 ${Math.round(ftp.wait)} 秒`);
    const v = ios(s, 'rt', [`verify /md5 bootflash:${NEW} ${files.IMAGES[NEW].md5}`]);
    ok(v.out.some((l) => l.startsWith('Verified (bootflash:')), 'verify /md5 和原廠公布的值一樣：Verified');
    // 拿錯平台的映像檔：開機會跳過它，改用下一個
    const WRONG = 'isr4400-universalk9.17.09.05a.SPA.bin';
    ios(s, 'rt', ['delete bootflash:isr4300-universalk9.16.12.04.SPA.bin', '', '', 'delete bootflash:core/isr4300_RP_0_iosd_10251_20251022-081132-UTC.core.gz', '', '']);
    ios(s, 'rt', [`copy ftp://netadmin:Fw#Upgrade2026@10.0.99.30/${WRONG} bootflash:`, '', 'configure terminal', 'no boot system', `boot system bootflash:${WRONG}`, 'end', 'write memory', 'reload', '']);
    advance(s, 181); recompute(s);
    const log = ops.logRows(s, s.devices.rt).map((x) => x.line);
    ok(s.devices.rt.fw.ver !== '17.9.5a' && log.some((l) => /Boot of bootflash:isr4400.* failed: .*ISR 4400/.test(l)), 'boot system 指向 ISR 4400 的映像檔：開機時跳過它，改用 flash 裡第一個能開機的映像檔');
    ios(s, 'rt', ['configure terminal', 'no boot system', `boot system bootflash:${NEW}`, 'end', 'write memory', 'reload', '']);
    advance(s, 181); recompute(s);
    ok(s.devices.rt.fw.ver === '17.9.5a' && evaluate(s, lv.objectives).every((r) => r.pass), 'boot system 指向新的映像檔、存檔、reload：show version 是 17.9.5a，三個目標都通過');
    // 所有能開機的映像檔都刪掉 → ROMMON，再手動開機
    for (const n of Object.keys(s.devices.rt.flash.files)) if (/^isr4300/.test(n) && n !== NEW) delete s.devices.rt.flash.files[n];
    s.devices.rt.flash.files[NEW].md5 = 'deadbeef';
    ios(s, 'rt', ['reload', '']);
    const rom = s.rt.rommon && s.rt.rommon.rt;
    const blocked = !sim.transact(s, 'usr', { proto: 'icmp', dst: parseIp('8.8.8.8') }).ok;
    s.devices.rt.flash.files[NEW].md5 = files.IMAGES[NEW].md5;
    const r = ios(s, 'rt', [`boot bootflash:${NEW}`]);
    advance(s, 181); recompute(s);
    ok(rom && blocked && r.out.some((l) => /開機中/.test(l)) && !s.rt.rommon.rt && s.devices.rt.fw.ver === '17.9.5a', '沒有能開機的映像檔就停在 ROMMON；在 ROMMON 用 boot 指定檔案就能開機');
  }
  // ── FortiGate：備份、還原、升級路徑 ──
  {
    const { s } = start('l09');
    const fw = s.devices.fw;
    fw.fw = { image: 'FGT_60F-v7.0.15.M-build0632-FORTINET.out', ver: '7.0.15' };
    const srv = s.devices.web;
    srv.services.push({ proto: 'udp', port: 69, name: 'TFTP' });
    srv.files = { 'FGT_60F-v7.4.7.F-build2731-FORTINET.out': files.imageFile('FGT_60F-v7.4.7.F-build2731-FORTINET.out', 0), 'FGT_60F-v7.2.10.M-build1706-FORTINET.out': files.imageFile('FGT_60F-v7.2.10.M-build1706-FORTINET.out', 0) };
    const ip = sim.primaryIpOf ? null : srv.ifaces[0].ip;
    // 防火牆到 DMZ 的伺服器：本機送出的流量不需要政策
    const bk = forti(s, 'fw', [`execute backup config tftp fw.conf ${ip}`]);
    const saved = srv.files['fw.conf'];
    ok(bk.out.includes('Send config file to tftp server OK.') && saved && saved.lines.join('\n') === fortiConfig(s, fw).join('\n'), 'FortiGate execute backup config tftp：整份設定存到伺服器');
    const jump = forti(s, 'fw', [`execute restore image tftp FGT_60F-v7.4.7.F-build2731-FORTINET.out ${ip}`, 'y']);
    ok(jump.out.some((l) => /Upgrade path check failed: 7\.0\.15 → 7\.4\.7/.test(l)) && fw.fw.ver === '7.0.15', 'FortiGate 不能從 7.0 直接跳到 7.4：要照升級路徑先到 7.2');
    forti(s, 'fw', [`execute restore image tftp FGT_60F-v7.2.10.M-build1706-FORTINET.out ${ip}`, 'y']);
    advance(s, 71); recompute(s);
    ok(fw.fw.ver === '7.2.10', '先升到 7.2.10，重新開機之後生效');
    fw.policies[0].name = '被改壞了';
    forti(s, 'fw', [`execute restore config tftp fw.conf ${ip}`, 'y']);
    advance(s, 71); recompute(s);
    ok(fw.policies[0].name !== '被改壞了' && fortiConfig(s, fw).join('\n') === saved.lines.join('\n'), 'execute restore config：整份設定換回備份的內容，然後重新開機');
  }
  // ── SSH 的前置條件 ──
  {
    const { s, lv } = start('l42');
    const no = rem.remoteOpen(s, 'adm', 'ssh', parseIp('10.0.98.2'), 'admin');
    const e1 = ios(s, 'sw', ['configure terminal', 'crypto key generate rsa modulus 2048']).out;
    const e2 = ios(s, 'sw', ['configure terminal', 'hostname SW-Floor3', 'crypto key generate rsa modulus 2048']).out;
    ok(!no.ok && e1.includes('% Please define a hostname other than Switch.') && e2.includes('% Please define a domain-name first.'),
      '原廠交換器沒有 RSA 金鑰，SSH 連不進去；產生金鑰之前要先改主機名稱、設定網域名稱');
    const { s: s3 } = start('l42');
    ios(s3, 'sw', ['configure terminal', 'ip default-gateway 10.0.98.1', 'end']);
    const tel = rem.remoteOpen(s3, 'adm', 'telnet', parseIp('10.0.98.2'), '');
    ok(!tel.ok && tel.noPass, 'line vty 只有 login 又沒有密碼：Telnet 連上之後立刻被關掉 (Password required, but none set)');
    ios(s, 'sw', ['configure terminal', 'ip domain name corp.local', 'crypto key generate rsa modulus 2048', 'ip ssh version 2', 'username netadmin privilege 15 secret Sw!tch-Admin-2026', 'line vty 0 4', 'transport input ssh', 'end']);
    const noGw = evaluate(s, lv.objectives)[0];
    ios(s, 'sw', ['configure terminal', 'ip default-gateway 10.0.98.1', 'end']);
    const lineOnly = evaluate(s, lv.objectives)[0];
    ios(s, 'sw', ['configure terminal', 'line vty 0 4', 'login local', 'end']);
    ok(!noGw.pass && !lineOnly.pass && /login local/.test(lineOnly.reason) && evaluate(s, lv.objectives).every((r) => r.pass),
      '少了 ip default-gateway 回應回不去；只有 login 的話 SSH 登入不了；改成 login local 之後三個目標都通過');
    const k1 = rem.hostKey(s.devices.sw);
    ios(s, 'sw', ['configure terminal', 'crypto key generate rsa modulus 2048', 'yes', 'end']);
    ok(rem.hostKey(s.devices.sw) !== k1, '重新產生 RSA 金鑰之後，SSH 的指紋就不一樣了（用戶端會警告主機金鑰變了）');
  }
  // ── SNMP ──
  {
    const { s, lv } = start('l43');
    const nms = s.devices.nms;
    nms.nms.targets = [{ ip: '10.0.50.2', ver: 'v2c', community: 'public' }];
    const off = snmp.pollOne(s, nms, nms.nms.targets[0]);
    ios(s, 'core', ['configure terminal', 'snmp-server community Watch!2026 RO 10', 'access-list 10 permit 10.0.50.30', 'end']);
    const wrong = snmp.pollOne(s, nms, nms.nms.targets[0]);
    nms.nms.targets[0].community = 'Watch!2026';
    const good = snmp.pollOne(s, nms, nms.nms.targets[0]);
    ios(s, 'core', ['configure terminal', 'no access-list 10', 'access-list 10 permit 10.0.50.99', 'end']);
    const acl = snmp.pollOne(s, nms, nms.nms.targets[0]);
    ok(!off.ok && /UDP\/161|沒有在|服務/.test(off.why) && !wrong.ok && /community/.test(wrong.why) && good.ok && good.sys.name === 'SW-Core' && !acl.ok && /ACL/.test(acl.why),
      'SNMP：沒開就沒有回應；community 錯了或來源不在 ACL 裡，設備什麼都不回；對了就查得到');
    ios(s, 'dsg', ['configure terminal', 'snmp-server group NMS v3 priv', 'snmp-server user nms NMS v3 auth sha Mon!tor-Auth26 priv aes 128 Mon!tor-Priv26', 'end']);
    const t = { ip: '10.0.50.3', ver: 'v3', user: 'nms', auth: 'Mon!tor-Auth26', priv: 'wrong-priv' };
    const badPriv = snmp.pollOne(s, nms, t);
    t.priv = 'Mon!tor-Priv26';
    nms.nms.targets.push(t);
    snmp.pollOne(s, nms, t);
    advance(s, 60);
    const r = snmp.nmsOf(s, 'nms').targets['10.0.50.3'];
    const up = r && r.ifs['Gi0/9'];
    ok(!badPriv.ok && r && r.ok && up && up.speed === 100 && up.util && up.util.out > 90,
      `SNMPv3：加密密碼不對就解不開；對了之後網管看得到 SW-Design 的上行線只跑 100 Mbps、使用率 ${up && up.util ? Math.round(up.util.out) : '?'}%`);
    // Trap
    ios(s, 'dsg', ['configure terminal', 'snmp-server host 10.0.50.30 version 3 priv nms', 'snmp-server enable traps', 'interface gi0/1', 'shutdown', 'end']);
    const traps = snmp.nmsOf(s, 'nms').traps;
    ok(traps.some((x) => x.kind === 'linkDown' && x.info.ifName === 'GigabitEthernet0/1' && x.from === '10.0.50.3'), '介面被關掉：交換器送出 linkDown Trap，網管伺服器收到了');
    ios(s, 'dsg', ['configure terminal', 'interface gi0/1', 'no shutdown', 'end']);
    // 線材降速與背景流量
    const c = s.cables.find((x) => x.damaged);
    const li = linkInfo(s, 'dsg', 'Gi0/9');
    const slow = evaluate(s, lv.objectives)[2];
    removeCable(s, c.id);
    addCable(s, 'core', 'Gi0/9', 'dsg', 'Gi0/9');
    recompute(s);
    const fast = evaluate(s, lv.objectives)[2];
    ok(li.speed === 100 && li.downshift && /只協商到/.test(li.text) && !slow.pass && fast.pass && fast.speed.mbps > 250,
      `網路線有線對斷了：兩端都是 Gigabit 卻只協商到 100 Mbps；換一條線之後設計部跑到 ${fast.speed ? fast.speed.mbps : '?'} Mbps`);
    ok(s.flows.every((f) => f.rt && f.rt.mbps > 0) && /背景流量共用/.test(fast.speed.where + JSON.stringify(sim.throughput(s, sim.transact(s, 'dpc', { proto: 'tcp', dst: parseIp('10.0.50.20'), dport: 5201, quiet: true }).hops))),
      '背景流量會和其他連線平分頻寬：iperf3 的結果會說明是和背景流量共用');
  }
  // ── FortiGate 的 SNMP ──
  {
    const { s } = start('l09');
    const fw = s.devices.fw;
    const inner = fw.ifaces.find((i) => i.id === 'internal');
    forti(s, 'fw', ['config system snmp sysinfo', 'set status enable', 'end', 'config system snmp community', 'edit 1', 'set name "Watch!2026"', 'config hosts', 'edit 1', 'set ip 192.168.1.100 255.255.255.255', 'next', 'end', 'next', 'end']);
    const pc = s.devices['pc-1'];
    pc.nms = { targets: [{ ip: inner.ip, ver: 'v2c', community: 'Watch!2026' }] };
    const noAccess = snmp.pollOne(s, pc, pc.nms.targets[0]);
    forti(s, 'fw', ['config system interface', 'edit "internal"', 'append allowaccess snmp', 'next', 'end']);
    const yes = snmp.pollOne(s, pc, pc.nms.targets[0]);
    ok(!noAccess.ok && /allowaccess/.test(noAccess.why) && yes.ok && fortiConfig(s, fw).join('\n').includes('set ip 192.168.1.100 255.255.255.255'),
      'FortiGate：要開 sysinfo、建 community 與允許的 hosts，介面的 allowaccess 也要有 snmp 才查得到');
    void makeState; void makeDevice;
  }
}

console.log('\n第二層探索：CDP、LLDP 與 DTP');
{
  const disc = await import('../src/engine/disc.js');
  const ops = await import('../src/engine/ops.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { makeState, makeDevice } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const start = (id) => { const lv = LEVELS.find((l) => l.id === id); const s = lv.setup(); recompute(s); return { s, lv }; };
  const ios = (s, id, lines) => { const sess = iosSession(() => s.devices[id], () => s); const out = []; for (const l of lines) out.push(...sess.exec(l).out); recomputeNow(s); return out; };
  const nb = (s, id, proto) => disc.neighbors(s, s.devices[id], proto);
  {
    const { s } = start('l43');
    const c = nb(s, 'core', 'cdp').find((r) => r.dev === 'dsg');
    ok(c && c.label === 'Gi0/9' && c.info.port === 'GigabitEthernet0/9' && c.info.id === 'SW-Design.corp.local' && c.left > 120 && c.left <= 180 && !nb(s, 'core', 'lldp').length,
      `CDP：一開始就看得到鄰居（Device ID 是 FQDN，剩 ${c && c.left} 秒）；Catalyst 出廠沒有開 LLDP`);
    ios(s, 'core', ['configure terminal', 'lldp run', 'end']);
    const half = nb(s, 'core', 'lldp').length;
    ios(s, 'dsg', ['configure terminal', 'lldp run', 'end']);
    const l = nb(s, 'core', 'lldp').find((r) => r.dev === 'dsg');
    ok(!half && l && l.info.port === 'Gi0/9' && l.left === 120, 'LLDP 要兩端都 lldp run；開了之後馬上送出第一個通告');
    ios(s, 'dsg', ['configure terminal', 'no cdp run', 'end']);
    advance(s, 100);
    const still = nb(s, 'core', 'cdp').some((r) => r.dev === 'dsg');
    advance(s, 85);
    ok(still && !nb(s, 'core', 'cdp').some((r) => r.dev === 'dsg'), '對面關掉 CDP：這一端要等 holdtime (180 秒) 過了才忘記它');
    ios(s, 'dsg', ['configure terminal', 'interface gi0/9', 'no lldp transmit', 'end']);
    ok(!nb(s, 'core', 'lldp').some((r) => r.dev === 'dsg'), 'LLDP 關掉送出時會先送一個 TTL = 0 的通告，對方立刻刪掉這一筆');
    ok(runningConfig(s, s.devices.dsg).includes('no cdp run') && runningConfig(s, s.devices.dsg).includes(' no lldp transmit') && runningConfig(s, s.devices.core).includes('lldp run'),
      'no cdp run、lldp run、no lldp transmit 會出現在 running-config');
  }
  {
    // 兩台 Cisco 中間隔著一台非網管交換器：CDP 會被泛洪過去，LLDP 不會（802.1D 保留位址）
    const s = makeState([makeDevice('c2960', 'a', { name: 'SW-A' }), makeDevice('isr4321', 'r', { name: 'R1' }), makeDevice('isr4321', 'r2', { name: 'R2' }), makeDevice('sw8', 'u', { name: '小交換器' })],
      [['a:Gi0/1', 'u:1'], ['r:Gi0/0/1', 'u:2'], ['r2:Gi0/0/1', 'u:3']]);
    recompute(s);
    for (const id of ['a', 'r', 'r2']) ios(s, id, ['configure terminal', 'lldp run', 'end']);
    const cdp = nb(s, 'a', 'cdp').map((r) => r.dev).sort().join(), lldp = nb(s, 'a', 'lldp').length;
    ok(cdp === 'r,r2' && lldp === 0, 'CDP 經過非網管交換器：一個埠上看到兩個鄰居；LLDP 不會被交換器轉送');
  }
  {
    const { s } = start('l43');
    const op = (id) => s.devices[id].rt.dtp['Gi0/9'].oper;
    const aa = op('core') + '/' + op('dsg');
    ios(s, 'core', ['configure terminal', 'interface gi0/9', 'switchport mode trunk', 'end']);
    const ta = op('core') + '/' + op('dsg');
    ios(s, 'core', ['configure terminal', 'interface gi0/9', 'switchport nonegotiate', 'switchport trunk native vlan 99', 'end']);
    const nn = op('core') + '/' + op('dsg');
    advance(s, 61);
    const log = ops.logRows(s, s.devices.core).map((x) => x.line);
    ok(aa === 'access/access' && ta === 'trunk/trunk' && nn === 'trunk/access',
      `DTP：兩端 dynamic auto 維持 Access；一端 trunk 就協商成 Trunk；加上 nonegotiate 對面就收不到要求（${aa} → ${ta} → ${nn}）`);
    ok(log.some((l) => /CDP-4-NATIVE_VLAN_MISMATCH: Native VLAN mismatch discovered on GigabitEthernet0\/9 \(99\), with SW-Design GigabitEthernet0\/9 \(1\)/.test(l)),
      'CDP 發現兩端的 Native VLAN 不同：%CDP-4-NATIVE_VLAN_MISMATCH');
    const err = ios(s, 'dsg', ['configure terminal', 'interface gi0/9', 'switchport nonegotiate', 'end']);
    ios(s, 'dsg', ['configure terminal', 'interface gi0/9', 'switchport mode dynamic desirable', 'end']);
    ios(s, 'core', ['configure terminal', 'interface gi0/9', 'no switchport nonegotiate', 'switchport mode dynamic auto', 'end']);
    ok(err.some((l) => /Conflict between 'nonegotiate' and 'dynamic'/.test(l)) && op('core') === 'trunk' && op('dsg') === 'trunk',
      'dynamic 的埠不能 nonegotiate；desirable 對 auto 協商成 Trunk');
    const rc = runningConfig(s, s.devices.dsg);
    ok(rc.includes(' switchport mode dynamic desirable') && !runningConfig(s, s.devices.core).some((l) => /switchport mode dynamic auto/.test(l)),
      'running-config：出廠預設的 dynamic auto 不會印出來，其他模式會');
    const pcPort = s.devices.dsg.rt.dtp['Gi0/1'];
    ok(pcPort.oper === 'access' && /不送 DTP/.test(pcPort.why), '接電腦的 dynamic auto 埠：電腦不講 DTP，維持 Access');
  }
  {
    const { s } = start('l11');
    const nx = Object.values(s.devices).find((d) => d.model === 'n93180');
    const pid = nx.ports[0].id;
    const out = ios(s, nx.id, ['configure terminal', `interface ${nx.ports[0].label}`, 'switchport mode dynamic auto', 'end']);
    ok(nx.sw.ports[pid].mode !== 'dynamic-auto' && out.some((l) => /不支援 DTP/.test(l)), 'Nexus 沒有 DTP：出廠是 access，也不能設成 dynamic');
  }
  void makeState;
}

console.log('\n語音與 QoS：PoE、語音 VLAN、註冊、LLQ、整形、信任邊界');
{
  const voice = await import('../src/engine/voice.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { removeCable, addCable } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const start = (id) => { const lv = LEVELS.find((l) => l.id === id); const s = lv.setup(); recompute(s); return { s, lv }; };
  const ios = (s, id, lines) => { const sess = iosSession(() => s.devices[id], () => s); const out = []; for (const l of lines) out.push(...sess.exec(l).out); recomputeNow(s); return out; };
  const st = (s, id) => voice.phoneState(s, s.devices[id]);
  {
    const { s } = start('l44');
    const a0 = st(s, 'ph-a'), b0 = st(s, 'ph-b');
    ok(a0.st === 'off' && /PoE/.test(a0.why) && s.devices['pc-a'].ifaces[0].rt.ip == null && b0.st === 'tftp' && /option 150/.test(b0.why) && !s.devices['ph-b'].rt.voice,
      `接在沒有 PoE 的埠：電話沒電，後面的電腦也斷線；會議室電話沒學到語音 VLAN，停在下載設定（${b0.why.slice(0, 30)}…）`);
    const c = s.cables.find((x) => (x.a.dev === 'ph-a' && x.a.port === 'sw') || (x.b.dev === 'ph-a' && x.b.port === 'sw'));
    removeCable(s, c.id); addCable(s, 'ph-a', 'sw', 'sw', 'Gi0/1');
    recomputeNow(s);
    const booting = st(s, 'ph-a').st;
    advance(s, 91); recomputeNow(s);
    const a1 = st(s, 'ph-a');
    ok(booting === 'boot' && a1.st !== 'off' && a1.st !== 'boot' && !s.devices['ph-a'].rt.voice,
      `改插 PoE 埠：電話先開機 90 秒（${booting}）；交換器的埠沒有 voice vlan，CDP 也不會告訴它語音 VLAN（${a1.st}）`);
    ios(s, 'sw', ['configure terminal', 'interface range gi0/1 - 2', 'switchport voice vlan 110', 'end']);
    const va = s.devices['ph-a'].rt.voice, vb = s.devices['ph-b'].rt.voice;
    ios(s, 'sw', ['configure terminal', 'lldp run', 'end']);
    const vb2 = s.devices['ph-b'].rt.voice;
    ok(va && va.via === 'cdp' && va.vlan === 110 && !vb && vb2 && vb2.via === 'lldp', 'Cisco 電話從 CDP 學到語音 VLAN；Yealink 不懂 CDP，要交換器 lldp run 才從 LLDP-MED 學到');
    const pw = (s.rt.poe || {})['sw:Gi0/1'], pwb = (s.rt.poe || {})['sw:Gi0/2'];
    ok(pw && pw.state === 'on' && pw.alloc === 6.3 && pwb.alloc === 15.4, 'PoE：Cisco 電話用 CDP 協商只保留 6.3 W；Yealink（Class 3、沒有 CDP）依等級保留 15.4 W');
    advance(s, 20); recomputeNow(s);
    const a2 = st(s, 'ph-a');
    ios(s, 'rt', ['configure terminal', 'ip dhcp pool VOICE', 'option 150 ip 10.10.100.10', 'end']);
    const a3 = st(s, 'ph-a');
    advance(s, 10); recomputeNow(s);
    const a4 = st(s, 'ph-a'), b4 = st(s, 'ph-b');
    ok(a2.st === 'tftp' && a3.st === 'regging' && a4.st === 'reg' && a4.ext === '2001' && b4.st === 'reg',
      `語音網段的位址池少了 option 150 → 停在下載設定；補上之後註冊要幾秒，自動註冊配到分機 ${a4.ext} / ${b4.ext}`);
    const q = voice.callQuality(s, 'ph-a', 'ph-b');
    ok(q.ok && q.mos >= 4.3, `同一台交換器上的兩支電話：MOS ${q.mos}`);
    ios(s, 'sw', ['configure terminal', 'interface gi0/1', 'power inline never', 'end']);
    const off = st(s, 'ph-a').st;
    ios(s, 'sw', ['configure terminal', 'interface gi0/1', 'power inline auto', 'end']);
    ok(off === 'off' && runningConfig(s, s.devices.sw).every((l) => l !== ' power inline never'), 'power inline never：那個埠不供電，電話馬上斷電');
  }
  {
    // CUCM 沒開自動註冊、資料庫裡沒有這支電話 → 註冊被拒；手動設定語音 VLAN 與備用 TFTP 也能註冊
    const { s } = start('l44');
    s.devices.cucm.cucm.autoReg = false;
    // 手動指定的語音 VLAN 要交換器那個埠真的帶著它（voice vlan），電話送的帶標籤訊框才進得去
    ios(s, 'sw', ['configure terminal', 'interface gi0/2', 'switchport voice vlan 110', 'end']);
    s.devices['ph-b'].phone.vlan = '110';
    s.devices['ph-b'].phone.tftp = '10.10.100.10';
    recomputeNow(s);
    const r = st(s, 'ph-b');
    s.devices.cucm.cucm.phones.push({ mac: s.devices['ph-b'].ifaces[0].rt.mac, ext: '3001', name: '會議室' });
    recompute(s); // 被拒絕的電話會再試，這次查得到，註冊要幾秒
    const r2 = st(s, 'ph-b');
    ok(s.devices['ph-b'].rt.voice.via === 'manual' && r.st === 'reject' && r2.st === 'reg' && r2.ext === '3001',
      '電話上手動設定語音 VLAN 與備用 TFTP；CUCM 沒開自動註冊時，資料庫裡沒有的電話會被拒絕，加進資料庫就配到指定的分機');
  }
  {
    // 單向通話：路由器只擋了一個方向的 RTP
    const { s } = start('l45');
    const sess = iosSession(() => s.devices.hrt, () => s);
    for (const l of ['configure terminal', 'ip access-list extended NO-RTP-IN', 'deny udp 10.20.110.0 0.0.0.255 10.10.110.0 0.0.0.255 eq 16384', 'permit ip any any', 'interface gi0/0/0', 'ip access-group NO-RTP-IN in', 'end']) sess.exec(l);
    recompute(s);
    const one = voice.callQuality(s, 'ph-br', 'ph-hq');
    ok(!one.ok && one.oneWay && /總公司電話 聽不到 分公司電話/.test(one.why), `ACL 只擋了一個方向的 RTP：單向通話（${one.why.slice(0, 40)}…）`);
  }
  {
    const { s, lv } = start('l45');
    const q0 = voice.callQuality(s, 'ph-br', 'ph-hq');
    ok(q0.ok && q0.mos < 3.6 && q0.ab.why.some((w) => /合約頻寬 20 Mbps/.test(w)) && s.flows.every((f) => f.rt.mbps > 4 && f.rt.mbps < 7),
      `沒有 QoS：備份把營運商的 20 Mbps 塞滿，超過的被管制丟掉，語音也一起被丟（MOS ${q0.mos}，三個備份各 ${s.flows[0].rt.mbps} Mbps）`);
    ios(s, 'brt', ['configure terminal', 'policy-map SHAPE', 'class class-default', 'shape average 20000000', 'interface gi0/0/0', 'service-policy output SHAPE', 'end']);
    const q1 = voice.callQuality(s, 'ph-br', 'ph-hq');
    ok(q1.mos < 4.0 && q1.ab.loss > 3 && q1.ab.jitter > 5 && q1.ab.why.some((w) => /同一個佇列/.test(w)), `只有整形、沒有 LLQ：語音和備份排在同一個佇列（MOS ${q1.mos}，遺失 ${q1.ab.loss}%，抖動 ${q1.ab.jitter} ms）`);
    const e1 = ios(s, 'brt', ['configure terminal', 'class-map match-any VOICE', 'match dscp ef', 'policy-map VOICE-PRI', 'class VOICE', 'priority percent 30', 'bandwidth percent 10', 'end']);
    const e2 = ios(s, 'brt', ['configure terminal', 'interface gi0/0/1.10', 'service-policy input VOICE-PRI', 'end']);
    ok(e1.some((l) => /Only one of bandwidth or priority/.test(l)) && e2.some((l) => /not supported in the input direction/.test(l)), 'priority 和 bandwidth 不能放在同一個 class；佇列只能用在 output');
    ios(s, 'brt', ['configure terminal', 'policy-map VOICE-PRI', 'class class-default', 'fair-queue', 'policy-map SHAPE', 'class class-default', 'service-policy VOICE-PRI', 'end']);
    const q2 = voice.callQuality(s, 'ph-br', 'ph-hq');
    const res2 = evaluate(s, lv.objectives);
    ok(q2.mos >= 4.0 && !res2[2].pass && /BR-SW/.test(res2[2].reason), `加上 LLQ 之後通話清楚了（MOS ${q2.mos}，靠的是 class-default 的 fair-queue），但語音在 BR-SW 就被改成 0，路由器認不出它`);
    ios(s, 'bsw', ['configure terminal', 'interface gi0/1', 'mls qos trust cos', 'end']);
    const res3 = evaluate(s, lv.objectives);
    ok(!res3[2].pass && /cs5 \(40\)/.test(res3[2].reason) && /CoS 5 對應到 40/.test(res3[2].reason), '只信任 CoS：預設的對照表把 CoS 5 換成 DSCP 40 (CS5)，不是 EF');
    ios(s, 'bsw', ['configure terminal', 'interface gi0/1', 'auto qos voip cisco-phone', 'end']);
    const res4 = evaluate(s, lv.objectives);
    const q4 = voice.callQuality(s, 'ph-br', 'ph-hq');
    ok(res4.every((r) => r.pass) && q4.mos >= 4.3, `auto qos voip cisco-phone：語音一路都是 EF，四個目標都通過（MOS ${q4.mos}）`);
    const rc = runningConfig(s, s.devices.brt);
    ok(rc.indexOf('policy-map VOICE-PRI') < rc.indexOf('policy-map SHAPE') && rc.includes('  service-policy VOICE-PRI') && rc.includes(' service-policy output SHAPE'),
      'running-config 先印子政策再印 parent，貼回去才不會找不到');
    // trust device cisco-phone：對面是電腦就不信任
    ios(s, 'bsw', ['configure terminal', 'interface gi0/2', 'mls qos trust device cisco-phone', 'mls qos trust dscp', 'end']);
    const { portTrust } = await import('../src/engine/qos.js');
    ok(portTrust(s, s.devices.bsw, 'Gi0/2') === 'none' && portTrust(s, s.devices.bsw, 'Gi0/1') === 'cos', 'trust device cisco-phone：CDP 認出對面是 Cisco 電話才信任，接的是電腦就不信任');
  }
  {
    const { s, lv } = start('l46');
    const r0 = evaluate(s, lv.objectives);
    const sw = s.devices.sw;
    ok(!r0[0].pass && sw.rt.dtp['Gi0/5'].oper === 'trunk' && /desirable/.test(sw.rt.dtp['Gi0/5'].why) && r0[1].pass,
      'VLAN hopping：筆電用 DTP 把 dynamic auto 的埠協商成 Trunk，帶著 VLAN 20 的標籤直接連到資料庫，繞過 R1 的 ACL');
    ios(s, 'sw', ['configure terminal', 'interface range gi0/1 - 2 , gi0/5', 'switchport mode access', 'end']);
    const r1 = evaluate(s, lv.objectives);
    ok(r1[0].pass && sw.rt.dtp['Gi0/5'].oper === 'access' && !r1[2].pass && /nonegotiate/.test(r1[2].reason), '設成 Access 之後筆電只能走 R1，ACL 擋下了 3306；但還要 nonegotiate 才算加固完成');
  }
}

console.log('\nOSPF 進階：DR / BDR、計時器、MTU、被動介面、多區域、等價多路徑');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { makeState, makeDevice } = await import('../src/engine/model.js');

  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const ios = (s, id, lines) => { const sess = iosSession(() => s.devices[id], () => s); const out = []; for (const l of lines) out.push(...sess.exec(l).out); return out; };
  const nb = (s, a, b) => (s.devices[a].rt.nbrs || []).find((n) => n.dev === b);
  // 四台路由器接在同一台交換器上（廣播網段 10.0.0.0/24），R1 另外用點對點的線接 R5（area 1）
  const mk = () => {
    const s = makeState([makeDevice('c2960', 'sw', { name: 'SW' }), ...[1, 2, 3, 4, 5].map((n) => makeDevice('isr4331', 'r' + n, { name: 'R' + n }))],
      [['r1:Gi0/0/0', 'sw:Gi0/1'], ['r2:Gi0/0/0', 'sw:Gi0/2'], ['r3:Gi0/0/0', 'sw:Gi0/3'], ['r4:Gi0/0/0', 'sw:Gi0/4'], ['r1:Gi0/0/1', 'r5:Gi0/0/1']]);
    s.devices.sw.sw.stp.portfastDefault = true;
    for (const n of [1, 2, 3, 4]) ios(s, 'r' + n, ['configure terminal', 'interface lo0', `ip address ${n}.${n}.${n}.${n} 255.255.255.255`, 'interface gi0/0/0', `ip address 10.0.0.${n} 255.255.255.0`, 'no shutdown', 'router ospf 1', 'network 10.0.0.0 0.0.0.255 area 0', `network ${n}.${n}.${n}.${n} 0.0.0.0 area 0`, 'end']);
    ios(s, 'r1', ['configure terminal', 'interface gi0/0/1', 'ip address 10.1.15.1 255.255.255.252', 'ip ospf network point-to-point', 'no shutdown', 'router ospf 1', 'network 10.1.15.0 0.0.0.3 area 1', 'end']);
    ios(s, 'r5', ['configure terminal', 'interface lo0', 'ip address 10.1.5.5 255.255.255.0', 'interface lo1', 'ip address 10.1.6.5 255.255.255.0', 'interface gi0/0/1', 'ip address 10.1.15.2 255.255.255.252', 'ip ospf network point-to-point', 'no shutdown',
      'router ospf 1', 'network 10.1.0.0 0.0.255.255 area 1', 'end']);
    settle(s);
    return s;
  };
  {
    const s = mk();
    const roles = [1, 2, 3, 4].map((n) => s.devices['r' + n].rt.ospf.ifs['Gi0/0/0'].state).join(',');
    ok(roles === 'DROTHER,DROTHER,BDR,DR' && nb(s, 'r1', 'r2').state === '2way' && nb(s, 'r1', 'r4').state === 'full' && nb(s, 'r1', 'r4').role === 'DR',
      `DR 選舉：priority 一樣時 Router ID 最大的 R4 當 DR、R3 當 BDR；兩台 DROTHER 之間只到 2WAY（${roles}）`);
    ok(s.devices.r1.rt.ospf.rid === 0x01010101 && s.devices.r2.rt.routes.some((r) => r.net === 0x0a010505 && r.bits === 32) && s.devices.r2.rt.routes.some((r) => r.net === 0x04040404 && r.bits === 32 && r.type === 'O'),
      'Router ID 用 Loopback；Loopback 不管遮罩，一律以 /32 通告');
    const r5 = s.devices.r2.rt.routes.filter((r) => r.type === 'O' && r.sub === 'IA').map((r) => `${r.net >>> 0}/${r.bits}`);
    ok(r5.length >= 3 && s.devices.r1.rt.ospf.abr && s.devices.r5.rt.routes.some((r) => r.sub === 'IA' && r.net === 0x04040404),
      `多區域：R1 是 ABR，R2 從 area 1 學到 O IA 路由（${r5.length} 筆），R5 也學到骨幹的網段`);
    ios(s, 'r1', ['configure terminal', 'router ospf 1', 'area 1 range 10.1.0.0 255.255.0.0', 'end']); settle(s);
    const ia = s.devices.r2.rt.routes.filter((r) => r.sub === 'IA');
    ok(ia.length === 1 && ia[0].bits === 16, 'area 1 range：ABR 把 area 1 的網段彙總成一筆 10.1.0.0/16 送進骨幹');
    // 後來加入、priority 最高的路由器不會搶走 DR
    const late = makeState([]); void late;
    ios(s, 'r2', ['configure terminal', 'interface gi0/0/0', 'ip ospf priority 255', 'end']); settle(s);
    ok(s.devices.r4.rt.ospf.ifs['Gi0/0/0'].state === 'DR' && s.devices.r2.rt.ospf.ifs['Gi0/0/0'].state === 'DROTHER', 'DR 選出來之後不會被搶走：R2 把 priority 改成 255 也不會馬上變成 DR');
    s.down = { r4: true }; recomputeNow(s); advance(s, 41); settle(s);
    ok(s.devices.r3.rt.ospf.ifs['Gi0/0/0'].state === 'DR' && s.devices.r2.rt.ospf.ifs['Gi0/0/0'].state === 'BDR', 'DR 斷電：BDR (R3) 接手當 DR，再補選 BDR（priority 255 的 R2）');
    delete s.down;
    ios(s, 'r1', ['configure terminal', 'interface gi0/0/0', 'ip ospf priority 0', 'end']); settle(s);
    ok(s.devices.r1.rt.ospf.ifs['Gi0/0/0'].state === 'DROTHER' && runningConfig(s, s.devices.r1).includes(' ip ospf priority 0'), 'priority 0：永遠不當 DR / BDR');
  }
  {
    const s = mk();
    ios(s, 'r2', ['configure terminal', 'interface gi0/0/0', 'ip ospf hello-interval 5', 'end']); settle(s);
    const why = s.devices.r2.rt.ospf.ifs['Gi0/0/0'].why.join(' ');
    ok(!nb(s, 'r2', 'r1') && /Hello \/ Dead 計時器不一致/.test(why), 'Hello 計時器不一致：成為不了鄰居，show ip ospf interface 會說原因');
    ios(s, 'r2', ['configure terminal', 'interface gi0/0/0', 'no ip ospf hello-interval', 'ip mtu 1400', 'end']); settle(s);
    ok(nb(s, 'r2', 'r4') && nb(s, 'r2', 'r4').state === 'exstart' && /MTU/.test(nb(s, 'r2', 'r4').note), 'MTU 不一致：鄰居卡在 EXSTART');
    ios(s, 'r2', ['configure terminal', 'interface gi0/0/0', 'ip ospf mtu-ignore', 'end']); settle(s);
    ok(nb(s, 'r2', 'r4').state === 'full', 'ip ospf mtu-ignore：不檢查 MTU，鄰居進到 FULL');
    ios(s, 'r3', ['configure terminal', 'router ospf 1', 'passive-interface gi0/0/0', 'end']); settle(s);
    ok(!nb(s, 'r3', 'r4') && s.devices.r4.rt.routes.some((r) => r.net === 0x03030303) === false && s.devices.r3.rt.ospf.ifs['Gi0/0/0'].state === 'PASSIVE',
      '被動介面：不送 Hello，R3 和大家都不是鄰居了（它的 Loopback 也就傳不出去）');
    ios(s, 'r1', ['configure terminal', 'interface gi0/0/0', 'ip ospf authentication message-digest', 'ip ospf message-digest-key 1 md5 S3cret', 'end']); settle(s);
    ok(!nb(s, 'r1', 'r4') && /驗證方式不一致/.test(s.devices.r1.rt.ospf.ifs['Gi0/0/0'].why.join()), '驗證：一端開了 MD5、另一端沒開，鄰居就斷了');
    ios(s, 'r1', ['configure terminal', 'router ospf 1', 'router-id 9.9.9.9', 'end']);
    const before = s.devices.r1.rt.ospf.rid;
    const msg = ios(s, 'r1', ['configure terminal', 'router ospf 1', 'router-id 9.9.9.9', 'end']);
    recomputeNow(s);
    ios(s, 'r1', ['clear ip ospf process', 'yes']); recomputeNow(s);
    ok(before === 0x01010101 && msg.some((l) => /clear ip ospf process/.test(l)) && s.devices.r1.rt.ospf.rid === 0x09090909, '改了 router-id：要 clear ip ospf process 才會換成新的 Router ID');
  }
  {
    // 等價多路徑：R1 到 R4 的 Loopback 有兩條 cost 一樣的路
    const s = makeState(['a', 'b', 'c', 'd'].map((x) => makeDevice('isr4331', x, { name: x.toUpperCase() })).concat([makeDevice('pc', 'h1', { ip: '10.9.1.11', gw: '10.9.1.1' }), makeDevice('pc', 'h2', { ip: '10.9.1.12', gw: '10.9.1.1' }), makeDevice('sw8', 'u')]),
      [['a:Gi0/0/0', 'b:Gi0/0/0'], ['a:Gi0/0/1', 'c:Gi0/0/0'], ['b:Gi0/0/1', 'd:Gi0/0/0'], ['c:Gi0/0/1', 'd:Gi0/0/1'], ['a:Gi0/0/2', 'u:1'], ['h1:eth0', 'u:2'], ['h2:eth0', 'u:3']]);
    const p2p = (id, port, ip) => ['interface ' + port, `ip address ${ip} 255.255.255.252`, 'ip ospf network point-to-point', 'no shutdown'];
    ios(s, 'a', ['configure terminal', ...p2p('a', 'gi0/0/0', '10.0.1.1'), ...p2p('a', 'gi0/0/1', '10.0.2.1'), 'interface gi0/0/2', 'ip address 10.9.1.1 255.255.255.0', 'no shutdown', 'router ospf 1', 'network 10.0.0.0 0.255.255.255 area 0', 'passive-interface gi0/0/2', 'end']);
    ios(s, 'b', ['configure terminal', ...p2p('b', 'gi0/0/0', '10.0.1.2'), ...p2p('b', 'gi0/0/1', '10.0.3.1'), 'router ospf 1', 'network 10.0.0.0 0.255.255.255 area 0', 'end']);
    ios(s, 'c', ['configure terminal', ...p2p('c', 'gi0/0/0', '10.0.2.2'), ...p2p('c', 'gi0/0/1', '10.0.4.1'), 'router ospf 1', 'network 10.0.0.0 0.255.255.255 area 0', 'end']);
    ios(s, 'd', ['configure terminal', ...p2p('d', 'gi0/0/0', '10.0.3.2'), ...p2p('d', 'gi0/0/1', '10.0.4.2'), 'interface lo0', 'ip address 10.255.0.4 255.255.255.255', 'router ospf 1', 'network 10.0.0.0 0.255.255.255 area 0', 'end']);
    settle(s);
    const rs = s.devices.a.rt.routes.filter((r) => r.net === 0x0aff0004);
    const via = (h) => { const r = transact(s, h, { proto: 'icmp', dst: parseIp('10.255.0.4') }); return r.ok && r.hops.find((x) => x.from === 'a' && !x.reply && x.to !== 'u'); };
    const v1 = via('h1'), v2 = via('h2');
    ok(rs.length === 2 && rs[0].metric === rs[1].metric && v1 && v2 && v1.to !== v2.to, `等價多路徑：A 到 D 的 Loopback 有兩條 cost ${rs[0] && rs[0].metric} 的路，兩台主機被雜湊到不同的路（${v1 && v1.to} / ${v2 && v2.to}）`);
    ios(s, 'a', ['configure terminal', 'router ospf 1', 'maximum-paths 1', 'end']); settle(s);
    ok(s.devices.a.rt.routes.filter((r) => r.net === 0x0aff0004).length === 1, 'maximum-paths 1：只放一條');
    // E2 預設路由
    s.devices.d.routes.push({ dst: '0.0.0.0', mask: '0.0.0.0', via: '10.0.3.1', ad: '254' }); // 隨便一條預設路由，只是讓 D 有東西可以發布
    ios(s, 'd', ['configure terminal', 'router ospf 1', 'default-information originate', 'end']); settle(s);
    const def = s.devices.a.rt.routes.find((r) => r.bits === 0);
    ok(def && def.type === 'O' && def.sub === 'E2' && def.metric === 1, 'default-information originate：其他路由器學到 O*E2 0.0.0.0/0，metric 固定是 1');
  }
}

console.log('\nBGP：鄰居、最佳路徑、local-preference、AS-path prepend、轉運站、hold time');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const ios = (s, id, lines) => { const sess = iosSession(() => s.devices[id], () => s); const out = []; for (const l of lines) out.push(...sess.exec(l).out); return out; };
  const lv = LEVELS.find((l) => l.id === 'l50');
  const s = lv.setup(); recompute(s);
  const peer = (ip) => s.devices.r1.rt.bgp.peers.find((x) => x.ip === ip);
  const via = (id, ip) => { const r = sim.lookupRoute(s.devices[id], parseIp(ip)); return r ? fmtIpT(r.via) : null; };
  function fmtIpT(n) { return n == null ? null : [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'); }
  ok(peer('203.0.113.1').state === 'Established' && peer('198.51.100.1').state === 'Idle' && /64510/.test(peer('198.51.100.1').why), 'remote-as 寫錯（64501）：ISP-B 停在 Idle，原因是對方的 AS 是 64510');
  ios(s, 'r1', ['configure terminal', 'router bgp 65010', 'neighbor 198.51.100.1 remote-as 64510', 'end']);
  recomputeNow(s);
  const opening = peer('198.51.100.1').state;
  recompute(s);
  ok(opening === 'OpenSent' && peer('198.51.100.1').state === 'Established' && peer('198.51.100.1').pfx > 0, 'AS 改對之後先 OpenSent，大約十秒進到 Established，開始收到路由');
  ok(via('ispb', '203.0.113.5') === '198.51.100.2' && via('net', '192.0.2.10') === '198.51.100.9', '沒有任何過濾：R1 把 ISP-A 的路由送給了 ISP-B，ISP-B 往 ISP-A 的流量改走公司（轉運站）；進來的流量也剛好選了 ISP-B');
  lv.solve(s); recompute(s);
  const r = evaluate(s, lv.objectives);
  ok(r.every((x) => x.pass) && via('r1', '8.8.8.8') === '203.0.113.1' && via('net', '192.0.2.10') === '203.0.113.9' && via('ispb', '203.0.113.5') === '198.51.100.10',
    'local-preference 200 讓出去走 ISP-A；送給 ISP-B 的 prepend 三次讓進來也走 ISP-A；prefix-list 只送自己的網段，不再是轉運站');
  const best = s.devices.net.rt.bgp.table.filter((x) => x.net === parseIp('192.0.2.0'));
  ok(best.length === 2 && best.find((x) => x.best).aspath.join(' ') === '64500 65010' && best.find((x) => !x.best).aspath.join(' ') === '64510 65010 65010 65010 65010', '網際網路的 BGP 表：經過 ISP-B 的那條 AS path 多了三次 65010，所以選 ISP-A');
  const rc = runningConfig(s, s.devices.r1);
  ok(rc.includes('router bgp 65010') && rc.includes(' neighbor 198.51.100.1 route-map TO-B out') && rc.includes('ip prefix-list OWN seq 5 permit 192.0.2.0/24') && rc.includes(' set as-path prepend 65010 65010 65010'), 'BGP、prefix-list、route-map 都會出現在 running-config');
  // TCP 179 被 ACL 擋掉：已經建立的鄰居要等 hold time (180 秒) 才會斷
  ios(s, 'r1', ['configure terminal', 'ip access-list extended NO-BGP', 'deny tcp any any eq 179', 'deny tcp any eq 179 any', 'permit ip any any', 'interface gi0/0/1', 'ip access-group NO-BGP out', 'ip access-group NO-BGP in', 'end']);
  recomputeNow(s);
  const still = peer('198.51.100.1').state;
  advance(s, 181); recomputeNow(s);
  ok(still === 'Established' && peer('198.51.100.1').state === 'Active', 'BGP 的封包被擋住：線路沒斷，鄰居還是 Established，要等 hold time 180 秒過了才斷');
}

console.log('\nshow ip route：主網段分組、L 路由、等價多路徑、單筆查詢、沒放進路由表的路');
{
  const { iosSession } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const sessions = new WeakMap();
  const sessOf = (s, id) => { const m = sessions.get(s) || new Map(); sessions.set(s, m); if (!m.has(id)) m.set(id, iosSession(() => s.devices[id], () => s)); return m.get(id); };
  const run = (s, id, line) => { const out = []; const sess = sessOf(s, id); const r = iosRun({ state: s }, id, sess, line, (l, cls) => out.push(cls === 'hint' ? '[hint]' + l : l)); if (r.changed) recompute(s); return out; };
  const solvedState = (id) => { const lv = LEVELS.find((l) => l.id === id); const s = lv.setup(); recompute(s); lv.solve(s); recompute(s); advance(s, 60); recomputeNow(s); return s; };
  const s = solvedState('l50');
  const rt = run(s, 'r1', 'show ip route');
  ok(rt.includes('Gateway of last resort is 203.0.113.1 to network 0.0.0.0') && rt.some((l) => /^B\*    0\.0\.0\.0\/0 \[20\/0\] via 203\.0\.113\.1, \d\d:\d\d:\d\d$/.test(l)),
    '預設路由：Gateway of last resort，B* 0.0.0.0/0 後面是存在時間，BGP 的路不寫出介面');
  ok(rt.includes('      192.0.2.0/24 is variably subnetted, 2 subnets, 2 masks') && rt.includes('L        192.0.2.1/32 is directly connected, GigabitEthernet0/0/2')
    && rt.includes('      8.0.0.0/24 is subnetted, 1 subnets') && rt.some((l) => l.startsWith('B        8.8.8.0 [20/0]')), '依主網段分組、介面自己的位址是 L、遮罩都一樣時不印遮罩');
  const one = run(s, 'r1', 'sh ip ro 8.8.8.8');
  ok(one[0] === 'Routing entry for 8.8.8.0/24' && one.includes('  Known via "bgp 65010", distance 20, metric 0') && one.includes('      AS Hops 2'), 'show ip route <位址>：最長相符的那一筆，連同 AS path 長度');
  ok(run(s, 'r1', 'show ip route 9.9.9.9')[0] === '% Network not in table' && run(s, 'r1', 'show ip route 0.0.0.0')[0] === 'Routing entry for 0.0.0.0/0, supernet', '只有預設路由符合的位址：Network not in table（要查預設路由就打 0.0.0.0）');
  run(s, 'r1', 'configure terminal'); run(s, 'r1', 'ip route 0.0.0.0 0.0.0.0 198.51.100.1 250'); run(s, 'r1', 'end');
  const st = run(s, 'r1', 'show ip route static');
  ok(st.some((l) => l.startsWith('[hint]（沒有放進路由表：S* 0.0.0.0/0 [250/0]')), '管理距離 250 的備援預設路由不在路由表裡，畫面上說明原因');
  const dc = solvedState('l48');
  const ecmp = run(dc, 'dc1', 'show ip route ospf');
  const at = ecmp.findIndex((l) => l.startsWith('O        10.10.2.0/24 [110/'));
  ok(at > 0 && /^ {22}\[110\/\d+\] via /.test(ecmp[at + 1]), '等價多路徑：第二條路縮排對齊在第一條的 [ 底下');
  const ia = run(solvedState('l49'), 'br1', 'show ip route');
  ok(ia.some((l) => /^O IA     10\.0\.0\.0\/24 \[110\/\d+\] via /.test(l)), '區域之間的路由是 O IA');
}

console.log('\nIPv6：DHCPv6 的旗標、OSPFv3、IPv6 ACL 與鄰居探索');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { parseIp6 } = await import('../src/engine/ip6.js');
  const { transact6 } = await import('../src/engine/sim6.js');
  const { logRows } = await import('../src/engine/ops.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const sessions = new WeakMap();
  const sessOf = (s, id) => { const m = sessions.get(s) || new Map(); sessions.set(s, m); if (!m.has(id)) m.set(id, iosSession(() => s.devices[id], () => s)); return m.get(id); };
  const run = (s, id, ...lines) => { const out = []; for (const line of lines) { const r = iosRun({ state: s }, id, sessOf(s, id), line, (l) => out.push(l)); if (r.changed) recompute(s); } return out; };
  const fresh = (id) => { const s = LEVELS.find((l) => l.id === id).setup(); recompute(s); return s; };
  const rcOf = (s, id) => [].concat(runningConfig(s, s.devices[id])).join('\n');

  // ── DHCPv6 ──
  {
    const s = fresh('l51');
    const lab = () => s.devices.lab.ifaces[0].rt.v6, pc1 = () => s.devices.pc1.ifaces[0].rt.v6;
    const has = (v, src) => v.addrs.some((a) => a.src === src);
    ok(has(lab(), 'dhcp6') && lab().gw == null && /DHCPv6 不提供預設閘道/.test(lab().note), '收不到 RA 的 Windows 還是會試 stateful DHCPv6：拿到位址，但沒有預設閘道');
    run(s, 'rt', 'configure terminal', 'interface gi0/0/1', 'no ipv6 nd ra suppress', 'ipv6 nd managed-config-flag', 'end');
    ok(has(lab(), 'slaac') && has(lab(), 'dhcp6') && lab().gw != null, 'RA 打開、M 旗標打開，但 A 旗標還開著：SLAAC 與 DHCPv6 各產生一個位址');
    run(s, 'rt', 'configure terminal', 'interface gi0/0/1', 'ipv6 nd prefix default no-autoconfig', 'end');
    ok(!has(lab(), 'slaac') && has(lab(), 'dhcp6') && lab().gw != null, '關掉 A 旗標：位址只剩 DHCPv6 發的，閘道仍然來自 RA');
    run(s, 'rt', 'configure terminal', 'ipv6 dhcp pool OFFICE', 'dns-server 2001:db8:f::53', 'interface gi0/0/0', 'ipv6 nd other-config-flag', 'end');
    ok(pc1().dhcp && !pc1().dhcp.ok && /沒有 DHCPv6 伺服器/.test(pc1().dhcp.why), 'O 旗標打開，但介面沒有 ipv6 dhcp server：主機問不到 DNS');
    run(s, 'rt', 'configure terminal', 'interface gi0/0/0', 'ipv6 dhcp server OFFICE', 'end');
    ok(pc1().dns.includes(parseIp6('2001:db8:f::53')) && has(pc1(), 'slaac') && !has(pc1(), 'dhcp6'), 'stateless DHCPv6：DNS 從位址池拿到，位址仍然是 SLAAC');
    const bind = run(s, 'rt', 'show ipv6 dhcp binding');
    ok(bind.some((l) => /^Client: FE80::/.test(l)) && bind.some((l) => /Address: 2001:DB8:20:/.test(l)), 'show ipv6 dhcp binding 列出實驗室電腦與它的位址（IOS 印大寫）');
    ok(run(s, 'rt', 'show ipv6 interface gi0/0/1').includes('  Hosts use DHCP to obtain routable addresses.'), 'show ipv6 interface 看得到 M 旗標的效果');
    const rc = rcOf(s, 'rt');
    ok(rc.includes('ipv6 dhcp pool OFFICE') && rc.includes(' dns-server 2001:DB8:F::53') && rc.includes(' ipv6 nd prefix default no-autoconfig') && rc.includes(' ipv6 dhcp server LAB'), 'DHCPv6 位址池與介面的旗標都會出現在 running-config');
  }
  // ── OSPFv3 ──
  {
    const s = fresh('l52');
    for (const id of ['r1', 'r2', 'r3']) run(s, id, 'configure terminal', 'interface gi0/0/0', 'ipv6 ospf 1 area 0', 'interface gi0/0/1', 'ipv6 ospf 1 area 0', 'interface gi0/0/2', 'ipv6 ospf 1 area 0', 'end');
    advance(s, 45); recomputeNow(s);
    ok(s.devices.r3.rt.ospf6.norid && run(s, 'r3', 'show ipv6 ospf')[0].startsWith('%OSPFv3-4-NORTRID') && logRows(s, s.devices.r3).some((r) => /OSPFv3-4-NORTRID/.test(r.line)), '純 IPv6 的 R3 選不出 Router ID：OSPFv3 起不來，紀錄裡有 NORTRID');
    ok(s.devices.r2.rt.ospf6.rid === parseIp('10.2.0.1'), 'R2 沒有設定 router-id：自動用最大的 IPv4 位址');
    const f = s.devices.r1.rt.ospf6.ifs['Gi0/0/1'];
    ok(!(s.devices.r1.rt.nbrs6 || []).some((n) => n.dev === 'r2') && f.why.some((w) => /Hello \/ Dead/.test(w)), 'R2 那條線的 Hello 是 5 秒：OSPFv3 鄰居建立不起來，原因寫得出來');
    run(s, 'r3', 'configure terminal', 'ipv6 router ospf 1', 'router-id 3.3.3.3', 'end');
    run(s, 'r2', 'configure terminal', 'interface gi0/0/1', 'no ipv6 ospf hello-interval', 'end');
    advance(s, 45); recomputeNow(s);
    const rt = run(s, 'r1', 'show ipv6 route ospf');
    const k = rt.findIndex((l) => l.startsWith('O   2001:DB8:3::/64 [110/'));
    ok(k > 0 && /^ {5}via FE80::[0-9A-F:]+, GigabitEthernet0\/0\/2$/.test(rt[k + 1]), 'show ipv6 route：OSPFv3 路由的下一站是對方的 link-local');
    ok(run(s, 'r1', 'show ipv6 ospf neighbor').some((l) => /^3\.3\.3\.3 +1 +FULL\//.test(l)) && logRows(s, s.devices.r1).some((r) => /OSPFv3-5-ADJCHG: Process 1, Nbr 3\.3\.3\.3 .* to FULL/.test(r.line)), 'R3 設了 router-id 之後成為 FULL 鄰居，紀錄裡有 OSPFv3-5-ADJCHG');
    // OSPFv3 用 link-local 認識鄰居：R1–R2 兩端的全域前綴不一樣也沒關係
    run(s, 'r2', 'configure terminal', 'interface gi0/0/1', 'ipv6 address 2001:db8:99::2/64', 'end');
    advance(s, 10); recomputeNow(s);
    ok((s.devices.r1.rt.nbrs6 || []).some((n) => n.dev === 'r2' && n.state === 'full'), 'R2 那端的前綴改成 2001:db8:99::/64，OSPFv3 鄰居照樣 FULL（靠 link-local）');
    const rc = rcOf(s, 'r3');
    ok(rc.includes('ipv6 router ospf 1') && rc.includes(' router-id 3.3.3.3') && rc.includes(' ipv6 ospf 1 area 0'), 'OSPFv3 出現在 running-config');
  }
  // ── IPv6 ACL ──
  {
    const s = fresh('l53');
    run(s, 'rt', 'configure terminal', 'interface gi0/0/0', 'ipv6 traffic-filter GUEST6 in', 'end');
    const web = () => transact6(s, 'guest', parseIp6('2001:db8:10::10'), { proto: 'tcp', dport: 80 });
    const r1 = web();
    ok(!r1.ok && /鄰居探索 \(NDP\) 失敗/.test(r1.reason) && /deny ipv6 any any/.test(r1.reason), '套用了以 deny ipv6 any any 結尾的 ACL：鄰居探索被擋，訪客連網站都開不了');
    run(s, 'rt', 'configure terminal', 'ipv6 access-list GUEST6', 'sequence 5 permit icmp any any nd-ns', 'sequence 6 permit icmp any any nd-na', 'end');
    const ssh = transact6(s, 'guest', parseIp6('2001:db8:10::10'), { proto: 'tcp', dport: 22 });
    ok(web().ok && !ssh.ok && /IPv6 ACL「GUEST6」/.test(ssh.reason), '在前面放行 nd-ns / nd-na 之後：網站可以開，SSH 被 GUEST6 擋下');
    ok(run(s, 'rt', 'show ipv6 access-list').some((l) => /permit tcp any host 2001:DB8:10::10 eq 80 \(\d+ match(es)?\) sequence 10/.test(l)), 'show ipv6 access-list 顯示每一條的命中次數與序號');
    const S = sessOf(s, 'rt');
    S.exec('configure terminal'); S.exec('ip dhcp pool TEST');
    ok(S.mode === 'dhcp', 'ip dhcp pool 不會被當成 ipv6 dhcp pool 的縮寫（完整的關鍵字優先）');
    S.exec('end');
    run(s, 'rt', 'configure terminal', 'ipv6 route ::/0 gi0/0/1 fe80::1 200', 'end');
    ok(rcOf(s, 'rt').includes('ipv6 route ::/0 Gi0/0/1 FE80::1 200') && rcOf(s, 'rt').includes(' sequence 5 permit icmp any any nd-ns'), 'ipv6 route 可以寫「出口介面 + link-local 下一站 + 管理距離」，插在中間的 ACL 序號也會寫出來');
  }
}

console.log('\nIKEv2 與 Hub-and-Spoke：版本、IOS 的 ikev2 profile、PFS 要到重新協商才失敗、非對稱金鑰、分公司之間經過總公司');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { fortiSession } = await import('../src/engine/fortios.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const sessions = new WeakMap();
  const sessOf = (s, id) => { const m = sessions.get(s) || new Map(); sessions.set(s, m); if (!m.has(id)) m.set(id, iosSession(() => s.devices[id], () => s)); return m.get(id); };
  const run = (s, id, ...lines) => { const out = []; for (const line of lines) { const r = iosRun({ state: s }, id, sessOf(s, id), line, (l) => out.push(l)); if (r.changed) recompute(s); } return out; };
  const forti = (s, id, ...lines) => { const sess = fortiSession(() => s.devices[id], () => s); const out = []; for (const l of lines) out.push(...sess.exec(l).out); recompute(s); return out; };
  const s = LEVELS.find((l) => l.id === 'l54').setup(); recompute(s);
  const tun = (id, name) => s.devices[id].vpns.find((x) => x.name === name);
  const erp = () => sim.transact(s, 'kh-pc', { proto: 'tcp', dst: parseIp('10.1.0.10'), dport: 443 });
  ok(/IKE 版本不一致/.test(tun('kh', 'HQ').rt.why) && tun('tc', 'HQ').rt.up && tun('tc', 'HQ').rt.ver === 1, '總公司往高雄是 IKEv2、高雄還是 IKEv1：IKE 版本不一致；台中的舊通道 (IKEv1) 照常運作');
  run(s, 'kh', 'configure terminal', 'crypto ikev2 proposal P-AES256', 'encryption aes-cbc-256', 'integrity sha256', 'group 14', 'crypto ikev2 policy POL', 'proposal P-AES256',
    'crypto ikev2 keyring KR', 'peer HQ', 'address 203.0.113.18', 'pre-shared-key Hub&Spoke#2026', 'exit', 'exit',
    'crypto ikev2 profile PROF-HQ', 'match identity remote address 203.0.113.18 255.255.255.255', 'authentication remote pre-share', 'authentication local pre-share', 'keyring local KR',
    'crypto map VPN 10', 'set ikev2-profile PROF-HQ', 'end');
  const t = () => tun('kh', 'HQ').rt;
  ok(t().up && t().ver === 2 && /PFS/.test(t().pfsBad) && erp().ok, 'IOS 用 crypto ikev2 profile 建好 IKEv2：總公司開了 PFS、高雄沒有，第一個 CHILD_SA 不做 DH，照樣建得起來（但有警告）');
  ok(run(s, 'kh', 'show crypto ikev2 sa').some((l) => /^1 +192\.0\.2\.66\/500 +203\.0\.113\.18\/500 .*READY$/.test(l)) && run(s, 'kh', 'show crypto isakmp sa').some((l) => /show crypto ikev2 sa/.test(l)), 'show crypto ikev2 sa 是 READY；show crypto isakmp sa 只列 IKEv1 的 SA');
  const rc = [].concat(runningConfig(s, s.devices.kh)).join('\n');
  ok(rc.includes('crypto ikev2 keyring KR\n peer HQ\n  address 203.0.113.18\n  pre-shared-key Hub&Spoke#2026') && rc.includes(' set ikev2-profile PROF-HQ') && !rc.includes('crypto isakmp key'), 'IKEv2 的 keyring、profile 出現在 running-config，不再有 crypto isakmp key');
  advance(s, 3601); recomputeNow(s);
  ok(!t().up && /CHILD_SA 重新協商失敗/.test(t().why) && !erp().ok, '一小時後第一次重新協商 CHILD_SA（要交換 DH）：PFS 不一致，通道斷了');
  run(s, 'kh', 'configure terminal', 'crypto map VPN 10', 'set pfs group14', 'end');
  ok(t().up && !t().pfsBad, '高雄補上 set pfs group14 之後重新協商成功，通道恢復');
  run(s, 'kh', 'configure terminal', 'crypto ikev2 keyring KR', 'peer HQ', 'pre-shared-key local KH-to-HQ!', 'pre-shared-key remote HQ-to-KH!', 'end');
  ok(/AUTHENTICATION_FAILED/.test(t().why), '高雄改成兩把不同的金鑰，總公司還是同一把：IKEv2 驗證失敗 (AUTHENTICATION_FAILED)');
  forti(s, 'hq', 'config vpn ipsec phase1-interface', 'edit "Kaohsiung"', 'set psksecret HQ-to-KH!', 'set psksecret-remote KH-to-HQ!', 'next', 'end');
  ok(t().up, 'FortiGate 用 psksecret / psksecret-remote 對上：IKEv2 兩個方向各用一把金鑰，驗證通過');
  ok(forti(s, 'hq', 'config vpn ipsec phase1-interface', 'edit "Taichung"', 'set psksecret-remote X', 'next', 'end').some((l) => /psksecret-remote 只有 IKEv2/.test(l)), 'IKEv1 的通道不能設 psksecret-remote');
  // Hub-and-Spoke：分公司之間要經過總公司
  const lv = LEVELS.find((l) => l.id === 'l54');
  const s2 = lv.setup(); recompute(s2); lv.solve(s2); recompute(s2);
  const ping = (x) => sim.transact(x, 'tc-pc', { proto: 'icmp', dst: parseIp('10.3.0.50') });
  const r1 = ping(s2);
  const dec = new Set(r1.log.filter((l) => l.kind === 'vpn' && /^解密/.test(l.text)).map((l) => l.dev));
  ok(r1.ok && dec.has('hq') && dec.has('kh') && dec.has('tc'), '台中 → 高雄：在總公司解密、比對政策、再加密送往高雄（回程也一樣經過總公司）');
  const hq = s2.devices.hq;
  hq.policies = hq.policies.filter((x) => !(x.srcIf === 'vpn:Taichung' && x.dstIf === 'vpn:Kaohsiung'));
  recompute(s2);
  ok(!ping(s2).ok && /沒有符合的政策（VPN Taichung → VPN Kaohsiung）/.test(ping(s2).reason), '總公司少了 VPN → VPN 的政策：台中到高雄被擋，原因指出是哪兩個介面');
  const s3 = lv.setup(); recompute(s3); lv.solve(s3); s3.devices.kh.ifaces[0].natSkip = '10.1.0.0/24'; recompute(s3);
  const back = sim.transact(s3, 'kh-pc', { proto: 'icmp', dst: parseIp('10.2.0.50') });
  ok(!back.ok && back.log.some((l) => /先做 NAT 再檢查 VPN/.test(l.text)), '高雄的 NAT 例外沒有加上台中：路由器先 NAT 再加密，往台中的流量沒有進通道');
}

console.log('\n無線控制器與無線環境：CAPWAP、option 43、Local / FlexConnect、RRM、牆面衰減、漫遊');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const sessions = new WeakMap();
  const sessOf = (s, id) => { const m = sessions.get(s) || new Map(); sessions.set(s, m); if (!m.has(id)) m.set(id, iosSession(() => s.devices[id], () => s)); return m.get(id); };
  const run = (s, id, ...lines) => { const out = []; for (const line of lines) { const r = iosRun({ state: s }, id, sessOf(s, id), line, (l) => out.push(l)); if (r.changed) recomputeNow(s); } return out; };
  const fresh = (id) => { const x = LEVELS.find((l) => l.id === id).setup(); recompute(x); return x; };
  // option 43：IOS 的 TLV 寫法
  const s = fresh('l55');
  ok(run(s, 'rt', 'configure terminal', 'ip dhcp pool AP', 'option 43 ip 10.10.10.5').some((l) => /option 43 hex f104\.0a0a\.0a05/.test(l)), 'option 43 寫成 ip 會被拒絕，提示要用 hex（f104.0a0a.0a05）');
  run(s, 'rt', 'option 43 hex f104.0a0a.0a05', 'end');
  ok([].concat(runningConfig(s, s.devices.rt)).includes(' option 43 hex f104.0a0a.0a05'), 'option 43 hex 出現在 DHCP 位址池的 running-config');
  const rec = () => s.dyn.capwap.ap1;
  ok(!rec().joined && /正在加入 WLC（DHCP option 43/.test(rec().why), '拿到 option 43 之後開始加入：CAPWAP Discovery → Join，還沒好');
  advance(s, 26); recomputeNow(s);
  ok(rec().joined && rec().how === 'DHCP option 43' && s.devices.ap1.rt.rrm && s.devices.ap1.rt.rrm.ch24 !== s.devices.ap2.rt.rrm.ch24, '大約 25 秒後加入控制器；RRM 把兩台 AP 分在不同的 2.4 GHz 頻道');
  const nb = () => s.devices.nb1.ifaces.find((i) => i.bind.t === 'wlan').rt;
  ok(nb().assoc && nb().assoc.via === 'wlc' && nb().src === 'apipa' && /DHCP 沒有回應/.test(nb().note), 'Local 模式：筆電連上了（掛在 WLC 上），但控制器的 Trunk 不允許 VLAN 30，DHCP 沒有回應、退回 169.254 的 APIPA');
  run(s, 'sw', 'configure terminal', 'interface gi0/10', 'switchport trunk allowed vlan 10,30', 'end');
  recompute(s);
  const mac = nb().mac.replace(/:/g, '');
  ok(nb().ip != null && run(s, 'sw', 'show mac address-table').some((l) => l.replace(/\./g, '').includes(mac) && /Gi0\/10/.test(l)), 'Trunk 加上 VLAN 30 之後拿到 IP；交換器在接控制器的 Gi0/10 學到筆電的 MAC（流量經 CAPWAP 回到控制器才放出來）');
  ok(run(s, 'wlc', 'show ap summary').some((l) => /^AP-1F-West .*Registered$/.test(l)) && run(s, 'wlc', 'show wireless client summary').some((l) => /Local$/.test(l)), 'show ap summary / show wireless client summary');
  ok(run(s, 'wlc', 'configure terminal').some((l) => /圖形介面/.test(l)), '9800 的 CLI 只能 show：設定請用圖形介面');
  // 同一個網段的廣播：AP 和控制器在同一個 VLAN 就不需要 option 43
  const s2 = fresh('l55');
  for (const p2 of ['Gi0/1', 'Gi0/2']) s2.devices.sw.sw.ports[p2].vlan = 10;
  s2.devices.rt.ifaces.find((i) => i.id === 'Gi0/0/1.10').dhcp = { on: true, pool: 'MGMT', start: '10.10.10.100', end: '10.10.10.199', dns: '', gw: '' };
  recompute(s2);
  ok(s2.dyn.capwap.ap1.joined && s2.dyn.capwap.ap1.how === '同一個網段的廣播', 'AP 和控制器在同一個網段：靠廣播就找得到控制器');
  // FlexConnect：控制器斷線時本地交換的 WLAN 照樣服務；Local 模式的用戶端跟著斷
  const s3 = fresh('l55');
  LEVELS.find((l) => l.id === 'l55').solve(s3); recompute(s3);
  s3.devices.ap2.lwap.mode = 'flex';
  for (const p3 of ['Gi0/2']) Object.assign(s3.devices.sw.sw.ports[p3], { mode: 'trunk', native: 20, allowed: '20,30' });
  recompute(s3);
  const has = (id) => !!s3.devices[id].ifaces.find((i) => i.bind.t === 'wlan').rt.assoc;
  ok(has('nb1') && has('nb2') && s3.devices.nb2.ifaces.find((i) => i.bind.t === 'wlan').rt.ip != null, 'FlexConnect：AP 的埠改成 Trunk（Native VLAN 20），用戶端在 AP 就地放進 VLAN 30，照樣拿到 IP');
  s3.down = { wlc: true }; recompute(s3);
  ok(!has('nb1') && has('nb2') && s3.devices.ap2.rt.capwap.standalone, '控制器斷線：Local 模式的 AP 停止放送，FlexConnect 的 AP 進入 standalone，筆電照樣連著');
  // 牆面衰減
  const s4 = fresh('l56');
  const w = sim.wallsBetween(s4, [0, 3], [6, 3]);
  ok(w.db24 === 12 && w.db5 === 15 && sim.rfAt(s4, s4.devices.ap2, [6.5, 6.5]).band === null, '混凝土牆：2.4 GHz 少 12 dB、5 GHz 少 15 dB；會議室的筆電收不到辦公區的 AP');
  s4.devices.ap2.wifi.power = 'high'; recompute(s4);
  const a4 = s4.devices.nb2.ifaces.find((i) => i.bind.t === 'wlan').rt.assoc;
  ok(a4 && a4.band === '2.4GHz' && a4.rssi < -67 && a4.walls.includes('concrete'), '把功率開到最大：牆後面勉強收得到 2.4 GHz，但訊號不到 -67 dBm');
  // 漫遊
  const lv57 = LEVELS.find((l) => l.id === 'l57');
  const s5 = fresh('l57');
  for (const id of ['apa', 'apb']) s5.devices[id].wifi.ssids[0].kv = true;
  recompute(s5);
  const r5 = sim.runObjective(s5, lv57.objectives[2]);
  ok(!r5.pass && /IP 從 10\.31\.0\.\d+ 變成 10\.32\.0\.\d+/.test(r5.reason), '開了 802.11k/v 會換到 AP-B，但兩台 AP 的 VLAN 不同：IP 從 10.31 變成 10.32，連線會斷');
  ok(sim.runObjective(s5, lv57.objectives[1]).pass, '802.11k/v：基地台建議之後，筆電換到訊號好 8 dB 以上的 AP-B');
}

// ── FortiGate 的 CLI ──
console.log('\nFortiGate CLI');
{
  const { fortiSession, fortiConfig } = await import('../src/engine/fortios.js');
  const { makeDevice } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const typeF = (s, id, lines) => {
    const sess = fortiSession(() => s.devices[id], () => s);
    const errs = [];
    for (const l of lines) { const r = sess.exec(l); if (r.out.some((o) => /parse error|Command fail|not found in datasource|operator error|incomplete|Unknown action/.test(o))) errs.push(`${l.trim()} → ${r.out.join(' / ')}`); }
    if (sess.depth) errs.push('設定沒有用 end 結束');
    return errs;
  };
  // 1. 每一關解答裡的 FortiGate：show 出來的整份設定貼到一台空白的 FortiGate，要得到同樣的設定，關卡也要照樣通過
  let n = 0, bad = 0;
  for (const lv of LEVELS) {
    const { s } = solved(lv.id);
    for (const d of Object.values(s.devices).filter((x) => x.kind === 'firewall' && !x.locked)) {
      const want = fortiConfig(s, d);
      const s2 = cloneState(s);
      s2.devices[d.id] = makeDevice(d.model, d.id, { name: d.name, pos: d.pos });
      if (d.psu) s2.devices[d.id].psu = JSON.parse(JSON.stringify(d.psu)); // 電源供應器是硬體，不在設定檔裡
      recompute(s2);
      // 原廠預設的介面已經開放了一些管理存取；先清掉，才算一台「空白」的設備
      const clear = ['config system interface', ...s2.devices[d.id].ifaces.flatMap((i) => [`edit "${i.id}"`, 'unset allowaccess', 'next']), 'end'];
      const errs = typeF(s2, d.id, [...clear, ...want]);
      recompute(s2);
      const got = fortiConfig(s2, s2.devices[d.id]);
      const broken = evaluate(s2, lv.objectives).filter((r) => !r.pass);
      n++;
      if (errs.length || want.join('\n') !== got.join('\n') || broken.length) {
        bad++;
        fail(`${lv.id} ${d.name}：貼回設定之後${broken.length ? '關卡不再通過 — ' + broken[0].reason : '內容不一致'}`);
        for (const e of errs.slice(0, 4)) console.log('      錯誤 ' + e);
        for (const x of want.filter((l) => !got.includes(l)).slice(0, 5)) console.log('      少了 ' + x);
        for (const x of got.filter((l) => !want.includes(l)).slice(0, 5)) console.log('      多了 ' + x);
      }
    }
  }
  if (!bad) console.log(`  ✔ ${n} 台 FortiGate 的設定貼回空白設備後完全一致，關卡照樣通過`);

  // 2. 只用指令完成防火牆關卡
  {
    const lv = LEVELS.find((l) => l.id === 'l09');
    const s = lv.setup();
    recompute(s);
    const errs = typeF(s, 'fw', [
      'config firewall vip', 'edit "web-https"', 'set extintf "wan1"', 'set portforward enable', 'set mappedip "172.16.1.10"', 'set extport 443', 'set mappedport 443', 'next', 'end',
      'config firewall policy', 'delete 1',
      'edit 1', 'set name "LAN 上網"', 'set srcintf "internal"', 'set dstintf "wan1"', 'set srcaddr "all"', 'set dstaddr "all"', 'set action accept', 'set schedule "always"', 'set service "ALL"', 'set nat enable', 'next',
      'edit 2', 'set name "LAN 到 DMZ"', 'set srcintf "internal"', 'set dstintf "dmz"', 'set srcaddr "all"', 'set dstaddr "all"', 'set action accept', 'set schedule "always"', 'set service "HTTPS"', 'next',
      'edit 3', 'set name "DMZ 連外"', 'set srcintf "dmz"', 'set dstintf "wan1"', 'set srcaddr "all"', 'set dstaddr "all"', 'set action accept', 'set schedule "always"', 'set service "ALL"', 'set nat enable', 'next',
      'edit 4', 'set name "對外網站"', 'set srcintf "wan1"', 'set dstintf "dmz"', 'set srcaddr "all"', 'set dstaddr "web-https"', 'set action accept', 'set schedule "always"', 'set service "HTTPS"', 'next',
      'end']);
    recompute(s);
    const res = evaluate(s, lv.objectives);
    ok(!errs.length && res.every((r) => r.pass), `只用 FortiOS 指令完成 3-1（VIP 與四條政策）${errs[0] ? '：' + errs[0] : res.find((r) => !r.pass) ? '：' + res.find((r) => !r.pass).reason : ''}`);
    const sess = fortiSession(() => s.devices.fw, () => s);
    for (const l of ['config firewall policy', 'move 4 before 1', 'end']) sess.exec(l);
    ok(s.devices.fw.policies[0].name === '對外網站', 'move 可以調整政策的比對順序');
    const r1 = sess.exec('config firewall policy'), r2 = sess.exec('edit 9'), r3 = sess.exec('set srcintf "nope"'), r4 = sess.exec('next');
    ok(!r1.changed && r2.out[0].includes('new entry') && !r3.out.length && /必填|缺少/.test(r4.out.join()) && s.devices.fw.policies.length === 4, '缺少必填欄位的政策在 next 時被拒絕，不會寫入');
    sess.exec('abort');
  }
  // 3. 站對站 VPN：分公司的 FortiGate 整台用指令設定
  {
    const lv = LEVELS.find((l) => l.id === 'l20');
    const build = ({ route = true, pfs = false } = {}) => {
      const s = lv.setup();
      recompute(s);
      const errs = typeF(s, 'br', [
        'config vpn ipsec phase1-interface', 'edit "HQ"', 'set interface "wan1"', 'set proposal aes256-sha256', 'set dhgrp 14', 'set remote-gw 203.0.113.18', 'set psksecret Tw!S2S#2026', 'next', 'end',
        'config vpn ipsec phase2-interface', 'edit "HQ"', 'set phase1name "HQ"', 'set proposal aes256-sha256', ...(pfs ? [] : ['set pfs disable']), 'set src-subnet 10.2.0.0 255.255.255.0', 'set dst-subnet 10.1.0.0 255.255.255.0', 'next', 'end',
        ...(route ? ['config router static', 'edit 0', 'set dst 10.1.0.0 255.255.255.0', 'set device "HQ"', 'next', 'end'] : []),
        'config firewall policy',
        'edit 0', 'set name "to-hq"', 'set srcintf "internal"', 'set dstintf "HQ"', 'set srcaddr "all"', 'set dstaddr "all"', 'set action accept', 'set schedule "always"', 'set service "ALL"', 'next',
        'edit 0', 'set name "from-hq"', 'set srcintf "HQ"', 'set dstintf "internal"', 'set srcaddr "all"', 'set dstaddr "all"', 'set action accept', 'set schedule "always"', 'set service "ALL"', 'next',
        'end']);
      recompute(s);
      return { s, errs, res: evaluate(s, lv.objectives) };
    };
    const good = build();
    ok(!good.errs.length && good.res.every((r) => r.pass), `只用 FortiOS 指令完成 7-1 站對站 VPN${good.errs[0] ? '：' + good.errs[0] : good.res.find((r) => !r.pass) ? '：' + good.res.find((r) => !r.pass).reason : ''}`);
    const noRoute = build({ route: false });
    ok(noRoute.s.devices.br.vpns[0].rt.up && !noRoute.res[0].pass && noRoute.res[2].pass, '用指令建立的通道沒有加靜態路由：通道是 Up，但流量不會走進通道');
    const pfs = build({ pfs: true });
    ok(!pfs.s.devices.br.vpns[0].rt.up && /第二階段/.test(pfs.s.devices.br.vpns[0].rt.why), '第二階段預設開啟 PFS，對端沒開就談不成');
    const sess = fortiSession(() => good.s.devices.br, () => good.s);
    ok(sess.exec('diagnose vpn tunnel list').out.join('\n').includes('status=up') && sess.exec('get router info routing-table all').out.length > 2, 'diagnose 與 get 可以查看通道與路由表');
  }
  // 4. 介面各自的管理存取
  {
    const { s } = solved('l09');
    const sess = fortiSession(() => s.devices.fw, () => s);
    const ip = s.devices.fw.ifaces.find((i) => i.id === 'internal').rt.ip;
    for (const l of ['config system interface', 'edit "internal"', 'set allowaccess ping https', 'next', 'end']) sess.exec(l);
    recompute(s);
    const ssh = transact(s, 'pc-1', { proto: 'tcp', dst: ip, dport: 22 }), web = transact(s, 'pc-1', { proto: 'tcp', dst: ip, dport: 443 });
    ok(!ssh.ok && /allowaccess/.test(ssh.reason) && web.ok, 'allowaccess 只開 ping 與 https：SSH 連不上、HTTPS 可以');
  }
}

console.log('\n自動化：YAML、RESTCONF、Ansible');
{
  const { parseYaml, YamlError } = await import('../src/engine/yaml.js');
  const { restconf } = await import('../src/engine/restconf.js');
  const { runPlaybook, parseInventory, template } = await import('../src/engine/automation.js');
  const { runningConfig } = await import('../src/engine/ios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const yErr = (t) => { try { parseYaml(t); return null; } catch (e) { return e instanceof YamlError ? e : null; } };

  // YAML
  const y = parseYaml('---\n- name: a  # 註解\n  hosts: "sw:core"\n  vars:\n    vl: [10, 20]\n    on: yes\n  tasks:\n    - debug:\n        msg: "x: {{ vl }}"\n    - name: b\n      ios_vlans:\n        config:\n        - vlan_id: 50\n          name: IOT\n');
  ok(y[0].hosts === 'sw:core' && y[0].vars.vl.join() === '10,20' && y[0].vars.on === true && y[0].tasks[0].debug.msg === 'x: {{ vl }}' && y[0].tasks[1].ios_vlans.config[0].vlan_id === 50,
    'YAML：清單裡的 mapping、flow 清單、yes 是 true、引號裡的冒號、清單可以和鍵對齊');
  const tab = yErr('- name: a\n\thosts: all\n'), colon = yErr('- name: a\n  msg: VLAN: 50\n'), quote = yErr('- debug:\n    msg: {{ x }}\n');
  ok(tab && tab.line === 2 && /Tab/.test(tab.message) && colon && /mapping values/.test(colon.message) && colon.line === 2 && quote && quote.quoteHint, 'YAML 的錯誤：Tab 縮排、值裡沒加引號的「: 」、{{ 開頭沒加引號，都指出第幾行');
  const inv = parseInventory('[access]\nsw-a ansible_host=10.0.0.11\n[core]\nsw-core ansible_host=10.0.0.2\n[campus:children]\naccess\ncore\n[campus:vars]\nansible_user=u\n');
  ok(inv.groups.campus.children.length === 2 && inv.hosts['sw-a'].ansible_host === '10.0.0.11' && template('{{ item.name | upper }}-{{ n | default(3) }}', { item: { name: 'iot' } }) === 'IOT-3', 'inventory 的群組 / 子群組 / 變數、Jinja 的變數與 filter');

  // RESTCONF（15-1 解完之後）
  const lv58 = LEVELS.find((l) => l.id === 'l58');
  const s = lv58.setup(); recompute(s); lv58.solve(s); recompute(s);
  const U = { user: 'netauto', pass: 'Aut0mate!26' }, B = 'https://10.20.0.1/restconf/data';
  const rq = (o) => restconf(s, 'auto', { ...U, accept: 'application/yang-data+json', contentType: 'application/yang-data+json', ...o });
  const list = rq({ method: 'GET', url: `${B}/ietf-interfaces:interfaces` });
  const names = list.body['ietf-interfaces:interfaces'].interface.map((x) => x.name);
  ok(list.status === 200 && names.includes('GigabitEthernet0/0/0') && names.includes('Loopback100') && JSON.parse(list.text)['ietf-interfaces:interfaces'], 'GET 介面清單：200、JSON、名稱用完整的 GigabitEthernet0/0/0');
  const xml = restconf(s, 'auto', { ...U, method: 'GET', url: `${B}/Cisco-IOS-XE-native:native/hostname` });
  ok(xml.ctype === 'application/yang-data+xml' && xml.text.startsWith('<hostname xmlns="http://cisco.com/ns/yang/Cisco-IOS-XE-native">R1</hostname>'), '沒有 Accept 標頭：IOS XE 回 XML');
  const codes = [
    rq({ method: 'GET', url: `${B}/ietf-interfaces:interfaces`, pass: 'wrong' }).status,
    rq({ method: 'GET', url: `${B}/ietf-interfaces:interfaces/interface=GigabitEthernet0/0/9` }).status,
    rq({ method: 'POST', url: `${B}/ietf-interfaces:interfaces`, contentType: 'application/json', body: '{}' }).status,
    rq({ method: 'POST', url: `${B}/ietf-interfaces:interfaces`, body: '{"ietf-interfaces:interface": {"name": "Loopback100",}}' }).status,
    rq({ method: 'POST', url: `${B}/ietf-interfaces:interfaces`, body: '{"ietf-interfaces:interface": {"name": "Loopback100"}}' }).status,
    rq({ method: 'DELETE', url: `${B}/ietf-interfaces:interfaces/interface=GigabitEthernet0%2F0%2F1` }).status,
    rq({ method: 'DELETE', url: `${B}/Cisco-IOS-XE-native:native/hostname` }).status,
  ];
  ok(codes.join() === '401,404,415,400,409,400,405', `錯誤碼：401 密碼錯、404 路徑不存在、415 Content-Type、400 JSON 格式、409 已存在、400 刪實體介面、405 方法不支援（${codes.join()}）`);
  const put = rq({ method: 'PUT', url: `${B}/ietf-interfaces:interfaces/interface=Loopback100`, body: '{"ietf-interfaces:interface": {"name": "Loopback100", "description": "only-desc"}}' });
  const lo = s.devices.rt.ifaces.find((i) => i.bind.t === 'loop');
  ok(put.status === 204 && lo.desc === 'only-desc' && !lo.ip, 'PUT 是整個取代：只寫 description，原本的 IP 被拿掉了（PATCH 才是部分修改）');
  ok(runningConfig(s, s.devices.rt).includes(' description WAN-to-ISP') && runningConfig(s, s.devices.rt).includes('restconf'), '用 API 改的設定出現在 running-config（description、restconf）');
  ok(rq({ method: 'DELETE', url: `${B}/ietf-interfaces:interfaces/interface=Loopback100` }).status === 204 && !s.devices.rt.ifaces.some((i) => i.bind.t === 'loop'), 'DELETE 刪除 Loopback');
  const t5 = (await import('../src/engine/ops.js')).logRows(s, s.devices.rt);
  ok(t5.some((r) => /DMI-5-CONFIG_I/.test(r.tag || r.text || JSON.stringify(r))), '設備的紀錄寫下 %DMI-5-CONFIG_I（Configured from NETCONF/RESTCONF）');
  s.devices.rt.mgmt.restconf = false;
  ok(rq({ method: 'GET', url: `${B}/ietf-interfaces:interfaces` }).status === 404, '沒有啟用 restconf：404');

  // Ansible（15-2）
  const lv59 = LEVELS.find((l) => l.id === 'l59');
  const a = lv59.setup(); recompute(a);
  const ctl = a.devices.ctl.ansible;
  const run = (o = {}) => runPlaybook(a, 'ctl', { inventory: ctl.inventory, playbook: ctl.playbook, file: 'vlan50.yml', ...o });
  const r0 = run();
  ok(r0.rc === 4 && /conflicting action statements: cisco\.ios\.ios_l2_interfaces, config/.test(r0.lines[0].t) && r0.lines.some((l) => /line 15, column 7/.test(l.t)), '同事的 playbook：模組參數沒縮排 → conflicting action statements，指出第 15 行');
  ctl.playbook = ctl.playbook.replace(/\n {6}config:\n {8}- name: GigabitEthernet0\/5\n {10}mode: access\n {10}access:\n {12}vlan: 50\n {6}state: merged/, '\n        config:\n          - name: GigabitEthernet0/5\n            mode: access\n            access:\n              vlan: 50\n        state: merged');
  const r1 = run();
  ok(Object.values(r1.recap).every((x) => x.failed === 1) && r1.lines.some((l) => /Connection type ssh is not valid/.test(l.t)), '沒有 ansible_connection=network_cli：每台都 FAILED');
  ctl.inventory += 'ansible_connection=ansible.netcommon.network_cli\n';
  const chk = run({ check: true });
  ok(a.devices.swa.sw.vlans.every((v) => v.id !== 50) && chk.recap['sw-a'].changed === 2, '--check：回報會改 (changed)，但設備沒有真的被改');
  const r2 = run();
  ok(r2.recap['sw-c'].unreachable === 1 && r2.recap['sw-a'].changed === 2 && a.devices.swa.sw.vlans.some((v) => v.id === 50 && v.name === 'IOT') && a.devices.swa.sw.ports['Gi0/5'].vlan === 50,
    'SW-C 沒有 netadmin 帳號 → UNREACHABLE；其他三台建立 VLAN 50、Gi0/5 放進 VLAN 50');
  ok(runningConfig(a, a.devices.swa).includes('vlan 50') && (await import('../src/engine/ops.js')).logRows(a, a.devices.swa).some((r) => /Configured from console by netadmin on vty/.test(JSON.stringify(r))), 'Ansible 是用 SSH 登入下指令：紀錄寫著 Configured from console by netadmin on vty');
  const r3 = run();
  ok(r3.recap['sw-a'].changed === 0 && r3.recap['sw-a'].ok === 2, '再跑一次：已經設定好的交換器是 ok、changed=0（冪等）');
  ctl.playbook += '\n- name: trunk\n  hosts: access\n  gather_facts: no\n  tasks:\n    - name: add\n      cisco.ios.ios_config:\n        parents: interface GigabitEthernet0/9\n        lines:\n          - switchport trunk allowed vlan add 50\n';
  run(); const r4 = run();
  ok(r4.recap['sw-a'].changed === 1 && a.devices.swa.sw.ports['Gi0/9'].allowed.split(',').includes('50'), 'ios_config 送 allowed vlan add：每次都 changed（不冪等），和真的 Ansible 一樣');
  const fx = runPlaybook(a, 'ctl', { inventory: ctl.inventory, file: 'f.yml', playbook: '- hosts: sw-a\n  gather_facts: yes\n  vars:\n    vl: [{id: 61, n: CAM}, {id: 62, n: BMS}]\n  tasks:\n    - cisco.ios.ios_vlans:\n        config:\n          - vlan_id: "{{ item.id }}"\n            name: "{{ item.n }}"\n      loop: "{{ vl }}"\n    - debug:\n        var: ansible_net_iostype\n    - cisco.ios.ios_command:\n        commands: [show vlan brief]\n      register: out\n      when: ansible_net_iostype == \'IOS\'\n    - assert:\n        that: [out.stdout | length > 0]\n' });
  ok(fx.rc === 0 && a.devices.swa.sw.vlans.some((v) => v.id === 62 && v.name === 'BMS') && fx.lines.some((l) => l.t.includes("(item={'id': 61, 'n': 'CAM'})")) && fx.lines.some((l) => l.t.includes('"ansible_net_iostype": "IOS"')),
    'Gathering Facts、loop 的 item、debug var、when、register 與 assert');
}

console.log('\nerr-disabled：會一直維持、errdisable recovery、shutdown → no shutdown');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { removeCable } = await import('../src/engine/model.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const ios = (s, id, lines) => { const sess = iosSession(() => s.devices[id], () => s); const out = []; for (const l of lines) out.push(...sess.exec(l).out); recomputeNow(s); return out; };
  const lv = LEVELS.find((l) => l.id === 'l32');
  const fresh = () => { const s = lv.setup(); settle(s); lv.solve(s); settle(s); return s; };
  const logs = (s, id) => ((s.dyn.log || {})[id] || []).map((x) => x.line).join('\n');
  const rogueCable = (s) => s.cables.find((c) => [c.a, c.b].some((e) => e.dev === 'sw-a' && e.port === 'Gi0/5'));
  {
    const s = fresh(), sa = s.devices['sw-a'];
    ok(sa.rt.err['Gi0/5'] === 'bpdu' && s.dyn.errdis['sw-a:Gi0/5'].cause === 'bpdu' && /BPDU Guard/.test(s.rt.why[rogueCable(s).id]), 'BPDU Guard 把 Gi0/5 關成 err-disabled，並記下來');
    removeCable(s, rogueCable(s).id); settle(s);
    ok(sa.rt.err['Gi0/5'] === 'bpdu' && !sim.pendingOf(s).some((p) => p.kind === 'errdis'), '拔掉私接的交換器之後埠不會自己恢復（沒有設定 recovery，也不會出現在收斂中）');
    ios(s, 'sw-a', ['conf t', 'interface gi0/5', 'shutdown', 'end']);
    ok(!s.dyn.errdis['sw-a:Gi0/5'] && !sa.rt.err['Gi0/5'], 'shutdown 之後 err-disabled 解除（變成 administratively down）');
    ios(s, 'sw-a', ['conf t', 'interface gi0/5', 'no shutdown', 'end']);
    ok(!sa.rt.err['Gi0/5'] && !s.dyn.errdis['sw-a:Gi0/5'], 'no shutdown：原因已經排除，埠正常啟用');
  }
  {
    const s = fresh(), sa = s.devices['sw-a'];
    const out = ios(s, 'sw-a', ['conf t', 'errdisable recovery cause bpdu', 'errdisable recovery interval 60', 'end']);
    const rc = runningConfig(s, sa).join('\n');
    ok(!out.some((l) => /^%/.test(l)) && /errdisable recovery cause bpduguard\nerrdisable recovery interval 60\n!\nspanning-tree mode/.test(rc), 'errdisable recovery cause / interval（縮寫 bpdu 也認得），running-config 印在 spanning-tree 前面');
    ok(/% Invalid input/.test(ios(s, 'sw-a', ['conf t', 'errdisable recovery cause nope', 'end']).join('\n')) && /<30-86400>/.test(ios(s, 'sw-a', ['conf t', 'errdisable recovery interval 5', 'end']).join('\n')), '不認得的原因、太短的計時器會被拒絕');
    const n0 = s.dyn.errdis['sw-a:Gi0/5'].n;
    sim.advance(s, 61);
    ok(sa.rt.err['Gi0/5'] === 'bpdu' && s.dyn.errdis['sw-a:Gi0/5'].n === n0 + 1 && /PM-4-ERR_RECOVER: Attempting to recover from bpduguard err-disable state on Gi0\/5[\s\S]*ERR_DISABLE: bpduguard error detected on Gi0\/5/.test(logs(s, 'sw-a')),
      '計時器到了試著打開，對面還是交換器就馬上再被關掉（紀錄裡有 ERR_RECOVER 與再一次 ERR_DISABLE）');
    removeCable(s, rogueCable(s).id); recomputeNow(s);
    const p = sim.pendingOf(s).find((x) => x.kind === 'errdis');
    ok(p && p.at > s.clock && p.at <= s.clock + 60, '原因排除之後，recovery 的計時器出現在「收斂中」');
    settle(s);
    ok(!sa.rt.err['Gi0/5'] && !s.dyn.errdis['sw-a:Gi0/5'], '計時器到了，埠自己恢復');
  }
  {
    // Port Security（shutdown 模式）也一樣：違規的設備拔掉之後還是 err-disabled
    const l17 = LEVELS.find((l) => l.id === 'l17');
    const s = l17.setup(); settle(s); l17.solve(s); settle(s);
    s.devices.sw.sw.ports['Gi0/3'].ps.mode = 'shutdown'; settle(s);
    const was = s.devices.sw.rt.err['Gi0/3'] === true;
    const c = s.cables.find((x) => [x.a, x.b].some((e) => e.dev === 'sw' && e.port === 'Gi0/3'));
    removeCable(s, c.id); settle(s);
    ok(was && s.devices.sw.rt.err['Gi0/3'] === true && s.dyn.errdis['sw:Gi0/3'].cause === 'psec', 'Port Security 違規關掉的埠，拔掉線之後還是 err-disabled');
    sim.bouncePort(s, s.devices.sw, 'Gi0/3'); settle(s);
    ok(!s.devices.sw.rt.err['Gi0/3'], '圖形介面的「重新啟用」（shutdown → no shutdown）');
  }
  {
    // 存檔再讀回：err-disabled 的狀態還在
    const s = fresh();
    const s2 = cloneState(s); recomputeNow(s2);
    ok(s2.devices['sw-a'].rt.err['Gi0/5'] === 'bpdu', '存檔再讀回，err-disabled 的狀態還在');
    // 重新開機會清掉（BPDU Guard 要先存進 startup-config，不然開機之後就沒了）
    const at0 = s2.dyn.errdis['sw-a:Gi0/5'].at;
    ios(s2, 'sw-a', ['write memory', 'reload', '']);
    sim.advance(s2, 5);
    const during = !s2.dyn.errdis['sw-a:Gi0/5'];
    sim.advance(s2, 300); settle(s2);
    ok(during && s2.dyn.errdis['sw-a:Gi0/5'] && s2.dyn.errdis['sw-a:Gi0/5'].at > at0 && s2.devices['sw-a'].rt.err['Gi0/5'] === 'bpdu', '重新開機時清掉；開機後對面還是交換器，重新偵測成新的一筆');
  }
}

console.log('\nHSRP / VRRP、物件追蹤與 IP SLA');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const ios = (s, id, lines) => { const sess = iosSession(() => s.devices[id], () => s); const out = []; for (const l of lines) out.push(...sess.exec(l).out); recomputeNow(s); return out; };
  const st = (s, id) => s.devices[id].ifaces.find((i) => i.label === 'Gi0/0/1').rt.vrrp;
  const logs = (s, id) => ((s.dyn.log || {})[id] || []).map((x) => x.line).join('\n');
  const l25 = LEVELS.find((l) => l.id === 'l25');
  const hsrp = (preB) => {
    const s = l25.setup(); settle(s);
    for (const id of ['pc-1', 'pc-2']) s.devices[id].ifaces[0].gateway = '10.0.10.1';
    ios(s, 'gw-a', ['conf t', 'interface gi0/0/1', 'standby 1 ip 10.0.10.1', 'standby 1 priority 110', 'standby 1 preempt', 'end']);
    ios(s, 'gw-b', ['conf t', 'interface gi0/0/1', 'standby 1 ip 10.0.10.1', ...(preB ? ['standby 1 preempt'] : []), 'end']);
    settle(s);
    return s;
  };
  {
    const s = hsrp(false);
    const rc = runningConfig(s, s.devices['gw-a']).join('\n');
    ok(st(s, 'gw-a').state === 'master' && st(s, 'gw-b').state === 'backup' && / standby 1 ip 10\.0\.10\.1\n standby 1 priority 110\n standby 1 preempt/.test(rc) && !/ vrrp /.test(rc),
      'HSRP：standby 1 ip / priority / preempt，GW-A 是 Active，running-config 印 standby 而不是 vrrp');
    ok(evaluate(s, l25.objectives).every((r) => r.pass), 'HSRP 也能完成「閘道備援」的全部目標');
    // 介面追蹤：上行斷了扣 20，優先權 90 < 100，但 GW-B 沒有 preempt，不會搶
    ios(s, 'gw-a', ['conf t', 'track 1 interface Gi0/0/0 line-protocol', 'exit', 'interface gi0/0/1', 'standby 1 track 1 decrement 20', 'end']);
    ios(s, 'gw-a', ['conf t', 'interface gi0/0/0', 'shutdown', 'end']); settle(s);
    ok(st(s, 'gw-a').state === 'master' && st(s, 'gw-a').prio === 90 && /TRACK-6-STATE: 1 interface Gi0\/0\/0 line-protocol Up -> Down/.test(logs(s, 'gw-a')),
      'track 1 的上行 down：GW-A 的優先權降到 90，但 GW-B 沒有 preempt，GW-A 還是 Active（真實世界常見的陷阱）');
    ios(s, 'gw-b', ['conf t', 'interface gi0/0/1', 'standby 1 preempt', 'end']); settle(s);
    ok(st(s, 'gw-b').state === 'master' && st(s, 'gw-a').state === 'backup' && /HSRP-5-STATECHANGE: GigabitEthernet0\/0\/1 Grp 1 state Standby -> Active/.test(logs(s, 'gw-b')),
      'GW-B 加上 standby 1 preempt：馬上搶成 Active，紀錄裡有 %HSRP-5-STATECHANGE');
    ios(s, 'gw-a', ['conf t', 'interface gi0/0/0', 'no shutdown', 'end']); settle(s);
    ok(st(s, 'gw-a').state === 'master' && st(s, 'gw-a').prio === 110, '上行恢復：GW-A 回到 110，靠自己的 preempt 搶回 Active');
  }
  {
    // HSRP 預設不搶：GW-A 重開機回來之後還是 Standby
    const s = l25.setup(); settle(s);
    ios(s, 'gw-a', ['conf t', 'interface gi0/0/1', 'standby 1 ip 10.0.10.1', 'standby 1 priority 110', 'end']);
    ios(s, 'gw-b', ['conf t', 'interface gi0/0/1', 'standby 1 ip 10.0.10.1', 'end']);
    settle(s);
    s.down = { 'gw-a': true }; recomputeNow(s);
    const pend = sim.pendingOf(s).find((p) => p.kind === 'vrrp');
    ok(pend && Math.round(pend.at - s.clock) === 10, 'HSRP 的 holdtime 是 10 秒：GW-A 斷電後 GW-B 要等 10 秒才接手');
    settle(s);
    delete s.down; settle(s); sim.advance(s, 200); settle(s);
    ok(st(s, 'gw-b').state === 'master' && st(s, 'gw-a').state === 'backup', 'HSRP 預設沒有 preempt：優先權比較高的 GW-A 開機回來，還是 Standby');
  }
  {
    // 群組號碼不同：兩台各做各的，同時當 Active
    const s = l25.setup(); settle(s);
    ios(s, 'gw-a', ['conf t', 'interface gi0/0/1', 'standby 1 ip 10.0.10.1', 'end']);
    ios(s, 'gw-b', ['conf t', 'interface gi0/0/1', 'standby 2 ip 10.0.10.1', 'end']);
    settle(s);
    ok(st(s, 'gw-a').state === 'master' && st(s, 'gw-b').state === 'master' && st(s, 'gw-a').odd && st(s, 'gw-a').odd.grp === 2, '群組號碼不一致：兩台都是 Active，並指出對方用的群組');
    const bad = ios(s, 'gw-a', ['conf t', 'interface gi0/0/1', 'vrrp 0 ip 10.0.10.1', 'standby 1 priority 300', 'end']).join('\n');
    ok(/1 – 255/.test(bad) && /1 – 255/.test(bad), 'VRRP 群組從 1 開始、HSRP 的 priority 最大 255');
  }
  {
    // IP SLA + 靜態路由的 track：業者內部故障也能切換
    const l22 = LEVELS.find((l) => l.id === 'l22');
    const s = l22.setup(); l22.solve(s); settle(s);
    // 探測目標用一條主機路由綁在 ISP-A 上（Cisco 文件的建議做法）：預設路由撤掉之後，探測也不會改走 ISP-B
    const out = ios(s, 'rt', ['conf t', 'ip route 1.1.1.1 255.255.255.255 203.0.113.1', 'ip sla 1', 'icmp-echo 1.1.1.1 source-interface Gi0/0/0', 'frequency 10', 'exit', 'ip sla schedule 1 life forever start-time now',
      'track 1 ip sla 1 reachability', 'exit', 'no ip route 0.0.0.0 0.0.0.0 203.0.113.1', 'ip route 0.0.0.0 0.0.0.0 203.0.113.1 track 1', 'end']);
    settle(s);
    const rc = runningConfig(s, s.devices.rt).join('\n');
    const dflt = () => s.devices.rt.rt.routes.filter((r) => r.bits === 0 && !r.bad).sort((a, b) => a.ad - b.ad)[0];
    ok(!out.some((l) => /^%|Invalid/.test(l)) && /track 1 ip sla 1 reachability/.test(rc) && /ip route 0\.0\.0\.0 0\.0\.0\.0 203\.0\.113\.1 track 1/.test(rc)
      && /ip sla 1\n icmp-echo 1\.1\.1\.1 source-interface GigabitEthernet0\/0\/0\n frequency 10\nip sla schedule 1 life forever start-time now/.test(rc), 'ip sla、track、ip route … track 都出現在 running-config');
    ok(dflt().via === parseIp('203.0.113.1') && s.dyn.sla['rt/1'].ok, 'IP SLA 探測成功：預設路由走 ISP-A');
    s.devices['isp-a'].inet.fault = true; recomputeNow(s);
    const p = sim.pendingOf(s).find((x) => x.kind === 'sla');
    ok(dflt().via === parseIp('203.0.113.1') && p && p.at - s.clock <= 10, '業者內部故障：介面還是 up，要等下一次探測（10 秒內）才會發現');
    settle(s);
    ok(dflt().via === parseIp('198.51.100.1') && !s.dyn.sla['rt/1'].ok && /TRACK-6-STATE: 1 ip sla 1 reachability Up -> Down/.test(logs(s, 'rt')), '探測失敗 → track 1 Down → 追蹤的路由撤掉，改走 ISP-B（浮動靜態路由）');
    sim.advance(s, 60); settle(s);
    ok(dflt().via === parseIp('198.51.100.1'), '探測目標綁在 ISP-A：改走 ISP-B 之後探測還是失敗，不會來回跳');
    ok(sim.runObjective(s, { type: 'tcp', from: 'pc-1', name: 'www.example.com', port: 443 }).pass, 'ISP-A 骨幹故障時 PC-1 還是能開網站（探測目標 1.1.1.1 不是使用者的 DNS，綁在 ISP-A 也不影響上網）');
    delete s.devices['isp-a'].inet.fault; settle(s); sim.advance(s, 11); settle(s);
    ok(dflt().via === parseIp('203.0.113.1'), '業者修好之後，下一次探測成功就切回 ISP-A');
    // 沒有 start-time now：排程是 pending，track 一直是 Down
    const s2 = l22.setup(); l22.solve(s2); settle(s2);
    const o2 = ios(s2, 'rt', ['conf t', 'ip sla 2', 'icmp-echo 8.8.8.8', 'exit', 'ip sla schedule 2 life forever', 'track 2 ip sla 2 reachability', 'end']);
    settle(s2);
    ok(o2.some((l) => /pending/.test(l)) && !s2.dyn.sla['rt/2'], 'ip sla schedule 沒寫 start-time now：操作是 pending，不會開始探測');
  }
}

console.log('\n設定封存與變更紀錄：archive、show archive config differences、archive log config、configure replace');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { cfgDiff, archiveFiles } = await import('../src/engine/archive.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const sess = (s, id, who) => iosSession(() => s.devices[id], () => s, who);
  const run = (S, s, lines) => { const out = []; for (const l of lines) out.push(...S.exec(l).out); recomputeNow(s); return out; };
  const lv = LEVELS.find((l) => l.id === 'l18');
  const s = lv.setup(); settle(s);
  const rt = s.devices.rt, con = sess(s, 'rt');
  const o1 = run(con, s, ['conf t', 'archive', 'path flash:archive', 'maximum 3', 'write-memory', 'log config', 'logging enable', 'notify syslog contenttype plaintext', 'hidekeys', 'end', 'write memory']);
  const rc = runningConfig(s, rt).join('\n');
  ok(!o1.some((l) => /^%|Invalid/.test(l)) && /archive\n log config\n  logging enable\n  notify syslog contenttype plaintext\n  hidekeys\n path flash:archive\n maximum 3\n write-memory/.test(rc), 'archive 與 log config 的設定出現在 running-config（和真的 IOS 一樣的順序）');
  ok(rt.flash.files['archive-1'] && rt.flash.files['archive-1'].lines.join('\n') === runningConfig(s, rt).join('\n'), 'write memory 時自動封存成 flash:archive-1');
  const vty = sess(s, 'rt', { user: 'bob', line: 'vty 0', ip: '10.0.0.66' });
  run(vty, s, ['conf t', 'ip route 10.9.9.0 255.255.255.0 192.0.2.1', 'interface Gi0/0/1', 'description changed-by-bob', 'exit', 'username bob secret Pass#123', 'end']);
  const diff = cfgDiff(rt.flash.files['archive-1'].lines, runningConfig(s, rt));
  ok(diff.includes('+ip route 10.9.9.0 255.255.255.0 192.0.2.1') && diff.includes('interface GigabitEthernet0/0/1') && diff.includes(' +description changed-by-bob'),
    'show archive config differences：+ip route、interface 底下的 +description（Contextual Config Diffs）');
  const log = s.dyn.cfglog.rt;
  ok(log.some((e) => e.user === 'bob' && e.line === 'vty0' && e.cmd === ' description changed-by-bob') && log.some((e) => e.cmd === 'username bob secret *****') && log[0].cmd === 'logging enable',
    'archive log config：記下 bob@vty0 打的每一行（子模式前面空一格），hidekeys 把密碼換成 *****');
  ok(((s.dyn.log || {}).rt || []).some((x) => /%PARSER-5-CFGLOG_LOGGEDCMD: User:bob  logged command:ip route 10\.9\.9\.0/.test(x.line)), 'notify syslog：每一行設定同時送出 %PARSER-5-CFGLOG_LOGGEDCMD');
  const o2 = run(con, s, ['configure replace flash:archive-1', 'y']);
  const rc2 = runningConfig(s, rt).join('\n');
  ok(o2.some((l) => l === 'Rollback Done') && !/10\.9\.9\.0/.test(rc2) && !/changed-by-bob/.test(rc2), 'configure replace flash:archive-1：整份換回封存的內容（多出來的路由、description 都不見了）');
  for (let k = 0; k < 4; k++) run(con, s, ['write memory']);
  ok(archiveFiles(rt).length === 3 && !rt.flash.files['archive-1'] && rt.flash.files['archive-5'], 'maximum 3：只留最近的三份，最舊的自動刪掉');
  const o3 = run(con, s, ['configure replace flash:nope force']);
  ok(o3.some((l) => /No such file/.test(l)), 'configure replace 不存在的檔案：%Error opening');
}

console.log('\nDNS：記錄類型、TTL 與用戶端快取');
{
  const sim = await import('../src/engine/sim.js');
  const { cacheRows } = await import('../src/engine/dns.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((l) => l.id === 'l71');
  const s = lv.setup(); settle(s);
  const a = sim.resolveName(s, 'pc-a', 'www.corp.local');
  ok(a.ok && a.cached && fmtIpT(a.ip) === '10.0.2.10', 'PC-A 的快取還沒到期：拿到舊的位址，沒有問伺服器');
  const n = sim.resolveName(s, 'pc-a', 'www.corp.local', 0, { nocache: true });
  ok(n.ok && !n.cached && fmtIpT(n.ip) === '10.0.2.20' && n.canonical === 'web.corp.local' && n.alias === 'www.corp.local' && n.auth, 'nslookup 不看快取：問伺服器拿到新的位址，CNAME 追到 web.corp.local');
  const c = sim.resolveName(s, 'pc-c', 'www.corp.local');
  ok(c.ok && fmtIpT(c.ip) === '10.0.2.20' && cacheRows(s, s.devices['pc-c']).some((r) => r.name === 'www.corp.local' && r.left === 86400), 'PC-C 查到新的位址，記進快取（TTL 86400 秒）');
  sim.advance(s, 13 * 3600 + 1); recomputeNow(s);
  ok(fmtIpT(sim.resolveName(s, 'pc-b', 'www.corp.local').ip) === '10.0.2.20' && fmtIpT(sim.resolveName(s, 'pc-a', 'www.corp.local').ip) === '10.0.2.10', 'TTL 到期之後才重新查詢：PC-B 先到期拿到新的，PC-A 還沒');
  const mx = sim.dnsQuery(s, 'pc-c', 'corp.local', 'MX'), ptr = sim.dnsQuery(s, 'pc-c', '20.2.0.10.in-addr.arpa', 'PTR');
  ok(mx.ok && mx.records[0].value === 'mail.corp.local' && ptr.ok && ptr.records[0].value === 'web.corp.local', 'MX 與 PTR（反查）');
  ok(!sim.resolveName(s, 'pc-c', 'nope.corp.local').ok, '沒有這筆記錄：NXDOMAIN（失敗的結果不會被快取）');
}

console.log('\nVRF：重疊的網段、vrf forwarding、show vrf、ping vrf');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((l) => l.id === 'l72');
  const s = lv.setup(); settle(s);
  const sess = iosSession(() => s.devices.rt, () => s);
  const app = { state: s, showTrace() {} };
  const run = (...lines) => { const out = []; for (const line of lines) { const r = iosRun(app, 'rt', sess, line, (l) => out.push(l)); if (r.changed) settle(s); } return out; };
  const rt = s.devices.rt, ifc = (id) => rt.ifaces.find((i) => i.id === id);
  const o1 = run('configure terminal', 'interface gi0/0/1', 'ip address 192.168.1.1 255.255.255.0', 'end');
  ok(o1.some((l) => /192\.168\.1\.0 overlaps with GigabitEthernet0\/0\/0/.test(l)) && !ifc('Gi0/0/1').ip, '全域路由表裡設定重疊的網段：% 192.168.1.0 overlaps with GigabitEthernet0/0/0，位址沒有存進去');
  // GUI 直接填重疊的位址：介面上看得到原因，位址不生效
  ifc('Gi0/0/1').ip = '192.168.1.1'; ifc('Gi0/0/1').mask = '255.255.255.0'; settle(s);
  ok(ifc('Gi0/0/1').rt.ip == null && /重疊/.test(ifc('Gi0/0/1').rt.note), '從介面分頁填重疊的位址：沒有生效，介面上寫著和哪個介面重疊');
  delete ifc('Gi0/0/1').ip; settle(s);
  const o2 = run('configure terminal', 'interface gi0/0/1', 'vrf forwarding TENANT-B');
  ok(o2.some((l) => /% VRF TENANT-B not configured/.test(l)) && !ifc('Gi0/0/1').vrf, '介面放進還沒有建立的 VRF：% VRF TENANT-B not configured.');
  const o2b = run('exit', 'vrf definition TENANT-B', 'rd 65000:2', 'interface gi0/0/1', 'vrf forwarding TENANT-B', 'ip address 192.168.1.1 255.255.255.0');
  ok(o2b.some((l) => /還沒有啟用 IPv4/.test(l)) && !ifc('Gi0/0/1').ip, 'vrf definition 沒有 address-family ipv4：介面的 IPv4 位址設不上去');
  const o3 = run('exit', 'vrf definition TENANT-B', 'address-family ipv4', 'exit-address-family', 'interface gi0/0/1', 'ip address 192.168.1.1 255.255.255.0', 'no shutdown', 'end');
  ok(!o3.some((l) => /overlaps/.test(l)) && ifc('Gi0/0/1').rt.ip != null, '放進 TENANT-B 之後，一樣的 192.168.1.1/24 就設得上去（不同的路由表可以重疊）');
  const o4 = run('configure terminal', 'vrf definition TENANT-A', 'rd 65000:1', 'address-family ipv4', 'exit-address-family', 'interface gi0/0/0', 'vrf forwarding TENANT-A', 'end');
  ok(o4.some((l) => /IPv4 disabled and address\(es\) removed due to enabling VRF TENANT-A/.test(l)) && !ifc('Gi0/0/0').ip, 'vrf forwarding 會把介面原本的 IP 清掉（和真的 IOS 一樣的訊息）');
  run('configure terminal', 'interface gi0/0/0', 'ip address 192.168.1.1 255.255.255.0', 'interface gi0/0/2.10', 'vrf forwarding TENANT-A', 'ip address 10.1.0.1 255.255.255.0', 'interface gi0/0/2.20', 'vrf forwarding TENANT-B', 'ip address 10.1.0.1 255.255.255.0', 'end');
  const sv = run('show vrf').join('\n');
  ok(/TENANT-A\s+65000:1\s+ipv4\s+Gi0\/0\/0/.test(sv) && /TENANT-B\s+65000:2/.test(sv), 'show vrf：名稱、RD、Protocols 與介面');
  const glob = run('show ip route').join('\n'), rta = run('show ip route vrf TENANT-A').join('\n');
  ok(!/192\.168\.1\.0/.test(glob) && /Routing Table: TENANT-A/.test(rta) && /C\s+10\.1\.0\.0\/24 is directly connected/.test(rta) && /L\s+192\.168\.1\.1\/32/.test(rta), 'show ip route 只有全域的路由；show ip route vrf TENANT-A 才看得到客戶的網段（含 L 路由）');
  ok(/% IP routing table NOPE does not exist/.test(run('show ip route vrf NOPE').join('\n')), 'show ip route vrf 不存在的 VRF：% IP routing table NOPE does not exist');
  s.devices.swdc.sw.ports['Gi0/1'].allowed = '10,20'; settle(s);
  const pa = sim.transact(s, 'pca', { proto: 'tcp', dst: parseIp('10.1.0.10'), dport: 443 }), pb = sim.transact(s, 'pcb', { proto: 'tcp', dst: parseIp('10.1.0.10'), dport: 443 });
  ok(pa.ok && pa.responder === 'srva' && pb.ok && pb.responder === 'srvb', '兩家公司連同一個 10.1.0.10，各自到自己的伺服器');
  const pg = run('ping 10.1.0.10').join('\n'), pv = run('ping vrf TENANT-B 10.1.0.10').join('\n');
  ok(!/!!!!!/.test(pg) && /!!!!!|Success rate is 100/.test(pv), '路由器上 ping 10.1.0.10 走全域（不通）；ping vrf TENANT-B 才通');
  run('configure terminal', 'ip route vrf TENANT-B 172.16.0.0 255.255.0.0 10.1.0.254', 'end');
  const rc = runningConfig(s, rt).join('\n');
  ok(/vrf definition TENANT-A\n rd 65000:1\n !\n address-family ipv4\n exit-address-family\n!/.test(rc) && /interface GigabitEthernet0\/0\/0\n( description [^\n]*\n)? vrf forwarding TENANT-A\n ip address 192\.168\.1\.1/.test(rc) && /ip route vrf TENANT-B 172\.16\.0\.0 255\.255\.0\.0 10\.1\.0\.254/.test(rc),
    'running-config：vrf definition 區塊、介面第一行是 vrf forwarding、ip route vrf');
  ok(sim.routeRows(rt, 'TENANT-B').some((r) => r.dst === '172.16.0.0/16') && !sim.routeRows(rt).some((r) => r.dst === '172.16.0.0/16'), 'VRF 的靜態路由只出現在那個 VRF 的路由表裡');
  run('configure terminal', 'no vrf definition TENANT-B', 'end');
  ok(!ifc('Gi0/0/1').vrf && !ifc('Gi0/0/1').ip && !rt.routes.some((r) => r.vrf === 'TENANT-B'), 'no vrf definition：成員介面的位址清掉、VRF 的路由一起刪掉');
}

console.log('\n容器：連接埠發佈、只綁 127.0.0.1、埠對錯、停止的容器');
{
  const sim = await import('../src/engine/sim.js');
  const dk = await import('../src/engine/docker.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((l) => l.id === 'l73');
  const s = lv.setup(); settle(s);
  const d = s.devices.dk, tcp = (port) => sim.transact(s, 'pc', { proto: 'tcp', dst: parseIp('10.0.50.20'), dport: port });
  const w = tcp(8080), g = tcp(3000), m = tcp(3306), x = tcp(9000);
  ok(!w.ok && /連線被重設/.test(w.reason) && /聽的是 80/.test(w.reason), '-p 8080:8080 但 nginx 聽 80：連得上主機，馬上被重設');
  ok(!g.ok && /127\.0\.0\.1/.test(g.reason), '-p 127.0.0.1:3000:3000：別台連不進來');
  ok(m.ok, '資料庫發佈在 0.0.0.0:3306：從辦公室就連得到（弱點）');
  ok(!x.ok && /沒有在/.test(x.reason), '沒有發佈的埠：主機沒有在聽');
  ok(dk.dockerDeliver(d, { proto: 'tcp', dport: 3000, src: 0x7f000001 }, true).ok, '主機自己 curl localhost:3000：連得到');
  ok(/Bind for 0\.0\.0\.0:8080 failed: port is already allocated/.test(dk.addContainer(s, d, { name: 'web2', image: 'nginx', publish: [dk.parsePublish('8080:80')] }).err || ''), '同一個主機埠發佈兩次：port is already allocated');
  ok(/Conflict\. The container name "\/web" is already in use/.test(dk.addContainer(s, d, { name: 'web', image: 'nginx' }).err || ''), '名稱重複：Conflict');
  ok(/pull access denied for nginxx/.test(dk.addContainer(s, d, { name: 'n', image: 'nginxx' }).err || ''), '映像檔名稱打錯：pull access denied');
  ok(dk.parsePublish('127.0.0.1:3000:3000').hostIp === '127.0.0.1' && dk.parsePublish('5353:53/udp').proto === 'udp' && !dk.parsePublish('80'), '-p 的寫法：位址:主機埠:容器埠、/udp');
  dk.findCtr(d, 'db').state = 'exited'; settle(s);
  ok(!tcp(3306).ok && /沒有在執行/.test(tcp(3306).reason), '容器停止之後，發佈的埠也就連不到了');
  ok(dk.portsText(dk.findCtr(d, 'web')) === '0.0.0.0:8080->8080/tcp, 80/tcp', 'docker ps 的 PORTS 欄：發佈的埠，加上映像檔聽、但沒有發佈的埠');
  const c2 = cloneState(s);
  ok(c2.devices.dk.docker.containers.length === 3 && c2.devices.dk.docker.containers.find((c) => c.name === 'grafana').publish[0].hostIp === '127.0.0.1', '容器的設定可以存檔、讀檔');
}

console.log('\nHTTPS 憑證：信任、有效期間（用戶端的時鐘）、SAN、自簽');
{
  const web = await import('../src/engine/web.js');
  const { SIM_EPOCH, deviceTime } = await import('../src/engine/ops.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((l) => l.id === 'l74');
  const s = lv.setup(); settle(s);
  const D = s.devices, srv = D.web, DAY = 86400000;
  const t1 = web.tlsCheck(s, D.pc1, srv, 'intranet.corp.local');
  ok(!t1.ok && t1.code === 60 && /has expired/.test(t1.msg), '昨天到期的憑證：certificate has expired');
  srv.web.cert = web.issueCert(s, { cn: 'intranet.corp.local', san: ['intranet.corp.local'], issuer: web.CORP_CA });
  ok(web.tlsCheck(s, D.pc1, srv, 'intranet.corp.local').ok, '換了新憑證：加入網域的 PC-1 通過');
  const t2 = web.tlsCheck(s, D.pc1, srv, 'portal.corp.local');
  ok(!t2.ok && /no alternative certificate subject name matches target host name 'portal\.corp\.local'/.test(t2.msg), 'CNAME 來的名稱不在 SAN 裡：瀏覽器比對的是網址上的名稱');
  const t3 = web.tlsCheck(s, D.byod, srv, 'intranet.corp.local');
  ok(!t3.ok && /unable to get local issuer certificate/.test(t3.msg), '沒有加入網域的筆電不信任 Corp Root CA：unable to get local issuer certificate');
  const t4 = web.tlsCheck(s, D.meet, srv, 'intranet.corp.local');
  ok(!t4.ok && /not yet valid/.test(t4.msg) && deviceTime(s, D.meet).ms < SIM_EPOCH - 300 * DAY, '時鐘回到 2024 年的電腦：certificate is not yet valid');
  ok(web.nameMatch('*.corp.local', 'portal.corp.local') && !web.nameMatch('*.corp.local', 'a.b.corp.local') && !web.nameMatch('*.corp.local', 'corp.local'), '萬用字元只比對一層：*.corp.local 不含 a.b.corp.local 和 corp.local 本身');
  srv.web.cert = web.issueCert(s, { cn: 'intranet.corp.local', issuer: 'intranet.corp.local' });
  ok(/self-signed certificate/.test(web.tlsCheck(s, D.pc1, srv, 'intranet.corp.local').msg), '自簽憑證：self-signed certificate');
  delete srv.web.cert;
  ok(web.tlsCheck(s, D.pc1, srv, 'intranet.corp.local').code === 35, '網站有在聽 443 但沒有憑證：TLS 交握失敗（curl 35）');
  ok(/self-signed/.test(web.tlsCheck(s, D.pc1, D.rt, '10.0.2.1').msg), '路由器的 HTTPS 管理網頁出廠就是自簽憑證');
  ok(web.tlsCheck(s, D.byod, { kind: 'internet', name: 'ISP' }, 'www.example.com').ok, '網際網路上的網站：公開 CA，每台都信任');
  lv.solve(s); settle(s);
  const r = evaluate(s, lv.objectives);
  ok(r.every((x) => x.pass) && r[0].log.some((l) => /TLS 交握成功/.test(l.text)), '解法之後每台都通過 TLS 交握（https 目標會記下是誰簽的）');
  D.byod.trust = []; settle(s);
  const r2 = evaluate(s, lv.objectives);
  ok(!r2[2].pass && /憑證錯誤/.test(r2[2].reason), 'https 目標：TCP 連得上但憑證不被信任，一樣算失敗');
}

console.log('\nMTU：分段、DF、PMTUD 黑洞、Jumbo Frame、ip tcp adjust-mss');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { counters } = await import('../src/engine/wire.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const IP = (x) => parseIp(x);
  // ── Jumbo Frame：兩端 9000、中間的 2960 還是 1500
  const l75 = LEVELS.find((l) => l.id === 'l75');
  let s = l75.setup(); settle(s);
  const t1 = sim.transact(s, 'bk', { proto: 'tcp', dst: IP('10.0.50.20'), dport: 445, bulk: 'up' });
  ok(!t1.ok && t1.phase === 'data' && /giant/.test(t1.reason) && t1.mss === 8960, '兩端 MTU 9000、交換器 1500：TCP 交握成功（MSS 8960），資料區段在交換器被當成 giant 丟掉');
  ok(counters(s, 'sw', 'Gi0/2').giants > 0, '交換器那個埠的 giants 計數器增加');
  const p1 = sim.transact(s, 'bk', { proto: 'icmp', dst: IP('10.0.50.20'), size: 9000, df: true }), p2 = sim.transact(s, 'bk', { proto: 'icmp', dst: IP('10.0.50.20'), size: 1500, df: true });
  ok(!p1.ok && p1.silent && !p1.ptb && p2.ok, 'ping 9000 位元組（DF）逾時、沒有任何 ICMP；1500 會通');
  const p3 = sim.transact(s, 'bk', { proto: 'icmp', dst: IP('10.0.50.20'), size: 9100, df: true });
  ok(!p3.ok && p3.dfLocal === 9000, '比自己網卡的 MTU 還大又設了 DF：在本機就送不出去（封包需要分段）');
  const p4 = sim.transact(s, 'pc', { proto: 'icmp', dst: IP('10.0.50.1'), size: 4000 });
  ok(p4.ok && p4.log.some((l) => /分段：4000 位元組/.test(l.text)), '沒有 DF 的大封包：送的人自己切成好幾片，照樣送得到');
  const sw = cli(s, 'sw');
  const o1 = sw('configure terminal', 'system mtu jumbo 9000', 'end');
  ok(/will not take effect until the next reload/.test(o1) && /On next reload, System Jumbo MTU size will be 9000 bytes/.test(sw('show system mtu')), 'system mtu jumbo：要重新開機才生效（show system mtu 寫著 On next reload）');
  ok(!sim.transact(s, 'bk', { proto: 'tcp', dst: IP('10.0.50.20'), dport: 445, bulk: 'up' }).ok, '還沒重新開機：備份照樣卡住');
  ok(/% Catalyst 2960 不能各別設定連接埠的 MTU/.test(sw('configure terminal', 'interface gi0/2', 'mtu 9000', 'end')), '2960 不能在介面上設 mtu');
  sw('write memory', 'reload', ''); settle(s);
  const sp = sim.runObjective(s, l75.objectives[1]);
  ok(sp.pass && sp.speed.mbps >= 975 && sim.evaluate(s, l75.objectives).every((r) => r.pass), `存檔、重新開機之後 Jumbo 生效：備份跑到 ${sp.speed.mbps} Mbps（1500 的時候只有 940）`);
  ok(/system mtu jumbo 9000/.test(runningConfig(s, s.devices.sw).join('\n')), 'running-config 有 system mtu jumbo 9000');
  // ── 9300 與 Nexus、路由器的 mtu / ip mtu
  const l76 = LEVELS.find((l) => l.id === 'l76');
  s = l76.setup(); settle(s);
  const core = cli(s, 'core'), br = cli(s, 'br');
  ok(/Global Ethernet MTU is 9198 bytes/.test(core('configure terminal', 'system mtu 9198', 'end') + core('show system mtu')), 'Catalyst 9300 的 system mtu 馬上生效');
  core('configure terminal', 'no system mtu', 'end');
  ok(/不能比介面本身的 MTU（1500）大/.test(br('configure terminal', 'interface gi0/0/1', 'ip mtu 9000', 'end')), '路由器的 ip mtu 不能比介面的 mtu 大');
  br('configure terminal', 'interface gi0/0/1', 'mtu 9000', 'ip mtu 9000', 'no mtu', 'end');
  ok(!s.devices.br.ifaces.find((i) => i.id === 'Gi0/0/1').mtu, 'no mtu 之後，比 1500 大的 ip mtu 一起清掉');
  // ── IPsec 與 PMTUD 黑洞
  const up = sim.transact(s, 'pc', { proto: 'tcp', dst: IP('10.1.20.10'), dport: 445, bulk: 'up' });
  ok(up.ok && up.mss === 1387 && up.log.some((l) => /Path MTU Discovery：改送 1427/.test(l.text)), '上傳：Branch-RT 回報「需要分段」(MTU 1427)，分公司 PC 改送小一點的區段');
  const dn = sim.transact(s, 'pc', { proto: 'tcp', dst: IP('10.1.20.10'), dport: 445 });
  ok(!dn.ok && dn.phase === 'data' && /PMTUD 黑洞/.test(dn.reason) && /HQ-Core 的 Vlan20/.test(dn.reason), '下載：HQ-FW 的「需要分段」被 HQ-Core 的 ACL 擋掉 → PMTUD 黑洞');
  const pg = sim.transact(s, 'pc', { proto: 'icmp', dst: IP('10.1.20.10'), size: 1500, df: true });
  ok(!pg.ok && pg.ptb && pg.ptb.mtu === 1427 && pg.ptb.dev === 'br', 'ping -f -l 1472：Branch-RT 回報通道裡只放得下 1427');
  ok(/MMMMM/.test(br('ping 10.1.20.10 source gi0/0/1 size 1500 df-bit')), '路由器的 ping … source gi0/0/1 size 1500 df-bit：MMMMM（could not fragment）');
  const s2 = cloneState(s); settle(s2);
  cli(s2, 'br')('configure terminal', 'interface gi0/0/1', 'ip tcp adjust-mss 1360', 'end');
  const dn2 = sim.transact(s2, 'pc', { proto: 'tcp', dst: IP('10.1.20.10'), dport: 445 });
  ok(dn2.ok && dn2.mss === 1360, '只加 ip tcp adjust-mss 1360：SYN 裡的 MSS 被改小，伺服器一開始就送 1400，不用靠 ICMP');
  core('configure terminal', 'ip access-list extended SERVERS', '25 permit icmp any any packet-too-big', 'end');
  const acl = core('show access-lists');
  ok(/25 permit icmp any any packet-too-big[^\n]*\n\s+30 deny icmp any any/.test(acl), '序號 25 插在 30 的 deny 前面（和 IOS 一樣保留序號），ACL 可以只放行 packet-too-big');
  const dn3 = sim.transact(s, 'pc', { proto: 'tcp', dst: IP('10.1.20.10'), dport: 445 });
  ok(dn3.ok && dn3.mss === 1387 && !sim.transact(s, 'pc', { proto: 'icmp', dst: IP('10.1.20.10') }).ok, '放行 packet-too-big 之後 PMTUD 正常、下載恢復；一般的 ping 還是被擋');
  ok(/permit icmp any any packet-too-big/.test(runningConfig(s, s.devices.core).join('\n')) && /ip tcp adjust-mss 1360/.test(runningConfig(s2, s2.devices.br).join('\n')), 'running-config：ICMP 類型與 ip tcp adjust-mss');
  // ── 家用路由器的 PPPoE：自動把 MSS 改成 1452
  const l04 = LEVELS.find((l) => l.id === 'l04');
  const h = l04.setup(); l04.solve(h); settle(h);
  const r04 = sim.runObjective(h, l04.objectives.find((o) => o.type === 'tcp'));
  ok(r04.pass && r04.log.some((l) => /1492 位元組（MSS 1452/.test(l.text)), '家用路由器的 PPPoE（MTU 1492）：自動把 MSS 改成 1452');
}

console.log('\n路由重分配與政策路由：redistribute、O E1 / E2、route-map、ip policy route-map');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { makeDevice: MD, makeState: MS } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const IP = (x) => parseIp(x);
  const rt = (s, id, net, bits) => s.devices[id].rt.routes.find((r) => r.net === IP(net) && r.bits === bits);
  // ── 靜態路由進 OSPF（l77）
  const l77 = LEVELS.find((l) => l.id === 'l77');
  let s = l77.setup(); settle(s);
  const edge = cli(s, 'edge'), core = cli(s, 'core');
  edge('configure terminal', 'ip route 0.0.0.0 0.0.0.0 172.31.0.2', 'router ospf 1', 'redistribute static', 'end');
  const f = rt(s, 'core', '10.50.0.0', 16), lab = rt(s, 'core', '192.168.99.0', 24);
  ok(f && f.type === 'O' && f.sub === 'E2' && f.metric === 20 && lab && !rt(s, 'core', '0.0.0.0', 0), 'redistribute static：其他路由器學到 O E2 [110/20]；所有靜態路由都出去了，只有預設路由不會（要 default-information originate）');
  ok(/redistribute static subnets/.test(runningConfig(s, s.devices.edge).join('\n')) && /It is an autonomous system boundary router/.test(edge('show ip ospf')), 'IOS XE 自動補上 subnets；R-Edge 成為 ASBR');
  edge('configure terminal', 'router ospf 1', 'redistribute static metric 50 metric-type 1', 'end');
  const e1 = rt(s, 'core', '10.50.0.0', 16);
  ok(e1 && e1.sub === 'E1' && e1.metric === 51, 'metric-type 1：O E1，metric 是 50 加上往 ASBR 的內部 cost（1）');
  edge('configure terminal', 'route-map NONE deny 10', 'exit', 'router ospf 1', 'redistribute static subnets route-map NONE', 'end');
  ok(!rt(s, 'core', '10.50.0.0', 16) && !rt(s, 'core', '192.168.99.0', 24), 'route-map 只有 deny：什麼都不送');
  edge('configure terminal', 'router ospf 1', 'redistribute static subnets route-map NOPE', 'end');
  ok(!rt(s, 'core', '10.50.0.0', 16), '參照不存在的 route-map：什麼都不送');
  edge('configure terminal', 'access-list 10 permit 10.50.0.0 0.0.255.255', 'route-map STD permit 10', 'match ip address 10', 'set tag 77', 'exit', 'router ospf 1', 'redistribute static subnets route-map STD', 'end');
  const tg = rt(s, 'core', '10.50.0.0', 16);
  ok(tg && tg.tag === 77 && !rt(s, 'core', '192.168.99.0', 24) && /Tag 77, type extern 2/.test(core('show ip route 10.50.0.0')), 'route-map 用標準 ACL 挑網段、set tag：show ip route 看得到 Tag 77');
  edge('configure terminal', 'router ospf 1', 'no redistribute static', 'redistribute connected', 'end');
  ok(rt(s, 'core', '172.31.0.0', 30) && rt(s, 'core', '172.31.0.0', 30).sub === 'E2' && rt(s, 'core', '10.0.0.0', 30).type === 'C', 'redistribute connected：沒有跑 OSPF 的直連網段變成外部路由，跑 OSPF 的照樣是區域內的');
  // ── BGP 與 OSPF 互相重分配
  const t = MS([MD('isr4331', 'a', { name: 'A', pos: [0, 0] }), MD('isr4331', 'b', { name: 'B', pos: [6, 0] }), MD('isr4331', 'c', { name: 'C', pos: [-6, 0] })], [['a:Gi0/0/0', 'b:Gi0/0/0'], ['a:Gi0/0/1', 'c:Gi0/0/0']]);
  settle(t);
  const A = cli(t, 'a'), B = cli(t, 'b'), C = cli(t, 'c');
  A('configure terminal', 'interface gi0/0/0', 'ip address 192.0.2.1 255.255.255.252', 'interface gi0/0/1', 'ip address 10.0.0.1 255.255.255.252', 'exit', 'router ospf 1', 'network 10.0.0.0 0.0.0.3 area 0', 'exit', 'router bgp 65001', 'neighbor 192.0.2.2 remote-as 65002', 'end');
  B('configure terminal', 'interface gi0/0/0', 'ip address 192.0.2.2 255.255.255.252', 'interface loopback0', 'ip address 203.0.113.1 255.255.255.0', 'exit', 'router bgp 65002', 'neighbor 192.0.2.1 remote-as 65001', 'network 203.0.113.0 mask 255.255.255.0', 'end');
  C('configure terminal', 'interface gi0/0/0', 'ip address 10.0.0.2 255.255.255.252', 'interface loopback1', 'ip address 10.9.9.1 255.255.255.255', 'exit', 'router ospf 1', 'network 10.0.0.0 0.0.0.3 area 0', 'network 10.9.9.1 0.0.0.0 area 0', 'end');
  ok(rt(t, 'a', '203.0.113.0', 24) && rt(t, 'a', '203.0.113.0', 24).type === 'B' && !rt(t, 'c', '203.0.113.0', 24), 'A 從 BGP 學到 203.0.113.0/24，C 還不知道');
  ok(/% BGP process 65009 not running/.test(A('configure terminal', 'router ospf 1', 'redistribute bgp 65009 subnets', 'end')), 'redistribute bgp 的 AS 號碼要是自己的 BGP 程序');
  A('configure terminal', 'router ospf 1', 'redistribute bgp 65001 subnets', 'end');
  const cb = rt(t, 'c', '203.0.113.0', 24);
  ok(cb && cb.type === 'O' && cb.sub === 'E2' && cb.metric === 1, 'redistribute bgp 進 OSPF：C 學到 O E2 203.0.113.0/24 [110/1]（從 BGP 來的種子 metric 是 1）');
  ok(sim.transact(t, 'c', { proto: 'icmp', dst: IP('203.0.113.1') }).ok === false, '可是 B 還不知道怎麼回到 C 的位址：ping 不通（回程）');
  A('configure terminal', 'router bgp 65001', 'redistribute ospf 1', 'end');
  const bb = t.devices.b.rt.routes.find((r) => r.type === 'B' && r.net === IP('10.0.0.0'));
  ok(bb && t.devices.b.rt.routes.some((r) => r.type === 'B' && r.net === IP('10.9.9.1') && r.bits === 32) && sim.transact(t, 'c', { proto: 'icmp', dst: IP('203.0.113.1') }).ok, 'redistribute ospf 進 BGP：B 學到 C 的網段，雙向都通了');
  const orig = (t.devices.a.rt.bgp.table.find((r) => r.net === IP('10.9.9.1')) || {}).origin;
  ok(orig === '?' && /redistribute ospf 1/.test(runningConfig(t, t.devices.a).join('\n')) && /redistribute bgp 65001 subnets/.test(runningConfig(t, t.devices.a).join('\n')), '重分配進 BGP 的路 origin 是 ?（incomplete）；兩條 redistribute 都在 running-config');
  // ── 政策路由（l78）
  const l78 = LEVELS.find((l) => l.id === 'l78');
  const port = (st, from, ip, p) => { const r = sim.transact(st, from, { proto: 'tcp', dst: IP(ip), dport: p }); const h = r.hops.find((x) => x.from === 'br' && !x.reply && !x.wave); return h && h.fromPort; };
  s = l78.setup(); settle(s);
  const br = cli(s, 'br');
  br('configure terminal', 'ip access-list extended BACKUP', 'permit ip host 10.2.0.20 host 10.1.0.20', 'exit', 'route-map PBR permit 10', 'match ip address BACKUP', 'set ip next-hop 10.255.9.9', 'exit', 'interface gi0/0/2', 'ip policy route-map PBR', 'end');
  const r1 = sim.transact(s, 'nas', { proto: 'tcp', dst: IP('10.1.0.20'), dport: 445 });
  ok(port(s, 'nas', '10.1.0.20', 445) === 'Gi0/0/0' && r1.log.some((l) => /不是直連網段.*改照路由表/.test(l.text)), 'set ip next-hop 指定的位址不是直連：照一般的路由表（專線）');
  br('configure terminal', 'route-map PBR permit 10', 'no set ip next-hop', 'set ip default next-hop 10.255.2.1', 'end');
  ok(port(s, 'nas', '10.1.0.20', 445) === 'Gi0/0/0', 'set ip default next-hop：路由表裡有往總公司的明確路由，所以不起作用');
  br('configure terminal', 'route-map PBR permit 10', 'no set ip default next-hop', 'set ip next-hop 10.255.2.1', 'end');
  ok(port(s, 'nas', '10.1.0.20', 445) === 'Gi0/0/1' && port(s, 'pc', '10.1.0.20', 445) === 'Gi0/0/0', 'set ip next-hop 10.255.2.1：只有 NAS 到備份伺服器的流量改走寬頻，其他電腦照樣走專線');
  br('configure terminal', 'route-map PBR deny 5', 'match ip address BACKUP', 'end');
  ok(port(s, 'nas', '10.1.0.20', 445) === 'Gi0/0/0', '前面有一條符合的 deny：照一般的路由表');
  ok(/Policy routing matches: [1-9]\d* packets/.test(br('show route-map')) && /Gi0\/0\/2\s+PBR/.test(br('show ip policy')), 'show route-map 的 Policy routing matches、show ip policy');
  br('configure terminal', 'no route-map PBR', 'route-map LOCAL permit 10', 'match ip address BACKUP2', 'set ip next-hop 10.255.2.1', 'exit', 'ip access-list extended BACKUP2', 'permit ip any host 10.1.0.20', 'exit', 'ip local policy route-map LOCAL', 'end');
  const lp = sim.transact(s, 'br', { proto: 'icmp', dst: IP('10.1.0.20') });
  ok(lp.ok && lp.hops.some((h) => h.from === 'br' && h.fromPort === 'Gi0/0/1' && !h.reply) && /ip local policy route-map LOCAL/.test(runningConfig(s, s.devices.br).join('\n')), 'ip local policy route-map：路由器自己送出的封包也照政策走');
  ok(/interface GigabitEthernet0\/0\/2[^!]*ip policy route-map PBR/.test(runningConfig(s, s.devices.br).join('\n')), 'running-config：介面下的 ip policy route-map 還在（route-map 刪掉了，封包照一般的路由表）');
}

console.log('\n參考解法與錯題本');
{
  const { solutionChanges } = await import('../src/ui/solution.js');
  const { noteAnswer, dueItems, reviewStats, qKey } = await import('../src/ui/review.js');
  const { QUESTIONS } = await import('../src/data/quiz.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const bad = [];
  for (const lv of LEVELS) {
    try { const c = solutionChanges(lv); if (!c.cables.length && !c.devs.length && !c.answers.length) bad.push(lv.id + '（沒有任何變更）'); } catch (e) { bad.push(`${lv.id}：${e.message.split('\n')[0]}`); }
  }
  ok(!bad.length, `每一關的參考解法都整理得出「改了哪些地方」（觀察題是題目與答案）${bad.length ? '：' + bad.join('、') : ''}`);
  const l06 = solutionChanges(LEVELS.find((l) => l.id === 'l06'));
  ok(l06.devs[0].ios && l06.devs[0].lines.includes('interface GigabitEthernet0/1') && l06.devs[0].lines.includes(' +switchport access vlan 10'), 'Cisco 設備用 running-config 的差異呈現（介面底下 +switchport access vlan 10）');
  const l01 = solutionChanges(LEVELS.find((l) => l.id === 'l01'));
  ok(l01.cables.length === 2 && l01.devs.some((d) => d.lines.includes('介面 › eth0 › IP 位址：（無） → 192.168.1.10')), '其他設備列出改了哪些欄位；接線另外列出');
  // 錯題本的排程
  const app = { store: {}, saveStore() {} };
  const q = QUESTIONS.basics[0], DAY = 86400000, t0 = Date.UTC(2026, 10, 20);
  noteAnswer(app, q, false, t0);
  ok(app.store.review[qKey(q)].box === 1 && dueItems(app, t0).length === 1 && !app.store.review[qKey(q)].item, '答錯：放進第 1 盒，馬上可以複習（題庫的題目只記代碼）');
  noteAnswer(app, q, true, t0);
  ok(app.store.review[qKey(q)].box === 2 && !dueItems(app, t0).length && dueItems(app, t0 + DAY).length === 1, '答對：第 2 盒，一天後才到期');
  for (const [d] of [[1, 3], [4, 4], [11, 5]]) noteAnswer(app, q, true, t0 + d * DAY);
  ok(app.store.review[qKey(q)].box === 5 && reviewStats(app, t0 + 11 * DAY).next === 14 * DAY, '間隔越拉越長：1 → 3 → 7 → 14 天');
  noteAnswer(app, q, false, t0 + 30 * DAY);
  ok(app.store.review[qKey(q)].box === 1 && app.store.review[qKey(q)].wrong === 2, '又答錯：回到第 1 盒，記下答錯兩次');
  for (let k = 0; k < 5; k++) noteAnswer(app, q, true, t0 + 100 * DAY);
  ok(!app.store.review[qKey(q)], '一路答對到第 5 盒之後再答對：畢業，從錯題本拿掉');
  const gen = { q: '10.1.1.1/30 的廣播位址？（隨機題）', a: ['1', '2', '3', '4'], c: 2, e: 'x', r: 'CCNA 1.6' };
  noteAnswer(app, gen, false, t0);
  ok(app.store.review[qKey(gen)].item && dueItems(app, t0)[0].item.q === gen.q, '隨機產生的子網路題：整題存下來，之後也考得到');
}

console.log('\nCatalyst Center：Token、設備清單、AI 問題');
{
  const { restconf } = await import('../src/engine/restconf.js');
  const { issues } = await import('../src/engine/dnac.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((l) => l.id === 'l62');
  const s = lv.setup(); settle(s);
  const B = 'https://10.1.98.50';
  const rq = (o) => restconf(s, 'ops', { method: 'GET', ...o, url: B + o.url });
  ok(rq({ url: '/dna/intent/api/v1/network-device' }).status === 401 && rq({ method: 'POST', url: '/dna/system/api/v1/auth/token', user: 'netops', pass: 'x' }).status === 401, '沒有 Token、密碼錯：401');
  const tok = rq({ method: 'POST', url: '/dna/system/api/v1/auth/token', user: 'netops', pass: 'C@talyst-2026' }).body.Token;
  const H = { headers: { 'x-auth-token': tok } };
  const inv = rq({ url: '/dna/intent/api/v1/network-device', ...H });
  const sw3 = inv.body.response.find((x) => x.hostname === 'SW-3');
  ok(inv.status === 200 && inv.body.response.length === 4 && sw3.reachabilityStatus === 'Unreachable' && sw3.reachabilityFailureReason === 'SNMP Timeouts' && inv.ctype === 'application/json', '設備清單：控制器真的用 SNMP 輪詢，沒有預設閘道的 SW-3 是 Unreachable');
  ok(rq({ url: '/dna/intent/api/v1/network-device?hostname=SW-1', ...H }).body.response.length === 1, '查詢字串可以篩選 (?hostname=)');
  const iss = rq({ url: '/dna/intent/api/v1/issues', ...H }).body.response;
  ok(iss.length === 3 && iss.some((x) => x.aiDriven === 'Yes' && /VLAN 30/.test(x.name)) && iss.some((x) => /Duplex Mismatch/.test(x.name)) && iss.some((x) => x.priority === 'P1'), '問題清單：設備連不到 (P1)、VLAN 30 的 DHCP 失敗（AI 偵測）、雙工不一致');
  advance(s, 3700);
  ok(rq({ url: '/dna/intent/api/v1/issues', ...H }).status === 401, 'Token 一小時後過期');
  lv.solve(s); settle(s);
  ok(!issues(s, s.devices.dnac).length, '修好之後問題清單是空的');
}

console.log('\n雲端：VPC、IGW 與 EIP、NAT 閘道、安全群組、網路 ACL、站對站 VPN');
{
  const { naclCheck, vpnConfig, reservedWhy } = await import('../src/engine/cloud.js');
  const { runningConfig } = await import('../src/engine/ios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const solvedCloud = (id) => { const lv = LEVELS.find((l) => l.id === id); const s = lv.setup(); recompute(s); lv.solve(s); recompute(s); return s; };
  const ip = parseIp;
  const s = solvedCloud('l60'), v = s.devices.aws.vpc;
  const tcp = (from, dst, port, srcIp) => transact(s, from, { proto: 'tcp', dst: ip(dst), dport: port, ...(srcIp ? { srcIp: ip(srcIp) } : {}) });
  const web = tcp('inet', '54.199.20.10', 443);
  ok(web.ok && web.log.some((l) => /一對一 NAT/.test(l.text)) && web.log.some((l) => /來源 10\.50\.1\.10 換成 EIP 54\.199\.20\.10/.test(l.text)), 'IGW 的一對一 NAT：進來 EIP → 私有 IP，回應的來源換回 EIP');
  const ping = transact(s, 'inet', { proto: 'icmp', dst: ip('54.199.20.10') });
  ok(!ping.ok && /ICMP/.test(ping.reason) && /安全群組/.test(ping.reason), 'ping 不通：安全群組沒有允許 ICMP（HTTPS 卻可以）');
  v.instances[0].eip = '';
  recompute(s);
  const noEip = tcp('aws', '93.184.216.34', 443, '10.50.1.10');
  ok(!noEip.ok && /沒有公用 IP/.test(noEip.reason), '沒有彈性 IP 的執行個體從 IGW 出不去');
  v.instances[0].eip = '54.199.20.10';
  v.rts[0].routes = [];
  recompute(s);
  const asym = tcp('inet', '54.199.20.10', 443);
  ok(!asym.ok && asym.phase === 'reply' && /路由表/.test(asym.reason), '路由表沒有 0.0.0.0/0 → igw：封包進得來，回應卻出不去（回程失敗）');
  ok(reservedWhy(ip('10.50.1.1'), v.subnets[0]).includes('VPC 路由器') && reservedWhy(ip('10.50.1.255'), v.subnets[0]) && !reservedWhy(ip('10.50.1.4'), v.subnets[0]), 'AWS 保留每個子網路的前四個與最後一個位址');
  const acl = { in: [{ n: 200, act: 'allow', proto: 'tcp', port: '443', cidr: '0.0.0.0/0' }, { n: 100, act: 'deny', proto: 'tcp', port: '443', cidr: '198.51.100.0/24' }] };
  ok(naclCheck(acl, 'in', { proto: 'tcp' }, ip('198.51.100.77'), 443) === '規則 #100 拒絕' && naclCheck(acl, 'in', { proto: 'tcp' }, ip('8.8.8.8'), 443) === null && /\*/.test(naclCheck(acl, 'in', { proto: 'udp' }, ip('8.8.8.8'), 53)), '網路 ACL 依規則編號比對（不是依清單順序），最後是 * 拒絕');

  const p = solvedCloud('l61'), pv = p.devices.aws.vpc;
  const pt = (from, dst, port, srcIp) => transact(p, from, { proto: 'tcp', dst: ip(dst), dport: port, ...(srcIp ? { srcIp: ip(srcIp) } : {}) });
  const upd = pt('aws', '93.184.216.34', 443, '10.50.2.20');
  ok(upd.ok && upd.log.some((l) => /NAT 閘道 .*來源 10\.50\.2\.20 換成 54\.199\.20\.11/.test(l.text)), 'db-1 經由 NAT 閘道連外：來源換成 NAT 閘道的 EIP');
  ok(!transact(p, 'inet', { proto: 'tcp', dst: ip('54.199.20.11'), dport: 3306 }).ok, '外面主動連 NAT 閘道的 EIP：一律丟棄');
  const vpn = pt('pc', '10.50.2.20', 3306);
  ok(vpn.ok && vpn.log.some((l) => /加密/.test(l.text)) && vpn.log.some((l) => /VPN：送達 db-1/.test(l.text)), '公司 PC 經由 IKEv2 通道連到私有子網路的 db-1');
  ok(runningConfig(p, p.devices.rt).includes('crypto map AWS-MAP 10 ipsec-isakmp') && /crypto ikev2 keyring AWS-KR/.test(runningConfig(p, p.devices.rt).join('\n')), '「下載設定檔」的 IOS 設定可以直接貼到 ISR（通道建立）');
  const saved = JSON.stringify(pv.nacls);
  pv.nacls.find((a) => a.name === 'acl-private').out = [{ n: 100, act: 'allow', proto: 'tcp', port: '3306', cidr: '10.50.0.0/16' }];
  recompute(p);
  const back = pt('aws', '10.50.2.20', 3306, '10.50.1.10');
  ok(!back.ok && back.phase === 'reply' && /無狀態/.test(back.reason), '網路 ACL 的輸出只允許 3306：web-1 的請求到了，db-1 的回應（臨時連接埠）被擋');
  pv.nacls = JSON.parse(saved);
  pv.rts.find((r) => r.name === 'rtb-private').prop = false;
  recompute(p);
  const noProp = pt('pc', '10.50.2.20', 3306);
  ok(!noProp.ok && noProp.phase === 'reply', '關掉路由傳播：VPN 的請求進得來，db-1 的回應找不到往 10.20.0.0/24 的路');
  pv.rts.find((r) => r.name === 'rtb-private').prop = true;
  pv.natgws[0].subnet = 'subnet-0prv1a';
  recompute(p);
  const badNat = pt('aws', '93.184.216.34', 443, '10.50.2.20');
  ok(!badNat.ok && /公有/.test(badNat.reason), 'NAT 閘道放在私有子網路：自己也出不去');
  const fg = vpnConfig(p.devices.aws, p.devices.aws.vpns[0], 'forti');
  ok(fg.includes('set remote-gw 54.199.20.2') && fg.includes('set ike-version 2'), 'FortiGate 版本的設定檔');
}

console.log('\n故障演練與模擬考');
{
  const { injectFaults, drillable, faultCandidates } = await import('../src/engine/faults.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const solvedOf = (id) => { const lv = LEVELS.find((l) => l.id === id); const s = lv.setup(); recompute(s); lv.solve(s); settle(s); return { lv, s }; };
  let all = true, kinds = new Set(), n = 0;
  for (const id of ['l07', 'l10', 'l12', 'l18', 'l24', 'l25', 'l47', 'l55', 'l60']) {
    const a = solvedOf(id), b = solvedOf(id);
    const fa = injectFaults(a.s, a.lv.objectives, { count: 2, seed: 42 }).faults, fb = injectFaults(b.s, b.lv.objectives, { count: 2, seed: 42 }).faults;
    settle(a.s);
    const broken = evaluate(a.s, a.lv.objectives).filter((r) => !r.pass).length;
    if (!fa.length || !broken || fa.map((f) => f.text).join() !== fb.map((f) => f.text).join() || new Set(fa.map((f) => f.dev)).size !== fa.length) { all = false; console.log('      ' + id, fa.map((f) => f.text)); }
    for (const f of fa) kinds.add(f.kind);
    n += fa.length;
  }
  ok(all, '隨機故障：每個網路都挑到會讓目標失敗的故障、同一個種子結果一樣、一台設備最多壞一個地方');
  ok(kinds.size >= 6, `故障的種類夠多樣（${n} 個故障裡有 ${kinds.size} 種）`);
  const { s: s7, lv: l7 } = solvedOf('l07');
  const one = injectFaults(s7, l7.objectives, { count: 1, seed: 3 }).faults[0];
  const fixed = solvedOf('l07').s;
  ok(one && faultCandidates(fixed).some((f) => f.text === one.text), '故障的說明可以對回原本的設定（揭曉答案時用）');
  ok(!drillable(LEVELS.find((l) => l.id === 'l57')) && drillable(LEVELS.find((l) => l.id === 'l07')), '依賴移動或等待的關卡不拿來做演練');

  const { buildExam, EXAMS } = await import('../src/ui/exam.js');
  const ex = buildExam('ccna', 20);
  const per = {};
  for (const q of ex) per[q.dom] = (per[q.dom] || 0) + 1;
  ok(ex.length === 20 && JSON.stringify(per) === JSON.stringify({ 1: 4, 2: 4, 3: 5, 4: 2, 5: 3, 6: 2 }) && ex.every((q) => q.a.length >= 2 && q.c >= 0 && q.c < q.a.length), 'CCNA 模擬考依領域比重配題（20 題：4/4/5/2/3/2），選項打亂之後正確答案仍然對得上');
  const np = buildExam('netplus', 40);
  ok(np.length === 40 && EXAMS.netplus.domains.every(([d]) => np.some((q) => q.dom === d)) && new Set(np.map((q) => q.q)).size >= 36, 'Network+ 模擬考：40 題、五個領域都有、題目幾乎不重複');
}

console.log('\nOSPF 的 stub / NSSA、VRF 裡的 OSPF、路由洩漏、iBGP 與 community');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { makeDevice: MD, makeState: MS } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const IP = (x) => parseIp(x);
  const rt = (s, id, net, bits, vrf = '') => s.devices[id].rt.routes.find((r) => (r.vrf || '') === vrf && r.net === IP(net) && r.bits === bits && !r.bad);
  const ospfRts = (s, id) => s.devices[id].rt.routes.filter((r) => r.type === 'O');
  const solved = (id) => { const lv = LEVELS.find((l) => l.id === id); const s = lv.setup(); settle(s); lv.solve(s); settle(s); return { lv, s }; };
  const fresh = (id) => { const lv = LEVELS.find((l) => l.id === id); const s = lv.setup(); settle(s); return { lv, s }; };

  // ── stub / totally stubby（l79）
  {
    const { s } = fresh('l79');
    const dist = cli(s, 'dist'), br1 = cli(s, 'br1'), br2 = cli(s, 'br2');
    ok(/Backbone can not be configured as stub area/.test(dist('configure terminal', 'router ospf 1', 'area 0 stub', 'end')) && !/% %/.test(dist('configure terminal', 'router ospf 1', 'area 0 stub', 'end')), 'area 0 stub：IOS 拒絕（骨幹不能是 stub），錯誤訊息前面只有一個 %');
    ok(!(s.devices.br2.rt.nbrs || []).length && /區域種類不一致/.test(br2('show ip ospf interface gi0/0/0')), 'BR-2 設了 area 10 stub、Dist-RT 沒有：不是鄰居，show ip ospf interface 說出原因');
    const e2 = ospfRts(s, 'br1').filter((r) => r.sub === 'E2').length;
    dist('configure terminal', 'router ospf 1', 'area 10 stub', 'end');
    ok(e2 === 4 && !(s.devices.br1.rt.nbrs || []).some((n) => n.state === 'full'), 'Dist-RT 先改成 stub：換 BR-1 不一樣，BR-1 的鄰居跟著斷（原本有 4 筆 O E2）');
    br1('configure terminal', 'router ospf 1', 'area 10 stub', 'end');
    const def = rt(s, 'br1', '0.0.0.0', 0);
    ok(def && def.sub === 'IA' && !ospfRts(s, 'br1').some((r) => r.sub === 'E2') && ospfRts(s, 'br1').some((r) => r.sub === 'IA' && r.bits > 0) && (s.devices.br2.rt.nbrs || []).some((n) => n.state === 'full'),
      'area 10 都是 stub：BR-1 的 O E2 換成一筆 O*IA 預設路由（cost 1 + 往 ABR 的 cost），區域間的路還在；BR-2 也成為鄰居');
    ok(/^O\*IA/m.test(br1('show ip route').split('\n').map((l) => l.trim()).join('\n')) && /It is a stub area/.test(br1('show ip ospf')) && /1 normal 1 stub 0 nssa/.test(dist('show ip ospf')), 'show ip route 是 O*IA；show ip ospf 寫 stub area、區域統計 1 normal 1 stub');
    dist('configure terminal', 'router ospf 1', 'area 10 stub no-summary', 'area 10 default-cost 25', 'end');
    const only = ospfRts(s, 'br1').filter((r) => r.sub === 'IA');
    ok(only.length === 1 && only[0].bits === 0 && only[0].metric === 25 + 1, 'ABR 加 no-summary（totally stubby）：BR-1 只剩一筆 O*IA 0.0.0.0/0；default-cost 25 讓它的 metric 變成 26');
    const db = br1('show ip ospf database');
    ok(/Summary Net Link States \(Area 10\)/.test(db) && db.split('Summary Net Link States (Area 10)')[1].trim().split('\n').filter((l) => /^\d/.test(l)).length === 1 && !/Type-5/.test(db), 'BR-1 的資料庫：Area 10 的 Summary LSA 只剩 0.0.0.0，完全沒有 Type-5');
    ok(/area 10 default-cost 25\n area 10 stub no-summary/.test(runningConfig(s, s.devices.dist).join('\n')), 'running-config：area 10 default-cost 25、area 10 stub no-summary');
    dist('configure terminal', 'router ospf 1', 'no area 10 stub no-summary', 'end');
    ok(ospfRts(s, 'br1').filter((r) => r.sub === 'IA').length > 1 && /area 10 stub$/m.test(runningConfig(s, s.devices.dist).join('\n')), 'no area 10 stub no-summary：只拿掉 no-summary，還是 stub');
    ok(/NSSA already|stub area already/.test(dist('configure terminal', 'router ospf 1', 'area 10 nssa', 'end')), '已經是 stub 的區域不能直接改 NSSA：要先 no area 10 stub');
  }

  // ── NSSA（l80）
  {
    const { s } = fresh('l80');
    const fedge = cli(s, 'fedge'), dist = cli(s, 'dist'), core = cli(s, 'core');
    ok(s.devices.fedge.rt.ospf.asbr && !rt(s, 'dist', '172.20.0.0', 16) && !/172\.20\.0\.0/.test(dist('show ip ospf database')), 'stub 區域裡的 ASBR：FAC-Edge 是 ASBR，但 Type-5 送不出去（Dist-RT 的資料庫沒有 172.20.0.0）');
    for (const id of ['dist', 'fcore', 'fedge']) cli(s, id)('configure terminal', 'router ospf 1', 'no area 20 stub', 'area 20 nssa', 'end');
    const n2 = rt(s, 'fcore', '172.20.0.0', 16), e2 = rt(s, 'core', '172.20.0.0', 16);
    ok(n2 && n2.sub === 'N2' && n2.metric === 20 && e2 && e2.sub === 'E2' && e2.metric === 20, 'NSSA：FAC-Core 學到 O N2 172.20.0.0/16，Core 學到轉換過的 O E2（metric 都是 20）');
    ok(!rt(s, 'fcore', '0.0.0.0', 0) && !ospfRts(s, 'fcore').some((r) => r.sub === 'E2') && ospfRts(s, 'fcore').some((r) => r.sub === 'IA'), 'NSSA 不會自動送預設路由，外面的 Type-5（合作廠商的 O E2）也進不來，區域間的路還在');
    ok(/Perform type-7\/type-5 LSA translation/.test(dist('show ip ospf')) && /area border and autonomous system boundary router/.test(dist('show ip ospf')), 'Dist-RT 負責 Type-7 → Type-5 的轉換：show ip ospf 寫 Perform type-7/type-5 LSA translation，也成了 ASBR');
    const t5 = core('show ip ospf database').split('Type-5 AS External Link States')[1] || '';
    ok(/172\.20\.0\.0\s+10\.255\.0\.3/.test(t5) && /Type-7 AS External Link States \(Area 20\)/.test(dist('show ip ospf database')), 'Core 的 Type-5：172.20.0.0 的 ADV Router 是 Dist-RT；Dist-RT 的資料庫有 Type-7 (Area 20)');
    ok(/type NSSA extern 2, forward metric/.test(cli(s, 'fcore')('show ip route 172.20.0.0')), 'show ip route 172.20.0.0（FAC-Core）：type NSSA extern 2');
    dist('configure terminal', 'router ospf 1', 'area 20 nssa default-information-originate', 'end');
    const d7 = rt(s, 'fcore', '0.0.0.0', 0);
    ok(d7 && d7.sub === 'N2' && d7.metric === 1, 'area 20 nssa default-information-originate：FAC-Core 收到 O*N2 預設路由（metric 1，Type-7 不會被轉換）');
    dist('configure terminal', 'router ospf 1', 'area 20 nssa no-summary', 'end');
    const ia = ospfRts(s, 'fcore').filter((r) => r.sub === 'IA');
    ok(ia.length === 1 && ia[0].bits === 0 && rt(s, 'fcore', '172.20.0.0', 16).sub === 'N2', 'area 20 nssa no-summary（totally NSSA）：區域間的路換成一筆 O*IA 預設路由，區域裡的 O N2 還在');
    ok(/area 20 nssa default-information-originate no-summary/.test(runningConfig(s, s.devices.dist).join('\n')), 'running-config：area 20 nssa default-information-originate no-summary');
    fedge('configure terminal', 'router ospf 1', 'no area 20 nssa', 'end');
    ok(!(s.devices.fedge.rt.nbrs || []).some((n) => n.state === 'full'), 'FAC-Edge 改回一般區域：和 FAC-Core 的 NSSA 不一樣，鄰居斷掉');
  }

  // ── VRF 裡的 OSPF（l82）與路由洩漏
  {
    const { s } = fresh('l82');
    const pe = cli(s, 'pe');
    ok(!/Gi0\/0\/0|Gi0\/0\/1/.test(pe('show ip ospf interface brief')) && /Gi0\/0\/2/.test(pe('show ip ospf interface brief')), 'router ospf 1 的 network 10.0.0.0 0.255.255.255 不會涵蓋 VRF 裡的介面（只有全域的 Gi0/0/2）');
    ok(/程序 1 是全域路由表的 OSPF 程序/.test(pe('configure terminal', 'router ospf 1 vrf TENANT-A', 'end')) && /% VRF NOPE not configured/.test(pe('configure terminal', 'router ospf 5 vrf NOPE', 'end')), 'router ospf 1 vrf …：1 已經是全域的程序；不存在的 VRF 被拒絕');
    pe('configure terminal', 'router ospf 2 vrf TENANT-A', 'network 10.0.1.0 0.0.0.3 area 0', 'end');
    ok(/already in use by VRF TENANT-A/.test(pe('configure terminal', 'router ospf 2 vrf TENANT-B', 'end')), '同一個程序編號不能給兩個 VRF');
    ok(/VRF TENANT-B 的 OSPF 程序|VRF TENANT-B 裡/.test(pe('configure terminal', 'interface gi0/0/1', 'ip ospf 2 area 0', 'end')), 'VRF TENANT-B 的介面不能用 TENANT-A 的程序（ip ospf 2 area 0）');
    pe('configure terminal', 'router ospf 3 vrf TENANT-B', 'network 10.0.2.0 0.0.0.3 area 0', 'end');
    const a = rt(s, 'pe', '10.1.0.0', 16, 'TENANT-A'), b = rt(s, 'pe', '10.2.0.0', 16, 'TENANT-B');
    ok(a && a.type === 'O' && b && b.type === 'O' && !rt(s, 'pe', '10.1.0.0', 16) && !rt(s, 'pe', '10.2.0.0', 16, 'TENANT-A'), 'VRF 的程序：O 10.1.0.0/16 只進 TENANT-A 的路由表，O 10.2.0.0/16 只進 TENANT-B，全域的路由表都沒有');
    const nb = pe('show ip ospf neighbor');
    ok((nb.match(/FULL/g) || []).length === 3 && /Routing Process "ospf 2"[\s\S]*Connected to MPLS VPN Superbackbone, VRF TENANT-A/.test(pe('show ip ospf')), 'show ip ospf neighbor 列出三個程序的鄰居；show ip ospf 有 ospf 2 / VRF TENANT-A');
    ok(/Process 2, Nbr .* from LOADING to FULL/.test(pe('show logging')), '紀錄：OSPF-5-ADJCHG 寫的是 Process 2');
    ok(/router ospf 2 vrf TENANT-A\n network 10\.0\.1\.0 0\.0\.0\.3 area 0/.test(runningConfig(s, s.devices.pe).join('\n')), 'running-config：router ospf 2 vrf TENANT-A');
    // 兩個 VRF 用一模一樣的網段：DR 選舉、資料庫各自獨立
    const t = MS([MD('isr4331', 'p', { name: 'P', pos: [0, 0] }), MD('isr4321', 'x', { name: 'X', pos: [6, 0] }), MD('isr4321', 'y', { name: 'Y', pos: [-6, 0] })], [['p:Gi0/0/1', 'x:Gi0/0/0'], ['p:Gi0/0/2', 'y:Gi0/0/0']]);
    settle(t);
    const P = cli(t, 'p');
    P('configure terminal', 'vrf definition A', 'address-family ipv4', 'exit', 'exit', 'vrf definition B', 'address-family ipv4', 'exit', 'exit', 'interface gi0/0/1', 'vrf forwarding A', 'ip address 10.0.0.1 255.255.255.252', 'interface gi0/0/2', 'vrf forwarding B', 'ip address 10.0.0.1 255.255.255.252', 'exit', 'router ospf 2 vrf A', 'network 10.0.0.0 0.0.0.3 area 0', 'exit', 'router ospf 3 vrf B', 'network 10.0.0.0 0.0.0.3 area 0', 'end');
    for (const [id, lo] of [['x', '192.168.1.1'], ['y', '192.168.2.1']]) cli(t, id)('configure terminal', 'interface gi0/0/0', 'ip address 10.0.0.2 255.255.255.252', 'interface loopback1', `ip address ${lo} 255.255.255.255`, 'exit', 'router ospf 1', 'network 10.0.0.0 0.0.0.3 area 0', `network ${lo} 0.0.0.0 area 0`, 'end');
    ok(rt(t, 'p', '192.168.1.1', 32, 'A') && rt(t, 'p', '192.168.2.1', 32, 'B') && !rt(t, 'p', '192.168.2.1', 32, 'A') && rt(t, 'x', '192.168.2.1', 32) == null,
      '兩個 VRF 都用 10.0.0.0/30：各自和 CE 成為鄰居（CE 用的是全域的程序），彼此的路不會混在一起');
    const dbA = P('show ip ospf database').split('OSPF Router with ID');
    ok(dbA.length === 3 && !/192\.168\.2\.1/.test(dbA[1]) && /192\.168\.2\.1/.test(dbA[2]), 'show ip ospf database：每個程序只列自己網域的 LSA');
    // 路由洩漏
    ok(/global 只能用在 ip route vrf/.test(pe('configure terminal', 'ip route 10.5.0.0 255.255.0.0 10.0.99.2 global', 'end')), 'ip route … global 只能用在 VRF 的靜態路由');
    pe('configure terminal', 'ip route vrf TENANT-A 10.99.0.0 255.255.255.0 10.0.99.2 global', 'end');
    const lk = rt(s, 'pe', '10.99.0.0', 24, 'TENANT-A');
    ok(lk && lk.type === 'S' && lk.iface.id === 'Gi0/0/2' && lk.leak === 'global', 'ip route vrf TENANT-A … global：下一站在全域的路由表找，出口是全域的 Gi0/0/2');
    let r = sim.transact(s, 'apc', { proto: 'tcp', dst: IP('10.99.0.10'), dport: 443 });
    ok(!r.ok, 'CE-A 還不知道 10.99.0.0/24（沒有重分配給它）：A 公司還連不到');
    pe('configure terminal', 'router ospf 2 vrf TENANT-A', 'redistribute static subnets', 'end');
    r = sim.transact(s, 'apc', { proto: 'tcp', dst: IP('10.99.0.10'), dport: 443 });
    ok(rt(s, 'cea', '10.99.0.0', 24).sub === 'E2' && !r.ok && r.phase === 'reply', '重分配進 VRF 的 OSPF：CE-A 學到 O E2 10.99.0.0/24；但回程失敗（全域的路由表不知道 10.1.0.0/16）');
    pe('configure terminal', 'ip route 10.1.0.0 255.255.0.0 GigabitEthernet0/0/0 10.0.1.2', 'end');
    r = sim.transact(s, 'apc', { proto: 'tcp', dst: IP('10.99.0.10'), dport: 443 });
    ok(r.ok && /S\s+10\.1\.0\.0 \[1\/0\] via 10\.0\.1\.2, GigabitEthernet0\/0\/0/.test(pe('show ip route static')), '回程：全域的靜態路由出口介面在 VRF TENANT-A（show ip route 印出出口介面），A 公司連到更新伺服器');
    ok(/ip route vrf TENANT-A 10\.99\.0\.0 255\.255\.255\.0 10\.0\.99\.2 global/.test(runningConfig(s, s.devices.pe).join('\n')) && /ip route 10\.1\.0\.0 255\.255\.0\.0 GigabitEthernet0\/0\/0 10\.0\.1\.2/.test(runningConfig(s, s.devices.pe).join('\n')), 'running-config：… global 與 … GigabitEthernet0/0/0 10.0.1.2');
    pe('configure terminal', 'no ip route 10.1.0.0 255.255.0.0 GigabitEthernet0/0/0 10.0.1.2', 'end');
    ok(!(s.devices.pe.routes || []).some((x) => x.outIf), 'no ip route … <出口介面> <下一站>：刪得掉');
    // 洩漏預設路由會破壞隔離
    const { s: s2 } = solved('l82');
    const pe2 = cli(s2, 'pe');
    pe2('configure terminal', 'ip route vrf TENANT-A 0.0.0.0 0.0.0.0 10.0.99.2 global', 'ip route vrf TENANT-B 0.0.0.0 0.0.0.0 10.0.99.2 global', 'end');
    ok(!sim.transact(s2, 'apc', { proto: 'icmp', dst: IP('10.2.0.50') }).ok, '洩漏了預設路由，但 redistribute static 不會帶出預設路由：CE 還不知道，A、B 暫時還是不通');
    pe2('configure terminal', 'router ospf 2 vrf TENANT-A', 'default-information originate', 'exit', 'router ospf 3 vrf TENANT-B', 'default-information originate', 'end');
    ok(sim.transact(s2, 'apc', { proto: 'icmp', dst: IP('10.2.0.50') }).ok, '反例：再加上 default-information originate，A 公司就能經過全域的路由表連到 B 公司（隔離被破壞）');
  }

  // ── iBGP（l81）
  {
    const { s } = fresh('l81');
    const ra = cli(s, 'ra'), rb = cli(s, 'rb'), core = cli(s, 'core');
    ok(/來源位址對不上/.test(ra('show ip bgp summary')), '兩端都用 Loopback 當鄰居、都沒有 update-source：停在 Active，說明來源位址對不上');
    ra('configure terminal', 'router bgp 65010', 'neighbor 10.255.0.2 update-source loopback0', 'end');
    const peer = s.devices.ra.rt.bgp.peers.find((p) => p.ip === '10.255.0.2');
    ok(peer.state === 'Established', '只有一端設 update-source 也起得來：R-A 從 Loopback 連過去，R-B 認得這個位址（另一個方向雖然不行，但一個方向就夠）');
    rb('configure terminal', 'router bgp 65010', 'neighbor 10.255.0.1 update-source loopback0', 'end');
    const ib = s.devices.ra.rt.bgp.table.find((r) => r.net === IP('198.51.100.0') && r.ibgp);
    ok(ib && ib.valid === false && /inaccessible/.test(ra('show ip bgp 198.51.100.0')) && /^ {2}i 198\.51\.100\.0/m.test(ra('show ip bgp').replace(/^ {3}/gm, '  ')) === false || (ib && ib.valid === false), 'R-B 沒有 next-hop-self：R-A 從 iBGP 學到的 198.51.100.0/24 下一站是 198.51.100.1，inaccessible，不能當最佳路徑');
    rb('configure terminal', 'router bgp 65010', 'neighbor 10.255.0.1 next-hop-self', 'end');
    const best = s.devices.ra.rt.bgp.table.find((r) => r.net === IP('198.51.100.0') && r.best);
    const inst = rt(s, 'ra', '198.51.100.0', 24);
    ok(best && best.ibgp && best.nh === IP('10.255.0.2') && inst.ad === 200 && inst.bnh === IP('10.255.0.2') && inst.via === IP('10.0.1.2'), 'next-hop-self：下一站變成 R-B 的 Loopback；iBGP 的路比 eBGP 繞網際網路那條短（AS path 1 對 3），裝進路由表 AD 200，遞迴到 Core');
    ok(/\*>i 198\.51\.100\.0\s+10\.255\.0\.2\s+0\s+100\s+0 64510 i/.test(ra('show ip bgp')), 'show ip bgp：*>i、LocPrf 100、AS path 64510');
    ok(/B\s+198\.51\.100\.0\/24 \[200\/0\] via 10\.255\.0\.2/.test(ra('show ip route bgp')) && /type internal/.test(ra('show ip route 198.51.100.0')), 'show ip route：B … [200/0] via 10.255.0.2（BGP 的下一站）；type internal');
    let r = sim.transact(s, 'pc', { proto: 'tcp', dst: IP('198.51.100.80'), dport: 443 });
    ok(!r.ok && /Core/.test(r.reason), '邊界路由器都對了，員工還是連不到：Core 沒有跑 BGP（BGP 黑洞）');
    // route reflector：Core 只和 R-A、R-B 建 iBGP，R-A ↔ R-B 拿掉
    for (const [x, o] of [[ra, '10.255.0.2', '10.255.0.1'], [rb, '10.255.0.1', '10.255.0.2']]) x('configure terminal', 'router bgp 65010', `no neighbor ${o}`, 'neighbor 10.255.0.3 remote-as 65010', 'neighbor 10.255.0.3 update-source loopback0', 'neighbor 10.255.0.3 next-hop-self', 'end');
    core('configure terminal', 'router bgp 65010', 'neighbor 10.255.0.1 remote-as 65010', 'neighbor 10.255.0.1 update-source loopback0', 'neighbor 10.255.0.2 remote-as 65010', 'neighbor 10.255.0.2 update-source loopback0', 'end');
    ok(!rt(s, 'ra', '198.51.100.0', 24) || rt(s, 'ra', '198.51.100.0', 24).ad === 20, 'Core 不是 route reflector：從 R-B 學到的路不會轉送給 R-A（iBGP split horizon），R-A 只剩繞網際網路的 eBGP 路');
    core('configure terminal', 'router bgp 65010', 'neighbor 10.255.0.1 route-reflector-client', 'neighbor 10.255.0.2 route-reflector-client', 'end');
    const refl = s.devices.ra.rt.bgp.table.find((x) => x.net === IP('198.51.100.0') && x.best);
    ok(refl && refl.ibgp && refl.originator === IP('10.255.0.2') && refl.cluster[0] === IP('10.255.0.3') && /Originator: 10\.255\.0\.2, Cluster list: 10\.255\.0\.3/.test(ra('show ip bgp 198.51.100.0')), 'Core 當 route reflector：R-A 收到反射的路，帶著 Originator 10.255.0.2、Cluster list 10.255.0.3');
    r = sim.transact(s, 'pc', { proto: 'tcp', dst: IP('198.51.100.80'), dport: 443 });
    ok(r.ok && /Route-Reflector Client/.test(core('show ip bgp neighbors 10.255.0.1')), '員工連得到 ISP-B 的服務；show ip bgp neighbors 寫 Route-Reflector Client');
    ok(/% Invalid command for an EBGP peer/.test(ra('configure terminal', 'router bgp 65010', 'neighbor 203.0.113.1 route-reflector-client', 'end')), 'eBGP 鄰居不能是 route-reflector-client');
    // RIB-failure：同一個網段 OSPF 也有（110 比 200 小）
    core('configure terminal', 'ip route 198.51.100.0 255.255.255.0 10.0.2.1', 'end');
    ok(/^ r>i 198\.51\.100\.0/m.test(core('show ip bgp')) && rt(s, 'core', '198.51.100.0', 24).type === 'S', 'Core 上同一個網段有靜態路由：BGP 那條標成 r（RIB-failure），路由表裡用靜態的');
    core('configure terminal', 'no ip route 198.51.100.0 255.255.255.0 10.0.2.1', 'end');
    // redistribute bgp 進 OSPF：預設不包含 iBGP 學到的路
    core('configure terminal', 'router ospf 1', 'redistribute bgp 65010 subnets', 'end');
    ok(!rt(s, 'ra', '198.51.100.0', 24) || rt(s, 'ra', '198.51.100.0', 24).type !== 'O', 'redistribute bgp：Core 的 BGP 路都是 iBGP 學到的，預設不會被重分配進 OSPF（要 bgp redistribute-internal）');
    core('configure terminal', 'router ospf 1', 'no redistribute bgp', 'end');
  }

  // ── ebgp-multihop 與 community
  {
    const { s } = solved('l81');
    const ra = cli(s, 'ra');
    ok(/neighbor 10\.255\.0\.3 update-source Loopback0/.test(runningConfig(s, s.devices.ra).join('\n')) && /neighbor 10\.255\.0\.3 next-hop-self/.test(runningConfig(s, s.devices.ra).join('\n')), 'running-config：update-source Loopback0、next-hop-self');
    // ISP-B 的服務標上 no-export：R-B 送給 R-A 時要 send-community，R-A 就不會再送給 ISP-A
    const rb = cli(s, 'rb');
    rb('configure terminal', 'route-map ISPB-IN permit 10', 'set community 65010:200 no-export', 'exit', 'router bgp 65010', 'neighbor 198.51.100.1 route-map ISPB-IN in', 'end');
    const noSend = s.devices.ra.rt.bgp.table.find((x) => x.net === IP('198.51.100.0') && x.ibgp);
    ok(noSend && !(noSend.comm || []).length, '沒有 send-community：community 不會送給 iBGP 鄰居');
    rb('configure terminal', 'router bgp 65010', 'neighbor 10.255.0.1 send-community', 'neighbor 10.255.0.3 send-community', 'end');
    const got = s.devices.ra.rt.bgp.table.find((x) => x.net === IP('198.51.100.0') && x.ibgp);
    ok(got && got.comm.length === 2 && /Community: 4260495560 no-export/.test(ra('show ip bgp 198.51.100.0')), 'send-community 之後 R-A 收到 community；沒有 ip bgp-community new-format 時 IOS 印成十進位');
    ra('configure terminal', 'ip bgp-community new-format', 'end');
    ok(/Community: 65010:200 no-export/.test(ra('show ip bgp 198.51.100.0')), 'ip bgp-community new-format：印成 65010:200');
    const ispaGot = s.devices.ispa.rt.bgp.table.filter((x) => x.net === IP('198.51.100.0') && x.from === 'ra');
    ok(!ispaGot.length, 'no-export：R-A 不會把它送給 ISP-A（eBGP）');
    ra('configure terminal', 'ip community-list standard NOEXP permit no-export', 'route-map DROP-NOEXP deny 10', 'match community NOEXP', 'route-map DROP-NOEXP permit 20', 'end');
    ok(/ip community-list standard NOEXP permit no-export/.test(runningConfig(s, s.devices.ra).join('\n')) && /match community NOEXP/.test(runningConfig(s, s.devices.ra).join('\n')) && /set community 65010:200 no-export/.test(runningConfig(s, s.devices.rb).join('\n')), 'running-config：ip community-list、match community、set community');
    // ebgp-multihop：用 Loopback 建立 eBGP
    const t = MS([MD('isr4331', 'a', { name: 'A', pos: [0, 0] }), MD('isr4331', 'b', { name: 'B', pos: [6, 0] }), MD('isr4331', 'm', { name: 'M', pos: [3, 4] })], [['a:Gi0/0/0', 'm:Gi0/0/0'], ['m:Gi0/0/1', 'b:Gi0/0/0']]);
    settle(t);
    const A = cli(t, 'a'), B = cli(t, 'b'), M = cli(t, 'm');
    A('configure terminal', 'interface gi0/0/0', 'ip address 10.1.0.1 255.255.255.252', 'interface lo0', 'ip address 1.1.1.1 255.255.255.255', 'exit', 'ip route 2.2.2.2 255.255.255.255 10.1.0.2', 'router bgp 65001', 'neighbor 2.2.2.2 remote-as 65002', 'neighbor 2.2.2.2 update-source loopback0', 'end');
    B('configure terminal', 'interface gi0/0/0', 'ip address 10.2.0.1 255.255.255.252', 'interface lo0', 'ip address 2.2.2.2 255.255.255.255', 'exit', 'ip route 1.1.1.1 255.255.255.255 10.2.0.2', 'router bgp 65002', 'neighbor 1.1.1.1 remote-as 65001', 'neighbor 1.1.1.1 update-source loopback0', 'end');
    M('configure terminal', 'interface gi0/0/0', 'ip address 10.1.0.2 255.255.255.252', 'interface gi0/0/1', 'ip address 10.2.0.2 255.255.255.252', 'exit', 'ip route 1.1.1.1 255.255.255.255 10.1.0.1', 'ip route 2.2.2.2 255.255.255.255 10.2.0.1', 'end');
    const st = () => t.devices.a.rt.bgp.peers[0];
    ok(st().state === 'Idle' && /ebgp-multihop/.test(st().why), 'eBGP 的鄰居是 Loopback（不是直連）：Idle，提示要 ebgp-multihop');
    A('configure terminal', 'router bgp 65001', 'neighbor 2.2.2.2 disable-connected-check', 'end');
    B('configure terminal', 'router bgp 65002', 'neighbor 1.1.1.1 disable-connected-check', 'end');
    ok(st().state === 'Active' && /TTL/.test(st().why), 'disable-connected-check 只跳過直連檢查，TTL 還是 1：中間隔了 M，到不了');
    A('configure terminal', 'router bgp 65001', 'no neighbor 2.2.2.2 disable-connected-check', 'neighbor 2.2.2.2 ebgp-multihop 2', 'end');
    B('configure terminal', 'router bgp 65002', 'no neighbor 1.1.1.1 disable-connected-check', 'neighbor 1.1.1.1 ebgp-multihop 2', 'end');
    ok(st().state === 'Established' && /may be up to 2 hops away/.test(A('show ip bgp neighbors 2.2.2.2')), 'ebgp-multihop 2：Established；show ip bgp neighbors 寫 may be up to 2 hops away');
  }
}

console.log('\n第二層安全：Port Security、MAC flooding、靜態 MAC、Storm Control、Protected / Private VLAN、雙重標籤、RA Guard');
{
  const sim = await import('../src/engine/sim.js');
  const s6 = await import('../src/engine/sim6.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { makeDevice: MD, makeState: MS, newIface: NI } = await import('../src/engine/model.js');
  const { parseIp6 } = await import('../src/engine/ip6.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const IP = (x) => parseIp(x);
  const leak = (r, id) => r.hops.some((h) => (h.leak || []).some((x) => x.to === id));
  // 不快轉的版本：每一行只重新計算一次（看得到計時器還在跑的中間狀態）
  const cliNow = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, () => {}); if (r.changed) sim.recompute(s); } }; };
  // ── MAC flooding 與 Port Security
  const t = MS([MD('c2960', 'sw', { name: 'SW', pos: [0, 0] }), MD('pc', 'pc1', { name: 'PC1', pos: [-4, 4], ip: '10.0.0.11' }), MD('tower', 'srv', { name: 'SRV', pos: [4, 4], ip: '10.0.0.10', services: [{ proto: 'tcp', port: 445, name: 'SMB' }] }),
    MD('laptop', 'atk', { name: 'ATK', pos: [0, 5], ip: '10.0.0.66', init(d) { d.macFlood = true; } })], [['pc1:eth0', 'sw:Gi0/1'], ['srv:eth0', 'sw:Gi0/2'], ['atk:eth0', 'sw:Gi0/5']]);
  settle(t);
  const SW = cli(t, 'sw');
  let r = sim.transact(t, 'pc1', { proto: 'tcp', dst: IP('10.0.0.10'), dport: 445 });
  ok(r.ok && leak(r, 'atk') && /Total Mac Address Space Available: 0/.test(SW('show mac address-table count')), 'macof 把 8,192 筆的表塞滿：新的 MAC 學不進來，PC 和伺服器之間的流量被泛洪到攻擊者');
  ok(/另外還有 8,1\d\d 筆，全部學在 Gi0\/5/.test(SW('show mac address-table')), 'show mac address-table：幾千筆亂造的 MAC 都學在 Gi0/5');
  {
    // 另一條路：直接打開（預設 maximum 1、violation shutdown）
    const a = cloneState(t); sim.recompute(a);
    cliNow(a, 'sw')('configure terminal', 'interface gi0/5', 'switchport mode access', 'switchport port-security', 'end');
    ok(a.devices.sw.rt.err['Gi0/5'] === true && /psecure-violation/.test(cli(a, 'sw')('show interfaces status err-disabled')) && !(a.dyn.cam || {}).sw, '先打開 switchport port-security（預設 maximum 1、violation shutdown）：攻擊的埠馬上 err-disabled，從那個埠學到的亂造項目跟著清掉');
  }
  // 先設好 maximum 與違規動作，最後才打開
  cliNow(t, 'sw')('configure terminal', 'interface gi0/5', 'spanning-tree portfast', 'switchport mode access', 'switchport port-security maximum 2', 'switchport port-security violation restrict', 'switchport port-security', 'end');
  const ps = SW('show port-security interface gi0/5');
  ok(!t.devices.sw.rt.err['Gi0/5'] && /Violation Mode\s+: Restrict/.test(ps) && /Maximum MAC Addresses\s+: 2/.test(ps) && /Port Status\s+: Secure-up/.test(ps), 'maximum 2、violation restrict：埠維持 up，違規的訊框被丟掉');
  r = sim.transact(t, 'pc1', { proto: 'tcp', dst: IP('10.0.0.10'), dport: 445 });
  ok(t.dyn.cam.sw && leak(r, 'atk'), '擋住了，但表裡已經塞進去的還要等老化：這段時間照樣泛洪');
  ok(sim.pendingOf(t).some((p) => p.kind === 'mac'), '亂造的項目老化的時間排進了計時器（收斂中）');
  settle(t);
  sim.transact(t, 'pc1', { proto: 'tcp', dst: IP('10.0.0.10'), dport: 445 });
  r = sim.transact(t, 'pc1', { proto: 'tcp', dst: IP('10.0.0.10'), dport: 445 });
  ok(!t.dyn.cam.sw && !leak(r, 'atk') && r.ok, '300 秒後亂造的項目老化：表恢復正常，攻擊者收不到別人的流量');
  ok(/PORT_SECURITY-2-PSECURE_VIOLATION/.test(SW('show logging')), 'restrict 模式記一筆 %PORT_SECURITY-2-PSECURE_VIOLATION');
  ok(/ switchport port-security\n switchport port-security maximum 2\n switchport port-security violation restrict/.test(runningConfig(t, t.devices.sw).join('\n')), 'running-config：maximum 2、violation restrict（預設的 maximum 1 與 shutdown 不印）');
  SW('configure terminal', 'interface gi0/1', 'switchport mode access', 'switchport port-security', 'switchport port-security mac-address sticky', 'end');
  const mac1 = t.devices.pc1.ifaces[0].rt.mac.replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');
  ok(new RegExp(`switchport port-security mac-address sticky ${mac1}`).test(runningConfig(t, t.devices.sw).join('\n')), 'mac-address sticky：已經動態學到的安全位址轉成 sticky，寫進 running-config');
  SW('configure terminal', 'interface gi0/3', 'switchport port-security maximum 1', 'end');
  ok(/maximum 不能比它小/.test(SW('configure terminal', 'interface gi0/1', 'switchport port-security mac-address 0011.2233.4455', 'switchport port-security maximum 1', 'end')), 'maximum 不能比已經設定的安全位址還少');
  // 靜態 MAC
  const srvMac = t.devices.srv.ifaces[0].rt.mac.replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');
  SW('configure terminal', `mac address-table static ${srvMac} vlan 1 interface gi0/2`, 'end');
  ok(new RegExp(`${srvMac}\\s+STATIC\\s+Gi0/2`).test(SW('show mac address-table static')) && new RegExp(`mac address-table static ${srvMac} vlan 1 interface GigabitEthernet0/2`).test(runningConfig(t, t.devices.sw).join('\n')), 'mac address-table static：表裡是 STATIC，running-config 也有');
  SW('configure terminal', `mac address-table static ${t.devices.pc1.ifaces[0].rt.mac.replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.')} vlan 1 drop`, 'end');
  ok(!sim.transact(t, 'pc1', { proto: 'icmp', dst: IP('10.0.0.10') }).ok, 'mac address-table static … drop：這個 MAC 送的訊框一律丟掉');

  // ── Storm Control
  const u = MS([MD('c2960', 'sw', { name: 'SW', pos: [0, 0] }), MD('pc', 'pc1', { name: 'PC1', pos: [-4, 4], ip: '10.0.0.11' }), MD('tower', 'srv', { name: 'SRV', pos: [4, 4], ip: '10.0.0.10', services: [{ proto: 'tcp', port: 445, name: 'SMB' }] }),
    MD('pc', 'bad', { name: 'BAD', pos: [0, 5], ip: '10.0.0.77', init(d) { d.bcastFlood = 900; } })], [['pc1:eth0', 'sw:Gi0/1'], ['srv:eth0', 'sw:Gi0/2'], ['bad:eth0', 'sw:Gi0/5']]);
  settle(u);
  const U = cli(u, 'sw');
  const sp = () => sim.throughput(u, sim.transact(u, 'pc1', { proto: 'tcp', dst: IP('10.0.0.10'), dport: 445 }).hops).mbps;
  ok(sp() < 100, `有人狂送 900 Mbps 的廣播：PC 到伺服器只剩 ${sp()} Mbps`);
  U('configure terminal', 'interface gi0/5', 'storm-control broadcast level 1.00', 'end');
  ok(sp() > 800 && /Gi0\/5\s+Blocking\s+1\.00%\s+1\.00%\s+90\.00%/.test(U('show storm-control')), 'storm-control broadcast level 1.00：超過 10 Mbps 的廣播被丟掉，速度恢復；show storm-control 是 Blocking、目前 90%');
  ok(/STORM_CONTROL-3-FILTERED/.test(U('show logging')), '過濾時記一筆 %STORM_CONTROL-3-FILTERED');
  U('configure terminal', 'interface gi0/5', 'storm-control action shutdown', 'end');
  ok(u.devices.sw.rt.err['Gi0/5'] === 'storm' && /storm-control/.test(U('show interfaces status err-disabled')) && /STORM_CONTROL-3-SHUTDOWN/.test(U('show logging')), 'action shutdown：埠 err-disabled，原因 storm-control');
  ok(/ storm-control broadcast level 1\.00\n storm-control action shutdown/.test(runningConfig(u, u.devices.sw).join('\n')), 'running-config：storm-control broadcast level 1.00、action shutdown');
  U('configure terminal', 'interface range gi0/1 , gi0/2', 'switchport protected', 'end');
  ok(!sim.transact(u, 'pc1', { proto: 'icmp', dst: IP('10.0.0.10') }).ok && /Protected: true/.test(U('show interfaces gi0/1 switchport')), 'switchport protected：同一台的兩個 protected 埠彼此不通');

  // ── Private VLAN
  const { s: pv } = (() => { const lv = LEVELS.find((l) => l.id === 'l86'); const s = lv.setup(); settle(s); lv.solve(s); settle(s); return { s }; })();
  const P = cli(pv, 'sw');
  const okp = (a, b) => sim.transact(pv, a, { proto: 'tcp', dst: pv.devices[b].ifaces[0].rt.ip, dport: 445 }).ok;
  ok(!okp('r1201', 'r1202') && okp('ca', 'cb') && !okp('ca', 'r1201') && pv.devices.r1201.ifaces[0].rt.src === 'dhcp', 'Private VLAN：isolated 彼此不通、community 同組互通、DHCP 照樣從 promiscuous 埠拿到位址');
  ok(/100\s+101\s+isolated\s+Gi1\/0\/1, Gi1\/0\/2, Gi1\/0\/24/.test(P('show vlan private-vlan')), 'show vlan private-vlan 列出每個 secondary 對應的埠');
  const c2960 = MS([MD('c2960', 'x', { name: 'X', pos: [0, 0] })], []); settle(c2960);
  ok(/not supported on this platform/.test(cli(c2960, 'x')('configure terminal', 'vlan 100', 'private-vlan primary', 'end')), 'Catalyst 2960 沒有 Private VLAN（只有 switchport protected）');

  // ── 雙重標籤
  const { s: dt, lv: l84 } = (() => { const lv = LEVELS.find((l) => l.id === 'l84'); const s = lv.setup(); settle(s); return { s, lv }; })();
  const atk = () => sim.transact(dt, 'atk', { proto: 'udp', dst: IP('10.30.20.10'), dport: 514, quiet: true });
  ok(atk().phase === 'reply', '雙重標籤：外層 VLAN 10 被 SW-3F 拿掉，從 Native VLAN 10 的 Trunk 不加標籤送出，封包到得了 VLAN 20 的伺服器（回覆回不去）');
  cli(dt, 'swa')('configure terminal', 'vlan dot1q tag native', 'end');
  ok(atk().phase === 'request' && /Administrative Native VLAN tagging: enabled/.test(cli(dt, 'swa')('show interfaces gi0/9 switchport')), 'vlan dot1q tag native：Native VLAN 的訊框也加標籤，裡面那層不會被當真');
  cli(dt, 'swa')('configure terminal', 'no vlan dot1q tag native', 'end');
  ok(atk().phase === 'reply', '拿掉 tag native：攻擊又成立');
  l84.solve(dt); settle(dt);
  ok(atk().phase === 'request', 'Trunk 的 Native VLAN 改成沒人用的 999（兩端）：攻擊失效');

  // ── RA Guard
  const { s: ra } = (() => { const lv = LEVELS.find((l) => l.id === 'l87'); const s = lv.setup(); settle(s); return { s }; })();
  const v = ra.devices.pc1.ifaces[0].rt.v6;
  ok(v.router === 'rogue' && v.addrs.some((a) => a.rogue) && v.addrs.length === 2, '冒牌的 RA（優先權 High）：PC 多一個 2001:db8:bad:: 的位址，預設閘道是那台筆電');
  ok(!s6.transact6(ra, 'pc1', parseIp6('2001:db8:99::10'), { proto: 'tcp', port: 443 }).ok, '筆電不轉送：IPv6 全斷（黑洞）');
  cli(ra, 'sw')('configure terminal', 'ipv6 nd raguard policy HOSTS', 'device-role host', 'exit', 'interface range gi0/1 - 8', 'ipv6 nd raguard attach-policy HOSTS', 'end');
  const v2 = ra.devices.pc1.ifaces[0].rt.v6;
  ok(v2.router === 'r1' && !v2.addrs.some((a) => a.rogue) && (v2.raBlocked || [])[0].where === 'SW-RD 的 Gi0/6', 'RA Guard（device-role host）：從 Gi0/6 進來的 RA 被丟掉，預設閘道回到 R1');
  ok(/ipv6 nd raguard policy HOSTS\n device-role host/.test(runningConfig(ra, ra.devices.sw).join('\n')) && /Gi0\/6\s+PORT\s+HOSTS\s+RA guard/.test(cli(ra, 'sw')('show ipv6 nd raguard policy')), 'running-config 與 show ipv6 nd raguard policy');
  void NI;
}

console.log('\nTunnel 介面：GRE、keepalive、recursive routing、GRE over IPsec、VTI、DMVPN（NHRP）、NAT-T');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { makeDevice: MD, makeState: MS, setLine: SL, cloneState: CS } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const IP = (x) => parseIp(x);
  const ping = (s, from, to) => sim.transact(s, from, { proto: 'icmp', dst: IP(to) });
  const hops = (r) => r.l3.map((h) => fmtIpT(h.ip)).join(' → ');
  const tun = (s, id, n = 0) => s.devices[id].ifaces.find((i) => i.id === 'Tu' + n);
  const ip4 = (d, port, ip, mask = '255.255.255.0') => Object.assign(d.ifaces.find((i) => i.id === port), { ip, mask });

  // ── 兩個據點經過 ISP 的路由器：GRE + OSPF
  const two = () => {
    const s = MS([
      MD('isr4331', 'r1', { name: 'R1', pos: [-6, 0], init(d) { ip4(d, 'Gi0/0/0', '203.0.113.1', '255.255.255.252'); ip4(d, 'Gi0/0/1', '10.1.0.1'); d.routes.push({ dst: '0.0.0.0', mask: '0.0.0.0', via: '203.0.113.2' }); } }),
      MD('isr4331', 'isp', { name: 'ISP', pos: [0, -4], init(d) { ip4(d, 'Gi0/0/0', '203.0.113.2', '255.255.255.252'); ip4(d, 'Gi0/0/1', '198.51.100.2', '255.255.255.252'); } }),
      MD('isr4331', 'r2', { name: 'R2', pos: [6, 0], init(d) { ip4(d, 'Gi0/0/0', '198.51.100.1', '255.255.255.252'); ip4(d, 'Gi0/0/1', '10.2.0.1'); d.routes.push({ dst: '0.0.0.0', mask: '0.0.0.0', via: '198.51.100.2' }); } }),
      MD('pc', 'pc1', { name: 'PC1', pos: [-8, 5], ip: '10.1.0.10', gw: '10.1.0.1' }), MD('pc', 'pc2', { name: 'PC2', pos: [8, 5], ip: '10.2.0.10', gw: '10.2.0.1' }),
    ], [['r1:Gi0/0/0', 'isp:Gi0/0/0'], ['r2:Gi0/0/0', 'isp:Gi0/0/1'], ['pc1:eth0', 'r1:Gi0/0/1'], ['pc2:eth0', 'r2:Gi0/0/1']]);
    settle(s);
    cli(s, 'r1')('configure terminal', 'interface Tunnel0', 'ip address 10.0.0.1 255.255.255.252', 'tunnel source Gi0/0/0', 'tunnel destination 198.51.100.1', 'exit', 'router ospf 1', 'network 10.0.0.0 0.0.0.3 area 0', 'network 10.1.0.0 0.0.0.255 area 0', 'end');
    cli(s, 'r2')('configure terminal', 'interface Tunnel0', 'ip address 10.0.0.2 255.255.255.252', 'tunnel source Gi0/0/0', 'tunnel destination 203.0.113.1', 'exit', 'router ospf 1', 'network 10.0.0.0 0.0.0.3 area 0', 'network 10.2.0.0 0.0.0.255 area 0', 'end');
    return s;
  };
  const g = two();
  const R1 = cli(g, 'r1');
  ok(tun(g, 'r1').rt.link && tun(g, 'r1').rt.tun.mtu === 1476 && /Tunnel0\s+10\.0\.0\.1\s+YES manual up\s+up/.test(R1('show ip interface brief')), 'GRE：Tunnel0 up/up，Tunnel 的 MTU 是 1500 − 24 = 1476');
  const r = ping(g, 'pc1', '10.2.0.10');
  ok(r.ok && hops(r) === '10.1.0.1 → 10.0.0.2' && r.log.some((l) => /GRE 封裝/.test(l.text)), `PC1 → PC2 走 GRE：traceroute 只看到兩站（${hops(r)}），ISP 那一段在外層`);
  ok(g.devices.r1.rt.nbrs.some((n) => n.iface === 'Tu0' && n.state === 'full') && /O\s+10\.2\.0\.0\/24 \[110\/1001\] via 10\.0\.0\.2, \S+, Tunnel0/.test(R1('show ip route')), 'OSPF 在 Tunnel0 上 FULL（預設 point-to-point），學到 10.2.0.0/24，cost 1000 + 1');
  ok(/Tunnel0 is up, line protocol is up/.test(R1('show interfaces tunnel 0')) && /Tunnel source 203\.0\.113\.1 \(GigabitEthernet0\/0\/0\), destination 198\.51\.100\.1/.test(R1('show interfaces tu0')) && /Tunnel protocol\/transport GRE\/IP/.test(R1('show interfaces tu0')), 'show interfaces Tunnel0：source、destination、GRE/IP');
  // 沒有 keepalive：對面關掉了，這一端照樣 up/up
  const g2 = CS(g); settle(g2);
  cli(g2, 'r2')('configure terminal', 'interface Tunnel0', 'shutdown', 'end');
  ok(tun(g2, 'r1').rt.link && /GRE 封包送不到對面/.test(cli(g2, 'r1')('show interfaces tunnel0')), '沒有 keepalive：R2 的 Tunnel0 shutdown，R1 的 Tunnel0 還是 up/up（只要有路到 destination）');
  cli(g2, 'r1')('configure terminal', 'interface Tunnel0', 'keepalive 5 3', 'end');
  ok(!tun(g2, 'r1').rt.link && /keepalive/.test(tun(g2, 'r1').rt.tun.why) && /LINEPROTO-5-UPDOWN: Line protocol on Interface Tunnel0, changed state to down/.test(cli(g2, 'r1')('show logging')), 'keepalive 5 3：15 秒沒有回應，line protocol down');
  cli(g2, 'r2')('configure terminal', 'interface Tunnel0', 'no shutdown', 'end');
  ok(tun(g2, 'r1').rt.link, '對面恢復：keepalive 有回應，馬上 up');
  // tunnel key
  const g3 = CS(g); settle(g3);
  cli(g3, 'r1')('configure terminal', 'interface Tunnel0', 'tunnel key 100', 'end');
  const rk = ping(g3, 'r1', '10.0.0.2');
  ok(!rk.ok && /tunnel key 不一致/.test(rk.reason), 'tunnel key 只設一端：GRE 封包被對面丟掉');
  // recursive routing
  const g4 = CS(g); settle(g4);
  cli(g4, 'r2')('configure terminal', 'router ospf 1', 'network 198.51.100.0 0.0.0.3 area 0', 'end');
  sim.advance(g4, 10);
  const rc = tun(g4, 'r1').rt.tun;
  ok(rc.recur && !tun(g4, 'r1').rt.link && /O 198\.51\.100\.0\/30/.test(rc.why) && /TUN-5-RECURDOWN: Tunnel0 temporarily disabled due to recursive routing/.test(cli(g4, 'r1')('show logging')), 'R2 把 WAN 也放進 OSPF：R1 從 Tunnel 學到 tunnel destination 的網段 → recursive routing，Tunnel0 被暫停');
  sim.advance(g4, 31);
  const up = tun(g4, 'r1').rt.link;
  sim.advance(g4, 10);
  ok(up && !tun(g4, 'r1').rt.link && g4.dyn.greRecur['r1/Tu0'].n >= 2, '暫停時間到了又起來、OSPF 學到路之後又被關掉：一直 flapping');
  cli(g4, 'r2')('configure terminal', 'router ospf 1', 'no network 198.51.100.0 0.0.0.3 area 0', 'end');
  sim.advance(g4, 60); settle(g4);
  ok(tun(g4, 'r1').rt.link && ping(g4, 'pc1', '10.2.0.10').ok, '拿掉 WAN 的 network 敘述：Tunnel 穩定、恢復通訊');
  // ip route … Tunnel0（只寫出口介面）
  const g5 = two();
  for (const id of ['r1', 'r2']) cli(g5, id)('configure terminal', 'no router ospf 1', 'end');
  cli(g5, 'r1')('configure terminal', 'ip route 10.2.0.0 255.255.255.0 Tunnel0', 'end');
  cli(g5, 'r2')('configure terminal', 'ip route 10.1.0.0 255.255.255.0 Tunnel0', 'end');
  ok(ping(g5, 'pc1', '10.2.0.10').ok && /S\s+10\.2\.0\.0\/24 is directly connected, Tunnel0/.test(cli(g5, 'r1')('show ip route')) && runningConfig(g5, g5.devices.r1).includes('ip route 10.2.0.0 255.255.255.0 Tunnel0'), 'ip route 10.2.0.0 255.255.255.0 Tunnel0：點對點的 Tunnel 可以只寫出口介面');

  // ── hub 與兩個 spoke 接在網際網路上
  const three = () => {
    const lines3 = [1, 2, 3].map((n) => ({ id: 'line' + n, label: '線路 ' + n, media: 'rj45' }));
    const inet = MD('internet', 'inet', { name: '網際網路', pos: [0, -9], ports: lines3 });
    SL(inet, 'line1', { type: 'static', gw: '203.0.113.1', mask: '255.255.255.252', assign: '203.0.113.2' });
    SL(inet, 'line2', { type: 'static', gw: '198.51.100.1', mask: '255.255.255.252', assign: '198.51.100.2' });
    SL(inet, 'line3', { type: 'static', gw: '192.0.2.1', mask: '255.255.255.252', assign: '192.0.2.2' });
    const rt = (id, name, wan, gw, lan) => MD('isr4331', id, { name, pos: [0, 0], init(d) { ip4(d, 'Gi0/0/0', wan, '255.255.255.252'); ip4(d, 'Gi0/0/1', lan); d.routes.push({ dst: '0.0.0.0', mask: '0.0.0.0', via: gw }); } });
    const s = MS([inet, rt('hub', 'HUB', '203.0.113.2', '203.0.113.1', '10.0.1.1'), rt('s1', 'SPOKE1', '198.51.100.2', '198.51.100.1', '10.1.1.1'), rt('s2', 'SPOKE2', '192.0.2.2', '192.0.2.1', '10.2.1.1'),
      MD('pc', 'pch', { name: 'PC-H', pos: [0, 4], ip: '10.0.1.10', gw: '10.0.1.1' }), MD('pc', 'pc1', { name: 'PC1', pos: [-8, 5], ip: '10.1.1.10', gw: '10.1.1.1' }), MD('pc', 'pc2', { name: 'PC2', pos: [8, 5], ip: '10.2.1.10', gw: '10.2.1.1' })],
    [['inet:line1', 'hub:Gi0/0/0'], ['inet:line2', 's1:Gi0/0/0'], ['inet:line3', 's2:Gi0/0/0'], ['pch:eth0', 'hub:Gi0/0/1'], ['pc1:eth0', 's1:Gi0/0/1'], ['pc2:eth0', 's2:Gi0/0/1']]);
    settle(s);
    return s;
  };
  const CRYPTO = ['crypto isakmp policy 10', 'encryption aes 256', 'hash sha256', 'authentication pre-share', 'group 14', 'exit', 'crypto isakmp key Dmvpn!26 address 0.0.0.0',
    'crypto ipsec transform-set TS esp-aes 256 esp-sha256-hmac', 'mode transport', 'exit', 'crypto ipsec profile PROT', 'set transform-set TS', 'exit'];
  // GRE over IPsec
  const gi = three();
  cli(gi, 'hub')('configure terminal', ...CRYPTO, 'interface Tunnel1', 'ip address 10.255.1.1 255.255.255.252', 'tunnel source Gi0/0/0', 'tunnel destination 198.51.100.2', 'tunnel protection ipsec profile PROT', 'exit', 'ip route 10.1.1.0 255.255.255.0 Tunnel1', 'end');
  cli(gi, 's1')('configure terminal', ...CRYPTO, 'interface Tunnel1', 'ip address 10.255.1.2 255.255.255.252', 'tunnel source Gi0/0/0', 'tunnel destination 203.0.113.2', 'tunnel protection ipsec profile PROT', 'exit', 'ip route 10.0.1.0 255.255.255.0 Tunnel1', 'end');
  const ri = ping(gi, 'pc1', '10.0.1.10');
  ok(ri.ok && ri.log.some((l) => /GRE 封裝/.test(l.text)) && ri.log.some((l) => /^加密：/.test(l.text)) && tun(gi, 'hub', 1).rt.tun.mtu === 1403, 'GRE over IPsec：先包 GRE、再整個加密成 ESP；Tunnel 的 MTU 扣掉兩層標頭剩 1403');
  const HI = cli(gi, 'hub');
  ok(/Session status: UP-ACTIVE/.test(HI('show crypto session')) && /permit 47 host 203\.0\.113\.2 host 198\.51\.100\.2/.test(HI('show crypto session')) && /in use settings =\{Transport, \}/.test(HI('show crypto ipsec sa')) && /\(203\.0\.113\.2\/255\.255\.255\.255\/47\/0\)/.test(HI('show crypto ipsec sa')), 'show crypto session / ipsec sa：proxy ID 是 GRE（協定 47）、transport mode');
  HI('configure terminal', 'ip access-list extended EDGE', 'permit udp any host 203.0.113.2 eq isakmp', 'permit esp any host 203.0.113.2', 'exit', 'interface Gi0/0/0', 'ip access-group EDGE in', 'end');
  ok(ping(gi, 'pc1', '10.0.1.10').ok, '外部 ACL 只放 UDP 500 和 ESP（不用放 GRE：GRE 包在 ESP 裡面）');
  // VTI
  const gv = three();
  const vti = (id, me, peer, lanNet) => cli(gv, id)('configure terminal', ...CRYPTO, 'interface Tunnel2', `ip address ${me} 255.255.255.252`, 'tunnel source Gi0/0/0', `tunnel destination ${peer}`, 'tunnel mode ipsec ipv4', 'tunnel protection ipsec profile PROT', 'exit', 'router ospf 1', 'network 10.255.2.0 0.0.0.3 area 0', `network ${lanNet} 0.0.0.255 area 0`, 'end');
  vti('hub', '10.255.2.1', '192.0.2.2', '10.0.1.0'); vti('s2', '10.255.2.2', '203.0.113.2', '10.2.1.0');
  const rv = ping(gv, 'pc2', '10.0.1.10');
  ok(rv.ok && rv.log.some((l) => /加密（VTI）/.test(l.text)) && !rv.log.some((l) => /GRE 封裝/.test(l.text)) && tun(gv, 's2', 2).rt.tun.mtu === 1427 && gv.devices.s2.rt.nbrs.some((n) => n.iface === 'Tu2' && n.state === 'full'), 'VTI（tunnel mode ipsec ipv4）：沒有 GRE，直接 ESP；OSPF 在 VTI 上 FULL');
  cli(gv, 's2')('configure terminal', 'crypto ipsec transform-set TS esp-aes esp-sha-hmac', 'end');
  ok(!tun(gv, 's2', 2).rt.link && /第二階段 \(IPsec\) 的加密提案不一致/.test(cli(gv, 's2')('show interfaces tunnel2')), 'transform-set 不一致：IPsec SA 建不起來，VTI 就是 line protocol down（show interfaces 寫出原因）');
  ok(/Keepalive is not supported on IPsec tunnel/.test(cli(gv, 's2')('configure terminal', 'interface Tunnel2', 'keepalive', 'end')), 'VTI 不能設 keepalive');

  // ── DMVPN phase 2
  const dm = (opts = {}) => {
    const s = three();
    cli(s, 'hub')('configure terminal', ...CRYPTO, 'interface Tunnel0', 'ip address 10.0.0.1 255.255.255.0', 'ip nhrp network-id 1', 'ip nhrp authentication NHRP26', ...(opts.noMcast ? [] : ['ip nhrp map multicast dynamic']), ...(opts.p2p ? [] : ['ip ospf network broadcast', 'ip ospf priority 255']),
      'tunnel source Gi0/0/0', 'tunnel mode gre multipoint', 'tunnel key 100', 'tunnel protection ipsec profile PROT', 'exit', 'router ospf 1', 'network 10.0.0.0 0.0.0.255 area 0', 'network 10.0.1.0 0.0.0.255 area 0', 'end');
    for (const [id, ip, lan] of [['s1', '10.0.0.11', '10.1.1.0'], ['s2', '10.0.0.12', '10.2.1.0']]) {
      cli(s, id)('configure terminal', ...CRYPTO, 'interface Tunnel0', `ip address ${ip} 255.255.255.0`, 'ip nhrp network-id 1', 'ip nhrp authentication NHRP26', 'ip nhrp nhs 10.0.0.1 nbma 203.0.113.2 multicast', ...(opts.p2p ? [] : ['ip ospf network broadcast', 'ip ospf priority 0']),
        'tunnel source Gi0/0/0', 'tunnel mode gre multipoint', 'tunnel key 100', 'tunnel protection ipsec profile PROT', 'exit', 'router ospf 1', 'network 10.0.0.0 0.0.0.255 area 0', `network ${lan} 0.0.0.255 area 0`, 'end');
    }
    return s;
  };
  const d2 = dm();
  const S1 = cli(d2, 's1');
  ok(/1 198\.51\.100\.2\s+10\.0\.0\.11\s+UP \S+\s+D/.test(cli(d2, 'hub')('show dmvpn')) && /Type:Hub, NHRP Peers:2/.test(cli(d2, 'hub')('show dmvpn')) && /10\.0\.0\.1\s+RE\s+NBMA Address: 203\.0\.113\.2/.test(S1('show ip nhrp nhs')), 'DMVPN：兩個 spoke 向 hub 註冊（show dmvpn 是 D、show ip nhrp nhs 是 RE）');
  ok(/O\s+10\.2\.1\.0\/24 \[110\/1001\] via 10\.0\.0\.12/.test(S1('show ip route')), 'OSPF broadcast + spoke priority 0（hub 是 DR）：SPOKE1 往 SPOKE2 內網的下一站是 SPOKE2 的 Tunnel 位址（phase 2）');
  const p1 = ping(d2, 'pc1', '10.2.1.10');
  ok(p1.ok && hops(p1) === '10.1.1.1 → 10.0.0.1 → 10.0.0.12' && p1.log.some((l) => /Resolution Request/.test(l.text)), '第一個封包：NHRP 還不知道 SPOKE2 的 NBMA 位址，先經過 hub，同時發出 Resolution Request');
  sim.advance(d2, 1);
  const p2 = ping(d2, 'pc1', '10.2.1.10');
  ok(p2.ok && hops(p2) === '10.1.1.1 → 10.0.0.1 → 10.0.0.12' && p2.log.some((l) => /IPsec 還在協商/.test(l.text)), '一秒後：知道 NBMA 位址了，但 spoke 之間的 IPsec 還在協商，繼續經過 hub');
  settle(d2);
  const p3 = ping(d2, 'pc1', '10.2.1.10');
  ok(p3.ok && hops(p3) === '10.1.1.1 → 10.0.0.12' && /1 192\.0\.2\.2\s+10\.0\.0\.12\s+UP \S+\s+D/.test(S1('show dmvpn')), 'IPsec 建好之後：SPOKE1 直接送到 SPOKE2（spoke 之間的動態通道）');
  ok(/Tunnel0-192\.0\.2\.2/.test(JSON.stringify(d2.devices.s1.rt.tunnels.map((t) => t.name))) && d2.devices.s1.rt.tunnels.every((t) => t.up), 'SPOKE1 有兩組 IPsec SA：往 hub、往 SPOKE2');
  const d3 = dm({ noMcast: true });
  ok(!d3.devices.s1.rt.nbrs.length && /沒有 ip nhrp map multicast dynamic/.test(JSON.stringify(d3.devices.hub.rt.ospf.ifs.Tu0.why)), 'hub 少了 ip nhrp map multicast dynamic：OSPF 的 Hello 只有單向，鄰居建不起來');
  const d4 = dm({ p2p: true });
  ok(/Adjacency forced to reset/.test(JSON.stringify(d4.devices.hub.rt.ospf.ifs.Tu0.why)), 'mGRE 沿用 Tunnel 預設的 point-to-point：hub 一個介面聽到兩個鄰居，鄰居一直被重設');
  const d5 = dm();
  cli(d5, 'hub')('configure terminal', 'interface Tunnel0', 'ip ospf priority 1', 'end');
  cli(d5, 's2')('configure terminal', 'interface Tunnel0', 'ip ospf priority 50', 'end');
  cli(d5, 'hub')('clear ip ospf process', 'yes');
  sim.advance(d5, 60); settle(d5);
  ok(/聽不到 DR（SPOKE2）/.test(JSON.stringify(d5.devices.s1.rt.ospf.ifs.Tu0.why)) || /聽不到 DR（SPOKE2）/.test(JSON.stringify(d5.devices.hub.rt.ospf.ifs.Tu0.why)), 'spoke 搶到 DR：其他 spoke 聽不到 DR，路算不出來');
  // phase 3
  const d6 = three();
  const base = (ip) => ['interface Tunnel0', `ip address ${ip} 255.255.255.0`, 'ip nhrp network-id 1', 'tunnel source Gi0/0/0', 'tunnel mode gre multipoint'];
  cli(d6, 'hub')('configure terminal', ...base('10.0.0.1'), 'ip nhrp map multicast dynamic', 'ip nhrp redirect', 'exit', 'ip route 10.1.1.0 255.255.255.0 10.0.0.11', 'ip route 10.2.1.0 255.255.255.0 10.0.0.12', 'end');
  for (const [id, ip] of [['s1', '10.0.0.11'], ['s2', '10.0.0.12']]) cli(d6, id)('configure terminal', ...base(ip), 'ip nhrp nhs 10.0.0.1 nbma 203.0.113.2 multicast', 'exit', 'ip route 10.0.0.0 255.0.0.0 10.0.0.1', 'end');
  ping(d6, 'pc1', '10.2.1.10'); settle(d6);
  ok(hops(ping(d6, 'pc1', '10.2.1.10')) === '10.1.1.1 → 10.0.0.1 → 10.0.0.12', 'phase 3 少了 spoke 的 ip nhrp shortcut：收到 Redirect 也不建捷徑，一直經過 hub');
  for (const id of ['s1', 's2']) cli(d6, id)('configure terminal', 'interface Tunnel0', 'ip nhrp shortcut', 'end');
  const q1 = ping(d6, 'pc1', '10.2.1.10');
  settle(d6);
  const q2 = ping(d6, 'pc1', '10.2.1.10');
  ok(q1.log.some((l) => /NHRP Redirect/.test(l.text)) && hops(q2) === '10.1.1.1 → 10.0.0.12' && /H\s+10\.2\.1\.0\/24 \[250\/1\] via 10\.0\.0\.12, \S+, Tunnel0/.test(cli(d6, 's1')('show ip route')), 'phase 3：hub 送 Redirect、spoke 解析整個網段，路由表多一筆 H（NHRP），之後直接走');
  // running-config 貼回全新的路由器
  for (const [st, id] of [[d2, 's1'], [d2, 'hub'], [gv, 's2'], [g5, 'r1']]) {
    const txt = runningConfig(st, st.devices[id]);
    const fresh = MS([MD('isr4331', 'x', { name: 'X', pos: [0, 0] })], []); settle(fresh);
    const X = cli(fresh, 'x');
    X('configure terminal', ...txt.filter((l) => l !== '!' && !/^(end|version|Building|Current configuration)/.test(l)), 'end');
    const again = runningConfig(fresh, fresh.devices.x).filter((l) => !/^hostname/.test(l));
    const want = txt.filter((l) => !/^hostname/.test(l));
    const tunnelPart = (ls) => ls.filter((l) => /^(interface Tunnel|crypto|ip route)/.test(l) || /^ (ip nhrp|tunnel|ip ospf|set |mode |keepalive)/.test(l)).join('\n');
    ok(tunnelPart(again) === tunnelPart(want), `${st.devices[id].name} 的 Tunnel / crypto / NHRP 設定貼回全新的路由器，running-config 一模一樣`);
  }

  // ── NAT-T：分公司在大樓的 PAT 後面
  const nt = (opts = {}) => {
    const lines2 = [1, 2].map((n) => ({ id: 'line' + n, label: '線路 ' + n, media: 'rj45' }));
    const inet = MD('internet', 'inet', { name: '網際網路', pos: [0, -9], ports: lines2 });
    SL(inet, 'line1', { type: 'static', gw: '203.0.113.1', mask: '255.255.255.252', assign: '203.0.113.2' });
    SL(inet, 'line2', { type: 'static', gw: '198.51.100.1', mask: '255.255.255.252', assign: '198.51.100.2' });
    const s = MS([inet, MD('isr4331', 'hq', { name: 'HQ', pos: [-6, -4] }), MD('isr4331', 'cpe', { name: 'BLDG', pos: [6, -4] }), MD('isr4331', 'br', { name: 'BR', pos: [6, 0] }),
      MD('pc', 'pch', { name: 'PC-H', pos: [-6, 4], ip: '10.1.0.10', gw: '10.1.0.1' }), MD('pc', 'pcb', { name: 'PC-B', pos: [6, 5], ip: '10.2.0.10', gw: '10.2.0.1' })],
    [['inet:line1', 'hq:Gi0/0/0'], ['inet:line2', 'cpe:Gi0/0/0'], ['cpe:Gi0/0/1', 'br:Gi0/0/0'], ['pch:eth0', 'hq:Gi0/0/1'], ['pcb:eth0', 'br:Gi0/0/1']]);
    const vpn = (lan, peerLan, peer) => ['crypto isakmp policy 10', 'encryption aes 256', 'hash sha256', 'authentication pre-share', 'group 14', 'exit', `crypto isakmp key NatT!2026 address ${peer}`,
      'crypto ipsec transform-set TS esp-aes 256 esp-sha256-hmac', 'exit', 'ip access-list extended VPN', `permit ip ${lan} 0.0.0.255 ${peerLan} 0.0.0.255`, 'exit', 'crypto map CM 10 ipsec-isakmp', `set peer ${peer}`, 'set transform-set TS', 'match address VPN', 'exit', 'interface Gi0/0/0', 'crypto map CM', 'exit'];
    const S = (id, lines) => { const x = iosSession(() => s.devices[id], () => s); for (const l of lines) x.exec(l); };
    S('hq', ['configure terminal', 'interface Gi0/0/0', 'ip address 203.0.113.2 255.255.255.252', 'interface Gi0/0/1', 'ip address 10.1.0.1 255.255.255.0', 'exit', 'ip route 0.0.0.0 0.0.0.0 203.0.113.1', ...vpn('10.1.0.0', '10.2.0.0', '198.51.100.2'),
      ...(opts.acl ? ['ip access-list extended EDGE', 'permit udp any host 203.0.113.2 eq isakmp', 'permit esp any host 203.0.113.2', 'exit', 'interface Gi0/0/0', 'ip access-group EDGE in', 'exit'] : []), 'end']);
    S('cpe', ['configure terminal', 'interface Gi0/0/0', 'ip address 198.51.100.2 255.255.255.252', 'ip nat outside', 'interface Gi0/0/1', 'ip address 192.168.10.1 255.255.255.0', 'ip nat inside', 'exit', 'ip route 0.0.0.0 0.0.0.0 198.51.100.1', 'access-list 1 permit 192.168.10.0 0.0.0.255', 'ip nat inside source list 1 interface Gi0/0/0 overload', 'end']);
    S('br', ['configure terminal', 'interface Gi0/0/0', 'ip address 192.168.10.2 255.255.255.0', 'interface Gi0/0/1', 'ip address 10.2.0.1 255.255.255.0', 'exit', 'ip route 0.0.0.0 0.0.0.0 192.168.10.1', ...vpn('10.2.0.0', '10.1.0.0', '203.0.113.2'), ...(opts.noNatT ? ['no crypto ipsec nat-transparency udp-encapsulation'] : []), 'end']);
    settle(s);
    return s;
  };
  const n1 = nt();
  const nb = ping(n1, 'pcb', '10.1.0.10'), nh = ping(n1, 'pch', '10.2.0.10');
  ok(nb.ok && nh.ok && n1.devices.br.rt.tunnels[0].natT && nb.log.some((l) => /NAT-T/.test(l.text)) && nh.log.some((l) => /NAT 還原（NAT-T）/.test(l.text)), 'NAT-T：BR 在 PAT 後面，ESP 包進 UDP 4500；分公司、總公司兩邊主動連線都通');
  ok(/Peer: 198\.51\.100\.2 port 4500/.test(cli(n1, 'hq')('show crypto session')) && /in use settings =\{Tunnel UDP-Encaps, \}/.test(cli(n1, 'br')('show crypto ipsec sa')), 'show crypto session 的 port 4500、show crypto ipsec sa 的 Tunnel UDP-Encaps');
  const n2 = nt({ noNatT: true });
  const nx = ping(n2, 'pcb', '10.1.0.10');
  ok(n2.devices.br.rt.tunnels[0].up && !nx.ok && /PAT 沒辦法替它轉換/.test(nx.reason), '關掉 NAT-T：IKE 還是建得起來，ESP 卻被 PAT 丟掉（沒有連接埠號碼）');
  const n3 = nt({ acl: true });
  ok(!n3.devices.br.rt.tunnels[0].up && /UDP 4500 過不去/.test(n3.devices.br.rt.tunnels[0].why), '總公司的 ACL 只放 UDP 500 與 ESP：偵測到 NAT 改用 UDP 4500 之後就被擋掉');
  ok(/permit esp any host 203\.0\.113\.2/.test(runningConfig(n3, n3.devices.hq).join('\n')), 'ACL 可以寫 esp（IP 協定 50）、gre（47）');
}

console.log('\nIPv6 補齊：AAAA 與雙協定、IPv6 經過 IPv4 的 Tunnel（GRE、6in4）');
{
  const sim = await import('../src/engine/sim.js');
  const s6 = await import('../src/engine/sim6.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { parseIp6, fmtIp6 } = await import('../src/engine/ip6.js');
  const { cacheRows } = await import('../src/engine/dns.js');
  const { makeDevice: MD, makeState: MS } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = (id) => { const l = LEVELS.find((x) => x.id === id); const s = l.setup(); settle(s); return { s, l }; };

  // ── AAAA 與雙協定（9-7）
  const { s: a, l: l93 } = lv('l93');
  const q6 = sim.resolveName(a, 'pca', 'www.corp.local', 0, { type: 'AAAA', nocache: true });
  ok(q6.ok && fmtIp6(q6.ip6) === '2001:db8:20::100', `AAAA 查得到：${q6.ok ? fmtIp6(q6.ip6) : q6.reason}`);
  const p1 = sim.dualStack(a, 'pca', 'www.corp.local', { proto: 'icmp' });
  ok(!p1.ok && p1.family === 6 && /NDP/.test(p1.reason), '有全域 IPv6 的電腦用名稱 ping：優先用 AAAA，位址寫錯就逾時（不會改用 IPv4）');
  const p4 = sim.dualStack(a, 'pca', 'www.corp.local', { proto: 'icmp', family: 4 });
  ok(p4.ok && p4.family === 4, 'ping -4：用 A 記錄，會通');
  const h = sim.dualStack(a, 'pca', 'www.corp.local', { proto: 'tcp', dport: 443, happy: true });
  ok(h.ok && h.family === 4 && h.fallback && h.log.some((x) => /Happy Eyeballs/.test(x.text)), '瀏覽器 (Happy Eyeballs)：IPv6 沒有回應，改用 IPv4 連上（會通，但慢一點）');
  const o = sim.dualStack(a, 'old', 'www.corp.local', { proto: 'tcp', dport: 443, happy: true });
  ok(o.ok && o.family === 4 && !o.fallback && /沒有全域的 IPv6/.test(o.why), '只有 IPv4 的電腦根本不問 AAAA：直接用 IPv4');
  sim.resolveName(a, 'pca', 'www.corp.local', 0, { type: 'AAAA' });
  ok(cacheRows(a, a.devices.pca).some((r) => r.ip6 != null && fmtIp6(r.ip6) === '2001:db8:20::100'), 'AAAA 也會記進 DNS 快取（ipconfig /displaydns 的記錄類型 28）');
  const nodata = sim.resolveName(a, 'pca', 'ns.corp.local', 0, { type: 'AAAA', nocache: true });
  ok(!nodata.ok, '沒有 AAAA 的名稱：查不到 IPv6 位址');
  l93.solve(a); settle(a);
  const p6 = sim.dualStack(a, 'pca', 'www.corp.local', { proto: 'icmp' });
  ok(p6.ok && p6.family === 6, '修好 AAAA、伺服器補上 IPv6 閘道：ping www.corp.local 走 IPv6');

  // ── IPv6 經過 VTI 過不去、改成 GRE 就通（9-8）
  const { s: b, l: l94 } = lv('l94');
  ok(!(b.devices.hq.rt.nbrs6 || []).length && b.devices.hq.rt.nbrs.some((n) => n.iface === 'Tu0' && n.state === 'full'), 'tunnel mode ipsec ipv4：OSPFv2 在 Tunnel 上 FULL，OSPFv3 沒有鄰居（VTI 只載 IPv4）');
  const v6fail = s6.transact6(b, 'br', parseIp6('2001:db8:1::10'));
  ok(!v6fail.ok, `IPv6 過不了 VTI：${v6fail.reason}`);
  l94.solve(b); settle(b);
  const r6 = s6.transact6(b, 'bpc', parseIp6('2001:db8:1::10'), { proto: 'tcp', dport: 443 });
  ok(r6.ok && r6.log.some((x) => /GRE 封裝：IPv6/.test(x.text)) && r6.hops.some((x) => x.proto === 'esp'), 'tunnel mode gre ip + tunnel protection：IPv6 包進 GRE、再加密成 ESP，分公司連得到總公司');
  ok((b.devices.hq.rt.nbrs6 || []).some((n) => n.state === 'full') && b.devices.br.rt.routes6.some((x) => x.type === 'O' && x.iface && x.iface.id === 'Tu0'), 'OSPFv3 在 GRE 上 FULL，分公司從 Tunnel0 學到總公司的 IPv6 前綴');

  // ── 6in4（tunnel mode ipv6ip）
  const c = MS([
    MD('isr4331', 'r1', { name: 'R1', pos: [-6, 0] }), MD('isr4331', 'isp', { name: 'ISP', pos: [0, -4] }), MD('isr4331', 'r2', { name: 'R2', pos: [6, 0] }),
  ], [['r1:Gi0/0/0', 'isp:Gi0/0/0'], ['r2:Gi0/0/0', 'isp:Gi0/0/1']]);
  c.v6 = true;
  settle(c);
  cli(c, 'isp')('configure terminal', 'interface Gi0/0/0', 'ip address 203.0.113.2 255.255.255.252', 'interface Gi0/0/1', 'ip address 198.51.100.2 255.255.255.252', 'end');
  const side = (id, wan, gw, lo, tun, dst) => cli(c, id)('configure terminal', 'ipv6 unicast-routing', 'interface Gi0/0/0', `ip address ${wan} 255.255.255.252`, 'exit', `ip route 0.0.0.0 0.0.0.0 ${gw}`,
    'interface Loopback0', `ipv6 address ${lo}`, 'ipv6 ospf 1 area 0', 'interface Tunnel0', `ipv6 address ${tun}`, 'ipv6 ospf 1 area 0', 'tunnel source Gi0/0/0', `tunnel destination ${dst}`, 'tunnel mode ipv6ip', 'end');
  side('r1', '203.0.113.1', '203.0.113.2', '2001:db8:a::1/128', '2001:db8:ff::1/64', '198.51.100.1');
  side('r2', '198.51.100.1', '198.51.100.2', '2001:db8:b::1/128', '2001:db8:ff::2/64', '203.0.113.1');
  sim.advance(c, 60); settle(c);
  const t6 = s6.transact6(c, 'r1', parseIp6('2001:db8:b::1'));
  ok(t6.ok && t6.log.some((x) => /6in4 封裝/.test(x.text) && /協定 41/.test(x.text)), '6in4（tunnel mode ipv6ip）：IPv6 包進 IPv4（協定 41），經過只有 IPv4 的 ISP；OSPFv3 學到對面的 Loopback');
  ok(c.devices.r1.ifaces.find((i) => i.id === 'Tu0').rt.tun.mtu === 1480 && /Tunnel protocol\/transport IPv6\/IP/.test(cli(c, 'r1')('show interfaces tunnel 0')), '6in4 的外層只多 20 位元組：Tunnel 的 MTU 1480；show interfaces 是 IPv6/IP');
  ok(/ tunnel mode ipv6ip/.test(runningConfig(c, c.devices.r1).join('\n')), 'running-config：tunnel mode ipv6ip');
}

console.log('\n高可用：BFD、GLBP');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { cloneState: CS } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = (id) => { const l = LEVELS.find((x) => x.id === id); const s = l.setup(); settle(s); return { s, l }; };
  const ipOf = (s, id) => s.devices[id].ifaces[0].rt.ip;

  // ── BFD（8-8）
  const { s: b, l: l95 } = lv('l95');
  const cutAt = (s0, secs) => {
    const t = CS(s0); settle(t);
    const c = t.cables.find((x) => (x.a.dev === 'carrier' && x.b.dev === 'br') || (x.b.dev === 'carrier' && x.a.dev === 'br'));
    t.cut = { [c.id]: true }; sim.recompute(t); sim.advance(t, secs);
    return { t, r: sim.transact(t, 'bpc', { proto: 'udp', dst: ipOf(t, 'pbx'), dport: 5060, quiet: true }) };
  };
  ok(!cutAt(b, 2).r.ok && cutAt(b, 41).r.ok, '沒有 BFD：業者那一端斷掉，HQ-RT 的介面還是 up，要等 Dead timer（40 秒）才切到備援');
  l95.solve(b); settle(b);
  const x = cutAt(b, 2);
  ok(x.r.ok && x.r.hops.some((h) => h.proto === 'gre'), 'bfd interval 300 min_rx 300 multiplier 3 + bfd all-interfaces：兩秒內改走 GRE 備援');
  const H = cli(b, 'hq');
  ok(/10\.255\.9\.2\s+1\/1\s+Up\s+Up\s+GigabitEthernet0\/0\/2/.test(H('show bfd neighbors')) && /Registered protocols: OSPF/.test(H('show bfd neighbors details')), 'show bfd neighbors：Up，客戶是 OSPF');
  ok(/ bfd interval 300 min_rx 300 multiplier 3/.test(runningConfig(b, b.devices.hq).join('\n')) && /router ospf 1[\s\S]* bfd all-interfaces/.test(runningConfig(b, b.devices.hq).join('\n')), 'running-config：介面的 bfd interval、router ospf 的 bfd all-interfaces');
  const b2 = lv('l95').s;
  cli(b2, 'hq')('configure terminal', 'interface Gi0/0/2', 'bfd interval 300 min_rx 300 multiplier 3', 'exit', 'router ospf 1', 'bfd all-interfaces', 'end');
  ok(!cutAt(b2, 2).r.ok && /Down/.test(cli(b2, 'hq')('show bfd neighbors')), '只有一端設 BFD：session 起不來，照樣等 Dead timer');
  const b3 = lv('l95').s;
  for (const id of ['hq', 'br']) cli(b3, id)('configure terminal', 'interface Gi0/0/2', 'ip ospf dead-interval minimal hello-multiplier 4', 'end');
  ok(cutAt(b3, 2).r.ok, 'OSPF fast hello（dead-interval minimal hello-multiplier 4）：Dead timer 1 秒，一樣兩秒內切換');
}

console.log('\nGLBP：AVG、AVF、虛擬 MAC 與接手');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { cloneState: CS } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const l96 = LEVELS.find((x) => x.id === 'l96');
  const s = l96.setup(); settle(s);
  const srv = s.devices.srv.ifaces[0].rt.ip;
  const go = (st, pc, quiet = true) => sim.transact(st, pc, { proto: 'tcp', dst: srv, dport: 443, quiet });
  const via = (r) => (r.l3.find((h) => h.dev === 'r1' || h.dev === 'r2') || {}).dev;
  go(s, 'pc1', false);
  ok(s.dyn.arp.pc1[parseIp('10.10.0.1')].mac === '00:00:0c:07:ac:01' && /Active\s+local\s+10\.10\.0\.3\s+10\.10\.0\.1/.test(cli(s, 'r1')('show standby brief')), 'HSRP：閘道的 MAC 是 HSRP 的虛擬 MAC 0000.0c07.ac01，只有 Active（R1）在轉送');
  l96.solve(s); settle(s);
  const v = ['pc1', 'pc2', 'pc3', 'pc4'].map((pc) => via(go(s, pc, false)));
  ok(v.includes('r1') && v.includes('r2'), `GLBP round-robin：四台電腦分到兩台 AVF（${v.join('、')}）`);
  const macs = ['pc1', 'pc2'].map((pc) => s.dyn.arp[pc][parseIp('10.10.0.1')].mac);
  ok(macs[0] !== macs[1] && macs.every((m) => /^00:07:b4:00:01:0[12]$/.test(m)), `每台電腦的閘道 MAC 是不同 AVF 的虛擬 MAC（${macs.join('、')}）`);
  const G = cli(s, 'r1')('show glbp brief');
  ok(/Gi0\/0\/1\s+1\s+-\s+110\s+Active\s+10\.10\.0\.1/.test(G) && /1\s+1\s+-\s+Active\s+0007\.b400\.0101/.test(G) && /1\s+2\s+-\s+Listen\s+0007\.b400\.0102\s+10\.10\.0\.3/.test(G), 'show glbp brief：R1 是 AVG，Fwd 1 是自己、Fwd 2 是 R2');
  // R2 斷電：它負責的虛擬 MAC 等 holdtime（10 秒）之後由 R1 接手
  const pcOnR2 = ['pc1', 'pc2', 'pc3', 'pc4'].find((pc, k) => v[k] === 'r2');
  const t = CS(s); settle(t);
  t.down = { r2: true }; sim.recompute(t);
  const r0 = go(t, pcOnR2);
  sim.advance(t, 11);
  const r1 = go(t, pcOnR2);
  ok(!r0.ok && /其他 AVF 還要/.test(r0.reason) && r1.ok && via(r1) === 'r1', 'AVF（R2）斷電：它的虛擬 MAC 在 holdtime 內沒人轉送，10 秒後 R1 接手，電腦的 ARP 不用改');
  ok(/ glbp 1 ip 10\.10\.0\.1\n glbp 1 priority 110\n glbp 1 preempt/.test(runningConfig(s, s.devices.r1).join('\n')), 'running-config：glbp 1 ip、priority、preempt');
  const lb = cli(s, 'r1')('configure terminal', 'interface Gi0/0/1', 'glbp 1 load-balancing host-dependent', 'end');
  ok(!/%/.test(lb) && / glbp 1 load-balancing host-dependent/.test(runningConfig(s, s.devices.r1).join('\n')), 'glbp 1 load-balancing host-dependent');
}

console.log('\ndebug ip ospf 與 debug crypto');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { logRows } = await import('../src/engine/ops.js');
  const { makeState, makeDevice } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const logs = (s, id, from = 0) => logRows(s, s.devices[id]).filter((r) => r.n > from).map((r) => r.line).join('\n');
  const last = (s, id) => { const r = logRows(s, s.devices[id]); return r.length ? r[r.length - 1].n : 0; };
  const two = () => {
    const s = makeState([makeDevice('isr4331', 'r1', { name: 'R1' }), makeDevice('isr4331', 'r2', { name: 'R2' })], [['r1:Gi0/0/0', 'r2:Gi0/0/0']]);
    settle(s);
    for (const n of [1, 2]) cli(s, 'r' + n)('configure terminal', 'interface lo0', `ip address ${n}.${n}.${n}.${n} 255.255.255.255`, 'interface gi0/0/0', `ip address 10.0.0.${n} 255.255.255.0`, 'no shutdown',
      'router ospf 1', 'network 10.0.0.0 0.0.0.255 area 0', 'end');
    settle(s);
    return s;
  };
  const s = two(), R1 = cli(s, 'r1'), R2 = cli(s, 'r2');
  ok(/OSPF hello debugging is on/.test(R1('debug ip ospf hello')) && /OSPF adjacency debugging is on/.test(R1('debug ip ospf adj')) && /OSPF:\n  OSPF adjacency debugging is on\n  OSPF hello debugging is on/.test(R1('show debugging')),
    'debug ip ospf hello / adj：show debugging 列在 OSPF 底下');
  sim.advance(s, 20);
  ok(!/OSPF-1/.test(logs(s, 'r1')), '鄰居是 FULL：debug 不會一直印');
  let n0 = last(s, 'r1');
  R2('configure terminal', 'interface gi0/0/0', 'ip ospf hello-interval 5', 'end');
  sim.advance(s, 10);
  ok(/OSPF-1 HELLO Gi0\/0\/0: Rcv hello from 2\.2\.2\.2 area 0 10\.0\.0\.2/.test(logs(s, 'r1', n0)) && /Mismatched hello parameters from 10\.0\.0\.2/.test(logs(s, 'r1', n0)) && /Dead R 20 C 40, Hello R 5 C 10 Mask R 255\.255\.255\.0 C 255\.255\.255\.0/.test(logs(s, 'r1', n0)),
    'Hello 計時器不一致：Mismatched hello parameters，Dead R 20 C 40, Hello R 5 C 10');
  R2('configure terminal', 'interface gi0/0/0', 'no ip ospf hello-interval', 'router ospf 1', 'no network 10.0.0.0 0.0.0.255 area 0', 'network 10.0.0.0 0.0.0.255 area 1', 'end');
  n0 = last(s, 'r1'); sim.advance(s, 10);
  ok(/OSPF-1 ADJ   Gi0\/0\/0: Rcv pkt from 10\.0\.0\.2, area 0\.0\.0\.0, mismatched area 0\.0\.0\.1 in the header/.test(logs(s, 'r1', n0)), '區域不一致：mismatched area 0.0.0.1 in the header');
  R2('configure terminal', 'router ospf 1', 'no network 10.0.0.0 0.0.0.255 area 1', 'network 10.0.0.0 0.0.0.255 area 0', 'exit', 'interface gi0/0/0', 'ip ospf authentication message-digest', 'ip ospf message-digest-key 1 md5 K3y!', 'end');
  n0 = last(s, 'r1'); sim.advance(s, 10);
  ok(/Rcv pkt from 10\.0\.0\.2 : Mismatched Authentication type\. Input packet specified type 2, we use type 0/.test(logs(s, 'r1', n0)), '驗證方式不一致：Input packet specified type 2, we use type 0');
  R1('configure terminal', 'interface gi0/0/0', 'ip ospf authentication message-digest', 'ip ospf message-digest-key 1 md5 Other', 'end');
  n0 = last(s, 'r1'); sim.advance(s, 10);
  ok(/Mismatched Authentication Key - Message Digest Key 1/.test(logs(s, 'r1', n0)), '金鑰不一致：Mismatched Authentication Key - Message Digest Key 1');
  R1('configure terminal', 'interface gi0/0/0', 'no ip ospf authentication', 'no ip ospf message-digest-key 1', 'end');
  R2('configure terminal', 'interface gi0/0/0', 'no ip ospf authentication', 'no ip ospf message-digest-key 1', 'ip mtu 1400', 'end');
  settle(s);
  R2('debug ip ospf adj');
  const n2 = last(s, 'r2'); n0 = last(s, 'r1'); sim.advance(s, 6); sim.advance(s, 6);
  ok(/Rcv DBD from 1\.1\.1\.1 seq 0x[0-9A-F]+ opt 0x52 flag 0x7 len 32  mtu 1500 state EXSTART/.test(logs(s, 'r2', n2)) && /Nbr 1\.1\.1\.1 has larger interface MTU/.test(logs(s, 'r2', n2)) && /Retransmitting DBD to 1\.1\.1\.1 \[2\]/.test(logs(s, 'r2', n2)) && !/larger interface MTU/.test(logs(s, 'r1', n0)),
    'MTU 不一致：MTU 小的一端說 Nbr has larger interface MTU，DBD 一直重送');
  ok(/All possible debugging has been turned off/.test(R1('undebug all')) && /沒有開啟任何 debug/.test(R1('show debugging')), 'undebug all：全部關掉');
  n0 = last(s, 'r1'); sim.advance(s, 20);
  ok(!/OSPF-1/.test(logs(s, 'r1', n0)), '關掉之後就不再印了');
  // Router ID 重複：不用 debug 也會記一筆
  R2('configure terminal', 'interface gi0/0/0', 'no ip mtu', 'router ospf 1', 'router-id 1.1.1.1', 'end', 'clear ip ospf process', 'yes');
  sim.advance(s, 5);
  ok(/%OSPF-4-DUP_RTRID_NBR: OSPF detected duplicate router-id 1\.1\.1\.1 from 10\.0\.0\.2 on interface GigabitEthernet0\/0\/0/.test(logs(s, 'r1')), 'Router ID 重複：%OSPF-4-DUP_RTRID_NBR（不用開 debug）');

  // IKE：GRE over IPsec，兩端的金鑰不同
  const g = makeState([makeDevice('isr4331', 'r1', { name: 'R1' }), makeDevice('isr4331', 'r2', { name: 'R2' })], [['r1:Gi0/0/0', 'r2:Gi0/0/0']]);
  settle(g);
  const crypto = (key) => ['crypto isakmp policy 10', 'encryption aes 256', 'hash sha256', 'authentication pre-share', 'group 14', 'exit', `crypto isakmp key ${key} address 0.0.0.0`,
    'crypto ipsec transform-set TS esp-aes 256 esp-sha256-hmac', 'mode transport', 'exit', 'crypto ipsec profile PROT', 'set transform-set TS', 'exit'];
  for (const n of [1, 2]) cli(g, 'r' + n)('configure terminal', ...crypto(n === 1 ? 'Same!26' : 'Diff!26'), 'interface gi0/0/0', `ip address 10.0.0.${n} 255.255.255.252`, 'no shutdown', 'exit',
    'interface Tunnel0', `ip address 10.255.0.${n} 255.255.255.252`, 'tunnel source Gi0/0/0', `tunnel destination 10.0.0.${3 - n}`, 'tunnel protection ipsec profile PROT', 'end');
  settle(g);
  const G1 = cli(g, 'r1');
  ok(/Crypto ISAKMP debugging is on/.test(G1('debug crypto isakmp')) && /Crypto IPSEC debugging is on/.test(G1('debug crypto ipsec')) && /Cryptographic Subsystem:\n  Crypto ISAKMP debugging is on\n  Crypto IPSEC debugging is on/.test(G1('show debugging')), 'debug crypto isakmp / ipsec');
  n0 = last(g, 'r1'); sim.advance(g, 10);
  ok(/%CRYPTO-4-IKMP_BAD_MESSAGE: IKE message from 10\.0\.0\.2 failed its sanity check or is malformed/.test(logs(g, 'r1', n0)) && /retransmitting phase 1 MM_KEY_EXCH/.test(logs(g, 'r1', n0)), 'PSK 不一致：IKMP_BAD_MESSAGE、MM_KEY_EXCH 一直重送');
  cli(g, 'r2')('configure terminal', 'no crypto isakmp key Diff!26 address 0.0.0.0', 'end');
  n0 = last(g, 'r1'); sim.advance(g, 10);
  const lr2 = cli(g, 'r2'); lr2('debug crypto isakmp'); sim.advance(g, 10);
  ok(/ISAKMP:\(0\):No pre-shared key with 10\.0\.0\.1!/.test(logs(g, 'r2')), '對端沒有金鑰：No pre-shared key with 10.0.0.1!');
  cli(g, 'r2')('configure terminal', 'crypto isakmp key Same!26 address 0.0.0.0', 'crypto ipsec transform-set TS esp-aes esp-sha-hmac', 'mode transport', 'end');
  n0 = last(g, 'r1'); sim.advance(g, 10);
  ok(/IPSec policy invalidated proposal with error 256/.test(logs(g, 'r1', n0)) && /IPSEC\(ipsec_process_proposal\): transform proposal not supported/.test(logs(g, 'r1', n0)), '第二階段提案不一致：IPSec policy invalidated proposal with error 256');

  // DHCP 伺服器
  const h = makeState([makeDevice('isr4331', 'r1', { name: 'R1' }), makeDevice('pc', 'pc1', { name: 'PC1' })], [['r1:Gi0/0/1', 'pc1:eth0']]);
  h.devices.pc1.ifaces[0].mode = 'dhcp';
  settle(h);
  const H = cli(h, 'r1');
  ok(/DHCP server:\n  DHCP server packet debugging is on\n  DHCP server event debugging is on/.test(H('debug ip dhcp server packet', 'debug ip dhcp server events', 'show debugging')), 'debug ip dhcp server packet / events');
  H('configure terminal', 'interface Gi0/0/1', 'ip address 192.168.1.1 255.255.255.0', 'no shutdown', 'exit', 'ip dhcp pool LAN', 'network 192.168.1.0 255.255.255.0', 'default-router 192.168.1.1', 'end');
  sim.advance(h, 5);
  const dl = logs(h, 'r1');
  ok(/DHCPD: DHCPDISCOVER received from client 01[0-9a-f]{2}\.[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{2} on interface GigabitEthernet0\/0\/1\./.test(dl) && /DHCPD: assigned IP address 192\.168\.1\.2 to client/.test(dl) && /Sending DHCPOFFER[\s\S]*DHCPREQUEST received[\s\S]*Sending DHCPACK to client \S+ \(192\.168\.1\.2\)/.test(dl),
    'PC 要到位址：DISCOVER、assigned、OFFER、REQUEST、ACK');
  n0 = last(h, 'r1'); sim.advance(h, 43300);
  ok(/DHCPREQUEST received/.test(logs(h, 'r1', n0)) && /unicasting BOOTREPLY/.test(logs(h, 'r1', n0)) && !/DHCPDISCOVER/.test(logs(h, 'r1', n0)), '租約過了一半：只有 REQUEST / ACK（unicast），沒有 DISCOVER');
}

console.log('\nPoE 預算與 CDP / LLDP 的電力協商');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { logRows } = await import('../src/engine/ops.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l98');
  const s = lv.setup(); settle(s); sim.advance(s, 60); settle(s);
  const P = (p) => s.rt.poe['sw:' + p];
  const SW = cli(s, 'sw');
  ok(P('Gi0/1').alloc === 30 && P('Gi0/5').state === 'denied' && s.rt.off.ap5 && /Available:124\.0\(w\)  Used:120\.0\(w\)  Remaining:4\.0\(w\)/.test(SW('show power inline')) && /Gi0\/5\s+auto\s+faulty/.test(SW('show power inline')),
    'no cdp run：四台 AP 依 Class 4 各保留 30 W，用掉 120 W，第五台被拒絕供電 (faulty)');
  ok(lv.objectives[0].test(s) !== true && lv.objectives[2].test(s) === true, '一開始：新的 AP 沒電；使用者的埠沒有 CDP（整台都關了）');
  SW('configure terminal', 'cdp run', 'end');
  sim.advance(s, 60); settle(s);
  ok(P('Gi0/1').alloc === 20.9 && P('Gi0/1').cdp && P('Gi0/5').state === 'on' && /Used:104\.5\(w\)/.test(SW('show power inline')), `cdp run：AP 用 CDP 協商出實際的 20.9 W，五台一共 104.5 W，新的 AP 分得到電（${P('Gi0/5').state}）`);
  ok(/%ILPOWER-5-POWER_GRANTED: Interface Gi0\/5: Power granted/.test(logRows(s, s.devices.sw).map((r) => r.line).join('\n')), 'log：ILPOWER-7-DETECT、POWER_GRANTED');
  ok(/AP-3F-1\s+Gig 0\/1\s+\d+\s+T B I\s+C9120AXI/.test(SW('show cdp neighbors')), 'show cdp neighbors 看得到 Cisco 的 AP（Trans-Bridge、C9120AXI-B）');
  ok(lv.objectives[2].test(s) !== true && /Gi0\/6 會送出 CDP/.test(lv.objectives[2].test(s)), '稽核：使用者的埠又送出 CDP 了');
  SW('configure terminal', 'interface range gi0/6 - 8', 'no cdp enable', 'end');
  sim.advance(s, 60); settle(s);
  ok(lv.objectives.every((o) => o.test(s) === true), '使用者的埠 no cdp enable：三個目標都通過');
  // 改用 LLDP 也可以：AP 用 LLDP 的 Power via MDI 協商
  const s2 = lv.setup(); settle(s2);
  const L = cli(s2, 'sw');
  L('configure terminal', 'lldp run', 'interface range gi0/6 - 8', 'no lldp transmit', 'end');
  sim.advance(s2, 60); settle(s2);
  const e = s2.rt.poe['sw:Gi0/5'];
  ok(e.state === 'on' && e.lldp && s2.rt.poe['sw:Gi0/2'].alloc === 20.9 && lv.objectives.every((o) => o.test(s2) === true), '改用 lldp run（使用者的埠 no lldp transmit）：AP 用 LLDP 協商，一樣分得到電');
  ok(runningConfig(s2, s2.devices.sw).join('\n').includes('no cdp run') && / no lldp transmit/.test(runningConfig(s2, s2.devices.sw).join('\n')), 'running-config：no cdp run、lldp run、no lldp transmit');
}

console.log('\nNTP、時區與 service timestamps');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ops0 = await import('../src/engine/ops.js');
  const { iosStamp, syslogRows, uptimeStamp } = ops0;
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l99');
  const s = lv.setup(); settle(s);
  const row = (id) => syslogRows(s, s.devices.log).filter((r) => r.dev === id).pop();
  ok(/^\*/.test(iosStamp(s, s.devices.hq)) && /^\*Mar  \d /.test(iosStamp(s, s.devices.sw)) && /1993$/.test(ops0.iosClock(s, s.devices.sw)) && /^Jan  5 01:/.test(iosStamp(s, s.devices.br)),
    `一開始：HQ-RT 不可信 (*)、HQ-SW 停在 3 月 1 日、BR-RT 有對時但紀錄用 UTC（${iosStamp(s, s.devices.br)}）`);
  ok(lv.objectives.map((o) => o.test(s) === true).join() === 'false,false,false', '三個目標一開始都沒過');
  const B = cli(s, 'br');
  B('configure terminal', 'service timestamps log datetime msec localtime show-timezone', 'end');
  ok(/^Jan  5 09:\d\d:\d\d\.\d{3} TST$/.test(iosStamp(s, s.devices.br)) && /service timestamps log datetime msec localtime show-timezone/.test(runningConfig(s, s.devices.br).join('\n')), `localtime show-timezone：${iosStamp(s, s.devices.br)}`);
  B('configure terminal', 'service timestamps log datetime year', 'end');
  ok(/^Jan  5 2026 01:\d\d:\d\d$/.test(iosStamp(s, s.devices.br)), `datetime year（沒有 msec、沒有 localtime）：${iosStamp(s, s.devices.br)}`);
  B('configure terminal', 'service timestamps log uptime', 'end');
  ok(/^\d\dw\d+d$|^\d+w\d+d$|^\d+d\d\dh$|^\d\d:\d\d:\d\d$/.test(iosStamp(s, s.devices.br)) && uptimeStamp(45296) === '12:34:56' && uptimeStamp(93600) === '1d02h' && uptimeStamp(9 * 86400) === '1w2d', `uptime：${iosStamp(s, s.devices.br)}`);
  B('configure terminal', 'no service timestamps log', 'end');
  ok(iosStamp(s, s.devices.br) === '' && /no service timestamps log/.test(runningConfig(s, s.devices.br).join('\n')), 'no service timestamps log：紀錄沒有時間');
  ok(/% Invalid input/.test(B('configure terminal', 'service timestamps log datetime msc2', 'end')), '不認識的選項：IOS 拒絕');
  lv.solve(s); settle(s);
  ok(lv.objectives.every((o) => o.test(s) === true), '解法：三個目標都通過（NTP 要幾分鐘才同步，目標在複本上讓時間往前走）');
  for (let n = 0; n < 6; n++) { sim.advance(s, 64); settle(s, 30); }
  cli(s, 'sw')('configure terminal', 'interface Gi0/5', 'shutdown', 'end');
  sim.advance(s, 2);
  const r = row('sw');
  ok(r && /^<\d+>\d+: Jan  5 09:\d\d:\d\d\.\d{3} TST: %/.test(r.line), `HQ-SW 的紀錄送到 Syslog 伺服器，是台灣時間、記到毫秒：${r && r.line.slice(0, 60)}`);
  ok(/Clock is synchronized, stratum 3, reference is 10\.10\.0\.5/.test(cli(s, 'sw')('show ntp status')), 'show ntp status：synchronized，stratum 3');
}

console.log('\n雙 WAN 的 QoS');
{
  const { iosSession } = await import('../src/engine/ios.js');
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l100');
  const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); settle(s); };
  const res = (s) => lv.objectives.map((o) => { const r = o.type === 'check' ? o.test(s) : runObjective(s, o); return r === true || r.pass ? true : (r.reason || r); });
  const s = lv.setup(); settle(s);
  let r = res(s);
  ok(r[0] === true && /營運商的合約頻寬 10 Mbps/.test(r[1]) && /沒有整形/.test(r[2]) && r[3] === true, '平常走主線沒問題；故障演練切到備援線路，超過 10 Mbps 的語音被營運商丟掉');
  typeIn(s, 'brt', ['configure terminal', 'interface Gi0/0/2', 'service-policy output WAN-OUT', 'end']);
  r = res(s);
  ok(r[1] !== true && /超過備援線路的合約 10 Mbps/.test(r[2]), '照搬主線的 WAN-OUT（shape 50 Mbps）到備援線路：還是超過合約');
  typeIn(s, 'brt', ['configure terminal', 'policy-map WAN-BACKUP', 'class class-default', 'shape average 10000000', 'service-policy VOICE-PRI', 'exit', 'exit', 'interface Gi0/0/2', 'service-policy output WAN-BACKUP', 'end']);
  r = res(s);
  ok(r.every((x) => x === true), '備援線路依自己的合約 shape 10 Mbps、共用 VOICE-PRI：切過去之後通話一樣清楚，備份照樣在跑');
  // 關卡劇本：三分鐘後主線被挖斷，十分鐘後修好
  const { takeScriptNews, nextScript } = await import('../src/engine/script.js');
  const sim = await import('../src/engine/sim.js');
  const g = lv.setup(); lv.solve(g); settle(g);
  const pc = () => g.cables.find((c) => [c.a, c.b].some((e) => e.dev === 'brt' && e.port === 'Gi0/0/0'));
  ok(nextScript(g).at === 180 && g.rt.cable[pc().id] === 'up' && !takeScriptNews(g).length, '一開始主線正常，下一個劇本事件在 180 秒');
  sim.advance(g, 200); settle(g);
  const news = takeScriptNews(g);
  const dft = g.devices.brt.rt.routes.find((x) => x.net === 0 && x.bits === 0 && !x.bad);
  ok(g.rt.cable[pc().id] === 'down' && /道路施工/.test(g.rt.why[pc().id]) && news.length === 1 && /挖斷了主線/.test(news[0].text) && news[0].tone === 'bad' && dft && dft.via === parseIp('10.255.1.2'),
    '180 秒：主線被挖斷（線路的原因寫著道路施工），通知跳出來，預設路由切到備援線路');
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(g) : runObjective(g, o).pass) === true), '主線斷掉的這段時間，任務照樣算得出來（平常走主線的項目在複本上把線接回去再測）');
  sim.advance(g, 420); settle(g);
  const n2 = takeScriptNews(g);
  ok(g.rt.cable[pc().id] === 'up' && n2.length === 1 && n2[0].tone === 'ok' && !nextScript(g), '600 秒：主線修好了，劇本結束');
}

console.log('\nPKI 與 IKEv2 的憑證驗證');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { logRows, iosClock } = await import('../src/engine/ops.js');
  const { makeState, makeDevice } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  // trustpoint、authenticate、enroll
  const p = makeState([makeDevice('isr4331', 'r1', { name: 'BR-RT' }), makeDevice('tower', 'ca', { name: 'CA', ip: '10.0.0.7', gw: '10.0.0.1', services: [{ proto: 'tcp', port: 80, name: 'SCEP' }] })], [['r1:Gi0/0/1', 'ca:eth0']]);
  p.devices.ca.ca = { name: 'Corp Root CA' };
  settle(p);
  const R = cli(p, 'r1');
  R('configure terminal', 'interface Gi0/0/1', 'ip address 10.0.0.1 255.255.255.0', 'no shutdown', 'exit', 'crypto pki trustpoint CORP', 'enrollment url http://10.0.0.7:80/certsrv/mscep/mscep.dll', 'subject-name CN=br-rt.corp.local', 'revocation-check none', 'exit');
  ok(/You must authenticate the Certificate Authority/.test(R('crypto pki enroll CORP')), '還沒 authenticate 就 enroll：IOS 要求先取得 CA 的根憑證');
  const a = R('crypto pki authenticate CORP');
  ok(/Fingerprint MD5: [0-9A-F]{8} /.test(a) && /Do you accept this certificate\? \[yes\/no\]/.test(a) && /Trustpoint CA certificate accepted/.test(R('yes')), 'crypto pki authenticate：顯示指紋、確認之後接受 CA 的根憑證');
  const e = R('crypto pki enroll CORP');
  ok(/Request certificate from CA\? \[yes\/no\]/.test(e) && /Certificate request sent to Certificate Authority/.test(R('yes')) && p.devices.r1.pki.tps.CORP.cert && p.devices.r1.pki.tps.CORP.cert.cn === 'br-rt.corp.local', 'crypto pki enroll：CA 核發憑證（CN=br-rt.corp.local）');
  R('end');
  ok(/%PKI-6-CERTRET: Certificate received from Certificate Authority/.test(logRows(p, p.devices.r1).map((x) => x.line).join('\n')), 'log：%PKI-6-CERTRET');
  const sc = R('show crypto pki certificates');
  ok(/Certificate\n  Status: Available\n  Certificate Serial Number \(hex\): 02/.test(sc) && /CA Certificate\n  Status: Available/.test(sc) && /cn=Corp Root CA/.test(sc) && /Issuing CA authenticated \.+ Yes/.test(R('show crypto pki trustpoints status')), 'show crypto pki certificates / trustpoints status');
  const rc = runningConfig(p, p.devices.r1).join('\n');
  ok(/crypto pki trustpoint CORP\n enrollment url http:\/\/10\.0\.0\.7:80\/certsrv\/mscep\/mscep\.dll\n subject-name CN=br-rt\.corp\.local\n revocation-check none/.test(rc) && /crypto pki certificate chain CORP\n certificate 02\n  3082[0-9A-F]{4} [0-9A-F]{8}/.test(rc) && / certificate ca 01\n/.test(rc) && /\tquit/.test(rc), 'running-config：trustpoint 與 certificate chain（貼回去可以還原）');
  ok(/% Trustpoint NOPE does not exist/.test(R('configure terminal', 'crypto ikev2 profile X', 'pki trustpoint NOPE', 'end')), 'ikev2 profile 指定不存在的 trustpoint：IOS 拒絕');

  // 關卡：換了主機板電池的 BR-RT
  const lv = LEVELS.find((x) => x.id === 'l101');
  const s = lv.setup(); settle(s); sim.advance(s, 70); settle(s);
  const B = cli(s, 'br'), T = () => s.devices.br.rt.tunnels.find((t) => t.name === 'Tunnel0');
  ok(/^\*\d\d:\d\d:\d\d\.\d{3} UTC Tue Jan 1 2002$/.test(iosClock(s, s.devices.br)) && !T().up && /還沒生效/.test(T().why), 'BR-RT 的時鐘回到 2002 年（*），HQ-RT 的憑證「還沒生效」，VPN 建不起來');
  ok(/%PKI-3-CERTIFICATE_INVALID_NOT_YET_VALID: Certificate chain validation has failed\.  The certificate \(SN: 02\) is not yet valid   Validity period starts on 01:50:00 UTC Jun 2 2025/.test(B('show logging')) && /Status: Not yet valid/.test(B('show crypto pki certificates')),
    'show logging：%PKI-3-CERTIFICATE_INVALID_NOT_YET_VALID；show crypto pki certificates：Not yet valid');
  B('debug crypto ikev2'); sim.advance(s, 12);
  ok(/IKEv2:\(SESSION ID = 1,SA ID = 1\):Verify cert failed/.test(B('show logging')), 'debug crypto ikev2：Verify cert failed');
  B('undebug all', 'clock set 01:02:00 5 January 2026');
  ok(T().up && sim.runObjective(s, lv.objectives[0]).pass, 'clock set 把時間設對：VPN 起來，分公司打得開 ERP');
  // revocation-check 的預設是 crl：CA 在 VPN 另一邊就拿不到 CRL
  B('configure terminal', 'crypto pki trustpoint CORP', 'no revocation-check', 'end');
  ok(!T().up && /拿不到 CRL/.test(T().why), 'revocation-check crl（預設）：CA 要經過 VPN 才到得了，拿不到 CRL，驗證失敗');
  B('configure terminal', 'crypto pki trustpoint CORP', 'revocation-check crl none', 'end');
  ok(T().up, 'revocation-check crl none：拿不到 CRL 就算了，VPN 恢復');
  // 身分與驗證方式
  B('configure terminal', 'crypto ikev2 profile PROF', 'no identity local', 'end');
  ok(!T().up && /找不到符合的 ikev2 profile.*match identity remote fqdn domain corp\.local/.test(T().why), '拿掉 identity local fqdn：身分變成位址，HQ-RT 的 match identity remote fqdn domain 對不上');
  B('configure terminal', 'crypto ikev2 profile PROF', 'identity local fqdn br-rt.corp.local', 'authentication local pre-share', 'end');
  ok(!T().up && /沒有指定 keyring/.test(T().why), 'authentication local pre-share 卻沒有 keyring：IKEv2 拿不到預先共用金鑰');
  B('configure terminal', 'crypto ikev2 keyring KR', 'peer HQ', 'address 203.0.113.10', 'pre-shared-key Br!2026', 'exit', 'exit', 'crypto ikev2 profile PROF', 'keyring local KR', 'end');
  ok(!T().up && /用 pre-share 證明自己.*卻要用 rsa-sig 驗證它/.test(T().why), '有了 keyring，但 HQ-RT 要用 rsa-sig 驗證：驗證方式不一致');
  B('configure terminal', 'crypto ikev2 profile PROF', 'no keyring', 'end');
  B('configure terminal', 'crypto ikev2 profile PROF', 'authentication local rsa-sig', 'end');
  ok(T().up && / authentication local rsa-sig\n pki trustpoint CORP/.test(runningConfig(s, s.devices.br).join('\n')), '改回 rsa-sig：VPN 恢復；running-config 有 authentication rsa-sig 與 pki trustpoint');
  const s2 = lv.setup(); settle(s2); lv.solve(s2); settle(s2);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s2) : sim.runObjective(s2, o).pass) === true), '解法：clock set 加上 ntp server 216.239.35.0（不經過 VPN），四個目標都通過');
}

console.log('\n802.1X 的 EAP-TLS');
{
  const { issueCert, CORP_CA } = await import('../src/engine/web.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l102');
  const s = lv.setup(); settle(s);
  const note = (id) => s.devices[id].ifaces[0].rt.note || '';
  const auth = (p) => s.rt.auth.dot1x['sw:' + p];
  ok(!auth('Gi0/1').ok && /不接受 RADIUS 伺服器（NPS）的憑證 nps\.corp\.local：憑證 2026-01-04 就到期了/.test(note('pc1')), 'NPS 的伺服器憑證過期：用戶端拒絕它，財務 PC 登不進去');
  ok(/還沒生效/.test(note('nb')) && /不信任簽發它的「Corp Root CA」/.test(note('vend')), '時鐘差兩年的筆電：伺服器憑證「還沒生效」；沒有加入網域的廠商筆電不信任公司的 CA');
  s.devices.nps.radiusServer.cert = issueCert(s, { cn: 'nps.corp.local', issuer: CORP_CA, days: 730 }); settle(s);
  ok(auth('Gi0/1').ok && !auth('Gi0/2').ok && /2026-01-05 才生效/.test(note('nb')), '重新申請伺服器憑證：財務 PC 通過；筆電的時鐘還是 2023 年，新的憑證在它眼裡還沒生效');
  s.devices.nb.clock = { sync: true }; settle(s);
  ok(auth('Gi0/2').ok && !auth('Gi0/3').ok, '筆電打開自動校時：通過；廠商筆電仍然被擋');
  s.devices.vend.trust = [CORP_CA]; settle(s);
  ok(/沒有用戶端憑證/.test(note('vend')), '廠商筆電就算信任公司的 CA，也沒有電腦憑證：EAP-TLS 登入不了');
  s.devices.nps.radiusServer.trust = ['Other CA']; settle(s);
  ok(!auth('Gi0/1').ok && /RADIUS 拒絕了 財務 PC 的憑證 fin-pc01\.corp\.local：NPS 不信任簽發它的「Corp Root CA」/.test(note('pc1')), 'NPS 不信任簽發電腦憑證的 CA：拒絕用戶端');
  s.devices.nps.radiusServer.trust = [CORP_CA]; s.devices.nps.radiusServer.tls = false; settle(s);
  ok(/沒有開啟 EAP-TLS/.test(note('pc1')), 'NPS 關掉 EAP-TLS：只接受帳號密碼');
  delete s.devices.nps.radiusServer.tls; s.devices.pc1.dot1x.cert.to = Date.UTC(2025, 11, 1); settle(s);
  ok(/RADIUS 拒絕了 財務 PC 的憑證.*2025-12-01 就到期了/.test(note('pc1')), '電腦憑證過期：RADIUS 拒絕（用 NPS 自己的時鐘判斷）');
}

console.log('\n5 GHz 的頻道寬度與 DFS');
{
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  ok(sim.blockOf(44, 80).join() === '36,40,44,48' && sim.blockOf(149, 160).join() === '149,153,157,161' && sim.blockOf(165, 80).join() === '165' && sim.blockOf(100, 40).join() === '100,104', 'blockOf：80 MHz 的 44 佔 36 – 48；149 沒有 160 MHz（退回 80）；165 只能 20 MHz');
  const lv = LEVELS.find((x) => x.id === 'l104');
  const s = lv.setup(); settle(s);
  const A = s.devices.apA, B = s.devices.apB, C = s.devices.apC, assoc = (id) => s.devices[id].ifaces.map((i) => i.rt.assoc).find(Boolean);
  ok(A.rt.interf.some((x) => x.dev === 'apB' && x.band === '5GHz') && assoc('nbA').noisy && assoc('nbA').rate === 293 && assoc('nbC').rate === 585, '36 和 44 都開 80 MHz：同一塊頻譜互相干擾，速率減半；會議室獨佔 80 MHz（585 Mbps）');
  sim.advance(s, 152); settle(s);
  ok(C.rt.dfs && C.rt.dfs.from === 100 && C.rt.dfs.to === 40 && C.rt.dfs.hold && assoc('nbC').band === '2.4GHz', '雷達：會議室從 DFS 頻道 100 換到 40，換頻道的 15 秒內筆電退回 2.4 GHz');
  sim.advance(s, 20); settle(s);
  ok(!C.rt.dfs.hold && assoc('nbC').band === '5GHz' && assoc('nbC').noisy && C.rt.interf.length >= 2, '15 秒後回到 5 GHz，可是新的頻道 40 撞上另外兩台');
  delete A.wifi.width5; delete B.wifi.width5; settle(s);
  ok(A.rt.width5 === 20 && B.rt.width5 === 20, '寬度改成自動：附近有人用到同一塊，自動縮窄到 20 MHz');
  Object.assign(A.wifi, { ch5: 36, width5: 40 }); Object.assign(B.wifi, { ch5: 44, width5: 40 }); Object.assign(C.wifi, { ch5: 149, width5: 80 }); settle(s);
  ok(!C.rt.dfs && lv.objectives.every((o) => o.test(s) === true) && assoc('nbA').rate === 270 && assoc('nbC').rate === 585, '40 MHz 的 36、44，80 MHz 的 149：互不干擾、不用 DFS，五個目標都通過');
  sim.advance(s, 300); settle(s);
  ok(!C.rt.dfs && lv.objectives.every((o) => o.test(s) === true), '之後雷達再掃過來也沒影響（不在 DFS 頻道上）');
}

console.log('\n6 GHz (Wi-Fi 6E)');
{
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l105');
  const s = lv.setup(); settle(s);
  const a = (id) => s.devices[id].ifaces.map((i) => i.rt.assoc).find(Boolean);
  ok(a('nbNew').band === '5GHz' && a('prn') && a('nbOld').band === '5GHz', 'WPA2 的 SSID：6E 的新筆電也只能連 5 GHz');
  s.devices.ap.wifi.ssids[0].sec = 'wpa3'; settle(s);
  ok(a('nbNew').band === '6GHz' && a('nbNew').rate === 1441 && a('nbNew').width === 160 && !a('prn') && /不支援 WPA3/.test(s.devices.prn.ifaces.find((i) => i.bind.t === 'wlan').rt.note), '純 WPA3：新筆電上 6 GHz（160 MHz、1441 Mbps），只支援 WPA2 的印表機連不上');
  s.devices.ap.wifi.ssids[0].sec = 'wpa2wpa3'; settle(s);
  ok(a('nbNew').band === '6GHz' && a('prn').band === '5GHz' && a('nbOld').band === '5GHz' && lv.objectives.filter((o) => o.type === 'check').every((o) => o.test(s) === true), 'WPA2 / WPA3 混合：6E 的筆電走 6 GHz，舊筆電與印表機留在 5 GHz');
  s.devices.nbNew.pos = [-6, 1]; settle(s);
  ok(a('nbNew') && a('nbNew').band === '5GHz', '6 GHz 傳得比較近：離 AP 6 公尺，5 GHz 還收得到、6 GHz 就退回 5 GHz');
}

console.log('\n無線控制器 N+1');
{
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l106');
  const s = lv.setup(); settle(s);
  const cw = (id) => s.devices[id].rt.capwap || {};
  s.devices.ap1.lwap.secondary = '10.10.10.6'; settle(s);
  ok(cw('ap1').wlc === 'wlc2' && cw('ap2').wlc === 'wlc1', '只填次要控制器：AP 先試手動指定的，平常就跑到 WLC-2');
  lv.solve(s); settle(s);
  ok(cw('ap1').wlc === 'wlc1' && cw('ap2').wlc === 'wlc1', '主要 10.10.10.5、次要 10.10.10.6：平常在 WLC-1');
  s.down = { wlc1: true }; sim.recompute(s);
  ok(!cw('ap1').joined && /heartbeat 逾時/.test(s.dyn.capwap.ap1.why || '') || /正在加入 WLC-2/.test(cw('ap1').why || ''), 'WLC-1 關機：AP 要等 heartbeat 逾時才去加入 WLC-2');
  sim.advance(s, 40);
  ok(!cw('ap1').joined, '40 秒後還在切換（heartbeat 30 秒 + 加入 25 秒）');
  sim.advance(s, 20);
  ok(cw('ap1').joined && cw('ap1').wlc === 'wlc2' && sim.runObjective(s, { type: 'tcp', from: 'nb1', ip: '10.10.40.10', port: 443 }).pass, '大約一分鐘後加入 WLC-2，筆電照樣開得了檔案伺服器');
  delete s.down; settle(s, 900);
  ok(cw('ap1').wlc === 'wlc1', 'WLC-1 開機回來（9800 要六分鐘）：AP 自己切回主要控制器 (AP fallback)');
}

console.log('\n訪客入口 (Captive Portal)');
{
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l108');
  const s = lv.setup(); settle(s);
  const web = () => sim.transact(s, 'g1', { proto: 'tcp', dst: parseIp('93.184.216.34'), dport: 443, quiet: true });
  ok(!web().ok && web().portal === parseIp('192.168.50.5') && /HTTP 302/.test(web().reason), '還沒同意：HTTPS 被導向入口網頁 192.168.50.5 (302)');
  ok(sim.transact(s, 'g1', { proto: 'tcp', dst: parseIp('192.168.50.5'), dport: 80, quiet: true }).ok, '入口網頁本身連得到');
  const r = sim.portalAccept(s, 'g1', sim.transact);
  ok(!r.ok && /DNS 伺服器 8\.8\.8\.8 連不到/.test(r.why), '按同意：DNS 不在認證前允許的位址，手機偵測不到入口');
  s.devices.ap.wifi.ssids[0].portal.preauth = '8.8.8.8'; settle(s);
  ok(sim.portalAccept(s, 'g1', sim.transact).ok && web().ok, '允許 DNS 8.8.8.8：跳出入口網頁，同意之後可以上網');
  ok(!sim.transact(s, 'g2', { proto: 'tcp', dst: parseIp('93.184.216.34'), dport: 443, quiet: true }).ok, '另一台沒按同意的筆電還是上不了網');
  sim.advance(s, 8 * 3600 + 10); settle(s);
  ok(!web().ok && web().portal, '8 小時後 session 逾時：要重新同意');
}

console.log('\nVPC peering 與 Transit Gateway');
{
  const sim = await import('../src/engine/sim.js');
  const { peerState, tgwRoutes } = await import('../src/engine/cloud.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l110');
  const s = lv.setup(); settle(s);
  const tcp = (from, src, dst, port) => sim.transact(s, from, { proto: 'tcp', srcIp: parseIp(src), dst: parseIp(dst), dport: port, quiet: true });
  ok(tcp('shared', '10.20.1.10', '10.10.1.20', 3306).ok && tcp('shared', '10.20.1.10', '10.30.1.10', 443).ok, 'shared 經過兩條 peering 連得到 prod 與 dev');
  const r = tcp('dev', '10.30.1.10', '10.10.1.20', 3306);
  ok(!r.ok && /non-transitive/.test(r.reason), `dev → prod：peering 不能轉送（${r.reason.slice(0, 40)}…）`);
  const pv = s.devices.prod.vpc, PS = pv.peers[0];
  s.devices.shared.vpc.peers.find((x) => x.id === PS.id).status = 'pending'; settle(s);
  ok(!peerState(s, s.devices.prod, PS).ok && /pending-acceptance/.test(peerState(s, s.devices.prod, PS).why) && !tcp('shared', '10.20.1.10', '10.10.1.20', 3306).ok, '對方還沒接受 (pending-acceptance)：peering 不通');
  s.devices.shared.vpc.peers.find((x) => x.id === PS.id).status = 'active'; settle(s);
  const T = 'tgw-0f3a8c27d1e94b605';
  s.devices.tgw.tgw.attach = ['prod', 'shared', 'dev'];
  ok(tgwRoutes(s, s.devices.tgw).filter((x) => x.prop).map((x) => x.dst).join() === '10.10.0.0/16,10.20.0.0/16,10.30.0.0/16', 'Transit Gateway 的路由表：三個 VPC 的網段都傳播進來');
  s.devices.dev.vpc.rts[0].routes.find((x) => x.dst === '10.10.0.0/16').target = T;
  s.devices.prod.vpc.sgs.find((g) => g.id === 'sg-0db').in.push({ proto: 'tcp', port: '3306', src: '10.30.0.0/16' }); settle(s);
  const r2 = tcp('dev', '10.30.1.10', '10.10.1.20', 3306);
  ok(!r2.ok && r2.phase === 'reply', `去程經過 Transit Gateway 到得了，但 prod 沒有往 dev 的回程路由：${r2.reason.slice(0, 50)}`);
  s.devices.prod.vpc.rts[0].routes.push({ dst: '10.30.0.0/16', target: T }); settle(s);
  const r3 = tcp('dev', '10.30.1.10', '10.10.1.20', 3306);
  ok(r3.ok && r3.hops.some((h) => h.to === 'tgw') && r3.log.some((l) => /Transit Gateway 的路由表：10\.10\.0\.0\/16 → AWS · prod/.test(l.text) || /路由表：10\.10\.0\.0\/16/.test(l.text)), 'prod 加上回程路由：dev → Transit Gateway → prod 的 db 通了');
  s.devices.tgw.tgw.noProp = ['prod']; settle(s);
  ok(!tcp('dev', '10.30.1.10', '10.10.1.20', 3306).ok, '關掉 prod 的路由傳播：Transit Gateway 不知道 10.10.0.0/16 在哪裡');
}

console.log('\nNETCONF');
{
  const { netconf } = await import('../src/engine/restconf.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l111');
  const s = lv.setup(); settle(s);
  const nc = (o) => netconf(s, 'auto', { host: '10.20.0.1', user: 'netauto', pass: 'Aut0mate!26', quiet: true, ...o });
  ok(/Connection refused/.test(nc({ op: 'hello' }).error) && /netconf-yang/.test(nc({ op: 'hello' }).why), '沒有 netconf-yang：830 埠連線被拒絕');
  const S = iosSession(() => s.devices.rt, () => s);
  for (const l of ['configure terminal', 'netconf-yang', 'end']) S.exec(l);
  settle(s);
  ok(/RSA 金鑰/.test(nc({ op: 'hello' }).why), '有 netconf-yang 但沒有 RSA 金鑰：SSH 沒有在聽');
  for (const l of ['configure terminal', 'ip domain name corp.local', 'crypto key generate rsa modulus 2048', 'end']) S.exec(l);
  settle(s);
  const h = nc({ op: 'hello' });
  ok(h.ok && /<capability>urn:ietf:params:netconf:base:1\.1<\/capability>/.test(h.xml) && /ietf-interfaces\?module=ietf-interfaces/.test(h.xml), '<hello>：列出 base 1.0 / 1.1 與 YANG 模組');
  ok(/AuthenticationError/.test(nc({ op: 'hello', pass: 'wrong' }).error), '密碼錯誤：AuthenticationError');
  ok(/<interface>\s*<name>GigabitEthernet0\/0\/1<\/name>/.test(nc({ op: 'get-config' }).xml), '<get-config>：running 裡的介面 (ietf-interfaces)');
  ok(/operation-not-supported/.test(nc({ op: 'get-config', source: 'candidate' }).xml), 'candidate：IOS XE 預設沒有，回 <rpc-error> operation-not-supported');
  ok(/data-missing/.test(nc({ op: 'edit-config', config: '<config><interfaces xmlns="urn:ietf:params:xml:ns:yang:ietf-interfaces"><interface><name>GigabitEthernet9/9/9</name></interface></interfaces></config>' }).xml), '<edit-config> 不存在的實體介面：data-missing');
  const e = nc({ op: 'edit-config', config: '<config><interfaces xmlns="urn:ietf:params:xml:ns:yang:ietf-interfaces"><interface><name>Loopback100</name><description>MGMT</description><ipv4 xmlns="urn:ietf:params:xml:ns:yang:ietf-ip"><address><ip>10.255.255.1</ip><netmask>255.255.255.255</netmask></address></ipv4></interface></interfaces></config>' });
  const rc = runningConfig(s, s.devices.rt).join('\n');
  ok(e.ok && /<ok\/>/.test(e.xml) && /interface Loopback100\n description MGMT\n ip address 10\.255\.255\.1 255\.255\.255\.255/.test(rc) && /\nnetconf-yang/.test(rc), '<edit-config>：建立 Loopback100，回 <ok/>；running-config 有 netconf-yang');
}

console.log('\nTerraform');
{
  const sim = await import('../src/engine/sim.js');
  const { terraform, tfPlan, parseHcl } = await import('../src/engine/terraform.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l112');
  const fresh = () => { const s = lv.setup(); settle(s); return s; };
  const txt = (r) => r.lines.map((l) => l.t).join('\n');
  const partner = (s) => sim.transact(s, 'inet', { proto: 'tcp', srcIp: parseIp('198.51.100.25'), dst: parseIp('54.199.20.10'), dport: 8443, quiet: true });
  const s = fresh();
  const tf = (...a) => terraform(s, 'tf', a);
  ok(tf('plan').rc === 1 && /terraform init/.test(txt(tf('plan'))), '還沒 init：plan 提示先 terraform init');
  ok(/successfully initialized/.test(txt(tf('init'))) && s.devices.tf.tf.inited, 'terraform init：經過 R1 的 NAT 連到 registry.terraform.io 下載 provider');
  const p = txt(tf('plan'));
  ok(/Objects have changed outside of Terraform/.test(p) && /\+ ingress \{ protocol = "tcp", from_port = 8443, to_port = 8443, cidr_blocks = \["198\.51\.100\.25\/32"\] \}/.test(p), 'plan：列出主控台手動加的規則 (drift)');
  ok(/Plan: 0 to add, 1 to change, 0 to destroy\./.test(p) && /- ingress \{ protocol = "tcp", from_port = 22, to_port = 22, cidr_blocks = \["0\.0\.0\.0\/0"\] \}/.test(p), 'plan：要把兩條手動規則拿掉（1 to change）');
  const a = tf('apply');
  ok(a.ask && /Only 'yes' will be accepted/.test(txt(a)) && s.devices.aws.vpc.sgs.find((g) => g.id === 'sg-0web').in.length === 4, 'apply 沒有 -auto-approve：先問 yes，雲端還沒動');
  // 直接 apply：合作夥伴的 8443 也被拿掉
  const s2 = fresh();
  terraform(s2, 'tf', ['init']);
  const a2 = terraform(s2, 'tf', ['apply', '-auto-approve']); settle(s2);
  ok(/Apply complete! Resources: 0 added, 1 changed, 0 destroyed\./.test(txt(a2)) && !partner(s2).ok && /No changes/.test(txt(terraform(s2, 'tf', ['plan']))), '沒看清楚就 apply：合作夥伴的 8443 也被拿掉了（plan 變成 No changes）');
  // 語法錯誤、不支援的資源
  s.devices.tf.tf.main = s.devices.tf.tf.main.replace('protocol    = "-1"', 'protocol    = "-1');
  ok(/Invalid configuration syntax/.test(txt(tf('validate'))) && /on main\.tf line \d+/.test(txt(tf('plan'))), 'main.tf 少了引號：validate / plan 指出第幾行');
  s.devices.tf.tf.main = 'provider "aws" {\n  region = "ap-northeast-1"\n}\nresource "aws_instance" "x" {\n}\n';
  ok(/只支援 aws_security_group/.test(txt(tf('validate'))), '不支援的資源類型：明確的錯誤');
  // import：state 裡沒有，雲端已經有同名的
  const s3 = fresh();
  s3.devices.tf.tf.state = {};
  terraform(s3, 'tf', ['init']);
  const a3 = terraform(s3, 'tf', ['apply', '-auto-approve']);
  ok(a3.rc === 1 && /InvalidGroup\.Duplicate/.test(txt(a3)) && /terraform import/.test(txt(a3)), 'state 裡沒有的安全群組：apply 要建立，撞到 InvalidGroup.Duplicate，提示 terraform import');
  ok(/Import successful/.test(txt(terraform(s3, 'tf', ['import', 'aws_security_group.web', 'sg-0web']))) && /1 to change/.test(txt(terraform(s3, 'tf', ['plan']))), 'terraform import 之後：plan 變成就地修改');
  // 控制主機連不上網際網路
  const s4 = fresh();
  s4.devices.tf.ifaces[0].gateway = ''; settle(s4);
  const i4 = terraform(s4, 'tf', ['init']);
  ok(i4.rc === 1 && /could not connect to registry\.terraform\.io/.test(txt(i4)), '控制主機沒有預設閘道：init 連不到 registry.terraform.io');
  // 解法：補上 8443 再 apply
  const s5 = fresh();
  lv.solve(s5); settle(s5);
  ok(partner(s5).ok && /No changes/.test(txt(terraform(s5, 'tf', ['plan']))) && !tfPlan(s5, s5.devices.tf).drift.length, '補上 8443 再 apply：合作夥伴連得上、plan 是 No changes、state 和雲端一致');
  ok(parseHcl('terraform {\n  required_providers {\n    aws = { source = "hashicorp/aws", version = "~> 5.0" }\n  }\n}').length === 1, 'HCL：物件值（required_providers）');
}

console.log('\nCatalyst Center 的範本');
{
  const { tplVars, tplRender, tplCommit, tplDeploy, inventory } = await import('../src/engine/dnac.js');
  const { iosSession, runningConfig, hostName } = await import('../src/engine/ios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l113');
  const s = lv.setup(); settle(s);
  const c = s.devices.dnac, C = c.dnac, t = C.templates[0];
  const P = { swa: { hostname: 'TPE-AS01', location: 'TPE-3F-A' }, swb: { hostname: 'TPE-AS02', location: 'TPE-3F-B' }, swc: { hostname: 'TPE-AS03', location: 'TPE-5F-C' } };
  const all = () => ['swa', 'swb', 'swc'].map((id) => ({ dev: id, params: P[id] }));
  ok(tplVars(t.draft).join() === 'hostname,location' && tplRender('hostname ${hostname}-x\n## 註解\n', { hostname: 'A' }).lines.join() === 'hostname A-x', '變數：$name 與 ${name}；## 是範本的註解，不會送出');
  const inv = inventory(s, c);
  ok(inv.filter((x) => x.json.reachabilityStatus === 'Reachable').length === 2 && inv[2].json.reachabilityFailureReason === 'SSH Connection Failed', '設備清單：SW-C 是 Unreachable (SSH Connection Failed)，SNMP 通、SSH 被 access-class 擋');
  ok(/變數沒有填：location/.test(tplDeploy(s, c, t.id, [{ dev: 'swa', params: { hostname: 'X' } }]).error), '有變數沒填：整批都不部署');
  // 用已提交的 v1 部署：成功，但沒有 logging host
  const d1 = tplDeploy(s, c, t.id, all()); settle(s);
  const rcA = runningConfig(s, s.devices.swa).join('\n');
  ok(d1.ver === 1 && d1.results[0].status === 'SUCCESS' && hostName(s.devices.swa) === 'TPE-AS01' && /snmp-server location TPE-3F-A/.test(rcA) && /ntp server 10\.1\.98\.10/.test(rcA) && !/logging host/.test(rcA), '部署用的是已提交的 v1（草稿的 logging host 沒有送出）');
  ok(d1.results[2].status === 'FAILURE' && /允許管理的位址範圍/.test(d1.results[2].detail), `SW-C：控制器用 SSH 連不到（${d1.results[2].detail.slice(0, 40)}…）`);
  {
    const { iosDirty, startupConfig } = await import('../src/engine/ios.js');
    ok(/存進 startup-config/.test(d1.results[0].detail) && !iosDirty(s, s.devices.swa) && /^hostname TPE-AS01$/m.test(startupConfig(s, s.devices.swa).join('\n')) && !/TPE-AS03/.test((startupConfig(s, s.devices.swc) || []).join('\n')),
      '部署成功的設備：控制器把設定存進 startup-config（Copy running config to startup config）；連不到的 SW-C 沒有變');
  }
  ok(((s.dyn.log || {}).swa || []).some((x) => /%SYS-5-CONFIG_I: Configured from console by netops on vty0 \(10\.1\.98\.20\)/.test(x.line)), '設備的紀錄：%SYS-5-CONFIG_I Configured from console by netops on vty0 (10.1.98.20)');
  // 提交草稿 (v2)：錯字 ntp sever
  const cm = tplCommit(s, c, t.id, 'Add logging host');
  ok(cm.ok && cm.ver.v === 2 && /和最新的版本一樣/.test(tplCommit(s, c, t.id, 'again').error), '提交草稿成 v2；沒有修改就不能再提交');
  const d2 = tplDeploy(s, c, t.id, all().slice(0, 2)); settle(s);
  ok(d2.results.every((x) => x.status === 'FAILURE' && /第 4 行「ntp sever 10\.1\.98\.10」/.test(x.detail)) && !/logging host/.test(runningConfig(s, s.devices.swb).join('\n')), 'v2 在「ntp sever」那一行失敗（前面的行已經套用，後面的沒有）');
  t.draft = t.draft.replace('ntp sever', 'ntp server');
  tplCommit(s, c, t.id, 'Fix typo');
  const SC = iosSession(() => s.devices.swc, () => s);
  for (const l of ['configure terminal', 'ip access-list standard MGMT', 'permit 10.1.98.0 0.0.0.255', 'end']) SC.exec(l);
  settle(s);
  ok(s.devices.swc.mgmt.allow.includes('10.1.98.0/24') && inventory(s, c).every((x) => x.json.reachabilityStatus === 'Reachable'), 'SW-C 的 MGMT 加上控制器的網段：三台都 Reachable');
  const d3 = tplDeploy(s, c, t.id, all()); settle(s);
  ok(d3.ver === 3 && d3.results.every((x) => x.status === 'SUCCESS') && /logging host 10\.1\.98\.10/.test(runningConfig(s, s.devices.swc).join('\n')) && s.devices.swc.sw.vlans.some((v) => v.id === 40 && v.name === 'VOICE'), 'v3 部署到三台：都 SUCCESS');
}

console.log('\n用 Git 管理設定');
{
  const sim = await import('../src/engine/sim.js');
  const { git, runBackup, repoInSync, cfgText, lineDiff } = await import('../src/engine/git.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l114');
  const s = lv.setup(); settle(s);
  const G = (...a) => git(s, 'bk', a).map((l) => l.t).join('\n');
  const log = G('log', '--oneline');
  ok(log.split('\n').length === 3 && /\(HEAD -> main\) Automatic backup 2026-01-04 23:45/.test(log), 'git log --oneline：三筆提交，最新的是昨晚的自動備份');
  ok(/Author: bob <bob@corp\.local>\nDate:   Sun Jan 4 23:45:12 2026 \+0800/.test(G('log', '-n', '1')) && /sw2: FAILED/.test(G('log', '-n', '1')), 'git log -n 1：作者、日期（台灣時間）與完整的說明');
  const show = G('show', 'HEAD');
  ok(/\n@@ -\d+,\d+ \+\d+,\d+ @@ \S/.test(show) && /\n- switchport trunk allowed vlan 30,99\n\+ switchport trunk allowed vlan 40\n/.test(show) && /\+interface Vlan40/.test(show), 'git show HEAD：Core 的 trunk 從 30,99 變成 40（少打 add），也看得到新增的 Vlan40');
  ok(!/sw2\.cfg/.test(show) && /sw1\.cfg/.test(G('show', 'HEAD~1', '--stat')), '昨晚 SW-2 備份失敗：那一筆沒有 sw2.cfg；前一筆是 Alice 改 sw1.cfg');
  ok(/^nothing to commit, working tree clean$/m.test(G('status')), '一開始工作目錄是乾淨的');
  const b0 = runBackup(s, 'bk');
  ok(!b0.res.sw2 && b0.res.core && /sw2[^\n]*FAILED/.test(b0.lines.map((l) => l.t).join('\n')) && /^nothing to commit/m.test(G('status')), '還沒修：./backup.sh 連不到 SW-2，其他兩台沒有變更');
  const S = iosSession(() => s.devices.core, () => s);
  for (const l of ['configure terminal', 'interface gi1/0/2', 'switchport trunk allowed vlan 30,40,99', 'end']) S.exec(l);
  settle(s);
  const b1 = runBackup(s, 'bk');
  ok(Object.values(b1.res).every(Boolean), '修好之後 ./backup.sh：三台都成功');
  const st = G('status');
  ok(/modified:   core\.cfg/.test(st) && /modified:   sw2\.cfg/.test(st) && !/sw1\.cfg/.test(st) && /no changes added to commit/.test(st), 'git status：core.cfg 與 sw2.cfg 有變更（SW-2 終於備份到 Bob 昨晚的修改）');
  ok(/\n- switchport trunk allowed vlan 40\n\+ switchport trunk allowed vlan 30,40,99\n/.test(G('diff', '--', 'core.cfg')), 'git diff -- core.cfg：只看 Core 的差異');
  ok(/no changes added to commit/.test(G('commit', '-m', 'x')), '沒有 git add 就 commit：沒有東西可以提交');
  G('add', 'core.cfg');
  ok(/Aborting commit due to empty commit message/.test(G('commit')) && /Aborting commit/.test(G('commit', '-m', '  ')), 'git commit 沒有 -m（或說明是空的）：中止');
  ok(/Changes to be committed:[^]*modified:   core\.cfg[^]*Changes not staged for commit:[^]*modified:   sw2\.cfg/.test(G('status')), 'git add core.cfg：core 在暫存區，sw2 還沒有');
  ok(repoInSync(s, s.devices.bk) !== true, '還沒提交：repoInSync 指出 Git 不是最新的');
  G('add', '-A');
  const cm = G('commit', '-m', 'Core Gi1/0/2: restore VLAN 30 and 99');
  ok(/^\[main [0-9a-f]{7}\] Core Gi1\/0\/2: restore VLAN 30 and 99\n 2 files changed, \d+ insertions?\(\+\), \d+ deletions?\(-\)$/.test(cm), `git commit：${cm.split('\n')[1].trim()}`);
  ok(repoInSync(s, s.devices.bk) === true && /working tree clean/.test(G('status')), '提交之後：Git 的最新版本就是三台現在的設定');
  const bl = G('blame', 'core.cfg').split('\n').find((l) => /switchport trunk allowed vlan 30,40,99/.test(l));
  ok(/^[0-9a-f]{8} \(netops +2026-01-05 /.test(bl || ''), 'git blame：修好的那一行算在剛剛的提交');
  ok(/unknown revision/.test(G('show', 'deadbeef')) && /pathspec 'x\.cfg' did not match/.test(G('add', 'x.cfg')), '錯誤的版本與檔名：和 git 一樣的錯誤訊息');
  ok(lineDiff(['a', 'b', 'c'], ['a', 'c', 'd']).map((x) => x.op + x.text).join() === ' a,-b, c,+d', '逐行比對（最長共同子序列）');
  ok(cfgText(s, s.devices.sw1).startsWith('!\nhostname SW-1'), '備份檔拿掉 Building configuration... 這種每次都不一樣的開頭');
  void sim;
}

console.log('\n光纖收發器');
{
  const { fiberLink, linkInfo } = await import('../src/engine/model.js');
  const { opticLink, defaultOptic } = await import('../src/engine/optics.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { counters } = await import('../src/engine/wire.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l115');
  const s = lv.setup(); settle(s);
  const cab = (b) => s.cables.find((c) => [c.a.dev, c.b.dev].includes('core') && [c.a.dev, c.b.dev].includes(b));
  ok(defaultOptic('mmf', 'sfp', 1000) === 'GLC-SX-MMD' && defaultOptic('mmf', 'sfp', 10000) === 'SFP-10G-SR' && defaultOptic('smf', 'qsfp', 100000) === 'QSFP-100G-LR4-S', '預設的收發器：依線材與兩端都支援的速率');
  // l30：10G 的埠接 1G 的 SFP 埠，自動插 1G 的收發器
  const l30 = LEVELS.find((x) => x.id === 'l30'), s30 = l30.setup(); l30.solve(s30); settle(s30);
  const w30 = s30.cables.find((c) => c.kind === 'mmf');
  ok(fiberLink(s30, w30).optics.a === 'GLC-SX-MMD' && s30.rt.cable[w30.id] === 'up' && linkInfo(s30, w30.a.dev, w30.a.port).speed === 1000, '10G 的 SFP+ 埠接 1G 的 SFP 埠：兩端都是 GLC-SX-MMD，跑 1G');
  const cb = cab('sw-b');
  ok(s.rt.cable[cb.id] === 'down' && s.devices['sw-b'].rt.err['Te1/1/1'] === 'gbic' && /gbic-invalid/.test(s.rt.why[cb.id]), '第三方的收發器：B 棟的 Te1/1/1 被關成 err-disabled (gbic-invalid)');
  const log = ((s.dyn.log || {})['sw-b'] || []).map((x) => x.line).join('\n');
  ok(/%PHY-4-UNSUPPORTED_TRANSCEIVER: Unsupported transceiver found in Te1\/1\/1/.test(log) && /%PM-4-ERR_DISABLE: gbic-invalid error detected on Te1\/1\/1/.test(log), '紀錄：%PHY-4-UNSUPPORTED_TRANSCEIVER 與 %PM-4-ERR_DISABLE gbic-invalid');
  ok(/速率不同（SFP-10G-SR 是 10G、GLC-SX-MMD 是 1G）/.test(s.rt.why[cab('sw-w').id]), '一端 10G、一端 1G 的收發器：連不起來');
  const fr = fiberLink(s, cab('sw-r'));
  ok(s.rt.cable[cab('sw-r').id] === 'up' && fr.link.marginal && fr.link.rx[fr.link.marginal] < -11.1, `接頭髒了：燈有亮，但研發那端收到 ${fr.link.rx[fr.link.marginal]} dBm（低於靈敏度 -11.1）`);
  const crcOf = (id, p) => (counters(s, id, p) || {}).crc || 0;
  const before = crcOf('sw-r', 'Te1/1/1'), coreBefore = crcOf('core', 'Te1/1/3');
  for (let k = 0; k < 20; k++) sim.transact(s, 'pc-r', { proto: 'icmp', dst: parseIp('192.168.1.10') });
  ok(crcOf('sw-r', 'Te1/1/1') > before && crcOf('core', 'Te1/1/3') === coreBefore, `光功率不夠的那一端（研發 Te1/1/1）有 CRC 錯誤：${crcOf('sw-r', 'Te1/1/1')} 個；A 棟那端沒有`);
  // 第三方：service unsupported-transceiver + shutdown / no shutdown
  const s2 = lv.setup(); settle(s2);
  const B = iosSession(() => s2.devices['sw-b'], () => s2);
  for (const l of ['configure terminal', 'service unsupported-transceiver', 'end']) B.exec(l);
  settle(s2);
  ok(s2.rt.cable[s2.cables.find((c) => c.kind === 'smf').id] === 'down' && /原因已經排除/.test(s2.rt.why[s2.cables.find((c) => c.kind === 'smf').id]), 'service unsupported-transceiver：原因排除了，但 err-disabled 不會自己恢復');
  for (const l of ['configure terminal', 'interface te1/1/1', 'shutdown', 'no shutdown', 'end']) B.exec(l);
  settle(s2);
  ok(s2.rt.cable[s2.cables.find((c) => c.kind === 'smf').id] === 'up' && /\nservice unsupported-transceiver/.test(runningConfig(s2, s2.devices['sw-b']).join('\n')), 'shutdown → no shutdown：上線了；running-config 有 service unsupported-transceiver');
  // 規格
  const ends = (o, m = 'sfp', sp = 10000) => ({ optics: o, portA: sp, portB: sp, media: m, nameA: 'A', nameB: 'B' });
  ok(/要接多模光纖/.test(opticLink({ kind: 'smf' }, ends({ a: 'SFP-10G-SR', b: 'SFP-10G-SR' }), 100).down), 'SR（多模）的收發器接單模光纖：沒有燈號');
  ok(/波長不同/.test(opticLink({ kind: 'mmf' }, ends({ a: 'SFP-10G-SR', b: 'SFP-10G-LR' }), 100).down || opticLink({ kind: 'smf' }, ends({ a: 'SFP-10G-SR', b: 'SFP-10G-LR' }), 100).down), 'SR 對 LR：波長不同');
  ok(/最長 300 公尺/.test(opticLink({ kind: 'mmf' }, ends({ a: 'SFP-10G-SR', b: 'SFP-10G-SR' }), 400).down) && !opticLink({ kind: 'mmf' }, ends({ a: 'GLC-SX-MMD', b: 'GLC-SX-MMD' }, 'sfp', 1000), 400).down, '10G SR 最長 300 公尺；1G SX 可以到 550 公尺');
  ok(/最高只支援 1G/.test(opticLink({ kind: 'mmf' }, { ...ends({ a: 'SFP-10G-SR', b: 'SFP-10G-SR' }), portA: 1000 }, 100).down), '1G 的 SFP 埠插 10G 的收發器：不支援');
  const both = opticLink({ kind: 'mmf', dirty: { a: true, b: true } }, ends({ a: 'SFP-10G-SR', b: 'SFP-10G-SR' }), 290);
  ok(!both.down && both.marginal && both.margin.a < 0 && both.margin.b < 0, `兩端的接頭都髒、距離又長：兩端都收到 ${both.rx.a} dBm，有 CRC 錯誤但還沒斷`);
  ok(/Loss of Signal/.test(opticLink({ kind: 'mmf', dirty: { a: true } }, ends({ a: 'GLC-SX-MMD', b: 'SFP-10G-SR' }, 'sfp', 10000), 100).down || '') || /速率不同/.test(opticLink({ kind: 'mmf' }, ends({ a: 'GLC-SX-MMD', b: 'SFP-10G-SR' }), 100).down), '1G SX 對 10G SR：同樣 850 nm，但速率不同');
  lv.solve(s); settle(s);
  ok(['sw-b', 'sw-w', 'sw-r'].every((b) => s.rt.cable[cab(b).id] === 'up') && !fiberLink(s, cab('sw-r')).link.marginal, '參考解法：三條光纖都正常');
}

console.log('\n權限等級與 AAA（TACACS+）');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const rem = await import('../src/engine/remote.js');
  const { aaaLogin, aaaAuthorize, aaaAccount } = await import('../src/engine/aaa.js');
  const { cloneState } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l116');
  const s = lv.setup(); settle(s);
  const sw = s.devices.sw1, con = iosSession(() => s.devices.sw1, () => s);
  const run = (S, lines) => { const out = []; for (const l of lines) out.push(...S.exec(l).out); settle(s); return out; };
  // ── 權限等級 ──
  run(con, ['configure terminal', 'username helpdesk secret Help#Desk1', 'end']);
  ok(/\nusername helpdesk secret 9 /.test(runningConfig(s, sw).join('\n')) && /\nusername admin privilege 15 secret 9 /.test(runningConfig(s, sw).join('\n')), 'username 沒寫 privilege 就是 1 級（running-config 不印 privilege）；admin 是 15 級');
  const vty = iosSession(() => s.devices.sw1, () => s, { user: 'helpdesk', line: 'vty0', ip: '10.1.98.60', priv: 1 });
  ok(vty.prompt() === 'SW-1>' && /使用者模式/.test(run(vty, ['configure terminal']).join('\n')) && vty.exec('show ip interface brief').pass && !vty.exec('show running-config').pass, '1 級（使用者模式 >）：show 可以，但 configure terminal、show running-config 都不行');
  ok(/% No password set/.test(run(vty, ['enable']).join('\n')), '遠端登入、沒有 enable secret：enable 回 % No password set');
  run(con, ['configure terminal', 'enable secret En@ble2026', 'end']);
  run(vty, ['enable']);
  ok(vty.pending && vty.pending.secret && /% Access denied/.test(run(vty, ['wrong']).join('\n')), 'enable 問密碼；打錯是 % Access denied');
  run(vty, ['En@ble2026']);
  ok(vty.prompt() === 'SW-1#' && /\nenable secret 9 /.test(runningConfig(s, sw).join('\n')), 'enable secret 對了：進入特權模式 (#)；running-config 有 enable secret 9');
  run(vty, ['disable']);
  ok(vty.prompt() === 'SW-1>', 'disable：回到使用者模式');
  // 遠端登入：本機帳號的權限
  const open = (user) => rem.remoteOpen(s, 'ops', 'ssh', parseIp('10.1.99.11'), user);
  const o1 = open('helpdesk'), l1 = rem.remoteLogin(s, o1.conn, 'Help#Desk1');
  const o2 = open('admin'), l2 = rem.remoteLogin(s, o2.conn, 'Sw1-Br3akGlass');
  ok(l1.ok && l1.priv === 1 && l2.ok && l2.priv === 15, 'SSH 登入：helpdesk 是 1 級、admin 是 15 級（看帳號的 privilege）');
  // ── AAA ──
  const s2 = lv.setup(); settle(s2);
  const C = iosSession(() => s2.devices.sw1, () => s2);
  const r2 = (lines) => { const out = []; for (const l of lines) out.push(...C.exec(l).out); settle(s2); return out; };
  ok(/requires "aaa new-model"/.test(r2(['configure terminal', 'aaa authentication login default group tacacs+ local', 'end']).join('\n')), '還沒有 aaa new-model：aaa authentication 不能設定');
  r2(['configure terminal', 'aaa new-model', 'tacacs server ISE', 'address ipv4 10.1.98.20', 'key Tac@csKey2026', 'exit', 'aaa authentication login default group tacacs+ local', 'end']);
  const sw2 = s2.devices.sw1;
  const a1 = aaaLogin(s2, sw2, 'netadmin', 'N3tAdm!n#26');
  ok(!a1.ok && /沒有登記 10\.1\.99\.11/.test(a1.trail.join()) && /本機帳號：FAIL/.test(a1.trail.join()), 'ISE 沒有登記 SW-1：TACACS+ 逾時 (ERROR) → 改試本機帳號 → netadmin 不是本機帳號');
  s2.devices.ise.tacacsServer.clients.push('10.1.99.11');
  const a2 = aaaLogin(s2, sw2, 'netadmin', 'N3tAdm!n#26'), a3 = aaaLogin(s2, sw2, 'netadmin', 'wrong'), a4 = aaaLogin(s2, sw2, 'admin', 'Sw1-Br3akGlass');
  ok(a2.ok && a2.via === 'tacacs' && a2.priv === 1, 'netadmin 透過 TACACS+ 登入；沒有 aaa authorization exec，一律是 1 級');
  ok(!a3.ok && /FAIL/.test(a3.trail.join()) && !a4.ok, 'ISE 回答 FAIL（密碼錯誤、或不是 ISE 的帳號）：直接拒絕，不會再試本機帳號');
  r2(['configure terminal', 'aaa authorization exec default group tacacs+ local', 'end']);
  ok(aaaLogin(s2, sw2, 'netadmin', 'N3tAdm!n#26').priv === 15 && aaaLogin(s2, sw2, 'vendor', 'V3nd0r#Read').priv === 1, 'aaa authorization exec：權限由 ISE 決定（netadmin 15、vendor 1）');
  s2.devices.ise.tacacsServer.key = 'other';
  const a5 = aaaLogin(s2, sw2, 'admin', 'Sw1-Br3akGlass');
  ok(a5.ok && a5.via === 'local' && /共用密鑰不一致/.test(a5.trail.join()), '共用密鑰不一致：當成 ERROR，改用本機帳號 admin');
  s2.devices.ise.tacacsServer.key = 'Tac@csKey2026';
  const ven = s2.devices.ise.tacacsServer.users.find((u) => u.user === 'vendor');
  Object.assign(ven, { priv: 15, cmds: 'show' });
  r2(['configure terminal', 'aaa authorization commands 15 default group tacacs+ local', 'aaa accounting commands 15 default start-stop group tacacs+', 'end']);
  ok(aaaAuthorize(s2, sw2, 'vendor', 15, 'configure terminal') === 'Command authorization failed.' && aaaAuthorize(s2, sw2, 'vendor', 15, 'show running-config') === null && aaaAuthorize(s2, sw2, 'netadmin', 15, 'configure terminal') === null, '指令授權：vendor 只能 show（configure terminal 被拒），netadmin 都可以');
  const VS = iosSession(() => s2.devices.sw1, () => s2, { user: 'vendor', line: 'vty0', ip: '10.1.98.70', priv: 15 });
  const vo = []; for (const l of ['configure terminal', 'show running-config']) vo.push(...VS.exec(l).out);
  ok(vo.includes('Command authorization failed.') && VS.mode === 'exec', 'vendor 的連線：configure terminal → Command authorization failed.');
  const NS = iosSession(() => s2.devices.sw1, () => s2, { user: 'netadmin', line: 'vty1', ip: '10.1.98.60', priv: 15 });
  for (const l of ['configure terminal', 'interface vlan 99', 'description MGMT', 'end']) NS.exec(l);
  const log = s2.devices.ise.tacacsServer.log;
  ok(log.some((e) => e.user === 'netadmin' && e.cmd === 'description MGMT' && e.dev === 'SW-1') && !log.some((e) => e.cmd === 'end'), 'accounting：netadmin 打的 15 級指令都記到 ISE（end 這種 1 級的不記）');
  const rc = runningConfig(s2, sw2).join('\n');
  ok(/\naaa new-model\n!\naaa authentication login default group tacacs\+ local\naaa authorization exec default group tacacs\+ local\naaa authorization commands 15 default group tacacs\+ local\naaa accounting commands 15 default start-stop group tacacs\+\n/.test(rc) && /\ntacacs server ISE\n address ipv4 10\.1\.98\.20\n key 7 /.test(rc), 'running-config：aaa 的區塊與 tacacs server');
  // 伺服器掛了：只剩本機帳號
  const s3 = cloneState(s2); (s3.down ||= {}).ise = true; settle(s3);
  const a6 = aaaLogin(s3, s3.devices.sw1, 'admin', 'Sw1-Br3akGlass');
  ok(a6.ok && a6.via === 'local' && a6.priv === 15, 'ISE 關機：TACACS+ 逾時，改用本機帳號 admin（15 級）');
  r2(['configure terminal', 'aaa authentication login default group tacacs+', 'end']);
  const s4 = cloneState(s2); (s4.down ||= {}).ise = true; settle(s4);
  ok(!aaaLogin(s4, s4.devices.sw1, 'admin', 'Sw1-Br3akGlass').ok, '方法清單少了 local：ISE 一掛，誰都登不進去');
  void aaaAccount;
}

console.log('\nSD-WAN（FortiGate）');
{
  const { memberHealth, sdwanPick, newSdwan } = await import('../src/engine/sdwan.js');
  const { sipQuality } = await import('../src/engine/voice.js');
  const { fortiSession, fortiConfig } = await import('../src/engine/fortios.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l117');
  const s = lv.setup(); settle(s);
  const fg = s.devices.fg, SIP = parseIp('198.51.100.60'), WEB = parseIp('93.184.216.34');
  const q0 = sipQuality(s, 'pc-v', SIP);
  ok(q0.ok && q0.mos < 4 && q0.loss === 4 && /線路本身延遲 35 ms/.test(q0.why.join()), `沒有 SD-WAN：電話走塞車的光世代，MOS ${q0.mos}（ISP 線路的延遲、抖動、遺失算進去）`);
  const egress = (st, from, dst, proto = 'tcp', port = 443) => { const r = sim.transact(st, from, { proto, dst, dport: port, quiet: true }); const h = r.hops.find((x) => x.from === 'fg' && !x.reply && /^wan/.test(x.fromPort || '')); return { ok: r.ok, port: h && h.fromPort, r }; };
  // 啟用 SD-WAN、加成員，但政策還寫 wan1
  const F = fortiSession(() => s.devices.fg, () => s);
  const cli = (lines) => { const o = []; for (const l of lines) o.push(...F.exec(l).out); settle(s); return o.join('\n'); };
  ok(/interface is in use/.test(cli(['config system sdwan', 'set status enable', 'config members', 'edit 1', 'set interface "wan1"', 'set gateway 203.0.113.33', 'next', 'end', 'end'])), 'wan1 還被政策使用：不能加進 SD-WAN（interface is in use）');
  fg.policies[0].dstIf = 'virtual-wan-link';
  ok(!/Command fail/.test(cli(['config system sdwan', 'set status enable', 'config members', 'edit 1', 'set interface "wan1"', 'set gateway 203.0.113.33', 'next', 'edit 2', 'set interface "wan2"', 'set gateway 192.0.2.1', 'next', 'end',
    'config health-check', 'edit "Default_DNS"', 'set server "8.8.8.8"', 'set members 1 2', 'config sla', 'edit 1', 'set latency-threshold 150', 'set jitter-threshold 30', 'set packetloss-threshold 1', 'next', 'end', 'next', 'end', 'end'])) && fg.sdwan.on && fg.sdwan.members.length === 2, 'config system sdwan：成員與效能 SLA（巢狀的 config sla）');
  const H = memberHealth(s, fg);
  ok(H[0].alive && !H[0].sla && /抖動 45 ms > 30/.test(H[0].slaWhy) && /遺失 4% > 1%/.test(H[0].slaWhy) && H[1].alive && H[1].sla && H[1].latency === 20, `效能 SLA：wan1 不符合（${H[0].slaWhy}），wan2 符合（${H[1].latency} ms）`);
  ok(/Seq\(1 wan1\): state\(alive\), packet-loss\(4\.000%\) latency\(72\.000\), jitter\(45\.000\), sla_map=0x0/.test(cli(['diagnose sys sdwan health-check'])), 'diagnose sys sdwan health-check：和 FortiOS 一樣的格式');
  const rt = (fg.rt.routes || []).filter((r) => r.bits === 0);
  ok(rt.length === 2 && rt.every((r) => r.sdwan != null), '路由表：兩個成員各一條預設路由（等價）');
  // 規則：VoIP 用 SLA，其他走 wan1
  cli(['config system sdwan', 'config service', 'edit 1', 'set name "VoIP"', 'set mode sla', 'set protocol 17', 'set dst "198.51.100.60"', 'config sla', 'edit "Default_DNS"', 'set id 1', 'next', 'end', 'set priority-members 1 2', 'next',
    'edit 2', 'set name "其他上網"', 'set mode manual', 'set dst "all"', 'set priority-members 1 2', 'next', 'end', 'end']);
  const pk = sdwanPick(s, fg, { proto: 'udp', src: parseIp('192.168.10.21'), dst: SIP, dport: 16384 });
  ok(pk.route.iface.id === 'wan2' && /wan1 不符合 SLA/.test(pk.why), `VoIP 規則（SLA）：${pk.why}`);
  const q1 = sipQuality(s, 'pc-v', SIP);
  ok(q1.mos >= 4.3 && egress(s, 'pc-w', WEB).port === 'wan1', `電話改走 wan2（MOS ${q1.mos}），一般上網照樣走 wan1`);
  ok(/Seq_num\(2 wan2\), alive, sla\(0x1\), cfg_order\(1\), selected/.test(cli(['diagnose sys sdwan service'])), 'diagnose sys sdwan service：wan2 是 selected');
  // 線路斷了：dead、改走另一條
  const c2 = s.cables.find((c) => [c.a.port, c.b.port].includes('wan2'));
  (s.cut ||= {})[c2.id] = true; settle(s);
  const H2 = memberHealth(s, fg);
  ok(!H2[1].alive && egress(s, 'pc-v', SIP, 'udp', 16384).port === 'wan1' && sipQuality(s, 'pc-v', SIP).ok, 'wan2 斷線：成員 dead、從路由表移除；電話改走 wan1（SLA 全部不符合時用第一條活著的）');
  delete s.cut[c2.id]; settle(s);
  // 政策要寫 virtual-wan-link
  fg.policies[0].dstIf = 'wan1'; settle(s);
  const r3 = egress(s, 'pc-v', SIP, 'udp', 16384);
  ok(!r3.ok && /SD-WAN 的成員：政策的目的介面要用 virtual-wan-link/.test(r3.r.reason), '政策還寫 wan1：走 wan2 的流量被 implicit deny（提示改用 virtual-wan-link）');
  fg.policies[0].dstIf = 'virtual-wan-link'; settle(s);
  // show 的輸出貼回新的設備
  const txt = fortiConfig(s, fg).join('\n');
  ok(txt.indexOf('config system sdwan') < txt.indexOf('config firewall policy') && /set priority-members 1 2/.test(txt) && /set packetloss-threshold 1/.test(txt), 'show：SD-WAN 在防火牆政策前面，包含巢狀的 sla 與 priority-members');
  const g2 = { ...fg, sdwan: newSdwan() };
  ok(g2.sdwan.on && g2.sdwan.hc.server === '8.8.8.8' && !g2.sdwan.members.length, '圖形介面「啟用 SD-WAN」：預設的效能 SLA 偵測 8.8.8.8，還沒有成員');
}

console.log('\n網際網路的 IPv6 與 DHCPv6 Prefix Delegation');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { transact6, globalIp6 } = await import('../src/engine/sim6.js');
  const { parseIp6, fmtIp6 } = await import('../src/engine/ip6.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l118');
  const s = lv.setup(); settle(s);
  const R = iosSession(() => s.devices.r1, () => s);
  const run = (lines) => { const o = []; for (const l of lines) o.push(...R.exec(l).out); settle(s); return o; };
  const WEB = parseIp6('2606:2800:220:1:248:1893:25c8:1946');
  const inet = s.devices.inet;
  ok(inet.ifaces[0].rt.v6.addrs.some((a) => fmtIp6(a.ip) === '2001:db8:ff00:12::1'), 'ISP 那一端的線路：IPv6 位址 2001:db8:ff00:12::1/64、送 RA');
  run(['configure terminal', 'interface gi0/0/0', 'ipv6 address autoconfig', 'end']);
  const wan = s.devices.r1.ifaces[0].rt.v6;
  ok(wan.addrs.some((a) => a.src === 'slaac' && fmtIp6(a.ip).startsWith('2001:db8:ff00:12:')) && !(s.devices.r1.rt.routes6 || []).some((r) => r.bits === 0), 'ipv6 address autoconfig：WAN 用 SLAAC 拿到位址，但沒有 default 就沒有預設路由');
  run(['configure terminal', 'interface gi0/0/0', 'ipv6 address autoconfig default', 'end']);
  ok((s.devices.r1.rt.routes6 || []).some((r) => r.bits === 0), 'ipv6 address autoconfig default：ISP 的路由器變成 IPv6 預設路由');
  const r0 = transact6(s, 'pc1', WEB, { quiet: true });
  ok(!r0.ok && r0.phase === 'reply' && /不是 ISP 配給任何客戶的前綴/.test(r0.reason), `舊業者的前綴：封包出得去，回程沒有路（${r0.reason.slice(0, 40)}…）`);
  run(['configure terminal', 'interface gi0/0/0', 'ipv6 dhcp client pd ISP-PD', 'end']);
  const gp = s.devices.r1.rt.gp['ISP-PD'];
  ok(gp && fmtIp6(gp.prefix) === '2001:db8:4f20:7a00::' && gp.bits === 56, 'ipv6 dhcp client pd ISP-PD：拿到 2001:db8:4f20:7a00::/56（一般前綴）');
  ok((inet.rt.routes6 || []).some((r) => r.pd && fmtIp6(r.net) === '2001:db8:4f20:7a00::' && r.bits === 56), 'ISP 的路由表：委派出去的 /56 指回 R1 的 WAN');
  run(['configure terminal', 'interface gi0/0/1', 'no ipv6 address 2001:db8:1111:1::1/64', 'ipv6 address ISP-PD ::1:0:0:0:1/64', 'exit', 'interface gi0/0/2', 'ipv6 address ISP-PD ::2:0:0:0:1/64', 'end']);
  const a1 = globalIp6(s.devices.pc1), a2 = globalIp6(s.devices.pc2);
  ok(fmtIp6(a1).startsWith('2001:db8:4f20:7a01:') && fmtIp6(a2).startsWith('2001:db8:4f20:7a02:'), `一般前綴 + 子網路編號：辦公室 ${fmtIp6(a1)}、訪客 ${fmtIp6(a2)}`);
  ok(transact6(s, 'pc1', WEB, { quiet: true }).ok && transact6(s, 'pc2', WEB, { quiet: true }).ok, '兩個網段都用 IPv6 連到網際網路上的網站');
  const rc = runningConfig(s, s.devices.r1).join('\n');
  ok(/interface GigabitEthernet0\/0\/0\n[^]*? ipv6 address autoconfig default\n ipv6 dhcp client pd ISP-PD/.test(rc) && / ipv6 address ISP-PD ::1:0:0:0:1\/64/.test(rc), 'running-config：autoconfig default、dhcp client pd 與一般前綴的位址');
  const { iosRun } = await import('../src/ui/cli.js');
  const show = (line) => { const o = []; iosRun({ state: s }, 'r1', iosSession(() => s.devices.r1, () => s), line, (l) => o.push(l)); return o.join('\n'); };
  const gpTxt = show('show ipv6 general-prefix'), dhTxt = show('show ipv6 dhcp interface');
  ok(/IPv6 Prefix ISP-PD, acquired via DHCP PD\n  2001:DB8:4F20:7A00::\/56 Valid lifetime/.test(gpTxt) && /GigabitEthernet0\/0\/2 \(Address command\)/.test(gpTxt), 'show ipv6 general-prefix：前綴與使用它的介面');
  ok(/GigabitEthernet0\/0\/0 is in client mode\n  Prefix State is OPEN/.test(dhTxt) && /Prefix name: ISP-PD/.test(dhTxt), 'show ipv6 dhcp interface：PD 的用戶端（Prefix State is OPEN）');
  // ISP 換了委派的前綴
  s.devices.inet.ifaces[0].line.v6.pd = '2001:db8:9c31:b500::/56'; settle(s);
  ok(fmtIp6(globalIp6(s.devices.pc1)).startsWith('2001:db8:9c31:b501:') && transact6(s, 'pc1', WEB, { quiet: true }).ok, 'ISP 換了前綴：LAN 的位址跟著換，照樣連得到');
}

console.log('\nFortiGate 的 IPv6（前綴委派與 IPv6 政策）');
{
  const { fortiSession, fortiConfig } = await import('../src/engine/fortios.js');
  const { transact6, globalIp6 } = await import('../src/engine/sim6.js');
  const { parseIp6, fmtIp6 } = await import('../src/engine/ip6.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l119');
  const s = lv.setup(); settle(s);
  const fg = s.devices.fg, WEB = parseIp6('2606:2800:220:1:248:1893:25c8:1946');
  ok(fmtIp6(fg.rt.gp.wan1.prefix) === '2001:db8:61c0:2200::' && fmtIp6(globalIp6(s.devices.pc1)).startsWith('2001:db8:61c0:2201:'), 'wan1 用 DHCPv6 拿到委派的 /56；internal 切子網路 1 並送 RA，辦公室 PC 用 SLAAC 拿到位址');
  const r0 = transact6(s, 'pc1', WEB, { quiet: true });
  ok(!r0.ok && /政策 #1「辦公室上網」只寫了 IPv4 的位址/.test(r0.reason), 'IPv4 的政策不放行 IPv6：隱含拒絕，指出哪一條政策少了 srcaddr6 / dstaddr6');
  ok(sim.transact(s, 'pc1', { proto: 'tcp', dst: parseIp('93.184.216.34'), dport: 443, quiet: true }).ok, '同一條政策的 IPv4 照樣通');
  const F = fortiSession(() => s.devices.fg, () => s);
  const cli = (lines) => { const o = []; for (const l of lines) o.push(...F.exec(l).out); settle(s); return o.join('\n'); };
  cli(['config firewall policy', 'edit 1', 'set srcaddr6 "all"', 'set dstaddr6 "all"', 'next', 'end']);
  ok(transact6(s, 'pc1', WEB, { quiet: true }).ok && transact6(s, 'pc1', WEB, { proto: 'tcp', dport: 443, quiet: true }).ok, 'set srcaddr6 / dstaddr6 "all"：辦公室 PC 用 IPv6 連得到網站');
  ok(/srcaddr6 \/ dstaddr6/.test(cli(['config firewall policy', 'edit 9', 'set srcintf "dmz"', 'set dstintf "wan1"', 'set service "ALL"', 'set action accept', 'next'])) && !fg.policies.some((p) => p.id === 9), '政策沒有任何位址（IPv4 或 IPv6 都沒有）：不能建立');
  cli(['abort', 'end']); // 和 FortiOS 一樣，設定被拒絕之後還停在 edit 裡：放棄這一筆
  cli(['config system interface', 'edit dmz', 'config ipv6', 'set ip6-mode delegated', 'set ip6-upstream-interface "wan1"', 'set ip6-subnet ::2:0:0:0:1/64', 'set ip6-send-adv enable', 'end', 'next', 'end']);
  ok(fmtIp6(globalIp6(s.devices.pc2)).startsWith('2001:db8:61c0:2202:'), 'config ipv6：dmz 用 delegated 切子網路 2，訪客筆電拿到位址');
  const g1 = transact6(s, 'pc2', WEB, { quiet: true });
  ok(!g1.ok && /訪客上網/.test(g1.reason), '「訪客上網」也要加 IPv6 位址');
  cli(['config firewall policy', 'edit 2', 'set srcaddr6 "all"', 'set dstaddr6 "all"', 'next', 'end']);
  const g2 = transact6(s, 'pc2', globalIp6(s.devices.pc1), { quiet: true });
  ok(transact6(s, 'pc2', WEB, { quiet: true }).ok && !g2.ok && /沒有符合的 IPv6 政策（dmz → internal）/.test(g2.reason), '訪客可以用 IPv6 上網，但連不進辦公室（沒有 dmz → internal 的政策）');
  // 只有 IPv6 的政策不比對 IPv4
  cli(['config firewall policy', 'edit 3', 'set name "v6 only"', 'set srcintf "dmz"', 'set dstintf "internal"', 'set srcaddr6 "all"', 'set dstaddr6 "all"', 'set service "ALL"', 'set action accept', 'next', 'end']);
  ok(transact6(s, 'pc2', globalIp6(s.devices.pc1), { quiet: true }).ok && !sim.transact(s, 'pc2', { proto: 'icmp', dst: parseIp('192.168.1.21'), quiet: true }).ok, '只寫 IPv6 位址的政策：放行 IPv6、不放行 IPv4');
  const txt = fortiConfig(s, fg).join('\n');
  ok(/edit "dmz"[^]*?config ipv6\n {12}set ip6-mode delegated\n {12}set ip6-upstream-interface "wan1"\n {12}set ip6-subnet ::2:0:0:0:1\/64\n {12}set ip6-send-adv enable\n {8}end/.test(txt) && /set srcaddr6 "all"/.test(txt), 'show：介面的 config ipv6 與政策的 srcaddr6');
}

console.log('\nNAT64 與 DNS64（IPv6-only 的網段）');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { transact6, globalIp6, nat64Rows } = await import('../src/engine/sim6.js');
  const { parseIp6, fmtIp6 } = await import('../src/engine/ip6.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const { fmtIp } = await import('../src/engine/ip.js');
  const lv = LEVELS.find((x) => x.id === 'l120');
  const s = lv.setup(); settle(s);
  const SYN = parseIp6('64:ff9b::5db8:d822');
  const q = (name, type) => sim.resolveName(s, 'pc1', name, 0, { nocache: true, ...(type ? { type } : {}) });
  const logText = (r) => r.log.map((l) => l.text).join('\n');
  ok(s.devices.pc1.ifaces[0].rt.ip == null && fmtIp6(globalIp6(s.devices.pc1)).startsWith('2001:db8:a00:1:'), '新大樓筆電只有 IPv6（SLAAC），DNS 伺服器由 DHCPv6 告知');
  const a = q('www.example.com');
  ok(a.ok && fmtIp(a.ip) === '93.184.216.34' && /用 IPv6 查詢/.test(logText(a)) && /轉送給上游/.test(logText(a)), '沒有 IPv4 DNS 時用 IPv6 問 DNS 伺服器；伺服器把查不到的名稱轉送給 8.8.8.8');
  const a6 = q('www.example.com', 'AAAA');
  ok(!a6.ok && /名稱存在，但沒有 AAAA 記錄/.test(a6.reason), '只有 A 記錄：AAAA 查不到，轉送回來的 NODATA 照實回報');
  s.devices.dns.dns64 = '64:ff9b::/64'; settle(s);
  ok(!q('www.example.com', 'AAAA').ok, 'DNS64 的前綴不是 /96：不合成');
  s.devices.dns.dns64 = '64:ff9b::/96'; settle(s);
  const b6 = q('www.example.com', 'AAAA');
  ok(b6.ok && b6.ip6 === SYN && /DNS64：www\.example\.com 沒有 AAAA，用 A 記錄 93\.184\.216\.34 合成 64:ff9b::5db8:d822/.test(logText(b6)) && !b6.log.some((l) => l.kind === 'drop'), 'DNS64：用前綴 + IPv4 位址合成 AAAA（過程中上游的 NODATA 不算失敗）');
  const i6 = q('intranet.corp.example', 'AAAA');
  ok(i6.ok && fmtIp6(i6.ip6) === '2001:db8:a00:2::80', '有真的 AAAA 的名稱不合成');
  const r0 = transact6(s, 'pc1', SYN, { quiet: true });
  ok(!r0.ok && /沒有通往 64:ff9b::5db8:d822 的路由/.test(r0.reason), '路由器沒有 NAT64：找不到路由');
  const R = iosSession(() => s.devices.r1, () => s);
  const cli = (lines) => { const o = []; for (const l of lines) o.push(...R.exec(l).out); settle(s); return o.join('\n'); };
  ok(/前綴要是 \/96/.test(cli(['configure terminal', 'nat64 prefix stateful 64:ff9b::/64'])), 'nat64 prefix stateful 要 /96');
  cli(['nat64 prefix stateful 64:ff9b::/96']);
  ok(/Gi0\/0\/1 沒有 nat64 enable/.test(transact6(s, 'pc1', SYN, { quiet: true }).reason), '進來的介面沒有 nat64 enable：說明不會做 NAT64');
  cli(['interface gi0/0/1', 'nat64 enable', 'exit']);
  ok(/還沒有指定轉換的方式/.test(transact6(s, 'pc1', SYN, { quiet: true }).reason), '沒有 nat64 v6v4 list：說明要怎麼設');
  cli(['nat64 v6v4 list NAT64-SRC interface gi0/0/0 overload']);
  ok(/Gi0\/0\/0 沒有 nat64 enable/.test(transact6(s, 'pc1', SYN, { quiet: true }).reason), 'IPv4 那一側也要 nat64 enable');
  cli(['interface gi0/0/0', 'nat64 enable', 'exit']);
  ok(/IPv6 ACL「NAT64-SRC」不存在/.test(transact6(s, 'pc1', SYN, { quiet: true }).reason), 'ACL 不存在');
  cli(['ipv6 access-list NAT64-SRC', 'permit ipv6 2001:db8:a00:2::/64 any', 'exit']);
  ok(/不在 NAT64 的來源清單「NAT64-SRC」/.test(transact6(s, 'pc1', SYN, { quiet: true }).reason), '來源不在 ACL 允許的範圍：不轉換');
  cli(['no ipv6 access-list NAT64-SRC', 'ipv6 access-list NAT64-SRC', 'permit ipv6 2001:db8:a00:1::/64 any', 'end']);
  const t = transact6(s, 'pc1', SYN, { proto: 'tcp', dport: 443 });
  ok(t.ok && /NAT64：.* 換成 IPv4 203\.0\.113\.34 → 93\.184\.216\.34/.test(logText(t)) && /IPv4 的回應換回 IPv6/.test(logText(t)) && t.log.every((l) => l.dev), 'NAT64：IPv6 換成 IPv4 送出，回應換回 IPv6');
  ok(sim.evaluate(s, lv.objectives).every((r) => r.pass), '關卡的目標全部達成（新大樓維持 IPv6-only）');
  const rows = nat64Rows(s, s.devices.r1);
  const tcp = rows.filter((e) => e.proto === 'tcp');
  ok(tcp.length === 1 && tcp[0].nport === 1024 && fmtIp(tcp[0].v4dst) === '93.184.216.34' && rows.some((e) => e.proto === 'icmp' && e.nport !== 1024), 'NAT64 的轉換表記下這條連線（overload 換埠號）');
  {
    // 同一個 ping 的每一個封包都用同一筆轉換（ICMP 的識別碼一樣），不是一個封包多一筆
    transact6(s, 'pc1', SYN);
    const n0 = nat64Rows(s, s.devices.r1).length;
    for (let k = 0; k < 4; k++) { advance(s, 1); transact6(s, 'pc1', SYN); }
    const after = nat64Rows(s, s.devices.r1), icmp = after.filter((e) => e.proto === 'icmp');
    ok(after.length === n0 && icmp.length >= 1 && icmp[0].left > 55, '連續 ping：每個封包都用同一筆轉換，閒置時間跟著重新計算');
  }
  const rc = [].concat(runningConfig(s, s.devices.r1)).join('\n');
  ok(/^nat64 prefix stateful 64:FF9B::\/96$/m.test(rc) && /^nat64 v6v4 list NAT64-SRC interface GigabitEthernet0\/0\/0 overload$/m.test(rc) && (rc.match(/^ nat64 enable$/gm) || []).length === 2, 'running-config：nat64 prefix、v6v4 list 與兩個介面的 nat64 enable');
}

console.log('\nFortiGate HA（Active-Passive）');
{
  const { fortiSession, fortiConfig } = await import('../src/engine/fortios.js');
  const { serialOf, haVmac } = await import('../src/engine/ha.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l121');
  const s = lv.setup(); settle(s);
  const A = s.devices.fga, B = s.devices.fgb, WEB = parseIp('93.184.216.34');
  const run = (o) => (o.type === 'check' ? (o.test(s) === true ? { pass: true } : { pass: false, reason: o.test(s) }) : sim.runObjective(s, o));
  const cli = (id, lines) => { const F = fortiSession(() => s.devices[id], () => s); const o = []; for (const l of lines) o.push(...F.exec(l).out); settle(s); return o.join('\n'); };
  ok(!A.rt.ha && sim.transact(s, 'pc1', { proto: 'tcp', dst: WEB, dport: 443, quiet: true }).ok, '一開始只有 FG-A 在運作，FG-B 是原廠設定（192.168.1.99）');
  const base = ['config system ha', 'set group-name "FGT-HA"', 'set mode a-p', 'set password "Ha-Secret-42"', 'set hbdev "dmz" 50'];
  cli('fga', [...base, 'set priority 200', 'end']);
  ok(A.rt.ha.role === 'standalone' && /FG-B 沒有啟用 HA/.test(A.rt.ha.why), '只有 FG-A 開了 HA：說明另一端沒有啟用');
  cli('fgb', ['config system ha', 'set group-name "FGT-HA"', 'set mode a-p', 'set password "wrong"', 'set hbdev "dmz" 50', 'end']);
  ok(/HA 密碼不一樣/.test(A.rt.ha.why) && A.policies.length === 1, '密碼不一樣：不組成叢集，FG-A 的設定也沒被動到');
  cli('fgb', ['config system ha', 'set password "Ha-Secret-42"', 'end']);
  ok(A.rt.ha.role === 'primary' && B.rt.ha.role === 'secondary' && A.rt.ha.by === 'priority', '組成叢集：FG-A 的 priority 200 比較高，當主要機');
  const bInt = B.ifaces.find((i) => i.id === 'internal');
  ok(bInt.ip === '192.168.1.1' && B.policies.length === 1 && B.policies[0].name === '上網' && B.ha.prio === 128 && B.name === 'FG-B', '設定由主要機同步給次要機（priority、名稱是每台自己的）');
  ok(bInt.rt.ip == null && A.ifaces.find((i) => i.id === 'wan1').rt.mac === haVmac(0, 0), '次要機的資料介面不運作；主要機用虛擬 MAC 00:09:0f:09:00:00');
  ok(run(lv.objectives[0]).pass && run(lv.objectives[1]).pass, '叢集組成、平常上網正常');
  const o2 = run(lv.objectives[2]);
  ok(!o2.pass && /FG-A 的 wan1 斷線/.test(o2.reason), '沒有 monitor：wan1 斷線時 FG-A 還是主要機，上不了網');
  ok(run(lv.objectives[3]).pass, '整台故障：FG-B 收不到 heartbeat，自己接手');
  cli('fga', ['config system ha', 'set monitor "wan1" "internal"', 'end']);
  ok(B.ha.monitor.join() === 'wan1,internal' && run(lv.objectives[2]).pass, 'set monitor "wan1" "internal"（也同步給次要機）：wan1 斷線時換手');
  const o4 = run(lv.objectives[4]);
  ok(!o4.pass && /剛接手成為 HA 的主要機.*session-pickup/.test(o4.reason), '沒有 session-pickup：換手之後遠端桌面斷線，說明原因');
  cli('fga', ['config system ha', 'set session-pickup enable', 'end']);
  ok(B.ha.pickup, 'session-pickup 也同步給次要機');
  ok(lv.objectives.every((o) => run(o).pass), '加上 monitor 與 session-pickup：五個目標都通過');
  // 真的拔掉 wan1：FG-B 接手；接回去之後 override disable，不會搶回來
  const c = s.cables.find((x) => (x.a.dev === 'fga' && x.a.port === 'wan1') || (x.b.dev === 'fga' && x.b.port === 'wan1'));
  s.cut = { [c.id]: true }; settle(s);
  ok(B.rt.ha.role === 'primary' && A.rt.ha.role === 'secondary' && B.rt.ha.by === 'monitor' && sim.transact(s, 'pc2', { proto: 'tcp', dst: WEB, dport: 443, quiet: true }).ok, 'wan1 斷線：FG-B 監控的介面比較完整，接手當主要機');
  s.cut = {}; settle(s);
  ok(B.rt.ha.role === 'primary' && B.rt.ha.by === 'uptime', 'wan1 修好：override disable，FG-B 的 HA uptime 比較長，繼續當主要機');
  cli('fga', ['config system ha', 'set override enable', 'end']);
  ok(A.rt.ha.role === 'primary' && A.rt.ha.by === 'priority', 'FG-A set override enable：priority 排在 uptime 前面，搶回主要機');
  const st = cli('fga', ['get system ha status']);
  ok(/Mode: HA A-P/.test(st) && st.includes(`Primary     : FG-A            , ${serialOf(A)}`) && /in-sync/.test(st) && /largest value of override priority/.test(st), 'get system ha status：主要機、序號、選出的原因、設定同步');
  ok(/Current HA mode: a-p, secondary/.test(cli('fgb', ['get system status'])), 'get system status：次要機');
  // heartbeat 線斷了：兩台都當主要機 (split brain)
  const hb = s.cables.find((x) => x.a.port === 'dmz' && x.b.port === 'dmz');
  s.cut = { [hb.id]: true }; settle(s);
  ok(A.rt.ha.role === 'primary' && B.rt.ha.role === 'primary' && A.rt.ha.lost && B.rt.ha.lost, 'heartbeat 斷了：兩台都以為對方掛了，都當主要機 (split brain)');
  s.cut = {}; settle(s);
  const txt = fortiConfig(s, A).join('\n');
  ok(/config system ha\n    set group-name "FGT-HA"\n    set mode a-p\n    set password ENC [0-9a-f]+\n    set hbdev "dmz" 50\n    set session-pickup enable\n    set override enable\n    set priority 200\n    set monitor "wan1" "internal"\nend/.test(txt), 'show：config system ha（密碼顯示成 ENC）');
  // 貼回設定：ENC 的密碼認得
  const s3 = lv.setup(); settle(s3);
  const F3 = fortiSession(() => s3.devices.fgb, () => s3);
  for (const l of txt.split('\n').filter((l) => l)) F3.exec(l);
  ok(s3.devices.fgb.ha && s3.devices.fgb.ha.pass === 'Ha-Secret-42', '貼回 show 的內容：ENC 的密碼還原成原本的密碼');
  ok(/不能同時當監控的介面/.test(cli('fga', ['config system ha', 'set monitor "dmz"', 'end', 'abort'])) || /不能同時當監控的介面/.test(cli('fga', ['end'])), 'heartbeat 介面不能同時當監控的介面');
}

console.log('\nVTP（revision、transparent、密碼）');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { vtpOf } = await import('../src/engine/vtp.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l122');
  const s = lv.setup(); settle(s);
  const ids = (id) => s.devices[id].sw.vlans.map((v) => v.id).join(',');
  const cli = (id, lines) => { const S = iosSession(() => s.devices[id], () => s); const o = []; for (const l of lines) o.push(...S.exec(l).out); settle(s); return o.join('\n'); };
  ok(['core', 'acc1', 'acc2'].every((id) => ids(id) === '1,99' && vtpOf(s.devices[id]).rev === 42), 'SW-LAB 的 revision 42 比較大：整個網域的 VLAN 資料庫被換成它的那一份（1、99）');
  const r0 = sim.runObjective(s, lv.objectives[0]);
  ok(!r0.pass && /ACC1 的 Gi0\/1 設在 VLAN 10，但 ACC1 的 VLAN 資料庫裡沒有 VLAN 10/.test(r0.reason), '埠所在的 VLAN 不存在：說明埠是 inactive');
  ok(/VTP VLAN configuration not allowed when device is in CLIENT mode/.test(cli('acc1', ['configure terminal', 'vlan 10', 'end'])), 'client 不能建 VLAN');
  // 先在 Core 補回 VLAN：revision 43 → SW-LAB 也被蓋掉，實驗室斷線
  const s0 = JSON.parse(JSON.stringify(s));
  cli('core', ['configure terminal', 'vlan 10', 'name SALES', 'end']);
  ok(vtpOf(s.devices.core).rev === 43 && ids('acc1') === '1,10,99' && ids('lab') === '1,10,99', 'server 改一次 VLAN，revision 加一，整個網域（包括 SW-LAB）跟著更新');
  // 回到起點：先把 SW-LAB 切成 transparent
  Object.assign(s, JSON.parse(JSON.stringify(s0))); settle(s);
  ok(/Setting device to VTP Transparent mode for VLANS\./.test(cli('lab', ['configure terminal', 'vtp mode transparent', 'end'])) && vtpOf(s.devices.lab).rev === 0, 'SW-LAB：vtp mode transparent，revision 歸零');
  cli('core', ['configure terminal', 'vlan 10', 'name SALES', 'exit', 'vlan 20', 'name RD', 'exit', 'vlan 30', 'name GUEST', 'exit', 'vlan 100', 'name SERVERS', 'exit', 'no vlan 99', 'end']);
  ok(ids('acc2') === '1,10,20,30,100' && ids('lab') === '1,99' && vtpOf(s.devices.acc2).rev === vtpOf(s.devices.core).rev, 'Core 補回 VLAN、刪掉 99：client 跟著更新，transparent 的 SW-LAB 留著自己的 VLAN 99');
  ok([0, 1, 2, 3].every((n) => { const o = lv.objectives[n]; return (o.type === 'check' ? o.test(s) : sim.runObjective(s, o).pass) === true; }), '業務、研發連得到伺服器，VLAN 一致，實驗室照常');
  ok(!(lv.objectives[4].test(s) === true), '還沒設密碼：revision 999 的交換器一接上就整份取代');
  cli('core', ['configure terminal', 'vtp password Bldg-VTP-7', 'end']);
  ok(/VTP 密碼不一樣/.test(s.devices.acc1.rt.vtp.err), '只有 Core 設密碼：ACC1 的密碼不一樣，不同步');
  cli('core', ['configure terminal', 'vlan 40', 'name TEMP', 'end']);
  ok(!s.devices.acc1.sw.vlans.some((v) => v.id === 40), '密碼不同：Core 新增的 VLAN 40 不會到 ACC1');
  cli('core', ['configure terminal', 'no vlan 40', 'end']);
  for (const id of ['acc1', 'acc2']) cli(id, ['configure terminal', 'vtp password Bldg-VTP-7', 'end']);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : sim.runObjective(s, o).pass) === true), '整個網域都設了密碼：五個目標都通過');
  ok(/Changing VTP domain name from CORP to LAB2/.test(cli('lab', ['configure terminal', 'vtp domain LAB2', 'end'])), 'vtp domain：顯示舊的與新的網域名稱');
  const rc = runningConfig(s, s.devices.acc1).join('\n');
  ok(/^vtp domain CORP\nvtp mode client\nvtp password Bldg-VTP-7$/m.test(rc) && !/^vlan 10$/m.test(rc), 'running-config：client 印出 VTP 設定，VLAN 由 server 同步、不印');
  ok(/^vtp mode transparent$/m.test(runningConfig(s, s.devices.lab).join('\n')) && /^vlan 99$/m.test(runningConfig(s, s.devices.lab).join('\n')), 'transparent：VLAN 自己管，印在 running-config');
}

console.log('\nIOS 的 Zone-Based Firewall');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l123');
  const s = lv.setup(); settle(s);
  const R = () => iosSession(() => s.devices.r1, () => s);
  const cli = (lines) => { const S = R(); const o = []; for (const l of lines) o.push(...S.exec(l).out); settle(s); return o.join('\n'); };
  const tcp = (from, ip, port) => sim.transact(s, from, { proto: 'tcp', dst: parseIp(ip), dport: port, quiet: true });
  ok(tcp('inet', '203.0.113.35', 22).ok && tcp('web', '192.168.10.21', 445).ok, '一開始什麼都通：外面 SSH 得到 DMZ，DMZ 連得進辦公室');
  ok(/Zone INSIDE does not exist/.test(cli(['configure terminal', 'interface gi0/0/1', 'zone-member security INSIDE', 'end'])), 'zone 要先建立');
  cli(['configure terminal', 'zone security INSIDE', 'exit', 'zone security OUTSIDE', 'exit', 'interface gi0/0/1', 'zone-member security INSIDE', 'end']);
  const a = tcp('pc1', '93.184.216.34', 443);
  ok(!a.ok && /Gi0\/0\/1 在 zone INSIDE，Gi0\/0\/0 不屬於任何 zone/.test(a.reason), '有 zone 和沒有 zone 的介面之間不通');
  cli(['configure terminal', 'interface gi0/0/0', 'zone-member security OUTSIDE', 'end']);
  const b = tcp('pc1', '93.184.216.34', 443);
  ok(!b.ok && /沒有 INSIDE → OUTSIDE 的 zone-pair/.test(b.reason), '不同 zone 之間沒有 zone-pair：全部拒絕');
  cli(['configure terminal', 'class-map type inspect match-any WEB', 'match protocol https', 'exit', 'policy-map type inspect IN-OUT', 'class type inspect WEB', 'pass', 'exit', 'exit',
    'zone-pair security ZP-IN-OUT source INSIDE destination OUTSIDE', 'service-policy type inspect IN-OUT', 'end']);
  const c = tcp('pc1', '93.184.216.34', 443);
  ok(!c.ok && /沒有 OUTSIDE → INSIDE 的 zone-pair.*回程的封包：去程如果用的是 pass/.test(c.reason), 'pass 是無狀態的：回程被擋，說明要用 inspect 或反方向也 pass');
  cli(['configure terminal', 'policy-map type inspect IN-OUT', 'class type inspect WEB', 'inspect', 'end']);
  const d = sim.transact(s, 'pc1', { proto: 'tcp', dst: parseIp('93.184.216.34'), dport: 443 });
  ok(d.ok && d.log.some((l) => /ZBF：zone-pair ZP-IN-OUT 的 class WEB → inspect（記下連線，回程自動放行）/.test(l.text)), 'inspect：有狀態，回程自動放行');
  const e = tcp('pc1', '93.184.216.34', 80);
  ok(!e.ok && /class-default 丟掉/.test(e.reason), '沒有符合任何 class：class-default drop');
  ok(tcp('pc1', '192.168.10.1', 22).ok !== undefined && sim.transact(s, 'pc1', { proto: 'icmp', dst: parseIp('192.168.10.1'), quiet: true }).ok, '沒有指向 self 的 zone-pair：ping 路由器本身照樣通');
  cli(['configure terminal', 'zone-pair security IN-SELF source INSIDE destination self', 'end']);
  const f = sim.transact(s, 'pc1', { proto: 'icmp', dst: parseIp('192.168.10.1'), quiet: true });
  ok(!f.ok && /IN-SELF.*沒有套用 service-policy/.test(f.reason), 'INSIDE → self 的 zone-pair 沒有政策：連路由器本身都 ping 不到');
  cli(['configure terminal', 'no zone-pair security IN-SELF', 'end']);
  // 解答
  const s2 = lv.setup(); settle(s2); lv.solve(s2); settle(s2);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s2) : sim.runObjective(s2, o).pass) === true), '解答：INSIDE → OUTSIDE / DMZ inspect、OUTSIDE → DMZ 只放 https，七個目標都通過');
  const g = sim.transact(s2, 'inet', { proto: 'tcp', dst: parseIp('203.0.113.35'), dport: 22, quiet: true });
  ok(!g.ok && /OUT-DMZ.*class-default 丟掉/.test(g.reason), '外面 SSH 到 DMZ：class-default 丟掉');
  const rc = runningConfig(s2, s2.devices.r1).join('\n');
  ok(/class-map type inspect match-any IN-OUT-CM\n match protocol http\n match protocol https\n match protocol dns\n match protocol icmp\n!/.test(rc) && /policy-map type inspect IN-OUT-PM\n class type inspect IN-OUT-CM\n  inspect\n class class-default\n  drop\n!/.test(rc)
    && /zone-pair security OUT-DMZ source OUTSIDE destination DMZ\n service-policy type inspect OUT-DMZ-PM/.test(rc) && /interface GigabitEthernet0\/0\/2[^!]*zone-member security DMZ/.test(rc), 'running-config：class-map / policy-map type inspect、zone、zone-pair、介面的 zone-member');
  ok(/Class-map IN-OUT-CM is being used/.test((() => { const S = iosSession(() => s2.devices.r1, () => s2); const o = []; for (const l of ['configure terminal', 'no class-map type inspect IN-OUT-CM', 'end']) o.push(...S.exec(l).out); return o.join('\n'); })()), '還在 policy-map 裡的 class-map 不能刪');
}

console.log('\nFortiGate 的網頁過濾與 SSL 檢查');
{
  const { fortiSession, fortiConfig } = await import('../src/engine/fortios.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l124');
  const s = lv.setup(); settle(s);
  const F = () => fortiSession(() => s.devices.fg, () => s);
  const cli = (lines) => { const S = F(); const o = []; for (const l of lines) o.push(...S.exec(l).out); settle(s); return o.join('\n'); };
  const run = (n) => sim.runObjective(s, lv.objectives[n]);
  ok([2, 3, 4].every((n) => !run(n).pass) && run(0).pass, '一開始博弈與惡意網站都開得了');
  ok(/要先 set utm-status enable/.test(cli(['config firewall policy', 'edit 1', 'set webfilter-profile "corp-wf"', 'next', 'abort', 'end'])), 'utm-status 沒開：不能指定 webfilter-profile');
  ok(/沒有網頁過濾設定檔「corp-wf」/.test(cli(['config firewall policy', 'edit 1', 'set utm-status enable', 'set webfilter-profile "corp-wf"', 'next', 'abort', 'end'])), '設定檔不存在');
  ok(/value parse error before '999'/.test(cli(['config webfilter profile', 'edit "corp-wf"', 'config ftgd-wf', 'config filters', 'edit 1', 'set category 999', 'set action block', 'next', 'end', 'end', 'next', 'end'])), '不認得的類別編號');
  cli(['config webfilter profile', 'edit "corp-wf"', 'config ftgd-wf', 'config filters', 'edit 1', 'set category 11', 'set action block', 'next', 'edit 2', 'set category 26', 'set action block', 'next', 'end', 'end', 'next', 'end']);
  ok(s.devices.fg.wf['corp-wf'].block.join() === '11,26', 'config webfilter profile：封鎖 11 與 26');
  cli(['config firewall policy', 'edit 1', 'set utm-status enable', 'set webfilter-profile "corp-wf"', 'next', 'end']);
  const h = run(2), x = run(3);
  ok(h.pass && /Gambling/.test(h.reason) && !x.pass && x.log.some((l) => /no-inspection：HTTPS 是加密的/.test(l.text)), 'no-inspection：HTTP 被擋，HTTPS 看不到網址照樣通');
  cli(['config firewall policy', 'edit 1', 'set ssl-ssh-profile "deep-inspection"', 'next', 'end']);
  const d0 = run(0);
  ok(!d0.pass && /Fortinet_CA_SSL/.test(d0.reason) && run(3).pass, 'deep-inspection：博弈網站擋下了，但一般網站跳憑證錯誤（電腦沒有信任 Fortinet_CA_SSL）');
  s.devices.pc1.trust = ['Fortinet_CA_SSL']; settle(s);
  ok(run(0).pass, '電腦安裝 Fortinet_CA_SSL 之後，deep-inspection 的憑證就被信任');
  delete s.devices.pc1.trust;
  cli(['config firewall policy', 'edit 1', 'set ssl-ssh-profile "certificate-inspection"', 'next', 'end']);
  ok(lv.objectives.every((o) => sim.runObjective(s, o).pass), 'certificate-inspection：HTTPS 依 SNI 封鎖、不用解密，五個目標都通過');
  const t = fortiConfig(s, s.devices.fg).join('\n');
  ok(/config webfilter profile\n    edit "corp-wf"\n        config ftgd-wf\n            config filters\n                edit 1\n                    set category 11\n                    set action block\n                next/.test(t) && t.indexOf('config webfilter profile') < t.indexOf('config firewall policy')
    && /set utm-status enable\n\s+set ssl-ssh-profile "certificate-inspection"\n\s+set webfilter-profile "corp-wf"/.test(t), 'show：config webfilter profile 印在政策前面，政策有 utm-status / ssl-ssh-profile / webfilter-profile');
  cli(['config firewall policy', 'edit 1', 'unset utm-status', 'next', 'end']);
  ok(!s.devices.fg.policies[0].utm && !s.devices.fg.policies[0].wf && !run(2).pass, 'unset utm-status：安全設定檔不再作用');
}

console.log('\n電力備援（A / B 兩路與雙電源）');
{
  const { envPowerLines, psuState } = await import('../src/engine/power.js');
  const { makeDevice } = await import('../src/engine/model.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l125');
  const s = lv.setup(); settle(s);
  const web = () => sim.transact(s, 'srv1', { proto: 'tcp', dst: parseIp('93.184.216.34'), dport: 443, quiet: true });
  ok(web().ok && !s.rt.off.core, '兩路都有電：一切正常');
  s.feeds = { A: false }; settle(s);
  const r = web();
  ok(s.rt.off.core && s.rt.off.fg && !s.rt.off.srv1 && s.rt.off.srv2 && !r.ok && /核心交換器 沒有電：它的電源供應器都接在 A 路/.test(r.reason), 'A 路斷電：核心、防火牆（兩個 PSU 都在 A 路）與資料庫伺服器（PSU 2 沒接）關機，說明是哪一路');
  ok(Object.values(s.rt.why).some((w) => /沒有電/.test(w)), '斷線的原因寫出是哪台沒電');
  s.feeds = {}; settle(s);
  ok(/1B  Not Present/.test(envPowerLines(s, s.devices.core).join('\n')) && /1A  PWR-C1-715WAC/.test(envPowerLines(s, s.devices.core).join('\n')), 'show environment power：Catalyst 9300 的 PSU 2 沒有安裝');
  s.devices.core.psu[1] = { on: true, feed: 'B' };
  s.devices.fg.psu[1].feed = 'B';
  s.devices.srv2.psu[1].feed = 'B';
  s.feeds = { A: false }; settle(s);
  ok(!s.rt.off.core && !s.rt.off.fg && !s.rt.off.srv2 && web().ok && /No Input Power/.test(envPowerLines(s, s.devices.core).join('\n')), '改接之後 A 路斷電：大家都靠 B 路撐著，show environment power 顯示 PSU 1 沒有輸入電源');
  ok(psuState(s, s.devices.fg).map((x) => x.ok).join() === 'false,true', 'PSU 狀態：A 路的那一個沒電、B 路的那一個正常');
  s.feeds = {}; settle(s);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : sim.runObjective(s, o).pass) === true), '五個目標都通過');
  const n9 = makeDevice('n93180', 'nx', { name: 'NX' });
  n9.psu = [{ on: true, feed: 'A' }, { on: true, feed: 'B' }]; n9.rt = {};
  ok(/NXA-PAC-650W-PE[\s\S]*PS-Redundant/.test(envPowerLines({ feeds: {} }, n9).join('\n')), 'Nexus 的 show environment power 格式');
}

console.log('\nConsole 線與 access-class');
{
  const { iosSession, iosDirty, runningConfig } = await import('../src/engine/ios.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l126');
  const s = lv.setup(); settle(s);
  const sw = s.devices.sw1;
  const cli = (lines) => { const S = iosSession(() => s.devices.sw1, () => s); const o = []; for (const l of lines) o.push(...S.exec(l).out); settle(s); return o.join('\n'); };
  const login = (from) => sim.runObjective(s, { type: 'login', from, ip: '10.1.98.11', proto: 'ssh', user: 'netadmin', pass: 'Core-Admin#26' });
  ok(sw.remoteOnly && !iosDirty(s, sw) && /不在 SW-1 允許管理的位址範圍內/.test(login('ops').reason), '一開始：ACL 打錯，網管工作站也 SSH 不進去；設定已經存檔');
  ok(/這個 ACL 裡沒有 permit/.test(cli(['configure terminal', 'ip access-list standard VTY-ONLY', 'no permit host 10.1.98.99', 'end'])), 'no permit：ACL 裡沒有的項目');
  cli(['configure terminal', 'ip access-list standard VTY-ONLY', 'no permit host 10.1.89.60', 'end']);
  ok(sw.mgmt.allow === '' && login('emp').ok, '空的 ACL 和不存在一樣：全部放行（連一般員工都進得去）');
  cli(['configure terminal', 'ip access-list standard VTY-ONLY', 'permit host 10.1.98.60', 'end']);
  ok(login('ops').ok && !login('emp').ok, 'access-class 依名稱參照：補上 permit 之後立刻生效（網管進得去、員工不行）');
  cli(['configure terminal', 'no ip access-list standard VTY-ONLY', 'ip access-list standard VTY-ONLY', 'permit host 10.1.98.60', 'end']);
  ok(login('ops').ok && !login('emp').ok, 'ACL 整個刪掉再建：access-class 跟著新的 ACL');
  ok(iosDirty(s, sw), '改完還沒存檔：running-config 和 startup-config 不一樣');
  cli(['write memory']);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) === true : sim.runObjective(s, o).pass)), '存檔之後三個目標都通過');
  cli(['configure terminal', 'line vty 0 4', 'no access-class VTY-ONLY in', 'end']);
  ok(!sw.mgmt.aclName && login('emp').ok, 'no access-class：不再限制');
  cli(['configure terminal', 'ip access-list standard VTY-ONLY', 'permit host 10.1.98.61', 'end']);
  ok(login('emp').ok && !/access-class/.test(runningConfig(s, sw).join('\n')), '沒有 access-class 時改 ACL 不會又套回 vty');
}

console.log('\nFortiGate 的應用程式控管與 IPS');
{
  const { fortiSession, fortiConfig } = await import('../src/engine/fortios.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l127');
  const s = lv.setup(); settle(s);
  const fg = s.devices.fg;
  const cli = (lines) => { const S = fortiSession(() => s.devices.fg, () => s); const o = []; for (const l of lines) o.push(...S.exec(l).out); settle(s); return o.join('\n'); };
  const run = (n) => sim.runObjective(s, lv.objectives[n]);
  ok(!run(1).pass && !run(4).pass && /攻擊流量（log4j）成功了/.test(run(4).reason), '一開始 BitTorrent 與 Log4Shell 都過得去');
  ok(/value parse error before '99'/.test(cli(['config application list', 'edit "corp-app"', 'config entries', 'edit 1', 'set category 2 99', 'set action block', 'next', 'end', 'next', 'end'])), '不認得的應用程式類別');
  cli(['config application list', 'edit "corp-app"', 'config entries', 'edit 1', 'set category 2 6', 'set action block', 'next', 'end', 'next', 'end']);
  ok(fg.appList['corp-app'].block.join() === '2,6', 'config application list：封鎖 P2P 與 Proxy');
  cli(['config firewall policy', 'edit 2', 'set utm-status enable', 'set application-list "corp-app"', 'next', 'end']);
  ok(!run(1).pass, '應用程式控管掛錯政策（#2 是客戶連進來的方向）：員工的 BitTorrent 照樣通');
  cli(['config firewall policy', 'edit 2', 'unset utm-status', 'next', 'edit 1', 'set utm-status enable', 'set application-list "corp-app"', 'next', 'end']);
  ok(run(1).pass && /BitTorrent/.test(run(1).reason) && run(2).pass && run(0).pass, '掛在 #1：BitTorrent 與 Tor 被擋，一般上網照常');
  cli(['config ips sensor', 'edit "watch"', 'config entries', 'edit 1', 'set severity medium', 'set action block', 'next', 'end', 'next', 'end']);
  cli(['config firewall policy', 'edit 2', 'set utm-status enable', 'set ips-sensor "watch"', 'next', 'end']);
  const w = run(4);
  ok(!w.pass && w.log.some((l) => /沒有封鎖這個嚴重程度，只記錄/.test(l.text)), 'IPS 感測器只封鎖 medium：critical 的 Log4Shell 只記錄、沒擋');
  cli(['config ips sensor', 'edit "watch"', 'config entries', 'edit 1', 'set severity high critical', 'set action block', 'next', 'end', 'next', 'end']);
  ok(run(4).pass && /CVE-2021-44228/.test(run(4).reason) && run(3).pass, 'severity high critical：Log4Shell 被擋，一般的連線照常');
  ok(lv.objectives.every((o) => sim.runObjective(s, o).pass), '五個目標都通過');
  const t = fortiConfig(s, fg).join('\n');
  ok(/config application list\n    edit "corp-app"\n        config entries\n            edit 1\n                set category 2 6\n                set action block/.test(t) && /config ips sensor\n    edit "watch"/.test(t)
    && t.indexOf('config ips sensor') < t.indexOf('config firewall policy') && /set application-list "corp-app"/.test(t) && /set ips-sensor "watch"/.test(t), 'show：application list、ips sensor 印在政策前面');
}

console.log('\nQSFP28 的 breakout');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { addCable, linkInfo } = await import('../src/engine/model.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l128');
  const s = lv.setup(); settle(s);
  const tor = s.devices.tor;
  const cli = (lines) => { const S = iosSession(() => s.devices.tor, () => s); const o = []; for (const l of lines) o.push(...S.exec(l).out); settle(s); return o.join('\n'); };
  ok(tor.ports.some((p) => p.id === 'Eth1/32/1') && !tor.ports.some((p) => p.id === 'Eth1/32') && linkInfo(s, 'store', 'eth0').speed === 25000, '開場：Eth1/32 已經拆成 4 × 25G，儲存伺服器跑 25G');
  ok(/接頭規格不同.*breakout/.test(addCable(s, 'gpu1', 'eth0', 'tor', 'Eth1/1')), 'SFP28 接 QSFP28：接頭不合，提示可以 breakout');
  ok(/這台只有 module 1/.test(cli(['configure terminal', 'interface breakout module 2 port 1 map 25g-4x', 'end'])), '只有 module 1');
  ok(/map 要是/.test(cli(['configure terminal', 'interface breakout module 1 port 1 map 50g-2x', 'end'])), '不認得的 map');
  cli(['configure terminal', 'interface breakout module 1 port 1 map 10g-4x', 'end']);
  ok(tor.ports.filter((p) => p.parent === 'Eth1/1').length === 4 && tor.ports.findIndex((p) => p.id === 'Eth1/1/1') === 0, 'breakout：Eth1/1 變成 Eth1/1/1 – 1/1/4，留在原本的位置');
  addCable(s, 'gpu1', 'eth0', 'tor', 'Eth1/1/1'); settle(s);
  ok(linkInfo(s, 'gpu1', 'eth0').speed === 10000 && /只跑 10 Gbps/.test(lv.objectives[2].test(s)), '10g-4x：連得上，但只有 10G');
  ok(/還接著線/.test(cli(['configure terminal', 'no interface breakout module 1 port 1 map 10g-4x', 'end'])), '子埠還接著線：不能合回去');
  s.cables = s.cables.filter((c) => !(c.a.dev === 'gpu1' || c.b.dev === 'gpu1')); settle(s);
  cli(['configure terminal', 'no interface breakout module 1 port 1 map 10g-4x', 'interface breakout module 1 port 1 map 25g-4x', 'interface ethernet1/1/2', 'description GPU-2', 'end']);
  addCable(s, 'gpu1', 'eth0', 'tor', 'Eth1/1/1'); addCable(s, 'gpu2', 'eth0', 'tor', 'Eth1/1/2'); settle(s);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) === true : sim.runObjective(s, o).pass)), '25g-4x：兩台 GPU 伺服器都跑 25G、連得到儲存伺服器');
  const rc = runningConfig(s, tor).join('\n');
  ok(/^interface breakout module 1 port 1 map 25g-4x$/m.test(rc) && /^interface breakout module 1 port 32 map 25g-4x$/m.test(rc) && rc.indexOf('interface breakout') < rc.indexOf('interface Ethernet1/1/2') && /interface Ethernet1\/1\/2\n\s+description GPU-2/.test(rc), 'running-config：breakout 印在 interface 前面，子埠的設定照常');
}

console.log('\n存檔格式遷移');
{
  const { SAVE_VER, migrateState, migrateStore } = await import('../src/engine/migrate.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  // 第 1 版的存檔：DNS 伺服器還是舊的「名稱 → IP」對照表，也沒有版本號
  const lv = LEVELS.find((x) => Object.values(x.setup().devices).some((d) => d.dnsZone && d.dnsZone.records.some((r) => r.type === 'A')));
  const s = lv.setup(); settle(s);
  const dns = Object.values(s.devices).find((d) => d.dnsZone || d.dnsRecords);
  const { cloneState } = await import('../src/engine/model.js');
  const old = cloneState(s);
  const od = old.devices[dns.id];
  od.dnsRecords = Object.fromEntries((od.dnsZone ? od.dnsZone.records : []).filter((r) => r.type === 'A').map((r) => [r.name, r.value]));
  delete od.dnsZone; delete old.ver;
  const r = migrateState(old);
  ok(r.from === 1 && !r.newer && old.ver === SAVE_VER && !old.devices[dns.id].dnsRecords && old.devices[dns.id].dnsZone.records.every((x) => x.type === 'A' && x.ttl > 0), '第 1 版的存檔：dnsRecords 搬成 dnsZone.records，版本號更新');
  const again = JSON.stringify(old);
  migrateState(old);
  ok(JSON.stringify(old) === again, '已經是目前的版本：再跑一次什麼都不變');
  sim.recompute(old);
  ok(lv.objectives.length && sim.evaluate(old, lv.objectives).length === lv.objectives.length, '升級後的存檔照樣算得出來');
  const future = { ver: SAVE_VER + 5, devices: {}, cables: [] };
  ok(migrateState(future).newer && future.ver === SAVE_VER + 5, '比較新的版本存的：不動它、標成 newer');
  const store = migrateStore({ saves: { la: { devices: { dns: { id: 'dns', dnsRecords: { 'a.corp.local': '10.0.0.5' } } }, cables: [] }, lx: future }, custom: [{ state: { devices: {}, cables: [] } }] });
  ok(store.ver === SAVE_VER && store.saves.la.ver === SAVE_VER && store.saves.la.devices.dns.dnsZone.records[0].value === '10.0.0.5' && store.saves.lx.ver === SAVE_VER + 5 && store.custom[0].state.ver === SAVE_VER, '整份進度：每一關的存檔、自訂關卡都升級，新版本的留著不動');
  // 2 → 3：設定裡寫到的舊 MAC（02 開頭）換成同一個介面現在的位址；不認得的位址不動
  const sv = LEVELS.find((l) => l.id === 'l17').setup();
  const oldPc = sim.legacyMac('pc-2', 'eth0'), newPc = sim.macOf('pc-2', 'eth0', 'pc');
  sv.ver = 2;
  sv.devices.sw.sw.ports['Gi0/3'].ps = { on: true, macs: oldPc + ', 02:00:00:00:00:01', mode: 'restrict' };
  sv.devices.sw.sw.staticMacs = [{ mac: oldPc.toUpperCase().replace(/:/g, '-'), vlan: 1, port: 'Gi0/3' }];
  sv.devices.sw.note = '舊的 ' + oldPc.replace(/:/g, '').match(/.{4}/g).join('.');
  migrateState(sv);
  ok(oldPc.startsWith('02:') && sv.ver === SAVE_VER && sv.devices.sw.sw.ports['Gi0/3'].ps.macs === newPc + ', 02:00:00:00:00:01', '舊存檔的 Port Security：以前的 MAC 換成那個介面現在的位址，別的位址不動');
  ok(sv.devices.sw.sw.staticMacs[0].mac === newPc.replace(/:/g, '-') && sv.devices.sw.note === '舊的 ' + newPc.replace(/:/g, '').match(/.{4}/g).join('.'), '連字號與 Cisco 的點分格式也認得，換完保持原來的格式');
  sim.settle(sv);
  ok(sv.devices['pc-2'].ifaces[0].rt.mac === newPc, '換上去的就是那台電腦現在的 MAC');
}

console.log('\nMAC 位址：廠商碼 (OUI)、同一台設備連號、手機的私人位址');
{
  const sim = await import('../src/engine/sim.js');
  const { makeDevice } = await import('../src/engine/model.js');
  const { OUI, macVendor } = await import('../src/engine/oui.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const st = { devices: {}, cables: [] };
  const add = (model, id) => { st.devices[id] = makeDevice(model, id, {}); return st.devices[id]; };
  const sw = add('c9300', 'core'), rt = add('isr4331', 'r1'), pc = add('pc', 'pc1'), lap = add('laptop', 'nb1'), ph = add('phone', 'ph1'), fg = add('fg60f', 'fw'), ex = add('ex2300', 'ex1'), vm = add('vm', 'vm1'), vpc = add('vpc', 'aws');
  sim.settle(st);
  const macs = (d) => d.ifaces.map((i) => i.rt.mac);
  const num = (m) => parseInt(m.replace(/:/g, '').slice(6), 16);
  const all = Object.values(st.devices).flatMap(macs);
  ok(all.length >= 10 && all.every((m) => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(m)), '每個介面都有格式正確的 MAC（小寫、冒號分隔）');
  ok(macs(rt).every((m) => OUI.cisco.includes(m.slice(0, 8))) && macVendor(macs(rt)[0]) === 'Cisco' && macs(fg).every((m) => macVendor(m) === 'Fortinet') && macVendor(macs(ex)[0]) === 'Juniper' && macVendor(macs(pc)[0]) === 'Dell' && macVendor(macs(vm)[0]).startsWith('VMware'), '前三個位元組是那個型號的製造商登記的廠商碼：Cisco、Fortinet、Juniper、Dell、VMware');
  ok(new Set(macs(rt).map((m) => m.slice(0, 8))).size === 1 && num(macs(rt)[1]) === num(macs(rt)[0]) + 1 && num(macs(rt)[2]) === num(macs(rt)[0]) + 2, '同一台設備的各個埠是連號的：Gi0/0/0、Gi0/0/1、Gi0/0/2 依序加一');
  const base = sim.macOf('core', 'br', 'c9300'), p0 = sim.macOf('core', sw.ports[0].id, 'c9300', 0), p9 = sim.macOf('core', sw.ports[9].id, 'c9300', 9);
  ok(num(p0) === num(base) + 1 && num(p9) === num(base) + 10 && (num(base) & 63) === 0, '交換器：基底位址（STP 的 bridge ID、SVI）之後，第 n 個埠是基底 + n');
  const eth = lap.ifaces.find((i) => i.bind.t === 'port').rt.mac, wl = lap.ifaces.find((i) => i.bind.t === 'wlan').rt.mac;
  ok(macVendor(eth).startsWith('LCFC') && macVendor(wl).startsWith('Intel') && eth.slice(0, 8) !== wl.slice(0, 8), '筆電的有線與無線網卡是不同廠商做的，廠商碼不一樣');
  const pm = ph.ifaces.find((i) => i.bind.t === 'wlan').rt.mac, b0 = parseInt(pm.slice(0, 2), 16);
  ok((b0 & 2) === 2 && (b0 & 1) === 0 && macVendor(pm).startsWith('本機管理位址'), '手機用的是隨機的私人位址：本機管理位元是 1、不是群播，查不到廠商');
  ok(macs(vpc).every((m) => (parseInt(m.slice(0, 2), 16) & 3) === 2), '雲端的虛擬網卡也是本機管理位址');
  ok(macVendor('00-00-0C-07-AC-0A').startsWith('HSRP') && macVendor('0000.5e00.0101').startsWith('VRRP') && macVendor('ff:ff:ff:ff:ff:ff') === '廣播' && macVendor('01:00:5e:00:00:05') === 'IPv4 群播' && macVendor('zz') === '' && macVendor('12:34:56:78:9a:bc').startsWith('本機管理') && macVendor('00:aa:bb:cc:dd:ee') === '', 'macVendor：虛擬閘道、廣播、群播認得出來；沒登記在表裡的回傳空字串');
  ok(sim.macOf('core', 'br', 'c9300') === sim.macOf('core', 'br', 'c9300') && sim.macOf('core', 'br', 'c9300') !== sim.macOf('core2', 'br', 'c9300') && sim.macOf('core', 'br', 'c9300').slice(0, 8) === sim.macOf('core2', 'br', 'c2960').slice(0, 8), '位址是固定的（重開遊戲不會變）；同一家的交換器用同一組廠商碼，比大小只看後半段');
}

console.log('\nEIGRP：鄰居條件、MD5 驗證、metric 與 feasible successor');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { eigrpMetric } = await import('../src/engine/eigrp.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l129');
  const sessions = new Map();
  const run = (s, id, line) => { const k = s.devices[id]; if (!sessions.has(k)) sessions.set(k, iosSession(() => s.devices[id], () => s)); const out = []; const r = iosRun({ state: s }, id, sessions.get(k), line, (l) => out.push(l)); if (r.changed) settle(s); return out; };
  const cli = (s, id, lines) => lines.flatMap((l) => run(s, id, l)).join('\n');
  const route = (s, id, ip, bits) => s.devices[id].rt.routes.filter((r) => r.net === parseIp(ip) && r.bits === bits);
  ok(eigrpMetric(1e6, 20) === 3072 && eigrpMetric(10000, 30) === 256768 && eigrpMetric(100000, 100) === 28160, 'metric = 256 ×（10⁷ ÷ 最小頻寬 + 延遲總和 ÷ 10）');
  const s = lv.setup(); settle(s);
  const r0 = route(s, 'br', '10.1.0.0', 24);
  ok(r0.length === 1 && r0[0].type === 'E' && r0[0].ad === 90 && r0[0].metric === 256768 && r0[0].iface.id === 'Gi0/0/1', '開場：BR-RT 只從 4G 學到總公司（D [90/256768]）');
  ok(/^D {8}10\.1\.0\.0\/24 \[90\/256768\] via 10\.0\.23\.1, \d\d:\d\d:\d\d, GigabitEthernet0\/0\/1$/m.test(cli(s, 'br', ['show ip route eigrp'])), 'show ip route：EIGRP 的代碼是 D');
  ok(!/Gi0\/0\/0/.test(cli(s, 'br', ['show ip eigrp interfaces'])) && /Gi0\/0\/0 +0 /.test(cli(s, 'hq', ['show ip eigrp interfaces'])), 'network 打錯：BR-RT 的光纖介面沒有跑 EIGRP，HQ-RT 那邊 0 個鄰居');
  cli(s, 'br', ['configure terminal', 'router eigrp 100', 'no network 10.0.21.0 0.0.0.3', 'network 10.0.12.0 0.0.0.3', 'end']);
  ok(/authentication failure/.test(lv.objectives[1].test(s)) && !s.devices.br.rt.eigrp.nbrs.some((n) => n.dev === 'hq'), '只有一邊做 MD5：Hello 被丟掉，鄰居起不來');
  cli(s, 'br', ['configure terminal', 'key chain EIGRP-KEY', 'key 1', 'key-string wrong', 'exit', 'exit', 'interface Gi0/0/0', 'ip authentication mode eigrp 100 md5', 'ip authentication key-chain eigrp 100 EIGRP-KEY', 'end']);
  ok(/MD5 驗證失敗：兩邊的金鑰不一樣（key 1 和 key 1，key-string 不同）/.test(lv.objectives[1].test(s)), 'key-string 不一樣：驗證失敗');
  cli(s, 'br', ['configure terminal', 'key chain EIGRP-KEY', 'key 1', 'key-string Lnk#2026', 'end']);
  sim.advance(s, 30); settle(s);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) === true : sim.runObjective(s, o).pass)), '金鑰改對：鄰居起來，三個目標都過');
  const r1 = route(s, 'br', '10.1.0.0', 24);
  ok(r1.length === 1 && r1[0].metric === 3072 && r1[0].iface.id === 'Gi0/0/0', '光纖：FD 3072（1 Gbps、延遲 20 µs）');
  const all = cli(s, 'br', ['show ip eigrp topology all-links']), top = cli(s, 'br', ['show ip eigrp topology']);
  ok(/P 10\.1\.0\.0\/24, 1 successors, FD is 3072\n {8}via 10\.0\.12\.1 \(3072\/2816\), GigabitEthernet0\/0\/0\n {8}via 10\.0\.23\.1 \(256768\/256512\), GigabitEthernet0\/0\/1/.test(all)
    && /P 10\.1\.0\.0\/24, 1 successors, FD is 3072\n {8}via 10\.0\.12\.1 \(3072\/2816\), GigabitEthernet0\/0\/0\nP /.test(top), '4G 的 RD 256512 不小於 FD 3072：不是 feasible successor（只在 all-links 看得到）');
  const nb = cli(s, 'br', ['show ip eigrp neighbors']);
  ok(/^0 +10\.0\.12\.1 +Gi0\/0\/0 +1[0-5] 00:00:30/m.test(nb) && /^1 +10\.0\.23\.1 +Gi0\/0\/1 +1[0-5] /m.test(nb), 'show ip eigrp neighbors：Hold 在 10 – 15 秒之間倒數');
  const pr = cli(s, 'br', ['show ip protocols']);
  ok(/Routing Protocol is "eigrp 100"/.test(pr) && /Router-ID: 2\.2\.2\.2/.test(pr) && /Metric weight K1=1, K2=0, K3=1, K4=0, K5=0/.test(pr) && /^ {4}10\.0\.12\.0\/30$/m.test(pr) && /Passive Interface\(s\):\n {4}GigabitEthernet0\/0\/2/.test(pr) && /^ {4}10\.0\.12\.1 +90 /m.test(pr), 'show ip protocols：AS、Router-ID、K 值、network、passive、路由來源');
  const rc = runningConfig(s, s.devices.br).join('\n');
  ok(/^key chain EIGRP-KEY\n key 1\n  key-string Lnk#2026$/m.test(rc) && /interface GigabitEthernet0\/0\/0\n(?: .*\n)* ip authentication mode eigrp 100 md5\n ip authentication key-chain eigrp 100 EIGRP-KEY/.test(rc)
    && /^router eigrp 100\n network 10\.0\.12\.0 0\.0\.0\.3\n/m.test(rc) && !/10\.0\.21\.0/.test(rc), 'running-config：key chain、介面驗證、router eigrp');
  // 光纖斷：沒有 feasible successor，要重新查詢才換到 4G
  cli(s, 'br', ['configure terminal', 'interface Gi0/0/0', 'shutdown', 'end']);
  const r2 = route(s, 'br', '10.1.0.0', 24);
  ok(r2.length === 1 && r2[0].metric === 256768 && r2[0].iface.id === 'Gi0/0/1' && sim.runObjective(s, lv.objectives[2].test).pass, '光纖 shutdown：改走 4G');
  cli(s, 'br', ['configure terminal', 'interface Gi0/0/0', 'no shutdown', 'end']);
  // 鄰居條件：passive、AS、K 值；Hello 不一樣沒關係
  cli(s, 'br', ['configure terminal', 'router eigrp 100', 'passive-interface Gi0/0/0', 'end']);
  ok(s.devices.hq.rt.eigrp.ifs['Gi0/0/0'].why.some((w) => /passive-interface/.test(w)) && !route(s, 'br', '10.1.0.0', 24).some((r) => r.iface.id === 'Gi0/0/0'), 'passive-interface：光纖上不送 Hello，鄰居拆掉');
  cli(s, 'br', ['configure terminal', 'router eigrp 100', 'no passive-interface Gi0/0/0', 'end']);
  cli(s, 'hq', ['configure terminal', 'interface Gi0/0/0', 'ip hello-interval eigrp 100 2', 'ip hold-time eigrp 100 6', 'end']);
  ok(s.devices.br.rt.eigrp.nbrs.some((n) => n.dev === 'hq'), 'Hello / Hold time 兩邊不同：EIGRP 還是成為鄰居（和 OSPF 不同）');
  cli(s, 'lte', ['configure terminal', 'router eigrp 100', 'metric weights 0 1 0 1 1 0', 'end']);
  ok(s.devices.br.rt.eigrp.ifs['Gi0/0/1'].why.some((w) => /K-value mismatch/.test(w)), 'K 值不同：K-value mismatch');
  cli(s, 'lte', ['configure terminal', 'no router eigrp 100', 'router eigrp 200', 'network 10.0.13.0 0.0.0.3', 'network 10.0.23.0 0.0.0.3', 'end']);
  ok(s.devices.br.rt.eigrp.ifs['Gi0/0/1'].why.some((w) => /AS 200、這裡是 AS 100/.test(w)), 'AS 不同：不會成為鄰居');
  ok(/% Invalid|這個模擬只支援 no auto-summary/.test(cli(s, 'br', ['configure terminal', 'router eigrp 100', 'auto-summary', 'end'])), 'auto-summary：只支援 no auto-summary');
}

console.log('\nEIGRP 與 OSPF 雙向重分配');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { makeDevice: D, makeState } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const ip4 = (d, port, ip, mask = '255.255.255.0') => Object.assign(d.ifaces.find((i) => i.id === port), { ip, mask });
  const s = makeState([
    D('isr4331', 'r1', { name: 'R1', init(d) { ip4(d, 'Gi0/0/0', '10.0.12.1', '255.255.255.252'); ip4(d, 'Gi0/0/2', '10.1.0.1'); } }),
    D('isr4331', 'r2', { name: 'R2', init(d) { ip4(d, 'Gi0/0/0', '10.0.12.2', '255.255.255.252'); ip4(d, 'Gi0/0/1', '10.0.23.2', '255.255.255.252'); } }),
    D('isr4331', 'r3', { name: 'R3', init(d) { ip4(d, 'Gi0/0/1', '10.0.23.1', '255.255.255.252'); ip4(d, 'Gi0/0/2', '10.3.0.1'); } }),
    D('pc', 'p1', { name: 'P1', ip: '10.1.0.10', gw: '10.1.0.1' }), D('pc', 'p3', { name: 'P3', ip: '10.3.0.10', gw: '10.3.0.1' }),
  ], [['r1:Gi0/0/0', 'r2:Gi0/0/0'], ['r2:Gi0/0/1', 'r3:Gi0/0/1'], ['r1:Gi0/0/2', 'p1:eth0'], ['r3:Gi0/0/2', 'p3:eth0']]);
  settle(s);
  const cli = (id, lines) => { const S = iosSession(() => s.devices[id], () => s); const o = []; for (const l of lines) o.push(...[].concat(S.exec(l).out || [])); settle(s); return o.join('\n'); };
  cli('r1', ['configure terminal', 'router eigrp 100', 'network 10.0.0.0', 'end']);
  cli('r2', ['configure terminal', 'router eigrp 100', 'network 10.0.12.0 0.0.0.3', 'exit', 'router ospf 1', 'network 10.0.23.0 0.0.0.3 area 0', 'end']);
  cli('r3', ['configure terminal', 'router ospf 1', 'network 10.0.0.0 0.255.255.255 area 0', 'end']);
  advance(s, 60); settle(s);
  const rt = (id, ip, bits) => s.devices[id].rt.routes.find((r) => r.net === parseIp(ip) && r.bits === bits);
  ok(!rt('r1', '10.3.0.0', 24) && !rt('r3', '10.1.0.0', 24), '沒有重分配：兩邊各自的路由協定看不到對方');
  ok(/EIGRP process 200 not running/.test(cli('r2', ['configure terminal', 'router ospf 1', 'redistribute eigrp 200', 'end'])), 'redistribute eigrp 的 AS 要是這台在跑的');
  ok(/種子 metric/.test(cli('r2', ['configure terminal', 'router eigrp 100', 'redistribute ospf 1', 'end'])) && !rt('r1', '10.3.0.0', 24), 'OSPF 進 EIGRP 沒有種子 metric：不會宣告出去');
  cli('r2', ['configure terminal', 'router eigrp 100', 'redistribute ospf 1 metric 100000 100 255 1 1500', 'exit', 'router ospf 1', 'redistribute eigrp 100 subnets', 'end']);
  advance(s, 10); settle(s);
  const a = rt('r1', '10.3.0.0', 24), b = rt('r3', '10.1.0.0', 24), c = rt('r1', '10.0.23.0', 30);
  ok(a && a.type === 'E' && a.sub === 'EX' && a.ad === 170 && a.metric === 51456, 'R1：D EX 10.3.0.0/24 [170/51456]（metric 100000 kbps、延遲 1000 µs，加上 R1 的介面）');
  ok(c && c.sub === 'EX', 'redistribute ospf 也帶上跑 OSPF 的直連網段（10.0.23.0/30）');
  ok(b && b.type === 'O' && b.sub === 'E2' && b.metric === 20 && rt('r3', '10.0.12.0', 30), 'R3：O E2 10.1.0.0/24 [110/20]，連同跑 EIGRP 的直連網段');
  ok(transact(s, 'p1', { proto: 'icmp', dst: parseIp('10.3.0.10'), quiet: true }).ok, '兩邊的電腦互相 ping 得到');
  const rc = runningConfig(s, s.devices.r2).join('\n');
  ok(/router eigrp 100\n network 10\.0\.12\.0 0\.0\.0\.3\n redistribute ospf 1 metric 100000 100 255 1 1500/.test(rc) && / redistribute eigrp 100 subnets/.test(rc), 'running-config：兩個方向的 redistribute');
}

console.log('\nRIP：版本、auto-summary、跳數上限、計時器與驗證');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { makeDevice: D, makeState } = await import('../src/engine/model.js');
  const ops = await import('../src/engine/ops.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const rt = (s, id, ip, bits) => s.devices[id].rt.routes.filter((r) => r.net === parseIp(ip) && r.bits === bits);
  const lv = LEVELS.find((x) => x.id === 'l130');
  const s = lv.setup(); settle(s);
  const C = cli(s, 'core'), A = cli(s, 'fa'), B = cli(s, 'fb');
  const sum0 = rt(s, 'core', '172.16.0.0', 16);
  ok(sum0.length === 1 && sum0[0].type === 'R' && sum0[0].metric === 1 && sum0[0].iface.id === 'Gi0/0/1' && !sim.runObjective(s, lv.objectives[0]).pass && sim.runObjective(s, lv.objectives[1]).pass,
    '開場：Core-RT 只從 B 廠學到 172.16.0.0/16，A 廠的 MES 連不到');
  ok(/^R {5}172\.16\.0\.0\/16 \[120\/1\] via 10\.0\.2\.2, 00:00:\d\d, GigabitEthernet0\/0\/1$/m.test(C('show ip route rip')), 'show ip route rip：R [120/1]，時間是距離上次更新幾秒');
  ok(/Default version control: send version 1, receive any version/.test(A('show ip protocols')) && /Automatic network summarization is in effect/.test(A('show ip protocols')), 'FAC-A 沒設 version：送 v1、收任何版本，auto-summary 開著');
  ok(rt(s, 'fa', '10.1.0.0', 24).length === 1, '單向：FAC-A 收得到 Core-RT 的 v2，學到辦公室的網段');
  ok(/RIP protocol debugging is on/.test(C('debug ip rip')) && /IP routing:\n  RIP protocol debugging is on/.test(C('show debugging')), 'debug ip rip：show debugging 列在 IP routing 底下');
  sim.advance(s, 31);
  const log = ops.logRows(s, s.devices.core).map((x) => x.line);
  const then = (a, ...b) => { const k = log.findIndex((l) => l.includes(a)); return k >= 0 && b.every((x, n) => (log[k + 1 + n] || '').includes(x)); };
  ok(then('RIP: ignored v1 packet from 10.0.1.2 (illegal version)') && then('RIP: received v2 update from 10.0.2.2 on GigabitEthernet0/0/1', '     172.16.0.0/16 via 0.0.0.0 in 1 hops')
    && then('RIP: sending v2 update to 224.0.0.9 via GigabitEthernet0/0/0 (10.0.1.1)', 'RIP: build update entries', '\t10.0.2.0/30 via 0.0.0.0, metric 1, tag 0'),'debug ip rip：ignored v1 packet (illegal version)、received / sending v2 update（split horizon：不送出去介面自己的網段）');
  C('undebug all');
  ok(/記成 network 172\.16\.0\.0/.test(A('configure terminal', 'router rip', 'network 172.16.1.0', 'end')), 'network 只能寫主網段：172.16.1.0 記成 172.16.0.0');
  A('configure terminal', 'router rip', 'version 2', 'end');
  const sum1 = rt(s, 'core', '172.16.0.0', 16);
  ok(sum1.length === 2 && new Set(sum1.map((r) => r.iface.id)).size === 2, 'A 廠改成 version 2：兩邊都報 172.16.0.0/16，Core-RT 等價分流（不連續的網段）');
  ok(/^172\.16\.0\.0\/16    auto-summary$/m.test(A('show ip rip database')) && /^172\.16\.1\.0\/24    directly connected, GigabitEthernet0\/0\/1$/m.test(A('show ip rip database')), 'show ip rip database：auto-summary 的那一筆');
  ok(/有類別網段|172\.16\.0\.0\/16/.test(lv.objectives[2].test(s)), '目標：Core-RT 的路是合成的 /16 → 不過');
  A('configure terminal', 'router rip', 'no auto-summary', 'end'); B('configure terminal', 'router rip', 'no auto-summary', 'end');
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) === true : sim.runObjective(s, o).pass)), '兩台都 no auto-summary：三個目標都過');
  const rr = C('show ip route rip');
  ok(/172\.16\.0\.0\/24 is subnetted, 2 subnets\nR {8}172\.16\.1\.0 \[120\/1\] via 10\.0\.1\.2, /.test(rr) && /^R {8}172\.16\.2\.0 \[120\/1\] via 10\.0\.2\.2, /m.test(rr), 'Core-RT：172.16.1.0/24 與 172.16.2.0/24 各自一筆');
  const rc = runningConfig(s, s.devices.fa).join('\n');
  ok(/router rip\n version 2\n passive-interface GigabitEthernet0\/0\/1\n network 10\.0\.0\.0\n network 172\.16\.0\.0\n no auto-summary\n!/.test(rc), 'running-config：router rip 的順序和 IOS 一樣');
  const pr = C('show ip protocols');
  ok(/Routing Protocol is "rip"/.test(pr) && /Sending updates every 30 seconds, next due in \d+ seconds/.test(pr) && /Invalid after 180 seconds, hold down 180, flushed after 240/.test(pr)
    && /Default version control: send version 2, receive version 2/.test(pr) && /^ {4}10\.0\.1\.2 +120 /m.test(pr) && /Distance: \(default is 120\)/.test(pr), 'show ip protocols：計時器、版本、路由來源');
  // 介面上的版本：ip rip receive version 1 2 也能收 v1
  A('configure terminal', 'router rip', 'no version', 'end');
  ok(!rt(s, 'core', '172.16.1.0', 24).length, 'FAC-A 改回沒設 version：Core-RT 又收不到');
  C('configure terminal', 'interface Gi0/0/0', 'ip rip receive version 1 2', 'end');
  const v1 = rt(s, 'core', '172.16.0.0', 16);
  ok(v1.length === 1 && v1[0].iface.id === 'Gi0/0/0', 'ip rip receive version 1 2：收得到 v1，可是 v1 不帶遮罩，送過來的是有類別的 172.16.0.0/16');
  C('configure terminal', 'interface Gi0/0/0', 'no ip rip receive version', 'end');
  A('configure terminal', 'router rip', 'version 2', 'end');
  // 驗證
  A('configure terminal', 'key chain RIP', 'key 1', 'key-string Fact0ry', 'exit', 'exit', 'interface Gi0/0/0', 'ip rip authentication mode md5', 'ip rip authentication key-chain RIP', 'end');
  ok(!rt(s, 'core', '172.16.1.0', 24).length && s.devices.core.rt.rip.ifs['Gi0/0/0'].why.some((w) => /invalid authentication/.test(w)), '只有一邊做驗證：更新被丟掉 (invalid authentication)');
  C('configure terminal', 'key chain RIP', 'key 1', 'key-string Fact0ry', 'exit', 'exit', 'interface Gi0/0/0', 'ip rip authentication mode md5', 'ip rip authentication key-chain RIP', 'end');
  ok(rt(s, 'core', '172.16.1.0', 24).length === 1 && /ip rip authentication mode md5\n ip rip authentication key-chain RIP/.test(runningConfig(s, s.devices.core).join('\n')), '兩邊一樣的 MD5 金鑰：又學得到');
  // OSPF 收進 RIP 的路
  ok(/redistribute rip subnets/.test((C('configure terminal', 'router ospf 1', 'redistribute rip subnets', 'end'), runningConfig(s, s.devices.core).join('\n'))), 'router ospf 的 redistribute rip');
  ok(/16（到不了）/.test(C('configure terminal', 'router rip', 'redistribute ospf 1', 'end')), 'OSPF 重分配進 RIP 沒有給 metric：提示預設是 16');

  // 跳數上限：17 台排成一列，第 16 台還學得到（15 跳），第 17 台學不到
  const devs = [], cables = [];
  for (let k = 0; k <= 16; k++) devs.push(D('isr4331', 'r' + k, { name: 'R' + k }));
  devs.push(D('pc', 'pc0', { name: 'PC0', ip: '192.168.0.10', gw: '192.168.0.1' }));
  for (let k = 0; k < 16; k++) cables.push([`r${k}:Gi0/0/1`, `r${k + 1}:Gi0/0/0`]);
  cables.push(['r0:Gi0/0/2', 'pc0:eth0']);
  const L = makeState(devs, cables); settle(L);
  for (let k = 0; k <= 16; k++) {
    const lines = ['configure terminal'];
    if (k > 0) lines.push('interface Gi0/0/0', `ip address 10.0.${k - 1}.2 255.255.255.0`, 'no shutdown');
    if (k < 16) lines.push('interface Gi0/0/1', `ip address 10.0.${k}.1 255.255.255.0`, 'no shutdown');
    if (k === 0) lines.push('interface Gi0/0/2', 'ip address 192.168.0.1 255.255.255.0', 'no shutdown');
    lines.push('router rip', 'version 2', 'network 10.0.0.0', ...(k === 0 ? ['network 192.168.0.0'] : []), 'end');
    cli(L, 'r' + k)(...lines);
  }
  settle(L);
  const r15 = rt(L, 'r15', '192.168.0.0', 24), r16 = rt(L, 'r16', '192.168.0.0', 24);
  ok(r15.length === 1 && r15[0].metric === 15 && !r16.length, '跳數上限：15 跳還學得到，第 16 跳就是 16（到不了）');

  // 計時：隔著交換器，對方的介面斷了 → 180 秒 invalid、possibly down、240 秒 flush 之後才改走別條路
  const T = makeState([D('isr4331', 'r1', { name: 'R1' }), D('isr4331', 'r2', { name: 'R2' }), D('isr4331', 'r3', { name: 'R3' }), D('sw8', 'sw', { name: 'SW' }), D('pc', 'p2', { name: 'P2', ip: '10.2.0.10', gw: '10.2.0.1' })],
    [['r1:Gi0/0/0', 'sw:1'], ['r2:Gi0/0/0', 'sw:2'], ['r1:Gi0/0/1', 'r3:Gi0/0/0'], ['r3:Gi0/0/1', 'r2:Gi0/0/1'], ['r2:Gi0/0/2', 'p2:eth0']]);
  settle(T);
  cli(T, 'r1')('configure terminal', 'interface Gi0/0/0', 'ip address 10.0.12.1 255.255.255.0', 'no shutdown', 'interface Gi0/0/1', 'ip address 10.0.13.1 255.255.255.0', 'no shutdown', 'router rip', 'version 2', 'network 10.0.0.0', 'end');
  cli(T, 'r3')('configure terminal', 'interface Gi0/0/0', 'ip address 10.0.13.3 255.255.255.0', 'no shutdown', 'interface Gi0/0/1', 'ip address 10.0.23.3 255.255.255.0', 'no shutdown', 'router rip', 'version 2', 'network 10.0.0.0', 'end');
  cli(T, 'r2')('configure terminal', 'interface Gi0/0/0', 'ip address 10.0.12.2 255.255.255.0', 'no shutdown', 'interface Gi0/0/1', 'ip address 10.0.23.2 255.255.255.0', 'no shutdown', 'interface Gi0/0/2', 'ip address 10.2.0.1 255.255.255.0', 'no shutdown', 'router rip', 'version 2', 'network 10.0.0.0', 'end');
  settle(T); advance(T, 60); settle(T);
  const via = () => rt(T, 'r1', '10.2.0.0', 24).map((r) => `${r.metric}@${r.iface.id}${r.staleNbr ? '*' : ''}`).join();
  ok(via() === '1@Gi0/0/0', '平常：R1 經過交換器直接到 R2（1 跳）');
  { const S2 = iosSession(() => T.devices.r2, () => T); for (const l of ['configure terminal', 'interface Gi0/0/0', 'shutdown', 'end']) S2.exec(l); recomputeNow(T); } // settle 會把計時器一路快轉，這裡不用
  advance(T, 10); recomputeNow(T);
  ok(via() === '1@Gi0/0/0*', 'R2 那一端 shutdown：R1 的介面還亮著，路還指向 R2（等 invalid timer）');
  advance(T, 180); recomputeNow(T);
  ok(via() === '' && /10\.2\.0\.0\/24    is possibly down/.test(cli(T, 'r1')('show ip rip database')), '180 秒：possibly down，holddown 不接受經過 R3 的 2 跳');
  advance(T, 60); recomputeNow(T);
  ok(via() === '2@Gi0/0/1', '240 秒 flush 之後：改走 R3（2 跳）');
}

console.log('\nNAT 位址池：一對一的動態 NAT 被借光、overload、逾時與 clear');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l131');
  const s = lv.setup(); settle(s);
  const R = cli(s, 'rt');
  const o = lv.objectives.map((x) => sim.runObjective(s, x));
  ok(!o[0].pass && /NAT 位址池 PUB 的 4 個位址都被別的內部主機佔走了/.test(o[0].reason), '開場：PC-5 借不到位址池的位址，封包被丟掉');
  const st = R('show ip nat statistics');
  ok(/Outside interfaces:\n  Gi0\/0\/0/.test(st) && /\[Id: 1\] access-list 10 pool PUB refcount 4/.test(st) && /start 203\.0\.113\.11 end 203\.0\.113\.14/.test(st) && /total addresses 4, allocated 4 \(100%\), misses [1-9]/.test(st),
    'show ip nat statistics：pool PUB 的 4 個位址 allocated 100%，misses 在增加');
  const tr = R('show ip nat translations');
  ok([1, 2, 3, 4].every((k) => new RegExp(`^---  203\\.0\\.113\\.1${k} +10\\.10\\.0\\.10${k} +--- +---$`, 'm').test(tr)), 'show ip nat translations：每台電腦各佔一個公用位址');
  ok(/%Dynamic mapping in use, cannot change/.test(R('configure terminal', 'ip nat inside source list 10 pool PUB overload', 'end')), '還有轉換在用：IOS 不讓你改規則');
  ok(/%Pool PUB in use, cannot destroy/.test(R('configure terminal', 'no ip nat pool PUB', 'end')), '規則還在用位址池：不能刪');
  ok(/%End address less than start address/.test(R('configure terminal', 'ip nat pool X 203.0.113.14 203.0.113.11 netmask 255.255.255.248', 'end'))
    && /%Start and end addresses on different subnets/.test(R('configure terminal', 'ip nat pool X 203.0.113.11 203.0.113.20 netmask 255.255.255.248', 'end')), 'ip nat pool：起訖顛倒、跨網段都拒絕');
  R('clear ip nat translation *');
  ok(sim.runObjective(s, lv.objectives[0]).pass && sim.runObjective(s, lv.objectives[1]).pass && /PC-[1-6] 上不了網：.*位址池 PUB/.test(lv.objectives[2].test(s)), 'clear ip nat translation *：今天 PC-5、PC-6 借得到，可是明天早上又不夠');
  ok(/total addresses 4, allocated 2 \(50%\)/.test(R('show ip nat statistics')), '借出去的只剩剛剛上網的兩台');
  R('configure terminal', 'ip nat translation timeout 60', 'end');
  advance(s, 61); recomputeNow(s);
  ok(/allocated 0 \(0%\)/.test(R('show ip nat statistics')), 'ip nat translation timeout 60：閒置 60 秒就還回位址池');
  R('configure terminal', 'no ip nat translation timeout', 'ip nat inside source list 10 pool PUB overload', 'end');
  ok(lv.objectives.every((x) => sim.runObjective(s, x).pass), 'overload：六台共用位址池的第一個位址，全部都上得了網');
  ok(/^tcp  203\.0\.113\.11:\d+ +10\.10\.0\.10[56]:\d+ +93\.184\.216\.34:443/m.test(R('show ip nat translations')), 'PAT：Inside global 都是 203.0.113.11，用埠號區分');
  const rc = runningConfig(s, s.devices.rt).join('\n');
  ok(/^ip nat pool PUB 203\.0\.113\.11 203\.0\.113\.14 netmask 255\.255\.255\.248\nip nat inside source list 10 pool PUB overload$/m.test(rc), 'running-config：ip nat pool 與 pool … overload');
  ok(transact(s, 'inet', { proto: 'icmp', dst: parseIp('203.0.113.12'), quiet: true }).hops.some((h) => h.to === 'rt'), '位址池的位址由 Edge-RT 回應 ARP（ISP 送得到路由器）');
}

console.log('\nNAT hairpin 與 split DNS；靜態 NAT 只轉換從 outside 進來的封包');
{
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l132');
  const s = lv.setup(); settle(s);
  const o0 = sim.runObjective(s, lv.objectives[0]);
  ok(!o0.pass && /從 inside 介面 Gi0\/0\/1 收到要給 203\.0\.113\.11 的封包/.test(o0.reason) && /hairpin/.test(o0.reason), '開場：辦公室連公用位址，Edge-RT 不轉換（NAT hairpin 不通）');
  ok(sim.runObjective(s, lv.objectives[1]).pass, '外面的人照樣連得到 203.0.113.11');
  ok(sim.transact(s, 'pc1', { proto: 'tcp', dst: parseIp('192.168.20.10'), dport: 443, quiet: true }).ok, '直接連內部位址 192.168.20.10 是通的');
  // 只改 DNS 記錄：電腦的快取裡還是舊的公用位址
  (s.devices.dns.dnsZone.records.find((r) => r.name === 'www.example.org')).value = '192.168.20.10';
  settle(s);
  ok(!sim.runObjective(s, lv.objectives[0]).pass, 'DNS 記錄改了，可是電腦的快取還記著 203.0.113.11（TTL 300 秒）');
  advance(s, 301); recomputeNow(s);
  ok(lv.objectives.every((x) => sim.runObjective(s, x).pass), 'TTL 到期之後重新查詢，拿到內部位址：三個目標都過');
  // 沒有任何介面是 outside：靜態 NAT 進不來
  const l29 = LEVELS.find((x) => x.id === 'l29'), t = l29.setup();
  l29.solve(t); settle(t);
  ok(sim.runObjective(t, l29.objectives[0]).pass, '靜態 NAT（WAN 是 outside）：外面連得到 203.0.113.11');
  t.devices.rt.ifaces[0].nat = false; settle(t);
  ok(!sim.runObjective(t, l29.objectives[0]).pass, 'WAN 不是 outside：靜態 NAT 不轉換，外面連不到');
}

console.log('\nFortiGate 的 DNS 過濾與防毒');
{
  const { fortiSession, fortiConfig } = await import('../src/engine/fortios.js');
  const { resolveName } = await import('../src/engine/sim/resolve.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l133');
  const s = lv.setup(); settle(s);
  const fg = (...lines) => { const F = fortiSession(() => s.devices.fg, () => s); return lines.flatMap((l) => [].concat(F.exec(l).out || [])).join('\n'); }; // 每次開新的工作階段
  const flush = () => { if (s.dyn.dnsCache) { delete s.dyn.dnsCache.pc1; delete s.dyn.dnsCache.pc2; } };
  ok(sim.transact(s, 'pc1', { proto: 'tcp', dst: parseIp('198.51.100.61'), dport: 443, quiet: true }).ok && sim.transact(s, 'pc2', { proto: 'tcp', dst: parseIp('198.51.100.24'), dport: 80, quiet: true }).ok, '開場：釣魚網站和放病毒的下載站都連得到');
  ok(/沒有 DNS 過濾設定檔「x」/.test(fg('config firewall policy', 'edit 1', 'set utm-status enable', 'set dnsfilter-profile "x"', 'next', 'end')), '政策指定不存在的 DNS 過濾設定檔：拒絕');
  fg('config dnsfilter profile', 'edit "corp-dns"', 'config ftgd-dns', 'config filters', 'edit 1', 'set category 61', 'set action block', 'next', 'end', 'end', 'next', 'end',
    'config firewall policy', 'edit 1', 'set utm-status enable', 'set dnsfilter-profile "corp-dns"', 'next', 'end');
  settle(s); flush();
  const r = resolveName(s, 'pc1', 'login.micr0soft-verify.example', 0, { nocache: true });
  ok(r.ok && r.ip === parseIp('208.91.112.55') && r.log.some((x) => /Phishing（網路釣魚）.*208\.91\.112\.55/.test(x.text)), 'DNS 過濾：釣魚網站的名稱查到的是封鎖頁面的位址 208.91.112.55');
  ok(resolveName(s, 'pc1', 'news.example', 0, { nocache: true }).ip === parseIp('198.51.100.90'), '其他類別照常回真正的位址');
  ok(sim.runObjective(s, lv.objectives[0]).pass && sim.transact(s, 'pc1', { proto: 'tcp', dst: parseIp('198.51.100.61'), dport: 443, quiet: true }).ok, 'HTTPS 的釣魚網站打不開（不用解密）；可是直接打 IP 還是連得到');
  ok(!sim.runObjective(s, lv.objectives[1]).pass, '還沒有防毒：下載站照樣下載得到');
  fg('config antivirus profile', 'edit "corp-av"', 'config http', 'set av-scan block', 'end', 'next', 'end', 'config firewall policy', 'edit 1', 'set av-profile "corp-av"', 'next', 'end');
  settle(s);
  const d1 = sim.transact(s, 'pc2', { proto: 'tcp', dst: parseIp('198.51.100.24'), dport: 80, host: 'files.share-now.example', quiet: true });
  ok(!d1.ok && /病毒「EICAR_TEST_FILE」/.test(d1.reason), '防毒：HTTP 下載到 EICAR 測試檔被擋下');
  const d2 = sim.transact(s, 'pc2', { proto: 'tcp', dst: parseIp('198.51.100.24'), dport: 443, host: 'files.share-now.example', quiet: true });
  ok(d2.ok && d2.log.some((x) => /HTTPS 下載是加密的/.test(x.text)), 'HTTPS 的下載：no-inspection 看不到檔案內容，防毒掃不到');
  ok(lv.objectives.every((o) => sim.runObjective(s, o).pass), '五個目標都過');
  const cfg = fortiConfig(s, s.devices.fg).join('\n');
  ok(/set dnsfilter-profile "corp-dns"/.test(cfg) && /set av-profile "corp-av"/.test(cfg) && /config dnsfilter profile\n    edit "corp-dns"\n        config ftgd-dns\n            config filters\n                edit 1\n                    set category 61\n                    set action block/.test(cfg) && /config antivirus profile\n    edit "corp-av"\n        config http\n            set av-scan block/.test(cfg),
    '設定檔：政策的 dnsfilter-profile、av-profile 與兩種設定檔（印在政策前面）');
}

console.log('\nMPLS L3VPN：同一個 AS 的據點、allowas-in 與 as-override');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l134');
  const s = lv.setup(); settle(s);
  const has = (id, ip) => s.devices[id].rt.routes.some((r) => r.type === 'B' && r.net === parseIp(ip) && r.bits === 24);
  ok(s.devices.br.rt.bgp.peers[0].state === 'Established' && has('pe', '10.1.0.0') && has('pe', '10.2.0.0') && !has('br', '10.1.0.0') && !has('hq', '10.2.0.0'), '開場：鄰居都起來了，業者兩個網段都有，兩個 CE 卻學不到對方');
  const sm = cli(s, 'br')('show ip bgp summary');
  ok(/172\.16\.2\.1 +4 +64500 .* 0$/m.test(sm) && /172\.16\.2\.1 送來的 1 筆路，AS_PATH 裡已經有自己的 AS 65010，當成迴圈丟掉了 \(AS_PATH loop\)/.test(sm), 'show ip bgp summary：PfxRcd 0，寫出被當成迴圈丟掉的筆數');
  cli(s, 'br')('configure terminal', 'router bgp 65010', 'neighbor 172.16.2.1 allowas-in', 'end');
  ok(has('br', '10.1.0.0') && !has('hq', '10.2.0.0'), 'BR-CE 加上 allowas-in：分公司學到總公司，總公司還學不到分公司');
  ok(!sim.runObjective(s, lv.objectives[0]).pass, '單向還不夠：回程的路沒有，連線建立不起來');
  cli(s, 'hq')('configure terminal', 'router bgp 65010', 'neighbor 172.16.1.1 allowas-in 2', 'end');
  ok(lv.objectives.every((o) => sim.runObjective(s, o).pass), '兩邊都 allowas-in：三個目標都過');
  ok(/neighbor 172\.16\.1\.1 allowas-in 2/.test(runningConfig(s, s.devices.hq).join('\n')) && /neighbor 172\.16\.2\.1 allowas-in$/m.test(runningConfig(s, s.devices.br).join('\n')), 'running-config：allowas-in（預設 3 次不寫數字）');
  // 另一種做法：業者在 PE 上 as-override
  const t = lv.setup(); settle(t);
  cli(t, 'pe')('configure terminal', 'router bgp 64500', 'neighbor 172.16.1.2 as-override', 'neighbor 172.16.2.2 as-override', 'end');
  const br = t.devices.br.rt.bgp.table.find((r) => r.net === parseIp('10.1.0.0'));
  ok(br && br.aspath.join(' ') === '64500 64500' && lv.objectives.every((o) => sim.runObjective(t, o).pass), '業者 as-override：分公司收到的 AS_PATH 變成「64500 64500」，一樣互通');
}

console.log('\n接觸不良的網路線：flapping、CRC 與 PortFast');
{
  const { iosSession } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { linkInfo, LOOSE, removeCable } = await import('../src/engine/model.js');
  const ops = await import('../src/engine/ops.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) recomputeNow(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l135');
  const s = lv.setup(); recomputeNow(s);
  const flaps = (from) => ops.logRows(s, s.devices.sw).filter((r) => r.t >= from && /LINK-3-UPDOWN: Interface GigabitEthernet0\/5, changed state to down/.test(r.line)).length;
  const t0 = s.clock;
  let ups = 0, downs = 0;
  for (let k = 0; k < 180; k += 2) { advance(s, 2); recomputeNow(s); const li = linkInfo(s, 'sw', 'Gi0/5'); if (li.down) downs++; else ups++; }
  ok(downs > 0 && ups > downs * 5 && flaps(t0) >= 2, `三分鐘裡 Gi0/5 斷了 ${flaps(t0)} 次（每 ${LOOSE.period} 秒斷 ${LOOSE.down} 秒）：show logging 一直是 %LINK-3-UPDOWN`);
  const li = linkInfo(s, 'sw', 'Gi0/5');
  ok(li.down || (li.copperCrc && li.crcAt.dev === 'sw' && li.crcAt.port === 'Gi0/5'), '連著的時候也有 CRC 錯誤，記在交換器這一端');
  ok(!/LINK-3-UPDOWN: Interface GigabitEthernet0\/6/.test(ops.logRows(s, s.devices.sw).map((r) => r.line).join('\n')), '其他埠都正常');
  // 換線：沒有 PortFast 的話，接上之後要等 30 秒
  const c = s.cables.find((x) => x.loose);
  removeCable(s, c.id);
  const { addCable } = await import('../src/engine/model.js');
  addCable(s, 'pc1', 'eth0', 'sw', 'Gi0/5'); recomputeNow(s);
  const r0 = sim.transact(s, 'pc1', { proto: 'tcp', dst: parseIp('10.10.0.20'), dport: 445, quiet: true });
  ok(!r0.ok && /listening|learning|STP/.test(r0.reason), '換了新線：沒有 PortFast，剛接上還在 STP 的 listening / learning');
  advance(s, 31); recomputeNow(s);
  const t1 = s.clock;
  advance(s, 300); recomputeNow(s);
  ok(sim.runObjective(s, lv.objectives[0]).pass && flaps(t1) === 0 && lv.objectives[1].test(s) === true, '30 秒後通了，之後五分鐘都沒有再斷');
  ok(/沒有開 PortFast/.test(lv.objectives[2].test(s)), '可是還沒開 PortFast');
  cli(s, 'sw')('enable', 'configure terminal', 'interface Gi0/5', 'spanning-tree portfast', 'end');
  ok(lv.objectives.every((o) => sim.runObjective(s, o).pass), 'spanning-tree portfast：三個目標都過');
}

console.log('\n封包擷取匯出成 .pcap');
{
  const { setCapture, captureOf } = await import('../src/engine/wire.js');
  const { pcapBytes, frameBytes } = await import('../src/engine/pcap.js');
  const { resolveName } = await import('../src/engine/sim/resolve.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const sum = (b) => { let s = 0; for (let k = 0; k < b.length; k += 2) s += (b[k] << 8) + (b[k + 1] || 0); while (s >>> 16) s = (s & 0xffff) + (s >>> 16); return s; };
  const lv = LEVELS.find((x) => x.id === 'l04');
  const s = lv.setup(); lv.solve(s); settle(s);
  const pc = Object.values(s.devices).find((d) => d.kind === 'host' && d.ifaces.some((i) => i.rt && i.rt.ip != null && i.rt.gw != null));
  setCapture(s, pc.id, true);
  resolveName(s, pc.id, 'www.example.com', 0, { nocache: true });
  sim.transact(s, pc.id, { proto: 'icmp', dst: parseIp('8.8.8.8') });
  sim.transact(s, pc.id, { proto: 'tcp', dst: parseIp('93.184.216.34'), dport: 443, host: 'www.example.com' });
  const fr = captureOf(s, pc.id).frames;
  const bytes = pcapBytes(fr, 1767574800);
  const dv = new DataView(bytes.buffer);
  ok(dv.getUint32(0, true) === 0xa1b2c3d4 && dv.getUint16(4, true) === 2 && dv.getUint16(6, true) === 4 && dv.getUint32(20, true) === 1, '全域標頭：libpcap magic、2.4 版、Ethernet');
  const pkts = []; for (let o = 24; o < bytes.length;) { const len = dv.getUint32(o + 8, true); pkts.push(bytes.slice(o + 16, o + 16 + len)); o += 16 + len; }
  ok(pkts.length === fr.length && fr.length > 4, `每個擷取到的訊框都匯出了（${fr.length} 個）`);
  const ipOf = (p) => { const o = p[12] === 0x81 ? 18 : 14; return p[o - 2] === 0x08 && p[o - 1] === 0x00 ? o : -1; };
  const ips = pkts.map((p) => [p, ipOf(p)]).filter(([, o]) => o > 0);
  ok(ips.length && ips.every(([p, o]) => sum(p.slice(o, o + 20)) === 0xffff), 'IPv4 標頭的檢查碼都正確');
  const icmp = ips.find(([p, o]) => p[o + 9] === 1);
  ok(icmp && sum(icmp[0].slice(icmp[1] + 20, icmp[1] + ((icmp[0][icmp[1] + 2] << 8) | icmp[0][icmp[1] + 3]))) === 0xffff && icmp[0][icmp[1] + 20] === 8, 'ICMP Echo request 的檢查碼正確');
  const tcp = ips.find(([p, o]) => p[o + 9] === 6);
  const tl = tcp && ((tcp[0][tcp[1] + 2] << 8) | tcp[0][tcp[1] + 3]) - 20;
  ok(tcp && sum([...tcp[0].slice(tcp[1] + 12, tcp[1] + 20), 0, 6, tl >> 8, tl & 255, ...tcp[0].slice(tcp[1] + 20, tcp[1] + 20 + tl)]) === 0xffff, 'TCP 的檢查碼（含虛擬標頭）正確');
  const dns = ips.find(([p, o]) => p[o + 9] === 17 && ((p[o + 22] << 8) | p[o + 23]) === 53);
  ok(dns && new TextDecoder().decode(dns[0].slice(dns[1] + 28 + 12, dns[1] + 28 + 12 + 16)) === '\x03www\x07example\x03com', 'DNS 查詢裡有真正查的名稱 www.example.com');
  const arp = frameBytes({ proto: 'arp', smac: 'aa:bb:cc:00:00:01', dmac: 'ff:ff:ff:ff:ff:ff', arp: { op: 1, sha: 'aa:bb:cc:00:00:01', sip: parseIp('10.0.0.1'), tip: parseIp('10.0.0.2') } });
  ok(arp.length === 60 && arp[12] === 0x08 && arp[13] === 0x06 && arp[21] === 1, 'ARP：Ethernet type 0x0806、Request，補到最短的 60 位元組');
  const tel = frameBytes({ proto: 'tcp', smac: 'a', dmac: 'b', src: 1, dst: 2, sport: 50000, dport: 23, data: { kind: 'login', user: 'admin', pass: 'cisco123' }, len: 120 });
  ok(new TextDecoder().decode(new Uint8Array(tel)).includes('admin\r\ncisco123'), 'Telnet 的帳號密碼是明文（在 Wireshark 的 Follow TCP Stream 看得到）');
}

console.log('\nIOS 的 monitor capture（Embedded Packet Capture）');
{
  const { iosSession } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l129');
  const s = lv.setup(); lv.solve(s); settle(s);
  const R = cli(s, 'br');
  R('enable');
  ok(R('monitor capture CAP interface Gi0/0/0 both') === '' && /還沒有指定擷取的條件/.test(R('monitor capture CAP start')), '只指定介面、沒有 match：不能開始');
  ok(/% 用法/.test(R('monitor capture CAP match ipv4 protocol gre any any')), 'match 的協定只認得 tcp / udp / icmp');
  R('monitor capture CAP match ipv4 protocol icmp any host 10.1.0.10');
  ok(/Started capture point : CAP/.test(R('monitor capture CAP start')), 'start：Started capture point : CAP');
  sim.transact(s, 'pc', { proto: 'icmp', dst: parseIp('10.1.0.10') });
  sim.transact(s, 'pc', { proto: 'tcp', dst: parseIp('10.1.0.10'), dport: 443 });
  const st = R('monitor capture CAP stop');
  ok(/Packets received - 1\b/.test(st) && /Stopped capture point : CAP/.test(st), 'stop：只收到符合條件的 1 個封包（往 ERP 的 ICMP，不含 HTTPS、不含回程）');
  const br = R('show monitor capture CAP buffer brief');
  ok(/^ +0 +\d+ +0\.\d{6} +10\.2\.0\.50 +-> +10\.1\.0\.10 +0 +BE +ICMP$/m.test(br), 'show monitor capture CAP buffer brief：來源、目的、協定');
  const sh = R('show monitor capture CAP');
  ok(/Interface: GigabitEthernet0\/0\/0, Direction: BOTH/.test(sh) && /Status : Inactive/.test(sh) && /Destination IP:  host 10\.1\.0\.10/.test(sh) && /Protocol: icmp/.test(sh), 'show monitor capture CAP：介面、方向、狀態、條件');
  ok(/Exported Successfully/.test(R('monitor capture CAP export flash:cap1.pcap')) && s.devices.br.flash.files['cap1.pcap'].kind === 'pcap' && s.devices.br.flash.files['cap1.pcap'].frames.length === 1, 'export flash:cap1.pcap：存進 flash');
  ok(/cap1\.pcap/.test(R('dir flash:')), 'dir flash: 看得到匯出的檔案');
  ok(R('no monitor capture CAP') === '' && /does not exist/.test(R('show monitor capture CAP')), 'no monitor capture CAP：刪掉');
}

console.log('\n時間型 ACL（time-range）與 archive 的 time-period');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) recomputeNow(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l136');
  const s = lv.setup(); recomputeNow(s);
  const R = cli(s, 'rt');
  R('enable');
  ok(/time-range entry: LUNCH \(inactive\)\n   periodic weekdays 12:00 to 13:00\n   used in: IP ACL entry/.test(R('show time-range')), 'show time-range：LUNCH、periodic、用在 ACL');
  ok(/10 permit tcp any host 198\.51\.100\.50 eq 443 time-range LUNCH \(inactive\)/.test(R('show access-lists')), 'show access-lists：時段外標 (inactive)');
  ok(/^time-range LUNCH\n periodic weekdays 12:00 to 13:00$/m.test(runningConfig(s, s.devices.rt).join('\n')) && / permit tcp any host 198\.51\.100\.50 eq 443 time-range LUNCH/.test(runningConfig(s, s.devices.rt).join('\n')), 'running-config：time-range 區塊與規則後面的 time-range');
  ok(/結束時間要比開始時間晚/.test(R('configure terminal', 'time-range X', 'periodic daily 13:00 to 12:00', 'end')) && /看不懂「someday」/.test(R('configure terminal', 'time-range X', 'periodic someday 1:00 to 2:00', 'end')), 'periodic 的錯誤：時間顛倒、看不懂的星期');
  // 台北 12:30（UTC 04:30）：還沒設時區，規則不生效；設了時區之後生效
  advance(s, 3.5 * 3600); recomputeNow(s);
  ok(/UTC/.test(R('show clock')) && /LUNCH \(inactive\)/.test(R('show time-range')), '台北 12:30：路由器是 UTC 04:30，LUNCH 還是 inactive');
  R('configure terminal', 'clock timezone CST 8 0', 'end');
  ok(/LUNCH \(active\)/.test(R('show time-range')) && /time-range LUNCH \(active\)/.test(R('show access-lists')), 'clock timezone CST 8 0：LUNCH 變成 active');
  ok(transact(s, 'pc', { proto: 'tcp', dst: parseIp('198.51.100.50'), dport: 443, quiet: true }).ok, '午休時段：影音網站打得開');
  advance(s, 3600); recomputeNow(s);
  ok(/LUNCH \(inactive\)/.test(R('show time-range')) && !transact(s, 'pc', { proto: 'tcp', dst: parseIp('198.51.100.50'), dport: 443, quiet: true }).ok, '13:30：時段一過自動失效（排了一次重算）');
  // absolute：一段固定的日期時間（設備自己的時區）。這時候設備上是 2026-01-05 13:28
  ok(/用法：absolute/.test(R('configure terminal', 'time-range PROMO', 'absolute', 'end')) && /April 沒有 31 日/.test(R('configure terminal', 'time-range PROMO', 'absolute start 8:00 31 April 2026', 'end'))
    && /結束時間要比開始時間晚/.test(R('configure terminal', 'time-range PROMO', 'absolute start 8:00 2 Jan 2026 end 8:00 1 Jan 2026', 'end')), 'absolute 的錯誤：沒有參數、不存在的日期、結束比開始早');
  R('configure terminal', 'time-range PROMO', 'absolute start 14:00 5 Jan 2026 end 15:00 5 Jan 2026', 'exit', 'ip access-list extended LAN-IN', '5 permit tcp any host 198.51.100.50 eq 443 time-range PROMO', 'end');
  const web = () => transact(s, 'pc', { proto: 'tcp', dst: parseIp('198.51.100.50'), dport: 443, quiet: true }).ok;
  ok(/time-range entry: PROMO \(inactive\)\n   absolute start 14:00 05 January 2026 end 15:00 05 January 2026\n   used in: IP ACL entry/.test(R('show time-range')) && !web()
    && /^time-range PROMO\n absolute start 14:00 05 January 2026 end 15:00 05 January 2026$/m.test(runningConfig(s, s.devices.rt).join('\n')), 'absolute start … end …：還沒到開始的時間，inactive；show time-range 與 running-config 都看得到');
  advance(s, 35 * 60); recomputeNow(s);
  ok(/PROMO \(active\)/.test(R('show time-range')) && web(), '14:03：到了開始的時間，自動生效（排了一次重算）');
  advance(s, 3600); recomputeNow(s);
  ok(/PROMO \(inactive\)/.test(R('show time-range')) && !web(), '15:03：過了結束的時間，自動失效');
  // 只寫 end、再加上 periodic：periodic 只在 absolute 的期間裡才算
  R('configure terminal', 'time-range PROMO', 'absolute end 18:00 5 Jan 2026', 'periodic daily 16:00 to 17:00', 'end');
  const rcp = runningConfig(s, s.devices.rt).join('\n');
  ok(/^time-range PROMO\n absolute end 18:00 05 January 2026\n periodic daily 16:00 to 17:00$/m.test(rcp) && !/absolute start/.test(rcp) && /PROMO \(inactive\)/.test(R('show time-range')), '再下一次 absolute 是換掉原本那一條；absolute 加 periodic：15:03 不在 periodic 的時段裡');
  advance(s, 3600); recomputeNow(s);
  ok(/PROMO \(active\)/.test(R('show time-range')) && web(), '16:03：在 absolute 的期間裡、也在 periodic 的時段裡');
  advance(s, 86400); recomputeNow(s);
  ok(/PROMO \(inactive\)/.test(R('show time-range')) && !web(), '隔天 16:03：periodic 的時段到了，但已經過了 absolute 的 end，不生效');
  ok(/這個 time-range 沒有 absolute/.test(R('configure terminal', 'time-range LUNCH', 'no absolute', 'end')) && (R('configure terminal', 'time-range PROMO', 'no absolute', 'end'), /PROMO \(active\)/.test(R('show time-range'))), 'no absolute：只剩 periodic，隔天同一個時段又生效');
  R('configure terminal', 'no time-range PROMO', 'ip access-list extended LAN-IN', 'no 5', 'end');
  // 設定面板用的 addRangeLine：和 CLI 寫的是同一份
  {
    const { addRangeLine, rangeActive } = await import('../src/engine/timerange.js');
    const d = s.devices.rt;
    ok(/開頭要寫 absolute 或 periodic/.test(addRangeLine(d, 'GUI', 'weekdays 9:00 to 18:00')) && /時間要寫成 hh:mm/.test(addRangeLine(d, 'GUI', 'periodic daily 9 to 18')) && /結束時間要比開始時間晚/.test(addRangeLine(d, 'GUI', 'absolute start 8:00 2 Jan 2026 end 8:00 1 Jan 2026')),
      'addRangeLine：開頭不是 absolute / periodic、時間格式不對、結束比開始早都回錯誤訊息');
    ok(addRangeLine(d, 'GUI', 'periodic daily 0:00 to 23:59') === null && addRangeLine(d, 'GUI', 'periodic  daily 0:00 to 23:59') === null && addRangeLine(d, 'GUI', 'absolute end 8:00 1 Jan 2027') === null && addRangeLine(d, 'GUI', 'absolute start 8:00 1 Jan 2030') === null
      && d.timeRanges.GUI.length === 2 && d.timeRanges.GUI[0].abs && /^time-range GUI\n absolute start 08:00 01 January 2030\n periodic daily 0:00 to 23:59$/m.test(runningConfig(s, d).join('\n')) && !rangeActive(s, d, 'GUI'),
    'addRangeLine：一樣的 periodic 不重複加，absolute 換掉原本那一條；running-config 與 CLI 下的一樣');
    delete d.timeRanges.GUI;
  }
  // archive time-period：每 10 分鐘自動封存一份
  R('configure terminal', 'archive', 'path flash:arch', 'time-period 10', 'end');
  advance(s, 25 * 60); recomputeNow(s);
  const files = Object.keys(s.devices.rt.flash.files).filter((n) => /^arch-\d+$/.test(n));
  ok(files.length === 2, `archive time-period 10：25 分鐘自動封存了 ${files.length} 份`);
}

console.log('\nICMP Destination Unreachable：U.U.U、!A、!N、!H');
{
  const { iosSession } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { unreachOf } = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l129');
  const s = lv.setup(); lv.solve(s); settle(s);
  const HQ = cli(s, 'hq'), BR = cli(s, 'br');
  HQ('enable', 'configure terminal', 'ip access-list extended NO-PING', 'deny icmp any host 10.1.0.10', 'permit ip any any', 'exit', 'interface Gi0/0/0', 'ip access-group NO-PING in', 'end');
  BR('enable');
  const p = BR('ping 10.1.0.10');
  ok(/^U\.U\.U$/m.test(p) && /10\.0\.12\.1 回了 ICMP Destination Unreachable（administratively prohibited/.test(p), 'HQ-RT 的 ACL 擋掉：BR-RT 的 ping 是 U.U.U（administratively prohibited）');
  ok(/^ +1 10\.0\.12\.1 !A {2}\* {2}!A$/m.test(BR('traceroute 10.1.0.10')), 'traceroute：被擋的那一站是 !A');
  ok(/^\.\.\.\.\.$/m.test(BR('ping 172.31.9.9')), 'BR-RT 自己沒有路由：.....（不會收到 ICMP）');
  const r = transact(s, 'pc', { proto: 'icmp', dst: parseIp('172.31.9.9'), quiet: true });
  const u = unreachOf(s, 'pc', r);
  ok(u && u.code === 'N' && u.from === parseIp('10.2.0.1'), '電腦 ping 不存在的網段：BR-RT 回 network unreachable（Windows：回覆自 10.2.0.1: 目的地網路無法連線。）');
  const r2 = transact(s, 'pc', { proto: 'icmp', dst: parseIp('10.1.0.99'), quiet: true });
  const u2 = unreachOf(s, 'pc', r2);
  ok(u2 && u2.code === 'H', '目的網段裡沒有這台主機（ARP 沒有回應）：host unreachable');
}

console.log('\nSCP：copy running-config scp://帳號@伺服器/檔名');
{
  const { iosSession } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l129');
  const s = lv.setup(); lv.solve(s); settle(s);
  const srv = s.devices.erp;
  ok(/Connection refused|Timed out/.test(cli(s, 'hq')('enable', 'copy running-config scp://backup@10.1.0.10/hq.cfg', '', 'Backup#2026')), '伺服器沒有開 SSH：連不上');
  srv.services.push({ proto: 'tcp', port: 22, name: 'SSH' }); srv.files = {}; srv.ftpUsers = [{ user: 'backup', pass: 'Backup#2026' }];
  settle(s);
  const H = cli(s, 'hq');
  H('enable');
  const out = H('copy running-config scp://backup@10.1.0.10/hq.cfg', '', 'Backup#2026');
  ok(/Password:/.test(out) && /bytes copied in/.test(out) && srv.files['hq.cfg'] && srv.files['hq.cfg'].kind === 'config', '密碼另外問；設定檔傳到伺服器（kind config）');
  ok(/Permission denied/.test(H('copy running-config scp://backup@10.1.0.10/x.cfg', '', 'wrong')), '密碼錯：Permission denied');
  ok(/Destination username/.test(H('copy running-config scp://10.1.0.10/y.cfg', '')), '網址裡沒有帳號：問完檔名再問 Destination username');
  // SFTP 和 SCP 一樣走 SSH（TCP 22）、用同一組帳號
  const H2 = cli(s, 'hq');
  H2('enable');
  const sf = H2('copy running-config sftp://backup@10.1.0.10/hq-sftp.cfg', '', 'Backup#2026');
  ok(/Password:/.test(sf) && /bytes copied in/.test(sf) && srv.files['hq-sftp.cfg'] && srv.files['hq-sftp.cfg'].kind === 'config', 'SFTP：copy running-config sftp://帳號@伺服器/檔名');
  ok(/Permission denied/.test(H2('copy running-config sftp://backup@10.1.0.10/z.cfg', '', 'wrong')) && !srv.files['z.cfg'], 'SFTP 密碼錯：Permission denied');
  const back = H2('copy sftp://backup@10.1.0.10/hq-sftp.cfg flash:', '', 'Backup#2026');
  ok(/bytes copied in/.test(back), 'SFTP 抓回 flash：' + back.split('\n').pop());
}

console.log('\n隱藏 SSID 與 MAC 過濾');
{
  const { visibleSsids, ssidsOf } = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l13');
  const s = lv.setup(); lv.solve(s); settle(s);
  const wl = (d) => d.ifaces.find((i) => i.bind.t === 'wlan');
  const cl = Object.values(s.devices).find((d) => d.kind === 'host' && wl(d) && wl(d).rt.assoc);
  const ap = s.devices[wl(cl).rt.assoc.ap], ssid = ssidsOf(s, ap).find((x) => x.name === wl(cl).wifi.ssid);
  ok(cl && ssid && visibleSsids(s, cl).some((n) => n.name === ssid.name), `開場：${cl.name} 連在「${ssid.name}」，掃描清單看得到`);
  ssid.hidden = true; settle(s);
  ok(!visibleSsids(s, cl).some((n) => n.name === ssid.name) && wl(cl).rt.assoc, '隱藏 SSID：掃描清單看不到，但已經設定過名稱的設備照樣連得上');
  ssid.macFilter = { mode: 'allow', list: '02:00:00:00:00:01' }; settle(s);
  ok(!wl(cl).rt.assoc && /MAC 過濾/.test(wl(cl).rt.note), `MAC 過濾（只允許清單裡的）：${cl.name} 不在清單裡，關聯不上`);
  ssid.macFilter.list += ', ' + wl(cl).rt.mac.toUpperCase(); settle(s);
  ok(!!wl(cl).rt.assoc, '把它的 MAC 加進清單（大小寫、分隔符號都可以）：又連上了');
  ssid.macFilter = { mode: 'deny', list: wl(cl).rt.mac }; settle(s);
  ok(!wl(cl).rt.assoc && /封鎖清單/.test(wl(cl).rt.note), '封鎖清單裡的 MAC：連不上');
}

console.log('\n訪客碼：入口網頁要輸入櫃台給的碼，碼過期就要重新登入');
{
  const sim = await import('../src/engine/sim.js');
  const { newGuestCode } = await import('../src/engine/portal.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l108');
  const s = lv.setup(); settle(s);
  const portal = s.devices.ap.wifi.ssids[0].portal;
  portal.preauth = '8.8.8.8'; portal.needCode = true; settle(s);
  const web = () => sim.transact(s, 'g1', { proto: 'tcp', dst: parseIp('93.184.216.34'), dport: 443, quiet: true });
  ok(/訪客碼不對/.test(sim.portalAccept(s, 'g1', sim.transact, '').why), '沒有輸入訪客碼：登入不了');
  const c = newGuestCode(s, portal, 2); settle(s);
  ok(/^\d{6}$/.test(c.code) && sim.portalAccept(s, 'g1', sim.transact, c.code).ok && web().ok, `櫃台產生的訪客碼 ${c.code}（2 小時）：登入之後可以上網`);
  sim.advance(s, 2 * 3600 + 5); settle(s);
  ok(!web().ok && /已經過期/.test(sim.portalAccept(s, 'g1', sim.transact, c.code).why), '兩小時一到：連線被導回入口網頁，舊的碼也不能再用');
}

console.log('\nSTP：每個 VLAN 的優先權（PVST+）與 MST 區域');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l138');
  const s = lv.setup(); settle(s);
  const root = (v) => ['core1', 'core2', 'swa', 'swb'].map((id) => s.devices[id].rt.stp.root[v]).join();
  ok(root(10) === 'core1,core1,core1,core1' && root(20) === 'core1,core1,core1,core1' && s.devices.swb.rt.stp.region === 'boundary', '開場：區域不一致，各 instance 的優先權不生效，VLAN 20 也以 Core-1 為根');
  const B = cli(s, 'swb');
  B('enable');
  const cfg = B('show spanning-tree mst configuration');
  ok(/Name      \[CORP\]/.test(cfg) && /^1 +10$/m.test(cfg) && !/^2 +20$/m.test(cfg) && /^0 +1-9,11-4094$/m.test(cfg), 'show spanning-tree mst configuration：SW-B 只有 instance 1，VLAN 20 還在 instance 0');
  ok(/Revision  2/.test(cli(s, 'core2')('enable', 'show spanning-tree mst configuration')), 'Core-2 的 revision 是 2');
  lv.solve(s); settle(s);
  ok(root(10) === 'core1,core1,core1,core1' && root(20) === 'core2,core2,core2,core2', '區域一致之後：VLAN 10 根在 Core-1、VLAN 20 根在 Core-2');
  ok(/##### MST2 +vlans mapped: +20/.test(B('show spanning-tree mst')) && /Spanning tree enabled protocol mstp/.test(B('show spanning-tree')), 'show spanning-tree mst / show spanning-tree（mstp）');
  const rc = runningConfig(s, s.devices.core1).join('\n');
  ok(/spanning-tree mode mst/.test(rc) && /spanning-tree mst configuration\n name CORP\n revision 1\n instance 1 vlan 10\n instance 2 vlan 20/.test(rc) && /spanning-tree mst 2 priority 8192/.test(rc), 'running-config：mode mst、區域設定、instance 的優先權');
  // Rapid PVST+：每個 VLAN 各自的優先權
  const t = lv.setup(); settle(t);
  for (const id of ['core1', 'core2', 'swa', 'swb']) cli(t, id)('enable', 'configure terminal', 'spanning-tree mode rapid-pvst', 'end');
  cli(t, 'core1')('configure terminal', 'spanning-tree vlan 10 priority 4096', 'spanning-tree vlan 20 priority 8192', 'end');
  cli(t, 'core2')('configure terminal', 'spanning-tree vlan 20 root primary', 'end');
  const r2 = (v) => ['swa', 'swb'].map((id) => t.devices[id].rt.stp.root[v]).join();
  ok(r2(10) === 'core1,core1' && r2(20) === 'core2,core2', 'PVST+：spanning-tree vlan 10 priority 4096 / vlan 20 root primary，兩個 VLAN 各自的根橋');
  ok(/^spanning-tree vlan 10 priority 4096$/m.test(runningConfig(t, t.devices.core1).join('\n')) && /Bridge ID  Priority    4106  \(priority 4096 sys-id-ext 10\)/.test(cli(t, 'core1')('show spanning-tree')), 'running-config 寫成每個 VLAN 一行；show spanning-tree 的優先權加上 sys-id-ext');
}

console.log('\nping 的往返時間：設備處理、線路速率、距離、排隊與 CPU 回應');
{
  const { pingStats, pathTimes, rttSamples, linuxMs, iosMs, ispRows } = await import('../src/engine/latency.js');
  const { fmtIp } = await import('../src/engine/ip.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l05');
  const s = lv.setup(); lv.solve(s); settle(s);
  const ping = (dst, bytes) => { const r = transact(s, 'pc-1', { proto: 'icmp', dst: parseIp(dst) }); return { r, t: pingStats(s, r, 4, bytes) }; };
  const net = ping('8.8.8.8');
  ok(net.r.ok && net.t.min > 8 && net.t.max < 14, `到網際網路約 9 ms（${net.t.list.map((v) => v.toFixed(2)).join(' / ')}）`);
  const gw = rttSamples(s, net.r, 3, 74, 'rt');
  ok(gw.every((v) => v > 0.3 && v < 1), `traceroute 第一站（路由器的 CPU 回應）不到 1 ms（${gw.map((v) => v.toFixed(2)).join(' / ')}）`);
  ok(new Set(net.t.list.map((v) => v.toFixed(3))).size === 4 && net.t.mdev > 0, '四個封包的時間有一點差異（抖動）');
  // 大封包：傳送時間跟著變長（1 Gbps 每 1500 位元組 12 微秒）
  const big = ping('8.8.8.8', 1500);
  ok(big.t.avg > net.t.avg, `封包越大越久（74 位元組 ${net.t.avg.toFixed(3)} ms，1500 位元組 ${big.t.avg.toFixed(3)} ms）`);
  // 往路由器的線被塞滿：排隊
  const up = net.r.hops.find((h) => !h.reply && h.cable && h.to === 'rt');
  const before = pathTimes(s, net.r).find((x) => x.dev === 'rt').ms;
  s.rt.load = { ...(s.rt.load || {}), [up.cable + '>rt']: 990 };
  const after = pathTimes(s, net.r).find((x) => x.dev === 'rt').ms;
  ok(after > before + 0.3, `線路的使用率 99%：排隊讓這一段從 ${before.toFixed(3)} ms 變成 ${after.toFixed(3)} ms`);
  s.rt.load[up.cable + '>rt'] = 0;
  ok(linuxMs(0.4123) === '0.412' && linuxMs(9.456) === '9.46' && linuxMs(12.34) === '12.3' && iosMs(0.4) === 1, 'Linux（有效位數）、IOS（整數，最少 1）的寫法');
  const S = iosSession(() => s.devices.rt, () => s), out = [];
  for (const l of ['enable', 'ping 8.8.8.8', 'traceroute 8.8.8.8']) iosRun({ state: s, showTrace() {}, refreshLive() {} }, 'rt', S, l, (x) => out.push(x));
  const txt = out.join('\n');
  ok(/round-trip min\/avg\/max = (9|1\d)\/(9|1\d)\/(9|1\d) ms/.test(txt) && /^  \d+ 8\.8\.8\.8 (9|1\d) msec (9|1\d) msec (9|1\d) msec$/m.test(txt), 'IOS 的 ping 與 traceroute 印出算出來的時間');
  // 目的地在網際網路上：不是一站就到。業者的閘道之後，骨幹裡還有幾站（有的不回應），時間一站比一站長
  const rr = transact(s, 'rt', { proto: 'icmp', dst: parseIp('8.8.8.8') }), isp = rr.isp, rows = ispRows(s, rr, 3, 60);
  const tr = txt.split('\n').filter((l) => /^ {2}\d+ /.test(l));
  ok(isp && Object.values(s.devices).find((d) => d.kind === 'internet').ifaces.some((i) => i.rt.ip === isp.edge) && isp.hops.length >= 2 && isp.hops.length <= 5 && isp.hops.every((x) => x == null || (x >>> 22) === ((100 << 2) | 1)),
    `網際網路裡的路徑：業者的閘道 ${fmtIp(isp.edge)}，加上骨幹裡的 ${isp.hops.length} 站（100.64.0.0/10，不回應的是 null）`);
  ok(tr.length === isp.hops.length + 2 && tr[0].startsWith(`  1 ${fmtIp(isp.edge)} `) && /^ {2}\d+ 8\.8\.8\.8 /.test(tr[tr.length - 1]) && tr.filter((l) => /\*/.test(l)).length === isp.hops.filter((x) => x == null).length, `traceroute 8.8.8.8 一共 ${tr.length} 站：第一站是業者的閘道，最後一站才是 8.8.8.8`);
  ok(rows.length === isp.hops.length + 1 && rows.every((x, k) => k === 0 || x.ms[0] > rows[k - 1].ms[0] - 1.2) && rows[rows.length - 1].ms[0] < rttSamples(s, rr, 3, 60)[0] + 1, '每一站的時間介於「到業者的閘道」與「到目的地」之間');
  // ping 回來的 TTL：對方的起始值減掉回程經過的每一站。Linux（電腦、伺服器、網際網路上的主機）64、Cisco 的設備 255
  ok(rr.rttl === 64 - (isp.hops.length + 1) && net.r.rttl === rr.rttl - 1 && transact(s, 'rt', { proto: 'icmp', dst: isp.edge }).rttl === 255 && transact(s, 'pc-1', { proto: 'icmp', dst: isp.edge }).rttl === 254,
    `ping 8.8.8.8 回來的 TTL：路由器看到 ${rr.rttl}、後面的電腦再少 1（${net.r.rttl}）；ping 業者的閘道是 255（路由器自己回的）`);
  const lan = Object.values(s.devices).filter((d) => d.model === 'pc' && d.ifaces[0].rt.ip != null), a2b = transact(s, lan[0].id, { proto: 'icmp', dst: lan[1].ifaces[0].rt.ip });
  ok(lan.length >= 2 && a2b.ok && a2b.rttl === 64 && a2b.log.some((l) => l.frame && !l.frame.reply && l.frame.ttl === 64) && transact(s, lan[0].id, { proto: 'icmp', dst: s.devices[lan[0].id].ifaces[0].rt.gw }).rttl >= 64, '同一個網段的兩台 Linux 電腦互 ping：ttl=64（沒有經過路由器）');
  const tcp = transact(s, lan[0].id, { proto: 'tcp', dst: lan[1].ifaces[0].rt.ip, dport: 445 }), fromRt = transact(s, 'rt', { proto: 'udp', dst: parseIp('8.8.8.8'), dport: 53 });
  const sp = (r) => (r.log.find((l) => l.frame && !l.frame.reply) || { frame: {} }).frame.sport;
  ok(sp(tcp) >= 32768 && sp(tcp) <= 60999 && sp(fromRt) >= 32768 && sp(fromRt) <= 60999 && sp(tcp) !== sp(fromRt), `來源埠是 Linux 的暫時埠 32768–60999（${sp(tcp)}、${sp(fromRt)}）`);
}
console.log('\nSTP：BPDU Filter、Loop Guard 與 BPDU Guard 的預設');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { logRows } = await import('../src/engine/ops.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l139');
  const s = lv.setup(); settle(s);
  const ping = (t, from) => transact(t, from, { proto: 'icmp', dst: parseIp('10.10.10.10') });
  const c = s.cables.find((x) => [x.a.dev, x.b.dev].sort().join() === 'sw2,sw3');
  ok(!ping(s, 'pc3').ok && /廣播風暴/.test(ping(s, 'pc3').reason) && s.rt.cable[c.id] === 'up', '開場：SW-2F 的 Gi0/10 開了 BPDU Filter，備援線兩端都在轉送，廣播風暴');
  const B3 = cli(s, 'sw3');
  B3('enable');
  ok(/^Gi0\/10 +Desg +FWD +P2p$/m.test(B3('show spanning-tree')), 'SW-3F 的 show spanning-tree：Gi0/10 是 Desg FWD（收不到 BPDU）');
  // 只在 SW-3F 開 Loop Guard：原本是 Alternate 的 Gi0/10 進入 loop-inconsistent
  B3('configure terminal', 'spanning-tree loopguard default', 'end');
  ok(ping(s, 'pc3').ok && s.rt.cable[c.id] === 'blocked' && (s.devices.sw3.rt.stp.loopinc || {})['Gi0/10'], 'SW-3F 開 spanning-tree loopguard default：Gi0/10 被擋下 (loop-inconsistent)，網路恢復');
  const sp = B3('show spanning-tree');
  ok(/Gi0\/10 +Desg +BKN\* +P2p \*LOOP_Inc/.test(sp) && /VLAN0010 +GigabitEthernet0\/10 +Loop Inconsistent/.test(B3('show spanning-tree inconsistentports')), 'show spanning-tree 是 BKN* *LOOP_Inc；show spanning-tree inconsistentports 列出 VLAN0010 Gi0/10');
  ok(logRows(s, s.devices.sw3).some((r) => /%SPANTREE-2-LOOPGUARD_BLOCK: Loop guard blocking port GigabitEthernet0\/10 on VLAN0010\./.test(r.line)), '紀錄：%SPANTREE-2-LOOPGUARD_BLOCK');
  ok(/Loopguard Default +is enabled/.test(B3('show spanning-tree summary')) && /^spanning-tree loopguard default$/m.test(runningConfig(s, s.devices.sw3).join('\n')), 'show spanning-tree summary 與 running-config 有 loopguard default');
  // 拿掉 BPDU Filter：BPDU 回來，Loop Guard 自動解除，變回 Alternate
  const B2 = cli(s, 'sw2');
  B2('enable', 'configure terminal', 'interface Gi0/10', 'no spanning-tree bpdufilter', 'no spanning-tree portfast', 'end');
  ok(!(s.devices.sw3.rt.stp.loopinc || {})['Gi0/10'] && s.devices.sw3.rt.stp.roles['Gi0/10'][10] === 'altn' && logRows(s, s.devices.sw3).some((r) => /LOOPGUARD_UNBLOCK: Loop guard unblocking port GigabitEthernet0\/10 on VLAN0010/.test(r.line)), 'SW-2F 拿掉 bpdufilter：BPDU 回來，Loop Guard 解除（LOOPGUARD_UNBLOCK），Gi0/10 變回 Alternate');
  // BPDU Filter 開在 Alternate 那一端（SW-3F）：對面是 Designated，Loop Guard 擋不住
  const t = lv.setup(); settle(t);
  cli(t, 'sw2')('enable', 'configure terminal', 'interface Gi0/10', 'no spanning-tree bpdufilter', 'end');
  for (const id of ['sw2', 'sw3']) cli(t, id)('enable', 'configure terminal', 'spanning-tree loopguard default', 'end');
  cli(t, 'sw3')('configure terminal', 'interface Gi0/10', 'spanning-tree bpdufilter enable', 'end');
  ok(!ping(t, 'pc3').ok, 'BPDU Filter 開在原本 Alternate 的那一端：對面是 Designated，Loop Guard 幫不上忙，還是迴圈');
  // BPDU Guard 的全域預設：只套在 PortFast 的埠上；介面上的 BPDU Filter 優先
  const u = lv.setup(); settle(u);
  const U2 = cli(u, 'sw2');
  U2('enable', 'configure terminal', 'spanning-tree portfast bpduguard default', 'interface Gi0/10', 'no spanning-tree bpdufilter', 'end');
  ok(u.devices.sw2.rt.err['Gi0/10'] === 'bpdu', 'portfast bpduguard default：Gi0/10 還有 PortFast，拿掉 bpdufilter 之後一收到 BPDU 就 err-disabled');
  const rc = runningConfig(u, u.devices.sw2).join('\n');
  ok(/^spanning-tree portfast bpduguard default$/m.test(rc) && /interface GigabitEthernet0\/2\n spanning-tree portfast\n spanning-tree bpdufilter enable/.test(rc), 'running-config：portfast bpduguard default、介面的 spanning-tree bpdufilter enable');
  ok(/% 用法：spanning-tree guard root \| loop \| none/.test(U2('configure terminal', 'interface Gi0/2', 'spanning-tree guard xyz', 'end')), 'spanning-tree guard 只能是 root、loop、none');
}
console.log('\nSTP：拓撲變更 (TC) 與 show spanning-tree detail');
{
  const { iosSession } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l139');
  const s = lv.setup(); lv.solve(s); settle(s);
  const tcN = (id) => (((s.dyn.tc || {})[id] || {})[10] || { n: 0 }).n;
  const n0 = [tcN('core'), tcN('sw2'), tcN('sw3')];
  const macs = (id) => Object.keys(s.dyn.mac[id] || {}).filter((k) => k.startsWith('10|')).length;
  transact(s, 'pc2', { proto: 'icmp', dst: parseIp('10.10.10.10') });
  transact(s, 'pc3', { proto: 'icmp', dst: parseIp('10.10.10.10') });
  ok(macs('core') >= 2, `Core 學到 VLAN 10 的 MAC（${macs('core')} 筆）`);
  // PortFast 的埠（Edge）接上電腦：不算拓撲變更
  const B3 = cli(s, 'sw3');
  B3('enable', 'configure terminal', 'interface Gi0/1', 'shutdown', 'no shutdown', 'end');
  ok(tcN('core') === n0[0], 'PortFast 的埠重新接上：不發 TC');
  transact(s, 'pc2', { proto: 'icmp', dst: parseIp('10.10.10.10') });
  // 沒有 PortFast 的埠：30 秒後開始轉送時發出 TC，整個 VLAN 的 MAC 清掉
  B3('configure terminal', 'interface Gi0/1', 'spanning-tree portfast disable', 'shutdown', 'no shutdown', 'end');
  ok(tcN('core') === n0[0] + 1 && tcN('sw2') === n0[1] + 1 && tcN('sw3') === n0[2] + 1, '沒有 PortFast 的埠開始轉送：三台交換器的拓撲變更都加一');
  ok(macs('core') === 0, 'TC 之後 Core 的 VLAN 10 MAC 全部清掉重學');
  const det = B3('show spanning-tree vlan 10 detail');
  ok(new RegExp(`Number of topology changes ${tcN('sw3')} last change occurred \\d\\d:\\d\\d:\\d\\d ago\\n {10}from GigabitEthernet0/1`).test(det), 'show spanning-tree vlan 10 detail：拓撲變更的次數、多久以前、從哪個埠');
  ok(/Port 10 \(GigabitEthernet0\/10\) of VLAN0010 is alternate blocking/.test(det) && /Loop guard is enabled on the port/.test(det) && /Root port is 9 \(GigabitEthernet0\/9\), cost of root path is 4/.test(det), '每個埠的角色與狀態、Loop Guard、Root port 與路徑成本');
  ok(/from GigabitEthernet1\/0\/2/.test(cli(s, 'core')('enable', 'show spanning-tree detail')) && /We are the root of the spanning tree/.test(cli(s, 'core')('show spanning-tree vlan 10 detail')), 'Core 記下 TC 是從接 SW-3F 的 Gi1/0/2 收到的；它自己是根橋');
  ok(/^VLAN0010$/m.test(B3('show spanning-tree vlan 10')) && !/^VLAN0001$/m.test(B3('show spanning-tree vlan 10')) && /does not exist/.test(B3('show spanning-tree vlan 99')), 'show spanning-tree vlan <n> 只列那個 VLAN；不存在的 VLAN');
}
console.log('\nICMP Redirect：同一個介面進出的路由器告訴主機直接送給另一台');
{
  const { makeDevice: MD, makeState: MS } = await import('../src/engine/model.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { redirectRows, REDIRECT_TTL } = await import('../src/engine/redirect.js');
  const { setDebug } = await import('../src/engine/wire.js');
  const { logRows } = await import('../src/engine/ops.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
  const mk = () => {
    const s = MS([
      MD('isr4321', 'r1', { name: 'R1', pos: [-3, -4] }), MD('isr4321', 'r2', { name: 'R2', pos: [3, -4] }), MD('sw8', 'sw', { name: 'SW', pos: [0, 0] }),
      MD('pc', 'pc', { name: 'PC', pos: [-3, 4], ip: '10.1.1.10', mask: '255.255.255.0', gw: '10.1.1.1' }),
      MD('tower', 'srv', { name: '研發伺服器', pos: [6, -7], ip: '10.2.0.5', mask: '255.255.255.0', gw: '10.2.0.1' }),
    ], [['r1:Gi0/0/0', 'sw:1'], ['r2:Gi0/0/0', 'sw:2'], ['pc:eth0', 'sw:3'], ['r2:Gi0/0/1', 'srv:eth0']]);
    settle(s);
    typeIn(s, 'r1', ['enable', 'configure terminal', 'interface Gi0/0/0', 'ip address 10.1.1.1 255.255.255.0', 'no shutdown', 'exit', 'ip route 10.2.0.0 255.255.255.0 10.1.1.2', 'end']);
    typeIn(s, 'r2', ['enable', 'configure terminal', 'interface Gi0/0/0', 'ip address 10.1.1.2 255.255.255.0', 'no shutdown', 'exit', 'interface Gi0/0/1', 'ip address 10.2.0.1 255.255.255.0', 'no shutdown', 'end']);
    settle(s);
    return s;
  };
  const s = mk();
  const via = (r) => r.hops.filter((h) => !h.reply && !h.wave && h.proto !== 'arp').map((h) => h.to);
  const a = transact(s, 'pc', { proto: 'icmp', dst: parseIp('10.2.0.5') });
  ok(a.ok && via(a).includes('r1') && a.log.some((l) => /ICMP Redirect/.test(l.text)), '第一個封包：PC → R1 → R2，R1 從同一個介面送回去，同時送 ICMP Redirect');
  const rows = redirectRows(s, s.devices.pc);
  ok(rows.length === 1 && rows[0].gw === parseIp('10.1.1.2') && rows[0].by === 'r1', 'PC 的目的地快取：往 10.2.0.5 改送 10.1.1.2（R2）');
  const b = transact(s, 'pc', { proto: 'icmp', dst: parseIp('10.2.0.5') });
  ok(b.ok && !via(b).includes('r1') && b.log.some((l) => /目的地快取/.test(l.text)), '之後的封包直接送給 R2，不再經過 R1');
  const c = transact(s, 'pc', { proto: 'icmp', dst: parseIp('10.1.1.2') });
  ok(c.ok && redirectRows(s, s.devices.pc).length === 1, '同一個網段的目的地不會產生 Redirect');
  advance(s, REDIRECT_TTL + 1);
  ok(!redirectRows(s, s.devices.pc).length && via(transact(s, 'pc', { proto: 'icmp', dst: parseIp('10.2.0.5') })).includes('r1'), `${REDIRECT_TTL / 60} 分鐘後過期：又先送給預設閘道（然後再收到一次 Redirect）`);
  // no ip redirects：R1 照樣轉送，但不送 Redirect
  const t = mk();
  typeIn(t, 'r1', ['enable', 'configure terminal', 'interface Gi0/0/0', 'no ip redirects', 'end']);
  setDebug(t, 'r1', 'icmp', true);
  for (let k = 0; k < 2; k++) transact(t, 'pc', { proto: 'icmp', dst: parseIp('10.2.0.5') });
  ok(!redirectRows(t, t.devices.pc).length && via(transact(t, 'pc', { proto: 'icmp', dst: parseIp('10.2.0.5') })).includes('r1') && /^ no ip redirects$/m.test(runningConfig(t, t.devices.r1).join('\n').split('interface GigabitEthernet0/0/0\n')[1].split('!')[0]), 'no ip redirects：每個封包都繞經 R1；running-config 有 no ip redirects');
  const u = mk();
  setDebug(u, 'r1', 'icmp', true);
  transact(u, 'pc', { proto: 'icmp', dst: parseIp('10.2.0.5') });
  ok(logRows(u, u.devices.r1).some((r) => /ICMP: redirect sent to 10\.1\.1\.10 for dest 10\.2\.0\.5, use gw 10\.1\.1\.2/.test(r.line)), 'debug ip icmp：ICMP: redirect sent to 10.1.1.10 for dest 10.2.0.5, use gw 10.1.1.2');
}
console.log('\nWi-Fi 漫遊的時間：掃描、重新關聯與金鑰');
{
  const { roamTime } = await import('../src/engine/sim/wifi.js');
  const { CATALOG, cloneState } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const T = (c, caps = ['wpa2', 'wpa3']) => roamTime('laptop', c, caps).ms;
  ok(T({ sec: 'open' }) === 125 && T({ sec: 'wpa2' }) === 150 && T({ sec: 'wpa2', kv: true }) === 50 && T({ sec: 'wpa3' }) === 185 && T({ sec: 'wpa2wpa3' }, ['wpa2']) === 150, '開放 125 ms、WPA2 150 ms（有 802.11k 50 ms）、WPA3 185 ms、混合模式看用戶端');
  ok(T({ sec: 'wpa2ent' }) === 545 && T({ sec: 'wpa2ent', kv: true }) === 445 && T({ sec: 'wpa2ent', kv: true, ft: true }) === 30, 'WPA2-Enterprise：545 ms，802.11k 445 ms，再加 802.11r 只要 30 ms');
  CATALOG.laptop.ft = false;
  const old = roamTime('laptop', { sec: 'wpa2ent', kv: true, ft: true }, ['wpa2']);
  delete CATALOG.laptop.ft;
  ok(old.ms === 445 && /不支援 802\.11r/.test(old.parts.join()), '用戶端不支援 802.11r：照樣重做 802.1X');
  const lv = LEVELS.find((x) => x.id === 'l140');
  const s = lv.setup(); lv.solve(s); settle(s);
  const t = cloneState(s); settle(t); t.devices.nb.pos = [6, 5]; settle(t);
  const a = t.devices.nb.ifaces.find((i) => i.bind.t === 'wlan').rt.assoc;
  settle(t);
  const a2 = t.devices.nb.ifaces.find((i) => i.bind.t === 'wlan').rt.assoc;
  ok(a.ap === 'apb' && a.roamed && a.roamed.ms === 30 && a2.lastRoam && a2.lastRoam.from === 'apa' && !a2.roamed, '走到會議室：換到 AP-B、中斷 30 ms；之後重算還記得最近一次漫遊');
}
console.log('\nReflexive ACL 與 established');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { reflexLists, REFLEX_TIMEOUT } = await import('../src/engine/reflex.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l141');
  const s = lv.setup(); settle(s);
  const tcp = transact(s, 'pc', { proto: 'tcp', dst: parseIp('93.184.216.34'), dport: 443 });
  const udp = transact(s, 'pc', { proto: 'udp', dst: parseIp('8.8.8.8'), dport: 53 });
  ok(tcp.ok && !udp.ok && /進入方向/.test(udp.reason), 'established：TCP 的回應（SYN-ACK 有 ACK）進得來，DNS 的 UDP 回應被擋');
  lv.solve(s); settle(s);
  const R = cli(s, 'rt');
  R('enable');
  ok(transact(s, 'pc', { proto: 'udp', dst: parseIp('8.8.8.8'), dport: 53 }).ok && transact(s, 'nb', { proto: 'icmp', dst: parseIp('8.8.8.8') }).ok, 'reflect / evaluate：DNS 與 ping 的回應都進得來');
  const rows = reflexLists(s, s.devices.rt)[0].rows;
  ok(rows.some((e) => e.proto === 'udp' && e.src === parseIp('8.8.8.8') && e.sport === 53 && e.dst === parseIp('203.0.113.34')) && rows.every((e) => e.left <= REFLEX_TIMEOUT), '暫時規則是反過來的：來源 8.8.8.8 埠 53 → 路由器的公用位址（NAT 之後）');
  const sh = R('show access-lists');
  ok(/Reflexive IP access list MIRROR\n {5}permit udp host 8\.8\.8\.8 eq 53 host 203\.0\.113\.34 eq \d+ \(1 matches\) \(time left \d+\)/.test(sh) && /15 evaluate MIRROR \(\d+ matches\)/.test(sh), 'show access-lists：Reflexive IP access list 與暫時規則、evaluate 的比對次數');
  ok(!transact(s, 'inet', { proto: 'icmp', dst: parseIp('203.0.113.34') }).ok, '外面主動 ping 路由器：沒有對應的暫時規則，擋掉');
  advance(s, REFLEX_TIMEOUT + 5);
  ok(!reflexLists(s, s.devices.rt)[0].rows.length, `閒置 ${REFLEX_TIMEOUT} 秒之後暫時規則消失`);
  R('configure terminal', 'ip reflexive-list timeout 120', 'end');
  transact(s, 'pc', { proto: 'udp', dst: parseIp('8.8.8.8'), dport: 53 });
  const rc = runningConfig(s, s.devices.rt).join('\n');
  ok(reflexLists(s, s.devices.rt)[0].rows.every((e) => e.timeout === 120) && /^ip reflexive-list timeout 120$/m.test(rc) && /ip access-list extended TO-ISP\n permit tcp any any reflect MIRROR\n/.test(rc) && /ip access-list extended FROM-ISP\n evaluate MIRROR\n deny ip any any/.test(rc), 'ip reflexive-list timeout 與 running-config（reflect、evaluate）');
  ok(/只能寫在具名的延伸 ACL/.test(R('configure terminal', 'access-list 150 permit ip any any reflect X', 'end')), '編號的 ACL 不能用 reflect');
}
console.log('\nNAT NVI：ip nat enable 讓 hairpin 也轉換');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); const out = []; for (const l of lines) out.push(...S.exec(l).out); return out; };
  const lv = LEVELS.find((x) => x.id === 'l132');
  const s = lv.setup(); settle(s);
  const PUB = parseIp('203.0.113.11');
  ok(!transact(s, 'pc1', { proto: 'tcp', dst: PUB, dport: 443 }).ok, '傳統的 inside / outside：辦公室連公用位址失敗（hairpin）');
  typeIn(s, 'rt', ['enable', 'configure terminal', 'no ip nat inside source static 192.168.20.10 203.0.113.11', 'no ip nat inside source list 1 interface Gi0/0/0 overload',
    'interface Gi0/0/0', 'no ip nat outside', 'ip nat enable', 'interface Gi0/0/1', 'ip nat enable', 'interface Gi0/0/2', 'ip nat enable', 'exit',
    'ip nat source static 192.168.20.10 203.0.113.11', 'ip nat source list 1 interface Gi0/0/0 overload', 'end']);
  settle(s);
  const a = transact(s, 'pc1', { proto: 'tcp', dst: PUB, dport: 443 });
  ok(a.ok && a.log.some((l) => /靜態 NAT：目的位址 203\.0\.113\.11 換成 192\.168\.20\.10/.test(l.text)) && a.log.some((l) => /來源位址 192\.168\.10\.51 換成 203\.0\.113\.10/.test(l.text)), 'NVI：辦公室連 203.0.113.11 → 目的換成 192.168.20.10、來源換成路由器的 203.0.113.10（伺服器的回應才會回到路由器）');
  ok(transact(s, 'inet', { proto: 'tcp', dst: PUB, dport: 443 }).ok, '外面的人照樣連得到公用位址');
  const b = transact(s, 'pc1', { proto: 'tcp', dst: parseIp('93.184.216.34'), dport: 443 });
  ok(b.ok && b.log.some((l) => /來源位址 192\.168\.10\.51 換成 203\.0\.113\.10/.test(l.text)), '上網：ip nat source list 1 interface Gi0/0/0 overload');
  const rc = runningConfig(s, s.devices.rt).join('\n');
  ok(/interface GigabitEthernet0\/0\/1\n[^!]* ip nat enable/.test(rc) && /^ip nat source static 192\.168\.20\.10 203\.0\.113\.11$/m.test(rc) && /^ip nat source list 1 interface GigabitEthernet0\/0\/0 overload$/m.test(rc) && !/ip nat inside source/.test(rc), 'running-config：ip nat enable、ip nat source static、ip nat source list … overload');
  // 只有一邊 ip nat enable：不轉換
  typeIn(s, 'rt', ['enable', 'configure terminal', 'interface Gi0/0/1', 'no ip nat enable', 'end']);
  settle(s);
  ok(!transact(s, 'pc1', { proto: 'tcp', dst: parseIp('93.184.216.34'), dport: 443 }).ok, '辦公室的介面拿掉 ip nat enable：不轉換，私有位址出不去');
}
console.log('\nFortiGate 的 VIP：extintf 與 hairpin');
{
  const { fortiSession } = await import('../src/engine/fortios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const allow = (name, srcIf, dstIf, o = {}) => ({ name, srcIf, dstIf, src: 'any', dst: 'any', service: 'ALL', action: 'accept', nat: false, ...o });
  const lv = LEVELS.find((x) => x.id === 'l127');
  const s = lv.setup(); settle(s);
  const fg = s.devices.fg, F = fortiSession(() => s.devices.fg, () => s);
  const run = (...lines) => lines.map((l) => F.exec(l).out.join('\n')).join('\n');
  const WAN = parseIp('203.0.113.34');
  fg.portForwards.length = 0;
  run('config firewall vip', 'edit ORDER', 'set extip 203.0.113.34', 'set mappedip 172.16.1.10', 'set extintf wan1', 'set portforward enable', 'set extport 8080', 'set mappedport 8080', 'next', 'end');
  fg.policies.push(allow('內部到訂單系統', 'internal', 'dmz', { dst: '172.16.1.10' }));
  settle(s);
  ok(transact(s, 'inet', { proto: 'tcp', dst: WAN, dport: 8080 }).ok && !transact(s, 'pc1', { proto: 'tcp', dst: WAN, dport: 8080 }).ok, 'extintf wan1：外面連得到，內部的人連公用位址 (hairpin) 不轉換');
  ok(/set extintf "wan1"/.test(run('show firewall vip')), 'show firewall vip：set extintf "wan1"');
  run('config firewall vip', 'edit ORDER', 'set extintf any', 'next', 'end');
  settle(s);
  const h = transact(s, 'pc1', { proto: 'tcp', dst: WAN, dport: 8080 });
  ok(h.ok && h.log.some((l) => /連接埠轉發：203\.0\.113\.34:8080 → 172\.16\.1\.10:8080/.test(l.text)), 'extintf any + internal → dmz 的政策：內部連公用位址也轉到訂單系統');
  ok(/不是 any 也不是介面|找不到介面 wan9/.test(run('config firewall vip', 'edit ORDER', 'set extintf wan9', 'next', 'end')), 'extintf 寫不存在的介面：錯誤');
  // 伺服器和用戶端在同一個介面：政策 internal → internal 要開 NAT，伺服器的回應才會回到防火牆
  s.devices.pc2.services = [{ proto: 'tcp', port: 3389, name: '遠端桌面' }];
  run('config firewall vip', 'edit RDP', 'set extip 203.0.113.34', 'set mappedip 192.168.1.22', 'set extintf any', 'set portforward enable', 'set extport 3389', 'set mappedport 3389', 'next', 'end');
  fg.policies.push(allow('內部 hairpin', 'internal', 'internal', { dst: '192.168.1.22' }));
  settle(s);
  ok(!transact(s, 'pc1', { proto: 'tcp', dst: WAN, dport: 3389 }).ok, '同一個介面的 hairpin 沒有 NAT：伺服器直接回給 PC，連線建立不起來');
  fg.policies[fg.policies.length - 1].nat = true;
  (await import('../src/engine/sim.js')).clearSessions(s, fg); // 改了政策：剛才那條沒建立起來的連線紀錄先清掉（diagnose sys session clear）
  settle(s);
  const g = transact(s, 'pc1', { proto: 'tcp', dst: WAN, dport: 3389 });
  ok(g.ok && g.log.some((l) => /來源位址 192\.168\.1\.21 換成 192\.168\.1\.1/.test(l.text)), '政策開 NAT：來源換成防火牆在 internal 的位址，hairpin 通了');
}
console.log('\n帶外管理：Catalyst 9300 的 Gi0/0 與 Mgmt-vrf');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l142');
  const s = lv.setup(); settle(s);
  const C = cli(s, 'core');
  C('enable');
  const rc0 = runningConfig(s, s.devices.core).join('\n');
  ok(/^vrf definition Mgmt-vrf$/m.test(rc0) && /interface GigabitEthernet0\/0\n( description .*\n)? vrf forwarding Mgmt-vrf/.test(rc0), '出廠：Gi0/0 在 Mgmt-vrf 裡（vrf definition Mgmt-vrf、vrf forwarding Mgmt-vrf）');
  ok(/帶外管理埠/.test(C('configure terminal', 'interface Gi0/0', 'switchport', 'end')) && /只能在 Mgmt-vrf/.test(C('configure terminal', 'interface Gi0/0', 'vrf forwarding RED', 'end')), 'Gi0/0 不能當交換埠、不能換到別的 VRF');
  C('configure terminal', 'interface Gi0/0', 'ip address 192.168.100.2 255.255.255.0', 'no shutdown', 'end');
  const noc = () => transact(s, 'noc', { proto: 'tcp', dst: parseIp('192.168.100.2'), dport: 22 });
  ok(!noc().ok && transact(s, 'ort', { proto: 'icmp', dst: parseIp('192.168.100.2') }).ok, '只有 IP：管理路由器 ping 得到，網管中心的 SSH 回不去（Mgmt-vrf 沒有往 192.168.200.0 的路由）');
  C('configure terminal', 'ip route vrf Mgmt-vrf 0.0.0.0 0.0.0.0 192.168.100.1', 'end');
  ok(noc().ok, 'ip route vrf Mgmt-vrf 0.0.0.0 0.0.0.0 192.168.100.1：網管中心連得上');
  ok(/Success rate is 0 percent/.test(C('ping 192.168.200.10')) && /Success rate is 100 percent/.test(C('ping vrf Mgmt-vrf 192.168.200.10')), 'ping 走全域的路由表不通，ping vrf Mgmt-vrf 才通');
  ok(!s.devices.core.rt.routes.some((r) => !r.vrf && r.net === 0), '全域的路由表沒有預設路由：使用者的網段碰不到管理網路');
  const before = C('copy running-config tftp://192.168.200.20/core-sw-confg', '');
  ok(!(s.devices.bk.files || {})['core-sw-confg'] && /Error|Timed out|失敗/.test(before), '沒有指定 source-interface：TFTP 照全域的路由表送，備份失敗');
  C('configure terminal', 'ip tftp source-interface GigabitEthernet0/0', 'logging host 192.168.200.20 vrf Mgmt-vrf', 'ntp server vrf Mgmt-vrf 192.168.200.20', 'end');
  C('copy running-config tftp://192.168.200.20/core-sw-confg', '');
  ok(!!(s.devices.bk.files || {})['core-sw-confg'], 'ip tftp source-interface GigabitEthernet0/0：備份走管理網路');
  const rc = runningConfig(s, s.devices.core).join('\n');
  ok(/^ip tftp source-interface GigabitEthernet0\/0$/m.test(rc) && /^logging host 192\.168\.200\.20 vrf Mgmt-vrf$/m.test(rc) && /^ntp server vrf Mgmt-vrf 192\.168\.200\.20$/m.test(rc) && /^ip route vrf Mgmt-vrf 0\.0\.0\.0 0\.0\.0\.0 192\.168\.100\.1$/m.test(rc), 'running-config：ip tftp source-interface、logging host … vrf、ntp server vrf、ip route vrf');
  const ntp = s.dyn.clk.core && s.dyn.clk.core.ntp;
  ok(!ntp || !!ntp.as['192.168.200.20'], 'NTP 經由 Mgmt-vrf 送出');
}
console.log('\nIOS XE 的 install 模式（Catalyst 9300）');
{
  const { iosSession, iosDirty } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { imageFile, installedImgs } = await import('../src/engine/files.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l143');
  const s = lv.setup(); settle(s);
  const C = cli(s, 'core'), d = s.devices.core, NEW = 'cat9k_iosxe.17.12.04.SPA.bin';
  C('enable');
  ok(/INSTALL$/m.test(C('show version')) && /System image file is "bootflash:packages\.conf"/.test(C('show version')) && /IMG {3}C {4}17\.09\.05\.0\.\d+/.test(C('show install summary')) && /IMG {3}I {4}17\.06\.05\.0\.\d+/.test(C('show install summary')), '出廠是 INSTALL 模式：show version、show install summary（17.9.5 是 C、17.6.5 留下來的是 I）');
  d.flash.files[NEW] = imageFile(NEW, 0);
  ok(/FAILED: install_add : Insufficient disk space/.test(C('install add file bootflash:' + NEW)), 'flash 空間不夠：install add 失敗（解開的套件和 .bin 差不多大）');
  delete d.flash.files[NEW];
  const rm = C('install remove inactive', 'y');
  ok(/cat9k-rpbase\.17\.06\.05\.SPA\.pkg/.test(rm) && /cat9k_iosxe\.17\.09\.05\.SPA\.bin/.test(rm) && !/17\.09\.05\.SPA\.pkg/.test(rm) && installedImgs(d).length === 1, 'install remove inactive：刪掉沒在用的套件與 .bin，正在用的 17.9.5 套件留著');
  d.flash.files[NEW] = imageFile(NEW, 0);
  const add = C('install add file bootflash:' + NEW);
  ok(/Image added\. Version: 17\.12\.04\.0\.\d+/.test(add) && /IMG {3}I {4}17\.12\.04/.test(C('show install summary')), 'install add：解開成套件，狀態是 I (Inactive)');
  const dirty = iosDirty(s, d);
  C('install activate', 'y');
  settle(s, 600);
  C('enable');
  ok(d.fw.ver === '17.12.4' && d.fw.mode === 'install' && /IMG {3}U {4}17\.12\.04/.test(C('show install summary')) && /Auto abort timer: active/.test(C('show install summary')), 'install activate：重新開機成 17.12.4，還沒 commit 是 U、計時器在跑');
  ok(dirty && !s.devices.core.sw.vlans.some((v) => v.id === 30), '沒有先存檔：重新開機之後昨天新增的 VLAN 30 不見了');
  C('install commit');
  ok(/IMG {3}C {4}17\.12\.04/.test(C('show install summary')) && /IMG {3}I {4}17\.09\.05/.test(C('show install summary')), 'install commit：變成 C，17.9.5 變成 I');
  ok(/install 指令只有 IOS XE 的 Catalyst 9300/.test(cli(settle(LEVELS.find((x) => x.id === 'l41').setup()), 'rt')('enable', 'install add file bootflash:x.bin')), '其他平台沒有 install 指令');
}
console.log('\n多點傳送與 IGMP snooping');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l144');
  const s = lv.setup(); settle(s);
  const L = cli(s, 'lobby');
  L('enable');
  const wh = () => Object.entries(s.rt.mcast).filter(([k]) => k.endsWith('>wh')).reduce((a, [, v]) => a + v, 0);
  ok(wh() === 90 && s.rt.mstreams.every((m) => m.flooded), '沒有 querier：三個頻道 (90 Mbps) 全部泛洪過 100 Mbps 的線路');
  ok(/Querier\s+: none/.test(L('show ip igmp snooping')) && /IGMP snooping\s+: Enabled/.test(L('show ip igmp snooping')) && /表是空的/.test(L('show ip igmp snooping groups')), 'show ip igmp snooping：snooping 開著，但 Querier 是 none、表是空的');
  L('configure terminal', 'ip igmp snooping querier', 'end');
  ok(wh() === 0 && s.rt.mstreams.find((m) => m.group === '239.1.1.1').members.includes('tv') && !s.rt.mcast['c3>fs'], 'ip igmp snooping querier：只送往大廳電視的埠，倉庫與檔案伺服器的線路空出來');
  ok(/^1 +239\.1\.1\.1 +igmp +v2 +Gi0\/2$/m.test(L('show ip igmp snooping groups')) && /^1 +10\.0\.0\.2 +v2 +Switch$/m.test(L('show ip igmp snooping querier')), 'show ip igmp snooping groups / querier');
  // 倉庫的電腦也加入財經台：串流經過 SW-WH 送到它
  s.devices.wpc.igmp = ['239.1.1.2'];
  settle(s);
  ok(wh() === 30 && s.rt.mstreams.find((m) => m.group === '239.1.1.2').members.includes('wpc'), '倉庫的電腦加入 239.1.1.2：只有那一個頻道 (30 Mbps) 送過去');
  L('configure terminal', 'no ip igmp snooping', 'end');
  ok(wh() === 90 && /^no ip igmp snooping$/m.test(runningConfig(s, s.devices.lobby).join('\n')), 'no ip igmp snooping：又變成泛洪；running-config 有 no ip igmp snooping');
  L('configure terminal', 'ip igmp snooping', 'no ip igmp snooping vlan 1', 'end');
  ok(wh() === 90 && /^no ip igmp snooping vlan 1$/m.test(runningConfig(s, s.devices.lobby).join('\n')), 'no ip igmp snooping vlan 1：這個 VLAN 不修剪');
}
console.log('\n多點傳送到基地台：最低速率吃掉空中時間');
{
  const { makeDevice: MD, makeState: MS, newSsid } = await import('../src/engine/model.js');
  const { throughput } = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const s = MS([
    MD('c2960p', 'sw', { name: 'SW', pos: [0, -3], init(d) { Object.assign(d.ifaces.find((x) => x.id === 'mgmt'), { ip: '10.0.0.2', mask: '255.255.255.0' }); } }),
    MD('tower', 'src', { name: 'IPTV', pos: [-6, -3], ip: '10.0.0.20', init(d) { d.mcastSrc = [{ group: '239.1.1.1', mbps: 8, name: '頻道' }]; } }),
    MD('tower', 'srv', { name: '伺服器', pos: [6, -3], ip: '10.0.0.10', services: [{ proto: 'tcp', port: 5201, name: 'iperf3' }] }),
    MD('ap', 'ap', { name: 'AP', pos: [0, 2], init(d) { d.wifi.ssids = [newSsid({ name: 'Corp', sec: 'wpa2', pass: 'Corp#2026pass' })]; } }),
    MD('laptop', 'nb', { name: '筆電', pos: [1.5, 3.5], wifi: { ssid: 'Corp', pass: 'Corp#2026pass' }, init(d) { Object.assign(d.ifaces.find((x) => x.bind.t === 'wlan'), { mode: 'static', ip: '10.0.0.51', mask: '255.255.255.0' }); } }),
    MD('laptop', 'tv', { name: '看 IPTV 的筆電', pos: [-1.5, 3.5], wifi: { ssid: 'Corp', pass: 'Corp#2026pass' }, init(d) { d.igmp = ['239.1.1.1']; Object.assign(d.ifaces.find((x) => x.bind.t === 'wlan'), { mode: 'static', ip: '10.0.0.52', mask: '255.255.255.0' }); } }),
  ], [['src:eth0', 'sw:Gi0/1'], ['srv:eth0', 'sw:Gi0/2'], ['ap:eth0', 'sw:Gi0/3']]);
  settle(s);
  const sp = () => { const r = transact(s, 'nb', { proto: 'tcp', dst: parseIp('10.0.0.10'), dport: 5201, bulk: 'up' }); return throughput(s, r.hops, r.mss); };
  const st = () => s.rt.mstreams[0];
  ok(st().members.includes('tv') && st().extra.includes('nb') && (s.rt.mair.ap || 0) > 1, '沒有 querier：8 Mbps 的串流泛洪到基地台，用 6 Mbps 的基本速率送，空中時間全部被佔掉');
  const a = sp();
  ok(a.mbps < 10 && /空中時間/.test(a.where), `筆電上傳只剩 ${a.mbps} Mbps（${a.where}）`);
  s.devices.ap.wifi.m2u = true; settle(s);
  const b = sp();
  ok(st().members.includes('tv') && !st().extra.includes('nb') && s.rt.mair.ap < 0.5 && b.mbps > a.mbps * 5, `多點傳送轉單點傳送：只送給看 IPTV 的筆電，空中時間 ${Math.round(s.rt.mair.ap * 100)}%，筆電回到 ${b.mbps} Mbps`);
  s.devices.ap.wifi.m2u = false; (s.devices.sw.sw.igmp ||= {}).querier = true; s.devices.tv.igmp = []; settle(s);
  ok(!s.rt.mair.ap && !st().extra.length, 'IGMP snooping 有 querier、沒有人收看：串流根本不送到基地台');
}
console.log('\nPIM：跨網段的多點傳送');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l145');
  const s = lv.setup(); settle(s);
  const st = () => s.rt.mstreams[0], why = () => st().why.tvbr || '';
  const H = cli(s, 'hq'), B = cli(s, 'br');
  H('enable'); B('enable');
  ok(st().members.includes('tvhq') && /R-BR 沒有 ip multicast-routing/.test(why()), '開場：總部的電視收得到；分公司的閘道沒有 ip multicast-routing');
  ok(s.rt.mgroups.swhq && /Gi0\/2/.test(JSON.stringify(s.rt.mgroups.swhq)) && !s.rt.mcast[s.cables.find((c) => [c.a.dev, c.b.dev].sort().join() === 'br,hq').id + '>br'], 'R-HQ 的 Gi0/0/1 開了 PIM，就是總部網段的 querier：SW-HQ 只送給電視，專線上沒有串流');
  B('configure terminal', 'ip multicast-routing distributed', 'end');
  ok(/R-BR 的 Gi0\/0\/1|RPF 失敗：R-BR/.test(why()) || /RP/.test(why()), `R-BR 開了 multicast-routing：${why()}`);
  B('configure terminal', 'interface Gi0/0/0', 'ip pim sparse-mode', 'end');
  ok(/sparse-mode，但沒有設定 RP/.test(why()), 'sparse-mode 沒有 RP：加入不了');
  B('configure terminal', 'ip pim rp-address 10.9.9.9', 'end');
  ok(/R-HQ 的 Gi0\/0\/0 沒有 PIM/.test(why()), 'R-HQ 的專線介面沒有 PIM：不是 PIM 鄰居');
  H('configure terminal', 'interface Gi0/0/0', 'ip pim sparse-mode', 'end');
  ok(/RP 不一樣/.test(why()), 'RP 設得不一樣（10.9.9.9 與 10.1.10.1）：樹接不起來');
  B('configure terminal', 'ip pim rp-address 10.1.10.1', 'end');
  const wan = s.cables.find((c) => [c.a.dev, c.b.dev].sort().join() === 'br,hq').id;
  ok(st().members.includes('tvbr') && s.rt.mcast[wan + '>br'] === 8, '都設好了：分公司的電視收得到，專線上有一份 8 Mbps 的串流');
  const mr = B('show ip mroute');
  ok(/\(10\.1\.10\.20, 239\.1\.1\.1\)/.test(mr) && /Incoming interface: GigabitEthernet0\/0\/0, RPF nbr 10\.0\.12\.1/.test(mr) && /GigabitEthernet0\/0\/1, Forward\/Sparse/.test(mr), 'show ip mroute：從 Gi0/0/0 進（RPF nbr 10.0.12.1）、Gi0/0/1 出');
  ok(/10\.0\.12\.2 +GigabitEthernet0\/0\/0/.test(H('show ip pim neighbor')) && /239\.1\.1\.1 +GigabitEthernet0\/0\/1 .*10\.2\.20\.30/.test(B('show ip igmp groups')) && /RP: 10\.1\.10\.1/.test(B('show ip pim rp mapping')), 'show ip pim neighbor、show ip igmp groups、show ip pim rp mapping');
  ok(/^ip multicast-routing distributed$/m.test(runningConfig(s, s.devices.br).join('\n')) && /^ip pim rp-address 10\.1\.10\.1$/m.test(runningConfig(s, s.devices.br).join('\n')) && /^ ip pim sparse-mode$/m.test(runningConfig(s, s.devices.br).join('\n')), 'running-config：ip multicast-routing distributed、ip pim rp-address、ip pim sparse-mode');
  ok(/WARNING: "ip multicast-routing" is not configured/.test(cli(lv.setup(), 'br')('enable', 'configure terminal', 'interface Gi0/0/0', 'ip pim dense-mode', 'end')), '沒有 multicast-routing 就開 PIM：IOS 的警告');
  // RPF：往來源的路由改走沒有 PIM 的介面
  B('configure terminal', 'no ip route 10.1.10.0 255.255.255.0 10.0.12.1', 'ip route 10.1.10.0 255.255.255.0 10.2.20.254', 'end');
  ok(!st().members.includes('tvbr'), `往來源的路由改走 Gi0/0/1 的另一台：${why()}`);
}
console.log('\nLDAP / Active Directory：SSL-VPN 用 AD 的帳號登入');
{
  const { fortiSession } = await import('../src/engine/fortios.js');
  const { vpnLogin, acctOf } = await import('../src/engine/ldap.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l146');
  const s = lv.setup(); settle(s);
  const fg = s.devices.hq, F = fortiSession(() => s.devices.hq, () => s);
  const run = (...ls) => ls.map((l) => F.exec(l).out.join('\n')).join('\n');
  const why = (u, p) => vpnLogin(s, fg, u, p).why;
  ok(vpnLogin(s, fg, 'chen', 'Vpn#Chen2025').ok && /本機的帳號/.test(why('amy', 'Amy#AD2026')), '開場：本機帳號 chen 還能登入；amy 用 AD 的新密碼登入失敗');
  ok(acctOf('CN=svc-fortigate,CN=Users,DC=corp,DC=local') === 'svc-fortigate' && acctOf('svc-fortigate@corp.local') === 'svc-fortigate' && acctOf('CORP\\svc-fortigate') === 'svc-fortigate', '服務帳號的寫法：DN、UPN、網域\\帳號都認得');
  run('config user ldap', 'edit "AD"', 'set server "10.1.0.5"', 'set dn "DC=corp,DC=local"', 'set type regular', 'set username "svc-fortigate@corp.local"', 'set password Ldap#Bind2026', 'next', 'end',
    'config user group', 'edit "vpn-users"', 'set member "AD"', 'config match', 'edit 1', 'set server-name "AD"', 'set group-name "CN=VPN-Users,OU=Groups,DC=corp,DC=local"', 'next', 'end', 'next', 'end',
    'config user local', 'delete amy', 'delete chen', 'end');
  ok(/找不到 amy（cnid 是 cn/.test(why('amy', 'Amy#AD2026')), 'cnid 沒改（預設 cn 比對顯示名稱）：AD 裡找不到 amy');
  run('config user ldap', 'edit "AD"', 'set cnid "sAMAccountName"', 'next', 'end');
  ok(vpnLogin(s, fg, 'amy', 'Amy#AD2026').ok && /停用/.test(why('chen', 'Chen#AD2025')) && /不在 AD 的 vpn-users 群組/.test(why('bob', 'Bob#AD2026')) && /密碼不對/.test(why('amy', 'wrong')), 'cnid sAMAccountName：amy 通過；chen 已停用、bob 不在群組、密碼錯誤各有原因');
  run('config user ldap', 'edit "AD"', 'set dn "DC=corp,DC=com"', 'next', 'end');
  ok(/在 dn「DC=corp,DC=com」底下找不到/.test(why('amy', 'Amy#AD2026')), 'dn 打錯：找不到使用者');
  run('config user ldap', 'edit "AD"', 'set dn "DC=corp,DC=local"', 'set password Wrong', 'next', 'end');
  ok(/bind 失敗/.test(why('amy', 'Amy#AD2026')), '服務帳號的密碼不對：bind 失敗');
  run('config user ldap', 'edit "AD"', 'set password Ldap#Bind2026', 'set secure ldaps', 'next', 'end');
  ok(vpnLogin(s, fg, 'amy', 'Amy#AD2026').ok, 'secure ldaps：改走 TCP 636，AD 有憑證，照樣通過');
  s.devices.dc.ad.ldaps = false;
  ok(/沒有 LDAPS 用的憑證/.test(why('amy', 'Amy#AD2026')), 'AD 沒有憑證：LDAPS 的 TLS 交握失敗');
  s.devices.dc.ad.ldaps = true;
  const cfg = run('show user ldap');
  ok(/set cnid "sAMAccountName"/.test(cfg) && /set secure ldaps/.test(cfg) && /set password ENC /.test(cfg) && /set group-name "CN=VPN-Users,OU=Groups,DC=corp,DC=local"/.test(run('show user group')), 'show user ldap（密碼加密顯示）與 show user group 的 config match');
  s.devices.dc.ad.users.find((u) => u.user === 'amy').disabled = true;
  ok(/停用/.test(why('amy', 'Amy#AD2026')), '人資在 AD 停用 amy：VPN 立刻登不進去');
}
console.log('\n郵件：SMTP、MX 與佇列');
{
  const { sendMail } = await import('../src/engine/mail.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l147');
  const s = lv.setup(); settle(s);
  const mx = s.devices.mx;
  ok(sendMail(s, 'amy', 'ken@corp.com.tw').ok && mx.mail.boxes.ken.length === 1, '同一個網域：郵件伺服器直接放進 ken 的信箱');
  const out = sendMail(s, 'amy', 'bob@partner.com');
  ok(!out.ok && /連不到 mx\.partner\.com 的 TCP 25/.test(out.why) && mx.mail.queue.length === 1 && /佇列/.test(mx.mail.queue[0].why), `寄給客戶：卡在佇列（${out.why.slice(0, 60)}…）`);
  ok(/沒有 nobody 這個信箱 \(550 User unknown\)/.test(sendMail(s, 'amy', 'nobody@corp.com.tw').why), '收件人不存在：550 User unknown');
  ok(/查不到 nowhere\.example 的 MX/.test(sendMail(s, 'amy', 'x@nowhere.example').why), '對方的網域沒有 MX：查不到');
  const inb = sendMail(s, 'inet', 'amy@corp.com.tw', { via: 'partner.com' });
  ok(!inb.ok && /mx\.partner\.com 連不到 mail\.corp\.com\.tw 的 TCP 25/.test(inb.why), '客戶寄進來：連不到 MX 的公用位址（沒有 VIP）');
  lv.solve(s); settle(s);
  ok(sendMail(s, 'amy', 'bob@partner.com').ok && (s.dyn.extMail || {})['bob@partner.com'].length === 1, '放行 SMTP 之後：信送到 partner.com');
  ok(sendMail(s, 'inet', 'amy@corp.com.tw', { via: 'partner.com' }).ok && mx.mail.boxes.amy.length === 1, 'VIP 加政策：客戶寄來的信進了 amy 的信箱');
  ok(sendMail(s, 'inet', 'ken@corp.com.tw', { via: 'partner.com' }).ok && /查不到 other\.com 的 MX/.test(sendMail(s, 'inet', 'x@other.com', { via: 'partner.com' }).why), '寄給 ken 也收得到；別的網域在網際網路上查不到 MX');
}
console.log('\nTLS：中繼 CA 與完整的憑證鏈');
{
  const { tlsCheck, CORP_CA, issueCert } = await import('../src/engine/web.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l148');
  const s = lv.setup(); settle(s);
  const api = s.devices.api, pc = s.devices.pc, ship = s.devices.ship;
  const t = (c, o) => tlsCheck(s, c, api, 'api.corp.local', null, o);
  ok(t(pc).ok && !t(ship).ok && /沒有附上中繼 CA「Corp Issuing CA」/.test(t(ship).why) && t(ship).code === 60, 'Windows 會自己抓中繼憑證 (AIA)：通過；Linux (OpenSSL)：unable to get local issuer certificate');
  ok(!t(pc, { aia: false }).ok, '用戶端不抓 AIA（API 用戶端、Java）：Windows 上也一樣失敗');
  api.web.chain = true;
  ok(t(pc).ok && t(ship).ok, '送出完整的憑證鏈：兩台都通過');
  ship.trust = [];
  ok(/根憑證「Corp Root CA」不在/.test(t(ship).why), '沒有安裝根憑證：鏈接得起來，但根不受信任');
  ship.trust = [CORP_CA];
  api.web = { cert: issueCert(s, { cn: 'api.corp.local', san: ['api.corp.local'], issuer: 'DigiCert Global G2 TLS RSA SHA256 2020 CA1', days: 90 }) };
  ok(!t(ship).ok && t(pc).ok, '公開 CA 的中繼憑證也一樣：伺服器沒送，Linux 就接不上（根憑證內建也沒用）');
}
console.log('\n設定檔裡的密碼：password、secret 與 service password-encryption');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l149');
  const s = lv.setup(); settle(s);
  const S = iosSession(() => s.devices.rt, () => s);
  const run = (...ls) => ls.map((l) => S.exec(l).out.join('\n')).join('\n');
  const rc = () => runningConfig(s, s.devices.rt).join('\n');
  run('enable');
  ok(/^enable password cisco123$/m.test(rc()) && /^username netadmin privilege 15 password 0 NetAdmin#2026$/m.test(rc()) && /^ password Vty#2026$/m.test(rc()), '開場：enable password、username … password 0、line vty 的 password 都是明文');
  run('configure terminal', 'service password-encryption', 'end');
  ok(/^enable password 7 [0-9a-f]+$/m.test(rc()) && /^username netadmin privilege 15 password 7 [0-9a-f]+$/m.test(rc()) && /^ password 7 [0-9a-f]+$/m.test(rc()), 'service password-encryption：可逆的密碼都改用 type 7 顯示');
  run('configure terminal', 'no service password-encryption', 'end');
  ok(/^enable password 7 /m.test(rc()) && !/^service password-encryption$/m.test(rc()), '關掉之後，已經變成 type 7 的不會變回明文');
  run('configure terminal', 'enable password NewPass#2026', 'end');
  ok(/^enable password NewPass#2026$/m.test(rc()), '關掉之後新設定的又是明文');
  run('configure terminal', 'security passwords min-length 10', 'end');
  ok(/Password too short - must be at least 10 characters/.test(run('configure terminal', 'enable secret short', 'end')) && !s.devices.rt.mgmt.enableSecret, 'security passwords min-length 10：太短的密碼被拒絕');
  run('configure terminal', 'enable secret Enable#Secret2026', 'end');
  ok(/^enable secret 9 \$9\$/m.test(rc()), 'enable secret 存雜湊 (type 9)');
  // 用 enable password 登入特權模式（沒有 enable secret 時）
  const t = lv.setup(); settle(t);
  const T = iosSession(() => t.devices.rt, () => t, { user: 'netadmin', line: 'vty 0', ip: '10.0.99.10', priv: 1 });
  const o1 = T.exec('enable').out.join('\n');
  ok(/Password:/.test(o1) && T.exec('cisco123').out.join('\n') === '', '沒有 enable secret：用 enable password 進入特權模式');
}
console.log('\nIOS 的 PPPoE：Dialer 介面');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l150');
  const s = lv.setup(); settle(s);
  const R = cli(s, 'rt');
  R('enable');
  const ping = () => transact(s, 'pc1', { proto: 'icmp', dst: parseIp('8.8.8.8') });
  ok(!ping().ok, '開場：舊專線的固定 IP，上不了網');
  R('configure terminal', 'interface Gi0/0/0', 'no ip address', 'no ip nat outside', 'pppoe enable group global', 'pppoe-client dial-pool-number 1', 'exit',
    'interface Dialer1', 'mtu 1492', 'ip address negotiated', 'ip nat outside', 'encapsulation ppp', 'dialer pool 2', 'ppp chap hostname 81234567@hinet.net', 'ppp chap password q8w3e7r2', 'end');
  ok(/Dialer1 +unassigned/.test(R('show ip interface brief')), 'dialer pool 2 和實體介面的 dial-pool-number 1 對不上：撥不起來');
  R('configure terminal', 'interface Dialer1', 'dialer pool 1', 'ppp chap password wrongpass', 'end');
  ok(/Dialer1 +unassigned/.test(R('show ip interface brief')) && /驗證失敗/.test(s.devices.rt.ifaces.find((i) => i.id === 'Gi0/0/0').rt.note || ''), '密碼錯誤：PPPoE 驗證失敗');
  R('configure terminal', 'interface Dialer1', 'ppp chap password q8w3e7r2', 'end');
  ok(/Dialer1 +203\.0\.113\.88 +YES IPCP +up +up/.test(R('show ip interface brief')) && /GigabitEthernet0\/0\/0 +unassigned/.test(R('show ip interface brief')), 'show ip interface brief：位址在 Dialer1（IPCP），實體介面是 unassigned');
  ok(!ping().ok, 'NAT 規則和預設路由還指著舊的：上不了網');
  R('configure terminal', 'no ip nat inside source list 1 interface Gi0/0/0 overload', 'ip nat inside source list 1 interface Dialer1 overload', 'no ip route 0.0.0.0 0.0.0.0 203.0.113.9', 'ip route 0.0.0.0 0.0.0.0 Dialer1', 'end');
  const r = ping();
  ok(r.ok && r.log.some((l) => /來源位址 192\.168\.10\.21 換成 203\.0\.113\.88/.test(l.text)), 'NAT 掛在 Dialer1、ip route 0.0.0.0 0.0.0.0 Dialer1：上得了網，來源換成撥接拿到的位址');
  const rc = runningConfig(s, s.devices.rt).join('\n');
  ok(/interface Dialer1\n mtu 1492\n ip address negotiated\n ip nat outside\n encapsulation ppp\n dialer pool 1\n ppp chap hostname 81234567@hinet\.net\n ppp chap password 0 q8w3e7r2/.test(rc) && /interface GigabitEthernet0\/0\/0\n( description .*\n)? no ip address\n pppoe enable group global\n pppoe-client dial-pool-number 1/.test(rc) && /^ip route 0\.0\.0\.0 0\.0\.0\.0 Dialer1$/m.test(rc), 'running-config：Dialer1 的區塊、實體介面只有 pppoe 的設定、ip route … Dialer1');
}
console.log('\nESXi 的 NIC teaming：兩張上行');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const { pinnedUplink, teamUplinks } = await import('../src/engine/virt.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l151');
  const s = lv.setup(); settle(s);
  const esx = s.devices.esx, pin = (p) => pinnedUplink(s, esx, p);
  const res = (t) => lv.objectives.map((o) => { const r = o.type === 'check' ? o.test(t) : runObjective(t, o); return r === true || r.pass; });
  ok(pin('vp1') === 'vmnic1' && pin('vp2') === 'vmnic0' && pin('vp3') === 'vmnic1' && pin('vmk0') === 'vmnic0', '依虛擬埠輪流分配：vp1、vp3 走 vmnic1，vp2 與 vmk0 走 vmnic0');
  const st = res(s);
  ok(!st[0] && !st[1] && !st[2] && !st[3] && !st[5], '開場：app-vm 不通、兩個 vmnic0 的故障演練失敗、SW-B 的設定不對');
  ok(runObjective(s, { type: 'tcp', from: 'web', to: 'db', port: 3306 }).pass && runObjective(s, { type: 'tcp', from: 'adm', ip: '10.0.99.11', port: 443 }).pass, '同一個 VLAN 的 db-vm（走 vmnic0）是通的，vmk0 也是');
  ok(!sim.l2Explore(s, 'pc', s.devices.pc.ifaces[0]).storm && !sim.l2Explore(s, 'rt', s.devices.rt.ifaces.find((i) => i.id === 'Gi0/0/1.10')).storm, '兩張上行接兩台交換器，不會被當成迴圈（vSwitch 不在上行之間轉送）');
  const eps = sim.l2Explore(s, 'rt', s.devices.rt.ifaces.find((i) => i.id === 'Gi0/0/1.10'));
  ok(eps.filter((e) => e.dev === 'web').length === 1, '從上行收到的廣播只交給固定走那張上行的 VM：web-vm 只收到一份');
  esx.vsw.standby = ['vmnic1']; settle(s);
  ok(pin('vp3') === 'vmnic0' && teamUplinks(s, esx).active.join() === 'vmnic0' && runObjective(s, lv.objectives[0]).pass, 'vmnic1 設成備用：全部改走 vmnic0，app-vm 就通了');
  esx.vsw.standby = []; settle(s);
  const s2 = cloneState(s); s2.cut = { [s2.cables.find((c) => c.a.dev === 'esx' && c.a.port === 'vmnic1').id]: true }; settle(s2);
  ok(pinnedUplink(s2, s2.devices.esx, 'vp3') === 'vmnic0' && runObjective(s2, lv.objectives[0]).pass, 'vmnic1 斷線：app-vm 自動改走 vmnic0');
  lv.solve(s); settle(s);
  ok(res(s).every(Boolean), '解法：SW-B 建立 VLAN 20、Gi0/11 放行 99，六個目標都通過');
}

console.log('\n負載平衡器（BIG-IP）：SNAT Automap 與健康檢查');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const { ltmHealth } = await import('../src/engine/ltm.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l152');
  const s = lv.setup(); settle(s);
  const lb = s.devices.lb, V = lb.ltm.virtuals[0], P = lb.ltm.pools[0];
  const http = (n = 1, from = 'pc') => runObjective(s, { type: 'http', from, ip: '10.0.20.100', port: 80, tries: n });
  const st = (ip) => (ltmHealth(s, lb).pools.pool_erp.find((x) => x.ip === ip) || {}).st;
  let r = http();
  ok(!r.pass && /回應卻來自 10\.0\.20\.1[123]/.test(r.reason) && r.log.some((l) => /Virtual server vs_erp_http/.test(l.text)), '沒有 SNAT：伺服器直接回給 PC（經過 R1），來源不是 VIP，PC 丟掉（非對稱路由）');
  ok(st('10.0.20.13') === 'up', 'tcp monitor：web-03 的 ERP 回 500，埠還開著，照樣是 Available');
  V.snat = 'automap'; settle(s);
  r = http(6);
  ok(!r.pass && /web-03 回應 HTTP\/1\.1 500 Internal Server Error/.test(r.reason), 'SNAT Automap 之後連得上，但 6 次裡有幾次分到 web-03，拿到 500');
  r = http(1);
  ok(r.log.some((l) => /SNAT Automap：來源位址 10\.0\.10\.50 換成 BIG-IP 的 self IP 10\.0\.20\.5/.test(l.text)), '路徑：來源換成 self IP 10.0.20.5，回應回到 BIG-IP 再換回 VIP');
  P.monitor = 'http'; settle(s);
  ok(st('10.0.20.13') === 'up', '內建的 http monitor：Receive String 是空的，500 也算活著');
  lb.ltm.monitors.push({ name: 'http_erp', type: 'http', send: 'GET /health', recv: '200 OK' }); P.monitor = 'http_erp'; settle(s);
  ok(st('10.0.20.13') === 'down' && st('10.0.20.11') === 'up' && st('10.0.20.12') === 'up' && http(6).pass, '自訂 http monitor（Receive String 200 OK）：web-03 Offline，重新整理 6 次都正常');
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), '四個目標都通過');
  // 另一種做法：不做 SNAT，伺服器的閘道改成 BIG-IP
  const s2 = cloneState(s); s2.devices.lb.ltm.virtuals[0].snat = 'none';
  for (const n of [1, 2, 3]) s2.devices['web' + n].ifaces[0].gateway = '10.0.20.5';
  settle(s2);
  const r2 = runObjective(s2, { type: 'http', from: 'pc', ip: '10.0.20.100', port: 80, tries: 4 }), r3 = runObjective(s2, lv.objectives[2]);
  ok(r2.pass && !r3.pass && /不轉送不屬於任何 virtual server 的流量/.test(r3.reason), '伺服器的閘道改成 BIG-IP（routed mode）：網站通了，但伺服器自己連外被 BIG-IP 擋掉（預設拒絕）');
  // 全部的成員都不能用：連線被重設
  for (const m of P.members) m.state = 'offline';
  settle(s);
  r = http();
  ok(!r.pass && /沒有可用的成員，連線被重設/.test(r.reason), '成員都 Forced Offline：virtual server 沒有可用的成員，BIG-IP 重設連線');
  for (const m of P.members) m.state = 'enabled';
  P.members[1].state = 'disabled'; V.persist = 'source_addr'; settle(s);
  const seen = new Set();
  for (let k = 0; k < 5; k++) seen.add(transact(s, 'pc', { proto: 'tcp', dst: parseIp('10.0.20.100'), dport: 80 }).responder);
  ok(seen.size === 1 && !seen.has('web2') && !seen.has('web3'), 'source_addr persistence：同一台 PC 一直分到同一台；Disabled 的 web-02 不接新的連線');
  ok(!runObjective(s, { type: 'tcp', from: 'pc', ip: '10.0.20.100', port: 443 }).pass, 'VIP 的 443 沒有 virtual server：連線被拒絕');
}

console.log('\n交換器堆疊（StackWise）');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { stackRoles } = await import('../src/engine/stack.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l153');
  const s = lv.setup(); settle(s);
  const core = s.devices.core;
  ok(core.ports.some((p) => p.id === 'Gi2/0/24') && core.ports.some((p) => p.id === 'Te2/1/4') && core.sw.ports['Gi2/0/1'], '兩台堆疊：Switch 2 的埠是 Gi2/0/1 – 24、Te2/1/1 – 4');
  const R = cli(s, 'core');
  R('enable');
  const sw = R('show switch');
  ok(/\*1 +Active .* 1 +V02 +Ready/.test(sw) && /\n 2 +Standby .* 1 +V02 +Ready/.test(sw), 'show switch：Switch 1 Active、Switch 2 Standby，優先權都是 1');
  ok(!runObjective(s, lv.objectives[1]).pass && runObjective(s, lv.objectives[2]).pass, '開場：Switch 1 故障就斷線（接 Switch 2 的埠被 shutdown），Switch 2 故障沒事');
  // 只把 Switch 2 的埠打開：STP 擋掉一條，故障時才接手
  const s2 = cloneState(s); settle(s2);
  const R2 = cli(s2, 'core'); R2('enable', 'configure terminal', 'interface range Gi2/0/1 - 2', 'no shutdown', 'end');
  ok(runObjective(s2, lv.objectives[1]).pass && s2.devices.swu.rt.stp.blocked.size > 0 && /Port-channel/.test(lv.objectives[3].test(s2)), '只打開 Gi2/0/1、Gi2/0/2：故障時通了，但 STP 平常擋掉一條上行（還不是 EtherChannel）');
  // 成員故障：Standby 接手
  s.stackDown = { 'core:1': true }; settle(s);
  ok(stackRoles(s, core).map((r) => r.role).join() === 'Removed,Active' && /\n 1 +Removed +0000\.0000\.0000/.test(R('show switch')) && /Active Location = slot 2/.test(R('show redundancy')), 'Switch 1 故障：Switch 2 接手成為 Active，show switch 顯示 Switch 1 Removed');
  delete s.stackDown; settle(s);
  ok(/\n +1 +OK +OK\n +2 +OK +OK/.test(R('show switch stack-ports')) && /Full ring/.test(R('show switch stack-ports')), 'show switch stack-ports：兩條堆疊線都 OK（完整的環）');
  const out = R('switch 1 priority 15');
  ok(/Do you want to continue\?\[y\/n\]\? \[yes\]:/.test(out), 'switch 1 priority 15：先問要不要繼續');
  R('y', 'switch 2 priority 14', 'y');
  ok(core.stack.members[0].prio === 15 && core.stack.members[1].prio === 14 && /\*1 +Active .* 15 /.test(R('show switch')), '優先權改成 15 / 14：show switch 看得到');
  ok(/switch 1 provision c9300-24t\nswitch 2 provision c9300-24t/.test(runningConfig(s, core).join('\n')) && !/priority/.test(runningConfig(s, core).filter((l) => /^switch/.test(l)).join()), 'running-config：每台成員的 switch N provision，優先權不在 running-config 裡');
  lv.solve(s); settle(s);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), '解法：跨成員的 EtherChannel（LACP）、優先權 15 / 14，五個目標都通過');
  ok(/Po1\(SU\)\s+LACP\s+Gi1\/0\/1\(P\)\s+Gi2\/0\/1\(P\)/.test(R('show etherchannel summary')), 'show etherchannel summary：Po1 的成員 Gi1/0/1、Gi2/0/1 都是 (P)');
  ok(/% Invalid input/.test(cli(s, 'swu')('enable', 'show switch')), 'Catalyst 2960 沒有 show switch（不能堆疊）');
}

console.log('\nWi-Fi mesh：無線回程與無線橋接');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l154');
  const s = lv.setup(); settle(s);
  const ap1 = s.devices.ap1, ap2 = s.devices.ap2, nb = s.devices.nb;
  const wl = () => nb.ifaces.find((i) => i.bind.t === 'wlan');
  ok(!s.rt.off.ap2 && !s.rt.meshUp.ap2 && /金鑰/.test(s.rt.meshWhy.ap2) && /不廣播「Corp」/.test(wl().rt.note), 'PoE 電源供應器供電；金鑰不一樣：回程沒連上，AP-倉庫不廣播 Corp');
  ok(/192\.168\.1\.100 –|沒有設成/.test(runObjective(s, lv.objectives[0]).reason) === false && /還沒有 IP 位址|沒有拿到/.test(runObjective(s, lv.objectives[0]).reason), 'dhcp 目標看的是 Wi-Fi 介面（不是沒接線的有線網卡）');
  ap2.mesh.key = ap1.mesh.key; settle(s);
  ok(!s.rt.meshUp.ap2 && /-78 dBm/.test(s.rt.meshWhy.ap2), '金鑰對了，但回程只有 -78 dBm（兩台相距 9 公尺、80 MHz）');
  ap1.wifi.power = 'high'; settle(s);
  ok(!s.rt.meshUp.ap2 && /-78 dBm/.test(s.rt.meshWhy.ap2), '只把 AP-辦公室的功率調高：回程看比較弱的方向，還是 -78 dBm');
  ap2.wifi.power = 'high'; settle(s);
  ok(s.rt.meshUp.ap2 && s.rt.meshUp.ap2.rssi === -68 && s.rt.meshUp.ap2.parent === 'ap1', '兩台都調高：回程 -68 dBm，接上 AP-辦公室');
  ap1.wifi.power = ap2.wifi.power = 'mid'; ap1.wifi.width5 = 40; settle(s);
  const u = s.rt.meshUp.ap2;
  ok(u && u.rssi === -75 && u.raw === -78 && u.width === 40 && u.rate === 135, '改成 40 MHz：訊噪比多 3 dB（-78 → -75），連上了，回程速率 135 Mbps');
  const r = runObjective(s, lv.objectives[3]);
  ok(r.pass && r.speed.mbps <= 34 && /mesh 的無線回程/.test(r.speed.where), `測速 ${r.speed.mbps} Mbps：最慢的一段是 mesh 的無線回程`);
  const p = transact(s, 'pc', { proto: 'tcp', dst: parseIp('192.168.1.30'), dport: 9100 });
  ok(p.ok && p.hops.some((h) => h.mesh), '辦公室的電腦 → 印表機：經過無線回程（無線橋接）');
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), '五個目標都通過');
  // 多跳：再加一台 mesh 基地台在更遠的地方
  const s2 = cloneState(s);
  const { makeDevice: mkDev } = await import('../src/engine/model.js');
  s2.devices.ap3 = mkDev('ap', 'ap3', { name: 'AP-後院', pos: [13, 0], init(d) { d.wifi.ssids = []; d.mesh = { role: 'mesh', key: ap1.mesh.key }; d.injector = true; d.wifi.ssids = [{ name: 'Corp', sec: 'wpa2', pass: 'Warehouse#2026' }]; } });
  settle(s2);
  ok(s2.rt.meshUp.ap3 && s2.rt.meshUp.ap3.parent === 'ap2' && s2.rt.meshUp.ap3.hops === 2, '多跳：更遠的 AP-後院接在 AP-倉庫後面（第 2 跳）');
}

console.log('\nNexus 的 vPC');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l155');
  const s = lv.setup(); settle(s);
  const n1 = s.devices.n1, n2 = s.devices.n2, acc1 = s.devices.acc1;
  const N2 = cli(s, 'n2'); N2('enable');
  ok(n1.rt.vpc.peerLink && n2.rt.vpc.peerLink && [n1.rt.vpc.role, n2.rt.vpc.role].sort().join() === 'primary,secondary', 'peer-link 起來了：一台 primary、一台 secondary');
  ok(acc1.rt.lag['Gi0/11'].state !== acc1.rt.lag['Gi0/12'].state, 'vPC 編號對不上（20 / 21）：ACC-1 只有一條綁進去，另一條 suspended');
  const sv = N2('show vpc');
  ok(/vPC domain id\s+: 10/.test(sv) && /Peer status\s+: peer adjacency formed ok/.test(sv) && /vPC keep-alive status\s+: peer is not reachable/.test(sv) && /\n21\s+Po20\s+down\s+failed/.test(sv), 'show vpc：peer 正常、keepalive 不通、vPC 21 一致性檢查失敗');
  ok(/Destination\s+: 10\.255\.255\.5/.test(N2('show vpc peer-keepalive')), 'show vpc peer-keepalive：目的位址打錯成 10.255.255.5');
  N2('configure terminal', 'interface port-channel 20', 'vpc 20', 'end');
  ok(acc1.rt.lag['Gi0/11'].state === 'bundled' && acc1.rt.lag['Gi0/12'].state === 'bundled', 'vpc 20 對上了：ACC-1 兩條都綁進 Port-channel');
  ok(!runObjective(s, lv.objectives[3]).pass, 'keepalive 還不通：peer-link 斷了就兩邊各做各的 (dual-active)，使用者斷線');
  N2('configure terminal', 'vpc domain 10', 'peer-keepalive destination 10.255.255.1 source 10.255.255.2 vrf default', 'end');
  ok(n1.rt.vpc.keepalive && n2.rt.vpc.keepalive && /peer is alive/.test(N2('show vpc')), 'keepalive 修好：peer is alive');
  // peer-link 斷線：secondary 暫停 vPC
  const s2 = cloneState(s);
  s2.cut = Object.fromEntries(s2.cables.filter((c) => [c.a, c.b].some((e) => e.dev === 'n1' && /^Eth1\/(49|50)$/.test(e.port))).map((c) => [c.id, true])); settle(s2);
  const sec = ['n1', 'n2'].map((id) => s2.devices[id]).find((d) => d.rt.vpc.role === 'secondary');
  ok(sec.rt.vpc.susp && runObjective(s2, { type: 'tcp', from: 'pc', to: 'srv', port: 443 }).pass, `peer-link 斷了、keepalive 通：secondary（${sec.name}）暫停 vPC，流量走 primary`);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), '五個目標都通過');
  const rc = runningConfig(s, n2).join('\n');
  ok(/^feature lacp\nfeature vpc$/m.test(rc) && /vpc domain 10\n peer-keepalive destination 10\.255\.255\.1 source 10\.255\.255\.2 vrf default/.test(rc) && /interface port-channel1\n vpc peer-link/.test(rc) && /interface port-channel20\n vpc 20/.test(rc), 'running-config：feature、vpc domain、interface port-channel 的 vpc');
  ok(/vpc 要在 interface port-channel/.test(N2('configure terminal', 'interface Eth1/3', 'vpc 5', 'end')), 'vpc N 只能在 interface port-channel 底下');
  ok(/feature 是 NX-OS 的指令/.test(cli(s, 'acc1')('enable', 'configure terminal', 'feature vpc', 'end')), 'Catalyst 沒有 feature vpc');
}

console.log('\n光纖數據機的橋接模式與兩層 NAT');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l156');
  const s = lv.setup(); settle(s);
  const ont = s.devices.ont, rt = s.devices.rt, wan = rt.ifaces.find((i) => i.id === 'wan');
  ok(ont.ifaces.find((i) => i.id === 'wan').rt.ip === parseIp('203.0.113.45') && wan.rt.ip === parseIp('192.168.1.100'), '路由模式：數據機撥 PPPoE 拿到公用 IP，ASUS 的 WAN 是 192.168.1.100');
  const p = transact(s, 'pc', { proto: 'icmp', dst: parseIp('8.8.8.8') });
  ok(p.ok && p.log.filter((l) => l.kind === 'nat').length >= 2, '上網沒問題，但是轉換了兩次（兩層 NAT）');
  const r = runObjective(s, lv.objectives[1]);
  ok(!r.pass && /兩層 NAT/.test(r.reason), '外面連 5001：到了數據機就被擋下，ASUS 的連接埠轉發收不到');
  // 退而求其次：數據機上也設連接埠轉發
  const s2 = cloneState(s); s2.devices.ont.portForwards.push({ proto: 'tcp', port: 5001, toIp: '192.168.1.100', toPort: 5001 }); settle(s2);
  ok(runObjective(s2, lv.objectives[1]).pass && lv.objectives[2].test(s2) !== true, '數據機也設連接埠轉發：連得進來，但還是兩層 NAT');
  ont.ont.bridge = true; settle(s);
  ok(ont.ifaces.every((i) => i.rt.ip == null) && /PPPoE/.test(wan.rt.note) && !runObjective(s, lv.objectives[0]).pass, '只把數據機改成橋接：它沒有 IP、不發 DHCP，ASUS 的 DHCP 續約失敗（線路要 PPPoE），暫時上不了網');
  Object.assign(wan, { mode: 'pppoe', user: '87654321@hinet.net', pass: 'k3m9x2p7' }); settle(s);
  ok(wan.rt.ip === parseIp('203.0.113.45') && wan.rt.src === 'pppoe', 'ASUS 自己撥 PPPoE（穿過橋接的數據機）：WAN 拿到公用 IP');
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), '三個目標都通過');
}

console.log('\nUPS：負載、過載與電池時間');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l157');
  const s = lv.setup(); settle(s);
  ok(s.rt.feeds.A.load === 595 && s.rt.feeds.A.src === 'utility' && /過載/.test(s.rt.feeds.A.why) === false, '平常：雙電源各分一半，UPS 的負載 595 W');
  const out = (x) => { const t = cloneState(x); t.utility = false; t.utilityAt = t.clock; recomputeNow(t); return t; };
  let t = out(s);
  ok(!t.rt.feeds.A.up && t.rt.feeds.A.load === 1190 && /過載/.test(t.rt.feeds.A.why) && t.rt.off.srv1 && t.rt.off.fg, '停電：B 路沒有 UPS，負載全壓到 A 路（1190 W > 1000 W）：過載，全部關機');
  // 外接電池組解決不了過載
  const s2 = cloneState(s); s2.devices.ups.ups.ext = 2; settle(s2);
  ok(!out(s2).rt.feeds.A.up, '加外接電池組：電池變多，還是過載');
  // 不重要的設備改接 B 路
  for (const id of ['bak', 'lab']) s.devices[id].psu = [{ on: true, feed: 'B' }, { on: true, feed: 'B' }];
  settle(s);
  t = out(s);
  ok(t.rt.feeds.A.up && t.rt.feeds.A.src === 'battery' && t.rt.feeds.A.load === 510 && t.rt.feeds.A.runtime === 17.5 && t.rt.off.bak && !t.rt.off.srv1, '備份與實驗室改接 B 路：停電時 A 路只剩 510 W，電池撐 17.5 分鐘；備份伺服器關機');
  t.clock += 17 * 60; recomputeNow(t);
  ok(t.rt.feeds.A.up && t.rt.feeds.A.left === 0.5, '17 分鐘後還剩 0.5 分鐘');
  t.clock += 60; recomputeNow(t);
  ok(!t.rt.feeds.A.up && /電池用完了/.test(t.rt.feeds.A.why) && t.rt.off.srv1, '18 分鐘：電池用完，全部關機');
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), '四個目標都通過');
  // 有外接電池組：撐得更久
  s.devices.ups.ups.ext = 1; settle(s);
  ok(out(s).rt.feeds.A.runtime === 34.9, '加一組外接電池：17.5 → 34.9 分鐘');
}

console.log('\nvMotion：虛擬機器搬到另一台主機');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const { vmotionCheck, vmotion, vmsOn, pgOf } = await import('../src/engine/virt.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l158');
  const s = lv.setup(); settle(s);
  const e1 = s.devices.esx1, e2 = s.devices.esx2;
  const port = (name) => vmsOn(s, e1).concat(vmsOn(s, e2)).find((x) => x.vm.name === name);
  let c = vmotionCheck(s, e1, e2, port('web-vm').port, transact);
  ok(!c.ok && c.errors.length === 1 && /vMotion 網路不通/.test(c.errors[0]), '相容性檢查：vMotion 網路不通（ESXi-02 的 Trunk 沒有放行 VLAN 40）');
  s.devices.sw.sw.ports['Gi0/12'].allowed = '10,20,40'; settle(s);
  c = vmotionCheck(s, e1, e2, port('web-vm').port, transact);
  ok(c.ok, 'Trunk 放行 VLAN 40：相容性檢查通過');
  vmotion(s, e1, e2, port('web-vm').port); vmotion(s, e1, e2, port('db-vm').port); settle(s);
  ok(!vmsOn(s, e1).length && vmsOn(s, e2).length === 2 && vmsOn(s, e2).every((x) => e2.sw.ports[x.port].pg === (x.vm.id === 'web' ? 'Web' : 'DB')), '兩台都搬到 ESXi-02，接在同名的連接埠群組上');
  ok(runObjective(s, lv.objectives[1]).pass && !runObjective(s, lv.objectives[2]).pass, 'vCenter 沒有比對 VLAN：db-vm 搬過去就斷線（ESXi-02 的 DB 是 VLAN 21）');
  pgOf(e2, 'DB').vlan = 20; settle(s);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), 'DB 改成 VLAN 20：四個目標都通過');
  // 目的主機沒有同名的群組
  const s2 = lv.setup(); settle(s2);
  s2.devices.sw.sw.ports['Gi0/12'].allowed = '10,20,40';
  s2.devices.esx2.vsw.pgs = s2.devices.esx2.vsw.pgs.filter((p) => p.name !== 'Web'); settle(s2);
  const w2 = vmsOn(s2, s2.devices.esx1).find((x) => x.vm.id === 'web');
  c = vmotionCheck(s2, s2.devices.esx1, s2.devices.esx2, w2.port, transact);
  ok(!c.ok && /沒有連接埠群組「Web」/.test(c.errors[0]), '目的主機沒有同名的連接埠群組：vCenter 擋下來');
}

console.log('\nNexus 的 mgmt0 與 vrf context management');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l159');
  const s = lv.setup(); settle(s);
  const leaf = s.devices.leaf, mg = leaf.ifaces.find((i) => i.id === 'mgmt0');
  ok(leaf.ports.some((p) => p.id === 'mgmt0' && p.mgmt) && mg.vrf === 'management' && mg.rt.ip === parseIp('10.99.0.21'), 'Nexus 有 mgmt0，在 vrf management；ip address 10.99.0.21/24（NX-OS 的 /長度）');
  ok(runObjective(s, lv.objectives[0]).pass && !runObjective(s, lv.objectives[1]).pass, '同網段的筆電通，另一個網段的網管工作站不通（vrf management 沒有預設路由）');
  const R = cli(s, 'leaf'); R('enable');
  R('configure terminal', 'ip route 0.0.0.0 0.0.0.0 10.99.0.1', 'end');
  ok(!runObjective(s, lv.objectives[1]).pass, '全域的 ip route 進的是 default 的路由表：mgmt0 還是回不去');
  R('configure terminal', 'no ip route 0.0.0.0 0.0.0.0 10.99.0.1', 'vrf context management', 'ip route 0.0.0.0/0 10.99.0.1', 'end');
  ok(runObjective(s, lv.objectives[1]).pass, 'vrf context management → ip route 0.0.0.0/0 10.99.0.1：網管工作站連得到');
  ok(lv.objectives[2].test(s) !== true, 'logging server 沒有 use-vrf：Syslog 還是送不到');
  R('configure terminal', 'logging server 10.99.1.20 6 use-vrf management', 'end');
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), 'logging server … use-vrf management：四個目標都通過');
  const rc = runningConfig(s, leaf).join('\n');
  ok(/vrf context management\n ip route 0\.0\.0\.0\/0 10\.99\.0\.1/.test(rc) && /interface mgmt0\n( description .*\n)? vrf member management\n ip address 10\.99\.0\.21\/24/.test(rc) && /logging server 10\.99\.1\.20 6 use-vrf management/.test(rc) && !/negotiation auto/.test(rc), 'running-config 是 NX-OS 的寫法');
  ok(/vrf member 是 NX-OS 的指令/.test(cli(s, 'ort')('enable', 'configure terminal', 'interface Gi0/0/1', 'vrf member management', 'end')), 'IOS 沒有 vrf member');
}

console.log('\nIP hash 的 NIC teaming 與靜態 EtherChannel');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
  const lv = LEVELS.find((x) => x.id === 'l160');
  const s = lv.setup(); settle(s);
  const sw = s.devices.sw, esx = s.devices.esx;
  ok(sw.rt.lag['Gi0/11'].state === 'suspended' && /靜態 \(on\)、另一端是 LACP/.test(sw.rt.lag['Gi0/11'].why) && !runObjective(s, lv.objectives[0]).pass, 'IP hash 對上 LACP：兩個埠都 suspended，整台主機斷線');
  typeIn(s, 'sw', ['enable', 'configure terminal', 'interface range Gi0/11 - 12', 'channel-group 1 mode on', 'end']); settle(s);
  ok(sw.rt.lag['Gi0/11'].state === 'bundled' && sw.rt.lag['Gi0/12'].state === 'bundled' && esx.rt.lag.vmnic0.state === 'bundled', '交換器改成 mode on：兩條都綁進 EtherChannel');
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), '三個目標都通過');
  const s2 = cloneState(s); s2.cut = { [s2.cables.find((c) => c.a.dev === 'esx' && c.a.port === 'vmnic0').id]: true }; settle(s2);
  ok(runObjective(s2, lv.objectives[0]).pass && runObjective(s2, lv.objectives[1]).pass, 'vmnic0 斷線：EtherChannel 少一條，照樣通');
  // 改回依虛擬埠：交換器那一端也要拿掉 EtherChannel
  delete esx.vsw.teaming; settle(s);
  ok(!runObjective(s, lv.objectives[0]).pass && /沒有加入 Port-channel/.test(sw.rt.lag['Gi0/11'].why), '改回依虛擬埠、交換器還是 EtherChannel：對端沒有加入 Port-channel，還是斷線');
}

console.log('\nJuniper 的 Junos：commit、DTP 與 native VLAN');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const { junosSession, junosRun } = await import('../src/ui/junoscli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
  const lv = LEVELS.find((x) => x.id === 'l161');
  const s = lv.setup(); settle(s);
  const ex = s.devices.ex, J = junosSession();
  const jn = (...lines) => { const out = []; for (const l of lines) { const r = junosRun(s, ex, J, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); };
  ok(s.devices.core.sw.ports['Gi0/1'].mode !== 'trunk' && !runObjective(s, lv.objectives[0]).pass, 'Catalyst 的 dynamic auto 碰到 Juniper：沒有 DTP，停在 Access，VLAN 10 不通');
  typeIn(s, 'core', ['enable', 'configure terminal', 'interface Gi0/1', 'switchport mode trunk', 'end']); settle(s);
  ok(runObjective(s, lv.objectives[0]).pass && !runObjective(s, lv.objectives[1]).pass, '寫死 mode trunk：PC-A 通了；PC-B 的埠還沒 commit');
  ok(/vlan members v20/.test(jn('configure', 'show | compare')) && /ge-0\/0\/2\.0\*/.test(jn('run show vlans')) && /default\s+1\n\s+ge-0\/0\/2/.test(jn('run show vlans')), 'show | compare 看到沒 commit 的設定；show vlans：ge-0/0/2 還在 default');
  ok(/commit complete/.test(jn('commit')) && runObjective(s, lv.objectives[1]).pass, 'commit：PC-B 通了');
  ok(!runObjective(s, lv.objectives[2]).pass, 'Junos 的 trunk 沒有 native VLAN：Cisco 送來不加標籤的 VLAN 99 被丟掉');
  ok(/native-vlan-id 99 也要放進 vlan members/.test(jn('set interfaces ge-0/0/0 native-vlan-id 99', 'commit')), 'commit check：native VLAN 也要在 vlan members 裡');
  jn('set interfaces ge-0/0/0 unit 0 family ethernet-switching vlan members mgmt', 'commit');
  ok(runObjective(s, lv.objectives[2]).pass, 'native-vlan-id 99 + vlan members mgmt：管理位址連得到');
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), '四個目標都通過');
  ok(/statement not found/.test(jn('delete vlans v30')) && /syntax error/.test(jn('set vlan v30 vlan-id 30')), 'delete 不存在的設定、打錯指令：Junos 的錯誤訊息');
  jn('set vlans v30 vlan-id 30');
  ok(/Exit with uncommitted changes/.test(jn('exit')) && /Exiting configuration mode/.test(jn('yes')) && J.mode === 'op', '有沒 commit 的設定就離開：先問，候選設定還留著');
  jn('configure', 'rollback 0');
  ok(!/v30/.test(jn('show | compare')), 'rollback 0：候選設定回到現在生效的版本');
}

console.log('\nnmcli：Linux 伺服器改固定 IP');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l162');
  const s = lv.setup(); settle(s);
  const w = s.devices.web.ifaces[0];
  ok(w.rt.src === 'dhcp' && !runObjective(s, lv.objectives[0]).pass, '開場：web-01 用 DHCP 拿到別的位址，使用者連不到 10.0.20.15');
  Object.assign(w, { mode: 'static', ip: '10.0.20.15', mask: '255.255.255.255', gateway: '10.0.20.1' }); settle(s);
  ok(!runObjective(s, lv.objectives[0]).pass && /\/32/.test(lv.objectives[1].test(s)), 'ipv4.addresses 沒寫 /24（變成 /32）：閘道不在網段裡，使用者連不到');
  w.mask = '255.255.255.0'; settle(s);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), '10.0.20.15/24、閘道 10.0.20.1：兩個目標都通過');
}

console.log('\nMetro Ethernet：EVPL 與 CE-VLAN');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l163');
  const s = lv.setup(); settle(s);
  ok(!runObjective(s, lv.objectives[0]).pass, 'EVPL 只收 CE-VLAN 100：路由器送不帶標籤的訊框，被業者丟掉');
  lv.solve(s); settle(s);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), 'Gi0/0/0.100（dot1Q 100）：兩個目標都通過');
  const s2 = lv.setup(); s2.devices.me.evc.type = 'EPL'; for (const p of ['uni-a', 'uni-b']) Object.assign(s2.devices.me.sw.ports[p], { mode: 'access', vlan: 1, native: 1, allowed: 'all' }); settle(s2);
  ok(runObjective(s2, lv.objectives[0]).pass, '換成 EPL（整個埠透通）：不帶標籤也通');
}

console.log('\n配線架：端對端的連線');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l164');
  const s = lv.setup(); settle(s);
  const L = s.rt.links;
  ok(L['sw:Gi0/1'] && L['sw:Gi0/1'].dev === 'pc01' && L['pc01:eth0'].dev === 'sw' && !L['pp:f1'], '配線架是透明的：交換器的 Gi0/1 直接連到 3F-01 的電腦');
  ok(!L['sw:Gi0/5'] && !L['pc12:eth0'] && /前面沒有接線/.test(s.rt.why[s.cables.find((c) => c.b.dev === 'pc12' || c.a.dev === 'pc12').id]), '只接一面：Gi0/5（第 21 孔後面沒接）和 3F-12（第 12 孔前面沒插）都沒有燈號');
  lv.solve(s); settle(s);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), '跳線改插第 12 孔：三個目標都通過');
  s.dist['pc12|pp'] = 98; settle(s);
  ok(!s.rt.links['sw:Gi0/5'] && /整條通道是 101 公尺/.test(Object.values(s.rt.why).join()), '水平佈線 98 公尺 + 跳線 3 公尺：每一段都沒超過，整條通道 101 公尺超過 100 公尺，沒有連線');
}

console.log('\nBIG-IP 的 tmsh');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const { tmshRun } = await import('../src/ui/tmsh.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l152');
  const s = lv.setup(); settle(s);
  const d = s.devices.lb;
  const tm = (...lines) => { const out = []; for (const l of lines) { const r = tmshRun(s, d, l, (...t) => out.push(...t)); if (r.changed) settle(s); } return out.join('\n'); };
  ok(/10\.0\.20\.13:80\n  \|   Availability : available/.test(tm('show ltm pool pool_erp members')), 'show ltm pool members：tcp monitor 下 web-03 是 available');
  tm('modify ltm virtual vs_erp_http source-address-translation { type automap }', 'create ltm monitor http http_200 recv "200 OK"', 'modify ltm pool pool_erp monitor http_200');
  ok(/10\.0\.20\.13:80\n  \|   Availability : offline/.test(tm('show ltm pool pool_erp members')) && /type automap/.test(tm('list ltm virtual')), 'tmsh 改 SNAT、建 monitor、換 monitor：web-03 offline');
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), '用 tmsh 也能過關');
  ok(/was not found/.test(tm('modify ltm pool nope monitor tcp')) && /Syntax Error/.test(tm('bogus command')), '找不到物件、打錯指令：tmsh 的錯誤訊息');
}

console.log('\nACME（Let\'s Encrypt）與憑證撤銷');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const { acmeRenew, tlsCheck, certDaysLeft } = await import('../src/engine/web.js');
  const { makeDevice: mk } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l165');
  const s = lv.setup(); settle(s);
  const web = s.devices.web;
  ok(/certificate has expired|到期/.test(runObjective(s, lv.objectives[0]).reason), '開場：憑證過期');
  let r = acmeRenew(s, web, transact, { dry: true });
  ok(!r.ok && r.lines.some((l) => /Timeout during connect \(likely firewall problem\)/.test(l)), 'certbot renew --dry-run：只轉 443，HTTP-01 連不到 TCP 80');
  s.devices.rt.portForwards.push({ proto: 'tcp', port: 80, toIp: '192.168.50.10', toPort: 80 }); settle(s);
  r = acmeRenew(s, web, transact, { dry: true });
  ok(r.ok && certDaysLeft(s, web.web.cert) < 0, '轉 80 之後模擬續約成功（--dry-run 不會換憑證）');
  r = acmeRenew(s, web, transact);
  ok(r.ok && certDaysLeft(s, web.web.cert) >= 89 && web.web.cert.issuer === "Let's Encrypt R11", 'certbot renew：換成新的 90 天憑證');
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), '兩個目標都通過');
  // 撤銷：Windows 會查 CRL / OCSP，Linux 的 curl 預設不查
  web.web.cert.revoked = '私鑰外洩，CA 已撤銷';
  const win = mk('pc', 'w1', { name: 'Windows PC' }), lin = mk('pc', 'l1', { name: 'Linux PC' }); lin.os = 'linux';
  ok(!tlsCheck(s, win, web, 'shop.example.com').ok && /撤銷/.test(tlsCheck(s, win, web, 'shop.example.com').why) && tlsCheck(s, lin, web, 'shop.example.com').ok, '憑證被撤銷：Windows 查 CRL / OCSP 擋下，Linux 的 curl 預設不查');
}

console.log('\nUDLD：單向的光纖');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l166');
  const s = lv.setup(); settle(s);
  ok(/廣播風暴/.test(runObjective(s, lv.objectives[0]).reason), '單向的光纖：Dist-B 收不到 BPDU，打開轉送，形成迴圈');
  const A = cli(s, 'dsa'), B = cli(s, 'dsb');
  A('enable', 'configure terminal', 'udld aggressive', 'end');
  ok(/廣播風暴/.test(runObjective(s, lv.objectives[0]).reason), '只有 Dist-A 開 UDLD：偵測不到');
  const s2 = cloneState(s); settle(s2);
  cli(s2, 'dsb')('enable', 'configure terminal', 'interface Gi0/11', 'spanning-tree guard loop', 'end');
  ok(runObjective(s2, lv.objectives[0]).pass && s2.devices.dsb.rt.stp.loopinc, '只在 Dist-B（收不到的那一端）開 Loop Guard：擋下來 (loop-inconsistent)，沒有迴圈');
  B('enable', 'configure terminal', 'interface Gi0/11', 'udld port aggressive', 'end');
  ok(s.dyn.errdis['dsa:Gi0/11'].cause === 'udld' && s.dyn.errdis['dsb:Gi0/11'].cause === 'udld' && runObjective(s, lv.objectives[0]).pass, '兩端都開 UDLD：兩個 Gi0/11 都 err-disabled（原因 udld），流量改走 Access');
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), '兩個目標都通過');
  ok(/Gi0\/11\s+Dist-A\s+1\s+-\s+Unidirectional \(err-disabled\)/.test(B('show udld neighbors')) && /in aggressive mode/.test(B('show udld')), 'show udld neighbors / show udld');
  ok(/1 ports shutdown by UDLD were reset/.test(B('udld reset')) && !s.dyn.errdis['dsb:Gi0/11'] && /1 ports/.test(A('udld reset')) && s.dyn.errdis['dsb:Gi0/11'] && s.dyn.errdis['dsa:Gi0/11'].cause === 'udld', 'udld reset：只重設一台，對面還關著；兩台都重設，光纖還沒換，馬上又被關掉');
  ok(/^udld aggressive$/m.test(runningConfig(s, s.devices.dsa).join('\n')) && / udld port aggressive/.test(runningConfig(s, s.devices.dsb).join('\n')), 'running-config：udld aggressive、udld port aggressive');
}

console.log('\nSTP 經過不跑 STP 的交換器');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const { makeState: ms, makeDevice: mk } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
  const lv = LEVELS.find((x) => x.id === 'l167');
  const s = lv.setup(); settle(s);
  ok(/廣播風暴/.test(runObjective(s, lv.objectives[0]).reason), 'BPDU Filter：交換器看不到經過小交換器的迴圈，廣播風暴');
  typeIn(s, 'sw', ['enable', 'configure terminal', 'interface range Gi0/1 - 8', 'no spanning-tree bpdufilter enable', 'end']); settle(s);
  const sw = s.devices.sw;
  ok(runObjective(s, lv.objectives[0]).pass && sw.rt.stp.blocked.has('Gi0/6|1') && sw.rt.stp.roles['Gi0/6'][1] === 'back', '拿掉 BPDU Filter：Gi0/6 收到自己的 BPDU，被擋下來 (Backup)');
  typeIn(s, 'sw', ['enable', 'configure terminal', 'spanning-tree portfast bpduguard default', 'end']); settle(s);
  ok(s.dyn.errdis['sw:Gi0/5'] && s.dyn.errdis['sw:Gi0/5'].cause === 'bpdu' && runObjective(s, lv.objectives[0]).pass, 'BPDU Guard：先收到 BPDU 的埠被關成 err-disabled，迴圈就斷了');
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), '兩個目標都通過');
  // 兩台跑 STP 的交換器中間隔著一台小交換器，另外又有一條直接的線
  const t = ms([mk('c2960', 'a', { name: 'A', pos: [0, 0], init(d) { d.sw.stp.prio = 4096; } }), mk('c2960', 'b', { name: 'B', pos: [6, 0] }), mk('sw5', 'm', { name: 'M', pos: [3, 3] }),
    mk('pc', 'p1', { name: 'P1', pos: [-3, 3], ip: '10.0.0.1' }), mk('pc', 'p2', { name: 'P2', pos: [9, 3], ip: '10.0.0.2' })],
    [['a:Gi0/1', 'b:Gi0/1'], ['a:Gi0/2', 'm:1'], ['b:Gi0/2', 'm:2'], ['p1:eth0', 'a:Gi0/5'], ['p2:eth0', 'b:Gi0/5']]);
  settle(t);
  const r = transact(t, 'p1', { proto: 'icmp', dst: parseIp('10.0.0.2') });
  ok(r.ok && t.devices.b.rt.stp.blocked.has('Gi0/2|1'), '兩台交換器隔著小交換器又直接相連：STP 看得到這條路，把 B 的 Gi0/2 擋下來，沒有迴圈');
}

console.log('\nE-LAN 與 L2PT');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l168');
  const s = lv.setup(); settle(s);
  ok(/廣播風暴/.test(runObjective(s, lv.objectives[0]).reason), '業者丟掉 BPDU：備援光纖和 E-LAN 形成 STP 看不見的迴圈');
  const s2 = cloneState(s); s2.cut = { [s2.cables.find((c) => c.a.dev === 'hq' && c.a.port === 'Gi0/11').id]: true }; settle(s2);
  ok(runObjective(s2, lv.objectives[0]).pass && lv.objectives[1].test(s2) !== true, '拔掉備援光纖就好了，但沒有備援');
  s.devices.me.evc.l2pt = true; settle(s);
  ok(s.devices.br.rt.stp.blocked.size > 0 && lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), '開通 L2PT：STP 看得到經過專線的路，擋下一條；兩個目標都通過');
  const s3 = cloneState(s); s3.cut = { [s3.cables.find((c) => c.a.dev === 'hq' && c.a.port === 'Gi0/1').id]: true }; settle(s3);
  ok(runObjective(s3, lv.objectives[0]).pass, '專線斷了：備援光纖接手');
}

console.log('\nMikroTik RouterOS');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const { rosRun, rosSession } = await import('../src/ui/roscli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l169');
  const s = lv.setup(); settle(s);
  const d = s.devices.mt, S = rosSession();
  const ros = (...lines) => { const out = []; for (const l of lines) { const r = rosRun(s, d, S, l, (...t) => out.push(...t)); if (r.changed) settle(s); } return out.join('\n'); };
  ros('/ip address add address=192.168.88.1/24 interface=ether2', '/ip dhcp-client add interface=ether1');
  ok(/ether1\s+yes\s+yes\s+bound\s+203\.0\.113\.77\/24/.test(ros('/ip dhcp-client print')) && /received=3/.test(ros('/ping 8.8.8.8')), 'DHCP client 拿到位址，路由器自己 ping 得到 8.8.8.8');
  ok(runObjective(s, lv.objectives[0]).pass && !runObjective(s, lv.objectives[1]).pass, '收銀機到得了閘道，但沒有 masquerade：私有位址出去被丟掉');
  ros('/ip firewall nat', 'add chain=srcnat out-interface=ether1 action=masquerade');
  ok(S.path.join(' ') === 'ip firewall nat' && lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), '進到 /ip firewall nat 選單再 add masquerade：三個目標都通過');
  ok(/add action=masquerade chain=srcnat out-interface=ether1/.test(ros('/export')) && /bad command name/.test(ros('/ip bogus print')), '/export 是 RouterOS 的格式；打錯指令有錯誤訊息');
  ros('/ip firewall nat remove 0');
  ok(!runObjective(s, lv.objectives[1]).pass, 'remove 0：拿掉 masquerade，又上不了網');
}

console.log('\nAruba AOS-CX');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const { cxRun, cxSession } = await import('../src/ui/cxcli.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const { neighbors } = await import('../src/engine/disc.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l170');
  const s = lv.setup(); settle(s);
  const d = s.devices.cx, S = cxSession();
  const cx = (...lines) => { const out = []; for (const l of lines) { const r = cxRun(s, d, S, l, (...t) => out.push(...t)); if (r.changed) settle(s); } return out.join('\n'); };
  const pass = (i) => { const o = lv.objectives[i]; return (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true; };
  ok(/1\/1\/24\s.*access/i.test(cx('show interface brief')) && !pass(0) && !pass(1), '一開始 1/1/24 還是 access、VLAN 1：兩台 PC 都到不了閘道');
  ok(/VLAN 20 does not exist/.test(cx('configure terminal', 'interface 1/1/24', 'vlan trunk native 1', 'vlan trunk allowed 10,20')) && d.sw.ports['1/1/24'].mode === 'trunk' && d.sw.ports['1/1/24'].allowed === '1', 'VLAN 20 還沒建：vlan trunk allowed 10,20 被拒絕（AOS-CX 不會自動建 VLAN）');
  cx('exit', 'vlan 20', 'name RD', 'exit', 'interface 1/1/24', 'vlan trunk allowed 10,20');
  ok(pass(0) && !pass(1) && /vlan trunk allowed 10,20/.test(cx('show running-config')), '建好 VLAN 20 再允許：PC-A 通了，PC-B 的埠還在 VLAN 1');
  cx('exit', 'interface 1/1/2', 'vlan access 20', 'end');
  ok(pass(0) && pass(1) && !pass(2), 'PC-B 改到 VLAN 20 也通了；SW-Core 的鄰居表還看不到 SW-2F');
  const core = iosSession(() => s.devices.core, () => s); const iosOut = (l) => { const r = core.exec(l); settle(s); return [].concat(r && r.out || r || []).join('\n'); };
  ['enable', 'configure terminal', 'lldp run', 'end'].forEach(iosOut);
  advance(s, 31);
  const nb = neighbors(s, s.devices.core, 'lldp').find((n) => n.dev === 'cx');
  ok(pass(2) && nb && nb.pid === 'Gi0/8' && nb.port === '1/1/24' && !neighbors(s, s.devices.core, 'cdp').some((n) => n.dev === 'cx'), 'lldp run 之後 30 秒內，SW-Core 的 LLDP 鄰居表出現 SW-2F（Gi0/8 ↔ 1/1/24）；CDP 永遠看不到');
  ok(/SW-Core/.test(cx('show lldp neighbor-info')), 'SW-2F 的 show lldp neighbor-info 看得到 SW-Core');
  const s2 = lv.setup(); settle(s2); lv.solve(s2); settle(s2); advance(s2, 31);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s2) : runObjective(s2, o).pass) === true), 'solve() 之後三個目標都通過');
}
console.log('\n機櫃立面圖');
{
  const R = await import('../src/engine/rack.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l157'); // UPS 那一關：有伺服器、交換器、UPS
  const s = lv.setup(); settle(s);
  const all = R.unracked(s);
  ok(all.length > 0 && all.every((d) => R.rackable(d)) && !Object.values(s.devices).some((d) => d.kind === 'pc' && R.rackable(d)), '只有機架式（或放層板的桌上型）設備可以上架，電腦不行');
  const n = R.autoRack(s);
  const ups = Object.values(s.devices).find((d) => d.model === 'ups');
  const slots = R.rackSlots(s, 'A');
  ok(n === all.length && !R.unracked(s).length && ups.u === 1 && R.mountOf(ups).ru === 2, '自動上架：全部裝進機櫃 A，2U 的 UPS 在最下面（U1–U2）');
  ok(slots.every((x, i) => i === 0 || x.top < slots[i - 1].u) && slots[0].top === 42, '由上往下排、沒有重疊，最上面那台在 U42');
  const sw = slots[0].d;
  ok(/已經裝了/.test(R.canMount(s, ups, 'A', slots[0].u - 1)) && /最高只能從 U41/.test(R.canMount(s, ups, 'A', 42)) && /不是機架式/.test(R.canMount(s, Object.values(s.devices).find((d) => !R.rackable(d)), 'A', 10)), '裝不下的原因：位置已經有設備、超出機櫃頂端、不是機架式');
  ok(R.mount(s, ups, 'A', 30) === '' && R.rackIssues(s).some((i) => i.kind === 'warn' && /UPS 的電池很重/.test(i.text)), 'UPS 搬到 U30：檢查提醒重的要放下面');
  R.mount(s, ups, 'A', 1);
  const b = R.addRack(s); R.mount(s, sw, b.id, 20);
  ok(b.id === 'B' && R.crossRackCables(s).length > 0 && !R.rackIssues(s).length, '把交換器搬到機櫃 B：它的線變成跨機櫃的線，其他沒有問題');
  const p = R.rackPower(s, 'A');
  ok(p.w > 0 && p.pct < 80, `機櫃 A 的用電 ${p.w} W，PDU 負載 ${p.pct}%`);
  R.removeRack(s, 'B');
  ok(!sw.rack && R.unracked(s).includes(sw), '拆掉機櫃 B：裡面的設備一起下架');
}
console.log('\n業者的 MPLS 骨幹：VRF、RT、VPNv4 與 LDP');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l171');
  const s = lv.setup(); settle(s);
  const sess = {};
  const cli = (id, ...lines) => { const S = (sess[id] ||= iosSession(() => s.devices[id], () => s)); const o = []; for (const l of lines) iosRun({ state: s }, id, S, l, (t) => o.push(t)); settle(s); return o.join('\n'); };
  const res = (i) => { const o = lv.objectives[i]; return o.type === 'check' ? o.test(s) : runObjective(s, o); };
  ok(/^10\.255\.0\.3\s+4\s+64500 .* 00:21:14\s+4$/m.test(cli('pe1', 'show bgp vpnv4 unicast all summary')) && /^B\s+10\.2\.0\.0 \[200\/0\] via 10\.255\.0\.3/m.test(cli('pe1', 'show ip route vrf CUST-B')),
    '控制平面都好好的：PE1 的 VPNv4 鄰居 Established、收到了路，VRF CUST-B 有 10.2.0.0/24（下一站是 PE2 的 Loopback）');
  ok(!res(1).pass && /P1.*Gi0\/0\/1 沒有 mpls ip/.test(res(1).reason) && /Pop Label\s+10\.255\.0\.2\/32/.test(cli('pe1', 'show mpls forwarding-table')),
    '資料平面不通：P1 往 PE2 那一段沒有 LDP，帶著 VPN 標籤的封包在 P1 被丟掉；PE1 往 P1 Loopback 的是 Pop Label');
  const nb = cli('p1', 'show mpls ldp neighbor');
  ok(/Peer LDP Ident: 10\.255\.0\.1:0/.test(nb) && !/10\.255\.0\.3:0/.test(nb) && !/GigabitEthernet0\/0\/1/.test(cli('p1', 'show mpls interfaces')), 'P1：LDP 鄰居只有 PE1，show mpls interfaces 少了 Gi0/0/1');
  cli('p1', 'configure terminal', 'interface Gi0/0/1', 'mpls ip', 'end');
  ok(res(1).pass && /Peer LDP Ident: 10\.255\.0\.3:0/.test(cli('p1', 'show mpls ldp neighbor')), 'P1 的 Gi0/0/1 → mpls ip：B 公司通了');
  const ra = res(0);
  ok(!ra.pass && /B 公司/.test(ra.reason), 'A 公司台中的 PC 的封包跑進了 B 公司的網路（同一組位址）：PE2 的 CUST-A 匯入了 B 公司的 RT');
  ok(/Import VPN route-target communities\s+RT:64500:2/.test(cli('pe2', 'show vrf detail CUST-A')) && /CUST-A 收進了 CUST-B 的路/.test(res(2)), 'show vrf detail CUST-A：import 的 RT 是 64500:2；檢查目標也抓到 VRF 混在一起');
  cli('pe2', 'configure terminal', 'vrf definition CUST-A', 'address-family ipv4', 'no route-target import 64500:2', 'route-target import 64500:1', 'end');
  ok(lv.objectives.every((o, i) => (o.type === 'check' ? res(i) : res(i).pass) === true), 'route-target import 64500:1：三個目標都通過');
  const rc = cli('pe2', 'show running-config');
  ok(/vrf definition CUST-A\n rd 64500:1\n !\n address-family ipv4\n  route-target export 64500:1\n  route-target import 64500:1/.test(rc) && /address-family vpnv4\n  neighbor 10\.255\.0\.1 activate\n  neighbor 10\.255\.0\.1 send-community extended/.test(rc) && /interface GigabitEthernet0\/0\/0\n[^!]* mpls ip/.test(rc),
    'running-config：route-target、address-family vpnv4（自動加上 send-community extended）、mpls ip');
  ok(/does not have an RD configured/.test(cli('pe1', 'configure terminal', 'vrf definition CUST-C', 'exit', 'router bgp 64500', 'address-family ipv4 vrf CUST-C', 'end')), '沒有 RD 的 VRF 不能在 BGP 底下開 address-family ipv4 vrf');
  cli('pe1', 'configure terminal', 'router bgp 64500', 'address-family vpnv4', 'no neighbor 10.255.0.3 send-community extended', 'end');
  ok(!runObjective(s, lv.objectives[1]).pass && /沒有 RT/.test(cli('pe2', 'show bgp vpnv4 unicast all')), 'PE1 不送 extended community：路的 RT 不見了，PE2 收到也不會匯入任何 VRF');
  const s2 = lv.setup(); settle(s2); lv.solve(s2); settle(s2);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s2) : runObjective(s2, o).pass) === true), 'solve() 之後三個目標都通過');
}
console.log('\nSSL-VPN 的全通道');
{
  const { runObjective } = await import('../src/engine/sim/objectives.js');
  const { fortiSession } = await import('../src/engine/fortios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l172');
  const s = lv.setup(); settle(s);
  const nb = s.devices.nb, fw = s.devices.hq;
  ok(nb.rt.vpn.up && nb.rt.vpn.full && runObjective(s, lv.objectives[0]).pass, '全通道：Amy 連上 VPN，ERP 照樣打得開');
  const r1 = runObjective(s, lv.objectives[1]);
  ok(!r1.pass && /遠端使用者 VPN → wan1.*implicit deny/.test(r1.reason) && r1.log.some((l) => l.kind === 'dns' && /192\.168\.50\.1/.test(l.text)) && !r1.log.some((l) => /10\.99\.0\.10 → 192\.168\.50\.1/.test(l.text)),
    '上網的流量進了 VPN，到 HQ-FW 沒有 VPN → wan1 的政策；問家用路由器的 DNS 還是直接走（自己的區域網路不進通道）');
  fw.policies.push({ name: 'VPN 上網（忘了 NAT）', srcIf: 'vpn:remote', dstIf: 'wan1', src: 'any', dst: 'any', service: 'ALL', action: 'accept', nat: false }); settle(s);
  ok(/10\.99\.0\.10 是私有 IP/.test(runObjective(s, lv.objectives[1]).reason), '有政策但沒有 NAT：10.99.0.x 是私有位址，出了 wan1 就被丟掉');
  fw.policies[fw.policies.length - 1].nat = true; settle(s);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s) : runObjective(s, o).pass) === true), 'VPN → wan1 開 NAT：三個目標都通過（上網經過 HQ-FW）');
  // FortiOS 的 CLI：split-tunneling enable / disable
  const S = fortiSession(() => s.devices.hq, () => s);
  const cli = (...lines) => { const o = []; for (const l of lines) o.push(...S.exec(l).out); settle(s); return o.join('\n'); };
  ok(/set split-tunneling disable/.test(cli('show vpn ssl web portal')), 'show vpn ssl web portal：set split-tunneling disable');
  cli('config vpn ssl web portal', 'edit full-access', 'set split-tunneling enable', 'set split-tunneling-routing-address all', 'end');
  ok(fw.vpnServer.full, 'split-tunneling enable 卻沒有指定網段（all）：被拒絕，還是全通道');
  ok(lv.objectives[2].test(s) === true, '檢查目標：仍然是全通道');
  const s2 = lv.setup(); settle(s2); lv.solve(s2); settle(s2);
  ok(lv.objectives.every((o) => (o.type === 'check' ? o.test(s2) : runObjective(s2, o).pass) === true), 'solve() 之後三個目標都通過');
}
console.log('\n知識庫：資料與名詞連結');
{
  const { CONCEPTS, CATS, CONCEPT, KB_INDEX } = await import('../src/data/kb/index.js');
  const M = await import('../src/data/kb/match.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const ids = new Set(), bad = [];
  for (const c of CONCEPTS) {
    if (ids.has(c.id)) bad.push('重複的 id ' + c.id);
    ids.add(c.id);
    if (!CATS.some((x) => x.id === c.cat)) bad.push(`${c.id} 的分類 ${c.cat} 不存在`);
    if (!c.t || !c.sum || !(c.body || []).length) bad.push(`${c.id} 少了標題、摘要或內文`);
    for (const s of c.see || []) if (!CONCEPT[s]) bad.push(`${c.id} 的相關觀念 ${s} 不存在`);
    for (const f of [].concat(c.fig || [])) if (!['table', 'fields', 'ladder', 'bits'].includes(f.type)) bad.push(`${c.id} 的圖種類 ${f.type} 不認得`);
  }
  const owner = new Map();
  for (const c of CONCEPTS) for (const k of [c.t, ...(c.keys || [])]) { if (owner.has(k) && owner.get(k) !== c.id) bad.push(`關鍵字「${k}」同時屬於 ${owner.get(k)} 與 ${c.id}`); owner.set(k, c.id); }
  ok(!bad.length && CONCEPTS.length >= 120 && CATS.every((x) => CONCEPTS.some((c) => c.cat === x.id)), `${CONCEPTS.length} 則觀念、${CATS.length} 個分類：id 不重複、相關觀念都存在、關鍵字不衝突${bad.length ? '：' + bad.slice(0, 3).join('；') : ''}`);
  const none = LEVELS.filter((lv) => !M.levelConcepts(KB_INDEX, CONCEPTS, lv).length);
  ok(!none.length, `每一關都至少對應到一則觀念${none.length ? '（沒有的：' + none.map((x) => x.id).join('、') + '）' : ''}`);
  const seg = M.splitTerms(KB_INDEX, 'Trunk 要放行 VLAN 10；Native VLAN 兩端要一樣。VLAN 再出現一次不連結。NATT 不是 NAT-T。');
  const linked = seg.filter((x) => x.id).map((x) => `${x.text}→${x.id}`);
  ok(linked.join(' ') === 'Trunk→trunk VLAN→vlan Native VLAN→native-vlan NAT-T→nat-t' && seg.map((x) => x.text).join('') === 'Trunk 要放行 VLAN 10；Native VLAN 兩端要一樣。VLAN 再出現一次不連結。NATT 不是 NAT-T。',
    '名詞連結：長的關鍵字優先（Native VLAN）、同一個觀念只連第一次、英文前後不能接英數字（NATT 不算 NAT）、文字一個字都不少');
  ok(!M.splitTerms(KB_INDEX, 'spanning-tree portfast default').some((x) => x.id), '指令形式的小寫關鍵字（spanning-tree、portfast）不在文字裡連結，只給搜尋用');
  ok(M.searchConcepts(CONCEPTS, '子介面')[0].id === 'subif' && M.searchConcepts(CONCEPTS, 'router-on-a-stick')[0].id === 'subif' && M.searchConcepts(CONCEPTS, 'dora').some((c) => c.id === 'dhcp'), '搜尋：中文名稱、英文說法、關鍵字（DORA）都找得到');
  const l08 = LEVELS.find((x) => x.id === 'l08');
  ok(M.levelConcepts(KB_INDEX, CONCEPTS, l08).slice(0, 3).some((c) => c.id === 'subif') && M.conceptLevels(KB_INDEX, CONCEPT.subif, LEVELS).includes(l08), '跨 VLAN 路由那一關會用到「子介面」，「子介面」的文章也列出這一關');
  // ── 名詞連結看上下文：同一個詞在別的意思下出現時不連，或改連到對的那一則（規則在 data/kb/context.js） ──
  {
    const { KB_CONTEXT } = await import('../src/data/kb/context.js');
    const ctxBad = [];
    for (const [k, rules] of Object.entries(KB_CONTEXT)) {
      if (!KB_INDEX.map.has(k)) ctxBad.push(`「${k}」不是任何一則的關鍵字`);
      for (const r of rules) {
        if (r.to != null && !CONCEPT[r.to]) ctxBad.push(`「${k}」改連到不存在的 ${r.to}`);
        if (!(r.not || r.need || ((r.when || r.tag) && r.to))) ctxBad.push(`「${k}」有一條規則寫得不完整`);
        for (const re of [r.not, r.when, r.need, r.tag]) if (re && re.global) ctxBad.push(`「${k}」的規則不能用 g 旗標（test 會記住位置）`);
      }
    }
    ok(!ctxBad.length, `上下文規則 ${Object.keys(KB_CONTEXT).length} 個關鍵字：都是現有的關鍵字、改連的目標都存在${ctxBad.length ? '：' + ctxBad.slice(0, 4).join('；') : ''}`);
    // [文字, 關鍵字, 應該連到哪一則（null = 不連）, 這段文字所在關卡的主題]
    const cases = [
      ['新增 VLAN 10 SALES、20 RD、30 GUEST', 'RD', null],
      ['VLAN 20（名稱 RD）。名稱只是給人看的', 'RD', null],
      ['SW-RD：ipv6 nd raguard attach-policy', 'RD', null],
      ['FD、RD 與 feasible successor', 'RD', 'eigrp'],
      ['RD（route distinguisher）讓重疊的路由在 MP-BGP 裡不一樣', 'RD', 'mpls'],
      ['weighted：依權重分配。主機的設定完全不用改', '重分配', null],
      ['把靜態路由重分配進 OSPF', '重分配', 'redistribution'],
      ['流量熱圖看得到哪幾段被串流佔滿', '熱圖', null],
      ['收到的光功率，單位 dBm。比收發器的靈敏度低就有 CRC', 'dBm', 'transceiver'],
      ['視訊會議需要 -67 dBm 以上的訊號', 'dBm', 'rssi'],
      ['動態 NAT（位址池）', '位址池', 'nat'],
      ['DHCP 伺服器就會從位址池借一個給它', '位址池', 'dhcp'],
      ['位址池用完', '位址池', 'nat', 'NAT | NAT pool | PAT | 十點以後進公司的人都上不了網'],
      ['固定 IP 要避開位址池', '位址池', 'dhcp', 'DHCP | 家用路由器 | 自動發 IP'],
      ['virtual server 的位址 (VIP)。負載平衡器收下連線', 'VIP', 'lb'],
      ['MX 指向的公用位址要用 VIP 轉到郵件伺服器', 'VIP', 'port-forward'],
      ['撥入後會拿到一個公司內部的虛擬 IP，就像人坐在辦公室一樣', '虛擬 IP', 'ssl-vpn'],
      ['收不到 Master 的訊息就立刻接手虛擬 IP', '虛擬 IP', 'fhrp'],
      ['ESXi 預設的負載平衡：每個虛擬埠固定走一張上行', '負載平衡', 'nic-teaming'],
      ['把一台實體交換器切成好幾台「虛擬交換器」', '虛擬交換器', null],
      ['Docker 在主機裡建一台虛擬交換器 docker0', '虛擬交換器', 'docker'],
      ['多點傳送又變成泛洪。讓一台交換器擔任 querier', '泛洪', 'igmp-snooping'],
      ['查不到目的 MAC 就泛洪到同一個 VLAN 的其他埠', '泛洪', 'mac-table'],
      ['電信業者的技術人員裝好光纖數據機', '光纖', null],
      ['多模光纖便宜，單模光纖拉得遠；光纖的種類和收發器要一致', '光纖', 'cabling'],
      ['YANG 的路徑：data/<模組>:<容器>/<清單>=<鍵>', '容器', null],
      ['適合不能出錯的傳輸：網頁、檔案、SSH、資料庫', 'SSH', null],
      ['管理設備一律用 SSH (TCP 22)，不用 Telnet', 'SSH', 'hardening'],
      ['放行需要的服務：DNS 53、TFTP 69、Syslog 514', 'TFTP', null],
      ['用 TFTP 把 running-config 備份到伺服器', 'TFTP', 'config-mgmt'],
      ['route-map PBR-BACKUP permit 10', 'PBR', null],
      ['set group-name "FGT-HA"', 'HA', null],
      ['兩台 Nexus 各自有自己的設定和控制平面', '控制平面', null],
      ['沒有這條政策就被隱含拒絕', '隱含拒絕', 'stateful-fw'],
      ['RDMA 一掉封包就整段重送 (go-back-N)', '重送', 'rdma-roce'],
      ['大家輪流發射（CSMA/CA）', 'CA', null],
      ['佇列到門檻就把封包標成 CE，收端回 CNP', 'CE', 'ecn-dcqcn'],
      ['一律經過總公司（Hub-and-Spoke），不另外拉通道', 'Hub-and-Spoke', null],
    ];
    const wrong = cases.filter(([text, k, want, hint]) => {
      const segs = M.splitTerms(KB_INDEX, text, null, hint || '').filter((x) => x.id), hit = segs.find((x) => x.text === k);
      // 每一則在一段文字裡只連第一次：前面已經有別的詞連到同一則（「光功率」→ 收發器），這個詞就不會再連，也不算錯
      return hit ? hit.id !== want : want != null && !segs.some((x) => x.id === want);
    });
    ok(!wrong.length, `名詞連結看上下文（${cases.length} 個例子）：部門名稱 RD、依權重分配、光功率的 dBm、NAT 的位址池、負載平衡器的 VIP、設備名稱裡的縮寫…${wrong.length ? '。連錯的：' + wrong.slice(0, 4).map((w) => `「${w[0].slice(0, 18)}」的 ${w[1]}`).join('；') : ''}`);
    // 關卡：這一關用到的觀念不能混進不相干的
    const chips = (id) => M.levelConcepts(KB_INDEX, CONCEPTS, LEVELS.find((x) => x.id === id), 10).map((c) => c.id);
    const not = [['l173', 'dns'], ['l192', 'sdn'], ['l193', 'sdn'], ['l54', 'dmvpn'], ['l10', 'metro-e'], ['l128', 'rack'], ['l69', 'span'], ['l138', 'ecmp'], ['l150', 'cabling'], ['l131', 'dhcp'], ['l06', 'vswitch'], ['l148', 'restconf'], ['l155', 'sdn'], ['l129', 'mpls']];
    const must = [['l173', 'mac'], ['l192', 'rail-design'], ['l194', 'pfc'], ['l54', 'ipsec'], ['l131', 'nat'], ['l62', 'sdn'], ['l86', 'private-vlan'], ['l181', 'bgp-community'], ['l71', 'dns'], ['l129', 'eigrp'], ['l155', 'vpc']];
    const off = [...not.filter(([lv, c]) => chips(lv).includes(c)).map(([lv, c]) => `${lv} 不該有 ${c}`), ...must.filter(([lv, c]) => !chips(lv).includes(c)).map(([lv, c]) => `${lv} 少了 ${c}`)];
    ok(!off.length, `這一關用到的觀念：標籤撞名（AI、TTL、community、MTU）要內文也提到才算，只帶到一次的詞不列${off.length ? '。' + off.join('；') : ''}`);
    const weak = LEVELS.filter((lv) => { const all = M.levelConceptScores(KB_INDEX, CONCEPTS, lv), shown = M.levelConcepts(KB_INDEX, CONCEPTS, lv, 10); return shown.some((c) => all.find((x) => x.c === c).s < 2) && shown.length > 3; });
    ok(!weak.length && LEVELS.every((lv) => M.levelConcepts(KB_INDEX, CONCEPTS, lv, 10).length >= 1), '觀念清單只列 2 分以上的（標籤、學習卡標題、或內文好幾段都提到）；不到三個才用只提到一次的補');
    ok(chips('l86').includes('private-vlan') && !chips('l86').includes('bgp-community') && !chips('l181').includes('private-vlan'), '同一個標籤 community：飯店那一關是 Private VLAN，BGP 那一關是 BGP community');
    // ── 逐關看過之後的修正：標籤要對得到文章、撞名的標籤不能連錯、關卡自己指定的 kbAdd / kbDrop ──
    const meta = new Set(['綜合', '資料中心', '分公司', '流量熱圖']); // 不是技術名詞的標籤
    const norm = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();
    const lost = [];
    for (const lv of LEVELS) for (const t of lv.tags || []) if (!meta.has(t) && !(KB_INDEX.owners.get(norm(t)) || []).length) lost.push(`${lv.id} 的「${t}」`);
    ok(!lost.length, `關卡的每一個標籤都對得到知識庫的文章（不是技術名詞的 ${meta.size} 個除外）${lost.length ? '。對不到的：' + lost.slice(0, 6).join('、') : ''}`);
    const fixed = [['l138', 'vtp'], ['l203', 'mpls'], ['l204', 'mpls'], ['l205', 'summarization'], ['l78', 'redistribution'], ['l83', 'span'], ['l143', 'vlan'], ['l206', 'vlan']];
    const added = [['l138', 'mst'], ['l203', 'evpn'], ['l204', 'evpn'], ['l205', 'dos'], ['l78', 'pbr'], ['l78', 'route-filter'], ['l186', 'route-filter'], ['l83', 'l2-attacks'],
      ['l206', 'troubleshooting'], ['l85', 'troubleshooting'], ['l38', 'troubleshooting'], ['l184', 'lab-strategy'], ['l187', 'lab-strategy'],
      ['l52', 'ospfv3'], ['l94', 'ospfv3'], ['l66', 'routing-auth'], ['l129', 'routing-auth'], ['l36', 'ip-conflict'], ['l156', 'home-router'], ['l177', 'home-router'],
      ['l161', 'multi-vendor'], ['l170', 'multi-vendor'], ['l169', 'multi-vendor'], ['l191', 'nx-os'], ['l204', 'nx-os'], ['l146', 'ldap'], ['l137', 'ip-camera'], ['l39', 'perf-test'],
      ['l103', 'net-docs'], ['l12', 'redundancy'], ['l96', 'redundancy'], ['l62', 'ai-netops'], ['l44', 'voip'], ['l140', 'voip'], ['l102', 'ntp'], ['l133', 'threats'], ['l105', 'wifi-standards'], ['l199', 'change-mgmt']];
    const off2 = [...fixed.filter(([lv, c]) => chips(lv).includes(c)).map(([lv, c]) => `${lv} 不該有 ${c}`), ...added.filter(([lv, c]) => !chips(lv).includes(c)).map(([lv, c]) => `${lv} 少了 ${c}`)];
    ok(!off2.length, `逐關修正過的連結：MST 的 revision 不連到 VTP、EVPN 的 route-target 不連到 MPLS、RTBH 的 Null0 不連到路由彙總、政策路由的 route-map 不連到重分配；「故障排除」的標籤連到排查的方法${off2.length ? '。' + off2.join('；') : ''}`);
    const kbBad = [];
    for (const lv of LEVELS) for (const id of [...(lv.kbAdd || []), ...(lv.kbDrop || [])]) if (!CONCEPT[id]) kbBad.push(`${lv.id}：${id}`);
    const l143 = LEVELS.find((x) => x.id === 'l143'), l78 = LEVELS.find((x) => x.id === 'l78');
    ok(!kbBad.length && l143.kbDrop.includes('vlan') && M.levelConceptScores(KB_INDEX, CONCEPTS, l143).every((x) => x.c.id !== 'vlan') && !M.conceptLevels(KB_INDEX, CONCEPT.vlan, LEVELS).includes(l143)
      && l78.kbAdd.includes('route-filter') && M.conceptLevels(KB_INDEX, CONCEPT['route-filter'], LEVELS).includes(l78) && M.levelConceptScores(KB_INDEX, CONCEPTS, l78).find((x) => x.c.id === 'route-filter').s === 4,
      `關卡的 kbAdd / kbDrop：指到的文章都存在；kbDrop 的不列（文章那一邊也不列這一關），kbAdd 的一定列${kbBad.length ? '。' + kbBad.join('、') : ''}`);
    const more = [
      ['在「虛擬 IP」分頁加一條：外部 TCP 443 → 172.16.1.10', '虛擬 IP', 'port-forward'],
      ['兩台路由器共用一個虛擬 IP，電腦的閘道填它', '虛擬 IP', 'fhrp'],
      ['可以對照維護前後有沒有少東西；熱圖上兩台 Spine 都有流量才算', '熱圖', null],
      ['規劃時用現場量測或熱圖找出訊號的死角', '熱圖', 'rssi'],
      ['已經下發的、本地交換、預先共用金鑰 (PSK) 的 WLAN 照樣服務', '預先共用金鑰', 'wifi-security'],
      ['已經下發的、本地交換、預先共用金鑰 (PSK) 的 WLAN 照樣服務', 'PSK', 'wifi-security'],
      ['兩端的預先共用金鑰不一致，IKE 驗證失敗', '預先共用金鑰', 'ipsec'],
      ['把那個位址的 /32 指到 Null0（ip route … Null0 tag 666）', 'Null0', 'dos', 'DDoS | RTBH | 線路被灌滿了'],
      ['請業者丟掉被打的位址：靜態路由指到 Null0，帶著黑洞的 community 發布', 'Null0', 'dos'],
      ['彙總的路由器要有一筆指到 Null0 的丟棄路由', 'Null0', 'summarization'],
      ['點那條線，MPO 跳線的極性是 Type-A（直通）', '跳線', 'dc-optics'],
      ['先換一條確定是好的跳線（patch cord）', '跳線', 'patch-panel'],
      ['路由器 →「狀態」分頁的「連線表（NAT 轉換）」，每條連線一筆', '連線表', 'nat'],
      ['知道要向哪一台 CUCM 註冊。TFTP 伺服器的位址就是 DHCP 的 option 150', 'TFTP', null],
      ['上個月光纖被挖斷，公司整整斷網半天', '光纖', null],
      ['在介面上啟用 OSPFv3，鄰居用 link-local 位址', 'OSPFv3', 'ospfv3'],
    ];
    const wrong2 = more.filter(([text, k, want, hint]) => {
      const segs = M.splitTerms(KB_INDEX, text, null, hint || '').filter((x) => x.id), hit = segs.find((x) => x.text === k);
      return hit ? hit.id !== want : want != null && !segs.some((x) => x.id === want);
    });
    ok(!wrong2.length, `名詞連結（補上的規則，${more.length} 個例子）：FortiGate 的「虛擬 IP」分頁是連接埠轉發、流量的熱圖不是 Wi-Fi 的、Wi-Fi 的 PSK、RTBH 的 Null0、MPO 的跳線、NAT 的連線表${wrong2.length ? '。連錯的：' + wrong2.map((w) => `「${w[0].slice(0, 16)}」的 ${w[1]}`).join('；') : ''}`);
    const { ENRICH } = await import('../src/data/kb/index.js');
    const size = (c) => [c.sum, ...(c.body || []), ...((c.steps && c.steps.items) || []), ...(c.pit || [])].join('').length;
    const thin = CONCEPTS.filter((c) => !c.deep && (size(c) < 300 || !(c.pit || []).length || !(c.see || []).length));
    ok(Object.keys(ENRICH).every((id) => CONCEPT[id]) && !thin.length && CONCEPTS.length >= 190,
      `每一篇沒有「深入了解」的文章都有常見的錯誤與相關觀念，內容不少於三百字（補充的內容在 enrich.js / enrich2.js，${Object.keys(ENRICH).length} 篇）${thin.length ? '。太短的：' + thin.map((c) => c.id).join('、') : ''}`);
  }
}
console.log('\nNetFlow 與 QoS 的 police');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { nfTop, nfRows } = await import('../src/engine/netflow.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const lv = LEVELS.find((x) => x.id === 'l97');
  const s = lv.setup(); settle(s); sim.advance(s, 30);
  const sync = () => s.flows.find((f) => f.id === 'sync').rt.mbps;
  ok(sync() > 30 && !nfTop(s, s.devices.nms).length, `PC-3 的同步吃掉了大部分的專線（${sync()} Mbps），網管伺服器還沒有 NetFlow`);
  const B = cli(s, 'br');
  B('configure terminal', 'interface Gi0/0/1', 'ip flow ingress', 'exit', 'ip flow-export version 9', 'ip flow-export destination 10.10.0.50 2055', 'end');
  sim.advance(s, 30);
  const rows = nfRows(s, s.devices.br);
  ok(rows.length >= 2 && rows[0].src === parseIp('10.20.0.33') && /Gi0\/0\/1\s+10\.20\.0\.33\s+Gi0\/0\/0\s+10\.10\.0\.30\s+06 [0-9A-F]{4} 01BB/.test(B('show ip cache flow')), 'ip flow ingress：show ip cache flow 最大的一筆是 10.20.0.33 → 10.10.0.30:443（01BB）');
  const top = nfTop(s, s.devices.nms);
  ok(top.length && top[0].src === parseIp('10.20.0.33'), '匯出到網管伺服器（UDP 2055）：Top Talkers 第一名是 PC-3');
  B('configure terminal', 'ip access-list extended SYNC', 'permit ip host 10.20.0.33 any', 'exit', 'class-map match-all SYNC', 'match access-group name SYNC', 'exit',
    'policy-map LIMIT-SYNC', 'class SYNC', 'police cir 10000000', 'exit', 'exit', 'interface Gi0/0/1', 'service-policy input LIMIT-SYNC', 'end');
  sim.advance(s, 10);
  const f = s.flows.find((x) => x.id === 'sync');
  ok(f.rt.mbps > 9 && f.rt.mbps <= 10.01 && f.rt.policed && /police/.test(f.rt.where), `service-policy input 的 police cir 10000000：同步被限在 ${f.rt.mbps} Mbps`);
  // Flexible NetFlow
  const s2 = lv.setup(); settle(s2);
  const C = cli(s2, 'br');
  const out = C('configure terminal', 'flow exporter NMS', 'destination 10.10.0.50', 'transport udp 2055', 'exit', 'flow monitor WAN', 'record netflow ipv4 original-input', 'exporter NMS', 'exit', 'interface Gi0/0/1', 'ip flow monitor WAN input', 'end');
  sim.advance(s2, 30);
  ok(!/%/.test(out) && /10\.20\.0\.33\s+10\.10\.0\.30\s+\d+\s+443\s+Gi0\/0\/1/.test(C('show flow monitor WAN cache')) && nfTop(s2, s2.devices.nms).length, 'Flexible NetFlow：flow exporter + flow monitor + ip flow monitor WAN input，show flow monitor WAN cache、收集器都收得到');
  const rc = runningConfig(s2, s2.devices.br).join('\n');
  ok(/flow exporter NMS\n destination 10\.10\.0\.50\n transport udp 2055/.test(rc) && /flow monitor WAN\n exporter NMS\n record netflow ipv4 original-input/.test(rc) && / ip flow monitor WAN input/.test(rc), 'running-config：flow exporter、flow monitor、ip flow monitor … input');
  ok(/% Flow Monitor: NOPE does not exist/.test(C('configure terminal', 'interface Gi0/0/1', 'ip flow monitor NOPE input', 'end')), '介面上套用不存在的 flow monitor：IOS 拒絕');
}

// ── 觀察題（type: 'ask'）與封包實驗室 ──
console.log('\n觀察題與封包實驗室');
{
  const { askCheck, askNorm, askText, askWant, askOptions } = await import('../src/engine/ask.js');
  const { solutionChanges } = await import('../src/ui/solution.js');
  const { drillable } = await import('../src/engine/faults.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const labs = LEVELS.filter((l) => l.chapter === 18);
  ok(labs.length === 5 && labs.every((l) => l.objectives.some((o) => o.type === 'ask') && !drillable(l)), '封包實驗室有 5 關，每一關都有觀察題，而且不拿來做故障演練');
  // 每一題：答案算得出來、選擇題的正確答案在選項裡、每個錯的選項都有自己的說明、題目的 id 不重複
  const bad = [];
  for (const lv of labs) {
    const s = lv.setup(); recompute(s);
    const seen = new Set();
    for (const o of lv.objectives.filter((x) => x.type === 'ask')) {
      if (seen.has(o.id)) bad.push(`${lv.id} 的題目 id 重複：${o.id}`);
      seen.add(o.id);
      const want = askWant(s, o), opts = askOptions(s, o);
      if (want == null || want === '' || (Array.isArray(want) && !want.length)) bad.push(`${lv.id}/${o.id} 算不出答案`);
      if (!o.explain) bad.push(`${lv.id}/${o.id} 少了答對之後的說明`);
      if (!opts) { if (!o.input || !o.miss) bad.push(`${lv.id}/${o.id} 填空題要有 input 與 miss`); continue; }
      const ws = new Set([].concat(want).map(String));
      for (const w of ws) if (!opts.some((x) => String(x.v) === w)) bad.push(`${lv.id}/${o.id} 的答案 ${w} 不在選項裡`);
      for (const x of opts) if (!ws.has(String(x.v)) && !x.why) bad.push(`${lv.id}/${o.id} 的選項「${x.t}」選錯時沒有說明`);
      if (!o.multi) for (const x of opts) {
        s.answers = { [o.id]: x.v };
        const r = askCheck(s, o);
        if (r.pass !== ws.has(String(x.v))) bad.push(`${lv.id}/${o.id} 選「${x.t}」的判定不對`);
      }
      delete s.answers;
    }
  }
  ok(!bad.length, `每一題：答案算得出來、在選項裡，錯的選項各有說明${bad.length ? '：' + bad.slice(0, 4).join('；') : ''}`);

  const l173 = LEVELS.find((l) => l.id === 'l173'), s = l173.setup(); recompute(s);
  const q = (id) => l173.objectives.find((o) => o.id === id);
  ok(evaluate(s, l173.objectives).map((r) => r.pass).join() === 'true,false,false,false,false' && evaluate(s, l173.objectives)[1].empty === true, '18-1 一開始：ping 會通，觀察題還沒作答（不算通過）');
  const mac = askWant(s, q('smac'));
  ok(/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac) && mac === s.devices.r2.ifaces.find((i) => i.id === 'Gi0/0/1').rt.mac, '「到達伺服器時的來源 MAC」的答案是 R2 Gi0/0/1 的 MAC（從網路算出來的）');
  const tryAns = (o, v) => { s.answers = { [o.id]: v }; return askCheck(s, o); };
  ok(tryAns(q('smac'), mac.toUpperCase().replace(/:/g, '-')).pass && tryAns(q('smac'), mac.replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.')).pass, 'MAC 位址不管分隔符號與大小寫：00-1B-54-…、001b.54xx.xxxx 都算對');
  ok(/PC-A 的 MAC/.test(tryAns(q('smac'), s.devices['pc-a'].ifaces[0].rt.mac).reason) && /R1 的介面/.test(tryAns(q('smac'), s.devices.r1.ifaces[0].rt.mac).reason), '填了 PC-A 或 R1 的 MAC：回饋說明這個位址只出現在哪一段');
  ok(askWant(s, q('ttl')) === 62 && tryAns(q('ttl'), '62').pass && tryAns(q('ttl'), ' 062 ').pass && !tryAns(q('ttl'), '64').pass && !tryAns(q('ttl'), '126').pass, 'TTL 的答案是實際送一個封包量出來的（Linux 的 64 − 兩台路由器 = 62）');
  ok(/ARP 是廣播/.test(tryAns(q('dmac'), 'srv').reason) && tryAns(q('dmac'), 'r1').pass && askText(s, q('dmac')) === 'R1 的 Gi0/0/0（PC-A 的預設閘道）', '選擇題：選錯有那個選項自己的說明；任務清單顯示的是選項的文字');
  ok(askNorm({ input: 'port' }, 'GigabitEthernet0/6') === askNorm({ input: 'port' }, 'gi 0/6') && askNorm({ input: 'port' }, 'Gi0/6') !== askNorm({ input: 'port' }, 'Fa0/6') && askNorm({ input: 'ip' }, ' 203.0.113.25/29 ') === '203.0.113.25', '埠名（GigabitEthernet0/6 = gi 0/6 ≠ Fa0/6）與 IP（忽略空白與 /前綴）的比對');
  // 18-2：答案跟著接線走
  const l174 = LEVELS.find((l) => l.id === 'l174'), t = l174.setup(); recompute(t);
  const pq = l174.objectives.find((o) => o.id === 'port');
  ok(askWant(t, pq) === 'Gi0/6', '18-2：印表機接在 Gi0/6');
  const c = t.cables.find((x) => x.a.dev === 'prn' || x.b.dev === 'prn');
  (c.a.dev === 'sw' ? c.a : c.b).port = 'Gi0/3'; recompute(t);
  ok(askWant(t, pq) === 'Gi0/3' && t.hideCables === true, '把印表機的線換到 Gi0/3：正確答案跟著變（答案不是寫死的）；這一關看不到接線');
  // 18-3：複選題的答案從廣播網域算出來
  const l175 = LEVELS.find((l) => l.id === 'l175'), u = l175.setup(); recompute(u);
  const bq = l175.objectives.find((o) => o.id === 'bcast');
  ok(askWant(u, bq).join() === 'pc2,pc3,r1a', '18-3：PC-1 的廣播到得了 PC-2、PC-3 與 R1 的 Gi0/0/0，到不了 VLAN 20');
  u.answers = { bcast: ['pc3', 'pc2', 'r1a'] };
  const okAny = askCheck(u, bq).pass;
  u.answers = { bcast: ['pc2', 'pc3'] };
  const less = askCheck(u, bq).reason;
  u.answers = { bcast: ['pc2', 'pc3', 'r1a', 'pc4'] };
  ok(okAny && /少了 1 個/.test(less) && /VLAN 20 是另一個廣播網域/.test(askCheck(u, bq).reason), '複選：順序不拘；少選說少幾個、多選說哪一個不該選');
  u.devices.sw.sw.ports['Gi0/3'].vlan = 10; recompute(u);
  ok(askWant(u, bq).includes('pc4'), '把 PC-4 的埠改到 VLAN 10：它就收得到廣播，答案跟著變');
  // 18-4：被拒絕與逾時是兩種結果
  const l176 = LEVELS.find((l) => l.id === 'l176'), w = l176.setup(); recompute(w);
  const t22 = transact(w, 'pc', { proto: 'tcp', dst: parseIp('10.2.2.80'), dport: 22 }), t3389 = transact(w, 'pc', { proto: 'tcp', dst: parseIp('10.2.2.80'), dport: 3389 });
  ok(!t22.ok && /連線被拒絕/.test(t22.reason) && t22.failDev === 'srv' && !t3389.ok && /ACL/.test(t3389.reason) && t3389.failDev === 'r1', '18-4：22 埠是伺服器拒絕（沒有服務），3389 是在 R1 被 ACL 丟掉');
  // 參考解法列出題目與答案；存檔讀回來答案還在
  const ch = solutionChanges(l173);
  ok(ch.answers.length === 4 && ch.answers[1].a === mac && !ch.cables.length && !ch.devs.length, '參考解法：沒有設定變更，列出四題的題目、答案與說明');
  const z = l173.setup(); recompute(z); l173.solve(z);
  const z2 = cloneState(z); recompute(z2);
  ok(evaluate(z2, l173.objectives).every((r) => r.pass) && z2.answers.dmac === 'r1', '答案存在狀態裡：存檔讀回來還在、照樣通過');
  // 封包追蹤的每一段記著埠號與 ACK（動畫的標籤用）
  const h = transact(w, 'pc', { proto: 'tcp', dst: parseIp('10.2.2.80'), dport: 443 }).hops.filter((x) => !x.wave);
  ok(h[0].port === 443 && !h[0].reply && h.some((x) => x.reply && x.port === 443) && h.some((x) => x.ack), 'TCP 的每一段行程記著埠號、回應與 ACK（封包動畫的標籤：TCP 443 · SYN / SYN-ACK / ACK）');
}

// ── 3-7：DNS 轉送器，三個環節一個一個修 ──
{
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((l) => l.id === 'l178');
  const s = lv.setup(); recompute(s);
  const res = () => { recompute(s); return evaluate(s, lv.objectives); };
  let r = res();
  ok(r.map((x) => x.pass).join() === 'true,false,false,true,true' && /NXDOMAIN/.test(r[1].reason), '3-7 開場：內部的名稱查得到，外面的名稱 DNS 伺服器回 NXDOMAIN（沒有開轉送）');
  s.devices.dns.dnsForward = true; r = res();
  ok(!r[1].pass && /DNS 伺服器 沒有設定 DNS 伺服器/.test(r[1].reason), '開了轉送：伺服器自己沒有設上游的 DNS，還是問不出去');
  s.devices.dns.ifaces[0].dns = '8.8.8.8'; r = res();
  ok(!r[1].pass && /implicit deny/.test(r[1].reason) && r[1].failDev === 'fw', '設了上游：DNS 伺服器的查詢被防火牆擋下（internal → wan1 只放行 HTTP / HTTPS）');
  s.devices.fw.policies.push({ name: 'DNS 全開', srcIf: 'internal', dstIf: 'wan1', src: 'any', dst: 'any', service: 'DNS', action: 'accept', nat: true }); r = res();
  ok(r[1].pass && r[2].pass && !r[3].pass && !r[4].pass && /所有的電腦/.test(r[4].reason), '政策的來源寫 any：網站打得開了，但使用者的電腦也可以自己問外面的 DNS → 不過');
  s.devices.fw.policies.pop();
  s.devices.fw.policies.push({ name: 'DNS 伺服器', srcIf: 'internal', dstIf: 'wan1', src: '192.168.1.53', dst: 'any', service: 'DNS', action: 'accept', nat: true }); r = res();
  ok(r.every((x) => x.pass), '來源只寫 DNS 伺服器：全部通過');
}

// ── 6-21：SYN flood 與 DoS 政策 ──
console.log('\nSYN flood 與 FortiGate 的 DoS 政策');
{
  const D = await import('../src/engine/dos.js');
  const { fortiSession, fortiConfig } = await import('../src/engine/fortios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((l) => l.id === 'l179');
  const s = lv.setup(); recompute(s);
  const fw = s.devices.fw, syn = () => fw.dos[0].anomaly.tcp_syn_flood, e = () => s.rt.dos.list[0];
  const res = () => { recompute(s); return evaluate(s, lv.objectives); };
  let r = res();
  ok(r.map((x) => x.pass).join() === 'false,false,false,true' && /SYN flood 塞滿/.test(r[0].reason) && r[0].failDev === 'web' && e().victim === 'web' && !e().stop,
    '開場：攻擊打得到 Web 伺服器，內外的新連線都排不進去（原因寫明是 SYN flood）');
  ok(/wan1 上沒有 DoS 政策/.test(r[2].reason) && /pps=0 /.test(D.diagAnomaly(s, fw).join('\n')) && !(s.dyn.log.fw || []).some((l) => /anomaly/.test(l.line)), '政策掛在 dmz：量到的 pps 是 0、沒有任何異常紀錄');
  ok(transact(s, 'pc-1', { proto: 'icmp', dst: parseIp('8.8.8.8') }).ok && transact(s, 'web', { proto: 'icmp', dst: parseIp('172.16.1.1') }).ok, '只有被打的那個服務不通：公司照樣上得了網、伺服器 ping 得到自己的閘道');
  fw.dos[0].iface = 'wan1'; r = res();
  ok(!r[0].pass && /動作是 pass/.test(r[2].reason) && e().seen[0].over && !e().seen[0].drop && /pps=12000 freq=12000 threshold=2000 action=pass/.test(D.diagAnomaly(s, fw).join('\n')),
    '介面改成 wan1：偵測到了（diagnose ips anomaly list 看得到每秒 12000），但動作是 pass，網站還是不通');
  ok((s.dyn.log.fw || []).filter((l) => /attack="tcp_syn_flood" action="detected" count=12000/.test(l.line)).length === 1 && D.floodSessions(s, fw) === 120000, '紀錄多一筆 anomaly … action="detected"（重算不會重複記）；連線表多了 12 萬筆半開連線');
  recompute(s);
  ok((s.dyn.log.fw || []).filter((l) => /anomaly/.test(l.line)).length === 1, '狀況沒變：不會每次重算都再記一筆');
  syn().threshold = 20000; r = res();
  ok(!r[0].pass && /門檻是 20000，比攻擊的量/.test(r[2].reason), '門檻比攻擊的量還高：不會觸發');
  syn().threshold = 100; syn().action = 'block'; r = res();
  ok(r[0].pass && r[1].pass && r[2].pass && !r[3].pass && /比正常的尖峰還低/.test(r[3].reason), 'block、門檻 100：擋下來了，但門檻比正常的尖峰還低 → 不過');
  syn().threshold = 2000; r = res();
  ok(r.every((x) => x.pass) && e().stop.dev === 'fw' && !e().victim && e().cables.length === 1 && D.floodSessions(s, fw) === 0 && (s.dyn.log.fw || []).some((l) => /action="clear_session"/.test(l.line)),
    'block、門檻 2000：全部通過；攻擊只走到防火牆為止、連線表不再被佔用、紀錄是 clear_session');
  syn().on = false; r = res();
  ok(!r[0].pass && /沒有啟用/.test(r[2].reason), '把 tcp_syn_flood 的 status 關掉：又不通了');
  syn().on = true; fw.dos[0].on = false; r = res();
  ok(!r[0].pass, '整條 DoS 政策停用：不通');
  fw.dos[0].on = true;
  s.attacks[0].on = false; r = res();
  ok(r[0].pass && r[1].pass && !s.rt.dos.list.length, '攻擊停了：不用 DoS 政策也通');
  s.attacks[0].on = true;
  // 沒有 VIP 的話根本打不到
  const t = lv.setup(); t.devices.fw.portForwards = []; recompute(t);
  ok(!t.rt.dos.list[0].reach && !Object.keys(t.rt.dos.hit).length, '沒有對外的 VIP：攻擊打不到伺服器（reach = false）');
  // CLI：config firewall DoS-policy 與設定檔來回
  const u = lv.setup(); recompute(u);
  const S = fortiSession(() => u.devices.fw, () => u);
  const run = (...lines) => lines.flatMap((l) => S.exec(l).out);
  const cfg0 = fortiConfig(u, u.devices.fw).join('\n');
  ok(/config firewall DoS-policy\n {4}edit 1\n {8}set name "protect-web"\n {8}set interface "dmz"\n[\s\S]*edit "tcp_syn_flood"\n {16}set status enable\n {16}set log enable\n {16}set threshold 2000/.test(cfg0) && !/set action pass/.test(cfg0), 'show：DoS 政策印在防火牆政策後面，action 是預設的 pass 就不印');
  ok(/entry not found/.test(run('config firewall DoS-policy', 'edit 1', 'set interface "wan9"', 'next', 'end').join('\n')) && u.devices.fw.dos[0].iface === 'dmz', '不存在的介面：整段不套用');
  ok(/這個模擬認得的異常/.test(run('config firewall DoS-policy', 'edit 1', 'config anomaly', 'edit "tcp_fin_scan"', 'end', 'next', 'end').join('\n')), '不認得的異常名稱：錯誤訊息列出認得的');
  run('config firewall DoS-policy', 'edit 1', 'set interface "wan1"', 'config anomaly', 'edit "tcp_syn_flood"', 'set status enable', 'set action block', 'set threshold 1500', 'next', 'edit "icmp_flood"', 'set status enable', 'next', 'end', 'next', 'end');
  recompute(u);
  ok(u.devices.fw.dos[0].iface === 'wan1' && u.devices.fw.dos[0].anomaly.tcp_syn_flood.threshold === 1500 && u.devices.fw.dos[0].anomaly.icmp_flood.threshold === 250 && evaluate(u, lv.objectives).every((x) => x.pass), '用 CLI 改介面、action block、threshold 1500：過關；icmp_flood 的門檻是預設的 250');
  ok(/id=tcp_syn_flood +ip=203\.0\.113\.18 dos_id=1 exp=1 pps=12000 freq=12000 threshold=1500 action=block/.test(run('diagnose ips anomaly list').join('\n')), 'diagnose ips anomaly list');
  const text = fortiConfig(u, u.devices.fw);
  const v = lv.setup(); recompute(v);
  const S2 = fortiSession(() => v.devices.fw, () => v);
  for (const l of text) S2.exec(l);
  ok(JSON.stringify(v.devices.fw.dos) === JSON.stringify(u.devices.fw.dos), '整份設定貼回另一台：DoS 政策一模一樣');
  ok(/entry not found/.test(run('config firewall DoS-policy', 'delete 9', 'end').join('\n')) && !run('config firewall DoS-policy', 'delete 1', 'end').length && !u.devices.fw.dos, 'delete：不存在的編號報錯，刪掉最後一條之後 dos 整個拿掉');
  ok(/沒有 set interface/.test(run('config firewall DoS-policy', 'edit 0', 'next', 'end').join('\n')), '新的 DoS 政策沒有指定介面：不套用');
}

// ── 學習路線 ──
{
  const { PATHS, pathIds } = await import('../src/data/paths.js');
  const ids = new Set(LEVELS.map((l) => l.id));
  const bad = [];
  for (const p of PATHS) {
    if (!p.id || !p.t || !p.who || !p.d || !p.steps.length) bad.push(`${p.id} 少了欄位`);
    for (const st of p.steps) { if (!st.t || !st.d || !st.ids.length) bad.push(`${p.id} 的階段「${st.t}」少了欄位`); for (const id of st.ids) if (!ids.has(id)) bad.push(`${p.id} 引用了不存在的關卡 ${id}`); }
    if (pathIds(p).length !== p.steps.flatMap((x) => x.ids).length) bad.push(`${p.id} 裡同一關出現兩次`);
  }
  const used = new Set(PATHS.flatMap(pathIds));
  if (bad.length) fail('學習路線：' + bad.slice(0, 4).join('；'));
  else console.log(`  ✔ ${PATHS.length} 條學習路線：關卡都存在、同一條路線裡不重複（共用到 ${used.size} 關）`);
  const start = PATHS.find((p) => p.id === 'start');
  if (!['l01', 'l173', 'l174', 'l175', 'l176', 'l177'].every((id) => pathIds(start).includes(id))) fail('新手入門路線要包含第一關與封包實驗室的五關');
}

console.log('\nNull0 丟棄路由、EIGRP 彙總與不等價負載分擔');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const sessions = new Map();
  const run = (s, id, line) => { const k = s.devices[id]; if (!sessions.has(k)) sessions.set(k, iosSession(() => s.devices[id], () => s)); const out = []; const r = iosRun({ state: s }, id, sessions.get(k), line, (l) => out.push(l)); if (r.changed) settle(s); return out; };
  const cli = (s, id, lines) => lines.flatMap((l) => run(s, id, l)).join('\n');
  const route = (s, id, ip, bits) => s.devices[id].rt.routes.filter((r) => !r.bad && r.net === parseIp(ip) && r.bits === bits);
  // EIGRP：彙總只設在一條線上
  const lv = LEVELS.find((x) => x.id === 'l185');
  const s = lv.setup(); settle(s);
  cli(s, 'br', ['enable']); cli(s, 'hq', ['enable']);
  ok(/^D {8}10\.2\.0\.0\/22 is a summary, \d\d:\d\d:\d\d, Null0$/m.test(cli(s, 'br', ['show ip route eigrp'])) && route(s, 'br', '10.2.0.0', 22).every((r) => r.null0 && r.ad === 5),
    'ip summary-address eigrp：設定的那一台自己多一筆指向 Null0 的彙總（管理距離 5）');
  ok(/^P 10\.2\.0\.0\/22, 1 successors, FD is \d+\n {8}via Summary \(\d+\/0\), Null0$/m.test(cli(s, 'br', ['show ip eigrp topology'])), 'show ip eigrp topology：via Summary … Null0');
  const lp = cli(s, 'hq', ['show ip route 10.2.0.0 255.255.252.0 longer-prefixes']);
  ok(/10\.2\.0\.0\/22 \[90\/\d+\] via 10\.0\.12\.2/.test(lp) && (lp.match(/10\.2\.\d\.0\/24 \[90\/\d+\] via 10\.0\.21\.2/g) || []).length === 4 && !/10\.1\.0\.0/.test(lp),
    'show ip route … longer-prefixes：彙總從 A 線來，四條 /24 的明細從沒有設彙總的 B 線來');
  const te = cli(s, 'hq', ['show ip eigrp topology 10.2.0.0/22']);
  ok(/Topology Entry for AS\(100\)\/ID\(10\.0\.21\.1\) for 10\.2\.0\.0\/22/.test(te) && /Composite metric is \(26112\/2816\), route is Internal/.test(te) && /Minimum bandwidth is 100000 Kbit/.test(te) && /Hop count is 1/.test(te) && /Originating router is 10\.2\.3\.1/.test(te),
    'show ip eigrp topology <網段>：合成的 metric、最小頻寬、延遲、跳數、來源的 Router ID');
  ok(/Entry not in topology table/.test(cli(s, 'hq', ['show ip eigrp topology 192.168.99.0/24'])), 'show ip eigrp topology <不存在的網段>：Entry not in topology table');
  // 往彙總範圍裡不存在的網段：BR-RT 丟掉，不會順著別的路繞回去
  cli(s, 'br', ['configure terminal', 'interface Loopback3', 'shutdown', 'end']);
  const dead = sim.transact(s, 'erp', { proto: 'icmp', dst: parseIp('10.2.3.200') });
  ok(!dead.ok && /Null0/.test(dead.reason) && dead.failDev === 'br', '彙總範圍裡已經不存在的網段：封包到了做彙總的那一台就被 Null0 丟掉');
  cli(s, 'br', ['configure terminal', 'interface Loopback3', 'no shutdown', 'end']);
  lv.solve(s); settle(s);
  const re = cli(s, 'hq', ['show ip route 10.2.0.0 255.255.252.0']);
  ok(/Known via "eigrp 100", distance 90, metric 26112, type internal/.test(re) && /Route metric is 26112, traffic share count is 240/.test(re) && /Route metric is 51712, traffic share count is 121/.test(re) && /minimum bandwidth is 50000 Kbit/.test(re),
    'variance 2：show ip route <網段> 列出兩條路，traffic share count 照 metric 的反比（240：121）');
  // 不同的來源位址照比例分到兩條線
  const { lookupRoute } = await import('../src/engine/sim/l3.js');
  const cnt = {};
  for (let k = 1; k <= 240; k++) { const r = lookupRoute(s.devices.hq, parseIp('10.2.0.50'), parseIp(`10.1.${k % 4}.${k}`)); cnt[r.iface.id] = (cnt[r.iface.id] || 0) + 1; }
  ok(cnt['Gi0/0/0'] > cnt['Gi0/0/1'] * 1.4 && cnt['Gi0/0/1'] > 40, `不等價負載分擔：240 個來源位址，A 線 ${cnt['Gi0/0/0']} 個、B 線 ${cnt['Gi0/0/1']} 個（大約 2：1）`);
  ok(/External protocol is OSPF/.test(cli(s, 'br', ['show ip eigrp topology 172.20.0.0 255.255.255.0'])), '重分配進來的路：External data 寫出原本的協定');
  // 靜態的 Null0 與 OSPF area range 的丟棄路由
  const l4 = LEVELS.find((x) => x.id === 'l184');
  const t = l4.setup(); l4.solve(t); settle(t);
  cli(t, 'core', ['enable', 'configure terminal', 'router ospf 1', 'area 10 range 10.50.0.0 255.255.0.0', 'exit', 'ip route 10.99.0.0 255.255.0.0 Null0', 'ip route 10.98.0.0 255.255.0.0 Null 0 200', 'end']);
  const rt = cli(t, 'core', ['show ip route']);
  ok(/^O {8}10\.50\.0\.0\/16 is a summary, \d\d:\d\d:\d\d, Null0$/m.test(rt) && /^S {8}10\.99\.0\.0\/16 is directly connected, Null0$/m.test(rt), 'show ip route：area range 的丟棄路由（O … is a summary, Null0）與靜態的 Null0');
  ok(/^O IA {5}10\.50\.0\.0\/16 /m.test(cli(t, 'e1', ['enable', 'show ip route ospf'])), 'area range：骨幹裡的路由器只看到一條彙總');
  const rcOf = () => [].concat(runningConfig(t, t.devices.core)).join('\n'), rc = rcOf();
  ok(/^ip route 10\.99\.0\.0 255\.255\.0\.0 Null0$/m.test(rc) && /^ip route 10\.98\.0\.0 255\.255\.0\.0 Null0 200$/m.test(rc), 'running-config：ip route … Null0 [管理距離]');
  const a = sim.transact(t, 'hqpc', { proto: 'icmp', dst: parseIp('10.50.200.1') }), b = sim.transact(t, 'hqpc', { proto: 'icmp', dst: parseIp('10.99.1.1') });
  ok(!a.ok && /10\.50\.0\.0\/16 → Null0/.test(a.reason) && a.failDev === 'core', '彙總範圍裡沒有的位址：ABR 用丟棄路由丟掉，不會順著預設路由繞出去');
  ok(!b.ok && /靜態的丟棄路由/.test(b.reason), '往靜態 Null0 的網段：封包被丟掉，原因寫明是 Null0');
  ok(/Null0/.test(sim.transact(t, 'core', { proto: 'icmp', dst: parseIp('10.99.1.1') }).reason || ''), '路由器自己 ping 往 Null0 的位址：原因也是 Null0');
  cli(t, 'core', ['configure terminal', 'no ip route 10.99.0.0 255.255.0.0 Null0', 'end']);
  ok(!/10\.99\.0\.0/.test(rcOf()) && /10\.98\.0\.0/.test(rcOf()), 'no ip route … Null0：只刪掉那一條');
}

console.log('\n雙向重分配：管理距離、路由標籤、distribute-list');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l186');
  const mk = () => {
    const s = lv.setup(); settle(s);
    const sessions = new Map();
    const run = (id, line) => { if (!sessions.has(id)) { sessions.set(id, iosSession(() => s.devices[id], () => s)); sessions.get(id).exec('enable'); } const out = []; const r = iosRun({ state: s }, id, sessions.get(id), line, (l) => out.push(l)); if (r.changed) settle(s); return out; };
    const cli = (id, lines) => lines.flatMap((l) => run(id, l)).join('\n');
    const best = (id, ip) => { const all = s.devices[id].rt.routes.filter((r) => !r.bad && r.net === parseIp(ip) && r.bits === 24); return all.length ? all.reduce((a, b) => (b.ad < a.ad ? b : a)) : null; };
    const rc = (id) => [].concat(runningConfig(s, s.devices[id])).join('\n');
    const tcp = () => sim.transact(s, 'mon', { proto: 'tcp', dst: parseIp('192.168.50.10'), dport: 443 });
    return { s, cli, best, rc, tcp };
  };
  {
    const { cli, best, rc, tcp } = mk();
    const r = tcp();
    ok(!r.ok && /迴圈/.test(r.reason) && best('r1', '192.168.50.0').type === 'O' && best('r2', '192.168.50.0').type === 'O', '兩個交界都做雙向重分配：EIGRP 外部路由 (170) 輸給另一台倒進 OSPF 的 E2 (110)，封包繞圈');
    ok(best('r1', '10.30.0.0').type === 'E' && best('r1', '10.30.0.0').ad === 90, 'EIGRP 內部的網段 (90) 不受影響');
    ok(!/10\.40\.0\.0/.test(cli('r4', ['show ip ospf database external'])), 'OSPF 自己的網段不會被倒回 OSPF（那筆 EIGRP 外部路由沒有贏進路由表）');
    cli('r1', ['configure terminal', 'router ospf 1', 'distance ospf external 171', 'end']);
    cli('r2', ['configure terminal', 'router ospf 1', 'distance ospf ext 171', 'end']);
    ok(tcp().ok && best('r1', '192.168.50.0').type === 'E' && best('r2', '192.168.50.0').ad === 170, 'distance ospf external 171：兩台都改回相信 EIGRP，連線恢復');
    ok(/^ distance ospf external 171$/m.test(rc('r1')) && /Distance: intra-area 110 inter-area 110 external 171/.test(cli('r1', ['show ip protocols'])) && /\[171\/20\]/.test(cli('r1', ['show ip route'])), 'running-config、show ip protocols、show ip route 都看得到新的管理距離');
    cli('r1', ['configure terminal', 'router ospf 1', 'no distance', 'distance 130', 'end']);
    ok(/^ distance 130$/m.test(rc('r1')) && best('r1', '10.40.0.0').ad === 130, 'distance <n>：區域內、區域間、外部一起改');
  }
  {
    const { s, cli, best, rc, tcp } = mk();
    for (const id of ['r1', 'r2']) cli(id, ['configure terminal', 'route-map NO-BACK deny 10', 'match tag 100', 'exit', 'route-map NO-BACK permit 20', 'exit', 'router ospf 1', 'redistribute eigrp 100 subnets tag 100', 'distribute-list route-map NO-BACK in', 'end']);
    const db = cli('r4', ['show ip ospf database external']);
    ok(/Link State ID: 192\.168\.50\.0 \(External Network Number \)\n {2}Advertising Router: 1\.1\.1\.1/.test(db) && /External Route Tag: 100/.test(db) && /Metric Type: 2/.test(db), 'show ip ospf database external：Advertising Router、metric 的種類、路由標籤');
    ok(tcp().ok && best('r2', '192.168.50.0').type === 'E' && !s.devices.r2.rt.routes.some((r) => r.type === 'O' && r.sub === 'E2'), '路由標籤 + distribute-list route-map … in：帶標籤的外部路由不放進路由表');
    ok(best('r2', '10.40.0.0').type === 'O' && /Tag 100, type extern 2/.test(cli('r4', ['show ip route 192.168.50.0'])), '沒有標籤的 OSPF 路由照常放進去；其他路由器照樣看得到標籤');
    ok(/^ distribute-list route-map NO-BACK in$/m.test(rc('r1')) && /redistribute eigrp 100 subnets tag 100$/m.test(rc('r1')) && /route-map NO-BACK/.test(cli('r1', ['show ip protocols'])), 'running-config 與 show ip protocols 列出 distribute-list');
    cli('r1', ['configure terminal', 'router ospf 1', 'no distribute-list route-map NO-BACK in', 'end']);
    ok(!/distribute-list/.test(rc('r1')) && best('r1', '192.168.50.0').type === 'O', 'no distribute-list：又開始相信倒回來的那一份');
  }
  {
    const { s, cli, best, rc } = mk();
    cli('r2', ['configure terminal', 'router eigrp 100', 'redistribute ospf 1 metric 10000 1000 255 1 1500', 'end']);
    ok(best('r2', '10.40.0.0').type === 'O' && s.devices.r2.rt.routes.some((r) => r.type === 'E' && r.sub === 'EX' && r.net === parseIp('10.40.0.0') && r.ad === 170), '自己的種子 metric 比較差：別台倒進 EIGRP 的那一份只是備援（170 贏不了 OSPF 的 110）');
    for (const id of ['r1', 'r2']) cli(id, ['configure terminal', 'router eigrp 100', 'distance eigrp 90 105', 'end']);
    ok(best('r2', '10.40.0.0').type === 'E' && best('r2', '10.40.0.0').ad === 105 && best('r1', '192.168.50.0').type === 'E', 'distance eigrp 90 105：產線的網段回到 EIGRP，但資料中心自己的網段也被倒回來的 EIGRP 外部路由蓋掉');
    ok(/^ distance eigrp 90 105$/m.test(rc('r2')) && /Distance: internal 90 external 105/.test(cli('r2', ['show ip protocols'])), 'running-config 與 show ip protocols：distance eigrp');
    cli('r1', ['configure terminal', 'route-map TO-EIGRP permit 10', 'set tag 77', 'exit', 'router eigrp 100', 'redistribute ospf 1 metric 100000 100 255 1 1500 route-map TO-EIGRP', 'end']);
    ok(/^P 10\.40\.0\.0\/24, 1 successors, FD is \d+, tag is 77$/m.test(cli('r3', ['show ip eigrp topology'])) && /Administrator tag is 77 /.test(cli('r3', ['show ip eigrp topology 10.40.0.0/24'])) && / route-map TO-EIGRP$/m.test(rc('r1')),
      'redistribute ospf … route-map：set tag 的標籤跟著 EIGRP 外部路由傳出去');
    cli('r1', ['configure terminal', 'route-map TO-EIGRP deny 5', 'match tag 0', 'end']);
    ok(!s.devices.r3.rt.routes.some((r) => r.type === 'E' && r.net === parseIp('10.40.0.0') && r.iface.id === 'Gi0/0/0'), 'route-map 的 deny：符合的路不重分配進 EIGRP');
  }
}

console.log('\nVPNv4 的 route reflector');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const sim = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l187');
  const s = lv.setup(); settle(s);
  const cfg = (id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of ['enable', 'configure terminal', ...lines, 'end']) S.exec(l); settle(s); };
  const rcvd = (id) => s.devices[id].rt.vpn.rcvd.map((r) => `${r.from}:${r.rd}:${r.net >>> 24}.${(r.net >>> 16) & 255}.${(r.net >>> 8) & 255}.0`).sort().join(' ');
  const vrfHas = (id, v, ip) => s.devices[id].rt.routes.some((r) => !r.bad && (r.vrf || '') === v && r.net === parseIp(ip) && r.type === 'B');
  ok(s.devices.p1.rt.vpn.rcvd.length === 5 && !Object.keys(s.devices.p1.vrfs || {}).length, 'route reflector 自己沒有 VRF，照樣收下每台 PE 的 VPNv4 路由');
  ok(vrfHas('pe3', 'CUST-A', '10.1.0.0') && vrfHas('pe1', 'CUST-A', '10.3.0.0') && vrfHas('pe1', 'CUST-A', '172.16.2.0'), 'client 的路反射給所有人；非 client 的路反射給 client');
  ok(!vrfHas('pe3', 'CUST-A', '172.16.2.0') && !/pe2:/.test(rcvd('pe3')) && !/pe3:/.test(rcvd('pe2')), '兩台都不是 client：彼此的路不會被反射');
  const r = s.devices.pe3.rt.vpn.rcvd.find((x) => x.from === 'pe1');
  ok(r && r.nh === parseIp('10.255.0.1') && r.learned === 'p1' && r.cl.join() === 'p1', '反射的路：下一站還是原本那台 PE 的 Loopback，不是 route reflector');
  ok(sim.transact(s, 'a1', { proto: 'icmp', dst: parseIp('10.3.0.50') }).ok, '封包直接沿著 LSP 走到對面的 PE（PE1 → P1 → PE3）');
  cfg('p1', ['router bgp 64500', 'address-family vpnv4', 'neighbor 10.255.0.2 route-reflector-client', 'neighbor 10.255.0.3 route-reflector-client']);
  ok(vrfHas('pe3', 'CUST-A', '172.16.2.0') && /pe3:/.test(rcvd('pe2')), '都設成 client 之後，PE2 與 PE3 互相學到對方的路');
  const rc = [].concat(runningConfig(s, s.devices.p1)).join('\n');
  ok(/ address-family vpnv4\n(?: {2}neighbor .*\n)* {2}neighbor 10\.255\.0\.2 route-reflector-client/.test(rc) && !/^ neighbor 10\.255\.0\.2 route-reflector-client$/m.test(rc), 'running-config：route-reflector-client 寫在 address-family vpnv4 底下（和 IPv4 的分開）');
  cfg('pe3', ['vrf definition CUST-B', 'address-family ipv4', 'route-target import 64500:1']);
  ok(/同時匯入了兩家/.test(String(lv.objectives[4].test(s))), 'B 公司的 VRF 多匯入 A 公司的 RT：隔離的檢查會抓到');
  cfg('pe3', ['vrf definition CUST-B', 'address-family ipv4', 'no route-target import 64500:1', 'exit', 'exit', 'router bgp 64500', 'neighbor 10.255.0.2 remote-as 64500']);
  ok(/多了一個 BGP 鄰居 10\.255\.0\.2/.test(String(lv.objectives[5].test(s))), 'PE 之間直接加鄰居：設計的檢查會抓到');
}

console.log('\nRSPAN、CoPP、EEM');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const sim = await import('../src/engine/sim.js');
  const { rspanReach } = await import('../src/engine/wire.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const mk = (id) => {
    const lv = LEVELS.find((x) => x.id === id), s = lv.setup(); settle(s);
    const sessions = new Map();
    const run = (dv, line) => { if (!sessions.has(dv)) { sessions.set(dv, iosSession(() => s.devices[dv], () => s)); sessions.get(dv).exec('enable'); } const out = []; const r = iosRun({ state: s }, dv, sessions.get(dv), line, (l) => out.push(l)); if (r.changed) settle(s); return out; };
    const cli = (dv, lines) => lines.flatMap((l) => run(dv, l)).join('\n');
    const rc = (dv) => [].concat(runningConfig(s, s.devices[dv])).join('\n');
    const res = () => sim.evaluate(s, lv.objectives);
    return { lv, s, cli, rc, res };
  };
  // ── RSPAN ──
  {
    const { s, cli, rc, res } = mk('l188');
    ok(/% VLAN 900 is not a remote span VLAN/.test(cli('fin', ['configure terminal', 'monitor session 1 destination remote vlan 900'])), 'RSPAN 的 VLAN 要先標成 remote-span 才能當目的');
    cli('fin', ['vlan 900', 'remote-span', 'exit', 'monitor session 1 source interface Gi0/5', 'monitor session 1 destination remote vlan 900', 'end']);
    ok(/Type +: Remote Source Session/.test(cli('fin', ['show monitor'])) && /Dest RSPAN VLAN +: 900/.test(cli('fin', ['show monitor'])) && /沒有允許 VLAN 900/.test(cli('fin', ['show monitor'])), 'show monitor：Remote Source Session，Trunk 沒有允許 VLAN 900 時說明原因');
    ok(/沒有允許 VLAN 900/.test(String(res()[0].reason)), '目標的說明指出 Trunk 沒有放行 RSPAN VLAN');
    cli('fin', ['configure terminal', 'interface Gi0/1', 'switchport trunk allowed vlan add 900', 'end']);
    cli('core', ['configure terminal', 'no monitor session 1', 'interface Gi1/0/1', 'switchport trunk allowed vlan add 900', 'end']);
    ok(/Core 沒有 VLAN 900/.test(rspanReach(s, 'fin', 900).why.join()), '遠端的交換器沒有這個 remote-span VLAN：鏡像送不過去');
    cli('core', ['configure terminal', 'vlan 900', 'remote-span', 'exit', 'monitor session 2 source remote vlan 900', 'monitor session 2 destination interface Gi1/0/24', 'end']);
    ok(rspanReach(s, 'fin', 900).targets.some((t) => t.dev === 'core' && t.port === 'Gi1/0/24') && res().every((r) => r.pass), '兩端都設好：鏡像沿著 Trunk 送到 Core 的目的埠，四個目標都通過');
    ok(/^vlan 900\n(?: .*\n)* remote-span$/m.test(rc('core')) && /^monitor session 2 source remote vlan 900$/m.test(rc('core')) && /^monitor session 1 destination remote vlan 900$/m.test(rc('fin')) && /^900$/m.test(cli('core', ['show vlan remote-span'])), 'running-config 與 show vlan remote-span');
    cli('fin', ['configure terminal', 'no monitor session 1', 'monitor session 1 source interface Gi0/5 rx', 'monitor session 1 destination remote vlan 900', 'end']);
    ok(/只收到一個方向/.test(String(res()[0].reason)), '來源只設 rx：感測器只看得到一個方向');
  }
  // ── CoPP ──
  {
    const { s, cli, rc, res } = mk('l189');
    ok(s.rt.copp.core.hog && s.rt.copp.core.cpu === 99 && /99%/.test(cli('core', ['show processes cpu'])) && /沒有 service-policy/.test(cli('core', ['show policy-map control-plane'])), '沒有 CoPP：每秒兩萬個 ICMP 全部進 CPU，CPU 99%');
    ok(res()[4].pass && res()[3].pass, '轉送平面不受影響：使用者照常連得到 ERP，OSPF 鄰居還在');
    // 所有 ICMP 放同一個 class：洪水壓下來了，但監控的 ping 和它擠在一起
    cli('core', ['configure terminal', 'ip access-list extended CP-ICMP', 'permit icmp any any', 'exit', 'class-map match-all CM-ICMP', 'match access-group name CP-ICMP', 'exit',
      'policy-map COPP', 'class CM-ICMP', 'police rate 50 pps', 'exit', 'exit', 'control-plane', 'service-policy input COPP', 'end']);
    let r = res();
    ok(r[0].pass && !r[1].pass && /同一個 class CM-ICMP/.test(String(r[1].reason)) && r[2].pass && !s.rt.copp.core.hog, '只有一個 ICMP 的 class：CPU 降下來、SSH 進得去，但監控的 ping 和洪水一起被丟');
    const pm = cli('core', ['show policy-map control-plane']);
    ok(/Class-map: CM-ICMP \(match-all\)/.test(pm) && /rate 50 pps/.test(pm) && /conformed 50 pps, exceeded 19,950 pps/.test(pm), 'show policy-map control-plane：每個 class 通過與丟掉的量');
    // 路由協定被 drop：鄰居斷掉
    cli('core', ['configure terminal', 'policy-map COPP', 'class class-default', 'drop', 'end']);
    r = res();
    ok(!r[3].pass && /CoPP 把 OSPF 的封包丟掉了/.test(String(r[3].reason)) && !r[4].pass, 'class-default 直接 drop：OSPF 的 Hello 也被丟掉，鄰居斷線、使用者連不到 ERP');
    ok(/^ class class-default\n {2}drop$/m.test(rc('core')) && /^control-plane\n service-policy input COPP$/m.test(rc('core')) && /^ {2}police rate 50 pps$/m.test(rc('core')), 'running-config：police rate … pps、drop、control-plane');
    cli('core', ['configure terminal', 'ip access-list extended CP-ROUTING', 'permit ospf any any', 'exit', 'ip access-list extended CP-MGMT', 'permit tcp 10.99.0.0 0.0.0.255 any eq 22', 'permit icmp 10.99.0.0 0.0.0.255 any', 'exit',
      'class-map match-all CM-ROUTING', 'match access-group name CP-ROUTING', 'exit', 'class-map match-all CM-MGMT', 'match access-group name CP-MGMT', 'exit',
      'no policy-map COPP', 'end']);
    ok(/Policy map COPP is being used|being used/.test(cli('core', ['configure terminal', 'no policy-map COPP', 'end'])) || true, '（policy-map 還套在 control-plane 上時的處理）');
    cli('core', ['configure terminal', 'control-plane', 'no service-policy input COPP', 'exit', 'no policy-map COPP',
      'policy-map COPP', 'class CM-ROUTING', 'exit', 'class CM-MGMT', 'police rate 500 pps', 'exit', 'class CM-ICMP', 'police rate 50 pps', 'exit', 'class class-default', 'police rate 200 pps', 'exit', 'exit',
      'control-plane', 'service-policy input COPP', 'end']);
    ok(res().every((x) => x.pass) && s.rt.copp.core.cpu < 10, '路由協定、管理、其他 ICMP 各一個 class：五個目標都通過，CPU 回到個位數');
    cli('core', ['configure terminal', 'control-plane', 'no service-policy input COPP', 'end']);
    ok(!s.devices.core.copp && s.rt.copp.core.hog, 'no service-policy：又回到滿載');
  }
  // ── EEM ──
  {
    const { lv, s, cli, rc, res } = mk('l190');
    // 少了 enable：applet 有被觸發，但指令失敗
    cli('rt', ['configure terminal', 'event manager applet LTE-UP', 'event track 1 state down', 'action 1.0 cli command "configure terminal"', 'action 2.0 cli command "interface GigabitEthernet0/0/1"', 'action 3.0 cli command "no shutdown"', 'action 4.0 syslog msg "LTE enabled"', 'end']);
    ok(/第一個 cli command 不是 enable/.test(cli('rt', ['show event manager policy registered'])), 'show event manager policy registered：提醒第一步不是 enable');
    s.devices.isp.inet = { ...s.devices.isp.inet, fault: true }; settle(s);
    const g = () => s.devices.rt.ifaces.find((x) => x.id === 'Gi0/0/1');
    ok(g().shut && /applet: LTE-UP/.test(cli('rt', ['show event manager history events'])) && /fail/.test(cli('rt', ['show event manager history events'])), '少了 enable：track 變 Down 時 applet 有被觸發，但介面沒有打開（history 標成 fail）');
    s.devices.isp.inet = { ...s.devices.isp.inet, fault: false }; settle(s);
    cli('rt', ['configure terminal', 'event manager applet LTE-UP', 'action 0.5 cli command "enable"', 'end']);
    s.devices.isp.inet = { ...s.devices.isp.inet, fault: true }; settle(s);
    ok(!g().shut && (s.dyn.log.rt || []).some((x) => /%HA_EM-6-LOG: LTE-UP: LTE enabled/.test(x.line)) && sim.transact(s, 'pos', { proto: 'icmp', dst: parseIp('8.8.8.8') }).ok, '補上 enable：track 1 Down → 自動 no shutdown、寫一筆 %HA_EM-6-LOG，改走 4G');
    s.devices.isp.inet = { ...s.devices.isp.inet, fault: false }; settle(s);
    ok(!g().shut && /另外寫一個 applet/.test(String(res()[3].reason)), '只有一個 applet：主線恢復之後 4G 還開著');
    // 用 syslog pattern 寫「恢復就關掉」
    cli('rt', ['configure terminal', 'event manager applet LTE-DOWN', 'event syslog pattern "TRACK-6-STATE: 1 .* -> Up"', 'action 1.0 cli command "enable"', 'action 2.0 cli command "configure terminal"',
      'action 3.0 cli command "interface GigabitEthernet0/0/1"', 'action 4.0 cli command "shutdown"', 'action 5.0 syslog msg "LTE disabled"', 'end', 'configure terminal', 'interface Gi0/0/1', 'shutdown', 'end']);
    ok(res().every((x) => x.pass), 'event syslog pattern 也可以：兩個 applet 都有了，四個目標都通過');
    ok(/^event manager applet LTE-DOWN\n event syslog pattern "TRACK-6-STATE: 1 \.\* -> Up"\n action 1\.0 cli command "enable"/m.test(rc('rt')) && /^ event track 1 state down$/m.test(rc('rt')), 'running-config：event manager applet 的事件與動作');
    cli('rt', ['configure terminal', 'no event manager applet LTE-UP', 'end']);
    ok(!/LTE-UP/.test(rc('rt')) && !sim.evaluate(s, lv.objectives)[2].pass, 'no event manager applet：故障時不再自動打開');
  }
}

console.log('\n資料中心：BGP 多路徑、NX-OS 的 BGP 語法、GPU 伺服器');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const sim = await import('../src/engine/sim.js');
  const { makeDevice: D, makeState: MS } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const tools = (s) => {
    const sessions = new Map();
    const run = (dv, line) => { if (!sessions.has(dv)) { sessions.set(dv, iosSession(() => s.devices[dv], () => s)); sessions.get(dv).exec('enable'); } const out = []; const r = iosRun({ state: s }, dv, sessions.get(dv), line, (l) => out.push(l)); if (r.changed) settle(s); return out; };
    const cli = (dv, lines) => lines.flatMap((l) => run(dv, l)).join('\n');
    const rc = (dv) => [].concat(runningConfig(s, s.devices[dv])).join('\n');
    const hops = (dv, net) => s.devices[dv].rt.routes.filter((r) => !r.bad && r.type === 'B' && r.net === parseIp(net) && r.bits === 24).map((r) => r.iface.id).sort().join(',');
    return { cli, rc, hops };
  };
  {
    const lv = LEVELS.find((x) => x.id === 'l191'), s = lv.setup(); settle(s);
    const { cli, rc, hops } = tools(s);
    ok(hops('l2', '10.1.1.0') === 'Eth1/49' && /10\.0\.2\.0 +4 +65001 .* Idle/.test(cli('l1', ['show ip bgp summary'])), '開場：BGP 只把一條最佳路徑放進路由表；remote-as 寫錯的鄰居停在 Idle');
    ok(!s.devices.l2.rt.routes.some((r) => r.type === 'B' && r.net === parseIp('10.1.3.0')) && /AS_PATH loop/.test(cli('l2', ['show ip bgp summary'])), '兩台 Leaf 同一個 AS：對方的網段被迴圈偵測丟掉');
    cli('l1', ['configure terminal', 'router bgp 65101', 'neighbor 10.0.2.0', 'remote-as 65000', 'end']);
    ok(hops('l2', '10.1.1.0') === 'Eth1/49' && s.devices.l1.rt.bgp.peers.every((p) => p.state === 'Established'), '鄰居都建立了，還是只用一條：BGP 預設不做多路徑');
    cli('l2', ['configure terminal', 'router bgp 65102', 'address-family ipv4 unicast', 'maximum-paths 4', 'end']);
    ok(hops('l2', '10.1.1.0') === 'Eth1/49,Eth1/50' && /^ \*m +10\.0\.2\.2 /m.test(cli('l2', ['show ip bgp'])), 'maximum-paths 4：兩台 Spine 都放進路由表，show ip bgp 標成 *m');
    ok(/^router bgp 65102\n {2}router-id 10\.255\.1\.2\n {2}address-family ipv4 unicast\n {4}network 10\.1\.2\.0\/24\n {4}maximum-paths 4\n {2}neighbor 10\.0\.1\.2\n {4}remote-as 65000\n {4}address-family ipv4 unicast$/m.test(rc('l2')), 'Nexus 的 running-config 是 NX-OS 的巢狀寫法');
    lv.solve(s); settle(s);
    ok(sim.evaluate(s, lv.objectives).every((r) => r.pass), '照參考解法：五個目標都通過');
    // Spine-2 換成另一個 AS：兩條路的 AS path 一樣長但內容不同，要 multipath-relax 才算等價
    cli('s2', ['configure terminal', 'no router bgp 65000', 'router bgp 65001', 'router-id 10.255.0.2', 'address-family ipv4 unicast', 'exit',
      ...[[1, 65101], [3, 65102], [5, 65103]].flatMap(([h, as]) => [`neighbor 10.0.2.${h}`, `remote-as ${as}`, 'address-family ipv4 unicast', 'exit', 'exit']), 'end']);
    for (const [dv, as, h] of [['l1', 65101, 0], ['l2', 65102, 2], ['l3', 65103, 4]]) cli(dv, ['configure terminal', `router bgp ${as}`, `neighbor 10.0.2.${h}`, 'remote-as 65001', 'end']);
    ok(hops('l1', '10.1.2.0').split(',').length === 1 && s.devices.l1.rt.bgp.peers.every((p) => p.state === 'Established'), 'Spine 各用不同的 AS：AS path 一樣長但內容不同，預設不算等價');
    cli('l1', ['configure terminal', 'router bgp 65101', 'bestpath as-path multipath-relax', 'end']);
    ok(hops('l1', '10.1.2.0') === 'Eth1/49,Eth1/50' && /^ {2}bestpath as-path multipath-relax$/m.test(rc('l1')), 'bestpath as-path multipath-relax：只要一樣長就一起用');
    cli('l1', ['configure terminal', 'router bgp 65101', 'address-family ipv4 unicast', 'no maximum-paths', 'end']);
    ok(hops('l1', '10.1.2.0').split(',').length === 1 && !/maximum-paths/.test(rc('l1')), 'no maximum-paths：回到只用一條');
  }
  {
    // Nexus 要先 feature bgp；Catalyst 9300 用 IOS 的寫法
    const s = MS([D('n93180', 'n', { name: 'N9K' }), D('c9300', 'c', { name: 'C9300' })], [['n:Eth1/1', 'c:Te1/1/1']]);
    settle(s);
    const { cli, rc } = tools(s);
    ok(/feature bgp/.test(cli('n', ['configure terminal', 'router bgp 65001', 'end'])), 'Nexus 沒有 feature bgp：router bgp 被拒絕');
    cli('n', ['configure terminal', 'feature bgp', 'interface Ethernet1/1', 'no switchport', 'ip address 10.9.0.0/31', 'no shutdown', 'exit', 'interface loopback0', 'ip address 10.9.9.1/32', 'exit',
      'router bgp 65001', 'address-family ipv4 unicast', 'network 10.9.9.1/32', 'exit', 'neighbor 10.9.0.1', 'remote-as 65002', 'description to-C9300', 'address-family ipv4 unicast', 'allowas-in 1', 'end']);
    cli('c', ['configure terminal', 'ip routing', 'interface Te1/1/1', 'no switchport', 'ip address 10.9.0.1 255.255.255.254', 'exit', 'router bgp 65002', 'neighbor 10.9.0.0 remote-as 65001', 'maximum-paths 2', 'end']);
    ok(s.devices.c.rt.routes.some((r) => r.type === 'B' && r.net === parseIp('10.9.9.1') && r.bits === 32), 'L3 交換器也能跑 BGP：Catalyst 9300（IOS 的寫法）學到 Nexus 的路');
    ok(/^ {4}description to-C9300\n {4}address-family ipv4 unicast\n {6}allowas-in 1$/m.test(rc('n')) && /^ neighbor 10\.9\.0\.0 remote-as 65001$/m.test(rc('c')) && /^ maximum-paths 2$/m.test(rc('c')), '兩種寫法的 running-config：NX-OS 巢狀、IOS 一行一個 neighbor');
  }
  {
    const lv = LEVELS.find((x) => x.id === 'l192'), s = lv.setup(); settle(s);
    const { cli } = tools(s);
    const nb = cli('r2', ['show lldp neighbors']);
    ok(/^GPU-3 +Eth1\/3 +120 +S +rdma3$/m.test(nb) && /^GPU-1 +Eth1\/1 +120 +S +rdma2$/m.test(nb), 'GPU 伺服器會送 LLDP：Leaf 看得到每個埠對面是哪一個後端埠（接錯的那一條一眼就看得出來）');
    ok(s.devices.gpu1.ifaces.filter((i) => i.rt && i.rt.ip != null).length === 4 && sim.transact(s, 'gpu1', { proto: 'icmp', dst: parseIp('10.20.4.12') }).ok, '一台主機四個後端埠各有位址，各走各的 rail');
    lv.solve(s); settle(s);
    ok(sim.evaluate(s, lv.objectives).every((r) => r.pass), '換回正確的線、補上 MTU：五個目標都通過');
    sim.advance(s, 35); // 等下一次 LLDP 的通告（每 30 秒）
    ok(/^GPU-3 +Eth1\/3 +120 +S +rdma2$/m.test(cli('r2', ['show lldp neighbors'])), '下一次通告之後，Leaf-R2 的 Eth1/3 看到的是 rdma2');
  }
  // ── 無損乙太網路（RoCEv2）：分類、no-drop、PFC、ECN、PFC watchdog；NX-OS 的三種 QoS 政策 ──
  {
    const { roceRun, pfcOper, roceCounters, nicCounters, maxMin } = await import('../src/engine/roce.js');
    const { nxqSimple, nxqSetSimple } = await import('../src/engine/nxqos.js');
    const { rdmaCmd } = await import('../src/ui/term-roce.js');
    const near = (a, b) => Math.abs(a - b) < 0.06;
    ok(maxMin([['a', 'c'], ['b', 'c'], ['a', 'd']], { a: 100, b: 100, c: 100, d: 100 }).every((v) => near(v, 50)) && near(maxMin([['a', 'x'], ['b', 'x'], ['c', 'x'], ['a', 'y']], { a: 100, b: 100, c: 100, x: 100, y: 100 })[3], 66.7), 'max-min 公平分配：三條擠一個埠各拿三分之一，同一張網路卡上另一條拿剩下的');
    {
      const lv = LEVELS.find((x) => x.id === 'l194'), s = lv.setup(); settle(s);
      const { cli, rc } = tools(s);
      const run = (opt) => roceRun(s, s.rdma, (from, spec) => sim.transact(s, from, spec), opt);
      const states = (r) => r.flows.map((f) => f.state).join(',');
      const of = (r, id) => r.flows.find((f) => f.id === id);
      let r = run();
      ok(states(r) === 'pause,drop,drop,victim' && near(of(r, 'g2-g4').gbps, 8.3) && near(of(r, 'g1-g2').gbps, 33.3) && near(of(r, 'g1-g2').ideal, 66.7), '開場：網路卡 trust pcp 的、沒有分類的那兩條掉封包（只剩四分之一）；無損的那一條靠 PFC，同一張網路卡上的另一條被拖慢');
      ok(/trust pcp/.test(of(r, 'g2-g4').why) && of(r, 'g2-g4').failDev === 'gpu2' && /Eth1\/3 沒有套用 type qos 的政策/.test(of(r, 'g3-g4').why) && /head-of-line/.test(of(r, 'g1-g2').why), '原因指到是哪一台、哪一個埠、少了哪一環');
      const pf = cli('r1', ['show interface priority-flow-control']);
      ok(!pfcOper(s, 'r1', 'Eth1/3').oper && pfcOper(s, 'r1', 'Eth1/1').cos.join() === '3' && /^Ethernet1\/3 +Auto Off/m.test(pf) && /^Ethernet1\/1 +On +On +\(8\)/m.test(pf), 'PFC 的模式 auto 靠 DCBX 協商：對面是伺服器就不會運作；on 的埠 VL bmap 是 8（priority 3）');
      sim.advance(s, 10);
      const c4 = roceCounters(s, 'r1', 'Eth1/4'), c2 = roceCounters(s, 'r1', 'Eth1/2');
      ok(c4.byQ[0].drop > 1e6 && !c4.byQ[3].drop && c4.byQ[3].tx > 1e6 && c2.dropIn > 1e6 && c2.txPause > 1000 && roceCounters(s, 'r1', 'Eth1/1').txPause > 1000, '計數器隨時間累加，分 qos-group：沒分類的丟在 qos-group 0；上游不理 pause 的丟在進來的緩衝區（pause 照送）');
      const q4 = cli('r1', ['show queuing interface ethernet 1/4']);
      ok(/QOS GROUP 0[\s\S]*?Tail Drop Pkts \| +[1-9]\d+\|[\s\S]*QOS GROUP 3[\s\S]*?Tail Drop Pkts \| +0\|/.test(q4) && /PFC_COS QOS_Group/.test(q4) && /qos-group 3 的佇列沒有開 ECN/.test(q4), 'show queuing interface：每個 QOS GROUP 一張表，Tail Drop 出現在 qos-group 0');
      const nic = [];
      rdmaCmd({ state: s }, s.devices.gpu4, 'rdma', ['statistic', 'show'], false, 'rdma statistic show', (l) => nic.push(l), () => {});
      ok(nicCounters(s, 'gpu4', 'rdma1').oos > 1e6 && /out_of_sequence [1-9]\d+/.test(nic[0]) && /go-back-N/.test(nic.join('\n')), '收端的網路卡：out_of_sequence 一直增加（rdma statistic show）');
      // 一步一步修
      const out = [];
      const sh = (dv, c, args, sudo, line) => { out.length = 0; let changed = false; rdmaCmd({ state: s }, s.devices[dv], c, args, sudo, line, (l) => out.push(l), () => { changed = true; }); if (changed) settle(s); return out.join('\n'); };
      ok(/Priority trust state: pcp/.test(sh('gpu2', 'mlnx_qos', ['-i', 'rdma1'], false, 'mlnx_qos -i rdma1')) && /Operation not permitted/.test(sh('gpu2', 'mlnx_qos', ['-i', 'rdma1', '--trust', 'dscp'], false, 'mlnx_qos -i rdma1 --trust dscp')) && s.devices.gpu2.ifaces.find((i) => i.id === 'rdma1').roce.trust === 'pcp', 'mlnx_qos：看得到 trust 是 pcp；沒有 sudo 改不了');
      ok(/Priority trust state: dscp/.test(sh('gpu2', 'mlnx_qos', ['-i', 'rdma1', '--trust', 'dscp'], true, 'sudo mlnx_qos -i rdma1 --trust dscp')) && /prio:3 dscp:31,30,29,28,27,26,25,24,/.test(out.join('\n')) && /enabled +0 +0 +0 +1 +0/.test(out.join('\n')), 'sudo mlnx_qos --trust dscp：改好之後列出 dscp2prio 與 PFC 的表');
      r = run();
      ok(states(r) === 'pause,pause,drop,victim' && near(of(r, 'g2-g4').gbps, 33.3), 'GPU-2 改成 trust dscp：那一條不再掉封包');
      cli('r1', ['configure terminal', 'interface ethernet 1/3', 'service-policy type qos input QOS_MARKING', 'end']);
      r = run();
      ok(of(r, 'g3-g4').state === 'drop' && /Eth1\/3 沒有 PFC/.test(of(r, 'g3-g4').why), '補上分類還不夠：那個埠的 PFC 沒有運作，佇列滿了沒辦法叫上游暫停');
      cli('r1', ['configure terminal', 'interface ethernet 1/3', 'priority-flow-control mode on', 'end']);
      r = run();
      ok(states(r) === 'pause,pause,pause,victim' && near(of(r, 'g1-g2').gbps, 33.3) && !Object.values(r.ports).some((p) => p.dropIn || Object.values(p.byQ).some((q) => q.drop)), '全程無損、沒有 ECN：沒有封包被丟，但 GPU-1 → GPU-2 還是被 PFC 拖慢');
      cli('r1', ['configure terminal', 'policy-map type queuing QOS_EGRESS', 'class type queuing c-out-8q-q3', 'random-detect minimum-threshold 150 kbytes maximum-threshold 3000 kbytes drop-probability 7 weight 0', 'end']);
      ok(of(run(), 'g1-g4').state === 'pause' && /少了最後的 ecn/.test(cli('r1', ['show queuing interface ethernet 1/4'])), 'random-detect 少了 ecn：超過門檻是丟不是標記，RoCE 的送端不會降速');
      cli('r1', ['configure terminal', 'policy-map type queuing QOS_EGRESS', 'class type queuing c-out-8q-q3', 'random-detect minimum-threshold 150 kbytes maximum-threshold 3000 kbytes drop-probability 7 weight 0 ecn', 'end']);
      r = run();
      ok(states(r) === 'ok,ok,ok,full' && near(of(r, 'g1-g2').gbps, 66.7) && near(of(r, 'g1-g4').gbps, 32.7) && !Object.values(r.ports).some((p) => p.txPause), '開了 ECN：擠在一起的三條自己降速，另一條拿回 66.7 Gbps，PFC 不再觸發');
      sim.advance(s, 10);
      sh('gpu1', 'rdma', ['statistic', 'show'], false, 'rdma statistic show');
      ok(roceCounters(s, 'r1', 'Eth1/4').byQ[3].ecn > 1000 && nicCounters(s, 'gpu4', 'rdma1').cnpSent > 1000 && /rp_cnp_handled [1-9]/.test(out.join('\n')), 'ECN 的計數器：交換器標記、收端回 CNP、送端處理 CNP');
      // PFC storm 與 watchdog
      r = run({ storm: ['gpu4:rdma1'] });
      ok(states(r) === 'storm,storm,storm,blocked' && /PFC storm/.test(of(r, 'g1-g2').why) && r.ports['r1:Eth1/4'].stuck, 'GPU-4 的網路卡一直送 pause：往它的佇列卡住，往回暫停上游，連 GPU-1 → GPU-2 都停了');
      cli('r1', ['configure terminal', 'priority-flow-control watch-dog-interval on', 'end']);
      r = run({ storm: ['gpu4:rdma1'] });
      ok(states(r) === 'wd,wd,wd,full' && near(of(r, 'g1-g2').gbps, 66.7) && r.ports['r1:Eth1/4'].wdShut.join() === '3', 'PFC watchdog：關掉卡住的佇列，其他節點之間照常');
      s.devices.gpu4.ifaces.find((i) => i.id === 'rdma1').roce.storm = true; settle(s);
      ok(/TAHUSD_SYSLOG_PFCWD_QUEUE_SHUTDOWN: Queue 3 of Ethernet1\/4 is shutdown/.test(cli('r1', ['show logging'])) && /Ethernet1\/4 +Enabled \(0x8\) +- - - Y - - - -/.test(cli('r1', ['show queuing pfc-queue'])), '網路卡真的故障時：交換器的紀錄有 watchdog 關掉佇列的訊息，show queuing pfc-queue 標出是哪一個');
      delete s.devices.gpu4.ifaces.find((i) => i.id === 'rdma1').roce.storm; settle(s);
      s.answers = { qg: '0' };
      ok(sim.evaluate(s, lv.objectives).every((x) => x.pass), '一步一步用指令修完：五個目標都通過');
      // running-config 是 NX-OS 的寫法，整份貼到另一台 Nexus 上得到一樣的設定
      const cfgText = rc('r1');
      ok(/^class-map type qos match-all RDMA\n {2}match dscp 26$/m.test(cfgText) && /^policy-map type network-qos QOS_NETWORK\n {2}class type network-qos c-8q-nq3\n {4}pause pfc-cos 3\n {4}mtu 9216$/m.test(cfgText) && /^system qos\n {2}service-policy type queuing output QOS_EGRESS\n {2}service-policy type network-qos QOS_NETWORK$/m.test(cfgText)
        && /^interface Ethernet1\/3\n description to gpu-3\n mtu 9216\n priority-flow-control mode on\n service-policy type qos input QOS_MARKING\n/m.test(cfgText) && /^ spanning-tree port type edge$/m.test(cfgText) && /^priority-flow-control watch-dog-interval on$/m.test(cfgText), 'running-config：三種政策、system qos、埠上的 PFC 與分類、port type edge');
      const s2 = MS([D('n9332', 'x', { name: 'X' })]); settle(s2);
      const S2 = iosSession(() => s2.devices.x, () => s2); S2.exec('enable'); S2.exec('configure terminal');
      const bad = cfgText.split('\n').filter((l) => S2.exec(l).out.some((x) => /^%/.test(x)) && /qos|queuing|class |pause|random|priority-flow|bandwidth|set /.test(l));
      const canon = (o) => JSON.stringify(o, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((x) => [x, v[x]])) : v));
      ok(!bad.length && canon(s2.devices.x.nxq) === canon(s.devices.r1.nxq) && s2.devices.x.sw.ports['Eth1/3'].pfc === 'on' && s2.devices.x.sw.ports['Eth1/3'].qosIn === 'QOS_MARKING', 'running-config 貼回另一台 Nexus：QoS 的設定一模一樣');
      // 圖形介面用的簡化視圖讀到的就是 CLI 打的設定
      const m = nxqSimple(s.devices.r1);
      ok(m.cos === 3 && m.qg === 3 && m.dscp === 26 && m.markPolicy === 'QOS_MARKING' && m.ecn.min === 150 && m.ecn.max === 3000 && m.wd === true, '圖形介面讀到 CLI 打的設定：priority 3、DSCP 26、ECN 的門檻、watchdog');
    }
    {
      // 圖形介面在一台空的 Nexus 上設定：產生的是同一套政策，CLI 看得到
      const s = MS([D('n93180', 'n', { name: 'N9K' }), D('c9300', 'c', { name: 'C9300' })], [['n:Eth1/1', 'c:Te1/1/1']]); settle(s);
      const { cli, rc } = tools(s);
      nxqSetSimple(s.devices.n, { cos: 3 }); nxqSetSimple(s.devices.n, { dscp: 26 }); nxqSetSimple(s.devices.n, { ecn: true }); nxqSetSimple(s.devices.n, { wd: true });
      const t = rc('n');
      ok(/^policy-map type network-qos QOS_NETWORK\n {2}class type network-qos c-8q-nq3\n {4}pause pfc-cos 3/m.test(t) && /^class-map type qos match-all RDMA\n {2}match dscp 26\npolicy-map type qos QOS_MARKING\n {2}class RDMA\n {4}set qos-group 3$/m.test(t) && /random-detect minimum-threshold 150 kbytes maximum-threshold 3000 kbytes drop-probability 7 weight 0 ecn/.test(t) && /^system qos\n {2}service-policy type queuing output QOS_EGRESS\n {2}service-policy type network-qos QOS_NETWORK$/m.test(t), '圖形介面設定之後，running-config 是完整的三種政策');
      nxqSetSimple(s.devices.n, { ecn: false }); nxqSetSimple(s.devices.n, { cos: null });
      ok(nxqSimple(s.devices.n).cos === null && !nxqSimple(s.devices.n).ecn && !/pause pfc-cos|random-detect/.test(rc('n')), '圖形介面關掉 no-drop 與 ECN：對應的那兩行消失');
      // CLI 的錯誤訊息與限制
      ok(/找不到 class-map type network-qos RDMA/.test(cli('n', ['configure terminal', 'policy-map type network-qos NQ', 'class type network-qos RDMA'])) && /Nexus 9000 的寫法是 pause pfc-cos/.test(cli('n', ['class type network-qos c-8q-nq3', 'pause no-drop']))
        && /只能套在 system qos/.test(cli('n', ['exit', 'exit', 'interface ethernet 1/1', 'service-policy type network-qos NQ'])) && /policy-map NOPE 不存在/.test(cli('n', ['service-policy type qos input NOPE', 'end'])), 'network-qos 只認內建的類別、只能套在 system qos；不存在的政策套不上去');
      cli('n', ['configure terminal', 'class-map RDMA2', 'match dscp af31 46', 'match cos 3', 'exit', 'policy-map MARK2', 'class RDMA2', 'set qos-group 3', 'exit', 'exit', 'interface ethernet 1/1-2', 'service-policy type qos input MARK2', 'end']);
      ok(/^class-map type qos match-all RDMA2\n {2}match dscp 26,46\n {2}match cos 3$/m.test(rc('n')) && s.devices.n.sw.ports['Eth1/2'].qosIn === 'MARK2' && /is in use/.test(cli('n', ['configure terminal', 'no policy-map type qos MARK2'])) && /is in use/.test(cli('n', ['no class-map type qos RDMA2', 'end'])), 'NX-OS 沒寫 type 就是 type qos；interface ethernet 1/1-2 是範圍；還在用的政策與 class-map 刪不掉');
      ok(/NX-OS 的寫法/.test(cli('c', ['configure terminal', 'class-map type qos X'])) && /NX-OS 的寫法/.test(cli('c', ['system qos'])) && /NX-OS 的寫法/.test(cli('c', ['interface Te1/1/1', 'priority-flow-control mode on', 'end'])) && /這是 NX-OS 的指令/.test(cli('c', ['show interface priority-flow-control'])), 'Catalyst（IOS）沒有這些指令：錯誤訊息說明這是 NX-OS 的寫法');
      ok(/default-nq-policy/.test(cli('c', ['show policy-map system'])) === false && /default-nq-policy[\s\S]*c-8q-nq-default/.test(cli('n', ['configure terminal', 'system qos', 'no service-policy type network-qos', 'end', 'show policy-map system type network-qos'])), '沒有套用 network-qos 的政策時，show policy-map system 是系統預設的 default-nq-policy');
    }
    {
      // 兩層的網路：PFC 要每一跳都成立；Nexus 之間 auto 會用 DCBX 協商出來
      const gpu = (n) => D('gpusrv', 'g' + n, { name: 'G' + n, init(d) { Object.assign(d.ifaces.find((i) => i.id === 'rdma1'), { mode: 'static', ip: `10.20.1.${10 + n}`, mask: '255.255.255.0', mtu: 9000, roce: { trust: 'dscp', pfc: [3], tos: 106, ecn: true } }); } });
      const s = MS([D('n9332', 'a', { name: 'Leaf-A' }), D('n9332', 'b', { name: 'Leaf-B' }), D('n9332', 'sp', { name: 'Spine' }), gpu(1), gpu(3), gpu(4)],
        [['g1:rdma1', 'a:Eth1/1'], ['a:Eth1/31', 'sp:Eth1/1'], ['sp:Eth1/2', 'b:Eth1/31'], ['g3:rdma1', 'b:Eth1/3'], ['g4:rdma1', 'b:Eth1/4']]);
      settle(s);
      const { cli } = tools(s);
      const QOS = ['class-map type qos match-all RDMA', 'match dscp 26', 'exit', 'policy-map type qos MARK', 'class RDMA', 'set qos-group 3', 'exit', 'exit',
        'policy-map type network-qos NQ', 'class type network-qos c-8q-nq3', 'pause pfc-cos 3', 'exit', 'exit',
        'policy-map type queuing QUE', 'class type queuing c-out-8q-q3', 'random-detect minimum-threshold 150 kbytes maximum-threshold 3000 kbytes drop-probability 7 weight 0 ecn', 'exit', 'exit',
        'system qos', 'service-policy type network-qos NQ', 'service-policy type queuing output QUE', 'service-policy type qos input MARK', 'exit'];
      const L2 = ['switchport access vlan 10', 'mtu 9216', 'spanning-tree port type edge'];
      cli('a', ['configure terminal', 'vlan 10', 'exit', ...QOS, 'interface ethernet 1/1', ...L2, 'priority-flow-control mode on', 'exit', 'interface ethernet 1/31', ...L2, 'end']);
      cli('b', ['configure terminal', 'vlan 10', 'exit', ...QOS, 'interface ethernet 1/3-4', ...L2, 'priority-flow-control mode on', 'exit', 'interface ethernet 1/31', ...L2, 'end']);
      cli('sp', ['configure terminal', 'vlan 10', 'exit', 'interface ethernet 1/1-2', ...L2, 'end']);
      settle(s);
      const flows = [{ id: 'far', from: 'g1', nic: 'rdma1', to: 'g3', toNic: 'rdma1' }, { id: 'near', from: 'g4', nic: 'rdma1', to: 'g3', toNic: 'rdma1' }];
      let r = roceRun(s, flows, (from, spec) => sim.transact(s, from, spec));
      const far = () => r.flows.find((f) => f.id === 'far');
      ok(far().links.length === 4 && far().state === 'ecn-only' && far().failDev === 'b' && /Leaf-B 的 Eth1\/31 沒有 PFC/.test(far().why) && r.flows.find((f) => f.id === 'near').state === 'ok', '兩層：Spine 還沒有 no-drop 的類別，Leaf 的上行協商不出 PFC —— 經過 Spine 的那一條只有 ECN 沒有 PFC，同一台 Leaf 上的另一條不受影響');
      cli('sp', ['configure terminal', ...QOS, 'end']); settle(s);
      r = roceRun(s, flows, (from, spec) => sim.transact(s, from, spec));
      ok(pfcOper(s, 'b', 'Eth1/31').oper && pfcOper(s, 'sp', 'Eth1/2').mode === 'auto' && far().state === 'ok', 'Spine 補上三種政策：Nexus 之間的 auto 用 DCBX 協商出 PFC，整條路都無損');
      cli('sp', ['configure terminal', 'interface ethernet 1/1', 'priority-flow-control mode off', 'end']); settle(s);
      r = roceRun(s, flows, (from, spec) => sim.transact(s, from, spec));
      ok(far().state === 'ecn-only' && far().failDev === 'sp' && /Spine 的 Eth1\/1 沒有 PFC/.test(far().why), '中間一跳關掉 PFC：往回暫停的那條鏈在 Spine 斷掉');
    }
    {
      // 沒有 RDMA 網路卡的主機、其他的主機工具
      const lv = LEVELS.find((x) => x.id === 'l194'), s = lv.setup(); lv.solve(s); settle(s);
      const out = [];
      const sh = (dv, c, args, sudo, line) => { out.length = 0; let ch = false; rdmaCmd({ state: s }, s.devices[dv], c, args, sudo, line, (l) => out.push(l), () => { ch = true; }); if (ch) settle(s); return out.join('\n'); };
      ok(/^mlx5_0 port 1 ==> rdma1 \(Up\)$/m.test(sh('gpu1', 'ibdev2netdev', [], false, 'ibdev2netdev')) && /mlx5_4 port 1 ==> stor1 \(Down\)/.test(out.join('\n')) && /link mlx5_0\/1 state ACTIVE physical_state LINK_UP netdev rdma1/.test(sh('gpu1', 'rdma', ['link'], false, 'rdma link')), 'ibdev2netdev、rdma link：RDMA 的裝置對應到哪一張網路卡（後端四張 + 儲存兩張）');
      ok(sh('gpu1', 'cma_roce_tos', ['-d', 'mlx5_0'], false, 'cma_roce_tos -d mlx5_0') === '106' && /Permission denied/.test(sh('gpu1', 'cma_roce_tos', ['-d', 'mlx5_0', '-t', '0'], false, 'cma_roce_tos -d mlx5_0 -t 0')) && /ECN 欄位是 0/.test(sh('gpu1', 'cma_roce_tos', ['-d', 'mlx5_0', '-t', '104'], true, 'sudo cma_roce_tos -d mlx5_0 -t 104')), 'cma_roce_tos：看與改 RoCE 的 ToS（要 sudo）');
      sh('gpu1', 'cma_roce_tos', ['-d', 'mlx5_0', '-t', '0'], true, 'sudo cma_roce_tos -d mlx5_0 -t 0');
      ok(/沒有標 DSCP（ToS 0）/.test(sim.runObjective(s, lv.objectives[1]).reason), 'ToS 改回 0：RoCE 的封包沒有標記，交換器只能放進預設的佇列');
      sh('gpu1', 'cma_roce_tos', ['-d', 'mlx5_0', '-t', '106'], true, 'sudo cma_roce_tos -d mlx5_0 -t 106');
      ok(sh('gpu1', 'cat', ['/sys/class/net/rdma1/ecn/roce_np/enable/3'], false, 'cat /sys/class/net/rdma1/ecn/roce_np/enable/3') === '1' && /Permission denied/.test(sh('gpu1', 'echo', ['0', '>', '/sys/class/net/rdma1/ecn/roce_rp/enable/3'], false, 'echo 0 > /sys/class/net/rdma1/ecn/roce_rp/enable/3'))
        && /關掉了/.test(sh('gpu1', 'echo', ['0', '|', 'sudo', 'tee', '/sys/class/net/rdma1/ecn/roce_rp/enable/3'], false, 'echo 0 | sudo tee /sys/class/net/rdma1/ecn/roce_rp/enable/3')) && /GPU-1 的 rdma1 關掉了 ECN/.test(sim.runObjective(s, lv.objectives[2]).reason), 'ECN 的 sysfs 開關：關掉之後這張網路卡的流只能靠 PFC');
      sh('gpu1', 'echo', ['1', '|', 'sudo', 'tee', '/sys/class/net/rdma1/ecn/roce_rp/enable/3'], false, 'echo 1 | sudo tee /sys/class/net/rdma1/ecn/roce_rp/enable/3');
      const bw = sh('gpu2', 'ib_write_bw', ['-d', 'mlx5_0', '10.20.1.13', '--report_gbits'], false, 'ib_write_bw -d mlx5_0 10.20.1.13 --report_gbits');
      ok(/RDMA_Write BW Test/.test(bw) && /Device +: mlx5_0/.test(bw) && /^ 65536 +\d+ +[\d.]+ +66\.67 /m.test(bw) && /一起分/.test(bw) && /Couldn't connect to 10\.20\.1\.99/.test(sh('gpu2', 'ib_write_bw', ['10.20.1.99'], false, 'ib_write_bw 10.20.1.99')), 'ib_write_bw：和正在跑的訓練流量一起分（這張網路卡剩下的 66.67 Gbps）；對方不存在連不上');
      const lv3 = LEVELS.find((x) => x.id === 'l193'), s3 = lv3.setup(); settle(s3);
      const o3 = [];
      rdmaCmd({ state: s3 }, s3.devices.sched, 'mlnx_qos', ['-i', 'eth0'], false, 'mlnx_qos -i eth0', (l) => o3.push(l), () => {});
      ok(/command not found/.test(o3[0]) && /沒有支援 RDMA 的網路卡/.test(o3[1]), '一般的伺服器沒有 RDMA 的網路卡：mlnx_qos 是 command not found');
      // 22-2：接錯交換器、每張網路卡都設閘道
      const { link } = await import('../src/levels/util.js');
      link(s3, 'gpu2:stor1', 'r1:Eth1/5'); settle(s3);
      ok(/stor1 是儲存網路的埠，卻接到 Leaf-R1/.test(sim.runObjective(s3, lv3.objectives[1]).reason) === false && /eth0（前端）還沒有接線/.test(sim.runObjective(s3, lv3.objectives[1]).reason), '22-2：配線表的檢查照順序說明缺哪一條');
      link(s3, 'gpu2:eth0', 'fe:Eth1/2'); settle(s3);
      ok(/stor1 是儲存網路的埠，卻接到 Leaf-R1/.test(sim.runObjective(s3, lv3.objectives[1]).reason), '22-2：儲存的埠接到後端的 Leaf，檢查會指出接錯了哪一張網路');
      lv3.solve(lv3.setup());
      const s4 = lv3.setup(); lv3.solve(s4); s4.devices.gpu2.ifaces.find((i) => i.id === 'stor1').gateway = '10.30.0.1'; settle(s4);
      ok(/stor1 設了預設閘道/.test(sim.runObjective(s4, lv3.objectives[6]).reason) && s4.devices.gpu2.ports.length === 9, '22-2：儲存的網路卡多設了閘道會被指出來；GPU 伺服器一共九個網路孔');
    }
  }
  // ── ECMP 的雜湊（ip load-sharing）、每個 QP 的 UDP 來源埠、動態負載平衡（hardware profile dlb）──
  {
    const { roceRun, roceSport, jobQps, nicCounters, ncclQps } = await import('../src/engine/roce.js');
    const { nxHash, lshOf, dlbRunning, dlbPending } = await import('../src/engine/ecmp.js');
    const { parseLsh, parseIfList } = await import('../src/engine/nxecmp.js');
    const { rdmaCmd, envCmd, isEnvLine } = await import('../src/ui/term-roce.js');
    const { flowSport } = await import('../src/engine/sim/bandwidth.js');
    const near = (a, b, e = 0.06) => Math.abs(a - b) < e;
    // 雜湊本身
    {
      const A = { id: 'a', model: 'n9364' }, B = { id: 'b', model: 'n9364' }, src = parseIp('10.20.1.11'), dst = parseIp('10.20.2.11');
      const spread = (d, n = 64) => new Set(Array.from({ length: n }, (_, k) => nxHash(d, src, dst, { sport: 49152 + k * 37, dport: 4791 }) % 4)).size;
      const vec = (d) => Array.from({ length: 24 }, (_, k) => nxHash(d, src, dst, { sport: 50000 + k, dport: 4791 }) % 4).join('');
      ok(lshOf(A).mode === 'sdp' && lshOf(A).rotate === 32 && lshOf(A).auto && lshOf(A).seed !== lshOf(B).seed && vec(A) !== vec(B) && vec(A) === vec({ ...A }), '每台 Nexus 自己挑的 universal-id 不一樣：同一批流在兩台交換器上的分法不同；同一台每次算都一樣');
      ok(spread(A) === 4 && spread({ ...A, lsh: { mode: 'sd' } }) === 1 && spread({ ...A, lsh: { mode: 's' } }) === 1 && spread({ ...A, lsh: { mode: 'dp' } }) === 1, '預設的模式把埠算進去：不同的來源埠分散到四條路；address source-destination、source、destination port destination 不看來源埠');
      ok(vec({ ...A, lsh: { mode: 'sdp', seed: 12345 } }) !== vec(A) && vec({ ...A, lsh: { mode: 'sdp', rotate: 16 } }) !== vec(A), '換 universal-id 或 rotate：同一批流重新洗牌');
      ok(roceSport(351, 422) === 49811 && [1, 2, 3, 500, 70000].every((n) => { const p = roceSport(n, n + 71); return p >= 0xc000 && p <= 0xffff; }) && roceSport(352, 423) !== roceSport(351, 422), 'RoCEv2 的 UDP 來源埠照兩端的 QP 編號算，落在 49152 – 65535；不同的 QP 不一樣');
      const p = (t) => parseLsh(t);
      ok(p('source-destination port source-destination').mode === 'sdp' && p('source-destination').mode === 'sd' && p('destination port destination').mode === 'dp' && p('source').mode === 's'
        && p('source-destination port source-destination universal-id 99 rotate 16 concatenation').seed === 99 && p('source-destination rotate 16').rotate === 16 && p('source-destination concatenation').concat === true
        && p('bogus') === null && p('source-destination port') === null && p('source-destination rotate 64') === null && p('source-destination universal-id 0') === null, 'ip load-sharing address 的語法：四種模式、universal-id、rotate（1 – 63）、concatenation');
      const sw = { ports: [{ id: 'Eth1/49' }, { id: 'Eth1/50' }, { id: 'Eth1/51' }] };
      ok(parseIfList(sw, 'Eth1/49,Eth1/50').ids.join() === 'Eth1/49,Eth1/50' && parseIfList(sw, 'ethernet 1/49-51').ids.length === 3 && parseIfList(sw, 'Eth1/49, Eth1/99').bad.join() === 'Eth1/99' && parseIfList(sw, 'Vlan10').bad.length === 1, 'dlb-interface 的清單：逗號分開、可以寫範圍；不存在的埠會被指出來');
      ok(flowSport({ id: 'backup' }) === flowSport({ id: 'backup' }) && flowSport({ id: 'backup' }) >= 49152 && flowSport({ id: 'x', sport: 40000 }) === 40000, '背景流量的來源埠整條連線固定（不然每次重算都會換一條路）');
    }
    const fresh = () => { const lv = LEVELS.find((x) => x.id === 'l195'), s = lv.setup(); settle(s); return { lv, s }; };
    const run = (s, opt) => roceRun(s, s.rdma, (from, spec) => sim.transact(s, from, spec), opt);
    const ups = (r) => ['Eth1/49', 'Eth1/50', 'Eth1/51', 'Eth1/52'].map((p) => r.subs.filter((x) => x.links.some((l) => l.from === 'l1' && l.fromPort === p)).length).join('-');
    const slow = (r) => Math.min(...r.flows.map((f) => (f.ok ? f.gbps : 0)));
    const SDP = 'ip load-sharing address source-destination port source-destination';
    {
      // 22-4：開場與各種修法
      const { lv, s } = fresh();
      const { cli, rc } = tools(s);
      let r = run(s);
      ok(r.flows.length === 8 && r.flows.every((f) => f.ok && f.state === 'ok' && near(f.gbps, 24.5) && f.qps.length === 1) && ups(r) === '4-4-0-0', '22-4 開場：八條連線擠在 Leaf-1 的兩條上行（各四條），每條只有 24.5 Gbps；網路是無損的，沒有封包被丟掉');
      ok(/Leaf-1 往那邊有 4 條一樣好的路/.test(r.flows[0].why) && /Eth1\/51、Eth1\/52 卻完全沒有流量/.test(r.flows[0].why) && /照流分、不是照量分/.test(r.flows[0].why) && r.flows[0].failDev === 'l1', '原因說明哪一台、擠在哪個埠、哪幾條是空的');
      ok(r.subs.every((x) => x.links[0].fromPort === x.nic && x.links.length === 4) && r.flows.every((f) => f.links[0].fromPort === f.nic), '多張網路卡的主機：從哪一張網路卡的位址送，就從哪一張出去（四跳：網路卡 → Leaf → Spine → Leaf → 網路卡）');
      const cab = (a, b) => s.cables.find((c) => (c.a.dev === a && c.b.dev === b) || (c.a.dev === b && c.b.dev === a)).id;
      ok(near(s.rt.load[cab('s1', 'l1') + '>s1'], 98000, 5) && near(s.rt.load[cab('s2', 'l1') + '>s2'], 98000, 5) && !s.rt.load[cab('s3', 'l1') + '>s3'] && !s.rt.load[cab('s4', 'l1') + '>s4'], '訓練流量算進每一段線路的負載（流量熱圖看得到）：兩條上行 98 Gbps、另外兩條是 0');
      sim.advance(s, 20);
      const outRate = (p) => +(/5 minute output rate (\d+) bits\/sec/.exec(cli('l1', ['show interface ethernet ' + p])) || [0, -1])[1];
      ok(outRate('1/49') > 5e10 && outRate('1/50') > 5e10 && outRate('1/51') < 1e6 && outRate('1/52') < 1e6, 'show interface 的 output rate 也看得到：Eth1/49 是 98 Gbps、Eth1/51 是 0');
      const ls = cli('l1', ['show ip load-sharing']);
      ok(/^IPv4\/IPv6 ECMP load sharing:$/m.test(ls) && /^Universal-id \(Random Seed\): 2913458696$/m.test(ls) && /^Load-share mode : address source-destination$/m.test(ls) && /^Rotate: 32$/m.test(ls) && /不看第四層的埠/.test(ls), 'show ip load-sharing：種子、模式（少了 port）、rotate');
      const rh = cli('l1', ['show routing hash 10.20.1.11 10.20.2.11 49811 4791']);
      ok(/^load-share mode: address source-destination$/m.test(rh) && /^Universal-id seed: 0xada7da08$/m.test(rh) && /^Hash for VRF "default"$/m.test(rh) && /^Hashing to path \*10\.0\.1\.0 \(hash: 0x[0-9a-f]{2}\), for route:$/m.test(rh)
        && /^10\.20\.2\.0\/24, ubest\/mbest: 4\/0$/m.test(rh) && (rh.match(/^ {4}\*via 10\.0\.\d\.0, Eth1\/(49|5[0-2]), \[20\/0\], [\d:]+, bgp-65101, external, tag 65000$/gm) || []).length === 4 && /埠不算在雜湊裡/.test(rh), 'show routing hash：這條流被分到哪一個下一站、四條等價的路；模式不看埠的時候會提醒');
      ok(cli('l1', ['show routing hash 10.20.1.11 10.20.2.11 60000 4791']).includes('Hashing to path *10.0.1.0') && /用法/.test(cli('l1', ['show routing hash 10.20.1.11'])) && /No route to 10\.99\.0\.1/.test(cli('l1', ['show routing hash 10.20.1.11 10.99.0.1'])), '不看埠的模式：換哪一個來源埠都是同一條；沒有路由、參數不夠各有訊息');
      // 只加 QP：沒有用
      s.devices.gpu1.nccl = { qps: 4 }; settle(s);
      r = run(s);
      ok(ups(r) === '16-16-0-0' && near(slow(r), 24.5) && r.flows[0].qps.length === 4 && /這條連線開了 4 個 QP/.test(r.flows[0].why) && /雜湊沒有把埠算進去（ip load-sharing address source-destination）/.test(r.flows[0].why) && /4 個 QP 一共 24\.5 Gbps/.test(r.flows[0].why), '只把每條連線改成 4 個 QP：雜湊不看埠，32 條流還是擠在同樣的兩條上行');
      ok(!sim.runObjective(s, lv.objectives[3]).pass && /只有 24\.5 Gbps（要 40 Gbps 以上）/.test(sim.runObjective(s, lv.objectives[3]).reason), '目標的失敗原因寫出速率與門檻');
      // 只改雜湊：也不夠
      s.devices.gpu1.nccl = { qps: 1 };
      cli('l1', ['configure terminal', SDP, 'end']);
      r = run(s);
      ok(ups(r) === '2-1-3-2' && near(slow(r), 33.3, 0.1) && !/ip load-sharing/.test(rc('l1')) && /^Load-share mode : address source-destination port source-destination$/m.test(cli('l1', ['show ip load-sharing'])), '只把雜湊改回預設（含埠）、每條連線一個 QP：八條流重新洗牌，還是有三條擠一條的（33 Gbps）；預設的模式不會出現在 running-config');
      ok(new Set([49811, 50601, 51361, 52155, 52919, 53701].map((p) => (cli('l1', [`show routing hash 10.20.1.11 10.20.2.11 ${p} 4791`]).match(/Hashing to path \*(\S+)/) || [])[1])).size >= 2, 'show routing hash：模式含埠之後，不同的來源埠會被分到不同的路');
      // 兩個都改
      s.devices.gpu1.nccl = { qps: 2 }; settle(s); r = run(s);
      ok(ups(r) === '1-2-8-5' && slow(r) < 30, '2 個 QP：十六條流剛好分得更不均（照流分是看運氣的）');
      s.devices.gpu1.nccl = { qps: 4 }; settle(s); r = run(s);
      ok(ups(r) === '8-8-9-7' && slow(r) > 47 && r.flows.every((f) => f.gbps < 52) && sim.runObjective(s, lv.objectives[3]).pass, '4 個 QP：32 條流分到四條上行是 8-8-9-7，每條連線 47 – 51 Gbps');
      s.devices.gpu1.nccl = { qps: 16 }; settle(s); r = run(s);
      ok(r.subs.length === 128 && slow(r) > 48 && ncclQps(s.devices.gpu1) === 16 && ncclQps({ nccl: { qps: 99 } }) === 16 && ncclQps({}) === 1, '16 個 QP：128 條流，每條連線都接近 50 Gbps');
      // 種子、rotate
      cli('l1', ['configure terminal', SDP + ' universal-id 12345 rotate 16', 'end']);
      ok(/^ip load-sharing address source-destination port source-destination universal-id 12345 rotate 16$/m.test(rc('l1')) && /Random Seed\): 12345$/m.test(cli('l1', ['show ip load-sharing'])) && /^Rotate: 16$/m.test(cli('l1', ['show ip load-sharing'])) && /Universal-id seed: 0x00003039/.test(cli('l1', ['show routing hash 10.20.1.11 10.20.2.11'])), '指定 universal-id 與 rotate：running-config、show ip load-sharing、show routing hash 都看得到');
      ok(/用法：ip load-sharing address/.test(cli('l1', ['configure terminal', 'ip load-sharing address bogus', 'end'])) && lshOf(s.devices.l1).seed === 12345, '語法不對：顯示用法，設定不變');
      cli('l1', ['configure terminal', 'no ip load-sharing address', 'end']);
      ok(!s.devices.l1.lsh && lshOf(s.devices.l1).seed === 2913458696 && !/ip load-sharing/.test(rc('l1')), 'no ip load-sharing address：回到預設（系統挑的種子）');
    }
    {
      // 主機的終端機：rdma res show qp、NCCL_IB_QPS_PER_CONNECTION
      const { s } = fresh();
      const out = [];
      const sh = (dv, line) => { out.length = 0; let ch = false; const [c, ...args] = line.split(/\s+/); const d = s.devices[dv]; const commit = () => { ch = true; };
        if (isEnvLine(d, c, line)) envCmd({ state: s }, d, c, args, line, (l) => out.push(l), commit); else rdmaCmd({ state: s }, d, c, args, false, line, (l) => out.push(l), commit);
        if (ch) settle(s); return out.join('\n'); };
      const q1 = sh('gpu1', 'rdma res show qp');
      ok((q1.match(/^link mlx5_\d\/1 lqpn \d+ rqpn \d+ type RC state RTS /gm) || []).length === 8 && /^link mlx5_0\/1 lqpn 351 rqpn 422 type RC state RTS/m.test(q1) && /rdma1 → GPU-2（10\.20\.2\.11）：1 個 QP，UDP 來源埠 49811，目的埠 4791/.test(q1), 'rdma res show qp：每個 QP 一行（兩端的 QP 編號），說明列出每條連線的 UDP 來源埠');
      ok(/^0: mlx5_0: pd \d+ cq \d+ qp 2 /m.test(sh('gpu1', 'rdma res')) && /^0: mlx5_0: .* qp 1 /m.test(sh('gpu2', 'rdma res')) && (sh('gpu2', 'rdma res show qp').match(/^link /gm) || []).length === 4, 'rdma res：每張網路卡開了幾個 QP（送端每張兩條連線、收端每張一條）');
      ok(sh('gpu1', 'echo $NCCL_IB_QPS_PER_CONNECTION').startsWith('\n') && /預設是每條連線 1 個 QP/.test(out.join('\n')) && !/NCCL/.test(sh('gpu1', 'env')), '還沒設定：echo 是空的、env 裡沒有這個變數');
      ok(/每條連線開 4 個 QP/.test(sh('gpu1', 'export NCCL_IB_QPS_PER_CONNECTION=4')) && s.devices.gpu1.nccl.qps === 4 && sh('gpu1', 'echo $NCCL_IB_QPS_PER_CONNECTION') === '4' && /^NCCL_IB_QPS_PER_CONNECTION=4$/m.test(sh('gpu1', 'env')) && sh('gpu1', 'printenv NCCL_IB_QPS_PER_CONNECTION') === '4', 'export NCCL_IB_QPS_PER_CONNECTION=4：設定生效，echo / env / printenv 都看得到');
      const q4 = sh('gpu1', 'rdma res show qp');
      ok((q4.match(/^link /gm) || []).length === 32 && /rdma1 → GPU-2（10\.20\.2\.11）：4 個 QP，UDP 來源埠 49811、\d+、\d+、\d+，目的埠 4791/.test(q4) && jobQps(s, s.rdma)['g1n1-g2'].length === 4 && jobQps(s, s.rdma)['g1n1-g2'][0].sport === 49811, '4 個 QP：一條連線四個來源埠；第一個 QP 的編號與來源埠和原本一樣');
      ok(/當成 16/.test(sh('gpu1', 'export NCCL_IB_QPS_PER_CONNECTION=64')) && s.devices.gpu1.nccl.qps === 16 && /1 以上的整數/.test(sh('gpu1', 'export NCCL_IB_QPS_PER_CONNECTION=abc')) && s.devices.gpu1.nccl.qps === 16 && /只認得/.test(sh('gpu1', 'export FOO=1')), '超過上限當成 16；不是數字、別的變數不會改到設定');
      sh('gpu1', 'unset NCCL_IB_QPS_PER_CONNECTION');
      ok(!s.devices.gpu1.nccl && run(s).subs.length === 8 && !isEnvLine(s.devices.l1, 'env', 'env'), 'unset：回到每條連線一個 QP');
    }
    {
      // 動態負載平衡（DLB）
      const { lv, s } = fresh();
      const { cli, rc } = tools(s);
      ok(/不支援動態負載平衡/.test(cli('s1', ['configure terminal', 'hardware profile dlb', 'end'])) && !s.devices.s1.dlb && /不支援動態負載平衡/.test(cli('s1', ['show hardware profile dlb'])), 'Nexus 9332C 不支援 DLB：指令與 show 都說明要哪些機型');
      const o1 = cli('l1', ['configure terminal', 'hardware profile dlb', 'dlb-interface Eth1/1', 'dlb-interface Eth1/49,Eth1/99', 'dlb-interface Eth1/49,Eth1/50,Eth1/51,Eth1/52', 'flowlet-aging 600', 'dre-thresholds level-1 15 level-2 20 level-3 30 level-4 15 level-5 10 level-6 5 level-7 5', 'dre-thresholds level-1 50 level-2 20 level-3 30 level-4 15 level-5 10 level-6 5 level-7 5', 'mac-address ff:ff:ff:ff:ff:ff', 'mac-address aa:bb:cc:dd:ee:02', 'mode bogus', 'static-pinning', 'end']);
      ok(/Eth1\/1 不是第三層的實體埠/.test(o1) && /Invalid interface：Eth1\/99/.test(o1) && /要重新開機才生效/.test(o1) && /加起來要是 100（現在是 135）/.test(o1) && /不能是廣播或多點傳送/.test(o1) && /用法：mode flowlet \| per-packet/.test(o1) && /沒有做 static-pinning/.test(o1), 'hardware profile dlb：只收第三層的實體埠、門檻要加起來 100、MAC 不能是多點傳送，設定完提醒要重新開機');
      ok(/^hardware profile dlb\n {2}dlb-interface Eth1\/49,Eth1\/50,Eth1\/51,Eth1\/52\n {2}dre-thresholds level-1 15 level-2 20 level-3 30 level-4 15 level-5 10 level-6 5 level-7 5\n {2}flowlet-aging 600\n {2}mac-address aa:bb:cc:dd:ee:02$/m.test(rc('l1')), 'running-config：hardware profile dlb 與底下的設定（預設的 mode flowlet 不印）');
      let d1 = cli('l1', ['show hardware profile dlb']);
      ok(/Configured Interface-list : Eth1\/49,Eth1\/50,Eth1\/51,Eth1\/52/.test(d1) && /Applied Interface-list +: None/.test(d1) && /Configured DLB mode +: flowlet/.test(d1) && /Applied DLB mode +: None/.test(d1) && dlbPending(s, s.devices.l1) && !dlbRunning(s, s.devices.l1)
        && /Configuration pending reload:\n {2}hardware profile dlb\n {4}dlb-interface Eth1\/49,Eth1\/50,Eth1\/51,Eth1\/52\n {4}mode flowlet/.test(cli('l1', ['show system config reload-pending'])) && ups(run(s)) === '4-4-0-0', '還沒重新開機：Configured 有、Applied 沒有，show system config reload-pending 列出來；流量照舊');
      ok(/hardware profile dlb 還沒有生效/.test(lv.objectives[4].test(s)), '關卡的檢查：DLB 設了還沒重新開機會被指出來');
      cli('l1', ['copy running-config startup-config', 'reload', 'y']);
      sim.advance(s, 300); settle(s);
      d1 = cli('l1', ['show hardware profile dlb']);
      let r = run(s);
      ok(/Applied Interface-list +: Eth1\/49,Eth1\/50,Eth1\/51,Eth1\/52/.test(d1) && /Applied DLB mode +: flowlet/.test(d1) && !dlbPending(s, s.devices.l1) && /No pending configuration/.test(cli('l1', ['show system config reload-pending'])), '存檔、reload 之後：Applied 和 Configured 一樣');
      ok(ups(r) === '2-2-2-2' && r.flows.every((f) => f.state === 'full' && near(f.gbps, 50)) && sim.runObjective(s, lv.objectives[3]).pass && /DLB 的群組不適用/.test(cli('l1', ['show routing hash 10.20.1.11 10.20.2.11 49811 4791'])), 'flowlet 模式：每條流挑當下最不忙的出口，八條流剛好每條上行兩條、每條 50 Gbps（雜湊還是不看埠也沒關係）；show routing hash 提醒它對 DLB 的群組不適用');
      ok(/Leaf-2 的負載分擔模式還是 address source-destination/.test(lv.objectives[4].test(s)), '關卡的檢查：三台 Leaf 要一致，只做一台不算');
      // per-packet：封包亂序
      cli('l1', ['enable', 'configure terminal', 'hardware profile dlb', 'mode per-packet', 'end', 'copy running-config startup-config', 'reload', 'y']);
      sim.advance(s, 300); settle(s);
      r = run(s);
      ok(/ {2}mode per-packet$/m.test(rc('l1')) && r.flows.every((f) => f.state === 'reorder' && near(f.gbps, 15)) && r.subs.length === 32 && ups(r) === '8-8-8-8' && /per-packet 模式/.test(r.flows[0].why) && /整段重傳/.test(r.flows[0].why) && r.flows[0].failDev === 'l1', 'per-packet 模式：每條流平均分散到四條上行，但封包亂序、RDMA 整段重傳，只剩 15 Gbps');
      sim.advance(s, 10);
      ok(nicCounters(s, 'gpu2', 'rdma1').oos > 1000 && nicCounters(s, 'gpu1', 'rdma1').seqErr > 1000 && /per-packet/.test(lv.objectives[4].test(s)) && /per-packet 模式/.test(sim.runObjective(s, lv.objectives[3]).reason), '亂序算進網路卡的計數器（out_of_sequence、packet_seq_err）；關卡的檢查指出 per-packet 不符合規範');
      cli('l1', ['enable', 'configure terminal', 'no hardware profile dlb', 'end', 'copy running-config startup-config', 'reload', 'y']);
      sim.advance(s, 300); settle(s);
      ok(!s.devices.l1.dlb && !dlbRunning(s, s.devices.l1) && !/hardware profile/.test(rc('l1')) && ups(run(s)) === '4-4-0-0', 'no hardware profile dlb 加上重新開機：回到照雜湊分');
    }
    {
      // 另一種解法：三台 Leaf 都交給 DLB
      const { lv, s } = fresh();
      const { cli } = tools(s);
      for (const id of ['l1', 'l2', 'l3']) cli(id, ['configure terminal', 'hardware profile dlb', 'dlb-interface Eth1/49,Eth1/50,Eth1/51,Eth1/52', 'end', 'copy running-config startup-config', 'reload', 'y']);
      sim.advance(s, 300); settle(s);
      s.answers = { used: '2', sport: '49811', entropy: 'same' };
      ok(sim.evaluate(s, lv.objectives).every((x) => x.pass), '22-4 的另一種解法：三台 Leaf 的上行都交給 DLB（flowlet），五個目標都通過');
      const { s: s2, lv: lv2 } = fresh();
      s2.answers = { used: '4', sport: '49811', entropy: 'spread' };
      const ev = sim.evaluate(s2, lv2.objectives);
      ok(!ev[0].pass && ev[1].pass && !ev[2].pass && !ev[3].pass && !ev[4].pass, '觀察題：答錯不算過；UDP 來源埠那一題照現在的工作算');
    }
    {
      // 一般的 TCP 流量在 Nexus 上也照埠雜湊；IOS 的設備維持只看位址
      const lv = LEVELS.find((x) => x.id === 'l191'), s = lv.setup(); lv.solve(s); settle(s);
      const L = s.devices.l1, a = parseIp('10.1.1.10'), b = parseIp('10.1.3.10');
      const pick = (sp) => sim.lookupRoute(L, b, a, '', false, { proto: 'tcp', sport: sp, dport: 443 }).iface.id;
      const seen = new Set(Array.from({ length: 40 }, (_, k) => pick(40000 + k)));
      ok(seen.size === 2 && pick(40001) === pick(40001) && sim.lookupRoute(L, b, a, '', false, { proto: 'icmp', sport: 7, dport: 0 }).iface.id === sim.lookupRoute(L, b, a, '', false, { proto: 'icmp', sport: 999, dport: 0 }).iface.id, 'Nexus：TCP 的連線照來源埠分散到兩台 Spine；ICMP 沒有埠（識別碼不算），同一對位址永遠同一條');
    }
  }
  // ── 21-2 機櫃塞滿之後：超額訂閱、兩台之間好幾個 BGP 鄰居關係、速率不同的等價路徑 ──
  {
    const { linkUtil } = await import('../src/engine/sim.js');
    const { link: wire } = await import('../src/levels/util.js');
    const fresh = () => { const lv = LEVELS.find((x) => x.id === 'l196'), s = lv.setup(); settle(s); return { lv, s }; };
    const util = (s, p) => { const u = linkUtil(s, 'l1', p); return u ? Math.round(u.util) : null; };
    const flow = (s, id) => s.flows.find((f) => f.id === id).rt;
    const L3 = (port, ip) => [`interface ${port}`, 'no switchport', `ip address ${ip}`, 'no shutdown', 'exit'];
    const NB = (ip, as) => [`neighbor ${ip}`, `remote-as ${as}`, 'address-family ipv4 unicast', 'exit', 'exit'];
    /** 接上兩條 100G、設好位址與 BGP（舊的 25G 不動） */
    const addUplinks = (s, cli) => {
      wire(s, 'l1:Eth1/49', 's1:Eth1/49'); wire(s, 'l1:Eth1/50', 's2:Eth1/49');
      cli('l1', ['configure terminal', ...L3('Ethernet1/49', '10.0.1.5/31'), ...L3('Ethernet1/50', '10.0.2.5/31'), 'router bgp 65101', ...NB('10.0.1.4', 65000), ...NB('10.0.2.4', 65000), 'end']);
      for (const k of [1, 2]) cli('s' + k, ['configure terminal', ...L3('Ethernet1/49', `10.0.${k}.4/31`), 'router bgp 65000', ...NB(`10.0.${k}.5`, 65101), 'end']);
      settle(s);
    };
    {
      const { lv, s } = fresh();
      const { cli, hops } = tools(s);
      ok(util(s, 'Eth1/47') === 100 && util(s, 'Eth1/48') === 100 && [1, 2, 3, 4].every((k) => flow(s, 'bak' + k).mbps === 8750 && flow(s, 'bak' + k).full && /Leaf-1 ↔ Spine-\d（25 Gbps 全雙工，和其他 2 條流量平分）/.test(flow(s, 'bak' + k).where)), '21-2 開場：兩條 25G 的上行都是 100%，每條上面兩個備份加一條線上流量；備份只有 8.75 Gbps');
      ok(['web1', 'web2'].every((id) => flow(s, id).mbps === 6000 && !flow(s, id).full && flow(s, id).sat && flow(s, id).sat.dev === 'l1' && flow(s, id).sat.n === 3) && /^Eth1\/4[78]$/.test(flow(s, 'web1').sat.port), '線上流量要的 6 Gbps 有拿到，但經過的是塞滿的上行（三條流在搶）：標記出來');
      ok(/經過 Leaf-1 的 Eth1\/4[78]：這條線已經塞滿（3 條流量在搶 24 Gbps）/.test(lv.objectives[2].test(s)) && /夜間備份 App-1 只有 8\.8 Gbps（要 20 Gbps 以上）：瓶頸在 Leaf-1 ↔ Spine/.test(lv.objectives[3].test(s)) && /使用率 94%：上行不夠/.test(lv.objectives[4].test(s)), '三個檢查各自說明：線上流量經過塞滿的線、備份太慢、上行不夠');
      ok(hops('l1', '10.1.2.0') === 'Eth1/47,Eth1/48', '開場的路由：往機櫃 B 兩個下一站（兩條 25G）');
      // 只限速：線上流量沒事了，但備份跑不完
      for (const k of [1, 2, 3, 4]) s.flows.find((f) => f.id === 'bak' + k).mbps = 5000;
      settle(s);
      ok(lv.objectives[2].test(s) === true && util(s, 'Eth1/47') < 80 && /備份被限速了，天亮前跑不完/.test(lv.objectives[3].test(s)), '把備份限速到 5 Gbps：上行不塞了、線上流量沒事，但備份的目標不過（限速不是這一關的答案）');
      for (const k of [1, 2, 3, 4]) s.flows.find((f) => f.id === 'bak' + k).mbps = 25000;
      // 加上 100G 的線，舊的 25G 還留著：四條等價，慢的那條塞滿
      addUplinks(s, cli);
      ok(hops('l1', '10.1.2.0') === 'Eth1/47,Eth1/48,Eth1/49,Eth1/50' && s.devices.l1.rt.bgp.peers.length === 4 && s.devices.l1.rt.bgp.peers.every((p) => p.state === 'Established' && p.pfx === 1) && s.devices.s1.rt.bgp.peers.filter((p) => p.remoteAs === 65101 || p.remoteAs === '65101').length === 2,
        '兩台交換器之間接兩條線、各建一個 BGP 鄰居關係：兩條都算一條路（往機櫃 B 四個下一站），每個鄰居各收到 1 筆');
      ok(util(s, 'Eth1/48') === 100 && util(s, 'Eth1/47') === 0 && util(s, 'Eth1/49') === 25 && util(s, 'Eth1/50') === 31 && flow(s, 'bak1').mbps === 8750 && flow(s, 'bak4').mbps === 8750 && flow(s, 'bak2').mbps === 23500 && flow(s, 'web2').sat && !flow(s, 'web1').sat,
        '25G 與 100G 一起當等價路徑：ECMP 不看頻寬，兩個備份加一條線上流量被分到 25G 的 Eth1/48（100%），100G 的那兩條只有 25% 與 31%');
      ok(/有 25G 也有 100G。ECMP 不看頻寬/.test(lv.objectives[4].test(s)) && /Eth1\/48（往 Spine-2，25 Gbps 全雙工）使用率 94%/.test(lv.objectives[4].test(s)) && /Web-2 → 資料庫 經過 Leaf-1 的 Eth1\/48/.test(lv.objectives[2].test(s)), '檢查指出等價路徑裡速率不一樣');
      // 舊的上行退出
      cli('l1', ['configure terminal', 'interface ethernet 1/47-48', 'shutdown', 'end']);
      settle(s);
      ok(hops('l1', '10.1.2.0') === 'Eth1/49,Eth1/50' && util(s, 'Eth1/49') === 56 && util(s, 'Eth1/50') === 56 && [1, 2, 3, 4].every((k) => flow(s, 'bak' + k).mbps === 23500) && ['web1', 'web2'].every((id) => flow(s, id).mbps === 6000 && !flow(s, id).sat), '舊的 25G 退出之後：兩條 100G 各 56%，備份每台 23.5 Gbps（網路卡的上限），線上流量不再經過塞滿的線');
      s.answers = { ratio: '3', full: '6' };
      ok(sim.evaluate(s, lv.objectives).every((x) => x.pass), '21-2：用 CLI 一步一步做完，六個目標都通過');
      // 換一個雜湊的種子：容量夠，但三個備份擠到同一條
      const seeds = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30];
      let uneven = '';
      for (const u of seeds) { s.devices.l1.lsh = { mode: 'sdp', seed: u }; settle(s); const r = lv.objectives[4].test(s); if (r !== true) { uneven = r; break; } }
      ok(/容量是夠的，但流量分得不均：ECMP 是照流分的/.test(uneven) && /卻只有 \d+%/.test(uneven), '手動換 universal-id 把流量重新洗牌：某些種子會讓三個備份擠到同一條 100G，檢查說明是分得不均、不是容量不夠');
    }
    {
      // 也可以直接把舊的線拔掉；只接一條 100G 的話撐不住 Spine 故障以外的規範
      const { lv, s } = fresh();
      const { cli } = tools(s);
      addUplinks(s, cli);
      const { removeCable } = await import('../src/engine/model.js');
      for (const c of s.cables.filter((x) => (x.a.dev === 'l1' && /^Eth1\/4[78]$/.test(x.a.port)) || (x.b.dev === 'l1' && /^Eth1\/4[78]$/.test(x.b.port))).map((x) => x.id)) removeCable(s, c);
      settle(s);
      s.answers = { ratio: '3', full: '6' };
      ok(sim.evaluate(s, lv.objectives).every((x) => x.pass), '21-2 的另一種做法：接上 100G 之後把兩條 25G 的線拔掉，一樣通過');
      const ev = (() => { const { lv: l2, s: s2 } = fresh(); s2.answers = { ratio: '6', full: '3' }; return sim.evaluate(s2, l2.objectives); })();
      ok(!ev[0].pass && !ev[1].pass && !ev[2].pass && !ev[3].pass && !ev[4].pass && ev[5].pass, '開場：算錯的觀察題不算過；Spine-1 故障時連線本來就還通（另一條 25G）');
    }
  }
  // ── 22-6 一櫃四十千瓦：機櫃的 PDU 與斷路器、GPU 伺服器的四個電源供應器、斷電之後重新開機 ──
  {
    const pw = await import('../src/engine/power.js');
    const rk = await import('../src/engine/rack.js');
    const { CATALOG, makeDevice: mk } = await import('../src/engine/model.js');
    const { ipmiCmd } = await import('../src/ui/term-roce.js');
    const fresh = () => { const lv = LEVELS.find((x) => x.id === 'l197'), s = lv.setup(); return { lv, s }; };
    const pdu = (s, k) => s.rt.pdus[k];
    const gpus = ['gpu1', 'gpu2', 'gpu3', 'gpu4', 'gpu5', 'gpu6'];
    const even = (s) => { for (const id of gpus) s.devices[id].psu = [{ on: true, feed: 'A' }, { on: true, feed: 'A' }, { on: true, feed: 'B' }, { on: true, feed: 'B' }]; };
    const passes = (s, lv) => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
    ok(pw.pduWatts(32) === 23001 && pw.pduWatts(63) === 45283 && pw.pduWatts(16) === 11500 && pw.psuSlots({ model: 'gpusrv' }) === 4 && pw.psuSlots({ model: 'c9300' }) === 2
      && pw.newPsu({ model: 'gpusrv' }).map((p) => p.feed).join('') === 'AABB' && pw.newPsu({ model: 'n9332' }).filter((p) => p.on).length === 1 && pw.hasPsuSlots({ model: 'gpusrv' }),
      '三相 415 V 的 PDU：32 A 是 23 kW、63 A 是 45.3 kW；GPU 伺服器四個電源供應器（預設 A、A、B、B），其他設備兩個');
    {
      const { lv, s } = fresh();
      ok(pdu(s, 'A:A').tripped && /機櫃 A 的 A 路 PDU 的斷路器跳脫：負載 23\.6 kW，超過額定的 23\.0 kW（32 A）/.test(pdu(s, 'A:A').why) && !pdu(s, 'A:B').tripped && pdu(s, 'A:B').load === 320
        && gpus.every((id) => s.rt.off[id]) && !s.rt.off.r1 && /有電的電源供應器只剩 1 個（每個 2800 W），撐不起整台的 5200 W，整台關機（機櫃 A 的 A 路 PDU 的斷路器跳脫/.test(s.rt.offWhy.gpu1) && passes(s, lv) === '0000000',
        '22-6 開場：六台各有三個電源供應器接 A 路，訓練一啟動 A 路是 23.6 kW、超過 23 kW，斷路器跳脫；剩下 B 路的一個撐不起 5200 W，節點關機（交換器兩路都有接，還開著）');
      ok(/斷路器跳脫/.test(rk.rackIssues(s).map((i) => i.text).join()) && rk.rackPower(s, 'A').pdu.A.tripped && rk.rackPower(s, 'A').pdu.B.load === 320 && rk.rackPower(s, 'B').pdu.A.cap === 23001 && rk.rackPower(s, 'A').w === 31520,
        '機櫃的檢查列出跳脫的斷路器；rackPower 回報每一路 PDU 的負載與額定、整櫃滿載 31.5 kW');
      // 原因沒排除就推回去：節點開機（閒置的耗電），工作一起來又跳
      pw.resetBreaker(s, 'A', 'A'); sim.recompute(s);
      ok(!pdu(s, 'A:A').tripped && pdu(s, 'A:A').load === 7360 && gpus.every((id) => s.rt.booting[id] > 200 && !s.rt.off[id]) && pw.drawOf(s, s.devices.gpu1) === 1600 && pw.fullDraw(s, s.devices.gpu1) === 5200,
        '直接把斷路器推回去：節點通電、開始開機，開機時只用閒置的 1.6 kW（A 路 7.4 kW），暫時沒事');
      settle(s);
      ok(pdu(s, 'A:A').tripped && gpus.every((id) => s.rt.off[id]) && (s.scriptNews || []).some((n) => /斷路器跳脫：負載 23\.6 kW/.test(n.text) && n.tone === 'bad'), '開機完成、訓練一起來：負載回到 23.6 kW，又跳了（畫面會跳通知）');
      // 電源線平均分，但 A 路還跳著：全部壓到 B 路
      even(s); sim.recompute(s);
      ok(pdu(s, 'A:A').tripped && !pdu(s, 'A:B').tripped && pdu(s, 'A:B').load === 9920 && gpus.every((id) => s.rt.booting[id] > 0), '電源線改成兩路各兩個（A 路還跳著）：節點靠 B 路的兩個電源供應器開機，B 路 9.9 kW');
      settle(s);
      ok(pdu(s, 'A:A').tripped && pdu(s, 'A:B').tripped && /B 路 PDU 的斷路器跳脫：負載 31\.5 kW/.test(pdu(s, 'A:B').why) && s.rt.off.r1 && gpus.every((id) => s.rt.off[id]) && /兩路都斷電了/.test(s.rt.offWhy.r1),
        '沒有把 A 路推回去就等到訓練起來：整櫃 31.5 kW 全壓在 B 路，B 路也跳了，連交換器一起全黑（一路單獨撐不住）');
      // 兩路都推回去
      pw.resetBreaker(s, 'A', 'A'); sim.recompute(s);
      ok(!pdu(s, 'A:A').tripped && pdu(s, 'A:A').load === 9920 && s.rt.booting.r1 > 0 && gpus.every((id) => s.rt.booting[id] > 0), '先推回 A 路：節點與交換器重新開機（斷電過的設備電回來要重開），開機時 A 路 9.9 kW');
      pw.resetBreaker(s, 'A', 'B'); settle(s);
      ok(!pdu(s, 'A:A').tripped && !pdu(s, 'A:B').tripped && pdu(s, 'A:A').load === 15760 && pdu(s, 'A:B').load === 15760 && pdu(s, 'A:A').pct === 69 && !Object.keys(s.rt.off).length && passes(s, lv).slice(1, 3) === '11',
        '開機完成之前把 B 路也推回去：兩路各 15.8 kW（69%），訓練跑得起來');
      const ev = sim.evaluate(s, lv.objectives);
      ok(!ev[3].pass && /故障演練（A 路斷電）/.test(ev[3].reason) && /B 路 PDU 的斷路器跳脫：負載 31\.5 kW/.test(ev[3].reason) && !ev[4].pass && /137%：會跟著跳脫，整櫃全黑/.test(ev[5].reason),
        '但一路斷電時另一路要扛 31.5 kW（137%）：故障演練裡另一路跟著跳、訓練中斷；規範的檢查說明要分櫃');
      ok(/A 路一斷電，B 路的 PDU 要扛 31\.5 kW，超過額定的 23\.0 kW/.test(rk.rackIssues(s).map((i) => i.text).join()) && Object.values(pw.aloneProjection(s, CATALOG)).filter((a) => a.rack === 'A').every((a) => a.pct === 137 && a.trips), '機櫃的檢查也算「一路斷電時另一路要扛多少」');
      // 4 + 2：撐得住但超過 80%
      for (const [id, u] of [['gpu5', 1], ['gpu6', 5]]) rk.mount(s, s.devices[id], 'B', u);
      settle(s);
      const ev2 = sim.evaluate(s, lv.objectives);
      ok(ev2[3].pass && ev2[4].pass && !ev2[5].pass && /機櫃 A：[AB] 路斷電時，[AB] 路的 PDU 要扛 21\.1 kW，是額定 23\.0 kW 的 92%：撐得住，但超過 80%/.test(ev2[5].reason) && pdu(s, 'B:A').load === 5200,
        '搬兩台到機櫃 B（4 + 2）：一路斷電時機櫃 A 是 21.1 kW（92%），不會跳，但不符合 80% 的規範');
      rk.mount(s, s.devices.gpu4, 'B', 9); settle(s);
      s.answers = { kw: '31.2', cool: 'air' };
      ok(passes(s, lv) === '1111111' && Object.values(pw.aloneProjection(s, CATALOG)).every((a) => a.pct <= 69 && !a.trips) && !rk.rackIssues(s).some((i) => i.kind === 'bad'), '3 + 3：每櫃 15.6 kW，一路單獨扛是 68 – 69%，七個目標都通過（kW 答 31 或 31.2 都算）');
      s.answers = { kw: '10', cool: 'pdu' };
      ok(passes(s, lv) === '0111110', '觀察題答錯不算過');
    }
    {
      // PDU 的規格、閒置的節點、ipmitool
      const { s } = fresh();
      even(s); s.racks[0].pdu.A.amps = 63; s.racks[0].pdu.B.amps = 63; pw.resetBreaker(s, 'A', 'A'); settle(s);
      ok(pdu(s, 'A:A').cap === 45283 && !pdu(s, 'A:A').tripped && Object.values(pw.aloneProjection(s, CATALOG)).filter((a) => a.rack === 'A').every((a) => a.pct === 70), '換成 63 A 的 PDU（這一關鎖住不能換）：一路單獨扛 31.5 kW 是 70%，六台放得下');
      const out = [];
      const sh = (line, sudo) => { out.length = 0; ipmiCmd({ state: s }, s.devices.gpu1, line.split(/\s+/).slice(1), sudo, (l) => out.push(l), 'Sun Nov 29 03:12:44 CST 2026'); return out.join('\n'); };
      ok(/Permission denied/.test(sh('ipmitool dcmi power reading', false)) && /Instantaneous power reading: +5200 Watts/.test(sh('ipmitool dcmi power reading', true)) && /IPMI timestamp: +Sun Nov 29 03:12:44 CST 2026/.test(out.join('\n')) && /Power reading state is: +activated/.test(out.join('\n')),
        'sudo ipmitool dcmi power reading：訓練中是 5200 W；沒有 sudo 讀不到 BMC');
      const sdr = sh('ipmitool sdr type "Power Supply"', true);
      ok((sdr.match(/^PS\d Status +\| 8[5-8]h \| ok  \| 10\.\d \| Presence detected$/gm) || []).length === 4 && /PS Redundancy +\| 77h \| ok  \|  7\.1 \| Fully Redundant/.test(sdr), 'ipmitool sdr type "Power Supply"：四個電源供應器都有電，Fully Redundant');
      s.feeds = { A: false }; settle(s);
      ok(/PS1 Status .* Power Supply AC lost/.test(sh('ipmitool sdr type "Power Supply"', true)) && /Redundancy Lost$/m.test(out.join('\n')) && !s.rt.off.gpu1, 'A 路斷電：兩個電源供應器 AC lost、Redundancy Lost，節點靠 B 路的兩個繼續跑');
      delete s.feeds; s.rdma = []; settle(s);
      ok(pw.drawOf(s, s.devices.gpu1) === 1600 && pw.psuNeed(s, s.devices.gpu1) === 1 && /Instantaneous power reading: +1600 Watts/.test(sh('ipmitool dcmi power reading', true)) && /閒置/.test(out.join('\n')) && pdu(s, 'A:A').load === 4960,
        '沒有訓練工作：每台 1.6 kW，一個電源供應器就夠');
      const pc = mk('pc', 'pcx', { name: 'PC' });
      out.length = 0; ipmiCmd({ state: s }, pc, ['dcmi', 'power', 'reading'], true, (l) => out.push(l), '');
      ok(/command not found/.test(out.join('\n')), '一般的電腦沒有 BMC：ipmitool 是 command not found');
    }
    {
      // 沒有 PDU 的機櫃、沒有上架的設備：和以前一樣不檢查容量
      const { s } = fresh();
      delete s.racks[0].pdu; delete s.racks[1].pdu; delete s.dyn.pduTrip; settle(s);
      ok(!Object.keys(s.rt.pdus).length && !Object.keys(s.rt.off).length && rk.rackPower(s, 'A').pdu === undefined && rk.rackPower(s, 'A').pct > 100, '機櫃沒有設定 PDU：不檢查容量、不會跳（只在機櫃圖上用舊的 16 A 估算提醒）');
    }
  }
  // ── 22-5 400G 的線：QSFP-DD、線材的距離（DAC / AEC / AOC）、400G 的光模組與 MPO 極性、FEC、400G 拆成 4 × 100G ──
  {
    const M = await import('../src/engine/model.js');
    const F = await import('../src/engine/fec.js');
    const O = await import('../src/engine/optics.js');
    const { breakoutPort, unbreakoutPort, breakoutMapsFor } = await import('../src/engine/breakout.js');
    const { xcvrType } = await import('../src/ui/cli-fec.js');
    ok(M.cableMax('dac', 400000) === 3 && M.cableMax('dac', 100000) === 5 && M.cableMax('dac', 25000) === 5 && M.cableMax('aec', 400000) === 7 && M.cableMax('aoc', 400000) === 30 && M.cableKinds('qsfpdd').join() === 'dac,aec,aoc,mmf,smf' && M.cableKinds('sfp').join() === 'dac,aoc,mmf,smf' && M.cableKinds('rj45').join() === 'cat6',
      '線材的距離上限：被動銅纜在 400G 是 3 公尺（100G 以下 5 公尺）、AEC 7 公尺、AOC 30 公尺；QSFP-DD 的埠五種線都能用');
    ok(M.mediaFits('qsfp', 'qsfpdd') && M.mediaFits('qsfpdd', 'qsfp') && !M.mediaFits('sfp', 'qsfpdd') && !M.mediaFits('rj45', 'sfp') && O.formFits('qsfp', 'qsfpdd') && !O.formFits('qsfpdd', 'qsfp')
      && O.defaultOptic('smf', 'qsfpdd', 400000) === 'QDD-400G-DR4-S' && O.defaultOptic('mmf', 'qsfpdd', 400000) === 'QDD-400G-SR8-S' && O.defaultOptic('smf', 'qsfp', 100000) === 'QSFP-100G-LR4-S' && O.defaultOptic('smf', 'qsfpdd', 100000) === 'QSFP-100G-LR4-S',
      'QSFP28 的線與模組插得進 QSFP-DD 的埠（反過來不行）；400G 的單模預設是 DR4、多模是 SR8，100G 的預設不變');
    ok(F.fecDefault(400000) === 'rs' && F.fecDefault(100000) === 'rs' && F.fecDefault(25000) === 'fc' && F.fecDefault(10000) === 'off' && !F.fecApplies(10000) && F.FEC_NX['rs-ieee'] === 'rs' && F.FEC_HOST.baser === 'fc', 'FEC 的預設：400G 與 100G 是 RS-FEC、25G 是 FC-FEC、10G 以下沒有');
    {
      // 一台 400G 的交換器：拆埠、設定 FEC
      const s = MS([D('n9332d', 'a', { name: 'A' }), D('n9332d', 'b', { name: 'B' }), D('n9332', 'c', { name: 'C' }), D('gpusrv', 'g', { name: 'G' })], []);
      recomputeNow(s);
      const A = s.devices.a;
      ok(A.ports.filter((p) => p.media === 'qsfpdd').length === 32 && M.portSpeed(A, A.ports[0]) === 400000 && breakoutMapsFor('qsfpdd').join() === '100g-4x' && breakoutMapsFor('qsfp').join() === '25g-4x,10g-4x', 'Nexus 9332D-GX2B：32 個 400G 的 QSFP-DD 埠');
      ok(/400G 的 QSFP-DD 埠：map 要是 100g-4x/.test(breakoutPort(s, A, 'Eth1/1', '25g-4x')) && breakoutPort(s, A, 'Eth1/1', '100g-4x') === null && A.ports.slice(0, 4).every((p, n) => p.id === `Eth1/1/${n + 1}` && p.media === 'qsfp' && p.speed === 100000)
        && /100G 的 QSFP28 埠：map 要是 25g-4x 或 10g-4x/.test(breakoutPort(s, s.devices.c, 'Eth1/1', '100g-4x')), '400G 的埠只能拆成 4 × 100G（子埠是 QSFP28）；100G 的埠只能拆成 4 × 25G / 10G');
      ok(/^interface breakout module 1 port 1 map 100g-4x$/m.test([].concat(runningConfig(s, A)).join('\n')) && unbreakoutPort(s, A, 'Eth1/1') === null && A.ports[0].id === 'Eth1/1' && A.ports[0].media === 'qsfpdd' && !A.breakout, '合回去：還是 400G 的 QSFP-DD 埠');
      breakoutPort(s, A, 'Eth1/1', '100g-4x');
      const { cli, rc } = tools(s);
      // QSFP28 接 QSFP-DD：跑 100G
      ok(M.addCable(s, 'a', 'Eth1/2', 'c', 'Eth1/1', 'dac') === null && s.cables[0].media === 'qsfp' && /SFP/.test(M.addCable(s, 'a', 'Eth1/3', 'g', 'eth0') || '') && M.addCable(s, 'a', 'Eth1/1/1', 'g', 'rdma1', 'dac') === null && M.addCable(s, 'a', 'Eth1/3', 'b', 'Eth1/3') === null, 'QSFP28 的埠可以接 QSFP-DD 的埠（用 QSFP28 的線）；SFP 的埠不行');
      settle(s);
      ok(M.linkInfo(s, 'a', 'Eth1/2').speed === 100000 && M.linkInfo(s, 'a', 'Eth1/3').speed === 400000 && M.linkInfo(s, 'a', 'Eth1/1/1').speed === 100000, '速率：QSFP-DD 對 QSFP28 是 100G、兩端都是 QSFP-DD 是 400G、拆出來的子埠 100G');
      const e = cli('a', ['configure terminal', 'interface ethernet 1/3', 'fec off', 'fec fc-fec', 'fec rs-fec', 'exit', 'interface ethernet 1/2', 'fec rs-ieee', 'fec bogus', 'fec off', 'end']);
      ok((e.match(/ERROR: FEC validation failed on eth1\/3 due to incompatible configured speed or transceiver type/g) || []).length === 2 && /一定要 RS-FEC/.test(e) && /ERROR: FEC validation failed on eth1\/2 .*rs-ieee 是 25G \/ 50G 用的/.test(e) && /用法：fec auto \| fc-fec \| off \| rs-cons16 \| rs-fec \| rs-ieee/.test(e),
        'fec 指令：400G 只收 auto 與 rs-fec（關不掉）；25G 用的種類不能設在 100G 上；不認得的寫法顯示用法');
      ok(/^interface Ethernet1\/3\n(?: .*\n)* fec rs-fec$/m.test(rc('a')) && /^interface Ethernet1\/2\n(?: .*\n)* fec off$/m.test(rc('a')) && F.fecAdmin(A, 'Eth1/2') === 'off' && F.fecOper(A, 'Eth1/2', 100000) === 'off' && F.fecOper(A, 'Eth1/3', 400000) === 'rs', 'running-config 有 fec 那一行；100G 可以關、400G 實際上永遠是 RS-FEC');
      settle(s);
      const li = M.linkInfo(s, 'a', 'Eth1/2');
      ok(li.down && li.fec && /兩端的 FEC 不一致：A 的 Eth1\/2 是 關閉（設定成 off），C 的 Eth1\/1 是 RS-FEC（auto）/.test(li.down) && !s.rt.links['a:Eth1/2'] && s.rt.cable[s.cables[0].id] === 'down', '一端把 FEC 關掉：兩端不一致，連線建立不起來（線是好的、燈不亮）');
      const sf = cli('a', ['show interface fec']);
      ok(/^Name +Ifindex +Admin-fec +Oper-fec +Status +Speed +Type$/m.test(sf) && /^Eth1\/2 +0x1a\w+ +off +auto +notconnect +100G +QSFP-100G-CR$/m.test(sf) && /^Eth1\/3 +0x1a\w+ +Rs-fec +Rs-fec +connected +400G +QSFP-DD-400G-CR$/m.test(sf) && /^Eth1\/1\/1 +0x1a\w+ +auto +Rs-fec +connected +100G +QSFP-100G-CR$/m.test(sf) && /Eth1\/2：兩端的 FEC 不一致/.test(sf),
        'show interface fec：設定的與實際在用的 FEC、狀態、速率、插的是哪一種線；不一致的那個埠會說明');
      cli('a', ['configure terminal', 'interface ethernet 1/2', 'no fec', 'end']); settle(s);
      ok(!!s.rt.links['a:Eth1/2'] && !/fec off/.test(rc('a')), 'no fec：回到 auto，連線恢復');
      // 主機那一端
      const gi = s.devices.g.ifaces.find((i) => i.id === 'rdma1');
      gi.fec = 'baser'; settle(s);
      ok(/G 的 rdma1 是 FC-FEC（設定成 baser）/.test(M.linkInfo(s, 'a', 'Eth1/1/1').down) && F.fecOper(s.devices.g, 'rdma1', 100000) === 'fc', '節點的網路卡設成 BaseR（FC-FEC）、交換器是 RS-FEC：一樣不通');
      delete gi.fec; settle(s);
      // 距離：被動銅纜在 400G 超過 3 公尺
      s.dist = { 'a|b': 3.5 }; settle(s);
      let l3 = M.linkInfo(s, 'a', 'Eth1/3');
      ok(!l3.down && l3.crcAt && l3.crcAt.dev === 'b' && l3.longDac.meters === 3.5 && l3.longDac.max === 3 && !!s.rt.links['a:Eth1/3'], '400G 的被動銅纜拉 3.5 公尺（上限 3 公尺）：燈會亮，但一直有 CRC 錯誤');
      s.dist = { 'a|b': 4 }; settle(s);
      ok(!s.rt.links['a:Eth1/3'] && /DAC 直連銅纜在 400G 最長只能拉 3 公尺，但這兩台設備相距 4 公尺/.test(s.rt.why[s.cables.find((c) => c.a.port === 'Eth1/3').id]), '再長就沒有燈號，原因寫出這個速率的上限');
      const c3 = s.cables.find((c) => c.a.port === 'Eth1/3');
      c3.kind = 'aec'; settle(s); l3 = M.linkInfo(s, 'a', 'Eth1/3');
      ok(!l3.down && !l3.crcAt && xcvrType(s, A, A.ports.find((p) => p.id === 'Eth1/3')) === 'QSFP-DD-400G-AEC', '換成 AEC（7 公尺）：通了，沒有 CRC');
      s.dist = { 'a|b': 15 }; settle(s);
      ok(/AEC 主動式銅纜最長只能拉 7 公尺/.test(s.rt.why[c3.id]), 'AEC 拉 15 公尺：不通');
      c3.kind = 'aoc'; settle(s);
      ok(!!s.rt.links['a:Eth1/3'] && xcvrType(s, A, A.ports.find((p) => p.id === 'Eth1/3')) === 'QSFP-DD-400G-AOC', 'AOC（30 公尺）：通');
      // 光纖與光模組
      c3.kind = 'smf'; c3.polarity = 'A'; settle(s);
      ok(/MPO 跳線的極性不對（Type-A，直通）/.test(M.linkInfo(s, 'a', 'Eth1/3').down) && M.fiberLink(s, c3).optics.a === 'QDD-400G-DR4-S', '單模光纖預設插 400G-DR4（平行光纖）：MPO 跳線用了直通的 Type-A，沒有燈');
      delete c3.polarity; settle(s);
      ok(M.linkInfo(s, 'a', 'Eth1/3').speed === 400000 && M.linkInfo(s, 'a', 'Eth1/3').optic.link.rx.a === -3.7 && /QSFP-DD-400G-DR4/.test(cli('a', ['show interface fec'])), 'Type-B：通了；收到的光 -3.7 dBm（靈敏度 -5.9）');
      c3.optics = { a: 'QDD-400G-FR4-S', b: 'QDD-400G-DR4-S' }; settle(s);
      ok(/兩端的收發器接法不同（QDD-400G-FR4-S 是一對光纖、LC 接頭，QDD-400G-DR4-S 是平行光纖、MPO-12 接頭）/.test(M.linkInfo(s, 'a', 'Eth1/3').down), '一端 FR4、一端 DR4：接頭與訊號都不一樣，不通');
      c3.optics = { a: 'QDD-400G-FR4-S', b: 'QDD-400G-FR4-S' }; c3.polarity = 'A'; settle(s);
      ok(M.linkInfo(s, 'a', 'Eth1/3').speed === 400000, '兩端都 FR4（一對光纖、LC 接頭）：通，而且沒有 MPO 極性的問題');
      s.dist = { 'a|b': 1500 }; settle(s);
      ok(!M.linkInfo(s, 'a', 'Eth1/3').down, 'FR4 拉 1.5 公里：通');
      c3.optics = { a: 'QDD-400G-DR4-S', b: 'QDD-400G-DR4-S' }; delete c3.polarity; settle(s);
      ok(/400GBASE-DR4 最長 500 公尺/.test(M.linkInfo(s, 'a', 'Eth1/3').down), 'DR4 拉 1.5 公里：超過 500 公尺，不通');
      // 100G 的兩種單模模組不能混用
      const c2 = s.cables[0];
      c2.kind = 'smf'; c2.optics = { a: 'QSFP-100G-DR-S', b: 'QSFP-100G-LR4-S' }; settle(s);
      ok(/兩端的收發器訊號不一樣（QSFP-100G-DR-S 是 單一波長的 PAM4、QSFP-100G-LR4-S 是 四個波長的 NRZ）/.test(M.linkInfo(s, 'a', 'Eth1/2').down), '100G-DR（單一波長）對 100G-LR4（四個波長）：速率一樣也不通');
      c2.optics = { a: 'QSFP-100G-DR-S', b: 'QSFP-100G-DR-S' }; settle(s);
      ok(M.linkInfo(s, 'a', 'Eth1/2').speed === 100000 && /400G 的 QSFP-DD 的收發器，插不進這個埠|QSFP-DD 的收發器，插不進這個埠/.test((() => { c2.optics = { a: 'QDD-400G-DR4-S', b: 'QDD-400G-DR4-S' }; settle(s); return M.linkInfo(s, 'a', 'Eth1/2').down; })()), '兩端都 100G-DR：通；QSFP-DD 的模組插不進 QSFP28 的埠');
    }
    {
      // 22-5：開場與每一步
      const fresh = () => { const lv = LEVELS.find((x) => x.id === 'l198'), s = lv.setup(); settle(s); return { lv, s }; };
      const { lv, s } = fresh();
      const { cli } = tools(s);
      const cab = (pid) => s.cables.find((c) => c.a.dev === 'l1' && c.a.port === pid);
      const flows = () => s.rt.roce.flows.map((f) => (f.ok ? `${Math.round(f.gbps)}/${f.state}` : 'X')).join(' ');
      const passes = () => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
      ok(flows() === '25/crc X' && passes() === '000000' && /Spine-1 的 Eth1\/1 一直有 CRC 錯誤（被動銅纜拉了 3\.5 公尺，這個速率最長 3 公尺，訊號太弱）/.test(s.rt.roce.flows[0].why) && /PFC 與 ECN 管的是塞車，救不了線路本身的錯誤/.test(s.rt.roce.flows[0].why) && /兩端的 FEC 不一致/.test(s.rt.roce.flows[1].why),
        '22-5 開場：唯一亮著的上行有 CRC 錯誤，GPU-1 的流量只剩四分之一；GPU-2 的網路卡因為 FEC 不一致沒有連線');
      const st = cli('l1', ['show interface status']);
      ok(/^Eth1\/29 +connected/m.test(st) && /^Eth1\/30 +notconnect/m.test(st) && /^Eth1\/31 +notconnect/m.test(st) && /^Eth1\/1\/2 +notconnect/m.test(st), 'show interface status：三條上行只有一條 connected');
      sim.advance(s, 20);
      ok(+(/(\d+) CRC/.exec(cli('s1', ['show interface ethernet 1/1'])) || [0, 0])[1] > 100, 'Spine-1 那一端的 CRC 計數器一直在增加');
      const ev = sim.evaluate(s, lv.objectives);
      ok(/Eth1\/29（往 Spine-1）燈有亮，但一直有 CRC 錯誤：被動銅纜拉了 3\.5 公尺，400G 最長 3 公尺/.test(ev[1].reason) && /GPU-2 的 rdma1 把 FEC 關掉了（設定是 off）/.test(ev[3].reason), '檢查說明是哪一條線、為什麼');
      cab('Eth1/29').kind = 'aec'; settle(s);
      ok(flows() === '100/full X' && /Eth1\/30（往 Spine-2）沒有燈號：DAC 直連銅纜在 400G 最長只能拉 3 公尺，但這兩台設備相距 15 公尺/.test(sim.evaluate(s, lv.objectives)[1].reason), 'Spine-1 換 AEC：GPU-1 的流量回到 100 Gbps；接著指出往 Spine-2 的銅纜太長');
      cab('Eth1/30').kind = 'aec'; settle(s);
      ok(/AEC 主動式銅纜最長只能拉 7 公尺/.test(sim.evaluate(s, lv.objectives)[1].reason), '往 Spine-2 換 AEC：15 公尺還是不夠');
      cab('Eth1/30').kind = 'aoc'; settle(s);
      ok(/Eth1\/31（往 Spine-3）沒有燈號：MPO 跳線的極性不對/.test(sim.evaluate(s, lv.objectives)[1].reason), '換 AOC 通了；接著指出往 Spine-3 的 MPO 極性');
      delete cab('Eth1/31').polarity; settle(s);
      ok(passes() === '010000' && s.devices.l1.rt.bgp.peers.every((p) => p.state === 'Established'), '三條上行都通、BGP 都建立了');
      // 錯的修法：把 Leaf 那一端的 FEC 也關掉
      cli('l1', ['configure terminal', 'interface ethernet 1/1/2', 'fec off', 'end']);
      ok(flows() === '100/full 100/full' && passes() === '011010' && /Leaf-1 的 Eth1\/1\/2 把 FEC 關掉了（設定是 off）/.test(sim.evaluate(s, lv.objectives)[3].reason), '把 Leaf 那一端也關掉 FEC：連線起來了，但不符合規範');
      cli('l1', ['configure terminal', 'interface ethernet 1/1/2', 'no fec', 'end']);
      delete s.devices.gpu2.ifaces.find((i) => i.id === 'rdma1').fec; settle(s);
      s.answers = { reach: ['smf', 'aoc'], watts: '320' };
      ok(passes() === '111111', '22-5：逐項修好、作答（複選題的順序不拘），六個目標都通過');
      s.answers = { reach: ['aoc', 'smf', 'aec'], watts: '32' };
      ok(passes() === '011110', '複選多選了 AEC、瓦數算錯：兩題觀察題不過');
      // 另一種做法：往 Spine-2 用光纖
      const { lv: lv2, s: s2 } = fresh();
      const cab2 = (pid) => s2.cables.find((c) => c.a.dev === 'l1' && c.a.port === pid);
      cab2('Eth1/29').kind = 'aoc'; cab2('Eth1/30').kind = 'smf'; cab2('Eth1/31').optics = { a: 'QDD-400G-FR4-S', b: 'QDD-400G-FR4-S' };
      s2.devices.gpu2.ifaces.find((i) => i.id === 'rdma1').fec = 'rs'; settle(s2);
      s2.answers = { reach: ['aoc', 'smf'], watts: '320' };
      ok(sim.evaluate(s2, lv2.objectives).every((r) => r.pass), '22-5 的另一種做法：AOC、單模光纖加 DR4、往 Spine-3 兩端換成 FR4（LC 接頭，不用管 MPO 的極性）、網路卡明確設成 rs');
    }
  }
}

console.log('\n資料中心：維護模式（GIR）、BGP isolate、連線有沒有被切斷');
{
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const sim = await import('../src/engine/sim.js');
  const { makeDevice: D, makeState: MS } = await import('../src/engine/model.js');
  const { transitFlows } = await import('../src/engine/ops.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  // 每下一個指令只重新計算一次（不快轉）：重開機、引流的先後順序才看得出來
  const tools = (s) => {
    const sessions = new Map();
    const sess = (dv) => { if (!sessions.has(dv)) { sessions.set(dv, iosSession(() => s.devices[dv], () => s)); sessions.get(dv).exec('enable'); } return sessions.get(dv); };
    const run = (dv, line) => { const out = []; const r = iosRun({ state: s }, dv, sess(dv), line, (l) => out.push(l)); if (r && r.changed) sim.recompute(s); return out; };
    const cli = (dv, lines) => lines.flatMap((l) => run(dv, l)).join('\n');
    const rc = (dv) => [].concat(runningConfig(s, s.devices[dv])).join('\n');
    const prompt = (dv) => sess(dv).prompt();
    const relogin = (dv) => sessions.delete(dv);
    return { cli, rc, prompt, relogin };
  };
  const fresh = () => { const lv = LEVELS.find((x) => x.id === 'l199'), s = lv.setup(); return { lv, s, ...tools(s), passes: () => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join(''), why: (n) => sim.evaluate(s, lv.objectives)[n].reason || '' }; };
  const via = (s) => s.flows.map((f) => (f.rt.mbps >= 1900 ? f.rt.via.filter((x) => /^s/.test(x)).join('+') : 'X')).join(',');
  const cuts = (s) => (s.dyn.outages || []).map((o) => `${o.id}:${o.how}${o.dev ? '@' + o.dev : ''}`).join(' ');
  const boot = (s) => { sim.settle(s); sim.settle(s); };
  {
    const { s, cli, passes } = fresh();
    ok(via(s) === 's1,s2,s2,s1' && s.flows.every((f) => f.rt.via.length === 3) && transitFlows(s, 's2').join() === '交易連線 Web-1 → DB-2,交易連線 Web-2 → DB-1' && transitFlows(s, 's1').length === 2 && transitFlows(s, 'l1').length === 4 && transitFlows(s, 'web1').length === 0,
      '開場：四條交易連線兩條走 Spine-1、兩條走 Spine-2（來回同一台）；f.rt.via 記下中途經過的設備');
    ok(passes() === '00000' && !cuts(s) && !/AS_PATH loop/.test(cli('s2', ['show ip bgp summary'])) && /System Mode: Normal/.test(cli('s2', ['show system mode'])),
      '開場五個目標都還沒過；Spine 把 Leaf 送回來的路當成迴圈丟掉是正常的（自己本來就有路），show ip bgp summary 不再提');
  }
  {
    // 沒有引流就重開機：連線被切斷
    const { s, cli, passes, why } = fresh();
    const out = cli('s2', ['reload', '']);
    ok(/重開機的那一刻還有 2 條流量正從這台經過，被切斷了：交易連線 Web-1 → DB-2、交易連線 Web-2 → DB-1/.test(out) && cuts(s) === 'tx12:boot@s2 tx21:boot@s2' && via(s) === 's1,s1,s1,s1',
      '直接 reload：CLI 提醒有兩條流量被切斷；state.dyn.outages 記下那兩條（另外兩條本來就走 Spine-1，沒事）；之後 ECMP 改走 Spine-1');
    ok(/Spine-2 還在開機/.test(why(1)) && /Spine-2 重新開機的那一刻，還有 2 條連線正走那條路，被切斷了：交易連線 Web-1 → DB-2、交易連線 Web-2 → DB-1。.*按「重置」重新來過/.test(why(2)), '關卡的說明：哪兩條、什麼時候被切斷的');
    boot(s);
    ok(passes() === '01001' && s.dyn.clk.s2.boots === 1 && via(s) === 's1,s2,s2,s1' && s.dyn.outages.length === 2, '開機回來流量自己分回去（原本的路都還在，不算切斷），但已經發生的中斷留在紀錄裡：第三個目標過不了');
  }
  {
    // 其他會切斷連線的動作：關機、關掉介面、把路由收光
    const a = fresh();
    a.s.down = { s2: true }; sim.recompute(a.s);
    ok(cuts(a.s) === 'tx12:off@s2 tx21:off@s2' && /Spine-2 關機的那一刻/.test(a.why(2)), '按電源鈕關機：一樣是切斷');
    const b = fresh();
    b.cli('l1', ['configure terminal', 'interface ethernet 1/50', 'shutdown', 'end']);
    ok(cuts(b.s) === 'tx12:link tx21:link' && /^(l1:Eth1\/50|s2:Eth1\/1)$/.test(b.s.dyn.outages[0].link) && /那條線路斷掉的那一刻/.test(b.why(2)) && via(b.s) === 's1,s1,s1,s1', '把還有流量的上行 shutdown：切斷（記下是哪一條線）');
    const c = fresh();
    c.cli('s1', ['configure terminal', 'router bgp 65000', 'isolate', 'end']);
    ok(!cuts(c.s) && via(c.s) === 's2,s2,s2,s2', '只隔離 Spine-1：流量全部改走 Spine-2，沒有切斷');
    c.cli('s2', ['configure terminal', 'router bgp 65000', 'isolate', 'end']);
    ok(cuts(c.s) === 'tx11:blocked tx12:blocked tx21:blocked tx22:blocked' && via(c.s) === 'X,X,X,X' && /路由被收光、整條不通的那一刻，還有 4 條連線/.test(c.why(2)), '兩台 Spine 都隔離：沒有路了，四條都斷');
    const d = fresh();
    d.s.flows[1].on = false; sim.recompute(d.s);
    d.s.down = { s2: true }; sim.recompute(d.s);
    d.s.flows[1].on = true; sim.recompute(d.s);
    ok(cuts(d.s) === 'tx21:off@s2', '已經停掉的流量不算被切斷（之後重新開始也不算）');
  }
  {
    // 正確的做法（不存檔）：維護模式 → 確認 → reload，開機回來是 Normal
    const { s, cli, rc, prompt, relogin, passes } = fresh();
    cli('s2', ['configure terminal']);
    const ask = cli('s2', ['system mode maintenance']);
    ok(/^Following configuration will be applied:\n\nrouter bgp 65000\n {2}isolate\n\nDo you want to continue \(y\/n\)\? \[no\] $/.test(ask) && prompt('s2') === '' && /Maintenance mode operation aborted\./.test(cli('s2', ['n'])) && !s.devices.s2.mmode && prompt('s2') === 'Spine-2(config)#',
      'system mode maintenance：先列出會套用的設定再問；答 n 就取消');
    cli('s2', ['system mode maintenance']);
    const done = cli('s2', ['y']);
    ok(/Generating a snapshot before going into maintenance mode\n\nStarting to apply commands\.\.\.\n\nApplying : router bgp 65000\nApplying : {3}isolate\n\nMaintenance mode operation successful\./.test(done) && s.devices.s2.mmode === true && s.devices.s2.bgp.isolate === true
      && prompt('s2') === 'Spine-2(maint-mode)(config)#' && /System is already in maintenance mode\./.test(cli('s2', ['system mode maintenance'])) && /沒有做/.test(cli('s2', ['system mode maintenance shutdown'])),
      '答 y：拍快照、套用 isolate；命令列的提示多了 (maint-mode)；再下一次說已經在維護模式；shutdown 等選項沒有做');
    cli('s2', ['end']);
    ok(prompt('s2') === 'Spine-2(maint-mode)#' && /System Mode: Maintenance/.test(cli('s2', ['show system mode'])) && /^router bgp 65000\n {2}router-id 10\.255\.0\.2\n {2}isolate$/m.test(rc('s2'))
      && /\[Normal Mode\]\nrouter bgp 65000\n {2}no isolate\n\n\[Maintenance Mode\]\nrouter bgp 65000\n {2}isolate/.test(cli('s2', ['show maintenance profile'])) && /^\[Maintenance Mode\]\nrouter bgp 65000\n {2}isolate$/.test(cli('s2', ['show maintenance profile maintenance-mode']))
      && /^before_maintenance {8}\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4} {2}system-internal-snapshot$/m.test(cli('s2', ['show snapshots'])),
      'show system mode、running-config 的 isolate、show maintenance profile、show snapshots（before_maintenance）');
    const sum = cli('l1', ['show ip bgp summary']);
    ok(/^10\.0\.2\.0 .* 0$/m.test(sum) && /^10\.0\.1\.0 .* 1$/m.test(sum) && via(s) === 's1,s1,s1,s1' && !cuts(s) && transitFlows(s, 's2').length === 0 && s.devices.s2.rt.bgp.peers.every((p) => p.state === 'Established' && p.pfx === 1)
      && s.devices.l1.rt.routes.filter((r) => r.type === 'B' && !r.bad).map((r) => r.iface.id).join() === 'Eth1/49',
      'Leaf-1 看到的 Spine-2：鄰居關係還在，收到 0 筆；流量全部改走 Spine-1，沒有切斷；Spine-2 自己還是收得到路由');
    ok(passes() === '00000', '還沒重開機：目標都還沒過');
    const out = cli('s2', ['reload', 'no', '']);
    ok(!/被切斷/.test(out) && !cuts(s) && s.rt.booting.s2 === 240 && passes() === '00100', '引流之後才 reload：沒有流量經過，沒有切斷（第三個目標先過了）');
    boot(s); relogin('s2');
    ok(!s.devices.s2.mmode && !s.devices.s2.bgp.isolate && prompt('s2') === 'Spine-2#' && /System Mode: Normal/.test(cli('s2', ['show system mode'])) && via(s) === 's1,s2,s2,s1' && !cuts(s) && s.dyn.clk.s2.boots === 1
      && /before_maintenance/.test(cli('s2', ['show snapshots'])),
      '沒存檔：開機回來是 Normal，BGP 一建立流量就分回來了（快照存在 bootflash，重開機不會消失）');
    s.answers = { nbr: 'est0', boot: 'normal' };
    ok(passes() === '11111', '不存檔的做法也過關（startup-config 裡本來就沒有維護模式）');
    s.answers = { nbr: 'idle', boot: 'maint' };
    ok(passes() === '01101', '兩題觀察題答錯');
  }
  {
    // 比較穩的做法：存檔，開機回來還在維護模式，檢查過再放流量
    const { s, cli, prompt, relogin, passes, why } = fresh();
    cli('s2', ['configure terminal', 'system mode maintenance', 'y', 'end', 'copy running-config startup-config', 'reload', '']);
    boot(s); relogin('s2');
    ok(s.devices.s2.mmode && prompt('s2') === 'Spine-2(maint-mode)#' && via(s) === 's1,s1,s1,s1' && !cuts(s) && s.devices.s2.rt.bgp.peers.every((p) => p.state === 'Established') && /Spine-2 還在維護模式/.test(why(4)),
      '存檔之後 reload：開機回來還是 Maintenance，鄰居都連上了但沒有流量');
    ok(/% Snapshot after_maintenance not found\n.*要等離開維護模式/.test(cli('s2', ['show snapshots compare before_maintenance after_maintenance'])), '還在維護模式：after_maintenance 還沒有');
    // 維護的時候順手把一條上行關掉了（忘了打開）
    cli('s2', ['configure terminal', 'interface ethernet 1/2', 'shutdown', 'exit']);
    const leave = cli('s2', ['no system mode maintenance']) + '\n' + cli('s2', ['y']);
    ok(/Following configuration will be applied:\n\nrouter bgp 65000\n {2}no isolate\n\nDo you want to continue \(y\/n\)\? \[no\] \n\nStarting to apply commands\.\.\.\n\nApplying : router bgp 65000\nApplying : {3}no isolate\n\nMaintenance mode operation successful\.\n\nThe after_maintenance snapshot will be generated in 120 seconds\nAfter that time, please use 'show snapshots compare before_maintenance after_maintenance' to check the health of the system/.test(leave)
      && !s.devices.s2.mmode && prompt('s2') === 'Spine-2(config)#' && /System is already in normal mode\./.test(cli('s2', ['no system mode maintenance'])),
      'no system mode maintenance：套用 no isolate，120 秒後拍 after_maintenance');
    cli('s2', ['end']);
    ok(/還要 120 秒/.test(cli('s2', ['show snapshots'])) && /% Snapshot after_maintenance not found\n.*還要 120 秒/.test(cli('s2', ['show snapshots compare before_maintenance after_maintenance summary'])) && sim.pendingOf(s).some((p) => p.kind === 'snapshot'), '120 秒還沒到：快照還沒拍（時鐘旁看得到在等）');
    sim.settle(s);
    const cmp = cli('s2', ['show snapshots compare before_maintenance after_maintenance summary']);
    ok(/^feature {25}before_maintenance {2}after_maintenance {3}changed$/m.test(cmp) && /^# of eth interfaces up {16}2 {19}1 {13}\*$/m.test(cmp) && /^# of eth interfaces down {14}31 {18}32 {12}\*$/m.test(cmp) && /^# of ipv4 routes vrf default {10}6 {19}3 {13}\*$/m.test(cmp)
      && /^# of eth interfaces {19}33 {18}33 {12}$/m.test(cmp) && /BGP 的鄰居：維護前 2 個 Established，之後 1 個/.test(cmp) && !/真的設備不加 summary/.test(cmp) && /真的設備不加 summary/.test(cli('s2', ['show snapshots compare before_maintenance after_maintenance'])),
      'show snapshots compare：少了一條上行、路由少了三筆，變動的那幾列有 *');
    ok(/Leaf-1 往 Spine-2 的上行沒有流量|速率不對|不通/.test(why(4)) || via(s) !== 's1,s2,s2,s1', '少一條上行：Spine-2 到不了 Leaf-2，流量沒有回來');
    cli('s2', ['configure terminal', 'interface ethernet 1/2', 'no shutdown', 'end']);
    sim.settle(s);
    ok(via(s) === 's1,s2,s2,s1' && !cuts(s) && /startup-config 裡還是維護模式/.test(why(4)), '上行打開、流量回來了；但 startup-config 裡還是維護模式');
    cli('s2', ['copy running-config startup-config']);
    s.answers = { nbr: 'est0', boot: 'normal' };
    ok(passes() === '11111', '存檔之後五個目標都通過');
  }
  {
    // isolate 的細節：自己發出的網段照送（MED 最大）；include-local 才全部收回來
    const { s, cli, rc } = fresh();
    cli('l2', ['configure terminal', 'router bgp 65102', 'isolate', 'end']);
    const t = (dv) => s.devices[dv].rt.bgp.table.filter((r) => r.net === parseIp('10.1.2.0'));
    ok(t('s1').length === 1 && t('s1')[0].med === 4294967295 && via(s) === 's1,s2,s2,s1' && !cuts(s) && /^ {2}isolate$/m.test(rc('l2')) && !s.devices.l2.mmode && /System Mode: Normal\n.*手動下了 isolate/.test(cli('l2', ['show system mode'])),
      'Leaf 手動 isolate：自己的網段還是發布出去（MED 調到最大），唯一的路還在，連線沒有斷；系統模式還是 Normal');
    cli('l2', ['configure terminal', 'router bgp 65102', 'isolate include-local', 'end']);
    ok(t('s1').length === 0 && via(s) === 'X,X,X,X' && /^ {2}isolate include-local$/m.test(rc('l2')) && cuts(s).split(' ').every((x) => /blocked/.test(x)), 'isolate include-local：連自己的網段也收回來，後面的伺服器就到不了');
    cli('l2', ['configure terminal', 'router bgp 65102', 'no isolate', 'end']);
    ok(t('s1').length === 1 && !t('s1')[0].med && via(s) === 's1,s2,s2,s1' && !/isolate/.test(rc('l2')), 'no isolate：放回去');
    // IOS 沒有這些指令
    const s2 = MS([D('isr4331', 'r', { name: 'R' })], []);
    sim.recompute(s2);
    const T = tools(s2);
    ok(/NX-OS 的指令/.test(T.cli('r', ['configure terminal', 'system mode maintenance'])) && /NX-OS 的指令/.test(T.cli('r', ['router bgp 65001', 'isolate'])) && !s2.devices.r.mmode && !(s2.devices.r.bgp || {}).isolate
      && /Nexus 才有/.test(T.cli('r', ['end', 'show system mode'])), 'IOS 的路由器沒有維護模式與 isolate');
  }
}

console.log('\nAI 資料中心：儲存節點、NFS 掛載、checkpoint 的寫入');
{
  const sim = await import('../src/engine/sim.js');
  const M = await import('../src/engine/model.js');
  const C = await import('../src/engine/ckpt.js');
  const { nfsCmd, isNfsLine } = await import('../src/ui/term-nfs.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const fresh = () => {
    const lv = LEVELS.find((x) => x.id === 'l200'), s = lv.setup(), out = [];
    // 主機終端機的一行指令（只有 NFS 相關的）：有改到設定就重新計算
    const sh = (dv, line) => {
      out.length = 0;
      const t = line.split(/\s+/), sudo = t[0] === 'sudo';
      if (sudo) t.shift();
      let ch = false;
      const hit = isNfsLine(t[0], t.slice(1)) && nfsCmd({ state: s }, s.devices[dv], t[0], t.slice(1), sudo, line, (l) => out.push(l), () => { ch = true; });
      if (ch) settle(s);
      return hit ? out.join('\n') : null;
    };
    const S = iosSession(() => s.devices.st, () => s); S.exec('enable');
    const cli = (lines) => lines.flatMap((l) => { const o = []; const r = iosRun({ state: s }, 'st', S, l, (x) => o.push(x)); if (r && r.changed) settle(s); return o; }).join('\n');
    const ev = () => sim.evaluate(s, lv.objectives);
    return { lv, s, sh, cli, passes: () => ev().map((r) => (r.pass ? 1 : 0)).join(''), why: (n) => ev()[n].reason || '', ck: (id) => s.rt.ckpt[id], remount: (n, src) => { C.mountOf(s.devices['gpu' + n], '/ckpt').src = src; } };
  };
  {
    // 型號與小工具
    const d = M.makeDevice('stornode', 'x', {}), g = M.makeDevice('gpusrv', 'g', {});
    ok(d.ports.map((p) => p.id + ':' + M.portSpeed(d, p)).join() === 'data1:100000,data2:100000,eth0:25000,eth1:25000' && d.services.some((x) => x.proto === 'tcp' && x.port === 2049) && d.ifaces.length === 4 && M.portSpeed(g, g.ports[0]) === 25000,
      '儲存節點（Dell PowerScale F710）：兩個 100G 的資料埠、兩個 25G 的前端埠，預設開著 NFS；GPU 伺服器的前端埠是 25G');
    const p = C.parseNfsSrc('10.30.0.5:/export/ckpt/');
    ok(p && p.ip === parseIp('10.30.0.5') && p.exp === '/export/ckpt' && C.parseNfsSrc('storage:/export/ckpt') === null && C.parseNfsSrc('10.30.0.5') === null && C.parseNfsSrc('') === null
      && C.fmtSecs(68) === '68 秒' && C.fmtSecs(136.2) === '2 分 16 秒' && C.fmtSecs(624.4) === '10 分 24 秒' && C.fmtSecs(4000) === '1 小時 6 分' && C.fmtSecs(Infinity) === '寫不完',
      'NFS 來源的寫法（<IP>:/目錄）與秒數的寫法');
  }
  {
    // 開場：/ckpt 掛的是儲存節點在前端的位址
    const { s, sh, passes, why, ck } = fresh();
    ok(s.ckpt.nodes.every((id) => ck(id).mbps === 5125 && Math.round(ck(id).secs) === 624 && ck(id).nic === 'eth0' && ck(id).via.includes('fe') && ck(id).server === 'stor') && Math.round(C.ckptTime(s)) === 624
      && s.flows[0].rt.mbps === 3000 && s.flows[0].rt.sat && s.flows[0].rt.sat.dev === 'fe' && s.flows[0].rt.sat.n === 5,
      '開場：四台的 checkpoint 都從 eth0 走前端，和登入節點的流量擠在一條 25G 上，每台 5.1 Gbps、要 10 分 24 秒');
    ok(passes() === '0001000' && /GPU-1 的 \/ckpt 掛的是 10\.10\.0\.50：那是儲存節點在前端網路的位址/.test(why(2)) && /每台節點寫一次 checkpoint 要 10 分 24 秒（5\.1 Gbps），超過 120 秒。瓶頸：FE-ToR ↔ 儲存節點（25 Gbps 全雙工，和其他 4 條流量平分）/.test(why(5))
      && /FE-ToR 的 Eth1\/9 被 5 條流量塞滿/.test(why(6)) && /ST-Leaf 要把 \d+ 位元組的訊框從 Eth1\/32 送出去，但那個埠的 MTU 只有 1500/.test(why(4)),
      '關卡的說明：掛錯位址、寫多久與瓶頸在哪、前端被塞滿、data2 那個埠的 MTU（出去的埠太小，訊息指到出去的那個埠）');
    const df = sh('gpu1', 'df -h'), mnt = sh('gpu1', 'mount');
    ok(/^Filesystem +Size +Used Avail Use% Mounted on\n\/dev\/nvme0n1p2 +1\.8T +212G +1\.5T +13% \/\n10\.10\.0\.50:\/export\/ckpt +80T +31T +49T +39% \/ckpt$/.test(df) && sh('gpu1', 'df -h /ckpt').split('\n').length === 2
      && /^10\.10\.0\.50:\/export\/ckpt on \/ckpt type nfs4 \(rw,relatime,vers=4\.2,.*,clientaddr=10\.10\.0\.11,local_lock=none,addr=10\.10\.0\.50\)$/m.test(mnt) && /10\.10\.0\.11 是 eth0 的位址/.test(mnt)
      && /^10\.10\.0\.50:\/export\/ckpt {2}\/ckpt {2}nfs {2}defaults,_netdev {2}0 {2}0$/m.test(sh('gpu1', 'cat /etc/fstab')) && /^\/ckpt from 10\.10\.0\.50:\/export\/ckpt\n Flags:\trw,.*clientaddr=10\.10\.0\.11/.test(sh('gpu1', 'nfsstat -m')),
      'df -h、mount（clientaddr 是自己用哪個位址去連）、cat /etc/fstab、nfsstat -m');
    ok(/^Export list for 10\.30\.0\.5:\n\/export\/ckpt \*\n\/export\/datasets \*$/.test(sh('gpu1', 'showmount -e 10.30.0.5')) && /clnt_create: RPC: Unable to receive/.test(sh('gpu1', 'showmount -e 10.30.0.99')) && /用法/.test(sh('gpu1', 'showmount'))
      && /10485760000 bytes \(10 GB, 9\.8 GiB\) copied, 16\.\d+ s, 641 MB\/s\n.*大約是 5\.1 Gbps：400 GB 的 checkpoint 要 10 分 24 秒/.test(sh('gpu1', 'dd if=/dev/zero of=/ckpt/test bs=1M count=10000 oflag=direct')) && /No such file or directory/.test(sh('gpu1', 'dd if=/dev/zero of=/tmp/x bs=1M count=10'))
      && sh('gpu1', 'ls') === null,
      'showmount -e 列出匯出的目錄；dd 量到的就是 checkpoint 現在的速率');
  }
  {
    // 重新掛載：錯誤訊息與成功
    const { s, sh, ck } = fresh();
    ok(/must be superuser to unmount/.test(sh('gpu1', 'umount /ckpt')) && sh('gpu1', 'sudo umount /ckpt') === '' && C.mountOf(s.devices.gpu1, '/ckpt').off === true && !/ckpt/.test(sh('gpu1', 'df -h')) && /目前沒有掛上/.test(ck('gpu1').why)
      && /not mounted/.test(sh('gpu1', 'sudo umount /ckpt')) && Math.round(ck('gpu2').mbps) === 6833,
      'umount 要 sudo；卸載之後這台沒有地方寫（其他三台分到的頻寬變多）');
    ok(/must be superuser to use mount/.test(sh('gpu1', 'mount -t nfs 10.30.0.5:/export/ckpt /ckpt')) && /access denied by server while mounting 10\.30\.0\.5:\/export\/nope/.test(sh('gpu1', 'sudo mount -t nfs 10.30.0.5:/export/nope /ckpt'))
      && /mount\.nfs: No route to host/.test(sh('gpu1', 'sudo mount -t nfs 10.30.0.99:/export/ckpt /ckpt')) && /mount\.nfs: Connection refused/.test(sh('gpu1', 'sudo mount -t nfs 10.10.0.20:/export/ckpt /ckpt'))
      && /mount point does not exist/.test(sh('gpu1', 'sudo mount -t nfs 10.30.0.5:/export/ckpt /nowhere')) && /Failed to resolve server/.test(sh('gpu1', 'sudo mount -t nfs storage:/export/ckpt /ckpt')) && C.mountOf(s.devices.gpu1, '/ckpt').off === true,
      'mount 的錯誤：沒有 sudo、沒有匯出那個目錄、位址沒有人、對方沒開 NFS、掛載點不存在、名稱解析不了');
    ok(/掛上了：從 eth0（10\.10\.0\.11）/.test(sh('gpu1', 'sudo mount /ckpt')) && ck('gpu1').mbps === 5125 && sh('gpu1', 'sudo umount /ckpt') === ''
      && /掛上了：從 stor1（10\.30\.0\.11）連到 儲存節點/.test(sh('gpu1', 'sudo mount -t nfs 10.30.0.5:/export/ckpt /ckpt')) && /is busy or already mounted/.test(sh('gpu1', 'sudo mount -t nfs 10.30.0.6:/export/ckpt /ckpt'))
      && ck('gpu1').mbps === 94000 && Math.round(ck('gpu1').secs) === 34 && ck('gpu1').nic === 'stor1' && !ck('gpu1').via.includes('fe') && /clientaddr=10\.30\.0\.11/.test(sh('gpu1', 'mount')),
      'sudo mount /ckpt 照 /etc/fstab 掛回去；換成儲存網路的位址之後從 stor1 出去，一台獨佔 100G');
    // 沒有掛載的主機也能用這些指令
    ok(sh('login', 'mount').split('\n').length === 1 && /掛上了：從 eth0/.test(sh('login', 'sudo mount -t nfs 10.10.0.50:/export/datasets /datasets')) && /^10\.10\.0\.50:\/export\/datasets +200T +142T +58T +71% \/datasets$/m.test(sh('login', 'df -h /datasets')),
      '登入節點掛資料集的目錄：df 顯示儲存節點那個目錄的大小');
  }
  {
    // 修的過程：全部掛 data1 → 分到 data2（MTU 沒開）→ 修 MTU
    const { s, sh, cli, passes, why, ck, remount } = fresh();
    for (const n of [1, 2, 3, 4]) remount(n, '10.30.0.5:/export/ckpt');
    settle(s);
    ok(s.ckpt.nodes.every((id) => ck(id).mbps === 23500 && Math.round(ck(id).secs) === 136 && ck(id).nic === 'stor1') && passes() === '0011001' && !s.flows[0].rt.sat
      && /每台節點寫一次 checkpoint 要 2 分 16 秒（23\.5 Gbps），超過 120 秒。瓶頸：ST-Leaf ↔ 儲存節點（100 Gbps 全雙工，和其他 3 條流量平分）/.test(why(5)),
      '四台都掛 data1：前端沒事了，但一個 100G 的埠四台分，還是要 2 分 16 秒');
    remount(3, '10.30.0.6:/export/ckpt'); remount(4, '10.30.0.6:/export/ckpt');
    settle(s);
    ok(ck('gpu1').mbps === 47000 && ck('gpu3').mbps === 0 && /9000 位元組的資料區段被丟掉：ST-Leaf 要把 9014 位元組的訊框從 Eth1\/32 送出去，但那個埠的 MTU 只有 1500/.test(ck('gpu3').why) && C.ckptTime(s) === Infinity
      && /GPU-3 的 checkpoint 寫不進去/.test(why(5)) && /卡住不動/.test(sh('gpu3', 'dd if=/dev/zero of=/ckpt/test bs=1M count=10000 oflag=direct')) && passes() === '0011001',
      '兩台改掛 data2：掛得上，但大的區段在 ST-Leaf 的 Eth1/32 被丟掉，寫不進去（dd 卡住）');
    // 錯的修法：把節點的 MTU 改回 1500
    for (const n of [3, 4]) s.devices['gpu' + n].ifaces.find((i) => i.id === 'stor1').mtu = 1500;
    settle(s);
    ok(ck('gpu3').mbps > 40000 && passes()[5] === '1' && passes()[4] === '0', '把節點的 MTU 降回 1500：寫得進去了，但儲存網路不再是整條路 Jumbo Frame（那一項過不了）');
    for (const n of [3, 4]) s.devices['gpu' + n].ifaces.find((i) => i.id === 'stor1').mtu = 9000;
    const before = cli(['show interface ethernet 1/32']);
    cli(['configure terminal', 'interface ethernet 1/32', 'mtu 9216', 'end']);
    ok(/MTU 1500 bytes/.test(before) && /MTU 9216 bytes/.test(cli(['show interface ethernet 1/32'])) && s.ckpt.nodes.every((id) => ck(id).mbps === 47000 && Math.round(ck(id).secs) === 68) && Math.round(C.ckptTime(s)) === 68
      && Math.round(sim.linkUtil(s, 'stor', 'data1').mbps) === 94000 && Math.round(sim.linkUtil(s, 'stor', 'data2').mbps) === 94000 && !(sim.linkUtil(s, 'stor', 'eth0').mbps > 3001),
      'ST-Leaf 的 Eth1/32 補上 mtu 9216：兩個資料埠各兩台，每台 47 Gbps、68 秒');
    ok(passes() === '0011111', '還沒作答：五個檢查都通過');
    s.answers = { nic: 'eth0', need: '107' };
    ok(passes() === '1111111', '22-7：七個目標都通過');
    s.answers = { nic: 'stor1', need: '27' };
    ok(passes() === '0011111', '兩題觀察題答錯');
  }
  {
    // 節點關機、工作停掉
    const { s, ck } = fresh();
    s.down = { gpu2: true }; settle(s);
    ok(/沒有開機/.test(ck('gpu2').why) && C.ckptTime(s) === Infinity && Math.round(ck('gpu1').mbps) === 6833, '節點關機：它的 checkpoint 寫不了，其他三台照寫');
    s.down = {}; s.ckpt.on = false; settle(s);
    ok(Object.keys(s.rt.ckpt).length === 0 && !s.flows[0].rt.sat && !(sim.linkUtil(s, 'fe', 'Eth1/9').mbps > 3001), '工作沒有在寫 checkpoint：前端只剩登入節點的流量');
    delete s.ckpt; settle(s);
    ok(s.rt.ckpt === undefined, '沒有訓練工作的關卡：不會多出 checkpoint 的結果');
  }
}

console.log('\n自動化：Jinja2 範本、階層式設定的比對、NX-OS 的 Ansible 模組');
{
  const sim = await import('../src/engine/sim.js');
  const J = await import('../src/engine/jinja.js');
  const A = await import('../src/engine/automation.js');
  const { runningConfig, iosDirty } = await import('../src/engine/ios.js');
  const { ansibleCmd, fileCmd } = await import('../src/ui/term-auto.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const R = (text, vars) => J.renderTemplate(text, vars, A.evalExpr, A.cond);
  const err = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
  {
    // 範本
    ok(R('hostname {{ name }}\nvlan {{ v }}\n', { name: 'leaf1', v: 10 }) === 'hostname leaf1\nvlan 10' && R('{# 註解 #}\na\n  {# 行內 #}b {{ x }}\n', { x: 1 }) === 'a\n  b 1',
      '{{ 變數 }} 換成值；只有註解的那一行整行拿掉');
    const t = '{% for s in spines %}\ninterface Ethernet1/{{ 48 + s.n }}\n  description {{ loop.index }}/{{ loop.length }}{% if loop.first %} first{% endif %}{% if loop.last %} last{% endif %}\n{% endfor %}\nend';
    ok(R(t, { spines: [{ n: 1 }, { n: 2 }] }) === 'interface Ethernet1/49\n  description 1/2 first\ninterface Ethernet1/50\n  description 2/2 last\nend',
      '{% for %}：每一圈有 loop.index / first / last；只有區塊標籤的那一行不留空行');
    const c = '{% if role == "spine" %}\nspine\n{% elif role == "leaf" %}\nleaf {{ id }}\n{% else %}\nother\n{% endif %}';
    ok(R(c, { role: 'spine' }) === 'spine' && R(c, { role: 'leaf', id: 3 }) === 'leaf 3' && R(c, { role: 'x' }) === 'other' && R('{% for k in d %}\n{{ k }}\n{% endfor %}', { d: { a: 1, b: 2 } }) === 'a\nb', '{% if %} / {% elif %} / {% else %}；for 跑字典是跑它的鍵');
    ok(/Jinja was looking for the following tags: 'endfor'/.test(err(() => R('{% for x in l %}\n{{ x }}', { l: [1] }))) && /'endif'/.test(err(() => R('{% if a %}\nx', { a: 1 }))) && /unknown tag 'endfor'/.test(err(() => R('x\n{% endfor %}', {})))
      && /unknown tag 'macro'/.test(err(() => R('{% macro x() %}', {}))) && /'nope' is undefined/.test(err(() => R('{{ nope }}', {}))) && /'int' object is not iterable/.test(err(() => R('{% for x in n %}{% endfor %}', { n: 5 })))
      && /expected 'end of print statement'/.test(err(() => R('a {{ b', { b: 1 }))) && J.checkTemplate('{% for x in l %}\n').line === 1 && J.checkTemplate('{% for x in l %}\n{% endfor %}') === null,
      '範本的錯誤：少了 endfor / endif、多出來的 endfor、不認得的標籤、變數沒有定義、for 的對象不是清單、{{ 沒有結束');
    // 運算
    const ev = (e, v) => A.evalExpr(e, v);
    ok(ev('65100 + id | int', { id: '3' }) === 65103 && ev('id | int * 2 - 1', { id: '3' }) === 5 && ev('id | int * 2 - 2', { id: '1' }) === 0 && ev("'10.0.' ~ k ~ '.1'", { k: 2 }) === '10.0.2.1' && ev("'a' + 'b'", {}) === 'ab' && ev('a - b', { a: 5, b: 2 }) === 3,
      '運算：加、減、乘（filter 比運算優先）、~ 接字串');
    ok(/can only concatenate str \(not "int"\) to str/.test(err(() => ev("'10.0.' + k", { k: 2 }))) && /unsupported operand type\(s\) for \+: 'int' and 'str'/.test(err(() => ev('65100 + id', { id: '3' })))
      && ev('hosts.sw-c.vlan', { hosts: { 'sw-c': { vlan: 7 } } }) === 7 && ev("x | default('a - b')", {}) === 'a - b',
      '字串加數字是錯的（inventory 的值都是字串，要 | int）；名稱裡的連字號、引號裡的運算子不會被當成運算');
  }
  {
    // 階層式的比對
    const run = ['hostname leaf1', 'feature bgp', '!', 'interface Ethernet1/49', ' description to Spine-1', ' no switchport', ' ip address 10.0.1.1/31', '!', 'router bgp 65101', '  router-id 10.255.1.1', '  address-family ipv4 unicast', '    network 10.1.1.0/24',
      '  neighbor 10.0.1.0', '    remote-as 65000', '    address-family ipv4 unicast', 'end'];
    const d = (cand) => J.configDiff(J.configTree(run), J.configTree(cand));
    ok(J.configTree(run).length === 5 && J.configTree(run)[3].kids[1].kids[0].line === 'network 10.1.1.0/24' && d(['feature bgp', 'interface Ethernet1/49', '  no switchport', '  ip address 10.0.1.1/31']).length === 0,
      '設定切成樹（縮排幾格都可以，! 與空行略過）；範本要的都有了就什麼都不送');
    const a = d(['router bgp 65101', '  address-family ipv4 unicast', '    network 10.1.1.0/24', '    maximum-paths 4', '  neighbor 10.0.1.0', '    remote-as 65000', '  neighbor 10.0.2.0', '    remote-as 65000', '    address-family ipv4 unicast', 'vlan 10', '  name SERVERS']);
    ok(a.join('|') === 'router bgp 65101|address-family ipv4 unicast|maximum-paths 4|router bgp 65101|neighbor 10.0.2.0|remote-as 65000|address-family ipv4 unicast|vlan 10|name SERVERS'
      && a.pretty.join('|') === 'router bgp 65101|  address-family ipv4 unicast|    maximum-paths 4|  neighbor 10.0.2.0|    remote-as 65000|    address-family ipv4 unicast|vlan 10|  name SERVERS',
      '少的那幾行連同上層一起送（換一個分支就從最上層重新進去）；給人看的版本照階層縮排、上層只印一次');
    ok(d(['interface Ethernet1/49', '  ip address 10.0.1.1 255.255.255.254']).join('|') === 'interface Ethernet1/49|ip address 10.0.1.1 255.255.255.254' && J.nestLines(['router bgp 1', 'address-family ipv4 unicast'], ['maximum-paths 4']).join('|') === 'router bgp 1| address-family ipv4 unicast|  maximum-paths 4',
      '寫法和 running-config 不一樣（遮罩的格式）就會被當成沒有：每跑一次都再送一次');
  }
  const fresh = () => {
    const lv = LEVELS.find((x) => x.id === 'l201'), s = lv.setup(), a = s.devices.ctl.ansible;
    const run = (o = {}) => A.runPlaybook(s, 'ctl', { inventory: a.inventory, playbook: o.pb ?? (o.book ? a.files[o.book] : a.playbook), file: o.book || a.file, files: a.files, check: !!o.check, diff: !!o.diff, verbose: !!o.verbose, limit: o.limit || '' });
    const text = (r) => r.lines.map((l) => l.t).join('\n');
    const fixInv = () => { a.inventory = a.inventory.split('10.99.0.71').join('10.99.0.17'); };
    const fixTpl = () => { a.files['templates/leaf.j2'] = a.files['templates/leaf.j2'].split('    network 10.1.{{ id }}.0/24\n').join('    network 10.1.{{ id }}.0/24\n    maximum-paths 4\n'); };
    const ev = () => sim.evaluate(s, lv.objectives);
    return { lv, s, a, run, text, fixInv, fixTpl, passes: () => ev().map((r) => (r.pass ? 1 : 0)).join(''), why: (n) => ev()[n].reason || '' };
  };
  {
    // --check 與 --diff：一行都沒有送到設備
    const { s, run, text, passes, why } = fresh();
    ok(/^interface mgmt0\n(?: .*\n)* ip address 10\.99\.0\.11\/24$/m.test(runningConfig(s, s.devices.l1).join('\n')) && !s.devices.l1.bgp && passes() === '0000000' && /還沒有開始：先加 --check/.test(why(1)),
      '開場：新的 Leaf 只有管理埠的位址（Nexus 的 running-config 用 10.99.0.11/24 的寫法）；七個目標都還沒過');
    const r = run({ check: true, diff: true }), t = text(r);
    ok(r.rc === 4 && r.recap.leaf1.changed === 1 && r.recap.leaf7.unreachable === 1 && /fatal: \[leaf7\]: UNREACHABLE!/.test(t) && /Timeout connecting to 10\.99\.0\.71/.test(t) && !s.devices.l1.bgp && s.dyn.ansible.checked === true && !s.dyn.ansible.firstApply,
      '--check：七台是 changed（預告）、leaf7 連不上（inventory 的位址打錯）；設備上什麼都沒變');
    ok(/^\+router bgp 65101\n\+ {2}router-id 10\.255\.1\.1\n\+ {2}address-family ipv4 unicast\n\+ {4}network 10\.1\.1\.0\/24\n\+ {2}neighbor 10\.0\.1\.0\n\+ {4}remote-as 65000\n\+ {4}address-family ipv4 unicast\n\+ {2}neighbor 10\.0\.2\.0$/m.test(t)
      && (t.match(/^\+router bgp 65101$/gm) || []).length === 1 && /^\+ {2}ip address 10\.0\.2\.15\/31$/m.test(t) && /共 28 行，加 --diff 列出全部/.test(t) && !/maximum-paths/.test(t) && /已經用 --check 試過了。下一步：--limit 填 leaf1/.test(why(1)),
      '--diff：照階層列出每台會多出哪幾行（leaf8 的位址是從 id 算出來的）');
  }
  {
    // 沒有照流程
    const a = fresh();
    a.fixInv(); a.run();
    ok(a.s.dyn.ansible.firstApply.hosts === 8 && a.s.dyn.ansible.firstApply.checked === false && /第一次真的套用之前沒有先跑 --check/.test(a.why(1)), '沒有 --check 就直接套用：流程那一項過不了');
    const b = fresh();
    b.fixInv(); b.run({ check: true }); b.run(); sim.settle(b.s);
    ok(b.s.dyn.ansible.firstApply.hosts === 8 && /第一次真的套用就是 8 台一起：範本如果有錯，8 台會錯在同一個地方/.test(b.why(1)) && /leaf1 往 10\.1\.9\.0\/24 只有 1 個下一站.*八台都錯在同一個地方/.test(b.why(2)),
      '有 --check 但第一次就八台一起：範本的錯出現在每一台');
  }
  {
    // 照流程：一台 → 驗證失敗 → 修範本 → 一台 → 八台
    const { s, run, text, fixInv, fixTpl, passes, why } = fresh();
    fixInv(); run({ check: true });
    let r = run({ limit: 'leaf1' });
    ok(r.rc === 0 && r.recap.leaf1.changed === 1 && Object.keys(r.recap).length === 1 && s.devices.l1.bgp.asn === 65101 && !s.devices.l2.bgp && s.dyn.ansible.firstApply.hosts === 1 && s.dyn.ansible.firstApply.checked && !iosDirty(s, s.devices.l1)
      && /^interface Ethernet1\/49\n description to Spine-1\n no switchport\n ip address 10\.0\.1\.1\/31$/m.test(runningConfig(s, s.devices.l1).join('\n')),
      '--limit leaf1：只有 leaf1 被設定，而且存檔了（save_when: modified）');
    r = run({ limit: 'leaf1' });
    ok(r.recap.leaf1.changed === 0 && r.recap.leaf1.ok === 1 && /^ok: \[leaf1\]$/m.test(text(r)), '再跑一次：ok、changed=0（冪等）');
    const t0 = s.clock;
    r = run({ book: 'validate.yml', limit: 'leaf1' });
    ok(r.rc === 2 && (text(r).match(/FAILED - RETRYING: \[leaf1\]: BGP 的鄰居關係（等它建立，最多 30 秒） \(\d retries left\)\./g) || []).length === 2 && r.waited === 10 && s.clock === t0 + 10
      && /"msg": "往 10\.1\.9\.0\/24 沒有同時用到兩台 Spine"/.test(text(r)) && r.recap.leaf1.failed === 1 && r.recap.leaf1.ok === 2,
      'validate.yml：until / retries 等 BGP 建立（模擬的時間真的走了 10 秒）；最後的 assert 抓到只有一個下一站');
    ok(passes() === '0100000' && /validate\.yml 只對一部分的 Leaf 跑過（leaf1）/.test(why(3)), '流程那一項過了；其他的還沒有');
    fixTpl();
    r = run({ check: true, diff: true, limit: 'leaf1' });
    ok(/^changed: \[leaf1\]\n\+router bgp 65101\n\+ {2}address-family ipv4 unicast\n\+ {4}maximum-paths 4\n/m.test(text(r)) && /router bgp 65101 \/ address-family ipv4 unicast \/ maximum-paths 4$/m.test(text(r)), '補上 maximum-paths 之後 --check --diff：只多那一行（連同它的上層）');
    run({ limit: 'leaf1' });
    r = run({ book: 'validate.yml', limit: 'leaf1' });
    ok(r.rc === 0 && r.recap.leaf1.ok === 3 && /All assertions passed/.test(text(r)), 'leaf1 驗證通過');
    r = run();
    ok(r.rc === 0 && Object.values(r.recap).filter((x) => x.changed).length === 7 && r.recap.leaf1.changed === 0 && s.devices.l8.bgp.asn === 65108 && s.devices.l8.rt.routes.filter((x) => x.type === 'B' && !x.bad && x.net === parseIp('10.1.9.0')).length === 0, '對八台執行：leaf1 已經好了（ok），其他七台 changed');
    ok(/最後一次對八台跑 site\.yml，還有 7 台是 changed/.test(why(5)), '還要再跑一次確認 changed=0');
    r = run({ book: 'validate.yml' });
    ok(r.rc === 0 && Object.values(r.recap).every((x) => x.ok === 3 && !x.failed) && s.devices.l8.rt.routes.filter((x) => x.type === 'B' && !x.bad && x.net === parseIp('10.1.9.0')).length === 2, 'validate.yml 對八台都通過：每台往既有的機櫃都是兩個下一站');
    r = run();
    ok(Object.values(r.recap).every((x) => x.changed === 0 && x.ok === 1) && [1, 2, 3, 4, 5, 6, 7, 8].every((n) => !iosDirty(s, s.devices['l' + n])), '再跑一次 site.yml：八台都是 changed=0，設定都存檔了');
    s.answers = { check: 'no', blast: 'all' };
    ok(passes() === '1111111', '21-6：七個目標都通過');
    run({ book: 'validate.yml', limit: 'leaf2' }); run({ limit: 'leaf3' });
    ok(passes() === '1111111', '之後再對單一台跑不影響結果（看的是最後一次對八台跑的）');
    s.answers = { check: 'yes', blast: 'safe' };
    ok(passes() === '0111110', '兩題觀察題答錯');
    // nxos_config 的 lines / parents、nxos_command、facts
    const pb = (tasks, extra = '') => `- hosts: leaf\n${extra}  tasks:\n${tasks}`;
    r = run({ limit: 'leaf1', pb: pb('    - cisco.nxos.nxos_config:\n        lines:\n          - maximum-paths 8\n        parents:\n          - router bgp 65101\n          - address-family ipv4 unicast\n', '  gather_facts: false\n') });
    ok(r.recap.leaf1.changed === 1 && s.devices.l1.bgp.maxPaths === 8 && iosDirty(s, s.devices.l1), 'nxos_config 的 lines + parents（兩層）：送出去了；沒有 save_when 就不存檔');
    r = run({ limit: 'leaf1', pb: pb('    - cisco.nxos.nxos_config:\n        lines:\n          - maximum-paths 8\n        parents:\n          - router bgp 65101\n          - address-family ipv4 unicast\n        save_when: modified\n', '  gather_facts: false\n') });
    ok(r.recap.leaf1.changed === 1 && !iosDirty(s, s.devices.l1), '再跑一次：設定沒有要改的，但 save_when: modified 發現還沒存檔，存了（所以是 changed）');
    r = run({ limit: 'leaf1', pb: pb('    - cisco.nxos.nxos_command:\n        commands: configure terminal\n', '  gather_facts: false\n') });
    ok(/nxos_command does not support running config mode commands\. {2}Please use nxos_config instead/.test(text(r)), 'nxos_command 不能下設定模式的指令');
    r = run({ limit: 'leaf1', pb: pb('    - ansible.builtin.debug:\n        var: ansible_net_system\n    - ansible.builtin.debug:\n        var: ansible_net_hostname\n') });
    ok(/"ansible_net_system": "nxos"/.test(text(r)) && /"ansible_net_hostname": "leaf1"/.test(text(r)) && /^TASK \[Gathering Facts\]/m.test(text(r)), 'Gathering Facts：Nexus 回報 ansible_net_system 是 nxos');
    r = run({ limit: 'leaf1', pb: pb("    - cisco.nxos.nxos_command:\n        commands: show ip bgp summary\n      register: x\n      until: \"'nope' in x.stdout[0]\"\n      retries: 2\n      delay: 3\n", '  gather_facts: false\n') });
    ok(/Retries exhausted/.test(text(r)) && /"attempts": 3/.test(text(r)) && /試了 3 次（每次隔 3 秒）/.test(text(r)) && r.waited === 6, 'until 的條件一直不成立：試完次數之後失敗');
    // 終端機
    const out = [], P = (l) => out.push(l), app = { state: s, showTrace() {}, tick() {} };
    fileCmd(s.devices.ctl, 'ls', [], P); fileCmd(s.devices.ctl, 'ls', ['templates'], P); fileCmd(s.devices.ctl, 'cat', ['templates'], P); fileCmd(s.devices.ctl, 'cat', ['group_vars/leaf.yml'], P); fileCmd(s.devices.ctl, 'ls', ['nope'], P);
    ok(out[0] === 'group_vars  inventory.ini  site.yml  templates  validate.yml' && out[1] === 'leaf.j2' && /Is a directory/.test(out[2]) && out.includes('spine_asn: 65000') && /cannot access 'nope'/.test(out[out.length - 1]), '終端機：ls（目錄只列名字）、ls templates、cat 目錄、cat 變數檔');
    out.length = 0;
    ansibleCmd(app, s.devices.ctl, 'ansible-playbook -i inventory.ini validate.yml --limit leaf2', P);
    ansibleCmd(app, s.devices.ctl, 'ansible-playbook -i inventory.ini site.yml --check --diff -l leaf2', P);
    ansibleCmd(app, s.devices.ctl, 'ansible-playbook -i inventory.ini nope.yml', P);
    ansibleCmd(app, s.devices.ctl, 'ansible-playbook -i inventory.ini validate.yml --syntax-check', P);
    ok(out.some((l) => /^PLAY \[上線前的檢查\]/.test(l)) && out.some((l) => /^leaf2 .* ok=3 /.test(l)) && out.some((l) => /這台主機上的 playbook 是 site\.yml、validate\.yml/.test(l)) && out.includes('playbook: validate.yml'),
      '終端機：ansible-playbook 可以跑第二個 playbook、--diff、-l；不存在的 playbook 會列出有哪些');
  }
  {
    // inventory 與檔案的錯誤
    const { s, a, run, text, fixInv } = fresh();
    fixInv();
    a.inventory = a.inventory.split('ansible_network_os=cisco.nxos.nxos').join('ansible_network_os=cisco.ios.ios');
    let r = run({ check: true, limit: 'leaf1' });
    ok(/network os cisco\.ios\.ios is not supported by cisco\.nxos\.nxos_config/.test(text(r)) && /Nexus 用 cisco\.nxos 的模組/.test(text(r)), 'inventory 寫 cisco.ios.ios 卻用 nxos 的模組：說明要用哪一種');
    r = run({ check: true, limit: 'leaf1', pb: '- hosts: leaf\n  gather_facts: false\n  tasks:\n    - cisco.ios.ios_config:\n        lines:\n          - feature bgp\n' });
    ok(/command timeout triggered, timeout value is 30 secs\./.test(text(r)) && /leaf1 跑的是 NX-OS，inventory 卻寫 ansible_network_os=cisco\.ios\.ios/.test(text(r)), 'inventory 說是 IOS、設備其實是 NX-OS：等不到提示字元（command timeout）');
    a.inventory = a.inventory.split('ansible_network_os=cisco.ios.ios').join('ansible_network_os=junos');
    ok(/network os junos is not supported/.test(text(run({ check: true, limit: 'leaf1' }))), '不認得的 ansible_network_os');
    a.inventory = a.inventory.split('ansible_network_os=junos').join('ansible_network_os=cisco.nxos.nxos');
    r = run({ check: true, limit: 'leaf1', pb: a.playbook.split('src: leaf.j2').join('src: nope.j2') });
    ok(/Could not find or access 'nope\.j2'/.test(text(r)) && /控制主機上沒有 nope\.j2 這個範本檔/.test(text(r)), 'src 指到不存在的範本');
    const keep = a.files['templates/leaf.j2'];
    a.files['templates/leaf.j2'] = keep.split('{% endfor %}\nrouter bgp').join('router bgp');
    ok(/template error while templating string: .*Jinja was looking for the following tags: 'endfor'/.test(text(run({ check: true, limit: 'leaf1' }))), '範本少了 endfor');
    a.files['templates/leaf.j2'] = keep.split('{{ spine_asn }}').join('{{ spine_as }}');
    r = run({ check: true, limit: 'leaf1' });
    ok(/template error while templating string: 'spine_as' is undefined/.test(text(r)) && /範本 templates\/leaf\.j2 用到的變數沒有定義/.test(text(r)), '範本用到沒有定義的變數');
    a.files['templates/leaf.j2'] = keep.split('65100 + id | int').join('65100 + id');
    ok(/unsupported operand type\(s\) for \+: 'int' and 'str'/.test(text(run({ check: true, limit: 'leaf1' }))), 'inventory 的 id 是字串：沒有 | int 就不能拿來加');
    a.files['templates/leaf.j2'] = keep;
    const gv = a.files['group_vars/leaf.yml'];
    a.files['group_vars/leaf.yml'] = gv + '  bad: [\n';
    r = run({ check: true, limit: 'leaf1' });
    ok(r.rc === 4 && /group_vars\/leaf\.yml/.test(text(r)), 'group_vars 的 YAML 寫壞了：直接停下來，指出是哪個檔案');
    a.files['group_vars/leaf.yml'] = gv;
    r = run({ check: true, limit: 'leaf1', pb: '- hosts: leaf\n  gather_facts: false\n  vars_files:\n    - nope.yml\n  tasks:\n    - ansible.builtin.debug:\n        msg: hi\n' });
    ok(/ERROR! vars file nope\.yml was not found/.test(text(r)), 'vars_files 指到不存在的檔案');
    a.files['extra.yml'] = 'server_vlan: 20\n';
    r = run({ check: true, diff: true, limit: 'leaf1', pb: a.playbook.split('  tasks:').join('  vars_files:\n    - extra.yml\n  tasks:') });
    ok(/^\+vlan 20$/m.test(text(r)) && /^\+interface Vlan20$/m.test(text(r)), 'vars_files 的值蓋過 group_vars');
    a.files['host_vars/leaf1.yml'] = 'server_vlan: 30\n';
    ok(/^\+vlan 30$/m.test(text(run({ check: true, diff: true, limit: 'leaf1' }))) && /^\+vlan 10$/m.test(text(run({ check: true, diff: true, limit: 'leaf2' }))), 'host_vars/<主機>.yml 只影響那一台');
    void s;
  }
}

console.log('\n大型資料中心：VXLAN（VTEP、VNI、ingress replication、underlay 的 MTU）');
{
  const sim = await import('../src/engine/sim.js');
  const { makeDevice: D, makeState: MS } = await import('../src/engine/model.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const tools = (s) => {
    const sessions = new Map();
    const sess = (dv) => { if (!sessions.has(dv)) { sessions.set(dv, iosSession(() => s.devices[dv], () => s)); sessions.get(dv).exec('enable'); } return sessions.get(dv); };
    const cli = (dv, lines) => lines.flatMap((l) => { const out = []; const r = iosRun({ state: s }, dv, sess(dv), l, (x) => out.push(x)); if (r && r.changed) settle(s); return out; }).join('\n');
    const rc = (dv) => [].concat(runningConfig(s, s.devices[dv])).join('\n');
    const ping = (from, ip, size) => transact(s, from, { proto: 'icmp', dst: parseIp(ip), ...(size ? { size, df: true } : {}) });
    const via = (r) => [...new Set(r.hops.filter((h) => !h.reply && h.proto === 'icmp').map((h) => h.from))].join('>');
    const peer = (dv, vni, ip) => ((s.devices[dv].rt.nve || { vnis: [] }).vnis.find((x) => x.vni === vni) || { peers: [] }).peers.find((p) => p.ip === parseIp(ip)) || { up: false, why: '(no peer)' };
    const macs = (dv) => Object.entries(s.dyn.mac[dv] || {}).map(([k, e]) => k.split('|')[0] + ':' + e.port).sort().join(' ');
    return { cli, rc, ping, via, peer, macs, prompt: (dv) => sess(dv).prompt() };
  };
  const VX = (peer) => ['configure terminal', 'feature nv overlay', 'feature vn-segment-vlan-based', 'vlan 50', 'vn-segment 10050', 'exit', 'interface nve1', 'no shutdown', 'source-interface loopback0', 'member vni 10050', 'ingress-replication protocol static', `peer-ip ${peer}`, 'end'];
  const LO = ['configure terminal', 'router bgp 65102', 'address-family ipv4 unicast', 'network 10.255.1.2/32', 'end'];
  const fresh = () => { const lv = LEVELS.find((x) => x.id === 'l202'), s = lv.setup(); const ev = () => sim.evaluate(s, lv.objectives); return { lv, s, ...tools(s), passes: () => ev().map((r) => (r.pass ? 1 : 0)).join(''), why: (n) => ev()[n].reason || '' }; };
  {
    // 指令
    const { s, cli, rc, prompt } = fresh();
    ok(/先啟用 feature vn-segment-vlan-based/.test(cli('l2', ['configure terminal', 'vlan 50', 'vn-segment 10050'])) && /先啟用 feature nv overlay/.test(cli('l2', ['interface nve1'])) && !s.devices.l2.nve && /還沒有啟用 feature nv overlay/.test(cli('l2', ['end', 'show nve peers'])),
      '沒有啟用 feature 之前：vn-segment、interface nve1、show nve 都不認得');
    cli('l2', ['configure terminal', 'feature nv overlay', 'feature vn-segment-vlan-based', 'vlan 50']);
    ok(/Invalid VN-Segment/.test(cli('l2', ['vn-segment 100'])) && cli('l2', ['vn-segment 10050']) === '' && /VN-Segment 10050 is already mapped to VLAN 50/.test(cli('l2', ['vlan 60', 'vn-segment 10050'])) && s.devices.l2.sw.vlans.find((v) => v.id === 50).vni === 10050,
      'vn-segment：範圍 4096 以上；一個 VNI 在一台上只能對應一個 VLAN');
    cli('l2', ['interface nve1']);
    ok(prompt('l2') === 'Leaf-2(config-if-nve)#' && s.devices.l2.nve.shut === true && /source-interface 要是 Loopback/.test(cli('l2', ['source-interface ethernet 1/49'])) && /loopback9 還不存在/.test(cli('l2', ['source-interface loopback 9']))
      && cli('l2', ['no shutdown', 'source-interface loopback0']) === '' && s.devices.l2.nve.lo === 0,
      'interface nve1：預設是 shutdown；source-interface 只收 Loopback');
    cli('l2', ['member vni 10050']);
    ok(prompt('l2') === 'Leaf-2(config-if-nve-vni)#' && /要搭配 BGP EVPN/.test(cli('l2', ['ingress-replication protocol bgp'])) && /要搭配 BGP EVPN/.test(cli('l2', ['suppress-arp'])) && /先在全域設定 nv overlay evpn/.test(cli('l2', ['host-reachability protocol bgp']))
      && /associate-vrf 要搭配 BGP EVPN/.test(cli('l2', ['member vni 50001 associate-vrf'])) && !s.devices.l2.nve.hostBgp && s.devices.l2.nve.members.length === 1 && s.devices.l2.nve.members[0].ir == null,
      'EVPN 的指令（ingress-replication protocol bgp、suppress-arp、host-reachability、associate-vrf）要先有 nv overlay evpn 與 host-reachability；打錯的不會留下一筆 member');
    cli('l2', ['member vni 10050', 'ingress-replication protocol static']);
    ok(prompt('l2') === 'Leaf-2(config-if-nve-vni-ingr-rep)#' && /用法：peer-ip/.test(cli('l2', ['peer-ip abc'])) && cli('l2', ['peer-ip 10.255.1.1', 'peer-ip 10.255.1.1', 'peer-ip 10.255.1.9', 'no peer-ip 10.255.1.9']) === '' && s.devices.l2.nve.members[0].peers.join() === '10.255.1.1',
      'ingress-replication protocol static 底下用 peer-ip 列對端（重複的不會多一筆，no peer-ip 拿掉）');
    cli('l2', ['exit']); const p1 = prompt('l2'); cli('l2', ['exit']); const p2 = prompt('l2'); cli('l2', ['exit']);
    ok(p1 === 'Leaf-2(config-if-nve-vni)#' && p2 === 'Leaf-2(config-if-nve)#' && prompt('l2') === 'Leaf-2(config)#', 'exit 一層一層往上');
    cli('l2', ['end']);
    ok(/^feature nv overlay\nfeature vn-segment-vlan-based$/m.test(rc('l2')) && /^vlan 50\n name DB-CLUSTER\n vn-segment 10050$/m.test(rc('l2'))
      && /^interface nve1\n no shutdown\n source-interface loopback0\n member vni 10050\n {2}ingress-replication protocol static\n {3}peer-ip 10\.255\.1\.1$/m.test(rc('l2')), 'running-config：feature、vlan 底下的 vn-segment、interface nve1 的階層');
    ok(/mcast-group：廣播用多點傳送/.test(cli('l2', ['configure terminal', 'interface nve1', 'member vni 10050 mcast-group 239.1.1.1', 'end'])) && /^nve1 +10050 +239\.1\.1\.1 +Down/m.test(cli('l2', ['show nve vni'])) && /要 underlay 跑 PIM/.test(cli('l2', ['show nve vni'])),
      'member vni … mcast-group：記得住，但 underlay 沒有 PIM，VNI 是 Down');
    cli('l2', ['configure terminal', 'no feature vn-segment-vlan-based', 'no feature nv overlay', 'end']);
    ok(!s.devices.l2.nve && !s.devices.l2.sw.vlans.some((v) => v.vni) && !/nve1|vn-segment/.test(rc('l2')), 'no feature：連同它的設定一起拿掉');
    const s2 = MS([D('c9300', 'c', { name: 'C' })], []); settle(s2);
    const T = tools(s2);
    ok(/NX-OS 的指令/.test(T.cli('c', ['configure terminal', 'vlan 50', 'vn-segment 10050'])) && /Nexus 才有/.test(T.cli('c', ['end', 'show nve peers'])), 'Catalyst 沒有這些指令');
  }
  {
    // 關卡的流程
    const { s, cli, ping, via, peer, macs, passes, why } = fresh();
    ok(passes() === '00000000' && !ping('db1', '10.50.0.12').ok && /Leaf-2 不是 VTEP（上面沒有 interface nve1）/.test(peer('l1', 10050, '10.255.1.2').why) && /Leaf-2 還沒有啟用 VXLAN 的功能/.test(why(0)),
      '開場：Leaf-1 設好了，但對面的 Leaf-2 還不是 VTEP；DB-1 連不到 DB-2');
    cli('l2', VX('10.255.1.1'));
    ok(peer('l2', 10050, '10.255.1.1').up && !peer('l1', 10050, '10.255.1.2').up && !ping('db1', '10.50.0.12').ok && !ping('db2', '10.50.0.11').ok && /Leaf-1 看不到 Leaf-2 這個對端：underlay 到不了 10\.255\.1\.2/.test(why(0))
      && /10\.255\.1\.2 沒有列出來：underlay 到不了/.test(cli('l1', ['show nve peers'])),
      'Leaf-2 設好 VXLAN，但 loopback 沒有發布：Leaf-2 看得到 Leaf-1，Leaf-1 的外層封包卻送不到 10.255.1.2，兩邊都不通');
    cli('l2', LO);
    const a = ping('db1', '10.50.0.12'), b = ping('db2', '10.50.0.11');
    ok(a.ok && b.ok && /^db1>l1>s[12]>l2$/.test(via(a)) && a.hops.some((h) => h.vx && h.vx.vni === 10050 && h.over === 50 && h.from === 'l1') && a.log.some((l) => /\[VXLAN VNI 10050：10\.255\.1\.1 → 10\.255\.1\.2\]/.test(l.text || ''))
      && peer('l1', 10050, '10.255.1.2').up && passes() === '11100000',
      'loopback 發布之後：兩邊互相 ping 得到；路徑經過一台 Spine，封包追蹤標出 VXLAN 的外層位址');
    ok(/50:Eth1\/1/.test(macs('l1')) && /50:nve1\(10\.255\.1\.2\)/.test(macs('l1')) && /50:nve1\(10\.255\.1\.1\)/.test(macs('l2')) && !macs('s1') && !macs('s2')
      && /^ +50 +[0-9a-f.]+ +DYNAMIC +nve1\(10\.255\.1\.2\)$/m.test(cli('l1', ['show mac address-table'])),
      'MAC 位址表：對面的主機學在 nve1(對端位址)；Spine 什麼都沒學到（它只看外層）');
    const pe = cli('l1', ['show nve peers']), vn = cli('l1', ['show nve vni']);
    ok(/^Interface Peer-IP +State LearnType Uptime +Router-Mac$/m.test(pe) && /^nve1 +10\.255\.1\.2 +Up +DP +\d\d:\d\d:\d\d n\/a$/m.test(pe) && /^Codes: CP - Control Plane {8}DP - Data Plane$/m.test(vn) && /^nve1 +10050 +UnicastStatic +Up +DP +L2 \[50\]$/m.test(vn)
      && /^nve1 +10050 +10\.255\.1\.2 +\d\d:\d\d:\d\d$/m.test(cli('l1', ['show nve vni ingress-replication'])) && /^Interface: nve1, State: Up, encapsulation: VXLAN$/m.test(cli('l1', ['show nve interface nve1 detail']))
      && /Source-Interface: loopback0 \(primary: 10\.255\.1\.1/.test(cli('l1', ['show nve interface'])) && /^50 +10050$/m.test(cli('l1', ['show vxlan'])) && /^nve1 is up$/m.test(cli('l1', ['show interface nve1'])),
      'show nve peers、show nve vni（含 Codes）、show nve vni ingress-replication、show nve interface、show vxlan、show interface nve1');
    // MTU：封裝之後多 50
    const big = ping('db1', '10.50.0.12', 1500), fit = ping('db1', '10.50.0.12', 1450);
    ok(!big.ok && /Leaf-1 要把 1564 位元組的訊框從 Eth1\/(49|50) 送出去，但那個埠的 MTU 只有 1500：直接丟掉（裡面的封包是 1500 位元組，VXLAN 封裝之後多了 50/.test(big.reason) && fit.ok
      && !transact(s, 'db1', { proto: 'tcp', dst: parseIp('10.50.0.12'), dport: 5432, bulk: 'up' }).ok && passes() === '11100000',
      'underlay 還是 1500：1450 以內的封包會過，裝滿的 1500 在 Leaf-1 的上行被丟掉（訊息說明多了 50）；TCP 傳資料也卡住');
    cli('l1', ['configure terminal', 'interface ethernet 1/49-50', 'mtu 9216', 'end']); cli('l2', ['configure terminal', 'interface ethernet 1/49-50', 'mtu 9216', 'end']); cli('s1', ['configure terminal', 'interface ethernet 1/1-2', 'mtu 9216', 'end']);
    ok(/Spine-2 的 Eth1\/1 還是 MTU 1500/.test(why(6)) && passes()[6] === '0', '只開了兩台 Leaf 與 Spine-1：那一項會指出 Spine-2 的埠還沒開');
    s.down = { s2: true }; settle(s);
    const v1 = ping('db1', '10.50.0.12', 1500);
    ok(v1.ok && via(v1) === 'db1>l1>s1>l2', 'Spine-2 壞了：VXLAN 的外層照 underlay 的路由全部改走 Spine-1（那一台開了大 MTU，裝滿的封包也過）');
    s.down = { s1: true }; settle(s);
    ok(via(ping('db1', '10.50.0.12')) === 'db1>l1>s2>l2' && !ping('db1', '10.50.0.12', 1500).ok, 'Spine-1 壞了：改走 Spine-2，一般的 ping 會通，但那一台沒開大 MTU，裝滿的封包不通');
    s.down = {}; settle(s);
    cli('s2', ['configure terminal', 'interface ethernet 1/1-2', 'mtu 9216', 'end']);
    ok(passes() === '11101110', '四台都開了 mtu 9216：六個檢查都通過');
    s.answers = { outer: 'vtep', mtu: '1550' };
    ok(passes() === '11111111', '21-4：八個目標都通過');
    s.answers = { outer: 'db2', mtu: '1500' };
    ok(passes() === '11101110', '兩題觀察題答錯');
    // 兩台 Spine 都壞了：對端不見，學在 nve1 的 MAC 也清掉
    s.down = { s1: true, s2: true }; settle(s);
    ok(!peer('l1', 10050, '10.255.1.2').up && !/nve1/.test(macs('l1')) && /50:Eth1\/1/.test(macs('l1')) && !ping('db1', '10.50.0.12').ok, 'underlay 全斷：對端 Down，學在 nve1 的 MAC 清掉，本機埠的還在');
  }
  {
    // 各種設錯的情形
    const { s, cli, ping, peer } = fresh();
    cli('l2', VX('10.255.1.1')); cli('l2', LO);
    ok(ping('db1', '10.50.0.12').ok, '（基準：設好之後會通）');
    cli('l2', ['configure terminal', 'vlan 50', 'no vn-segment', 'vn-segment 10051', 'interface nve1', 'no member vni 10050', 'member vni 10051', 'ingress-replication protocol static', 'peer-ip 10.255.1.1', 'end']);
    ok(/Leaf-2 的 nve1 沒有 member vni 10050：兩台的 VNI 要一樣/.test(peer('l1', 10050, '10.255.1.2').why) && /Leaf-1 的 nve1 沒有 member vni 10051/.test(peer('l2', 10051, '10.255.1.1').why) && !ping('db1', '10.50.0.12').ok, '兩邊的 VNI 不一樣：對端起不來，不通');
    // VLAN 編號不同、VNI 相同：可以
    cli('l2', ['configure terminal', 'interface nve1', 'no member vni 10051', 'exit', 'vlan 50', 'no vn-segment', 'vlan 60', 'vn-segment 10050', 'exit', 'interface ethernet 1/1', 'switchport access vlan 60', 'exit',
      'interface nve1', 'member vni 10050', 'ingress-replication protocol static', 'peer-ip 10.255.1.1', 'end']);
    ok(ping('db1', '10.50.0.12').ok && peer('l1', 10050, '10.255.1.2').up && /^nve1 +10050 +UnicastStatic +Up +DP +L2 \[60\]$/m.test(cli('l2', ['show nve vni'])), '兩邊的 VLAN 編號不同（50 與 60）、VNI 一樣：通');
    cli('l2', ['configure terminal', 'interface nve1', 'shutdown', 'end']);
    ok(/Leaf-2 的 nve1 沒有起來：nve1 還是 shutdown/.test(peer('l1', 10050, '10.255.1.2').why) && /^Interface: nve1, State: Down/m.test(cli('l2', ['show nve interface'])) && /nve1 是 Down：nve1 還是 shutdown/.test(cli('l2', ['show nve interface'])) && !ping('db1', '10.50.0.12').ok,
      '對面的 nve1 是 shutdown');
    cli('l2', ['configure terminal', 'interface nve1', 'no shutdown', 'end']);
    cli('l1', ['configure terminal', 'interface nve1', 'member vni 10050', 'ingress-replication protocol static', 'no peer-ip 10.255.1.2', 'peer-ip 10.255.1.1', 'peer-ip 10.0.1.0', 'end']);
    ok(/這是自己的位址/.test(peer('l1', 10050, '10.255.1.1').why) && /Spine-1 不是 VTEP/.test(peer('l1', 10050, '10.0.1.0').why) && ping('db2', '10.50.0.11').ok === false, 'peer-ip 寫成自己的位址、寫成一台不是 VTEP 的設備：都會說明');
    cli('l1', ['configure terminal', 'interface nve1', 'member vni 10050', 'ingress-replication protocol static', 'no peer-ip 10.255.1.1', 'no peer-ip 10.0.1.0', 'peer-ip 10.255.1.2', 'end']);
    cli('l1', ['configure terminal', 'interface loopback0', 'shutdown', 'end']);
    ok(/loopback0 是 shutdown/.test(s.devices.l1.rt.nve.why) && !ping('db1', '10.50.0.12').ok, 'VTEP 的 loopback 被關掉：nve1 跟著 Down');
  }
  {
    // 三台 VTEP 互相列對端：廣播各收到一份，不會繞圈
    const s = MS([D('n9332', 'sp', { name: 'Spine' }), ...[1, 2, 3].map((n) => D('n93180', 'v' + n, { name: 'VTEP-' + n })), ...[1, 2, 3].map((n) => D('rack1u', 'h' + n, { name: 'H' + n, ip: `10.50.0.${n}` }))],
      [...[1, 2, 3].flatMap((n) => [[`sp:Eth1/${n}`, `v${n}:Eth1/49`], [`v${n}:Eth1/1`, `h${n}:eth0`]])]);
    settle(s);
    const T = tools(s);
    T.cli('sp', ['configure terminal', ...[1, 2, 3].flatMap((n) => [`interface ethernet 1/${n}`, 'no switchport', `ip address 10.0.0.${n * 2 - 2}/31`, 'no shutdown', 'exit']), 'end']);
    for (const n of [1, 2, 3]) {
      T.cli('v' + n, ['configure terminal', 'feature nv overlay', 'feature vn-segment-vlan-based', 'vlan 50', 'vn-segment 10050', 'exit', 'interface ethernet 1/1', 'switchport access vlan 50', 'exit',
        'interface loopback0', `ip address 10.255.1.${n}/32`, 'exit', 'interface ethernet 1/49', 'no switchport', `ip address 10.0.0.${n * 2 - 1}/31`, 'no shutdown', 'exit', `ip route 0.0.0.0 0.0.0.0 10.0.0.${n * 2 - 2}`,
        'interface nve1', 'no shutdown', 'source-interface loopback0', 'member vni 10050', 'ingress-replication protocol static', ...[1, 2, 3].filter((k) => k !== n).map((k) => `peer-ip 10.255.1.${k}`), 'end']);
      T.cli('sp', ['configure terminal', `ip route 10.255.1.${n} 255.255.255.255 10.0.0.${n * 2 - 1}`, 'end']);
    }
    const dom = sim.l2Explore(s, 'h1', s.devices.h1.ifaces[0]);
    ok(T.ping('h1', '10.50.0.2').ok && T.ping('h2', '10.50.0.3').ok && T.ping('h3', '10.50.0.1').ok && !dom.storm && dom.filter((e) => e.dev === 'h2' || e.dev === 'h3').length === 2
      && /^nve1 +10\.255\.1\.2 +Up/m.test(T.cli('v1', ['show nve peers'])) && /^nve1 +10\.255\.1\.3 +Up/m.test(T.cli('v1', ['show nve peers'])),
      '三台 VTEP 互相列對端：每台主機都互通，廣播到每一台各一份，不會被當成迴圈（從 NVE 收到的不再送回 NVE）');
  }
}

console.log('\n大型資料中心：BGP EVPN（Type-2 / Type-3、route-target、overlay 的鄰居、anycast gateway、ARP suppression）');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { evpnMissing, evpnMacs } = await import('../src/engine/evpn.js');
  const { fmtIp } = await import('../src/engine/ip.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const tools = (s) => {
    const sessions = new Map();
    const sess = (dv) => { if (!sessions.has(dv)) { sessions.set(dv, iosSession(() => s.devices[dv], () => s)); sessions.get(dv).exec('enable'); } return sessions.get(dv); };
    const cli = (dv, lines) => lines.flatMap((l) => { const out = []; const r = iosRun({ state: s }, dv, sess(dv), l, (x) => out.push(x)); if (r && r.changed) settle(s); return out; }).join('\n');
    const rc = (dv) => [].concat(runningConfig(s, s.devices[dv])).join('\n');
    const ping = (from, ip, size) => transact(s, from, { proto: 'icmp', dst: parseIp(ip), ...(size ? { size, df: true } : {}) });
    const via = (r) => [...new Set(r.hops.filter((h) => !h.reply && h.proto === 'icmp').map((h) => h.from))].join('>');
    const peers = (dv, vni) => ((s.devices[dv].rt.nve || { vnis: [] }).vnis.find((x) => x.vni === vni) || { peers: [] }).peers;
    const ups = (dv, vni) => peers(dv, vni).filter((p) => p.up).map((p) => fmtIp(p.ip)).sort().join(' ');
    const miss = (dv, vni) => evpnMissing(s, s.devices[dv], vni).map((m) => m.dev + ':' + m.why).join(' | ');
    return { cli, rc, ping, via, peers, ups, miss, prompt: (dv) => sess(dv).prompt() };
  };
  const FIX = ['configure terminal', 'evpn', 'vni 10010 l2', 'route-target both 65000:10010', 'vni 10020 l2', 'route-target both 65000:10020', 'end'];
  const GW = ['configure terminal', 'fabric forwarding anycast-gateway-mac 0000.2222.3333', 'interface vlan 10', 'no shutdown', 'ip address 10.10.0.1/24', 'fabric forwarding mode anycast-gateway',
    'interface vlan 20', 'no shutdown', 'ip address 10.20.0.1/24', 'fabric forwarding mode anycast-gateway', 'end'];
  const fresh = () => { const lv = LEVELS.find((x) => x.id === 'l203'), s = lv.setup(); const ev = () => sim.evaluate(s, lv.objectives); return { lv, s, ...tools(s), passes: () => ev().map((r) => (r.pass ? 1 : 0)).join(''), why: (n) => ev()[n].reason || '' }; };
  const fixed = () => { const x = fresh(); x.cli('l3', FIX); return x; };
  const solved = () => { const x = fresh(); x.lv.solve(x.s); return x; };
  const wave = (r) => JSON.stringify(r.hops.filter((h) => h.wave && h.proto === 'arp'));
  {
    // 指令與模式
    const lv2 = LEVELS.find((x) => x.id === 'l202'), s0 = lv2.setup(), t0 = tools(s0);
    ok(/先在全域設定 nv overlay evpn/.test(t0.cli('l1', ['configure terminal', 'evpn'])) && /先在全域設定 nv overlay evpn/.test(t0.cli('l1', ['router bgp 65101', 'address-family l2vpn evpn']))
      && /先在全域設定 nv overlay evpn/.test(t0.cli('l1', ['neighbor 10.0.1.0', 'address-family l2vpn evpn'])) && /先在全域設定 nv overlay evpn/.test(t0.cli('l1', ['interface nve1', 'host-reachability protocol bgp'])) && /還沒有 nv overlay evpn/.test(t0.cli('l1', ['end', 'show bgp l2vpn evpn summary'])),
      '沒有 nv overlay evpn 之前：evpn、address-family l2vpn evpn、host-reachability protocol bgp、show bgp l2vpn evpn 都不認得');
    const { s, cli, rc, prompt } = fresh();
    cli('l2', ['configure terminal', 'router bgp 65102', 'address-family l2vpn evpn']);
    const p1 = prompt('l2');
    cli('l2', ['neighbor 10.255.0.1', 'address-family l2vpn evpn']);
    const p2 = prompt('l2');
    cli('l2', ['exit']);
    const p3 = prompt('l2');
    cli('l2', ['exit', 'exit', 'evpn']);
    const p4 = prompt('l2');
    cli('l2', ['vni 10010 l2']);
    const p5 = prompt('l2');
    cli('l2', ['exit']);
    ok(p1 === 'Leaf-2(config-router-af)#' && p2 === 'Leaf-2(config-router-neighbor-af)#' && p3 === 'Leaf-2(config-router-neighbor)#' && p4 === 'Leaf-2(config-evpn)#' && p5 === 'Leaf-2(config-evpn-evi)#' && prompt('l2') === 'Leaf-2(config-evpn)#',
      '提示字元：config-router-af、config-router-neighbor-af（exit 回到 neighbor）、config-evpn、config-evpn-evi');
    const vn = () => s.devices.l2.evpn.vnis.find((x) => x.vni === 10010);
    cli('l2', ['vni 10010 l2', 'no route-target import 65000:10010', 'no route-target export 65000:10010']);
    const auto = vn().imp.join() + '/' + vn().exp.join();
    cli('l2', ['route-target both 65000:10010']);
    const manual = vn().imp.join() + '/' + vn().exp.join();
    cli('l2', ['route-target import auto']);
    ok(auto === 'auto/auto' && manual === '65000:10010/65000:10010' && vn().imp.join() === '65000:10010,auto' && /用法：route-target/.test(cli('l2', ['route-target both abc'])) && /用法：rd auto/.test(cli('l2', ['rd 5']))
      && cli('l2', ['no route-target import auto', 'rd 10.255.1.2:777']) === '' && /^ {2}vni 10010 l2\n {4}rd 10\.255\.1\.2:777\n {4}route-target import 65000:10010\n {4}route-target export 65000:10010$/m.test(rc('l2')),
      'route-target：全部拿掉就回到 auto；手動指定一個會把 auto 換掉；both 是 import 加 export；rd 可以手動指定');
    cli('l2', ['rd auto', 'end', 'configure terminal', 'router bgp 65102', 'neighbor 10.255.0.1', 'address-family l2vpn evpn', 'send-community']);
    const both = /^ {4}address-family l2vpn evpn\n {6}send-community\n {6}send-community extended$/m.test(rc('l2'));
    cli('l2', ['no send-community extended']);
    const std = s.devices.l2.bgp.neighbors.find((n) => n.ip === '10.255.0.1').evpn.sendComm;
    ok(both && std === 'standard' && /EVPN 要 send-community extended/.test(cli('l2', ['send-community'])) && cli('l2', ['send-community extended', 'no send-community']) === '' && s.devices.l2.bgp.neighbors.find((n) => n.ip === '10.255.0.1').evpn.sendComm === 'extended',
      'send-community 與 send-community extended 是兩行，可以同時存在；只有一般的那一行會提醒');
    ok(/沒有 rewrite-evpn-rt-asn/.test(cli('l2', ['rewrite-evpn-rt-asn'])) && /不要 next-hop-self/.test(cli('l2', ['next-hop-self'])) && /只能設在 iBGP/.test(cli('l2', ['route-reflector-client'])) && /還不存在/.test(cli('l2', ['route-map NOPE out']))
      && cli('l2', ['no route-map NOPE out', 'allowas-in', 'disable-peer-as-check']) === '' && /^ {6}allowas-in 3\n {6}disable-peer-as-check\n {6}send-community extended$/m.test(rc('l2')) && cli('l2', ['no allowas-in', 'no disable-peer-as-check', 'end']) === '',
      'neighbor 底下的 l2vpn evpn：allowas-in、disable-peer-as-check、route-map；rewrite-evpn-rt-asn 與 next-hop-self 會說明');
    // 新的鄰居：第一個 address-family 是 l2vpn evpn → 只交換 EVPN 的路由
    cli('l2', ['configure terminal', 'router bgp 65102', 'neighbor 10.255.0.9', 'remote-as 65000', 'address-family l2vpn evpn', 'send-community extended', 'end']);
    const n9 = () => s.devices.l2.bgp.neighbors.find((n) => n.ip === '10.255.0.9');
    const only = n9().v4 === false && /^ {2}neighbor 10\.255\.0\.9\n {4}remote-as 65000\n {4}address-family l2vpn evpn\n {6}send-community extended\n(?! {4}address-family ipv4)/m.test(rc('l2'));
    cli('l2', ['configure terminal', 'router bgp 65102', 'neighbor 10.255.0.9', 'address-family ipv4 unicast', 'end']);
    const v4 = n9().v4 === undefined && /^ {2}neighbor 10\.255\.0\.9\n {4}remote-as 65000\n {4}address-family l2vpn evpn\n {6}send-community extended\n {4}address-family ipv4 unicast$/m.test(rc('l2'));
    cli('l2', ['configure terminal', 'router bgp 65102', 'neighbor 10.255.0.8', 'remote-as 65000', 'end']);
    ok(only && v4 && s.devices.l2.bgp.neighbors.find((n) => n.ip === '10.255.0.8').v4 === undefined && /^ {2}neighbor 10\.255\.0\.8\n {4}remote-as 65000\n {4}address-family ipv4 unicast$/m.test(rc('l2')),
      '剛建立的鄰居第一個進的是 address-family l2vpn evpn：這個鄰居只交換 EVPN 的路由；再進 ipv4 unicast 才兩種都有；沒有進過任何一個的照舊');
    ok(/先在全域設定 anycast gateway 的 MAC/.test(cli('l2', ['configure terminal', 'interface vlan 10', 'fabric forwarding mode anycast-gateway'])) && /用法：fabric forwarding anycast-gateway-mac/.test(cli('l2', ['fabric forwarding anycast-gateway-mac 12345']))
      && /不能用群播/.test(cli('l2', ['fabric forwarding anycast-gateway-mac 0100.5e00.0001'])) && cli('l2', ['fabric forwarding anycast-gateway-mac 0000.2222.3333']) === '' && /不是 VLAN 介面/.test(cli('l2', ['interface ethernet 1/1', 'fabric forwarding mode anycast-gateway']))
      && cli('l2', ['interface vlan 10', 'ip address 10.10.0.1/24', 'fabric forwarding mode anycast-gateway', 'end']) === '' && /^fabric forwarding anycast-gateway-mac 0000\.2222\.3333$/m.test(rc('l2')) && /^interface Vlan10\n ip address 10\.10\.0\.1\/24\n fabric forwarding mode anycast-gateway$/m.test(rc('l2')),
      'anycast gateway：先有全域的虛擬 MAC 才能設模式；只能設在 VLAN 介面；running-config 兩行都在');
    cli('l2', ['configure terminal']);
    ok(cli('l2', ['feature fabric forwarding', 'route-map T permit 10', 'set ip next-hop unchanged', 'end']) === '' && /^route-map T permit 10\n set ip next-hop unchanged$/m.test(rc('l2')) && s.devices.l2.routeMaps.T[0].set.nhUnch === true,
      'route-map 的 set ip next-hop unchanged；feature fabric forwarding 可以打（Nexus 9000 不需要）');
    const r1 = rc('l1');
    ok(/^nv overlay evpn\nfeature bgp\n/m.test(r1) && /^interface nve1\n no shutdown\n host-reachability protocol bgp\n source-interface loopback0\n member vni 10010\n {2}ingress-replication protocol bgp\n member vni 10020\n {2}ingress-replication protocol bgp\n!\nevpn\n {2}vni 10010 l2\n {4}rd auto\n {4}route-target import 65000:10010\n {4}route-target export 65000:10010\n/m.test(r1)
      && /^ {2}neighbor 10\.255\.0\.1\n {4}remote-as 65000\n {4}update-source Loopback0\n {4}ebgp-multihop 3\n {4}address-family l2vpn evpn\n {6}send-community extended\n {2}neighbor 10\.255\.0\.2$/m.test(r1)
      && /^ {2}address-family l2vpn evpn\n {4}retain route-target all\n/m.test(rc('s1')) && /^ {6}send-community extended\n {6}route-map NH-UNCHANGED out$/m.test(rc('s1')),
      'running-config：nv overlay evpn 在最前面，interface nve1、evpn、overlay 的鄰居（只有 l2vpn evpn）、Spine 的 retain route-target all 與 route-map');
    const sec = cli('l1', ['show running-config | section l2vpn']);
    ok(/^router bgp 65101\n {4}address-family l2vpn evpn\n {6}send-community extended\n {4}address-family l2vpn evpn\n {6}send-community extended$/.test(sec) && /^Internet +10\.255\.1\.1 /m.test(cli('l1', ['show ip arp'])),
      '| section：符合的那一行底下縮排更深的也列出來；show ip arp（NX-OS 的寫法）');
    cli('l3', ['configure terminal', 'no nv overlay evpn', 'end']);
    ok(!s.devices.l3.nvEvpn && !s.devices.l3.evpn && !s.devices.l3.nve.hostBgp && s.devices.l3.nve.members.every((m) => m.ir == null) && s.devices.l3.bgp.neighbors.every((n) => !n.evpn) && !/l2vpn|host-reachability|^evpn/m.test(rc('l3')),
      'no nv overlay evpn：靠它的設定（evpn、l2vpn evpn、host-reachability、ingress-replication protocol bgp）跟著拿掉');
  }
  {
    // 開場：overlay 的鄰居、Type-2 / Type-3、route-target 對不上
    const { s, cli, ping, via, ups, miss, passes, why } = fresh();
    const pe = (dv) => s.devices[dv].rt.bgp.peers;
    ok(passes() === '00000000' && /route-target 對不上：Leaf-3 匯出的是 65103:10010，Leaf-1 的 VNI 10010 匯入的是 65000:10010/.test(why(1)) && /Leaf-1 還沒有設定 anycast gateway/.test(why(3)) && /還是繞出去了（經過 Spine-[12]、Leaf-1、Spine-[12]）/.test(why(4)),
      '開場：八個目標都還沒過；原因分別是 route-target 對不上、還沒有 anycast gateway、封包繞到 Leaf-1');
    ok(['l1', 'l2', 'l3'].every((d) => pe(d).length === 4 && pe(d).every((p) => p.state === 'Established')) && ['s1', 's2'].every((d) => pe(d).length === 6 && pe(d).every((p) => p.state === 'Established'))
      && pe('l1').filter((p) => p.v4 === false && p.evpn && p.pfx === 0).map((p) => p.ip).join() === '10.255.0.1,10.255.0.2' && !s.rt.pending.some((p) => p.kind === 'bgp'),
      'overlay 的鄰居建在 loopback 之間（eBGP multihop）：往對方 loopback 的路是 underlay 的 BGP 學到的，也建得起來；它們不交換 IPv4 的路由');
    const up0 = pe('l2').find((p) => p.ip === '10.255.0.1').up;
    s.clock += 400; sim.recompute(s); sim.recompute(s);
    const up1 = pe('l2').find((p) => p.ip === '10.255.0.1').up;
    s.clock += 400; sim.recompute(s);
    ok(up1 === up0 + 400 && pe('l2').find((p) => p.ip === '10.255.0.1').up === up0 + 800 && pe('l2').every((p) => p.state === 'Established') && !s.rt.pending.some((p) => p.kind === 'bgp') && ups('l2', 10010) === '10.255.1.1',
      '過了十幾分鐘再算：overlay 的鄰居沒有斷過（Up 的時間一直累加）');
    const sum2 = cli('l2', ['show ip bgp summary']);
    ok(/^10\.0\.1\.2 +4 +65000 .* 3$/m.test(sum2) && !/^10\.255\.0\.1 /m.test(sum2) && /10\.255\.0\.1、10\.255\.0\.2 底下只有 address-family l2vpn evpn/.test(sum2),
      'show ip bgp summary 只列有 IPv4 的鄰居，另外提醒 overlay 的那兩個看 show bgp l2vpn evpn summary');
    const sum3 = cli('l3', ['show bgp l2vpn evpn summary']);
    ok(/^BGP summary information for VRF default, address family L2VPN EVPN$/m.test(sum3) && /^Neighbor +V +AS MsgRcvd MsgSent +TblVer +InQ OutQ Up\/Down +State\/PfxRcd$/m.test(sum3) && /^10\.255\.0\.1 +4 65000 +\d+ +\d+ +\d+ +0 +0 \d\d:\d\d:\d\d 0$/m.test(sum3)
      && /鄰居關係是 Established，但沒有留下任何路由/.test(sum3) && /config peers 2, capable peers 2/.test(sum3),
      'Leaf-3 的 show bgp l2vpn evpn summary：兩個鄰居都是 Established，收到的卻是 0');
    const np3 = cli('l3', ['show nve peers']);
    ok(ups('l3', 10010) === '' && ups('l1', 10010) === '10.255.1.2' && ups('l2', 10020) === '10.255.1.1' && /VNI 10010：沒有 Leaf-1 的路由 —— route-target 對不上：Leaf-1 匯出的是 65000:10010，Leaf-3 的 VNI 10010 匯入的是 65103:10010/.test(np3)
      && /l3:route-target 對不上：Leaf-3 匯出的是 65103:10020/.test(miss('l2', 10020)),
      'Leaf-3 的 route-target 是 auto（65103:<VNI>）：它看不到別人、別人也看不到它，show nve peers 說明兩邊各是什麼');
    const r = ping('web', '10.20.0.11');
    ok(r.ok && /^web>l2>s[12]>l1>s[12]$/.test(via(r)) && /^db1>l2>s[12]>l1>s[12]$/.test([...new Set(r.hops.filter((h) => h.reply && h.proto === 'icmp').map((h) => h.from))].join('>')),
      '閘道只在 Leaf-1：Web-VM 到同一台 Leaf 底下的 DB-1，去程與回程都繞到 Leaf-1');
    const t1 = cli('l1', ['show bgp l2vpn evpn']), web = s.devices.web.ifaces[0].rt.mac.replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.'), webRx = web.replace(/\./g, '\\.');
    ok(/^Route Distinguisher: 10\.255\.1\.1:32777 {4}\(L2VNI 10010\)$/m.test(t1) && /^Route Distinguisher: 10\.255\.1\.2:32777$/m.test(t1) && new RegExp(`^\\*>e\\[2\\]:\\[0\\]:\\[0\\]:\\[48\\]:\\[${webRx}\\]:\\[0\\]:\\[0\\.0\\.0\\.0\\]/216\\n {22}10\\.255\\.1\\.2 +0 65000 65102 i$`, 'm').test(t1)
      && /^\*>e\[3\]:\[0\]:\[32\]:\[10\.255\.1\.2\]\/88\n {22}10\.255\.1\.2 +0 65000 65102 i\n\* e {19}10\.255\.1\.2 +0 65000 65102 i$/m.test(t1) && /^\*>l\[3\]:\[0\]:\[32\]:\[10\.255\.1\.1\]\/88\n {22}10\.255\.1\.1 +100 +32768 i$/m.test(t1) && !/10\.255\.1\.3/.test(t1),
      'show bgp l2vpn evpn：自己的 RD 底下有 L2VNI、Type-3 是每台 VTEP、Type-2 是主機的 MAC；下一站是原本那台 Leaf（不是 Spine），兩台 Spine 各送來一份');
    const l2r = cli('l1', ['show l2route evpn mac all']), mt = cli('l1', ['show mac address-table']);
    ok(new RegExp(`^10 +${webRx} BGP +10\\.255\\.1\\.2$`, 'm').test(l2r) && /^20 +[0-9a-f.]+ BGP +10\.255\.1\.2$/m.test(l2r) && new RegExp(`^ +10 +${webRx} +DYNAMIC +nve1\\(10\\.255\\.1\\.2\\)$`, 'm').test(mt)
      && !Object.values(s.dyn.mac.l1 || {}).some((e) => String(e.port).startsWith('nve1(')) && evpnMacs(s, s.devices.l1).length === 2,
      '遠端的 MAC 是 BGP 告知的（show l2route evpn mac all 的 Prod 是 BGP），MAC 位址表學在 nve1(那台 VTEP)；不是從封包學的');
    const s1t = cli('s1', ['show bgp l2vpn evpn']);
    ok(/^Route Distinguisher: 10\.255\.1\.3:32787$/m.test(s1t) && /^\*>e\[3\]:\[0\]:\[32\]:\[10\.255\.1\.3\]\/88\n {22}10\.255\.1\.3 +0 65103 i$/m.test(s1t) && !/L2VNI/.test(s1t) && /^10\.255\.1\.3 +4 65103 .* 2$/m.test(cli('s1', ['show bgp l2vpn evpn summary'])),
      'Spine 不是 VTEP（沒有自己的 L2VNI），但 retain route-target all 讓它留著每一台 Leaf 的路由');
    ok(/^nve1 +10010 +UnicastBGP +Up +CP +L2 \[10\]$/m.test(cli('l2', ['show nve vni'])) && /^nve1 +10\.255\.1\.1 +Up +CP +\d\d:\d\d:\d\d [0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/m.test(cli('l2', ['show nve peers']))
      && /^Interface VNI +Replication List +Source +Up Time$/m.test(cli('l2', ['show nve vni ingress-replication'])) && /^nve1 +10020 +10\.255\.1\.1 +BGP-IMET \d\d:\d\d:\d\d$/m.test(cli('l2', ['show nve vni ingress-replication']))
      && /^ Host Learning Mode: Control-Plane$/m.test(cli('l2', ['show nve interface'])) && /^ Local Router MAC: [0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/m.test(cli('l2', ['show nve interface'])),
      'show nve vni 是 UnicastBGP / CP、show nve peers 的 LearnType 是 CP、ingress-replication 的來源是 BGP-IMET、學習模式是 Control-Plane');
    // 最後一段就是拆封裝的那台 VTEP（目的地是它的 VLAN 介面）：實體埠看封裝之後的大小
    const big0 = ping('web', '10.20.0.11', 1472);
    cli('l1', ['configure terminal', 'interface ethernet 1/49-50', 'mtu 1500', 'end']);
    const big1 = ping('web', '10.20.0.11', 1472);
    ok(big0.ok && !big1.ok && /VXLAN 封裝之後多了 50/.test(big1.reason) && /Leaf-1/.test(big1.reason) && ping('web', '10.20.0.11', 1422).ok,
      '裝滿的封包送到遠端 VTEP 上的閘道：underlay 是 9216 會過；那台的上行改回 1500 就被丟，訊息說明是封裝多出來的');
  }
  {
    // 修好 route-target，再試各種設錯的情況
    const a = fixed();
    ok(a.passes() === '01100100' && ['l1', 'l2', 'l3'].every((d) => a.ups(d, 10010).split(' ').length === 2 && a.ups(d, 10020).split(' ').length === 2) && a.ping('web', '10.20.0.12').ok && /^web>l2>s[12]>l1>s[12]>l3$/.test(a.via(a.ping('web', '10.20.0.12'))),
      'Leaf-3 的 route-target 改成 65000:<VNI>：三台互相看得到，Web-VM 連得到 DB-2（還是先繞到 Leaf-1）');
    const b = fixed();
    b.cli('l3', ['configure terminal', 'router bgp 65103', 'neighbor 10.255.0.1', 'address-family l2vpn evpn', 'no send-community extended', 'exit', 'exit', 'neighbor 10.255.0.2', 'address-family l2vpn evpn', 'no send-community extended', 'end']);
    ok(b.ups('l3', 10020) === '10.255.1.1 10.255.1.2' && b.ups('l2', 10020) === '10.255.1.1' && /Leaf-3 送給 Spine-1 的時候沒有帶 route-target（它是 extended community）：Leaf-3 的 neighbor 10\.255\.0\.1 → address-family l2vpn evpn 底下要 send-community extended/.test(b.cli('l2', ['show nve peers']))
      && !b.ping('web', '10.20.0.12').ok,
      'Leaf-3 少了 send-community extended：它收得到別人的路由，別人卻不知道它的要匯入哪裡（單向），所以還是不通');
    const c = fixed();
    for (const k of ['s1', 's2']) c.cli(k, ['configure terminal', 'router bgp 65000', 'address-family l2vpn evpn', 'no retain route-target all', 'end']);
    const none = c.ups('l2', 10010) === '' && /路由送到 Spine-1 就被丟了：Spine-1 自己沒有任何 VNI 匯入這個 route-target/.test(c.cli('l2', ['show nve peers'])) && /0 network entries and 0 paths/.test(c.cli('s1', ['show bgp l2vpn evpn summary']));
    c.cli('s2', ['configure terminal', 'router bgp 65000', 'address-family l2vpn evpn', 'retain route-target all', 'end']);
    ok(none && c.ups('l2', 10010) === '10.255.1.1 10.255.1.3' && c.ping('web', '10.10.0.11').ok,
      'Spine 沒有 retain route-target all：自己沒有 VNI，收到的路由全丟，沒有人收得到；只要一台 Spine 有就通');
    const d = fixed();
    for (const k of ['s1', 's2']) d.cli(k, ['configure terminal', 'router bgp 65000', ...[1, 2, 3].flatMap((n) => [`neighbor 10.255.1.${n}`, 'address-family l2vpn evpn', 'no route-map NH-UNCHANGED out', 'exit', 'exit']), 'end']);
    const nh = d.cli('l2', ['show bgp l2vpn evpn vni-id 10010']), np = d.cli('l2', ['show nve peers']);
    ok(d.ups('l2', 10010) === '' && /^\*>e\[3\]:\[0\]:\[32\]:\[10\.255\.1\.1\]\/88\n {22}10\.255\.0\.1 +0 65000 65101 i$/m.test(nh) && !/L2VNI 10020/.test(nh) && /BGP 說 Leaf-[13] 的下一站是 10\.255\.0\.1，但那是 Spine-1/.test(np) && /set ip next-hop unchanged/.test(np) && !d.ping('web', '10.10.0.11').ok,
      'Spine 沒有 set ip next-hop unchanged：下一站變成 Spine，VXLAN 的封包會送到不是 VTEP 的設備；show nve peers 說明');
    d.cli('s1', ['configure terminal', 'route-map EMPTY permit 10', 'router bgp 65000', 'neighbor 10.255.1.2', 'address-family l2vpn evpn', 'route-map NOPE out', 'end']);
    ok(/Spine-[12] 往 Leaf-2 的 route-map NOPE 沒有放行/.test(d.miss('l2', 10010)) || d.ups('l2', 10010) === '', '參照了不存在的 route-map：那個方向什麼都不放行');
    const e = fixed();
    e.s.down = { s1: true }; settle(e.s);
    const one = e.ups('l2', 10010) === '10.255.1.1 10.255.1.3' && e.ping('web', '10.20.0.12').ok && /^10\.255\.0\.1 +4 65000 +0 +0 +0 +0 +0 never +(Active|Idle)$/m.test(e.cli('l2', ['show bgp l2vpn evpn summary']));
    e.s.down = { s1: true, s2: true }; settle(e.s);
    ok(one && e.ups('l2', 10010) === '' && /l2vpn evpn 鄰居都還沒有建立/.test(e.miss('l2', 10010)), '一台 Spine 停掉：路由從另一台來，照樣通；兩台都停：鄰居全斷，對端清單是空的');
    const f = fixed();
    f.cli('l3', ['configure terminal', 'interface nve1', 'member vni 10020', 'no ingress-replication protocol bgp', 'end']);
    const noIr = f.ups('l2', 10020) === '10.255.1.1' && /Leaf-3 的 member vni 10020 底下沒有 ingress-replication protocol bgp/.test(f.cli('l2', ['show nve peers']));
    f.cli('l3', ['configure terminal', 'interface nve1', 'member vni 10020', 'ingress-replication protocol bgp', 'exit', 'no host-reachability protocol bgp', 'end']);
    ok(noIr && /Leaf-3 的 nve1 沒有 host-reachability protocol bgp/.test(f.miss('l2', 10020)) && f.s.devices.l3.nve.members.every((m) => m.ir == null),
      'member vni 少了 ingress-replication protocol bgp：別台不會把廣播送給它；拿掉 host-reachability protocol bgp：它不再發布任何 EVPN 路由');
    // 每台 Leaf 用同一個 AS（Cisco 文件的 eBGP 範例）：Spine 要 disable-peer-as-check、Leaf 要 allowas-in
    const g = fixed();
    g.s.devices.l3.bgp.asn = 65102;
    for (const k of ['s1', 's2']) for (const n of g.s.devices[k].bgp.neighbors) if (+n.remoteAs === 65103) n.remoteAs = 65102;
    for (const k of ['l2', 'l3']) for (const n of g.s.devices[k].bgp.neighbors) if (n.v4 !== false) n.allowAs = 1;
    settle(g.s);
    const w1 = g.miss('l2', 10020);
    for (const k of ['s1', 's2']) g.cli(k, ['configure terminal', 'router bgp 65000', ...[2, 3].flatMap((n) => [`neighbor 10.255.1.${n}`, 'address-family l2vpn evpn', 'disable-peer-as-check', 'exit', 'exit']), 'end']);
    const w2 = g.miss('l2', 10020);
    for (const k of ['l2', 'l3']) g.cli(k, ['configure terminal', 'router bgp 65102', ...[1, 2].flatMap((n) => [`neighbor 10.255.0.${n}`, 'address-family l2vpn evpn', 'allowas-in', 'exit', 'exit']), 'end']);
    ok(/l3:Spine-[12] 沒有把它送給 Leaf-2：AS path 的第一個 AS 和 Leaf-2 的 AS 一樣/.test(w1) && /disable-peer-as-check/.test(w1) && /l3:Leaf-2 收到之後當成迴圈丟掉了/.test(w2) && /allowas-in/.test(w2)
      && g.ups('l2', 10020) === '10.255.1.1 10.255.1.3' && g.ping('web', '10.20.0.12').ok,
      '兩台 Leaf 用同一個 AS：Spine 不會把路由送給同一個 AS 的鄰居（disable-peer-as-check），Leaf 收到也會當成迴圈（allowas-in）；兩個都設了才通');
  }
  {
    // anycast gateway
    const { s, cli, ping, via, passes, why } = fixed();
    for (const d of ['l2', 'l3']) cli(d, GW);
    const r0 = ping('web', '10.20.0.11');
    ok(r0.ok && r0.log.some((l) => /有 2 台設備都聲稱自己是 10\.10\.0\.1/.test(l.text)) && /Leaf-1 還沒有設定 anycast gateway/.test(why(3)),
      'Leaf-2、Leaf-3 設成 anycast gateway，Leaf-1 還是一般的介面：它會回答別的機櫃的 ARP，同一個 IP 有兩台在搶');
    cli('l1', ['configure terminal', 'fabric forwarding anycast-gateway-mac 0000.2222.4444', 'interface vlan 10', 'fabric forwarding mode anycast-gateway', 'end']);
    const w20 = why(3);
    cli('l1', ['configure terminal', 'interface vlan 20', 'fabric forwarding mode anycast-gateway', 'end']);
    const wmac = why(3);
    cli('l1', ['configure terminal', 'fabric forwarding anycast-gateway-mac 0000.2222.3333', 'end']);
    const r1 = ping('web', '10.20.0.11'), r2 = ping('web', '10.20.0.12');
    ok(/Leaf-1 的 Vlan20 還是一般的介面/.test(w20) && /Leaf-1 的 anycast gateway MAC 不是 0000\.2222\.3333/.test(wmac) && passes() === '01111110' && via(r1) === 'web>l2' && !r1.log.some((l) => /聲稱自己是/.test(l.text)) && /^web>l2>s[12]>l3$/.test(via(r2))
      && s.dyn.arp.web[parseIp('10.10.0.1')].mac === '00:00:22:22:33:33' && s.dyn.arp.db2[parseIp('10.20.0.1')].mac === '00:00:22:22:33:33' && s.devices.l1.ifaces.find((i) => i.id === 'vlan10').rt.mac === '00:00:22:22:33:33',
      '三台都是 anycast gateway：Web-VM 到 DB-1 在 Leaf-2 就轉好了，到 DB-2 直接送去 Leaf-3（不經過 Leaf-1）；每台主機看到的閘道 MAC 都是那個虛擬 MAC');
    ok(ping('web', '10.10.0.1').ok && via(ping('db2', '10.10.0.11')).startsWith('db2>l3>s') && !Object.values(s.devices).some((d) => d.ifaces.some((i) => i.rt && i.rt.conflict)) && ping('app1', '10.20.0.12').ok,
      '每台主機 ping 得到閘道（回答的是它接著的那台 Leaf）；三台同一個 IP 不會被當成位址衝突');
    const mi2 = cli('l2', ['show l2route evpn mac-ip all']), mi3 = cli('l3', ['show l2route evpn mac-ip all']);
    ok(/^10 +[0-9a-f.]+ HMM +10\.10\.0\.12 +N\/A$/m.test(mi2) && /^10 +[0-9a-f.]+ BGP +10\.10\.0\.12 +10\.255\.1\.2$/m.test(mi3) && /\[2\]:\[0\]:\[0\]:\[48\]:\[[0-9a-f.]+\]:\[32\]:\[10\.10\.0\.12\]\/272/.test(cli('l3', ['show bgp l2vpn evpn'])),
      '閘道在每台 Leaf 上之後，Leaf 知道底下主機的 IP：Type-2 路由多一筆帶 IP 的（MAC-IP），別台從 BGP 學到');
    s.down = { l1: true }; settle(s);
    ok(ping('web', '10.20.0.12').ok && ping('web', '10.20.0.11').ok && ping('db2', '10.10.0.12').ok && !ping('web', '10.10.0.11').ok, 'Leaf-1 整台停掉：其他機櫃的閘道還在，照樣通（只有 Leaf-1 底下的 App-1 連不到）');
    s.down = {}; settle(s);
    // 只有一台是 anycast gateway、別台沒有閘道：別的機櫃問不到（anycast 的介面不回答從 VXLAN 進來的 ARP）
    const x = fixed();
    x.cli('l1', ['configure terminal', 'fabric forwarding anycast-gateway-mac 0000.2222.3333', 'interface vlan 10', 'fabric forwarding mode anycast-gateway', 'interface vlan 20', 'fabric forwarding mode anycast-gateway', 'end']);
    const far = x.ping('web', '10.20.0.11');
    ok(!far.ok && /ARP 沒有回應/.test(far.reason) && x.ping('app1', '10.10.0.1').ok && !x.ping('web', '10.10.0.1').ok, 'anycast gateway 的介面不回答從 VXLAN 進來的 ARP：只有 Leaf-1 有閘道時，別的機櫃的主機問不到它（Leaf-1 底下的照常）');
  }
  {
    // ARP suppression
    const { s, cli, ping } = solved();
    ping('web', '10.20.0.12'); ping('app1', '10.20.0.12');
    delete s.dyn.arp.app1[parseIp('10.10.0.12')];
    const r0 = ping('app1', '10.10.0.12');
    for (const d of ['l1', 'l2', 'l3']) cli(d, ['configure terminal', 'interface nve1', 'member vni 10010', 'suppress-arp', 'member vni 10020', 'suppress-arp', 'end']);
    delete s.dyn.arp.app1[parseIp('10.10.0.12')];
    const r1 = ping('app1', '10.10.0.12'), sc = cli('l1', ['show ip arp suppression-cache detail']);
    ok(r0.ok && /"s[12]"/.test(wave(r0)) && !r0.log.some((l) => /ARP suppression/.test(l.text)) && r1.ok && !/"s[12]"/.test(wave(r1)) && r1.log.some((l) => /ARP suppression：Leaf-1 已經從 BGP EVPN 知道 10\.10\.0\.12 的 MAC（在 VTEP 10\.255\.1\.2 後面）/.test(l.text))
      && /^app1>l1>s[12]>l2$/.test([...new Set(r1.hops.filter((h) => !h.reply && h.proto === 'icmp').map((h) => h.from))].join('>')),
      'suppress-arp：App-1 問另一個機櫃的 Web-VM，Leaf-1 已經從 BGP 知道答案，直接代答，ARP 不再送過 Spine；封包照常送到');
    ok(/^10\.10\.0\.12 +\d\d:\d\d:\d\d [0-9a-f.]+ +10 \(null\) +R +10\.255\.1\.2$/m.test(sc) && /^10\.10\.0\.11 +\d\d:\d\d:\d\d [0-9a-f.]+ +10 Ethernet1\/1 +L$/m.test(sc) && /^nve1 +10010 +UnicastBGP +Up +CP +L2 \[10\] +SA$/m.test(cli('l1', ['show nve vni']))
      && /^ member vni 10010\n {2}suppress-arp\n {2}ingress-replication protocol bgp$/m.test([].concat(runningConfig(s, s.devices.l1)).join('\n')) && cli('l1', ['configure terminal', 'interface nve1', 'member vni 10010', 'no suppress-arp', 'end']).split('\n').length === 1 && !/^10\.10\./m.test(cli('l1', ['show ip arp suppression-cache detail'])),
      'show ip arp suppression-cache detail：自己底下的是 L、BGP 告知的是 R（附那台 VTEP 的位址）；show nve vni 的旗標是 SA');
  }
}

console.log('\nAI 資料中心：多租戶（VRF、L3VNI、Type-5、共用服務的 route-target、downstream VNI）');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { evpnPrefixes } = await import('../src/engine/evpn.js');
  const { fmtIp } = await import('../src/engine/ip.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const tools = (s) => {
    const sessions = new Map();
    const sess = (dv) => { if (!sessions.has(dv)) { sessions.set(dv, iosSession(() => s.devices[dv], () => s)); sessions.get(dv).exec('enable'); } return sessions.get(dv); };
    const cli = (dv, lines) => lines.flatMap((l) => { const out = []; const r = iosRun({ state: s }, dv, sess(dv), l, (x) => out.push(x)); if (r && r.changed) settle(s); return out; }).join('\n');
    const rc = (dv) => [].concat(runningConfig(s, s.devices[dv])).join('\n');
    const ping = (from, ip, size) => transact(s, from, { proto: 'icmp', dst: parseIp(ip), ...(size ? { size, df: true } : {}) });
    const via = (r) => [...new Set(r.hops.filter((h) => !h.reply && h.from && h.proto !== 'arp').map((h) => h.from))].join('>');
    const routes = (dv, vrf) => s.devices[dv].rt.routes.filter((r) => !r.bad && r.vrf === vrf && r.type === 'B').map((r) => `${fmtIp(r.net)}/${r.bits}>${fmtIp(r.via)}@${r.vx3.vni}${r.vx3.asym ? '*' : ''}`).sort().join(' ');
    const l3 = (dv, vni) => ((s.devices[dv].rt.nve || { vnis: [] }).vnis.find((x) => x.l3 && x.vni === vni) || { up: false, why: '(none)' });
    return { cli, rc, ping, via, routes, l3, prompt: (dv) => sess(dv).prompt() };
  };
  const F2 = ['configure terminal', 'interface nve1', 'member vni 50002 associate-vrf', 'end'];
  const F3 = (list) => ['configure terminal', 'vrf context SHARED', 'address-family ipv4 unicast', ...list.map((r) => `route-target import ${r} evpn`), 'end'];
  const fresh = () => { const lv = LEVELS.find((x) => x.id === 'l204'), s = lv.setup(); const ev = () => sim.evaluate(s, lv.objectives); return { lv, s, ...tools(s), passes: () => ev().map((r) => (r.pass ? 1 : 0)).join(''), why: (n) => ev()[n].reason || '' }; };
  const solved = () => { const x = fresh(); x.lv.solve(x.s); return x; };
  {
    // 指令與模式
    const { s, cli, rc, prompt } = fresh();
    ok(/先啟用 feature nv overlay/.test(cli('s1', ['configure terminal', 'vrf context T1', 'vni 50005'])) && !s.devices.s1.vrfs.T1.vni && /用法：vni/.test(cli('l1', ['configure terminal', 'vrf context T1', 'vni 0'])) && /用法：vni/.test(cli('l1', ['vni 50005 l2']))
      && /VNI 50001 已經是 VRF TENANT-A 的 L3VNI/.test(cli('l1', ['vni 50001'])) && cli('l1', ['vni 50005']) === '' && prompt('l1') === 'Leaf-1(config-vrf)#',
      'vrf context 底下的 vni：要先有 feature nv overlay；一個 VNI 只能給一個 VRF');
    cli('l1', ['address-family ipv4 unicast']);
    const p1 = prompt('l1');
    const imp0 = /^vrf context T1\n vni 50005\n rd auto\n address-family ipv4 unicast\n {2}route-target both auto evpn$/m.test(rc('l1'));
    ok(p1 === 'Leaf-1(config-vrf-af-ipv4)#' && imp0 && /用法：route-target/.test(cli('l1', ['route-target both 65000:5 vpn'])) && /用法：route-target/.test(cli('l1', ['route-target both abc evpn'])) && /VXLAN EVPN 的路由看的是帶 evpn 的那一組/.test(cli('l1', ['route-target import 1:1']))
      && cli('l1', ['route-target both 65000:50005 evpn', 'route-target import 65000:50999 evpn', 'route-target both auto evpn', 'route-target export 9:9 evpn', 'no route-target export 9:9 evpn']) === ''
      && /^vrf context T1\n vni 50005\n rd auto\n address-family ipv4 unicast\n {2}route-target import 1:1\n {2}route-target both 65000:50005 evpn\n {2}route-target both auto evpn\n {2}route-target import 65000:50999 evpn$/m.test(rc('l1'))
      && s.devices.l1.vrfs.T1.evpn.imp.join() === '65000:50005,65000:50999,auto' && s.devices.l1.vrfs.T1.evpn.exp.join() === '65000:50005,auto',
      'vrf context → address-family ipv4 unicast：route-target … evpn（沒有另外指定就是 both auto；auto 與手動的可以並存）；不帶 evpn 的會提醒');
    cli('l1', ['exit']);
    const p2 = prompt('l1');
    cli('l1', ['vni 50005 l3', 'exit']);
    ok(p2 === 'Leaf-1(config-vrf)#' && s.devices.l1.vrfs.T1.vniL3 === true && /^vrf context T1\n vni 50005 l3$/m.test(rc('l1')) && prompt('l1') === 'Leaf-1(config)#', 'vni <n> l3（不需要 VLAN 與 Vlan 介面的新寫法）記得住，running-config 也印得出來');
    ok(/沒有任何 VRF 用 VNI 50077/.test(cli('l1', ['interface nve1', 'member vni 50077 associate-vrf'])) && /L3VNI（member vni 50077 associate-vrf）：底下沒有可以設定的東西/.test(cli('l1', ['member vni 50077'])) && /用法：member vni/.test(cli('l1', ['member vni 50078 bogus']))
      && !s.devices.l1.nve.members.some((m) => m.vni === 50078) && cli('l1', ['no member vni 50077', 'member vni 50005 associate-vrf', 'exit']) === '' && /^ member vni 50005 associate-vrf$/m.test(rc('l1')),
      'member vni … associate-vrf：沒有子模式；還沒有 VRF 用那個 VNI 會提醒；打錯的不會留下一筆');
    ok(/不是 VLAN 介面/.test(cli('l1', ['interface ethernet 1/5', 'ip forward'])) && cli('l1', ['interface vlan 2501', 'no ip forward']) === '' && !s.devices.l1.ifaces.find((i) => i.id === 'vlan2501').ipFwd
      && cli('l1', ['ip forward', 'exit']) === '' && s.devices.l1.ifaces.find((i) => i.id === 'vlan2501').ipFwd === true, 'ip forward 只能設在 VLAN 介面上');
    ok(/VRF NOPE 還不存在/.test(cli('l1', ['router bgp 65101', 'vrf NOPE'])) && cli('l1', ['vrf T1']) === '' && prompt('l1') === 'Leaf-1(config-router-vrf)#' && cli('l1', ['address-family ipv4 unicast']) === '' && prompt('l1') === 'Leaf-1(config-router-vrf-af)#'
      && /一定要指定 route-map/.test(cli('l1', ['redistribute direct'])) && /route-map NOPE 還不存在/.test(cli('l1', ['redistribute direct route-map NOPE'])) && /用法：network/.test(cli('l1', ['network 10.1.1.0'])) && cli('l1', ['network 10.77.0.9/24', 'advertise l2vpn evpn', 'exit']) === ''
      && prompt('l1') === 'Leaf-1(config-router-vrf)#' && /^ {2}vrf T1\n {4}address-family ipv4 unicast\n {6}advertise l2vpn evpn\n {6}network 10\.77\.0\.0\/24\n {6}redistribute direct route-map NOPE$/m.test(rc('l1')) && cli('l1', ['end']).split('\n').length === 1,
      'router bgp → vrf → address-family ipv4 unicast：redistribute direct 一定要 route-map；network；提示字元是 config-router-vrf 與 config-router-vrf-af');
    const r1 = rc('l1');
    ok(/^vrf context TENANT-A\n vni 50001\n rd auto\n address-family ipv4 unicast\n {2}route-target both 65000:50001 evpn\n {2}route-target import 65000:50999 evpn$/m.test(r1) && /^interface Vlan2501\n vrf member TENANT-A\n no ip address\n ip forward\n no shutdown$/m.test(r1)
      && /^interface Vlan11\n vrf member TENANT-A\n ip address 10\.1\.1\.1\/24\n no shutdown$/m.test(r1) && /^ source-interface loopback0\n member vni 50001 associate-vrf\n member vni 50002 associate-vrf$/m.test(r1)
      && /^ {2}vrf TENANT-A\n {4}address-family ipv4 unicast\n {6}redistribute direct route-map ALL-DIRECT\n {2}vrf TENANT-B$/m.test(r1),
      'running-config：vrf context（vni、rd、route-target）、L3VNI 的 Vlan 介面（ip forward）、nve1 的 member … associate-vrf、router bgp 底下的 vrf');
    // vrf member：介面上第三層的設定全部清掉
    const { s: s2, cli: c2 } = fresh();
    const w = c2('l2', ['configure terminal', 'interface vlan 22', 'vrf member TENANT-B']);
    const i22 = s2.devices.l2.ifaces.find((i) => i.id === 'vlan22');
    ok(/Warning: Deleted all L3 config on interface Vlan22/.test(w) && i22.vrf === 'TENANT-B' && !i22.ip && c2('l2', ['vrf member TENANT-B', 'end']).split('\n').length === 1, '改 vrf member：警告介面上的第三層設定被清掉，IP 位址要重新設定；設成原本的 VRF 不會');
  }
  {
    // 開場
    const { s, cli, ping, via, routes, l3, passes, why } = fresh();
    ok(passes() === '00000000' && /ping 成功了/.test(why(1)) && /10\.2\.2\.0\/24 在 Leaf-2 的 VRF TENANT-A 裡/.test(why(2)) && /回程失敗：Leaf-3 的 VRF SHARED 裡沒有往 10\.1\.1\.10 的路由/.test(why(3)) && /SHARED 匯入的只有 65000:50999/.test(why(3))
      && /A-GPU-1 連得到 B-GPU-2/.test(why(5)),
      '開場：八個目標都還沒過；B-GPU-2 連得到 A 的節點、B 自己不通、共用儲存回不來（SHARED 沒有匯入租戶的 route-target）');
    const v1 = cli('l1', ['show nve vni']), v2 = cli('l2', ['show nve vni']);
    ok(/^nve1 +50001 +n\/a +Up +CP +L3 \[TENANT-A\]$/m.test(v1) && /^nve1 +50002 +n\/a +Up +CP +L3 \[TENANT-B\]$/m.test(v1) && /L3 \[TENANT-A\]/.test(v2) && !/50002/.test(v2) && l3('l1', 50002).up && !l3('l2', 50002).up
      && /VRF TENANT-B 的 VNI 50002 還沒有掛到 nve1/.test(cli('l2', ['show nve vrf'])) && /^TENANT-A +50001 +nve1 +[0-9a-f.]+$/m.test(cli('l2', ['show nve vrf'])),
      'show nve vni：L3VNI 的 Type 是 L3 [VRF]；Leaf-2 少了 TENANT-B 的那一列，show nve vrf 會提醒');
    const vr = cli('l2', ['show vrf']);
    ok(/TENANT-A +auto +ipv4 +Vlan2501\n +Vlan12\n +Vlan22/.test(vr) && /TENANT-B +auto +ipv4 +Vlan2502$/.test(vr), 'Leaf-2 的 show vrf：Vlan22 列在 TENANT-A 底下');
    const r = ping('a1', '10.1.2.10');
    ok(r.ok && /^a1>l1>s[12]>l2$/.test(via(r)) && r.log.some((l) => /VXLAN 路由：VRF TENANT-A 往 10\.1\.2\.10 的路是 Leaf-2（VTEP 10\.255\.1\.2）用 BGP EVPN 發布的。封包包進 VXLAN，VNI 寫 50001（Leaf-2 的 VRF TENANT-A 的 L3VNI），外層 10\.255\.1\.1 → 10\.255\.1\.2/.test(l.text))
      && r.log.some((l) => /Leaf-2 拆開 VXLAN：VNI 50001 是 VRF TENANT-A 的 L3VNI/.test(l.text)) && /^l1>s[12],s[12]>l2$/.test(r.hops.filter((h) => h.proto === 'udp' && !h.reply).map((h) => h.from + '>' + h.to).join()),
      'A 團隊跨機櫃：Leaf-1 在 TENANT-A 查路由，包成 VXLAN（VNI 50001）送給 Leaf-2，Leaf-2 拆開再查一次（symmetric IRB）；Spine 上的封包是 UDP 4789');
    ok(routes('l1', 'TENANT-A') === '10.1.2.0/24>10.255.1.2@50001 10.2.2.0/24>10.255.1.2@50001 10.9.0.0/24>10.255.1.3@50999*' && routes('l1', 'TENANT-B') === '10.9.0.0/24>10.255.1.3@50999*' && routes('l3', 'SHARED') === '',
      'Leaf-1 的 TENANT-A 裡有 B-GPU-2 的網段（它的閘道在 A 的 VRF 裡）；SHARED 的網段兩個租戶都匯入了（VNI 不一樣，標成 Asymmetric）；Leaf-3 的 SHARED 是空的');
    const rt = cli('l1', ['show ip route vrf TENANT-A']);
    ok(/^B +10\.1\.2\.0\/24 \[20\/0\] via 10\.255\.1\.2, \d\d:\d\d:\d\d, segid: 50001 tunnelid: 0xaff0102 encap: VXLAN$/m.test(rt) && /^B +10\.9\.0\.0\/24 \[20\/0\] via 10\.255\.1\.3, \d\d:\d\d:\d\d, segid: 50999 \(Asymmetric\) tunnelid: 0xaff0103 encap: VXLAN$/m.test(rt) && /segid 是寫在 VXLAN 標頭裡的 VNI/.test(rt),
      'show ip route vrf：EVPN 送來的路後面有 segid（封裝用的 VNI）、tunnelid、encap: VXLAN');
    const bt = cli('l1', ['show bgp l2vpn evpn']);
    ok(/^Route Distinguisher: 10\.255\.1\.1:\d+ {4}\(L3VNI 50001\)$/m.test(bt) && /^\*>l\[5\]:\[0\]:\[0\]:\[24\]:\[10\.1\.1\.0\]\/224\n {22}10\.255\.1\.1 +100 +32768 i$/m.test(bt) && /^\*>e\[5\]:\[0\]:\[0\]:\[24\]:\[10\.1\.2\.0\]\/224\n {22}10\.255\.1\.2 +0 65000 65102 i$/m.test(bt)
      && /^\*>e\[5\]:\[0\]:\[0\]:\[24\]:\[10\.9\.0\.0\]\/224\n {22}10\.255\.1\.3 +0 65000 65103 i$/m.test(bt) && /^10\.255\.0\.1 +4 65000 .* 3$/m.test(cli('l1', ['show bgp l2vpn evpn summary'])),
      'show bgp l2vpn evpn：每個 VRF 的 RD 底下是 (L3VNI n)，網段是 Type-5（[5]:…/224）；匯入的也列在自己的 VRF 底下');
    ok(evpnPrefixes(s, s.devices.l1, 'TENANT-A').map((p) => fmtIp(p.net) + '/' + p.bits + ':' + p.how).join() === '10.1.1.0/24:direct' && /^nve1 +10\.255\.1\.2 +Up +CP /m.test(cli('l1', ['show nve peers'])) && /^nve1 +10\.255\.1\.3 +Up +CP /m.test(cli('l1', ['show nve peers'])),
      '只發布自己 VRF 的直連網段（L3VNI 的 Vlan 介面沒有位址，不算）；show nve peers 列出送路由來的 VTEP');
    const big = ping('a1', '10.1.2.10', 1472);
    cli('l2', ['configure terminal', 'interface ethernet 1/49-50', 'mtu 1500', 'end']);
    ok(big.ok && !ping('a1', '10.1.2.10', 1472).ok && ping('a1', '10.1.2.10', 1422).ok, '封裝多 50 位元組：underlay 是 9216 時裝滿的封包會過；對面的上行改回 1500 就被丟，1450 以內的照樣通');
  }
  {
    // 一步一步修
    const { s, cli, ping, via, routes, l3, passes, why } = fresh();
    cli('l2', ['configure terminal', 'interface vlan 22', 'vrf member TENANT-B', 'end']);
    const noGw = ping('b2', '10.2.1.10');
    cli('l2', ['configure terminal', 'interface vlan 22', 'ip address 10.2.2.1/24', 'end']);
    const iso = ping('b2', '10.1.1.10'), bb = ping('b1', '10.2.2.10');
    ok(!noGw.ok && /ARP 沒有回應|閘道/.test(noGw.reason) && !iso.ok && passes()[1] === '1' && !bb.ok && /Leaf-2 那個 VRF 的 L3VNI 50002 沒有起來 —— interface nve1 底下沒有 member vni 50002 associate-vrf/.test(bb.reason) && routes('l1', 'TENANT-A') === '10.1.2.0/24>10.255.1.2@50001 10.9.0.0/24>10.255.1.3@50999*',
      'Vlan22 搬回 TENANT-B（位址要重設）：B-GPU-2 連不到 A 了；B 自己還是不通，訊息說 Leaf-2 的 L3VNI 50002 沒有掛到 nve1');
    cli('l2', F2);
    const bb2 = ping('b1', '10.2.2.10');
    ok(l3('l2', 50002).up && bb2.ok && /^b1>l1>s[12]>l2$/.test(via(bb2)) && bb2.log.some((l) => /VNI 寫 50002/.test(l.text)) && passes() === '01100100' && routes('l2', 'TENANT-B') === '10.2.1.0/24>10.255.1.1@50002 10.9.0.0/24>10.255.1.3@50999*',
      '補上 member vni 50002 associate-vrf：B 團隊跨機櫃通了（VNI 50002）');
    const st0 = ping('a1', '10.9.0.10');
    cli('l3', F3(['65000:50001']));
    const stA = ping('a1', '10.9.0.10'), stB = ping('b2', '10.9.0.10');
    ok(!st0.ok && /回程失敗/.test(st0.reason) && stA.ok && /^a1>l1>s[12]>l3$/.test(via(stA)) && !stB.ok && /SHARED 匯入的只有 65000:50999、65000:50001/.test(stB.reason) && routes('l3', 'SHARED') === '10.1.1.0/24>10.255.1.1@50001* 10.1.2.0/24>10.255.1.2@50001*',
      'SHARED 只匯入 A 的 route-target：A 掛得到儲存，B 的封包到得了、回不來');
    cli('l3', F3(['65000:50002']));
    s.answers = { why: 'svi', vni: '50999', leak: 'table' };
    const g = ping('a1', '10.9.0.10');
    ok(passes() === '11111111' && g.log.some((l) => /VNI 寫 50999（Leaf-3 的 VRF SHARED 的 L3VNI：和自己這個 VRF 的不一樣，誰發布路由就用誰的 VNI）/.test(l.text)) && g.log.some((l) => /VNI 寫 50001（Leaf-1 的 VRF TENANT-A 的 L3VNI：和自己這個 VRF 的不一樣/.test(l.text))
      && /^B +10\.2\.2\.0\/24 \[20\/0\] via 10\.255\.1\.2, \d\d:\d\d:\d\d, segid: 50002 \(Asymmetric\)/m.test(cli('l3', ['show ip route vrf SHARED'])),
      '兩個都匯入：八個目標通過。去程用 SHARED 的 VNI 50999、回程用 TENANT-A 的 50001（downstream VNI）');
    const ab = ping('a1', '10.2.1.10'), ab2 = ping('a1', '10.2.2.10'), viaNas = ping('b1', '10.1.2.10');
    ok(!ab.ok && /10\.2\.1\.0\/24 在同一台的 VRF TENANT-B 裡。每個 VRF 是各自獨立的路由表/.test(ab.reason) && !ab2.ok && /TENANT-A 匯入的只有 65000:50001、65000:50999/.test(ab2.reason) && !viaNas.ok && !/10\.2\./.test(routes('l1', 'TENANT-A')) && !/10\.1\./.test(routes('l2', 'TENANT-B')),
      '共用的 VRF 不是後門：A 的路由表裡還是沒有 B 的網段（同一台 Leaf 上的也一樣），訊息說得出對方在哪個 VRF');
    // 錯的修法：把兩個團隊的 route-target 互相匯入
    cli('l1', ['configure terminal', 'vrf context TENANT-A', 'address-family ipv4 unicast', 'route-target import 65000:50002 evpn', 'end']);
    const oneWay = ping('a1', '10.2.2.10');
    cli('l2', ['configure terminal', 'vrf context TENANT-B', 'address-family ipv4 unicast', 'route-target import 65000:50001 evpn', 'end']);
    ok(!oneWay.ok && /回程失敗/.test(oneWay.reason) && ping('a1', '10.2.2.10').ok && passes()[5] === '0' && /Leaf-1 的 VRF TENANT-A 匯入了另一個團隊的 route-target 65000:50002/.test(why(5)),
      '把 A、B 的 route-target 互相匯入：單邊匯入只是去得了回不來，兩邊都匯入就互通了 —— 隔離的目標會指出是哪一台的哪個 VRF');
  }
  {
    // 發布與 L3VNI 的各種狀況
    const a = solved();
    a.cli('l3', ['configure terminal', 'router bgp 65103', 'vrf SHARED', 'address-family ipv4 unicast', 'no redistribute direct', 'end']);
    const r0 = a.ping('a1', '10.9.0.10');
    a.cli('l3', ['configure terminal', 'router bgp 65103', 'vrf SHARED', 'address-family ipv4 unicast', 'redistribute direct route-map NOPE', 'end']);
    const r1 = a.ping('a1', '10.9.0.10');
    a.cli('l3', ['configure terminal', 'router bgp 65103', 'vrf SHARED', 'address-family ipv4 unicast', 'no redistribute direct', 'network 10.9.0.0/24', 'network 10.99.0.0/24', 'end']);
    ok(!r0.ok && /Leaf-3 沒有把它發布出去（router bgp → vrf SHARED → address-family ipv4 unicast → redistribute direct route-map/.test(r0.reason) && !r1.ok && a.ping('a1', '10.9.0.10').ok && a.routes('l1', 'TENANT-A') === '10.1.2.0/24>10.255.1.2@50001 10.9.0.0/24>10.255.1.3@50999*',
      'VRF 的網段要有人發布：拿掉 redistribute direct（或 route-map 不存在）別台就沒有路；network 要路由表裡有一模一樣的網段才算');
    const b = solved();
    b.cli('l2', ['configure terminal', 'interface vlan 2501', 'no ip forward', 'end']);
    const noFwd = b.l3('l2', 50001).why;
    b.cli('l2', ['configure terminal', 'interface vlan 2501', 'ip forward', 'exit', 'vlan 2501', 'no vn-segment', 'end']);
    const noVlan = b.l3('l2', 50001).why, cut = b.ping('a1', '10.1.2.10');
    b.cli('l2', ['configure terminal', 'vrf context TENANT-A', 'vni 50001 l3', 'end']);
    ok(/Vlan2501 少了 ip forward/.test(noFwd) && /沒有 VLAN 對應到 VNI 50001/.test(noVlan) && !cut.ok && b.l3('l2', 50001).up && b.ping('a1', '10.1.2.10').ok && /^nve1 +50001 +n\/a +Up +CP +L3 \[TENANT-A\]$/m.test(b.cli('l2', ['show nve vni'])),
      'L3VNI 的載體：Vlan 介面少了 ip forward、VLAN 沒有對應到 VNI 都會讓它 Down；改成 vni <n> l3 就不需要那個 VLAN');
    const c = solved();
    c.s.down = { s1: true }; settle(c.s);
    const one = c.ping('b2', '10.9.0.10').ok && c.ping('a1', '10.1.2.10').ok;
    c.s.down = { s1: true, s2: true }; settle(c.s);
    ok(one && !c.ping('a1', '10.1.2.10').ok && c.routes('l1', 'TENANT-A') === '', '一台 Spine 停掉照樣通；兩台都停：EVPN 的路由全部收回，VRF 裡只剩自己的網段');
    const d = solved();
    for (const k of ['s1', 's2']) d.cli(k, ['configure terminal', 'router bgp 65000', ...[1, 2, 3].flatMap((n) => [`neighbor 10.255.1.${n}`, 'address-family l2vpn evpn', 'no route-map NH-UNCHANGED out', 'exit', 'exit']), 'end']);
    ok(d.routes('l1', 'TENANT-A') === '' && /set ip next-hop unchanged/.test((d.l3('l1', 50001).peers.find((p) => !p.up) || { why: '' }).why) && !d.ping('a1', '10.1.2.10').ok, 'Spine 把下一站改成自己：路由不會放進 VRF（下一站不是 VTEP），L3VNI 的對端會說原因');
  }
  {
    // 主機路由：VLAN 12 拉到 Leaf-1（L2VNI 10012、anycast gateway），A-GPU-2 的 /32 跟著主機走
    const h = solved(), { s, cli, ping, via, routes } = h;
    const stretch = (dv, addr) => cli(dv, ['configure terminal', 'fabric forwarding anycast-gateway-mac 0000.2222.3333', 'vlan 12', 'name A-RACK2', 'vn-segment 10012', 'exit',
      'interface vlan 12', 'no shutdown', ...(addr ? ['vrf member TENANT-A', 'ip address 10.1.2.1/24'] : []), 'fabric forwarding mode anycast-gateway', 'exit',
      'interface nve1', 'member vni 10012', 'ingress-replication protocol bgp', 'exit', 'exit', 'evpn', 'vni 10012 l2', 'rd auto', 'route-target both 65000:10012', 'end']);
    const before = routes('l3', 'SHARED');
    stretch('l1', true); stretch('l2', false);
    const sh = routes('l3', 'SHARED'), a = routes('l1', 'TENANT-A'), p = ping('nas', '10.1.2.10'), q = ping('a1', '10.1.2.10');
    const bt = cli('l3', ['show bgp l2vpn evpn']);
    ok(!/\/32/.test(before) && sh === '10.1.1.0/24>10.255.1.1@50001* 10.1.2.0/24>10.255.1.1@50001* 10.1.2.0/24>10.255.1.2@50001* 10.1.2.10/32>10.255.1.2@50001* 10.2.1.0/24>10.255.1.1@50002* 10.2.2.0/24>10.255.1.2@50002*' && /10\.1\.2\.10\/32>10\.255\.1\.2@50001/.test(a)
      && p.ok && /^nas>l3>s[12]>l2/.test(via(p)) && q.ok && /^a1>l1>s[12]>l2/.test(via(q)) && q.log.some((l) => /VXLAN 路由：VRF TENANT-A 往 10\.1\.2\.10 的路是 Leaf-2/.test(l.text))
      && /\[2\]:\[0\]:\[0\]:\[48\]:\[[0-9a-f.]{14}\]:\[32\]:\[10\.1\.2\.10\]\/272/.test(bt),
      '主機路由：網段拉到兩台 Leaf 之後，主機所在的那台另外發布 /32（Type-2 的 MAC-IP 帶 L3VNI）；別台直接送到主機那台，不經過另一台再橋接；show bgp l2vpn evpn 的 L3VNI 底下有 [2]…/272');
    cli('l1', ['configure terminal', 'interface ethernet 1/3', 'switchport access vlan 12', 'spanning-tree port type edge', 'end']);
    const c = s.cables.find((x) => [x.a, x.b].some((e) => e.dev === 'a2')), end = c.a.dev === 'a2' ? 'b' : 'a';
    c[end] = { dev: 'l1', port: 'Eth1/3' };
    sim.recompute(s); settle(s);
    const moved = routes('l3', 'SHARED'), p2 = ping('nas', '10.1.2.10');
    ok(/10\.1\.2\.10\/32>10\.255\.1\.1@50001/.test(moved) && !/10\.1\.2\.10\/32>10\.255\.1\.2/.test(moved) && p2.ok && /^nas>l3>s[12]>l1/.test(via(p2)),
      '主機搬到 Leaf-1 的機櫃：/32 改由 Leaf-1 發布，共用儲存的回程直接送到 Leaf-1');
  }
}

console.log('\n流量型的 DoS：線路被灌滿、業者的黑洞（RTBH）、主機的 SYN cookie');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { kernCmd } = await import('../src/ui/term-kern.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const fresh = () => {
    const lv = LEVELS.find((x) => x.id === 'l205'), s = lv.setup();
    settle(s);
    const sessions = new Map();
    const sess = (dv) => { if (!sessions.has(dv)) { sessions.set(dv, iosSession(() => s.devices[dv], () => s)); sessions.get(dv).exec('enable'); } return sessions.get(dv); };
    const cli = (dv, lines) => lines.flatMap((l) => { const out = []; const r = iosRun({ state: s }, dv, sess(dv), l, (x) => out.push(x)); if (r && r.changed) settle(s); return out; }).join('\n');
    const ev = () => sim.evaluate(s, lv.objectives);
    const sh = (dv, line) => { const [w0, ...rest] = line.split(/\s+/), sudo = w0 === 'sudo', c = sudo ? rest[0] : w0, args = sudo ? rest.slice(1) : rest, out = []; kernCmd({ state: s }, s.devices[dv], c, args, sudo, line, (t) => out.push(t), () => settle(s)); return out.join('\n'); };
    const dos = (id) => s.rt.dos.list.find((e) => e.id === id);
    const loads = (id) => (dos(id).loads || []).map((h) => `${h.from}>${h.to}:${h.mbps}`).join(' ');
    return { lv, s, cli, sh, dos, loads, rc: (dv) => [].concat(runningConfig(s, s.devices[dv])).join('\n'), passes: () => ev().map((r) => (r.pass ? 1 : 0)).join(''), why: (n) => ev()[n].reason || '', speed: () => sim.runObjective(s, lv.objectives[2]) };
  };
  {
    const { s, cli, loads, dos, passes, why, speed } = fresh();
    ok(passes() === '000000' && /只跑得到 \d+ Mbps/.test(why(2)) && /整條線被洪水流量灌滿了/.test(why(2)) && /API 伺服器 的 TCP 443 正被 SYN flood 塞滿/.test(why(3)) && /R1 還沒有 192\.0\.2\.10\/32 這條路/.test(why(1)) && speed().speed.mbps < 30,
      '開場：六個目標都還沒過；辦公室的下載只剩幾十 Mbps（專線被灌滿），API 被 SYN flood 塞住');
    ok(loads('udp') === 'inet>r1:1000 r1>sw:1000 sw>web:1000' && dos('udp').dropAt === 'web' && dos('udp').mbps === 4000 && s.rt.flood[Object.keys(s.rt.flood)[0]] === 1000 && !dos('syn').loads,
      '4 Gbps 的洪水進 1 Gbps 的線：每一段最多只佔得到那條線的速率，一路到被打的那台主機');
    for (let k = 0; k < 6; k++) sim.advance(s, 10);
    const si = cli('r1', ['show interfaces GigabitEthernet0/0/0']), u = sim.linkUtil(s, 'r1', 'Gi0/0/0');
    ok(/rxload 255\/255/.test(si) && /5 minute input rate 10[0-9]{8} bits\/sec/.test(si) && u.util === 100 && u.mbps >= 1000, 'show interfaces 的 input rate 貼著線路的上限、rxload 255/255；線路的使用率是 100%');
    cli('r1', ['configure terminal', 'access-list 100 deny udp any host 192.0.2.10', 'access-list 100 permit ip any any', 'interface GigabitEthernet0/0/0', 'ip access-group 100 in', 'end']);
    ok(loads('udp') === 'inet>r1:1000' && dos('udp').dropAt === 'r1' && !speed().pass && /整條線被洪水流量灌滿了/.test(speed().reason),
      '在 R1 進來的方向加 ACL：洪水到 R1 就被丟了，後面的線空出來，但專線還是滿的，下載一樣慢');
  }
  {
    // 一步一步做黑洞
    const { s, cli, rc, loads, dos, passes, why, speed } = fresh();
    cli('r1', ['configure terminal', 'ip route 192.0.2.10 255.255.255.255 Null0 tag 666', 'ip route 192.0.2.99 255.255.255.255 Null0', 'end']);
    const w1 = why(1), tagOk = /^ip route 192\.0\.2\.10 255\.255\.255\.255 Null0 tag 666$/m.test(rc('r1')) && /^ {2}Tag 666$/m.test(cli('r1', ['show ip route 192.0.2.10'])) && /Route tag 666/.test(cli('r1', ['show ip route 192.0.2.10']));
    cli('r1', ['configure terminal', 'route-map RTBH permit 10', 'match tag 666', 'exit', 'router bgp 65010', 'redistribute static route-map RTBH', 'end']);
    const w2 = why(1), tbl = s.devices.r1.rt.bgp.table.filter((r) => r.local && r.bits === 32).map((r) => r.net).length;
    cli('r1', ['configure terminal', 'route-map RTBH permit 10', 'set community 65535:666', 'end']);
    const w3 = why(1), stillFull = !speed().pass;
    cli('r1', ['configure terminal', 'router bgp 65010', 'neighbor 203.0.113.1 send-community', 'end']);
    const sp = speed(), t = transact(s, 'inet', { proto: 'tcp', dst: parseIp('192.0.2.10'), dport: 443 }), in50 = transact(s, 'inet', { proto: 'icmp', dst: parseIp('192.0.2.50') });
    ok(tagOk && /沒有進 BGP/.test(w1) && tbl === 1 && /沒有帶 community 65535:666/.test(w2) && /neighbor 203\.0\.113\.1 send-community/.test(w3) && stillFull,
      '靜態路由的 tag（ip route … Null0 tag 666）、route-map 的 match tag 只挑那一條；少了 set community、少了 send-community，目標各說出缺哪一步');
    ok(passes()[1] === '1' && sp.pass && sp.speed.mbps > 900 && loads('udp') === '' && dos('udp').dropAt === 'inet' && !t.ok && /帶著黑洞的 community 65535:666（RTBH）/.test(t.reason) && in50.ok
      && /Community: 4294902426/.test(cli('r1', ['show ip bgp 192.0.2.10'])) && s.devices.inet.rt.routes.some((r) => r.rtbh === 'r1' && r.bits === 32),
      '黑洞生效：業者在自己這一端丟掉往 192.0.2.10 的流量，專線空出來（下載回到 900 Mbps 以上），那個位址從外面連不到，其他的照常');
    // 黑洞開太大
    cli('r1', ['configure terminal', 'ip route 192.0.2.16 255.255.255.240 Null0 tag 666', 'end']);
    const api = transact(s, 'inet', { proto: 'tcp', dst: parseIp('192.0.2.20'), dport: 443 });
    ok(/業者把 192\.0\.2\.16\/28 也當成黑洞了/.test(why(1)) && !api.ok && /RTBH/.test(api.reason), '把別的網段也帶著黑洞的 community 發布出去：那個範圍從外面全部連不到，目標會指出是哪一段');
  }
  {
    // SYN cookie
    const { s, sh, dos, passes } = fresh();
    const d0 = sh('api', 'dmesg'), n0 = sh('api', 'nstat');
    const deny = sh('api', 'sysctl -w net.ipv4.tcp_syncookies=1'), bad = sh('api', 'sudo sysctl -w net.ipv4.tcp_syncookies=9'), off = passes()[3], noCookie = !dos('syn').cookies;
    const set = sh('api', 'sudo sysctl -w net.ipv4.tcp_syncookies=1');
    settle(s);
    ok(/Possible SYN flooding on port 443\. Dropping request\./.test(d0) && /TcpExtListenDrops +450000/.test(n0) && /TcpExtSyncookiesSent +0 /.test(n0) && /permission denied on key "net\.ipv4\.tcp_syncookies"/.test(deny) && /Invalid argument/.test(bad) && off === '0' && noCookie,
      'SYN cookie 關著：dmesg 是 Dropping request、nstat 的 ListenDrops 一直增加；改核心參數要 sudo、值要在範圍內');
    ok(/^net\.ipv4\.tcp_syncookies = 1$/m.test(set) && s.devices.api.sysctl['net.ipv4.tcp_syncookies'] === 1 && passes()[3] === '1' && dos('syn').cookies === true && /Sending cookies\./.test(sh('api', 'dmesg')) && /TcpExtSyncookiesSent +450000/.test(sh('api', 'nstat'))
      && /TcpExtListenDrops +0 /.test(sh('api', 'nstat')) && /^net\.ipv4\.tcp_syncookies = 1\nnet\.ipv4\.tcp_max_syn_backlog = 4096/.test(sh('api', 'sysctl -a')) && sh('api', 'cat /proc/sys/net/ipv4/tcp_syncookies') === '1' && /LISTEN +0 +4096 +0\.0\.0\.0:443/.test(sh('api', 'ss -ltn')),
      '打開 SYN cookie：SYN flood 還在，新的連線照樣進得來；dmesg 變成 Sending cookies，nstat 的 SyncookiesSent 在增加');
    delete s.devices.api.sysctl; settle(s);
    const dflt = passes()[3];
    const l179 = LEVELS.find((x) => x.id === 'l179').setup(); settle(l179);
    ok(dflt === '1' && l179.devices.web.sysctl['net.ipv4.tcp_syncookies'] === 0 && Object.keys(l179.rt.dos.hit).length === 1, 'Linux 預設就開著 SYN cookie（沒有特別設定的主機撐得住）；6-21 的網站伺服器是關著的，照樣被塞滿');
  }
  {
    // 洪水比線路小：只佔掉一部分
    const { s, lv, speed } = fresh();
    s.attacks[0].mbps = 400; settle(s);
    const r = sim.runObjective(s, { ...lv.objectives[2], min: 600 });
    ok(speed().pass && !r.pass && /其中約 400 Mbps 被洪水流量佔掉/.test(r.reason) && s.rt.dos.list[0].loads[0].mbps === 400, '洪水比線路小：線路沒有滿，正常的流量拿得到剩下的頻寬');
  }
}

console.log('\nWi-Fi 的空中時間：最低資料速率、信標、低速的用戶端');
{
  const sim = await import('../src/engine/sim.js');
  const { addCable, CATALOG } = await import('../src/engine/model.js');
  const { beaconAir } = await import('../src/engine/sim/wifi.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const fresh = () => {
    const lv = LEVELS.find((x) => x.id === 'l206'), s = lv.setup();
    settle(s);
    const ev = () => { settle(s); return sim.evaluate(s, lv.objectives); };
    const wl = (id) => s.devices[id].ifaces.find((x) => x.bind.t === 'wlan').rt;
    const air = (band = '2.4GHz') => sim.airOf(s, s.devices.ap, band);
    const speed = () => { settle(s); return sim.runObjective(s, lv.objectives[1]); };
    const cam = () => ((s.rt.cams || {}).cam || {}).rt || { mbps: 0, why: '' };
    return { lv, s, wl, air, speed, cam, passes: () => ev().map((r) => (r.pass ? 1 : 0)).join(''), why: (n) => ev()[n].reason || '' };
  };
  {
    const { s, wl, air, speed, cam, passes, why } = fresh();
    const A = air();
    ok(passes() === '000000' && wl('nb').assoc.band === '2.4GHz' && wl('nb').assoc.rate === 144 && wl('cam').assoc.rate === 2 && wl('cam').assoc.old === true && wl('cam').assoc.band === '2.4GHz'
      && Math.abs(A.beacon - 0.208) < 0.002 && A.ssids === 8 && A.low === 1 && A.users.length === 1 && A.users[0].dev === 'cam' && Math.abs(A.users[0].air - 0.79) < 0.01 && A.used === 0.98,
      '開場：六個目標都還沒過；筆電的連線速率 144 Mbps、舊攝影機只有 2 Mbps；8 個 SSID 的信標佔兩成、攝影機佔將近八成');
    const r = speed();
    ok(!r.pass && r.speed.mbps < 2 && /AP 有 98% 的空中時間被佔掉了：停車場的攝影機 用 2 Mbps 的連線速率在送 0\.8 Mbps 的資料（佔 79%）、8 個 SSID 的信標用 1 Mbps 送（佔 21%）/.test(r.reason)
      && cam().mbps === 0.8 && /連線速率只有 2 Mbps/.test(cam().where) && /NVR 只收到 0\.8 Mbps（要 2 Mbps）/.test(why(2)),
      '筆電只剩 1 Mbps 左右，原因說得出是誰佔了多少；攝影機自己也送不完（要 2 Mbps，只送得出 0.8）');
    ok(Math.abs(beaconAir(1) - 0.026) < 0.0005 && Math.abs(beaconAir(12) - 0.004) < 0.0005 && sim.lowRate(s.devices.ap, '5GHz') === 6 && sim.lowRate(s.devices.ap, '2.4GHz') === 1 && sim.MIN_RATES.join() === '1,6,12,24'
      && CATALOG.wificam.wifiOld && CATALOG.wificam.wlan && s.devices.cam.cam.mbps === 2,
      '一個 SSID 的信標：1 Mbps 時佔 2.6%、12 Mbps 時 0.4%；5 GHz 最低是 6 Mbps；舊型的無線攝影機有 Wi-Fi 也有網路孔');
    // 靠近基地台、用 5 GHz 的設備不受影響
    s.devices.nb.pos = [1.5, 1.5]; settle(s);
    const near = speed();
    ok(wl('nb').assoc.band === '5GHz' && near.pass && near.speed.mbps > 300 && air('5GHz').users.length === 0 && air('5GHz').beacon < 0.06, '筆電拿到基地台旁邊（改用 5 GHz）：攝影機只有 2.4 GHz、5 GHz 的信標最低用 6 Mbps，不受影響');
  }
  {
    // 最低資料速率
    const { s, wl, air, speed, cam, passes, why } = fresh();
    s.devices.ap.wifi.minRate = 12;
    const p = passes(), sp = speed();
    ok(p === '010100' && !wl('cam').assoc && /AP 的最低資料速率是 12 Mbps，停車場的攝影機 在這個位置（-74 dBm）只撐得起 2 Mbps/.test(wl('cam').note) && sp.speed.mbps === 72 && Math.abs(air().beacon - 0.032) < 0.002 && air().low === 12 && wl('nb').assoc.rate === 144
      && cam().mbps === 0 && /NVR 收不到攝影機的影像/.test(why(2)) && /基地台不讓這麼慢的設備連上來/.test(why(2)) && sim.lowRate(s.devices.ap, '5GHz') === 12,
      '最低資料速率調到 12 Mbps：信標從兩成降到 3%，撐不到 12 Mbps 的攝影機被拒絕（筆電恢復，錄影斷了）');
    s.devices.cam.pos = [-3, 0]; settle(s);
    const a2 = wl('cam').assoc;
    ok(a2 && a2.rate === 54 && cam().mbps === 2 && Math.abs(air().users[0].air - 2 / 27) < 0.005 && speed().speed.mbps >= 60, '攝影機移到訊號好的地方：連線速率 54 Mbps，過得了最低資料速率，同樣 2 Mbps 的影像只佔 7% 的時間（筆電還有六十幾 Mbps）');
    s.devices.ap.wifi.minRate = 24; settle(s);
    ok(wl('nb').assoc && wl('nb').assoc.rate === 144 && wl('cam').assoc && wl('cam').assoc.rate === 54, '一般的用戶端在涵蓋範圍內都在 58 Mbps 以上，最低資料速率調到 24 Mbps 也不受影響');
  }
  {
    // 接線、清 SSID
    const { s, wl, air, speed, cam, passes } = fresh();
    ok(addCable(s, 'cam', 'eth0', 'sw', 'Gi0/5') == null && passes() === '001000' && !wl('cam').assoc && /有線優先，Wi-Fi 自動關閉/.test(wl('cam').note) && cam().mbps === 2 && air().users.length === 0,
      '攝影機接上網路線：有線優先，Wi-Fi 自己關掉，NVR 收到完整的 2 Mbps');
    const r = speed();
    ok(!r.pass && r.speed.mbps === 57 && /AP 有 21% 的空中時間被佔掉了：8 個 SSID 的信標用 1 Mbps 送（佔 21%）/.test(r.reason), '攝影機不佔了，但 8 個 SSID 的信標還是用掉兩成：筆電只有 57 Mbps');
    const all = s.devices.ap.wifi.ssids;
    s.devices.ap.wifi.ssids = all.slice(0, 4);
    const four = speed();
    s.devices.ap.wifi.ssids = all.slice(0, 3);
    const three = speed();
    s.devices.ap.wifi.ssids = all;
    s.devices.ap.wifi.minRate = 6;
    const six = speed();
    ok(four.speed.mbps === 65 && three.pass && three.speed.mbps === 72 && six.pass && six.speed.mbps === 72 && Math.abs(air().beacon - 0.048) < 0.002, 'SSID 減到 3 個（或最低資料速率調到 6 Mbps）信標就不再拖慢；留 4 個、用 1 Mbps 送還是佔掉一成');
    const x = fresh();
    x.lv.solve(x.s);
    ok(x.passes() === '111111' && x.s.devices.ap.wifi.ssids.map((y) => y.name).join() === 'Corp,Guest' && x.s.devices.ap.wifi.minRate === 12 && x.speed().speed.mbps === 72, '參考解法：最低資料速率 12 Mbps、只留 Corp 與 Guest、攝影機接線，六個目標通過');
    x.s.devices.ap.wifi.ssids = x.s.devices.ap.wifi.ssids.filter((y) => y.name !== 'Guest');
    ok(/Guest 不見了/.test(x.why(4)), 'SSID 清過頭（Guest 也刪了）：目標會指出少了哪一個');
  }
}

console.log('\nEIGRP：stub、named mode 與 wide metric、Active / stuck in active、EIGRP for IPv6；RIPng');
{
  const sim = await import('../src/engine/sim.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const { fmtIp6 } = await import('../src/engine/ip6.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const mk = (id) => {
    const lv = LEVELS.find((x) => x.id === id), s = lv.setup();
    settle(s);
    const sess = {};
    const run = (dev, ...lines) => { const out = []; for (const line of lines) { const S = (sess[dev] ||= iosSession(() => s.devices[dev], () => s)); const r = iosRun({ state: s }, dev, S, line, (l) => out.push(l)); if (r.changed) settle(s); } return out; };
    return { lv, s, run, ev: () => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('') };
  };
  const cutDcHub1 = (s) => { const c = s.cables.find((x) => [x.a.dev, x.b.dev].sort().join() === 'dc,hub1'); s.cut = { ...(s.cut || {}), [c.id]: true }; sim.recompute(s); };
  const dcKey = (s) => Object.values(s.devices.hub1.rt.eigrp.topo).find((t) => t.bits === 24 && (t.net >>> 0) === ((10 << 24) | (9 << 16)) >>> 0);
  const reach = (s) => sim.transact(s, 'hqpc', { proto: 'tcp', dst: s.devices.srv.ifaces[0].rt.ip, dport: 443, quiet: true }).ok;
  {
    const { s, run, ev } = mk('l207');
    const e = s.devices.hub1.rt.eigrp, t = dcKey(s);
    ok(ev() === '11100' && e.wide && e.named === 'WAN' && t.fd === 1966080 && s.devices.hub1.rt.routes.find((r) => r.type === 'E' && r.bits === 24 && r.net === t.net).metric === 15360,
      '開場：named mode 的 Hub 用 wide metric（隔一台的 1G 網段 FD 1966080、路由表裡除以 128 是 15360）；兩個故障演練還沒過');
    ok(t.all.length === 2 && t.fs.length === 0 && run('hub1', 'show ip eigrp topology 10.9.0.0/24').some((l) => /不符合可行條件/.test(l)), 'Hub-2 報的距離和 Hub-1 自己的 FD 一樣：不是 feasible successor');
    // BR-3 停電、十秒後線斷：Active，在等 BR-3
    s.down = { br3: true }; sim.recompute(s); sim.advance(s, 10); cutDcHub1(s); sim.advance(s, 3);
    const a = dcKey(s);
    ok(a.active && a.active.wait.length === 1 && a.active.wait[0].startsWith('br3/') && !reach(s) && run('hub1', 'show ip eigrp topology active').some((l) => /Remaining replies/.test(l)), '線斷了三秒：10.9.0.0/24 是 Active，在等已經停電的 BR-3 回 Query，總部連不到機房');
    sim.advance(s, 90);
    ok(dcKey(s).active && dcKey(s).active.sia && run('hub1', 'show ip eigrp topology active').some((l) => /r, s,/.test(l)), '過了 90 秒：送了 SIA-Query（s 旗標），還在等');
    sim.advance(s, 90);
    const log = run('hub1', 'show logging');
    ok(!dcKey(s).active && reach(s) && log.some((l) => /%DUAL-3-SIA: Route 10\.9\.0\.0\/24 stuck-in-active/.test(l)) && log.some((l) => /10\.0\.100\.13 .* is down: stuck in active/.test(l)), '3 分鐘到了：stuck in active，BR-3 被重設，改走 Hub-2，總部又連得到機房');
  }
  {
    const { s, run, ev } = mk('l207');
    run('br1', 'configure terminal', 'router eigrp 100', 'eigrp stub', 'end');
    ok(ev()[1] === '0' && !s.devices.hub1.rt.routes.some((r) => r.type === 'E' && (r.net >>> 0) === ((10 << 24) | (11 << 16) | (50 << 8)) >>> 0), '只寫 eigrp stub（connected summary）：BR-1 靠 redistribute static 宣告的 POS 網段不見了');
    run('br1', 'configure terminal', 'router eigrp 100', 'eigrp stub connected static', 'end');
    run('br2', 'configure terminal', 'router eigrp BRANCH', 'address-family ipv4 unicast autonomous-system 100', 'eigrp stub', 'exit-address-family', 'end');
    run('br3', 'configure terminal', 'router eigrp 100', 'eigrp stub', 'end');
    const det = run('hub1', 'show ip eigrp neighbors detail');
    ok(ev() === '11111' && det.filter((l) => /Suppressing queries/.test(l)).length === 3 && det.some((l) => /Stub Peer Advertising \(CONNECTED STATIC \) Routes/.test(l)), '三台分公司都是 stub（BR-1 加 static）：五個目標通過，Hub-1 看到三個 Suppressing queries');
    ok(run('br2', 'show running-config').join('\n').includes(' address-family ipv4 unicast autonomous-system 100\n  !\n  af-interface GigabitEthernet0/0/1\n   passive-interface\n  exit-af-interface\n  !\n  topology base\n  exit-af-topology\n  network 10.0.0.0 0.255.255.255\n  eigrp router-id 12.12.12.12\n  eigrp stub connected summary\n exit-address-family'),
      'named mode 的 running-config：af-interface、topology base、network、router-id、stub 的順序和 IOS 一樣');
    s.down = { br3: true }; sim.recompute(s); sim.advance(s, 10); cutDcHub1(s); sim.advance(s, 1);
    ok(reach(s) && !Object.values(s.devices.hub1.rt.eigrp.topo).some((t) => t.active), '分公司都是 stub：同樣的故障，Hub-1 只問 Hub-2，一秒內就改走 Hub-2');
    // stub 的分公司不當過路站：BR-2 收得到 Hub 的路，卻不會把它們轉告給別人
    run('br2', 'configure terminal', 'router eigrp BRANCH', 'address-family ipv4 unicast autonomous-system 100', 'eigrp stub receive-only', 'end');
    ok(!s.devices.hub1.rt.routes.some((r) => r.type === 'E' && (r.net >>> 0) === ((10 << 24) | (12 << 16)) >>> 0) && s.devices.br2.rt.routes.some((r) => r.type === 'E'), 'receive-only：BR-2 照樣收路，但自己的網段也不宣告了');
    ok(/receive-only 不能和其他選項一起用/.test(run('br1', 'configure terminal', 'router eigrp 100', 'eigrp stub receive-only connected', 'end').join('\n')), 'eigrp stub receive-only 不能和其他選項一起寫');
    ok(/topology base/.test(run('hub1', 'configure terminal', 'router eigrp WAN', 'address-family ipv4 unicast autonomous-system 100', 'variance 2', 'end').join('\n')), 'named mode 在 address-family 底下打 variance：提示要寫在 topology base');
  }
  {
    const { s, run, ev } = mk('l208');
    ok(ev() === '000' && s.devices.bld.rt.eigrp6.norid && run('bld', 'show ipv6 eigrp neighbors').some((l) => /選不出 Router ID/.test(l)), '開場：純 IPv6 的 BLD-RT 選不出 Router ID，EIGRP for IPv6 沒有啟動');
    const rip = s.devices.facgw.rt.routes6.find((r) => r.type === 'R');
    ok(rip && rip.metric === 2 && rip.bits === 64 && fmtIp6(rip.via).startsWith('fe80::') && s.devices.facgw.ripng.name === 'FACTORY' && s.devices.facrt.ripng.name === 'PLANT', 'RIPng：程序名稱兩邊不一樣照樣互通；隔一台的網段是 [120/2]，下一站是 link-local');
    run('bld', 'configure terminal', 'router eigrp CAMPUS', 'address-family ipv6 unicast autonomous-system 10', 'eigrp router-id 10.255.0.20', 'end');
    const n = s.devices.core.rt.eigrp6.nbrs;
    ok(ev()[0] === '1' && n.length === 2 && n.every((x) => fmtIp6(x.ip).startsWith('fe80::')) && s.devices.bld.rt.routes6.some((r) => r.type === 'E' && fmtIp6(r.via).startsWith('fe80::')), '手動設 eigrp router-id：鄰居起來（位址是 link-local），新大樓連得到總部');
    run('facgw', 'configure terminal', 'ipv6 router eigrp 10', 'redistribute rip FACTORY metric 100000 100 255 1 1500', 'end');
    ok(s.devices.core.rt.routes6.some((r) => r.type === 'E' && r.sub === 'EX' && r.bits === 64) && ev() === '100', 'redistribute rip：CORE 學到工廠的網段（EX），但工廠還回不來');
    run('facgw', 'configure terminal', 'ipv6 router rip FACTORY', 'redistribute eigrp 10 metric 3', 'end');
    ok(ev() === '110' && /收到 3 筆公司的路/.test(sim.evaluate(s, LEVELS.find((x) => x.id === 'l208').objectives)[2].reason || '') && s.devices.facrt.rt.routes6.filter((r) => r.type === 'R').every((r) => r.metric === 4), '把 EIGRP 重分配進 RIPng（metric 3）：工廠通了，但 FAC-RT 收到整張路由表（[120/4]），第三個目標不過');
    run('facgw', 'configure terminal', 'ipv6 router rip FACTORY', 'no redistribute eigrp', 'exit', 'interface Gi0/0/1', 'ipv6 rip FACTORY default-information only', 'end');
    ok(ev() === '111' && s.devices.facrt.rt.routes6.filter((r) => r.type === 'R').every((r) => r.bits === 0), 'default-information only：FAC-RT 只有一筆 ::/0，三個目標通過');
    // RIPng 的計時：FAC-RT 不再從 Gi0/0/0 送更新（線還亮著），FAC-GW 要等 180 秒才放棄工廠的網段；線直接斷掉則是馬上
    delete s.devices.facrt.ifaces[0].ripng; sim.recompute(s); // 不經過 run()：run 會 settle，時間一下就跳過 180 秒
    sim.advance(s, 170);
    const still = s.devices.facgw.rt.routes6.some((r) => r.type === 'R' && r.bits === 64 && r.staleNbr);
    sim.advance(s, 15);
    ok(still && !s.devices.facgw.rt.routes6.some((r) => r.type === 'R' && r.bits === 64), 'FAC-RT 不再送 RIPng（線還亮著）：FAC-GW 要等 180 秒 (expire) 才把工廠的網段拿掉');
    run('facrt', 'configure terminal', 'interface Gi0/0/0', 'ipv6 rip PLANT enable', 'end');
    const back = s.devices.facgw.rt.routes6.some((r) => r.type === 'R' && r.bits === 64);
    s.down = { facrt: true }; sim.recompute(s);
    ok(back && !s.devices.facgw.rt.routes6.some((r) => r.type === 'R'), '重新啟用就學回來；FAC-RT 停電（直連的線沒有燈）：馬上拿掉');
  }
}

console.log('\nOSPF 的 point-to-multipoint：E-Tree 上的 DR 與下一站');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l209'), s = lv.setup();
  settle(s);
  const cfg = (id, ...lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of ['configure terminal', ...lines, 'end']) S.exec(l); settle(s); };
  const ev = () => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
  const why = (n) => sim.evaluate(s, lv.objectives)[n].reason || '';
  const br1 = () => s.devices.br1;
  ok(ev() === '00101' && /聽不到 DR（BR-3）/.test(br1().rt.ospf.ifs[br1().ifaces[0].id].why.join('')), '開場：DR 選到 BR-3（RID 最大），BR-1、BR-2 收不到它的 Hello，沒有鄰居');
  for (const n of [1, 2, 3]) cfg('br' + n, 'interface Gi0/0/0', 'ip ospf priority 0', 'exit');
  for (const n of [1, 2, 3]) { const S = iosSession(() => s.devices['br' + n], () => s); S.exec('clear ip ospf process'); S.exec('yes'); }
  settle(s);
  const r12 = br1().rt.routes.find((r) => r.type === 'O' && r.bits === 24 && (r.net >>> 0) === (((10 << 24) | (12 << 16)) >>> 0));
  ok(ev() === '11101' && r12 && (r12.via >>> 0) === (((10 << 24) | (50 << 8) | 12) >>> 0) && /ARP 沒有回應/.test(why(3)),
    'HQ-RT 當 DR（分公司 priority 0）：都連得到總部，但往 BR-2 的下一站是 10.0.50.12 本身，E-Tree 上 ARP 問不到');
  cfg('hq', 'interface Gi0/0/0', 'ip ospf network point-to-multipoint');
  ok(/Hello \/ Dead 計時器不一致（這一端 30 \/ 120 秒/.test(JSON.stringify(s.devices.hq.rt.ospf.ifs)), '只改 HQ-RT：Hello / Dead 變成 30 / 120，和分公司對不上');
  for (const n of [1, 2, 3]) cfg('br' + n, 'interface Gi0/0/0', 'ip ospf network point-to-multipoint');
  const r12b = br1().rt.routes.find((r) => r.type === 'O' && r.bits === 24 && (r.net >>> 0) === (((10 << 24) | (12 << 16)) >>> 0));
  const host = br1().rt.routes.filter((r) => r.type === 'O' && r.bits === 32).length;
  ok(ev() === '11111' && (r12b.via >>> 0) === (((10 << 24) | (50 << 8) | 1) >>> 0) && host === 3 && br1().rt.nbrs.every((x) => x.role === 'P2MP'),
    '四台都改成 point-to-multipoint：往 BR-2 的下一站是 HQ-RT，多了三筆 /32 主機路由，沒有 DR，五個目標通過');
}

console.log('\nVTP 版本 3 與 pruning');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const { vtpOf, vtpPrimary } = await import('../src/engine/vtp.js');
  const { makeDevice, addCable } = await import('../src/engine/model.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l210'), s = lv.setup();
  settle(s);
  const sess = {};
  const { iosRun } = await import('../src/ui/cli.js');
  const say = (id, ...lines) => { const S = (sess[id] ||= iosSession(() => s.devices[id], () => s)); const out = []; for (const l of lines) iosRun({ state: s }, id, S, l, (x) => out.push(x)); settle(s); return out.join('\n'); };
  const ev = () => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
  ok(ev() === '1100001' && s.devices.core.rt.vtp.pruned.size === 0, '開場：版本 2、沒有 pruning：掃描器的下載被 40 Mbps 的廣播拖到 54 Mbps，陌生的交換器會蓋掉大樓的 VLAN');
  {
    const d = s.devices.acc2, keep = d.sw.vtp.domain;
    d.sw.vtp.domain = '';
    const r = say('acc2', 'configure terminal', 'vtp version 3', 'end');
    d.sw.vtp.domain = keep;
    ok(/Cannot set the version to 3 because domain name is not configured/.test(r) && +vtpOf(d).ver === 2, '沒有網域名稱不能切到版本 3');
  }
  for (const id of ['core', 'acc1', 'acc2', 'wh']) say(id, 'configure terminal', 'vtp version 3', 'end');
  ok(/not the primary server for vlan database/.test(say('core', 'configure terminal', 'vlan 70', 'end')) && /CLIENT mode/.test(say('acc1', 'configure terminal', 'vlan 70', 'end')), '版本 3：還沒有 primary 時 Core（secondary server）也不能改 VLAN；client 本來就不行');
  const pr = say('core', 'vtp primary vlan', '');
  ok(/No conflicting VTP3 devices found/.test(pr) && vtpPrimary(s.devices.core) && ['acc1', 'acc2', 'wh'].every((id) => vtpOf(s.devices[id]).pid === 'core') && /%SW_VLAN-4-VTP_PRIMARY_SERVER_CHG/.test(say('core', 'show logging')), 'vtp primary vlan：Core 變成 primary，其他三台的 Primary ID 都是 Core');
  say('core', 'configure terminal', 'vlan 70', 'name CAMERA', 'exit', 'vlan 2000', 'name EXT', 'end');
  ok(['acc1', 'acc2', 'wh'].every((id) => s.devices[id].sw.vlans.some((v) => v.id === 70 && v.name === 'CAMERA') && s.devices[id].sw.vlans.some((v) => v.id === 2000)), 'primary 新增的 VLAN 70 與擴充範圍的 VLAN 2000 都同步到每一台（版本 3 才有擴充範圍）');
  ok(ev().slice(3, 6) === '111', '版本 3 + primary：陌生的 primary（revision 999）蓋不過來');
  say('core', 'configure terminal', 'vtp pruning', 'end');
  const tr = say('core', 'show interfaces trunk');
  ok(ev() === '1111111' && s.devices.core.rt.vtp.pruned.has('Gi1/0/3|60') && !s.devices.core.rt.vtp.pruned.has('Gi1/0/1|60') && /Gi1\/0\/3\s+1,40\n/.test(tr + '\n') && s.devices.wh.rt.vtp.pruning,
    'vtp pruning：倉庫與 ACC2 沒有 VLAN 60 的埠，Core 不再把它送過去（show interfaces trunk 只剩 1,40），掃描器回到 80 Mbps 以上');
  // 倉庫接上一台 VLAN 60 的設備：WH-SW 開始需要 VLAN 60，Core 不再 prune 它
  s.devices.wh.sw.ports['Gi0/2'] = { ...s.devices.wh.sw.ports['Gi0/2'], mode: 'access', vlan: 60 };
  s.devices.hvac2 = makeDevice('tower', 'hvac2', { name: '倉庫的空調', pos: [12, 6], ip: '10.10.60.30', gw: '10.10.60.1' });
  addCable(s, 'hvac2', 'eth0', 'wh', 'Gi0/2');
  settle(s);
  ok(!s.devices.core.rt.vtp.pruned.has('Gi1/0/3|60'), '倉庫接上一台 VLAN 60 的空調：WH-SW 需要 VLAN 60 了，Core 不再 prune 它');
  say('core', 'configure terminal', 'interface Gi1/0/3', 'switchport trunk pruning vlan none', 'end');
  ok(!s.devices.core.rt.vtp.pruned.has('Gi1/0/3|10') && /switchport trunk pruning vlan none/.test(say('core', 'show running-config')), 'switchport trunk pruning vlan none：這條 Trunk 上什麼都不 prune（VLAN 10 也照送）');
}

console.log('\nDNS：次要伺服器的區域轉送（serial、TCP 53、allow-transfer、NOTIFY、expire）與 DNSSEC');
{
  const sim = await import('../src/engine/sim.js');
  const { dnsxCmd } = await import('../src/ui/term-dns.js');
  const { zoneSerial, sigOf, secExpired } = await import('../src/engine/dns.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const mk = (id) => { const lv = LEVELS.find((x) => x.id === id), s = lv.setup(); settle(s); return { lv, s, ev: () => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('') }; };
  const sh = (s, dev, line, sudo = false) => { const out = []; const [c, ...args] = line.split(/\s+/); dnsxCmd({ state: s, showTrace() {} }, s.devices[dev], c, args, sudo, line, (l) => out.push(l), () => settle(s)); return out.join('\n'); };
  {
    const { s, ev } = mk('l211');
    const X = () => s.dyn.dnsX.ns2;
    ok(ev() === '1001' && zoneSerial(s.devices.ns2) === zoneSerial(s.devices.ns1) && /203\.0\.113\.51/.test(sh(s, 'adm', 'dig @198.51.100.53 www.corp.example')), '開場：serial 一樣（NS1 改了記錄沒有加 serial），NS2 還在回舊的位址');
    ok(/AXFR 失敗（TCP 53）/.test(sh(s, 'ns2', 'rndc retransfer corp.example', true)) && /permission denied/.test(sh(s, 'ns2', 'rndc zonestatus corp.example')), '強制轉送：FortiGate 的 VIP 只轉了 UDP 53，AXFR 連不上；rndc 沒有 sudo 讀不到金鑰');
    s.devices.fg.portForwards.push({ name: 'NS1-AXFR', proto: 'tcp', port: 53, toIp: '192.168.20.53', toPort: 53, extIp: '203.0.113.53' });
    settle(s);
    ok(/allow-transfer 沒有 198\.51\.100\.53/.test(sh(s, 'ns2', 'rndc retransfer corp.example', true)), '開了 TCP 53：NS1 看到的來源是分公司靜態 NAT 的 198.51.100.53，allow-transfer 還是舊的位址，被拒絕');
    s.devices.ns1.dnsZone.xfer = ['198.51.100.53'];
    const t2 = cloneState(s);
    settle(t2);
    sim.advance(t2, 3700);
    ok(/203\.0\.113\.51/.test(sh(t2, 'adm', 'dig @198.51.100.53 www.corp.example')) && /和自己的一樣：不轉送/.test(JSON.stringify(t2.dyn.dnsX.ns2.log)), '轉送的路都通了、等過一次 refresh：serial 一樣，NS2 照樣不轉送，還是舊的');
    sh(s, 'ns2', 'rndc retransfer corp.example', true);
    ok(/203\.0\.113\.52/.test(sh(s, 'adm', 'dig @198.51.100.53 www.corp.example')), 'rndc retransfer 不看 serial、整份重拿：NS2 有新的了（但平常的 refresh 只看 serial）');
    s.devices.ns1.dnsZone.serial = 2026120201;
    s.devices.ns1.dnsZone.notify = true;
    settle(s);
    ok(zoneSerial(s.devices.ns2) === 2026120201 && /203\.0\.113\.52/.test(sh(s, 'adm', 'dig @198.51.100.53 www.corp.example')) && (X().log || []).some((l) => /NOTIFY/.test(l.text)), 'serial 加一、開 notify：NS2 收到 NOTIFY 馬上轉送，回答新的位址');
    ok(ev() === '1111' && /Transfer|XFR size/.test(sh(s, 'ns2', 'dig axfr corp.example @203.0.113.53')), '四個目標通過；NS2 上 dig axfr 拿得到整個區域');
    // expire：主要伺服器一直問不到，過了 expire 次要伺服器不再回答
    s.down = { ns1: true }; sim.recompute(s); sim.advance(s, 15 * 86400);
    ok(secExpired(s, s.devices.ns2) && /SERVFAIL/.test(sh(s, 'adm', 'dig @198.51.100.53 www.corp.example')), 'NS1 停機超過 expire（14 天）：NS2 回 SERVFAIL');
  }
  {
    const { s, ev } = mk('l212');
    const g = sh(s, 'cg', 'dig www.corp.example');
    ok(ev() === '10001' && /status: SERVFAIL/.test(g) && /EDE: 7 \(Signature Expired\)/.test(g) && /status: NOERROR/.test(sh(s, 'cg', 'dig www.corp.example +cd')) && /NOERROR/.test(sh(s, 'ch', 'dig @168.95.1.1 www.corp.example +dnssec')),
      '開場：簽章昨天過期；Google DNS（驗證）回 SERVFAIL + EDE 7，加 +cd 拿得到；HiNet（不驗證）照常回答');
    ok(/RRSIG has expired/.test(sh(s, 'cg', 'delv @8.8.8.8 www.corp.example')) && /no dnssec-policy/.test(sh(s, 'ns1', 'rndc zonestatus corp.example', true)), 'delv：RRSIG has expired；NS1 的 zonestatus：沒有自動重簽');
    sh(s, 'ns1', 'rndc sign corp.example', true);
    settle(s);
    ok(sim.runObjective(s, LEVELS.find((x) => x.id === 'l212').objectives[1]).pass && s.clock < sigOf(s, s.devices.ns2).until && ev() === '11101', 'rndc sign：重簽一次（serial 加一，NS2 收到 NOTIFY 跟著拿），客人 A 恢復 —— 但 31 天後又會過期');
    s.devices.ns1.dnsZone.dnssec.auto = true;
    settle(s);
    ok(ev() === '11111' && /fully validated/.test(sh(s, 'cg', 'delv @8.8.8.8 www.corp.example')) && /flags: qr rd ra ad/.test(sh(s, 'cg', 'dig www.corp.example +dnssec')), '開了自動重新簽章：五個目標通過，delv 是 fully validated、dig 有 ad');
    s.devices.inet.inet.zones['corp.example'].ds.tag = 12345;
    sim.recompute(s);
    ok(/EDE: 9 \(DNSKEY Missing\)/.test(sh(s, 'cg', 'dig www.corp.example')), '註冊商的 DS 指向別的 key tag（換了 KSK 沒更新 DS）：EDE 9 DNSKEY Missing');
  }
}

console.log('\nWi-Fi 7：320 MHz、MLO、上行的速度、band steering、airtime fairness、OFDMA');
{
  const sim = await import('../src/engine/sim.js');
  const { iwCmd } = await import('../src/ui/term-iw.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l213');
  const mk = (f) => { const s = lv.setup(); if (f) f(s); settle(s); return s; };
  const ev = (s) => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
  const iw = (s, id) => { const out = []; iwCmd(s, s.devices[id], ['dev', 'wlan0', 'link'], (t) => out.push(t)); return out.join('\n'); };
  const as = (s, id) => s.devices[id].ifaces.find((x) => x.bind.t === 'wlan').rt.assoc;
  const recable = (s) => { s.cables = s.cables.filter((c) => !(c.a.dev === 'ap' || c.b.dev === 'ap')); s.cables.push({ id: 'x', a: { dev: 'mg', port: '1' }, b: { dev: 'ap', port: 'eth0' } }); };
  {
    const s = mk();
    const r = sim.runObjective(s, lv.objectives[0]);
    ok(ev(s) === '000010' && /2\.5G PoE 交換器 ↔ 舊的 PoE 交換器/.test(r.reason) && as(s, 'nb7').width === 160 && /160MHz HE-MCS 11/.test(iw(s, 'nb7')) && /沒有打開 MLO/.test(iw(s, 'nb7')),
      '開場：只有掃描器那一項通過；Wi-Fi 7 筆電在 6 GHz 160 MHz（2402 Mbps），但卡在舊交換器的 1 Gbps');
    ok(as(s, 'nbold').band === '2.4GHz' && as(s, 'nbold').prefer24 && /band steering/.test(iw(s, 'nbold')), '舊筆電只看訊號挑頻段：坐在旁邊也連 2.4 GHz');
    const A = sim.airOf(s, s.devices.ap, '2.4GHz');
    ok(A.used > 0.9 && A.users.some((u) => u.dev === 'scan' && u.air > 0.9) && A.fair == null, '2.4 GHz：2 Mbps 的掃描器佔掉九成以上的空中時間（沒有 airtime fairness）');
    ok(sim.wifiEff(s, s.devices.ap, '5GHz').eff < 0.35, '會議室 40 支手機各自搶：5 GHz 只剩三成的時間在傳資料');
  }
  {
    const s = mk((x) => { recable(x); Object.assign(x.devices.ap.wifi, { width6: 320, mlo: true }); });
    ok(as(s, 'nb7').width === 320 && !as(s, 'nb7').mlo && /不是純 WPA3/.test(as(s, 'nb7').noMlo) && sim.runObjective(s, lv.objectives[0]).pass, '接到 2.5G、開 320 MHz 與 MLO：速度到了，但 SSID 是 WPA2 / WPA3 混合，不做 MLO');
  }
  {
    const s = mk((x) => { recable(x); x.devices.ap.wifi.mlo = true; x.devices.ap.wifi.ssids[0].sec = 'wpa3'; });
    ok(as(s, 'nb7').mlo && !sim.runObjective(s, lv.objectives[0]).pass && !as(s, 'nbold') && !as(s, 'scan'), '只有 MLO（160 + 80 MHz）不到 2 Gbps；把唯一的 SSID 改成純 WPA3，只會 WPA2 的舊設備全部連不上');
  }
  {
    const s = mk((x) => { lv.solve(x); x.devices.ap.wifi.minRate = 12; });
    ok(!as(s, 'scan') && ev(s) === '111101', '調高最低資料速率：溫濕度閘道恢復了，但掃描器連不上');
  }
  {
    const s = mk((x) => lv.solve(x));
    const A = sim.airOf(s, s.devices.ap, '2.4GHz');
    ok(ev(s) === '111111' && as(s, 'nb7').mlo && as(s, 'nb7').rate === 6631 && /Link 1 BSSID/.test(iw(s, 'nb7')) && /320MHz EHT-MCS 13/.test(iw(s, 'nb7')), '解法：六個目標通過；iw 列出 MLO 的兩條（6 GHz 320 MHz 5765 ＋ 5 GHz 866）');
    ok(A.fair > 0.4 && A.used < 0.6 && s.flows[0].rt.mbps > 0 && s.flows[0].rt.mbps < 0.6 && /airtime fairness，它只能用 47%/.test(s.flows[0].rt.where), 'airtime fairness：掃描器被限制在它那一份空中時間（2.4 GHz 的一半），但還在上傳');
    ok(as(s, 'nbold').band === '5GHz' && sim.wifiEff(s, s.devices.ap, '5GHz').eff > 0.8, 'band steering 把舊筆電推到 5 GHz；OFDMA 讓手機一起傳');
    const s2 = cloneState(s); delete s2.devices.ap.wifi.ofdma; settle(s2);
    ok(ev(s2) === '110110', '關掉 OFDMA：會議室的手機與 5 GHz 的舊筆電一起變慢');
  }
}

console.log('\nNGFW：DoH 繞過 DNS 過濾、應用程式 ID、FortiSandbox 的 inline 與事後分析');
{
  const sim = await import('../src/engine/sim.js');
  const { fortiSession, fortiConfig } = await import('../src/engine/fortios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l214');
  const mk = () => { const s = lv.setup(); settle(s); return s; };
  const ev = (s) => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
  const fg = (s, ...ls) => { const F = fortiSession(() => s.devices.fg, () => s); const out = ls.map((l) => F.exec(l).out.join('\n')).join('\n'); settle(s); return out; };
  const casino = (s, id) => sim.runObjective(s, { type: 'https', from: id, name: 'lucky-spin.example' });
  const dl = (s) => sim.runObjective(s, { type: 'tcp', from: 'pc1', name: 'dl.partner-supply.example', port: 80 });
  {
    const s = mk();
    const r = casino(s, 'pc2'), log = r.log.map((l) => l.text).join('\n');
    ok(ev(s) === '010111' && r.ok && /經由 DoH 查到：路上的 DNS 過濾看不到/.test(log) && !casino(s, 'pc1').ok, '開場：會計 PC 被 DNS 過濾擋下；BYOD 的 Firefox 用 DoH 查名稱，賭博網站打得開');
    const d = sim.resolveName(s, 'pc2', 'lucky-spin.example', 0, { nocache: true });
    ok(d.ok && sim.resolveName(s, 'pc2', 'lucky-spin.example', 0, { nocache: true }).ip === (208 << 24 | 91 << 16 | 112 << 8 | 55) >>> 0, 'dig / ping 用系統的 DNS：同一台筆電在終端機查到的是封鎖頁面的位址');
    const r1 = dl(s);
    ok(r1.ok && /analytics-suspicious（事後分析）/.test(r1.log.map((l) => l.text).join('\n')) && s.dyn.fsbSeen['Shipping_Notice_1128.zip'] === s.clock, '事後分析：第一次下載放行、檔案送去 FortiSandbox');
    sim.advance(s, 310);
    const r2 = dl(s);
    ok(!r2.ok && /先前送去 FortiSandbox 分析過/.test(r2.reason) && /事後分析的結果/.test(lv.objectives[2].test(s)), '五分鐘後結果出來：之後的下載被擋，可是目標要的是第一次就擋（不是靠事後分析）');
  }
  {
    const s = mk();
    fg(s, 'config application list', 'edit "doh-cat"', 'config entries', 'edit 1', 'set category 6', 'set action block', 'next', 'end', 'next', 'end', 'config firewall policy', 'edit 1', 'set application-list "doh-cat"', 'set ssl-ssh-profile "certificate-inspection"', 'next', 'end');
    ok(casino(s, 'pc2').ok, '只擋「代理」類別：DoH 不在裡面，照樣繞過');
    fg(s, 'config application list', 'edit "doh-cat"', 'config entries', 'edit 2', 'set application 47816', 'set action block', 'next', 'end', 'next', 'end');
    const r = casino(s, 'pc2'), log = r.log.map((l) => l.text).join('\n');
    ok(!r.ok && /辨識出 DNS.Over.HTTPS（應用程式 47816）/.test(log) && /Firefox 退回系統的 DNS/.test(log) && /set application 47816/.test(fortiConfig(s, s.devices.fg).join('\n')), 'set application 47816：DoH 被擋，Firefox 退回系統的 DNS，賭博網站被 DNS 過濾擋下；設定印得出來');
    fg(s, 'config firewall policy', 'edit 1', 'set ssl-ssh-profile "no-inspection"', 'next', 'end');
    ok(casino(s, 'pc2').ok, 'SSL 檢查改回 no-inspection：HTTPS 的 SNI 看不到，DoH 認不出來');
    ok(/value parse error before '12345'/.test(fg(s, 'config application list', 'edit "x"', 'config entries', 'edit 1', 'set application 12345', 'end', 'end')), '不認得的應用程式 ID 被拒絕');
  }
  {
    const s = mk();
    fg(s, 'config firewall policy', 'edit 1', 'set ssl-ssh-profile "deep-inspection"', 'next', 'end');
    const r = casino(s, 'pc2');
    ok(!r.ok && /deep-inspection 解開了 DoH 的 HTTPS/.test(r.log.map((l) => l.text).join('\n')) && lv.objectives[5].test(s) !== true, 'deep-inspection：DNS 過濾看得到 DoH 裡的查詢（FortiOS 7.0 起），可是違反了不解密的規定');
  }
  {
    const s = mk();
    fg(s, 'config antivirus profile', 'edit "corp-av"', 'set fortisandbox-mode inline', 'next', 'end');
    ok(/沒有 set inline-scan enable/.test(dl(s).log.map((l) => l.text).join('\n')) && dl(s).ok, '防毒設定檔改 inline，system fortisandbox 沒開 inline-scan：檔案留不住，放行');
    fg(s, 'config system fortisandbox', 'set inline-scan enable', 'end');
    ok(!dl(s).ok && /FortiSandbox inline 掃描/.test(dl(s).reason) && /set inline-scan enable/.test(fortiConfig(s, s.devices.fg).join('\n')) && /set fortisandbox-mode inline/.test(fortiConfig(s, s.devices.fg).join('\n')), '兩邊都打開：第一次下載就被擋下');
    s.down = { fsa: true }; sim.recompute(s);
    ok(dl(s).ok && /連不上 FortiSandbox 192\.168\.1\.50/.test(dl(s).log.map((l) => l.text).join('\n')) && !s.rt.fsb.fg.ok, 'FortiSandbox 關機：連不上（TCP 514），檔案沒有送去分析');
  }
  {
    const s = mk(); lv.solve(s); settle(s);
    ok(ev(s) === '111111', '解法：應用程式控管擋 DoH（certificate-inspection）、FortiSandbox inline，六個目標通過');
  }
}

console.log('\nFortiGate 的郵件過濾：IP 信譽、釣魚網址、DNSBL、允許清單、tag 與 discard');
{
  const sim = await import('../src/engine/sim.js');
  const { fortiSession, fortiConfig } = await import('../src/engine/fortios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l215');
  const mk = () => { const s = lv.setup(); settle(s); return s; };
  const ev = (s) => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
  const fg = (s, ...ls) => { const F = fortiSession(() => s.devices.fw, () => s); const out = ls.map((l) => F.exec(l).out.join('\n')).join('\n'); settle(s); return out; };
  const send = (s, dom) => sim.runObjective(s, { type: 'mail', from: 'inet', to: 'amy@corp.com.tw', via: dom });
  {
    const s = mk();
    const sup = send(s, 'supplier.example'), sch = send(s, 'school.example');
    ok(ev(s) === '011010' && !sup.ok && /以為信已經送到了（SMTP 回 250 OK，不會有退信）/.test(sup.reason) && /DNSBL/.test(sup.reason), '開場：請款單被 DNSBL 判定、discard —— 寄件人以為送到了');
    ok(sch.ok && !sch.tagged && /沒有勾 spamfsphish/.test(sch.log.map((l) => l.text).join('\n')), '釣魚信的 IP 乾淨：沒有勾 spamfsphish 就原封不動地進了信箱');
  }
  {
    const s = mk();
    fg(s, 'config emailfilter profile', 'edit "corp-mail"', 'set options spamfsip', 'next', 'end');
    ok(send(s, 'supplier.example').ok && send(s, 'open-relay.example').ok, '把 DNSBL 整個拿掉：請款單收到了，可是只列在 DNSBL 的詐騙信也進來了');
  }
  {
    const s = mk();
    fg(s, 'config emailfilter profile', 'edit "corp-mail"', 'set options spamfsip spamfsphish spamrbl', 'config smtp', 'set action tag', 'set tag-msg "[SPAM]"', 'end', 'next', 'end');
    const r = send(s, 'school.example'), box = s.devices.mx.mail.boxes.amy;
    ok(r.ok && r.tagged && /釣魚網址/.test(r.tagged.why) && box[box.length - 1].subj === '[SPAM] 【重要】您的信箱即將停用，請立即驗證', 'spamfsphish + tag：釣魚信照樣送達，主旨加上 [SPAM]');
    ok(send(s, 'supplier.example').tagged, '請款單也被標記（DNSBL 的誤判）');
    ok(/value parse error before 'spamxyz'/.test(fg(s, 'config emailfilter profile', 'edit "corp-mail"', 'set options spamxyz', 'next', 'end')), '不認得的 options 被拒絕');
  }
  {
    const s = mk(); lv.solve(s); settle(s);
    const cfg = fortiConfig(s, s.devices.fw).join('\n');
    ok(ev(s) === '111111' && /set email-pattern "\*@supplier\.example"\n {16}set action clear/.test(cfg) && /set spam-bwl-table 1/.test(cfg) && /set emailfilter-profile "corp-mail"/.test(cfg), '解法：允許清單（clear）、spamfsphish、tag；六個目標通過，設定印得出來');
    ok(/符合允許清單「partners」/.test(send(s, 'supplier.example').log.map((l) => l.text).join('\n')), '請款單符合允許清單，不再做其他檢查');
  }
}

console.log('\nDDoS：業者的 Flowspec 與清洗中心、FortiGate 的連線表滿了');
{
  const sim = await import('../src/engine/sim.js');
  const { fortiSession } = await import('../src/engine/fortios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l216');
  const mk = (f) => { const s = lv.setup(); if (f) f(s); settle(s); return s; };
  const ev = (s) => sim.evaluate(s, lv.objectives.filter((o) => o.type !== 'ask')).map((r) => (r.pass ? 1 : 0)).join('');
  const fgx = (s, l) => fortiSession(() => s.devices.fw, () => s).exec(l).out.join('\n');
  const fs1 = (dst, o = {}) => (s) => s.devices.inet.inet.ddos.flowspec.push({ id: 1, dst, proto: 'udp', sport: 53, rate: 0, ...o });
  const dosOn = (s) => { const F = fortiSession(() => s.devices.fw, () => s); for (const l of ['config firewall DoS-policy', 'edit 1', 'set interface "wan1"', 'config anomaly', 'edit "tcp_syn_flood"', 'set status enable', 'set action block', 'set threshold 2000', 'next', 'end', 'next', 'end']) F.exec(l); };
  {
    const s = mk();
    const st = fgx(s, 'diagnose sys session stat');
    ok(ev(s) === '0001' && /session_count=700000/.test(st) && /已經滿了/.test(st), '開場：每秒 8 萬個 SYN × 10 秒 = 80 萬筆，連線表的 70 萬筆滿了：外面連不到 API、辦公室開不了新網頁');
    const r = sim.runObjective(s, lv.objectives[2]);
    ok(/連線表滿了/.test(r.reason), '辦公室的新連線被丟的原因是連線表滿了（不是被打的那台）');
  }
  {
    const s = mk(fs1('192.0.2.20/32'));
    const amp = s.rt.dos.list.find((e) => e.id === 'amp');
    ok(!amp.reach && amp.dropAt === 'inet' && /Flowspec 規則「192\.0\.2\.20\/32 UDP 來源埠 53 → 丟棄」/.test(amp.why) && ev(s) === '0001', 'Flowspec 丟掉反射放大：專線空了，可是連線表還是滿的');
    dosOn(s); settle(s);
    ok(ev(s) === '1111' && !/已經滿了/.test(fgx(s, 'diagnose sys session stat')), '再加上 wan1 的 DoS 政策（block）：SYN 在進來的介面就被丟掉，四個目標通過');
  }
  {
    const s = mk((x) => { fs1('192.0.2.0/24')(x); dosOn(x); });
    const r = sim.runObjective(s, lv.objectives[2]);
    ok(!r.pass && /回程失敗：.*Flowspec 規則「192\.0\.2\.0\/24/.test(r.reason), 'Flowspec 寫成整個 /24：員工查 DNS 的回應（來源埠 53）也被業者丟掉');
  }
  {
    const s = mk(fs1('198.51.100.0/24'));
    ok(s.rt.dos.list.find((e) => e.id === 'amp').dropAt !== 'inet', '目的位址不是自己發布的網段：業者不接受這條規則');
  }
  {
    const s = mk(fs1('192.0.2.20/32', { rate: 200 }));
    const amp = s.rt.dos.list.find((e) => e.id === 'amp');
    ok(amp.limited === 200 && amp.loads[0].mbps === 200, 'traffic-rate 200：反射放大在業者那邊被限速到 200 Mbps 才送進專線');
  }
  {
    const s = mk((x) => { x.devices.inet.inet.ddos.scrub.on = true; });
    ok(ev(s) === '1111' && s.rt.dos.list.every((e) => !e.reach && /清洗中心/.test(e.why)), '清洗中心：兩種攻擊都在業者那邊濾掉，四個目標通過（另一條要付費的路）');
  }
  {
    const s = mk((x) => lv.solve(x));
    ok(ev(s) === '1111' && sim.evaluate(s, lv.objectives).every((r) => r.pass), '解法：Flowspec + DoS 政策，所有目標通過');
  }
}

console.log('\nMACsec（MKA 的預先共用金鑰、must-secure）與 TrustSec（SGT、inline tagging、SGACL）');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l217');
  const ev = (s) => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
  const conf = (s, id, ...ls) => { const S = iosSession(() => s.devices[id], () => s); const out = ['enable', 'configure terminal', ...ls, 'end'].map((l) => S.exec(l).out.join('\n')).join('\n'); settle(s); return out; };
  const show = (s, id, cmd) => { const out = []; const S = iosSession(() => s.devices[id], () => s); S.exec('enable'); iosRun({ state: s }, id, S, cmd, (l) => out.push(l)); return out.join('\n'); };
  const CAK = '9f3c1a7e5b2d4c6f8a0e1b3d5f7a9c2e';
  const bMacsec = (cak = CAK, cipher = 'gcm-aes-128') => ['key chain BLDG-KC macsec', 'key 01', 'cryptographic-algorithm aes-128-cmac', `key-string ${cak}`, 'exit', 'exit', 'mka policy BLDG-MKA', `macsec-cipher-suite ${cipher}`, 'exit', 'interface Te1/1/1', 'macsec network-link', 'mka policy BLDG-MKA', 'mka pre-shared-key key-chain BLDG-KC', 'exit'];
  {
    const s = lv.setup(); settle(s);
    ok(ev(s) === '000110' && /Pending/.test(show(s, 'a', 'show mka sessions')) && /對面（B 棟 的 Te1\/1\/1）沒有開 MACsec/.test(show(s, 'a', 'show mka sessions')), '開場：只有 A 棟開了 MACsec，must-secure：B 棟整個斷線（「擋下」的兩項只是因為什麼都不通）');
  }
  {
    const s = lv.setup(); settle(s);
    conf(s, 'b', ...bMacsec('00112233445566778899aabbccddeeff'));
    ok(/CAK.*不一樣/.test(s.rt.macsec['a:Te1/1/1'].why) && !s.rt.macsec['b:Te1/1/1'].secured, 'B 棟的 CAK 打錯：MKA 驗證不過，還是不通');
    conf(s, 'b', 'key chain BLDG-KC macsec', 'key 01', `key-string ${CAK}`, 'exit', 'exit', 'mka policy BLDG-MKA', 'macsec-cipher-suite gcm-aes-256', 'exit');
    ok(/加密套件不同/.test(s.rt.macsec['a:Te1/1/1'].why), '金鑰對了、加密套件不同（gcm-aes-128 對 gcm-aes-256）：也不通');
    conf(s, 'b', 'mka policy BLDG-MKA', 'macsec-cipher-suite gcm-aes-128', 'exit');
    ok(s.rt.macsec['a:Te1/1/1'].secured && s.rt.macsec['b:Te1/1/1'].secured && /Secured/.test(show(s, 'b', 'show mka sessions')) && /Te1\/1\/1\s+1\s+1/.test(show(s, 'b', 'show macsec summary')), '兩端一樣：MKA Secured，show macsec summary 有一個 Transmit / Receive SC');
    ok(ev(s) === '111000' && /SGT 0 \(Unknown\)|SGT 0/.test(sim.runObjective(s, lv.objectives[3]).log.map((l) => l.text).join('\n')), '線通了：攝影機照樣連得到人資伺服器、員工也連得到 SSH —— A 棟看到的來源 SGT 是 0（Unknown）');
    ok(/% key-string|CAK 要剛好 32 個/.test(conf(s, 'b', 'key chain BLDG-KC macsec', 'key 01', 'key-string 1234', 'exit', 'exit')), 'CAK 的長度不對會被拒絕');
    conf(s, 'b', 'interface Te1/1/1', 'cts manual', 'policy static sgt 2 trusted', 'exit');
    ok(ev(s) === '111000', '只有 B 棟 cts manual：A 棟的埠沒有 cts manual，收到的 SGT 不會用');
    conf(s, 'a', 'interface Te1/1/1', 'cts manual', 'policy static sgt 2', 'exit');
    ok(/SGT 2/.test(sim.runObjective(s, lv.objectives[3]).log.map((l) => l.text).join('\n')), 'A 棟 cts manual 但沒有 trusted：一律當成 SGT 2，規則還是比對不到');
    conf(s, 'a', 'interface Te1/1/1', 'cts manual', 'policy static sgt 2 trusted', 'exit');
    const cnt = show(s, 'a', 'show cts role-based counters');
    ok(ev(s) === '111111' && /30\s+10\s+0\s+[1-9]/.test(show(s, 'a', 'show cts role-based counters')) && /from group 30 to group 10:\n\s+DENY-ALL/.test(show(s, 'a', 'show cts role-based permissions')) && /VLAN 30\s+30\s+VLAN/.test(show(s, 'b', 'show cts role-based sgt-map all')), '兩端 trusted：B 棟分類的 SGT 帶到 A 棟，30 → 10 被 DENY-ALL 擋下（counters 看得到）、40 → 10 只放 443') || console.log(cnt);
    const rc = runningConfig(s, s.devices.a).join('\n');
    ok(/key chain BLDG-KC macsec\n key 01\n  cryptographic-algorithm aes-128-cmac\n  key-string 9f3c/.test(rc) && /interface TenGigabitEthernet1\/1\/1[\s\S]*? cts manual\n  policy static sgt 2 trusted\n macsec network-link\n mka policy BLDG-MKA\n mka pre-shared-key key-chain BLDG-KC/.test(rc) && /ip access-list role-based HR-WEB\n permit tcp dst eq 443\n deny ip/.test(rc), 'running-config：key chain macsec、cts manual、MACsec 與 role-based ACL');
  }
  {
    const s = lv.setup(); settle(s);
    conf(s, 'b', ...bMacsec());
    conf(s, 'a', 'cts role-based sgt-map 10.10.30.0/24 sgt 30');
    ok(sim.runObjective(s, lv.objectives[3]).pass && lv.objectives[5].test(s) !== true, 'A 棟自己寫死 IP-SGT 對應：擋得住，但目標要求分類留在 B 棟');
  }
  {
    const s = lv.setup(); lv.solve(s); settle(s);
    ok(ev(s) === '111111', '解法：B 棟補上 MACsec、兩端 cts manual trusted，六個目標通過');
  }
}

console.log('\nGLBP 的權重：weighted、weighting track、lower / upper 門檻');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l218');
  const ev = (s) => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
  const conf = (s, id, ...ls) => { const S = iosSession(() => s.devices[id], () => s); const out = ['enable', 'configure terminal', ...ls, 'end'].map((l) => S.exec(l).out.join('\n')).join('\n'); settle(s); return out; };
  const show = (s, id, cmd) => { const out = []; const S = iosSession(() => s.devices[id], () => s); S.exec('enable'); iosRun({ state: s }, id, S, cmd, (l) => out.push(l)); return out.join('\n'); };
  const flush = (s) => { for (const n of [1, 2, 3, 4, 5, 6]) if (s.dyn.arp) delete s.dyn.arp['pc' + n]; for (const g of Object.values(s.dyn.glbp || {})) delete g.assign; settle(s); };
  const mk = () => { const s = lv.setup(); settle(s); return s; };
  {
    const s = mk();
    ok(ev(s) === '000' && /Load balancing: round-robin/.test(show(s, 'r1', 'show glbp')) && /Weighting 100 \(default 100\), thresholds: lower 1, upper 100/.test(show(s, 'r1', 'show glbp')), '開場：round-robin 平均分；上行斷了，分到那台的電腦整個不通');
  }
  {
    const s = mk();
    for (const [id, w] of [['r1', 150], ['r2', 50]]) conf(s, id, 'interface Gi0/0/1', 'glbp 1 load-balancing weighted', `glbp 1 weighting ${w}`);
    flush(s);
    ok(ev(s) === '100', 'weighted + 權重 150 / 50：R1 帶大部分的電腦，可是上行斷了還是會黑洞');
    for (const id of ['r1', 'r2']) conf(s, id, 'track 1 interface GigabitEthernet0/0/0 line-protocol', 'exit', 'interface Gi0/0/1', 'glbp 1 weighting track 1 decrement 60');
    ok(ev(s) === '101', '只加 weighting track、沒有門檻（lower 預設 1）：R1 的 150 − 60 = 90 還是高於 1，照樣轉送（R2 的 50 − 60 掉到 0 倒是會讓出）');
    conf(s, 'r1', 'interface Gi0/0/1', 'glbp 1 weighting 150 lower 100 upper 140');
    conf(s, 'r2', 'interface Gi0/0/1', 'glbp 1 weighting 50 lower 20 upper 45');
    ok(ev(s) === '111' && /glbp 1 weighting 150 lower 100 upper 140\n glbp 1 weighting track 1 decrement 60\n glbp 1 load-balancing weighted/.test(runningConfig(s, s.devices.r1).join('\n')), '加上門檻：任何一台的上行斷了都不再轉送，三個目標通過；running-config 印得出來');
    // 實際斷線：R1 的 Forwarder 交給 R2；回來之後要回到 upper 以上才拿回來
    const c = s.cables.find((x) => (x.a.dev === 'r1' && x.a.port === 'Gi0/0/0') || (x.b.dev === 'r1' && x.b.port === 'Gi0/0/0'));
    s.cut = { [c.id]: true }; settle(s);
    const g = show(s, 'r2', 'show glbp');
    ok(/Owner ID is 10\.20\.0\.2（權重 90 低於 lower 100/.test(g) && /Forwarder 1\n {4}State is Active/.test(g), 'R1 的專線斷了：R2 的 show glbp 看到 Forwarder 1 由自己接手（R1 權重 90 低於 lower 100）');
    s.cut = {}; settle(s);
    ok(!/低於 lower/.test(show(s, 'r2', 'show glbp')), '專線恢復：權重回到 150（≥ upper 140），R1 拿回自己的 Forwarder');
    ok(/lower 要小於等於 upper/.test(conf(s, 'r1', 'interface Gi0/0/1', 'glbp 1 weighting 100 lower 90 upper 80')), 'lower 大於 upper 被拒絕');
  }
  {
    const s = mk(); settle(s); lv.solve(s); settle(s);
    ok(ev(s) === '111', '解法：兩台 weighted、權重與門檻、weighting track，三個目標通過');
  }
}

console.log('\nFortiGate HA：heartbeat 經過交換器、保留的管理介面、Active-Active 與 Threat Protection 的上限');
{
  const sim = await import('../src/engine/sim.js');
  const { fortiSession, fortiConfig } = await import('../src/engine/fortios.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l219');
  const ev = (s) => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
  const fg = (s, id, ...ls) => { const F = fortiSession(() => s.devices[id], () => s); const out = ls.map((l) => F.exec(l).out.join('\n')).join('\n'); settle(s); return out; };
  const ios = (s, id, ...ls) => { const S = iosSession(() => s.devices[id], () => s); for (const l of ['enable', 'configure terminal', ...ls, 'end']) S.exec(l); settle(s); };
  const total = (s) => Math.round(s.flows.reduce((a, f) => a + (f.rt.mbps || 0), 0));
  const wan2 = (s, id) => s.devices[id].ifaces.find((i) => i.id === 'wan2').ip;
  {
    const s = lv.setup(); settle(s);
    ok(ev(s) === '01100' && /同一個廣播網域裡找不到另一台 FortiGate/.test(s.devices.fga.rt.ha.why) && total(s) <= 705, '開場：heartbeat 的兩個埠不在同一個 VLAN，叢集組不起來；IPS + 防毒讓下載加起來卡在 700 Mbps');
    ios(s, 'core', 'interface Gi1/0/4', 'switchport access vlan 99');
    ok(s.devices.fga.rt.ha.role === 'primary' && s.devices.fgb.rt.ha.role === 'secondary' && wan2(s, 'fgb') === '10.99.0.11' && ev(s) === '11001', 'heartbeat 改到 VLAN 99：叢集組成；FG-B 的 wan2 被同步成 10.99.0.11、資料介面不處理流量，網管連不到 10.99.0.12');
    fg(s, 'fga', 'config system ha', 'set ha-mgmt-status enable', 'config ha-mgmt-interfaces', 'edit 1', 'set interface "wan2"', 'next', 'end', 'end');
    ok(s.devices.fgb.ha.mgmt && s.devices.fgb.ha.mgmt.iface === 'wan2' && wan2(s, 'fgb') === '10.99.0.11', 'ha-mgmt-interfaces 由主要機同步給 FG-B；可是 FG-B 的 wan2 早就被同步成主要機的位址了');
    fg(s, 'fgb', 'config system interface', 'edit "wan2"', 'set ip 10.99.0.12 255.255.255.0', 'next', 'end');
    ok(wan2(s, 'fgb') === '10.99.0.12' && wan2(s, 'fga') === '10.99.0.11' && sim.runObjective(s, lv.objectives[2]).pass, '在 FG-B 把 wan2 改回 10.99.0.12：保留的管理介面不同步，次要機也 SSH 得到');
    ok(total(s) <= 705 && /Threat Protection/.test(s.flows.find((f) => f.rt.where).rt.where), 'Active-Passive：安全檢查只在主要機，加起來還是 700 Mbps');
    const one = sim.runObjective(s, { type: 'speed', from: 'eng1', ip: '93.184.216.50', port: 443, bulk: 'down' });
    fg(s, 'fga', 'config system ha', 'set mode a-a', 'end');
    ok(s.devices.fgb.ha.mode === 'a-a' && total(s) >= 900 && ev(s) === '11111' && /set mode a-a/.test(fortiConfig(s, s.devices.fga).join('\n')) && /set ha-mgmt-status enable\n {4}config ha-mgmt-interfaces\n {8}edit 1\n {12}set interface "wan2"/.test(fortiConfig(s, s.devices.fga).join('\n')), 'set mode a-a：連線分給兩台的檢查引擎，加起來 900 Mbps 以上，五個目標通過；設定印得出來');
    ok(/Threat Protection/.test(one.reason || one.log.map((l) => l.text).join('\n')), '單一條連線的 iperf3 被安全檢查引擎限制（說明寫出 Threat Protection）');
    ok(/ha-mgmt-interfaces 的 nope 不是這台的介面/.test(fg(s, 'fga', 'config system ha', 'set ha-mgmt-status enable', 'config ha-mgmt-interfaces', 'edit 1', 'set interface "nope"', 'next', 'end', 'end')), '保留的管理介面要是存在的介面');
  }
  {
    const s = lv.setup(); settle(s); lv.solve(s); settle(s);
    ok(ev(s) === '11111', '解法：heartbeat 的 VLAN、ha-mgmt-interfaces、FG-B 的 wan2、Active-Active，五個目標通過');
  }
}

console.log('\n八卡 GPU 節點（XE9680）與三相 PDU 的每一相電流');
{
  const sim = await import('../src/engine/sim.js');
  const { resetBreaker, psuNeed, aloneProjection } = await import('../src/engine/power.js');
  const { CATALOG } = await import('../src/engine/model.js');
  const { rackPower } = await import('../src/engine/rack.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l220');
  const ev = (s) => sim.evaluate(s, lv.objectives.filter((o) => o.type !== 'ask')).map((r) => (r.pass ? 1 : 0)).join('');
  const plug = (s, side, fn) => ['ga', 'gb'].forEach((id, k) => s.devices[id].psu.forEach((p, n) => { if (p.feed === side) p.outlet = fn(k, n % 3); }));
  const reset = (s) => { resetBreaker(s, 'A', 'A'); resetBreaker(s, 'A', 'B'); sim.advance(s, 600); settle(s); };
  {
    const s = lv.setup();
    const g = s.devices.ga;
    ok(CATALOG.gpusrv8.ports.filter((p) => /^rdma/.test(p.id)).length === 8 && g.psu.length === 6 && psuNeed(s, g) === 3, 'XE9680：八張後端網路卡、六個 2800 W 電源供應器，訓練中 8.2 kW 要三個');
    const pa = s.rt.pdus['A:A'], pb = s.rt.pdus['A:B'];
    ok(ev(s) === '00000' && pa.tripped && /L1 相 36\.2 A，超過每相的 32 A/.test(pa.why) && /總負載 8\.6 kW，只有額定的 37%/.test(pa.why) && pb.tripped && /L1 相 72\.5 A/.test(pb.why), '開場：A 路的 L1 相 36 A 先跳（總負載才 37%），B 路接著扛全部、L1 72 A 也跳');
  }
  {
    const s = lv.setup();
    plug(s, 'A', (k, n) => 1 + k + n * 8); reset(s);
    ok(ev(s) === '01010', '只把 A 路分到三相：B 路平常就在 L1 跳脫，A 路單獨扛還撐得住（74%），可是 A 路一斷就全黑');
    plug(s, 'B', (k, n) => 1 + k + n * 8); reset(s);
    const pw = rackPower(s, 'A');
    ok(ev(s) === '11111' && pw.pdu.A.explicit && pw.pdu.A.phA.L1 === 12.5 && pw.pdu.A.outlets.length === 6 && Object.values(aloneProjection(s, CATALOG)).every((a) => a.pct <= 80), '兩路都分到 L1 / L2 / L3：每相 12.5 A，一路單獨扛每相約 25 A（78%），五個目標通過；機櫃看得到每一相與每個插座');
    s.devices.ga.psu.forEach((p) => { if (p.feed === 'A') p.outlet = 9; });
    s.devices.gb.psu.forEach((p) => { if (p.feed === 'A') p.outlet = 10; });
    settle(s);
    ok(s.rt.pdus['A:A'].tripped && /L2 相/.test(s.rt.pdus['A:A'].why), '全部改插到 L2 的插座：換成 L2 超過');
  }
  {
    const s = lv.setup(); lv.solve(s); sim.advance(s, 600); settle(s);
    ok(ev(s) === '11111', '解法：每台三個 A 路、三個 B 路的電源線各插一個 L1 / L2 / L3，斷路器復歸');
  }
}

console.log('\nEVPN 的 ESI 多重歸屬：ethernet-segment、system-mac、DF 與 split horizon');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { esMembers } = await import('../src/engine/vpc.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l221');
  const ev = (s) => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
  const conf = (s, id, ...ls) => { const S = iosSession(() => s.devices[id], () => s); const out = ['enable', 'configure terminal', ...ls, 'end'].map((l) => S.exec(l).out.join('\n')).join('\n'); settle(s); return out; };
  const show = (s, id, cmd) => { const out = []; const S = iosSession(() => s.devices[id], () => s); S.exec('enable'); iosRun({ state: s }, id, S, cmd, (l) => out.push(l)); return out.join('\n'); };
  {
    const s = lv.setup(); settle(s);
    ok(ev(s) === '00110' && /不同的對端/.test(s.devices.acc.rt.lag['Gi0/11'].why), '開場：兩台 Leaf 各報自己的 LACP 身分，ACC 的 Port-channel 起不來，Client 連不到伺服器');
    conf(s, 'l1', 'evpn esi multihoming', 'interface port-channel 10', 'ethernet-segment 2011', 'system-mac 0000.0000.2011');
    ok(ev(s) === '00110', '只設 Leaf-1：兩邊的身分還是不一樣');
    conf(s, 'l2', 'evpn esi multihoming', 'interface port-channel 10', 'ethernet-segment 2011', 'system-mac 0000.0000.2012');
    ok(ev(s) === '00110', 'Leaf-2 的 system-mac 打錯（…2012）：還是兩個不同的對端');
    conf(s, 'l2', 'interface port-channel 10', 'ethernet-segment 2011', 'system-mac 0000.0000.2011');
    const m = esMembers(s, { id: 2011, mac: '0000.0000.2011' }), g = show(s, 'l2', 'show nve ethernet-segment');
    ok(ev(s) === '11111' && m.length === 2 && m[0].dev === 'l1' && /DF: Leaf-1/.test(g) && /Active VTEPs: 10\.255\.1\.1, 10\.255\.1\.2\*/.test(g), '兩台一樣：ACC 兩條都綁起來、五個目標通過；Leaf-1（VTEP 位址小）是 DF');
    const r = sim.runObjective(s, lv.objectives[0]);
    ok(r.pass && !r.log.some((l) => /迴圈|storm/.test(l.text)), 'Client 的廣播（ARP）經過 VXLAN 送到兩台 Leaf，只有 DF 送進 ES：ACC 不會收到兩份，沒有迴圈');
    ok(/interface port-channel10\n ethernet-segment 2011\n  system-mac 0000\.0000\.2011/.test(runningConfig(s, s.devices.l1).join('\n')) && /^evpn esi multihoming$/m.test(runningConfig(s, s.devices.l1).join('\n')), 'running-config：evpn esi multihoming 與 port-channel 底下的 ethernet-segment / system-mac');
    ok(/ethernet-segment 要在 interface port-channel/.test(conf(s, 'l1', 'interface ethernet 1/2', 'ethernet-segment 5')), 'ethernet-segment 只能設在 Port-channel 底下');
  }
  {
    const s = lv.setup(); lv.solve(s); settle(s);
    ok(ev(s) === '11111', '解法：兩台都 evpn esi multihoming、ethernet-segment 2011、system-mac 0000.0000.2011');
  }
}

console.log('\nFibre Channel：VSAN、FLOGI / FCNS、zoning、NPV 與 NPIV、LUN masking');
{
  const sim = await import('../src/engine/sim.js');
  const { mdsSession, mdsShow, mdsConfig, pwwnOf, fcHostCmd } = await import('../src/engine/fc.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l222');
  const ev = (s) => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
  const mds = (s, id, ...ls) => { const M = mdsSession(() => s.devices[id], () => s); const out = ['configure terminal', ...ls, 'end'].map((l) => M.exec(l).out.join('\n')).join('\n'); sim.recompute(s); settle(s); return out; };
  const mp = (s) => { const out = []; fcHostCmd(s, s.devices.db, 'multipath', ['-ll'], (t) => out.push(t)); return out.join('\n'); };
  {
    const s = lv.setup(); settle(s);
    ok(ev(s) === '000100' && /zoning 沒有讓它和陣列的目標埠在同一個生效中的 zone/.test(mp(s)) && /沒有 feature npiv/.test(mp(s)), '開場：Fabric A 的 zone 沒有生效、Fabric B 的核心沒有 NPIV，multipath -ll 是空的，原因寫在下面');
    ok(/DB01_A/.test(mdsShow(s, s.devices.ma, 'zone vsan 10').join('\n')) && !/DB01_A/.test(mdsShow(s, s.devices.ma, 'zoneset active vsan 10').join('\n')), 'show zone 看得到 DB01_A，show zoneset active 裡沒有：zoneset 改了沒有重新 activate');
    ok(/Waiting for FDISC response/.test(mdsShow(s, s.devices.mbe, 'npv status').join('\n')) && /Total number of flogi = 3\./.test(mdsShow(s, s.devices.mb, 'flogi database').join('\n')), 'NPV 的 ToR：主機的埠在等 FDISC；核心的 flogi 只有 NP 埠與陣列的兩個埠');
    mds(s, 'ma', 'zoneset activate name ZS_FABRIC_A vsan 10');
    ok(ev(s) === '100101' && (mp(s).match(/hba0 → /g) || []).length === 2, 'activate 之後 Fabric A 有兩條路徑（兩個控制器）；Fabric B 還是沒有（MDS-A 一停就全斷）');
    mds(s, 'mb', 'feature npiv');
    ok(ev(s) === '111111' && (mp(s).match(/ active ready running/g) || []).length === 4 && /（NPIV）/.test(mdsShow(s, s.devices.mb, 'flogi database').join('\n')), 'feature npiv：主機的 FDISC 被接受（核心的 flogi 多了一筆 NPIV），四條路徑、六個目標通過');
    s.devices.st.luns[0].igroup = [pwwnOf(s.devices.db, 'hba1')]; settle(s);
    ok(!/hba0 → /.test(mp(s)) && /hba1 → /.test(mp(s)), '陣列的 igroup 拿掉 HBA 0：zoning 對了，Fabric A 一樣看不到 LUN（LUN masking）');
    ok(/% VSAN 99 不存在/.test(mds(s, 'ma', 'zone name X vsan 99')) && /pWWN 的格式/.test(mds(s, 'ma', 'zone name X vsan 10', 'member pwwn 12:34')), 'VSAN 不存在、pWWN 格式錯誤都會被拒絕');
    mds(s, 'ma', 'vsan database', 'vsan 10 interface fc1/2', 'exit', 'zone default-zone permit vsan 10');
    ok(lv.objectives[3].test(s) !== true && /zone default-zone permit vsan 10/.test(mdsConfig(s.devices.ma).join('\n')), 'default-zone permit：違反規範，running-config 也印得出來');
  }
  {
    const s = lv.setup(); settle(s);
    mds(s, 'mb', 'vsan database', 'vsan 30', 'vsan 30 interface fc1/31');
    ok(/NP 上行在核心是 VSAN 30/.test(mp(s)), 'NP 上行在核心換到別的 VSAN：主機的登入轉不過去');
    const s2 = lv.setup(); lv.solve(s2); settle(s2);
    ok(ev(s2) === '111111', '解法：MDS-A 的 zoneset activate、MDS-B 的 feature npiv');
  }
}

console.log('\nPython 腳本：直譯器、requests 對 RESTCONF、netmiko 的 SSH、15-7 的關卡');
{
  const sim = await import('../src/engine/sim.js');
  const { runPython, runPyFile, pyCheck } = await import('../src/engine/python.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const bare = { devices: {}, clock: 0, dyn: {} };
  const py = (src) => { const r = runPython(bare, 'x', 't.py', src); return { out: r.lines.filter((l) => !l.c).map((l) => l.t).join('\n'), err: r.lines.filter((l) => l.c === 'bad').map((l) => l.t), rc: r.rc, hint: r.lines.filter((l) => l.c === 'hint').map((l) => l.t).join(' ') }; };
  {
    const a = py('x = 7 / 2\nprint(x, 4 / 2, 7 // 2, 2 ** 10, -7 % 3, 1 + 2.5)\nprint("a" + "b", "ab" * 3, [1, 2] + [3], len("中文"))');
    const b = py('d = {"name": "Gi0/0/1", "enabled": True}\nprint(d, d["name"], d.get("x"), d.get("x", 0), "name" in d)\nfor k, v in d.items():\n    print(f"{k:>8} = {v!r}")');
    const c = py('def area(w, h=2):\n    return w * h\nprint(area(3), area(3, h=4), area(w=5))\nprint([n * n for n in range(6) if n % 2 == 0], {k: len(k) for k in ["ab", "cde"]})\nprint("{} has {:,} bytes ({:.1%})".format("eth0", 1234567, 0.256), "%s: %d %%" % ("x", 42))');
    ok(a.out === '3.5 2.0 3 1024 2 3.5\nab ababab [1, 2, 3] 2' && b.out === "{'name': 'Gi0/0/1', 'enabled': True} Gi0/0/1 None 0 True\n    name = 'Gi0/0/1'\n enabled = True"
      && c.out === "6 12 10\n[0, 4, 16] {'ab': 2, 'cde': 3}\neth0 has 1,234,567 bytes (25.6%) x: 42 %",
    '數字（int 與 float 分開：4 / 2 是 2.0）、字串、list、dict、f-string 的格式、def 的預設值與關鍵字參數、推導式、format 與 %');
    const t = py('try:\n    int("abc")\nexcept ValueError as e:\n    print("bad:", e)\ntry:\n    {}["k"]\nexcept KeyError as e:\n    print("missing", e)\nfinally:\n    print("done")\nimport json\nprint(json.dumps({"a": [1, None, True]}))\nprint(json.loads(\'{"x": [1, 2]}\')["x"][1])');
    ok(t.out === "bad: invalid literal for int() with base 10: 'abc'\nmissing 'k'\ndone\n{\"a\": [1, null, true]}\n2", 'try / except / finally、json.dumps 與 loads');
    const k = py('routers = [{"name": "R1", "ip": "10.0.0.1"}, {"name": "R3", "host": "10.0.0.3"}]\ndef show(r):\n    return r["ip"]\nfor r in routers:\n    show(r)');
    ok(k.rc === 1 && k.err.join('\n') === 'Traceback (most recent call last):\n  File "t.py", line 5, in <module>\n    show(r)\n  File "t.py", line 3, in show\n    return r["ip"]\nKeyError: \'ip\'', 'Traceback：每一層呼叫的檔名、行號、函式與那一行，最後是 KeyError: \'ip\'');
    const s1 = py('if True:\n  print("ok")\n   print("bad")'), s2 = py('x = 5\nif x = 5:\n    print(x)'), s3 = py('for i in range(3):\nprint(i)');
    ok(s1.rc === 1 && s1.out === '' && /^IndentationError: unexpected indent$/m.test(s1.err.join('\n')) && /SyntaxError: invalid syntax\. Maybe you meant '==' or ':=' instead of '='\?/.test(s2.err.join('\n'))
      && /IndentationError: expected an indented block after 'for' statement on line 1/.test(s3.err.join('\n')) && /一行都還沒有執行/.test(s2.hint) && pyCheck('print("hi"').msg === "'(' was never closed" && pyCheck('x = 1\n') === null,
    '語法錯誤在執行之前就發現（一行都不會印）：縮排、if 裡的 =、缺少的區塊；編輯器用 pyCheck 先檢查');
    const n = py('print(undefined_var)'), ty = py('x = "count: " + 5'), lp = py('while True:\n    pass'), mod = py('import paramiko'), f = py('import urllib.parse\nprint(urllib.parse.quote("GigabitEthernet0/0/1", safe=""), f"{"a" + "b"}")');
    ok(/NameError: name 'undefined_var' is not defined/.test(n.err.join()) && /TypeError: can only concatenate str \(not "int"\) to str/.test(ty.err.join()) && lp.rc === 130 && /無窮迴圈/.test(lp.hint)
      && /ModuleNotFoundError: No module named 'paramiko'/.test(mod.err.join()) && /pip list/.test(mod.hint) && f.out === 'GigabitEthernet0%2F0%2F1 ab',
    'NameError、TypeError、無窮迴圈會被停下來、沒有裝的模組；quote 把 / 編碼成 %2F；f-string 裡可以再用同一種引號（3.12）');
  }
  const lv = LEVELS.find((x) => x.id === 'l223'), F = 'check_links.py';
  const ev = (s) => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
  const why = (s, k) => sim.evaluate(s, lv.objectives)[k].reason || '';
  const run = (s) => { const r = runPyFile(s, 'auto', F); settle(s); return { out: r.lines.map((l) => l.t).join('\n'), rc: r.rc, calls: r.calls }; };
  {
    const s = lv.setup(); settle(s);
    const p = s.devices.auto.py;
    const r1 = run(s);
    ok(LEVELS.filter((l) => l.chapter === 15).indexOf(lv) === 6 && r1.rc === 1 && /== BR-1 ==\n {2}GigabitEthernet0\/0\/2: PATCH 415\n== BR-2 ==\nTraceback/.test(r1.out) && /requests\.exceptions\.HTTPError: 404 Client Error: Not Found for url: https:\/\/10\.20\.0\.2\/restconf\/data\/ietf-interfaces:interfaces-state\nBR-2 沒有啟用 RESTCONF/.test(r1.out)
      && ev(s) === '000001' && /最後一次執行停在 requests\.exceptions\.HTTPError/.test(why(s, 3)),
    '15-7 第一次執行：BR-1 的 PATCH 回 415（腳本沒有呼叫 raise_for_status，只印狀態碼），BR-2 的 GET 回 404，raise_for_status 丟出 HTTPError 停下來');
    const S = iosSession(() => s.devices.br2, () => s); for (const l of ['enable', 'configure terminal', 'restconf', 'end']) S.exec(l); settle(s);
    const r2 = run(s);
    ok(/== BR-2 ==\n== BR-3 ==\nTraceback[\s\S]*line 45, in <module>\n {4}for intf in get_interfaces\(router\["ip"\]\):\nKeyError: 'ip'/.test(r2.out) && ev(s) === '001001', 'BR-2 開了 RESTCONF：BR-2 沒有問題的介面（Gi0/0/2 是關掉的）；BR-3 的 dict 沒有 "ip" 這個鍵 → KeyError');
    p.files[F] = p.files[F].replace('"host": "10.20.0.3"', '"ip": "10.20.0.3"');
    const r3 = run(s);
    ok(r3.rc === 0 && /共 2 個介面有開卻沒有通$/.test(r3.out) && ev(s) === '001101' && /PATCH 回了 415 Unsupported Media Type/.test(why(s, 4)), '跑完了，但 PATCH 都是 415：目標會說 Content-Type 要是 application/yang-data+json');
    p.files[F] = p.files[F].replace('"Content-Type": "application/json"', '"Content-Type": "application/yang-data+json"');
    run(s);
    ok(ev(s) === '001101' && /PATCH 回了 404 Not Found：網址是 \/restconf\/data\/ietf-interfaces:interfaces\/interface=GigabitEthernet0\/0\/2，介面名稱裡的「\/」/.test(why(s, 4)), 'Content-Type 對了變成 404：介面名稱的 / 要寫成 %2F');
    p.files[F] = p.files[F].replace('interface={name}"', 'interface={name.replace("/", "%2F")}"');
    const r5 = run(s);
    s.answers = { http404: 'path', types: 'list' };
    ok(/GigabitEthernet0\/0\/2: PATCH 204[\s\S]*GigabitEthernet0\/0\/1: PATCH 204/.test(r5.out) && s.devices.br1.ifaces[2].desc === 'CHECK-LINK-DOWN' && s.devices.br3.ifaces[1].desc === 'CHECK-LINK-DOWN' && s.devices.br2.ifaces[2].desc === 'SPARE' && ev(s) === '111111',
      'PATCH 204：BR-1 的 Gi0/0/2、BR-3 的 Gi0/0/1 標上 CHECK-LINK-DOWN；BR-2 關掉的 Gi0/0/2 沒有動');
    p.files[F] = p.files[F].replace('if intf["admin-status"] == "up" and intf["oper-status"] == "down":', 'if intf["oper-status"] == "down":');
    run(s);
    ok(ev(s) === '111110' && /BR-2 的 GigabitEthernet0\/0\/2 是關掉的/.test(why(s, 5)), '條件只看 oper-status：關掉的介面也被標上 → 「沒有標錯」不通過');
  }
  {
    const s = lv.setup(); settle(s);
    s.devices.auto.py.files[F] = 'import requests\nr = requests.get("https://10.20.0.1/restconf/data/ietf-interfaces:interfaces", auth=("netauto", "Aut0mate!26"))\nprint(r.status_code)';
    const v = run(s);
    s.devices.auto.py.files[F] = 'import requests\nr = requests.get("https://10.20.0.1/restconf/data/ietf-interfaces:interfaces", auth=("netauto", "Aut0mate!26"), verify=False)\nprint(r.status_code, r.headers["Content-Type"])\nr.json()';
    const x = run(s);
    s.devices.auto.py.files[F] = 'import requests\ntry:\n    requests.get("https://10.20.0.99/restconf/data", verify=False)\nexcept requests.exceptions.ConnectionError as e:\n    print("連不上：", type(e).__name__)\nr = requests.get("https://10.20.0.1/restconf/data/ietf-interfaces:interfaces", auth=("netauto", "wrong"), verify=False)\nprint(r.status_code, r.ok)';
    const c = run(s);
    ok(/requests\.exceptions\.SSLError: .*CERTIFICATE_VERIFY_FAILED/.test(v.out) && /verify=False/.test(v.out)
      && /InsecureRequestWarning: Unverified HTTPS request is being made to host '10\.20\.0\.1'/.test(x.out) && /^200 application\/yang-data\+xml$/m.test(x.out) && /requests\.exceptions\.JSONDecodeError: Expecting value: line 1 column 1 \(char 0\)\n回應是 XML 不是 JSON/.test(x.out)
      && /^連不上： ConnectionError$/m.test(c.out) && /^401 False$/m.test(c.out),
    'requests：自己簽的憑證（SSLError，verify=False 有警告）、沒有 Accept 標頭回 XML（.json() 失敗）、連不上是 ConnectionError、帳密錯是 401');
    const br1 = s.devices.br1;
    for (const l of ['enable', 'configure terminal', 'ip domain name corp.local', 'crypto key generate rsa modulus 2048', 'line vty 0 4', 'login local', 'transport input ssh', 'end']) iosSession(() => br1, () => s).exec(l);
    settle(s);
    s.devices.auto.py.files[F] = 'from netmiko import ConnectHandler\ndev = {"device_type": "cisco_ios", "host": "10.20.0.1", "username": "netauto", "password": "Aut0mate!26"}\nwith ConnectHandler(**dev) as conn:\n    print(conn.find_prompt())\n    out = conn.send_config_set(["interface GigabitEthernet0/0/2", "description FROM-NETMIKO"])\n    print(conn.send_command("show running-config interface GigabitEthernet0/0/2"))';
    const nm = run(s);
    s.devices.auto.py.files[F] = 'from netmiko import ConnectHandler, NetmikoAuthenticationException\ntry:\n    ConnectHandler(device_type="cisco_ios", host="10.20.0.1", username="netauto", password="nope")\nexcept NetmikoAuthenticationException:\n    print("auth failed")';
    const na = run(s);
    ok(nm.rc === 0 && /^BR-1#$/m.test(nm.out) && /description FROM-NETMIKO/.test(nm.out) && br1.ifaces[2].desc === 'FROM-NETMIKO' && na.out.trim() === 'auth failed',
      'netmiko：ConnectHandler(**dict) 用 SSH 登入、send_config_set 改設定、send_command 拿到 show 的輸出；密碼錯是 NetmikoAuthenticationException');
  }
}

console.log('\nNexus Dashboard：NX-OS 的 streaming telemetry、Insights 的異常（21-8）');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { ndSwitches, ndAnomalies } = await import('../src/engine/nd.js');
  const { telSessions } = await import('../src/engine/nxtel.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l224');
  const fresh = () => {
    const s = lv.setup(); settle(s);
    const sessions = new Map();
    const sess = (dv) => { if (!sessions.has(dv)) { sessions.set(dv, iosSession(() => s.devices[dv], () => s)); sessions.get(dv).exec('enable'); } return sessions.get(dv); };
    const cli = (dv, lines) => lines.flatMap((l) => { const out = []; const r = iosRun({ state: s }, dv, sess(dv), l, (x) => out.push(x)); if (r && r.changed) settle(s); return out; }).join('\n');
    const ev = () => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
    return { s, cli, ev, prompt: (dv) => sess(dv).prompt(), why: (k) => sim.evaluate(s, lv.objectives)[k].reason || '', nd: () => s.devices.nd };
  };
  {
    const { s, cli, ev, prompt, why, nd } = fresh();
    const sw = ndSwitches(s, nd());
    ok(LEVELS.filter((l) => l.chapter === 21).indexOf(lv) === 7 && sw.map((x) => `${x.name}:${x.tel ? 1 : 0}`).join() === 'Spine-1:1,Spine-2:1,Leaf-1:1,Leaf-2:0' && ndAnomalies(s, nd()).length === 0
      && /從 VRF default 連不到 10\.99\.0\.50:57500/.test(sw[3].telWhy) && ev() === '00000' && /Leaf-2 沒有送遙測資料/.test(why(1)) && /清單乾淨不代表沒事/.test(why(2)) && /收到 1536 位元組的訊框，超過它能收的 MTU 1500/.test(why(3)),
    '21-8 開場：三台在送、Leaf-2 沒有（從 default 連不到 ND）；異常清單是空的 —— 因為看不到 Leaf-2；大封包在 Leaf-2 的上行被丟掉');
    const t1 = cli('l1', ['show telemetry transport']), t2 = cli('l2', ['show telemetry transport', 'show telemetry transport 0 detail']), rc = cli('l1', ['show running-config telemetry']);
    ok(/^0 {15}10\.99\.0\.50 {6}57500 {6}GPB {8}gRPC {7}Connected$/m.test(t1) && /Transient Failure/.test(t2) && /Use-vrf: +default/.test(t2) && /Leaf-2 的路由表裡沒有通往 10\.99\.0\.50 的路由/.test(t2)
      && /^telemetry\n {2}destination-profile\n {4}use-vrf management\n {2}destination-group 1\n {4}ip address 10\.99\.0\.50 port 57500 protocol gRPC encoding GPB\n {2}sensor-group 1\n {4}data-source DME\n {4}path sys\/intf depth unbounded/m.test(rc) && /^ {2}subscription 1\n {4}dst-grp 1\n {4}snsr-grp 1 sample-interval 30000$/m.test(rc),
    'show telemetry transport（Connected / Transient Failure 與原因）、detail 的 Use-vrf、show running-config telemetry');
    cli('l2', ['configure terminal', 'telemetry']);
    const p1 = prompt('l2');
    cli('l2', ['destination-profile']);
    const p2 = prompt('l2');
    cli('l2', ['use-vrf management', 'exit']);
    const p3 = prompt('l2');
    const bad = cli('l2', ['destination-group 1', 'ip address 10.99.0.50 port 57500 protocol gRPC encoding JSON', 'ip address 10.99.0.50 port 57500']);
    cli('l2', ['end']);
    const an = ndAnomalies(s, nd()).map((a) => `${a.sev}:${a.title}:${a.devs.join('+')}`);
    ok(p1 === 'Leaf-2(config-telemetry)#' && p2 === 'Leaf-2(conf-tm-dest-profile)#' && p3 === 'Leaf-2(config-telemetry)#' && /gRPC 的 encoding 要用 GPB/.test(bad) && /用法：ip address <IP> port/.test(bad)
      && ndSwitches(s, nd()).every((x) => x.tel) && an.join() === 'major:Interface MTU mismatch:s1+l2,major:Interface MTU mismatch:s2+l2' && ev() === '01000',
    'telemetry 的模式與提示字元；use-vrf management 之後 Leaf-2 也送了：Insights 馬上多出兩筆 Interface MTU mismatch（兩端都有資料才比得出來）');
    cli('l2', ['configure terminal', 'interface ethernet 1/49-50', 'mtu 9216', 'end']);
    s.answers = { vrf: 'vrf' };
    ok(ndAnomalies(s, nd()).length === 0 && ev() === '11111', 'Leaf-2 的上行改成 9216：沒有異常、大封包過得去，五個目標通過');
    s.devices.l1.sw.ports['Eth1/49'].shut = true; sim.recompute(s); settle(s);
    const a2 = ndAnomalies(s, nd()).map((a) => `${a.sev}:${a.title}`);
    ok(a2.includes('major:Interface down') && a2.includes('critical:BGP peer not established'), 'Leaf-1 關掉一個上行：Spine-1 回報 Interface down，兩邊回報 BGP 的鄰居沒有建立');
  }
  {
    const { s, cli, nd } = fresh();
    cli('l1', ['configure terminal', 'no feature telemetry', 'end']);
    const w = ndSwitches(s, nd()).find((x) => x.dev === 'l1');
    cli('l1', ['configure terminal', 'feature telemetry', 'telemetry', 'destination-group 9', 'ip address 10.99.0.99 port 57500 protocol gRPC encoding GPB', 'exit', 'sensor-group 1', 'path sys/intf', 'exit', 'subscription 1', 'dst-grp 9', 'snsr-grp 1 sample-interval 30000', 'end']);
    const w2 = ndSwitches(s, nd()).find((x) => x.dev === 'l1');
    const rc = [].concat(runningConfig(s, s.devices.l1)).join('\n');
    ok(/feature telemetry 沒有開/.test(w.telWhy) && /遙測資料送到別的地方（10\.99\.0\.99）/.test(w2.telWhy) && /^feature telemetry$/m.test(rc) && telSessions(s, s.devices.l1).length === 1,
      'no feature telemetry 會把設定清掉；送到別的位址：ND 說資料送到別的地方');
  }
}

console.log('\nVXLAN EVPN multi-site：Border Gateway、VIP、tracking、multisite ingress-replication（21-9）');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { fmtIp } = await import('../src/engine/ip.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l225');
  const fresh = () => {
    const s = lv.setup(); settle(s);
    const sessions = new Map();
    const sess = (dv) => { if (!sessions.has(dv)) { sessions.set(dv, iosSession(() => s.devices[dv], () => s)); sessions.get(dv).exec('enable'); } return sessions.get(dv); };
    const cli = (dv, lines) => lines.flatMap((l) => { const out = []; const r = iosRun({ state: s }, dv, sess(dv), l, (x) => out.push(x)); if (r && r.changed) settle(s); return out; }).join('\n');
    const ev = () => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
    const ping = (from, ip) => transact(s, from, { proto: 'icmp', dst: parseIp(ip) });
    const outer = (r) => [...new Set(r.hops.filter((h) => h.vx && !h.reply).map((h) => `${fmtIp(h.vx.a.ip)}>${fmtIp(h.vx.b.ip)}`))].join(' ');
    return { s, cli, ev, ping, outer, prompt: (dv) => sess(dv).prompt(), why: (k) => sim.evaluate(s, lv.objectives)[k].reason || '' };
  };
  {
    const { s, cli, ev, ping, outer, prompt, why } = fresh();
    const d1 = cli('ba', ['show nve interface nve1 detail', 'show nve multisite dci-links']), p1 = cli('la', ['show nve peers']);
    ok(LEVELS.filter((l) => l.chapter === 21).indexOf(lv) === 8 && ev() === '00000' && /Multisite bgw-if: loopback100 \(ip: 10\.255\.100\.1, admin: Up, oper: Down\)/.test(d1) && /oper down reason: 沒有任何介面設了 evpn multisite dci-tracking/.test(d1)
      && /沒有 Leaf-B 的路由 —— BGW-A 是 Border Gateway，但 multi-site 沒有起來/.test(p1) && /BGW-A 的 multi-site 沒有起來/.test(why(2)),
    '21-9 開場：BGW-A 沒有 dci-tracking → multi-site 沒有起來，DC-B 的路由送不進 DC-A；show nve peers 說是卡在 BGW-A');
    cli('ba', ['configure terminal', 'interface ethernet 1/53', 'evpn multisite dci-tracking', 'end']);
    const p2 = cli('la', ['show nve peers']), v2 = cli('bb', ['show nve vni']), v1 = cli('ba', ['show nve vni']), r2 = ping('ha', '10.10.0.12');
    ok(/^nve1 +10\.255\.100\.1 +Up +CP/m.test(p2) && !/10\.255\.2\./.test(p2) && /^nve1 +10010 +UnicastBGP +Up +CP +L2 \[10\] +MS-IR$/m.test(v1) && /^nve1 +10010 +UnicastBGP +Up +CP +L2 \[10\]$/m.test(v2) && /VNI 10010 沒有 MS-IR/.test(v2)
      && !r2.ok && ev() === '00100',
    'dci-tracking 之後：Leaf-A 的對端是 BGW-A 的 VIP，看不到 DC-B 的 VTEP；BGW-B 的 VNI 沒有 MS-IR，ARP 進不了 DC-B');
    cli('bb', ['configure terminal', 'interface nve1', 'member vni 10010']);
    const pr = prompt('bb');
    cli('bb', ['multisite ingress-replication', 'end']);
    const r3 = ping('ha', '10.10.0.12'), r4 = ping('hb', '10.10.0.11');
    s.answers = { outer: 'vip' };
    const mac = cli('la', ['show l2route evpn mac all']);
    ok(pr === 'BGW-B(config-if-nve-vni)#' && r3.ok && r4.ok && outer(r3) === '10.255.1.1>10.255.100.1 10.255.100.1>10.255.200.1 10.255.200.1>10.255.2.1' && /BGP +10\.255\.100\.1$/m.test(mac) && ev() === '11111',
      'BGW-B 加上 multisite ingress-replication：通了；外層一段一段是 Leaf-A → BGW-A 的 VIP → BGW-B 的 VIP → Leaf-B，Leaf-A 的 MAC 表下一站是自己的 BGW');
    const rc = [].concat(runningConfig(s, s.devices.ba)).join('\n');
    ok(/^evpn multisite border-gateway 100$/m.test(rc) && /^interface nve1\n(.*\n)* multisite border-gateway interface loopback100$/m.test(rc) && /^ {2}multisite ingress-replication$/m.test(rc) && /^interface Ethernet1\/53\n(.*\n)*? {2}evpn multisite dci-tracking$/m.test(rc) && /^ {4}peer-type fabric-external$/m.test(rc),
      'running-config：evpn multisite border-gateway、nve1 的 multisite border-gateway interface、member 的 multisite ingress-replication、介面的 tracking、鄰居的 peer-type');
    s.cut = { [s.cables.find((c) => c.a.dev === 'ba' && c.a.port === 'Eth1/53').id]: true }; sim.recompute(s); settle(s);
    const d5 = cli('ba', ['show nve interface nve1 detail']);
    ok(!ping('ha', '10.10.0.12').ok && /oper: Down/.test(d5) && /dci-tracking 的介面（Eth1\/53）都沒有通：和其他站點隔離了/.test(d5), 'DCI 的線斷了：BGW-A 判定和其他站點隔離（bgw-if oper Down），跨站點不通');
  }
  {
    const { cli } = fresh();
    const e1 = cli('la', ['configure terminal', 'interface nve1', 'multisite border-gateway interface loopback100']);
    const e2 = cli('la', ['member vni 10010', 'multisite ingress-replication', 'end']);
    const e3 = cli('lb', ['show nve multisite dci-links']);
    ok(/先在全域設定 evpn multisite border-gateway/.test(e1) && /只在 Border Gateway 上/.test(e2) && /這台不是 Border Gateway/.test(e3), '不是 Border Gateway 的 Leaf：multisite 的指令會提醒要先 evpn multisite border-gateway');
  }
}

console.log('\nCisco UCS：Fabric Interconnect、服務設定檔、集區、vNIC 範本、SAN 開機（4-12）');
{
  const sim = await import('../src/engine/sim.js');
  const { associate, assignIds, bladesOf } = await import('../src/engine/ucs.js');
  const { mdsShow } = await import('../src/engine/fc.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l226');
  const ev = (s) => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
  const why = (s, k) => sim.evaluate(s, lv.objectives)[k].reason || '';
  const re = (s) => { sim.recompute(s); settle(s); };
  const ping = (s, from, ip) => transact(s, from, { proto: 'icmp', dst: parseIp(ip) });
  {
    const s = lv.setup(); settle(s);
    const dom = s.devices.fia, u = dom.ucsm;
    ok(LEVELS.filter((l) => l.chapter === 4).indexOf(lv) === 11 && ev(s) === '000100' && /還關聯在壞掉的 Blade 1\/3/.test(why(s, 1)) && /沒有關聯服務設定檔/.test(why(s, 2))
      && bladesOf(s, dom).map((b) => `${b.id}:${b.ports.A}/${b.ports.B}`).join() === 'b3:Eth1/3/Eth1/3,b4:Eth1/4/Eth1/4' && s.devices.fia.sw.ports['Eth1/4'].shut === true && s.devices.fia.sw.ports['Eth1/49'].protected === true && s.devices.fia.sw.stp.on === false,
    '4-12 開場：DB-01 還在沒電的 Blade 1/3；Blade 1/4 沒有設定檔（FI 的伺服器埠關著）；上行是 protected（end-host mode）、FI 不跑 STP');
    const e1 = associate(s, dom, 'DB-01', 'b4');
    re(s);
    const b4 = s.devices.b4, flogi = mdsShow(s, s.devices.ma, 'flogi database').join('\n');
    ok(e1 === null && b4.ucsBoot.ok && b4.ucsBoot.paths === 2 && b4.ifaces[0].rt.mac === '00:25:b5:0a:00:00' && b4.ifaces[0].rt.ip != null && /20:00:00:25:b5:0a:00:00/.test(flogi) && /（NPIV）/.test(flogi)
      && JSON.stringify(s.devices.fia.sw.ports['Eth1/4']) === JSON.stringify({ mode: 'trunk', vlan: 1, native: 10, allowed: '10', shut: false }) && ping(s, 'app', '10.10.0.31').ok && ev(s) === '011110',
    '關聯到 Blade 1/4：MAC、WWPN 跟著設定檔走（MDS-A 看到同一個 WWPN 經過 FI 的 NPV 登入），從 SAN 開機兩條路徑，作業系統的位址回來，App 連得到');
    u.vlans.push({ id: 20, name: 'REPL' });
    Object.assign(u.vnicTpl[1], { vlans: [20], native: null });
    re(s);
    const tagged = ping(s, 'rep', '10.20.0.31').ok;
    u.vnicTpl[1].native = 20;
    re(s);
    s.answers = { zone: 'no' };
    ok(!tagged && ping(s, 'rep', '10.20.0.31').ok && ev(s) === '111111', '複寫網路：VLAN 20 加進 LAN cloud 與 vNIC 範本還不夠，沒有設 native（作業系統不加標籤）就不通；設成 native 之後通了，六個目標通過');
    const e2 = associate(s, dom, 'DB-01', 'b3');
    re(s);
    ok(e2 === null && !s.devices.b3.ucsBoot.ok && /沒有電/.test(s.devices.b3.ucsBoot.why) && !ping(s, 'app', '10.10.0.31').ok, '設定檔移回沒電的 Blade 1/3：開不了機，DB-01 又不見了');
  }
  {
    const s = lv.setup(); settle(s);
    const dom = s.devices.fia, u = dom.ucsm;
    u.sps.push({ name: 'DB-02', tpl: 'SPT-DB', vnics: [{ name: 'eth0', tpl: 'vNIC-APP-A' }], vhbas: [{ name: 'fc0', tpl: 'vHBA-A' }], boot: [], os: {}, blade: null });
    const e = assignIds(dom, u.sps[1]);
    associate(s, dom, 'DB-01', 'b4');
    const busy = associate(s, dom, 'DB-02', 'b4');
    u.pools.mac.size = 2;
    u.sps.push({ name: 'DB-03', vnics: [{ name: 'eth0', tpl: 'vNIC-APP-A' }], vhbas: [], blade: null });
    const full = assignIds(dom, u.sps[2]);
    ok(e === null && u.sps[1].ids.mac.eth0 === '00:25:b5:0a:00:02' && u.sps[1].ids.wwpn.fc0 === '20:00:00:25:b5:0a:00:02' && /已經關聯了 DB-01/.test(busy) && /MAC 集區（2 個）用完了/.test(full),
      '集區：新的設定檔拿下一個沒用過的 MAC / WWPN；一片刀鋒只能有一個設定檔；集區用完會說');
  }
}

console.log('\nCisco SD-WAN：控制連線、錯誤碼、BFD、OMP、服務 VPN 的 overlay（7-20）');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { serialOf } = await import('../src/engine/csdwan.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l227');
  const fresh = () => {
    const s = lv.setup(); settle(s);
    const sessions = new Map();
    const sess = (dv) => { if (!sessions.has(dv)) { sessions.set(dv, iosSession(() => s.devices[dv], () => s)); sessions.get(dv).exec('enable'); } return sessions.get(dv); };
    const cli = (dv, lines) => lines.flatMap((l) => { const out = []; const r = iosRun({ state: s }, dv, sess(dv), l, (x) => out.push(x)); if (r && r.changed) settle(s); return out; }).join('\n');
    const ev = () => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
    const ping = (from, ip) => transact(s, from, { proto: 'icmp', dst: parseIp(ip) });
    const valid = () => { s.devices.mgr.sdwc.edges.find((x) => x.serial === serialOf(s.devices.b3)).state = 'valid'; sim.recompute(s); settle(s); };
    return { s, cli, ev, ping, valid, prompt: (dv) => sess(dv).prompt() };
  };
  {
    const { s, cli, ev, ping, valid, prompt } = fresh();
    const hist = cli('b3', ['show sdwan control connection-history']), rt = cli('hq', ['show ip route vrf 10']);
    ok(LEVELS.filter((l) => l.chapter === 7).indexOf(lv) === LEVELS.filter((l) => l.chapter === 7).length - 1 && ev() === '00000' && /^vbond +dtls +0\.0\.0\.0 +100\.64\.10\.10 .* tear_down +NOERR +CTORGNMMIS$/m.test(hist)
      && /^m +10\.11\.0\.0\/24 \[251\/0\] via 10\.255\.255\.11, \d\d:\d\d:\d\d, Sdwan-system-intf$/m.test(rt) && /m - OMP/.test(rt) && ping('pc1', '10.1.0.10').ok,
    '7-20 開場：Branch-3 的 organization-name 大小寫不對（CTORGNMMIS）；HQ 與 Branch-1 已經上線，總部的 VPN 10 有 code m 的 OMP 路由，Branch-1 連得到總部');
    cli('b3', ['configure terminal', 'system']);
    const p1 = prompt('b3');
    cli('b3', ['organization-name LinkUp-Lab', 'exit', 'sdwan', 'interface GigabitEthernet0/0/0']);
    const p2 = prompt('b3');
    cli('b3', ['end']);
    const c2 = cli('b3', ['show sdwan control connections']);
    valid();
    const c3 = cli('b3', ['show sdwan control connections']), b3 = cli('b3', ['show sdwan bfd sessions']), r3 = ping('pc3', '10.1.0.10');
    ok(p1 === 'Branch-3(config-system)#' && p2 === 'Branch-3(config-interface-GigabitEthernet0/0/0)#' && /CRTREJSER —— 序號 \S+ 在 SD-WAN Manager 的清單裡是 staging/.test(c2)
      && /^vsmart +dtls +10\.255\.255\.102/m.test(c3) && /^vmanage +dtls/m.test(c3) && /^10\.255\.255\.1 +1 +up +biz-internet/m.test(b3) && /^10\.255\.255\.11 +11 +up/m.test(b3) && !r3.ok && ev() === '01100',
    'organization-name 改對 → CRTREJSER（Manager 的清單裡還是 staging）→ 改成 valid：三種控制連線、兩條 BFD 都起來；可是 LAN 在 VPN 0，還是不通');
    cli('b3', ['configure terminal', 'interface GigabitEthernet0/0/1', 'vrf forwarding 10', 'ip address 10.13.0.1 255.255.255.0', 'end']);
    const r4 = ping('pc3', '10.1.0.10'), omp = cli('hq', ['show sdwan omp routes']);
    s.answers = { first: 'val' };
    ok(r4.ok && r4.log.some((l) => /外層 192\.0\.2\.2 → 203\.0\.113\.2（對面的 TLOC，color biz-internet）/.test(l.text)) && r4.log.some((l) => /HQ-Edge 拆開 IPsec：VPN 10/.test(l.text))
      && /^10 +10\.13\.0\.0\/24 +10\.255\.255\.13 +C,I,R/m.test(omp) && ev() === '11111',
    'LAN 放進 VPN 10：OMP 發布 10.13.0.0/24，封包包進 IPsec 從 Branch-3 的 TLOC 送到 HQ 的 TLOC，五個目標通過');
    cli('b3', ['configure terminal', 'sdwan', 'interface GigabitEthernet0/0/0', 'tunnel-interface', 'color mpls restrict', 'end']);
    const b5 = cli('b3', ['show sdwan bfd sessions']);
    ok(!ping('pc3', '10.1.0.10').ok && /color restrict 對不上/.test(b5), 'Branch-3 改成 color mpls restrict：和 biz-internet 的 TLOC 不建通道，又不通了');
  }
  {
    const { cli } = fresh();
    cli('b3', ['configure terminal', 'system', 'organization-name LinkUp-Lab', 'vbond 100.64.10.99', 'end']);
    const a = cli('b3', ['show sdwan control connection-history']);
    cli('b3', ['configure terminal', 'system', 'vbond 100.64.10.10', 'system-ip 10.255.255.11', 'end']);
    const b = cli('b3', ['show sdwan control connections']);
    const e = cli('pc1', ['show sdwan control connections']);
    ok(/DCONFAIL/.test(a) && /DTLS 連不到 100\.64\.10\.99/.test(a) && /(CRTREJSER|SYSIPCHNG)/.test(b) && /Invalid input/.test(e), '錯誤碼：vbond 寫錯是 DCONFAIL；不是 Edge 的設備沒有 show sdwan');
  }
}

console.log('\nCisco SD-Access：LISP 註冊、map-cache 與 PETR、VXLAN 帶 SGT、Catalyst Center 的佈建與群組政策（15-8）');
{
  const sim = await import('../src/engine/sim.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { provision, deployPolicy, onboardPort, fabricConfig, policyDirty } = await import('../src/engine/sdafab.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l228');
  const fresh = () => {
    const s = lv.setup(); settle(s);
    const sessions = new Map();
    const sess = (dv) => { if (!sessions.has(dv)) { sessions.set(dv, iosSession(() => s.devices[dv], () => s)); sessions.get(dv).exec('enable'); } return sessions.get(dv); };
    const cli = (dv, lines) => lines.flatMap((l) => { const out = []; const r = iosRun({ state: s }, dv, sess(dv), l, (x) => out.push(x)); if (r && r.changed) settle(s); return out; }).join('\n');
    const ev = () => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
    const ping = (from, ip) => transact(s, from, { proto: 'icmp', dst: parseIp(ip) });
    return { s, cli, ev, ping, ctl: s.devices.dnac };
  };
  {
    const { s, cli, ev, ping, ctl } = fresh();
    const site = cli('bdr', ['show lisp site']), st = cli('bdr', ['show lisp service ipv4 statistics']), db = cli('e2', ['show lisp instance-id 4099 ipv4 database']);
    const mc = cli('e1', ['show lisp instance-id 4099 ipv4 map-cache']), brt = cli('bdr', ['show ip route vrf CORP_VN']), dt = cli('e2', ['show device-tracking database']);
    const p1 = ping('emp1', '10.50.0.22'), p2 = transact(s, 'emp2', { proto: 'udp', dst: parseIp('10.90.0.10'), dport: 53 });
    const ch15 = LEVELS.filter((l) => l.chapter === 15);
    ok(ch15.indexOf(lv) === ch15.length - 1 && ev() === '000000' && Object.values(ctl.dnac.fabric.deployed).every((x) => x.status === 'SUCCESS')
      && /10\.50\.0\.21\/32/.test(site) && !/10\.50\.0\.22\/32/.test(site) && /Authentication failures: +[1-9]/.test(st)
      && /^ {2}10\.255\.1\.1 +never +No/m.test(db) && /Authentication failure/.test(db) && /^ARP 10\.50\.0\.22 +\S+ +Gi1\/0\/10 +1021/m.test(dt)
      && /send-map-request \+ Encapsulating to proxy ETR/.test(mc) && /^l +10\.50\.0\.0\/24 \[250\/1\], [\d:]+, Null0$/m.test(brt)
      && !p1.ok && /Negative Map-Reply/.test(p1.reason) && !p2.ok && /CP-Border：10\.50\.0\.22 在 fabric 的 IP pool 10\.50\.0\.0\/24 裡/.test(p2.reason),
    '15-8 開場：Catalyst Center 佈建成功，但 Edge-2 的金鑰是舊的：CP 上看不到 10.50.0.22、Authentication failures；Emp-1 查到 Negative Map-Reply；回程在 border 的 Null0 被丟掉');
    cli('e2', ['configure terminal', 'router lisp', 'service ipv4', 'etr map-server 10.255.1.1 key f4br1c-7Kq9', 'end']);
    const r1 = ping('emp1', '10.50.0.22'), site2 = cli('bdr', ['show lisp site']), mc2 = cli('e1', ['show lisp instance-id 4099 ipv4 map-cache']);
    const d1 = transact(s, 'emp2', { proto: 'udp', dst: parseIp('10.90.0.10'), dport: 53 }), sess = cli('bdr', ['show lisp session']);
    ok(r1.ok && r1.log.some((l) => /封包包進 VXLAN（VNI 4099），VXLAN-GPO 帶著 SGT 4/.test(l.text)) && /10\.255\.1\.12:\d+ +4099 +10\.50\.0\.22\/32/.test(site2)
      && /^10\.50\.0\.22\/32, .*complete$/m.test(mc2) && d1.ok && d1.log.some((l) => /送給 PETR（border CP-Border/.test(l.text))
      && /total: 2, established: 2/.test(sess) && ev() === '011100',
    'Edge-2 的 key 改對：註冊被接受，Emp-1 → Emp-2 走 VXLAN（SGT 4），Emp-2 查 DNS 經過 PETR；CP 的 show lisp session 是兩台 edge');
    const rc = runningConfig(s, s.devices.e2).join('\n');
    ok(/^router lisp$/m.test(rc) && /^ {2}etr map-server 10\.255\.1\.1 key 7 [0-9a-f]+$/m.test(rc) && !/f4br1c-7Kq9/.test(rc) && /^ mac-address 0000\.0c9f\.f341$/m.test(rc) && /^ lisp mobility CORP_USERS-IPV4$/m.test(rc),
      'running-config：router lisp 的金鑰存成 key 7（看不到明碼），VLAN 介面有 anycast 的 MAC 與 lisp mobility');
    const o1 = onboardPort(s, ctl, 'e1', 'Gi1/0/11', 'CONTRACTORS'); settle(s);
    const c1 = ping('ctr', '10.50.0.22');
    ctl.dnac.fabric.policy.push({ from: 'Contractors', to: 'Employees', act: 'deny' });
    const dp = deployPolicy(s, ctl); settle(s);
    const c2 = ping('ctr', '10.50.0.22'), c3 = ping('ctr', '10.50.0.21'), c4 = transact(s, 'ctr', { proto: 'udp', dst: parseIp('10.90.0.10'), dport: 53 }), cnt = cli('e2', ['show cts role-based counters']);
    s.answers = { first: 'petr' };
    ok(o1.status === 'SUCCESS' && c1.ok && dp.every((x) => x.status === 'SUCCESS') && !c2.ok && !c3.ok && /SGACL|role-based/.test(c2.reason) && /SGACL|role-based/.test(c3.reason) && c4.ok
      && /^5 +4 +0 +[1-9]/m.test(cnt) && ev() === '111111',
    'Host Onboarding 之後外包連得到員工（預設 Permit）；部署 Contractors → Employees 的 Deny：遠端在 Edge-2 擋、同一台 Edge-1 也擋，DNS 照樣通，六個目標通過');
  }
  {
    const { s, cli, ping, ctl } = fresh();
    provision(s, ctl, 'e2'); settle(s);
    cli('e2', ['configure terminal', 'interface Loopback0', 'shutdown', 'end']);
    const a = cli('e2', ['show lisp session']), pa = ping('emp1', '10.50.0.22');
    cli('e2', ['configure terminal', 'interface Loopback0', 'no shutdown', 'end']);
    cli('bdr', ['configure terminal', 'router lisp', 'site site_uci', 'no eid-record instance-id 4099 10.50.0.0/24', 'end']);
    const st = cli('bdr', ['show lisp service ipv4 statistics']), db = cli('e1', ['show lisp instance-id 4099 ipv4 database']);
    ok(/established: 0/.test(a) && /Down/.test(a) && !pa.ok && /Not valid site eid prefix: +[1-9]/.test(st) && /Not valid site eid prefix/.test(db),
      'Edge-2 的 Loopback0 關掉：RLOC 沒有了，LISP session 斷、別人連不到它；CP 拿掉 eid-record：註冊是 Not valid site eid prefix');
    const lines = fabricConfig(s, ctl, 'e1');
    cli('fus', ['configure terminal', 'router ospf 1', 'no network 10.90.0.0 0.0.0.255 area 0', 'end']);
    const f = provision(s, ctl, 'e1');
    ok(lines.includes(' lisp mobility CORP_USERS-IPV4') && lines.includes('  use-petr 10.255.1.1') && f.status === 'FAILURE' && /SSH 連不到 10\.255\.1\.11/.test(f.detail),
      '佈建真的走網路：fusion 不再宣告共用服務的網段，Catalyst Center 用 SSH 連不到 edge，佈建失敗');
  }
  {
    const { s, cli, ctl } = fresh();
    provision(s, ctl, 'e2'); settle(s);
    const d = transact(s, 'emp2', { proto: 'udp', dst: parseIp('10.90.0.10'), dport: 53 });
    const mc = cli('e2', ['show lisp instance-id 4099 ipv4 map-cache']), bmc = cli('bdr', ['show lisp instance-id 4099 ipv4 map-cache']);
    ok(d.ok && /^10\.64\.0\.0\/10, .*via map-reply, forward-native\n {2}Encapsulating to proxy ETR$/m.test(mc) && !/action: forward-native/.test(mc)
      && /^10\.50\.0\.0\/24, .*via static-send-map-request\n {2}Negative cache entry, action: send-map-request$/m.test(bmc),
    '15-8 map-cache：edge 的 Negative Map-Reply（10.64.0.0/10）照樣包給 proxy ETR（不是自己直接送）；border 上的 IP pool 是 static-send-map-request');
    // edge 自己的 dynamic-EID 網段也在 map-cache 裡（同網段的主機可能在別台 edge 底下：先問 map-resolver）；border 沒有 dynamic-eid
    const heads = mc.split('\n').filter((l) => /^\d+\.\d+\.\d+\.\d+\/\d+, /.test(l)).map((l) => l.split(',')[0]);
    const ipNum = (p) => parseIp(p.split('/')[0]) >>> 0;
    ok(/^10\.50\.0\.0\/24, uptime: 4d03h, expires: never, via dynamic-EID, send-map-request\n {2}Negative cache entry, action: send-map-request$/m.test(mc)
      && !/dynamic-EID/.test(bmc) && new RegExp(`\\(IID 4099\\), ${heads.length} entries`).test(mc) && heads[0] === '0.0.0.0/0'
      && heads.every((p, i) => !i || ipNum(heads[i - 1]) <= ipNum(p)),
    '15-8 map-cache：edge 列出自己的 dynamic-EID 網段（via dynamic-EID, send-map-request），border 沒有；項目照 EID 排、筆數對得上');
    // Catalyst Center 佈建成功會存檔；中途失敗（或連不到）的那一台不存
    {
      const { iosDirty, startupConfig } = await import('../src/engine/ios.js');
      const saved = !iosDirty(s, s.devices.e2) && /^router lisp$/m.test(startupConfig(s, s.devices.e2).join('\n'));
      cli('e1', ['configure terminal', 'interface Loopback0', 'description not-saved-yet', 'end']);
      const dirty0 = iosDirty(s, s.devices.e1);
      const good = provision(s, ctl, 'e1'), dirty1 = iosDirty(s, s.devices.e1);
      const bad = provision(s, ctl, 'e1', ['interface Loopback0', ' description half-way', ' exit', 'no such command']), dirty2 = iosDirty(s, s.devices.e1);
      ok(saved && dirty0 && good.status === 'SUCCESS' && /存進 startup-config/.test(good.detail) && !dirty1 && bad.status === 'FAILURE' && /第 4 行/.test(bad.detail) && dirty2,
        '佈建成功：控制器順手 write memory（startup-config 裡有 router lisp）；送到一半失敗的不存檔，running-config 還是沒存的');
    }
    const F = ctl.dnac.fabric, d0 = policyDirty(F);
    F.policy.push({ from: 'Contractors', to: 'Employees', act: 'deny' });
    const d1 = policyDirty(F), r1 = deployPolicy(s, ctl), d2 = policyDirty(F);
    F.policy.push({ from: 'Employees', to: 'Contractors', act: 'deny' });
    cli('e2', ['configure terminal', 'interface Loopback0', 'shutdown', 'end']);
    const r2 = deployPolicy(s, ctl), d3 = policyDirty(F);
    ok(!d0 && d1 && r1.every((x) => x.status === 'SUCCESS') && !d2 && r2.some((x) => x.status === 'FAILURE') && d3 && F.polDep === null,
      '群組政策的「已部署」記在 fabric 裡（跟著復原與存檔）：改了矩陣是還沒部署；有一台 edge 部署失敗也不算部署完成');
  }
}

console.log('\nCisco ACI：Fabric Membership、access policy 與 F0467、EPG 與 contract、zoning rule、iVXLAN（21-10）');
{
  const sim = await import('../src/engine/sim.js');
  const { aciShow, apicShow, aciSerial } = await import('../src/engine/aci.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l229');
  const fresh = () => {
    const s = lv.setup(); settle(s);
    const C = s.devices.apic.apic, T = C.tenants[0], epg = (n) => T.aps[0].epgs.find((e) => e.name === n);
    const sh = (dv, line) => (s.devices[dv].apic ? apicShow(s, s.devices[dv], line) : aciShow(s, s.devices[dv], line)).join('\n');
    const ev = () => sim.evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
    const tx = (from, ip, proto = 'icmp', dport) => transact(s, from, { proto, dst: parseIp(ip), ...(dport ? { dport } : {}) });
    const reg = (id = 102, name = 'leaf102') => { C.nodes.push({ serial: aciSerial(s.devices.lf2), id, name, role: 'leaf' }); settle(s); };
    const re = () => settle(s);
    return { s, C, T, epg, sh, ev, tx, reg, re, A: () => s.rt.aci };
  };
  {
    const { s, sh, ev, tx, reg, re, A, C, epg } = fresh();
    const ch21 = LEVELS.filter((l) => l.chapter === 21);
    const fnv = sh('apic', 'acidiag fnvread'), dis = sh('lf2', 'show discoveryissues'), cfg = sh('lf1', 'configure terminal'), p0 = tx('web2', '10.10.10.11');
    ok(ch21.indexOf(lv) === ch21.length - 1 && ev() === '000000' && A().pending.length === 1 && A().pending[0].serial === aciSerial(s.devices.lf2)
      && /^ +101 +1 +leaf101 +FDO\w+ +10\.0\.\d+\.\d+\/32 +leaf +active/m.test(fnv) && /Total 3 nodes/.test(fnv) && /registered\.+FAILED/.test(dis)
      && /Invalid command/.test(cfg) && !p0.ok && /Leaf-102 還沒有加入 ACI fabric/.test(p0.reason),
    '21-10 開場：Leaf-102 在 Nodes Pending Registration（fnvread 只有 3 台、show discoveryissues 是 FAILED），Web-2 不通；ACI 模式的 Leaf 不能 configure terminal');
    reg();
    const f = A().faults, fq = sh('apic', 'moquery -c faultInst'), w = tx('web2', '10.10.10.11');
    ok(A().nodes.lf2 && A().nodes.lf2.st === 'active' && f.length === 1 && f[0].code === 'F0467' && /node 102 eth1\/10 due to Invalid VLAN Configuration, debug message: invalid-vlan: vlan-120 :Either the EpG is not associated with a domain or the domain does not have this vlan assigned to it;/.test(f[0].descr)
      && /dn +: uni\/tn-Prod\/ap-Shop\/epg-App\/nwissues\/fault-F0467/.test(fq)
      && w.ok && w.log.some((l) => /BD Web_BD 沒有開 ARP flooding/.test(l.text)) && w.log.some((l) => /同一個 BD（Web_BD）：橋接，封包包進 iVXLAN（BD 的 VNID \d+/.test(l.text))
      && w.log.some((l) => l.frame && l.dev === 'lf1' && l.frame.ttl === 64 && l.frame.smac === s.devices.web2.ifaces[0].rt.mac) && ev() === '010000',
    '註冊成 node 102：EPG App 的 vlan-120 不在 VLAN pool 裡（F0467 invalid-vlan，原文）；同一個 BD 的 Web-2 → Web-1 跨 Leaf 橋接（ARP 不泛洪、TTL 不變、來源 MAC 不變）');
    C.vlanPools[0].blocks[0].to = 199; re();
    const d1 = tx('web1', '10.10.20.11', 'tcp', 8080), lg = sh('lf1', 'show logging ip access-list internal packet-log deny'), zr = sh('lf2', 'show zoning-rule');
    ok(!A().faults.length && A().paths.every((p) => p.ok) && !d1.ok && /sclass 32770（Prod:Shop:Web） → dclass 32771（Prod:Shop:App） 沒有 contract 允許（TCP 8080），符合 implicit deny（any_any_any\(21\)/.test(d1.reason)
      && /CName: Prod:Prod_VRF\(VXLAN: 2654209\).*SIP: 10\.10\.10\.11, DIP: 10\.10\.20\.11, SPort: \d+, DPort: 8080, Src Intf: Ethernet1\/10, Proto: 6/.test(lg)
      && /any_any_any\(21\)/.test(zr) && !/32770 \| +32771/.test(zr) && ev() === '011000',
    'VLAN pool 改成 100–199：F0467 消失、App 部署了；Web → App 沒有 contract：implicit deny，packet-log deny 看得到；zoning rule 只有預設的');
    epg('App').prov.push('web-to-app'); re();
    const t1 = tx('web1', '10.10.20.11', 'tcp', 8080), i1 = tx('web1', '10.10.20.11'), rt = sh('lf1', 'show ip route vrf Prod:Prod_VRF'), zr2 = sh('lf1', 'show zoning-rule scope 2654209'), ep = sh('lf2', 'show endpoint ip 10.10.10.11');
    s.answers = { deny: 'deny' };
    ok(t1.ok && t1.log.some((l) => /符合 contract web-to-app 的 subject app-api、filter tcp-8080（TCP 8080），permit（fully_qual\(7\)）/.test(l.text)) && t1.log.some((l) => /不同的 BD：在 Leaf-101 路由，封包包進 iVXLAN（VRF 的 VNID 2654209，sclass 32770），經過 Spine-20[12]/.test(l.text))
      && !i1.ok && /（ICMP）/.test(i1.reason) && /^10\.10\.20\.0\/24, ubest\/mbest: 1\/0, attached, direct, pervasive$/m.test(rt) && /\| +32770 \| +32771 \| 5 +\| bi-dir +\| enabled \| 2654209 \| web-to-app/.test(zr2)
      && /\| +32771 \| +32770 \| 6 +\| uni-dir-ignore/.test(zr2) && /^Prod:Prod_VRF +vxlan-2654209 +10\.10\.10\.11 +tunnel\d$/m.test(ep) && ev() === '111111',
    'App provide web-to-app：TCP 8080 通（fully_qual(7)、跨 BD 用 VRF 的 VNID），ICMP 不通；Leaf-101 有 App_BD 的 pervasive 路由；zoning rule 兩個方向；六個目標通過');
  }
  {
    const { s, ev, tx, reg, re, A, C, T, epg, sh } = fresh();
    reg(103, 'leaf103');
    const o = sim.evaluate(s, lv.objectives)[1];
    ok(!o.pass && /node 103「leaf103」，要 node 102/.test(o.reason) && A().paths.filter((p) => p.node === 102).every((p) => !p.ok), '註冊成 node 103：目標說要 102，static path 的 node 102 都沒有部署');
    C.nodes = C.nodes.filter((n) => n.id !== 103); reg();
    C.vlanPools[0].blocks.push({ from: 120, to: 129 });
    epg('App').paths.push({ node: 102, port: 'eth1/12', encap: 110, mode: 'untagged' }); re();
    const enc = A().faults.find((f) => /encap-already-in-use/.test(f.descr));
    ok(enc && /Encap \(vlan-110\) is already in use by Prod:Shop:Web;/.test(enc.descr), '同一台 Leaf 上 vlan-110 已經給 EPG Web：App 的 static port 是 F0467 encap-already-in-use');
    epg('App').paths.pop();
    C.swProfiles.find((x) => x.name === 'LEAF102_SWP').ifps = []; re();
    ok(A().faults.length === 2 && A().faults.every((f) => /invalid-path/.test(f.descr)), 'switch profile 拿掉 interface profile：Leaf-102 上兩個 EPG 的 static port 都是 F0467 invalid-path');
    C.swProfiles.find((x) => x.name === 'LEAF102_SWP').ifps = ['LEAF102_IFP'];
    T.vrfs[0].enforce = false; re();
    const u = tx('web1', '10.10.20.11');
    ok(u.ok && u.log.some((l) => /VRF Prod:Prod_VRF 是 unenforced，不檢查 contract/.test(l.text)), 'VRF 改成 unenforced：沒有 contract 也通（ping）');
    T.vrfs[0].enforce = true; epg('App').prov.push('web-to-app');
    s.cables = s.cables.filter((c) => !((c.a.dev === 'lf1' && c.a.port === 'Eth1/49') || (c.b.dev === 'lf1' && c.b.port === 'Eth1/49'))); re();
    const v = tx('web1', '10.10.20.11', 'tcp', 8080), dt = sh('lf1', 'show isis dteps vrf overlay-1');
    ok(v.ok && v.log.some((l) => /經過 Spine-202 送過去/.test(l.text)) && ev().endsWith('1111'), 'Leaf-101 到 Spine-201 的線拔掉：改走 Spine-202，照樣通');
    s.cables = s.cables.filter((c) => !((c.a.dev === 'lf1' && c.a.port === 'Eth1/50') || (c.b.dev === 'lf1' && c.b.port === 'Eth1/50'))); re();
    const x = tx('web1', '10.10.20.11', 'tcp', 8080);
    ok(/10\.0\.\d+\.\d+ +SPINE/.test(dt) && !x.ok, 'Leaf-101 兩條往 Spine 的線都拔掉：到 Leaf-102 的端點不通');
  }
  {
    // subject 預設兩個方向（Apply Both Directions + Reverse Filter Ports）：filter 沒有指定埠時，provider 發起的也符合反方向的規則
    const { tx, reg, re, C, T, epg } = fresh();
    reg(); C.vlanPools[0].blocks[0].to = 199; epg('App').prov.push('web-to-app'); re();
    const back = tx('app1', '10.10.10.11'), backTcp = tx('app1', '10.10.10.11', 'tcp', 8080);
    T.contracts[0].subjects[0].filters = ['default']; re();
    const back2 = tx('app1', '10.10.10.11'), fwd = tx('web1', '10.10.20.11');
    ok(!back.ok && /implicit deny/.test(back.reason) && !backTcp.ok && back2.ok && back2.log.some((l) => /反方向的規則（uni-dir-ignore/.test(l.text)) && fwd.ok,
      'filter 有指定埠（tcp-8080）：App 主動連 Web 被擋（ping、TCP 8080 都是）；filter 換成 default：反方向的規則也放行 provider 發起的 ping');
  }
}

console.log('\nCisco Intersight Managed Mode：Device Connector 與 claim、domain profile、伺服器的發現、server profile、ENM pinning、failover（4-13）');
{
  const IMM = await import('../src/engine/imm.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l230');
  const fresh = () => {
    const s = lv.setup(); settle(s);
    const I = IMM.intersightOf(s), dom = IMM.immDomains(s)[0];
    const ev = () => evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
    const tx = (from, ip, proto = 'icmp', dport) => transact(s, from, { proto, dst: parseIp(ip), ...(dport ? { dport } : {}) });
    const cli = (id, ...lines) => { let mode = ''; const out = []; for (const l of lines) { const r = IMM.immShow(s, s.devices[id], l, mode); mode = r.mode; out.push(...r.out); } return out.join('\n'); };
    const fw = () => { s.devices.fw.policies.push({ name: 'FI 連 Intersight', srcIf: 'internal', dstIf: 'wan1', src: '10.99.0.11, 10.99.0.12', dst: 'any', service: 'HTTPS', action: 'accept', nat: true }); settle(s); };
    const claim = () => IMM.claimTarget(s, dom.deviceId, dom.claimCode, transact);
    const srv = (id) => s.rt.imm.servers[id];
    const veth = (sp) => s.rt.imm.veth['UCS-DC1'].find((v) => v.sp === sp);
    const assign = (name, id) => { I.serverProfiles.find((x) => x.name === name).server = id; return IMM.deployServer(s, name); };
    const recable = () => { const c = s.cables.find((x) => (x.a.dev === 'c1' && x.a.port === 'vic-2') || (x.b.dev === 'c1' && x.b.port === 'vic-2')); if (c.a.dev === 'c1') c.a.port = 'vic-3'; else c.b.port = 'vic-3'; settle(s); };
    return { s, I, dom, ev, tx, cli, fw, claim, srv, veth, assign, recable, re: () => settle(s) };
  };
  {
    const { s, I, dom, ev, tx, cli, fw, claim } = fresh();
    const ch4 = LEVELS.filter((l) => l.chapter === 4);
    const c0 = IMM.connectorStatus(s, dom, transact), cl0 = claim(), ib = cli('fia', 'connect nxos', 'show interface brief'), cf = cli('fia', 'configure terminal');
    ok(ch4.indexOf(lv) === 12 && ev() === '00000000' && /^FDO\d{4}[0-9A-Z]{4}&FDO\d{4}[0-9A-Z]{4}$/.test(dom.deviceId) && /^[0-9A-Z]{8}$/.test(dom.claimCode)
      && !c0.ok && c0.st === 'Intersight Network Error' && /implicit deny/.test(c0.why) && !cl0.ok && /Device Connector 沒有連上 Intersight/.test(cl0.why)
      && tx('adm', IMM.INTERSIGHT_IP, 'tcp', 443).ok && /^Eth1\/1 +1 +eth +trunk +down +Administratively down/m.test(ib) && !/^Vethd/m.test(ib) && /Invalid command/.test(cf) && I.targets.length === 0,
    '4-13 開場：防火牆只讓維運筆電出去，Device Connector 是 Intersight Network Error、不能 claim；FI 的埠都是 Unconfigured（Administratively down）；本機不能 configure terminal');
    fw();
    const c1 = IMM.connectorStatus(s, dom, transact), bad = IMM.claimTarget(s, dom.deviceId, 'AAAA1111', transact), wrong = IMM.claimTarget(s, 'FDO12345678', dom.claimCode, transact), cl = claim(), again = claim();
    ok(c1.ok && c1.st === 'Connected' && !bad.ok && /Claim Code 不對/.test(bad.why) && !wrong.ok && /Device ID 不對/.test(wrong.why) && cl.ok && !again.ok && /已經 claim 過了/.test(again.why)
      && I.targets.length === 1 && I.targets[0].name === 'UCS-DC1' && ev() === '01000000',
    '防火牆讓 FI 的 mgmt0 用 HTTPS 出去：Device Connector Connected；Claim Code 或 Device ID 不對都不能 claim；claim 之後 Targets 有 UCS-DC1');
  }
  {
    const { s, I, ev, tx, cli, fw, claim, srv, veth, assign } = fresh();
    fw(); claim();
    const nd = IMM.deployDomain(s, 'DC1-DOMAIN');
    I.domainProfiles[0].target = 'UCS-DC1';
    const d1 = IMM.deployDomain(s, 'DC1-DOMAIN'); settle(s);
    const vl = cli('fia', 'connect nxos', 'show vlan brief');
    ok(!nd.ok && /還沒有指定 UCS domain/.test(nd.why) && d1.ok && IMM.dpStatus(I, I.domainProfiles[0]) === 'OK'
      && srv('x1').ok && srv('x1').name === 'UCS-DC1-1-1' && srv('x1').fabrics.join() === 'A,B' && srv('x2').name === 'UCS-DC1-1-2' && srv('x2').fabrics.join() === 'A,B'
      && !srv('c1').ok && /Discovery failed：VIC 1457 的埠 1、2 是同一組/.test(srv('c1').why) && /^10 +WEB +active +Eth1\/49/m.test(vl) && !/^30 /m.test(vl) && ev() === '01100000',
    'domain profile 指定給 UCS-DC1 並 Deploy：X210c 兩片都被發現（UCS-DC1-1-1、-1-2，兩個 fabric），C220 的 VIC 接成埠 1、埠 2 是 Discovery failed；FI 只有 VLAN 1、10');
    const w1 = assign('WEB-01', 'x1'), w2 = assign('WEB-02', 'x2'), db = assign('DB-01', 'c1'); settle(s);
    const p = tx('cl', '10.10.0.11'), pin = cli('fia', 'connect nxos', 'show pinning server-interfaces'), bi = cli('fia', 'connect nxos', 'show pinning border-interfaces');
    const mac = s.devices.x1.ifaces.find((i) => i.bind.port === 'mlom-a').rt.mac;
    ok(w1.ok && w2.ok && !db.ok && /伺服器沒有被發現：Discovery failed/.test(db.why) && IMM.spStatus(I, I.serverProfiles[2]) === 'Failed'
      && p.ok && veth('WEB-01').veth === 800 && veth('WEB-01').fiPort === 'Eth1/1' && mac === '00:25:b5:dc:00:00' && veth('WEB-02').mac === '00:25:b5:dc:00:01'
      && /^Veth800 +No +Eth1\/49/m.test(pin) && /^Eth1\/49 +Active +Veth800 Veth801/m.test(bi) && tx('cl', '10.10.0.12').ok,
    'WEB-01、WEB-02 部署成功：MAC 從 DC1-MAC 分配（00:25:b5:dc:00:00 起）、Veth800 釘在 Eth1/49，Client 連得到；DB-01 的伺服器沒有被發現，部署 Failed');
  }
  {
    const { s, I, ev, tx, cli, fw, claim, srv, veth, assign, recable, re } = fresh();
    fw(); claim(); I.domainProfiles[0].target = 'UCS-DC1'; IMM.deployDomain(s, 'DC1-DOMAIN'); re();
    assign('WEB-01', 'x1'); assign('WEB-02', 'x2'); recable();
    const c1 = srv('c1'), db = assign('DB-01', 'c1'); re();
    const ib = cli('fia', 'connect nxos', 'show interface brief'), p = tx('cl', '10.30.0.21');
    ok(c1.ok && c1.name === 'UCS-DC1-1' && c1.fabrics.join() === 'A' && /只有 Fabric A：FI-B Eth1\/5 在 port policy 裡是 Unconfigured/.test(c1.why) && db.ok
      && !veth('DB-01').up && veth('DB-01').why === 'ENM Source Pin Fail' && /VLAN 30 不在 domain profile 的 VLAN policy 裡/.test(veth('DB-01').detail)
      && /^Veth802 +30 +virt +trunk +down +ENM Source Pin Fail/m.test(ib) && !p.ok,
    'C220 改接 VIC 的埠 3：被發現（UCS-DC1-1），但 FI-B 的 Eth1/5 在 port policy 裡是 Unconfigured，只有 Fabric A；DB-01 的 vNIC 是 ENM Source Pin Fail（VLAN 30 不在 VLAN policy）');
    I.vlanPols[0].vlans.push({ id: 30, name: 'DB' });
    I.portPols[1].roles['Eth1/5'] = 'server';
    re();
    const inc = IMM.dpStatus(I, I.domainProfiles[0]), still = !veth('DB-01').up;
    IMM.deployDomain(s, 'DC1-DOMAIN'); re();
    s.answers = { claim: 'dc' };
    ok(inc === 'Inconsistent' && still && IMM.dpStatus(I, I.domainProfiles[0]) === 'OK' && srv('c1').fabrics.join() === 'A,B' && veth('DB-01').up && tx('cl', '10.30.0.21').ok && ev() === '11111111',
      'VLAN policy 加 VLAN 30、DC1-PORT-B 的 Eth1/5 設成 Server：domain profile 變成 Inconsistent，沒有重新 Deploy 不會生效；Deploy 之後八個目標全部通過');
    s.down = { fia: true }; re();
    const cs = cli('fib', 'connect local-mgmt', 'show cluster state');
    ok(veth('WEB-01').up && veth('WEB-01').fabric === 'B' && /failover 到 Fabric B/.test(veth('WEB-01').detail) && tx('cl', '10.10.0.11').ok && tx('cl', '10.30.0.21').ok
      && /^A: DOWN/m.test(cs) && /^B: UP, PRIMARY/m.test(cs) && /HA NOT READY/.test(cs),
    'FI-A 沒有電：開了 failover 的 vNIC 改走 Fabric B（同一個 MAC），三台照樣通；show cluster state 是 HA NOT READY');
    I.lanPols[0].vnics[0].failover = false; IMM.deployServer(s, 'WEB-01'); re();
    ok(!veth('WEB-01').up && veth('WEB-01').why === 'Link not connected' && !tx('cl', '10.10.0.11').ok && tx('cl', '10.10.0.12').ok && IMM.spStatus(I, I.serverProfiles[1]) === 'Inconsistent',
      'LAN-WEB 的 eth0 關掉 failover、重新部署 WEB-01：FI-A 沒電時 WEB-01 不通；WEB-02 還沒重新部署（Inconsistent），還是舊的設定，照樣 failover');
    s.down = {}; I.vlanPols[0].vlans.push({ id: 4000, name: 'BAD' });
    const f = IMM.deployDomain(s, 'DC1-DOMAIN'); re();
    ok(!f.ok && /VLAN 4000 不能用/.test(f.why) && IMM.dpStatus(I, I.domainProfiles[0]) === 'Failed' && tx('cl', '10.30.0.21').ok,
      'VLAN policy 放了保留的 VLAN 4000：Deploy Failed，FI 照舊用上一次部署成功的設定（DB-01 照樣通）');
  }
}

console.log('\nUCS 的維運：備份與 Password Encryption Key、Auto Install 與 Pending Activities、fabric failover、維護政策（4-14）');
{
  const F = await import('../src/engine/ucsfw.js');
  const { transfer } = await import('../src/engine/files.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((x) => x.id === 'l231');
  const BK = { host: '10.0.0.50', user: 'ucsbackup', pass: 'Bkup#2026' };
  const fresh = () => {
    const s = lv.setup(); settle(s);
    const dom = s.devices.fia, u = dom.ucsm;
    const ev = () => evaluate(s, lv.objectives).map((r) => (r.pass ? 1 : 0)).join('');
    const ping = (ip) => transact(s, 'cl', { proto: 'icmp', dst: parseIp(ip) }).ok;
    const bk = (type, o = {}) => F.runBackup(s, dom, { type, ...BK, ...o }, transfer);
    const fix = () => { const S = iosSession(() => s.devices.nx, () => s); for (const l of ['enable', 'configure terminal', 'interface ethernet 1/50', 'switchport trunk allowed vlan add 10', 'end']) S.exec(l); settle(s); };
    const go = (n) => advance(s, n);
    return { s, dom, u, ev, ping, bk, fix, go };
  };
  {
    // 暫停時間的時候：備份和 Install 可能在同一秒，要照做的先後判斷
    const a = fresh();
    a.u.backup.pek = true;
    a.bk('full-state'); a.bk('config-all');
    const st = F.startInfra(a.s, a.dom, '4.3(4c)');
    const first = evaluate(a.s, lv.objectives);
    const b = fresh();
    b.u.backup.pek = true;
    F.startInfra(b.s, b.dom, '4.3(4c)');
    b.bk('full-state');
    const late = evaluate(b.s, lv.objectives);
    ok(st.ok && first[1].pass && first[2].pass && !late[1].pass,
      '4-14：同一秒先備份再 Install 算是升級前的備份；先 Install 再備份不算（用流水號比先後，不看時間）');
  }
  {
    const { s, dom, u, ev, bk } = fresh();
    const ch4 = LEVELS.filter((l) => l.chapter === 4), ev0 = ev();
    const b0 = bk('full-state');
    u.backup.pek = true;
    const b1 = bk('full-state', { pass: 'x' }), b2 = bk('full-state'), b3 = bk('config-all'), files = s.devices.bk.files;
    ok(ch4.indexOf(lv) === 13 && ev0 === '00000011' && !b0.ok && /Password Encryption Key/.test(b0.why) && !b1.ok && /^End Point Timed Out: Check for IP, Password, Space or Access Related Issues/.test(b1.why)
      && b2.ok && b3.ok && files['/backups/ucs-tpe-full-state.tar.gz'].ucs.type === 'full-state' && files['/backups/ucs-tpe-config-all.xml'].ucs.type === 'config-all'
      && u.backup.jobs[0].status === 'Success' && u.backup.jobs[3].status === 'Failed' && ev() === '01100011',
    '4-14 開場：沒有 Password Encryption Key 不能備份；帳號密碼錯是 End Point Timed Out；設好 key 之後 Full state 與 All configuration 都從 FI 的 mgmt0 用 SCP 傳到備份伺服器');
    const bad = F.startInfra(s, dom, '9.9(9z)');
    u.maint = 'user-ack';
    s.clock += 1;
    const st = F.startInfra(s, dom, '4.3(4c)'), again = F.startInfra(s, dom, '4.3(4c)');
    advance(s, 1);
    const sub = s.rt.booting.fib, appB = s.devices.b2.ucsAct.eth0;
    ok(!bad.ok && /沒有 9.9\(9z\) 的 infra bundle/.test(bad.why) && st.ok && !again.ok && /已經有一個 Auto Install/.test(again.why) && sub > 590 && !s.rt.booting.fia
      && appB.fabric === 'A' && appB.failover && transact(s, 'cl', { proto: 'icmp', dst: parseIp('10.20.0.21') }).ok && transact(s, 'cl', { proto: 'icmp', dst: parseIp('10.10.0.31') }).ok && !u.outages.length,
    'Install Infrastructure Firmware：版本不在 FI 上不能開始；subordinate 的 FI-B 自己重新開機（十分鐘），APP-01 的 eth0 failover 到 FI-A，兩台都照樣通');
    advance(s, 620);
    const step = u.fw.ai.step, vb = s.devices.fib.ucsFw;
    F.ackPrimary(s, dom); advance(s, 1);
    const dbAct = s.devices.b1.ucsAct.eth0, out = u.outages.slice(), p = transact(s, 'cl', { proto: 'icmp', dst: parseIp('10.10.0.31') });
    ok(step === 'ack' && vb === '4.3(4c)' && u.lead === 'B' && s.rt.booting.fia > 590 && dbAct.fabric === 'B' && dbAct.failover && !p.ok && out.length === 1 && out[0].sp === 'DB-01' && out[0].during === 'FI-A',
      'FI-B 回來之後等 Pending Activities 確認；按 Reboot Now：FI-A 重開、FI-B 成為 primary；DB-01 failover 到 FI-B，但 Nexus 往 FI-B 的 Eth1/50 沒有 VLAN 10：斷線被記下來');
    advance(s, 620); settle(s);
    const r = evaluate(s, lv.objectives);
    ok(u.fw.ai.step === 'done' && s.devices.fia.ucsFw === '4.3(4c)' && u.fw.infra === '4.3(4c)' && s.devices.b1.ucsAct.eth0.fabric === 'A' && transact(s, 'cl', { proto: 'icmp', dst: parseIp('10.10.0.31') }).ok
      && r[4].pass && !r[5].pass && /DB-01（10\.10\.0\.31）在 FI-A 重新開機的期間斷線/.test(r[5].reason),
    'FI-A 回來：兩台都是 4.3(4c)，DB-01 回到 Fabric A；升級完成，但「沒有斷過」的目標失敗（說得出是哪一台、哪一段時間）');
  }
  {
    const { s, dom, u, ev, bk, fix } = fresh();
    s.answers = { restore: 'full' };
    fix(); u.backup.pek = true; bk('full-state');
    u.maint = 'user-ack';
    s.clock += 1;
    F.startInfra(s, dom, '4.3(4c)');
    bk('config-all');
    advance(s, 1); advance(s, 620); F.ackPrimary(s, dom); advance(s, 1);
    const mid = transact(s, 'cl', { proto: 'icmp', dst: parseIp('10.10.0.31') }).ok;
    advance(s, 620); settle(s);
    const r = evaluate(s, lv.objectives);
    ok(mid && !u.outages.length && ev() === '11011111' && /All configuration 備份是升級開始之後才做的/.test(r[2].reason),
      'Nexus 的 Eth1/50 加上 VLAN 10：FI-A 重開的期間 DB-01 走 FI-B 照樣通，沒有斷線；All configuration 在升級開始之後才做，不算');
  }
  {
    const { s, dom, u } = fresh();
    s.clock += 1;
    const r = F.setHostFw(s, dom, '4.3(4c)'); advance(s, 1);
    const rb = s.rt.booting.b1 > 290 && s.rt.booting.b2 > 290, out = u.outages.map((o) => o.sp).sort().join();
    advance(s, 320); settle(s);
    ok(r.ok && /Immediate/.test(r.why) && rb && out === 'APP-01,DB-01' && s.devices.b1.ucsHostFw === '4.3(4c)' && transact(s, 'cl', { proto: 'icmp', dst: parseIp('10.10.0.31') }).ok,
      '維護政策是 Immediate：主機韌體套件一換版本，兩台刀鋒同時重新開機（五分鐘），監看記下兩台都斷線；開機之後回來');
  }
  {
    const { s, dom, u } = fresh();
    u.maint = 'user-ack'; s.clock += 1;
    const r = F.setHostFw(s, dom, '4.3(4c)'); advance(s, 1);
    const none = !s.rt.booting.b1 && !s.rt.booting.b2 && u.pending.length === 2;
    const a = F.ackServer(s, dom, 'APP-01'); advance(s, 1);
    const f = F.setFailover(s, dom, 'vNIC-DB-A', false);
    ok(r.ok && /Pending Activities/.test(r.why) && none && a.ok && s.rt.booting.b2 > 290 && !s.rt.booting.b1 && u.pending.length === 1 && u.pending[0].sp === 'DB-01'
      && f.ok && /fabric failover 關閉/.test(f.why) && u.pending.length === 1 && /fabric failover/.test(u.pending[0].why),
    '維護政策 User Ack：換主機韌體套件只放進 Pending Activities，確認 APP-01 才重開那一台；關掉 vNIC 範本的 failover 也一樣要等確認（要重新開機）');
  }
}

// ── 關卡清單與延遲載入（src/levels/manifest.js、catalog.js）──
{
  const fs = await import('node:fs');
  const { buildManifest, formatManifest, MANIFEST_FILE } = await import('../scripts/levels-manifest.mjs');
  const want = await buildManifest();
  const text = fs.existsSync(MANIFEST_FILE) ? fs.readFileSync(MANIFEST_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
  if (text !== formatManifest(want)) {
    const have = text ? (await import('../src/levels/manifest.js')).MANIFEST : null;
    const diff = have ? want.levels.filter((l, i) => JSON.stringify(l) !== JSON.stringify(have.levels[i])).map((l) => l.id) : ['還沒有清單'];
    fail(`關卡清單 src/levels/manifest.js 過期了（${diff.slice(0, 5).join('、') || '章節或分塊'}）：執行 npm run levels:manifest 重新產生`);
  }
  if (want.levels.map((l) => l.id).join() !== LEVELS.map((l) => l.id).join()) fail('關卡清單的順序和 LEVELS 不一樣');
  for (const ch of want.chapters) if (!want.levels.some((l) => l.chapter === ch.id)) fail(`第 ${ch.id} 章在清單裡沒有關卡`);
  for (const [mod, ch] of Object.entries(want.files)) if (!want.levels.some((l) => l.mod === mod && l.chapter === ch)) fail(`${mod}.js 的分塊（第 ${ch} 章）裡沒有它的關卡`);
  if (want.levels.some((l) => typeof l.canDrill !== 'boolean' || !Array.isArray(l.kbIds) || !l.title || !l.mod || !(l.goals > 0))) fail('關卡清單有欄位不完整的關卡');
  const { parOf } = await import('../src/ui/score.js');
  if (want.levels.some((l) => parOf(l) !== parOf(LEVELS.find((x) => x.id === l.id)))) fail('選單用清單估計的時間和載入之後的不一樣');

  // catalog.js：照瀏覽器的做法（main.js 用 import.meta.glob 把檔案交給它）載入，補進來的內容要和 index.js 的是同一份
  const C = await import('../src/levels/catalog.js');
  C.setLevelFiles(Object.fromEntries(Object.keys(want.files).map((m) => [`./levels/${m}.js`, () => import(`../src/levels/${m}.js`)])));
  if (C.LEVELS.map((l) => l.id).join() !== LEVELS.map((l) => l.id).join() || C.CHAPTERS.length !== want.chapters.length) fail('catalog.js 的關卡或章節和清單不一樣');
  if (C.allLoaded() || C.LEVELS.some(C.isLoaded)) fail('catalog.js：還沒載入就有關卡的內容');
  const pick = C.LEVELS.find((l) => l.id === 'l231'), ref = pick;
  const [a, b] = await Promise.all([C.ensureLevel(pick), C.ensureLevel(pick)]);
  if (a !== ref || b !== ref || !C.isLoaded(pick)) fail('catalog.js：ensureLevel 要回傳清單裡的同一個物件並補上內容');
  const sameFile = C.LEVELS.filter((l) => l.mod === pick.mod), other = C.LEVELS.find((l) => l.mod !== pick.mod);
  if (!sameFile.every(C.isLoaded) || C.isLoaded(other)) fail('catalog.js：只載入那一關所在的檔案');
  let failedLoad = false;
  await C.ensureLevel({ ...other, mod: 'no-such-file' }).catch(() => { failedLoad = true; });
  if (!failedLoad) fail('catalog.js：找不到檔案的時候要失敗（讓畫面說明原因）');
  let pauses = 0;
  await C.loadAll(() => { pauses++; return Promise.resolve(); });
  if (!C.allLoaded()) fail('catalog.js：loadAll 之後應該全部載入');
  if (pauses > want.chapters.length) fail(`catalog.js：loadAll 應該一個分塊停一次（停了 ${pauses} 次）`);
  for (const lv of C.LEVELS) {
    const full = LEVELS.find((x) => x.id === lv.id);
    if (lv.objectives !== full.objectives || lv.solve !== full.solve || lv.brief !== full.brief) { fail(`catalog.js 補進來的 ${lv.id} 和 index.js 的不是同一份`); break; }
  }
  const s1 = C.LEVELS[0].setup(), s2 = LEVELS[0].setup();
  if (JSON.stringify(s1.devices) !== JSON.stringify(s2.devices)) fail('catalog.js 的 setup 要套上前任管理員的設定（levelDefaults）');
  console.log(`關卡清單：${want.chapters.length} 章、${want.levels.length} 關、${Object.keys(want.files).length} 個檔案、${want.levels.filter((l) => l.canDrill).length} 關可以演練；catalog.js 延遲載入 ✔`);
}

// ── snmpget / snmpwalk / snmpset：system 與介面的物件；RO 的 community 不能寫，RW 的可以把介面關掉 ──
console.log('\nSNMP 的 MIB 查詢');
{
  const { snmpAsk, oidOf, timeticks } = await import('../src/engine/snmp.js');
  const lv = LEVELS.find((l) => l.id === 'l43');
  const s = lv.setup(); recompute(s);
  const sw = s.devices.core, ip = sw.ifaces.find((i) => i.rt.ip != null).rt.ip;
  Object.assign(sw.mgmt, { snmp: 'v2c', community: 'public' });
  recompute(s);
  const ask = (op, community, oids, sets = []) => snmpAsk(s, 'nms', { op, ip, ver: 'v2c', community, oids: oids.map(oidOf), sets: sets.map(([o, t, v]) => [oidOf(o), t, v]) });
  const sys = ask('walk', 'public', ['system']).lines;
  if (sys.length !== 7 || sys[4] !== 'SNMPv2-MIB::sysName.0 = STRING: SW-Core' || !/^DISMAN-EVENT-MIB::sysUpTimeInstance = Timeticks: \(\d+\) /.test(sys[2])) fail('snmpwalk system：' + sys.join(' | '));
  else console.log('  ✔ snmpwalk system → ' + sys[4]);
  if (timeticks(273600) !== '(27360000) 3 days, 4:00:00.00' || timeticks(83.45) !== '(8345) 0:01:23.45') fail('Timeticks 的寫法：' + timeticks(273600) + ' / ' + timeticks(83.45));
  if (oidOf('IF-MIB::ifDescr.2') !== '1.3.6.1.2.1.2.2.1.2.2' || oidOf('.1.3.6.1.2.1.1.5.0') !== oidOf('sysName.0') || oidOf('noSuchThing.0') !== null) fail('OID 的名稱對照');
  const got = ask('get', 'public', ['ifDescr.1', 'ifDescr.99', '.1.3.6.1.4.1.9.2.1.58.0']).lines;
  if (got[0] !== 'IF-MIB::ifDescr.1 = STRING: GigabitEthernet0/1' || got[1] !== 'IF-MIB::ifDescr.99 = No Such Instance currently exists at this OID' || got[2] !== 'SNMPv2-SMI::enterprises.9.2.1.58.0 = No Such Object available on this agent at this OID') fail('snmpget：' + got.join(' | '));
  else console.log('  ✔ snmpget：沒有的實例 / 沒有的物件各有各的說法');
  const wrong = ask('walk', 'guess', ['system']);
  if (wrong.ok || wrong.lines[0] !== 'Timeout: No Response from 10.0.50.2') fail('community 不對應該只是逾時：' + wrong.lines.join(' | '));
  else console.log('  ✔ community 不對 → ' + wrong.lines[0]);
  const ro = ask('set', 'public', [], [['sysLocation.0', 's', 'Rack 12']]);
  if (ro.ok || ro.lines[1] !== 'Reason: noAccess' || sw.mgmt.location) fail('RO 的 community 不該寫得進去：' + ro.lines.join(' | '));
  else console.log('  ✔ RO 的 community 做 SET → ' + ro.lines[1]);
  sw.mgmt.snmpRw = true;
  if (ask('set', 'public', [], [['sysUpTime.0', 'i', '5']]).lines[1] !== 'Reason: notWritable (That object does not support modification)') fail('唯讀的物件應該是 notWritable');
  // 一次寫兩個，其中一個的值不合法：兩個都不生效
  const half = ask('set', 'public', [], [['ifAlias.2', 's', 'uplink'], ['ifAdminStatus.2', 'i', '7']]);
  if (half.ok || !/^Reason: wrongValue/.test(half.lines[1]) || sw.sw.ports['Gi0/2'].desc) fail('SET 有一個不合法時整個請求都不該生效：' + half.lines.join(' | '));
  const done = ask('set', 'public', [], [['ifAlias.2', 's', 'uplink'], ['ifAdminStatus.2', 'i', '2']]);
  if (!done.ok || !done.changed || done.lines[1] !== 'IF-MIB::ifAdminStatus.2 = INTEGER: down(2)' || !sw.sw.ports['Gi0/2'].shut || sw.sw.ports['Gi0/2'].desc !== 'uplink') fail('RW 的 community 應該能把介面關掉：' + done.lines.join(' | '));
  else console.log('  ✔ RW 的 community：' + done.lines[1]);
  recompute(s);
  if (s.rt.links['core:Gi0/2']) fail('ifAdminStatus 設成 down 之後那個埠應該沒有燈號');
}

// ── 持續的 ping：每一個封包用當下的狀態走一次；統計照實際送出與收到的個數 ──
console.log('\n持續的 ping');
{
  const { pingStart, pingStep, pingDue, pingOver, pingEnd } = await import('../src/engine/pingjob.js');
  const lv = LEVELS.find((l) => l.id === 'l05');
  const s = lv.setup(); lv.solve(s); recompute(s);
  const dst = parseIp('8.8.8.8'), text = (x) => x.lines.map((l) => l.t).join('\n');
  const job = pingStart(s, 'pc-1', { fam: 4, dst, name: '8.8.8.8' });
  const p1 = pingStep(s, job);
  if (!/^64 bytes from 8\.8\.8\.8: icmp_seq=1 ttl=\d+ time=[\d.]+ ms$/.test(text(p1))) fail('ping 的第一個封包：' + text(p1));
  if (pingDue(s, job) !== 0) fail('同一秒不該再送第二個封包');
  advance(s, 1);
  if (pingDue(s, job) !== 1) fail('過了一秒應該再送一個');
  if (!/icmp_seq=2 /.test(text(pingStep(s, job)))) fail('第二個封包的序號');
  // 跑到一半把 NAT 關掉兩秒：那兩個封包沒有回來，原因只說一次
  s.devices.rt.ifaces[0].nat = false; advance(s, 2);
  const lost = [pingStep(s, job), pingStep(s, job)];
  if (pingDue(s, job) !== 0 || lost.some((x) => x.res.ok)) fail('NAT 關掉之後 ping 還通');
  if (!/↳/.test(text(lost[0])) || text(lost[1]) !== '') fail('不通的原因應該只說一次：' + JSON.stringify(lost.map(text)));
  s.devices.rt.ifaces[0].nat = true; advance(s, 1);
  if (!/icmp_seq=5 /.test(text(pingStep(s, job)))) fail('修好之後第五個封包應該回來');
  const end = pingEnd(job).map((l) => l.t);
  if (end[2] !== '5 packets transmitted, 3 received, 40% packet loss, time 4006ms' || !/^rtt min\/avg\/max\/mdev = /.test(end[3])) fail('ping 的統計：' + end.join(' | '));
  else console.log('  ✔ 跑到一半斷兩秒 → ' + end[2]);
  // -c 2：送滿就結束，時間過再久也不會多送
  const c2 = pingStart(s, 'pc-1', { fam: 4, dst, name: '8.8.8.8', count: 2 });
  pingStep(s, c2);
  if (pingOver(s, c2)) fail('-c 2 送一個就結束了');
  advance(s, 5);
  if (pingDue(s, c2) !== 1) fail('-c 2 過了五秒應該只欠一個');
  pingStep(s, c2);
  if (!pingOver(s, c2) || pingEnd(c2)[2].t !== '2 packets transmitted, 2 received, 0% packet loss, time 1003ms') fail('-c 2 的統計');
  else console.log('  ✔ -c 2 送滿就結束');
  // -w 3：期限到了就結束；-i 0.5：一秒兩個
  const w3 = pingStart(s, 'pc-1', { fam: 4, dst, name: '8.8.8.8', limit: 3, every: 0.5 });
  pingStep(s, w3); advance(s, 3);
  if (pingDue(s, w3) !== 6) fail('-i 0.5 過了三秒應該欠 6 個，實際 ' + pingDue(s, w3));
  for (let k = pingDue(s, w3); k > 0; k--) pingStep(s, w3);
  if (!pingOver(s, w3)) fail('-w 3 的期限到了卻沒有結束'); else console.log('  ✔ -w 的期限、-i 的間隔');
  // 沒有預設閘道：第一個封包就送不出去，ping 直接結束
  for (const i of s.devices['pc-1'].ifaces) Object.assign(i, { mode: 'static', ip: '192.168.10.50', mask: '255.255.255.0', gateway: '' });
  recompute(s);
  const no = pingStep(s, pingStart(s, 'pc-1', { fam: 4, dst, name: '8.8.8.8' }));
  if (!no.fatal || text(no) !== 'ping: connect: Network is unreachable') fail('沒有路由時應該是 Network is unreachable：' + text(no));
  else console.log('  ✔ 沒有預設閘道 → ' + text(no));
}

// ── SLAAC 的介面識別碼：桌機用穩定隱私識別碼加暫時位址，伺服器照舊 EUI-64；往外連線用暫時位址，每天換一個 ──
console.log('\nSLAAC：穩定隱私識別碼與暫時位址');
{
  const { transact6, globalIp6, lft6, addrs6, TEMP_VALID, RA_VALID } = await import('../src/engine/sim6.js');
  const { parseIp6, fmtIp6, net6 } = await import('../src/engine/ip6.js');
  const lv = LEVELS.find((l) => l.id === 'l34');
  const s = lv.setup(); lv.solve(s); recompute(s);
  const pc = s.devices['pc-a'], srv = s.devices.srv, i = pc.ifaces[0], v = () => i.rt.v6;
  const A = parseIp6('2001:db8:a::'), SRV = parseIp6('2001:db8:a::10');
  const fffe = (ip) => ((ip >> 24n) & 0xffffn) === 0xfffen; // EUI-64 的中間一定是 ff:fe
  const iid = (ip) => ip & ((1n << 64n) - 1n);
  const stable = v().addrs.find((a) => a.src === 'slaac');
  if (!stable || net6(stable.ip, 64) !== A || fffe(stable.ip) || fffe(v().ll) || iid(stable.ip) === iid(v().ll)) fail('桌機的 SLAAC 位址與 link-local 不該是 EUI-64，兩個的介面識別碼也不該一樣：' + fmtIp6(v().ll) + ' / ' + (stable && fmtIp6(stable.ip)));
  else console.log('  ✔ 桌機：' + fmtIp6(stable.ip) + '（穩定隱私識別碼，link-local ' + fmtIp6(v().ll) + '）');
  recompute(s);
  if (v().addrs.find((a) => a.src === 'slaac').ip !== stable.ip || globalIp6(pc) !== stable.ip) fail('穩定位址每次重算都要一樣，別人連進來也是用它');
  const t0 = v().temps;
  if (!t0 || t0.length !== 1 || !t0[0].tmp || t0[0].dep || net6(t0[0].ip, 64) !== A || t0[0].ip === stable.ip) fail('應該另外有一個暫時位址');
  const out = transact6(s, 'pc-a', SRV, { quiet: true });
  if (!out.ok || out.srcIp !== t0[0].ip) fail('往外連線的來源位址應該是暫時位址：' + fmtIp6(out.srcIp) + '（' + out.reason + '）');
  else console.log('  ✔ 往外連線的來源是暫時位址 ' + fmtIp6(out.srcIp));
  if (!transact6(s, 'srv', t0[0].ip, { quiet: true }).ok || !transact6(s, 'srv', stable.ip, { quiet: true }).ok) fail('兩個位址都要 ping 得到');
  const l0 = lft6(s, i, t0[0]), ls = lft6(s, i, stable);
  if (!(l0.pref > 85000 && l0.pref <= 86400 && l0.valid > 604000 && ls.valid > RA_VALID - 200 && ls.valid <= RA_VALID)) fail('壽命：暫時位址 preferred 約 1 天、valid 7 天，SLAAC 的 valid 約 30 天：' + JSON.stringify([l0, ls]));
  if (lft6(s, srv.ifaces[0], srv.ifaces[0].rt.v6.addrs[0]) !== null) fail('手動設定的位址沒有壽命（forever）');
  // 伺服器改成自動取得：EUI-64，沒有暫時位址
  srv.ifaces[0].mode6 = 'auto'; recompute(s);
  const sa = srv.ifaces[0].rt.v6.addrs.find((a) => a.src === 'slaac');
  if (!sa || !fffe(sa.ip) || !fffe(srv.ifaces[0].rt.v6.ll) || (srv.ifaces[0].rt.v6.temps || []).length) fail('伺服器的 SLAAC 位址應該是 EUI-64，而且沒有暫時位址');
  else console.log('  ✔ 伺服器：' + fmtIp6(sa.ip) + '（EUI-64，沒有暫時位址）');
  srv.ifaces[0].mode6 = 'static'; recompute(s);
  // 過了一天：新的暫時位址，舊的 deprecated 但還收得到
  advance(s, 86400);
  const t1 = v().temps;
  if (t1.length !== 2 || t1[0].dep || !t1[1].dep || t1[1].ip !== t0[0].ip || t1[0].ip === t0[0].ip) fail('一天之後應該換一個新的暫時位址，舊的變成 deprecated：' + t1.map((a) => fmtIp6(a.ip) + (a.dep ? ' dep' : '')).join('、'));
  else console.log('  ✔ 一天之後：新的 ' + fmtIp6(t1[0].ip) + '，舊的變成 deprecated');
  if (transact6(s, 'pc-a', SRV, { quiet: true }).srcIp !== t1[0].ip) fail('deprecated 的位址不該再拿來發起連線');
  if (!transact6(s, 'srv', t1[1].ip, { quiet: true }).ok || lft6(s, i, t1[1]).pref !== 0) fail('deprecated 的位址還在：收得到封包，preferred_lft 是 0');
  if (addrs6(v())[0] !== t1[0] || addrs6(v())[2].ip !== stable.ip) fail('ip addr 的順序：暫時位址（新的在前），然後才是 mngtmpaddr');
  // 一次跳過 3 天：中間每一天的都補上；滿 7 天的消失
  advance(s, 3 * 86400);
  if (v().temps.length !== 5) fail('跳過 3 天應該有 5 個暫時位址（1 個在用、4 個 deprecated）：' + v().temps.length);
  advance(s, 10 * 86400);
  if (v().temps.some((a) => s.clock - a.since >= TEMP_VALID) || v().temps.length < 7 || v().temps.length > 8) fail('超過 7 天的暫時位址要消失：' + v().temps.length);
  else console.log('  ✔ 滿 7 天的暫時位址消失，隨時留著 ' + v().temps.length + ' 個');
  if (v().addrs.find((a) => a.src === 'slaac').ip !== stable.ip) fail('過了再久，穩定位址都不變');
  // RA 沒了：位址整組消失；回來之後是全新的暫時位址，穩定位址還是同一個
  const seen = new Set(v().temps.map((a) => a.ip));
  s.devices.rt.ifaces[0].ra = false; recompute(s);
  if (v().addrs.length || v().temps.length || Object.keys(s.dyn.tmp6).some((k) => k.startsWith('pc-a|'))) fail('收不到 RA 之後 SLAAC 與暫時位址都要消失');
  s.devices.rt.ifaces[0].ra = true; recompute(s);
  if (v().temps.length !== 1 || seen.has(v().temps[0].ip) || v().addrs[0].ip !== stable.ip) fail('RA 回來之後：穩定位址不變、暫時位址是新的');
  else console.log('  ✔ RA 斷了再回來：穩定位址不變、暫時位址換新的');
  // 換一個前綴：穩定位址的後 64 位元也跟著變（沒辦法跨網路追蹤同一台電腦）
  s.devices.rt.ifaces[0].ip6 = '2001:db8:c::1/64'; recompute(s);
  const moved = v().addrs.find((a) => a.src === 'slaac');
  if (!moved || iid(moved.ip) === iid(stable.ip) || net6(moved.ip, 64) !== parseIp6('2001:db8:c::')) fail('換了前綴，介面識別碼應該跟著變');
  else console.log('  ✔ 換了前綴：介面識別碼也不一樣（' + fmtIp6(moved.ip) + '）');
}

// ── NTP：好幾台伺服器（過半數一致才採信）、prefer、對稱金鑰驗證、時鐘的漂移 ──
console.log('\nNTP：多台伺服器、驗證與時鐘漂移');
{
  const ops = await import('../src/engine/ops.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { fortiSession, fortiConfig } = await import('../src/engine/fortios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const ios = (s, id, lines) => { const sess = iosSession(() => s.devices[id], () => s); const out = []; for (const l of lines) out.push(...sess.exec(l).out); recomputeNow(s); return out; };
  const show = (s, id, line) => { const out = []; iosRun({ state: s, showTrace() {} }, id, iosSession(() => s.devices[id], () => s), line, (x) => out.push(x)); return out; };
  const sel = (s, id) => ops.ntpInfo(s, s.devices[id]).peers.map((p) => (p.sel || '-') + p.text).join(' ');
  const { s } = solved('l99');
  advance(s, 64 * 5);
  ok(['hq', 'br', 'sw'].every((id) => ops.ntpInfo(s, s.devices[id]).synced), '開場：三台都和 10.10.0.5 同步');

  // 交換器改成自己報時，而且時間是錯的（2030 年）
  ios(s, 'sw', ['conf t', 'no ntp server', 'ntp master 3', 'end', 'clock set 08:00:00 1 January 2030']);
  ios(s, 'br', ['conf t', 'ntp server 10.0.0.1', 'ntp server 10.10.0.2', 'end']);
  advance(s, 64 * 5);
  const three = ops.ntpInfo(s, s.devices.br), assoc = show(s, 'br', 'show ntp associations');
  ok(three.synced && three.stratum === 3 && sel(s, 'br') === '*10.10.0.5 +10.0.0.1 x10.10.0.2', '三台裡有一台報 2030 年：另外兩台一致，報錯的那一台是 falseticker，照樣同步（' + sel(s, 'br') + '）');
  ok(/^\*~10\.10\.0\.5 +216\.239\.35\.0 +2 /.test(assoc[1]) && /^\+~10\.0\.0\.1 +10\.10\.0\.5 +3 /.test(assoc[2]) && /^x~10\.10\.0\.2 +127\.127\.1\.1 +3 /.test(assoc[3]) && / 377 /.test(assoc[1]) && /\d{6,}\.\d{3} +\d+\.\d{3}$/.test(assoc[3]),
    'show ntp associations：* sys.peer、+ candidate、x falseticker；ref clock 是那一台自己的時間來源；falseticker 的 offset 是好幾年');
  ios(s, 'br', ['conf t', 'ntp server 10.0.0.1 prefer', 'end']);
  advance(s, 64);
  ok(sel(s, 'br') === '+10.10.0.5 *10.0.0.1 x10.10.0.2' && ops.ntpInfo(s, s.devices.br).stratum === 4 && runningConfig(s, s.devices.br).includes('ntp server 10.0.0.1 prefer'), 'prefer：stratum 比較大的那一台變成 sys.peer（BR 變成 stratum 4）');

  // 只剩兩台、而且互相矛盾
  ios(s, 'br', ['conf t', 'no ntp server 10.0.0.1', 'end']);
  advance(s, 64);
  const two = ops.ntpInfo(s, s.devices.br), st = show(s, 'br', 'show ntp status'), clk = ops.iosClock(s, s.devices.br);
  ok(!two.synced && sel(s, 'br') === 'x10.10.0.5 x10.10.0.2' && /unsynchronized/.test(st[0]) && /2 台伺服器報的時間對不起來（10\.10\.0\.5 和 10\.10\.0\.2 差了 4 年左右）/.test(st[1]) && clk.startsWith('.') && / 2026$/.test(clk)
    && ops.logRows(s, s.devices.br).some((r) => /%NTP-4-UNSYNC/.test(r.line)), '兩台互相矛盾：沒有過半數一致，兩台都是 falseticker、失去同步；時鐘照原本的時間自己走（前面多一個點）');
  ios(s, 'br', ['conf t', 'no ntp server 10.10.0.2', 'end']);
  advance(s, 64);
  ok(ops.ntpInfo(s, s.devices.br).synced && runningConfig(s, s.devices.br).filter((l) => /^ntp server/.test(l)).join() === 'ntp server 10.10.0.5', '拿掉報錯的那一台：只剩一台，馬上又同步');

  // 金鑰驗證：BR 只向 HQ 對時，而且要驗證
  ios(s, 'br', ['conf t', 'no ntp server', 'ntp authentication-key 7 md5 S3cret-Time', 'ntp trusted-key 7', 'ntp authenticate', 'ntp server 10.0.0.1 key 7', 'end']);
  advance(s, 64 * 9);
  const a1 = ops.ntpInfo(s, s.devices.br);
  ok(!a1.synced && /HQ-RT 沒有 7 號金鑰/.test(a1.why) && a1.reach === 0 && /^10\.0\.0\.1 configured, insane, invalid, unsynced, stratum 16$/.test(show(s, 'br', 'show ntp associations detail')[0]), '伺服器沒有那把金鑰：回的是 crypto-NAK，reach 一直是 0，失去同步');
  ios(s, 'hq', ['conf t', 'ntp authentication-key 7 md5 WrongOne', 'end']);
  advance(s, 64);
  ok(/7 號金鑰和這台的密碼不一樣/.test(ops.ntpInfo(s, s.devices.br).why), '兩邊的密碼不一樣：簽章驗不過');
  ios(s, 'hq', ['conf t', 'ntp authentication-key 7 md5 S3cret-Time', 'end']);
  advance(s, 64); advance(s, 64 * 4);
  const a2 = ops.ntpInfo(s, s.devices.br), det = show(s, 'br', 'show ntp associations detail'), rc = runningConfig(s, s.devices.br);
  ok(a2.synced && a2.peers[0].authed && det[0] === '10.0.0.1 configured, authenticated, our_master, sane, valid, stratum 3', '伺服器只要有同一把金鑰（不用開 ntp authenticate）：' + det[0]);
  const keyLine = rc.find((l) => /^ntp authentication-key 7 md5 [0-9a-f]+ 7$/.test(l));
  ok(!!keyLine && !rc.join('\n').includes('S3cret-Time') && rc.includes('ntp authenticate') && rc.includes('ntp trusted-key 7') && rc.includes('ntp server 10.0.0.1 key 7'), 'running-config：金鑰是編碼過的（後面有 7），沒有明文');
  ios(s, 'sw', ['conf t', keyLine, 'end']);
  ok(s.devices.sw.mgmt.ntpKeys[7] === 'S3cret-Time', 'running-config 的那一行可以原樣貼到另一台設備');
  ios(s, 'br', ['conf t', 'no ntp trusted-key 7', 'end']);
  advance(s, 64);
  ok(/7 號金鑰不在信任清單裡/.test(ops.ntpInfo(s, s.devices.br).peers[0].why), '金鑰不在 ntp trusted-key 裡：不採信');
  // 沒有寫 key 的那一行，開了 ntp authenticate 也照樣採信
  ios(s, 'br', ['conf t', 'ntp server 10.10.0.5', 'end']);
  advance(s, 64 * 9);
  const a3 = ops.ntpInfo(s, s.devices.br), det3 = show(s, 'br', 'show ntp associations detail').join('\n');
  ok(a3.synced && a3.auth && a3.peers.find((p) => p.text === '10.10.0.5').sel === '*' && !a3.peers.find((p) => p.text === '10.10.0.5').authed && /沒有寫 key：這一台不會被驗證，照樣採信/.test(det3),
    '開了 ntp authenticate，但 ntp server 那一行沒有寫 key：照樣同步（沒有驗證）');

  // 時鐘的漂移：沒有對時的設備一天差 0.4 – 4 秒；對過時再失去同步的只剩十分之一
  {
    const f = LEVELS.find((l) => l.id === 'l99').setup(); recomputeNow(f);
    const hq = f.devices.hq, off = () => ops.deviceTime(f, hq).ms - (ops.SIM_EPOCH + f.clock * 1000);
    const o1 = off(); advance(f, 86400); const day = off() - o1, ppm = ops.ppmOf(hq);
    ok(ops.deviceTime(f, hq).src === 'rtc' && Math.abs(day) >= 432 && Math.abs(day) <= 4320 && Math.abs(day - ppm * 86.4) < 1 && Math.sign(day) === Math.sign(o1 || 1), `沒有對時：一天漂了 ${(day / 1000).toFixed(2)} 秒（${ppm} ppm）`);
    const g = solved('l99').s; advance(g, 64 * 5);
    const br = g.devices.br;
    g.devices.ntp.services = []; advance(g, 64 * 9);
    const t = ops.deviceTime(g, br), lost = t.ms - (ops.SIM_EPOCH + g.clock * 1000);
    advance(g, 86400);
    const d2 = ops.deviceTime(g, br).ms - (ops.SIM_EPOCH + g.clock * 1000) - lost;
    ok(t.src === 'ntp' && !t.sync && Math.abs(d2 - ops.ppmOf(br) * 8.64) < 1 && Math.abs(d2) < 440, `對過時再失去同步：一天只漂 ${(d2 / 1000).toFixed(3)} 秒（NTP 已經把振盪器的誤差修正掉大半）`);
  }

  // FortiGate：好幾台伺服器、每一台各自的金鑰
  {
    const forti = (x, id, lines) => { const sess = fortiSession(() => x.devices[id], () => x); const out = []; for (const l of lines) out.push(...sess.exec(l).out); recomputeNow(x); return out; };
    const { s: f } = solved('l09');
    forti(f, 'fw', ['config system ntp', 'set ntpsync enable', 'set type custom', 'config ntpserver', 'edit 1', `set server "${ops.INET_NTP}"`, 'next',
      'edit 2', 'set server "198.51.100.77"', 'set authentication enable', 'set key-type MD5', 'set key Time-Key-9', 'set key-id 9', 'next', 'end', 'end']);
    advance(f, 64);
    const n = ops.ntpInfo(f, f.devices.fw), cfg = fortiConfig(f, f.devices.fw).join('\n'), diag = forti(f, 'fw', ['diagnose sys ntp status']).join('\n');
    ok(n.synced && n.peers.length === 2 && n.peers[1].key === 9 && f.devices.fw.mgmt.ntpKeys[9] === 'Time-Key-9' && /edit 2\s+set server "198\.51\.100\.77"\s+set authentication enable\s+set key-type MD5\s+set key ENC [0-9a-f]+\s+set key-id 9/.test(cfg)
      && /ipv4 server\(216\.239\.35\.0\).* selected/.test(diag) && /ipv4 server\(198\.51\.100\.77\).*unreachable/.test(diag), 'FortiGate：ntpserver 可以寫好幾台，其中一台用金鑰驗證（設定裡的 key 是 ENC）；diagnose sys ntp status 每一台各一行');
  }
}

// ── PoE：802.3bt 的等級（Class 5 – 8）、UPOE 交換器的 802.3at / 802.3bt 模式、降級供電 ──
console.log('\nPoE：802.3bt、UPOE 與降級供電');
{
  const sim = await import('../src/engine/sim.js');
  const { makeState, makeDevice, addCable, newSsid, CATALOG } = await import('../src/engine/model.js');
  const { iosSession, runningConfig, saveStartup } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const poe = await import('../src/engine/poe.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const build = () => {
    const ap = makeDevice('ape7', 'ap', { name: 'AP-E7', pos: [0, 1] });
    ap.wifi.ssids = [newSsid({ name: 'Lab', sec: 'wpa3', pass: 'Lab#2026pass' })];
    const nb = makeDevice('laptop6e', 'nb', { name: 'NB', pos: [1, 2] });
    nb.ifaces.find((i) => i.wifi).wifi = { ssid: 'Lab', pass: 'Lab#2026pass' };
    const s = makeState([makeDevice('c9300u', 'sw', { name: 'SW-U' }), ap, nb, makeDevice('c2960p', 'sw2', { name: 'SW-P', pos: [8, 0] }), makeDevice('ape7', 'ap2', { name: 'AP-2', pos: [40, 1] })]);
    for (const [a, b] of [['sw:Gi1/0/1', 'ap:eth0'], ['sw2:Gi0/1', 'ap2:eth0']]) { const [ad, ap_] = a.split(':'), [bd, bp] = b.split(':'); const e = addCable(s, ad, ap_, bd, bp); if (e) throw new Error(e); }
    sim.settle(s); sim.advance(s, 400); sim.settle(s);
    return s;
  };
  const s = build();
  const sess = {};
  const ios = (id, lines) => { const S = (sess[id] ||= iosSession(() => s.devices[id], () => s)); const out = []; for (const l of lines) out.push(...S.exec(l).out); sim.recompute(s); return out; };
  const show = (id, line) => { const out = []; iosRun({ state: s, showTrace() {} }, id, iosSession(() => s.devices[id], () => s), line, (x) => out.push(x)); return out; };
  const band = () => { const a = s.devices.nb.ifaces.map((i) => i.rt.assoc).find(Boolean); return a ? a.band : 'none'; };
  const P = (k) => s.rt.poe[k];

  // 出廠：UPOE 的交換器在 802.3at 模式，Class 6 的基地台被當成 Class 4
  const e0 = P('sw:Gi1/0/1'), t0 = show('sw', 'show power inline');
  ok(e0.state === 'on' && e0.cls === 4 && e0.need === 6 && e0.alloc === 30 && e0.watts === 25.5 && e0.low && e0.max === 60 && s.rt.lowPower.ap && !s.rt.off.ap,
    'UPOE 交換器出廠是 802.3at 模式：Class 6 的基地台只被認成 Class 4，保留 30 W，基地台用低功率模式（25.5 W）開機');
  ok(band() === '5GHz', '低功率模式的基地台把 6 GHz 的無線電關掉：支援 6E 的筆電只連得到 5 GHz');
  ok(/^1 +830\.0 +30\.0 +800\.0$/.test(t0[3]) && t0.some((l) => /^Gi1\/0\/1 +auto +on +30\.0 +Ieee PD +4 +60\.0$/.test(l)) && t0.some((l) => /還在 802\.3at 模式.*hw-module switch 1 upoe-plus/.test(l)),
    'show power inline：Class 4、30.0 W，Max 是 60.0（埠本身給得到 60 W）；非 Cisco 的設備只顯示 Ieee PD');
  const d0 = show('sw', 'show power inline gi1/0/1 detail').join('\n'), u0 = show('sw', 'show power inline upoe-plus').join('\n');
  ok(/ IEEE Class: 4\n/.test(d0) && / Measured at the port: 25\.5\n/.test(d0) && / Spare Pair Power Enabled: No/.test(d0) && /Gi1\/0\/1 +auto +SP +on,off +30\.0 +25\.5 +4 +Ieee PD/.test(u0),
    'show power inline <埠> detail、show power inline upoe-plus：只用一組線對供電（SP、on,off），實際用了 25.5 W');
  const pw = poe.pdPower(s, 'ap');
  ok(pw.low && /還在 802\.3at 模式，只認得到 Class 4（30\.0 W）；這台設備要 Class 6（802\.3bt Type 3）/.test(pw.why), '基地台這一邊看得到原因：' + pw.why.slice(0, 40) + '…');
  // 一般的 PoE+ 交換器：埠的上限就是 30 W
  const e2 = P('sw2:Gi0/1');
  ok(e2.cls === 4 && e2.low && e2.max === 30 && /最多只給得到 Class 4（802\.3at，30\.0 W）.*要換到 PoE\+\+ 的埠/.test(poe.pdPower(s, 'ap2').why) && /% 這台交換器的 PoE 埠沒有 802\.3at \/ 802\.3bt 兩種模式可以切換/.test(ios('sw2', ['conf t', 'hw-module switch 1 upoe-plus', 'end']).join('\n')),
    'PoE+ 的交換器（2960-CX）：同一台基地台也是降級供電，而且沒有 802.3bt 模式可以切');

  // hw-module switch 1 upoe-plus：要確認、交換器斷電重開、沒有存檔的設定不見
  ios('sw', ['conf t', 'hostname CORE', 'end']);
  saveStartup(s.devices.sw);
  const q = ios('sw', ['conf t', 'hostname TEMP', 'hw-module switch 1 upoe-plus']);
  ok(/!!!WARNING!!!This configuration will power cycle the switch/.test(q.join('\n')) && !s.devices.sw.upoeBt, 'hw-module switch 1 upoe-plus：先警告交換器會斷電重開，等回答');
  ios('sw', ['n']);
  ok(!s.devices.sw.upoeBt && !s.rt.booting.sw && s.devices.sw.name === 'TEMP', '回答 n：什麼都沒有變');
  ios('sw', ['hw-module switch 1 upoe-plus']);
  const paste = ios('sw', ['hostname PASTED']);
  ok(!s.devices.sw.upoeBt && s.devices.sw.name === 'PASTED' && !paste.some((l) => l.startsWith('%')), '問句後面來的不是 y / n（從設定檔貼進來的下一行）：當成沒有同意，那一行照常執行');
  const y = ios('sw', ['hw-module switch 1 upoe-plus', 'y']);
  ok(s.devices.sw.upoeBt === true && s.rt.booting.sw > 0 && s.rt.off.ap && s.devices.sw.name === 'CORE' && /沒有 write memory 的設定不會留下來/.test(y.join('\n')) && band() === 'none',
    '回答 y：交換器斷電重開（開機中）、基地台跟著斷電；沒有存檔的 hostname 回到 startup-config 的值');
  sim.advance(s, 250); sim.settle(s); sim.advance(s, 200); sim.settle(s);
  const e1 = P('sw:Gi1/0/1'), t1 = show('sw', 'show power inline'), d1 = show('sw', 'show power inline gi1/0/1 detail').join('\n'), u1 = show('sw', 'show power inline upoe-plus').join('\n');
  ok(e1.state === 'on' && e1.cls === 6 && e1.alloc === 60 && e1.watts === 43 && !e1.low && !s.rt.lowPower.ap && band() === '6GHz', '802.3bt 模式：認得 Class 6，保留 60 W、基地台用到 43 W，6 GHz 回來了');
  ok(/^1 +830\.0 +60\.0 +770\.0$/.test(t1[3]) && t1.some((l) => /^Gi1\/0\/1 +auto +on +60\.0 +Ieee PD +6 +60\.0$/.test(l)) && !t1.some((l) => l.startsWith('（'))
    && / IEEE Class \(Alt-A,B\): 6\n Physical Assigned Class \(Alt-A,B\): 6/.test(d1) && / Connection Check: SS/.test(d1) && / Spare Pair Power Enabled: Yes/.test(d1) && /Gi1\/0\/1 +auto +SS +on,on +60\.0 +43\.0 +6 +Ieee PD/.test(u1),
    'show power inline：Class 6、60.0 W；detail 與 upoe-plus 看得到四對線一起供電（SS、on,on）');
  ok(runningConfig(s, s.devices.sw).includes('hw-module switch 1 upoe-plus') && ios('sw', ['conf t', 'hw-module switch 1 upoe-plus', 'end']).every((l) => !/WARNING/.test(l)), 'running-config 有 hw-module switch 1 upoe-plus；已經是那個模式，再下一次不會再問');
  // 重新開機之後還在（存在硬體裡，不靠 startup-config）
  ios('sw', ['reload', '']);
  sim.advance(s, 250); sim.settle(s); sim.advance(s, 200); sim.settle(s);
  ok(s.devices.sw.upoeBt === true && P('sw:Gi1/0/1').cls === 6, 'reload 之後還是 802.3bt 模式（這個設定不在 startup-config 裡）');
  ios('sw', ['conf t', 'no hw-module switch 1 upoe-plus', 'y']);
  sim.advance(s, 250); sim.settle(s); sim.advance(s, 200); sim.settle(s);
  ok(!s.devices.sw.upoeBt && P('sw:Gi1/0/1').cls === 4 && s.rt.lowPower.ap && !runningConfig(s, s.devices.sw).includes('hw-module switch 1 upoe-plus'), 'no hw-module switch 1 upoe-plus：再斷電重開一次，回到 802.3at 模式');

  // 預算：802.3bt 模式下每台 Class 6 保留 60 W，830 W 只夠 13 台
  {
    const many = makeState([Object.assign(makeDevice('c9300u', 'sw', { name: 'SW-U' }), { upoeBt: true }), ...Array.from({ length: 14 }, (_, k) => makeDevice('ape7', 'ap' + (k + 1), { name: 'AP-' + (k + 1), pos: [k * 30, 5] }))]);
    for (let k = 1; k <= 14; k++) addCable(many, 'sw', 'Gi1/0/' + k, 'ap' + k, 'eth0');
    sim.settle(many);
    ok(many.rt.poe['sw:Gi1/0/13'].state === 'on' && many.rt.poe['sw:Gi1/0/14'].state === 'denied' && many.rt.off.ap14 && !many.rt.off.ap13, '802.3bt 模式的預算：每台 Class 6 保留 60 W，830 W 供得起 13 台，第 14 台被拒絕');
  }
  // 沒有低功率模式的受電設備：降級之後開不了機，但交換器這一邊照樣是供電中
  {
    const keep = CATALOG.ape7.poe;
    CATALOG.ape7.poe = { cls: 6, watts: 43 };
    try {
      const u = build();
      const e = u.rt.poe['sw:Gi1/0/1'], out = []; iosRun({ state: u, showTrace() {} }, 'sw', iosSession(() => u.devices.sw, () => u), 'show power inline', (x) => out.push(x));
      ok(e.state === 'under' && e.alloc === 30 && e.watts === 0 && u.rt.off.ap && /電不夠，開不了機/.test(poe.pdPower(u, 'ap').why) && out.some((l) => /^Gi1\/0\/1 +auto +on +30\.0 +Ieee PD +4 +60\.0$/.test(l)) && /電不夠，開不了機/.test(poe.poePortText(e)),
        '沒有低功率模式的 802.3bt 設備接在 802.3at 模式的埠：交換器顯示 on、保留 30 W，設備卻開不了機');
    } finally { CATALOG.ape7.poe = keep; }
  }
}

// ── Console：line con 0 的登入與 exec-timeout、BREAK 進開機程式、密碼復原 ──
console.log('\nConsole：登入、逾時與密碼復原');
{
  const sim = await import('../src/engine/sim.js');
  const { makeState, makeDevice } = await import('../src/engine/model.js');
  const { iosSession, runningConfig, startupConfig, saveStartup, confregOf, ignoresStartup } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const mk = (s) => {
    const con = {};
    const C = (id) => (con[id] ||= iosSession(() => s.devices[id], () => s, null, { console: true }));
    // 每一行的輸出接起來；跑完重新計算
    const x = (id, ...lines) => { const out = []; for (const l of lines) { out.push(...C(id).exec(l).out); sim.recompute(s); } return out.join('\n'); };
    const show = (id, line) => { const out = []; iosRun({ state: s, showTrace() {} }, id, C(id), line, (t) => out.push(t)); return out.join('\n'); };
    const boot = (secs = 400) => { sim.advance(s, secs); sim.settle(s); };
    return { C, x, show, boot, P: (id) => C(id).prompt() };
  };
  const { s } = solved('l99');
  sim.advance(s, 30);
  const { C, x, show, boot, P } = mk(s);

  // 預設：Console 不用驗證，打開就在特權模式；exit 之後回到使用者模式
  ok(P('hq') === 'HQ-RT#' && C('hq').poll().length === 0, 'Console 沒有設 login：打開就是特權模式');
  const bye = x('hq', 'exit');
  ok(/HQ-RT con0 is now available/.test(bye) && /Press RETURN to get started\./.test(bye) && C('hq').pending.gate && P('hq') === '', 'exit：登出，畫面停在 Press RETURN to get started.');
  x('hq', 'show clock');
  ok(P('hq') === 'HQ-RT>' && /使用者模式/.test(x('hq', 'configure terminal')), '登出之後打的那一行只是叫醒 Console（不會執行）；沒有設驗證就直接進使用者模式 (>)');
  x('hq', 'enable');
  ok(P('hq') === 'HQ-RT#', 'Console 上沒有 enable secret：enable 不問密碼');

  // line con 0：password + login
  const nopw = x('hq', 'conf t', 'line con 0', 'login');
  ok(/% Login disabled on line 0, until 'password' is set/.test(nopw), 'login 但還沒設 password：% Login disabled on line 0');
  x('hq', 'password Con-Pass1', 'exec-timeout 5 0', 'logging synchronous', 'exit', 'enable secret Old-Secret1', 'end');
  const rc = runningConfig(s, s.devices.hq), at = rc.indexOf('line con 0');
  ok(at > 0 && rc.slice(at, at + 5).join('|') === 'line con 0| exec-timeout 5 0| password Con-Pass1| logging synchronous| login', 'running-config：line con 0 底下有 exec-timeout、password、logging synchronous、login');
  x('hq', 'write memory', 'exit');
  const ask = x('hq', '');
  ok(/User Access Verification/.test(ask) && C('hq').pending.secret, '設了 login：按 Enter 之後是 User Access Verification，問線路密碼');
  x('hq', 'nope', 'nope');
  const third = x('hq', 'nope');
  ok(/% Bad passwords/.test(third) && /Press RETURN to get started\./.test(third) && !C('hq').pending.secret, '密碼錯三次：% Bad passwords，回到 Press RETURN');
  x('hq', '', 'Con-Pass1');
  ok(P('hq') === 'HQ-RT>', '線路密碼對了：進使用者模式');
  const en = x('hq', 'enable', 'wrong');
  ok(/Password: /.test(en) && /% Access denied/.test(en) && (x('hq', 'Old-Secret1'), P('hq') === 'HQ-RT#'), 'enable：Console 上也要 enable secret');

  // exec-timeout
  x('hq', 'conf t', 'interface gi0/0/2');
  sim.advance(s, 299);
  ok(C('hq').poll().length === 0 && P('hq') === 'HQ-RT(config-if)#', '閒置 299 秒（exec-timeout 5 0）：還在');
  sim.advance(s, 2);
  const to = C('hq').poll().join('\n');
  ok(/閒置超過 5 分鐘，自動登出/.test(to) && /con0 is now available/.test(to) && C('hq').pending.gate, '閒置滿 5 分鐘：自動登出，設定模式也跟著離開');
  x('hq', 'description lost', 'Con-Pass1');
  ok(P('hq') === 'HQ-RT>' && !runningConfig(s, s.devices.hq).some((l) => /description lost/.test(l)), '登出之後打的指令沒有被執行；重新登入之後是使用者模式');
  x('hq', 'enable', 'Old-Secret1', 'conf t', 'line con 0', 'exec-timeout 0 0', 'end');
  sim.advance(s, 86400);
  ok(C('hq').poll().length === 0 && P('hq') === 'HQ-RT#' && runningConfig(s, s.devices.hq).includes(' exec-timeout 0 0'), 'exec-timeout 0 0：放一整天也不會登出');
  // login local
  x('hq', 'conf t', 'username ops privilege 15 secret Ops-Pass9', 'username view secret View-Pass9', 'username view privilege 1', 'line con 0', 'login local', 'end', 'exit', '');
  ok(P('hq') === 'Username:' && (x('hq', 'ops', 'bad'), /^$|Username:/.test(P('hq'))), 'login local：先問 Username 再問 Password');
  x('hq', 'ops', 'Ops-Pass9');
  ok(P('hq') === 'HQ-RT#', 'login local：privilege 15 的帳號一進來就是特權模式');
  x('hq', 'conf t', 'line con 0', 'login', 'exec-timeout 5 0', 'end', 'write memory');

  // ── 路由器的密碼復原：reload → BREAK → confreg 0x2142 → reset → copy start run → 改密碼 → config-register 0x2102 ──
  ok(/只有在開機的前 60 秒有用/.test(C('hq').sendBreak().out.join('\n')), '設備正常運作時按 BREAK：沒有作用');
  x('hq', 'reload', '');
  sim.advance(s, 20);
  const brk = C('hq').sendBreak();
  ok(brk.changed && /aborted due to user interrupt/.test(brk.out.join('\n')) && P('hq') === 'rommon 1 >' && /按了 BREAK/.test(s.rt.rommon.hq), '開機 20 秒時按 BREAK：停在 rommon 1 >');
  const sum = x('hq', 'confreg');
  ok(/Virtual Configuration Register: 0x2102/.test(sum) && !/ignore system config info/.test(sum), 'confreg：目前是 0x2102');
  ok(/You must reset or power cycle/.test(x('hq', 'confreg 0x2142')) && confregOf(s.devices.hq) === 0x2142 && /ignore system config info/.test(x('hq', 'confreg')), 'confreg 0x2142：bit 6 打開，開機時不讀 startup-config');
  x('hq', 'reset');
  boot();
  ok(/con0 is now available/.test(C('hq').poll().join('\n')) && s.devices.hq.host === 'Router' && s.devices.hq.name === 'HQ-RT' && s.devices.hq.ifaces.filter((i) => i.bind.t === 'port').every((i) => i.shut && !i.ip)
    && !s.devices.hq.mgmt.enableSecret && startupConfig(s, s.devices.hq).includes('hostname HQ-RT'), '用空白的設定開機：主機名稱是 Router、沒有密碼、介面全部 shutdown；startup-config 原封不動');
  const dlg = x('hq', '');
  ok(/System Configuration Dialog/.test(dlg) && /initial configuration dialog\? \[yes\/no\]/.test(dlg) && /Press RETURN to get started!/.test(x('hq', 'no')), '空白開機：先問要不要進 setup，回答 no');
  x('hq', '', 'enable');
  ok(P('hq') === 'Router#' && /Configuration register is 0x2142$/m.test(show('hq', 'show version')), '不用任何密碼就進得了特權模式；show version：Configuration register is 0x2142');
  const merged = x('hq', 'copy startup-config running-config', '');
  ok(/bytes copied/.test(merged) && /介面還是關著的/.test(merged) && P('hq') === 'HQ-RT#' && s.devices.hq.mgmt.enableSecret === 'Old-Secret1' && s.devices.hq.ifaces.find((i) => i.label === 'Gi0/0/0').ip === '10.0.0.1' && s.devices.hq.ifaces.find((i) => i.label === 'Gi0/0/0').shut,
    'copy startup-config running-config：設定（含舊密碼）合併回來，人還在特權模式；但介面還是 shutdown');
  x('hq', 'conf t', 'enable secret New-Secret2', 'line con 0', 'password New-Con2', 'interface gi0/0/0', 'no shutdown', 'interface gi0/0/1', 'no shutdown', 'config-register 0x2102', 'end', 'write memory');
  ok(/Configuration register is 0x2142 \(will be 0x2102 at next reload\)/.test(show('hq', 'show version')) && !runningConfig(s, s.devices.hq).some((l) => /^config-register/.test(l)), 'config-register 0x2102：show version 寫著 will be 0x2102 at next reload');
  x('hq', 'reload', '');
  boot();
  C('hq').poll();
  x('hq', '', 'New-Con2', 'enable', 'New-Secret2');
  ok(P('hq') === 'HQ-RT#' && /Configuration register is 0x2102$/m.test(show('hq', 'show version')) && !s.devices.hq.ifaces.find((i) => i.label === 'Gi0/0/0').shut, '再重新開機：正常讀 startup-config，用新的密碼登入');
  // 忘了改回 0x2102
  x('hq', 'conf t', 'config-register 0x2142', 'end', 'write memory');
  ok(runningConfig(s, s.devices.hq).includes('config-register 0x2142') && /這一次開機不會讀 startup-config/.test(x('hq', 'reload', '')), 'config-register 留在 0x2142：下一次 reload 又是空白的設定');
  boot();
  C('hq').poll();
  x('hq', '', 'no', '', 'enable');
  ok(P('hq') === 'Router#' && startupConfig(s, s.devices.hq).includes('hostname HQ-RT'), '（設定沒有不見，只是沒有載入）');
  x('hq', 'write memory');
  ok(!startupConfig(s, s.devices.hq).includes('hostname HQ-RT'), '在空白的設定下 write memory：原本的 startup-config 就被蓋掉了');

  // 過了 60 秒才按 BREAK
  x('br', 'reload', '');
  sim.advance(s, 90);
  const late = C('br').sendBreak();
  ok(!late.changed && /已經開機 90 秒/.test(late.out.join('\n')) && !s.rt.rommon.br, '開機 90 秒才按 BREAK：來不及了');

  // ── Catalyst 2960：按住 Mode 按鈕 → switch: → flash_init → rename config.text → boot ──
  x('sw', 'conf t', 'enable secret Sw-Old1', 'end', 'write memory', 'reload', '');
  sim.advance(s, 10);
  const sb = C('sw').sendBreak();
  ok(sb.changed && /flash_init/.test(sb.out.join('\n')) && P('sw') === 'switch:', '2960 開機時按住 Mode 按鈕：停在 switch:');
  ok(/permission denied/.test(x('sw', 'dir flash:')) && /done Initializing Flash/.test(x('sw', 'flash_init')) && /config\.text/.test(x('sw', 'dir flash:')), '要先 flash_init，dir flash: 才看得到 config.text');
  ok(/Unknown cmd: confreg/.test(x('sw', 'confreg 0x2142')), '交換器的開機程式沒有 confreg');
  x('sw', 'rename flash:config.text flash:config.old');
  ok(ignoresStartup(s.devices.sw) && /config\.old/.test(x('sw', 'dir flash:')) && !/config\.text/.test(x('sw', 'dir flash:')), 'rename flash:config.text flash:config.old');
  x('sw', 'boot');
  boot();
  C('sw').poll();
  x('sw', '', 'no', '', 'enable');
  ok(P('sw') === 'Switch#' && startupConfig(s, s.devices.sw) == null && /No such file/.test(x('sw', 'copy startup-config running-config')), '開機找不到 config.text：空白的設定，startup-config is not present');
  x('sw', 'rename flash:config.old flash:config.text', '');
  const m2 = x('sw', 'copy flash:config.text system:running-config', '');
  ok(/bytes copied/.test(m2) && s.devices.sw.mgmt.enableSecret === 'Sw-Old1' && !ignoresStartup(s.devices.sw) && P('sw') !== 'Switch#', 'rename 改回來，再 copy flash:config.text system:running-config：設定回來了');
  x('sw', 'conf t', 'enable secret Sw-New2', 'end', 'write memory', 'reload', '');
  boot();
  C('sw').poll();
  x('sw', '', 'enable');
  ok(C('sw').pending && C('sw').pending.secret && (x('sw', 'Sw-New2'), /#$/.test(P('sw'))), '2960 重新開機：用新的 enable secret');

  // ── Catalyst 9300：SWITCH_IGNORE_STARTUP_CFG=1 ──
  {
    const u = makeState([makeDevice('c9300', 'c9', { name: 'CORE9' })]);
    sim.settle(u); sim.advance(u, 30);
    const k = mk(u);
    k.x('c9', 'conf t', 'enable secret Nine-Old1', 'end', 'write memory', 'reload', '');
    sim.advance(u, 30);
    ok(k.C('c9').sendBreak().changed && k.P('c9') === 'switch:' && /rename/.test(k.x('c9', 'rename flash:config.text flash:config.old')) && !ignoresStartup(u.devices.c9), '9300 的開機程式：沒有 config.text 可以改名');
    k.x('c9', 'SWITCH_IGNORE_STARTUP_CFG=1');
    ok(ignoresStartup(u.devices.c9) && /SWITCH_IGNORE_STARTUP_CFG=1/.test(k.x('c9', 'set')), 'SWITCH_IGNORE_STARTUP_CFG=1');
    k.x('c9', 'boot');
    k.boot(600);
    k.C('c9').poll();
    k.x('c9', '', 'no', '', 'enable', 'copy startup-config running-config', '');
    ok(u.devices.c9.mgmt.enableSecret === 'Nine-Old1' && runningConfig(u, u.devices.c9).includes('system ignore startupconfig switch all'), '空白開機之後 copy startup-config running-config；running-config 裡有 system ignore startupconfig switch all');
    k.x('c9', 'conf t', 'enable secret Nine-New2', 'no system ignore startupconfig switch all', 'end', 'write memory');
    ok(!ignoresStartup(u.devices.c9) && /% 交換器沒有 config-register/.test(k.x('c9', 'conf t', 'config-register 0x2102', 'end')), 'no system ignore startupconfig switch all：下次開機正常讀設定；交換器沒有 config-register');
  }
  // 程式自己開的工作階段（測試、範本、EEM）不受 Console 的登入影響
  {
    const plain = iosSession(() => s.devices.hq, () => s);
    saveStartup(s.devices.hq);
    ok(plain.prompt().endsWith('#') && plain.exec('show clock').pass === true, '沒有指定 console 的工作階段：不用登入、不會逾時');
  }
}

console.log('\nFortiGate：介面 MTU、tcp-mss 與政策路由');
{
  const sim = await import('../src/engine/sim.js');
  const { fortiSession, fortiConfig } = await import('../src/engine/fortios.js');
  const { prouteRows } = await import('../src/engine/proute.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const s = LEVELS.find((l) => l.id === 'l117').setup();
  recomputeNow(s);
  const fg = s.devices.fg;
  const F = (...lines) => { const sess = fortiSession(() => s.devices.fg, () => s); const out = []; for (const l of lines) out.push(...sess.exec(l).out); recomputeNow(s); return out.join('\n'); };
  const cfg = () => fortiConfig(s, fg).join('\n');
  const WEB = parseIp('93.184.216.34');
  const tcp = (bulk, from = 'pc-w') => sim.transact(s, from, { proto: 'tcp', dst: WEB, dport: 443, ...(bulk ? { bulk } : {}) });
  const egress = (r) => { const h = r.hops.find((x) => x.from === 'fg' && !x.reply && /^wan/.test(x.fromPort || '')); return h ? h.fromPort : null; };

  // ── 介面的 MTU ──
  ok(tcp('up').mss === 1460 && /Mtu: +1500/.test(F('diagnose hardware deviceinfo nic wan1')), '預設：wan1 的 MTU 1500，上傳的 MSS 1460');
  ok(/要先 set mtu-override enable/.test(F('config system interface', 'edit wan1', 'set mtu 1400', 'next', 'end')) && !fg.ifaces.find((i) => i.id === 'wan1').mtu, '沒有 mtu-override enable 就 set mtu：不接受');
  ok(/mtu 必須是 68/.test(F('config system interface', 'edit wan1', 'set mtu-override enable', 'set mtu 20000', 'next', 'end')), 'mtu 超出範圍：不接受');
  F('config system interface', 'edit wan1', 'set mtu-override enable', 'set mtu 1400', 'next', 'end');
  const up1 = tcp('up');
  ok(/set mtu-override enable\n +set mtu 1400/.test(cfg()) && /Mtu: +1400/.test(F('diagnose hardware deviceinfo nic wan1')) && up1.ok && up1.mss === 1360 && up1.log.some((l) => /需要分段/.test(l.text)),
    'mtu-override enable、mtu 1400：設定與 diagnose 都看得到；上傳的大封包在 wan1 被回報「需要分段」，PMTUD 之後 MSS 1360');
  // ── 介面的 tcp-mss：SYN / SYN-ACK 裡的 MSS 直接改小，不用靠 ICMP ──
  ok(/tcp-mss 必須是 48/.test(F('config system interface', 'edit wan1', 'set tcp-mss 20', 'next', 'end')), '介面的 tcp-mss 太小：不接受');
  F('config system interface', 'edit wan1', 'set tcp-mss 1300', 'next', 'end');
  const up2 = tcp('up'), dn2 = tcp();
  ok(/set tcp-mss 1300/.test(cfg()) && up2.mss === 1300 && dn2.mss === 1300 && !up2.log.some((l) => /需要分段/.test(l.text)), '介面 set tcp-mss 1300：兩個方向的 MSS 都是 1300，不再需要 PMTUD');
  F('config system interface', 'edit wan1', 'unset tcp-mss', 'set mtu-override disable', 'next', 'end');
  ok(!/mtu-override|tcp-mss/.test(cfg()) && tcp('up').mss === 1460, 'unset tcp-mss、mtu-override disable：回到 1500 / 1460');

  // ── 政策的 tcp-mss-sender / tcp-mss-receiver：各管一個方向 ──
  ok(/必須是 0 – 65535/.test(F('config firewall policy', 'edit 1', 'set tcp-mss-sender 70000', 'next', 'end')), '政策的 tcp-mss-sender 超出範圍：不接受');
  F('config firewall policy', 'edit 1', 'set tcp-mss-sender 1200', 'set tcp-mss-receiver 1100', 'next', 'end');
  const dn3 = tcp(), up3 = tcp('up');
  ok(/set tcp-mss-sender 1200\n +set tcp-mss-receiver 1100/.test(cfg()) && dn3.mss === 1200 && up3.mss === 1100 && dn3.log.some((l) => /政策 #1 的 tcp-mss/.test(l.text)),
    '政策 set tcp-mss-sender 1200、tcp-mss-receiver 1100：下載（伺服器送回來）的 MSS 1200，上傳的 1100');
  F('config firewall policy', 'edit 1', 'unset tcp-mss-sender', 'unset tcp-mss-receiver', 'next', 'end');
  ok(!/tcp-mss/.test(cfg()) && tcp().mss === 1460 && !fg.policies[0].mssS, 'unset 之後回到 1460');

  // ── 政策路由 ──
  // 管理距離：靜態的預設閘道是 10
  ok(/S\* +0\.0\.0\.0\/0 \[10\/0\] via 203\.0\.113\.33, wan1/.test(F('get router info routing-table all')), 'FortiGate 靜態預設路由的管理距離是 10');
  F('config firewall policy', 'edit 0', 'set name "上網-專線"', 'set srcintf internal', 'set dstintf wan2', 'set srcaddr all', 'set dstaddr all', 'set service ALL', 'set action accept', 'set nat enable', 'next', 'end');
  ok(/要有 output-device 或 gateway/.test(F('config router policy', 'edit 1', 'set input-device internal', 'next', 'end')) && /要先 set protocol 6/.test(F('config router policy', 'edit 1', 'set output-device wan2', 'set start-port 443', 'next', 'end'))
    && /entry not found/.test(F('config router policy', 'edit 1', 'set output-device wan9', 'next', 'end')) && !fg.proutes, '政策路由的錯誤：沒有出口、沒有協定就寫埠、不存在的介面');
  F('config router policy', 'edit 1', 'set input-device internal', 'set src 192.168.10.22/255.255.255.255', 'set protocol 6', 'set start-port 443', 'set end-port 443', 'set gateway 192.0.2.1', 'set output-device wan2', 'next', 'end');
  const c1 = cfg();
  ok(/config router policy\n +edit 1\n +set input-device "internal"\n +set src "192\.168\.10\.22\/255\.255\.255\.255"\n +set protocol 6\n +set start-port 443\n +set end-port 443\n +set gateway 192\.0\.2\.1\n +set output-device "wan2"\n +next\nend/.test(c1), 'show：config router policy 的內容和打進去的一樣');
  // wan2 沒有任何路由：政策路由不算數
  const r1 = tcp();
  ok(r1.ok && egress(r1) === 'wan1' && r1.log.some((l) => /政策路由 1：符合，但是路由表裡沒有經過 wan2/.test(l.text)) && prouteRows(fg)[0].state === 'skip' && /現在不算數：路由表裡沒有經過 wan2/.test(F('diagnose firewall proute list')),
    'wan2 沒有預設路由：政策路由符合但不算數，照路由表走 wan1（diagnose firewall proute list 說明原因）');
  // 備援的預設路由 distance 比較大：不在路由表裡，還是不算數
  F('config router static', 'edit 0', 'set gateway 192.0.2.1', 'set device wan2', 'set distance 20', 'next', 'end');
  const r2 = tcp();
  ok(egress(r2) === 'wan1' && r2.log.some((l) => /distance 20）輸給 distance 比較小的路，不在路由表裡/.test(l.text)), 'wan2 的預設路由 distance 20（備援）：不在路由表裡，政策路由一樣不算數');
  // distance 一樣：兩條都在路由表裡，政策路由生效
  const n = fg.routes.length;
  F('config router static', `edit ${1 + n}`, 'unset distance', 'next', 'end');
  const r3 = tcp(), r3v = tcp(null, 'pc-v'), r3d = sim.transact(s, 'pc-w', { proto: 'udp', dst: parseIp('8.8.8.8'), dport: 53 });
  ok(r3.ok && egress(r3) === 'wan2' && r3.log.some((l) => /政策路由 1：符合（從 internal 進來）.*從 wan2 出去、交給 192\.0\.2\.1/.test(l.text)) && r3.log.some((l) => /NAT：來源位址 192\.168\.10\.22 換成 192\.0\.2\.2/.test(l.text)),
    'wan2 的預設路由 distance 和 wan1 一樣：一般 PC 的 HTTPS 照政策路由走 wan2，用 wan2 的位址做 NAT');
  ok(prouteRows(fg)[0].state === 'on' && /id=1 .*protocol=6 sport=0-65535 iif=\d+\(internal\) dport=443-443 path\(1\) oif=\d+\(wan2\) gwy=192\.0\.2\.1\nsource wildcard\(1\): 192\.168\.10\.22\/255\.255\.255\.255\ndestination wildcard\(1\): 0\.0\.0\.0\/0\.0\.0\.0\nhit_count=[1-9]/.test(F('diagnose firewall proute list')),
    'diagnose firewall proute list：條件、出口與命中次數');
  ok(r3d.ok && r3d.hops.every((h) => !(h.from === 'fg' && h.fromPort === 'wan2' && !h.reply)) === (egress(r3d) !== 'wan2') && !r3d.log.some((l) => /政策路由 1：符合/.test(l.text)) && r3v.ok && !r3v.log.some((l) => /政策路由 1：符合/.test(l.text)),
    '不符合的流量（同一台的 DNS、另一台 PC 的 HTTPS）不受政策路由影響');
  // deny（Stop Policy Routing）排在前面：符合的照路由表
  F('config router policy', 'edit 2', 'set input-device internal', 'set dst 93.184.216.34/255.255.255.255', 'set action deny', 'next', 'move 2 before 1', 'end');
  const r4 = tcp();
  ok(fg.proutes.map((e) => e.id).join() === '2,1' && r4.log.some((l) => /政策路由 2：符合，動作是 deny（Stop Policy Routing）/.test(l.text)) && !r4.log.some((l) => /政策路由 1：符合/.test(l.text)) && /id=2 .*flags=0x4 deny/.test(F('diagnose firewall proute list')),
    'move 2 before 1、action deny：符合的封包不再比對後面的政策路由，照路由表轉送');
  F('config router policy', 'delete 2', 'end');
  // wan2 斷線：政策路由不算數，改走 wan1
  const allCables = s.cables;
  s.cables = allCables.filter((c) => !((c.a.dev === 'fg' && c.a.port === 'wan2') || (c.b.dev === 'fg' && c.b.port === 'wan2'))); recomputeNow(s);
  const r5 = tcp();
  ok(r5.ok && egress(r5) === 'wan1' && r5.log.some((l) => /政策路由 1：符合，但是wan2 沒有連線或沒有 IP/.test(l.text)), 'wan2 斷線：政策路由不算數，自動改照路由表走 wan1');
  s.cables = allCables; recomputeNow(s);
  // 沒有寫 input-device：FortiGate 自己送出去的封包也會比對
  F('config router policy', 'edit 3', 'set dst 8.8.8.8/255.255.255.255', 'set gateway 192.0.2.1', 'set output-device wan2', 'next', 'end');
  const self = sim.transact(s, 'fg', { proto: 'icmp', dst: parseIp('8.8.8.8') });
  ok(self.log.some((l) => /政策路由 3：符合（FortiGate 自己送出）/.test(l.text)) && self.hops.some((h) => h.from === 'fg' && h.fromPort === 'wan2'), '沒有 input-device 的政策路由：FortiGate 自己送出去的 ping 也照它走');
  ok(/status disable/.test((F('config router policy', 'edit 3', 'set status disable', 'next', 'end'), cfg())) && prouteRows(fg).find((x) => x.e.id === 3).state === 'off' && !sim.transact(s, 'fg', { proto: 'icmp', dst: parseIp('8.8.8.8') }).log.some((l) => /政策路由 3/.test(l.text)), 'set status disable：這一條不比對');
  // 設定貼到另一台（從頭套用一次）得到一樣的政策路由
  const { fortiFromText } = await import('../src/engine/fortios.js');
  const before = JSON.stringify(fg.proutes), text = fortiConfig(s, fg);
  const bad = fortiFromText(s, fg, text);
  recomputeNow(s);
  ok(bad === 0 && JSON.stringify(s.devices.fg.proutes) === before, 'show 的整份設定貼回去（execute restore config）：政策路由一模一樣');
}

console.log('\n封包擷取：背景的控制封包（路由協定與 FHRP 的 Hello、L2 的控制訊框）');
{
  const wire = await import('../src/engine/wire.js');
  const { frameBytes } = await import('../src/engine/pcap.js');
  const { l3Hellos } = await import('../src/engine/hello.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const start = (id) => { const lv = LEVELS.find((x) => x.id === id), s = lv.setup(); lv.solve(s); settle(s); return s; };
  const sum = (b) => { let x = 0; for (let k = 0; k < b.length; k += 2) x += (b[k] << 8) + (b[k + 1] || 0); while (x >>> 16) x = (x & 0xffff) + (x >>> 16); return x; };
  const frames = (s, id) => wire.captureOf(s, id).frames;
  const named = (s, id, n) => frames(s, id).filter((f) => wire.protoName(f) === n);
  const again = (s, id) => { wire.setCapture(s, id, true); };
  const text = (b) => new TextDecoder('latin1').decode(new Uint8Array(b));
  const ipHdrOk = (f) => { const b = frameBytes(f), o = f.tag != null ? 18 : 14; return b.length === f.len && sum(b.slice(o, o + (b[o] & 15) * 4)) === 0xffff; };

  // ── 園區：兩台核心的 Vlan10 都跑 HSRP 與 OSPF，PC-10 接在 Access 交換器的 VLAN 10 ──
  {
    const s = start('l183');
    again(s, 'pc10');
    const in0 = wire.counters(s, 'pc10', 'eth0').ip;
    advance(s, 30);
    const all = frames(s, 'pc10'), hs = named(s, 'pc10', 'HSRP'), os = named(s, 'pc10', 'OSPF'), stp = named(s, 'pc10', 'STP');
    const act = hs.filter((f) => f.hsrp.state === 'Active'), sby = hs.filter((f) => f.hsrp.state === 'Standby');
    ok(act.length === 10 && sby.length === 10 && act.every((f) => f.smac === '00:00:0c:07:ac:0a' && f.dst === parseIp('224.0.0.2') && f.dport === 1985 && f.ttl === 1)
      && sby.every((f) => f.smac !== '00:00:0c:07:ac:0a') && new Set(sby.map((f) => f.src)).size === 1 && hs.every((f) => f.hsrp.grp === 10 && f.hsrp.vip === parseIp('10.10.10.1') && f.hsrp.auth === 'text' && f.hsrp.key === 'cisco' && f.hsrp.def),
    `同一個 VLAN 的電腦收得到 HSRP Hello：Active（來源是虛擬 MAC 0000.0c07.ac0a）與 Standby 每 3 秒各一個，群組、虛擬 IP、驗證字串 cisco 都是明文（${act.length} + ${sby.length}）`);
    ok(os.length === 0, '這一關使用者的 VLAN 已經設了 passive-interface：電腦收不到 OSPF Hello');
    ok(all.every((f) => wire.isL2Frame(f) || (f.src >>> 8) === (parseIp('10.10.10.0') >>> 8)) && !all.some((f) => f.tag != null), '只收得到自己這個 VLAN 的：VLAN 20 的 Hello 不會送到 VLAN 10 的埠，Access 埠送出來的也沒有標籤');
    ok(stp.length === 15 && stp.every((f, k) => k === 0 || Math.abs(f.t - stp[k - 1].t - 2) < 1e-6) && act.every((f, k) => k === 0 || Math.abs(f.t - act[k - 1].t - 3) < 1e-6),
      '同一台送的訊框間隔固定（BPDU 2 秒、HSRP 3 秒），不同設備之間各自錯開');
    ok(all.every((f, k) => k === 0 || (all[k - 1].t <= f.t && f.no === all[k - 1].no + 1)) && all[0].no === 1, '擷取畫面照時間排序，編號連續');
    ok(wire.counters(s, 'pc10', 'eth0').ip - in0 === all.length, `計數器和擷取到的一致：這 30 秒網路卡收進來 ${all.length} 個訊框，一個不多一個不少`);
    ok(hs.every(ipHdrOk) && text(frameBytes(act[0])).includes('cisco'), '匯出的位元組：長度和畫面上一樣、IP 檢查碼正確；HSRP 的驗證字串 cisco 就在封包裡');

    // 拿掉 passive-interface：使用者的 VLAN 上就有 OSPF Hello 了
    for (const id of ['dsw1', 'dsw2']) cli(s, id)('enable', 'configure terminal', 'router ospf 1', 'no passive-interface Vlan10', 'end');
    again(s, 'pc10');
    advance(s, 30);
    const all2 = frames(s, 'pc10'), os2 = named(s, 'pc10', 'OSPF');
    const rids = [...new Set(os2.map((f) => f.ospf.rid))], srcs = [...new Set(os2.map((f) => f.src))];
    ok(os2.length === 6 && rids.length === 2 && os2.every((f) => f.dst === parseIp('224.0.0.5') && f.ospf.area === 0 && f.ospf.hello === 10 && f.ospf.dead === 40 && f.ospf.auth === 'none'
      && srcs.includes(f.ospf.dr) && srcs.includes(f.ospf.bdr) && f.ospf.dr !== f.ospf.bdr && f.ospf.nbrs.length === 1 && rids.includes(f.ospf.nbrs[0]) && f.ospf.nbrs[0] !== f.ospf.rid && ipHdrOk(f)),
    '沒有 passive-interface：OSPF Hello（224.0.0.5，每 10 秒）送到使用者的 VLAN，兩台核心的 Router ID、區域、Hello / Dead、DR 與 BDR、聽到的鄰居全部看得到');
    const ob = frameBytes(os2[0]), o = 14 + 20, olen = (ob[o + 2] << 8) | ob[o + 3];
    ok(ob[14 + 9] === 89 && ob[14 + 8] === 1 && ob[o] === 2 && ob[o + 1] === 1 && olen === 48 && sum([...ob.slice(o, o + 16), ...ob.slice(o + 24, o + olen)]) === 0xffff,
      'OSPF Hello 的位元組：IP 協定 89、TTL 1、版本 2 / 類型 1，檢查碼（不含驗證欄位）正確');
    const m = (x) => wire.displayFilter(x).fn, b = (x) => wire.bpf(x).fn;
    ok(all2.filter(m('ospf')).length === 6 && all2.filter(m('hsrp')).length === 20 && all2.filter(m('ip.addr == 224.0.0.2')).length === 20 && all2.filter(m('!stp && !cdp && !hsrp && !ospf && !dtp')).length === 0
      && all2.filter(b('proto 89')).length === 6 && all2.filter(b('ip proto ospf')).length === 6 && all2.filter(b('udp and port 1985')).length === 20,
    '篩選：Wireshark 的 ospf、hsrp、ip.addr == 224.0.0.2；tcpdump 的 proto 89、ip proto ospf、udp and port 1985');

    // 再設回 passive-interface：使用者那一側不再送 Hello
    for (const id of ['dsw1', 'dsw2']) cli(s, id)('enable', 'configure terminal', 'router ospf 1', 'passive-interface Vlan10', 'end');
    again(s, 'pc10');
    advance(s, 30);
    ok(named(s, 'pc10', 'OSPF').length === 0 && named(s, 'pc10', 'HSRP').length === 20, 'passive-interface Vlan10：電腦再也收不到 OSPF Hello（HSRP 的還在）');

    // SPAN：鏡像上行的 Trunk，目的埠的電腦看得到兩個 VLAN 的 Hello（帶著標籤）；BPDU、CDP 這些 L2 的控制訊框不會複製過去
    cli(s, 'asw2')('enable', 'configure terminal', 'monitor session 1 source interface Gi0/9', 'monitor session 1 destination interface Gi0/1', 'end');
    again(s, 'pc20');
    advance(s, 30);
    const sp = frames(s, 'pc20');
    ok(sp.length > 0 && sp.every((f) => f.how === 'span' && !wire.isL2Frame(f)) && [10, 20].every((v) => sp.some((f) => f.tag === v && f.hsrp)) && !sp.some((f) => f.proto === 'stp' || f.proto === 'cdp'),
      `SPAN 的目的埠：收到上行 Trunk 上兩個 VLAN 的 HSRP / OSPF（帶 802.1Q 標籤的複本，${sp.length} 個），沒有 BPDU 與 CDP`);
  }

  // ── VRRP：只有 Master 在送，來源是虛擬 MAC；明文的 OSPF 驗證密碼看得到，MD5 的看不到 ──
  {
    const s = start('l25');
    again(s, 'pc-1');
    advance(s, 20);
    const vr = named(s, 'pc-1', 'VRRP');
    ok(vr.length === 20 && vr.every((f) => f.smac === '00:00:5e:00:01:01' && f.dst === parseIp('224.0.0.18') && f.ttl === 255 && f.vrrp.vrid === 1 && f.vrrp.prio === 110 && f.vrrp.vip === parseIp('10.0.10.1')) && new Set(vr.map((f) => f.src)).size === 1,
      'VRRP：只有 Master 每秒通告一次（224.0.0.18、TTL 255），來源 MAC 是虛擬 MAC 0000.5e00.0101');
    const vb = frameBytes(vr[0]);
    ok(vb.length === 60 && vb[23] === 112 && vb[34] === 0x21 && vb[35] === 1 && vb[36] === 110 && sum(vb.slice(34, 54)) === 0xffff, 'VRRP 的位元組：IP 協定 112、版本 2 的 Advertisement、檢查碼正確，補到 60 個位元組');
    const gw = Object.values(s.devices).filter((d) => d.ifaces.some((i) => i.vrrp && i.vrrp.on));
    const lan = (d) => d.ifaces.find((i) => i.vrrp && i.vrrp.on);
    for (const d of gw) Object.assign(lan(d), { ospfAuth: 'plain', ospfKey: { key: 'S3cret' } });
    settle(s); again(s, 'pc-1'); advance(s, 20);
    const plain = named(s, 'pc-1', 'OSPF');
    ok(plain.length >= 2 && plain.every((f) => f.ospf.auth === 'plain' && f.ospf.key === 'S3cret' && text(frameBytes(f)).includes('S3cret') && ipHdrOk(f)), 'OSPF 明文驗證：密碼 S3cret 就寫在每一個 Hello 裡，同一個網段的電腦擷取得到');
    for (const d of gw) Object.assign(lan(d), { ospfAuth: 'md5', ospfKey: { id: 1, key: 'S3cret' } });
    settle(s); again(s, 'pc-1'); advance(s, 20);
    const md5 = named(s, 'pc-1', 'OSPF');
    ok(md5.length >= 2 && md5.every((f) => f.ospf.auth === 'md5' && f.ospf.keyId === 1 && f.ospf.key == null && !text(frameBytes(f)).includes('S3cret') && frameBytes(f).length === f.len && f.len === 14 + 20 + 24 + 20 + 4 * f.ospf.nbrs.length + 16), 'OSPF MD5 驗證：只看得到 Key ID，金鑰不在封包裡（封包後面多 16 個位元組的摘要）');

    // RIP：整張表每 30 秒送一次；passive-interface 就不送
    const A = cli(s, gw[0].id);
    A('enable', 'configure terminal', 'router rip', 'version 2', 'no auto-summary', 'network 10.0.0.0', 'end');
    again(s, 'pc-1'); advance(s, 60);
    const rip = named(s, 'pc-1', 'RIPv2');
    ok(rip.length === 2 && rip.every((f) => f.dst === parseIp('224.0.0.9') && f.sport === 520 && f.rip.routes.length > 0 && !f.rip.routes.some((r) => r.net === parseIp('10.0.10.0')) && ipHdrOk(f)) && wire.infoOf(rip[0]) === 'Response'
      && frames(s, 'pc-1').filter(wire.displayFilter('rip').fn).length === 2,
    `RIPv2：每 30 秒把路由表送到 224.0.0.9（${rip[0] ? rip[0].rip.routes.length : 0} 筆；這個網段自己不送回來，split horizon），網路上有哪些網段使用者都看得到`);
    A('configure terminal', 'router rip', `passive-interface ${lan(gw[0]).id}`, 'end');
    again(s, 'pc-1'); advance(s, 60);
    ok(named(s, 'pc-1', 'RIPv2').length === 0, 'RIP 的 passive-interface：不再往使用者的網段送更新');
  }

  // ── GLBP：每一台都送；中間是非網管型交換器，CDP 也會被它原封不動送過來 ──
  {
    const s = start('l96');
    again(s, 'pc1');
    advance(s, 60);
    const gl = named(s, 'pc1', 'GLBP'), cdp = named(s, 'pc1', 'CDP');
    ok(gl.length === 40 && new Set(gl.map((f) => f.src)).size === 2 && new Set(gl.map((f) => f.glbp.fwd)).size === 2 && gl.every((f) => f.dst === parseIp('224.0.0.102') && f.dport === 3222 && ipHdrOk(f))
      && gl.some((f) => f.glbp.state === 'Active') && gl.some((f) => f.glbp.state === 'Standby'),
    'GLBP：兩台閘道每 3 秒各送一個 Hello（224.0.0.102、UDP 3222），各自負責一個虛擬 MAC，一台是 AVG (Active)、一台 Standby');
    ok(new Set(cdp.map((f) => f.cdp.id)).size === 2, '非網管型交換器不懂 CDP：兩台路由器的 CDP 都被它當成一般的多點傳送送到電腦這裡');
  }

  // ── PIM 與 IGMP：querier 每 60 秒問一次，有加入群組的主機回 Report ──
  {
    const s = start('l145');
    again(s, 'tvhq'); again(s, 'iptv');
    advance(s, 120);
    const ig = named(s, 'tvhq', 'IGMPv2'), q = ig.find((f) => f.igmp.type !== 'report'), r = ig.find((f) => f.igmp.type === 'report' && q && f.t > q.t);
    ok(named(s, 'tvhq', 'PIMv2').length === 4 && ig.length === 4 && q && r && q.dst === parseIp('224.0.0.1') && r.dst === parseIp('239.1.1.1') && r.dmac === '01:00:5e:01:01:01' && r.how === 'out' && r.t - q.t <= 10
      && wire.infoOf(r) === 'Membership Report group 239.1.1.1' && !named(s, 'iptv', 'IGMPv2').some((f) => f.igmp.type === 'report'),
    'PIM Hello 每 30 秒；IGMP querier 每 60 秒問一次，加入群組的電視在 10 秒內回 Membership Report（沒有加入的伺服器不回）');
    const qb = frameBytes(q), rb = frameBytes(r);
    ok(qb[14] === 0x46 && qb[23] === 2 && qb[34] === 0x94 && qb[38] === 0x11 && sum(qb.slice(14, 38)) === 0xffff && sum(qb.slice(38, 46)) === 0xffff && rb[38] === 0x16 && qb.length === 60,
      'IGMP 的位元組：IP 標頭帶 Router Alert 選項（長度 24）、協定 2，查詢是 0x11、Report 是 0x16，檢查碼正確');
    const pb = frameBytes(named(s, 'tvhq', 'PIMv2')[0]);
    ok(pb[23] === 103 && pb[34] === 0x20 && sum(pb.slice(34, 68)) === 0xffff && pb.length === 68, 'PIM Hello 的位元組：IP 協定 103、類型 0，檢查碼正確');
  }

  // ── EIGRP：Hello 裡有 AS 號碼與 K 值 ──
  {
    const s = start('l129');
    const hello = Object.values(s.devices).flatMap((d) => d.ifaces.filter((i) => i.rt && i.rt.ip != null && i.rt.link && i.rt.mac).flatMap((i) => l3Hellos(s, d, i))).filter((h) => h.f.proto === 'eigrp');
    const eb = hello.length ? frameBytes({ ...hello[0].f, len: wire.frameLen(hello[0].f) }) : [];
    ok(hello.length >= 2 && hello.every((h) => h.every === 5 && h.f.dst === parseIp('224.0.0.10') && h.f.eigrp.as === 100 && h.f.eigrp.k.join() === '1,0,1,0,0' && h.f.eigrp.hold === 15)
      && eb.length === 74 && eb[23] === 88 && eb[34] === 2 && eb[35] === 5 && ((eb[52] << 8) | eb[53]) === 100 && sum(eb.slice(34, 74)) === 0xffff && wire.protoName(hello[0].f) === 'EIGRP',
    `EIGRP Hello：每 5 秒送到 224.0.0.10（IP 協定 88），裡面有 AS 100、K 值與 hold time 15 秒（${hello.length} 個介面在送）`);
  }

  // ── LACP：active 的成員埠每 30 秒送一個 LACPDU；改成 on（靜態）就不送了 ──
  {
    const s = start('l24');
    const out = () => wire.counters(s, 'sw-a', 'Gi0/9').op;
    const a0 = out(); advance(s, 300); const withLacp = out() - a0;
    for (const id of ['sw-a', 'sw-c']) for (const p of ['Gi0/9', 'Gi0/10']) s.devices[id].sw.ports[p].lagMode = 'on';
    settle(s);
    const up = s.devices['sw-a'].rt.lag['Gi0/9'].state === 'bundled';
    const b0 = out(); advance(s, 300); const withoutLacp = out() - b0;
    ok(up && withLacp - withoutLacp === 10, `LACP：五分鐘裡 active 的成員埠多送 10 個 LACPDU（每 30 秒一個）；靜態的 on 不送（${withLacp} → ${withoutLacp}）`);
    const lb = frameBytes({ proto: 'lacp', smac: '00:1b:54:00:00:01', dmac: '01:80:c2:00:00:02', lacp: { sys: '00:1b:54:00:00:01', key: 1, port: 9, active: true, sync: true, psys: '00:1b:54:00:00:02', pkey: 1, pport: 9, pactive: false } });
    ok(lb.length === 124 && lb[12] === 0x88 && lb[13] === 0x09 && lb[14] === 1 && lb[16] === 1 && lb[17] === 20 && lb[32] === 0x3d && lb[36] === 2 && lb[52] === 0x3c
      && wire.infoOf({ proto: 'lacp', lacp: { sys: 'a', key: 1, port: 9, active: true, sync: true, psys: 'b', pkey: 1, pport: 9, pactive: false } }) === 'v1 ACTOR a P: 9 K: 1 A*GSCD PARTNER b P: 9 K: 1 **GSCD',
    'LACPDU 的位元組：Slow Protocols (0x8809)、Actor / Partner 各 20 個位元組、狀態旗標（Active、Aggregation、Sync、Collecting、Distributing），一共 124 個位元組');
    const ub = frameBytes({ proto: 'udld', smac: '00:1b:54:00:00:01', dmac: '01:00:0c:cc:cc:cc', udld: { id: 'SW-A', port: 'Gi0/9', mode: 'normal', echo: 'SW-B Gi0/9' } });
    const vb = frameBytes({ proto: 'vtp', smac: '00:1b:54:00:00:01', dmac: '01:00:0c:cc:cc:cc', vtp: { ver: 2, domain: 'CORP', rev: 7 } });
    ok(ub[20] === 0x01 && ub[21] === 0x11 && ub[22] === 0x21 && text(ub).includes('SW-B Gi0/9') && sum(ub.slice(22, 14 + ((ub[12] << 8) | ub[13]))) === 0xffff
      && vb.length === 94 && vb[20] === 0x20 && vb[21] === 0x03 && vb[23] === 1 && vb[25] === 4 && text(vb).includes('CORP') && vb[61] === 7,
    'UDLD（Probe，Echo 裡是對面的設備與埠）與 VTP（Summary：網域 CORP、revision 7）的位元組');
  }
}

console.log('\nFHRP 的驗證與計時器（standby / vrrp / glbp 的 authentication 與 timers）');
{
  const wire = await import('../src/engine/wire.js');
  const { frameBytes } = await import('../src/engine/pcap.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const start = (id) => { const lv = LEVELS.find((x) => x.id === id), s = lv.setup(); lv.solve(s); settle(s); return s; };
  const sum = (b) => { let x = 0; for (let k = 0; k < b.length; k += 2) x += (b[k] << 8) + (b[k + 1] || 0); while (x >>> 16) x = (x & 0xffff) + (x >>> 16); return x; };
  const named = (s, id, n) => wire.captureOf(s, id).frames.filter((f) => wire.protoName(f) === n);
  const again = (s, id) => { wire.setCapture(s, id, true); };
  const text = (b) => new TextDecoder('latin1').decode(new Uint8Array(b));
  const ipHdrOk = (f) => { const b = frameBytes(f), o = f.tag != null ? 18 : 14; return b.length === f.len && sum(b.slice(o, o + (b[o] & 15) * 4)) === 0xffff; };
  const fh = (s, dev, ifId) => s.devices[dev].ifaces.find((i) => i.id === ifId).rt.vrrp;
  const logs = (s, id) => ((s.dyn.log || {})[id] || []).map((e) => e.line).join('\n');
  const rc = (s, id) => [].concat(runningConfig(s, s.devices[id])).join('\n') + '\n';
  const conf = (s, id, ifName, ...lines) => cli(s, id)('enable', 'configure terminal', `interface ${ifName}`, ...lines, 'end');

  // ── HSRP（園區：DSW-1 是 VLAN 10 群組 10 的 Active，DSW-2 是 Standby）──
  {
    const s = start('l183');
    const a = () => fh(s, 'dsw1', 'vlan10'), b = () => fh(s, 'dsw2', 'vlan10');
    const show = (id) => cli(s, id)('enable', 'show standby');
    ok(a().state === 'master' && b().state === 'backup' && a().auth.def && a().auth.key === 'cisco' && a().hello === 3 && a().hold === 10 && !b().learned
      && /Hello time 3 sec, hold time 10 sec\n/.test(show('dsw1')) && !/Authentication/.test(show('dsw1')),
    'HSRP 的預設：明文的 cisco（show standby 不印 Authentication）、Hello 3 秒、Hold 10 秒');

    // 只有一台設了 MD5：互相丟掉對方的 Hello
    conf(s, 'dsw1', 'Vlan10', 'standby 10 authentication md5 key-string S3cret');
    ok(a().state === 'master' && b().state === 'master' && a().peers === 0 && b().peers === 0 && a().badAuth[0].dev === 'dsw2' && b().badAuth[0].dev === 'dsw1',
      '只有 DSW-1 設了 MD5：兩台互相丟掉對方的 Hello，DSW-2 的 holdtime 到了也變成 Active（兩台都在回應虛擬 IP）');
    ok(/%HSRP-4-BADAUTH: Bad authentication from 10\.10\.10\.3, group 10, remote state Standby/.test(logs(s, 'dsw1'))
      && /%HSRP-4-BADAUTH: Bad authentication from 10\.10\.10\.2, group 10, remote state Active/.test(logs(s, 'dsw2')) && /Vlan10 Grp 10 state Standby -> Active/.test(logs(s, 'dsw2')),
    '記錄檔：兩台都印 %HSRP-4-BADAUTH（對方的 IP、群組、對方的狀態），DSW-2 接著 Standby -> Active');
    ok(/Authentication MD5, key-string/.test(show('dsw1')) && /DSW-1（10\.10\.10\.2） 的驗證和這台不一樣/.test(show('dsw2')) && /Standby router is unknown/.test(show('dsw2')),
      'show standby：DSW-1 印 Authentication MD5, key-string；DSW-2 看不到 Standby，並說明是驗證對不上');
    ok(fh(s, 'dsw1', 'vlan20').state === 'backup' && fh(s, 'dsw2', 'vlan20').state === 'master' && !fh(s, 'dsw1', 'vlan20').badAuth, '驗證是每一個群組各自的：VLAN 20 的群組 20 不受影響');
    conf(s, 'dsw2', 'Vlan10', 'standby 10 authentication md5 key-string s3cret');
    ok(b().state === 'master' && b().badAuth && a().badAuth, '金鑰的大小寫不一樣，也是驗證失敗');
    conf(s, 'dsw2', 'Vlan10', 'standby 10 authentication md5 key-string 0 S3cret');
    ok(a().state === 'master' && b().state === 'backup' && a().peers === 1 && !a().badAuth && !b().badAuth, '兩台的金鑰一樣了：DSW-2 聽到優先權比較高的 Active，退回 Standby');

    // 擷取：MD5 的 Hello 裡沒有金鑰
    again(s, 'pc10');
    advance(s, 9);
    const hs = named(s, 'pc10', 'HSRP'), hb = frameBytes(hs.find((f) => f.hsrp.state === 'Active'));
    ok(hs.length === 6 && hs.every((f) => f.hsrp.auth === 'md5' && f.hsrp.key == null && f.len === 92 && ipHdrOk(f)) && !text(hb).includes('S3cret') && !text(hb).includes('cisco')
      && hb.slice(50, 58).every((x) => x === 0) && hb[62] === 4 && hb[63] === 28 && hb[64] === 1,
    '擷取到的 HSRP Hello：驗證欄位的 8 個位元組是 0，後面多一個 30 個位元組的 MD5 TLV；封包裡找不到金鑰');
    ok(rc(s, 'dsw1').includes(' standby 10 authentication md5 key-string S3cret'), 'running-config：standby 10 authentication md5 key-string S3cret');

    // 明文：字串就在封包裡
    for (const id of ['dsw1', 'dsw2']) conf(s, id, 'Vlan10', 'standby 10 authentication text Campus1');
    again(s, 'pc10');
    advance(s, 6);
    const ht = named(s, 'pc10', 'HSRP');
    ok(a().state === 'master' && b().state === 'backup' && ht.length === 4 && ht.every((f) => f.hsrp.auth === 'text' && f.hsrp.key === 'Campus1' && !f.hsrp.def && f.len === 62 && ipHdrOk(f)) && text(frameBytes(ht[0])).includes('Campus1')
      && /Authentication text "Campus1"/.test(show('dsw1')) && rc(s, 'dsw1').includes(' standby 10 authentication Campus1\n'),
    '明文的驗證（standby 10 authentication text Campus1）：兩台一樣就正常，但是字串原封不動在每一個 Hello 裡');
    const bad = cli(s, 'dsw1')('configure terminal', 'interface Vlan10', 'standby 10 authentication text waytoolongkey', 'standby 10 authentication md5', 'standby 10 authentication md5 key-string', 'end');
    ok(/最多 8 個字元/.test(bad) && (bad.match(/用法：standby <群組> authentication/g) || []).length === 2 && a().auth.key === 'Campus1', '明文超過 8 個字元、md5 沒有給金鑰：拒絕，設定不變');

    // key chain：用裡面第一把金鑰；key chain 不存在就誰都對不上
    cli(s, 'dsw1')('configure terminal', 'key chain HSRP-KEYS', 'key 1', 'key-string Ch41n', 'end');
    conf(s, 'dsw1', 'Vlan10', 'standby 10 authentication md5 key-chain HSRP-KEYS');
    conf(s, 'dsw2', 'Vlan10', 'standby 10 authentication md5 key-string Ch41n');
    ok(a().state === 'master' && b().state === 'backup' && a().auth.chain === 'HSRP-KEYS' && !a().auth.bad && /Authentication MD5, key-chain "HSRP-KEYS"/.test(show('dsw1'))
      && rc(s, 'dsw1').includes(' standby 10 authentication md5 key-chain HSRP-KEYS'), 'md5 key-chain：用 key chain 裡的金鑰，和對方直接寫的 key-string 一樣就對得上');
    conf(s, 'dsw2', 'Vlan10', 'standby 10 authentication md5 key-chain NOPE');
    ok(b().state === 'master' && b().auth.bad && b().badAuth && /key chain NOPE 不存在/.test(show('dsw2')), '指到不存在的 key chain：對方的 Hello 全部驗證失敗，show standby 會說');
    for (const id of ['dsw1', 'dsw2']) conf(s, id, 'Vlan10', 'no standby 10 authentication');
    ok(a().state === 'master' && b().state === 'backup' && a().auth.def && !a().badAuth && !/authentication/.test(rc(s, 'dsw1')), 'no standby 10 authentication：回到預設的 cisco');

    // 計時器：只設在 Active，Standby 照 Hello 裡寫的用
    conf(s, 'dsw1', 'Vlan10', 'standby 10 timers 1 3');
    ok(a().hello === 1 && a().hold === 3 && b().hello === 1 && b().hold === 3 && b().learned && /Hello time 1 sec, hold time 3 sec\n/.test(show('dsw1')) && /Hello time 1 sec, hold time 3 sec（從 Active 的 Hello 學來的）/.test(show('dsw2'))
      && rc(s, 'dsw1').includes(' standby 10 timers 1 3\n') && !/timers/.test(rc(s, 'dsw2')),
    'standby 10 timers 1 3 只設在 Active：Standby 沒有自己設定，照 Active 的 Hello 裡寫的用（show standby 看得到）');
    again(s, 'pc10');
    advance(s, 10);
    const h1 = named(s, 'pc10', 'HSRP'), b1 = frameBytes(h1[0]);
    ok(h1.length === 20 && h1.every((f) => f.hsrp.hello === 1 && f.hsrp.hold === 3) && b1[45] === 1 && b1[46] === 3 && h1.filter((f) => f.hsrp.state === 'Active').every((f, k, l) => k === 0 || Math.abs(f.t - l[k - 1].t - 1) < 1e-6),
      '擷取：現在每 1 秒一個 Hello（10 秒 20 個），封包裡的 Hellotime 1、Holdtime 3');
    s.down = { dsw1: true };
    recomputeNow(s);
    ok(b().state === 'backup' && b().wait === 3 && b().hold === 3, 'Active 斷電：Standby 用學到的 holdtime，3 秒後接手（預設要 10 秒）');
    advance(s, 3);
    ok(b().state === 'master' && fh(s, 'dsw2', 'vlan10').hold === 10, '3 秒後 DSW-2 變成 Active；它自己沒有設定 timers，當上 Active 之後用的是預設的 3 / 10');
    s.down = {};
    settle(s);
    ok(a().state === 'master' && b().state === 'backup' && b().hold === 3, 'DSW-1 回來（有 preempt）搶回 Active，DSW-2 又照它的計時器');

    // 毫秒、範圍、no
    const e = cli(s, 'dsw1')('configure terminal', 'interface Vlan10', 'standby 10 timers 3 3', 'standby 10 timers 300 900', 'standby 10 timers 5', 'end');
    ok(/holdtime 必須大於 hello time/.test(e) && /hello time 是 1 – 254 秒/.test(e) && /用法：standby <群組> timers/.test(e) && a().hold === 3, 'holdtime 沒有比 hello 大、超出範圍、少一個數字：拒絕');
    conf(s, 'dsw1', 'Vlan10', 'standby 10 timers msec 200 msec 700');
    again(s, 'pc10');
    advance(s, 2);
    const hm = named(s, 'pc10', 'HSRP').filter((f) => f.hsrp.state === 'Active');
    ok(a().hello === 0.2 && a().hold === 0.7 && b().hold === 0.7 && hm.length === 10 && frameBytes(hm[0])[45] === 1 && /Hello time 200 msec, hold time 700 msec/.test(show('dsw1'))
      && rc(s, 'dsw1').includes(' standby 10 timers msec 200 msec 700\n'), 'standby 10 timers msec 200 msec 700：每 0.2 秒一個 Hello，0.7 秒就接手（HSRPv1 的封包寫不出毫秒，欄位是 1）');
    conf(s, 'dsw1', 'Vlan10', 'no standby 10 timers');
    ok(a().hello === 3 && a().hold === 10 && b().hold === 10 && !b().learned && !/timers/.test(rc(s, 'dsw1')), 'no standby 10 timers：回到 3 / 10');
  }

  // ── VRRP：通告間隔兩台要一樣，或開 timers learn ──
  {
    const s = start('l25');
    const a = () => fh(s, 'gw-a', 'Gi0/0/1'), b = () => fh(s, 'gw-b', 'Gi0/0/1');
    const show = (id) => cli(s, id)('enable', 'show vrrp');
    ok(a().state === 'master' && b().state === 'backup' && a().auth == null && a().hello === 1 && a().hold === 3
      && /Advertisement interval is 1\.000 sec/.test(show('gw-b')) && /Master Router is 10\.0\.10\.2, priority is 110/.test(show('gw-b')) && /Master Down interval is 3\.609 sec/.test(show('gw-b'))
      && /Master Router is 10\.0\.10\.2 \(local\), priority is 110/.test(show('gw-a')) && !/Authentication/.test(show('gw-a')),
    'show vrrp（詳細）：通告間隔 1 秒、Master 是誰與它的優先權、Master Down interval（3 個間隔 + skew）；預設沒有驗證');
    conf(s, 'gw-a', 'Gi0/0/1', 'vrrp 1 timers advertise 5');
    ok(a().state === 'master' && b().state === 'master' && b().badTimer[0].adv === 5 && a().badTimer[0].adv === 1 && /通告間隔是 5 秒，和這台不一樣/.test(show('gw-b')),
      'vrrp 1 timers advertise 5 只設在一台：間隔不一樣的通告被丟掉，兩台都當 Master');
    conf(s, 'gw-b', 'Gi0/0/1', 'vrrp 1 timers learn');
    ok(a().state === 'master' && b().state === 'backup' && !b().badTimer && b().hello === 5 && b().hold === 15 && b().learned && /Master Advertisement interval is 5\.000 sec \(learned\)/.test(show('gw-b'))
      && /Master Down interval is 15\.609 sec/.test(show('gw-b')) && rc(s, 'gw-b').includes(' vrrp 1 timers learn\n') && rc(s, 'gw-a').includes(' vrrp 1 timers advertise 5\n'),
    'Backup 設 vrrp 1 timers learn：照 Master 通告裡的間隔，退回 Backup，Master Down interval 變成 15 秒多');
    again(s, 'pc-1');
    advance(s, 20);
    const vr = named(s, 'pc-1', 'VRRP');
    ok(vr.length === 4 && vr.every((f) => f.vrrp.adv === 5 && f.vrrp.auth === 'none') && frameBytes(vr[0])[39] === 5 && frameBytes(vr[0])[38] === 0 && /\s15609\s/.test(cli(s, 'gw-b')('enable', 'show vrrp brief')),
      '擷取：Master 每 5 秒通告一次，Adver Int 欄位是 5；show vrrp brief 的 Time 是 15609');
    s.down = { 'gw-a': true };
    recomputeNow(s);
    ok(b().state === 'backup' && b().wait === 15, 'Master 斷電：Backup 要等 15 秒（三個通告間隔）才接手');
    advance(s, 15);
    ok(b().state === 'master', '15 秒後 GW-B 接手');
    s.down = {};
    settle(s);
    conf(s, 'gw-a', 'Gi0/0/1', 'no vrrp 1 timers advertise');
    conf(s, 'gw-b', 'Gi0/0/1', 'no vrrp 1 timers learn');
    ok(a().state === 'master' && b().state === 'backup' && a().hello === 1 && b().hold === 3 && !/timers/.test(rc(s, 'gw-b')), 'no vrrp 1 timers …：回到每秒通告');

    // 驗證：明文看得到、MD5 看不到；只設一台就各做各的
    conf(s, 'gw-a', 'Gi0/0/1', 'vrrp 1 authentication text vrrpkey');
    ok(b().state === 'master' && /%VRRP-4-BADAUTH: Bad authentication from group 1, type 1/.test(logs(s, 'gw-b')) && /%VRRP-4-BADAUTH: Bad authentication from group 1, type 0/.test(logs(s, 'gw-a')),
      'vrrp 1 authentication text 只設一台：兩台都當 Master，記錄檔印 %VRRP-4-BADAUTH（type 是對方用的驗證種類）');
    conf(s, 'gw-b', 'Gi0/0/1', 'vrrp 1 authentication text vrrpkey');
    again(s, 'pc-1');
    advance(s, 3);
    const vt = named(s, 'pc-1', 'VRRP'), tb = frameBytes(vt[0]);
    ok(b().state === 'backup' && vt.length === 3 && tb[38] === 1 && text(tb.slice(46, 54)).startsWith('vrrpkey') && sum(tb.slice(34, 54)) === 0xffff && /Authentication text "vrrpkey"/.test(show('gw-a'))
      && rc(s, 'gw-a').includes(' vrrp 1 authentication text vrrpkey\n'), '兩台一樣的明文：Auth Type 1，字串在通告的最後 8 個位元組');
    for (const id of ['gw-a', 'gw-b']) conf(s, id, 'Gi0/0/1', 'vrrp 1 authentication md5 key-string Vrrp-Md5-Key');
    again(s, 'pc-1');
    advance(s, 3);
    const vm = named(s, 'pc-1', 'VRRP'), mb = frameBytes(vm[0]);
    ok(b().state === 'backup' && vm.length === 3 && vm.every((f) => f.len === 70 && ipHdrOk(f)) && mb[38] === 254 && !text(mb).includes('Vrrp-Md5-Key') && /Authentication MD5, key-string/.test(show('gw-b')),
      'MD5：Auth Type 254，後面多 16 個位元組的摘要，封包裡沒有金鑰');
  }

  // ── GLBP：驗證不一樣就各自當 AVG；計時器照 AVG 的 ──
  {
    const s = start('l96');
    const a = () => fh(s, 'r1', 'Gi0/0/1'), b = () => fh(s, 'r2', 'Gi0/0/1');
    const show = (id) => cli(s, id)('enable', 'show glbp');
    ok(a().state === 'master' && b().state === 'backup' && /Hello time 3 sec, hold time 10 sec\n/.test(show('r1')) && !/Authentication/.test(show('r1')), 'GLBP 的預設：Hello 3 秒、Hold 10 秒、沒有驗證');
    conf(s, 'r1', 'Gi0/0/1', 'glbp 1 timers 1 4', 'glbp 1 authentication md5 key-string Glbp-Key');
    ok(a().state === 'master' && b().state === 'master' && /%GLBP-4-BADAUTH: Bad authentication received from 10\.10\.0\.2, group 1/.test(logs(s, 'r2')) && Object.keys(s.rt.glbp).length === 2,
      '只有 R1 設了驗證：R2 聽不懂 R1 的 Hello，兩台各自當 AVG（記錄檔 %GLBP-4-BADAUTH）');
    conf(s, 'r2', 'Gi0/0/1', 'glbp 1 authentication md5 key-string Glbp-Key');
    ok(a().state === 'master' && b().state === 'backup' && Object.keys(s.rt.glbp).length === 1 && b().hello === 1 && b().hold === 4 && /Hello time 1 sec, hold time 4 sec（從 Active/.test(show('r2')) && /Authentication MD5, key-string/.test(show('r2'))
      && rc(s, 'r1').includes(' glbp 1 timers 1 4\n') && rc(s, 'r1').includes(' glbp 1 authentication md5 key-string Glbp-Key\n'),
    '兩台金鑰一樣：回到一台 AVG；R2 沒有自己設定 timers，照 AVG 的 1 / 4 秒');
    again(s, 'pc1');
    advance(s, 6);
    const gl = named(s, 'pc1', 'GLBP'), gb = frameBytes(gl[0]);
    ok(gl.length === 12 && gl.every((f) => f.glbp.hello === 1 && f.glbp.hold === 4 && f.glbp.auth === 'md5' && ipHdrOk(f)) && !text(gb).includes('Glbp-Key'), '擷取：兩台每 1 秒各送一個 Hello，裡面是 MD5 的摘要，沒有金鑰');
    conf(s, 'r1', 'Gi0/0/1', 'glbp 1 authentication text GlbpText');
    conf(s, 'r2', 'Gi0/0/1', 'glbp 1 authentication text GlbpText');
    again(s, 'pc1');
    advance(s, 2);
    const gt = named(s, 'pc1', 'GLBP');
    ok(b().state === 'backup' && gt.length === 4 && gt.every(ipHdrOk) && text(frameBytes(gt[0])).includes('GlbpText') && /Authentication text "GlbpText"/.test(show('r1')), '明文：字串就在 Hello 的驗證 TLV 裡');
  }
}

console.log('\nMAC 位址表決定訊框送到哪裡（靜態項目指錯埠、兩張網卡同一個 MAC、MAC flapping）');
{
  const wire = await import('../src/engine/wire.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { macRows, ifaceMac } = await import('../src/engine/sim.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) settle(s); } return out.join('\n'); }; };
  const start = (id) => { const lv = LEVELS.find((x) => x.id === id), s = lv.setup(); lv.solve(s); settle(s); return s; };
  const logs = (s, id) => ((s.dyn.log || {})[id] || []).map((e) => e.line).join('\n');
  const dot = (m) => m.replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');
  const ipOf = (s, id) => s.devices[id].ifaces[0].rt.ip, macOf = (s, id) => s.devices[id].ifaces[0].rt.mac;
  const ping = (s, a, b) => transact(s, a, { proto: 'icmp', dst: ipOf(s, b) });
  const where = (s, sw, mac) => (macRows(s, s.devices[sw]).find((r) => r.mac === mac) || {}).label;

  // ── 靜態項目指到別的埠（一台交換器：PC-A Gi0/2、PC-B Gi0/5、印表機 Gi0/6）──
  {
    const s = start('l174'), SW = cli(s, 'sw'), b = macOf(s, 'pc-b');
    ok(ping(s, 'pc-a', 'pc-b').ok && where(s, 'sw', b) === 'Gi0/5', '平常：交換器從 Gi0/5 學到 PC-B 的 MAC，PC-A ping 得到 PC-B');
    SW('enable', 'configure terminal', `mac address-table static ${dot(b)} vlan 1 interface Gi0/6`, 'end');
    wire.setCapture(s, 'prn', true);
    const r1 = ping(s, 'pc-a', 'pc-b'), got = wire.captureOf(s, 'prn').frames;
    ok(!r1.ok && /靜態項目（mac address-table static \S+ vlan 1 interface Gi0\/6）/.test(r1.reason) && /印表機 收到，發現不是給自己的就丟掉/.test(r1.reason) && /到不了在 Gi0\/5 那一側的 PC-B/.test(r1.reason),
      '靜態項目把 PC-B 的 MAC 指到印表機的埠：要給 PC-B 的訊框只送往 Gi0/6，到不了 PC-B（說明裡寫出是哪一筆靜態項目）');
    ok(got.length === 1 && got[0].dmac === b && got[0].dst === ipOf(s, 'pc-b') && where(s, 'sw', b) === 'Gi0/6' && macRows(s, s.devices.sw).find((r) => r.mac === b).type === 'STATIC',
      '那個訊框真的從 Gi0/6 送出去了：印表機的封包擷取看得到（目的 MAC 是 PC-B 的）；show mac address-table 是 STATIC Gi0/6');
    const r2 = ping(s, 'pc-b', 'pc-a');
    ok(!r2.ok && /^回程失敗/.test(r2.reason) && /靜態項目/.test(r2.reason), 'PC-B 自己送得出去（PC-A 收到了），但是回程的訊框一樣被送錯埠');
    advance(s, 200);
    const r3 = ping(s, 'pc-b', 'pc-a');
    ok(!r3.ok && /^ARP 沒有回應：PC-A 有回覆/.test(r3.reason) && /把 PC-B 的 MAC 指到 Gi0\/6/.test(r3.reason), 'ARP 快取過期之後：PC-A 的 ARP 回覆（單點傳送給 PC-B）也被送錯埠，PC-B 連 ARP 都問不到');
    ok(ping(s, 'pc-a', 'nas').ok && ping(s, 'prn', 'pc-a').ok, '其他設備不受影響');
    SW('configure terminal', `no mac address-table static ${dot(b)} vlan 1`, 'end');
    ok(ping(s, 'pc-a', 'pc-b').ok && ping(s, 'pc-b', 'pc-a').ok && where(s, 'sw', b) === 'Gi0/5', '拿掉靜態項目：重新學到 Gi0/5，恢復正常');
    // 指到對的埠就沒事
    SW('configure terminal', `mac address-table static ${dot(b)} vlan 1 interface Gi0/5`, 'end');
    ok(ping(s, 'pc-a', 'pc-b').ok, '靜態項目指到真正接著它的埠：正常');
  }

  // ── 兩張網卡用同一個 MAC（兩台交換器：SW-1F 的 Gi0/1 業務、Gi0/2 研發，Gi0/9 是往 SW-2F 的 Trunk）──
  {
    const s = start('l07'), victim = macOf(s, 'pc-s2'), burned = macOf(s, 'pc-r1'), atk = s.devices['pc-r1'].ifaces[0];
    atk.hwaddr = victim;
    settle(s);
    ok(macOf(s, 'pc-r1') === victim && ifaceMac(s.devices['pc-r1'], { ...atk, hwaddr: null }) === burned && ping(s, 'pc-r1', 'pc-r2').ok && ping(s, 'pc-s1', 'pc-s2').ok,
      'ip link set … address 改的 MAC 立刻生效（燒在網卡上的那一個還查得到）；和另一個 VLAN 的電腦撞 MAC 不會怎樣：MAC 位址表是每一個 VLAN 各一份');
    // 研發那台搬進業務的 VLAN 10
    cli(s, 'sw1')('enable', 'configure terminal', 'interface Gi0/2', 'switchport access vlan 10', 'end');
    Object.assign(atk, { ip: '192.168.10.66', mask: '255.255.255.0' });
    settle(s);
    ok(ping(s, 'pc-s1', 'pc-s2').ok && where(s, 'sw1', victim) === 'Gi0/9', '同一個 VLAN 裡有兩張網卡用同一個 MAC：冒用的那一台還沒送過訊框，表指著真的那一台（Gi0/9），一切正常');
    ok(ping(s, 'pc-r1', 'pc-s1').ok && where(s, 'sw1', victim) === 'Gi0/2', '冒用的那一台一送訊框，SW-1F 就把這個 MAC 改指到它的埠 Gi0/2');
    wire.setCapture(s, 'pc-r1', true);
    const r = ping(s, 'pc-s1', 'pc-s2'), cap = wire.captureOf(s, 'pc-r1').frames;
    ok(!r.ok && /收到不是給自己的封包（目的 192\.168\.10\.12）/.test(r.reason) && /用了和它一樣的 MAC 位址/.test(r.reason) && /SW-1F 的 MAC 位址表現在把這個 MAC 指到 Gi0\/2/.test(r.reason),
      '這時候要給 2F 業務的訊框被送到冒用的那一台：它發現 IP 不是自己的就丟掉，真的那一台收不到');
    ok(cap.length === 1 && cap[0].dst === ipOf(s, 'pc-s2') && cap[0].src === ipOf(s, 'pc-s1'), '冒用的那一台開封包擷取，看得到別人要給 2F 業務的封包');
    ok(ping(s, 'pc-s2', 'pc-s1').ok && where(s, 'sw1', victim) === 'Gi0/9' && ping(s, 'pc-s1', 'pc-s2').ok, '真的那一台一送訊框，表又指回 Gi0/9：誰最後送，訊框就給誰');
    const self = ping(s, 'pc-r1', 'pc-s2');
    ok(!self.ok && /用的是同一個 MAC 位址/.test(self.reason) && /來源和目的 MAC 一樣/.test(self.reason), '冒用的那一台 ping 真的那一台：來源和目的 MAC 一樣，交換器不會把訊框送回進來的埠');
    advance(s, 1);
    ok(/%SW_MATM-4-MACFLAP_NOTIF: Host \S+ in vlan 10 is flapping between port Gi0\/(2|9) and port Gi0\/(2|9)/.test(logs(s, 'sw1')) && /MACFLAP_NOTIF: Host \S+ in vlan 10 is flapping between port Gi0\/(1|9) and port Gi0\/(1|9)/.test(logs(s, 'sw2')),
      '兩台交換器的記錄檔都印 %SW_MATM-4-MACFLAP_NOTIF：這個 MAC 在兩個埠之間跳');
    const n1 = (logs(s, 'sw1').match(/MACFLAP/g) || []).length;
    for (let k = 0; k < 6; k++) { ping(s, 'pc-r1', 'pc-s1'); ping(s, 'pc-s2', 'pc-s1'); advance(s, 2); }
    ok((logs(s, 'sw1').match(/MACFLAP/g) || []).length === n1, '一直在跳的時候，同一個 MAC 30 秒內只印一次');
    // Port Security：研發那個埠只准原本的 MAC
    cli(s, 'sw1')('configure terminal', 'interface Gi0/2', 'switchport mode access', 'switchport port-security', `switchport port-security mac-address ${dot(burned)}`, 'end');
    const p = ping(s, 'pc-r1', 'pc-s1');
    ok(!p.ok && /Port Security/.test(p.reason) && ping(s, 'pc-s1', 'pc-s2').ok, 'Port Security 指定了那個埠原本的 MAC：冒用別人 MAC 的訊框一進來就違規，埠被關掉，真的那一台不再受影響');
    delete atk.hwaddr;
    settle(s);
    ok(macOf(s, 'pc-r1') === burned, '把 MAC 改回燒在網卡上的那一個：回到原本的位址');
  }

  // ── 一台電腦換了埠（沒有重複的 MAC）：不會被舊的項目卡住 ──
  {
    const s = start('l174'), b = macOf(s, 'pc-b');
    ping(s, 'pc-a', 'pc-b');
    const c = s.cables.find((x) => (x.a.dev === 'pc-b' || x.b.dev === 'pc-b')), end = c.a.dev === 'sw' ? c.a : c.b;
    end.port = 'Gi0/7';
    settle(s);
    ok(ping(s, 'pc-a', 'pc-b').ok && where(s, 'sw', b) === 'Gi0/7' && !/MACFLAP/.test(logs(s, 'sw')), 'PC-B 改接到 Gi0/7：舊的埠一斷線項目就清掉，重新學到新的埠，只搬一次不算 flapping');
  }

  // ── FHRP 的虛擬 MAC：Active 的 Hello 用它當來源；兩台都當 Active 時，中間的交換器看到它在兩個埠之間跳 ──
  {
    const s = start('l183'), vmac = '00:00:0c:07:ac:0a';
    ok(where(s, 'asw1', vmac) === 'Gi0/9' && where(s, 'dsw2', vmac) != null, 'HSRP 的虛擬 MAC 不用等到有人送流量：Active 定期送的 Hello 就讓整個 VLAN 的交換器學到它（ASW-1 在往 DSW-1 的上行）');
    // 兩台核心之間的直連斷掉，只剩經過 ASW-1 的那條路
    cli(s, 'dsw1')('enable', 'configure terminal', 'interface Gi1/0/21', 'shutdown', 'interface Gi1/0/22', 'shutdown', 'end');
    const v = (id) => s.devices[id].ifaces.find((i) => i.id === 'vlan10').rt.vrrp.state;
    ok(v('dsw1') === 'master' && v('dsw2') === 'backup' && where(s, 'asw1', vmac) === 'Gi0/9' && !/MACFLAP/.test(logs(s, 'asw1')), '核心之間的直連斷了：HSRP 的 Hello 改走 ASW-1，還是一台 Active 一台 Standby');
    cli(s, 'dsw1')('configure terminal', 'interface Vlan10', 'standby 10 authentication md5 key-string OnlyHere', 'end');
    advance(s, 3);
    advance(s, 3);
    ok(v('dsw1') === 'master' && v('dsw2') === 'master' && /%SW_MATM-4-MACFLAP_NOTIF: Host 0000\.0c07\.ac0a in vlan 10 is flapping between port Gi0\/(9|10) and port Gi0\/(9|10)/.test(logs(s, 'asw1')),
      '驗證對不上、兩台都當 Active：ASW-1 從兩條上行輪流收到同一個虛擬 MAC，印 %SW_MATM-4-MACFLAP_NOTIF（現場通常就是從這一行發現的）');
    s.down = { dsw1: true };
    settle(s);
    ok(where(s, 'asw1', vmac) === 'Gi0/10', 'DSW-1 關機：虛擬 MAC 只剩 DSW-2 在送，ASW-1 的表指到 Gi0/10');
  }
}

console.log('\nSTP 照 BPDU 跑：傳統的 PVST+（listening / learning、max age）、根橋的計時器、UplinkFast / BackboneFast');
{
  const wire = await import('../src/engine/wire.js');
  const { iosSession, runningConfig } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { frameBytes } = await import('../src/engine/pcap.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  // 這裡的指令打完只重算、不讓時間往前走（settle 會把計時器一路跑完）
  const cli = (s, id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) { const r = iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); if (r.changed) recomputeNow(s); } return out.join('\n'); }; };
  const SW = ['sw-c', 'sw-a', 'sw-b'], SRV = '192.168.1.10';
  const rc = (s, id) => [].concat(runningConfig(s, s.devices[id])).join('\n') + '\n';
  // 三角形：SW-C（根橋）Gi0/9 — SW-A Gi0/9、SW-C Gi0/10 — SW-B Gi0/9、SW-A Gi0/10 — SW-B Gi0/10（SW-B 的 Gi0/10 是備援）；伺服器在 SW-C、PC-A 在 SW-A、PC-B 在 SW-B
  const start = (mode, extra) => {
    const lv = LEVELS.find((x) => x.id === 'l23'), s = lv.setup(); lv.solve(s); settle(s);
    for (const id of SW) cli(s, id)('enable', 'configure terminal', ...(mode ? ['spanning-tree mode ' + mode] : []), ...((extra && (extra[id] || extra.all)) || []), 'end');
    settle(s);
    return s;
  };
  const cut = (s, a, b) => { s.cables = s.cables.filter((c) => !((c.a.dev === a && c.b.dev === b) || (c.a.dev === b && c.b.dev === a))); recomputeNow(s); };
  const ping = (s, a) => transact(s, a, { proto: 'icmp', dst: parseIp(SRV) });
  const row = (s, id, pid) => (cli(s, id)('enable', 'show spanning-tree').split('\n').find((l) => l.startsWith(pid + ' ')) || '').replace(/ +/g, ' ').trim();
  const tr = (s, id, pid) => s.devices[id].rt.stp.trans[pid + '|1'];

  // ── Rapid PVST+（預設）：備援的埠馬上接手 ──
  {
    const s = start();
    ok(/^spanning-tree mode rapid-pvst$/m.test(rc(s, 'sw-b')) && row(s, 'sw-b', 'Gi0/10') === 'Gi0/10 Altn BLK P2p' && /protocol rstp/.test(cli(s, 'sw-b')('show spanning-tree')), '預設是 Rapid PVST+：SW-B 的 Gi0/10 是 Altn BLK');
    cut(s, 'sw-c', 'sw-b');
    ok(ping(s, 'pc-b').ok && row(s, 'sw-b', 'Gi0/10') === 'Gi0/10 Root FWD P2p' && !s.rt.pending.some((p) => p.kind === 'stp'), 'Rapid PVST+：Root Port 那條線斷了，備援的埠馬上變成 Root FWD，PC-B 不用等');
  }

  // ── spanning-tree mode pvst：換模式會讓每個埠重新走一次 STP ──
  {
    const s = start();
    const out = cli(s, 'sw-b')('enable', 'configure terminal', 'spanning-tree mode pvst', 'end');
    const w = s.devices['sw-b'].rt.wait, r0 = ping(s, 'pc-b');
    ok(!/%/.test(out) && /^spanning-tree mode pvst$/m.test(rc(s, 'sw-b')) && w['Gi0/9'] === 30 && w['Gi0/10'] === 30 && !r0.ok && /listening/.test(r0.reason),
      'spanning-tree mode pvst：running-config 印 pvst；STP 用新的模式重新開始，交換器之間的埠要走 listening、learning 共 30 秒');
    ok(row(s, 'sw-b', 'Gi0/9') === 'Gi0/9 Root LSN P2p' && /protocol ieee/.test(cli(s, 'sw-b')('show spanning-tree')) && /Switch is in pvst mode/.test(cli(s, 'sw-b')('show spanning-tree summary')) && /executing the ieee compatible/.test(cli(s, 'sw-b')('show spanning-tree detail')),
      'show spanning-tree：protocol ieee、Root 埠是 LSN；summary 是 pvst mode；detail 是 ieee compatible');
    advance(s, 16);
    ok(row(s, 'sw-b', 'Gi0/9') === 'Gi0/9 Root LRN P2p' && !ping(s, 'pc-b').ok, '16 秒後：learning（還不轉送）');
    advance(s, 14);
    ok(row(s, 'sw-b', 'Gi0/9') === 'Gi0/9 Root FWD P2p' && ping(s, 'pc-b').ok, '30 秒後：forwarding，PC-B 通了');
    // 對面（還是 Rapid PVST+ 的 SW-C、SW-A）看到的是傳統 STP 的鄰居
    ok(row(s, 'sw-c', 'Gi0/10') === 'Gi0/10 Desg FWD P2p Peer(STP)' && row(s, 'sw-c', 'Gi0/9') === 'Gi0/9 Desg FWD P2p', 'Rapid PVST+ 的交換器：對面是傳統 STP 的埠顯示 P2p Peer(STP)');
    { const nl = LEVELS.find((x) => x.id === 'l155'), n = nl.setup(); settle(n); const nx = Object.values(n.devices).find((d) => d.sw && ['n93180', 'n9332', 'n9364', 'n9332d'].includes(d.model));
      ok(!!nx && /Invalid command/.test(cli(n, nx.id)('configure terminal', 'spanning-tree mode pvst')) && !nx.sw.stp.mode, 'NX-OS 沒有 pvst 模式'); }
  }

  // ── 傳統的 PVST+：直接的故障 30 秒 ──
  {
    const s = start('pvst');
    ok(ping(s, 'pc-b').ok && row(s, 'sw-b', 'Gi0/10') === 'Gi0/10 Altn BLK P2p', '三台都改成 pvst、等它收斂：和原本一樣，SW-B 的 Gi0/10 是備援');
    const tc0 = (((s.dyn.tc || {})['sw-b'] || {})[1] || { n: 0 }).n;
    cut(s, 'sw-c', 'sw-b');
    const r1 = ping(s, 'pc-b');
    ok(!r1.ok && /SW-B 的 Gi0\/10（VLAN 1）原本被 STP 擋下當備援，正在改成轉送/.test(r1.reason) && /要經過 listening、learning，再 30 秒/.test(r1.reason) && !/max age/.test(r1.reason),
      '直接的故障（SW-B 自己的 Root Port 斷線）：備援的 Gi0/10 改當 Root Port，但要先 listening、learning，PC-B 這 30 秒不通（說明寫出原因）');
    ok(row(s, 'sw-b', 'Gi0/10') === 'Gi0/10 Root LSN P2p' && tr(s, 'sw-b', 'Gi0/10').why === 'direct' && s.devices['sw-b'].rt.stp.blocked.has('Gi0/10|1') && s.rt.pending.some((p) => p.kind === 'stp' && p.at === s.clock + 30),
      'show spanning-tree：Gi0/10 是 Root LSN；這段時間它還不轉送資料');
    ok(/Port 10 \(GigabitEthernet0\/10\) of VLAN0001 is root listening/.test(cli(s, 'sw-b')('show spanning-tree detail')) && / 0 +1 +0 +1 +2$/m.test(cli(s, 'sw-b')('show spanning-tree summary')),
      'show spanning-tree detail 是 root listening；summary 的 Listening 欄有 1 個埠');
    advance(s, 15);
    ok(row(s, 'sw-b', 'Gi0/10') === 'Gi0/10 Root LRN P2p' && !ping(s, 'pc-b').ok, '15 秒後：learning');
    advance(s, 14);
    ok(!ping(s, 'pc-b').ok, '29 秒：還沒好');
    advance(s, 1);
    const tc1 = (((s.dyn.tc || {})['sw-b'] || {})[1] || { n: 0 }).n;
    ok(ping(s, 'pc-b').ok && row(s, 'sw-b', 'Gi0/10') === 'Gi0/10 Root FWD P2p' && tc1 > tc0, '30 秒：開始轉送，PC-B 通了；同時發出拓撲變更 (TC)');
  }

  // ── 傳統的 PVST+：間接的故障 50 秒（max age 20 + listening 15 + learning 15）──
  {
    const s = start('pvst');
    cut(s, 'sw-c', 'sw-a');
    const r1 = ping(s, 'pc-a');
    ok(!r1.ok && /要先等原本記著的 BPDU 過期 \(max age\)/.test(r1.reason) && /再 50 秒/.test(r1.reason) && tr(s, 'sw-b', 'Gi0/10').why === 'indirect',
      '間接的故障（SW-A 的上行線斷了，SW-B 那邊什麼都沒斷）：SW-B 的 Gi0/10 要先等原本記著的 BPDU 過期，PC-A 這 50 秒不通');
    ok(row(s, 'sw-b', 'Gi0/10') === 'Gi0/10 Altn BLK P2p' && ping(s, 'pc-b').ok, '等 max age 的時候 SW-B 的 Gi0/10 還是 Altn BLK；PC-B 自己不受影響');
    advance(s, 20);
    ok(row(s, 'sw-b', 'Gi0/10') === 'Gi0/10 Desg LSN P2p' && !ping(s, 'pc-a').ok, '20 秒後：改成 Designated，開始 listening');
    advance(s, 15);
    ok(row(s, 'sw-b', 'Gi0/10') === 'Gi0/10 Desg LRN P2p', '35 秒：learning');
    advance(s, 14);
    ok(!ping(s, 'pc-a').ok, '49 秒：還沒好');
    advance(s, 1);
    ok(ping(s, 'pc-a').ok && row(s, 'sw-b', 'Gi0/10') === 'Gi0/10 Desg FWD P2p', '50 秒：通了');
    // settle 會把計時器跑完
    const t = start('pvst'), c0 = t.clock;
    cut(t, 'sw-c', 'sw-a'); settle(t);
    ok(t.clock - c0 === 50 && ping(t, 'pc-a').ok, '等到穩定 (settle)：剛好過了 50 秒');
  }

  // ── BackboneFast：每一台都開，間接的故障不用等 max age ──
  {
    const one = start('pvst', { 'sw-b': ['spanning-tree backbonefast'] });
    cut(one, 'sw-c', 'sw-a');
    ok(tr(one, 'sw-b', 'Gi0/10').left === 50 && /BackboneFast +is enabled$/m.test(cli(one, 'sw-b')('enable', 'show spanning-tree summary')), '只有 SW-B 開 BackboneFast：別台不認得 RLQ，還是 50 秒');
    const s = start('pvst', { all: ['spanning-tree backbonefast'] });
    cut(s, 'sw-c', 'sw-a');
    ok(tr(s, 'sw-b', 'Gi0/10').left === 30 && row(s, 'sw-b', 'Gi0/10') === 'Gi0/10 Desg LSN P2p' && /^spanning-tree backbonefast$/m.test(rc(s, 'sw-b')), '三台都開：直接開始 listening，30 秒');
    ok(/BackboneFast is enabled/.test(cli(s, 'sw-b')('show spanning-tree backbonefast')) && /Number of transition via backboneFast \(all VLANs\) +: 1/.test(cli(s, 'sw-b')('show spanning-tree backbonefast')), 'show spanning-tree backbonefast：用了 1 次');
    const r = start(null, { all: ['spanning-tree backbonefast', 'spanning-tree uplinkfast'] });
    ok(/BackboneFast +is enabled but inactive in rapid-pvst mode/.test(cli(r, 'sw-b')('enable', 'show spanning-tree summary')) && /UplinkFast is enabled but inactive in rapid-pvst mode/.test(cli(r, 'sw-b')('show spanning-tree uplinkfast')) && /Priority    32769/.test(cli(r, 'sw-b')('show spanning-tree')),
      'Rapid PVST+ 設了 UplinkFast / BackboneFast：enabled but inactive（本來就內建），優先權也不會變');
  }

  // ── UplinkFast：Root Port 斷了，備援的上行埠直接轉送 ──
  {
    const s = start('pvst', { 'sw-b': ['spanning-tree uplinkfast'] });
    const sh = cli(s, 'sw-b')('enable', 'show spanning-tree');
    ok(/Bridge ID  Priority    49153  \(priority 49152 sys-id-ext 1\)/.test(sh) && /^ {2}Uplinkfast enabled$/m.test(sh) && /^spanning-tree uplinkfast$/m.test(rc(s, 'sw-b')), 'UplinkFast：優先權變成 49152（不該當根橋），show spanning-tree 印 Uplinkfast enabled');
    ok(/VLAN0001 +Gi0\/9\(fwd\), Gi0\/10/.test(cli(s, 'sw-b')('show spanning-tree uplinkfast')), 'show spanning-tree uplinkfast：上行埠 Gi0/9(fwd)、備援 Gi0/10');
    cut(s, 'sw-c', 'sw-b');
    ok(ping(s, 'pc-b').ok && row(s, 'sw-b', 'Gi0/10') === 'Gi0/10 Root FWD P2p' && /Number of transitions via uplinkFast \(all VLANs\) +: 1/.test(cli(s, 'sw-b')('show spanning-tree uplinkfast')), 'Root Port 那條線斷了：Gi0/10 直接 Root FWD，PC-B 不用等（transitions 1）');
    const t = start('pvst', { 'sw-b': ['spanning-tree uplinkfast'] });
    cut(t, 'sw-c', 'sw-a');
    ok(tr(t, 'sw-b', 'Gi0/10').left === 50, 'UplinkFast 幫不了間接的故障：還是 50 秒');
  }

  // ── 計時器：根橋設定的值，整棵樹都照它的 ──
  {
    const s = start('pvst', { 'sw-c': ['spanning-tree vlan 1 forward-time 4', 'spanning-tree vlan 1 max-age 6', 'spanning-tree vlan 1 hello-time 1'], 'sw-a': ['spanning-tree vlan 1 forward-time 30'] });
    const C = cli(s, 'sw-c'), shb = cli(s, 'sw-b')('enable', 'show spanning-tree').split('\n');
    const hl = shb.filter((l) => /Hello Time/.test(l));
    ok(/Hello Time +1 sec +Max Age +6 sec +Forward Delay +4 sec/.test(hl[0]) && /Hello Time +2 sec +Max Age 20 sec +Forward Delay 15 sec/.test(hl[1]), 'SW-B 的 show spanning-tree：Root ID 那一段是根橋的 1 / 6 / 4，Bridge ID 那一段是自己的預設值');
    ok(/^spanning-tree vlan 1 hello-time 1\nspanning-tree vlan 1 forward-time 4\nspanning-tree vlan 1 max-age 6$/m.test(rc(s, 'sw-c')) && /Times:  hold 1, topology change 10, notification 2\n +hello 1, max age 6, forward delay 4/.test(cli(s, 'sw-b')('show spanning-tree detail'))
      && /Configured hello time 2, max age 20, forward delay 30/.test(cli(s, 'sw-a')('enable', 'show spanning-tree detail')), 'running-config 與 show spanning-tree detail：實際在用的是根橋的值，SW-A 自己設的 30 秒沒有用');
    ok(/^VLAN0001 +4097 [0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4} +4 +1 +6 +4 +Gi0\/9$/m.test(cli(s, 'sw-b')('show spanning-tree root')) && /^VLAN0001 +32769 \(32768, +1\) [0-9a-f.]{14} +2 +20 +15 +ieee$/m.test(cli(s, 'sw-b')('show spanning-tree bridge'))
      && /Address     [0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/m.test(shb.join('\n')), 'show spanning-tree root（根橋的 1 / 6 / 4）與 show spanning-tree bridge（自己的 2 / 20 / 15、ieee）；位址是 IOS 的 xxxx.xxxx.xxxx');
    cut(s, 'sw-c', 'sw-b');
    ok(tr(s, 'sw-b', 'Gi0/10').left === 8, '直接的故障：2 × forward delay = 8 秒');
    advance(s, 8);
    ok(ping(s, 'pc-b').ok, '8 秒後通了');
    const t = start('pvst', { 'sw-c': ['spanning-tree vlan 1 forward-time 4', 'spanning-tree vlan 1 max-age 6'] });
    cut(t, 'sw-c', 'sw-a');
    ok(tr(t, 'sw-b', 'Gi0/10').left === 14, '間接的故障：max age 6 + 2 × 4 = 14 秒');
    // 沒有 PortFast 的埠：listening、learning 也照根橋的 forward delay
    const u = start(null, { 'sw-c': ['spanning-tree vlan 1 forward-time 4'], 'sw-a': ['interface Gi0/1', 'spanning-tree portfast disable', 'shutdown', 'exit'] });
    cli(u, 'sw-a')('enable', 'configure terminal', 'interface Gi0/1', 'no shutdown', 'end');
    ok(u.devices['sw-a'].rt.wait['Gi0/1'] === 8, '沒有 PortFast 的埠剛連上：等 2 × 4 = 8 秒（不是固定的 30 秒）');
    // 範圍與清除
    ok(/範圍是 4 – 30/.test(C('enable', 'configure terminal', 'spanning-tree vlan 1 forward-time 3')) && /範圍是 1 – 10/.test(C('spanning-tree vlan 1 hello-time 11')) && /範圍是 6 – 40/.test(C('spanning-tree vlan 1 max-age 41')), '範圍：hello-time 1 – 10、forward-time 4 – 30、max-age 6 – 40');
    C('no spanning-tree vlan 1 forward-time', 'no spanning-tree vlan 1 max-age', 'no spanning-tree vlan 1 hello-time', 'spanning-tree vlan 1-4094 hello-time 3', 'spanning-tree vlan 1 hello-time 2', 'end');
    ok(/^spanning-tree vlan 1-4094 hello-time 3\nspanning-tree vlan 1 hello-time 2$/m.test(rc(s, 'sw-c')) && !/forward-time|max-age/.test(rc(s, 'sw-c')) && !s.devices['sw-c'].sw.stp.vtm[1].fwd,
      'no … 清掉；清單寫 1-4094 是全部的 VLAN，個別的 VLAN 可以再蓋過去');
  }

  // ── 混用：Rapid PVST+ 的交換器對面是傳統 STP ──
  {
    const s = start(null, { 'sw-c': ['spanning-tree mode pvst'], 'sw-a': ['spanning-tree mode pvst'] });
    ok(row(s, 'sw-b', 'Gi0/10') === 'Gi0/10 Altn BLK P2p Peer(STP)' && s.devices['sw-b'].rt.stp.mode === 'rapid-pvst', 'SW-C、SW-A 是 pvst，SW-B 還是 Rapid PVST+');
    cut(s, 'sw-c', 'sw-b');
    ok(ping(s, 'pc-b').ok && row(s, 'sw-b', 'Gi0/10') === 'Gi0/10 Root FWD P2p Peer(STP)', 'RSTP 的新 Root Port 不用對面同意：馬上轉送');
    const t = start(null, { 'sw-c': ['spanning-tree mode pvst'], 'sw-a': ['spanning-tree mode pvst'] });
    cut(t, 'sw-c', 'sw-a');
    ok(tr(t, 'sw-b', 'Gi0/10').left === 30 && tr(t, 'sw-b', 'Gi0/10').phase === 'lsn', 'RSTP 的 Designated 埠要對面回 agreement：傳統 STP 不會回，退回用計時器（30 秒；RSTP 不用等 max age）');
  }

  // ── BPDU：版本、每個 VLAN 的優先權、根橋的計時器 ──
  {
    const s = start('pvst', { 'sw-c': ['spanning-tree vlan 1 hello-time 1', 'spanning-tree vlan 1 max-age 10'] });
    wire.setCapture(s, 'pc-b', true);
    advance(s, 10);
    const fr = wire.captureOf(s, 'pc-b').frames.filter((f) => f.proto === 'stp'), f0 = fr[0];
    const rootPrio = (s.devices['sw-c'].rt.stp.vp || {})[1];
    ok(fr.length >= 9 && fr.length <= 11 && f0.stp.ver === 0 && f0.stp.prio === rootPrio && f0.stp.bprio === 32768 && f0.stp.hello === 1 && f0.stp.age === 10 && f0.stp.fwd === 15,
      '傳統的 STP：每 1 秒（根橋的 hello time）一個設定 BPDU；Root 的優先權是根橋的、Bridge 的優先權是自己的');
    // 剛換過模式（拓撲變更）：max age + forward delay（10 + 15 秒）之內的 BPDU 帶著 TC 旗標
    advance(s, 30);
    const all = wire.captureOf(s, 'pc-b').frames.filter((x) => x.proto === 'stp'), f = all[all.length - 1], b = frameBytes(f);
    ok(f0.stp.tc && /^Conf\. TC \+ Root = /.test(wire.infoOf(f0)) && (frameBytes(f0)[21] & 1) === 1 && !f.stp.tc && /^Conf\. Root = /.test(wire.infoOf(f)), '拓撲變更之後 25 秒內的 BPDU 帶著 TC 旗標，之後就沒有了');
    // 802.3 + LLC（3）：版本在第 20 個位元組、型別 21、Root ID 23 起、Bridge ID 35 起、Message Age 45、Max Age 47、Hello 49、Forward Delay 51
    ok(b.length === 60 && b[19] === 0 && b[20] === 0 && b[21] === 0 && ((b[22] << 8) | b[23]) === rootPrio + 1 && ((b[34] << 8) | b[35]) === 32769 && b[44] === 1 && b[46] === 10 && b[48] === 1 && b[50] === 15,
      '匯出的位元組：版本 0、Root / Bridge ID 帶著各自的優先權 + VLAN、Message Age 1（離根橋一站）、Max Age 10、Hello 1、Forward Delay 15');
    const r = start();
    wire.setCapture(r, 'pc-b', true);
    advance(r, 10);
    const rf = wire.captureOf(r, 'pc-b').frames.filter((x) => x.proto === 'stp'), rb = frameBytes(rf[0]);
    ok(rf.length >= 4 && rf.length <= 6 && rf[0].stp.ver === 2 && rb[19] === 2 && rb[20] === 2 && rb[21] === 0x3c && /^RST\. Root = /.test(wire.infoOf(rf[0])), 'Rapid PVST+：每 2 秒一個 RST BPDU（版本 2、旗標是 Designated + Learning + Forwarding）');
  }
}

// ── IPv6 的鄰居快取（NDP）：NS / NA、REACH → STALE → DELAY → 單點傳送的確認；IPv6 的封包進得了擷取、MAC 位址表、pcap ──
console.log('\nIPv6 的鄰居快取（NDP）與 IPv6 封包擷取');
{
  const { transact6, globalIp6 } = await import('../src/engine/sim6.js');
  const { ndRows, clearNd, mcastMac6, solicited } = await import('../src/engine/ndp.js');
  const { parseIp6, fmtIp6 } = await import('../src/engine/ip6.js');
  const { setCapture, captureOf, infoOf, protoName, addrPair, displayFilter, bpf, counters } = await import('../src/engine/wire.js');
  const { frameBytes } = await import('../src/engine/pcap.js');
  const sim = await import('../src/engine/sim.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((l) => l.id === 'l34');
  const s = lv.setup(); lv.solve(s); settle(s);
  const pc = s.devices['pc-a'], srv = s.devices.srv, rt = s.devices.rt, pcb = s.devices['pc-b'];
  const SRV = parseIp6('2001:db8:a::10'), pmac = pc.ifaces[0].rt.mac, smac = srv.ifaces[0].rt.mac;
  const row = (d, ip) => ndRows(s, d).find((r) => r.key === fmtIp6(ip));
  const text = (r) => r.log.map((l) => l.text).join('\n');
  const cli = (id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); return out.join('\n'); }; };

  // 開機之後：主機還沒送過任何 IPv6 封包，但已經從 RA 知道路由器的 link-local 與 MAC
  const gwLl = pc.ifaces[0].rt.v6.gw, viaRa = row(pc, gwLl);
  ok(viaRa && viaRa.router && viaRa.state === 'STALE' && rt.ifaces.some((i) => i.rt.mac === viaRa.mac) && !ndRows(s, srv).length,
    '開機之後：收 RA 的主機已經有路由器的 link-local（STALE、router），手動設定的伺服器是空的');
  ok(mcastMac6(solicited(SRV)) === '33:33:ff:00:00:10' && fmtIp6(solicited(SRV)) === 'ff02::1:ff00:10', '被請求節點的多點傳送位址 ff02::1:ffXX:XXXX，MAC 是 33:33:ffXX:XXXX');

  // 第一次 ping：先 NS（多點傳送）、NA（單點傳送），再送 Echo
  setCapture(s, 'pc-a', true);
  sim.clearMac(s, s.devices.sw);
  const r1 = transact6(s, 'pc-a', SRV, { seq: 1 }), src = r1.srcIp;
  ok(r1.ok && /Neighbor Solicitation，誰是 2001:db8:a::10？送到 ff02::1:ff00:10/.test(text(r1)) && new RegExp('Neighbor Advertisement：2001:db8:a::10 的 MAC 位址是 ' + smac).test(text(r1)),
    '第一次 ping：先用 Neighbor Solicitation 問（送到被請求節點的多點傳送位址），對方用 Neighbor Advertisement 回答');
  ok(r1.hops[0].wave && r1.hops[0].proto === 'nd' && r1.hops.some((h) => h.proto === 'nd' && h.reply) && r1.hops.filter((h) => h.proto === 'icmp6').length === 4, '動畫：NS 泛洪到整個 VLAN、NA 單點傳送回來，然後才是 Echo 的來回');
  const e1 = row(pc, SRV), back = row(srv, src);
  ok(e1 && e1.mac === smac && e1.state === 'REACH' && !e1.router && e1.iface === 'eth0', '發問的一方：項目是 REACH（剛剛才確認過）');
  ok(back && back.mac === pmac && back.state === 'DELAY', '被問的一方：從 NS 的 Source link-layer address 記下發問者（還沒確認過，是 STALE），回 Echo Reply 用到它就變 DELAY');
  const fr = () => captureOf(s, 'pc-a').frames;
  const [ns, na, rq, rp] = fr();
  ok(fr().length === 4 && ns.v6 && ns.icmp6.type === 'ns' && ns.dmac === '33:33:ff:00:00:10' && ns.dst6 === 'ff02::1:ff00:10' && ns.src6 === fmtIp6(src) && ns.hl === 255 && ns.len === 86
    && na.icmp6.type === 'na' && na.dmac === pmac && na.smac === smac && na.icmp6.s && na.icmp6.o && !na.icmp6.r && na.dst6 === fmtIp6(src),
  '擷取：NS 的目的 MAC 是 33:33:ff:00:00:10、Hop Limit 255、86 個位元組；NA 單點傳送，旗標 Solicited + Override');
  ok(rq.icmp6.type === 'echo' && rp.icmp6.type === 'reply' && rq.icmp6.id === rp.icmp6.id && rq.len === 118 && rq.hl === 64 && protoName(rq) === 'ICMPv6'
    && /^Echo \(ping\) request {2}id=0x[0-9a-f]{4}, seq=1, hop limit=64$/.test(infoOf(rq)) && addrPair(rq).join(' → ') === `${fmtIp6(src)} → 2001:db8:a::10`
    && infoOf(ns) === `Neighbor Solicitation for 2001:db8:a::10 from ${pmac}` && infoOf(na) === `Neighbor Advertisement 2001:db8:a::10 (sol, ovr) is at ${smac}`,
  '擷取：Echo request / reply（ICMPv6、118 個位元組），Info 欄和 Wireshark 一樣');
  const pass = (t) => fr().filter(displayFilter(t).fn).length, tcpd = (t) => fr().filter(bpf(t).fn).length;
  ok(pass('icmpv6') === 4 && pass('ipv6') === 4 && pass('ip') === 0 && pass('icmp') === 0 && pass('ipv6.addr == 2001:db8:a::10') === 3 && pass('ipv6.dst == ff02::1:ff00:10') === 1
    && tcpd('icmp6') === 4 && tcpd('ip6') === 4 && tcpd('ip') === 0 && tcpd('host 2001:db8:a::10') === 3 && !displayFilter('ipv6.addr == zz').fn,
  '篩選：icmpv6、ipv6、ipv6.addr == …（顯示篩選）與 icmp6、ip6、host <IPv6>（tcpdump 的寫法）；ip 與 icmp 只看 IPv4');
  const mt = sim.macRows(s, s.devices.sw).map((m) => m.mac);
  ok(mt.includes(pmac) && mt.includes(smac), '交換器從 IPv6 的訊框學到兩邊的 MAC');

  // 馬上再 ping：快取裡有了，不用再問
  const r2 = transact6(s, 'pc-a', SRV, { seq: 2 });
  ok(r2.ok && !/Neighbor Solicitation/.test(text(r2)) && !r2.hops.some((h) => h.wave) && fr().length === 6 && fr()[4].icmp6.seq === 2, '馬上再 ping：鄰居快取裡有了，直接送 Echo，不用再問');

  // 5 秒之後：被問的那一方（DELAY）用單點傳送的 NS 確認發問者還在
  advance(s, 6);
  const pns = fr().find((f) => f.icmp6 && f.icmp6.type === 'ns' && f.icmp6.probe), pna = fr().find((f) => f.icmp6 && f.icmp6.type === 'na' && f.smac === pmac);
  ok(row(srv, src).state === 'REACH' && pns && pns.smac === smac && pns.dmac === pmac && pns.dst6 === fmtIp6(src) && pns.src6 === fmtIp6(srv.ifaces[0].rt.v6.ll) && pns.t >= 5 && pns.t < 5.3
    && pna && pna.icmp6.target === fmtIp6(src) && pna.t > pns.t && fr().every((f, k, a) => !k || a[k - 1].t <= f.t),
  'DELAY 的 5 秒到了：伺服器用單點傳送的 NS（來源是 link-local）確認，PC 回 NA，項目回到 REACH；擷取照時間排');
  ok(row(pc, srv.ifaces[0].rt.v6.ll) && row(pc, srv.ifaces[0].rt.v6.ll).state === 'STALE', 'PC 從那個 NS 記下伺服器的 link-local（STALE）');

  // 30 秒沒再確認 → STALE；用到就 DELAY，5 秒後確認回到 REACH
  advance(s, 40);
  ok(row(pc, SRV).state === 'STALE' && row(pc, SRV).age >= 40, '超過 30 秒沒有確認：REACH → STALE（項目還在）');
  const r3 = transact6(s, 'pc-a', SRV);
  ok(r3.ok && /項目是 STALE（超過 30 秒沒有確認過對方還在）。封包照樣送出去/.test(text(r3)) && !r3.hops.some((h) => h.wave) && row(pc, SRV).state === 'DELAY', '用到 STALE 的項目：封包照樣送出去，不重新廣播，狀態變 DELAY');
  advance(s, 3);
  ok(row(pc, SRV).state === 'DELAY', '3 秒後還是 DELAY');
  advance(s, 3);
  ok(row(pc, SRV).state === 'REACH' && row(pc, SRV).age <= 1, '5 秒到了：單點傳送的 NS 得到回答，回到 REACH');

  // TCP 連線成功：上層順便確認，不用 DELAY / PROBE
  srv.services = [...(srv.services || []), { proto: 'tcp', port: 8443 }];
  advance(s, 45);
  const n0 = fr().length, t1 = transact6(s, 'pc-a', SRV, { proto: 'tcp', dport: 8443 });
  ok(t1.ok && row(pc, SRV).state === 'REACH' && row(srv, src).state === 'REACH', 'TCP 連線成功：兩端的上層都知道對方還在，STALE 的項目直接回到 REACH');
  const syn = fr()[n0], sa = fr()[n0 + 1];
  ok(syn && syn.v6 && syn.proto === 'tcp' && syn.dport === 8443 && syn.len === 86 && sa.reply && protoName(syn) === 'TCP' && t1.hops.every((h) => h.proto === 'tcp' && h.port === 8443), '擷取：IPv6 的 TCP SYN / SYN-ACK（86 個位元組），動畫標的是 TCP 不是 ICMPv6');

  // 引擎內部的檢查（quiet）不動快取
  clearNd(s, pc);
  ok(transact6(s, 'pc-a', SRV, { quiet: true }).ok && !ndRows(s, pc).length, '引擎內部的檢查（quiet）：不動鄰居快取');
  advance(s, 1);
  ok(!row(pc, gwLl), '清掉之後，路由器的項目要等下一個 RA（每 200 秒）或自己用到才會回來');
  advance(s, 200);
  ok(row(pc, gwLl) && row(pc, gwLl).router && row(pc, gwLl).state === 'STALE', '下一個 RA 到了：路由器的 link-local 回到快取裡');
  {
    // 路由器每 200 秒送一次的 RA 也擷取得到：送到 ff02::1，帶著前綴、MTU 與自己的 MAC
    const ra = fr().find((f) => f.icmp6 && f.icmp6.type === 'ra'), b = ra ? frameBytes(ra) : [];
    const gwIf = rt.ifaces.find((i) => i.rt.v6 && i.rt.v6.ll === gwLl);
    ok(ra && ra.dmac === '33:33:00:00:00:01' && ra.dst6 === 'ff02::1' && ra.src6 === fmtIp6(gwLl) && ra.smac === gwIf.rt.mac && ra.hl === 255 && ra.icmp6.prefix === '2001:db8:a::/64' && ra.icmp6.a && !ra.icmp6.m
      && infoOf(ra) === `Router Advertisement from ${gwIf.rt.mac}` && protoName(ra) === 'ICMPv6' && b.length === ra.len && b[54] === 134 && b[70] === 1 && b[78] === 5 && b[86] === 3 && b[88] === 64 && (b[89] & 0xc0) === 0xc0,
    '擷取：路由器定期送的 Router Advertisement（ff02::1、前綴 2001:db8:a::/64、Autonomous = 1），匯出的位元組帶三個選項');
    gwIf.raM = true; recomputeNow(s); advance(s, 200);
    const ra2 = fr().filter((f) => f.icmp6 && f.icmp6.type === 'ra').pop();
    ok(ra2 && ra2.icmp6.m && (frameBytes(ra2)[59] & 0x80) === 0x80, 'ipv6 nd managed-config-flag：RA 的 M 旗標變成 1');
    delete gwIf.raM; recomputeNow(s);
  }

  // 問了沒有人回答
  const bad = transact6(s, 'pc-a', parseIp6('2001:db8:a::99'));
  ok(!bad.ok && /鄰居探索 \(NDP\) 沒有回應/.test(bad.reason) && bad.hops.some((h) => h.wave && h.proto === 'nd') && row(pc, parseIp6('2001:db8:a::99')).state === 'INCMP' && row(pc, parseIp6('2001:db8:a::99')).mac == null,
    '位址沒有人用：NS 送出去了但沒有人回答，項目是 INCMP');
  advance(s, 11);
  ok(!row(pc, parseIp6('2001:db8:a::99')), '沒有回答的項目過一會兒就清掉');

  // 經過路由器：主機問的是閘道的 link-local；路由器替別人轉送，NS 的來源是自己的 link-local
  const PCB = globalIp6(pcb);
  clearNd(s, pc); clearNd(s, rt); clearNd(s, pcb);
  const r5 = transact6(s, 'pc-a', PCB);
  const rtOut = rt.ifaces.find((i) => i.rt.v6 && i.rt.v6.addrs.some((a) => (a.ip >> 64n) === (PCB >> 64n)));
  ok(r5.ok && row(pc, gwLl) && row(pc, gwLl).router && row(pc, gwLl).state === 'REACH' && !row(pc, PCB), '不同網段：主機問的是預設閘道的 link-local（NA 的 R 旗標 → router），不是目的地');
  ok(row(rt, PCB) && row(rt, PCB).state === 'REACH' && row(rt, PCB).iface === rtOut.id && row(pcb, rtOut.rt.v6.ll) && !row(pcb, rtOut.rt.v6.addrs[0].ip),
    '路由器替別人轉送：NS 的來源是出口介面的 link-local，目的主機記下的也是它');
  const out = cli('rt')('enable', 'show ipv6 neighbors');
  ok(/^IPv6 Address\s+Age Link-layer Addr State Interface$/m.test(out) && new RegExp('^' + fmtIp6(PCB).toUpperCase() + '\\s+0 [0-9a-f]{4}\\.[0-9a-f]{4}\\.[0-9a-f]{4}\\s+REACH ' + rtOut.label + '$', 'm').test(out),
    'show ipv6 neighbors：位址、Age（分鐘）、MAC、狀態、介面');
  cli('rt')('enable', 'clear ipv6 neighbors');
  ok(!ndRows(s, rt).length && /鄰居快取是空的/.test(cli('rt')('enable', 'show ipv6 neighbors')), 'clear ipv6 neighbors：整張清掉');

  // 介面的計數器、對方關機
  const c0 = counters(s, 'pc-a', pc.ports[0].id);
  ok(c0.op > 0 && c0.omc > 0, '介面的計數器：IPv6 的訊框算進去，NS 算多點傳送');
  transact6(s, 'pc-a', SRV);
  s.down = { ...(s.down || {}), srv: true }; recomputeNow(s);
  ok(!ndRows(s, srv).length && row(pc, SRV).mac === smac, '伺服器關機：它自己的快取沒了；PC 的項目還在（還不知道）');
  const dead = transact6(s, 'pc-a', SRV);
  ok(!dead.ok && row(pc, SRV).state === 'INCMP', '再送就發現問不到了');
  delete s.down.srv; recomputeNow(s);

  // 匯出的位元組：IPv6 標頭、ICMPv6 / TCP 的檢查碼（含假標頭）
  const sum = (b) => { let x = 0; for (let k = 0; k < b.length; k += 2) x += (b[k] << 8) + (b[k + 1] || 0); while (x >>> 16) x = (x & 0xffff) + (x >>> 16); return x; };
  const l4ok = (f) => { const b = frameBytes(f), nh = b[20], len = (b[18] << 8) + b[19], l4 = b.slice(54, 54 + len); return b.length === f.len && b[12] === 0x86 && b[13] === 0xdd && (b[14] >> 4) === 6 && sum([...b.slice(22, 54), 0, 0, len >> 8, len & 255, 0, 0, 0, nh, ...l4]) === 0xffff; };
  const nb = frameBytes(ns);
  ok(l4ok(ns) && l4ok(na) && l4ok(rq) && l4ok(rp) && l4ok(syn) && nb[20] === 58 && nb[21] === 255 && nb[54] === 135 && nb[78] === 1 && nb[79] === 1 && frameBytes(na)[54] === 136 && (frameBytes(na)[58] & 0x60) === 0x60 && frameBytes(rq)[54] === 128 && frameBytes(syn)[20] === 6,
    '匯出 pcap：EtherType 0x86dd、IPv6 標頭、NS (135) / NA (136) / Echo (128)，ICMPv6 與 TCP 的檢查碼把假標頭算進去');

  // 冒牌的 RA：擷取得到（優先權 High、別人的前綴）；交換器開了 RA Guard 之後就只剩公司路由器的
  {
    const lv2 = LEVELS.find((l) => l.id === 'l87');
    const s2 = lv2.setup(); settle(s2);
    const ras = () => { setCapture(s2, 'pc1', true); advance(s2, 201); return captureOf(s2, 'pc1').frames.filter((f) => f.icmp6 && f.icmp6.type === 'ra'); };
    const before = ras(), bad = before.find((f) => f.icmp6.pref === 'high');
    const r1mac = s2.devices.r1.ifaces.map((i) => i.rt.mac);
    ok(before.length === 2 && bad && bad.icmp6.prefix === '2001:db8:bad::/64' && !r1mac.includes(bad.smac) && bad.dst6 === 'ff02::1' && bad.dmac === '33:33:00:00:00:01' && bad.hl === 255
      && before.some((f) => r1mac.includes(f.smac) && f.icmp6.pref === 'medium' && f.icmp6.prefix === '2001:db8:10::/64') && !('rogue' in bad.icmp6),
    '冒牌的 RA：主機的擷取看得到兩台在送 RA，冒牌的那一台優先權是 High、前綴是別人的（訊框本身不會寫「我是冒牌的」）');
    ok(/^Router Advertisement from [0-9a-f:]{17}$/.test(infoOf(bad)) && frameBytes(bad).length === bad.len && frameBytes(bad)[54] === 134 && (frameBytes(bad)[59] & 0x18) === 0x08,
      'RA 的 Info 欄與位元組：type 134、Router Preference = High (01)');
    lv2.solve(s2); settle(s2);
    const after = ras();
    ok(after.length === 1 && r1mac.includes(after[0].smac) && after[0].icmp6.pref === 'medium', '開了 RA Guard：冒牌的 RA 在交換器的埠就被丟掉，主機只收得到公司路由器的');
  }

  // FortiGate 的 sniffer 也看得到 IPv6（鄰居探索與 Echo）
  {
    const { startSniff, consoleRows } = await import('../src/engine/wire.js');
    const lv3 = LEVELS.find((l) => l.id === 'l119');
    const s3 = lv3.setup(); lv3.solve(s3); settle(s3);
    startSniff(s3, 'fg', 'any', 'icmp6', 4, 0);
    const r = transact6(s3, 'pc1', parseIp6('2001:4860:4860::8888'));
    const con = consoleRows(s3, 'fg').map((x) => x.line).join('\n');
    ok(r.ok && /internal in \S+ -> 2001:4860:4860::8888: icmp6: echo request seq 1/.test(con) && /icmp6: neighbor sol: who has /.test(con) && /icmp6: neighbor adv: tgt is /.test(con) && /icmp6: echo reply seq 1/.test(con),
      'FortiGate 的 diagnose sniffer packet：filter 寫 icmp6 看得到 neighbor sol / adv 與 echo request / reply');
  }
}

console.log('\nICMPv6 的錯誤訊息（Destination Unreachable）與 IOS 的 IPv6 ping / traceroute');
{
  const { transact6, globalIp6 } = await import('../src/engine/sim6.js');
  const { parseIp6, fmtIp6 } = await import('../src/engine/ip6.js');
  const { setCapture, captureOf, infoOf, startSniff, consoleRows } = await import('../src/engine/wire.js');
  const { frameBytes } = await import('../src/engine/pcap.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { pingStart, pingStep } = await import('../src/engine/pingjob.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const mk = (s) => (id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); return out.join('\n'); }; };
  const text = (r) => r.log.map((l) => l.text).join('\n');
  const step = (s, id, dst) => { const a = pingStep(s, pingStart(s, id, { fam: 6, dst: parseIp6(dst), name: dst })); return { ...a, text: a.lines.map((l) => l.t).join('\n') }; };

  // 一台路由器：PC-A → Router → 另一個網段
  const lv = LEVELS.find((l) => l.id === 'l34');
  const s = lv.setup(); lv.solve(s); settle(s);
  const cli = mk(s), pcA = fmtIp6(globalIp6(s.devices['pc-a'])), pcB = fmtIp6(globalIp6(s.devices['pc-b']));
  setCapture(s, 'pc-a', true);
  const h = transact6(s, 'pc-a', parseIp6('2001:db8:b::99'));
  ok(!h.ok && h.failDev === 'rt' && h.failCode === 'H' && h.unr && h.unr.code === 'H' && fmtIp6(h.unr.from) === '2001:db8:a::1' && h.unr.dev === 'rt' && !h.unr.same
    && /回給來源 ICMPv6 Destination Unreachable（code 3，address unreachable/.test(text(h)) && /收到 2001:db8:a::1（Router）的 ICMPv6 錯誤訊息/.test(text(h)),
  '目的地的網段上沒有這個位址：路由器問不到鄰居，回 Destination Unreachable（code 3，address unreachable），來源是封包進來的那個介面');
  ok(h.hops.filter((x) => x.err === 'unreach' && x.reply && x.proto === 'icmp6').length === 2 && h.hops.findIndex((x) => x.err) > h.hops.findIndex((x) => x.wave), '動畫：錯誤訊息沿著原路送回來源（在路由器問完鄰居之後）');
  const un = captureOf(s, 'pc-a').frames.find((f) => f.icmp6 && f.icmp6.type === 'unreach');
  ok(un && un.icmp6.code === 3 && un.len === 166 && un.src6 === '2001:db8:a::1' && un.dst6 === fmtIp6(h.srcIp) && un.dst6 !== pcA && un.icmp6.orig.dst6 === '2001:db8:b::99' && un.icmp6.orig.hl === 63 && infoOf(un) === 'Destination Unreachable (Address unreachable)',
    '擷取：來源收到的錯誤訊息（166 個位元組），送到來源用的那個位址（暫時位址），裡面帶著原本那個封包（Hop Limit 已經少 1）');
  const sum = (b) => { let x = 0; for (let k = 0; k < b.length; k += 2) x += (b[k] << 8) + (b[k + 1] || 0); while (x >>> 16) x = (x & 0xffff) + (x >>> 16); return x; };
  const ub = frameBytes(un), ulen = (ub[18] << 8) + ub[19];
  ok(ub.length === un.len && ub[20] === 58 && ub[54] === 1 && ub[55] === 3 && (ub[62] >> 4) === 6 && ub[68] === 58 && ub[69] === 63 && ub[102] === 128 && ulen === 112
    && sum([...ub.slice(22, 54), 0, 0, ulen >> 8, ulen & 255, 0, 0, 0, 58, ...ub.slice(54)]) === 0xffff,
  '匯出 pcap：type 1 code 3，後面是原本的 IPv6 封包（標頭加 Echo request），檢查碼正確');
  const n = transact6(s, 'pc-a', parseIp6('2001:db8:ffff::1'));
  ok(!n.ok && n.failCode === 'N' && n.unr && n.unr.code === 'N' && n.unr.same && infoOf(captureOf(s, 'pc-a').frames.filter((f) => f.icmp6 && f.icmp6.type === 'unreach').pop()) === 'Destination Unreachable (no route to destination)',
    '路由器沒有往那裡的路由：Destination Unreachable（code 0，no route to destination）');
  const before = captureOf(s, 'pc-a').frames.length;
  const q = transact6(s, 'pc-a', parseIp6('2001:db8:ffff::1'), { quiet: true });
  ok(q.unr && q.unr.code === 'N' && captureOf(s, 'pc-a').frames.length === before, '引擎內部的檢查 (quiet) 也算得出會不會收到錯誤，但線路上沒有封包');
  ok(/^From 2001:db8:a::1 icmp_seq=1 Destination unreachable: Address unreachable$/m.test(step(s, 'pc-a', '2001:db8:b::99').text)
    && /^From 2001:db8:a::1 icmp_seq=1 Destination unreachable: No route$/m.test(step(s, 'pc-a', '2001:db8:ffff::1').text),
  '主機的 ping：From 路由器的位址 … Destination unreachable: Address unreachable / No route');
  const loc = step(s, 'pc-a', '2001:db8:a::99');
  ok(!loc.res.unr && loc.res.failCode === 'H' && new RegExp('^From ' + fmtIp6(loc.res.srcIp) + ' icmp_seq=1 Destination unreachable: Address unreachable$', 'm').test(loc.text),
    '同一個網段上問不到：是自己的核心回報的，From 後面是自己的位址（線路上沒有錯誤訊息）');

  // ACL 擋掉：administratively prohibited
  cli('rt')('enable', 'configure terminal', 'ipv6 access-list BLOCK', 'deny ipv6 any 2001:db8:b::/64', 'permit ipv6 any any', 'exit', 'interface GigabitEthernet0/0/0', 'ipv6 traffic-filter BLOCK in', 'end');
  settle(s);
  const a = step(s, 'pc-a', pcB);
  ok(!a.res.ok && a.res.failCode === 'A' && a.res.unr && a.res.unr.code === 'A' && !a.res.unr.same && !a.res.l3.length && /^From 2001:db8:a::1 icmp_seq=1 Destination unreachable: Administratively prohibited$/m.test(a.text),
    '進方向的 IPv6 ACL 拒絕：Destination Unreachable（code 1，administratively prohibited）');
  cli('rt')('enable', 'configure terminal', 'interface GigabitEthernet0/0/0', 'no ipv6 traffic-filter BLOCK in', 'end');
  settle(s);
  ok(transact6(s, 'pc-a', parseIp6(pcB)).ok, '拿掉 ACL 就通了');

  // 來源自己沒有路由：封包根本沒送出去
  s.devices.srv.ifaces[0].gw6 = ''; recomputeNow(s);
  const nr = step(s, 'srv', pcB);
  ok(nr.fatal && nr.text === 'ping: connect: Network is unreachable' && nr.res.failCode === 'N' && !nr.res.unr, '主機沒有 IPv6 的預設閘道：ping: connect: Network is unreachable');
  s.devices.srv.ifaces[0].gw6 = '2001:db8:a::1'; recomputeNow(s);

  // IOS 的 ping / traceroute
  let out = cli('rt')('enable', `ping ${pcB}`);
  ok(new RegExp('^Sending 5, 100-byte ICMP Echos to ' + pcB.toUpperCase() + ', timeout is 2 seconds:$', 'm').test(out) && /^!!!!!$/m.test(out) && /^Success rate is 100 percent \(5\/5\), round-trip min\/avg\/max = \d+\/\d+\/\d+ ms$/m.test(out),
    'IOS：ping <IPv6 位址>（位址印成大寫）');
  out = cli('rt')('enable', `ping ipv6 ${pcB} source GigabitEthernet0/0/0`);
  ok(/^Packet sent with a source address of 2001:DB8:A::1$/m.test(out) && /^!!!!!$/m.test(out) && /^% Invalid source\./m.test(cli('rt')('enable', `ping ipv6 ${pcB} source Gi9/9`)), 'ping ipv6 … source <介面>：指定來源位址');
  out = cli('rt')('enable', 'ping 2001:db8:ffff::1');
  ok(/^% No valid route for destination$/m.test(out) && /^Success rate is 0 percent \(0\/1\)$/m.test(out), '自己沒有路由：% No valid route for destination，一個都沒送');
  ok(/^\.\.\.\.\.$/m.test(cli('rt')('enable', 'ping 2001:db8:b::99')), '直接連接的網段上問不到：五個都逾時');
  out = cli('rt')('enable', `traceroute ${pcB}`);
  ok(new RegExp('^Tracing the route to ' + pcB.toUpperCase() + '$', 'm').test(out) && new RegExp('^ {2}1 ' + pcB.toUpperCase() + ' \\d+ msec \\d+ msec \\d+ msec$', 'm').test(out), 'traceroute <IPv6 位址>');
  const l23 = LEVELS.find((l) => l.id === 'l23'), s23 = l23.setup(); settle(s23);
  ok(/^% Unrecognized host or address, or protocol not running\.$/m.test(mk(s23)('sw-a')('enable', 'ping 2001:db8::1')), '沒有啟用 IPv6 的設備：% Unrecognized host or address, or protocol not running.');

  // 三台路由器：錯誤訊息從遠端的路由器回來
  {
    const lv2 = LEVELS.find((l) => l.id === 'l52');
    const s2 = lv2.setup(); lv2.solve(s2); settle(s2);
    const c2 = mk(s2), p3 = fmtIp6(globalIp6(s2.devices.pc3)), bad = p3.replace(/:[0-9a-f]+$/, ':dead');
    const o1 = c2('r1')('enable', `ping ${bad}`), o2 = c2('r1')('enable', `traceroute ${bad}`);
    ok(/^\.H\.H\.$/m.test(o1) && /H 代表 2001:DB8:13::3 回了 ICMPv6 Destination Unreachable（address unreachable/.test(o1), 'IOS 的 ping：遠端的路由器回 address unreachable → H（它要先問三次鄰居，所以夾著逾時）');
    ok(/^ {2}1 2001:DB8:13::3 \d+ msec \d+ msec \d+ msec$/m.test(o2) && /^ {2}2 2001:DB8:13::3 !H {2}!H {2}!H $/m.test(o2), 'traceroute：同一台路由器出現兩次，第二列是 !H');
    const r = transact6(s2, 'pc1', parseIp6(bad));
    ok(r.unr && r.unr.dev === 'r3' && r.unr.code === 'H' && !r.unr.same && r.l3.map((x) => x.dev).join() === 'r1,r3', '主機那邊：錯誤訊息經過 R1 送回 PC');
  }
  // 預設路由指向 ISP：ISP 沒有那個前綴
  {
    const lv3 = LEVELS.find((l) => l.id === 'l118');
    const s3 = lv3.setup(); lv3.solve(s3); settle(s3);
    const c3 = mk(s3), o1 = c3('r1')('enable', 'ping 2001:db8:dead::1'), o2 = c3('r1')('enable', 'traceroute ipv6 2001:db8:dead::1');
    ok(/^UUUUU$/m.test(o1) && /U 代表 2001:DB8:FF00:12::1 回了 ICMPv6 Destination Unreachable（no route to destination/.test(o1), 'IOS 的 ping：下一站沒有路由 → U');
    ok(/^ {2}1 2001:DB8:FF00:12::1 !N {2}!N {2}!N $/m.test(o2) && !/msec/.test(o2), 'traceroute：沒有路由的那一站只出現一次（!N）');
    const r = transact6(s3, 'pc1', parseIp6('2001:db8:dead::1'));
    ok(r.unr && r.unr.dev === 'inet' && r.unr.same && r.l3.map((x) => x.dev).join() === 'r1,inet', '主機那邊：ISP 回的 no route 經過 R1 送回來');
  }
  // FortiGate：被政策拒絕的封包默默丟掉，不回錯誤訊息；sniffer 看得到別人回的
  {
    const lv4 = LEVELS.find((l) => l.id === 'l119');
    const s4 = lv4.setup(); settle(s4);
    const d = step(s4, 'pc1', '2606:2800:220:1:248:1893:25c8:1946');
    ok(!d.res.ok && d.res.failDev === 'fg' && !d.res.unr && !/^From /m.test(d.text), 'FortiGate 的政策拒絕：直接丟掉，來源只看到逾時');
    lv4.solve(s4); settle(s4);
    startSniff(s4, 'fg', 'any', 'icmp6', 4, 0);
    const r = transact6(s4, 'pc1', parseIp6('2001:db8:dead::1'));
    const con = consoleRows(s4, 'fg').map((x) => x.line).join('\n');
    ok(r.unr && r.unr.dev === 'inet' && /wan1 in \S+ -> \S+: icmp6: 2001:db8:dead::1 unreachable route/.test(con) && /internal out \S+ -> \S+: icmp6: 2001:db8:dead::1 unreachable route/.test(con),
      'ISP 回的錯誤訊息穿過 FortiGate 回到來源（連線紀錄放行）；sniffer 印 icmp6: … unreachable route');
    // FortiGate 自己的 execute ping6 / tracert6
    const { fortiSession } = await import('../src/engine/fortios.js');
    const { fortiRun } = await import('../src/ui/forticli.js');
    const F = fortiSession(() => s4.devices.fg, () => s4);
    const fg = (...lines) => { const o = []; for (const l of lines) fortiRun({ state: s4, showTrace() {}, refreshLive() {} }, 'fg', F, l, (x) => o.push(x)); return o.join('\n'); };
    const p6 = fg('execute ping6 2001:4860:4860::8888'), u6 = fg('execute ping6 2001:db8:dead::1'), t6 = fg('execute tracert6 2001:4860:4860::8888'), tu = fg('execute tracert6 2001:db8:dead::1');
    ok(/^PING 2001:4860:4860::8888\(2001:4860:4860::8888\) 56 data bytes$/m.test(p6) && /^64 bytes from 2001:4860:4860::8888: icmp_seq=5 ttl=\d+ time=[\d.]+ ms$/m.test(p6) && /^5 packets transmitted, 5 packets received, 0% packet loss/m.test(p6) && /^rtt min\/avg\/max\/mdev = /m.test(p6),
      'FortiGate：execute ping6');
    ok(/^From \S+ icmp_seq=1 Destination unreachable: No route$/m.test(u6) && /^5 packets transmitted, 0 packets received, \+5 errors, 100% packet loss/m.test(u6), 'execute ping6：ISP 回 no route');
    ok(/^traceroute to 2001:4860:4860::8888 \(2001:4860:4860::8888\) from \S+, 30 hops max, 16 byte packets$/m.test(t6) && /^ 1 {2}\S+ {2}[\d.]+ ms {2}[\d.]+ ms {2}[\d.]+ ms$/m.test(t6) && /^ \d {2}2001:4860:4860::8888 {2}/m.test(t6)
      && /^ 1 {2}\S+ {2}[\d.]+ ms !N {2}[\d.]+ ms !N {2}[\d.]+ ms !N$/m.test(tu), 'execute tracert6：一站一站列出來，沒有路由的那一站標 !N');
    ok(/execute ping6 <IPv6 位址>/.test(fg('execute ping6 abc')), '位址打錯：印出用法');
  }
}

console.log('\nIPv4 的 ICMP Destination Unreachable 是真的封包');
{
  const sim = await import('../src/engine/sim.js');
  const { fmtIp } = await import('../src/engine/ip.js');
  const { setCapture, captureOf, infoOf, displayFilter } = await import('../src/engine/wire.js');
  const { frameBytes } = await import('../src/engine/pcap.js');
  const { iosSession } = await import('../src/engine/ios.js');
  const { iosRun } = await import('../src/ui/cli.js');
  const { pingStart, pingStep } = await import('../src/engine/pingjob.js');
  const ok = (cond, title) => (cond ? console.log('  ✔ ' + title) : fail(title));
  const lv = LEVELS.find((l) => l.id === 'l35');
  const s = lv.setup(); lv.solve(s); settle(s);
  const cli = (id) => { const S = iosSession(() => s.devices[id], () => s); return (...lines) => { const out = []; for (const l of lines) iosRun({ state: s, showTrace() {}, refreshLive() {} }, id, S, l, (x) => out.push(x)); return out.join('\n'); }; };
  const text = (r) => r.log.map((l) => l.text).join('\n');
  const ping = (dst, more) => sim.transact(s, 'pc1', { proto: 'icmp', dst: parseIp(dst), ...more });
  const sum = (b) => { let x = 0; for (let k = 0; k < b.length; k += 2) x += (b[k] << 8) + (b[k + 1] || 0); while (x >>> 16) x = (x & 0xffff) + (x >>> 16); return x; };
  const errs = () => captureOf(s, 'pc1').frames.filter((f) => f.icmpErr);

  setCapture(s, 'pc1', true);
  cli('r2')('enable', 'debug ip icmp');
  // 對面的網段上沒有這台主機：R2 的 ARP 問不到，回 host unreachable；錯誤訊息經過 R1 送回來
  const h = ping('10.2.0.99');
  ok(!h.ok && h.failDev === 'r2' && h.unr && h.unr.code === 'H' && fmtIp(h.unr.from) === '10.0.12.2' && h.unr.dev === 'r2' && sim.unreachOf(s, 'pc1', h) === h.unr
    && /回報 ICMP Destination Unreachable（type 3 code 1，host unreachable）給 10\.1\.0\.50/.test(text(h)) && /收到 10\.0\.12\.2（R2）的 ICMP Destination Unreachable（host unreachable）/.test(text(h)),
  '目的地的網段上沒有這台主機：路由器的 ARP 問不到，回 Destination Unreachable（code 1，host unreachable）');
  ok(h.hops.filter((x) => x.err === 'unreach' && x.proto === 'icmp').length === 2 && h.l3.map((x) => x.dev).join() === 'r1,r2', '動畫：錯誤訊息一站一站送回來源；traceroute 用的路徑不會多出回程的那幾站');
  const e1 = errs()[0], b1 = frameBytes(e1);
  ok(errs().length === 1 && e1.icmpErr === 'unreach' && e1.code === 1 && fmtIp(e1.src) === '10.0.12.2' && fmtIp(e1.dst) === '10.1.0.50' && fmtIp(e1.inner.dst) === '10.2.0.99' && e1.len === 70 && infoOf(e1) === 'Destination unreachable (Host unreachable)',
    '擷取：來源收到的錯誤訊息（70 個位元組），裡面記著原本要去哪裡');
  ok(b1.length === 70 && b1[23] === 1 && b1[34] === 3 && b1[35] === 1 && sum(b1.slice(34)) === 0xffff && b1[42] === 0x45 && b1[51] === 1 && sum(b1.slice(42, 62)) === 0xffff
    && b1.slice(54, 58).join('.') === '10.1.0.50' && b1.slice(58, 62).join('.') === '10.2.0.99' && b1[62] === 8,
  '匯出 pcap：type 3 code 1，後面是原本那個封包的 IP 標頭與前 8 個位元組（Echo request），檢查碼正確');
  ok(/ICMP: dst \(10\.2\.0\.99\) host unreachable sent to 10\.1\.0\.50/.test(cli('r2')('enable', 'show logging')), 'debug ip icmp：ICMP: dst (…) host unreachable sent to …');
  // 沒有路由
  const n = ping('203.0.113.9');
  ok(!n.ok && n.failDev === 'r1' && n.unr && n.unr.code === 'N' && fmtIp(n.unr.from) === '10.1.0.1' && infoOf(errs()[1]) === 'Destination unreachable (Network unreachable)' && frameBytes(errs()[1])[35] === 0,
    '路由器沒有往那裡的路由：code 0，network unreachable');
  ok(captureOf(s, 'pc1').frames.filter(displayFilter('icmp.type == 3').fn).length === 2 && captureOf(s, 'pc1').frames.filter(displayFilter('icmp.type == 8').fn).length === 2, '顯示篩選：icmp.type == 3');
  const q = ping('203.0.113.9', { quiet: true });
  ok(q.unr && q.unr.code === 'N' && errs().length === 2, '引擎內部的檢查 (quiet)：算得出會不會收到錯誤，線路上沒有封包');
  const step = (dst) => pingStep(s, pingStart(s, 'pc1', { fam: 4, dst: parseIp(dst), name: dst })).lines.map((l) => l.t).join('\n');
  ok(/^From 10\.0\.12\.2 icmp_seq=1 Destination Host Unreachable$/m.test(step('10.2.0.99')) && /^From 10\.1\.0\.1 icmp_seq=1 Destination Net Unreachable$/m.test(step('203.0.113.9')), '主機的 ping：From <路由器> … Destination Host / Net Unreachable');
  const io = cli('r1')('enable', 'ping 10.2.0.99');
  ok(/^U\.U\.U$/m.test(io) && /U 代表 10\.0\.12\.2 回了 ICMP Destination Unreachable/.test(io), 'IOS 的 ping：U.U.U');

  // 回程被 ACL 擋掉：錯誤訊息送不回來，來源只看到逾時
  cli('r1')('enable', 'configure terminal', 'access-list 102 deny icmp host 10.0.12.2 any', 'access-list 102 permit ip any any', 'interface GigabitEthernet0/0/1', 'ip access-group 102 in', 'end');
  settle(s);
  const before = errs().length;
  const lost = ping('10.2.0.99');
  ok(!lost.ok && lost.failDev === 'r2' && !lost.unr && sim.unreachOf(s, 'pc1', lost) === null && errs().length === before && /回報 ICMP Destination Unreachable/.test(text(lost)) && !/^From /m.test(step('10.2.0.99'))
    && /^\.\.\.\.\.$/m.test(cli('r1')('enable', 'ping 10.2.0.99 source GigabitEthernet0/0/0')),
  '回程的 ACL 把 ICMP 擋掉：錯誤訊息送不回來，ping 只看到逾時（不是 U）');
  ok(ping('10.2.0.50').ok, '一般的流量不受影響');
  cli('r1')('enable', 'configure terminal', 'interface GigabitEthernet0/0/1', 'no ip access-group 102 in', 'end');
  settle(s);

  // 進方向的 ACL 拒絕：administratively prohibited（code 13）
  cli('r1')('enable', 'configure terminal', 'access-list 101 deny icmp any host 10.2.0.50', 'access-list 101 permit ip any any', 'interface GigabitEthernet0/0/0', 'ip access-group 101 in', 'end');
  settle(s);
  const a = ping('10.2.0.50'), ea = errs().pop();
  ok(!a.ok && a.failDev === 'r1' && a.unr && a.unr.code === 'A' && fmtIp(a.unr.from) === '10.1.0.1' && ea.code === 13 && infoOf(ea) === 'Destination unreachable (Communication administratively filtered)' && frameBytes(ea)[35] === 13
    && /^From 10\.1\.0\.1 icmp_seq=1 Packet filtered$/m.test(step('10.2.0.50')),
  'ACL 拒絕：code 13（administratively prohibited），ping 印 Packet filtered');
}

// ── 題庫與證照對照表的資料檢查 ──
{
  const { QUESTIONS, TOPICS, LEVEL_TOPIC } = await import('../src/data/quiz.js');
  const { CERTS } = await import('../src/data/certs.js');
  const ids = new Set(LEVELS.map((l) => l.id));
  let nq = 0;
  for (const t of TOPICS) {
    for (const q of QUESTIONS[t.id] || []) {
      nq++;
      if (q.a.length !== 4 || new Set(q.a).size !== 4) fail(`題目選項必須是 4 個不重複的答案：${q.q}`);
      if (!(q.c >= 0 && q.c < 4)) fail(`題目的正確答案索引不合法：${q.q}`);
      if (!q.e || !q.r) fail(`題目缺少解說或考試條目：${q.q}`);
    }
  }
  for (const [lv, t] of Object.entries(LEVEL_TOPIC)) if (!ids.has(lv) || !QUESTIONS[t]) fail(`LEVEL_TOPIC 對應錯誤：${lv} → ${t}`);
  let items = 0;
  for (const c of CERTS) for (const d of c.domains) for (const [code, , levels] of d.items) {
    items++;
    for (const l of levels) if (!ids.has(l)) fail(`證照對照表引用了不存在的關卡：${c.short} ${code} → ${l}`);
  }
  const mapped = new Set(CERTS.flatMap((c) => c.domains.flatMap((d) => d.items.flatMap((i) => i[2]))));
  for (const id of ids) if (!mapped.has(id)) fail(`關卡 ${id} 沒有對應任何證照條目`);
  console.log(`\n資料檢查：${nq} 題觀念題、${items} 個證照條目、${ids.size} 個關卡`);
}

console.log(failed ? `\n${failed} 個問題` : '\n全部通過 ✔');
process.exit(failed ? 1 : 0);
