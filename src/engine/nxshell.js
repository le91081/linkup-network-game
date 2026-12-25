// NX-OS 底下的 Linux：Bash（feature bash-shell → run bash）、guest shell（guestshell）、設備上的 Python（python bootflash:x.py），
// 以及它們和排程共用的「不互動地執行一串 NX-OS 指令」（cliBatch：vsh -c、dohost、Python 的 cli()、scheduler 的工作）。
//
// 照 Cisco Nexus 9000 NX-OS Programmability Guide 10.1(x) 的 Bash、Guest Shell、Python API 三章：
//   Bash          交換器自己的 Linux。帳號要是 network-admin 或 dev-ops；家目錄是 /bootflash/home/<帳號>。
//                 sudo su 變成 root（文件特別提醒不要用 sudo su -，會卡住）；vsh -c "…" 執行 NX-OS 的指令，改設定要 root（sudo vsh -c）
//   Guest shell   獨立的 LXC 容器（自己的 rootfs、自己的 user namespace，CPU / 記憶體 / 磁碟有上限）：裡面的 root 不是交換器的 root，
//                 可以用 pip、dnf 裝東西。dohost "…" 執行 NX-OS 的指令，chvrf <VRF> <指令> 換 VRF，/bootflash 看得到
//   Python        python bootflash:x.py [參數…]；cli 模組的 cli() 回傳文字、clid() 回傳 JSON 字串、clip() 直接印出來（python.js）
// 設定：d.features['bash-shell']；d.gshell = { off: true }（guestshell disable）或 { gone: true }（destroy），不寫就是 Activated（記憶體 4 GB 以上自動啟用）
// 工作階段：S.sh = { kind: 'bash' | 'gsh', root, cwd }；S.vars 是 cli var name 訂的變數。檔案：/bootflash 就是 d.flash.files
// 沒有做的：互動式的 python、vi、改 Linux 的介面與路由（ip link set…）、dnf。
import { isNexus } from './mtu.js';
import { ensureFlash, flashFree, md5Of } from './files.js';
import { fmtIp, parseIp } from './ip.js';
import { transact, recompute } from './sim.js';
import { showLines } from './automation.js';
import { hostName } from './ios.js';
import { cmdFailed, localMs, nxDate, nxExpand, nxSplit, nxStamp, setSchedRunner } from './nxsched.js';

const BAD = "% Invalid command at '^' marker.";
let pyRun = null;
/** python.js 載入時交進來：(state, devId, file, src, { args, user, priv }) → { lines: [{ t, c }], rc, secs } */
export const setNxPython = (fn) => { pyRun = fn; };
let mkSess = null;
/** ios.js 載入時交進來：(state, d, { user, priv, line }) → 一個新的 CLI 工作階段 */
export const setNxSession = (fn) => { mkSess = fn; };

/** 文字檔（腳本、輸出導向的檔案） */
export const textFile = (lines, t = 0) => ({ size: lines.join('\n').length + 1, md5: md5Of(lines.join('\n')), kind: 'text', lines: lines.slice(), t });
const fileLines = (f) => (f.kind === 'text' || f.kind === 'config' ? f.lines || [] : null);
/** bootflash 上的 Python 腳本：給「Python」分頁用，介面和工作站的 d.py 一樣（files、main、orig、last） */
export function nxPyStore(d) {
  if (!isNexus(d) || !d.flash) return null;
  const names = Object.keys(d.flash.files).filter((n) => /\.py$/.test(n));
  if (!names.length) return null;
  const files = {};
  for (const n of names) {
    Object.defineProperty(files, n, { enumerable: true, get: () => d.flash.files[n].lines.join('\n') + '\n', set: (v) => { d.flash.files[n] = { ...textFile(String(v).replace(/\r/g, '').replace(/\n$/, '').split('\n'), d.flash.files[n].t), orig: d.flash.files[n].orig }; } });
  }
  return { box: true, main: names[0], files, orig: Object.fromEntries(names.filter((n) => d.flash.files[n].orig).map((n) => [n, d.flash.files[n].orig.join('\n') + '\n'])),
    get last() { return d.flash.pyLast || null; }, set last(v) { d.flash.pyLast = v; } };
}
/** 關卡用：把一支腳本放上 bootflash（orig 是「還原成原本的內容」用的） */
export function putScript(d, name, src) {
  ensureFlash(d);
  const lines = src.replace(/\n$/, '').split('\n');
  d.flash.files[name] = { ...textFile(lines, -1), orig: lines };
}

// ───────────────────────── 不互動地執行一串 NX-OS 指令 ─────────────────────────

const SHOWISH = /^(sho?w?|ping6?|tracer?o?u?t?e?6?)\b/i;
/**
 * 在一個新的工作階段裡照順序執行 cmds。echo：先印出那一行（排程的紀錄檔是 `指令`）。
 * 沒有人可以回答問題：指令停下來問的時候算失敗，問題也印出來。回傳 { out, ok, failed: [指令], secs, changed }
 */
