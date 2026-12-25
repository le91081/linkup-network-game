// 第十五章補充：Cisco SD-Access —— Catalyst Center 佈建 fabric（control plane、border、edge）、LISP 註冊、VXLAN、anycast gateway、
// Host Onboarding、Group-Based Access Control（SGT 與 SGACL），以及往 fusion router 的交接
import { makeDevice as D, makeState } from '../engine/model.js';
import { iosSession } from '../engine/ios.js';
import { recompute, settle, transact } from '../engine/sim.js';
import { provision, deployPolicy, onboardPort } from '../engine/sdafab.js';
import { parseIp, fmtIp } from '../engine/ip.js';
import { dev } from './util.js';

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
const cfg = (s, id, lines) => typeIn(s, id, ['enable', 'configure terminal', ...lines, 'end', 'write memory']);
export const SDA_DNAC = { ip: '10.90.0.20', user: 'netops', pass: 'C1sco-Fabric!' };
const KEY = 'f4br1c-7Kq9', OLD_KEY = 'f4bric-2023';
const LO = { bdr: '10.255.1.1', e1: '10.255.1.11', e2: '10.255.1.12' };
const sda = (s) => s.rt.sda || { nodes: {}, regs: {}, cnt: {} };
/** 一個主機到另一個位址：ICMP 的結果（不寫進事件紀錄） */
const reach = (s, from, ip) => transact(s, from, { proto: 'icmp', dst: parseIp(ip), quiet: true });

export function newFabric() {
  return {
    site: 'Global/Taipei/Building-B', key: KEY, cp: 'bdr', borders: ['bdr'], edges: ['e1', 'e2'], anycastMac: '0000.0c9f.f341',
    vns: [{ name: 'CORP_VN', iid: 4099 }],
    pools: [
      { name: 'CORP_USERS', vn: 'CORP_VN', net: '10.50.0.0/24', gw: '10.50.0.1', vlan: 1021, group: 'Employees' },
      { name: 'CONTRACTORS', vn: 'CORP_VN', net: '10.51.0.0/24', gw: '10.51.0.1', vlan: 1022, group: 'Contractors' },
    ],
    groups: [{ name: 'Employees', sgt: 4 }, { name: 'Contractors', sgt: 5 }],
    policy: [],
    ports: [{ dev: 'e1', port: 'Gi1/0/10', pool: 'CORP_USERS' }, { dev: 'e2', port: 'Gi1/0/10', pool: 'CORP_USERS' }],
    handoff: { dev: 'bdr', port: 'Gi1/0/24', vn: 'CORP_VN', vlan: 3001, ip: '10.60.0.1', mask: '255.255.255.252', peer: '10.60.0.2' },
    deployed: {},
  };
}

