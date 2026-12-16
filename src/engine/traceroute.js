// traceroute：一站一站把路徑探出來。每一站送幾個 TTL（IPv6 是 Hop Limit）一樣的探測封包：
// 路上的路由器把 TTL 減到 0 就丟掉，回 ICMP Time Exceeded —— 它的來源位址就是那一站；
// 到了目的地，UDP 探測打到沒有人在聽的埠，目的地回 Port Unreachable，traceroute 就知道到了。
// 每一個探測封包都真的走一次：路上的 ACL、防火牆政策、NAT 照樣算，擷取得到；回程的錯誤訊息被擋掉，那一站就是 * * *。
import { lookupRoute, transact } from './sim.js';
import { transact6 } from './sim6.js';
import { fmtIp } from './ip.js';
import { fmtIp6 } from './ip6.js';
import { ispRows, rttSamples } from './latency.js';

/** UDP 探測的第一個目的埠（Linux、IOS、FortiOS 都從這裡開始，每送一個加 1） */
export const TRACE_PORT = 33434;
/**
 * 路由器回了 Destination Unreachable 的那一站：N 沒有路由、H 問不到主機、A 被 ACL 擋掉（畫面上的記號各家不同：Linux 是 !N !H !X，IOS 是 !N !H !A）；
 * 主機的 iptables REJECT 還有 NP / HP（net / host prohibited）、PR（protocol unreachable）、IPv6 的 PF（policy fail）與 RR（reject route）
 */
export const TRACE_STOP = ['N', 'H', 'A', 'NP', 'HP', 'PR', 'PF', 'RR'];
/** 被擋掉的那幾種（administratively prohibited）：只放行 ICMP 的防火牆、ACL */
export const ADMIN_UNR = ['A', 'NP', 'HP', 'PF', 'RR'];
/** 回的是哪一種 Destination Unreachable（畫面上的說明）；who：那一站 / 它 */
export function unrWhy(code, v6, who = '那一站') {
  const v = v6 ? 'ICMPv6 ' : '';
  switch (code) {
    case 'N': return `${who}沒有通往目的地的路由（${v6 ? 'ICMPv6 no route to destination' : 'network unreachable'}）`;
    case 'H': return v6 ? `${who}在自己的網段上問不到這個位址（ICMPv6 address unreachable）` : `${who}找不到目的主機（host unreachable）`;
    case 'A': return `被${who}的 ACL 或防火牆擋掉（${v}administratively prohibited）`;
    case 'NP': return `被${who}的防火牆擋掉（network administratively prohibited：iptables 的 REJECT --reject-with icmp-net-prohibited）`;
    case 'HP': return `被${who}的防火牆擋掉（host administratively prohibited：iptables 的 REJECT --reject-with icmp-host-prohibited）`;
    case 'PR': return `${who}的防火牆回了 protocol unreachable（iptables 的 REJECT --reject-with icmp-proto-unreachable）`;
    case 'PF': return `被${who}的防火牆擋掉（ICMPv6 source address failed ingress/egress policy：ip6tables 的 REJECT --reject-with icmp6-policy-fail）`;
    case 'RR': return `被${who}的防火牆擋掉（ICMPv6 reject route to destination：ip6tables 的 REJECT --reject-with icmp6-reject-route）`;
  }
  return `${who}回了 Destination Unreachable`;
}

