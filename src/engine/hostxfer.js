// 主機（Linux）的檔案傳輸用戶端：scp、sftp（走 SSH，TCP 22）與 tftp（UDP 69），以及家目錄裡的檔案。
//
// 主機：d.home = { 路徑: { size, md5, kind, lines?, img?, t } } —— 路徑相對於家目錄（r1.cfg、Downloads/r1.cfg）
// 對象：放檔案的伺服器（engine/files.js 的 d.files、d.ftpUsers；伺服器角色開了 SCP / SFTP 或 TFTP）；
//       開了 ip scp server enable 的 Cisco IOS（只會舊的 SCP 協定：OpenSSH 9 之後的 scp 要加 -O，沒有 SFTP）；
//       Nexus（feature scp-server 是舊的 SCP 協定，feature sftp-server 是 SFTP）
import { flowBulk, throughput } from './sim.js';
import { remoteOpen } from './remote.js';
import { iosSession, runningConfig, startupConfig, startupFromText } from './ios.js';
import { configFile, ensureFlash, flashFree, fmtBytes, fsName, md5Of, transfer, writeRate } from './files.js';
import { isNexus } from './mtu.js';
import { bootTime, deviceTime, logEvent, markReboot } from './ops.js';
import { fortiConfig, fortiFromText, fortiImageCheck } from './fortios.js';
import { onBulk } from './wire.js';

const clone = (x) => JSON.parse(JSON.stringify(x));
const two = (n) => String(n).padStart(2, '0');

// ───────────────────────── 家目錄 ─────────────────────────

export const HOME_DIRS = ['Desktop', 'Documents', 'Downloads'];
/** 藏起來的目錄（ls 要加 -a 才看得到）：~/.ssh 放 SSH 的金鑰和 known_hosts（engine/sshkeys.js） */
export const HIDDEN_DIRS = ['.ssh'];
/** 每台電腦的家目錄裡本來就有的檔案：IT 放的公司根憑證（刪不掉、蓋不掉） */
const BUILTIN = { 'corp-root-ca.crt': { size: 1338, md5: md5Of('corp-root-ca.crt'), kind: 'cert', t: -1 } };
export const isBuiltin = (key) => Object.prototype.hasOwnProperty.call(BUILTIN, key);
/** 家目錄裡所有的檔案：{ 路徑: 檔案 } */
export const homeFiles = (d) => ({ ...BUILTIN, ...(d.home || {}) });

/**
 * 使用者打的本機路徑指的是家目錄裡的什麼。只有家目錄和它底下的 Desktop / Documents / Downloads 三個目錄，加上藏起來的 .ssh。
 * 回傳 { ok, dir（'' 是家目錄）, name（'' 代表指的是目錄本身）, key（d.home 的鍵） }
 * 或 { ok: false, why: 'outside'（家目錄以外）| 'nodir'（沒有這個目錄） }
 */
export function homePath(user, p) {
  let s = String(p ?? '').trim();
  const abs = '/home/' + user, slash = s.endsWith('/');
  if (s === '~' || s === abs) s = '.';
  else if (s.startsWith('~/')) s = s.slice(2);
  else if (s.startsWith(abs + '/')) s = s.slice(abs.length + 1);
  else if (s.startsWith('/')) return { ok: false, why: 'outside' };
  const parts = s.split('/').filter((x) => x && x !== '.');
  if (parts.includes('..')) return { ok: false, why: 'outside' };
  const dir = parts.length && (HOME_DIRS.includes(parts[0]) || HIDDEN_DIRS.includes(parts[0])) ? parts.shift() : '';
  if (parts.length > 1 || (parts.length && slash)) return { ok: false, why: 'nodir' };
  const name = parts[0] || '';
  return { ok: true, dir, name, key: name ? (dir ? dir + '/' : '') + name : '' };
}
/** 把一個檔案放進家目錄（蓋掉同名的） */
export function homePut(state, d, key, file) {
  (d.home ||= {})[key] = { ...clone(file), t: state.clock || 0 };
}

// ───────────────────────── 畫面上的格式 ─────────────────────────

