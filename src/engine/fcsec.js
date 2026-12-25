// Cisco MDS 的安全：port security、fabric binding、使用者與角色（RBAC）
//
// 照 Cisco MDS 9000 Series Security Configuration Guide 9.x：
//   port security   介面這一層：這個 VSAN 裡，哪個 WWN 可以從哪個介面登入。不合的登入被拒絕，那個埠關掉，修好之後要自己 no shutdown。
//                   port-security activate vsan N 會打開 auto-learn：現在已經登入的都學進來（也包括不該在那裡的），
//                   確認過之後 no port-security auto-learn vsan N，之後沒登記的就進不來
//   fabric binding  交換器這一層：這個 VSAN 裡只有列出來的 sWWN（與 domain ID）能用 ISL 接進來，其他的 ISL 隔離。
//                   每一台交換器都要自己設（不會用 CFS 發給別台），也不會自動學
//   角色            預設 network-admin（全部）、network-operator（只能看）。自訂的角色最多 16 條規則，照編號一條一條套用，後面的蓋過前面的；
//                   vsan policy deny 之後只剩 permit vsan 列出來的那幾個。一個人有好幾個角色就是全部加起來
// 設定：d.fc.psec = { on, vsans: { VSAN: { db: [e], act: [e] | null, learn } } }   e = { wwn, sw?（是交換器的 sWWN）, port, learnt? }
//       d.fc.fbind = { on, vsans: { VSAN: { db: [{ wwn, dom? }], act: [..] | null } } }
//       d.fc.roles = { 名稱: { rules: [{ n, act, type, feat }], deny: true | false, vsans: [..] } }、d.fc.users = [{ user, pass, roles: [..] }]
// 執行期：state.dyn.fcErr['設備:埠'] = { why }（被 port security 關掉的埠）；state.dyn.fcViol[設備] = [{ kind, vsan, port, wwn, sw, at, n, why }]
import { hash } from './sim/core.js';
import { iosClock } from './ops.js';

const hex2 = (n) => (n & 255).toString(16).padStart(2, '0');
/** 交換器自己的 WWN（show wwn switch） */
export const swwnOf = (d) => { const h = hash('swwn/' + d.id); return `20:00:00:3a:9c:${hex2(h >>> 16)}:${hex2(h >>> 8)}:${hex2(h)}`; };
const WWN = /^([0-9a-f]{2}:){7}[0-9a-f]{2}$/i;
const psOf = (d, v) => { const p = d.fc.psec; return p && p.on ? p.vsans[v] : null; };
const fbOf = (d, v) => { const p = d.fc.fbind; return p && p.on ? p.vsans[v] : null; };

function violate(state, d, x) {
  const list = (((state.dyn ||= {}).fcViol ||= {})[d.id] ||= []), e = list.find((y) => y.kind === x.kind && y.vsan === x.vsan && y.port === x.port && y.wwn === x.wwn);
  if (e) { if (e.at !== state.clock) { e.n++; e.at = state.clock; } } else { list.push({ ...x, at: state.clock || 0, n: 1 }); if (list.length > 30) list.shift(); }
}
const hit = (list, wwn, port) => list.some((e) => (e.wwn === wwn || e.wwn === '*') && (!e.port || e.port === port));

