/**
 * NetworkManager 1.46（Ubuntu 24.04）：DHCPv4 要不到位址的那段期間。
 *
 * - 每次啟用連線，DHCP 等 ipv4.dhcp-timeout（預設 45 秒，nm-dhcp-client.c 的 _no_lease_timeout_schedule）。
 * - 內建的 n-dhcp4 送 DISCOVER：NM 把開始的延遲設成 1 毫秒，之後照 2、4、8、16、32 秒（最多 64 秒）加上不到 1 秒的亂數重送（n-dhcp4-c-connection.c）。
 * - 逾時之後 IPv4 失敗；ipv4.may-fail 預設 yes，IPv6 拿到位址的話整個連線照樣是 activated（_dev_ip_state_check：至少要有一個成功），
 *   DHCPv4 的用戶端沒有被停掉（看得到的原始碼只把狀態設成 FAILED），照樣一直送 —— 這一點是推的。
 * - IPv6 也沒有的話這次啟用失敗（ip-config-unavailable）、回到 disconnected，policy 約 0.05 秒後自動再試（真的紀錄裡 0.02 – 0.7 秒）；
 *   autoconnect-retries 的全域預設 4 次都失敗之後封鎖自動連線 AUTOCONNECT_RESET_RETRIES_TIMER_SEC（300 秒）再從頭（Arch 論壇的紀錄：第四次失敗之後剛好 300 秒）。
 *
 * 一段「要不到位址」的期間記成 state.dyn.nm[設備/介面] 裡的一筆（run），時間都是模擬時鐘的秒：
 * { boot（那一次開機）, e（第一次嘗試的 beginning transaction）, c（記下來的那一刻）, atBoot（開機時就要不到）, manual（nmcli connection up）,
 *   v6at（IPv6 有位址的那一刻）, fix（DHCP 伺服器開始有回應）, kick（dhcpcd 自己送了 DISCOVER）, open（不再等，照舊每次都要）,
 *   got（拿到租約）, ip / gw（拿到的位址、有沒有閘道）, by（'dhcpcd'：不是 NetworkManager 要到的）, end（拔線、改成手動、關機） }
 */
import { machineIdOf, uuidDashed } from './dmi.js';
import { hash } from './sim/core.js';
import { hostProcs } from './procs.js';

export const NM_DHCP_TIMEOUT = 45, NM_TRIES = 4, NM_RESET = 300;
/** 逾時到 ip-config -> failed（_dev_ip_state_check 是排到下一輪做的） */
export const NM_FAIL = 0.015;
/** failed 到下一次的 beginning transaction：policy: auto-activating 在 0.041 秒後，再 0.012 秒到 ip-config */
export const NM_NEXT = 0.0534;
/** 開始啟用（policy: auto-activating）到 beginning transaction */
export const NM_LEAD = 0.0123;
/** DISCOVER 送出到拿到租約（OFFER、REQUEST、ACK） */
export const NM_DORA = 1.01;
/** IPv6 的設定好（RA、SLAAC 的 DAD）：從這次嘗試開始算（推的） */
export const NM_V6 = 1.6;
const PERIOD = NM_DHCP_TIMEOUT + NM_FAIL + NM_NEXT;
const CYCLE = (NM_TRIES - 1) * PERIOD + NM_DHCP_TIMEOUT + NM_FAIL + NM_RESET + NM_NEXT;

/** 是 Ubuntu、網卡由 NetworkManager 管的主機（IP 電話、手機以外的主機） */
export const nmHost = (d, catalog) => d.kind === 'host' && !(catalog[d.model] || {}).phone;
/** netplan 產生的 NetworkManager 連線名稱（netplan 1.0 的 src/nm.c：沒有另外取名的叫 netplan-<網卡>，Wi-Fi 每個基地台一個 netplan-<網卡>-<SSID>；沒有設 SSID 的 Wi-Fi 沒有連線） */
export const nmConName = (i) => (i.bind && i.bind.t === 'wlan' ? (i.wifi && i.wifi.ssid ? `netplan-${i.id}-${i.wifi.ssid}` : null) : `netplan-${i.id}`);
/** 連線的 UUID：eth 網卡跟 journal（engine/journal.js）的 NetworkManager 開機紀錄用同一個算法，其他的照網卡名稱（Wi-Fi 再加上 SSID）算 */
export function nmConUuid(d, i) {
  const k = d.ifaces.filter((x) => /^eth\d+$/.test(x.id)).indexOf(i);
  return uuidDashed(machineIdOf({ id: d.id + (k >= 0 ? '#nm' + k : '#nm-' + i.id + (i.bind && i.bind.t === 'wlan' ? '-' + i.wifi.ssid : '')), model: '', name: '' }));
}
const nmIface = (i) => !!i.bind && (i.bind.t === 'port' || i.bind.t === 'wlan');
/** 開機紀錄裡的 eth<k>：第幾張有線網卡（不是 eth 開頭的回傳 -1） */
export const ethIndex = (d, i) => (d.ifaces || []).filter((x) => /^eth\d+$/.test(x.id)).indexOf(i);

