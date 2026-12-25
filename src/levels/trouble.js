// 第十章：故障排除。網路都已經「設定好了」，只是有人改壞了 — 找出問題並修正。
import { makeDevice as D, makeState, setLine, removeCable, newSsid } from '../engine/model.js';
import { parseIp, fmtIp } from '../engine/ip.js';
import { transact, macOf, vlanAllowed } from '../engine/sim.js';
import { dev, ifc, swp, link, WEB } from './util.js';

export const CHAPTERS4 = [
  { id: 10, title: '故障排除', desc: '網路原本是好的，直到有人動過它。從症狀找出原因：IP 衝突、VLAN 與 Trunk、路由、NAT、ACL、DNS。' },
];

const NAS_MAC = macOf('nas', 'eth0', 'nas');
/** 「Wi-Fi 很慢」那一關的基地台：歷年來加上去的 SSID，真的有人用的只有前兩個 */
const WIFI_SSIDS = ['Corp', 'Guest', 'IoT', 'Corp-Test', 'Printer-Setup', 'Event-2019', 'Corp-Legacy', 'Demo'];
/** 印表機送修期間，它的 192.168.1.10 已經被 DHCP 發給了 PC-1（租約還沒到期） */
function seedLease(s) {
  s.leases['rt/Gi0/0/1'] = { 'pc-1/eth0': parseIp('192.168.1.10') };
  return s;
}

