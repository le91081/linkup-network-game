// ufw 0.36.2-6（Ubuntu 24.04）：/usr/sbin/ufw（Python 的 frontend.py、backend.py、backend_iptables.py）與 /lib/ufw/ufw-init（shell 的 ufw-init-functions），
// 照原始碼一步一步搬過來。ufw 自己不碰核心：它讀寫 /etc/ufw 的檔案，再呼叫 iptables、ip6tables、iptables-restore ——
// 這裡也一樣，每一個指令都交給 ui/term-iptables.js 的 xtablesRun，所以 iptables -S、nft list ruleset 看到的就是 ufw 真的下的那些規則
// （順序、handle、計數器都一樣，連每次執行先建一條 ufw-caps-test 鏈試試核心支不支援 recent 也照做）
import { UFW_STOCK, UFW_PROFILES } from './ufw-conf.js';
import {
  UFWError, PyValueError, PyIndexError, UFWRule, parseCommand, getCommand, getProfiles, profilePorts, parsePortProto, validProfileName,
  normalizeAddress, validAddress4, validAddress6, inNetwork,
} from './ufw-rule.js';
import { xtablesRun } from './term-iptables.js';
import { Out } from './term-ipt-list.js';
import { addBootHook, nfMut } from '../engine/netfilter.js';
import { daemonsOf } from '../engine/procs.js';

export const UFW_VERSION = '0.36.2';
const SHARE = '/usr/share/ufw/iptables/';
const APPS = '/etc/ufw/applications.d';
const FILES = {
  defaults: '/etc/default/ufw', conf: '/etc/ufw/ufw.conf', apps: APPS,
  rules: '/etc/ufw/user.rules', before_rules: '/etc/ufw/before.rules', after_rules: '/etc/ufw/after.rules',
  rules6: '/etc/ufw/user6.rules', before6_rules: '/etc/ufw/before6.rules', after6_rules: '/etc/ufw/after6.rules', init: '/lib/ufw/ufw-init',
};

// ───────────── /etc/ufw 的檔案 ─────────────
// dev.ufw.f：跟安裝時不一樣的檔案（路徑 → { l: 每一行, m: 權限 }，null 是刪掉了）；ufw reset 的備份也在這裡。dev.ufw.v：改過幾次（開機時要不要重算規則）
const store = (dev) => { const st = (dev.ufw ||= { f: {}, v: 0 }); st.v = (st.v || 0) + 1; return st; };
const profileFiles = (dev) => { const ds = daemonsOf(dev); return UFW_PROFILES.filter((p) => ds.includes(p.daemon)); };
/** 這個檔案現在的內容：{ lines, mode }，沒有這個檔是 null */
export function ufwFile(dev, path) {
  const f = dev.ufw && dev.ufw.f;
  if (f && Object.hasOwn(f, path)) return f[path] ? { lines: f[path].l, mode: f[path].m } : null;
  if (UFW_STOCK[path]) return { lines: UFW_STOCK[path].lines, mode: UFW_STOCK[path].mode };
  if (path.startsWith(SHARE) && path.endsWith('.rules')) { const s = UFW_STOCK['/etc/ufw/' + path.slice(SHARE.length)]; if (s) return { lines: s.lines, mode: 0o644 }; }
  if (path.startsWith(APPS + '/')) { const p = profileFiles(dev).find((x) => `${APPS}/${x.file}` === path); if (p) return { lines: p.lines, mode: 0o644 }; }
  return null;
}
/** 是不是 ufw 的檔案（cat 讀得到的）：/etc/ufw 底下、/etc/default/ufw、/usr/share/ufw/iptables */
export const isUfwPath = (p) => /^\/etc\/ufw\/|^\/etc\/default\/ufw$|^\/usr\/share\/ufw\//.test(p);
function writeFile(dev, path, lines, mode) {
  // 寫檔之前先把核心裡現在的規則固定下來：開機時算的那一份是照檔案算的，檔案改了不能讓「現在」跟著變
  nfMut(dev);
  const st = store(dev), stock = UFW_STOCK[path];
  if (stock && stock.mode === mode && stock.lines.length === lines.length && stock.lines.every((l, k) => l === lines[k])) delete st.f[path];
  else st.f[path] = { l: lines.slice(), m: mode };
}
function removeFile(dev, path) { nfMut(dev); store(dev).f[path] = null; }
const fileExists = (dev, p) => p === APPS || p === FILES.init || !!ufwFile(dev, p);
/** applications.d 底下的檔案（get_profiles 讀的） */
const appFiles = (dev) => profileFiles(dev).map((p) => ({ name: p.file, lines: p.lines }));
/** 這個目錄底下 ufw 的檔案名稱（ls 用的）：安裝的、ufw reset 留下的備份 */
export function ufwDirList(dev, dir) {
  const names = new Set();
  const add = (p) => { if (p.startsWith(dir + '/') && !p.slice(dir.length + 1).includes('/') && ufwFile(dev, p)) names.add(p.slice(dir.length + 1)); };
  for (const p of Object.keys(UFW_STOCK)) add(p);
  for (const p of Object.keys((dev.ufw && dev.ufw.f) || {})) add(p);
  if (dir === '/etc/ufw') names.add('applications.d');
  if (dir === APPS) for (const p of profileFiles(dev)) names.add(p.file);
  return [...names].sort();
}

// ───────────── 小工具 ─────────────
/** util.word_wrap（75 個字）：保留原來的換行，一個字放不下就換行 */
function wrapText(text, width = 75) {
  const words = text.split(' ');
  let line = words[0];
  for (const w of words.slice(1)) line += (line.length - line.lastIndexOf('\n') - 1 + w.split('\n')[0].length >= width ? '\n' : ' ') + w;
  return line;
}
/** Python 的 repr(list)：['-F', 'ufw-before-logging-input'] */
const pyRepr = (a) => `[${a.map((x) => `'${x}'`).join(', ')}]`;
/** sh 的 . 檔案：KEY=值（雙引號、單引號、沒有引號的到空白為止） */
function shSource(lines) {
  const v = {};
  for (const l of lines) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(l);
    if (!m) continue;
    const s = m[2];
    let val = '', i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === '"' || c === "'") { const j = s.indexOf(c, i + 1); val += s.slice(i + 1, j < 0 ? s.length : j); i = j < 0 ? s.length : j + 1; }
      else if (/\s/.test(c)) break;
      else { val += c; i++; }
    }
    v[m[1]] = val;
  }
  return v;
}
/** 用法（frontend.get_command_help）：前後各一個空行 */
const HELP = `
Usage: ufw COMMAND

Commands:
${[['enable', 'enables the firewall'], ['disable', 'disables the firewall'], ['default ARG', 'set default policy'], ['logging LEVEL', 'set logging to LEVEL'],
  ['allow ARGS', 'add allow rule'], ['deny ARGS', 'add deny rule'], ['reject ARGS', 'add reject rule'], ['limit ARGS', 'add limit rule'],
  ['delete RULE|NUM', 'delete RULE'], ['insert NUM RULE', 'insert RULE at NUM'], ['prepend RULE', 'prepend RULE'], ['route RULE', 'add route RULE'],
  ['route delete RULE|NUM', 'delete route RULE'], ['route insert NUM RULE', 'insert route RULE at NUM'], ['reload', 'reload firewall'], ['reset', 'reset firewall'],
  ['status', 'show firewall status'], ['status numbered', 'show firewall status as numbered list of RULES'], ['status verbose', 'show verbose firewall status'],
  ['show ARG', 'show firewall report'], ['version', 'display version information']].map(([a, b]) => ` ${a.padEnd(31)} ${b}`).join('\n')}

Application profile commands:
${[['app list', 'list application profiles'], ['app info PROFILE', 'show information on PROFILE'], ['app update PROFILE', 'update PROFILE'], ['app default ARG', 'set default application policy']]
    .map(([a, b]) => ` ${a.padEnd(31)} ${b}`).join('\n')}
`;
/** Python 3.12 的 Traceback（ufw 沒抓的 IndexError）：檔案、行號照安裝的原始碼 */
function traceback(where) {
  const PY = '/usr/lib/python3/dist-packages/ufw/';
  const fr = (file, line, fn, src, col, len, tilde = 0) => `  File "${file}", line ${line}, in ${fn}\n    ${src}\n    ${' '.repeat(col)}${'~'.repeat(tilde)}${'^'.repeat(len - tilde)}\n`;
  let s = 'Traceback (most recent call last):\n';
  s += fr('/usr/sbin/ufw', 97, '<module>', 'pr = ufw.frontend.parse_command(args)', 5, 32);
  s += fr(PY + 'frontend.py', 91, 'parse_command', 'pr = p.parse_command(argv[1:])', 5, 25);
  if (where === 'route') {
    s += fr(PY + 'parser.py', 867, 'parse_command', 'response = cmd.parse(args)', 11, 15);
    s += fr(PY + 'parser.py', 551, 'parse', 'int(argv[idx + 1])', 4, 13, 4);
  } else s += fr(PY + 'parser.py', 843, 'parse_command', 'tmp = args[0].lower()', 6, 7, 4);
  return s + 'IndexError: list index out of range\n';
}
/** 互動的問題（Proceed with operation (y|n)?）：終端機等使用者回答 */
class Ask { constructor(prompt) { this.prompt = prompt; } }
const LOGLEVELS = { off: 0, low: 100, medium: 200, high: 300, full: 400 };

// ───────────── /lib/ufw/ufw-init（ufw-init-functions） ─────────────
/** 主要的鏈（primary）與次要的：chains_command 照這個順序 -F / -Z */
const CHAINS_CMD = (t) => ['logging-deny', 'logging-allow', 'not-local', 'user-logging-input', 'user-limit-accept', 'user-limit', 'skip-to-policy-input', 'reject-input', 'after-logging-input', 'after-input', 'user-input',
  'before-input', 'before-logging-input', 'skip-to-policy-forward', 'reject-forward', 'after-logging-forward', 'after-forward', 'user-logging-forward', 'user-forward', 'before-forward', 'before-logging-forward',
  'track-forward', 'track-output', 'track-input', 'skip-to-policy-output', 'reject-output', 'after-logging-output', 'after-output', 'user-logging-output', 'user-output', 'before-output', 'before-logging-output'].map((c) => `ufw${t}-${c}`);
const SECONDARY = (t) => ['logging-deny', 'logging-allow', 'not-local', 'user-logging-input', 'user-logging-output', 'user-logging-forward', 'user-limit-accept', 'user-limit', 'user-input', 'user-forward', 'user-output',
  'skip-to-policy-input', 'skip-to-policy-output', 'skip-to-policy-forward'].map((c) => `ufw${t}-${c}`);
