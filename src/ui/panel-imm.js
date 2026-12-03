// Intersight Managed Mode 的畫面：FI 的 Device Console（Device Connector：Device ID、Claim Code、連線狀態）與唯讀的 CLI；
// 維運筆電的「Intersight」（SaaS 的網頁：Targets、Servers、Profiles、Policies、Pools）；X 系列 / C 系列伺服器網路設定上方的說明卡
import { h, button, toast } from './dom.js';
import { note, cardHead, badge, del, seg, sel, field, toggle, kv } from './form.js';
import { term } from './panel-aci.js';
import { transact } from '../engine/sim.js';
import { parseIp } from '../engine/ip.js';
import { CATALOG } from '../engine/model.js';
import {
  INTERSIGHT_IP, INTERSIGHT_HOST, intersightOf, immDomains, domainOfFi, targetOf, connectorStatus, claimTarget, ucsSerial, pidOf, immShow,
  dpStatus, deployDomain, spStatus, deployServer, spVnics, roleName, isImmServer,
} from '../engine/imm.js';

const SECS = [['tg', 'Targets'], ['srv', 'Servers'], ['pf', 'Profiles'], ['pol', 'Policies'], ['pool', 'Pools']];
const ROLES = [['', 'Unconfigured'], ['server', 'Server'], ['uplink', 'Ethernet Uplink']];
const NAME = /^[A-Za-z0-9_.:-]{1,64}$/;
const stKind = (st) => (st === 'OK' || st === 'Connected' ? 'on' : st === 'Not Assigned' || st === 'Not Deployed' || st === 'Inconsistent' ? 'warn' : 'off');

function uinp(get, set, ph, w) {
  const el = h('input', { class: 'inp mono', value: get() ?? '', placeholder: ph || '', spellcheck: 'false', autocomplete: 'off', type: 'text', style: w ? { width: w } : null });
  el.addEventListener('input', () => set(el.value.trim()));
  return el;
}
const copyBtn = (v, what) => button('複製', { small: true, onclick: () => { navigator.clipboard?.writeText(v).then(() => toast(`已複製 ${what}`), () => {}); } });

// ───────────────────────── FI：Device Console ─────────────────────────
export function fiConsoleTab(ctx, body) {
  const { state, dev } = ctx, dom = domainOfFi(state, dev), I = intersightOf(state);
  if (!dom) { body.append(note('warn', '這台 FI 沒有對應的 IMM 網域。')); return; }
  body.append(h('p', { class: 'tip', text: `Device Console（https://${(dev.ifaces.find((i) => i.id === 'mgmt0') || {}).ip || 'FI 的 mgmt0'}）：Intersight Managed Mode 的 FI 在本機只能看狀態，設定都在 Intersight。Device Connector 從 mgmt0 主動用 HTTPS 連到 ${INTERSIGHT_HOST}；連上之後，用這裡的 Device ID 與 Claim Code 在 Intersight 的 Targets claim。` }));
  const c = connectorStatus(state, dom, transact), tg = targetOf(I, dom);
  const dc = h('div', { class: 'card imm-dc' }, cardHead('Device Connector', badge(c.ok ? 'on' : 'off', c.st)));
  dc.append(kv('Intersight', `${INTERSIGHT_HOST}（${INTERSIGHT_IP}）· TCP 443`));
  if (!c.ok) dc.append(note('warn', c.why));
  dc.append(h('div', { class: 'aci-row imm-id' }, h('div', { class: 'aci-name' }, h('span', { class: 'muted', text: 'Device ID' }), h('b', { class: 'mono imm-devid', text: dom.deviceId })), copyBtn(dom.deviceId, 'Device ID')));
  if (tg) dc.append(note('ok', `已經 claim 到 Intersight 帳號 ${I ? I.account : ''}（Target ${tg.name}）`));
  else dc.append(h('div', { class: 'aci-row imm-cc' }, h('div', { class: 'aci-name' }, h('span', { class: 'muted', text: 'Claim Code' }), h('b', { class: 'mono imm-code', text: c.ok ? dom.claimCode : '（Device Connector 連上 Intersight 才會有）' })), c.ok ? copyBtn(dom.claimCode, 'Claim Code') : null));
  body.append(dc);
  const fic = h('div', { class: 'card imm-fis' }, cardHead(`UCS 網域 ${dom.name}`, badge('on', 'Intersight Managed Mode')));
  for (const x of [dom.A, dom.B].filter(Boolean)) {
    const ip = (x.ifaces.find((i) => i.id === 'mgmt0') || {}).ip || '—', off = !!(state.down || {})[x.id];
    fic.append(h('div', { class: 'aci-row' }, h('div', { class: 'aci-name' }, h('b', { class: 'mono', text: `${x.name}（Fabric ${x.ucsFabric || 'A'}）` }), h('span', { class: 'mono muted', text: `${pidOf(x)} · ${ucsSerial(x)} · mgmt0 ${ip}` })), badge(off ? 'off' : 'on', off ? 'Down' : x === dom.A ? 'Primary' : 'Subordinate')));
  }
  body.append(fic);
}

