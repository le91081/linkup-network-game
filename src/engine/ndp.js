// IPv6 的鄰居快取（Neighbor Cache，RFC 4861）。
//
// IPv6 沒有 ARP：位址對應到哪個 MAC，是用 ICMPv6 的 Neighbor Solicitation（NS）/ Neighbor Advertisement（NA）問出來的。
// NS 不是廣播，而是送到「被請求節點的多點傳送位址」ff02::1:ffXX:XXXX（目標位址的最後 24 個位元），
// 對應的 MAC 是 33:33:ff:XX:XX:XX —— 只有位址尾巴一樣的設備才會收下來處理。
//
// state.dyn.nd6[設備][位址] = { mac, i: 介面, t: 上一次確認對方還在的時間（null：還沒確認過）,
//                               u: 用到 STALE 項目的時間（DELAY 開始）, r: 對方是路由器, c: 建立的時間 }
//   mac 是 null：問了沒有人回答（IOS 的 INCMP、Linux 的 FAILED），過一會兒就清掉
//
// 項目的狀態（Neighbor Unreachability Detection）：
//   REACH   30 秒內確認過對方還在（對方回答了自己的 NS，或 TCP 連線有進展）
//   STALE   超過 30 秒沒確認。項目還在、照樣可以用，但是一用到就要重新確認
//   DELAY   用了 STALE 的項目：封包照樣送，先等 5 秒看上層（TCP）會不會順便確認
//   PROBE   5 秒到了還沒確認：用單點傳送的 NS 直接問對方。回了就回到 REACH；一秒一次、問三次都沒回就把項目刪掉
import { fmtIp6, parseIp6 } from './ip6.js';
import { l2Explore, learnPath, buildWave, reversed } from './sim.js';
import { onHop } from './wire.js';

export const ND_REACHABLE = 30, ND_DELAY = 5, ND_PROBES = 3;
/** 沒有人回答的項目留多久；IOS 的 STALE 項目多久沒用就清掉（ipv6 nd cache expire 的預設是 4 小時） */
export const ND_FAILED_KEEP = 10, ND_STALE_KEEP = 14400;
/** 路由器多久送一次 RA（主機靠它知道預設閘道，也順便記下路由器的 MAC） */
const RA_EVERY = 200;

const SOL = parseIp6('ff02::1:ff00:0');
/** 被請求節點的多點傳送位址 ff02::1:ffXX:XXXX（Neighbor Solicitation 的目的位址） */
export const solicited = (ip) => SOL | (ip & 0xffffffn);
const hx = (n) => Number(n & 0xffn).toString(16).padStart(2, '0');
/** IPv6 多點傳送位址對應的 MAC：33:33 加上位址的最後 32 個位元 */
export const mcastMac6 = (ip) => `33:33:${hx(ip >> 24n)}:${hx(ip >> 16n)}:${hx(ip >> 8n)}:${hx(ip)}`;
/** 會轉送 IPv6 封包、會送 RA 的設備（NA 裡的 R 旗標） */
export const isRouter6 = (d) => !!(d && d.routing && (d.v6routing || d.kind === 'internet' || d.kind === 'firewall'));
const owns = (i, ip) => !!(i.rt && i.rt.v6) && (i.rt.v6.ll === ip || i.rt.v6.addrs.some((a) => a.ip === ip) || (i.rt.v6.temps || []).some((a) => a.ip === ip));

const table = (state, id) => ((state.dyn.nd6 ||= {})[id] ||= {});

// ───────────────────────── 訊框 ─────────────────────────

const v6f = (proto, smac, dmac, src, dst, more) => ({ v6: true, proto, smac, dmac, src6: fmtIp6(src), dst6: fmtIp6(dst), ...more });
/** NS：dmac 有給就是單點傳送（確認對方還在），沒給就送到被請求節點的多點傳送位址 */
const nsFrame = (smac, src, target, dmac) => v6f('icmp6', smac, dmac || mcastMac6(solicited(target)), src, dmac ? target : solicited(target),
  { hl: 255, len: 72, icmp6: { type: 'ns', target: fmtIp6(target), lla: smac, ...(dmac ? { probe: true } : {}) } });
/** NA：單點傳送回給發問的人。R = 我是路由器、S = 這是回答你的 NS、O = 用這個 MAC 蓋掉你原本記的 */
const naFrame = (smac, target, dmac, dst, router) => v6f('icmp6', smac, dmac, target, dst,
  { hl: 255, len: 72, reply: true, icmp6: { type: 'na', target: fmtIp6(target), lla: smac, r: !!router, s: true, o: true } });

