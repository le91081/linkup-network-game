// NX-OS 的無損乙太網路：show interface priority-flow-control、show queuing interface、show queuing pfc-queue、
// show policy-map [system] type …、show class-map type qos
import { isNexus } from '../engine/mtu.js';
import { pfcOper, nxNoDrop, nxEcn, wdOn, roceCounters, groupOfClass, nqClass, queClass } from '../engine/roce.js';
import { nxqPolicyLines } from '../engine/nxqos.js';

const pad = (s, n) => String(s).padEnd(n);
const rpad = (s, n) => String(s).padStart(n);
const NOT = ['% Invalid command at \'^\' marker.（這是 NX-OS 的指令：Nexus 才有）'];
const long = (label) => label.replace(/^Eth(?=\d)/, 'Ethernet');
const n0 = (v) => Math.round(v || 0);
/** 有線接著、或設定過 PFC / QoS 的實體埠 */
const livePorts = (st, d) => d.ports.filter((p) => !p.mgmt && (st.rt.links[d.id + ':' + p.id] || (d.sw.ports[p.id] && (d.sw.ports[p.id].pfc || d.sw.ports[p.id].qosIn))));
const bmap = (cos) => cos.reduce((a, c) => a | (1 << c), 0).toString(16);

/** show interface priority-flow-control：每個埠的模式、實際有沒有在運作、收送了幾個 pause */
export function showPfc(st, d, only) {
  if (!isNexus(d)) return NOT;
  const o = ['============================================================', 'Port               Mode Oper(VL bmap)  RxPPP      TxPPP     ', '============================================================', ''];
  const notes = [];
  for (const p of only ? [only] : livePorts(st, d)) {
    const r = pfcOper(st, d.id, p.id), c = roceCounters(st, d.id, p.id);
    const mode = { on: 'On', off: 'Off', auto: 'Auto' }[r.mode];
    o.push(`${pad(long(p.label), 18)} ${pad(mode, 4)} ${pad(r.oper ? `On  (${bmap(r.cos)})` : 'Off', 14)} ${pad(n0(c.rxPause), 10)} ${n0(c.txPause)}`);
    if (!r.oper && r.why && r.mode !== 'off' && st.rt.links[d.id + ':' + p.id]) notes.push(`${p.label}：${r.why}`);
  }
  if (o.length === 4) o.push('（沒有連線中的埠）');
  const nd = nxNoDrop(d);
  if (!Object.keys(nd).length) notes.unshift('這台還沒有 no-drop 的類別：PFC 就算在埠上打開也不會運作。system qos 底下要套用有 pause pfc-cos 的 network-qos 政策');
  else notes.unshift(`VL bmap 是有作用的優先權（位元）：${Object.entries(nd).map(([g, c]) => `qos-group ${g} → priority ${c}（0x${(1 << c).toString(16)}）`).join('、')}`);
  return [...o, '', ...notes.map((x) => '（' + x + '）')];
}

/** 這個埠往外送時，各個 qos-group 的佇列怎麼設定：[{ g, bw, prio, ecn }]，來自 type queuing 的政策 */
function queuesOf(d, pid) {
  const q = d.nxq || {}, name = (d.sw.ports[pid] || {}).queOut || (q.sys || {}).que, pol = name && (q.que || {})[name];
  if (!pol) return { name: 'default-out-policy', sys: true, rows: [{ g: 0, bw: 100 }] };
  return { name, sys: !(d.sw.ports[pid] || {}).queOut, rows: pol.map((c) => ({ g: groupOfClass(c.cls), bw: c.bw, prio: c.prio, ecn: c.ecn, wred: c.wred })).filter((r) => r.g != null).sort((a, b) => b.g - a.g) };
}

