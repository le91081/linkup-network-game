// 電力備援：機房的設備有兩個電源供應器 (PSU)，分別接 A、B 兩路電（不同的 PDU / UPS / 電箱）
//
// d.psu = [{ on: 有沒有裝, feed: 'A' | 'B' | '' }]（沒有 d.psu 的設備當作一直有電，和以前一樣）
// state.feeds = { A: false } 代表 A 路斷電（故障演練或關卡劇本）
// 有電的 PSU 加起來供得起整台就運作（一般的設備一個就夠；GPU 伺服器四個裡要兩個）；不夠 → 設備關機（state.rt.off）
// 兩個 PSU 都接在同一路，看起來有備援，那一路一跳照樣全黑
//
// UPS：d.ups = { feed: 'A', ext: 外接電池組的數量 } 這台 UPS 供應 A 路（沒有 UPS 的那一路就是直接接市電）
// state.utility === false 代表市電中斷（state.utilityAt 是開始的時間；停電演練用 state.utilityEl 直接指定已經停了多久）：有 UPS 的那一路靠電池撐，沒有 UPS 的那一路馬上斷電
// 電池撐多久：電池的能量 (Wh) × 0.9（換流器的效率）÷ 這一路的負載 (W)。負載是接在這一路的每個電源供應器分到的耗電：
// 兩個 PSU 都有電時各分一半，另一路斷了就全部壓在這一路。負載超過 UPS 的額定瓦數就過載，直接停止輸出
//
// 機櫃的 PDU：state.racks[n].pdu = { A: { amps: 32 }, B: { amps: 32 } }（三相 415 V；沒有 pdu 的機櫃不檢查容量，和以前一樣）。
// 裝在這個機櫃的設備，電源線接 A 路就是接這個機櫃 A 路的 PDU。PDU 的負載超過額定，斷路器就跳脫：
// 接在上面的電源供應器全部沒電，負載壓到另一路（另一路可能跟著跳）。跳脫之後要有人把負載降下來、再把斷路器推回去
// （state.dyn.pduTrip['機櫃:A'] 記著；resetBreaker）。
// 耗電：GPU 伺服器閒置與訓練中差很多（drawOf）。

/** 有兩個電源槽的型號與 PSU 的料號 */
export const PSU_MODEL = {
  c9300: 'PWR-C1-715WAC', c9300u: 'PWR-C1-1100WAC', n93180: 'NXA-PAC-650W-PE', n9332: 'NXA-PAC-1100W-PE', n93180aci: 'NXA-PAC-650W-PE', n9332aci: 'NXA-PAC-1100W-PE', apic: 'UCSC-PSU1-770W', n9364: 'NXA-PAC-2KW-PE', n9332d: 'NXA-PAC-1500W-PE', c9800: 'C9800-AC-750W',
  fg100f: 'SP-FG100F-PS', rack1u: 'PSU 800W', esxi: 'PSU 800W', gpusrv: 'PSU 2800W Titanium', gpusrv8: 'PSU 2800W Titanium', stornode: 'PSU 1100W',
};
export const PSU_WATTS = { c9300: 715, c9300u: 1100, n93180: 650, n9332: 1100, n93180aci: 650, n9332aci: 1100, apic: 770, n9364: 2000, n9332d: 1500, c9800: 750, fg100f: 150, rack1u: 800, esxi: 800, gpusrv: 2800, gpusrv8: 2800, stornode: 1100 };
export const hasPsuSlots = (d) => !!PSU_MODEL[d.model];
/** 幾個電源槽：GPU 伺服器四個（2 + 2），其他兩個 */
export const psuSlots = (d) => (d && d.model === 'gpusrv8' ? 6 : d && d.model === 'gpusrv' ? 4 : 2);
/** GPU 伺服器：耗電看有沒有在跑訓練 */
export const isGpuSrv = (d) => !!d && (d.model === 'gpusrv' || d.model === 'gpusrv8');
export const newPsu = (d) => (psuSlots(d) >= 4
  ? Array.from({ length: psuSlots(d) }, (_, k) => ({ on: true, feed: k < psuSlots(d) / 2 ? 'A' : 'B' }))
  : [{ on: true, feed: 'A' }, { on: false, feed: '' }]);
