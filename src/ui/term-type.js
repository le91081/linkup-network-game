/**
 * 指令在哪裡：bash 5.2 的 type / command / hash（builtins/type.def、command.def、hash.def，hashcmd.c、hashlib.c 的雜湊表）
 * 與 Debian 的 which（debianutils 的 sh 腳本，/usr/bin/which 是 update-alternatives 連到 which.debianutils）。
 * Ubuntu 24.04 是 merged /usr：/bin → usr/bin、/sbin → usr/sbin，所以 /usr/bin 裡的程式從 /bin 也找得到（which -a 兩行）。
 * 指令執行過一次 bash 就記住它在哪裡（hash 表），之後不再找 PATH；PATH 改了整張表清掉（variables.c 的 sv_path）。
 * PATH 裡找不到的時候 Ubuntu 的 command_not_found_handle 交給 /usr/lib/command-not-found（CommandNotFound.py 的 advise()）
 */

/** bash 的保留字（parse.y 的 word_token_alist） */
export const BASH_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'case', 'esac', 'for', 'select', 'while', 'until', 'do', 'done', 'in', 'function', 'time', '{', '}', '!', '[[', ']]', 'coproc']);

/** bash 5.2 內建的指令（enable 列出的那些） */
export const BASH_BUILTINS = new Set(['.', ':', '[', 'alias', 'bg', 'bind', 'break', 'builtin', 'caller', 'cd', 'command', 'compgen', 'complete', 'compopt', 'continue', 'declare', 'dirs', 'disown',
  'echo', 'enable', 'eval', 'exec', 'exit', 'export', 'false', 'fc', 'fg', 'getopts', 'hash', 'help', 'history', 'jobs', 'kill', 'let', 'local', 'logout', 'mapfile', 'popd', 'printf', 'pushd',
  'pwd', 'read', 'readarray', 'readonly', 'return', 'set', 'shift', 'shopt', 'source', 'suspend', 'test', 'times', 'trap', 'true', 'type', 'typeset', 'ulimit', 'umask', 'unalias', 'unset', 'wait']);

/**
 * 這個模擬裡有的程式放在哪裡（Ubuntu 24.04 的套件裝的位置）：b 是 /usr/bin、s 是 /usr/sbin、bs 兩邊都有（iproute2 的 ip 同時裝 /bin/ip 與 /sbin/ip）、
 * l 是 /usr/local/bin（pip 裝的）。need 是這台電腦要有的東西（沒有的話和執行它一樣是 command not found）
 */
const W = (s) => s.split(' ');
const TABLE = [
  ['b', W('ls cat head tail wc sort uniq cut tr tee mkdir rmdir rm mv cp md5sum dd fold touch date uname whoami seq sleep pwd echo printf env printenv true false test [ dircolors df kill')],
  ['b', W('grep egrep fgrep less more awk mawk hostname clear dmesg mount umount ss nstat sudo which bash sh dash id groups getent dnsdomainname domainname nisdomainname ypdomainname tcpdump ps uptime free w who users lsb_release hostnamectl journalctl lsof nmap')],
  ['b', W('ping ping6 tracepath tracepath6 traceroute traceroute6 mtr dig nslookup delv host curl wget ssh scp sftp ssh-keygen ssh-copy-id nc netcat ncat telnet ftp tftp')],
  ['b', W('nmcli iperf iperf3 snmpget snmpset snmpwalk systemctl resolvectl systemd-resolve timedatectl certbot')],
  ['bs', ['ip']],
  ['s', W('ethtool dhclient sysctl iw update-ca-certificates nfsstat rndc')],
  // nfs-common 2.6.4（/usr/sbin/showmount）與 rpcbind 1.2.6（/usr/sbin/rpcinfo，/usr/bin/rpcinfo 是連過去的）：NFS 的伺服器與用戶端才有
  ['s', ['showmount'], 'rpc'], ['bs', ['rpcinfo'], 'rpc'],
  // nftables 1.0.9-1build1
  ['s', ['nft']],
  // ufw 0.36.2-6（/usr/sbin/ufw，Python 3 的程式）
  ['s', ['ufw']],
  // iptables 1.8.10-3ubuntu2：xtables-nft-multi 與 xtables-legacy-multi 的連結，加上 iptables-apply
  ['s', W('iptables ip6tables iptables-save iptables-restore ip6tables-save ip6tables-restore iptables-nft iptables-nft-save iptables-nft-restore ip6tables-nft ip6tables-nft-save ip6tables-nft-restore iptables-translate ip6tables-translate iptables-restore-translate ip6tables-restore-translate arptables arptables-nft arptables-save arptables-nft-save arptables-restore arptables-nft-restore ebtables ebtables-nft ebtables-save ebtables-nft-save ebtables-restore ebtables-nft-restore ebtables-translate xtables-monitor xtables-nft-multi xtables-legacy-multi iptables-legacy iptables-legacy-save iptables-legacy-restore ip6tables-legacy ip6tables-legacy-save ip6tables-legacy-restore iptables-apply')],
  ['b', ['docker'], 'docker'], ['b', ['git'], 'git'], ['b', ['terraform'], 'tf'], ['b', W('ansible ansible-playbook ansible-galaxy'), 'ansible'],
  ['b', W('python3 python pip pip3'), 'py'], ['b', ['ipmitool'], 'gpu'],
  ['b', W('rdma ibdev2netdev mlnx_qos ib_write_bw ib_send_bw ibv_devinfo'), 'rdma'], ['s', W('cma_roce_tos show_gids'), 'rdma'],
  ['s', ['multipath'], 'fc'], ['b', ['lsblk'], 'fc'], ['l', ['netconf-console2'], 'api'],
];
const PLACE = new Map();
for (const [w, names, need] of TABLE) for (const n of names) PLACE.set(n, { w, need });

