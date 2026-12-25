// 交換器的 VTP 卡片（放在 VLAN 分頁最上面）：網域、模式、密碼、版本（3 的 primary server）、pruning（版本 3 每台各自開），以及目前的 revision 與同步來源
import { h, button, toast } from './dom.js';
import { inp, field, note, cardHead, badge, grid2, seg, kv, toggle } from './form.js';
import { vtpCapable, vtpOf, vtpSet, vtpPrimary, vtpPvlanErr } from '../engine/vtp.js';
import { logEvent } from '../engine/ops.js';

const MODE = { server: 'Server', client: 'Client', transparent: 'Transparent', off: 'Off' };

export function vtpCard(ctx) {
  const { dev, state } = ctx;
  if (!vtpCapable(dev)) return null;
  const v = vtpOf(dev), r = (dev.rt && dev.rt.vtp) || {};
  const by = v.from && v.from !== dev.id && state.devices[v.from];
  const sync = ['server', 'client'].includes(v.mode);
  const prim = v.pid && state.devices[v.pid];
  // 有 Private VLAN 的時候，不能改成放不下它的模式、版本，也不能開 pruning
  const put = (o) => { const e = vtpPvlanErr(dev, o); if (e) toast(e, 'bad'); else vtpSet(dev, o); };
  const c = h('div', { class: 'card vtp' }, cardHead('VTP（VLAN 資料庫同步）', badge(v.domain && sync ? 'on' : 'off', v.domain ? `網域 ${v.domain}` : '沒有網域')),
    field('模式', seg(ctx, () => v.mode, (m) => put({ mode: m }), Object.entries(MODE))),
    grid2(
      field('網域名稱 (vtp domain)', inp(ctx, () => v.domain, (x) => vtpSet(dev, { domain: x }), { ph: '空白 = NULL', rerender: true })),
      field('密碼 (vtp password)', inp(ctx, () => v.pass, (x) => vtpSet(dev, { pass: x }), { ph: '網域裡要一樣', rerender: true })),
    ),
    field('版本', seg(ctx, () => String(v.ver), (x) => {
      if (x === '3' && !v.domain) { toast('Cannot set the version to 3 because domain name is not configured（先設網域名稱）', 'bad'); return; }
      put({ ver: +x });
    }, [['1', '1'], ['2', '2'], ['3', '3']])),
    kv('Configuration Revision', sync ? String(v.rev) : '0（transparent / off 不同步）'),
  );
  if (+v.ver === 3 && sync) {
    c.append(kv('Primary server', prim ? `${prim.name}${vtpPrimary(dev) ? '（就是這台）' : ''}` : '還沒有（網域裡沒有人做過 vtp primary）'));
    if (v.mode === 'server' && !vtpPrimary(dev)) {
      c.append(h('div', { class: 'addrow' }, button('讓這台當 primary server（vtp primary vlan）', { small: true, onclick: () => {
        for (const x of Object.values(state.devices)) if (x !== dev && vtpCapable(x) && vtpPrimary(x) && vtpOf(x).domain === v.domain) delete x.sw.vtp.prim;
        dev.sw.vtp = { ...vtpOf(dev), prim: true, pid: dev.id, tk: state.clock };
        const mac = ((dev.ifaces[0] && dev.ifaces[0].rt && dev.ifaces[0].rt.mac) || '00:00:00:00:00:00').replace(/:/g, '').replace(/(.{4})(?!$)/g, '$1.');
        logEvent(state, dev, 4, 'SW_VLAN-4-VTP_PRIMARY_SERVER_CHG', `${mac} has become the primary server for the VLAN VTP feature`);
        ctx.commit(true);
      } })));
    }
  }
  if (sync && v.domain) {
    c.append(h('div', { class: 'toggles' }, v.mode === 'server' || +v.ver === 3
      ? toggle(ctx, () => !!v.pruning, (x) => put({ pruning: x }), `VTP pruning（${+v.ver === 3 ? '版本 3 每一台各自開' : '整個網域一起開'}：Trunk 不送對面沒有人用的 VLAN）`, { rerender: true })
      : h('span', { class: 'muted', text: `VTP pruning：${r.pruning ? '開（server 開的，整個網域一起）' : '關'}` })));
    if (r.pruned && r.pruned.size) {
      const by2 = {};
      for (const k of r.pruned) { const [pid, vv] = k.split('|'); (by2[pid] ||= []).push(+vv); }
      c.append(note('muted', `被 prune 掉的 VLAN：${Object.entries(by2).map(([pid, vs]) => `${(dev.ports.find((p) => p.id === pid) || { label: pid }).label} 不送 ${vs.sort((a, b) => a - b).join(',')}`).join('；')}`));
    }
  }
  if (by) c.append(note('muted', `VLAN 資料庫最近一次是照 ${by.name} 的通告（revision ${v.rev}）整份更新的。`));
  if (r.err) c.append(note('warn', r.err));
  if (v.mode === 'client') c.append(note('muted', 'Client 不能新增或刪除 VLAN，只接收 Server 的通告；要改 VLAN 請到網域裡的 Server。'));
  if (v.mode === 'server' && v.domain && +v.ver !== 3) c.append(note('muted', `每改一次 VLAN，revision 加一並通告給整個網域。revision 比較大的交換器一接上 Trunk，大家的 VLAN 都會被它整份取代 — 接上舊交換器之前先把它切到 transparent，或改網域名稱讓 revision 歸零。`));
  if (v.mode === 'server' && +v.ver === 3) c.append(note('muted', vtpPrimary(dev) ? '這台是 primary server：只有它能改 VLAN，整個網域只接受它的更新（擴充範圍的 VLAN 也會同步）。' : '版本 3 的 server 預設是 secondary：不能改 VLAN，要在 primary 上改（或讓這台當 primary）。'));
  if (v.mode === 'transparent') c.append(note('muted', 'Transparent：自己的 VLAN 自己管，不採用別人的通告（但會轉送給其他交換器），revision 永遠是 0。'));
  return c;
}
