/**
 * nmap 的 --traceroute（traceroute.cc，nmap 7.94）。
 *
 * - 探測：HostState::get_probe —— 主機探索或埠掃描裡最好的那個 pingprobe（TCP / UDP / ICMP），沒有的話 ICMP Echo；
 *   TCP 與 UDP 的來源埠是 token ^ global_id（token 從 0 起，整個 nmap 執行期間一個探測加一；global_id 每一組一個亂數），
 *   ICMP 的識別碼是 global_id、序號是 token；IP ID、TOS、序號、視窗每送一次都重新亂數（ICMP 的 IP ID 是 0，raw socket 交給核心填）。
 * - 順序：每台主機從距離（OS 偵測量到的，沒有的話上一組最遠的幾站，第一組是 10）往下數到 1，再從上面往上數到碰到目標為止（最多 30）；
 *   整組同時最多 10 個探測，一個探測等 1 秒，沒有回應的再送兩次（--max-retries 比 2 小的話照它）；碰到目標就取消更大的 TTL。
 * - hop cache（整個 nmap 執行期間共用）：同一個 TTL、同一個位址的站已經有了，就把這台主機的路徑接到那一條（輸出的 Hops 1-N are the same as for …）；
 *   往下數的時候碰到別的主機的站，就不用再往下送。
 * - 直接連著的主機不送封包（traceroute_direct：第一站就是它自己，RTT 是主機探索量到的 srtt），lo 不做。
 * 輸出照 output.cc 的 printtraceroute_normal / printtraceroute_xml。
 */
import { TH } from '../engine/osstack.js';
import { fmtIp } from '../engine/ip.js';

const MAX_TTL = 30, MAX_OUTSTANDING = 10, MAX_RESENDS = 2, PROBE_TIMEOUT_MS = 1000, MAX_HOP_CACHE = 1000;
const SEND_COST = 0.00003;

/** 整個 nmap 執行期間共用的（traceroute.cc 的 static）：hop cache、逾時的站、下一組起始的 TTL、Probe::token_counter */
export const routeState = () => ({ cache: new Map(), timedout: [], initialTtl: 10, token: 0 });

/** sockaddr_storage_cmp 的 IPv4：s_addr 照主機的位元組順序（x86 是 little-endian）比大小 —— 實際上是從最後一個位元組比起 */
export const addrKey = (ip) => ((((ip & 0xff) << 24) | (((ip >>> 8) & 0xff) << 16) | (((ip >>> 16) & 0xff) << 8) | (ip >>> 24)) >>> 0);

/** get_initial_ttl_guess */
const ttlGuess = (t) => (t <= 32 ? 32 : t <= 64 ? 64 : t <= 128 ? 128 : 255);

/** HostState::get_probe：pingprobe（{ k, port }）→ 探測的種類；connect()、ARP、沒有回應過的都是 ICMP Echo */
export function probeSpec(pp) {
  const k = pp && pp.k;
  const fl = typeof k === 'string' ? { syn: TH.SYN, ack: TH.ACK, fin: TH.FIN, null: 0, xmas: TH.FIN | TH.PSH | TH.URG }[k] : undefined; // 沒有 ping 探測（pp 是 null）不能當成 'null' 這個鍵
  if (fl != null) return { type: 'tcp', flags: fl, dport: pp.port };
  if (k === 'udp') return { type: 'udp', dport: pp.port };
  if (k === 'timestamp') return { type: 'icmp', icmpType: 13 };
  return { type: 'icmp', icmpType: 8 };
}