const UNIT = ' KMGT';
/** OpenSSH 進度列的大小（progressmeter.c 的 format_size）：1523、  12KB、 667MB */
function meterSize(bytes) {
  let i = 0, b = Math.max(0, Math.round(bytes));
  for (; b >= 10000 && UNIT[i] !== 'T'; i++) b = Math.floor((b + 512) / 1024);
  return String(b).padStart(4) + UNIT[i] + (i ? 'B' : ' ');
}
/** 進度列的速率（format_rate）：  1.4MB、 45.2MB */
function meterRate(bps) {
  let i = 0, b = Math.max(0, Math.round(bps)) * 100;
  for (; b >= 100 * 1000 && UNIT[i] !== 'T'; i++) b = Math.floor((b + 512) / 1024);
  if (i === 0) { i++; b = Math.floor((b + 512) / 1024); }
  return String(Math.floor((b + 5) / 100)).padStart(3) + '.' + (Math.floor((b + 5) / 10) % 10) + UNIT[i] + 'B';
}
/**
 * scp / sftp 傳完一個檔案之後留在畫面上的那一行：檔名、100%、大小、平均速率、花了多久。
 * cols：終端機一行幾個字（量不出來就當 80）；stalled：傳到一半卡住（0%、- stalled -）
 */
export function meterLine(name, bytes, rate, secs, cols = 0, stalled = false) {
  const w = Math.max(37, Math.min(cols > 0 ? cols : 80, 200)) - 36;
  const t = Math.max(0, Math.round(secs)), hh = Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60), ss = t % 60;
  const eta = stalled ? '- stalled -' : hh ? `${hh}:${two(mm)}:${two(ss)}` : `  ${two(mm)}:${two(ss)}`;
  return `${name.length > w ? name.slice(0, w) : name.padEnd(w)} ${stalled ? '  0' : '100'}% ${meterSize(stalled ? 0 : bytes)} ${meterRate(stalled ? 0 : rate)}/s ${eta}`;
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** ls -l 的日期：Jan  5 09:12。t 是檔案寫入時的模擬時鐘；負的是關卡開始之前就有的檔案 */
export function fileStamp(state, d, t) {
  const now = deviceTime(state, d), ago = t >= 0 ? (state.clock || 0) - t : (state.clock || 0) + 269100;
  const x = new Date(now.ms - ago * 1000 + now.tz.off * 3600000);
  return `${MON[x.getUTCMonth()]} ${String(x.getUTCDate()).padStart(2)} ${two(x.getUTCHours())}:${two(x.getUTCMinutes())}`;
}
/** ls -lh 的大小：1523、1.5K、664M、1.1G */
export function humanSize(n) {
  if (n < 1024) return String(n);
  let i = 0, v = n;
  do { v /= 1024; i++; } while (v >= 1024 && i < 4);
  return (v < 10 ? (Math.ceil(v * 10) / 10).toFixed(1) : String(Math.ceil(v))) + 'KMGT'[i - 1];
}

// ───────────────────────── scp / sftp（SSH） ─────────────────────────

const SSH_MAX = 120_000_000; // 一條 SSH 連線加解密的速度（位元組 / 秒）：線路再快，scp / sftp 大概也就這樣

/**
 * 連到對方的 SSH：只做三向交握（之後 remoteLogin 驗證密碼，sshXfer 傳檔案，remoteClose 結束）。
 * 回傳 remoteOpen 的結果；kind：'files'（Linux 的主機）、'ios'（Cisco）、'forti'
 */
export const sshOpen = (state, fromId, ip, user, extra) => remoteOpen(state, fromId, 'ssh', ip, user, extra, { files: true });

const flowOf = (c) => ({ cid: c.cid, to: c.to, src: c.src, sport: c.sport, dst: c.ip, dport: c.dport, data: { kind: 'enc' }, echo: { kind: 'out' }, clamp: c.clamp });

/** 登入之後所在的目錄（sftp 的 pwd） */
export const remoteHome = (state, conn) => (conn.files ? `/home/${conn.user}` : `/${fsName(state.devices[conn.to])}`);

/**
 * 這條登入好的連線能不能傳檔案。legacy：舊的 SCP 協定（scp -O）；否則是 SFTP（sftp，以及 OpenSSH 9 之後的 scp）。
 * 回傳 null（可以）或 { err, reason }：
 *   'subsystem'：對方沒有 SFTP 伺服器（subsystem request failed on channel 0）
 *   'disabled'：IOS 沒有 ip scp server enable（Administratively disabled.）；'priv'：IOS 的帳號不是權限等級 15（Privilege denied.）
 *   'nxexec'：NX-OS 沒有 feature scp-server；'fgdenied'：FortiGate 沒有 set admin-scp enable（501-Permission Denied）
 */
