// 第二十一章補充：不用 peer-link 的雙歸 —— EVPN 的 ESI 多重歸屬（ethernet-segment、system-mac、DF 與 split horizon）
import { makeDevice as D, makeState } from '../engine/model.js';
import { iosSession } from '../engine/ios.js';
import { settle } from '../engine/sim.js';
import { dev, WEB } from './util.js';

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
const cfg = (s, id, lines) => typeIn(s, id, ['enable', 'configure terminal', ...lines, 'end', 'copy running-config startup-config']);
const nbr = (ip, as) => [`neighbor ${ip}`, `remote-as ${as}`, 'address-family ipv4 unicast', 'exit', 'exit'];
const ov = (ip, as, spine) => [`neighbor ${ip}`, `remote-as ${as}`, 'update-source loopback0', 'ebgp-multihop 3', 'address-family l2vpn evpn', 'send-community extended', ...(spine ? ['route-map NH-UNCHANGED out'] : []), 'exit', 'exit'];
const ES = ['evpn esi multihoming', 'interface port-channel 10', 'ethernet-segment 2011', 'system-mac 0000.0000.2011', 'exit', 'exit'];

export const LEVELS114 = [
  {
    id: 'l221', chapter: 21, title: '拿掉 peer-link 之後，伺服器只剩一條線', subtitle: 'EVPN 的 ESI 多重歸屬：ethernet-segment、system-mac、DF 與 split horizon', tags: ['EVPN', 'ESI', 'LACP', 'VXLAN', 'Nexus'],
    brief: '新的 fabric 規範不再用 vPC：Leaf 之間不拉 peer-link，所有的雙歸都改用 EVPN 的 ESI 多重歸屬。機櫃交換器 ACC 用兩條線分別接 Leaf-1 與 Leaf-2，綁成一個 Port-channel；兩台 Leaf 上也都建好了 Port-channel 10。結果 ACC 的 Port-channel 只綁得起一條：接 Leaf-2 的那條是 suspended，平常一個封包都不走，頻寬少一半，Leaf-1 重開時還要等另一條重新協商。',
    given: [
      ['fabric', 'Spine（AS 65000）· Leaf-1 / 2 / 3（AS 65101 / 65102 / 65103）· overlay：loopback 之間的 eBGP，address-family l2vpn evpn · VLAN 10 ↔ VNI 10010（route-target 65000:10010）'],
      ['ACC（Catalyst 2960）', 'Gi0/11 → Leaf-1 Eth1/2、Gi0/12 → Leaf-2 Eth1/2，channel-group 1 mode active（Trunk）· 伺服器 10.10.0.21 接在 Gi0/1（VLAN 10）'],
      ['Leaf-1 / Leaf-2', 'Eth1/2 都在 channel-group 10 mode active、Port-channel 10 是 Trunk · 兩台之間沒有任何線'],
      ['用戶', 'Leaf-3 底下的 Client 10.10.0.31（同一個 VLAN，經過 VXLAN）'],
      ['ES 的規範', 'ES 編號 2011、system-mac 0000.0000.2011'],
    ],
    learn: [
      { t: '為什麼只綁得起一條', d: 'LACP 只把「對端是同一台」的線綁在一起：對端的身分是 LACP 封包裡的 system ID。Leaf-1 和 Leaf-2 各報自己的，ACC 看到同一個 Port-channel 的成員接到兩個不同的對端，只留先協商好的那一個，另一條是 suspended。vPC 的做法是兩台用 peer-link 同步、報出同一個身分；ESI 的做法是兩台都設同一個 ethernet-segment 與 system-mac。' },
      { t: 'ESI 多重歸屬', d: 'evpn esi multihoming（全域），interface port-channel 10 → ethernet-segment 2011 → system-mac 0000.0000.2011，兩台一模一樣。兩台不需要任何直接的線：它們用 EVPN 的路由（Type-4 宣告「我在這個 ES 上」、Type-1 宣告「這個 ES 可以到」）互相知道，遠端的 VTEP 也知道這台伺服器從兩台都到得了（aliasing），一台壞了馬上改走另一台（mass withdrawal）。' },
      { t: 'DF 與 split horizon', d: '兩台都接著同一個 ES，從 VXLAN 收到的廣播如果兩台都送下去，ACC 會收到兩份（還可能形成迴圈）。所以同一個 ES 的成員要選出一台 DF（designated forwarder），只有它把廣播送進 ES；從同一個 ES 的另一台收到的廣播也不再送回 ES（split horizon）。show nve ethernet-segment 看得到誰是 DF。' },
      { t: '和 vPC 比', d: 'vPC 要 peer-link、peer-keepalive、兩台設定一致性檢查，而且只能兩台；ESI 不需要 peer-link，最多可以四台，靠的是 EVPN 的控制平面。代價是一定要有 EVPN，而且有些平台只支援其中一種。' },
    ],
    setup() {
      const s = makeState([
        D('n9332', 's1', { name: 'Spine', pos: [0, -9] }),
        D('n93180', 'l1', { name: 'Leaf-1', pos: [-9, -3] }), D('n93180', 'l2', { name: 'Leaf-2', pos: [0, -3] }), D('n93180', 'l3', { name: 'Leaf-3', pos: [9, -3] }),
        D('c2960', 'acc', { name: 'ACC', pos: [-4.5, 2] }),
        D('tower', 'srv', { name: '伺服器', pos: [-4.5, 6.5], ip: '10.10.0.21', services: WEB }),
        D('rack1u', 'cli', { name: 'Client', host: 'cli', pos: [9, 4], ip: '10.10.0.31' }),
      ], [
        ...[1, 2, 3].map((n) => [`s1:Eth1/${n}`, `l${n}:Eth1/49`]),
        ['acc:Gi0/11', 'l1:Eth1/2'], ['acc:Gi0/12', 'l2:Eth1/2'], ['srv:eth0', 'acc:Gi0/1'], ['cli:eth0', 'l3:Eth1/1'],
      ]);
      const up = (port, ip) => [`interface ${port}`, 'no switchport', 'mtu 9216', `ip address ${ip}`, 'no shutdown', 'exit'];
      for (const n of [1, 2, 3]) {
        cfg(s, 'l' + n, ['nv overlay evpn', 'feature bgp', 'feature lacp', 'feature vn-segment-vlan-based', 'feature nv overlay',
          'vlan 10', 'name WEB', 'vn-segment 10010', 'exit',
          ...(n === 3 ? ['interface ethernet 1/1', 'switchport access vlan 10', 'spanning-tree port type edge', 'exit']
            : ['interface ethernet 1/2', 'switchport mode trunk', 'switchport trunk allowed vlan 10', 'channel-group 10 mode active', 'exit', 'interface port-channel 10', 'switchport mode trunk', 'exit']),
          'interface loopback0', `ip address 10.255.1.${n}/32`, 'exit',
          ...up('Ethernet1/49', `10.0.1.${n * 2 - 1}/31`),
          `router bgp ${65100 + n}`, `router-id 10.255.1.${n}`, 'address-family ipv4 unicast', `network 10.255.1.${n}/32`, 'maximum-paths 4', 'exit',
          ...nbr(`10.0.1.${n * 2 - 2}`, 65000), ...ov('10.255.0.1', 65000), 'exit',
          'interface nve1', 'no shutdown', 'host-reachability protocol bgp', 'source-interface loopback0', 'member vni 10010', 'ingress-replication protocol bgp', 'exit', 'exit',
          'evpn', 'vni 10010 l2', 'rd auto', 'route-target import 65000:10010', 'route-target export 65000:10010', 'exit', 'exit']);
      }
      cfg(s, 's1', ['nv overlay evpn', 'feature bgp', ...[1, 2, 3].flatMap((n) => up(`Ethernet1/${n}`, `10.0.1.${n * 2 - 2}/31`)),
        'interface loopback0', 'ip address 10.255.0.1/32', 'exit',
        'route-map NH-UNCHANGED permit 10', 'set ip next-hop unchanged', 'exit',
        'router bgp 65000', 'router-id 10.255.0.1', 'address-family ipv4 unicast', 'network 10.255.0.1/32', 'exit', 'address-family l2vpn evpn', 'retain route-target all', 'exit',
        ...[1, 2, 3].flatMap((n) => [...nbr(`10.0.1.${n * 2 - 1}`, 65100 + n), ...ov(`10.255.1.${n}`, 65100 + n, true)])]);
      typeIn(s, 'acc', ['enable', 'configure terminal', 'vlan 10', 'name WEB', 'exit', 'interface range Gi0/11 - 12', 'switchport mode trunk', 'channel-group 1 mode active', 'exit', 'interface Gi0/1', 'switchport access vlan 10', 'end']);
      for (const id of ['l1', 'l2', 'l3', 'acc']) s.devices[id].sw.stp.portfastDefault = true;
      settle(s);
      return s;
    },
    objectives: [
      { type: 'tcp', from: 'cli', to: 'srv', port: 443, label: 'Client 連得到伺服器（經過 VXLAN）' },
      {
        type: 'check', label: 'ACC 的兩條上行都綁進 Port-channel（P）',
        test(s) {
          const d = dev(s, 'acc'), bad = ['Gi0/11', 'Gi0/12'].filter((p) => !d.rt.lag[p] || d.rt.lag[p].state !== 'bundled');
          return !bad.length || `ACC 的 ${bad.join('、')} 沒有綁進 Port-channel：${(d.rt.lag[bad[0]] || {}).why || '沒有連線'}`;
        },
      },
      { type: 'failover', down: ['l1'], label: 'Leaf-1 重開：Client 照樣連得到伺服器', test: { type: 'tcp', from: 'cli', to: 'srv', port: 443 } },
      { type: 'failover', down: ['l2'], label: 'Leaf-2 重開：Client 照樣連得到伺服器', test: { type: 'tcp', from: 'cli', to: 'srv', port: 443 } },
      {
        type: 'check', label: '不用 vPC：兩台 Leaf 之間沒有 peer-link，用的是 ESI',
        test(s) {
          for (const id of ['l1', 'l2']) {
            const d = dev(s, id);
            if ((d.features || {}).vpc || d.vpc) return `${d.name} 設了 vPC：新的規範不用 vPC（也沒有 peer-link 可以用）`;
            if (!d.esiMh) return `${d.name} 沒有 evpn esi multihoming`;
            const pc = d.sw.ports['Eth1/2'];
            if (!pc.es || pc.es.id !== 2011 || pc.es.mac !== '0000.0000.2011') return `${d.name} 的 Port-channel 10 不是 ethernet-segment 2011 / system-mac 0000.0000.2011`;
          }
          return true;
        },
      },
    ],
    hints: [
      'ACC：show etherchannel summary —— Gi0/11 是 (P)，Gi0/12 是 (s) suspended，原因是兩條線的對端（LACP 的 system ID）不一樣。',
      '兩台 Leaf 都要：evpn esi multihoming；interface port-channel 10 → ethernet-segment 2011 → system-mac 0000.0000.2011。',
      '設好之後：show nve ethernet-segment 看兩台都是 Active VTEP，其中一台是 DF；ACC 的兩條都是 P。',
    ],
    solve(s) {
      for (const id of ['l1', 'l2']) cfg(s, id, ES);
      settle(s);
    },
    recap: [
      'LACP 只綁「對端是同一台」的線。兩台 Leaf 要讓下面以為是同一台：vPC（peer-link 同步）或 ESI（同一個 ethernet-segment 與 system-mac，靠 EVPN）。',
      'ESI 的成員選出一台 DF 把 VXLAN 來的廣播送進 ES；從同一個 ES 的另一台收到的不再送回去（split horizon）。',
    ],
  },
];
