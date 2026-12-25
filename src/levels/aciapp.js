// 第二十一章補充：Cisco ACI —— APIC、Fabric Membership 的註冊、access policy 與 F0467、Tenant / VRF / BD / EPG、contract 與 zoning rule
import { makeDevice as D, makeState } from '../engine/model.js';
import { recompute, settle, transact } from '../engine/sim.js';
import { newApic, aciSerial } from '../engine/aci.js';
import { parseIp } from '../engine/ip.js';
import { WEB } from './util.js';

const aci = (s) => s.rt.aci || { nodes: {}, faults: [], paths: [], pending: [] };
const apicOf = (s) => s.devices.apic.apic;
const tenant = (s) => apicOf(s).tenants.find((t) => t.name === 'Prod');
const epg = (s, name) => tenant(s).aps[0].epgs.find((e) => e.name === name);

export function aciLab() {
  return newApic({
    vlanPools: [{ name: 'SERVERS_VLANS', alloc: 'static', blocks: [{ from: 100, to: 119 }] }],
    physDoms: [{ name: 'SERVERS_PHYS', pool: 'SERVERS_VLANS' }],
    aaeps: [{ name: 'SERVERS_AAEP', doms: ['SERVERS_PHYS'] }],
    polGroups: [{ name: 'SERVER_25G', aaep: 'SERVERS_AAEP' }],
    ifProfiles: [101, 102].map((n) => ({ name: `LEAF${n}_IFP`, sels: [{ name: 'SERVERS', from: 1, to: 47, group: 'SERVER_25G' }] })),
    swProfiles: [101, 102].map((n) => ({ name: `LEAF${n}_SWP`, nodes: [n], ifps: [`LEAF${n}_IFP`] })),
    tenants: [{
      name: 'Prod',
      vrfs: [{ name: 'Prod_VRF', enforce: true }],
      bds: [{ name: 'Web_BD', vrf: 'Prod_VRF', subnets: ['10.10.10.1/24'], routing: true }, { name: 'App_BD', vrf: 'Prod_VRF', subnets: ['10.10.20.1/24'], routing: true }],
      aps: [{
        name: 'Shop',
        epgs: [
          { name: 'Web', bd: 'Web_BD', doms: ['SERVERS_PHYS'], paths: [{ node: 101, port: 'eth1/10', encap: 110, mode: 'untagged' }, { node: 102, port: 'eth1/11', encap: 110, mode: 'untagged' }], prov: [], cons: ['web-to-app'] },
          // App：encap 用了 vlan-120（VLAN pool 只有 100–119）；也還沒有 provide contract
          { name: 'App', bd: 'App_BD', doms: ['SERVERS_PHYS'], paths: [{ node: 102, port: 'eth1/10', encap: 120, mode: 'untagged' }], prov: [], cons: [] },
        ],
      }],
      contracts: [{ name: 'web-to-app', scope: 'context', subjects: [{ name: 'app-api', filters: ['tcp-8080'] }] }],
      filters: [{ name: 'tcp-8080', entries: [{ name: 'tcp-8080', proto: 'tcp', dport: '8080' }] }],
    }],
  });
}

