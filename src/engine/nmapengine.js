// nmap 的掃描引擎（scan_engine.cc 的 ultra_scan、timing.cc）在虛擬時間上的模擬：
//   壅塞視窗：每台主機與整組各一個，一開始 10、ssthresh 75；收到回應就加（慢啟動 / 壅塞避免，乘上「該收到 / 收到」的比例，最多 50 倍）；
//     重送的探測有了回應（表示前一個掉了）或計時用的 ping 沒有回應：主機的視窗回到 1、ssthresh 變成在途數 ÷ 1.5（-T4 ÷ 4/3、-T5 ÷ 5/4）
//   逾時：第一個樣本 srtt = 往返時間、rttvar = max(5 ms, min(srtt, 2 s))；之後 srtt += Δ/8、rttvar += (|Δ|-rttvar)/4；
//     timeout = srtt + 4·rttvar，夾在 --min-rtt-timeout（100 ms）與 --max-rtt-timeout（10 s）之間；還沒有樣本是 --initial-rtt-timeout（1 s）
//   重送：可以送到第 max(1, 有回應的最高重送次數 + 1) 次（不超過 --max-retries）；一台主機第一次需要第 k 次重送的時候，整台停 1 秒（速率限制的偵測）
//   送出延遲：掉的太多（> 10 個而且超過回應的 30%，-T4 40%）或有回應的重送次數超過 3（-T4 4）：5 ms（UDP 50 ms）起跳、每次加倍，最多 --max-scan-delay
//   計時用的 ping：連接埠掃描中，這台主機超過 1.25 秒沒有回應、又送了 10 個探測：把之前有回應的那一個探測再送一次（ARP、ICMP 的不算）
// 每一個探測呼叫一次 U.send（真的送封包，模擬時鐘撥到那一刻）。這是一個 generator：yield 的是「要等到的時間（秒，模擬時鐘）」，
// 呼叫的人等模擬時鐘走到那一刻再繼續（ui/term-nmap.js），所以 tcpdump 看得到照時間一個一個送出去的探測與重送。

const PING_TIME = 1.25, ARP_PING_TIME = 0.25, RLD_TIME = 1.0, PRIME_32K = 32261;

/** 這一次執行的來源埠基數（scan_engine.h 的 increment_base_port：每一個掃描階段加 256；探測的來源埠是基數 + 第幾次重送） */
export function basePorts() {
  let b = 33000 + Math.floor(Math.random() * PRIME_32K);
  return () => { b = 33000 + ((b - 33000 + 256) % PRIME_32K); return b; };
}

/** timeout_info（微秒；-1 是還沒有樣本） */
export const newTo = (initialMs) => ({ srtt: -1, rttvar: -1, timeout: initialMs * 1000 });

/** timing.cc 的 adjust_timeouts2：用一個往返時間的樣本更新 srtt / rttvar / timeout */
export function adjustTo(to, deltaUs, P) {
  const d = Math.max(1, Math.round(deltaUs));
  if (to.srtt === -1 && to.rttvar === -1) {
    to.srtt = d;
    to.rttvar = Math.max(5000, Math.min(to.srtt, 2000000));
    to.timeout = to.srtt + to.rttvar * 4;
  } else {
    const rd = d - to.srtt;
    if (rd > 1500000 && rd > 3 * to.srtt + 2 * to.rttvar) return; // 怪異的樣本（timing.cc 不採用）
    to.srtt += rd >> 3;
    to.rttvar += (Math.abs(rd) - to.rttvar) >> 2;
    to.timeout = to.srtt + to.rttvar * 4;
  }
  if (to.rttvar > 2300000) to.rttvar = 2000000;
  to.timeout = Math.max(P.minRtt * 1000, Math.min(P.maxRtt * 1000, to.timeout));
  if (P.scanDelay) to.timeout = Math.max(to.timeout, P.scanDelay * 1000);
}

