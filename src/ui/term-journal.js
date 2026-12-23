// journalctl（systemd 255.4-1ubuntu8.4 的 src/journal/journalctl.c 與 src/shared/logs-show.c）：
// 選項照 getopt_long 的 "hefo:aln::qmb::kD:p:g:c:S:U:t:u:NF:xrM:"、篩選（-b、-k、-u、-t、-p、-g、--since / --until、FIELD=value）、
// 輸出格式（short 系列、cat、json 系列、verbose、export、with-unit）、--list-boots、--disk-usage、-x 的說明（catalog）、-f。
// 紀錄本身在 engine/journal.js；這裡只管讀。輸出到終端機時接到 less（LESS=FRSXMK：放得下一頁就直接結束）
import { SD_FEATURES, bootsOf, journalOf } from '../engine/journal.js';
import { machineIdOf } from '../engine/dmi.js';
import { hash } from '../engine/sim/core.js';

export const JOURNAL_VERSION = 'systemd 255 (255.4-1ubuntu8.4)';
const A = { n: '\x1b[0m', hl: '\x1b[0;1;39m', red: '\x1b[0;1;31m', yel: '\x1b[0;1;38;5;185m', grey: '\x1b[0;38;5;245m', ul: '\x1b[0;4m', green: '\x1b[0;32m', blue: '\x1b[0;34m' };
const LEVELS = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug'];
const MODES = ['short', 'short-full', 'short-iso', 'short-iso-precise', 'short-precise', 'short-monotonic', 'short-delta', 'short-unix', 'verbose', 'export', 'json', 'json-pretty', 'json-sse', 'json-seq', 'cat', 'with-unit'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const p2 = (n) => String(n).padStart(2, '0');

// 選項：[短, 長, 參數（0 沒有、1 一定要、2 可有可無）]
const OPTS = [['h', 'help', 0], [null, 'version', 0], [null, 'no-pager', 0], ['e', 'pager-end', 0], ['f', 'follow', 0], ['o', 'output', 1], ['a', 'all', 0], ['l', 'full', 0], [null, 'no-full', 0],
  ['n', 'lines', 2], [null, 'no-tail', 0], [null, 'truncate-newline', 0], ['q', 'quiet', 0], ['m', 'merge', 0], [null, 'this-boot', 0], ['b', 'boot', 2], [null, 'list-boots', 0],
  ['k', 'dmesg', 0], [null, 'system', 0], [null, 'user', 0], ['M', 'machine', 1], ['D', 'directory', 1], [null, 'file', 1], [null, 'root', 1], [null, 'image', 1], [null, 'header', 0],
  ['t', 'identifier', 1], ['p', 'priority', 1], [null, 'facility', 1], ['g', 'grep', 1], [null, 'case-sensitive', 2], [null, 'setup-keys', 0], [null, 'verify', 0], [null, 'disk-usage', 0],
  ['c', 'cursor', 1], [null, 'cursor-file', 1], [null, 'after-cursor', 1], [null, 'show-cursor', 0], ['S', 'since', 1], ['U', 'until', 1], ['u', 'unit', 1], [null, 'user-unit', 1],
  ['F', 'field', 1], ['N', 'fields', 0], ['x', 'catalog', 0], [null, 'list-catalog', 0], [null, 'dump-catalog', 0], [null, 'update-catalog', 0], ['r', 'reverse', 0], [null, 'utc', 0],
  [null, 'flush', 0], [null, 'relinquish-var', 0], [null, 'smart-relinquish-var', 0], [null, 'sync', 0], [null, 'rotate', 0], [null, 'vacuum-size', 1], [null, 'vacuum-files', 1],
  [null, 'vacuum-time', 1], [null, 'no-hostname', 0], [null, 'output-fields', 1], [null, 'namespace', 1]];

/** syslog 的優先順序：名稱或 0–7 */
const level = (s) => { const k = LEVELS.indexOf(String(s)); return k >= 0 ? k : /^[0-7]$/.test(String(s)) ? +s : -1; };

/**
 * 時間（parse_timestamp）：2026-01-05 09:00:00、2026-01-05、09:00、today / yesterday / tomorrow / now、-1h、+5min、1 hour ago、@秒、前面可以有星期幾。
 * now、loc（現在的當地時間的毫秒，已經加上時差）、off（時差，毫秒）。回傳 UTC 的毫秒或 null
 */
export function parseStamp(s, now, off) {
  let t = String(s).trim();
  if (!t) return null;
  if (t === 'now') return now;
  const today = Math.floor((now + off) / 86400000) * 86400000 - off;
  if (t === 'today') return today;
  if (t === 'yesterday') return today - 86400000;
  if (t === 'tomorrow') return today + 86400000;
  if (/^@\d+(\.\d+)?$/.test(t)) return Math.round(parseFloat(t.slice(1)) * 1000);
  const rel = /^([+-])\s*(.+)$/.exec(t), ago = /^(.+?)\s+ago$/.exec(t), left = /^(.+?)\s+left$/.exec(t);
  if (rel || ago || left) { const d = parseSpan((rel ? rel[2] : (ago || left)[1])); if (d == null) return null; return now + (rel ? (rel[1] === '-' ? -d : d) : ago ? -d : d); }
  t = t.replace(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*\s+/i, '');
  // 結尾的 UTC 或時區縮寫
  let z = off;
  const zm = /\s+(UTC|Z)$/.exec(t);
  if (zm) { z = 0; t = t.slice(0, zm.index); }
  let m = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d)(?::(\d\d)(?:\.(\d{1,6}))?)?)?$/.exec(t);
  if (m) {
    const [, y, mo, d, h = '0', mi = '0', se = '0', fr = ''] = m;
    if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31 || +h > 23 || +mi > 59 || +se > 60) return null;
    return Date.UTC(+y, +mo - 1, +d, +h, +mi, +se, Math.floor(+(fr.padEnd(6, '0')) / 1000)) - z;
  }
  m = /^(\d\d):(\d\d)(?::(\d\d))?$/.exec(t);
  if (m) { if (+m[1] > 23 || +m[2] > 59) return null; return today + ((+m[1]) * 3600 + (+m[2]) * 60 + (+(m[3] || 0))) * 1000 + off - z; }
  return null;
}
/** 時間長度（parse_time，預設單位秒）：1h、30min、2 days、1d 2h、5m（分鐘）、1w、1month、1y。回傳毫秒 */
export function parseSpan(s) {
  const U = { us: 1e-3, usec: 1e-3, µs: 1e-3, ms: 1, msec: 1, s: 1000, sec: 1000, second: 1000, seconds: 1000, m: 60000, min: 60000, minute: 60000, minutes: 60000, h: 3600000, hr: 3600000, hour: 3600000, hours: 3600000,
    d: 86400000, day: 86400000, days: 86400000, w: 604800000, week: 604800000, weeks: 604800000, M: 2629800000, month: 2629800000, months: 2629800000, y: 31557600000, year: 31557600000, years: 31557600000 };
  const re = /\s*(\d+(?:\.\d+)?)\s*([a-zA-Zµ]*)/y;
  let k = 0, sum = 0, any = false;
  const str = String(s).trim();
  while (k < str.length) {
    re.lastIndex = k;
    const m = re.exec(str);
    if (!m || m[0] === '') return null;
    const u = m[2] === '' ? 1000 : U[m[2]] ?? U[m[2].toLowerCase()];
    if (u == null) return null;
    sum += parseFloat(m[1]) * u; any = true; k = re.lastIndex;
  }
  return any ? sum : null;
}