/** 每個目錄（照字面整理過的絕對路徑）放的是哪一組 */
const DIR_SET = { '/usr/bin': 'b', '/bin': 'b', '/usr/sbin': 's', '/sbin': 's', '/usr/local/bin': 'l' };
/** 這個模擬認得的目錄（hash -p 給目錄是 Is a directory；which 的 -f 不算目錄） */
const DIRS = new Set(['/', '/usr', '/usr/bin', '/bin', '/usr/sbin', '/sbin', '/usr/local', '/usr/local/bin', '/usr/local/sbin', '/usr/games', '/usr/local/games', '/usr/lib', '/usr/share',
  '/snap', '/snap/bin', '/home', '/tmp', '/etc', '/var', '/opt', '/root', '/proc', '/sys', '/dev', '/run', '/srv', '/mnt', '/media', '/boot', '/lib']);

/** 照字面整理路徑：相對的接在 cwd 後面，. 與 .. 、重複的 / 處理掉（不管符號連結） */
export function normPath(p, cwd = '/') {
  const s = String(p ?? '');
  const parts = (s.startsWith('/') ? s : `${cwd}/${s}`).split('/'), out = [];
  for (const x of parts) { if (!x || x === '.') continue; if (x === '..') out.pop(); else out.push(x); }
  return '/' + out.join('/');
}

/**
 * ctx：{ alias（別名）, vars（shell 的變數，PATH 在這裡）, sh（放 hash 表的 shell 狀態）, feat（這台電腦有的：docker、git、tf、ansible、py、gpu、rdma、fc、api、rpc）,
 *        cwd（現在的目錄）, home, exec(絕對路徑)（家目錄裡可以執行的檔案，例如 backup.sh） }
 */
const has = (ctx, n) => { const p = PLACE.get(n); return !!p && (!p.need || !!(ctx.feat || {})[p.need]); };
const home = (ctx) => ctx.home || (ctx.vars && ctx.vars.HOME) || '/home/user';
const cwdOf = (ctx) => ctx.cwd || home(ctx);

/** 這個路徑是不是可以執行的檔案（[ -f ] && [ -x ]、bash 的 file_status 的 FS_EXECABLE） */
export function isExec(path, ctx) {
  const a = normPath(path, cwdOf(ctx)), k = a.lastIndexOf('/'), dir = a.slice(0, k) || '/', name = a.slice(k + 1);
  if (!name) return false;
  const w = DIR_SET[dir];
  if (w && has(ctx, name) && PLACE.get(name).w.includes(w)) return true;
  return !!(ctx.exec && ctx.exec(a));
}
export const isDir = (path, ctx) => DIRS.has(normPath(path, cwdOf(ctx))) || normPath(path, cwdOf(ctx)) === normPath(home(ctx));

