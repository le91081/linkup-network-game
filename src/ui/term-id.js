/**
 * 這台電腦與使用者是誰：coreutils 的 uname、id、groups、whoami（src/uname.c、id.c、groups.c、group-list.c、whoami.c；
 * 照 9.7 的原始碼，Ubuntu 24.04 是 9.4，這幾支程式之間沒有改輸出）。
 * 核心是 Ubuntu 24.04 的 6.8.0-45-generic（uname -v 的建置時間照真的那一版）；Ubuntu 的 coreutils 讓 -p、-i 印出 x86_64（-a 有三個 x86_64）。
 * 使用者與群組照 base-passwd 3.6 的固定編號（adm 4、cdrom 24、sudo 27、dip 30、plugdev 46）；安裝時建立的第一個使用者是 1000。
 * 也有 hostname 3.23（Debian 的 hostname 套件，連同 dnsdomainname、domainname、nisdomainname、ypdomainname）、
 * glibc 的 getent（nss/getent.c），和 /etc/passwd、/etc/group、/etc/hosts（Ubuntu 安裝程式 subiquity 寫的）的內容
 */
import { acctUid, OS_GROUPS, OS_PASSWD, PKG_ACCTS, pkgUsers } from '../engine/procs.js';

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
 * glibc 的 getopt_long：選項與參數會重新排列（-- 之後的都是參數）。shorts 像 'aAdfbF:h?iIsVy'（後面有 : 的要帶參數）；
 * longs 是 [[名稱, 代號, 要帶參數]]，長選項可以只打開頭（不會有兩種意思的話）。
 * 回傳 { opts: [{ id, arg }], ops }；遇到錯誤時最後一個是 { err: 訊息 }（getopt 回 '?'），後面的就不看了
 */
export function getopt(p, argv, shorts, longs) {
  const opts = [], ops = [], stop = (err) => { opts.push({ err }); return { opts, ops }; };
  const needs = (ch) => { const i = shorts.indexOf(ch); return i >= 0 && shorts[i + 1] === ':'; };
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (a === '--') { ops.push(...argv.slice(k + 1)); break; }
    if (a.startsWith('--')) {
      const body = a.slice(2), eq = body.indexOf('='), name = eq < 0 ? body : body.slice(0, eq);
      const exact = longs.find((x) => x[0] === name), cands = exact ? [exact] : longs.filter((x) => x[0].startsWith(name));
      if (!cands.length) return stop(`${p}: unrecognized option '--${body}'`);
      // 開頭一樣的有好幾個：代號與要不要參數都一樣才不算兩種意思（--fqdn 與 --long 是同一個）
      if (new Set(cands.map((x) => `${x[1]}|${!!x[2]}`)).size > 1) return stop(`${p}: option '--${body}' is ambiguous; possibilities:${cands.map((x) => ` '--${x[0]}'`).join('')}`);
      const L = cands[0];
      if (!L[2] && eq >= 0) return stop(`${p}: option '--${L[0]}' doesn't allow an argument`);
      let arg;
      if (L[2]) {
        if (eq >= 0) arg = body.slice(eq + 1);
        else if (k + 1 < argv.length) arg = argv[++k];
        else return stop(`${p}: option '--${L[0]}' requires an argument`);
      }
      opts.push({ id: L[1], arg });
      continue;
    }
    if (a.length > 1 && a[0] === '-') {
      for (let j = 1; j < a.length; j++) {
        const ch = a[j];
        if (ch === ':' || !shorts.includes(ch)) return stop(`${p}: invalid option -- '${ch}'`);
        if (!needs(ch)) { opts.push({ id: ch }); continue; }
        let arg = a.slice(j + 1);
        if (!arg) { if (k + 1 < argv.length) arg = argv[++k]; else return stop(`${p}: option requires an argument -- '${ch}'`); }
        opts.push({ id: ch, arg });
        break;
      }
      continue;
    }
    ops.push(a);
  }
  return { opts, ops };
}

