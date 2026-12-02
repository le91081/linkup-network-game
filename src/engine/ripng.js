// RIPng（RIP for IPv6，RFC 2080）：ipv6 router rip <名稱>，介面上 ipv6 rip <名稱> enable
//
// - 程序的名稱只在這台有意義（兩邊不必一樣）；沒有 network 敘述、沒有版本、沒有有類別的彙總
// - 鄰居用 link-local 位址（UDP 521，送到 FF02::9），路由的下一站是對方的 fe80::
// - metric 是跳數：IOS 送出直連網段時 metric 1，收到的那一台再加上介面的 metric-offset（預設 1）→ 隔一台的網段在路由表裡是 [120/2]。16 是到不了
// - 每 30 秒送一次更新；對方不見了（介面還亮著）要等 180 秒 (expire) 才放棄；holddown 是 0（馬上接受別條路），之後 120 秒 garbage collect
// - split horizon（預設開）、poison reverse（預設關：開了就把從那個介面學到的路以 16 送回去）
// - ipv6 rip <名稱> default-information originate：從這個介面多送一筆 ::/0；only：只送 ::/0（其他的都不送）
// - redistribute connected | static | eigrp <AS> | ospf <程序> [metric <n>]：connected / static 預設 metric 1，其他的要給 metric（沒給是 16，送不出去）
//
// d.ripng = { name, maxPaths, poison, noSplit, redist: [{ src, as, metric }] }
// 介面：i.ripng（程序名稱）、i.ripngDef = 'originate' | 'only'、i.ripngOffset（metric-offset）
// 執行期：d.rt.ripng = { name, ifs: { 介面: {...} }, srcs: [{ dev, iface, ip, since, last, stale }], db: { 'net/bits': {...} } }
import { fmtIp6, net6 } from './ip6.js';
import { l2Explore } from './sim/l2.js';

export const RIPNG_AD = 120, RIPNG_INF = 16, RIPNG_UPDATE = 30, RIPNG_EXPIRE = 180, RIPNG_GC = 120;
export const ripngOn = (d) => !!(d && d.ripng && d.ripng.name);
const ll = (i) => (i.rt && i.rt.v6 ? i.rt.v6.ll : null);
/** 這個介面有沒有跑 RIPng：路由器有 ipv6 unicast-routing、介面有 link-local、介面上 ipv6 rip <同一個名稱> enable */
export function ripngIf(d, i) {
  return ripngOn(d) && !!d.v6routing && !!i.rt && !!i.rt.link && ll(i) != null && i.ripng === d.ripng.name;
}
const offOf = (i) => Math.max(1, +i.ripngOffset || 1);
const pfx = (net, bits) => net + '/' + bits;
const up6 = (n) => fmtIp6(n).toUpperCase();

