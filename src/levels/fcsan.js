// 第四章補充：Fibre Channel 的儲存網路 —— 兩個 fabric、VSAN、zoning（zoneset 要 activate）、NPV 與 NPIV、LUN masking
import { makeDevice as D, makeState, cloneState } from '../engine/model.js';
import { mdsSession, pwwnOf, hbaWhy } from '../engine/fc.js';
import { recompute } from '../engine/sim.js';
import { dev } from './util.js';

const typeMds = (s, id, lines) => { const M = mdsSession(() => s.devices[id], () => s); for (const l of ['configure terminal', ...lines, 'end']) { M.exec(l); } recompute(s); };
const pathsOf = (s) => ((s.rt.fc || {}).paths || {}).db || [];
const require0 = (s, h) => hbaWhy(s, s.devices.db, h);
const viaHba = (s, h) => pathsOf(s).filter((p) => p.hba === h);
/** 把某條線切斷之後，主機還看得到幾條路徑 */
const after = (s, cut) => {
  const s2 = cloneState(s);
  s2.cut = {};
  for (const [dv, pid] of cut) { const c = s2.cables.find((x) => (x.a.dev === dv && x.a.port === pid) || (x.b.dev === dv && x.b.port === pid)); if (c) s2.cut[c.id] = true; }
  recompute(s2);
  return pathsOf(s2);
};

