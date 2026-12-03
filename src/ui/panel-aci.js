// APIC 的畫面：Fabric（Fabric Membership：註冊 Leaf 與 Spine）、Tenants（VRF、BD、EPG 的 domain、static port 與 contract，contract、filter）、
// Access Policies（VLAN pool → physical domain → AAEP → interface policy group → interface profile → switch profile）、Faults。
// 另外是 APIC 的 CLI（acidiag fnvread、moquery）與 Leaf / Spine 的 CLI（ACI 模式只能 show，設定都在 APIC）
import { h, button, toast, escLine } from './dom.js';
import { note, cardHead, badge, del, seg, sel, inp, field, toggle } from './form.js';
import { aciShow, apicShow, epgDn, gwOf } from '../engine/aci.js';
import { CATALOG } from '../engine/model.js';

const SECS = [['fab', 'Fabric'], ['tn', 'Tenants'], ['acc', 'Access Policies'], ['flt', 'Faults']];
const MODES = [['untagged', 'Access (Untagged)'], ['802.1p', 'Access (802.1P)'], ['trunk', 'Trunk']];
const PROTOS = [['tcp', 'tcp'], ['udp', 'udp'], ['icmp', 'icmp'], ['unspecified', 'unspecified（全部）']];
const SCOPES = [['context', 'VRF'], ['application-profile', 'Application Profile'], ['tenant', 'Tenant'], ['global', 'Global']];
const NAME = /^[A-Za-z0-9_.:-]{1,64}$/;

/** 只存在畫面上的輸入（還沒按「新增」之前不算設定） */
function uinp(get, set, ph, w) {
  const el = h('input', { class: 'inp mono', value: get() ?? '', placeholder: ph || '', spellcheck: 'false', autocomplete: 'off', type: 'text', style: w ? { width: w } : null });
  el.addEventListener('input', () => set(el.value.trim()));
  return el;
}
function usel(get, set, options) {
  const cur = String(get() ?? '');
  const el = h('select', { class: 'inp sel' }, options.map(([v, t]) => h('option', { value: String(v), selected: String(v) === cur, text: t })));
  el.addEventListener('change', () => set(el.value));
  return el;
}
const chip = (text, onDel, title) => h('span', { class: 'chip aci-chip', title }, text, onDel ? h('button', { class: 'aci-x', type: 'button', title: '移除', onclick: onDel, text: '×' }) : null);
const parseVlan = (v) => { const m = String(v).trim().match(/^(?:vlan-)?(\d+)$/i); return m && +m[1] >= 1 && +m[1] <= 4094 ? +m[1] : null; };

export function apicTab(ctx, body) {
  const { app, dev, state } = ctx, C = dev.apic;
  const A = state.rt.aci && state.rt.aci.apic === dev.id ? state.rt.aci : { nodes: {}, pending: [], faults: [], paths: [], eps: [], links: [], pctag: {}, vnid: {} };
  const ui = ((app.aciUi ||= {})[dev.id] ||= { sec: 'fab', tn: (C.tenants[0] || {}).name || '', reg: {}, add: {} });
  body.append(h('p', { class: 'tip', text: `APIC（${C.name}）是 ACI fabric 的控制器：Leaf 與 Spine 不能自己設定，所有的設定都是 APIC 上的物件（policy model），存檔就推到每台節點。新的交換器要在 Fabric 註冊才會加入；EPG 的 static port 要整條 Access Policies 都對才會部署，不對的會在 Faults 看到。` }));
  const nF = A.faults.length;
  body.append(h('div', { class: 'card aci-nav' }, seg(ctx, () => ui.sec, (v) => { ui.sec = v; }, SECS.map(([k, t]) => [k, k === 'flt' && nF ? `${t}（${nF}）` : k === 'fab' && A.pending.length ? `${t}（${A.pending.length}）` : t]))));
  ({ fab: fabricSec, tn: tenantSec, acc: accessSec, flt: faultSec })[ui.sec](ctx, body, C, A, ui);
}

