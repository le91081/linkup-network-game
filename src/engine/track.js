// 物件追蹤 (track) 與 IP SLA
//
// track 物件把「某件事是不是正常」變成 Up / Down，給別的功能參考：
//   track 1 interface GigabitEthernet0/0/0 line-protocol    介面的線路協定
//   track 2 ip sla 1 reachability                             IP SLA 探測的結果
//   track 3 ip route 0.0.0.0 0.0.0.0 reachability             路由表裡有沒有這一條路由（每 15 秒看一次）
// 用的地方：HSRP / VRRP 的 track（Down 就把優先權扣掉一些，讓別台接手）、靜態路由的 track（Down 就把那條路由撤掉）。
// IP SLA 每隔 frequency 秒（預設 60）送一次 ICMP Echo。網路變了，要等到下一次探測才知道，所以切換不是即時的。
//
// 設定：d.track = { [n]: { type: 'iface', iface: 介面 id } | { type: 'sla', sla: n } | { type: 'route', net, bits } }
//       d.sla   = { [n]: { dst: 'A.B.C.D', src: 介面 id 或 '', freq: 秒, sched: 有沒有 ip sla schedule } }
// 狀態：state.dyn.sla['rt:設備/n'] = 路由追蹤上一次看到的結果 { ok, t0, last }
//       state.dyn.sla['設備/n']   = { ok, t0（排程開始）, last（上一次探測）, rtt, okN, failN, code }
//       state.dyn.track['設備/n'] = { up, n（變過幾次）, at（上次改變） }
import { longIf } from './ops.js';
import { fmtIp, fmtMask } from './ip.js';

export const SLA_FREQ = 60;
export const HSRP_HOLD = 10; // HSRP 的 holdtime：10 秒沒聽到 Active 的 Hello，Standby 才接手
export const TRACK_RT_FREQ = 15; // track timer ip route：路由每 15 秒看一次
export const FHRP_DEC = 10; // track 沒寫 decrement 時預設扣 10
export const slaKey = (d, n) => d.id + '/' + n;

/** FHRP 的協定、群組、preempt（VRRP 預設會搶回來，HSRP 與 GLBP 預設不會） */
export const fhrpProto = (v) => (v && v.proto === 'hsrp' ? 'hsrp' : v && v.proto === 'glbp' ? 'glbp' : 'vrrp');
export const fhrpGroup = (v) => (v && +v.group >= 0 && v.group !== '' && v.group != null ? +v.group : 1);
export const fhrpPreempt = (v) => (v && v.preempt != null ? !!v.preempt : fhrpProto(v) === 'vrrp');
/**
 * FHRP 的驗證：v.auth = { mode: 'text' | 'md5', key }，或 { mode: 'md5', chain: 'key chain 的名稱' }（用裡面第一把有 key-string 的）。
 * HSRP 沒有設定的時候是明文的 cisco（每一個 Hello 都帶著）；VRRP 與 GLBP 沒有設定就是沒有驗證。
 * 回傳 { mode, key, def（是預設值）, chain, bad（key chain 不存在或是空的）}，或 null
 */
export function fhrpAuth(d, v) {
  const a = v && v.auth;
  if (a && a.chain) { const k = (((d && d.keyChains) || {})[a.chain] || []).find((x) => x.str); return { mode: 'md5', chain: a.chain, key: k ? k.str : '', bad: !k }; }
  if (a && a.key) return { mode: a.mode === 'md5' ? 'md5' : 'text', key: String(a.key) };
  return fhrpProto(v) === 'hsrp' ? { mode: 'text', key: 'cisco', def: true } : null;
}
/** 兩台的驗證一不一樣：比這個字串（key chain 是空的那一台和誰都對不上） */
export const fhrpAuthSig = (d, v) => { const a = fhrpAuth(d, v); return !a ? '' : a.bad ? 'bad:' + d.id : a.mode + ':' + a.key; };
/**
 * FHRP 的計時器（秒，可以是小數）：HSRP / GLBP 的 hello 3、hold 10（standby <g> timers <hello> <hold>）；
 * VRRP 的通告間隔 1 秒（vrrp <g> timers advertise <秒>），三個間隔沒聽到 Master 就接手
 */