export function sshGate(state, conn, legacy) {
  const d = state.devices[conn.to];
  if (conn.files) return null;
  if (d.kind === 'firewall') {
    // FortiOS 沒有 SFTP 伺服器，只有舊的 SCP 協定，而且預設是關的
    if (!legacy) return { err: 'subsystem', reason: `${d.name}（FortiGate）沒有 SFTP 伺服器。OpenSSH 9 之後的 scp 預設走 SFTP 協定，連 FortiGate 要加 -O 改用舊的 SCP 協定（設備那邊還要 config system global 的 set admin-scp enable）` };
    return d.mgmt && d.mgmt.adminScp ? null : { err: 'fgdenied', reason: `${d.name} 沒有開 SCP（出廠是關的）。在它的 CLI：config system global → set admin-scp enable → end（「管理」分頁也有開關）` };
  }
  if (isNexus(d)) {
    const f = d.features || {};
    if (legacy) return f['scp-server'] ? null : { err: 'nxexec', reason: `${d.name} 沒有開 SCP 伺服器：設定模式下 feature scp-server` };
    return f['sftp-server'] ? null : { err: 'subsystem', reason: `${d.name} 沒有開 SFTP 伺服器。OpenSSH 9 之後的 scp 預設走 SFTP 協定：設備上開 feature sftp-server，或是開 feature scp-server 之後用 scp -O（舊的 SCP 協定）` };
  }
  if (!legacy) return { err: 'subsystem', reason: `${d.name}（Cisco IOS）沒有 SFTP 伺服器。OpenSSH 9 之後的 scp 預設走 SFTP 協定，連 IOS 要加 -O 改用舊的 SCP 協定（設備那邊還要 ip scp server enable）` };
  if (!(d.mgmt && d.mgmt.scpServer)) return { err: 'disabled', reason: `${d.name} 沒有開 SCP 伺服器：設定模式下 ip scp server enable` };
  if ((conn.priv ?? 1) < 15) return { err: 'priv', reason: `帳號 ${conn.user || '(line)'} 的權限等級是 ${conn.priv ?? 1}：IOS 的 SCP 要權限等級 15 的帳號（username … privilege 15）` };
  return null;
}

/** 對方那邊的檔案：放檔案的伺服器是 d.files，Cisco 是 flash */
function storeOf(d, conn) {
  if (conn.files) return (d.files ||= {});
  ensureFlash(d);
  return d.flash ? d.flash.files : {};
}
/**
 * 對方那邊的路徑指的是什麼：{ kind: 'file', name }、{ kind: 'dir' }（登入之後的那個目錄）、
 * IOS 的 { kind: 'run' }（running-config）與 { kind: 'start' }（startup-config），
 * FortiGate 的 { kind: 'fgcfg', name }（sys_config / fgt-config：整份設定）、{ kind: 'fgrestore' }（fgt-restore-config）、{ kind: 'fgimage' }（fgt-image），或 null（沒有這個路徑）
 */
function locOf(d, conn, p) {
  let s = String(p ?? '').trim();
  // FortiGate 沒有檔案系統可以逛：SCP 只認得這幾個固定的名字
  if (d.kind === 'firewall') return s === 'sys_config' || s === 'fgt-config' ? { kind: 'fgcfg', name: s } : s === 'fgt-restore-config' ? { kind: 'fgrestore' } : s === 'fgt-image' ? { kind: 'fgimage' } : null;
  if (conn.files) {
    const abs = '/home/' + conn.user;
    if (s === '~' || s === abs) s = '.';
    else if (s.startsWith('~/')) s = s.slice(2);
    else if (s.startsWith(abs + '/')) s = s.slice(abs.length + 1);
    else if (s.startsWith('/')) return null;
    const parts = s.split('/').filter((x) => x && x !== '.');
    return parts.length > 1 || parts[0] === '..' ? null : parts.length ? { kind: 'file', name: parts[0] } : { kind: 'dir' };
  }
  const low = s.toLowerCase();
  if (!isNexus(d) && (low === 'running-config' || low === 'system:running-config')) return { kind: 'run' };
  if (!isNexus(d) && (low === 'startup-config' || low === 'nvram:startup-config')) return { kind: 'start' };
  const fs = fsName(d);
  if (s.startsWith('/' + fs + '/')) s = s.slice(fs.length + 2); else if (s === '/' + fs) s = '';
  const f = s.match(/^(?:(?:boot)?flash:)?\/?([^/:]*)$/i);
  return !f ? null : f[1] && f[1] !== '.' ? { kind: 'file', name: f[1] } : { kind: 'dir' };
}

