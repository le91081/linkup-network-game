// 第四章補充：MDS 儲存交換器的軟體更新 —— install all（ISSU）、升級路徑、不相容的功能、兩個 fabric 一次做一邊
import { makeDevice as D, makeState } from '../engine/model.js';
import { mdsSession, pwwnOf } from '../engine/fc.js';
import { setMfw } from '../engine/mdsfw.js';
import { advance, recompute, settle } from '../engine/sim.js';
import { dev } from './util.js';

const typeMds = (s, id, lines) => { const M = mdsSession(() => s.devices[id], () => s); for (const l of lines) { const r = M.exec(l); if (r.changed) recompute(s); if (r.wait) advance(s, r.wait); } recompute(s); };
const conf = (s, id, lines) => typeMds(s, id, ['configure terminal', ...lines, 'end']);
const pathsOf = (s, h) => ((s.rt.fc || {}).paths || {})[h] || [];
const TO = '9.4(1a)', HOSTS = ['db1', 'db2'];
const SW = [['ma', 'hba0', 'Fabric A'], ['mb', 'hba1', 'Fabric B']];
const done = (s, id) => {
  const d = dev(s, id), F = d.mfw, bad = F.log.find((x) => x.disr);
  if (bad) return `${d.name} 從 ${bad.from} 升到 ${bad.to} 的時候整台重新開機了（disruptive）：先用 show install all impact 看 Impact。重設關卡再來一次`;
  if (F.job) return `${d.name} 還在升級到 ${F.job.to}：等它完成（按時鐘旁的「收斂中」可以快轉）`;
  return F.ver === TO || `${d.name} 現在是 ${F.ver}`;
};

