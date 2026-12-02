// VXLAN EVPN multi-site：每個站點（資料中心）是一個獨立的 fabric，站點之間只由 Border Gateway (BGW) 相連。
//
//   evpn multisite border-gateway 100                    ← 這台是 BGW，站點編號 100
//     delay-restore time 300
//   interface nve1
//     multisite border-gateway interface loopback100     ← 對外的共同位址 (VIP)；同一個站點的 BGW 用同一個
//     member vni 10010
//       multisite ingress-replication                    ← 這個 VNI 的廣播要複製到其他站點
//   interface Ethernet1/49 → evpn multisite fabric-tracking   往自己 fabric 的線
//   interface Ethernet1/53 → evpn multisite dci-tracking      往其他站點的線（DCI）
//   router bgp → neighbor <對面站點的 BGW> → peer-type fabric-external
//
// 執行期（prepNve 算出每台 nve1 之後）：d.rt.nve.ms = { site, lo, vip, up, why, fabric: [{ pid, up }], dci: [{ pid, up }] }
// BGW 轉送 EVPN 路由時（evpn.js 的 spread）：從自己的 fabric 送往 fabric-external 的鄰居、或從其他站點學到的送進自己的 fabric，
// 下一站都改成自己的 VIP。所以 Leaf 只需要到得了自己站點的 BGW，其他站點的 VTEP 它看不到；廣播 (BUM) 跨站點時也只複製一份給對面的 BGW，
// 再由那台 BGW 在自己的站點裡複製（sim/l2.js 的泛洪：BGW 從一邊收進來的只送往另一邊）。
// 沒有做的：同一個站點兩台以上 BGW 的 DF 選舉（每個站點一台 BGW）、route server、rewrite-evpn-rt-asn、Type-5 的跨站點、PIP 與 VIP 的分開廣播。
import { isNexus } from './mtu.js';

export const MS_PROMPT = { msbgw: '(config-evpn-msite-bgw)#' };
export const MS_HELP = { msbgw: ['delay-restore time <30-1000>（重新開機之後等多久才開始跨站點轉送）', 'exit'] };
const NOT_NX = '% Invalid input detected：這是 NX-OS 的指令（Nexus）';
const SITE_MAX = 281474976710655;

export function msCommands({ dev, err, enter, each }) {
  return {
    config: [
      ['evpn multisite border-gateway <id>', ([id]) => {
        const d = dev();
        if (!isNexus(d)) return err(NOT_NX);
        if (!d.nvEvpn) return err("% Invalid command at '^' marker.（先在全域設定 nv overlay evpn）");
        if (!/^\d+$/.test(id) || +id < 1 || +id > SITE_MAX) return err('用法：evpn multisite border-gateway <站點編號 1-281474976710655>');
        if (d.msBgw && +d.msBgw.site !== +id) return err(`% 這台已經是站點 ${d.msBgw.site} 的 Border Gateway：先 no evpn multisite border-gateway ${d.msBgw.site}`);
        d.msBgw = { delay: 300, ...(d.msBgw || {}), site: +id };
        enter('msbgw', null);
        return undefined;
      }],
      ['no evpn multisite border-gateway [...]', () => { delete dev().msBgw; return undefined; }],
    ],
    sub: {
      msbgw: [
        ['delay-restore time <s>', ([s]) => { if (!/^\d+$/.test(s) || +s < 30 || +s > 1000) return err('用法：delay-restore time <30-1000>'); dev().msBgw.delay = +s; return undefined; }],
        ['no delay-restore time [...]', () => { dev().msBgw.delay = 300; return undefined; }],
      ],
    },
    // 介面底下：哪幾條線往自己的 fabric、哪幾條往其他站點
    ifc: [
      ['evpn multisite fabric-tracking', () => each((t) => (t.pc ? void (t.pc.msTrack = 'fabric') : err(`${t.name}：evpn multisite fabric-tracking 要設在實體介面上`)))],
      ['evpn multisite dci-tracking', () => each((t) => (t.pc ? void (t.pc.msTrack = 'dci') : err(`${t.name}：evpn multisite dci-tracking 要設在實體介面上`)))],
      ['no evpn multisite fabric-tracking', () => each((t) => { if (t.pc && t.pc.msTrack === 'fabric') delete t.pc.msTrack; })],
      ['no evpn multisite dci-tracking', () => each((t) => { if (t.pc && t.pc.msTrack === 'dci') delete t.pc.msTrack; })],
    ],
  };
}

