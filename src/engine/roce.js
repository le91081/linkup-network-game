// 無損乙太網路（RoCEv2 用）：分類 → no-drop 的類別 → PFC → ECN，沿著路徑一跳一跳檢查；
// 再把一個訓練工作的幾條大流量照「實際會發生的事」分配頻寬。
//
// 設定：
//   Nexus（NX-OS 的三種政策）：d.nxq = {
//     cmaps: { 名稱: { any, dscp: [26], cos: [3] } }                  class-map type qos
//     qos:   { 名稱: [{ cls, qg }] }                                   policy-map type qos：set qos-group（分類）
//     nq:    { 名稱: [{ cls: 'c-8q-nq3', pfc: 3, mtu }] }              policy-map type network-qos：pause pfc-cos（哪一個 qos-group 不丟）
//     que:   { 名稱: [{ cls: 'c-out-8q-q3', bw, prio, ecn: { min, max, prob } }] }   policy-map type queuing：random-detect … ecn
//     sys:   { nq, que, qos }                                          system qos 底下的 service-policy
//     wd:    true                                                      priority-flow-control watch-dog-interval on（全域）
//   }
//   Nexus 的埠：pc.pfc = 'on' | 'off'（沒有設就是 auto）、pc.qosIn（service-policy type qos input）、
//              pc.queOut（service-policy type queuing output）、pc.pfcWd = 'off'（這個埠不做 watchdog）
//   主機的網路卡（Mellanox / NVIDIA 的 mlnx_qos）：iface.roce = { trust: 'pcp' | 'dscp', pfc: [3], tos: 106, ecn: true, storm: true }
//     出廠值是 trust pcp、PFC 全關、ToS 0、ECN（DCQCN）開著；storm 是網路卡故障、一直送 pause
//   訓練工作的流量：state.rdma = [{ id, from, nic, to, toNic, label }]（每一條都是「能送多快就送多快」的大象流）
//   主機：d.nccl = { qps: 4 }（NCCL_IB_QPS_PER_CONNECTION：一條連線開幾個 QP，預設 1）。每個 QP 的 UDP 來源埠不一樣，
//     中間的交換器做 ECMP 時各自雜湊（engine/ecmp.js）：一條連線可以分散到好幾條上行
//
// 模型：
//   1. 每一條流先照 max-min 公平分配算出「理想的速率」（每段線路的容量平分給經過它的流）。
//   2. 交換器的出口如果進來的比送得出去的多（incast、上行不夠），那個佇列就會排滿。這時看三件事：
//        分類   這條流在這台交換器被分到哪一個 qos-group（入口的 type qos 政策看 DSCP）
//        no-drop 那個 qos-group 有沒有 pause pfc-cos（system qos 的 network-qos 政策）
//        PFC    進來的那個埠有沒有開 PFC、上游那一端會不會照 pause 停下來 —— 一路往回到送端的網路卡都要成立
//      任何一環不成立，塞住的地方就會丟封包。RDMA 一掉封包就整段重傳 (go-back-N)，速率只剩一小部分。
//   3. 全程無損但沒有 ECN：封包不會掉，靠 PFC 一路把上游暫停。PFC 是照優先權整個暫停，不分哪一條流：
//      和被暫停的流共用上游線路的其他流一起被拖慢（head-of-line blocking，受害的流）。
//   4. 塞住的佇列有開 ECN、兩端的網路卡也有開：佇列到門檻先標記，接收端回 CNP，送端自己降速 (DCQCN)，
//      只有真的擠在一起的流會慢下來，PFC 幾乎不會觸發。
//   5. 網路卡故障一直送 pause (PFC storm)：交換器往它的佇列永遠送不出去，一路回堵到整張網路；
//      PFC watchdog 發現佇列卡住就把它關掉（丟掉往那台的封包），其他節點不受影響。
import { linkInfo } from './model.js';
import { fmtIp, parseIp } from './ip.js';
import { isNexus } from './mtu.js';
import { hash } from './sim/core.js';
import { countBytes } from './wire.js';
import { LSH_TEXT, dlbRunning, ecmpHash, lshOf } from './ecmp.js';

export const ROCE_PORT = 4791;
/** RoCE 的資料封包大小（位元組）：RDMA 的 MTU 4096 加上各層的標頭 */
export const ROCE_PKT = 4178;
export const ROCE_DEFAULT = { trust: 'pcp', pfc: [], tos: 0, ecn: true };
/** NX-OS 內建的類別名稱 ↔ qos-group */
export const nqClass = (g) => (g ? `c-8q-nq${g}` : 'c-8q-nq-default');
export const queClass = (g) => (g ? `c-out-8q-q${g}` : 'c-out-8q-q-default');
export const groupOfClass = (name) => {
  const m = String(name || '').toLowerCase().match(/^c-(?:out-)?8q-(?:nq|q)(-default|\d)$/);
  return m ? (m[1] === '-default' ? 0 : +m[1]) : /^class-default$/i.test(name) ? 0 : null;
};

// ───────────────────────── 設定的小工具 ─────────────────────────

/** 主機某一張網路卡的 RoCE 設定（補上出廠值） */
export function hostRoce(d, ifId) {
  const i = d.ifaces.find((x) => x.id === ifId) || d.ifaces.find((x) => x.bind && x.bind.port === ifId);
  return { ...ROCE_DEFAULT, ...((i && i.roce) || {}) };
}
/** 主機送出的 RoCE 封包用哪一個優先權：trust dscp 看 DSCP 的前三個位元，trust pcp 而且沒有 VLAN 標籤就是 0 */
export const hostPrio = (r) => (r.trust === 'dscp' ? (r.tos >> 2) >> 3 : 0);
const nxq = (d) => d.nxq || {};
const sysOf = (d) => nxq(d).sys || {};
const portCfg = (d, pid) => ((d.sw || {}).ports || {})[pid] || {};

