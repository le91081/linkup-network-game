// EIGRP：傳統模式（router eigrp <AS>、ipv6 router eigrp <AS>）與 named mode（router eigrp <名稱> → address-family ipv4 / ipv6）
//
// - network <網段> <萬用遮罩>：IP 落在範圍內的介面跑 EIGRP（送 Hello、宣告它的網段）。IPv6 沒有 network 敘述：
//   傳統模式在介面上 ipv6 eigrp <AS>；named mode 的 address-family ipv6 一開就涵蓋所有啟用 IPv6 的介面（af-interface 底下 shutdown 才排除）
// - 鄰居：同一個 AS、K 值一樣、在同一個子網路（IPv6 用 link-local，不檢查）、驗證一致（MD5 + key chain，named mode 另有 HMAC-SHA-256）。
//   Hello / Hold 時間不一樣沒關係（和 OSPF 不同）
// - 鄰居不見了：介面斷線馬上知道；隔著交換器的話要等 Hold time（預設 15 秒，由對方的設定決定）到期，這段時間封包被丟進黑洞
// - metric（K1 = K3 = 1）：傳統是 256 ×（10⁷ ÷ 最小頻寬 kbps ＋ 延遲總和 µs ÷ 10）；named mode 是 64 位元的 wide metric：
//   65536 × 10⁷ ÷ 最小頻寬 ＋ 延遲總和 (ps) × 65536 ÷ 10⁶，放進路由表時除以 rib-scale 128。超過 1 Gbps 又沒設 bandwidth 的介面，
//   wide metric 的預設延遲是 10¹³ ÷ 頻寬（10G 是 1 µs、Loopback 是 1.25 µs）
// - DUAL：FD 最小的是 successor；報告距離 (RD) 比 FD 小的鄰居是 feasible successor（不會造成迴圈的備援）。
//   successor 不見了、又沒有 feasible successor：這條路變成 Active，問 (Query) 所有不是 stub 的鄰居，全部回覆 (Reply) 才裝新的路。
//   還沒發現對方已經不在的鄰居永遠不會回：要等它的 Hold time 到期；Active timer（3 分鐘）先到就是 stuck in active (SIA)，把那個鄰居重設。
//   一半的時間（90 秒）先送 SIA-Query
// - eigrp stub [receive-only | connected static summary redistributed]：只宣告自己的直連 / 靜態 / 彙總 / 重分配的路（預設 connected summary），
//   從別的鄰居學來的不再轉告（不會被當成過路的路由器）；鄰居也不會問 stub 路由器 (Query)
// - variance n：FD 不超過最佳 n 倍的 feasible successor 也放進路由表（不等價負載分擔）
// - split horizon：從某個介面學到的路不再從那個介面送回去（DMVPN 的 hub 要關掉）
// - 彙總：從那個介面送出去時，範圍內的網段合成一筆彙總；自己多一筆指向 Null0 的路（管理距離 5）
// - redistribute static / connected / ospf（只有 IPv4）：外部路由 (D EX，AD 170)；static 與 ospf 要給 metric（或 default-metric）
//
// 設定：
//   d.eigrp  = IPv4：{ as, name?, nets: [{ net, bits }], passive: [介面], passiveDefault, noPassive: [介面], rid, variance, maxPaths, k: [K1..K5],
//              redist: [{ src, metric }], defMetric, dist, stub: { recv, conn, static, sum, redist }, afIf: { default | 介面 id: { hello, hold, auth, sum, noSplit, shut } } }
//   d.eigrp6 = IPv6：同樣的欄位（沒有 nets、redist），另外 shut（傳統模式的 shutdown）；name 有值就是 named mode 的 address-family ipv6
//   介面（傳統模式）：i.eigrpHello、i.eigrpHold、i.eigrpAuth = { md5, chain }、i.eigrpDelay（十微秒，所有模式共用）、i.eigrpSum = [{ net, bits }]、i.eigrpNoSplit；
//     IPv6：i.eigrp6（AS）、i.eigrp6Hello、i.eigrp6Hold、i.eigrp6Auth、i.eigrp6Sum = ['前綴/長度']、i.eigrp6NoSplit
//   d.keyChains = { 名稱: [{ id, str }] }
// 執行期：d.rt.eigrp / d.rt.eigrp6 = { as, rid, named, wide, ifs: { 介面: { peers, passive, hello, hold, why: [] } }, nbrs: [...], topo: { 'net/bits': {...} } }
//   state.dyn.eigrpAdj / eigrp6Adj（鄰居的計時）、eigrpPrev / eigrp6Prev（上一次收斂的 FD 與 successor）、eigrpAct / eigrp6Act（Active 的路）
import { fmtIp, netOf, parseIp } from './ip.js';
import { fmtIp6, net6, parseCidr6 } from './ip6.js';
import { l2Explore } from './sim/l2.js';
import { NULL0, vrfOf } from './sim/core.js';
import { linkInfo } from './model.js';
import { rmRoute } from './policy.js';

export const EIGRP_AD = 90, EIGRP_EX_AD = 170, EIGRP_SUM_AD = 5;
export const K_DEFAULT = [1, 0, 1, 0, 0];
/** wide metric 的比例與 rib-scale */
export const WIDE_SCALE = 65536, RIB_SCALE = 128;
/** Active timer（秒）：這麼久還沒收齊回覆就是 stuck in active；一半的時候先送 SIA-Query */
export const ACTIVE_TIMER = 180;
export const eigrpOn = (d) => !!(d && d.eigrp && +d.eigrp.as > 0);
export const eigrp6On = (d) => !!(d && d.eigrp6 && +d.eigrp6.as > 0);
/** 這台設備的 EIGRP 是不是 named mode（任一個 address-family 有名稱） */
export const eigrpName = (d) => (d && ((d.eigrp && d.eigrp.name) || (d.eigrp6 && d.eigrp6.name))) || null;
/** network 敘述沒寫萬用遮罩：用有類別的網段（A 類 /8、B 類 /16、C 類 /24） */
export const classBitsOf = (ip) => (ip == null ? null : (ip >>> 24) < 128 ? 8 : (ip >>> 24) < 192 ? 16 : 24);
const isLoop = (i) => i.bind && i.bind.t === 'loop';
const isGre = (i) => i.bind && i.bind.t === 'gre';

/** stub 的選項 → show ip protocols 的寫法（eigrp stub 沒有選項＝connected summary） */
export const stubText = (s) => (!s ? '' : s.recv ? 'receive-only' : [s.conn && 'connected', s.static && 'static', s.sum && 'summary', s.redist && 'redistributed'].filter(Boolean).join(', '));

/** 這個介面有沒有跑 EIGRP（IPv4）：IP 落在某一條 network 敘述裡（這個模擬的 EIGRP 只在全域的路由表）；named mode 的 af-interface shutdown 排除 */
export function eigrpIf(d, i) {
  if (!eigrpOn(d) || vrfOf(i) || !i.rt || i.rt.ip == null) return false;
  if (d.eigrp.name && afIfOf(d.eigrp, i).shut) return false;
  return (d.eigrp.nets || []).some((n) => netOf(i.rt.ip, n.bits) === n.net);
}
/** 這個介面有沒有跑 EIGRP for IPv6 */
export function eigrp6If(d, i) {
  const c = d.eigrp6;
  if (!eigrp6On(d) || c.shut || !d.v6routing || !i.rt || !i.rt.v6 || i.rt.v6.ll == null) return false;
  if (c.name) return !afIfOf(c, i).shut;
  return i.eigrp6 != null && +i.eigrp6 === +c.as;
}
/** passive-interface：傳統模式寫在 router 底下，named mode 寫在 af-interface 底下（存成一樣的清單） */
export const passiveOf = (c, i) => (c.passiveDefault ? !(c.noPassive || []).includes(i.id) : (c.passive || []).includes(i.id));
export const eigrpPassive = (d, i) => passiveOf(d.eigrp, i);
/** 管理距離 [內部, 外部]：distance eigrp <內部> <外部> */
export const distOf = (c) => (Array.isArray(c && c.dist) ? c.dist.map(Number) : [EIGRP_AD, EIGRP_EX_AD]);
export const eigrpDist = (d) => distOf(d.eigrp);
export const kOf = (c) => (Array.isArray(c.k) && c.k.length === 5 ? c.k.map(Number) : K_DEFAULT);
export const eigrpK = (d) => kOf(d.eigrp);
/** named mode：af-interface default 加上 af-interface <介面> 的設定 */
export function afIfOf(c, i) {
  const a = (c && c.afIf) || {};
  return { ...(a.default || {}), ...(a[i.id] || {}) };
}

