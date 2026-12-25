// 頻寬：每段線路跑得到多快、背景流量的分配、傳輸速率
// （從 sim.js 拆出來的一部分；其他程式一律從 engine/sim.js 引入，不直接引入這裡）
import { meshHopMbps } from '../mesh.js';
import { callsTick } from '../voice.js';
import { classify, egressOf, markAlong, policyOf, shapeMbps } from '../qos.js';
import { nfAccount } from '../netflow.js';
import { findOwner } from './forward.js';
import { countBytes, countBcast, countFlood } from '../wire.js';
import { linkInfo } from '../model.js';
import { parseIp } from '../ip.js';
import { transact } from './transact.js';
import { hash } from './core.js';
import { TP_MBPS } from '../utm.js';
import { ckptFlows, ckptResult } from '../ckpt.js';
import { airOf, wifiEff, fairShare } from './wifi.js';

/** 一條背景流量的來源埠：整條連線從頭到尾是同一個（不然照埠雜湊的 ECMP 每次重算都會換一條路） */
export const flowSport = (f) => +f.sport || 49152 + (hash('flow/' + f.id) % 16384);

// ───────────────────────── 頻寬 ─────────────────────────

/**
 * 沿著一條已經走通的路徑，估算 TCP 實際跑得到多快。瓶頸是路徑上最慢的那一段：
 * - 全雙工的線大約跑得到標稱速率的九成多（扣掉標頭）。
 * - 半雙工（Hub）同一時間只能有一端在送，還會碰撞，實際只有四成左右。
 * - 雙工不一致：全雙工的那端不會等對方，半雙工的那端不斷碰撞、重傳，幾乎不能用。
 * - Wi-Fi 的實際吞吐量大約是連線速率的一半。
 */
/** 一段線路單方向實際跑得到的速率（Mbps）與說明 */
export function linkCap(state, h, eff = 0.94) {
  const li = linkInfo(state, h.from, h.fromPort);
  if (!li || li.down) return null;
  let c;
  if (li.mismatch) c = { mbps: Math.min(li.speed * 0.01, 2), note: `${li.speed} Mbps，但兩端的雙工不一致 (duplex mismatch)`, loss: 35, retr: 1800 };
  else if (li.half) c = { mbps: li.speed * 0.4, note: `${li.speed} Mbps 半雙工，會發生碰撞`, loss: 3, retr: 60 };
  // 光纖的光功率不夠：一部分訊框 CRC 錯誤被丟掉，TCP 一直以為塞車而降速（約 1% 的掉包就讓 TCP 只剩一百多 Mbps）
  else if (li.crcAt) c = { mbps: Math.min(li.speed * 0.94, 120), note: `${li.speed >= 1000 ? li.speed / 1000 + ' Gbps' : li.speed + ' Mbps'}，但${li.longDac ? `被動銅纜拉了 ${li.longDac.meters} 公尺（這個速率最長 ${li.longDac.max} 公尺）` : li.copperCrc ? '網路線接觸不良' : '光纖收到的光太弱'}，訊框有 CRC 錯誤、會掉封包`, loss: 2, retr: 400 };
  else c = { mbps: li.speed * eff, note: `${li.speed >= 1000 ? li.speed / 1000 + ' Gbps' : li.speed + ' Mbps'} 全雙工`, loss: 0, retr: 0 };
  // 這段線路被廣播或多點傳送佔掉了（狂送廣播的設備、泛洪的 IPTV 串流）：TCP 只拿得到剩下的
  const bc = ((state.rt && state.rt.bcast) || {})[h.cable + '>' + h.to] || 0;
  if (bc > 0.5) c = { ...c, mbps: Math.max(1, c.mbps - bc), note: `${c.note}，但其中約 ${Math.round(Math.min(bc, c.mbps))} Mbps 被${((state.rt && state.rt.mcast) || {})[h.cable + '>' + h.to] >= bc * 0.5 ? '多點傳送的串流（沒有被 IGMP snooping 擋下）' : '廣播封包'}佔掉`, loss: Math.max(c.loss, bc >= c.mbps * 0.8 ? 8 : 1), retr: Math.max(c.retr, bc >= c.mbps * 0.8 ? 300 : 20) };
  // 這段線路被洪水流量灌滿了（流量型的 DoS）：送的量比線路大，正常的封包和攻擊的封包一起被丟，TCP 幾乎跑不動
  const fl = ((state.rt && state.rt.flood) || {})[h.cable + '>' + h.to] || 0;
  if (fl > 0.5) {
    const full = fl >= li.speed * 0.98;
    c = { ...c, mbps: full ? Math.max(1, c.mbps * 0.02) : Math.max(1, c.mbps - fl), note: `${c.note}，但${full ? '整條線被洪水流量灌滿了' : `其中約 ${Math.round(fl)} Mbps 被洪水流量佔掉`}（流量型的 DoS：送過來的量比線路大，正常的封包在進這條線之前就和攻擊的封包一起被丟掉）`, loss: Math.max(c.loss, full ? 60 : 5), retr: Math.max(c.retr, full ? 2400 : 200) };
  }
  // 整形 (shape)：自己把送出去的速率壓在設定值以下
  const eg = egressOf(state, h);
  if (eg && eg.shape != null && eg.shape * 0.95 < c.mbps) c = { ...c, mbps: eg.shape * 0.95, note: `${c.note}，整形 (shape) 到 ${eg.shape} Mbps` };
  // 營運商的合約頻寬：超過的被管制 (police) 丟掉，TCP 一直被丟封包、一直重送，用不滿合約的頻寬
  if (eg && eg.cir) {
    const shaped = eg.shape != null && eg.shape <= eg.cir;
    if (!shaped && eg.cir * 0.85 < c.mbps) c = { ...c, mbps: eg.cir * 0.85, note: `實體 ${c.note}，但營運商的合約頻寬只有 ${eg.cir} Mbps，超過的被管制丟掉`, loss: Math.max(c.loss, 3), retr: Math.max(c.retr, 120) };
  }
  return c;
}
const dirKey = (h) => h.cable + '>' + h.to;