/**
 * 開機的時候 eth<k> 第一次 DHCP 的 beginning transaction，從開機算起的秒數（跟 engine/journal.js 開機紀錄裡的一樣）：
 * NetworkManager 啟動後 0.12 秒認到網卡、約 2.2 – 3.4 秒之後線路接上，再 0.01 秒開始 DHCP
 */
export function nmBootMono(dev, bootKey, k) {
  const nm = hostProcs(dev, { sync: !(dev.clock && dev.clock.sync === false), docker: !!dev.docker }).by.nm;
  if (!nm) return null;
  return nm.t + 0.12 + k * 0.01 + 2.2 + (hash(`${dev.id}|${bootKey}|lk${k}`) % 1000) / 1000 * 1.2 + 0.01;
}

// ───────────── 時間表 ─────────────
/** 第 n 次嘗試的第 k 個 DISCOVER 之後的亂數（不到 1 秒，每個介面每次不一樣） */
const jit = (seed, n, k) => (hash(`${seed}|nm|${n}|${k}`) % 1000) / 1000;

/** 從 b 開始的一次 DHCP 交易，DISCOVER 送出的時刻，到 until 為止 */
function txTimes(seed, n, b, until) {
  const out = [];
  for (let s = b + 0.001, k = 0; s <= until && k < 100000; k++) {
    out.push(s);
    s += 2 ** Math.min(k + 1, 6) + jit(seed, n, k);
  }
  return out;
}

/** 第 n 次嘗試的開始 */
export function nmTryStart(e, n) {
  return e + Math.floor(n / NM_TRIES) * CYCLE + (n % NM_TRIES) * PERIOD;
}

/** 不管 IPv6：t 這一刻是第幾次嘗試。kind：try（在等 DHCP）、gap（剛失敗，下一次還沒開始，不到 0.06 秒）、block（四次都失敗，封鎖自動連線） */
function phase0(e, t) {
  const c = Math.max(0, Math.floor((t - e) / CYCLE)), c0 = e + c * CYCLE;
  const j = Math.min(NM_TRIES - 1, Math.max(0, Math.floor((t - c0) / PERIOD)));
  const b = c0 + j * PERIOD, f = b + NM_DHCP_TIMEOUT + NM_FAIL, n = c * NM_TRIES + j;
  if (t < f) return { kind: 'try', n, b, f };
  if (j === NM_TRIES - 1) return { kind: 'block', n, b, f, until: c0 + CYCLE };
  return { kind: 'gap', n, b, f };
}

/** IPv6 有位址之後的那一次嘗試（從那一次起連線是 activated，不會再失敗） */
function v6Try(r) {
  if (r.v6at == null) return null;
  const p = phase0(r.e, r.v6at);
  if (p.kind === 'try') return { n: p.n, b: p.b };
  return { n: p.n + 1, b: nmTryStart(r.e, p.n + 1) };
}

/** t 這一刻在時間表的哪裡：phase0 再加上 v6（IPv6 設定好了，連線是 activated，DHCPv4 一直送；那一次嘗試開始之後 IPv6 要 1.6 秒才設定好） */
export function nmPhase(r, t) {
  const A = v6Try(r);
  if (A && t >= Math.max(A.b + NM_V6, r.v6at)) return { kind: 'v6', n: A.n, b: A.b, f: Infinity };
  return phase0(r.e, t);
}