/** scan_performance_vars（timing.cc） */
function perfOf(P) {
  const low = P.minPar || 1, max = Math.max(low, P.maxPar || 300);
  return { low, max, init: Math.max(low, Math.min(max, 10)), ssthresh: 75, caIncr: P.level < 4 ? 1 : 2, div: P.level <= 3 ? 1.5 : P.level <= 4 ? 4 / 3 : 5 / 4 };
}
function ack(x, perf, scale) {
  x.recv++;
  const cc = Math.min(x.exp / x.recv, 50);
  if (x.cwnd < x.ssthresh) { x.cwnd += cc * scale; if (x.cwnd > x.ssthresh) x.cwnd = x.ssthresh; } else x.cwnd += (perf.caIncr / x.cwnd) * cc * scale;
  if (x.cwnd > perf.max) x.cwnd = perf.max;
}

/**
 * 跑一個掃描階段。U = {
 *   hosts: [{ key, ip, to, pingprobe }]（to、pingprobe 在各階段之間沿用）, probes(h) → 要送的探測（照順序）,
 *   kind: 'arp' | 'ping' | 'tcp' | 'udp' | 'connect'（ping 階段是 arp / ping）, P（時間的參數，毫秒）, start（秒）, cost（每送一個花的秒數）,
 *   send(h, pr, tryno, t, ping) → 回應 | null（回應 = { rtt（秒）, ... }）,
 *   reply(h, pr, resp, t, tryno) → 'up' | 'down' | 'final' | 'unknown'（當作沒收到：路由器回的 unreachable）| undefined；
 *     後面加 -nt 是不拿來計時（time exceeded 的 'down-nt'、connect() 直接失敗的 'final-nt'）,
 *   pingOk(pr, resp) → 這個回應可以當計時用的 ping 嗎, pingScore(pr, resp) → 分數, finish(h, pending)（主機結束：還沒有結果的探測）,
 *   rcvd(h, pr, resp, t)（收到一個回應的時候，--packet-trace 用）, log(t, text)（-v 的「Increasing send delay…」）, verbose, ipStr(h), gto（整組的 timeout_info，ping 一批一批地沿用）,
 *   clock（--host-timeout 的主機時鐘：start(h, t)、stop(h, t)、timedOut(h, t)、deadline(h) → 會逾時的時刻；主機探索不算時間）
 * }。跑的時候 U.frac() 是完成的比例（ScanProgressMeter 用）。回傳 { end }
 */
