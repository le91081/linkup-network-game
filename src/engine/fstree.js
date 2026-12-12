// 目錄樹的小工具：主機的家目錄（engine/hostxfer.js 的 d.home / d.homeDirs）和檔案伺服器上的檔案（d.files / d.fileDirs）共用。
// 檔案放在一個平的表裡，鍵是相對於根的路徑（'r1.cfg'、'backup/2026/r1.cfg'）；目錄另外記在一個陣列裡（空的目錄才留得住）。

const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** 從 base（相對於根的目錄，'' 是根）走 p（可以有 .、..、多餘的斜線）→ 相對於根的路徑（一段一段的陣列）；走到根的上面回傳 null */
export function walkPath(base, p) {
  const parts = base ? String(base).split('/').filter(Boolean) : [];
  for (const x of String(p ?? '').split('/')) {
    if (!x || x === '.') continue;
    if (x === '..') { if (!parts.length) return null; parts.pop(); continue; }
    parts.push(x);
  }
  return parts;
}
export const parentOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
export const baseOf = (path) => path.slice(path.lastIndexOf('/') + 1);
export const joinPath = (dir, name) => (dir ? (name ? dir + '/' + name : dir) : name);

/** 目錄 dir 直接底下的東西：{ dirs: [名稱], files: [名稱] }，照名稱排。dirs 是所有目錄的集合（Set 或陣列） */
export function childrenOf(files, dirs, dir) {
  const pre = dir ? dir + '/' : '', under = (k) => k.startsWith(pre) && k.length > pre.length && !k.slice(pre.length).includes('/');
  return { dirs: [...dirs].filter(under).map((k) => k.slice(pre.length)).sort(order), files: Object.keys(files).filter(under).map((k) => k.slice(pre.length)).sort(order) };
}
/** 目錄 dir 底下所有的東西（一層一層往下）：{ dirs: [相對於 dir 的路徑], files: [相對於 dir 的路徑] }，照路徑排（上層的目錄排在它裡面的東西前面） */
export function treeOf(files, dirs, dir) {
  const pre = dir ? dir + '/' : '', inside = (k) => k.startsWith(pre) && k.length > pre.length;
  return { dirs: [...dirs].filter(inside).map((k) => k.slice(pre.length)).sort(order), files: Object.keys(files).filter(inside).map((k) => k.slice(pre.length)).sort(order) };
}
/** 目錄裡有沒有東西 */
export const isEmptyDir = (files, dirs, dir) => { const t = childrenOf(files, dirs, dir); return !t.dirs.length && !t.files.length; };
/**
 * 目錄的修改時間：建立的時間，和直接放在裡面的檔案、子目錄裡最新的那一個，取比較晚的（本來就有的目錄、裡面沒有東西：-1）。
 * made 是 { 目錄: 建立的時間 }；dir 是 '' 的話是根（家目錄、登入之後的目錄）
 */
export const dirStamp = (files, made, dir) => {
  const pre = dir ? dir + '/' : '', direct = (k) => k.startsWith(pre) && k.length > pre.length && !k.slice(pre.length).includes('/'), m = made || {};
  // 都沒有就是 -1（關卡開始之前）；時間比 -1 還早的（公開的 FTP 伺服器上確切的時間）照實比
  const all = [...(dir && m[dir] != null ? [m[dir]] : []), ...Object.keys(files).filter(direct).map((k) => files[k].t ?? -1), ...Object.keys(m).filter(direct).map((k) => m[k])];
  return all.length ? Math.max(...all) : -1;
};
/**
 * 換名字 / 搬到別的目錄（rename(2)：sftp 的 rename、FTP 的 RNFR / RNTO）。files 是平的檔案表，made 是 { 目錄: 建立的時間 }，兩個都直接改。
 * from / to 是相對於根的路徑；目錄搬走的話裡面的東西跟著走。檔案可以蓋掉同名的檔案（POSIX 的 rename），不能蓋掉目錄。
 * 回傳 { ok, dir } 或 { ok: false, err: 'nofile'（沒有這個東西）| 'noparent'（目的的上一層不存在）| 'exists'（目的是目錄，或目錄要蓋掉檔案）| 'invalid'（搬到自己裡面） }
 */
