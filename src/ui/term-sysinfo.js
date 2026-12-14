// 主機上的 lsb_release（Ubuntu 24.04 的 lsb-release 12.0-2：lsb-release-minimal 的 shell 版本）與 hostnamectl（systemd 255.4-1ubuntu8.4）。
// lsb_release 讀 /etc/os-release；hostnamectl 問 systemd-hostnamed（/etc/hostname、/etc/machine-info、核心的主機名稱、DMI 的硬體資料）。
// 純函式：回傳 { out, err, code }；hostnamectl 改了設定再加上 set（{ kern, stat, info }，由呼叫的那一層記下來）。
import { getopt } from './term-id.js';
import { chassisOf } from '../engine/dmi.js';
import { SD_FEATURES as FEATURES } from '../engine/journal.js';

/** base-files 的 /usr/lib/os-release（Ubuntu 24.04.1） */
export const OS = { NAME: 'Ubuntu', ID: 'ubuntu', PRETTY_NAME: 'Ubuntu 24.04.1 LTS', VERSION_ID: '24.04', VERSION_CODENAME: 'noble', HOME_URL: 'https://www.ubuntu.com/' };
/** /etc/lsb-release（base-files 另外放的舊格式） */
export const LSB_RELEASE = ['DISTRIB_ID=Ubuntu', 'DISTRIB_RELEASE=24.04', 'DISTRIB_CODENAME=noble', 'DISTRIB_DESCRIPTION="Ubuntu 24.04.1 LTS"'];
const res = (out, err = [], code = 0) => ({ out, err, code });

// ───────────── lsb_release ─────────────
const LSB_HELP = ['Usage: lsb_release [options]', '', 'Options:', '  -h, --help         show this help message and exit', '  -v, --version      show LSB modules this system supports',
  '  -i, --id           show distributor ID', '  -d, --description  show description of this distribution', '  -r, --release      show release number of this distribution',
  '  -c, --codename     show code name of this distribution', '  -a, --all          show all of the above information', '  -s, --short        show requested information in short format'];
const LSB_LONGS = [['help', 'h'], ['version', 'v'], ['id', 'i'], ['description', 'd'], ['release', 'r'], ['codename', 'c'], ['all', 'a'], ['short', 's']];

/**
 * lsb_release 是 /bin/sh 的腳本：util-linux 的 getopt --name lsb_release -o hvidrcas 先整理參數（每個錯的選項都印一行，最後 exit 2），
 * ID 的第一個字改成大寫、和 NAME 只差在大小寫就用 NAME；「No LSB modules are available.」只在標準輸出是終端機的時候印到 stderr
 */
export function lsbRelease(argv, c) {
  const err = [], ids = [];
  for (const a of argv) {
    // 沒有要參數的選項：一個字一個字照 getopt_long 檢查（-xa 的 x 錯了，a 還是算），每個錯誤都印出來
    const parts = a.length > 2 && a[0] === '-' && a[1] !== '-' ? [...a.slice(1)].map((ch) => '-' + ch) : [a];
    for (const p of parts) {
      const g = getopt('lsb_release', [p], 'hvidrcas', LSB_LONGS);
      for (const o of g.opts) (o.err ? err : ids).push(o.err || o.id);
    }
    if (a === '--') break;
  }
  if (err.length) return res([], err, 2);
  if (ids.includes('h')) return res([...LSB_HELP]);
  const on = (k) => ids.includes(k) || ids.includes('a'), short = ids.includes('s');
  let id = OS.ID ? OS.ID[0].toUpperCase() + OS.ID.slice(1) : '';
  if (OS.NAME != null && id.toLowerCase() === OS.NAME.toLowerCase()) id = OS.NAME;
  const out = [], line = (label, v) => out.push(short ? v : `${label}:\t${v}`);
  if (on('i')) line('Distributor ID', id || 'n/a');
  if (on('d')) line('Description', OS.PRETTY_NAME || 'n/a');
  if (on('r')) line('Release', OS.VERSION_ID || 'n/a');
  if (on('c')) line('Codename', OS.VERSION_CODENAME || 'n/a');
  return res(out, c.tty ? ['No LSB modules are available.'] : [], 0);
}

