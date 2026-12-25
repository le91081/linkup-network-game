// NX-OS 的排程（feature scheduler）：到了時間，設備自己執行一串 CLI 指令
//
//   feature scheduler
//   scheduler logfile size <16-1024>                       紀錄檔的大小（KB）
//   scheduler job name <名稱>                               底下每一行是要執行的指令，一行可以用「 ;」隔開好幾個
//   scheduler schedule name <名稱>
//     job name <名稱>                                       一個排程可以放好幾個工作
//     time daily <HH:MM>
//     time weekly [[<星期>:]<HH>:]<MM>                      星期是 1（星期日）– 7，或 Sun、Mon…
//     time monthly [[<日>:]<HH>:]<MM>                       29 – 31 是「那個月的最後一天」
//     time start now repeat <間隔>                          間隔是 [[<天>:]<時>:]<分>
//     time start {+<多久之後> | <時間>} [repeat <間隔>]      時間是 [[[[<年>:]<月>:]<日>:]<時>:]<分>
//
// 照 Cisco Nexus 9000 NX-OS System Management Configuration Guide 10.2(x)（Configuring the Scheduler）：
//   - 沒有預設的時間：排程只有工作、沒有設時間的話，永遠不會執行
//   - 工作是「不互動」執行的：會停下來問問題的指令（copy 沒寫 vrf、scp 要密碼、write erase、reload）不能放進去
//   - 工作定義好之後不能改內容：no scheduler job name 刪掉再重建
//   - 時間看設備自己的時鐘（時鐘錯了，排程就在錯的時間跑）
// 設定：d.sched = { size, jobs: { 名稱: [一行一行] }, plans: { 名稱: { jobs: [名稱], time, user } } }
//   time = { t: 'daily', h, m } | { t: 'weekly', dow, h, m } | { t: 'monthly', dm, h, m } | { t: 'start', at（設備的當地時間，毫秒）, every（秒，0 是只跑一次） }
// 執行期：state.dyn.sched[設備] = { plans: { 名稱: { sig, at, boot, last, done, count, st } }, log: [{ job, plan, user, at, rc, out }] }
// 沒有做的：scheduler aaa-authentication（TACACS+ / RADIUS 登入的人建立工作要先給密碼）、supervisor 切換。
import { isNexus } from './mtu.js';
import { deviceTime } from './ops.js';

let runner = null;
/** ios.js 載入時把「在這台設備上不互動地執行一串 CLI」的函式交進來（避免互相 import） */
export const setSchedRunner = (fn) => { runner = fn; };

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n) => String(n).padStart(2, '0');
const MIN = 60000, HOUR = 3600000, DAYMS = 86400000;
export const schedOn = (d) => !!(d && d.features && d.features.scheduler);
/** 設備自己的時鐘現在幾點（當地時間，毫秒） */
export const localMs = (state, d) => { const t = deviceTime(state, d); return Math.round(t.ms + t.tz.off * HOUR); };
/** Fri Jan  2 01:00:00 2026 */
export function nxDate(ms) {
  const x = new Date(ms);
  return `${DAY[x.getUTCDay()]} ${MON[x.getUTCMonth()]} ${String(x.getUTCDate()).padStart(2)} ${two(x.getUTCHours())}:${two(x.getUTCMinutes())}:${two(x.getUTCSeconds())} ${x.getUTCFullYear()}`;
}
/** $(TIMESTAMP)：2026-01-05-02.00.00 */
export function nxStamp(ms) {
  const x = new Date(ms);
  return `${x.getUTCFullYear()}-${two(x.getUTCMonth() + 1)}-${two(x.getUTCDate())}-${two(x.getUTCHours())}.${two(x.getUTCMinutes())}.${two(x.getUTCSeconds())}`;
}
/** NX-OS 的 CLI 變數：$(SWITCHNAME)、$(TIMESTAMP) 與 cli var name 自己訂的。不認得的原樣留著 */
export const nxExpand = (text, vars) => String(text).replace(/\$\(([\w.-]+)\)/g, (m, n) => (vars && n in vars ? vars[n] : m));
/** 一行裡用「;」隔開的好幾個指令（引號裡的不算） */
export function nxSplit(line) {
  const out = [];
  let cur = '', q = '';
  for (const ch of String(line)) {
    if (q) { if (ch === q) q = ''; cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === ';') { out.push(cur); cur = ''; } else cur += ch;
  }
  return [...out, cur].map((x) => x.trim()).filter(Boolean);
}

