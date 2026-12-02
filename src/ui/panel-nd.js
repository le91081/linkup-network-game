// Nexus Dashboard 的畫面：站點裡的交換器（連得到嗎、有沒有在送遙測資料）與 Insights 的異常清單
import { h } from './dom.js';
import { note, cardHead, badge } from './form.js';
import { ndSwitches, ndAnomalies, SEV_NAME } from '../engine/nd.js';

const SEV_BADGE = { critical: 'off', major: 'off', minor: 'warn', warning: 'warn' };

export function ndTab(ctx, body) {
  const { dev, state } = ctx;
  const sw = ndSwitches(state, dev), an = ndAnomalies(state, dev);
  const live = sw.filter((x) => x.tel).length;
  body.append(h('p', { class: 'tip', text: 'Nexus Dashboard Insights：交換器用 streaming telemetry（gRPC，TCP 57500）把資料推過來，Insights 依照收到的資料找出異常。沒有送資料的交換器，它的問題不會出現在異常清單上。' }));
  const count = (k) => an.filter((a) => a.sev === k).length;
  body.append(h('div', { class: 'card nd-sum' }, cardHead(`站點 ${(dev.ndash || {}).site || '—'}`, badge(live === sw.length ? 'on' : 'warn', `遙測 ${live} / ${sw.length} 台`)),
    h('div', { class: 'nd-sev' }, ...['critical', 'major', 'minor', 'warning'].map((k) => h('div', { class: `nd-sevbox ${k}${count(k) ? ' has' : ''}` }, h('b', { text: String(count(k)) }), h('span', { text: SEV_NAME[k] })))),
    live < sw.length ? note('warn', `${sw.length - live} 台交換器沒有送資料：它們的異常不在下面的清單裡。`) : note('ok', '每一台都在送遙測資料。')));
  body.append(h('div', { class: 'card nd-sw' }, cardHead('交換器'),
    ...sw.map((x) => h('div', { class: 'nd-row' },
      h('div', { class: 'nd-name' }, h('b', { text: x.name }), h('span', { class: 'mono muted', text: `${x.ip} · ${x.model}` })),
      badge(x.tel ? 'on' : 'off', x.tel ? `串流中${x.ms ? ` · 每 ${x.ms / 1000} 秒` : ''}` : '沒有資料'),
      !x.reach ? note('warn', `管理位址連不到：${x.reachWhy}`) : null,
      !x.tel ? note('warn', x.telWhy) : null))));
  body.append(h('div', { class: 'card nd-an' }, cardHead('異常 (Anomalies)', badge(an.length ? 'warn' : 'on', an.length ? `${an.length} 筆` : '沒有')),
    ...(an.length ? an.map((a) => h('div', { class: `nd-item ${a.sev}` },
      h('div', { class: 'nd-ihead' }, badge(SEV_BADGE[a.sev], SEV_NAME[a.sev]), h('b', { text: a.title }), h('span', { class: 'muted', text: `${a.cat} · ${a.devs.map((id) => state.devices[id].name).join('、')}` })),
      h('div', { class: 'nd-detail', text: a.detail }),
      h('div', { class: 'nd-fix muted', text: '建議：' + a.fix }))) : [note(live < sw.length ? 'muted' : 'ok', live < sw.length ? '沒有異常 —— 只是在有送資料的交換器上。' : '沒有異常。')])));
}
