// 「儲存」分頁：主機掛了哪些 NFS、訓練工作的 checkpoint 寫到哪裡、寫一次要多久；儲存節點匯出了什麼、現在誰在寫
// 和終端機的 mount / umount 改的是同一份設定（dev.mounts，格式見 engine/ckpt.js）
import { h } from './dom.js';
import { inp, field, note, kv, cardHead, badge } from './form.js';
import { fmtIp } from '../engine/ip.js';
import { transact, linkUtil } from '../engine/sim.js';
import { NFS_PORT, nfsTarget, fmtSecs } from '../engine/ckpt.js';

export const hasNfsTab = (d) => !!((d.mounts || []).length || (d.exports || []).length);
const portLabel = (d, id) => ((d.ports || []).find((p) => p.id === id) || {}).label || id;
const gbps = (mbps) => (mbps >= 1000 ? (mbps / 1000).toFixed(mbps >= 10000 ? 0 : 1) + ' Gbps' : Math.round(mbps) + ' Mbps');

/** 一個掛載現在的狀態：{ ok, text } */
function mountState(ctx, m) {
  const { dev, state } = ctx;
  if (m.off) return { ok: false, text: `目前沒有掛上（終端機：sudo mount ${m.path}）` };
  const t = nfsTarget(state, m.src);
  if (t.err) return { ok: false, text: `掛不上：${t.why}` };
  const r = transact(state, dev.id, { proto: 'tcp', dst: t.p.ip, dport: NFS_PORT, quiet: true, bulk: false });
  if (!r.ok) return { ok: false, text: `連不到 ${t.server.name} 的 NFS：${r.reason}` };
  const i = dev.ifaces.find((x) => x.rt && x.rt.ip === r.srcIp);
  return { ok: true, text: `已掛載：${t.server.name}（${fmtIp(t.p.ip)}），讀寫的流量從「${i ? portLabel(dev, i.id) : '?'}」出去` };
}

function mountCard(ctx) {
  const { dev } = ctx;
  return h('div', { class: 'card nfs-mounts' }, cardHead('NFS 掛載 (/etc/fstab)'),
    note('muted', '這台把儲存節點匯出的目錄掛在哪裡。來源的位址決定流量走哪一張網路：寫成儲存網路的位址，才會從儲存的網路卡出去。'),
    dev.mounts.map((m) => h('div', { class: 'qos-pm' },
      field(`${m.path} 的來源`, inp(ctx, () => m.src, (v) => { m.src = String(v).trim(); delete m.off; }, { ph: '10.30.0.5:/export/ckpt', rerender: true })),
      ctx.live(() => { const s = mountState(ctx, m); return note(s.ok ? 'ok' : 'warn', s.text); }))));
}

function ckptCard(ctx) {
  const { dev, state } = ctx, c = state.ckpt;
  return h('div', { class: 'card ckpt' }, cardHead('訓練工作的 checkpoint', ctx.live(() => {
    const r = ((ctx.state.rt || {}).ckpt || {})[dev.id];
    const ok = r && r.secs <= (c.limit || Infinity);
    return badge(ok ? 'on' : 'warn', r ? fmtSecs(r.secs) : '—');
  })),
    h('div', { class: 'kv' }, kv('每次寫多大', `${c.gb} GB`), kv('多久寫一次', `每 ${Math.round((c.every || 3600) / 60)} 分鐘`), kv('寫到哪裡', c.path), c.limit ? kv('要在多久之內寫完', `${c.limit} 秒`) : null),
    ctx.live(() => {
      const r = ((ctx.state.rt || {}).ckpt || {})[dev.id];
      if (!r) return note('muted', '這台現在沒有在寫 checkpoint');
      if (r.why || !(r.mbps > 0)) return note('warn', `寫不進去：${r.why || '沒有頻寬'}。寫完之前訓練是停住的`);
      return h('div', null,
        note(r.secs <= (c.limit || Infinity) ? 'ok' : 'warn', `現在的寫入速率 ${gbps(r.mbps)}：${c.gb} GB 要 ${fmtSecs(r.secs)}。寫完之前訓練是停住的，GPU 在空等`),
        r.where ? note('muted', `瓶頸：${r.where}`) : null);
    }));
}

function exportCard(ctx) {
  const { dev } = ctx;
  return h('div', { class: 'card nfs-exports' }, cardHead('匯出的目錄 (NFS)'),
    dev.exports.map((e) => h('div', { class: 'line' }, h('b', { class: 'mono', text: e.path }), h('span', { class: 'muted', style: { marginLeft: 'auto' }, text: `${e.used} / ${e.tb} TB` }))),
    note('muted', '用戶端用「這台的某一個位址:/目錄」掛載。用哪一個位址，流量就從那個埠進來：把用戶端分散到每一個資料埠，才用得到全部的頻寬。'));
}

/** 每一個有位址的埠：現在有誰從這裡寫進來、加起來多快 */
function writersCard(ctx) {
  const { dev } = ctx;
  return h('div', { class: 'card nfs-writers' }, cardHead('現在誰在寫'), ctx.live(() => {
    const st = ctx.state, all = Object.entries((st.rt || {}).ckpt || {}).filter(([, r]) => r.server === dev.id);
    const rows = dev.ifaces.filter((i) => i.rt && i.rt.ip != null).map((i) => {
      const mine = all.filter(([, r]) => r.ip === i.rt.ip), sum = mine.reduce((a, [, r]) => a + (r.mbps || 0), 0);
      const u = linkUtil(st, dev.id, i.id), full = u && u.util >= 97;
      return h('div', { class: 'line' }, h('b', { class: 'mono', text: `${portLabel(dev, i.id)} · ${fmtIp(i.rt.ip)}` }),
        h('span', { class: 'muted', style: { marginLeft: 'auto', ...(mine.length && !(sum > 0) ? { color: '#ffdda1' } : {}) }, text: mine.length ? `${mine.map(([id]) => st.devices[id].name).join('、')}：${sum > 0 ? '共 ' + gbps(sum) + (full ? '（這個埠跑滿了）' : '') : '寫不進去'}` : '沒有人在寫' }));
    });
    return h('div', null, rows.length ? rows : note('muted', '這台還沒有設定位址'));
  }));
}

export function nfsTab(ctx, body) {
  const { dev, state } = ctx;
  if ((dev.mounts || []).length) body.append(mountCard(ctx));
  if (state.ckpt && (state.ckpt.nodes || []).includes(dev.id)) body.append(ckptCard(ctx));
  if ((dev.exports || []).length) { body.append(exportCard(ctx)); body.append(writersCard(ctx)); }
}