/** 這個 WWN 從這個埠登入行不行。學習中的時候把新的記下來。回傳 '' 或拒絕的原因 */
export function psecLogin(state, d, vsan, port, wwn, { sw = false, soft = false } = {}) {
  const P = psOf(d, vsan);
  if (!P || !P.act) return '';
  if (hit(P.act, wwn, port)) return '';
  const bound = P.act.find((e) => e.wwn === wwn && e.port);
  if (!bound && P.learn) { P.act.push({ wwn, port, ...(sw ? { sw: true } : {}), learnt: true }); return ''; }
  const why = bound ? `port security：${wwn} 只能從 ${bound.port} 登入，不能從 ${port}` : `port security：${wwn} 不在 VSAN ${vsan} 的 active database 裡`;
  violate(state, d, { kind: 'psec', vsan, port, wwn, sw, why });
  if (!soft) ((state.dyn ||= {}).fcErr ||= {})[d.id + ':' + port] = { why, wwn };
  return why;
}
/** 被 port security 關掉的埠：原因；沒有是 null */
export const portErr = (state, d, port) => (((state.dyn || {}).fcErr || {})[d.id + ':' + port] || {}).why || null;
export const clearPortErr = (state, d, port) => { const E = (state.dyn || {}).fcErr; if (E) delete E[d.id + ':' + port]; };
/** ISL：對面的 sWWN 在不在這一台的 fabric binding 清單裡。回傳 '' 或隔離的原因 */
export function bindCheck(state, d, vsan, port, peer, dom) {
  const F = fbOf(d, vsan);
  if (!F || !F.act) return '';
  const w = swwnOf(peer), e = F.act.find((x) => x.wwn === w);
  const why = !e ? `fabric binding：${peer.name} 的 sWWN ${w} 不在 VSAN ${vsan} 的清單裡` : e.dom && +e.dom !== +dom ? `fabric binding：${peer.name} 的 domain 是 ${dom}，清單寫的是 ${e.dom}` : '';
  if (why) violate(state, d, { kind: 'fbind', vsan, port, wwn: w, sw: true, why: e ? 'Domain mismatch' : 'sWWN not found' });
  return why;
}
/** 現在登入在這台交換器上的（port security 用）：[{ wwn, port, sw }] */
function present(state, d, vsan) {
  const fc = (state.rt || {}).fc || {}, o = ((fc.flogi || {})[d.id] || []).filter((r) => r.vsan === vsan).map((r) => ({ wwn: r.pwwn, port: r.port }));
  for (const [pid, p] of Object.entries((fc.ports || {})[d.id] || {})) {
    if (!p.up || p.role !== 'E' || p.vsan !== vsan) continue;
    const l = state.rt.links[d.id + ':' + pid], peer = l && state.devices[l.dev];
    if (peer) o.push({ wwn: swwnOf(peer), port: pid, sw: true });
  }
  return o;
}

// ───────────────────────── 角色 ─────────────────────────

const BASE = { 'network-admin': { desc: 'Predefined Network Admin group. This role cannot be modified.', rules: ['config', 'exec', 'show', 'clear', 'debug'] }, 'network-operator': { desc: 'Predefined Network Operator group. This role cannot be modified.', rules: ['show'] } };
/** 打的這一行是哪一種指令、屬於哪個功能、動到哪個 VSAN */
export function classify(mode, line) {
  const t = line.trim().toLowerCase().replace(/^no\s+/, ''), vs = /\bvsan\s+(\d+)/.exec(t), vsan = vs ? +vs[1] : null;
  const feat = /^(show\s+|clear\s+|debug\s+)?(zone|zoneset)\b/.test(t) ? 'zone' : /device-alias/.test(t) ? 'device-alias' : /port-security/.test(t) ? 'port-security' : /fabric-binding/.test(t) ? 'fabric-binding'
    : /^(show\s+)?(interface|int)\b/.test(t) ? 'interface' : /^(show\s+)?vsan\b/.test(t) ? 'vsan' : /^(show\s+)?(username|role|user-account)\b/.test(t) ? 'aaa' : /^feature\s+(\S+)/.test(t) ? /^feature\s+(\S+)/.exec(t)[1] : '';
  const type = /^sh(ow)?\b/.test(t) ? 'show' : /^clear\b/.test(t) ? 'clear' : /^debug\b/.test(t) ? 'debug' : mode === 'exec' ? (/^conf/.test(t) ? 'enter' : 'exec') : 'config';
  const sub = { zone: 'zone', zoneset: 'zone', alias: 'device-alias', psdb: 'port-security', fbdb: 'fabric-binding', if: 'interface', vsandb: 'vsan', role: 'aaa', rolevsan: 'aaa' }[mode];
  return { type, feat: feat || (type === 'config' ? sub || '' : ''), vsan };
}
function roleAllows(r, name, c) {
  const b = BASE[name];
  if (b) return c.type === 'enter' ? b.rules.includes('config') : b.rules.includes(c.type);
  if (!r) return false;
  const rules = [...r.rules].sort((x, y) => x.n - y.n);
  if (c.type === 'enter') return rules.some((x) => x.act === 'permit' && x.type === 'config');
  let ok = false;
  for (const x of rules) if (x.type === c.type && (!x.feat || x.feat === c.feat)) ok = x.act === 'permit';
  if (ok && c.vsan != null && r.deny && !(r.vsans || []).includes(c.vsan)) return false;
  return ok;
}
/** 這個帳號可不可以打這一行。vsan：在 zone 之類的子模式裡，前一行決定的 VSAN */
export function mdsAllowed(d, user, mode, line, vsan = null) {
  if (user === 'admin') return true;
  const u = (d.fc.users || []).find((x) => x.user === user);
  if (!u) return false;
  const c = classify(mode, line);
  if (c.vsan == null) c.vsan = vsan;
  return u.roles.some((n) => roleAllows((d.fc.roles || {})[n], n, c));
}
const vsList = (s) => { const o = []; for (const p of String(s).split(',')) { const m = /^(\d+)(?:-(\d+))?$/.exec(p.trim()); if (!m) return null; for (let k = +m[1]; k <= +(m[2] || m[1]); k++) o.push(k); } return o; };
const vsText = (l) => { const s = [...new Set(l)].sort((a, b) => a - b), o = []; for (let i = 0; i < s.length; i++) { let j = i; while (s[j + 1] === s[j] + 1) j++; o.push(i === j ? `${s[i]}` : `${s[i]}-${s[j]}`); i = j; } return o.join(','); };