export function cliBatch(state, d, cmds, { user = 'admin', priv = 15, line = 'vsh', echo = false, vars = {}, when = null, stop = false } = {}) {
  const S = mkSess(state, d, { user, priv, line });
  const V = { SWITCHNAME: hostName(d), TIMESTAMP: nxStamp(when ?? localMs(state, d)), ...vars };
  const out = [], failed = [];
  let secs = 0, changed = false, dirty = false;
  // 改了設定之後要看狀態：先重新算一次
  const fresh = () => { if (dirty) { dirty = false; recompute(state); } };
  for (const raw of cmds) {
    const c = nxExpand(raw, V);
    if (echo) out.push('`' + c + '`');
    const v = /^cli\s+var\s+name\s+([\w.-]+)\s+(.+)$/i.exec(c);
    if (v) { V[v[1]] = v[2].trim(); continue; }
    let lines, rc = 0;
    if (SHOWISH.test(c)) { fresh(); lines = showLines(state, d.id, S, c) || S.exec(c).out; } else {
      if (/^python/i.test(c)) fresh();
      const r = S.exec(c);
      lines = r.pass ? showLines(state, d.id, S, r.doLine || c) || r.out : r.out;
      secs += r.wait || 0;
      rc = r.rc || 0;
      if (r.changed) changed = dirty = true;
    }
    const asking = !!S.pending;
    out.push(...lines.map((l) => String(l)));
    if (asking) {
      const q = S.prompt();
      if (q) out.push(q);
      out.push('（這個指令停下來等人回答，可是這裡沒有人：不互動的執行（scheduler、vsh -c、Python 的 cli()）要把每一項都寫在指令裡）');
      S.abort();
    }
    if (rc || cmdFailed(c, lines, asking)) { failed.push(c); if (stop) break; }
  }
  fresh();
  return { out, ok: !failed.length, failed, secs, changed };
}

// 排程的工作：每一個指令先印出來（紀錄檔裡用反引號包起來），變數的時間是這一次該執行的時間
setSchedRunner((state, d, user, cmds, when) => cliBatch(state, d, cmds, { user, line: 'scheduler', echo: true, when }));

// ───────────────────────── 特權模式的指令 ─────────────────────────