/**
 * o：{ dst（IPv4 是數字、IPv6 是 BigInt）, v6, method: 'udp'（預設）| 'icmp' | 'tcp', port, max（預設 30 站）, first（從第幾站開始，預設 1）,
 *      probes（每一站幾個，預設 3）, bytes（探測封包的大小，含 IP 標頭）, src（來源位址）, vrf,
 *      spaced（同一站的探測封包之間隔了夠久，不會撞到對方 ICMP unreachable 的速率限制：mtr 一秒才送一輪） }
 * 回傳 { rows, reached, stuck, looped, log, hops, res }：
 *   rows[n] = { ttl, dev: 探測封包停在哪一台, isp: 業者骨幹裡的那幾站, noIp: 那一站收封包的介面沒有位址, why: 三個都沒有回答的原因,
 *               probes: [{ from: 回答的位址（null：沒有回答）, dev, ms, code: 'N' | 'H' | 'A'（回的是 Destination Unreachable）, reached }] }
 *   reached：有沒有到目的地；stuck：之後每一站都不會有回答了（封包在同一個地方被默默丟掉），所以沒有再往下送；looped：同一站用同一個位址回答了不只一次（路由迴圈）
 *   log / hops：每一站第一個探測封包的追蹤紀錄與動畫（迴圈裡重複出現的站只留一行）；res：最後一站第一個探測封包的結果（不通的原因在這裡）
 */
export function traceroute(state, fromId, o) {
  const v6 = !!o.v6, method = o.method || 'udp', n = o.probes || 3, first = o.first || 1, max = o.max || 30;
  const bytes = o.bytes || (v6 ? 80 : 60), frame = bytes + 14, word = v6 ? 'Hop Limit' : 'TTL';
  const rows = [], log = [], hops = [], shown = new Map(), fresh = [];
  let res = null, reached = false, stuck = false, seq = 0, ispShown = false, ispRes = null, looped = false;
  const addr = (a) => (v6 ? fmtIp6(a) : fmtIp(a)), nameOf = (id) => (state.devices[id] ? state.devices[id].name : '?');
  const send = (ttl, k) => {
    const dport = method === 'udp' ? (o.port || TRACE_PORT) + seq : method === 'tcp' ? o.port || 80 : 0;
    seq++;
    // Linux 的 traceroute 預設 IP_PMTUDISC_DONT（-F 才設 DF）
    const common = { proto: method, ...(method !== 'icmp' ? { dport } : {}), size: bytes, bulk: false, pmtu: 'dont', ...(o.spaced ? {} : { probe: k }) };
    return v6 ? transact6(state, fromId, o.dst, { ...common, hl: ttl, seq, ...(o.src != null ? { src: o.src } : {}) })
      : transact(state, fromId, { ...common, dst: o.dst, ttl, ...(o.src != null ? { srcIp: o.src } : {}), ...(o.vrf ? { vrf: o.vrf } : {}) });
  };
  for (let ttl = first; ttl <= max; ttl++) {
    const row = { ttl, probes: [] };
    let r0 = null, times = null, dead = true, loop = null;
    for (let k = 0; k < n; k++) {
      const r = send(ttl, k), u = r.unr;
      if (k === 0) {
        r0 = res = r;
        row.dev = r.ok ? r.responder : r.failDev;
        if (r.noIp) row.noIp = true;
        // 迴圈裡同一台用同一個位址一再回答：追蹤紀錄與動畫只留第一次
        const who = u && u.code === 'T' && !u.isp ? `${u.dev}|${String(u.from)}` : null;
        loop = who != null ? shown.get(who) || null : null;
        if (who != null && !loop) shown.set(who, row);
        // 業者骨幹裡的那幾站走的是同一段實體線路：動畫只播第一站（業者的閘道），後面的只留一行
        const far = !!r.ispHop && ispShown;
        if (r.ispHop) ispShown = true;
        if (loop) log.push({ dev: fromId, kind: 'info', text: `── 第 ${ttl} 站（${word} = ${ttl}）：又是 ${addr(u.from)}（${nameOf(u.dev)}）—— 同樣的幾站一再出現，封包在繞圈 ──` });
        else if (far) log.push({ dev: fromId, kind: 'info', text: `── 第 ${ttl} 站（${word} = ${ttl}）：${u ? `業者骨幹裡的路由器 ${addr(u.from)} 回了 Time Exceeded` : '業者骨幹裡的這一站不回應（常見，不代表不通）'} ──` });
        else {
          log.push({ dev: fromId, kind: 'info', text: `── 第 ${ttl} 站：送出 ${word} = ${ttl} 的探測封包 ──` }, ...r.log);
          for (const h of r.hops) hops.push({ ...h, quick: true });
        }
      }
      // 到了：ICMP Echo 的回應、TCP 的 SYN-ACK 或 RST、UDP 打到沒開的埠回來的 Port Unreachable
      const arrived = r.ok || !!(u && u.code === 'U') || (method === 'tcp' && !!r.closed);
      const p = { from: null, dev: null, ms: null, code: '', reached: false };
      if (arrived) { p.from = o.dst; p.dev = r.ok ? r.responder : r.failDev; p.reached = true; }
      else if (u && (u.code === 'T' || TRACE_STOP.includes(u.code))) {
        p.from = u.from; p.dev = u.dev;
        if (u.code !== 'T') p.code = u.code;
        if (u.isp) row.isp = true;
      }
      if (p.from != null) {
        times ||= rttSamples(state, r0, n, frame);
        p.ms = times[k];
      }
      // 沒有回答，而且不是因為 TTL 用完（那一站只是不回、或它的回答送不回來）：封包在某個地方被默默丟掉，TTL 再大也一樣
      if (p.from != null || r.ttlx || r.limited) dead = false;
      row.probes.push(p);
    }
    if (r0.ispHop) { row.isp = true; row.ispIdx = r0.ispIdx; ispRes ||= r0; }
    if (loop) looped = true;
    if (!row.probes.some((p) => p.from != null)) row.why = r0.reason; // 這一站沒有任何回答：為什麼
    // 迴圈裡重複出現的站：中間那幾圈沒有一站一站走，時間照前面每一站增加多少推出來
    if (loop && fresh.length > 1) {
      const a = fresh[0], b = fresh[fresh.length - 1], t = (x) => (x.probes.find((p) => p.ms != null) || { ms: 0 }).ms;
      const step = Math.max(0.02, (t(b) - t(a)) / Math.max(1, b.ttl - a.ttl));
      row.probes.forEach((p, k) => { const q = loop.probes[k]; if (p.ms != null && q && q.ms != null) p.ms = q.ms + (ttl - loop.ttl) * step; });
    } else if (!loop && !row.isp && row.probes.some((p) => p.ms != null && !p.reached)) fresh.push(row);
    rows.push(row);
    if (row.probes.some((p) => p.reached)) { reached = true; break; }
    if (row.probes.some((p) => p.code)) break;
    if (dead) { stuck = true; break; }
  }
  // 業者骨幹裡那幾站的時間：照距離攤開（從業者的閘道到目的地依序增加）
  const end = reached && res && res.isp ? res : ispRes;
  if (end) {
    const far = ispRows(state, end, n, frame);
    for (const row of rows) { const f = row.isp ? far[row.ispIdx] : null; if (f) row.probes.forEach((p, j) => { if (p.from != null) p.ms = f.ms[j]; }); }
  }
  return { rows, reached, stuck, looped, log, hops, res };
}

