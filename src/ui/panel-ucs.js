// UCS Manager：一對 Fabric Interconnect 的設定畫面（設備、服務設定檔、LAN、SAN）。設定整個網域一份，存在 FI-A（engine/ucs.js）
import { h, button, toast } from './dom.js';
import { note, cardHead, badge, kv, del, seg, sel, inp, field, toggle } from './form.js';
import { ucsDom, bladesOf, spIfaces, associate, isBlade, fisOf } from '../engine/ucs.js';
import { BACKUP_TYPES, MAINT, leadOf, startInfra, ackPrimary, ackServer, setHostFw, setFailover, runBackup, defaultBackupFile } from '../engine/ucsfw.js';
import { transfer } from '../engine/files.js';
import { aaaSec } from './panel-ucsaaa.js';
import { fmtDur } from '../engine/sim.js';

const SECS = [['eq', '設備'], ['sp', '服務設定檔'], ['lan', 'LAN'], ['san', 'SAN'], ['fw', '韌體'], ['bk', '備份'], ['aaa', '使用者']];
const from = (boot) => (boot.local ? '從本機的磁碟開機' : `從 SAN 開機（${boot.paths} 條路徑）`);

export function ucsmTab(ctx, body) {
  const { app, dev, state } = ctx;
  const dom = ucsDom(state, dev);
  if (!dom) { body.append(note('warn', '這台 Fabric Interconnect 不屬於任何 UCS 網域。')); return; }
  const u = dom.ucsm, ui = ((app.ucsUi ||= {})[dom.id] ||= { sec: 'eq' });
  body.append(h('p', { class: 'tip', text: `UCS Manager（網域 ${u.domain || dom.name}，FI-A 與 FI-B 共用一份設定）：伺服器的 MAC、WWPN、VLAN、VSAN 與開機方式都寫在服務設定檔裡，設定檔關聯到哪一片刀鋒，那一片就是那台伺服器。` }));
  const nPend = (u.fw && u.fw.ai && u.fw.ai.step === 'ack' ? 1 : 0) + (u.pending || []).length;
  body.append(h('div', { class: 'card ucs-nav' }, seg(ctx, () => ui.sec, (v) => { ui.sec = v; }, SECS.filter(([k]) => (k !== 'fw' || u.fw) && (k !== 'bk' || u.backup) && (k !== 'aaa' || u.aaa)).map(([k, t]) => [k, k === 'fw' && nPend ? `${t}（${nPend}）` : t]))));
  if (ui.sec === 'fw' && u.fw) { fwSec(ctx, body, dom); return; }
  if (ui.sec === 'bk' && u.backup) { backupSec(ctx, body, dom); return; }
  if (ui.sec === 'aaa' && u.aaa) { aaaSec(ctx, body, dom); return; }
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
        note(sp ? 'muted' : 'warn', sp ? `服務設定檔 ${sp.name}${off ? '（刀鋒沒有電：設定檔要移到別片）' : boot.ok ? ` · ${from(boot)}` : ` · ${boot.why || ''}`}` : '沒有服務設定檔：這片刀鋒沒有身分（沒有 vNIC、vHBA，不會開機）')));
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
      c.append(h('div', { class: 'ucs-sub', text: sp.localBoot ? '開機順序：本機的磁碟（Local Disk）' : '開機順序（SAN）' }), ...(sp.boot || []).map((t) => h('div', { class: 'ucs-line mono' }, h('b', { text: t.vhba }), h('span', { text: `目標 ${t.target}` }), h('span', { class: 'muted', text: `LUN ${t.lun}` }))));
      c.append(note(boot.ok ? 'ok' : 'warn', boot.ok ? `${from(boot)}：作業系統的位址 ${Object.entries(sp.os || {}).map(([k, x]) => `${k} ${x.ip}`).join('、')}` : boot.why || '沒有開機'));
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
      c.append(field('允許的 VLAN', box), field('Native VLAN（不加標籤）', sel(ctx, () => (t.native == null ? '' : String(t.native)), (x) => { t.native = x ? +x : null; }, [['', '（沒有）'], ...(t.vlans || []).map((x) => [String(x), `VLAN ${x}`])], { rerender: true }), '實體機的作業系統送出去的封包不加標籤：要用的 VLAN 設成 native'),
        toggle(ctx, () => !!t.failover, (v) => { const r = setFailover(state, dom, t.name, v); if (r.ok) toast(r.why, 'warn'); }, 'Enable Failover（這個 fabric 的 FI 不通時改走另一台；要重新開機伺服器才套用）', { rerender: true }));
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