// ───────────────────────── Fabric：Fabric Membership ─────────────────────────
function fabricSec(ctx, body, C, A, ui) {
  const { state } = ctx;
  const nodes = Object.values(A.nodes).sort((a, b) => a.id - b.id);
  const reg = h('div', { class: 'card aci-fab' }, cardHead('Fabric Membership', badge('on', `Pod 1 · TEP pool ${C.tepPool}`)));
  for (const n of nodes) {
    const d = n.dev && state.devices[n.dev];
    reg.append(h('div', { class: 'aci-row' },
      h('div', { class: 'aci-name' }, h('b', { class: 'mono', text: `${n.id} · ${n.name}` }), h('span', { class: 'mono muted', text: `${n.role} · ${n.serial}${d ? ` · ${d.name}` : ''}` })),
      h('span', { class: 'mono muted', text: n.st === 'active' ? `TEP ${n.tep}` : n.st === 'inactive' ? 'APIC 找不到它（線或上游的節點斷了）' : '這個序號沒有接上 fabric' }),
      badge(n.st === 'active' ? 'on' : 'off', n.st),
      del(() => { C.nodes = C.nodes.filter((x) => x.serial !== n.serial); toast(`node ${n.id}（${n.name}）移出 fabric（Remove from Controller）`); ctx.commit(true); }, 'Remove from Controller')));
  }
  if (!nodes.length) reg.append(note('muted', '還沒有註冊任何節點。'));
  body.append(reg);

  const pend = h('div', { class: 'card aci-pend' }, cardHead('Nodes Pending Registration', badge(A.pending.length ? 'warn' : 'on', `${A.pending.length} 台`)));
  for (const p of A.pending) {
    const d = state.devices[p.dev], f = (ui.reg[p.serial] ||= { id: '', name: '' });
    pend.append(h('div', { class: 'aci-row' },
      h('div', { class: 'aci-name' }, h('b', { class: 'mono', text: p.serial }), h('span', { class: 'mono muted', text: `${p.role} · ${CATALOG[p.model] ? CATALOG[p.model].title : p.model}${d ? ` · ${d.name}` : ''} · Node ID 0（還沒有註冊）` })),
      p.why ? note('warn', p.why) : null,
      h('div', { class: 'aci-add' }, h('span', { class: 'mono muted', text: 'Pod 1' }),
        uinp(() => f.id, (v) => { f.id = v; }, 'Node ID', '90px'), uinp(() => f.name, (v) => { f.name = v; }, 'Node Name'),
        button('Register', { ic: 'plus', kind: 'primary', small: true, onclick: () => {
          const id = +f.id;
          if (!/^\d+$/.test(f.id) || id < 101 || id > 4000) return toast('Node ID 要是 101–4000（習慣上 Leaf 用 101 起、Spine 用 201 起）', 'bad');
          const dup = C.nodes.find((x) => +x.id === id);
          if (dup) return toast(`Node ID ${id} 已經給 ${dup.name} 用了`, 'bad');
          if (!NAME.test(f.name)) return toast('Node Name 要填（英數字、- _ .）', 'bad');
          if (C.nodes.some((x) => x.name === f.name)) return toast(`名稱 ${f.name} 已經有了`, 'bad');
          C.nodes.push({ serial: p.serial, id, name: f.name, role: p.role });
          delete ui.reg[p.serial];
          toast(`${p.serial} 註冊成 node ${id}（${f.name}）：APIC 用 DHCP 發 TEP、推設定，它加入 fabric 之後再往下探索`, 'ok', 4500);
          ctx.commit(true);
        } }))));
  }
  if (!A.pending.length) pend.append(note('muted', 'APIC 用 LLDP 發現接上來的交換器；新的節點會出現在這裡，指定 Node ID 與名稱之後才加入 fabric。'));
  body.append(pend);

  const links = h('div', { class: 'card aci-topo' }, cardHead('Topology（Leaf ↔ Spine）', badge('on', `${A.links.length} 條`)));
  const nm = (id) => (A.nodes[id] ? A.nodes[id].name : state.devices[id].name);
  for (const l of A.links) links.append(h('div', { class: 'line mono', text: `${nm(l.a)} ${l.ap} ↔ ${nm(l.b)} ${l.bp}` }));
  if (!A.links.length) links.append(note('muted', '還沒有 fabric 的線（兩端都要是註冊好的節點）。'));
  body.append(links);
}

