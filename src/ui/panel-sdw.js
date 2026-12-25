// Cisco SD-WAN 的控制器畫面：Manager 的 WAN Edge 清單（序號與狀態）、每台 Edge 的控制連線與 BFD；Validator 與 Controller 的狀態
import { h } from './dom.js';
import { note, cardHead, badge, kv, sel } from './form.js';
import { isEdge, serialOf } from '../engine/csdwan.js';

const ROLE = { validator: 'Validator（vBond）', controller: 'Controller（vSmart）', manager: 'Manager（vManage）' };

export function sdwCtlTab(ctx, body) {
  const { dev, state } = ctx, c = dev.sdwc, R = state.rt.sdw || { edges: {}, bfd: [] };
  const edges = Object.values(state.devices).filter((d) => isEdge(d) && d.sdw);
  body.append(h('p', { class: 'tip', text: 'Cisco SD-WAN 的控制器：WAN Edge 先連 Validator 驗證身分（organization-name、序號要在 Manager 的清單裡而且是 valid），再連 Controller 交換 OMP 的路由與 TLOC、連 Manager 接受管理。控制連線都是 DTLS（UDP 12346）。' }));
  body.append(h('div', { class: 'card sdw-role' }, cardHead(ROLE[c.role] || c.role, badge('on', c.org)), kv('organization-name', c.org), kv('system-ip', c.sysIp || '—'), kv('site-id', String(c.site || '—'))));
  if (c.role === 'manager') {
    const list = c.edges || [];
    const card = h('div', { class: 'card sdw-list' }, cardHead('WAN Edge 清單', badge('on', `${list.length} 台`)));
    for (const ent of list) {
      const d = edges.find((x) => serialOf(x) === ent.serial);
      card.append(h('div', { class: 'sdw-row' },
        h('div', { class: 'sdw-name' }, h('b', { text: d ? d.name : '（還沒有接上的設備）' }), h('span', { class: 'mono muted', text: `${ent.model || ''} · ${ent.serial}` })),
        sel(ctx, () => ent.state, (v) => { ent.state = v; }, [['valid', 'valid'], ['staging', 'staging'], ['invalid', 'invalid']], { rerender: true })));
    }
    card.append(note('muted', 'valid 才能上線；staging 是還在準備（控制連線建得起來，但沒有 BFD、學不到路由）；invalid 是停用（Validator 會拒絕）。'));
    body.append(card);
  }
  const st = h('div', { class: 'card sdw-edges' }, cardHead('WAN Edge 的控制連線'));
  for (const d of edges) {
    const e = R.edges[d.id] || { up: false, why: '', control: [] };
    const bfd = R.bfd.filter((x) => x.a === d.id || x.b === d.id);
    st.append(h('div', { class: 'sdw-row' },
      h('div', { class: 'sdw-name' }, h('b', { text: d.name }), h('span', { class: 'mono muted', text: `system-ip ${d.sdw.sysIp || '—'} · site ${d.sdw.site || '—'}` })),
      badge(e.up ? 'on' : 'off', e.up ? '上線' : '離線'),
      e.up ? note('muted', `控制連線：${e.control.filter((x) => x.state === 'up').map((x) => x.type).join('、')} · BFD ${bfd.filter((x) => x.up).length} / ${bfd.length} up`) : note('warn', e.why || '沒有控制連線')));
  }
  if (!edges.length) st.append(note('muted', '還沒有任何 WAN Edge。'));
  body.append(st);
}