/**
 * 背景流量（例如夜間備份）：每一條持續地從一台主機送資料到另一個位址。
 * state.flows = [{ id, from, ip, port, mbps（想要的速率）, label, on }]
 * 依路徑上每一段剩下的頻寬分配（小的先滿足，近似 TCP 的公平分享），算進介面計數器，
 * 也記在 state.rt.load：之後的 iperf3、檔案傳輸會和它們搶同一條線。
 * 每一條的結果在 f.rt：{ mbps, where（瓶頸）, full（沒拿到想要的量）, sat（沿路塞滿的交換器 / 路由器出口）, via（中途經過的設備，去程與回程都算） }。
 * sat：自己要的量拿到了，但和別人共用的那一段已經滿了 —— 佇列一直是滿的，封包會被丟掉、重送，回應時間變長
 */
/** 一條流量走過的每一段（去程與回程都算）：[送出端的設備, 埠, 對面的設備]；via：中途經過的設備（不含起點與終點） */
function pathOf(f, res) {
  const segs = [], seen = new Set(), devs = new Set();
  let last = null;
  for (const h of res.hops) {
    if (h.wave || h.proto === 'arp' || !h.cable || h.wifi) continue;
    if (!h.reply) last = h.to;
    devs.add(h.from); devs.add(h.to);
    const k = h.from + ':' + h.fromPort;
    if (!seen.has(k)) { seen.add(k); segs.push([h.from, h.fromPort, h.to]); }
  }
  devs.delete(f.from); devs.delete(last);
  return { segs, via: [...devs] };
}
/**
 * 連線有沒有被「切斷」：上一次還在跑的流量，這一次它原本走的某一段線路斷了（設備關機、重新開機、介面被關掉、線被拔掉），
 * 或是整條不通了 —— 正在路上的封包被丟掉，這條連線就斷了。
 * 先把流量引走（路由改走別條，原本的線路都還在）不算：封包一個都沒有掉。
 * 記在 state.dyn.outages = [{ at, id, label, how: 'boot' | 'off' | 'link' | 'blocked', dev?, link?, why? }]（最多留 40 筆），關卡可以檢查
 */