export function fhrpTimers(v) {
  if (fhrpProto(v) === 'vrrp') { const adv = v && +v.adv > 0 ? +v.adv : 1; return { hello: adv, hold: 3 * adv }; }
  const hello = v && +v.hello > 0 ? +v.hello : 3;
  return { hello, hold: v && +v.hold > 0 ? +v.hold : Math.max(HSRP_HOLD, 3 * hello) };
}
/** 計時器的寫法：整數秒，或 msec <毫秒> */
export const fhrpTimeText = (s) => (Number.isInteger(+s) ? String(+s) : `msec ${Math.round(+s * 1000)}`);

const ifLabelOf = (d, id) => { const i = d.ifaces.find((x) => x.id === id); return i ? longIf(i.label) : id; };

/** track 物件的說明文字（show track 的第二行、running-config 的寫法） */
export function trackText(d, t) {
  if (!t) return '';
  if (t.type === 'route') return `IP route ${fmtIp(t.net)} ${fmtMask(t.bits)} reachability`;
  return t.type === 'sla' ? `IP SLA ${t.sla} reachability` : `Interface ${ifLabelOf(d, t.iface)} line-protocol`;
}

/** 路由表裡追蹤的那一條（網段與長度要完全一樣） */
export const trackedRoute = (d, t) => ((d.rt && d.rt.routes) || []).find((r) => !r.bad && !(r.vrf || '') && r.net === t.net && r.bits === t.bits) || null;

/** track n 現在是 Up 還是 Down：{ up, why } */
export function trackUp(state, d, n) {
  const t = (d.track || {})[n];
  if (!t) return { up: false, why: `track ${n} 沒有定義`, missing: true };
  if (t.type === 'iface') {
    const i = d.ifaces.find((x) => x.id === t.iface);
    // 還是交換埠的實體埠（沒有第三層介面）：線有通、沒有 shutdown 就是 up
    const pc = !i && d.sw && d.sw.ports ? d.sw.ports[t.iface] : null;
    const up = i ? !!(i.rt && i.rt.link && i.rt.active !== false && !i.shut) : !!(pc && !pc.shut && state.rt && state.rt.links && state.rt.links[d.id + ':' + t.iface]);
    return { up, why: up ? '' : `${i ? longIf(i.label) : t.iface} 的線路協定 down` };
  }
  if (t.type === 'route') {
    const r = ((state.dyn && state.dyn.sla) || {})['rt:' + slaKey(d, n)];
    return { up: !!(r && r.ok), why: r && !r.ok ? `路由表裡沒有 ${fmtIp(t.net)}/${t.bits}` : '' };
  }
  const op = (d.sla || {})[t.sla];
  if (!op) return { up: false, why: `IP SLA ${t.sla} 沒有定義` };
  if (!op.sched) return { up: false, why: `IP SLA ${t.sla} 還沒有排程（ip sla schedule ${t.sla} life forever start-time now）` };
  const r = ((state.dyn && state.dyn.sla) || {})[slaKey(d, t.sla)];
  return { up: !!(r && r.ok), why: r && !r.ok ? `IP SLA ${t.sla} 探測 ${op.dst} 失敗（${r.code}）` : '' };
}

/** HSRP / VRRP 的 track：Down 的物件扣掉的優先權；shut：有一個 track … shutdown 的物件 Down（整組停下來，HSRP 才有） */
export function fhrpDecrement(state, d, v) {
  let total = 0;
  const down = [];
  let shut = null;
  for (const t of (v && v.track) || []) {
    if (trackUp(state, d, t.obj).up) continue;
    if (t.shut) { shut = t.obj; continue; }
    const dec = t.dec != null && t.dec !== '' ? +t.dec : FHRP_DEC;
    total += dec;
    down.push({ obj: t.obj, dec });
  }
  return { total, down, ...(shut != null ? { shut } : {}) };
}

/**
 * 依 frequency 的節拍執行 IP SLA。probe(d, op) 用目前的路由表真的送一次 ICMP Echo，回傳 { ok, rtt, code }。
 * 結果和上一次探測不同、而且這一刻已經過了下一個節拍：更新結果並回傳 true（呼叫的人要用新的結果重算路由）。
 * 還沒到下一個節拍：把那個時間點放進「收斂中」，時間到了才切換。
 */