/** 介面的頻寬 (kbps)：bandwidth 指令優先，不然看協商出來的速率 */
export function eigrpBw(state, d, i) {
  if (+i.bandwidth > 0) return +i.bandwidth;
  if (isLoop(i)) return 8000000;
  if (isGre(i)) return 100;
  const li = (i.bind.t === 'port' || i.bind.t === 'sub') && linkInfo(state, d.id, i.bind.port);
  return li && li.speed ? li.speed * 1000 : 1000000;
}
/** 介面的延遲 (µs)：delay 指令（單位是十微秒）優先，不然依介面的種類與速率（show interfaces 的 DLY，傳統模式用的值） */
export function eigrpDly(state, d, i) {
  if (+i.eigrpDelay > 0) return +i.eigrpDelay * 10;
  if (isLoop(i)) return 5000;
  if (isGre(i)) return 50000;
  // 預設的延遲看介面的種類（實際的速率），bandwidth 指令不會改到它
  const li = (i.bind.t === 'port' || i.bind.t === 'sub') && linkInfo(state, d.id, i.bind.port);
  const mbps = li && li.speed ? li.speed : 1000;
  return mbps >= 1000 ? 10 : mbps >= 100 ? 100 : 1000;
}
/** wide metric 用的延遲 (µs，可以有小數)：超過 1 Gbps、沒有設 bandwidth 與 delay 的介面是 10¹³ ps ÷ 頻寬 */
export function eigrpDlyWide(state, d, i) {
  if (+i.eigrpDelay > 0 || +i.bandwidth > 0) return eigrpDly(state, d, i);
  const bw = eigrpBw(state, d, i);
  return bw > 1e6 ? 1e7 / bw : eigrpDly(state, d, i);
}
/** 合成的 metric（負載 1/255、可靠度 255）。wide：64 位元的 wide metric（還沒除以 rib-scale） */
export function eigrpMetric(bw, dly, k = K_DEFAULT, wide = false) {
  const B = wide ? Math.floor((1e7 * WIDE_SCALE) / Math.max(1, bw)) : Math.floor(1e7 / Math.max(1, bw));
  const D = wide ? Math.floor(dly * WIDE_SCALE) : Math.floor(dly / 10);
  let m = k[0] * B + Math.floor((k[1] * B) / (256 - 1)) + k[2] * D;
  if (k[4]) m = Math.floor(m * (k[4] / (255 + k[3])));
  return wide ? m : 256 * m;
}
/** 放進路由表的 metric：wide metric 要除以 rib-scale */
export const ribMetric = (c, fd) => (c && c.name ? Math.floor(fd / RIB_SCALE) : fd);

function ridOf(d, c) {
  if (c.rid) { const r = parseIp(c.rid); if (r != null) return r; }
  const ips = (pick) => d.ifaces.filter((i) => pick(i) && i.rt && i.rt.ip != null && !vrfOf(i)).map((i) => i.rt.ip >>> 0);
  const lo = ips((i) => isLoop(i)), all = ips((i) => i.rt.link);
  const best = (a) => (a.length ? a.reduce((x, y) => (y > x ? y : x)) : null);
  return best(lo) ?? best(all);
}
const parse6Sums = (list) => (list || []).map((s) => { const c = parseCidr6(s); return c ? { net: net6(c.ip, c.bits), bits: c.bits } : null; }).filter(Boolean);

// ───────────────────────── 兩個 address-family ─────────────────────────

const V4 = {
  ns: '', tag: 'IPv4', ip: 'ip', rtKey: 'eigrp',
  cfg: (d) => (eigrpOn(d) ? d.eigrp : null),
  running: (d, i) => !!i && i.rt.link && eigrpIf(d, i),
  addr: (i) => i.rt.ip ?? parseIp(i.ip || ''),
  fmt: fmtIp, netOf,
  conns: (d, i) => [{ net: netOf(i.rt.ip, i.rt.bits), bits: i.rt.bits }],
  explore: (state, d, i) => l2Explore(state, d.id, i),
  subnetWhy: (d, i, x, j) => (netOf(j.rt.ip, i.rt.bits) !== netOf(i.rt.ip, i.rt.bits) || netOf(i.rt.ip, j.rt.bits) !== netOf(j.rt.ip, j.rt.bits) ? `${x.name} 的 ${fmtIp(j.rt.ip)} 不在 ${i.label} 的子網路上 (not on common subnet)` : ''),
  routes: (d) => d.rt.routes,
  classic: (i) => ({ hello: i.eigrpHello, hold: i.eigrpHold, auth: i.eigrpAuth, sum: i.eigrpSum || [], noSplit: !!i.eigrpNoSplit }),
  sums: (list) => list || [],
};
const V6 = {
  ns: '6', tag: 'IPv6', ip: 'ipv6', rtKey: 'eigrp6',
  cfg: (d) => (eigrp6On(d) ? d.eigrp6 : null),
  running: (d, i) => !!i && i.rt.link && eigrp6If(d, i),
  addr: (i) => (i.rt.v6 ? i.rt.v6.ll : null),
  fmt: (n) => fmtIp6(n).toUpperCase(), netOf: net6,
  conns: (d, i) => i.rt.v6.addrs.filter((a) => a.src !== 'dhcp6').map((a) => ({ net: net6(a.ip, a.bits), bits: a.bits })),
  explore: (state, d, i) => l2Explore(state, d.id, i, { family: 6 }),
  subnetWhy: () => '',
  routes: (d) => (d.rt.routes6 ||= []),
  classic: (i) => ({ hello: i.eigrp6Hello, hold: i.eigrp6Hold, auth: i.eigrp6Auth, sum: parse6Sums(i.eigrp6Sum), noSplit: !!i.eigrp6NoSplit }),
  sums: parse6Sums,
};
export const AF = { 4: V4, 6: V6 };