/** sftp 的 ls：對方那邊有哪些檔案。回傳 { ok, rows: [{ name, size, t, dir }] } 或 { ok: false, err, reason } */
export function sshList(state, conn) {
  const g = sshGate(state, conn, false);
  if (g) return { ok: false, ...g };
  const d = state.devices[conn.to];
  return { ok: true, rows: Object.entries(storeOf(d, conn)).map(([n, f]) => ({ name: n.replace(/\/$/, ''), size: f.size || 0, t: f.t ?? -1, dir: f.kind === 'dir' })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) };
}
/** sftp 的 rm。回傳 { ok, name } 或 { ok: false, err: 'nofile' } */
export function sshRemove(state, conn, path) {
  const d = state.devices[conn.to], loc = locOf(d, conn, path), files = storeOf(d, conn);
  if (!loc || loc.kind !== 'file' || !files[loc.name] || files[loc.name].kind === 'dir') return { ok: false, err: 'nofile', name: loc && loc.name };
  delete files[loc.name];
  return { ok: true, name: loc.name };
}

/** 設備交出來的設定檔：沒有 show running-config 開頭的 Building configuration... 那幾行，從第一個 ! 開始 */
const cfgBody = (lines) => {
  const l = lines.slice();
  while (l.length && (l[0] === '' || /^Building configuration/.test(l[0]) || /^Current configuration/i.test(l[0]))) l.shift();
  return l;
};
/** 「有：a、b、c」—— 檔案很多的時候只列前幾個 */
const someNames = (names, max = 6) => (!names.length ? '上面沒有任何檔案' : `有：${names.slice(0, max).join('、')}${names.length > max ? ` …等 ${names.length} 個` : ''}`);

/** 傳進來的設定檔合併到 running-config：和把每一行貼進設定模式一樣。回傳有幾行套用失敗 */
function mergeRunning(state, d, conn, lines) {
  const sub = iosSession(() => state.devices[d.id], () => state, { user: conn.user || '(line)', line: 'vty0', ip: conn.seen, priv: 15 });
  sub.exec('configure terminal');
  let bad = 0;
  for (const l of lines) {
    const t = l.trim();
    if (!t || t === '!' || t === 'end' || /^Building configuration/.test(t) || /^Current configuration/i.test(t)) continue;
    if (sub.exec(l).out.some((e) => e.startsWith('%'))) bad++;
  }
  logEvent(state, state.devices[d.id], 5, 'SYS-5-CONFIG_I', `Configured from scp by ${conn.user || 'vty0'} on vty0 (${conn.seen})`);
  return bad;
}

/**
 * 在登入好的 SSH 連線上傳一個檔案。
 * o = { dir: 'get' | 'put', path（對方那邊的路徑）, file（put：本機的檔案）, base（put：本機的檔名，對方沒有寫檔名的時候用）, legacy（scp -O） }
 * 回傳 { ok, res（傳檔案的那一趟，給動畫用）, secs, bytes, rate（位元組 / 秒）, file（get 到的檔案）, name（對方那邊的檔名）, where（最慢的一段）, bad（合併設定時失敗的行數）,
 *        fg（傳到 FortiGate 的 fgt-restore-config / fgt-image：傳完之後交給 fgScpDone 檢查、套用、重新開機） }
 * 或 { ok: false, err, reason, res }。err 除了 sshGate 的那幾種，還有：
 *   'nofile'（沒有這個檔案或路徑）、'notfile'（那是目錄）、'nospace'（flash 放不下）、'notcfg'（傳到 running-config / startup-config 的不是設定檔）、
 *   'stall'（連線還在，檔案的內容卻過不去：PMTUD 黑洞、路上的設備把這條連線忘了）
 */