/** FI 的 CLI：UCS-DC1-A#、connect nxos、connect local-mgmt（都是唯讀） */
export function buildImmCli(ctx, body) {
  const { app, dev } = ctx, modes = (app.immMode ||= {});
  const P = { '': '#', nxos: '(nx-os)#', local: '(local-mgmt)#' };
  term(ctx, body, 'imm:' + dev.id, 'Intersight Managed Mode 的 FI：本機的 CLI 只能看。connect nxos 之後：show interface brief、show vlan brief、show pinning server-interfaces、show pinning border-interfaces、show mac address-table；connect local-mgmt：show cluster state。', 'connect nxos',
    () => `${dev.host || dev.name}${P[modes[dev.id] || '']}`, (line) => { const st = ctx.app.state, r = immShow(st, st.devices[dev.id] || dev, line, modes[dev.id] || ''); modes[dev.id] = r.mode; return r.out; });
}

// ───────────────────────── 伺服器：網路設定上方的說明卡 ─────────────────────────
export function immServerCard(ctx) {
  const { state, dev } = ctx;
  if (!isImmServer(dev)) return null;
  const r = state.rt.imm && state.rt.imm.servers[dev.id], I = intersightOf(state);
  const sp = I && I.serverProfiles.find((x) => x.applied && x.applied.server === dev.id);
  const vs = sp && state.rt.imm ? Object.values(state.rt.imm.veth).flat().filter((v) => v.sp === sp.name) : [];
  const up = vs.length && vs.every((v) => v.up);
  const c = h('div', { class: 'card imm-srv' }, cardHead(CATALOG[dev.model].title.split('（')[0], badge(up ? 'on' : r && r.ok ? 'warn' : 'off', up ? `server profile ${sp.name}` : r && r.ok ? '已發現' : '沒有被發現')));
  c.append(note(r && r.ok ? 'muted' : 'warn', r ? `Intersight 裡的名稱 ${r.name}${r.why ? `：${r.why}` : ''}` : '沒有接到任何 IMM 的 FI'));
  for (const v of vs) c.append(note(v.up ? 'ok' : 'warn', `vNIC ${v.vnic}（${v.mac}）→ FI-${v.fabric} ${v.fiPort || ''} · Veth${v.veth} ${v.up ? 'up' : `down：${v.why}`}${v.detail ? `（${v.detail}）` : ''}`));
  c.append(note('muted', `作業系統裝在本機的開機碟：${Object.entries(dev.immOs || {}).map(([k, x]) => `${k} ${x.ip}/${x.mask === '255.255.255.0' ? 24 : x.mask}，閘道 ${x.gw || '—'}`).join('；') || '沒有設定位址'}。網卡（vNIC）由 Intersight 的 server profile 決定：vNIC 沒有起來，作業系統的網卡就沒有連線。`));
  return c;
}

