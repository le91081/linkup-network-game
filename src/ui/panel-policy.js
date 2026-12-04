// 路由重分配與政策路由 (PBR) 的設定畫面（和 CLI 改的是同一份設定：ospfRedist、bgp.redist、routeMaps、aclDefs、介面的 policyRm）
import { h, icon, button, toast } from './dom.js';
import { inp, sel, field, note, cardHead, toggle, del, grid2, isAddr, isPortNo } from './form.js';
import { parseIp, sameNet, parseCidr, fmtIp } from '../engine/ip.js';
import { prouteRows, PROTO_NAME } from '../engine/proute.js';
import { pbrHits, hitsOf } from '../engine/sim.js';
import { aclRules } from '../engine/policy.js';
import { eigrpOn } from '../engine/eigrp.js';
import { ripOn } from '../engine/rip.js';

const SRC_NAME = { static: '靜態路由', connected: '直連網段（沒有跑 OSPF 的介面）', bgp: 'BGP 學到的路', ospf: 'OSPF 學到的路（含跑 OSPF 的直連網段）', eigrp: 'EIGRP 學到的路（含跑 EIGRP 的直連網段）', rip: 'RIP 學到的路（含跑 RIP 的直連網段）' };
const SEED_EIGRP = [10000, 100, 255, 1, 1500]; // 重分配進 EIGRP 的種子 metric：頻寬 kbps、延遲（十微秒）、可靠度、負載、MTU

/** 路由重分配：OSPF / EIGRP 收進哪些外部路由、BGP 送出哪些路 */
export function redistCard(ctx) {
  const { dev } = ctx;
  const ospf = (dev.ospfNets || []).length > 0 || dev.ifaces.some((i) => i.ospf);
  const bgp = !!(dev.bgp && dev.bgp.asn), eig = eigrpOn(dev), rip = ripOn(dev);
  if (!ospf && !bgp && !eig) return null;
  const rmOpts = [['', '全部都送（不過濾）'], ...Object.keys(dev.routeMaps || {}).map((n) => [n, `route-map ${n}`])];
  const block = (title, getList, setList, srcs, into) => {
    const list = getList();
    return [h('div', { class: 'acl-h' }, h('span', { text: title }), h('em', { text: into === 'ospf' ? '這台變成 ASBR' : into === 'eigrp' ? `外部路由 D EX（AD ${(dev.eigrp.dist || [90, 170])[1]}）` : 'origin 是 ?' })),
      ...srcs.map((src) => {
        const cur = list.find((x) => x.src === src);
        return h('div', { class: 'redist-row' },
          toggle(ctx, () => !!cur, (v) => {
            const l = getList().filter((x) => x.src !== src);
            if (into === 'eigrp') { if (v) l.push({ src, ...(src === 'ospf' ? { pid: 1 } : {}), ...(src !== 'connected' && !dev.eigrp.defMetric ? { metric: SEED_EIGRP } : {}) }); setList(l); return; }
            if (v) l.push({ src, ...(src === 'bgp' ? { as: +dev.bgp.asn } : src === 'ospf' ? { as: 1 } : src === 'eigrp' ? { as: +dev.eigrp.as } : {}) });
            setList(l);
          }, into === 'eigrp' && src === 'connected' ? '直連網段（沒有跑 EIGRP 的介面）' : SRC_NAME[src], { rerender: true }),
          cur && into === 'eigrp' && h('div', { class: 'redist-opts' }, h('span', { class: 'muted mono', text: cur.metric ? `metric ${cur.metric.join(' ')}` : src === 'connected' ? '用介面的頻寬與延遲' : dev.eigrp.defMetric ? `default-metric ${dev.eigrp.defMetric.join(' ')}` : '沒有種子 metric：這些路不會宣告出去（CLI：redistribute … metric，或 default-metric）' }),
            cur.rm && h('span', { class: 'muted mono', text: `route-map ${cur.rm}` })),
          cur && into !== 'eigrp' && h('div', { class: 'redist-opts' },
            into === 'ospf' && sel(ctx, () => String(cur.type || 2), (v) => { if (+v === 1) cur.type = 1; else delete cur.type; }, [['2', 'E2（metric 固定）'], ['1', 'E1（加上內部的 cost）']]),
            sel(ctx, () => cur.rm || '', (v) => { if (v) cur.rm = v; else delete cur.rm; }, rmOpts, { rerender: true })));
      })];
  };
  return h('div', { class: 'card' }, cardHead('路由重分配'),
    note('muted', '把一種來源的路放進另一個路由協定，其他路由器才學得到。預設路由不會跟著出去（OSPF 要用「發布預設路由」）。只想送其中幾筆時，先在 CLI 寫 prefix-list 與 route-map，再在這裡選它。'),
    ospf ? block('重分配進 OSPF', () => dev.ospfRedist || [], (l) => { if (l.length) dev.ospfRedist = l; else delete dev.ospfRedist; }, ['static', 'connected', ...(bgp ? ['bgp'] : []), ...(eig ? ['eigrp'] : []), ...(rip ? ['rip'] : [])], 'ospf') : [],
    eig ? block(`重分配進 EIGRP（AS ${dev.eigrp.as}）`, () => dev.eigrp.redist || [], (l) => { if (l.length) dev.eigrp.redist = l; else delete dev.eigrp.redist; }, ospf ? ['static', 'connected', 'ospf'] : ['static', 'connected'], 'eigrp') : [],
    bgp ? block(`重分配進 BGP（AS ${dev.bgp.asn}）`, () => dev.bgp.redist || [], (l) => { if (l.length) dev.bgp.redist = l; else delete dev.bgp.redist; }, ospf ? ['static', 'connected', 'ospf'] : ['static', 'connected'], 'bgp') : []);
}