export const FEEDS = ['A', 'B'];
/** 每台設備的耗電（W）。有兩個電源供應器時各分一半；只剩一個就全部壓在那一個上。GPU 伺服器是訓練中（滿載）的數字 */
export const DRAW = { c9300: 150, c9300u: 170, n93180: 220, n9332: 320, n93180aci: 220, n9332aci: 320, apic: 250, n9364: 810, n9332d: 640, c9800: 120, fg100f: 60, rack1u: 300, esxi: 380, gpusrv: 5200, gpusrv8: 8200, stornode: 520 };
/** GPU 伺服器沒有在跑訓練的時候 */
export const GPU_IDLE_W = 1600;
/** 每種 GPU 伺服器閒置時的耗電 */
export const IDLE_W = { gpusrv: GPU_IDLE_W, gpusrv8: 2400 };
const clkOf = (state, d) => (state && state.dyn && state.dyn.clk && state.dyn.clk[d.id]) || null;
/** 這台設備是不是還在開機（電剛回來、或剛按下電源） */
const bootingNow = (state, d) => { const c = clkOf(state, d); return !!(c && c.up != null); };
/** 剛才沒有電、或還在開機：工作還沒起來 */
const coldNow = (state, d) => { const c = clkOf(state, d); return !!(c && (c.up != null || c.off)); };
/** 這台設備運作起來之後的耗電：GPU 伺服器有訓練工作要跑（state.rdma 裡有它）就是滿載 */
export function fullDraw(state, d) {
  if (isGpuSrv(d)) return ((state && state.rdma) || []).some((f) => f && f.on !== false && (f.from === d.id || f.to === d.id)) ? DRAW[d.model] : IDLE_W[d.model];
  return DRAW[d.model] || 100;
}
/** 這台設備現在的耗電：GPU 伺服器剛通電、還在開機的時候工作還沒起來，是閒置的耗電 */
export const drawOf = (state, d) => (isGpuSrv(d) && coldNow(state, d) ? IDLE_W[d.model] : fullDraw(state, d));
/** 要幾個有電的電源供應器才供得起整台（照運作起來之後的耗電算：不夠的話不開機，免得一跑起來就斷電） */
export const psuNeed = (state, d) => Math.max(1, Math.ceil(fullDraw(state, d) / (PSU_WATTS[d.model] || Infinity)));

// ── 機櫃的 PDU ──
export const PDU_VOLTS = 415;
export const PDU_AMPS = [16, 32, 63];
/** 三相 PDU 的額定功率（W）：√3 × 線電壓 × 電流 */
export const pduWatts = (amps) => Math.round(1.732 * PDU_VOLTS * (+amps || 0));
export const pduKey = (rackId, f) => rackId + ':' + f;
// 三相 PDU 的插座：1 – 8 接 L1、9 – 16 接 L2、17 – 24 接 L3（415 V 的三相電，每一相對中性線是 415 ÷ √3 = 240 V）。電源供應器指定插在第幾個插座（psu.outlet）時，
// 每一相各自算電流：任何一相超過每相的額定，斷路器一樣跳（總負載可能還不到一半）。沒有指定插座的，當成平均分在三相上
export const OUTLETS = 24;
export const PHASES = ['L1', 'L2', 'L3'];
export const PHASE_V = 240;
export const phaseOf = (n) => PHASES[Math.min(2, Math.floor((Math.max(1, +n) - 1) / (OUTLETS / 3)))];
const amp = (w) => Math.round((w / PHASE_V) * 10) / 10;
const kw = (w) => (Math.round(w / 100) / 10).toFixed(1);
/** 把跳脫的斷路器推回去（負載還是太大的話，下一次計算會再跳） */
export function resetBreaker(state, rackId, f) {
  if (state.dyn && state.dyn.pduTrip) delete state.dyn.pduTrip[pduKey(rackId, f)];
}

const ups = (state, f) => Object.values(state.devices).find((d) => d.ups && d.ups.feed === f && !(state.down || {})[d.id]) || null;
export const upsWh = (spec, u) => spec.wh * (1 + (+u.ext || 0));

