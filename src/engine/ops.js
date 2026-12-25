// 設備的維運面：每台設備自己的時鐘、NTP 對時、事件紀錄 (logging) 與 Syslog
//
// state.dyn.clk[設備]   = { boot, set?, ntp? }        開機時間、手動設定的時間、NTP 的狀態
//   ntp = { synced, peer, ref, stratum, clash, as: { 伺服器位址: { key, poll, okSince, reach, ok, sel, ref, stratum, why, lostAt, lastOk } } }
// state.dyn.log[設備]   = [{ n, t, sev, line }]       設備自己的紀錄緩衝區（RAM，重開機就沒了）
// state.dyn.syslog[伺服器] = [{ n, t, ip, dev, sev, line }]   Syslog 伺服器收到的訊息
// state.dyn.ev[設備]    = 上一次看到的狀態，用來比對出「發生了什麼事」
import { electActive } from './stack.js';
import { nfReboot } from './netfilter.js';
import { mgmtSpec } from './mgmtsrc.js';
import { parseIp, fmtIp } from './ip.js';
import { transact, macsBehind, closeFlow, poeTable } from './sim.js';
import { isIos, archiveRunning } from './ios.js';
import { isNexus } from './mtu.js';
import { eemOnLog } from './eem.js';
import { linkInfo, CATALOG } from './model.js';
import { ensureFlash, bootPick, isCiscoOs, IMAGES } from './files.js';
import { nmsTick, queueTrap, flushTraps } from './snmp.js';
import { discTick, heardVia } from './disc.js';
import { debugTick } from './debug.js';
import { dlbCfg } from './ecmp.js';
import { powerOff } from './power.js';
import { girTick } from './nxgir.js';
import { schedTick } from './nxsched.js';
import { mdsTick } from './mdsfw.js';
import { ensureInetFtp } from './pubftp.js';
import { ensureInetBlock } from './utm.js';
import { zone } from './tz.js';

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
/** 硬體時鐘也不準：關卡開始時，每台設備已經快或慢了三分鐘以內 */
const drift = (d) => ((hashStr(d.id + '/rtc') % 361) - 180) * 1000;
/**
 * 石英振盪器的誤差：每台設備固定快或慢 5 – 50 ppm（一天差 0.4 – 4 秒），方向和硬體時鐘原本的誤差一樣。
 * 沒有對時的時鐘會照這個速度越差越多；對過時再失去同步的，NTP 已經把振盪器的誤差修正掉大半，只剩十分之一
 */
export const ppmOf = (d) => (drift(d) < 0 ? -1 : 1) * (5 + (hashStr(d.id + '/ppm') % 46));
const skew = (d, secs, k = 1) => secs * ppmOf(d) * 1e-3 * k; // 秒 × ppm × 10⁻⁶ × 1000 毫秒

/**
 * www.wikipedia.org（Wikimedia 的 operations/dns）：templates/wikipedia.org 的「www 1D IN CNAME dyna.wikimedia.org.」；
 * dyna.wikimedia.org 是 gdnsd 依地區回答的（DYNA geoip!text-addrs，TTL 180 秒），geo-maps 裡台灣排第一的是新加坡的 eqsin，
 * geo-resources 的 text-addrs：eqsin 是 103.102.166.224 與 2001:df2:e500:ed1a::1。
 * 這個位址反查是 text-lb.eqsin.wikimedia.org（PTR 的 TTL 3600；正查的 A 是 Netbox 產生的，公共 DNS 的快取看到的剩餘時間都在 300 以內，當作 300）；
 * 80 是 HAProxy（一律轉到 HTTPS）、443 是 HAProxy 解開 TLS 再交給 ATS 與 MediaWiki（ui/wmf-web.js）。
 * en.wikipedia.org 一樣是「1D IN CNAME dyna.wikimedia.org.」；wikipedia.org 本身是 DYNA（跟 dyna 一樣依地區回答，TTL 180）——
 * 2026-12-23 問 ns0.wikimedia.org 查過
 */
export const INET_WIKI = { ip: '103.102.166.224', ip6: '2001:df2:e500:ed1a::1', ptr: 'text-lb.eqsin.wikimedia.org' };
/** 網際網路上要有 www.wikipedia.org、en.wikipedia.org 與 wikipedia.org（舊存檔裡沒有，這裡補上）：inet.rr 是有 CNAME、各自有 TTL 的名稱；有 IPv6 的網際網路（inet.dns6）也給 AAAA */
export function ensureInetWiki(d) {
  if (!d.inet || d.inet.transit) return;
  let h = d.inet.hosts.find((x) => x.ip === INET_WIKI.ip);
  if (!h) d.inet.hosts.push((h = { ip: INET_WIKI.ip, name: 'Wikimedia（新加坡 eqsin）', services: [] }));
  for (const port of [80, 443]) if (!h.services.some((s) => s.proto === 'tcp' && +s.port === port)) h.services.push({ proto: 'tcp', port });
  h.ptr = INET_WIKI.ptr;
  const rr = (d.inet.rr ||= {});
  for (const n of ['www.wikipedia.org', 'en.wikipedia.org']) if (!rr[n]) rr[n] = { cname: 'dyna.wikimedia.org', ttl: 86400 };
  if (!rr['wikipedia.org']) rr['wikipedia.org'] = { a: INET_WIKI.ip, ttl: 180 };
  if (!rr['dyna.wikimedia.org']) rr['dyna.wikimedia.org'] = { a: INET_WIKI.ip, ttl: 180 };
  if (!rr[INET_WIKI.ptr]) rr[INET_WIKI.ptr] = { a: INET_WIKI.ip, ttl: 300 };
  if (d.inet.dns6 && !h.ip6) h.ip6 = INET_WIKI.ip6;
  if (h.ip6) for (const n of ['dyna.wikimedia.org', 'wikipedia.org']) if (!rr[n].aaaa) rr[n].aaaa = h.ip6;
  if (h.ip6 && !rr[INET_WIKI.ptr].aaaa) rr[INET_WIKI.ptr].aaaa = h.ip6;
}

