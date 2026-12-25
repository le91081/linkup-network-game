// UCS Manager 的 Admin → User Management：本機帳號、角色、locale、LDAP（Provider、Provider Group、Group Map）、驗證的網域、試登入（engine/ucsaaa.js）
import { h, button, toast } from './dom.js';
import { note, cardHead, badge, kv, del, seg, sel, inp, field, toggle } from './form.js';
import { PRIVS, ROLES, ROLE_TEXT, aaaOf, authText, localeWhy, orgsOf, rolesOf, ucsLogin, ucsScope } from '../engine/ucsaaa.js';

const TABS = [['users', '本機帳號'], ['roles', '角色'], ['loc', 'Locale'], ['ldap', 'LDAP'], ['auth', '驗證'], ['try', '試登入']];

/** 一排核取方塊：改 list 裡有沒有這個值。before(下一個清單) 回傳原因就不讓它改 */
function checks(ctx, all, get, set, before) {
  const box = h('div', { class: 'ucs-vl' });
  for (const [v, t] of all) {
    const cb = h('input', { type: 'checkbox', checked: get().includes(v) });
    cb.addEventListener('change', () => {
      const next = cb.checked ? [...get(), v] : get().filter((x) => x !== v), why = before ? before(next) : '';
      if (why) { cb.checked = !cb.checked; toast(why, 'bad'); return; }
      set(next); ctx.commit(true);
    });
    box.append(h('label', { class: 'chk' }, cb, t));
  }
  if (!all.length) box.append(note('muted', '（還沒有任何項目）'));
  return box;
}