const ruleText = (r) => `${r.action === 'deny' ? '不含 ' : ''}${r.proto === 'ip' ? '' : r.proto + ' '}${r.src === 'any' ? '任何來源' : r.src} → ${r.dst === 'any' ? '任何目的' : r.dst}${r.port ? ' 埠 ' + r.port : ''}`;

/** 政策路由：哪個介面進來的哪些流量，交給指定的下一站 */
export function pbrCard(ctx) {
  const { dev, app } = ctx;
  if (dev.kind !== 'router') return null;
  const ifs = dev.ifaces.filter((i) => i.bind.t === 'port' || i.bind.t === 'sub');
  const bound = ifs.filter((i) => i.policyRm);
  const draft = ((app.pbrDraft ||= {})[dev.id] ||= { iface: (ifs[ifs.length - 1] || {}).id || '', src: '', dst: 'any', proto: 'ip', port: '', nh: '' });
  const conn = (ip) => dev.ifaces.some((i) => i.rt && i.rt.ip != null && i.rt.link && sameNet(ip, i.rt.ip, i.rt.bits) && ip !== i.rt.ip);
  const bindBlock = (i) => {
    const rm = (dev.routeMaps || {})[i.policyRm];
    return h('div', { class: 'sub pbr' },
      h('div', { class: 'card-h' }, h('b', { class: 'mono', text: i.label }), h('span', { class: 'muted mono', text: `ip policy route-map ${i.policyRm}` }),
        del(() => { delete i.policyRm; ctx.commit(true); }, '不再套用（no ip policy route-map）')),
      !rm ? note('warn', `route-map ${i.policyRm} 不存在：從這個介面進來的封包照一般的路由表`)
        : rm.slice().sort((a, b) => a.seq - b.seq).map((e) => {
          const rules = e.match.acl ? aclRules(dev, e.match.acl) || [] : null;
          const what = e.match.acl ? (rules.length ? rules.map(ruleText).join('；') : `ACL ${e.match.acl}（不存在：全部符合）`) : '全部的封包';
          const to = (e.set.nh || []).length ? `交給 ${e.set.nh.join('、')}${e.set.nh.some((x) => conn(parseIp(x))) ? '' : '（不是直連：照路由表）'}` : (e.set.defNh || []).length ? `沒有明確的路才交給 ${e.set.defNh.join('、')}` : '照路由表';
          return h('div', { class: 'pbr-rule' },
            h('span', { class: 'chip tiny', text: `${e.action} ${e.seq}` }),
            h('span', { class: 'pbr-what', text: `${what} → ${e.action === 'deny' ? '照路由表' : to}` }),
            ctx.live(() => h('span', { class: 'muted mono', text: `${pbrHits(e).pk} 個封包` })),
            del(() => {
              dev.routeMaps[i.policyRm] = rm.filter((x) => x !== e);
              if (!dev.routeMaps[i.policyRm].length) delete dev.routeMaps[i.policyRm];
              ctx.commit(true);
            }, '刪除這一條'));
        }));
  };
  const add = () => {
    const i = ifs.find((x) => x.id === draft.iface), nh = parseIp(draft.nh);
    if (!i) return toast('先選流量進來的介面', 'bad');
    if (!draft.src || !isAddr(draft.src) || !isAddr(draft.dst || 'any')) return toast('來源、目的寫 any、一個 IP 或網段（例如 10.2.0.0/24）', 'bad');
    if ((draft.proto === 'tcp' || draft.proto === 'udp') && draft.port && !isPortNo(draft.port)) return toast('埠號是 1 – 65535', 'bad');
    if (nh == null) return toast('下一站要填 IP 位址', 'bad');
    const name = i.policyRm || `PBR-${i.label.replace(/[^\w]/g, '')}`;
    const list = ((dev.routeMaps ||= {})[name] ||= []);
    const seq = (list.reduce((m, e) => Math.max(m, e.seq), 0) || 0) + 10;
    const acl = `${name}-${seq}`.toUpperCase(); // 和 CLI 一樣，具名的 ACL 用大寫
    (dev.aclDefs ||= {})[acl] = [{ action: 'permit', proto: draft.proto, src: draft.src, dst: draft.dst || 'any', port: draft.proto === 'tcp' || draft.proto === 'udp' ? draft.port || '' : '' }];
    list.push({ seq, action: 'permit', match: { acl }, set: { nh: [draft.nh] } });
    i.policyRm = name;
    if (!conn(nh)) toast(`${draft.nh} 不是這台的直連網段：PBR 不會生效，封包照路由表走`, 'warn', 6000);
    Object.assign(draft, { src: '', port: '' });
    ctx.commit(true);
    return undefined;
  };
  const q = { commit() {} };
  return h('div', { class: 'card' }, cardHead(`政策路由 (PBR)${bound.length ? `（${bound.length} 個介面）` : ''}`),
    note('muted', '路由表只看目的地。政策路由依來源、目的、協定與埠選出流量，直接交給指定的下一站。要套在流量「進來」的介面上；回程照對方的路由表走。'),
    bound.map(bindBlock),
    h('div', { class: 'acl-h' }, h('span', { text: '新增一條政策' }), h('em', { text: '會建立 ACL 與 route-map，CLI 看得到' })),
    grid2(
      field('流量從哪個介面進來', sel(q, () => draft.iface, (v) => { draft.iface = v; }, ifs.map((x) => [x.id, x.label + (x.rt && x.rt.ip != null ? ' · ' + x.ip : '')]))),
      field('協定', sel(q, () => draft.proto, (v) => { draft.proto = v; }, [['ip', '全部 (ip)'], ['tcp', 'TCP'], ['udp', 'UDP'], ['icmp', 'ICMP']])),
      field('來源', inp(q, () => draft.src, (v) => { draft.src = v.trim(); }, { ph: '例如 10.2.0.20 或 10.2.0.0/24', check: isAddr })),
      field('目的', inp(q, () => draft.dst, (v) => { draft.dst = v.trim() || 'any'; }, { ph: 'any', check: isAddr })),
      field('目的埠（TCP / UDP）', inp(q, () => draft.port, (v) => { draft.port = v.trim(); }, { ph: '全部', check: isPortNo })),
      field('交給下一站 (set ip next-hop)', inp(q, () => draft.nh, (v) => { draft.nh = v.trim(); }, { ph: '直連網段上的路由器', check: (v) => parseIp(v) != null }))),
    h('div', { class: 'addrow' }, button('新增政策', { ic: 'plus', small: true, onclick: add })));
}