/** show queuing interface ethernet 1/1：出口每個 qos-group 的佇列與計數器、入口的 PFC */
export function showQueuing(st, d, p) {
  if (!isNexus(d)) return NOT;
  if (!p) return ['% Invalid interface（用法：show queuing interface ethernet 1/1）'];
  const qs = queuesOf(d, p.id), c = roceCounters(st, d.id, p.id), nd = nxNoDrop(d), pf = pfcOper(st, d.id, p.id);
  const seen = Object.keys(c.byQ).map(Number); // 有流量經過的 qos-group
  const rq = seen.find((g) => nd[g] != null) ?? Object.keys(nd).map(Number)[0] ?? seen[0] ?? 0; // RDMA 用的那一個
  const o = ['', 'slot  1', '=======', '', '',
    `Egress Queuing for ${long(p.label)} [${qs.sys ? 'System' : 'Interface'}]`,
    '------------------------------------------------------------------------------',
    'QoS-Group# Bandwidth% PrioLevel                Shape                   QLimit',
    '                                   Min          Max        Units   ',
    '------------------------------------------------------------------------------'];
  for (const r of qs.rows) o.push(`${rpad(r.g, 7)}${rpad(r.prio ? '-' : r.bw ?? '-', 13)}${rpad(r.prio || '-', 10)}           -            -     -            9(D)`);
  const groups = [...new Set([0, ...qs.rows.map((r) => r.g), ...seen])].sort((a, b) => a - b);
  for (const g of groups) {
    const x = c.byQ[g] || { tx: 0, drop: 0, wd: 0 }, row = (label, v) => `|${rpad(label, 26)} |${rpad(v, 16)}|${rpad(0, 16)}|`;
    o.push('+-------------------------------------------------------------+', `|${pad('                              QOS GROUP ' + g, 61)}|`, '+-------------------------------------------------------------+',
      '|                           |  Unicast       |Multicast       |', '+-------------------------------------------------------------+',
      row('Tx Pkts', n0(x.tx)), row('Tx Byts', n0(x.tx * 4178)),
      row('WRED/AFD & Tail Drop Pkts', n0(x.drop)), row('WRED/AFD & Tail Drop Byts', n0(x.drop * 4178)),
      row('Q Depth Byts', 0), row('WD & Tail Drop Pkts', n0(x.wd)));
  }
  o.push('+-------------------------------------------------------------+', '', '',
    `Ingress Queuing for ${long(p.label)}`, '-----------------------------------------------------', 'QoS-Group#                 Pause                     ', '           Buff Size       Pause Th      Resume Th   ', '-----------------------------------------------------');
  const pg = Object.keys(nd).map(Number).sort((a, b) => b - a);
  for (const g of pg) o.push(`${rpad(g, 7)}${rpad('-', 16)}${rpad('-', 14)}${rpad('-', 14)}`);
  if (!pg.length) o.push('（沒有 no-drop 的 qos-group）');
  o.push('-----------------------------------------------------', '', 'PFC Statistics', '------------------------------------------------------------------------------',
    `TxPPP: ${rpad(n0(c.txPause), 20)}, RxPPP: ${rpad(n0(c.rxPause), 20)}`, '------------------------------------------------------------------------------',
    'PFC_COS QOS_Group   TxPause   TxCount     RxPause   RxCount');
  for (const g of pg) o.push(`${rpad(nd[g], 7)}${rpad(g, 10)}  Inactive${rpad(n0(c.txPause), 10)}    Inactive${rpad(n0(c.rxPause), 10)}`);
  o.push('------------------------------------------------------------------------------');
  const notes = [`PFC：模式 ${pf.mode}，${pf.oper ? '運作中' : '沒有運作' + (pf.why ? '（' + pf.why + '）' : '')}`];
  const e = nxEcn(d, p.id, rq), row = qs.rows.find((r) => r.g === rq);
  if (e) notes.push(`qos-group ${rq} 的佇列有開 ECN：超過 ${e.min} ${e.unit || 'kbytes'} 開始標記，到 ${e.max} ${e.unit || 'kbytes'} 全部標記；到目前標記了 ${n0((c.byQ[rq] || {}).ecn)} 個封包`);
  else if (row && row.wred) notes.push(`qos-group ${rq} 的佇列有 random-detect，但少了最後的 ecn：超過門檻是丟掉，不是標記`);
  else notes.push(`qos-group ${rq} 的佇列沒有開 ECN（policy-map type queuing 的 ${queClass(rq)} 底下 random-detect … ecn）：佇列滿了只能靠 PFC，或直接丟`);
  for (const g of seen) if (nd[g] == null && (c.byQ[g].drop || 0) >= 1) notes.push(`qos-group ${g} 不是 no-drop：這個佇列滿了就丟，上面的 Tail Drop 就是這樣來的（計數器是累計的）。RoCE 的封包如果出現在這裡，表示進來的那個埠沒有把它分到 no-drop 的 qos-group`);
  if (c.dropIn >= 1) notes.push(`進來的緩衝區滿了，丟掉 ${n0(c.dropIn)} 個封包：已經送 pause 給上游，但上游沒有停下來`);
  if (c.wd >= 1) notes.push(`PFC watchdog 關掉了這個埠的佇列（對面一直送 pause）：WD & Tail Drop 是被它丟掉的封包`);
  return [...o, ...notes.map((x) => '（' + x + '）')];
}

