// 第二十二章補充：八張 GPU 的節點（八條 rail、六個電源供應器）與三相 PDU 的每一相電流：總負載才三成多，斷路器卻跳了
import { makeDevice as D, makeState } from '../engine/model.js';
import { aloneProjection, resetBreaker, PHASES } from '../engine/power.js';
import { iosSession } from '../engine/ios.js';
import { settle } from '../engine/sim.js';
import { CATALOG } from '../engine/model.js';
import { dev } from './util.js';

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
const cfg = (s, id, lines) => typeIn(s, id, ['enable', 'configure terminal', ...lines, 'end', 'copy running-config startup-config']);
const RAILS = [1, 2, 3, 4, 5, 6, 7, 8];
const NODES = ['ga', 'gb'], FEED2 = ['A', 'B'];

export const LEVELS113 = [
  {
    id: 'l220', chapter: 22, title: '八卡機上線，PDU 才用三成就跳了', subtitle: '八張 GPU 的節點、八條 rail；三相 PDU 的每一相電流與插座的位置', tags: ['GPU', 'PDU', '斷路器', '三相電', 'rail'],
    brief: '機櫃 A 換上兩台新的八卡節點（Dell XE9680），每台八張 GPU、八張 400G 的後端網路卡接到 Leaf 的八條 rail，六個電源供應器三個接 A 路、三個接 B 路，接電的人說「兩路平均分了」。訓練工作一啟動，A 路的斷路器先跳、接著 B 路也跳，兩台全黑。可是 PDU 的規格是 23 kW，兩台加起來也才 16 kW 多。',
    given: [
      ['節點', 'Dell PowerEdge XE9680（8 × GPU，6U）· 六個 2800 W 的電源供應器，三個就供得起整台（3 + 3）· 閒置約 2.4 kW，訓練中約 8.2 kW'],
      ['後端網路', '每台的 rdma1 – rdma8（GPU 1 – 8）接 Leaf；rail n 是 VLAN 1n、10.30.n.0/24，兩台的同一張 GPU 在同一條 rail'],
      ['每個 PDU', '三相 415 V / 32 A：每一相 32 A（對中性線 240 V，約 7.7 kW），三相合計 23 kW · 插座 1 – 8 是 L1、9 – 16 是 L2、17 – 24 是 L3'],
      ['現在的接法', 'A 路與 B 路都插在插座 1 – 6（全部在 L1）'],
      ['規範', '任何一路斷電，另一路單獨扛時，每一相都不超過額定的 80%'],
    ],
    learn: [
      { t: '三相電與每一相的電流', d: '機櫃的 PDU 多半是三相：415 V 的三相電分成三組對中性線 240 V 的插座，每一相各有自己的額定電流（這裡是 32 A）。「23 kW」是三相平均分的時候加起來的數字；如果所有的電源線都插在同一相的插座上，那一相 8.2 kW ÷ 240 V ≈ 34 A，超過 32 A 就跳 —— 總負載才 37%。' },
      { t: '插座要分到三相', d: '機架式 PDU 的插座照相位分組（顏色或標示），同一台設備的電源供應器、同一路的負載要平均分到 L1、L2、L3。這一關每台三個接 A 路的電源供應器，各插一個在 L1、L2、L3 的插座，三相就平均了；B 路也一樣。' },
      { t: '一路斷電之後', d: '備援要看「另一路單獨扛」：兩台 16.4 kW 全部壓到一路，平均分到三相是每相約 23 A（32 A 的 71%）；全部擠在一相就是 68 A，第一路跳了之後第二路馬上跟著跳 —— 這就是兩路都黑掉的原因。' },
      { t: '八張 GPU、八條 rail', d: '八卡節點的每一張 GPU 有自己的 400G 後端網路卡，rail-optimized 的接法讓每台的第 n 張 GPU 都接到 rail n：同一條 rail 上的流量不用經過 Spine。這一關只有一台 Leaf，八條 rail 是八個 VLAN；大型叢集裡每條 rail 是一台（或一組）Leaf。' },
    ],
    setup() {
      const node = (id, name, k) => D('gpusrv8', id, {
        name, host: id, pos: [-6 + k * 12, 4],
        init(d) {
          for (const n of RAILS) Object.assign(d.ifaces.find((i) => i.id === 'rdma' + n), { mode: 'static', ip: `10.30.${n}.${11 + k}`, mask: '255.255.255.0', mtu: 9000, roce: { trust: 'dscp', pfc: [3], tos: 106, ecn: true } });
          // 三個接 A、三個接 B，可是都插在插座 1 – 6（L1）
          d.psu = [0, 1, 2, 3, 4, 5].map((p) => ({ on: true, feed: p < 3 ? 'A' : 'B', outlet: 1 + k * 3 + (p % 3) }));
          d.rack = 'A'; d.u = 1 + k * 6;
        },
      });
      const s = makeState([
        D('n9364', 'leaf', { name: 'Leaf（八條 rail）', pos: [0, -6], init(d) { d.psu = [{ on: true, feed: 'A' }, { on: true, feed: 'B' }]; d.rack = 'A'; d.u = 40; } }),
        node('ga', 'GPU-A', 0), node('gb', 'GPU-B', 1),
      ], NODES.flatMap((id, k) => RAILS.map((n) => [`${id}:rdma${n}`, `leaf:Eth1/${k * 8 + n}`])));
      s.racks = [{ id: 'A', name: '機櫃 A', u: 42, pdu: { A: { amps: 32 }, B: { amps: 32 } }, pduLocked: true }];
      cfg(s, 'leaf', [...RAILS.flatMap((n) => [`vlan 1${n}`, `name RAIL-${n}`, 'exit']),
        'class-map type qos match-all RDMA', 'match dscp 26', 'exit',
        'policy-map type qos QOS_MARKING', 'class RDMA', 'set qos-group 3', 'exit', 'exit',
        'policy-map type network-qos QOS_NETWORK', 'class type network-qos c-8q-nq3', 'pause pfc-cos 3', 'mtu 9216', 'exit', 'class type network-qos c-8q-nq-default', 'mtu 9216', 'exit', 'exit',
        'policy-map type queuing QOS_EGRESS', 'class type queuing c-out-8q-q3', 'bandwidth remaining percent 50', 'random-detect minimum-threshold 150 kbytes maximum-threshold 3000 kbytes drop-probability 7 weight 0 ecn', 'exit',
        'class type queuing c-out-8q-q-default', 'bandwidth remaining percent 50', 'exit', 'exit',
        'system qos', 'service-policy type network-qos QOS_NETWORK', 'service-policy type queuing output QOS_EGRESS', 'service-policy type qos input QOS_MARKING', 'exit',
        'priority-flow-control watch-dog-interval on',
        ...NODES.flatMap((_, k) => RAILS.flatMap((n) => [`interface ethernet 1/${k * 8 + n}`, `switchport access vlan 1${n}`, 'mtu 9216', 'spanning-tree port type edge', 'priority-flow-control mode on', 'exit']))]);
      // 訓練工作：八條 rail 上，兩台的同一張 GPU 互相送
      s.rdma = RAILS.map((n) => ({ id: `r${n}`, from: 'ga', nic: 'rdma' + n, to: 'gb', toNic: 'rdma' + n, label: `rail ${n}：GPU-A ↔ GPU-B` }));
      settle(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'phase', label: '還沒動手之前：A 路 PDU 的總負載只有 8.6 kW（額定 23 kW 的 37%），為什麼斷路器會跳？',
        tip: '工具列的「機櫃」：A 路 PDU 跳脫的原因；任何一台節點的「電源」分頁看每個電源供應器插在哪一個插座。',
        options: [
          { v: 'phase', t: '電源線都插在 L1 的插座：L1 這一相超過 32 A（另外兩相幾乎沒用）' },
          { v: 'psu', t: '電源供應器不夠：三個 2800 W 供不起 8.2 kW', why: '三個是 8.4 kW，供得起；而且電源供應器不夠是節點關機，不是 PDU 跳脫。' },
          { v: 'inrush', t: '開機的突波電流', why: '昨天通電、開機都沒事，是訓練工作一啟動（滿載）才跳。' },
          { v: 'total', t: '兩台加起來超過 23 kW', why: '兩台訓練中是 16.4 kW，平常兩路各分一半，一路才 8.2 kW 左右。' },
        ],
        answer: 'phase',
        explain: '23 kW 是三相平均的時候加起來的。全部插在 L1：A 路的 8.2 kW 全部在 L1，8200 ÷ 240 ≈ 34 A，超過每相的 32 A。A 路跳了之後 B 路要扛全部，B 路也全部在 L1：68 A，馬上跟著跳。',
      },
      {
        type: 'check', label: '兩台節點與 Leaf 都有電，沒有任何一個斷路器處於跳脫的狀態',
        test(s) {
          const trip = Object.values((s.rt || {}).pdus || {}).find((p) => p.tripped);
          if (trip) return `${trip.why}。先把電源線分到三相的插座，再到「機櫃」把斷路器推回去`;
          for (const id of ['leaf', ...NODES]) if ((s.rt.off || {})[id]) return (s.rt.offWhy || {})[id] || `${dev(s, id).name} 沒有電`;
          return true;
        },
      },
      { type: 'rdma', label: '訓練工作跑起來：八條 rail 都通' },
      { type: 'failover', label: 'A 路斷電：訓練照常', feed: ['A'], test: { type: 'rdma' } },
      { type: 'failover', label: 'B 路斷電：訓練照常', feed: ['B'], test: { type: 'rdma' } },
      {
        type: 'check', label: '符合規範：每個電源供應器都指定插座、一個插座只插一條；任何一路斷電，另一路單獨扛時每一相都不超過額定的 80%',
        test(s) {
          const used = {};
          for (const id of NODES) {
            for (const [n, p] of (dev(s, id).psu || []).entries()) {
              if (!p.on || !FEED2.includes(p.feed)) continue;
              const who = `${dev(s, id).name} 的第 ${n + 1} 個電源供應器`, k = `${p.feed} 路 PDU 的插座 ${p.outlet}`;
              if (!(+p.outlet > 0)) return `${who}沒有指定插座：插在哪一個插座決定它算在哪一相`;
              if (used[k]) return `${who}和${used[k]}都插在 ${k}：一個插座只能插一條電源線`;
              used[k] = who;
            }
          }
          if (NODES.some((id) => (s.rt.off || {})[id] || (s.down || {})[id])) return '節點現在沒有電，算不出它們的負載：先讓兩台都有電、跑起訓練';
          const alone = aloneProjection(s, CATALOG);
          const worst = Object.values(alone).filter((a) => a.load > 0).sort((x, y) => y.pct - x.pct)[0];
          if (!worst) return '機櫃的 PDU 上沒有任何負載';
          if (worst.pct <= 80) return true;
          const ph = worst.phA ? PHASES.map((L) => `${L} ${worst.phA[L]} A`).join('、') : '';
          return `另一路斷電時，${worst.feed} 路的 PDU 最重的那一相到額定的 ${worst.pct}%${ph ? `（${ph}，每相 32 A）` : ''}：電源線要平均分到 L1、L2、L3`;
        },
      },
    ],
    hints: [
      '「機櫃」：A 路 PDU 跳脫，原因寫著 L1 相超過 32 A，L2、L3 幾乎是 0。GPU-A 的「電源」分頁：六個電源供應器插在插座 1、2、3（A 路）與 1、2、3（B 路）—— 全部是 L1。',
      '每台三個接 A 路的電源供應器，分別插在一個 L1（1 – 8）、一個 L2（9 – 16）、一個 L3（17 – 24）的插座；B 路也一樣。例如 GPU-A 用 1、9、17，GPU-B 用 2、10、18。',
      '改完之後到「機櫃」把 A、B 兩路的斷路器推回去，節點開機要幾分鐘（可以快轉）。',
    ],
    solve(s) {
      NODES.forEach((id, k) => { dev(s, id).psu = [0, 1, 2, 3, 4, 5].map((p) => ({ on: true, feed: p < 3 ? 'A' : 'B', outlet: 1 + k + (p % 3) * 8 })); });
      resetBreaker(s, 'A', 'A'); resetBreaker(s, 'A', 'B');
      s.answers = { phase: 'phase' };
    },
    recap: [
      'PDU 的額定是三相平均的時候加起來的；每一相有自己的額定電流，插座要分到 L1、L2、L3，同一路的負載才平均。',
      '備援看「一路單獨扛」時每一相的電流；一路跳了、另一路也全部在同一相，就會接著跳。',
    ],
  },
];