// ───────────────────────── 時間 ─────────────────────────

const lastDay = (y, mo) => new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
/** from（當地時間，毫秒）之後的下一次。沒有下一次是 Infinity */
export function nextRun(time, from) {
  if (!time) return Infinity;
  if (time.t === 'start') {
    if (from < time.at) return time.at;
    if (!(time.every > 0)) return Infinity;
    const per = time.every * 1000;
    return time.at + (Math.floor((from - time.at) / per) + 1) * per;
  }
  const x = new Date(from), y = x.getUTCFullYear(), mo = x.getUTCMonth();
  const at = time.h * HOUR + time.m * MIN;
  if (time.t === 'monthly') {
    for (let k = 0; k < 14; k++) {
      const day = Math.min(time.dm, lastDay(y, mo + k)), c = Date.UTC(y, mo + k, day) + at;
      if (c > from) return c;
    }
    return Infinity;
  }
  const day0 = Date.UTC(y, mo, x.getUTCDate());
  for (let k = 0; k < 9; k++) {
    const c = day0 + k * DAYMS + at;
    if (c > from && (time.t === 'daily' || new Date(c).getUTCDay() + 1 === time.dow)) return c;
  }
  return Infinity;
}
/** 間隔 [[天:]時:]分 → 秒；格式不對是 null */
function parseGap(s) {
  const w = String(s).split(':');
  if (w.length > 3 || w.some((x) => !/^\d+$/.test(x) && x !== '')) return null;
  const [m, h = 0, dd = 0] = w.map((x) => +x || 0).reverse();
  return (dd * 24 * 60 + h * 60 + m) * 60;
}
const BAD_TIME = '% Invalid time specification';
const hm = (h, m) => h >= 0 && h <= 23 && m >= 0 && m <= 59;
/** time … 後面的字 → { time } 或 { err } */
export function parseTime(text, now) {
  const w = String(text).trim().split(/\s+/), k = (w[0] || '').toLowerCase();
  const bad = (why) => ({ err: `${BAD_TIME}（${why}）` });
  if (k && 'daily'.startsWith(k)) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(w[1] || '');
    if (!m || w.length !== 2 || !hm(+m[1], +m[2])) return bad('time daily <HH:MM>，例如 time daily 02:00');
    return { time: { t: 'daily', h: +m[1], m: +m[2] } };
  }
  if (k && ('weekly'.startsWith(k) || 'monthly'.startsWith(k))) {
    const wk = 'weekly'.startsWith(k), p = String(w[1] || '').split(':');
    if (w.length !== 2 || p.length > 3 || !p.every(Boolean)) return bad(wk ? 'time weekly [[<星期>:]<HH>:]<MM>，例如 time weekly Sun:02:00' : 'time monthly [[<日>:]<HH>:]<MM>，例如 time monthly 1:02:00');
    const [mm, hh = '0', dd = '1'] = p.reverse();
    if (!/^\d+$/.test(mm) || !/^\d+$/.test(hh) || !hm(+hh, +mm)) return bad('時間要是 00:00 – 23:59');
    if (wk) {
      const n = /^[1-7]$/.test(dd) ? +dd : DAY.findIndex((x) => x.toLowerCase() === dd.toLowerCase().slice(0, 3)) + 1;
      return n ? { time: { t: 'weekly', dow: n, h: +hh, m: +mm } } : bad('星期是 1（星期日）– 7，或 Sun、Mon、Tue、Wed、Thu、Fri、Sat');
    }
    return /^\d+$/.test(dd) && +dd >= 1 && +dd <= 31 ? { time: { t: 'monthly', dm: +dd, h: +hh, m: +mm } } : bad('日期是 1 – 31');
  }
  if (k && 'start'.startsWith(k)) {
    const rep = w[2] && w[2].length >= 3 && 'repeat'.startsWith(w[2].toLowerCase());
    if (!w[1] || (w.length > 2 && !rep) || (rep && !w[3]) || w.length > 4) return bad('time start now repeat <間隔>，或 time start {+<多久之後> | <時間>} [repeat <間隔>]');
    const every = rep ? parseGap(w[3]) : 0;
    if (every == null || (rep && every < 60)) return bad('repeat 的間隔是 [[<天>:]<時>:]<分>，最少一分鐘，例如 repeat 0:0:5');
    const v = w[1].toLowerCase();
    if (v === 'now') return rep ? { time: { t: 'start', at: now, every } } : { err: `% Incomplete command（now 後面要接 repeat <間隔>；只想跑一次的話用 time start +00:01：一分鐘之後跑一次）` };
    if (v[0] === '+') { const g = parseGap(v.slice(1)); return g == null || !g ? bad('+[[<天>:]<時>:]<分>，例如 +00:01 是一分鐘之後') : { time: { t: 'start', at: now + g * 1000, every } }; }
    // 時間寫幾段都可以，沒寫的用今天的：[[[[yyyy:]mmm:]dd:]HH:]MM
    const p = v.split(':').reverse(), x = new Date(now);
    if (p.length > 5 || p.length < 2) return bad('時間是 [[[[<年>:]<月>:]<日>:]<時>:]<分>，例如 23:00');
    const mon = p[3] == null ? x.getUTCMonth() : /^\d+$/.test(p[3]) ? +p[3] - 1 : MON.findIndex((q) => q.toLowerCase() === p[3].slice(0, 3));
    const at = Date.UTC(p[4] == null ? x.getUTCFullYear() : +p[4], mon, p[2] == null ? x.getUTCDate() : +p[2], +p[1], +p[0]);
    if (!hm(+p[1], +p[0]) || mon < 0 || mon > 11 || !isFinite(at)) return bad('時間是 [[[[<年>:]<月>:]<日>:]<時>:]<分>，例如 23:00');
    return { time: { t: 'start', at, every }, ...(at < now ? { past: true } : {}) };
  }
  return bad('time daily | weekly | monthly | start …');
}
/** 設定檔裡的寫法 */
export function timeText(t) {
  if (t.t === 'daily') return `time daily ${two(t.h)}:${two(t.m)}`;
  if (t.t === 'weekly') return `time weekly ${t.dow}:${two(t.h)}:${two(t.m)}`;
  if (t.t === 'monthly') return `time monthly ${t.dm}:${two(t.h)}:${two(t.m)}`;
  const x = new Date(t.at);
  return `time start ${x.getUTCFullYear()}:${MON[x.getUTCMonth()]}:${two(x.getUTCDate())}:${two(x.getUTCHours())}:${two(x.getUTCMinutes())}${t.every ? ` repeat ${gapText(t.every)}` : ''}`;
}
const gapText = (s) => `${Math.floor(s / 86400)}:${Math.floor((s % 86400) / 3600)}:${Math.floor((s % 3600) / 60)}`;
/** show scheduler schedule 的 Schedule Type */
function typeText(t) {
  if (!t) return 'None';
  const at = `at ${t.h} Hrs ${t.m} Mins`;
  if (t.t === 'daily') return `Run every day ${at}`;
  if (t.t === 'weekly') return `Run on every ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][t.dow - 1]} ${at}`;
  if (t.t === 'monthly') return `Run on ${t.dm} of every month ${at}`;
  return t.every ? `Run every ${Math.floor(t.every / 86400)} Days ${Math.floor((t.every % 86400) / 3600)} Hrs ${Math.floor((t.every % 3600) / 60)} Mins` : 'Run once';
}

