// 第四章補充：Cisco UCS —— Fabric Interconnect、服務設定檔、位址集區、vNIC / vHBA 範本、SAN 開機（stateless computing）
import { makeDevice as D, makeState } from '../engine/model.js';
import { mdsSession, pwwnOf } from '../engine/fc.js';
import { recompute } from '../engine/sim.js';
import { iosSession } from '../engine/ios.js';
import { associate } from '../engine/ucs.js';
import { dev } from './util.js';

const typeMds = (s, id, lines) => { const M = mdsSession(() => s.devices[id], () => s); for (const l of ['configure terminal', ...lines, 'end']) M.exec(l); };
const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
const MAC = { eth0: '00:25:b5:0a:00:00', eth1: '00:25:b5:0a:00:01' };
const WWPN = { fc0: '20:00:00:25:b5:0a:00:00', fc1: '20:00:00:25:b5:0a:00:01' };
const spOf = (s) => dev(s, 'fia').ucsm.sps.find((x) => x.name === 'DB-01');

export const LEVELS119 = [
  {
    id: 'l226', chapter: 4, title: '刀鋒壞了一片，資料庫要回來', subtitle: 'Cisco UCS：Fabric Interconnect、服務設定檔、MAC / WWPN 集區、vNIC 範本與 native VLAN、SAN 開機',
    tags: ['UCS', '服務設定檔', 'SAN 開機', 'Fibre Channel', 'VLAN'],
    brief: '資料庫 DB-01 跑在 UCS 的刀鋒 Blade 1/3 上，從 SAN 開機。昨晚 Blade 1/3 的主機板壞了，廠商今天早上把新的刀鋒裝進 Blade 1/4。請讓 DB-01 在 Blade 1/4 上回來：應用伺服器連得到它（VLAN 10）。儲存組交代 zoning 與陣列的 igroup 不要動。另外 DB 團隊趁這次要開複寫網路：DB-01 的 eth1（10.20.0.31）要連得到複寫主機 Replica（VLAN 20），這張網卡在 UCS 裡還沒有設定過。',
    given: [
      ['UCS 網域 UCS-TPE', 'FI-A、FI-B（UCS 6454）· 點 FI 打開「UCS Manager」分頁 · Blade 1/3 接兩台 FI 的 Eth1/3、Blade 1/4 接 Eth1/4'],
      ['服務設定檔 DB-01', 'vNIC eth0（Fabric A，範本 vNIC-APP-A）、eth1（Fabric B，範本 vNIC-REP-B）· vHBA fc0（Fabric A）、fc1（Fabric B）· 開機：SAN 的 LUN 0 · 作業系統：eth0 10.10.0.31、eth1 10.20.0.31'],
      ['上游', 'Nexus-Core：往兩台 FI 的 Eth1/49 是 trunk（VLAN 10、20）· App 10.10.0.20（VLAN 10）· Replica 10.20.0.20（VLAN 20）'],
      ['SAN', 'FI-A 的 fc1/1 → MDS-A（VSAN 10）、FI-B 的 fc1/1 → MDS-B（VSAN 20）· 陣列 AFF A400 的 LUN 0「DB01-BOOT」· zone DB01_A / DB01_B 已經生效'],
      ['規範', '不能改 MDS 的 zoning、不能改陣列的 igroup'],
    ],
    learn: [
      { t: 'Fabric Interconnect 與 UCS Manager', d: '一對 Fabric Interconnect（FI-A、FI-B）是整個 UCS 網域的網路與管理中心：機箱裡的刀鋒經過 IOM 接到兩台 FI，FI 再往上接資料中心的交換器與 SAN。UCS Manager 跑在 FI 上，伺服器、網路、儲存的設定都在這裡做。' },
      { t: '服務設定檔', d: '伺服器的身分 —— 網卡的 MAC、HBA 的 WWPN、走哪些 VLAN 與 VSAN、從哪裡開機 —— 不在硬體上，而在服務設定檔 (service profile) 裡。設定檔通常從範本產生，範本再引用 vNIC / vHBA 範本與位址集區。設定檔關聯到哪一片刀鋒，那一片就是那台伺服器。' },
      { t: '換硬體不改網路', d: '刀鋒壞了，把服務設定檔移到新的那一片：MAC 與 WWPN 跟著設定檔走，交換器的 MAC 表、SAN 的 zoning、陣列的 igroup 都不用改；作業系統在 SAN 的開機 LUN 上，IP 也跟著回來。這就是 stateless computing。' },
      { t: 'end-host mode 與 VLAN', d: 'FI 預設不是一般的交換器：伺服器的流量釘在上行，上行之間不互相轉送、不跑 STP。上行與伺服器埠只帶 LAN cloud 裡有定義的 VLAN：VLAN 要先在 UCS Manager 建立，vNIC 範本才選得到。實體機的作業系統送的封包不加標籤，vNIC 上要把那個 VLAN 設成 native。' },
      { t: 'FC 這一邊', d: 'FI 對 SAN 是 NPV：刀鋒的 vHBA 經過 FI 的 FC 上行，用 FDISC 登入上游的 MDS（MDS 要 feature npiv）。WWPN 由集區分配，zoning 與 igroup 寫的就是這個 WWPN。' },
    ],
    setup() {
      const s = makeState([
        D('ucs6454', 'fia', { name: 'FI-A', host: 'UCS-TPE-A', pos: [-5, -4] }),
        D('ucs6454', 'fib', { name: 'FI-B', host: 'UCS-TPE-B', pos: [5, -4] }),
        D('ucsb200', 'b3', { name: 'Blade 1/3', host: 'blade-1-3', pos: [-2.5, 2] }),
        D('ucsb200', 'b4', { name: 'Blade 1/4', host: 'blade-1-4', pos: [2.5, 2] }),
        D('n93180', 'nx', { name: 'Nexus-Core', pos: [0, -10] }),
        D('rack1u', 'app', { name: 'App', host: 'app', pos: [-6, -14], ip: '10.10.0.20', gw: '' }),
        D('rack1u', 'rep', { name: 'Replica', host: 'replica', pos: [6, -14], ip: '10.20.0.20', gw: '' }),
        D('mds9148t', 'ma', { name: 'MDS-A', host: 'MDS-A', pos: [-11, 0] }),
        D('mds9148t', 'mb', { name: 'MDS-B', host: 'MDS-B', pos: [11, 0] }),
        D('fcarray', 'st', { name: 'AFF A400', pos: [0, 8], init(d) { d.luns = [{ id: 0, name: 'DB01-BOOT', gb: 200, igroup: [WWPN.fc0, WWPN.fc1] }]; } }),
      ], [
        ['b3:eth0', 'fia:Eth1/3'], ['b3:eth1', 'fib:Eth1/3'], ['b4:eth0', 'fia:Eth1/4'], ['b4:eth1', 'fib:Eth1/4'],
        ['fia:Eth1/49', 'nx:Eth1/49'], ['fib:Eth1/49', 'nx:Eth1/50'], ['app:eth0', 'nx:Eth1/1'], ['rep:eth0', 'nx:Eth1/2'],
        ['fia:fc1/1', 'ma:fc1/1'], ['fib:fc1/1', 'mb:fc1/1'], ['st:0g', 'ma:fc1/2'], ['st:0h', 'mb:fc1/2'],
      ]);
      const st = s.devices.st, tgt = { A: pwwnOf(st, '0g'), B: pwwnOf(st, '0h') };
      s.devices.fib.ucsFabric = 'B';
      s.devices.fib.ucsPeer = 'fia';
      s.devices.fia.ucsm = {
        domain: 'UCS-TPE',
        vlans: [{ id: 10, name: 'APP' }],
        vsans: { A: { id: 10, name: 'FABRIC-A' }, B: { id: 20, name: 'FABRIC-B' } },
        pools: { mac: { prefix: '00:25:b5:0a:00', size: 16 }, wwpn: { prefix: '20:00:00:25:b5:0a:00', size: 16 } },
        vnicTpl: [{ name: 'vNIC-APP-A', fabric: 'A', vlans: [10], native: 10 }, { name: 'vNIC-REP-B', fabric: 'B', vlans: [], native: null }],
        vhbaTpl: [{ name: 'vHBA-A', fabric: 'A' }, { name: 'vHBA-B', fabric: 'B' }],
        sps: [{
          name: 'DB-01', tpl: 'SPT-DB',
          vnics: [{ name: 'eth0', tpl: 'vNIC-APP-A' }, { name: 'eth1', tpl: 'vNIC-REP-B' }], vhbas: [{ name: 'fc0', tpl: 'vHBA-A' }, { name: 'fc1', tpl: 'vHBA-B' }],
          boot: [{ vhba: 'fc0', target: tgt.A, lun: 0 }, { vhba: 'fc1', target: tgt.B, lun: 0 }],
          os: { eth0: { ip: '10.10.0.31', mask: '255.255.255.0' }, eth1: { ip: '10.20.0.31', mask: '255.255.255.0' } },
          blade: 'b3', ids: { mac: { ...MAC }, wwpn: { ...WWPN } },
        }],
      };
      s.down = { b3: true }; // 主機板壞了
      typeIn(s, 'nx', ['enable', 'configure terminal', 'vlan 10', 'name APP', 'exit', 'vlan 20', 'name REPL', 'exit',
        'interface ethernet 1/49-50', 'switchport mode trunk', 'switchport trunk allowed vlan 10,20', 'exit',
        'interface ethernet 1/1', 'switchport access vlan 10', 'spanning-tree port type edge', 'exit', 'interface ethernet 1/2', 'switchport access vlan 20', 'spanning-tree port type edge', 'exit', 'end']);
      for (const [id, v, side, t] of [['ma', 10, 'A', 'fc0'], ['mb', 20, 'B', 'fc1']]) {
        typeMds(s, id, ['feature npiv', 'vsan database', `vsan ${v} name FABRIC-${side}`, `vsan ${v} interface fc1/1`, `vsan ${v} interface fc1/2`, 'exit',
          'interface fc1/1-2', 'switchport mode F', 'no shutdown', 'exit',
          `zone name DB01_${side} vsan ${v}`, `member pwwn ${WWPN[t]}`, `member pwwn ${tgt[side]}`, 'exit', `zoneset name ZS_${side} vsan ${v}`, `member DB01_${side}`, 'exit', `zoneset activate name ZS_${side} vsan ${v}`]);
      }
      recompute(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'zone', label: '把 DB-01 的服務設定檔從 Blade 1/3 移到 Blade 1/4 之後，MDS 的 zoning 與陣列的 igroup 要不要改？',
        tip: 'zoning 與 igroup 寫的是 WWPN。WWPN 是誰的：刀鋒的硬體，還是服務設定檔？看 UCS Manager 裡 DB-01 的 vHBA 那一欄。',
        options: [
          { v: 'no', t: '不用改：WWPN 是服務設定檔從集區分到的，跟著設定檔走，換了刀鋒也一樣' },
          { v: 'yes', t: '要改：新的刀鋒有新的 HBA，WWPN 不一樣', why: '一般的伺服器是這樣（WWPN 燒在 HBA 上），UCS 的 WWPN 是服務設定檔的一部分：設定檔移到哪一片，WWPN 就在哪一片。' },
          { v: 'zone', t: '只要改 zoning，igroup 不用', why: 'zoning 與 igroup 寫的是同一個 WWPN：一個要改，另一個也要改。這裡兩個都不用。' },
          { v: 'flogi', t: '要先在 MDS 上清掉舊的 FLOGI', why: '舊的刀鋒沒電，它的登入早就消失了；新的刀鋒用同一個 WWPN 重新登入就好。' },
        ],
        answer: 'no',
        explain: 'MAC、WWPN 都是服務設定檔的一部分，刀鋒只是執行它的硬體。所以換硬體時，交換器、SAN、陣列的設定都不必動 —— 這是 UCS 的 stateless computing。',
      },
      {
        type: 'check', label: '服務設定檔 DB-01 關聯到 Blade 1/4',
        test(s) { const sp = spOf(s); return sp.blade === 'b4' || (sp.blade === 'b3' ? 'DB-01 還關聯在壞掉的 Blade 1/3 上' : 'DB-01 沒有關聯到任何刀鋒'); },
      },
      {
        type: 'check', label: 'Blade 1/4 從 SAN 開機成功（兩個 fabric 都看得到開機 LUN）',
        test(s) { const b = dev(s, 'b4').ucsBoot || {}; return (b.ok && b.paths >= 2) || (b.ok ? `只有 ${b.paths} 條開機路徑：兩個 fabric 都要有` : b.why || 'Blade 1/4 還沒有開機'); },
      },
      {
        type: 'check', label: '沒有動 MDS 的 zoning 與陣列的 igroup（還是原本的 WWPN）',
        test(s) {
          const ig = dev(s, 'st').luns[0].igroup || [];
          if (ig.length !== 2 || !ig.includes(WWPN.fc0) || !ig.includes(WWPN.fc1)) return '陣列的 igroup 被改過了：規範是不要動';
          for (const [id, v, t] of [['ma', 10, 'fc0'], ['mb', 20, 'fc1']]) {
            const z = (dev(s, id).fc.zoning || {})[v];
            if (!z || z.permit) return `${dev(s, id).name} 的 VSAN ${v} 開了 default-zone permit 或沒有 zoning`;
            const act = z.active && Object.values(z.active.zones).flat();
            if (!act || !act.includes(WWPN[t]) || act.length !== 2) return `${dev(s, id).name} 的 zoning 被改過了：規範是不要動`;
          }
          return true;
        },
      },
      { type: 'ping', from: 'app', ip: '10.10.0.31', label: 'App 連得到 DB-01（10.10.0.31，VLAN 10）' },
      { type: 'ping', from: 'rep', ip: '10.20.0.31', label: 'Replica 連得到 DB-01 的複寫網路（10.20.0.31，VLAN 20）' },
    ],
    hints: [
      'FI-A 的 UCS Manager →「設備」：Blade 1/3 沒有電，DB-01 還關聯在它上面。「服務設定檔」把 DB-01 改關聯到 Blade 1/4。',
      '關聯之後 Blade 1/4 會從 SAN 開機（兩條路徑），App 也連得到：MAC 與 WWPN 跟著設定檔走，zoning 與 igroup 都不用動。',
      '複寫網路：「LAN」新增 VLAN 20（REPL），再到 vNIC 範本 vNIC-REP-B 勾 VLAN 20 並設成 native（作業系統的 eth1 不加標籤）。',
    ],
    solve(s) {
      s.answers = { zone: 'no' };
      const dom = s.devices.fia;
      associate(s, dom, 'DB-01', 'b4');
      dom.ucsm.vlans.push({ id: 20, name: 'REPL' });
      Object.assign(dom.ucsm.vnicTpl.find((t) => t.name === 'vNIC-REP-B'), { vlans: [20], native: 20 });
      recompute(s);
    },
    recap: [
      'UCS 的伺服器身分（MAC、WWPN、VLAN、VSAN、開機）在服務設定檔裡：換一片刀鋒，把設定檔移過去，網路與儲存都不用改。',
      'FI 的上行與伺服器埠只帶 LAN cloud 有的 VLAN；實體機的作業系統不加標籤，vNIC 上那個 VLAN 要是 native。FC 那一邊 FI 是 NPV，vHBA 用 FDISC 登入 MDS。',
    ],
  },
];
