// 第四章補充：UCS 的維護時段 —— 升級前的備份（Full state 與 All configuration、Password Encryption Key）、
// 基礎架構韌體的 Auto Install（subordinate 先重開、primary 等 Pending Activities 確認）、vNIC 的 fabric failover 與上游的 trunk、維護政策
import { makeDevice as D, makeState } from '../engine/model.js';
import { recompute, advance, settle } from '../engine/sim.js';
import { iosSession } from '../engine/ios.js';
import { transfer } from '../engine/files.js';
import { runBackup, startInfra, ackPrimary, backupsOn } from '../engine/ucsfw.js';
import { dev } from './util.js';

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
const FROM = '4.2(3h)', TO = '4.3(4c)';
const BK = { host: '10.0.0.50', user: 'ucsbackup', pass: 'Bkup#2026' };
const ucsm = (s) => dev(s, 'fia').ucsm;
/** 這種備份有沒有在升級開始之前做好 */
function backupOk(s, type, label) {
  const u = ucsm(s), list = backupsOn(dev(s, 'bk'), 'UCS-TPE', type), ai = u.fw.ai;
  if (!list.length) return `備份伺服器上沒有 UCS-TPE 的 ${label} 備份`;
  // 先後用流水號比（暫停時間的時候，備份和 Install 可能在同一秒）
  if (ai && !list.some(([, f]) => (f.ucs.seq != null && ai.seq != null ? f.ucs.seq < ai.seq : f.t < ai.at))) return `${label} 備份是升級開始之後才做的：要在 Auto Install 之前`;
  return true;
}

