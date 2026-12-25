// 第四章補充：UCS Manager 的登入與權限 —— AD（LDAP）群組對應到角色與 locale、Role Policy、Console 留在本機
import { makeDevice as D, makeState, cloneState } from '../engine/model.js';
import { recompute } from '../engine/sim.js';
import { newAaa, ucsCan, ucsLogin } from '../engine/ucsaaa.js';
import { dev } from './util.js';

const AD = '10.0.0.5', BASE = 'DC=corp,DC=local', SVC = `CN=svc-ucs,OU=Service,${BASE}`, SVCPW = 'Bind#UCS2026';
const G = { adm: `CN=UCS-Admins,OU=Groups,${BASE}`, net: `CN=UCS-Network,OU=Groups,${BASE}`, dba: `CN=DBA,OU=Groups,${BASE}` };
const PW = { wendy: 'Wendy#2026', dave: 'Dave#2026', hank: 'Hank#2026', sam: 'Sam#2026' };
const ADMINPW = 'Ucs!Admin26';
const dom = (s) => dev(s, 'fia');
const login = (s, who, where = 'native') => ucsLogin(s, dom(s), who, PW[who] || ADMINPW, where);
const other = [['lan', 'VLAN 與 vNIC 範本'], ['san', 'SAN 的設定'], ['aaa', '帳號與角色'], ['equip', '刀鋒的開關機']];