// ───────────── hostnamectl ─────────────
export const SYSTEMD_VERSION = '255.4-1ubuntu8.4';
// terminal-util.h 的顏色
const A = { blue: '\x1b[0;94m', grey: '\x1b[0;38;5;245m', yellow: '\x1b[0;1;38;5;185m', hi: '\x1b[0;1;39m', green: '\x1b[0;32m', hgreen: '\x1b[0;1;32m', red: '\x1b[0;31m', hred: '\x1b[0;1;31m', n: '\x1b[0m' };

/** get_color_mode()：$SYSTEMD_COLORS 優先，再來 $NO_COLOR；標準輸出是終端機、TERM 不是 dumb 才上色 */
export function sdColors(c) {
  const e = c.env || {};
  if (e.SYSTEMD_COLORS != null) {
    const v = String(e.SYSTEMD_COLORS).toLowerCase();
    if (/^(1|yes|y|true|t|on|16|256|24bit)$/.test(v)) return true;
    if (/^(0|no|n|false|f|off)$/.test(v)) return false;
  }
  if (e.NO_COLOR != null) return false;
  return !!c.tty && !!e.TERM && e.TERM !== 'dumb';
}

/** hostname-util.c 的 hostname_is_valid（不收結尾的點）與 hostname_cleanup */
export function hostnameValid(s, trailingDot = false) {
  if (!s) return false;
  let dot = true, hyphen = true, dots = 0;
  for (const ch of s) {
    if (ch === '.') { if (dot || hyphen) return false; dot = true; hyphen = false; dots++; }
    else if (ch === '-') { if (dot) return false; dot = false; hyphen = true; }
    else { if (!/^[A-Za-z0-9]$/.test(ch)) return false; dot = hyphen = false; }
  }
  if (dot && (dots < 2 || !trailingDot)) return false;
  if (hyphen) return false;
  return new TextEncoder().encode(s).length <= 64;
}
export function hostnameCleanup(s) {
  let d = '', dot = true, hyphen = true;
  for (const ch of s) {
    if (d.length >= 64) break;
    if (ch === '.') { if (dot || hyphen) continue; d += '.'; dot = true; hyphen = false; }
    else if (ch === '-') { if (dot) continue; d += '-'; dot = false; hyphen = true; }
    else if (/^[A-Za-z0-9]$/.test(ch)) { d += ch; dot = hyphen = false; }
  }
  if (d && /[-.]$/.test(d)) d = d.slice(0, -1);
  return d;
}

const USEC = { y: 31557600, month: 2629800, w: 604800, d: 86400 };
/** format_timespan(…, USEC_PER_DAY)：y、month、w、d，不到一天的零頭不印 */
export function timespanDay(sec) {
  if (sec <= 0) return '0';
  const parts = [];
  let t = sec;
  for (const [u, n] of Object.entries(USEC)) {
    if (t <= 0 || (t < USEC.d && parts.length)) break;
    if (t < n) continue;
    parts.push(`${Math.floor(t / n)}${u}`);
    t %= n;
  }
  return parts.join(' ');
}
const WDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** format_timestamp_style(TIMESTAMP_DATE)：一律用 UTC 的「Tue 2024-04-16」 */
const dateUtc = (ms) => { const d = new Date(ms); return `${WDAY[d.getUTCDay()]} ${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`; };
/** get_firmware_date()：bios_date 是 MM/DD/YYYY，換成那一天 UTC 的午夜 */
function firmwareDate(s) {
  const m = /^(\d+)\/(\d+)\/(\d+)$/.exec(s || '');
  if (!m) return null;
  const [mo, d, y] = [+m[1], +m[2], +m[3]];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1970) return null;
  const ms = Date.UTC(y, mo - 1, d), x = new Date(ms);
  return x.getUTCDate() === d && x.getUTCMonth() === mo - 1 ? ms : null;
}

const HELP = (hi) => ['hostnamectl [OPTIONS...] COMMAND ...', '', `${hi ? A.hi : ''}Query or change system hostname.${hi ? A.n : ''}`, '', 'Commands:',
  '  status                 Show current hostname settings', '  hostname [NAME]        Get/set system hostname', '  icon-name [NAME]       Get/set icon name for host',
  '  chassis [NAME]         Get/set chassis type for host', '  deployment [NAME]      Get/set deployment environment for host', '  location [NAME]        Get/set location for host',
  '', 'Options:', '  -h --help              Show this help', '     --version           Show package version', '     --no-ask-password   Do not prompt for password',
  '  -H --host=[USER@]HOST  Operate on remote host', '  -M --machine=CONTAINER Operate on local container', '     --transient         Only set transient hostname',
  '     --static            Only set static hostname', '     --pretty            Only set pretty hostname', '     --json=pretty|short|off', '                         Generate JSON output',
  '', `See the ${hi ? '\x1b]8;;man:hostnamectl(1)\x07' : ''}hostnamectl(1) man page${hi ? '\x1b]8;;\x07' : ''} for details.`];
