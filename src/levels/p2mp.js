// 第十三章補充：OSPF 的 point-to-multipoint（部分互通的網段：業者的 E-Tree）
import { makeDevice as D, makeState } from '../engine/model.js';
import { iosSession } from '../engine/ios.js';
import { recompute, transact } from '../engine/sim.js';
import { dev } from './util.js';

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
const ipOf = (s, id) => dev(s, id).ifaces[0].rt.ip;
const SMB = [{ proto: 'tcp', port: 445, name: 'SMB 檔案分享' }];

export const LEVELS102 = [
  {
    id: 'l209', chapter: 13, title: '換成 E-Tree 之後，分公司之間就不通了', subtitle: 'OSPF 的網路類型：broadcast 的 DR 與下一站、point-to-multipoint', tags: ['OSPF', 'DR', 'point-to-multipoint', 'Metro Ethernet'],
    brief: '為了省錢，總部和三個分公司之間的 Metro Ethernet 從 E-LAN 換成了 E-Tree：總部的埠是 root，分公司的埠是 leaf，業者說得很清楚，leaf 和 leaf 之間在第二層是不通的。四台路由器的 OSPF 設定一行都沒改，換完之後只剩 BR-3 連得到總部；分公司之間互相傳檔案（SMB）也要能通（當然只能經過總部）。不准用靜態路由。',
    given: [
      ['E-Tree（業者）', '10.0.50.0/24：HQ-RT .1（root）· BR-1 .11、BR-2 .12、BR-3 .13（leaf：彼此不通，只能和 root 通）'],
      ['總部', 'HQ-RT · 10.1.0.0/24 · 檔案伺服器 10.1.0.10（SMB）'],
      ['分公司', 'BR-1 10.11.0.0/24、BR-2 10.12.0.0/24、BR-3 10.13.0.0/24，各有一台電腦（.50）'],
      ['OSPF', 'area 0 · Router ID：HQ-RT 1.1.1.1、BR-1 11.11.11.11、BR-2 12.12.12.12、BR-3 13.13.13.13 · 規定：不能用靜態路由'],
    ],
    learn: [
      { t: '同一個網段，不一定互相聽得到', d: 'E-Tree（Metro Ethernet 的 root / leaf 服務）、Private VLAN、Frame Relay 的 hub-and-spoke、DMVPN phase 1 都是這種「部分互通」的網段：大家在同一個子網路，但 leaf 只能和 root 通。OSPF 的 broadcast 網路類型假設網段上每一台都聽得到彼此。' },
      { t: 'broadcast 的兩個問題', d: '第一，DR 是用 Hello 選出來的：選到一台 leaf，其他 leaf 收不到它的 Hello，和 DR 建不起鄰居，學不到路。第二，就算讓 root 當 DR（leaf 都 priority 0），SPF 把整個網段當成一個轉送網路 (Type-2 LSA)：往另一個 leaf 後面網段的下一站，就是那個 leaf 在網段上的位址 — 路由表有路，ARP 卻問不到，封包丟進黑洞。' },
      { t: 'point-to-multipoint', d: 'ip ospf network point-to-multipoint：不選 DR，每一個聽得到的鄰居各是一條點對點的連線；網段本身不通告，每台只通告自己介面的 /32。往另一個 leaf 的路在 SPF 裡就經過 root，下一站是 root。Hello 30 秒、Dead 120 秒（和 broadcast 的 10 / 40 不同，所以同一個網段上的每一台都要一起改）。' },
      { t: '怎麼看', d: 'show ip ospf interface 的 Network Type POINT_TO_MULTIPOINT；show ip ospf neighbor 的 State 是 FULL/  -（沒有 DR / BDR）；show ip route ospf 多了每台的 /32 主機路由，往其他分公司的下一站都是 10.0.50.1。' },
    ],
    setup() {
      const s = makeState([
        D('tower', 'srv', { name: '總部的檔案伺服器', pos: [0, -10.5], ip: '10.1.0.10', gw: '10.1.0.1', services: SMB }),
        D('isr4331', 'hq', { name: 'HQ-RT', pos: [0, -6.5] }),
        D('c9300', 'etree', { name: 'E-Tree（業者）', pos: [0, -2], locked: true }),
        ...[1, 2, 3].map((n) => D('isr4321', 'br' + n, { name: 'BR-' + n, pos: [-8 + (n - 1) * 8, 2.5] })),
        ...[1, 2, 3].map((n) => D('pc', 'pc' + n, { name: `BR-${n} 的電腦`, pos: [-8 + (n - 1) * 8, 7], ip: `10.1${n}.0.50`, gw: `10.1${n}.0.1`, services: SMB })),
      ], [['srv:eth0', 'hq:Gi0/0/1'], ['hq:Gi0/0/0', 'etree:Gi1/0/24'],
        ...[1, 2, 3].flatMap((n) => [[`br${n}:Gi0/0/0`, `etree:Gi1/0/${n}`], [`br${n}:Gi0/0/1`, `pc${n}:eth0`]])]);
      recompute(s);
      // 業者的 E-Tree：用 Private VLAN 做出 root / leaf（leaf 是 isolated，root 是 promiscuous）
      typeIn(s, 'etree', ['configure terminal', 'vtp mode transparent', 'vlan 101', 'name LEAF', 'private-vlan isolated', 'vlan 100', 'name ETREE', 'private-vlan primary', 'private-vlan association 101', 'exit',
        'interface range gi1/0/1 - 3', 'switchport mode private-vlan host', 'switchport private-vlan host-association 100 101', 'exit',
        'interface gi1/0/24', 'switchport mode private-vlan promiscuous', 'switchport private-vlan mapping 100 101', 'end', 'write memory']);
      const rt = (id, rid, wan, lan) => typeIn(s, id, ['configure terminal', 'interface Gi0/0/0', `ip address ${wan} 255.255.255.0`, 'no shutdown', 'interface Gi0/0/1', `ip address ${lan} 255.255.255.0`, 'no shutdown', 'exit',
        'router ospf 1', `router-id ${rid}`, 'network 10.0.0.0 0.255.255.255 area 0', 'passive-interface Gi0/0/1', 'end', 'write memory']);
      rt('hq', '1.1.1.1', '10.0.50.1', '10.1.0.1');
      for (const n of [1, 2, 3]) rt('br' + n, `1${n}.1${n}.1${n}.1${n}`, `10.0.50.1${n}`, `10.1${n}.0.1`);
      const st = s;
      delete st.dyn; delete st.rt; st.clock = 0;
      for (const d of Object.values(st.devices)) delete d.rt;
      return st;
    },
    objectives: [
      { type: 'tcp', from: 'pc1', to: 'srv', port: 445, label: 'BR-1 連得到總部的檔案伺服器' },
      { type: 'tcp', from: 'pc2', to: 'srv', port: 445, label: 'BR-2 連得到總部的檔案伺服器' },
      { type: 'tcp', from: 'pc3', to: 'srv', port: 445, label: 'BR-3 連得到總部的檔案伺服器' },
      {
        type: 'check', label: '分公司之間互相傳得了檔案（經過總部）：BR-1 ↔ BR-2、BR-2 ↔ BR-3',
        test(s) {
          for (const [a, b] of [['pc1', 'pc2'], ['pc2', 'pc3'], ['pc3', 'pc1']]) {
            const r = transact(s, a, { proto: 'tcp', dst: ipOf(s, b), dport: 445, quiet: true });
            if (!r.ok) return `${dev(s, a).name} 連不到 ${dev(s, b).name}：${r.reason}`;
          }
          return true;
        },
      },
      {
        type: 'check', label: '沒有用靜態路由',
        test(s) {
          const bad = ['hq', 'br1', 'br2', 'br3'].filter((id) => (dev(s, id).rt.routes || []).some((r) => r.type === 'S'));
          return bad.length ? `${bad.map((id) => dev(s, id).name).join('、')} 有靜態路由：這一關要讓 OSPF 自己算出經過總部的路` : true;
        },
      },
    ],
    hints: [
      'BR-1：show ip ospf neighbor 是空的，show ip ospf interface Gi0/0/0 的 DR 是 13.13.13.13（BR-3）：BR-1 收不到 BR-3 的 Hello（E-Tree 的 leaf 之間不通）。',
      '試試看讓 HQ-RT 當 DR（三台分公司的 Gi0/0/0：ip ospf priority 0，再 clear ip ospf process）：分公司都連得到總部了，但 BR-1 的 show ip route 10.12.0.0 下一站是 10.0.50.12 — 直接送給 BR-2，在 E-Tree 上到不了。',
      '四台路由器的 Gi0/0/0 都改成 ip ospf network point-to-multipoint（Hello / Dead 變成 30 / 120，所以要一起改）。show ip route ospf：往其他分公司的下一站都是 10.0.50.1，還多了每台的 /32。',
    ],
    solve(s) {
      for (const id of ['hq', 'br1', 'br2', 'br3']) typeIn(s, id, ['configure terminal', 'interface Gi0/0/0', 'ip ospf network point-to-multipoint', 'end', 'write memory']);
    },
    recap: [
      'OSPF 的 broadcast 網路類型假設網段上每一台都聽得到彼此：部分互通的網段（E-Tree、Private VLAN、hub-and-spoke 的 NBMA）上，DR 可能選到聽不到的那一台，下一站也可能是到不了的鄰居。',
      'point-to-multipoint 不選 DR，每個鄰居是一條點對點的連線，只通告自己的 /32：往其他 leaf 的路經過 root。Hello / Dead 是 30 / 120，同一個網段上要一起改。',
      '路由表裡有路不等於通：下一站在第二層到不到得了，要看 ARP（show ip arp、ping 下一站）。',
    ],
  },
];
