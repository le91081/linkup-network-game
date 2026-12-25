// 第二十一章：大型資料中心；第二十二章：AI 資料中心（GPU 叢集）。設計見 docs/design.md 第 1 節。
// 交換器是 Nexus（NX-OS 的語法），設定全部用 CLI 打進去，和玩家在 CLI 分頁看到的 running-config 一致。
import { CATALOG, cloneState, linkInfo, makeDevice as D, makeState, peerOf, portSpeed } from '../engine/model.js';
import { fecAdmin, fecOper } from '../engine/fec.js';
import { aloneProjection, resetBreaker } from '../engine/power.js';
import { mount } from '../engine/rack.js';
import { fmtIp, parseIp } from '../engine/ip.js';
import { iosDirty, iosSession } from '../engine/ios.js';
import { runPlaybook } from '../engine/automation.js';
import { fmtSecs, mountOf, parseNfsSrc } from '../engine/ckpt.js';
import { linkUtil, recompute, settle, transact } from '../engine/sim.js';
import { evpnMissing } from '../engine/evpn.js';
import { hostRoce, jobQps, nxNoDrop } from '../engine/roce.js';
import { LSH_TEXT, dlbCfg, dlbPending, dlbRunning, lshOf } from '../engine/ecmp.js';
import { dev, ifc, link, WEB } from './util.js';

