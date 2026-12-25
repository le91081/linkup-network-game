// UCS Manager 的使用者管理：本機帳號、角色、locale（限制在哪些組織）、LDAP / AD 的群組對應、登入的網域
//
// 照 Cisco UCS Manager Administration Management Guide 4.2：
//   - 角色決定「能改哪一類的東西」，每個角色都能看全部；一個人有好幾個角色就是加起來
//   - locale 決定「能改哪些組織 (org) 底下的東西」，沒有 locale 就是全部的組織；不能配給有 admin、aaa、operations 角色的人
//   - LDAP：Provider（伺服器、Bind DN、Base DN、Filter、SSL）→ Provider Group → Authentication Domain 用它；
//     Group Authorization 打開之後，用使用者的 memberOf 對照 LDAP Group Maps，拿到角色與 locale
//   - 沒有對到任何角色的遠端帳號，看 Role Policy for Remote Users：Assign Default Role 是給 read-only，No Login 是不准登入
//   - Native Authentication 的 Console 建議留在 Local：LDAP 連不到的時候還有地方登入。內建的 admin 帳號不能刪
// 設定（在 d.ucsm 裡）：orgs: ['DB', 'APP']（root 底下的組織）、sps[].org 是服務設定檔所在的組織
//   aaa: { roles: { 自訂名稱: [權限] }, locales: { 名稱: [組織] }, users: [{ user, pass, roles, locales }],
//          ldap: { providers: [{ host, bind, base, port, ssl, filter, attr, pass, groupAuth }], groups: { 名稱: [host] }, maps: [{ dn, roles, locales }] },
//          domains: [{ name, realm: 'local' | 'ldap', group }], def: { realm, group }, con: { realm, group }, remote: 'assign-default-role' | 'no-login' }
import { ldapCheck } from './ldap.js';

/** 權限的類別（真的有幾十個，這裡併成登入之後做得到的幾大類） */
export const PRIVS = [['admin', '全部'], ['aaa', '帳號、角色、LDAP'], ['sp', '服務設定檔'], ['lan', 'VLAN、vNIC 範本'], ['san', 'VSAN、vHBA、儲存政策'], ['equip', '刀鋒、機箱（開關機、除役）'], ['sec', '伺服器的安全政策'], ['ops', '事件、備份、紀錄'], ['power', '電源管理']];
export const ROLES = { admin: ['admin'], aaa: ['aaa'], network: ['lan'], storage: ['san'], 'server-profile': ['sp'], 'server-compute': ['sp'], 'server-equipment': ['equip'], 'server-security': ['sec'], operations: ['ops'], 'facility-manager': ['power'], 'read-only': [] };
export const ROLE_TEXT = { admin: 'Administrator：全部都能改', aaa: 'AAA Administrator：帳號、角色與 AAA', network: 'Network Administrator：FI 與 LAN 的設定', storage: 'Storage Administrator：SAN 與儲存的設定', 'server-profile': 'Server Profile Administrator：服務設定檔', 'server-compute': 'Server Compute：服務設定檔的大部分（vNIC / vHBA 的建立除外）', 'server-equipment': 'Server Equipment Administrator：實體的伺服器', 'server-security': 'Server Security Administrator：伺服器的安全設定', operations: 'Operations：系統紀錄、事件', 'facility-manager': 'Facility Manager：電源', 'read-only': 'Read-Only：只能看' };
const NO_LOCALE = ['admin', 'aaa', 'operations'];

export const newAaa = () => ({ roles: {}, locales: {}, users: [], ldap: { providers: [], groups: {}, maps: [] }, domains: [], def: { realm: 'local', group: '' }, con: { realm: 'local', group: '' }, remote: 'assign-default-role' });
/** 這個網域的使用者設定；沒有就建一份出廠的（只有 admin） */
export const aaaOf = (dom) => (dom.ucsm.aaa ||= newAaa());
export const orgsOf = (dom) => dom.ucsm.orgs || [];
export const rolesOf = (dom) => ({ ...ROLES, ...aaaOf(dom).roles });

/** 角色與 locale 能不能一起用：'' 或原因 */
export function localeWhy(dom, roles, locales) {
  if (!locales.length) return '';
  const R = rolesOf(dom), bad = roles.find((r) => NO_LOCALE.includes(r) || (R[r] || []).some((p) => ['admin', 'aaa', 'ops'].includes(p)));
  return bad ? `有 ${bad} 角色的帳號不能指定 locale：這些權限是整個網域的，沒有辦法限制在某個組織` : '';
}
const authText = (a) => (a.realm === 'ldap' ? `LDAP（${a.group || '沒有指定 provider group'}）` : 'Local');
export { authText };

/**
 * 登入 UCS Manager。where：'native'（預設的驗證）、'console'（序列埠 / SSH 到 FI 的 console）或 Authentication Domain 的名稱。
 * 回傳 { ok, why, roles, locales, from }
 */