// [動詞, 最少, 最多（null 是不限）]；set-* 是舊的寫法
const VERBS = [['status', null, 1, 'status'], ['hostname', null, 2, 'hostname'], ['set-hostname', 2, 2, 'hostname'], ['icon-name', null, 2, 'icon-name'], ['set-icon-name', 2, 2, 'icon-name'],
  ['chassis', null, 2, 'chassis'], ['set-chassis', 2, 2, 'chassis'], ['deployment', null, 2, 'deployment'], ['set-deployment', 2, 2, 'deployment'],
  ['location', null, 2, 'location'], ['set-location', 2, 2, 'location'], ['help', null, null, 'help']];
const CHASSIS = ['vm', 'container', 'desktop', 'laptop', 'convertible', 'server', 'tablet', 'handset', 'watch', 'embedded'];
const GLYPH = { laptop: '💻', desktop: '🖥️', server: '🖳', tablet: '具', watch: '⌚', handset: '🕻', vm: '🖴', container: '☐' };

/** string-util.c 的 strlevenshtein（含相鄰兩個字對調） */
function lev(x, y) {
  if (x === y) return 0;
  if (!x) return y.length;
  if (!y) return x.length;
  let t0 = new Array(y.length + 1).fill(0), t1 = Array.from({ length: y.length + 1 }, (_, i) => i), t2 = new Array(y.length + 1).fill(0);
  for (let i = 0; i < x.length; i++) {
    t2[0] = i + 1;
    for (let j = 0; j < y.length; j++) {
      t2[j + 1] = t1[j] + (x[i] !== y[j] ? 1 : 0);
      if (i > 0 && j > 0 && x[i - 1] === y[j] && x[i] === y[j - 1] && t2[j + 1] > t0[j - 1] + 1) t2[j + 1] = t0[j - 1] + 1;
      if (t2[j + 1] > t1[j + 1] + 1) t2[j + 1] = t1[j + 1] + 1;
      if (t2[j + 1] > t2[j] + 1) t2[j + 1] = t2[j] + 1;
    }
    [t0, t1, t2] = [t1, t2, t0];
  }
  return t1[y.length];
}
/** verbs.c 的 dispatch_verb：不認得的動詞先找開頭一樣的、再找編輯距離 5 以內最近的 */
function findVerb(name) {
  const v = VERBS.find((x) => x[0] === name);
  if (v) return { v };
  let best = null, bd = Infinity;
  for (const x of VERBS) if (x[0].startsWith(name) && x[0].length - name.length < bd) { bd = x[0].length - name.length; best = x; }
  if (!best) { bd = Infinity; for (const x of VERBS) { const d = lev(x[0], name); if (d <= 5 && d < bd) { bd = d; best = x; } } }
  return { err: best ? `Unknown command verb '${name}', did you mean '${best[0]}'?` : `Unknown command verb '${name}'.` };
}

/** systemd 的 JSON（json.c 的 json_format）：pretty 用 tab 縮排、「 : 」；上色時字串是綠色、null 是粗體 */
function jsonText(obj, pretty, color) {
  // eslint-disable-next-line no-control-regex
  const str = (s) => `"${color ? A.green : ''}${String(s).replace(/[\\"\b\f\n\r\t]/g, (ch) => ({ '\\': '\\\\', '"': '\\"', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t' })[ch]).replace(/[\x00-\x1f]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'))}${color ? A.n : ''}"`;
  const val = (v) => (v == null ? `${color ? A.hi : ''}null${color ? A.n : ''}` : typeof v === 'number' ? `${color ? '\x1b[0;1;34m' : ''}${v}${color ? A.n : ''}` : str(v));
  const ent = Object.entries(obj);
  if (!pretty) return [`{${ent.map(([k, v]) => `${str(k)}:${val(v)}`).join(',')}}`];
  return ['{', ...ent.map(([k, v], i) => `\t${str(k)} : ${val(v)}${i < ent.length - 1 ? ',' : ''}`), '}'];
}

