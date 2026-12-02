// UCS Manager：一對 Fabric Interconnect 的設定畫面（設備、服務設定檔、LAN、SAN）。設定整個網域一份，存在 FI-A（engine/ucs.js）
import { h, button, toast } from './dom.js';
import { note, cardHead, badge, kv, del, seg, sel, inp, field } from './form.js';
import { ucsDom, bladesOf, spIfaces, associate, isBlade } from '../engine/ucs.js';

const SECS = [['eq', '設備'], ['sp', '服務設定檔'], ['lan', 'LAN'], ['san', 'SAN']];

export function ucsmTab(ctx, body) {
  const { app, dev, state } = ctx;
  const dom = ucsDom(state, dev);
  if (!dom) { body.append(note('warn', '這台 Fabric Interconnect 不屬於任何 UCS 網域。')); return; }
  const u = dom.ucsm, ui = ((app.ucsUi ||= {})[dom.id] ||= { sec: 'eq' });
  body.append(h('p', { class: 'tip', text: `UCS Manager（網域 ${u.domain || dom.name}，FI-A 與 FI-B 共用一份設定）：伺服器的 MAC、WWPN、VLAN、VSAN 與開機方式都寫在服務設定檔裡，設定檔關聯到哪一片刀鋒，那一片就是那台伺服器。` }));
  body.append(h('div', { class: 'card ucs-nav' }, seg(ctx, () => ui.sec, (v) => { ui.sec = v; }, SECS)));
  const blades = bladesOf(state, dom);
  const bName = (id) => (state.devices[id] ? state.devices[id].name : id);
  if (ui.sec === 'eq') {
    const c = h('div', { class: 'card ucs-eq' }, cardHead('刀鋒伺服器', badge('on', `${blades.length} 片`)));
    for (const b of blades) {
      const B = state.devices[b.id], sp = u.sps.find((x) => x.blade === b.id), off = !!(state.down || {})[b.id];
      const boot = B.ucsBoot || {};
      const status = off ? ['off', 'Inoperable（沒有電）'] : !sp ? ['warn', 'Unassociated'] : boot.ok ? ['on', 'OK'] : ['off', 'Config Failure'];
      c.append(h('div', { class: 'ucs-row' },
        h('div', { class: 'ucs-name' }, h('b', { text: B.name }), h('span', { class: 'mono muted', text: `FI-A ${b.ports.A || '—'} · FI-B ${b.ports.B || '—'}` })),
        badge(status[0], status[1]),
        note(sp ? 'muted' : 'warn', sp ? `服務設定檔 ${sp.name}${off ? '（刀鋒沒有電：設定檔要移到別片）' : boot.ok ? `· 從 SAN 開機（${boot.paths} 條路徑）` : ` · ${boot.why || ''}`}` : '沒有服務設定檔：這片刀鋒沒有身分（沒有 vNIC、vHBA，不會開機）')));
    }
    if (!blades.length) c.append(note('muted', '兩台 FI 的伺服器埠上沒有接任何刀鋒。'));
    body.append(c);
    return;
  }
  if (ui.sec === 'sp') {
    for (const sp of u.sps) {
      const io = spIfaces(dom, sp), boot = sp.blade && state.devices[sp.blade] ? state.devices[sp.blade].ucsBoot || {} : { ok: false, why: '沒有關聯到任何刀鋒' };
      const opts = [['', '（不關聯）'], ...blades.map((b) => [b.id, `${bName(b.id)}${(state.down || {})[b.id] ? '（沒有電）' : ''}${u.sps.some((x) => x !== sp && x.blade === b.id) ? '（已有設定檔）' : ''}`])];
      const pick = sel(ctx, () => sp.blade || '', (v) => { const e = associate(state, dom, sp.name, v || null); if (e) toast(e, 'bad'); else toast(v ? `${sp.name} 關聯到 ${bName(v)}` : `${sp.name} 解除關聯`); }, opts, { rerender: true });
      const c = h('div', { class: 'card ucs-sp' }, cardHead(`服務設定檔 ${sp.name}`, badge(boot.ok ? 'on' : sp.blade ? 'off' : 'warn', boot.ok ? 'OK' : sp.blade ? 'Config Failure' : 'Unassociated')),
        kv('範本', sp.tpl || '—'), field('關聯的刀鋒', pick));
      c.append(h('div', { class: 'ucs-sub', text: 'vNIC' }));
      for (const v of io.vnics) c.append(h('div', { class: 'ucs-line mono' }, h('b', { text: v.name }), h('span', { text: v.missing ? `範本 ${v.tpl} 不存在` : `Fabric ${v.fabric} · ${v.tpl} · VLAN ${v.vlans.length ? v.vlans.map((x) => (x === v.native ? `${x}（native）` : x)).join(', ') : '（沒有）'}` }), h('span', { class: 'muted', text: (sp.ids && sp.ids.mac && sp.ids.mac[v.name]) || '尚未分配 MAC' })));
      c.append(h('div', { class: 'ucs-sub', text: 'vHBA' }));
      for (const v of io.vhbas) c.append(h('div', { class: 'ucs-line mono' }, h('b', { text: v.name }), h('span', { text: v.missing ? `範本 ${v.tpl} 不存在` : `Fabric ${v.fabric} · VSAN ${v.vsan ?? '—'}` }), h('span', { class: 'muted', text: (sp.ids && sp.ids.wwpn && sp.ids.wwpn[v.name]) || '尚未分配 WWPN' })));
      c.append(h('div', { class: 'ucs-sub', text: '開機順序（SAN）' }), ...(sp.boot || []).map((t) => h('div', { class: 'ucs-line mono' }, h('b', { text: t.vhba }), h('span', { text: `目標 ${t.target}` }), h('span', { class: 'muted', text: `LUN ${t.lun}` }))));
      c.append(note(boot.ok ? 'ok' : 'warn', boot.ok ? `從 SAN 開機（${boot.paths} 條路徑）：作業系統的位址 ${Object.entries(sp.os || {}).map(([k, x]) => `${k} ${x.ip}`).join('、')}` : boot.why || '沒有開機'));
      body.append(c);
    }
    return;
  }
  if (ui.sec === 'lan') {
    const vc = h('div', { class: 'card ucs-vlans' }, cardHead('LAN cloud 的 VLAN', badge('on', `${u.vlans.length} 個`)));
    u.vlans.forEach((v, k) => vc.append(h('div', { class: 'ucs-line mono' }, h('b', { text: `VLAN ${v.id}` }), h('span', { text: v.name }),
      del(() => { u.vlans.splice(k, 1); for (const t of u.vnicTpl) { t.vlans = (t.vlans || []).filter((x) => +x !== +v.id); if (+t.native === +v.id) t.native = null; } ctx.commit(true); }, `刪除 VLAN ${v.id}`))));
    const nv = { id: '', name: '' };
    const add = () => {
      const id = +nv.id;
      if (!/^\d+$/.test(String(nv.id)) || id < 2 || id > 3967) return toast('VLAN 的編號：2 – 3967（UCS 保留了 3968 – 4095）', 'bad');
      if (u.vlans.some((x) => +x.id === id)) return toast(`VLAN ${id} 已經有了`, 'bad');
      u.vlans.push({ id, name: nv.name || `VLAN${id}` });
      u.vlans.sort((a, b) => a.id - b.id);
      ctx.commit(true);
      return undefined;
    };
    vc.append(h('div', { class: 'addrow' }, inp(ctx, () => nv.id, (x) => { nv.id = x; }, { ph: 'VLAN 編號', w: '7em' }), inp(ctx, () => nv.name, (x) => { nv.name = x; }, { ph: '名稱', w: '9em' }), button('新增 VLAN', { ic: 'plus', small: true, onclick: add })));
    body.append(vc);
    for (const t of u.vnicTpl) {
      const c = h('div', { class: 'card ucs-tpl' }, cardHead(`vNIC 範本 ${t.name}`, badge('on', `Fabric ${t.fabric}`)));
      const box = h('div', { class: 'ucs-vl' });
      for (const v of u.vlans) {
        const cb = h('input', { type: 'checkbox', checked: (t.vlans || []).map(Number).includes(+v.id) });
        cb.addEventListener('change', () => { const s = new Set((t.vlans || []).map(Number)); if (cb.checked) s.add(+v.id); else { s.delete(+v.id); if (+t.native === +v.id) t.native = null; } t.vlans = [...s].sort((a, b) => a - b); ctx.commit(true); });
        box.append(h('label', { class: 'chk' }, cb, h('span', { text: `${v.id} ${v.name}` })));
      }
      if (!u.vlans.length) box.append(note('muted', 'LAN cloud 還沒有任何 VLAN。'));
      c.append(field('允許的 VLAN', box), field('Native VLAN（不加標籤）', sel(ctx, () => (t.native == null ? '' : String(t.native)), (x) => { t.native = x ? +x : null; }, [['', '（沒有）'], ...(t.vlans || []).map((x) => [String(x), `VLAN ${x}`])], { rerender: true }), '實體機的作業系統送出去的封包不加標籤：要用的 VLAN 設成 native'));
      body.append(c);
    }
    return;
  }
  // SAN：VSAN、vHBA 範本、集區
  const c = h('div', { class: 'card ucs-san' }, cardHead('SAN cloud'));
  for (const f of ['A', 'B']) { const v = (u.vsans || {})[f]; c.append(kv(`Fabric ${f} 的 VSAN`, v ? `${v.id}（${v.name}）` : '—')); }
  c.append(...u.vhbaTpl.map((t) => kv(`vHBA 範本 ${t.name}`, `Fabric ${t.fabric}`)));
  body.append(c);
  const pools = h('div', { class: 'card ucs-pools' }, cardHead('位址集區'));
  for (const [k, label] of [['mac', 'MAC'], ['wwpn', 'WWPN']]) {
    const p = (u.pools || {})[k];
    if (!p) continue;
    const used = u.sps.reduce((a, x) => a + Object.keys(((x.ids || {})[k]) || {}).length, 0);
    pools.append(kv(`${label} 集區`, `${p.prefix}:00 – ${p.prefix}:${(p.size - 1).toString(16).padStart(2, '0')}（已分配 ${used} / ${p.size}）`));
  }
  body.append(pools);
}

/** 刀鋒的「網路設定」上面的說明卡 */
export function bladeCard(ctx) {
  const { dev } = ctx;
  if (!isBlade(dev)) return null;
  const b = dev.ucsBoot || {};
  return h('div', { class: 'card ucs-blade' }, cardHead('UCS 刀鋒', badge(b.ok ? 'on' : 'off', b.ok ? '從 SAN 開機' : '沒有開機')),
    note(b.ok ? 'ok' : 'warn', b.ok ? '這片刀鋒正在執行服務設定檔：網卡的 MAC、vHBA 的 WWPN 來自設定檔，作業系統與位址在 SAN 的開機 LUN 上。' : b.why || '沒有服務設定檔'),
    note('muted', '位址由開機 LUN 上的作業系統決定：要改請到 Fabric Interconnect 的 UCS Manager。'));
}