/** 解析參數：{ o（選項）, matches, err（錯誤訊息）, code } */
export function parseJournalArgs(argv) {
  const o = { lines: null, oldest: false, boot: false, bootOff: 0, bootId: null, units: [], uunits: [], ids: [], prios: null, facs: null, output: 'short', full: true }, matches = [];
  const fail = (m) => ({ err: [m], code: 1 });
  const set = (key, val, word, next) => {
    switch (key) {
      case 'help': o.help = true; break;
      case 'version': o.version = true; break;
      case 'no-pager': o.noPager = true; break;
      case 'pager-end': o.end = true; if (o.lines == null) o.lines = 1000; o.boot = true; break;
      case 'follow': o.follow = true; break;
      case 'output':
        if (val === 'help') { o.outHelp = true; break; }
        if (!MODES.includes(val)) return `Unknown output format '${val}'.`;
        o.output = val; if (/^(export|json.*|cat)$/.test(val)) o.quiet = true; break;
      case 'all': o.all = true; break;
      case 'full': o.full = true; break;
      case 'no-full': o.full = false; break;
      case 'lines': {
        const graceful = val == null, a = val ?? next();
        if (a == null) { o.lines = 10; o.oldest = false; break; }
        if (a === 'all') { o.lines = -1; if (graceful) next(true); break; }
        const plus = a.startsWith('+'), n = /^\d+$/.test(plus ? a.slice(1) : a) ? +(plus ? a.slice(1) : a) : NaN;
        if (Number.isNaN(n)) { if (graceful) { o.lines = 10; o.oldest = false; break; } return `Failed to parse --lines='${a}'.`; }
        o.lines = n; o.oldest = plus; if (graceful) next(true);
        break;
      }
      case 'no-tail': o.noTail = true; break;
      case 'quiet': o.quiet = true; break;
      case 'merge': o.merge = true; break;
      case 'this-boot': o.boot = true; o.bootOff = 0; o.bootId = null; break;
      case 'boot': {
        o.boot = true; o.bootOff = 0; o.bootId = null;
        const a = val ?? next();
        const d = a == null ? null : bootDesc(a);
        if (val != null && !d) return `Failed to parse boot descriptor '${val}'`;
        if (d) { if (val == null) next(true); if (d.all) o.boot = false; else { o.bootOff = d.off; o.bootId = d.id; } }
        break;
      }
      case 'list-boots': o.action = 'list-boots'; break;
      case 'dmesg': o.boot = true; o.dmesg = true; break;
      case 'system': o.system = true; break;
      case 'user': o.user = true; break;
      case 'machine': o.machine = val; break;
      case 'directory': case 'file': case 'root': case 'image': o.dir = (o.dir || 0) + 1; o.dirArg = [key, val]; break;
      case 'identifier': o.ids.push(val); break;
      case 'priority': {
        const dots = val.indexOf('..');
        if (dots >= 0) {
          const a = level(val.slice(0, dots)), b = level(val.slice(dots + 2));
          if (a < 0 || b < 0) return `Failed to parse log level range ${val}`;
          o.prios = new Set(); for (let i = Math.min(a, b); i <= Math.max(a, b); i++) o.prios.add(i);
        } else {
          const p = level(val);
          if (p < 0) return `Unknown log level ${val}`;
          o.prios = new Set(); for (let i = 0; i <= p; i++) o.prios.add(i);
        }
        break;
      }
      case 'facility': {
        o.facs ||= new Set();
        for (const f of val.split(',').filter(Boolean)) {
          if (f === 'help') { o.facHelp = true; continue; }
          const n = FACILITY_NAMES.indexOf(f);
          if (n < 0) return `Bad --facility= argument "${f}".`;
          o.facs.add(n);
        }
        break;
      }
      case 'grep': o.grep = val; break;
      case 'case-sensitive': if (val == null) o.cs = true; else if (/^(1|yes|y|true|t|on)$/.test(val)) o.cs = true; else if (/^(0|no|n|false|f|off)$/.test(val)) o.cs = false; else return `Bad --case-sensitive= argument "${val}": Invalid argument`; break;
      case 'since': { o.sinceRaw = val; break; }
      case 'until': { o.untilRaw = val; break; }
      case 'unit': o.units.push(val); break;
      case 'user-unit': o.uunits.push(val); break;
      case 'field': o.action = 'field'; o.field = val; break;
      case 'fields': o.action = 'fields'; break;
      case 'catalog': o.catalog = true; break;
      case 'reverse': o.reverse = true; break;
      case 'utc': o.utc = true; break;
      case 'no-hostname': o.noHost = true; break;
      case 'output-fields': o.fields = new Set(val.split(',')); break;
      case 'disk-usage': o.action = 'disk-usage'; break;
      case 'verify': o.action = 'verify'; break;
      // 這幾個是請 journald 做的（varlink：/run/systemd/journal/io.systemd.journal）
      case 'flush': case 'sync': case 'relinquish-var': o.action = key; break;
      case 'rotate': o.action = o.action === 'vacuum' ? 'rotate-vacuum' : 'rotate'; break;
      // /var/log/journal 跟根目錄在同一個檔案系統（Ubuntu Server 預設的分割）：什麼都不用做
      case 'smart-relinquish-var': o.action = 'nop'; break;
      case 'vacuum-size': case 'vacuum-files': case 'vacuum-time': o.action = o.action === 'rotate' || o.action === 'rotate-vacuum' ? 'rotate-vacuum' : 'vacuum'; (o.vac ||= {})[key] = val; o.vacuum = [key, val]; break;
      case 'show-cursor': o.showCursor = true; break;
      case 'cursor': case 'after-cursor': o.cursor = (o.cursor || 0) + 1; o.cursorArg = [key, val]; break;
      case 'cursor-file': o.cursor = (o.cursor || 0) + 1; o.action = 'other'; o.other = key; break;
      case 'truncate-newline': break;
      default: o.action = 'other'; o.other = key; break;
    }
    return null;
  };
  let k = 0;
  const args = argv.slice();
  const rest = [];
  while (k < args.length) {
    const w = args[k++];
    if (w === '--') { rest.push(...args.slice(k)); break; }
    const nextWord = (consume) => { if (consume) { k++; return null; } return k < args.length ? args[k] : null; };
    if (w.startsWith('--')) {
      const eq = w.indexOf('='), name = eq >= 0 ? w.slice(2, eq) : w.slice(2);
      const cands = OPTS.filter((x) => x[1] === name);
      const pre = cands.length ? cands : OPTS.filter((x) => x[1].startsWith(name));
      if (!pre.length) return fail(`journalctl: unrecognized option '${w}'`);
      if (pre.length > 1) return fail(`journalctl: option '${w}' is ambiguous; possibilities:${pre.map((x) => ` '--${x[1]}'`).join('')}`);
      const [, ln, has] = pre[0];
      let val = eq >= 0 ? w.slice(eq + 1) : null;
      if (has === 0 && val != null) return fail(`journalctl: option '--${ln}' doesn't allow an argument`);
      if (has === 1 && val == null) { if (k >= args.length) return fail(`journalctl: option '--${ln}' requires an argument`); val = args[k++]; }
      const e = set(ln, val, w, nextWord);
      if (e) return fail(e);
      continue;
    }
    if (w.startsWith('-') && w.length > 1) {
      for (let j = 1; j < w.length; j++) {
        const ch = w[j], opt = OPTS.find((x) => x[0] === ch);
        if (!opt) return fail(`journalctl: invalid option -- '${ch}'`);
        let val = null;
        if (opt[2] === 1) {
          if (j + 1 < w.length) val = w.slice(j + 1);
          else { if (k >= args.length) return fail(`journalctl: option requires an argument -- '${ch}'`); val = args[k++]; }
          j = w.length;
        } else if (opt[2] === 2 && j + 1 < w.length) { val = w.slice(j + 1); j = w.length; }
        const e = set(opt[1], val, w, nextWord);
        if (e) return fail(e);
      }
      continue;
    }
    rest.push(w);
  }
  // 照 parse_argv 的最後幾個檢查
  if (o.noTail) o.lines = -1;
  if (o.follow && o.sinceRaw == null && o.lines == null) o.lines = 10;
  if (o.follow && !o.merge && !o.boot) { o.boot = true; o.bootOff = 0; o.bootId = null; }
  if ((o.dir || 0) + (o.machine ? 1 : 0) > 1) return fail('Please specify at most one of -D/--directory=, --file=, -M/--machine=, --root=, --image=.');
  if ((o.cursor || 0) + (o.sinceRaw != null ? 1 : 0) > 1) return fail('Please specify only one of --since=, --cursor=, and --after-cursor=.');
  if (o.follow && o.reverse) return fail('Please specify either --reverse or --follow, not both.');
  if (o.lines != null && o.lines >= 0 && o.oldest && (o.reverse || o.follow)) return fail('--lines=+N is unsupported when --reverse or --follow is specified.');
  if (o.action && !['list-catalog', 'dump-catalog'].includes(o.action) && rest.length) return fail(`Extraneous arguments starting with '${rest[0]}'`);
  if ((o.boot || o.action === 'list-boots') && o.merge) return fail('Using --boot or --list-boots with --merge is not supported.');
  for (const m of rest) matches.push(m);
  return { o, matches };
}
const FACILITY_NAMES = ['kern', 'user', 'mail', 'daemon', 'auth', 'syslog', 'lpr', 'news', 'uucp', 'cron', 'authpriv', 'ftp', '12', '13', '14', '15', 'local0', 'local1', 'local2', 'local3', 'local4', 'local5', 'local6', 'local7'];
/** -b 的參數：all、偏移（0 這一次、-1 上一次、1 最早的一次）、boot ID（32 個十六進位字）加偏移 */
function bootDesc(x) {
  if (x === 'all') return { all: true };
  if (x.length >= 32 && /^[0-9a-f]{32}/i.test(x)) {
    const rest = x.slice(32);
    if (rest && !/^[+-]\d+$/.test(rest)) return null;
    return { id: x.slice(0, 32).toLowerCase(), off: rest ? +rest : 0 };
  }
  if (/^[+-]?\d+$/.test(x)) return { off: +x };
  return null;
}

