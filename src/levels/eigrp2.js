// 第十三章補充：EIGRP 的 Query 與 stuck in active、stub、named mode
import { makeDevice as D, makeState, cloneState } from '../engine/model.js';
import { iosSession } from '../engine/ios.js';
import { advance, recompute, settle, transact } from '../engine/sim.js';
import { dev, oldLogs } from './util.js';

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
function fresh(s) {
  delete s.dyn; delete s.rt; s.clock = 0;
  for (const d of Object.values(s.devices)) delete d.rt;
  return s;
}
const ipOf = (s, id) => dev(s, id).ifaces[0].rt.ip;
const HTTPS = [{ proto: 'tcp', port: 443, name: 'HTTPS' }];
const IFS = (lines) => lines.flatMap(([n, ip, mask]) => [`interface ${n}`, `ip address ${ip} ${mask}`, 'no shutdown', 'exit']);

/**
 * 故障演練：某一台分公司的路由器停電，gap 秒之後 DC-RT 到 Hub-1 的線斷掉，再過 wait 秒看總部連不連得到機房。
 * 回傳 true 或失敗的原因（Hub-1 的 10.9.0.0/24 還在 Active、在等誰回覆）
 */
function drill(s, br, gap, wait) {
  const t = cloneState(s);
  settle(t);
  t.down = { ...(t.down || {}), [br]: true };
  recompute(t);
  advance(t, gap);
  const c = t.cables.find((x) => [x.a.dev, x.b.dev].sort().join() === 'dc,hub1');
  t.cut = { ...(t.cut || {}), [c.id]: true };
  recompute(t);
  advance(t, wait);
  const r = transact(t, 'hqpc', { proto: 'tcp', dst: ipOf(t, 'srv'), dport: 443, quiet: true });
  if (r.ok) return true;
  const e = t.devices.hub1.rt.eigrp, a = e && Object.values(e.topo).find((x) => x.active);
  const who = a ? a.active.wait.map((nk) => t.devices[nk.split('/')[0]].name).join('、') : '';
  return `${t.devices[br].name} 停電 ${gap} 秒後 Hub-1 到機房的線斷掉，再過 ${wait} 秒總部還是連不到 ERP：${a ? `Hub-1 的 10.9.0.0/24 還在 Active，在等 ${who} 回覆 Query（它已經停電了，要等 Hold time 到期或 3 分鐘後 stuck in active 才會放棄）` : r.reason}`;
}