export const LEVELS124 = [
  {
    id: 'l231', chapter: 4, title: '維護時段：先備份，再升級 UCS', subtitle: 'UCS Manager：Full state 與 All configuration 備份、Auto Install、Pending Activities、vNIC 的 fabric failover、維護政策',
    tags: ['UCS', '韌體升級', '備份', 'fabric failover', '維護政策'],
    brief: `今晚是 UCS 網域 UCS-TPE 的維護時段：兩台 Fabric Interconnect 要從 ${FROM} 升級到 ${TO}（infra bundle 已經下載到 FI 上了）。上一次升級時，資料庫 DB-01 斷了十分鐘，這次主管要求：升級前要有可以還原的備份（Full state 與 All configuration 都要，放到備份伺服器），升級的過程 DB-01 與 APP-01 都不能斷。伺服器的韌體下個月才升級，但 default 維護政策先改成要人確認，免得有人改了主機韌體套件，伺服器就立刻重新開機。`,
    given: [
      ['UCS 網域 UCS-TPE', `FI-A（primary）、FI-B · 執行 ${FROM} · mgmt0 10.0.0.11、10.0.0.12 · 點 FI 打開「UCS Manager」→ 韌體、備份`],
      ['服務設定檔', 'DB-01（Blade 1/1）：eth0 走 Fabric A、開了 fabric failover，VLAN 10，10.10.0.31 · APP-01（Blade 1/2）：eth0 走 Fabric B、開了 failover，VLAN 20，10.20.0.21 · 都從本機的磁碟開機'],
      ['上游', 'Nexus-Core：Eth1/49 → FI-A、Eth1/50 → FI-B（trunk）· VLAN 10、20 的閘道 · Monitor 10.10.0.100 一直在 ping 兩台伺服器'],
      ['備份伺服器', `Backup ${BK.host}（SCP）· 帳號 ${BK.user}，密碼 ${BK.pass} · FI 的 mgmt0 與它接在同一台管理用的交換器`],
      ['規範', '升級前先備份；FI 一台一台重開；伺服器的韌體這次不升級'],
    ],
    learn: [
      { t: '四種備份', d: 'Full state 是整個系統的快照（加密的二進位檔），用在災難復原：兩台 FI 都換新的時候，在初始設定選 restore 拿回來。All configuration 是 XML（系統的設定加上服務設定檔、VLAN、集區、政策，不含本機帳號的密碼），用 Import（Merge 或 Replace）匯入到已經在運作的網域。System configuration 只有帳號、角色、locale；Logical configuration 只有服務設定檔、VLAN、VSAN、集區與政策。升級前兩種都要做。' },
      { t: 'Password Encryption Key', d: 'UCS Manager 4.2(3d) 以後，備份之前一定要先設定 Password Encryption Key：備份裡的密碼用它加密，還原到新的 FI 時也要輸入同一把，所以這把 key 要另外妥善保存。' },
      { t: 'Auto Install', d: '基礎架構韌體（Install Infrastructure Firmware）的順序：UCS Manager 先升級，subordinate FI 啟用新版、自己重新開機；它回來之後，primary FI 的重新開機變成 Pending Activities 裡的一項，要有人按 Reboot Now 才會開始。按下去之前，先確認另一台已經完全回來、所有的路徑都在它上面也走得通。' },
      { t: 'FI 重開時，流量去哪裡', d: 'FI 重新開機的十分鐘，那一個 fabric 的 vNIC 沒有路。開了 fabric failover 的 vNIC 改走另一台 FI（同一個 MAC）；沒開的就斷線，除非作業系統自己有另一個 fabric 的網卡做 teaming。改走另一台之後，封包從那台 FI 的上行出去：上游交換器往兩台 FI 的 trunk 要帶一樣的 VLAN，不然平常看不出來，升級那天才斷。' },
      { t: '維護政策', d: '需要重新開機的變更（主機韌體套件換版本、改 vNIC 的 failover 或位置）什麼時候套用，看服務設定檔的維護政策：Immediate 是立刻重新開機（default 的預設值）、User Ack 等使用者在 Pending Activities 確認、Timer Automatic 等排程的時段。伺服器的韌體一定要重新開機才會生效。' },
    ],
    setup() {
      const s = makeState([
        D('ucs6454', 'fia', { name: 'FI-A', host: 'UCS-TPE-A', pos: [-5, -3] }),
        D('ucs6454', 'fib', { name: 'FI-B', host: 'UCS-TPE-B', pos: [5, -3] }),
        D('ucsb200', 'b1', { name: 'Blade 1/1', host: 'db-01', pos: [-2.5, 3] }),
        D('ucsb200', 'b2', { name: 'Blade 1/2', host: 'app-01', pos: [2.5, 3] }),
        D('n93180', 'nx', { name: 'Nexus-Core', pos: [0, -9] }),
        D('rack1u', 'cl', { name: 'Monitor', host: 'monitor', pos: [6, -13], ip: '10.10.0.100', gw: '10.10.0.1', init(d) { d.os = 'linux'; } }),
        D('sw8', 'msw', { name: 'Mgmt Switch', pos: [-11, -8] }),
        D('tower', 'bk', {
          name: 'Backup', host: 'backup', pos: [-14, -12], ip: BK.host, gw: '',
          services: [{ proto: 'tcp', port: 22, name: 'SSH（SCP、SFTP）' }],
          init(d) { d.os = 'linux'; d.files = {}; d.ftpUsers = [{ user: BK.user, pass: BK.pass }]; },
        }),
      ], [
        ['b1:eth0', 'fia:Eth1/1'], ['b1:eth1', 'fib:Eth1/1'], ['b2:eth0', 'fia:Eth1/2'], ['b2:eth1', 'fib:Eth1/2'],
        ['fia:Eth1/49', 'nx:Eth1/49'], ['fib:Eth1/49', 'nx:Eth1/50'], ['cl:eth0', 'nx:Eth1/1'],
        ['fia:mgmt0', 'msw:1'], ['fib:mgmt0', 'msw:2'], ['bk:eth0', 'msw:3'],
      ]);
      s.devices.fib.ucsFabric = 'B';
      s.devices.fib.ucsPeer = 'fia';
      for (const [id, ip] of [['fia', '10.0.0.11'], ['fib', '10.0.0.12']]) { Object.assign(s.devices[id].ifaces.find((i) => i.id === 'mgmt0'), { ip, mask: '255.255.255.0' }); s.devices[id].ucsFw = FROM; }
      for (const id of ['b1', 'b2']) s.devices[id].ucsHostFw = FROM;
      s.devices.fia.ucsm = {
        domain: 'UCS-TPE',
        vlans: [{ id: 10, name: 'DB' }, { id: 20, name: 'APP' }],
        vsans: {},
        pools: { mac: { prefix: '00:25:b5:0b:00', size: 16 } },
        vnicTpl: [{ name: 'vNIC-DB-A', fabric: 'A', vlans: [10], native: 10, failover: true }, { name: 'vNIC-APP-B', fabric: 'B', vlans: [20], native: 20, failover: true }],
        vhbaTpl: [],
        sps: [
          { name: 'DB-01', tpl: 'SPT-DB', vnics: [{ name: 'eth0', tpl: 'vNIC-DB-A' }], vhbas: [], localBoot: true, os: { eth0: { ip: '10.10.0.31', mask: '255.255.255.0', gw: '10.10.0.1' } }, blade: 'b1', ids: { mac: { eth0: '00:25:b5:0b:00:00' }, wwpn: {} } },
          { name: 'APP-01', tpl: 'SPT-APP', vnics: [{ name: 'eth0', tpl: 'vNIC-APP-B' }], vhbas: [], localBoot: true, os: { eth0: { ip: '10.20.0.21', mask: '255.255.255.0', gw: '10.20.0.1' } }, blade: 'b2', ids: { mac: { eth0: '00:25:b5:0b:00:01' }, wwpn: {} } },
        ],
        fw: { avail: [FROM, TO], infra: FROM, ai: null, log: [] },
        lead: 'A',
        hostFw: { name: 'default', ver: FROM },
        maint: 'immediate',
        pending: [],
        backup: { pek: false, jobs: [] },
        watch: { from: 'cl' },
        outages: [],
      };
      typeIn(s, 'nx', ['enable', 'configure terminal', 'feature interface-vlan', 'vlan 10', 'name DB', 'exit', 'vlan 20', 'name APP', 'exit',
        'interface vlan 10', 'no shutdown', 'ip address 10.10.0.1/24', 'exit', 'interface vlan 20', 'no shutdown', 'ip address 10.20.0.1/24', 'exit',
        'interface ethernet 1/49', 'switchport mode trunk', 'switchport trunk allowed vlan 10,20', 'spanning-tree port type edge trunk', 'exit',
        'interface ethernet 1/50', 'switchport mode trunk', 'switchport trunk allowed vlan 20', 'spanning-tree port type edge trunk', 'exit', // 往 FI-B 的 trunk 少了 VLAN 10：平常 DB-01 走 FI-A，看不出來
        'interface ethernet 1/1', 'switchport access vlan 10', 'spanning-tree port type edge', 'exit', 'end']);
      recompute(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'restore', label: '如果兩台 FI 同時壞掉、換了兩台新的，要用哪一種備份把整個 UCS 網域還原回來？',
        tip: '想想每一種備份是在什麼時候、用什麼方式還原：Import 要有一個已經在運作的網域。',
        options: [
          { v: 'full', t: 'Full state：在新 FI 的初始設定（console）選 restore，從備份伺服器拿回整個系統' },
          { v: 'all', t: 'All configuration：用 UCS Manager 的 Import（Replace）匯入', why: 'Import 要先有一個設定好、在運作的網域才能做；All configuration 也不含本機帳號的密碼。它適合把設定搬到別的網域，或救回誤刪的設定。' },
          { v: 'logical', t: 'Logical configuration：服務設定檔都在裡面就夠了', why: 'Logical 只有服務設定檔、VLAN、集區與政策，沒有系統的設定（管理位址、帳號、叢集）。' },
          { v: 'none', t: '不用備份：伺服器的身分都在服務設定檔裡', why: '服務設定檔就存在 FI 的 UCS Manager 裡：兩台 FI 都壞了，它們也一起不見。' },
        ],
        answer: 'full',
        explain: 'Full state 是災難復原用的：新的 FI 在初始設定時選 restore，從 SCP / FTP / TFTP 伺服器拿回整個系統。All configuration 用來匯入到已經在運作的網域。兩種都要做，Password Encryption Key 也要另外保存。',
      },
      { type: 'check', label: '升級前，備份伺服器上有 UCS-TPE 的 Full state 備份', test: (s) => backupOk(s, 'full-state', 'Full state') },
      { type: 'check', label: '升級前，備份伺服器上有 UCS-TPE 的 All configuration 備份', test: (s) => backupOk(s, 'config-all', 'All configuration') },
      { type: 'check', label: 'default 維護政策改成 User Ack（主機韌體套件改了，伺服器不會立刻重新開機），主機韌體套件維持原來的版本', test: (s) => ucsm(s).hostFw && ucsm(s).hostFw.ver !== FROM ? `主機韌體套件 ${ucsm(s).hostFw.name} 改成 ${ucsm(s).hostFw.ver} 了：伺服器的韌體這次不升級，改回 ${FROM}` : ucsm(s).maint === 'user-ack' || `default 維護政策是 ${ucsm(s).maint === 'immediate' ? 'Immediate：改了主機韌體套件，伺服器會立刻重新開機' : ucsm(s).maint}` },
      {
        type: 'check', label: `兩台 FI 都升級到 ${TO}（Auto Install 完成）`,
        test(s) {
          const u = ucsm(s), ai = u.fw.ai, bad = ['fia', 'fib'].filter((id) => dev(s, id).ucsFw !== TO);
          if (!ai) return '還沒有開始 Auto Install（韌體 → Install Infrastructure Firmware）';
          if (ai.step === 'ack') return 'FI-B 已經升級好了：primary 的重新開機在 Pending Activities 等待確認';
          if (ai.step !== 'done') return 'Auto Install 還在進行：FI 重新開機要大約十分鐘（讓時間往前走）';
          return !bad.length || `${bad.map((id) => dev(s, id).name).join('、')} 還不是 ${TO}`;
        },
      },
      {
        type: 'check', label: '升級的過程 Monitor 監看 DB-01、APP-01 都沒有斷過',
        test(s) {
          const u = ucsm(s), o = u.outages || [];
          if (o.length) return `${o[0].sp}（${o[0].ip}）在 ${o[0].during} 重新開機的期間斷線：${o[0].why}${o.length > 1 ? `（一共 ${o.length} 次）` : ''}。要重來的話按「重置」`;
          return (u.fw.ai && u.fw.ai.step === 'done') || '升級還沒有完成';
        },
      },
      { type: 'ping', from: 'cl', ip: '10.10.0.31', label: 'Monitor 連得到 DB-01（10.10.0.31）' },
      { type: 'ping', from: 'cl', ip: '10.20.0.21', label: 'Monitor 連得到 APP-01（10.20.0.21）' },
    ],
    hints: [
      'FI-A 的 UCS Manager →「備份」：先設定 Password Encryption Key，再做 Full state 與 All configuration 兩種備份（SCP 到 10.0.0.50，帳號 ucsbackup）。備份伺服器的「檔案」看得到。',
      '「韌體」：default 維護政策改成 User Ack。然後 Install Infrastructure Firmware 選 4.3(4c)：FI-B（subordinate）先重新開機，APP-01 的 eth0 failover 到 FI-A。',
      '按 Reboot Now 之前想一想：FI-A 重開的時候，DB-01 的 eth0 會 failover 到 FI-B，從 FI-B 的上行出去。Nexus-Core 往 FI-B 的 Eth1/50 有沒有帶 VLAN 10？（show interface trunk）',
      'Nexus-Core：interface ethernet 1/50、switchport trunk allowed vlan add 10。確認之後再到 Pending Activities 按 Reboot Now，讓時間走到 FI-A 回來。',
    ],
    solve(s) {
      s.answers = { restore: 'full' };
      typeIn(s, 'nx', ['enable', 'configure terminal', 'interface ethernet 1/50', 'switchport trunk allowed vlan add 10', 'end']);
      const dom = dev(s, 'fia'), u = dom.ucsm;
      u.backup.pek = true;
      settle(s);
      runBackup(s, dom, { type: 'full-state', ...BK }, transfer);
      runBackup(s, dom, { type: 'config-all', ...BK }, transfer);
      u.maint = 'user-ack';
      advance(s, 1);
      startInfra(s, dom, TO);
      advance(s, 1);
      advance(s, 620);
      ackPrimary(s, dom);
      advance(s, 1);
      advance(s, 620);
      settle(s);
    },
    recap: [
      '升級前做 Full state（災難復原，新 FI 的初始設定選 restore）與 All configuration（Import 到在運作的網域）兩種備份；4.2(3d) 以後要先設 Password Encryption Key。',
      'Auto Install：subordinate 先自己重開，primary 等 Pending Activities 確認。按 Reboot Now 之前，確認另一台 FI 回來了，而且 failover 過去的 vNIC 在它的上行也走得通 —— 上游往兩台 FI 的 trunk 要帶一樣的 VLAN。',
      '主機韌體套件換版本一定要重新開機：default 維護政策是 Immediate 時會立刻重開，改成 User Ack 才能排在維護時段。',
    ],
  },
];