export const LEVELS126 = [
  {
    id: 'l233', kbAdd: ['change-mgmt'], chapter: 4, title: '儲存交換器也要升級', subtitle: 'MDS 的 install all：不中斷的升級、升級路徑、不相容的功能、兩個 fabric 一次做一邊',
    tags: ['MDS', 'NX-OS', 'ISSU', 'install all', 'Fibre Channel', '維護'],
    brief: `安全公告要求把兩台 MDS 9148T 升級到 NX-OS ${TO}。儲存網路不能停：DB-01 和 DB-02 的資料都在陣列上，路徑全斷幾十秒，資料庫就會當掉。映像檔已經放在兩台交換器的 bootflash 上，變更單只寫了「install all」三個字。先確認兩邊的路徑都在，再一次升一台，而且要全程不中斷。`,
    given: [
      ['Fabric A', 'MDS-A（VSAN 10）：DB-01 HBA 0 → fc1/1、DB-02 HBA 0 → fc1/2、陣列 0g / 1g → fc1/5、fc1/6'],
      ['Fabric B', 'MDS-B（VSAN 20）：DB-01 HBA 1 → fc1/1、DB-02 HBA 1 → fc1/2、陣列 0h / 1h → fc1/5、fc1/6'],
      ['目標版本', `${TO}（kickstart 與 system 兩個映像檔，dir bootflash: 看檔名）`],
      ['升級路徑', `到 ${TO} 可以不中斷的起點：9.4(1)、9.3(x)、9.2(x)、8.5(1)、8.4(2c) – 8.4(2f)。8.4(2b) 與更舊的要先升到 8.4(2c) – 8.4(2f)`],
      ['維護的規則', '一次只動一個 fabric；開始之前，每台主機兩個 fabric 都要有路徑；全程不能有任何一次 disruptive 的升級'],
    ],
    learn: [
      { t: '為什麼不會中斷', d: 'MDS 9148T 只有一個 supervisor，沒有另一片可以切換。install all 做的是：載入新的映像檔、把狀態存起來、只重新啟動控制平面（大約 80 秒），轉送晶片照原本的表繼續傳 Fibre Channel 的資料。這段期間連不上 CLI、不能改設定、也收不了新的登入（剛開機的主機、剛插上的線）。所以時間要選在沒有人要上架或重新開機的時候。' },
      { t: '先看 Impact', d: 'show install all impact kickstart bootflash:<檔案> system bootflash:<檔案> 只檢查、不動手。看表格的 Impact 那一欄：non-disruptive 才是不中斷；disruptive 是整台重新開機，那個 fabric 的路徑全部斷掉。同一個映像檔，從不同的版本升上來，結果不一樣。' },
      { t: '升級路徑', d: '不是任何一版都能直接跳到最新版。發行說明（Release Notes）有一張表：從哪幾版可以不中斷地升到目標版本；不在表上的要先升到中間的版本，分兩次做。直接跳也裝得上去，只是會重新開機。' },
      { t: '不相容的功能', d: 'show incompatibility system bootflash:<system 檔案> 列出現在的設定裡，哪些會擋住升級。9148T 上開著 feature analytics（SAN Analytics）就不能 ISSU：先 no feature analytics，升級完再打開。另外還沒提交的 CFS 變更（device-alias commit 沒有打）、正在進行的 zone 合併也會擋。' },
      { t: '兩個 fabric 一次一邊', d: '主機的兩張 HBA 分別接兩個獨立的 fabric，就是為了讓一邊可以整個消失。前提是另一邊真的能用：開始之前在每一台主機上看 multipath -ll，兩邊都有路徑才動手。升完一邊，確認版本、登入、路徑都正常，觀察一段時間（Cisco 建議大約一個星期），再做另一邊：新版要是有問題，還有一半是舊的。' },
      { t: 'EPLD 是另一回事', d: 'EPLD 是電路板上可程式邏輯晶片的韌體，用 install all epld 更新。它更新的是硬體，模組（固定式的就是整台）一定會重新開機，沒有不中斷的做法。' },
    ],
    setup() {
      const s = makeState([
        D('fcarray', 'st', { name: 'AFF A400', pos: [0, -9], ip: '10.0.0.20', init(d) { d.luns = [{ id: 0, name: 'ORADATA', gb: 1024, igroup: [] }, { id: 1, name: 'CRMDATA', gb: 512, igroup: [] }]; } }),
        D('mds9148t', 'ma', { name: 'MDS-A', host: 'MDS-A', pos: [-7, -3] }),
        D('mds9148t', 'mb', { name: 'MDS-B', host: 'MDS-B', pos: [7, -3] }),
        D('fcsrv', 'db1', { name: 'DB-01', host: 'db-01', pos: [-4, 4], ip: '10.0.0.31' }),
        D('fcsrv', 'db2', { name: 'DB-02', host: 'db-02', pos: [4, 4], ip: '10.0.0.32' }),
      ], [['db1:hba0', 'ma:fc1/1'], ['db2:hba0', 'ma:fc1/2'], ['st:0g', 'ma:fc1/5'], ['st:1g', 'ma:fc1/6'], ['db1:hba1', 'mb:fc1/1'], ['db2:hba1', 'mb:fc1/2'], ['st:0h', 'mb:fc1/5'], ['st:1h', 'mb:fc1/6']]);
      const W = (d, p) => pwwnOf(s.devices[d], p);
      s.devices.st.luns[0].igroup = [W('db1', 'hba0'), W('db1', 'hba1')];
      s.devices.st.luns[1].igroup = [W('db2', 'hba0'), W('db2', 'hba1')];
      setMfw(s.devices.ma, '8.4(2c)', [TO]);
      setMfw(s.devices.mb, '8.4(2b)', ['8.4(2f)', TO]);
      const fab = (id, v, hba, t, n) => {
        const zone = (h, k) => [`zone name DB0${k}_${n} vsan ${v}`, `member pwwn ${W(h, hba)}`, ...t.map((p) => `member pwwn ${W('st', p)}`), 'exit'];
        conf(s, id, ['vsan database', `vsan ${v} name FABRIC-${n}`, ...['1', '2', '5', '6'].map((p) => `vsan ${v} interface fc1/${p}`), 'exit', 'interface fc1/1-2', 'switchport mode F', 'no shutdown', 'exit', 'interface fc1/5-6', 'switchport mode F', 'no shutdown', 'exit',
          ...zone('db1', 1), ...zone('db2', 2), `zoneset name ZS_FABRIC_${n} vsan ${v}`, `member DB01_${n}`, `member DB02_${n}`, 'exit', `zoneset activate name ZS_FABRIC_${n} vsan ${v}`]);
      };
      fab('ma', 10, 'hba0', ['0g', '1g'], 'A');
      fab('mb', 20, 'hba1', ['0h', '1h'], 'B');
      conf(s, 'ma', ['feature analytics']);                       // 擋住 ISSU
      conf(s, 'mb', ['interface fc1/2', 'shutdown', 'exit']);     // 上次換線之後忘了打開：DB-02 只剩 Fabric A
      s.fcWatch = { hosts: HOSTS.slice(), out: [] };
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'cp', label: 'MDS 9148T 只有一個 supervisor。install all 的 Impact 是 non-disruptive，升級的時候會發生什麼事？',
        tip: '想一下：轉送資料的是哪一部分？重新啟動的是哪一部分？',
        options: [
          { v: 'none', t: '什麼都不受影響，升級途中可以照常登入、改設定', why: '控制平面會重新啟動，大約 80 秒連不上 CLI，也不能改設定。不受影響的只有正在傳的資料。' },
          { v: 'cp', t: '控制平面重新啟動大約 80 秒：連不上 CLI、收不了新的登入，已經登入的主機資料照樣在傳' },
          { v: 'swap', t: '備援的 supervisor 接手，舊的那一片再升級', why: '那是 9700 系列（兩片 supervisor）的做法。9148T 是固定式的，只有一個。' },
          { v: 'all', t: '整台重新開機幾分鐘，主機靠 multipath 走另一個 fabric', why: '那是 disruptive 的升級。non-disruptive 的時候這個 fabric 的路徑不會斷。' },
        ],
        answer: 'cp',
        explain: '所以升級的時候不要同時幫主機上架、重新開機或換線：新的登入要等控制平面回來。',
      },
      {
        type: 'check', label: '每一次開始升級之前，兩台資料庫伺服器在兩個 fabric 都有路徑',
        test(s) {
          for (const h of HOSTS) for (const [id, hba, fab] of SW) if (!pathsOf(s, h).some((p) => p.hba === hba) && !(dev(s, id).mfw.job || {}).disr) return `${dev(s, h).name} 在 ${fab} 沒有路徑（在它的終端機看 multipath -ll）`;
          for (const [id] of SW) for (const x of [...dev(s, id).mfw.log, dev(s, id).mfw.job].filter(Boolean)) if ((x.solo || []).length) return `${dev(s, id).name} 開始升級的時候，${x.solo.map((h) => dev(s, h).name).join('、')} 只有這個 fabric 有路徑：這一台要是出事，它就完全看不到儲存。重設關卡，先把路徑補齊`;
          return SW.some(([id]) => dev(s, id).mfw.log.length) || '路徑都在了，可以開始升級';
        },
      },
      { type: 'check', label: `Fabric A：MDS-A 升級到 ${TO}，而且是不中斷的`, test: (s) => done(s, 'ma') },
      { type: 'check', label: `Fabric B：MDS-B 升級到 ${TO}，而且每一步都是不中斷的`, test: (s) => done(s, 'mb') },
      {
        type: 'check', label: '一次只動一個 fabric：前一台完成之後才開始下一台，維護期間沒有主機看不到儲存',
        test(s) {
          const a = dev(s, 'ma').mfw, b = dev(s, 'mb').mfw, out = (s.fcWatch || {}).out || [];
          if (out.length) return `維護期間 ${dev(s, out[0].host).name} 有一段時間一條路徑都沒有。重設關卡再來一次`;
          if (a.job && b.job) return '兩台交換器同時在升級';
          const A = [...a.log, ...(a.job ? [{ ...a.job, done: Infinity }] : [])], B = [...b.log, ...(b.job ? [{ ...b.job, done: Infinity }] : [])];
          if (A.some((x) => B.some((y) => x.at < y.done && y.at < x.done))) return '兩台交換器的升級時間重疊了：新版要是有問題，兩個 fabric 會一起出事。重設關卡再來一次';
          return (a.log.length > 0 && b.log.length > 0) || '兩台都還沒有升級完';
        },
      },
      {
        type: 'ask', id: 'epld', label: '另一個機房的 MDS 9124V 要用 install all epld 更新 EPLD。和剛剛的 NX-OS 升級比，安排的時候差在哪裡？',
        tip: 'EPLD 是硬體上可程式邏輯晶片的韌體。',
        options: [
          { v: 'same', t: '一樣不會中斷，只是比較快', why: 'EPLD 改的是硬體上的邏輯晶片，要讓硬體重新啟動才會生效，沒有不中斷的做法。' },
          { v: 'disr', t: '一定會重新開機，那個 fabric 的路徑會斷：先確認每台主機在另一個 fabric 有路徑，在維護時段做' },
          { v: 'zone', t: 'zoning 會被清空，做完要重新 activate', why: '設定不受影響。zoneset 存在設定裡，重新開機之後還在。' },
          { v: 'both', t: '兩個 fabric 要同時更新，版本才會一致', why: '兩個 fabric 是獨立的，版本不一樣沒有關係；同時更新等於把兩邊一起關掉。' },
        ],
        answer: 'disr',
        explain: '固定式的交換器只有一個模組，更新 EPLD 就是整台重新開機。',
      },
    ],
    hints: [
      '先看現況：DB-01、DB-02 的終端機打 multipath -ll。DB-02 只有 HBA 0 的路徑；MDS-B 的 show interface brief：fc1/2 是 down（interface fc1/2 → no shutdown）。',
      `MDS-A：show version 是 8.4(2c)，可以直接到 ${TO}。show install all impact kickstart bootflash:m9148-s6ek9-kickstart-mz.9.4.1a.bin system bootflash:m9148-s6ek9-mz.9.4.1a.bin 會列出不相容的設定：feature analytics。configure terminal → no feature analytics。`,
      'MDS-A：把 show install all impact 換成 install all，後面的檔案一樣，回答 y。大約四分鐘之後控制平面重新啟動 80 秒，回來之後 show install all status、show version、show flogi database 確認。',
      `MDS-B：show version 是 8.4(2b)，直接到 ${TO} 的 Impact 是 disruptive。先裝 8.4(2f)（m9148-s6ek9-kickstart-mz.8.4.2f.bin 與 m9148-s6ek9-mz.8.4.2f.bin），完成之後再裝 9.4(1a)，兩次都要是 non-disruptive。`,
    ],
    solve(s) {
      const inst = (id, v) => { const x = v.replace('(', '.').replace(')', ''); typeMds(s, id, [`install all kickstart bootflash:m9148-s6ek9-kickstart-mz.${x}.bin system bootflash:m9148-s6ek9-mz.${x}.bin`, 'y']); settle(s); };
      conf(s, 'mb', ['interface fc1/2', 'no shutdown', 'exit']);
      conf(s, 'ma', ['no feature analytics']);
      inst('ma', TO);
      inst('mb', '8.4(2f)');
      inst('mb', TO);
      conf(s, 'ma', ['feature analytics']);
      s.answers = { ...s.answers, cp: 'cp', epld: 'disr' };
    },
    recap: [
      '固定式的 MDS 只有一個 supervisor：不中斷的升級是控制平面重新啟動大約 80 秒，資料照樣轉送，但收不了新的登入。',
      'show install all impact 先看 Impact：同一個映像檔，從太舊的版本直接跳就是 disruptive，要先升到中間的版本。',
      'show incompatibility system 列出會擋住升級的功能（例如 feature analytics）。',
      '動手之前先在每台主機上確認兩個 fabric 都有路徑；一次一個 fabric，確認、觀察之後再做另一邊。',
      'EPLD 的更新一定會重新開機。',
    ],
  },
];