// ───────────── 時間的樣子 ─────────────
/** 當地時間的各欄：ms（UTC 毫秒）、tz（{ abbr, off（毫秒） }） */
function parts(ms, tz) {
  const d = new Date(ms + tz.off);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), wd: d.getUTCDay(), us: Math.floor(ms * 1000) % 1000000 };
}
const offText = (off) => { const m = Math.round(off / 60000), a = Math.abs(m); return `${m < 0 ? '-' : '+'}${p2(Math.floor(a / 60))}:${p2(a % 60)}`; };
/** format_timestamp：Mon 2026-01-05 09:00:01 CST（us：後面加微秒） */
export function fmtFull(ms, tz, us = false) {
  const p = parts(ms, tz);
  return `${DAY[p.wd]} ${p.y}-${p2(p.mo + 1)}-${p2(p.d)} ${p2(p.h)}:${p2(p.mi)}:${p2(p.s)}${us ? '.' + String(p.us).padStart(6, '0') : ''} ${tz.abbr}`;
}
function stamp(mode, e, ctx, prev) {
  const ms = e.rt, tz = ctx.tzAt(ms), p = parts(ms, tz), us = String(p.us).padStart(6, '0');
  switch (mode) {
    case 'short-full': case 'with-unit': return fmtFull(ms, tz);
    case 'short-iso': return `${p.y}-${p2(p.mo + 1)}-${p2(p.d)}T${p2(p.h)}:${p2(p.mi)}:${p2(p.s)}${offText(tz.off)}`;
    case 'short-iso-precise': return `${p.y}-${p2(p.mo + 1)}-${p2(p.d)}T${p2(p.h)}:${p2(p.mi)}:${p2(p.s)}.${us}${offText(tz.off)}`;
    case 'short-precise': return `${MON[p.mo]} ${p2(p.d)} ${p2(p.h)}:${p2(p.mi)}:${p2(p.s)}.${us}`;
    case 'short-unix': return `${String(Math.floor(ms / 1000)).padStart(10)}.${String(Math.round(ms * 1000) % 1000000).padStart(6, '0')}`;
    case 'short-monotonic': case 'short-delta': {
      const mu = Math.round(e.mono * 1e6);
      let s = `[${String(Math.floor(mu / 1e6)).padStart(5)}.${String(mu % 1e6).padStart(6, '0')}`;
      if (mode === 'short-delta') {
        if (prev && prev.boot === e.boot) { const d = Math.max(0, mu - Math.round(prev.mono * 1e6)); s += ` <${String(Math.floor(d / 1e6)).padStart(5)}.${String(d % 1e6).padStart(6, '0')}>`; }
        else if (prev) { const d = Math.max(0, Math.round((e.rt - prev.rt) * 1000)); s += ` <${String(Math.floor(d / 1e6)).padStart(5)}.${String(d % 1e6).padStart(6, '0')}>`.replace(/>$/, '>'); }
        else s += ' '.repeat(16);
      }
      return s + ']';
    }
    default: return `${MON[p.mo]} ${p2(p.d)} ${p2(p.h)}:${p2(p.mi)}:${p2(p.s)}`;
  }
}

// ───────────── 欄位 ─────────────
/**
 * NetworkManager 1.46 直接寫 journal（libnm-log-core/nm-logging.c）：紀錄的等級、領域、單調時間，知道是哪張網卡的再加 NM_DEVICE。
 * 哪些知道：nm-device-logging.h（device (X)）、nm-dhcp-client-logging.h（dhcp4 (X)）、nm-manager.c 的 _NMLOG2（manager: (X): new …）；
 * policy、manager 的整體狀態、wpa_supplicant 的設定不知道。NM_CONNECTION 只有 debug 等級的 active-connection 帶
 */