/** 園區的 underlay：每一段都是路由介面（/31），OSPF 宣告 Loopback0（RLOC）。fusion router 也在 underlay 裡，Catalyst Center 經過它管理 fabric */
function underlay(s) {
  const p2p = (port, ip) => [`interface ${port}`, 'no switchport', `ip address ${ip} 255.255.255.254`, 'ip ospf network point-to-point', 'no shutdown', 'exit'];
  // Catalyst Center 用 SSH 管理（discovery 時填的帳號）：每台都要有網域名稱、RSA 金鑰與本機帳號
  const node = (id, lo, links) => cfg(s, id, ['ip routing', 'system mtu 9100', `hostname ${dev(s, id).host}`,
    'ip domain name corp.local', 'crypto key generate rsa modulus 2048', `username ${SDA_DNAC.user} privilege 15 secret ${SDA_DNAC.pass}`, 'line vty 0 4', 'login local', 'transport input ssh', 'exit',
    'interface Loopback0', `ip address ${lo} 255.255.255.255`, 'exit', ...links.flatMap(([p, ip]) => p2p(p, ip)),
    'router ospf 1', `router-id ${lo}`, 'network 10.255.0.0 0.0.255.255 area 0', 'exit']);
  node('bdr', LO.bdr, [['GigabitEthernet1/0/1', '10.255.0.0'], ['GigabitEthernet1/0/2', '10.255.0.2'], ['GigabitEthernet1/0/23', '10.255.0.4']]);
  node('e1', LO.e1, [['GigabitEthernet1/0/1', '10.255.0.1']]);
  node('e2', LO.e2, [['GigabitEthernet1/0/1', '10.255.0.3']]);
  // fusion：共用服務（DNS、Catalyst Center）在 VLAN 90；VLAN 3001 是 CORP_VN 的交接（fusion 這一邊在全域的路由表，等於把共用服務「漏」給 VN）
  cfg(s, 'fus', ['ip routing', 'hostname Fusion', 'vlan 90', 'name SHARED_SERVICES', 'exit', 'vlan 3001', 'name CORP_VN_HANDOFF', 'exit',
    'interface Loopback0', 'ip address 10.255.1.100 255.255.255.255', 'exit', ...p2p('GigabitEthernet1/0/1', '10.255.0.5'),
    'interface Vlan90', 'ip address 10.90.0.1 255.255.255.0', 'no shutdown', 'exit',
    'interface Vlan3001', 'description CORP_VN handoff from CP-Border', 'ip address 10.60.0.2 255.255.255.252', 'no shutdown', 'exit',
    'interface GigabitEthernet1/0/24', 'switchport mode trunk', 'switchport trunk allowed vlan 3001', 'exit',
    ...['GigabitEthernet1/0/10', 'TenGigabitEthernet1/1/1'].flatMap((p) => [`interface ${p}`, 'switchport mode access', 'switchport access vlan 90', 'spanning-tree portfast', 'exit']),
    'ip route 10.50.0.0 255.254.0.0 10.60.0.1',
    'router ospf 1', 'router-id 10.255.1.100', 'network 10.255.0.0 0.0.255.255 area 0', 'network 10.90.0.0 0.0.0.255 area 0', 'exit']);
}

