// 第二十一章：大型資料中心；第二十二章：AI 資料中心（GPU 叢集）。設計見 PLAN.md 第 20 節。
// 交換器是 Nexus（NX-OS 的語法），設定全部用 CLI 打進去，和玩家在 CLI 分頁看到的 running-config 一致。
import { makeDevice as D, makeState, peerOf } from '../engine/model.js';
import { parseIp } from '../engine/ip.js';
import { iosSession } from '../engine/ios.js';
import { recompute, settle } from '../engine/sim.js';
import { hostRoce, jobQps, nxNoDrop } from '../engine/roce.js';
import { LSH_TEXT, dlbCfg, dlbPending, dlbRunning, lshOf } from '../engine/ecmp.js';
import { dev, ifc, link, WEB } from './util.js';

export const CHAPTERS15 = [
  { id: 21, title: '大型資料中心', desc: '幾百台交換器的 Clos 架構：用 eBGP 當 underlay、每一條上行都要用到、超額訂閱、不中斷的維護。' },
  { id: 22, title: 'AI 資料中心', desc: 'GPU 叢集的網路：前端、後端、儲存、管理四張網路，rail 的接法，RDMA 需要的無損乙太網路（PFC 與 ECN），以及大象流遇上 ECMP 的雜湊。' },
];

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
const cfg = (s, id, lines) => typeIn(s, id, ['enable', 'configure terminal', ...lines, 'end', 'copy running-config startup-config']);
/** Nexus 的第三層埠 */
const l3 = (port, ip) => [`interface ${port}`, 'no switchport', `ip address ${ip}`, 'no shutdown', 'exit'];
/** NX-OS 的 BGP 鄰居（巢狀的寫法） */
const nbr = (ip, as) => [`neighbor ${ip}`, `remote-as ${as}`, 'address-family ipv4 unicast', 'exit', 'exit'];
/** 這台設備往某個 /24 的 BGP 路由（放進路由表的那幾筆） */
/** Leaf 往 Spine 的四條上行 */
const UP4 = ['Eth1/49', 'Eth1/50', 'Eth1/51', 'Eth1/52'];
const bgpTo = (s, id, net) => ((dev(s, id).rt || {}).routes || []).filter((r) => !r.bad && r.type === 'B' && r.net === parseIp(net) && r.bits === 24);