// ───────────────────────── 韌體：Auto Install、Pending Activities、主機韌體套件、維護政策 ─────────────────────────
function fwSec(ctx, body, dom) {
  const { state, app } = ctx, u = dom.ucsm, fw = u.fw, fis = fisOf(state, dom), booting = state.rt.booting || {};
  const ui = ((app.ucsUi ||= {})[dom.id + ':fw'] ||= { ver: (fw.avail || []).slice(-1)[0] || '' });
  const fc = h('div', { class: 'card ucs-fis' }, cardHead('Fabric Interconnects', badge('on', `primary：FI-${leadOf(dom)}`)));
  for (const f of ['A', 'B']) {
    const fi = fis[f];
    if (!fi) continue;
    const rb = booting[fi.id], off = (state.down || {})[fi.id];
    fc.append(h('div', { class: 'ucs-row' }, h('div', { class: 'ucs-name' }, h('b', { text: `${fi.name}（${leadOf(dom) === f ? 'Primary' : 'Subordinate'}）` }), h('span', { class: 'mono muted', text: `執行 ${fi.ucsFw || '—'}` })),
      badge(rb != null ? 'warn' : off ? 'off' : 'on', rb != null ? `重新開機中（還要 ${fmtDur(rb)}）` : off ? '沒有電' : 'Up')));
  }
  body.append(fc);
  const ai = fw.ai, inst = h('div', { class: 'card ucs-ai' }, cardHead('Install Infrastructure Firmware', badge(ai && ai.step !== 'done' ? 'warn' : 'on', ai && ai.step !== 'done' ? '進行中' : `Infra ${fw.infra || '—'}`)));
  inst.append(field('Infra Pack', sel(ctx, () => ui.ver, (v) => { ui.ver = v; }, (fw.avail || []).map((v) => [v, `${v}A（ucs-6400-k9-bundle-infra）`]))));
  inst.append(note('muted', 'subordinate FI 先啟用新版、自己重新開機（大約十分鐘）；primary FI 的重新開機會放進 Pending Activities，要有人確認才開始。重新開機的那一台 FI，它那一個 fabric 的 vNIC 沒有路。'));
  inst.append(h('div', { class: 'addrow' }, button('Install', { ic: 'upload', small: true, onclick: () => { const r = startInfra(state, dom, ui.ver); toast(r.why, r.ok ? 'ok' : 'bad'); ctx.commit(true); } })));
  for (const l of (fw.log || []).slice(-6)) inst.append(h('div', { class: 'ucs-line mono' }, h('span', { class: 'muted', text: `T+${fmtDur(l.at)}` }), h('span', { text: l.text })));
  body.append(inst);
  // Pending Activities
  const pend = [...(ai && ai.step === 'ack' ? [{ fi: true }] : []), ...(u.pending || [])];
  const pc = h('div', { class: 'card ucs-pend' }, cardHead('Pending Activities', badge(pend.length ? 'warn' : 'on', `${pend.length} 項`)));
  for (const p of pend) {
    const pri = fis[leadOf(dom)];
    pc.append(h('div', { class: 'ucs-row' }, h('div', { class: 'ucs-name' }, h('b', { text: p.fi ? `${pri.name}（primary）` : p.sp }), h('span', { class: 'muted', text: p.fi ? `啟用 ${ai.to}、重新開機（User Acknowledged Activities → Fabric Interconnects）` : `${p.why}：重新開機才會套用` })),
      button('Reboot Now', { small: true, kind: 'primary', onclick: () => { const r = p.fi ? ackPrimary(state, dom) : ackServer(state, dom, p.sp); toast(r.why, r.ok ? 'ok' : 'bad'); ctx.commit(true); } })));
  }
  if (!pend.length) pc.append(note('muted', '沒有等待確認的項目。'));
  body.append(pc);
  // 主機韌體套件與維護政策
  const hc = h('div', { class: 'card ucs-host' }, cardHead('伺服器的韌體與維護政策'));
  if (u.hostFw) hc.append(field(`主機韌體套件 ${u.hostFw.name}（Blade Package）`, sel(ctx, () => u.hostFw.ver, (v) => { const r = setHostFw(state, dom, v); if (r.ok) toast(r.why, 'warn'); }, (fw.avail || []).map((v) => [v, `${v}B`]), { rerender: true }), '換版本一定要重新開機伺服器：什麼時候重開看維護政策'));
  hc.append(field('維護政策 default', sel(ctx, () => u.maint || 'immediate', (v) => { u.maint = v; }, MAINT, { rerender: true }), 'Immediate：需要重新開機的變更立刻重開；User Ack：放進 Pending Activities 等確認；Timer Automatic：等排程的時段'));
  for (const sp of u.sps.filter((x) => x.blade && state.devices[x.blade])) hc.append(kv(`${sp.name}（${state.devices[sp.blade].name}）`, `執行 ${state.devices[sp.blade].ucsHostFw || '—'}${booting[sp.blade] != null ? `，重新開機中（還要 ${fmtDur(booting[sp.blade])}）` : ''}`));
  body.append(hc);
  const out = u.outages || [];
  if (u.watch) body.append(h('div', { class: 'card ucs-watch' }, cardHead(`監看（${state.devices[u.watch.from] ? state.devices[u.watch.from].name : u.watch.from}）`, badge(out.length ? 'off' : 'on', out.length ? `斷線 ${out.length} 次` : '沒有斷過')),
    ...out.map((o) => note('bad', `T+${fmtDur(o.at)} ${o.sp}（${o.ip}）在 ${o.during} 重新開機的期間不通：${o.why}`)),
    out.length ? null : note('muted', 'FI 或刀鋒重新開機的期間，監看主機每次都 ping 每個服務設定檔的位址。')));
}