/**
 * traceroute_remote：一組不是直接連著的主機。產生器，yield 模擬時鐘（秒）；回傳 { end, addrs（要反查的位址，照 sockaddr_storage_cmp 排好）, finish(names) }，
 * 反查完呼叫 finish（Map：位址 → 名稱）把結果放到每台主機的 h.trace（transfer_hops）。
 * E = {
 *   G（routeState()）, hosts: [{ h, ip, ipS, distance（-1：不知道）, pingprobe }], start, scanDelay（秒）, maxRetries, debugging,
 *   dev（網卡名稱）, srcS（來源位址）, rand16(),
 *   stdout(文字)（LOG_STDOUT）, begin(t) / end(t)（ScanProgressMeter「Traceroute」）,
 *   send(T, probe, t) → null | { at（到達的時刻）, from, ttl（收到的 TTL）, type: 'timex' | 'unreach' | 'echo' | 'tsreply' | 'tcp' | 'udp' | 'other', reach?（到了目的地的結果：網際網路那幾站的時間照它攤）},
 *   rcvd(T, reply, t)（pcap 讀到一個封包：RCVD、Rcvd 的計數）, adjust(T, sent, rcvd)（adjust_timeouts2）
 * }
 */
export function* traceRemote(E) {
  const G = E.G, say = (s) => E.stdout(s);
  // TracerouteState：先開 pcap（-d 印過濾條件）
  if (E.debugging) say(`Packet capture filter (device ${E.dev}): (ip or ip6) and dst host ${E.srcS}\n`);
  const hosts = E.hosts.map((T) => ({
    T, sent: new Array(MAX_TTL + 1).fill(false), cur: Math.min(Math.max(1, T.distance !== -1 && T.distance != null ? T.distance : G.initialTtl), MAX_TTL),
    up: false, reached: 0, ps: probeSpec(T.pingprobe), un: [], act: [], pend: [], hops: null,
  }));
  let active = [...hosts], next = active[0], nActive = 0, t = E.start, nextSend = t;
  const gid = E.rand16();
  E.begin(t);
  const flight = [];
  const ipS = (ip) => (ip == null ? '(null)' : fmtIp(ip));
  const after = (H) => active[(active.indexOf(H) + 1) % active.length];
  const hasMore = (H) => !(H.up && ((H.reached > 0 && H.cur >= H.reached) || H.cur > MAX_TTL));
  const finished = (H) => !hasMore(H) && !H.act.length && !H.pend.length;
  const send = (H, p) => {
    p.sentAt = t;
    const r = E.send(H.T, { ...p, gid, ps: H.ps }, t);
    if (r) flight.push({ ...r, p });
    t += SEND_COST;
  };
  const nextTtl = (H) => {
    if (!H.up) { while (H.cur > 1 && H.sent[H.cur]) H.cur--; if (H.cur === 1) H.up = true; }
    if (H.up) while (H.cur <= MAX_TTL && H.sent[H.cur]) H.cur++;
  };
  const sendNext = (H) => {
    if (H.pend.length) { const p = H.pend.shift(); H.act.push(p); p.resends++; send(H, p); return true; }
    nextTtl(H);
    if (!hasMore(H)) return false;
    const p = { host: H, ttl: H.cur, token: G.token & 0xffff, resends: 0, sentAt: 0 };
    G.token = (G.token + 1) & 0xffff;
    H.un.push(p); H.act.push(p);
    send(H, p);
    H.sent[H.cur] = true;
    return true;
  };
  const drop = (H, p) => {
    const was = H.act.includes(p) ? 1 : 0;
    H.act = H.act.filter((x) => x !== p); H.pend = H.pend.filter((x) => x !== p); H.un = H.un.filter((x) => x !== p);
    return was;
  };
  const cancelWhere = (H, f) => { let n = 0; for (const p of [...H.un]) if (f(p.ttl)) n += drop(H, p); return n; };
  // HostState::insert_hop：照 TTL 插進這台主機的鏈（鏈從 TTL 大的往小的），新的站放進 hop cache（逾時的另外記）
  const insertHop = (H, ttl, addr, rtt) => {
    let prev = null, p = H.hops;
    while (p && p.ttl > ttl) { prev = p; p = p.parent; }
    if (p && p.ttl === ttl) {
      if (p.addr == null) { p.addr = addr; p.rtt = rtt; }
      else if (E.debugging) say(`Found existing ${ipS(p.addr)} while inserting ${ipS(addr)} at TTL ${ttl} for ${H.T.ipS}\n`);
      return p;
    }
    const hop = { parent: p, tag: null, addr, ttl, rtt, name: '' };
    if (!prev) { H.hops = hop; hop.tag = H.T.ip; } else { prev.parent = hop; hop.tag = prev.tag; }
    if (addr == null) G.timedout.push(hop); else G.cache.set(`${ttl}|${addr}`, hop);
    return hop;
  };
  // merge_hops：兩條鏈合成一條（同一個 TTL 有兩個不同的站：留 a、丟 b；逾時的那個先丟），全部改成 tag
  const mergeHops = (tag, a, b) => {
    const head = { parent: null };
    let p = head;
    while (a && b && a !== b) {
      let takeA;
      if (a.ttl > b.ttl) takeA = true;
      else if (b.ttl > a.ttl) takeA = false;
      else if (b.addr == null) { takeA = true; b = b.parent; }
      else if (a.addr == null) { takeA = false; a = a.parent; }
      else {
        if (E.debugging) say(`Warning: ${ipS(a.addr)} doesn't match ${ipS(b.addr)} at TTL ${a.ttl}; arbitrarily discarding ${ipS(b.addr)}\n`);
        takeA = true; b = b.parent;
      }
      const n = takeA ? a : b;
      p.parent = n; p.tag = tag; p = n;
      if (takeA) a = a.parent; else b = b.parent;
    }
    if (a) p.parent = a; else if (b) p.parent = b;
    for (; p; p = p.parent) p.tag = tag;
    return head.parent;
  };
  const linkTo = (H, hop) => {
    let prev = null, p = H.hops;
    while (p && p.ttl > hop.ttl) { prev = p; p = p.parent; }
    if (hop === p) return;
    if (E.debugging > 1) say(`Merging traces below TTL ${hop.ttl} for ${ipS(hop.tag)} and ${H.T.ipS}\n`);
    const m = mergeHops(hop.tag, hop, p);
    if (!prev) H.hops = m; else prev.parent = m;
  };
  // TracerouteState::set_host_hop
  const setHop = (H, ttl, from, rtt) => {
    if (E.debugging > 1) say(`Set hop ${H.T.ipS} TTL ${ttl} to ${ipS(from)} RTT ${rtt.toFixed(2)} ms\n`);
    let hop = G.cache.get(`${ttl}|${from}`);
    if (!hop) { insertHop(H, ttl, from, rtt); return; }
    if (E.debugging > 1) say(`Traceroute cache hit ${ipS(hop.addr)} TTL ${hop.ttl} while tracing ${H.T.ipS} TTL ${ttl}\n`);
    linkTo(H, hop);
    if (H.up) return;
    // 往下數的時候碰到快取：走到鏈的尾端（那幾個 TTL 不用再送）；尾端是自己的就繼續，不是的話改成往上數
    while (hop.parent) { hop = hop.parent; H.sent[hop.ttl] = true; }
    if (hop.tag === H.T.ip) { if (E.debugging > 1) say(`${H.T.ipS} continuing trace from TTL ${H.cur}\n`); }
    else { H.up = true; nActive -= cancelWhere(H, (x) => x < ttl); }
  };
  // decode_reply 認得的：Time Exceeded（傳送途中）、各種 Destination Unreachable、Echo / Timestamp Reply、TCP、UDP
  const decodable = (r) => ['timex', 'unreach', 'echo', 'tsreply', 'tcp', 'udp'].includes(r.type);

  while (active.length) {
    // send_new_probes：輪流問每台主機，整組最多 10 個在等回應
    const now0 = t;
    let failed = null;
    while (next !== failed && nActive < MAX_OUTSTANDING && !(now0 < nextSend - 1e-12)) {
      if (sendNext(next)) { nActive++; nextSend += E.scanDelay || 0; if (nextSend < now0) nextSend = now0; failed = null; } else if (failed === null) failed = next;
      next = after(next);
    }
    // read_replies：至少讀 10 毫秒
    const until = t + Math.max(nextSend - t, 0.010);
    flight.sort((a, b) => a.at - b.at);
    while (flight.length && flight[0].at <= until + 1e-12) {
      const r = flight.shift(), p = r.p, H = p.host;
      t = Math.max(t, r.at);
      E.rcvd(H.T, r, r.at);
      if (!decodable(r)) continue;
      // lookup_probe：還在追蹤的主機、還沒有回答的探測
      if (!active.includes(H) || !H.un.includes(p)) continue;
      if (r.from === H.T.ip) {
        E.adjust(H.T, p.sentAt, r.at);
        if (H.reached === 0 || p.ttl < H.reached) H.reached = p.ttl;
        // 超過目標了：直接跳到估計的距離（照收到的 TTL 推回去）
        if (!H.up) { const d = ttlGuess(r.ttl) - r.ttl + 1; if (d > 0 && d < H.cur) H.cur = Math.min(d, MAX_TTL); }
        nActive -= cancelWhere(H, (x) => x > p.ttl);
      }
      setHop(H, p.ttl, r.from, Math.round((r.at - p.sentAt) * 1e6) / 1000);
      nActive -= drop(H, p);
    }
    t = until;
    yield t;
    // cull_timeouts：等了 1 秒的記成逾時（還可以重送的排在最前面）
    for (const H of active) {
      while (H.act.length && Math.trunc((t - H.act[0].sentAt) * 1000 + 1e-6) > PROBE_TIMEOUT_MS) {
        const p = H.act.shift();
        if (E.debugging > 1) say(`Traceroute probe to ${H.T.ipS} TTL ${p.ttl} timed out\n`);
        insertHop(H, p.ttl, null, -1);
        nActive--;
        if (p.resends < Math.min(E.maxRetries, MAX_RESENDS)) H.pend.unshift(p);
      }
    }
    // remove_finished_hosts
    for (const H of [...active]) {
      if (!finished(H)) continue;
      if (next === H) next = after(H);
      active = active.filter((x) => x !== H);
    }
    // keyWasPressed：completion_fraction 是每台主機送過幾個 TTL（做完的算 1）的平均
    if (E.tick) E.tick(t, hosts.reduce((s, H) => s + (finished(H) ? 1 : H.sent.filter(Boolean).length / H.sent.length), 0) / hosts.length);
  }
  E.end(t);
  // resolve_hops 要問的：所有站的位址（不重複），照 sockaddr_storage_cmp 排
  const set = new Set();
  for (const H of hosts) for (let p = H.hops; p; p = p.parent) if (p.addr != null) set.add(p.addr);
  const addrs = [...set].sort((a, b) => addrKey(a) - addrKey(b));
  const finish = (names) => {
    if (names) for (const H of hosts) for (let p = H.hops; p; p = p.parent) if (p.addr != null && names.get(p.addr)) p.name = names.get(p.addr);
    // transfer_hops：TTL 由小到大，比目標遠的不要；碰到目標的話距離改成它（DIST_METHOD_TRACEROUTE）
    for (const H of hosts) {
      const list = [];
      for (let p = H.hops; p; p = p.parent) {
        if (H.reached && p.ttl > H.reached) continue;
        list.unshift({ tag: p.tag, timedout: p.addr == null, rtt: p.rtt, name: p.name, addr: p.addr, ttl: p.ttl });
      }
      H.T.h.trace = { hops: list, ps: H.ps };
      if (H.reached) H.T.h.traceDist = H.reached;
    }
    // 下一組從這一組最遠的幾站開始
    G.initialTtl = Math.max(0, ...hosts.map((H) => H.T.h.trace.hops.length));
    const size = G.cache.size + G.timedout.length;
    if (size > MAX_HOP_CACHE) {
      if (E.debugging) say(`Clearing hop cache that has grown to ${size}\n`);
      G.cache.clear(); G.timedout.length = 0;
    }
  };
  return { end: t, addrs, finish };
}