/** Nexus：從某個埠進來、DSCP 是 dscp 的封包被分到哪一個 qos-group。回傳 { qg, policy, cls } */
export function nxClassify(d, pid, dscp) {
  const name = portCfg(d, pid).qosIn || sysOf(d).qos, pol = name && (nxq(d).qos || {})[name];
  if (!pol) return { qg: 0, policy: name || '', why: name ? `政策 ${name} 不存在` : '沒有套用 type qos 的政策' };
  for (const c of pol) {
    if (/^class-default$/i.test(c.cls)) return { qg: +c.qg || 0, policy: name, cls: c.cls };
    const m = (nxq(d).cmaps || {})[c.cls];
    if (m && ((m.dscp || []).includes(dscp) || (m.cos || []).includes(dscp >> 3))) return { qg: +c.qg || 0, policy: name, cls: c.cls };
  }
  return { qg: 0, policy: name, why: `政策 ${name} 裡沒有比對 DSCP ${dscp} 的 class` };
}
/** Nexus：哪些 qos-group 是 no-drop（system qos 的 network-qos 政策裡有 pause pfc-cos）。回傳 { qos-group: PFC 的優先權 } */
export function nxNoDrop(d) {
  const pol = (nxq(d).nq || {})[sysOf(d).nq], out = {};
  for (const c of pol || []) { const g = groupOfClass(c.cls); if (g != null && c.pfc != null) out[g] = +c.pfc; }
  return out;
}
/** Nexus：某個埠往外送時，qos-group g 的佇列有沒有開 ECN（type queuing 的政策，埠上的優先於 system qos 的） */
export function nxEcn(d, pid, g) {
  const name = portCfg(d, pid).queOut || sysOf(d).que, pol = name && (nxq(d).que || {})[name];
  const c = (pol || []).find((x) => groupOfClass(x.cls) === g);
  return c && c.ecn ? c.ecn : null;
}
/** PFC watchdog 在這個埠有沒有作用 */
export const wdOn = (d, pid) => !!nxq(d).wd && portCfg(d, pid).pfcWd !== 'off';

/**
 * 一個埠的 PFC：設定的模式與實際有沒有在運作。
 * 回傳 { mode: 'on' | 'off' | 'auto', oper, cos: [有作用的優先權], why }
 */
export function pfcOper(state, devId, pid) {
  const d = state.devices[devId];
  if (!d) return { mode: 'off', oper: false, cos: [], why: '' };
  if (!isNexus(d)) {
    if (d.sw) return { mode: 'off', oper: false, cos: [], why: `${d.name} 不支援 PFC` };
    const r = hostRoce(d, pid);
    return { mode: r.pfc.length ? 'on' : 'off', oper: r.pfc.length > 0, cos: [...r.pfc], why: r.pfc.length ? '' : '網路卡沒有開 PFC' };
  }
  const mode = portCfg(d, pid).pfc || 'auto', cos = [...new Set(Object.values(nxNoDrop(d)))].sort();
  const li = linkInfo(state, devId, pid);
  if (!li || li.down) return { mode, oper: false, cos: [], why: '沒有連線' };
  if (mode === 'off') return { mode, oper: false, cos: [], why: 'priority-flow-control mode off' };
  if (!cos.length) return { mode, oper: false, cos: [], why: '沒有 no-drop 的類別（system qos 的 network-qos 政策裡沒有 pause pfc-cos）' };
  if (mode === 'on') return { mode, oper: true, cos, why: '' };
  // auto：靠 DCBX 和對面協商。對面是 Nexus 而且也有 no-drop 的類別才會打開；這個模擬的主機不跑 DCBX
  const cab = state.cables.find((c) => (c.a.dev === devId && c.a.port === pid) || (c.b.dev === devId && c.b.port === pid));
  const o = cab && (cab.a.dev === devId && cab.a.port === pid ? cab.b : cab.a), peer = o && state.devices[o.dev];
  if (peer && isNexus(peer) && portCfg(peer, o.port).pfc !== 'off' && Object.keys(nxNoDrop(peer)).length) return { mode, oper: true, cos, why: '' };
  return { mode, oper: false, cos: [], why: peer && !isNexus(peer) ? '模式是 auto，但對面沒有用 DCBX 協商（伺服器的網路卡要手動設定：這個埠用 priority-flow-control mode on）' : '模式是 auto，對面沒有協商出 PFC' };
}

// ───────────────────────── 流量的分配 ─────────────────────────

/** max-min 公平分配：flows = [[線路的 key…]]，cap = { key: 容量 }。回傳每條流的速率 */
export function maxMin(flows, cap) {
  const rate = flows.map(() => 0), active = new Set(flows.map((_, i) => i).filter((i) => flows[i].length)), rem = { ...cap };
  for (let guard = 0; active.size && guard < 200; guard++) {
    let best = Infinity;
    for (const k of Object.keys(rem)) {
      let n = 0;
      for (const i of active) if (flows[i].includes(k)) n++;
      if (n && rem[k] / n < best) best = rem[k] / n;
    }
    if (!isFinite(best)) break;
    for (const i of active) { rate[i] += best; for (const k of flows[i]) rem[k] -= best; }
    for (const i of [...active]) if (flows[i].some((k) => rem[k] <= 1e-9)) active.delete(i);
  }
  return rate;
}

// ───────────────────────── QP 與 UDP 來源埠 ─────────────────────────

/** RoCEv2 的 UDP 來源埠落在 0xC000 – 0xFFFF */
export const ROCE_SPORT_MIN = 0xc000;
/** 一條連線最多開幾個 QP（NCCL 本身的上限是 128；這個模擬算到 16） */
export const NCCL_QPS_MAX = 16;
/** 這台主機上的訓練工作，每條連線開幾個 QP（NCCL_IB_QPS_PER_CONNECTION，預設 1） */
export const ncclQps = (d) => Math.max(1, Math.min(NCCL_QPS_MAX, Math.floor(+((d && d.nccl) || {}).qps || 1)));

/**
 * RoCEv2 封包的 UDP 來源埠：Linux 核心照兩端的 QP 編號算出來（rdma_get_udp_sport）。
 * 它只是給中間的交換器做 ECMP 用的「熵」：同一個 QP 的每個封包來源埠都一樣，不同的 QP 不一樣。
 */
export function roceSport(lqpn, rqpn) {
  let v = BigInt(lqpn >>> 0) * BigInt(rqpn >>> 0);
  v ^= v >> 20n;
  v ^= v >> 40n;
  const fl = Number(v & 0xfffffn);
  return ((fl & 0x3fff) ^ ((fl & 0xfc000) >> 14)) | ROCE_SPORT_MIN;
}

/**
 * 一個訓練工作裡每條連線的 QP：{ 連線的 id: [{ lqpn, rqpn, sport }] }。
 * QP 的編號是每張網路卡各自依序發的（和真的驅動程式一樣是連號），送端的那台決定一條連線開幾個
 */
export function jobQps(state, flows) {
  const next = {};
  const alloc = (dev, nic) => { const k = dev + ':' + nic; if (next[k] == null) next[k] = 0x100 + (hash('qpn/' + k) % 0x300); return next[k]++; };
  const out = {};
  for (const f of flows || []) {
    const S = state.devices[f.from], n = f.qps ? Math.max(1, Math.min(NCCL_QPS_MAX, +f.qps)) : ncclQps(S);
    out[f.id] = [];
    for (let k = 0; k < n; k++) { const lqpn = alloc(f.from, f.nic || ''), rqpn = alloc(f.to, f.toNic || ''); out[f.id].push({ lqpn, rqpn, sport: roceSport(lqpn, rqpn) }); }
  }
  return out;
}