const DIRS = { INPUT: 'input', OUTPUT: 'output', FORWARD: 'forward' };
/**
 * ufw-init start|force-stop：S = { run(argv, stdin) → { rc, out }, file(路徑) → 每一行或 null }。回傳 { rc, out }（stdout、stderr 合在一起，跟 Python 的 cmd() 一樣）
 */
function ufwInit(S, cmd, quiet = false) {
  let err = ''; // iptables-restore 印在 stderr 的（馬上出來）
  const q = (argv) => S.run(argv).rc === 0; // > /dev/null 2>&1
  const restore = (exe, lines) => { const r = S.run([exe + '-restore', '-n'], lines); err += r.out; return r.rc === 0; };
  // Debian 的 0001-optimize-boot.patch：開機（start quiet）沒有啟用就直接結束
  const conf = S.file(FILES.conf);
  if (conf && cmd === 'start' && quiet && shSource(conf).ENABLED === 'no') return { rc: 0, out: '' };
  const v = {};
  for (const p of [FILES.defaults, FILES.conf]) {
    const f = S.file(p);
    if (!f || !f.length) return { rc: 1, out: `Could not find ${p} (aborting)\n` };
    Object.assign(v, shSource(f));
  }
  const yes = (x) => x === 'yes' || x === 'YES';
  const chainsCommand = (flag, t) => { const exe = t ? 'ip6tables' : 'iptables'; for (const c of CHAINS_CMD(t)) S.run([exe, flag, c]); };
  const deleteChains = (t) => {
    chainsCommand('-F', t); chainsCommand('-Z', t);
    const exe = t ? 'ip6tables' : 'iptables';
    for (const c of SECONDARY(t)) S.run([exe, '-X', c]);
  };
  const flushBuiltins = () => {
    let bad = false;
    const execs = ['iptables', ...(q(['ip6tables', '-L', 'INPUT', '-n']) ? ['ip6tables'] : [])];
    for (const exe of execs) {
      for (const a of [['-F'], ['-X'], ['-P', 'INPUT', 'ACCEPT'], ['-P', 'OUTPUT', 'ACCEPT'], ['-P', 'FORWARD', 'ACCEPT']]) { const r = S.run([exe, ...a]); err += r.out; if (r.rc) bad = true; }
      if (q([exe, '-t', 'mangle', '-L', '-n'])) for (const c of ['INPUT', 'OUTPUT', 'FORWARD', 'PREROUTING', 'POSTROUTING']) for (const a of [['-F', c], ['-P', c, 'ACCEPT']]) { const r = S.run([exe, '-t', 'mangle', ...a]); err += r.out; if (r.rc) bad = true; }
    }
    if (q(['iptables', '-t', 'nat', '-L', '-n'])) for (const c of ['OUTPUT', 'PREROUTING', 'POSTROUTING']) for (const a of [['-F', c], ['-P', c, 'ACCEPT']]) { const r = S.run(['iptables', '-t', 'nat', ...a]); err += r.out; if (r.rc) bad = true; }
    return !bad;
  };
  if (cmd === 'start') {
    let out = '', error = false;
    if (yes(v.ENABLED)) {
      if (q(['iptables', '-L', 'ufw-user-input', '-n'])) out = "Firewall already started, use 'force-reload'";
      else {
        if (v.MANAGE_BUILTINS === 'yes') flushBuiltins();
        // before.init、after.init 是 0640（postinst 的 chmod）：不能執行，ufw-init 跳過它們
        const execs = ['iptables'];
        if (yes(v.IPV6)) {
          if (q(['ip6tables', '-L', 'INPUT', '-n'])) execs.push('ip6tables');
          else out += '\nProblem loading ipv6 (skipping)';
        } else if (q(['ip6tables', '-L', 'INPUT', '-n'])) {
          // 核心有 IPv6、ufw 沒有開：預設丟掉，只放行 lo
          deleteChains('6');
          if (!restore('ip6tables', ['*filter', ':INPUT DROP [0:0]', ':FORWARD DROP [0:0]', ':OUTPUT DROP [0:0]', '-A INPUT -i lo -j ACCEPT', '-A OUTPUT -o lo -j ACCEPT', 'COMMIT'])) error = true;
          if (error) out += '\nProblem loading ipv6 (skipping)';
        }
        for (const exe of execs) {
          const t = exe === 'ip6tables' ? '6' : '';
          const p = `ufw${t}`;
          if (q([exe, '-L', `${p}-before-logging-input`, '-n'])) deleteChains(t);
          else {
            const prim = ['before-logging-input', 'before-logging-output', 'before-logging-forward', 'before-input', 'before-output', 'before-forward', 'after-input', 'after-output', 'after-forward',
              'after-logging-input', 'after-logging-output', 'after-logging-forward', 'reject-input', 'reject-output', 'reject-forward', 'track-input', 'track-output', 'track-forward'];
            const hook = (B) => ['before-logging', 'before', 'after', 'after-logging', 'reject', 'track'].map((x) => `-A ${B} -j ${p}-${x}-${DIRS[B]}`);
            if (!restore(exe, ['*filter', '# primary chains', ...prim.map((c) => `:${p}-${c} - [0:0]`), '', ...hook('INPUT'), '', ...hook('OUTPUT'), '', ...hook('FORWARD'), 'COMMIT'])) error = true;
          }
          for (const [B, d] of Object.entries(DIRS)) if (v[`DEFAULT_${B}_POLICY`] === 'REJECT' && !restore(exe, ['*filter', `-A ${p}-reject-${d} -j REJECT`, 'COMMIT'])) error = true;
          for (const [B, d] of Object.entries(DIRS)) {
            if (v[`DEFAULT_${B}_POLICY`] === 'ACCEPT' && !restore(exe, ['*filter', `-A ${p}-track-${d} -p tcp -m conntrack --ctstate NEW -j ACCEPT`, `-A ${p}-track-${d} -p udp -m conntrack --ctstate NEW -j ACCEPT`, 'COMMIT'])) error = true;
          }
          if (!q([exe, '-L', `${p}-logging-deny`, '-n']) && !restore(exe, ['*filter', `:${p}-logging-deny - [0:0]`, `:${p}-logging-allow - [0:0]`, 'COMMIT'])) error = true;
          if (!q([exe, '-L', `${p}-skip-to-policy-input`, '-n'])) {
            const sk = ['input', 'output', 'forward'];
            if (!restore(exe, ['*filter', ...sk.map((d) => `:${p}-skip-to-policy-${d} - [0:0]`), ...sk.map((d) => `-A ${p}-skip-to-policy-${d} -j ${v[`DEFAULT_${d.toUpperCase()}_POLICY`] || ''}`), 'COMMIT'])) error = true;
          }
          for (const [what, path] of [['BEFORE', `/etc/ufw/before${t}.rules`], ['AFTER', `/etc/ufw/after${t}.rules`]]) {
            void what;
            const f = S.file(path);
            if (f && f.length) { if (!restore(exe, f)) { out += `\nProblem running '${path}'`; error = true; } }
            else { out += `\nCouldn't find '${path}'`; error = true; }
          }
          const user = S.file(`/etc/ufw/user${t}.rules`);
          if (user && user.length) {
            if (!q([exe, '-L', `${p}-user-input`, '-n'])) {
              const uc = ['user-input', 'user-output', 'user-forward', 'user-logging-input', 'user-logging-output', 'user-logging-forward', 'user-limit', 'user-limit-accept'];
              if (!restore(exe, ['*filter', ...uc.map((c) => `:${p}-${c} - [0:0]`), 'COMMIT'])) error = true;
            }
            if (!restore(exe, user)) { out += `\nProblem running '/etc/ufw/user${t}.rules'`; error = true; }
            if (!restore(exe, ['*filter', `-A ${p}-before-input -j ${p}-user-input`, `-A ${p}-before-output -j ${p}-user-output`, `-A ${p}-before-forward -j ${p}-user-forward`, 'COMMIT'])) error = true;
          } else { out += `\nCouldn't find '/etc/ufw/user${t}.rules'`; error = true; }
          // 內建鏈的政策最後才設（LP: 1946804）；REJECT 的內建鏈只能 DROP
          const pol = (B) => (v[`DEFAULT_${B}_POLICY`] === 'REJECT' ? 'DROP' : v[`DEFAULT_${B}_POLICY`] || '');
          if (!restore(exe, ['*filter', '# builtin chains', `:INPUT ${pol('INPUT')} [0:0]`, `:FORWARD ${pol('FORWARD')} [0:0]`, `:OUTPUT ${pol('OUTPUT')} [0:0]`, 'COMMIT'])) error = true;
        }
        // sysctl -e -q -p /etc/ufw/sysctl.conf：這個模擬沒有那幾個核心參數（記在 docs/limits.md）
        if (error) return { rc: 1, out: err + out + '\n' };
      }
    } else out = 'Skip starting firewall: ufw (not enabled)';
    // ufw-init 把 ufw_start 印的一行一行再 echo（start quiet 不印 Skip starting）
    const lines = out.replace(/\n+$/, '').split('\n').filter((l) => out && !(quiet && l.includes('Skip starting')));
    return { rc: 0, out: err + lines.map((l) => l.trim() + '\n').join('') };
  }
  // force-stop：ufw_stop --force
  let bad = false;
  if (v.MANAGE_BUILTINS === 'yes') return { rc: flushBuiltins() ? 0 : 1, out: err };
  const execs = ['iptables', ...(q(['ip6tables', '-L', 'INPUT', '-n']) ? ['ip6tables'] : [])];
  for (const exe of execs) {
    deleteChains(exe === 'ip6tables' ? '6' : '');
    for (const c of ['INPUT', 'OUTPUT', 'FORWARD']) { const r = S.run([exe, '-P', c, 'ACCEPT']); err += r.out; if (r.rc) bad = true; }
  }
  return { rc: bad ? 1 : 0, out: err };
}