/** PATH 的每一段（空的那一段是目前的目錄）；PATH 沒有設定或是空的：bash 只看目前的目錄 */
const pathDirs = (p) => (p == null || p === '' ? null : String(p).split(':'));
/** bash 的 sh_makepath：目錄最後已經是 / 的話不再加；空的目錄是 . */
const makePath = (dir, name) => { const d = dir === '' ? '.' : dir; return d.endsWith('/') ? d + name : `${d}/${name}`; };

/** bash 在 PATH 裡找（find_user_command / user_command_matches）：回傳找到的路徑（all 的話每一個） */
export function pathSearch(name, pathStr, ctx, all = false) {
  const dirs = pathDirs(pathStr), out = [];
  if (!dirs) return out;
  for (const d of dirs) {
    const full = makePath(d, name);
    if (isExec(full, ctx) && !isDir(full, ctx)) { out.push(full); if (!all) break; }
  }
  return out;
}

/* ---------- hash 表（hashcmd.c、hashlib.c） ---------- */

/** hashlib.c 的 hash_string：FNV-1（先乘 16777619 再 XOR）；char 是有號的，0x80 以上的位元組會帶著符號延伸 */
export function hashString(s) {
  let i = 2166136261;
  for (const b of new TextEncoder().encode(String(s))) { i = Math.imul(i, 16777619) >>> 0; i = (i ^ (b >= 0x80 ? b | 0xffffff00 : b)) >>> 0; }
  return i >>> 0;
}
/** FILENAME_HASH_BUCKETS 是 256：hash_walk 照桶子的順序走，同一個桶子裡新放進去的在前面 */
const bucket = (name) => hashString(name) & 255;
const table = (ctx) => { const sh = ctx.sh || (ctx.sh = {}); return (sh.hash ||= []); };
let seqN = 0;
/** phash_insert：已經有的話換掉路徑（位置不變），沒有的話放在桶子的最前面；times_found 設成 found */
export function phashInsert(ctx, name, path, found) {
  const t = table(ctx), it = t.find((x) => x.name === name);
  if (it) { it.path = path; it.hits = found; return; }
  t.push({ name, path, hits: found, seq: ++seqN });
}
/** phash_search：找到的話 times_found 加一 */
export function phashSearch(ctx, name) {
  const it = table(ctx).find((x) => x.name === name);
  if (!it) return null;
  it.hits++;
  return it.path;
}
/** phash_remove：0 是拿掉了、1 是本來就沒有 */
export function phashRemove(ctx, name) {
  const t = table(ctx), k = t.findIndex((x) => x.name === name);
  if (k < 0) return 1;
  t.splice(k, 1);
  return 0;
}
/** PATH 被設定（就算值一樣）：整張表清掉（sv_path → phash_flush） */
export function phashFlush(ctx) { table(ctx).length = 0; }
const walk = (ctx) => [...table(ctx)].sort((a, b) => bucket(a.name) - bucket(b.name) || b.seq - a.seq);

/**
 * 執行一個指令之前 bash 怎麼找到它（findcmd.c 的 search_for_command）：先看 hash 表（指令前面有 PATH=… 的時候不看也不記），
 * 沒有的話照 PATH 找，找到的記進表裡（times_found 是 1）。回傳 { path } 或 { miss: true }（交給 command_not_found_handle）。
 * noHash：在管線、指令替換裡（bash 先 fork 了才找，記在子程序裡，這個 shell 的表不會變）
 */
export function searchForCommand(ctx, name, o = {}) {
  if (name.includes('/')) return isExec(name, ctx) ? { path: name } : { miss: true, abs: true };
  const temp = o.tempPath !== undefined;
  if (!temp && !o.stdpath) { const h = o.noHash ? peek(ctx, name) : phashSearch(ctx, name); if (h) return { path: h }; }
  const list = o.stdpath ? STD_PATH : temp ? o.tempPath : ctx.vars.PATH;
  // PATH 沒有設定或是空的：find_user_command 原樣傳回名稱，bash 在目前的目錄執行它 —— 沒有這個檔案是 No such file or directory（不會叫 command_not_found_handle）
  if (list == null || list === '') return isExec(name, ctx) ? { path: name } : { miss: true, noPath: true };
  const p = pathSearch(name, list, ctx)[0];
  if (!p) return { miss: true };
  if (!temp && !o.noHash) phashInsert(ctx, name, p, 1);
  return { path: p };
}
const peek = (ctx, name) => { const it = table(ctx).find((x) => x.name === name); return it ? it.path : null; };
/** command -p 用的 PATH：glibc 的 confstr(_CS_PATH)（Linux 是 /bin:/usr/bin） */
export const STD_PATH = '/bin:/usr/bin';
/** 這個名稱是不是這台電腦上的程式（不管 PATH）：給執行的地方決定要不要先照 PATH 找 */
export const isDiskCmd = (name, ctx) => has(ctx, name);

