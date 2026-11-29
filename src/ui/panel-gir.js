// NX-OS 的維護模式（GIR）：「路由」分頁的卡片。和 CLI 的 system mode maintenance 改的是同一份設定
import { h, button, toast } from './dom.js';
import { note, cardHead, badge } from './form.js';
import { isNexus } from '../engine/mtu.js';
import { inMaint, enterMaint, leaveMaint, SNAP_DELAY } from '../engine/nxgir.js';
import { transitFlows } from '../engine/ops.js';

export function girCard(ctx) {
  const { dev } = ctx;
  if (!isNexus(dev) || !(dev.bgp && dev.bgp.asn)) return null;
  const on = inMaint(dev);
  return h('div', { class: 'card gir' }, cardHead('維護模式 (GIR)', badge(on ? 'warn' : 'on', on ? 'Maintenance' : 'Normal')),
    note('muted', on
      ? '這台在維護模式：BGP 的鄰居關係還在，但不再把學到的路由發布給鄰居 (isolate)，別台不會再把流量送過來。確認沒有流量之後再動手；想讓它重新開機回來還在維護模式，要先存檔。'
      : '維護之前先把流量引走：進入維護模式之後，BGP 把學到的路由收回去 (isolate)，鄰居關係還留著，正在路上的封包照樣送得完。'),
    ctx.live(() => {
      const f = transitFlows(ctx.state, dev.id);
      if (!f.length) return note('ok', '現在沒有流量經過這台');
      return note('warn', `現在還有 ${f.length} 條流量經過這台：${f.slice(0, 3).join('、')}${f.length > 3 ? '…' : ''}${on ? '（別台沒有其他的路可以走）' : '。這時候重新開機，它們會被切斷'}`);
    }),
    h('div', { class: 'addrow' }, button(on ? '離開維護模式' : '進入維護模式', { small: true, onclick: () => {
      if (on) { leaveMaint(ctx.state, dev); toast(`${dev.name} 回到正常模式，${SNAP_DELAY} 秒後拍 after_maintenance 快照`, 'ok'); }
      else { enterMaint(ctx.state, dev); toast(`${dev.name} 進入維護模式：BGP isolate，流量改走其他的路`, 'ok'); }
      ctx.commit(true);
    } }), h('span', { class: 'muted mono', text: on ? 'no system mode maintenance' : 'system mode maintenance' })));
}
