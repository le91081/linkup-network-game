// traceroute：一站一站把路徑探出來。每一站送幾個 TTL（IPv6 是 Hop Limit）一樣的探測封包：
// 路上的路由器把 TTL 減到 0 就丟掉，回 ICMP Time Exceeded —— 它的來源位址就是那一站；
// 到了目的地，UDP 探測打到沒有人在聽的埠，目的地回 Port Unreachable，traceroute 就知道到了。
// 每一個探測封包都真的走一次：路上的 ACL、防火牆政策、NAT 照樣算，擷取得到；回程的錯誤訊息被擋掉，那一站就是 * * *。
import { transact } from './sim.js';
import { transact6 } from './sim6.js';
import { fmtIp } from './ip.js';
import { fmtIp6 } from './ip6.js';
import { ispRows, rttSamples } from './latency.js';

/** UDP 探測的第一個目的埠（Linux、IOS、FortiOS 都從這裡開始，每送一個加 1） */
export const TRACE_PORT = 33434;
/** 路由器回了 Destination Unreachable 的那一站：N 沒有路由、H 問不到主機、A 被 ACL 擋掉（畫面上的記號各家不同：Linux 是 !N !H !X，IOS 是 !N !H !A） */
export const TRACE_STOP = ['N', 'H', 'A'];

/**
 * o：{ dst（IPv4 是數字、IPv6 是 BigInt）, v6, method: 'udp'（預設）| 'icmp' | 'tcp', port, max（預設 30 站）, first（從第幾站開始，預設 1）,
 *      probes（每一站幾個，預設 3）, bytes（探測封包的大小，含 IP 標頭）, src（來源位址）, vrf }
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
    const common = { proto: method, ...(method !== 'icmp' ? { dport } : {}), size: bytes, bulk: false, probe: k };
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
  if (!v6 && end) {
    const far = ispRows(state, end, n, frame);
    for (const row of rows) { const f = row.isp ? far[row.ispIdx] : null; if (f) row.probes.forEach((p, j) => { if (p.from != null) p.ms = f.ms[j]; }); }
  }
  return { rows, reached, stuck, looped, log, hops, res };
}