/** t 之後（不含 t）的下一個 DISCOVER。seed：每個介面不一樣（設備/介面） */
export function nmNextTx(seed, r, t) {
  let p = nmPhase(r, t);
  for (let guard = 0; guard < 8; guard++) {
    if (p.kind === 'v6') return txTimes(seed, p.n, p.b, Math.max(t, p.b) + 130).find((x) => x > t) ?? null;
    if (p.kind === 'try') {
      const s = txTimes(seed, p.n, p.b, p.f - NM_FAIL).find((x) => x > t);
      if (s != null) return s;
    }
    // 這次不會再送了：下一次嘗試（四次都失敗的話是封鎖結束的那一刻）
    p = nmPhase(r, nmTryStart(r.e, p.n + 1) + 1e-9);
  }
  return null;
}

/** 從 e 到 end 之間的每一次嘗試：{ n, b, f（end 之前沒有失敗是 null） } */
export function nmTries(e, end) {
  const out = [];
  for (let n = 0; n < 200000; n++) {
    const b = nmTryStart(e, n);
    if (b > end) break;
    const f = b + NM_DHCP_TIMEOUT + NM_FAIL;
    out.push({ n, b, f: f <= end ? f : null });
  }
  return out;
}

// ───────────── 每次重新計算 ─────────────
const runsOf = (state, ck) => ((state.dyn && state.dyn.nm) || {})[ck];
/** 這一次重新計算才記下來的（同一次計算裡的第二輪，例如無線網路的 AP 剛加入控制器，不用等） */
const fresh = new WeakMap();
/** 每一次重新計算的一開始 */
export function nmBegin(state) { fresh.set(state, new Set()); }
const isFresh = (state, ck) => !!(fresh.get(state) || new Set()).has(ck);
/** 這張網卡現在還在要不到位址的那一筆（沒有的話 null） */
export function nmCur(state, d, i) {
  const runs = runsOf(state, d.id + '/' + i.id), r = runs && runs[runs.length - 1];
  const c = ((state.dyn && state.dyn.clk) || {})[d.id];
  return r && c && r.boot === c.boot && r.got == null && r.end == null ? r : null;
}
/** DHCP 伺服器從 fix 開始有回應：拿到租約的那一刻（下一個 DISCOVER 再加上 DORA） */
export function nmGrant(r, ck) {
  const s = nmNextTx(ck, r, r.fix - 1e-9);
  return s == null ? Infinity : s + NM_DORA;
}

/** 重新計算一開始：哪些網卡這一次不能向 DHCP 要（還在等下一個 DISCOVER） */
export function nmGates(state, devs, catalog) {
  const out = new Set(), now = state.clock;
  for (const d of devs) {
    if (!nmHost(d, catalog)) continue;
    for (const i of d.ifaces) {
      if (i.mode !== 'dhcp' || !nmIface(i)) continue;
      const r = nmCur(state, d, i);
      if (!r || r.open || r.kick === now || isFresh(state, d.id + '/' + i.id)) continue;
      if (r.fix != null && now >= nmGrant(r, d.id + '/' + i.id)) continue;
      out.add(d.id + '/' + i.id);
    }
  }
  return out;
}

/**
 * 這一次沒有要到位址（也沒有還沒到期的租約）：記下這段期間；這一次是在等的話，問問看 DHCP 伺服器現在有沒有回應（probe 不改任何東西）。
 * 有回應：到了下一個 DISCOVER 才拿得到，排一個收斂的計時
 */
export function nmFail(state, d, i, gate, probe) {
  if (!nmIface(i)) return;
  const now = state.clock, c = state.dyn.clk[d.id], ck = d.id + '/' + i.id;
  const runs = ((state.dyn.nm ||= {})[ck] ||= []);
  let r = nmCur(state, d, i);
  if (!r) {
    // 這一次開機第一次算到這台：開機時 NetworkManager 就開始要了（engine/journal.js 開機紀錄的那一刻）
    const first = !!state.dyn.boot || (state.dyn.nmSeen || {})[d.id] !== c.boot, k = ethIndex(d, i);
    const mono = first ? nmBootMono(d, c.boot, k >= 0 ? k : d.ifaces.indexOf(i)) : null;
    r = mono != null ? { boot: c.boot, e: c.boot + mono, c: now, atBoot: true } : { boot: c.boot, e: now + NM_LEAD, c: now };
    runs.push(r);
    if (runs.length > 20) runs.shift();
    if (fresh.get(state)) fresh.get(state).add(ck);
  }
  if (!gate.has(ck)) {
    // 這一次照樣要過了，還是沒有：等到的那個 DISCOVER 沒拿到的話，之後不再等（照舊每次都要）
    if (r.fix != null) { r.open = true; delete r.fix; }
    delete r.kick;
    return;
  }
  if (!probe()) { delete r.fix; return; }
  if (r.fix == null) r.fix = now;
  const at = nmGrant(r, ck);
  i.rt.note = 'DHCP 伺服器現在有回應了：NetworkManager 下一次送 DHCPDISCOVER 才拿得到位址';
  if (isFinite(at)) state.rt.pending.push({ at, dev: d.id, kind: 'nm', text: `${d.name}：NetworkManager 在等下一次送 DHCPDISCOVER（${i.id}）` });
}