// ───────────────────────── 執行 ─────────────────────────

const rtOf = (state, d) => { const r = ((state.dyn.sched ||= {})[d.id] ||= {}); r.plans ||= {}; r.log ||= []; return r; };
/** 關卡與畫面用：這台設備的排程跑過的紀錄 */
export const schedLog = (state, d) => (((state.dyn || {}).sched || {})[d.id] || {}).log || [];
export const planRt = (state, d, name) => ((((state.dyn || {}).sched || {})[d.id] || {}).plans || {})[name] || null;
const sigOf = (t) => JSON.stringify(t || null);
const LOG_KEEP = 40, CATCH_UP = 5;

/**
 * 每次重新計算之後：時間到了的排程排進 state.dyn.schedQ（真正執行在 schedDrain：指令可能改設定，要在這一輪算完之後）。
 * 時鐘被往回調、往前跳（NTP 對時、clock set）的那一段不補跑。
 * 不放進 rt.pending：那是「網路還在收斂」的計時，每天跑一次的排程不算
 */
export function schedTick(state, boot) {
  const dyn = state.dyn, off = (id) => (state.down || {})[id] || ((state.rt || {}).off || {})[id] || ((state.rt || {}).booting || {})[id] > 0;
  for (const d of Object.values(state.devices)) {
    if (!schedOn(d) || !d.sched || !isNexus(d)) { if (dyn.sched && dyn.sched[d.id]) dyn.sched[d.id].plans = {}; continue; }
    const R = rtOf(state, d), now = localMs(state, d), bootAt = ((dyn.clk || {})[d.id] || {}).boot;
    for (const n of Object.keys(R.plans)) if (!(d.sched.plans || {})[n]) delete R.plans[n];
    for (const [name, p] of Object.entries(d.sched.plans || {})) {
      const sig = sigOf(p.time);
      const r = (R.plans[name] ||= { sig, at: now, sim: state.clock, boot: bootAt, count: 0, st: {} });
      if (off(d.id)) { r.at = null; continue; }
      if (r.at == null || r.boot !== bootAt || r.sig !== sig || boot) { Object.assign(r, { at: r.sig === sig && r.boot === bootAt && r.at != null ? r.at : now, sim: state.clock, boot: bootAt, sig }); if (boot) continue; }
      const jumped = Math.abs((now - r.at) - (state.clock - r.sim) * 1000) > 30000;
      if (jumped) Object.assign(r, { at: now, sim: state.clock });
      const jobs = (p.jobs || []).filter((j) => ((d.sched.jobs || {})[j] || []).length);
      if (!p.time) { Object.assign(r, { at: now, sim: state.clock }); continue; }
      const due = [];
      for (let t = nextRun(p.time, r.at); t <= now && due.length < 400; t = nextRun(p.time, t)) due.push(t);
      // time start 的排程先設時間、後放工作也可以：有工作了才算數
      if (due.length && !jobs.length && p.time.t === 'start') continue;
      Object.assign(r, { at: now, sim: state.clock });
      if (jobs.length) for (const when of due.slice(-CATCH_UP)) (dyn.schedQ ||= []).push({ dev: d.id, plan: name, when });
    }
  }
}

