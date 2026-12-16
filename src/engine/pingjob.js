// 持續的 ping（Linux 的 iputils）：一秒送一個，一直送到 Ctrl-C、送滿 -c 的次數，或 -w 的期限到了。
// 每一個封包都用當下的網路狀態真的走一次：拔線、改設定、備援切換的那幾秒掉了哪幾個封包，回頭看序號就知道。
// 這裡只管「送一個、算統計」；什麼時候該送下一個由呼叫的人照模擬時鐘決定（pingDue）。
import { NEIGH_FAIL, lookupRoute, transact, unreachOf } from './sim.js';
import { transact6 } from './sim6.js';
import { fmtIp } from './ip.js';
import { fmtIp6 } from './ip6.js';
import { linuxMs, rttSamples } from './latency.js';
import { deviceTime } from './ops.js';

/** iputils 的 ping 收到 ICMPv6 錯誤時印的字（N 沒有路由、A 被擋掉、H 問不到位址、T Hop Limit 用完） */
export const PING6_ERR = {
  N: 'Destination unreachable: No route',
  A: 'Destination unreachable: Administratively prohibited',
  H: 'Destination unreachable: Address unreachable',
  T: 'Time exceeded: Hop limit',
  // 以下是 ip6tables 的 REJECT 送的（iputils 20240117 ping/ping6_common.c 的 print_icmp）
  U: 'Destination unreachable: Port unreachable',
  PF: 'Destination unreachable: Source address failed ingress/egress policy',
  RR: 'Destination unreachable: Reject route to destination',
};
/** IPv4 的 Destination Unreachable（iputils 20240117 ping/ping.c 的 pr_icmph） */
export const PING_UNR = { N: 'Destination Net Unreachable', H: 'Destination Host Unreachable', PR: 'Destination Protocol Unreachable', U: 'Destination Port Unreachable', NP: 'Destination Net Prohibited', HP: 'Destination Host Prohibited', A: 'Packet filtered' };

/**
 * 開始一個 ping。spec：
 *   fam    4 或 6
 *   dst    目的位址（IPv4 是數字，IPv6 是 BigInt / parseIp6 的結果）
 *   name   畫面上的目的地（使用者打的名稱或位址）
 *   size   資料的大小（-s，預設 56）
 *   df     -M do
 *   count  -c（沒有給就一直送）
 *   every  -i（幾秒送一個，預設 1）
 *   limit  -w（幾秒之後不管送了幾個都結束；有 -w 的時候 -c 是「收到幾個回覆」，不夠就繼續送）
 *   linger -W（-c 送完了、一個回覆都還沒收到的時候再等幾秒，預設 10；0 是一直等）
 *   quiet  -q（只印最後的統計）
 *   ttl    -t（送出去的 TTL / Hop Limit；路上用完的話，那一站回 Time Exceeded）
 *   stamp  -D（回覆與 From … 的錯誤前面印 [秒.微秒]，是印出來那一刻這台電腦的時鐘）
 *   outstanding -O（送下一個之前，上一個還沒有回覆就印 no answer yet for icmp_seq=N；-q 也照印）
 */
export function pingStart(state, devId, spec) {
  // 識別碼：Ubuntu 的 ping 用 ICMP 的 datagram socket，核心配給它一個號碼（像埠號一樣，每一次不一樣）
  const icmpId = (Math.imul(((state.clock || 0) * 1000) | 0, 2654435761) ^ String(devId).length * 40503) & 0xffff || 1;
  return { dev: devId, icmpId, ...spec, size: spec.size ?? 56, every: Math.max(0.002, spec.every || 1), linger: spec.linger ?? 10, t0: state.clock || 0, sent: 0, got: 0, errs: 0, rtts: [], why: null, nq: null, pipe: -1, lingerAt: null, replied: {} };
}

export { NEIGH_FAIL };

/** -D 的時間戳記（iputils 的 print_timestamp）：at（模擬時鐘）那一刻這台電腦的時鐘，[秒.微秒] 後面一個空白 */
function stampOf(state, job, at) {
  const d = state.devices[job.dev];
  const ms = (d ? deviceTime(state, d).ms : 0) - ((state.clock || 0) - at) * 1000, sec = Math.floor(ms / 1000);
  return `[${sec}.${String(Math.min(999999, Math.floor((ms - sec * 1000) * 1000))).padStart(6, '0')}] `;
}
/** 印一行（-q 什麼都不印）：-D 的時候回覆與 From … 的錯誤前面加時間戳記（at 是印出來的那一刻，預設送出之後 1 ms） */
const putter = (state, job, lines, ts) => (t, c, at) => {
  if (job.quiet) return;
  lines.push({ t: (job.stamp && /^(?:From |\d+ bytes from )/.test(t) ? stampOf(state, job, at ?? ts + 0.001) : '') + t, c });
};

