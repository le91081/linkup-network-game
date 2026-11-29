// ECMP 的雜湊（NX-OS 的 ip load-sharing）與動態負載平衡（hardware profile dlb）
//
// 設定：
//   Nexus：d.lsh = { mode: 'sdp' | 'sd' | 'dp' | 's', seed, rotate, concat }
//     mode    雜湊看哪些欄位：
//               sdp  address source-destination port source-destination（NX-OS 的預設）
//               sd   address source-destination
//               dp   address destination port destination
//               s    address source
//     seed    universal-id（雜湊的隨機種子）。沒有設定的時候 NX-OS 自己挑一個，每一台都不一樣：
//             這個模擬用 d.uid（關卡可以指定）或從設備的 id 算出來
//     rotate  1–63（預設 32）；concat：concatenation
//   Nexus（支援的機型）：d.dlb = { ifs: ['Eth1/49', …], mode: 'flowlet' | 'per-packet', aging: 微秒, dre: [七個百分比], mac }
//     hardware profile dlb 底下的設定。要重新開機才生效：生效中的那一份在 state.dyn.clk[設備].dlb
//
// 其他廠牌與 IOS 維持原本的做法：只看來源與目的位址（CEF 的 per-destination），每一台算出來的都一樣。
//
// 模型：
//   雜湊是「照流分」：同一條流（同樣的欄位）永遠走同一條路，不管那條路現在有多忙。
//   流的數量少、每一條又很大（RoCE 的訓練流量）的時候，幾條流撞在同一條上行是常態。
//   DLB 的 flowlet 模式：一條流停頓超過 flowlet-aging 之後的下一批封包（一個 flowlet）重新挑出口，挑目前最不忙的那一條。
//   DLB 的 per-packet 模式：每個封包各自挑出口，流量最平均，但封包會亂序 —— 收端要能處理才行。
import { hash } from './sim/core.js';
import { isNexus } from './mtu.js';
import { fmtIp } from './ip.js';

export const LSH_TEXT = {
  sdp: 'address source-destination port source-destination',
  sd: 'address source-destination',
  dp: 'address destination port destination',
  s: 'address source',
};
export const LSH_ROTATE = 32;

/** 把雜湊的每個位元打散（murmur3 的收尾步驟）：只取最低幾個位元也夠亂 */
const mix = (h) => {
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
};

/** NX-OS 自己挑的 universal-id：每一台都不一樣 */
export const defaultSeed = (d) => (d.uid != null ? d.uid >>> 0 : mix(hash('universal-id/' + d.id)) || 1);

/** 這台 Nexus 的負載分擔設定（補上預設值）。auto：universal-id 是系統挑的 */
export function lshOf(d) {
  const c = d.lsh || {};
  return { mode: LSH_TEXT[c.mode] ? c.mode : 'sdp', seed: c.seed != null ? c.seed >>> 0 : defaultSeed(d), rotate: +c.rotate || LSH_ROTATE, concat: !!c.concat, auto: c.seed == null };
}

/**
 * 封包拿來雜湊的第四層欄位：TCP / UDP 才有埠（ICMP 的識別碼不算）。
 * pkt.ecmp = { sport, dport }：把這個封包當成那一條流來雜湊（RoCE 的訓練流量用一個探測封包代表整條流）
 */
export function l4Of(pkt) {
  if (!pkt) return { sport: 0, dport: 0 };
  const e = pkt.ecmp;
  if (e && e.sport != null) return { sport: +e.sport || 0, dport: +e.dport || 0 };
  return pkt.proto === 'tcp' || pkt.proto === 'udp' ? { sport: +pkt.sport || 0, dport: +pkt.dport || 0 } : { sport: 0, dport: 0 };
}

/** NX-OS 的雜湊值：種子、rotate，加上負載分擔模式指定的欄位 */
export function nxHash(d, src, dst, l4) {
  const c = lshOf(d), p = l4 || { sport: 0, dport: 0 };
  const f = c.mode === 'sdp' ? [src, dst, p.sport, p.dport] : c.mode === 'sd' ? [src, dst] : c.mode === 'dp' ? [dst, p.dport] : [src];
  return mix(hash(`${c.seed}/${c.rotate}${c.concat ? 'c' : ''}|${f.join('|')}`));
}

/** 這台設備對一條流算出來的雜湊值（Nexus 以外：只看來源與目的位址） */
export const ecmpHash = (d, src, dst, pkt) => (isNexus(d) ? nxHash(d, src, dst, l4Of(pkt)) : hash(fmtIp(src) + '>' + fmtIp(dst)));

// ───────────────────────── 動態負載平衡 (DLB) ─────────────────────────

/** 支援 DLB 的機型：CloudScale 的 9300-FX3 / GX / GX2 / H1 / H2R（NX-OS 10.5(1)F 起） */
const DLB_MODELS = new Set(['n9364', 'n9332d']);
export const dlbSupported = (d) => DLB_MODELS.has(d.model);
export const DLB_AGING = 500;
export const DLB_DRE = [30, 20, 15, 10, 10, 10, 5];
export const DLB_MAC = '00:cc:cc:cc:cc:cc';
export const DLB_MAX_IFS = 63;

/** 設定裡的 DLB（補上預設值）；沒有設定就是 null */
export function dlbCfg(d) {
  const c = d.dlb;
  return c ? { ifs: [...(c.ifs || [])], mode: c.mode === 'per-packet' ? 'per-packet' : 'flowlet', aging: +c.aging || DLB_AGING, dre: c.dre || DLB_DRE, mac: c.mac || DLB_MAC } : null;
}
/** 目前生效的 DLB（上一次開機時的設定）；沒有就是 null */
export function dlbRunning(state, d) {
  const c = ((state.dyn || {}).clk || {})[d.id];
  return (c && c.dlb) || null;
}
/** 設定和生效中的不一樣：要重新開機 */
export const dlbPending = (state, d) => JSON.stringify(dlbCfg(d)) !== JSON.stringify(dlbRunning(state, d));

/** 這一組等價的路是不是 DLB 的 ECMP 群組：每一條的出口都是生效中的 dlb-interface。回傳生效中的設定或 null */
export function dlbGroup(state, d, ties) {
  const c = isNexus(d) ? dlbRunning(state, d) : null;
  if (!c || !c.ifs.length) return null;
  return ties.every((r) => r.iface && r.iface.bind && r.iface.bind.t === 'port' && c.ifs.includes(r.iface.bind.port)) ? c : null;
}