// ───────────────────────── 設定指令 ─────────────────────────

export const SEC_PROMPT = { psdb: '(config-port-security)#', fbdb: '(config-fabric-binding)#', role: '(config-role)#', rolevsan: '(config-role-vsan)#' };
const ports = (d, s) => {
  const m = /^(?:interface\s+)?fc\s*(\d+)\/(\d+)(?:\s*-\s*(?:fc\s*\d+\/)?(\d+))?$/i.exec(s.trim());
  if (!m) return null;
  const o = []; for (let k = +m[2]; k <= +(m[3] || m[2]); k++) o.push(`fc${m[1]}/${k}`);
  return o.every((p) => d.fc.ports[p]) ? o : null;
};

/** 設定模式與它底下的子模式。不是這裡的指令回傳 null，處理了回傳 { out, changed } */
export function secConfig(state, d, S, t) {
  const lw = t.toLowerCase(), fc = d.fc, ok = (out = [], changed = true) => ({ out, changed }), bad = (...out) => ({ out, changed: false });
  let m;
  const ps = () => (fc.psec ||= { on: false, vsans: {} }), fb = () => (fc.fbind ||= { on: false, vsans: {} });
  const psv = (v) => (ps().vsans[v] ||= { db: [], act: null, learn: false }), fbv = (v) => (fb().vsans[v] ||= { db: [], act: null });
  const noV = (v) => (v in fc.vsans ? null : bad(`% VSAN ${v} 不存在`));
  // ── 子模式 ──
  if (S.mode === 'psdb') {
    m = /^(no\s+)?(pwwn|swwn|nwwn|any-wwn)\s*(\S+:\S+)?(?:\s+interface\s+(.+?))?$/i.exec(t);
    if (m) {
      const any = m[2].toLowerCase() === 'any-wwn', P = psv(S.cur.vsan), list = m[4] ? ports(d, m[4]) : [null];
      if (!any && !WWN.test(m[3] || '')) return bad('% WWN 的格式：xx:xx:xx:xx:xx:xx:xx:xx');
      if (!list) return bad(`% 沒有 ${m[4]} 這個介面`);
      const w = any ? '*' : m[3].toLowerCase(), sw = m[2].toLowerCase() === 'swwn';
      for (const p of list) {
        P.db = P.db.filter((e) => !(e.wwn === w && (e.port || null) === p));
        if (!m[1]) P.db.push({ wwn: w, port: p, ...(sw ? { sw: true } : {}) });
      }
      return ok(P.act ? ['（改的是設定用的 config database：要再 port-security activate 一次才會生效）'] : []);
    }
  }
  if (S.mode === 'fbdb') {
    m = /^(no\s+)?swwn\s+(\S+)(?:\s+domain\s+(\d+))?$/i.exec(t);
    if (m) {
      if (!WWN.test(m[2])) return bad('% sWWN 的格式：xx:xx:xx:xx:xx:xx:xx:xx（在那一台交換器上 show wwn switch）');
      const F = fbv(S.cur.vsan), w = m[2].toLowerCase();
      F.db = F.db.filter((e) => e.wwn !== w);
      if (!m[1]) F.db.push({ wwn: w, ...(m[3] ? { dom: +m[3] } : {}) });
      return ok(F.act ? ['（改的是 config database：要再 fabric-binding activate 一次才會生效）'] : []);
    }
  }
  if (S.mode === 'role') {
    const r = fc.roles[S.cur.name];
    m = /^rule\s+(\d+)\s+(permit|deny)\s+(clear|config|debug|exec|show)(?:\s+feature\s+(\S+))?$/i.exec(t);
    if (m) {
      if (+m[1] < 1 || +m[1] > 16) return bad('% 規則的編號是 1 – 16（一個角色最多 16 條）');
      r.rules = [...r.rules.filter((x) => x.n !== +m[1]), { n: +m[1], act: m[2].toLowerCase(), type: m[3].toLowerCase(), feat: (m[4] || '').toLowerCase() }];
      return ok();
    }
    if ((m = /^no\s+rule\s+(\d+)$/i.exec(t))) { r.rules = r.rules.filter((x) => x.n !== +m[1]); return ok(); }
    if (lw === 'vsan policy deny') { r.deny = true; S.mode = 'rolevsan'; return ok(['（這個角色現在一個 VSAN 都不能動：用 permit vsan <清單> 開放）']); }
    if (lw === 'no vsan policy deny') { r.deny = false; r.vsans = []; return ok(); }
    if (/^description\s+/.test(lw)) { r.desc = t.replace(/^\S+\s+/, ''); return ok(); }
  }
  if (S.mode === 'rolevsan' && (m = /^(no\s+)?permit\s+vsan\s+(\S+)$/i.exec(t))) {
    const r = fc.roles[S.cur.name], l = vsList(m[2]);
    if (!l) return bad('% 用法：permit vsan 10-30');
    r.vsans = m[1] ? (r.vsans || []).filter((v) => !l.includes(v)) : [...new Set([...(r.vsans || []), ...l])];
    return ok();
  }
  // ── 全域 ──
  if ((m = /^(no\s+)?feature\s+(port-security|fabric-binding)$/.exec(lw))) {
    const k = m[2] === 'port-security' ? 'psec' : 'fbind';
    if (m[1]) delete fc[k]; else (fc[k] ||= { on: true, vsans: {} }).on = true;
    S.mode = 'config'; S.cur = null;
    return ok();
  }
  if (/^(no\s+)?port-security\b/.test(lw)) {
    if (!(fc.psec && fc.psec.on)) return bad("% Invalid command at '^' marker.", '  ↳ 先 feature port-security');
    if ((m = /^port-security database vsan (\d+)$/.exec(lw))) { const e = noV(+m[1]); if (e) return e; psv(+m[1]); S.mode = 'psdb'; S.cur = { vsan: +m[1] }; return ok([], false); }
    if ((m = /^port-security activate vsan (\d+)((?: no-auto-learn| force)*)$/.exec(lw))) {
      const v = +m[1], e = noV(v);
      if (e) return e;
      const P = psv(v), learn = !/no-auto-learn/.test(m[2]), force = /force/.test(m[2]), here = present(state, d, v);
      if (P.act && P.learn && !force) return bad('Activation rejected: auto-learn is enabled', '  ↳ 先 no port-security auto-learn vsan ' + v + '，或加 force');
      const next = P.db.map((x) => ({ ...x }));
      const out = here.filter((h) => !hit(next, h.wwn, h.port) && (!learn || next.some((x) => x.wwn === h.wwn && x.port)));
      if (out.length && !force) return bad('Activation rejected: conflicting logins', ...out.map((h) => `  ↳ 現在登入中的 ${h.wwn}（${h.port}）不在 database 裡：先加進去，或用 force（它會被登出）`));
      if (learn) for (const h of here) if (!hit(next, h.wwn, h.port)) next.push({ ...h, learnt: true });
      P.act = next; P.learn = learn;
      return ok([...(learn ? [`（auto-learn 是開的：現在登入中的 ${here.length} 個都學進 active database 了。用 show port-security database active vsan ${v} 確認每一筆都是該在那裡的，再 no port-security auto-learn vsan ${v}）`] : [])]);
    }
    if ((m = /^no port-security activate vsan (\d+)$/.exec(lw))) { const P = psv(+m[1]); P.act = null; P.learn = false; return ok(); }
    if ((m = /^(no )?port-security auto-learn vsan (\d+)$/.exec(lw))) { const P = psv(+m[2]); if (!P.act) return bad(`% VSAN ${m[2]} 的 port security 還沒有 activate`); P.learn = !m[1]; return ok(); }
    return bad("% Invalid command at '^' marker.", '  ↳ port-security database vsan N、port-security activate vsan N [force] [no-auto-learn]、no port-security auto-learn vsan N');
  }
  if (/^(no\s+)?fabric-binding\b/.test(lw)) {
    if (!(fc.fbind && fc.fbind.on)) return bad("% Invalid command at '^' marker.", '  ↳ 先 feature fabric-binding');
    if ((m = /^fabric-binding database vsan (\d+)$/.exec(lw))) { const e = noV(+m[1]); if (e) return e; fbv(+m[1]); S.mode = 'fbdb'; S.cur = { vsan: +m[1] }; return ok([], false); }
    if ((m = /^fabric-binding activate vsan (\d+)( force)?$/.exec(lw))) {
      const v = +m[1], F = fbv(v), me = swwnOf(d), here = present(state, d, v).filter((x) => x.sw);
      const miss = [...(F.db.some((x) => x.wwn === me) ? [] : [[me, '這台交換器自己']]), ...here.filter((x) => !F.db.some((y) => y.wwn === x.wwn)).map((x) => [x.wwn, `接在 ${x.port} 的交換器`])];
      if (miss.length && !m[2]) return bad('Activation rejected: conflicting switches', ...miss.map(([w, who]) => `  ↳ ${w}（${who}）不在 database 裡：該留的加進去，不該留的用 force（它的 ISL 會被隔離）`));
      if (!F.db.some((x) => x.wwn === me)) return bad('Activation rejected', `  ↳ 這台交換器自己的 sWWN ${me} 也要在清單裡`);
      F.act = F.db.map((x) => ({ ...x }));
      return ok();
    }
    if ((m = /^no fabric-binding activate vsan (\d+)$/.exec(lw))) { fbv(+m[1]).act = null; return ok(); }
    return bad("% Invalid command at '^' marker.", '  ↳ fabric-binding database vsan N → swwn <sWWN> [domain <id>]、fabric-binding activate vsan N [force]');
  }
  if ((m = /^role name (\S+)$/i.exec(t))) { if (BASE[m[1]]) return bad('% This role cannot be modified'); (fc.roles ||= {})[m[1]] ||= { rules: [], deny: false, vsans: [] }; S.mode = 'role'; S.cur = { name: m[1] }; return ok(); }
  if ((m = /^no role name (\S+)$/i.exec(t))) { if (!(fc.roles || {})[m[1]]) return bad(`% Role ${m[1]} does not exist`); delete fc.roles[m[1]]; return ok(); }
  if ((m = /^username (\S+)(?: password (?:0 |5 )?(\S+))?(?: role (\S+))?$/i.exec(t))) {
    const [, n, pw, role] = m, us = (fc.users ||= []);
    if (n === 'admin') return bad('（這個模擬的 admin 永遠是 network-admin）');
    if (role && !BASE[role] && !(fc.roles || {})[role]) return bad(`% Role ${role} does not exist`);
    let u = us.find((x) => x.user === n);
    if (!u && !pw) return bad('% 新的帳號要有密碼：username <名稱> password <密碼> role <角色>');
    if (pw && (pw.length < 8 || !/\d/.test(pw) || !/[A-Za-z]/.test(pw))) return bad('password is weak', '  ↳ 至少 8 個字，要有英文和數字');
    if (!u) us.push(u = { user: n, pass: pw, roles: role ? [] : ['network-operator'] });
    if (pw) u.pass = pw;
    if (role && !u.roles.includes(role)) u.roles.push(role);
    return ok();
  }
  if ((m = /^no username (\S+)(?: role (\S+))?$/i.exec(t))) {
    const u = (fc.users || []).find((x) => x.user === m[1]);
    if (!u) return bad(`% User ${m[1]} does not exist`);
    if (m[2]) u.roles = u.roles.filter((x) => x !== m[2]); else fc.users = fc.users.filter((x) => x !== u);
    return ok();
  }
  return null;
}
/** 特權模式：port-security database copy vsan N（active → config，學到的才留得住） */
export function secExec(d, lw) {
  const m = /^port-security database (copy|diff active) vsan (\d+)$/.exec(lw);
  if (!m) return null;
  const P = psOf(d, +m[2]);
  if (!P || !P.act) return { out: [`% VSAN ${m[2]} 的 port security 沒有 activate`], changed: false };
  if (m[1] === 'copy') { P.db = P.act.map(({ learnt, ...e }) => { void learnt; return e; }); return { out: [], changed: true }; }
  const add = P.act.filter((a) => !P.db.some((b) => b.wwn === a.wwn && b.port === a.port)), del = P.db.filter((b) => !P.act.some((a) => b.wwn === a.wwn && b.port === a.port));
  return { out: ['Legend: "+" New Entry, "-" Missing Entry, "*" Possible Conflict Entry', '-'.repeat(45), ...add.map((e) => `- ${e.sw ? 'swwn' : 'pwwn'} ${e.wwn} ${e.port || ''}`), ...del.map((e) => `+ ${e.sw ? 'swwn' : 'pwwn'} ${e.wwn} ${e.port || ''}`), ...(add.length + del.length ? [] : ['（兩份一樣）'])], changed: false };
}