/** running-config：全域的 evpn multisite border-gateway */
export function msGlobalLines(d) {
  if (!d.msBgw) return [];
  return [`evpn multisite border-gateway ${d.msBgw.site}`, ...(+d.msBgw.delay !== 300 ? [`  delay-restore time ${d.msBgw.delay}`] : [])];
}
/** running-config：介面底下的 tracking */
export const msPortLines = (pc) => (pc.msTrack ? [`  evpn multisite ${pc.msTrack}-tracking`] : []);

/** 這台 BGW 的 multi-site 狀態（prepNve 在 nve1 的狀態算好之後呼叫） */
export function msState(state, d) {
  if (!d.msBgw || !d.rt.nve) return null;
  const n = d.nve || {}, lo = n.msLo;
  const i = lo != null ? d.ifaces.find((x) => x.bind.t === 'loop' && x.bind.n === +lo) : null;
  const ms = { site: +d.msBgw.site, lo: lo ?? null, vip: i && i.rt && i.rt.link ? i.rt.ip : null, up: false, why: '', fabric: [], dci: [] };
  for (const [pid, pc] of Object.entries((d.sw && d.sw.ports) || {})) {
    if (!pc.msTrack) continue;
    (pc.msTrack === 'dci' ? ms.dci : ms.fabric).push({ pid, up: !!state.rt.links[d.id + ':' + pid] && !pc.shut });
  }
  if (!d.rt.nve.up) ms.why = `nve1 沒有起來：${d.rt.nve.why}`;
  else if (lo == null) ms.why = 'interface nve1 底下沒有 multisite border-gateway interface loopback<N>：BGW 對其他站點要用一個共同的位址 (VIP)';
  else if (!i) ms.why = `multisite border-gateway interface 指的 loopback${lo} 不存在`;
  else if (ms.vip == null) ms.why = `loopback${lo} 沒有 IP 位址（或是 shutdown）`;
  else if (ms.vip === d.rt.nve.ip) ms.why = `loopback${lo} 也是 nve1 的 source-interface：VIP 要用另一個 loopback`;
  else if (!ms.dci.length) ms.why = '沒有任何介面設了 evpn multisite dci-tracking：BGW 不知道哪幾條是往其他站點的線，當成和 DCI 隔離了（不轉送跨站點的路由）';
  else if (!ms.dci.some((x) => x.up)) ms.why = `設了 dci-tracking 的介面（${ms.dci.map((x) => x.pid).join('、')}）都沒有通：和其他站點隔離了`;
  else if (!ms.fabric.length) ms.why = '沒有任何介面設了 evpn multisite fabric-tracking：BGW 不知道哪幾條是往自己 fabric 的線，當成和 fabric 隔離了';
  else if (!ms.fabric.some((x) => x.up)) ms.why = `設了 fabric-tracking 的介面（${ms.fabric.map((x) => x.pid).join('、')}）都沒有通：和自己的 fabric 隔離了`;
  else ms.up = true;
  return ms;
}

/** 生效中的 BGW 狀態（沒有、或沒有起來回傳 null） */
export const msUp = (d) => (d && d.rt && d.rt.nve && d.rt.nve.ms && d.rt.nve.ms.up ? d.rt.nve.ms : null);
/** 從 BGW 看，另一台 VTEP 在哪一邊：其他站點的 BGW 是 'dci'，其他都是 'fabric' */
export function msSide(state, bgw, devId) {
  const me = msUp(bgw), o = msUp(state.devices[devId]);
  return me && o && o.site !== me.site ? 'dci' : 'fabric';
}