/** 重新計算的最後：拿到位址、拔線、改成手動、關機的，結束那一段；IPv6 有沒有位址 */
export function nmAfter(state, devs, catalog) {
  const now = state.clock, all = (state.dyn && state.dyn.nm) || {};
  for (const d of devs) {
    if (!nmHost(d, catalog)) continue;
    const c = state.dyn.clk[d.id];
    if (!c) continue;
    for (const i of d.ifaces) {
      const ck = d.id + '/' + i.id, runs = all[ck], r = runs && runs[runs.length - 1];
      if (!r || r.got != null || r.end != null) continue;
      if (r.boot !== c.boot) { r.end = now; continue; } // 重新開機了
      if (i.rt.ip != null && i.rt.src === 'dhcp') {
        const g = r.kick === now || r.open ? now : r.fix != null ? Math.min(now, nmGrant(r, ck)) : now;
        Object.assign(r, { got: g, ip: i.rt.ip, gw: i.rt.gw != null });
        if (r.kick === now) r.by = 'dhcpcd';
        delete r.kick;
        continue;
      }
      if (!(i.rt.active && i.rt.link && i.mode === 'dhcp' && !i.released)) { r.end = now; continue; }
      // IPv6 有位址：連線照樣是 activated（從那一次嘗試起）；之後又沒有了，這一次啟用失敗，重新開始
      const v6 = !!(i.rt.v6 && i.rt.v6.addrs && i.rt.v6.addrs.length);
      if (v6 && r.v6at == null) r.v6at = isFresh(state, ck) ? r.e : now;
      else if (!v6 && r.v6at != null) { r.end = now; runs.push({ boot: c.boot, e: now + NM_LEAD, c: now }); if (runs.length > 20) runs.shift(); }
    }
    if (!(state.down && state.down[d.id])) (state.dyn.nmSeen ||= {})[d.id] = c.boot;
  }
}

/** sudo nmcli connection up：還在要不到位址的話，重新啟用一次（從第一次嘗試開始算）；用 dhcpcd -k 歸還過的，這一次啟用會再要位址 */
export function nmUp(state, d, i) {
  delete i.released;
  const r = nmCur(state, d, i);
  if (!r) return false;
  const now = state.clock || 0;
  r.end = now;
  const runs = state.dyn.nm[d.id + '/' + i.id];
  runs.push({ boot: r.boot, e: now + NM_LEAD, c: now, manual: true });
  if (runs.length > 20) runs.shift();
  return true;
}

// ───────────── Wi-Fi 的 nmcli connection up ─────────────
/** wpa_supplicant 掃描兩個頻段（推的；真的大約 2 – 4 秒） */
export const WIFI_SCAN = 3;
/** 找到之後的驗證、關聯與四向交握（推的） */
export const WIFI_JOIN = 0.2;
/** 等 wpa_supplicant 連上的上限（nm-device.c 的 SUPPLICANT_DEFAULT_TIMEOUT，802-1x.auth-timeout 可以改） */
export const WIFI_TIMEOUT = 25;
/** WPA2 的密碼錯：第二個訊息的 MIC 不對，hostapd 隔 0.1、1、1、1 秒重送第一個訊息，之後斷線 */
const WIFI_4WAY = 3.1;
/** 沒有連上的原因（sim/wifi.js 的 i.rt.miss）：開始啟用之後多久失敗。WEP 的密碼錯照樣連得上，是 DHCP 逾時 */
export const wifiFailAfter = (miss) => (miss === 'psk' ? WIFI_SCAN + WIFI_JOIN + WIFI_4WAY : miss === 'wep' ? WIFI_SCAN + WIFI_JOIN + NM_DHCP_TIMEOUT + NM_FAIL : WIFI_TIMEOUT);