/** 第 n 個封包排定的送出時間（模擬時鐘；時間一次跳很多秒的時候，補送的那幾個不是現在送的） */
const sendAt = (job, n) => job.t0 + (n - 1) * job.every;

/**
 * 回覆或錯誤訊息到了（iputils 的 acknowledge）：pipe 是同時在路上的封包最多有幾個 —— 收到第 seq 個的時候已經送出 sent 個
 */
const ack = (job, seq, sent) => { job.pipe = Math.max(job.pipe, sent - seq + 1); };

/**
 * 排隊等鄰居的封包：核心問了三次都沒有回答，放棄的那一刻（at）每一個都回報一個 ICMP 錯誤（來源是自己的位址），ping 一起印出來。
 * 到了 upto 這個時間該回報的印出來；sent 是那時已經送出的封包數（放棄的那一刻剛好又送了一個的話也算在內）
 */
function nqFlush(job, upto, put, sent) {
  const q = job.nq;
  if (!q || q.at > upto + 1e-9) return;
  job.nq = null;
  for (const k of q.seqs) { job.errs++; ack(job, k, sent); put(q.line(k), 'bad', q.at); }
}

/** 時間往前走了、這段時間沒有封包要送：到期的排隊錯誤照樣印（ping -c 送完了，還在等最後那幾個的結果） */
export function pingFlush(state, job) {
  const lines = [];
  nqFlush(job, state.clock || 0, putter(state, job, lines, state.clock || 0), job.sent);
  return { lines };
}

/** 照模擬時鐘，現在還欠幾個封包沒送（開始的那一刻就送第一個） */
export function pingDue(state, job) {
  const el = (state.clock || 0) - job.t0;
  let n = Math.floor(el / job.every + 1e-9) + 1;
  if (job.count && !job.limit) n = Math.min(n, job.count);
  if (job.limit) n = Math.min(n, Math.ceil(job.limit / job.every - 1e-9)); // -w 5：期限那一刻就結束，第 5 秒不會再送一個 // 有 -w 的時候 -c 是要收到幾個回覆：不夠就繼續送，直到期限
  return Math.max(0, n - job.sent);
}

/**
 * 該結束了嗎（iputils 的 main_loop）：收到的回覆加上錯誤到了 -c 的個數（還在等鄰居的那幾個要等它們）、有 -w 的時候收到了錯誤
 * （deadline && nerrors：不等期限，馬上結束）、-w 的期限到了，或是 -c 送完了、等回覆的時間也過了（schedule_exit）
 */
export const pingOver = (state, job) => {
  const now = state.clock || 0;
  if (job.limit && job.errs > 0) return true;
  if (job.count && job.got + job.errs >= job.count) return true;
  if (job.limit && now - job.t0 >= job.limit && job.sent > 0) return true;
  return job.lingerAt != null && now >= job.lingerAt - 1e-9;
};

/** ping 的結束狀態（finish() 的回傳值）：一個回覆都沒有收到，或是有 -w 的時候收到的不到 -c 個，是 1 */
export const pingExit = (job) => (!job.got || (job.limit && job.count && job.got < job.count) ? 1 : 0);

/**
 * 送一個封包。回傳 { res, lines, fatal }：
 * lines 是要印在終端機上的（{ t, c }）；fatal 是第一個封包就送不出去（ping 直接結束，不印統計）
 */