function nmFields(e) {
  const m = e.m.replace(/^<\w+>\s+\[[\d.]+\] /, ''), dev = /^(?:device|dhcp[46]|manager:) \(([^)]+)\)/.exec(m);
  const dom = /^dhcp4 /.test(m) ? 'DHCP4' : /^dhcp6 /.test(m) ? 'DHCP6' : /^Config: /.test(m) ? 'SUPPLICANT' : /^device \(\w+\): (no secrets|link timed)/.test(m) ? 'WIFI'
    : /^device \(\w+\): (Activation: \(wifi\)|supplicant )/.test(m) ? 'WIFI,DEVICE' : /^(device|manager:) \(|^policy: auto-activating/.test(m) ? 'DEVICE' : 'CORE';
  const t = e.mono.toFixed(6);
  return [['NM_LOG_LEVEL', e.p <= 4 ? 'WARN' : 'INFO'], ['NM_LOG_DOMAINS', dom], ['TIMESTAMP_MONOTONIC', t], ['TIMESTAMP_BOOTTIME', t], ['NM_DEVICE', dev && dev[1]]];
}
/** 一筆紀錄存著的欄位（照寫進檔案的先後：常見的值先被寫進去，sd_journal 照位置讀出來） */
export function fieldsOf(e, ctx) {
  const f = [];
  const add = (k, v) => { if (v != null && v !== '') f.push([k, String(v)]); };
  add('_BOOT_ID', e.bootId);
  add('_MACHINE_ID', ctx.machineId);
  add('_HOSTNAME', e.host);
  add('_RUNTIME_SCOPE', 'system');
  add('PRIORITY', e.p);
  add('SYSLOG_FACILITY', e.f);
  if (e.tr !== 'kernel') { add('_UID', e.uid ?? 0); add('_GID', e.uid ?? 0); add('_CAP_EFFECTIVE', e.uid ? '0' : '1ffffffffff'); add('_SELINUX_CONTEXT', 'unconfined\n'); }
  add('_TRANSPORT', e.tr);
  add('SYSLOG_IDENTIFIER', e.id);
  if (e.tr === 'kernel') { add('_KERNEL_SUBSYSTEM', /^(tg3|e1000e|igb|vmxnet3) /.test(e.m) ? 'pci' : null); }
  const nm = e.id === 'NetworkManager' && e.tr === 'journal' ? nmFields(e) : null;
  if ((e.tr === 'syslog' || nm) && e.pid != null) add('SYSLOG_PID', e.pid);
  if (nm) for (const [k, v] of nm) add(k, v);
  if (e.about) { add('UNIT', e.about); add('MESSAGE_ID', e.x && e.x.MESSAGE_ID || (/^Started /.test(e.m) || /^Finished /.test(e.m) ? '39f53479d3a045ac8e11786248231fbf' : /^Starting /.test(e.m) ? '7d4958e842da4a758f6c1cdc7b36dcc5' : null)); }
  else if (e.x && e.x.MESSAGE_ID) add('MESSAGE_ID', e.x.MESSAGE_ID);
  // syslog(3) 自己加的時間：glibc 的 "%h %e %T "（日期是空白補齊：Jan  5）
  if (e.tr === 'syslog') { const p = parts(e.rt, ctx.tzAt(e.rt)); add('SYSLOG_TIMESTAMP', `${MON[p.mo]} ${String(p.d).padStart(2)} ${p2(p.h)}:${p2(p.mi)}:${p2(p.s)} `); }
  add('MESSAGE', e.m);
  if (e.pid != null) {
    add('_PID', e.pid);
    add('_COMM', (e.comm || '').slice(0, 15));
    add('_EXE', e.exe);
    add('_CMDLINE', e.cmd || e.exe);
    if (e.unit) {
      // cgroup：session-N.scope 與 user@UID.service 在那個帳號的 user-UID.slice 底下；PID 1 在 /init.scope；其他的服務在 system.slice
      const um = /^user@(\d+)\.service$/.exec(e.unit), owner = um ? +um[1] : e.owner ?? e.uid ?? 1000;
      const slice = /^session-\d+\.scope$/.test(e.unit) || um ? `user-${owner}.slice` : e.unit === 'init.scope' ? '-.slice' : 'system.slice';
      const cg = slice === 'system.slice' ? `/system.slice/${e.unit}` : slice === '-.slice' ? '/init.scope' : `/user.slice/${slice}/${e.unit}${um && e.uunit ? '/' + e.uunit : ''}`;
      add('_SYSTEMD_CGROUP', cg);
      add('_SYSTEMD_UNIT', e.unit);
      if (um && e.uunit) { add('_SYSTEMD_USER_UNIT', e.uunit); add('_SYSTEMD_USER_SLICE', '-.slice'); }
      add('_SYSTEMD_SLICE', slice);
      if (/^session-(\d+)\.scope$/.test(e.unit) || um) add('_SYSTEMD_OWNER_UID', owner);
      if (/^session-(\d+)\.scope$/.test(e.unit)) add('_SYSTEMD_SESSION', e.unit.match(/\d+/)[0]);
      add('_SYSTEMD_INVOCATION_ID', invId(e.bootId, e.unit));
    }
  }
  if (e.tr !== 'kernel' && e.tr !== 'driver') add('_SOURCE_REALTIME_TIMESTAMP', Math.floor(e.rt * 1000) - 37);
  return f;
}
/** 每次開機、每個 unit 的 invocation ID（systemd 啟動 unit 時給的 128 位元亂數） */
const invId = (boot, unit) => { let h = 2166136261; const s = boot + '|' + unit; let out = ''; for (let r = 0; r < 4; r++) { for (let k = 0; k < s.length; k++) h = Math.imul(h ^ s.charCodeAt(k) ^ r, 16777619) >>> 0; out += h.toString(16).padStart(8, '0'); } return out; };
const cursorOf = (e, ctx) => `s=${ctx.seqId};i=${e.seq.toString(16)};b=${e.bootId};m=${Math.round(e.mono * 1e6).toString(16)};t=${Math.round(e.rt * 1000).toString(16)};x=${(e.seq * 2654435761 >>> 0).toString(16).padStart(8, '0')}${(e.seq * 40503 + 0x9e37 >>> 0).toString(16).padStart(8, '0')}`;

// ───────────── 說明（-x 的 catalog） ─────────────
const CAT = {
  '39f53479d3a045ac8e11786248231fbf': (e) => [`Subject: A start job for unit ${e.about} has finished successfully`, 'Defined-By: systemd', 'Support: http://www.ubuntu.com/support', '', `A start job for unit ${e.about} has finished successfully.`, '', `The job identifier is ${e.job}.`],
  '7d4958e842da4a758f6c1cdc7b36dcc5': (e) => [`Subject: A start job for unit ${e.about} has begun execution`, 'Defined-By: systemd', 'Support: http://www.ubuntu.com/support', '', `A start job for unit ${e.about} has begun execution.`, '', `The job identifier is ${e.job}.`],
  '7ad2d189f7e94e70a38c781354912448': (e) => [`Subject: Unit succeeded`, 'Defined-By: systemd', 'Support: http://www.ubuntu.com/support', '', `The unit ${e.about} has successfully entered the 'dead' state.`],
  b07a249cd024414a82dd00cd181378ff: () => ['Subject: System start-up is now complete', 'Defined-By: systemd', 'Support: http://www.ubuntu.com/support', '', 'All system services necessary queued for starting at boot have been', 'started. Note that this does not mean that the machine is now idle as services', 'might still be busy with completing start-up.', '', 'Kernel start-up required KERNEL_USEC microseconds.', '', 'Initrd start-up required INITRD_USEC microseconds.', '', 'Userspace start-up required USERSPACE_USEC microseconds.'],
};

/**
 * journalctl：ctx = { entries（engine/journal.js 的 journalOf 加上 rt（UTC 毫秒）、bootId、seq）, boots（[{ id, first, last（UTC 毫秒） }]，舊的在前）, cur（現在這次開機的 boot ID）,
 *   now（UTC 毫秒）, tzAt(ms) → { abbr, off }, tty, cols, env, root, machineId, seqId, diskMB }
 * 回傳 { out（每一行，可能有 ANSI 色碼）, err, code, pager（要不要接 less）, end（less 跳到最後）, follow（-f：{ shown, filter }） }
 */
