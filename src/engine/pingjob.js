// 持續的 ping（Linux 的 iputils）：一秒送一個，一直送到 Ctrl-C、送滿 -c 的次數，或 -w 的期限到了。
// 每一個封包都用當下的網路狀態真的走一次：拔線、改設定、備援切換的那幾秒掉了哪幾個封包，回頭看序號就知道。
// 這裡只管「送一個、算統計」；什麼時候該送下一個由呼叫的人照模擬時鐘決定（pingDue）。
import { lookupRoute, transact, unreachOf } from './sim.js';
import { transact6 } from './sim6.js';
import { fmtIp } from './ip.js';
import { fmtIp6 } from './ip6.js';
import { linuxMs, rttSamples } from './latency.js';

/** iputils 的 ping 收到 ICMPv6 錯誤時印的字（N 沒有路由、A 被擋掉、H 問不到位址、T Hop Limit 用完） */
export const PING6_ERR = {
  N: 'Destination unreachable: No route',
  A: 'Destination unreachable: Administratively prohibited',
  H: 'Destination unreachable: Address unreachable',
  T: 'Time exceeded: Hop limit',
};

/**
 * 開始一個 ping。spec：
 *   fam    4 或 6
 *   dst    目的位址（IPv4 是數字，IPv6 是 BigInt / parseIp6 的結果）
 *   name   畫面上的目的地（使用者打的名稱或位址）
 *   size   資料的大小（-s，預設 56）
 *   df     -M do
 *   count  -c（沒有給就一直送）
 *   every  -i（幾秒送一個，預設 1）
 *   limit  -w（幾秒之後不管送了幾個都結束）
 *   quiet  -q（只印最後的統計）
 *   ttl    -t（送出去的 TTL / Hop Limit；路上用完的話，那一站回 Time Exceeded）
 */
export function pingStart(state, devId, spec) {
  return { dev: devId, ...spec, size: spec.size ?? 56, every: Math.max(0.2, spec.every || 1), t0: state.clock || 0, sent: 0, got: 0, errs: 0, rtts: [], why: null };
}

/** 照模擬時鐘，現在還欠幾個封包沒送（開始的那一刻就送第一個） */
export function pingDue(state, job) {
  const el = (state.clock || 0) - job.t0;
  let n = Math.floor(el / job.every + 1e-9) + 1;
  if (job.count) n = Math.min(n, job.count);
  return Math.max(0, n - job.sent);
}

/** 該結束了嗎：送滿了，或期限到了 */
export const pingOver = (state, job) => (!!job.count && job.sent >= job.count) || (!!job.limit && (state.clock || 0) - job.t0 >= job.limit && job.sent > 0);

/**
 * 送一個封包。回傳 { res, lines, fatal }：
 * lines 是要印在終端機上的（{ t, c }）；fatal 是第一個封包就送不出去（ping 直接結束，不印統計）
 */