// ───────────────────────── 維運筆電：Intersight ─────────────────────────
export function isightTab(ctx, body) {
  const { app, dev, state } = ctx, I = intersightOf(state);
  if (!I) { body.append(note('warn', '這一關沒有 Intersight 帳號。')); return; }
  const r = transact(state, dev.id, { proto: 'tcp', dst: parseIp(INTERSIGHT_IP), dport: 443, quiet: true });
  if (!r.ok) { body.append(note('warn', `瀏覽器打不開 https://${INTERSIGHT_HOST}：${r.reason}`)); return; }
  const ui = ((app.isightUi ||= {})[dev.id] ||= { sec: 'tg', claim: { id: '', code: '' }, vlan: {}, eng: {} });
  body.append(h('p', { class: 'tip', text: `Cisco Intersight（帳號 ${I.account}）：FI 要先 claim 進來（Targets）。設定都是 policy：domain profile = VLAN policy + port policy，server profile = LAN connectivity policy（vNIC 與 Ethernet Network Group）+ MAC pool。改了 policy，profile 會變成 Inconsistent，要重新 Deploy 才會推到 FI 與伺服器。` }));
  body.append(h('div', { class: 'card imm-nav' }, seg(ctx, () => ui.sec, (v) => { ui.sec = v; }, SECS)));
  ({ tg: targetsSec, srv: serversSec, pf: profilesSec, pol: policiesSec, pool: poolsSec })[ui.sec](ctx, body, I, ui);
}

function targetsSec(ctx, body, I, ui) {
  const { state } = ctx;
  const c = h('div', { class: 'card imm-targets' }, cardHead('Targets', badge(I.targets.length ? 'on' : 'warn', `${I.targets.length} 個`)));
  for (const t of I.targets) {
    const dom = immDomains(state).find((d) => d.deviceId === t.deviceId), st = dom ? connectorStatus(state, dom, transact) : { ok: false, st: 'Not Connected' };
    c.append(h('div', { class: 'aci-row' }, h('div', { class: 'aci-name' }, h('b', { class: 'mono', text: t.name }), h('span', { class: 'mono muted', text: `${t.type} · ${t.deviceId}` })), badge(st.ok ? 'on' : 'off', st.ok ? 'Connected' : 'Not Connected'),
      del(() => { I.targets = I.targets.filter((x) => x !== t); for (const dp of I.domainProfiles.filter((x) => x.target === t.name)) Object.assign(dp, { target: '', applied: null, failed: false, msg: '' }); toast(`${t.name} 已經 unclaim`); ctx.commit(true); }, 'Unclaim')));
  }
  if (!I.targets.length) c.append(note('muted', '還沒有 claim 任何設備。'));
  body.append(c);
  const f = h('div', { class: 'card imm-claim' }, cardHead('Claim a New Target'), note('muted', 'Target Type：Cisco UCS Fabric Interconnect（Intersight Managed Mode）。Device ID 與 Claim Code 在 FI 的 Device Console → Device Connector。'));
  f.append(h('div', { class: 'aci-add' }, uinp(() => ui.claim.id, (v) => { ui.claim.id = v; }, 'Device ID（FDO…&FDO…）'), uinp(() => ui.claim.code, (v) => { ui.claim.code = v; }, 'Claim Code', '9em'),
    button('Claim', { ic: 'plus', small: true, onclick: () => { const r = claimTarget(state, ui.claim.id, ui.claim.code, transact); if (!r.ok) return toast(r.why, 'bad'); ui.claim = { id: '', code: '' }; toast(`已經 claim ${r.dom.name}`); ctx.commit(true); return undefined; } })));
  body.append(f);
}