/**
 * 沒有連上的 Wi-Fi 開始啟用：記在 state.dyn.nmw[設備/介面]，給 journal 用。
 * { boot, t（開始）, ssid, sec（open / psk / wep / eap）, miss（失敗的原因）, f（失敗的時刻）, ok（連上的時刻）, got（拿到位址）, ip, gw, cut（被下一次啟用打斷） }
 */
export function nmWifiStart(state, d, i) {
  const c = ((state.dyn && state.dyn.clk) || {})[d.id], now = state.clock || 0, w = i.wifi || {}, miss = i.rt.miss || 'ssid';
  if (!c) return;
  const runs = ((state.dyn.nmw ||= {})[d.id + '/' + i.id] ||= []), last = runs[runs.length - 1];
  if (last && last.f != null && last.f > now) { last.cut = now; last.f = null; }
  // 按 Ctrl+C 只有 nmcli 結束，NetworkManager 照樣做完：先把會失敗的時刻記下來
  runs.push({ boot: c.boot, t: now, ssid: w.ssid, sec: miss === 'eap' || miss === 'wep' ? miss : w.pass ? 'psk' : 'open', miss, f: now + wifiFailAfter(miss) });
  if (runs.length > 20) runs.shift();
}
/** 這一次啟用的結果：res 蓋在最後一筆上（ok：後來連上了；miss: 'dhcp'：連上了、DHCP 逾時） */
export function nmWifiEnd(state, d, i, res) {
  const runs = ((state.dyn && state.dyn.nmw) || {})[d.id + '/' + i.id], r = runs && runs[runs.length - 1];
  if (r) Object.assign(r, res);
}
export const nmWifiRunsOf = (state, d, i, key) => (((state.dyn && state.dyn.nmw) || {})[d.id + '/' + i.id] || []).filter((r) => r.boot === key);