/** 一般的 IPv6 封包走過一段第二層的路：擷取畫面上的訊框。len 是 IPv6 封包的長度（標頭 40 個位元組） */
/**
 * IPv6 封包的大小（含 40 位元組的標頭）。沒有指定的話：ping 帶 56 位元組的資料；TCP 的 SYN / SYN-ACK 帶著選項（MSS、SACK、Window scale），
 * 之後的 ACK 與 RST 只有標頭；ICMPv6 的錯誤訊息是 8 個位元組的標頭加上原本的封包
 */
// Linux 的 TCP：SYN / SYN-ACK 的標頭 40 個位元組（帶 MSS、SACK、時間戳記、Window scale），之後的區段 32 個位元組（時間戳記），RST 20 個位元組
export const len6 = (p) => p.len || (p.err ? 48 + (p.err.orig.len || 104) : p.proto === 'icmp' ? 104 : p.proto === 'tcp' ? (p.rst ? 60 : p.ack || p.fin || p.data || p.bulk ? 72 + tcpData6(p.data) : 80) : p.sport === 53 || p.dport === 53 ? 88 : 96);
/**
 * 保持著的連線上一個區段帶的資料有多少位元組（和 IPv4 的 wire.js frameLen 一樣大）：FTP 的指令、回應、目錄清單是一行一行的文字（每行 CRLF），
 * 加密的 SSH 封包是固定的大小（輸出畫面 524、一般 44）
 */
const tcpData6 = (d) => {
  if (!d) return 0;
  if (d.req != null || d.rsp != null || d.kind === 'ftpdata') return String(d.req ?? d.rsp ?? d.text ?? '').split('\n').join('\r\n').length + 2;
  return d.kind === 'out' ? 524 : 44;
};

export function dataFrame6(pkt, smac, dmac) {
  const base = { v6: true, smac, dmac, src6: fmtIp6(pkt.src), dst6: fmtIp6(pkt.dst), hl: pkt.hl, reply: !!pkt.reply, len: len6(pkt) };
  // ICMPv6 的錯誤訊息：後面接著原本的封包（放得下多少就放多少，整個不超過 1280 個位元組）；Packet Too Big 還帶著下一段的 MTU
  if (pkt.err) return { ...base, proto: 'icmp6', icmp6: { type: pkt.err.type, code: pkt.err.code, ...(pkt.err.mtu ? { mtu: pkt.err.mtu } : {}), orig: pkt.err.orig } };
  if (pkt.proto === 'icmp') return { ...base, proto: 'icmp6', icmp6: { type: pkt.reply ? 'reply' : 'echo', id: pkt.id || 1, seq: pkt.seq || 1 } };
  // TCP：SYN / SYN-ACK 帶著 MSS（路上的 ipv6 tcp adjust-mss 會把它改小）；交握之後的封包都有 ACK，bulk 是裝滿的資料區段
  if (pkt.proto === 'tcp') return { ...base, proto: 'tcp', sport: pkt.sport, dport: pkt.dport, ...(pkt.rst ? { rst: true } : pkt.ack ? { ack: true } : { mss: pkt.mss || 1440 }), ...(pkt.fin ? { fin: true } : {}), ...(pkt.retx ? { retx: pkt.retx } : {}), ...(pkt.tseq != null ? { seq: pkt.tseq, ackno: pkt.tack } : pkt.seq != null ? { seq: pkt.seq, ackno: pkt.ackno } : {}), ...(pkt.bulk ? { bulk: true } : {}),
    // 保持著的連線（SSH、FTP）上的內容：擷取裡認得出是加密的 SSH、FTP 的指令與回應、FTP-DATA
    ...(pkt.data ? { data: pkt.data } : {}), ...(pkt.ftpd ? { ftpd: pkt.ftpd } : {}) };
  return { ...base, proto: pkt.proto, sport: pkt.sport, dport: pkt.dport, ...(pkt.data ? { data: pkt.data } : {}) };
}

/**
 * 來源把太大的封包切成幾片（IPv6 只有來源可以分段）：每一片是 IPv6 標頭 40、Fragment 標頭 8，再加上一段資料（除了最後一片都是 8 的倍數）。
 * f 是 dataFrame6 的訊框（len 是整個 IPv6 封包的大小）；mtu 是每一片最大多大。不用切就原樣回傳
 */