export function sshXfer(state, conn, o) {
  const d = state.devices[conn.to], up = o.dir === 'put';
  const fail = (err, reason, more) => ({ ok: false, err, reason: reason || '', ...(more || {}) });
  const g = sshGate(state, conn, !!o.legacy);
  if (g) return fail(g.err, g.reason);
  const loc = locOf(d, conn, o.path), files = storeOf(d, conn);
  const FG_NAMES = 'FortiGate 的 SCP 只認得幾個固定的名字：sys_config（或 fgt-config）是下載整份設定，fgt-restore-config 是上傳設定檔來還原，fgt-image 是上傳韌體';
  if (!loc) return fail('nofile', d.kind === 'firewall' ? `${d.name} 上沒有 ${o.path}。${FG_NAMES}` : `${d.name} 上沒有 ${o.path} 這個路徑${conn.files ? `（登入之後只有 /home/${conn.user} 這一個目錄）` : ''}`);
  let file, name, commit = null, fg = null;
  if (!up) {
    if (loc.kind === 'dir') return fail('notfile', '那是目錄，不是檔案');
    if (loc.kind === 'fgrestore' || loc.kind === 'fgimage') return fail('nofile', `${o.path} 是上傳用的名字，不能下載。${FG_NAMES}`);
    if (loc.kind === 'fgcfg') { file = configFile(fortiConfig(state, d), state.clock); name = loc.name; }
    else if (loc.kind === 'run') { file = configFile(cfgBody(runningConfig(state, d)), state.clock); name = 'running-config'; }
    else if (loc.kind === 'start') {
      const s = startupConfig(state, d);
      if (!s) return fail('nofile', `${d.name} 還沒有 startup-config（沒有存過檔）`);
      file = configFile(cfgBody(s), state.clock); name = 'startup-config';
    } else {
      file = files[loc.name]; name = loc.name;
      if (!file || file.kind === 'dir') return fail(file ? 'notfile' : 'nofile', `${d.name} 上沒有 ${loc.name} 這個檔案（${someNames(Object.keys(files).filter((n) => files[n].kind !== 'dir'))}）`);
    }
  } else {
    file = o.file;
    if (loc.kind === 'fgcfg') return fail('nofile', `${loc.name} 只能下載。${FG_NAMES}`);
    if (loc.kind === 'fgrestore' || loc.kind === 'fgimage') {
      // 設備收完才看內容：設定檔 / 韌體對不對由 fgScpDone 檢查
      name = loc.kind === 'fgrestore' ? 'fgt-restore-config' : 'fgt-image';
      fg = { kind: loc.kind === 'fgrestore' ? 'restore' : 'image', file: clone(file), base: o.base };
    } else if (loc.kind === 'run' || loc.kind === 'start') {
      name = loc.kind === 'run' ? 'running-config' : 'startup-config';
      if (file.kind !== 'config' || !file.lines) return fail('notcfg', `${o.base} 不是設定檔，不能放進 ${name}`);
      commit = loc.kind === 'start' ? () => startupFromText(state, d, file.lines).length : () => mergeRunning(state, d, conn, file.lines);
    } else {
      name = loc.kind === 'dir' ? o.base : loc.name;
      if (!conn.files) {
        if (!d.flash) return fail('nofile', `${d.name} 沒有 flash 檔案系統`);
        const old = files[name];
        if (file.size - (old ? old.size || 0 : 0) > flashFree(d)) return fail('nospace', `${d.name} 的 ${fsName(d)}: 只剩 ${fmtBytes(flashFree(d))}，這個檔案要 ${fmtBytes(file.size)}。先在設備上用 dir 看看有哪些檔案，把用不到的 delete 掉`);
      }
      commit = () => { files[name] = { ...clone(file), t: (state.clock || 0) + Math.round(secs) }; return 0; }; // 檔案的時間是傳完的那一刻
    }
  }
  // 檔案的內容：一個裝滿的區段要過得去（MTU 的問題到這一步才會出現）
  // （比一個區段小的檔案只有一個小封包：SSH 的封包標頭、填充與 MAC 大約多 68 位元組）
  const b = flowBulk(state, conn.from, { ...flowOf(conn), bytes: (file.size || 0) + 68 }, up);
  if (!b.ok) return fail('stall', b.reason, { res: b, name, bytes: file.size || 0 });
  const bytes = file.size || 0, m = throughput(state, b.hops, b.mss, !up);
  const line = (Math.max(0.05, m.mbps) * 1e6) / 8;
  // 線路的速度、SSH 加解密的速度、設備自己的 flash 讀寫速度，三個裡面最慢的那一個
  const cap = Math.min(line * 0.92, SSH_MAX, conn.files ? Infinity : writeRate(d));
  const secs = Math.max(0.02, bytes / cap);
  onBulk(state, up ? b.hops : b.hops.filter((h) => h.reply).map((h) => ({ ...h, reply: false })), (bytes * 8) / secs / 1e6, secs, m.retr);
  const bad = commit ? commit() : 0;
  return { ok: true, res: b, secs, bytes, rate: Math.round(bytes / secs), file: up ? null : clone(file), name, where: m.where, bad, ...(fg ? { fg } : {}) };
}