export const LEVELS121 = [
  {
    id: 'l228', chapter: 15, title: '新大樓上了 SD-Access', subtitle: 'Cisco SD-Access：Catalyst Center 佈建 fabric、LISP 註冊、VXLAN、anycast gateway、SGT 與群組政策',
    tags: ['SD-Access', 'Catalyst Center', 'LISP', 'VXLAN', 'SGT', 'TrustSec', '控制器式網路'],
    brief: 'B 棟的網路改成 Cisco SD-Access：CP-Border 一台兼任 control plane 與 border，兩台 edge 接使用者，全部由 Catalyst Center 佈建。上週 Edge-2 故障換了一台新的，現場工程師貼上舊的設定備份就走了；從那天起 Edge-2 底下的同事連不到別台 edge 的同事，也查不到 DNS。今天又來了一位外包廠商，座位接在 Edge-1 的 Gi1/0/11。請讓 fabric 恢復正常、外包的座位能上網，而且資安規定外包不能連到員工的電腦。',
    given: [
      ['Catalyst Center', `${SDA_DNAC.ip} ·「SD-Access」分頁：Fabric、Host Onboarding、Group-Based Access Control · fabric site ${newFabric().site}`],
      ['Fabric 節點', `CP-Border（control plane + border，Loopback0 ${LO.bdr}）· Edge-1（${LO.e1}）· Edge-2（${LO.e2}）· underlay 是 OSPF，路由介面 /31`],
      ['Virtual Network', 'CORP_VN（instance-id 4099，VRF CORP_VN）· IP pool：CORP_USERS 10.50.0.0/24（VLAN 1021，群組 Employees SGT 4）、CONTRACTORS 10.51.0.0/24（VLAN 1022，群組 Contractors SGT 5）· anycast gateway .1'],
      ['使用者', 'Emp-1 10.50.0.21（Edge-1 Gi1/0/10）· Emp-2 10.50.0.22（Edge-2 Gi1/0/10）· 外包的筆電 10.51.0.31（Edge-1 Gi1/0/11）'],
      ['共用服務', 'DNS 10.90.0.10、Catalyst Center 都在 fusion router 後面；border 的 Vlan3001（10.60.0.1/30）是 CORP_VN 往 fusion 的交接'],
      ['資安規定', '外包（Contractors）不能連到員工（Employees）的電腦，但要能用 DNS'],
    ],
    learn: [
      { t: 'Fabric 的三種角色', d: 'Control plane（CP）：LISP 的 map-server / map-resolver，記住每個端點在哪一台 edge 後面（host tracking database）。Edge：接使用者，是每個網段的 anycast gateway，學到端點就向 CP 註冊。Border：fabric 和外面的交界，預設當 proxy ETR（PETR）：查不到的目的地都往它送。小的站點常把 CP 和 border 放在同一台。' },
      { t: 'LISP：控制平面', d: 'Edge 用 device-tracking 學到端點（ARP、DHCP），只要位址在 dynamic-eid 的範圍裡，就用 Map-Register 向 map-server 註冊 /32（TCP 4342 的 session）。註冊要帶 etr map-server 的 key，和 CP 的 site 的 authentication-key 不一樣就被拒絕（Authentication failure）。要送資料時，edge 向 map-resolver 查（Map-Request），拿到 RLOC（對方 edge 的 Loopback0）放進 map-cache；查不到的回 Negative Map-Reply。' },
      { t: 'VXLAN：資料平面', d: '封包用 VXLAN（UDP 4789）包起來，外層是兩台 edge 的 RLOC，VNI 就是 instance-id（4099）。VXLAN 標頭（Group Policy Option）裡還帶著來源的 SGT，到了出口的 edge 才檢查政策。外層多 50 bytes，所以 underlay 的 MTU 要開大（system mtu 9100）。' },
      { t: 'Anycast gateway 與 Host Onboarding', d: '每台 edge 上都有一樣的 VLAN 介面：同一個 IP、同一個 MAC（0000.0c9f.f341），端點搬到哪一台 edge 都不用改閘道。Host Onboarding 是把 edge 的埠指定給某個 IP pool（VLAN），沒有指定的埠留在 VLAN 1，接上去什麼都沒有。' },
      { t: 'Group-Based Access Control', d: 'VN 是大的隔離（不同 VRF，完全不通）；同一個 VN 裡再用群組（SGT）做微分段。政策是有方向的矩陣：來源群組 → 目的群組，Deny 或 Permit，沒寫的格子照預設（這裡是 Permit）。政策在出口的 edge 執行（show cts role-based permissions），所以同一台 edge 底下的兩台電腦也擋得住。SGACL 沒有連線的狀態：Contractors → Employees 設成 Deny 之後，員工主動連外包的電腦也不會通 —— 去程放行了，外包回覆的封包又被這一格擋下。要讓員工連得到外包，得改用防火牆，或在 contract 裡只擋外包該擋的目的埠。' },
    ],
    setup() {
      const s = makeState([
        D('rack1u', 'dnac', {
          name: 'Catalyst Center', pos: [-13, -12], ip: SDA_DNAC.ip, gw: '10.90.0.1', services: [{ proto: 'tcp', port: 443, name: 'HTTPS（Catalyst Center）' }],
          init(d) { d.dnac = { user: SDA_DNAC.user, pass: SDA_DNAC.pass, managed: Object.entries(LO).map(([id, ip]) => ({ id, ip, role: id === 'bdr' ? 'BORDER ROUTER' : 'ACCESS' })), fabric: newFabric() }; },
        }),
        D('tower', 'dns', { name: 'DNS 伺服器', host: 'dns', pos: [-3, -12], ip: '10.90.0.10', gw: '10.90.0.1', services: [{ proto: 'udp', port: 53, name: 'DNS' }] }),
        D('c9300', 'fus', { name: 'Fusion', host: 'Fusion', pos: [-8, -7] }),
        D('c9300', 'bdr', { name: 'CP-Border', host: 'CP-Border', pos: [0, -2] }),
        D('c9300', 'e1', { name: 'Edge-1', host: 'Edge-1', pos: [-7, 3] }),
        D('c9300', 'e2', { name: 'Edge-2', host: 'Edge-2', pos: [7, 3] }),
        D('pc', 'emp1', { name: 'Emp-1', pos: [-11, 9], ip: '10.50.0.21', gw: '10.50.0.1', dns: '10.90.0.10' }),
        D('laptop', 'ctr', { name: '外包的筆電', pos: [-4, 9], ip: '10.51.0.31', gw: '10.51.0.1', dns: '10.90.0.10' }),
        D('pc', 'emp2', { name: 'Emp-2', pos: [7, 9], ip: '10.50.0.22', gw: '10.50.0.1', dns: '10.90.0.10' }),
      ], [
        ['dnac:eth0', 'fus:Te1/1/1'], ['dns:eth0', 'fus:Gi1/0/10'],
        ['fus:Gi1/0/1', 'bdr:Gi1/0/23'], ['fus:Gi1/0/24', 'bdr:Gi1/0/24'],
        ['bdr:Gi1/0/1', 'e1:Gi1/0/1'], ['bdr:Gi1/0/2', 'e2:Gi1/0/1'],
        ['e1:Gi1/0/10', 'emp1:eth0'], ['e1:Gi1/0/11', 'ctr:eth0'], ['e2:Gi1/0/10', 'emp2:eth0'],
      ]);
      recompute(s);
      underlay(s);
      settle(s); // underlay 收斂之後，控制器才連得到每一台的 Loopback0
      // Catalyst Center 佈建三台 fabric 節點（真的用 SSH 推設定）
      const ctl = s.devices.dnac;
      for (const id of ['bdr', 'e1', 'e2']) provision(s, ctl, id);
      // Edge-2 換機之後貼上的是舊的備份：etr map-server 的金鑰是 fabric 重新佈建以前的
      cfg(s, 'e2', ['router lisp', 'service ipv4', `etr map-server ${LO.bdr} key ${OLD_KEY}`, 'exit-service-ipv4', 'exit-router-lisp']);
      settle(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'first', label: 'Emp-2 第一次查 DNS（10.90.0.10）時，Edge-2 的 map-cache 裡沒有這個目的地。第一個封包怎麼處理？',
        tip: 'Edge 的 instance-id 底下有一行 map-cache 0.0.0.0/0 map-request，service ipv4 底下還有 use-petr。',
        options: [
          { v: 'petr', t: '向 map-resolver 送 Map-Request，同時把這個封包用 VXLAN 送到 border（proxy ETR）' },
          { v: 'drop', t: '丟掉，等 Map-Reply 回來之後主機重送', why: '那是沒有 use-petr 的情形。SD-Access 的 edge 有 use-petr：查詢的同時先把封包送去 border，不會掉第一個封包。' },
          { v: 'flood', t: '用 underlay 廣播給每一台 edge，誰有誰回答', why: 'Fabric 預設不洗 L3 的流量；位置是問 control plane 的（Map-Request），不是廣播問每一台。' },
          { v: 'cp', t: '把封包送給 control plane，由它轉送', why: 'Control plane 只處理控制訊息（Map-Register、Map-Request），不轉送資料；資料是 edge 直接用 VXLAN 送到對方的 RLOC。' },
        ],
        answer: 'petr',
        explain: 'map-cache 0.0.0.0/0 的動作是「send-map-request + Encapsulating to proxy ETR」：一邊問 map-resolver，一邊把封包送給 border。查到的話（complete）之後直接送到對方的 edge；fabric 裡沒有這個位址的話，map-resolver 回 Negative Map-Reply（不重疊的最大區塊，例如 10.64.0.0/10），之後就一直送 border，由 border 交給 fusion router。',
      },
      {
        type: 'check', label: 'Edge-2 底下的端點都在 control plane 註冊成功（CP-Border：show lisp site）',
        test(s) {
          const R = sda(s).nodes.e2;
          if (!R) return 'Edge-2 沒有 router lisp';
          const bad = R.db.find((x) => !x.ack);
          if (bad) return `Edge-2 的 ${fmtIp(bad.ep.ip)} 沒有註冊成功：${bad.why}`;
          return R.db.some((x) => x.ack && fmtIp(x.ep.ip) === '10.50.0.22') || 'Edge-2 還沒有學到 Emp-2（show device-tracking database）';
        },
      },
      { type: 'ping', from: 'emp1', to: 'emp2', label: 'Emp-1 連得到另一台 edge 底下的 Emp-2（VXLAN，VNI 4099）' },
      { type: 'udp', from: 'emp2', to: 'dns', port: 53, label: 'Emp-2 查得到 DNS（經過 border 與 fusion router）' },
      {
        type: 'check', label: '外包的筆電（Gi1/0/11）在 CONTRACTORS pool，查得到 DNS（Host Onboarding）',
        test(s) {
          const r = transact(s, 'ctr', { proto: 'udp', dst: parseIp('10.90.0.10'), dport: 53, quiet: true });
          return r.ok || `外包的筆電查不到 DNS：${r.reason}`;
        },
      },
      {
        type: 'check', label: '外包連不到員工的電腦：不論是另一台 edge 的 Emp-2，還是同一台 edge 的 Emp-1（Group-Based Access Control）',
        test(s) {
          const ok = transact(s, 'ctr', { proto: 'udp', dst: parseIp('10.90.0.10'), dport: 53, quiet: true });
          if (!ok.ok) return '外包的筆電還沒有接上網路（先把它的埠放進 CONTRACTORS pool）';
          for (const id of ['emp2', 'emp1']) {
            const r = reach(s, 'ctr', id === 'emp1' ? '10.50.0.21' : '10.50.0.22');
            if (r.ok) return `外包的筆電連得到 ${dev(s, id).name}：群組政策沒有擋（Contractors → Employees）`;
            if (!/SGACL|role-based|SGT/i.test(r.reason)) return `外包的筆電連不到 ${dev(s, id).name}，但不是群組政策擋的：${r.reason}`;
          }
          return true;
        },
      },
    ],
    hints: [
      'CP-Border：show lisp site，Edge-2 的端點都沒有註冊；show lisp service ipv4 statistics 的 Authentication failures 一直在增加。Edge-2：show running-config | section router lisp，etr map-server 的 key 和 CP 的 site 的 authentication-key 不一樣（換機時貼上的是舊的備份）。',
      'Catalyst Center →「SD-Access」→ Fabric，選 Edge-2 按「重新佈建」：控制器會把整份 fabric 的設定（包括現在的金鑰）用 SSH 再推一次。也可以從 Edge-1 的設定抄 etr map-server 那一行。',
      '外包的筆電接在 Edge-1 的 Gi1/0/11，這個埠沒有指定 pool（還在 VLAN 1）。「Host Onboarding」把 Edge-1 Gi1/0/11 指定給 CONTRACTORS。',
      '外包接上之後連得到員工的電腦：「Group-Based Access Control」的矩陣，Contractors → Employees 設成 Deny，再按「部署政策」。',
    ],
    solve(s) {
      s.answers = { first: 'petr' };
      recompute(s); // 控制器要先算得出路由才連得到設備
      const ctl = s.devices.dnac, F = ctl.dnac.fabric;
      provision(s, ctl, 'e2');
      onboardPort(s, ctl, 'e1', 'Gi1/0/11', 'CONTRACTORS');
      F.policy.push({ from: 'Contractors', to: 'Employees', act: 'deny' });
      deployPolicy(s, ctl);
      recompute(s);
    },
    recap: [
      'SD-Access 的控制平面是 LISP：edge 向 control plane 註冊端點（金鑰要和 site 的 authentication-key 一樣），要送的時候再查；查不到的先送 border（PETR）。資料平面是 VXLAN，VNI 是 instance-id，標頭帶著 SGT。',
      'Catalyst Center 管的設備不要用 CLI 改（out-of-band 的修改會和控制器的設定不一致）；換機、改錯了就重新佈建。',
      'Host Onboarding 決定埠在哪個 pool；Group-Based Access Control 是有方向的群組矩陣，在出口的 edge 執行，同一台 edge 底下也擋得住。它沒有連線的狀態：擋了外包 → 員工，員工主動連外包也收不到回覆。',
    ],
  },
];