/** 執行排隊中的工作。回傳有沒有跑過任何一個（有的話設定可能變了，要再算一次） */
export function schedDrain(state) {
  const q = state.dyn.schedQ;
  delete state.dyn.schedQ;
  if (!q || !q.length || !runner) return false;
  let ran = false;
  for (const e of q) {
    const d = state.devices[e.dev], p = d && ((d.sched || {}).plans || {})[e.plan];
    if (!p) continue;
    const R = rtOf(state, d), r = (R.plans[e.plan] ||= { sig: sigOf(p.time), at: e.when, sim: state.clock, count: 0, st: {} });
    let t = e.when;
    r.last = e.when;
    r.count = (r.count || 0) + 1;
    r.st = {};
    for (const job of p.jobs || []) {
      const lines = ((d.sched || {}).jobs || {})[job];
      if (!lines || !lines.length) continue;
      const res = runner(state, d, p.user || 'admin', lines.flatMap(nxSplit), t);
      t += Math.max(1, Math.round(res.secs || 0)) * 1000;
      r.st[job] = res.ok ? 0 : 1;
      R.log.push({ job, plan: e.plan, user: p.user || 'admin', at: t, clock: state.clock, rc: res.ok ? 0 : 1, out: res.out });
      if (R.log.length > LOG_KEEP) R.log.shift();
      ran = true;
    }
    r.done = t;
  }
  return ran;
}

/** 指令算不算成功：停下來問問題、印出錯誤，或 copy 沒有印 Copy complete 都是失敗 */
export function cmdFailed(cmd, out, asking) {
  if (asking) return true;
  if (/^copy\b/i.test(cmd)) return !out.some((l) => /^Copy complete/.test(l));
  return out.some((l) => /^(%|ERROR|Error:|Traceback)/.test(l) && !/^%\d{4}/.test(l));
}

// ───────────────────────── 設定指令 ─────────────────────────