/** 網際網路上要有一台公用的 NTP 伺服器（舊存檔裡沒有，這裡補上） */
export function ensureInetNtp(d) {
  if (!d.inet || d.inet.transit) return; // 只是轉送流量的 ISP 自己不提供這些服務
  if (!d.inet.hosts.some((h) => h.ip === INET_NTP)) d.inet.hosts.push({ ip: INET_NTP, name: 'time.google.com', services: [{ proto: 'udp', port: 123 }] });
  if (!d.inet.dns['time.google.com']) d.inet.dns['time.google.com'] = INET_NTP;
}

// ───────────────────────── 設備的時鐘 ─────────────────────────

/** 電腦與伺服器的系統時區（/etc/localtime）：區域物件（engine/tz.js） */
export const hostZone = (d) => zone(d.tz || 'Asia/Taipei') || zone('Asia/Taipei');

/** 這台電腦現在有沒有網路（有位址，而且接的埠沒有被 802.1X 擋著）：自動校時要連得到時間伺服器 */
export function hostOnline(state, d) {
  if ((state.down || {})[d.id]) return false;
  const rt = state.rt || {};
  return (d.ifaces || []).some((i) => {
    if (!i.rt || i.rt.ip == null || (i.rt.ip >>> 16) === 0xa9fe || i.rt.ip >>> 24 === 127) return false;
    if (i.bind.t !== 'port') return true;
    const l = rt.links && rt.links[d.id + ':' + i.bind.port], a = l && rt.auth && rt.auth.dot1x && rt.auth.dot1x[l.dev + ':' + l.port];
    return !!l && !(a && !a.ok);
  });
}
/** 電腦的時鐘還差多少秒：自動校時關著，或開著但還沒有網路可以對時。對好了是 0 */
export const hostSkew = (state, d) => (d.clock && +d.clock.skew && (d.clock.sync === false || !hostOnline(state, d)) ? +d.clock.skew : 0);
/** 手動改時間（timedatectl set-time、date -s、「網路設定」分頁）：ms 是要設成的時刻 */
export const setHostTime = (state, d, ms) => { d.clock = { ...(d.clock || { sync: true }), skew: Math.round((ms - SIM_EPOCH) / 1000 - (state.clock || 0)) }; };
/** 「2026-01-05 09:10[:00]」「09:10」「2026-01-05」，照這台的時區 → 毫秒；格式不對是 null */
export function parseHostTime(state, d, text) {
  const m = String(text || '').trim().match(/^(?:(\d{4})-(\d{1,2})-(\d{1,2}))?(?:(?:^|[ T])(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m || (m[1] == null && m[4] == null)) return null;
  const now = deviceTime(state, d).ms, off = hostZone(d).at(now).off * 3600000, t = new Date(now + off);
  const [Y, M, D] = m[1] != null ? [+m[1], +m[2], +m[3]] : [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()], [hh, mi, ss] = [+(m[4] || 0), +(m[5] || 0), +(m[6] || 0)];
  if (M < 1 || M > 12 || D < 1 || D > 31 || hh > 23 || mi > 59 || ss > 59) return null;
  const x = Date.UTC(Y, M - 1, D, hh, mi, ss);
  return x - hostZone(d).at(x - off).off * 3600000;
}

/**
 * 這台設備「以為」現在幾點。回傳 { ms, src, auth, sync, tz }
 *  src：ntp（已對時）、manual（clock set）、rtc（硬體時鐘）、boot（從開機算起）、os（電腦與伺服器）
 *  auth：時間可不可信（IOS 不可信時前面會有 *）；sync：目前是否和 NTP 同步
 */
export function deviceTime(state, d, depth = 0) {
  const now = state.clock || 0, wall = SIM_EPOCH + now * 1000;
  const c = (state.dyn && state.dyn.clk && state.dyn.clk[d.id]) || {};
  // 網路設備出廠是 UTC；一般的電腦裝好是台北時間（Asia/Taipei），timedatectl set-timezone 可以改（d.tz）：那一刻的縮寫與時差（有夏令時間的區域照規則）
  const tz = d.mgmt ? d.mgmt.tz || { name: 'UTC', off: 0 } : null;
  const out = (ms, src, auth, sync) => ({ ms, src, auth, sync, tz: tz || hostZone(d).at(ms) });
  // 一般的電腦：作業系統自動校時；關掉自動校時（或主機板電池沒電）的電腦，時鐘差多少就是多少
  if (!d.mgmt) { const sk = hostSkew(state, d); return out(wall + sk * 1000, 'os', true, !sk && !(d.clock && d.clock.sync === false)); }
  const n = c.ntp;
  if (n && n.synced && depth < 6) {
    // 對時對的是「上游那一台的時間」：上游自己的時鐘是錯的，下游就跟著錯
    const ref = state.devices[n.ref];
    return out(ref && ref.mgmt ? deviceTime(state, ref, depth + 1).ms : wall, 'ntp', true, true);
  }
  // c.set.rtc：硬體時鐘被重設過（換了主機板電池）的時間，和手動設定一樣會走，但不可信（前面有 *）
  if (c.set) return out(c.set.wall + (now - c.set.at) * 1000 + skew(d, now - c.set.at, c.set.free ? 0.1 : 1), c.set.free ? 'ntp' : c.set.rtc ? 'rtc' : 'manual', !c.set.rtc, false);
  if (NO_RTC.has(d.model)) { const up = now - (c.boot ?? now - UPTIME0); return out(FACTORY + up * 1000 + skew(d, up), 'boot', false, false); }
  return out(wall + drift(d) + skew(d, now), 'rtc', false, false);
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
/** 兩台伺服器報的時間差在這個範圍以內，才算「說的是同一個時間」（毫秒）。實機比的是每一台的誤差範圍 (root distance)，通常是幾十毫秒 */
export const NTP_AGREE = 500;

/**
 * 這台設備設定的 NTP 伺服器，照設定的順序。第一台在 mgmt.ntp（加上 mgmt.ntpKey、mgmt.ntpPrefer），其他的在 mgmt.ntpMore = [{ ip, key, prefer }]。
 * 回傳 [{ ip, text, key, prefer }]；key 是 0 代表這一台不驗證
 */
export function ntpServers(d) {
  const m = d.mgmt, out = [];
  if (!m) return out;
  const add = (text, key, prefer) => {
    const ip = parseIp(String(text || '').trim());
    if (ip != null && !out.some((x) => x.ip === ip)) out.push({ ip, text: fmtIp(ip), key: +key > 0 ? +key : 0, prefer: !!prefer });
  };
  add(m.ntp, m.ntpKey, m.ntpPrefer);
  for (const x of m.ntpMore || []) add(x.ip, x.key, x.prefer);
  return out;
}

function stratumOf(state, ref) {
  if (!ref || ref.kind === 'internet') return 1;
  if (!ref.mgmt) return 2; // 內部的 NTP 伺服器，通常再向公用的伺服器對時
  const n = ((state.dyn.clk[ref.id] || {}).ntp) || {};
  return n.synced ? n.stratum : +ref.mgmt.ntpMaster || 8;
}
/** 伺服器自己的時間是向誰對的（show ntp associations 的 ref clock 那一欄） */
function refidOf(state, ref) {
  if (!ref) return '.INIT.';
  if (ref.kind === 'internet') return '.GOOG.';
  if (!ref.mgmt) return INET_NTP;
  const n = (state.dyn.clk[ref.id] || {}).ntp;
  if (n && n.synced && n.peer) return n.peer;
  return +ref.mgmt.ntpMaster > 0 ? '127.127.1.1' : '.INIT.';
}

/**
 * 驗證（對稱金鑰）：mgmt.ntpKeys = { 編號: 密碼 }、mgmt.ntpTrusted = [編號]、mgmt.ntpAuth（ntp authenticate）。
 * 只有在 ntp server 那一行寫了 key 的才會驗證 — 沒寫 key 的那一台，就算開了 ntp authenticate 也照樣採信（實機就是這樣，常被忽略）。
 * 回傳空字串代表這一邊沒問題
 */
function ntpKeyWhy(d, s) {
  if (!s.key) return '';
  const m = d.mgmt, ios = isIos(d);
  if ((m.ntpKeys || {})[s.key] == null) return ios ? `ntp server ${s.text} key ${s.key}：這台沒有定義 ${s.key} 號金鑰（ntp authentication-key ${s.key} md5 <密碼>）` : `這台沒有設定 ${s.key} 號金鑰的內容`;
  if (m.ntpAuth && !(m.ntpTrusted || []).map(Number).includes(s.key)) return `${s.key} 號金鑰不在信任清單裡（ntp trusted-key ${s.key}）：開了 ntp authenticate，只採信用信任的金鑰簽過的回應`;
  return '';
}
/** 伺服器那一邊：要有同一個編號、同一個密碼的金鑰，回應才簽得出對的簽章 */
function ntpSignWhy(d, s, ref) {
  const who = !ref ? s.text : ref.kind === 'internet' ? '公用的 NTP 伺服器' : ref.name;
  const have = ref && ref.mgmt ? (ref.mgmt.ntpKeys || {})[s.key] : null;
  if (have == null) return `${who} 沒有 ${s.key} 號金鑰：它回的是沒有簽章的 crypto-NAK，這台不採信`;
  if (String(have) !== String(d.mgmt.ntpKeys[s.key])) return `${who} 的 ${s.key} 號金鑰和這台的密碼不一樣：回應的簽章驗不過，被丟掉了`;
  return '';
}

const fmtGap = (ms) => {
  const s = Math.abs(ms) / 1000, day = 86400;
  return s >= 730 * day ? `${Math.round(s / (365.25 * day))} 年左右` : s >= 2 * day ? `${Math.round(s / day)} 天` : s >= 7200 ? `${Math.round(s / 3600)} 小時` : s >= 120 ? `${Math.round(s / 60)} 分鐘` : s >= 10 ? `${Math.round(s)} 秒` : `${s.toFixed(1)} 秒`;
};

/**
 * NTP 目前的狀態，給 show ntp status / associations 與設定頁面用。
 * server、reach、why… 這幾個是「主要的那一台」：已經同步就是 sys.peer，還沒同步就是第一台；peers 是每一台各自的狀態
 */
export function ntpInfo(state, d) {
  const c = (state.dyn && state.dyn.clk && state.dyn.clk[d.id]) || {};
  const n = c.ntp && c.ntp.as ? c.ntp : null;
  const master = d.mgmt && +d.mgmt.ntpMaster > 0 ? +d.mgmt.ntpMaster : 0;
  const now = state.clock || 0, wall = SIM_EPOCH + now * 1000, mine = d.mgmt ? deviceTime(state, d).ms : wall;
  const peers = ntpServers(d).map((s) => {
    const a = (n && n.as[s.text]) || null, reachable = !!(a && a.okSince != null), ref = reachable ? state.devices[a.ref] : null;
    return {
      ip: s.ip, text: s.text, key: s.key, prefer: s.prefer, sel: a ? a.sel || '' : '', reach: a ? a.reach || 0 : 0, why: a ? a.why || '' : '', reachable,
      stratum: reachable && a.stratum ? a.stratum - 1 : 16, ref: ref ? ref.id : null, refid: refidOf(state, ref), authed: reachable && !!s.key,
      wait: a && !a.ok && a.okSince != null ? Math.max(0, a.okSince + ntpNeed(d) - now) : 0,
      when: a ? Math.floor(now - a.poll) : 0, next: a ? Math.max(0, Math.ceil(a.poll + NTP_POLL - now)) : 0,
      lost: !!(a && a.ok && a.lostAt != null), hops: a ? a.hops || 0 : 0,
      // 這台伺服器的時間和自己的時間差多少（毫秒）
      offset: ref ? (ref.mgmt ? deviceTime(state, ref).ms : wall) - mine : 0,
    };
  });
  const main = (n && n.synced && peers.find((p) => p.text === n.peer)) || peers[0] || null;
  return {
    server: main ? main.ip : null, master, synced: !!(n && n.synced), lost: !!(n && n.synced && main && main.lost),
    stratum: n && n.synced ? n.stratum : master || 16, serverStratum: main ? main.stratum : 16,
    reach: main ? main.reach : 0, why: main ? main.why : '',
    // 還在累積輪詢次數：再多久會採信
    wait: main && !(n && n.synced) ? main.wait : 0,
    reachable: !!(main && main.reachable), when: main ? main.when : 0, next: main ? main.next : 0,
    peers, clash: n && !n.synced ? n.clash || '' : '', auth: !!(d.mgmt && d.mgmt.ntpAuth),
  };
}

/**
 * show ntp associations 的 delay / offset / disp（毫秒，都是字串）。
 * delay 照來回經過幾段線估；offset 是伺服器的時間減掉自己的時間 — sys.peer 已經校到一樣了，只剩不到一毫秒的抖動；
 * disp 剛開始很大，連續收到八次回應才降到一毫秒上下
 */
export function ntpNums(state, d, p) {
  if (!p.reachable) return { delay: '0.000', offset: '0.000', disp: '15937.500' };
  const j = hashStr(`${d.id}|${p.text}|${Math.floor((state.clock || 0) / NTP_POLL)}`);
  const far = p.ref && state.devices[p.ref] && state.devices[p.ref].kind === 'internet' ? 9 : 0;
  const delay = 0.4 + far + (p.hops || 1) * 0.45 + (j % 300) / 1000;
  const offset = (p.sel === '*' ? 0 : p.offset) + (((j >>> 9) % 1800) - 900) / 1000;
  let got = 0;
  for (let b = 0; b < 8; b++) if (p.reach & (1 << b)) got++;
  const disp = got >= 8 ? 0.06 + ((j >>> 20) % 1900) / 1000 : [15937.5, 7937.5, 3937.5, 1937.5, 937.5, 437.5, 187.5, 62.5][got] + ((j >>> 20) % 400) / 1000;
  return { delay: delay.toFixed(3), offset: offset.toFixed(3), disp: disp.toFixed(3) };
}

function ntpTick(state, boot) {
  // 關卡一開始當作已經運作很久：一層一層往下對時都已經完成，所以多跑幾輪
  for (let round = 0; round < (boot ? 3 : 1); round++) ntpRound(state, boot, round);
}

function ntpRound(state, boot, round) {
  const now = state.clock, down = state.down || {}, devs = Object.values(state.devices), wall = SIM_EPOCH + now * 1000;
  const dead = (d) => !!down[d.id] || !!state.rt.off[d.id];
  // 哪些設備可以回答 NTP：設成 ntp master，或自己已經向上游對好時的 IOS 設備
  for (const d of devs) {
    if (!d.mgmt || !d.rt) continue;
    const n = (state.dyn.clk[d.id] || {}).ntp;
    d.rt.ntpServe = !dead(d) && isIos(d) && !!(+d.mgmt.ntpMaster > 0 || (n && n.synced));
  }
  for (const d of devs) {
    // 電腦：自動校時開著、也有網路 → 對好了，之後就算斷線時間也是對的
    if (!d.mgmt) { if (d.clock && d.clock.skew && !hostSkew(state, d)) delete d.clock.skew; continue; }
    const c = (state.dyn.clk[d.id] ||= {});
    const servers = ntpServers(d);
    if (!servers.length || dead(d)) { delete c.ntp; continue; }
    let n = c.ntp;
    if (n && !n.as) {
      // 舊存檔只記一台伺服器：搬成「每台伺服器各一份」的格式
      const old = n, k = old.srv != null ? fmtIp(old.srv) : '';
      n = c.ntp = { synced: !!old.synced && k === servers[0].text, as: {} };
      if (k === servers[0].text) {
        n.as[k] = { key: servers[0].key, poll: old.poll, okSince: old.okSince, reach: old.reach || 0, ok: !!old.synced, ref: old.ref, stratum: old.stratum, why: old.why || '', lostAt: old.lostAt ?? null, lastOk: old.lastOk };
        if (n.synced) Object.assign(n, { peer: k, ref: old.ref, stratum: old.stratum });
      }
    }
    if (!n) n = c.ntp = { synced: false, as: {} };
    for (const k of Object.keys(n.as)) if (!servers.some((s) => s.text === k)) delete n.as[k];
    const need = ntpNeed(d);
    for (const s of servers) {
      let a = n.as[s.text];
      if (!a || (a.key || 0) !== s.key) a = n.as[s.text] = { key: s.key, poll: -1e9, okSince: null, reach: 0, ok: false };
      if (now - a.poll >= NTP_POLL || (boot && (round === 0 || a.okSince == null))) {
        a.poll = now;
        let why = ntpKeyWhy(d, s), ref = null, hops = 0;
        if (!why) {
          const r = transact(state, d.id, { proto: 'udp', dst: s.ip, dport: 123, quiet: true, ...mgmtSpec(d, 'ntp') });
          if (!r.ok) why = r.reason || '沒有回應';
          else { ref = state.devices[r.responder]; hops = (r.hops || []).length; if (s.key) why = ntpSignWhy(d, s, ref); }
        }
        if (!why) {
          a.ref = ref ? ref.id : null; a.why = ''; a.hops = hops;
          a.stratum = stratumOf(state, ref) + 1;
          if (a.okSince == null) a.okSince = boot ? -1e9 : now;
          a.reach = boot ? 255 : ((a.reach << 1) | 1) & 255;
          a.lostAt = null;
          a.lastOk = now;
        } else {
          a.why = why; a.okSince = null;
          a.reach = (a.reach << 1) & 255;
          // 第一次沒收到回應的那一次輪詢，是上一次成功之後的下一輪（時間一次跳很多的時候也要算對）
          if (a.ok && a.lostAt == null) a.lostAt = Math.min(now, (a.lastOk ?? now) + NTP_POLL);
        }
      }
      if (!a.ok && a.okSince != null && now - a.okSince >= need) a.ok = true;
      // 連續八次輪詢都沒有回應：這一台不再列入考慮
      if (a.ok && a.lostAt != null && now - a.lostAt >= 8 * NTP_POLL) a.ok = false;
      a.sel = '';
    }
    // 選時間來源：找出「報的時間互相對得上」的最大一群，而且要超過一半 — 對不上的是 falseticker。
    // 兩台互相矛盾時沒有過半數，分不出誰對，兩台都不採信（所以伺服器要嘛一台，要嘛三台以上）
    const timeOf = (a) => { const r = state.devices[a.ref]; return r && r.mgmt ? deviceTime(state, r).ms : wall; };
    const cands = servers.filter((s) => n.as[s.text].ok).map((s) => ({ s, a: n.as[s.text], t: timeOf(n.as[s.text]) }));
    let best = [];
    for (const x of cands) { const g = cands.filter((y) => Math.abs(y.t - x.t) <= NTP_AGREE); if (g.length > best.length) best = g; }
    const good = best.length * 2 > cands.length ? best : [];
    for (const x of cands) x.a.sel = good.includes(x) ? '+' : 'x';
    // sys.peer：有 prefer 的優先，其次 stratum 小的，再其次照設定的順序
    const pick = good.slice().sort((x, y) => (+y.s.prefer - +x.s.prefer) || (x.a.stratum - y.a.stratum))[0];
    const was = n.synced, prev = n.peer, first = servers[0].text;
    if (pick) {
      pick.a.sel = '*';
      Object.assign(n, { synced: true, peer: pick.s.text, ref: pick.a.ref, stratum: pick.a.stratum, clash: '' });
      if (!was) delete c.set;
      if (!boot && (!was || prev !== n.peer)) logEvent(state, d, 5, 'NTP-5-PEERSYNC', `NTP synced to peer ${n.peer}`, `logid="0100020027" type="event" subtype="system" level="notice" vd="root" logdesc="NTP server status" msg="The system time has been synchronized with NTP server ${n.peer}"`);
    } else {
      if (cands.length >= 2) {
        const far = cands.slice(1).reduce((m, x) => (Math.abs(x.t - cands[0].t) > Math.abs(m.t - cands[0].t) ? x : m), cands[1]);
        n.clash = `${cands.length} 台伺服器報的時間對不起來（${cands[0].s.text} 和 ${far.s.text} 差了 ${fmtGap(far.t - cands[0].t)}），沒有過半數一致，分不出誰是對的：全部當成 falseticker，一台都不採信`;
      } else n.clash = '';
      if (was) {
        // 時鐘不會跳回去，而是照原本的速度自己走下去
        c.set = { at: now, wall: deviceTime(state, d).ms, free: true };
        n.synced = false;
        logEvent(state, d, 4, 'NTP-4-UNSYNC', 'NTP sync is lost', `logid="0100020027" type="event" subtype="system" level="warning" vd="root" logdesc="NTP server status" msg="NTP server ${prev || first} is unreachable"`);
      }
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
  hub4: 2, sw5: 5, sw8: 5, homerouter: 60, ap: 60, erx: 60, c2960: 120, c2960p: 120, isr4321: 180, isr4331: 180, c9300: 240, c9300u: 240, n93180: 240, n9332: 240, n9364: 240, n9332d: 240, mds9148t: 240, mds9132t: 240,
  fg60f: 70, fg100f: 90, pc: 30, laptop: 20, phone: 20, printer: 30, wprinter: 30, nas: 90, tower: 90, rack1u: 150, gpusrv: 240, gpusrv8: 300, stornode: 180, ipphone: 90,
  c9800: 360, c9120: 150, // 9800-L 開機大約六分鐘；AP 開機之後還要再花半分鐘找 WLC、加入
  ucs6454: 600, ucs6454i: 600, ucsb200: 300, ucsx210c: 300, ucsc220: 300, // FI 升級時重新開機大約十分鐘；刀鋒與機架式伺服器開機要先跑 BIOS 與 VIC 的初始化
};
export const bootTime = (d) => BOOT_TIME[d.model] ?? 30;

/** 記憶體裡的東西全部消失：ARP、MAC 位址表、連線表、VPN 的 SA、紀錄緩衝區、登入的連線；連接埠要重新走一次 STP */
function wipe(state, d) {
  const dyn = state.dyn, c = (dyn.clk[d.id] ||= {});
  // 主機：連線、sshd、發到哪一號 pid、logind 的 session 編號、被洪水打的紀錄都從頭來
  for (const k of ['arp', 'mac', 'ct', 'log', 'vty', 'login', 'ifc', 'dbg', 'dbgSeen', 'sniff', 'dflow', 'con', 'cap', 'rid', 'nb', 'ndTx', 'socks', 'sshd', 'npid', 'lsess', 'flood', 'recent']) if (dyn[k]) delete dyn[k][d.id];
  // 主機的 netfilter 規則在核心的記憶體裡：重新開機就沒了，只剩開機時載入的（ufw.service 讀 /etc/ufw 的那一份；沒有 netfilter-persistent）
  nfReboot(d);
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
  const sdns = Object.values(state.devices).some((d) => d.dnsf && Object.keys(d.dnsf).length); // 有 FortiGate 設了 DNS 過濾：封鎖頁面的伺服器要連得到
  // 電源供應器沒有電的設備和關機一樣：電回來之後要重新開機（第一次計算時的狀態當作早就這樣了）
  const noPower = powerOff(state, CATALOG);
  for (const d of Object.values(state.devices)) {
    const c = (dyn.clk[d.id] ||= {});
    if (c.boot == null) c.boot = first ? now - UPTIME0 : now;
    if (d.sw && c.jumbo == null) c.jumbo = +d.sw.jumbo || 1500; // 目前生效的 Jumbo MTU（Catalyst 2960 改了要重新開機）
    if (c.dlb === undefined) c.dlb = dlbCfg(d); // 目前生效的動態負載平衡（hardware profile dlb 要重新開機才換）
    const dead = !!down[d.id] || !!noPower[d.id];
    ensureFlash(d);
    if (dead && !c.off) c.downAt = now; // 斷電的那一刻（journal 的那一次開機到這裡為止，沒有正常關機）
    // 按下 reload，或剛從關機變成開機：記憶體清空，開始計算開機時間
    if (!dead && (c.reload || c.off)) {
      // 上一次開機到這裡結束：reload 是正常的重新開機，斷電是沒有關機就沒了。開機途中又斷電的不算（那一次還沒開起來）
      if (!c.prev) c.prev = { b: c.boot, end: c.off ? c.downAt ?? now : now, clean: !c.off };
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
      if (now >= c.up) {
        // 開機完成：時鐘從這一刻重新開始（c.boots：關卡開始之後重新開機過幾次；c.hist：以前的每一次開機，engine/journal.js 的 --list-boots）
        if (c.prev) { (c.hist ||= []).push(c.prev); if (c.hist.length > 20) c.hist.shift(); delete c.prev; }
        c.boot = c.up; c.restarted = true; c.boots = (c.boots || 0) + 1; delete c.up; delete c.downAt;
      }
      else booting[d.id] = c.up - now;
    }
    if (d.kind === 'internet') { ensureInetNtp(d); ensureInetFtp(d); ensureInetWiki(d); if (sdns) ensureInetBlock(d); }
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
  const s = { port: {}, errN: {}, nbr: {}, nbr6: {}, norid6: false, vrrp: {}, vbad: {}, tun: {}, gre: {}, dup: {}, dupIp: {}, pool: [], auth: {}, psv: {}, stormF: {}, poe: {}, loopinc: {}, lag: {} };
  // Port-channel 的成員：綁好的 P、和 Port-channel 不相容的（x: 加上原因）、收不到 LACP 的、其他原因停用的
  for (const [pid, l] of Object.entries(d.rt.lag || {})) s.lag[pid] = l.state === 'bundled' ? 'P' : l.state !== 'suspended' ? 'D' : l.ios ? `x:${l.vs}|${l.ios}` : l.noLacp ? 'nolacp' : 's';
  // Loop Guard 擋下的埠（每個 VLAN 各記一筆）
  for (const [pid, vl] of Object.entries((d.rt.stp && d.rt.stp.loopinc) || {})) for (const v of vl) s.loopinc[pid + '|' + v] = true;
  const shutIf = (pid) => d.ifaces.some((i) => i.shut && i.bind.t === 'port' && i.bind.port === pid);
  for (const p of d.ports) {
    const pc = d.sw && d.sw.ports[p.id], err = d.rt.err && d.rt.err[p.id];
    const ed = state.dyn.errdis && state.dyn.errdis[d.id + ':' + p.id];
    if (ed) s.errN[p.id] = ed.n || 1; // 第幾次被關：recovery 打開之後馬上又被關，前後的狀態一樣，要靠這個看出來
    s.port[p.id] = (pc && pc.shut) || shutIf(p.id) ? 'admin' : err === 'root' ? 'rootinc' : err === 'bpdu' ? 'bpdu' : err === 'storm' ? 'storm' : err === 'gbic' ? 'gbic' : err === 'udld' ? 'udld' : err ? 'psec' : state.rt.links[d.id + ':' + p.id] ? 'up' : 'down';
    if (s.port[p.id] === 'rootinc') (s.riV ||= {})[p.id] = (d.rt.rootInc || {})[p.id] || 1; // Root Guard：哪個 VLAN 被搶
    // Port Security 的 restrict：每次有新的違規 MAC 記一筆
    const pr = state.dyn.psec && state.dyn.psec[d.id + ':' + p.id];
    if (pr && pr.viol && pc && pc.ps && pc.ps.on && pc.ps.mode === 'restrict') s.psv[p.id] = pr.last;
    const li = state.rt.links[d.id + ':' + p.id] && linkInfo(state, d.id, p.id);
    if (li && li.mismatch) s.dup[p.id] = li.duplex + '|' + li.peerDuplex;
    const a = pc && pc.dot1x && state.rt.auth && state.rt.auth.dot1x[d.id + ':' + p.id];
    if (a && state.rt.links[d.id + ':' + p.id]) s.auth[p.id] = a.ok ? 'ok' : 'fail';
    const pe = p.poe && state.rt.poe && state.rt.poe[d.id + ':' + p.id];
    if (pe) s.poe[p.id] = pe.state === 'under' ? 'on' : pe.state; // under：交換器這一邊照樣是供電中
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
    if (i.vrrp && i.vrrp.on && i.rt.vrrp && i.rt.vrrp.badAuth) s.vbad[i.id] = i.rt.vrrp.badAuth.map((p) => p.dev + '/' + p.ip);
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
  const ERR_TXT = { bpdu: 'bpduguard', psec: 'psecure-violation', storm: 'storm-control', gbic: 'gbic-invalid', udld: 'udld' };
  const vlName = (s, pid) => 'VLAN' + String((s.riV || {})[pid] || 1).padStart(4, '0');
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
      if (was === 'rootinc') { ev(2, 'SPANTREE-2-ROOTGUARD_UNBLOCK', `Root guard unblocking port ${L} on ${vlName(a, pid)}.`); continue; }
      linkMsg(pid, true);
    } else if (now === 'admin') {
      ev(5, 'LINK-5-CHANGED', `Interface ${L}, changed state to administratively down`,
        `logid="0100020099" type="event" subtype="system" level="information" vd="root" logdesc="Interface status changed" action="interface-stat-change" status="DOWN" msg="Link monitor: Interface ${fgIf(pid)} was turned down"`);
      if (ios && wasUp) ev(5, 'LINEPROTO-5-UPDOWN', `Line protocol on Interface ${L}, changed state to down`);
      if (wasUp) queueTrap(state, d, 'linkDown', { ifName: L, admin: true }); // ifAdminStatus = down
    } else if (now === 'rootinc') {
      ev(2, 'SPANTREE-2-ROOTGUARD_BLOCK', `Root guard blocking port ${L} on ${vlName(b, pid)}.`);
    } else if (now === 'bpdu') {
      ev(2, 'SPANTREE-2-BLOCK_BPDUGUARD', `Received BPDU on port ${S} with BPDU Guard enabled. Disabling port.`);
      ev(4, 'PM-4-ERR_DISABLE', `bpduguard error detected on ${S}, putting ${S} in err-disable state`);
      if (wasUp) linkMsg(pid, false);
    } else if (now === 'psec') {
      ev(4, 'PM-4-ERR_DISABLE', `psecure-violation error detected on ${S}, putting ${S} in err-disable state`);
      ev(2, 'PORT_SECURITY-2-PSECURE_VIOLATION', `Security violation occurred, caused by MAC address ${badMac(pid)} on port ${L}.`);
      if (wasUp) linkMsg(pid, false);
    } else if (now === 'udld') {
      ev(4, 'UDLD-4-UDLD_PORT_DISABLED', `UDLD disabled interface ${S}, unidirectional link detected`);
      ev(4, 'PM-4-ERR_DISABLE', `udld error detected on ${S}, putting ${S} in err-disable state`);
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
  // EtherChannel 的成員停用與恢復（舊的快照沒有 lag）。NX-OS 的訊息不一樣，不記
  if (ios && a.lag && !isNexus(d)) for (const pid of new Set([...Object.keys(a.lag), ...Object.keys(b.lag)])) {
    const was = a.lag[pid], now = b.lag[pid], S = label(pid), bad = (x) => !!x && !['P', 'D'].includes(x);
    if (was === now) continue;
    if (now && now.startsWith('x:')) { const [vs, text] = now.slice(2).split('|'); ev(5, 'EC-5-CANNOT_BUNDLE2', `${S} is not compatible with ${vs} and will be suspended (${text})`); }
    else if (was && was.startsWith('x:') && b.port[pid] === 'up') ev(5, 'EC-5-COMPATIBLE', `${S} is compatible with port-channel members`);
    if (now === 'nolacp') ev(5, 'ETC-5-L3DONTBNDL2', `${S} suspended: LACP currently not enabled on the remote port.`);
    if (b.port[pid] === 'up' && bad(now) !== bad(was) && (bad(now) || a.port[pid] === 'up')) ev(5, 'LINEPROTO-5-UPDOWN', `Line protocol on Interface ${longIf(S)}, changed state to ${bad(now) ? 'down' : 'up'}`);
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
  // MAC 在兩個埠之間跳：每 30 秒最多印一次
  const flaps = (state.dyn.flap || {})[d.id];
  if (flaps) {
    for (const [k, f] of Object.entries(flaps)) {
      if (state.clock - f.t > 120) { delete flaps[k]; continue; }
      if (f.logged != null && (f.t <= f.logged || f.t - f.logged < 30)) continue;
      f.logged = f.t;
      const cut = k.indexOf('|'), vlan = k.slice(0, cut) === 'u' ? 1 : +k.slice(0, cut), mac = k.slice(cut + 1).replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');
      const lab = (pid) => (d.ports.find((p) => p.id === pid) || {}).label || pid;
      ev(4, 'SW_MATM-4-MACFLAP_NOTIF', `Host ${mac} in vlan ${vlan} is flapping between port ${lab(f.a)} and port ${lab(f.b)}`);
    }
    if (!Object.keys(flaps).length) delete state.dyn.flap[d.id];
  }
  // FHRP 的驗證對不上：對方的 Hello 被丟掉（每一個對方第一次出現時記一筆；真的設備會一直重複印）
  for (const [id, list] of Object.entries(b.vbad || {})) {
    const was = (a.vbad || {})[id] || [];
    const fi = d.ifaces.find((x) => x.id === id), v = (fi && fi.vrrp) || {};
    const g = v.group != null && v.group !== '' ? +v.group : 1;
    for (const k of list) {
      if (was.includes(k)) continue;
      const cut = k.lastIndexOf('/'), od = state.devices[k.slice(0, cut)], ip = fmtIp(+k.slice(cut + 1));
      const oi = od && od.ifaces.find((x) => x.rt && x.rt.ip === +k.slice(cut + 1) && x.rt.vrrp);
      if (v.proto === 'hsrp') ev(4, 'HSRP-4-BADAUTH', `Bad authentication from ${ip}, group ${g}, remote state ${HSRP_CAP[(oi && oi.rt.vrrp.state) || 'master']}`);
      else if (v.proto === 'glbp') ev(4, 'GLBP-4-BADAUTH', `Bad authentication received from ${ip}, group ${g}`);
      else ev(4, 'VRRP-4-BADAUTH', `Bad authentication from group ${g}, type ${oi && oi.rt.vrrp.auth ? (oi.rt.vrrp.auth.mode === 'md5' ? 254 : 1) : 0}`);
    }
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
  mdsTick(state); // MDS 的 install all：升級進行到哪裡
  schedTick(state, boot); // NX-OS 的排程（feature scheduler）：時間到了的工作排隊，這一輪算完才執行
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