function serversSec(ctx, body, I) {
  const { state } = ctx, im = state.rt.imm || { domains: {}, veth: {} };
  const doms = immDomains(state).filter((d) => targetOf(I, d));
  if (!doms.length) { body.append(note('muted', '還沒有 claim 任何 UCS 網域：看不到伺服器。')); return; }
  for (const dom of doms) {
    const D = im.domains[dom.name] || { servers: [] };
    const seen = D.servers.filter((s) => s.ok || /^Discovery failed/.test(s.why));
    const c = h('div', { class: 'card imm-servers' }, cardHead(`Servers · ${dom.name}`, badge('on', `${D.servers.filter((s) => s.ok).length} 台`)));
    for (const s of seen) {
      const sp = I.serverProfiles.find((x) => x.applied && x.applied.server === s.dev);
      c.append(h('div', { class: 'aci-row' }, h('div', { class: 'aci-name' }, h('b', { class: 'mono', text: s.name }), h('span', { class: 'mono muted', text: `${s.pid} · ${s.serial} · ${state.devices[s.dev].name}` })),
        badge(s.ok ? (s.why ? 'warn' : 'on') : 'off', s.ok ? (s.why ? 'Warning' : 'Healthy') : 'Discovery Failed'), h('span', { class: 'mono muted', text: sp ? `profile ${sp.name}` : '沒有 server profile' }),
        s.why ? note(s.ok ? 'warn' : 'bad', s.why) : null));
    }
    if (!seen.length) c.append(note('muted', D.deployed ? 'Server 角色的埠上沒有發現任何伺服器。' : 'domain profile 還沒有部署：FI 的埠都是 Unconfigured，發現不了伺服器。'));
    body.append(c);
    // FI 的埠：角色、連線、對面接的是什麼
    const ap = (I.domainProfiles.find((x) => x.target === dom.name && x.applied) || {}).applied;
    for (const [f, fi] of [['A', dom.A], ['B', dom.B]]) {
      if (!fi) continue;
      const pc = h('div', { class: 'card imm-ports' }, cardHead(`${fi.name} 的埠`, badge('on', `Fabric ${f}`)));
      for (const p of fi.ports.filter((x) => !x.mgmt && !x.fc)) {
        const role = ap ? ap.roles[f][p.id] || '' : '', cab = state.cables.find((x) => (x.a.dev === fi.id && x.a.port === p.id) || (x.b.dev === fi.id && x.b.port === p.id));
        if (!cab && !role) continue;
        const far = cab && (cab.a.dev === fi.id ? cab.b : cab.a), up = !!state.rt.links[fi.id + ':' + p.id];
        pc.append(h('div', { class: 'aci-row' }, h('b', { class: 'mono', text: p.id, style: { minWidth: '4.5em' } }), h('span', { class: 'mono', text: roleName(role), style: { minWidth: '8.5em' } }),
          badge(up ? 'on' : 'off', up ? 'Up' : role ? 'Down' : 'Disabled'), h('span', { class: 'mono muted', text: far ? `${state.devices[far.dev].name} ${far.port}` : '（沒有接線）' })));
      }
      body.append(pc);
    }
  }
}