/**
 * 網際網路骨幹裡的那幾站（res.ispHop：模擬裡它們都在「網際網路」那一台裡面，量到的時間一樣）：照它是第幾站攤開，
 * 和 engine/latency.js 的 ispRows 同一個算法（骨幹來回大約 9 ms，越後面的站越接近整條路的時間）
 */
export function ispHopMs(rtt, res) {
  const isp = res && res.isp;
  if (!res || !res.ispHop || !isp) return rtt;
  const cnt = [isp.edge, ...isp.hops].filter((x, k) => k > 0 || x != null).length, k = res.ispIdx || 0, span = Math.min(rtt * 0.9, 9);
  return Math.max(0.4, rtt - span * (1 - (k + 1) / (cnt + 1)) + (Math.random() - 0.5) * 0.16);
}

/** traceroute_direct：直接連著的主機，第一站就是它自己（不送封包） */
export function traceDirect(h) {
  const rtt = h.to && h.to.srtt != null ? h.to.srtt / 1000 : -0.001;
  h.trace = { hops: [{ tag: h.ip >>> 0, timedout: false, rtt, name: h.rdns || '', addr: h.ip >>> 0, ttl: 1 }], ps: { type: 'none' } };
}

/** NmapOutputTable::printableTable；{ s, nw } 是 fullrow 的格子（不算進那一欄的寬度） */
function table(rows) {
  const txt = (c) => (c && typeof c === 'object' ? c.s : c || '');
  const ncol = Math.max(...rows.map((r) => r.length)), w = new Array(ncol).fill(0);
  for (const r of rows) r.forEach((c, i) => { if (!(c && typeof c === 'object') && txt(c).length > w[i]) w[i] = txt(c).length; });
  let out = '';
  for (const r of rows) {
    const items = r.filter((c) => txt(c)).length;
    if (!items) continue;
    let valid = 0;
    for (let c = 0; c < ncol; c++) {
      const s = txt(r[c]);
      if (s) { out += s; valid++; }
      if (valid < items) out += ' '.repeat(Math.max(0, w[c] - s.length + 1));
    }
    out += '\n';
  }
  return out;
}