/** 介面上和這個 address-family 有關的設定（傳統模式在介面上，named mode 在 af-interface 底下） */
function ifo(af, d, i) {
  const c = af.cfg(d);
  if (c && c.name) { const x = afIfOf(c, i); return { hello: x.hello, hold: x.hold, auth: x.auth, sum: af === V4 ? x.sum || [] : parse6Sums(x.sum), noSplit: !!x.noSplit }; }
  return af.classic(i);
}
const helloOf = (af, d, i) => +ifo(af, d, i).hello || 5;
const holdOf = (af, d, i) => +ifo(af, d, i).hold || 3 * helloOf(af, d, i);
/** 介面上的驗證：MD5（key chain 裡第一把有 key-string 的）或 HMAC-SHA-256（named mode，密碼直接寫在指令上） */
function authKey(af, d, i) {
  const c = af.cfg(d), a = ifo(af, d, i).auth;
  if (!a) return null;
  if (a.sha) return { mode: 'sha', str: a.sha };
  // ip authentication mode eigrp <AS> md5：AS 寫錯（不是這台跑的那一個）等於沒設
  if (!a.md5 || (!c.name && a.as && +a.as !== +c.as)) return null;
  const keys = ((d.keyChains || {})[a.chain] || []).filter((k) => k.str);
  if (!keys.length) return { mode: 'md5', id: null, str: null, chain: a.chain };
  const k = keys.slice().sort((x, y) => x.id - y.id)[0];
  return { mode: 'md5', id: k.id, str: k.str, chain: a.chain };
}
/** 介面實際生效的驗證（傳統模式與 named mode 都算）：{ mode: 'md5' | 'sha', id, str, chain }，沒有就是 null */
export const eigrpAuthKey = (d, i) => authKey(V4, d, i);
function authWhy(af, d, i, x, j) {
  const a = authKey(af, d, i), b = authKey(af, x, j);
  if (!a && !b) return '';
  if (!a || !b) return `只有 ${(a ? d : x).name} 的 ${(a ? i : j).label} 設了${(a || b).mode === 'sha' ? ' HMAC-SHA-256' : ' MD5'} 驗證：另一邊的 Hello 沒有驗證資料，被丟掉 (authentication failure)`;
  if (a.mode !== b.mode) return `驗證方式不同（${d.name} 用 ${a.mode === 'sha' ? 'HMAC-SHA-256' : 'MD5'}、${x.name} 用 ${b.mode === 'sha' ? 'HMAC-SHA-256' : 'MD5'}）：authentication failure`;
  if (a.mode === 'sha') return a.str !== b.str ? 'HMAC-SHA-256 驗證失敗：兩邊的密碼不一樣' : '';
  if (a.str == null || b.str == null) return `${(a.str == null ? d : x).name} 的 key chain「${(a.str == null ? a : b).chain}」沒有可用的金鑰 (key-string)`;
  if (a.id !== b.id || a.str !== b.str) return `MD5 驗證失敗：兩邊的金鑰不一樣（key ${a.id} 和 key ${b.id}${a.id === b.id ? '，key-string 不同' : ''}）`;
  return '';
}
const pfx = (net, bits) => net + '/' + bits;
/** stub 路由器只送這些路給鄰居 */
const stubAllows = (s, v) => !s.recv && ((s.conn && (v.conn || v.redist === 'connected')) || (s.sum && v.summary) || (s.static && v.redist === 'static') || (s.redist && !!v.redist));

/** 算所有設備的 EIGRP（IPv4）：鄰居、拓撲表、放進路由表 (d.rt.routes) 的路。在 OSPF 之後呼叫 */
export function computeEigrp(state, opts = {}) { computeEigrpAf(state, V4, opts); }
/** EIGRP for IPv6：在 OSPFv3 之後呼叫（d.rt.routes6 已經有直連與靜態） */
export function computeEigrp6(state, opts = {}) { computeEigrpAf(state, V6, opts); }