/**
 * hostnamectl。c：{ root, tty, cols, env, now（這台的時鐘，毫秒）, kern（核心的主機名稱）, stat（/etc/hostname，沒有這個檔是 null）,
 * info（/etc/machine-info：PRETTY_HOSTNAME、ICON_NAME、CHASSIS、DEPLOYMENT、LOCATION）, dmi（engine/dmi.js）, machineId, bootId, kernel（uname）}
 */
export function hostnamectlCmd(argv, c) {
  const color = sdColors(c), out = [], err = [];
  const fail = (m, code = 1) => res(out, [...err, m], code);
  const longs = [['help', 'h'], ['version', 'V'], ['transient', 'T'], ['static', 'S'], ['pretty', 'P'], ['host', 'H', true], ['machine', 'M', true], ['no-ask-password', 'N'], ['json', 'J', true]];
  const g = getopt('hostnamectl', argv, 'hH:M:', longs);
  const f = { T: false, S: false, P: false, ask: true, json: null };
  let remote = null;
  for (const o of g.opts) {
    if (o.err) return res([], [o.err], 1);
    if (o.id === 'h') return res(HELP(color));
    if (o.id === 'V') return res([`${color ? A.hi : ''}systemd 255${color ? A.n : ''} (${SYSTEMD_VERSION})`, color ? FEATURES.split(' ').map((w) => (w[0] === '+' ? `${A.hgreen}+${A.green}${w.slice(1)}${A.n}` : w[0] === '-' ? `${A.hred}-${A.red}${w.slice(1)}${A.n}` : w)).join(' ') : FEATURES]);
    if (o.id === 'H' || o.id === 'M') remote = o.id;
    else if (o.id === 'T') f.T = true;
    else if (o.id === 'S') f.S = true;
    else if (o.id === 'P') f.P = true;
    else if (o.id === 'N') f.ask = false;
    else if (o.id === 'J') {
      if (o.arg === 'help') return res(['pretty', 'short', 'off']);
      if (o.arg === 'pretty') f.json = 'pretty'; else if (o.arg === 'short') f.json = 'short'; else if (o.arg === 'off') f.json = null;
      else return res([], [`Unknown argument to --json= switch: ${o.arg}`], 1);
    }
  }
  if (remote) return { ...res([], [], 1), remote };
  const ops = g.ops;
  let verb;
  if (!ops.length) verb = VERBS[0];
  else { const r = findVerb(ops[0]); if (r.err) return fail(r.err); verb = r.v; }
  const left = ops.length || 1;
  if (verb[1] != null && left < verb[1]) return fail('Too few arguments.');
  if (verb[2] != null && left > verb[2]) return fail('Too many arguments.');
  const args = ops.length ? ops : [verb[0]];

  // systemd-hostnamed 這一邊
  const st = { kern: c.kern, stat: c.stat, info: { ...(c.info || {}) } };
  let changed = false;
  // hostnamed 自己寫進 journal 的（log_info）：改了核心的名稱是 Hostname set to <…> (static|transient|default)，改 /etc/machine-info 是 Changed … to '…'
  const logs = [];
  const r0 = (() => {
  const chassis = () => st.info.CHASSIS || chassisOf(c.dmi);
  const icon = () => st.info.ICON_NAME || (chassis() ? `computer-${chassis()}` : 'computer');
  const hostname = () => (!st.kern || st.kern === '(none)' || /^localhost(\.localdomain)?$/i.test(st.kern) ? 'localhost' : st.kern);
  const get = (p) => ({ Hostname: hostname(), StaticHostname: st.stat || '', PrettyHostname: st.info.PRETTY_HOSTNAME || '', IconName: icon(), Chassis: chassis() || '', Deployment: st.info.DEPLOYMENT || '', Location: st.info.LOCATION || '' })[p];
  // polkit：root（CAP_SYS_ADMIN）直接過；一般帳號在這個模擬裡沒有代理程式（pkttyagent）問密碼
  const auth = () => (c.root ? null : 'Interactive authentication required.');
  // context_update_kernel_hostname：/etc/hostname 優先，再來是指定的暫時名稱，都沒有就是 localhost
  const kernUpdate = (transient) => { const n = st.stat || transient || 'localhost'; if (n !== st.kern) { st.kern = n; changed = true; logs.push(`Hostname set to <${n}> (${st.stat ? 'static' : transient ? 'transient' : 'default'})`); } };
  const call = {
    SetHostname: (name) => {
      name = name || null;
      if (name && !hostnameValid(name)) return `Invalid hostname '${name}'`;
      const a = auth(); if (a) return a;
      kernUpdate(name); return null;
    },
    SetStaticHostname: (name) => {
      name = name || null;
      if (name === (st.stat || null)) return null;
      if (name && !hostnameValid(name)) return `Invalid static hostname '${name}'`;
      const a = auth(); if (a) return a;
      st.stat = name; changed = true; kernUpdate(null); return null;
    },
  };
  const info = (key, what, test) => (name) => {
    name = name || null;
    if (name === (st.info[key] || null)) return null;
    if (name && test && !test(name)) return `Invalid ${what} '${name}'`;
    const a = auth(); if (a) return a;
    if (name) st.info[key] = name; else delete st.info[key];
    changed = true; logs.push(`Changed ${what} to '${name || 'n/a'}'`); return null;
  };
  // eslint-disable-next-line no-control-regex
  const noCc = (s) => !/[\x00-\x1f\x7f]/.test(s);
  call.SetPrettyHostname = info('PRETTY_HOSTNAME', 'pretty hostname', noCc);
  call.SetIconName = info('ICON_NAME', 'icon name', (s) => s !== '.' && s !== '..' && !s.includes('/') && s.length <= 255);
  call.SetChassis = info('CHASSIS', 'chassis', (s) => CHASSIS.includes(s));
  call.SetDeployment = info('DEPLOYMENT', 'deployment', (s) => /^[A-Za-z0-9.:-]+$/.test(s));
  call.SetLocation = info('LOCATION', 'location', noCc);
  const done = (code = 0) => ({ ...res(out, err, code), ...(changed ? { set: st } : {}) });
  const set = (target, method, value) => { const e = call[method](value); if (e) { err.push(`Could not set ${target}: ${e}`); return false; } return true; };
  const one = (prop) => { out.push(get(prop)); return done(); };

  switch (verb[3]) {
    case 'help': return res(HELP(color));
    case 'status': {
      if (f.json) return res(jsonText(describe(c, st, chassis(), icon(), hostname()), f.json === 'pretty', color && f.json === 'pretty'));
      if (f.P || f.S || f.T) return byFlag();
      const t = statusTable(c, st, chassis(), icon(), hostname(), color);
      return { ...res(t.lines), cut: t.cut };
    }
    case 'hostname': {
      if (args.length === 1) return byFlag();
      let name = args[1];
      const implicit = !f.P && !f.S && !f.T;
      if (implicit) f.P = f.S = f.T = true;
      if (!implicit && !f.S && f.T && st.stat) err.push('Hint: static hostname is already set, so the specified transient hostname will not be used.');
      if (f.P) {
        // 本來就是合法的主機名稱：不要 pretty 名稱；不是的話原樣當成 pretty，清乾淨的當成 static
        if (!set('pretty hostname', 'SetPrettyHostname', implicit && hostnameValid(name, true) ? '' : name)) return done(1);
        name = hostnameCleanup(name);
      }
      if (f.S && !set('static hostname', 'SetStaticHostname', name)) return done(1);
      if (f.T && !set('transient hostname', 'SetHostname', name)) return done(1);
      return done();
    }
    case 'icon-name': if (args.length === 1) return one('IconName'); return done(set('icon', 'SetIconName', args[1]) ? 0 : 1);
    case 'chassis': if (args.length === 1) return one('Chassis'); return done(set('chassis', 'SetChassis', args[1]) ? 0 : 1);
    case 'deployment': if (args.length === 1) return one('Deployment'); return done(set('deployment', 'SetDeployment', args[1]) ? 0 : 1);
    case 'location': if (args.length === 1) return one('Location'); return done(set('location', 'SetLocation', args[1]) ? 0 : 1);
    default: return done();
  }
  function byFlag() {
    if (+f.P + +f.S + +f.T > 1) return fail('Cannot query more than one name type at a time');
    return one(f.P ? 'PrettyHostname' : f.S ? 'StaticHostname' : 'Hostname');
  }
  })();
  // bus：問過 systemd-hostnamed（D-Bus 叫起來的服務，閒置 30 秒自己結束；journal 看得到 Starting / Started）
  return { ...r0, bus: verb[3] !== 'help', logs };
}

