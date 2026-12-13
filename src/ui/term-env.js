/**
 * bash 的變數與環境變數（bash 5.2）：
 *   X=1（shell 變數，只有這個 shell 看得到）、X+=2、export X=1 / export X / export -n X、export（-p）、unset X、env、printenv [名稱]；
 *   指令前面的 X=1 cmd（只給那一個指令；參數的 $X 還是舊的值，bash 先展開才設定）、env X=1 cmd。
 * 每台電腦一個 shell（app.shEnv[dev.id]）。重新整理頁面就像重新登入，設定過的都不見了（和真的一樣：要留著要寫進 ~/.bashrc）
 */
import { shellWords } from './term-pipe.js';

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const isName = (s) => NAME.test(String(s ?? ''));
export const UBUNTU_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/games:/usr/local/games:/snap/bin';

/**
 * 這台電腦的 shell：{ vars: { 名稱: 值 }, exp: Set（export 了的名稱；可以還沒有值） }。
 * 第一次用的時候放進登入就有的環境變數（Ubuntu 24.04 用 SSH 登入的樣子，精簡過）與 bash 自己的 HOSTNAME（沒有 export）
 */
export function shellOf(app, dev, o = {}) {
  const all = (app.shEnv ||= {});
  if (!all[dev.id]) {
    const user = o.user || 'user', vars = {}, exp = new Set();
    const base = [['SHELL', '/bin/bash'], ['LOGNAME', user], ['HOME', `/home/${user}`], ['LANG', 'C.UTF-8'], ['TERM', 'xterm-256color'], ['USER', user], ['SHLVL', '1'], ['PATH', o.path || UBUNTU_PATH], ...(o.extra || [])];
    for (const [k, v] of base) { vars[k] = v; exp.add(k); }
    vars.HOSTNAME = o.host || dev.id;
    exp.add('PWD'); // PWD 跟著 cd 走（呼叫的地方給現在的值）
    all[dev.id] = { vars, exp };
  }
  return all[dev.id];
}

/**
 * 一行開頭的 X=1（引號照 bash：X="a b"、X='$HOME' 都是一個字）：回傳 { assigns: [{ name, append（+=）, raw（等號後面原樣的字） }], rest（剩下的指令，原樣） }。
 * env X=1 cmd 的 env 也拿掉（viaEnv: true）；env 後面接選項（-i、-u …）的不算
 */
export function splitAssign(line) {
  const s = String(line ?? ''), assigns = [];
  let k = 0, viaEnv = false;
  const word = () => {
    while (k < s.length && /\s/.test(s[k])) k++;
    const a = k;
    let q = '';
    while (k < s.length) {
      const ch = s[k];
      if (q) { if (ch === q) q = ''; else if (q === '"' && ch === '\\') k++; } else if (ch === "'" || ch === '"') q = ch; else if (ch === '\\') k++; else if (/\s/.test(ch)) break;
      k++;
    }
    return [a, Math.min(k, s.length)];
  };
  for (;;) {
    const [a, b] = word();
    if (a >= b) return { assigns, rest: '', viaEnv };
    const w = s.slice(a, b);
    if (!assigns.length && !viaEnv && w === 'env') {
      // env 後面要是 X=1 或指令才算；env 自己、env -i 之類的交給 env 指令
      const save = k, [c, d] = word(), nx = s.slice(c, d);
      k = save;
      if (!nx || nx.startsWith('-')) return { assigns, rest: s.slice(a), viaEnv };
      viaEnv = true;
      continue;
    }
    const m = /^([A-Za-z_][A-Za-z0-9_]*)(\+?)=/.exec(w);
    if (!m) return { assigns, rest: s.slice(a), viaEnv };
    assigns.push({ name: m[1], append: !!m[2], raw: w.slice(m[0].length) });
  }
}

/** 等號後面的字：去掉引號、展開 $變數（bash 的變數設定不切字）、開頭的 ~ 是家目錄 */
export function assignValue(raw, vars) {
  const r = String(raw ?? '');
  const t = r === '~' || r.startsWith('~/') ? (vars.HOME ?? '') + r.slice(1) : r;
  return shellWords(t, vars, { noSplit: true }).join('');
}

/** 現在的環境變數（給另外執行的程式的）：export 了而且有值的，加上 PWD；overlay 是指令前面的 X=1 */
export function envOf(sh, pwd, overlay) {
  const out = {};
  for (const k of sh.exp) if (k === 'PWD') out.PWD = pwd; else if (sh.vars[k] != null) out[k] = sh.vars[k];
  return { ...out, ...(overlay || {}) };
}

/** bash 的 declare -x：值裡的 " \ $ ` 前面加反斜線 */
const declare = (k, v) => (v == null ? `declare -x ${k}` : `declare -x ${k}="${String(v).replace(/(["\\$`])/g, '\\$1')}"`);

/**
 * export / unset / env / printenv（還有單獨的 X=1）。o = { print, pwd, hint, overlay（env X=1 沒有接指令的時候） }。
 * 回傳結束狀態
 */
export function envBuiltin(sh, c, words, o) {
  const { print } = o;
  if (c === 'export') {
    let unexp = false;
    const names = [];
    for (const w of words) { if (w === '-n') unexp = true; else if (w === '-p' || w === '--') continue; else names.push(w); }
    if (!names.length) {
      const env = { ...sh.vars, PWD: o.pwd, ...(o.overlay || {}) };
      for (const k of [...new Set([...sh.exp, ...Object.keys(o.overlay || {})])].sort()) print(declare(k, env[k]), 'pre');
      return 0;
    }
    let code = 0;
    for (const w of names) {
      const m = /^([^=+]*)(\+?=)?([\s\S]*)$/.exec(w), name = m[1];
      if (!isName(name)) { print(`-bash: export: \`${w}': not a valid identifier`, 'bad'); code = 1; continue; }
      if (m[2]) sh.vars[name] = m[2] === '+=' ? (sh.vars[name] ?? '') + m[3] : m[3];
      if (unexp) sh.exp.delete(name); else sh.exp.add(name);
    }
    return code;
  }
  if (c === 'unset') {
    let code = 0;
    for (const w of words) {
      if (w === '-v' || w === '-f') continue;
      if (!isName(w)) { print(`-bash: unset: \`${w}': not a valid identifier`, 'bad'); code = 1; continue; }
      delete sh.vars[w];
      sh.exp.delete(w);
    }
    return code;
  }
  const env = envOf(sh, o.pwd, o.overlay);
  if (c === 'env') {
    if (words.length && words[0].startsWith('-')) { print(`  ↳ 這個模擬的 env 沒有選項（${words[0]}）：只會列出環境變數，或是 env X=1 指令`, 'hint'); return 0; }
    for (const [k, v] of Object.entries(env)) print(`${k}=${v}`, 'pre');
    print('_=/usr/bin/env', 'pre');
    return 0;
  }
  if (c === 'printenv') {
    if (!words.length) { for (const [k, v] of Object.entries(env)) print(`${k}=${v}`, 'pre'); print('_=/usr/bin/printenv', 'pre'); return 0; }
    let code = 0;
    for (const w of words) { if (w === '_') print('/usr/bin/printenv', 'pre'); else if (env[w] != null) print(env[w], 'pre'); else code = 1; }
    return code;
  }
  return 0;
}