function computeEigrpAf(state, af, { log = () => {}, logx = () => {}, ospfOn = () => false } = {}) {
  const now = state.clock, dyn = state.dyn, down = state.down || {};
  const adjT = (dyn['eigrp' + af.ns + 'Adj'] ||= {}), prevT = (dyn['eigrp' + af.ns + 'Prev'] ||= {}), actT = (dyn['eigrp' + af.ns + 'Act'] ||= {});
  const inside = (net, bits, s) => bits >= s.bits && af.netOf(net, s.bits) === s.net;
  for (const d of Object.values(state.devices)) if (d.rt) delete d.rt[af.rtKey];
  const cands = Object.values(state.devices).filter((d) => af.cfg(d) && d.rt && !down[d.id] && !(state.rt.off || {})[d.id]);
  for (const d of cands) {
    const c = af.cfg(d);
    d.rt[af.rtKey] = { as: +c.as, rid: ridOf(d, c), named: c.name || null, wide: !!c.name, ifs: {}, nbrs: [], topo: {}, stub: c.stub || null, shut: !!c.shut };
  }
  // IPv6 的程序還是要一個 32 位元的 Router ID：路由器上沒有任何 IPv4 位址、也沒有設定 eigrp router-id 就起不來
  const nodes = cands.filter((d) => d.rt[af.rtKey].rid != null && !d.rt[af.rtKey].shut);
  for (const d of cands) if (d.rt[af.rtKey].rid == null) d.rt[af.rtKey].norid = true;
  if (!nodes.length) { for (const T of [adjT, prevT, actT]) for (const k of Object.keys(T)) delete T[k]; return; }
  const isNode = new Set(nodes.map((d) => d.id));
  const E = (d) => d.rt[af.rtKey], C = (d) => af.cfg(d);
  const W = (d) => !!C(d).name, K = (d) => kOf(C(d));
  const bwOf = (d, i) => eigrpBw(state, d, i), dlyOf = (d, i) => (W(d) ? eigrpDlyWide(state, d, i) : eigrpDly(state, d, i));
  const metric = (d, bw, dly) => eigrpMetric(bw, dly, K(d), W(d));
  const running = (d, i) => af.running(d, i);
  const tagOf = (d) => `EIGRP-${af.tag} ${C(d).as}`;
  const addrOf = (i) => af.addr(i);
  /** 鄰居關係記下來的對方位址（對方關機之後 link-local 就算不出來了） */
  const recIp = (rec, s) => { const n = rec.a[0] === s.d.id && rec.a[1] === s.i.id ? 0 : 1; return rec.ip && rec.ip[n] != null ? toAddr(af, rec.ip[n]) : addrOf(s.i); };

  // 0. Active timer 到期（stuck in active）：還沒回覆的鄰居被重設（拆掉鄰居關係，這一輪就不會再算它）
  for (const [devId, acts] of Object.entries(actT)) {
    const d = state.devices[devId];
    if (!d || !isNode.has(devId)) { delete actT[devId]; continue; }
    for (const a of Object.values(acts)) {
      if (now < a.since + ACTIVE_TIMER) continue;
      for (const q of a.q) {
        if (!q.stale || !adjT[q.k]) continue;
        const rec = adjT[q.k], mine = rec.a[0] === devId ? rec.a : rec.b;
        const mi = d.ifaces.find((x) => x.id === mine[1]);
        logx(d, 3, 'DUAL-3-SIA', `Route ${a.label} stuck-in-active state in IP-EIGRP(0) ${C(d).as}.  Cleaning up`);
        log(d, `${tagOf(d)}: Neighbor ${q.ip} (${mi ? mi.label : mine[1]}) is down: stuck in active`);
        delete adjT[q.k];
        a.sia = (a.sia || 0) + 1;
      }
    }
  }

  // 1. 鄰居
  const edges = [], seen = new Set();
  for (const d of nodes) {
    for (const i of d.ifaces) {
      if (!running(d, i)) continue;
      const inf = (E(d).ifs[i.id] = { peers: 0, passive: passiveOf(C(d), i), hello: helloOf(af, d, i), hold: holdOf(af, d, i), why: [] });
      if (inf.passive || isLoop(i)) continue;
      for (const e of af.explore(state, d, i)) {
        const x = state.devices[e.dev], j = e.iface;
        if (!x || x === d || !isNode.has(x.id) || !running(x, j)) continue;
        if (passiveOf(C(x), j)) { inf.why.push(`${x.name} 的 ${j.label} 是 passive-interface：不送也不收 Hello`); continue; }
        const why = +C(x).as !== +C(d).as ? `${x.name} 跑的是 AS ${C(x).as}、這裡是 AS ${C(d).as}：EIGRP 只和同一個 AS 的路由器建立鄰居`
          : K(x).join() !== K(d).join() ? `K 值不同（${K(d).join(' ')} 和 ${K(x).join(' ')}）：K-value mismatch`
            : af.subnetWhy(d, i, x, j) || authWhy(af, d, i, x, j);
        if (why) { inf.why.push(`${x.name}：${why}`); continue; }
        const k = [d.id + '/' + i.id, x.id + '/' + j.id].sort().join('~');
        if (seen.has(k)) continue;
        seen.add(k);
        edges.push({ k, a: { d, i }, b: { d: x, i: j } });
      }
    }
  }
  // 2. 計時：新的鄰居馬上建立；不見的鄰居（介面還在）要等 Hold time 到期才拆
  const live = [];
  for (const p of edges) {
    let rec = adjT[p.k];
    if (!rec) {
      rec = adjT[p.k] = { since: dyn.boot ? -1e9 : now, a: [p.a.d.id, p.a.i.id], b: [p.b.d.id, p.b.i.id] };
      for (const [s, o] of [[p.a, p.b], [p.b, p.a]]) log(s.d, `${tagOf(s.d)}: Neighbor ${af.fmt(addrOf(o.i))} (${s.i.label}) is up: new adjacency`);
    }
    rec.last = now;
    live.push({ ...p, stale: false, rec });
  }
  for (const [k, rec] of Object.entries(adjT)) {
    if (seen.has(k)) continue;
    const [ad, ai] = rec.a, [bd, bi] = rec.b;
    const A = state.devices[ad], B = state.devices[bd];
    const ia = A && A.ifaces.find((x) => x.id === ai), ib = B && B.ifaces.find((x) => x.id === bi);
    // 兩邊各自的看法：介面還亮著的那一邊要等對方的 Hold time；介面斷了、設備關了的那一邊馬上拆
    const keepA = A && isNode.has(ad) && running(A, ia) && ib && rec.last + (rec.holdB ?? 15) > now;
    const keepB = B && isNode.has(bd) && running(B, ib) && ia && rec.last + (rec.holdA ?? 15) > now;
    if (!keepA && !keepB) {
      delete adjT[k];
      for (const [S, si, O, oi] of [[A, ia, B, ib], [B, ib, A, ia]]) if (S && isNode.has(S.id) && si && oi) log(S, `${tagOf(S)}: Neighbor ${af.fmt(recIp(rec, { d: O, i: oi }) ?? (af === V4 ? 0 : 0n))} (${si.label}) is down: ${running(S, si) ? 'holding time expired' : 'interface down'}`);
      continue;
    }
    // 還在 Hold time 裡：只有還沒發現的那一邊保留這個鄰居（路還指向它）
    for (const [keep, S, si, O, oi, hold] of [[keepA, A, ia, B, ib, rec.holdB ?? 15], [keepB, B, ib, A, ia, rec.holdA ?? 15]]) {
      if (!keep) continue;
      const at = rec.last + hold;
      state.rt.pending.push({ at, dev: S.id, kind: 'eigrp', text: `${S.name}：EIGRP 鄰居 ${O.name} 沒有回應，等 Hold time（${hold} 秒）到期才會拆掉` });
      live.push({ k, a: { d: S, i: si }, b: { d: O, i: oi }, stale: true, oneSide: true, rec, holdLeft: Math.ceil(at - now) });
    }
  }
  // 每個鄰居的 Hold time 是對方介面上的設定；位址記下來，對方關機之後還找得到
  for (const p of live) if (!p.stale) {
    p.rec.holdA = holdOf(af, p.a.d, p.a.i); p.rec.holdB = holdOf(af, p.b.d, p.b.i);
    p.rec.ip = [String(addrOf(p.a.i)), String(addrOf(p.b.i))];
  }
  // 鄰居表
  const nbrsOf = new Map(nodes.map((d) => [d.id, []]));
  for (const p of live) {
    for (const [s, o] of p.oneSide ? [[p.a, p.b]] : [[p.a, p.b], [p.b, p.a]]) {
      const ip = p.stale ? recIp(p.rec, o) : addrOf(o.i);
      const n = { dev: o.d.id, iface: s.i.id, nk: o.d.id + '/' + o.i.id, k: p.k, ip, hold: p.stale ? p.holdLeft : holdOf(af, o.d, o.i), since: p.rec.since, stale: p.stale, stub: (af.cfg(o.d) || {}).stub || null, prefixes: 0 };
      nbrsOf.get(s.d.id).push({ ...n, peer: o });
      E(s.d).ifs[s.i.id].peers++;
    }
  }
  for (const d of nodes) E(d).nbrs = nbrsOf.get(d.id).map(({ peer, ...n }) => n);

  // 3. 每台自己的網段：跑 EIGRP 的介面（含 passive、Loopback）與重分配進來的外部路由
  const own = new Map();
  for (const d of nodes) {
    const m = new Map();
    for (const i of d.ifaces) {
      if (!running(d, i)) continue;
      for (const n of af.conns(d, i)) m.set(pfx(n.net, n.bits), { net: n.net, bits: n.bits, bw: bwOf(d, i), dly: dlyOf(d, i), ex: false, conn: true, iface: i });
    }
    for (const r of af === V6 ? C(d).redist || [] : []) {
      // IPv6：connected（跑 EIGRP 以外的直連前綴）、static、rip <名稱>（RIPng）；static 與 rip 要給 metric（或 default-metric）
      const met = r.metric || C(d).defMetric;
      for (const x of d.rt.routes6 || []) {
        if (x.bad || x.null0 || x.onlink) continue;
        const ok = r.src === 'static' ? x.type === 'S' && !x.nd && !x.pd : r.src === 'connected' ? x.type === 'C' : r.src === 'rip' ? x.type === 'R' : false;
        const key = pfx(x.net, x.bits);
        if (!ok || m.has(key)) continue;
        if (r.src === 'connected') { m.set(key, { net: x.net, bits: x.bits, bw: bwOf(d, x.iface), dly: dlyOf(d, x.iface), ex: true, conn: false, redist: 'connected', tag: 0 }); continue; }
        if (!met) continue;
        m.set(key, { net: x.net, bits: x.bits, bw: +met[0], dly: +met[1] * 10, ex: true, conn: false, redist: r.src, tag: 0 });
      }
    }
    for (const r of af === V4 ? C(d).redist || [] : []) {
      const met = r.metric || C(d).defMetric;
      const rmOk = (x) => { if (!r.rm) return {}; return rmRoute(d, r.rm, { net: x.net, bits: x.bits, tag: +x.tag || 0 }); };
      const srcRoutes = (d.rt.routes || []).filter((x) => !x.bad && !(x.vrf || '') && (r.src === 'static' ? x.type === 'S' : r.src === 'connected' ? x.type === 'C' : r.src === 'ospf' ? x.type === 'O' || (x.type === 'C' && !!x.iface && ospfOn(d, x.iface)) : false)); // ospf：連同跑 OSPF 的直連網段
      for (const x of srcRoutes) {
        const key = pfx(x.net, x.bits);
        if (m.has(key)) continue;
        // route-map：deny 或沒有符合的不重分配；來源那筆路的標籤跟著帶進來，set tag 可以改
        const set = rmOk(x);
        if (!set) continue;
        const tag = set.tag != null ? +set.tag : +x.tag || 0;
        if (r.src === 'connected') { m.set(key, { net: x.net, bits: x.bits, bw: bwOf(d, x.iface), dly: dlyOf(d, x.iface), ex: true, conn: false, redist: 'connected', tag }); continue; }
        if (!met) continue; // 沒有種子 metric：static / ospf 不會被宣告出去
        m.set(key, { net: x.net, bits: x.bits, bw: +met[0], dly: +met[1] * 10, ex: true, conn: false, redist: r.src, tag });
      }
    }
    own.set(d.id, m);
  }
  // 4. 距離向量：反覆交換，直到沒有變化（DUAL 的結果和最後收斂的值一樣）
  const mineOf = (d) => new Map([...own.get(d.id)].map(([k, v]) => [k, { ...v, fd: metric(d, v.bw, v.dly), succIfs: new Set(), hops: 0, orig: E(d).rid }]));
  // 介面上設了彙總、範圍裡有更明確的網段：這台自己多一筆彙總，指向 Null0（管理距離 5）。
  // 它和其他的路一樣會送給所有鄰居；設了彙總的那個介面另外把範圍內的明細壓掉
  const withSummaries = (d, m) => {
    for (const i of d.ifaces) {
      if (!running(d, i)) continue;
      for (const s of ifo(af, d, i).sum) {
        const comps = [...m.values()].filter((v) => !(v.net === s.net && v.bits === s.bits) && inside(v.net, v.bits, s));
        if (!comps.length) continue;
        const best = comps.reduce((a, b) => (b.fd < a.fd ? b : a));
        m.set(pfx(s.net, s.bits), { net: s.net, bits: s.bits, bw: best.bw, dly: best.dly, fd: best.fd, ex: comps.every((c) => c.ex), summary: true, null0: true, succIfs: new Set(), hops: 0, orig: E(d).rid });
      }
    }
    return m;
  };
  const adv = new Map(nodes.map((d) => [d.id, withSummaries(d, mineOf(d))]));
  const outOf = (x, j) => {
    // x 從 j 送出去的更新：split horizon、彙總，stub 只送自己的路
    const stub = C(x).stub;
    if (stub && stub.recv) return [];
    const noSplit = ifo(af, x, j).noSplit, sum = ifo(af, x, j).sum;
    const list = [];
    for (const v of adv.get(x.id).values()) {
      if (v.succIfs.has(j.id) && !noSplit) continue;
      list.push(v);
    }
    const sums = sum.filter((s) => list.some((v) => !(v.net === s.net && v.bits === s.bits) && inside(v.net, v.bits, s)));
    let out = list;
    if (sums.length) {
      out = list.filter((v) => !sums.some((s) => inside(v.net, v.bits, s)));
      for (const s of sums) {
        const comps = list.filter((v) => inside(v.net, v.bits, s));
        const best = comps.reduce((a, b) => (b.fd < a.fd ? b : a));
        out.push({ net: s.net, bits: s.bits, bw: best.bw, dly: best.dly, fd: best.fd, ex: comps.every((c) => c.ex), summary: true, succIfs: new Set(), hops: 0, orig: E(x).rid });
      }
    }
    return stub ? out.filter((v) => stubAllows(stub, v)) : out;
  };
  let cand = new Map();
  for (let round = 0; round < 64; round++) {
    cand = new Map();
    for (const d of nodes) {
      const c = new Map();
      for (const p of live) {
        const sides = p.oneSide ? [[p.a, p.b]] : [[p.a, p.b], [p.b, p.a]];
        for (const [s, o] of sides) {
          if (s.d !== d) continue;
          // 還在 Hold time 裡的鄰居：用它最後一次送來的更新（它可能已經關機了）
          const src = p.stale ? ((p.rec.snap || {})[o.d.id + '/' + o.i.id] || []).map(unplain) : outOf(o.d, o.i);
          const via = p.stale ? recIp(p.rec, o) : addrOf(o.i);
          for (const v of src) {
            const bw = Math.min(v.bw, bwOf(d, s.i)), dly = v.dly + dlyOf(d, s.i);
            const key = pfx(v.net, v.bits);
            // 報告距離 (RD)：鄰居宣告的向量 (頻寬、延遲) 用這台自己的算法算出來的 metric
            (c.get(key) || c.set(key, []).get(key)).push({ net: v.net, bits: v.bits, bw, dly, fd: metric(d, bw, dly), rd: metric(d, v.bw, v.dly), ex: v.ex, via, iface: s.i, from: o.d.id, nk: o.d.id + '/' + o.i.id, stale: p.stale, summary: !!v.summary, hops: (v.hops || 0) + 1, orig: v.orig, xp: v.xp || v.redist, tag: v.tag || 0 });
          }
        }
      }
      cand.set(d.id, c);
    }
    let changed = false;
    for (const d of nodes) {
      const next = mineOf(d);
      for (const [key, list] of cand.get(d.id)) {
        if (next.has(key)) continue; // 自己就有（直連或重分配）
        const best = list.reduce((a, b) => (b.fd < a.fd ? b : a));
        next.set(key, { net: best.net, bits: best.bits, bw: best.bw, dly: best.dly, fd: best.fd, ex: best.ex, succIfs: new Set(list.filter((x) => x.fd === best.fd).map((x) => x.iface.id)), hops: best.hops, orig: best.orig, xp: best.xp, tag: best.tag });
      }
      withSummaries(d, next);
      const old = adv.get(d.id);
      if (old.size !== next.size || [...next].some(([k, v]) => { const o = old.get(k); return !o || o.fd !== v.fd || [...v.succIfs].join() !== [...o.succIfs].join(); })) changed = true;
      adv.set(d.id, next);
    }
    if (!changed) break;
  }
  // 記下每個鄰居最後送來的更新：之後它不見了、還在 Hold time 裡的時候用
  for (const p of live) if (!p.stale) p.rec.snap = { [p.a.d.id + '/' + p.a.i.id]: outOf(p.a.d, p.a.i).map(plain), [p.b.d.id + '/' + p.b.i.id]: outOf(p.b.d, p.b.i).map(plain) };
  // 每個鄰居送來幾筆 (show ip eigrp neighbors detail 的 Prefixes)
  for (const d of nodes) for (const n of E(d).nbrs) n.prefixes = [...(cand.get(d.id) || new Map()).values()].filter((l) => l.some((x) => x.nk === n.nk && x.iface.id === n.iface)).length;

  // 5. DUAL：successor 不見了又沒有 feasible successor → Active，問所有不是 stub 的鄰居
  for (const d of nodes) {
    const prev = (prevT[d.id] ||= {}), acts = (actT[d.id] ||= {}), c = cand.get(d.id) || new Map(), mine = own.get(d.id);
    const keys = new Set([...c.keys(), ...Object.keys(prev)]);
    for (const key of keys) {
      if (mine.has(key)) { delete prev[key]; delete acts[key]; continue; }
      const list = c.get(key) || [], P = prev[key];
      let a = acts[key];
      if (!a && P && !dyn.boot) {
        const kept = list.some((x) => P.succ.includes(x.nk) && x.fd <= P.fd);
        const fs = list.some((x) => x.rd < P.fd);
        if (!kept && !fs) {
          // 問誰：所有鄰居（stub 除外）。還在 Hold time 裡的鄰居（其實已經不在了）不會回
          const q = E(d).nbrs.filter((n) => !n.stub).map((n) => ({ nk: n.nk, k: n.k, ip: af.fmt(n.ip), iface: n.iface, stale: n.stale }));
          const net = list[0] ? String(list[0].net) : P.net, bits = list[0] ? list[0].bits : P.bits;
          a = acts[key] = { since: now, fd: P.fd, q, label: `${af.fmt(toAddr(af, net))}/${bits}`, net, bits };
        }
      }
      if (a) {
        a.wait = a.q.filter((x) => x.stale && adjT[x.k] && !seen.has(x.k)).map((x) => x.nk);
        if (!a.wait.length) { delete acts[key]; a = null; }
        else {
          if (now < a.since + ACTIVE_TIMER / 2) state.rt.pending.push({ at: a.since + ACTIVE_TIMER / 2, dev: d.id, kind: 'eigrp', text: `${d.name}：${a.label} 還在 Active，90 秒時送 SIA-Query` });
          if (now < a.since + ACTIVE_TIMER) state.rt.pending.push({ at: a.since + ACTIVE_TIMER, dev: d.id, kind: 'eigrp', text: `${d.name}：${a.label} 在等鄰居回覆 (Active)，3 分鐘到了就是 stuck in active` });
        }
      }
      if (!a) {
        if (list.length) { const best = Math.min(...list.map((x) => x.fd)); prev[key] = { fd: best, succ: list.filter((x) => x.fd === best).map((x) => x.nk), net: String(list[0].net), bits: list[0].bits }; }
        else delete prev[key];
      }
    }
    if (!Object.keys(acts).length) delete actT[d.id];
  }
  for (const id of Object.keys(prevT)) if (!isNode.has(id)) delete prevT[id];

  // 6. 拓撲表與路由表
  for (const d of nodes) {
    const e = E(d), mine = own.get(d.id), c = cand.get(d.id) || new Map(), cf = C(d), acts = actT[d.id] || {};
    const variance = Math.max(1, +cf.variance || 1), maxPaths = Math.max(1, +cf.maxPaths || 4), [adIn, adEx] = distOf(cf);
    const R = af.routes(d), rib = (fd) => ribMetric(cf, fd);
    const isConn = (net, bits) => R.some((r) => r.type === 'C' && r.net === net && r.bits === bits);
    for (const [key, v] of mine) e.topo[key] = { net: v.net, bits: v.bits, fd: metric(d, v.bw, v.dly), bw: v.bw, dly: v.dly, conn: v.conn, ex: v.ex, redist: v.redist, tag: v.tag || 0, iface: v.iface, succ: [], fs: [], all: [] };
    // 自己產生的彙總：拓撲表裡是 via Summary，路由表裡指向 Null0（管理距離 5，比任何學來的路都優先）
    const sums = new Map([...adv.get(d.id)].filter(([, v]) => v.null0));
    for (const [key, v] of sums) {
      if (mine.has(key)) continue;
      e.topo[key] = { net: v.net, bits: v.bits, fd: v.fd, bw: v.bw, dly: v.dly, ex: v.ex, sum0: true, succ: [], fs: [], all: (c.get(key) || []) };
      if (isConn(v.net, v.bits)) continue;
      R.push({ net: v.net, bits: v.bits, via: null, iface: NULL0, type: 'E', ad: EIGRP_SUM_AD, metric: rib(v.fd), null0: true, bw: v.bw, dly: v.dly, hops: 0 });
    }
    // Active 的路：拓撲表裡標 A，路由表裡沒有（等回覆的這段時間封包被丟掉）
    for (const [key, a] of Object.entries(acts)) {
      if (!a.wait || !a.wait.length) continue;
      const list = c.get(key) || [];
      e.topo[key] = { net: toAddr(af, a.net), bits: a.bits, fd: null, active: { since: a.since, wait: a.wait, sia: now >= a.since + ACTIVE_TIMER / 2, q: a.q.length }, succ: [], fs: [], all: list };
    }
    for (const [key, list] of c) {
      if (sums.has(key) || (acts[key] && acts[key].wait && acts[key].wait.length)) continue;
      if (mine.has(key)) {
        // 自己重分配進來的網段，別的路由器也送來一份、而且 metric 比自己的種子 metric 好：EIGRP 會想把它放進路由表（外部路由的管理距離）。
        // 預設的 170 贏不了原本的路（OSPF 110、靜態 1），只是列在備援裡；把外部的管理距離調得比來源協定小，它就會蓋掉原本的路
        const own0 = mine.get(key), ownFd = e.topo[key].fd, best = Math.min(...list.map((x) => x.fd));
        e.topo[key].all = list;
        if (!own0.redist || own0.redist === 'connected' || best >= ownFd) continue;
        for (const x of list.filter((y) => y.fd === best).slice(0, maxPaths)) R.push({ net: x.net, bits: x.bits, via: x.via, iface: x.iface, type: 'E', sub: 'EX', tag: x.tag || 0, ad: adEx, metric: rib(best), real: rib(x.fd), bw: x.bw, dly: x.dly, hops: x.hops, ...(x.stale ? { staleNbr: true } : {}) });
        continue;
      }
      const best = Math.min(...list.map((x) => x.fd));
      const succ = list.filter((x) => x.fd === best), fs = list.filter((x) => x.fd !== best && x.rd < best);
      e.topo[key] = { net: list[0].net, bits: list[0].bits, fd: best, ex: succ[0].ex, tag: succ[0].tag || 0, summary: succ[0].summary, succ, fs, all: list };
      // 路由表：successor（等價的最多 maxPaths 條）；variance > 1 時，FD 不超過最佳 n 倍的 feasible successor 也放進去
      const use = [...succ, ...fs.filter((x) => x.fd <= variance * best).sort((a, b) => a.fd - b.fd)].slice(0, maxPaths);
      if (isConn(list[0].net, list[0].bits)) continue;
      // traffic share count：metric 都一樣是 1；不等價的時候最好的那條是 240，其他照 metric 的反比
      const uneq = use.some((x) => x.fd !== best);
      for (const x of use) R.push({ net: x.net, bits: x.bits, via: x.via, iface: x.iface, type: 'E', ...(x.ex ? { sub: 'EX', tag: x.tag || 0 } : {}), ad: x.ex ? adEx : adIn, metric: rib(best), real: rib(x.fd), bw: x.bw, dly: x.dly, hops: x.hops, ...(uneq ? { share: Math.max(1, Math.round((240 * best) / x.fd)) } : {}), ...(x.stale ? { staleNbr: true } : {}) });
    }
  }
}
/** 存在 state.dyn（JSON）裡的位址是字串：IPv4 還原成數字，IPv6 還原成 BigInt */
function toAddr(af, s) {
  if (s == null || s === 'null' || s === 'undefined') return null;
  if (af === V6) { try { return BigInt(s); } catch { return null; } }
  return +s;
}
const plain = (v) => ({ net: String(v.net), bits: v.bits, bw: v.bw, dly: v.dly, fd: v.fd, ex: !!v.ex, hops: v.hops || 0, orig: v.orig, ...(v.tag ? { tag: v.tag } : {}), ...(v.xp || v.redist ? { xp: v.xp || v.redist } : {}), ...(v.summary ? { summary: true } : {}), ...(v.conn ? { conn: true } : {}), ...(typeof v.net === 'bigint' ? { b: 1 } : {}) });
const unplain = (v) => ({ ...v, net: v.b ? BigInt(v.net) : +v.net });