export function pingStep(state, job) {
  const d = state.devices[job.dev], lines = [], n = job.sent + 1, ts = sendAt(job, n), gotBefore = job.got, tmax = job.rtts.length ? Math.max(...job.rtts) : 0;
  const put = putter(state, job, lines, ts);
  const v6 = job.fam === 6;
  // 上一輪等鄰居的封包在這個封包送出之前就放棄了：先印（剛好同一刻的話，這一個已經送出去了 —— pipe 多算一個）
  if (job.nq && job.nq.at <= ts + 1e-9) nqFlush(job, ts, put, Math.abs(job.nq.at - ts) < 1e-6 ? n : n - 1);
  // -O：送這一個之前，上一個還沒有收到回覆（錯誤訊息不算回覆）。iputils 在這裡沒有看 -q，所以 -q 也照印
  if (job.outstanding && n > 1 && !job.replied[n - 1]) lines.push({ t: `${job.stamp ? stampOf(state, job, ts) : ''}no answer yet for icmp_seq=${n - 1}` });
  // IPv6：資料前面是 40 位元組的 IPv6 標頭與 8 位元組的 ICMPv6 標頭
  // 一輪補送好幾個（-i 0.2、時間一次跳很多秒）：時鐘暫時撥回這一個該送的那一刻，擷取（Wireshark、tcpdump）裡的時間與封包裡的時間戳記才對
  const now = state.clock || 0, past = ts < now - 1e-9, keep = state.dyn.replay;
  if (past) { state.clock = ts; state.dyn.replay = {}; }
  let res;
  try {
    res = v6 ? transact6(state, job.dev, job.dst, { seq: n, ...(job.size !== 56 || job.df ? { size: job.size + 48 } : {}), ...(job.df ? { df: true } : {}), ...(job.ttl ? { hl: job.ttl } : {}) }) : transact(state, job.dev, { proto: 'icmp', dst: job.dst, size: job.size + 28, icmpId: job.icmpId, icmpSeq: n & 0xffff, ...(job.df ? { df: true } : {}), ...(job.pmtu && job.pmtu !== 'do' ? { pmtu: job.pmtu } : {}), ...(job.ttl ? { ttl: job.ttl } : {}) });
  } finally {
    if (past) { state.clock = now; if (keep) state.dyn.replay = keep; else delete state.dyn.replay; }
  }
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
  // 自己問不到鄰居：封包先排隊（核心每秒再問一次），問了三次都沒有回答才一起回報；放棄之後的下一個封包重新開始問
  let tell = null; // 排隊的說明（第一次排隊的時候說一次，接在不通的原因後面）
  const queue = (line, how) => {
    if (!job.nq) {
      job.nq = { at: ts + NEIGH_FAIL, seqs: [], line };
      if (!job.nqTold) { job.nqTold = true; tell = `  ↳ 核心還在問 ${how}（每秒問一次、問三次）：這段時間送出的封包先排隊，${NEIGH_FAIL} 秒後還是問不到才一起回報 —— 所以錯誤訊息是三個三個一起出來的`; }
    }
    job.nq.seqs.push(n);
  };
  if (res.ok) {
    const bytes = job.size + (v6 ? 62 : 42);
    let ms = rttSamples(state, res, ((n - 1) % 8) + 1, bytes).pop();
    if (!v6 && n === 1) ms += res.hops.filter((x) => x.wave).length * 0.5; // 第一個封包要先等 ARP 的回答，所以比較慢
    const from = v6 ? addr : !job.numeric && job.name !== addr ? `${job.name} (${addr})` : addr; // -n：只印位址
    // 還在問鄰居的時候對方出現了（剛接上線、剛設好位址）：排隊的封包這時才一起送出去，回覆的時間把排隊等的那幾秒算進去
    if (job.nq) {
      for (const k of job.nq.seqs) {
        const wait = (ts - sendAt(job, k)) * 1000 + ms;
        job.got++; job.rtts.push(wait); ack(job, k, n); job.replied[k] = true;
        put(`${job.size + 8} bytes from ${from}: icmp_seq=${k} ttl=${v6 ? 64 - res.l3.length : res.rttl ?? 64 - res.l3.length}${timed(job, wait)}`, 'ok', ts + ms / 1000);
      }
      job.nq = null;
    }
    job.got++; job.rtts.push(ms); ack(job, n, n); job.replied[n] = true;
    put(`${job.size + 8} bytes from ${from}: icmp_seq=${n} ttl=${v6 ? 64 - res.l3.length : res.rttl ?? 64 - res.l3.length}${timed(job, ms)}`, 'ok', ts + ms / 1000);
  } else if (v6) {
    // 路上的路由器回了 ICMPv6 錯誤（來源是那台路由器）；同一個網段上問不到鄰居的話是自己的核心回報的（來源是自己的位址）
    const u = res.unr;
    // 比自己的 MTU（或記下來的路徑 MTU）大又不准分段：核心直接拒絕；路上的路由器回了 Packet Too Big：印出它說的 MTU（下一個封包來源就會自己切小）
    if (res.dfLocal) { job.errs++; put(`ping: local error: message too long, mtu: ${res.dfLocal}`, 'bad'); }
    else if (u && u.code === 'P') { job.errs++; ack(job, n, n); put(`From ${fmtIp6(u.from)} icmp_seq=${n} Packet too big: mtu=${u.mtu}`, 'bad'); }
    else if (u) { job.errs++; ack(job, n, n); put(`From ${fmtIp6(u.from)} icmp_seq=${n} ${PING6_ERR[u.code]}`, 'bad'); }
    else if (res.phase !== 'reply' && !res.silent && res.failDev === job.dev && res.failCode === 'H') { const src = res.srcIp != null ? fmtIp6(res.srcIp) : addr; queue((k) => `From ${src} icmp_seq=${k} ${PING6_ERR.H}`, 'Neighbor Solicitation'); }
  } else {
    const unr = unreachOf(state, job.dev, res);
    if (res.dfLocal) { job.errs++; put(`ping: local error: message too long, mtu=${res.dfLocal}`, 'bad'); }
    else if (res.ptb) { job.errs++; ack(job, n, n); put(`From ${fmtIp(res.ptb.from)} icmp_seq=${n} Frag needed and DF set (mtu = ${res.ptb.mtu})`, 'bad'); }
    // T：TTL 在路上用完（路由迴圈，或 -t 給的 TTL 不夠走到）：那一站回了 Time Exceeded
    else if (unr) { job.errs++; ack(job, n, n); put(`From ${fmtIp(unr.from)} icmp_seq=${n} ${unr.code === 'T' ? 'Time to live exceeded' : PING_UNR[unr.code] || PING_UNR.H}`, 'bad'); }
    // 自己的 iptables OUTPUT 把它 DROP 掉：sendmsg() 拿到 EPERM，錯誤佇列裡什麼都沒有（ping4_receive_error_msg 回 -1），iputils 20240117 什麼都不印，只算送出了
    else if (res.eperm) { /* 不印 */ }
    else if (res.phase !== 'reply' && !res.silent && res.failDev === job.dev && mine != null) { const src = fmtIp(mine); queue((k) => `From ${src} icmp_seq=${k} Destination Host Unreachable`, 'ARP'); }
  }
  // 不通的原因（遊戲加的註解）：第一次不通、或原因換了才說一次，不會每一個封包都重複
  // -t 給的 TTL 不夠走到：不是路由迴圈，是自己叫它只走這幾站
  const why = res.ok ? null : job.ttl && res.ttlx ? `-t ${job.ttl}：封包的 ${v6 ? 'Hop Limit' : 'TTL'} 只有 ${job.ttl}，走到第 ${job.ttl} 站就用完了，${res.unr && res.unr.code === 'T' ? '那一站回了 Time Exceeded' : '但是沒有收到那一站的 Time Exceeded（有的路由器不回，或它的回答送不回來）'}（traceroute 就是這樣一站一站把路徑探出來的）` : res.reason || '';
  if (why && why !== job.why) put('  ↳ ' + why, 'hint');
  job.why = why;
  if (tell) put(tell, 'hint');
  if (job.count && !job.limit && n === job.count) {
    job.lingerAt = ts + (gotBefore ? Math.max((2 * tmax) / 1000, job.every) : job.linger > 0 ? job.linger : Infinity);
    if (!gotBefore && job.got + job.errs < job.count && !job.nq) put(job.linger > 0
      ? `  ↳ -c ${job.count} 都送出去了，一個回覆都還沒收到：ping 再等 ${+job.linger.toFixed(3)} 秒（-W 可以改）才印統計 —— 真的 ping 也是這樣`
      : '  ↳ -W 0：一個回覆都還沒收到的時候不設等待的期限，ping 會一直等下去（按 Ctrl+C 結束）', 'hint');
  }
  return { res, lines };
}