/** config 模式的 scheduler …；submode：schedjob（每一行都是工作的內容）、schedplan */
export function schedCommands({ dev, err, S, getState, enter, who }) {
  const need = () => (!isNexus(dev()) ? err('% Invalid input detected：這是 NX-OS 的指令（Nexus）。IOS XE 的定時執行是 kron 或 EEM 的 timer cron') : !schedOn(dev()) ? err("% Invalid command at '^' marker.（先啟用 feature scheduler）") : null);
  const cfg = () => { const s = (dev().sched ||= {}); s.jobs ||= {}; s.plans ||= {}; return s; };
  const nameOk = (n) => /^[\w.-]{1,31}$/.test(n);
  return {
    config: [
      ['scheduler logfile size <n>', ([n]) => { const e = need(); if (e) return e; if (!/^\d+$/.test(n) || +n < 16 || +n > 1024) return err('% Invalid number, range is (16:1024)'); if (+n === 16) delete cfg().size; else cfg().size = +n; return undefined; }],
      ['no scheduler logfile size [...]', () => { const e = need(); if (e) return e; delete cfg().size; return undefined; }],
      ['scheduler job name <name>', ([n]) => {
        const e = need(); if (e) return e;
        if (!nameOk(n)) return err('% 工作的名稱最多 31 個字（英文、數字、-、_）');
        const c = cfg(), had = (c.jobs[n] || []).length > 0;
        c.jobs[n] ||= [];
        enter('schedjob', { name: n, frozen: had });
        return undefined;
      }],
      ['no scheduler job name <name>', ([n]) => { const e = need(); if (e) return e; if (!cfg().jobs[n]) return err(`% Job ${n} does not exist`); delete cfg().jobs[n]; return undefined; }],
      ['scheduler schedule name <name>', ([n]) => {
        const e = need(); if (e) return e;
        if (!nameOk(n)) return err('% 排程的名稱最多 31 個字（英文、數字、-、_）');
        cfg().plans[n] ||= { jobs: [], time: null, user: (who && who.user) || 'admin' };
        enter('schedplan', n);
        return undefined;
      }],
      ['no scheduler schedule name <name>', ([n]) => { const e = need(); if (e) return e; if (!cfg().plans[n]) return err(`% Schedule ${n} does not exist`); delete cfg().plans[n]; return undefined; }],
      ['scheduler aaa-authentication [...]', () => { const e = need(); if (e) return e; return err('% 這個模擬沒有做 scheduler aaa-authentication：它是給用 TACACS+ / RADIUS 登入的人建立工作時用的（本機帳號不需要）'); }],
    ],
    /** 工作的內容：除了 exit、end、no …，每一行都原樣記下來。回傳錯誤或 undefined */
    jobLine(text) {
      const c = cfg(), j = S.cur;
      if (!c.jobs[j.name]) c.jobs[j.name] = [];
      if (j.frozen) return err(`% 工作 ${j.name} 已經定義過了，內容不能修改：先 no scheduler job name ${j.name} 刪掉，再重新建立（排程裡的 job name 不用動）`);
      c.jobs[j.name].push(text.trim());
      return undefined;
    },
    plan: [
      ['job name <name>', ([n]) => { const p = cfg().plans[S.cur]; if (!p.jobs.includes(n)) p.jobs.push(n); return cfg().jobs[n] ? undefined : [`（還沒有叫 ${n} 的工作：scheduler job name ${n} 建立之後才會執行）`]; }],
      ['no job name <name>', ([n]) => { const p = cfg().plans[S.cur]; if (!p.jobs.includes(n)) return err(`% Job ${n} is not configured in this schedule`); p.jobs = p.jobs.filter((x) => x !== n); return undefined; }],
      ['no time [...]', () => { cfg().plans[S.cur].time = null; }],
      ['time <...>', ([t]) => {
        const st = getState(), d = dev(), now = localMs(st, d), r = parseTime(t, now);
        if (r.err) return err(r.err);
        const p = cfg().plans[S.cur];
        p.time = r.time;
        if (st.dyn) {
          // time start now：從這一刻開始，第一次馬上就跑
          const R = rtOf(st, d);
          R.plans[S.cur] = { sig: sigOf(p.time), at: r.time.t === 'start' && r.time.at === now ? now - 1 : now, sim: st.clock || 0, boot: ((st.dyn.clk || {})[d.id] || {}).boot, count: 0, st: {} };
        }
        if (r.time.t !== 'start') return undefined;
        return [...(r.past ? ['（這個時間已經過了：沒有 repeat 的話不會再執行）'] : []), `Schedule starts from ${nxDate(r.time.at)}`];
      }],
    ],
  };
}