export const CHAPTERS15 = [
  { id: 21, title: '大型資料中心', desc: '幾百台交換器的 Clos 架構：用 eBGP 當 underlay、每一條上行都要用到、超額訂閱與上行的容量、不中斷的維護。' },
  { id: 22, title: 'AI 資料中心', desc: 'GPU 叢集的網路：前端、後端、儲存、管理四張網路，rail 的接法，RDMA 需要的無損乙太網路（PFC 與 ECN）、大象流遇上 ECMP 的雜湊、一櫃幾十千瓦的電，以及 400G 的線材與 FEC。' },
];

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
const cfg = (s, id, lines) => typeIn(s, id, ['enable', 'configure terminal', ...lines, 'end', 'copy running-config startup-config']);
/** Nexus 的第三層埠 */
const l3 = (port, ip) => [`interface ${port}`, 'no switchport', `ip address ${ip}`, 'no shutdown', 'exit'];
/** NX-OS 的 BGP 鄰居（巢狀的寫法） */
const nbr = (ip, as) => [`neighbor ${ip}`, `remote-as ${as}`, 'address-family ipv4 unicast', 'exit', 'exit'];
/** 這台設備往某個 /24 的 BGP 路由（放進路由表的那幾筆） */
/** 21-5 的 EVPN fabric：VLAN、VNI、名稱 */
const EV_VN = [[10, 10010, 'WEB'], [20, 10020, 'DB']];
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
      'Leaf-2：show ip bgp summary。兩個鄰居都是 Established，但 10.0.1.2（Spine-1）只給 1 筆（Leaf-1 的）、10.0.2.2（Spine-2）是 0 筆，Leaf-3 的 10.1.3.0/24 不見了；Spine-1 的 show ip bgp 卻有 10.1.3.0/24，AS path 是 65102 —— 和 Leaf-2 自己一樣，被迴圈偵測丟掉。Leaf-3：no router bgp 65102，改用 65103 重建（router-id、address-family ipv4 unicast → network 10.1.3.0/24、maximum-paths 4、兩個 neighbor，每個底下 remote-as 65000 之後都要 address-family ipv4 unicast，不然停在 Idle）；兩台 Spine 上 neighbor 10.0.x.5 的 remote-as 也要改成 65103。',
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
    id: 'l196', chapter: 21, title: '機櫃塞滿之後', subtitle: '超額訂閱：下行總頻寬 ÷ 上行總頻寬；加上行、速率不同的等價路徑、故障時剩多少',
    tags: ['超額訂閱', 'Spine-Leaf', 'Clos', 'ECMP', 'BGP', 'Nexus', '流量熱圖'],
    brief: 'Leaf-1 這個機櫃上線時只有兩台 Web 伺服器，100G 的光模組又還沒到貨，所以先用兩條 25G 接上 Spine。後來機櫃裡塞進了四台應用伺服器，每台都是 25G。現在每天凌晨夜間備份一開始（四台同時把資料送到另一個機櫃的備份伺服器），網站就變慢、使用者抱怨逾時。100G 的線與光模組已經到了：Leaf-1 的 Eth1/49、Eth1/50 與兩台 Spine 的 Eth1/49 都還空著。請讓備份與線上服務可以同時跑：備份不能慢到天亮前跑不完，線上服務的流量不能經過塞滿的線路。',
    given: [
      ['機櫃 A（Leaf-1，AS 65101）', 'Eth1/1 – 1/2：Web-1、Web-2 · Eth1/3 – 1/6：App-1 – App-4，每台 25G · VLAN 10：10.1.1.0/24'],
      ['現在的上行（25G）', 'Leaf-1 Eth1/47 ↔ Spine-1 Eth1/1：10.0.1.0/31 · Leaf-1 Eth1/48 ↔ Spine-2 Eth1/1：10.0.2.0/31'],
      ['新的上行（100G）', 'Leaf-1 Eth1/49 ↔ Spine-1 Eth1/49：10.0.1.4/31 · Leaf-1 Eth1/50 ↔ Spine-2 Eth1/49：10.0.2.4/31（Spine 用偶數的那個位址，AS 65000）'],
      ['機櫃 B（Leaf-2）', '資料庫 10.1.2.11 · 備份伺服器 10.1.2.21 – 24 · 上行已經是兩條 100G'],
      ['流量', '夜間備份：App-n → 10.1.2.(20+n)，能送多快就送多快 · 線上服務：Web-1、Web-2 → 資料庫，各約 6 Gbps'],
      ['規範', '備份期間每一條上行的使用率不超過 80% · 每台的備份至少 20 Gbps（不然天亮前跑不完）'],
    ],
    learn: [
      { t: '超額訂閱比怎麼算', d: '下行總頻寬 ÷ 上行總頻寬。這台 Leaf 接了六台 25G 的伺服器，下行 150G；上行兩條 25G 是 50G：3:1。同一款交換器 48 個 25G 的埠全部接滿、六個 100G 的埠全部當上行是 1200:600 = 2:1；上行只接兩條 100G 就是 6:1。' },
      { t: '3:1 為什麼平常沒事', d: '伺服器很少同時把網路卡跑滿，交換器是靠「大家不會同時用」省下上行的錢（統計多工）。一般的應用機櫃 3:1 是常見的設計值。但「同時」正是備份、資料庫複寫、AI 訓練的特徵：時間一到每一台都全速送，超額訂閱的那一部分就是實實在在塞住的量。所以儲存與 AI 的網路要做到 1:1。' },
      { t: '塞住的時候誰受害', d: '上行滿了，佇列不分是備份還是使用者的請求，一樣排隊、一樣被丟。備份只是慢一點；使用者的請求掉一個封包就要等重送，感覺就是「網站逾時」。線上的流量明明很小，卻是最先被抱怨的。' },
      { t: '加上行，還是把流量錯開', d: '加上行是把分母變大：直接，但要埠、線與光模組。其他的做法：備份限速或錯開時間（分子變小，但可能跑不完）、QoS 讓線上的流量先走（不增加容量，只決定誰先被犧牲）、備份走自己的一張網路。先算出需要多少，再決定。' },
      { t: 'ECMP 不看頻寬', d: '四條等價的路，雜湊就是每條分到差不多四分之一的流，不管那條線是 25G 還是 100G。新舊兩種速率的上行一起用，25G 的那兩條先塞滿，100G 的還很空。同一組等價路徑要用同樣速率的線：舊的線要退出（shutdown 或拔掉）。照頻寬比例分的做法叫加權 ECMP（UCMP），這個模擬沒有。' },
      { t: '故障的時候也要算', d: '兩條上行壞一條，剩下的那條要扛全部：平常每條 53%，壞一條就是 106%。規範訂「不超過 80%」是留給突發與成長；要撐得住一條上行故障，平常就得在 50% 以下，或再多接幾條。' },
      { t: '怎麼驗證', d: '2D 拓撲圖的「流量熱圖」看每條線的使用率。Leaf-1：show interface ethernet 1/47（output rate）、show ip route 10.1.2.0（有幾個下一站）、show ip bgp summary。伺服器的設定頁「持續傳輸」會寫每一條流量目前的速率、瓶頸在哪一段、有沒有經過塞滿的線路。' },
    ],
    setup() {
      const srv = (id, name, ip, pos, extra = {}) => D('rack1u', id, { name, host: id, pos, ip, gw: ip.replace(/\.\d+$/, '.1'), ...extra });
      // 備份伺服器兩張網路卡都收資料（各一個位址，預設閘道只設在第一張）
      const bak = (n, pos) => D('rack1u', 'bak' + n, {
        name: '備份伺服器 ' + n, host: 'backup-' + n, pos, services: [{ proto: 'tcp', port: 873, name: 'rsync' }],
        init(d) {
          Object.assign(d.ifaces[0], { mode: 'static', ip: `10.1.2.${19 + n * 2}`, mask: '255.255.255.0', gateway: '10.1.2.1' });
          Object.assign(d.ifaces[1], { mode: 'static', ip: `10.1.2.${20 + n * 2}`, mask: '255.255.255.0' });
        },
      });
      const s = makeState([
        D('n93180', 's1', { name: 'Spine-1', pos: [-4, -10] }), D('n93180', 's2', { name: 'Spine-2', pos: [6, -10] }),
        // Leaf-1 開機時系統挑的 universal-id（ECMP 雜湊的種子）
        D('n93180', 'l1', { name: 'Leaf-1', pos: [-8, -3], init(d) { d.uid = 1734519118; } }), D('n93180', 'l2', { name: 'Leaf-2', pos: [11, -3] }),
        srv('web1', 'Web-1', '10.1.1.11', [-15.5, 3.5]), srv('web2', 'Web-2', '10.1.1.12', [-12.5, 3.5]),
        ...[1, 2, 3, 4].map((k) => srv('app' + k, 'App-' + k, `10.1.1.${20 + k}`, [-12.5 + k * 3, 3.5])),
        srv('db', '資料庫', '10.1.2.11', [7, 3.5], { services: [{ proto: 'tcp', port: 5432, name: 'postgresql' }] }), bak(1, [11, 3.5]), bak(2, [15, 3.5]),
      ], [
        ['l1:Eth1/47', 's1:Eth1/1'], ['l1:Eth1/48', 's2:Eth1/1'], ['l2:Eth1/49', 's1:Eth1/50'], ['l2:Eth1/50', 's2:Eth1/50'],
        ['l1:Eth1/1', 'web1:eth0'], ['l1:Eth1/2', 'web2:eth0'], ...[1, 2, 3, 4].map((k) => [`l1:Eth1/${2 + k}`, `app${k}:eth0`]),
        ['l2:Eth1/1', 'db:eth0'], ['l2:Eth1/2', 'bak1:eth0'], ['l2:Eth1/3', 'bak1:eth1'], ['l2:Eth1/4', 'bak2:eth0'], ['l2:Eth1/5', 'bak2:eth1'],
      ]);
      recompute(s);
      // ups：[埠, 自己的位址]（/31，Spine 是偶數的那一個）
      const leaf = (id, n, ports, ups) => cfg(s, id, ['feature bgp', 'feature interface-vlan', 'vlan 10', 'name SERVERS', 'exit',
        `interface ethernet 1/1-${ports}`, 'switchport access vlan 10', 'spanning-tree port type edge', 'exit', 'interface Vlan10', `ip address 10.1.${n}.1/24`, 'no shutdown', 'exit',
        ...ups.flatMap(([p, ip]) => l3(p, `${ip}/31`)),
        `router bgp ${65100 + n}`, `router-id 10.255.1.${n}`, 'address-family ipv4 unicast', `network 10.1.${n}.0/24`, 'maximum-paths 4', 'exit',
        ...ups.flatMap(([, ip]) => nbr(ip.replace(/\d+$/, (x) => +x - 1), 65000))]);
      leaf('l1', 1, 6, [['Ethernet1/47', '10.0.1.1'], ['Ethernet1/48', '10.0.2.1']]);
      leaf('l2', 2, 5, [['Ethernet1/49', '10.0.1.3'], ['Ethernet1/50', '10.0.2.3']]);
      for (const k of [1, 2]) {
        cfg(s, 's' + k, ['feature bgp', ...l3('Ethernet1/1', `10.0.${k}.0/31`), ...l3('Ethernet1/50', `10.0.${k}.2/31`),
          'router bgp 65000', `router-id 10.255.0.${k}`, 'address-family ipv4 unicast', 'maximum-paths 4', 'exit', ...nbr(`10.0.${k}.1`, 65101), ...nbr(`10.0.${k}.3`, 65102)]);
      }
      s.flows = [
        ...[1, 2, 3, 4].map((k) => ({ id: 'bak' + k, from: 'app' + k, ip: `10.1.2.${20 + k}`, port: 873, mbps: 25000, label: `夜間備份 App-${k}`, on: true })),
        { id: 'web1', from: 'web1', ip: '10.1.2.11', port: 5432, mbps: 6000, label: '線上服務 Web-1 → 資料庫', on: true },
        { id: 'web2', from: 'web2', ip: '10.1.2.11', port: 5432, mbps: 6000, label: '線上服務 Web-2 → 資料庫', on: true },
      ];
      settle(s); // 開場就是已經上線、BGP 都建好的樣子
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'ratio', input: 'number', label: '先算一下：Leaf-1 一開始的超額訂閱比是幾比 1？（下行是六台伺服器的埠，上行是往 Spine 的兩條 25G）',
        tip: '下行總頻寬 ÷ 上行總頻寬。每個埠的速率在 2D 拓撲圖上把滑鼠停在線上看得到，或 Leaf-1 的 CLI：show interface status。',
        answer: '3',
        explain: '下行 6 × 25G = 150G，上行 2 × 25G = 50G：3:1。一般的應用機櫃這個比例通常沒事，因為伺服器不會同時跑滿；但夜間備份正好是「同時跑滿」。',
        miss: '下行：6 台 × 25G。上行：2 條 × 25G。兩個相除。',
      },
      {
        type: 'ask', id: 'full', input: 'number', label: '同一款交換器（48 個 25G 的埠、6 個 100G 的埠）：48 個埠全部接滿伺服器、上行只接兩條 100G，是幾比 1？',
        answer: '6',
        explain: '48 × 25G = 1200G，2 × 100G = 200G：6:1。六個 100G 的埠全部當上行才是 2:1。機櫃會越塞越滿，上行要跟著規劃，不是等塞車了才想到。',
        miss: '48 × 25G 除以 2 × 100G。',
      },
      {
        type: 'check', label: '備份進行中，線上服務（Web-1、Web-2 → 資料庫）照樣各有 6 Gbps，而且沒有經過塞滿的線路',
        test(s) {
          for (const id of ['web1', 'web2']) {
            const f = (s.flows || []).find((x) => x.id === id), r = f && f.on !== false ? f.rt : null;
            if (!r) return `線上服務的流量（${id === 'web1' ? 'Web-1' : 'Web-2'} → 資料庫）被關掉了：網站要照常服務`;
            if (r.why) return `${f.label} 不通：${r.why}`;
            if (r.mbps < 5900) return `${f.label} 只有 ${(r.mbps / 1000).toFixed(1)} Gbps（要 6 Gbps）：瓶頸在 ${r.where}`;
            if (r.sat) return `${f.label} 經過 ${dev(s, r.sat.dev).name} 的 ${r.sat.port}：這條線已經塞滿（${r.sat.n} 條流量在搶 ${Math.round(r.sat.mbps / 1000)} Gbps），佇列一直是滿的，使用者的請求會被丟掉、重送`;
          }
          return true;
        },
      },
      {
        type: 'check', label: '夜間備份跑得完：四台都在 20 Gbps 以上',
        test(s) {
          for (const k of [1, 2, 3, 4]) {
            const f = (s.flows || []).find((x) => x.id === 'bak' + k), r = f && f.on !== false ? f.rt : null;
            if (!r) return `App-${k} 的夜間備份被關掉了：備份還是要跑`;
            if (r.why) return `${f.label} 不通：${r.why}`;
            if (r.mbps < 20000) return `${f.label} 只有 ${(r.mbps / 1000).toFixed(1)} Gbps（要 20 Gbps 以上）${f.mbps < 20000 ? '：備份被限速了，天亮前跑不完' : r.where ? `：瓶頸在 ${r.where}` : ''}`;
          }
          return true;
        },
      },
      {
        type: 'check', label: '符合規範：備份期間 Leaf-1 往 Spine 的每一條上行，使用率都不超過 80%',
        test(s) {
          const d = dev(s, 'l1');
          // 使用率用線路的標稱速率算，和流量熱圖上看到的數字一樣（TCP 跑滿一條線大約是 94%）
          const ups = d.ports.map((p) => ({ p, o: peerOf(s, 'l1', p.id), u: linkUtil(s, 'l1', p.id), li: linkInfo(s, 'l1', p.id) })).filter((x) => x.o && /^s\d$/.test(x.o.dev) && x.u && x.li)
            .map((x) => ({ ...x, pct: (x.u.mbps / x.li.speed) * 100 }));
          if (!ups.length) return 'Leaf-1 沒有任何一條通的上行';
          const speeds = new Set(ups.map((x) => x.li.speed));
          const hot = ups.filter((x) => x.pct > 80).sort((a, b) => b.pct - a.pct)[0];
          if (hot) {
            const total = ups.reduce((a, x) => a + x.u.mbps, 0), room = ups.reduce((a, x) => a + x.li.speed, 0), cool = ups.slice().sort((a, b) => a.pct - b.pct)[0];
            const why = speeds.size > 1 ? '往 Spine 的等價路徑裡有 25G 也有 100G。ECMP 不看頻寬，每條路分到差不多的流，慢的那條先塞滿（show ip route 10.1.2.0 看有幾個下一站）'
              : total <= room * 0.8 ? `${cool.p.id} 卻只有 ${Math.round(cool.pct)}%。容量是夠的，但流量分得不均：ECMP 是照流分的，幾條大的備份剛好被雜湊到同一條`
                : '上行不夠，下行想送的比上行送得出去的多';
            return `Leaf-1 的 ${hot.p.id}（往 ${dev(s, hot.o.dev).name}，${hot.u.note}）使用率 ${Math.round(hot.pct)}%：${why}`;
          }
          return true;
        },
      },
      { type: 'failover', label: 'Spine-1 整台故障：Web-1 照樣連得到資料庫', down: ['s1'], test: { type: 'tcp', from: 'web1', to: 'db', port: 5432 } },
    ],
    hints: [
      '2D 拓撲圖打開「流量熱圖」：Leaf-1 往兩台 Spine 的線都是 94%（TCP 把一條線跑滿大約就是這個數字），而它們只有 25G。點一台 App 伺服器，設定頁的「持續傳輸」寫著備份只跑到 8 Gbps 多、瓶頸在 Leaf-1 ↔ Spine；Web 伺服器的 6 Gbps 雖然有到，但經過的是塞滿的線。下行 6 × 25G，上行 2 × 25G。',
      '把 100G 的線接上：Leaf-1 的 Eth1/49 ↔ Spine-1 的 Eth1/49、Leaf-1 的 Eth1/50 ↔ Spine-2 的 Eth1/49。Leaf-1：interface ethernet 1/49 → no switchport → ip address 10.0.1.5/31 → no shutdown（Eth1/50 用 10.0.2.5/31）；router bgp 65101 → neighbor 10.0.1.4 → remote-as 65000 → address-family ipv4 unicast（10.0.2.4 也一樣）。Spine-1：interface ethernet 1/49 → no switchport → ip address 10.0.1.4/31 → no shutdown；router bgp 65000 → neighbor 10.0.1.5 → remote-as 65101 → address-family ipv4 unicast。Spine-2 用 10.0.2.4/31 與 neighbor 10.0.2.5。',
      '新的線通了之後 show ip route 10.1.2.0 有四個下一站：25G 與 100G 一起分流量，25G 的那條還是塞滿。讓舊的上行退出：Leaf-1 上 interface ethernet 1/47-48 → shutdown（或直接把那兩條線拔掉）。只剩兩條 100G 之後每條大約 53%。',
    ],
    solve(s) {
      link(s, 'l1:Eth1/49', 's1:Eth1/49'); link(s, 'l1:Eth1/50', 's2:Eth1/49');
      cfg(s, 'l1', [...l3('Ethernet1/49', '10.0.1.5/31'), ...l3('Ethernet1/50', '10.0.2.5/31'), 'router bgp 65101', ...nbr('10.0.1.4', 65000), ...nbr('10.0.2.4', 65000), 'exit', 'interface ethernet 1/47-48', 'shutdown']);
      for (const k of [1, 2]) cfg(s, 's' + k, [...l3('Ethernet1/49', `10.0.${k}.4/31`), 'router bgp 65000', ...nbr(`10.0.${k}.5`, 65101)]);
      s.answers = { ratio: '3', full: '6' };
    },
    recap: ['超額訂閱比 = 下行總頻寬 ÷ 上行總頻寬。平常靠「不會同時用」撐著；備份、複寫、訓練這種同時全速的流量會把它打回原形。', '加上行時，同一組等價路徑要用同樣速率的線（ECMP 不看頻寬）；容量要連一條上行故障的情況一起算。'],
  },
  {
    id: 'l199', kbAdd: ['change-mgmt'], chapter: 21, title: '維護一台 Spine，一條連線都不能斷', subtitle: '先把流量引走再動手：NX-OS 的維護模式（BGP isolate）、確認沒有流量才重開機、回來檢查過再放流量',
    tags: ['維護', 'GIR', 'BGP', 'isolate', 'Spine-Leaf', 'ECMP', 'Nexus', 'reload'],
    brief: 'Spine-2 今晚要重新開機一次（韌體升級的最後一步）。兩台 Spine 平常各扛一半的流量：四條交易系統的連線從 Web 伺服器連到資料庫，其中兩條（Web-1 → DB-2、Web-2 → DB-1）正走 Spine-2。直接重開機，那兩條連線上正在送的封包就丟了，交易系統會報錯。請讓 Spine-2 重新開機，過程中沒有任何一條連線被切斷；維護完成之後，兩台 Spine 要回到一起分擔流量的狀態。',
    given: [
      ['架構', 'eBGP underlay：Spine-1、Spine-2 是 AS 65000 · Leaf-1 是 65101（Web-1、Web-2）· Leaf-2 是 65102（DB-1、DB-2）· 每台 Leaf 的 maximum-paths 是 4'],
      ['流量', '四條交易連線：Web-1、Web-2 各連 DB-1 與 DB-2（TCP 5432，每條約 2 Gbps），照來源埠雜湊到兩台 Spine，來回走同一台'],
      ['要做的事', 'Spine-2 重新開機一次（reload）'],
      ['規範', '動手的那一刻，Spine-2 上不能有流量經過 · 維護結束後 Spine-2 回到正常模式，並且存檔'],
    ],
    learn: [
      { t: '為什麼不能直接重開', d: '設備一斷電，正在它身上轉送的封包就沒了；鄰居要等介面掉下來、把路由撤掉、ECMP 重新分配，這中間送過去的封包全部被丟掉。就算只有幾百毫秒，對交易系統就是一批逾時與重試。有備援的架構不代表「隨時拔掉哪一台都沒事」，只代表「可以安排它不在的時候沒事」。' },
      { t: '先引走，再動手 (drain)', d: '維護之前先讓這台設備「還活著、但沒有人把流量送給它」。做法是讓它不再把學到的路由發布給鄰居：鄰居算路徑時就不會經過它，ECMP 自動把流量改走另一台。這時它的介面還是亮的、BGP 的鄰居關係也還在 —— 正在路上的封包照樣送得完，新的流量已經不來了。' },
      { t: 'NX-OS 的維護模式 (GIR)', d: 'system mode maintenance（Graceful Insertion and Removal）會對每個路由協定下 isolate。router bgp 底下的 isolate：從別人學來的路由全部收回去，鄰居關係維持 Established；自己發出的網段照送，但 MED 調到最大，變成最差的一條路。命令列的提示會多出 (maint-mode)，show system mode 看現在是 Normal 還是 Maintenance。維護完成後 no system mode maintenance 把它放回去。' },
      { t: '確認沒有流量才動手', d: '下完指令不代表流量已經走光：先看。Leaf 上 show ip bgp summary（這台 Spine 那一列還連著，但收到 0 筆）、show ip route 往別的機櫃只剩一個下一站；流量熱圖上往它的線沒有流量。確認之後才 reload。' },
      { t: '回來檢查過，再放流量', d: 'isolate 寫在 running-config 裡：沒有存檔就重開機，開機回來是正常模式，BGP 一建立就開始收流量，來不及檢查。進維護模式之後先存檔（copy running-config startup-config），開機回來還是 Maintenance：確認鄰居都連上、路由都收齊，再離開維護模式，最後再存一次檔。進出維護模式時系統各拍一張快照，show snapshots compare before_maintenance after_maintenance 對照維護前後少了什麼。' },
      { t: '其他引流的方法', d: '沒有維護模式的設備，用路由政策達到同樣的效果：BGP 把發布出去的路由加長 AS path（prepend），或帶上 GRACEFUL_SHUTDOWN 的 community（鄰居把 local preference 降到 0）；OSPF 用 max-metric router-lsa 把自己的 cost 調到最大。原理都一樣：還連著，但變成最差的一條路。' },
    ],
    setup() {
      const srv = (id, name, ip, pos, extra = {}) => D('rack1u', id, { name, host: id, pos, ip, gw: ip.replace(/\.\d+$/, '.1'), ...extra });
      const PG = [{ proto: 'tcp', port: 5432, name: 'postgresql' }];
      const s = makeState([
        D('n9332', 's1', { name: 'Spine-1', pos: [-5, -9] }), D('n9332', 's2', { name: 'Spine-2', pos: [5, -9] }),
        // 兩台 Leaf 開機時系統挑的 universal-id（ECMP 雜湊的種子）：四條連線剛好兩條走 Spine-2，而且來回同一台
        D('n93180', 'l1', { name: 'Leaf-1', pos: [-7, -3], init(d) { d.uid = 2417765304; } }), D('n93180', 'l2', { name: 'Leaf-2', pos: [7, -3], init(d) { d.uid = 3301188415; } }),
        srv('web1', 'Web-1', '10.1.1.11', [-10, 3]), srv('web2', 'Web-2', '10.1.1.12', [-4, 3]),
        srv('db1', 'DB-1', '10.1.2.11', [4, 3], { services: PG }), srv('db2', 'DB-2', '10.1.2.12', [10, 3], { services: PG }),
      ], [
        ['s1:Eth1/1', 'l1:Eth1/49'], ['s1:Eth1/2', 'l2:Eth1/49'], ['s2:Eth1/1', 'l1:Eth1/50'], ['s2:Eth1/2', 'l2:Eth1/50'],
        ['l1:Eth1/1', 'web1:eth0'], ['l1:Eth1/2', 'web2:eth0'], ['l2:Eth1/1', 'db1:eth0'], ['l2:Eth1/2', 'db2:eth0'],
      ]);
      recompute(s);
      for (const n of [1, 2]) {
        cfg(s, 'l' + n, ['feature bgp', 'feature interface-vlan', 'vlan 10', 'name SERVERS', 'exit',
          'interface ethernet 1/1-2', 'switchport access vlan 10', 'spanning-tree port type edge', 'exit', 'interface Vlan10', `ip address 10.1.${n}.1/24`, 'no shutdown', 'exit',
          ...l3('Ethernet1/49', `10.0.1.${n * 2 - 1}/31`), ...l3('Ethernet1/50', `10.0.2.${n * 2 - 1}/31`),
          `router bgp ${65100 + n}`, `router-id 10.255.1.${n}`, 'address-family ipv4 unicast', `network 10.1.${n}.0/24`, 'maximum-paths 4', 'exit',
          ...nbr(`10.0.1.${n * 2 - 2}`, 65000), ...nbr(`10.0.2.${n * 2 - 2}`, 65000)]);
      }
      for (const k of [1, 2]) {
        cfg(s, 's' + k, ['feature bgp', ...[1, 2].flatMap((n) => l3(`Ethernet1/${n}`, `10.0.${k}.${n * 2 - 2}/31`)),
          'router bgp 65000', `router-id 10.255.0.${k}`, 'address-family ipv4 unicast', 'exit', ...[1, 2].flatMap((n) => nbr(`10.0.${k}.${n * 2 - 1}`, 65100 + n))]);
      }
      s.flows = ['web1', 'web2'].flatMap((w, a) => ['db1', 'db2'].map((d, b) => ({ id: `tx${a + 1}${b + 1}`, from: w, ip: `10.1.2.${11 + b}`, port: 5432, mbps: 2000, label: `交易連線 Web-${a + 1} → DB-${b + 1}`, on: true })));
      settle(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'nbr', label: 'Spine-2 進入維護模式之後，Leaf-1 上看到它（10.0.2.0）的 BGP 鄰居關係是什麼樣子？',
        tip: 'Spine-2：configure terminal → system mode maintenance → y。然後在 Leaf-1 上 show ip bgp summary，看 10.0.2.0 那一列的最後一欄（State/PfxRcd）。',
        options: [
          { v: 'est0', t: '還連著（Established），但從它收到的路由變成 0 筆' },
          { v: 'idle', t: '變成 Idle：鄰居關係斷了', why: 'isolate 不會拆掉鄰居關係。把鄰居關係拆掉的是 neighbor … shutdown：拆掉的那一刻 Spine-2 自己也忘了路由，還在路上的封包可能被丟掉。' },
          { v: 'same', t: '完全沒有變化，路由數量也一樣', why: '路由數量會變：Spine-2 把學來的路由都收回去了，所以 Leaf 才不會再把流量送給它。' },
        ],
        answer: 'est0',
        explain: '這就是「還連著，但沒有人把流量送給它」：最後一欄是數字（代表 Established），而且是 0。Leaf 的路由表裡往另一個機櫃只剩 Spine-1 一個下一站，ECMP 自動把流量都改走那一邊。',
      },
      {
        type: 'check', label: 'Spine-2 重新開機過了',
        test(s) {
          if ((s.rt.booting || {}).s2 > 0) return `Spine-2 還在開機（大約還要 ${Math.ceil(s.rt.booting.s2)} 秒，可以按時鐘旁的快轉）`;
          if ((s.down || {}).s2) return 'Spine-2 現在是關機的：按電源鈕開機';
          return (((s.dyn || {}).clk || {}).s2 || {}).boots > 0 ? true : 'Spine-2 還沒有重新開機：先把流量引走，再到它的 CLI 下 reload';
        },
      },
      {
        type: 'check', label: '從頭到尾，沒有任何一條交易連線被切斷',
        test(s) {
          const cut = ((s.dyn || {}).outages || []).filter((o) => /^tx/.test(o.id));
          if (cut.length) {
            const o = cut[0], same = cut.filter((x) => x.at === o.at), name = (id) => (s.devices[id] || {}).name || id;
            const when = o.how === 'boot' ? `${name(o.dev)} 重新開機的那一刻` : o.how === 'off' ? `${name(o.dev)} 關機的那一刻` : o.how === 'link' ? `${name(o.link.split(':')[0])} 的 ${o.link.split(':')[1]} 那條線路斷掉的那一刻` : '路由被收光、整條不通的那一刻';
            return `${when}，還有 ${same.length} 條連線正走那條路，被切斷了：${same.map((x) => x.label).join('、')}。動手之前要先把流量引走（Spine-2：system mode maintenance），確認沒有流量再重開機。這一次的中斷已經發生了：按「重置」重新來過`;
          }
          return (((s.dyn || {}).clk || {}).s2 || {}).boots > 0 || (s.rt.booting || {}).s2 > 0 ? true : '還沒有動手：Spine-2 還沒有重新開機';
        },
      },
      {
        type: 'ask', id: 'boot', label: '進了維護模式之後「沒有存檔」就 reload，Spine-2 開機回來會是什麼模式？',
        tip: 'system mode maintenance 做的事，是在 running-config 的 router bgp 底下加一行 isolate（show running-config | section bgp）。重新開機載入的是 startup-config。',
        options: [
          { v: 'normal', t: 'Normal：isolate 只寫在 running-config，沒存檔，重開機就不見了' },
          { v: 'maint', t: 'Maintenance：維護模式會自己記住，要 no system mode maintenance 才會離開', why: '要存檔才記得住。Cisco 的設定步驟裡，進維護模式之後的 copy running-config startup-config 寫的是：想讓維護模式跨過重新開機才需要這一步。' },
          { v: 'shut', t: '介面全部是 shutdown，要一個一個打開', why: '那是 system mode maintenance shutdown（把協定與介面全部關掉，會中斷流量）。預設的做法是 isolate，不會動介面。' },
        ],
        answer: 'normal',
        explain: '沒存檔的話，開機完成、BGP 一建立，它就開始收流量了 —— 來不及先檢查。比較穩的做法：進維護模式之後存檔，開機回來還是 Maintenance；確認鄰居、路由都對了，再 no system mode maintenance，最後再存一次檔。',
      },
      {
        type: 'check', label: '維護結束：Spine-2 回到正常模式並存檔，四條連線照常，兩台 Spine 都在分擔流量',
        test(s) {
          const d = dev(s, 's2');
          if (!((((s.dyn || {}).clk || {}).s2 || {}).boots > 0)) return 'Spine-2 還沒有重新開機';
          if ((s.down || {}).s2 || (s.rt.booting || {}).s2 > 0) return 'Spine-2 還沒有開機完成';
          if (d.mmode || (d.bgp && d.bgp.isolate)) return 'Spine-2 還在維護模式（BGP isolate）：流量全部壓在 Spine-1 上，它一出事就沒有備援。確認鄰居都連上之後：configure terminal → no system mode maintenance';
          for (const f of s.flows || []) if (!f.rt || f.rt.why || f.rt.mbps < 1900) return `${f.label}${f.rt && f.rt.why ? ' 不通：' + f.rt.why : ' 的速率不對'}`;
          const idle = [['Eth1/49', 'Spine-1'], ['Eth1/50', 'Spine-2']].find(([p]) => !((linkUtil(s, 'l1', p) || {}).mbps > 0));
          if (idle) return `Leaf-1 往 ${idle[1]} 的上行沒有流量：${idle[1] === 'Spine-2' ? 'Spine-2 的 BGP 鄰居關係還沒建立好（開機完成後大約十秒），或它還沒有把路由發布出來' : '流量全部走另一台'}`;
          const st = d.startup ? JSON.parse(d.startup) : null;
          if (st && (st.mmode || (st.bgp && st.bgp.isolate))) return 'Spine-2 的 startup-config 裡還是維護模式：下次重新開機回來又會是隔離的。離開維護模式之後要再存一次檔（copy running-config startup-config）';
          return true;
        },
      },
    ],
    hints: [
      'Spine-2 的 CLI：enable → configure terminal → system mode maintenance → y。命令列的提示會多出 (maint-mode)，show system mode 是 Maintenance。這時 Leaf-1 上 show ip bgp summary 的 10.0.2.0 還連著（最後一欄是數字），但數字是 0；show ip route 10.1.2.0 只剩 10.0.1.0（Spine-1）一個下一站。2D 拓撲圖的流量熱圖上，往 Spine-2 的線已經沒有流量。',
      '確認沒有流量之後，在 Spine-2 上 end → copy running-config startup-config（讓它開機回來還在維護模式）→ reload → y。開機大約四分鐘，可以按時鐘旁的快轉。',
      '開機回來之後 show system mode（Maintenance）、show ip bgp summary（兩個鄰居都連上了）。確認之後 configure terminal → no system mode maintenance → y → end → copy running-config startup-config。兩分鐘後 show snapshots compare before_maintenance after_maintenance 可以對照維護前後有沒有少東西；熱圖上兩台 Spine 都有流量才算結束。',
    ],
    solve(s) {
      typeIn(s, 's2', ['enable', 'configure terminal', 'system mode maintenance', 'y', 'end', 'copy running-config startup-config']);
      settle(s);
      typeIn(s, 's2', ['enable', 'reload', 'y']);
      settle(s); settle(s);
      typeIn(s, 's2', ['enable', 'configure terminal', 'no system mode maintenance', 'y', 'end', 'copy running-config startup-config']);
      settle(s);
      s.answers = { nbr: 'est0', boot: 'normal' };
    },
    recap: ['有備援不代表可以隨時拔：維護之前先把流量引走（NX-OS 的 system mode maintenance / BGP isolate），確認沒有流量再動手。', '引流的原理都一樣：設備還連著，但不再發布路由（或變成最差的一條路）。維護完確認鄰居與路由都回來，再把它放回去、存檔。'],
  },
  {
    id: 'l202', chapter: 21, title: '兩個機櫃要同一個網段', subtitle: 'VXLAN：把第二層的訊框包進 UDP 送過第三層的 fabric —— VTEP、VNI、對端怎麼知道、underlay 的 MTU 要多 50',
    tags: ['VXLAN', 'VTEP', 'VNI', 'overlay', 'underlay', 'MTU', 'Nexus', 'Spine-Leaf'],
    brief: '資料庫叢集的兩台主機 DB-1、DB-2 要在同一個網段（10.50.0.0/24）：心跳與浮動位址都靠第二層的廣播。但它們放在不同的機櫃，中間的 fabric 全部是第三層的路由，VLAN 拉不過去。同事決定用 VXLAN，Leaf-1 那一端已經設好了；請把 Leaf-2 也設起來，讓兩台資料庫互相連得到，而且複寫用的大封包傳得過去。',
    given: [
      ['資料庫叢集', 'DB-1（Leaf-1 的 Eth1/1）10.50.0.11/24 · DB-2（Leaf-2 的 Eth1/1）10.50.0.12/24 · 兩邊都是 VLAN 50 · 不設閘道'],
      ['VXLAN 的規劃', 'VLAN 50 ↔ VNI 10050 · VTEP 的位址用 loopback0：Leaf-1 是 10.255.1.1、Leaf-2 是 10.255.1.2 · 廣播用 ingress replication，對端一台一台列出來'],
      ['Leaf-1（已經設好，可以對照）', 'feature nv overlay、feature vn-segment-vlan-based · vlan 50 → vn-segment 10050 · interface nve1：no shutdown、source-interface loopback0、member vni 10050 → ingress-replication protocol static → peer-ip 10.255.1.2'],
      ['underlay', 'eBGP：Spine 是 AS 65000，Leaf-1 是 65101、Leaf-2 是 65102 · 每台 Leaf 要把自己的 loopback0 發布出去，對面才送得到'],
      ['MTU 的規範', 'VXLAN 封裝多 50 位元組：fabric 的每一條線（Leaf 的 Eth1/49-50、Spine 的 Eth1/1-2）都設成 mtu 9216'],
    ],
    learn: [
      { t: '為什麼 VLAN 拉不過去', d: 'Spine-Leaf 的 fabric 每一條線都是第三層：這樣才能用 ECMP 把所有的 Spine 都用上、任何一條線斷了都只是少一條路。代價是 VLAN 出不了機櫃。但叢集的心跳、浮動位址、虛擬機器搬家都要求「在同一個網段」。' },
      { t: 'VXLAN 怎麼做', d: '進來的 Leaf 把整個乙太網路訊框當成資料，外面再包一層 VXLAN 標頭、UDP（目的埠 4789）與 IP，送給對面的 Leaf；對面拆開，把原本的訊框放回對應的 VLAN。中間的 Spine 只看到兩台 Leaf 之間的 UDP 封包，照一般的路由轉送，完全不知道裡面是什麼。做封裝與解封裝的那一台叫 VTEP。' },
      { t: 'VNI：跨機櫃的網段編號', d: 'VLAN 編號只有 12 位元（4094 個），而且只在一台交換器裡有意義。VXLAN 用 24 位元的 VNI（一千六百多萬個）代表「哪一個網段」：每台 Leaf 自己把某個 VLAN 對應到 VNI（vlan 50 底下 vn-segment 10050）。兩邊的 VLAN 編號可以不同，VNI 要一樣。' },
      { t: 'VTEP 的位址要 underlay 送得到', d: 'VTEP 用一個 loopback 的位址當外層封包的來源（interface nve1 的 source-interface）。loopback 不會因為哪一條線斷了就消失，而且從任何一台 Spine 都到得了 —— 前提是 underlay 的路由協定有把它發布出去。show nve peers 看得到對端有沒有起來。' },
      { t: '廣播怎麼辦', d: 'ARP 這種廣播沒有「目的 VTEP」。最單純的做法是 ingress replication：每個 VNI 列出所有對端的 VTEP（peer-ip），廣播就複製一份給每一台。對端收到之後學到「這個 MAC 在那台 VTEP 後面」（show mac address-table 的埠是 nve1(對端位址)），之後的單點傳送就只送給那一台。這叫 flood-and-learn。' },
      { t: 'MTU 要多 50', d: '外層多了乙太網路 14、IP 20、UDP 8、VXLAN 8，一共 50 位元組。主機照常送 1500 的封包，到了 underlay 是 1550：fabric 的線如果還是 1500，小的封包（ping、ARP）都會通，裝滿的封包（傳檔、複寫）卻被直接丟掉，而且沒有人會通知主機。所以 fabric 一律開 Jumbo Frame（9216）。' },
      { t: '手動列對端撐不了多久', d: '兩台 Leaf 互相列一行就好；二十台就是每台列十九行，新增一台要改二十台。大的 fabric 用 BGP EVPN：每台 VTEP 用 BGP 告訴大家「我有哪些 VNI、哪些 MAC 在我後面」，對端的清單自動產生，也不必靠廣播去學。' },
    ],
    setup() {
      const srv = (id, name, ip, pos) => D('rack1u', id, { name, host: id, pos, ip, services: [{ proto: 'tcp', port: 5432, name: 'postgresql' }] });
      const s = makeState([
        D('n9332', 's1', { name: 'Spine-1', pos: [-5, -9] }), D('n9332', 's2', { name: 'Spine-2', pos: [5, -9] }),
        D('n93180', 'l1', { name: 'Leaf-1', pos: [-8, -2] }), D('n93180', 'l2', { name: 'Leaf-2', pos: [8, -2] }),
        srv('db1', 'DB-1', '10.50.0.11', [-8, 5]), srv('db2', 'DB-2', '10.50.0.12', [8, 5]),
      ], [
        ['s1:Eth1/1', 'l1:Eth1/49'], ['s1:Eth1/2', 'l2:Eth1/49'], ['s2:Eth1/1', 'l1:Eth1/50'], ['s2:Eth1/2', 'l2:Eth1/50'],
        ['l1:Eth1/1', 'db1:eth0'], ['l2:Eth1/1', 'db2:eth0'],
      ]);
      recompute(s);
      for (const n of [1, 2]) {
        cfg(s, 'l' + n, ['feature bgp', 'vlan 50', 'name DB-CLUSTER', 'exit', 'interface ethernet 1/1', 'switchport access vlan 50', 'spanning-tree port type edge', 'exit',
          'interface loopback0', `ip address 10.255.1.${n}/32`, 'exit',
          ...l3('Ethernet1/49', `10.0.1.${n * 2 - 1}/31`), ...l3('Ethernet1/50', `10.0.2.${n * 2 - 1}/31`),
          // Leaf-2 的 loopback0 還沒有發布出去：別台不知道 10.255.1.2 在哪裡
          `router bgp ${65100 + n}`, `router-id 10.255.1.${n}`, 'address-family ipv4 unicast', ...(n === 1 ? ['network 10.255.1.1/32'] : []), 'maximum-paths 4', 'exit',
          ...nbr(`10.0.1.${n * 2 - 2}`, 65000), ...nbr(`10.0.2.${n * 2 - 2}`, 65000)]);
      }
      for (const k of [1, 2]) {
        cfg(s, 's' + k, ['feature bgp', ...[1, 2].flatMap((n) => l3(`Ethernet1/${n}`, `10.0.${k}.${n * 2 - 2}/31`)),
          'router bgp 65000', `router-id 10.255.0.${k}`, 'address-family ipv4 unicast', 'exit', ...[1, 2].flatMap((n) => nbr(`10.0.${k}.${n * 2 - 1}`, 65100 + n))]);
      }
      // Leaf-1：同事已經設好的 VXLAN
      cfg(s, 'l1', ['feature nv overlay', 'feature vn-segment-vlan-based', 'vlan 50', 'vn-segment 10050', 'exit', 'interface nve1', 'no shutdown', 'source-interface loopback0', 'member vni 10050', 'ingress-replication protocol static', 'peer-ip 10.255.1.2']);
      settle(s);
      return s;
    },
    objectives: [
      {
        type: 'check', label: 'Leaf-2 的 VTEP 設好了：VLAN 50 對應到 VNI 10050，nve1 起來了，兩台 Leaf 互相看得到對方',
        test(s) {
          const L1 = dev(s, 'l1'), L2 = dev(s, 'l2'), f = L2.features || {};
          if (!f['nv overlay'] || !f['vn-segment-vlan-based']) return 'Leaf-2 還沒有啟用 VXLAN 的功能：feature nv overlay、feature vn-segment-vlan-based（可以對照 Leaf-1 的 show running-config）';
          const v = (L2.sw.vlans || []).find((x) => x.id === 50);
          if (!v || +v.vni !== 10050) return `Leaf-2 的 VLAN 50 ${v && v.vni ? `對應到 VNI ${v.vni}：兩台的 VNI 要一樣（10050）` : '還沒有對應到 VNI：vlan 50 底下 vn-segment 10050'}`;
          const n = L2.rt.nve;
          if (!L2.nve || !n) return 'Leaf-2 還沒有 interface nve1：這是 VXLAN 的通道端點（VTEP）';
          if (!n.up) return `Leaf-2 的 nve1 沒有起來：${n.why}`;
          const e = n.vnis.find((x) => x.vni === 10050);
          if (!e) return 'Leaf-2 的 nve1 底下還沒有 member vni 10050';
          if (!e.up) return `Leaf-2 的 VNI 10050 沒有起來：${e.why}`;
          const p = e.peers.find((x) => fmtIp(x.ip) === '10.255.1.1');
          if (!p) return 'Leaf-2 的 VNI 10050 還沒有列出對端：member vni 10050 底下 ingress-replication protocol static、peer-ip 10.255.1.1（Leaf-1 的 VTEP 位址）。不列的話，DB-2 送出的 ARP 到不了 Leaf-1';
          if (!p.up) return `Leaf-2 看不到 Leaf-1 這個對端：${p.why}`;
          const q = ((L1.rt.nve || { vnis: [] }).vnis.find((x) => x.vni === 10050) || { peers: [] }).peers.find((x) => fmtIp(x.ip) === '10.255.1.2');
          return q && q.up ? true : `Leaf-1 看不到 Leaf-2 這個對端：${q ? q.why : 'Leaf-1 的設定被改掉了'}（Leaf-1 的 show nve peers）`;
        },
      },
      { type: 'ping', from: 'db1', ip: '10.50.0.12', label: 'DB-1 連得到 DB-2（10.50.0.12）：同一個網段，中間隔著路由' },
      { type: 'ping', from: 'db2', ip: '10.50.0.11', label: 'DB-2 連得到 DB-1（10.50.0.11）' },
      {
        type: 'ask', id: 'outer', label: 'DB-1 送給 DB-2 的封包經過 Spine 的時候，Spine 看到的「目的 IP 位址」是誰？',
        tip: 'ping 通了之後看封包追蹤：路徑後面的 [VXLAN VNI 10050：… → …] 就是外層的來源與目的。',
        options: [
          { v: 'db2', t: '10.50.0.12（DB-2）', why: '那是裡面那一層的目的位址。Spine 的路由表裡根本沒有 10.50.0.0/24：它看到的是外層。' },
          { v: 'vtep', t: '10.255.1.2（Leaf-2 的 loopback0，它的 VTEP 位址）' },
          { v: 'p2p', t: '10.0.1.3（Leaf-2 接 Spine-1 那條線的位址）', why: '外層的目的地是 VTEP 的位址（loopback），不是某一條線的位址：這樣不管走哪一台 Spine 都送得到。' },
          { v: 'bcast', t: '廣播位址：Spine 把它送給每一台 Leaf', why: 'VXLAN 的外層是單點傳送（ingress replication 也是一台一台各送一份），Spine 只是照路由表轉送。' },
        ],
        answer: 'vtep',
        explain: '外層是 Leaf-1 的 VTEP（10.255.1.1）送給 Leaf-2 的 VTEP（10.255.1.2）的 UDP 封包，目的埠 4789。Spine 只需要知道怎麼到每台 Leaf 的 loopback —— 所以 loopback 一定要發布進 underlay 的路由。',
      },
      { type: 'ping', from: 'db1', ip: '10.50.0.12', size: 1472, df: true, label: '裝滿的封包也過得去：DB-1 送 1500 位元組給 DB-2（ping -M do -s 1472 10.50.0.12）' },
      { type: 'tcp', from: 'db1', to: 'db2', port: 5432, label: '資料庫的複寫連線（TCP 5432）傳得了資料' },
      {
        type: 'check', label: 'fabric 的每一條線都放得下 VXLAN：兩台 Leaf 的上行與兩台 Spine 的埠都是 mtu 9216',
        test(s) {
          for (const [id, ports] of [['l1', ['Eth1/49', 'Eth1/50']], ['l2', ['Eth1/49', 'Eth1/50']], ['s1', ['Eth1/1', 'Eth1/2']], ['s2', ['Eth1/1', 'Eth1/2']]]) {
            const d = dev(s, id), bad = ports.find((p) => (+((d.sw.ports[p] || {}).mtu) || 1500) !== 9216), m = bad && (+((d.sw.ports[bad] || {}).mtu) || 1500);
            if (bad && m >= 1550) return `${d.name} 的 ${bad} 是 MTU ${m}：現在的封包過得去，但規範是 fabric 的每一條線都 mtu 9216（之後主機改用 Jumbo Frame 就不必再動）`;
            if (bad) return `${d.name} 的 ${bad} 還是 MTU ${+((d.sw.ports[bad] || {}).mtu) || 1500}：裝滿的封包封裝之後是 1550，從這裡過不去。現在沒走到這條線，換一台 Spine（或另一條流）就會走到：fabric 的每一條線都要開（interface ethernet ${ports.map((p) => p.slice(3)).join(', ethernet ')} → mtu 9216）`;
          }
          return true;
        },
      },
      {
        type: 'ask', id: 'mtu', label: '主機送的封包最大 1500 位元組。fabric 每一條線的 MTU「至少」要多少，VXLAN 才不會丟？',
        tip: '外層多了哪些標頭：乙太網路 14、IP 20、UDP 8、VXLAN 8。',
        options: [
          { v: '1500', t: '1500：和主機一樣就好', why: '封裝之後是 1550。1500 的線只放得下裡面 1450 以內的封包：ping 與 ARP 會通，傳檔會卡住。' },
          { v: '1518', t: '1518：多一個乙太網路的標頭與檢查碼', why: '那是一般乙太網路訊框的大小。VXLAN 多的是一整組外層標頭，一共 50 位元組。' },
          { v: '1550', t: '1550：多 50 位元組的外層標頭' },
          { v: '3000', t: '3000：兩層封包所以要兩倍', why: '只有標頭多了一層，資料還是同一份。' },
        ],
        answer: '1550',
        explain: '14 + 20 + 8 + 8 = 50，所以至少 1550。實務上不會剛好設 1550：fabric 一律開到設備的上限（Nexus 是 9216），之後主機要用 Jumbo Frame 也不必再動 underlay。',
      },
    ],
    hints: [
      'Leaf-2 的 CLI，照 Leaf-1 的設定做一遍（Leaf-1：show running-config）：configure terminal → feature nv overlay → feature vn-segment-vlan-based → vlan 50 → vn-segment 10050 → exit → interface nve1 → no shutdown → source-interface loopback0 → member vni 10050 → ingress-replication protocol static → peer-ip 10.255.1.1。',
      '設完之後 Leaf-1 的 show nve peers 還是空的，下面會說原因：underlay 到不了對端。Leaf-1 的 show ip route 10.255.1.2 沒有這條路 —— Leaf-2 的 loopback0 沒有發布進 BGP。Leaf-2：router bgp 65102 → address-family ipv4 unicast → network 10.255.1.2/32。等十秒左右兩邊的 show nve peers 都是 Up，DB-1 就 ping 得到 DB-2 了。',
      '一般的 ping 會通，ping -M do -s 1472 不通：封裝之後是 1550，fabric 的線還是 1500。四台都要改：Leaf-1、Leaf-2 的 interface ethernet 1/49-50 → mtu 9216；Spine-1、Spine-2 的 interface ethernet 1/1-2 → mtu 9216。',
    ],
    solve(s) {
      typeIn(s, 'l2', ['enable', 'configure terminal', 'feature nv overlay', 'feature vn-segment-vlan-based', 'vlan 50', 'vn-segment 10050', 'exit', 'interface nve1', 'no shutdown', 'source-interface loopback0',
        'member vni 10050', 'ingress-replication protocol static', 'peer-ip 10.255.1.1', 'exit', 'exit', 'exit', 'router bgp 65102', 'address-family ipv4 unicast', 'network 10.255.1.2/32', 'end', 'copy running-config startup-config']);
      for (const [id, ports] of [['l1', '1/49-50'], ['l2', '1/49-50'], ['s1', '1/1-2'], ['s2', '1/1-2']]) typeIn(s, id, ['enable', 'configure terminal', `interface ethernet ${ports}`, 'mtu 9216', 'end', 'copy running-config startup-config']);
      settle(s);
      s.answers = { outer: 'vtep', mtu: '1550' };
    },
    recap: ['VXLAN 把第二層的訊框包進 UDP 送過第三層的 fabric：兩個機櫃可以在同一個網段，中間的設備只看得到 VTEP 之間的封包。', 'VTEP 的 loopback 要發布進 underlay；fabric 每一條線的 MTU 要比主機大 50 以上（直接開 9216）。'],
  },
  {
    id: 'l203', chapter: 21, title: '閘道跟著虛擬機走', subtitle: 'BGP EVPN：VTEP 之間用 BGP 交換「誰有哪個 VNI、哪個 MAC 在誰後面」；route-target 決定誰匯入誰；每台 Leaf 都是閘道（anycast gateway）',
    tags: ['EVPN', 'VXLAN', 'BGP', 'anycast gateway', 'route-target', 'overlay', 'Nexus', 'Spine-Leaf'],
    brief: '上週把 Web-VM 從一號機櫃搬到二號機櫃：同一個 VLAN、IP 不必改，這是 VXLAN EVPN 的好處。但搬完之後，Web-VM 到 DB-1 的延遲變高了，Spine 上的流量也多了一截 —— 兩台明明接在同一台 Leaf-2 底下。另外，新上線的三號機櫃（Leaf-3）底下的 DB-2 誰都連不到。請找出流量繞路的原因，讓每台 Leaf 都能就地當閘道，並且把 Leaf-3 接進 fabric。',
    given: [
      ['主機', 'App-1（Leaf-1）10.10.0.11 · Web-VM（Leaf-2，剛搬過來）10.10.0.12 · DB-1（Leaf-2）10.20.0.11 · DB-2（Leaf-3）10.20.0.12'],
      ['網段', 'VLAN 10（WEB）10.10.0.0/24 ↔ VNI 10010，閘道 10.10.0.1 · VLAN 20（DB）10.20.0.0/24 ↔ VNI 10020，閘道 10.20.0.1'],
      ['underlay', 'eBGP：Spine 是 AS 65000，Leaf-1 / 2 / 3 是 65101 / 65102 / 65103 · loopback0：Spine 10.255.0.1、10.255.0.2，Leaf 10.255.1.1 – 10.255.1.3 · fabric 的線都已經是 mtu 9216'],
      ['overlay（EVPN）', 'Leaf 與 Spine 的 loopback0 之間另外建一組 eBGP（ebgp-multihop），只跑 address-family l2vpn evpn · Spine 不是 VTEP，只負責把路由轉給其他 Leaf'],
      ['route-target 的規範', '每台 Leaf 的 AS 不一樣，auto（自己的 AS:VNI）對不上：一律手動指定 65000:<VNI>，也就是 65000:10010 與 65000:10020'],
      ['閘道的規範', '每台 Leaf 都要有 Vlan10（10.10.0.1/24）與 Vlan20（10.20.0.1/24），模式是 anycast gateway，虛擬 MAC 全部用 0000.2222.3333'],
    ],
    learn: [
      { t: '對端不必再一台一台列', d: '上一關每個 VNI 都要手動列出對端的 VTEP。BGP EVPN 讓 VTEP 自己用 BGP 說：Type-3 路由是「我有這個 VNI，廣播也送我一份」，對端的清單因此自動產生（ingress-replication protocol bgp）；Type-2 路由是「這個 MAC（與 IP）在我後面」，別台不必等封包來才學得到（host-reachability protocol bgp）。' },
      { t: 'overlay 的 BGP 怎麼建', d: 'underlay 的 eBGP 建在每一條線上，只負責讓 loopback 互相到得了。EVPN 的路由另外用 loopback 之間的 eBGP 交換（update-source loopback0、ebgp-multihop），neighbor 底下只有 address-family l2vpn evpn。Spine 不是 VTEP，但路由要經過它：它要 retain route-target all（自己沒有這個 VNI 也把路由留著），送給 Leaf 的時候下一站不能改成自己（route-map 設 set ip next-hop unchanged）。' },
      { t: 'route-target：誰匯入誰', d: '每條 EVPN 路由帶著 route-target（一種 extended community，所以 neighbor 要 send-community extended）。VTEP 只匯入「自己那個 VNI 設定要匯入的 route-target」的路由。auto 的意思是「自己的 AS:VNI」：整個 fabric 同一個 AS（iBGP）時每台都一樣；每台 Leaf 一個 AS 時就各說各話，鄰居關係是 Established，路由卻一筆都進不來。這時要手動指定同一個值。' },
      { t: '閘道只有一台的時候', d: '同一個網段可以跨機櫃了，但閘道（Vlan 介面）如果只放在其中一台 Leaf 上，別的機櫃的主機要換網段，都得先經過 VXLAN 送到那一台，轉完再經過 VXLAN 送回來 —— 即使目的地就在隔壁的埠。流量白白繞一圈（像長號的滑管，所以叫 traffic trombone），而且那一台壞了，全部的機櫃都沒有閘道。' },
      { t: 'anycast gateway', d: '每台 Leaf 都設一樣的閘道：同一個 IP、同一個虛擬 MAC（fabric forwarding anycast-gateway-mac），Vlan 介面底下 fabric forwarding mode anycast-gateway。主機的 ARP 永遠由它接著的那台 Leaf 回答，換網段的封包在第一台 Leaf 就轉好了。主機搬到別的機櫃，ARP 表裡閘道的 MAC 還是同一個，不必重新學。' },
      { t: '為什麼不算位址衝突', d: '三台設備用同一個 IP，本來是衝突。anycast gateway 的介面不回答從 VXLAN 進來的 ARP：別的機櫃的主機問「誰是 10.10.0.1」，只有它自己那台 Leaf 回答。忘了下 fabric forwarding mode anycast-gateway 的那一台就是一般的介面，它會搶著回答 —— 那才是真的衝突。' },
      { t: '代價與下一步', d: '這種做法（進來的那台 Leaf 直接轉到目的地的網段，再用那個網段的 VNI 送出去）要求每台 Leaf 都有每一個 VLAN、VNI 與閘道，即使底下沒有那個網段的主機。網段一多就撐不住；大的 fabric 會替每個租戶另外開一個只用來路由的 VNI（L3VNI），第 22 章的多租戶會用到。' },
    ],
    setup() {
      const PG = [{ proto: 'tcp', port: 5432, name: 'postgresql' }];
      const srv = (id, name, ip, pos, services) => D('rack1u', id, { name, host: id, pos, ip, gw: ip.replace(/\d+$/, '1'), ...(services ? { services } : {}) });
      const s = makeState([
        D('n9332', 's1', { name: 'Spine-1', pos: [-5, -9] }), D('n9332', 's2', { name: 'Spine-2', pos: [5, -9] }),
        D('n93180', 'l1', { name: 'Leaf-1', pos: [-11, -2] }), D('n93180', 'l2', { name: 'Leaf-2', pos: [0, -2] }), D('n93180', 'l3', { name: 'Leaf-3', pos: [11, -2] }),
        srv('app1', 'App-1', '10.10.0.11', [-11, 5], WEB), srv('web', 'Web-VM', '10.10.0.12', [-2.5, 5], WEB), srv('db1', 'DB-1', '10.20.0.11', [2.5, 5], PG), srv('db2', 'DB-2', '10.20.0.12', [11, 5], PG),
      ], [
        ...[1, 2, 3].flatMap((n) => [[`s1:Eth1/${n}`, `l${n}:Eth1/49`], [`s2:Eth1/${n}`, `l${n}:Eth1/50`]]),
        ['l1:Eth1/1', 'app1:eth0'], ['l2:Eth1/1', 'web:eth0'], ['l2:Eth1/2', 'db1:eth0'], ['l3:Eth1/1', 'db2:eth0'],
      ]);
      recompute(s);
      const up = (port, ip) => [`interface ${port}`, 'no switchport', 'mtu 9216', `ip address ${ip}`, 'no shutdown', 'exit'];
      // overlay 的鄰居：loopback 之間的 eBGP，只有 l2vpn evpn。Spine 往 Leaf 多一個不改下一站的 route-map
      const ov = (ip, as, spine) => [`neighbor ${ip}`, `remote-as ${as}`, 'update-source loopback0', 'ebgp-multihop 3', 'address-family l2vpn evpn', 'send-community extended', ...(spine ? ['route-map NH-UNCHANGED out'] : []), 'exit', 'exit'];
      const access = { 1: [['1/1', 10]], 2: [['1/1', 10], ['1/2', 20]], 3: [['1/1', 20]] };
      for (const n of [1, 2, 3]) {
        cfg(s, 'l' + n, ['nv overlay evpn', 'feature bgp', 'feature interface-vlan', 'feature vn-segment-vlan-based', 'feature nv overlay',
          ...EV_VN.flatMap(([vl, vni, name]) => [`vlan ${vl}`, `name ${name}`, `vn-segment ${vni}`, 'exit']),
          ...access[n].flatMap(([p, vl]) => [`interface ethernet ${p}`, `switchport access vlan ${vl}`, 'spanning-tree port type edge', 'exit']),
          'interface loopback0', `ip address 10.255.1.${n}/32`, 'exit',
          ...up('Ethernet1/49', `10.0.1.${n * 2 - 1}/31`), ...up('Ethernet1/50', `10.0.2.${n * 2 - 1}/31`),
          `router bgp ${65100 + n}`, `router-id 10.255.1.${n}`, 'address-family ipv4 unicast', `network 10.255.1.${n}/32`, 'maximum-paths 4', 'exit',
          ...nbr(`10.0.1.${n * 2 - 2}`, 65000), ...nbr(`10.0.2.${n * 2 - 2}`, 65000), ...ov('10.255.0.1', 65000), ...ov('10.255.0.2', 65000), 'exit',
          'interface nve1', 'no shutdown', 'host-reachability protocol bgp', 'source-interface loopback0', ...EV_VN.flatMap(([, vni]) => [`member vni ${vni}`, 'ingress-replication protocol bgp', 'exit']), 'exit',
          // Leaf-3 是照舊的範本做的：route-target 還是 auto（65103:<VNI>），和另外兩台的 65000:<VNI> 對不上
          'evpn', ...EV_VN.flatMap(([, vni]) => [`vni ${vni} l2`, 'rd auto', ...(n === 3 ? [] : [`route-target import 65000:${vni}`, `route-target export 65000:${vni}`]), 'exit']), 'exit']);
      }
      for (const k of [1, 2]) {
        cfg(s, 's' + k, ['nv overlay evpn', 'feature bgp', ...[1, 2, 3].flatMap((n) => up(`Ethernet1/${n}`, `10.0.${k}.${n * 2 - 2}/31`)),
          'interface loopback0', `ip address 10.255.0.${k}/32`, 'exit',
          'route-map NH-UNCHANGED permit 10', 'set ip next-hop unchanged', 'exit',
          'router bgp 65000', `router-id 10.255.0.${k}`, 'address-family ipv4 unicast', `network 10.255.0.${k}/32`, 'exit', 'address-family l2vpn evpn', 'retain route-target all', 'exit',
          ...[1, 2, 3].flatMap((n) => [...nbr(`10.0.${k}.${n * 2 - 1}`, 65100 + n), ...ov(`10.255.1.${n}`, 65100 + n, true)])]);
      }
      // 閘道只在 Leaf-1：Web-VM 還在一號機櫃的時候就是這樣
      cfg(s, 'l1', EV_VN.flatMap(([vl]) => [`interface vlan ${vl}`, 'no shutdown', `ip address 10.${vl}.0.1/24`, 'exit']));
      settle(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'tromb', label: '還沒動手之前：Web-VM 和 DB-1 都接在 Leaf-2。Web-VM 送給 DB-1（10.20.0.11）的封包走哪一條路？',
        tip: 'Web-VM 的終端機 ping 10.20.0.11，看封包追蹤的路徑；再看哪一台 Leaf 有 10.10.0.1 這個位址（show ip interface brief）。',
        options: [
          { v: 'local', t: 'Web-VM → Leaf-2 → DB-1：同一台交換器，直接轉過去', why: '兩台在不同的網段，要經過閘道。Leaf-2 上面沒有 Vlan10 / Vlan20 的位址，它轉不了。' },
          { v: 'l1', t: 'Web-VM → Leaf-2 → Spine → Leaf-1 → Spine → Leaf-2 → DB-1：先送到 Leaf-1 換網段，再送回來' },
          { v: 'spine', t: 'Web-VM → Leaf-2 → Spine → Leaf-2 → DB-1：由 Spine 換網段', why: 'Spine 只看得到 VXLAN 外層的封包，路由表裡沒有 10.10.0.0/24 與 10.20.0.0/24：它不是任何人的閘道。' },
          { v: 'no', t: '到不了：不同網段的主機不能接在同一台 Leaf', why: '到得了，只是繞路。一台 Leaf 底下接好幾個網段是常態。' },
        ],
        answer: 'l1',
        explain: '閘道 10.10.0.1 與 10.20.0.1 只在 Leaf-1 上。Web-VM 搬走之後，它的每一個要換網段的封包都得包成 VXLAN 送到 Leaf-1，轉完再包成 VXLAN 送回 Leaf-2：多走四段線，而且 Leaf-1 一停，所有機櫃都沒有閘道。',
      },
      {
        type: 'check', label: 'Leaf-3 接進 EVPN 了：三台 Leaf 的兩個 VNI 都互相看得到（show nve peers 各有兩台對端）',
        test(s) {
          for (const id of ['l1', 'l2', 'l3']) {
            const d = dev(s, id), n = d.rt.nve;
            if (!n || !n.up) return `${d.name} 的 nve1 沒有起來：${n ? n.why : '沒有 interface nve1'}`;
            for (const [, vni] of EV_VN) {
              const e = n.vnis.find((x) => x.vni === vni);
              if (!e) return `${d.name} 的 nve1 底下沒有 member vni ${vni}`;
              if (!e.up) return `${d.name} 的 VNI ${vni} 沒有起來：${e.why}`;
              if (e.mode !== 'bgp') return `${d.name} 的 VNI ${vni} 沒有用 BGP 找對端：member vni ${vni} 底下 ingress-replication protocol bgp`;
              const ok = e.peers.filter((p) => p.up).length;
              if (ok < 2) {
                const miss = evpnMissing(s, d, vni)[0], bad = e.peers.find((p) => !p.up);
                return `${d.name} 的 VNI ${vni} 只看得到 ${ok} 台對端（要 2 台）：${miss ? miss.why : bad ? bad.why : '對面的路由沒有進來'}（${d.name}：show nve peers、show bgp l2vpn evpn summary）`;
              }
            }
          }
          return true;
        },
      },
      { type: 'ping', from: 'web', ip: '10.20.0.12', label: 'Web-VM 連得到三號機櫃的 DB-2（10.20.0.12）' },
      {
        type: 'check', label: '三台 Leaf 都是閘道：Vlan10（10.10.0.1/24）與 Vlan20（10.20.0.1/24）都是 anycast gateway，虛擬 MAC 都是 0000.2222.3333',
        test(s) {
          for (const id of ['l1', 'l2', 'l3']) {
            const d = dev(s, id);
            for (const [vl] of EV_VN) {
              const want = `10.${vl}.0.1`, i = d.ifaces.find((x) => x.bind.t === 'svi' && x.bind.vlan === vl);
              if (!i || !i.rt || i.rt.ip == null) return `${d.name} 還沒有 Vlan${vl} 的位址：interface vlan ${vl} → no shutdown → ip address ${want}/24 → fabric forwarding mode anycast-gateway`;
              if (fmtIp(i.rt.ip) !== want || i.rt.bits !== 24) return `${d.name} 的 Vlan${vl} 是 ${fmtIp(i.rt.ip)}/${i.rt.bits}：每台 Leaf 的閘道都要是同一個位址（${want}/24），主機的預設閘道才不必跟著機櫃改`;
              if (!d.anycastMac) return `${d.name} 還沒有設定 anycast gateway 的虛擬 MAC：全域模式 fabric forwarding anycast-gateway-mac 0000.2222.3333`;
              if (!i.anycast) return `${d.name} 的 Vlan${vl} 還是一般的介面：interface vlan ${vl} → fabric forwarding mode anycast-gateway。少了這一行，它會搶著回答別的機櫃的 ARP —— 三台同一個 IP 就是位址衝突`;
            }
            if (d.anycastMac !== '00:00:22:22:33:33') return `${d.name} 的 anycast gateway MAC 不是 0000.2222.3333：整個 fabric 要用同一個，不然主機搬到另一台 Leaf 底下，ARP 表裡的閘道 MAC 就不對了`;
          }
          return true;
        },
      },
      {
        type: 'check', label: 'Web-VM 到 DB-1 不再繞路：封包在 Leaf-2 就轉好了，不經過 Spine',
        test(s) {
          const c = cloneState(s); recompute(c);
          const r = transact(c, 'web', { proto: 'icmp', dst: parseIp('10.20.0.11') });
          if (!r.ok) return `Web-VM 連不到 DB-1：${r.reason}`;
          const via = [...new Set(r.hops.filter((h) => !h.wave && h.proto !== 'arp').flatMap((h) => [h.from, h.to]))].filter((id) => !['web', 'db1', 'l2'].includes(id)).map((id) => dev(c, id).name);
          return via.length ? `Web-VM 到 DB-1 的封包還是繞出去了（經過 ${via.join('、')}）：兩台都在 Leaf-2 底下，Leaf-2 自己要有這兩個網段的閘道（Vlan10 與 Vlan20，anycast gateway）才能就地轉送` : true;
        },
      },
      { type: 'tcp', from: 'app1', to: 'db2', port: 5432, label: '一號機櫃的 App-1 連得上三號機櫃 DB-2 的資料庫（TCP 5432）' },
      { type: 'failover', down: ['l1'], label: 'Leaf-1 整台停掉時，Web-VM 仍然連得到 DB-2：閘道不再只靠一台', test: { type: 'ping', from: 'web', ip: '10.20.0.12' } },
      {
        type: 'ask', id: 'gwmac', label: '三台 Leaf 的 Vlan10 都是 10.10.0.1。設好之後，Web-VM 的 ARP 表裡（ip neigh）閘道 10.10.0.1 的 MAC 是哪一個？',
        tip: 'Web-VM 的終端機：先 ping 一下別的網段，再 ip neigh。',
        options: [
          { v: 'l1', t: 'Leaf-1 的 MAC：它是最早的閘道', why: '從 VXLAN 進來的 ARP，anycast gateway 的介面不會回答：Leaf-1 根本不會回 Web-VM 的 ARP。' },
          { v: 'l2', t: 'Leaf-2 自己的硬體 MAC：Web-VM 接在它底下', why: '回答的確實是 Leaf-2，但它用的是設定的虛擬 MAC，不是自己的硬體 MAC —— 不然主機搬到別台 Leaf 底下，ARP 表就錯了。' },
          { v: 'any', t: '0000.2222.3333：三台共用的虛擬 MAC' },
          { v: 'rr', t: '每次問到的都不一樣：三台輪流回答', why: '只有主機接著的那台 Leaf 會回答，而且三台回的是同一個 MAC。' },
        ],
        answer: 'any',
        explain: '每台 Leaf 都用同一個 IP 與同一個虛擬 MAC 回答自己底下的主機。主機的 ARP 表不管在哪個機櫃都一樣，虛擬機搬家之後第一個封包就送得出去，不必等 ARP 過期重學 —— 這就是「閘道跟著虛擬機走」。',
      },
    ],
    hints: [
      'Web-VM 的終端機 ping 10.20.0.11，看封包追蹤：路徑是 Leaf-2 → Spine → Leaf-1 → Spine → Leaf-2。Leaf-1 的 show ip interface brief 有 Vlan10（10.10.0.1）與 Vlan20（10.20.0.1），Leaf-2 與 Leaf-3 沒有：閘道只在 Leaf-1。',
      'Leaf-3：show bgp l2vpn evpn summary 兩個鄰居都是 Established，收到的卻是 0；show nve peers 是空的，下面會說 route-target 對不上。對照 Leaf-1 的 show running-config | section evpn：Leaf-3 的 route-target 還是 auto（65103:<VNI>）。Leaf-3：configure terminal → evpn → vni 10010 l2 → route-target both 65000:10010 → vni 10020 l2 → route-target both 65000:10020。十秒左右三台的 show nve peers 都有兩台對端。',
      '三台 Leaf 都設成 anycast gateway。全域：fabric forwarding anycast-gateway-mac 0000.2222.3333。然後 interface vlan 10 → no shutdown → ip address 10.10.0.1/24 → fabric forwarding mode anycast-gateway；interface vlan 20 → no shutdown → ip address 10.20.0.1/24 → fabric forwarding mode anycast-gateway。Leaf-1 的兩個 Vlan 介面已經有位址，補上虛擬 MAC 與 fabric forwarding mode anycast-gateway 就好。',
      '驗證：Web-VM ping 10.20.0.11，路徑只剩 Web-VM → Leaf-2 → DB-1；ip neigh 裡 10.10.0.1 的 MAC 是 00:00:22:22:33:33。Leaf 上 show bgp l2vpn evpn 看得到每台 VTEP 的 Type-3（[3]:…）與主機的 Type-2（[2]:…），show l2route evpn mac all 看哪個 MAC 是 BGP 告知的。',
    ],
    solve(s) {
      typeIn(s, 'l3', ['enable', 'configure terminal', 'evpn', 'vni 10010 l2', 'route-target both 65000:10010', 'exit', 'vni 10020 l2', 'route-target both 65000:10020', 'end']);
      for (const id of ['l1', 'l2', 'l3']) {
        typeIn(s, id, ['enable', 'configure terminal', 'fabric forwarding anycast-gateway-mac 0000.2222.3333',
          ...EV_VN.flatMap(([vl]) => [`interface vlan ${vl}`, 'no shutdown', `ip address 10.${vl}.0.1/24`, 'fabric forwarding mode anycast-gateway', 'exit']), 'end', 'copy running-config startup-config']);
      }
      settle(s);
      s.answers = { tromb: 'l1', gwmac: 'any' };
    },
    recap: ['BGP EVPN 是 VXLAN 的控制層：VTEP 用 BGP 告訴彼此有哪些 VNI（Type-3）、哪些 MAC 在自己後面（Type-2）；route-target 對得上才會匯入，每台 Leaf 一個 AS 的時候要手動指定。', '閘道只放一台，別的機櫃換網段都要繞過去。anycast gateway 讓每台 Leaf 用同一個 IP、同一個虛擬 MAC 就地當閘道：流量不繞路、任何一台壞了不影響別的機櫃、虛擬機搬家不必重新學閘道。'],
  },
  {
    id: 'l201', chapter: 21, noDrill: true, title: '一次上線八台 Leaf', subtitle: '設定從資料與範本產生：先 --check、先套一台再全部、上線前自動驗證、再跑一次應該什麼都不改',
    tags: ['Ansible', '範本', 'Jinja2', 'NX-OS', '自動化', 'ZTP', 'Spine-Leaf', 'BGP'],
    brief: '新的一排機櫃到貨，八台 Leaf 已經上架、接好線。一台一台登入打設定要兩天，而且一定有人打錯。控制主機上已經有同事寫好的 Ansible：資料、範本、playbook 都在。請照變更流程把八台一次上線 —— 同事提醒過：他寫完還沒有實際跑過。',
    given: [
      ['新的一排機櫃', 'leaf1 – leaf8：線都接好了。ZTP 只給了主機名稱、管理埠的位址（10.99.0.11 – 18）與帳號；兩台 Spine 那一端已經預先設好'],
      ['控制主機上的檔案', 'inventory.ini（八台與它們的編號 id）· group_vars/leaf.yml（共用的資料）· templates/leaf.j2（範本）· site.yml（套用範本）· validate.yml（上線前的檢查）'],
      ['位址怎麼算', 'Leaf 編號 n：AS 65100 + n · 伺服器網段 10.1.n.0/24 · 往 Spine-k 的上行 10.0.k.(2n−1)/31'],
      ['變更流程（規定）', '先 --check · 第一次真的套用只能一台（--limit）· validate.yml 通過才能全部套用 · 最後再跑一次確認 changed=0'],
      ['既有的機櫃', 'Leaf-A（AS 65109，10.1.9.0/24，上面有 App-A 10.1.9.10）：拿來驗證新的 Leaf 連不連得到'],
    ],
    learn: [
      { t: '為什麼不能一台一台打', d: '八台 Leaf 的設定九成一樣，只有編號、AS、位址不同。手動打八次，一定有一台少一行或抄錯位址，而且很難發現是哪一台。設備到了幾百台，「登入每一台打指令」不再可行，也不安全。' },
      { t: '資料與範本分開', d: '每一台不一樣的值（編號）寫在資料裡，一樣的結構寫在範本裡，設定檔由兩者算出來。能從編號算出來的值（AS、位址）就不要再手打一次：資料只寫一個地方，才不會這裡改了那裡沒改。要改網路就改資料或範本，不是登入設備去改。' },
      { t: '先試再做：--check 與 --diff', d: 'ansible-playbook --check 連上每一台、比對現在的設定，算出「會改什麼」但不真的送出去；加 --diff 列出每台會多出哪幾行。連不上的設備、打錯的位址在這一步就會現形，設備一行都還沒被動到。' },
      { t: '先一台，再全部', d: '範本的錯和手動打錯不一樣：每一台都會錯在同一個地方，影響範圍是整批。所以第一次只套用一台（--limit leaf1），驗證過再放大到全部。這一台叫金絲雀 (canary)：它出事，其他七台還沒有碰。' },
      { t: '上線前的自動驗證', d: '設定送得進去不代表網路是對的。validate.yml 登入每一台，用 show 指令的輸出檢查結果：BGP 的鄰居都建立了嗎、往別的機櫃是不是兩個下一站。until / retries / delay 讓它等網路收斂再判斷。人眼看八台會漏，程式不會。' },
      { t: '冪等：再跑一次應該什麼都不改', d: '模組先看設備現在的設定，只送出還沒有的那幾行。全部套用之後再跑一次，PLAY RECAP 應該全部是 changed=0：表示設備已經和範本一致。如果每跑一次都 changed，通常是範本的寫法和 running-config 的寫法不一樣（縮寫、遮罩的格式）。' },
      { t: 'ZTP：第一份設定從哪裡來', d: '全新的交換器沒有位址，Ansible 連不上。零接觸佈建（ZTP，Nexus 叫 POAP）：設備開機後用 DHCP 取得管理位址與一個腳本的位置，自己下載最基本的設定（主機名稱、管理位址、帳號）。之後才輪到 Ansible 接手。這一關的八台已經做完這一步。' },
    ],
    setup() {
      const INVENTORY = ['[leaf]', ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `leaf${n} ansible_host=10.99.0.${n === 7 ? 71 : 10 + n} id=${n}`), '', '[leaf:vars]',
        'ansible_connection=ansible.netcommon.network_cli', 'ansible_network_os=cisco.nxos.nxos', 'ansible_user=admin', 'ansible_password=Fabric#2026', ''].join('\n');
      const GROUP_VARS = ['# 整座 fabric 共用的資料。每台 Leaf 自己的編號（id）在 inventory.ini，其他的值都從 id 算出來', 'spine_asn: 65000', 'spines:', '  - { n: 1, name: Spine-1 }', '  - { n: 2, name: Spine-2 }', 'server_vlan: 10', ''].join('\n');
      const LEAF_J2 = [
        '{# 一台 Leaf 的設定。id 是這台的編號（inventory.ini），AS、位址都從它算出來 #}',
        'feature bgp', 'feature interface-vlan', 'vlan {{ server_vlan }}', '  name SERVERS', 'interface Vlan{{ server_vlan }}', '  ip address 10.1.{{ id }}.1/24', '  no shutdown',
        'interface Ethernet1/1', '  switchport access vlan {{ server_vlan }}', '  spanning-tree port type edge',
        '{% for s in spines %}', 'interface Ethernet1/{{ 48 + s.n }}', '  description to {{ s.name }}', '  no switchport', '  ip address 10.0.{{ s.n }}.{{ id | int * 2 - 1 }}/31', '{% endfor %}',
        'router bgp {{ 65100 + id | int }}', '  router-id 10.255.1.{{ id }}', '  address-family ipv4 unicast', '    network 10.1.{{ id }}.0/24',
        '{% for s in spines %}', '  neighbor 10.0.{{ s.n }}.{{ id | int * 2 - 2 }}', '    remote-as {{ spine_asn }}', '    address-family ipv4 unicast', '{% endfor %}', ''].join('\n');
      const SITE = ['- name: 新機櫃的 Leaf：從範本產生設定', '  hosts: leaf', '  gather_facts: false', '  tasks:', '    - name: 套用 leaf.j2', '      cisco.nxos.nxos_config:', '        src: leaf.j2', '        save_when: modified', ''].join('\n');
      const VALIDATE = ['- name: 上線前的檢查', '  hosts: leaf', '  gather_facts: false', '  tasks:',
        '    - name: BGP 的鄰居關係（等它建立，最多 30 秒）', '      cisco.nxos.nxos_command:', '        commands: show ip bgp summary', '      register: bgp',
        "      until: \"'BGP router identifier' in bgp.stdout[0] and 'never' not in bgp.stdout[0]\"   # BGP 有起來，而且沒有鄰居的 Up/Down 還是 never", '      retries: 6', '      delay: 5',
        '    - name: 往既有機櫃（10.1.9.0/24）的路由', '      cisco.nxos.nxos_command:', '        commands: show ip route 10.1.9.0', '      register: route',
        '    - name: 兩台 Spine 都要用到（兩個下一站）', '      ansible.builtin.assert:', '        that:', "          - \"'10.0.1.' in route.stdout[0]\"", "          - \"'10.0.2.' in route.stdout[0]\"", '        fail_msg: 往 10.1.9.0/24 沒有同時用到兩台 Spine', ''].join('\n');
      const NEW = [1, 2, 3, 4, 5, 6, 7, 8];
      const s = makeState([
        D('n9332', 's1', { name: 'Spine-1', pos: [-5, -8] }), D('n9332', 's2', { name: 'Spine-2', pos: [5, -8] }),
        ...NEW.map((n) => D('n93180', 'l' + n, { name: 'leaf' + n, host: 'leaf' + n, pos: [-17.5 + n * 3.5, 0] })),
        D('n93180', 'la', { name: 'Leaf-A', pos: [14.5, 0] }),
        D('c2960', 'oob', { name: 'OOB-SW', pos: [-2, 8] }),
        D('pc', 'ctl', {
          name: 'Ansible 控制主機', pos: [-10, 8], ip: '10.99.0.5',
          init(d) { d.apps = ['ansible']; d.ansible = { inventory: INVENTORY, playbook: SITE, file: 'site.yml', files: { 'validate.yml': VALIDATE, 'group_vars/leaf.yml': GROUP_VARS, 'templates/leaf.j2': LEAF_J2 }, books: ['validate.yml'] }; },
        }),
        D('rack1u', 'appa', { name: 'App-A', host: 'app-a', pos: [14.5, 6], ip: '10.1.9.10', gw: '10.1.9.1' }),
        D('rack1u', 'app8', { name: 'App-8', host: 'app-8', pos: [10.5, 6], ip: '10.1.8.10', gw: '10.1.8.1' }),
      ], [
        ...NEW.flatMap((n) => [[`s1:Eth1/${n}`, `l${n}:Eth1/49`], [`s2:Eth1/${n}`, `l${n}:Eth1/50`], [`l${n}:mgmt0`, `oob:Gi0/${n}`]]),
        ['s1:Eth1/9', 'la:Eth1/49'], ['s2:Eth1/9', 'la:Eth1/50'], ['ctl:eth0', 'oob:Gi0/10'], ['la:Eth1/1', 'appa:eth0'], ['l8:Eth1/1', 'app8:eth0'],
      ]);
      recompute(s);
      const all = [...NEW, 9];
      for (const k of [1, 2]) {
        cfg(s, 's' + k, ['feature bgp', ...all.flatMap((n) => l3(`Ethernet1/${n}`, `10.0.${k}.${n * 2 - 2}/31`)),
          'router bgp 65000', `router-id 10.255.0.${k}`, 'address-family ipv4 unicast', 'exit', ...all.flatMap((n) => nbr(`10.0.${k}.${n * 2 - 1}`, 65100 + n))]);
      }
      cfg(s, 'la', ['feature bgp', 'feature interface-vlan', 'vlan 10', 'name SERVERS', 'exit', 'interface ethernet 1/1', 'switchport access vlan 10', 'spanning-tree port type edge', 'exit', 'interface Vlan10', 'ip address 10.1.9.1/24', 'no shutdown', 'exit',
        ...l3('Ethernet1/49', '10.0.1.17/31'), ...l3('Ethernet1/50', '10.0.2.17/31'),
        'router bgp 65109', 'router-id 10.255.1.9', 'address-family ipv4 unicast', 'network 10.1.9.0/24', 'maximum-paths 4', 'exit', ...nbr('10.0.1.16', 65000), ...nbr('10.0.2.16', 65000)]);
      // 新的 Leaf：ZTP 只給了主機名稱、管理埠的位址與帳號
      for (const n of NEW) cfg(s, 'l' + n, ['interface mgmt0', `ip address 10.99.0.${10 + n}/24`, 'no shutdown', 'exit', 'username admin privilege 15 secret Fabric#2026']);
      settle(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'check', label: '加上 --check 跑完，PLAY RECAP 裡 leaf1 那一行寫 changed=1。這時候 leaf1 的設定改了嗎？',
        tip: '控制主機的「Ansible」分頁勾 --check 執行，再到 leaf1 的 CLI 下 show running-config 看有沒有多出 router bgp。',
        options: [
          { v: 'yes', t: '改了：changed 就是已經改完', why: '--check 是檢查模式：模組連上設備、比對現在的設定、算出要下的指令，但不送出去。changed=1 的意思是「真的跑的話會改」。' },
          { v: 'no', t: '沒有：--check 只算出「會改什麼」，一行都沒有送到設備' },
          { v: 'half', t: '改了，但還沒有存檔，重新開機就會不見', why: '那是「套用了但 save_when 沒有存檔」的情況。--check 連 running-config 都沒有動。' },
        ],
        answer: 'no',
        explain: '檢查模式下 Ansible 還是會登入每一台（所以連不上的、位址打錯的會現形），但只做比對。changed=1 是預告，不是結果。加上 --diff 可以看到每台會多出哪幾行。',
      },
      {
        type: 'check', label: '照變更流程：第一次真的套用之前跑過 --check、第一次只套用一台，驗證通過才放大',
        test(s) {
          const a = (s.dyn || {}).ansible || {}, f = a.firstApply;
          if (!f) return a.checked ? '已經用 --check 試過了。下一步：--limit 填 leaf1，只套用一台' : '還沒有開始：先加 --check 跑一次 site.yml，看它打算改什麼';
          if (!f.checked) return '第一次真的套用之前沒有先跑 --check：不知道它會改什麼就直接改了。變更流程規定先試再做 —— 按「重置」重新來過';
          if (f.hosts > 1) return `第一次真的套用就是 ${f.hosts} 台一起：範本如果有錯，${f.hosts} 台會錯在同一個地方。變更流程規定第一次只套用一台（--limit leaf1），驗證過再放大 —— 按「重置」重新來過`;
          if (a.firstWide && !a.firstWide.validated) return `第一台還沒有通過 validate.yml（failed=0）就套用到 ${a.firstWide.hosts} 台：範本的錯會一次出現在每一台。變更流程規定驗證過才能放大 —— 按「重置」重新來過`;
          return true;
        },
      },
      {
        type: 'check', label: '八台 Leaf 都上線：兩台 Spine 的 BGP 鄰居都建立，往既有的機櫃（10.1.9.0/24）有兩個下一站',
        test(s) {
          for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) {
            const d = dev(s, 'l' + n), b = d.rt.bgp;
            if (!d.bgp || !b) return `leaf${n} 還沒有設定（上面沒有 router bgp）：site.yml 還沒有套用到它${n === 7 ? '。它在 --check 的時候是不是 UNREACHABLE？' : ''}`;
            const down = b.peers.find((p) => p.state !== 'Established');
            if (b.peers.length < 2 || down) return `leaf${n} 的 BGP 鄰居還沒有都建立${down ? `（${down.ip}：${down.state}${down.why ? '，' + down.why : ''}）` : ''}`;
            const hops = d.rt.routes.filter((r) => !r.bad && r.type === 'B' && r.net === parseIp('10.1.9.0') && r.bits === 24).length;
            if (hops < 2) return `leaf${n} 往 10.1.9.0/24 只有 ${hops} 個下一站：BGP 預設只用一條最佳路徑。範本的 address-family ipv4 unicast 底下少了 maximum-paths —— 八台都錯在同一個地方`;
          }
          return true;
        },
      },
      {
        type: 'check', label: 'validate.yml 對八台都跑過，而且全部通過（failed=0）',
        test(s) {
          const runs = (((s.dyn || {}).ansible || {}).runs || []).filter((r) => r.file === 'validate.yml' && !r.check), full = runs.filter((r) => Object.keys(r.recap).length >= 8), last = full[full.length - 1];
          if (!runs.length) return '還沒有跑過 validate.yml：設定送得進去不代表網路是對的';
          if (!last) return `validate.yml 只對一部分的 Leaf 跑過（${Object.keys(runs[runs.length - 1].recap).join('、')}）：全部套用之後，把 --limit 清空再對八台跑一次`;
          const bad = Object.entries(last.recap).filter(([, r]) => r.failed || r.unreachable).map(([h]) => h);
          return bad.length ? `最後一次對八台跑 validate.yml，有 ${bad.length} 台沒有通過：${bad.join('、')}` : true;
        },
      },
      { type: 'ping', from: 'app8', ip: '10.1.9.10', label: '新機櫃的伺服器 App-8 連得到既有機櫃的 App-A（10.1.9.10）' },
      {
        type: 'check', label: '再跑一次 site.yml，八台都是 changed=0，而且設定都存檔了',
        test(s) {
          const runs = (((s.dyn || {}).ansible || {}).runs || []).filter((r) => r.file === 'site.yml' && !r.check), full = runs.filter((r) => Object.keys(r.recap).length >= 8), last = full[full.length - 1];
          if (!runs.length) return '還沒有套用 site.yml';
          if (!last) return 'site.yml 還沒有對八台一起執行過：leaf1 驗證通過之後，把 --limit 清空再跑';
          const hosts = Object.entries(last.recap), bad = hosts.filter(([, r]) => r.failed || r.unreachable).map(([h]) => h);
          if (bad.length) return `最後一次對八台跑 site.yml，有 ${bad.length} 台失敗：${bad.join('、')}`;
          const chg = hosts.filter(([, r]) => r.changed).map(([h]) => h);
          if (chg.length) return `最後一次對八台跑 site.yml，還有 ${chg.length} 台是 changed（${chg.join('、')}）：再跑一次。全部是 changed=0，才表示設備已經和範本一致`;
          const dirty = [1, 2, 3, 4, 5, 6, 7, 8].find((n) => iosDirty(s, dev(s, 'l' + n)));
          return dirty ? `leaf${dirty} 的設定還沒有存檔（running-config 和 startup-config 不一樣）：site.yml 的 save_when: modified 會存，再跑一次` : true;
        },
      },
      {
        type: 'ask', id: 'blast', label: '範本少了一行，和手動設定時漏打一行，後果差在哪裡？',
        tip: '把 validate.yml 對 leaf1 跑一次，想想如果一開始就八台一起套用會怎樣。',
        options: [
          { v: 'none', t: '沒有差別：都是一台設備少一行', why: '手動漏打只影響那一台；範本是每一台都照它產生。' },
          { v: 'all', t: '範本的錯會出現在每一台：影響範圍是整批，所以要先套一台、驗證過再放大' },
          { v: 'safe', t: '範本比較安全：錯了 Ansible 會自動改回來', why: 'Ansible 只是照範本把設備變成那個樣子。範本錯了，它會很有效率地把每一台都變成錯的。' },
        ],
        answer: 'all',
        explain: '自動化把一致性放大，也把錯誤放大：一份錯的範本可以在幾分鐘內讓整排機櫃錯在同一個地方。所以變更要分批（先一台、再一排、再全部），每一批之間用自動驗證把關。',
      },
    ],
    hints: [
      '控制主機的「Ansible」分頁：先勾 --check 執行 site.yml。leaf7 是 UNREACHABLE —— inventory.ini 裡它的 ansible_host 打成 10.99.0.71，應該是 10.99.0.17。改好再跑一次 --check（加 --diff 可以看到每台會多出哪幾行）。',
      '取消 --check，--limit 填 leaf1 執行 site.yml：只有 leaf1 被設定。接著點 validate.yml、一樣 --limit leaf1 執行：最後一個 task 失敗，往 10.1.9.0/24 只有一個下一站。範本 templates/leaf.j2 的 address-family ipv4 unicast 底下少了「    maximum-paths 4」（和 network 那一行對齊）。補上之後 site.yml、validate.yml 再對 leaf1 各跑一次。',
      'leaf1 通過之後把 --limit 清空：site.yml 對八台執行，再跑 validate.yml，八台都要 failed=0。最後 site.yml 再跑一次，PLAY RECAP 全部是 changed=0。',
    ],
    solve(s) {
      const a = dev(s, 'ctl').ansible;
      a.inventory = a.inventory.split('10.99.0.71').join('10.99.0.17');
      a.files['templates/leaf.j2'] = a.files['templates/leaf.j2'].split('    network 10.1.{{ id }}.0/24\n').join('    network 10.1.{{ id }}.0/24\n    maximum-paths 4\n');
      const run = (o = {}) => runPlaybook(s, 'ctl', { inventory: a.inventory, playbook: o.book ? a.files[o.book] : a.playbook, file: o.book || a.file, files: a.files, check: !!o.check, limit: o.limit || '' });
      run({ check: true });
      run({ limit: 'leaf1' }); run({ book: 'validate.yml', limit: 'leaf1' });
      run(); run({ book: 'validate.yml' }); run();
      s.answers = { check: 'no', blast: 'all' };
    },
    recap: ['設定從資料與範本產生：每台不一樣的只有資料，能算出來的值不要手打第二次。', '自動化把錯誤也放大：先 --check、先套一台、用自動驗證把關，最後再跑一次確認 changed=0。'],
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
        type: 'check', label: '符合規範：三台 Leaf 用同一種負載分擔（雜湊有算進第四層的埠，或上行交給 DLB 的 flowlet 模式）',
        test(s) {
          const how = [];
          for (const n of [1, 2, 3]) {
            const d = dev(s, 'l' + n), run = dlbRunning(s, d), want = dlbCfg(d);
            if (want && want.mode === 'per-packet') return `${d.name} 的 DLB 設成 per-packet：同一條流的封包會分散到好幾條路、到達的順序會亂，RDMA 會把它當成掉封包。規範要求不能亂序（用 flowlet）`;
            if (want && dlbPending(s, d)) return `${d.name} 的 hardware profile dlb 還沒有生效：要 copy running-config startup-config 之後 reload（show hardware profile dlb 的 Applied 還是舊的）`;
            if (run && UP4.every((p) => run.ifs.includes(p))) { how.push([d.name, 'DLB']); continue; }
            if (run && run.ifs.length) return `${d.name} 的 dlb-interface 只有 ${run.ifs.join('、')}：四條上行（Eth1/49 – 1/52）都要在清單裡，才是同一個 DLB 的群組`;
            if (lshOf(d).mode !== 'sdp') return `${d.name} 的負載分擔模式還是 ${LSH_TEXT[lshOf(d).mode]}：雜湊沒有把第四層的埠算進去（ip load-sharing address source-destination port source-destination）`;
            how.push([d.name, '含第四層埠的雜湊']);
          }
          const odd = how.find((x) => x[1] !== how[0][1]);
          if (odd) return `${how[0][0]} 用的是${how[0][1]}，${odd[0]} 用的是${odd[1]}：同一個 fabric 要一致，之後才好除錯`;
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
  {
    id: 'l198', chapter: 22, title: '400G 的線，三公尺就到頂', subtitle: '被動銅纜、AEC、AOC 與光模組各自拉多遠；MPO 的極性；兩端的 FEC 要一致；400G 拆成 4 × 100G',
    tags: ['400G', 'QSFP-DD', 'DAC', 'AOC', 'FEC', 'MPO', 'breakout', 'Nexus', 'GPU'],
    brief: '新的後端網路全部換成 400G：兩台 Leaf 與三台 Spine 都是 Nexus 9332D-GX2B，GPU 節點的 100G 網路卡用 400G 拆成四條的分歧線接上 Leaf。機櫃 B 那一側已經驗收；機櫃 A 是另一組人接的，Leaf-1 的三條上行有兩條燈不亮、亮的那一條一直在累積 CRC 錯誤，GPU-2 的網路卡也沒有連線。訓練工作（GPU-1 → GPU-3、GPU-2 → GPU-4）現在一條只有四分之一的速率、一條不通。請把機櫃 A 的線路修到和機櫃 B 一樣。',
    given: [
      ['距離', 'Leaf-1 ↔ Spine-1：3.5 公尺（隔壁機櫃，走上方的線槽）· Leaf-1 ↔ Spine-2、Spine-3：15 公尺（網路設備那一排）· 節點到自己機櫃的 Leaf：2 公尺'],
      ['Leaf-1 的上行', 'Eth1/29 ↔ Spine-1（被動銅纜）· Eth1/30 ↔ Spine-2（被動銅纜）· Eth1/31 ↔ Spine-3（單模光纖 + 400G-DR4）'],
      ['節點', 'Leaf 的 Eth1/1 拆成 4 × 100G：Eth1/1/1、Eth1/1/2 各接一台節點的 rdma1（100G 的被動銅纜）'],
      ['手邊的線材', '被動銅纜 DAC · 主動式銅纜 AEC · 主動式光纜 AOC · 單模光纖（400G-DR4、400G-FR4 的光模組）· MPO 跳線有 Type-A 與 Type-B'],
      ['規範', '100G 與 400G 的埠一律用 RS-FEC，兩端都不能關'],
      ['怎麼換線', '點場景裡的那條線：可以換線材、換兩端的光模組、換 MPO 跳線的極性'],
    ],
    learn: [
      { t: '速率越高，銅纜越短', d: '被動式的銅纜（DAC）就是兩個接頭加一條銅線：最便宜、不耗電、延遲最低。但訊號的頻率越高，在銅線裡衰減得越快：10G 可以拉 7 公尺，100G 大約 5 公尺，400G 只剩 3 公尺上下。同一個機櫃裡的節點到 Leaf 剛好夠；跨機櫃就不行了。' },
      { t: '稍微超過一點，比完全不通更麻煩', d: '超過很多：燈不亮，一看就知道。只超過一點點：燈會亮、ping 也通，但收到的訊號已經很弱，錯誤多到 FEC 修不完，壞掉的訊框被丟掉（CRC 錯誤一直增加）。RDMA 一掉封包就整段重傳，速率剩一小部分 —— 而且 PFC、ECN 都救不了，因為這不是塞車。' },
      { t: '主動式的線：AEC 與 AOC', d: 'AEC（主動式銅纜）的接頭裡有晶片把訊號重新整理過，400G 可以到 7 公尺，線也比較細，適合相鄰的機櫃。AOC（主動式光纜）把兩顆光模組和光纖做成一條，30 公尺上下，不用管接頭的清潔與極性；缺點是壞了整條換、穿線槽時接頭很大。兩種都要耗電（每端幾瓦）。' },
      { t: '光模組與光纖', d: '再遠就用光模組：400G-SR8 走多模光纖 100 公尺；400G-DR4 走單模 500 公尺，四條通道各走一對纖芯（MPO 接頭），也可以拆成四條 100G；400G-FR4 把四個波長合進一對光纖（LC 接頭），2 公里。每顆 10 W 上下：32 個埠插滿就是三百多瓦，都變成熱。兩端的種類要一樣，DR4 對 FR4 是不通的。' },
      { t: 'MPO 的極性', d: '平行光纖的收發器（SR4、SR8、DR4）每一條通道有自己的發射與接收纖芯，而且兩端的排列一模一樣。跳線如果是直通的（Type-A：第 1 芯接第 1 芯），就變成發的對到發的。要用交叉的 Type-B（第 1 芯接到第 12 芯）。接錯了不會壞，就是完全沒有燈。' },
      { t: 'FEC 兩端要一致', d: '高速的線路本來就會有位元錯誤，靠 FEC（前向錯誤更正）在收端修掉。400G 的訊號（PAM4）一定要 RS-FEC，關不掉；100G 預設也是 RS-FEC；25G 預設是比較輕的 FC-FEC。兩端用的不一樣，收端解不開對方的編碼，連線就建立不起來 —— 線是好的、燈卻不亮。交換器：show interface fec；節點：ethtool --show-fec rdma1。' },
      { t: '400G 拆成 4 × 100G', d: '一個 400G 的埠本來就是好幾條通道並排。NX-OS 的 interface breakout module 1 port 1 map 100g-4x 把它拆成 Eth1/1/1 – Eth1/1/4 四個 100G 的埠，用一條分歧線接四台節點：Leaf 的埠數等於變成四倍。' },
      { t: '怎麼驗證', d: 'Leaf-1：show interface status（哪些埠 connected）、show interface ethernet 1/29（CRC 的計數器）、show interface fec（設定的與實際在用的 FEC、插的是哪一種線）。節點：ethtool rdma1、ethtool --show-fec rdma1。點場景裡的線可以看線材、距離與兩端的光模組。' },
    ],
    setup() {
      const node = (n, rack, pos, fec) => D('gpusrv', 'gpu' + n, {
        name: 'GPU-' + n, host: 'gpu-' + n, pos,
        init(d) { Object.assign(d.ifaces.find((i) => i.id === 'rdma1'), { mode: 'static', ip: `10.20.${rack}.${10 + n}`, mask: '255.255.255.0', gateway: `10.20.${rack}.1`, mtu: 9000, ...(fec ? { fec } : {}) }); },
      });
      const s = makeState([
        ...[1, 2, 3].map((k) => D('n9332d', 's' + k, { name: 'Spine-' + k, pos: [-12 + k * 6, -10] })),
        D('n9332d', 'l1', { name: 'Leaf-1', pos: [-9, -3] }), D('n9332d', 'l2', { name: 'Leaf-2', pos: [9, -3] }),
        // GPU-2 的映像檔是舊的：網路卡的 FEC 還留著當年 25G 時代關掉的設定
        node(1, 1, [-13, 4]), node(2, 1, [-5, 4], 'off'), node(3, 2, [5, 4]), node(4, 2, [13, 4]),
      ], []);
      s.dist = { 'l1|s1': 3.5, 'l1|s2': 15, 'l1|s3': 15, 'l2|s1': 15, 'l2|s2': 15, 'l2|s3': 3.5, 'gpu1|l1': 2, 'gpu2|l1': 2, 'gpu3|l2': 2, 'gpu4|l2': 2 };
      recompute(s);
      for (const id of ['l1', 'l2']) cfg(s, id, ['interface breakout module 1 port 1 map 100g-4x']);
      // 機櫃 A：兩條被動銅纜（一條太長一點、一條長太多）、一條光纖用了直通的 MPO 跳線
      link(s, 'l1:Eth1/29', 's1:Eth1/1', 'dac'); link(s, 'l1:Eth1/30', 's2:Eth1/1', 'dac'); link(s, 'l1:Eth1/31', 's3:Eth1/1', 'smf');
      s.cables[s.cables.length - 1].polarity = 'A';
      // 機櫃 B：已經驗收
      link(s, 'l2:Eth1/29', 's1:Eth1/2', 'aoc'); link(s, 'l2:Eth1/30', 's2:Eth1/2', 'aoc'); link(s, 'l2:Eth1/31', 's3:Eth1/2', 'aec');
      link(s, 'l1:Eth1/1/1', 'gpu1:rdma1', 'dac'); link(s, 'l1:Eth1/1/2', 'gpu2:rdma1', 'dac');
      link(s, 'l2:Eth1/1/1', 'gpu3:rdma1', 'dac'); link(s, 'l2:Eth1/1/2', 'gpu4:rdma1', 'dac');
      recompute(s);
      const up = (port, ip) => [`interface ${port}`, 'no switchport', 'mtu 9216', `ip address ${ip}`, 'no shutdown', 'exit'];
      for (const n of [1, 2]) {
        cfg(s, 'l' + n, ['feature bgp', 'feature interface-vlan', 'vlan 10', 'name BACKEND', 'exit',
          'interface ethernet 1/1/1-2', 'switchport access vlan 10', 'mtu 9216', 'spanning-tree port type edge', 'exit',
          'interface Vlan10', `ip address 10.20.${n}.1/24`, 'mtu 9216', 'no shutdown', 'exit',
          ...[1, 2, 3].flatMap((k) => up(`Ethernet1/${28 + k}`, `10.0.${k}.${n * 2 - 1}/31`)),
          `router bgp ${65100 + n}`, `router-id 10.255.1.${n}`, 'address-family ipv4 unicast', `network 10.20.${n}.0/24`, 'maximum-paths 4', 'exit',
          ...[1, 2, 3].flatMap((k) => nbr(`10.0.${k}.${n * 2 - 2}`, 65000))]);
      }
      for (const k of [1, 2, 3]) {
        cfg(s, 's' + k, ['feature bgp', ...[1, 2].flatMap((n) => up(`Ethernet1/${n}`, `10.0.${k}.${n * 2 - 2}/31`)),
          'router bgp 65000', `router-id 10.255.0.${k}`, 'address-family ipv4 unicast', 'exit', ...[1, 2].flatMap((n) => nbr(`10.0.${k}.${n * 2 - 1}`, 65100 + n))]);
      }
      s.rdma = [
        { id: 'g1-g3', from: 'gpu1', nic: 'rdma1', to: 'gpu3', toNic: 'rdma1', label: 'GPU-1 → GPU-3' },
        { id: 'g2-g4', from: 'gpu2', nic: 'rdma1', to: 'gpu4', toNic: 'rdma1', label: 'GPU-2 → GPU-4' },
      ];
      settle(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'reach', multi: true, label: 'Leaf-1 到 Spine-2 是 15 公尺。下面哪些線材在 400G 拉得到？（複選）',
        tip: '點場景裡的線，換線材的選單會列出每一種在這個速率最長多少。',
        options: [
          { v: 'dac', t: '被動銅纜 (DAC)' },
          { v: 'aec', t: '主動式銅纜 (AEC)' },
          { v: 'aoc', t: '主動式光纜 (AOC)' },
          { v: 'smf', t: '單模光纖 + 400G-DR4 的光模組' },
        ],
        answer: ['aoc', 'smf'],
        explain: '400G 的被動銅纜大約 3 公尺、AEC 7 公尺，都不夠；AOC 30 公尺上下、DR4 的光模組 500 公尺，都可以。同一排機櫃內用銅纜，跨排就要用光。',
      },
      {
        type: 'check', label: 'Leaf-1 往三台 Spine 的上行都有連線，而且沒有 CRC 錯誤',
        test(s) {
          for (const [pid, k] of [['Eth1/29', 1], ['Eth1/30', 2], ['Eth1/31', 3]]) {
            const o = peerOf(s, 'l1', pid);
            if (!o || o.dev !== 's' + k) return `Leaf-1 的 ${pid} 沒有接到 Spine-${k}`;
            const li = linkInfo(s, 'l1', pid), c = s.cables.find((x) => x.id === o.cable);
            if (!s.rt.links['l1:' + pid]) return `Leaf-1 的 ${pid}（往 Spine-${k}）沒有燈號：${s.rt.why[o.cable] || (li && li.down) || '沒有連線'}`;
            if (li && li.crcAt) return `Leaf-1 的 ${pid}（往 Spine-${k}）燈有亮，但一直有 CRC 錯誤：${li.longDac ? `被動銅纜拉了 ${li.longDac.meters} 公尺，400G 最長 ${li.longDac.max} 公尺，訊號弱到 FEC 修不完` : c && c.dirty ? '光纖的接頭髒了' : '收到的訊號太弱'}`;
          }
          return true;
        },
      },
      { type: 'rdma', label: '訓練工作的兩條連線都跑滿 100 Gbps' },
      {
        type: 'check', label: '符合規範：100G 與 400G 的埠兩端都是 RS-FEC',
        test(s) {
          for (const c of s.cables) {
            const A = dev(s, c.a.dev), B = dev(s, c.b.dev), pa = A.ports.find((p) => p.id === c.a.port), pb = B.ports.find((p) => p.id === c.b.port);
            if (!pa || !pb) continue;
            const sp = Math.min(portSpeed(A, pa), portSpeed(B, pb));
            for (const [d, p] of [[A, pa], [B, pb]]) {
              if (sp >= 100000 && fecOper(d, p.id, sp) !== 'rs') return `${d.name} 的 ${d.sw ? p.label : p.id} 把 FEC ${fecOper(d, p.id, sp) === 'off' ? '關掉了' : '改成了 FC-FEC'}（設定是 ${fecAdmin(d, p.id)}）：100G 的線路沒有 RS-FEC，位元錯誤會直接變成壞掉的訊框。兩端都改回 RS-FEC（或 auto）`;
            }
          }
          return true;
        },
      },
      { type: 'failover', label: 'Spine-1 故障：訓練照常（另外兩條上行真的能用）', down: ['s1'], test: { type: 'rdma' } },
      {
        type: 'ask', id: 'watts', input: 'number', label: '一台 Leaf 的 32 個埠如果全部插 400G-DR4 的光模組（每顆約 10 W），光是光模組就用多少瓦？',
        answer: '320',
        explain: '32 × 10 W = 320 W，比整台交換器本身的耗電少不了多少，而且全部變成熱。被動銅纜幾乎不耗電：能用銅纜的距離就用銅纜，是省錢也是省電。',
        miss: '32 個埠 × 每顆 10 W。',
      },
    ],
    hints: [
      'Leaf-1：show interface status 與 show interface fec。Eth1/29 是 connected，但 show interface ethernet 1/29 的 CRC 一直在增加；Eth1/30、Eth1/31 是 notconnect。點場景裡 Leaf-1 ↔ Spine-1 的那條線：被動銅纜在 400G 最長 3 公尺，這裡是 3.5 公尺 —— 換成 AEC（7 公尺）。Leaf-1 ↔ Spine-2 是 15 公尺：換成 AOC，或單模光纖。',
      'Leaf-1 ↔ Spine-3 已經是單模光纖加 400G-DR4，距離也夠，卻沒有燈：點那條線，MPO 跳線的極性是 Type-A（直通）。DR4 是平行光纖，要用 Type-B（交叉）。',
      'GPU-2 的終端機：ethtool --show-fec rdma1，Configured 是 Off；Leaf-1 的 show interface fec 裡 Eth1/1/2 是 auto（100G 就是 RS-FEC）。兩端不一樣，連線建立不起來。sudo ethtool --set-fec rdma1 encoding rs（或 auto）。不要反過來把 Leaf 那一端也關掉：規範要求 RS-FEC。',
    ],
    solve(s) {
      const cab = (pid) => s.cables.find((c) => c.a.dev === 'l1' && c.a.port === pid);
      cab('Eth1/29').kind = 'aec';
      cab('Eth1/30').kind = 'aoc';
      delete cab('Eth1/31').polarity;
      delete ifc(s, 'gpu2', 'rdma1').fec;
      s.answers = { reach: ['aoc', 'smf'], watts: '320' };
    },
    recap: ['線材照距離選：同一個機櫃用被動銅纜（400G 大約 3 公尺），相鄰的機櫃用 AEC，跨排用 AOC 或光模組。稍微超過一點的銅纜最難查：燈會亮，但一直有 CRC 錯誤。', '平行光纖的 MPO 跳線要用 Type-B；兩端的光模組種類與 FEC 都要一致，不一致就是線是好的、燈卻不亮。'],
  },
  {
    id: 'l197', chapter: 22, title: '一櫃四十千瓦', subtitle: 'GPU 機櫃的電：每櫃用多少、A / B 兩路各自要撐得住全部、斷路器的 80%、為什麼要水冷',
    tags: ['電力', 'PDU', '斷路器', 'A / B 饋線', 'GPU', '機櫃', '水冷'],
    brief: '新的 GPU 機櫃上線：六台訓練節點裝在機櫃 A，每台四個電源供應器。昨天通電時一切正常（節點閒置），今天訓練工作一啟動，A 路的斷路器就跳了，六台節點全部黑掉。機房每個機櫃有 A、B 兩路 PDU，各是三相 415 V / 32 A，這棟樓給不出更大的。旁邊的機櫃 B 是空的，PDU 的規格一樣。請讓訓練跑起來，而且任何一路電斷掉（PDU 維護、跳電）訓練都不能停。',
    given: [
      ['節點', 'Dell PowerEdge XE8640（4 × GPU）· 四個 2800 W 的電源供應器，兩個就夠整台用（2 + 2）· 閒置約 1.6 kW，訓練中約 5.2 kW · 每台 4U'],
      ['每個機櫃的電', 'A、B 兩路 PDU，各是三相 415 V / 32 A：額定 23 kW，超過就跳脫 · 機房規定持續負載不超過額定的 80%（18.4 kW）'],
      ['機櫃 A', 'GPU-1 – GPU-6、Leaf-R1（後端的交換器，約 0.3 kW）· 機櫃 B 是空的，同樣的兩路 PDU'],
      ['現在的接法', '接電的人把每台節點四條電源線裡的三條，都插在比較近的那一邊（A 路）'],
      ['規範', '任何一路斷電，另一路單獨扛也不能超過額定的 80%'],
    ],
    learn: [
      { t: '一櫃用多少電', d: '把每台設備「實際會用到」的功率加起來：不是電源供應器的額定（四個 2800 W 不代表它用 11 kW），也不是閒置時量到的數字。GPU 伺服器閒置與訓練中差三倍以上，要用滿載的數字算。六台 × 5.2 kW 就是 31 kW；一般的伺服器機櫃才 5 – 10 kW。' },
      { t: 'A / B 兩路，各自要撐得住全部', d: '兩路電平常各分一半，看起來每一路都很輕鬆。但備援的意義是「一路斷了，另一路扛全部」：設計時要用整櫃的耗電去對一路 PDU 的額定，不是用一半。平常兩路各 68%、加起來 136% 的機櫃，一路跳了另一路一定跟著跳 —— 那不是備援，是一起倒。' },
      { t: '電源線要平均分', d: '一台有四個電源供應器（2 + 2）的伺服器，兩個接 A、兩個接 B。全部插在近的那一邊：那一路的負載多一半，先跳；跳了之後剩下的那一個電源供應器撐不起整台，節點直接關機。' },
      { t: '斷路器的 80%', d: '斷路器的額定是「瞬間可以到」，不是「可以一直跑在這裡」：持續的負載照規定不超過額定的 80%，多的留給啟動的突波、溫度升高與量測誤差。跳脫之後要先把負載降下來，再去把它推回去；原因沒排除就推回去，只會再跳一次。' },
      { t: '為什麼到這個密度要水冷', d: '用掉的電幾乎全部變成熱。空氣能帶走的熱有限：一個機櫃大約到 30 – 40 kW，風量與噪音就到頂了，再上去風還沒吹到後面的 GPU 就已經是熱的。所以高密度的 GPU 機櫃改用冷板式水冷：水直接流過 GPU 上的冷板，再由機櫃旁的 CDU 把熱交給冰水主機。同樣體積的水帶走的熱是空氣的三千多倍。' },
      { t: '怎麼驗證', d: '工具列的「機櫃」：每個機櫃 A、B 兩路 PDU 現在的負載與額定、哪一個跳脫了（可以推回去），下方的檢查會算「一路斷電時另一路要扛多少」；把節點拿起來可以裝到另一個機櫃。節點的「電源」分頁：四個電源供應器各接哪一路。節點的終端機：sudo ipmitool dcmi power reading（現在用多少瓦）、sudo ipmitool sdr type "Power Supply"。' },
    ],
    setup() {
      const node = (n) => D('gpusrv', 'gpu' + n, {
        name: 'GPU-' + n, host: 'gpu-' + n, pos: [-17.5 + n * 5, 3],
        init(d) {
          Object.assign(d.ifaces.find((i) => i.id === 'rdma1'), { mode: 'static', ip: `10.20.1.${10 + n}`, mask: '255.255.255.0', mtu: 9000, roce: { trust: 'dscp', pfc: [3], tos: 106, ecn: true } });
          // 四條電源線，三條插在近的那一邊
          d.psu = [{ on: true, feed: 'A' }, { on: true, feed: 'A' }, { on: true, feed: 'A' }, { on: true, feed: 'B' }];
          d.rack = 'A'; d.u = 1 + (n - 1) * 4;
        },
      });
      const s = makeState([
        D('n9332', 'r1', { name: 'Leaf-R1', pos: [0, -6], init(d) { d.psu = [{ on: true, feed: 'A' }, { on: true, feed: 'B' }]; d.rack = 'A'; d.u = 40; } }),
        ...[1, 2, 3, 4, 5, 6].map(node),
      ], [1, 2, 3, 4, 5, 6].map((n) => [`gpu${n}:rdma1`, `r1:Eth1/${n}`]));
      const pdu = () => ({ A: { amps: 32 }, B: { amps: 32 } });
      s.racks = [{ id: 'A', name: '機櫃 A', u: 42, pdu: pdu(), pduLocked: true }, { id: 'B', name: '機櫃 B', u: 42, pdu: pdu(), pduLocked: true }];
      recompute(s);
      cfg(s, 'r1', ['vlan 10', 'name RAIL-1', 'exit',
        'class-map type qos match-all RDMA', 'match dscp 26', 'exit',
        'policy-map type qos QOS_MARKING', 'class RDMA', 'set qos-group 3', 'exit', 'exit',
        'policy-map type network-qos QOS_NETWORK', 'class type network-qos c-8q-nq3', 'pause pfc-cos 3', 'mtu 9216', 'exit', 'class type network-qos c-8q-nq-default', 'mtu 9216', 'exit', 'exit',
        'policy-map type queuing QOS_EGRESS', 'class type queuing c-out-8q-q3', 'bandwidth remaining percent 50', 'random-detect minimum-threshold 150 kbytes maximum-threshold 3000 kbytes drop-probability 7 weight 0 ecn', 'exit',
        'class type queuing c-out-8q-q-default', 'bandwidth remaining percent 50', 'exit', 'exit',
        'system qos', 'service-policy type network-qos QOS_NETWORK', 'service-policy type queuing output QOS_EGRESS', 'service-policy type qos input QOS_MARKING', 'exit',
        'priority-flow-control watch-dog-interval on',
        'interface ethernet 1/1-6', 'switchport access vlan 10', 'mtu 9216', 'spanning-tree port type edge', 'priority-flow-control mode on']);
      // 訓練工作：每台送給下一台（一圈）。工作一啟動，六台都是滿載
      s.rdma = [1, 2, 3, 4, 5, 6].map((n) => ({ id: `g${n}`, from: 'gpu' + n, nic: 'rdma1', to: 'gpu' + ((n % 6) + 1), toNic: 'rdma1', label: `GPU-${n} → GPU-${(n % 6) + 1}` }));
      settle(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'kw', input: 'number', label: '先算一下：六台節點在訓練時一共用多少電？（kW，取整數）',
        tip: '「已知資訊」有每台訓練中的耗電。節點開著的時候，終端機的 sudo ipmitool dcmi power reading 會顯示現在用多少瓦；工具列的「機櫃」把滑鼠停在設備上也看得到。',
        answer: ['31', '31.2'],
        explain: '6 × 5.2 kW = 31.2 kW。這個數字要拿去和「一路」PDU 的額定比（23 kW），不是和兩路加起來的 46 kW 比：一路斷了，另一路要自己扛全部。',
        miss: (s, got) => (+got >= 9 && +got <= 10 ? '那是閒置的數字（6 × 1.6 kW）。昨天通電時沒有跳，就是因為節點是閒置的；要用訓練中的 5.2 kW 算' : +got > 60 ? '那是電源供應器的額定（每台 4 × 2800 W）：額定不是實際用掉的電' : '每台訓練中約 5.2 kW，一共六台。'),
      },
      {
        type: 'check', label: '六台節點與交換器都有電，沒有任何一個斷路器處於跳脫的狀態',
        test(s) {
          const trip = Object.values((s.rt || {}).pdus || {}).find((p) => p.tripped);
          if (trip) return `${trip.why}。先把這一路的負載降下來（電源線平均分到兩路、節點分到兩個機櫃），再到「機櫃」把斷路器推回去`;
          for (const id of ['r1', 'gpu1', 'gpu2', 'gpu3', 'gpu4', 'gpu5', 'gpu6']) if ((s.rt.off || {})[id]) return (s.rt.offWhy || {})[id] || `${dev(s, id).name} 沒有電`;
          return true;
        },
      },
      { type: 'rdma', label: '訓練工作跑起來：六條連線都通' },
      { type: 'failover', label: 'A 路斷電（PDU 維護或跳電）：訓練照常', feed: ['A'], test: { type: 'rdma' } },
      { type: 'failover', label: 'B 路斷電：訓練照常', feed: ['B'], test: { type: 'rdma' } },
      {
        type: 'check', label: '符合規範：任何一路斷電，另一路單獨扛也不超過 PDU 額定的 80%',
        test(s) {
          const alone = aloneProjection(s, CATALOG), kwt = (w) => (Math.round(w / 100) / 10).toFixed(1);
          const worst = Object.values(alone).filter((a) => a.load > 0).sort((x, y) => y.pct - x.pct)[0];
          if (!worst) return '機櫃的 PDU 上沒有任何負載：節點都沒有電';
          const r = (s.racks || []).find((x) => x.id === worst.rack), other = worst.feed === 'A' ? 'B' : 'A';
          if (worst.pct > 80) return `${r.name}：${other} 路斷電時，${worst.feed} 路的 PDU 要扛 ${kwt(worst.load)} kW，是額定 ${kwt(worst.cap)} kW 的 ${worst.pct}%${worst.pct > 100 ? '：會跟著跳脫，整櫃全黑' : '：撐得住，但超過 80%'}。一個機櫃放不下這麼多台，要分到兩個機櫃`;
          return true;
        },
      },
      {
        type: 'ask', id: 'cool', label: '這個機櫃滿載是 31 kW，新一代的節點還會更高。為什麼到了這個密度，機房要改用水冷？',
        options: [
          { v: 'air', t: '用掉的電幾乎都變成熱，空氣能帶走的熱有限：一櫃大約 30 – 40 kW 就到頂了' },
          { v: 'pdu', t: '水冷的機櫃用電比較少，PDU 就不會跳', why: '水冷省的是風扇與空調的電，節點本身用的電差不多；PDU 要扛的還是那麼多。' },
          { v: 'noise', t: '主要是為了降低風扇的噪音', why: '噪音是氣冷到極限的副作用，不是原因：就算不管噪音，風量也帶不走那麼多熱。' },
        ],
        answer: 'air',
        explain: '31 kW 的電進去，就有 31 kW 的熱要出來。氣冷的機櫃到 30 – 40 kW 左右，風還沒吹到後排的 GPU 就已經是熱的；冷板式水冷讓水直接流過 GPU，同樣體積的水帶走的熱是空氣的三千多倍。',
      },
    ],
    hints: [
      '工具列的「機櫃」：機櫃 A 的 A 路 PDU 顯示跳脫，原因寫著負載 23.6 kW、超過額定的 23 kW。點任何一台節點的「電源」分頁：四個電源供應器有三個接在 A 路。六台 × 5.2 kW × 3/4 再加上交換器的一半，就超過 23 kW；跳了之後每台只剩 B 路的一個電源供應器（2800 W），撐不起 5200 W，整台關機。',
      '每台節點的「電源」分頁：改成兩個接 A 路、兩個接 B 路。然後到「機櫃」把 A 路的斷路器推回去（復歸）。節點開機要幾分鐘（可以按時鐘旁的快轉）。這樣訓練跑得起來，兩路各約 15.8 kW。',
      '但一路斷電時，另一路要自己扛 31.5 kW，超過 23 kW：一樣全黑。這棟樓給不出更大的 PDU，所以一個機櫃放不下六台：在「機櫃」把三台節點拿起來，裝到機櫃 B。每櫃三台是 15.6 kW，一路單獨扛大約是額定的 68%。',
    ],
    solve(s) {
      for (const n of [1, 2, 3, 4, 5, 6]) dev(s, 'gpu' + n).psu = [{ on: true, feed: 'A' }, { on: true, feed: 'A' }, { on: true, feed: 'B' }, { on: true, feed: 'B' }];
      for (const n of [4, 5, 6]) { const why = mount(s, dev(s, 'gpu' + n), 'B', 1 + (n - 4) * 4); if (why) throw new Error(why); }
      resetBreaker(s, 'A', 'A'); resetBreaker(s, 'A', 'B');
      s.answers = { kw: '31', cool: 'air' };
    },
    recap: ['一櫃的耗電用滿載的數字算，而且要拿去和「一路」PDU 的額定比：A、B 兩路各自都要撐得住全部，持續負載不超過額定的 80%。', '電源線平均分到兩路；一個機櫃放不下就分櫃。用掉的電都變成熱：到了一櫃 30 – 40 kW，氣冷到頂，要改用水冷。'],
  },
  {
    id: 'l200', chapter: 22, title: '檢查點一寫，訓練就停住', subtitle: '儲存網路：掛載的位址決定流量走哪一張網路、寫入的頻寬怎麼估、用戶端要分散到每個資料埠、MTU 整條路一致',
    tags: ['儲存網路', 'checkpoint', 'NFS', 'Jumbo Frame', 'MTU', 'AI', '容量規劃'],
    brief: '四台節點的訓練工作每小時寫一次 checkpoint。使用者抱怨：每到整點，GPU 的使用率掉到零，要十分鐘才回來；同一時間登入節點也變得很卡。這一關把時間停在寫入的那幾分鐘：四台節點正在同時寫。找出 checkpoint 為什麼寫這麼久，讓它在 120 秒內寫完，而且不影響前端的使用者。',
    given: [
      ['訓練工作', 'GPU-1 – GPU-4，每小時寫一次 checkpoint：每台 400 GB，寫到 /ckpt · 寫完之前訓練是停住的 · 目標：120 秒內寫完'],
      ['儲存節點', '匯出 /export/ckpt · 儲存網路：data1 10.30.0.5、data2 10.30.0.6（各 100G）· 前端網路：eth0 10.10.0.50（25G，給登入節點的使用者用）'],
      ['節點', '前端 eth0 10.10.0.1x（25G，閘道 10.10.0.1）· 儲存 stor1 10.30.0.1x（100G，MTU 9000，不設閘道）'],
      ['儲存網路的規範', '整條路 Jumbo Frame：主機的 MTU 9000、ST-Leaf 每個埠 mtu 9216'],
      ['這張圖省略的', '後端的 rail（GPU 之間的 RDMA）與帶外管理：和這一關無關'],
    ],
    learn: [
      { t: 'checkpoint：為什麼訓練會停', d: '訓練每隔一段時間把模型的狀態整個寫出去，節點壞了才能從上一個 checkpoint 接著跑，不必從頭來。寫的時候所有節點同時寫、而且寫完之前訓練是停住的：幾百 GB 寫多久，昂貴的 GPU 就空等多久。這是典型的「平常沒事、一寫就塞」的流量。' },
      { t: '掛載的位址決定走哪一張網路', d: '主機照「目的位址」選網路卡：位址在哪一張網路卡直連的網段，就從那一張出去。儲存節點通常有好幾個位址（前端一個、儲存網路上好幾個）；/ckpt 掛的是它在前端的位址，流量就走前端的 25G，儲存網路接得再好也沒用到。df -h 看掛的是哪個位址，mount 的 clientaddr= 是自己用哪個位址去連。' },
      { t: '寫入的頻寬怎麼估', d: 'checkpoint 的大小 ÷ 可以接受的寫入時間，再乘以同時寫的節點數。400 GB × 8 ÷ 120 秒 ≈ 27 Gbps，四台同時就是 107 Gbps。拿這個數字去對照儲存節點那一端的埠與 Leaf 的上行：儲存的流量比一般機櫃集中得多，瓶頸通常在儲存那一側。' },
      { t: '把用戶端分散到每一個資料埠', d: '儲存節點有兩個 100G 的資料埠、各有一個位址。全部的節點都掛同一個位址，流量就全擠在那一個埠上，另一個埠是空的。實際的儲存系統用 DNS 輪流回不同的位址（例如 PowerScale 的 SmartConnect），或由平行檔案系統的用戶端自己分散；原理都是讓每個資料埠分到差不多的用戶端。' },
      { t: 'MTU 要整條路一致', d: '儲存的流量是大區塊的循序讀寫，通常全程用 Jumbo Frame（MTU 9000）。路上有一個埠還是 1500：掛載會成功、ls 與小檔案都正常（封包很小），一寫大檔就卡住不動 —— 大的訊框被交換器直接丟掉，沒有人會通知送的人。ping -M do -s 8972 才測得出來。' },
      { t: '怎麼量', d: '不要用 ping 與小檔案判斷儲存網路好不好。dd if=/dev/zero of=/ckpt/test bs=1M count=10000 oflag=direct 用大區塊寫一次，看每秒寫多少；流量熱圖看流量實際走哪幾條線；儲存節點那一端看每個資料埠有誰在寫。' },
    ],
    setup() {
      const set = (d, id, v) => Object.assign(d.ifaces.find((i) => i.id === id), { mode: 'static', mask: '255.255.255.0', ...v });
      const node = (n, pos) => D('gpusrv', 'gpu' + n, {
        name: 'GPU-' + n, host: 'gpu-' + n, pos,
        init(d) {
          set(d, 'eth0', { ip: `10.10.0.${10 + n}`, gateway: '10.10.0.1' });
          set(d, 'stor1', { ip: `10.30.0.${10 + n}`, mtu: 9000 });
          // 上線的時候照著文件掛了儲存節點的「主機位址」：那是它在前端網路的位址
          d.mounts = [{ path: '/ckpt', src: '10.10.0.50:/export/ckpt' }];
        },
      });
      const s = makeState([
        // 前端的交換器畫在節點上面、儲存的畫在下面，登入節點與儲存節點在兩側：兩張網路的線不會交叉
        D('n93180', 'fe', { name: 'FE-ToR', pos: [0, -8] }), D('n9332', 'st', { name: 'ST-Leaf', pos: [0, 8] }),
        ...[1, 2, 3, 4].map((n) => node(n, [-12.5 + n * 5, 0])),
        D('rack1u', 'login', { name: '登入節點', host: 'login', pos: [-14, 0], ip: '10.10.0.20', gw: '10.10.0.1' }),
        D('stornode', 'stor', {
          name: '儲存節點', host: 'storage', pos: [14, 0],
          init(d) {
            set(d, 'data1', { ip: '10.30.0.5', mtu: 9000 }); set(d, 'data2', { ip: '10.30.0.6', mtu: 9000 }); set(d, 'eth0', { ip: '10.10.0.50', gateway: '10.10.0.1' });
            d.exports = [{ path: '/export/ckpt', tb: 80, used: 31 }, { path: '/export/datasets', tb: 200, used: 142 }];
          },
        }),
      ], [
        ...[1, 2, 3, 4].flatMap((n) => [[`fe:Eth1/${n}`, `gpu${n}:eth0`], [`st:Eth1/${n}`, `gpu${n}:stor1`]]),
        ['fe:Eth1/9', 'stor:eth0'], ['fe:Eth1/10', 'login:eth0'], ['st:Eth1/31', 'stor:data1'], ['st:Eth1/32', 'stor:data2'],
      ]);
      recompute(s);
      const edge = ['spanning-tree port type edge'];
      cfg(s, 'fe', ['feature interface-vlan', 'vlan 10', 'name FRONTEND', 'exit', 'interface ethernet 1/1-4', 'switchport access vlan 10', ...edge, 'exit', 'interface ethernet 1/9-10', 'switchport access vlan 10', ...edge, 'exit', 'interface Vlan10', 'ip address 10.10.0.1/24', 'no shutdown']);
      // data2 是後來才接上的：那個埠只設了 VLAN，漏了 mtu 9216
      cfg(s, 'st', ['vlan 30', 'name STORAGE', 'exit', 'interface ethernet 1/1-4', 'switchport access vlan 30', 'mtu 9216', ...edge, 'exit', 'interface ethernet 1/31', 'description storage data1', 'switchport access vlan 30', 'mtu 9216', ...edge, 'exit',
        'interface ethernet 1/32', 'description storage data2', 'switchport access vlan 30', ...edge]);
      s.ckpt = { path: '/ckpt', gb: 400, nodes: ['gpu1', 'gpu2', 'gpu3', 'gpu4'], limit: 120, every: 3600 };
      s.flows = [{ id: 'user', from: 'login', ip: '10.10.0.50', port: 2049, mbps: 3000, label: '研究員在登入節點上整理資料集', on: true }];
      settle(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'nic', label: '開場的時候，GPU-1 寫 checkpoint 的流量從哪一張網路卡出去？',
        tip: 'GPU-1 的終端機：df -h /ckpt 看掛的是哪個位址；mount 的 clientaddr= 是自己用哪個位址去連；ip route get <那個位址> 看從哪一張網路卡出去。',
        options: [
          { v: 'stor1', t: 'stor1（儲存，100G）', why: '那是它應該走的路。但主機是照目的位址選網路卡的：/ckpt 掛的位址不在 stor1 的網段裡。' },
          { v: 'eth0', t: 'eth0（前端，25G）' },
          { v: 'rdma1', t: 'rdma1（後端）', why: '後端只給 GPU 之間的 RDMA 用，上面沒有儲存節點的位址。' },
          { v: 'both', t: 'eth0 與 stor1 各一半', why: '主機不會自己把一條連線分到兩張網路卡上：一個目的位址只走一條路。' },
        ],
        answer: 'eth0',
        explain: '/ckpt 掛的是 10.10.0.50 —— 儲存節點在前端網路的位址。10.10.0.0/24 是 eth0 直連的網段，所以四台節點的 checkpoint 全擠在前端那條 25G 上，和登入節點的使用者搶；stor1 的 100G 完全沒用到。儲存網路有沒有接好，和流量走不走它是兩回事：看的是掛載的位址。',
      },
      {
        type: 'ask', id: 'need', label: '每台節點的 checkpoint 是 400 GB，四台同時寫，要在 120 秒內寫完：儲存節點那一端至少要收得下多少？',
        tip: '大小 ÷ 時間 × 同時寫的節點數。GB 是位元組，網路的頻寬是位元：要乘以 8。',
        options: [
          { v: '13', t: '約 13 Gbps', why: '少了「× 8」：400 GB 是位元組，換成位元是 3200 Gb。' },
          { v: '27', t: '約 27 Gbps', why: '那是一台節點需要的（400 × 8 ÷ 120）。四台同時寫，要乘以四。' },
          { v: '107', t: '約 107 Gbps' },
          { v: '400', t: '400 Gbps（每台 100G × 4）', why: '那是節點那一端最多送得出來的量，不是「120 秒內寫完」需要的量。' },
        ],
        answer: '107',
        explain: '400 GB × 8 = 3200 Gb，÷ 120 秒 ≈ 27 Gbps 一台，四台同時就是約 107 Gbps。一條 100G 實際跑得到 94 Gbps 左右：只用一個資料埠不夠，兩個資料埠（188 Gbps）才夠 —— 而且節點要分散掛到兩個位址上，流量才會分到兩個埠。',
      },
      {
        type: 'check', label: '四台節點的 /ckpt 都掛在儲存網路的位址上：checkpoint 從 stor1 出去，不經過前端',
        test(s) {
          for (const n of [1, 2, 3, 4]) {
            const d = dev(s, 'gpu' + n), m = mountOf(d, '/ckpt'), r = (s.rt.ckpt || {})['gpu' + n] || {};
            if (!m || m.off) return `${d.name} 的 /ckpt 沒有掛上：checkpoint 沒有地方寫（sudo mount -t nfs 10.30.0.5:/export/ckpt /ckpt）`;
            const p = parseNfsSrc(m.src);
            if (!p) return `${d.name} 的 /ckpt 來源「${m.src}」看不懂：寫成 <IP>:/export/ckpt`;
            if (fmtIp(p.ip) === '10.10.0.50') return `${d.name} 的 /ckpt 掛的是 10.10.0.50：那是儲存節點在前端網路的位址，流量從 eth0 出去、和使用者搶 25G 的線。改掛儲存網路的位址（10.30.0.5 或 10.30.0.6）`;
            if (!['10.30.0.5', '10.30.0.6'].includes(fmtIp(p.ip)) || p.exp !== '/export/ckpt') return `${d.name} 的 /ckpt 掛的是 ${m.src}：儲存節點在儲存網路的位址是 10.30.0.5（data1）與 10.30.0.6（data2），匯出的目錄是 /export/ckpt`;
            if (r.nic && r.nic !== 'stor1') return `${d.name} 的 checkpoint 還是從 ${r.nic} 出去：stor1 的位址要在 10.30.0.0/24，才會是直連的網段`;
          }
          return true;
        },
      },
      { type: 'ping', from: 'gpu1', ip: '10.30.0.5', size: 8972, df: true, label: '儲存網路是 Jumbo Frame：GPU-1 到 data1（ping -M do -s 8972 10.30.0.5）' },
      { type: 'ping', from: 'gpu3', ip: '10.30.0.6', size: 8972, df: true, label: '每一個資料埠都是：GPU-3 到 data2（ping -M do -s 8972 10.30.0.6）' },
      {
        type: 'check', label: '四台節點寫一次 checkpoint（400 GB）都不超過 120 秒',
        test(s) {
          const c = s.ckpt, r = s.rt.ckpt || {};
          const slow = c.nodes.map((id) => [id, r[id]]).filter(([, x]) => !x || !(x.secs <= c.limit));
          if (!slow.length) return true;
          const [id, x] = slow[0], d = dev(s, id);
          if (!x || x.why || !(x.mbps > 0)) return `${d.name} 的 checkpoint 寫不進去：${(x && x.why) || '沒有掛載'}。寫完之前訓練是停住的`;
          return `${slow.length === c.nodes.length ? '每台節點' : slow.map(([i]) => dev(s, i).name).join('、')}寫一次 checkpoint 要 ${fmtSecs(x.secs)}（${(x.mbps / 1000).toFixed(1)} Gbps），超過 ${c.limit} 秒。瓶頸：${x.where || '還在算'}`;
        },
      },
      {
        type: 'check', label: '寫 checkpoint 的時候，前端網路沒有被塞滿：登入節點的使用者不受影響',
        test(s) {
          const u = (s.flows || []).find((f) => f.id === 'user');
          if (!u || u.on === false) return '登入節點那條流量被關掉了：它是用來確認前端有沒有受影響的，要開著';
          if (!u.rt || u.rt.why) return `登入節點連不到儲存節點（10.10.0.50）：${(u.rt && u.rt.why) || '還沒有結果'}`;
          if (u.rt.sat) return `寫 checkpoint 的時候，${dev(s, u.rt.sat.dev).name} 的 ${u.rt.sat.port} 被 ${u.rt.sat.n} 條流量塞滿：研究員在登入節點上讀資料集，封包一直被丟、一直重送。checkpoint 不應該經過前端網路`;
          const front = Object.entries(s.rt.ckpt || {}).find(([, r]) => (r.via || []).includes('fe'));
          if (front) return `${dev(s, front[0]).name} 的 checkpoint 還經過 FE-ToR：前端是給使用者與排程用的`;
          return u.rt.mbps >= 2900 ? true : `登入節點的流量只跑得到 ${u.rt.mbps} Mbps（${u.rt.where}）`;
        },
      },
    ],
    hints: [
      '先看流量走哪裡。GPU-1 的終端機：df -h /ckpt（來源是 10.10.0.50，儲存節點在前端的位址）、mount（clientaddr=10.10.0.11 是 eth0 的位址）。2D 拓撲圖的流量熱圖：FE-ToR 到儲存節點那條 25G 是滿的，ST-Leaf 那邊完全沒有流量。節點的「儲存」分頁有同樣的資訊，也可以直接改來源。',
      '每台節點：sudo umount /ckpt，再 sudo mount -t nfs 10.30.0.5:/export/ckpt /ckpt（或在「儲存」分頁改來源）。四台都掛 10.30.0.5 的話，一條 100G 四台分，每台 23.5 Gbps、要 2 分 16 秒：把 GPU-3、GPU-4 改掛 10.30.0.6（data2）。儲存節點的「儲存」分頁看得到每個資料埠現在有誰在寫。',
      '改掛 data2 的兩台寫不進去：GPU-3 上 ping -M do -s 8972 10.30.0.6 不通（一般的 ping 會通）。ST-Leaf 的 CLI：show interface ethernet 1/32 的 MTU 是 1500、giants 一直增加（Eth1/31 是 9216）。configure terminal → interface ethernet 1/32 → mtu 9216。',
    ],
    solve(s) {
      for (const n of [1, 2, 3, 4]) mountOf(dev(s, 'gpu' + n), '/ckpt').src = `10.30.0.${n <= 2 ? 5 : 6}:/export/ckpt`;
      typeIn(s, 'st', ['enable', 'configure terminal', 'interface ethernet 1/32', 'mtu 9216', 'end', 'copy running-config startup-config']);
      s.answers = { nic: 'eth0', need: '107' };
    },
    recap: ['流量走哪一張網路，看的是目的位址：儲存要掛它在儲存網路上的位址，checkpoint 才不會擠到前端。', '寫入的頻寬 = 大小 ÷ 可以接受的時間 × 同時寫的節點數；用戶端要分散到每個資料埠，整條路的 MTU 要一致。'],
  },
  {
    id: 'l204', chapter: 22, title: '兩個團隊共用一個叢集', subtitle: '多租戶：每個團隊一個 VRF、每個 VRF 一個 L3VNI；route-target 決定誰看得到誰；共用的儲存怎麼接，才不會變成兩邊互通的後門',
    tags: ['VRF', 'EVPN', 'VXLAN', '多租戶', 'route-target', 'L3VNI', 'Nexus', 'GPU'],
    brief: '同一個 GPU 叢集分給 A、B 兩個團隊用。規定很簡單：A 的訓練工作不能碰到 B 的節點與資料，反過來也一樣；但兩邊都要掛得到同一套共用儲存。同事昨天把 B 團隊的第二台節點與共用儲存接上線，結果稽核的掃描發現 B-GPU-2 竟然 ping 得到 A 團隊的節點，B 團隊自己的兩台反而不通，共用儲存也沒有人掛得上。請把租戶隔開、把該通的接通。',
    given: [
      ['節點', 'A-GPU-1（Leaf-1）10.1.1.10 · B-GPU-1（Leaf-1）10.2.1.10 · A-GPU-2（Leaf-2）10.1.2.10 · B-GPU-2（Leaf-2）10.2.2.10 · 共用儲存（Leaf-3，NFS）10.9.0.10'],
      ['租戶 A', 'VRF TENANT-A · L3VNI 50001 · route-target 65000:50001 · 網段 10.1.1.0/24（Leaf-1 的 Vlan11）、10.1.2.0/24（Leaf-2 的 Vlan12）'],
      ['租戶 B', 'VRF TENANT-B · L3VNI 50002 · route-target 65000:50002 · 網段 10.2.1.0/24（Leaf-1 的 Vlan21）、10.2.2.0/24（Leaf-2 的 Vlan22）'],
      ['共用儲存', 'VRF SHARED · L3VNI 50999 · route-target 65000:50999 · 網段 10.9.0.0/24（Leaf-3 的 Vlan90）'],
      ['每個網段', '只在一台 Leaf 上，閘道是那台 Leaf 的 Vlan 介面（.1）。跨機櫃的流量在進來的 Leaf 查路由，用 L3VNI 包成 VXLAN 送到對面的 Leaf'],
      ['規範', '兩個團隊之間不互通；兩邊都連得到共用儲存。不可以為了「先通再說」把 A、B 的 route-target 互相匯入'],
      ['可以對照', 'Leaf-1 的兩個租戶是設好的（show running-config、show nve vni、show vrf）'],
    ],
    learn: [
      { t: '隔離做在哪一層', d: '只靠 VLAN 與 ACL 分租戶，網段一多就一定有漏網的規則。比較可靠的做法是讓每個租戶有自己的路由表（VRF）：別人的網段根本不在表裡，想繞也繞不過去。再往主機那一邊推，是把隔離做在伺服器的 DPU / SmartNIC 上（租戶拿到整台實體機時，交換器看不到裡面）。這一關做的是交換器上的 VRF。' },
      { t: 'VRF 在 fabric 上：L3VNI', d: '一台 Leaf 上的 VRF 很單純，問題是跨機櫃：Spine 只看 underlay，不認得租戶。VXLAN EVPN 的做法是每個 VRF 配一個 VNI（L3VNI）：進來的 Leaf 在租戶的 VRF 裡查路由，把封包包成 VXLAN、VNI 寫那個 VRF 的編號；對面的 Leaf 拆開，看 VNI 就知道要用哪個 VRF 的路由表。設定有四塊：vrf context（vni、route-target）、L3VNI 用的 VLAN 與 Vlan 介面（ip forward）、interface nve1 的 member vni … associate-vrf、router bgp 底下的 vrf。' },
      { t: '兩邊各查一次路由', d: '進來的 Leaf 查一次（決定送給哪台 VTEP），對面的 Leaf 再查一次（送進目的網段），中間走的是 L3VNI，這叫 symmetric IRB。和上一章「每台 Leaf 都要有每個網段」的做法比，Leaf 只需要有自己底下的網段：別台的網段是 BGP 用 Type-5 路由（一個 VRF 發布的 IP 網段）告訴它的。' },
      { t: '介面放進哪個 VRF，主機就在哪個租戶', d: '主機自己沒有「租戶」的概念，它只知道閘道。閘道的 Vlan 介面屬於哪個 VRF（vrf member），那個網段的主機就在哪個租戶裡。放錯一個介面，整個網段就進了別人的路由表 —— 這是多租戶最常見的事故。注意 NX-OS 改 vrf member 會把介面上的 IP 位址清掉，要重新設定。' },
      { t: 'route-target 決定誰看得到誰', d: '每個 VRF 發布路由時帶著自己的 route-target，別的 VRF 匯入了才收得進來。租戶只匯入自己的，所以互相看不到。共用的服務（儲存、DNS、授權伺服器）放在另一個 VRF：租戶匯入它的 route-target，它匯入每個租戶的 —— 兩個方向都要有，不然封包送得到、回不來。' },
      { t: '為什麼共用的 VRF 不會變成後門', d: 'A 匯入了 SHARED 的路由，SHARED 也匯入了 A 與 B 的，但 A 的路由表裡還是沒有 B：匯入的路由只是放進自己的表裡用，不會再帶著自己的 route-target 轉送出去。A 的封包要到 B，第一步在自己的 Leaf 上就沒有路。真的需要讓流量經過某台設備再互通（例如防火牆），是另外一種設計。' },
      { t: 'VXLAN 標頭裡的 VNI 是誰的', d: 'A 的節點送往共用儲存的封包，VNI 寫的是 SHARED 的 50999，不是 A 自己的 50001：路由是誰發布的，就用誰的 VNI，這樣對面拆開就落在正確的 VRF。回程則是 50001。兩邊用的 VNI 不一樣的這種情況叫 downstream VNI（NX-OS 9.3(5) 之後支援），route-target 一定要手動指定。' },
    ],
    setup() {
      const node = (id, name, ip, pos) => D('gpusrv', id, { name, host: id, pos, ip, gw: ip.split('.').slice(0, 3).join('.') + '.1' });
      const s = makeState([
        D('n9332', 's1', { name: 'Spine-1', pos: [-5, -9] }), D('n9332', 's2', { name: 'Spine-2', pos: [5, -9] }),
        D('n93180', 'l1', { name: 'Leaf-1', pos: [-10, -2] }), D('n93180', 'l2', { name: 'Leaf-2', pos: [1, -2] }), D('n93180', 'l3', { name: 'Leaf-3', pos: [11, -2] }),
        node('a1', 'A-GPU-1', '10.1.1.10', [-12.5, 5]), node('b1', 'B-GPU-1', '10.2.1.10', [-7.5, 5]), node('a2', 'A-GPU-2', '10.1.2.10', [-1.5, 5]), node('b2', 'B-GPU-2', '10.2.2.10', [3.5, 5]),
        D('stornode', 'nas', { name: '共用儲存', host: 'nas', pos: [11, 5], ip: '10.9.0.10', gw: '10.9.0.1' }),
      ], [
        ...[1, 2, 3].flatMap((n) => [[`s1:Eth1/${n}`, `l${n}:Eth1/49`], [`s2:Eth1/${n}`, `l${n}:Eth1/50`]]),
        ['l1:Eth1/1', 'a1:eth0'], ['l1:Eth1/2', 'b1:eth0'], ['l2:Eth1/1', 'a2:eth0'], ['l2:Eth1/2', 'b2:eth0'], ['l3:Eth1/51', 'nas:data1'],
      ]);
      recompute(s);
      const up = (port, ip) => [`interface ${port}`, 'no switchport', 'mtu 9216', `ip address ${ip}`, 'no shutdown', 'exit'];
      const ov = (ip, as, spine) => [`neighbor ${ip}`, `remote-as ${as}`, 'update-source loopback0', 'ebgp-multihop 3', 'address-family l2vpn evpn', 'send-community extended', ...(spine ? ['route-map NH-UNCHANGED out'] : []), 'exit', 'exit'];
      // 一個 VRF 在一台 Leaf 上要的東西。parts：vrf（vrf context 與 BGP）、svi（L3VNI 的 VLAN 與 Vlan 介面）、nve（member vni … associate-vrf）
      const tenant = (as, [name, vni, vlan], imports, parts = ['vrf', 'svi', 'nve']) => [
        ...(parts.includes('vrf') ? [`vrf context ${name}`, `vni ${vni}`, 'rd auto', 'address-family ipv4 unicast', `route-target both 65000:${vni} evpn`, ...imports.map((r) => `route-target import ${r} evpn`), 'exit', 'exit',
          `router bgp ${as}`, `vrf ${name}`, 'address-family ipv4 unicast', 'redistribute direct route-map ALL-DIRECT', 'exit', 'exit', 'exit'] : []),
        ...(parts.includes('svi') ? [`vlan ${vlan}`, `name L3VNI-${name}`, `vn-segment ${vni}`, 'exit', `interface vlan ${vlan}`, 'no shutdown', `vrf member ${name}`, 'ip forward', 'exit'] : []),
        ...(parts.includes('nve') ? ['interface nve1', `member vni ${vni} associate-vrf`, 'exit'] : [])];
      const gw = (vlan, vname, vrf, ip, port) => [`vlan ${vlan}`, `name ${vname}`, 'exit', `interface ethernet ${port}`, `switchport access vlan ${vlan}`, 'spanning-tree port type edge', 'exit', `interface vlan ${vlan}`, 'no shutdown', `vrf member ${vrf}`, `ip address ${ip}/24`, 'exit'];
      for (const n of [1, 2, 3]) {
        cfg(s, 'l' + n, ['nv overlay evpn', 'feature bgp', 'feature interface-vlan', 'feature vn-segment-vlan-based', 'feature nv overlay',
          'interface loopback0', `ip address 10.255.1.${n}/32`, 'exit',
          ...up('Ethernet1/49', `10.0.1.${n * 2 - 1}/31`), ...up('Ethernet1/50', `10.0.2.${n * 2 - 1}/31`),
          'route-map ALL-DIRECT permit 10', 'exit',
          `router bgp ${65100 + n}`, `router-id 10.255.1.${n}`, 'address-family ipv4 unicast', `network 10.255.1.${n}/32`, 'maximum-paths 4', 'exit',
          ...nbr(`10.0.1.${n * 2 - 2}`, 65000), ...nbr(`10.0.2.${n * 2 - 2}`, 65000), ...ov('10.255.0.1', 65000), ...ov('10.255.0.2', 65000), 'exit',
          'interface nve1', 'no shutdown', 'host-reachability protocol bgp', 'source-interface loopback0', 'exit']);
      }
      for (const k of [1, 2]) {
        cfg(s, 's' + k, ['nv overlay evpn', 'feature bgp', ...[1, 2, 3].flatMap((n) => up(`Ethernet1/${n}`, `10.0.${k}.${n * 2 - 2}/31`)),
          'interface loopback0', `ip address 10.255.0.${k}/32`, 'exit',
          'route-map NH-UNCHANGED permit 10', 'set ip next-hop unchanged', 'exit',
          'router bgp 65000', `router-id 10.255.0.${k}`, 'address-family ipv4 unicast', `network 10.255.0.${k}/32`, 'exit', 'address-family l2vpn evpn', 'retain route-target all', 'exit',
          ...[1, 2, 3].flatMap((n) => [...nbr(`10.0.${k}.${n * 2 - 1}`, 65100 + n), ...ov(`10.255.1.${n}`, 65100 + n, true)])]);
      }
      const A = ['TENANT-A', 50001, 2501], B = ['TENANT-B', 50002, 2502], SH = ['SHARED', 50999, 2599];
      // Leaf-1：兩個租戶都設好了
      cfg(s, 'l1', [...tenant(65101, A, ['65000:50999']), ...tenant(65101, B, ['65000:50999']), ...gw(11, 'A-RACK1', 'TENANT-A', '10.1.1.1', '1/1'), ...gw(21, 'B-RACK1', 'TENANT-B', '10.2.1.1', '1/2')]);
      // Leaf-2：B 的 L3VNI 沒有掛到 nve1；B-GPU-2 的閘道（Vlan22）被放進了 TENANT-A
      cfg(s, 'l2', [...tenant(65102, A, ['65000:50999']), ...tenant(65102, B, ['65000:50999'], ['vrf', 'svi']), ...gw(12, 'A-RACK2', 'TENANT-A', '10.1.2.1', '1/1'), ...gw(22, 'B-RACK2', 'TENANT-A', '10.2.2.1', '1/2')]);
      // Leaf-3：共用儲存的 VRF 還沒有匯入任何租戶的 route-target
      cfg(s, 'l3', [...tenant(65103, SH, []), 'vlan 90', 'name STORAGE', 'exit', 'interface ethernet 1/51', 'switchport', 'switchport access vlan 90', 'mtu 9216', 'spanning-tree port type edge', 'exit', 'interface vlan 90', 'no shutdown', 'vrf member SHARED', 'ip address 10.9.0.1/24', 'exit']);
      settle(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'why', label: '還沒動手之前：B-GPU-2 為什麼 ping 得到 A 團隊的節點（例如 10.1.1.10）？',
        tip: 'B-GPU-2 的閘道是 Leaf-2 的 Vlan22。Leaf-2 的 show vrf 會列出每個 VRF 底下有哪些介面；也可以看 show running-config。',
        options: [
          { v: 'rt', t: 'TENANT-B 匯入了 TENANT-A 的 route-target', why: 'Leaf-2 的 vrf context TENANT-B 只匯入 65000:50002 與 65000:50999，沒有 A 的。' },
          { v: 'svi', t: 'B-GPU-2 的閘道 Vlan22 被放進了 VRF TENANT-A' },
          { v: 'spine', t: 'Spine 把兩個租戶的路由混在一起了', why: 'Spine 只是把 EVPN 路由原封不動地轉給別台 Leaf（retain route-target all），它自己沒有任何 VRF。' },
          { v: 'same', t: '接在同一台 Leaf 上的節點本來就互通', why: '不同 VRF 是各自獨立的路由表，在同一台交換器上也互相看不到：A-GPU-1 與 B-GPU-1 就接在同一台 Leaf-1 上，卻不通。' },
        ],
        answer: 'svi',
        explain: '主機屬於哪個租戶，看的是它的閘道介面在哪個 VRF。Vlan22 是 vrf member TENANT-A，所以 10.2.2.0/24 被當成 A 的網段發布出去：B-GPU-2 進了 A 的路由表，B 自己的路由表裡反而沒有它。',
      },
      { type: 'ping', from: 'b2', ip: '10.1.1.10', expect: false, label: 'B-GPU-2 連不到 A 團隊的節點（10.1.1.10）：隔離恢復了' },
      { type: 'ping', from: 'b1', ip: '10.2.2.10', label: 'B 團隊的兩台節點互相連得到：B-GPU-1 → B-GPU-2（10.2.2.10），跨機櫃走 TENANT-B 的 L3VNI' },
      { type: 'tcp', from: 'a1', to: 'nas', port: 2049, label: 'A 團隊掛得到共用儲存：A-GPU-1 → 10.9.0.10 的 NFS（TCP 2049）' },
      { type: 'tcp', from: 'b2', to: 'nas', port: 2049, label: 'B 團隊也掛得到共用儲存：B-GPU-2 → 10.9.0.10 的 NFS（TCP 2049）' },
      {
        type: 'check', label: '兩個團隊完全隔開：A 的每一台都連不到 B 的每一台，反過來也一樣（共用儲存不能變成後門）；A 團隊自己照常互通',
        test(s) {
          for (const id of ['l1', 'l2']) {
            for (const [vrf, rt] of [['TENANT-A', '65000:50002'], ['TENANT-B', '65000:50001']]) {
              if ((((((dev(s, id).vrfs || {})[vrf] || {}).evpn || {}).imp) || []).includes(rt)) return `${dev(s, id).name} 的 VRF ${vrf} 匯入了另一個團隊的 route-target ${rt}：就算對方還沒有匯入回來、ping 不通，${vrf} 的封包也已經送得到對方的節點。拿掉它（vrf context ${vrf} → address-family ipv4 unicast → no route-target import ${rt} evpn）`;
            }
          }
          const c = cloneState(s); recompute(c);
          const ip = { a1: '10.1.1.10', a2: '10.1.2.10', b1: '10.2.1.10', b2: '10.2.2.10' };
          const ok = (from, to) => transact(c, from, { proto: 'icmp', dst: parseIp(ip[to]) }).ok;
          for (const [x, y] of [['a1', 'b1'], ['a1', 'b2'], ['a2', 'b1'], ['a2', 'b2']]) {
            for (const [from, to] of [[x, y], [y, x]]) {
              if (!ok(from, to)) continue;
              const D2 = dev(c, from.endsWith('1') ? 'l1' : 'l2'), vrf = from[0] === 'a' ? 'TENANT-A' : 'TENANT-B', other = from[0] === 'a' ? '65000:50002' : '65000:50001';
              const leak = ['l1', 'l2'].map((id) => dev(c, id)).find((d) => ((((d.vrfs || {})[vrf] || {}).evpn || {}).imp || []).includes(other));
              return `${dev(c, from).name} 連得到 ${dev(c, to).name}（${ip[to]}）：兩個團隊沒有隔開。${leak ? `${leak.name} 的 VRF ${vrf} 匯入了另一個團隊的 route-target ${other}：拿掉它（vrf context ${vrf} → address-family ipv4 unicast → no route-target import ${other} evpn）` : `看 ${D2.name} 的 show ip route vrf ${vrf}：對方的網段是從哪裡來的；再看每個 Vlan 介面是不是在對的 VRF（show vrf）`}`;
            }
          }
          if (!ok('a1', 'a2') || !ok('a2', 'a1')) return 'A 團隊自己的兩台節點不通了（A-GPU-1 ↔ A-GPU-2）：TENANT-A 原本是好的，檢查是不是動到了它的設定';
          return true;
        },
      },
      {
        type: 'ask', id: 'vni', label: '都設好之後：A-GPU-1 送往共用儲存（10.9.0.10）的封包，在 fabric 上的 VXLAN 標頭裡，VNI 是多少？',
        tip: 'A-GPU-1 的終端機 ping 10.9.0.10，看封包追蹤；或是 Leaf-1 的 show ip route vrf TENANT-A，10.9.0.0/24 那一行的 segid。',
        options: [
          { v: '50001', t: '50001：TENANT-A 自己的 L3VNI', why: '那是回程（共用儲存回給 A）用的。去程要讓 Leaf-3 拆開之後落在 SHARED 的路由表裡。' },
          { v: '50999', t: '50999：SHARED 的 L3VNI' },
          { v: '90', t: '90：共用儲存所在的 VLAN', why: 'VLAN 90 只在 Leaf-3 上有意義，不會出現在 fabric 上的封包裡。' },
          { v: 'none', t: '沒有 VNI：跨 VRF 的流量不走 VXLAN', why: '一樣是 VTEP 之間的 VXLAN，Spine 完全分不出它和租戶自己的流量有什麼不同。' },
        ],
        answer: '50999',
        explain: '路由是誰發布的，就用誰的 VNI：10.9.0.0/24 是 Leaf-3 的 SHARED 發布的，帶著 L3VNI 50999，Leaf-3 收到 VNI 50999 就在 SHARED 的表裡查。回程的 10.1.1.0/24 是 TENANT-A 發布的，所以是 50001。去回的 VNI 不一樣（downstream VNI）。',
      },
      {
        type: 'ask', id: 'leak', label: 'A 與 B 都匯入了 SHARED 的路由，SHARED 也匯入了 A 與 B 的。為什麼 A 還是到不了 B？',
        tip: 'Leaf-1 的 show ip route vrf TENANT-A：裡面有哪些網段？',
        options: [
          { v: 'acl', t: 'Leaf-3 上有 ACL 擋掉 A 往 B 的封包', why: '這個網路裡沒有任何 ACL。封包根本到不了 Leaf-3。' },
          { v: 'table', t: 'A 的路由表裡只有 A 自己與 SHARED 的網段：匯入的路由不會再轉送給別的 VRF' },
          { v: 'vni', t: '兩個租戶的 VNI 不一樣，VXLAN 封包會被丟掉', why: 'A 往共用儲存用的也是不一樣的 VNI，照樣會通。VNI 不同不是原因。' },
          { v: 'spine', t: 'Spine 只轉送同一個 route-target 的路由', why: 'Spine 什麼都轉（retain route-target all），要不要收是每台 Leaf 的每個 VRF 自己決定的。' },
        ],
        answer: 'table',
        explain: 'SHARED 把 A、B 的路由匯入自己的表裡，但它發布出去的只有自己的網段（10.9.0.0/24），不會把 B 的路由再帶著 65000:50999 轉給 A。A 的封包要去 B，在第一台 Leaf 的 TENANT-A 裡就查不到路。',
      },
    ],
    hints: [
      'Leaf-2：show vrf。Vlan22 列在 TENANT-A 底下 —— B-GPU-2 的閘道放錯 VRF 了。Leaf-2：configure terminal → interface vlan 22 → vrf member TENANT-B（會警告介面上的第三層設定被清掉）→ ip address 10.2.2.1/24。',
      '改完之後 B-GPU-1 還是 ping 不到 B-GPU-2，封包追蹤會說 Leaf-2 的 TENANT-B 的 L3VNI 50002 沒有起來。對照 Leaf-1 與 Leaf-2 的 show nve vni：Leaf-2 少了 50002 那一列（show nve vrf 也會提醒）。Leaf-2：interface nve1 → member vni 50002 associate-vrf。十秒左右兩邊的 show ip route vrf TENANT-B 就有對方的網段。',
      '共用儲存：A-GPU-1 ping 10.9.0.10，去程到得了、回程失敗 —— Leaf-3 的 show ip route vrf SHARED 裡沒有任何租戶的網段，因為 SHARED 沒有匯入它們的 route-target。Leaf-3：vrf context SHARED → address-family ipv4 unicast → route-target import 65000:50001 evpn → route-target import 65000:50002 evpn。',
      '驗證：Leaf-1 的 show ip route vrf TENANT-A 有 10.1.2.0/24（segid 50001）與 10.9.0.0/24（segid 50999，Asymmetric），沒有任何 10.2.x.x；show bgp l2vpn evpn 看得到每個 VRF 發布的 Type-5（[5]:…）。A-GPU-1 ping B 的節點，在 Leaf-1 就沒有路。',
    ],
    solve(s) {
      typeIn(s, 'l2', ['enable', 'configure terminal', 'interface vlan 22', 'vrf member TENANT-B', 'ip address 10.2.2.1/24', 'exit', 'interface nve1', 'member vni 50002 associate-vrf', 'end', 'copy running-config startup-config']);
      typeIn(s, 'l3', ['enable', 'configure terminal', 'vrf context SHARED', 'address-family ipv4 unicast', 'route-target import 65000:50001 evpn', 'route-target import 65000:50002 evpn', 'end', 'copy running-config startup-config']);
      settle(s);
      s.answers = { why: 'svi', vni: '50999', leak: 'table' };
    },
    recap: ['多租戶靠 VRF 隔開：別人的網段不在自己的路由表裡。fabric 上每個 VRF 配一個 L3VNI，跨機櫃的路由由 BGP EVPN 的 Type-5 帶，進來的 Leaf 與對面的 Leaf 各查一次路由。', '主機在哪個租戶，看它的閘道介面在哪個 VRF；誰看得到誰，看 route-target 的匯入。共用的服務放在另一個 VRF，兩個方向都匯入；匯入的路由不會再轉送出去，所以不會變成租戶之間的後門。'],
  },
];
