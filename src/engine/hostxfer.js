// 主機（Linux）的檔案傳輸用戶端：scp、sftp（走 SSH，TCP 22）與 tftp（UDP 69），以及家目錄裡的檔案。
//
// 主機：d.home = { 路徑: { size, md5, kind, lines?, img?, t } } —— 路徑相對於家目錄（r1.cfg、Downloads/r1.cfg）；/tmp 底下的用絕對路徑當鍵（/tmp/out.txt）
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
import { walkPath, parentOf, baseOf, joinPath, childrenOf, treeOf, isEmptyDir, globIn, globMatcher, hasGlob, dirStamp, movePath, fileMode, MODE_FILE } from './fstree.js';

const clone = (x) => JSON.parse(JSON.stringify(x));
const two = (n) => String(n).padStart(2, '0');

// ───────────────────────── 家目錄 ─────────────────────────

export const HOME_DIRS = ['Desktop', 'Documents', 'Downloads'];
/** 藏起來的目錄（ls 要加 -a 才看得到）：~/.ssh 放 SSH 的金鑰和 known_hosts（engine/sshkeys.js） */
export const HIDDEN_DIRS = ['.ssh'];
/** /tmp：大家都能寫的暫存目錄（drwxrwxrwt root root）。裡面的東西用絕對路徑當鍵（/tmp/a.txt、/tmp/run/log），和家目錄的鍵（相對路徑）分得開 */
export const TMP = '/tmp';
export const isTmp = (key) => key === TMP || String(key).startsWith(TMP + '/');
const FIXED_DIRS = new Set([...HOME_DIRS, ...HIDDEN_DIRS, TMP]);
/** 本來就有的目錄（刪不掉、搬不走） */
export const isFixedDir = (path) => FIXED_DIRS.has(path);
/** 家目錄裡所有的目錄（相對於家目錄的路徑）：本來就有的那幾個，加上 mkdir、scp -r 做出來的（d.homeDirs = { 路徑: 建立的時間 }） */
export const homeDirSet = (d) => new Set([...FIXED_DIRS, ...Object.keys((d && d.homeDirs) || {})]);
/** 每台電腦的家目錄裡本來就有的檔案：IT 放的公司根憑證（刪不掉、蓋不掉） */
const BUILTIN = { 'corp-root-ca.crt': { size: 1338, md5: md5Of('corp-root-ca.crt'), kind: 'cert', t: -1 } };
export const isBuiltin = (key) => Object.prototype.hasOwnProperty.call(BUILTIN, key);
/** 家目錄裡所有的檔案：{ 路徑: 檔案 } */
export const homeFiles = (d) => ({ ...BUILTIN, ...(d.home || {}) });

/**
 * 使用者打的本機路徑指的是家目錄裡的什麼。o = { cwd（現在所在的目錄，相對於家目錄；'' 是家目錄）, dirs（homeDirSet(d)：有哪些目錄） }；
 * 沒有給 o 就是從家目錄算、只有本來就有的那幾個目錄。. 與 .. 會算掉；走到家目錄的上面、/etc 之類別的地方都算家目錄以外。
 * /tmp 和它底下的也可以（鍵是絕對路徑：/tmp、/tmp/a.txt；cwd 也可以是 /tmp 底下的目錄），從 /tmp 走到 / 或別的地方算家目錄以外。
 * 回傳 { ok, dir（所在的目錄，'' 是家目錄）, name（'' 代表指的是目錄本身）, key（d.home 的鍵；目錄是 ''） }
 * 或 { ok: false, why: 'outside'（家目錄以外）| 'nodir'（上層沒有這個目錄） }
 */
