// 設備的維運面：每台設備自己的時鐘、NTP 對時、事件紀錄 (logging) 與 Syslog
//
// state.dyn.clk[設備]   = { boot, set?, ntp? }        開機時間、手動設定的時間、NTP 的狀態
// state.dyn.log[設備]   = [{ n, t, sev, line }]       設備自己的紀錄緩衝區（RAM，重開機就沒了）
// state.dyn.syslog[伺服器] = [{ n, t, ip, dev, sev, line }]   Syslog 伺服器收到的訊息
// state.dyn.ev[設備]    = 上一次看到的狀態，用來比對出「發生了什麼事」
import { electActive } from './stack.js';
import { mgmtSpec } from './mgmtsrc.js';
import { parseIp, fmtIp } from './ip.js';
import { transact, macsBehind, closeFlow, poeTable } from './sim.js';
import { isIos, archiveRunning } from './ios.js';
import { eemOnLog } from './eem.js';
import { linkInfo, CATALOG } from './model.js';
import { ensureFlash, bootPick, isCiscoOs, IMAGES } from './files.js';
import { nmsTick, queueTrap, flushTraps } from './snmp.js';
import { discTick, heardVia } from './disc.js';
import { debugTick } from './debug.js';
import { dlbCfg } from './ecmp.js';
import { powerOff } from './power.js';
import { girTick } from './nxgir.js';

export const SIM_EPOCH = Date.UTC(2026, 0, 5, 1, 0, 0); // 模擬世界開始的那一刻：2026-01-05 09:00（UTC+8）
const FACTORY = Date.UTC(1993, 2, 1, 0, 0, 0); // 沒有硬體時鐘的 IOS 交換器，每次開機都從這一刻算起
export const UPTIME0 = 273600; // 關卡開始時，設備已經開機 3 天 4 小時
export const INET_NTP = '216.239.35.0'; // time.google.com
export const NTP_POLL = 64; // 兩次輪詢的間隔（秒）
const NO_RTC = new Set(['c2960', 'c2960p']); // 這些機型沒有電池供電的時鐘
const LOG_MAX = 60, SYSLOG_MAX = 200;

