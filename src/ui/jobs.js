// 終端機裡還在跑的指令：ping，以及 connect() 還卡著的 TCP 連線（nc / telnet / curl / ssh / iperf3）。
// 指令是那台電腦上的行程，不是畫面的一部分：選了別台設備、切到別的分頁它照樣在跑，輸出寫進那台電腦的終端機紀錄，回來就看得到。
// 模擬時間每前進一次（main.js 的 tick）就補送這段時間該送的封包。
import { pingDue, pingEnd, pingExit, pingFlush, pingOver, pingStep } from '../engine/pingjob.js';
import { connDue, connOver, connStep } from '../engine/connjob.js';
import { logPush, pipeAbort, pipeFlush, pipeOf, pipeTake, setExit } from './term-pipe.js';
import { tdBuffer, tdDrain, tdFile, tdStats } from './term-tcpdump.js';
import { setTap, tapOf } from '../engine/wire.js';

/** ping 的結束狀態（iputils）：一個回應都沒有是 1；-c 與 -w 都給了、期限到了還收不滿 -c 個也是 1；其他是 0 */

const MAX_STEP = 20;   // 時間一次跳很多秒（+30 秒、設備重新開機）：最多補這麼多個，其餘的不送

const put = (app, id, lines) => {
  const logs = app.termLog[id];
  if (!logs) return;
  // ping 接在管線左邊（ping 8.8.8.8 | grep ttl）：輸出進管線，不直接上畫面
  const p = pipeOf(app, id);
  if (p) { for (const l of lines) pipeTake(p, l.t, l.c, (t, c) => logPush(logs, t, c)); return; }
  for (const l of lines) logPush(logs, l.t, l.c);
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

/** tcpdump 結束時的統計（info(1)）：寫到 stderr，所以接管線的時候還是印在終端機上 */
const tdStatLines = (job) => tdStats(job.got, job.recv, 0).map((t) => ({ t, c: 'pre stderr' }));
/** tcpdump 停下來：-w 的檔案全部寫出去，不再收封包 */
const tdClose = (app, id, job) => {
  if (job.w != null) job.save(tdFile(job, true));
  if (app.jobs[id] === job) delete app.jobs[id];
  setTap(app.state, id, false);
};
/**
 * tcpdump：這段時間經過網路卡的訊框解碼印出來（ui/term-tcpdump.js）。-c 抓滿了、後面的程式收夠了（head：下一次寫的時候收到 SIGPIPE，
 * tcpdump 接住它）就把緩衝區寫出去、印統計，正常結束
 */
function tdTick(app, id, job) {
  if (!tapOf(app.state, id)) setTap(app.state, id, true); // 復原 / 重做換了一份狀態：接著抓
  const p = pipeOf(app, id), out = (ls) => put(app, id, ls.map((t) => ({ t, c: 'pre stdout' })));
  // 每個封包印完就寫（終端機、-l 是一行一行的；管線是整塊的）。後面的程式（head）收夠了就結束：tcpdump 要到下一次寫的時候才收到 SIGPIPE
  const emit = (ls) => {
    const w = tdBuffer(job, ls, !p, false);
    if (!w.length) return true;
    if (job.epipe) return false;
    out(w);
    if (p && (pipeFlush(app, id, false) || {}).closed) job.epipe = true;
    return true;
  };
  const r = tdDrain(app.state, id, job, emit);
  if (job.w != null) job.save(tdFile(job, false));
  if (!r.done && !r.stopped) return;
  // 正常結束（-c 抓滿了）：緩衝區裡的寫出去；SIGPIPE 的話寫不出去了
  if (r.done && !r.stopped && !job.epipe) { const w = tdBuffer(job, [], !p, true); if (w.length) out(w); }
  tdClose(app, id, job);
  put(app, id, tdStatLines(job));
  setExit(app, id, 0);
  pipeFlush(app, id, true);
  if (r.stopped && !app.tdPipeTold) { app.tdPipeTold = true; put(app, id, [{ t: '  ↳ 後面的程式收夠了就結束（head -2、grep -m 1）：tcpdump 下一次寫進管線的時候收到 SIGPIPE，接住它、印完統計才結束 —— 所以 captured 比印出來的多', c: 'hint' }]); }
}

/** 模擬時間前進之後：每個還在跑的 ping 補送該送的封包（送滿了、期限到了就印統計並結束）；卡住的連線重送 SYN */
export function jobsTick(app) {
  const jobs = app.jobs || {};
  // tcpdump 最後才處理：同一段時間裡別台的 ping、curl 送出來的封包，這一次就印得出來（不會晚一秒）
  const order = Object.entries(jobs).sort((a, b) => (a[1].kind === 'tcpdump') - (b[1].kind === 'tcpdump'));
  for (const [id, job] of order) {
    if (jobs[id] !== job) continue;
    const d = app.state.devices[id];
    // 電腦不見了、關機了：行程跟著沒了，不會印統計
    if (!d || !app.termLog[id] || (app.state.down || {})[id]) { delete jobs[id]; if (job.kind === 'tcpdump') setTap(app.state, id, false); pipeAbort(app, id, true); continue; }
    if (job.kind === 'conn') { connTick(app, id, job); continue; }
    if (job.kind === 'tcpdump') { tdTick(app, id, job); continue; }
    // 間隔很短（-i 0.05）：一秒要送好幾十個，每一次最多補送兩秒份（至多 200 個）
    const due = pingDue(app.state, job), n = Math.min(due, Math.max(MAX_STEP, Math.min(200, Math.ceil(2 / job.every))));
    if (due > n) job.t0 += (due - n) * job.every;
    for (let k = 0; k < n; k++) {
      put(app, id, pingStep(app.state, job).lines);
      // 管線：一行一行處理的馬上印；head 收夠了就結束，ping 下一次寫的時候收到 SIGPIPE，跟著結束（不印統計）
      if (pipeOf(app, id) && (pipeFlush(app, id, false) || {}).closed) {
        delete jobs[id];
        pipeFlush(app, id, true);
        if (!app.pipeCloseTold) { app.pipeCloseTold = true; put(app, id, [{ t: '  ↳ 後面的程式收夠了就結束（head -3 收到 3 行、grep -m 1 / -q / -l 找到了）：ping 下一次寫進管線的時候收到 SIGPIPE，跟著結束，所以沒有最後的統計', c: 'hint' }]); }
        break;
      }
    }
    if (jobs[id] !== job) continue;
    put(app, id, pingFlush(app.state, job).lines); // 等鄰居的那幾個到期了（這段時間沒有新的封包要送）
    if (pingOver(app.state, job)) { put(app, id, pingEnd(job)); delete jobs[id]; setExit(app, id, pingExit(job)); pipeFlush(app, id, true); }
  }
}

/** Ctrl-C：印 ^C（ping 還有統計），結束。回傳有沒有東西被停掉 */
export function jobStop(app, id) {
  const job = jobOf(app, id);
  if (!job) return false;
  // 管線：Ctrl+C 送給整條管線（同一個行程群組）。^C 是終端機自己回顯的；ping 的統計印進管線，但後面的程式也被中斷了
  if (pipeOf(app, id)) {
    const lost = pipeAbort(app, id);
    put(app, id, [{ t: '^C' }]);
    if (job.kind === 'conn') connEnd(app, id, job, { aborted: true, res: job.last, retx: job.sent });
    else if (job.kind === 'tcpdump') {
      // tcpdump 接住 SIGINT：統計寫到 stderr（終端機），接在回顯的 ^C 後面（補的那個換行寫進了管線）；還在緩衝區裡的輸出，後面的程式已經收不到了
      tdClose(app, id, job);
      const L = app.termLog[id] || [], st = tdStatLines(job);
      if (L.length && L[L.length - 1].t === '^C') { L[L.length - 1] = { ...L[L.length - 1], t: '^C' + st[0].t, c: st[0].c }; put(app, id, st.slice(1)); }
    }
    else delete app.jobs[id];
    setExit(app, id, 130, true); // 後面的程式被 SIGINT 殺掉：bash 不做指令串後面的
    if (lost) put(app, id, [{ t: `  ↳ Ctrl+C 中斷的是整條管線：${lost} 要讀到結尾才會輸出，還沒輸出就被中斷了，所以什麼都沒印${job.kind === 'conn' ? '' : job.kind === 'tcpdump' ? '（只要抓幾個封包，加 -c：sudo tcpdump -c 10 -l -n | grep …）' : '（只要幾個封包的統計，用 ping -c）'}`, c: 'hint' }]);
    return true;
  }
  if (job.kind === 'conn') {
    // 游標停在還沒印完的那一行後面（wget 的「Connecting to …... 」）：^C 就回顯在那一行的結尾（中間的是遊戲的說明，不是程式的輸出）
    const L = app.termLog[id] || [], k = job.tail ? L.findLastIndex((l, i) => i >= L.length - 16 && l.t === job.tail) : -1;
    if (k >= 0) { L[k] = { ...L[k], t: job.tail + '^C' }; put(app, id, job.onAbort || []); }
    else put(app, id, [{ t: '^C' }, ...(job.onAbort || [])]);
    connEnd(app, id, job, { aborted: true, res: job.last, retx: job.sent });
    // 程式自己接住 SIGINT、正常結束的（abortExit，例如 dhcpcd 是 1）：不是被訊號殺掉的，bash 照樣做指令串後面的
    if (job.abortExit != null) setExit(app, id, job.abortExit);
    else setExit(app, id, 130, true);
    return true;
  }
  if (job.kind === 'tcpdump') {
    // 沒有 -w：tcpdump 先補一個換行（印到一半的那一行，ui 上就是回顯的 ^C 那一行）再印統計；-w 的話統計直接接在 ^C 後面
    tdClose(app, id, job);
    const st = tdStatLines(job), rest = tdBuffer(job, [], true, true).map((t) => ({ t, c: 'pre stdout' }));
    put(app, id, job.w != null ? [{ ...st[0], t: '^C' + st[0].t }, ...st.slice(1)] : [{ t: '^C' }, ...rest, ...st]);
    setExit(app, id, 0, false, true);
    return true;
  }
  put(app, id, [{ t: '^C' }, ...pingEnd(job)]);
  delete app.jobs[id];
  // ping 自己接住 SIGINT、印完統計正常結束（有收到回應是 0）：bash 看它不是被訊號殺掉的，指令串（迴圈也是）會繼續做下去
  setExit(app, id, pingExit(job), false, true);
  return true;
}
