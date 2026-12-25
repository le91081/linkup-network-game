// 第四章補充：儲存網路的安全 —— MDS 的 port security、fabric binding、自訂角色（RBAC）
import { makeDevice as D, makeState, cloneState } from '../engine/model.js';
import { mdsSession, pwwnOf } from '../engine/fc.js';
import { mdsAllowed, psecLogin, swwnOf } from '../engine/fcsec.js';
import { recompute } from '../engine/sim.js';
import { dev } from './util.js';

const typeMds = (s, id, lines) => { const M = mdsSession(() => s.devices[id], () => s); for (const l of lines) if (M.exec(l).changed) recompute(s); recompute(s); };
const conf = (s, id, lines) => typeMds(s, id, ['configure terminal', ...lines, 'end']);
const V = 10, OP = 'zoneop';
const W = (s, d, p) => pwwnOf(s.devices[d], p);
/** 應該在這台交換器上的登入：[WWN, 介面, 名稱, 是不是交換器] */
const LEGIT = {
  m1: (s) => [[W(s, 'db1', 'hba0'), 'fc1/1', 'DB-01'], [W(s, 'st', '0g'), 'fc1/5', '陣列 0g'], [W(s, 'st', '1g'), 'fc1/6', '陣列 1g'], [swwnOf(s.devices.m2), 'fc1/47', 'MDS-2 的 ISL', true]],
  m2: (s) => [[W(s, 'app1', 'hba0'), 'fc1/1', 'APP-01'], [swwnOf(s.devices.m1), 'fc1/47', 'MDS-1 的 ISL', true]],
};
const act = (d, k) => { const x = d.fc[k]; return x && x.on && x.vsans[V] && x.vsans[V].act ? x.vsans[V] : null; };
const psecOk = (s, id) => {
  const d = dev(s, id), P = act(d, 'psec');
  if (!P) return `${d.name} 的 VSAN ${V} 還沒有生效中的 port security`;
  if (P.learn) return `${d.name} 的 VSAN ${V} 還在 auto-learn：任何新接上來的設備都會自動學進去，等於沒有管制`;
  if (P.act.some((e) => e.wwn === '*')) return `${d.name}：any-wwn 讓任何 WWN 都能從那個介面登入`;
  for (const [w, p, n] of LEGIT[id](s)) {
    if (!P.act.some((e) => e.wwn === w)) return `${d.name}：${n}（${w}）不在 active database 裡，它進不來`;
    if (!P.act.some((e) => e.wwn === w && e.port === p) || P.act.some((e) => e.wwn === w && e.port !== p)) return `${d.name}：${n}（${w}）要綁在它接的介面 ${p}`;
  }
  const known = new Set(LEGIT[id](s).map(([w]) => w)), extra = P.act.find((e) => !known.has(e.wwn));
  if (extra) return `${d.name} 的 active database 裡有一筆不該在的 ${extra.wwn}（${extra.port || '任何介面'}）：對照「已知」的清單，它是哪一台？`;
  return true;
};
const CAN = [['exec', 'configure terminal'], ['exec', 'show zoneset active vsan 10'], ['exec', 'show flogi database'], ['config', 'zone name APP02 vsan 10'], ['zone', 'member pwwn 10:00:00:10:9b:00:00:01', 10], ['config', 'zoneset name ZS_PROD vsan 10'], ['config', 'zoneset activate name ZS_PROD vsan 10']];
const CANT = [['config', 'zone name X vsan 20', null, '改 VSAN 20 的 zone'], ['config', 'zoneset activate name ZS_BK vsan 20', null, '啟用 VSAN 20 的 zoneset'], ['config', 'interface fc1/5', 10, '改介面的設定'], ['if', 'shutdown', 10, '關掉介面'], ['config', 'no feature port-security', null, '關掉 port security'], ['config', 'port-security auto-learn vsan 10', null, '打開 auto-learn'], ['config', 'vsan database', null, '改 VSAN'], ['config', 'username x password Abcd1234 role network-admin', null, '新增帳號'], ['exec', 'install all kickstart a system b', null, '執行 install all']];