export function fragments6(f, mtu) {
  if (!mtu || f.len <= mtu) return [f];
  const per = Math.floor((mtu - 48) / 8) * 8, total = f.len - 40, out = [];
  // Fragment 標頭裡的識別碼：同一個封包的每一片都一樣，接收端靠它拼回來
  let id = 2166136261;
  for (const ch of `${f.src6}>${f.dst6}|${f.proto}|${(f.icmp6 && f.icmp6.seq) || 0}|${f.sport || 0}|${f.reply ? 1 : 0}`) { id ^= ch.charCodeAt(0); id = Math.imul(id, 16777619); }
  for (let off = 0; off < total; off += per) {
    const n = Math.min(per, total - off);
    out.push({ ...f, len: 48 + n, frag6: { off, more: off + n < total, id: id >>> 0, total: f.len, n: Math.ceil(total / per) } });
  }
  return out;
}
/** 切過之後，線路上最大的那一片有多大（沒切就是整個封包）：資料部分是 8 的倍數，所以 MTU 1500 切出來是 1496 */
export const piece6 = (len, mtu) => (!mtu || len <= mtu ? len : 48 + Math.floor((mtu - 48) / 8) * 8);
/** 切成幾片 */
export const fragCount6 = (len, mtu) => (len <= mtu ? 1 : Math.ceil((len - 40) / (Math.floor((mtu - 48) / 8) * 8)));

// ───────────────────────── 查詢與學習 ─────────────────────────

/**
 * NS 用哪個來源位址（RFC 4861 7.2.2，Linux 與 IOS 都這樣做）：觸發這次詢問的封包，它的來源位址就在這個介面上的話用它；
 * 不然（路由器替別人轉送的封包、確認對方還在的單點傳送 NS）用這個介面的 link-local
 */
const nsSource = (ifc, pktSrc) => (pktSrc != null && owns(ifc, pktSrc) ? pktSrc : ifc.rt.v6.ll);
/** 每台設備的計時器不會剛好同時到：0 到 0.2 秒之間固定的偏移 */
const jitter = (s) => { let x = 2166136261; for (let k = 0; k < s.length; k++) { x ^= s.charCodeAt(k); x = Math.imul(x, 16777619); } return ((x >>> 0) % 200) / 1000; };

/** 收到 NS 的那一方：從裡面的 Source Link-Layer Address 選項記下發問者。還沒確認過雙向可達，所以是 STALE */
function learnAsker(state, devId, ifId, src, mac) {
  const tab = table(state, devId), key = fmtIp6(src), old = tab[key];
  if (!old || old.mac !== mac || old.i !== ifId) tab[key] = { mac, i: ifId, t: null, c: state.clock };
}

/**
 * 封包要從 ifc 送給同一個網段上的 nh（tgt 是 l2Explore 找到的那一台）：查鄰居快取，沒有就先用 NS 問。回傳對方的 MAC。
 * own：這個封包是這台設備自己送的（TCP 連線成功之後，上層會順便確認對方還在：ctx.nd 記著要確認哪些項目）。
 * ctx.quiet（引擎內部的檢查）不動快取、不留紀錄
 */