export const LEVELS115 = [
  {
    id: 'l222', chapter: 4, title: '新的資料庫伺服器看不到儲存', subtitle: 'Fibre Channel：兩個 fabric、VSAN、zoning、NPV 與 NPIV、LUN masking', tags: ['Fibre Channel', 'zoning', 'VSAN', 'NPV', 'MDS'],
    brief: '新的 Oracle 伺服器 DB-01 上架：兩張 FC HBA，HBA 0 接 Fabric A 的 MDS-A，HBA 1 接 Fabric B 機櫃頂端的 MDS-B-ToR（NPV 模式，上行接核心的 MDS-B）。儲存組已經在陣列上建好 LUN、把兩張 HBA 的 pWWN 加進 igroup；網路組說 zone 也建好了。可是 DB-01 上 multipath -ll 什麼都沒有。DBA 要求兩個 fabric 都要有路徑：任何一邊維護，資料庫都不能停。',
    given: [
      ['DB-01', 'Dell R760，HBA 0 → MDS-A fc1/1（Fabric A）、HBA 1 → MDS-B-ToR fc1/1（Fabric B）'],
      ['陣列', 'NetApp AFF A400：控制器 A、B 各有一個埠在 Fabric A（0g、1g → MDS-A fc1/2、fc1/3）、一個在 Fabric B（0h、1h → MDS-B fc1/2、fc1/3）· LUN 0「ORADATA」1 TB，igroup 已經有 DB-01 的兩張 HBA'],
      ['Fabric A', 'MDS-A（MDS 9148T），VSAN 10 · zone DB01_A、zoneset ZS_FABRIC_A 都建好了'],
      ['Fabric B', 'MDS-B（MDS 9148T，核心）VSAN 20 · MDS-B-ToR（MDS 9132T，NPV 模式），fc1/31 是 NP 上行 → MDS-B fc1/31 · zone DB01_B 已經在生效中的 zoneset 裡'],
      ['規範', '不能用 zone default-zone permit（每台主機都看得到每個目標埠）· MDS-A 生效中的 OLD_BACKUP 是備份主機在用的，要留著'],
    ],
    learn: [
      { t: 'FC 怎麼連起來', d: '主機的 HBA 與陣列的目標埠插上交換器就會登入（FLOGI），拿到一個 FCID，記在 show flogi database。同一個 VSAN、用 ISL 連在一起的交換器組成一個 fabric，共用一份名單（FCNS，show fcns database）。實務上一定是兩個完全分開的 fabric（A、B），每台主機與陣列兩邊各接一條：任何一個 fabric 整個壞掉都還有路。' },
      { t: 'zoning', d: '登入之後誰看得到誰由 zoning 決定：zone 裡放主機的 pWWN 和陣列目標埠的 pWWN，zone 放進 zoneset，zoneset activate 才生效（每個 VSAN 只有一個生效中的 zoneset）。最常見的錯：zone 建好、也加進 zoneset，卻忘了 activate；show zone 看得到，show zoneset active 裡沒有。default-zone permit 等於不分區，大家都看得到大家，正式環境不用。' },
      { t: 'NPV 與 NPIV', d: '機櫃頂端的 MDS 9132T 常常設成 NPV：它不參與 fabric（不佔 domain ID），只是把下面主機的登入用 FDISC 轉給核心交換器。核心交換器那個埠上會有好幾筆登入（NP 埠自己的加上每台主機的），所以核心要 feature npiv。少了它，NP 上行起得來，主機的 FDISC 卻被拒絕：show npv status 的 Server Interfaces 一直是 Waiting for FDISC response。' },
      { t: 'LUN masking', d: 'zoning 讓主機「看得到」陣列，陣列的 LUN masking（igroup）決定它能用哪幾個 LUN。兩者都要對：zoning 對了、igroup 沒有這台主機，multipath -ll 一樣是空的。' },
    ],
    setup() {
      const s = makeState([
        D('fcarray', 'st', { name: 'AFF A400', pos: [0, -9], ip: '10.0.0.20', init(d) { d.luns = [{ id: 0, name: 'ORADATA', gb: 1024, igroup: [] }]; } }),
        D('mds9148t', 'ma', { name: 'MDS-A', host: 'MDS-A', pos: [-7, -4] }),
        D('mds9148t', 'mb', { name: 'MDS-B', host: 'MDS-B', pos: [7, -4] }),
        D('mds9132t', 'mbe', { name: 'MDS-B-ToR', host: 'MDS-B-ToR', pos: [4, 1] }),
        D('fcsrv', 'db', { name: 'DB-01', host: 'db-01', pos: [-1.5, 5], ip: '10.0.0.31' }),
      ], [['db:hba0', 'ma:fc1/1'], ['st:0g', 'ma:fc1/2'], ['st:1g', 'ma:fc1/3'], ['st:0h', 'mb:fc1/2'], ['st:1h', 'mb:fc1/3'], ['db:hba1', 'mbe:fc1/1'], ['mbe:fc1/31', 'mb:fc1/31']]);
      const st = s.devices.st, db = s.devices.db;
      st.luns[0].igroup = [pwwnOf(db, 'hba0'), pwwnOf(db, 'hba1')];
      const W = (d, p) => pwwnOf(s.devices[d], p);
      // Fabric A：舊的 zoneset 生效中；DB01_A 建好了、加進 zoneset，但沒有重新 activate
      typeMds(s, 'ma', ['vsan database', 'vsan 10 name FABRIC-A', 'vsan 10 interface fc1/1', 'vsan 10 interface fc1/2', 'vsan 10 interface fc1/3', 'exit',
        'interface fc1/1-3', 'switchport mode F', 'no shutdown', 'exit',
        'zone name OLD_BACKUP vsan 10', `member pwwn ${W('st', '0g')}`, 'exit', 'zoneset name ZS_FABRIC_A vsan 10', 'member OLD_BACKUP', 'exit', 'zoneset activate name ZS_FABRIC_A vsan 10',
        'zone name DB01_A vsan 10', `member pwwn ${W('db', 'hba0')}`, `member pwwn ${W('st', '0g')}`, `member pwwn ${W('st', '1g')}`, 'exit', 'zoneset name ZS_FABRIC_A vsan 10', 'member DB01_A', 'exit']);
      // Fabric B：核心 MDS-B（少了 feature npiv）與 NPV 的 ToR
      typeMds(s, 'mb', ['vsan database', 'vsan 20 name FABRIC-B', 'vsan 20 interface fc1/2', 'vsan 20 interface fc1/3', 'vsan 20 interface fc1/31', 'exit',
        'interface fc1/2-3', 'switchport mode F', 'no shutdown', 'exit', 'interface fc1/31', 'switchport mode F', 'no shutdown', 'exit',
        'zone name DB01_B vsan 20', `member pwwn ${W('db', 'hba1')}`, `member pwwn ${W('st', '0h')}`, `member pwwn ${W('st', '1h')}`, 'exit', 'zoneset name ZS_FABRIC_B vsan 20', 'member DB01_B', 'exit', 'zoneset activate name ZS_FABRIC_B vsan 20']);
      typeMds(s, 'mbe', ['feature npv', 'vsan database', 'vsan 20 name FABRIC-B', 'vsan 20 interface fc1/1', 'vsan 20 interface fc1/31', 'exit',
        'interface fc1/1', 'switchport mode F', 'no shutdown', 'exit', 'interface fc1/31', 'switchport mode NP', 'no shutdown', 'exit']);
      return s;
    },
    objectives: [
      {
        type: 'check', label: 'Fabric A：DB-01 的 HBA 0 看得到 ORADATA（兩個控制器各一條路徑）',
        test(s) { const n = viaHba(s, 'hba0').length; return n >= 2 || `HBA 0 只有 ${n} 條路徑：${require0(s, 'hba0') || ''}`; },
      },
      {
        type: 'check', label: 'Fabric B：DB-01 的 HBA 1 登入了核心交換器（經過 NPV 的 FDISC）',
        test(s) { const r = Object.values((s.rt.fc || {}).flogi || {}).flat().find((x) => x.pwwn === pwwnOf(dev(s, 'db'), 'hba1')); return !!r || require0(s, 'hba1'); },
      },
      { type: 'check', label: 'DB-01 的 multipath -ll 看到 ORADATA，兩個 fabric 都有路徑', test(s) { const a = viaHba(s, 'hba0').length, b = viaHba(s, 'hba1').length; return (a > 0 && b > 0) || `Fabric A ${a} 條、Fabric B ${b} 條路徑`; } },
      {
        type: 'check', label: '沒有用 default-zone permit（兩個 fabric 都維持 deny），原本生效的 OLD_BACKUP zone 也還在',
        test(s) {
          const az = ((dev(s, 'ma').fc.zoning || {})[10] || {}).active;
          if (!az || !az.zones.OLD_BACKUP) return 'MDS-A 生效中的 zoneset 裡沒有 OLD_BACKUP 了：備份主機看不到儲存。新的 zoneset 會整個取代原本的，原本的 zone 都要留著';
          for (const id of ['ma', 'mb']) for (const [v, z] of Object.entries(dev(s, id).fc.zoning || {})) if (z.permit) return `${dev(s, id).name} 的 VSAN ${v} 開了 zone default-zone permit：每台主機都看得到每個目標埠，改用 zone`; return true; },
      },
      { type: 'check', label: '演練：MDS-A 整台維護，DB-01 照樣看得到 ORADATA（走 Fabric B）', test(s) { const s2 = cloneState(s); s2.down = { ...(s2.down || {}), ma: true }; recompute(s2); return pathsOf(s2).length > 0 || 'MDS-A 一停，DB-01 就沒有任何路徑了'; } },
      { type: 'check', label: '演練：Fabric B 的上行斷了，DB-01 照樣看得到 ORADATA（走 Fabric A）', test(s) { return after(s, [['mbe', 'fc1/31']]).length > 0 || 'Fabric B 的上行一斷，DB-01 就沒有任何路徑了'; } },
    ],
    hints: [
      'DB-01 的終端機：multipath -ll 什麼都沒有，下面寫著兩張 HBA 各自的原因。MDS-A：show zone vsan 10 有 DB01_A，可是 show zoneset active vsan 10 裡沒有 —— zoneset 改了沒有重新 activate。',
      'MDS-A：configure terminal → zoneset activate name ZS_FABRIC_A vsan 10。',
      'MDS-B-ToR：show npv status，Server Interfaces 是 Waiting for FDISC response；MDS-B：show flogi database 的 fc1/31 只有 ToR 自己的那一筆登入，沒有 DB-01。MDS-B 少了 feature npiv（一個 F 埠收好幾筆登入）：configure terminal → feature npiv。',
    ],
    solve(s) {
      typeMds(s, 'ma', ['zoneset activate name ZS_FABRIC_A vsan 10']);
      typeMds(s, 'mb', ['feature npiv']);
    },
    recap: [
      'FC 一定是兩個分開的 fabric，主機與陣列兩邊各接一條。登入 (FLOGI) → 同一個 fabric 的名單 (FCNS) → zoning 決定誰看得到誰 → 陣列的 LUN masking 決定能用哪個 LUN。',
      'zone 與 zoneset 改了要 zoneset activate 才生效；NPV 的邊緣交換器把主機的登入用 FDISC 轉給核心，核心要 feature npiv。',
    ],
  },
];