/** tracepath 的 UDP 探測封包打的第一個埠（iputils 的預設值；每送一個加 1，64 個一輪） */
export const TRACEPATH_PORT = 44444;
/** 收到的 ICMP 錯誤訊息還剩多少 TTL，回推它走了幾站（tracepath 的算法：猜對方一開始是 64、128 或 255）；不知道就是 -1 */
const backHops = (rttl) => (rttl == null ? -1 : rttl <= 64 ? 65 - rttl : rttl <= 128 ? 129 - rttl : 256 - rttl);

/**
 * tracepath（iputils）：不用 root 的路徑與路徑 MTU 探測。每一站送一個和「目前知道的路徑 MTU」一樣大、不准分段的 UDP 探測封包：
 * 路由器回 Time Exceeded 就是那一站；回「需要分段」（IPv6 是 Packet Too Big）就把 pmtu 改小，同一站再送一次；目的地回 Port Unreachable 就是到了。
 * 一開始它不知道自己的 MTU，先用 65535 試：核心直接說太大（[LOCALHOST] pmtu 1500）。大小一變，那一站就重新來一次，所以第一站會被探測兩次 —— 真的 tracepath 也是這樣。
 * 它的 socket 設的是 IP_PMTUDISC_PROBE：不准分段，但是不理會核心之前記下來的路徑 MTU —— 每一次都從網卡的 MTU 重新量。
 * o：{ dst（IPv4 是數字、IPv6 是 BigInt）, v6, max（預設 30 站）, len（-l：一開始的封包大小）, port }
 * 回傳 { rows, pmtu, reached, hopsTo, hopsFrom, stuck, stop, sendFail, tooMany, sent, log, hops, res }
 *   rows：照印出來的順序 [{ ttl, kind: 'local'（本機就說太大）| 'hop' | 'none'（試了三次都沒有回答）| 'sendfail'（這台自己沒有路由，送不出去）| 'reply'（那個埠居然有人回答）,
 *          from, dev, ms, pmtu（這一行回報的新 MTU）, reached, code: 'N' | 'H' | 'A'（回的是 Destination Unreachable）, self（回報的是這台自己的核心：同一個網段上問不到對方的 MAC）,
 *          asymm（回來的站數和去的不一樣時：回來走了幾站）, isp, ispIdx, noIp, why }]（目的地是這台自己的位址：一列 reached、self）
 *   pmtu：最後量到的路徑 MTU；hopsTo / hopsFrom：到目的地是第幾站、它的回答走了幾站回來（-1：不知道）；stop：因為哪一種 Destination Unreachable 停下來；
 *   stuck：之後每一站都不會有回答了，所以沒有再往下送；tooMany：走完 max 站還沒到
 */