export function homePath(user, p, o) {
  const dirs = (o && o.dirs) || FIXED_DIRS;
  let s = String(p ?? '').trim(), base = (o && o.cwd) || '';
  const abs = '/home/' + user, slash = s.length > 1 && s.endsWith('/');
  if (s === '~' || s === abs || s === abs + '/') { s = ''; base = ''; }
  else if (s.startsWith('~/')) { s = s.slice(2); base = ''; }
  else if (s.startsWith(abs + '/')) { s = s.slice(abs.length + 1); base = ''; }
  else if (s === TMP || s.startsWith(TMP + '/')) base = '/';
  else if (s.startsWith('/')) return { ok: false, why: 'outside' };
  const full = walkKey(base, s);
  if (full == null) return { ok: false, why: 'outside' };
  const parts = full ? [full] : [];
  if (!parts.length || dirs.has(full)) return { ok: true, dir: full, name: '', key: '' };
  const parent = parentOf(full);
  if ((parent && !dirs.has(parent)) || slash) return { ok: false, why: 'nodir' };
  return { ok: true, dir: parent, name: baseOf(full), key: full };
}
/**
 * 從 base（家目錄裡的目錄：相對路徑，或 /tmp 底下的絕對路徑；'/' 是從根開始）走 p → 鍵（家目錄本身是 ''）；
 * 走到家目錄的上面、從 /tmp 走到 /tmp 以外回傳 null
 */
export function walkKey(base, p) {
  const b = String(base ?? ''), parts = walkPath(b === '/' ? '' : b, p);
  if (!parts) return null;
  if (!b.startsWith('/')) return parts.join('/');
  return parts[0] === TMP.slice(1) ? '/' + parts.join('/') : null;
}
/** 把一個檔案放進家目錄（蓋掉同名的） */
/** 放進家目錄。t：檔案的時間（預設是現在；tnftp 的 preserve 照伺服器上的時間） */
export function homePut(state, d, key, file, t) {
  // 蓋掉已經有的檔案是同一個 inode：建立的時間（bt）、存取時間（at）不變；新的檔案這些時間都是現在。ct 是狀態改變的時間
  const now = state.clock || 0, old = (d.home ||= {})[key];
  d.home[key] = { ...clone(file), t: t ?? now, at: old ? old.at ?? old.t : now, ct: now, bt: old ? old.bt ?? old.t : now };
}
/**
 * mkdir <相對於家目錄的路徑>。parents 是 -p：上層沒有的一起做，已經有了也不算錯。
 * 回傳 { ok, made: [新做出來的目錄] } 或 { ok: false, err: 'exists'（已經有了，at 是檔案的話 file: true）| 'noparent'（上層不存在）| 'notdir'（上層是檔案）, at }
 */
export function homeMkdir(state, d, path, parents = false) {
  const dirs = homeDirSet(d), files = homeFiles(d), parts = String(path).split('/').filter(Boolean), made = [];
  if (String(path).startsWith('/') && parts.length) parts[0] = '/' + parts[0]; // /tmp 底下：鍵是絕對路徑
  if (!parts.length) return { ok: false, err: 'exists', at: '' };
  for (let k = 1; k <= parts.length; k++) {
    const cur = parts.slice(0, k).join('/'), last = k === parts.length;
    if (files[cur]) return { ok: false, err: last ? 'exists' : 'notdir', at: cur, file: true };
    if (dirs.has(cur)) { if (last && !parents) return { ok: false, err: 'exists', at: cur }; continue; }
    if (!last && !parents) return { ok: false, err: 'noparent', at: cur };
    (d.homeDirs ||= {})[cur] = state.clock || 0;
    dirs.add(cur);
    made.push(cur);
  }
  return { ok: true, made };
}
/** 把一個目錄連同裡面的東西刪掉（rm -r、rmdir）：本來就有的那幾個目錄只清空、目錄本身留著。回傳刪了幾個檔案 */
export function homeRmTree(d, path) {
  const pre = path + '/';
  let n = 0;
  for (const k of Object.keys(d.home || {})) if (k.startsWith(pre)) { delete d.home[k]; n++; }
  for (const k of Object.keys(d.homeDirs || {})) if (k === path || k.startsWith(pre)) delete d.homeDirs[k];
  if (d.homeDirs && !Object.keys(d.homeDirs).length) delete d.homeDirs;
  return n;
}
/** 目錄的修改時間（engine/fstree.js；ui 那邊從這裡拿） */
export { dirStamp };
/** 家目錄的某個目錄裡有什麼：{ dirs: [名稱], files: [名稱] }（只看這一層）；homeTree 是底下每一層 */
export const homeKids = (d, dir, files) => childrenOf(files || homeFiles(d), homeDirSet(d), dir);
/** 家目錄本身（dir 是 ''）底下的不包括 /tmp 的東西（它們的鍵也在同一張表裡） */
export const homeTree = (d, dir, files) => { const t = treeOf(files || homeFiles(d), homeDirSet(d), dir); return dir ? t : { dirs: t.dirs.filter((k) => !isTmp(k)), files: t.files.filter((k) => !isTmp(k)) }; };
/** 路徑的最後一段有萬用字元（*.cfg、Downloads/r?.cfg）：dir 裡符合的東西，[{ name, path, dir }] */
export const homeGlob = (d, dir, pat, files) => globIn(files || homeFiles(d), homeDirSet(d), dir, pat);