export const LEVELS98 = [
  {
    id: 'l191', chapter: 21, title: '只用到一台 Spine', subtitle: '資料中心的 eBGP underlay：AS 怎麼編、maximum-paths、兩台 Leaf 用了同一個 AS',
    tags: ['BGP', 'eBGP', 'Spine-Leaf', 'Clos', 'maximum-paths', 'ECMP', 'Nexus', 'RFC 7938'],
    brief: '新機房的 underlay 用 eBGP：兩台 Spine 共用 AS 65000，每台 Leaf 各自一個 AS。上線之後監控顯示 Spine-2 的埠幾乎沒有流量，所有機櫃之間的流量都擠在 Spine-1；另外，應用程式伺服器（Leaf-2）連不到資料庫（Leaf-3）。Leaf-3 是上週才上架的，設定是從 Leaf-2 複製過去再改位址。請把架構修到符合設計：每台 Leaf 往其他機櫃都同時用兩台 Spine，任何一台 Spine 故障都不會中斷。',
    given: [
      ['Spine（AS 65000）', 'Spine-1 router-id 10.255.0.1 · Spine-2 router-id 10.255.0.2 · Eth1/1 – 1/3 接 Leaf-1 – 3'],
      ['Leaf 的 AS', 'Leaf-1 65101 · Leaf-2 65102 · Leaf-3 65103（設計上每台都不一樣）'],
      ['上行的位址', 'Leaf-n ↔ Spine-1：10.0.1.(2n−2)/31（Spine 是偶數）· Leaf-n ↔ Spine-2：10.0.2.(2n−2)/31'],
      ['伺服器的網段', 'Leaf-n 的 VLAN 10：10.1.n.0/24（閘道 .1，伺服器 .10）'],
      ['設計規範', '每台 Leaf 的 AS 不重複，不用 allowas-in 當補丁；每台 Leaf 的 maximum-paths 是 4'],
    ],
    learn: [
      { t: '為什麼大型機房用 eBGP', d: '幾百台交換器的 Clos 架構裡，OSPF 的一條線上下會讓整個區域重算；BGP 只把受影響的網段告訴鄰居，每一跳還能套政策。做法（RFC 7938）：每一段都是直連的 eBGP，同一層的 Spine 共用一個 AS，每台 Leaf 自己一個 AS。' },
      { t: 'BGP 預設只用一條路', d: 'Leaf 往另一個機櫃有兩條一樣好的路（經過 Spine-1 或 Spine-2），但 BGP 的最佳路徑選擇最後一定分得出高下（比到 Router ID），預設只把贏的那一條放進路由表。maximum-paths 4 讓「前面的比較都平手」的路一起放進去，才有 ECMP。' },
      { t: 'AS path 就是迴圈偵測', d: 'eBGP 收到的路由，AS path 裡如果已經有自己的 AS 就丟掉。兩台 Leaf 用了同一個 AS，彼此的網段經過 Spine 傳過來時帶著「自己的」AS，被當成迴圈 —— 兩個機櫃互相看不到，但各自到其他機櫃都正常。show ip bgp summary 的 PfxRcd 會比預期少。' },
      { t: 'Spine 為什麼共用一個 AS', d: 'Leaf-1 從 Spine-1 學到的路如果再送給 Spine-2，Spine-2 會因為 AS path 裡有 65000 而丟掉。這正是我們要的：流量永遠是 Leaf → Spine → Leaf，不會出現 Leaf → Spine → Leaf → Spine 這種繞路。Spine 各用不同的 AS 時就要 bestpath as-path multipath-relax 才能多路徑，而且故障時會出現繞路。' },
      { t: '怎麼驗證', d: 'show ip bgp summary：每個鄰居都要是 Established（最後一欄是數字，不是 Idle / Active）；show ip bgp：同一個網段有兩筆，一筆 *>、一筆 *m（multipath）；show ip route bgp：同一個網段兩個下一站。' },
    ],
    setup() {
      const s = makeState([
        D('n9332', 's1', { name: 'Spine-1', pos: [-5, -9] }),
        D('n9332', 's2', { name: 'Spine-2', pos: [5, -9] }),
        D('n93180', 'l1', { name: 'Leaf-1', pos: [-10, -3] }),
        D('n93180', 'l2', { name: 'Leaf-2', pos: [0, -3] }),
        D('n93180', 'l3', { name: 'Leaf-3', pos: [10, -3] }),
        D('rack1u', 'web', { name: 'Web 伺服器', pos: [-10, 3], ip: '10.1.1.10', gw: '10.1.1.1', services: WEB }),
        D('rack1u', 'app', { name: '應用程式伺服器', pos: [0, 3], ip: '10.1.2.10', gw: '10.1.2.1', services: WEB }),
        D('rack1u', 'db', { name: '資料庫', pos: [10, 3], ip: '10.1.3.10', gw: '10.1.3.1', services: WEB }),
      ], [
        ['s1:Eth1/1', 'l1:Eth1/49'], ['s1:Eth1/2', 'l2:Eth1/49'], ['s1:Eth1/3', 'l3:Eth1/49'],
        ['s2:Eth1/1', 'l1:Eth1/50'], ['s2:Eth1/2', 'l2:Eth1/50'], ['s2:Eth1/3', 'l3:Eth1/50'],
        ['l1:Eth1/1', 'web:eth0'], ['l2:Eth1/1', 'app:eth0'], ['l3:Eth1/1', 'db:eth0'],
      ]);
      recompute(s);
      // as：這台 Leaf 的 AS；s2as：它以為 Spine-2 是哪個 AS；mp：有沒有 maximum-paths
      const leaf = (id, n, as, s2as, mp) => cfg(s, id, ['feature bgp', 'feature interface-vlan', 'vlan 10', 'name SERVERS', 'exit',
        'interface Ethernet1/1', 'switchport access vlan 10', 'exit', 'interface Vlan10', `ip address 10.1.${n}.1/24`, 'no shutdown', 'exit',
        ...l3('Ethernet1/49', `10.0.1.${n * 2 - 1}/31`), ...l3('Ethernet1/50', `10.0.2.${n * 2 - 1}/31`),
        `router bgp ${as}`, `router-id 10.255.1.${n}`, 'address-family ipv4 unicast', `network 10.1.${n}.0/24`, ...(mp ? ['maximum-paths 4'] : []), 'exit',
        ...nbr(`10.0.1.${n * 2 - 2}`, 65000), ...nbr(`10.0.2.${n * 2 - 2}`, s2as)]);
      const spine = (id, k) => cfg(s, id, ['feature bgp', ...[1, 2, 3].flatMap((n) => l3(`Ethernet1/${n}`, `10.0.${k}.${n * 2 - 2}/31`)),
        'router bgp 65000', `router-id 10.255.0.${k}`, 'address-family ipv4 unicast', 'exit', ...[1, 2].flatMap((n) => nbr(`10.0.${k}.${n * 2 - 1}`, 65100 + n)), ...nbr(`10.0.${k}.5`, 65102)]);
      leaf('l1', 1, 65101, 65001, false); // 往 Spine-2 的鄰居 remote-as 打成 65001：一直建不起來
      leaf('l2', 2, 65102, 65000, false); // 沒有 maximum-paths
      leaf('l3', 3, 65102, 65000, false); // 從 Leaf-2 複製過來，AS 沒有改
      spine('s1', 1); spine('s2', 2);     // Spine 上 Leaf-3 的 remote-as 也照著寫成 65102
      recompute(s);
      return s;
    },
    objectives: [
      { type: 'tcp', from: 'app', to: 'db', port: 443, label: '應用程式伺服器（Leaf-2）連得到資料庫（Leaf-3）' },
      {
        type: 'check', label: '每台 Leaf 往其他兩個機櫃都有兩個下一站：兩台 Spine 都在分擔流量',
        test(s) {
          for (const [id, n] of [['l1', 1], ['l2', 2], ['l3', 3]]) {
            const d = dev(s, id);
            for (const m of [1, 2, 3]) {
              if (m === n) continue;
              const r = bgpTo(s, id, `10.1.${m}.0`);
              if (!r.length) return `${d.name} 的路由表裡沒有 10.1.${m}.0/24（Leaf-${m} 的網段）`;
              if (r.length < 2) {
                const idle = (((d.rt || {}).bgp || {}).peers || []).find((p) => p.state !== 'Established');
                return idle ? `${d.name} 往 10.1.${m}.0/24 只有一個下一站：鄰居 ${idle.ip} 沒有建立起來（${idle.why || idle.state}）`
                  : `${d.name} 往 10.1.${m}.0/24 只走 ${r[0].iface.label}：BGP 預設只把最佳的那一條放進路由表，要 maximum-paths`;
              }
            }
          }
          return true;
        },
      },
      {
        type: 'check', label: '符合設計規範：每台 Leaf 的 AS 都不一樣，沒有用 allowas-in',
        test(s) {
          const as = ['l1', 'l2', 'l3'].map((id) => +((dev(s, id).bgp || {}).asn || 0));
          if (new Set(as).size < 3) return `Leaf 的 AS 有重複（${as.join('、')}）：同一個 AS 的兩台 Leaf 會把對方的路由當成迴圈丟掉`;
          for (const id of ['l1', 'l2', 'l3', 's1', 's2']) if (((dev(s, id).bgp || {}).neighbors || []).some((n) => n.allowAs)) return `${dev(s, id).name} 用了 allowas-in：這是關掉迴圈偵測的補丁，規範要求把 AS 改對`;
          return true;
        },
      },
      { type: 'tcp', from: 'web', to: 'app', port: 443, label: 'Web 伺服器照常連得到應用程式伺服器' },
      { type: 'failover', label: 'Spine-1 整台故障：Web 伺服器照樣連得到資料庫', down: ['s1'], test: { type: 'tcp', from: 'web', to: 'db', port: 443 } },
    ],
    hints: [
      'Leaf-2：show ip bgp summary。兩個鄰居都是 Established，但各只收到 1 筆（Leaf-1 的），Leaf-3 的 10.1.3.0/24 不見了；Spine-1 的 show ip bgp 卻有 10.1.3.0/24，AS path 是 65102 —— 和 Leaf-2 自己一樣，被迴圈偵測丟掉。Leaf-3：no router bgp 65102，改用 65103 重建（router-id、address-family ipv4 unicast → network 10.1.3.0/24、maximum-paths 4、兩個 neighbor）；兩台 Spine 上 neighbor 10.0.x.5 的 remote-as 也要改成 65103。',
      'Leaf-1：show ip bgp summary，10.0.2.0 停在 Idle —— remote-as 寫成 65001，Spine-2 是 65000。router bgp 65101 → neighbor 10.0.2.0 → remote-as 65000。',
      '三台 Leaf 都要：router bgp <AS> → address-family ipv4 unicast → maximum-paths 4。show ip bgp 會出現 *m 的那一筆，show ip route bgp 同一個網段有兩個下一站。',
    ],
    solve(s) {
      cfg(s, 'l1', ['router bgp 65101', 'neighbor 10.0.2.0', 'remote-as 65000', 'exit', 'address-family ipv4 unicast', 'maximum-paths 4']);
      cfg(s, 'l2', ['router bgp 65102', 'address-family ipv4 unicast', 'maximum-paths 4']);
      cfg(s, 'l3', ['no router bgp 65102', 'router bgp 65103', 'router-id 10.255.1.3', 'address-family ipv4 unicast', 'network 10.1.3.0/24', 'maximum-paths 4', 'exit', ...nbr('10.0.1.4', 65000), ...nbr('10.0.2.4', 65000)]);
      for (const [id, k] of [['s1', 1], ['s2', 2]]) cfg(s, id, ['router bgp 65000', `neighbor 10.0.${k}.5`, 'remote-as 65103']);
    },
    recap: ['資料中心的 eBGP：Spine 共用一個 AS、每台 Leaf 自己一個；AS 重複會被迴圈偵測丟掉。', 'BGP 預設只用一條最佳路徑：要 maximum-paths 才會同時用所有的 Spine。'],
  },
  {
    id: 'l192', chapter: 22, title: 'Rail 接錯了', subtitle: 'GPU 叢集的後端網路：每張 GPU 一條 rail、用 LLDP 對線、整條路的 MTU',
    tags: ['GPU', 'AI', 'rail', '後端網路', 'LLDP', 'MTU', 'Jumbo Frame', 'Nexus'],
    brief: '新的 GPU 叢集昨天上架：三台訓練節點，每台四張 GPU，每張 GPU 有一個後端的 100G 埠（rdma1 – rdma4）。後端網路照 rail 的方式接：所有節點的 rdma1 都接到 Leaf-R1、rdma2 都接到 Leaf-R2…。今天第一個訓練工作一啟動就失敗：GPU-3 的第 2、3 張 GPU 連不到其他節點；另外，rail 4 上的大封包傳不過去，小封包卻沒事。機房的人說線「都有插、燈都有亮」。請找出接錯的線與設定，讓四條 rail 全部可以用。',
    given: [
      ['Rail 的設計', 'rail k：所有節點的 rdmak → Leaf-Rk · 網段 10.20.k.0/24 · Leaf-Rk 的 Eth1/n 接 GPU-n'],
      ['節點的位址', 'GPU-n 的 rdmak：10.20.k.(10+n)，例如 GPU-3 的 rdma2 是 10.20.2.13'],
      ['MTU', '後端網路全程 Jumbo Frame：節點的埠 9000、交換器的埠 9216'],
      ['Leaf 與 Spine', 'Leaf-R1 – R4 的 Eth1/31、1/32 上行到 Spine-1、Spine-2（eBGP，已經正常）'],
      ['這一關沒有', '前端（eth0 / eth1）、儲存（stor1 / stor2）與 BMC 的網路不在這張圖上：它們接在另外的交換器（下一關）'],
    ],
    learn: [
      { t: '後端網路是 GPU 專用的', d: '一台訓練節點同時接四張網路：前端（使用者與排程）、後端（GPU 之間交換資料）、儲存、帶外管理。後端只跑 GPU 對 GPU 的 RDMA 流量，要求不掉封包、延遲穩定、超額訂閱比 1:1，所以獨立一組交換器，每張 GPU 配一個專用的埠。' },
      { t: '什麼是 rail', d: '把每台節點的「第 k 個後端埠」都接到同一台 Leaf，這一組就是 rail k。訓練時通常是各節點同編號的 GPU 互相交換資料，照 rail 接線之後這些流量在 Leaf 上一跳就到，不經過 Spine：延遲最短，也避開 ECMP 把大流量雜湊到同一條線的問題。' },
      { t: '燈亮不代表接對', d: '兩條線插反，兩端的燈一樣會亮、位址一樣設得上去。但 rdma2 被接到 rail 3 的 Leaf 之後，它和其他節點的 rdma2 不在同一個第二層網段，ARP 永遠沒有回應。上架之後一定要用 LLDP 逐埠核對：show lldp neighbors 列出每個埠對面是哪一台、哪一個埠。' },
      { t: 'MTU 要整條路一致', d: 'RDMA 用大封包（MTU 9000）。路上只要有一個埠還是 1500，小封包（ping、建立連線）都會通，資料一開始傳就卡住。Nexus 的 MTU 設在每個介面上（mtu 9216），用 ping -M do -s 8972 從主機測最準。' },
      { t: '怎麼驗證', d: '交換器：show lldp neighbors（對面是誰）、show interface status、show interface ethernet 1/2（看 MTU）。節點的終端機：ip -br addr、ip neigh、ping -M do -s 8972 <同一條 rail 上的另一台>。' },
    ],
    setup() {
      const gpu = (n, pos) => D('gpusrv', 'gpu' + n, {
        name: 'GPU-' + n, host: 'gpu-' + n, pos,
        init(d) { for (const k of [1, 2, 3, 4]) Object.assign(d.ifaces.find((i) => i.id === 'rdma' + k), { mode: 'static', ip: `10.20.${k}.${10 + n}`, mask: '255.255.255.0', mtu: 9000 }); },
      });
      const cables = [];
      for (const k of [1, 2, 3, 4]) {
        cables.push([`r${k}:Eth1/31`, `s1:Eth1/${k}`], [`r${k}:Eth1/32`, `s2:Eth1/${k}`]);
        for (const n of [1, 2, 3]) {
          // GPU-3 的 rdma2 與 rdma3 插反了
          const leaf = n === 3 && k === 2 ? 3 : n === 3 && k === 3 ? 2 : k;
          cables.push([`gpu${n}:rdma${k}`, `r${leaf}:Eth1/${n}`]);
        }
      }
      const s = makeState([
        D('n9332', 's1', { name: 'Spine-1', pos: [-5, -11] }), D('n9332', 's2', { name: 'Spine-2', pos: [5, -11] }),
        ...[1, 2, 3, 4].map((k) => D('n9332', 'r' + k, { name: 'Leaf-R' + k, pos: [-13.5 + k * 5.4, -5] })),
        gpu(1, [-9, 3]), gpu(2, [0, 3]), gpu(3, [9, 3]),
      ], cables);
      recompute(s);
      for (const k of [1, 2, 3, 4]) {
        cfg(s, 'r' + k, ['feature bgp', 'feature interface-vlan', 'vlan 10', `name RAIL-${k}`, 'exit',
          // rail 4 的 Eth1/2（GPU-2）沒有開 Jumbo：還是預設的 1500
          ...[1, 2, 3].flatMap((n) => [`interface Ethernet1/${n}`, 'switchport access vlan 10', ...(k === 4 && n === 2 ? [] : ['mtu 9216']), 'exit']),
          'interface Vlan10', `ip address 10.20.${k}.1/24`, 'no shutdown', 'exit',
          ...l3('Ethernet1/31', `10.0.1.${k * 2 - 1}/31`), ...l3('Ethernet1/32', `10.0.2.${k * 2 - 1}/31`),
          `router bgp ${65200 + k}`, `router-id 10.255.2.${k}`, 'address-family ipv4 unicast', `network 10.20.${k}.0/24`, 'maximum-paths 2', 'exit',
          ...nbr(`10.0.1.${k * 2 - 2}`, 65200), ...nbr(`10.0.2.${k * 2 - 2}`, 65200)]);
      }
      for (const j of [1, 2]) {
        cfg(s, 's' + j, ['feature bgp', ...[1, 2, 3, 4].flatMap((k) => l3(`Ethernet1/${k}`, `10.0.${j}.${k * 2 - 2}/31`)),
          'router bgp 65200', `router-id 10.255.0.${j}`, 'address-family ipv4 unicast', 'exit', ...[1, 2, 3, 4].flatMap((k) => nbr(`10.0.${j}.${k * 2 - 1}`, 65200 + k))]);
      }
      recompute(s);
      return s;
    },
    objectives: [
      { type: 'ping', from: 'gpu1', ip: '10.20.2.13', label: 'rail 2：GPU-1 的第 2 張 GPU 碰得到 GPU-3 的（10.20.2.13）' },
      { type: 'ping', from: 'gpu2', ip: '10.20.3.13', label: 'rail 3：GPU-2 的第 3 張 GPU 碰得到 GPU-3 的（10.20.3.13）' },
      {
        type: 'check', label: '接線符合設計：每台節點的 rdmak 都接在 Leaf-Rk 的 Eth1/n（n 是節點的編號）',
        test(s) {
          for (const n of [1, 2, 3]) {
            for (const k of [1, 2, 3, 4]) {
              const c = s.cables.find((x) => (x.a.dev === 'gpu' + n && x.a.port === 'rdma' + k) || (x.b.dev === 'gpu' + n && x.b.port === 'rdma' + k));
              if (!c) return `GPU-${n} 的 rdma${k} 沒有接線`;
              const o = c.a.dev === 'gpu' + n ? c.b : c.a;
              if (o.dev !== 'r' + k || o.port !== 'Eth1/' + n) return `GPU-${n} 的 rdma${k} 接在 ${dev(s, o.dev) ? dev(s, o.dev).name : o.dev} 的 ${o.port}，應該接在 Leaf-R${k} 的 Eth1/${n}（在 Leaf 上 show lldp neighbors 可以看到每個埠對面是哪一個埠）`;
            }
          }
          return true;
        },
      },
      { type: 'ping', from: 'gpu2', ip: '10.20.4.11', size: 8972, df: true, label: 'rail 4：GPU-2 送得出 Jumbo Frame（ping -M do -s 8972 10.20.4.11）' },
      { type: 'ping', from: 'gpu1', ip: '10.20.1.12', size: 8972, df: true, label: 'rail 1 照常：GPU-1 與 GPU-2 之間的大封包傳得過去' },
    ],
    hints: [
      'Leaf-R2：show lldp neighbors。Eth1/3 對面應該是 gpu-3 的 rdma2，卻顯示 rdma3；Leaf-R3 的 Eth1/3 顯示 rdma2 —— GPU-3 的這兩條線插反了。把 GPU-3 的 rdma2 改接到 Leaf-R2 的 Eth1/3、rdma3 改接到 Leaf-R3 的 Eth1/3（先點線把它拔掉，再重新接）。',
      'rail 4：GPU-2 的終端機 ping 10.20.4.11 會通，ping -M do -s 8972 10.20.4.11 不通。Leaf-R4：show interface ethernet 1/2 的 MTU 是 1500，其他埠是 9216。',
      'Leaf-R4：configure terminal → interface ethernet 1/2 → mtu 9216。Nexus 的 MTU 是每個介面各自設定，新增的埠最容易漏掉。',
    ],
    solve(s) {
      const end = (n, k) => { const c = s.cables.find((x) => (x.a.dev === 'gpu' + n && x.a.port === 'rdma' + k) || (x.b.dev === 'gpu' + n && x.b.port === 'rdma' + k)); return c.a.dev === 'gpu' + n ? c.b : c.a; };
      Object.assign(end(3, 2), { dev: 'r2', port: 'Eth1/3' });
      Object.assign(end(3, 3), { dev: 'r3', port: 'Eth1/3' });
      cfg(s, 'r4', ['interface Ethernet1/2', 'mtu 9216']);
    },
    recap: ['rail：每台節點的第 k 個後端埠接同一台 Leaf，同編號的 GPU 一跳就到。上架後用 LLDP 逐埠核對，燈亮不代表接對。', 'RDMA 的網路全程 Jumbo Frame：Nexus 的 MTU 是每個介面各自設定。'],
  },
  {
    id: 'l193', chapter: 22, title: '一台 GPU 伺服器，四張網路', subtitle: '前端、後端、儲存、帶外管理：各接各的交換器，各有各的設計目標',
    tags: ['GPU', 'AI', '前端網路', '後端網路', '儲存網路', '帶外管理', 'BMC', 'LLDP', 'Jumbo Frame'],
    brief: '第二台訓練節點 GPU-2 今天上架。它背後有九個網路孔，分屬四張網路：前端（eth0、eth1）、後端（rdma1 – rdma4，每張 GPU 一個）、儲存（stor1、stor2）、帶外管理（BMC）。上一班的同事只來得及把後端的四條線接好、設好位址就下班了。請照機櫃的配線表把剩下三張網路接起來、設好位址：排程主機要派得了工作給它、它要讀得到儲存節點上的資料集、管理員要能從帶外網路連到它的 BMC。',
    given: [
      ['前端（使用者、排程、下載套件）', 'GPU-2 的 eth0 → FE-ToR 的 Eth1/2 · 10.10.0.12/24 · 閘道 10.10.0.1 · 排程主機 10.10.0.5'],
      ['後端（GPU 之間的 RDMA）', '已經接好：rdmak → Leaf-Rk 的 Eth1/2 · 10.20.k.12/24 · MTU 9000 · 不設閘道'],
      ['儲存（資料集、checkpoint）', 'GPU-2 的 stor1 → ST-Leaf 的 Eth1/50 · 10.30.0.12/24 · MTU 9000 · 不設閘道 · 儲存節點 10.30.0.5'],
      ['帶外管理（BMC：開關機、遠端主控台）', 'GPU-2 的 BMC → OOB-SW 的 Gi0/3 · 10.99.0.12/24 · 管理工作站 10.99.0.5'],
      ['這張圖省略的', '備援用的第二條線（eth1、stor2）與 Spine：每張網路只畫一台交換器'],
    ],
    learn: [
      { t: '為什麼一台機器要接四張網路', d: '四種流量的要求完全不一樣，混在一起誰都做不好。前端：使用者登入、排程派工作、下載套件與模型，流量小但要連得到外面。後端：GPU 之間交換梯度，量最大、不能掉封包、延遲要穩。儲存：讀資料集、寫 checkpoint，一陣一陣的大流量。帶外管理：機器當掉時還要能開關機、看主控台。' },
      { t: '後端網路：每張 GPU 一個埠', d: '後端是整座叢集最貴的一張網路：超額訂閱比 1:1（下行有多少頻寬，上行就給多少）、全程 Jumbo Frame、為 RDMA 做成無損。它只給 GPU 用，不接閘道、不連外面 —— 訓練的流量不會、也不該離開這張網路。' },
      { t: '儲存網路為什麼也要獨立', d: '訓練每隔一段時間寫一次 checkpoint，幾十 GB 一次倒出去。如果和後端共用，那幾分鐘 GPU 之間的 RDMA 就被擠到；如果和前端共用，使用者的連線全部變慢。儲存的網段一樣不設閘道：節點和儲存在同一個網段直接講話。' },
      { t: '帶外管理是保命用的', d: 'BMC（Dell 叫 iDRAC）是主機板上一台獨立的小電腦，自己有網路孔與位址。作業系統當掉、網路卡設壞了，都還能從 BMC 重開機、看螢幕。所以它接在另外一台交換器上，和其他三張網路沒有任何線相連：前面的網路全掛了，這裡還是通的。' },
      { t: '一台多張網路卡，只有一個預設閘道', d: '預設閘道只設在前端的網路卡上。儲存與後端的網段都是直連的，不需要閘道；每張網路卡都設閘道的話，主機會有好幾條預設路由，回程封包可能從另一張網路卡出去，被防火牆或反向路徑檢查丟掉。ip route get <目的地> 可以看主機實際會從哪一張網路卡送出去。' },
    ],
    setup() {
      const node = (n, pos, full) => D('gpusrv', 'gpu' + n, {
        name: 'GPU-' + n, host: 'gpu-' + n, pos,
        init(d) {
          const set = (id, v) => Object.assign(d.ifaces.find((i) => i.id === id), { mode: 'static', mask: '255.255.255.0', ...v });
          for (const k of [1, 2, 3, 4]) set('rdma' + k, { ip: `10.20.${k}.${10 + n}`, mtu: 9000 });
          if (!full) return;
          set('eth0', { ip: `10.10.0.${10 + n}`, gateway: '10.10.0.1' });
          set('stor1', { ip: `10.30.0.${10 + n}`, mtu: 9000 });
          set('bmc', { ip: `10.99.0.${10 + n}` });
        },
      });
      const cables = [['fe:Eth1/1', 'gpu1:eth0'], ['fe:Eth1/3', 'sched:eth0'], ['st:Eth1/1', 'nfs:eth0'], ['st:Eth1/49', 'gpu1:stor1'], ['oob:Gi0/1', 'admin:eth0'], ['oob:Gi0/2', 'gpu1:bmc']];
      for (const k of [1, 2, 3, 4]) for (const n of [1, 2]) cables.push([`gpu${n}:rdma${k}`, `r${k}:Eth1/${n}`]);
      const s = makeState([
        D('n93180', 'fe', { name: 'FE-ToR', pos: [-16.5, -7] }),
        ...[1, 2, 3, 4].map((k) => D('n9332', 'r' + k, { name: 'Leaf-R' + k, pos: [-15.5 + k * 5, -7] })),
        D('n93180', 'st', { name: 'ST-Leaf', pos: [10.5, -7] }),
        D('c2960', 'oob', { name: 'OOB-SW', pos: [16.5, -7] }),
        node(1, [-5.5, 2], true), node(2, [4.5, 2], false),
        D('rack1u', 'sched', { name: '排程主機', host: 'sched', pos: [-16.5, 0], ip: '10.10.0.5', gw: '10.10.0.1' }),
        D('rack1u', 'nfs', { name: '儲存節點', host: 'storage', pos: [10.5, 0], ip: '10.30.0.5', init(d) { d.ifaces[0].mtu = 9000; } }),
        D('pc', 'admin', { name: '管理工作站', pos: [16.5, 0], ip: '10.99.0.5' }),
      ], cables);
      recompute(s);
      const edge = ['spanning-tree port type edge'];
      cfg(s, 'fe', ['feature interface-vlan', 'vlan 10', 'name FRONTEND', 'exit', 'interface ethernet 1/1-3', 'switchport access vlan 10', ...edge, 'exit', 'interface Vlan10', 'ip address 10.10.0.1/24', 'no shutdown']);
      cfg(s, 'st', ['vlan 30', 'name STORAGE', 'exit', 'interface ethernet 1/1', 'switchport access vlan 30', 'mtu 9216', ...edge, 'exit', 'interface ethernet 1/49-50', 'switchport access vlan 30', 'mtu 9216', ...edge]);
      for (const k of [1, 2, 3, 4]) cfg(s, 'r' + k, ['vlan 10', `name RAIL-${k}`, 'exit', 'interface ethernet 1/1-2', 'switchport access vlan 10', 'mtu 9216', ...edge]);
      cfg(s, 'oob', ['vlan 99', 'name OOB-MGMT', 'exit', 'interface range gi0/1 - 4', 'switchport mode access', 'switchport access vlan 99', 'spanning-tree portfast']);
      recompute(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'lldp', input: 'port', label: '先核對同事接的線：Leaf-R3 的 Eth1/2 對面，是 GPU-2 的哪一個埠？',
        tip: 'Leaf-R3 的 CLI：show lldp neighbors。GPU 伺服器會送 LLDP，交換器看得到每個埠對面是哪一台、哪一個埠。',
        answer: (s) => { const p = peerOf(s, 'r3', 'Eth1/2'); return p ? p.port : 'rdma3'; },
        explain: 'rail 3 的 Leaf 接的是每台節點的第 3 個後端埠（rdma3）：同編號的 GPU 接同一台 Leaf，彼此一跳就到。',
        miss: '在 Leaf-R3 上 show lldp neighbors，Port ID 那一欄就是對面的埠。',
      },
      {
        type: 'check', label: '照配線表接線：前端、儲存、BMC 各接到自己那張網路的交換器',
        test(s) {
          for (const [nic, sw, port, what] of [['eth0', 'fe', 'Eth1/2', '前端'], ['stor1', 'st', 'Eth1/50', '儲存'], ['bmc', 'oob', 'Gi0/3', '帶外管理']]) {
            const o = peerOf(s, 'gpu2', nic), S = dev(s, sw);
            if (!o) return `GPU-2 的 ${nic}（${what}）還沒有接線：照配線表接到 ${S.name} 的 ${port}`;
            if (o.dev !== sw) return `GPU-2 的 ${nic} 是${what}網路的埠，卻接到 ${dev(s, o.dev).name}：四張網路各有各的交換器，${what}的要接 ${S.name}`;
            if (o.port !== port) return `GPU-2 的 ${nic} 接在 ${S.name} 的 ${o.port}，配線表寫的是 ${port}（只有那個埠設好了 VLAN 與 MTU）`;
          }
          return true;
        },
      },
      { type: 'ping', from: 'sched', ip: '10.10.0.12', label: '前端：排程主機連得到 GPU-2（10.10.0.12）' },
      { type: 'ping', from: 'gpu2', ip: '10.30.0.5', size: 8972, df: true, label: '儲存：GPU-2 用 Jumbo Frame 讀得到儲存節點（ping -M do -s 8972 10.30.0.5）' },
      { type: 'ping', from: 'admin', ip: '10.99.0.12', label: '帶外管理：管理工作站連得到 GPU-2 的 BMC（10.99.0.12）' },
      {
        type: 'ask', id: 'path', label: 'GPU-2 讀儲存節點（10.30.0.5）上的資料集，封包從哪一個埠出去？',
        tip: '位址都設好之後，在 GPU-2 的終端機輸入 ip route get 10.30.0.5：dev 後面就是送出去的網路卡。',
        options: [
          { v: 'eth0', t: 'eth0（前端，經過閘道）', why: '10.30.0.0/24 是 stor1 直連的網段，直連的路由比預設閘道明確。如果真的從 eth0 出去，表示 stor1 還沒有設位址。' },
          { v: 'rdma1', t: 'rdma1（後端）', why: '後端只有 10.20.k.0/24 四個網段，只給 GPU 之間的 RDMA 用。' },
          { v: 'stor1', t: 'stor1（儲存）' },
          { v: 'bmc', t: 'BMC', why: 'BMC 是另一台獨立的小電腦，只接帶外管理的網路。' },
        ],
        answer: 'stor1',
        explain: '10.30.0.0/24 是 stor1 直連的網段，所以不用閘道、直接從 stor1 送出去。四張網路各走各的網路卡，靠的就是「每張網路卡一個直連的網段，只有前端有預設閘道」。',
      },
      {
        type: 'check', label: '預設閘道只設在前端的 eth0：儲存、後端與 BMC 的網段都是直連的',
        test(s) {
          const d = dev(s, 'gpu2'), bad = d.ifaces.find((i) => i.id !== 'eth0' && i.gateway);
          if (bad) return `GPU-2 的 ${bad.id} 設了預設閘道（${bad.gateway}）：一台主機只要一個預設閘道，放在前端。${bad.id} 的網段是直連的，設了閘道反而會多出一條預設路由，封包可能從錯的網路卡出去`;
          return ifc(s, 'gpu2', 'eth0').gateway === '10.10.0.1' ? true : 'GPU-2 的 eth0 還沒有設預設閘道（10.10.0.1）：下載套件、連到其他網段都要從前端出去';
        },
      },
    ],
    hints: [
      '從 GPU-2 拖曳到交換器就可以接線，跳出來的視窗選兩端的埠：eth0 ↔ FE-ToR 的 Eth1/2、stor1 ↔ ST-Leaf 的 Eth1/50、BMC ↔ OOB-SW 的 Gi0/3。埠的型式不一樣（前端是 SFP28、儲存與後端是 QSFP28、BMC 是 RJ45），接錯交換器通常連線都插不上。',
      'GPU-2 的「網路設定」：eth0 手動設定 10.10.0.12 / 255.255.255.0 / 閘道 10.10.0.1；stor1 設 10.30.0.12 / 255.255.255.0，閘道留空，MTU 改成 9000；BMC 設 10.99.0.12 / 255.255.255.0，閘道留空。',
      '兩題觀察題：Leaf-R3 的 CLI 下 show lldp neighbors，Eth1/2 那一列的 Port ID 是 rdma3。GPU-2 的終端機下 ip route get 10.30.0.5，會看到 dev stor1（直連的網段，不經過閘道）。',
    ],
    solve(s) {
      link(s, 'gpu2:eth0', 'fe:Eth1/2'); link(s, 'gpu2:stor1', 'st:Eth1/50'); link(s, 'gpu2:bmc', 'oob:Gi0/3');
      Object.assign(ifc(s, 'gpu2', 'eth0'), { mode: 'static', ip: '10.10.0.12', mask: '255.255.255.0', gateway: '10.10.0.1' });
      Object.assign(ifc(s, 'gpu2', 'stor1'), { mode: 'static', ip: '10.30.0.12', mask: '255.255.255.0', mtu: 9000 });
      Object.assign(ifc(s, 'gpu2', 'bmc'), { mode: 'static', ip: '10.99.0.12', mask: '255.255.255.0' });
      s.answers = { lldp: 'rdma3', path: 'stor1' };
    },
    recap: ['一台訓練節點接四張網路：前端、後端、儲存、帶外管理，各有各的交換器與設計目標。', '多張網路卡的主機只設一個預設閘道（前端）；其他網路都是直連的網段。'],
  },
  {
    id: 'l194', chapter: 22, title: '訓練一跑就掉速', subtitle: '無損乙太網路：分類、no-drop、PFC 要一路到底；ECN 先、PFC 墊底；PFC watchdog',
    tags: ['RoCEv2', 'RDMA', 'PFC', 'ECN', 'DCQCN', '無損乙太網路', 'PFC watchdog', 'Nexus', 'GPU'],
    brief: '四台訓練節點的後端網路（rail 1）上線之後，訓練速度只有預期的三分之一。訓練到「彙整梯度」那一步時，GPU-1、GPU-2、GPU-3 同時把資料送給 GPU-4，交換器的計數器顯示有封包被丟掉 —— RDMA 一掉封包就整段重傳。廠商給的範本已經套在 Leaf-R1 上，但 Eth1/3 是上週才加的埠，GPU-2 用的也是比較舊的作業系統映像檔。請把這張網路做成真正的無損，再確保一張網路卡故障不會拖垮整條 rail。',
    given: [
      ['規範', 'RoCEv2 的封包標 DSCP 26（ToS 106）· 放在 priority 3 · 只有 priority 3 不丟封包'],
      ['節點的後端網路卡', 'trust dscp · PFC 只開 priority 3 · ECN（DCQCN）出廠就開著'],
      ['Leaf-R1', 'Eth1/n 接 GPU-n 的 rdma1 · 政策：QOS_MARKING（分類）、QOS_NETWORK（no-drop）、QOS_EGRESS（佇列）'],
      ['訓練工作的流量', 'GPU-1、GPU-2、GPU-3 → GPU-4（三條擠一個埠）；另外 GPU-1 → GPU-2 一條'],
      ['ECN 的門檻（廠商建議）', 'minimum-threshold 150 kbytes · maximum-threshold 3000 kbytes · drop-probability 7 · weight 0'],
      ['這一關只看 rail 1', '另外三條 rail 的設定一模一樣'],
    ],
    learn: [
      { t: 'RDMA 為什麼這麼怕掉封包', d: 'RoCEv2 把 RDMA 包在 UDP（埠 4791）裡，傳輸層沒有 TCP 那種細緻的重傳：收端發現少了一個封包就回 NAK，送端從那一個開始整段重送 (go-back-N)。只要千分之一的封包被丟掉，速率就掉一大截。所以後端網路要做成「無損」：寧可請上游暫停，也不丟。' },
      { t: 'NX-OS 的三種政策各管一件事', d: 'type qos：分類，看 DSCP 把封包放進某個 qos-group（套在封包進來的埠）。type network-qos：整台交換器的行為，哪一個 qos-group 是 no-drop（pause pfc-cos）；只能套在 system qos。type queuing：出口的佇列，頻寬與 ECN 的門檻。三個都對，RoCE 才會真的走進不丟的那個佇列。' },
      { t: 'PFC 要一路到底', d: 'PFC（802.1Qbb）是一跳一跳的：佇列快滿時對上游送 pause，只暫停某一個優先權。它要成立有三個條件 —— 交換器把 RoCE 分到 no-drop 的類別、進來的那個埠開著 PFC、上游（網路卡）也在同一個優先權開著 PFC 而且認得這是哪個優先權（trust dscp）。任何一環沒有，佇列滿了還是丟。' },
      { t: 'ECN 先、PFC 墊底', d: 'PFC 暫停的是整個優先權，不分哪一條流：一條流塞住，和它共用同一段線路的其他流一起被停住 (head-of-line blocking)。ECN 則是佇列一開始排隊就在封包上做記號，收端回 CNP，送端只把「那一條」流降速 (DCQCN)。兩個都要：平常靠 ECN，PFC 只在突然擠進來的那一瞬間接住。' },
      { t: 'PFC storm 與 watchdog', d: '網路卡或驅動程式故障時，可能不停地送 pause。交換器照著停下來，往它的佇列永遠送不出去、緩衝區塞滿，於是再對自己的上游送 pause…一張壞掉的網路卡可以讓整張網路停擺。PFC watchdog 發現某個佇列被暫停太久就把它關掉（丟掉往那個埠的封包），把災情限制在那一台。' },
      { t: '怎麼驗證', d: 'Leaf：show interface priority-flow-control（每個埠的模式、有沒有運作、pause 的次數）、show queuing interface ethernet 1/4（每個 qos-group 送了多少、丟了多少）、show policy-map system、show queuing pfc-queue。節點：mlnx_qos -i rdma1、rdma statistic show（out_of_sequence、CNP）、ib_write_bw。' },
    ],
    setup() {
      const node = (n, pos) => D('gpusrv', 'gpu' + n, {
        name: 'GPU-' + n, host: 'gpu-' + n, pos,
        // GPU-2 是舊的映像檔：網路卡還是出廠的 trust pcp
        init(d) { Object.assign(d.ifaces.find((i) => i.id === 'rdma1'), { mode: 'static', ip: `10.20.1.${10 + n}`, mask: '255.255.255.0', mtu: 9000, roce: { trust: n === 2 ? 'pcp' : 'dscp', pfc: [3], tos: 106, ecn: true } }); },
      });
      const s = makeState([
        D('n9332', 'r1', { name: 'Leaf-R1', pos: [0, -6] }),
        node(1, [-12, 2]), node(2, [-4, 2]), node(3, [4, 2]), node(4, [12, 2]),
      ], [1, 2, 3, 4].map((n) => [`gpu${n}:rdma1`, `r1:Eth1/${n}`]));
      recompute(s);
      const port = ['switchport access vlan 10', 'mtu 9216', 'spanning-tree port type edge'];
      cfg(s, 'r1', ['vlan 10', 'name RAIL-1', 'exit',
        'class-map type qos match-all RDMA', 'match dscp 26', 'exit',
        'policy-map type qos QOS_MARKING', 'class RDMA', 'set qos-group 3', 'exit', 'exit',
        'policy-map type network-qos QOS_NETWORK', 'class type network-qos c-8q-nq3', 'pause pfc-cos 3', 'mtu 9216', 'exit', 'class type network-qos c-8q-nq-default', 'mtu 9216', 'exit', 'exit',
        // 佇列的政策只分了頻寬，沒有 ECN
        'policy-map type queuing QOS_EGRESS', 'class type queuing c-out-8q-q3', 'bandwidth remaining percent 50', 'exit', 'class type queuing c-out-8q-q-default', 'bandwidth remaining percent 50', 'exit', 'exit',
        'system qos', 'service-policy type network-qos QOS_NETWORK', 'service-policy type queuing output QOS_EGRESS', 'exit',
        'interface ethernet 1/1-2', ...port, 'priority-flow-control mode on', 'service-policy type qos input QOS_MARKING', 'exit',
        'interface ethernet 1/4', ...port, 'priority-flow-control mode on', 'service-policy type qos input QOS_MARKING', 'exit',
        // 上週才加的埠：只設了 VLAN 與 MTU
        'interface ethernet 1/3', ...port]);
      s.rdma = [
        { id: 'g1-g4', from: 'gpu1', nic: 'rdma1', to: 'gpu4', toNic: 'rdma1', label: 'GPU-1 → GPU-4' },
        { id: 'g2-g4', from: 'gpu2', nic: 'rdma1', to: 'gpu4', toNic: 'rdma1', label: 'GPU-2 → GPU-4' },
        { id: 'g3-g4', from: 'gpu3', nic: 'rdma1', to: 'gpu4', toNic: 'rdma1', label: 'GPU-3 → GPU-4' },
        { id: 'g1-g2', from: 'gpu1', nic: 'rdma1', to: 'gpu2', toNic: 'rdma1', label: 'GPU-1 → GPU-2' },
      ];
      recompute(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'qg', input: 'number', label: '先看症狀：Leaf-R1 的 Eth1/4 上，被丟掉的封包（Tail Drop）落在哪一個 QOS GROUP？',
        tip: 'Leaf-R1 的 CLI：show queuing interface ethernet 1/4。每個 QOS GROUP 一個表格，看 WRED/AFD & Tail Drop Pkts 那一列哪一個不是 0（計數器隨時間累加，等幾秒再看）。',
        answer: '0',
        explain: 'RoCE 應該在 qos-group 3（no-drop），丟掉的封包卻出現在 qos-group 0：有一條流沒有被分類，掉進預設的佇列。分類是在封包「進來的那個埠」做的 —— 哪一個埠沒有套用 QOS_MARKING？',
        miss: 'show queuing interface ethernet 1/4 的輸出裡，每個 QOS GROUP 各有一個表格；Tail Drop 不是 0 的那一個就是答案。',
      },
      { type: 'rdma', only: ['g1-g4', 'g2-g4', 'g3-g4'], label: '三台節點同時送給 GPU-4：每一條都拿到公平的頻寬（約 33 Gbps），沒有封包被丟掉' },
      { type: 'rdma', only: ['g1-g2'], label: 'GPU-1 → GPU-2 這一條不會被別人的塞車拖慢（約 65 Gbps）' },
      {
        type: 'check', label: '符合規範：每張後端網路卡都是 trust dscp、PFC 只開 priority 3、ToS 106；Leaf-R1 只有 priority 3 不丟',
        test(s) {
          for (const n of [1, 2, 3, 4]) {
            const d = dev(s, 'gpu' + n), r = hostRoce(d, 'rdma1');
            if (r.trust !== 'dscp') return `${d.name} 的 rdma1 還是 trust pcp：RoCE 的封包沒有 VLAN 標籤，網路卡把它當成 priority 0，交換器對 priority 3 送的 pause 它不會理（mlnx_qos -i rdma1 可以看）`;
            if (r.pfc.length !== 1 || r.pfc[0] !== 3) return `${d.name} 的 rdma1 的 PFC 開在 ${r.pfc.length ? 'priority ' + r.pfc.join('、') : '沒有任何優先權'}：規範是只開 priority 3`;
            if (r.tos !== 106) return `${d.name} 的 rdma1 的 RoCE ToS 是 ${r.tos}：規範是 106（DSCP 26 加上 ECT，交換器才能標記 ECN）`;
          }
          const nd = nxNoDrop(dev(s, 'r1')), cos = Object.values(nd);
          if (cos.length !== 1 || cos[0] !== 3) return `Leaf-R1 的 no-drop 是 ${cos.length ? 'priority ' + cos.join('、') : '沒有'}：規範是只有 priority 3（全部都不丟的話，一般流量塞車也會把上游暫停）`;
          return true;
        },
      },
      { type: 'rdma', storm: ['gpu4:rdma1'], label: 'GPU-4 的網路卡故障、一直送 pause：GPU-1 → GPU-2 的訓練流量照常' },
    ],
    hints: [
      'GPU-2 的終端機：mlnx_qos -i rdma1，第二行是 Priority trust state: pcp（其他三台是 dscp）。sudo mlnx_qos -i rdma1 --trust dscp，或在「網路設定」的 rdma1 把信任改成 dscp。trust 是 pcp 的時候，交換器送的 pause 攔不住它，Leaf-R1 的 Eth1/2 進來的緩衝區會滿。',
      'Leaf-R1：show interface priority-flow-control，Eth1/3 是 Auto / Off（其他埠是 On / On）；show running-config 裡 Eth1/3 也少了 service-policy type qos input QOS_MARKING。configure terminal → interface ethernet 1/3 → priority-flow-control mode on → service-policy type qos input QOS_MARKING。',
      '到這裡封包不丟了，但 GPU-1 → GPU-2 還是被拖慢：只靠 PFC 會把整個 priority 3 暫停。開 ECN：policy-map type queuing QOS_EGRESS → class type queuing c-out-8q-q3 → random-detect minimum-threshold 150 kbytes maximum-threshold 3000 kbytes drop-probability 7 weight 0 ecn。最後一項是故障演練：設定模式下 priority-flow-control watch-dog-interval on。',
    ],
    solve(s) {
      ifc(s, 'gpu2', 'rdma1').roce.trust = 'dscp';
      cfg(s, 'r1', ['interface ethernet 1/3', 'priority-flow-control mode on', 'service-policy type qos input QOS_MARKING', 'exit',
        'policy-map type queuing QOS_EGRESS', 'class type queuing c-out-8q-q3', 'random-detect minimum-threshold 150 kbytes maximum-threshold 3000 kbytes drop-probability 7 weight 0 ecn', 'exit', 'exit',
        'priority-flow-control watch-dog-interval on']);
      s.answers = { qg: '0' };
    },
    recap: ['RoCE 要不掉封包：分類（type qos）、no-drop（network-qos 的 pause pfc-cos）、每一跳的 PFC（交換器的埠與網路卡）缺一不可。', 'ECN 先、PFC 墊底：只靠 PFC 會連沒塞車的流一起暫停；PFC watchdog 讓一張壞掉的網路卡拖不垮整張網路。'],
  },
  {
    id: 'l195', chapter: 22, title: '八條大象流，擠在兩條線上', subtitle: 'ECMP 是照流分、不是照量分：雜湊看哪些欄位、UDP 來源埠的熵、動態負載平衡 (DLB)',
    tags: ['ECMP', '雜湊', '大象流', 'RoCEv2', 'Queue Pair', 'DLB', 'flowlet', 'Nexus', 'GPU'],
    brief: '三個機櫃的 GPU 叢集，後端網路是「一櫃一台 Leaf」加四台 Spine：每台 Leaf 往下四條 100G、往上也是四條 100G，帳面上是 1:1，不應該塞車。但訓練一開始，GPU-1 同時把資料送給 GPU-2 與 GPU-3（四張網路卡各兩條連線，一共八條），每一條都只有預期的一半。監控上 Leaf-1 的四條上行有兩條跑滿、另外兩條是空的。這張網路已經是無損的（PFC 與 ECN 都設好了），沒有封包被丟掉。請讓八條連線都跑到 40 Gbps 以上（平分的話每條 50 Gbps）。',
    given: [
      ['拓撲', 'Leaf-n 的 Eth1/1 – 1/4 接 GPU-n 的 rdma1 – rdma4 · Eth1/49 – 1/52 接 Spine-1 – 4'],
      ['位址', 'GPU-n 的 rdmaK：10.20.n.(10+K)/24，閘道是 Leaf-n 的 Vlan10（10.20.n.1）· Leaf-n ↔ Spine-k：10.0.k.(2n−2)/31'],
      ['訓練工作', 'GPU-1 的 rdmaK → GPU-2 的 rdmaK、GPU-1 的 rdmaK → GPU-3 的 rdmaK（K = 1 – 4）· RoCEv2，UDP 目的埠 4791'],
      ['機型', 'Leaf：Nexus 9364C-GX（支援動態負載平衡 DLB）· Spine：Nexus 9332C'],
      ['規範', '三台 Leaf 的負載分擔設定要一致 · RDMA 的封包不能亂序'],
      ['維護時段', '現在可以重新開機任何一台交換器，訓練工作會自己重連'],
    ],
    learn: [
      { t: 'ECMP 是照流分，不是照量分', d: '好幾條一樣好的路，交換器對每個封包算一個雜湊值（位址、埠…）來挑。同一條流每次算出來都一樣、永遠走同一條路，封包才不會亂序。但雜湊不知道每條流有多大，也不看哪條路現在多忙。幾千條小流量時每條路會差不多；AI 訓練的流量是「很少、很大」（大象流）：八條流分到四條路，剛好每條兩個的機率不到 4%。' },
      { t: '熵：雜湊要有東西可以分', d: 'RoCEv2 的目的埠固定是 4791，能變的只有 UDP 來源埠 —— 核心照兩端的 QP（Queue Pair）編號算出來，同一個 QP 的封包都一樣。一條連線只開一個 QP，就只有一個來源埠。NCCL_IB_QPS_PER_CONNECTION=4 讓每條連線開四個 QP、四個來源埠：交換器看到的流從 8 條變成 32 條，每條小了、數量多了，分起來就平均得多。' },
      { t: '雜湊看哪些欄位', d: 'NX-OS 的 ip load-sharing address source-destination port source-destination（預設）會把第四層的埠算進去；只寫 address source-destination 就只看位址，同一對位址之間開再多 QP 也全部走同一條。show ip load-sharing 看模式與種子（Universal-id）；show routing hash <來源> <目的> <來源埠> <目的埠> 看某一條流被分到哪一條。' },
      { t: '種子與雜湊極化', d: '每台交換器的 Universal-id 都不一樣。如果兩層交換器用同樣的雜湊與種子，上一層分到同一條路的流，到下一層又會全部挑到同一個位置（雜湊極化）。換一個種子可以讓現在這幾條流重新洗牌，但那只是運氣：下一個工作的 QP 編號不一樣，又會撞在一起。' },
      { t: '動態負載平衡 (DLB)', d: 'flowlet 模式：一條流中間停頓超過一小段時間（flowlet-aging）之後，下一批封包換一條路也不會亂序；交換器替它挑當下最不忙的那一條。per-packet 模式：每個封包各自挑路，最平均，但到達的順序會亂 —— RoCE 的 RC QP 把亂序當成掉封包、整段重傳，除非網路卡能重組。NX-OS：hardware profile dlb → dlb-interface …，要重新開機才生效。' },
      { t: '乾脆避開：rail 的接法', d: '22-1 的 rail-optimized 設計把同編號的 GPU 接到同一台 Leaf：同一條 rail 的流量一跳就到，根本不經過 Spine，也就沒有 ECMP 撞在一起的問題。這一關是一櫃一台 Leaf 的接法，跨機櫃的流量全部要過 Spine，所以負載分擔做得好不好直接決定訓練的速度（整個工作等的是最慢的那一條連線）。' },
      { t: '怎麼驗證', d: 'Leaf：show ip load-sharing、show routing hash、show hardware profile dlb、show interface ethernet 1/49（output rate）；2D 拓撲圖的「流量熱圖」看每條上行的使用率。GPU 節點：rdma res show qp（每個 QP 與它的 UDP 來源埠）、echo $NCCL_IB_QPS_PER_CONNECTION。' },
    ],
    setup() {
      const node = (n, pos) => D('gpusrv', 'gpu' + n, {
        name: 'GPU-' + n, host: 'gpu-' + n, pos,
        init(d) {
          for (const k of [1, 2, 3, 4]) Object.assign(d.ifaces.find((i) => i.id === 'rdma' + k), { mode: 'static', ip: `10.20.${n}.${10 + k}`, mask: '255.255.255.0', mtu: 9000, roce: { trust: 'dscp', pfc: [3], tos: 106, ecn: true } });
          // 後端的網段走各自的網路卡出去（預設閘道留給前端的網路卡）
          d.routes = [1, 2, 3, 4].map((k) => ({ dst: '10.20.0.0', mask: '255.255.0.0', via: `10.20.${n}.1`, outIf: 'rdma' + k, ad: '' }));
        },
      });
      const s = makeState([
        ...[1, 2, 3, 4].map((k) => D('n9332', 's' + k, { name: 'Spine-' + k, pos: [-15 + k * 6, -10] })),
        // Leaf-1 開機時系統挑的 universal-id（每一台都不一樣）
        ...[1, 2, 3].map((n) => D('n9364', 'l' + n, { name: 'Leaf-' + n, pos: [-24 + n * 12, -3], init(d) { if (n === 1) d.uid = 2913458696; } })),
        node(1, [-12, 4]), node(2, [0, 4]), node(3, [12, 4]),
      ], [
        ...[1, 2, 3, 4].flatMap((k) => [1, 2, 3].map((n) => [`s${k}:Eth1/${n}`, `l${n}:Eth1/${48 + k}`])),
        ...[1, 2, 3].flatMap((n) => [1, 2, 3, 4].map((k) => [`gpu${n}:rdma${k}`, `l${n}:Eth1/${k}`])),
      ]);
      recompute(s);
      // 無損乙太網路：每一台都一樣（上一關的成果）
      const qos = ['class-map type qos match-all RDMA', 'match dscp 26', 'exit',
        'policy-map type qos QOS_MARKING', 'class RDMA', 'set qos-group 3', 'exit', 'exit',
        'policy-map type network-qos QOS_NETWORK', 'class type network-qos c-8q-nq3', 'pause pfc-cos 3', 'mtu 9216', 'exit', 'class type network-qos c-8q-nq-default', 'mtu 9216', 'exit', 'exit',
        'policy-map type queuing QOS_EGRESS', 'class type queuing c-out-8q-q3', 'bandwidth remaining percent 50', 'random-detect minimum-threshold 150 kbytes maximum-threshold 3000 kbytes drop-probability 7 weight 0 ecn', 'exit',
        'class type queuing c-out-8q-q-default', 'bandwidth remaining percent 50', 'exit', 'exit',
        'system qos', 'service-policy type network-qos QOS_NETWORK', 'service-policy type queuing output QOS_EGRESS', 'service-policy type qos input QOS_MARKING', 'exit',
        'priority-flow-control watch-dog-interval on'];
      const up = (port, ip) => [`interface ${port}`, 'no switchport', 'mtu 9216', `ip address ${ip}`, 'no shutdown', 'exit'];
      for (const n of [1, 2, 3]) {
        cfg(s, 'l' + n, ['feature bgp', 'feature interface-vlan', 'vlan 10', 'name BACKEND', 'exit', ...qos,
          'interface ethernet 1/1-4', 'switchport access vlan 10', 'mtu 9216', 'spanning-tree port type edge', 'priority-flow-control mode on', 'exit',
          'interface Vlan10', `ip address 10.20.${n}.1/24`, 'mtu 9216', 'no shutdown', 'exit',
          ...[1, 2, 3, 4].flatMap((k) => up(`Ethernet1/${48 + k}`, `10.0.${k}.${n * 2 - 1}/31`)),
          // 範本是從舊的校園網路改來的：雜湊只看位址
          'ip load-sharing address source-destination',
          `router bgp ${65100 + n}`, `router-id 10.255.1.${n}`, 'address-family ipv4 unicast', `network 10.20.${n}.0/24`, 'maximum-paths 4', 'exit',
          ...[1, 2, 3, 4].flatMap((k) => nbr(`10.0.${k}.${n * 2 - 2}`, 65000))]);
      }
      for (const k of [1, 2, 3, 4]) {
        cfg(s, 's' + k, ['feature bgp', ...qos, ...[1, 2, 3].flatMap((n) => up(`Ethernet1/${n}`, `10.0.${k}.${n * 2 - 2}/31`)),
          'router bgp 65000', `router-id 10.255.0.${k}`, 'address-family ipv4 unicast', 'exit', ...[1, 2, 3].flatMap((n) => nbr(`10.0.${k}.${n * 2 - 1}`, 65100 + n))]);
      }
      s.rdma = [2, 3].flatMap((t) => [1, 2, 3, 4].map((k) => ({ id: `g1n${k}-g${t}`, from: 'gpu1', nic: 'rdma' + k, to: 'gpu' + t, toNic: 'rdma' + k, label: `GPU-1 rdma${k} → GPU-${t}` })));
      settle(s); // 開場就是已經上線、BGP 都建好的樣子
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'used', input: 'number', label: '先看症狀（動手修之前）：Leaf-1 往 Spine 的四條上行（Eth1/49 – 1/52），有幾條在送訓練的流量？',
        tip: '切到 2D 拓撲圖（右上角的按鈕，或按 T），打開「流量熱圖」：每一條線標出使用率。或 Leaf-1 的 CLI：show interface ethernet 1/49，看 output rate，四條各看一次（計數器要等幾秒才有數字）。',
        answer: '2',
        explain: '路由表裡四條路都在（show ip route 看得到四個下一站），路由沒有問題。流量走哪一條是雜湊決定的：開場時八條流的雜湊值只落在兩個位置上，另外兩條上行完全是空的。',
        miss: (s, got) => (String(got).trim() === '4' ? '現在四條都在送，表示已經修好了。這一題問的是一開始的症狀：四條上行裡只有一半有流量' : '四條上行各看一次：流量熱圖上有顏色的、或 show interface 的 output rate 不是 0 的才算。'),
      },
      {
        type: 'ask', id: 'sport', input: 'number', label: 'GPU-1 的 rdma1 → GPU-2 這條連線，第一個 QP 送出去的封包，UDP 來源埠是多少？',
        tip: 'GPU-1 的終端機：rdma res show qp。每個 QP 一行（lqpn、rqpn 是兩端的 QP 編號），下面的說明列出每條連線的 UDP 來源埠。拿到之後可以在 Leaf-1 上 show routing hash 10.20.1.11 10.20.2.11 <來源埠> 4791，看這個 QP 被分到哪一條上行。',
        answer: (s) => String(((jobQps(s, s.rdma || [])['g1n1-g2'] || [])[0] || {}).sport || ''),
        explain: 'RoCEv2 的目的埠永遠是 4791，交換器分不出誰是誰；能拿來分的只有來源埠。它是核心照兩端的 QP 編號算出來的：同一個 QP 的每個封包都一樣（所以永遠走同一條路），不同的 QP 不一樣。',
        miss: 'rdma res show qp 的說明裡，rdma1 → GPU-2 那一行的第一個數字（在 49152 – 65535 之間）。',
      },
      {
        type: 'ask', id: 'entropy', label: 'Leaf 一開始的負載分擔模式是 address source-destination。同一對位址之間開 4 個 QP（UDP 來源埠各不相同），它們在 Leaf-1 會怎麼走？',
        tip: 'Leaf-1：show ip load-sharing。想實際試的話：GPU-1 上 export NCCL_IB_QPS_PER_CONNECTION=4，再看熱圖有沒有變。',
        options: [
          { v: 'same', t: '四個 QP 全部走同一條上行' },
          { v: 'spread', t: '分散到不同的上行', why: '這個模式的雜湊只看來源與目的位址，埠不算在內：四個 QP 的位址一樣，算出來的值也一樣。' },
          { v: 'rr', t: '每個封包輪流走四條上行', why: 'ECMP 預設是照流分，不是每個封包輪流（那樣封包會亂序）。' },
        ],
        answer: 'same',
        explain: '雜湊要有東西可以分（熵），而且要把它算進去：QP 再多，雜湊不看埠就沒有用。反過來，雜湊看了埠、但每條連線只有一個 QP，也只有八條流可以分。',
      },
      { type: 'rdma', min: 40, label: '八條連線都跑到 40 Gbps 以上（平分是每條 50 Gbps）' },
      {
        type: 'check', label: '符合規範：三台 Leaf 的負載分擔一致（雜湊有算進第四層的埠，或上行交給 DLB 的 flowlet 模式）',
        test(s) {
          for (const n of [1, 2, 3]) {
            const d = dev(s, 'l' + n), run = dlbRunning(s, d), want = dlbCfg(d);
            if (want && want.mode === 'per-packet') return `${d.name} 的 DLB 設成 per-packet：同一條流的封包會分散到好幾條路、到達的順序會亂，RDMA 會把它當成掉封包。規範要求不能亂序（用 flowlet）`;
            if (want && dlbPending(s, d)) return `${d.name} 的 hardware profile dlb 還沒有生效：要 copy running-config startup-config 之後 reload（show hardware profile dlb 的 Applied 還是舊的）`;
            if (run && UP4.every((p) => run.ifs.includes(p))) continue;
            if (run && run.ifs.length) return `${d.name} 的 dlb-interface 只有 ${run.ifs.join('、')}：四條上行（Eth1/49 – 1/52）都要在清單裡，才是同一個 DLB 的群組`;
            if (lshOf(d).mode !== 'sdp') return `${d.name} 的負載分擔模式還是 ${LSH_TEXT[lshOf(d).mode]}：雜湊沒有把第四層的埠算進去（ip load-sharing address source-destination port source-destination）`;
          }
          return true;
        },
      },
    ],
    hints: [
      'Leaf-1：show ip route 10.20.2.0 有四個下一站，路由沒有問題。show ip load-sharing 的 Load-share mode 是 address source-destination —— 沒有 port，雜湊只看位址。2D 拓撲圖的流量熱圖上，Leaf-1 往 Spine-1、Spine-2 是滿的，往 Spine-3、Spine-4 是空的。',
      '做法一（兩個地方都要改）：三台 Leaf 都下 configure terminal → ip load-sharing address source-destination port source-destination；GPU-1 的終端機 export NCCL_IB_QPS_PER_CONNECTION=4（或「網路設定」裡「訓練工作」的 QP 數）。只改雜湊：八條流重新洗牌，還是有三條擠一條的；只加 QP：雜湊不看埠，一點用都沒有。',
      '做法二（交給交換器看負載）：三台 Leaf 都下 hardware profile dlb → dlb-interface Eth1/49,Eth1/50,Eth1/51,Eth1/52（mode 維持預設的 flowlet）→ end → copy running-config startup-config → reload → y。開機回來後 show hardware profile dlb 的 Applied 會列出這四個埠。不要用 mode per-packet：RDMA 的封包會亂序。',
    ],
    solve(s) {
      for (const n of [1, 2, 3]) cfg(s, 'l' + n, ['ip load-sharing address source-destination port source-destination']);
      dev(s, 'gpu1').nccl = { qps: 4 };
      s.answers = { used: '2', sport: String(jobQps(s, s.rdma)['g1n1-g2'][0].sport), entropy: 'same' };
    },
    recap: ['ECMP 照流分、不照量分：流很少又很大的時候，幾條流撞在同一條上行是常態，1:1 的頻寬一樣會塞。', '解法是增加熵（每條連線多開幾個 QP，而且雜湊要把埠算進去）、讓交換器看負載挑路（DLB 的 flowlet），或用 rail 的接法讓流量不必經過 Spine。'],
  },
];
