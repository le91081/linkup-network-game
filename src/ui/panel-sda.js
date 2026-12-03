// Catalyst Center 的 SD-Access 畫面：Fabric（角色、LISP session、註冊的端點、重新佈建）、Host Onboarding（埠 → IP pool）、
// Group-Based Access Control（來源群組 → 目的群組的矩陣，部署到每台 edge）、Virtual Network 與 IP pool
import { h, button } from './dom.js';
import { note, cardHead, badge, sel } from './form.js';
import { fmtIp } from '../engine/ip.js';
import { hostName } from '../engine/ios.js';
import { rolesOf, roleText, provision, deployPolicy, onboardPort } from '../engine/sdafab.js';

const polKey = (P) => JSON.stringify(P.map((x) => [x.from, x.to, x.act]).sort());

export function sdaTab(ctx, body) {
  const { app, state, dev } = ctx, C = dev.dnac, F = C.fabric;
  const ui = ((app.sdaUi ||= {})[dev.id] ||= { out: null, pol: null, port: { dev: F.edges[0], port: '', pool: F.pools[0] ? F.pools[0].name : '' } });
  const S = state.rt.sda || { nodes: {}, regs: {} };
  const done = () => { ctx.commit(true); };
  body.append(h('p', { class: 'tip', text: 'SD-Access 的 fabric 由 Catalyst Center 佈建：每台節點的 LISP、VXLAN、anycast gateway、群組政策都是控制器組出來、用 SSH 推下去的。改設定請在這裡改、再佈建；直接用 CLI 改的（out-of-band）控制器不知道，下次佈建也會被蓋掉。' }));

  // ── Fabric：節點的角色與狀態 ──
  const nodes = (C.managed || []).filter((m) => rolesOf(F, m.id).length);
  const fab = h('div', { class: 'card sda-fabric' }, cardHead(`Fabric · ${F.site}`, badge('on', `${nodes.length} 台節點`)));
  for (const m of nodes) {
    const d = state.devices[m.id], R = S.nodes[m.id] || { sessions: [], db: [], eps: [] };
    const sUp = R.sessions.filter((x) => x.up).length, reg = R.db.filter((x) => x.ack).length, rej = R.db.filter((x) => !x.ack);
    const last = (F.deployed || {})[m.id];
    const ok = d && d.lisp && (!R.sessions.length || sUp === R.sessions.length) && !rej.length;
    fab.append(h('div', { class: 'sda-node' },
      h('div', { class: 'sda-name' }, h('b', { class: 'mono', text: d ? hostName(d) : m.id }), h('span', { class: 'muted', text: roleText(F, m.id) }), h('span', { class: 'mono muted', text: `RLOC ${m.ip}` })),
      badge(ok ? 'on' : 'off', !d || !d.lisp ? '沒有 LISP 設定' : ok ? '正常' : '有問題'),
      h('span', { class: 'mono muted', text: `LISP session ${sUp} / ${R.sessions.length}${rolesOf(F, m.id).includes('edge') ? ` · 註冊 ${reg} / ${R.eps.length} 個端點` : ''}` }),
      button('重新佈建', { ic: 'play', small: true, onclick: () => { ui.out = { title: `重新佈建 ${d ? hostName(d) : m.id}`, rows: [{ dev: m.id, ...provision(state, dev, m.id) }] }; done(); } }),
      rej.length ? note('warn', `${fmtIp(rej[0].ep.ip)} 的註冊被拒絕：${rej[0].why}`) : null,
      R.sessions.filter((x) => !x.up).map((x) => note('warn', `和 ${x.ip} 的 LISP session 沒有起來：${x.why}`)),
      last ? h('div', { class: 'muted sda-last', text: `上次佈建：${last.status === 'SUCCESS' ? '成功' : '失敗'} · ${last.detail}` }) : null));
  }
  fab.append(h('div', { class: 'ans-bar' }, button('全部重新佈建', { ic: 'play', kind: 'primary', small: true, onclick: () => { ui.out = { title: '重新佈建整個 fabric', rows: nodes.map((m) => ({ dev: m.id, ...provision(state, dev, m.id) })) }; done(); } })));
  body.append(fab);

  // ── Host Onboarding：埠 → IP pool ──
  const poolOpts = F.pools.map((p) => [p.name, `${p.name}（${p.net}，VLAN ${p.vlan}）`]);
  const ho = h('div', { class: 'card sda-onb' }, cardHead('Host Onboarding', h('span', { class: 'muted', text: '埠指定給 IP pool（存檔就推到 edge）' })));
  for (const pt of F.ports) {
    const d = state.devices[pt.dev];
    ho.append(h('div', { class: 'dn-row' }, h('b', { class: 'mono', text: `${d ? hostName(d) : pt.dev} ${pt.port}` }),
      sel(ctx, () => pt.pool, (v) => { ui.out = { title: `Host Onboarding：${d ? hostName(d) : pt.dev} ${pt.port}`, rows: [{ dev: pt.dev, ...onboardPort(state, dev, pt.dev, pt.port, v) }] }; }, poolOpts, { rerender: true })));
  }
  // 新增一個埠：選 edge、埠、pool
  const edge = state.devices[ui.port.dev];
  const free = edge ? edge.ports.filter((p) => /^Gi1\/0\//.test(p.label) && !F.ports.some((x) => x.dev === edge.id && x.port === p.label)).map((p) => {
    const cab = state.cables.find((c) => (c.a.dev === edge.id && c.a.port === p.id) || (c.b.dev === edge.id && c.b.port === p.id));
    const peer = cab && state.devices[cab.a.dev === edge.id ? cab.b.dev : cab.a.dev];
    return [p.label, `${p.label}${peer ? `（接著 ${peer.name}）` : ''}`];
  }) : [];
  if (!free.some(([v]) => v === ui.port.port)) ui.port.port = (free.find(([, t]) => t.includes('接著')) || free[0] || [''])[0];
  ho.append(h('div', { class: 'sda-add' },
    sel(ctx, () => ui.port.dev, (v) => { ui.port.dev = v; ui.port.port = ''; }, F.edges.map((id) => [id, state.devices[id] ? hostName(state.devices[id]) : id]), { rerender: true }),
    sel(ctx, () => ui.port.port, (v) => { ui.port.port = v; }, free, { rerender: true }),
    sel(ctx, () => ui.port.pool, (v) => { ui.port.pool = v; }, poolOpts, { rerender: true }),
    button('指定', { ic: 'plus', kind: 'primary', small: true, onclick: () => { if (!ui.port.port) return; const e = state.devices[ui.port.dev]; ui.out = { title: `Host Onboarding：${e ? hostName(e) : ui.port.dev} ${ui.port.port}`, rows: [{ dev: ui.port.dev, ...onboardPort(state, dev, ui.port.dev, ui.port.port, ui.port.pool) }] }; ui.port.port = ''; done(); } })));
  ho.append(note('muted', '沒有指定的埠留在 VLAN 1：接上去的電腦找不到 anycast gateway。'));
  body.append(ho);

  // ── Group-Based Access Control：來源 → 目的 的矩陣 ──
  ui.pol ||= polKey(F.policy);
  const dirty = polKey(F.policy) !== ui.pol;
  const cell = (from, to) => F.policy.find((x) => x.from === from.name && x.to === to.name);
  const gbac = h('div', { class: 'card sda-gbac' }, cardHead('Group-Based Access Control', dirty ? badge('off', '有還沒部署的變更') : badge('on', '已部署')));
  const grid = h('div', { class: 'sda-matrix', style: { gridTemplateColumns: `auto repeat(${F.groups.length}, minmax(90px, 1fr))` } },
    h('span', { class: 'muted sda-corner', text: '來源 ↓ / 目的 →' }), F.groups.map((g) => h('b', { class: 'mono', text: `${g.name} (${g.sgt})` })));
  for (const from of F.groups) {
    grid.append(h('b', { class: 'mono', text: `${from.name} (${from.sgt})` }));
    for (const to of F.groups) {
      const c = cell(from, to);
      grid.append(sel(ctx, () => (c ? c.act : 'default'), (v) => {
        F.policy = F.policy.filter((x) => !(x.from === from.name && x.to === to.name));
        if (v !== 'default') F.policy.push({ from: from.name, to: to.name, act: v });
      }, [['default', '預設'], ['deny', 'Deny'], ['permit', 'Permit']], { rerender: true }));
    }
  }
  gbac.append(grid, note('muted', '政策有方向：來源群組的端點送給目的群組的端點時，在出口的 edge 檢查。沒有寫的格子照預設（Permit IP）。'),
    h('div', { class: 'ans-bar' }, button('部署政策', { ic: 'play', kind: 'primary', small: true, onclick: () => { ui.out = { title: '部署群組政策', rows: deployPolicy(state, dev) }; ui.pol = polKey(F.policy); done(); } })));
  body.append(gbac);

  // ── Virtual Network 與 IP pool ──
  body.append(h('div', { class: 'card sda-vn' }, cardHead('Virtual Network 與 IP pool', h('span', { class: 'mono muted', text: `anycast MAC ${F.anycastMac}` })),
    F.vns.map((v) => h('div', { class: 'dn-row' }, h('b', { class: 'mono', text: v.name }), h('span', { class: 'mono muted', text: `instance-id ${v.iid} · VRF ${v.name}` }),
      F.pools.filter((p) => p.vn === v.name).map((p) => h('span', { class: 'mono', text: `${p.name} ${p.net} gw ${p.gw} VLAN ${p.vlan}${p.group ? ` → ${p.group}` : ''}` })))),
    F.handoff ? note('muted', `交接：${state.devices[F.handoff.dev] ? hostName(state.devices[F.handoff.dev]) : F.handoff.dev} ${F.handoff.port} 的 Vlan${F.handoff.vlan}（${F.handoff.ip}，VRF ${F.handoff.vn}）→ fusion ${F.handoff.peer}`) : null));

  // ── 佈建的結果 ──
  if (ui.out) {
    const okN = ui.out.rows.filter((x) => x.status === 'SUCCESS').length;
    body.append(h('div', { class: 'card sda-out' }, cardHead(ui.out.title, badge(okN === ui.out.rows.length ? 'on' : 'off', `${okN} / ${ui.out.rows.length} SUCCESS`)),
      ui.out.rows.map((x) => h('div', { class: 'dn-row' }, badge(x.status === 'SUCCESS' ? 'on' : 'off', x.status), h('b', { class: 'mono', text: state.devices[x.dev] ? hostName(state.devices[x.dev]) : x.dev }), h('span', { class: 'muted', text: x.detail })))));
  }
}