export const LEVELS127 = [
  {
    id: 'l234', chapter: 4, title: '誰可以接上儲存網路', subtitle: 'MDS：port security 管哪個 WWN 接哪個埠、fabric binding 管哪台交換器能加入、自訂角色只給該給的權限',
    tags: ['MDS', 'port security', 'fabric binding', 'RBAC', 'Fibre Channel'],
    brief: '稽核的時候發現兩件事：機房裡有一台早就該報廢的 OLD-01 還登入在正式的儲存 fabric 上；實驗室的人為了借用陣列，自己拉了一條線把 LAB-MDS 接上 MDS-2，它就這樣加入了正式的 fabric。zoning 擋得住它們讀 LUN，但是擋不住它們「進來」。另外，值班人員改 zone 用的帳號 zoneop 是 network-admin，什麼都能改。把這三件事處理好，DB-01 和 APP-01 的儲存不能斷。',
    given: [
      ['正式的 fabric（VSAN 10）', 'MDS-1 fc1/47 ↔ MDS-2 fc1/47 是 ISL。MDS-1：DB-01 → fc1/1、陣列 0g / 1g → fc1/5、fc1/6 · MDS-2：APP-01 → fc1/1'],
      ['不該在的', 'OLD-01 → MDS-1 fc1/3（已經報廢，下星期才能進機房拆線）· LAB-MDS → MDS-2 fc1/48'],
      ['port security 的規定', '兩台都要做；每個 WWN 綁在它接的介面；auto-learn 最後要關掉'],
      ['fabric binding 的規定', '兩台都要做；VSAN 10 只有 MDS-1 與 MDS-2'],
      ['值班帳號', `兩台都有 ${OP}（密碼 Zone#2026）。只需要：看狀態（show）、改 VSAN 10 的 zone 與 zoneset。VSAN 20 是備份用的，不能動`],
    ],
    learn: [
      { t: '三道不同的門', d: 'zoning 管「登入之後看得到誰」；port security 管「哪個 WWN 可以從哪個介面登入」；fabric binding 管「哪一台交換器可以用 ISL 加入這個 VSAN」。沒有後面兩道，任何人插上線就能登入 fabric、看到名稱伺服器裡有哪些設備，接上來的交換器還會把它的 zone 合併進來，或造成 domain ID 衝突。' },
      { t: 'auto-learn 會全部學', d: 'port-security activate vsan 10 會打開 auto-learn：現在登入中的全部學進 active database，包括不該在那裡的。所以要用 show port-security database active 一筆一筆對。確認之後 no port-security auto-learn vsan 10，從這時候起，不在清單上的登入會被拒絕，而且那個埠會關掉，修好之後要自己 no shutdown。' },
      { t: 'config 與 active 兩份', d: 'port security 與 fabric binding 都有兩份資料庫：config database 是你編輯的，active database 是正在用的，用 activate 把前者變成後者。學到的只在 active 裡：port-security database copy vsan 10 把它複製回 config，就能編輯，也才會存進設定。改完要再 activate 一次。' },
      { t: 'fabric binding 看的是 sWWN', d: '每台交換器有自己的 WWN（show wwn switch）。fabric-binding database vsan 10 裡列出所有可以在這個 VSAN 的交換器，也包括自己，然後 fabric-binding activate vsan 10。每一台都要設，它不會自動發給別台，也不會自動學。不在清單上的交換器，那條 ISL 會被隔離 (isolated)。現在已經有不該在的交換器接著，activate 會被拒絕，要加 force。' },
      { t: '角色與 VSAN', d: 'role name <名稱> 底下是一條一條的規則：rule 1 permit show、rule 2 permit config feature zone。vsan policy deny 之後，這個角色只能動 permit vsan 列出來的 VSAN。一個帳號可以有好幾個角色，權限是加起來的：忘了拿掉 network-admin，新的角色加了也沒有用。在特權模式打 exit 登出，就可以換成那個帳號登入試試看。' },
    ],
    setup() {
      const s = makeState([
        D('fcarray', 'st', { name: 'AFF A400', pos: [-5, -9], ip: '10.0.0.20', init(d) { d.luns = [{ id: 0, name: 'ORADATA', gb: 1024, igroup: [] }, { id: 1, name: 'APPDATA', gb: 512, igroup: [] }]; } }),
        D('mds9148t', 'm1', { name: 'MDS-1', host: 'MDS-1', pos: [-5, -3] }),
        D('mds9148t', 'm2', { name: 'MDS-2', host: 'MDS-2', pos: [5, -3] }),
        D('mds9148t', 'lab', { name: 'LAB-MDS', host: 'LAB-MDS', pos: [12, -7] }),
        D('fcsrv', 'db1', { name: 'DB-01', host: 'db-01', pos: [-8, 4], ip: '10.0.0.31' }),
        D('fcsrv', 'old1', { name: 'OLD-01', host: 'old-01', pos: [-2, 4], ip: '10.0.0.39' }),
        D('fcsrv', 'app1', { name: 'APP-01', host: 'app-01', pos: [5, 4], ip: '10.0.0.32' }),
      ], [['db1:hba0', 'm1:fc1/1'], ['old1:hba0', 'm1:fc1/3'], ['st:0g', 'm1:fc1/5'], ['st:1g', 'm1:fc1/6'], ['m1:fc1/47', 'm2:fc1/47'], ['app1:hba0', 'm2:fc1/1'], ['m2:fc1/48', 'lab:fc1/1']]);
      s.devices.st.luns[0].igroup = [W(s, 'db1', 'hba0')];
      s.devices.st.luns[1].igroup = [W(s, 'app1', 'hba0')];
      const vsan = (ps) => ['vsan database', `vsan ${V} name PROD`, ...ps.map((p) => `vsan ${V} interface fc1/${p}`), 'exit'];
      const open = (ps) => ps.flatMap((p) => [`interface fc1/${p}`, 'no shutdown', 'exit']);
      const T = ['0g', '1g'].map((p) => `member pwwn ${W(s, 'st', p)}`);
      const zones = [`zone name DB01 vsan ${V}`, `member pwwn ${W(s, 'db1', 'hba0')}`, ...T, 'exit', `zone name APP01 vsan ${V}`, `member pwwn ${W(s, 'app1', 'hba0')}`, ...T, 'exit',
        `zoneset name ZS_PROD vsan ${V}`, 'member DB01', 'member APP01', 'exit', `zoneset activate name ZS_PROD vsan ${V}`];
      for (const [id, ps] of [['m1', [1, 3, 5, 6, 47]], ['m2', [1, 47, 48]]]) conf(s, id, [...vsan(ps), 'vsan database', 'vsan 20 name BACKUP', 'exit', ...open(ps), ...zones, `username ${OP} password Zone#2026 role network-admin`]);
      conf(s, 'lab', [...vsan([1]), ...open([1])]);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'which', label: 'OLD-01 不在任何 zone 裡，讀不到任何 LUN，可是 show flogi database 看得到它。要讓它連登入都不行，用哪一個功能？',
        tip: '想一下三道門各自管什麼：登入之後看得到誰、哪個 WWN 可以從哪個介面登入、哪台交換器可以加入。',
        options: [
          { v: 'zone', t: 'zoning：把它放進一個空的 zone', why: 'zoning 管的是登入之後看得到誰。不在任何 zone 裡的設備照樣可以登入 fabric。' },
          { v: 'psec', t: 'port security：這個 VSAN 只收登記過的 WWN，而且要從登記的介面進來' },
          { v: 'fb', t: 'fabric binding：清單上沒有它就進不來', why: 'fabric binding 看的是交換器的 WWN，管 ISL。伺服器的 HBA 不歸它管。' },
          { v: 'mask', t: 'LUN masking：從陣列的 igroup 拿掉', why: '那是陣列決定要不要給它 LUN，和能不能登入 fabric 沒有關係。' },
        ],
        answer: 'psec',
      },
      { type: 'check', label: `MDS-1：VSAN ${V} 的 port security 生效、關掉 auto-learn，只有該在的四個（各自綁在自己的介面）`, test: (s) => psecOk(s, 'm1') },
      { type: 'check', label: `MDS-2：VSAN ${V} 的 port security 生效、關掉 auto-learn，只有該在的兩個（各自綁在自己的介面）`, test: (s) => psecOk(s, 'm2') },
      {
        type: 'check', label: `兩台的 fabric binding 都生效，VSAN ${V} 只收 MDS-1 與 MDS-2；LAB-MDS 就算接著也被隔離`,
        test(s) {
          const ok = ['m1', 'm2'].map((id) => swwnOf(s.devices[id]));
          for (const id of ['m1', 'm2']) {
            const d = dev(s, id), F = act(d, 'fbind');
            if (!F) return `${d.name} 的 VSAN ${V} 還沒有生效中的 fabric binding`;
            for (const [k, w] of ok.entries()) if (!F.act.some((e) => e.wwn === w)) return `${d.name} 的清單裡沒有 MDS-${k + 1} 的 sWWN（在 MDS-${k + 1} 上 show wwn switch）`;
            if (F.act.some((e) => !ok.includes(e.wwn))) return `${d.name} 的清單裡有不是正式交換器的 sWWN`;
          }
          const c = cloneState(s);
          for (const p of ['fc1/47', 'fc1/48']) c.devices.m2.fc.ports[p].shut = false;
          recompute(c);
          return !c.rt.fc.fabrics.some((f) => f.vsan === V && f.sws.includes('lab') && f.sws.length > 1) || 'LAB-MDS 還在正式的 fabric 裡';
        },
      },
      {
        type: 'check', label: '演練：有人把沒登記過的 HBA 插到 MDS-2 的 fc1/1，登入被拒絕',
        test(s) {
          const c = cloneState(s);
          recompute(c);
          return !!psecLogin(c, c.devices.m2, V, 'fc1/1', '10:00:00:10:9b:de:ad:01') || 'MDS-2 照樣收下了這個沒登記過的 WWN';
        },
      },
      {
        type: 'check', label: 'DB-01 看得到 ORADATA（兩個控制器）、APP-01 看得到 APPDATA（經過 ISL），OLD-01 已經不在 fabric 上',
        test(s) {
          const fc = s.rt.fc;
          for (const h of ['db1', 'app1']) if ((fc.paths[h] || []).length < 2) return `${dev(s, h).name} 只剩 ${(fc.paths[h] || []).length} 條路徑（該有 2 條）：在它的終端機看 multipath -ll，介面被關掉的話要 no shutdown`;
          return !fc.flogi.m1.some((r) => r.dev === 'old1') || 'OLD-01 還登入在 MDS-1 上（show flogi database）';
        },
      },
      {
        type: 'check', label: `${OP} 在兩台上都只能看狀態、改 VSAN ${V} 的 zone 與 zoneset，其他的都不行`,
        test(s) {
          for (const id of ['m1', 'm2']) {
            const d = dev(s, id), u = (d.fc.users || []).find((x) => x.user === OP);
            if (!u) return `${d.name} 沒有 ${OP} 這個帳號了：值班人員還要用`;
            if (u.roles.includes('network-admin')) return `${d.name}：${OP} 還有 network-admin 這個角色。角色的權限是加起來的：no username ${OP} role network-admin`;
            for (const [m, l, v = null] of CAN) if (!mdsAllowed(d, OP, m, l, v)) return `${d.name}：${OP} 應該要能打「${l}」，現在不行`;
            for (const [m, l, v, t] of CANT) if (mdsAllowed(d, OP, m, l, v)) return `${d.name}：${OP} 現在還能${t}（${l}）`;
          }
          return true;
        },
      },
      {
        type: 'ask', id: 'learn', label: '如果一直開著 auto-learn 不關，會怎麼樣？',
        tip: 'auto-learn 開著的時候，沒看過的 WWN 登入進來會發生什麼事？',
        options: [
          { v: 'reject', t: '沒看過的 WWN 會被拒絕，只是多一筆紀錄', why: '那是關掉 auto-learn 之後的行為。開著的時候沒看過的會被學進去。' },
          { v: 'open', t: '任何新接上來的設備都會自動登記、放行，等於沒有管制' },
          { v: 'lost', t: '已經學到的會在 24 小時之後過期', why: '學到的不會過期；它們在 active database 裡，直到你停用或重新 activate。' },
        ],
        answer: 'open',
        explain: '所以 auto-learn 只在剛開始用，學完、確認過就關掉。以後要加新的伺服器，先把它的 pWWN 加進 database，再接線。',
      },
    ],
    hints: [
      `MDS-1：configure terminal → feature port-security → port-security activate vsan ${V}，再 show port-security database active vsan ${V}：fc1/3 那一筆就是 OLD-01。`,
      `拿掉 OLD-01：no port-security auto-learn vsan ${V}、port-security database copy vsan ${V}，然後 port-security database vsan ${V} → no pwwn <OLD-01 的 pWWN> interface fc1/3。最後 port-security activate vsan ${V} force no-auto-learn（不加 force 會因為它還登入著而被拒絕；不加 no-auto-learn 又會把它學回來）。另一個做法：先 interface fc1/3 → shutdown，再開始學。MDS-2 也一樣，LAB-MDS 的那條 ISL 不能留在清單裡。`,
      `fabric binding：兩台各打一次 show wwn switch，然後在兩台都 feature fabric-binding → fabric-binding database vsan ${V} → 兩個 swwn → fabric-binding activate vsan ${V}。MDS-2 因為 LAB-MDS 還接著，要加 force。`,
      `角色（兩台都要）：role name zone-ops → rule 1 permit show → rule 2 permit config feature zone → vsan policy deny → permit vsan ${V}。然後 username ${OP} role zone-ops、no username ${OP} role network-admin。特權模式打 exit，用 ${OP} 登入試試看。`,
    ],
    solve(s) {
      for (const id of ['m1', 'm2']) {
        const me = swwnOf(s.devices.m1), you = swwnOf(s.devices.m2);
        conf(s, id, [
          ...(id === 'm1' ? ['interface fc1/3', 'shutdown', 'exit'] : []),
          'feature fabric-binding', `fabric-binding database vsan ${V}`, `swwn ${me}`, `swwn ${you}`, 'exit', `fabric-binding activate vsan ${V} force`,
          'feature port-security', `port-security activate vsan ${V}`, `no port-security auto-learn vsan ${V}`,
          'role name zone-ops', 'rule 1 permit show', 'rule 2 permit config feature zone', 'vsan policy deny', `permit vsan ${V}`, 'end', 'configure terminal',
          `username ${OP} role zone-ops`, `no username ${OP} role network-admin`]);
        typeMds(s, id, [`port-security database copy vsan ${V}`, 'copy running-config startup-config']);
      }
      s.answers = { ...s.answers, which: 'psec', learn: 'open' };
    },
    recap: [
      'zoning 管登入之後看得到誰；port security 管哪個 WWN 從哪個介面登入；fabric binding 管哪台交換器能加入。',
      'port-security activate 會打開 auto-learn，把現在登入中的全部學進來：先對過清單，再關掉。',
      '被 port security 拒絕的登入會讓那個埠關掉，修好之後要自己 no shutdown。',
      'fabric binding 用 sWWN，每一台都要設、也要包括自己；不在清單上的交換器，ISL 會被隔離。',
      '自訂角色用規則加上 VSAN 範圍；一個帳號有好幾個角色時權限是加起來的，記得拿掉原本的 network-admin。',
    ],
  },
];