export function journalctlCmd(argv, ctx) {
  const P = parseJournalArgs(argv);
  if (P.err) return { out: [], err: P.err, code: P.code };
  const { o, matches } = P;
  const out = [], err = [];
  const colors = ctx.tty && !(ctx.env && (ctx.env.NO_COLOR != null || ctx.env.TERM === 'dumb')) || /^(1|yes|true|on|16|256|24bit)$/.test((ctx.env || {}).SYSTEMD_COLORS || '');
  const C = (c, s) => (colors && c ? c + s + A.n : s);
  const res = (code = 0, x = {}) => ({ out, err, code, pager: ctx.tty && !o.noPager && !o.follow && !/^(cat|)$/.test(((ctx.env || {}).SYSTEMD_PAGER ?? (ctx.env || {}).PAGER ?? 'less')), end: !!o.end, ...x });
  if (o.help) { out.push(...helpText(colors)); return res(0); }
  if (o.version) { out.push(JOURNAL_VERSION, SD_FEATURES); return { out, err, code: 0 }; }
  if (o.outHelp) { out.push(...MODES.slice(0, 16)); return { out, err, code: 0 }; }
  if (o.facHelp) { if (!o.quiet) out.push('Available facilities:'); out.push(...FACILITY_NAMES.slice(0, 12), ...FACILITY_NAMES.slice(16)); return { out, err, code: 0 }; }
  if (o.machine) return { out, err: [`Failed to open journal for machine '${o.machine}': No such file or directory`], code: 1, remote: true };
  if (o.dir) return { out, err: [`Failed to open journal files: No such file or directory`], code: 1, remote: true };
  const tzA = (ms) => (o.utc ? { abbr: 'UTC', off: 0 } : ctx.tzAt(ms));
  const sctx = { ...ctx, tzAt: tzA };
  if (o.action === 'list-boots') {
    const rows = ctx.boots.map((b, k) => [String(k - ctx.boots.length + 1), b.id, fmtFull(b.first, tzA(b.first)), fmtFull(b.last, tzA(b.last))]);
    if (o.reverse) rows.reverse();
    const head = ['IDX', 'BOOT ID', 'FIRST ENTRY', 'LAST ENTRY'];
    const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
    // 標題是底線（連欄位之間的空白）；沒有顏色的時候最後一欄後面的空白去掉（format-table.c）
    if (!o.quiet) { const hl = head.map((h, i) => h.padEnd(w[i])).join(' '); out.push(colors ? C(A.ul, hl) : hl.trimEnd()); }
    for (const r of rows) out.push([r[0].padStart(w[0]), r[1].padEnd(w[1]), r[2].padEnd(w[2]), r[3]].join(' '));
    return res(0);
  }
  if (o.action === 'disk-usage') { out.push(`Archived and active journals take up ${fmtBytes(ctx.files.reduce((a, x) => a + x.size, 0))} in the file system.`); return { out, err, code: 0 }; }
  if (o.action === 'nop') return { out, err, code: 0 };
  // --flush：開機的時候 systemd-journal-flush.service 已經把 /run 的搬到 /var 了（/run/systemd/journal/flushed 在）：不用再問 journald
  if (o.action === 'flush') return { out, err, code: 0 };
  // --sync、--rotate、--relinquish-var：連 journald 的 varlink socket（只有 root 能連）
  const VL = '/run/systemd/journal/io.systemd.journal';
  if (['sync', 'rotate', 'relinquish-var', 'rotate-vacuum'].includes(o.action) && !ctx.root) return { out, err: [`Failed to connect to ${VL}: Permission denied`], code: 1, needRoot: 'varlink' };
  if (o.action === 'sync' || o.action === 'relinquish-var') return { out, err, code: 0, ...(o.action === 'relinquish-var' ? { relinquish: true } : {}) };
  if (o.action === 'rotate') return { out, err, code: 0, rotate: true };
  // --verify：一個一個檔案檢查（FSS 沒有設定：只檢查結構）
  if (o.action === 'verify') { for (const x of ctx.files) if (!o.quiet) err.push(`PASS: ${x.path}`); return { out, err, code: 0 }; }
  if (o.action === 'vacuum' || o.action === 'rotate-vacuum') {
    const [k, v] = o.vacuum;
    if (k === 'vacuum-time' ? parseSpan(v) == null : k === 'vacuum-size' ? !/^\d+(\.\d+)?[KMGTPE]?$/i.test(v) : !/^\d+$/.test(v)) return { out, err: [`Failed to parse vacuum ${k === 'vacuum-time' ? 'time' : k === 'vacuum-size' ? 'size' : 'files'}: ${v}`], code: 1 };
    if (!ctx.root) { err.push(`Failed to open journal directory '/var/log/journal/${ctx.machineId}': Permission denied`); return { out, err, code: 1, needRoot: true }; }
    // journal-vacuum.c：只刪封存的（system@….journal、….journal~），從最舊的開始；--vacuum-time 看檔名裡的時間，--vacuum-size 刪到總共不超過，--vacuum-files 留最新的幾個
    const files = o.action === 'rotate-vacuum' ? ctx.rotated() : ctx.files;
    const dir = `/var/log/journal/${ctx.machineId}`, arch = files.filter((x) => x.archived).sort((a, b) => a.rt - b.rt), gone = [];
    const vac = o.vac || {}, span = vac['vacuum-time'] != null ? parseSpan(vac['vacuum-time']) : null;
    const max = vac['vacuum-size'] != null ? parseBytes(vac['vacuum-size']) : null, nmax = vac['vacuum-files'] != null ? +vac['vacuum-files'] : null;
    let sum = files.reduce((a, x) => a + x.size, 0), n = files.length;
    for (const x of arch) {
      const old = span != null && span > 0 && x.rt < ctx.now - span;
      const big = max != null && max > 0 && sum > max, many = nmax != null && nmax > 0 && n > nmax;
      // 照時間排好了：第一個不用刪的就停（journal-vacuum.c）
      if (!old && !big && !many) break;
      gone.push(x.name); sum -= x.size; n -= 1;
      if (!o.quiet) err.push(`Deleted archived journal ${dir}/${x.name} (${fmtBytes(x.size)}).`);
    }
    const freed = gone.length * 8 * 1048576;
    // 每個目錄刪完印一行（machine-id 的目錄先：刪掉的那幾行接在它前面）
    for (const d of [dir, '/var/log/journal', '/run/log/journal']) if (!o.quiet) err.push(`Vacuuming done, freed ${fmtBytes(d === dir ? freed : 0)} of archived journals from ${d}.`);
    return { out, err, code: 0, vacuum: true, deleted: gone, ...(o.action === 'rotate-vacuum' ? { rotate: true } : {}) };
  }
  if (o.action === 'other') return { out, err, code: 0, unsupported: o.other };

  // ── 篩選 ──
  const sel = selectEntries(ctx, sctx, o, matches);
  if (sel.err) return { out, err: sel.err, code: 1 };
  if (sel.note) err.push(sel.note);
  const { list, re, seek } = sel;
  if (o.action === 'fields') { const s = new Set(); for (const e of list) for (const [k] of fieldsOf(e, sctx)) s.add(k); out.push(...s); return { out, err, code: 0 }; }
  if (o.action === 'field') {
    const s = new Set();
    for (const e of list) for (const [k, v] of fieldsOf(e, sctx)) if (k === o.field) s.add(v);
    out.push(...s);
    return { out, err, code: 0 };
  }
  // -n：最後 N 筆（+N：最早的 N 筆）；-r 新的在前
  let shown = list;
  // 從 cursor 開始的話 -n 是從那裡數幾筆
  if (o.lines != null && o.lines >= 0) shown = o.oldest || (seek && !o.reverse) ? list.slice(0, o.lines) : o.lines === 0 ? [] : list.slice(-o.lines);
  if (o.reverse) shown = shown.slice().reverse();
  o.hashKey = ctx.hashKey || 0;
  const fmt = (e, prev) => formatEntry(e, prev, o, sctx, colors, re);
  let prev = null;
  for (const e of shown) {
    if (!o.merge && !o.quiet && prev && prev.bootId !== e.bootId && !/^(json|export|cat)/.test(o.output)) out.push(C(colors ? A.hl : '', `-- Boot ${e.bootId} --`));
    out.push(...fmt(e, prev));
    prev = e;
  }
  if (!shown.length && !o.quiet && !o.follow) out.push('-- No entries --');
  if (o.showCursor && shown.length) out.push(`-- cursor: ${cursorOf(shown[shown.length - 1], ctx)}`);
  const code = re && !shown.length ? 1 : 0;
  return res(code, o.follow ? { follow: { o, matches, n: list.length, prev: list[list.length - 1] || null } } : {});
}

