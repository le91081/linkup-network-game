// NX-OS 的 QoS 指令（無損乙太網路、RoCEv2 用）：
//   class-map type qos、policy-map type qos / network-qos / queuing、system qos、埠上的 priority-flow-control。
// 設定存在 d.nxq 與交換埠上（格式見 roce.js）。這裡是 CLI 的指令表與 running-config 的輸出，由 ios.js 接進去。
//
// NX-OS 把 QoS 拆成三種政策，各管一件事：
//   type qos          分類：看 DSCP / CoS，把封包放進某一個 qos-group（套在進來的埠，或 system qos）
//   type network-qos  整台交換器的行為：哪一個 qos-group 不丟（pause pfc-cos）、MTU（只能套在 system qos）
//   type queuing      出口的佇列：頻寬、優先、WRED 與 ECN（套在 system qos 或某一個埠的 output）
import { isNexus } from './mtu.js';
import { parseDscp } from './qos.js';
import { groupOfClass } from './roce.js';

export const NXQ_PROMPT = {
  nxcmap: '(config-cmap-qos)#', nxpqos: '(config-pmap-qos)#', nxpqosc: '(config-pmap-c-qos)#', nxpnq: '(config-pmap-nqos)#', nxpnqc: '(config-pmap-nqos-c)#',
  nxpque: '(config-pmap-que)#', nxpquec: '(config-pmap-c-que)#', sysqos: '(config-sys-qos)#',
};
export const NXQ_HELP = {
  nxcmap: ['match dscp <0-63 | af31 | cs3 …>（可以一次寫好幾個）', 'match cos <0-7>'],
  nxpqos: ['class <class-map 名稱> | class class-default'],
  nxpqosc: ['set qos-group <0-7>（這一類的封包放進哪一個 qos-group）'],
  nxpnq: ['class type network-qos c-8q-nq<1-7> | c-8q-nq-default（內建的類別，一個 qos-group 一個）'],
  nxpnqc: ['pause pfc-cos <0-7>（這個 qos-group 不丟封包：滿了就用這個優先權的 PFC 叫上游暫停）', 'mtu <1500-9216>'],
  nxpque: ['class type queuing c-out-8q-q<1-7> | c-out-8q-q-default（內建的類別，一個 qos-group 一個佇列）'],
  nxpquec: ['bandwidth remaining percent <n>', 'priority level <1-7>（嚴格優先，給 CNP 用）', 'random-detect minimum-threshold <n> kbytes maximum-threshold <n> kbytes drop-probability <n> weight <n> ecn（佇列到門檻就標記 ECN，不丟）'],
  sysqos: ['service-policy type network-qos <政策>', 'service-policy type queuing output <政策>', 'service-policy type qos input <政策>'],
};
/** 巢狀的子模式：exit 回到上一層 */
export const NXQ_UP = {
  nxpqosc: ['nxpqos', (c) => ({ pm: c.pm })], nxpnqc: ['nxpnq', (c) => ({ pm: c.pm })], nxpquec: ['nxpque', (c) => ({ pm: c.pm })],
};
const KIND = { qos: 'qos', 'network-qos': 'nq', queuing: 'que' };
const MODE = { qos: 'nxpqos', nq: 'nxpnq', que: 'nxpque' };
const NQ_NAMES = 'c-8q-nq-default、c-8q-nq1 – c-8q-nq7', QUE_NAMES = 'c-out-8q-q-default、c-out-8q-q1 – c-out-8q-q7';