/** printtraceroute（文字與 XML）。O = { plain(文字), X, debugging } */
export function traceOutput(h, O) {
  const tr = h.trace;
  if (!tr || !tr.hops.length) return;
  const ps = tr.ps, hops = tr.hops, X = O.X, me = h.ip >>> 0;
  O.plain('\n');
  O.plain(ps.type === 'tcp' || ps.type === 'udp' ? `TRACEROUTE (using port ${ps.dport}/${ps.type})\n` : ps.type === 'icmp' ? 'TRACEROUTE (using proto 1/icmp)\n' : 'TRACEROUTE\n');
  const rows = [['HOP', 'RTT', 'ADDRESS']];
  let i = 0;
  if (!O.debugging) {
    // 別的主機已經追過的那幾站（tag 不是自己）：合成一行
    let shared = null;
    while (i < hops.length && hops[i].tag !== me) { shared = hops[i]; i++; }
    if (shared && shared.ttl >= 1) rows.push(['-', { s: shared.ttl === 1 ? `Hop 1 is the same as for ${fmtIp(shared.tag)}` : `Hops 1-${shared.ttl} are the same as for ${fmtIp(shared.tag)}` }]);
  }
  while (i < hops.length) {
    const x = hops[i];
    if (x.timedout) {
      if (O.debugging) { rows.push([String(x.ttl), '...']); i++; continue; }
      const b = x.ttl;
      let e = b;
      for (; i < hops.length && hops[i].timedout; i++) e = hops[i].ttl;
      rows.push([String(b), b === e ? '...' : `... ${e}`]);
      continue;
    }
    rows.push([String(x.ttl), x.rtt < 0 ? '--' : `${x.rtt.toFixed(2)} ms`, x.name ? `${x.name} (${fmtIp(x.addr)})` : fmtIp(x.addr)]);
    i++;
  }
  O.plain(table(rows));
  X.open('trace');
  if (ps.type === 'tcp' || ps.type === 'udp') { X.attr('port', ps.dport); X.attr('proto', ps.type); } else if (ps.type === 'icmp') X.attr('proto', 'icmp');
  X.closeStart(); X.nl();
  for (const x of hops) {
    if (x.timedout) continue;
    X.open('hop'); X.attr('ttl', x.ttl); X.attr('ipaddr', fmtIp(x.addr)); X.attr('rtt', x.rtt < 0 ? '--' : x.rtt.toFixed(2));
    if (x.name) X.attr('host', x.name);
    X.closeEmpty(); X.nl();
  }
  X.end(); X.nl();
}
