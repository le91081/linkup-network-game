// 第八章補充：FortiGate 叢集搬進新機房 —— heartbeat 經過交換器、保留的管理介面 (ha-mgmt-interfaces)、Active-Active 分擔安全檢查
import { makeDevice as D, makeState, setLine } from '../engine/model.js';
import { fortiSession } from '../engine/fortios.js';
import { iosSession } from '../engine/ios.js';
import { recompute } from '../engine/sim.js';
import { dev } from './util.js';

const allow = (name, srcIf, dstIf, o = {}) => ({ name, srcIf, dstIf, src: 'any', dst: 'any', service: 'ALL', action: 'accept', nat: false, ...o });
const typeFg = (s, id, lines) => { const F = fortiSession(() => s.devices[id], () => s); for (const l of lines) F.exec(l); };
const typeIos = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of ['enable', 'configure terminal', ...lines, 'end']) S.exec(l); };
const DL = '93.184.216.50', ENG = [1, 2, 3, 4, 5, 6];
const haCli = (prio) => ['config system ha', 'set group-name "DC-HA"', 'set mode a-p', 'set password "Dc-Ha-2026"', 'set hbdev "dmz" 50', 'set session-pickup enable', `set priority ${prio}`, 'set monitor "wan1"', 'end'];
const total = (s) => Math.round((s.flows || []).reduce((a, f) => a + ((f.rt && f.rt.mbps) || 0), 0));

