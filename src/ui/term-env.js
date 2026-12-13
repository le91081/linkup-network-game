/**
 * bash 的變數與環境變數（bash 5.2）：
 *   X=1（shell 變數，只有這個 shell 看得到）、X+=2、export X=1 / export X / export -n X、export（-p）、unset X、env、printenv [名稱]；
 *   指令前面的 X=1 cmd（只給那一個指令；參數的 $X 還是舊的值，bash 先展開才設定）、env X=1 cmd。
 * 每台電腦一個 shell（app.shEnv[dev.id]）。重新整理頁面就像重新登入，設定過的都不見了（和真的一樣：要留著要寫進 ~/.bashrc）
 */
import { shellWords } from './term-pipe.js';
import { dcParse } from './term-dircolors.js';

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const isName = (s) => NAME.test(String(s ?? ''));
export const UBUNTU_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/games:/usr/local/games:/snap/bin';

/**
 * 這台電腦的 shell：{ vars: { 名稱: 值 }, exp: Set（export 了的名稱；可以還沒有值） }。
 * 第一次用的時候放進登入就有的環境變數（Ubuntu 24.04 用 SSH 登入的樣子，精簡過）與 bash 自己的 HOSTNAME（沒有 export）；
 * ~/.bashrc 做的事：eval "$(dircolors -b)" 的 LS_COLORS（照 TERM 從內建的資料庫產生）、ls / grep / ll / la / l 這些別名（alias）
 */
