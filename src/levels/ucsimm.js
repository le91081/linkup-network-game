// 第四章補充：Cisco Intersight Managed Mode —— FI 的 Device Connector、claim、domain profile（VLAN / port policy）、
// X 系列與 C 系列伺服器的發現、server profile（LAN connectivity、Ethernet Network Group、MAC pool）
import { makeDevice as D, makeState, setLine } from '../engine/model.js';
import { recompute, settle, transact } from '../engine/sim.js';
import { iosSession } from '../engine/ios.js';
import { INTERSIGHT_IP, INTERSIGHT_HOST, newIntersight, intersightOf, immDomains, claimTarget, connectorStatus, deployDomain, deployServer, dpStatus, spStatus } from '../engine/imm.js';
import { dev } from './util.js';

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
const allow = (name, srcIf, dstIf, o = {}) => ({ name, srcIf, dstIf, src: 'any', dst: 'any', service: 'ALL', action: 'accept', nat: false, ...o });
const SERVERS = [['x1', 'WEB-01', 'UCS-DC1-1-1'], ['x2', 'WEB-02', 'UCS-DC1-1-2'], ['c1', 'DB-01', 'UCS-DC1-1']];

export const LEVELS123 = [
  {
    id: 'l230', chapter: 4, title: '新的 X 系列機箱交給 Intersight 管', subtitle: 'Cisco Intersight Managed Mode：Device Connector 與 claim、domain profile、port policy、X 系列與 C 系列的發現、server profile',
    tags: ['UCS', 'Intersight', 'IMM', 'server profile', 'VLAN'],
    brief: '新的資料中心買了一對 UCS 6454 Fabric Interconnect、一個 X9508 機箱（兩片 X210c M7 compute node）與一台 C220 M7 機架式伺服器。廠商已經把 FI 初始化成 Intersight Managed Mode（IMM）、mgmt0 設好位址，也在公司的 Intersight 帳號裡把 policy 與 profile 先建好了，但還沒有 claim、還沒有部署。請用維運筆電（只有它開了「Intersight」）把這一套上線：WEB-01、WEB-02（VLAN 10）與 DB-01（VLAN 30）都要連得到。',
    given: [
      ['UCS 網域 UCS-DC1', 'FI-A、FI-B（UCS 6454，Intersight Managed Mode）· mgmt0 10.99.0.11、10.99.0.12 · 點 FI 打開「Device Console」看 Device Connector'],
      ['伺服器', 'X210c slot 1、slot 2（mLOM → 兩台 FI 的 Eth1/1、Eth1/2）· C220 M7（VIC 1457，接 FI 的 Eth1/5）'],
      ['Intersight（已經建好的）', 'VLAN policy DC1-VLAN · port policy DC1-PORT-A、DC1-PORT-B · domain profile DC1-DOMAIN · Ethernet Network Group ENG-WEB（VLAN 10）、ENG-DB（VLAN 30）· LAN connectivity LAN-WEB、LAN-DB · server profile WEB-01、WEB-02、DB-01'],
      ['作業系統（伺服器本機的開機碟）', 'WEB-01 eth0 10.10.0.11 · WEB-02 eth0 10.10.0.12 · DB-01 eth0 10.30.0.21（閘道都是 .1）'],
      ['上游', 'Nexus-Core：往兩台 FI 的 Eth1/49 是 trunk（VLAN 10、30），VLAN 10、30 的閘道 · Client 10.10.0.100'],
      ['出網際網路', `FortiGate 60F：internal 10.99.0.1/24、wan1 203.0.113.18 · Intersight 是 ${INTERSIGHT_HOST}（${INTERSIGHT_IP}），走 HTTPS`],
    ],
    learn: [
      { t: 'Intersight Managed Mode', d: 'UCS 的 Fabric Interconnect 有兩種管理方式：傳統的 UCS Manager（UCSM，跑在 FI 上）與 Intersight Managed Mode（IMM）。IMM 的設定不在 FI 上，而在雲端的 Intersight（SaaS）；X 系列只能用 IMM。FI 初始化時就要選模式，換模式要清掉設定。' },
      { t: 'Device Connector 與 claim', d: 'FI 的 Device Connector 從 mgmt0 用 HTTPS（TCP 443）主動連到 Intersight，所以防火牆要讓 FI 的管理網段出去。連上之後，在 Intersight 的 Targets 用 Device ID（兩台 FI 的序號用 & 連起來）與 Claim Code（每隔一段時間換一組）把這一對 FI claim 進帳號，Intersight 才管得到。' },
      { t: 'policy 與 profile', d: 'Intersight 的設定都是可重複使用的 policy，組成 profile 再部署：domain profile = VLAN policy + 兩台 FI 各一個 port policy（每個埠的角色：Server、Ethernet Uplink，沒設定的是 Unconfigured，不會用）；server profile = LAN connectivity policy（vNIC：走哪台 FI、failover、Ethernet Network Group 的 VLAN 與 native）+ MAC pool。改了 policy 不會自己生效：profile 變成 Inconsistent，要重新 Deploy。' },
      { t: '伺服器的發現', d: '只有 Server 角色的埠才會發現伺服器。X 系列 compute node 經過機箱的 IFM-A / IFM-B 接兩台 FI；C 系列直接接 FI 時，VIC 1457 的埠 1、2 是一組、埠 3、4 是另一組：同一組要接同一台 FI，兩台 FI 要分別接埠 1 與埠 3，接成埠 1、埠 2 會 Discovery failed。發現之後名稱是「網域-機箱-slot」或「網域-編號」。' },
      { t: 'vNIC 與 ENM pinning', d: 'FI 是 end-host mode：每個 vNIC（在 FI 上是一個 Veth）要釘在一條有這個 VLAN 的 Ethernet Uplink 上。vNIC 的 VLAN 不在 domain profile 的 VLAN policy 裡，上行就沒有這個 VLAN，Veth 會停在 ENM Source Pin Fail。開了 failover 的 vNIC，主要的那台 FI 不通時改走另一台。' },
    ],
    setup() {
      const s = makeState([
        setLine(D('internet', 'inet', { name: '網際網路', pos: [-10, -15] }), 'line1', { type: 'static', gw: '203.0.113.17', mask: '255.255.255.248', assign: '203.0.113.18' }),
        D('fg60f', 'fw', {
          name: 'FortiGate', pos: [-10, -10],
          init(d) {
            const g = (id) => d.ifaces.find((i) => i.id === id);
            Object.assign(g('wan1'), { ip: '203.0.113.18', mask: '255.255.255.248', gateway: '203.0.113.17', ping: false });
            Object.assign(g('internal'), { ip: '10.99.0.1', mask: '255.255.255.0' });
            d.policies.push(allow('維運筆電上網', 'internal', 'wan1', { src: '10.99.0.50', nat: true }));
          },
        }),
        D('laptop', 'adm', { name: '維運筆電', host: 'ops-laptop', pos: [-15, -6], ip: '10.99.0.50', gw: '10.99.0.1', dns: '8.8.8.8', init(d) { d.os = 'linux'; d.isightUi = true; } }),
        D('ucs6454i', 'fia', { name: 'FI-A', host: 'UCS-DC1-A', pos: [-5, -3], init(d) { d.immName = 'UCS-DC1'; } }),
        D('ucs6454i', 'fib', { name: 'FI-B', host: 'UCS-DC1-B', pos: [5, -3] }),
        D('n93180', 'nx', { name: 'Nexus-Core', pos: [3, -10] }),
        D('rack1u', 'cl', { name: 'Client', host: 'client', pos: [10, -13], ip: '10.10.0.100', gw: '10.10.0.1', init(d) { d.os = 'linux'; } }),
        D('ucsx210c', 'x1', { name: 'X210c slot 1', host: 'web-01', pos: [-5, 3.5], init(d) { d.os = 'linux'; d.ucsx = { chassis: 1, slot: 1 }; d.immOs = { eth0: { ip: '10.10.0.11', mask: '255.255.255.0', gw: '10.10.0.1' } }; } }),
        D('ucsx210c', 'x2', { name: 'X210c slot 2', host: 'web-02', pos: [-1, 3.5], init(d) { d.os = 'linux'; d.ucsx = { chassis: 1, slot: 2 }; d.immOs = { eth0: { ip: '10.10.0.12', mask: '255.255.255.0', gw: '10.10.0.1' } }; } }),
        D('ucsc220', 'c1', { name: 'C220 M7', host: 'db-01', pos: [5, 3.5], init(d) { d.os = 'linux'; d.immOs = { eth0: { ip: '10.30.0.21', mask: '255.255.255.0', gw: '10.30.0.1' } }; } }),
      ], [
        ['inet:line1', 'fw:wan1'], ['fw:1', 'fia:mgmt0'], ['fw:2', 'fib:mgmt0'], ['fw:3', 'adm:eth0'],
        ['fia:Eth1/49', 'nx:Eth1/49'], ['fib:Eth1/49', 'nx:Eth1/50'], ['cl:eth0', 'nx:Eth1/1'],
        ['x1:mlom-a', 'fia:Eth1/1'], ['x1:mlom-b', 'fib:Eth1/1'], ['x2:mlom-a', 'fia:Eth1/2'], ['x2:mlom-b', 'fib:Eth1/2'],
        ['c1:vic-1', 'fia:Eth1/5'], ['c1:vic-2', 'fib:Eth1/5'], // 接錯：VIC 1457 的埠 1、2 是同一組，要接埠 1 與埠 3
      ]);
      s.devices.inet.inet.hosts.push({ ip: INTERSIGHT_IP, name: `${INTERSIGHT_HOST}（Cisco Intersight）`, services: [{ proto: 'tcp', port: 443, name: 'HTTPS' }] });
      s.devices.inet.intersight = newIntersight({
        account: 'DC-Ops',
        vlanPols: [{ name: 'DC1-VLAN', vlans: [{ id: 10, name: 'WEB' }] }],
        portPols: [
          { name: 'DC1-PORT-A', roles: { 'Eth1/1': 'server', 'Eth1/2': 'server', 'Eth1/5': 'server', 'Eth1/49': 'uplink' } },
          { name: 'DC1-PORT-B', roles: { 'Eth1/1': 'server', 'Eth1/2': 'server', 'Eth1/49': 'uplink' } },
        ],
        domainProfiles: [{ name: 'DC1-DOMAIN', target: '', vlanPol: 'DC1-VLAN', portPol: { A: 'DC1-PORT-A', B: 'DC1-PORT-B' }, applied: null }],
        engPols: [{ name: 'ENG-WEB', vlans: [10], native: 10 }, { name: 'ENG-DB', vlans: [30], native: 30 }],
        lanPols: [{ name: 'LAN-WEB', vnics: [{ name: 'eth0', sw: 'A', eng: 'ENG-WEB', failover: true }] }, { name: 'LAN-DB', vnics: [{ name: 'eth0', sw: 'A', eng: 'ENG-DB', failover: true }] }],
        macPool: { name: 'DC1-MAC', prefix: '00:25:b5:dc:00', size: 64 },
        serverProfiles: [{ name: 'WEB-01', lan: 'LAN-WEB', server: '', applied: null }, { name: 'WEB-02', lan: 'LAN-WEB', server: '', applied: null }, { name: 'DB-01', lan: 'LAN-DB', server: '', applied: null }],
      });
      s.devices.fib.ucsFabric = 'B';
      s.devices.fib.ucsPeer = 'fia';
      for (const [id, ip] of [['fia', '10.99.0.11'], ['fib', '10.99.0.12']]) Object.assign(s.devices[id].ifaces.find((i) => i.id === 'mgmt0'), { ip, mask: '255.255.255.0', gateway: '10.99.0.1' });
      typeIn(s, 'nx', ['enable', 'configure terminal', 'feature interface-vlan', 'vlan 10', 'name WEB', 'exit', 'vlan 30', 'name DB', 'exit',
        'interface vlan 10', 'no shutdown', 'ip address 10.10.0.1/24', 'exit', 'interface vlan 30', 'no shutdown', 'ip address 10.30.0.1/24', 'exit',
        'interface ethernet 1/49-50', 'switchport mode trunk', 'switchport trunk allowed vlan 10,30', 'spanning-tree port type edge trunk', 'exit',
        'interface ethernet 1/1', 'switchport access vlan 10', 'spanning-tree port type edge', 'exit', 'end']);
      recompute(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'claim', label: '在 Intersight claim 這一對 FI，要準備什麼？',
        tip: '點 FI-A 打開「Device Console」：Device Connector 那一張卡上有什麼？它的狀態又是什麼？',
        options: [
          { v: 'dc', t: 'FI 的 Device Connector 要用 HTTPS 連得到 Intersight，再用它顯示的 Device ID 與 Claim Code 在 Intersight 的 Targets claim' },
          { v: 'ssh', t: '在 Intersight 輸入 FI 的管理 IP 與 admin 密碼，由 Intersight 連進 FI', why: '連線的方向相反：是 FI 的 Device Connector 主動往外連 Intersight（HTTPS），Intersight 不會從網際網路連進你的機房。' },
          { v: 'serial', t: '只要輸入兩台 FI 的序號', why: 'Device ID 就是序號，但還要 Claim Code 證明你真的拿得到這台設備（它每隔一段時間換一組）；而且 Device Connector 要先連上 Intersight。' },
          { v: 'ucsm', t: '先在 FI 上開 UCS Manager，在 UCSM 裡註冊到 Intersight', why: '這一對 FI 是 Intersight Managed Mode，沒有 UCS Manager；設定都在 Intersight。' },
        ],
        answer: 'dc',
        explain: 'Device Connector 從 FI 的 mgmt0 主動用 HTTPS 連 Intersight，所以只要防火牆讓它出去就好，不用開任何進來的埠。claim 時輸入 Device ID（兩台 FI 的序號用 & 連起來）與當下的 Claim Code，Intersight 就把這一對 FI 加進帳號。',
      },
      {
        type: 'check', label: 'UCS-DC1 已經 claim 進 Intersight（Targets 看得到），兩台 FI 都連得到 Intersight',
        test(s) {
          const I = intersightOf(s), dom = immDomains(s)[0];
          if (!I.targets.some((t) => t.deviceId === dom.deviceId)) return 'Intersight 的 Targets 還沒有 UCS-DC1：先確認 Device Connector 連得上，再用 Device ID 與 Claim Code claim';
          // 兩台 FI 各有自己的 Device Connector：primary 換成 FI-B 的時候，它也要連得出去
          const b = connectorStatus(s, { ...dom, A: dom.B }, transact);
          return b.ok || `${dom.B.name} 的 Device Connector 沒有連上 Intersight：${b.why}。兩台 FI 都要放行，FI-A 故障的時候 Intersight 才管得到`;
        },
      },
      {
        type: 'check', label: 'domain profile DC1-DOMAIN 部署到 UCS-DC1，狀態 OK',
        test(s) {
          const I = intersightOf(s), dp = I.domainProfiles.find((x) => x.name === 'DC1-DOMAIN');
          if (!dp) return '找不到 domain profile DC1-DOMAIN';
          const st = dpStatus(I, dp);
          return (st === 'OK' && dp.target === 'UCS-DC1') || `DC1-DOMAIN 的狀態是 ${st}${st === 'Inconsistent' ? '：policy 改過了，要重新 Deploy' : ''}`;
        },
      },
      {
        type: 'check', label: '三台伺服器都被發現，而且兩個 fabric 都看得到（UCS-DC1-1-1、UCS-DC1-1-2、UCS-DC1-1）',
        test(s) {
          const im = s.rt.imm && s.rt.imm.domains['UCS-DC1'];
          if (!im || !im.deployed) return 'domain profile 還沒有部署：FI 的埠都是 Unconfigured，發現不了伺服器';
          for (const [id, , name] of SERVERS) {
            const r = im.servers.find((x) => x.dev === id);
            if (!r || !r.ok) return `${dev(s, id).name} 沒有被發現${r && r.why ? `：${r.why}` : ''}`;
            if (r.fabrics.length < 2 || r.name !== name) return `${r.name}：${r.why || '只有一個 fabric'}`;
          }
          return true;
        },
      },
      {
        type: 'check', label: 'server profile WEB-01、WEB-02、DB-01 都部署了、狀態 OK，每個 vNIC 都 up',
        test(s) {
          const I = intersightOf(s), vs = (s.rt.imm && s.rt.imm.veth['UCS-DC1']) || [];
          for (const [id, name] of SERVERS) {
            const sp = I.serverProfiles.find((x) => x.name === name);
            if (!sp) return `找不到 server profile ${name}`;
            const st = spStatus(I, sp);
            if (st !== 'OK') return `${name} 的狀態是 ${st}`;
            if (sp.applied.server !== id) return `${name} 部署到的伺服器不對：應該是 ${dev(s, id).name}`;
            const bad = vs.find((v) => v.sp === name && !v.up);
            if (bad) return `${name} 的 vNIC ${bad.vnic}（Veth${bad.veth}）沒有起來：${bad.why}${bad.detail ? `（${bad.detail}）` : ''}`;
          }
          return true;
        },
      },
      { type: 'ping', from: 'cl', ip: '10.10.0.11', label: 'Client 連得到 WEB-01（10.10.0.11）' },
      { type: 'ping', from: 'cl', ip: '10.10.0.12', label: 'Client 連得到 WEB-02（10.10.0.12）' },
      { type: 'ping', from: 'cl', ip: '10.30.0.21', label: 'Client 連得到 DB-01（10.30.0.21，VLAN 30）' },
    ],
    hints: [
      'FI-A 的「Device Console」：Device Connector 是 Intersight Network Error，連不到 svc.intersight.com:443。FortiGate 的政策只讓維運筆電（10.99.0.50）出去：加一條讓 FI 的 mgmt0（10.99.0.11、10.99.0.12）用 HTTPS 出去的政策（要 NAT）。',
      '連上之後，複製 Device Console 上的 Device ID 與 Claim Code，到維運筆電的「Intersight」→ Targets → Claim。再到 Profiles 把 DC1-DOMAIN 指定給 UCS-DC1、Deploy。',
      'Servers 看到 C220 是 Discovery failed：VIC 1457 的埠 1、2 是同一組。把接 FI-B Eth1/5 的線從 vic-2 改接到 vic-3。FI-B 的 Eth1/5 在 DC1-PORT-B 裡也還沒設成 Server：改 port policy，再重新 Deploy domain profile。',
      'server profile：WEB-01 → UCS-DC1-1-1、WEB-02 → UCS-DC1-1-2、DB-01 → UCS-DC1-1，Assign 之後 Deploy。DB-01 的 vNIC 是 ENM Source Pin Fail：VLAN 30 不在 DC1-VLAN 裡。VLAN policy 加 VLAN 30，再重新 Deploy DC1-DOMAIN。',
    ],
    solve(s) {
      s.answers = { claim: 'dc' };
      dev(s, 'fw').policies.push(allow('FI 連 Intersight', 'internal', 'wan1', { src: '10.99.0.11, 10.99.0.12', service: 'HTTPS', nat: true }));
      settle(s);
      const dom = immDomains(s)[0];
      claimTarget(s, dom.deviceId, dom.claimCode, transact);
      const c = s.cables.find((x) => (x.a.dev === 'c1' && x.a.port === 'vic-2') || (x.b.dev === 'c1' && x.b.port === 'vic-2'));
      if (c.a.dev === 'c1') c.a.port = 'vic-3'; else c.b.port = 'vic-3';
      const I = intersightOf(s);
      I.portPols.find((x) => x.name === 'DC1-PORT-B').roles['Eth1/5'] = 'server';
      I.vlanPols.find((x) => x.name === 'DC1-VLAN').vlans.push({ id: 30, name: 'DB' });
      I.domainProfiles[0].target = 'UCS-DC1';
      deployDomain(s, 'DC1-DOMAIN');
      recompute(s);
      for (const [id, name] of SERVERS) { I.serverProfiles.find((x) => x.name === name).server = id; deployServer(s, name); }
      recompute(s);
    },
    recap: [
      'IMM 的 FI 由雲端的 Intersight 管：Device Connector 從 mgmt0 主動用 HTTPS 連出去，用 Device ID 與 Claim Code claim。防火牆要讓 FI 的管理網段出去。',
      'domain profile = VLAN policy + port policy：只有 Server 角色的埠會發現伺服器，只有 VLAN policy 裡的 VLAN 會上 Ethernet Uplink。C 系列直連 FI 時 VIC 1457 要接埠 1 與埠 3。',
      'server profile 的 vNIC 要釘在有那個 VLAN 的上行，不然是 ENM Source Pin Fail。policy 改了，profile 變成 Inconsistent，要重新 Deploy。',
    ],
  },
];