/** running-config 的這一段 */
export function secLines(d) {
  const o = [], { psec, fbind, roles, users } = d.fc;
  for (const [n, r] of Object.entries(roles || {})) o.push(`role name ${n}`, ...(r.desc ? [`  description ${r.desc}`] : []), ...[...r.rules].sort((a, b) => a.n - b.n).map((x) => `  rule ${x.n} ${x.act} ${x.type}${x.feat ? ` feature ${x.feat}` : ''}`), ...(r.deny ? ['  vsan policy deny', ...(r.vsans.length ? [`    permit vsan ${vsText(r.vsans)}`] : [])] : []));
  for (const u of users || []) o.push(...u.roles.map((r, k) => `username ${u.user} ${k ? '' : 'password 5 ******** '}role ${r}`));
  for (const [v, P] of Object.entries((psec && psec.vsans) || {})) { if (P.db.length) o.push(`port-security database vsan ${v}`, ...P.db.map((e) => `  ${e.wwn === '*' ? 'any-wwn' : `${e.sw ? 'swwn' : 'pwwn'} ${e.wwn}`}${e.port ? ` interface ${e.port}` : ''}`)); if (P.act) o.push(`port-security activate vsan ${v}`, ...(P.learn ? [] : [`no port-security auto-learn vsan ${v}`])); }
  for (const [v, F] of Object.entries((fbind && fbind.vsans) || {})) { if (F.db.length) o.push(`fabric-binding database vsan ${v}`, ...F.db.map((e) => `  swwn ${e.wwn}${e.dom ? ` domain ${e.dom}` : ''}`)); if (F.act) o.push(`fabric-binding activate vsan ${v}`); }
  return o;
}