/** hostnamed 的 Describe：一般帳號拿不到序號與 product UUID（polkit 的 get-description 沒有過） */
function describe(c, st, chassis, icon, hostname) {
  const fw = firmwareDate(c.dmi.biosDate), k = c.kernel;
  return {
    Hostname: hostname, StaticHostname: st.stat || null, PrettyHostname: st.info.PRETTY_HOSTNAME || null, DefaultHostname: 'localhost',
    HostnameSource: st.stat && st.kern === st.stat ? 'static' : 'transient', IconName: icon, Chassis: chassis, Deployment: st.info.DEPLOYMENT || null, Location: st.info.LOCATION || null,
    KernelName: k.sysname, KernelRelease: k.release, KernelVersion: k.version, OperatingSystemPrettyName: OS.PRETTY_NAME, OperatingSystemCPEName: null, OperatingSystemHomeURL: OS.HOME_URL,
    HardwareVendor: c.dmi.vendor || null, HardwareModel: c.dmi.model || null, HardwareSerial: c.root ? c.dmi.serial : null,
    FirmwareVersion: c.dmi.biosVersion || null, FirmwareVendor: c.dmi.biosVendor || null, ...(fw != null ? { FirmwareDate: fw * 1000 } : {}),
    ProductUUID: c.root ? c.dmi.uuid.replace(/-/g, '') : null,
  };
}

