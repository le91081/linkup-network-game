// Fibre Channel 的畫面：MDS 的 CLI 與狀態分頁、主機的 HBA 卡片、陣列的 LUN（LUN masking）
import { h, escLine, button, toast } from './dom.js';
import { note, cardHead, badge, kv, del } from './form.js';
import { mdsSession, fcPorts, pwwnOf, hbaWhy, isArray } from '../engine/fc.js';
import { ensureMfw, mdsBusy } from '../engine/mdsfw.js';

/** MDS 的 CLI（NX-OS） */
export function buildMdsCli(ctx, body) {
  const { app, dev } = ctx;
  const key = 'mds:' + dev.id;
  const sess = ((app.cliSess ||= {})[key] ||= mdsSession(() => app.state.devices[dev.id] || dev, () => app.state));
  const logs = (app.termLog[key] ||= [{ t: 'Cisco MDS（NX-OS）的 CLI：configure terminal 進入設定；vsan database 管 VSAN、interface fcX/Y 開埠、zone / zoneset 管誰看得到誰，改了 zoneset 要 zoneset activate 才生效。查看：show flogi database、show fcns database、show zoneset active、show npv status。', c: 'hint' }]);
  const hist = (app.termHist[key] ||= []);
  let hi = hist.length;
  const out = h('div', { class: 'term-out' });
  const input = h('input', { class: 'term-input', spellcheck: 'false', autocomplete: 'off', placeholder: 'show flogi database' });
  const promptEl = h('span', { class: 'prompt', text: sess.prompt() + ' ' });
  const draw = () => { out.replaceChildren(...logs.map((l) => h('div', { class: 'tl ' + (l.c || ''), text: l.t || ' ' }))); out.scrollTop = out.scrollHeight; promptEl.textContent = sess.prompt() + ' '; input.type = sess.pending && sess.pending.secret ? 'password' : 'text'; };
  input.addEventListener('keydown', (e) => {
    if (escLine(e, input)) return;
    if (e.key === 'Enter') {
      const line = input.value.trim(); input.value = '';
      if (!line && !sess.pending) return; // y / n 的問題可以直接按 Enter（預設是 n）
      if (line) hist.push(line);
      hi = hist.length;
      const secret = sess.pending && sess.pending.secret; // 密碼不會顯示在畫面上
      if (secret) hist.pop();
      hi = hist.length;
      logs.push({ t: sess.prompt() + ' ' + (secret ? '' : line), c: 'cmd' });
      const r = sess.exec(line);
      for (const t of r.out) logs.push({ t, c: /^\s*↳/.test(t) ? 'hint' : /^(%|Activation rejected|Login incorrect)/.test(t) ? 'bad' : '' });
      if (r.changed) ctx.commit(false);
      if (r.wait > 0) app.tick(Math.ceil(r.wait)); // install all 要花時間：模擬時間跟著往前走
      draw();
    } else if (e.key === 'ArrowUp' && hi > 0) { hi--; input.value = hist[hi] || ''; e.preventDefault(); }
    else if (e.key === 'ArrowDown') { hi = Math.min(hist.length, hi + 1); input.value = hist[hi] || ''; e.preventDefault(); }
  });
  body.append(h('div', { class: 'term', onclick: () => input.focus() }, out, h('div', { class: 'term-line' }, promptEl, input)));
  draw();
}

