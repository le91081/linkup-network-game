// 終端機裡還在跑的指令：ping，以及 connect() 還卡著的 TCP 連線（nc / telnet / curl / ssh / iperf3）。
// 指令是那台電腦上的行程，不是畫面的一部分：選了別台設備、切到別的分頁它照樣在跑，輸出寫進那台電腦的終端機紀錄，回來就看得到。
// 模擬時間每前進一次（main.js 的 tick）就補送這段時間該送的封包。
import { pingDue, pingEnd, pingOver, pingStep } from '../engine/pingjob.js';
import { connDue, connOver, connStep } from '../engine/connjob.js';

const MAX_STEP = 20;   // 時間一次跳很多秒（+30 秒、設備重新開機）：最多補這麼多個，其餘的不送
const MAX_LINES = 3000; // 終端機的紀錄留這麼多行，更舊的捨棄（真的終端機的捲動緩衝區也有上限）

const put = (app, id, lines) => {
  const logs = app.termLog[id];
  if (!logs) return;
  for (const l of lines) logs.push({ t: l.t, c: l.c });
  if (logs.length > MAX_LINES) logs.splice(0, logs.length - MAX_LINES + 500);
};

/** 這台電腦的終端機現在有沒有指令在跑 */
export const jobOf = (app, id) => (app.jobs || {})[id] || null;

/**
 * 卡住的連線有了結果：把結果交回給還在等的那個指令（ui/terminal.js 的 waitConn），它接著印自己的輸出。
 * 印的動作在這一輪的事件之後才做完，所以晚一點再請面板重畫（選到別台再回來的終端機是另一個畫面）
 */
const connEnd = (app, id, job, out) => {
  if (app.jobs[id] === job) delete app.jobs[id];
  if (job.finish) job.finish(out);
  setTimeout(() => app.refreshLive(), 0);
};

/** connect() 還卡著：照 1、3、7、15、31、63 秒重送 SYN；有了結果（連上、被拒絕、收到 ICMP 錯誤）或期限到了就結束 */
function connTick(app, id, job) {
  let n = connDue(app.state, job);
  while (n-- > 0) {
    const s = connStep(app.state, job);
    if (s.done) { connEnd(app, id, job, { res: s.res, waited: s.at, retx: job.sent, changed: true }); return; }
  }
  if (connOver(app.state, job)) connEnd(app, id, job, { res: job.last, waited: job.giveUp, retx: job.sent, timedOut: job.byApp ? 'app' : 'kernel' });
}

/** 模擬時間前進之後：每個還在跑的 ping 補送該送的封包（送滿了、期限到了就印統計並結束）；卡住的連線重送 SYN */
export function jobsTick(app) {
  const jobs = app.jobs || {};
  for (const [id, job] of Object.entries(jobs)) {
    const d = app.state.devices[id];
    // 電腦不見了、關機了：行程跟著沒了，不會印統計
    if (!d || !app.termLog[id] || (app.state.down || {})[id]) { delete jobs[id]; continue; }
    if (job.kind === 'conn') { connTick(app, id, job); continue; }
    const due = pingDue(app.state, job), n = Math.min(due, MAX_STEP);
    if (due > n) job.t0 += (due - n) * job.every;
    for (let k = 0; k < n; k++) put(app, id, pingStep(app.state, job).lines);
    if (pingOver(app.state, job)) { put(app, id, pingEnd(job)); delete jobs[id]; }
  }
}

/** Ctrl-C：印 ^C（ping 還有統計），結束。回傳有沒有東西被停掉 */
export function jobStop(app, id) {
  const job = jobOf(app, id);
  if (!job) return false;
  if (job.kind === 'conn') {
    put(app, id, [{ t: '^C' }, ...(job.onAbort || [])]);
    connEnd(app, id, job, { aborted: true, res: job.last, retx: job.sent });
    return true;
  }
  put(app, id, [{ t: '^C' }, ...pingEnd(job)]);
  delete app.jobs[id];
  return true;
}
