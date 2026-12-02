// 第九章補充：EIGRP for IPv6（named mode 與傳統模式、Router ID）、RIPng 與重分配
import { makeDevice as D, makeState } from '../engine/model.js';
import { iosSession } from '../engine/ios.js';
import { fmtIp6 } from '../engine/ip6.js';
import { dev } from './util.js';

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
/** 路由器介面：IPv4 與 IPv6 位址一起設定 */
const rif = (d, n, o) => Object.assign(d.ifaces[n], o);

export const LEVELS101 = [
  {
    id: 'l208', chapter: 9, title: '新大樓只有 IPv6，舊工廠還在跑 RIPng', subtitle: 'EIGRP for IPv6、Router ID、RIPng 與重分配', tags: ['EIGRP', 'RIPng', 'Router ID', '重分配', 'link-local'],
    brief: '總部的核心 CORE 用 EIGRP 管 IPv6 的路由。新大樓的路由器 BLD-RT 是純 IPv6 的（整台沒有任何 IPv4 位址），照著範本設了 EIGRP，鄰居卻一直起不來；隔壁的工廠是另一家公司蓋的，舊路由器 FAC-RT 只會 RIPng，中間由 FAC-GW 接起來。現在新大樓的電腦連不到總部的伺服器，總部也連不到工廠的 SCADA（Modbus/TCP 502）。FAC-RT 的記憶體很小，廠商交代只能給它一筆預設路由，不要把整個公司的路由表灌進去。',
    given: [
      ['CORE', 'named mode：router eigrp CAMPUS → address-family ipv6 unicast autonomous-system 10 · Loopback0 10.255.0.1 · 總部 LAN 2001:db8:10::/64（伺服器用 SLAAC）'],
      ['BLD-RT', 'named mode，同一份範本 · 純 IPv6 · 新大樓 LAN 2001:db8:20::/64'],
      ['FAC-GW', '傳統模式：ipv6 router eigrp 10（Gi0/0/0 往 CORE，有 IPv4 位址 10.0.2.2）· RIPng 程序 FACTORY（Gi0/0/1 往 FAC-RT）'],
      ['FAC-RT', '只會 RIPng（程序 PLANT）· 工廠 LAN 2001:db8:30::/64 · SCADA 主機（Modbus/TCP 502）'],
      ['連線', 'CORE ↔ BLD-RT 2001:db8:ff:1::/64 · CORE ↔ FAC-GW 2001:db8:ff:2::/64 · FAC-GW ↔ FAC-RT 2001:db8:ff:3::/64'],
      ['規定', 'FAC-RT 的路由表只能有一筆 RIPng 的路：預設路由 ::/0'],
    ],
    learn: [
      { t: 'EIGRP for IPv6', d: 'metric、DUAL、stub、feasible successor 都和 IPv4 一樣，但鄰居用 link-local 位址互相認識（show ipv6 eigrp neighbors 的 Address 是 FE80::），路由的下一站也是對方的 link-local。沒有 network 敘述：傳統模式在介面上 ipv6 eigrp <AS>；named mode 的 address-family ipv6 一開，所有啟用 IPv6 的介面都自動加入，不要的在 af-interface 底下 shutdown。' },
      { t: 'Router ID 還是 32 位元', d: '和 OSPFv3 一樣，EIGRP for IPv6 的 Router ID 是 IPv4 的格式。路由器上有 IPv4 位址時自動挑（Loopback 優先）；純 IPv6 的路由器選不出來，程序起不來、也不會有鄰居，一定要手動設 eigrp router-id（named mode 寫在 address-family 底下）。' },
      { t: 'RIPng', d: 'RIP 的 IPv6 版本：UDP 521、送到 FF02::9，每 30 秒送一次、180 秒沒聽到就放棄。ipv6 router rip <名稱> 開程序，介面上 ipv6 rip <名稱> enable；名稱只在這台有意義，兩邊不必一樣。IOS 送出直連網段時 metric 是 1、收到的一方再加 1，所以隔一台的網段在路由表裡是 [120/2]。' },
      { t: '兩個路由協定的交界', d: '兩邊各自只認得自己的路：要讓 EIGRP 知道 RIPng 的網段，在 EIGRP 底下 redistribute rip <名稱> metric <頻寬> <延遲> <可靠度> <負載> <MTU>（沒有種子 metric 就送不出去）。反方向不一定要重分配：ipv6 rip <名稱> default-information originate 從那個介面多送一筆 ::/0，only 則只送 ::/0。末端的舊設備只要一條路出去就夠了。' },
    ],
    setup() {
      const s = makeState([
        D('tower', 'srv', { name: '總部的伺服器', pos: [0, -10], services: [{ proto: 'tcp', port: 443, name: 'HTTPS' }] }),
        D('isr4331', 'core', { name: 'CORE', pos: [0, -6], init(d) { d.v6routing = true; rif(d, 0, { ip6: '2001:db8:ff:1::1/64' }); rif(d, 1, { ip6: '2001:db8:ff:2::1/64', ip: '10.0.2.1', mask: '255.255.255.252' }); rif(d, 2, { ip6: '2001:db8:10::1/64', ra: true }); } }),
        D('isr4321', 'bld', { name: 'BLD-RT', pos: [-7, -1], init(d) { d.v6routing = true; rif(d, 0, { ip6: '2001:db8:ff:1::2/64' }); rif(d, 1, { ip6: '2001:db8:20::1/64', ra: true }); } }),
        D('pc', 'bldpc', { name: '新大樓的電腦', pos: [-7, 4] }),
        D('isr4321', 'facgw', { name: 'FAC-GW', pos: [7, -1], init(d) { d.v6routing = true; rif(d, 0, { ip6: '2001:db8:ff:2::2/64', ip: '10.0.2.2', mask: '255.255.255.252' }); rif(d, 1, { ip6: '2001:db8:ff:3::1/64' }); } }),
        D('isr4321', 'facrt', { name: 'FAC-RT', pos: [7, 4], init(d) { d.v6routing = true; rif(d, 0, { ip6: '2001:db8:ff:3::2/64' }); rif(d, 1, { ip6: '2001:db8:30::1/64', ra: true }); } }),
        D('tower', 'scada', { name: 'SCADA', pos: [7, 8.5], services: [{ proto: 'tcp', port: 502, name: 'Modbus/TCP' }] }),
      ], [['srv:eth0', 'core:Gi0/0/2'], ['core:Gi0/0/0', 'bld:Gi0/0/0'], ['core:Gi0/0/1', 'facgw:Gi0/0/0'], ['bld:Gi0/0/1', 'bldpc:eth0'], ['facgw:Gi0/0/1', 'facrt:Gi0/0/0'], ['facrt:Gi0/0/1', 'scada:eth0']]);
      s.v6 = true;
      const NAMED = ['router eigrp CAMPUS', 'address-family ipv6 unicast autonomous-system 10'];
      typeIn(s, 'core', ['configure terminal', 'interface Loopback0', 'ip address 10.255.0.1 255.255.255.255', 'exit', ...NAMED, 'af-interface Gi0/0/2', 'passive-interface', 'exit-af-interface', 'exit-address-family', 'end', 'write memory']);
      typeIn(s, 'bld', ['configure terminal', ...NAMED, 'af-interface Gi0/0/1', 'passive-interface', 'exit-af-interface', 'exit-address-family', 'end', 'write memory']);
      typeIn(s, 'facgw', ['configure terminal', 'ipv6 router eigrp 10', 'exit', 'interface Gi0/0/0', 'ipv6 eigrp 10', 'exit', 'ipv6 router rip FACTORY', 'exit', 'interface Gi0/0/1', 'ipv6 rip FACTORY enable', 'end', 'write memory']);
      typeIn(s, 'facrt', ['configure terminal', 'ipv6 router rip PLANT', 'exit', 'interface Gi0/0/0', 'ipv6 rip PLANT enable', 'exit', 'interface Gi0/0/1', 'ipv6 rip PLANT enable', 'end', 'write memory']);
      return s;
    },
    objectives: [
      { type: 'ping6', from: 'bldpc', to: 'srv', port: 443, label: '新大樓的電腦用 IPv6 連得到總部的伺服器（HTTPS）' },
      { type: 'ping6', from: 'srv', to: 'scada', port: 502, label: '總部的伺服器連得到工廠的 SCADA（Modbus/TCP 502）' },
      {
        type: 'check', label: 'FAC-RT 只從 RIPng 收到一筆預設路由 (::/0)',
        test(s) {
          const rs = (dev(s, 'facrt').rt.routes6 || []).filter((r) => r.type === 'R');
          const extra = [...new Set(rs.filter((r) => r.bits !== 0).map((r) => `${fmtIp6(r.net)}/${r.bits}`))];
          if (extra.length) return `FAC-RT 從 RIPng 收到 ${extra.length} 筆公司的路（${extra.slice(0, 3).join('、')}${extra.length > 3 ? '…' : ''}）：舊路由器只要一筆預設路由 ::/0，不要把公司的路由表重分配進 RIPng`;
          return rs.some((r) => r.bits === 0) ? true : 'FAC-RT 沒有從 RIPng 收到預設路由 ::/0：工廠出不去（SCADA 的回應送不回總部）';
        },
      },
    ],
    hints: [
      'BLD-RT：show ipv6 eigrp neighbors 什麼都沒有，show ipv6 protocols 的 Router-ID 選不出來：整台沒有 IPv4 位址。router eigrp CAMPUS → address-family ipv6 unicast autonomous-system 10 → eigrp router-id 10.255.0.20。',
      'FAC-GW：show ipv6 route rip 看得到工廠的 2001:db8:30::/64（[120/2]），但 EIGRP 不知道它。ipv6 router eigrp 10 → redistribute rip FACTORY metric 100000 100 255 1 1500。',
      'FAC-RT 回不去：它只有 RIPng，沒有往總部的路。FAC-GW 的 Gi0/0/1：ipv6 rip FACTORY default-information originate（或 only）。不要在 RIPng 裡 redistribute eigrp，FAC-RT 只能有 ::/0。',
    ],
    solve(s) {
      typeIn(s, 'bld', ['configure terminal', 'router eigrp CAMPUS', 'address-family ipv6 unicast autonomous-system 10', 'eigrp router-id 10.255.0.20', 'exit-address-family', 'end', 'write memory']);
      typeIn(s, 'facgw', ['configure terminal', 'ipv6 router eigrp 10', 'redistribute rip FACTORY metric 100000 100 255 1 1500', 'exit', 'interface Gi0/0/1', 'ipv6 rip FACTORY default-information originate', 'end', 'write memory']);
    },
    recap: [
      'EIGRP for IPv6 和 IPv4 的算法一樣，鄰居與下一站是 link-local；沒有 network 敘述（傳統模式在介面上 ipv6 eigrp，named mode 的 address-family ipv6 自動涵蓋所有 IPv6 介面）。',
      'Router ID 是 32 位元的：純 IPv6 的路由器要手動設 eigrp router-id，不然程序起不來。',
      'RIPng：ipv6 router rip <名稱> + 介面上 ipv6 rip <名稱> enable，名稱只在本機有意義；隔一台的網段是 [120/2]。',
      '兩個協定的交界：EIGRP 用 redistribute rip … metric 學到工廠的網段；末端的舊設備用 default-information originate 給一筆 ::/0 就夠，不必把整張路由表灌過去。',
    ],
  },
];
