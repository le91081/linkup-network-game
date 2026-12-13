// 卡住的 TCP 連線：SYN 送出去之後什麼都沒收到（沒有 SYN-ACK、沒有 RST、也沒有 ICMP 錯誤訊息），connect() 不會馬上失敗 ——
// Linux 等 1、2、4、8、16、32 秒各重送一次 SYN（net.ipv4.tcp_syn_retries = 6），也就是第 1、3、7、15、31、63 秒，
// 最後一次再等 64 秒（第 127 秒）才放棄，回 ETIMEDOUT（Connection timed out）。
// 重送的 SYN 是真的封包：用同一個來源埠再走一次，那時候的網路是什麼樣子就是什麼結果 —— 等的時候把問題修好，下一次重送就連上了。
// 這裡只有引擎的部分（Node 測得到）；終端機那邊由 ui/jobs.js 跟著模擬時鐘呼叫 connDue / connStep / connOver。
// 同一套「等、重送、放棄」也給主機的 tftp 用（engine/hostxfer.js）：它是 UDP，時間表是自己的（每 5 秒重送一次要求，25 秒放棄）。
import { NEIGH_FAIL, SYN_RTO, connHangs, neighHangs, transact } from './sim.js';
import { transact6 } from './sim6.js';
import { sysctlOf } from './dos.js';

/** TCP_RTO_MAX：重送的間隔最多 120 秒 */
const RTO_MAX = 120;
/**
 * net.ipv4.tcp_syn_retries 次重送的時間表：間隔從 1 秒（TCP_TIMEOUT_INIT）開始加倍、最多 120 秒，最後一次之後再等一個間隔才放棄
 * （核心的 tcp_model_timeout：6 次是 (2 << 6) - 1 = 127 秒；超過 6 次之後每多一次多 120 秒）。回傳 { at: [第幾秒重送…], giveUp: 第幾秒放棄 }
 */
export function synSchedule(retries = 6) {
  const n = Math.max(1, Math.min(127, Math.floor(+retries) || 6)), at = [];
  let t = 0, gap = 1;
  for (let k = 0; k < n; k++) { t += gap; at.push(t); gap = Math.min(gap * 2, RTO_MAX); }
  return { at, giveUp: t + gap, retries: n };
}
/** 這台設備的時間表：主機照自己的 sysctl（sudo sysctl -w net.ipv4.tcp_syn_retries=2），其他的是 Linux 的預設 */
export const synScheduleOf = (state, devId) => {
  const d = state.devices[devId];
  return synSchedule(d && d.kind === 'host' ? +sysctlOf(d, 'net.ipv4.tcp_syn_retries') : 6);
};

/** 第幾秒重送 SYN（1、3、7、15、31、63），以及第幾秒放棄（127） */
export const SYN_RETX_AT = SYN_RTO.map((_, k) => SYN_RTO.slice(0, k + 1).reduce((a, b) => a + b, 0));
export const SYN_GIVE_UP = SYN_RETX_AT[SYN_RETX_AT.length - 1] + 2 * SYN_RTO[SYN_RTO.length - 1];

export { connHangs, neighHangs, NEIGH_FAIL };

/**
 * 開始等。o = { v6, dst（IPv6 的目的位址；IPv4 的寫在 spec 裡）, spec（transact / transact6 的 spec）, first（第一次的結果）,
 *   timeout（程式自己設的期限，秒：nc -w、curl --connect-timeout、ssh -o ConnectTimeout；沒有就是核心的 127 秒）,
 *   run（選用：(state, extra) => 結果，自己決定怎麼再連一次；extra = { sport, retx, retxBack }）,
 *   at / giveUp（選用：不是 TCP 的 SYN 的時候，自己的重送時間表與放棄的秒數）, hangs（選用：(結果) => 是不是還要繼續等） }
 */
export function connStart(state, devId, o) {
  const sch = o.at ? null : synScheduleOf(state, devId), at = o.at || sch.at, end = o.at ? +o.giveUp : sch.giveUp, app = o.timeout > 0 && o.timeout < end;
  return { kind: 'conn', dev: devId, v6: !!o.v6, dst: o.dst, spec: o.spec, run: o.run || null, sport: o.first.sport, t0: state.clock || 0, sent: 0, at,
    giveUp: app ? +o.timeout : end, byApp: app, last: o.first, res: null, hangs: o.hangs || null };
}

/** 照模擬時鐘，現在還欠幾次重送沒送（期限到了的那一刻不再送） */
export function connDue(state, job) {
  const el = (state.clock || 0) - job.t0;
  return Math.max(0, (job.at || SYN_RETX_AT).filter((t) => t <= el + 1e-9 && t < job.giveUp).length - job.sent);
}

/** 期限到了：放棄（核心的 ETIMEDOUT，或程式自己設的期限） */
export const connOver = (state, job) => (state.clock || 0) - job.t0 >= job.giveUp - 1e-9;

/**
 * 重送一次 SYN。回傳 { res, done, at }：done 是這一次有了結果（連上了，或收到 RST / ICMP 錯誤訊息），at 是第幾秒送的。
 * retxBack：上一次對方其實有回（SYN-ACK 在回程不見了），這一次它回的也是重送
 */
export function connStep(state, job) {
  const n = job.sent + 1, extra = { sport: job.sport, retx: n, ...(job.last && job.last.phase === 'reply' && (!job.last.rstLost || job.last.saLost) ? { retxBack: true } : {}) };
  // 時間一次跳了很多秒（快轉、加速）：這一次重送其實是早一點送的。時鐘暫時撥回它該送的那一秒，擷取裡的時間才會是第 1、3、7… 秒
  const at = (job.at || SYN_RETX_AT)[n - 1], now = state.clock || 0, due = job.t0 + at, past = due < now - 1e-9;
  if (past) { state.clock = due; state.dyn.replay = {}; }
  let res;
  try {
    res = job.run ? job.run(state, extra) : job.v6 ? transact6(state, job.dev, job.dst, { ...job.spec, ...extra }) : transact(state, job.dev, { ...job.spec, ...extra });
  } finally {
    if (past) { state.clock = now; delete state.dyn.replay; }
  }
  job.sent = n;
  job.last = res;
  const done = !!res.ok || !(job.hangs ? job.hangs(res) : connHangs(res, job.dev, job.v6));
  if (done) job.res = res;
  return { res, done, at };
}