export const LEVELS4 = [
  {
    id: 'l36', chapter: 10, title: '誰搶了我的 IP', subtitle: 'IP 衝突與 DHCP 保留位址', tags: ['IP 衝突', 'DHCP 保留', '位址規劃'],
    brief: '印表機上週送修，今天接回去之後辦公室就怪事不斷：印表機時好時壞、PC-1 的網路斷斷續續。另外 NAS 的網路磁碟機三不五時要重新連線，還有一台新同事的筆電完全連不上。網路線都接好了，問題出在 IP 位址的規劃，把它們找出來修好。',
    given: [
      ['辦公室網段', '192.168.1.0/24'], ['路由器 LAN', '192.168.1.1（DHCP 伺服器）'], ['印表機', '固定 192.168.1.10（不要改）'],
      ['NAS', '要永遠是 192.168.1.50'], ['NAS 的 MAC', NAS_MAC],
    ],
    learn: [
      { t: 'IP 位址衝突', d: '同一個網段裡有兩台設備用同一個 IP，別人問「誰是這個 IP」時兩台都會回答，連線就時通時不通。點設備可以看到衝突的警告。' },
      { t: '固定 IP 要避開位址池', d: 'DHCP 伺服器發出位址前會先 ping，確認沒有人在用。但那台設備如果剛好不在線上（關機、送修），位址就會被發給別人，等它回來就撞在一起。固定 IP 一定要放在位址池的範圍之外。' },
      { t: 'DHCP 保留位址', d: '想讓設備「自動取得」又「每次都一樣」，就在 DHCP 伺服器上把它的 MAC 位址綁定一個 IP。' },
      { t: '先看用戶端拿到什麼', d: '排查的第一步是 ip addr 與 ip route：IP、遮罩、閘道對不對？inet 那一行有 dynamic 就是 DHCP 給的，沒有就是有人手動填的。' },
    ],
    setup: () => seedLease(makeState([
      D('isr4321', 'rt', {
        name: 'Router', pos: [0, -5],
        init(d) {
          Object.assign(d.ifaces[1], { ip: '192.168.1.1', mask: '255.255.255.0' });
          Object.assign(d.ifaces[1].dhcp, { on: true, start: '192.168.1.10', end: '192.168.1.200', dns: '8.8.8.8' });
        },
      }),
      D('sw8', 'sw', { name: 'Switch', pos: [0, -0.5] }),
      D('pc', 'pc-1', { name: 'PC-1', pos: [-9, 4], dhcp: true }),
      D('pc', 'pc-2', { name: 'PC-2', pos: [-4.5, 5.2], dhcp: true }),
      D('printer', 'prn', { name: '印表機', pos: [0, 5.6], ip: '192.168.1.10', gw: '192.168.1.1' }),
      D('nas', 'nas', { name: 'NAS', pos: [4.5, 5.2], dhcp: true }),
      D('laptop', 'nb', { name: '新同事的筆電', pos: [9, 4], ip: '192.168.0.23', gw: '192.168.0.1', dns: '8.8.8.8' }),
    ], [['rt:Gi0/0/1', 'sw:1'], ['pc-1:eth0', 'sw:2'], ['pc-2:eth0', 'sw:3'], ['prn:eth0', 'sw:4'], ['nas:eth0', 'sw:5'], ['nb:eth0', 'sw:6']])),
    objectives: [
      {
        type: 'check', label: '網路上沒有任何 IP 位址衝突',
        test(s) {
          for (const d of Object.values(s.devices)) {
            for (const i of d.ifaces) if (i.rt.conflict) return `${d.name} 和 ${s.devices[i.rt.conflict].name} 都在用 ${fmtIp(i.rt.ip)}`;
          }
          return true;
        },
      },
      {
        type: 'check', label: '印表機維持固定 IP 192.168.1.10，而且 PC-1 連得到它',
        test(s) {
          const ip = parseIp('192.168.1.10');
          if (!dev(s, 'prn').ifaces.some((i) => i.mode === 'static' && i.rt.ip === ip)) return '印表機的 IP 被改掉了，它應該固定在 192.168.1.10';
          const r = transact(s, 'pc-1', { proto: 'icmp', dst: ip });
          if (!r.ok) return r.reason;
          return r.responder === 'prn' || `回應 192.168.1.10 的不是印表機，而是 ${s.devices[r.responder].name}`;
        },
      },
      {
        type: 'check', label: 'NAS 用 DHCP 取得位址，而且固定拿到 192.168.1.50',
        test(s) {
          const i = dev(s, 'nas').ifaces[0];
          if (i.mode !== 'dhcp') return 'NAS 應該維持「自動取得」，由 DHCP 伺服器保留位址給它';
          return (i.rt.src === 'dhcp' && i.rt.ip === parseIp('192.168.1.50')) || `NAS 目前拿到的是 ${i.rt.ip != null ? fmtIp(i.rt.ip) : '（沒有 IP）'}，不是 192.168.1.50`;
        },
      },
      { type: 'tcp', from: 'nb', to: 'nas', port: 445, label: '新同事的筆電可以開啟 NAS 的共用資料夾' },
      { type: 'dhcp', dev: 'pc-2', subnet: '192.168.1.0/24', label: 'PC-2 仍然能自動取得 IP' },
      {
        type: 'check', label: 'DHCP 的位址池避開了所有固定 IP 的設備',
        test(s) {
          const c = ifc(s, 'rt', 'Gi0/0/1').dhcp, a = parseIp(c.start), b = parseIp(c.end);
          if (!c.on || a == null || b == null) return 'Router 的 DHCP 伺服器沒有在發位址';
          for (const d of Object.values(s.devices)) {
            const i = d.ifaces.find((x) => x.mode === 'static' && x.rt.ip != null && x.rt.ip >= a && x.rt.ip <= b);
            if (i) return `${d.name} 的固定 IP ${fmtIp(i.rt.ip)} 還在位址池 ${c.start} – ${c.end} 裡：它哪天關機，這個位址又會被發給別人`;
          }
          return true;
        },
      },
    ],
    hints: [
      '點 PC-1 或印表機，設定頁面會出現「IP 位址衝突」的警告。再看 Router →「介面」→ Gi0/0/1 的 DHCP 範圍：它從 192.168.1.10 開始發。印表機送修的那幾天，192.168.1.10 就被發給了 PC-1。',
      '把 DHCP 的起始 IP 改成 192.168.1.100，前面的位址留給固定 IP 的設備。接著在同一個地方新增「保留位址」：MAC 填 NAS 的 MAC（左邊的已知資訊點一下可以複製），IP 填 192.168.1.50。',
      '新同事的筆電被手動填了 192.168.0.23，那是他家裡的網段。打開筆電的網路設定，把乙太網路改成「自動取得 (DHCP)」。',
    ],
    solve(s) {
      const d = ifc(s, 'rt', 'Gi0/0/1').dhcp;
      d.start = '192.168.1.100';
      d.reserved = [{ mac: NAS_MAC, ip: '192.168.1.50' }];
      dev(s, 'nb').ifaces[0].mode = 'dhcp';
    },
    recap: ['固定 IP 與 DHCP 位址池要分開規劃，常見的做法是把前段留給伺服器與印表機。', '保留位址讓設備維持自動取得，又有固定的 IP；換設備時只要改伺服器上的 MAC。'],
  },
  {
    id: 'l37', chapter: 10, title: '樓層之間又斷了', subtitle: 'Trunk、VLAN 與連接埠的排查', tags: ['Trunk', 'Native VLAN', 'shutdown', 'show 指令'],
    brief: '週末有人「整理」過二樓的交換器，週一早上二樓的業務部和研發部就連不到一樓的同事。線路沒有人動過，問題全在設定裡，而且不只一個。用交換器的設定頁，或 CLI 的 show 指令把它們找出來。',
    given: [
      ['業務部', 'VLAN 10 · 192.168.10.0/24'], ['研發部', 'VLAN 20 · 192.168.20.0/24'], ['樓層上行埠', '兩台都是 Gi0/9（Trunk）'],
      ['Native VLAN', '兩端都應該是 1'], ['排查用的指令', 'show interfaces status'], ['排查用的指令', 'show vlan brief'], ['排查用的指令', 'show interfaces trunk'],
    ],
    learn: [
      { t: '由下往上排查', d: '先看實體層與連接埠：有沒有燈號？埠是不是被停用 (shutdown)？再看 VLAN，最後才看 IP。' },
      { t: 'Trunk 的允許清單', d: 'Trunk 預設放行所有 VLAN。一旦有人下了 allowed vlan 10，其他 VLAN 的訊框到了這條線就被丟掉，而且不會有任何錯誤訊息。' },
      { t: 'Native VLAN 不一致', d: '沒有標籤的訊框，兩端會各自放進自己的 Native VLAN。兩端不同時，流量會悄悄跑到別的 VLAN，是安全與除錯上的大麻煩。' },
      { t: '常用的 show 指令', d: 'CLI 分頁的 show interfaces status、show vlan brief、show interfaces trunk，是排查第二層問題最常用的三個指令。' },
    ],
    setup: () => {
      const vl = (d) => d.sw.vlans.push({ id: 10, name: 'SALES' }, { id: 20, name: 'RD' });
      return makeState([
        D('c2960', 'sw1', {
          name: 'SW-1F', pos: [-5.5, -1.5],
          init(d) { vl(d); d.sw.ports['Gi0/1'].vlan = 10; d.sw.ports['Gi0/2'].vlan = 20; d.sw.ports['Gi0/9'].mode = 'trunk'; },
        }),
        D('c2960', 'sw2', {
          name: 'SW-2F', pos: [5.5, -1.5],
          init(d) {
            vl(d);
            d.sw.vlans.push({ id: 99, name: 'OLD-MGMT' });
            Object.assign(d.sw.ports['Gi0/1'], { vlan: 10, shut: true }); // 被停用
            d.sw.ports['Gi0/2'].vlan = 10; // 研發的電腦被放進業務的 VLAN
            Object.assign(d.sw.ports['Gi0/9'], { mode: 'trunk', allowed: '10', native: 99 }); // 允許清單少了 20、Native 不一致
          },
        }),
        D('pc', 'pc-s1', { name: '1F 業務', pos: [-8.5, 3.4], ip: '192.168.10.11' }),
        D('pc', 'pc-r1', { name: '1F 研發', pos: [-3, 3.4], ip: '192.168.20.11' }),
        D('pc', 'pc-s2', { name: '2F 業務', pos: [3, 3.4], ip: '192.168.10.12' }),
        D('pc', 'pc-r2', { name: '2F 研發', pos: [8.5, 3.4], ip: '192.168.20.12' }),
      ], [['pc-s1:eth0', 'sw1:Gi0/1'], ['pc-r1:eth0', 'sw1:Gi0/2'], ['pc-s2:eth0', 'sw2:Gi0/1'], ['pc-r2:eth0', 'sw2:Gi0/2'], ['sw1:Gi0/9', 'sw2:Gi0/9']]);
    },
    objectives: [
      { type: 'ping', from: 'pc-s1', to: 'pc-s2', label: '一樓業務可以 ping 到二樓業務' },
      { type: 'ping', from: 'pc-r1', to: 'pc-r2', label: '一樓研發可以 ping 到二樓研發' },
      {
        type: 'check', label: '上行埠兩端都是 Trunk，Native VLAN 都是 1',
        test(s) {
          const a = swp(s, 'sw1', 'Gi0/9'), b = swp(s, 'sw2', 'Gi0/9');
          if (a.mode !== 'trunk' || b.mode !== 'trunk') return '上行埠 Gi0/9 兩端都要是 Trunk';
          if (a.native !== b.native) return `Native VLAN 不一致：SW-1F 是 ${a.native}，SW-2F 是 ${b.native}`;
          return +a.native === 1 || `兩端的 Native VLAN 都是 ${a.native}，應該是 1`;
        },
      },
      {
        type: 'check', label: '業務部都在 VLAN 10、研發部都在 VLAN 20，上行埠兩個 VLAN 都放行',
        test(s) {
          for (const [id, v] of [['pc-s1', 10], ['pc-s2', 10], ['pc-r1', 20], ['pc-r2', 20]]) {
            const l = s.rt.links[id + ':eth0'], pc = l && dev(s, l.dev).sw && swp(s, l.dev, l.port);
            if (!pc) return `${dev(s, id).name} 沒有接到交換器`;
            if (+pc.vlan !== v) return `${dev(s, id).name} 接的 ${dev(s, l.dev).name} ${l.port} 在 VLAN ${pc.vlan}，應該是 VLAN ${v}`;
          }
          for (const id of ['sw1', 'sw2']) {
            const no = [10, 20].filter((v) => !vlanAllowed(swp(s, id, 'Gi0/9'), v));
            if (no.length) return `${dev(s, id).name} 的上行埠 Gi0/9 沒有放行 VLAN ${no.join('、')}`;
          }
          return true;
        },
      },
    ],
    hints: [
      'SW-2F →「連接埠」→ Gi0/1：進階設定裡的「停用此連接埠」被打勾了（CLI 的 show interfaces status 會顯示 disabled）。取消勾選，或在 CLI 輸入 conf t → interface gi0/1 → no shutdown。',
      'SW-2F 的 Gi0/2 接的是研發部的電腦，卻被放在 VLAN 10。把它改回 VLAN 20（show vlan brief 可以看到每個埠屬於哪個 VLAN）。',
      'SW-2F 的上行埠 Gi0/9 有兩個問題：「允許的 VLAN」只剩 10，研發的 VLAN 20 過不去，改回 all；Native VLAN 被改成 99，和一樓的 1 不一致，改回 1。兩台都下 show interfaces trunk 比對就看得出來。',
    ],
    solve(s) {
      swp(s, 'sw2', 'Gi0/1').shut = false;
      swp(s, 'sw2', 'Gi0/2').vlan = 20;
      Object.assign(swp(s, 'sw2', 'Gi0/9'), { allowed: 'all', native: 1 });
    },
    recap: ['排查時一次只改一個地方，改完就重新測試，才知道是哪個修正生效。', '同一條 Trunk 兩端的模式、Native VLAN 與允許清單都要對得起來。'],
  },
  {
    id: 'l38', kbAdd: ['troubleshooting'], chapter: 10, title: '分公司的求救電話', subtitle: '閘道、路由、NAT、ACL 與 DNS', tags: ['traceroute', '回程路由', 'NAT', 'ACL', 'DNS'],
    brief: '分公司打電話來：ERP 打不開、網站也上不去。總公司這邊也有人說上不了網。上週有外包廠商調整過兩地的設備，留下了好幾個錯誤，分散在電腦和路由器上。從用戶端開始，一站一站往外查。',
    given: [
      ['專線', '172.16.0.0/30（總公司 .1、分公司 .2）'], ['總公司 LAN', '10.1.0.0/24，閘道 10.1.0.1'], ['分公司 LAN', '10.2.0.0/24，閘道 10.2.0.1'],
      ['ERP 伺服器', '10.1.0.10'], ['可用的 DNS', '8.8.8.8'], ['排查工具', '終端機的 ping、traceroute、nslookup'],
    ],
    learn: [
      { t: '一次排一層', d: '先確認用戶端自己的 IP、遮罩、閘道，再一站一站往外查。traceroute 會告訴你封包走到哪一台就停了。' },
      { t: 'ping 通不代表服務通', d: 'ping 只測 ICMP。ACL 或防火牆可能只放行 ICMP，卻擋掉 TCP 443。要用實際的服務（curl）再測一次。' },
      { t: '去得了，回得來嗎', d: '單向的路由錯誤最難發現：封包到了目的地，回應卻被送往錯誤的方向。兩端的路由表都要看。' },
      { t: '名稱解析也是一個環節', d: 'ping 8.8.8.8 會通、開網站卻不行，通常是 DNS 的問題。nslookup 可以單獨測試。' },
    ],
    setup: () => makeState([
      setLine(D('internet', 'inet', { name: '網際網路', pos: [-7, -9.5] }), 'line1', {
        type: 'static', gw: '203.0.113.33', mask: '255.255.255.252', assign: '203.0.113.34',
      }),
      D('isr4331', 'hq', {
        name: 'HQ-Router', pos: [-7, -4.5],
        init(d) {
          Object.assign(d.ifaces[0], { ip: '203.0.113.34', mask: '255.255.255.252', gateway: '203.0.113.33', nat: false }); // 少了 NAT
          Object.assign(d.ifaces[1], { ip: '10.1.0.1', mask: '255.255.255.0' });
          Object.assign(d.ifaces[2], { ip: '172.16.0.1', mask: '255.255.255.252' });
          d.ifaces[2].aclIn = [{ action: 'permit', proto: 'icmp', src: 'any', dst: 'any', port: '' }]; // 測試用的 ACL 忘了拿掉
          d.routes.push({ dst: '10.3.0.0', mask: '255.255.255.0', via: '172.16.0.2', ad: '' }); // 回程路由打錯網段
        },
      }),
      D('isr4321', 'br', {
        name: 'Branch-Router', pos: [7, -4.5],
        init(d) {
          Object.assign(d.ifaces[0], { ip: '172.16.0.2', mask: '255.255.255.252' });
          Object.assign(d.ifaces[1], { ip: '10.2.0.1', mask: '255.255.255.0' });
          d.routes.push({ dst: '0.0.0.0', mask: '0.0.0.0', via: '172.16.0.1', ad: '' });
        },
      }),
      D('sw5', 'hq-sw', { name: 'HQ-Switch', pos: [-7, 0.3] }),
      D('sw5', 'br-sw', { name: 'BR-Switch', pos: [7, 0.3] }),
      D('tower', 'erp', { name: 'ERP 伺服器', pos: [-10.5, 4.8], ip: '10.1.0.10', gw: '10.1.0.1', services: WEB }),
      D('pc', 'hq-pc', { name: '總公司 PC', pos: [-4, 4.8], ip: '10.1.0.50', gw: '10.1.0.1', dns: '10.1.0.1' }), // DNS 指到不提供 DNS 的路由器
      D('pc', 'br-pc', { name: '分公司 PC', pos: [7, 4.8], ip: '10.2.0.50', gw: '10.2.0.254', dns: '8.8.8.8' }), // 閘道打錯
    ], [
      ['inet:line1', 'hq:Gi0/0/0'], ['hq:Gi0/0/1', 'hq-sw:1'], ['erp:eth0', 'hq-sw:2'], ['hq-pc:eth0', 'hq-sw:3'],
      ['hq:Gi0/0/2', 'br:Gi0/0/0'], ['br:Gi0/0/1', 'br-sw:1'], ['br-pc:eth0', 'br-sw:2'],
    ]),
    objectives: [
      { type: 'ping', from: 'br-pc', to: 'erp', label: '分公司 PC 可以 ping 到 ERP 伺服器' },
      { type: 'tcp', from: 'br-pc', to: 'erp', port: 443, label: '分公司 PC 可以使用 ERP (HTTPS)' },
      { type: 'tcp', from: 'hq-pc', name: 'www.example.com', port: 443, label: '總公司 PC 可以上網（https://www.example.com）' },
      { type: 'tcp', from: 'br-pc', name: 'www.example.com', port: 443, label: '分公司 PC 可以經由總公司上網' },
    ],
    hints: [
      '從用戶端開始：分公司 PC 的預設閘道填成了 10.2.0.254，但分公司路由器是 10.2.0.1。在它的終端機 ping 10.2.0.1、traceroute 10.1.0.10，可以看出封包卡在哪一站。',
      'HQ-Router →「路由」：回程路由寫成了 10.3.0.0，應該是分公司的 10.2.0.0。另外它對外的 Gi0/0/0 沒有勾 NAT，私有 IP 出不了網際網路。',
      'ping 得到 ERP、HTTPS 卻不通？看 HQ-Router →「ACL」：Gi0/0/2 的進入方向只放行了 icmp，其他全被隱含拒絕，把這條測試用的規則刪掉。最後，總公司 PC 的 DNS 指向 10.1.0.1，但這台路由器不提供 DNS，改成 8.8.8.8。',
    ],
    solve(s) {
      dev(s, 'br-pc').ifaces[0].gateway = '10.2.0.1';
      dev(s, 'hq').routes[0].dst = '10.2.0.0';
      ifc(s, 'hq', 'Gi0/0/0').nat = true;
      ifc(s, 'hq', 'Gi0/0/2').aclIn = [];
      dev(s, 'hq-pc').ifaces[0].dns = '8.8.8.8';
    },
    recap: ['故障排除的方法：確認問題 → 提出假設 → 驗證 → 修正 → 確認整體恢復 → 記錄。', '一個症狀背後可能有好幾個原因。修好一個之後要重新測試，不要假設問題只有一個。'],
  },
  {
    id: 'l39', chapter: 10, title: '明明連得上，為什麼這麼慢', subtitle: '速率、雙工與老舊設備', tags: ['iperf3', '雙工不一致', '半雙工', '效能'],
    brief: '設計部抱怨開一個檔案要等半天，可是 ping 檔案伺服器明明是通的。網路「會通」和「正常」是兩回事。用 iperf3 量出每台電腦實際跑得到多快，找出是哪一段在拖慢速度。',
    given: [
      ['網段', '192.168.1.0/24'], ['檔案伺服器', '192.168.1.10'], ['目標', '每台電腦到伺服器 500 Mbps 以上'],
      ['量測（終端機）', 'iperf3 -c 192.168.1.10'], ['檢查（CLI）', 'show interfaces status'],
    ],
    learn: [
      { t: '通，不代表正常', d: 'ping 只送幾個小封包，再慢的線都過得去。要知道實際能跑多快，得用 iperf3 這類工具灌流量。' },
      { t: '雙工不一致', d: '一端寫死全雙工、另一端自動協商時，自動的那端量得出速率卻問不到雙工，只好用半雙工。全雙工的那端想送就送，半雙工的那端一直偵測到碰撞，重傳率極高。' },
      { t: '要嘛都自動，要嘛都寫死', d: '兩端的設定方式必須一致。現在的設備都建議保持自動協商。點一條線可以看到它協商的結果。' },
      { t: 'Hub 會拖慢整個網段', d: 'Hub 只有 10 Mbps 半雙工，所有埠共用同一個碰撞網域，設備越多越慢。' },
    ],
    setup: () => makeState([
      D('c2960', 'core', { name: 'SW-Core', pos: [0, -5], init(d) { Object.assign(d.sw.ports['Gi0/9'], { speed: '100', duplex: 'full' }); } }), // 上行埠被寫死
      D('c2960', 'acc', { name: 'SW-Access', pos: [0, 0.5], init(d) { Object.assign(d.sw.ports['Gi0/3'], { speed: '100', duplex: 'full' }); } }), // 接電腦的埠也被寫死
      D('tower', 'srv', { name: '檔案伺服器', pos: [-7, -6.5], ip: '192.168.1.10' }),
      D('hub4', 'hub', { name: '舊 Hub', pos: [-6.5, 3.6] }),
      D('pc', 'pc-1', { name: '設計 PC', pos: [-9.5, 7.2], ip: '192.168.1.21' }),
      D('pc', 'pc-2', { name: '會計 PC', pos: [0, 6.2], ip: '192.168.1.22' }),
      D('pc', 'pc-3', { name: '剪輯 PC', pos: [7.5, 5], ip: '192.168.1.23' }),
    ], [['srv:eth0', 'core:Gi0/1'], ['core:Gi0/9', 'acc:Gi0/9'], ['acc:Gi0/1', 'hub:1'], ['pc-1:eth0', 'hub:2'], ['pc-2:eth0', 'acc:Gi0/2'], ['pc-3:eth0', 'acc:Gi0/3']]),
    objectives: [
      { type: 'ping', from: 'pc-2', to: 'srv', label: '會計 PC ping 得到檔案伺服器（連線本身是通的）' },
      { type: 'speed', from: 'pc-2', to: 'srv', min: 500, label: '會計 PC 到伺服器 500 Mbps 以上' },
      { type: 'speed', from: 'pc-3', to: 'srv', min: 500, label: '剪輯 PC 到伺服器 500 Mbps 以上' },
      { type: 'speed', from: 'pc-1', to: 'srv', min: 500, label: '設計 PC 到伺服器 500 Mbps 以上' },
    ],
    hints: [
      '在會計 PC 的終端機輸入 iperf3 -c 192.168.1.10 量速度，再點兩台交換器之間的線，協商結果寫著「雙工不一致」：SW-Core 的 Gi0/9 被寫死成 100 Mbps 全雙工，對面是自動協商，只好退回半雙工。把 SW-Core Gi0/9 進階設定裡的速率和雙工都改回自動協商（CLI：interface gi0/9 → no speed → no duplex）。',
      '剪輯 PC 接的 SW-Access Gi0/3 也被寫死成 100 Mbps 全雙工，而電腦的網卡是自動協商，一樣不一致。改回自動。show interfaces status 可以一眼看出哪些埠不是 a-full / a-1000。',
      '設計 PC 接在一台舊 Hub 上：10 Mbps 半雙工。把 Hub 拿掉 — 點 Hub 兩邊的線把它們拔除，再把設計 PC 直接拖到 SW-Access 上。',
    ],
    solve(s) {
      Object.assign(swp(s, 'core', 'Gi0/9'), { speed: '', duplex: '' });
      Object.assign(swp(s, 'acc', 'Gi0/3'), { speed: '', duplex: '' });
      for (const c of s.cables.filter((x) => x.a.dev === 'hub' || x.b.dev === 'hub')) removeCable(s, c.id);
      link(s, 'pc-1:eth0', 'acc:Gi0/1');
    },
    recap: ['效能問題先看實體層：速率、雙工、線材，還有路徑上有沒有舊設備。', 'show interfaces status 裡的 a-full / a-1000 是協商出來的結果；前面沒有 a- 的就是有人寫死的。'],
  },
];