// ───────────────────────── show 指令 ─────────────────────────

const rtOf = (d, af) => d.rt && d.rt[AF[af].rtKey];
/** 鄰居建立多久：關卡一開始就在的鄰居，當作設備開機（3 天 4 小時前）兩分鐘後建立的；超過一天 IOS 寫成 3d04h */
const upOf = (state, n, hms) => {
  const t = n.since < -1e8 ? state.clock + 273600 - 120 : Math.max(0, state.clock - n.since);
  return t >= 86400 ? `${Math.floor(t / 86400)}d${String(Math.floor((t % 86400) / 3600)).padStart(2, '0')}h` : hms(t);
};
const cfgOf = (d, af) => AF[af].cfg(d);
const noProc = (af) => [af === 6 ? '% EIGRP for IPv6 沒有在這台設備上執行（ipv6 router eigrp <AS>，或 router eigrp <名稱> → address-family ipv6 unicast autonomous-system <AS>）' : '% EIGRP 沒有在這台設備上執行（router eigrp <AS>）'];
/** 「EIGRP-IPv4 Neighbors for AS(100)」或 named mode 的「EIGRP-IPv4 VR(名稱) Address-Family Neighbors for AS(100)」 */
const head = (e, af, what, afWord = true) => `EIGRP-${AF[af].tag}${e.named ? ` VR(${e.named})${afWord ? ' Address-Family' : ''}` : ''} ${what} for AS(${e.as})`;
function noRid(e, af) {
  if (e.shut) return ['（EIGRP for IPv6 的程序是 shutdown：在 ipv6 router eigrp 底下 no shutdown）'];
  return e.norid ? ['（EIGRP for IPv6 的程序沒有啟動：選不出 Router ID。Router ID 還是 32 位元的 IPv4 格式，這台路由器沒有任何 IPv4 位址；在 EIGRP 的設定底下 eigrp router-id <x.x.x.x>）'] : null;
}