export function ndResolve(state, ctx, dev, ifc, nh, tgt, eps, pkt, own) {
  const tmac = tgt.iface.rt.mac;
  if (ctx.quiet) return tmac;
  const tab = table(state, dev.id), key = fmtIp6(nh), now = state.clock, td = state.devices[tgt.dev];
  const e = tab[key];
  if (own) (ctx.nd ||= []).push([dev.id, key]);
  if (e && e.mac === tmac && e.i === ifc.id) {
    if (e.u == null && !(e.t != null && now - e.t < ND_REACHABLE)) {
      e.u = now;
      const why = e.t == null ? (e.r ? '從路由器的 RA 學到的' : '從對方送來的 Neighbor Solicitation 學到的') + '，還沒有確認過雙向都通' : `超過 ${ND_REACHABLE} 秒沒有確認過對方還在`;
      ctx.log.push({ dev: dev.id, kind: 'arp', text: `鄰居快取：${key} 的項目是 STALE（${why}）。封包照樣送出去；${ND_DELAY} 秒之內上層沒有順便確認的話，會用單點傳送的 Neighbor Solicitation 再問一次` });
    }
    return tmac;
  }
  const src = nsSource(ifc, pkt.src), sol = solicited(nh), router = isRouter6(td);
  ctx.log.push({ dev: dev.id, kind: 'arp', text: `鄰居探索：Neighbor Solicitation，誰是 ${key}？送到 ${fmtIp6(sol)}（被請求節點的多點傳送位址，MAC 是 ${mcastMac6(sol)}）：IPv6 沒有 ARP 也沒有廣播，只有位址最後 24 個位元一樣的設備才會收下來處理` });
  const wave = buildWave(eps);
  if (wave.length) ctx.hops.push({ wave, proto: 'nd' });
  const done = new Set();
  for (const x of eps) learnPath(state, x.path, ifc.rt.mac, done); // 多點傳送的訊框，交換器照樣送到整個 VLAN：路上每一台都學到發問者的 MAC
  const ns = nsFrame(ifc.rt.mac, src, nh);
  for (const lvl of wave) for (const x of lvl) onHop(state, x, ns, null);
  ctx.log.push({ dev: tgt.dev, kind: 'arp', text: `Neighbor Advertisement：${key} 的 MAC 位址是 ${tmac}${router ? '（R 旗標：我是路由器）' : ''}，單點傳送回給發問的 ${fmtIp6(src)}` });
  const back = reversed(tgt.path);
  for (const h of back) ctx.hops.push({ cable: h.cable, wifi: h.wifi, from: h.from, to: h.to, tag: h.tag, reply: true, proto: 'nd' });
  learnPath(state, back, tmac);
  const na = naFrame(tmac, nh, ifc.rt.mac, src, router);
  for (const h of back) onHop(state, h, na, null);
  tab[key] = { mac: tmac, i: ifc.id, t: now, c: now, ...(router ? { r: true } : {}) };
  learnAsker(state, tgt.dev, tgt.iface.id, src, ifc.rt.mac);
  return tmac;
}

/** 問了沒有人回答（目標不在這個網段，或 NS / NA 被 ACL 擋掉）：NS 照樣送出去了，項目記成還沒問到 */
export function ndFail(state, ctx, dev, ifc, nh, eps, pkt) {
  if (ctx.quiet) return;
  const src = nsSource(ifc, pkt.src), key = fmtIp6(nh);
  const wave = buildWave(eps);
  if (wave.length) ctx.hops.push({ wave, proto: 'nd' });
  const done = new Set();
  for (const x of eps) learnPath(state, x.path, ifc.rt.mac, done);
  const ns = nsFrame(ifc.rt.mac, src, nh);
  for (const lvl of wave) for (const x of lvl) onHop(state, x, ns, null);
  table(state, dev.id)[key] = { mac: null, i: ifc.id, t: null, c: state.clock };
}

/** TCP 連線成功：兩端的上層都知道對方還在，用到的項目直接回到 REACH，不必再用 NS 確認 */
export function ndConfirm(state, list) {
  const all = (state.dyn && state.dyn.nd6) || {};
  for (const [id, key] of list || []) {
    const e = (all[id] || {})[key];
    if (e && e.mac != null) { e.t = state.clock; delete e.u; }
  }
}

// ───────────────────────── 維護 ─────────────────────────

/** DELAY 的 5 秒到了：單點傳送的 NS 直接問對方（at 是它真正送出去的時間） */
function probe(state, d, i, tab, key, e, blocked) {
  const ip = parseIp6(key), at = e.u + ND_DELAY + jitter(d.id + '|' + key);
  const tgt = l2Explore(state, d.id, i).find((x) => owns(x.iface, ip));
  if (!tgt || tgt.iface.rt.mac !== e.mac || (blocked && blocked(state, d, i, tgt))) {
    if (state.clock - at >= ND_PROBES) delete tab[key]; // 一秒一次、問了三次都沒有回：對方不在了
    return;
  }
  const src = nsSource(i, null), td = state.devices[tgt.dev], back = reversed(tgt.path);
  const ns = nsFrame(i.rt.mac, src, ip, e.mac), na = naFrame(e.mac, ip, i.rt.mac, src, isRouter6(td));
  for (const h of tgt.path) onHop(state, h, ns, null, at);
  for (const h of back) onHop(state, h, na, null, at + 0.0004);
  learnPath(state, tgt.path, i.rt.mac);
  learnPath(state, back, e.mac);
  learnAsker(state, tgt.dev, tgt.iface.id, src, i.rt.mac);
  e.t = e.u + ND_DELAY;
  delete e.u;
}