export function tracepath(state, fromId, o) {
  const v6 = !!o.v6, max = o.max || 30, base = o.port || TRACEPATH_PORT, word = v6 ? 'Hop Limit' : 'TTL', me = state.devices[fromId];
  const rows = [], log = [], hops = [], seen = new Set();
  let pmtu = o.len || (v6 ? 128000 : 65535), res = null, reached = false, stuck = false, stop = '', sendFail = false, hopsTo = -1, hopsFrom = -1, seq = 0, sent = 0, ispRes = null, ispShown = false;
  const addr = (a) => (v6 ? fmtIp6(a) : fmtIp(a));
  const send = (ttl) => {
    // 目的埠：送出去了才換下一個（本機就被拒絕的那一次不算），64 個一輪
    // tracepath：IP_PMTUDISC_PROBE —— 設 DF、不看核心記下來的路徑 MTU（每一站自己量）
    const common = { proto: 'udp', dport: base + (seq % 64), size: pmtu, df: true, pmtu: 'probe', bulk: false };
    return v6 ? transact6(state, fromId, o.dst, { ...common, hl: ttl, pmtuProbe: true }) : transact(state, fromId, { ...common, dst: o.dst, ttl });
  };
  // 追蹤紀錄與動畫：每一站、每一種大小的第一個探測封包（業者骨幹裡的那幾站走的是同一段線路，只留一行）
  const trace = (ttl, r) => {
    const key = ttl + '|' + pmtu, u = r.unr;
    if (seen.has(key)) return;
    seen.add(key);
    if (r.ispHop && ispShown) { log.push({ dev: fromId, kind: 'info', text: `── 第 ${ttl} 站（${word} = ${ttl}）：${u ? `業者骨幹裡的路由器 ${addr(u.from)} 回了 Time Exceeded` : '業者骨幹裡的這一站不回應（常見，不代表不通）'} ──` }); return; }
    if (r.ispHop) ispShown = true;
    log.push({ dev: fromId, kind: 'info', text: `── 第 ${ttl} 站：送出 ${pmtu} 位元組、不准分段、${word} = ${ttl} 的探測封包 ──` }, ...r.log);
    for (const h of r.hops) hops.push({ ...h, quick: true });
  };
  outer:
  for (let ttl = 1; ttl <= max; ttl++) {
    let i = 0, answered = false, dead = true, why = '', isp = null, noIp = false;
    for (let guard = 0; i < 3 && guard < 16; guard++) {
      const old = pmtu;
      let r = send(ttl), end = false;
      // 比出口介面的 MTU 大：sendto 直接失敗（EMSGSIZE），核心告訴它現在的 MTU，馬上用新的大小再送
      for (let k = 0; r.dfLocal && r.dfLocal < pmtu && k < 4; k++) {
        rows.push({ ttl, kind: 'local', pmtu: r.dfLocal });
        log.push({ dev: fromId, kind: 'info', text: `${pmtu} 位元組、不准分段的探測封包在本機就送不出去：核心回報出口的 MTU 是 ${r.dfLocal}，tracepath 改用這個大小` });
        pmtu = r.dfLocal;
        r = send(ttl);
      }
      res = r; sent++; seq++;
      trace(ttl, r);
      const u = r.unr, ms = () => rttSamples(state, r, 1, pmtu + 14)[0];
      const ptb = v6 ? (u && u.code === 'P' ? u : null) : r.ptb || null;
      // 這台自己就送不出去（不是 TTL、也不是大小）：沒有路由，或目的地在同一個網段上卻問不到它的 MAC
      const mine = !r.ok && r.failDev === fromId && r.phase === 'request' && !r.ttlx && !r.dfLocal && !r.silent;
      const out = mine && !v6 ? lookupRoute(me, o.dst) : null, myIp = out && out.iface && out.iface.rt ? out.iface.rt.ip : null;
      if (r.ispHop) { isp = { isp: true, ispIdx: r.ispIdx }; ispRes ||= r; }
      // 目的地就是這台自己：走 loopback（MTU 65536），核心自己回 Port Unreachable
      const selfHit = r.ok && r.responder === fromId;
      if (selfHit && pmtu > 65536) { rows.push({ ttl, kind: 'local', pmtu: 65536 }); pmtu = 65536; }
      if (selfHit) {
        rows.push({ ttl, kind: 'hop', from: o.dst, dev: fromId, ms: 0.041 + (rows.length % 5) * 0.003, reached: true, self: true });
        reached = true; hopsTo = ttl; hopsFrom = 1; end = true;
      } else if (ptb && ptb.mtu < pmtu) {
        // 路上的路由器放不下：它回報下一段的 MTU（這一行的位址是那台路由器）
        rows.push({ ttl, kind: 'hop', from: ptb.from, dev: ptb.dev, ms: ms(), pmtu: ptb.mtu });
        pmtu = ptb.mtu;
      } else if (r.ok) {
        rows.push({ ttl, kind: 'reply', dev: r.responder });
        reached = true; hopsTo = ttl; end = true;
      } else if (u && u.code === 'U') {
        rows.push({ ttl, kind: 'hop', from: o.dst, dev: u.dev, ms: ms(), reached: true });
        reached = true; hopsTo = ttl; hopsFrom = backHops(u.rttl); end = true;
      } else if (u && u.code === 'T') {
        const back = backHops(u.rttl);
        rows.push({ ttl, kind: 'hop', from: u.from, dev: u.dev, ms: ms(), ...(back >= 0 && back !== ttl ? { asymm: back } : {}), ...(isp || {}) });
        answered = true;
      } else if (u && TRACE_STOP.includes(u.code)) {
        rows.push({ ttl, kind: 'hop', from: u.from, dev: u.dev, ms: ms(), code: u.code });
        stop = u.code; end = true;
      } else if (mine && (v6 ? r.failCode === 'N' : myIp == null)) {
        rows.push({ ttl, kind: 'sendfail', why: r.reason || '' });
        sendFail = true; end = true;
      } else if (mine && (v6 ? r.failCode === 'H' : /^ARP 沒有回應/.test(r.reason || ''))) {
        // 等了 3 秒問不到 MAC：核心自己回報 Host Unreachable（來源是這台自己的位址）
        rows.push({ ttl, kind: 'hop', from: v6 ? r.srcIp ?? o.dst : myIp, dev: fromId, ms: 3052.3 + (rows.length % 7) * 0.011, code: 'H', self: true });
        stop = 'H'; end = true;
      } else {
        why = r.reason || '';
        if (r.noIp) noIp = true;
        if (r.ttlx || r.limited) dead = false;
      }
      // 大小變了：這一站重新來（真的 tracepath 也是先看這個，所以直連的目的地會印兩次 reached）
      if (pmtu !== old) { i = 0; answered = false; reached = false; stop = ''; sendFail = false; hopsTo = -1; hopsFrom = -1; continue; }
      if (end) break outer;
      if (answered) break;
      i++;
    }
    if (!answered) {
      rows.push({ ttl, kind: 'none', why, dev: res ? res.failDev : null, ...(noIp ? { noIp: true } : {}), ...(isp || {}) });
      if (dead) { stuck = true; break; }
    }
  }
  // 業者骨幹裡那幾站的時間：照距離攤開（從業者的閘道到目的地依序增加）
  const far = reached && res && res.isp ? res : ispRes;
  if (far) {
    const list = ispRows(state, far, 1, pmtu + 14);
    for (const row of rows) if (row.isp && row.ms != null && list[row.ispIdx]) row.ms = list[row.ispIdx].ms[0];
  }
  const last = rows[rows.length - 1];
  return { rows, pmtu, reached, hopsTo, hopsFrom, stuck, stop, sendFail, tooMany: !reached && !stuck && !stop && !sendFail && !!last && last.ttl >= max, sent, log, hops, res };
}