export const LEVELS122 = [
  {
    id: 'l229', chapter: 21, title: '新的應用上了 ACI', subtitle: 'Cisco ACI：APIC、Fabric Membership、access policy 與 F0467、Tenant / VRF / BD / EPG、contract 與 zoning rule',
    tags: ['ACI', 'APIC', 'EPG', 'contract', '資料中心', 'VXLAN'],
    brief: '資料中心的新 pod 是 Cisco ACI：兩台 Spine、兩台 Leaf，全部由 APIC 管理。網購系統的 Web 與 App 伺服器今天上線，設定是另一個團隊在 APIC 上做的：Web-1 接 Leaf-101，Web-2 與 App-1 接 Leaf-102。結果 Leaf-102 上的伺服器全都連不到，Web 也呼叫不到 App 的 API（TCP 8080）。請讓 Web 的兩台都呼叫得到 App 的 API；公司的規範是 EPG 之間只開需要的埠。',
    given: [
      ['APIC', 'APIC 叢集有三台，這裡只畫出 apic1（在哪一台設定都一樣）·「Fabric」「Tenants」「Access Policies」「Faults」分頁 · CLI 有 acidiag fnvread、moquery'],
      ['Fabric', 'Spine-201（node 201）、Spine-202（node 202）、Leaf-101（node 101）、Leaf-102（應該是 node 102，名稱 leaf102）· pod 1 · TEP pool 10.0.0.0/16'],
      ['Tenant Prod', 'VRF Prod_VRF（enforced）· BD Web_BD 10.10.10.1/24、App_BD 10.10.20.1/24 · Application Profile Shop：EPG Web（vlan-110）、EPG App（vlan-120）'],
      ['伺服器', 'Web-1 10.10.10.11（Leaf-101 eth1/10）· Web-2 10.10.10.12（Leaf-102 eth1/11）· App-1 10.10.20.11（Leaf-102 eth1/10，API 是 TCP 8080）· 都是不加標籤的（Access (Untagged)）'],
      ['Access Policies', 'VLAN pool SERVERS_VLANS（static）→ physical domain SERVERS_PHYS → AAEP SERVERS_AAEP → policy group SERVER_25G → interface profile LEAF101_IFP / LEAF102_IFP（eth1/1-47）→ switch profile LEAF101_SWP / LEAF102_SWP'],
      ['Contract', 'web-to-app：subject app-api、filter tcp-8080（TCP 目的埠 8080）· Web 是 consumer'],
    ],
    learn: [
      { t: 'APIC 與 fabric', d: 'ACI 的設定全部在 APIC 上（GUI、REST API）；Leaf 與 Spine 跑的是 ACI 的軟體，不能自己設定。新的交換器接上之後，APIC 用 LLDP 發現它（經過 infra VLAN 3967、DHCP 拿 TEP），但要在 Fabric Membership 指定 Node ID 與名稱（註冊）之後才會加入 fabric，再從它往下探索。underlay 是 IS-IS，Leaf 之間的流量包成 iVXLAN 經過 Spine。' },
      { t: '物件模型', d: 'Tenant → VRF → Bridge Domain（BD，L2 的範圍，subnet 就是閘道）→ Application Profile → EPG（一組政策相同的端點）。BD 的 subnet 是 pervasive gateway：每台有這個 BD 的 Leaf 都有同一個閘道 IP 與 MAC。端點是照「哪個埠、哪個 encap（VLAN）」分到 EPG 的（static path）。' },
      { t: 'Access policies 與 F0467', d: 'EPG 的 static path 要整條鏈都通：VLAN pool（有這個 VLAN）→ domain（EPG 也要關聯這個 domain）→ AAEP → interface policy group → interface profile（port selector 涵蓋這個埠）→ switch profile（選到這台 Leaf）。哪一段不對，EPG 底下就有 F0467：invalid-vlan（domain 沒有這個 VLAN、或 EPG 沒有 domain）、invalid-path（這個埠沒有和 EPG 共同的 domain）、encap-already-in-use（同一台 Leaf 上這個 VLAN 已經給別的 EPG 用了）。' },
      { t: 'Contract 與 zoning rule', d: 'VRF 預設是 enforced：同一個 EPG 裡可以互通，不同的 EPG 之間要有 contract，否則是 implicit deny（zoning rule 的 any_any_any(21)，deny,log）。Contract 有方向：consumer 發起、provider 提供；subject 裡的 filter 決定放行哪些協定與埠（預設兩個方向都套用，回程用反過來的埠）。APIC 把它編成每台 Leaf 的 zoning rule（show zoning-rule），來源與目的用 EPG 的 pcTag 表示。' },
    ],
    setup() {
      const s = makeState([
        D('apic', 'apic', { name: 'APIC', host: 'apic1', pos: [0, -13], init(d) { d.apic = aciLab(); } }),
        D('n9332aci', 'sp1', { name: 'Spine-201', host: 'spine201', pos: [-6, -6.5] }),
        D('n9332aci', 'sp2', { name: 'Spine-202', host: 'spine202', pos: [6, -6.5] }),
        D('n93180aci', 'lf1', { name: 'Leaf-101', host: 'leaf101', pos: [-8, 0.5] }),
        D('n93180aci', 'lf2', { name: 'Leaf-102', host: 'leaf102', pos: [8, 0.5] }),
        D('rack1u', 'web1', { name: 'Web-1', host: 'web-1', pos: [-8, 8], ip: '10.10.10.11', gw: '10.10.10.1', services: WEB }),
        D('rack1u', 'web2', { name: 'Web-2', host: 'web-2', pos: [3.5, 8], ip: '10.10.10.12', gw: '10.10.10.1', services: WEB }),
        D('rack1u', 'app1', { name: 'App-1', host: 'app-1', pos: [11, 8], ip: '10.10.20.11', gw: '10.10.20.1', services: [{ proto: 'tcp', port: 8080, name: 'App API' }] }),
      ], [
        ['apic:eth2-1', 'lf1:Eth1/48'], ['apic:eth2-2', 'lf2:Eth1/48'],
        ['lf1:Eth1/49', 'sp1:Eth1/1'], ['lf1:Eth1/50', 'sp2:Eth1/1'], ['lf2:Eth1/49', 'sp1:Eth1/2'], ['lf2:Eth1/50', 'sp2:Eth1/2'],
        ['web1:eth0', 'lf1:Eth1/10'], ['web2:eth0', 'lf2:Eth1/11'], ['app1:eth0', 'lf2:Eth1/10'],
      ]);
      // Fabric Membership：Leaf-101 與兩台 Spine 已經註冊；Leaf-102 是新上架的，還在 Nodes Pending Registration
      apicOf(s).nodes = [['lf1', 101, 'leaf101', 'leaf'], ['sp1', 201, 'spine201', 'spine'], ['sp2', 202, 'spine202', 'spine']].map(([id, n, name, role]) => ({ serial: aciSerial(s.devices[id]), id: n, name, role }));
      recompute(s);
      settle(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'deny', label: 'VRF Prod_VRF 是 enforced。EPG Web 與 EPG App 之間沒有任何 contract 的時候，Web 連 App 會怎樣？',
        tip: '看 Leaf 上的 show zoning-rule：最後一條 Priority 是 any_any_any(21) 的是什麼？',
        options: [
          { v: 'deny', t: '被擋：不同 EPG 之間沒有 contract 就是 implicit deny' },
          { v: 'vrf', t: '通：同一個 VRF 裡預設互通', why: '那是 VRF 設成 unenforced（或用 vzAny、preferred group）的時候；enforced 的 VRF 裡，EPG 之間要有 contract。' },
          { v: 'bd', t: '只有同一個 BD 的才通', why: '同一個 BD 的不同 EPG 也一樣要 contract；只有同一個 EPG 裡的端點不需要。' },
          { v: 'icmp', t: '只有 ping 會通，其他協定被擋', why: 'implicit deny 擋全部；ping 也要 contract 的 filter 放行 ICMP。' },
        ],
        answer: 'deny',
        explain: 'ACI 是白名單模式：enforced 的 VRF 裡，不同 EPG（不同的 pcTag）之間的流量要有 contract 允許，否則就符合 zoning rule 最後一條 implicit deny（any_any_any(21)，deny,log），被擋下的封包記在 show logging ip access-list internal packet-log deny。',
      },
      {
        type: 'check', label: 'Leaf-102 在 Fabric Membership 註冊成 node 102、名稱 leaf102，狀態 active（acidiag fnvread）',
        test(s) {
          const n = aci(s).nodes.lf2;
          if (!n) return aci(s).pending.some((x) => x.dev === 'lf2') ? 'Leaf-102 還在 Nodes Pending Registration：APIC 的「Fabric」分頁替它指定 Node ID 與名稱' : 'APIC 還沒有探索到 Leaf-102';
          if (n.id !== 102 || n.name !== 'leaf102') return `Leaf-102 註冊成 node ${n.id}「${n.name}」，要 node 102「leaf102」（static path 寫的是 node 102）`;
          return n.st === 'active' || `Leaf-102 的狀態是 ${n.st}`;
        },
      },
      {
        type: 'check', label: 'EPG App 部署到 Leaf-102 的 eth1/10，沒有 F0467',
        test(s) {
          const f = aci(s).faults.find((x) => x.of === 'uni/tn-Prod/ap-Shop/epg-App');
          if (f) return `EPG App 有 ${f.code}：${f.descr}`;
          const p = aci(s).paths.find((x) => x.epg === 'App' && x.node === 102);
          return (p && p.ok) || `EPG App 還沒有部署到 node 102 eth1/10${p && p.why ? '：' + p.why : ''}`;
        },
      },
      { type: 'tcp', from: 'web1', to: 'app1', port: 8080, label: 'Web-1（Leaf-101）呼叫得到 App-1 的 API（TCP 8080，經過 Spine 的 iVXLAN）' },
      { type: 'tcp', from: 'web2', to: 'app1', port: 8080, label: 'Web-2（和 App-1 在同一台 Leaf-102）也呼叫得到 App 的 API' },
      {
        type: 'check', label: 'EPG 之間只開需要的：Web-1 ping 不到 App-1、連不到 8080 以外的埠（不在 contract 裡），兩台 Web 之間互通（同一個 EPG）',
        test(s) {
          const a = transact(s, 'web1', { proto: 'tcp', dst: parseIp('10.10.20.11'), dport: 8080, quiet: true });
          if (!a.ok) return 'Web-1 還連不到 App-1 的 TCP 8080';
          const p = transact(s, 'web1', { proto: 'icmp', dst: parseIp('10.10.20.11'), quiet: true });
          if (p.ok) return 'Web-1 ping 得到 App-1：contract 放行了 TCP 8080 以外的東西（filter 只要 tcp-8080）';
          for (const port of [22, 443]) {
            const q = transact(s, 'web1', { proto: 'tcp', dst: parseIp('10.10.20.11'), dport: port, quiet: true });
            if (q.ok || q.closed || q.phase === 'reply') return `Web-1 的 TCP ${port} 也送得到 App-1：filter 要只放行目的埠 8080，不是所有的 TCP`;
          }
          const w = transact(s, 'web2', { proto: 'icmp', dst: parseIp('10.10.10.11'), quiet: true });
          return w.ok || `Web-2 ping 不到 Web-1：${w.reason}`;
        },
      },
    ],
    hints: [
      'APIC →「Fabric」：Nodes Pending Registration 有一台序號 ' + 'FDO… 的 Leaf（Leaf-102 的 show discoveryissues 也看得到）。替它填 Pod 1、Node ID 102、名稱 leaf102 再註冊。',
      'Leaf-102 加入之後，APIC 的「Faults」出現 F0467 invalid-vlan：EPG App 的 encap vlan-120 不在 domain SERVERS_PHYS 的 VLAN pool（100–119）裡。到「Access Policies」把 SERVERS_VLANS 的範圍改成 100–199（或加一段 120–129）。',
      'App 部署好了，Web 還是連不到：Leaf-102 的 show zoning-rule 只有 implicit deny，show logging ip access-list internal packet-log deny 看得到被擋的封包。Web consume 了 web-to-app，可是 App 沒有 provide：「Tenants」→ EPG App → Provided Contracts 加上 web-to-app。',
    ],
    solve(s) {
      s.answers = { deny: 'deny' };
      recompute(s);
      apicOf(s).nodes.push({ serial: aciSerial(s.devices.lf2), id: 102, name: 'leaf102', role: 'leaf' });
      apicOf(s).vlanPools[0].blocks[0].to = 199;
      epg(s, 'App').prov.push('web-to-app');
      recompute(s);
      settle(s);
    },
    recap: [
      'ACI 的設定都在 APIC：新的交換器要在 Fabric Membership 註冊（Node ID、名稱）才會加入 fabric；static path 要整條 access policy（VLAN pool → domain → AAEP → policy group → interface / switch profile）都對，否則 F0467 會說是 invalid-vlan、invalid-path 還是 encap-already-in-use。',
      'EPG 之間是白名單：consumer 與 provider 都要掛上 contract，filter 決定放行什麼；沒有的就是 implicit deny（any_any_any(21)）。Leaf 上用 show zoning-rule、show endpoint、show logging ip access-list internal packet-log deny 查。',
    ],
  },
];