function profilesSec(ctx, body, I) {
  const { state } = ctx, im = state.rt.imm || { domains: {}, veth: {} };
  const claimed = immDomains(state).filter((d) => targetOf(I, d));
  for (const dp of I.domainProfiles) {
    const st = dpStatus(I, dp);
    const c = h('div', { class: 'card imm-dp' }, cardHead(`UCS Domain Profile ${dp.name}`, badge(stKind(st), st)));
    c.append(field('UCS Domain', sel(ctx, () => dp.target || '', (v) => { if (v !== dp.target) Object.assign(dp, { target: v, applied: null, failed: false, msg: v ? '' : '已經 unassign：FI 的設定清掉' }); }, [['', '（Unassigned）'], ...claimed.map((d) => [d.name, d.name])], { rerender: true })));
    c.append(field('VLAN policy', sel(ctx, () => dp.vlanPol, (v) => { dp.vlanPol = v; }, I.vlanPols.map((x) => [x.name, x.name]), { rerender: true })));
    for (const f of ['A', 'B']) c.append(field(`Port policy（FI-${f}）`, sel(ctx, () => dp.portPol[f], (v) => { dp.portPol[f] = v; }, I.portPols.map((x) => [x.name, x.name]), { rerender: true })));
    if (dp.msg) c.append(note(dp.failed ? 'bad' : 'muted', dp.msg));
    c.append(h('div', { class: 'aci-add' }, button('Deploy', { ic: 'check', small: true, onclick: () => { const r = deployDomain(state, dp.name); toast(r.why, r.ok ? 'ok' : 'bad'); ctx.commit(true); } })));
    body.append(c);
  }
  const found = Object.values(im.domains).flatMap((d) => d.servers.filter((s) => s.ok));
  for (const sp of I.serverProfiles) {
    const st = spStatus(I, sp), vs = Object.values(im.veth).flat().filter((v) => v.sp === sp.name);
    const c = h('div', { class: 'card imm-sp' }, cardHead(`Server Profile ${sp.name}`, badge(stKind(st), st)));
    c.append(field('Assign Server', sel(ctx, () => sp.server || '', (v) => { sp.server = v; if (!v) Object.assign(sp, { applied: null, failed: false, msg: '已經 unassign：伺服器的 vNIC 清掉' }); },
      [['', '（Unassigned）'], ...found.map((s) => [s.dev, `${s.name}（${s.pid}）${I.serverProfiles.some((x) => x !== sp && x.server === s.dev) ? '· 已有 profile' : ''}`])], { rerender: true })));
    c.append(field('LAN connectivity policy', sel(ctx, () => sp.lan, (v) => { sp.lan = v; }, I.lanPols.map((x) => [x.name, x.name]), { rerender: true })));
    c.append(h('div', { class: 'aci-sub', text: 'vNIC' }));
    for (const v of spVnics(I, sp)) {
      const live = vs.find((x) => x.vnic === v.name);
      c.append(h('div', { class: 'aci-row imm-vnic' }, h('b', { class: 'mono', text: v.name }),
        h('span', { class: 'mono', text: v.missing ? `Ethernet Network Group ${v.eng} 不存在` : `Switch ID ${v.sw}${v.failover ? '（failover）' : ''} · ${v.eng} · VLAN ${v.vlans.join(', ') || '—'}${v.native != null ? `（native ${v.native}）` : ''}` }),
        h('span', { class: 'mono muted', text: (sp.mac && sp.mac[v.name]) || '尚未分配 MAC' }),
        live ? badge(live.up ? 'on' : 'off', `Veth${live.veth} ${live.up ? 'up' : live.why}`) : null,
        live && live.detail ? note(live.up ? 'muted' : 'warn', live.detail) : null));
    }
    if (sp.msg) c.append(note(sp.failed ? 'bad' : 'muted', sp.msg));
    c.append(h('div', { class: 'aci-add' }, button('Deploy', { ic: 'check', small: true, onclick: () => { const r = deployServer(state, sp.name); toast(r.why, r.ok ? 'ok' : 'bad'); ctx.commit(true); } })));
    body.append(c);
  }
}