// ───────────────────────── 畫面上的格式 ─────────────────────────

export { meterLine } from './meter.js';
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** ls -l 的日期：Jan  5 09:12。t 是檔案寫入時的模擬時鐘；負的是關卡開始之前就有的檔案 */
/** 檔案最後修改的時間（這台電腦的時鐘，毫秒）：-1 是關卡開始之前（三天前）；比 -1 更小的是確切的時間（公開的 FTP 伺服器上抓回來、保留了修改時間的檔案） */
export function fileMs(state, d, t) {
  const ago = t >= 0 || t < -1 ? (state.clock || 0) - t : (state.clock || 0) + 269100;
  return { ms: deviceTime(state, d).ms - ago * 1000, ago };
}
export function fileStamp(state, d, t) {
  const now = deviceTime(state, d), { ms, ago } = fileMs(state, d, t);
  const x = new Date(ms + now.tz.off * 3600000);
  // GNU ls：半年以前（或在未來）的寫年份，不寫時刻
  if (ago > 15778476 || ago < 0) return `${MON[x.getUTCMonth()]} ${String(x.getUTCDate()).padStart(2)}  ${x.getUTCFullYear()}`;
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

const flowOf = (c) => ({ cid: c.cid, to: c.to, src: c.src, sport: c.sport, dst: c.ip, dport: c.dport, data: { kind: 'enc' }, echo: { kind: 'out' }, clamp: c.clamp, ...(c.mss6 ? { mss6: c.mss6 } : {}) });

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
function locOf(d, conn, p, cwd = '') {
  let s = String(p ?? '').trim();
  // FortiGate 沒有檔案系統可以逛：SCP 只認得這幾個固定的名字
  if (d.kind === 'firewall') return s === 'sys_config' || s === 'fgt-config' ? { kind: 'fgcfg', name: s } : s === 'fgt-restore-config' ? { kind: 'fgrestore' } : s === 'fgt-image' ? { kind: 'fgimage' } : null;
  if (conn.files) {
    // 放檔案的伺服器：登入之後在 /home/<帳號>，底下可以有子目錄（d.fileDirs）。name / path 都是相對於那個目錄的路徑
    const abs = '/home/' + conn.user, slash = s.length > 1 && s.endsWith('/');
    let base = cwd || '';
    if (s === '~' || s === abs || s === abs + '/') { s = ''; base = ''; }
    else if (s.startsWith('~/')) { s = s.slice(2); base = ''; }
    else if (s.startsWith(abs + '/')) { s = s.slice(abs.length + 1); base = ''; }
    else if (s.startsWith('/')) return null;
    const parts = walkPath(base, s);
    if (!parts) return null;
    const full = parts.join('/'), dirs = fileDirSet(d);
    if (!parts.length || dirs.has(full)) return { kind: 'dir', path: full };
    const parent = parentOf(full);
    return (parent && !dirs.has(parent)) || slash ? null : { kind: 'file', name: full };
  }
  const low = s.toLowerCase();
  if (!isNexus(d) && (low === 'running-config' || low === 'system:running-config')) return { kind: 'run' };
  if (!isNexus(d) && (low === 'startup-config' || low === 'nvram:startup-config')) return { kind: 'start' };
  const fs = fsName(d);
  if (s.startsWith('/' + fs + '/')) s = s.slice(fs.length + 2); else if (s === '/' + fs) s = '';
  const f = s.match(/^(?:(?:boot)?flash:)?\/?([^/:]*)$/i);
  return !f ? null : f[1] && f[1] !== '.' ? { kind: 'file', name: f[1] } : { kind: 'dir', path: '' };
}
/** 放檔案的伺服器上有哪些目錄（相對於登入之後的那個目錄；d.fileDirs = { 路徑: 建立的時間 }） */
export const fileDirSet = (d) => new Set(Object.keys((d && d.fileDirs) || {}));
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * sftp 的 ls：對方那邊的一個目錄（path 沒寫就是現在所在的目錄 cwd）裡有什麼，或是 path 指到的那一個檔案。
 * 回傳 { ok, rows: [{ name, size, t, dir }], one（path 指的是一個檔案） } 或 { ok: false, err: 'nofile' | sshGate 的那幾種, reason }
 */
export function sshList(state, conn, path = '', cwd = '') {
  const g = sshGate(state, conn, false);
  if (g) return { ok: false, ...g };
  const d = state.devices[conn.to], files = storeOf(d, conn), loc = locOf(d, conn, path || '.', cwd);
  if (!loc || (loc.kind !== 'dir' && loc.kind !== 'file')) return { ok: false, err: 'nofile' };
  if (!conn.files) {
    const rows = Object.entries(files).map(([n, f]) => ({ name: n.replace(/\/$/, ''), size: f.size || 0, t: f.t ?? -1, dir: f.kind === 'dir' })).sort(byName);
    if (loc.kind === 'dir') return { ok: true, rows };
    const one = rows.filter((y) => y.name === loc.name);
    return one.length ? { ok: true, rows: one, one: true } : { ok: false, err: 'nofile' };
  }
  if (loc.kind === 'file') { const f = files[loc.name]; return f ? { ok: true, one: true, rows: [{ name: path, size: f.size || 0, t: f.t ?? -1, dir: false, mode: fileMode(f) }] } : { ok: false, err: 'nofile' }; }
  // 目錄的連結數：2 加上裡面的子目錄數
  const dirs = fileDirSet(d), kids = childrenOf(files, dirs, loc.path), at = (n) => joinPath(loc.path, n);
  return { ok: true, path: loc.path, rows: [...kids.dirs.map((n) => ({ name: n, size: 4096, t: dirStamp(files, d.fileDirs, at(n)), dir: true, links: 2 + childrenOf(files, dirs, at(n)).dirs.length })), ...kids.files.map((n) => ({ name: n, size: files[at(n)].size || 0, t: files[at(n)].t ?? -1, dir: false, mode: fileMode(files[at(n)]) }))].sort(byName) };
}
/** 對方那邊的路徑是什麼：{ kind: 'dir' | 'file' | 'none'（沒有這個東西，但是可以建立在這裡）| 'bad'（上層的目錄不存在）| 'special'（設備上固定的名字）, path（相對於登入目錄） } */
export function sshStat(state, conn, path, cwd = '') {
  const d = state.devices[conn.to], loc = locOf(d, conn, path, cwd), files = storeOf(d, conn);
  if (!loc) return { kind: 'bad' };
  if (loc.kind === 'dir') return { kind: 'dir', path: loc.path || '' };
  if (loc.kind !== 'file') return { kind: 'special' };
  const f = files[loc.name];
  return { kind: !f ? 'none' : f.kind === 'dir' ? 'dir' : 'file', path: loc.name };
}
/** sftp 的 rm。回傳 { ok, name } 或 { ok: false, err: 'nofile' | 'isdir' } */
export function sshRemove(state, conn, path, cwd = '') {
  const d = state.devices[conn.to], loc = locOf(d, conn, path, cwd), files = storeOf(d, conn);
  if (loc && loc.kind === 'dir') return { ok: false, err: 'isdir' };
  if (!loc || loc.kind !== 'file' || !files[loc.name] || files[loc.name].kind === 'dir') return { ok: false, err: 'nofile', name: loc && loc.name };
  delete files[loc.name];
  return { ok: true, name: loc.name };
}
/** sftp 的 mkdir（scp -r 上傳目錄的時候也用）。回傳 { ok, path } 或 { ok: false, err: 'exists' | 'noparent' | 'denied'（網路設備：不給建目錄） } */
export function sshMkdir(state, conn, path, cwd = '') {
  const d = state.devices[conn.to];
  if (!conn.files) return { ok: false, err: 'denied' };
  const loc = locOf(d, conn, path, cwd);
  if (!loc) return { ok: false, err: 'noparent' };
  if (loc.kind === 'dir' || (d.files || {})[loc.name]) return { ok: false, err: 'exists', path: loc.kind === 'dir' ? loc.path : loc.name };
  (d.fileDirs ||= {})[loc.name] = state.clock || 0;
  return { ok: true, path: loc.name };
}
/** sftp 的 rmdir：只能刪空的目錄。回傳 { ok, path } 或 { ok: false, err: 'nofile' | 'notdir' | 'notempty' | 'denied' } */
export function sshRmdir(state, conn, path, cwd = '') {
  const d = state.devices[conn.to];
  if (!conn.files) return { ok: false, err: 'denied' };
  const loc = locOf(d, conn, path, cwd), files = d.files || {};
  if (!loc || (loc.kind === 'file' && !files[loc.name])) return { ok: false, err: 'nofile' };
  if (loc.kind !== 'dir') return { ok: false, err: 'notdir' };
  if (!loc.path) return { ok: false, err: 'denied' };
  if (!isEmptyDir(files, fileDirSet(d), loc.path)) return { ok: false, err: 'notempty' };
  delete d.fileDirs[loc.path];
  if (!Object.keys(d.fileDirs).length) delete d.fileDirs;
  return { ok: true, path: loc.path };
}
/**
 * sftp 的 rename：檔案或目錄換名字 / 搬到別的目錄（目錄裡的東西跟著走）。目的已經有同名的檔案會蓋掉（OpenSSH 用的是 posix-rename）。
 * 回傳 { ok, from, to } 或 { ok: false, err: 'nofile' | 'noparent' | 'exists'（目的是目錄）| 'invalid'（搬到自己裡面）| 'denied' }
 */
export function sshRename(state, conn, from, to, cwd = '') {
  const d = state.devices[conn.to];
  if (!conn.files) return { ok: false, err: 'denied' };
  const a = locOf(d, conn, from, cwd), b = locOf(d, conn, to, cwd), files = (d.files ||= {});
  if (!a || (a.kind === 'file' && !files[a.name]) || (a.kind === 'dir' && !a.path)) return { ok: false, err: 'nofile' };
  if (!b) return { ok: false, err: 'noparent' };
  if (b.kind === 'dir') return { ok: false, err: 'exists' };
  const src = a.kind === 'dir' ? a.path : a.name, made = (d.fileDirs ||= {}), r = movePath(files, made, src, b.name);
  if (!Object.keys(made).length) delete d.fileDirs;
  return r.ok ? { ok: true, from: src, to: b.name, ...(r.dir ? { dir: true } : {}) } : r;
}
/**
 * 對方那邊一個目錄底下所有的東西（scp -r、sftp 的 get -r 下載整個目錄用）。
 * 回傳 { ok, root（相對於登入目錄）, name（目錄的名稱）, dirs: [相對於 root 的路徑], files: [{ rel, size }] } 或 { ok: false }（不是目錄，或對方是網路設備）
 */
export function sshTree(state, conn, path, cwd = '') {
  const d = state.devices[conn.to], loc = locOf(d, conn, path, cwd);
  if (!conn.files || !loc || loc.kind !== 'dir') return { ok: false };
  const files = d.files || {}, t = treeOf(files, fileDirSet(d), loc.path);
  return { ok: true, root: loc.path, name: baseOf(loc.path), dirs: t.dirs, files: t.files.map((rel) => ({ rel, size: files[joinPath(loc.path, rel)].size || 0 })) };
}
/**
 * 遠端路徑的最後一段有萬用字元（*.cfg、backup/r?.cfg）：對方那邊符合的東西。
 * 回傳 [{ shown（照使用者的寫法：前面的目錄 + 名稱）, path（相對於登入目錄）, dir }]，沒有符合的是空的；路徑裡沒有萬用字元回傳 null
 */
export function sshGlob(state, conn, pat, cwd = '') {
  const s = String(pat ?? '');
  if (!hasGlob(s)) return null;
  const d = state.devices[conn.to], cut = s.lastIndexOf('/'), head = cut >= 0 ? s.slice(0, cut + 1) : '', tail = s.slice(cut + 1);
  if (hasGlob(head)) return [];
  const loc = locOf(d, conn, head || '.', cwd);
  if (!loc || loc.kind !== 'dir') return [];
  if (!conn.files) {
    const fs = tail.match(/^((?:boot)?flash:\/?)(.*)$/i), pre = fs ? fs[1] : '', hit = globMatcher(fs ? fs[2] : tail);
    return Object.entries(storeOf(d, conn)).filter(([n, f]) => f.kind !== 'dir' && hit(n)).map(([n]) => ({ shown: head + pre + n, path: n, name: n, dir: false })).sort(byName);
  }
  return globIn(d.files || {}, fileDirSet(d), loc.path, tail).map((x) => ({ shown: head + x.name, path: x.path, name: x.name, dir: x.dir }));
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
 * o.cwd：對方那邊現在所在的目錄（sftp 的 cd；相對於登入之後的那個目錄）。
 * 回傳 { ok, res（傳檔案的那一趟，給動畫用）, secs, bytes, rate（位元組 / 秒）, file（get 到的檔案）, name（對方那邊的檔名，不含目錄）, rpath（對方那邊的路徑，相對於登入之後的目錄）, where（最慢的一段）, bad（合併設定時失敗的行數）,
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
  const loc = locOf(d, conn, o.path, o.cwd || ''), files = storeOf(d, conn);
  const FG_NAMES = 'FortiGate 的 SCP 只認得幾個固定的名字：sys_config（或 fgt-config）是下載整份設定，fgt-restore-config 是上傳設定檔來還原，fgt-image 是上傳韌體';
  if (!loc) return fail('nofile', d.kind === 'firewall' ? `${d.name} 上沒有 ${o.path}。${FG_NAMES}` : `${d.name} 上沒有 ${o.path} 這個路徑${conn.files ? `（上層的目錄不存在，或是在 /home/${conn.user} 以外）` : ''}`);
  let file, name, rpath = '', commit = null, fg = null;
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
      file = files[loc.name]; name = baseOf(loc.name); rpath = loc.name;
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
      // 目的是目錄：放進去，檔名照本機的；不然就是指定的那個檔名
      rpath = loc.kind === 'dir' ? joinPath(loc.path || '', o.base) : loc.name;
      name = baseOf(rpath);
      if (conn.files && fileDirSet(d).has(rpath)) return fail('isdir', `${d.name} 上的 ${rpath} 是目錄，不能用一個檔案蓋掉它`);
      if (!conn.files) {
        if (!d.flash) return fail('nofile', `${d.name} 沒有 flash 檔案系統`);
        const old = files[rpath];
        if (file.size - (old ? old.size || 0 : 0) > flashFree(d)) return fail('nospace', `${d.name} 的 ${fsName(d)}: 只剩 ${fmtBytes(flashFree(d))}，這個檔案要 ${fmtBytes(file.size)}。先在設備上用 dir 看看有哪些檔案，把用不到的 delete 掉`);
      }
      const key = rpath;
      // 檔案的時間是傳完的那一刻；sshd 收的檔案是 644（scp 沒有 -p：本機的 664 套上伺服器的 umask 022）
      commit = () => { files[key] = { ...clone(file), t: (state.clock || 0) + Math.round(secs), ...(conn.files ? { mode: MODE_FILE } : {}) }; return 0; };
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
  return { ok: true, res: b, secs, bytes, rate: Math.round(bytes / secs), file: up ? null : clone(file), name, rpath: rpath || name, where: m.where, bad, ...(fg ? { fg } : {}) };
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
 *   'timeout'：什麼都沒收到（tftp 不管 ICMP 的錯誤訊息，一律等到逾時），或傳到一半才斷（mid）：掉太多封包，或送往伺服器那個新的埠的封包被擋
 */
export function hostTftp(state, devId, o) {
  const r = transfer(state, devId, { proto: 'tftp', server: o.server, file: o.name, dir: o.dir, mode: o.mode || 'netascii', bytes: o.file ? o.file.size || 0 : 0, put: o.file ? clone(o.file) : undefined, spec: o.sport ? { sport: o.sport } : null });
  const res = r.res || {}, sport = res.sport;
  if (r.ok) return { ...r, sport };
  if (r.err === 'No such file or directory') return { ...r, err: 'nofile', sport };
  if (!res.ok && res.failDev === devId && res.phase === 'request' && res.failCode === 'N') return { ...r, err: 'sendto', sport };
  return { ...r, err: 'timeout', sport, ...(res.ok || r.mid ? { mid: true } : {}) };
}
/** 送出去的要求什麼都沒收到：tftp 停在那裡重送（伺服器有回、傳到一半才斷的不算） */
export const tftpHangs = (r) => !!r && !r.ok && r.err === 'timeout' && !r.mid;
