// 第二十一章補充：Nexus 自己的自動化 — scheduler（feature scheduler）、設備上的 Python（cli / clid）、Bash 與 guest shell
import { cloneState, makeDevice as D, makeState } from '../engine/model.js';
import { iosSession } from '../engine/ios.js';
import { configFile, ensureFlash } from '../engine/files.js';
import { recompute, settle } from '../engine/sim.js';
import { nxExpand, nxSplit, nxStamp, planRt, schedLog, schedOn } from '../engine/nxsched.js';
import { putScript } from '../engine/nxshell.js';
import { runPyFile } from '../engine/python.js';
import { dev } from './util.js';

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
const cfg = (s, id, lines) => typeIn(s, id, ['enable', 'configure terminal', ...lines, 'end', 'copy running-config startup-config']);
const l3 = (port, ip) => [`interface ${port}`, 'no switchport', `ip address ${ip}`, 'no shutdown', 'exit'];
const nbr = (ip, as) => [`neighbor ${ip}`, `remote-as ${as}`, 'address-family ipv4 unicast', 'exit', 'exit'];

const BK = '10.99.0.50', F = 'bgpcheck.py', OLD = 24, GOLD = 'golden-leaf1.cfg';
const SCRIPT = `# BGP 鄰居檢查：有鄰居不是 Established 就寫一筆紀錄（Syslog 會送到網管中心）
# 從台中機房複製過來的，那邊每台 Leaf 都接兩台 Spine
import json
import syslog
from cli import *

data = json.loads(clid("show ip bgp summary"))
vrf = data["TABLE_vrf"]["ROW_vrf"]
saf = vrf["TABLE_af"]["ROW_af"]["TABLE_saf"]["ROW_saf"]
rows = saf["TABLE_neighbor"]["ROW_neighbor"]

down = 0
for n in rows:
    if n["state"] != "Established":
        down += 1
        syslog.syslog(3, "BGP neighbor " + n["neighborid"] + " is " + n["state"])
print("checked", len(rows), "neighbors,", down, "down")
`;
const FIXED = SCRIPT.replace('\ndown = 0\n', '\nif isinstance(rows, dict):   # 只有一個鄰居的時候 ROW_ 是 dict，不是 list\n    rows = [rows]\n\ndown = 0\n');

const day = (d) => Date.UTC(2026, 0, d, 2, 0, 0);
/** 有設時間的排程（每天跑的）裡，會把設定送到 TFTP 伺服器的工作：[{ plan, job, lines }] */
function backups(d, daily = true) {
  const s = schedOn(d) ? d.sched || {} : {}, o = [];
  for (const [plan, p] of Object.entries(s.plans || {})) {
    if (daily && !(p.time && p.time.t === 'daily')) continue;
    for (const job of p.jobs || []) {
      const lines = ((s.jobs || {})[job] || []).flatMap(nxSplit);
      if (lines.some((l) => /^copy\s+run\S*\s+tftp:/i.test(l) || /^copy\s+bootflash:\S+\s+tftp:/i.test(l))) o.push({ plan, job, lines, time: p.time });
    }
  }
  return o;
}
/** 這個工作在某一天會寫到伺服器上的檔名 */
function namesAt(d, lines, ms) {
  const V = { SWITCHNAME: d.host || d.name, TIMESTAMP: nxStamp(ms) }, o = [];
  for (const raw of lines) {
    const l = nxExpand(raw, V), v = /^cli\s+var\s+name\s+(\S+)\s+(.+)$/i.exec(l), c = /^copy\s+\S+\s+tftp:\/\/[^/\s]+\/(\S+)/i.exec(l);
    if (v) V[v[1]] = v[2].trim();
    if (c) o.push(c[1]);
  }
  return o;
}
const LEAVES = ['l1', 'l2'];