/** show queuing pfc-queue：PFC watchdog 的設定與每個埠的狀態 */
export function showPfcQueue(st, d) {
  if (!isNexus(d)) return NOT;
  const on = !!(d.nxq || {}).wd;
  const o = ['', '+----------------------------------------------------+', `Global watch-dog interval [${on ? 'Enabled' : 'Disabled'}]`, 'Forced Global watch-dog [Disabled]', '+----------------------------------------------------+', '',
    'Global PFC watchdog configuration details', 'PFC watch-dog poll interval             : 100 ms', 'PFC watch-dog shutdown multiplier       : 1', 'PFC watch-dog auto-restore multiplier   : 10', 'PFC watch-dog fixed-restore multiplier  : 0', '',
    '+------------------------------------------------------------------+', '|   Port                PFC Watchdog (VL bmap)   State (Shutdown)  |', '+------------------------------------------------------------------+'];
  const run = (st.rt.roce || {}).ports || {};
  for (const p of livePorts(st, d)) {
    const r = pfcOper(st, d.id, p.id);
    if (!r.oper) continue;
    const shut = (run[d.id + ':' + p.id] || {}).wdShut || [];
    o.push(`   ${pad(long(p.label), 20)}${pad(wdOn(d, p.id) ? `Enabled (0x${bmap(r.cos)})` : 'Disabled', 25)}${[0, 1, 2, 3, 4, 5, 6, 7].map((k) => (shut.includes(k) ? 'Y' : '-')).join(' ')}`);
  }
  if (!on) o.push('', '（watchdog 沒有打開：對面的網路卡故障、一直送 pause 的時候，這個埠的佇列會永遠停住，再一路往回暫停上游。設定模式下 priority-flow-control watch-dog-interval on）');
  return o;
}

const TITLE = { qos: 'qos', nq: 'network-qos', que: 'queuing' };
const head = (kind) => [`  Type ${TITLE[kind]} policy-maps`, '  ' + '='.repeat(18 + TITLE[kind].length), ''];
/** 一個政策印出來的樣子（network-qos 會多一行 match qos-group） */
function policyBlock(d, kind, name) {
  const lines = nxqPolicyLines(d, kind, name).map((l) => {
    const m = kind === 'nq' && l.match(/^ {2}class type network-qos (\S+)$/);
    return m ? [l, `    match qos-group ${groupOfClass(m[1])}`] : [l];
  }).flat();
  return [`  policy-map type ${TITLE[kind]} ${name}`, ...lines.map((l) => '  ' + l), ''];
}
/** show policy-map type qos | network-qos | queuing [名稱] */
export function showNxPolicy(st, d, kind, name) {
  if (!isNexus(d)) return NOT;
  const all = Object.keys((d.nxq || {})[kind] || {});
  if (name && !all.includes(name)) return [`% policy-map ${name} 不存在`];
  if (!all.length) return [...head(kind), `（還沒有 type ${TITLE[kind]} 的政策）`];
  return [...head(kind), ...(name ? [name] : all).flatMap((n) => policyBlock(d, kind, n))];
}
/** show policy-map system [type network-qos | type queuing]：整台交換器套用的政策 */
export function showPolicySystem(st, d, kind) {
  if (!isNexus(d)) return NOT;
  const s = (d.nxq || {}).sys || {}, o = [];
  if (!kind || kind === 'nq') {
    o.push(...head('nq'));
    if (s.nq) o.push(...policyBlock(d, 'nq', s.nq));
    else o.push('  policy-map type network-qos default-nq-policy', `    class type network-qos ${nqClass(0)}`, '      match qos-group 0', '      mtu 1500', '', '（套用的是系統預設的政策：沒有任何 qos-group 是 no-drop。system qos → service-policy type network-qos <政策>）', '');
  }
  if (!kind || kind === 'que') {
    o.push('  Service-policy output:   ' + (s.que || 'default-out-policy'), '');
    if (s.que) o.push(...policyBlock(d, 'que', s.que));
    else o.push('  policy-map type queuing default-out-policy', `    class type queuing ${queClass(0)}`, '      bandwidth remaining percent 100', '');
  }
  if (!kind && s.qos) o.push('  Service-policy (qos) input:   ' + s.qos, '', ...policyBlock(d, 'qos', s.qos));
  return o;
}
/** show class-map type qos */
export function showNxClassMap(st, d) {
  if (!isNexus(d)) return NOT;
  const all = Object.entries((d.nxq || {}).cmaps || {});
  const o = ['', '  Type qos class-maps', '  ===================', ''];
  if (!all.length) return [...o, '（還沒有 class-map type qos）'];
  for (const [name, m] of all) {
    o.push(`    class-map type qos match-${m.any ? 'any' : 'all'} ${name}`);
    if ((m.dscp || []).length) o.push(`      match dscp ${m.dscp.join(',')}`);
    if ((m.cos || []).length) o.push(`      match cos ${m.cos.join(',')}`);
    o.push('');
  }
  return o;
}