export function ucsLogin(state, dom, user, pass, where = 'native') {
  const A = aaaOf(dom), no = (why) => ({ ok: false, why, roles: [], locales: [] });
  if (!user) return no('沒有輸入帳號');
  const dm = where === 'native' ? A.def : where === 'console' ? A.con : A.domains.find((x) => x.name === where);
  if (!dm) return no(`沒有 ${where} 這個 Authentication Domain`);
  if (dm.realm !== 'ldap') {
    if (user === 'admin') return pass === (dom.ucsm.adminPass || 'admin') ? { ok: true, why: '', roles: ['admin'], locales: [], from: '本機帳號' } : no('Login Error: Authentication failed（admin 的密碼不對）');
    const u = A.users.find((x) => x.user === user);
    if (!u || u.pass !== pass) return no('Login Error: Authentication failed（本機帳號沒有這個人，或密碼不對）');
    return { ok: true, why: '', roles: u.roles.length ? u.roles : ['read-only'], locales: u.locales || [], from: '本機帳號' };
  }
  const hosts = A.ldap.groups[dm.group];
  if (!hosts || !hosts.length) return no(`Provider Group「${dm.group || '（沒有指定）'}」裡沒有任何 LDAP Provider`);
  let why = '';
  for (const host of hosts) {
    const p = A.ldap.providers.find((x) => x.host === host);
    if (!p) { why = `LDAP Provider ${host} 不存在`; continue; }
    const f = /^\(?(\w+)=\$userid\)?$/i.exec(String(p.filter || '').trim());
    if (!f) return no(`Filter「${p.filter || '（空的）'}」找不到人：要有 $userid，AD 用 sAMAccountName=$userid`);
    const r = ldapCheck(state, dom, { server: host, port: p.port || 389, cnid: f[1], dn: p.base, username: p.bind, password: p.pass, secure: p.ssl ? 'starttls' : 'disable', vrf: mgmtVrf(dom) }, user, pass, '');
    if (!r.ok) { why = r.why; if (/^連不到/.test(why)) continue; return no(why); } // 只有連不到才換下一台；帳號密碼不對就是不對
    const ad = state.devices[r.srv].ad, me = ad.users.find((x) => x.user.toLowerCase() === user.toLowerCase());
    const roles = new Set(), locales = new Set();
    let free = false; // 有一個對應沒有限制 locale，加起來就是全部的組織
    if (p.groupAuth) for (const m of A.ldap.maps) if ((me.groups || []).some((g) => sameDn(m.dn, g, ad))) { m.roles.forEach((x) => roles.add(x)); if ((m.locales || []).length) m.locales.forEach((x) => locales.add(x)); else if (m.roles.length) free = true; }
    if (!roles.size) {
      if (A.remote === 'no-login') return no(`${user} 的密碼正確，可是${p.groupAuth ? '沒有對應到任何 LDAP Group Map' : ' Provider 沒有打開 Group Authorization，拿不到角色'}：Role Policy for Remote Users 是 No Login，不能登入`);
      return { ok: true, why: '', roles: ['read-only'], locales: [], from: `LDAP ${host}（沒有對應到群組：給預設的 read-only）` };
    }
    return { ok: true, why: '', roles: [...roles], locales: free ? [] : [...locales], from: `LDAP ${host}` };
  }
  return no(why || 'LDAP 驗證失敗');
}
const mgmtVrf = (d) => (d.ifaces.find((i) => i.id === 'mgmt0') || {}).vrf || ''; // UCS Manager 從 mgmt0 出去
/** Group Map 的 DN 和 AD 的群組是不是同一個（要寫完整的 DN） */
export function groupDn(g, ad) { return `CN=${g},${((ad.groupOu || {})[g]) || 'OU=Groups'},${ad.base}`; }
const flat = (x) => String(x).toLowerCase().replace(/\s*,\s*/g, ',').trim();
const sameDn = (dn, g, ad) => flat(dn) === flat(groupDn(g, ad));

/** 登入之後能不能改某一類的東西；org 是服務設定檔等有組織的東西所在的組織 */
export function ucsCan(dom, login, priv, org = null) {
  if (!login.ok) return false;
  const R = rolesOf(dom), P = login.roles.flatMap((r) => R[r] || []);
  if (P.includes('admin')) return true;
  if (!P.includes(priv)) return false;
  if (org == null || !login.locales.length) return true;
  const L = aaaOf(dom).locales;
  return login.locales.some((l) => (L[l] || []).some((o) => o === 'root' || o === org));
}
/** 給「試登入」看的：能改什麼 */
export function ucsScope(dom, login) {
  const can = PRIVS.slice(1).filter(([p]) => ucsCan(dom, login, p)).map(([, t]) => t);
  if (login.roles.some((r) => (rolesOf(dom)[r] || []).includes('admin'))) return ['全部的設定'];
  if (!can.length) return ['只能看，什麼都不能改'];
  const L = aaaOf(dom).locales, orgs = [...new Set(login.locales.flatMap((l) => L[l] || []))];
  return [`能改：${can.join('、')}`, login.locales.length ? `只在這些組織：${orgs.map((o) => (o === 'root' ? 'root（全部）' : `root/${o}`)).join('、') || '（locale 裡沒有任何組織）'}` : '在所有的組織'];
}