// ───────────────────────── show ─────────────────────────

/** 不認得回傳 null */
export function secShow(state, d, what) {
  const w = what.trim().toLowerCase(), vm = / vsan (\d+)$/.exec(w), vf = vm ? +vm[1] : null, base = w.replace(/ vsan \d+$/, ''), pad = (s, n) => String(s).padEnd(n);
  const need = (k, n) => (d.fc[k] && d.fc[k].on ? null : ["% Invalid command at '^' marker.", `  ↳ ${n} 沒有啟用（feature ${n}）`]);
  const viol = (k) => (((state.dyn || {}).fcViol || {})[d.id] || []).filter((x) => x.kind === k && (vf == null || x.vsan === vf));
  const when = iosClock(state, d).replace(/^[*.]/, ''), line = (n) => '-'.repeat(n);
  if (base === 'wwn switch') return [`Switch WWN is ${swwnOf(d)}`];
  if (/^port-security\b/.test(base)) {
    const e = need('psec', 'port-security');
    if (e) return e;
    const vs = Object.entries(d.fc.psec.vsans).filter(([v]) => vf == null || +v === vf);
    if (/^port-security database( active)?$/.test(base)) {
      const act = / active$/.test(base), rows = vs.flatMap(([v, P]) => (act ? P.act || [] : P.db).map((x) => [v, x]));
      return [line(88), pad('VSAN', 6) + pad('Logging-in Entity', 34) + pad('Logging-in Point ( Interface)', 34) + (act ? 'Learnt' : ''), line(88),
        ...rows.map(([v, x]) => pad(v, 6) + pad(x.wwn === '*' ? '*' : `${x.wwn}(${x.sw ? 'swwn' : 'pwwn'})`, 34) + pad(x.port ? `${swwnOf(d)}(${x.port})` : '*', 34) + (act && x.learnt ? 'Yes' : '')), `[Total ${rows.length} entries]`];
    }
    if (base === 'port-security violations') {
      const l = viol('psec');
      return [line(92), pad('VSAN', 10) + pad('Interface', 14) + pad('Logging-in Entity', 34) + pad('Last-Time', 24) + '[Repeat count]', line(92), ...l.map((x) => pad(x.vsan, 10) + pad(x.port, 14) + pad(`${x.wwn}(${x.sw ? 'swwn' : 'pwwn'})`, 34) + pad(when, 24) + `[${x.n}]`), `[Total ${l.length} entries]`];
    }
    if (base === 'port-security status') return vs.length ? vs.map(([v, P]) => `VSAN ${v} :${P.act ? `Activated database, auto-learning is ${P.learn ? 'enabled' : 'disabled'}` : 'No Active database, auto-learning is disabled'}`) : ['（還沒有任何 VSAN 設定 port security）'];
    if (base === 'port-security statistics') return vs.flatMap(([v, P]) => { const on = present(state, d, +v).length, n = viol('psec').filter((x) => x.vsan === +v).reduce((a, x) => a + x.n, 0); return [`Statistics For VSAN: ${v}`, line(24), `Number of pWWN permit: ${P.act ? on : 0}`, `Number of pWWN deny  : ${n}`, '', `Total Logins permitted  : ${P.act ? on : 0}`, `Total Logins denied     : ${n}`, '']; });
  }
  if (/^fabric-binding\b/.test(base)) {
    const e = need('fbind', 'fabric-binding');
    if (e) return e;
    const vs = Object.entries(d.fc.fbind.vsans).filter(([v]) => vf == null || +v === vf);
    if (/^fabric-binding database( active)?$/.test(base)) {
      const act = / active$/.test(base), rows = vs.flatMap(([v, F]) => (act ? F.act || [] : F.db).map((x) => [v, x]));
      return [line(50), pad('Vsan', 8) + pad('Logging-in Switch WWN', 28) + 'Domain-id', line(50), ...rows.map(([v, x]) => pad(v, 8) + pad(x.wwn, 28) + (x.dom || 'Any') + (x.wwn === swwnOf(d) ? ' [Local]' : '')), `[Total ${rows.length} entries]`];
    }
    if (base === 'fabric-binding status') return vs.length ? vs.map(([v, F]) => `VSAN ${v} :${F.act ? 'Activated database' : 'No Active database'}`) : ['（還沒有任何 VSAN 設定 fabric binding）'];
    if (base === 'fabric-binding violations') {
      const l = viol('fbind');
      return [line(80), pad('VSAN', 6) + pad('Switch WWN [domain]', 28) + pad('Last-Time', 24) + '[Repeat count] Reason', line(80), ...l.map((x) => pad(x.vsan, 6) + pad(x.wwn, 28) + pad(when, 24) + `[${x.n}] ${x.why}`), `[Total ${l.length} entries]`];
    }
  }
  if (/^role( name \S+)?$/.test(base)) {
    const only = (/ name (\S+)$/i.exec(what.trim()) || [])[1], all = [...Object.entries(BASE), ...Object.entries(d.fc.roles || {})].filter(([n]) => !only || n === only);
    return all.length ? all.flatMap(([n, r]) => [`Role: ${n}`, `  Description: ${r.desc || 'new role'}`, ...(BASE[n] ? [n === 'network-admin' ? '  （全部都可以）' : '  （只能 show）'] : [`  Vsan policy: ${r.deny ? 'deny' : 'permit (default)'}`, ...(r.deny ? [`  Permitted vsans: ${vsText(r.vsans) || '（沒有）'}`] : []),
      '  ' + line(49), '  Rule    Type    Command-type    Feature', '  ' + line(49), ...[...r.rules].sort((a, b) => a.n - b.n).map((x) => `  ${pad(x.n, 8)}${pad(x.act, 8)}${pad(x.type, 16)}${x.feat || '*'}`)]), '']) : [`% Role ${only} does not exist`];
  }
  if (/^user-account( \S+)?$/.test(base)) {
    const only = (/\s(\S+)$/.exec(what.trim()) || [])[1], all = [{ user: 'admin', roles: ['network-admin'] }, ...(d.fc.users || [])].filter((u) => !only || u.user === only);
    return all.flatMap((u) => [`user:${u.user}`, '        this user account has no expiry date', `        roles:${u.roles.join(' ')}`]);
  }
  return null;
}