function noteCut(state, f, segs, rate, why) {
  const dyn = state.dyn, rt = state.rt, prev = (dyn.fpath ||= {})[f.id];
  if (prev) {
    const gone = (x) => !!(state.down || {})[x] || (rt.booting || {})[x] > 0 || !!(rt.off || {})[x];
    const dead = prev.find(([from, port, to]) => !rt.links[from + ':' + port] || gone(from) || gone(to));
    if (dead || !(rate > 0)) {
      const dev = dead ? [dead[0], dead[2]].find(gone) || null : null;
      const list = (dyn.outages ||= []);
      list.push({ at: state.clock || 0, id: f.id, label: f.label || f.id, how: dev ? ((rt.booting || {})[dev] > 0 ? 'boot' : 'off') : dead ? 'link' : 'blocked',
        ...(dev ? { dev } : {}), ...(dead ? { link: dead[0] + ':' + dead[1] } : {}), ...(why ? { why } : {}) });
      if (list.length > 40) list.shift();
    }
  }
  if (rate > 0 && segs && segs.length) dyn.fpath[f.id] = segs; else delete dyn.fpath[f.id];
}
export function flowsTick(state) {
  const dyn = state.dyn, now = state.clock;
  const dt = dyn.flowT == null ? 0 : Math.max(0, now - dyn.flowT);
  dyn.flowT = now;
  const load = {}, count = {}, qload = {};
  state.rt.load = load; state.rt.loadN = count; state.rt.qload = qload;
  // 多點傳送的串流（固定速率）：也算進每一段的負載（流量熱圖看得到）
  for (const [k, v] of Object.entries(state.rt.mcast || {})) load[k] = (load[k] || 0) + v;
  // 洪水流量（流量型的 DoS）：一樣算進每一段的負載
  for (const [k, v] of Object.entries(state.rt.flood || {})) load[k] = (load[k] || 0) + v;
  const Q = (dk, h) => { const q = (qload[dk] ||= { offered: 0, fixed: 0, rate: 0, elastic: [], byCls: {} }); if (h && !q.h) q.h = h; return q; };
  // 網路攝影機的影像串流：每台往自己的 NVR 送（d.cam = { nvr, mbps }），結果記在 state.rt.cams[攝影機]
  const camFlows = Object.values(state.devices).filter((d) => d.cam && d.cam.nvr && +d.cam.mbps > 0 && !(state.down || {})[d.id] && !(state.rt.off || {})[d.id])
    .map((d) => ({ id: 'cam:' + d.id, from: d.id, ip: d.cam.nvr, port: 554, mbps: +d.cam.mbps, label: `${d.name} 的影像`, cam: true }));
  state.rt.cams = Object.fromEntries(camFlows.map((f) => [f.from, f]));
  // 訓練工作寫 checkpoint：每台節點一條往 NFS 掛載來源的流量（能跑多快就跑多快），結果整理在 state.rt.ckpt
  const ck = ckptFlows(state);
  const flows = [...(state.flows || []).filter((f) => f.on !== false && state.devices[f.from]), ...camFlows, ...ck.flows];
  // 已經停掉（或刪掉）的流量：不再記它走哪條路，之後重新開始不算「被切斷」
  if (dyn.fpath) { const act = new Set(flows.map((f) => f.id)); for (const k of Object.keys(dyn.fpath)) if (!act.has(k)) delete dyn.fpath[k]; }
  // 1. 每條流量走哪一條路
  const items = [];
  for (const f of flows) {
    const ip = typeof f.ip === 'number' ? f.ip : parseIp(f.ip || '');
    const res = ip == null ? null : transact(state, f.from, { proto: 'tcp', dst: ip, dport: +f.port || 5201, sport: flowSport(f), quiet: true, ...(f.bulk ? { bulk: f.bulk } : {}) }); // f.bulk = 'up'：資料是從這一端送出去的（寫入），MTU 的問題出在去程
    if (!res || !res.ok) { f.rt = { mbps: 0, why: res ? res.reason : '目的位址不正確' }; noteCut(state, f, null, 0, f.rt.why); continue; }
    // TCP 的 SYN 與 ACK 走同一條路：每一段只算一次
    const once = new Set();
    const hops = res.hops.filter((h) => !h.wave && !h.reply && h.proto !== 'arp' && h.cable && !h.wifi && !once.has(dirKey(h)) && once.add(dirKey(h)));
    const caps = hops.map((h) => linkCap(state, h));
    // 管制 (police)：進來的介面的 service-policy input、出去的介面的 service-policy output，這條流量所屬的 class 有 police 的話，
    // 那個 class 的總量不能超過 police 的速率（多的直接丟掉，TCP 就慢下來）
    const cons = [];
    const p0 = { proto: 'tcp', kind: 'tcp', src: res.srcIp, dst: ip, dport: +f.port || 5201, dscp: +f.dscp || 0 };
    for (const h of hops) {
      const to = state.devices[h.to];
      const ii = to && to.routing && to.ifaces.find((y) => y.qosIn && ((y.bind.t === 'port' && y.bind.port === h.toPort) || (y.bind.t === 'sub' && y.bind.port === h.toPort && y.bind.vlan === h.tag)));
      const pi = ii && policyOf(to, ii.qosIn), ci = pi && classify(to, pi, p0);
      if (ci && ci.police) cons.push({ key: `pin|${to.id}|${ii.id}|${ci.cls}`, mbps: ci.police.bps / 1e6, where: `${to.name} 的 ${ii.label} 進來時被管制（service-policy input ${ii.qosIn}，class ${ci.cls} police ${ci.police.bps} bps）` });
      const eg = egressOf(state, h);
      const co = eg && eg.policy && classify(eg.dev, eg.policy, p0);
      if (co && co.police) cons.push({ key: `pout|${eg.dev.id}|${eg.iface.id}|${co.cls}`, mbps: co.police.bps / 1e6, where: `${eg.dev.name} 的 ${eg.iface.label} 出去時被管制（class ${co.cls} police ${co.police.bps} bps）` });
      // class 裡的 shape：只有這個 class 的流量排隊延後送，其他的照介面的速率
      if (co && co.shape && eg.shape == null) { const mb = shapeMbps(co, eg.phys); cons.push({ key: `pshape|${eg.dev.id}|${eg.iface.id}|${co.cls}`, mbps: mb * 0.95, where: `${eg.dev.name} 的 ${eg.iface.label} 出去時被整形（class ${co.cls} shape average 到 ${Math.round(mb * 100) / 100} Mbps）` }); }
    }
    // 經過無線的那一段：送的這一端是用戶端的話，它的連線速率決定同樣的資料要佔掉多少空中時間
    let air = null;
    const wh = +f.mbps > 0 ? res.hops.find((h) => h.wifi && !h.reply && !h.wave && !h.mesh) : null;
    if (wh) {
      const cd = [state.devices[wh.from], state.devices[wh.to]].find((d) => d && d.ifaces.some((i) => i.rt && i.rt.assoc && (i.rt.assoc.ap === wh.from || i.rt.assoc.ap === wh.to)));
      const a = cd && cd.ifaces.map((i) => i.rt && i.rt.assoc).find((x) => x && (x.ap === wh.from || x.ap === wh.to));
      const apd = a && state.devices[a.ap];
      if (apd) {
        const A0 = airOf(state, apd, a.band, cd.id), E0 = wifiEff(state, apd, a.band);
        let capMbps = Math.max(0.05, a.rate * 0.5 * (1 - A0.beacon) * E0.eff);
        // airtime fairness：這一台最多只能用平均的那一份空中時間
        const fs0 = apd.wifi && apd.wifi.atf ? fairShare(state, apd, a.band, A0.beacon) : null;
        const fair = fs0 != null && a.rate * 0.5 * fs0 < capMbps;
        if (fair) capMbps = Math.max(0.05, a.rate * 0.5 * fs0);
        air = { ap: apd.id, band: a.band, dev: cd.id, rate: a.rate };
        cons.push({ key: `air|${apd.id}|${a.band}|${cd.id}`, mbps: capMbps, where: fair ? `${cd.name} 的 Wi-Fi（連線速率只有 ${a.rate} Mbps；${apd.name} 開了 airtime fairness，它只能用 ${Math.round(fs0 * 100)}% 的空中時間）` : `${cd.name} 的 Wi-Fi（連線速率只有 ${a.rate} Mbps，實際大約送得出一半；${apd.name} 的空中時間已經被它佔滿）` });
      }
    }
    for (const u of utmCaps(state, res.utm, f.id + '|' + (res.sport ?? 0))) cons.push(u);
    items.push({ f, hops: hops.filter((h, n) => caps[n]), caps: caps.filter(Boolean), cons, want: Math.max(0, +f.mbps || 0), rate: 0, ip, res, src: res.srcIp, sport: res.sport ?? 0, dport: +f.port || 5201, air });
  }
  // 2. max-min 公平分配（近似 TCP）：所有流量一起慢慢加速，某一段線路滿了，經過它的流量就停在那裡；
  //    想要的量比較少的，拿到想要的就停。剩下的頻寬繼續分給其他還能加速的流量
  const cap = {}, used = {};
  for (const x of items) {
    x.hops.forEach((h, n) => { cap[dirKey(h)] = x.caps[n].mbps; });
    for (const c of x.cons) cap[c.key] = c.mbps;
    x.keys = [...x.hops.map(dirKey), ...x.cons.map((c) => c.key)];
  }
  let active = items.filter((x) => x.want > 0 && (x.hops.length || x.air));
  for (let round = 0; active.length && round < 64; round++) {
    const cnt = {};
    for (const x of active) for (const k of x.keys) cnt[k] = (cnt[k] || 0) + 1;
    let inc = Infinity;
    for (const [k, n] of Object.entries(cnt)) inc = Math.min(inc, (cap[k] - (used[k] || 0)) / n);
    for (const x of active) inc = Math.min(inc, x.want - x.rate);
    inc = Math.max(0, inc);
    for (const x of active) { x.rate += inc; for (const k of x.keys) used[k] = (used[k] || 0) + inc; }
    active = active.filter((x) => x.rate < x.want - 1e-6 && x.keys.every((k) => cap[k] - used[k] > 1e-6));
  }
  // 固定速率的流量在每台基地台佔掉多少空中時間（別的用戶端只拿得到剩下的）
  state.rt.airUse = {};
  for (const x of items) {
    if (!x.air || !(x.rate > 0)) continue;
    (state.rt.airUse[x.air.ap + '|' + x.air.band] ||= []).push({ dev: x.air.dev, mbps: Math.round(x.rate * 10) / 10, rate: x.air.rate, air: x.rate / (x.air.rate * 0.5), label: x.f.label || '' });
  }
  // 安全檢查引擎被背景流量用掉多少（每一台）
  state.rt.utmLoad = {};
  for (const x of items) for (const c of x.cons) if (c.key.startsWith('utm|')) state.rt.utmLoad[c.key.slice(4)] = (state.rt.utmLoad[c.key.slice(4)] || 0) + x.rate;
  // 3. 記下每一段的負載、每個出口佇列看到的量（給 QoS 與通話品質用）
  for (const x of items) {
    const { f, hops, res, ip } = x;
    const pkt = { proto: 'tcp', kind: 'tcp', src: res.seenSrc ?? res.srcIp, dst: ip, dport: +f.port || 5201 };
    const marks = markAlong(state, hops, { ...pkt, dscp: +f.dscp || 0 });
    let upto = x.want, where = '', worst = Infinity;
    hops.forEach((h, n) => {
      const c = x.caps[n], k = dirKey(h);
      // 這個出口看到的量：上游最窄的地方已經把它限制住了
      const q = Q(k, h), eg = egressOf(state, h);
      q.offered += upto; q.elastic.push(f.id); q.rate += x.rate;
      const cls = eg && eg.queues ? classify(eg.dev, eg.queues, { ...pkt, dscp: marks[n] }).cls : null;
      if (cls) { const b = (q.byCls[cls] ||= { n: 0, fixed: 0, rate: 0 }); b.n++; b.rate += x.rate; }
      upto = Math.min(upto, c.mbps);
      load[k] = (load[k] || 0) + x.rate; count[k] = (count[k] || 0) + 1;
      // 瓶頸：這條流量經過、已經被塞滿的那一段（有好幾段就挑最窄的）
      if (cap[k] - (used[k] || 0) <= 1e-6 && c.mbps < worst) { worst = c.mbps; where = `${state.devices[h.from].name} ↔ ${state.devices[h.to].name}（${c.note}${(count[k] || 0) > 1 || items.filter((y) => y.hops.some((g) => dirKey(g) === k)).length > 1 ? `，和其他 ${items.filter((y) => y !== x && y.hops.some((g) => dirKey(g) === k)).length} 條流量平分` : ''}）`; }
    });
    const pol = x.cons.find((c) => cap[c.key] - (used[c.key] || 0) <= 1e-6);
    if (pol) where = pol.where;
    const path = pathOf(f, res);
    f.rt = { mbps: Math.round(x.rate * 10) / 10, where, full: x.rate < x.want - 0.5, ...(pol ? { policed: true } : {}), via: path.via };
    noteCut(state, f, path.segs, x.rate, '');
    if (dt > 0) for (const h of hops) countBytes(state, h, (x.rate * 1e6 * dt) / 8);
  }
  ckptResult(state, ck.flows, ck.bad);
  // 沿路塞滿的出口（送出端是交換器或路由器、而且不只這一條流在用）：挑最擠的那一個。要等每一段有幾條流都數完才知道
  for (const x of items) {
    let sat = null;
    x.hops.forEach((h, n) => {
      const k = dirKey(h), from = state.devices[h.from];
      if (!from || from.kind === 'host' || (count[k] || 0) < 2 || cap[k] - (used[k] || 0) > cap[k] * 0.02) return;
      if (!sat || count[k] > sat.n) sat = { dev: h.from, port: h.fromPort, n: count[k], mbps: Math.round(x.caps[n].mbps) };
    });
    if (sat) x.f.rt.sat = sat;
  }
  // NetFlow：有開 NetFlow 的路由器記下每條流量；匯出到收集器（UDP 送得到才算）
  if (dt > 0 && items.length) {
    const reach = {};
    nfAccount(state, items, dt, (d, ex) => {
      const k = d.id + '>' + ex.ip + ':' + ex.port;
      if (reach[k] == null) {
        const dst = parseIp(ex.ip), owner = dst != null ? findOwner(state, dst) : null;
        const r = owner ? transact(state, d.id, { proto: 'udp', dst, dport: +ex.port || 2055, quiet: true }) : { ok: false };
        reach[k] = r.ok && owner && (owner.services || []).some((s) => s.proto === 'udp' && s.port === (+ex.port || 2055)) ? owner.id : false;
      }
      return reach[k] || null;
    });
  }
  // 狂送的廣播：算進每一段線路的計數器（broadcasts）
  if (dt > 0) for (const [k, mbps] of Object.entries(state.rt.bcast || {})) {
    const cut = k.lastIndexOf('>'), cable = k.slice(0, cut), to = k.slice(cut + 1), c = state.cables.find((x) => x.id === cable);
    if (!c) continue;
    const [A, B] = c.a.dev === to ? [c.b, c.a] : [c.a, c.b];
    countBcast(state, { cable, from: A.dev, fromPort: A.port, to: B.dev, toPort: B.port }, (mbps * 1e6 * dt) / 8);
  }
  // 洪水流量：算進每一段線路的計數器（show interfaces 的 input rate 看得到）
  if (dt > 0) for (const e of ((state.rt.dos || {}).list || [])) for (const h of e.loads || []) countFlood(state, h, (h.mbps * 1e6 * dt) / 8);
  // 進行中的通話：每個方向一條固定速率的語音流量，品質看沿路每個出口佇列的狀況
  callsTick(state, Q, dt);
  // 壅塞的佇列一直在丟封包：累計起來給 show policy-map interface 的 total drops
  if (dt > 0) {
    const drops = (dyn.qdrop ||= {});
    for (const [k, q] of Object.entries(qload)) {
      if (!q.elastic.length || !q.h) continue;
      const eg = egressOf(state, q.h);
      if (!eg || q.offered < eg.rate * 0.98) continue;
      const list = eg.queues ? Object.entries(q.byCls) : [['fifo', { n: q.elastic.length, rate: q.rate }]];
      for (const [cls, b] of list) {
        if (!b.n) continue;
        const c = eg.queues && eg.queues.find((x) => x.cls === cls);
        if (c && c.priority) continue;
        const p = c && c.fq ? 0.002 : Math.min(0.12, 0.02 + 0.015 * b.n);
        drops[k + '|' + cls] = (drops[k + '|' + cls] || 0) + Math.round((b.rate * 1e6 * p * dt) / 12000);
      }
    }
  }
}
export const dirKeyOf = (h) => dirKey(h);