/**
 * 電力的狀態：
 *   feeds  每一路電：{ A: { up, src: 'utility' | 'battery' | 'none', ups, load, runtime（分鐘）, left（分鐘）, why } }
 *   pdus   每個機櫃的 PDU：{ '機櫃:A': { rack, feed, amps, cap, load, tripped, why } }
 * 先假設每一路都有電算負載，再把電池耗盡、過載、跳脫的拿掉重算（互相影響：一路沒電，負載都壓到另一路）。
 * opt.latch：斷路器跳脫要記下來（真正的計算才記；「如果停電會怎樣」的預估不記）
 * opt.full：每台都用運作起來之後的耗電算（還在開機的不打折）；opt.ignoreTrips：不看已經跳脫的斷路器 —— 問的是「設計上撐不撐得住」
 */
export function powerStatus(state, CATALOG, opt = {}) {
  const feeds = state.feeds || {}, out = {};
  const util = state.utility !== false, el = util ? 0 : state.utilityEl ?? Math.max(0, (state.clock || 0) - (state.utilityAt ?? state.clock ?? 0));
  // 斷掉的那一路就一直是斷的（記下斷掉的原因與當時的負載）；活著的那幾路再重算負載，直到不再有新的一路斷掉
  const dead = {};
  for (const f of FEEDS) if (feeds[f] === false) dead[f] = { up: false, src: 'none', ups: null, load: 0, runtime: null, left: null, why: `${f} 路斷電（PDU 或電箱跳脫）` };
  if (!util) for (const f of FEEDS) if (!dead[f] && !ups(state, f)) dead[f] = { up: false, src: 'none', ups: null, load: 0, runtime: null, left: null, why: `市電中斷，${f} 路沒有 UPS` };
  // 機櫃的 PDU 與已經跳脫的斷路器
  const pdus = {};
  for (const r of state.racks || []) {
    for (const f of FEEDS) {
      if (!r.pdu || !r.pdu[f]) continue;
      const amps = +r.pdu[f].amps || 32;
      pdus[pduKey(r.id, f)] = { rack: r.id, feed: f, amps, cap: pduWatts(amps), load: 0, ph: { L1: 0, L2: 0, L3: 0 }, outlets: [], explicit: false, tripped: false, why: '', name: `${r.name} 的 ${f} 路 PDU` };
    }
  }
  const latch = (opt.ignoreTrips ? null : state.dyn && state.dyn.pduTrip) || {};
  for (const [k, p] of Object.entries(pdus)) if (latch[k]) { p.tripped = true; p.why = latch[k].why || `${p.name} 的斷路器跳脫`; p.peak = latch[k].load; }
  const pduOf = (d, p) => { const k = d.rack ? pduKey(d.rack, p.feed) : null; return k && pdus[k] ? pdus[k] : null; };
  const livePsus = (d) => d.psu.filter((p) => { if (!p.on || !p.feed || dead[p.feed]) return false; const x = pduOf(d, p); return !(x && x.tripped); });
  for (let k = 0; k < 16; k++) {
    // 每一路的負載：每台設備的耗電平均分給它「還有電的那幾個電源供應器」；電源供應器不夠的設備整台關機，不耗電
    const load = Object.fromEntries(FEEDS.map((f) => [f, 0]));
    for (const p of Object.values(pdus)) { p.load = 0; p.ph = { L1: 0, L2: 0, L3: 0 }; p.outlets = []; }
    for (const d of Object.values(state.devices)) {
      // 關機的設備不耗電；還在開機的照樣在用電（計算時它被當成關機，但電源是開著的）
      if (!d.psu || ((state.down || {})[d.id] && !bootingNow(state, d))) continue;
      const live = livePsus(d), w = opt.full ? fullDraw(state, d) : drawOf(state, d);
      if (live.length < psuNeed(state, d)) continue;
      for (const p of live) {
        const share = w / live.length, x = pduOf(d, p);
        load[p.feed] += share;
        if (!x) continue;
        x.load += share;
        if (+p.outlet > 0) { x.explicit = true; x.ph[phaseOf(p.outlet)] += share; x.outlets.push({ dev: d.id, psu: d.psu.indexOf(p), outlet: +p.outlet, w: share }); } else for (const L of PHASES) x.ph[L] += share / 3;
      }
    }
    let changed = false;
    // PDU 的斷路器：負載超過額定就跳。一次跳最嚴重的那一個，再重算（負載會壓到另一路）
    // 每一相：有指定插座的 PDU 才逐相檢查（任何一相超過每相的額定電流就跳）
    const worstPh = (p) => (p.explicit ? PHASES.reduce((m, L) => (p.ph[L] > p.ph[m] ? L : m), 'L1') : null);
    const ratio = (p) => Math.max(p.load / p.cap, p.explicit ? p.ph[worstPh(p)] / PHASE_V / p.amps : 0);
    const over = Object.entries(pdus).filter(([, p]) => !p.tripped && ratio(p) > 1).sort((a, b) => ratio(b[1]) - ratio(a[1]))[0];
    if (over) {
      const [key, p] = over;
      p.tripped = true; p.peak = Math.round(p.load);
      const L = worstPh(p);
      p.why = p.load > p.cap ? `${p.name} 的斷路器跳脫：負載 ${kw(p.load)} kW，超過額定的 ${kw(p.cap)} kW（${p.amps} A）`
        : `${p.name} 的斷路器跳脫：${L} 相 ${amp(p.ph[L])} A，超過每相的 ${p.amps} A（${PHASES.filter((x) => x !== L).map((x) => `${x} ${amp(p.ph[x])} A`).join('、')}；總負載 ${kw(p.load)} kW，只有額定的 ${Math.round((p.load / p.cap) * 100)}%）—— 電源線都插在同一相的插座上`;
      p.phTrip = p.load > p.cap ? null : L;
      p.phPeak = p.explicit ? amp(p.ph[L]) : 0; // 跳脫那一刻最重的那一相（之後負載掉光，phA 會變成 0）
      p.phSnap = Object.fromEntries(PHASES.map((x) => [x, amp(p.ph[x])]));
      if (opt.latch && state.dyn) {
        (state.dyn.pduTrip ||= {})[key] = { at: state.clock || 0, why: p.why, load: p.peak };
        // 畫面上跳一則通知（一開場就跳著的不用）
        if (!state.dyn.boot && !(state.scriptNews || []).some((x) => x.text === p.why)) (state.scriptNews ||= []).push({ text: p.why, tone: 'bad' });
      }
      continue;
    }
    for (const f of FEEDS) {
      if (dead[f]) { out[f] = dead[f]; continue; }
      const u = ups(state, f), spec = u && CATALOG[u.model].ups;
      const o = (out[f] = { up: true, src: util ? 'utility' : 'battery', ups: u ? u.id : null, load: Math.round(load[f]), runtime: null, left: null, why: '' });
      if (u) o.runtime = load[f] > 0 ? Math.round((upsWh(spec, u.ups) * 0.9 * 60) / load[f] * 10) / 10 : Infinity;
      // 過載：市電正常時由市電供應（UPS 會叫，但不會斷電）；停電切到電池時撐不住，直接停止輸出
      if (u && load[f] > spec.watts && !util) { dead[f] = { ...o, up: false, src: 'none', why: `${u.name} 過載：停電時負載 ${Math.round(load[f])} W，超過額定的 ${spec.watts} W，切到電池就停止輸出` }; changed = true; continue; }
      if (u && load[f] > spec.watts) o.why = `${u.name} 過載（${Math.round(load[f])} W，額定 ${spec.watts} W）：市電一斷就撐不住`;
      if (util) continue;
      o.left = Math.round((o.runtime - el / 60) * 10) / 10;
      // 有沒有用完看沒有四捨五入的時間（畫面上寫「撐 10 分鐘」的，停電滿 10 分鐘的那一刻還在供電）
      if (el * load[f] >= upsWh(spec, u.ups) * 0.9 * 3600) { dead[f] = { ...o, up: false, src: 'none', why: `${u.name} 的電池用完了：負載 ${Math.round(load[f])} W 只撐 ${o.runtime} 分鐘` }; changed = true; }
    }
    if (!changed) break;
  }
  for (const f of FEEDS) if (dead[f]) out[f] = dead[f];
  for (const p of Object.values(pdus)) {
    p.load = Math.round(p.load); p.pct = p.cap ? Math.round((p.load / p.cap) * 100) : 0;
    p.phA = Object.fromEntries(PHASES.map((L) => [L, amp(p.ph[L])]));
    for (const o of p.outlets) o.a = amp(o.w);
  }
  return { feeds: out, pdus };
}
/**
 * 現在沒有電的設備（有電的電源供應器不夠）：{ 設備 id: true }。
 * 算開機時間之前就要知道（engine/ops.js）：斷電的設備電回來之後要重新開機。
 * 斷路器在這裡就要記下跳脫：這時候看到的是設備「還在跑」的耗電；等它們被當成斷電之後，耗電就降下來了
 */