/** print_status_info：table_new_vertical 的兩欄（欄名靠右加冒號、亮藍色），值太長照畫面寬度從後面截掉（…） */
function statusTable(c, st, chassis, icon, hostname, color) {
  const rows = [], add = (k, v, col) => rows.push([k, v, col]);
  add('Static hostname', st.stat || null);
  if (st.info.PRETTY_HOSTNAME && st.info.PRETTY_HOSTNAME !== st.stat) add('Pretty hostname', st.info.PRETTY_HOSTNAME);
  if (hostname && hostname !== st.stat) add('Transient hostname', hostname);
  if (icon) add('Icon name', icon);
  if (chassis) add('Chassis', GLYPH[chassis] ? `${chassis} ${GLYPH[chassis]}` : chassis);
  if (st.info.DEPLOYMENT) add('Deployment', st.info.DEPLOYMENT);
  if (st.info.LOCATION) add('Location', st.info.LOCATION);
  add('Machine ID', c.machineId);
  add('Boot ID', c.bootId);
  if (c.dmi.virt) add('Virtualization', c.dmi.virt);
  add('Operating System', OS.PRETTY_NAME, null, OS.HOME_URL);
  rows[rows.length - 1][3] = OS.HOME_URL;
  add('Kernel', `${c.kernel.sysname} ${c.kernel.release}`);
  add('Architecture', 'x86-64');
  if (c.dmi.vendor) add('Hardware Vendor', c.dmi.vendor);
  if (c.dmi.model) add('Hardware Model', c.dmi.model);
  if (c.dmi.biosVersion) add('Firmware Version', c.dmi.biosVersion);
  const fw = firmwareDate(c.dmi.biosDate);
  if (fw != null) {
    add('Firmware Date', dateUtc(fw));
    if (fw < c.now) { const age = Math.floor((c.now - fw) / 1000); add('Firmware Age', timespanDay(age), age > 2 * USEC.y ? A.yellow : null); }
  }
  const kw = Math.max(...rows.map((r) => r[0].length + 1));
  // 寬度：終端機的欄數；不是終端機的話是 $COLUMNS，沒有就是 80
  const width = c.tty ? c.cols || 80 : parseInt((c.env || {}).COLUMNS, 10) || 80;
  const vw = Math.max(1, width - kw - 1);
  let cut = false;
  const lines = rows.map(([k, v, col, url]) => {
    let t = v == null ? '(unset)' : v;
    if ([...t].length > vw) { t = [...t].slice(0, vw - 1).join('') + '…'; cut = true; }
    const key = (k + ':').padStart(kw);
    if (!color) return `${key} ${t}`;
    const vc = v == null ? A.grey : col;
    const body = url ? `\x1b]8;;${url}\x07${t}\x1b]8;;\x07` : t;
    return `${A.blue}${key}${A.n} ${vc ? vc + body + A.n : body}`;
  });
  return { lines, cut: cut && c.tty ? width : 0 };
}