export function aaaSec(ctx, body, dom) {
  const { state, app } = ctx, u = dom.ucsm, A = aaaOf(dom);
  const ui = ((app.ucsUi ||= {})[dom.id + ':aaa'] ||= { tab: 'users', nu: { user: '', pass: '' }, nr: '', nl: '', np: '', ng: '', nm: '', nd: '', t: { user: '', pass: '', where: 'native' }, res: null });
  const orgs = orgsOf(dom), roles = Object.keys(rolesOf(dom)), locs = Object.keys(A.locales), pair = (l) => l.map((x) => [x, x]);
  const text = (obj, key, ph, w) => inp(ctx, () => obj[key], (v) => { obj[key] = v; }, { ph, w });
  const pw = (obj, key, ph) => { const el = h('input', { class: 'inp mono', type: 'password', placeholder: ph, autocomplete: 'off', value: obj[key] || '' }); el.addEventListener('change', () => { obj[key] = el.value; ctx.commit(false); }); return el; };
  const adder = (key, ph, label, fn) => h('div', { class: 'addrow' }, text(ui, key, ph, '14em'), button(label, { ic: 'plus', small: true, onclick: () => { const v = String(ui[key]).trim(); const why = !v ? '要輸入名稱' : fn(v); if (why) { toast(why, 'bad'); return; } ui[key] = ''; ctx.commit(true); } }));
  body.append(h('div', { class: 'card ucs-nav' }, seg(ctx, () => ui.tab, (v) => { ui.tab = v; }, TABS)));

  if (ui.tab === 'users') {
    const c = h('div', { class: 'card ucs-users' }, cardHead('Local Users', badge('on', `${A.users.length + 1} 個`)));
    c.append(h('div', { class: 'ucs-row' }, h('div', { class: 'ucs-name' }, h('b', { class: 'mono', text: 'admin' }), h('span', { class: 'muted', text: '內建的帳號，角色是 admin，不能刪' }))));
    A.users.forEach((x, k) => c.append(h('div', { class: 'ucs-sub', text: `帳號 ${x.user}` }),
      h('div', { class: 'ucs-line' }, h('b', { text: '角色' }), checks(ctx, pair(roles), () => x.roles, (l) => { x.roles = l; }, (l) => localeWhy(dom, l, x.locales)), del(() => { A.users.splice(k, 1); ctx.commit(true); }, `刪除帳號 ${x.user}`)),
      h('div', { class: 'ucs-line' }, h('b', { text: 'Locale' }), checks(ctx, pair(locs), () => x.locales, (l) => { x.locales = l; }, (l) => localeWhy(dom, x.roles, l)))));
    const N = ui.nu;
    c.append(h('div', { class: 'addrow' }, text(N, 'user', '帳號', '9em'), pw(N, 'pass', '密碼（至少 8 個字）'), button('新增帳號', { ic: 'plus', small: true, onclick: () => {
      if (!/^[A-Za-z][\w.-]{0,31}$/.test(N.user)) { toast('帳號：英文字母開頭，最多 32 個字', 'bad'); return; }
      if (N.user === 'admin' || A.users.some((x) => x.user === N.user)) { toast(`${N.user} 已經有了`, 'bad'); return; }
      if (String(N.pass).length < 8) { toast('密碼至少 8 個字', 'bad'); return; }
      if (A.users.length >= 47) { toast('最多 48 個本機帳號', 'bad'); return; }
      A.users.push({ user: N.user, pass: N.pass, roles: [], locales: [] }); ui.nu = { user: '', pass: '' }; ctx.commit(true);
    } })), note('muted', '沒有任何角色的帳號是 read-only。好幾個角色的權限會加起來。'));
    body.append(c);
    return;
  }
  if (ui.tab === 'roles') {
    const c = h('div', { class: 'card ucs-roles' }, cardHead('Roles', badge('on', `${roles.length} 個`)));
    for (const r of Object.keys(ROLES)) c.append(h('div', { class: 'ucs-line' }, h('b', { class: 'mono', text: r }), h('span', { text: ROLE_TEXT[r] })));
    for (const [n, p] of Object.entries(A.roles)) c.append(h('div', { class: 'ucs-line' }, h('b', { class: 'mono', text: n }), checks(ctx, PRIVS, () => p, (l) => { A.roles[n] = l; }), del(() => { delete A.roles[n]; for (const x of [...A.users, ...A.ldap.maps]) x.roles = x.roles.filter((y) => y !== n); ctx.commit(true); }, `刪除角色 ${n}`)));
    c.append(adder('nr', '自訂角色的名稱', '新增角色', (v) => { if (rolesOf(dom)[v]) return `${v} 已經有了`; A.roles[v] = []; return ''; }), note('muted', '每一個角色都能看全部的設定；差別在能改哪一類。'));
    body.append(c);
    return;
  }
  if (ui.tab === 'loc') {
    const c = h('div', { class: 'card ucs-locales' }, cardHead('Locales', badge('on', `${locs.length} 個`)));
    for (const n of locs) c.append(h('div', { class: 'ucs-line' }, h('b', { class: 'mono', text: n }), checks(ctx, [['root', 'root（全部）'], ...orgs.map((o) => [o, `root/${o}`])], () => A.locales[n], (l) => { A.locales[n] = l; }), del(() => { delete A.locales[n]; for (const x of [...A.users, ...A.ldap.maps]) x.locales = (x.locales || []).filter((y) => y !== n); ctx.commit(true); }, `刪除 locale ${n}`)));
    c.append(adder('nl', 'Locale 的名稱', '新增 Locale', (v) => { if (A.locales[v]) return `${v} 已經有了`; A.locales[v] = []; return ''; }), note('muted', 'Locale 是「哪些組織」：有 locale 的人，只能改那些組織底下的東西；沒有 locale 就是全部的組織。'));
    body.append(c, h('div', { class: 'card' }, cardHead('組織裡的服務設定檔'), ...u.sps.map((x) => kv(x.name, x.org ? `root/${x.org}` : 'root'))));
    return;
  }
  if (ui.tab === 'ldap') {
    A.ldap.providers.forEach((p, k) => {
      const c = h('div', { class: 'card ucs-prov' }, cardHead(`LDAP Provider ${p.host}`, del(() => { A.ldap.providers.splice(k, 1); for (const g of Object.keys(A.ldap.groups)) A.ldap.groups[g] = A.ldap.groups[g].filter((x) => x !== p.host); ctx.commit(true); }, `刪除 ${p.host}`)));
      c.append(field('Bind DN', text(p, 'bind', 'CN=…,OU=…,DC=…')), field('Password', pw(p, 'pass', 'Bind DN 的密碼')), field('Base DN', text(p, 'base', 'DC=corp,DC=local')), field('Port', inp(ctx, () => p.port, (v) => { p.port = +v || 389; }, { ph: '389' })),
        toggle(ctx, () => p.ssl, (v) => { p.ssl = v; }, 'Enable SSL（在 389 上用 STARTTLS 加密，AD 要有憑證）'), field('Filter', text(p, 'filter', 'sAMAccountName=$userid')),
        toggle(ctx, () => p.groupAuth, (v) => { p.groupAuth = v; }, 'Group Authorization（用 memberOf 的群組決定角色）'));
      body.append(c);
    });
    body.append(h('div', { class: 'card' }, cardHead('新增 LDAP Provider'), adder('np', 'AD 的 IP', '新增 Provider', (v) => { if (!/^\d+(\.\d+){3}$/.test(v)) return '輸入 AD 伺服器的 IP'; if (A.ldap.providers.some((x) => x.host === v)) return `${v} 已經有了`; A.ldap.providers.push({ host: v, bind: '', pass: '', base: '', port: 389, ssl: false, filter: 'cn=$userid', groupAuth: false }); return ''; })));
    const gc = h('div', { class: 'card ucs-pgroups' }, cardHead('LDAP Provider Groups'));
    for (const [g, l] of Object.entries(A.ldap.groups)) gc.append(h('div', { class: 'ucs-line' }, h('b', { class: 'mono', text: g }), checks(ctx, pair(A.ldap.providers.map((x) => x.host)), () => l, (n) => { A.ldap.groups[g] = n; }), del(() => { delete A.ldap.groups[g]; ctx.commit(true); }, `刪除 ${g}`)));
    gc.append(adder('ng', 'Provider Group 的名稱', '新增 Provider Group', (v) => { if (A.ldap.groups[v]) return `${v} 已經有了`; A.ldap.groups[v] = []; return ''; }));
    const mc = h('div', { class: 'card ucs-maps' }, cardHead('LDAP Group Maps', badge('on', `${A.ldap.maps.length} 筆`)));
    A.ldap.maps.forEach((m, k) => mc.append(h('div', { class: 'ucs-sub mono', text: m.dn }),
      h('div', { class: 'ucs-line' }, h('b', { text: '角色' }), checks(ctx, pair(roles), () => m.roles, (l) => { m.roles = l; }, (l) => localeWhy(dom, l, m.locales)), del(() => { A.ldap.maps.splice(k, 1); ctx.commit(true); }, `刪除 ${m.dn}`)),
      h('div', { class: 'ucs-line' }, h('b', { text: 'Locale' }), checks(ctx, pair(locs), () => m.locales, (l) => { m.locales = l; }, (l) => localeWhy(dom, m.roles, l)))));
    mc.append(adder('nm', 'CN=群組,OU=Groups,DC=corp,DC=local', '新增 Group Map', (v) => { if (!/^cn=[^,]+(,\s*(ou|cn|dc)=[^,]+)+$/i.test(v)) return '要寫群組完整的 DN：CN=…,OU=…,DC=…,DC=…'; if (A.ldap.maps.some((x) => x.dn.toLowerCase() === v.toLowerCase())) return '這個群組已經有了'; A.ldap.maps.push({ dn: v, roles: [], locales: [] }); return ''; }),
      note('muted', '一個人在好幾個群組裡，角色與 locale 會加起來。'));
    body.append(gc, mc);
    return;
  }
  const groups = Object.keys(A.ldap.groups);
  const realm = (x) => [field('Realm', sel(ctx, () => x.realm, (v) => { x.realm = v; }, [['local', 'Local'], ['ldap', 'LDAP']], { rerender: true })), ...(x.realm === 'ldap' ? [field('Provider Group', sel(ctx, () => x.group || '', (v) => { x.group = v; }, [['', '（沒有選）'], ...pair(groups)], { rerender: true }))] : [])];
  if (ui.tab === 'auth') {
    body.append(h('div', { class: 'card ucs-def' }, cardHead('Native Authentication · Default', badge('on', authText(A.def))), ...realm(A.def), note('muted', '登入畫面不選網域的時候用這個（網頁與 API）。')),
      h('div', { class: 'card ucs-con' }, cardHead('Native Authentication · Console', badge('on', authText(A.con))), ...realm(A.con), note('muted', '接 console 登入 FI 的時候用這個。')),
      h('div', { class: 'card ucs-remote' }, cardHead('Role Policy for Remote Users'), field('沒有對應到角色的遠端帳號', sel(ctx, () => A.remote, (v) => { A.remote = v; }, [['assign-default-role', 'Assign Default Role（給 read-only）'], ['no-login', 'No Login（不准登入）']], { rerender: true }))));
    const dc = h('div', { class: 'card ucs-doms' }, cardHead('Authentication Domains', badge('on', `${A.domains.length} 個`)));
    A.domains.forEach((d, k) => dc.append(h('div', { class: 'ucs-line' }, h('b', { class: 'mono', text: d.name }), h('span', { text: authText(d) }), del(() => { A.domains.splice(k, 1); ctx.commit(true); }, `刪除 ${d.name}`)), ...realm(d)));
    dc.append(adder('nd', '網域的名稱（登入畫面上選的）', '新增 Authentication Domain', (v) => { if (/^(native|console)$/i.test(v) || A.domains.some((x) => x.name === v)) return `不能用 ${v} 這個名稱`; if (A.domains.length >= 8) return '最多 8 個'; A.domains.push({ name: v, realm: 'local', group: '' }); return ''; }));
    body.append(dc);
    return;
  }
  const t = ui.t, r = ui.res;
  body.append(h('div', { class: 'card ucs-try' }, cardHead('試登入 UCS Manager'), field('Username', text(t, 'user', '帳號')), field('Password', pw(t, 'pass', '密碼')),
    field('Domain', sel(ctx, () => t.where, (v) => { t.where = v; }, [['native', '（Native）'], ...pair(A.domains.map((d) => d.name)), ['console', 'FI 的 console']])),
    h('div', { class: 'addrow' }, button('Log In', { small: true, kind: 'primary', onclick: () => { const x = ucsLogin(state, dom, t.user.trim(), t.pass, t.where); ui.res = { ...x, user: t.user.trim() }; ctx.commit(true); } })),
    r ? note(r.ok ? 'ok' : 'bad', r.ok ? `${r.user} 登入成功（${r.from}）· 角色 ${r.roles.join('、')}${r.locales.length ? ` · locale ${r.locales.join('、')}` : ''}` : r.why) : note('muted', '用同事的帳號試試看，會看到他拿到哪些角色、能改什麼。'),
    ...(r && r.ok ? ucsScope(dom, r).map((x) => note('muted', x)) : [])));
}