/** -f：時間往前走之後新的紀錄（同樣的篩選）。回傳 { out, follow }（下一次接著從這裡） */
export function journalFollow(ctx, f) {
  const o = f.o;
  const tzA = (ms) => (o.utc ? { abbr: 'UTC', off: 0 } : ctx.tzAt(ms));
  const sctx = { ...ctx, tzAt: tzA };
  const colors = ctx.tty && !(ctx.env && (ctx.env.NO_COLOR != null || ctx.env.TERM === 'dumb'));
  const sel = selectEntries(ctx, sctx, o, f.matches);
  if (sel.err) return { out: [], follow: f };
  const out = [];
  let prev = f.prev;
  for (const e of sel.list.slice(f.n)) { out.push(...formatEntry(e, prev, o, sctx, colors, sel.re)); prev = e; }
  return { out, follow: { ...f, n: sel.list.length, prev } };
}

/** 篩選（-b、-k、MATCHES、-u、-t、-p、--facility、-S / -U、-g）：回傳 { list, re, note } 或 { err } */
function selectEntries(ctx, sctx, o, matches) {
  const tzA = sctx.tzAt;
  let list = ctx.entries;
  // 檔案：journald 的 SplitMode=uid —— UID 1000 以上的帳號的程式寫進 user-UID.journal，其他的寫進 system.journal。
  // 預設兩種都讀（看得到的）；--system 只讀系統的，--user 只讀自己的（root 沒有自己的 journal 檔案）
  const own = (e) => (e.uid ?? 0) >= 1000;
  let note = null;
  if (o.user || o.system) {
    const me = ctx.uid ?? 1000;
    list = list.filter((e) => (o.system && !own(e)) || (o.user && me >= 1000 && own(e) && e.uid === me));
    if (o.user && !o.system && me < 1000) note = 'No journal files were found.';
  }
  if (o.boot) {
    let bi;
    if (o.bootId) { const k = ctx.boots.findIndex((b) => b.id === o.bootId); if (k < 0) return { err: [`No journal boot entry found from the specified boot ID (${o.bootId}).`] }; bi = k + o.bootOff; }
    else bi = o.bootOff > 0 ? o.bootOff - 1 : ctx.boots.length - 1 + o.bootOff;
    if (bi < 0 || bi >= ctx.boots.length) return { err: [o.bootId ? `No journal boot entry found from the specified boot ID (${o.bootId}).` : `No journal boot entry found from the specified boot offset (${o.bootOff > 0 ? '+' : o.bootOff < 0 ? '' : '+'}${o.bootOff}).`] };
    const id = ctx.boots[bi].id;
    list = list.filter((e) => e.bootId === id);
  }
  if (o.dmesg) list = list.filter((e) => e.tr === 'kernel');
  // MATCHES：FIELD=value（同一欄位的是「或」，不同欄位是「且」，+ 分開兩組「或」），/路徑（執行檔是 _EXE）
  if (matches.length) {
    const groups = [[]];
    for (const m of matches) {
      if (m === '+') { groups.push([]); continue; }
      if (m.startsWith('/')) { groups[groups.length - 1].push(['_EXE', m.replace(/\/+$/, '')]); continue; }
      const eq = m.indexOf('=');
      if (eq <= 0 || !/^[A-Z0-9_]+$/.test(m.slice(0, eq))) return { err: [`Failed to add match '${m}': Invalid argument`] };
      groups[groups.length - 1].push([m.slice(0, eq), m.slice(eq + 1)]);
    }
    list = list.filter((e) => {
      const f = Object.create(null);
      for (const [k, v] of fieldsOf(e, sctx)) (f[k] ||= []).push(v);
      return groups.some((g) => {
        const by = {};
        for (const [k, v] of g) (by[k] ||= []).push(v);
        return Object.entries(by).every(([k, vs]) => (f[k] || []).some((x) => vs.includes(x)));
      });
    });
  }
  // -u / -t / -p / --facility
  if (o.units.length || o.uunits.length) {
    const pats = o.units.map((u) => mangle(u));
    const hit = (u) => !!u && pats.some((p) => p.test(u));
    list = list.filter((e) => hit(e.unit) || (e.pid === 1 && hit(e.about)) || (o.uunits.length && e.uunit && o.uunits.some((u) => mangle(u).test(e.uunit))));
  }
  if (o.ids.length) list = list.filter((e) => o.ids.includes(e.id));
  if (o.prios) list = list.filter((e) => o.prios.has(e.p));
  if (o.facs) list = list.filter((e) => o.facs.has(e.f));
  let since = null, until = null;
  if (o.sinceRaw != null) { since = parseStamp(o.sinceRaw, ctx.now, tzA(ctx.now).off); if (since == null) return { err: [`Failed to parse timestamp: ${o.sinceRaw}`] }; }
  if (o.untilRaw != null) { until = parseStamp(o.untilRaw, ctx.now, tzA(ctx.now).off); if (until == null) return { err: [`Failed to parse timestamp: ${o.untilRaw}`] }; }
  if (since != null && until != null && since > until) return { err: ['--since= must be before --until=.'] };
  if (since != null) list = list.filter((e) => e.rt >= since);
  if (until != null) list = list.filter((e) => e.rt <= until);
  // -g：PCRE2（全部小寫就不分大小寫，--case-sensitive 可以指定）
  let re = null;
  if (o.grep != null) {
    const cs = o.cs ?? /[A-Z]/.test(o.grep.replace(/\\./g, ''));
    try { re = new RegExp(o.grep, cs ? '' : 'i'); } catch { return { err: [`Bad pattern "${o.grep}": missing closing parenthesis`] }; }
    list = list.filter((e) => re.test(e.m));
  }
  // --cursor / --after-cursor：從那一筆開始（sd_journal_seek_cursor：s= 與 i=、b= 與 m=，或 t=，至少要有一組）；-r 的話往前
  let seek = false;
  if (o.cursorArg) {
    const kv = {};
    for (const w of String(o.cursorArg[1] || '').split(';')) { const k = w.indexOf('='); if (k <= 0) return { err: ['Failed to seek to cursor: Invalid argument'] }; kv[w.slice(0, k)] = w.slice(k + 1); }
    const hx = (v) => (/^[0-9a-f]+$/.test(v || '') ? parseInt(v, 16) : null), after = o.cursorArg[0] === 'after-cursor';
    let at;
    if (kv.s && hx(kv.i) != null) at = (e) => e.seq - hx(kv.i);
    else if (kv.b && hx(kv.m) != null) at = (e) => (e.bootId === kv.b ? e.mono * 1e6 - hx(kv.m) : e.bootId < kv.b ? -1 : 1);
    else if (hx(kv.t) != null) at = (e) => e.rt * 1000 - hx(kv.t);
    else return { err: ['Failed to seek to cursor: Invalid argument'] };
    list = list.filter((e) => (o.reverse ? (after ? at(e) < 0 : at(e) <= 0) : after ? at(e) > 0 : at(e) >= 0));
    seek = true;
  }
  return { list, re, note, seek };
}