// ───────────────────────── 備份：Password Encryption Key、Backup Configuration ─────────────────────────
function backupSec(ctx, body, dom) {
  const { state, app } = ctx, u = dom.ucsm, b = (u.backup ||= { pek: false, jobs: [] });
  const ui = ((app.ucsUi ||= {})[dom.id + ':bk'] ||= { key: '', type: 'full-state', host: '', file: '', user: '', pass: '', preserve: true });
  const kc = h('div', { class: 'card ucs-pek' }, cardHead('Password Encryption Key', badge(b.pek ? 'on' : 'off', b.pek ? '已經設定' : '沒有設定')));
  kc.append(note(b.pek ? 'muted' : 'warn', b.pek ? '備份裡的密碼用這把 key 加密：還原時要輸入同一把，請另外保存。' : 'UCS Manager 4.2(3d) 以後，沒有設定 Password Encryption Key 就不能備份。'));
  const ki = h('input', { class: 'inp mono', type: 'password', placeholder: '8 – 32 個字元', autocomplete: 'off', value: ui.key });
  ki.addEventListener('input', () => { ui.key = ki.value; });
  kc.append(h('div', { class: 'addrow' }, ki, button('Set', { small: true, onclick: () => { if (ui.key.length < 8 || ui.key.length > 32) return toast('Password Encryption Key 要 8 – 32 個字元', 'bad'); b.pek = true; ui.key = ''; toast('Password Encryption Key 已經設定：請另外保存'); ctx.commit(true); return undefined; } })));
  body.append(kc);
  const bc = h('div', { class: 'card ucs-bk' }, cardHead('Backup Configuration'));
  const tin = (k, ph, type = 'text') => { const el = h('input', { class: 'inp mono', type, placeholder: ph, autocomplete: 'off', spellcheck: 'false', value: ui[k] }); el.addEventListener('input', () => { ui[k] = el.value.trim(); }); return el; };
  bc.append(field('Type', sel(ctx, () => ui.type, (v) => { ui.type = v; }, BACKUP_TYPES, { rerender: true })), field('Protocol', sel(ctx, () => 'scp', () => {}, [['scp', 'SCP']])),
    field('Hostname', tin('host', '備份伺服器的 IP')), field('Remote File', tin('file', defaultBackupFile(dom, ui.type))), field('User', tin('user', '帳號')), field('Password', tin('pass', '密碼', 'password')),
    toggle(ctx, () => ui.preserve, (v) => { ui.preserve = v; }, 'Preserve Identities（還原時保留 MAC、WWPN 等集區分出去的位址）'));
  bc.append(h('div', { class: 'addrow' }, button('Backup Now', { ic: 'save', small: true, onclick: () => { const r = runBackup(state, dom, { type: ui.type, host: ui.host, file: ui.file, user: ui.user, pass: ui.pass, preserve: ui.preserve }, transfer); toast(r.why, r.ok ? 'ok' : 'bad'); ctx.commit(true); } })));
  bc.append(note('muted', 'Full state：災難復原（新的 FI 在初始設定選 restore）。All configuration：系統加上邏輯的設定（XML），用 Import 匯入到在運作的網域。System：帳號與角色。Logical：服務設定檔、VLAN、集區、政策。'));
  body.append(bc);
  const jc = h('div', { class: 'card ucs-jobs' }, cardHead('Backup Operations', badge('on', `${b.jobs.length} 筆`)));
  for (const j of b.jobs) jc.append(h('div', { class: 'ucs-row' }, h('div', { class: 'ucs-name' }, h('b', { class: 'mono', text: `${BACKUP_TYPES.find((t) => t[0] === j.type)[1]} → ${j.host}:${j.file}` }), h('span', { class: 'mono muted', text: `T+${fmtDur(j.at)}` })), badge(j.status === 'Success' ? 'on' : 'off', j.status), note(j.status === 'Success' ? 'muted' : 'bad', j.msg)));
  if (!b.jobs.length) jc.append(note('muted', '還沒有做過備份。'));
  body.append(jc);
}
