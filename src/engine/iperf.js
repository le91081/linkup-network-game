// iperf3 3.16（Ubuntu 24.04）用戶端印出來的報表：每秒一行的區間、分隔線、sender / receiver 的總結、iperf Done.
// 格式照 iperf_locale.c 的 report_bw_* 與 units.c 的 unit_snprintf：傳輸量是位元組、1024 進位（'A'）；速率是位元、1000 進位（預設的 -f a）。
// 這裡只管文字；速率、重送次數由 sim/bandwidth.js 的 throughput 算，來回時間由 latency.js 的 rttSamples 算。

export const IPERF_PORT = 5201; // iperf.h 的 PORT
export const IPERF_MAX_TIME = 86400; // iperf.h 的 MAX_TIME：-t 最多一天
export const IPERF_SHOW = 300; // 模擬的畫面：超過這麼多秒，每秒的報表只印前後幾行
export const IPERF_SEP = '- - - - - - - - - - - - - - - - - - - - - - - - -';
export const IPERF_HEAD = '[ ID] Interval           Transfer     Bitrate';
export const IPERF_HEAD_RETR = IPERF_HEAD + '         Retr';
export const IPERF_HEAD_CWND = IPERF_HEAD_RETR + '  Cwnd';

/** units.c 的數字：小於 9.995 兩位小數、小於 99.95 一位、其餘整數；寬度 4（C 的 %4.2f / %4.1f / %4.0f） */
const num4 = (v) => (v < 9.995 ? v.toFixed(2) : v < 99.95 ? v.toFixed(1) : v.toFixed(0)).padStart(4);
/** unit_snprintf(…, 'A')：位元組，1024 進位（Byte、KByte、MByte、GByte、TByte），後面的 s 是格式字串加的 */
export function unitBytes(bytes) {
  const L = ['Byte', 'KByte', 'MByte', 'GByte', 'TByte'];
  let v = Math.max(0, bytes), k = 0;
  while (v >= 1024 && k < L.length - 1) { v /= 1024; k++; }
  return `${num4(v)} ${L[k]}s`;
}
/** unit_snprintf(…, 'a')：每秒的位元組先乘 8，1000 進位（bit、Kbit、Mbit、Gbit、Tbit） */
export function unitBits(bytesPerSec) {
  const L = ['bit', 'Kbit', 'Mbit', 'Gbit', 'Tbit'];
  let v = Math.max(0, bytesPerSec) * 8, k = 0;
  while (v >= 1000 && k < L.length - 1) { v /= 1000; k++; }
  return `${num4(v)} ${L[k]}s/sec`;
}
/**
 * 一行報表。kind：'bw'（report_bw_format）、'retr'（report_bw_retrans_format）、'cwnd'（report_bw_retrans_cwnd_format）。
 * o = { id（socket，預設 5）, from, to（秒）, bytes, retr, cwnd（位元組）, tag（sender / receiver，區間那幾行是空的） }
 */
export function iperfLine(kind, o) {
  const id = String(o.id ?? 5).padStart(3), span = o.to - o.from;
  const head = `[${id}] ${o.from.toFixed(2).padStart(6)}-${o.to.toFixed(2).padEnd(6)} sec  ${unitBytes(o.bytes)}  ${unitBits(span > 0 ? o.bytes / span : 0)}`;
  const tag = o.tag || '';
  if (kind === 'cwnd') return `${head}  ${String(o.retr || 0).padStart(3)}   ${unitBytes(o.cwnd || 0)}       ${tag}`;
  if (kind === 'retr') return `${head}  ${String(o.retr || 0).padStart(3)}             ${tag}`;
  return `${head}                  ${tag}`;
}

// 每一秒實際送出去的量不會剛好一樣：排程、ACK 的時機都會讓它上下差一點點（總量照算出來的速率）
const WAVE = [0.004, -0.002, 0.001, -0.003, 0.002, -0.001, 0.003, -0.004, 0.0, 0.0];