// ───────────────────────── Tenants ─────────────────────────
function tenantSec(ctx, body, C, A, ui) {
  const { state } = ctx;
  if (!C.tenants.length) { body.append(note('muted', '沒有任何 tenant。')); return; }
  const T = C.tenants.find((t) => t.name === ui.tn) || C.tenants[0];
  ui.tn = T.name;
  const add = (ui.add[T.name] ||= { vrf: '', bd: { name: '', vrf: '', sub: '' }, epg: {}, sp: {}, ct: {}, ctName: '', flt: '', ent: {}, subj: {}, sf: {} });
  if (C.tenants.length > 1) body.append(h('div', { class: 'card' }, field('Tenant', sel(ctx, () => T.name, (v) => { ui.tn = v; }, C.tenants.map((t) => [t.name, t.name]), { rerender: true }))));
  const bdOpts = T.bds.map((b) => [b.name, b.name]), vrfOpts = T.vrfs.map((v) => [v.name, v.name]);

  // VRF
  const vc = h('div', { class: 'card aci-vrf' }, cardHead(`Tenant ${T.name} · VRF`, h('span', { class: 'muted', text: 'Policy Control Enforcement' })));
  for (const V of T.vrfs) {
    vc.append(h('div', { class: 'aci-row' }, h('div', { class: 'aci-name' }, h('b', { class: 'mono', text: V.name }), h('span', { class: 'mono muted', text: `VNID ${A.vnid[`${T.name}:${V.name}`] || '—'}` })),
      sel(ctx, () => (V.enforce === false ? 'unenforced' : 'enforced'), (v) => { V.enforce = v === 'enforced'; }, [['enforced', 'Enforced（預設：EPG 之間要 contract）'], ['unenforced', 'Unenforced（不檢查 contract）']], { rerender: true }),
      del(() => { T.vrfs = T.vrfs.filter((x) => x !== V); ctx.commit(true); })));
  }
  vc.append(h('div', { class: 'aci-add' }, uinp(() => add.vrf, (v) => { add.vrf = v; }, '新的 VRF 名稱'),
    button('新增 VRF', { ic: 'plus', small: true, onclick: () => { if (!NAME.test(add.vrf) || T.vrfs.some((x) => x.name === add.vrf)) return toast('名稱不對或已經有了', 'bad'); T.vrfs.push({ name: add.vrf, enforce: true }); add.vrf = ''; ctx.commit(true); } })));
  body.append(vc);

  // Bridge Domain
  const bc = h('div', { class: 'card aci-bd' }, cardHead('Bridge Domain', h('span', { class: 'muted', text: 'subnet 寫閘道的位址（pervasive gateway）' })));
  for (const B of T.bds) {
    bc.append(h('div', { class: 'aci-row' }, h('div', { class: 'aci-name' }, h('b', { class: 'mono', text: B.name }), h('span', { class: 'mono muted', text: `VNID ${A.vnid['bd:' + `${T.name}:${B.name}`] || '—'}` })),
      field('VRF', sel(ctx, () => B.vrf, (v) => { B.vrf = v; }, [['', '（沒有）'], ...vrfOpts], { rerender: true })),
      field('Subnet', inp(ctx, () => B.subnets[0] || '', (v) => { B.subnets = v ? [v] : []; }, { ph: '10.1.1.1/24', check: (v) => !!gwOf(v) && v.includes('/'), rerender: true })),
      toggle(ctx, () => B.routing !== false, (v) => { B.routing = v; }, 'Unicast Routing', { rerender: true }),
      del(() => { T.bds = T.bds.filter((x) => x !== B); ctx.commit(true); })));
  }
  bc.append(h('div', { class: 'aci-add' }, uinp(() => add.bd.name, (v) => { add.bd.name = v; }, 'BD 名稱'), usel(() => add.bd.vrf, (v) => { add.bd.vrf = v; }, [['', 'VRF…'], ...vrfOpts]), uinp(() => add.bd.sub, (v) => { add.bd.sub = v; }, '10.1.1.1/24'),
    button('新增 BD', { ic: 'plus', small: true, onclick: () => {
      const b = add.bd;
      if (!NAME.test(b.name) || T.bds.some((x) => x.name === b.name)) return toast('BD 名稱不對或已經有了', 'bad');
      if (b.sub && !(gwOf(b.sub) && b.sub.includes('/'))) return toast('subnet 要寫成 10.1.1.1/24', 'bad');
      T.bds.push({ name: b.name, vrf: b.vrf || (T.vrfs[0] || {}).name || '', subnets: b.sub ? [b.sub] : [], routing: true });
      add.bd = { name: '', vrf: '', sub: '' }; ctx.commit(true);
    } })));
  body.append(bc);

  // Application Profile 與 EPG
  const ctOpts = T.contracts.map((c) => [c.name, c.name]);
  const leafOpts = C.nodes.filter((n) => n.role === 'leaf').sort((a, b) => a.id - b.id).map((n) => [String(n.id), `${n.id}（${n.name}）`]);
  for (const P of T.aps) {
    const pc = h('div', { class: 'card aci-ap' }, cardHead(`Application Profile ${P.name}`, badge('on', `${P.epgs.length} 個 EPG`)));
    for (const E of P.epgs) {
      const dn = epgDn(T.name, P.name, E.name), flts = A.faults.filter((f) => f.of === dn);
      const box = h('div', { class: 'aci-epg' });
      box.append(h('div', { class: 'aci-row aci-epg-h' }, h('div', { class: 'aci-name' }, h('b', { class: 'mono', text: `EPG ${E.name}` }), h('span', { class: 'mono muted', text: `pcTag ${A.pctag[`${T.name}/${P.name}/${E.name}`] || '—'} · ${dn}` })),
        flts.length ? badge('off', `${flts.length} 個 fault`) : badge('on', '沒有 fault'),
        del(() => { P.epgs = P.epgs.filter((x) => x !== E); ctx.commit(true); }, '刪除 EPG')));
      box.append(h('div', { class: 'aci-kv' }, field('Bridge Domain', sel(ctx, () => E.bd, (v) => { E.bd = v; }, [['', '（沒有）'], ...bdOpts], { rerender: true }))));
      // Domains
      box.append(h('div', { class: 'aci-sub', text: 'Domains（VMs and Bare-Metals）' }),
        h('div', { class: 'chips' }, C.physDoms.map((d) => toggle(ctx, () => E.doms.includes(d.name), (v) => { E.doms = v ? [...new Set([...E.doms, d.name])] : E.doms.filter((x) => x !== d.name); }, `${d.name}（physical）`, { rerender: true })),
          C.physDoms.length ? null : note('muted', 'Access Policies 還沒有任何 physical domain。')));
      // Static Ports
      box.append(h('div', { class: 'aci-sub', text: 'Static Ports' }));
      for (const pa of E.paths) {
        const rec = A.paths.find((x) => x.t === T.name && x.ap === P.name && x.epg === E.name && x.node === +pa.node && x.port === String(pa.port).toLowerCase() && x.encap === +pa.encap);
        box.append(h('div', { class: 'aci-row' }, h('b', { class: 'mono', text: `Pod-1/Node-${pa.node}/${String(pa.port).toLowerCase()}` }), h('span', { class: 'mono', text: `vlan-${pa.encap}` }),
          h('span', { class: 'muted', text: (MODES.find((m) => m[0] === (pa.mode || 'untagged')) || MODES[0])[1] }),
          badge(rec && rec.ok ? 'on' : 'off', rec && rec.ok ? 'deployed' : 'failed'),
          del(() => { E.paths = E.paths.filter((x) => x !== pa); ctx.commit(true); }),
          rec && !rec.ok && rec.why ? note('warn', rec.why) : null));
      }
      const sp = (add.sp[dn] ||= { node: leafOpts[0] ? leafOpts[0][0] : '', port: '', encap: '', mode: 'untagged' });
      box.append(h('div', { class: 'aci-add' }, leafOpts.length ? usel(() => sp.node, (v) => { sp.node = v; }, leafOpts) : uinp(() => sp.node, (v) => { sp.node = v; }, 'Node', '70px'),
        uinp(() => sp.port, (v) => { sp.port = v; }, 'eth1/10', '84px'), uinp(() => sp.encap, (v) => { sp.encap = v; }, 'vlan-110', '84px'), usel(() => sp.mode, (v) => { sp.mode = v; }, MODES),
        button('新增', { ic: 'plus', small: true, onclick: () => {
          const v = parseVlan(sp.encap);
          if (!/^\d+$/.test(sp.node)) return toast('選一台 Leaf（Node ID）', 'bad');
          if (!/^eth1\/\d{1,2}$/i.test(sp.port)) return toast('埠寫成 eth1/10', 'bad');
          if (v == null) return toast('Port Encap 寫成 vlan-110（1–4094）', 'bad');
          E.paths.push({ node: +sp.node, port: sp.port.toLowerCase(), encap: v, mode: sp.mode });
          sp.port = ''; sp.encap = ''; ctx.commit(true);
        } })));
      // Contracts
      box.append(h('div', { class: 'aci-sub', text: 'Contracts' }),
        h('div', { class: 'aci-row' }, h('span', { class: 'muted', text: 'Provided' }), h('div', { class: 'chips' }, (E.prov || []).map((c) => chip(c, () => { E.prov = E.prov.filter((x) => x !== c); ctx.commit(true); })), (E.prov || []).length ? null : h('span', { class: 'muted', text: '（沒有）' }))),
        h('div', { class: 'aci-row' }, h('span', { class: 'muted', text: 'Consumed' }), h('div', { class: 'chips' }, (E.cons || []).map((c) => chip(c, () => { E.cons = E.cons.filter((x) => x !== c); ctx.commit(true); })), (E.cons || []).length ? null : h('span', { class: 'muted', text: '（沒有）' }))));
      const ac = (add.ct[dn] ||= { name: ctOpts[0] ? ctOpts[0][0] : '', role: 'prov' });
      if (ctOpts.length) {
        box.append(h('div', { class: 'aci-add aci-ctadd' }, usel(() => ac.role, (v) => { ac.role = v; }, [['prov', 'Provided'], ['cons', 'Consumed']]), usel(() => ac.name, (v) => { ac.name = v; }, ctOpts),
          button('加上', { ic: 'plus', small: true, onclick: () => {
            const k = ac.role, list = (E[k] ||= []);
            if (list.includes(ac.name)) return toast(`EPG ${E.name} 已經 ${k === 'prov' ? 'provide' : 'consume'} ${ac.name} 了`, 'bad');
            list.push(ac.name); toast(`EPG ${E.name} ${k === 'prov' ? 'provides' : 'consumes'} ${ac.name}：APIC 把 contract 編成 zoning rule 推到 Leaf`, 'ok'); ctx.commit(true);
          } })));
      }
      for (const f of flts) box.append(note('warn', `${f.code}：${f.descr}`));
      pc.append(box);
    }
    const ae = (add.epg[P.name] ||= { name: '', bd: bdOpts[0] ? bdOpts[0][0] : '' });
    pc.append(h('div', { class: 'aci-add' }, uinp(() => ae.name, (v) => { ae.name = v; }, '新的 EPG 名稱'), usel(() => ae.bd, (v) => { ae.bd = v; }, bdOpts),
      button('新增 EPG', { ic: 'plus', small: true, onclick: () => { if (!NAME.test(ae.name) || P.epgs.some((x) => x.name === ae.name)) return toast('EPG 名稱不對或已經有了', 'bad'); P.epgs.push({ name: ae.name, bd: ae.bd, doms: [], paths: [], prov: [], cons: [] }); ae.name = ''; ctx.commit(true); } })));
    body.append(pc);
  }

  // Contract
  const fltOpts = [['default', 'default（common：全部）'], ...T.filters.map((f) => [f.name, f.name])];
  const cc = h('div', { class: 'card aci-ct' }, cardHead('Contracts', h('span', { class: 'muted', text: 'Apply Both Directions、Reverse Filter Ports（預設）' })));
  for (const ct of T.contracts) {
    const users = T.aps.flatMap((P) => P.epgs).filter((E) => (E.prov || []).includes(ct.name) || (E.cons || []).includes(ct.name));
    cc.append(h('div', { class: 'aci-row' }, h('div', { class: 'aci-name' }, h('b', { class: 'mono', text: ct.name }),
      h('span', { class: 'mono muted', text: users.length ? users.map((E) => `${E.name}（${[(E.prov || []).includes(ct.name) && 'provider', (E.cons || []).includes(ct.name) && 'consumer'].filter(Boolean).join('、')}）`).join(' · ') : '沒有 EPG 使用' })),
      field('Scope', sel(ctx, () => ct.scope || 'context', (v) => { ct.scope = v; }, SCOPES, { rerender: true })),
      del(() => { T.contracts = T.contracts.filter((x) => x !== ct); ctx.commit(true); })));
    for (const sj of ct.subjects) {
      const sf = (add.sf[ct.name + '/' + sj.name] ||= { f: fltOpts[0][0] });
      cc.append(h('div', { class: 'aci-row aci-indent' }, h('span', { class: 'mono', text: `subject ${sj.name}` }),
        h('div', { class: 'chips' }, sj.filters.map((fn) => chip(fn, () => { sj.filters = sj.filters.filter((x) => x !== fn); ctx.commit(true); })), sj.filters.length ? null : h('span', { class: 'muted', text: '（沒有 filter：什麼都不放行）' })),
        usel(() => sf.f, (v) => { sf.f = v; }, fltOpts),
        button('加 filter', { ic: 'plus', small: true, onclick: () => { if (sj.filters.includes(sf.f)) return toast('已經有這個 filter 了', 'bad'); sj.filters.push(sf.f); ctx.commit(true); } }),
        del(() => { ct.subjects = ct.subjects.filter((x) => x !== sj); ctx.commit(true); }, '刪除 subject')));
    }
    const sn = (add.subj[ct.name] ||= { name: '' });
    cc.append(h('div', { class: 'aci-add aci-indent' }, uinp(() => sn.name, (v) => { sn.name = v; }, '新的 subject'),
      button('新增 subject', { ic: 'plus', small: true, onclick: () => { if (!NAME.test(sn.name) || ct.subjects.some((x) => x.name === sn.name)) return toast('subject 名稱不對或已經有了', 'bad'); ct.subjects.push({ name: sn.name, filters: [] }); sn.name = ''; ctx.commit(true); } })));
  }
  cc.append(h('div', { class: 'aci-add' }, uinp(() => add.ctName, (v) => { add.ctName = v; }, '新的 contract 名稱'),
    button('新增 contract', { ic: 'plus', small: true, onclick: () => { if (!NAME.test(add.ctName) || T.contracts.some((x) => x.name === add.ctName)) return toast('contract 名稱不對或已經有了', 'bad'); T.contracts.push({ name: add.ctName, scope: 'context', subjects: [] }); add.ctName = ''; ctx.commit(true); } })));
  body.append(cc);

  // Filter
  const fc = h('div', { class: 'card aci-flt' }, cardHead('Filters', h('span', { class: 'muted', text: 'EtherType IP · 目的埠（可以寫範圍 8000-8100）' })));
  for (const F of T.filters) {
    fc.append(h('div', { class: 'aci-row' }, h('b', { class: 'mono', text: F.name }), del(() => { T.filters = T.filters.filter((x) => x !== F); ctx.commit(true); })));
    for (const en of F.entries) {
      fc.append(h('div', { class: 'aci-row aci-indent' }, h('span', { class: 'mono', text: en.name }),
        sel(ctx, () => en.proto || 'unspecified', (v) => { en.proto = v; if (v === 'icmp' || v === 'unspecified') en.dport = ''; }, PROTOS, { rerender: true }),
        en.proto === 'tcp' || en.proto === 'udp' ? inp(ctx, () => en.dport || '', (v) => { en.dport = v; }, { ph: '8080', w: '96px', check: (v) => /^\d{1,5}(-\d{1,5})?$/.test(v) }) : null,
        del(() => { F.entries = F.entries.filter((x) => x !== en); ctx.commit(true); })));
    }
    const ne = (add.ent[F.name] ||= { name: '' });
    fc.append(h('div', { class: 'aci-add aci-indent' }, uinp(() => ne.name, (v) => { ne.name = v; }, '新的 entry'),
      button('新增 entry', { ic: 'plus', small: true, onclick: () => { if (!NAME.test(ne.name) || F.entries.some((x) => x.name === ne.name)) return toast('entry 名稱不對或已經有了', 'bad'); F.entries.push({ name: ne.name, proto: 'tcp', dport: '' }); ne.name = ''; ctx.commit(true); } })));
  }
  fc.append(h('div', { class: 'aci-add' }, uinp(() => add.flt, (v) => { add.flt = v; }, '新的 filter 名稱'),
    button('新增 filter', { ic: 'plus', small: true, onclick: () => { if (!NAME.test(add.flt) || T.filters.some((x) => x.name === add.flt)) return toast('filter 名稱不對或已經有了', 'bad'); T.filters.push({ name: add.flt, entries: [] }); add.flt = ''; ctx.commit(true); } })));
  body.append(fc);
  if (!state.rt.aci) body.append(note('muted', '這個場景沒有 ACI fabric。'));
}

