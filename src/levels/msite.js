// 第二十一章補充：VXLAN EVPN multi-site —— 兩個機房各自是一個 fabric，只由 Border Gateway 相連
import { makeDevice as D, makeState } from '../engine/model.js';
import { iosSession } from '../engine/ios.js';
import { parseIp, fmtIp } from '../engine/ip.js';
import { recompute, settle, transact } from '../engine/sim.js';
import { evpnMacs } from '../engine/evpn.js';
import { dev } from './util.js';

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
const cfg = (s, id, lines) => typeIn(s, id, ['enable', 'configure terminal', ...lines, 'end', 'copy running-config startup-config']);
const nbr = (ip, as) => [`neighbor ${ip}`, `remote-as ${as}`, 'address-family ipv4 unicast', 'exit', 'exit'];
const VIP = { ba: '10.255.100.1', bb: '10.255.200.1' };
const SITE = { ba: 100, bb: 200 };
const AS = { sa: 65000, la: 65101, ba: 65102, sb: 65200, lb: 65201, bb: 65202 };
const hB = '10.10.0.12';
const msOf = (s, id) => ((s.devices[id].rt || {}).nve || {}).ms || null;
const macOf = (s, id) => (s.devices[id].ifaces[0].rt || {}).mac;

export const LEVELS118 = [
  {
    id: 'l225', chapter: 21, title: '兩個機房，同一個網段', subtitle: 'VXLAN EVPN multi-site：Border Gateway、VIP、peer-type fabric-external、dci / fabric-tracking、multisite ingress-replication',
    tags: ['EVPN', 'VXLAN', 'multi-site', 'Border Gateway', 'NX-OS'],
    brief: '公司在新竹蓋了第二個機房（DC-B），規劃是兩個機房各自是一個 VXLAN EVPN fabric，中間只用兩台 Border Gateway 相連（multi-site），VLAN 10 的應用網段要延伸到兩邊：DC-A 的 App-A 要直接掛 DC-B 的 NFS-B。網路組把兩邊都建好了，DCI 的線也接了，BGP 都是 Established，可是 App-A 怎麼樣都 ping 不到 NFS-B。',
    given: [
      ['DC-A（站點 100）', 'Spine-A（AS 65000）· Leaf-A（AS 65101，VTEP 10.255.1.1）· BGW-A（AS 65102，PIP 10.255.1.2、VIP 10.255.100.1）'],
      ['DC-B（站點 200）', 'Spine-B（AS 65200）· Leaf-B（AS 65201，VTEP 10.255.2.1）· BGW-B（AS 65202，PIP 10.255.2.2、VIP 10.255.200.1）'],
      ['DCI', 'BGW-A Eth1/53 ↔ BGW-B Eth1/53（10.99.0.0/31）· EVPN 的鄰居建在兩台 BGW 的 loopback0 之間'],
      ['應用網段', 'VLAN 10 / L2VNI 10010（route-target 65000:10010）· App-A 10.10.0.11（Leaf-A）· NFS-B 10.10.0.12（Leaf-B）'],
      ['可以對照', 'BGW-A 與 BGW-B 是照同一份範本設定的：show running-config、show nve interface nve1 detail、show nve vni、show nve multisite dci-links'],
    ],
    learn: [
      { t: '為什麼要分站點', d: '把兩個機房的 Leaf 全部接成一個大 fabric 也通，但任何一個廣播、任何一次路由的震盪，都會傳到每一個機房：故障沒有邊界。multi-site 讓每個機房各自是一個 fabric（自己的 underlay、自己的 BGP），站點之間只有 Border Gateway (BGW) 相連，一個機房出事不會拖垮另一個。' },
      { t: 'Border Gateway 做什麼', d: 'BGW 把自己站點學到的 EVPN 路由轉給其他站點時，下一站改成自己的 VIP（interface nve1 → multisite border-gateway interface loopback100）；把其他站點學到的轉進自己的 fabric 時，也改成自己的 VIP。所以 Leaf 只要到得了自己站點的 BGW：其他站點的 VTEP 它根本看不到，封包一律先送到自己的 BGW。' },
      { t: '廣播怎麼跨站點', d: 'BUM（廣播、不明單點、多點）先在自己的站點裡複製到 BGW，BGW 只複製一份給其他站點的 BGW，再由對方在它的站點裡複製。要延伸到其他站點的 VNI，BGW 的 member vni 底下要 multisite ingress-replication（show nve vni 的 Flags 是 MS-IR），兩邊的 BGW 都要。' },
      { t: 'tracking 與 peer-type', d: '往自己 fabric 的介面標 evpn multisite fabric-tracking，往其他站點的（DCI）標 dci-tracking：BGW 用它們判斷自己是不是被隔離了 —— 沒有任何 dci-tracking 的介面，它就當成和其他站點斷了，不轉送跨站點的路由（show nve interface nve1 detail 的 Multisite bgw-if oper down reason）。往其他站點 BGW 的 BGP 鄰居要 peer-type fabric-external。' },
    ],
    setup() {
      const srv = (id, name, ip, pos) => D('rack1u', id, { name, host: id, pos, ip, gw: '' });
      const s = makeState([
        D('n9332', 'sa', { name: 'Spine-A', pos: [-9, -9] }), D('n93180', 'la', { name: 'Leaf-A', pos: [-13, -2] }), D('n93180', 'ba', { name: 'BGW-A', pos: [-4, -2] }),
        D('n9332', 'sb', { name: 'Spine-B', pos: [9, -9] }), D('n93180', 'lb', { name: 'Leaf-B', pos: [13, -2] }), D('n93180', 'bb', { name: 'BGW-B', pos: [4, -2] }),
        srv('ha', 'App-A', '10.10.0.11', [-13, 5]), srv('hb', 'NFS-B', hB, [13, 5]),
      ], [
        ['sa:Eth1/1', 'la:Eth1/49'], ['sa:Eth1/2', 'ba:Eth1/49'], ['sb:Eth1/1', 'lb:Eth1/49'], ['sb:Eth1/2', 'bb:Eth1/49'],
        ['ba:Eth1/53', 'bb:Eth1/53'], ['la:Eth1/1', 'ha:eth0'], ['lb:Eth1/1', 'hb:eth0'],
      ]);
      recompute(s);
      const up = (port, ip) => [`interface ${port}`, 'no switchport', 'mtu 9216', `ip address ${ip}`, 'no shutdown', 'exit'];
      const ov = (ip, as, o = {}) => [`neighbor ${ip}`, `remote-as ${as}`, 'update-source loopback0', 'ebgp-multihop 5', ...(o.ext ? ['peer-type fabric-external'] : []), 'address-family l2vpn evpn', 'send-community extended', ...(o.spine ? ['route-map NH-UNCHANGED out'] : []), 'exit', 'exit'];
      const vtep = (n) => ['vlan 10', 'name APP', 'vn-segment 10010', 'exit',
        'interface nve1', 'no shutdown', 'host-reachability protocol bgp', 'source-interface loopback0', 'member vni 10010', 'ingress-replication protocol bgp', 'exit', 'exit',
        'evpn', 'vni 10010 l2', 'rd auto', 'route-target import 65000:10010', 'route-target export 65000:10010', 'exit', 'exit'];
      const feats = ['nv overlay evpn', 'feature bgp', 'feature vn-segment-vlan-based', 'feature nv overlay'];
      for (const [x, k] of [['a', 1], ['b', 2]]) {
        const sp = `10.255.${k}.254`, net = `10.${k}.0`, AS_S = AS['s' + x], AS_L = AS['l' + x], AS_B = AS['b' + x], AS_R = AS[x === 'a' ? 'bb' : 'ba'];
        // Spine：underlay 與 overlay 的鄰居
        cfg(s, 's' + x, ['nv overlay evpn', 'feature bgp', ...up('Ethernet1/1', `${net}.0/31`), ...up('Ethernet1/2', `${net}.2/31`), 'interface loopback0', `ip address ${sp}/32`, 'exit',
          'route-map NH-UNCHANGED permit 10', 'set ip next-hop unchanged', 'exit',
          `router bgp ${AS_S}`, `router-id ${sp}`, 'address-family ipv4 unicast', `network ${sp}/32`, 'exit', 'address-family l2vpn evpn', 'retain route-target all', 'exit',
          ...nbr(`${net}.1`, AS_L), ...nbr(`${net}.3`, AS_B), ...ov(`10.255.${k}.1`, AS_L, { spine: true }), ...ov(`10.255.${k}.2`, AS_B, { spine: true })]);
        // Leaf
        cfg(s, 'l' + x, [...feats, 'interface ethernet 1/1', 'switchport access vlan 10', 'spanning-tree port type edge', 'exit', 'interface loopback0', `ip address 10.255.${k}.1/32`, 'exit', ...up('Ethernet1/49', `${net}.1/31`),
          `router bgp ${AS_L}`, `router-id 10.255.${k}.1`, 'address-family ipv4 unicast', `network 10.255.${k}.1/32`, 'exit', ...nbr(`${net}.0`, AS_S), ...ov(sp, AS_S), 'exit', ...vtep()]);
        // Border Gateway：VIP、tracking、跨站點的鄰居。BGW-A 的 DCI 介面少了 dci-tracking；BGW-B 的 VNI 少了 multisite ingress-replication
        const bg = 'b' + x;
        cfg(s, bg, [...feats, `evpn multisite border-gateway ${SITE[bg]}`, 'exit',
          'interface loopback0', `ip address 10.255.${k}.2/32`, 'exit', 'interface loopback100', `ip address ${VIP[bg]}/32`, 'exit',
          ...up('Ethernet1/49', `${net}.3/31`), 'interface ethernet 1/49', 'evpn multisite fabric-tracking', 'exit',
          ...up('Ethernet1/53', `10.99.0.${k - 1}/31`), ...(x === 'b' ? ['interface ethernet 1/53', 'evpn multisite dci-tracking', 'exit'] : []),
          `router bgp ${AS_B}`, `router-id 10.255.${k}.2`, 'address-family ipv4 unicast', `network 10.255.${k}.2/32`, `network ${VIP[bg]}/32`, 'exit',
          ...nbr(`${net}.2`, AS_S), ...nbr(`10.99.0.${2 - k}`, AS_R), ...ov(sp, AS_S), ...ov(`10.255.${3 - k}.2`, AS_R, { ext: true }), 'exit',
          ...vtep(), 'interface nve1', 'multisite border-gateway interface loopback100', ...(x === 'a' ? ['member vni 10010', 'multisite ingress-replication', 'exit'] : []), 'exit']);
      }
      settle(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'outer', label: '修好之後，Leaf-A 把 App-A 送給 NFS-B 的訊框包進 VXLAN，外層的目的位址是哪一個？',
        tip: '想想 BGW-A 把 DC-B 的路由轉進 DC-A 的時候，把下一站改成了什麼。修好之後可以在 Leaf-A 看 show bgp l2vpn evpn 或 show l2route evpn mac all，也可以看 ping 的封包追蹤。',
        options: [
          { v: 'vip', t: 'BGW-A 的 VIP（10.255.100.1）' },
          { v: 'leafb', t: 'Leaf-B 的 VTEP 位址（10.255.2.1）', why: 'multi-site 下 Leaf-A 看不到其他站點的 VTEP：BGW-A 把 DC-B 的路由轉進來時，下一站已經換成自己的 VIP。' },
          { v: 'bgwb', t: 'BGW-B 的 VIP（10.255.200.1）', why: '那是 BGW-A 往 BGW-B 那一段（跨 DCI）的外層目的位址；Leaf-A 只送到自己站點的 BGW。' },
          { v: 'spine', t: 'Spine-A 的位址', why: 'Spine 不是 VTEP，只轉送外層的 IP 封包，不拆 VXLAN。' },
        ],
        answer: 'vip',
        explain: '每一段 VXLAN 只到下一台 BGW：Leaf-A → BGW-A 的 VIP，BGW-A 拆開、再包一次送到 BGW-B 的 VIP，BGW-B 再送到 Leaf-B。所以每個站點的 Leaf 只要知道自己的 BGW。',
      },
      { type: 'ping', from: 'ha', ip: hB, label: 'App-A（DC-A）ping 得到 NFS-B（DC-B，同一個網段 10.10.0.0/24）' },
      {
        type: 'check', label: '兩台 Border Gateway 的 multi-site 都起來了（show nve interface nve1 detail 的 bgw-if 是 oper Up）',
        test(s) { for (const id of ['ba', 'bb']) { const ms = msOf(s, id); if (!ms || !ms.up) return `${dev(s, id).name} 的 multi-site 沒有起來：${ms ? ms.why : '還沒有 nve1'}`; } return true; },
      },
      {
        type: 'check', label: 'VNI 10010 在兩台 BGW 上都延伸到其他站點（show nve vni 的 Flags 有 MS-IR）',
        test(s) { for (const id of ['ba', 'bb']) { const m = ((dev(s, id).nve || {}).members || []).find((x) => +x.vni === 10010); if (!m || !m.msIr) return `${dev(s, id).name} 的 VNI 10010 沒有 multisite ingress-replication：它的廣播不會跨站點`; } return true; },
      },
      {
        type: 'check', label: 'Leaf-A 從 BGP 學到 NFS-B 的 MAC，下一站是 BGW-A 的 VIP；Leaf-A 看不到 DC-B 的任何 VTEP',
        test(s) {
          const mac = macOf(s, 'hb'), e = evpnMacs(s, dev(s, 'la')).find((x) => x.mac === mac);
          if (!e) return 'Leaf-A 還沒有從 BGP 學到 NFS-B 的 MAC（先讓 App-A 與 NFS-B 互相 ping 一次）';
          if (fmtIp(e.nh) !== VIP.ba) return `Leaf-A 學到 NFS-B 的 MAC 在 ${fmtIp(e.nh)} 後面：應該是 BGW-A 的 VIP ${VIP.ba}`;
          const peers = ((dev(s, 'la').rt.nve || {}).vnis || []).flatMap((v) => v.peers.map((p) => fmtIp(p.ip)));
          const far = peers.find((ip) => /^10\.255\.2\.|^10\.255\.200\./.test(ip));
          return !far || `Leaf-A 的 nve 對端有 DC-B 的 ${far}：其他站點的 VTEP 應該藏在 BGW 後面`;
        },
      },
    ],
    hints: [
      'BGW-A：show nve interface nve1 detail，最後一行 Multisite bgw-if oper down reason 說沒有 dci-tracking。和 BGW-B 比一比 show nve multisite dci-links：BGW-A 的 Eth1/53 沒有標。configure terminal → interface ethernet 1/53 → evpn multisite dci-tracking。',
      '路由通了（Leaf-A 的 show nve peers 有 BGW-A 的 VIP），ping 還是不通：ARP 是廣播。比較兩台 BGW 的 show nve vni：BGW-B 的 10010 沒有 MS-IR，它不會把 DC-A 送來的廣播送進 DC-B。',
      'BGW-B：configure terminal → interface nve1 → member vni 10010 → multisite ingress-replication。',
    ],
    solve(s) {
      s.answers = { outer: 'vip' };
      cfg(s, 'ba', ['interface ethernet 1/53', 'evpn multisite dci-tracking', 'exit']);
      cfg(s, 'bb', ['interface nve1', 'member vni 10010', 'multisite ingress-replication', 'exit', 'exit']);
      recompute(s); settle(s);
      transact(s, 'ha', { proto: 'icmp', dst: parseIp(hB), quiet: true });
      transact(s, 'hb', { proto: 'icmp', dst: parseIp('10.10.0.11'), quiet: true });
    },
    recap: [
      'multi-site：每個站點是獨立的 fabric，站點之間只有 Border Gateway。BGW 跨站點轉送 EVPN 路由時，下一站一律換成自己的 VIP，所以 Leaf 只需要到得了自己的 BGW。',
      'BGW 要知道哪邊是 fabric、哪邊是 DCI（fabric-tracking、dci-tracking），往對面 BGW 的鄰居是 peer-type fabric-external；要延伸的 VNI 兩邊都要 multisite ingress-replication。',
    ],
  },
];