/** 那一次啟用 NetworkManager 寫的紀錄（1.46 的 nm-device-wifi.c、nm-supplicant-config.c）。o 同 nmLog */
export function nmWifiLog(r, o, emit) {
  const D = (t, m, pr) => emit(t, `device (${o.dev}): ${m}`, pr);
  const ch = (t, a, b, why = 'none') => D(t, `state change: ${a} -> ${b} (reason '${why}', sys-iface-state: 'managed')`);
  const sup = (t, ...st) => st.slice(1).forEach((x, k) => D(t + k * 0.03, `supplicant interface state: ${st[k]} -> ${x}`));
  const glob = (t, v) => { if (o.glob) emit(t, `manager: NetworkManager state is now ${v}`); };
  const { t } = r, sec = r.sec !== 'open';
  D(t, `Activation: starting connection '${o.con}' (${o.uuid})`);
  ch(t + 0.0002, 'disconnected', 'prepare');
  glob(t + 0.0008, 'CONNECTING');
  ch(t + 0.001, 'prepare', 'config');
  if (sec) {
    // 套用的設定檔一開始不帶密碼：先說需要，從設定檔拿到之後重來一次
    D(t + 0.0014, `Activation: (wifi) access point '${o.con}' has security, but secrets are required.`);
    ch(t + 0.0015, 'config', 'need-auth');
    ch(t + 0.003, 'need-auth', 'prepare');
    ch(t + 0.0034, 'prepare', 'config');
    D(t + 0.0038, `Activation: (wifi) connection '${o.con}' has security, and secrets exist.  No new secrets needed.`);
  } else D(t + 0.0038, `Activation: (wifi) connection '${o.con}' requires no security.  No secrets needed.`);
  const conf = [['ssid', r.ssid], ['scan_ssid', '1'], ['bgscan', r.sec === 'eap' ? 'simple:30:-65:300' : 'simple:30:-70:86400']];
  conf.push(['key_mgmt', { open: 'NONE', wep: 'NONE', eap: 'WPA-EAP FT-EAP FT-EAP-SHA384 WPA-EAP-SHA256' }[r.sec] || 'WPA-PSK WPA-PSK-SHA256 FT-PSK SAE FT-SAE']);
  if (r.sec === 'psk') conf.push(['psk', '<hidden>']);
  if (r.sec === 'wep') conf.push(['wep_key0', '<hidden>'], ['wep_tx_keyidx', '0']);
  for (const [k, v] of conf) emit(t + 0.004, `Config: added '${k}' value '${v}'`);
  sup(t + 0.05, 'disconnected', 'scanning');
  if (r.cut != null) { ch(r.cut, 'config', 'deactivating', 'new-activation'); ch(r.cut + 0.0005, 'deactivating', 'disconnected', 'new-activation'); return; }
  const failed = (f, from, why) => {
    ch(f, from, 'failed', why);
    glob(f + 0.001, 'DISCONNECTED');
    D(f + 0.0024, `Activation: failed for connection '${o.con}'`, 4);
    ch(f + 0.0028, 'failed', 'disconnected');
  };
  const joined = (at) => {
    sup(at - 0.12, 'scanning', 'authenticating', 'associating', ...(sec && r.sec !== 'wep' ? ['4way_handshake'] : []), 'completed');
    D(at, `Activation: (wifi) Stage 2 of 5 (Device Configure) successful. Connected to wireless network "${r.ssid}"`);
    ch(at + 0.0004, 'config', 'ip-config');
    if (!r.fixed) emit(at + 0.001, `dhcp4 (${o.dev}): activation: beginning transaction (timeout in 45 seconds)`);
  };
  const noSecrets = (f) => { D(f, 'no secrets: No agents were available for this request.', 4); failed(f + 0.0003, 'need-auth', 'no-secrets'); };
  const found = t + WIFI_SCAN, { f } = r;
  if (r.ok != null) {
    joined(r.ok);
    if (r.got != null) {
      const g = r.got;
      if (!r.fixed) emit(g, `dhcp4 (${o.dev}): state changed new lease, address=${o.fmt(r.ip)}`);
      if (r.gw) emit(g, `policy: set '${o.con}' (${o.dev}) as default for IPv4 routing and DNS`);
      ch(g + 0.02, 'ip-config', 'ip-check'); ch(g + 0.02, 'ip-check', 'secondaries'); ch(g + 0.02, 'secondaries', 'activated');
      glob(g + 0.02, 'CONNECTED_SITE');
      D(g + 0.02, 'Activation: successful, device activated.');
      if (r.gw) glob(g + 0.03, 'CONNECTED_GLOBAL');
      return;
    }
  }
  if (f == null) return;
  if (r.miss === 'wep' || r.miss === 'dhcp') {
    if (r.ok == null) joined(found + WIFI_JOIN);
    failed(f, 'ip-config', 'ip-config-unavailable');
    emit(f + 0.0098, `dhcp4 (${o.dev}): canceled DHCP transaction`);
    emit(f + 0.0099, `dhcp4 (${o.dev}): state changed no lease`);
  } else if (r.miss === 'psk') {
    sup(f - WIFI_4WAY - 0.1, 'scanning', 'authenticating', 'associating', '4way_handshake');
    sup(f, '4way_handshake', 'disconnected');
    D(f + 0.0002, 'Activation: (wifi) disconnected during association, asking for new key');
    ch(f + 0.0004, 'config', 'need-auth', 'supplicant-disconnect');
    noSecrets(f + 0.004);
  } else if (r.miss === 'eap') {
    sup(found, 'scanning', 'authenticating', 'associating', 'associated');
    sup(found + 0.9, 'associated', 'disconnected', 'scanning');
    D(f, 'Activation: (wifi) association took too long', 4);
    ch(f + 0.0002, 'config', 'need-auth');
    D(f + 0.0004, 'Activation: (wifi) asking for new secrets', 4);
    noSecrets(f + 0.004);
  } else {
    // WPA3 的密碼錯停在 authenticating（SAE）：NetworkManager 要到 associating 才算找到這個 SSID
    if (r.miss === 'sae') sup(found, 'scanning', 'authenticating', 'disconnected', 'scanning');
    D(f, 'Activation: (wifi) association took too long, failing activation', 4);
    failed(f + 0.0002, 'config', 'ssid-not-found');
  }
}

// ───────────── nmcli ─────────────
/**
 * nmcli 看到的狀態：還在要不到位址的那段期間才有（其他照原本的）。
 * { code: 100 / 70 / 30, text, active（連線是不是還在啟用：CONNECTION 那一欄）, kind, next（下一個 DISCOVER）, grant（拿得到位址的那一刻）, until（封鎖結束）, tries（這一輪第幾次） }
 */