// ───────────────────────── Access Policies ─────────────────────────
function accessSec(ctx, body, C, A, ui) {
  const add = (ui.acc ||= { blk: {}, pool: '', dom: '', aaep: '', grp: '', sel: {}, sw: '' });
  const poolOpts = C.vlanPools.map((p) => [p.name, p.name]);
  body.append(note('muted', '一個埠能用哪些 VLAN：switch profile（哪幾台 Leaf）→ interface profile 的 port selector（哪幾個埠）→ policy group → AAEP → domain → VLAN pool。EPG 也要關聯同一個 domain。'));

  const vp = h('div', { class: 'card aci-acc' }, cardHead('Pools · VLAN', badge('on', `${C.vlanPools.length} 個`)));
  for (const p of C.vlanPools) {
    const b = (add.blk[p.name] ||= { from: '', to: '' });
    vp.append(h('div', { class: 'aci-row' }, h('div', { class: 'aci-name' }, h('b', { class: 'mono', text: p.name }), h('span', { class: 'muted', text: `Allocation Mode：${p.alloc === 'dynamic' ? 'Dynamic' : 'Static'}` })),
      del(() => { C.vlanPools = C.vlanPools.filter((x) => x !== p); ctx.commit(true); })));
    for (const bl of p.blocks) {
      vp.append(h('div', { class: 'aci-row aci-indent' }, h('span', { class: 'mono muted', text: 'Encap Block' }),
        inp(ctx, () => String(bl.from), (v) => { const n = parseVlan(v); if (n != null) bl.from = n; }, { w: '70px', check: (v) => parseVlan(v) != null, rerender: true }), h('span', { text: '–' }),
        inp(ctx, () => String(bl.to), (v) => { const n = parseVlan(v); if (n != null) bl.to = n; }, { w: '70px', check: (v) => parseVlan(v) != null, rerender: true }),
        h('span', { class: 'mono muted', text: `[vlan-${bl.from}]-[vlan-${bl.to}]${+bl.from > +bl.to ? '（起點比終點大）' : ''}` }),
        del(() => { p.blocks = p.blocks.filter((x) => x !== bl); ctx.commit(true); })));
    }
    vp.append(h('div', { class: 'aci-add aci-indent' }, uinp(() => b.from, (v) => { b.from = v; }, 'From', '70px'), uinp(() => b.to, (v) => { b.to = v; }, 'To', '70px'),
      button('新增 block', { ic: 'plus', small: true, onclick: () => {
        const f = parseVlan(b.from), t = parseVlan(b.to || b.from);
        if (f == null || t == null || f > t) return toast('VLAN 範圍要是 1–4094，起點不能比終點大', 'bad');
        const all = C.vlanPools.filter((x) => x !== p).flatMap((x) => x.blocks.map((y) => ({ ...y, pool: x.name })));
        p.blocks.push({ from: f, to: t }); b.from = ''; b.to = '';
        const ov = all.find((y) => f <= +y.to && t >= +y.from);
        toast(ov ? `加好了。注意：和 ${ov.pool} 的 ${ov.from}–${ov.to} 重疊（同一個 VLAN 出現在不同的 pool，之後容易出現難查的部署問題）` : `${p.name} 加上 vlan-${f}–${t}`, ov ? 'info' : 'ok', 4000);
        ctx.commit(true);
      } })));
  }
  vp.append(h('div', { class: 'aci-add' }, uinp(() => add.pool, (v) => { add.pool = v; }, '新的 VLAN pool'),
    button('新增 pool', { ic: 'plus', small: true, onclick: () => { if (!NAME.test(add.pool) || C.vlanPools.some((x) => x.name === add.pool)) return toast('名稱不對或已經有了', 'bad'); C.vlanPools.push({ name: add.pool, alloc: 'static', blocks: [] }); add.pool = ''; ctx.commit(true); } })));
  body.append(vp);

  const pd = h('div', { class: 'card aci-acc' }, cardHead('Physical Domains', badge('on', `${C.physDoms.length} 個`)));
  for (const d of C.physDoms) {
    pd.append(h('div', { class: 'aci-row' }, h('b', { class: 'mono', text: d.name }), field('VLAN Pool', sel(ctx, () => d.pool || '', (v) => { d.pool = v; }, [['', '（沒有）'], ...poolOpts], { rerender: true })),
      del(() => { C.physDoms = C.physDoms.filter((x) => x !== d); ctx.commit(true); })));
  }
  pd.append(h('div', { class: 'aci-add' }, uinp(() => add.dom, (v) => { add.dom = v; }, '新的 physical domain'),
    button('新增 domain', { ic: 'plus', small: true, onclick: () => { if (!NAME.test(add.dom) || C.physDoms.some((x) => x.name === add.dom)) return toast('名稱不對或已經有了', 'bad'); C.physDoms.push({ name: add.dom, pool: poolOpts[0] ? poolOpts[0][0] : '' }); add.dom = ''; ctx.commit(true); } })));
  body.append(pd);

  const ae = h('div', { class: 'card aci-acc' }, cardHead('Attachable Access Entity Profiles', badge('on', `${C.aaeps.length} 個`)));
  for (const a of C.aaeps) {
    ae.append(h('div', { class: 'aci-row' }, h('b', { class: 'mono', text: a.name }),
      h('div', { class: 'chips' }, C.physDoms.map((d) => toggle(ctx, () => a.doms.includes(d.name), (v) => { a.doms = v ? [...new Set([...a.doms, d.name])] : a.doms.filter((x) => x !== d.name); }, d.name, { rerender: true }))),
      del(() => { C.aaeps = C.aaeps.filter((x) => x !== a); ctx.commit(true); })));
  }
  ae.append(h('div', { class: 'aci-add' }, uinp(() => add.aaep, (v) => { add.aaep = v; }, '新的 AAEP'),
    button('新增 AAEP', { ic: 'plus', small: true, onclick: () => { if (!NAME.test(add.aaep) || C.aaeps.some((x) => x.name === add.aaep)) return toast('名稱不對或已經有了', 'bad'); C.aaeps.push({ name: add.aaep, doms: [] }); add.aaep = ''; ctx.commit(true); } })));
  body.append(ae);

  const aaepOpts = C.aaeps.map((a) => [a.name, a.name]);
  const pg = h('div', { class: 'card aci-acc' }, cardHead('Leaf Access Port Policy Groups', badge('on', `${C.polGroups.length} 個`)));
  for (const g of C.polGroups) {
    pg.append(h('div', { class: 'aci-row' }, h('b', { class: 'mono', text: g.name }), field('AAEP', sel(ctx, () => g.aaep || '', (v) => { g.aaep = v; }, [['', '（沒有）'], ...aaepOpts], { rerender: true })),
      del(() => { C.polGroups = C.polGroups.filter((x) => x !== g); ctx.commit(true); })));
  }
  pg.append(h('div', { class: 'aci-add' }, uinp(() => add.grp, (v) => { add.grp = v; }, '新的 policy group'),
    button('新增 policy group', { ic: 'plus', small: true, onclick: () => { if (!NAME.test(add.grp) || C.polGroups.some((x) => x.name === add.grp)) return toast('名稱不對或已經有了', 'bad'); C.polGroups.push({ name: add.grp, aaep: aaepOpts[0] ? aaepOpts[0][0] : '' }); add.grp = ''; ctx.commit(true); } })));
  body.append(pg);

  const grpOpts = C.polGroups.map((g) => [g.name, g.name]);
  const ip = h('div', { class: 'card aci-acc' }, cardHead('Leaf Interface Profiles', badge('on', `${C.ifProfiles.length} 個`)));
  for (const p of C.ifProfiles) {
    ip.append(h('div', { class: 'aci-row' }, h('b', { class: 'mono', text: p.name }), del(() => { C.ifProfiles = C.ifProfiles.filter((x) => x !== p); ctx.commit(true); })));
    for (const s of p.sels) {
      ip.append(h('div', { class: 'aci-row aci-indent' }, h('span', { class: 'mono', text: `selector ${s.name}` }), h('span', { class: 'mono muted', text: 'eth1/' }),
        inp(ctx, () => String(s.from), (v) => { if (/^\d+$/.test(v)) s.from = +v; }, { w: '52px', check: (v) => /^\d+$/.test(v), rerender: true }), h('span', { text: '–' }),
        inp(ctx, () => String(s.to), (v) => { if (/^\d+$/.test(v)) s.to = +v; }, { w: '52px', check: (v) => /^\d+$/.test(v), rerender: true }),
        sel(ctx, () => s.group || '', (v) => { s.group = v; }, [['', '（沒有 policy group）'], ...grpOpts], { rerender: true }),
        del(() => { p.sels = p.sels.filter((x) => x !== s); ctx.commit(true); })));
    }
    const ns = (add.sel[p.name] ||= { name: '', from: '', to: '' });
    ip.append(h('div', { class: 'aci-add aci-indent' }, uinp(() => ns.name, (v) => { ns.name = v; }, 'selector 名稱'), uinp(() => ns.from, (v) => { ns.from = v; }, '1', '52px'), uinp(() => ns.to, (v) => { ns.to = v; }, '48', '52px'),
      button('新增 selector', { ic: 'plus', small: true, onclick: () => {
        if (!NAME.test(ns.name) || !/^\d+$/.test(ns.from) || !/^\d+$/.test(ns.to || ns.from) || +ns.from > +(ns.to || ns.from)) return toast('名稱與埠的範圍（eth1/起–終）要填對', 'bad');
        p.sels.push({ name: ns.name, from: +ns.from, to: +(ns.to || ns.from), group: grpOpts[0] ? grpOpts[0][0] : '' }); add.sel[p.name] = { name: '', from: '', to: '' }; ctx.commit(true);
      } })));
  }
  body.append(ip);

  const sw = h('div', { class: 'card aci-acc' }, cardHead('Leaf Switch Profiles', badge('on', `${C.swProfiles.length} 個`)));
  for (const s of C.swProfiles) {
    sw.append(h('div', { class: 'aci-row' }, h('b', { class: 'mono', text: s.name }),
      field('Leaf（Node ID）', inp(ctx, () => s.nodes.join(','), (v) => { s.nodes = v.split(/[,\s]+/).filter((x) => /^\d+$/.test(x)).map(Number); }, { w: '110px', check: (v) => /^\d+([,\s]+\d+)*$/.test(v), rerender: true })),
      h('div', { class: 'chips' }, C.ifProfiles.map((p) => toggle(ctx, () => s.ifps.includes(p.name), (v) => { s.ifps = v ? [...new Set([...s.ifps, p.name])] : s.ifps.filter((x) => x !== p.name); }, p.name, { rerender: true }))),
      del(() => { C.swProfiles = C.swProfiles.filter((x) => x !== s); ctx.commit(true); })));
  }
  sw.append(h('div', { class: 'aci-add' }, uinp(() => add.sw, (v) => { add.sw = v; }, '新的 switch profile'),
    button('新增 switch profile', { ic: 'plus', small: true, onclick: () => { if (!NAME.test(add.sw) || C.swProfiles.some((x) => x.name === add.sw)) return toast('名稱不對或已經有了', 'bad'); C.swProfiles.push({ name: add.sw, nodes: [], ifps: [] }); add.sw = ''; ctx.commit(true); } })));
  body.append(sw);
}