/**
 * mtr 的報表（mtr -r）：traceroute 加上 ping —— 每一輪對每一站各送一個探測封包（預設 ICMP Echo），送完幾輪之後統計每一站的掉包率與來回時間。
 * o：{ dst, v6, cycles（-c，預設 10）, method: 'icmp'（預設）| 'udp' | 'tcp', port, max, first, bytes（預設 64） }
 * 回傳 { rows, reached, stuck, looped, log, hops, res }：
 *   rows[n] = { ttl, from（null：那一站沒有任何回答，報表上是 ???）, dev, isp, noIp, reached, code, snt, loss（百分比）, last, avg, best, wrst, stdev（毫秒）, why }
 */
export function mtrReport(state, fromId, o) {
  const n = Math.max(1, o.cycles || 10);
  const t = traceroute(state, fromId, { dst: o.dst, v6: o.v6, method: o.method || 'icmp', probes: n, bytes: o.bytes || 64, max: o.max || 30, first: o.first || 1, spaced: true, ...(o.port ? { port: o.port } : {}) });
  const rows = t.rows.map((x) => {
    const got = x.probes.filter((p) => p.from != null), ms = got.map((p) => p.ms), avg = ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : 0;
    // 標準差：樣本標準差（只有一個樣本就是 0）
    const stdev = ms.length > 1 ? Math.sqrt(ms.reduce((a, b) => a + (b - avg) ** 2, 0) / (ms.length - 1)) : 0;
    return { ttl: x.ttl, from: got.length ? got[0].from : null, dev: got.length ? got[0].dev : x.dev, isp: !!x.isp, noIp: !!x.noIp, reached: got.some((p) => p.reached), code: (got.find((p) => p.code) || {}).code || '',
      snt: n, loss: (1 - got.length / n) * 100, last: ms.length ? ms[ms.length - 1] : 0, avg, best: ms.length ? Math.min(...ms) : 0, wrst: ms.length ? Math.max(...ms) : 0, stdev, why: x.why || '' };
  });
  // 報表列到哪一站：最後一個有回答的站，後面再多一列 ???（真的 mtr 也是這樣；完全沒有人回答就只有第一列）
  let lastAns = -1;
  rows.forEach((x, k) => { if (x.from != null) lastAns = k; });
  return { rows: rows.slice(0, Math.max(1, lastAns + 2)), reached: t.reached, stuck: t.stuck, looped: t.looped, log: t.log, hops: t.hops, res: t.res };
}