export const LEVELS128 = [
  {
    id: 'l235', chapter: 4, title: '不要再共用 admin', subtitle: 'UCS Manager：AD 群組對應到角色、locale 限制組織、沒有對應到的人不准登入、console 留一條本機的路',
    tags: ['UCS', 'RBAC', 'LDAP', 'Active Directory', 'locale'],
    brief: 'UCS 網域 UCS-TPE 有五個人在用，全部用 admin 登入。上週有人在改自己的服務設定檔的時候，把別人的也改掉了，紀錄上只看得到「admin」。公司決定：每個人用自己的 AD 帳號登入，AD 群組決定能做什麼；離職的人在 AD 停用就不能再登入。',
    given: [
      ['UCS 網域 UCS-TPE', '點 FI-A 打開「UCS Manager」→ 使用者 · 內建的 admin 密碼 Ucs!Admin26'],
      ['AD 網域控制站', `${AD} · Base DN ${BASE} · bind 用的服務帳號 ${SVC}，密碼 ${SVCPW} · AD 有憑證，公司規定 LDAP 要加密`],
      ['AD 的群組', `${G.adm}（Hank）· ${G.net}（Wendy）· ${G.dba}（Dave）· Sam 是業務，不在這些群組裡`],
      ['誰可以做什麼', 'UCS-Admins：全部 · UCS-Network：只管 LAN（VLAN、vNIC 範本）· DBA：只能改 root/DB 這個組織的服務設定檔 · 其他人：不准登入'],
      ['AD 帳號的密碼（試登入用）', `hank ${PW.hank} · wendy ${PW.wendy} · dave ${PW.dave} · sam ${PW.sam}`],
    ],
    learn: [
      { t: '角色管「哪一類」，locale 管「哪裡」', d: '角色是能改哪一類的設定：network 改 LAN，storage 改 SAN，server-profile 改服務設定檔，read-only 什麼都不能改。每個角色都看得到全部。locale 是一組組織 (organization)：有 locale 的人，只能改那些組織底下的東西；沒有 locale 就是每個組織都行。admin、aaa 這些權限是整個網域的，不能配 locale。' },
      { t: 'LDAP 要設四個地方', d: '① LDAP Provider：AD 的位址、Bind DN 與密碼（用它去查人）、Base DN（從哪裡開始找）、Filter（AD 的登入名稱是 sAMAccountName=$userid）、Enable SSL（在 389 上用 STARTTLS 加密）。② Provider Group：把一台以上的 Provider 放進一組，連不到第一台就問下一台。③ Group Map：群組完整的 DN 對應到角色與 locale。④ 驗證的網域：把 Realm 換成 LDAP、選那個 Provider Group。少一個都登入不了，或登入了什麼都不能做。' },
      { t: 'Group Authorization', d: 'Provider 的 Group Authorization 打開之後，UCS Manager 才會去看這個人的 memberOf 屬性，拿群組去對 Group Map。沒有打開的話，密碼對了也不知道他該有什麼角色。' },
      { t: '沒有對應到的人', d: 'Role Policy for Remote Users 決定 AD 密碼對、但是沒有對應到任何角色的人怎麼辦。預設 Assign Default Role 是給 read-only：全公司的人都能登入看到你的伺服器設定。改成 No Login 才會擋下來。' },
      { t: '留一條本機的路', d: 'AD 壞了、或 FI 的管理網路斷了，LDAP 就驗證不了任何人。所以 Console Authentication 要留在 Local：接 console 用本機的 admin 還是進得去。也可以另外建一個 Realm 是 Local 的 Authentication Domain。admin 的密碼改掉、封存起來，只有這種時候才用。' },
    ],
    setup() {
      const s = makeState([
        D('ucs6454', 'fia', { name: 'FI-A', host: 'UCS-TPE-A', pos: [-5, -3] }),
        D('ucs6454', 'fib', { name: 'FI-B', host: 'UCS-TPE-B', pos: [5, -3] }),
        D('ucsb200', 'b1', { name: 'Blade 1/1', host: 'db-01', pos: [-2.5, 4] }),
        D('ucsb200', 'b2', { name: 'Blade 1/2', host: 'app-01', pos: [2.5, 4] }),
        D('sw8', 'msw', { name: 'Mgmt Switch', pos: [0, -9] }),
        D('tower', 'dc', {
          name: 'AD 網域控制站', host: 'dc1', pos: [6, -13], ip: AD, gw: '', services: [{ proto: 'tcp', port: 389, name: 'LDAP' }, { proto: 'tcp', port: 636, name: 'LDAPS' }],
          init(d) {
            d.ad = { domain: 'corp.local', base: BASE, ldaps: true, users: [
              { user: 'svc-ucs', name: 'svc-ucs', pass: SVCPW, groups: ['Service Accounts'] },
              { user: 'hank', name: 'Hank Lee', pass: PW.hank, groups: ['UCS-Admins', 'IT'] },
              { user: 'wendy', name: 'Wendy Tsai', pass: PW.wendy, groups: ['UCS-Network', 'IT'] },
              { user: 'dave', name: 'Dave Ho', pass: PW.dave, groups: ['DBA'] },
              { user: 'sam', name: 'Sam Liu', pass: PW.sam, groups: ['Sales'] },
            ] };
          },
        }),
      ], [['b1:eth0', 'fia:Eth1/1'], ['b1:eth1', 'fib:Eth1/1'], ['b2:eth0', 'fia:Eth1/2'], ['b2:eth1', 'fib:Eth1/2'], ['fia:mgmt0', 'msw:1'], ['fib:mgmt0', 'msw:2'], ['dc:eth0', 'msw:3']]);
      s.devices.fib.ucsFabric = 'B';
      s.devices.fib.ucsPeer = 'fia';
      for (const [id, ip] of [['fia', '10.0.0.11'], ['fib', '10.0.0.12']]) Object.assign(s.devices[id].ifaces.find((i) => i.id === 'mgmt0'), { ip, mask: '255.255.255.0' });
      const os = (n) => ({ eth0: { ip: n, mask: '255.255.255.0', gw: '' } });
      s.devices.fia.ucsm = {
        domain: 'UCS-TPE', adminPass: ADMINPW, orgs: ['DB', 'APP'],
        vlans: [{ id: 10, name: 'DB' }, { id: 20, name: 'APP' }], vsans: {},
        pools: { mac: { prefix: '00:25:b5:0c:00', size: 16 } },
        vnicTpl: [{ name: 'vNIC-DB-A', fabric: 'A', vlans: [10], native: 10, failover: true }, { name: 'vNIC-APP-B', fabric: 'B', vlans: [20], native: 20, failover: true }],
        vhbaTpl: [],
        sps: [
          { name: 'DB-01', org: 'DB', tpl: 'SPT-DB', vnics: [{ name: 'eth0', tpl: 'vNIC-DB-A' }], vhbas: [], localBoot: true, os: os('10.10.0.31'), blade: 'b1', ids: { mac: { eth0: '00:25:b5:0c:00:00' }, wwpn: {} } },
          { name: 'APP-01', org: 'APP', tpl: 'SPT-APP', vnics: [{ name: 'eth0', tpl: 'vNIC-APP-B' }], vhbas: [], localBoot: true, os: os('10.20.0.21'), blade: 'b2', ids: { mac: { eth0: '00:25:b5:0c:00:01' }, wwpn: {} } },
        ],
        aaa: newAaa(),
      };
      recompute(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'scope', label: 'Dave 只能改 root/DB 底下的服務設定檔。在 UCS Manager 裡，這要用哪兩樣東西組出來？',
        tip: '「能改哪一類的東西」和「能改哪裡的東西」是分開設定的。',
        options: [
          { v: 'two', t: '兩個角色：server-profile 加上一個自訂的 DB-Only 角色', why: '角色是加起來的，再加一個角色只會讓他能做更多，不會變少。' },
          { v: 'rl', t: '角色 server-profile（能改服務設定檔）加上 locale（只限 root/DB 這個組織）' },
          { v: 'org', t: '把 Dave 的帳號建在 root/DB 組織裡面', why: '帳號是整個網域的，不屬於任何組織。要用 locale 指定他管哪些組織。' },
          { v: 'admin', t: '角色 admin 加上 locale（只限 root/DB）', why: 'admin 的權限是整個網域的，UCS Manager 不讓你給它指定 locale。' },
        ],
        answer: 'rl',
      },
      {
        type: 'check', label: 'Wendy 用 AD 的帳號登入，只能改 LAN 的設定',
        test(s) {
          const L = login(s, 'wendy'), d = dom(s);
          if (!L.ok) return `wendy 登入失敗：${L.why}`;
          if (!ucsCan(d, L, 'lan')) return `wendy 登入了，可是角色是 ${L.roles.join('、')}：改不了 VLAN`;
          const x = [['sp', '服務設定檔'], ...other.slice(1)].find(([p]) => ucsCan(d, L, p));
          return !x || `wendy 還能改${x[1]}：她只管 LAN`;
        },
      },
      {
        type: 'check', label: 'Dave 用 AD 的帳號登入，只能改 root/DB 的服務設定檔，碰不到 root/APP',
        test(s) {
          const L = login(s, 'dave'), d = dom(s);
          if (!L.ok) return `dave 登入失敗：${L.why}`;
          if (!ucsCan(d, L, 'sp', 'DB')) return `dave 登入了，可是改不了 root/DB 的服務設定檔（角色 ${L.roles.join('、')}${L.locales.length ? `，locale ${L.locales.join('、')}` : ''}）`;
          if (ucsCan(d, L, 'sp', 'APP')) return 'dave 還能改 root/APP 的服務設定檔：要用 locale 限制在 root/DB';
          const x = other.find(([p]) => ucsCan(d, L, p));
          return !x || `dave 還能改${x[1]}`;
        },
      },
      { type: 'check', label: 'Hank 用 AD 的帳號登入，拿到 admin 角色', test: (s) => { const L = login(s, 'hank'); return !L.ok ? `hank 登入失敗：${L.why}` : L.roles.includes('admin') || `hank 的角色是 ${L.roles.join('、')}`; } },
      { type: 'check', label: 'Sam（不在任何對應的群組）用正確的 AD 密碼也不能登入', test: (s) => { const L = login(s, 'sam'), w = login(s, 'wendy'); if (!w.ok) return '先讓 AD 的帳號可以登入'; return !L.ok || `sam 登入成功了，角色是 ${L.roles.join('、')}：他看得到整個 UCS 的設定`; } },
      {
        type: 'check', label: '和 AD 之間的 LDAP 有加密',
        test(s) {
          const P = dom(s).ucsm.aaa.ldap.providers;
          return P.length ? P.every((p) => p.ssl) || 'Provider 沒有打開 Enable SSL：服務帳號和每個人的密碼都用明碼送出去' : '還沒有 LDAP Provider';
        },
      },
      {
        type: 'check', label: '演練：AD 整台關機，從 FI 的 console 用本機的 admin 還是登入得了',
        test(s) {
          if (!login(s, 'hank').ok) return '先讓 AD 的帳號可以登入';
          const c = cloneState(s);
          c.down = { ...(c.down || {}), dc: true };
          recompute(c);
          const L = ucsLogin(c, dom(c), 'admin', ADMINPW, 'console');
          return L.ok || `AD 一壞，console 也登入不了：${L.why}`;
        },
      },
      {
        type: 'ask', id: 'leave', label: 'Dave 離職了，人資在 AD 停用了他的帳號。UCS Manager 這邊還要做什麼，他才不能登入？',
        tip: '他的帳號存在哪裡？UCS Manager 登入的時候去問誰？',
        options: [
          { v: 'none', t: '不用做任何事：密碼是 AD 驗證的，停用之後就登入不了' },
          { v: 'map', t: '刪掉 DBA 的 Group Map', why: '其他的 DBA 還要用。對應的是群組，不是個人。' },
          { v: 'local', t: '到 Local Users 刪掉 dave', why: '他不是本機的帳號，Local Users 裡沒有他。' },
          { v: 'pek', t: '更換 LDAP 的 bind 密碼', why: '那是服務帳號的密碼，和 Dave 能不能登入沒有關係。' },
        ],
        answer: 'none',
        explain: '這就是用 AD 帳號取代共用 admin 的好處。反過來說，本機的 admin 密碼他也知道，要記得換掉。',
      },
    ],
    hints: [
      `使用者 → LDAP：新增 Provider ${AD}。Bind DN 是 ${SVC}，Base DN 是 ${BASE}，Enable SSL 打開，Filter 改成 sAMAccountName=$userid（預設的 cn=$userid 比對的是顯示名稱），Group Authorization 打開。`,
      '新增一個 Provider Group，把剛剛的 Provider 勾進去。使用者 → 驗證：Default 的 Realm 改成 LDAP、選這個 Provider Group。Console 不要動，留在 Local。',
      `使用者 → Locale：新增一個，只勾 root/DB。回到 LDAP → Group Maps：${G.adm} 給 admin、${G.net} 給 network、${G.dba} 給 server-profile 並勾剛剛的 locale。`,
      '驗證 → Role Policy for Remote Users 改成 No Login。最後到「試登入」用每個人的帳號試一次。',
    ],
    solve(s) {
      const A = dom(s).ucsm.aaa;
      A.locales['DB-Only'] = ['DB'];
      A.ldap.providers.push({ host: AD, bind: SVC, pass: SVCPW, base: BASE, port: 389, ssl: true, filter: 'sAMAccountName=$userid', groupAuth: true });
      A.ldap.groups['AD-Corp'] = [AD];
      A.ldap.maps.push({ dn: G.adm, roles: ['admin'], locales: [] }, { dn: G.net, roles: ['network'], locales: [] }, { dn: G.dba, roles: ['server-profile'], locales: ['DB-Only'] });
      A.def = { realm: 'ldap', group: 'AD-Corp' };
      A.domains.push({ name: 'Local', realm: 'local', group: '' });
      A.remote = 'no-login';
      s.answers = { ...s.answers, scope: 'rl', leave: 'none' };
      recompute(s);
    },
    recap: [
      '角色決定能改哪一類的設定，locale 決定能改哪些組織；角色之間是加起來的。',
      'LDAP 登入要四個地方都對：Provider、Provider Group、Group Map、驗證的網域；AD 的 Filter 用 sAMAccountName=$userid。',
      'Role Policy for Remote Users 預設給 read-only：不想讓沒對應到的人看到設定，要改成 No Login。',
      'Console Authentication 留在 Local：AD 或管理網路壞掉的時候還進得去。',
      '帳號在 AD 停用就登入不了；共用的 admin 密碼換掉、封存。',
    ],
  },
];