/** show ip eigrp neighbors [detail]、show ipv6 eigrp neighbors */
export function eigrpNeighborLines(state, d, longIf, hms, { af = 4, detail = false } = {}) {
  const e = rtOf(d, af), F = AF[af];
  if (!e) return noProc(af);
  const nr = noRid(e, af);
  if (nr) return nr;
  const o = [head(e, af, 'Neighbors'), 'H   Address                 Interface              Hold Uptime   SRTT   RTO  Q  Seq', '                                                   (sec)         (ms)       Cnt Num'];
  e.nbrs.forEach((n, k) => {
    const i = d.ifaces.find((x) => x.id === n.iface);
    // Hold 從上一個 Hello 開始倒數：每 hello 秒收到一個就補滿
    const hel = Math.max(1, Math.round(n.hold / 3)), hold = n.stale ? n.hold : n.hold - (Math.max(0, Math.floor(state.clock - n.since)) % hel);
    const addr = af === 6 ? 'Link-local address:' : F.fmt(n.ip);
    o.push(`${String(k).padEnd(4)}${addr.padEnd(24)}${(i ? i.label : n.iface).padEnd(23)}${String(hold).padStart(4)} ${upOf(state, n, hms).padEnd(9)}${String(n.stale ? 0 : 1).padStart(4)}  ${n.stale ? 5000 : 100}  ${n.stale ? 1 : 0}  ${12 + k}`);
    if (af === 6) o.push(`    ${F.fmt(n.ip)}`);
    if (!detail) return;
    o.push(`   Version 23.0/2.0, Retrans: ${n.stale ? 3 : 0}, Retries: ${n.stale ? 3 : 0}, Prefixes: ${n.prefixes || 0}`, '   Topology-ids from peer - 0');
    if (n.stub) {
      if (n.stub.recv) o.push('   Receive-Only Peer Advertising ( No ) Routes');
      else o.push(`   Stub Peer Advertising (${[n.stub.conn && 'CONNECTED', n.stub.static && 'STATIC', n.stub.sum && 'SUMMARY', n.stub.redist && 'REDISTRIBUTED'].filter(Boolean).join(' ')} ) Routes`);
      o.push('   Suppressing queries');
    }
  });
  if (detail && e.nbrs.length) o.push('Max Nbrs: 0, Current Nbrs: 0');
  if (!e.nbrs.length) {
    const why = Object.entries(e.ifs).flatMap(([id, f]) => f.why.map((w) => `${(d.ifaces.find((x) => x.id === id) || {}).label || id}：${w}`));
    o.push(why.length ? `（沒有鄰居。${why.join('；')}）` : '（沒有鄰居：跑 EIGRP 的介面上聽不到同一個 AS 的 Hello）');
  }
  return o;
}