export function powerOff(state, CATALOG) {
  const res = powerStatus(state, CATALOG, { latch: true }), out = {};
  const view = { ...state, rt: { ...(state.rt || {}), feeds: res.feeds, pdus: res.pdus } };
  for (const d of Object.values(state.devices)) {
    if (!d.psu || !d.psu.length) continue;
    if (psuState(view, d).filter((x) => x.ok).length < psuNeed(state, d)) out[d.id] = true;
  }
  return out;
}
/** 每一路電現在的狀態（見 powerStatus 的 feeds） */
export const feedStatus = (state, CATALOG) => powerStatus(state, CATALOG).feeds;

/** 如果現在停電：每一路會怎樣（給圖形介面預估：平常的負載會低估，因為另一路斷了負載會全部壓過來） */
export const outageProjection = (state, CATALOG) => feedStatus({ ...state, utility: false, utilityAt: state.clock }, CATALOG);

/**
 * 如果某一路斷電，機櫃的另一個 PDU 要扛多少：{ '機櫃:B': { load, cap, pct, trips } }（A 路斷電時看 B，反過來也算）。
 * 不看已經跳脫的斷路器（問的是「設計上撐不撐得住」）
 */
export function aloneProjection(state, CATALOG) {
  const out = {};
  for (const f of FEEDS) {
    const other = FEEDS.find((x) => x !== f);
    const r = powerStatus({ ...state, feeds: { ...(state.feeds || {}), [other]: false } }, CATALOG, { ignoreTrips: true, full: true });
    for (const [k, p] of Object.entries(r.pdus)) {
      if (p.feed !== f) continue;
      const load = p.tripped ? p.peak : p.load, phMax = p.explicit ? (p.tripped ? p.phPeak || 0 : Math.max(...Object.values(p.phA))) : 0;
      out[k] = { rack: p.rack, feed: f, cap: p.cap, load, pct: Math.max(Math.round((load / p.cap) * 100), p.explicit ? Math.round((phMax / p.amps) * 100) : 0), trips: p.tripped, phA: p.tripped && p.phSnap ? p.phSnap : p.phA, explicit: p.explicit, phTrip: p.phTrip || null };
    }
  }
  return out;
}

