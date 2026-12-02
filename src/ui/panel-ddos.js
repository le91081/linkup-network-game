// 業者的 DDoS 防護入口（「業者與網際網路」的分頁）：Flowspec 規則、清洗中心、業者看到的攻擊
import { h, button } from './dom.js';
import { sel, toggle, field, note, cardHead, badge, del, inp, grid2 } from './form.js';
import { FS_PROTOS, fsValid, fsText, customerNets } from '../engine/ddos.js';
import { fmtIp } from '../engine/ip.js';
import { fmtCount } from '../engine/dos.js';

const PROTO_TEXT = { '': '任何協定', udp: 'UDP', tcp: 'TCP', icmp: 'ICMP' };

export function ddosTab(ctx, body) {
  const { dev, state } = ctx, dd = dev.inet.ddos, fs = dd.flowspec || [];
  const nets = customerNets(dev).map((r) => `${fmtIp(r.net)}/${r.bits}`);
  body.append(h('p', { class: 'tip', text: `業者提供給客戶的 DDoS 防護入口。Flowspec 規則送到業者所有的邊界路由器（BGP Flowspec），符合的流量在進到你的線路之前就被丟掉或限速：比對得到的一律處理，分不出好壞。清洗中心把整個網段的流量繞進去，濾掉攻擊、只送回乾淨的流量：分得出好壞，但要另外付費。你用 BGP 發布的網段：${nets.join('、') || '（還沒有）'}。` }));
  // Flowspec 規則
  const card = h('div', { class: 'card fs-card' }, cardHead('Flowspec 規則', badge(fs.length ? 'on' : 'off', `${fs.length} 條`)));
  fs.forEach((r, k) => {
    const bad = fsValid(dev, r);
    card.append(h('div', { class: 'fs-rule' },
      grid2(
        field('目的位址 (destination)', inp(ctx, () => r.dst || '', (v) => { r.dst = v.trim(); }, { ph: '例如 192.0.2.20/32', rerender: true })),
        field('協定', sel(ctx, () => r.proto || '', (v) => { r.proto = v; }, FS_PROTOS.map((p) => [p, PROTO_TEXT[p]]), { rerender: true })),
        r.proto !== 'icmp' && field('來源埠 (source-port)', inp(ctx, () => (r.sport != null ? String(r.sport) : ''), (v) => { if (/^\d+$/.test(v.trim())) r.sport = +v.trim(); else delete r.sport; }, { ph: '不限', rerender: true })),
        r.proto !== 'icmp' && field('目的埠 (destination-port)', inp(ctx, () => (r.dport != null ? String(r.dport) : ''), (v) => { if (/^\d+$/.test(v.trim())) r.dport = +v.trim(); else delete r.dport; }, { ph: '不限', rerender: true })),
        field('動作 (traffic-rate)', inp(ctx, () => String(+r.rate || 0), (v) => { r.rate = Math.max(0, +v || 0); }, { ph: '0 = 丟棄；其他 = 限速 Mbps', rerender: true }))),
      h('div', { class: 'line' }, h('span', { class: 'mono', text: fsText(r) }), del(() => { fs.splice(k, 1); ctx.commit(true); }, '刪除這條規則')),
      bad && note('warn', `業者不接受這條規則：${bad}`)));
  });
  card.append(h('div', { class: 'addrow' }, button('新增規則', { ic: 'plus', small: true, onclick: () => { (dd.flowspec ||= []).push({ id: Math.max(0, ...fs.map((x) => +x.id || 0)) + 1, dst: '', proto: 'udp', rate: 0 }); ctx.commit(true); } })));
  body.append(card);
  // 清洗中心
  const sc = dd.scrub || { on: false, prefix: nets[0] || '' }, setSc = (k, v) => { dd.scrub = { ...sc, [k]: v }; };
  body.append(h('div', { class: 'card scrub-card' }, cardHead('清洗中心 (scrubbing)', badge(sc.on ? 'on' : 'off', sc.on ? '清洗中' : '沒有啟用')),
    field('要清洗的網段', inp(ctx, () => sc.prefix || '', (v) => setSc('prefix', v.trim()), { ph: '例如 192.0.2.0/24', rerender: true })),
    toggle(ctx, () => !!sc.on, (v) => setSc('on', v), '啟用清洗（往這個網段的流量全部先繞進清洗中心）', { rerender: true }),
    note('muted', '清洗按流量與時數計費；流量要多繞一段，延遲會變長。分得出 SYN flood 與正常連線、反射放大與正常的回應。')));
  // 業者看到的攻擊
  const list = ((state.rt && state.rt.dos) || { list: [] }).list;
  if (list.length) {
    const at = h('div', { class: 'card' }, cardHead('業者看到的攻擊流量'));
    for (const e of list) {
      const where = e.reach ? (e.limited ? `限速到 ${e.limited} Mbps 之後送進你的線路` : '送進你的線路') : e.dropAt === dev.id || (e.why && e.why.includes(dev.name)) ? `在業者這裡就處理掉了：${e.why}` : `沒有送到：${e.why}`;
      at.append(h('div', { class: 'line' }, h('b', { text: e.label || e.kind }), h('span', { class: 'muted', text: `→ ${e.ip}${e.port ? ':' + e.port : ''}，${e.mbps ? `${e.mbps >= 1000 ? e.mbps / 1000 + ' Gbps' : e.mbps + ' Mbps'}` : `每秒 ${fmtCount(e.pps)} 個`}` })), note(e.reach ? 'warn' : 'ok', where));
    }
    body.append(at);
  }
}
