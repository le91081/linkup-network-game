// OpenSSH 的進度列（progressmeter.c）：主機的 scp / sftp 與 NX-OS 的 copy scp:// 共用。沒有相依的模組（不會造成循環 import）
const two = (n) => String(n).padStart(2, '0');
const UNIT = ' KMGT';
/** OpenSSH 進度列的大小（progressmeter.c 的 format_size）：1523、  12KB、 667MB */
function meterSize(bytes) {
  let i = 0, b = Math.max(0, Math.round(bytes));
  for (; b >= 10000 && UNIT[i] !== 'T'; i++) b = Math.floor((b + 512) / 1024);
  return String(b).padStart(4) + UNIT[i] + (i ? 'B' : ' ');
}
/** 進度列的速率（format_rate）：  1.4MB、 45.2MB */
function meterRate(bps) {
  let i = 0, b = Math.max(0, Math.round(bps)) * 100;
  for (; b >= 100 * 1000 && UNIT[i] !== 'T'; i++) b = Math.floor((b + 512) / 1024);
  if (i === 0) { i++; b = Math.floor((b + 512) / 1024); }
  return String(Math.floor((b + 5) / 100)).padStart(3) + '.' + (Math.floor((b + 5) / 10) % 10) + UNIT[i] + 'B';
}
/**
 * scp / sftp 傳完一個檔案之後留在畫面上的那一行：檔名、100%、大小、平均速率、花了多久。
 * cols：終端機一行幾個字（量不出來就當 80）；stalled：傳到一半卡住（0%、- stalled -）
 */
export function meterLine(name, bytes, rate, secs, cols = 0, stalled = false) {
  const w = Math.max(37, Math.min(cols > 0 ? cols : 80, 200)) - 36;
  const t = Math.max(0, Math.round(secs)), hh = Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60), ss = t % 60;
  const eta = stalled ? '- stalled -' : hh ? `${hh}:${two(mm)}:${two(ss)}` : `  ${two(mm)}:${two(ss)}`;
  return `${name.length > w ? name.slice(0, w) : name.padEnd(w)} ${stalled ? '  0' : '100'}% ${meterSize(stalled ? 0 : bytes)} ${meterRate(stalled ? 0 : rate)}/s ${eta}`;
}