function policiesSec(ctx, body, I, ui) {
  // VLAN policy
  for (const vp of I.vlanPols) {
    const c = h('div', { class: 'card imm-vlanpol' }, cardHead(`VLAN policy ${vp.name}`, badge('on', `${vp.vlans.length} 個 VLAN`)));
    const box = h('div', { class: 'chips' });
    for (const v of [...vp.vlans].sort((a, b) => a.id - b.id)) box.append(h('span', { class: 'chip aci-chip' }, `${v.id} ${v.name}`, h('button', { class: 'aci-x', type: 'button', title: '移除', text: '×', onclick: () => { vp.vlans = vp.vlans.filter((x) => x !== v); ctx.commit(true); } })));
    c.append(box);
    const nv = (ui.vlan[vp.name] ||= { id: '', name: '' });
    c.append(h('div', { class: 'aci-add' }, uinp(() => nv.id, (v) => { nv.id = v; }, 'VLAN ID', '7em'), uinp(() => nv.name, (v) => { nv.name = v; }, '名稱', '9em'),
      button('Add VLAN', { ic: 'plus', small: true, onclick: () => {
        const id = +nv.id;
        if (!/^\d+$/.test(nv.id) || id < 1 || id > 4094) return toast('VLAN ID：1 – 4094', 'bad');
        if (vp.vlans.some((x) => +x.id === id)) return toast(`VLAN ${id} 已經有了`, 'bad');
        if (nv.name && !NAME.test(nv.name)) return toast('名稱只能用英數字與 _ . : -', 'bad');
        vp.vlans.push({ id, name: nv.name || `VLAN${id}` }); vp.vlans.sort((a, b) => a.id - b.id); ui.vlan[vp.name] = { id: '', name: '' }; ctx.commit(true); return undefined;
      } })));
    body.append(c);
  }
  // Port policy：每個埠的角色
  for (const pp of I.portPols) {
    const c = h('div', { class: 'card imm-portpol' }, cardHead(`Port policy ${pp.name}`, badge('on', 'UCS-FI-6454')));
    for (const pid of [...Array.from({ length: 8 }, (_, k) => `Eth1/${k + 1}`), 'Eth1/49', 'Eth1/50']) {
      c.append(h('div', { class: 'aci-row imm-role' }, h('b', { class: 'mono', text: pid, style: { minWidth: '4.5em' } }),
        sel(ctx, () => pp.roles[pid] || '', (v) => { if (v) pp.roles[pid] = v; else delete pp.roles[pid]; }, ROLES, { rerender: true })));
    }
    body.append(c);
  }
  // Ethernet Network Group
  for (const g of I.engPols) {
    const c = h('div', { class: 'card imm-eng' }, cardHead(`Ethernet Network Group ${g.name}`));
    const t = (ui.eng[g.name] ??= g.vlans.join(','));
    c.append(field('Allowed VLANs', h('div', { class: 'aci-add' }, uinp(() => t, (v) => { ui.eng[g.name] = v; }, '例如 10,30'),
      button('套用', { small: true, onclick: () => {
        const list = String(ui.eng[g.name] || '').split(/[,\s]+/).filter(Boolean);
        if (!list.length || list.some((x) => !/^\d+$/.test(x) || +x < 1 || +x > 4094)) return toast('Allowed VLANs：1 – 4094，用逗號分開', 'bad');
        g.vlans = [...new Set(list.map(Number))].sort((a, b) => a - b); if (g.native != null && !g.vlans.includes(+g.native)) g.native = null; delete ui.eng[g.name]; ctx.commit(true); return undefined;
      } }))));
    c.append(field('Native VLAN', sel(ctx, () => (g.native == null ? '' : String(g.native)), (v) => { g.native = v ? +v : null; }, [['', '（沒有）'], ...g.vlans.map((x) => [String(x), `VLAN ${x}`])], { rerender: true }), '作業系統送出去的封包不加標籤：要用的 VLAN 設成 native'));
    body.append(c);
  }
  // LAN connectivity
  for (const lp of I.lanPols) {
    const c = h('div', { class: 'card imm-lan' }, cardHead(`LAN Connectivity ${lp.name}`, badge('on', `${lp.vnics.length} 個 vNIC`)));
    for (const v of lp.vnics) {
      c.append(h('div', { class: 'aci-row imm-vnicpol' }, h('b', { class: 'mono', text: v.name, style: { minWidth: '3.5em' } }),
        sel(ctx, () => v.sw, (x) => { v.sw = x; }, [['A', 'Switch ID A'], ['B', 'Switch ID B']], { rerender: true }),
        sel(ctx, () => v.eng, (x) => { v.eng = x; }, I.engPols.map((g) => [g.name, g.name]), { rerender: true }),
        toggle(ctx, () => v.failover, (x) => { v.failover = x; }, 'Failover', { rerender: true })));
    }
    body.append(c);
  }
}

function poolsSec(ctx, body, I) {
  const p = I.macPool, used = I.serverProfiles.flatMap((sp) => Object.entries(sp.mac || {}).map(([k, m]) => [sp.name, k, m]));
  const c = h('div', { class: 'card imm-pool' }, cardHead(`MAC Pool ${p.name}`, badge('on', `已分配 ${used.length} / ${p.size}`)));
  c.append(kv('範圍', `${p.prefix}:00 – ${p.prefix}:${(p.size - 1).toString(16).padStart(2, '0')}`));
  for (const [sp, k, m] of used) c.append(h('div', { class: 'aci-row' }, h('b', { class: 'mono', text: m }), h('span', { class: 'mono muted', text: `${sp} / ${k}` })));
  c.append(note('muted', '00:25:B5 是 Cisco 給 UCS 的 MAC 集區用的 OUI。MAC 跟著 server profile：profile 移到別台伺服器，MAC 也跟著過去；profile 刪掉才會還回集區。'));
  body.append(c);
}