// ───────────────────────── Faults ─────────────────────────
const FIX = {
  vlan: 'EPG 的 encap 不在 EPG 關聯的 domain 的 VLAN pool 裡（或 EPG 沒有關聯任何 domain）：把 VLAN 加進 pool，或讓 EPG 關聯有這個 VLAN 的 domain。',
  path: '這個埠拿到的 domain（switch profile → interface profile → policy group → AAEP）和 EPG 的 domain 沒有交集，或埠不存在。',
  encap: '同一台 Leaf 上，一個 VLAN 只能給一個 EPG：換一個 encap，或把另一個 EPG 的 static port 拿掉。',
};
function faultSec(ctx, body, C, A) {
  const c = h('div', { class: 'card aci-faults' }, cardHead('Faults', badge(A.faults.length ? 'off' : 'on', A.faults.length ? `${A.faults.length} 個` : '沒有 fault')));
  for (const f of A.faults) {
    c.append(h('div', { class: 'aci-row aci-fault' }, badge(f.sev === 'warning' ? 'warn' : 'off', f.sev), h('b', { class: 'mono', text: f.code }), h('span', { class: 'mono muted', text: f.dn }),
      h('div', { class: 'aci-descr', text: f.descr }), FIX[f.kind] ? note('muted', FIX[f.kind]) : null));
  }
  if (!A.faults.length) c.append(note('ok', '沒有 fault。'));
  body.append(c);
}