const sortRows = (rows) => rows.sort((a, b) => (a.net < b.net ? -1 : a.net > b.net ? 1 : a.bits - b.bits));
const nOf = (af, n) => (af === 4 ? n >>> 0 : n);
/** show ip eigrp topology [all-links | active]、show ipv6 eigrp topology */
export function eigrpTopoLines(state, d, longIf, all = false, { af = 4, active = false, hms = null } = {}) {
  const e = rtOf(d, af), F = AF[af];
  if (!e) return noProc(af);
  const nr = noRid(e, af);
  if (nr) return nr;
  const o = [`${head(e, af, 'Topology Table', false)}/ID(${e.rid != null ? fmtIp(e.rid) : '0.0.0.0'})`, 'Codes: P - Passive, A - Active, U - Update, Q - Query, R - Reply,', '       r - reply Status, s - sia Status ', ''];
  const rows = sortRows(Object.values(e.topo).map((t) => ({ ...t, net: nOf(af, t.net) })));
  for (const t of rows) {
    if (active && !t.active) continue;
    if (t.active) {
      const a = t.active, idle = Math.max(0, state.clock - a.since);
      o.push(`A ${F.fmt(t.net)}/${t.bits}, 0 successors, FD is Inaccessible, Q`, `    ${a.q - a.wait.length} replies, active ${hms ? hms(idle) : Math.round(idle) + 's'}, query-origin: Local origin`);
      for (const x of t.all.filter((y) => !a.wait.includes(y.nk)).sort((p, q) => p.fd - q.fd)) o.push(`         via ${F.fmt(x.via)} (${x.fd}/${x.rd}), ${longIf(x.iface.label)}`);
      o.push('    Remaining replies:');
      for (const nk of a.wait) {
        const n = e.nbrs.find((x) => x.nk === nk), i = n && d.ifaces.find((x) => x.id === n.iface);
        o.push(`         via ${n ? F.fmt(n.ip) : nk}, r${a.sia ? ', s' : ''}, ${i ? longIf(i.label) : ''}`);
      }
      continue;
    }
    o.push(`P ${F.fmt(t.net)}/${t.bits}, ${t.conn || t.redist || t.sum0 ? 1 : t.succ.length} successors, FD is ${t.fd}${t.ex ? `, tag is ${t.tag || 0}` : ''}`);
    if (t.conn) { o.push(`        via Connected, ${longIf(t.iface.label)}`); continue; }
    if (t.redist) { o.push(`        via Redistributed (${t.fd}/0)`); continue; }
    if (t.sum0) { o.push(`        via Summary (${t.fd}/0), Null0`); if (!all) continue; }
    const list = all ? t.all.slice().sort((a, b) => a.fd - b.fd) : [...t.succ, ...t.fs];
    for (const x of list) o.push(`        via ${F.fmt(x.via)} (${x.fd}/${x.rd}), ${longIf(x.iface.label)}`);
  }
  if (active && !rows.some((t) => t.active)) o.push('（沒有 Active 的路：全部都是 Passive，DUAL 不在等任何鄰居回覆）');
  return o;
}