/** 每個 PSU 的狀態：{ ok, why } */
export function psuState(state, d) {
  const feeds = state.feeds || {};
  return (d.psu || []).map((p) => {
    if (!p.on) return { ok: false, present: false, why: '沒有安裝 (Not Present)' };
    if (!p.feed) return { ok: false, present: true, why: '有裝，但電源線沒有接' };
    const fs = (state.rt && state.rt.feeds) || null;
    if (fs && fs[p.feed] && !fs[p.feed].up) return { ok: false, present: true, why: fs[p.feed].why || `${p.feed} 路斷電` };
    if (feeds[p.feed] === false) return { ok: false, present: true, why: `${p.feed} 路斷電` };
    const pdu = d.rack && state.rt && state.rt.pdus ? state.rt.pdus[pduKey(d.rack, p.feed)] : null;
    if (pdu && pdu.tripped) return { ok: false, present: true, why: pdu.why };
    if (fs && fs[p.feed] && fs[p.feed].src === 'battery') return { ok: true, present: true, why: `接在 ${p.feed} 路（UPS 電池供電，還剩約 ${fs[p.feed].left} 分鐘）` };
    return { ok: true, present: true, why: `接在 ${p.feed} 路` };
  });
}

/** 在實體層之前呼叫：有電的電源供應器不夠的設備當作關機 */
export function prepPower(state, CATALOG) {
  const res = powerStatus(state, CATALOG, { latch: true });
  state.rt.feeds = res.feeds;
  state.rt.pdus = res.pdus;
  // 市電中斷：UPS 的電池用完的時間點（讓時間往前走時會重新計算）
  for (const [f, x] of Object.entries(state.rt.feeds)) if (x.src === 'battery' && x.left > 0) state.rt.pending.push({ at: (state.clock || 0) + x.left * 60, dev: x.ups, kind: 'power', text: `${f} 路的 UPS 電池即將耗盡` });
  for (const d of Object.values(state.devices)) {
    if (!d.psu || !d.psu.length) continue;
    const st = psuState(state, d);
    d.rt.psu = st;
    const okN = st.filter((x) => x.ok).length, need = psuNeed(state, d);
    if (okN >= need) continue;
    state.rt.off[d.id] = true;
    // 這一刻就斷電了：馬上記下來（不等下一次計算），之後電回來才知道要重新開機、開機時只用閒置的電
    const c = clkOf(state, d);
    if (c) { c.off = true; delete c.up; }
    const on = (d.psu || []).filter((p) => p.on && p.feed).map((p) => p.feed);
    // 每一路沒電的原因：機櫃的 PDU 跳脫、那一路斷電、UPS 沒電
    const whyOf = (f) => { const p = d.rack ? state.rt.pdus[pduKey(d.rack, f)] : null; return (p && p.tripped && p.why) || (state.rt.feeds[f] && state.rt.feeds[f].why) || `${f} 路斷電`; };
    const deadFeeds = [...new Set(st.map((x, n) => (!x.ok && d.psu[n].on && d.psu[n].feed ? d.psu[n].feed : null)).filter(Boolean))];
    const fw = (okN > 0 ? deadFeeds : [...new Set(on)]).map(whyOf);
    (state.rt.offWhy ||= {})[d.id] = okN > 0
      ? `${d.name} 沒有電：有電的電源供應器只剩 ${okN} 個（每個 ${PSU_WATTS[d.model]} W），撐不起整台的 ${fullDraw(state, d)} W，整台關機（${fw.join('；')}）`
      : `${d.name} 沒有電：${on.length ? `它的電源供應器都接在 ${[...new Set(on)].join('、')} 路，${fw.length > 1 ? '兩路都' : '這一路'}斷電了（${fw.join('；')}）` : '沒有任何接上電的電源供應器'}`;
  }
}