// ───────────────────────── CLI ─────────────────────────
export function term(ctx, body, key, hint, ph, prompt, run) {
  const { app } = ctx;
  const logs = (app.termLog[key] ||= [{ t: hint, c: 'hint' }]);
  const hist = (app.termHist[key] ||= []);
  let hi = hist.length;
  const out = h('div', { class: 'term-out' });
  const input = h('input', { class: 'term-input', spellcheck: 'false', autocomplete: 'off', placeholder: ph });
  const promptEl = h('span', { class: 'prompt', text: prompt() + ' ' });
  const draw = () => { out.replaceChildren(...logs.map((l) => h('div', { class: 'tl ' + (l.c || ''), text: l.t || ' ' }))); out.scrollTop = out.scrollHeight; promptEl.textContent = prompt() + ' '; };
  input.addEventListener('keydown', (e) => {
    if (escLine(e, input)) return;
    if (e.key === 'Enter') {
      const line = input.value.trim(); input.value = '';
      if (!line) return;
      hist.push(line); hi = hist.length;
      logs.push({ t: prompt() + ' ' + line, c: 'cmd' });
      if (/^(clear|cls)$/i.test(line)) logs.length = 0;
      else for (const t of run(line)) logs.push({ t, c: /^\s*↳/.test(t) ? 'hint' : /^%|command not found/.test(t) ? 'bad' : '' });
      draw();
    } else if (e.key === 'ArrowUp' && hi > 0) { hi--; input.value = hist[hi] || ''; e.preventDefault(); }
    else if (e.key === 'ArrowDown') { hi = Math.min(hist.length, hi + 1); input.value = hist[hi] || ''; e.preventDefault(); }
  });
  body.append(h('div', { class: 'term', onclick: () => input.focus() }, out, h('div', { class: 'term-line' }, promptEl, input)));
  draw();
}