/**
 * Ubuntu 的 command-not-found（CommandNotFound.py 的 advise()）：程式其實在常見的目錄裡、只是 PATH 沒有那個目錄。
 * 回傳要印的幾行（stderr），最後是 "cmd: command not found"
 */
const CNF_PREFIXES = ['/snap/bin', '/bin', '/usr/bin', '/usr/local/bin', '/sbin', '/usr/sbin', '/usr/local/sbin', '/usr/games'];
export function notFoundAdvice(name, ctx, envPath) {
  const out = [];
  const prefixes = name.startsWith('/') ? [] : CNF_PREFIXES.filter((p) => isExec(`${p}/${name}`, ctx));
  if (prefixes.length) {
    if (prefixes.length === 1) out.push(`Command '${name}' is available in '${prefixes[0]}/${name}'`);
    else { out.push(`Command '${name}' is available in the following places`); for (const p of prefixes) out.push(` * ${p}/${name}`); }
    const inPath = new Set(String(envPath ?? '').split(':')), missing = prefixes.filter((p) => !inPath.has(p));
    if (missing.length) {
      out.push(`The command could not be located because '${missing.join(':')}' is not included in the PATH environment variable.`);
      if (missing.join(':').includes('sbin')) out.push('This is most likely caused by the lack of administrative privileges associated with your user account.');
    }
  }
  out.push(`${name}: command not found`);
  return out;
}

/* ---------- 內建指令的選項（builtins/bashgetopt.c 的 internal_getopt）與說明（help.def 的 show_longdoc） ---------- */

const SHORT = {
  type: 'type [-afptP] name [name ...]',
  command: 'command [-pVv] command [arg ...]',
  hash: 'hash [-lr] [-p pathname] [-dt] [name ...]',
};
const LONG = {
  type: ['Display information about command type.', '', 'For each NAME, indicate how it would be interpreted if used as a', 'command name.', '', 'Options:',
    '  -a\tdisplay all locations containing an executable named NAME;', '\t\tincludes aliases, builtins, and functions, if and only if', '\t\tthe `-p\' option is not also used',
    '  -f\tsuppress shell function lookup', '  -P\tforce a PATH search for each NAME, even if it is an alias,', '\t\tbuiltin, or function, and returns the name of the disk file', '\t\tthat would be executed',
    '  -p\treturns either the name of the disk file that would be executed,', '\t\tor nothing if `type -t NAME\' would not return `file\'',
    '  -t\toutput a single word which is one of `alias\', `keyword\',', '\t\t`function\', `builtin\', `file\' or `\', if NAME is an alias,', '\t\tshell reserved word, shell function, shell builtin, disk file,',
    '\t\tor not found, respectively', '', 'Arguments:', '  NAME\tCommand name to be interpreted.', '', 'Exit Status:', 'Returns success if all of the NAMEs are found; fails if any are not found.'],
  command: ['Execute a simple command or display information about commands.', '', 'Runs COMMAND with ARGS suppressing  shell function lookup, or display',
    'information about the specified COMMANDs.  Can be used to invoke commands', 'on disk when a function with the same name exists.', '', 'Options:',
    '  -p    use a default value for PATH that is guaranteed to find all of', '        the standard utilities', '  -v    print a description of COMMAND similar to the `type\' builtin',
    '  -V    print a more verbose description of each COMMAND', '', 'Exit Status:', 'Returns exit status of COMMAND, or failure if COMMAND is not found.'],
  hash: ['Remember or display program locations.', '', 'Determine and remember the full pathname of each command NAME.  If', 'no arguments are given, information about remembered commands is displayed.', '',
    'Options:', '  -d\tforget the remembered location of each NAME', '  -l\tdisplay in a format that may be reused as input', '  -p pathname\tuse PATHNAME as the full pathname of NAME',
    '  -r\tforget all remembered locations', '  -t\tprint the remembered location of each NAME, preceding', '\t\teach location with the corresponding NAME if multiple', '\t\tNAMEs are given',
    'Arguments:', '  NAME\tEach NAME is searched for in $PATH and added to the list', '\t\tof remembered commands.', '', 'Exit Status:', 'Returns success unless NAME is not found or an invalid option is given.'],
};
/** help 有說明的內建指令 */
export const HELP_TOPICS = new Set(Object.keys(SHORT));
/** builtin_help()：「名稱: 用法」，後面每一行前面空四格（printf("%*s%s\n", BASE_INDENT, " ", …)） */
export const builtinHelp = (name) => [`${name}: ${SHORT[name]}`, ...LONG[name].map((l) => '    ' + l)];