export function shellOf(app, dev, o = {}) {
  const all = (app.shEnv ||= {});
  if (!all[dev.id]) {
    const user = o.user || 'user', vars = {}, exp = new Set();
    const base = [['SHELL', '/bin/bash'], ['LOGNAME', user], ['HOME', `/home/${user}`], ['LANG', 'C.UTF-8'], ['LS_COLORS', dcParse(null, { TERM: 'xterm-256color' }).s], ['TERM', 'xterm-256color'], ['USER', user], ['SHLVL', '1'], ['PATH', o.path || UBUNTU_PATH], ...(o.extra || [])];
    for (const [k, v] of base) { vars[k] = v; exp.add(k); }
    vars.HOSTNAME = o.host || dev.id;
    exp.add('PWD'); // PWD 跟著 cd 走（呼叫的地方給現在的值）
    all[dev.id] = { vars, exp, alias: { ...UBUNTU_ALIASES } };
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
      if (m[2] && name === 'PATH' && sh.hash) sh.hash.length = 0; // sv_path：PATH 設定了就清掉 hash 表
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
      if (w === 'PATH' && sh.hash) sh.hash.length = 0;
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

// ───────────────────────── 別名（bash 5.2 的 alias.def；Ubuntu 的 ~/.bashrc 先設好的那幾個） ─────────────────────────

/** Ubuntu 24.04 的 /etc/skel/.bashrc：dircolors 那一段的 ls / grep / fgrep / egrep，還有 ll、la、l、alert */
export const UBUNTU_ALIASES = {
  ls: 'ls --color=auto',
  grep: 'grep --color=auto',
  fgrep: 'fgrep --color=auto',
  egrep: 'egrep --color=auto',
  ll: 'ls -alF',
  la: 'ls -A',
  l: 'ls -CF',
  alert: 'notify-send --urgency=low -i "$([ $? = 0 ] && echo terminal || echo error)" "$(history|tail -n1|sed -e \'s/^\\s*[0-9]\\+\\s*//;s/[;&|]\\s*alert$//\')"',
};

/** sh_single_quote：'…'，裡面的 ' 寫成 '\'' */
const sq = (v) => `'${String(v).split("'").join("'\\''")}'`;
/** legal_alias_name：不能有空白、()<>;&|、引號、反斜線、`、$、/ */
const aliasNameOk = (n) => !/[()<>;&|\s"'\\`$/]/.test(n);

/** alias [-p] [name[=value] ...]、unalias [-a] name [name ...]：回傳結束狀態 */
export function aliasBuiltin(sh, c, words, print) {
  const al = (sh.alias ||= { ...UBUNTU_ALIASES });
  let k = 0, all = false, aflag = false;
  for (; k < words.length && words[k].startsWith('-') && words[k] !== '-'; k++) {
    if (words[k] === '--') { k++; break; }
    for (const ch of words[k].slice(1)) {
      if (c === 'alias' && ch === 'p') all = true;
      else if (c === 'unalias' && ch === 'a') aflag = true;
      else {
        print(`-bash: ${c}: -${ch}: invalid option`, 'bad');
        print(c === 'alias' ? 'alias: usage: alias [-p] [name[=value] ... ]' : 'unalias: usage: unalias [-a] name [name ...]', 'bad');
        return 2;
      }
    }
  }
  const rest = words.slice(k);
  if (c === 'unalias') {
    if (aflag) { for (const n of Object.keys(al)) delete al[n]; return 0; }
    if (!rest.length) { print('unalias: usage: unalias [-a] name [name ...]', 'bad'); return 2; }
    let bad = 0;
    for (const n of rest) { if (n in al) delete al[n]; else { print(`-bash: unalias: ${n}: not found`, 'bad'); bad++; } }
    return bad ? 1 : 0;
  }
  // 照名稱排（strcmp）
  const show = (n) => print(`alias ${n}=${sq(al[n])}`, 'pre');
  if (!rest.length || all) Object.keys(al).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).forEach(show);
  let bad = 0;
  for (const w of rest) {
    const eq = w.indexOf('=');
    if (eq > 0) {
      const n = w.slice(0, eq);
      if (!aliasNameOk(n)) { print(`-bash: alias: \`${n}': invalid alias name`, 'bad'); bad++; } else al[n] = w.slice(eq + 1);
    } else if (w in al) show(w);
    else { print(`-bash: alias: ${w}: not found`, 'bad'); bad++; }
  }
  return bad ? 1 : 0;
}

/** 這些保留字後面接的是指令（別名在那裡也展開） */
const CMD_AFTER = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', 'time']);

/**
 * bash 讀進一行的時候先展開別名：每個簡單指令的第一個字（前面的 X=1 不算）沒有加引號、是別名的話換成它的值；
 * 值的第一個字是別的別名的話再展開（同一個別名不會再展開，ls='ls --color=auto' 不會一直展開下去）；值的最後是空白的話下一個字也檢查。
 * 加了引號或反斜線的（\ls、'ls'）不展開，只把引號拿掉（\ls 就是原本的 ls）
 */
export function aliasExpand(line, aliases) {
  const s = String(line ?? '');
  if (!aliases || !Object.keys(aliases).length) return s;
  let out = '', k = 0, cmd = true, next = false;
  const skipDq = (i) => { i++; while (i < s.length && s[i] !== '"') { if (s[i] === '\\') i++; i++; } return i + 1; };
  const skipPar = (i) => {
    // s[i] 是 (：找到對應的 )（引號裡的不算）
    let depth = 0;
    for (; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\') { i++; continue; }
      if (ch === "'") { const e = s.indexOf("'", i + 1); i = e < 0 ? s.length : e; continue; }
      if (ch === '"') { i = skipDq(i) - 1; continue; }
      if (ch === '(') depth++;
      else if (ch === ')' && --depth === 0) return i + 1;
    }
    return s.length;
  };
  const expand = (w, seen) => {
    const v = aliases[w];
    if (v == null || seen.has(w)) return { t: w, blank: false };
    seen.add(w);
    const m = /^([ \t]*)([^\s;&|()<>'"\\`$]+)([\s\S]*)$/.exec(v);
    let t = v, blank = /[ \t]$/.test(v);
    if (m && aliases[m[2]] != null && !seen.has(m[2])) { const r = expand(m[2], seen); t = m[1] + r.t + m[3]; if (!m[3]) blank = r.blank; }
    return { t, blank };
  };
  while (k < s.length) {
    const ch = s[k];
    if (ch === ' ' || ch === '\t') { out += ch; k++; continue; }
    if (ch === '(' && s[k + 1] === '(') { const e = skipPar(k); out += s.slice(k, e); k = e; cmd = false; next = false; continue; }
    if (';&|()\n'.includes(ch)) {
      const op = (ch === '&' || ch === '|' || ch === ';') && s[k + 1] === ch ? ch + ch : ch;
      out += op; k += op.length; cmd = true; next = false;
      continue;
    }
    if (ch === '<' || ch === '>') {
      // 重新導向：運算子和後面的檔名照抄
      const m = /^[<>]+[&|]?[ \t]*/.exec(s.slice(k));
      out += m[0]; k += m[0].length;
      const a = k;
      while (k < s.length && !/[\s;&|()<>]/.test(s[k])) { if (s[k] === '\\') k++; else if (s[k] === "'") { const e = s.indexOf("'", k + 1); k = e < 0 ? s.length - 1 : e; } else if (s[k] === '"') k = skipDq(k) - 1; k++; }
      out += s.slice(a, k);
      continue;
    }
    const a = k;
    let quoted = false;
    while (k < s.length) {
      const c = s[k];
      if (c === '\\') { quoted = true; k += 2; continue; }
      if (c === "'") { quoted = true; const e = s.indexOf("'", k + 1); k = e < 0 ? s.length : e + 1; continue; }
      if (c === '"') { quoted = true; k = skipDq(k); continue; }
      if (c === '`') { quoted = true; const e = s.indexOf('`', k + 1); k = e < 0 ? s.length : e + 1; continue; }
      if (c === '$' && s[k + 1] === '(') { k = skipPar(k + 1); continue; }
      if (c === '$' && s[k + 1] === '{') { const e = s.indexOf('}', k + 2); k = e < 0 ? s.length : e + 1; continue; }
      if (/[\s;&|()<>]/.test(c)) break;
      k++;
    }
    const w = s.slice(a, Math.min(k, s.length));
    k = Math.min(k, s.length);
    if (!(cmd || next)) { out += w; continue; }
    const wasNext = next && !cmd;
    next = false;
    if (cmd && /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(w)) { out += w; continue; } // X=1 cmd：後面的才是指令
    if (!quoted && aliases[w] != null) {
      const r = expand(w, new Set());
      out += r.t;
      cmd = /[;&|]\s*$/.test(r.t);
      next = r.blank;
      continue;
    }
    // \ls、'ls'、"ls"：不展開；只有引號與反斜線的話拿掉（後面照沒有引號的指令名稱處理）
    let bare = w;
    if (quoted && cmd && !wasNext) { const d = w.replace(/\\(.)/g, '$1').replace(/^'([^']*)'$/, '$1').replace(/^"([^"\\$`]*)"$/, '$1'); if (/^[A-Za-z0-9_.+-]+$/.test(d)) bare = d; }
    out += bare;
    if (cmd) cmd = CMD_AFTER.has(w);
  }
  return out;
}