export function slaTick(state, probe) {
  const dyn = state.dyn, now = state.clock, S = (dyn.sla ||= {}), down = state.down || {};
  const live = new Set();
  let flipped = false;
  for (const d of Object.values(state.devices)) {
    if (down[d.id]) continue; // 關機、重新開機：探測停止，開機後重新開始
    for (const [n, t] of Object.entries(d.track || {})) {
      if (t.type !== 'route') continue;
      const k = 'rt:' + slaKey(d, n), ok = !!trackedRoute(d, t), s = S[k];
      live.add(k);
      if (!s || dyn.boot) { S[k] = { ok, t0: now, last: now }; if (ok) flipped = true; continue; }
      const due = s.t0 + Math.floor((now - s.t0) / TRACK_RT_FREQ + 1e-9) * TRACK_RT_FREQ;
      if (due > s.last + 1e-9) { if (ok !== s.ok) flipped = true; Object.assign(s, { ok, last: due }); }
      else if (ok !== s.ok) state.rt.pending.push({ at: s.last + TRACK_RT_FREQ, dev: d.id, kind: 'sla', text: `${d.name}：track ${n} 下一次檢查路由 ${fmtIp(t.net)}/${t.bits}` });
    }
    for (const [n, op] of Object.entries(d.sla || {})) {
      if (!op.sched || !op.dst) continue;
      const k = slaKey(d, n), freq = +op.freq > 0 ? +op.freq : SLA_FREQ;
      live.add(k);
      const r = probe(d, op);
      let s = S[k];
      if (!s || dyn.boot) {
        S[k] = { ok: r.ok, t0: now, last: now, rtt: r.rtt, okN: r.ok ? 1 : 0, failN: r.ok ? 0 : 1, code: r.code };
        if (r.ok) flipped = true; // 第一次探測就通了：追蹤它的路由剛才是照「還沒有結果」算的，要用新的結果重算
        continue;
      }
      const due = s.t0 + Math.floor((now - s.t0) / freq + 1e-9) * freq; // 現在之前最近的一次探測
      if (due > s.last + 1e-9) {
        const runs = Math.max(1, Math.round((due - s.last) / freq));
        if (r.ok) s.okN += runs; else s.failN += runs;
        if (r.ok !== s.ok) flipped = true;
        Object.assign(s, { ok: r.ok, last: due, rtt: r.rtt, code: r.code });
      } else if (r.ok !== s.ok) {
        state.rt.pending.push({ at: s.last + freq, dev: d.id, kind: 'sla', text: `${d.name}：IP SLA ${n} 下一次探測 ${op.dst}` });
      }
    }
  }
  for (const k of Object.keys(S)) if (!live.has(k)) delete S[k];
  return flipped;
}

/** 記下 track 物件的改變（show track 的 changes 與 last change），並寫進設備的紀錄 */
export function trackTick(state, logEvent) {
  const T = (state.dyn.track ||= {}), live = new Set();
  for (const d of Object.values(state.devices)) {
    if ((state.down || {})[d.id]) continue;
    for (const [n, t] of Object.entries(d.track || {})) {
      const k = slaKey(d, n), up = trackUp(state, d, n).up;
      live.add(k);
      const rec = T[k];
      if (!rec) { T[k] = { up, n: 0, at: state.clock }; continue; }
      if (rec.up === up) continue;
      if (!state.dyn.boot) {
        const what = t.type === 'route' ? `ip route ${fmtIp(t.net)}/${t.bits} reachability` : t.type === 'sla' ? `ip sla ${t.sla} reachability` : `interface ${(d.ifaces.find((x) => x.id === t.iface) || { label: t.iface }).label} line-protocol`;
        logEvent(state, d, 6, 'TRACK-6-STATE', `${n} ${what} ${rec.up ? 'Up' : 'Down'} -> ${up ? 'Up' : 'Down'}`);
      }
      Object.assign(rec, { up, n: rec.n + 1, at: state.clock });
    }
  }
  for (const k of Object.keys(T)) if (!live.has(k)) delete T[k];
}

/** 誰在用這個 track 物件（show track 的 Tracked by） */
export function trackUsers(d, n) {
  const out = [];
  for (const r of d.routes || []) if (+r.track === +n) out.push('Static IP Routing 0');
  for (const i of d.ifaces) {
    const v = i.vrrp;
    if (v && v.on && [...(v.track || []), ...(v.proto === 'glbp' ? v.wtrack || [] : [])].some((t) => +t.obj === +n)) out.push(`${fhrpProto(v).toUpperCase()} ${longIf(i.label)} ${fhrpGroup(v)}`);
  }
  return [...new Set(out)];
}