export const LEVELS100 = [
  {
    id: 'l207', chapter: 13, title: '分公司停電之後，總部到機房斷了三分鐘', subtitle: 'EIGRP 的 Query 與 stuck in active：用 stub 縮小查詢的範圍', tags: ['EIGRP', 'DUAL', 'stub', 'named mode', '收斂時間'],
    brief: '總部的兩台 WAN 路由器 Hub-1、Hub-2 透過業者的 Metro Ethernet（同一個網段）接三個分公司，也各有一條線接機房的 DC-RT，全部跑 EIGRP AS 100。上週五先是 BR-3（山上的工地，走微波）停電，十秒後機房的施工人員碰掉了 DC-RT 到 Hub-1 的線：照理說 Hub-1 應該馬上改走 Hub-2，結果總部連不到機房整整三分鐘，Hub-1 的紀錄裡還有 %DUAL-3-SIA。請讓同樣的事情再發生時（不管是哪一個分公司先停電），總部三秒內就恢復；分公司 BR-1 店裡的 POS 主機也要照常連得到。',
    given: [
      ['機房', 'DC-RT：Gi0/0/0 10.0.1.1 ↔ Hub-1 · Gi0/0/1 10.0.2.1 ↔ Hub-2 · 伺服器網段 10.9.0.0/24（ERP 10.9.0.10，HTTPS）'],
      ['總部', 'Hub-1、Hub-2 是 named mode（router eigrp WAN）· 總部的電腦 10.1.0.50（閘道 Hub-1 的 10.1.0.1）'],
      ['Metro Ethernet', '10.0.100.0/24：Hub-1 .1、Hub-2 .2、BR-1 .11、BR-2 .12、BR-3 .13（中間是業者的交換器，你沒有權限）'],
      ['BR-1', '傳統模式（router eigrp 100）· 10.11.0.0/24 · POS 主機在 10.11.50.0/24，在 POS-FW 後面：BR-1 用靜態路由加 redistribute static 宣告出去（POS 主機 10.11.50.10，HTTPS）'],
      ['BR-2', '新換的路由器，named mode（router eigrp BRANCH）· 10.12.0.0/24'],
      ['BR-3', '傳統模式 · 10.13.0.0/24 · 微波線路，WAN 介面設了 Hello 60 秒、Hold time 300 秒'],
      ['網路設計', '分公司只是末端：除了自己的網段，不會有流量經過它們到別的地方'],
    ],
    learn: [
      { t: 'Active 與 Query', d: 'successor 不見了，又沒有 feasible successor，這條路就變成 Active：路由器先把它拿出路由表，向每一個鄰居送 Query（你還到得了嗎？），等所有鄰居都回 Reply 才選新的路裝回去。收到 Query 的鄰居自己也沒有路的話，會再往下問：查詢會一路擴散到整個網路。' },
      { t: 'stuck in active (SIA)', d: '只要有一個鄰居沒回，這條路就一直是 Active，往那裡的封包一直被丟。已經停電、但 Hold time 還沒到的鄰居永遠不會回：要等它的 Hold time 到期，鄰居被拆掉才算數。Active timer 預設 3 分鐘：一半的時候先送 SIA-Query，3 分鐘到了還沒回，就把那個鄰居重設（%DUAL-3-SIA: Route … stuck-in-active state、Neighbor … is down: stuck in active）。' },
      { t: 'Hold time 由對方決定', d: '每台路由器在 Hello 裡告訴鄰居「多久沒聽到我就當我不在」：show ip eigrp neighbors 的 Hold 是對方的設定在倒數。BR-3 為了微波線路把 Hold time 設成 300 秒，它停電之後別人要五分鐘才會發現。只把 Hold time 調短還是會等到它到期；根本的作法是讓 Hub 不要去問分公司。' },
      { t: 'eigrp stub', d: '告訴鄰居「我是末端」：只宣告自己的路（connected 直連、static 重分配的靜態、summary 彙總、redistributed 所有重分配的，可以組合；receive-only 什麼都不宣告），從別的鄰居學來的路不轉告（不會變成別人的過路路由器），鄰居也不會向 stub 送 Query（show ip eigrp neighbors detail 會寫 Suppressing queries）。只寫 eigrp stub 等於 connected summary：靠 redistribute static 宣告的網段會跟著消失。' },
      { t: 'named mode', d: 'router eigrp <名稱> → address-family ipv4 unicast autonomous-system <AS>：network、eigrp router-id、eigrp stub 寫在 address-family 底下；介面的設定（passive、Hello、Hold time、驗證、彙總）寫在 af-interface <介面>（或 af-interface default）；variance、maximum-paths、redistribute 寫在 topology base。metric 是 64 位元的 wide metric（10G 以上的線也分得出快慢），放進路由表時除以 rib-scale 128。和傳統模式的路由器照樣是鄰居。' },
    ],
    setup() {
      const s = makeState([
        D('tower', 'srv', { name: 'ERP', pos: [0, -11], ip: '10.9.0.10', gw: '10.9.0.1', services: HTTPS }),
        D('isr4331', 'dc', { name: 'DC-RT', pos: [0, -7.5] }),
        D('isr4331', 'hub1', { name: 'Hub-1', pos: [-5, -3.5] }), D('isr4331', 'hub2', { name: 'Hub-2', pos: [5, -3.5] }),
        D('pc', 'hqpc', { name: '總部的電腦', pos: [-10, -3.5], ip: '10.1.0.50', gw: '10.1.0.1' }),
        D('sw8', 'wan', { name: 'Metro Ethernet（業者）', pos: [0, 0], locked: true }),
        D('isr4321', 'br1', { name: 'BR-1', pos: [-7, 4] }), D('isr4321', 'br2', { name: 'BR-2', pos: [0, 4] }), D('isr4321', 'br3', { name: 'BR-3', pos: [7, 4] }),
        D('isr4321', 'posfw', { name: 'POS-FW', pos: [-7, 7.5] }),
        D('tower', 'pos', { name: 'POS 主機', pos: [-7, 11], ip: '10.11.50.10', gw: '10.11.50.1', services: HTTPS }),
        D('pc', 'br2pc', { name: 'BR-2 的電腦', pos: [0, 8], ip: '10.12.0.50', gw: '10.12.0.1' }),
        D('pc', 'br3pc', { name: 'BR-3 的電腦', pos: [7, 8], ip: '10.13.0.50', gw: '10.13.0.1' }),
      ], [['srv:eth0', 'dc:Gi0/0/2'], ['dc:Gi0/0/0', 'hub1:Gi0/0/0'], ['dc:Gi0/0/1', 'hub2:Gi0/0/0'], ['hqpc:eth0', 'hub1:Gi0/0/2'],
        ['hub1:Gi0/0/1', 'wan:1'], ['hub2:Gi0/0/1', 'wan:2'], ['br1:Gi0/0/0', 'wan:3'], ['br2:Gi0/0/0', 'wan:4'], ['br3:Gi0/0/0', 'wan:5'],
        ['br1:Gi0/0/1', 'posfw:Gi0/0/0'], ['posfw:Gi0/0/1', 'pos:eth0'], ['br2:Gi0/0/1', 'br2pc:eth0'], ['br3:Gi0/0/1', 'br3pc:eth0']]);
      recompute(s);
      const W = '255.255.255.252', C = '255.255.255.0';
      typeIn(s, 'dc', ['configure terminal', ...IFS([['Gi0/0/0', '10.0.1.1', W], ['Gi0/0/1', '10.0.2.1', W], ['Gi0/0/2', '10.9.0.1', C]]),
        'router eigrp 100', 'eigrp router-id 9.9.9.9', 'network 10.0.0.0 0.255.255.255', 'passive-interface Gi0/0/2', 'end', 'write memory']);
      const hub = (id, rid, ifs, lan) => typeIn(s, id, ['configure terminal', ...IFS(ifs),
        'router eigrp WAN', 'address-family ipv4 unicast autonomous-system 100', ...(lan ? ['af-interface Gi0/0/2', 'passive-interface', 'exit-af-interface'] : []),
        'network 10.0.0.0 0.255.255.255', `eigrp router-id ${rid}`, 'exit-address-family', 'end', 'write memory']);
      hub('hub1', '1.1.1.1', [['Gi0/0/0', '10.0.1.2', W], ['Gi0/0/1', '10.0.100.1', C], ['Gi0/0/2', '10.1.0.1', C]], true);
      hub('hub2', '2.2.2.2', [['Gi0/0/0', '10.0.2.2', W], ['Gi0/0/1', '10.0.100.2', C]], false);
      typeIn(s, 'br1', ['configure terminal', ...IFS([['Gi0/0/0', '10.0.100.11', C], ['Gi0/0/1', '10.11.0.1', C]]), 'ip route 10.11.50.0 255.255.255.0 10.11.0.254',
        'router eigrp 100', 'eigrp router-id 11.11.11.11', 'network 10.0.0.0 0.255.255.255', 'passive-interface Gi0/0/1', 'redistribute static metric 100000 100 255 1 1500', 'end', 'write memory']);
      typeIn(s, 'br2', ['configure terminal', ...IFS([['Gi0/0/0', '10.0.100.12', C], ['Gi0/0/1', '10.12.0.1', C]]),
        'router eigrp BRANCH', 'address-family ipv4 unicast autonomous-system 100', 'af-interface Gi0/0/1', 'passive-interface', 'exit-af-interface',
        'network 10.0.0.0 0.255.255.255', 'eigrp router-id 12.12.12.12', 'exit-address-family', 'end', 'write memory']);
      typeIn(s, 'br3', ['configure terminal', ...IFS([['Gi0/0/1', '10.13.0.1', C]]), 'interface Gi0/0/0', 'ip address 10.0.100.13 255.255.255.0', 'no shutdown',
        'ip hello-interval eigrp 100 60', 'ip hold-time eigrp 100 300', 'exit',
        'router eigrp 100', 'eigrp router-id 13.13.13.13', 'network 10.0.0.0 0.255.255.255', 'passive-interface Gi0/0/1', 'end', 'write memory']);
      typeIn(s, 'posfw', ['configure terminal', ...IFS([['Gi0/0/0', '10.11.0.254', C], ['Gi0/0/1', '10.11.50.1', C]]), 'ip route 0.0.0.0 0.0.0.0 10.11.0.1', 'end', 'write memory']);
      fresh(s);
      // 上週五下午的那三分鐘：Hub-1 留下的紀錄
      const T = 3 * 86400 - 6 * 3600, nbr = (ago, msg) => ({ dev: 'hub1', ago, sev: 5, tag: 'DUAL-5-NBRCHANGE', msg: `EIGRP-IPv4 100: Neighbor ${msg}` });
      return oldLogs(s, [
        nbr(T, '10.0.1.1 (GigabitEthernet0/0/0) is down: interface down'),
        { dev: 'hub1', ago: T - 180, sev: 3, tag: 'DUAL-3-SIA', msg: 'Route 10.9.0.0/24 stuck-in-active state in IP-EIGRP(0) 100.  Cleaning up' },
        nbr(T - 180, '10.0.100.13 (GigabitEthernet0/0/1) is down: stuck in active'),
        nbr(T - 2400, '10.0.1.1 (GigabitEthernet0/0/0) is up: new adjacency'),
        nbr(T - 5400, '10.0.100.13 (GigabitEthernet0/0/1) is up: new adjacency'),
      ]);
    },
    objectives: [
      { type: 'tcp', from: 'hqpc', to: 'srv', port: 443, label: '總部的電腦連得到機房的 ERP' },
      { type: 'tcp', from: 'hqpc', to: 'pos', port: 443, label: '總部連得到 BR-1 店裡的 POS 主機（10.11.50.10）' },
      { type: 'tcp', from: 'br2pc', to: 'srv', port: 443, label: '分公司（BR-2）連得到機房的 ERP' },
      {
        type: 'check', label: 'BR-3 停電，十秒後 DC-RT 到 Hub-1 的線斷掉：三秒內總部照樣連得到 ERP',
        test: (s) => drill(s, 'br3', 10, 3),
      },
      {
        type: 'check', label: 'BR-1 或 BR-2 停電，三秒後同一條線斷掉：三秒內總部照樣連得到 ERP',
        test(s) {
          for (const br of ['br1', 'br2']) { const r = drill(s, br, 3, 3); if (r !== true) return r; }
          return true;
        },
      },
    ],
    hints: [
      'Hub-1：show logging 有 %DUAL-3-SIA 與 Neighbor 10.0.100.13 … is down: stuck in active。show ip eigrp neighbors：BR-3 的 Hold 從 300 秒開始倒數。故障當下 show ip eigrp topology active：10.9.0.0/24 在等 10.0.100.13 回覆 (Remaining replies)。',
      'Hub-2 到機房的路並不是 Hub-1 的 feasible successor（show ip eigrp topology 10.9.0.0/24：Hub-2 報的距離和 Hub-1 自己的 FD 一樣，不小於），所以線一斷就要先問過所有鄰居。讓 Hub 不要問分公司：三台分公司都設成 eigrp stub。',
      'BR-1、BR-3 是傳統模式：router eigrp 100 → eigrp stub …。BR-2 是 named mode：router eigrp BRANCH → address-family ipv4 unicast autonomous-system 100 → eigrp stub。BR-1 的 POS 網段是重分配的靜態路由：要 eigrp stub connected static（只寫 eigrp stub 是 connected summary，POS 網段會消失）。最後在 Hub-1 用 show ip eigrp neighbors detail 確認三台都是 Suppressing queries。',
    ],
    solve(s) {
      typeIn(s, 'br1', ['configure terminal', 'router eigrp 100', 'eigrp stub connected static', 'end', 'write memory']);
      typeIn(s, 'br2', ['configure terminal', 'router eigrp BRANCH', 'address-family ipv4 unicast autonomous-system 100', 'eigrp stub', 'exit-address-family', 'end', 'write memory']);
      typeIn(s, 'br3', ['configure terminal', 'router eigrp 100', 'eigrp stub', 'end', 'write memory']);
    },
    recap: [
      'successor 斷了又沒有 feasible successor：路由器先問過所有鄰居（Query），收齊回覆 (Reply) 才裝新的路；有一個鄰居不回，整條路就卡在 Active，封包一直被丟。',
      '已經停電、Hold time 還沒到的鄰居永遠不會回：要等 Hold time 到期，或 3 分鐘的 Active timer 到了 stuck in active 把它重設。',
      'eigrp stub：末端路由器只宣告自己的路、不當過路站，鄰居也不會問它。查詢的範圍小，收斂就快；靠重分配宣告的網段要記得加 static 或 redistributed。',
      'named mode 把 EIGRP 的設定集中在 router eigrp <名稱> 底下（address-family、af-interface、topology base），metric 是 wide metric，和傳統模式的路由器照樣互為鄰居。',
    ],
  },
];