const gb = (v) => (Math.round(v * 10) / 10).toString();
const nm = (state, id) => (state.devices[id] || {}).name || id;
const isHost = (d) => !!d && !d.sw;

/**
 * 跑一次訓練工作的流量。
 * flows: [{ id, from, nic, to, toNic, ip, label }]；send(from, spec) 是 transact（由呼叫的人傳進來）
 * opt.storm: ['gpu2:rdma1']（這幾張網路卡故障，一直送 pause）；state 裡網路卡的 roce.storm 也算
 * 回傳 { flows: [{ …, ok, gbps, ideal, state, why, failDev, where }], ports: { 'dev:port': { txPause, rxPause, drop, ecn, wd, stuck } }, links }
 *   state：'full'（沒有塞車）、'ok'（塞車，ECN 處理掉了）、'pause'（靠 PFC）、'victim'（被別人的 PFC 拖慢）、
 *          'ecn-only'（有 ECN 沒有 PFC）、'drop'（掉封包）、'storm' / 'blocked'（被 PFC storm 堵住）、'wd'（watchdog 丟掉）、'dead'（網路卡故障）、'down'（不通）
 */
export function roceRun(state, flows, send, opt = {}) {
  const ports = {}, port = (dev, pid) => (ports[dev + ':' + pid] ||= { txPause: 0, rxPause: 0, dropIn: 0, byQ: {}, stuck: false });
  const pq = (dev, pid, g) => (port(dev, pid).byQ[g] ||= { tx: 0, drop: 0, ecn: 0, wd: 0 });
  const stormSet = new Set(opt.storm || []);
  for (const d of Object.values(state.devices)) if (isHost(d)) for (const i of d.ifaces) if (i.roce && i.roce.storm) stormSet.add(d.id + ':' + i.id);
  const cap = {}, linkOf = {}, crcLinks = {};
  const qpsOf = jobQps(state, flows || []);
  // 每張網路卡上一共有幾個 QP 在送：DLB 估每一個 QP 大概多重（網路卡的速率平分）
  const perNic = {};
  for (const f of flows || []) perNic[f.from + ':' + (f.nic || '')] = (perNic[f.from + ':' + (f.nic || '')] || 0) + (qpsOf[f.id] || []).length;
  const dlbLoad = {};

  // ── 每一個 QP 走哪一條路 ──
  // 一條連線的每個 QP 各有自己的 UDP 來源埠，沿路每一台做 ECMP 的設備各自替它挑出口。
  // 做了同樣選擇的 QP 走的是同一條路：把走過的選擇記成一棵樹（節點 = 某台設備的一組等價路徑），每一種走法只實際送一次。
  const mkNode = (t) => ({ dev: t.dev, src: t.src, dst: t.dst, n: t.n, ports: t.ports, shares: t.shares, kids: [] });
  /** 照 prefix 的選擇實際送一次（之後遇到沒選過的群組先走第一條），把沿路的節點接到這條連線的樹上 */
  const explore = (c, prefix) => {
    const trail = [];
    const choose = (d, ties, pick, src, dst) => {
      const k = trail.length, i = k < prefix.length && prefix[k] < ties.length ? prefix[k] : 0;
      trail.push({ dev: d.id, src, dst, n: ties.length, i, ports: ties.map((r) => (r.iface && r.iface.bind && r.iface.bind.t === 'port' ? r.iface.bind.port : r.iface ? r.iface.id : '')), shares: ties.some((r) => r.share > 1) ? ties.map((r) => r.share || 1) : null });
      return ties[i];
    };
    const r = send(c.from, { proto: 'icmp', dst: c.dst, ...(c.srcIp != null ? { srcIp: c.srcIp, oif: c.oif } : {}), size: 4096, df: true, quiet: true, ecmp: { sport: 0, dport: ROCE_PORT, choose } });
    let node = (c.tree ||= trail.length ? mkNode(trail[0]) : { leaf: r });
    trail.forEach((t, k) => { if (!node.leaf) node = node.kids[t.i] ||= k + 1 < trail.length ? mkNode(trail[k + 1]) : { leaf: r }; });
  };
  const nodeAt = (c, prefix) => {
    for (let tries = 0; tries < 2; tries++) {
      let node = c.tree;
      for (const i of prefix) { if (!node || node.leaf) break; node = node.kids[i]; }
      if (node) return node;
      explore(c, prefix);
    }
    return { leaf: { ok: false, reason: '算不出這條流會走哪一條路', hops: [] } };
  };
  /** 這台設備替這條流在這一組等價路徑裡挑哪一條。回傳索引；-1 = 每個封包各自挑（DLB 的 per-packet 模式） */
  const pickAt = (node, l4, w) => {
    const d = state.devices[node.dev], dlb = isNexus(d) ? dlbRunning(state, d) : null;
    const h = ecmpHash(d, node.src, node.dst, { ecmp: l4 });
    if (dlb && dlb.ifs.length && node.ports.every((p) => dlb.ifs.includes(p))) {
      if (dlb.mode === 'per-packet') return -1;
      // flowlet：新的一批封包挑當下最不忙的出口（一樣忙的就照雜湊挑）
      const L = (j) => dlbLoad[node.dev + ':' + node.ports[j]] || 0;
      let best = h % node.n;
      for (let k = 1; k < node.n; k++) { const j = (h + k) % node.n; if (L(j) < L(best) - 1e-9) best = j; }
      dlbLoad[node.dev + ':' + node.ports[best]] = L(best) + w;
      return best;
    }
    if (node.shares) { let n = h % node.shares.reduce((a, b) => a + b, 0); for (let k = 0; k < node.n; k++) { n -= node.shares[k]; if (n < 0) return k; } }
    return h % node.n;
  };
  /** 把一個 QP（權重 w）放到路上：通常是一條路；經過 per-packet 的群組會分成好幾份。結果放進 out：[{ r, w, spray }] */
  const place = (c, l4, w, out) => {
    const go = (prefix, share, spray, picks) => {
      for (let guard = 0; guard < 16; guard++) {
        const node = nodeAt(c, prefix);
        if (node.leaf) { out.push({ r: node.leaf, share, spray, picks }); return; }
        const i = pickAt(node, l4, w * share);
        if (i < 0) { for (let j = 0; j < node.n; j++) go([...prefix, j], share / node.n, spray || { dev: node.dev, n: node.n }, [...picks, { dev: node.dev, ports: node.ports, i: j, spray: true }]); return; }
        prefix = [...prefix, i]; picks = [...picks, { dev: node.dev, ports: node.ports, i }];
      }
    };
    go([], 1, null, []);
  };

  const live = [];
  const res = (flows || []).map((f) => {
    const S = state.devices[f.from], T = state.devices[f.to];
    const out = { ...f, ok: false, gbps: 0, ideal: 0, state: 'down', why: '', links: [], failDev: f.from, qps: [] };
    if (!S || !T) return { ...out, why: '找不到設備' };
    const tIf = f.toNic ? T.ifaces.find((i) => i.id === f.toNic) : null, sIf = f.nic ? S.ifaces.find((i) => i.id === f.nic) : null;
    const dst = f.ip ? parseIp(f.ip) : tIf && tIf.rt.ip != null ? tIf.rt.ip : null;
    if (dst == null) return { ...out, why: `${T.name} 的 ${f.toNic || '網路卡'} 還沒有位址`, failDev: f.to };
    out.dst = dst;
    const c = { from: f.from, dst, srcIp: sIf && sIf.rt.ip != null ? sIf.rt.ip : null, oif: sIf ? sIf.id : null, tree: null };
    const li0 = sIf ? linkInfo(state, f.from, sIf.bind && sIf.bind.port ? sIf.bind.port : sIf.id) : null;
    const list = qpsOf[f.id] && qpsOf[f.id].length ? qpsOf[f.id] : [{ lqpn: 0, rqpn: 0, sport: ROCE_SPORT_MIN }];
    const w = (li0 && !li0.down ? li0.speed / 1000 : 100) / Math.max(1, perNic[f.from + ':' + (f.nic || '')] || list.length);
    const subs = [];
    for (let n = 0; n < list.length; n++) {
      const parts = [];
      place(c, { sport: list[n].sport, dport: ROCE_PORT }, w, parts);
      for (const p of parts) {
        const r = p.r;
        if (!r.ok) return { ...out, why: list.length > 1 && n > 0 ? `${list.length} 個 QP 裡，UDP 來源埠 ${list[n].sport} 的那一個被分到不通的路：${r.reason}` : r.reason, failDev: r.failDev || f.from, log: r.log };
        const links = [];
        for (const h of r.hops) {
          if (h.reply || h.wave || h.proto !== 'icmp' || !h.cable) continue;
          const key = h.cable + '>' + h.to;
          if (links.some((l) => l.key === key)) continue;
          links.push({ key, cable: h.cable, from: h.from, fromPort: h.fromPort, to: h.to, toPort: h.toPort });
        }
        if (!links.length) return { ...out, why: `${S.name} 到 ${fmtIp(dst)} 沒有經過任何線路` };
        for (const l of links) {
          const li = linkInfo(state, l.from, l.fromPort);
          cap[l.key] = li && !li.down ? li.speed / 1000 : 0;
          linkOf[l.key] = l;
          // 這一段一直有 CRC 錯誤（銅纜太長、光太弱、接觸不良）：壞掉的訊框被丟掉
          if (li && !li.down && li.crcAt) crcLinks[l.key] = { ...(li.crcBoth ? { dev: l.to, port: l.toPort } : { dev: li.crcAt.dev, port: li.crcAt.port }), why: li.longDac ? `被動銅纜拉了 ${li.longDac.meters} 公尺，這個速率最長 ${li.longDac.max} 公尺，訊號太弱` : li.copperCrc ? '線材接觸不良' : '收到的光太弱' };
        }
        const nic = links[0].fromPort, rc = hostRoce(S, nic), last = links[links.length - 1];
        subs.push({ id: `${f.id}#${n}${parts.length > 1 ? '.' + parts.indexOf(p) : ''}`, conn: out, qp: n, from: f.from, to: f.to, label: f.label, dst, ok: true, gbps: 0, ideal: 0, state: 'full', why: '', failDev: f.from,
          links, nic, rc, dscp: rc.tos >> 2, toNicPort: last.toPort, rcDst: hostRoce(T, last.toPort), spray: p.spray, picks: p.picks, nqp: list.length });
      }
    }
    live.push(...subs);
    const first = subs[0];
    return Object.assign(out, { ok: true, state: 'full', links: first.links, nic: first.nic, toNicPort: first.toNicPort, qps: list.map((q) => ({ ...q })) });
  });
  // 從這裡開始，「一條流」是交換器看到的一條流：一個 QP（per-packet 的時候是它在某一條路上的那一份）
  const keysOf = (f) => f.links.map((l) => l.key);
  const ideal = maxMin(live.map(keysOf), cap);
  live.forEach((f, i) => { f.ideal = ideal[i]; f.gbps = ideal[i]; });

  // 這條流在第 j 段線路的送出端（一台交換器）屬於哪一個 PFC 優先權；不是 no-drop 就是 null
  const cosAt = (f, j) => {
    const X = state.devices[f.links[j].from];
    if (j < 1 || !isNexus(X)) return null;
    const nd = nxNoDrop(X), c = nxClassify(X, f.links[j - 1].toPort, f.dscp);
    return nd[c.qg] != null ? nd[c.qg] : null;
  };
  /**
   * 第 j 段線路的送出端 X 的佇列滿了（下游塞住或被暫停）：它能不能把上游（第 j-1 段）暫停？
   * 回傳 null（可以）或 { dev, port, why, dropDev, dropPort }：哪裡的設定讓它做不到、封包會在哪裡被丟掉
   */
  const hopBreak = (f, j) => {
    const X = state.devices[f.links[j].from], inPort = f.links[j - 1].toPort, U = state.devices[f.links[j - 1].from], outPort = f.links[j - 1].fromPort;
    const egress = { dropDev: X.id, dropPort: f.links[j].fromPort, dropAt: 'drop' };
    if (!isNexus(X)) return { dev: X.id, port: inPort, why: `${X.name} 不支援 PFC：佇列滿了只能丟`, ...egress };
    const c = nxClassify(X, inPort, f.dscp), cos = nxNoDrop(X)[c.qg];
    if (cos == null) {
      const why = c.qg === 0
        ? (f.dscp === 0 ? `${nm(state, f.from)} 的 ${f.nic} 送出的 RoCE 封包沒有標 DSCP（ToS 0），${X.name} 只能把它放進預設的佇列` : `${X.name} 把 DSCP ${f.dscp} 的封包放進預設的佇列（qos-group 0）：${inPort} ${c.why || '沒有把它分到 no-drop 的類別'}`)
        : `${X.name} 的 qos-group ${c.qg} 不是 no-drop：system qos 的 network-qos 政策裡，${nqClass(c.qg)} 要有 pause pfc-cos`;
      return { dev: X.id, port: inPort, why: why + '。這個佇列滿了就丟', ...egress };
    }
    const p = pfcOper(state, X.id, inPort);
    if (!p.oper || !p.cos.includes(cos)) return { dev: X.id, port: inPort, why: `${X.name} 的 ${inPort} 沒有 PFC（${p.why || '這個優先權沒有開'}）：佇列滿了也沒辦法叫上游暫停，只能丟`, ...egress };
    const ingress = { dropDev: X.id, dropPort: inPort, dropAt: 'dropIn' }; // 上游不理 pause：進來的緩衝區滿了丟掉
    if (isHost(U)) {
      const r = hostRoce(U, outPort);
      if (r.trust !== 'dscp') return { dev: U.id, port: outPort, why: `${U.name} 的 ${outPort} 是 trust pcp：沒有 VLAN 標籤的封包一律算 priority 0，收到 priority ${cos} 的 pause 不會讓 RoCE 停下來（mlnx_qos -i ${outPort} --trust dscp），${X.name} 的緩衝區還是會滿`, ...ingress };
      if (hostPrio(r) !== cos) return { dev: U.id, port: outPort, why: `${U.name} 的 ${outPort} 把 RoCE 放在 priority ${hostPrio(r)}（ToS ${r.tos}），${X.name} 暫停的是 priority ${cos}：兩邊對不上`, ...ingress };
      if (!r.pfc.includes(cos)) return { dev: U.id, port: outPort, why: `${U.name} 的 ${outPort} 沒有在 priority ${cos} 開 PFC：收到 pause 不會停（mlnx_qos -i ${outPort} --pfc 0,0,0,1,0,0,0,0），${X.name} 的緩衝區還是會滿`, ...ingress };
      return null;
    }
    const up = pfcOper(state, U.id, outPort);
    if (!up.oper || !up.cos.includes(cos)) return { dev: U.id, port: outPort, why: `${U.name} 的 ${outPort} 沒有 PFC（${up.why || '這個優先權沒有開'}）：${X.name} 送來的 pause 它不理，${X.name} 的緩衝區會滿`, ...ingress };
    return null;
  };
  /** 這條流在某一台交換器上被分到哪一個 qos-group（主機、不是 Nexus 的交換器都算 0） */
  const qgAt = (f, devId) => { const j = f.links.findIndex((l) => l.from === devId), X = state.devices[devId]; return j >= 1 && isNexus(X) ? nxClassify(X, f.links[j - 1].toPort, f.dscp).qg : 0; };
  // 上游不理 pause 的時候，交換器其實一直在送 pause（TxPPP 照樣增加），只是沒有用
  const addDrop = (f, br, pps) => { if (br.dropAt === 'dropIn') { const p = port(br.dropDev, br.dropPort); p.dropIn += pps; p.txPause += 1500; } else pq(br.dropDev, br.dropPort, qgAt(f, br.dropDev)).drop += pps; };
  /** 從塞住的第 k 段線路往回走到送端：每一跳都要能把上游暫停。回傳 null（全程無損）或斷掉的地方 */
  const chainBreak = (f, k) => {
    for (let j = k; j >= 1; j--) { const br = hopBreak(f, j); if (br) return br; }
    return null;
  };

  // 哪些交換器的出口塞住了：把那一段的容量拿掉之後，經過它的流加起來會超過它的容量
  const cong = [];
  for (const key of Object.keys(cap)) {
    const l = linkOf[key];
    if (isHost(state.devices[l.from]) || !live.some((f) => keysOf(f).includes(key))) continue;
    const free = maxMin(live.map(keysOf), { ...cap, [key]: Infinity });
    const offered = live.reduce((x, f, i) => x + (keysOf(f).includes(key) ? free[i] : 0), 0);
    // hit：真的被這一段卡住的流（沒有它會更快）；through：經過這個佇列的每一條流（佇列滿了丟封包是不分誰的）
    if (offered > cap[key] + 1e-6) cong.push({ key, l, offered, through: live.filter((f) => keysOf(f).includes(key)), hit: live.filter((f, i) => keysOf(f).includes(key) && free[i] > f.ideal + 1e-6) });
  }
  /** 這條流在某台交換器是被 ECMP 分到這個出口的：同一組等價路徑裡每個出口各有幾條流 */
  const ecmpAt = (f, devId, portId) => {
    const p = (f.picks || []).find((x) => x.dev === devId && x.ports[x.i] === portId);
    if (!p || p.spray) return null;
    const key = p.ports.join(','), counts = Object.fromEntries(p.ports.map((x) => [x, 0]));
    for (const g of live) for (const q of g.picks || []) if (q.dev === devId && q.ports.join(',') === key) counts[q.ports[q.i]]++;
    return { ports: p.ports, counts };
  };
  /** 分得不均的時候的說明（分得均、或這裡不是 ECMP 挑的出口就是空字串） */
  const ecmpNote = (f, X, portId) => {
    const e = ecmpAt(f, X.id, portId);
    if (!e) return '';
    const mine = e.counts[portId], least = Math.min(...Object.values(e.counts));
    if (mine - least < 2) return '';
    const idle = e.ports.filter((p) => e.counts[p] === 0), light = e.ports.filter((p) => e.counts[p] === least);
    const mode = isNexus(X) ? lshOf(X).mode : 'sd';
    return `${X.name} 往那邊有 ${e.ports.length} 條一樣好的路（${e.ports.join('、')}），這一條流被雜湊分到 ${portId}：上面擠了 ${mine} 條流，${idle.length ? `${idle.join('、')} 卻完全沒有流量` : `${light.join('、')} 只有 ${least} 條`}。ECMP 是照流分、不是照量分：雜湊只看封包的欄位，不看哪一條路現在有多忙`
      + (f.nqp > 1 && mode !== 'sdp' && mode !== 'dp' ? `。這條連線開了 ${f.nqp} 個 QP（各有不同的 UDP 來源埠），但 ${X.name} 的雜湊沒有把埠算進去（ip load-sharing ${LSH_TEXT[mode]}）：同一對位址的 QP 全部走同一條` : '');
  };
  const RANK = { full: 0, ok: 1, pause: 2, 'ecn-only': 3, drop: 4 };
  for (const c of cong) {
    const X = state.devices[c.l.from], pps = ((c.offered - cap[c.key]) * 1e9) / (8 * ROCE_PKT), n = c.through.length;
    for (const f of c.through) {
      const k = f.links.findIndex((l) => l.key === c.key);
      const br = chainBreak(f, k);
      const g = isNexus(X) ? nxClassify(X, f.links[k - 1].toPort, f.dscp).qg : 0;
      const ecnCfg = isNexus(X) ? nxEcn(X, c.l.fromPort, g) : null;
      const ecn = !!ecnCfg && f.rc.ecn && f.rcDst.ecn;
      const ecnWhy = ecnCfg ? (!f.rc.ecn ? `${nm(state, f.from)} 的 ${f.nic} 關掉了 ECN（DCQCN）` : !f.rcDst.ecn ? `${nm(state, f.to)} 的 ${f.toNicPort} 關掉了 ECN：它不會回 CNP` : '')
        : `${X.name} 的 ${c.l.fromPort} 那個佇列沒有開 ECN（policy-map type queuing 的 ${queClass(g)} 要有 random-detect … ecn）`;
      const st = br ? (ecn ? 'ecn-only' : 'drop') : ecn ? 'ok' : 'pause';
      // 沒有被這一段卡住的流：無損的時候不受影響（不用降速、也不會被暫停多久）；會丟封包的時候一樣遭殃
      if (!c.hit.includes(f) && (st === 'ok' || st === 'pause')) continue;
      if (RANK[st] <= RANK[f.state]) continue;
      f.state = st; f.at = { dev: X.id, port: c.l.fromPort, k, offered: c.offered, cap: cap[c.key], n };
      f.ecnWhy = ecnWhy; f.dropPps = 0; f.markPps = 0; f.pauseHz = 0;
      const where = `${X.name} 的 ${c.l.fromPort}（${gb(cap[c.key])} Gbps）有 ${n} 條流擠進來，一共想送 ${gb(c.offered)} Gbps`;
      if (st === 'drop') {
        f.gbps = f.ideal * 0.25; f.failDev = br.dev; f.where = { dev: br.dev, port: br.port };
        f.why = `${where}。${br.why}。RDMA 一掉封包就整段重傳 (go-back-N)，只剩 ${gb(f.gbps)} Gbps`;
        f.dropPps = pps / n;
        addDrop(f, br, f.dropPps);
      } else if (st === 'ecn-only') {
        f.gbps = f.ideal * 0.7; f.failDev = br.dev; f.where = { dev: br.dev, port: br.port };
        f.why = `${where}。ECN 讓送端降速，但突然擠進來的那一瞬間佇列還是會滿：${br.why}。偶爾掉封包、整段重傳，只有 ${gb(f.gbps)} Gbps（ECN 先、PFC 墊底，兩個都要）`;
        f.dropPps = (pps * 0.05) / n; f.markPps = (pps * 0.3) / n;
        pq(X.id, c.l.fromPort, g).ecn += f.markPps;
        addDrop(f, br, f.dropPps);
      } else if (st === 'ok') {
        f.gbps = f.ideal * 0.98; f.why = ecmpNote(f, X, c.l.fromPort); if (f.why) { f.failDev = X.id; f.where = { dev: X.id, port: c.l.fromPort }; }
        f.markPps = (((cap[c.key] * 1e9) / (8 * ROCE_PKT)) * 0.01) / n;
        pq(X.id, c.l.fromPort, g).ecn += f.markPps;
      } else {
        f.gbps = f.ideal; f.failDev = X.id; f.where = { dev: X.id, port: c.l.fromPort };
        f.why = `${where}。封包沒有掉，但靠的是 PFC 把上游整個暫停：${ecnWhy}`; { const note = ecmpNote(f, X, c.l.fromPort); if (note) f.why += '。' + note; }
        // 往回每一跳：下游送 pause、上游收 pause
        f.pauseHz = 400 + Math.round(1500 * (c.offered / cap[c.key] - 1));
        for (let j = k; j >= 1; j--) { port(f.links[j].from, f.links[j - 1].toPort).txPause += f.pauseHz / n; port(f.links[j - 1].from, f.links[j - 1].fromPort).rxPause += f.pauseHz / n; }
      }
    }
  }
  // 靠 PFC 的流：它上游的每一段線路，整個優先權一起被暫停，同一條線上同一個優先權的其他流跟著慢（head-of-line blocking）。
  // 被拖慢的流自己的上游也跟著被暫停，所以要反覆做到不再變
  for (let round = 0; round < 6; round++) {
    let changed = false;
    for (const f of live) {
      if (f.state !== 'pause' && f.state !== 'victim') continue;
      for (let j = (f.state === 'pause' ? f.at.k : f.vk) - 1; j >= 0; j--) {
        const cos = cosAt(f, j + 1);
        if (cos == null) break;
        for (const g of live) {
          if (g === f || g.gbps <= f.gbps + 1e-6 || ['drop', 'ecn-only'].includes(g.state)) continue;
          const gj = g.links.findIndex((l) => l.key === f.links[j].key);
          if (gj < 0 || cosAt(g, gj + 1) !== cos) continue;
          const U = state.devices[f.links[j].from];
          g.gbps = f.gbps; g.vk = gj; g.failDev = f.at.dev; g.where = { dev: f.at.dev, port: f.at.port };
          g.why = `自己的路上沒有塞車，但和「${f.label || nm(state, f.from) + ' → ' + nm(state, f.to)}」共用 ${U.name} 的 ${f.links[j].fromPort}：那一條在 ${nm(state, f.at.dev)} 的 ${f.at.port} 塞住，PFC 把整個 priority ${cos} 暫停，不分是哪一條流（head-of-line blocking）。理想是 ${gb(g.ideal)} Gbps，只剩 ${gb(g.gbps)} Gbps。${f.ecnWhy || ''}`;
          if (g.state !== 'victim') { g.state = 'victim'; g.victimOf = f.conn.id; g.at = f.at; g.ecnWhy = f.ecnWhy; }
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  // 線路本身有 CRC 錯誤：不是塞車，是訊框在線上壞掉了。交換器把壞的訊框丟掉，RDMA 一樣當成掉封包、整段重傳
  for (const f of live) {
    const bad = f.links.map((l) => crcLinks[l.key]).find(Boolean);
    if (!bad || f.state === 'drop') continue;
    f.state = 'crc'; f.gbps = f.ideal * 0.25; f.failDev = bad.dev; f.where = { dev: bad.dev, port: bad.port };
    f.dropPps = ((f.ideal * 1e9) / (8 * ROCE_PKT)) * 0.002;
    f.why = `${nm(state, bad.dev)} 的 ${bad.port} 一直有 CRC 錯誤（${bad.why}）：壞掉的訊框整個被丟掉，RDMA 把它當成掉封包、從那一個開始整段重傳 (go-back-N)，只剩 ${gb(f.gbps)} Gbps。PFC 與 ECN 管的是塞車，救不了線路本身的錯誤`;
  }
  // DLB 的 per-packet 模式：同一個 QP 的封包分散到好幾條路，到達的順序會亂。
  // RoCE 的 RC QP 收到順序不對的封包就當成掉了（回 NAK），送端從那一個開始整段重傳
  for (const f of live) {
    if (!f.spray || ['drop', 'ecn-only'].includes(f.state)) continue;
    const X = state.devices[f.spray.dev];
    f.state = 'reorder'; f.gbps = f.ideal * 0.3; f.failDev = f.spray.dev; f.where = { dev: f.spray.dev };
    f.oosPps = ((f.ideal * 1e9) / (8 * ROCE_PKT)) * 0.02;
    f.why = `${X.name} 的 DLB 是 per-packet 模式：同一條流的封包被分散到 ${f.spray.n} 條上行，每條路的延遲不一樣，到達的順序會亂。RoCE 的 RC QP 收到順序不對的封包就當成掉了、回 NAK，送端從那一個開始整段重傳 (go-back-N)，只剩 ${gb(f.gbps * f.spray.n)} Gbps 左右。per-packet 要搭配能重組亂序封包的網路卡；這一批網路卡要用 flowlet 模式`;
  }

  // PFC storm：故障的網路卡一直送 pause
  for (const key of stormSet) {
    const [hid, nic] = key.split(':'), H = state.devices[hid];
    if (!H) continue;
    const cab = state.cables.find((c) => (c.a.dev === hid && c.a.port === nic) || (c.b.dev === hid && c.b.port === nic));
    const o = cab && (cab.a.dev === hid && cab.a.port === nic ? cab.b : cab.a), L = o && state.devices[o.dev];
    const hr = hostRoce(H, nic), lp = L ? pfcOper(state, L.id, o.port) : { oper: false, cos: [] };
    const cos = hr.pfc.filter((c) => lp.oper && lp.cos.includes(c));
    const honored = cos.length > 0, wd = honored && wdOn(L, o.port);
    if (L) { const pr = port(L.id, o.port); if (lp.oper) pr.rxPause += 60000; if (honored && !wd) pr.stuck = true; if (wd) pr.wdShut = cos; }
    for (const f of live) {
      if (f.from === hid && f.nic === nic) { f.state = 'dead'; f.gbps = 0; f.failDev = hid; f.why = `${H.name} 的 ${nic} 故障了（一直送 pause），它自己的流量送不出去`; continue; }
      if (!(f.to === hid && f.toNicPort === nic)) continue;
      f.gbps = 0; f.failDev = hid;
      if (!honored) { f.state = 'dead'; f.why = `${H.name} 的 ${nic} 故障了，送給它的資料沒有人收`; continue; }
      if (wd) {
        f.state = 'wd'; f.why = `${H.name} 的 ${nic} 故障、一直送 pause：${L.name} 的 PFC watchdog 發現 ${o.port} 的佇列一直送不出去，把它關掉了（往這台的封包直接丟掉），沒有往回堵`;
        pq(L.id, o.port, qgAt(f, L.id)).wd += (f.ideal * 1e9) / (8 * ROCE_PKT);
        continue;
      }
      f.state = 'storm'; f.bk = f.links.length - 1;
      f.why = `${H.name} 的 ${nic} 故障、一直送 pause：${L.name} 的 ${o.port} 照著停下來，往它的佇列永遠送不出去`;
    }
    if (!honored || wd) continue;
    // 堵住的佇列往回暫停上游；同一條線、同一個優先權的流全部停住，再繼續往回堵
    for (let round = 0; round < 8; round++) {
      let changed = false;
      for (const f of live) {
        if (f.state !== 'storm' && f.state !== 'blocked') continue;
        for (let j = f.bk; j >= 1; j--) {
          if (hopBreak(f, j)) break; // 這一跳沒辦法暫停上游：在這裡丟掉，不再往回堵
          const c = cosAt(f, j), up = f.links[j - 1];
          if (!f.counted) { port(f.links[j].from, up.toPort).txPause += 2000; port(up.from, up.fromPort).rxPause += 2000; }
          for (const g of live) {
            if (g === f || ['storm', 'blocked', 'dead', 'wd'].includes(g.state)) continue;
            const gj = g.links.findIndex((l) => l.key === up.key);
            if (gj < 0 || cosAt(g, gj + 1) !== c) continue;
            g.state = 'blocked'; g.bk = gj; g.gbps = 0; g.failDev = L.id; g.where = { dev: L.id, port: o.port };
            g.why = `和往 ${H.name} 的流量共用 ${nm(state, up.from)} 的 ${up.fromPort}：${H.name} 的 ${nic} 故障、一直送 pause，${L.name} 往它的佇列送不出去，PFC 一路往回把上游暫停，整個 priority ${c} 都停住了（PFC storm）。${L.name} 要打開 PFC watchdog，卡住的佇列才會被關掉`;
            changed = true;
          }
        }
        f.counted = true;
      }
      if (!changed) break;
    }
  }
  // 每一段線路的送出端：送了多少（封包 / 秒）、這些流量在這台交換器屬於哪一個 qos-group（show queuing interface 用）
  for (const f of live) {
    f.links.forEach((l, j) => {
      pq(l.from, l.fromPort, j >= 1 ? qgAt(f, l.from) : 0).tx += (f.gbps * 1e9) / (8 * ROCE_PKT);
    });
  }
  // 把每個 QP 的結果加總回它的那一條連線：速率相加，狀態看最糟的那一個
  const RANK2 = { full: 0, ok: 1, victim: 2, pause: 3, 'ecn-only': 4, reorder: 5, crc: 6, drop: 7, blocked: 8, storm: 9, wd: 10, dead: 11 };
  const sum = (list, k) => list.reduce((a, x) => a + (x[k] || 0), 0);
  for (const c of res) {
    if (!c.ok) continue;
    const subs = live.filter((x) => x.conn === c);
    const worst = subs.reduce((a, b) => ((RANK2[b.state] || 0) > (RANK2[a.state] || 0) ? b : a));
    Object.assign(c, {
      gbps: sum(subs, 'gbps'), ideal: sum(subs, 'ideal'), state: worst.state, failDev: worst.failDev, where: worst.where, at: worst.at, ecnWhy: worst.ecnWhy, victimOf: worst.victimOf,
      markPps: sum(subs, 'markPps'), dropPps: sum(subs, 'dropPps'), pauseHz: sum(subs, 'pauseHz'), oosPps: sum(subs, 'oosPps'),
    });
    if (!worst.why) {
      // 沒有塞車、沒有掉封包，只是分到的頻寬少：說是和誰擠在哪一條線上（關卡的目標用）
      const slow = subs.reduce((a, b) => (b.gbps < a.gbps ? b : a)), n = (l) => live.filter((x) => x.links.some((y) => y.key === l.key)).length;
      const l = slow.links.map((x) => [x, n(x)]).sort((a, b) => cap[a[0].key] / a[1] - cap[b[0].key] / b[1])[0];
      if (l && l[1] > 1) c.share = `有 ${l[1]} 條流擠在 ${nm(state, l[0].from)} 的 ${l[0].fromPort}（往 ${nm(state, l[0].to)}，${cap[l[0].key]} Gbps），平分下來就是這麼多；看看別的上行是不是空的`;
    }
    c.why = worst.why && c.qps.length > 1 ? `${c.qps.length} 個 QP 一共 ${gb(c.gbps)} Gbps。其中 UDP 來源埠 ${c.qps[worst.qp].sport} 的那一個：${worst.why}` : worst.why;
    c.qps.forEach((q, n) => {
      const mine = subs.filter((x) => x.qp === n);
      q.gbps = sum(mine, 'gbps');
      // 這個 QP 沿路從哪些交換器的哪個埠出去（per-packet 的時候有好幾條）
      q.paths = mine.map((x) => x.links.slice(1).map((l) => ({ dev: l.from, port: l.fromPort })));
    });
  }
  const subs = live.map((x) => { const y = { ...x, conn: x.conn.id }; delete y.rc; delete y.rcDst; delete y.counted; return y; });
  return { flows: res, subs, ports, cong: cong.map((c) => ({ dev: c.l.from, port: c.l.fromPort, offered: c.offered, cap: cap[c.key], n: c.through.length })) };
}

/** 每一條流一行的說明（任務的紀錄、終端機用） */
export function flowLine(state, f) {
  const name = f.label || `${nm(state, f.from)} → ${nm(state, f.to)}`;
  if (!f.ok) return `${name}：不通（${f.why}）`;
  const tail = { full: '沒有塞車', ok: '塞車的地方有 ECN，送端自己降速', pause: '靠 PFC 暫停上游', victim: '被別人的 PFC 拖慢', 'ecn-only': '有 ECN、沒有 PFC', drop: '掉封包、重傳', reorder: '封包亂序、整段重傳', crc: '線路有 CRC 錯誤、重傳', storm: 'PFC storm', blocked: '被 PFC storm 堵住', wd: 'watchdog 關掉了佇列', dead: '網路卡故障' }[f.state] || '';
  return `${name}：${gb(f.gbps)} Gbps（理想 ${gb(f.ideal)}）${(f.qps || []).length > 1 ? ` · ${f.qps.length} 個 QP` : ''}${tail ? ' · ' + tail : ''}`;
}

/**
 * 訓練工作在背景一直跑：把每秒的 pause、丟棄、ECN 標記累加到計數器（state.dyn.roce），結果放在 state.rt.roce。
 * 在 recompute 的最後呼叫。
 */
export function roceTick(state, send) {
  const jobs = (state.rdma || []).filter((f) => f && f.on !== false);
  if (!jobs.length) { delete state.rt.roce; return; }
  const dyn = (state.dyn.roce ||= { ports: {}, flows: {} });
  const dt = dyn.t == null ? 0 : Math.max(0, state.clock - dyn.t);
  dyn.t = state.clock;
  const run = roceRun(state, jobs, send);
  state.rt.roce = run;
  for (const [k, p] of Object.entries(run.ports)) {
    const c = (dyn.ports[k] ||= { txPause: 0, rxPause: 0, dropIn: 0, byQ: {} });
    for (const x of ['txPause', 'rxPause', 'dropIn']) c[x] = (c[x] || 0) + p[x] * dt;
    for (const [g, v] of Object.entries(p.byQ)) { const q = (c.byQ[g] ||= { tx: 0, drop: 0, ecn: 0, wd: 0 }); for (const x of ['tx', 'drop', 'ecn', 'wd']) q[x] += v[x] * dt; }
    // watchdog 剛把佇列關掉：記一筆（交換器的紀錄用）
    if (p.wdShut && !c.shut) { c.shut = state.clock; (run.events ||= []).push({ dev: k.split(':')[0], port: k.split(':')[1], cos: p.wdShut }); }
    if (!p.wdShut && c.shut) delete c.shut;
  }
  for (const k of Object.keys(dyn.ports)) if (!run.ports[k] && dyn.ports[k].shut) delete dyn.ports[k].shut;
  // 訓練流量也算進每一段線路的負載（流量熱圖、之後的速度測試）與介面的計數器
  const load = (state.rt.load ||= {}), cnt = (state.rt.loadN ||= {});
  for (const x of run.subs) {
    for (const l of x.links) {
      load[l.key] = (load[l.key] || 0) + x.gbps * 1000; cnt[l.key] = (cnt[l.key] || 0) + 1;
      if (dt > 0) countBytes(state, l, (x.gbps * 1e9 * dt) / 8);
    }
  }
  for (const f of run.flows) {
    const c = (dyn.flows[f.id] ||= { mark: 0, drop: 0, pause: 0, bytes: 0, oos: 0 });
    c.oos = (c.oos || 0) + (f.oosPps || 0) * dt;
    c.mark += (f.markPps || 0) * dt; c.drop += (f.dropPps || 0) * dt; c.pause += (f.pauseHz || 0) * dt; c.bytes += f.gbps * 1e9 / 8 * dt;
  }
}
/** 某個埠累積的計數器（沒有就是 0） */
export function roceCounters(state, devId, pid) {
  const c = (((state.dyn || {}).roce || {}).ports || {})[devId + ':' + pid] || {}, byQ = c.byQ || {};
  const sum = (k) => Object.values(byQ).reduce((a, q) => a + (q[k] || 0), 0);
  return { txPause: c.txPause || 0, rxPause: c.rxPause || 0, dropIn: c.dropIn || 0, tx: sum('tx'), drop: sum('drop'), ecn: sum('ecn'), wd: sum('wd'), byQ };
}

/** 主機上跑 RDMA 的網路卡（GPU 伺服器後端的 rdmaN、儲存的 storN），依序是 mlx5_0、mlx5_1… */
export const rdmaNics = (d) => (d && !d.sw ? d.ifaces.filter((i) => /^(rdma|stor)\d/.test(i.id)) : []);
export const mlxName = (d, ifId) => { const n = rdmaNics(d).findIndex((i) => i.id === ifId); return n < 0 ? '' : 'mlx5_' + n; };
/** 一張網路卡累積的 RoCE 計數器：從經過它的每一條流加起來 */
export function nicCounters(state, devId, ifId) {
  const dyn = ((state.dyn || {}).roce || {}).flows || {}, run = (state.rt || {}).roce;
  const o = { cnpSent: 0, cnpHandled: 0, ecnMarked: 0, oos: 0, seqErr: 0, txBytes: 0, rxBytes: 0 };
  for (const f of (run && run.flows) || []) {
    const c = dyn[f.id];
    if (!c) continue;
    if (f.from === devId && f.nic === ifId) { o.cnpHandled += c.mark; o.seqErr += c.drop + (c.oos || 0); o.txBytes += c.bytes; }
    if (f.to === devId && f.toNicPort === ifId) { o.cnpSent += c.mark; o.ecnMarked += c.mark; o.oos += c.drop + (c.oos || 0); o.rxBytes += c.bytes; }
  }
  return o;
}