export function nmView(state, d, i) {
  const r = nmCur(state, d, i);
  if (!r) return null;
  const now = state.clock || 0, p = nmPhase(r, now), ck = d.id + '/' + i.id;
  const base = { kind: p.kind, next: nmNextTx(ck, r, now), grant: r.fix != null ? nmGrant(r, ck) : null, until: p.kind === 'block' ? p.until : null, tries: (p.n % NM_TRIES) + 1 };
  if (p.kind === 'v6') return { ...base, code: 100, text: 'connected', active: true };
  if (p.kind === 'try') return { ...base, code: 70, text: 'connecting (getting IP configuration)', active: true };
  return { ...base, code: 30, text: 'disconnected', active: false };
}

// ───────────── journal ─────────────
/** 這一次開機（key）這張網卡的每一段 */
export const nmRunsOf = (state, d, i, key) => (runsOf(state, d.id + '/' + i.id) || []).filter((r) => r.boot === key);

/**
 * 一段要不到位址的期間 NetworkManager 寫的紀錄（照 1.46 的原始碼與真的紀錄的順序），emit(時刻, 訊息, 優先度)。
 * o: { dev（eth0）, con（netplan-eth0）, uuid, glob（印整體狀態的那幾行）, skip（第一次的開始已經在開機紀錄裡）, gw6（IPv6 有預設路由）, fmt（位址的字串） }
 */
export function nmLog(r, end, o, emit) {
  const stop = Math.min(end, r.got ?? Infinity, r.end ?? Infinity);
  const ch = (a, b, why = 'none') => `device (${o.dev}): state change: ${a} -> ${b} (reason '${why}', sys-iface-state: 'managed')`;
  const start = (b, first) => {
    if (!(first && r.manual)) emit(b - NM_LEAD, `policy: auto-activating connection '${o.con}' (${o.uuid})`);
    emit(b - 0.0115, `device (${o.dev}): Activation: starting connection '${o.con}' (${o.uuid})`);
    emit(b - 0.0114, ch('disconnected', 'prepare'));
    if (o.glob) emit(b - 0.0108, 'manager: NetworkManager state is now CONNECTING');
    emit(b - 0.0105, ch('prepare', 'config'));
    emit(b - 0.0005, ch('config', 'ip-config'));
    emit(b, `dhcp4 (${o.dev}): activation: beginning transaction (timeout in 45 seconds)`);
  };
  const activated = (t, gw) => {
    emit(t, ch('ip-config', 'ip-check'));
    emit(t, ch('ip-check', 'secondaries'));
    emit(t, ch('secondaries', 'activated'));
    if (o.glob) emit(t, 'manager: NetworkManager state is now CONNECTED_SITE');
    emit(t, `device (${o.dev}): Activation: successful, device activated.`);
    if (o.glob && gw) emit(t + 0.01, 'manager: NetworkManager state is now CONNECTED_GLOBAL');
  };
  const A = v6Try(r);
  let v6on = false;
  for (const a of nmTries(r.e, stop)) {
    if (A && a.n > A.n) break;
    if (!(a.n === 0 && o.skip)) start(a.b, a.n === 0);
    if (A && a.n === A.n) {
      const t = Math.max(a.b + NM_V6, r.v6at);
      if (t <= stop) { if (o.gw6) emit(t, `policy: set '${o.con}' (${o.dev}) as default for IPv6 routing and DNS`); activated(t, o.gw6); v6on = true; }
      break;
    }
    if (a.f == null) break;
    const f = a.f;
    emit(f, ch('ip-config', 'failed', 'ip-config-unavailable'));
    if (o.glob) emit(f + 0.001, 'manager: NetworkManager state is now DISCONNECTED');
    emit(f + 0.0024, `device (${o.dev}): Activation: failed for connection '${o.con}'`, 4);
    emit(f + 0.0028, ch('failed', 'disconnected'));
    emit(f + 0.0098, `dhcp4 (${o.dev}): canceled DHCP transaction`);
    emit(f + 0.0099, `dhcp4 (${o.dev}): activation: beginning transaction (timeout in 45 seconds)`);
    emit(f + 0.0099, `dhcp4 (${o.dev}): state changed no lease`);
  }
  // 拿到租約（dhcpcd 要到的不是 NetworkManager 的交易，這裡不印）
  if (r.got != null && r.got <= end && !r.by && r.ip != null) {
    emit(r.got, `dhcp4 (${o.dev}): state changed new lease, address=${o.fmt(r.ip)}`);
    if (r.gw) emit(r.got, `policy: set '${o.con}' (${o.dev}) as default for IPv4 routing and DNS`);
    if (!v6on) activated(r.got + 0.02, r.gw);
  }
}