export const LEVELS112 = [
  {
    id: 'l219', chapter: 8, title: '防火牆叢集搬進新機房之後', subtitle: 'FortiGate HA：heartbeat 經過交換器、保留的管理介面、Active-Active', tags: ['HA', 'FGCP', 'FortiGate', 'Active-Active', 'IPS'],
    brief: `兩台 FortiGate 60F 搬進新機房，分在兩個機櫃，heartbeat 線不再直接對接，改成兩台的 DMZ 埠都接到核心交換器。搬完之後：叢集組不起來（FG-B 是剛換回來的 RMA 機器，只先放了 HA 設定）；網管只看得到 FG-A，FG-B 的電源、溫度、序號都監控不到；工程師一起從外面下載大檔的時候，加起來只有 700 Mbps 左右（線路是 1 Gbps）—— 政策上開了 IPS 與防毒，不能關。`,
    given: [
      ['FG-A', 'wan1 203.0.113.34/30（閘道 .33）· internal 192.168.10.1/24 · wan2 10.99.0.11/24（管理網段，ping / ssh / https）· HA priority 200'],
      ['FG-B', 'RMA 換回來的同型號機器：只設了 HA（群組 DC-HA、a-p、hbdev dmz）與 wan2 10.99.0.12/24'],
      ['核心交換器（Catalyst 9300）', 'Gi1/0/1–2 → 兩台的 internal（VLAN 10）· Gi1/0/3–4 → 兩台的 DMZ，heartbeat 用 VLAN 99 · Gi1/0/5–6 → 兩台的 wan2，管理用 VLAN 98 · Gi1/0/7 網管主機 10.99.0.50 · Gi1/0/8–13 工程師的電腦'],
      ['安全檢查', `政策「上網」開了 IPS 與防毒（certificate-inspection）；60F 的 Threat Protection 規格大約 700 Mbps`],
      ['驗收', `工程師同時下載（${DL}），加起來 850 Mbps 以上；網管主機 SSH 得到 10.99.0.11 與 10.99.0.12`],
    ],
    learn: [
      { t: 'heartbeat 經過交換器', d: '兩台的 heartbeat 埠可以經過交換器，條件是在同一個廣播網域：用一個專用的 VLAN（不要和資料共用），交換器不能擋 FGCP 的訊框（EtherType 0x8890 / 0x8893）。代價是交換器變成單點：它壞了，兩台都收不到 heartbeat、都當主要機 (split brain)。所以 heartbeat 通常接兩條，一條直接對接、一條經過交換器。' },
      { t: '保留的管理介面', d: '叢集組成之後，次要機的設定（包括介面的 IP）全部由主要機同步，資料介面也不處理流量：網管只連得到主要機。config system ha → set ha-mgmt-status enable → config ha-mgmt-interfaces → edit 1 → set interface "wan2"：這個介面不同步，每一台用自己的位址，次要機也能直接 SSH、SNMP。設定之前就已經被同步成主要機位址的，要到次要機上改回自己的。' },
      { t: 'Active-Active', d: 'FGCP 的 Active-Active 不是「兩台各收一半的流量」：流量一樣只進主要機，主要機把要做安全檢查（IPS、防毒、應用程式控管）的連線依雜湊分給次要機處理，用的是兩台的檢查引擎。單一條連線還是只在一台上，不會變快；很多條連線加起來才看得到效果。set load-balance-all enable 連沒有安全檢查的 TCP 也分。' },
      { t: '規格表的數字', d: 'FortiGate 的規格表有好幾個吞吐量：防火牆（只看位址與埠）最大、IPS 次之、Threat Protection（IPS + 應用程式控管 + 防毒，接近真實的用法）最小。60F 的 Threat Protection 大約 700 Mbps：開了 IPS 與防毒之後，1 Gbps 的線路跑不滿是正常的。' },
    ],
    setup() {
      const inet = D('internet', 'inet', { name: '網際網路', pos: [0, -11], ports: [{ id: 'line1', label: '線路 1', media: 'rj45' }] });
      setLine(inet, 'line1', { type: 'static', gw: '203.0.113.33', mask: '255.255.255.252', assign: '203.0.113.34' });
      inet.inet.hosts.push({ ip: DL, name: '下載站', services: [{ proto: 'tcp', port: 443 }, { proto: 'tcp', port: 5201 }] });
      const s = makeState([
        inet,
        D('sw8', 'swwan', { name: 'WAN 交換器', pos: [0, -7.5] }),
        D('fg60f', 'fga', {
          name: 'FG-A', pos: [-5, -4],
          init(d) {
            const g = (x) => d.ifaces.find((i) => i.id === x);
            Object.assign(g('wan1'), { ip: '203.0.113.34', mask: '255.255.255.252', gateway: '203.0.113.33' });
            Object.assign(g('internal'), { ip: '192.168.10.1', mask: '255.255.255.0' });
            Object.assign(g('wan2'), { ip: '10.99.0.11', mask: '255.255.255.0', access: ['ping', 'https', 'ssh'] });
            d.ips = { protect: { sev: ['high', 'critical'] } };
            d.av = { 'corp-av': { scan: ['http'] } };
            d.policies.push(allow('上網', 'internal', 'wan1', { nat: true, utm: true, ssl: 'certificate-inspection', ips: 'protect', av: 'corp-av' }));
          },
        }),
        D('fg60f', 'fgb', {
          name: 'FG-B', pos: [5, -4],
          init(d) { Object.assign(d.ifaces.find((i) => i.id === 'wan2'), { ip: '10.99.0.12', mask: '255.255.255.0', access: ['ping', 'https', 'ssh'] }); },
        }),
        D('c9300', 'core', { name: '核心交換器', pos: [0, 0] }),
        D('pc', 'nms', { name: '網管主機', pos: [-9, 4], ip: '10.99.0.50' }),
        ...ENG.map((n) => D('pc', 'eng' + n, { name: '工程師 ' + n, pos: [-5.5 + (n - 1) * 2.6, 5], ip: '192.168.10.' + (20 + n), gw: '192.168.10.1', dns: '8.8.8.8' })),
      ], [['inet:line1', 'swwan:1'], ['fga:wan1', 'swwan:2'], ['fgb:wan1', 'swwan:3'],
        ['fga:1', 'core:Gi1/0/1'], ['fgb:1', 'core:Gi1/0/2'], ['fga:dmz', 'core:Gi1/0/3'], ['fgb:dmz', 'core:Gi1/0/4'], ['fga:wan2', 'core:Gi1/0/5'], ['fgb:wan2', 'core:Gi1/0/6'],
        ['nms:eth0', 'core:Gi1/0/7'], ...ENG.map((n) => [`eng${n}:eth0`, `core:Gi1/0/${7 + n}`])]);
      typeIos(s, 'core', ['vlan 10', 'name LAN', 'vlan 98', 'name MGMT', 'vlan 99', 'name HA-HB', 'exit',
        ...['Gi1/0/1', 'Gi1/0/2', 'Gi1/0/4', ...ENG.map((n) => `Gi1/0/${7 + n}`)].flatMap((p) => [`interface ${p}`, 'switchport mode access', 'switchport access vlan 10', 'exit']),
        'interface Gi1/0/3', 'switchport mode access', 'switchport access vlan 99', 'exit',
        ...['Gi1/0/5', 'Gi1/0/6', 'Gi1/0/7'].flatMap((p) => [`interface ${p}`, 'switchport mode access', 'switchport access vlan 98', 'exit'])]);
      typeFg(s, 'fga', haCli(200));
      typeFg(s, 'fgb', haCli(100));
      s.flows = ENG.map((n) => ({ id: 'dl' + n, from: 'eng' + n, ip: DL, port: 443, mbps: 300, label: `工程師 ${n} 下載大檔`, on: true }));
      recompute(s);
      return s;
    },
    objectives: [
      {
        type: 'check', label: 'FG-A 與 FG-B 組成叢集（heartbeat 經過核心交換器），FG-A 是主要機',
        test(s) {
          const ra = dev(s, 'fga').rt.ha, rb = dev(s, 'fgb').rt.ha;
          if (!ra || !rb) return '兩台都要啟用 HA';
          if (ra.role === 'standalone' || rb.role === 'standalone') return `還沒有組成叢集：${ra.why || rb.why}`;
          if (ra.role !== 'primary') return 'FG-B 當上了主要機：它幾乎空白的設定會蓋掉 FG-A（按 Ctrl+Z 復原）';
          return (dev(s, 'fga').policies || []).some((p) => p.name === '上網') || 'FG-A 的政策「上網」不見了：被 FG-B 的空白設定蓋掉了';
        },
      },
      { type: 'tcp', from: 'nms', ip: '10.99.0.11', port: 22, label: '網管主機 SSH 得到 FG-A（10.99.0.11）' },
      { type: 'tcp', from: 'nms', ip: '10.99.0.12', port: 22, label: '網管主機 SSH 得到 FG-B（10.99.0.12），叢集組成之後也一樣' },
      {
        type: 'check', label: '工程師同時下載，加起來 850 Mbps 以上（IPS 與防毒照開）',
        test(s) {
          const p = (dev(s, 'fga').policies || []).find((x) => x.name === '上網');
          if (!p || !p.utm || !p.ips || !p.av) return '政策「上網」的 IPS 或防毒被關掉了：資安規定一定要開';
          const t = total(s), slow = (s.flows || []).find((f) => f.rt && f.rt.where);
          return t >= 850 || `加起來只有 ${t} Mbps${slow ? `：${slow.rt.where}` : ''}`;
        },
      },
      { type: 'failover', down: ['fga'], test: { type: 'tcp', from: 'eng1', ip: DL, port: 443 }, label: 'FG-A 整台故障：FG-B 接手，工程師照樣上得了網' },
    ],
    hints: [
      '兩台的 HA 分頁都寫著還沒有組成叢集：heartbeat 接到核心交換器，同一個廣播網域裡找不到另一台。核心交換器 show vlan brief：Gi1/0/3（FG-A 的 DMZ）在 VLAN 99，Gi1/0/4（FG-B 的 DMZ）卻在 VLAN 10。把 Gi1/0/4 改成 VLAN 99。',
      '叢集組成之後，FG-B 的 wan2 被同步成 10.99.0.11、資料介面也不處理流量。兩台（主要機設定、會同步）：config system ha → set ha-mgmt-status enable → config ha-mgmt-interfaces → edit 1 → set interface "wan2" → next → end → end；再到 FG-B 把 wan2 改回 10.99.0.12（config system interface → edit "wan2" → set ip 10.99.0.12 255.255.255.0）。',
      '加起來 700 Mbps 左右是 60F 的 Threat Protection 上限。FG-A 的 HA 改成 set mode a-a（主要機同步給 FG-B）：要做安全檢查的連線分給兩台處理。',
    ],
    solve(s) {
      typeIos(s, 'core', ['interface Gi1/0/4', 'switchport access vlan 99', 'exit']);
      recompute(s);
      typeFg(s, 'fga', ['config system ha', 'set mode a-a', 'set ha-mgmt-status enable', 'config ha-mgmt-interfaces', 'edit 1', 'set interface "wan2"', 'next', 'end', 'end']);
      recompute(s);
      typeFg(s, 'fgb', ['config system interface', 'edit "wan2"', 'set ip 10.99.0.12 255.255.255.0', 'next', 'end']);
      recompute(s);
    },
    recap: [
      'heartbeat 可以經過交換器，但兩台的埠要在同一個 VLAN；交換器會變成單點，heartbeat 最好接兩條。',
      '叢集裡的次要機要直接管理，用保留的管理介面 (ha-mgmt-interfaces)：不同步、每台自己的位址。',
      'Active-Active 把要做安全檢查的連線分給兩台，加起來的量才會增加；單一條連線不會變快。',
    ],
  },
];