const ERR = '-bash: '; // 登入的 shell：get_name_for_error() 是 $0 的 -bash
/**
 * internal_getopt：回傳 { opts: [[字母, 參數]], rest } 或 { lines, code }（--help 是說明、結束狀態 2；不認得的選項 invalid option 加 usage、2）。
 * 單獨的 - 不是選項；-- 是選項的結束；--help 在任何一個字的開頭都算
 */
function getopt(name, words, spec) {
  const opts = [];
  let k = 0;
  const usage = (l) => ({ lines: [...l.map((t) => ({ t, e: true })), { t: `${name}: usage: ${SHORT[name]}`, e: true }], code: 2 });
  while (k < words.length) {
    const w = words[k];
    if (w[0] !== '-' || w.length === 1) break;
    if (w === '--help') return { lines: builtinHelp(name).map((t) => ({ t })), code: 2 };
    if (w === '--') { k++; break; }
    for (let j = 1; j < w.length; j++) {
      const c = w[j], at = spec.indexOf(c);
      if (c === ':' || at < 0) return usage([`${ERR}${name}: -${c}: invalid option`]);
      if (spec[at + 1] === ':') {
        if (w.length > j + 1) { opts.push([c, w.slice(j + 1)]); break; }
        if (k + 1 < words.length) { k++; opts.push([c, words[k]]); break; }
        return usage([`${ERR}${name}: -${c}: option requires an argument`]);
      }
      opts.push([c, null]);
    }
    k++;
  }
  return { opts, rest: words.slice(k) };
}

/* ---------- describe_command（type.def） ---------- */

const F = { ALL: 1, SHORTDESC: 2, REUSABLE: 4, TYPE: 8, PATH_ONLY: 0x10, FORCE_PATH: 0x20, NOFUNCS: 0x40, ABSPATH: 0x80, STDPATH: 0x100 };
/** sh_single_quote */
const sq = (v) => `'${String(v).split("'").join("'\\''")}'`;

/** describe_command：回傳 { lines, found }（hash 表裡的找到時 times_found 加一，和 bash 一樣） */
function describe(cmd, fl, ctx) {
  const lines = [], put = (t) => lines.push({ t }), all = (fl & F.ALL) !== 0;
  let found = 0;
  const kind = (word, short, reuse) => {
    if (fl & F.TYPE) put(word);
    else if (fl & F.SHORTDESC) put(short);
    else if (fl & F.REUSABLE) put(reuse);
    found = 1;
  };
  const al = ctx.alias || {};
  if (!(fl & F.FORCE_PATH) && Object.prototype.hasOwnProperty.call(al, cmd)) {
    kind('alias', `${cmd} is aliased to \`${al[cmd]}'`, `alias ${cmd}=${sq(al[cmd])}`);
    if (!all) return { lines, found };
  }
  if (!(fl & F.FORCE_PATH) && BASH_KEYWORDS.has(cmd)) {
    kind('keyword', `${cmd} is a shell keyword`, cmd);
    if (!all) return { lines, found };
  }
  if (!(fl & F.FORCE_PATH) && BASH_BUILTINS.has(cmd)) {
    kind('builtin', `${cmd} is a shell builtin`, cmd);
    if (!all) return { lines, found };
  }
  if (cmd.includes('/')) {
    if (isExec(cmd, ctx) && !isDir(cmd, ctx)) {
      if (fl & F.TYPE) put('file'); else if (fl & F.SHORTDESC) put(`${cmd} is ${cmd}`); else if (fl & (F.REUSABLE | F.PATH_ONLY)) put(cmd);
      return { lines, found: 1 };
    }
  }
  const file = (p) => {
    if (fl & F.TYPE) put('file'); else if (fl & F.SHORTDESC) put(`${cmd} is ${p}`); else if (fl & (F.REUSABLE | F.PATH_ONLY)) put(p);
  };
  if (!all || (fl & F.FORCE_PATH)) {
    const h = cmd.includes('/') ? null : phashSearch(ctx, cmd);
    if (h) {
      if (fl & F.TYPE) put('file'); else if (fl & F.SHORTDESC) put(`${cmd} is hashed (${h})`); else if (fl & (F.REUSABLE | F.PATH_ONLY)) put(h);
      return { lines, found: 1 };
    }
  }
  if (cmd.includes('/')) return { lines, found };
  const ps = pathSearch(cmd, fl & F.STDPATH ? STD_PATH : ctx.vars.PATH, ctx, all && !(fl & F.STDPATH));
  for (const p0 of ps) {
    // 從目前的目錄找到的（./x）：command -V 換成絕對路徑
    const p = fl & F.ABSPATH && !p0.startsWith('/') ? normPath(p0, cwdOf(ctx)) : p0;
    file(p);
    found = 1;
  }
  return { lines, found };
}