/** 只剩一個 PSU 在供電（沒有備援）：給圖形介面與 show 指令提醒用 */
export const singlePower = (state, d) => !!d.psu && psuState(state, d).filter((x) => x.ok).length === 1;
/** 電源供應器是不是接在不同的兩路 */
export const dualFed = (d) => !!d.psu && new Set(d.psu.filter((p) => p.on && p.feed).map((p) => p.feed)).size >= 2;

/** show environment power（Catalyst 9300 與 Nexus 的格式不同） */
export function envPowerLines(state, d) {
  if (!d.psu) return ['（這台沒有可以更換的電源供應器資訊）'];
  const st = psuState(state, d), pid = PSU_MODEL[d.model], w = PSU_WATTS[d.model];
  if (/^n9/.test(d.model)) {
    return ['Power Supply:', 'Voltage: 12 Volts', 'Power                              Actual        Actual        Total',
      'Supply    Model                    Output     Input    Capacity    Status', '                                   (Watts )     (Watts )     (Watts )',
      '-------  -------------------  -----------  -----------  -----------  --------------',
      ...st.map((x, n) => `${String(n + 1).padEnd(9)}${(x.present ? pid : '------------').padEnd(21)}${(x.ok ? '154 W' : '0 W').padStart(11)}  ${(x.ok ? '167 W' : '0 W').padStart(11)}  ${(x.present ? `${w} W` : '0 W').padStart(11)}     ${x.ok ? 'Ok' : x.present ? 'Shutdown' : 'Absent'}`),
      '', `Power Supply redundancy mode (configured)                PS-Redundant`, `Power Supply redundancy mode (operational)               ${st.filter((x) => x.ok).length >= 2 ? 'PS-Redundant' : 'Non-Redundant'}`];
  }
  return ['SW  PID                 Serial#     Status           Sys Pwr  PoE Pwr  Watts', '--  ------------------  ----------  ---------------  -------  -------  -----',
    ...st.map((x, n) => (x.present ? `1${'AB'[n]}  ${pid.padEnd(18)}  DCB2140G1L${n}  ${(x.ok ? 'OK' : 'No Input Power').padEnd(15)}  ${(x.ok ? 'Good' : 'Bad').padEnd(7)}  ${(x.ok ? 'Good' : 'Bad').padEnd(7)}  ${w}` : `1${'AB'[n]}  Not Present`)),
    '', `（${st.filter((x) => x.ok).length >= 2 ? '兩個電源都正常：任何一路斷電都撐得住' : '只剩一個電源供應器在供電：沒有備援'}）`];
}