// ───────────── backend（backend.py、backend_iptables.py） ─────────────
class Backend {
  /** E = { dev, io, dryrun, run(argv, stdin, pass) → { rc, out }, warn(msg), rand() } */
  constructor(E) {
    this.E = E; this.dev = E.dev; this.io = E.io; this.dryrun = E.dryrun;
    this.files = FILES;
    this.rules = []; this.rules6 = [];
    this.doChecks();
    this.getDefaults();
    this.readRules();
    const { profiles, warns } = getProfiles(appFiles(this.dev));
    for (const w of warns) E.warn(w);
    this.profiles = profiles;
    this.caps = null;
    this.chains = { before: [], user: [], after: [], misc: [] };
    for (const ver of ['4', '6']) {
      if (ver === '6' && !this.useIpv6()) continue;
      const p = ver === '6' ? 'ufw6' : 'ufw';
      for (const loc of ['before', 'user', 'after']) for (const t of ['input', 'output', 'forward']) this.chains[loc].push(`${p}-${loc}-logging-${t}`);
      this.chains.misc.push(p + '-logging-deny', p + '-logging-allow');
    }
  }
  file(p) { const f = ufwFile(this.dev, p); return f ? f.lines : null; }
  doChecks() {
    if (!this.E.root) throw new UFWError('You need to be root to run this script');
    for (const [k, p] of Object.entries(this.files)) if (k !== 'apps' && !fileExists(this.dev, p)) throw new UFWError(`'${k}' file '${p}' does not exist`);
  }
  getDefaults() {
    this.defaults = {};
    for (const f of [this.files.defaults, this.files.conf]) {
      const lines = this.file(f);
      if (!lines) throw new UFWError(`Couldn't open '${f}' for reading`);
      for (const line of lines) {
        if (!/^[\p{L}\p{N}_]+="?[\p{L}\p{N}_]+"?/u.test(line)) continue;
        const t = line.trim().split('=');
        this.defaults[t[0].toLowerCase()] = t[1].toLowerCase().replace(/^["']+|["']+$/g, '');
      }
    }
    for (const c of ['input', 'output', 'forward']) {
      const p = this.defaults[`default_${c}_policy`];
      if (p === undefined) throw new UFWError(`Missing policy for '${c}'`);
      if (!['accept', 'drop', 'reject'].includes(p)) throw new UFWError(`Invalid policy '${p}' for '${c}'`);
    }
  }
  isEnabled() { return this.defaults.enabled === 'yes'; }
  useIpv6() { return this.defaults.ipv6 === 'yes'; } // /proc/sys/net/ipv6 一定在
  setDefault(fn, opt, value) {
    if (!/^[\w_]+$/.test(opt)) throw new UFWError('Invalid option');
    const lines = this.file(fn) || [];
    let found = false;
    const out = lines.map((l) => { if (l.startsWith(opt + '=')) { found = true; return `${opt}=${value}`; } return l; });
    if (!found) out.push(`${opt}=${value}`);
    writeFile(this.dev, fn, out, (ufwFile(this.dev, fn) || { mode: 0o644 }).mode);
    this.defaults[opt.toLowerCase()] = value.toLowerCase().replace(/^["']+|["']+$/g, '');
  }
  policyOf(primary = 'input', checkForward = false) {
    const p = this.defaults[`default_${primary}_policy`];
    let r = p === 'accept' ? 'allow' : p === 'reject' ? 'reject' : 'deny';
    if (checkForward && primary === 'forward' && !this.E.forwarding()) r = 'disabled'; // sysctl net.ipv4.ip_forward（與 IPv6 的 forwarding）
    return r;
  }
  initcaps() {
    if (this.caps) return;
    this.caps = { limit: { 4: true, 6: false } };
    if (this.dryrun) return;
    const probe = (exe) => {
      const chain = (exe === 'ip6tables' ? 'ufw6-caps-test' : 'ufw-caps-test') + this.E.rand();
      let r = this.E.run([exe, '-N', chain]);
      if (r.rc) throw new UFWError(r.out);
      const caps = [];
      if (this.E.run([exe, '-A', chain, '-m', 'conntrack', '--ctstate', 'NEW', '-m', 'recent', '--set']).rc === 0) caps.push('recent-set');
      if (this.E.run([exe, '-A', chain, '-m', 'conntrack', '--ctstate', 'NEW', '-m', 'recent', '--update', '--seconds', '30', '--hitcount', '6']).rc === 0) caps.push('recent-update');
      this.E.run([exe, '-F', chain]);
      r = this.E.run([exe, '-X', chain]);
      if (r.rc) throw new UFWError(r.out);
      return caps.includes('recent-set') && caps.includes('recent-update');
    };
    this.caps.limit[4] = probe('iptables');
    if (this.useIpv6()) this.caps.limit[6] = probe('ip6tables');
  }

  // ── user.rules ──
  readRules() {
    const fns = [this.files.rules, ...(this.useIpv6() ? [this.files.rules6] : [])];
    for (const f of fns) {
      const lines = this.file(f);
      if (!lines) throw new UFWError(`Couldn't open '${f}' for reading`);
      for (const orig of lines) {
        let line = orig, comment = '';
        if (orig.includes(' comment=')) { const k = orig.indexOf(' comment='); line = orig.slice(0, k); comment = orig.slice(k + 9).trim(); }
        const m = /^### tuple ###\s*/.exec(line);
        if (!m) continue;
        const tupl = line.slice(m[0].length);
        const t = tupl.trim().split(/\s+/);
        if (t.length < 6 || t.length > 9) { this.E.warn(`Skipping malformed tuple (bad length): ${tupl}`); continue; }
        let dtype = 'in', ifIn = '', ifOut = '';
        if (t.length === 7 || t.length === 9) {
          const last = t[t.length - 1];
          dtype = last.split('_')[0];
          if (last.includes('_')) {
            if (last.includes('!') && /in_\w+/.test(last) && /out_\w+/.test(last)) {
              ifIn = last.split('!')[0].split('_').slice(1).join('_');
              ifOut = last.split('!')[1].split('_').slice(1).join('_');
            } else if (last.startsWith('in_')) ifIn = last.slice(3);
            else if (last.startsWith('out_')) ifOut = last.slice(4);
            else { this.E.warn(`Skipping malformed tuple (iface): ${tupl}`); continue; }
          }
        }
        let rule;
        try {
          let action = t[0], forward = false;
          if (action.includes(':')) { forward = true; action = action.split(':')[1]; }
          rule = new UFWRule(action, t[1], t[2], t[3], t[4], t[5], dtype, forward, comment);
          if (t.length >= 8) {
            if (t[6] !== '-') rule.dapp = t[6].replace(/%20/g, ' ');
            if (t[7] !== '-') rule.sapp = t[7].replace(/%20/g, ' ');
          }
          if (ifIn) rule.setInterface('in', ifIn);
          if (ifOut) rule.setInterface('out', ifOut);
        } catch (e) {
          if (!(e instanceof UFWError)) throw e;
          this.E.warn(`Skipping malformed tuple: ${tupl}`);
          continue;
        }
        rule.setV6(f === this.files.rules6);
        (f === this.files.rules6 ? this.rules6 : this.rules).push(rule);
      }
    }
  }
  /** _get_rules_from_formatted：-p all 拆成 tcp 與 udp、log 的規則變四條、limit 變三條 */
  rulesFromFormatted(frule, prefix, suffix) {
    const snippets = [];
    if (/-p all /.test(frule)) {
      if (/port /.test(frule)) {
        if (/-j (REJECT(_log(-all)?)?)/.test(frule)) snippets.push(frule.replace(/-j (REJECT(_log(-all)?)?)/g, '-j $1 --reject-with tcp-reset').replace(/-p all /g, '-p tcp '));
        else snippets.push(frule.replace(/-p all /g, '-p tcp '));
        snippets.push(frule.replace(/-p all /g, '-p udp '));
      } else snippets.push(frule.replace(/-p all /g, ''));
    } else snippets.push(frule);
    const LOG = /(.*)-j ([A-Z]+)_log(-all)?(.*)/, CH = /(-A|-D) ([a-zA-Z0-9-]+)/g;
    const limitArgs = '-m limit --limit 3/min --limit-burst 10';
    const logged = [];
    for (const s of snippets) {
      if (!LOG.test(s)) { logged.push(s); continue; }
      let policy = s.replace(LOG, '$2').trim().toLowerCase();
      policy = policy === 'accept' ? 'ALLOW' : policy === 'limit' ? 'LIMIT' : 'BLOCK';
      let lstr = `${limitArgs} -j LOG --log-prefix "[UFW ${policy}] "`;
      if (!/-j [A-Z]+_log-all/.test(s)) lstr = '-m conntrack --ctstate NEW ' + lstr;
      const ch = `$1 ${prefix}-user-logging-${suffix}`;
      logged.push(s.replace(LOG, (all, a) => a + lstr).replace(CH, ch));
      logged.push(s.replace(LOG, (all, a) => a + '-j RETURN').replace(CH, ch));
      logged.push(s.replace(LOG, (all, a) => `${a}-j ${prefix}-user-logging-${suffix}`));
      logged.push(s.replace(LOG, (all, a, b, c, d) => `${a}-j ${b}${d}`));
    }
    const out = [];
    for (const s of logged) {
      if (!/ -j LIMIT/.test(s)) { out.push(s); continue; }
      out.push(s.replace(/ -j LIMIT/g, ' -m conntrack --ctstate NEW -m recent --set'));
      out.push(s.replace(/ -j LIMIT/g, ` -m conntrack --ctstate NEW -m recent --update --seconds 30 --hitcount 6 -j ${prefix}-user-limit`));
      out.push(s.replace(/ -j LIMIT/g, ` -j ${prefix}-user-limit-accept`));
    }
    return out;
  }
  /** _get_lists_from_formatted：切成 argv（--log-prefix 的字串裡有空白，不切開，引號拿掉） */
  listsFromFormatted(frule, prefix, suffix) {
    const P = /(.*) --log-prefix (".* ")(.*)/;
    return this.rulesFromFormatted(frule, prefix, suffix).map((s) => {
      const m = P.exec(s);
      if (!m) return s.split(/\s+/).filter(Boolean);
      return [...m[1].split(/\s+/).filter(Boolean), '--log-prefix', m[2].replace(/"/g, ''), ...m[3].split(/\s+/).filter(Boolean)];
    });
  }
  /** _write_rules：user.rules（user6.rules）整份重寫；--dry-run 印在畫面上 */
  writeRules(v6 = false) {
    const fn = v6 ? this.files.rules6 : this.files.rules;
    this.initcaps();
    const p = v6 ? 'ufw6' : 'ufw', rules = v6 ? this.rules6 : this.rules;
    const lim = this.caps.limit[v6 ? 6 : 4];
    let s = '*filter\n';
    for (const c of ['user-input', 'user-output', 'user-forward', 'before-logging-input', 'before-logging-output', 'before-logging-forward', 'user-logging-input', 'user-logging-output', 'user-logging-forward',
      'after-logging-input', 'after-logging-output', 'after-logging-forward', 'logging-deny', 'logging-allow', ...(lim ? ['user-limit', 'user-limit-accept'] : [])]) s += `:${p}-${c} - [0:0]\n`;
    s += '### RULES ###\n';
    for (const r of rules) {
      let action = r.forward ? 'route:' + r.action : r.action;
      if (r.logtype) action += '_' + r.logtype;
      let ifaces;
      if (!r.ifIn && !r.ifOut) ifaces = r.direction;
      else if (r.ifIn && r.ifOut) ifaces = `in_${r.ifIn}!out_${r.ifOut}`;
      else ifaces = `${r.direction}_${r.ifIn || r.ifOut}`;
      let t = !r.dapp && !r.sapp
        ? `\n### tuple ### ${action} ${r.protocol} ${r.dport} ${r.dst} ${r.sport} ${r.src} ${ifaces}`
        : `\n### tuple ### ${action} ${r.protocol} ${r.dport} ${r.dst} ${r.sport} ${r.src} ${r.dapp ? r.dapp.replace(/ /g, '%20') : '-'} ${r.sapp ? r.sapp.replace(/ /g, '%20') : '-'} ${ifaces}`;
      if (r.comment) t += ` comment=${r.comment}`;
      s += t + '\n';
      const suffix = r.forward ? 'forward' : r.direction === 'out' ? 'output' : 'input';
      for (const x of this.rulesFromFormatted(`-A ${p}-user-${suffix} ${r.format()}\n`, p, suffix)) s += x;
    }
    s += '\n### END RULES ###\n';
    s += '\n### LOGGING ###\n';
    for (const [c, r] of this.loggingRules(this.defaults.loglevel)) {
      if (r.length && r[0] === '-D') continue;
      if (c.startsWith(p + '-')) s += r.join(' ').replace(/\[/g, '"[').replace(/\] /g, '] "') + '\n';
    }
    s += '### END LOGGING ###\n';
    if (lim) {
      s += '\n### RATE LIMITING ###\n';
      if (this.defaults.loglevel !== 'off') s += `-A ${p}-user-limit -m limit --limit 3/minute -j LOG --log-prefix "[UFW LIMIT BLOCK] "\n`;
      s += `-A ${p}-user-limit -j REJECT\n-A ${p}-user-limit-accept -j ACCEPT\n### END RATE LIMITING ###\n`;
    }
    s += 'COMMIT\n';
    if (this.dryrun) this.io.out(s);
    else writeFile(this.dev, fn, s.slice(0, -1).split('\n'), (ufwFile(this.dev, fn) || { mode: 0o640 }).mode);
  }
  /** _get_logging_rules：[鏈, 參數, 'delete_first' 或 ''] */
  loggingRules(level) {
    const out = [];
    if (!(level in LOGLEVELS)) throw new UFWError(`Invalid log level '${level}'`);
    if (level === 'off') { for (const c of this.chains.user) out.push([c, ['-I', c, '-j', 'RETURN'], 'delete_first']); return out; }
    for (const c of this.chains.user) out.push([c, ['-D', c, '-j', 'RETURN'], '']);
    const L = LOGLEVELS[level], limitArgs = ['-m', 'limit', '--limit', '3/min', '--limit-burst', '10'];
    if (L >= LOGLEVELS.low) {
      let largs = L < LOGLEVELS.high ? limitArgs : [];
      for (const c of this.chains.after) for (const t of ['input', 'output', 'forward']) {
        if (!c.endsWith(t)) continue;
        const pol = this.policyOf(t);
        if (pol === 'reject' || pol === 'deny') out.push([c, ['-A', c, '-j', 'LOG', '--log-prefix', '[UFW BLOCK] ', ...largs], '']);
        else if (L >= LOGLEVELS.medium) out.push([c, ['-A', c, '-j', 'LOG', '--log-prefix', '[UFW ALLOW] ', ...largs], '']);
      }
      largs = L < LOGLEVELS.high ? limitArgs : [];
      for (const c of this.chains.misc) {
        let prefix = '';
        if (c.endsWith('allow')) prefix = '[UFW ALLOW] ';
        else if (c.endsWith('deny')) {
          prefix = '[UFW BLOCK] ';
          if (L < LOGLEVELS.medium) out.push([c, ['-I', c, '-m', 'conntrack', '--ctstate', 'INVALID', '-j', 'RETURN', ...largs], '']);
          else out.push([c, ['-A', c, '-m', 'conntrack', '--ctstate', 'INVALID', '-j', 'LOG', '--log-prefix', '[UFW AUDIT INVALID] ', ...largs], '']);
        }
        out.push([c, ['-A', c, '-j', 'LOG', '--log-prefix', prefix, ...largs], '']);
      }
    }
    if (L >= LOGLEVELS.medium) {
      let largs = L < LOGLEVELS.full ? limitArgs : [];
      if (L < LOGLEVELS.high) largs = ['-m', 'conntrack', '--ctstate', 'NEW', ...limitArgs];
      for (const c of this.chains.before) out.push([c, ['-I', c, '-j', 'LOG', '--log-prefix', '[UFW AUDIT] ', ...largs], '']);
    }
    return out;
  }
  chainCmd(chain, args, failOk = false) {
    const r = this.E.run([chain.startsWith('ufw6') ? 'ip6tables' : 'iptables', ...args]);
    if (r.rc && !failOk) throw new UFWError(`Could not perform '${pyRepr(args)}'`);
  }
  updateLogging(level) {
    if (this.dryrun) return;
    this.initcaps();
    const rt = this.loggingRules(level);
    this.writeRules(false);
    this.writeRules(true);
    if (!this.isEnabled()) return;
    const err = 'Could not update running firewall';
    try {
      for (const c of [...this.chains.before, ...this.chains.user, ...this.chains.after, ...this.chains.misc]) this.chainCmd(c, ['-L', c, '-n']);
      for (const c of [...this.chains.before, ...this.chains.after, ...this.chains.misc]) { this.chainCmd(c, ['-F', c]); this.chainCmd(c, ['-Z', c]); }
      for (const [c, r, q] of rt) {
        const failOk = r.length > 0 && r[0] === '-D';
        if (q === 'delete_first' && r.length > 1) this.chainCmd(c, ['-D', ...r.slice(1)], true);
        this.chainCmd(c, r, failOk);
      }
    } catch (e) { if (e instanceof UFWError) throw new UFWError(err); throw e; }
    const LIM = ['-m', 'limit', '--limit', '3/minute', '-j', 'LOG', '--log-prefix', '[UFW LIMIT BLOCK] '];
    for (const chain of ['ufw-user-limit', 'ufw6-user-limit']) {
      if (!((this.caps.limit[4] && chain === 'ufw-user-limit') || (this.caps.limit[6] && chain === 'ufw6-user-limit'))) continue;
      this.chainCmd(chain, ['-D', chain, ...LIM], true);
      if (this.defaults.loglevel !== 'off') this.chainCmd(chain, ['-I', chain, ...LIM], true);
    }
  }
  needReload(v6) {
    if (this.dryrun) return false;
    this.initcaps();
    const [p, exe] = v6 ? ['ufw6', 'ip6tables'] : ['ufw', 'iptables'];
    for (const c of ['input', 'output', 'forward', 'limit', 'limit-accept']) {
      if ((c === 'limit' || c === 'limit-accept') && !this.caps.limit[v6 ? 6 : 4]) continue;
      if (this.E.run([exe, '-n', '-L', `${p}-user-${c}`]).rc) return true;
    }
    return false;
  }
  reloadUserRules() {
    if (this.dryrun) { this.io.out('> | iptables-restore\n'); if (this.useIpv6()) this.io.out('> | ip6tables-restore\n'); return; }
    if (!this.isEnabled()) return;
    try { for (const c of this.chains.user) { this.chainCmd(c, ['-F', c]); this.chainCmd(c, ['-Z', c]); } } catch { throw new UFWError('problem running'); }
    // cat user.rules | iptables-restore -n：iptables-restore 的輸出直接到終端機（cmd_pipe 沒有接它的 stdout）
    if (this.E.run(['iptables-restore', '-n'], this.file(this.files.rules), true).rc) throw new UFWError('problem running iptables');
    if (this.useIpv6() && this.E.run(['ip6tables-restore', '-n'], this.file(this.files.rules6), true).rc) throw new UFWError('problem running ip6tables');
  }
  startFirewall() {
    if (this.dryrun) { this.io.out('> running ufw-init\n'); return; }
    const r = this.E.init('start');
    if (r.rc) throw new UFWError(`problem running ufw-init\n${r.out}`);
    if (!(this.defaults.loglevel in LOGLEVELS)) {
      try { this.setLoglevel('low'); } catch { throw new UFWError('Could not set LOGLEVEL'); }
    } else {
      try { this.updateLogging(this.defaults.loglevel); } catch { throw new UFWError('Could not load logging rules'); }
    }
  }
  stopFirewall() {
    if (this.dryrun) { this.io.out('> running ufw-init\n'); return; }
    const r = this.E.init('force-stop');
    if (r.rc) throw new UFWError(`problem running ufw-init\n${r.out}`);
  }
  setDefaultPolicy(policy, direction) {
    if (!this.dryrun) {
      if (!['allow', 'deny', 'reject'].includes(policy)) throw new UFWError(`Unsupported policy '${policy}'`);
      if (!['incoming', 'outgoing', 'routed'].includes(direction)) throw new UFWError(`Unsupported policy for direction '${direction}'`);
      const chain = direction === 'outgoing' ? 'OUTPUT' : direction === 'routed' ? 'FORWARD' : 'INPUT';
      const [val, oldS, newS] = policy === 'allow' ? ['"ACCEPT"', 'UFW BLOCK', 'UFW ALLOW'] : policy === 'reject' ? ['"REJECT"', 'UFW ALLOW', 'UFW BLOCK'] : ['"DROP"', 'UFW ALLOW', 'UFW BLOCK'];
      this.setDefault(this.files.defaults, `DEFAULT_${chain}_POLICY`, val);
      // after*.rules 裡「UFW BLOCK」與「UFW ALLOW」互換（安裝的檔案裡沒有這兩個字）
      for (const f of [this.files.after_rules, this.files.after6_rules]) {
        const lines = this.file(f);
        if (!lines) throw new UFWError(`Couldn't open '${f}' for reading`);
        if (lines.some((l) => l.includes(oldS))) writeFile(this.dev, f, lines.map((l) => l.split(oldS).join(newS)), ufwFile(this.dev, f).mode);
      }
    }
    return `Default ${direction} policy changed to '${policy}'\n(be sure to update your rules accordingly)`;
  }
  getLoglevel() {
    const l = this.defaults.loglevel;
    if (!(l in LOGLEVELS)) return [-1, 'Logging: unknown'];
    return [LOGLEVELS[l], LOGLEVELS[l] === 0 ? 'Logging: off' : `Logging: on (${l})`];
  }
  setLoglevel(level) {
    if (!(level in LOGLEVELS) && level !== 'on') throw new UFWError(`Invalid log level '${level}'`);
    let nl = level;
    if (level === 'on') nl = !('loglevel' in this.defaults) || this.defaults.loglevel === 'off' ? 'low' : this.defaults.loglevel;
    this.setDefault(this.files.conf, 'LOGLEVEL', nl);
    this.updateLogging(nl);
    return nl === 'off' ? 'Logging disabled' : 'Logging enabled';
  }
  setDefaultApplicationPolicy(policy) {
    if (!this.dryrun) {
      const v = { allow: '"ACCEPT"', deny: '"DROP"', reject: '"REJECT"', skip: '"SKIP"' }[policy];
      if (!v) throw new UFWError(`Unsupported policy '${policy}'`);
      this.setDefault(this.files.defaults, 'DEFAULT_APPLICATION_POLICY', v);
    }
    return `Default application policy changed to '${policy}'`;
  }
  getRules() { return [...this.rules, ...this.rules6]; }
  rulesCount(v6) {
    const seen = new Set();
    let n = 0;
    for (const r of v6 ? this.rules6 : this.rules) {
      const t = r.dapp || r.sapp ? r.appTuple() : '';
      if (t) { if (seen.has(t)) continue; seen.add(t); }
      n++;
    }
    return n;
  }
  ruleByNumber(num) {
    const seen = new Set();
    let count = 1;
    for (const r of this.getRules()) {
      const t = r.dapp || r.sapp ? r.appTuple() : '';
      if (t) { if (seen.has(t)) continue; seen.add(t); }
      if (count === num) return r;
      count++;
    }
    return null;
  }
  findApplicationName(name) {
    if (this.profiles.has(name)) return name;
    const m = [...this.profiles.keys()].filter((n) => n.toLowerCase() === name.toLowerCase());
    if (m.length === 1) return m[0];
    throw new UFWError(m.length > 1 ? `Found multiple matches for '${name}'. Please use exact profile name` : `Could not find a profile matching '${name}'`);
  }
  findOtherPosition(position, v6) {
    if (v6 && position > this.rules6.length) throw new PyValueError();
    if (!v6 && position > this.rules.length) throw new PyValueError();
    if (position < 1) throw new PyValueError();
    const list = v6 ? this.rules6 : this.rules, seen = new Set();
    let off = 0;
    list.forEach((r, i) => {
      if (i >= position) return;
      if (r.dapp || r.sapp) { const t = r.appTuple(); if (seen.has(t)) off++; else seen.add(t); }
    });
    const mr = list[position - 1 + off].dup();
    mr.setV6(!v6);
    const other = v6 ? this.rules : this.rules6;
    for (let k = 0; k < other.length; k++) if (UFWRule.match(other[k], mr) === 0) return k + 1;
    return 0;
  }
  appRulesFromTemplate(tpl) {
    const rules = [], has = (n) => this.profiles.has(n);
    if (has(tpl.dport) && has(tpl.sport)) {
      const sports = profilePorts(this.profiles.get(tpl.sport));
      for (const i of profilePorts(this.profiles.get(tpl.dport))) {
        const tmp = tpl.dup();
        tmp.dapp = ''; tmp.setPort('any', 'src');
        let [port, proto] = parsePortProto(i);
        tmp.setProtocol(proto); tmp.setPort(port, 'dst'); tmp.dapp = tpl.dapp;
        if (tpl.dport === tpl.sport) {
          tmp.sapp = '';
          [port, proto] = parsePortProto(i);
          tmp.setProtocol(proto); tmp.setPort(port, 'src'); tmp.sapp = tpl.sapp;
          rules.push(tmp);
        } else {
          for (const j of sports) {
            const r = tmp.dup();
            r.sapp = '';
            [port, proto] = parsePortProto(j);
            r.setProtocol(proto); r.setPort(port, 'src');
            if (r.protocol === 'any') r.setProtocol(tmp.protocol);
            r.sapp = tpl.sapp;
            rules.push(r);
          }
        }
      }
    } else if (has(tpl.sport)) {
      for (const p of profilePorts(this.profiles.get(tpl.sport))) {
        const r = tpl.dup(); r.sapp = '';
        const [port, proto] = parsePortProto(p);
        r.setProtocol(proto); r.setPort(port, 'src'); r.sapp = tpl.sapp;
        rules.push(r);
      }
    } else if (has(tpl.dport)) {
      for (const p of profilePorts(this.profiles.get(tpl.dport))) {
        const r = tpl.dup(); r.dapp = '';
        const [port, proto] = parsePortProto(p);
        r.setProtocol(proto); r.setPort(port, 'dst'); r.dapp = tpl.dapp;
        rules.push(r);
      }
    }
    if (!rules.length) throw new UFWError('No rules found for application profile');
    return rules;
  }
  appRulesFromSystem(tpl, v6) {
    const norm = tpl.dup();
    norm.setV6(v6); norm.normalize();
    const t = norm.appTuple();
    return (v6 ? this.rules6 : this.rules).map((r) => { const x = r.dup(); x.normalize(); return x; }).filter((x) => x.appTuple() === t);
  }
  updateAppRule(profile) {
    const up4 = [], up6 = [];
    let last = '', updated = false, rstr = '';
    for (const r of this.getRules()) {
      if (r.dapp === profile || r.sapp === profile) {
        const t = r.appTuple();
        if (t === last) continue;
        const tpl = r.dup();
        tpl.setProtocol('any');
        if (tpl.dapp) tpl.setPort(tpl.dapp, 'dst');
        if (tpl.sapp) tpl.setPort(tpl.sapp, 'src');
        for (const nr of this.appRulesFromTemplate(tpl)) { nr.normalize(); (nr.v6 ? up6 : up4).push(nr); }
        last = t; updated = true;
      } else (r.v6 ? up6 : up4).push(r);
    }
    if (updated) {
      this.rules = up4; this.rules6 = up6;
      rstr += `Rules updated for profile '${profile}'`;
      try { this.writeRules(false); this.writeRules(true); } catch { throw new UFWError("Couldn't update application rules"); }
    }
    return [rstr, updated];
  }

  /** set_rule：改 user.rules，啟用中的話也改核心（新的 -A 加在最後；改了、插入、刪除的整份 iptables-restore） */
  setRule(rule, allowReload = true) {
    this.initcaps();
    if (rule.v6) {
      if (!this.useIpv6()) throw new UFWError('Adding IPv6 rule failed: IPv6 not enabled');
      if (rule.action === 'limit' && !this.caps.limit[6]) return `Skipping unsupported IPv6 '${rule.action}' rule`;
    } else if (rule.action === 'limit' && !this.caps.limit[4]) return `Skipping unsupported IPv4 '${rule.action}' rule`;
    if (rule.multi && rule.protocol !== 'udp' && rule.protocol !== 'tcp') throw new UFWError("Must specify 'tcp' or 'udp' with multiple ports");
    const rules = rule.v6 ? this.rules6 : this.rules;
    let position = rule.position;
    if (position < 0 || position > rules.length) throw new UFWError(`Invalid position '${position}'`);
    if (position > 0 && rule.remove) throw new UFWError('Cannot specify insert and delete');
    rule.normalize();
    const newrules = [];
    let found = false, modified = false, inserted = false, matches = 0, count = 1, last = ['', '', '', ''];
    for (const r of rules) {
      r.normalize();
      const cur = [r.dst, r.src, r.dapp, r.sapp];
      if (count === position) {
        if ((last[2] === '' && last[3] === '' && count > 1) || (cur[2] === '' && cur[3] === '') || last.join('\0') !== cur.join('\0')) {
          inserted = true;
          newrules.push(rule.dup());
          last = ['', '', '', ''];
        } else position++;
      }
      last = cur;
      count++;
      const ret = UFWRule.match(r, rule);
      if (ret < 1) matches++;
      if (ret === 0 && !found && !inserted) { found = true; if (!rule.remove) newrules.push(rule.dup()); }
      else if (ret === -2 && rule.remove && rule.comment === '') found = true;
      else if (ret < 0 && !rule.remove && !inserted) { found = true; modified = true; newrules.push(rule.dup()); }
      else newrules.push(r);
    }
    const v6s = rule.v6 ? ' (v6)' : '';
    if (inserted) { if (matches > 0) return 'Skipping inserting existing rule' + v6s; }
    else {
      if (!found && !rule.remove) newrules.push(rule.dup());
      if (!found && rule.remove && !this.dryrun) return 'Could not delete non-existent rule' + v6s;
      if (found && !rule.remove && !modified) return 'Skipping adding existing rule' + v6s;
    }
    if (rule.v6) this.rules6 = newrules; else this.rules = newrules;
    this.writeRules(rule.v6);
    let rstr = rule.v6 ? 'Rules updated (v6)' : 'Rules updated';
    if (this.isEnabled() && !this.dryrun) {
      let flag = '';
      if (modified || this.needReload(rule.v6) || inserted) {
        rstr = (inserted ? 'Rule inserted' : 'Rule updated') + v6s;
        if (allowReload) this.reloadUserRules(); else rstr += ' (skipped reloading firewall)';
      } else if (found && rule.remove) {
        flag = '-D';
        rstr = 'Rule deleted' + v6s;
        // LP: #1933117：刪除一律整份重新載入
        if (allowReload) { this.reloadUserRules(); flag = ''; } else rstr += ' (skipped reloading firewall)';
      } else if (!found && !modified && !rule.remove) { flag = '-A'; rstr = 'Rule added'; }
      if (flag) {
        const [exe, p] = rule.v6 ? ['ip6tables', 'ufw6'] : ['iptables', 'ufw'];
        if (rule.v6) rstr += ' (v6)';
        const suffix = rule.forward ? 'forward' : rule.direction === 'out' ? 'output' : 'input';
        const chain = `${p}-user-${suffix}`;
        if (this.E.run([exe, '-L', chain, '-n']).rc) throw new UFWError('Could not update running firewall');
        for (const s of this.listsFromFormatted(`${flag} ${chain} ${rule.format()}`, p, suffix)) {
          const r = this.E.run([exe, ...s]);
          if (r.rc) this.io.err(r.out + '\n'); // msg(out, sys.stderr)：印出來就繼續（UFWError 沒有 raise）
          const m = /(-A +)(ufw6?-user-[a-z-]+)(.*)/.exec(s.join(' '));
          if (flag === '-A' && m) this.E.run([exe, '-D', m[2], '-j', 'RETURN']); // 升級時留下的 RETURN（失敗沒關係）
        }
      }
    }
    return rstr;
  }

  /** get_status */
  getStatus(verbose = false, showCount = false) {
    if (this.dryrun) return '> Checking iptables\n' + (this.useIpv6() ? '> Checking ip6tables\n' : '');
    for (const d of ['input', 'output', 'forward']) {
      const r = this.E.run(['iptables', '-L', `ufw-user-${d}`, '-n']);
      if (r.rc === 1) return 'Status: inactive';
      if (r.rc) throw new UFWError(`problem running iptables: ${r.out}\n`);
      if (this.useIpv6() && this.E.run(['ip6tables', '-L', `ufw6-user-${d}`, '-n']).rc) throw new UFWError('problem running ip6tables');
    }
    let s = '', sOut = '', sRte = '', count = 1;
    const seen = new Set();
    for (const r of this.getRules()) {
      let showProto = true;
      if (!verbose && (r.dapp || r.sapp)) {
        showProto = false;
        const t = r.appTuple();
        if (seen.has(t)) continue;
        seen.add(t);
      }
      const loc = {};
      for (const L of ['dst', 'src']) {
        loc[L] = '';
        const tmp = L === 'dst' ? r.dst : r.src;
        const app = L === 'dst' ? r.dapp : r.sapp;
        let port;
        if (!verbose && app) { port = app; if (r.v6 && tmp === '::/0') port += ' (v6)'; }
        else port = L === 'dst' ? r.dport : r.sport;
        if (tmp !== '0.0.0.0/0' && tmp !== '::/0') loc[L] = tmp;
        if (port !== 'any') {
          loc[L] = loc[L] ? `${loc[L]} ${port}` : port;
          if (showProto && r.protocol !== 'any') loc[L] += '/' + r.protocol;
          if (verbose && app) { loc[L] += ` (${app}`; if (r.v6 && tmp === '::/0') loc[L] += ' (v6)'; loc[L] += ')'; }
        }
        if (port === 'any') {
          if (tmp === '0.0.0.0/0' || tmp === '::/0') {
            loc[L] = 'Anywhere';
            if (showProto && r.protocol !== 'any' && r.dst === r.src && r.dport === r.sport) loc[L] += '/' + r.protocol;
            if (tmp === '::/0') loc[L] += ' (v6)';
          } else if (showProto && r.protocol !== 'any' && r.dport === r.sport) loc[L] += '/' + r.protocol;
        } else if (r.v6 && r.src === '::/0' && r.dst === '::/0' && !loc[L].includes(' (v6)')) loc[L] += ' (v6)';
        if (r.forward) {
          if (L === 'src' && r.ifIn) loc[L] += ` on ${r.ifIn}`;
          if (L === 'dst' && r.ifOut) loc[L] += ` on ${r.ifOut}`;
        } else {
          if (L === 'dst' && r.ifIn) loc[L] += ` on ${r.ifIn}`;
          if (L === 'src' && r.ifOut) loc[L] += ` on ${r.ifOut}`;
        }
      }
      let attrib = '';
      if (r.logtype || r.direction.toLowerCase() === 'out') {
        const a = [];
        if (r.logtype) a.push(r.logtype.toLowerCase());
        if (showCount && r.direction === 'out') a.push(r.direction);
        if (a.length) attrib = ` (${a.join(', ')})`;
      }
      let line = showCount ? `[${String(count).padStart(2)}] ` : '';
      let dir = r.forward ? 'FWD' : r.direction.toUpperCase();
      if (r.direction === 'in' && !r.forward && !verbose && !showCount) dir = '';
      const comment = r.comment ? ` # ${r.getComment()}` : '';
      line += `${loc.dst.padEnd(26)} ${`${r.action.toUpperCase()} ${dir}`.padEnd(12)}${loc.src.padEnd(26)}${attrib}${comment}\n`;
      if (showCount) s += line;
      else if (r.forward) sRte += line;
      else if (r.direction === 'out') sOut += line;
      else s += line;
      count++;
    }
    if (s || sOut || sRte) {
      const fmt = (a, b, c) => `${a.padEnd(26)} ${b.padEnd(12)}${c}\n`;
      let full = '\n\n' + (showCount ? '     ' : '');
      full += fmt('To', 'Action', 'From') + (showCount ? '     ' : '') + fmt('--', '------', '----');
      if (s) full += s;
      if (s && sOut) full += '\n';
      if (sOut) full += sOut;
      if (s && sRte) full += '\n';
      if (sRte) full += sRte;
      s = full;
    }
    if (verbose) {
      const pol = `Default: ${this.policyOf()} (incoming), ${this.policyOf('output')} (outgoing), ${this.policyOf('forward', true)} (routed)`;
      const ap = this.defaults.default_application_policy;
      const app = 'New profiles: ' + (ap === 'accept' ? 'allow' : ap === 'drop' ? 'deny' : ap === 'reject' ? 'reject' : 'skip');
      return `Status: active\n${this.getLoglevel()[1]}\n${pol}\n${app}${s}`;
    }
    return `Status: active${s}`;
  }
  /** get_running_raw：show raw / builtins / before-rules / user-rules / after-rules / logging-rules */
  getRunningRaw(type) {
    if (this.dryrun) return '> Checking raw iptables\n> Checking raw ip6tables\n';
    this.initcaps();
    const args = ['-n', '-v', '-x', '-L'];
    let items = [], items6 = [];
    if (type === 'raw') { args.push('-t'); items = ['filter', 'nat', 'mangle', 'raw']; items6 = ['filter', 'mangle', 'raw']; }
    else if (type === 'builtins') {
      for (const c of ['INPUT', 'FORWARD', 'OUTPUT']) { items.push('filter:' + c); items6.push('filter:' + c); }
      for (const c of ['PREROUTING', 'INPUT', 'FORWARD', 'OUTPUT', 'POSTROUTING']) { items.push('mangle:' + c); items6.push('mangle:' + c); }
      for (const c of ['PREROUTING', 'OUTPUT']) { items.push('raw:' + c); items6.push('raw:' + c); }
      for (const c of ['PREROUTING', 'POSTROUTING', 'OUTPUT']) items.push('nat:' + c);
    } else if (type === 'before' || type === 'after') {
      for (const b of ['input', 'forward', 'output']) { items.push(`ufw-${type}-${b}`); items6.push(`ufw6-${type}-${b}`); }
    } else if (type === 'user') {
      for (const b of ['input', 'forward', 'output']) { items.push(`ufw-user-${b}`); items6.push(`ufw6-user-${b}`); }
      if (this.caps.limit[4]) items.push('ufw-user-limit-accept', 'ufw-user-limit');
      if (this.caps.limit[6]) items6.push('ufw6-user-limit-accept', 'ufw6-user-limit');
    } else if (type === 'logging') {
      for (const b of ['input', 'forward', 'output']) {
        items.push(`ufw-before-logging-${b}`); items6.push(`ufw6-before-logging-${b}`);
        items.push(`ufw-user-logging-${b}`); items6.push(`ufw6-user-logging-${b}`);
        items.push(`ufw-after-logging-${b}`); items6.push(`ufw6-after-logging-${b}`);
      }
      items.push('ufw-logging-allow', 'ufw-logging-deny'); items6.push('ufw6-logging-allow', 'ufw6-logging-deny');
    }
    let out = `IPV4 (${type}):\n`;
    const one = (exe, i) => {
      let r;
      if (i.includes(':')) { const [t, c] = i.split(':'); out += `(${t}) `; r = this.E.run(['iptables', ...args, c, '-t', t]); } // IPv6 的也是 iptables（原始碼的錯）
      else r = this.E.run([exe, ...args, i]);
      out += r.out;
      if (type !== 'raw') out += '\n';
      if (r.rc) throw new UFWError(out);
    };
    for (const i of items) one('iptables', i);
    if (type === 'raw' || this.useIpv6()) { out += '\n\nIPV6:\n'; for (const i of items6) one('ip6tables', i); }
    return out;
  }
  /** reset：六個 *.rules 改名成 檔名.時間，換回 /usr/share/ufw/iptables 的原始檔 */
  reset() {
    let res = '';
    const all = Object.values(this.files).filter((f) => f.endsWith('.rules'));
    for (const f of all) {
      const fn = SHARE + f.split('/').pop();
      if (!ufwFile(this.dev, fn)) throw new UFWError(`Could not find '${fn}'. Aborting`);
    }
    const ext = this.E.stamp();
    for (const f of all) if (ufwFile(this.dev, `${f}.${ext}`)) throw new UFWError(`'${f}.${ext}' already exists. Aborting`);
    for (const f of all) {
      const old = ufwFile(this.dev, f);
      res += `Backing up '${f.split('/').pop()}' to '${f}.${ext}'\n`;
      writeFile(this.dev, `${f}.${ext}`, old.lines, old.mode);
      removeFile(this.dev, f);
    }
    for (const f of all) {
      const mode = ufwFile(this.dev, `${f}.${ext}`).mode; // shutil.copymode
      writeFile(this.dev, f, ufwFile(this.dev, SHARE + f.split('/').pop()).lines, mode);
      if (mode & 0o002) res += `WARN: '${f}' is world writable`;
      else if (mode & 0o004) res += `WARN: '${f}' is world readable`;
    }
    return res;
  }
}

/**
 * frontend.get_show_listening：/proc/net/tcp、udp（與 tcp6、udp6）裡在聽的 socket，和可能影響它們的進來的規則。
 * L = { socks: [{ proto: 'tcp'|'tcp6'|'udp'|'udp6', addr, port, exe }]（照 /proc/net 的順序）,
 *       ifs: [{ name, v4: 主要的 IPv4 位址或 null, v6: [{ ip, bits }]（/proc/net/if_inet6 的順序） }]（/proc/net/dev 的順序） }
 */
function showListening(b, L) {
  if (!L) throw new UFWError('Could not get listening status');
  // util.get_ip_from_if：IPv4 是 SIOCGIFADDR（主要的位址）；IPv6 讀 /proc/net/if_inet6，那張網路卡的最後一筆（前置長度不是 128 的帶 /長度）
  const ifAddr = (name, v6) => {
    const i = L.ifs.find((x) => x.name === name);
    if (!i) return null;
    if (!v6) return i.v4 ? normalizeAddress(i.v4, false)[0] : null;
    let a = null;
    for (const x of i.v6) a = x.bits === 128 ? x.ip : `${x.ip}/${x.bits}`;
    return a == null ? null : normalizeAddress(a, true)[0];
  };
  // util.get_if_from_ip：IPv4 照 /proc/net/dev 一張一張問位址（一樣的才算）；IPv6 是「在那個網段裡」（/128 的永遠不符合：沒有 /）
  const ifOf = (addr) => {
    if (validAddress6(addr)) {
      for (const i of L.ifs) for (const x of i.v6) if (x.bits !== 128 && inNetwork(addr, `${x.ip}/${x.bits}`, true)) return i.name;
      return '';
    }
    if (!validAddress4(addr)) return '';
    const i = L.ifs.find((x) => x.v4 === addr);
    return i ? i.name : '';
  };
  const d = {};
  for (const x of L.socks) ((d[x.proto] ||= {})[String(x.port)] ||= []).push(x);
  const rules = b.getRules();
  let res = '';
  for (const proto of Object.keys(d).sort()) {
    if (!b.useIpv6() && (proto === 'tcp6' || proto === 'udp6')) continue;
    res += `${proto}:\n`;
    for (const port of Object.keys(d[proto]).sort()) {
      for (const item of d[proto][port]) {
        let addr = item.addr, ifname = '';
        if (addr.startsWith('127.') || addr.startsWith('::1')) continue;
        res += `  ${port} `;
        if (addr === '0.0.0.0' || addr === '::') { res += '* '; addr += '/0'; }
        else { res += `${addr} `; ifname = ifOf(addr); }
        res += `(${item.exe})`;
        // 當成一條進來的規則，跟現有的規則比對（出去的、轉送的不比）
        const rule = new UFWRule('allow', proto.slice(0, 3), port, addr, 'any', '0.0.0.0/0', 'in', false);
        rule.setV6(proto.endsWith('6'));
        if (ifname) rule.setInterface('in', ifname);
        rule.normalize();
        const matching = [];
        rules.forEach((r, k) => { if (UFWRule.fuzzyDstMatch(rule, r, ifAddr) < 1) matching.push(k + 1); });
        if (matching.length) {
          res += '\n';
          for (const i of matching) res += `   [${String(i).padStart(2)}] ${getCommand(rules[i - 1])}\n`;
        }
        res += '\n';
      }
    }
  }
  return res;
}

// ───────────── frontend.py ─────────────
class Frontend {
  constructor(E) { this.E = E; this.b = new Backend(E); this.io = E.io; }
  setEnabled(enabled) {
    const b = this.b, changed = enabled !== b.isEnabled();
    if (changed) b.setDefault(b.files.conf, 'ENABLED', enabled ? 'yes' : 'no');
    if (enabled) {
      let err = '';
      try { b.startFirewall(); } catch (e) { if (!(e instanceof UFWError)) throw e; if (changed) err = e.value; }
      if (err) { b.setDefault(b.files.conf, 'ENABLED', 'no'); throw new UFWError(err); }
      return 'Firewall is active and enabled on system startup';
    }
    b.stopFirewall();
    return 'Firewall stopped and disabled on system startup';
  }
  setDefaultPolicy(policy, direction) {
    const res = this.b.setDefaultPolicy(policy, direction);
    if (this.b.isEnabled()) { this.b.stopFirewall(); this.b.startFirewall(); }
    return res;
  }
  showAdded() {
    const rules = this.b.getRules();
    let out = "Added user rules (see 'ufw status' for running firewall):";
    if (!rules.length) return out + '\n(None)';
    const added = [];
    for (const r of rules) {
      const s = r.forward ? `route ${getCommand(r)}` : getCommand(r);
      if (added.includes(s)) continue;
      added.push(s);
      out += `\nufw ${s}`;
    }
    return out;
  }
  setRule(rule, ipv) {
    const b = this.b;
    let res = '', errMsg = '', tmp = '', rules = [];
    if (!rule.dapp && !rule.sapp) rules.push(rule);
    else if (rule.remove) {
      let tr;
      if (ipv === 'v4') tr = b.appRulesFromSystem(rule, false);
      else if (ipv === 'v6') tr = b.appRulesFromSystem(rule, true);
      else if (ipv === 'both') {
        tr = b.appRulesFromSystem(rule, false);
        const tr6 = b.appRulesFromSystem(rule, true);
        // Python 在走訪 tmprules 的時候往它後面加東西：加進來的也會被走到
        for (let i = 0; i < tr.length; i++) {
          const x = tr[i];
          for (const y of tr6) {
            const prev = y.v6;
            y.v6 = false;
            if (!UFWRule.match(x, y)) { y.v6 = prev; tr.push(y); }
          }
          if (tr.length > 1000) break;
        }
      } else throw new UFWError(`Invalid IP version '${ipv}'`);
      if (!tr.length && !b.dryrun) {
        const m = 'Could not delete non-existent rule';
        return ipv === 'v4' ? m : ipv === 'v6' ? m + ' (v6)' : `${m}\n${m} (v6)`;
      }
      for (const t of tr) { const r = t.dup(); r.remove = rule.remove; r.setAction(rule.action); r.setLogtype(rule.logtype); rules.push(r); }
    } else {
      rules = b.appRulesFromTemplate(rule);
      if (rule.position !== 0) rules.reverse();
    }
    let count = 0, setError = false, warned = false;
    let posErr = "Invalid position '";
    let n4 = b.rulesCount(false);
    const n6 = b.rulesCount(true);
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      count = i;
      if (r.position > n4 + n6) { posErr += r.position + "'"; throw new UFWError(posErr); }
      try {
        if (b.useIpv6()) {
          if (ipv === 'v4') {
            if (r.position === -1) r.setPosition(count === 0 && n4 === 0 ? 0 : 1);
            else if (r.position > n4) { posErr += r.position + "'"; throw new UFWError(posErr); }
            r.setV6(false);
            tmp = b.setRule(r);
          } else if (ipv === 'v6') {
            if (r.position === -1) r.setPosition(count === 0 && n6 === 0 ? 0 : 1);
            else if (r.position > n4) r.setPosition(r.position - n4);
            else if (r.position !== 0 && r.position <= n4) { posErr += r.position + "'"; throw new UFWError(posErr); }
            r.setV6(true);
            tmp = b.setRule(r);
          } else if (ipv === 'both') {
            const userPos = r.position;
            r.setV6(false);
            if (userPos === -1) r.setPosition(count === 0 && n4 === 0 ? 0 : 1);
            else if (!r.remove && userPos > n4) {
              const p = b.findOtherPosition(userPos - n4 + count, true);
              r.setPosition(p > 0 ? p : 0);
            }
            tmp = b.setRule(r);
            if (!r.remove && userPos > 0) { n4 = b.rulesCount(false); r.setPosition(userPos + 1); }
            r.setV6(true);
            if (userPos === -1) r.setPosition(count === 0 && n6 === 0 ? 0 : 1);
            else if (!r.remove && r.position > 0 && r.position <= n4) {
              const p = b.findOtherPosition(r.position, false);
              r.setPosition(p > 0 ? p - count : 0);
            }
            if (tmp !== '') tmp += '\n';
            if (!r.remove && r.position > n4 && userPos !== -1) r.setPosition(r.position - n4);
            tmp += b.setRule(r);
          } else throw new UFWError(`Invalid IP version '${ipv}'`);
        } else {
          if (r.position === -1) r.setPosition(count === 0 && n4 === 0 ? 0 : 1);
          if (ipv === 'v4' || ipv === 'both') { r.setV6(false); tmp = b.setRule(r); }
          else if (ipv === 'v6') throw new UFWError('IPv6 support not enabled');
          else throw new UFWError(`Invalid IP version '${ipv}'`);
        }
      } catch (e) {
        if (!(e instanceof UFWError)) throw e;
        errMsg = e.value; setError = true;
        break;
      }
      if (r.updated && !warned) { warned = true; this.E.warn('Rule changed after normalization'); } // warnings.warn：同一個地方只印一次
    }
    if (!setError) return res + tmp;
    if (rules.length === 1) throw new UFWError(errMsg);
    let undoErr = false;
    for (let j = count; j >= 0; j--) {
      if (count > 0 && rules[j]) {
        const bo = rules[j].dup();
        bo.remove = true;
        try { this.setRule(bo, ipv); } catch { undoErr = true; this.E.warn(`Could not back out rule '${rules[count].format()}'`); }
      }
    }
    errMsg += '\nError applying application rules.' + (undoErr ? ' Some rules could not be unapplied.' : ' Attempted rules successfully unapplied.');
    throw new UFWError(errMsg);
  }
  deleteRule(number, force) {
    const n = /^\s*[+-]?\d+\s*$/.test(String(number)) ? +number : null;
    if (n == null) throw new UFWError(`Could not find rule '${number}'`);
    const rules = this.b.getRules();
    if (n <= 0 || n > rules.length) throw new UFWError(`Could not find rule '${n}'`);
    const rule = this.b.ruleByNumber(n);
    if (!rule) throw new UFWError(`Could not find rule '${n}'`);
    rule.remove = true;
    const ipv = rule.v6 ? 'v6' : 'v4';
    if (!force) {
      const rstr = rule.forward ? `route ${getCommand(rule)}` : getCommand(rule);
      const ans = this.E.ask(`Deleting:\n ${rstr}\nProceed with operation (y|n)? `);
      if (ans !== 'y' && ans !== 'yes') return 'Aborted';
    }
    return this.setRule(rule, ipv);
  }
  doAction(action, rule, ipv, force = false) {
    const b = this.b;
    if (action.startsWith('logging-on')) { const t = action.split('_'); return b.setLoglevel(t.length > 1 ? t[1] : 'on'); }
    if (action === 'logging-off') return b.setLoglevel('off');
    if (action.startsWith('default-')) {
      const t = action.split('-');
      if (t.length !== 3) throw new UFWError('Unsupported default policy');
      return this.setDefaultPolicy(t[1], t[2]);
    }
    if (action === 'reset') return this.reset(force);
    if (action === 'status') return b.getStatus();
    if (action === 'status-verbose') return b.getStatus(true);
    if (action.startsWith('show')) {
      const t = action.split('-')[1];
      if (t === 'listening') return this.E.listening(b);
      if (t === 'added') return this.showAdded();
      return b.getRunningRaw(t);
    }
    if (action === 'status-numbered') return b.getStatus(false, true);
    if (action === 'enable') return this.setEnabled(true);
    if (action === 'disable') return this.setEnabled(false);
    if (action === 'reload') {
      if (!b.isEnabled()) return 'Firewall not enabled (skipping reload)';
      this.setEnabled(false); this.setEnabled(true);
      return 'Firewall reloaded';
    }
    if (action.startsWith('delete-')) return this.deleteRule(action.split('-')[1], force);
    if (['allow', 'deny', 'reject', 'limit'].includes(action)) {
      for (const k of ['dapp', 'sapp']) {
        if (!rule[k]) continue;
        try {
          const t = b.findApplicationName(rule[k]);
          if (t !== rule[k]) { rule[k] = t; rule.setPort(t, 'dst'); } // sapp 也是 set_port(tmp, "dst")（原始碼的錯）
        } catch (e) {
          if (!(e instanceof UFWError)) throw e;
          if (!rule.remove) throw e;
          if (!validProfileName(rule[k])) throw new UFWError('Invalid profile name');
        }
      }
      return this.setRule(rule, ipv);
    }
    throw new UFWError(`Unsupported action '${action}'`);
  }
  appList() { return 'Available applications:' + [...this.b.profiles.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((n) => `\n  ${n}`).join(''); }
  appInfo(pname) {
    let names;
    if (pname === 'all') names = [...this.b.profiles.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    else { if (!validProfileName(pname)) throw new UFWError('Invalid profile name'); names = [pname]; }
    let s = '';
    for (const name of names) {
      const p = this.b.profiles.get(name);
      if (!p) throw new UFWError(`Could not find profile '${name}'`);
      s += `Profile: ${name}\nTitle: ${p.title || ''}\nDescription: ${p.description || ''}\n\n`;
      const ports = profilePorts(p);
      s += ports.length > 1 || ports[0].includes(',') ? 'Ports:' : 'Port:';
      for (const x of ports) s += `\n  ${x}`;
      if (name !== names[names.length - 1]) s += '\n\n--\n\n';
    }
    return wrapText(s);
  }
  appUpdate(profile) {
    let rstr = '', trigger = false;
    if (profile === 'all') {
      for (const p of [...this.b.profiles.keys()].sort()) {
        let [t, found] = this.b.updateAppRule(p);
        if (found) { if (t) t += '\n'; rstr += t; trigger = found; }
      }
    } else { [rstr, trigger] = this.b.updateAppRule(profile); if (rstr) rstr += '\n'; }
    if (trigger && this.b.isEnabled()) { this.b.reloadUserRules(); rstr += 'Firewall reloaded'; } // under_ssh 是假的：主控台登入
    return rstr;
  }
  appAdd(profile) {
    if (profile === 'all') throw new UFWError("Cannot specify 'all' with '--add-new'");
    const d = this.b.defaults.default_application_policy;
    if (d === 'skip') return '';
    const policy = { accept: 'allow', drop: 'deny', reject: 'reject' }[d];
    if (!policy) throw new UFWError(`Unknown policy '${d}'`);
    const pr = parseCommand(['ufw', ...(this.b.dryrun ? ['--dry-run'] : []), policy, profile]);
    return pr.data.rule ? this.doAction(pr.action, pr.data.rule, pr.data.iptype) : this.doAction(pr.action, '', '');
  }
  doAppAction(action, profile) {
    if (action.startsWith('default-')) return this.b.setDefaultApplicationPolicy(action.slice(8));
    if (action === 'list') return this.appList();
    if (action === 'info') return this.appInfo(profile);
    if (action === 'update' || action === 'update-with-new') {
      let s1 = this.appUpdate(profile);
      const s2 = action === 'update-with-new' ? this.appAdd(profile) : '';
      if (s1 && s2) s1 += '\n';
      return s1 + s2;
    }
    throw new UFWError(`Unsupported action '${action}'`);
  }
  reset(force) {
    if (!force) {
      const ans = this.E.ask(wrapText('Resetting all rules to installed defaults. Proceed with operation (y|n)? '));
      if (ans !== 'y' && ans !== 'yes') return 'Aborted';
    }
    if (this.b.isEnabled()) this.setEnabled(false);
    return this.b.reset();
  }
}

// ───────────── /usr/sbin/ufw ─────────────
const RAND = 'abcdefghijklmnopqrstuvwxyz0123456789_';
/**
 * ufw 指令。ctx = { dev, state, root, stdin（管線、< 檔案的那幾行，沒有是 null）, answer（終端機上回答的問題，沒有是 undefined）,
 * stamp() → 'YYYYmmdd_HHMMSS'（主機的時間）, listen() → show listening 要的 socket 與網路卡（見 showListening） }。
 * 回傳 { lines: [{ t, e }], code, changed, ask }：ask 是還在等回答的問題（{ prompt }，終端機下一行輸入是回答）
 */
export function ufwMain(argv0, ctx) {
  const io = new Out(), dev = ctx.dev;
  let changed = false, skip = 0;
  const run = (argv, stdin = null, pass = false) => {
    const r = xtablesRun(argv, { dev, state: ctx.state, root: true, ctime: () => 'Thu Jan  1 00:00:00 1970', rname: () => null, fwd: () => [], readFile: () => ({ err: 'No such file or directory' }), writeFile: () => 'Permission denied', stdin });
    if (r.changed) changed = true;
    const lines = r.lines.filter((l) => !l.h);
    if (pass) { for (const l of lines) (l.e ? io.err : io.out).call(io, l.t + '\n'); return { rc: r.code, out: '' }; }
    return { rc: r.code, out: lines.map((l) => l.t + '\n').join('') };
  };
  const E = {
    dev, io, root: !!ctx.root, run,
    warn: (m) => io.err(`WARN: ${m}\n`),
    rand: () => { let s = ''; for (let k = 0; k < 8; k++) s += RAND[Math.floor(Math.random() * RAND.length)]; return s; },
    stamp: ctx.stamp || (() => '19700101_000000'),
    forwarding: () => !!dev.docker, // dockerd 打開 net.ipv4.ip_forward
    init: (cmd) => ufwInit({ run, file: (p) => { const f = ufwFile(dev, p); return f ? f.lines : null; } }, cmd),
    listening: (b) => showListening(b, ctx.listen ? ctx.listen() : null),
    ask: (prompt) => {
      io.out(prompt);
      if (ctx.stdin) return (ctx.stdin[0] || '').toLowerCase().trim(); // sys.stdin.readline()
      if (ctx.answer === undefined) throw new Ask(io.po);
      skip = io.lines.length; // 問題以前的已經印過了
      io.out(ctx.answer + '\n');
      return ctx.answer.toLowerCase().trim();
    },
  };
  let code = 0;
  try {
    code = mainBody(argv0, E, ctx);
  } catch (e) {
    if (e instanceof Ask) { const lines = io.lines.slice(); return { lines, code: null, changed, ask: { prompt: e.prompt } }; }
    if (e instanceof UFWError) { io.err(`ERROR: ${e.value}\n`); code = 1; } else throw e;
  }
  io.end();
  return { lines: io.lines.slice(skip), code, changed, ask: null };
}
function mainBody(argv0, E, ctx) {
  const io = E.io;
  const args = [];
  for (const a of argv0) {
    if (a.startsWith('--rootdir=') || a.startsWith('--datadir=')) {
      if (a.split('=').length !== 2) throw new UFWError(`${a.slice(0, 9)} is empty`);
      io.hint('這個模擬沒有做 --rootdir、--datadir（給測試用的另一套設定目錄）：照預設的 /etc/ufw');
      continue;
    }
    args.push(a);
  }
  let idx = 1;
  if (args.length > 1 && args[1].toLowerCase() === '--dry-run') idx++;
  const appAction = args.length > idx && args[idx].toLowerCase() === 'app';
  let pr;
  try { pr = parseCommand(args); }
  catch (e) {
    if (e instanceof PyValueError) { io.err(e.message === 'not enough args' ? 'ERROR: not enough args\n' : 'ERROR: Invalid syntax\n'); io.out(HELP + '\n'); return 1; }
    if (e instanceof PyIndexError) { io.err('ERROR: Invalid syntax\n'); io.err(traceback(args.some((a) => a.toLowerCase() === 'route') ? 'route' : '')); return 1; }
    throw e;
  }
  if (['help', '--help', '-h'].includes(pr.action)) { io.out(HELP + '\n'); return 0; }
  if (pr.action === 'version' || pr.action === '--version') { io.out(`ufw ${UFW_VERSION}\nCopyright 2008-2023 Canonical Ltd.\n`); return 0; }
  E.dryrun = pr.dryrun;
  const ui = new Frontend(E);
  let res = '';
  if (appAction && pr.data.type === 'app') res = ui.doAppAction(pr.action, pr.data.name);
  else {
    // enable 在 ssh 底下會先問「Command may disrupt existing ssh connections」：這個模擬的終端機是主控台（tty1），不是 ssh
    res = pr.data.rule ? ui.doAction(pr.action, pr.data.rule, pr.data.iptype, pr.force) : ui.doAction(pr.action, '', '', pr.force);
  }
  if (res !== '') io.out(res + '\n');
  void ctx;
  return 0;
}

// ───────────── 開機：ufw.service ─────────────
/** systemd 開機時跑 /lib/ufw/ufw-init start quiet（Before=network-pre.target）：ENABLED=yes 才載入 */
function bootHook(dev, nf) {
  if (!dev.ufw) return;
  const tmp = { id: dev.id, kind: 'host', ifaces: dev.ifaces, netfilter: nf };
  const run = (argv, stdin = null) => {
    const r = xtablesRun(argv, { dev: tmp, state: null, root: true, ctime: () => '', rname: () => null, fwd: () => [], readFile: () => ({ err: 'No such file or directory' }), writeFile: () => 'Permission denied', stdin });
    return { rc: r.code, out: r.lines.filter((l) => !l.h).map((l) => l.t + '\n').join('') };
  };
  ufwInit({ run, file: (p) => { const f = ufwFile(dev, p); return f ? f.lines : null; } }, 'start', true);
  Object.assign(nf, tmp.netfilter);
}
addBootHook(bootHook, (dev) => (dev.ufw ? dev.ufw.v : null));

/** ufw 是不是啟用的（ufw.conf 的 ENABLED=yes）：遊戲的提示、systemctl 用 */
export function ufwEnabled(dev) {
  const f = ufwFile(dev, FILES.conf);
  return !!f && shSource(f.lines).ENABLED === 'yes';
}

/**
 * 從外面連進來的新連線（任何來源）到這個埠，ufw 現在放不放行：沒有啟用是 null。
 * 照 show listening 的比法（fuzzy_dst_match）找第一條只看目的地的規則（指定來源、介面的不算），沒有就看 Default 的 incoming
 */
export function ufwPortOpen(dev, port, proto = 'tcp') {
  if (!ufwEnabled(dev)) return null;
  let b;
  try { b = new Backend({ dev, io: new Out(), root: true, dryrun: true, warn: () => {}, run: () => ({ rc: 0, out: '' }) }); } catch { return null; }
  const x = new UFWRule('allow', proto, String(port), '0.0.0.0/0');
  x.normalize();
  const r = b.rules.find((y) => y.src === '0.0.0.0/0' && y.sport === 'any' && UFWRule.fuzzyDstMatch(x, y, () => null) < 1);
  if (r) return r.action === 'allow' || r.action === 'limit';
  return b.defaults.default_input_policy === 'accept';
}
