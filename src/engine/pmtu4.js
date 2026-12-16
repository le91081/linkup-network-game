// Linux 的 IPv4 路徑 MTU（PMTUD）。
//
// 核心收到 ICMP「需要分段」(type 3 code 4) —— 不管是 ping、UDP 還是 TCP 的封包引起的 —— 就替那個目的地記一筆路由例外
// （fib_nh_exception，__ip_rt_update_pmtu）：mtu 是 ICMP 裡寫的下一段 MTU，ip_rt_mtu_expires（600 秒）後過期。
// 只會往小的改：比目前的路徑 MTU 大的不理；比 ip_rt_min_pmtu（552）還小的照 552 記，而且鎖住（之後不再設 DF）。
//
// 之後往那裡的封包看 socket 的 IP_MTU_DISCOVER：
//   want（ping 與 UDP 的預設）：放得下路徑 MTU 的設 DF，放不下的照路徑 MTU 先切好（不設 DF）
//   do（ping -M do）：比路徑 MTU 大的在本機就送不出去（EMSGSIZE：ping 印 local error: message too long）
//   probe（tracepath）：設 DF、不看記下來的路徑 MTU（只看網卡的）
//   dont（ping -M dont；核心回的 Echo reply）：不設 DF，照路徑 MTU 切
//   omit（BIND、dnsmasq 的 UDP）：不設 DF、也不看記下來的路徑 MTU（照網卡的切）
// ip route get / ip route show cache 印出 cache expires …sec mtu …
//
// state.dyn.pmtu4[主機][目的地] = { mtu, t: 學到的時間, lock }
export const PMTU4_EXPIRES = 600;
export const PMTU4_MIN = 552;

const live = (state, e) => state.clock >= e.t && state.clock - e.t < PMTU4_EXPIRES;

/** 往 dst 還沒過期的例外：{ mtu, t, lock } 或 null */
export function pmtu4Of(state, host, dst) {
  const t = state.dyn && state.dyn.pmtu4 && state.dyn.pmtu4[host.id];
  const e = t && t[dst];
  return e && live(state, e) ? e : null;
}

/**
 * 收到「需要分段」：照 __ip_rt_update_pmtu 更新。cur 是目前的路徑 MTU（沒有例外就是出口介面的 MTU）。
 * 回傳記下來的那一筆（沒有改就是 null）
 */
export function pmtu4Learn(state, host, dst, mtu, cur) {
  if (!host || host.kind !== 'host' || !state.dyn || !mtu) return null;
  const old = pmtu4Of(state, host, dst), now = old ? old.mtu : cur;
  if (now != null && now < mtu) return null;
  let lock = false;
  if (mtu < PMTU4_MIN) { lock = true; mtu = Math.min(now ?? PMTU4_MIN, PMTU4_MIN); }
  // 一樣的值、還沒過一半的有效期限：不用重記
  if (old && old.mtu === mtu && !lock && state.clock - old.t < PMTU4_EXPIRES / 2) return null;
  const e = { mtu, t: state.clock, ...(lock ? { lock: true } : {}) };
  ((state.dyn.pmtu4 ||= {})[host.id] ||= {})[dst] = e;
  return e;
}

/** ip route show cache：[{ dst, mtu, lock, left（還有幾秒過期） }] */
export function pmtu4Rows(state, host) {
  const t = (state.dyn && state.dyn.pmtu4 && state.dyn.pmtu4[host.id]) || {};
  return Object.entries(t).filter(([, e]) => live(state, e))
    .map(([dst, e]) => ({ dst: +dst, mtu: e.mtu, lock: !!e.lock, left: Math.max(1, Math.ceil(PMTU4_EXPIRES - (state.clock - e.t))) }))
    .sort((a, b) => a.dst - b.dst);
}

/** ip route flush cache */
export function clearPmtu4(state, host) {
  if (state.dyn && state.dyn.pmtu4) delete state.dyn.pmtu4[host.id];
}

/** 每次重算都做：關機的設備忘掉全部，過期的清掉 */
export function pmtu4Maintain(state) {
  const all = state.dyn && state.dyn.pmtu4;
  if (!all) return;
  const down = state.down || {}, off = (state.rt && state.rt.off) || {};
  for (const id of Object.keys(all)) {
    if (!state.devices[id] || down[id] || off[id]) { delete all[id]; continue; }
    for (const [k, e] of Object.entries(all[id])) if (!live(state, e)) delete all[id][k];
    if (!Object.keys(all[id]).length) delete all[id];
  }
}

/**
 * 送出去之前：socket 的模式（want / do / probe / dont）決定 DF 與要不要先切。
 * len：整個 IP 封包的大小；ifMtu：出口介面的 MTU。回傳 { df, fragMtu（先照這個切）, tooBig（do：本機就送不出去，值是路徑 MTU）}
 */
export function pmtu4Plan(state, host, dst, len, ifMtu, mode = 'want') {
  if (mode === 'omit') return { df: false };
  const e = mode === 'probe' ? null : pmtu4Of(state, host, dst), pm = Math.min(ifMtu, e ? e.mtu : Infinity);
  if (mode === 'do') return len > pm ? { df: true, tooBig: pm } : { df: true };
  if (mode === 'probe') return { df: true };
  const df = mode === 'want' && len <= pm && !(e && e.lock);
  return { df, ...(len > pm && pm < ifMtu ? { fragMtu: pm } : {}) };
}
