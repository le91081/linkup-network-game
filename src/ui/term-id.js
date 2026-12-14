/**
 * 這台電腦與使用者是誰：coreutils 的 uname、id、groups、whoami（src/uname.c、id.c、groups.c、group-list.c、whoami.c；
 * 照 9.7 的原始碼，Ubuntu 24.04 是 9.4，這幾支程式之間沒有改輸出）。
 * 核心是 Ubuntu 24.04 的 6.8.0-45-generic（uname -v 的建置時間照真的那一版）；Ubuntu 的 coreutils 讓 -p、-i 印出 x86_64（-a 有三個 x86_64）。
 * 使用者與群組照 base-passwd 的固定編號（adm 4、cdrom 24、sudo 27、dip 30、plugdev 46）；安裝時建立的第一個使用者是 1000
 */

export const KERNEL = { sysname: 'Linux', release: '6.8.0-45-generic', version: '#45-Ubuntu SMP PREEMPT_DYNAMIC Fri Aug 30 12:02:04 UTC 2024', machine: 'x86_64', os: 'GNU/Linux' };

/** gnulib 的 quote()：C.UTF-8 用 ‘ ’ */
const q = (s) => `‘${s}’`;
const TRY = (p) => `Try '${p} --help' for more information.`;
const HELP_OPT = ['      --help        display this help and exit', '      --version     output version information and exit'];
/** emit_ancillary_info()：LC_MESSAGES 不是 en_ 開頭（C.UTF-8）所以有翻譯那一行 */
const ANCILLARY = (p) => ['', 'GNU coreutils online help: <https://www.gnu.org/software/coreutils/>', 'Report any translation bugs to <https://translationproject.org/team/>',
  `Full documentation <https://www.gnu.org/software/coreutils/${p}>`, `or available locally via: info '(coreutils) ${p} invocation'`];
const VERSION = (p, by) => [`${p} (GNU coreutils) 9.4`, 'Copyright (C) 2023 Free Software Foundation, Inc.', 'License GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.',
  'This is free software: you are free to change and redistribute it.', 'There is NO WARRANTY, to the extent permitted by law.', '', `Written by ${by}.`];

const HELP = {
  uname: ['Usage: uname [OPTION]...', 'Print certain system information.  With no OPTION, same as -s.', '',
    '  -a, --all                print all information, in the following order,', '                             except omit -p and -i if unknown:',
    '  -s, --kernel-name        print the kernel name', '  -n, --nodename           print the network node hostname', '  -r, --kernel-release     print the kernel release',
    '  -v, --kernel-version     print the kernel version', '  -m, --machine            print the machine hardware name', '  -p, --processor          print the processor type (non-portable)',
    '  -i, --hardware-platform  print the hardware platform (non-portable)', '  -o, --operating-system   print the operating system', ...HELP_OPT, ...ANCILLARY('uname')],
  id: ['Usage: id [OPTION]... [USER]...', 'Print user and group information for each specified USER,', 'or (when USER omitted) for the current process.', '',
    '  -a             ignore, for compatibility with other versions', '  -Z, --context  print only the security context of the process', '  -g, --group    print only the effective group ID',
    '  -G, --groups   print all group IDs', '  -n, --name     print a name instead of a number, for -u,-g,-G', '  -r, --real     print the real ID instead of the effective ID, with -u,-g,-G',
    '  -u, --user     print only the effective user ID', '  -z, --zero     delimit entries with NUL characters, not whitespace;', '                   not permitted in default format',
    ...HELP_OPT, '', 'Without any OPTION, print some useful set of identified information.', ...ANCILLARY('id')],
  groups: ['Usage: groups [OPTION]... [USERNAME]...', 'Print group memberships for each USERNAME or, if no USERNAME is specified, for',
    'the current process (which may differ if the groups database has changed).', ...HELP_OPT, ...ANCILLARY('groups')],
  whoami: ['Usage: whoami [OPTION]...', 'Print the user name associated with the current effective user ID.', 'Same as id -un.', '', ...HELP_OPT, ...ANCILLARY('whoami')],
};
const AUTHORS = { uname: 'David MacKenzie', id: 'Arnold Robbins and David MacKenzie', groups: 'David MacKenzie and James Youngman', whoami: 'Richard Mlynarik' };

/**
 * getopt_long（GNU 的，會把選項與參數重新排列）：longs 是 [[名稱, 代號]]（這幾支程式的長選項都不帶參數）。
 * 回傳 { opts, ops } 或 { lines, code }（--help / --version 是 0，錯誤是 1）
 */