/** type [-afptP] name [name ...]：回傳 { lines: [{ t, e（stderr） }], code } */
export function typeBuiltin(words0, ctx) {
  if (!words0.length) return { lines: [], code: 0 };
  // 舊的寫法 -type / --type、-path、-all 先換成 -t、-p、-a
  const words = [...words0];
  for (let k = 0; k < words.length && words[k][0] === '-'; k++) {
    const f = words[k].slice(1);
    if (f === 'type' || f === '-type') words[k] = '-t'; else if (f === 'path' || f === '-path') words[k] = '-p'; else if (f === 'all' || f === '-all') words[k] = '-a';
  }
  const g = getopt('type', words, 'afptP');
  if (g.lines) return g;
  let fl = F.SHORTDESC;
  for (const [c] of g.opts) {
    if (c === 'a') fl |= F.ALL;
    else if (c === 'f') fl |= F.NOFUNCS;
    else if (c === 'p') { fl |= F.PATH_ONLY; fl &= ~(F.TYPE | F.SHORTDESC); }
    else if (c === 't') { fl |= F.TYPE; fl &= ~(F.PATH_ONLY | F.SHORTDESC); }
    else if (c === 'P') { fl |= F.PATH_ONLY | F.FORCE_PATH; fl &= ~(F.TYPE | F.SHORTDESC); }
  }
  const lines = [];
  let failed = 0;
  for (const n of g.rest) {
    const r = describe(n, fl, ctx);
    lines.push(...r.lines);
    if (!r.found && !(fl & (F.PATH_ONLY | F.TYPE))) lines.push({ t: `${ERR}type: ${n}: not found`, e: true });
    if (!r.found) failed++;
  }
  return { lines, code: failed ? 1 : 0 };
}

/**
 * command [-pVv] command [arg ...]：-v / -V 回傳 { lines, code }；不然回傳 { run: 要執行的字（從第幾個字開始）, stdpath }。
 * 沒有指令的話什麼都不做（結束狀態 0）
 */
export function commandBuiltin(words, ctx) {
  const g = getopt('command', words, 'pvV');
  if (g.lines) return g;
  let verbose = 0, std = 0;
  for (const [c] of g.opts) { if (c === 'p') std = F.STDPATH; else if (c === 'V') verbose = F.SHORTDESC | F.ABSPATH; else if (c === 'v') verbose = F.REUSABLE; }
  if (!g.rest.length) return { lines: [], code: 0 };
  if (verbose) {
    const lines = [];
    let any = 0;
    for (const n of g.rest) {
      const r = describe(n, verbose | std, ctx);
      lines.push(...r.lines);
      if (!r.found && verbose !== F.REUSABLE) lines.push({ t: `${ERR}command: ${n}: not found`, e: true });
      any += r.found;
    }
    return { lines, code: any ? 0 : 1 };
  }
  return { run: words.length - g.rest.length, stdpath: !!std };
}