/** running-config 的 scheduler 區塊（9.3(5) 之後，工作的內容縮排兩格） */
export function schedLines(d) {
  const s = d.sched;
  if (!s || !schedOn(d)) return [];
  const o = [];
  if (s.size) o.push(`scheduler logfile size ${s.size}`);
  for (const [n, lines] of Object.entries(s.jobs || {})) o.push(`scheduler job name ${n}`, ...lines.map((l) => '  ' + l), '', 'end-job', '');
  for (const [n, p] of Object.entries(s.plans || {})) o.push(`scheduler schedule name ${n}`, ...(p.jobs || []).map((j) => `  job name ${j}`), ...(p.time ? ['  ' + timeText(p.time)] : []), '');
  return o.length ? [...o, '!'] : [];
}

// ───────────────────────── show ─────────────────────────

const RULE = '='.repeat(78);
/** show scheduler config | job [name x] | schedule [name x] | logfile */
export function schedShow(state, d, what, name = '') {
  if (!isNexus(d)) return ["% Invalid input detected at '^' marker.（這是 NX-OS 的指令：Nexus 才有）"];
  if (!schedOn(d)) return ["% Invalid command at '^' marker.", '（scheduler 沒有啟用：configure terminal → feature scheduler）'];
  const s = d.sched || {}, jobs = s.jobs || {}, plans = s.plans || {};
  if (what === 'config') {
    const o = ['config terminal', '  feature scheduler', `  scheduler logfile size ${s.size || 16}`, 'end', ''];
    for (const [n, l] of Object.entries(jobs)) o.push('config terminal', `  scheduler job name ${n}`, ...l.map((x) => '    ' + x), 'end', '');
    for (const [n, p] of Object.entries(plans)) o.push('config terminal', `  scheduler schedule name ${n}`, ...(p.time ? ['    ' + timeText(p.time)] : []), ...(p.jobs || []).map((x) => `    job name ${x}`), 'end', '');
    return o;
  }
  if (what === 'job') {
    const list = Object.entries(jobs).filter(([n]) => !name || n === name);
    if (!list.length) return [name ? `% Job ${name} does not exist` : '（還沒有任何工作：scheduler job name <名稱>）'];
    return list.flatMap(([n, l]) => [`Job Name: ${n}`, '-'.repeat(20), ...l.map((x) => ' ' + x), '', RULE]);
  }
  if (what === 'schedule') {
    const list = Object.entries(plans).filter(([n]) => !name || n === name);
    if (!list.length) return [name ? `% Schedule ${name} does not exist` : '（還沒有任何排程：scheduler schedule name <名稱>）'];
    return list.flatMap(([n, p]) => {
      const r = planRt(state, d, n) || {};
      const next = p.time && (p.jobs || []).some((j) => (jobs[j] || []).length) ? nextRun(p.time, localMs(state, d)) : Infinity;
      return [`Schedule Name       : ${n}`, '-'.repeat(30), `User Name           : ${p.user || 'admin'}`, `Schedule Type       : ${typeText(p.time)}`,
        ...(p.time && p.time.t === 'start' ? [`Start Time          : ${nxDate(p.time.at)}`] : []),
        `Last Execution Time : ${r.last ? nxDate(r.last) : 'Yet to be executed'}`, ...(r.done ? [`Last Completion Time: ${nxDate(r.done)}`, `Execution count     : ${r.count}`] : []),
        '-'.repeat(47), '     Job Name            Last Execution Status', '-'.repeat(47),
        ...(p.jobs || []).map((j) => `${j.padEnd(35)} ${r.st && j in r.st ? (r.st[j] ? 'Failed (1)' : 'Success (0)') : '-NA-'}`), RULE,
        ...(!p.time ? ['（這個排程沒有設時間：scheduler 沒有預設的時間，不會執行）'] : isFinite(next) ? [`（下一次：${nxDate(next)}，設備自己的時鐘）`] : [])];
    });
  }
  const log = schedLog(state, d);
  if (!log.length) return ['（紀錄檔是空的：還沒有任何工作執行過）'];
  return log.slice(-12).flatMap((e) => [`Job Name       : ${e.job.padEnd(33)} Job Status: ${e.rc ? 'Failed (1)' : 'Success (0)'}`, `Schedule Name  : ${e.plan.padEnd(33)} User Name : ${e.user}`,
    `Completion time: ${nxDate(e.at)}`, '--------------------------------- Job Output ---------------------------------', ...e.out, RULE]);
}