/** 某條線路目前的使用率（兩個方向取比較高的那一個），給關卡檢查用 */
export function linkUtil(state, devId, pid) {
  const l = state.rt.links[devId + ':' + pid];
  if (!l) return null;
  const a = { cable: l.cable, from: devId, fromPort: pid, to: l.dev, toPort: l.port }, b = { cable: l.cable, from: l.dev, fromPort: l.port, to: devId, toPort: pid };
  const ca = linkCap(state, a);
  if (!ca) return null;
  const load = Math.max((state.rt.load || {})[dirKey(a)] || 0, (state.rt.load || {})[dirKey(b)] || 0);
  return { mbps: load, cap: ca.mbps, util: Math.min(100, (load / ca.mbps) * 100), note: ca.note };
}

/** TCP 的有效載荷佔線路上位元的比例：每個區段還有 40 位元組的 IP + TCP 標頭、38 位元組的乙太網路標頭、前導碼與訊框間隔 */
const payloadRatio = (mss) => mss / (mss + 40 + 38);
/**
 * 經過的 FortiGate 的安全檢查引擎：每一台最多處理 TP_MBPS。HA 的 Active-Active：主要機把連線分給兩台（依連線雜湊），
 * 兩台各自有一份上限；Active-Passive 只有主要機在做。key 是「哪一台在做」
 */