/** 給 ios.js 用：特權模式的 run bash、guestshell、python、source、cli var、sleep、clear scheduler logfile，與殼裡面的每一行 */
export function nxShell({ S, dev, getState, who }) {
  const user = () => (who && who.user && who.user !== '(line)' ? who.user : 'admin');
  const res = (out, changed, extra) => ({ out, changed: !!changed, ...extra });
  const enter = (kind, root = false) => { S.sh = { kind, root, top: root, cwd: kind === 'bash' ? `/bootflash/home/${user()}` : '~' }; };
  const gs = () => { const g = dev().gshell || {}; return g.gone ? 'none' : g.off ? 'Deactivated' : 'Activated'; };

  function runPy(file, args, out) {
    const d = dev(), st = getState();
    ensureFlash(d);
    const name = String(file).replace(/^bootflash:\/*/i, '').replace(/^\/bootflash\//, '').replace(/^\/+/, ''), f = d.flash.files[name];
    if (!f) { out.push(`python3: can't open file '/bootflash/${name}': [Errno 2] No such file or directory`, '（dir bootflash: 看看有哪些檔案）'); return res(out, false, { rc: 2 }); }
    if (!fileLines(f)) { out.push(`  File "/bootflash/${name}", line 1`, 'SyntaxError: source code cannot contain null bytes', `（${name} 不是文字檔）`); return res(out, false, { rc: 1 }); }
    if (!pyRun) { out.push('（這裡沒有載入 Python）'); return res(out, false, { rc: 1 }); }
    const r = pyRun(st, d.id, name, fileLines(f).join('\n') + '\n', { args, user: user(), priv: S.priv });
    out.push(...r.lines.map((l) => (l.c === 'hint' ? `（${l.t}）` : l.t)));
    return res(out, r.changed, { rc: r.rc, wait: Math.ceil(r.secs || 0) });
  }

  /** 不是這裡的指令回傳 null */
  function exec(tok, text, out) {
    const d = dev(), t0 = tok[0].toLowerCase(), t1 = (tok[1] || '').toLowerCase();
    if (!isNexus(d)) return null;
    if (t0 === 'cli' && t1 === 'var' && (tok[2] || '').toLowerCase() === 'name' && tok[4]) { (S.vars ||= {})[tok[3]] = tok.slice(4).join(' '); return res(out); }
    if (t0 === 'terminal' && t1 === 'dont-ask') { S.dontAsk = true; return res(out); }
    if (t0 === 'sleep' && /^\d+$/.test(tok[1] || '')) return res(out, false, { wait: +tok[1] });
    if (t0 === 'clear' && t1 === 'scheduler' && (tok[2] || '').toLowerCase() === 'logfile') { const r = ((getState().dyn || {}).sched || {})[d.id]; if (r) r.log = []; return res(out, true); }
    if (t0 === 'python' || t0 === 'python3') {
      if (!tok[1]) { out.push('Python 3.7.3 (default)', 'Type "help", "copyright", "credits" or "license" for more information.', '（這裡不提供互動式的 Python：把腳本放在 bootflash（「Python」分頁可以編輯），再用 python bootflash:<檔名> 執行）'); return res(out); }
      return runPy(tok[1], tok.slice(2), out);
    }
    if (t0 === 'source') { if (!tok[1]) { out.push('% Incomplete command'); return res(out); } return runPy(/^(bootflash:|\/)/i.test(tok[1]) ? tok[1] : 'scripts/' + tok[1], tok.slice(2), out); }
    if (t0 === 'run' && t1 && 'bash'.startsWith(t1)) {
      if (!(d.features || {})['bash-shell']) { out.push(BAD, '（Bash 預設是關的：configure terminal → feature bash-shell）'); return res(out); }
      if (S.priv < 15) { out.push('% Permission denied for the role', '（要 network-admin 或 dev-ops 角色才能進 Bash）'); return res(out); }
      const rest = text.replace(/^\S+\s+\S+\s*/, '');
      if (!rest) { enter('bash'); return res(out); }
      if (/^sudo\s+su(\s+root)?$/.test(rest)) { enter('bash', true); return res(out); }
      enter('bash');
      const r = shell(rest);
      if (S.sh && !S.sh.stay) S.sh = null;
      return r;
    }
    if (t0 === 'guestshell' || (t0 === 'run' && t1 === 'guestshell')) {
      const w = t0 === 'run' ? tok.slice(2) : tok.slice(1), a = (w[0] || '').toLowerCase(), g = gs();
      if (S.priv < 15) { out.push('% Permission denied for the role'); return res(out); }
      const yes = (q, fn) => { out.push(q); S.pending = { prompt: '', fn: (ans, o) => { S.pending = null; if (/^y/i.test(ans.trim())) fn(o); return res(o, /^y/i.test(ans.trim())); } }; return res(out); };
      if (t0 !== 'run' && a === 'enable') { delete d.gshell; out.push('（guest shell 啟用了：裝好、開機大約要一分鐘。show guestshell detail 看狀態）'); return res(out, true); }
      if (t0 !== 'run' && a === 'disable') return yes('You will not be able to access your guest shell if it is disabled. Are you sure you want to disable the guest shell? (y/n) [n]', () => { d.gshell = { off: true }; });
      if (t0 !== 'run' && a === 'destroy') return yes('You are about to destroy the guest shell and all of its contents. Be sure to save your work. Are you sure you want to continue? (y/n) [n]', () => { d.gshell = { gone: true }; });
      if (g !== 'Activated') { out.push('% Guest shell is not enabled', '（guestshell enable 把它打開；記憶體 4 GB 以上的機型出廠就是開的）'); return res(out); }
      const cmd = t0 === 'run' ? text.replace(/^\S+\s+\S+\s*/, '') : a === 'run' ? text.replace(/^\S+\s+\S+\s*/, '') : '';
      if (t0 !== 'run' && a && a !== 'run') { out.push(BAD, '（這個模擬有的：guestshell、guestshell run <指令>、guestshell enable | disable | destroy）'); return res(out); }
      enter('gsh');
      if (!cmd) return res(out);
      const r = shell(cmd);
      if (S.sh && !S.sh.stay) S.sh = null;
      return r;
    }
    return null;
  }

  // ───────────────────────── Bash 與 guest shell ─────────────────────────

  const prompt = () => {
    const h = S.sh;
    if (h.kind === 'bash') return h.root ? 'bash-4.4#' : 'bash-4.4$';
    const at = h.cwd === '~' ? '~' : h.cwd.split('/').filter(Boolean).pop() || '/';
    return h.root ? `[root@guestshell ${at}]#` : `[${user()}@guestshell ${at}]$`;
  };
  /** 殼裡的一行：;、&&、|、> 都認得 */
  function shell(text) {
    const out = [], st = getState();
    let changed = false, wait = 0, rc = 0;
    for (const part of splitTop(text, ['&&', ';'])) {
      if (part.op === '&&' && rc) continue;
      let stdin = null, last = { out: [], rc: 0 }, dest = null;
      const pipes = splitTop(part.s, ['|']);
      pipes.forEach((p, k) => {
        let s = p.s;
        if (k === pipes.length - 1) { const m = /^(.*?[^\\2&])\s*(>>?)\s*(\S+)\s*$/.exec(s); if (m && !/["'][^"']*>[^"']*["']\s*$/.test(s)) { s = m[1]; dest = { app: m[2] === '>>', path: m[3] }; } }
        last = cmd(words(s), s, stdin);
        stdin = last.out;
        changed ||= !!last.changed; wait += last.wait || 0;
      });
      rc = last.rc || 0;
      if (dest) {
        const n = flashName(dest.path);
        if (n == null) { out.push(`-bash: ${dest.path}: Permission denied`, '（這個模擬只有 /bootflash 底下可以寫）'); rc = 1; } else {
          ensureFlash(dev());
          const old = dest.app && dev().flash.files[n] ? fileLines(dev().flash.files[n]) || [] : [];
          dev().flash.files[n] = textFile([...old, ...last.out], st.clock || 0);
          changed = true;
        }
      } else out.push(...last.out);
      if (!S.sh) break;
    }
    return res(out, changed, { wait, rc });
  }
  /** 相對路徑 → 絕對路徑 */
  const abs = (p) => {
    const h = S.sh, home = h.kind === 'bash' ? `/bootflash/home/${user()}` : `/home/${user()}`, cwd = h.cwd === '~' ? home : h.cwd;
    const full = p === '~' || p === '' ? home : p.startsWith('~/') ? home + p.slice(1) : p.startsWith('/') ? p : cwd + '/' + p;
    const o = [];
    for (const x of full.split('/')) { if (!x || x === '.') continue; if (x === '..') o.pop(); else o.push(x); }
    return '/' + o.join('/');
  };
  /** 絕對路徑在 bootflash 上的檔名；不在 /bootflash 底下是 null */
  const flashName = (p) => { const a = abs(p); return a.startsWith('/bootflash/') ? a.slice(11) : null; };

  const HELP = () => (S.sh.kind === 'bash'
    ? ['（這是交換器自己的 Linux。這個模擬認得：ls、cd、pwd、cat、head、tail、grep、wc、sort、cp、mv、rm、echo（可以 > 檔案）、df、date、uptime、whoami、id、hostname、uname、', '  ip link、ip addr、ping、ip netns exec management <指令>、vsh -c "show …"、sudo vsh -c "configure terminal ; …"、python3 <檔案>、sudo su、exit；可以用 | 接起來）']
    : ['（這是 guest shell：交換器上一個獨立的 Linux 容器。這個模擬認得：ls、cd、pwd、cat、head、tail、grep、wc、sort、cp、mv、rm、echo（可以 > 檔案）、df、date、whoami、id、uname、ping、', '  dohost "show …"、chvrf management <指令>、python3 /bootflash/<檔案>、pip3 list、sudo su、exit；可以用 | 接起來）']);

  function cmd(w, raw, stdin, vrf = '') {
    const d = dev(), st = getState(), h = S.sh, c = w[0], a = w.slice(1), ok = (out, x) => ({ out, rc: 0, ...x }), bad = (l, rc = 1) => ({ out: [].concat(l), rc });
    const flags = a.filter((x) => /^-[a-zA-Z]/.test(x)).join('').replace(/-/g, ''), args = a.filter((x) => !/^-[a-zA-Z0-9]/.test(x));
    ensureFlash(d);
    const F = d.flash.files;
    /** 要讀的內容：有寫檔名就讀檔案，沒有就是前一個指令的輸出 */
    const input = (names) => {
      if (!names.length) return { rows: (stdin || []).map((l) => ['', l]) };
      const rows = [], errs = [];
      for (const n of names) {
        const list = glob(n);
        for (const x of list) {
          const f = flashName(x) != null ? F[flashName(x)] : null;
          if (!f) { errs.push(isDir(abs(x)) ? `${c}: ${x}: Is a directory` : `${c}: ${x}: No such file or directory`); continue; }
          const l = fileLines(f);
          if (!l) { errs.push(`${c}: ${x}: binary file`); continue; }
          rows.push(...l.map((y) => [x, y]));
        }
      }
      return { rows, errs };
    };
    const glob = (n) => {
      if (!/[*?]/.test(n)) return [n];
      const dir = n.includes('/') ? n.slice(0, n.lastIndexOf('/') + 1) : '', re = new RegExp('^' + n.slice(dir.length).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
      const base = abs(dir || '.') + '/', hit = Object.keys(F).map((k) => '/bootflash/' + k).filter((k) => k.startsWith(base) && re.test(k.slice(base.length))).map((k) => dir + k.slice(base.length));
      return hit.length ? hit : [n];
    };
    const isDir = (p) => p === '/' || p === '/bootflash' || p === `/bootflash/home` || p === `/bootflash/home/${user()}` || p === '/home' || p === `/home/${user()}` || Object.keys(F).some((k) => ('/bootflash/' + k).startsWith(p + '/'));
    if (!c) return ok([]);
    if (/^\w+=/.test(c)) return ok([]);
    switch (c) {
      case 'exit': case 'logout':
        if (h.root && !h.top) { h.root = false; h.stay = true; return ok(['exit']); }
        S.sh = null;
        return ok(h.kind === 'bash' ? ['exit'] : ['logout']);
      case 'help': return ok(HELP());
      case 'sudo': {
        if (a[0] === 'su' && a[1] === '-') return bad(['（Cisco 的文件特別提醒：在 NX-OS 的 Bash 裡不要用 sudo su -，會卡住。變成 root 用 sudo su）']);
        if (a[0] === 'su') { h.root = true; h.stay = true; return ok([]); }
        if (!a.length) return bad('usage: sudo -h | -K | -k | -V');
        const was = h.root;
        h.root = true;
        const r = cmd(a[0] === 'bash' && a[1] === '-c' ? words(a[2] || '') : a, raw.replace(/^\s*sudo\s+/, ''), stdin, vrf);
        if (S.sh) h.root = was;
        return r;
      }
      case 'whoami': return ok([h.root ? 'root' : user()]);
      case 'id': return ok([h.root ? 'uid=0(root) gid=0(root) groups=0(root)' : `uid=2002(${user()}) gid=503(network-admin) groups=503(network-admin),504(network-operator)`]);
      case 'hostname': return ok([h.kind === 'bash' ? hostName(d) : 'guestshell']);
      case 'pwd': return ok([abs('.')]);
      case 'uname': return ok([/a/.test(flags) ? `Linux ${h.kind === 'bash' ? hostName(d) : 'guestshell'} 5.4.93-ltsi-standard #1 SMP PREEMPT x86_64 x86_64 x86_64 GNU/Linux` : /r/.test(flags) ? '5.4.93-ltsi-standard' : 'Linux']);
      case 'date': return ok([nxDate(localMs(st, d)).replace(/ (\d{4})$/, ` ${(d.mgmt && d.mgmt.tz && d.mgmt.tz.name) || 'UTC'} $1`)]);
      case 'uptime': { const m = Math.floor(((st.clock || 0) - ((((st.dyn || {}).clk || {})[d.id] || {}).boot || 0)) / 60), dd = Math.floor(m / 1440); return ok([` up ${dd ? `${dd} days, ` : ''}${Math.floor((m % 1440) / 60)}:${String(m % 60).padStart(2, '0')},  1 user,  load average: 0.42, 0.38, 0.35`]); }
      case 'cd': { const p = args[0] ? abs(args[0]) : null; if (p && !isDir(p)) return bad(`-bash: cd: ${args[0]}: No such file or directory`); h.cwd = p && p !== `/home/${user()}` ? p : h.kind === 'bash' ? `/bootflash/home/${user()}` : '~'; return ok([]); }
      case 'ls': {
        const list = args.length ? args.flatMap(glob) : ['.'], long = flags.includes('l'), o = [], errs = [];
        const row = (n, f, p) => (long ? `${f ? '-rw-rw-rw-' : 'drwxrwxrwx'} 1 ${user()} network-admin ${String(f ? f.size : 4096).padStart(11)} ${f && f.t > 0 ? nxDate(localMs(st, d) - ((st.clock || 0) - f.t) * 1000).slice(4, 16) : 'Nov 12 10:22'} ${n}` : (void p, n));
        const show = (p, n) => {
          const f = p.startsWith('/bootflash/') ? F[p.slice(11)] : null;
          if (f && f.kind !== 'dir') { o.push(row(n, f)); return; }
          if (!isDir(p)) { errs.push(`ls: cannot access '${n}': No such file or directory`); return; }
          const kids = p === '/' ? (h.kind === 'bash' ? ['bin', 'bootflash', 'dev', 'etc', 'isan', 'lib', 'logflash', 'mnt', 'proc', 'root', 'sbin', 'sys', 'tmp', 'usr', 'var', 'volatile'] : ['bin', 'bootflash', 'dev', 'etc', 'home', 'lib', 'lib64', 'mnt', 'opt', 'proc', 'root', 'run', 'sbin', 'srv', 'sys', 'tmp', 'usr', 'var', 'volatile'])
            : [...new Set([...(p === '/bootflash' ? ['home'] : p === '/bootflash/home' || p === '/home' ? [user()] : []), ...Object.keys(F).map((k) => '/bootflash/' + k.replace(/\/$/, '')).filter((k) => k.startsWith(p + '/')).map((k) => k.slice(p.length + 1).split('/')[0])])].sort();
          if (list.length > 1) o.push(`${n}:`);
          const rows = kids.map((k) => row(k, p === '/' ? null : F[(p + '/' + k).slice(11)]));
          if (long) o.push(`total ${kids.length}`, ...rows); else o.push(...(stdin === null && raw.includes('|') ? rows : rows.length ? [rows.join('  ')] : []));
        };
        for (const n of list) show(abs(n), n);
        return { out: [...errs, ...o], rc: errs.length ? 2 : 0 };
      }
      case 'cat': { const r = input(args); return { out: [...(r.errs || []), ...r.rows.map(([, l]) => l)], rc: (r.errs || []).length ? 1 : 0 }; }
      case 'head': case 'tail': {
        const nf = /-n?\s*(\d+)/.exec(a.join(' ')), n = nf ? +nf[1] : 10, names = args.filter((x) => !(nf && x === nf[1])), r = input(names), l = r.rows.map(([, x]) => x);
        return { out: [...(r.errs || []), ...(c === 'head' ? l.slice(0, n) : l.slice(-n))], rc: (r.errs || []).length ? 1 : 0 };
      }
      case 'wc': { const r = input(args), l = r.rows.map(([, x]) => x); return { out: [...(r.errs || []), flags.includes('l') ? `${l.length}${args.length === 1 ? ' ' + args[0] : ''}` : ` ${l.length} ${l.join(' ').split(/\s+/).filter(Boolean).length} ${l.join('\n').length + 1}${args.length === 1 ? ' ' + args[0] : ''}`], rc: (r.errs || []).length ? 1 : 0 }; }
      case 'sort': { const r = input(args), l = r.rows.map(([, x]) => x).sort(flags.includes('n') ? (x, y) => parseFloat(x) - parseFloat(y) : undefined); if (flags.includes('r')) l.reverse(); return ok(flags.includes('u') ? [...new Set(l)] : l); }
      case 'uniq': { const r = input(args), l = []; for (const [, x] of r.rows) { const p = l[l.length - 1]; if (p && p[0] === x) p[1]++; else l.push([x, 1]); } return ok(l.map(([x, n]) => (flags.includes('c') ? `${String(n).padStart(7)} ${x}` : x))); }
      case 'grep': case 'egrep': {
        if (!args.length) return bad('Usage: grep [OPTION]... PATTERNS [FILE]...', 2);
        let re;
        const esc = c === 'egrep' || flags.includes('E') ? args[0] : args[0].replace(/[+?(){}|]/g, '\\$&').replace(/\\\\([|()+?{}])/g, '$1');
        try { re = new RegExp(flags.includes('F') ? args[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : esc, flags.includes('i') ? 'i' : ''); } catch { return bad('grep: Invalid regular expression', 2); }
        const r = input(args.slice(1)), many = new Set(r.rows.map(([n]) => n)).size > 1 || args.length > 2, hit = r.rows.filter(([, l]) => re.test(l) !== flags.includes('v'));
        const o = flags.includes('c') ? (many ? [...new Set(r.rows.map(([n]) => n))].map((n) => `${n}:${hit.filter(([m]) => m === n).length}`) : [String(hit.length)])
          : flags.includes('l') ? [...new Set(hit.map(([n]) => n))] : hit.map(([n, l]) => (many ? `${n}:${l}` : l));
        return { out: [...(r.errs || []), ...o], rc: hit.length ? 0 : 1 };
      }
      case 'echo': return ok([a.join(' ')]);
      case 'rm': case 'cp': case 'mv': {
        const names = args.flatMap((x, k) => (c !== 'rm' && k === args.length - 1 ? [x] : glob(x)));
        if (names.length < (c === 'rm' ? 1 : 2)) return bad(`${c}: missing ${names.length && c !== 'rm' ? 'destination ' : ''}file operand${names.length && c !== 'rm' ? ` after '${names[0]}'` : ''}`);
        if (c === 'rm') {
          const errs = [];
          for (const n of names) { const k = flashName(n); if (k == null || !F[k]) { if (!flags.includes('f')) errs.push(`rm: cannot remove '${n}': No such file or directory`); } else delete F[k]; }
          return { out: errs, rc: errs.length ? 1 : 0, changed: true };
        }
        const [s, t] = names, k = flashName(s);
        if (k == null || !F[k]) return bad(`${c}: cannot stat '${s}': No such file or directory`);
        const to = flashName(isDir(abs(t)) ? t.replace(/\/$/, '') + '/' + k.split('/').pop() : t);
        if (to == null) return bad(`${c}: cannot create regular file '${t}': Permission denied`);
        if (c === 'cp' && F[k].size > flashFree(d)) return bad(`cp: error writing '${t}': No space left on device`);
        F[to] = { ...JSON.parse(JSON.stringify(F[k])), t: st.clock || 0 };
        if (c === 'mv' && to !== k) delete F[k];
        return ok([], { changed: true });
      }
      case 'df': {
        const G = (n) => (n / 1073741824).toFixed(1).replace(/\.0$/, '') + 'G', used = d.flash.size - flashFree(d), pc = Math.ceil((used / d.flash.size) * 100);
        return ok(['Filesystem      Size  Used Avail Use% Mounted on', ...(h.kind === 'gsh' ? ['/dev/loop1      200M  148M   52M  75% /'] : ['tmpfs            12G  1.4G   11G  12% /']), `/dev/sda4      ${G(d.flash.size).padStart(5)} ${G(used).padStart(5)} ${G(flashFree(d)).padStart(5)} ${String(pc).padStart(3)}% /bootflash`]);
      }
      case 'ip': case 'ifconfig': {
        if (c === 'ip' && a[0] === 'netns' && a[1] === 'exec' && a[2]) { if (!h.root && h.kind === 'bash' && !/^sudo/.test(raw)) return bad('setting the network namespace "management" failed: Operation not permitted'); return cmd(a.slice(3), raw, stdin, a[2] === 'default' ? '' : a[2]); }
        if (c === 'ip' && !/^(a|ad|addr|address|l|link)$/.test(args[0] || '')) return bad('（這個模擬的 ip 只做了 ip link、ip addr 與 ip netns exec <VRF> <指令>：路由看 vsh -c "show ip route"）');
        if (args.some((x) => ['set', 'add', 'del'].includes(x))) return bad(['RTNETLINK answers: Operation not permitted', h.kind === 'gsh' ? '（guest shell 裡不能改交換器的介面）' : '（這個模擬不能在 Linux 裡改介面：介面的設定用 NX-OS 的 CLI）']);
        return ok(linuxIfs(st, d, vrf, c === 'ifconfig' ? 'cfg' : /^l/.test(args[0]) ? 'link' : 'addr', c === 'ifconfig' ? args[0] : args.find((x, k) => k && x !== 'show' && x !== 'dev')));
      }
      case 'ping': {
        const t = args.find((x) => parseIp(x) != null), nm = /-c\s*(\d+)/.exec(a.join(' ')), n = Math.min(10, nm ? +nm[1] : 5);
        if (!t) return bad(args.length ? `ping: ${args[0]}: Name or service not known` : 'ping: usage error: Destination address required', 2);
        const r = transact(st, d.id, { proto: 'icmp', dst: parseIp(t), vrf, quiet: true });
        const o = [`PING ${t} (${t}) 56(84) bytes of data.`];
        if (r.ok) for (let k = 1; k <= n; k++) o.push(`64 bytes from ${t}: icmp_seq=${k} ttl=${64 - Math.max(0, (r.hops || []).filter((x) => x.l3).length)} time=0.${300 + ((k * 37) % 90)} ms`);
        o.push('', `--- ${t} ping statistics ---`, `${n} packets transmitted, ${r.ok ? n : 0} received, ${r.ok ? 0 : 100}% packet loss, time ${(n - 1) * 1000}ms`, ...(r.ok ? [] : [`（${r.reason}${vrf ? '' : `；這裡查的是 default 的路由表，mgmt0 在 management 裡：${h.kind === 'gsh' ? 'chvrf management ping' : 'sudo ip netns exec management ping'}`}）`]));
        return { out: o, rc: r.ok ? 0 : 1, wait: r.ok ? n : n + 10 };
      }
      case 'vsh': case 'dohost': {
        if ((c === 'dohost') !== (h.kind === 'gsh')) return bad(`-bash: ${c}: command not found`, 127);
        const list = c === 'dohost' ? a : a[0] === '-c' ? [a[1] || ''] : null;
        if (!list) { S.sh = null; return ok(['（vsh：回到 NX-OS 的 CLI）']); }
        const cmds = list.flatMap(nxSplit);
        if (!cmds.length) return bad(c === 'dohost' ? 'usage: dohost "<NXOS CLI>"' : 'vsh: option requires an argument -- c');
        if (c === 'vsh' && !h.root && cmds.some((x) => /^conf/i.test(x))) return bad(['% Permission denied', '（在 Bash 裡用 vsh 改設定要 root：sudo vsh -c "configure terminal ; …"）']);
        const r = cliBatch(st, d, cmds, { user: h.root ? 'root' : user(), line: c });
        return { out: r.out, rc: r.ok ? 0 : 1, changed: r.changed, wait: r.secs };
      }
      case 'chvrf': {
        if (h.kind !== 'gsh') return bad('-bash: chvrf: command not found', 127);
        if (a.length < 2) return bad('usage: chvrf <vrf> [<cmd> ...]');
        return cmd(a.slice(1), raw, stdin, a[0] === 'default' ? '' : a[0]);
      }
      case 'python': case 'python3': {
        const f = args[0];
        if (!f) return ok(['（這裡不提供互動式的 Python：python3 /bootflash/<檔案>）']);
        const n = flashName(f);
        if (n == null || !F[n]) return bad(`python3: can't open file '${abs(f)}': [Errno 2] No such file or directory`, 2);
        const o = [], r = runPy(n, a.slice(a.indexOf(f) + 1), o);
        return { out: o, rc: r.rc, changed: r.changed, wait: r.wait };
      }
      case 'pip': case 'pip3': {
        if (h.kind === 'bash') return bad([`-bash: ${c}: command not found`, '（交換器自己的 Linux 不要拿來裝套件：要裝東西用 guest shell）'], 127);
        if (a[0] === 'list') return ok(['Package    Version', '---------- -------', 'pip        21.3.1', 'setuptools 53.0.0']);
        if (a[0] === 'install' && a[1]) return bad([`WARNING: Retrying (Retry(total=4)) after connection broken by 'NewConnectionError'`, `ERROR: Could not find a version that satisfies the requirement ${a[1]} (from versions: none)`, `ERROR: No matching distribution found for ${a[1]}`, '（這台連不到 PyPI。真的環境裡：sudo su → chvrf management pip3 install <套件>，或先把 .whl 放到 /bootflash 再裝）']);
        return bad('Usage: pip3 <command> [options]');
      }
      default: return bad([`-bash: ${c}: command not found`, ...(['show', 'conf', 'configure', 'dir', 'copy'].includes(c) ? [`（這裡是 Linux，不是 NX-OS 的 CLI：${h.kind === 'bash' ? 'vsh -c' : 'dohost'} "${raw.trim()}"，或 exit 回去）`] : ['（help：這裡認得的指令）'])], 127);
    }
  }
  return { exec, shell, prompt };
}

/** 照分隔符號拆開一行（引號裡的不算）：[{ s, op: 前面的分隔符號 }] */
function splitTop(text, seps) {
  const out = [];
  let cur = '', q = '', op = '';
  for (let i = 0; i < text.length;) {
    const ch = text[i];
    if (q) { if (ch === q) q = ''; cur += ch; i++; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; i++; continue; }
    const s = seps.find((x) => text.startsWith(x, i));
    if (s) { out.push({ s: cur, op }); cur = ''; op = s; i += s.length; continue; }
    cur += ch; i++;
  }
  out.push({ s: cur, op });
  return out.filter((x) => x.s.trim());
}
/** 拆成一個一個字（引號拿掉） */
function words(s) {
  const out = [];
  let cur = '', q = '', any = false;
  for (const ch of s) {
    if (q) { if (ch === q) q = ''; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; any = true; continue; }
    if (/\s/.test(ch)) { if (cur || any) out.push(cur); cur = ''; any = false; } else cur += ch;
  }
  if (cur || any) out.push(cur);
  return out;
}

/** Linux 裡看到的介面：面板上的埠叫 Eth1-1，SVI 叫 Vlan10，mgmt0 在 management 這個 namespace 裡叫 eth1 */
function linuxIfs(st, d, vrf, how, only) {
  const rows = [], links = (st.rt && st.rt.links) || {};
  const add = (name, up, mtu, mac, ip) => rows.push({ name, up, mtu, mac, ip });
  if (vrf !== 'management') for (const p of (d.ports || []).filter((x) => !x.mgmt && /^Eth/.test(x.id))) {
    const i = d.ifaces.find((x) => x.bind && x.bind.t === 'port' && x.bind.port === p.id), pc = (d.sw && d.sw.ports[p.id]) || {};
    const up = !!links[d.id + ':' + p.id];
    if (!up && !only) continue;
    add(p.id.replace('/', '-'), up, +pc.mtu || 1500, i && i.rt && i.rt.mac, i && !i.vrf && i.rt && i.rt.ip != null ? `${fmtIp(i.rt.ip)}/${i.rt.bits}` : null);
  }
  for (const i of d.ifaces || []) {
    if (!i.rt || (i.vrf || '') !== vrf) continue;
    if (i.bind && i.bind.t === 'svi') add('Vlan' + i.bind.vlan, i.rt.link, +i.mtu || 1500, i.rt.mac, i.rt.ip != null ? `${fmtIp(i.rt.ip)}/${i.rt.bits}` : null);
    else if (i.bind && i.bind.t === 'loop') add('Lo' + String(i.label).replace(/\D+/g, ''), true, 1500, null, i.rt.ip != null ? `${fmtIp(i.rt.ip)}/${i.rt.bits}` : null);
    else if (vrf === 'management') add('eth1', i.rt.link, 1500, i.rt.mac, i.rt.ip != null ? `${fmtIp(i.rt.ip)}/${i.rt.bits}` : null);
  }
  const list = only ? rows.filter((r) => r.name === only) : rows;
  if (only && !list.length) return [how === 'cfg' ? `${only}: error fetching interface information: Device not found` : `Device "${only}" does not exist.`, '（面板上的埠在 Linux 裡叫 Eth1-1（橫線），不是 Eth1/1）'];
  return list.flatMap((r, k) => (how === 'cfg'
    ? [`${r.name.padEnd(10)}Link encap:Ethernet  HWaddr ${r.mac || '00:00:00:00:00:00'}`, ...(r.ip ? [`          inet addr:${r.ip.split('/')[0]}`] : []), `          ${r.up ? 'UP BROADCAST RUNNING MULTICAST' : 'BROADCAST MULTICAST'}  MTU:${r.mtu}  Metric:1`, '']
    : [`${k + 2}: ${r.name}: <BROADCAST,MULTICAST${r.up ? ',UP,LOWER_UP' : ''}> mtu ${r.mtu} qdisc pfifo_fast state ${r.up ? 'UP' : 'DOWN'} mode DEFAULT group default qlen 1000`, `    link/ether ${r.mac || '00:00:00:00:00:00'} brd ff:ff:ff:ff:ff:ff`, ...(how === 'addr' && r.ip ? [`    inet ${r.ip} scope global ${r.name}`] : [])]));
}

/** show guestshell detail 與 show virtual-service list */
export function guestShow(d, what) {
  if (!isNexus(d)) return ["% Invalid input detected at '^' marker.（這是 NX-OS 的指令：Nexus 才有）"];
  const g = d.gshell || {}, state = g.gone ? null : g.off ? 'Deactivated' : 'Activated';
  if (what === 'list') return ['Virtual Service List:', '', 'Name                    Status             Package Name', '-'.repeat(71), ...(state ? [`${'guestshell+'.padEnd(24)}${state.padEnd(19)}guestshell.ova`] : ['（沒有任何 virtual service）'])];
  if (!state) return ['（guest shell 被移除了：guestshell enable 重新安裝）'];
  return ['Virtual service guestshell+ detail', `  State                 : ${state}`, '  Package information', '    Name                : guestshell.ova', '    Path                : /isan/bin/guestshell.ova', '    Application', '      Name              : GuestShell', '      Description       : Cisco Systems Guest Shell',
    '  Resource reservation', '    Disk                : 200 MB', '    Memory              : 400 MB', '    CPU                 : 1% system CPU'];
}