/** show ip eigrp topology <網段>：一個網段每一條路的細節（合成的 metric 與組成它的頻寬、延遲、跳數） */
export function eigrpTopoEntryLines(state, d, longIf, net, bits, { af = 4 } = {}) {
  const e = rtOf(d, af), F = AF[af];
  if (!e) return noProc(af);
  const t = Object.values(e.topo).filter((x) => (bits != null ? x.net === F.netOf(net, bits) && x.bits === bits : F.netOf(net, x.bits) === x.net)).sort((a, b) => b.bits - a.bits)[0];
  if (!t) return ['% Entry not in topology table', '（拓撲表裡沒有這個網段：先用 show ip eigrp topology 看有哪些）'];
  const id = `${head(e, af, 'Topology Entry', false)}/ID(${e.rid != null ? fmtIp(e.rid) : '0.0.0.0'}) for ${F.fmt(t.net)}/${t.bits}`;
  if (t.active) return [id, `  State is Active, Query origin flag is 1, 0 Successor(s), FD is Inaccessible`, `  （正在等 ${t.active.wait.length} 個鄰居回覆 Query：show ip eigrp topology active）`];
  const n = t.conn || t.redist || t.sum0 ? 1 : t.succ.length;
  const o = [id, `  State is Passive, Query origin flag is 1, ${n} Successor(s), FD is ${t.fd}, RIB is ${ribMetric(cfgOf(d, af), t.fd)}`, '  Descriptor Blocks:'];
  const dlyText = (us) => (e.wide ? `        Total delay is ${Math.round(us * 1e6)} picoseconds` : `        Total delay is ${Math.round(us)} microseconds`);
  const vector = (bw, dly, hops, orig, ex, tag) => ['      Vector metric:', `        Minimum bandwidth is ${bw} Kbit`, dlyText(dly), '        Reliability is 255/255', '        Load is 1/255', '        Minimum MTU is 1500',
    `        Hop count is ${hops}`, `        Originating router is ${orig != null ? fmtIp(orig) : '0.0.0.0'}`,
    ...(ex ? ['      External data:', `        AS number of route is ${ex === 'ospf' ? 1 : 0}`, `        External protocol is ${ex === 'ospf' ? 'OSPF' : ex === 'static' ? 'Static' : ex === 'connected' ? 'Connected' : ex === 'rip' ? 'RIP' : 'Unknown'}, external metric is 0`, `        Administrator tag is ${tag || 0} (0x${(tag || 0).toString(16).padStart(8, '0').toUpperCase()})`] : [])];
  const zero = af === 6 ? '::' : '0.0.0.0';
  if (t.conn) o.push(`  ${zero} (${longIf(t.iface.label)}), from Connected, Send flag is 0x0`, `      Composite metric is (${t.fd}/0), route is Internal`, ...vector(t.bw, t.dly, 0, e.rid));
  else if (t.redist) o.push(`  ${zero}, from Redistributed, Send flag is 0x0`, `      Composite metric is (${t.fd}/0), route is External`, ...vector(t.bw, t.dly, 0, e.rid, t.redist, t.tag));
  else if (t.sum0) o.push(`  ${zero} (Null0), from ${zero}, Send flag is 0x0`, `      Composite metric is (${t.fd}/0), route is Internal`, ...vector(t.bw, t.dly, 0, e.rid));
  for (const x of t.all.slice().sort((a, b) => a.fd - b.fd)) {
    o.push(`  ${F.fmt(x.via)} (${longIf(x.iface.label)}), from ${F.fmt(x.via)}, Send flag is 0x0`, `      Composite metric is (${x.fd}/${x.rd}), route is ${x.ex ? 'External' : 'Internal'}`, ...vector(x.bw, x.dly, x.hops || 1, x.orig, x.ex ? x.xp || 'ext' : null, x.tag));
    if (!t.sum0 && x.fd !== t.fd && !(x.rd < t.fd)) o.push(`（這條路對方回報的距離 ${x.rd} 沒有小於這台目前的 FD ${t.fd}：不符合可行條件，不是 feasible successor，variance 設再大也不會用）`);
  }
  return o;
}

/** show ip eigrp interfaces、show ipv6 eigrp interfaces */
export function eigrpIfLines(state, d, longIf, { af = 4 } = {}) {
  const e = rtOf(d, af);
  if (!e) return noProc(af);
  const nr = noRid(e, af);
  if (nr) return nr;
  const o = [head(e, af, 'Interfaces'), '                              Xmit Queue   PeerQ        Mean   Pacing Time   Multicast    Pending', 'Interface              Peers  Un/Reliable  Un/Reliable  SRTT   Un/Reliable   Flow Timer   Routes'];
  for (const [id, f] of Object.entries(e.ifs)) {
    if (f.passive) continue;
    const i = d.ifaces.find((x) => x.id === id);
    o.push(`${(i ? i.label : id).padEnd(23)}${String(f.peers).padStart(5)}        0/0       0/0           1       0/0           50           0`);
  }
  // 沒有鄰居的介面：為什麼（真的設備要另外看 debug eigrp packets）
  for (const [id, f] of Object.entries(e.ifs)) if (!f.passive) for (const w of f.why) o.push(`（${(d.ifaces.find((x) => x.id === id) || {}).label || id}：${w}）`);
  return o;
}

/** show ip protocols / show ipv6 protocols 的 EIGRP 段落 */
export function eigrpProtoLines(state, d, longIf, hms, { af = 4 } = {}) {
  const e = rtOf(d, af), c = cfgOf(d, af), F = AF[af];
  if (!e || !c) return [];
  const k = kOf(c), red = af === 4 ? (c.redist || []).map((r) => r.src + (r.src === 'ospf' ? ' ' + (r.pid || 1) : '')) : [];
  const pas = d.ifaces.filter((i) => e.ifs[i.id] && e.ifs[i.id].passive);
  const st = stubText(c.stub);
  return [`${af === 6 ? 'IPv6 ' : ''}Routing Protocol is "eigrp ${e.as}"`, '  Outgoing update filter list for all interfaces is not set', '  Incoming update filter list for all interfaces is not set',
    ...(af === 4 ? ['  Default networks flagged in outgoing updates', '  Default networks accepted from incoming updates'] : []), `  Redistributing: ${[`eigrp ${e.as}`, ...red].join(', ')}`,
    `  ${head(e, af, 'Protocol')}`, `    Metric weight K1=${k[0]}, K2=${k[1]}, K3=${k[2]}, K4=${k[3]}, K5=${k[4]}${e.wide ? ' K6=0' : ''}`,
    ...(e.wide ? [`    Metric rib-scale ${RIB_SCALE}`, '    Metric version 64bit'] : []), '    Soft SIA disabled', '    NSF-aware route hold timer is 240',
    ...(st ? [`    EIGRP stub, ${st}`] : []),
    `    Router-ID: ${e.rid != null ? fmtIp(e.rid) : '0.0.0.0'}`, ...(e.norid ? ['    （選不出 Router ID：程序沒有啟動，也不會有鄰居）'] : []), '    Topology : 0 (base)', '      Active Timer: 3 min', `      Distance: internal ${distOf(c)[0]} external ${distOf(c)[1]}`,
    `      Maximum path: ${+c.maxPaths || 4}`, '      Maximum hopcount 100', `      Maximum metric variance ${+c.variance || 1}`,
    ...(e.wide ? [`      Total Prefix Count: ${Object.keys(e.topo).length}`, '      Total Redist Count: 0'] : []), '',
    ...(af === 4 ? ['  Automatic Summarization: disabled', `  Maximum path: ${+c.maxPaths || 4}`, '  Routing for Networks:', ...(c.nets || []).map((n) => `    ${fmtIp(n.net)}${n.bits === classBitsOf(n.net) ? '' : '/' + n.bits}`)]
      : ['  Interfaces:', ...Object.keys(e.ifs).map((id) => `    ${longIf((d.ifaces.find((x) => x.id === id) || { label: id }).label)}`)]),
    ...(pas.length ? ['  Passive Interface(s):', ...pas.map((i) => '    ' + longIf(i.label))] : []),
    '  Routing Information Sources:', '    Gateway         Distance      Last Update',
    ...e.nbrs.filter((n) => !n.stale).map((n) => `    ${F.fmt(n.ip).padEnd(16)}${String(distOf(c)[0]).padStart(8)}      ${upOf(state, n, hms)}`),
    `  Distance: internal ${distOf(c)[0]} external ${distOf(c)[1]}`];
}