export function utmCaps(state, utm, seed) {
  const out = [];
  for (const u of utm || []) {
    const fg = state.devices[u.dev], tp = fg && TP_MBPS[fg.model];
    if (!tp) continue;
    const r = fg.rt && fg.rt.ha, aa = fg.ha && fg.ha.mode === 'a-a' && r && r.role === 'primary' && r.peer && !r.alone && !r.lost;
    const unit = aa && hash('aa/' + seed) % 2 ? state.devices[r.peer] : fg;
    out.push({ key: 'utm|' + unit.id, mbps: tp, unit: unit.id, where: `${unit.name} 的安全檢查引擎（IPS、防毒、應用程式控管）：一台最多大約 ${tp} Mbps（Threat Protection）${aa ? '；Active-Active，連線分給兩台處理' : ''}` });
  }
  return out;
}
export function throughput(state, hops, mss = 1460, down = false, utm = null) {
  let best = Infinity, where = '', dev = null, loss = 0, retr = 0;
  const eff = 0.94 * (payloadRatio(mss) / payloadRatio(1460)); // MSS 1460（MTU 1500）跑得到 94%，Jumbo Frame 大約 98%
  const seen = new Set();
  let ack = null; // ACK 走的那個方向上，被洪水流量灌滿的那一段
  for (const h of hops) {
    // down：資料從伺服器往用戶端送（下載），看回程那幾段
    if (h.wave || h.proto === 'arp' || h.proto === 'dhcp') continue;
    if (down ? !h.reply : h.reply) {
      const fl = h.cable ? ((state.rt && state.rt.flood) || {})[dirKey(h)] || 0 : 0, li = fl ? linkInfo(state, h.from, h.fromPort) : null;
      if (!ack && li && fl >= li.speed * 0.98) ack = h; // 第一段被灌滿的（最靠近來源的那一條）
      continue;
    }
    let mbps, note;
    if (h.mesh) {
      // Wi-Fi mesh 的無線回程
      const m = (state.rt.meshUp || {})[h.from] && state.rt.meshUp[h.from].parent === h.to ? state.rt.meshUp[h.from] : (state.rt.meshUp || {})[h.to];
      mbps = m && m.rate ? meshHopMbps(m) : 20;
      note = `mesh 的無線回程（${m ? m.rate : '?'} Mbps，${m ? m.rssi : '?'} dBm；和用戶端共用同一個 5 GHz 無線電）`;
    } else if (h.wifi) {
      const a = [state.devices[h.from], state.devices[h.to]].flatMap((d) => d.ifaces).map((i) => i.rt.assoc).find((x) => x && (x.ap === h.from || x.ap === h.to));
      const rate = a ? a.rate : 54;
      mbps = rate * 0.5;
      note = `Wi-Fi 連線速率 ${rate} Mbps${a && a.mlo ? `（MLO：${a.mlo.links.map((l) => `${l.band === '6GHz' ? '6' : '5'} GHz ${l.rate}`).join(' ＋ ')}）` : a && a.width === 320 ? '（6 GHz 320 MHz）' : ''}${a && a.noisy ? '（頻道互相干擾）' : ''}`;
      // 一大群用戶端搶著送：效率打折（OFDMA 讓 Wi-Fi 6 的用戶端不必各自搶）
      const apE = a && state.devices[a.ap], E = apE && apE.wifi ? wifiEff(state, apE, a.band) : { eff: 1, n: 0 };
      if (E.eff < 0.97) { mbps *= E.eff; note += `，${E.n} 台用戶端搶同一個頻道，只剩 ${Math.round(E.eff * 100)}% 的時間在傳資料${E.ofdma ? '（OFDMA 已經打開）' : '（沒有開 OFDMA）'}`; }
      // 基地台在用最低速率送多點傳送：剩下的空中時間才輪得到一般的資料
      const air = a ? ((state.rt.mair || {})[a.ap] || 0) : 0;
      if (air > 0.02) { mbps = Math.max(0.1, mbps * Math.max(0.01, 1 - air)); note += `，但基地台${air >= 1 ? '全部的' : '有 ' + Math.round(air * 100) + '% 的'}空中時間都在用最低速率送多點傳送的串流`; }
      // 空中時間：信標（每個 SSID 用最低的基本速率送）與別的用戶端佔掉的，剩下的才輪得到這一台
      const apd = a && state.devices[a.ap];
      if (apd && apd.wifi) {
        const me = state.devices[h.from] === apd ? h.to : h.from, A = airOf(state, apd, a.band, me);
        if (A.used > 0.1) {
          mbps = Math.max(0.1, mbps * Math.max(0.02, 1 - A.used));
          const hog = A.users.slice().sort((x, y) => y.air - x.air)[0];
          note += `，但 ${apd.name} 有 ${Math.round(A.used * 100)}% 的空中時間被佔掉了：${hog ? `${state.devices[hog.dev].name} 用 ${hog.rate} Mbps 的連線速率在送 ${hog.mbps} Mbps 的資料（佔 ${Math.round(Math.min(0.98, hog.air) * 100)}%）` : ''}${hog && A.beacon > 0.03 ? '、' : ''}${A.beacon > 0.03 ? `${A.ssids} 個 SSID 的信標用 ${A.low} Mbps 送（佔 ${Math.round(A.beacon * 100)}%）` : ''}`;
        }
      }
    } else {
      if (!h.cable || seen.has(h.cable)) continue;
      seen.add(h.cable);
      const c = linkCap(state, h, eff);
      if (!c) continue;
      ({ mbps, note } = c);
      loss = Math.max(loss, c.loss); retr = Math.max(retr, c.retr);
      // 這條線上已經有背景流量：TCP 大致上平分，但別人用不完的也拿得到
      const L = (state.rt.load || {})[dirKey(h)] || 0, n = (state.rt.loadN || {})[dirKey(h)] || 0;
      if (L > 0.5) {
        const share = Math.max(mbps - L, mbps / (n + 1));
        if (share < mbps) { mbps = share; note += `，和 ${n} 條背景流量共用（已經用掉 ${Math.round(L)} Mbps）`; }
      }
    }
    if (mbps < best) { best = mbps; dev = h.from; where = `${state.devices[h.from].name} ↔ ${state.devices[h.to].name}（${note}）`; }
  }
  if (best === Infinity) return { mbps: 0, where: '', dev: null, loss: 0, retr: 0 };
  // 資料走的方向是空的，但 ACK 回來的那條線被灌滿：ACK 掉了大半，送的那一端一直等、一直重送，只跑得到三成左右
  if (ack && best > 5) { best *= 0.3; dev = ack.from; loss = Math.max(loss, 20); retr = Math.max(retr, 900); where = `${state.devices[ack.from].name} ↔ ${state.devices[ack.to].name}（資料走的方向沒有塞，但 ACK 回來的那個方向被洪水流量灌滿了：ACK 掉了大半，傳送端一直在等、一直重送）`; }
  // 安全檢查引擎的上限（一條連線只會在一台上處理：Active-Active 也一樣）；背景流量已經用掉的要扣掉
  for (const u of utmCaps(state, utm, 'probe')) {
    const used = ((state.rt && state.rt.utmLoad) || {})[u.unit] || 0, room = Math.max(u.mbps / 10, u.mbps - used);
    if (room < best) { best = room; dev = u.unit; where = u.where + (used > 1 ? `，背景流量已經用掉 ${Math.round(used)} Mbps` : ''); }
  }
  if (hops.some((h) => h.proto === 'esp' || h.natt)) best *= 0.9; // 加密與多一層標頭的負擔
  else if (hops.some((h) => h.proto === 'gre')) best *= 0.98; // GRE 多 24 位元組的標頭
  return { mbps: best >= 10 ? Math.round(best) : Math.round(best * 10) / 10, where, dev, loss, retr };
}