export function pingStep(state, job) {
  const d = state.devices[job.dev], lines = [], n = job.sent + 1;
  const put = (t, c) => { if (!job.quiet) lines.push({ t, c }); };
  const v6 = job.fam === 6;
  // IPv6：資料前面是 40 位元組的 IPv6 標頭與 8 位元組的 ICMPv6 標頭
  const res = v6 ? transact6(state, job.dev, job.dst, { seq: n, ...(job.size !== 56 || job.df ? { size: job.size + 48 } : {}), ...(job.df ? { df: true } : {}), ...(job.ttl ? { hl: job.ttl } : {}) }) : transact(state, job.dev, { proto: 'icmp', dst: job.dst, size: job.size + 28, ...(job.df ? { df: true } : {}), ...(job.ttl ? { ttl: job.ttl } : {}) });
  const addr = v6 ? fmtIp6(job.dst) : fmtIp(job.dst);
  let mine = null;
  if (!v6) { const out = lookupRoute(d, job.dst); mine = out && out.iface && out.iface.rt ? out.iface.rt.ip : null; }
  // 沒有路由可以送出去：第一個封包就這樣的話 ping 直接結束；跑到一半才這樣，每一個都印一行
  if (!v6 && mine == null && !res.ok && res.failDev === job.dev) {
    if (!job.sent) return { res, lines: [{ t: 'ping: connect: Network is unreachable', c: 'bad' }], fatal: true };
    job.sent = n; job.errs++;
    put('ping: sendmsg: Network is unreachable', 'bad');
    return { res, lines };
  }
  // IPv6 也一樣：這台電腦自己就沒有往那裡的路由（沒有預設閘道、沒有位址），封包根本沒送出去
  if (v6 && !res.ok && res.failDev === job.dev && res.failCode === 'N') {
    if (!job.sent) return { res, lines: [{ t: 'ping: connect: Network is unreachable', c: 'bad' }], fatal: true };
    job.sent = n; job.errs++;
    put('ping: sendmsg: Network is unreachable', 'bad');
    return { res, lines };
  }
  job.sent = n;
  if (res.ok) {
    const bytes = job.size + (v6 ? 62 : 42);
    let ms = rttSamples(state, res, ((n - 1) % 8) + 1, bytes).pop();
    if (!v6 && n === 1) ms += res.hops.filter((x) => x.wave).length * 0.5; // 第一個封包要先等 ARP 的回答，所以比較慢
    job.got++; job.rtts.push(ms);
    const from = v6 ? addr : job.name !== addr ? `${job.name} (${addr})` : addr;
    put(`${job.size + 8} bytes from ${from}: icmp_seq=${n} ttl=${v6 ? 64 - res.l3.length : res.rttl ?? 64 - res.l3.length} time=${linuxMs(ms)} ms`, 'ok');
  } else if (v6) {
    // 路上的路由器回了 ICMPv6 錯誤（來源是那台路由器）；同一個網段上問不到鄰居的話是自己的核心回報的（來源是自己的位址）
    const u = res.unr;
    // 比自己的 MTU（或記下來的路徑 MTU）大又不准分段：核心直接拒絕；路上的路由器回了 Packet Too Big：印出它說的 MTU（下一個封包來源就會自己切小）
    if (res.dfLocal) { job.errs++; put(`ping: local error: message too long, mtu: ${res.dfLocal}`, 'bad'); }
    else if (u && u.code === 'P') { job.errs++; put(`From ${fmtIp6(u.from)} icmp_seq=${n} Packet too big: mtu=${u.mtu}`, 'bad'); }
    else if (u) { job.errs++; put(`From ${fmtIp6(u.from)} icmp_seq=${n} ${PING6_ERR[u.code]}`, 'bad'); }
    else if (res.phase !== 'reply' && !res.silent && res.failDev === job.dev && res.failCode === 'H') { job.errs++; put(`From ${res.srcIp != null ? fmtIp6(res.srcIp) : addr} icmp_seq=${n} ${PING6_ERR.H}`, 'bad'); }
  } else {
    const unr = unreachOf(state, job.dev, res);
    if (res.dfLocal) { job.errs++; put(`ping: local error: message too long, mtu=${res.dfLocal}`, 'bad'); }
    else if (res.ptb) { job.errs++; put(`From ${fmtIp(res.ptb.from)} icmp_seq=${n} Frag needed and DF set (mtu = ${res.ptb.mtu})`, 'bad'); }
    // T：TTL 在路上用完（路由迴圈，或 -t 給的 TTL 不夠走到）：那一站回了 Time Exceeded
    else if (unr) { job.errs++; put(`From ${fmtIp(unr.from)} icmp_seq=${n} ${unr.code === 'T' ? 'Time to live exceeded' : unr.code === 'A' ? 'Packet filtered' : unr.code === 'N' ? 'Destination Net Unreachable' : 'Destination Host Unreachable'}`, 'bad'); }
    else if (res.phase !== 'reply' && !res.silent && res.failDev === job.dev && mine != null) { job.errs++; put(`From ${fmtIp(mine)} icmp_seq=${n} Destination Host Unreachable`, 'bad'); }
  }
  // 不通的原因（遊戲加的註解）：第一次不通、或原因換了才說一次，不會每一個封包都重複
  // -t 給的 TTL 不夠走到：不是路由迴圈，是自己叫它只走這幾站
  const why = res.ok ? null : job.ttl && res.ttlx ? `-t ${job.ttl}：封包的 ${v6 ? 'Hop Limit' : 'TTL'} 只有 ${job.ttl}，走到第 ${job.ttl} 站就用完了，${res.unr && res.unr.code === 'T' ? '那一站回了 Time Exceeded' : '但是沒有收到那一站的 Time Exceeded（有的路由器不回，或它的回答送不回來）'}（traceroute 就是這樣一站一站把路徑探出來的）` : res.reason || '';
  if (why && why !== job.why) put('  ↳ ' + why, 'hint');
  job.why = why;
  return { res, lines };
}

/** 結束時的統計（Ctrl-C 或送完了） */
export function pingEnd(job) {
  const { sent, got, errs, rtts } = job, lines = [{ t: '' }];
  lines.push({ t: `--- ${job.name} ping statistics ---` });
  const loss = sent ? Math.round((1 - got / sent) * 100) : 0;
  lines.push({ t: `${sent} packets transmitted, ${got} received, ${errs ? `+${errs} errors, ` : ''}${loss}% packet loss, time ${Math.round(Math.max(0, sent - 1) * job.every * 1001) + 2}ms`, c: got === sent ? '' : 'bad' });
  if (rtts.length) {
    const avg = rtts.reduce((a, b) => a + b, 0) / rtts.length;
    const mdev = Math.sqrt(rtts.reduce((a, b) => a + (b - avg) ** 2, 0) / rtts.length);
    lines.push({ t: `rtt min/avg/max/mdev = ${[Math.min(...rtts), avg, Math.max(...rtts), mdev].map((v) => v.toFixed(3)).join('/')} ms` });
  }
  return lines;
}