/**
 * 回覆的時間：資料至少要放得下一個 struct timeval（16 個位元組）才量得出來（iputils 的 timing）——
 * ping -s 8 的回覆只有「16 bytes from …: icmp_seq=1 ttl=64」，最後也沒有 rtt 那一行
 */
const timed = (job, ms) => (job.size >= 16 ? ` time=${linuxMs(ms)} ms` : '');

/** 結束時的統計（Ctrl-C 或送完了） */
export function pingEnd(job) {
  const { sent, got, errs, rtts } = job, lines = [{ t: '' }];
  lines.push({ t: `--- ${job.name} ping statistics ---` });
  // packet loss 是 printf 的 %g（六位有效數字）：三個掉一個是 33.3333%
  const loss = sent ? Number((((sent - got) * 100) / sent).toPrecision(6)) : 0;
  lines.push({ t: `${sent} packets transmitted, ${got} received, ${errs ? `+${errs} errors, ` : ''}${loss}% packet loss, time ${Math.round(Math.max(0, sent - 1) * job.every * 1001) + 2}ms`, c: got === sent ? '' : 'bad' });
  // 第二行：rtt（有收到回覆才有）、pipe（同時在路上的封包超過一個才印），兩個都沒有就是一行空白
  const more = [];
  if (rtts.length && job.size >= 16) {
    const avg = rtts.reduce((a, b) => a + b, 0) / rtts.length;
    const mdev = Math.sqrt(rtts.reduce((a, b) => a + (b - avg) ** 2, 0) / rtts.length);
    more.push(`rtt min/avg/max/mdev = ${[Math.min(...rtts), avg, Math.max(...rtts), mdev].map((v) => v.toFixed(3)).join('/')} ms`);
  }
  if (job.pipe > 1) more.push(`pipe ${job.pipe}`);
  lines.push({ t: more.join(', ') });
  return lines;
}