/** 算所有設備的 RIPng，放進 d.rt.routes6（OSPFv3 之後、EIGRP for IPv6 之前呼叫；有 redistribute eigrp 的話之後再算一次） */
export function computeRipng(state) {
  const now = state.clock, dyn = state.dyn, down = state.down || {};
  const srcT = (dyn.ripngSrc ||= {});
  for (const d of Object.values(state.devices)) if (d.rt) delete d.rt.ripng;
  const nodes = Object.values(state.devices).filter((d) => ripngOn(d) && d.rt && d.rt.routes6 && !down[d.id] && !(state.rt.off || {})[d.id]);
  if (!nodes.length) { for (const k of Object.keys(srcT)) delete srcT[k]; return; }
  const isNode = new Set(nodes.map((d) => d.id));
  for (const d of nodes) d.rt.ripng = { name: d.ripng.name, ifs: {}, srcs: [], db: {}, periodic: Math.floor(Math.max(0, now) / RIPNG_UPDATE) + 12 };
  const R = (d) => d.rt.ripng;
  // 1. 誰聽得到誰（x 從 j 送、d 在 i 收）
  const links = [], seen = new Set();
  for (const d of nodes) for (const i of d.ifaces) if (ripngIf(d, i)) R(d).ifs[i.id] = { def: i.ripngDef || null, offset: offOf(i) };
  for (const d of nodes) {
    for (const i of d.ifaces) {
      if (!R(d).ifs[i.id] || (i.bind && i.bind.t === 'loop')) continue;
      for (const e of l2Explore(state, d.id, i, { family: 6 })) {
        const x = state.devices[e.dev], j = e.iface;
        if (!x || x === d || !isNode.has(x.id) || !ripngIf(x, j)) continue;
        const k = `${x.id}/${j.id}>${d.id}/${i.id}`;
        seen.add(k);
        links.push({ k, d, i, x, j });
      }
    }
  }
  // 2. 計時：聽不到了（自己的介面還在）要等 expire（180 秒）才放棄；holddown 是 0
  const live = [];
  for (const p of links) {
    const rec = (srcT[p.k] ||= { since: dyn.boot ? -1e9 : now });
    rec.last = now; rec.ip = String(ll(p.j));
    live.push({ ...p, rec, stale: false });
  }
  for (const [k, rec] of Object.entries(srcT)) {
    if (seen.has(k)) continue;
    const cut = (s) => [s.slice(0, s.indexOf('/')), s.slice(s.indexOf('/') + 1)];
    const [from, to] = k.split('>'), [xd, xj] = cut(from), [dd, di] = cut(to);
    const d = state.devices[dd], x = state.devices[xd];
    const i = d && d.ifaces.find((y) => y.id === di), j = x && x.ifaces.find((y) => y.id === xj);
    if (!d || !x || !j || !isNode.has(dd) || !i || !ripngIf(d, i) || now >= rec.last + RIPNG_EXPIRE) { delete srcT[k]; continue; }
    state.rt.pending.push({ at: rec.last + RIPNG_EXPIRE, dev: d.id, kind: 'ripng', text: `${d.name}：${x.name} 的 RIPng 更新沒有再來，等 ${RIPNG_EXPIRE} 秒 (expire) 才會放棄它報的路` });
    live.push({ k, d, i, x, j, rec, stale: true, age: Math.floor(now - rec.last) });
  }
  // 3. 自己的網段：跑 RIPng 的介面（直連的前綴）與重分配
  const own = new Map();
  for (const d of nodes) {
    const m = new Map();
    for (const i of d.ifaces) {
      if (!R(d).ifs[i.id]) continue;
      for (const a of i.rt.v6.addrs) if (a.src !== 'dhcp6') m.set(pfx(net6(a.ip, a.bits), a.bits), { net: net6(a.ip, a.bits), bits: a.bits, metric: 1, conn: true, iface: i });
    }
    for (const r of d.ripng.redist || []) {
      const seed = r.metric != null ? +r.metric : r.src === 'static' || r.src === 'connected' ? 1 : RIPNG_INF;
      if (seed >= RIPNG_INF) continue;
      for (const x of d.rt.routes6 || []) {
        if (x.bad || x.null0) continue;
        const ok = r.src === 'static' ? x.type === 'S' && !x.nd : r.src === 'connected' ? x.type === 'C' && !x.onlink : r.src === 'eigrp' ? x.type === 'E' : r.src === 'ospf' ? x.type === 'O' : false;
        const key = pfx(x.net, x.bits);
        if (!ok || m.has(key)) continue;
        m.set(key, { net: x.net, bits: x.bits, metric: seed, redist: r.src });
      }
    }
    own.set(d.id, m);
  }
  // 4. 距離向量
  const table = new Map(nodes.map((d) => [d.id, new Map([...own.get(d.id)].map(([k, v]) => [k, { ...v, ifs: new Set() }]))]));
  const outOf = (x, j) => {
    const c = x.ripng, def = j.ripngDef;
    const zero = def ? [{ net: 0n, bits: 0, metric: 1 }] : [];
    if (def === 'only') return zero;
    const list = [...zero];
    for (const v of table.get(x.id).values()) {
      if (def && v.bits === 0) continue;
      const back = v.ifs.has(j.id) || (v.conn && v.iface === j);
      if (back && !c.noSplit) { if (c.poison && !v.conn) list.push({ net: v.net, bits: v.bits, metric: RIPNG_INF, poison: true }); continue; }
      if (v.metric >= RIPNG_INF) continue;
      list.push({ net: v.net, bits: v.bits, metric: v.metric });
    }
    return list;
  };
  let cand = new Map();
  for (let round = 0; round < 40; round++) {
    cand = new Map(nodes.map((d) => [d.id, new Map()]));
    for (const p of live) {
      const src = p.stale ? (p.rec.snap || []).map((v) => ({ ...v, net: BigInt(v.net) })) : outOf(p.x, p.j);
      const c = cand.get(p.d.id), via = p.stale ? BigInt(p.rec.ip) : ll(p.j);
      for (const v of src) {
        const m = Math.min(RIPNG_INF, v.metric + offOf(p.i));
        if (m >= RIPNG_INF) continue;
        const key = pfx(v.net, v.bits);
        (c.get(key) || c.set(key, []).get(key)).push({ net: v.net, bits: v.bits, metric: m, via, iface: p.i, from: p.x.id, stale: p.stale, age: p.stale ? p.age : Math.floor(now - Math.max(p.rec.since, now - RIPNG_UPDATE)) % RIPNG_UPDATE });
      }
    }
    let changed = false;
    for (const d of nodes) {
      const mine = own.get(d.id), max = Math.max(1, +d.ripng.maxPaths || 16);
      const next = new Map([...mine].map(([k, v]) => [k, { ...v, ifs: new Set() }]));
      for (const [key, list] of cand.get(d.id)) {
        if (next.has(key)) continue;
        const best = Math.min(...list.map((x) => x.metric));
        const use = list.filter((x) => x.metric === best).slice(0, max);
        next.set(key, { net: use[0].net, bits: use[0].bits, metric: best, ifs: new Set(use.map((x) => x.iface.id)), use });
      }
      const old = table.get(d.id);
      if (old.size !== next.size || [...next].some(([k, v]) => { const o = old.get(k); return !o || o.metric !== v.metric || [...v.ifs].join() !== [...o.ifs].join(); })) changed = true;
      table.set(d.id, next);
    }
    if (!changed) break;
  }
  for (const p of live) if (!p.stale) p.rec.snap = outOf(p.x, p.j).map((v) => ({ net: String(v.net), bits: v.bits, metric: v.metric }));
  // 5. 資料庫與路由表
  for (const d of nodes) {
    const r = R(d), R6 = d.rt.routes6;
    for (const p of live) if (p.d === d) r.srcs.push({ dev: p.x.id, iface: p.i.id, ip: p.stale ? BigInt(p.rec.ip) : ll(p.j), since: p.rec.since, last: p.rec.last, stale: p.stale });
    for (const [key, v] of table.get(d.id)) {
      r.db[key] = { net: v.net, bits: v.bits, metric: v.metric, conn: !!v.conn, redist: v.redist, iface: v.iface, use: v.use || [] };
      if (!v.use) continue;
      if (R6.some((x) => x.type === 'C' && x.net === v.net && x.bits === v.bits)) continue;
      for (const x of v.use) R6.push({ net: x.net, bits: x.bits, via: x.via, iface: x.iface, type: 'R', ad: RIPNG_AD, metric: v.metric, ripAge: x.age, ...(x.stale ? { staleNbr: true } : {}) });
    }
  }
}