/** 交換埠上有沒有這裡管的設定（running-config 要不要印出這個埠） */
export const nxqPortSet = (pc) => !!(pc && (pc.pfc || pc.qosIn || pc.queOut || pc.pfcWd));
export function nxqPortLines(pc) {
  const o = [];
  if (pc.pfc) o.push(` priority-flow-control mode ${pc.pfc}`);
  if (pc.pfcWd === 'off') o.push(' priority-flow-control watch-dog-interval off');
  if (pc.qosIn) o.push(` service-policy type qos input ${pc.qosIn}`);
  if (pc.queOut) o.push(` service-policy type queuing output ${pc.queOut}`);
  return o;
}
const wredLine = (w, ecn) => `random-detect minimum-threshold ${w.min} ${w.unit || 'kbytes'} maximum-threshold ${w.max} ${w.unit || 'kbytes'} drop-probability ${w.prob ?? 10} weight ${w.weight ?? 0}${ecn ? ' ecn' : ''}`;
/** 一個政策的內容（running-config 與 show policy-map 共用） */
export function nxqPolicyLines(d, kind, name) {
  const q = d.nxq || {}, o = [];
  if (kind === 'qos') {
    for (const c of (q.qos || {})[name] || []) { o.push(`  class ${c.cls}`); if (c.qg != null) o.push(`    set qos-group ${c.qg}`); }
  } else if (kind === 'nq') {
    for (const c of (q.nq || {})[name] || []) { o.push(`  class type network-qos ${c.cls}`); if (c.pfc != null) o.push(`    pause pfc-cos ${c.pfc}`); if (c.mtu) o.push(`    mtu ${c.mtu}`); }
  } else {
    for (const c of (q.que || {})[name] || []) {
      o.push(`  class type queuing ${c.cls}`);
      if (c.prio) o.push(`    priority level ${c.prio}`);
      if (c.bw != null) o.push(`    bandwidth remaining percent ${c.bw}`);
      if (c.ecn) o.push('    ' + wredLine(c.ecn, true)); else if (c.wred) o.push('    ' + wredLine(c.wred, false));
    }
  }
  return o;
}
/** running-config 裡的這一段（NX-OS 的順序：class-map、type qos、type queuing、type network-qos、system qos） */
export function nxqLines(d) {
  const q = d.nxq;
  if (!q) return [];
  const o = [];
  for (const [name, m] of Object.entries(q.cmaps || {})) {
    o.push(`class-map type qos match-${m.any ? 'any' : 'all'} ${name}`);
    if ((m.dscp || []).length) o.push(`  match dscp ${m.dscp.join(',')}`);
    if ((m.cos || []).length) o.push(`  match cos ${m.cos.join(',')}`);
  }
  for (const [kind, word] of [['qos', 'qos'], ['que', 'queuing'], ['nq', 'network-qos']]) {
    for (const name of Object.keys(q[kind] || {})) o.push(`policy-map type ${word} ${name}`, ...nxqPolicyLines(d, kind, name));
  }
  const s = q.sys || {};
  if (s.qos || s.que || s.nq) {
    o.push('system qos');
    if (s.qos) o.push(`  service-policy type qos input ${s.qos}`);
    if (s.que) o.push(`  service-policy type queuing output ${s.que}`);
    if (s.nq) o.push(`  service-policy type network-qos ${s.nq}`);
  }
  if (q.wd) o.push('priority-flow-control watch-dog-interval on');
  if (o.length) o.push('!');
  return o;
}

/**
 * 指令表。h = { dev, err, enter, S, each }（ios.js 的工作階段給的）
 * 回傳 { config: 全域模式的指令, ifc: 介面模式的指令, sub: { 模式: 指令 }, cmap, pmap }
 */