/** printable_filename(…, 1)：有 shell 的特殊字元才加引號 */
const pf = (s) => (/^[\w/.,:@%+=-]+$/.test(s) ? s : sq(s));

/** hash [-lr] [-p pathname] [-dt] [name ...] */
export function hashBuiltin(words, ctx) {
  const g = getopt('hash', words, 'dlp:rt');
  if (g.lines) return g;
  let del = false, list = false, port = false, expunge = false, pathname = null;
  for (const [c, a] of g.opts) { if (c === 'd') del = true; else if (c === 'l') port = true; else if (c === 'p') pathname = a; else if (c === 'r') expunge = true; else if (c === 't') list = true; }
  const lines = [], out = (t) => lines.push({ t }), err = (t) => lines.push({ t: ERR + 'hash: ' + t, e: true });
  const rest = g.rest;
  if (!rest.length && (del || list)) { err(`${del ? '-d' : '-t'}: option requires an argument`); return { lines, code: 1 }; }
  if (!rest.length && !expunge) {
    const t = walk(ctx);
    if (t.length) {
      if (!port) out('hits\tcommand');
      for (const x of t) out(port ? `builtin hash -p ${pf(x.path)} ${pf(x.name)}` : `${String(x.hits).padStart(4)}\t${x.path}`);
    } else if (!port) out('hash: hash table empty');
    return { lines, code: 0 };
  }
  if (expunge) phashFlush(ctx);
  if (list) {
    let ok = true;
    for (const n of rest) {
      const p = phashSearch(ctx, n);
      if (p == null) { ok = false; err(`${n}: not found`); continue; }
      out(port ? `builtin hash -p ${p} ${n}` : rest.length > 1 ? `${n}\t${p}` : p);
    }
    return { lines, code: ok ? 0 : 1 };
  }
  let code = 0;
  for (const w of rest) {
    if (w.includes('/')) continue;
    if (pathname != null) {
      if (isDir(pathname, ctx)) { err(`${pathname}: Is a directory`); code = 1; } else phashInsert(ctx, w, pathname, 0);
    } else if (del) {
      if (phashRemove(ctx, w)) { err(`${w}: not found`); code = 1; }
    } else if (!BASH_BUILTINS.has(w)) {
      // add_hashed_command：先拿掉，再照 PATH 找；找到的 times_found 是 0
      phashRemove(ctx, w);
      const p = pathSearch(w, ctx.vars.PATH, ctx)[0];
      if (p) phashInsert(ctx, w, p, 0); else { err(`${w}: not found`); code = 1; }
    }
  }
  return { lines, code };
}

/**
 * Debian 的 which（sh 腳本）：which [-a] args。argv0 是 bash 找到 which 的路徑（腳本的 $0，Usage 那一行用）。
 * 選項由 dash 的 getopts 處理：不認得的印 Illegal option -x（stderr），腳本再印 Usage（stdout），結束狀態 2。
 * 沒有參數是 1；每一個都找到才是 0
 */
export function whichCmd(argv, ctx, envPath, argv0 = '/usr/bin/which') {
  const lines = [];
  let k = 0, all = false;
  for (; k < argv.length; k++) {
    const w = argv[k];
    if (w[0] !== '-' || w === '-') break;
    if (w === '--') { k++; break; }
    for (const c of w.slice(1)) {
      if (c === 'a') all = true;
      else return { lines: [{ t: `Illegal option -${c}`, e: true }, { t: `Usage: ${argv0} [-a] args` }], code: 2 };
    }
  }
  const progs = argv.slice(k);
  let ret = progs.length ? 0 : 1;
  // PATH 是空的：$PATH 展開沒有任何一個字，迴圈一次都不跑
  const dirs = envPath == null || envPath === '' ? [] : String(envPath).split(':');
  for (const p of progs) {
    let ok = false;
    if (p.includes('/')) {
      if (isExec(p, ctx) && !isDir(p, ctx)) { lines.push({ t: p }); ok = true; }
    } else {
      for (const d0 of dirs) {
        const d = d0 === '' ? '.' : d0, full = `${d}/${p}`;
        if (isExec(full, ctx) && !isDir(full, ctx)) { lines.push({ t: full }); ok = true; if (!all) break; }
      }
    }
    if (!ok) ret = 1;
  }
  return { lines, code: ret };
}