/** -u 的名稱：沒有字尾的加 .service；有 * ? [ 的是萬用字元 */
function mangle(u) {
  let s = String(u);
  if (!/\.(service|socket|target|timer|mount|automount|swap|path|slice|scope|device)$/.test(s) && !/[*?[]/.test(s)) s += '.service';
  const re = '^' + s.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + (/[*?[]/.test(u) && !/\.[a-z]+$/.test(u) ? '' : '$');
  return new RegExp(re);
}

/** 一筆 → 一行或好幾行（verbose、json-pretty、-x） */
export function formatEntry(e, prev, o, ctx, colors, re) {
  const C = (c, s) => (colors && c ? c + s + A.n : s);
  const mode = o.output;
  const fields = () => (o.fields ? fieldsOf(e, ctx).filter(([k]) => o.fields.has(k)) : fieldsOf(e, ctx));
  const pc = e.p <= 3 ? A.red : e.p === 4 ? A.yel : e.p === 5 ? A.hl : e.p === 7 ? A.grey : '';
  const hlc = e.p <= 4 ? A.hl : A.red;
  const msg = (m) => {
    if (!colors) return m;
    if (re) { const x = re.exec(m); if (x && x[0]) return `${pc}${m.slice(0, x.index)}${hlc}${x[0]}${pc || A.n}${m.slice(x.index + x[0].length)}${A.n}`; }
    return pc ? pc + m + A.n : m;
  };
  if (mode === 'cat') return [msg(e.m)];
  if (/^json/.test(mode)) {
    const seed = o.hashKey || 0, hk = (k) => { let h = seed ^ 2166136261; for (let i = 0; i < k.length; i++) h = Math.imul(h ^ k.charCodeAt(i), 16777619); return h >>> 0; };
    const obj = [['__CURSOR', cursorOf(e, ctx)], ['__REALTIME_TIMESTAMP', String(Math.round(e.rt * 1000))], ['__MONOTONIC_TIMESTAMP', String(Math.round(e.mono * 1e6))], ['_BOOT_ID', e.bootId], ['__SEQNUM', String(e.seq)], ['__SEQNUM_ID', ctx.seqId], ...fields().filter(([k]) => k !== '_BOOT_ID')]
      .sort((a, b) => hk(a[0]) - hk(b[0]));
    const esc = (s) => JSON.stringify(s);
    if (mode === 'json-pretty') {
      const col = (s, c) => (colors ? c + s + A.n : s);
      return ['{', ...obj.map(([k, v], i) => `\t${col(esc(k), A.blue)} : ${col(esc(v), A.green)}${i < obj.length - 1 ? ',' : ''}`), '}'];
    }
    const line = '{' + obj.map(([k, v]) => `${esc(k)}:${esc(v)}`).join(',') + '}';
    return [mode === 'json-sse' ? `data: ${line}` : mode === 'json-seq' ? '\x1e' + line : line, ...(mode === 'json-sse' ? [''] : [])];
  }
  // export：開頭固定的六個（_BOOT_ID 在這裡，後面就不再印），一筆之後空一行。值裡有換行的（AppArmor 的 _SELINUX_CONTEXT 是 "unconfined\n"）照格式是二進位：
  // 欄位名稱、換行、8 個位元組的長度（11 = 垂直定位字元加 7 個 NUL）、值、換行 —— 終端機上看起來是名稱、空一行、值、空一行
  if (mode === 'export') return [`__CURSOR=${cursorOf(e, ctx)}`, `__REALTIME_TIMESTAMP=${Math.round(e.rt * 1000)}`, `__MONOTONIC_TIMESTAMP=${Math.round(e.mono * 1e6)}`, `__SEQNUM=${e.seq}`, `__SEQNUM_ID=${ctx.seqId}`, `_BOOT_ID=${e.bootId}`,
    ...fields().filter(([k]) => k !== '_BOOT_ID').flatMap(([k, v]) => (v.includes('\n') ? [k, '', ...v.replace(/\n$/, '').split('\n'), ''] : [`${k}=${v}`])), ''];
  if (mode === 'verbose') {
    const head = `${C(colors ? A.ul : '', fmtFull(e.rt, ctx.tzAt(e.rt), true))} ${C(colors ? A.grey : '', `[${cursorOf(e, ctx)}]`)}`;
    return [head, ...fields().map(([k, v]) => { const c = k === 'MESSAGE' ? A.hl : k.startsWith('_') ? A.green : ''; return '    ' + C(colors ? c : '', `${k}=${v.replace(/\n$/, '')}`); })];
  }
  // short 系列
  let pre = stamp(mode, e, ctx, prev);
  if (!o.noHost && e.host) pre += ' ' + e.host;
  if (mode === 'with-unit' && e.unit) pre += ' ' + e.unit;
  else pre += ' ' + (e.id || e.comm || 'unknown');
  if (e.pid != null) pre += `[${e.pid}]`;
  pre += ': ';
  const lines = String(e.m).split('\n'), outL = [pre + msg(lines[0])];
  for (const l of lines.slice(1)) outL.push(' '.repeat(pre.length) + msg(l));
  if (o.catalog) {
    const id = (e.x && e.x.MESSAGE_ID) || (e.about && (/^Started |^Finished /.test(e.m) ? '39f53479d3a045ac8e11786248231fbf' : /^Starting /.test(e.m) ? '7d4958e842da4a758f6c1cdc7b36dcc5' : null));
    const cat = id && CAT[id];
    if (cat) for (const l of cat({ ...e, job: e.job ?? 100 + (e.seq % 900) })) outL.push(C(colors ? A.grey : '', ('░░ ' + l).trimEnd()));
  }
  return outL;
}

function helpText(colors) {
  const u = (s) => (colors ? `\x1b[4m${s}\x1b[0m` : s), b = (s) => (colors ? `\x1b[0;1;39m${s}\x1b[0m` : s);
  return [
    'journalctl [OPTIONS...] [MATCHES...]', '', b('Query the journal.'), '', u('Source Options:'),
    '     --system                Show the system journal', '     --user                  Show the user journal for the current user', '  -M --machine=CONTAINER     Operate on local container',
    '  -m --merge                 Show entries from all available journals', '  -D --directory=PATH        Show journal files from directory', '     --file=PATH             Show journal file',
    '     --root=PATH             Operate on an alternate filesystem root', '     --image=PATH            Operate on disk image as filesystem root', '     --image-policy=POLICY   Specify disk image dissection policy',
    '     --namespace=NAMESPACE   Show journal data from specified journal namespace', '', u('Filtering Options:'),
    '  -S --since=DATE            Show entries not older than the specified date', '  -U --until=DATE            Show entries not newer than the specified date',
    '  -c --cursor=CURSOR         Show entries starting at the specified cursor', '     --after-cursor=CURSOR   Show entries after the specified cursor',
    '     --cursor-file=FILE      Show entries after cursor in FILE and update FILE', '  -b --boot[=ID]             Show current boot or the specified boot',
    '  -u --unit=UNIT             Show logs from the specified unit', '     --user-unit=UNIT        Show logs from the specified user unit',
    '  -t --identifier=STRING     Show entries with the specified syslog identifier', '  -p --priority=RANGE        Show entries with the specified priority',
    '     --facility=FACILITY...  Show entries with the specified facilities', '  -g --grep=PATTERN          Show entries with MESSAGE matching PATTERN',
    '     --case-sensitive[=BOOL] Force case sensitive or insensitive matching', '  -k --dmesg                 Show kernel message log from the current boot', '', u('Output Control Options:'),
    '  -o --output=STRING         Change journal output mode (short, short-precise,', '                               short-iso, short-iso-precise, short-full,',
    '                               short-monotonic, short-unix, verbose, export,', '                               json, json-pretty, json-sse, json-seq, cat,', '                               with-unit)',
    '     --output-fields=LIST    Select fields to print in verbose/export/json modes', '  -n --lines[=[+]INTEGER]    Number of journal entries to show',
    '  -r --reverse               Show the newest entries first', '     --show-cursor           Print the cursor after all the entries',
    '     --utc                   Express time in Coordinated Universal Time (UTC)', '  -x --catalog               Add message explanations where available',
    '     --no-hostname           Suppress output of hostname field', '     --no-full               Ellipsize fields', '  -a --all                   Show all fields, including long and unprintable',
    '  -f --follow                Follow the journal', '     --no-tail               Show all lines, even in follow mode', '     --truncate-newline      Truncate entries by first newline character',
    '  -q --quiet                 Do not show info messages and privilege warning', '', u('Pager Control Options:'), '     --no-pager              Do not pipe output into a pager',
    '  -e --pager-end             Immediately jump to the end in the pager', '', u('Forward Secure Sealing (FSS) Options:'),
    '     --interval=TIME         Time interval for changing the FSS sealing key', '     --verify-key=KEY        Specify FSS verification key', '     --force                 Override of the FSS key pair with --setup-keys', '',
    u('Commands:'), '  -h --help                  Show this help text', '     --version               Show package version', '  -N --fields                List all field names currently used',
    '  -F --field=FIELD           List all values that a specified field takes', '     --list-boots            Show terse information about recorded boots',
    '     --disk-usage            Show total disk usage of all journal files', '     --vacuum-size=BYTES     Reduce disk usage below specified size',
    '     --vacuum-files=INT      Leave only the specified number of journal files', '     --vacuum-time=TIME      Remove journal files older than specified time',
    '     --verify                Verify journal file consistency', '     --sync                  Synchronize unwritten journal messages to disk',
    '     --relinquish-var        Stop logging to disk, log to temporary file system', '     --smart-relinquish-var  Similar, but NOP if log directory is on root mount',
    '     --flush                 Flush all journal data from /run into /var', '     --rotate                Request immediate rotation of the journal files',
    '     --header                Show journal header information', '     --list-catalog          Show all message IDs in the catalog', '     --dump-catalog          Show entries in the message catalog',
    '     --update-catalog        Update the message catalog database', '     --setup-keys            Generate a new FSS key pair', '',
    `See the ${colors ? '\x1b]8;;man:journalctl(1)\x07journalctl(1) man page\x1b]8;;\x07' : 'journalctl(1) man page'} for details.`,
  ];
}

/**
 * 給 journalctlCmd 的 ctx：把 engine/journal.js 的紀錄（模擬時鐘的秒）換成這台電腦的時間（毫秒）、boot ID 與序號。
 * w: { nowMs（這台電腦現在幾點）, zone（ui/term-date.js 的時區：at(ms) → { name, off（小時） }）, host(t, bootKey, atBoot), user, mac(ifId), ip(ifId, t), dhcp(ifId), gw(ifId), carrier(ifId, t), ntp }
 */
export function journalCtx(state, dev, w) {
  const clock = (state && state.clock) || 0;
  const wall = (t) => w.nowMs - (clock - t) * 1000;
  const tzAt = (ms) => { const z = w.zone.at(ms); return { abbr: z.name, off: z.off * 3600000 }; };
  const boots = bootsOf(state, dev);
  const byKey = new Map(boots.map((b) => [b.key, b]));
  const es = journalOf(state, dev, { ...w, wall, tzOff: (ms) => tzAt(ms).off, stamp: (ms) => fmtFull(ms, tzAt(ms), true) });
  // journalOf 每次都是新產生的物件：直接加上欄位（一次幾萬筆的時候，複製一份很慢）
  const last = boots[boots.length - 1];
  const entries = es;
  for (let k = 0; k < es.length; k++) { const e = es[k]; e.rt = wall(e.t); e.bootId = (byKey.get(e.boot) || last).id; e.seq = k + 1; }
  const list = [];
  for (const b of boots) {
    const mine = entries.filter((e) => e.boot === b.key);
    if (mine.length) list.push({ id: b.id, first: mine[0].rt, last: mine[mine.length - 1].rt });
  }
  const machineId = machineIdOf(dev), seqId = machineIdOf({ id: dev.id + '#seqnum', model: '', name: '' });
  const jf = ((state && state.dyn && state.dyn.jf) || {})[dev.id] || {};
  const filesAt = (rots) => journalFiles(entries, boots, rots, new Set(jf.del || []), { wall, machineId, seqId, dev });
  return { entries, boots: list, cur: boots[boots.length - 1].id, now: w.nowMs, tzAt, machineId, seqId, files: filesAt(jf.rot || []), rotated: () => filesAt([...(jf.rot || []), clock]) };
}

/**
 * /var/log/journal/<machine-id>/ 的檔案（journald 的 SplitMode=uid）：現在寫的 system.journal 與每個帳號的 user-UID.journal，
 * journalctl --rotate 封存的 system@<seqnum ID>-<第一筆的序號>-<第一筆的時間>.journal，
 * 上一次沒有好好關機留下的 system@<改名的時間>-<亂數>.journal~（下一次開機 journald 發現沒有關好，改名換一個新的）。每個檔案 8 MiB（journald 一次長 8 MiB）
 */
function journalFiles(entries, boots, rots, del, c) {
  const dir = `/var/log/journal/${c.machineId}`, hex = (n) => Math.max(0, Math.round(n)).toString(16).padStart(16, '0');
  const ownerOf = (e) => ((e.uid ?? 0) >= 1000 ? `user-${e.uid}` : 'system');
  const cuts = [...boots.filter((b) => b.dirty).map((b) => ({ t: b.b + 0.5, dirty: true, b })), ...rots.map((t) => ({ t }))].sort((a, b) => a.t - b.t);
  const out = [], seen = new Set();
  let from = -Infinity;
  for (const cut of cuts) {
    const seg = entries.filter((e) => e.t >= from && e.t < cut.t);
    const owners = new Map();
    for (const e of seg) { const k = ownerOf(e); if (!owners.has(k)) owners.set(k, e); seen.add(k); }
    if (!cut.dirty) for (const k of seen) if (!owners.has(k)) owners.set(k, null);
    for (const [k, head] of owners) {
      const rt = cut.dirty ? c.wall(cut.t) : head ? head.rt : c.wall(cut.t);
      const name = cut.dirty ? `${k}@${hex(c.wall(cut.t) * 1000)}-${hex(hash(`${c.dev.id}|${k}|${cut.b.key}`) * 4096 + (hash(k + cut.b.key) % 4096))}.journal~` : `${k}@${c.seqId}-${hex(head ? head.seq : 0)}-${hex(rt * 1000)}.journal`;
      if (!del.has(name)) out.push({ name, path: `${dir}/${name}`, size: 8 * 1048576, archived: true, rt });
    }
    from = cut.t;
  }
  const act = new Set(['system', ...seen, ...entries.filter((e) => e.t >= from).map(ownerOf)]);
  for (const k of [...act].sort((a, b) => (a === 'system' ? -1 : b === 'system' ? 1 : a.localeCompare(b)))) out.push({ name: `${k}.journal`, path: `${dir}/${k}.journal`, size: 8 * 1048576, archived: false, rt: Infinity });
  return out;
}
/** systemd 的 format_bytes（1024 進位，一位小數；1 KiB 以下是 B） */
export function fmtBytes(n) {
  const U = ['E', 'P', 'T', 'G', 'M', 'K'];
  for (let i = 0; i < U.length; i++) { const f = 2 ** (10 * (6 - i)); if (n >= f) { const d = Math.floor((n * 10) / f); return `${Math.floor(d / 10)}${d % 10 ? '.' + (d % 10) : '.0'}${U[i]}`; } }
  return `${n}B`;
}
/** --vacuum-size 的大小（parse_size，1024 進位） */
function parseBytes(v) {
  const m = /^(\d+(?:\.\d+)?)([KMGTPE]?)$/i.exec(String(v));
  return m ? Math.floor(+m[1] * 1024 ** ' KMGTPE'.indexOf((m[2] || ' ').toUpperCase())) : null;
}