export function nxqCommands(h) {
  const { dev, err, enter, S, each } = h;
  const need = () => (isNexus(dev()) ? null : err('% Invalid input detected：這是 NX-OS 的寫法（Nexus）。IOS 的 class-map / policy-map 不分 type'));
  const q = () => { const d = dev(); d.nxq ||= {}; for (const k of ['cmaps', 'qos', 'nq', 'que', 'sys']) d.nxq[k] ||= {}; return d.nxq; };
  const ports = () => Object.values((dev().sw || {}).ports || {});
  const usedBy = (kind, name) => {
    const s = (dev().nxq || {}).sys || {};
    if (kind === 'nq') return s.nq === name ? 'system qos' : '';
    if (kind === 'que') return s.que === name ? 'system qos' : ports().some((pc) => pc.queOut === name) ? '介面' : '';
    return s.qos === name ? 'system qos' : ports().some((pc) => pc.qosIn === name) ? '介面' : '';
  };
  const num = (v, lo, hi) => (/^\d+$/.test(String(v)) && +v >= lo && +v <= hi ? +v : null);
  const list = (v, parse) => String(v).split(/[\s,]+/).filter(Boolean).map(parse);

  const cmap = (rest) => {
    const e = need(); if (e) return e;
    const t = String(rest).trim().split(/\s+/), any = /^match-any$/i.test(t[0]), all = /^match-all$/i.test(t[0]);
    const name = any || all ? t[1] : t[0];
    if (!name) return err('用法：class-map type qos [match-any | match-all] <名稱>');
    if (/^class-default$/i.test(name) || groupOfClass(name) != null) return err(`% ${name} 是系統內建的 class，不能重新定義`);
    const m = (q().cmaps[name] ||= { any: false, dscp: [], cos: [] });
    if (any || all) m.any = any;
    enter('nxcmap', name);
    return undefined;
  };
  const pmap = (kind, name) => {
    const e = need(); if (e) return e;
    if (/^default-/i.test(name)) return err(`% ${name} 是系統預設的政策，不能修改（另外建一個再套用）`);
    q()[kind][name] ||= [];
    enter(MODE[kind], { pm: name });
    return undefined;
  };
  const noPmap = (kind, name) => {
    const e = need(); if (e) return e;
    if (!((dev().nxq || {})[kind] || {})[name]) return err(`% policy-map ${name} 不存在`);
    const u = usedBy(kind, name);
    if (u) return err(`% Policy-map ${name} is in use（還套用在${u}上，先 no service-policy）`);
    delete dev().nxq[kind][name];
    return undefined;
  };
  /** 進入政策裡的某一個 class（沒有就加進去；class-default 永遠排最後） */
  const cls = (kind, name) => {
    const pol = q()[kind][S.cur.pm];
    let c = pol.find((x) => x.cls.toLowerCase() === name.toLowerCase());
    if (!c) {
      c = { cls: name };
      const at = pol.findIndex((x) => /^class-default$/i.test(x.cls));
      if (at >= 0 && !/^class-default$/i.test(name)) pol.splice(at, 0, c); else pol.push(c);
    }
    enter(MODE[kind] + 'c', { pm: S.cur.pm, cls: c.cls });
    return undefined;
  };
  const cur = (kind) => q()[kind][S.cur.pm].find((x) => x.cls === S.cur.cls);
  const sysSet = (key, kind, name) => {
    if (!q()[kind][name]) return err(`% policy-map ${name} 不存在（先建立 policy-map type ${Object.keys(KIND).find((k) => KIND[k] === kind)} ${name}）`);
    q().sys[key] = name;
    return undefined;
  };
  const onPort = (fn) => { const e = need(); if (e) return e; return each((t) => (t.pc && !t.po ? fn(t.pc, t) : err(`% ${t.name} 不是實體的連接埠：PFC 與 QoS 的政策設在 Ethernet 的埠上`))); };

  const config = [
    ['class-map type qos <...>', ([rest]) => cmap(rest)],
    ['no class-map type qos <...>', ([rest]) => {
      const e = need(); if (e) return e;
      const name = String(rest).trim().split(/\s+/).pop(), n = dev().nxq || {};
      if (!(n.cmaps || {})[name]) return err(`% class-map ${name} 不存在`);
      const user = Object.entries(n.qos || {}).find(([, pol]) => pol.some((c) => c.cls === name));
      if (user) return err(`% class-map ${name} is in use（policy-map type qos ${user[0]} 還在用它）`);
      delete n.cmaps[name];
      return undefined;
    }],
    ['policy-map type qos <name>', ([n]) => pmap('qos', n)],
    ['policy-map type network-qos <name>', ([n]) => pmap('nq', n)],
    ['policy-map type queuing <name>', ([n]) => pmap('que', n)],
    ['no policy-map type qos <name>', ([n]) => noPmap('qos', n)],
    ['no policy-map type network-qos <name>', ([n]) => noPmap('nq', n)],
    ['no policy-map type queuing <name>', ([n]) => noPmap('que', n)],
    ['system qos', () => { const e = need(); if (e) return e; q(); enter('sysqos', null); return undefined; }],
    ['priority-flow-control watch-dog-interval <v>', ([v]) => {
      const e = need(); if (e) return e;
      if (!/^(on|off)$/i.test(v)) return err('用法：priority-flow-control watch-dog-interval on | off');
      if (/^on$/i.test(v)) q().wd = true; else delete q().wd;
      return undefined;
    }],
    ['no priority-flow-control watch-dog-interval [...]', () => { if (dev().nxq) delete dev().nxq.wd; return undefined; }],
  ];

  const ifc = [
    ['priority-flow-control mode <m>', ([m]) => {
      const v = ['on', 'off', 'auto'].find((x) => x === m.toLowerCase());
      if (!v) return err('用法：priority-flow-control mode on | off | auto');
      return onPort((pc) => { if (v === 'auto') delete pc.pfc; else pc.pfc = v; });
    }],
    ['no priority-flow-control mode [...]', () => onPort((pc) => { delete pc.pfc; })],
    ['priority-flow-control watch-dog-interval <v>', ([v]) => (/^(on|off)$/i.test(v) ? onPort((pc) => { if (/^off$/i.test(v)) pc.pfcWd = 'off'; else delete pc.pfcWd; }) : err('用法：priority-flow-control watch-dog-interval on | off'))],
    ['no priority-flow-control watch-dog-interval [...]', () => onPort((pc) => { delete pc.pfcWd; })],
    ['service-policy type qos input <name>', ([n]) => (!((dev().nxq || {}).qos || {})[n] ? (need() || err(`% policy-map ${n} 不存在（先建立 policy-map type qos ${n}）`)) : onPort((pc) => { pc.qosIn = n; }))],
    ['service-policy type qos output <name>', () => need() || err('% 這個模擬只支援 input：分類是在封包進來的時候做的')],
    ['no service-policy type qos input [...]', () => onPort((pc) => { delete pc.qosIn; })],
    ['service-policy type queuing output <name>', ([n]) => (!((dev().nxq || {}).que || {})[n] ? (need() || err(`% policy-map ${n} 不存在（先建立 policy-map type queuing ${n}）`)) : onPort((pc) => { pc.queOut = n; }))],
    ['no service-policy type queuing output [...]', () => onPort((pc) => { delete pc.queOut; })],
    ['service-policy type network-qos <name>', () => need() || err('% network-qos 的政策是整台交換器的行為，只能套在 system qos 底下')],
  ];

  const sub = {
    nxcmap: [
      ['match dscp <...>', ([v]) => {
        const vals = list(v, parseDscp);
        if (!vals.length || vals.some((x) => x == null)) return err('用法：match dscp <0-63 | af31 | cs3 | ef …>（可以用逗號或空白一次寫好幾個）');
        const m = q().cmaps[S.cur];
        m.dscp = [...new Set([...(m.dscp || []), ...vals])].sort((a, b) => a - b);
        return undefined;
      }],
      ['no match dscp [...]', ([v]) => { const m = q().cmaps[S.cur], del = v ? list(v, parseDscp) : null; m.dscp = del ? (m.dscp || []).filter((x) => !del.includes(x)) : []; return undefined; }],
      ['match cos <...>', ([v]) => {
        const vals = list(v, (x) => num(x, 0, 7));
        if (!vals.length || vals.some((x) => x == null)) return err('用法：match cos <0-7>');
        const m = q().cmaps[S.cur];
        m.cos = [...new Set([...(m.cos || []), ...vals])].sort((a, b) => a - b);
        return undefined;
      }],
      ['no match cos [...]', ([v]) => { const m = q().cmaps[S.cur], del = v ? list(v, (x) => num(x, 0, 7)) : null; m.cos = del ? (m.cos || []).filter((x) => !del.includes(x)) : []; return undefined; }],
      ['match <...>', () => err('% 這個模擬的 class-map type qos 只支援 match dscp 與 match cos')],
    ],
    nxpqos: [
      ['class type qos <name>', ([n]) => (/^class-default$/i.test(n) || q().cmaps[n] ? cls('qos', n) : err(`% class-map ${n} 不存在（先建立 class-map type qos ${n}）`))],
      ['class <name>', ([n]) => (/^class-default$/i.test(n) || q().cmaps[n] ? cls('qos', n) : err(`% class-map ${n} 不存在（先建立 class-map type qos ${n}）`))],
      ['no class <...>', ([r]) => { const n = String(r).trim().split(/\s+/).pop(), pol = q().qos[S.cur.pm], at = pol.findIndex((x) => x.cls === n); if (at < 0) return err(`% 政策裡沒有 class ${n}`); pol.splice(at, 1); return undefined; }],
    ],
    nxpqosc: [
      ['set qos-group <n>', ([n]) => (num(n, 0, 7) == null ? err('用法：set qos-group <0-7>') : void (cur('qos').qg = +n))],
      ['no set qos-group [...]', () => { delete cur('qos').qg; }],
      ['set <...>', () => err('% 這個模擬的 type qos 政策只支援 set qos-group（把封包放進哪一個 qos-group）')],
    ],
    nxpnq: [
      ['class type network-qos <name>', ([n]) => (groupOfClass(n) != null && /nq/i.test(n) ? cls('nq', n.toLowerCase()) : err(`% 找不到 class-map type network-qos ${n}（內建的是 ${NQ_NAMES}，數字就是 qos-group）`))],
      ['class <...>', () => err(`% network-qos 的政策要寫 class type network-qos <名稱>（${NQ_NAMES}）`)],
      ['no class type network-qos <name>', ([n]) => { const pol = q().nq[S.cur.pm], at = pol.findIndex((x) => x.cls === n.toLowerCase()); if (at < 0) return err(`% 政策裡沒有 class ${n}`); pol.splice(at, 1); return undefined; }],
    ],
    nxpnqc: [
      ['pause pfc-cos <n>', ([n]) => (num(n, 0, 7) == null ? err('用法：pause pfc-cos <0-7>') : void (cur('nq').pfc = +n))],
      ['pause no-drop', () => err('% Nexus 9000 的寫法是 pause pfc-cos <0-7>（no-drop 是 Nexus 5000 / 7000 的寫法）')],
      ['no pause [...]', () => { delete cur('nq').pfc; }],
      ['mtu <n>', ([n]) => (num(n, 1500, 9216) == null ? err('用法：mtu <1500-9216>') : void (cur('nq').mtu = +n))],
      ['no mtu [...]', () => { delete cur('nq').mtu; }],
    ],
    nxpque: [
      ['class type queuing <name>', ([n]) => (groupOfClass(n) != null && /out/i.test(n) ? cls('que', n.toLowerCase()) : err(`% 找不到 class-map type queuing ${n}（內建的是 ${QUE_NAMES}，數字就是 qos-group）`))],
      ['class <...>', () => err(`% queuing 的政策要寫 class type queuing <名稱>（${QUE_NAMES}）`)],
      ['no class type queuing <name>', ([n]) => { const pol = q().que[S.cur.pm], at = pol.findIndex((x) => x.cls === n.toLowerCase()); if (at < 0) return err(`% 政策裡沒有 class ${n}`); pol.splice(at, 1); return undefined; }],
    ],
    nxpquec: [
      ['bandwidth remaining percent <n>', ([n]) => (num(n, 0, 100) == null ? err('用法：bandwidth remaining percent <0-100>') : void (cur('que').bw = +n))],
      ['bandwidth percent <n>', ([n]) => (num(n, 0, 100) == null ? err('用法：bandwidth percent <0-100>') : void (cur('que').bw = +n))],
      ['no bandwidth [...]', () => { delete cur('que').bw; }],
      ['priority level <n>', ([n]) => (num(n, 1, 7) == null ? err('用法：priority level <1-7>') : void (cur('que').prio = +n))],
      ['priority', () => { cur('que').prio = 1; }],
      ['no priority [...]', () => { delete cur('que').prio; }],
      ['random-detect <...>', ([rest]) => {
        const t = String(rest).trim().toLowerCase().split(/\s+/), after = (k) => { const i = t.indexOf(k); return i >= 0 ? t[i + 1] : null; };
        const min = num(after('minimum-threshold'), 1, 100000000), max = num(after('maximum-threshold'), 1, 100000000);
        const USAGE = '用法：random-detect minimum-threshold <n> kbytes maximum-threshold <n> kbytes drop-probability <0-100> weight <0-15> ecn';
        if (min == null || max == null) return err(USAGE);
        const unit = t[t.indexOf('minimum-threshold') + 2];
        if (!/^(bytes|kbytes|mbytes|packets)$/.test(unit || '')) return err(USAGE + '（門檻後面要有單位）');
        if (min > max) return err('% minimum-threshold 不能比 maximum-threshold 大');
        const w = { min, max, unit, prob: num(after('drop-probability'), 0, 100) ?? 10, weight: num(after('weight'), 0, 15) ?? 0 }, c = cur('que');
        if (t.includes('ecn')) { c.ecn = w; delete c.wred; } else { c.wred = w; delete c.ecn; }
        return undefined;
      }],
      ['no random-detect [...]', () => { const c = cur('que'); delete c.ecn; delete c.wred; }],
    ],
    sysqos: [
      ['service-policy type network-qos <name>', ([n]) => sysSet('nq', 'nq', n)],
      ['service-policy type queuing output <name>', ([n]) => sysSet('que', 'que', n)],
      ['service-policy type queuing input <name>', () => err('% 這個模擬只支援 output 的佇列政策')],
      ['service-policy type qos input <name>', ([n]) => sysSet('qos', 'qos', n)],
      ['no service-policy type network-qos [...]', () => { delete q().sys.nq; }],
      ['no service-policy type queuing output [...]', () => { delete q().sys.que; }],
      ['no service-policy type qos input [...]', () => { delete q().sys.qos; }],
      ['service-policy <...>', () => err('用法：service-policy type network-qos <政策> | type queuing output <政策> | type qos input <政策>')],
    ],
  };
  return { config, ifc, sub, cmap, pmap };
}