export function movePath(files, made, from, to) {
  const isDir = Object.prototype.hasOwnProperty.call(made, from);
  if (!from || (!isDir && !files[from])) return { ok: false, err: 'nofile' };
  const parent = parentOf(to);
  if (parent && !Object.prototype.hasOwnProperty.call(made, parent)) return { ok: false, err: 'noparent' };
  if (from === to) return { ok: true, dir: isDir };
  if (!to || Object.prototype.hasOwnProperty.call(made, to)) return { ok: false, err: 'exists' };
  if (!isDir) { files[to] = files[from]; delete files[from]; return { ok: true, dir: false }; }
  const pre = from + '/';
  if (to.startsWith(pre)) return { ok: false, err: 'invalid' };
  if (files[to]) return { ok: false, err: 'exists' };
  for (const k of Object.keys(files)) if (k.startsWith(pre)) { files[to + '/' + k.slice(pre.length)] = files[k]; delete files[k]; }
  for (const k of Object.keys(made)) if (k === from || k.startsWith(pre)) { const t = made[k]; delete made[k]; made[k === from ? to : to + '/' + k.slice(pre.length)] = t; }
  return { ok: true, dir: true };
}

/**
 * 伺服器上一個檔案的權限（ls -l 的第一欄）：寫進去的那個服務決定 —— vsftpd 收的是 600（local_umask 的預設 077），
 * sshd（scp / sftp）與 tftpd 收的是 644，關卡開始之前就有的檔案也是 644。寫入的時候記在 f.mode
 */
export const MODE_FTP = '-rw-------', MODE_FILE = '-rw-r--r--';
export const fileMode = (f) => (f && f.mode) || MODE_FILE;

/** 這個字裡有沒有 shell 的萬用字元（*、?、[…]） */
export const hasGlob = (s) => /[*?[]/.test(String(s ?? ''));
/**
 * 萬用字元 → 比對整個名稱的函式：* 是任意幾個字、? 是一個字、[abc] / [a-z] / [!abc] 是其中（之外）的一個字。
 * 和 shell 一樣，. 開頭的名稱要樣式自己也是 . 開頭才比得到。
 */
export function globMatcher(pat) {
  let re = '';
  const s = String(pat);
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if (ch === '*') re += '.*';
    else if (ch === '?') re += '.';
    else if (ch === '[') {
      const end = s.indexOf(']', k + 2);
      if (end < 0) { re += '\\['; continue; }
      let body = s.slice(k + 1, end);
      const neg = body[0] === '!' || body[0] === '^';
      if (neg) body = body.slice(1);
      re += '[' + (neg ? '^' : '') + body.replace(/[\\\]^]/g, '\\$&') + ']';
      k = end;
    } else re += /[.+^${}()|\\\]]/.test(ch) ? '\\' + ch : ch;
  }
  const rx = new RegExp('^' + re + '$');
  return (name) => (name.startsWith('.') && !s.startsWith('.') ? false : rx.test(name));
}
/**
 * 目錄 dir 裡名稱符合樣式的東西（只比對最後一段，不會跨目錄）：回傳 [{ name, path（相對於根）, dir（是不是目錄） }]，照名稱排
 */
export function globIn(files, dirs, dir, pat) {
  const hit = globMatcher(pat), kids = childrenOf(files, dirs, dir);
  return [...kids.dirs.filter(hit).map((n) => ({ name: n, path: joinPath(dir, n), dir: true })), ...kids.files.filter(hit).map((n) => ({ name: n, path: joinPath(dir, n), dir: false }))].sort((a, b) => order(a.name, b.name));
}
