// 第二十一章補充：Nexus Dashboard 的 Insights —— 交換器用 streaming telemetry 把資料推過去，Insights 才看得到異常
import { makeDevice as D, makeState } from '../engine/model.js';
import { iosSession } from '../engine/ios.js';
import { parseIp } from '../engine/ip.js';
import { recompute, settle, transact } from '../engine/sim.js';
import { ndSwitches, ndAnomalies } from '../engine/nd.js';
import { telSessions } from '../engine/nxtel.js';
import { dev } from './util.js';

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
const cfg = (s, id, lines) => typeIn(s, id, ['enable', 'configure terminal', ...lines, 'end', 'copy running-config startup-config']);
const nbr = (ip, as) => [`neighbor ${ip}`, `remote-as ${as}`, 'address-family ipv4 unicast', 'exit', 'exit'];
const ND_IP = '10.99.0.50';
const MG = { s1: '10.99.0.11', s2: '10.99.0.12', l1: '10.99.0.21', l2: '10.99.0.22' };
/** 一台交換器送遙測資料給 ND 的設定；vrf 是 false 的話少了 destination-profile（照 default 送） */
const telCfg = (vrf) => ['feature telemetry', 'telemetry', ...(vrf ? ['destination-profile', 'use-vrf management', 'exit'] : []),
  'destination-group 1', `ip address ${ND_IP} port 57500 protocol gRPC encoding GPB`, 'exit',
  'sensor-group 1', 'data-source DME', 'path sys/intf depth unbounded', 'path sys/bgp depth unbounded', 'path sys/eps depth unbounded', 'exit',
  'subscription 1', 'dst-grp 1', 'snsr-grp 1 sample-interval 30000', 'exit', 'exit'];
const ndOf = (s) => dev(s, 'nd');
/** 主機送得出的最大封包：ping -M do -s 1472（加上 IP 與 ICMP 的標頭是 1500） */
const big = (s) => transact(s, 'h1', { proto: 'icmp', dst: parseIp('10.10.0.12'), size: 1500, df: true, quiet: true });