/**
 * scp 傳到 FortiGate 的檔案傳完了（傳檔案花的時間已經過了）：設備檢查內容，通過就套用，然後馬上重新開機。
 * fg 是 sshXfer 回傳的 { kind: 'restore' | 'image', file, base }。
 * 回傳 { applied, boot（重新開機大約幾秒）, bad（設定檔裡沒辦法套用的行數）, ver（新的韌體版本）, lines（沒有套用：FortiOS 的檢查結果與說明） }
 */
export function fgScpDone(state, conn, fg) {
  const d = state.devices[conn.to];
  if (!d || d.kind !== 'firewall' || !fg) return { applied: false, lines: [] };
  if (fg.kind === 'restore') {
    if (fg.file.kind !== 'config' || !fg.file.lines) return { applied: false, lines: ['File check failed.', `（${fg.base} 不是設定檔：${d.name} 收下來之後沒有套用，也不會重新開機）`] };
    const bad = fortiFromText(state, d, fg.file.lines);
    markReboot(state, d.id);
    return { applied: true, bad, boot: bootTime(d) };
  }
  const chk = fortiImageCheck(d, fg.file, fg.base);
  if (!chk.ok) return { applied: false, lines: chk.lines };
  d.fwNext = { image: fg.file.img, ver: chk.img.ver };
  markReboot(state, d.id);
  return { applied: true, ver: chk.img.ver, boot: bootTime(d) };
}

// ───────────────────────── tftp（tftp-hpa） ─────────────────────────

export const TFTP_REXMT = 5, TFTP_TIMEOUT = 25;
/**
 * tftp-hpa 等不到回應的時候：每 rexmt 秒重送一次要求，累計的時間到了 timeout 秒就放棄（Transfer timed out.）。
 * 預設 5 與 25：第 5、10、15、20 秒重送，第 25 秒放棄。回傳 { at: [重送的秒數], giveUp }
 */
export function tftpSchedule(rexmt = TFTP_REXMT, timeout = TFTP_TIMEOUT) {
  const r = Math.max(1, +rexmt || TFTP_REXMT), at = [];
  let t = r;
  for (; t < timeout; t += r) at.push(t);
  return { at, giveUp: t };
}
/**
 * tftp 的 get / put。o = { server（IP 數值）, dir: 'get' | 'put', name（伺服器那邊的檔名）, file（put：本機的檔案）, mode（'netascii'（tftp-hpa 的預設）| 'octet'：只影響擷取裡看到的要求）, sport（重送的要求用同一個來源埠） }
 * 回傳 files.js transfer 的結果，加上 sport 與 err：
 *   'nofile'：伺服器回了錯誤（Error code 1: File not found）；'sendto'：自己就沒有路由可以送（sendto: Network is unreachable）；
 *   'timeout'：什麼都沒收到（tftp 不管 ICMP 的錯誤訊息，一律等到逾時），或傳到一半掉太多封包（mid）
 */
export function hostTftp(state, devId, o) {
  const r = transfer(state, devId, { proto: 'tftp', server: o.server, file: o.name, dir: o.dir, mode: o.mode || 'netascii', bytes: o.file ? o.file.size || 0 : 0, put: o.file ? clone(o.file) : undefined, spec: o.sport ? { sport: o.sport } : null });
  const res = r.res || {}, sport = res.sport;
  if (r.ok) return { ...r, sport };
  if (r.err === 'No such file or directory') return { ...r, err: 'nofile', sport };
  if (!res.ok && res.failDev === devId && res.phase === 'request' && res.failCode === 'N') return { ...r, err: 'sendto', sport };
  return { ...r, err: 'timeout', sport, ...(res.ok ? { mid: true } : {}) };
}
/** 送出去的要求什麼都沒收到：tftp 停在那裡重送（伺服器有回、傳到一半才斷的不算） */
export const tftpHangs = (r) => !!r && !r.ok && r.err === 'timeout' && !r.mid;