export const SEVERITY = ['emergencies', 'alerts', 'critical', 'errors', 'warnings', 'notifications', 'informational', 'debugging'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const two = (n) => String(n).padStart(2, '0');
const dotMac = (m) => String(m || '').replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
/** 硬體時鐘也不準：每台設備固定快或慢三分鐘以內 */
const drift = (d) => ((hashStr(d.id + '/rtc') % 361) - 180) * 1000;

/** 網際網路上要有一台公用的 NTP 伺服器（舊存檔裡沒有，這裡補上） */
export function ensureInetNtp(d) {
  if (!d.inet || d.inet.transit) return; // 只是轉送流量的 ISP 自己不提供這些服務
  if (!d.inet.hosts.some((h) => h.ip === INET_NTP)) d.inet.hosts.push({ ip: INET_NTP, name: 'time.google.com', services: [{ proto: 'udp', port: 123 }] });
  if (!d.inet.dns['time.google.com']) d.inet.dns['time.google.com'] = INET_NTP;
}

// ───────────────────────── 設備的時鐘 ─────────────────────────

/**
 * 這台設備「以為」現在幾點。回傳 { ms, src, auth, sync, tz }
 *  src：ntp（已對時）、manual（clock set）、rtc（硬體時鐘）、boot（從開機算起）、os（電腦與伺服器）
 *  auth：時間可不可信（IOS 不可信時前面會有 *）；sync：目前是否和 NTP 同步
 */
export function deviceTime(state, d, depth = 0) {
  const now = state.clock || 0, wall = SIM_EPOCH + now * 1000;
  const c = (state.dyn && state.dyn.clk && state.dyn.clk[d.id]) || {};
  // 網路設備出廠是 UTC；一般的電腦裝好就是台北時間 (UTC+8)
  const tz = (d.mgmt && d.mgmt.tz) || (d.mgmt ? { name: 'UTC', off: 0 } : { name: 'CST', off: 8 });
  const out = (ms, src, auth, sync) => ({ ms, src, auth, sync, tz });
  // 一般的電腦：作業系統自動校時；關掉自動校時（或主機板電池沒電）的電腦，時鐘差多少就是多少
  if (!d.mgmt) return d.clock && !d.clock.sync ? out(wall + (+d.clock.skew || 0) * 1000, 'os', true, false) : out(wall, 'os', true, true);
  const n = c.ntp;
  if (n && n.synced && depth < 6) {
    // 對時對的是「上游那一台的時間」：上游自己的時鐘是錯的，下游就跟著錯
    const ref = state.devices[n.ref];
    return out(ref && ref.mgmt ? deviceTime(state, ref, depth + 1).ms : wall, 'ntp', true, true);
  }
  // c.set.rtc：硬體時鐘被重設過（換了主機板電池）的時間，和手動設定一樣會走，但不可信（前面有 *）
  if (c.set) return out(c.set.wall + (now - c.set.at) * 1000, c.set.free ? 'ntp' : c.set.rtc ? 'rtc' : 'manual', !c.set.rtc, false);
  if (NO_RTC.has(d.model)) return out(FACTORY + (now - (c.boot ?? now - UPTIME0)) * 1000, 'boot', false, false);
  return out(wall + drift(d), 'rtc', false, false);
}

const parts = (t) => {
  const x = new Date(t.ms + t.tz.off * 3600000);
  return { x, hms: `${two(x.getUTCHours())}:${two(x.getUTCMinutes())}:${two(x.getUTCSeconds())}`, ms: String(x.getUTCMilliseconds()).padStart(3, '0') };
};
/** IOS 在時間前面加的記號：* 不可信；. 曾經對過時但目前失去同步 */
const flagOf = (t) => (!t.auth ? '*' : t.src === 'ntp' && !t.sync ? '.' : '');

/** show clock 的格式：*00:01:23.000 UTC Mon Mar 1 1993 */
export function iosClock(state, d) {
  const t = deviceTime(state, d), p = parts(t);
  return `${flagOf(t)}${p.hms}.${p.ms} ${t.tz.name} ${DAY[p.x.getUTCDay()]} ${MON[p.x.getUTCMonth()]} ${p.x.getUTCDate()} ${p.x.getUTCFullYear()}`;
}
/**
 * service timestamps log | debug：IOS 15 的預設是 datetime msec，而且用 UTC — 設了 clock timezone 也一樣，要加 localtime 才用當地時間。
 * { dt: false } 是 uptime（開機多久）；{ off: true } 是 no service timestamps
 */
export const STAMP_DEFAULT = { dt: true, msec: true, local: false, tz: false, year: false };
export const stampCfg = (d, kind = 'log') => ({ ...STAMP_DEFAULT, ...(((d.mgmt && d.mgmt.stamps) || {})[kind] || {}) });
/** 開機多久的寫法：一天以內 00:12:34，一週以內 1d02h，再久是 2w3d */
export function uptimeStamp(sec) {
  const s = Math.floor(sec), dd = Math.floor(s / 86400);
  if (dd >= 7) return `${Math.floor(dd / 7)}w${dd % 7}d`;
  if (dd >= 1) return `${dd}d${two(Math.floor((s % 86400) / 3600))}h`;
  return `${two(Math.floor(s / 3600))}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`;
}
/** 紀錄用的時間戳記：*Mar  1 00:01:23.000（沒有時間戳記時回傳空字串） */
export function iosStamp(state, d, kind = 'log') {
  const c = stampCfg(d, kind);
  if (c.off) return '';
  if (!c.dt) return uptimeStamp(uptimeOf(state, d));
  const t0 = deviceTime(state, d), t = c.local ? t0 : { ...t0, tz: { name: 'UTC', off: 0 } }, p = parts(t);
  return `${flagOf(t)}${MON[p.x.getUTCMonth()]} ${String(p.x.getUTCDate()).padStart(2)}${c.year ? ' ' + p.x.getUTCFullYear() : ''} ${p.hms}${c.msec ? '.' + p.ms : ''}${c.tz ? ' ' + t.tz.name : ''}`;
}
const stampPre = (state, d, kind) => { const x = iosStamp(state, d, kind); return x ? x + ': ' : ''; };
/** 一般的日期時間：2026-01-05 09:00:12 */
export function plainStamp(state, d) {
  const p = parts(deviceTime(state, d));
  return { date: `${p.x.getUTCFullYear()}-${two(p.x.getUTCMonth() + 1)}-${two(p.x.getUTCDate())}`, time: p.hms, day: DAY[p.x.getUTCDay()], mon: MON[p.x.getUTCMonth()], dd: p.x.getUTCDate(), yyyy: p.x.getUTCFullYear() };
}
/** 開機到現在多久（秒） */
export function uptimeOf(state, d) {
  const c = (state.dyn && state.dyn.clk && state.dyn.clk[d.id]) || {};
  return Math.max(0, (state.clock || 0) - (c.boot ?? (state.clock || 0) - UPTIME0));
}
/** clock set：手動設定時間（wallMs 是 UTC 的毫秒） */
export function setClock(state, d, wallMs) {
  const c = (state.dyn.clk[d.id] ||= {});
  c.set = { at: state.clock, wall: wallMs };
}

// ───────────────────────── NTP ─────────────────────────

/** IOS 要連續幾次輪詢都收到回應才採信（大約四到五分鐘）；FortiGate 第一次收到就校時 */
export const ntpNeed = (d) => (d.kind === 'firewall' ? 0 : 4 * NTP_POLL);

function stratumOf(state, ref) {
  if (!ref || ref.kind === 'internet') return 1;
  if (!ref.mgmt) return 2; // 內部的 NTP 伺服器，通常再向公用的伺服器對時
  const n = ((state.dyn.clk[ref.id] || {}).ntp) || {};
  return n.synced ? n.stratum : +ref.mgmt.ntpMaster || 8;
}

/** NTP 目前的狀態，給 show ntp status 與設定頁面用 */
export function ntpInfo(state, d) {
  const c = (state.dyn && state.dyn.clk && state.dyn.clk[d.id]) || {};
  const srv = d.mgmt ? parseIp(d.mgmt.ntp || '') : null;
  const n = c.ntp && c.ntp.srv === srv ? c.ntp : null;
  const master = d.mgmt && +d.mgmt.ntpMaster > 0 ? +d.mgmt.ntpMaster : 0;
  const now = state.clock || 0;
  return {
    server: srv, master, synced: !!(n && n.synced), lost: !!(n && n.synced && n.lostAt != null),
    stratum: n && n.synced ? n.stratum : master || 16, serverStratum: n && n.stratum ? n.stratum - 1 : 16,
    reach: n ? n.reach || 0 : 0, why: n ? n.why || '' : '',
    // 還在累積輪詢次數：再多久會採信
    wait: n && !n.synced && n.okSince != null ? Math.max(0, n.okSince + ntpNeed(d) - now) : 0,
    reachable: !!(n && n.okSince != null), when: n ? Math.floor(now - n.poll) : 0, next: n ? Math.max(0, Math.ceil(n.poll + NTP_POLL - now)) : 0,
  };
}

function ntpTick(state, boot) {
  // 關卡一開始當作已經運作很久：一層一層往下對時都已經完成，所以多跑幾輪
  for (let round = 0; round < (boot ? 3 : 1); round++) ntpRound(state, boot, round);
}

function ntpRound(state, boot, round) {
  const now = state.clock, down = state.down || {}, devs = Object.values(state.devices);
  const dead = (d) => !!down[d.id] || !!state.rt.off[d.id];
  // 哪些設備可以回答 NTP：設成 ntp master，或自己已經向上游對好時的 IOS 設備
  for (const d of devs) {
    if (!d.mgmt || !d.rt) continue;
    const n = (state.dyn.clk[d.id] || {}).ntp;
    d.rt.ntpServe = !dead(d) && isIos(d) && !!(+d.mgmt.ntpMaster > 0 || (n && n.synced));
  }
  for (const d of devs) {
    if (!d.mgmt) continue;
    const c = (state.dyn.clk[d.id] ||= {});
    const srv = parseIp(d.mgmt.ntp || '');
    if (srv == null || dead(d)) { delete c.ntp; continue; }
    let n = c.ntp;
    if (!n || n.srv !== srv) n = c.ntp = { srv, poll: -1e9, okSince: null, synced: false, reach: 0 };
    if (now - n.poll >= NTP_POLL || (boot && (round === 0 || n.okSince == null))) {
      n.poll = now;
      const r = transact(state, d.id, { proto: 'udp', dst: srv, dport: 123, quiet: true, ...mgmtSpec(d, 'ntp') });
      if (r.ok) {
        n.ref = r.responder; n.why = '';
        n.stratum = stratumOf(state, state.devices[r.responder]) + 1;
        if (n.okSince == null) n.okSince = boot ? -1e9 : now;
        n.reach = ((n.reach << 1) | 1) & 255;
        n.lostAt = null;
        n.lastOk = now;
      } else {
        n.why = r.reason; n.okSince = null;
        n.reach = (n.reach << 1) & 255;
        // 第一次沒收到回應的那一次輪詢，是上一次成功之後的下一輪（時間一次跳很多的時候也要算對）
        if (n.synced && n.lostAt == null) n.lostAt = Math.min(now, (n.lastOk ?? now) + NTP_POLL);
      }
      if (boot && r.ok) n.reach = 255;
    }
    if (!n.synced && n.okSince != null && now - n.okSince >= ntpNeed(d)) {
      n.synced = true;
      delete c.set;
      if (!boot) logEvent(state, d, 5, 'NTP-5-PEERSYNC', `NTP synced to peer ${fmtIp(srv)}`, `logid="0100020027" type="event" subtype="system" level="notice" vd="root" logdesc="NTP server status" msg="The system time has been synchronized with NTP server ${fmtIp(srv)}"`);
    }
    // 連續八次輪詢都沒有回應：不再算是同步。時鐘不會跳回去，而是照原本的速度自己走下去
    if (n.synced && n.lostAt != null && now - n.lostAt >= 8 * NTP_POLL) {
      c.set = { at: now, wall: deviceTime(state, d).ms, free: true };
      n.synced = false;
      logEvent(state, d, 4, 'NTP-4-UNSYNC', 'NTP sync is lost', `logid="0100020027" type="event" subtype="system" level="warning" vd="root" logdesc="NTP server status" msg="NTP server ${fmtIp(srv)} is unreachable"`);
    }
  }
}

// ───────────────────────── 紀錄與 Syslog ─────────────────────────

/**
 * 設備記下一筆事件。sev 是嚴重程度（0 最嚴重，7 是除錯訊息），tag 是 IOS 的「設施-嚴重度-代碼」。
 * forti 是 FortiGate 那一種格式的內容（沒有就不記）。
 */
export function logEvent(state, d, sev, tag, msg, forti) {
  if (!state.dyn || !state.dyn.log || !d || !d.mgmt || (state.down || {})[d.id]) return;
  let line;
  if (isIos(d)) {
    if (!tag) return; // 只有 FortiGate 才有的事件
    line = `${stampPre(state, d, 'log')}%${tag}: ${msg}`;
    eemOnLog(state, d, tag, msg); // EEM：有沒有 applet 在等這個事件
  } else if (d.kind === 'firewall' && forti) {
    const s = plainStamp(state, d);
    line = `date=${s.date} time=${s.time} devname="${d.name}" ${forti}`;
  } else return;
  const n = (state.dyn.logSeq = (state.dyn.logSeq || 0) + 1);
  const buf = (state.dyn.log[d.id] ||= []);
  buf.push({ n, t: state.clock, sev, line });
  if (buf.length > LOG_MAX) buf.shift();
  // 嚴重程度在門檻以內的才送到 Syslog 伺服器（logging trap，預設 informational）
  const srv = parseIp(d.mgmt.syslog || '');
  const trap = d.mgmt.logTrap == null || d.mgmt.logTrap === '' ? 6 : +d.mgmt.logTrap;
  if (srv != null && sev <= trap) (state.dyn.outbox ||= []).push({ dev: d.id, srv, n, sev, line });
}

/** 把還沒送出的訊息送到 Syslog 伺服器（UDP 514）。UDP 不會重送：這一刻送不到，訊息就掉了 */
function flushSyslog(state) {
  const box = state.dyn.outbox;
  if (!box || !box.length) return;
  state.dyn.outbox = [];
  const reach = {};
  for (const m of box) {
    const d = state.devices[m.dev];
    if (!d) continue;
    const key = m.dev + '>' + m.srv;
    reach[key] ??= transact(state, m.dev, { proto: 'udp', dst: m.srv, dport: 514, quiet: true, ...mgmtSpec(d, 'syslog') });
    const r = reach[key], c = (state.dyn.clk[m.dev] ||= {});
    if (!r.ok) { c.lost = (c.lost || 0) + 1; c.lostWhy = r.reason; continue; }
    c.sent = (c.sent || 0) + 1;
    const buf = (state.dyn.syslog[r.responder] ||= []);
    buf.push({ n: m.n, t: state.clock, ip: fmtIp(r.seenSrc ?? r.srcIp), dev: m.dev, sev: m.sev, line: isIos(d) ? `<${184 + m.sev}>${m.n}: ${m.line}` : `<${184 + m.sev}>${m.line}` });
    if (buf.length > SYSLOG_MAX) buf.shift();
  }
}

/** IOS 的 debug 輸出：沒有 %設施-嚴重度-代碼，嚴重度是 7 (debugging)。會進紀錄緩衝區，也會出現在 console */
export function debugLog(state, d, text) { rawLog(state, d, 7, text); }
/** 沒有 %設施-嚴重度-代碼 的訊息（debug、開機過程） */
export function rawLog(state, d, sev, text) {
  if (!state.dyn || !state.dyn.log || !d || !isIos(d)) return;
  const n = (state.dyn.logSeq = (state.dyn.logSeq || 0) + 1);
  const buf = (state.dyn.log[d.id] ||= []);
  const line = `${stampPre(state, d, sev === 7 ? 'debug' : 'log')}${text}`;
  buf.push({ n, t: state.clock, sev, line });
  if (buf.length > LOG_MAX) buf.shift();
  const srv = d.mgmt && parseIp(d.mgmt.syslog || ''), trap = d.mgmt && d.mgmt.logTrap != null && d.mgmt.logTrap !== '' ? +d.mgmt.logTrap : 6;
  if (srv != null && trap >= sev) (state.dyn.outbox ||= []).push({ dev: d.id, srv, n, sev, line });
}

export const logRows = (state, d) => ((state.dyn && state.dyn.log && state.dyn.log[d.id]) || []);
export const syslogRows = (state, d) => ((state.dyn && state.dyn.syslog && state.dyn.syslog[d.id]) || []);
export function clearLog(state, d) { if (state.dyn && state.dyn.log) delete state.dyn.log[d.id]; }
export function clearSyslog(state, d) { if (state.dyn && state.dyn.syslog) delete state.dyn.syslog[d.id]; }
/** 這台主機有沒有在收 Syslog（UDP 514） */
export const isSyslogServer = (d) => (d.services || []).some((s) => s.proto === 'udp' && s.port === 514);
/** 送往 Syslog 伺服器的統計 */
export function syslogStats(state, d) {
  const c = (state.dyn && state.dyn.clk && state.dyn.clk[d.id]) || {};
  return { sent: c.sent || 0, lost: c.lost || 0, why: c.lostWhy || '' };
}

// ───────────────────────── 登入的連線 (vty) ─────────────────────────

/** 登入之後可以閒置多久（秒）。0 代表不會自動登出。IOS 預設 10 分鐘 (exec-timeout 10 0)，FortiGate 預設 5 分鐘 (admintimeout 5) */
export function idleLimit(d) {
  const m = d.mgmt || {};
  if (isIos(d)) return m.execTimeout == null || m.execTimeout === '' ? 600 : +m.execTimeout;
  return (+m.adminTimeout > 0 ? +m.adminTimeout : 5) * 60;
}
/** 目前登入在這台設備上的遠端連線 */
export const vtyRows = (state, d) => ((state.dyn && state.dyn.vty && state.dyn.vty[d.id]) || []);

/** 設備這一端：閒置太久的登入連線主動切斷 */
function pruneVty(state) {
  const now = state.clock, down = state.down || {};
  for (const [id, list] of Object.entries(state.dyn.vty || {})) {
    const d = state.devices[id];
    if (!d || down[id] || state.rt.off[id]) { delete state.dyn.vty[id]; continue; }
    const lim = idleLimit(d);
    state.dyn.vty[id] = list.filter((v) => {
      if (v.busy || !(lim > 0) || now - v.last < lim) return true;
      closeFlow(state, v.cid);
      logEvent(state, d, 6, '', '', `logid="0100032003" type="event" subtype="system" level="information" vd="root" logdesc="Admin logout successful" user="${v.user}" ui="${v.proto}(${v.ip})" action="logout" status="success" reason="timeout" msg="Administrator ${v.user} timed out on ${v.proto}(${v.ip})"`);
      return false;
    });
  }
  // login block-for 的安靜期結束
  for (const [id, L] of Object.entries(state.dyn.login || {})) {
    const d = state.devices[id];
    if (!d) { delete state.dyn.login[id]; continue; }
    if (L.quiet != null && now >= L.quiet) {
      delete L.quiet; L.fails = [];
      logEvent(state, d, 5, 'SEC_LOGIN-5-QUIET_MODE_OFF', `Quiet Mode is OFF, because block period timed out at ${iosClock(state, d)}`);
    }
  }
}

// ───────────────────────── 重新開機 ─────────────────────────

/** 現在有哪些流量「經過」這台設備（不是起點也不是終點）：背景的 TCP 流量與訓練的 RDMA 流量。回傳名稱的陣列 */
export function transitFlows(state, devId) {
  const out = [];
  for (const f of state.flows || []) if (f.on !== false && f.rt && f.rt.mbps > 0 && (f.rt.via || []).includes(devId)) out.push(f.label || f.id);
  const run = state.rt && state.rt.roce;
  for (const f of (run && run.flows) || []) {
    if (!f.ok || !(f.gbps > 0)) continue;
    if ((run.subs || []).some((x) => (x.conn === f || (x.conn && x.conn.id === f.id)) && x.gbps > 0 && (x.links || []).slice(1).some((l) => l.from === devId))) out.push(f.label || f.id);
  }
  return out;
}
/** reload 指令：下一次計算時把這台設備當成剛開機 */
export function markReboot(state, devId) {
  if (!state.dyn) return;
  ((state.dyn.clk ||= {})[devId] ||= {}).reload = true;
}

/** 從按下電源（或 reload）到可以開始工作要多久（秒） */
const BOOT_TIME = {
  hub4: 2, sw5: 5, sw8: 5, homerouter: 60, ap: 60, erx: 60, c2960: 120, c2960p: 120, isr4321: 180, isr4331: 180, c9300: 240, n93180: 240, n9332: 240, n9364: 240, n9332d: 240,
  fg60f: 70, fg100f: 90, pc: 30, laptop: 20, phone: 20, printer: 30, wprinter: 30, nas: 90, tower: 90, rack1u: 150, gpusrv: 240, gpusrv8: 300, stornode: 180, ipphone: 90,
  c9800: 360, c9120: 150, // 9800-L 開機大約六分鐘；AP 開機之後還要再花半分鐘找 WLC、加入
  ucs6454: 600, ucs6454i: 600, ucsb200: 300, ucsx210c: 300, ucsc220: 300, // FI 升級時重新開機大約十分鐘；刀鋒與機架式伺服器開機要先跑 BIOS 與 VIC 的初始化
};
export const bootTime = (d) => BOOT_TIME[d.model] ?? 30;

/** 記憶體裡的東西全部消失：ARP、MAC 位址表、連線表、VPN 的 SA、紀錄緩衝區、登入的連線；連接埠要重新走一次 STP */
function wipe(state, d) {
  const dyn = state.dyn, c = (dyn.clk[d.id] ||= {});
  for (const k of ['arp', 'mac', 'ct', 'log', 'vty', 'login', 'ifc', 'dbg', 'dbgSeen', 'sniff', 'dflow', 'con', 'cap', 'rid', 'nb', 'ndTx']) if (dyn[k]) delete dyn[k][d.id];
  for (const k of Object.keys(dyn.sa || {})) if (k.startsWith(d.id + '/')) delete dyn.sa[k];
  for (const cb of state.cables) {
    if (cb.a.dev !== d.id && cb.b.dev !== d.id) continue;
    delete dyn.port[cb.a.dev + ':' + cb.a.port];
    delete dyn.port[cb.b.dev + ':' + cb.b.port];
  }
  // OSPF 的鄰居關係要從頭建立
  for (const k of Object.keys(dyn.adj || {})) if (k.split('~').some((x) => x.startsWith(d.id + '/'))) delete dyn.adj[k];
  // 硬體時鐘被重設過的設備（c.set.rtc）：重開機之後還是那個錯的時間，照樣往下走
  delete c.ntp; delete c.reload;
  if (d.stack) d.stack.active = electActive(d); // 整個堆疊一起重新開機：重新選 Active（優先權 → MAC）
  if (!(c.set && c.set.rtc)) delete c.set;
  delete (dyn.ev || {})[d.id];
}

/**
 * 在每次重新計算之前呼叫：處理 reload，以及「關機之後又開機」。
 * 開機需要時間：這段期間設備和關機沒有兩樣。回傳 { 設備 id: 還要幾秒 }。
 */
export function opsBefore(state) {
  const dyn = state.dyn, down = state.down || {}, first = !!dyn.boot, now = state.clock;
  const booting = {};
  // 電源供應器沒有電的設備和關機一樣：電回來之後要重新開機（第一次計算時的狀態當作早就這樣了）
  const noPower = powerOff(state, CATALOG);
  for (const d of Object.values(state.devices)) {
    const c = (dyn.clk[d.id] ||= {});
    if (c.boot == null) c.boot = first ? now - UPTIME0 : now;
    if (d.sw && c.jumbo == null) c.jumbo = +d.sw.jumbo || 1500; // 目前生效的 Jumbo MTU（Catalyst 2960 改了要重新開機）
    if (c.dlb === undefined) c.dlb = dlbCfg(d); // 目前生效的動態負載平衡（hardware profile dlb 要重新開機才換）
    const dead = !!down[d.id] || !!noPower[d.id];
    ensureFlash(d);
    // 按下 reload，或剛從關機變成開機：記憶體清空，開始計算開機時間
    if (!dead && (c.reload || c.off)) {
      wipe(state, d);
      delete c.rommon;
      if (d.fwNext) { d.fw = d.fwNext; delete d.fwNext; } // FortiGate：新韌體在重新開機時生效
      if (d.sw) c.jumbo = +d.sw.jumbo || 1500; // system mtu jumbo 在重新開機時生效
      c.dlb = dlbCfg(d); // hardware profile dlb 在重新開機時生效
      // Cisco：依 boot system 的順序找映像檔，都找不到就停在 ROMMON
      const b = isCiscoOs(d) && d.flash ? bootPick(d) : null;
      if (b && b.rommon) { c.rommon = { why: b.rommon, notes: b.notes }; c.up = Infinity; }
      else {
        if (b) { const f = d.flash.files[b.image]; d.fw = { image: b.image, ver: IMAGES[f.img].ver, ...(f.kind === 'pkgconf' ? { mode: 'install' } : {}) }; c.bootNotes = b.notes; }
        c.up = now + bootTime(d);
      }
    }
    c.off = dead || undefined;
    if (dead) delete c.up;
    if (c.up != null) {
      if (now >= c.up) { c.boot = c.up; c.restarted = true; c.boots = (c.boots || 0) + 1; delete c.up; } // 開機完成：時鐘從這一刻重新開始（c.boots：關卡開始之後重新開機過幾次）
      else booting[d.id] = c.up - now;
    }
    if (d.kind === 'internet') ensureInetNtp(d);
  }
  // 用 PoE 供電的設備（IP 電話、基地台）：交換器開始供電之後才開機。交換器重新開機，它們也跟著斷電重開
  const tbl = poeTable(state, (id) => !!down[id] || booting[id] > 0);
  const powered = new Set(Object.values(tbl).filter((e) => e.state === 'on').map((e) => e.pd));
  for (const d of Object.values(state.devices)) {
    if (!CATALOG[d.model] || !CATALOG[d.model].needsPoe || down[d.id]) continue;
    const c = dyn.clk[d.id];
    if (!powered.has(d.id)) { c.nopower = true; delete c.up; delete booting[d.id]; continue; }
    if (c.nopower) {
      delete c.nopower;
      if (!first) { wipe(state, d); c.up = now + bootTime(d); booting[d.id] = c.up - now; }
    }
  }
  return booting;
}

// ───────────────────────── 事件：比對前後兩次的狀態 ─────────────────────────

/**
 * 設備上的本機帳號（username …）：主要帳號是 mgmt.user / mgmt.pass（沒設定過時是 admin / admin），
 * 其他人的帳號放在 mgmt.users。一人一個帳號，設定變更紀錄才查得出是誰
 */
export function localUsers(m) {
  if (!m) return [];
  const main = m.user === '' ? [] : [{ user: m.user ?? 'admin', pass: m.pass ?? 'admin', priv: m.priv ?? 15, ...(m.passKind ? { kind: m.passKind, enc: !!m.passEnc } : {}) }];
  return [...main, ...(m.users || []).map((u) => ({ ...u, priv: u.priv ?? 15 }))];
}

/** Gi0/1 → GigabitEthernet0/1 */
export const longIf = (s) => String(s).replace(/^Gi(?=\d)/, 'GigabitEthernet').replace(/^Te(?=\d)/, 'TenGigabitEthernet').replace(/^Fa(?=\d)/, 'FastEthernet')
  .replace(/^Eth(?=\d)/, 'Ethernet').replace(/^Po(?=\d)/, 'Port-channel');
/** OSPF 的 Router ID：程序啟動時選定的那一個；還沒跑 OSPF 就照規則推算（router-id > Loopback > 最大的介面 IP） */
export function routerId(d) {
  if (d.rt && d.rt.ospf && d.rt.ospf.rid != null) return d.rt.ospf.rid;
  const set = parseIp(d.ospfRid || '');
  if (set != null) return set;
  let best = null;
  for (const i of d.ifaces) if (i.rt && i.rt.ip != null && (best == null || i.rt.ip > best)) best = i.rt.ip;
  return best;
}

function snapshot(state, d) {
  const s = { port: {}, errN: {}, nbr: {}, nbr6: {}, norid6: false, vrrp: {}, tun: {}, gre: {}, dup: {}, dupIp: {}, pool: [], auth: {}, psv: {}, stormF: {}, poe: {}, loopinc: {} };
  // Loop Guard 擋下的埠（每個 VLAN 各記一筆）
  for (const [pid, vl] of Object.entries((d.rt.stp && d.rt.stp.loopinc) || {})) for (const v of vl) s.loopinc[pid + '|' + v] = true;
  const shutIf = (pid) => d.ifaces.some((i) => i.shut && i.bind.t === 'port' && i.bind.port === pid);
  for (const p of d.ports) {
    const pc = d.sw && d.sw.ports[p.id], err = d.rt.err && d.rt.err[p.id];
    const ed = state.dyn.errdis && state.dyn.errdis[d.id + ':' + p.id];
    if (ed) s.errN[p.id] = ed.n || 1; // 第幾次被關：recovery 打開之後馬上又被關，前後的狀態一樣，要靠這個看出來
    s.port[p.id] = (pc && pc.shut) || shutIf(p.id) ? 'admin' : err === 'root' ? 'rootinc' : err === 'bpdu' ? 'bpdu' : err === 'storm' ? 'storm' : err === 'gbic' ? 'gbic' : err ? 'psec' : state.rt.links[d.id + ':' + p.id] ? 'up' : 'down';
    // Port Security 的 restrict：每次有新的違規 MAC 記一筆
    const pr = state.dyn.psec && state.dyn.psec[d.id + ':' + p.id];
    if (pr && pr.viol && pc && pc.ps && pc.ps.on && pc.ps.mode === 'restrict') s.psv[p.id] = pr.last;
    const li = state.rt.links[d.id + ':' + p.id] && linkInfo(state, d.id, p.id);
    if (li && li.mismatch) s.dup[p.id] = li.duplex + '|' + li.peerDuplex;
    const a = pc && pc.dot1x && state.rt.auth && state.rt.auth.dot1x[d.id + ':' + p.id];
    if (a && state.rt.links[d.id + ':' + p.id]) s.auth[p.id] = a.ok ? 'ok' : 'fail';
    const pe = p.poe && state.rt.poe && state.rt.poe[d.id + ':' + p.id];
    if (pe) s.poe[p.id] = pe.state;
  }
  for (const n of d.rt.nbrs || []) if (n.state === 'full' || n.state === 'dying') s.nbr[n.dev + '|' + n.iface] = { st: n.state, rid: routerId(state.devices[n.dev]) ?? n.ip };
  // VRF 裡的 OSPF 程序（介面各自不同，鍵不會和全域的撞在一起）
  for (const [v, c] of Object.entries(d.ospfVrf || {})) {
    for (const n of d.rt['nbrs@' + v] || []) if (n.state === 'full' || n.state === 'dying') s.nbr[n.dev + '|' + n.iface] = { st: n.state, rid: n.rid ?? n.ip, pid: +c.pid || 1 };
  }
  for (const n of d.rt.nbrs6 || []) if (n.state === 'full' || n.state === 'dying') s.nbr6[n.dev + '|' + n.iface] = { st: n.state, rid: n.rid };
  s.norid6 = !!(d.rt.ospf6 && d.rt.ospf6.norid);
  for (const i of d.ifaces) {
    // Tunnel 介面的 line protocol（recursive routing 的暫停次數也記下來，才看得出又被關了一次）
    if (i.bind.t === 'gre' && i.rt && i.rt.tun) s.gre[i.id] = { up: !!i.rt.link, admin: !!i.rt.tun.admin, recur: i.rt.tun.recur ? ((state.dyn.greRecur || {})[d.id + '/' + i.id] || {}).n || 1 : 0 };
    if (i.vrrp && i.vrrp.on && i.rt.vrrp) s.vrrp[i.id] = i.rt.vrrp.state;
    if (i.rt.conflict) s.dupIp[i.id] = i.rt.ip;
  }
  for (const t of d.rt.tunnels || []) if (t.cfg) s.tun[t.name] = { up: !!t.up && !t.stale, peer: t.peerIp };
  for (const x of state.rt.storms || []) if (x.lim && x.lim.dev === d.id) s.stormF[x.lim.port] = true;
  for (const [k, v] of Object.entries(state.rt.dhcpConflict || {})) if (k.startsWith(d.id + '/')) s.pool.push(...v);
  return s;
}

const CAP = { init: 'Init', backup: 'Backup', master: 'Master' };
const HSRP_CAP = { init: 'Init', backup: 'Standby', master: 'Active' };

function diffDevice(state, d, a, b) {
  const ios = isIos(d);
  const ev = (sev, tag, msg, forti) => logEvent(state, d, sev, tag, msg, forti);
  const label = (pid) => (d.ports.find((p) => p.id === pid) || {}).label || pid;
  const ifLabel = (id) => (d.ifaces.find((i) => i.id === id) || {}).label || id;
  const fgIf = (pid) => { const i = d.ifaces.find((x) => x.bind.port === pid); return i ? i.id : pid; };
  const linkMsg = (pid, up) => {
    const L = longIf(label(pid));
    ev(3, 'LINK-3-UPDOWN', `Interface ${L}, changed state to ${up ? 'up' : 'down'}`,
      `logid="0100020099" type="event" subtype="system" level="information" vd="root" logdesc="Interface status changed" action="interface-stat-change" status="${up ? 'UP' : 'DOWN'}" msg="Link monitor: Interface ${fgIf(pid)} was turned ${up ? 'up' : 'down'}"`);
    if (ios) ev(5, 'LINEPROTO-5-UPDOWN', `Line protocol on Interface ${L}, changed state to ${up ? 'up' : 'down'}`);
    queueTrap(state, d, up ? 'linkUp' : 'linkDown', { ifName: L });
  };
  // 埠已經被關掉了，所以從接線去找這個埠後面有哪些 MAC：對面是電腦就是它自己，是交換器或基地台就是接在它後面的設備
  const macsOn = (pid) => {
    const c = state.cables.find((x) => (x.a.dev === d.id && x.a.port === pid) || (x.b.dev === d.id && x.b.port === pid));
    const o = c && (c.a.dev === d.id ? c.b : c.a), x = o && state.devices[o.dev];
    if (!x) return [];
    const i = x.ifaces.find((y) => (y.bind.t === 'port' || y.bind.t === 'sub') && y.bind.port === o.port);
    if (i && i.rt && i.rt.mac) return [i.rt.mac];
    const out = [];
    for (const y of x.ifaces) if ((y.bind.t === 'svi' || y.bind.t === 'bridge') && y.rt && y.rt.ip != null) out.push(y.rt.mac);
    for (const cl of state.rt.clients[x.id] || []) out.push(cl.iface.rt.mac);
    if (x.sw) for (const p of Object.keys(x.sw.ports)) if (p !== o.port) for (const m of macsBehind(state, x, p)) out.push(m.mac);
    return out;
  };
  const peerMac = (pid) => macsOn(pid)[0];
  const badMac = (pid) => {
    const pc = d.sw.ports[pid], ok = String((pc.ps && pc.ps.macs) || '').toLowerCase();
    const all = macsOn(pid), m = all.find((x) => !ok.includes(x)) || all[0];
    return m ? dotMac(m) : 'unknown';
  };
  const ERR_TXT = { bpdu: 'bpduguard', psec: 'psecure-violation', storm: 'storm-control', gbic: 'gbic-invalid' };
  for (const [pid, now] of Object.entries(b.port)) {
    let was = a.port[pid];
    const L = longIf(label(pid)), S = label(pid);
    // errdisable recovery 的計時器到了：先試著打開（原因還在的話，下面會再記一次被關掉）
    const cycled = ERR_TXT[was] && was === now && (a.errN || {})[pid] != null && (a.errN || {})[pid] !== (b.errN || {})[pid];
    if (ERR_TXT[was] && (cycled || (now !== was && now !== 'admin'))) {
      ev(4, 'PM-4-ERR_RECOVER', `Attempting to recover from ${ERR_TXT[was]} err-disable state on ${S}`);
      if (cycled) was = 'down';
    }
    if (was === now || was == null) continue;
    const wasUp = was === 'up';
    if (now === 'up') {
      if (was === 'rootinc') { ev(2, 'SPANTREE-2-ROOTGUARD_UNBLOCK', `Root guard unblocking port ${L} on VLAN0001.`); continue; }
      linkMsg(pid, true);
    } else if (now === 'admin') {
      ev(5, 'LINK-5-CHANGED', `Interface ${L}, changed state to administratively down`,
        `logid="0100020099" type="event" subtype="system" level="information" vd="root" logdesc="Interface status changed" action="interface-stat-change" status="DOWN" msg="Link monitor: Interface ${fgIf(pid)} was turned down"`);
      if (ios && wasUp) ev(5, 'LINEPROTO-5-UPDOWN', `Line protocol on Interface ${L}, changed state to down`);
      if (wasUp) queueTrap(state, d, 'linkDown', { ifName: L, admin: true }); // ifAdminStatus = down
    } else if (now === 'rootinc') {
      ev(2, 'SPANTREE-2-ROOTGUARD_BLOCK', `Root guard blocking port ${L} on VLAN0001.`);
    } else if (now === 'bpdu') {
      ev(2, 'SPANTREE-2-BLOCK_BPDUGUARD', `Received BPDU on port ${S} with BPDU Guard enabled. Disabling port.`);
      ev(4, 'PM-4-ERR_DISABLE', `bpduguard error detected on ${S}, putting ${S} in err-disable state`);
      if (wasUp) linkMsg(pid, false);
    } else if (now === 'psec') {
      ev(4, 'PM-4-ERR_DISABLE', `psecure-violation error detected on ${S}, putting ${S} in err-disable state`);
      ev(2, 'PORT_SECURITY-2-PSECURE_VIOLATION', `Security violation occurred, caused by MAC address ${badMac(pid)} on port ${L}.`);
      if (wasUp) linkMsg(pid, false);
    } else if (now === 'gbic') {
      ev(4, 'PHY-4-UNSUPPORTED_TRANSCEIVER', `Unsupported transceiver found in ${S}`);
      ev(4, 'PM-4-ERR_DISABLE', `gbic-invalid error detected on ${S}, putting ${S} in err-disable state`);
      if (wasUp) linkMsg(pid, false);
    } else if (now === 'storm') {
      ev(3, 'STORM_CONTROL-3-SHUTDOWN', `A packet storm was detected on ${S}. The interface has been disabled.`);
      ev(4, 'PM-4-ERR_DISABLE', `storm-control error detected on ${S}, putting ${S} in err-disable state`);
      if (wasUp) linkMsg(pid, false);
    } else if (wasUp) linkMsg(pid, false);
    else if (was === 'admin') ev(3, 'LINK-3-UPDOWN', `Interface ${L}, changed state to down`); // no shutdown，但線還沒接
  }
  // Port Security 的 restrict、storm-control 的過濾
  const dot = (m) => m.replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');
  for (const [pid, mac] of Object.entries(b.psv || {})) if ((a.psv || {})[pid] !== mac) ev(2, 'PORT_SECURITY-2-PSECURE_VIOLATION', `Security violation occurred, caused by MAC address ${mac === 'macof' ? '00ff.1a2b.3c4d' : dot(mac)} on port ${longIf(label(pid))}.`);
  // Loop Guard：原本的 Root / Alternate 埠收不到 BPDU
  const vName = (v) => 'VLAN' + String(v).padStart(4, '0');
  for (const k of Object.keys(b.loopinc || {})) if (a.loopinc && !a.loopinc[k]) { const [pid, v] = k.split('|'); ev(2, 'SPANTREE-2-LOOPGUARD_BLOCK', `Loop guard blocking port ${longIf(label(pid))} on ${vName(v)}.`); }
  for (const k of Object.keys(a.loopinc || {})) if (!(b.loopinc || {})[k]) { const [pid, v] = k.split('|'); ev(2, 'SPANTREE-2-LOOPGUARD_UNBLOCK', `Loop guard unblocking port ${longIf(label(pid))} on ${vName(v)}.`); }
  for (const pid of Object.keys(b.stormF || {})) if (!(a.stormF || {})[pid]) ev(3, 'STORM_CONTROL-3-FILTERED', `A packet storm was detected on ${label(pid)}. A packet filter action has been applied on the interface.`);
  // PoE：受電設備插上之後偵測、分配電力；預算不夠就拒絕；拔掉
  if (ios && a.poe) for (const pid of new Set([...Object.keys(a.poe), ...Object.keys(b.poe || {})])) {
    const was = a.poe[pid], now = (b.poe || {})[pid];
    if (was === now) continue;
    if (now === 'on') { ev(7, 'ILPOWER-7-DETECT', `Interface ${label(pid)}: Power Device detected: IEEE PD`); ev(5, 'ILPOWER-5-POWER_GRANTED', `Interface ${label(pid)}: Power granted`); }
    else if (now === 'denied') ev(5, 'ILPOWER-5-ILPOWER_POWER_DENY', `Interface ${label(pid)}: inline power denied. Reason: insufficient power`);
    else if (was === 'on' && !now) ev(5, 'ILPOWER-5-IEEE_DISCONNECT', `Interface ${label(pid)}: PD removed`);
  }
  // Tunnel 介面
  for (const [id, now] of Object.entries(b.gre || {})) {
    const was = (a.gre || {})[id];
    if (!was || !ios) continue;
    const L = longIf(ifLabel(id));
    if (now.recur && now.recur !== was.recur) ev(5, 'TUN-5-RECURDOWN', `${L} temporarily disabled due to recursive routing`);
    if (now.up !== was.up && !now.admin) ev(5, 'LINEPROTO-5-UPDOWN', `Line protocol on Interface ${L}, changed state to ${now.up ? 'up' : 'down'}`);
  }
  // OSPF 鄰居
  for (const [k, n] of Object.entries(b.nbr)) {
    if (!a.nbr[k]) ev(5, 'OSPF-5-ADJCHG', `Process ${n.pid || 1}, Nbr ${fmtIp(n.rid)} on ${longIf(ifLabel(k.split('|')[1]))} from LOADING to FULL, Loading Done`);
  }
  for (const [k, n] of Object.entries(a.nbr)) {
    if (!b.nbr[k]) ev(5, 'OSPF-5-ADJCHG', `Process ${n.pid || 1}, Nbr ${fmtIp(n.rid)} on ${longIf(ifLabel(k.split('|')[1]))} from FULL to DOWN, Neighbor Down: ${n.st === 'dying' ? 'Dead timer expired' : 'Interface down or detached'}`);
  }
  // OSPFv3 鄰居（舊的快照可能沒有 nbr6）
  for (const [k, n] of Object.entries(b.nbr6 || {})) {
    if (!(a.nbr6 || {})[k]) ev(5, 'OSPFv3-5-ADJCHG', `Process 1, Nbr ${fmtIp(n.rid)} on ${longIf(ifLabel(k.split('|')[1]))} from LOADING to FULL, Loading Done`);
  }
  for (const [k, n] of Object.entries(a.nbr6 || {})) {
    if (!(b.nbr6 || {})[k]) ev(5, 'OSPFv3-5-ADJCHG', `Process 1, Nbr ${fmtIp(n.rid)} on ${longIf(ifLabel(k.split('|')[1]))} from FULL to DOWN, Neighbor Down: ${n.st === 'dying' ? 'Dead timer expired' : 'Interface down or detached'}`);
  }
  if (b.norid6 && !a.norid6) ev(4, 'OSPFv3-4-NORTRID', 'Process 1 could not pick a router-id, please configure manually');
  // VRRP
  for (const [id, st] of Object.entries(b.vrrp)) {
    const was = a.vrrp[id];
    if (!was || was === st) continue;
    const fi = d.ifaces.find((x) => x.id === id), v = (fi && fi.vrrp) || {};
    const g = v.group != null && v.group !== '' ? +v.group : 1;
    if (v.proto === 'hsrp') ev(5, 'HSRP-5-STATECHANGE', `${longIf(ifLabel(id))} Grp ${g} state ${HSRP_CAP[was]} -> ${HSRP_CAP[st]}`);
    else ev(6, 'VRRP-6-STATECHANGE', `${ifLabel(id)} Grp ${g} state ${CAP[was]} -> ${CAP[st]}`);
  }
  // VPN 通道
  for (const [name, t] of Object.entries(b.tun)) {
    const was = a.tun[name];
    if (!was || was.up === t.up || t.peer == null) continue;
    ev(5, 'CRYPTO-5-SESSION_STATUS', `Crypto tunnel is ${t.up ? 'UP' : 'DOWN'}  .  Peer ${fmtIp(t.peer)}:500       Id: ${fmtIp(t.peer)}`,
      `logid="0101037138" type="event" subtype="vpn" level="notice" vd="root" logdesc="IPsec connection status changed" msg="IPsec connection status change" action="tunnel-${t.up ? 'up' : 'down'}" remip=${fmtIp(t.peer)} vpntunnel="${name}"`);
  }
  // IP 位址衝突、DHCP 發放前 ping 到有人在用
  for (const [id, ip] of Object.entries(b.dupIp)) {
    if (a.dupIp[id] === ip) continue;
    const i = d.ifaces.find((x) => x.id === id), other = i && state.devices[i.rt.conflict];
    const mac = other && (other.ifaces.find((x) => x.rt && x.rt.ip === ip) || {}).rt;
    ev(4, 'IP-4-DUPADDR', `Duplicate address ${fmtIp(ip)} on ${longIf(ifLabel(id))}, sourced by ${mac ? dotMac(mac.mac) : 'unknown'}`);
  }
  for (const ip of b.pool) if (!a.pool.includes(ip)) ev(4, 'DHCPD-4-PING_CONFLICT', `DHCP address conflict:  server pinged ${fmtIp(ip)}.`);
  // 802.1X
  for (const [pid, st] of Object.entries(b.auth)) {
    if (a.auth[pid] === st) continue;
    const m = peerMac(pid);
    ev(5, st === 'ok' ? 'DOT1X-5-SUCCESS' : 'DOT1X-5-FAIL', `Authentication ${st === 'ok' ? 'successful' : 'failed'} for client (${m ? dotMac(m) : 'Unknown MAC'}) on Interface ${label(pid)}`);
  }
}

/**
 * CDP 每收到一次對方的通告就比對一次：雙工不一致、Native VLAN 不一致都會抱怨，直到修好為止。
 * 要收得到對方的 CDP 才知道對方的設定：任何一端把 CDP 關掉，這些訊息就不會出現
 */
function cdpNag(state, d, snap, at) {
  if (!isIos(d)) return;
  const label = (dev, p) => longIf((dev.ports.find((q) => q.id === p) || {}).label || p);
  const entry = (pid, x) => ((((state.dyn.nb || {})[d.id] || {})[pid] || {})['cdp|' + x.id]);
  const live = new Set();
  for (const [pid, v] of Object.entries(snap.dup)) {
    const l = state.rt.links[d.id + ':' + pid], x = l && state.devices[l.dev];
    if (!x || !heardVia(state, d, pid, 'cdp', x.id)) continue;
    live.add(pid);
    if (at[pid] != null && state.clock - at[pid] < 60) continue;
    at[pid] = state.clock;
    const [mine, peer] = v.split('|');
    const txt = (dx) => (dx === 'half' ? 'half duplex' : 'not half duplex');
    logEvent(state, d, 4, 'CDP-4-DUPLEX_MISMATCH', `duplex mismatch discovered on ${label(d, pid)} (${txt(mine)}), with ${x.name} ${label(x, l.port)} (${txt(peer)}).`);
  }
  if (d.sw && d.sw.mode === 'vlan') {
    for (const [pid, pc] of Object.entries(d.sw.ports)) {
      const l = state.rt.links[d.id + ':' + pid], x = l && state.devices[l.dev];
      const e = x && entry(pid, x), op = d.rt.dtp && d.rt.dtp[pid];
      if (!e || e.info.native == null || !op || op.oper === 'down' || pc.mode === 'routed') continue;
      const mine = op.oper === 'trunk' ? pc.native : pc.vlan;
      if (mine === e.info.native) continue;
      const k = 'nv:' + pid;
      live.add(k);
      if (at[k] != null && state.clock - at[k] < 60) continue;
      at[k] = state.clock;
      logEvent(state, d, 4, 'CDP-4-NATIVE_VLAN_MISMATCH', `Native VLAN mismatch discovered on ${label(d, pid)} (${mine}), with ${x.name} ${label(x, l.port)} (${e.info.native}).`);
    }
  }
  for (const k of Object.keys(at)) if (!live.has(k)) delete at[k];
}

/** 每次重新計算之後呼叫：NTP 輪詢、找出這一次發生的事件並記下來、把訊息送到 Syslog 伺服器 */
/** archive 的 time-period：每隔幾分鐘自動封存一份 running-config（時間跳很多時一次最多補 20 份，反正只留 maximum 份） */
function archiveTick(state, boot) {
  const t = (state.dyn.archT ||= {}), down = state.down || {};
  for (const d of Object.values(state.devices)) {
    const a = d.archive;
    if (!isIos(d) || !a || !a.path || !(+a.period > 0) || down[d.id]) { delete t[d.id]; continue; }
    const per = +a.period * 60;
    if (!t[d.id] || t[d.id].per !== per) t[d.id] = { per, next: state.clock + per };
    if (!boot) for (let n = 0; state.clock >= t[d.id].next && n < 20; n++) { archiveRunning(state, d); t[d.id].next += per; }
    while (state.clock >= t[d.id].next) t[d.id].next += per;
    state.rt.pending.push({ at: t[d.id].next, dev: d.id, kind: 'archive', text: `${d.name}：archive time-period ${a.period} 分鐘，定時封存設定` });
  }
}
export function opsAfter(state) {
  const dyn = state.dyn, boot = !!dyn.boot, down = state.down || {};
  ntpTick(state, boot);
  archiveTick(state, boot);
  discTick(state);
  girTick(state); // NX-OS 的維護模式：離開之後 120 秒拍 after_maintenance 快照
  for (const d of Object.values(state.devices)) {
    if (!d.mgmt || !(isIos(d) || d.kind === 'firewall')) continue;
    const c = (dyn.clk[d.id] ||= {});
    if (down[d.id] || state.rt.off[d.id]) { delete dyn.ev[d.id]; continue; }
    if (c.restarted) {
      // 開機過程中遇到的問題（指定的映像檔不能用，改用別的）會先印在 console 上
      for (const n of c.bootNotes || []) rawLog(state, d, 3, n);
      delete c.bootNotes;
      logEvent(state, d, 5, 'SYS-5-RESTART', 'System restarted --', `logid="0100032009" type="event" subtype="system" level="information" vd="root" logdesc="System restarted" msg="Fortigate started${d.fw ? ' v' + d.fw.ver : ''}"`);
      queueTrap(state, d, 'coldStart', {});
    }
    const snap = snapshot(state, d);
    let prev = dyn.ev[d.id];
    if (c.restarted) {
      // 剛開完機：有接線的介面會一個一個亮起來
      delete c.restarted;
      prev = { port: Object.fromEntries(d.ports.map((p) => [p.id, 'down'])), nbr: {}, nbr6: {}, norid6: false, vrrp: {}, tun: {}, dup: {}, dupIp: {}, pool: [], auth: {} };
    }
    if (prev && !boot) diffDevice(state, d, prev, snap);
    else {
      // 開機時就插著第三方的收發器：開機過程中就記下來了
      for (const p of d.ports) {
        if (snap.port[p.id] !== 'gbic') continue;
        logEvent(state, d, 4, 'PHY-4-UNSUPPORTED_TRANSCEIVER', `Unsupported transceiver found in ${p.label}`);
        logEvent(state, d, 4, 'PM-4-ERR_DISABLE', `gbic-invalid error detected on ${p.label}, putting ${p.label} in err-disable state`);
      }
    }
    snap.dupAt = (prev && prev.dupAt) || {};
    if (!boot) cdpNag(state, d, snap, snap.dupAt);
    dyn.ev[d.id] = snap;
  }
  for (const id of Object.keys(dyn.ev)) if (!state.devices[id]) delete dyn.ev[id];
  debugTick(state);
  pruneVty(state);
  nmsTick(state);
  flushSyslog(state);
  flushTraps(state);
}
