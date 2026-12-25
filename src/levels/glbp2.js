// 第八章補充：GLBP 的權重 —— weighted 依比例分配主機、weighting track 與門檻（上行斷了就不再轉送）
import { makeDevice as D, makeState, cloneState } from '../engine/model.js';
import { iosSession } from '../engine/ios.js';
import { recompute, transact } from '../engine/sim.js';
import { dev } from './util.js';

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
function fresh(s) {
  delete s.dyn; delete s.rt; s.clock = 0;
  for (const d of Object.values(s.devices)) delete d.rt;
  return s;
}
const PCS = [1, 2, 3, 4, 5, 6];
/** 每台電腦經過哪一台（R1 / R2），連不上的寫原因 */
function viaOf(s) {
  const out = {};
  for (const n of PCS) {
    const r = transact(s, 'pc' + n, { proto: 'tcp', dst: dev(s, 'srv').ifaces[0].rt.ip, dport: 443, quiet: true });
    out['PC-' + n] = r.ok ? ((r.l3.find((h) => h.dev === 'r1' || h.dev === 'r2') || {}).dev || '?').toUpperCase() : '不通：' + r.reason;
  }
  return out;
}

export const LEVELS111 = [
  {
    id: 'l218', chapter: 8, title: '一條快、一條慢，GLBP 卻平均分', subtitle: 'GLBP 的權重：weighted、weighting track 與 lower / upper 門檻', tags: ['GLBP', 'FHRP', '負載平衡', '備援', 'IP SLA'],
    brief: '分公司的閘道是 R1、R2 組成的 GLBP（虛擬 IP 10.20.0.1）。R1 接的是 300 Mbps 的專線，R2 接的是 100 Mbps 的備援線路，可是 GLBP 用 round-robin，一半的電腦擠在慢的那條上。更糟的是上週 R1 的專線斷了：R1 還活著、照樣替分到它那裡的電腦轉送，那些人整個上午都連不上總部。請讓兩台照 3：1 分擔，而且任何一台的上行斷了，它就不再收流量。',
    given: [
      ['R1', 'Gi0/0/1 10.20.0.2/24 · 上行 Gi0/0/0 10.0.1.2/30（300 Mbps 專線）· 靜態預設路由指向總部'],
      ['R2', 'Gi0/0/1 10.20.0.3/24 · 上行 Gi0/0/0 10.0.2.2/30（100 Mbps 備援線路）· 靜態預設路由指向總部'],
      ['GLBP', 'group 1，虛擬 IP 10.20.0.1，R1 priority 110（AVG）、兩台 preempt'],
      ['電腦', 'PC-1 ～ PC-6，預設閘道 10.20.0.1；總部的伺服器 10.99.0.10（HTTPS）'],
    ],
    learn: [
      { t: 'weighted', d: 'glbp 1 load-balancing weighted：AVG 照每台 AVF 的權重比例發虛擬 MAC。權重預設 100，用 glbp 1 weighting <最大值> 設定：R1 150、R2 50，大約四分之三的主機拿到 R1 的 MAC。權重是 GLBP 自己的，和決定 AVG 的 priority 無關。' },
      { t: 'priority 的 track 救不了 AVF', d: '一般的 glbp 1 track 只扣 priority，影響的是誰當 AVG（誰回答 ARP）；已經拿到 R1 虛擬 MAC 的主機，還是把封包送給 R1。R1 的上行斷了，它沒有別的路，封包就被丟掉 —— 這就是上週的事。' },
      { t: 'weighting track 與門檻', d: 'glbp 1 weighting track <物件> decrement <n>：物件 Down 時扣權重。glbp 1 weighting 150 lower 100 upper 140：權重掉到 lower 以下，這台就不再轉送自己的虛擬 MAC，交給別的 AVF（拿到這個 MAC 的主機不用重新問 ARP）；回到 upper 以上才拿回來（中間留一段，避免上行時好時壞時來回切換）。門檻沒設的話 lower 預設是 1，扣一點點根本不會觸發。' },
      { t: '怎麼看', d: 'show glbp：Weighting 150 (configured 150), thresholds: lower 100, upper 140，以及每個 Forwarder 現在由誰轉送（Active is local / Listen）。track 1 interface GigabitEthernet0/0/0 line-protocol 追蹤上行。' },
    ],
    setup() {
      const s = makeState([
        D('isr4331', 'r0', { name: '總部路由器', host: 'HQ-RT', pos: [0, -8] }),
        D('isr4331', 'r1', { name: 'R1', pos: [-5, -4] }), D('isr4331', 'r2', { name: 'R2', pos: [5, -4] }),
        D('sw8', 'sw', { name: 'SW-Branch', pos: [0, 0] }),
        D('tower', 'srv', { name: '總部的伺服器', pos: [7, -8], ip: '10.99.0.10', gw: '10.99.0.1', services: [{ proto: 'tcp', port: 443, name: 'HTTPS' }] }),
        ...PCS.map((n) => D('pc', 'pc' + n, { name: 'PC-' + n, pos: [-8.5 + (n - 1) * 3.4, 5], ip: '10.20.0.' + (10 + n), gw: '10.20.0.1' })),
      ], [['r0:Gi0/0/0', 'r1:Gi0/0/0'], ['r0:Gi0/0/1', 'r2:Gi0/0/0'], ['r0:Gi0/0/2', 'srv:eth0'], ['r1:Gi0/0/1', 'sw:1'], ['r2:Gi0/0/1', 'sw:2'],
        ...PCS.map((n) => ['pc' + n + ':eth0', 'sw:' + (2 + n)])]);
      recompute(s);
      typeIn(s, 'r0', ['enable', 'configure terminal', 'interface Gi0/0/0', 'ip address 10.0.1.1 255.255.255.252', 'no shutdown', 'interface Gi0/0/1', 'ip address 10.0.2.1 255.255.255.252', 'no shutdown',
        'interface Gi0/0/2', 'ip address 10.99.0.1 255.255.255.0', 'no shutdown', 'exit', 'ip route 10.20.0.0 255.255.255.0 10.0.1.2', 'ip route 10.20.0.0 255.255.255.0 10.0.2.2', 'end', 'write memory']);
      for (const [id, ip, up, gw, prio] of [['r1', '10.20.0.2', '10.0.1.2', '10.0.1.1', 110], ['r2', '10.20.0.3', '10.0.2.2', '10.0.2.1', 100]]) {
        typeIn(s, id, ['enable', 'configure terminal', 'interface Gi0/0/0', `ip address ${up} 255.255.255.252`, 'no shutdown', 'interface Gi0/0/1', `ip address ${ip} 255.255.255.0`, 'no shutdown',
          'glbp 1 ip 10.20.0.1', ...(prio !== 100 ? [`glbp 1 priority ${prio}`] : []), 'glbp 1 preempt', 'exit', `ip route 0.0.0.0 0.0.0.0 ${gw}`, 'end', 'write memory']);
      }
      return fresh(s);
    },
    objectives: [
      {
        type: 'check', label: '兩台照權重分擔：R1（300 Mbps）帶的電腦是 R2 的兩倍以上，R2 也有在用',
        test(s) {
          const via = viaOf(s), bad = Object.entries(via).find(([, v]) => v.startsWith('不通'));
          if (bad) return `${bad[0]} ${bad[1]}`;
          const n1 = Object.values(via).filter((v) => v === 'R1').length, n2 = Object.values(via).filter((v) => v === 'R2').length;
          const txt = Object.entries(via).map(([k, v]) => `${k} → ${v}`).join('，');
          if (!n2) return `所有電腦都經過 R1（${txt}）：R2 也要分一些`;
          if (n1 < 2 * n2) return `R1 帶 ${n1} 台、R2 帶 ${n2} 台（${txt}）：R1 的線路快三倍，應該帶大約四分之三`;
          // 剛好分成這樣不算：要真的照權重分
          const [a, b] = ['r1', 'r2'].map((id) => dev(s, id).ifaces.find((i) => i.id === 'Gi0/0/1').vrrp || {}), w = (v) => (v.weight || {}).max || 100;
          if ((a.lb || 'round-robin') !== 'weighted') return `R1（AVG）的負載分配方式是 ${a.lb || 'round-robin'}，不是 weighted`;
          return w(a) >= 2 * w(b) || `R1 的權重是 ${w(a)}、R2 是 ${w(b)}：R1 的線路快三倍，權重也要照這個比例`;
        },
      },
      {
        type: 'check', label: 'R1 的專線斷了：六台電腦照樣連得到總部（R1 不再轉送，交給 R2）',
        test(s) {
          const s2 = cloneState(s);
          const c = s2.cables.find((x) => (x.a.dev === 'r1' && x.a.port === 'Gi0/0/0') || (x.b.dev === 'r1' && x.b.port === 'Gi0/0/0'));
          s2.cut = { ...(s2.cut || {}), [c.id]: true };
          recompute(s2);
          const bad = Object.entries(viaOf(s2)).filter(([, v]) => v !== 'R2');
          return !bad.length || `R1 的專線斷了之後：${bad.map(([k, v]) => `${k} ${v === 'R1' ? '還送到 R1' : v}`).join('；')}（R1 還在轉送自己的虛擬 MAC）`;
        },
      },
      {
        type: 'check', label: 'R2 的備援線路斷了：六台電腦照樣連得到總部（R2 不再轉送）',
        test(s) {
          const s2 = cloneState(s);
          const c = s2.cables.find((x) => (x.a.dev === 'r2' && x.a.port === 'Gi0/0/0') || (x.b.dev === 'r2' && x.b.port === 'Gi0/0/0'));
          s2.cut = { ...(s2.cut || {}), [c.id]: true };
          recompute(s2);
          const bad = Object.entries(viaOf(s2)).filter(([, v]) => v !== 'R1');
          return !bad.length || `R2 的備援線路斷了之後：${bad.map(([k, v]) => `${k} ${v === 'R2' ? '還送到 R2' : v}`).join('；')}`;
        },
      },
    ],
    hints: [
      'R1：show glbp —— Load balancing: round-robin、Weighting 100，兩個 Forwarder 各分一半的電腦。',
      '兩台都要：track 1 interface GigabitEthernet0/0/0 line-protocol；interface Gi0/0/1 → glbp 1 load-balancing weighted、glbp 1 weighting track 1 decrement 60。R1：glbp 1 weighting 150 lower 100 upper 140；R2：glbp 1 weighting 50 lower 20 upper 45。',
      '上行斷了：R1 的權重 150 − 60 = 90，低於 lower 100，R1 不再轉送；R2 的權重 50 − 60 → 0，低於 20。改完之後電腦的 ARP 快取還記著舊的分配：sudo ip neigh flush all 清掉，或等它過期。',
    ],
    solve(s) {
      for (const [id, w] of [['r1', 'glbp 1 weighting 150 lower 100 upper 140'], ['r2', 'glbp 1 weighting 50 lower 20 upper 45']]) {
        typeIn(s, id, ['enable', 'configure terminal', 'track 1 interface GigabitEthernet0/0/0 line-protocol', 'exit', 'interface Gi0/0/1', 'glbp 1 load-balancing weighted', w, 'glbp 1 weighting track 1 decrement 60', 'end', 'write memory']);
      }
      for (const n of PCS) if (s.dyn && s.dyn.arp) delete s.dyn.arp['pc' + n];
      if (s.dyn && s.dyn.glbp) for (const g of Object.values(s.dyn.glbp)) delete g.assign;
      recompute(s);
    },
    recap: [
      'GLBP 的 weighted 依 AVF 的權重比例發虛擬 MAC；權重和決定 AVG 的 priority 是兩回事。',
      'priority 的 track 只換掉 AVG；要讓上行斷了的 AVF 不再轉送，要 weighting track 加上 lower / upper 門檻（lower 預設 1，不設等於沒用）。',
    ],
  },
];