/** coreutils：getopt_long 加上 --help、--version（遇到就印出來結束）；回傳 { opts（代號）, ops } 或 { lines, code }（錯誤是 1） */
function getoptLong(p, argv, shorts, longs) {
  const g = getopt(p, argv, shorts, [...longs, ['help', 'help'], ['version', 'version']]), ids = [];
  for (const o of g.opts) {
    if (o.err) return { lines: [{ t: o.err, e: true }, { t: TRY(p), e: true }], code: 1 };
    if (o.id === 'help') return { lines: HELP[p].map((t) => ({ t })), code: 0 };
    if (o.id === 'version') return { lines: VERSION(p, AUTHORS[p]).map((t) => ({ t })), code: 0 };
    ids.push(o.id);
  }
  return { opts: ids, ops: g.ops };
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

const NOLOGIN = '/usr/sbin/nologin';
/** base-passwd 3.6 的 passwd.master：[名稱, UID, GID, GECOS, 家目錄, shell]（裝好之後密碼欄是 x：真的密碼在 /etc/shadow） */
const SYS_USERS = [['root', 0, 0, 'root', '/root', '/bin/bash'], ['daemon', 1, 1, 'daemon', '/usr/sbin', NOLOGIN], ['bin', 2, 2, 'bin', '/bin', NOLOGIN], ['sys', 3, 3, 'sys', '/dev', NOLOGIN],
  ['sync', 4, 65534, 'sync', '/bin', '/bin/sync'], ['games', 5, 60, 'games', '/usr/games', NOLOGIN], ['man', 6, 12, 'man', '/var/cache/man', NOLOGIN], ['lp', 7, 7, 'lp', '/var/spool/lpd', NOLOGIN],
  ['mail', 8, 8, 'mail', '/var/mail', NOLOGIN], ['news', 9, 9, 'news', '/var/spool/news', NOLOGIN], ['uucp', 10, 10, 'uucp', '/var/spool/uucp', NOLOGIN], ['proxy', 13, 13, 'proxy', '/bin', NOLOGIN],
  ['www-data', 33, 33, 'www-data', '/var/www', NOLOGIN], ['backup', 34, 34, 'backup', '/var/backups', NOLOGIN], ['list', 38, 38, 'Mailing List Manager', '/var/list', NOLOGIN],
  ['irc', 39, 39, 'ircd', '/run/ircd', NOLOGIN], ['_apt', 42, 65534, '', '/nonexistent', NOLOGIN], ['nobody', 65534, 65534, 'nobody', '/nonexistent', NOLOGIN]];
/** base-passwd 3.6 的 group.master */
const SYS_GROUPS = [['root', 0], ['daemon', 1], ['bin', 2], ['sys', 3], ['adm', 4], ['tty', 5], ['disk', 6], ['lp', 7], ['mail', 8], ['news', 9], ['uucp', 10], ['man', 12], ['proxy', 13],
  ['kmem', 15], ['dialout', 20], ['fax', 21], ['voice', 22], ['cdrom', 24], ['floppy', 25], ['tape', 26], ['sudo', 27], ['audio', 29], ['dip', 30], ['www-data', 33], ['backup', 34],
  ['operator', 37], ['list', 38], ['irc', 39], ['src', 40], ['shadow', 42], ['utmp', 43], ['video', 44], ['sasl', 45], ['plugdev', 46], ['staff', 50], ['games', 60], ['users', 100], ['nogroup', 65534]];
/** lxd-installer 用 addgroup --system 建立的 lxd 群組（系統群組的編號是安裝時第一個沒用過的；這裡固定是 101） */
export const LXD_GID = 101;
/** Docker 安裝時用 groupadd -r 建立的 docker 群組（系統群組，編號從 999 往下找沒用過的；這裡固定是 988） */
export const DOCKER_GID = 988;
/** 24.04 的安裝程式（subiquity 用 user-setup 的清單）把第一個帳號加進 adm cdrom dip plugdev lxd（有這個群組的話），再加 sudo */
const FIRST_USER = ['adm', 'cdrom', 'sudo', 'dip', 'plugdev'];

/**
 * ctx：{ user（登入的帳號，uid / gid 1000）, docker（這個帳號在 docker 群組）, root（sudo：有效的使用者是 root）, dev（這台主機：關卡給的服務建的帳號） }
 * /etc/passwd：base-passwd 的、映像檔裡的套件建的（systemd-network、messagebus、syslog、sshd…）、安裝時建的第一個帳號、
 * 之後裝的服務的套件建的（postfix、bind…，UID 與 GID 從 110 往上）、之後 adduser 建的（FTP / SSH 的帳號：1001 起，也加進 users 群組）
 */
function db(ctx) {
  const dev = ctx.dev || null, pkgs = dev ? pkgUsers(dev) : [], others = ((dev && dev.ftpUsers) || []).map((u) => u.user).filter((u, i, a) => u && u !== ctx.user && u !== 'root' && a.indexOf(u) === i);
  const users = [...SYS_USERS, ...OS_PASSWD, [ctx.user, 1000, 1000, ctx.user, `/home/${ctx.user}`, '/bin/bash'],
    ...pkgs.map(([n, u]) => [n, u, u, ...(PKG_ACCTS[n] || ['', '/nonexistent', '/usr/sbin/nologin'])]),
    ...others.map((n) => { const u = acctUid(dev, ctx.user, n); return [n, u, u, ',,,', `/home/${n}`, '/bin/bash']; })];
  // /etc/group：[名稱, GID, 成員]，順序照檔案（base-passwd 的、映像檔裡套件建的、安裝時建的帳號自己的群組、之後的套件與帳號）。
  // adm 裡有 syslog（rsyslog 的 postinst 加的）與第一個帳號
  const groups = [...SYS_GROUPS.map(([n, g]) => [n, g, n === 'adm' ? ['syslog', ctx.user] : FIRST_USER.includes(n) ? [ctx.user] : n === 'users' ? others : []]),
    ...OS_GROUPS.map(([n, g]) => [n, g, n === 'lxd' ? [ctx.user] : []]), [ctx.user, 1000, []],
    ...pkgs.map(([n, u]) => [n, u, []]),
    ...(ctx.docker ? [['docker', DOCKER_GID, [ctx.user]]] : []),
    ...others.map((n) => [n, acctUid(dev, ctx.user, n), []])];
  // getgrouplist：主要群組在最前面，之後照 /etc/group 的順序是這個帳號有在成員裡的
  const member = (name, gid) => [gid, ...groups.filter((x) => x[2].includes(name) && x[1] !== gid).map((x) => x[1])];
  return {
    users, groups, member,
    byName: (n) => users.find((u) => u[0] === n), byUid: (u) => users.find((x) => x[1] === u),
    grName: (g) => (groups.find((x) => x[1] === g) || [])[0], grByName: (n) => groups.find((x) => x[0] === n), grByGid: (g) => groups.find((x) => x[1] === g),
  };
}
/** ps 用的帳號表：UID / GID 與名稱互查、一個帳號的補充群組（核心排好序的 Groups:） */
export function accounts(ctx) {
  const d = db(ctx);
  return {
    name: (u) => (d.byUid(u) || [])[0] ?? null, uidOf: (n) => (d.byName(n) || [])[1] ?? null,
    group: (g) => d.grName(g) ?? null, gidOf: (n) => (d.grByName(n) || [])[1] ?? null,
    gidOfUid: (u) => (d.byUid(u) || [null, null, u])[2],
    groupsOf: (u) => { const pw = d.byUid(u); return pw ? [...new Set(d.member(pw[0], pw[2]))].sort((a, b) => a - b) : []; },
  };
}
const pwLine = (u) => `${u[0]}:x:${u[1]}:${u[2]}:${u[3]}:${u[4]}:${u[5]}`, grLine = (g) => `${g[0]}:x:${g[1]}:${g[2].join(',')}`;
/** /etc/passwd 與 /etc/group 的內容（cat、grep 讀得到） */
export const passwdLines = (ctx) => db(ctx).users.map(pwLine);
export const groupLines = (ctx) => db(ctx).groups.map(grLine);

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

/* ---------- /etc/hosts 與名稱查詢（nsswitch.conf 的 hosts: files dns） ---------- */

/** subiquity 安裝時寫的 /etc/hosts（HOSTS_CONTENT）：host 是安裝時取的名稱（/etc/hostname） */
export const hostsLines = (host) => ['127.0.0.1 localhost', `127.0.1.1 ${host}`, '', '# The following lines are desirable for IPv6 capable hosts',
  '::1     ip6-localhost ip6-loopback', 'fe00::0 ip6-localnet', 'ff00::0 ip6-mcastprefix', 'ff02::1 ip6-allnodes', 'ff02::2 ip6-allrouters'];

const V4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
/** IPv6 位址展開成 8 段的數字（不是 IPv6 位址回傳 null） */
function expand6(s) {
  if (!/^[0-9a-fA-F:.]+$/.test(s) || !s.includes(':')) return null;
  let tail = [];
  const m = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (m) { if (!V4.test(m[2])) return null; const b = m[2].split('.').map(Number); tail = [(b[0] << 8) | b[1], (b[2] << 8) | b[3]]; s = m[1].endsWith('::') ? m[1] : m[1].slice(0, -1); }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const part = (x) => (x === '' ? [] : x.split(':'));
  const L = part(halves[0]), R = halves.length === 2 ? part(halves[1]) : [];
  if ([...L, ...R].some((x) => !/^[0-9a-fA-F]{1,4}$/.test(x))) return null;
  const n = L.length + R.length + tail.length;
  if (halves.length === 1 ? n !== 8 : n > 7) return null;
  return [...L.map((x) => parseInt(x, 16)), ...Array(8 - n).fill(0), ...R.map((x) => parseInt(x, 16)), ...tail];
}
/** inet_ntop（RFC 5952：最長的一串 0 用 ::，小寫） */
function ntop6(g) {
  let best = -1, len = 0;
  for (let i = 0; i < 8;) { if (g[i] !== 0) { i++; continue; } let j = i; while (j < 8 && g[j] === 0) j++; if (j - i > len && j - i > 1) { best = i; len = j - i; } i = j; }
  const hx = (a) => a.map((x) => x.toString(16)).join(':');
  return best < 0 ? hx(g) : `${hx(g.slice(0, best))}::${hx(g.slice(best + len))}`;
}
/** /etc/hosts 的每一筆：{ v6, txt（inet_ntop 之後的位址）, names（第一個是正式名稱，後面是別名） } */
function hostsDb(host) {
  if (host == null) return []; // getent -s 的服務沒有 files
  return hostsLines(host).map((l) => l.replace(/#.*/, '').trim()).filter(Boolean).map((l) => {
    const [ip, ...names] = l.split(/\s+/), g = expand6(ip);
    return { v6: !!g, txt: g ? ntop6(g) : ip, names };
  });
}
const named = (e, n) => e.names.some((x) => x.toLowerCase() === n.toLowerCase());
/** EAI_* → gai_strerror() */
const GAI = { noname: 'Name or service not known', again: 'Temporary failure in name resolution', nodata: 'No address associated with hostname' };
/** h_errno → hstrerror()（gethostbyname） */
const HERR = { noname: 'Unknown host', again: 'Host name lookup failure', nodata: 'No address associated with name' };
/** 兩個查詢的失敗合起來：有問不到的就是 again，有 NODATA（名稱有、只是沒有這一種位址）就是 nodata，其他的是找不到 */
const worst = (...rs) => (rs.some((r) => r && r.err === 'again') ? 'again' : rs.some((r) => r && r.err === 'nodata') ? 'nodata' : 'noname');

/**
 * getaddrinfo：/etc/hosts 先，找不到再問 DNS（ctx.dns(名稱, 4 | 6) → { ok, ip, canon } 或 { err: noname / again / nodata }）。
 * fam 0 是兩種都要（ctx.has6：這台有全域 IPv6 位址的話 IPv6 排前面，RFC 6724）；mapped（AI_V4MAPPED）：要 IPv6 卻只有 IPv4 的話用 ::ffff:a.b.c.d；
 * addrconfig（AI_ADDRCONFIG）：這台沒有的那一種位址不問。回傳 { addrs: [{ v6, txt }], canon } 或 { err }
 */
export function gai(name, ctx, { fam = 0, mapped = false, addrconfig = false } = {}) {
  const g6 = expand6(name);
  if (V4.test(name)) return fam === 6 && !mapped ? { err: 'noname' } : { addrs: [fam === 6 ? { v6: true, txt: '::ffff:' + name } : { v6: false, txt: name }], canon: name };
  if (g6) return fam === 4 ? { err: 'noname' } : { addrs: [{ v6: true, txt: ntop6(g6) }], canon: name };
  const map = (a) => (fam === 6 && !a.v6 ? { v6: true, txt: '::ffff:' + a.txt } : a);
  const ok6 = fam !== 4;
  const hit = hostsDb(ctx.etcHost).filter((e) => named(e, name));
  let found = hit.filter((e) => (e.v6 ? ok6 : fam !== 6));
  if (fam === 6 && mapped && !found.length) found = hit.filter((e) => !e.v6);
  if (found.length) return { addrs: found.map((e) => map({ v6: e.v6, txt: e.txt })), canon: found[0].names[0] };
  // DNS：A 與 AAAA（AI_ADDRCONFIG 的話這台沒有的那一種不問）
  const r6 = ok6 && !(addrconfig && !ctx.has6) ? ctx.dns(name, 6) : null;
  const r4 = (fam !== 6 || (mapped && !(r6 && r6.ok))) && !(addrconfig && ctx.has4 === false) ? ctx.dns(name, 4) : null;
  const a6 = r6 && r6.ok ? [{ v6: true, txt: r6.ip }] : [], a4 = r4 && r4.ok ? [map({ v6: false, txt: r4.ip })] : [];
  const addrs = ctx.has6 ? [...a6, ...a4] : [...a4, ...a6];
  if (!addrs.length) return { err: worst(r6, r4) };
  return { addrs, canon: (r4 && r4.ok ? r4 : r6).canon || name };
}

/**
 * gethostbyname2(名稱, AF_INET 或 AF_INET6)：回傳 { name（正式名稱）, aliases, addrs } 或 { err }。
 * files 用 AF_INET 讀 /etc/hosts 的時候 ::1 那一行當作 127.0.0.1，其他 IPv6 的行跳過（files-hosts.c）
 */
function hostent(name, af, ctx) {
  const fit = (e) => (af === 6 ? e.v6 : !e.v6 || e.txt === '::1');
  const hit = hostsDb(ctx.etcHost).filter((e) => fit(e) && named(e, name));
  if (hit.length) return { name: hit[0].names[0], aliases: hit[0].names.slice(1), addrs: hit.map((e) => (af === 4 && e.v6 ? '127.0.0.1' : e.txt)) };
  const r = ctx.dns(name, af);
  if (r && r.ok) return { name: r.canon || name, aliases: r.canon && r.canon !== name ? [name] : [], addrs: [r.ip] };
  return { err: r ? r.err || 'noname' : 'noname' };
}
/** gethostbyaddr：/etc/hosts 先（同樣把 ::1 當作 127.0.0.1），再問 DNS 的 PTR（ctx.ptr） */
function hostByAddr(txt, v6, ctx) {
  const hit = hostsDb(ctx.etcHost).find((e) => (v6 ? e.v6 && e.txt === txt : e.v6 ? e.txt === '::1' && txt === '127.0.0.1' : e.txt === txt));
  if (hit) return { name: hit.names[0], aliases: hit.names.slice(1), addrs: [txt] };
  const n = v6 ? null : ctx.ptr(txt);
  return n ? { name: n, aliases: [], addrs: [txt] } : null;
}
/** getent 的 print_hosts：每個位址一行「%-15s %s」，後面接別名 */
const hostRows = (h) => h.addrs.map((a) => `${a.padEnd(15)} ${h.name}${h.aliases.map((x) => ' ' + x).join('')}`);

/* ---------- hostname 3.23 ---------- */

export const HOSTNAME_PROGS = ['hostname', 'dnsdomainname', 'domainname', 'nisdomainname', 'ypdomainname'];
const HN_USAGE = [
  'Usage: hostname [-b] {hostname|-F file}         set host name (from file)',
  '       hostname [-a|-A|-d|-f|-i|-I|-s|-y]       display formatted name',
  '       hostname                                 display host name',
  '',
  '       {yp,nis,}domainname {nisdomain|-F file}  set NIS domain name (from file)',
  '       {yp,nis,}domainname                      display NIS domain name',
  '',
  '       dnsdomainname                            display dns domain name',
  '',
  '       hostname -V|--version|-h|--help          print info and exit',
  '',
  'Program name:',
  '       {yp,nis,}domainname=hostname -y',
  '       dnsdomainname=hostname -d',
  '',
  'Program options:',
  '    -a, --alias            alias names',
  '    -A, --all-fqdns        all long host names (FQDNs)',
  '    -b, --boot             set default hostname if none available',
  '    -d, --domain           DNS domain name',
  '    -f, --fqdn, --long     long host name (FQDN)',
  '    -F, --file             read host name or NIS domain name from given file',
  '    -i, --ip-address       addresses for the host name',
  '    -I, --all-ip-addresses all addresses for the host',
  '    -s, --short            short host name',
  '    -y, --yp, --nis        NIS/YP domain name',
  '',
  'Description:',
  '   This command can get or set the host name or the NIS domain name. You can',
  '   also get the DNS domain or the FQDN (fully qualified domain name).',
  '   Unless you are using bind or NIS for host lookups you can change the',
  '   FQDN (Fully Qualified Domain Name) and the DNS domain name (which is',
  '   part of the FQDN) in the /etc/hosts file.',
];
const HN_LONGS = [['domain', 'd'], ['boot', 'b'], ['file', 'F', true], ['fqdn', 'f'], ['all-fqdns', 'A'], ['help', 'h'], ['long', 'f'], ['short', 's'], ['version', 'V'],
  ['alias', 'a'], ['ip-address', 'i'], ['all-ip-addresses', 'I'], ['nis', 'y'], ['yp', 'y']];
const alnum = (c) => /^[A-Za-z0-9]$/.test(c || '');
/** check_name：開頭結尾是英數字，只能有英數字、-、.，- 不能挨著 .，不能有 .. */
function checkName(n) {
  if (!n.length || !alnum(n[0]) || !alnum(n[n.length - 1])) return false;
  for (let i = 0; i < n.length; i++) {
    const c = n[i];
    if (!alnum(c) && c !== '-' && c !== '.') return false;
    if (c === '-' && (n[i - 1] === '.' || n[i + 1] === '.')) return false;
    if (c === '.' && n[i - 1] === '.') return false;
  }
  return true;
}

/**
 * hostname（argv0 是 dnsdomainname / domainname / nisdomainname / ypdomainname 的話預設的動作不一樣）。
 * ctx：{ host（核心的主機名稱）, etcHost（/etc/hostname：/etc/hosts 裡 127.0.1.1 的那個）, nis（NIS 網域，沒設是 null）, root,
 *   addrs（-I：網路卡上的位址，照 getifaddrs 的順序）, has4, has6, dns、ptr（DNS 查詢）, readFile(路徑) → 行 | null, setHost(名稱), setNis(名稱) }
 * usage() 是 exit(-1)：結束狀態 255（-h、--help 也是）
 */
export function hostnameCmd(argv0, argv, ctx) {
  const prog = String(argv0).split('/').pop();
  let type = { dnsdomainname: 'DNS', domainname: 'NIS', ypdomainname: 'NIS_DEF', nisdomainname: 'NIS_DEF' }[prog] || 'DEFAULT';
  const lines = [], say = (t) => lines.push({ t }), done = (code = 0) => ({ lines, code });
  const usage = (toErr) => { for (const t of HN_USAGE) lines.push({ t, e: toErr }); return done(255); };
  const errx = (t) => { lines.push({ t: `${prog}: ${t}`, e: true }); return done(1); };
  const g = getopt(prog, argv, 'aAdfbF:h?iIsVy', HN_LONGS);
  let boot = false, file = null;
  for (const o of g.opts) {
    // getopt 回 '?'（不認得的選項、少了參數）跟 -h 一樣是 usage(stdout)
    if (o.err) { lines.push({ t: o.err, e: true }); return usage(false); }
    const T = { d: 'DNS', a: 'ALIAS', f: 'FQDN', A: 'ALL_FQDNS', i: 'IP', I: 'ALL_IPS', s: 'SHORT', y: 'NIS_DEF' }[o.id];
    if (T) type = T;
    else if (o.id === 'b') boot = true;
    else if (o.id === 'F') file = o.arg;
    else if (o.id === 'V') { say('hostname 3.23'); return done(0); }
    else return usage(false);
  }
  let name = null;
  if (file != null) {
    const f = ctx.readFile(file);
    if (f == null) { if (!boot) return errx('No such file or directory'); }
    else {
      // read_file：跳過空行與 # 開頭的，用第一行（全部都跳過的話，留下的是最後讀到的那一行）
      name = '';
      for (const l of f) { name = l + '\n'; if (l === '' || l.startsWith('#')) continue; name = l; break; }
    }
    if (boot && !name) { name = ctx.host; if (!name || name === '(none)') name = 'localhost'; }
  }
  if (g.ops.length) {
    if (name != null) return usage(true); // 檔案與參數不能都給
    name = g.ops[0];
    if (g.ops.length > 1) return usage(true);
  }
  if (name != null) {
    // set_name：sethostname() 要 root（EPERM）、最長 64 個字（EINVAL）
    if (type === 'DEFAULT') {
      const n = name.replace(/^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g, '');
      if (!checkName(n)) return errx('the specified hostname is invalid');
      if (!ctx.root) return errx('you must be root to change the host name');
      if (n.length > 64) return errx('name too long');
      ctx.setHost(n);
      return done(0);
    }
    if (type === 'NIS' || type === 'NIS_DEF') {
      if (!ctx.root) return errx('you must be root to change the domain name');
      if (name.length > 64) return errx('name too long');
      ctx.setNis(name);
      return done(0);
    }
    return usage(true);
  }
  const h = ctx.host;
  if (type === 'DEFAULT') say(h);
  else if (type === 'SHORT') say(h.split('.')[0]);
  else if (type === 'NIS') say(ctx.nis || '(none)');
  else if (type === 'NIS_DEF') { if (!ctx.nis || ctx.nis === '(none)') { lines.push({ t: `${prog}: Local domain name not set`, e: true }); return done(1); } say(ctx.nis); }
  // -I：每張啟用的網路卡（lo 除外）上的位址，IPv6 的 link-local 不算；每個後面一個空白
  else if (type === 'ALL_IPS') say(ctx.addrs.map((a) => a + ' ').join(''));
  // -A：每個位址反查（NI_NAMEREQD：查不到名稱的跳過）
  else if (type === 'ALL_FQDNS') say(ctx.addrs.map((a) => (a.includes(':') ? null : ctx.ptr(a))).filter(Boolean).map((n) => n + ' ').join(''));
  else if (type === 'ALIAS') {
    const r = hostent(h, 4, ctx);
    if (r.err) return errx(HERR[r.err]);
    say(r.aliases.join(' '));
  } else {
    // -i、-f、-d：getaddrinfo(主機名稱, AI_CANONNAME)
    const r = gai(h, ctx);
    if (r.err) return errx(GAI[r.err]);
    if (type === 'IP') say(r.addrs.map((a) => a.txt).join(' '));
    else if (type === 'FQDN') say(r.canon);
    else { const k = r.canon.indexOf('.'); if (k >= 0) say(r.canon.slice(k + 1)); }
  }
  return done(0);
}

/* ---------- getent（glibc 2.39 的 nss/getent.c） ---------- */

const GETENT_DBS = ['ahosts', 'ahostsv4', 'ahostsv6', 'aliases', 'ethers', 'group', 'gshadow', 'hosts', 'initgroups', 'netgroup', 'networks', 'passwd', 'protocols', 'rpc', 'services', 'shadow'];
const GETENT_TRY = "Try 'getent --help' or 'getent --usage' for more information.";
const GETENT_HELP = ['Usage: getent [OPTION...] database [key ...]', 'Get entries from administrative database.', '',
  '  -A, --no-addrconfig        do not filter out unsupported IPv4/IPv6 addresses', '                             (with ahosts*)',
  '  -i, --no-idn               disable IDN encoding', '  -s, --service=CONFIG       Service configuration to be used',
  '  -?, --help                 Give this help list', '      --usage                Give a short usage message', '  -V, --version              Print program version', '',
  'Mandatory or optional arguments to long options are also mandatory or optional', 'for any corresponding short options.', '',
  'Supported databases:', 'ahosts ahostsv4 ahostsv6 aliases ethers group gshadow hosts initgroups', 'netgroup networks passwd protocols rpc services shadow', '',
  'For bug reporting instructions, please see:', '<https://bugs.launchpad.net/ubuntu/+source/glibc/+bugs>.'];
const GETENT_USAGE = ['Usage: getent [-Ai?V] [-s CONFIG] [--no-addrconfig] [--no-idn]', '            [--service=CONFIG] [--help] [--usage] [--version] database',
  '            [key ...]'];
const GETENT_VERSION = ['getent (Ubuntu GLIBC 2.39-0ubuntu8.3) 2.39', 'Copyright (C) 2024 Free Software Foundation, Inc.',
  'This is free software; see the source for copying conditions.  There is NO', 'warranty; not even for MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.', 'Written by Thorsten Kukuk.'];
/** Ubuntu 24.04 的 /etc/nsswitch.conf（只列這裡用得到的） */
const NSS = { passwd: 'files systemd', group: 'files systemd', shadow: 'files systemd', gshadow: 'files systemd', hosts: 'files dns', ahosts: 'files dns', ahostsv4: 'files dns', ahostsv6: 'files dns', initgroups: 'files systemd' };

/**
 * getent database [key ...]。ctx：{ user, docker, root, etcHost, dns, ptr, has4, has6 }（跟 id、hostname 一樣）。
 * 結束狀態：0 都找到了（或列完了），1 參數不對、不認得的資料庫，2 有一個 key 找不到，3 這個資料庫不能全部列出來；選項錯誤是 argp 的 64
 */
export function getentCmd(argv, ctx) {
  const lines = [], out = (t) => lines.push({ t }), err = (t) => lines.push({ t, e: true }), hint = (t) => lines.push({ t, h: true }), done = (code) => ({ lines, code });
  const g = getopt('getent', argv, 's:iA?V', [['service', 's', true], ['no-idn', 'i'], ['no-addrconfig', 'A'], ['help', '?'], ['usage', 'usage'], ['version', 'V']]);
  const svc = { ...NSS };
  let addrconfig = true;
  for (const o of g.opts) {
    if (o.err) { err(o.err); err(GETENT_TRY); return done(64); }
    if (o.id === '?') { GETENT_HELP.forEach(out); return done(0); }
    if (o.id === 'usage') { GETENT_USAGE.forEach(out); return done(0); }
    if (o.id === 'V') { GETENT_VERSION.forEach(out); return done(0); }
    if (o.id === 'A') addrconfig = false;
    if (o.id === 's') {
      // -s 服務（全部的資料庫）或 -s 資料庫:服務（資料庫的名稱比對開頭幾個字）
      const k = o.arg.indexOf(':');
      if (k < 0) for (const d of GETENT_DBS) svc[d] = o.arg;
      else {
        const d = GETENT_DBS.find((x) => x.startsWith(o.arg.slice(0, k)));
        if (!d) { err('getent: Unknown database name'); return done(1); }
        svc[d] = o.arg.slice(k + 1);
      }
    }
  }
  if (!g.ops.length) { err('getent: wrong number of arguments'); err(GETENT_TRY); return done(1); }
  const [dbn, ...keys] = g.ops;
  if (!GETENT_DBS.includes(dbn)) { err(`Unknown database: ${dbn}`); out(GETENT_TRY); return done(1); }
  const uses = (m) => String(svc[dbn] || '').split(/[\s,]+/).some((x) => x === m || (m === 'files' && x === 'compat'));
  const files = uses('files'), dns = uses('dns');
  const C = { ...ctx, dns: dns ? ctx.dns : () => ({ err: 'noname' }), ptr: dns ? ctx.ptr : () => null, etcHost: files ? ctx.etcHost : null };
  const d = db(ctx);
  let rc = 0;
  if (dbn === 'passwd' || dbn === 'group') {
    const pw = dbn === 'passwd', all = files ? (pw ? d.users : d.groups) : [], line = pw ? pwLine : grLine;
    if (!keys.length) { all.forEach((x) => out(line(x))); return done(0); }
    for (const k of keys) {
      // 全是數字的 key 只當 UID / GID 找（strtoul 整個吃完）
      const x = k !== '' && /^\d+$/.test(k) ? all.find((y) => y[1] === Number(k)) : all.find((y) => y[0] === k);
      if (x) out(line(x)); else rc = 2;
    }
    return done(rc);
  }
  if (dbn === 'shadow' || dbn === 'gshadow') {
    // /etc/shadow 是 root:shadow 640：一般使用者讀不到，就是什麼都沒找到
    if (ctx.root) hint(`  ↳ 這個模擬沒有 /etc/${dbn} 的內容（真的電腦上 root 看得到每個帳號的密碼雜湊與期限）`);
    return done(keys.length ? 2 : 0);
  }
  if (dbn === 'initgroups') {
    if (!keys.length) { err('Enumeration not supported on initgroups'); return done(3); }
    // getgrouplist(名稱, -1)：只有 /etc/group 裡把這個帳號列為成員的（主要群組不算）；沒有這個帳號也照樣印出名稱
    for (const k of keys) out(k.padEnd(21) + (files ? d.groups.filter((x) => x[2].includes(k)).map((x) => ' ' + x[1]).join('') : ''));
    return done(0);
  }
  if (dbn === 'hosts' || dbn.startsWith('ahosts')) {
    if (!keys.length) {
      // gethostent：/etc/hosts 用 AF_INET 讀（::1 當作 127.0.0.1，其他 IPv6 的行跳過）
      for (const e of files ? hostsDb(ctx.etcHost) : []) if (!e.v6 || e.txt === '::1') out(`${(e.v6 ? '127.0.0.1' : e.txt).padEnd(15)} ${e.names.join(' ')}`);
      return done(0);
    }
    for (const k of keys) {
      if (dbn === 'hosts') {
        // 位址就反查；名稱先問 IPv6（gethostbyname2 AF_INET6）再問 IPv4
        const g6 = expand6(k);
        const h = V4.test(k) ? hostByAddr(k, false, C) : g6 ? hostByAddr(ntop6(g6), true, C) : (() => { const a = hostent(k, 6, C); return a.err ? hostent(k, 4, C) : a; })();
        if (h && !h.err) hostRows(h).forEach(out); else rc = 2;
        continue;
      }
      // ahosts：getaddrinfo（AI_ADDRCONFIG | AI_CANONNAME），每個位址有 STREAM、DGRAM、RAW 三筆，正式名稱只在第一筆
      const r = gai(k, C, { fam: dbn === 'ahostsv4' ? 4 : dbn === 'ahostsv6' ? 6 : 0, mapped: dbn === 'ahostsv6', addrconfig });
      if (r.err) { rc = 2; continue; }
      let first = true;
      for (const a of r.addrs) for (const s of ['STREAM', 'DGRAM', 'RAW']) { out(`${a.txt.padEnd(15)} ${s.padEnd(6)} ${first ? r.canon : ''}`); first = false; }
    }
    return done(rc);
  }
  if (!keys.length && (dbn === 'ethers' || dbn === 'netgroup')) { err(`Enumeration not supported on ${dbn}`); return done(3); }
  hint(`  ↳ 這個模擬的 getent 有 passwd、group、hosts、ahosts、initgroups：${dbn} 沒有模擬（真的電腦上讀 /etc/${{ aliases: 'aliases', ethers: 'ethers', netgroup: 'netgroup', networks: 'networks', protocols: 'protocols', rpc: 'rpc', services: 'services' }[dbn]}）`);
  return done(keys.length ? 2 : 0);
}