/** show ipv6 rip [名稱] */
export function ripngLines(state, d, longIf) {
  const c = d.ripng, r = d.rt && d.rt.ripng;
  if (!c) return ['% RIPng 沒有在這台設備上執行（ipv6 router rip <名稱>）'];
  const ifs = r ? Object.keys(r.ifs) : [];
  const red = (c.redist || []).map((x) => x.src + (x.as != null ? ' ' + x.as : ''));
  const due = RIPNG_UPDATE - (Math.floor(Math.max(0, state.clock)) % RIPNG_UPDATE);
  return [`RIP VRF "Default VRF", port 521, multicast-group FF02::9, pid 371`, `RIP process "${c.name}", port 521, multicast-group FF02::9, pid 371`,
    `     Administrative distance is ${RIPNG_AD}. Maximum paths is ${+c.maxPaths || 16}`,
    `     Updates every ${RIPNG_UPDATE} seconds, expire after ${RIPNG_EXPIRE}`, `     Holddown lasts 0 seconds, garbage collect after ${RIPNG_GC}`,
    `     Split horizon is ${c.noSplit ? 'off' : 'on'}; poison reverse is ${c.poison ? 'on' : 'off'}`,
    `     Default routes are ${d.ifaces.some((i) => i.ripngDef && ifs.includes(i.id)) ? 'generated' : 'not generated'}`,
    `     Periodic updates ${r ? r.periodic : 0}, trigger updates ${r ? Math.min(9, r.srcs.length) : 0}`, `     Full Advertisement 0, Delayed Events 0`, `     Next update due in ${due} seconds`,
    '  Interfaces:', ...(ifs.length ? ifs.map((id) => `    ${longIf((d.ifaces.find((i) => i.id === id) || { label: id }).label)}`) : ['    None']),
    '  Redistribution:', red.length ? `    Redistributing protocol ${red.join(', ')}` : '    None'];
}

/** show ipv6 rip database */
export function ripngDbLines(state, d, longIf) {
  const r = d.rt && d.rt.ripng;
  if (!r) return d.ripng ? ['（RIPng 還沒有在任何介面上執行：介面上 ipv6 rip <名稱> enable）'] : ['% RIPng 沒有在這台設備上執行（ipv6 router rip <名稱>）'];
  const o = [`RIP VRF "Default VRF", local RIB`, `RIP process "${r.name}", local RIB`];
  const rows = Object.values(r.db).sort((a, b) => (a.net < b.net ? -1 : a.net > b.net ? 1 : a.bits - b.bits));
  for (const v of rows) {
    if (v.conn || v.redist) continue; // 自己的網段不在 local RIB 裡
    o.push(` ${up6(v.net)}/${v.bits}, metric ${v.metric}, installed`);
    for (const x of v.use) o.push(`     ${longIf(x.iface.label)}/${up6(x.via)}, expires in ${x.stale ? Math.max(0, RIPNG_EXPIRE - (state.clock - (r.srcs.find((s) => s.dev === x.from) || {}).last || 0)) | 0 : RIPNG_EXPIRE - (x.age || 0)} secs`);
  }
  return o.length > 2 ? o : [...o, '（沒有從鄰居學到任何路）'];
}

/** show ipv6 rip next-hops */
export function ripngHopLines(state, d, longIf) {
  const r = d.rt && d.rt.ripng;
  if (!r) return ['% RIPng 沒有在這台設備上執行'];
  const by = new Map();
  for (const v of Object.values(r.db)) for (const x of v.use) { const k = `${up6(x.via)}/${longIf(x.iface.label)}`; by.set(k, (by.get(k) || 0) + 1); }
  return [` RIP process "${r.name}", Next Hops`, ...[...by].map(([k, n]) => `  ${k} [${n} path${n > 1 ? 's' : ''}]`)];
}