/** MDS 的狀態：每個埠的 VSAN 與角色、登入、zoning（只能看，設定用 CLI） */
export function fcSwTab(ctx, body) {
  const { dev, state } = ctx, fc = state.rt.fc || { ports: {}, flogi: {}, npv: {} }, P = fc.ports[dev.id] || {};
  body.append(h('p', { class: 'tip', text: 'Fibre Channel 是儲存專用的網路：主機的 HBA 與陣列的目標埠登入交換器 (FLOGI)，同一個 VSAN 的交換器共用一份名單 (FCNS)，zoning 決定誰看得到誰。和乙太網路完全分開，設定用 CLI。' }));
  body.append(h('div', { class: 'card fc-card' }, cardHead('模式', badge(dev.fc.npv ? 'warn' : 'on', dev.fc.npv ? 'NPV（邊緣）' : 'Fabric 交換器')),
    kv('feature npiv', dev.fc.npiv ? '啟用（一個 F 埠可以收好幾筆登入）' : '沒有啟用'),
    kv('VSAN', Object.entries(dev.fc.vsans).map(([v, n]) => `${v}（${n}）`).join('、'))));
  const F = ensureMfw(dev), busy = mdsBusy(state, dev);
  body.append(h('div', { class: 'card' }, cardHead('軟體', badge(F.job || busy ? 'warn' : 'on', F.job || busy ? '升級中' : F.ver)), kv('NX-OS', F.ver), kv('bootflash 上的版本', [...new Set(Object.values(F.files).map((f) => f.ver))].join('、')),
    ...(F.job ? [note('warn', `${F.job.from} → ${F.job.to}（${F.job.disr ? 'disruptive：整台重新開機' : 'non-disruptive：控制平面重新啟動，資料照樣轉送'}）`)] : [])));
  const ports = fcPorts(dev).filter((p) => state.rt.links[dev.id + ':' + p.id] || !dev.fc.ports[p.id].shut);
  body.append(h('div', { class: 'card' }, cardHead('有接線或開著的埠'),
    ...(ports.length ? ports.map((p) => { const c = dev.fc.ports[p.id], s = P[p.id] || {}; return note(s.up ? 'ok' : 'warn', `${p.id} · VSAN ${c.vsan} · ${s.up ? `${s.role} 埠` : s.why || '沒有起來'}`); }) : [note('muted', '所有的埠都是 shutdown（MDS 出廠的預設）。')])));
  const logins = dev.fc.npv ? (fc.npv[dev.id] || []).map((r) => `${r.port} → ${r.up}（FDISC，${r.pwwn}）`) : (fc.flogi[dev.id] || []).map((r) => `${r.port} · VSAN ${r.vsan} · ${r.pwwn}${r.npiv ? '（NPIV）' : ''}`);
  body.append(h('div', { class: 'card' }, cardHead(dev.fc.npv ? '轉出去的登入 (show npv flogi-table)' : '登入 (show flogi database)'), ...(logins.length ? logins.map((t) => h('div', { class: 'line mono', text: t })) : [note('muted', '沒有任何登入。')])));
}

/** 主機的 HBA：pWWN、登入了沒、看得到幾條路徑 */
export function hbaCard(ctx) {
  const { dev, state } = ctx, paths = ((state.rt.fc || {}).paths || {})[dev.id] || [];
  return h('div', { class: 'card hba-card' }, cardHead('Fibre Channel（HBA）', badge(paths.length >= 2 ? 'on' : paths.length ? 'warn' : 'off', paths.length ? `${paths.length} 條路徑` : '看不到 LUN')),
    ...fcPorts(dev).map((p) => { const why = hbaWhy(state, dev, p.id); return h('div', { class: 'line' }, h('b', { text: p.label }), h('span', { class: 'mono', text: pwwnOf(dev, p.id) }), note(why ? 'warn' : 'ok', why || `路徑：${paths.filter((x) => x.hba === p.id).map((x) => `${state.devices[x.array].name} 的 ${x.tport}`).join('、')}`)); }),
    note('muted', '終端機：multipath -ll 看每一條路徑；cat /sys/class/fc_host/host*/port_name 看 pWWN。兩張 HBA 分別接 Fabric A、B，任何一邊斷了磁碟照樣在。'));
}

/** 陣列：目標埠的 pWWN、LUN 與 igroup（LUN masking） */
export function arrayTab(ctx, body) {
  const { dev, state } = ctx;
  body.append(h('p', { class: 'tip', text: '陣列只把 LUN 給 igroup 裡的主機 pWWN（LUN masking）：zoning 讓主機「看得到」陣列，igroup 決定它「能用」哪幾個 LUN。' }));
  body.append(h('div', { class: 'card' }, cardHead('目標埠'), ...fcPorts(dev).map((p) => h('div', { class: 'line' }, h('b', { text: p.label }), h('span', { class: 'mono', text: pwwnOf(dev, p.id) }), h('span', { class: 'muted', text: state.rt.links[dev.id + ':' + p.id] ? '已接線' : '沒有接線' })))));
  for (const lun of dev.luns) {
    const c = h('div', { class: 'card lun-card' }, cardHead(`LUN ${lun.id} · ${lun.name}`, badge('on', `${lun.gb} GB`)));
    (lun.igroup || []).forEach((w, k) => c.append(h('div', { class: 'line' }, h('span', { class: 'mono', text: w }), del(() => { lun.igroup.splice(k, 1); ctx.commit(true); }, `從 igroup 拿掉 ${w}`))));
    const inp = h('input', { class: 'inp mono', placeholder: '主機的 pWWN，例如 10:00:00:10:9b:…', spellcheck: 'false' });
    const add = () => { const v = inp.value.trim().toLowerCase(); if (!/^([0-9a-f]{2}:){7}[0-9a-f]{2}$/.test(v)) return toast('pWWN 的格式：xx:xx:xx:xx:xx:xx:xx:xx', 'bad'); (lun.igroup ||= []).push(v); ctx.commit(true); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    c.append(h('div', { class: 'addrow' }, inp, button('加入 igroup', { ic: 'plus', small: true, onclick: add })));
    body.append(c);
  }
}
export { isArray };