export function* ultraScan(U) {
  const P = U.P, perf = perfOf(P), ping = U.kind === 'arp' || U.kind === 'ping';
  const gto = U.gto || newTo(U.initialMs || P.initialRtt);
  const g = { cwnd: perf.init, ssthresh: perf.ssthresh, exp: 0, recv: 0, lastDrop: -Infinity, active: 0, sinceWait: 0, lastSend: -Infinity, sent: 0, noEarlier: U.start, noLater: U.start };
  const tcp = U.kind === 'tcp' || U.kind === 'connect', udp = U.kind === 'udp';
  const maxDelay = tcp ? P.maxTcpDelay : udp ? P.maxUdpDelay : P.maxSctpDelay;
  const pingTime = U.kind === 'arp' ? ARP_PING_TIME : PING_TIME;
  let t = U.start;
  const H = U.hosts.map((h) => {
    const list = U.probes(h);
    return { h, list, next: 0, out: [], active: 0, cwnd: perf.init, ssthresh: perf.ssthresh, exp: 0, recv: 0, lastDrop: -Infinity, maxSucc: 0, maxTrySent: 0,
      rld: null, delay: P.scanDelay || 0, lastSent: -Infinity, lastRcvd: t, lastPing: t, sentAtPing: 0, sent: 0, good: 0, bad: 0, lastBoost: t, done: false, t0: t,
      decided: new Set(), numProbes: list.length, finished: 0, probesSent: 0, bench: [], benchTryno: 0, retry: [] };
  });
  // UltraScanInfo::getCompletionFraction：結束的主機算 1；其他的 (完成的埠 ×(可送次數 − 1) + 送出的探測) ÷ (可送次數 × 探測數)，最多 0.9999
  U.frac = () => {
    let sum = 0;
    for (const hs of H) {
      if (hs.done) { sum += 1; continue; }
      const maxtries = allowed(hs) + 1;
      sum += Math.min(0.9999, (hs.finished * (maxtries - 1) + hs.probesSent) / (maxtries * Math.max(1, hs.numProbes)));
    }
    return H.length ? sum / H.length : 1;
  };
  // 這台主機的探測逾時（probeTimeout）：自己有樣本用自己的，否則整組有樣本用整組的，否則一開始的
  const toOf = (hs) => (hs.h.to.srtt !== -1 ? hs.h.to.timeout : gto.srtt !== -1 ? gto.timeout : hs.h.to.timeout) / 1e6;
  const allowed = (hs) => Math.min(Math.max(1, hs.maxSucc + 1), P.maxRetries);
  const boost = (hs, why) => {
    const old = hs.delay;
    hs.delay = hs.delay === 0 ? (udp ? 50 : 5) : Math.min(hs.delay * 2, Math.max(hs.delay, 1000));
    hs.delay = Math.min(hs.delay, maxDelay);
    hs.lastBoost = t;
    const bad = hs.bad, good = hs.good;
    hs.good = 0; hs.bad = 0;
    if (U.verbose && hs.delay !== old) U.log(t, why === 'tryno' ? `Increasing send delay for ${U.ipStr(hs.h)} from ${old} to ${hs.delay} due to max_successful_tryno increase to ${hs.maxSucc}` : `Increasing send delay for ${U.ipStr(hs.h)} from ${old} to ${hs.delay} due to ${bad} out of ${bad + good} dropped probes since last increase.`, why !== 'tryno');
  };
  // ultrascan_adjust_timing
  const adjust = (hs, o, rcvd) => {
    g.exp++; hs.exp++;
    const drop = (!o.ping && o.tryno > 0 && rcvd) || (o.ping && !rcvd);
    if (drop) {
      if (o.sent > hs.lastDrop) { hs.cwnd = perf.low; hs.ssthresh = Math.max(Math.trunc(hs.active / perf.div), 2); hs.lastDrop = t; }
      if (o.sent > g.lastDrop) { g.cwnd = Math.max(perf.low, g.cwnd / 2); g.ssthresh = Math.max(Math.trunc(g.active / perf.div), 2); g.lastDrop = t; }
    }
    if (rcvd) { const m = o.ping ? 3 : 1; ack(g, perf, m); ack(hs, perf, m); }
    if (drop && o.sent > hs.lastBoost) hs.bad++;
    else if (rcvd) hs.good++;
    const thr = P.level >= 4 ? 0.4 : 0.3;
    if (hs.bad > 10 && hs.bad / (hs.bad + hs.good) > thr) boost(hs, 'drops');
  };
  const finishHost = (hs) => {
    if (hs.done) return;
    hs.done = true;
    for (const o of hs.out) if (!o.timedout && !o.got) { hs.active--; g.active--; }
    const pending = hs.list.filter((pr) => !hs.decided.has(pr));
    hs.out = [];
    hs.t1 = t;
    // removeCompletedHosts：時鐘在走的話停下來（主機的結束時間）
    if (U.clock) U.clock.stop(hs.h, t);
    U.finish(hs.h, pending, t);
  };
  const sendProbe = (hs, pr, tryno, isPing = false) => {
    const resp = U.send(hs.h, pr, tryno, t, isPing);
    const o = { pr, tryno, sent: t, resp, respAt: resp ? t + Math.max(1e-6, resp.rtt) : Infinity, timedout: false, retx: false, got: false, ping: isPing };
    hs.out.push(o);
    hs.active++; g.active++;
    hs.lastSent = t; g.lastSend = t;
    hs.sent++; g.sent++; g.sinceWait++;
    if (!isPing) hs.probesSent++;
    if (P.maxRate) g.noEarlier += 1 / P.maxRate; // 可以落在過去（追上進度）
    if (P.minRate) { if (g.noLater > t) g.noLater = t; g.noLater += 1 / P.minRate; }
    t += U.cost;
    return o;
  };
  // HostScanStats 的 freshPortsLeft、num_probes_waiting_retransmit（逾時了、還沒重送的）、completed
  const fresh = (hs) => hs.next < hs.list.length;
  const waiting = (hs) => hs.out.some((o) => o.timedout && !o.retx && !o.ping);
  const completed = (hs) => hs.active === 0 && !waiting(hs) && !hs.bench.length && !hs.retry.length && !fresh(hs);
  // allowedTryno 的 mayincrease：沒有在途的、沒有新的埠、每一個還在等的都已經送到上限了 —— 重送次數不可能再增加
  const mayInc = (hs, a, cap) => !cap && !(hs.active === 0 && !fresh(hs) && !hs.out.some((o) => !o.retx && !o.ping && o.tryno < a));
  // HostScanStats::sendOK（等速率限制的 1 秒過了就可以送，不管視窗）
  const hostOk = (hs) => {
    if (hs.done || completed(hs)) return false;
    if (P.minRate && g.noLater <= t + 1e-12) return true;
    if (hs.rld != null) return t >= hs.rld;
    if (hs.delay && t - hs.lastSent < hs.delay / 1000 - 1e-12) return false;
    return hs.cwnd >= hs.active + 0.5 && (fresh(hs) || waiting(hs) || hs.retry.length > 0);
  };
  // GroupScanStats::sendOK：一輪最多送 50 個就要等回應；只剩一台主機的時候只看那台主機的視窗
  const groupOk = () => {
    if (P.maxRate && g.noEarlier > t + 1e-12) return false;
    if (P.minRate && g.noLater <= t + 1e-12) return true;
    if (g.sinceWait >= 50) return false;
    if (H.filter((hs) => !hs.done).length < 2) return true;
    return g.cwnd >= g.active + 0.5;
  };

  let laps = 0;
  for (;;) {
    // 1) 到了的回應（照到達的時間）
    const arrivals = [];
    for (const hs of H) if (!hs.done) for (const o of hs.out) if (!o.got && o.respAt <= t + 1e-12) arrivals.push([hs, o]);
    arrivals.sort((a, b) => a[1].respAt - b[1].respAt);
    for (const [hs, o] of arrivals) {
      if (hs.done || o.got) continue;
      const tt = t;
      // connect() 的探測逾時了就關掉 socket（之後的結果收不到）
      if (o.timedout && o.pr.connect) { o.got = true; hs.out = hs.out.filter((x) => x !== o); continue; }
      t = Math.max(o.respAt, hs.t0);
      // 收到的封包（--packet-trace 的 RCVD、connect() 的 CONN）：不管有沒有用到
      if (U.rcvd) U.rcvd(hs.h, o.pr, o.resp, t);
      const r0 = o.ping || hs.decided.has(o.pr) ? undefined : U.reply(hs.h, o.pr, o.resp, t, o.tryno);
      const nt = typeof r0 === 'string' && r0.endsWith('-nt'), r = nt ? r0.slice(0, -3) : r0;
      // 只是提示的 ICMP 錯誤（get_ping_pcap_result 的 HOST_UNKNOWN、連接埠掃描的 PORT_UNKNOWN）：什麼都不做，探測照樣等到逾時
      if (r === 'unknown') { o.resp = null; o.respAt = Infinity; t = tt; continue; }
      o.got = true;
      if (!o.timedout) { hs.active--; g.active--; }
      if (!nt) {
        adjustTo(hs.h.to, (o.respAt - o.sent) * 1e6, P);
        adjustTo(gto, (o.respAt - o.sent) * 1e6, P);
        adjust(hs, o, true);
        hs.lastRcvd = t;
      }
      if (o.tryno > hs.maxSucc && !o.ping && !nt) {
        hs.maxSucc = o.tryno;
        if (hs.maxSucc > (P.level >= 4 ? 4 : 3)) boost(hs, 'tryno');
      }
      // 計時用的 ping：分數較高的回應換上去
      if (U.pingOk && U.pingOk(o.pr, o.resp)) {
        const sc = U.pingScore(o.pr, o.resp);
        if (!hs.h.pingprobe || sc > hs.h.pingprobe.score) { hs.h.pingprobe = { pr: o.pr, score: sc }; if (U.pingChanged) U.pingChanged(hs.h, o.pr); }
      }
      if (o.ping) { hs.out = hs.out.filter((x) => x !== o); t = tt; continue; }
      if (r === 'final' || r === 'up' || r === 'down') { if (!hs.decided.has(o.pr)) hs.finished++; hs.decided.add(o.pr); }
      // 同一個埠的其他探測不必再等
      hs.out = hs.out.filter((x) => { if (x === o) return false; if (x.pr === o.pr && hs.decided.has(o.pr)) { if (!x.timedout && !x.got) { hs.active--; g.active--; } return false; } return true; });
      if (hs.decided.has(o.pr)) { hs.bench = hs.bench.filter((pr) => pr !== o.pr); hs.retry = hs.retry.filter((x) => x.pr !== o.pr); }
      if (ping && (r === 'up' || r === 'down')) { hs.result = r; finishHost(hs); }
      t = tt;
    }
    // 2) processData：先看板凳（重送次數的上限變大了就回到重送堆疊；不會再變大就當作沒有回應），再看每一個探測：
    //    剛逾時的標起來；送到上限的，次數不可能再增加就放棄（埠的狀態是預設的），否則等過了 probeExpireTime（逾時 ×10，最多 10 秒；connect() 是逾時）放上板凳
    for (const hs of H) {
      if (hs.done) continue;
      const a = allowed(hs), cap = Math.max(1, hs.maxSucc + 1) > P.maxRetries, mi = mayInc(hs, a, cap), to = toOf(hs);
      if (hs.bench.length) {
        if (a === hs.benchTryno && !mi) { hs.bench = []; hs.benchTryno = 0; }
        else if (a > hs.benchTryno) { for (const pr of hs.bench) hs.retry.push({ pr, tries: hs.benchTryno }); hs.bench = []; hs.benchTryno = 0; }
      }
      const keep = [];
      for (const o of hs.out) {
        const exp = o.pr.connect ? to : Math.min(10, to * 10);
        if (!o.timedout && t >= o.sent + to - 1e-12) { o.timedout = true; hs.active--; g.active--; adjust(hs, o, false); keep.push(o); continue; }
        if (!o.ping && o.timedout && !o.retx) {
          if (!mi && o.tryno >= a) {
            if (cap && !hs.capWarned) { hs.capWarned = true; U.log(t, `Warning: ${U.ipStr(hs.h)} giving up on port because retransmission cap hit (${o.tryno}).`, true); }
            continue;
          }
          if (o.tryno >= a && t - o.sent > exp) { hs.bench.push(o.pr); hs.benchTryno = o.tryno; continue; }
        }
        if ((o.ping || (o.timedout && o.retx)) && t - o.sent > exp) continue;
        keep.push(o);
      }
      hs.out = keep;
      // 主機逾時（--host-timeout）
      if (!ping && U.clock && U.clock.timedOut(hs.h, t)) finishHost(hs);
    }
    // 3) 結束了的主機
    for (const hs of H) if (!hs.done && completed(hs)) finishHost(hs);
    // keyWasPressed：ultra_scan 每一圈的最後（等過回應、processData 之後）；第一圈還沒等過
    if (U.key && laps > 0) U.key(t);
    laps++;
    if (H.every((hs) => hs.done)) break;
    // 4) 送（ultra_scan 的順序）：計時用的 ping、逾時的重送、重送堆疊、新的探測；每一種都是每台主機輪流一個，整組最多 50 個就要等回應
    g.sinceWait = 0;
    if (!ping) {
      for (const hs of H) {
        const pp = hs.h.pingprobe;
        if (hs.done || !pp || hs.rld != null || hs.sent < hs.sentAtPing + 10 || t - hs.lastRcvd <= pingTime || t - hs.lastPing <= pingTime || !groupOk() || !hostOk(hs)) continue;
        sendProbe(hs, pp.pr, 0, true);
        hs.lastPing = t;
        hs.sentAtPing = hs.sent;
      }
    }
    // doAnyOutstandingRetransmits：最新的、逾時了、還可以再送的那一個；一台主機第一次要送第 k 次的時候先停 1 秒（速率限制的偵測）
    for (let any = true; any && groupOk();) {
      any = false;
      for (const hs of H) {
        if (!groupOk()) break;
        if (hs.done || !(hs.active || waiting(hs)) || !hostOk(hs)) continue;
        const a = allowed(hs);
        let o = null;
        for (let i = hs.out.length - 1; i >= 0; i--) { const x = hs.out[i]; if (!x.retx && !x.ping && x.timedout && a > x.tryno) { o = x; break; } }
        if (!o) continue;
        if (o.tryno + 1 > hs.maxTrySent && (hs.numProbes > 1 || U.kind === 'arp')) { hs.maxTrySent = o.tryno + 1; hs.rld = t + RLD_TIME; continue; }
        hs.rld = null;
        o.retx = true;
        sendProbe(hs, o.pr, o.tryno + 1);
        any = true;
      }
    }
    // doAnyRetryStackRetransmits：從板凳回來的
    for (let any = true; any && groupOk();) {
      any = false;
      for (const hs of H) {
        if (!groupOk()) break;
        if (!hs.retry.length || !hostOk(hs)) continue;
        const x = hs.retry.pop();
        sendProbe(hs, x.pr, x.tries + 1);
        any = true;
      }
    }
    // doAnyNewProbes
    for (let any = true; any && groupOk();) {
      any = false;
      for (const hs of H) {
        if (!groupOk()) break;
        if (!fresh(hs) || !hostOk(hs)) continue;
        // ultrascan_host_timeout_init：第一個新的探測送出去的時候開始計時（主機探索不算）
        if (!ping && U.clock) U.clock.start(hs.h, t);
        sendProbe(hs, hs.list[hs.next++], 0);
        any = true;
      }
    }
    // printAnyStats（-d3）：每一圈送完新的探測、等回應之前。incompleteHosts 照位址排（HssPredicate）
    if (U.anyStats) {
      const inc = H.filter((hs) => !hs.done);
      U.anyStats(t, {
        incomplete: inc.length, initial: H.length, active: g.active, cwnd: g.cwnd, ssthresh: g.ssthresh, to: gto,
        hosts: inc.slice().sort((a, b) => (a.h.ip >>> 0) - (b.h.ip >>> 0)).map((hs) => ({
          h: hs.h, active: hs.active, fresh: hs.list.length - hs.next, retry: hs.retry.length, out: hs.out.length,
          waiting: hs.out.filter((o) => o.timedout && !o.retx && !o.ping).length, bench: hs.bench.length,
          cwnd: hs.cwnd, ssthresh: hs.ssthresh, delay: hs.delay, timeout: Math.round(toOf(hs) * 1e6), srtt: hs.h.to.srtt, rttvar: hs.h.to.rttvar,
        })),
      });
    }
    // 5) 下一件事的時間
    let tn = Infinity;
    for (const hs of H) {
      if (hs.done) continue;
      const to = toOf(hs);
      for (const o of hs.out) {
        if (!o.got && o.respAt < tn) tn = o.respAt;
        if (!o.timedout && !o.got) tn = Math.min(tn, o.sent + to);
        else tn = Math.min(tn, o.sent + (o.pr.connect ? to : Math.min(10, to * 10)) + 0.000001);
      }
      if (hs.rld != null) tn = Math.min(tn, Math.max(hs.rld, t));
      if (hs.delay && (fresh(hs) || waiting(hs) || hs.retry.length)) tn = Math.min(tn, hs.lastSent + hs.delay / 1000);
      if (P.maxRate && g.noEarlier > t) tn = Math.min(tn, g.noEarlier);
      if (P.minRate) tn = Math.min(tn, Math.max(g.noLater, t + 0.00002));
      if (!ping && hs.h.pingprobe) tn = Math.min(tn, Math.max(hs.lastRcvd, hs.lastPing) + pingTime + 0.001);
      if (U.clock && !ping) tn = Math.min(tn, U.clock.deadline(hs.h));
    }
    if (!isFinite(tn)) tn = t + 0.01;
    // 一輪送滿 50 個：先收一下回應（pcap 的等待）再接著送
    if (tn <= t) tn = t + 0.00002;
    t = tn;
    yield t;
  }
  return { end: t };
}
