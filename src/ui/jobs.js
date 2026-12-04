// 終端機裡還在跑的指令（目前只有 ping）。指令是那台電腦上的行程，不是畫面的一部分：
// 選了別台設備、切到別的分頁它照樣在跑，輸出寫進那台電腦的終端機紀錄，回來就看得到哪幾個封包掉了。
// 模擬時間每前進一次（main.js 的 tick）就補送這段時間該送的封包。
import { pingDue, pingEnd, pingOver, pingStep } from '../engine/pingjob.js';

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

/** 模擬時間前進之後：每個還在跑的 ping 補送該送的封包；送滿了、期限到了就印統計並結束 */
export function jobsTick(app) {
  const jobs = app.jobs || {};
  for (const [id, job] of Object.entries(jobs)) {
    const d = app.state.devices[id];
    // 電腦不見了、關機了：行程跟著沒了，不會印統計
    if (!d || !app.termLog[id] || (app.state.down || {})[id]) { delete jobs[id]; continue; }
    const due = pingDue(app.state, job), n = Math.min(due, MAX_STEP);
    if (due > n) job.t0 += (due - n) * job.every;
    for (let k = 0; k < n; k++) put(app, id, pingStep(app.state, job).lines);
    if (pingOver(app.state, job)) { put(app, id, pingEnd(job)); delete jobs[id]; }
  }
}

/** Ctrl-C：印 ^C 與統計，結束。回傳有沒有東西被停掉 */
export function jobStop(app, id) {
  const job = jobOf(app, id);
  if (!job) return false;
  put(app, id, [{ t: '^C' }, ...pingEnd(job)]);
  delete app.jobs[id];
  return true;
}
