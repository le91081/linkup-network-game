// 無損乙太網路（RoCE）的圖形介面：
//   Nexus 的「無損乙太網路」卡片（no-drop 的優先權、RoCE 的 DSCP、ECN、PFC watchdog、每個埠的 PFC）
//   GPU 伺服器每一張 RDMA 網路卡的 QoS（trust、PFC、ToS、ECN）
// 讀寫的和 CLI 是同一份設定（engine/nxqos.js、engine/roce.js）
import { h } from './dom.js';
import { inp, sel, seg, toggle, field, note, cardHead, badge, grid2, isNum } from './form.js';
import { isNexus } from '../engine/mtu.js';
import { nxqSimple, nxqSetSimple } from '../engine/nxqos.js';
import { ROCE_DEFAULT, hostRoce, hostPrio, ncclQps, pfcOper, nxClassify, nxNoDrop, rdmaNics, mlxName, roceCounters } from '../engine/roce.js';
import { peerOf } from '../engine/model.js';
import { showPolicySystem, showNxPolicy, showNxClassMap } from './cli-roce.js';

const n0 = (v) => Math.round(v || 0).toLocaleString('en-US');

/** Nexus 的「QoS」分頁：無損乙太網路的卡片，下面列出目前的三種政策（和 CLI 的 show 一樣） */
export function nxQosTab(ctx, body) {
  const { dev, state } = ctx;
  body.append(nxLosslessCard(ctx));
  const text = [...showNxClassMap(state, dev), ...showNxPolicy(state, dev, 'qos'), ...showPolicySystem(state, dev)].filter((l) => !l.startsWith('（')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  body.append(h('div', { class: 'card', 'data-card': 'nxq-policies' }, cardHead('目前的政策'),
    note('muted', 'NX-OS 把 QoS 拆成三種政策：type qos（分類，套在進來的埠）、type network-qos（哪個 qos-group 不丟，套在 system qos）、type queuing（出口的佇列與 ECN）。上面的卡片改的就是這幾個政策；名稱、其他的 class 與頻寬請用 CLI。'),
    h('pre', { class: 'api-body mono', text })));
}

/** 無損乙太網路的卡片 */
export function nxLosslessCard(ctx) {
  const { dev, state } = ctx;
  if (!isNexus(dev)) return null;
  const m = nxqSimple(dev), nd = nxNoDrop(dev);
  const linked = dev.ports.filter((p) => !p.mgmt && peerOf(state, dev.id, p.id));
  const dscp = m.dscp ?? 26;
  const rows = linked.map((p) => {
    const pc = dev.sw.ports[p.id], r = pfcOper(state, dev.id, p.id), c = roceCounters(state, dev.id, p.id);
    const g = nxClassify(dev, p.id, dscp).qg, mine = nd[g] != null && r.oper;
    const peer0 = peerOf(state, dev.id, p.id), pd = state.devices[peer0.dev];
    // 對面是伺服器的網路卡：它也要在同一個優先權開 PFC、認得這個優先權（trust dscp），這一段才真的無損
    const hr = pd && !pd.sw && rdmaNics(pd).some((x) => x.id === peer0.port) ? hostRoce(pd, peer0.port) : null;
    const peerBad = mine && hr && !(hr.trust === 'dscp' && hostPrio(hr) === nd[g] && hr.pfc.includes(nd[g]));
    // 狀態的字要短（面板窄的時候只有一百多像素），完整的說明放在滑鼠移上去的提示
    const status = !r.oper ? ['', 'PFC 沒運作', r.why || 'PFC 沒有運作：佇列滿了沒辦法叫上游暫停']
      : nd[g] == null ? ['warn', '沒有分類', `這個埠進來的 RoCE 封包（DSCP ${dscp}）沒有被分到 no-drop 的 qos-group：打開「分類」`]
        : peerBad ? ['warn', '對面不理 pause', `${pd.name} 的 ${peer0.port} 不會照 pause 停下來：網路卡要 trust dscp，而且在 priority ${nd[g]} 開 PFC`]
          : ['on', '無損', '分類、no-drop、PFC 都成立'];
    const peer = peerOf(state, dev.id, p.id), pn = state.devices[peer.dev];
    return h('div', { class: 'trow c-roce' },
      h('b', { class: 'mono', text: p.label, title: `對面：${pn ? pn.name : peer.dev} 的 ${peer.port}` }),
      sel(ctx, () => pc.pfc || 'auto', (v) => { if (v === 'auto') delete pc.pfc; else pc.pfc = v; }, [['auto', 'auto'], ['on', 'on'], ['off', 'off']], { rerender: true }),
      toggle(ctx, () => !!pc.qosIn, (v) => { if (v) { if (!nxqSimple(dev).markPolicy) nxqSetSimple(dev, { dscp }); pc.qosIn = nxqSimple(dev).markPolicy; } else delete pc.qosIn; }, '', { rerender: true, title: '在這個埠套用 type qos 的政策（service-policy type qos input）：把 RoCE 的封包放進 no-drop 的 qos-group' }),
      Object.assign(badge(status[0], status[1]), { title: status[2] }),
      (c.txPause >= 1 || c.rxPause >= 1 || c.drop >= 1 || c.dropIn >= 1 || c.ecn >= 1) && h('span', { class: 'mono muted cnt', text: [c.txPause >= 1 || c.rxPause >= 1 ? `pause 收 ${n0(c.rxPause)} · 送 ${n0(c.txPause)}` : '', c.drop >= 1 || c.dropIn >= 1 ? `丟掉 ${n0(c.drop + c.dropIn)} 個封包` : '', c.ecn >= 1 ? `ECN 標記 ${n0(c.ecn)}` : ''].filter(Boolean).join(' · ') }));
  });
  // 現在這一刻有沒有埠在丟（計數器是累計的，修好之後數字還在，不能拿來判斷）
  const now = ((state.rt || {}).roce || {}).ports || {};
  const anyDrop = linked.some((p) => { const x = now[dev.id + ':' + p.id]; return x && (x.dropIn > 0 || Object.values(x.byQ).some((q) => q.drop > 0)); });
  return h('div', { class: 'card roce', 'data-card': 'roce' },
    cardHead('無損乙太網路（RoCE）', badge(m.cos != null ? 'on' : 'off', m.cos != null ? `priority ${m.cos} 不丟封包` : '沒有 no-drop 的類別')),
    note('muted', 'RDMA 一掉封包就整段重傳。要讓 RoCE 不掉封包，三件事缺一不可：把 RoCE 的封包分到專用的 qos-group（看 DSCP）、那個 qos-group 設成 no-drop、封包進來的每一個埠都開 PFC。再加上 ECN，佇列一開始排隊就先請送端降速，PFC 只當最後一道防線。'),
    grid2(
      field('no-drop 的優先權', sel(ctx, () => (m.cos == null ? '' : String(m.cos)), (v) => nxqSetSimple(dev, { cos: v === '' ? null : +v }), [['', '沒有（全部會丟）'], ...[1, 2, 3, 4, 5, 6].map((k) => [String(k), `priority ${k}`])], { rerender: true }), 'pause pfc-cos：這個優先權的佇列滿了就送 PFC，不丟'),
      field('RoCE 的 DSCP', inp(ctx, () => (m.dscp == null ? '' : String(m.dscp)), (v) => nxqSetSimple(dev, { dscp: v === '' ? null : +v }), { ph: '26', check: isNum(0, 63), rerender: true, w: '90px' }), '分類：這個 DSCP 的封包放進 no-drop 的 qos-group（要在下面的埠打開「分類」）')),
    h('div', { class: 'toggles' },
      toggle(ctx, () => !!m.ecn, (v) => nxqSetSimple(dev, { ecn: v }), 'ECN：佇列超過門檻就在封包上標記，請送端降速（random-detect … ecn）', { rerender: true }),
      toggle(ctx, () => m.wd, (v) => nxqSetSimple(dev, { wd: v }), 'PFC watchdog：某個埠的佇列一直被對面暫停就把它關掉，不讓它往回堵', { rerender: true })),
    m.ecn && grid2(
      field('開始標記（kbytes）', inp(ctx, () => String(m.ecn.min), (v) => nxqSetSimple(dev, { ecn: { min: +v } }), { check: isNum(1, 100000), rerender: true, w: '110px' })),
      field('全部標記（kbytes）', inp(ctx, () => String(m.ecn.max), (v) => nxqSetSimple(dev, { ecn: { max: +v } }), { check: isNum(1, 100000), rerender: true, w: '110px' }))),
    linked.length ? h('div', { class: 'tbl' }, h('div', { class: 'thead c-roce' }, h('span', { text: '埠' }), h('span', { text: 'PFC 模式' }), h('span', { text: '分類' }), h('span', { text: '狀態' })), rows)
      : note('muted', '還沒有接線的埠。'),
    linked.some((p) => (dev.sw.ports[p.id].pfc || 'auto') === 'auto' && !pfcOper(state, dev.id, p.id).oper && m.cos != null) && note('warn', 'PFC 的模式是 auto 的埠要靠 DCBX 和對面協商。伺服器的網路卡通常是手動設定，沒有協商：接伺服器的埠請改成 on。'),
    anyDrop && note('warn', '有埠正在丟 RoCE 的封包：CLI 的 show queuing interface <埠> 可以看是哪一個 qos-group、為什麼。'),
    note('muted', 'CLI：show interface priority-flow-control、show queuing interface ethernet 1/1、show policy-map system、show queuing pfc-queue'));
}

/** GPU 伺服器：每一張 RDMA 網路卡的 QoS（放在「網路設定」那張網路卡的卡片裡） */
/** GPU 伺服器：訓練工作（NCCL）每條連線開幾個 QP。放在第一張 RDMA 網路卡的上面 */
function ncclField(ctx) {
  const { dev, state } = ctx;
  const n = ncclQps(dev), run = (state.rt || {}).roce;
  const sent = ((run && run.flows) || []).filter((f) => f.ok && f.from === dev.id);
  return h('div', { class: 'roce-nic', 'data-nccl': '1' },
    h('div', { class: 'line' }, h('b', { text: '訓練工作（NCCL）' }), sent.length ? badge('on', `${sent.length} 條連線 · ${sent.reduce((a, f) => a + f.qps.length, 0)} 個 QP`) : null),
    grid2(field('每條連線的 QP 數', sel(ctx, () => String(n), (v) => { if (+v === 1) delete dev.nccl; else dev.nccl = { ...(dev.nccl || {}), qps: +v }; }, [1, 2, 4, 8, 16].map((k) => [String(k), k === 1 ? '1（預設）' : String(k)]), { rerender: true }),
      'NCCL_IB_QPS_PER_CONNECTION：每個 QP 的 UDP 來源埠不一樣，交換器的 ECMP 才有東西可以分')));
}
export function hostRoceField(ctx, i) {
  const { dev, state } = ctx;
  if (!rdmaNics(dev).includes(i)) return null;
  if (rdmaNics(dev)[0] === i && (state.rdma || []).some((f) => f.from === dev.id)) return h('div', {}, ncclField(ctx), hostRoceFieldOne(ctx, i));
  return hostRoceFieldOne(ctx, i);
}
function hostRoceFieldOne(ctx, i) {
  const { dev, state } = ctx;
  const r = hostRoce(dev, i.id), prio = hostPrio(r);
  const set = (patch) => { i.roce = { ...ROCE_DEFAULT, ...(i.roce || {}), ...patch }; };
  const c = roceCounters(state, dev.id, i.bind.port || i.id);
  const warn = r.tos === 0 ? 'ToS 是 0：RoCE 的封包沒有標 DSCP，交換器只能把它當成一般流量。'
    : r.trust !== 'dscp' ? 'trust 是 pcp：沒有 VLAN 標籤的封包一律算 priority 0，交換器對 priority ' + (r.tos >> 5) + ' 送的 pause 不會讓 RoCE 停下來。'
      : !r.pfc.includes(prio) ? `RoCE 在 priority ${prio}，但這個優先權沒有開 PFC：收到 pause 不會停。` : '';
  return h('div', { class: 'roce-nic', 'data-roce': i.id },
    h('div', { class: 'line' }, h('b', { text: `RoCE（${mlxName(dev, i.id)}）` }), badge(warn ? 'warn' : 'on', warn ? '還不是無損' : `priority ${prio} · PFC`),
      c.rxPause >= 1 && h('span', { class: 'mono muted', text: `收到 pause ${n0(c.rxPause)} 次` })),
    grid2(
      field('信任 (trust)', seg(ctx, () => r.trust, (v) => set({ trust: v }), [['pcp', 'pcp'], ['dscp', 'dscp']]), 'mlnx_qos --trust'),
      field('PFC 的優先權', sel(ctx, () => (r.pfc.length ? String(r.pfc[0]) : ''), (v) => set({ pfc: v === '' ? [] : [+v] }), [['', '沒有開'], ...[0, 1, 2, 3, 4, 5, 6, 7].map((k) => [String(k), `priority ${k}`])], { rerender: true }), 'mlnx_qos --pfc'),
      field('RoCE 的 ToS', inp(ctx, () => String(r.tos), (v) => set({ tos: +v }), { check: isNum(0, 255), rerender: true, w: '90px' }), `cma_roce_tos：DSCP ${r.tos >> 2}${r.tos & 3 ? ' + ECT' : '，ECN 欄位是 0'}${r.tos === 106 ? '' : '（規範常用 106 = DSCP 26 + ECT）'}`),
      field('ECN（DCQCN）', toggle(ctx, () => r.ecn, (v) => set({ ecn: v }), r.ecn ? '開' : '關', { rerender: true }), '收到 CNP 就降速、看到標記就回 CNP')),
    warn && note('warn', warn));
}
