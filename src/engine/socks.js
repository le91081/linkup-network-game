// 主機（電腦、伺服器）上的 TCP 連線，給 ss 看（ui/term-ss.js 與 engine/hostsock.js）：
//   還保持著的連線（ssh / sftp / ftp 的控制連線、curl / wget 等回應的那一下）—— 兩端各記一筆 ESTAB；
//   做完的連線：先送 FIN 的那一端進 TIME-WAIT，留 60 秒（include/net/tcp.h 的 TCP_TIMEWAIT_LEN）才消失；
//   被動關閉的那一端（CLOSE-WAIT → LAST-ACK → CLOSED）收到最後一個 ACK 就沒了。
// 引擎內部的檢查（QUIET、quiet 的 transact）不算：那些封包也不會出現在擷取裡。
// state.dyn.socks[設備] = [{ cid, st: 'ESTAB' | 'TIME-WAIT', v6, l: { ip, port }, r: { ip, port }, comm, t0, t }]
// （state.dyn 會被 JSON 複製：IPv6 位址存成十進位的字串，hostConns 再換回 BigInt）
import { QUIET } from './sim/core.js';

export const TW_LEN = 60;
const MAX = 400;
// 引擎內部的檢查（QUIET）不留紀錄
const isHost = (d) => !QUIET && !!d && (d.kind === 'host' || d.kind === 'server');
const tab = (state, id) => ((state.dyn.socks ||= {})[id] ||= []);
const store = (e) => ({ ...e, l: { ...e.l, ip: String(e.l.ip) }, r: { ...e.r, ip: String(e.r.ip) } });
const load = (e) => ({ ...e, l: { ...e.l, ip: e.v6 ? BigInt(e.l.ip) : +e.l.ip }, r: { ...e.r, ip: e.v6 ? BigInt(e.r.ip) : +e.r.ip } });

/**
 * 伺服器這一端完成了三向交握：Ubuntu 24.04 的 ssh.socket 由 systemd 先聽著，第一條連到 22 埠的連線進來才把 sshd 叫起來（之後 sshd 一直在跑）
 */
export function sockAccepted(state, devId, port) {
  if (!state.dyn || !isHost(state.devices[devId]) || +port !== 22) return;
  (state.dyn.sshd ||= {})[devId] = true;
}
/** 連線建立好了（keep）：這一端記一筆 ESTAB。comm 是用戶端的程式（curl、ssh…），伺服器那端由 ss 照埠號找 daemon */
export function sockEstab(state, devId, e) {
  if (!state.dyn || !isHost(state.devices[devId])) return;
  const list = prune(tab(state, devId), state.clock || 0);
  if (list.length >= MAX) list.shift();
  list.push({ ...store(e), st: 'ESTAB', t0: state.clock || 0 });
}
/** 直接記一筆 TIME-WAIT（測試用的連線在 transact 裡就關掉了：用戶端先送 FIN） */
export function sockTimeWait(state, devId, e) {
  if (!state.dyn || !isHost(state.devices[devId])) return;
  const list = prune(tab(state, devId), state.clock || 0);
  if (list.length >= MAX) list.shift();
  list.push({ ...store(e), st: 'TIME-WAIT', t0: state.clock || 0, t: state.clock || 0 });
}
/** 保持的連線關掉了：先送 FIN 的那一端（active）進 TIME-WAIT，另一端直接消失。active 是 null：連線斷掉（沒有 FIN），兩端都拿掉 */
export function sockFin(state, cid, active) {
  if (QUIET || !cid || !state.dyn || !state.dyn.socks) return;
  for (const [id, list] of Object.entries(state.dyn.socks)) {
    for (let k = list.length - 1; k >= 0; k--) {
      const e = list[k];
      if (e.cid !== cid || e.st !== 'ESTAB') continue;
      if (id === active) list[k] = { ...e, st: 'TIME-WAIT', t: state.clock || 0 };
      else list.splice(k, 1);
    }
  }
}
/** 過了 60 秒的 TIME-WAIT 清掉（寫進來的時候也清：state.dyn 每一輪計算都整份複製，不留沒用的） */
function prune(list, now) {
  for (let k = list.length - 1; k >= 0; k--) if (list[k].st === 'TIME-WAIT' && now - list[k].t >= TW_LEN) list.splice(k, 1);
  return list;
}
/** 這台現在的連線：過了 60 秒的 TIME-WAIT 先清掉。回傳的 TIME-WAIT 帶著還剩幾毫秒（ss -o 的 timer:(timewait,…)） */
export function hostConns(state, devId) {
  const list = ((state.dyn && state.dyn.socks) || {})[devId];
  if (!list) return [];
  const now = state.clock || 0;
  prune(list, now);
  // 剩下的時間：核心用 jiffies 算（HZ=250），從排定到 ss 去問至少過了一個 jiffy（4 ms），所以剛進 TIME-WAIT 的是 59sec，不會是 1min
  return list.map((e) => (e.st === 'TIME-WAIT' ? { ...load(e), left: Math.max(1, Math.min(TW_LEN * 1000 - 4, Math.round((e.t + TW_LEN - now) * 1000))) } : load(e)));
}