/**
 * 每次重算都做：關機的設備整張表沒了、介面斷線的項目清掉；收到 RA 的主機記下路由器的 MAC；
 * DELAY 到期的項目用單點傳送的 NS 確認；沒有人回答的、太久沒用的清掉。
 * blocked(state, dev, iface, tgt)：NS / NA 會不會被 IPv6 ACL 擋掉
 */
export function ndMaintain(state, blocked) {
  const dyn = state.dyn;
  if (!dyn) return;
  const all = (dyn.nd6 ||= {}), ras = (dyn.nd6ra ||= {}), now = state.clock, down = state.down || {}, off = (state.rt && state.rt.off) || {};
  for (const id of Object.keys(all)) if (!state.devices[id]) delete all[id];
  for (const d of Object.values(state.devices)) {
    if (down[d.id] || off[d.id]) { delete all[d.id]; delete ras[d.id]; continue; }
    // RA（每 200 秒一次）帶著路由器的 MAC：主機還沒有和路由器講過話，快取裡就已經有它的 link-local（STALE、router）
    const seen = ras[d.id] || {}, next = {};
    for (const i of d.ifaces) {
      for (const r of (i.rt && i.rt.v6 && i.rt.v6.routers) || []) {
        if (!r.mac) continue;
        const k = i.id + '|' + r.ll, last = seen[k];
        const due = last == null || last > now || now - last >= RA_EVERY;
        next[k] = due ? (last == null || last > now ? now : now - ((now - last) % RA_EVERY)) : last;
        if (!due) continue;
        const tab = (all[d.id] ||= {}), e = tab[r.ll];
        if (!e || e.mac !== r.mac || e.i !== i.id) tab[r.ll] = { mac: r.mac, i: i.id, t: null, c: now, r: true };
        else e.r = true;
      }
    }
    if (Object.keys(next).length) ras[d.id] = next; else delete ras[d.id];
    const tab = all[d.id];
    if (!tab) continue;
    for (const [key, e] of Object.entries(tab)) {
      const i = d.ifaces.find((x) => x.id === e.i);
      if (!i || !i.rt || !i.rt.link || !i.rt.v6 || i.rt.v6.ll == null) { delete tab[key]; continue; }
      if (e.mac == null) { if (now - e.c >= ND_FAILED_KEEP) delete tab[key]; continue; }
      if (e.u != null) { if (now - e.u >= ND_DELAY) probe(state, d, i, tab, key, e, blocked); continue; }
      if (d.kind !== 'host' && now - (e.t ?? e.c) >= ND_STALE_KEEP) delete tab[key];
    }
    if (!Object.keys(tab).length) delete all[d.id];
  }
}

// ───────────────────────── 給指令與畫面用 ─────────────────────────

export function ndState(state, e) {
  if (e.mac == null) return 'INCMP';
  if (e.u != null) return state.clock - e.u < ND_DELAY ? 'DELAY' : 'PROBE';
  return e.t != null && state.clock - e.t < ND_REACHABLE ? 'REACH' : 'STALE';
}

/** 這台設備的鄰居快取：[{ key, ip, mac, iface, router, state, age（秒：距離上一次確認） }]，照位址排 */
export function ndRows(state, dev, ifId) {
  const tab = (state.dyn && state.dyn.nd6 && state.dyn.nd6[dev.id]) || {}, now = state.clock;
  return Object.entries(tab)
    .filter(([, e]) => !ifId || e.i === ifId)
    .map(([key, e]) => ({ key, ip: parseIp6(key), mac: e.mac, iface: e.i, router: !!e.r, state: ndState(state, e), age: Math.max(0, Math.floor(now - (e.t ?? e.c))) }))
    .sort((a, b) => (a.ip < b.ip ? -1 : a.ip > b.ip ? 1 : 0));
}

/** clear ipv6 neighbors / ip -6 neigh flush：整張清掉，或只清某個介面學到的。回傳清掉幾筆 */
export function clearNd(state, dev, ifId) {
  const tab = state.dyn && state.dyn.nd6 && state.dyn.nd6[dev.id];
  if (!tab) return 0;
  let n = 0;
  for (const [key, e] of Object.entries(tab)) if (!ifId || e.i === ifId) { delete tab[key]; n++; }
  if (!Object.keys(tab).length) delete state.dyn.nd6[dev.id];
  return n;
}