function getoptLong(p, argv, shorts, longs) {
  const opts = [], ops = [];
  const all = [...longs, ['help', 'help'], ['version', 'version']];
  const fail = (t) => ({ lines: [{ t, e: true }, { t: TRY(p), e: true }], code: 1 });
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (a === '--') { ops.push(...argv.slice(k + 1)); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('='), name = eq < 0 ? a.slice(2) : a.slice(2, eq);
      const exact = all.find((x) => x[0] === name), cands = exact ? [exact] : all.filter((x) => x[0].startsWith(name));
      if (!cands.length) return fail(`${p}: unrecognized option '${a}'`);
      if (new Set(cands.map((x) => x[1])).size > 1) return fail(`${p}: option '--${name}' is ambiguous; possibilities:${cands.map((x) => ` '--${x[0]}'`).join('')}`);
      if (eq >= 0) return fail(`${p}: option '--${cands[0][0]}' doesn't allow an argument`);
      const id = cands[0][1];
      if (id === 'help') return { lines: HELP[p].map((t) => ({ t })), code: 0 };
      if (id === 'version') return { lines: VERSION(p, AUTHORS[p]).map((t) => ({ t })), code: 0 };
      opts.push(id);
      continue;
    }
    if (a.startsWith('-') && a !== '-') {
      for (const ch of a.slice(1)) { if (!shorts.includes(ch)) return fail(`${p}: invalid option -- '${ch}'`); opts.push(ch); }
      continue;
    }
    ops.push(a);
  }
  return { opts, ops };
}

/** uname [OPTION]...：欄位的順序固定（-s -n -r -v -m -p -i -o），中間一個空白 */
export function unameCmd(argv, o = {}) {
  const g = getoptLong('uname', argv, 'asnrvmpio', [['all', 'a'], ['kernel-name', 's'], ['sysname', 's'], ['nodename', 'n'], ['kernel-release', 'r'], ['release', 'r'],
    ['kernel-version', 'v'], ['machine', 'm'], ['processor', 'p'], ['hardware-platform', 'i'], ['operating-system', 'o']]);
  if (g.lines) return g;
  if (g.ops.length) return { lines: [{ t: `uname: extra operand ${q(g.ops[0])}`, e: true }, { t: TRY('uname'), e: true }], code: 1 };
  const on = new Set(g.opts.includes('a') ? 'snrvmpio' : g.opts.length ? g.opts : ['s']);
  const K = o.kernel || KERNEL, f = { s: K.sysname, n: o.host || 'localhost', r: K.release, v: K.version, m: K.machine, p: K.machine, i: K.machine, o: K.os };
  return { lines: [{ t: [...'snrvmpio'].filter((c) => on.has(c)).map((c) => f[c]).join(' ') }], code: 0 };
}

/* ---------- 使用者與群組（/etc/passwd、/etc/group） ---------- */

const SYS_USERS = [['root', 0, 0], ['daemon', 1, 1], ['bin', 2, 2], ['sys', 3, 3], ['sync', 4, 65534], ['games', 5, 60], ['man', 6, 12], ['lp', 7, 7], ['mail', 8, 8], ['news', 9, 9],
  ['uucp', 10, 10], ['proxy', 13, 13], ['www-data', 33, 33], ['backup', 34, 34], ['list', 38, 38], ['_apt', 42, 65534], ['nobody', 65534, 65534]];
const SYS_GROUPS = [['root', 0], ['daemon', 1], ['bin', 2], ['sys', 3], ['adm', 4], ['tty', 5], ['disk', 6], ['lp', 7], ['mail', 8], ['news', 9], ['uucp', 10], ['man', 12], ['proxy', 13],
  ['kmem', 15], ['dialout', 20], ['fax', 21], ['voice', 22], ['cdrom', 24], ['floppy', 25], ['tape', 26], ['sudo', 27], ['audio', 29], ['dip', 30], ['www-data', 33], ['backup', 34],
  ['operator', 37], ['list', 38], ['src', 40], ['shadow', 42], ['utmp', 43], ['video', 44], ['sasl', 45], ['plugdev', 46], ['staff', 50], ['games', 60], ['users', 100], ['nogroup', 65534]];
/** Docker 安裝時用 groupadd -r 建立的 docker 群組（系統群組，編號從 999 往下找沒用過的；這裡固定是 988） */
export const DOCKER_GID = 988;

/** ctx：{ user（登入的帳號，uid / gid 1000）, docker（這個帳號在 docker 群組）, root（sudo：有效的使用者是 root） } */
function db(ctx) {
  const users = [...SYS_USERS, [ctx.user, 1000, 1000]], groups = [...SYS_GROUPS, [ctx.user, 1000]];
  if (ctx.docker) groups.push(['docker', DOCKER_GID]);
  const sup = [4, 24, 27, 30, 46, ...(ctx.docker ? [DOCKER_GID] : [])];
  // getgrouplist：主要群組在最前面，之後是 /etc/group 裡有這個帳號的
  const member = (name, gid) => [gid, ...(name === ctx.user ? sup : [])];
  return {
    byName: (n) => users.find((u) => u[0] === n), byUid: (u) => users.find((x) => x[1] === u), grName: (g) => (groups.find((x) => x[1] === g) || [])[0], member,
  };
}

/** parse_user_spec：先當名稱找，找不到又全是數字的話當 UID */
const lookup = (d, spec) => (spec === '' ? null : d.byName(spec) || (/^\d+$/.test(spec) ? d.byUid(+spec) : null));