/** APIC 的 bash：acidiag fnvread、moquery */
export function buildApicCli(ctx, body) {
  const { dev } = ctx;
  term(ctx, body, 'apic:' + dev.id, 'APIC 的 CLI（bash）：acidiag fnvread 看 fabric 的節點、moquery -c fvCEp 看學到的端點、moquery -c faultInst 看 fault。設定請用「APIC」分頁。', 'acidiag fnvread',
    () => `admin@${dev.host || 'apic1'}:~>`, (line) => apicShow(ctx.app.state, ctx.app.state.devices[dev.id] || dev, line));
}

/** Leaf / Spine 的 CLI：ACI 模式（不是 NX-OS 模式），只能 show */
export function buildAciCli(ctx, body) {
  const { dev } = ctx;
  const name = () => { const A = ctx.app.state.rt.aci, n = A && A.nodes[dev.id]; return n ? n.name : '(none)'; };
  term(ctx, body, 'aci:' + dev.id, `ACI 模式的 ${CATALOG[dev.model].aci === 'spine' ? 'Spine' : 'Leaf'}（不是 NX-OS 模式）：不能 configure terminal，設定都在 APIC。可以用：show lldp neighbors、show discoveryissues（還沒註冊時）、show isis dteps vrf overlay-1、show vlan extended、show endpoint、show zoning-rule、show ip route vrf <Tenant:VRF>、show logging ip access-list internal packet-log deny。`,
    'show endpoint', () => `${name()}#`, (line) => aciShow(ctx.app.state, ctx.app.state.devices[dev.id] || dev, line));
}