// 第 10 章後來補上的關卡：index.js 最後才把它放進清單，排在整章的最後（前面那些關卡的編號才不會跟著變）
export const LEVELS99 = [
  {
    id: 'l206', chapter: 10, title: 'Wi-Fi 很慢', subtitle: '空中時間：無線是大家輪流用的。一台慢的設備、一堆沒在用的 SSID，就能把整台基地台拖垮；最低資料速率',
    tags: ['Wi-Fi', '空中時間', '最低資料速率', 'SSID', '信標', '故障排除'],
    brief: '會議室的同事抱怨 Wi-Fi 慢到連簡報都傳不上去。筆電的訊號有三格、連線速率顯示 144 Mbps，量出來卻只有 1 Mbps 左右。基地台沒有壞、交換器的埠也是 1 Gbps。這台基地台歷年來被加了一堆 SSID，還有一支停車場的舊攝影機也連在上面。請找出時間都被誰用掉了，讓會議室恢復正常，而且攝影機的錄影不能斷。',
    given: [
      ['有線', '10.0.0.0/24：NAS 10.0.0.20（檔案分享，TCP 445）· NVR 10.0.0.10 · SW 的 Gi0/5 – Gi0/8 是空的'],
      ['基地台', 'AP 接在 SW 的 Gi0/1，2.4 GHz 頻道 6 · 目前有 8 個 SSID，真的有人在用的只有 Corp（員工）與 Guest（訪客）'],
      ['會議室的筆電', '連 Corp，離基地台比較遠，用的是 2.4 GHz（連線速率 144 Mbps）'],
      ['停車場的攝影機', '舊型的無線攝影機，連 IoT 這個 SSID，把 2 Mbps 的影像送到 NVR。它有網路孔，有線的位址 10.0.0.61 已經設好，只是沒有接線'],
      ['驗收', '筆電到 NAS 量得到 65 Mbps 以上；NVR 收得到攝影機完整的 2 Mbps；基地台的最低資料速率 12 Mbps 以上、SSID 不超過 3 個'],
    ],
    learn: [
      { t: '無線是輪流用的', d: '同一個頻道上，同一時間只能有一台在送，其他人（包括基地台）都得等。所以 Wi-Fi 的容量不是「幾 Mbps」，而是「時間」：每一台佔掉多少空中時間 (airtime)。連線速率 144 Mbps 只代表「輪到你的時候」送得多快，輪不到就是零。' },
      { t: '慢的設備拖累所有人', d: '同樣送 1 MB 的資料，用 144 Mbps 送只要幾十毫秒，用 2 Mbps 送要好幾秒 —— 這段時間整個頻道都被它佔著。一支訊號很弱、只撐得起 2 Mbps 的舊攝影機要送 2 Mbps 的影像，它自己送不完（畫面會卡），而且把基地台的時間用光，別人只剩零頭。' },
      { t: '信標也要時間', d: '每個 SSID 每秒送十次信標 (beacon)，而且要用「最低的基本速率」送，好讓最遠、最舊的設備也聽得懂。最低速率是 1 Mbps 的時候，一個 SSID 就佔掉大約 2.6% 的時間；八個 SSID 是兩成，什麼資料都還沒傳。附近同頻道的基地台也一樣在佔。所以 SSID 的數量要少（一般建議三、四個以內），用 VLAN 與 802.1X 去分，不要一個用途開一個 SSID。' },
      { t: '最低資料速率', d: '把基地台的最低資料速率從 1 Mbps 調到 12 Mbps：信標變短十幾倍；連線速率撐不到 12 Mbps 的設備連不上來，等於把涵蓋範圍縮小到「訊號夠好的地方」，遠處的設備會去找更近的基地台。代價是真的很舊（只會 802.11b）或離得太遠的設備不能用了。' },
      { t: '能接線的就接線', d: '不會移動的設備（攝影機、印表機、電視、桌上型電腦）有網路孔就接線：它們不必再和手機、筆電搶空中時間，自己也穩定得多。' },
      { t: '怎麼看', d: '基地台的「無線電」分頁列出 2.4 GHz 與 5 GHz 的空中時間：信標佔多少、哪一台設備佔多少。用戶端的終端機跑 iperf3，結果會說最慢的一段是誰造成的。5 GHz 沒有 802.11b，最低就是 6 Mbps，而且這裡的攝影機只有 2.4 GHz：離基地台近、用 5 GHz 的設備不受影響。' },
    ],
    setup() {
      const wl = (d, ip) => Object.assign(d.ifaces.find((x) => x.bind.t === 'wlan'), { mode: 'static', ip, mask: '255.255.255.0' });
      const s = makeState([
        D('c2960p', 'sw', { name: 'SW', pos: [0, -6.5] }),
        D('ap', 'ap', {
          name: 'AP', pos: [0, 0],
          init(d) {
            d.wifi.ch24 = 6;
            d.wifi.ssids = WIFI_SSIDS.map((n) => newSsid({ name: n, sec: n === 'Guest' ? 'open' : 'wpa2', pass: n === 'Guest' ? '' : `Pass#${n}2026`, isolate: n === 'Guest' }));
          },
        }),
        D('nas', 'nas', { name: 'NAS', pos: [-6, -6.5], ip: '10.0.0.20', services: [{ proto: 'tcp', port: 445, name: '檔案分享 (SMB)' }] }),
        D('nvr', 'nvr', { name: 'NVR', pos: [6, -6.5], ip: '10.0.0.10' }),
        D('laptop', 'nb', { name: '會議室的筆電', pos: [5.3, 5.3], wifi: { ssid: 'Corp', pass: 'Pass#Corp2026' }, init(d) { wl(d, '10.0.0.50'); } }),
        D('wificam', 'cam', { name: '停車場的攝影機', pos: [-8, 0], ip: '10.0.0.61', wifi: { ssid: 'IoT', pass: 'Pass#IoT2026' }, init(d) { wl(d, '10.0.0.60'); d.cam = { nvr: '10.0.0.10', mbps: 2 }; } }),
      ], [['sw:Gi0/1', 'ap:eth0'], ['sw:Gi0/2', 'nas:eth0'], ['sw:Gi0/3', 'nvr:eth0']]);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'air', label: '還沒動手之前：筆電的連線速率是 144 Mbps、訊號也不差，量出來卻只有 1 Mbps 左右。最主要的原因是什麼？',
        tip: '筆電的終端機跑 iperf3 -c 10.0.0.20，看最後一行說最慢的一段是什麼；再看基地台「無線電」分頁的空中時間。',
        options: [
          { v: 'rssi', t: '訊號太弱：筆電離基地台太遠', why: '訊號是 -71 dBm，連線速率 144 Mbps：輪到它的時候送得很快。問題是幾乎輪不到。' },
          { v: 'air', t: '空中時間被用光了：慢的攝影機與一堆信標佔住頻道，筆電幾乎輪不到' },
          { v: 'port', t: '基地台接的交換器埠只有 100 Mbps', why: '那個埠是 1 Gbps。就算是 100 Mbps，也不會只剩 1 Mbps。' },
          { v: 'ch', t: '和隔壁的基地台用了同一個頻道', why: '這裡只有一台基地台，「無線電」分頁也沒有顯示頻道干擾。' },
        ],
        answer: 'air',
        explain: '連線速率只是「輪到你的時候」的速度。攝影機用 2 Mbps 的速率送影像，佔掉將近八成的時間；八個 SSID 的信標用 1 Mbps 送，再佔兩成。筆電分到的時間只剩 2%。',
      },
      { type: 'speed', from: 'nb', to: 'nas', port: 445, min: 65, label: '會議室的筆電到 NAS 跑得到 65 Mbps 以上' },
      {
        type: 'check', label: '攝影機的錄影沒有斷：NVR 收得到完整的 2 Mbps',
        test(s) {
          const c = dev(s, 'cam'), f = (s.rt.cams || {}).cam, r = f && f.rt, w = c.ifaces.find((x) => x.bind.t === 'wlan');
          if (r && r.mbps >= +c.cam.mbps - 0.2) return true;
          if (+c.cam.mbps < 2) return '攝影機的位元率被調低了：畫質要維持 2 Mbps';
          if (r && r.mbps > 0) return `NVR 只收到 ${r.mbps} Mbps（要 ${c.cam.mbps} Mbps），畫面會卡：${r.where || '路上有一段送不出這麼多'}`;
          return `NVR 收不到攝影機的影像：${w && w.rt && w.rt.note ? w.rt.note : (r && r.why) || '攝影機沒有連上網路'}。它有網路孔，有線的位址（10.0.0.61）已經設好：從攝影機拖曳到 SW 接一條線，用 SW 空的埠（Gi0/5 – Gi0/8）`;
        },
      },
      {
        type: 'check', label: '基地台的最低資料速率是 12 Mbps 以上：信標變短，太慢的設備連不上來',
        test(s) {
          const m = +dev(s, 'ap').wifi.minRate || 1;
          return m >= 12 ? true : `AP 的最低資料速率是 ${m} Mbps：信標與廣播都用這個速率送，而且只撐得起 ${m} Mbps 的設備也連得上來拖慢大家。AP →「無線電」分頁 → 最低資料速率 → 12 Mbps`;
        },
      },
      {
        type: 'check', label: '沒在用的 SSID 清掉了：不超過 3 個，Corp 與 Guest 還在',
        test(s) {
          const list = dev(s, 'ap').wifi.ssids.filter((x) => !x.off), names = list.map((x) => x.name);
          const gone = ['Corp', 'Guest'].filter((n) => !names.includes(n));
          if (gone.length) return `${gone.join('、')} 不見了：員工與訪客還在用這兩個 SSID`;
          return list.length <= 3 ? true : `AP 還有 ${list.length} 個 SSID（${names.join('、')}）：每一個都要一直送信標。只留真的有人用的（AP →「無線網路」分頁，把不用的刪掉）`;
        },
      },
      {
        type: 'ask', id: 'min', label: '把最低資料速率從 1 Mbps 調到 12 Mbps，會發生什麼事？',
        tip: '調完之後看基地台「無線電」分頁的空中時間，以及停車場攝影機的無線狀態。',
        options: [
          { v: 'fast', t: '每一台設備的連線速率都變成 12 Mbps 以上，所以比較快', why: '設備的連線速率是訊號決定的，不會因為這個設定變快。撐不到 12 Mbps 的是被拒絕，不是被加速。' },
          { v: 'both', t: '信標變短（佔的時間少十幾倍）；連線速率撐不到 12 Mbps 的設備連不上來，涵蓋範圍等於變小' },
          { v: 'far', t: '基地台的發射功率變大，訊號傳得更遠', why: '和功率無關。實際上是相反的效果：只有訊號夠好的地方才連得上。' },
          { v: 'ssid', t: '基地台會自動關掉沒有人用的 SSID', why: 'SSID 要自己刪。這個設定只決定信標用多快的速率送、多慢的設備可以連。' },
        ],
        answer: 'both',
        explain: '最低的基本速率決定信標與廣播用多快的速率送，也決定「多慢的設備可以連」。調高之後空中時間省下來，慢的設備被擋在外面：它們要嘛去找更近的基地台，要嘛改接網路線。',
      },
    ],
    hints: [
      '筆電的終端機：iperf3 -c 10.0.0.20。最後一行會說最慢的一段是筆電到 AP 的 Wi-Fi，而且 AP 的空中時間有 98% 被佔掉：停車場的攝影機佔將近八成、8 個 SSID 的信標佔兩成。AP 的「無線電」分頁也看得到同樣的數字。',
      'AP →「無線電」分頁 → 最低資料速率改成 12 Mbps。信標從兩成降到 3% 左右，筆電馬上恢復；但攝影機在那個位置只撐得起 2 Mbps，被基地台拒絕了，NVR 收不到影像。',
      '攝影機有網路孔：在場景上從攝影機拖曳到 SW 就可以接線，連接埠選攝影機的 LAN 與 SW 的 Gi0/5。它有線優先，Wi-Fi 會自己關掉，NVR 收到完整的 2 Mbps。',
      'AP →「無線網路」分頁：只留 Corp 與 Guest（IoT 原本是給攝影機用的，接線之後也不需要了），其他的刪掉。',
    ],
    solve(s) {
      const ap = dev(s, 'ap');
      ap.wifi.minRate = 12;
      ap.wifi.ssids = ap.wifi.ssids.filter((x) => ['Corp', 'Guest'].includes(x.name));
      link(s, 'cam:eth0', 'sw:Gi0/5');
      s.answers = { air: 'air', min: 'both' };
    },
    recap: ['Wi-Fi 的容量是時間：一台用很低的速率在送的設備、一堆 SSID 的信標，都會把空中時間用光，其他人連線速率再高也輪不到。', 'SSID 只留需要的幾個；最低資料速率調到 12 Mbps 左右，讓信標變短、把太慢的設備擋在外面；不會移動的設備能接線就接線。'],
  },
];