// ───────────────────────── 圖形介面用的簡化視圖 ─────────────────────────
// 圖形介面只呈現最常見的那一種設定（一個 no-drop 的類別給 RoCE），讀寫的還是上面那三種政策：
// 已經用 CLI 建好的政策會沿用（改的是 system qos 套用的那一個），沒有才建立 QOS_NETWORK / QOS_MARKING / QOS_EGRESS。
const ensure = (d) => { d.nxq ||= {}; for (const k of ['cmaps', 'qos', 'nq', 'que', 'sys']) d.nxq[k] ||= {}; return d.nxq; };
/** 分類用的 type qos 政策叫什麼（system qos 的、某個埠上的，或已經建好的第一個） */
export function nxqMarkPolicy(d) {
  const q = d.nxq || {}, ports = Object.values((d.sw || {}).ports || {});
  return (q.sys || {}).qos || (ports.find((pc) => pc.qosIn) || {}).qosIn || Object.keys(q.qos || {})[0] || '';
}
/** 目前的設定整理成：{ cos, qg, dscp, markPolicy, ecn, wd }（沒有設定的是 null） */
export function nxqSimple(d) {
  const q = d.nxq || {}, s = q.sys || {};
  const nd = ((q.nq || {})[s.nq] || []).find((c) => c.pfc != null);
  const qg = nd ? groupOfClass(nd.cls) : null;
  const mark = nxqMarkPolicy(d), mc = ((q.qos || {})[mark] || []).find((c) => (q.cmaps || {})[c.cls] && ((q.cmaps[c.cls].dscp || []).length) && (qg == null || +c.qg === qg));
  const que = ((q.que || {})[s.que] || []).find((c) => groupOfClass(c.cls) === (qg ?? (mc ? +mc.qg : 3)));
  return { cos: nd ? +nd.pfc : null, qg, dscp: mc ? q.cmaps[mc.cls].dscp[0] : null, markCls: mc ? mc.cls : '', markQg: mc ? +mc.qg : null, markPolicy: mark, ecn: que && que.ecn ? que.ecn : null, wd: !!q.wd };
}
/** 寫回去。patch：{ cos: 數字 | null }、{ dscp: 數字 | null }、{ ecn: true | false | { min, max } }、{ wd } */
export function nxqSetSimple(d, patch) {
  const q = ensure(d), cur = nxqSimple(d);
  if ('cos' in patch) {
    const name = q.sys.nq || Object.keys(q.nq)[0] || 'QOS_NETWORK', pol = (q.nq[name] ||= []);
    for (const c of pol) delete c.pfc;
    if (patch.cos != null) {
      const cls = `c-8q-nq${patch.cos || 3}`;
      let c = pol.find((x) => x.cls === cls);
      if (!c) { c = { cls, mtu: 9216 }; pol.push(c); }
      c.pfc = +patch.cos;
      q.sys.nq = name;
    }
  }
  const qg = nxqSimple(d).qg ?? 3;
  if ('dscp' in patch) {
    const name = cur.markPolicy || 'QOS_MARKING', pol = (q.qos[name] ||= []), cls = cur.markCls || 'RDMA';
    if (patch.dscp == null) { const at = pol.findIndex((c) => c.cls === cls); if (at >= 0) pol.splice(at, 1); }
    else {
      (q.cmaps[cls] ||= { any: false, dscp: [], cos: [] }).dscp = [+patch.dscp];
      let c = pol.find((x) => x.cls === cls);
      if (!c) { c = { cls }; pol.unshift(c); }
      c.qg = qg;
    }
  }
  if ('cos' in patch && patch.cos != null) { const m = nxqSimple(d); if (m.markCls) for (const c of q.qos[m.markPolicy] || []) if (c.cls === m.markCls) c.qg = qg; }
  if ('ecn' in patch) {
    const name = q.sys.que || Object.keys(q.que)[0] || 'QOS_EGRESS', pol = (q.que[name] ||= []), cls = `c-out-8q-q${qg}`;
    let c = pol.find((x) => x.cls === cls);
    if (patch.ecn) {
      if (!c) { c = { cls, bw: 50 }; pol.unshift(c); }
      if (!pol.some((x) => x.cls === 'c-out-8q-q-default')) pol.push({ cls: 'c-out-8q-q-default', bw: 50 });
      c.ecn = { min: 150, max: 3000, unit: 'kbytes', prob: 7, weight: 0, ...(c.ecn || {}), ...(typeof patch.ecn === 'object' ? patch.ecn : {}) };
      delete c.wred;
      q.sys.que = name;
    } else if (c) delete c.ecn;
  }
  if ('wd' in patch) { if (patch.wd) q.wd = true; else delete q.wd; }
}