export const LEVELS117 = [
  {
    id: 'l224', chapter: 21, title: 'Nexus Dashboard 說一切正常', subtitle: 'Nexus Dashboard Insights：streaming telemetry（destination / sensor / subscription、use-vrf management）、異常清單、VXLAN 的 MTU',
    tags: ['Nexus Dashboard', '遙測', 'MTU', 'VXLAN', 'NX-OS'],
    brief: `機房剛裝好 Nexus Dashboard（${ND_IP}，接在帶外管理網路），開了 Insights。儀表板上一片綠色，可是應用組抱怨：Leaf-1 的 App-1 對 Leaf-2 的 NFS-1 寫檔會卡住，ping 卻都正常。仔細一看，Insights 的交換器清單裡 Leaf-2 一直「沒有資料」。請讓四台交換器都把遙測資料送給 Nexus Dashboard，再照 Insights 的異常把問題修好。`,
    given: [
      ['Nexus Dashboard', `${ND_IP}（mgmt0，帶外管理網路 10.99.0.0/24）· 點它打開「Nexus Dashboard」分頁 · 收遙測資料的埠是 TCP 57500（gRPC、GPB）`],
      ['交換器', `Spine-1 ${MG.s1}、Spine-2 ${MG.s2}、Leaf-1 ${MG.l1}、Leaf-2 ${MG.l2}（mgmt0，vrf management）· VXLAN EVPN fabric，underlay 是 eBGP`],
      ['主機', 'App-1 10.10.0.11（Leaf-1）· NFS-1 10.10.0.12（Leaf-2）· 同一個 VLAN 10 / L2VNI 10010，主機的 MTU 1500'],
      ['可以對照', 'Spine-1、Spine-2、Leaf-1 的遙測是照範本設好的（show running-config telemetry、show telemetry transport）'],
      ['規範', '遙測資料走帶外管理網路，不要把管理網路接進正式的 fabric；不可以把主機的 MTU 調小來「解決」'],
    ],
    learn: [
      { t: 'Nexus Dashboard 與 Insights', d: 'Nexus Dashboard 是資料中心的維運平台，上面跑幾個服務：Insights（分析與異常）、Fabric Controller（NDFC，設定與部署）、Orchestrator（NDO，多個站點）。Insights 不是定期去問交換器，而是收交換器主動推過來的資料（streaming telemetry），和基準比較，找出異常，附上影響與建議的處理。' },
      { t: 'telemetry 的三塊設定', d: 'feature telemetry → telemetry 底下：destination-group（送給誰：IP、埠、protocol gRPC、encoding GPB）、sensor-group（送什麼：DME 的路徑，例如 sys/intf、sys/bgp）、subscription（把兩者綁在一起，sample-interval 是毫秒）。show telemetry transport 看每一條連線是 Connected 還是 Transient Failure。' },
      { t: '從哪個 VRF 送', d: 'NX-OS 自己產生的管理流量（Syslog、NTP、telemetry）預設查 default 的路由表。收集器只接在帶外管理網路（mgmt0 在 vrf management）的時候，telemetry 要指定 destination-profile → use-vrf management，不然從 default 根本沒有路。' },
      { t: '只看得到有送資料的', d: 'Insights 的異常全部來自收到的資料：沒有送資料的交換器，它的問題就不會出現在清單上，儀表板看起來反而很乾淨。一條線兩端的比較（MTU、速率）要兩端都有資料才比得出來。所以第一件事是確認每一台都在送。' },
      { t: 'VXLAN 與 MTU', d: 'VXLAN 在原本的封包外面多包 50 位元組。主機送 1500 的封包，underlay 上就是 1550：underlay 每一段都要放得下（通常整個 fabric 設 9216）。有一段太小，小的 ping 正常、大的封包被默默丟掉 —— 傳檔卡住，就是這種症狀。' },
    ],
    setup() {
      const srv = (id, name, ip, pos) => D('rack1u', id, { name, host: id, pos, ip, gw: '' });
      const s = makeState([
        D('n9332', 's1', { name: 'Spine-1', pos: [-5, -9] }), D('n9332', 's2', { name: 'Spine-2', pos: [5, -9] }),
        D('n93180', 'l1', { name: 'Leaf-1', pos: [-8, -2] }), D('n93180', 'l2', { name: 'Leaf-2', pos: [8, -2] }),
        srv('h1', 'App-1', '10.10.0.11', [-8, 5]), srv('h2', 'NFS-1', '10.10.0.12', [8, 5]),
        D('sw8', 'oob', { name: 'SW-OOB', pos: [0, 2] }),
        D('ndnode', 'nd', { name: 'Nexus Dashboard', host: 'nd', pos: [0, 7], ip: ND_IP, gw: '', init(d) { d.ndash = { site: 'DC-TPE', switches: Object.entries(MG).map(([id, ip]) => ({ id, ip })) }; } }),
      ], [
        ['s1:Eth1/1', 'l1:Eth1/49'], ['s1:Eth1/2', 'l2:Eth1/49'], ['s2:Eth1/1', 'l1:Eth1/50'], ['s2:Eth1/2', 'l2:Eth1/50'],
        ['l1:Eth1/1', 'h1:eth0'], ['l2:Eth1/1', 'h2:eth0'],
        ['s1:mgmt0', 'oob:1'], ['s2:mgmt0', 'oob:2'], ['l1:mgmt0', 'oob:3'], ['l2:mgmt0', 'oob:4'], ['nd:mgmt0', 'oob:5'],
      ]);
      recompute(s);
      const mgmt = (id) => ['interface mgmt0', 'vrf member management', `ip address ${MG[id]}/24`, 'exit'];
      const up = (port, ip, mtu = 9216) => [`interface ${port}`, 'no switchport', ...(mtu !== 1500 ? [`mtu ${mtu}`] : []), `ip address ${ip}`, 'no shutdown', 'exit'];
      const ov = (ip, as, spine) => [`neighbor ${ip}`, `remote-as ${as}`, 'update-source loopback0', 'ebgp-multihop 3', 'address-family l2vpn evpn', 'send-community extended', ...(spine ? ['route-map NH-UNCHANGED out'] : []), 'exit', 'exit'];
      for (const n of [1, 2]) {
        // Leaf-2 是後來補上的：上行沒有設 mtu 9216（還是 1500），遙測少了 destination-profile
        const mtu = n === 2 ? 1500 : 9216;
        cfg(s, 'l' + n, ['nv overlay evpn', 'feature bgp', 'feature interface-vlan', 'feature vn-segment-vlan-based', 'feature nv overlay',
          ...mgmt('l' + n), 'vlan 10', 'name APP', 'vn-segment 10010', 'exit',
          'interface ethernet 1/1', 'switchport access vlan 10', 'spanning-tree port type edge', 'exit',
          'interface loopback0', `ip address 10.255.1.${n}/32`, 'exit',
          ...up('Ethernet1/49', `10.0.1.${n * 2 - 1}/31`, mtu), ...up('Ethernet1/50', `10.0.2.${n * 2 - 1}/31`, mtu),
          `router bgp ${65100 + n}`, `router-id 10.255.1.${n}`, 'address-family ipv4 unicast', `network 10.255.1.${n}/32`, 'maximum-paths 4', 'exit',
          ...nbr(`10.0.1.${n * 2 - 2}`, 65000), ...nbr(`10.0.2.${n * 2 - 2}`, 65000), ...ov('10.255.0.1', 65000), ...ov('10.255.0.2', 65000), 'exit',
          'interface nve1', 'no shutdown', 'host-reachability protocol bgp', 'source-interface loopback0', 'member vni 10010', 'ingress-replication protocol bgp', 'exit', 'exit',
          'evpn', 'vni 10010 l2', 'rd auto', 'route-target import 65000:10010', 'route-target export 65000:10010', 'exit', 'exit',
          ...telCfg(n === 1)]);
      }
      for (const k of [1, 2]) {
        cfg(s, 's' + k, ['nv overlay evpn', 'feature bgp', ...mgmt('s' + k), ...[1, 2].flatMap((n) => up(`Ethernet1/${n}`, `10.0.${k}.${n * 2 - 2}/31`)),
          'interface loopback0', `ip address 10.255.0.${k}/32`, 'exit',
          'route-map NH-UNCHANGED permit 10', 'set ip next-hop unchanged', 'exit',
          'router bgp 65000', `router-id 10.255.0.${k}`, 'address-family ipv4 unicast', `network 10.255.0.${k}/32`, 'exit', 'address-family l2vpn evpn', 'retain route-target all', 'exit',
          ...[1, 2].flatMap((n) => [...nbr(`10.0.${k}.${n * 2 - 1}`, 65100 + n), ...ov(`10.255.1.${n}`, 65100 + n, true)]), 'exit',
          ...telCfg(true)]);
      }
      for (const id of ['s1', 's2', 'l1', 'l2']) s.devices[id].mgmt.sshKey = { bits: 2048 };
      settle(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'vrf', label: 'Leaf-2 的遙測為什麼送不到 Nexus Dashboard？（Leaf-2 的 show telemetry transport 是 Transient Failure）',
        tip: '對照 Leaf-1 與 Leaf-2 的 show running-config telemetry；再想想 Nexus Dashboard 接在哪一張網路、Leaf-2 的哪一個路由表有往那裡的路（show ip route、show ip route vrf management）。',
        options: [
          { v: 'vrf', t: 'Leaf-2 照 default 這個路由表送，而 Nexus Dashboard 只接在帶外管理網路（mgmt0 在 vrf management）' },
          { v: 'license', t: 'Nexus Dashboard 的授權只夠三台交換器', why: 'ND 的交換器清單裡有 Leaf-2，而且連得到它的 mgmt0（SSH）；問題在 Leaf-2 送資料的那一端。' },
          { v: 'acl', t: 'Spine 的 ACL 擋掉了 gRPC（TCP 57500）', why: '遙測資料不經過 Spine：ND 接在帶外管理網路，四台交換器的 mgmt0 都直接接在 SW-OOB 上。' },
          { v: 'interval', t: 'sample-interval 30000 太長，ND 等不到資料', why: '30000 毫秒是 30 秒，另外三台也是這個值，而且都是 Connected；Transient Failure 是連線本身失敗。' },
        ],
        answer: 'vrf',
        explain: 'NX-OS 自己送出的管理流量預設查 default 的路由表。Leaf-2 少了 destination-profile → use-vrf management，default 裡沒有往 10.99.0.0/24 的路，連線一直失敗。另外三台都有這一行。',
      },
      {
        type: 'check', label: '四台交換器都把遙測資料送到 Nexus Dashboard（show telemetry transport 是 Connected，走帶外管理網路）',
        test(s) {
          for (const x of ndSwitches(s, ndOf(s))) {
            if (!x.tel) return `${x.name} 沒有送遙測資料給 Nexus Dashboard：${x.telWhy}`;
            const e = telSessions(s, dev(s, x.dev)).find((y) => y.status === 'Connected' && y.to === 'nd');
            if (e && e.vrf !== 'management') return `${x.name} 的遙測走的是 VRF ${e.vrf}：要走帶外管理網路（use-vrf management）`;
          }
          return true;
        },
      },
      {
        type: 'check', label: 'Nexus Dashboard Insights 沒有 Critical / Major 的異常',
        test(s) {
          const sw = ndSwitches(s, ndOf(s)), dark = sw.filter((x) => !x.tel);
          if (dark.length) return `還有 ${dark.map((x) => x.name).join('、')} 沒有送資料：Insights 看不到它的問題，清單乾淨不代表沒事`;
          const a = ndAnomalies(s, ndOf(s)).filter((x) => x.sev === 'critical' || x.sev === 'major');
          return !a.length || `還有 ${a.length} 筆：${a[0].title} —— ${a[0].detail}`;
        },
      },
      {
        type: 'check', label: 'App-1 送給 NFS-1 的大封包（1500 位元組、不能分段）過得去',
        test(s) { const r = big(s); return r.ok || `ping -M do -s 1472 10.10.0.12 不通：${r.reason}`; },
      },
      {
        type: 'check', label: '沒有把主機的 MTU 調小，fabric 的 underlay 每一段都是 9216',
        test(s) {
          for (const id of ['h1', 'h2']) { const i = dev(s, id).ifaces[0]; if (+i.mtu && +i.mtu < 1500) return `${dev(s, id).name} 的 MTU 被調小成 ${i.mtu}：這是把問題藏起來，不是修好`; }
          for (const c of s.cables) {
            const a = s.devices[c.a.dev], b = s.devices[c.b.dev];
            if (!/^n9/.test(a.model) || !/^n9/.test(b.model) || /mgmt/.test(c.a.port)) continue;
            for (const [d, p] of [[a, c.a.port], [b, c.b.port]]) { const m = +((d.sw.ports[p] || {}).mtu) || 1500; if (m !== 9216) return `${d.name} 的 ${p} 的 MTU 是 ${m}：fabric 的 underlay 每一段都要 9216`; }
          }
          return true;
        },
      },
    ],
    hints: [
      'Nexus Dashboard 分頁：Leaf-2「沒有資料」，原因寫在旁邊。Leaf-2 的 show telemetry transport 是 Transient Failure；和 Leaf-1 的 show running-config telemetry 比一比，少了哪一段？',
      'Leaf-2：configure terminal → telemetry → destination-profile → use-vrf management。過一下 show telemetry transport 就是 Connected。',
      'Insights 多了兩筆 Interface MTU mismatch：Leaf-2 的 Eth1/49、Eth1/50 是 1500，對面的 Spine 是 9216。Leaf-2：interface ethernet 1/49-50 → mtu 9216。',
    ],
    solve(s) {
      s.answers = { vrf: 'vrf' };
      cfg(s, 'l2', ['telemetry', 'destination-profile', 'use-vrf management', 'exit', 'exit', 'interface ethernet 1/49-50', 'mtu 9216', 'exit']);
    },
    recap: [
      'Insights 看到的全部來自交換器推過來的遙測資料：先確認每一台都在送（show telemetry transport 是 Connected），清單乾淨才有意義。',
      'NX-OS 的管理流量預設查 default 的路由表：收集器在帶外管理網路，就要 use-vrf management。VXLAN 多 50 位元組，underlay 每一段都要放得下（9216）。',
    ],
  },
];