// ───────────────────────── FortiGate 的政策路由（config router policy）─────────────────────────

const nets = (v) => String(v || '').split(',').join(' ').split(' ').filter(Boolean);
const isNetList = (v) => nets(v).every((x) => parseCidr(x.includes('/') ? x : x + '/32') != null);
const normNets = (v) => nets(v).map((x) => { const c = parseCidr(x.includes('/') ? x : x + '/32'); return c.bits === 32 ? fmtIp(c.net) : `${fmtIp(c.net)}/${c.bits}`; }).filter((x) => x !== '0.0.0.0/0');
const portText = (r) => (!r ? '' : r[0] === r[1] ? String(r[0]) : `${r[0]}-${r[1]}`);
const isPortRange = (v) => { const [a, b] = v.split('-'); return isPortNo(a) && (b == null || (isPortNo(b) && +b >= +a)) && v.split('-').length <= 2; };

/** FortiGate：比路由表先看的政策路由。和 CLI 的 config router policy 是同一份（d.proutes） */
export function prouteCard(ctx) {
  const { dev } = ctx;
  if (dev.kind !== 'firewall') return null;
  const list = dev.proutes || [];
  const inOpts = [['', '任何介面（FortiGate 自己送的也算）'], ...dev.ifaces.map((i) => [i.id, i.label]), ...(dev.vpns || []).map((t) => ['vpn:' + (t.name || 'VPN'), 'VPN ' + (t.name || 'VPN')])];
  const outOpts = [['', '（照 gateway 所在的網段）'], ...dev.ifaces.map((i) => [i.id, i.label])];
  const add = () => {
    const wan = dev.ifaces.filter((i) => i.id.startsWith('wan')), lan = dev.ifaces.find((i) => !i.id.startsWith('wan') && i.ip);
    (dev.proutes ||= []).push({ id: list.reduce((m, e) => Math.max(m, +e.id), 0) + 1, inIf: lan ? [lan.id] : [], src: [], dst: [], proto: 0, sport: null, dport: null, gw: '', outIf: (wan[wan.length - 1] || dev.ifaces[0]).id, action: 'permit' });
    ctx.commit(true);
  };
  return h('div', { class: 'card' }, cardHead(`政策路由${list.length ? `（${list.length} 條）` : ''}`),
    note('muted', '查路由表之前先由上往下比對：第一條符合而且「算數」的決定封包從哪個介面出去、交給哪個閘道。算數的條件是路由表裡要有一條經過那個介面、到得了目的地的路（不必是最好的）：備援線路的預設路由 distance 比較大、沒有進路由表的時候，往它的政策路由不會生效。'),
    ctx.live(() => { const rows = prouteRows(dev); return rows.some((r) => r.state === 'skip') ? note('warn', rows.filter((r) => r.state === 'skip').map((r) => `#${r.e.id} 現在不算數：${r.text}`).join('；')) : null; }),
    list.map((e, n) => {
      const move = (d) => { const [x] = list.splice(n, 1); list.splice(n + d, 0, x); ctx.commit(true); };
      const ported = +e.proto === 6 || +e.proto === 17;
      return h('div', { class: 'sub pbr' },
        h('div', { class: 'card-h' }, h('span', { class: 'pno', text: '#' + e.id }),
          ctx.live(() => { const r = prouteRows(dev).find((x) => x.e === e); return h('span', { class: 'link ' + (r.state === 'on' ? 'on' : r.state === 'skip' ? 'warn' : 'off'), title: r.text }, h('i'), r.state === 'on' ? '生效中' : r.state === 'skip' ? '不算數' : r.state === 'stop' ? '照路由表' : '已停用'); }),
          ctx.live(() => h('span', { class: 'hits' + (hitsOf(e) ? ' hot' : ''), text: `命中 ${hitsOf(e)}` })),
          h('button', { class: 'mini', type: 'button', title: '上移', disabled: n === 0, onclick: () => move(-1) }, icon('up', 14)),
          h('button', { class: 'mini', type: 'button', title: '下移', disabled: n === list.length - 1, onclick: () => move(1) }, icon('down', 14)),
          del(() => { dev.proutes = list.filter((x) => x !== e); if (!dev.proutes.length) delete dev.proutes; ctx.commit(true); })),
        grid2(
          field('進來的介面 (input-device)', (e.inIf || []).length > 1 ? h('span', { class: 'mono muted', text: e.inIf.join('、') + '（好幾個：用 CLI 改）' })
            : sel(ctx, () => (e.inIf || [])[0] || '', (v) => { e.inIf = v ? [v] : []; }, inOpts)),
          field('動作', sel(ctx, () => e.action, (v) => { e.action = v; if (v === 'deny') { e.gw = ''; e.outIf = ''; } else if (!e.outIf && !e.gw) e.outIf = (dev.ifaces.find((i) => i.id.startsWith('wan')) || dev.ifaces[0]).id; }, [['permit', '轉送 (Forward Traffic)'], ['deny', '停止政策路由 (Stop Policy Routing)']], { rerender: true })),
          field('來源位址 (src)', inp(ctx, () => (e.src || []).join(', '), (v) => { if (isNetList(v)) e.src = normNets(v); }, { ph: '全部；或 192.168.10.0/24', check: isNetList })),
          field('目的位址 (dst)', inp(ctx, () => (e.dst || []).join(', '), (v) => { if (isNetList(v)) e.dst = normNets(v); }, { ph: '全部；或 8.8.8.8', check: isNetList })),
          field('協定 (protocol)', sel(ctx, () => String(+e.proto || 0), (v) => { e.proto = +v; if (+v !== 6 && +v !== 17) { e.dport = null; e.sport = null; } }, [['0', '全部'], ['6', 'TCP (6)'], ['17', 'UDP (17)'], ['1', 'ICMP (1)'], ...(PROTO_NAME[+e.proto] || !+e.proto ? [] : [[String(e.proto), `協定 ${e.proto}`]])], { rerender: true })),
          ported ? field('目的埠 (start-port – end-port)', inp(ctx, () => portText(e.dport), (v) => { if (!v) e.dport = null; else if (isPortRange(v)) { const [a, b] = v.split('-'); e.dport = [+a, +(b == null ? a : b)]; } }, { ph: '全部；或 443、8000-8080', check: isPortRange })) : null,
          e.action === 'permit' ? field('出口介面 (output-device)', sel(ctx, () => e.outIf || '', (v) => { e.outIf = v; }, outOpts)) : null,
          e.action === 'permit' ? field('閘道 (gateway)', inp(ctx, () => e.gw || '', (v) => { if (!v || parseIp(v) != null) e.gw = v; }, { ph: '那條線路的下一站', check: (v) => parseIp(v) != null })) : null),
        e.off ? h('div', { class: 'toggles' }, toggle(ctx, () => !e.off, (v) => { if (v) delete e.off; else e.off = true; }, '啟用這一條（目前是 status disable）', { rerender: true })) : null);
    }),
    h('div', { class: 'addrow' }, button('新增政策路由', { ic: 'plus', small: true, onclick: add }),
      h('span', { class: 'muted', text: '政策路由不會出現在路由表裡：CLI 用 diagnose firewall proute list 看。' })));
}