/** id [OPTION]... [USER]... */
export function idCmd(argv, ctx) {
  const g = getoptLong('id', argv, 'agnruzGZ', [['context', 'Z'], ['group', 'g'], ['groups', 'G'], ['name', 'n'], ['real', 'r'], ['user', 'u'], ['zero', 'z']]);
  if (g.lines) return g;
  const has = (c) => g.opts.includes(c), fail = (t) => ({ lines: [{ t: `id: ${t}`, e: true }], code: 1 });
  if (has('Z')) return fail('--context (-Z) works only on an SELinux-enabled kernel');
  const ju = has('u'), jg = has('g'), jG = has('G'), name = has('n'), real = has('r'), zero = has('z');
  if (ju + jg + jG > 1) return fail('cannot print "only" of more than one choice');
  const deflt = !(ju || jg || jG);
  if (deflt && (real || name)) return fail('printing only names or real IDs requires -u, -g, or -G');
  if (deflt && zero) return fail('option --zero not permitted in default format');
  const d = db(ctx), lines = [];
  let ok = true, buf = '';
  const userOf = (uid) => (name ? (d.byUid(uid) || [String(uid)])[0] : String(uid));
  const grp = (gid) => (name ? d.grName(gid) ?? String(gid) : String(gid));
  const stuff = (pwName, ruid, rgid, euid, egid, multi) => {
    if (ju) buf += userOf(real ? ruid : euid);
    else if (jg) buf += grp(real ? rgid : egid);
    else if (jG) {
      // print_group_list：真的主要群組、有效的（不一樣的話）、其他的（跳過那兩個）
      const ids = [rgid, ...(egid !== rgid ? [egid] : []), ...d.member(pwName ?? (d.byUid(ruid) || [])[0], pwName ? rgid : egid).filter((x) => x !== rgid && x !== egid)];
      buf += ids.map(grp).join(zero ? '\0' : ' ');
    } else {
      const un = (u) => { const x = d.byUid(u); return x ? `(${x[0]})` : ''; }, gn = (x) => { const n = d.grName(x); return n != null ? `(${n})` : ''; };
      let t = `uid=${ruid}${un(ruid)} gid=${rgid}${gn(rgid)}`;
      if (euid !== ruid) t += ` euid=${euid}${un(euid)}`;
      if (egid !== rgid) t += ` egid=${egid}${gn(egid)}`;
      const list = [...new Set(d.member(pwName ?? (d.byUid(euid) || [])[0], pwName ? rgid : egid))];
      if (list.length) t += ' groups=' + list.map((x) => `${x}${gn(x)}`).join(',');
      buf += t;
    }
    if (zero && jG && multi) buf += '\0\0'; else buf += zero ? '\0' : '\n';
  };
  const flush = () => { if (buf) { for (const l of buf.replace(/\n$/, '').split('\n')) lines.push({ t: l }); buf = ''; } };
  if (g.ops.length) {
    const multi = g.ops.length > 1;
    for (const spec of g.ops) {
      const pw = lookup(d, spec);
      if (!pw) { flush(); lines.push({ t: `id: ${q(spec)}: no such user`, e: true }); ok = false; continue; }
      stuff(pw[0], pw[1], pw[2], pw[1], pw[2], multi);
    }
  } else {
    const me = ctx.root ? d.byUid(0) : d.byName(ctx.user);
    stuff(null, me[1], me[2], me[1], me[2], false);
  }
  flush();
  return { lines, code: ok ? 0 : 1 };
}

/** groups [USERNAME]...：沒有名稱是這個程序的群組；有名稱的前面加「名稱 : 」 */
export function groupsCmd(argv, ctx) {
  const g = getoptLong('groups', argv, '', []);
  if (g.lines) return g;
  const d = db(ctx), lines = [], list = (name, gid) => [...new Set(d.member(name, gid))].map((x) => d.grName(x) ?? String(x)).join(' ');
  if (!g.ops.length) { const me = ctx.root ? d.byUid(0) : d.byName(ctx.user); return { lines: [{ t: list(me[0], me[2]) }], code: 0 }; }
  let ok = true;
  for (const n of g.ops) {
    const pw = d.byName(n);
    if (!pw) { lines.push({ t: `groups: ${q(n)}: no such user`, e: true }); ok = false; continue; }
    lines.push({ t: `${n} : ${list(pw[0], pw[2])}` });
  }
  return { lines, code: ok ? 0 : 1 };
}

/** whoami：有效的使用者的名稱（sudo 是 root） */
export function whoamiCmd(argv, ctx) {
  const g = getoptLong('whoami', argv, '', []);
  if (g.lines) return g;
  if (g.ops.length) return { lines: [{ t: `whoami: extra operand ${q(g.ops[0])}`, e: true }, { t: TRY('whoami'), e: true }], code: 1 };
  return { lines: [{ t: ctx.root ? 'root' : ctx.user }], code: 0 };
}