export const LEVELS125 = [
  {
    id: 'l232', kbDrop: ['ucs-ops'], pasteWait: 600, chapter: 21, title: '每天凌晨兩點的備份', subtitle: 'NX-OS 的 scheduler、設備上的 Python（cli 與 clid）、Bash 與 guest shell',
    tags: ['NX-OS', 'scheduler', 'Python', 'Bash', 'guest shell', '備份', 'TFTP'],
    brief: `上個月 Leaf-2 換了主機板，要還原設定的時候才發現：備份伺服器上根本沒有它的檔案，Leaf-1 的也沒有。兩台交換器上都設了排程，也沒有人看過它有沒有成功。這一次要把備份做到真的可以用：兩台 Leaf 每天凌晨把 running-config 送到備份伺服器，檔名看得出是哪一台、哪一天。順便把另外兩件交接的工作做完：Leaf-1 的 bootflash 上有 ${OLD} 個過期的備份檔要清掉，還有一支檢查 BGP 鄰居的 Python 腳本，在台中機房好好的，搬到這裡一執行就出錯。`,
    given: [
      ['備份伺服器', `TFTP ${BK}，接在帶外管理網路 10.99.0.0/24（兩台 Leaf 的 mgmt0，vrf management）`],
      ['備份的規範', '每天 02:00 – 04:00 之間跑一次（time daily）；檔名要有交換器的名稱與時間，不能蓋掉別台或前一天的'],
      ['BGP 檢查', `Leaf-1 的 bootflash:${F}（「Python」分頁可以編輯與執行）；至少每 10 分鐘自動跑一次，鄰居斷掉就寫一筆 Syslog`],
      ['要清掉的檔案', `Leaf-1 的 bootflash 上 2024 年的 backup-2024….cfg，一共 ${OLD} 個；${GOLD} 是標準設定，要留著`],
      ['Underlay', 'Spine-1 AS 65000（10.0.1.0 往 Leaf-1、10.0.1.2 往 Leaf-2）· Leaf-1 AS 65101 · Leaf-2 AS 65102'],
    ],
    learn: [
      { t: 'NX-OS 的 scheduler', d: '先 feature scheduler。分成兩個部分：job 是「做什麼」（scheduler job name，底下一行一個指令），schedule 是「什麼時候做」（scheduler schedule name，底下放 job name 與 time）。time 有 daily 02:00、weekly、monthly，以及 start now repeat 0:0:10（從現在開始，每 10 分鐘一次）。沒有預設的時間：schedule 裡只有 job、沒有 time，就永遠不會執行。' },
      { t: '排程執行的時候，旁邊沒有人', d: '工作是不互動的：指令停下來問問題，就沒有人可以回答。Nexus 的 copy 沒有寫 vrf 的話一定會問 Enter vrf，手動打的時候你順手回答 management，放進排程就每天失敗。每一項都要寫在指令裡：copy running-config tftp://… vrf management。同樣的道理，scp 要密碼、reload 要確認，都不能放進去。' },
      { t: '檔名用變數', d: '$(SWITCHNAME) 是交換器的名稱、$(TIMESTAMP) 是執行當下的時間（2026-01-05-02.00.00）。同一段設定貼到每一台都對，也不會每天蓋掉前一天的檔案：設定被改壞兩天之後才發現，還找得到三天前的那一份。' },
      { t: '怎麼知道它有沒有成功', d: 'show scheduler schedule 看上一次什麼時候跑、每個 job 是 Success (0) 還是 Failed (1)；show scheduler logfile 看當時每一個指令印了什麼。不用等到半夜：另外建一個 schedule 放同一個 job，time start now repeat 0:0:5 馬上跑一次，看完再把它刪掉。最後還是要到伺服器上看檔案在不在。job 定義好就不能改，要 no scheduler job name 刪掉重建。' },
      { t: '設備上的 Python', d: 'python bootflash:x.py 直接在交換器上執行。cli("show …") 拿到的是文字；clid("show …") 拿到的是 JSON 字串，json.loads 之後一層一層取（TABLE_ 是表格、ROW_ 是一列一列）。有一個很常踩到的地方：只有一筆的時候 ROW_ 是一個 dict，兩筆以上才是 list。用 for 走訪 dict 拿到的是鍵（字串），所以會看到 TypeError: string indices must be integers。' },
      { t: 'Bash 和 guest shell', d: 'feature bash-shell 之後，run bash 進到交換器自己的 Linux：可以看 Linux 的檔案與程序，sudo su 是真的 root，弄壞的就是這台交換器。guestshell 是另外一個隔離的 Linux 容器：有自己的檔案系統與套件（pip、dnf），CPU 與記憶體有上限，裡面的 root 不是交換器的 root。要裝東西、跑別人的工具，用 guest shell。兩邊都看得到 /bootflash，一次處理很多檔案時（rm /bootflash/backup-2024*）比在 CLI 一個一個刪方便。' },
    ],
    setup() {
      const s = makeState([
        D('n9332', 's1', { name: 'Spine-1', pos: [0, -9] }),
        D('n93180', 'l1', { name: 'Leaf-1', pos: [-7, -3] }),
        D('n93180', 'l2', { name: 'Leaf-2', pos: [7, -3] }),
        D('sw8', 'oob', { name: 'SW-OOB', pos: [0, 1.5] }),
        D('tower', 'bk', { name: '備份伺服器', host: 'backup-01', pos: [-6, 6], ip: BK, gw: '', services: [{ proto: 'udp', port: 69, name: 'TFTP' }] }),
        D('laptop', 'nb', { name: '工程師的筆電', pos: [6, 6], ip: '10.99.0.60', gw: '' }),
      ], [
        ['s1:Eth1/1', 'l1:Eth1/49'], ['s1:Eth1/2', 'l2:Eth1/49'],
        ['l1:mgmt0', 'oob:1'], ['l2:mgmt0', 'oob:2'], ['s1:mgmt0', 'oob:3'], ['bk:eth0', 'oob:4'], ['nb:eth0', 'oob:5'],
      ]);
      recompute(s);
      s.devices.bk.files = {};
      const mg = (n) => ['interface mgmt0', 'vrf member management', `ip address 10.99.0.${n}/24`, 'exit'];
      cfg(s, 's1', [...mg(1), 'feature bgp', ...l3('Ethernet1/1', '10.0.1.0/31'), ...l3('Ethernet1/2', '10.0.1.2/31'),
        'router bgp 65000', 'router-id 10.255.0.1', 'address-family ipv4 unicast', 'exit', ...nbr('10.0.1.1', 65101), ...nbr('10.0.1.3', 65102)]);
      const leaf = (id, n, sched) => cfg(s, id, [...mg(10 + n), 'feature bgp', 'feature interface-vlan', 'vlan 10', 'name SERVERS', 'exit', 'interface Vlan10', `ip address 10.1.${n}.1/24`, 'no shutdown', 'exit',
        'interface loopback0', `ip address 10.255.1.${n}/32`, 'exit', ...l3('Ethernet1/49', `10.0.1.${n * 2 - 1}/31`),
        `router bgp 6510${n}`, `router-id 10.255.1.${n}`, 'address-family ipv4 unicast', `network 10.255.1.${n}/32`, 'exit', ...nbr(`10.0.1.${n * 2 - 2}`, 65000), 'exit',
        `logging server ${BK} 5 use-vrf management`, 'feature scheduler', ...sched]);
      // Leaf-1：時間有設，copy 沒有寫 vrf（每天停在 Enter vrf）
      leaf('l1', 1, ['scheduler job name BACKUP', `copy running-config tftp://${BK}/leaf-1.cfg`, 'exit', 'scheduler schedule name NIGHTLY', 'job name BACKUP', 'time daily 02:00', 'exit']);
      // Leaf-2：從 Leaf-1 複製過來的，檔名沒有改；排程沒有設時間
      leaf('l2', 2, ['scheduler job name BACKUP', `copy running-config tftp://${BK}/leaf-1.cfg vrf management`, 'exit', 'scheduler schedule name NIGHTLY', 'job name BACKUP', 'exit']);
      const d = s.devices.l1;
      ensureFlash(d);
      const lines = [`hostname ${d.name}`, '!', '（2024 年的設定）'];
      for (let k = 0; k < OLD; k++) d.flash.files[`backup-2024${String(1 + Math.floor(k / 2)).padStart(2, '0')}${k % 2 ? '15' : '01'}.cfg`] = configFile(lines, -1);
      d.flash.files[GOLD] = configFile([`hostname ${d.name}`, '!', 'feature bgp', 'feature interface-vlan'], -1);
      putScript(d, F, SCRIPT);
      recompute(s);
      // 前三天的紀錄：每天兩點都跑了，每天都失敗
      const ask = ['`copy running-config tftp://' + BK + '/leaf-1.cfg`', "Enter vrf (If no input, current vrf 'default' is considered):"];
      const R = (s.dyn.sched ||= {}), r1 = (R.l1 ||= { plans: {}, log: [] }), p = (r1.plans.NIGHTLY ||= { count: 0, st: {}, at: null });
      Object.assign(p, { last: day(5) - 86400000, done: day(4) + 1000, count: 41, st: { BACKUP: 1 } });
      r1.log = [2, 3, 4].map((n) => ({ job: 'BACKUP', plan: 'NIGHTLY', user: 'admin', at: day(n) + 1000, clock: -1, rc: 1, out: ask.slice() }));
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'why', label: 'Leaf-1 的備份：手動打同一個指令會成功，放進排程卻每天都是 Failed (1)。為什麼？',
        tip: 'Leaf-1 的 CLI：show scheduler schedule 看上一次的結果，show scheduler logfile 看它停在哪裡。',
        options: [
          { v: 'time', t: '交換器的時鐘不準，凌晨兩點沒有真的執行', why: '紀錄檔裡每天 02:00 都有一筆，Execution count 也一直增加：時間到了，它有執行。' },
          { v: 'ask', t: 'copy 沒有寫 vrf，它停下來問 Enter vrf；手動的時候人會回答，排程執行的時候沒有人' },
          { v: 'srv', t: '備份伺服器晚上沒有開，TFTP 連不上', why: '連不上的話，輸出會有 Trying to connect to tftp server。這裡的輸出停在 Enter vrf，連要從哪個 VRF 出去都還沒決定，還沒有開始連線。' },
          { v: 'priv', t: '排程用的帳號權限不夠，不能執行 copy', why: '排程用建立它的帳號（User Name : admin，network-admin）執行。權限不夠會印 % Permission denied，不是停在一個問題上。' },
        ],
        answer: 'ask',
        explain: '排程的工作是不互動的。要問的每一項都先寫在指令裡：copy running-config tftp://10.99.0.50/… vrf management。',
      },
      {
        type: 'check', label: '兩台 Leaf 都有每天 02:00 – 04:00 執行的備份排程（time daily）',
        test(s) {
          for (const id of LEAVES) {
            const d = dev(s, id), any = backups(d, false), list = backups(d);
            if (!schedOn(d)) return `${d.name} 沒有啟用 feature scheduler`;
            if (!any.length) return `${d.name} 沒有任何排程會把 running-config 送到 TFTP 伺服器（schedule 裡要有 job name，而且那個 job 要存在）`;
            if (!list.length) return any.some((x) => !x.time) ? `${d.name} 的排程 ${any.find((x) => !x.time).plan} 沒有設 time：scheduler 沒有預設的時間，它永遠不會執行` : `${d.name} 的備份不是每天跑的（time daily <HH:MM>）`;
            const bad = list.find((x) => x.time.h * 60 + x.time.m < 120 || x.time.h * 60 + x.time.m > 240);
            if (bad) return `${d.name} 的排程 ${bad.plan} 是每天 ${bad.time.h}:${String(bad.time.m).padStart(2, '0')}，規範是 02:00 – 04:00 之間`;
          }
          return true;
        },
      },
      {
        type: 'check', label: '檔名看得出是哪一台、哪一天：不會蓋掉另一台的，也不會蓋掉前一天的',
        test(s) {
          const seen = {};
          for (const id of LEAVES) {
            const d = dev(s, id), list = backups(d);
            if (!list.length) return `${d.name} 還沒有每天執行的備份`;
            for (const x of list) for (const n of [5, 6]) for (const f of namesAt(d, x.lines, day(n))) {
              const k = `${d.name} 1/${n}`;
              if (seen[f]) return seen[f].id === id ? `${d.name} 每天都寫同一個檔名 ${f}：今天的會蓋掉昨天的（用 $(TIMESTAMP)）` : `${d.name} 和 ${seen[f].name} 寫的是同一個檔名 ${f}：後跑的會蓋掉先跑的（用 $(SWITCHNAME)）`;
              seen[f] = { id, name: d.name, k };
              if (!f.toLowerCase().includes(d.name.toLowerCase())) return `${d.name} 的備份檔叫 ${f}，看不出是哪一台的`;
            }
          }
          return true;
        },
      },
      {
        type: 'check', label: '排程真的成功過：備份伺服器上有兩台 Leaf 的設定檔',
        test(s) {
          for (const id of LEAVES) {
            const d = dev(s, id), jobs = new Set(backups(d).map((x) => x.job));
            if (!jobs.size) return `${d.name} 還沒有每天執行的備份`;
            const log = schedLog(s, d).filter((e) => jobs.has(e.job));
            const fine = log.filter((e) => !e.rc && e.out.some((l) => /tftp:/.test(l)));
            if (!fine.length) return log.length ? `${d.name} 的 job ${log.at(-1).job} 上一次執行是 Failed：show scheduler logfile 看它印了什麼` : `${d.name} 的備份工作還沒有執行過：另外建一個 schedule 放同一個 job，time start now repeat 0:0:5 馬上跑一次（不用等到半夜）`;
            if (!Object.values(dev(s, 'bk').files || {}).some((f) => f.lines && f.lines.some((l) => l.trim() === `hostname ${d.host || d.name}`))) return `備份伺服器上沒有 ${d.name} 的設定檔`;
          }
          return true;
        },
      },
      {
        type: 'check', label: `Leaf-1 的 bootflash 上 2024 年的 ${OLD} 個備份檔都清掉了，其他檔案都還在`,
        test(s) {
          const d = dev(s, 'l1'), f = (d.flash || {}).files || {}, left = Object.keys(f).filter((n) => /^backup-2024/.test(n));
          for (const n of [d.fw.image, GOLD, F]) if (!f[n]) return `${n} 不見了：它不是要清掉的檔案${n === GOLD ? '（rm *.cfg 會把它一起刪掉）' : ''}`;
          return left.length ? `還有 ${left.length} 個（例如 ${left[0]}）` : true;
        },
      },
      {
        type: 'check', label: `${F} 在這裡也能用：鄰居都正常時不出聲，鄰居斷掉就寫一筆紀錄`,
        test(s) {
          const has = ((dev(s, 'l1').flash || {}).files || {})[F];
          if (!has) return `Leaf-1 的 bootflash 上沒有 ${F}`;
          const try1 = (c) => { const b = ((c.dyn.log || {}).l1 || []).length, r = runPyFile(c, 'l1', F, { quiet: true }); return { r, log: ((c.dyn.log || {}).l1 || []).slice(b).map((x) => x.line || x.text || String(x)) }; };
          const a = cloneState(s);
          recompute(a);
          const x = try1(a);
          if (x.r.rc) return `在 Leaf-1 上執行會出錯：${x.r.exc || '結束代碼 ' + x.r.rc}`;
          const peers = (((dev(s, 'l1').rt || {}).bgp || {}).peers || []);
          if (!peers.length || peers.some((p) => p.state !== 'Established')) return 'Leaf-1 往 Spine-1 的 BGP 沒有建立起來';
          if (x.log.length) return '鄰居都正常，它卻寫了紀錄';
          const b = cloneState(s);
          b.devices.s1.ifaces.find((i) => i.id === 'Eth1/1').shut = true;
          recompute(b); settle(b);
          const y = try1(b);
          if (y.r.rc) return `鄰居斷掉的時候執行會出錯：${y.r.exc || '結束代碼 ' + y.r.rc}`;
          return y.log.some((l) => l.includes('10.0.1.0')) ? true : '把往 Spine-1 的線斷掉再執行一次，它沒有寫出是哪個鄰居 (10.0.1.0) 斷了';
        },
      },
      {
        type: 'check', label: `Leaf-1 至少每 10 分鐘自動跑一次 ${F}，而且上一次是成功的`,
        test(s) {
          const d = dev(s, 'l1'), S = schedOn(d) ? d.sched || {} : {};
          let why = `沒有任何工作會執行 ${F}（job 裡放 python bootflash:${F}）`;
          for (const [name, p] of Object.entries(S.plans || {})) {
            const job = (p.jobs || []).find((j) => ((S.jobs || {})[j] || []).some((l) => new RegExp(`^python3?\\s+bootflash:/*${F.replace('.', '\\.')}\\b`, 'i').test(l.trim())));
            if (!job) continue;
            if (!p.time) { why = `排程 ${name} 沒有設 time`; continue; }
            if (p.time.t !== 'start' || !(p.time.every > 0) || p.time.every > 600) { why = `排程 ${name} 沒有每 10 分鐘以內重複一次（time start now repeat 0:0:10）`; continue; }
            const r = planRt(s, d, name);
            if (!r || !r.st || !(job in r.st)) { why = `排程 ${name} 還沒有執行過`; continue; }
            if (r.st[job]) { why = `排程 ${name} 上一次執行 ${job} 是 Failed：show scheduler logfile 看 Traceback`; continue; }
            return true;
          }
          return why;
        },
      },
      {
        type: 'ask', id: 'where', label: '資安部門有一個檢查憑證的 Python 工具，要用 pip 裝三個套件，想直接在 Leaf-1 上跑。裝在哪裡？',
        tip: '想一下：裝壞了、或是它吃掉太多記憶體的時候，會影響到誰？',
        options: [
          { v: 'bash', t: 'run bash，sudo su 之後用 pip 裝在交換器自己的 Linux', why: 'Bash 裡的 root 就是這台交換器的 root：套件和 NX-OS 自己的程式放在同一個系統裡，裝壞了影響的是轉送流量的那台設備。' },
          { v: 'nxpy', t: '放進 bootflash，用 python bootflash:tool.py 執行', why: '交換器內建的 Python 只有標準的模組和 cli，沒有要裝的那三個套件，也不該替它加。' },
          { v: 'gs', t: 'guest shell：隔離的 Linux 容器，有自己的套件，CPU 與記憶體有上限' },
          { v: 'no', t: '交換器上不可能裝任何套件，只能放在外面的伺服器', why: '可以裝：guest shell 就是為了這個做的（放在外面的伺服器也是好選擇，但不是「不可能」）。' },
        ],
        answer: 'gs',
        explain: 'guest shell 有自己的檔案系統、套件與使用者，資源有上限，裡面的 root 也不是交換器的 root；用 dohost "show …" 可以下 NX-OS 的指令，chvrf management 換到管理網路。',
      },
    ],
    hints: [
      'Leaf-1：show scheduler schedule 是 Failed (1)，show scheduler logfile 停在 Enter vrf。Leaf-2：show scheduler schedule 是 Yet to be executed，Schedule Type 是 None：它沒有設時間；show scheduler job 看它寫到哪個檔名。',
      `job 不能改，刪掉重建：no scheduler job name BACKUP → scheduler job name BACKUP → copy running-config tftp://${BK}/$(SWITCHNAME)-$(TIMESTAMP).cfg vrf management → exit。Leaf-2 還要 scheduler schedule name NIGHTLY → time daily 02:30。`,
      '馬上試一次：scheduler schedule name TEST → job name BACKUP → time start now repeat 0:0:5。看 show scheduler logfile 與備份伺服器的「檔案」分頁，成功了再 no scheduler schedule name TEST。',
      `清檔案：feature bash-shell → run bash rm /bootflash/backup-2024*（先用 run bash ls /bootflash/backup-2024* 看會刪到哪些；不要用 *.cfg，${GOLD} 要留著）。`,
      `${F}：Leaf-1 只有一個鄰居，ROW_neighbor 是一個 dict 而不是 list。在 for 之前加：if isinstance(rows, dict): rows = [rows]。在「Python」分頁改好、執行成功，再放進排程：scheduler job name BGPCHECK → python bootflash:${F}；time start now repeat 0:0:10。`,
    ],
    solve(s) {
      const job = ['no scheduler job name BACKUP', 'scheduler job name BACKUP', `copy running-config tftp://${BK}/$(SWITCHNAME)-$(TIMESTAMP).cfg vrf management`, 'exit'];
      const test = ['scheduler schedule name TEST', 'job name BACKUP', 'time start now repeat 0:0:5', 'exit'];
      dev(s, 'l1').flash.files[F] = { ...dev(s, 'l1').flash.files[F], lines: FIXED.replace(/\n$/, '').split('\n') };
      cfg(s, 'l1', [...job, ...test, 'feature bash-shell', 'scheduler job name BGPCHECK', `python bootflash:${F}`, 'exit', 'scheduler schedule name BGPCHECK', 'job name BGPCHECK', 'time start now repeat 0:0:10', 'exit']);
      cfg(s, 'l2', [...job, 'scheduler schedule name NIGHTLY', 'time daily 02:30', 'exit', ...test]);
      typeIn(s, 'l1', ['enable', 'run bash rm /bootflash/backup-2024*']);
      recompute(s);
      for (const id of LEAVES) cfg(s, id, ['no scheduler schedule name TEST']);
      recompute(s);
      s.answers = { ...s.answers, why: 'ask', where: 'gs' };
    },
    recap: [
      'NX-OS 的 scheduler：job 是做什麼、schedule 是什麼時候；沒有設 time 的 schedule 永遠不會執行，job 定義好之後要刪掉重建才能改。',
      '排程執行的時候沒有人回答問題：copy 要寫 vrf management，檔名用 $(SWITCHNAME) 與 $(TIMESTAMP)。',
      '設好之後馬上用一個臨時的 schedule 試跑，看 show scheduler logfile，再到伺服器上確認檔案真的在。沒有驗證過的備份等於沒有備份。',
      '設備上的 Python：clid() 是 JSON 字串；只有一筆的時候 ROW_ 是 dict，不是 list。',
      'Bash 是交換器自己的 Linux，guest shell 是隔離的容器：要裝套件、跑別人的工具用 guest shell。',
    ],
  },
];