/**
 * 整份報表。o = { mbps（throughput 算的速率）, retr（整段測試的重送次數）, secs（-t）, rev（-R：對方送、這台收）, rttMs, mss }
 * 回傳 { lines: [{ t, c }]（c：'pre' | 'bad'）, bytes（送出去的位元組）, cwnd }
 * 這台是送的那一端：每秒一行帶 Retr 與 Cwnd（Linux 的 tcp_info 有這兩個）；-R 時這台是收的那一端，每秒那幾行只有傳輸量與速率。
 * 結尾的總結：送的那一端的時間是 -t 的秒數，收的那一端要等最後的資料收完，多一點點（來回時間加上結束測試的那幾個控制訊息）。
 */
export function iperfReport(o) {
  const secs = Math.max(1, Math.floor(o.secs || 10)), rate = (Math.max(0, o.mbps) * 1e6) / 8, mss = o.mss || 1448, rtt = Math.max(0.01, o.rttMs || 0.3);
  // 擁塞視窗（Linux CUBIC）：沒有遺失的時候長到頻寬 × 延遲的好幾倍，被送出緩衝區（tcp_wmem 的上限 4 MiB）擋住；
  // 這裡取「頻寬 × 延遲 × 1.2」與「大約 3 ms 的資料量」比較大的那一個；有重送的那一秒乘 0.7（CUBIC 遇到遺失把視窗縮成 0.7 倍）
  const bdp = rate * (rtt / 1000);
  const cw0 = Math.min(4 * 1024 * 1024, Math.max(10 * mss, bdp * 1.2, rate * 0.003));
  // 重送次數分到各秒：從後面幾秒開始放（前面還在慢啟動）
  const retrAt = Array(secs).fill(0);
  for (let k = 0; k < (o.retr || 0); k++) retrAt[(secs - 1 - (k * 3) % secs + secs) % secs]++;
  const lines = [], add = (t, c = 'pre') => lines.push({ t, c });
  add(o.rev ? IPERF_HEAD : IPERF_HEAD_CWND);
  let total = 0;
  const per = [];
  for (let k = 0; k < secs; k++) per.push(rate * (1 + WAVE[k % WAVE.length]));
  const scale = per.reduce((a, b) => a + b, 0) ? (rate * secs) / per.reduce((a, b) => a + b, 0) : 0;
  for (let k = 0; k < secs; k++) {
    const b = per[k] * scale;
    total += b;
    const cwnd = Math.round(cw0 * (retrAt[k] ? 0.7 : 1) * (k === 0 ? 0.85 : 1));
    // 很長的測試（-t 超過 IPERF_SHOW 秒）：每秒的那幾行只留前後各 5 行，中間用一行說明（畫面放不下幾萬行）
    if (secs > IPERF_SHOW && k >= 5 && k < secs - 5) { if (k === 5) add(`（中間 ${secs - 10} 秒的每秒報表省略：實際的 iperf3 每一秒都會印一行）`, 'dim'); continue; }
    if (o.rev) add(iperfLine('bw', { from: k, to: k + 1, bytes: b }));
    else add(iperfLine('cwnd', { from: k, to: k + 1, bytes: b, retr: retrAt[k], cwnd }), retrAt[k] ? 'bad' : 'pre');
  }
  // 收的那一端：結束時還在路上的資料（大約一個視窗）沒有收到；時間多了來回時間與結束測試的控制訊息（大約 40 ms）
  const extra = Math.round((0.04 + rtt / 1000) * 100) / 100, inflight = Math.min(total * 0.01, cw0);
  const sent = total, got = Math.max(0, total - inflight);
  add(IPERF_SEP);
  add(IPERF_HEAD_RETR);
  // -R：送的是對方，它的時間是它自己量的（比這台長一點）；這台收完的時間是 -t
  add(iperfLine('retr', { from: 0, to: o.rev ? secs + extra : secs, bytes: sent, retr: o.retr || 0, tag: 'sender' }), o.retr ? 'bad' : 'pre');
  add(iperfLine('bw', { from: 0, to: o.rev ? secs : secs + extra, bytes: got, tag: 'receiver' }));
  add('');
  add('iperf Done.');
  return { lines, bytes: sent, cwnd: cw0 };
}
