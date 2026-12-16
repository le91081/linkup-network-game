// 主機上每個程式開著的檔案：lsof 讀的 /proc/PID/{cwd,root,exe,maps,fd,fdinfo} 與 /proc/net/*（ui/term-lsof.js 照 lsof 4.95.0 排版）。
//   程式表是 engine/proctab.js 的（ps 看到的那一份），socket 是 engine/hostsock.js 的（ss 看到的那一份：inode、fd 對得起來），
//   socket 以外的 fd 照 engine/fdprof.js；執行檔與函式庫的大小、相依是 engine/libmap.js（從 Ubuntu 24.04 的 .deb 讀出來的）。
// 檔案系統：根目錄是 LVM 的 /dev/mapper/ubuntu--vg-ubuntu--lv（dm-0，252:0，ext4）；/boot 是 sda2；其他是開機時照順序掛上的虛擬檔案系統（0:N）。
import { hostSockets } from './hostsock.js';
import { profileOf } from './fdprof.js';
import { libOf, binOf, dataSize } from './libmap.js';
import { machineIdOf } from './dmi.js';
import { hash } from './sim/core.js';
import { ctrFullId } from './procs.js';

/** 檔案系統的裝置號碼（major, minor） */
export const FSDEV = {
  root: [252, 0], boot: [8, 2], sys: [0, 21], proc: [0, 22], devtmpfs: [0, 5], devpts: [0, 23], run: [0, 24], shm: [0, 25], lock: [0, 26], cgroup: [0, 27],
  pipe: [0, 14], anon: [0, 15], sock: [0, 8], memfd: [0, 1], mqueue: [0, 19], userrun: [0, 48],
};
/** 掛載表（/proc/self/mountinfo 的順序）：{ dir, type, dev, src } */
export function mountsOf(dev) {
  const m = [
    ['/sys', 'sysfs', 'sys', 'sysfs'], ['/proc', 'proc', 'proc', 'proc'], ['/dev', 'devtmpfs', 'devtmpfs', 'udev'], ['/dev/pts', 'devpts', 'devpts', 'devpts'],
    ['/run', 'tmpfs', 'run', 'tmpfs'], ['/', 'ext4', 'root', '/dev/mapper/ubuntu--vg-ubuntu--lv'], ['/sys/kernel/security', 'securityfs', [0, 6], 'securityfs'],
    ['/dev/shm', 'tmpfs', 'shm', 'tmpfs'], ['/run/lock', 'tmpfs', 'lock', 'tmpfs'], ['/sys/fs/cgroup', 'cgroup2', 'cgroup', 'cgroup2'], ['/sys/fs/pstore', 'pstore', [0, 28], 'pstore'],
    ['/sys/fs/bpf', 'bpf', [0, 29], 'bpf'], ['/proc/sys/fs/binfmt_misc', 'autofs', [0, 30], 'systemd-1'], ['/dev/mqueue', 'mqueue', 'mqueue', 'mqueue'], ['/dev/hugepages', 'hugetlbfs', [0, 31], 'hugetlbfs'],
    ['/sys/kernel/debug', 'debugfs', [0, 7], 'debugfs'], ['/sys/kernel/tracing', 'tracefs', [0, 12], 'tracefs'], ['/sys/fs/fuse/connections', 'fusectl', [0, 32], 'fusectl'], ['/sys/kernel/config', 'configfs', [0, 20], 'configfs'],
    ['/snap/core22/1722', 'squashfs', [7, 0], '/dev/loop0'], ['/snap/lxd/31333', 'squashfs', [7, 1], '/dev/loop1'], ['/snap/snapd/23258', 'squashfs', [7, 2], '/dev/loop2'], ['/snap/core22/1748', 'squashfs', [7, 3], '/dev/loop3'],
    ['/boot', 'ext4', 'boot', '/dev/sda2'], ['/run/user/1000', 'tmpfs', 'userrun', 'tmpfs'],
  ].map(([dir, type, d, src]) => ({ dir, type, dev: typeof d === 'string' ? FSDEV[d] : d, src }));
  // 容器：每個執行中的容器一個 overlay（rootfs）與 nsfs（網路的 namespace，/run/docker/netns 底下）
  let minor = 49;
  for (const c of ((dev && dev.docker && dev.docker.containers) || []).filter((x) => x.state === 'running')) {
    // 64 個十六進位字（docker 的 layer ID 是亂數）：mulberry32 從這個容器的雜湊值開始
    const hex = (tag, n) => { let x = hash(`${ctrFullId(c)}|${tag}`) >>> 0, out = ''; for (let k = 0; k < n; k++) { x = (x + 0x6d2b79f5) >>> 0; let t = Math.imul(x ^ (x >>> 15), x | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); out += ((t ^ (t >>> 14)) >>> 0).toString(16).padStart(8, '0'); } return out; };
    const id = hex('layer', 8);
    m.push({ dir: `/var/lib/docker/overlay2/${id}/merged`, type: 'overlay', dev: [0, ++minor], src: 'overlay', ctr: c.id });
    m.push({ dir: `/run/docker/netns/${hex('netns', 2).slice(0, 12)}`, type: 'nsfs', dev: [0, 4], src: 'nsfs', ctr: c.id });
  }
  return m;
}
/** 路徑在哪個檔案系統上（最長的掛載點） */
export function fsOf(path, mounts) {
  let best = null;
  for (const m of mounts) if (path === m.dir || path.startsWith(m.dir === '/' ? '/' : m.dir + '/')) if (!best || m.dir.length > best.dir.length) best = m;
  return best;
}

// ───────────── 執行檔 ─────────────
/** 執行檔的路徑：指令的第一個字（-bash 的 - 是登入 shell 的記號） */
const EXE = { bash: '/usr/bin/bash', ps: '/usr/bin/ps', sudo: '/usr/bin/sudo', grep: '/usr/bin/grep', head: '/usr/bin/head', tail: '/usr/bin/tail', sort: '/usr/bin/sort', wc: '/usr/bin/wc', less: '/usr/bin/less', awk: '/usr/bin/mawk', w: '/usr/bin/w', ssh: '/usr/bin/ssh', ftp: '/usr/bin/tnftp', telnet: '/usr/bin/inetutils-telnet', systemd: '/usr/lib/systemd/systemd', login: '/usr/bin/login', agetty: '/usr/sbin/agetty', 'dbus-daemon': '/usr/bin/dbus-daemon',
  sshd: '/usr/sbin/sshd', '(sd-pam)': '/usr/lib/systemd/systemd', qmgr: '/usr/lib/postfix/sbin/qmgr', pickup: '/usr/lib/postfix/sbin/pickup', 'smbd-notifyd': '/usr/sbin/smbd', 'smbd-cleanupd': '/usr/sbin/smbd',
  'unattended-upgr': '/usr/bin/python3.12', who: '/usr/bin/who', users: '/usr/bin/users', uptime: '/usr/bin/uptime', free: '/usr/bin/free', 'docker-proxy': '/usr/bin/docker-proxy', lsof: '/usr/bin/lsof', cat: '/usr/bin/cat' };
/** /proc/PID/exe 是 readlink 出來的真正的檔案：merged /usr（/sbin → usr/sbin）、/sbin/init 連到 systemd、python3 連到 python3.12、default-java 連到 java-21-openjdk-amd64 */
export function exeOf(p) {
  if (p.pid === 1) return '/usr/lib/systemd/systemd';
  if (String(p.key || '').startsWith('postgres:')) return '/usr/lib/postgresql/16/bin/postgres';
  const cmd = String(p.cmd || ''), first = cmd.split(' ')[0];
  const canon = (x) => x.replace(/^\/(s?bin|lib)\//, '/usr/$1/').replace(/\/python3$/, '/python3.12').replace('/jvm/default-java/', '/jvm/java-21-openjdk-amd64/');
  if (first.startsWith('/')) return canon(first);
  if (EXE[p.comm]) return EXE[p.comm];
  const m = cmd.match(new RegExp(`(/[\\w./-]*/${p.comm.replace(/[^\w-]/g, '')})(?=\\s|$)`));
  if (m) return canon(m[1]);
  return p.unit && p.unit.endsWith('.service') && !p.unit.startsWith('user@') ? `/usr/sbin/${p.comm}` : `/usr/bin/${p.comm}`;
}
/** 表上沒有的執行檔（不在 Ubuntu 的套件庫裡：靜態連結的 Go 程式、廠商的程式）的大小 */
const OTHER_EXE = { '/usr/local/bin/mediamtx': 39260344, '/usr/bin/telegraf': 236421272, '/usr/bin/vdaemon': 9182432, '/usr/sbin/oftpd': 43776, '/usr/bin/tnftp': 162072, '/usr/bin/inetutils-telnet': 104328 };
const STATIC = new Set(['/usr/local/bin/mediamtx', '/usr/bin/telegraf']);

// ───────────── 載入的函式庫（/proc/PID/maps 的順序） ─────────────
const LOC = '/usr/lib/locale/C.utf8/';
const LC_ALL = ['LC_CTYPE', 'LC_NUMERIC', 'LC_TIME', 'LC_COLLATE', 'LC_MONETARY', 'LC_MESSAGES/SYS_LC_MESSAGES', 'LC_PAPER', 'LC_NAME', 'LC_ADDRESS', 'LC_TELEPHONE', 'LC_MEASUREMENT', 'LC_IDENTIFICATION'].map((x) => LOC + x);
const GCONV = '/usr/lib/x86_64-linux-gnu/gconv/gconv-modules.cache';
/** setlocale(LC_ALL, "") 的程式（LANG=C.UTF-8：/usr/lib/locale/C.utf8 底下每一類各 mmap 一次，之後 gconv 讀快取）；只設 LC_CTYPE 的 */
const LOCALE_ALL = new Set(['bash', 'sudo', 'grep', 'less', 'sort', 'head', 'tail', 'wc', 'cat', 'ps', 'w', 'who', 'users', 'uptime', 'free', 'agetty', 'login', 'mawk']);
const LOCALE_CTYPE = new Set(['ssh', 'lsof', 'python3.12', 'unattended-upgr']);
/** JVM 啟動之後 dlopen 的與 mmap 的（照 HotSpot 21 載入的順序） */
const JVM_LATE = ['libjvm.so', '@server/classes.jsa', 'libjimage.so', '@modules', 'libjava.so', 'libzip.so', 'libnet.so', 'libnio.so'].map((x) => (x[0] === '@' ? '/usr/lib/jvm/java-21-openjdk-amd64/lib/' + x.slice(1) : x));

/**
 * 一個執行檔載入的東西，照 /proc/PID/maps 的位址順序（lsof 的 mem）：mmap 從高的位址往下配，所以後來載入的在前面、
 * 核心最先放的 ld-linux 在最後。ld.so 照 DT_NEEDED 一層一層（廣度優先）載入；late 是程式之後才 dlopen / mmap 的（soname 或路徑）。
 * 回傳 [{ path, size }]（size 是表上有的函式庫的大小，資料檔是 null；靜態連結的是空的；不認得的執行檔是 null）
 */
export function mapsOf(exe, late = []) {
  const bin = binOf(exe);
  if (!bin) return STATIC.has(exe) ? [] : null;
  if (!bin.needed.length) return [];
  const seq = [], seen = new Set(['ld-linux-x86-64.so.2']);
  const ld = libOf('ld-linux-x86-64.so.2');
  seq.push({ path: ld.path, size: ld.size });
  const bfs = (roots) => {
    const q = [...roots];
    while (q.length) {
      const n = q.shift();
      if (seen.has(n)) continue;
      const l = libOf(n);
      if (!l) continue;
      seen.add(n);
      seq.push({ path: l.path, size: l.size });
      q.push(...l.needed);
    }
  };
  bfs(bin.needed);
  for (const x of late) { if (x.startsWith('/')) { if (!seq.some((e) => e.path === x)) seq.push({ path: x, size: null }); } else bfs([x]); }
  return seq.reverse();
}

// ───────────── 檔案的 inode、大小 ─────────────
const fnv = (x) => { let v = 2166136261; for (const ch of String(x)) v = Math.imul(v ^ ch.codePointAt(0), 16777619); return v >>> 0; };
/** ext4 的 inode 編號：根目錄是 2，其他的照路徑固定一個（和 ls -i 一樣，ui/term-xfer.js） */
export const extIno = (devId, abs) => (abs === '/' ? 2 : 1048577 + (fnv(`${fnv(devId)}${abs}`) % 1900000));
/** /dev 底下的字元裝置：rdev 與 devtmpfs 的 inode */
export const CHRDEV = {
  '/dev/null': [1, 3, 5], '/dev/zero': [1, 5, 9], '/dev/full': [1, 7, 10], '/dev/random': [1, 8, 11], '/dev/urandom': [1, 9, 12], '/dev/kmsg': [1, 11, 13],
  '/dev/tty': [5, 0, 14], '/dev/console': [5, 1, 15], '/dev/ptmx': [5, 2, 87], '/dev/mapper/control': [10, 236, 159], '/dev/tty0': [4, 0, 18], '/dev/tty1': [4, 1, 21],
};
/** 固定大小的檔案（設定、資料庫：套件裝好、服務第一次啟動之後的大小） */
const SIZE = {
  '/var/lib/containerd/io.containerd.metadata.v1.bolt/meta.db': 131072, '/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/metadata.db': 65536,
  '/var/lib/docker/network/files/local-kv.db': 32768, '/var/lib/docker/buildkit/cache.db': 32768, '/var/lib/docker/buildkit/metadata_v2.db': 32768, '/var/lib/docker/buildkit/containerdmeta.db': 32768, '/var/lib/docker/volumes/metadata.db': 32768,
  '/var/lib/postfix/master.lock': 33, '/var/lib/ldap/data.mdb': 98304, '/var/lib/ldap/lock.mdb': 8192, '/var/lib/nfs/state': 4, '/run/rpcbind.lock': 0,
  '/var/lib/mysql/#innodb_redo/#ib_redo10': 3276800, '/var/lib/mysql/#innodb_redo/#ib_redo11_tmp': 3276800, '/var/lib/mysql/ibdata1': 12582912, '/var/lib/mysql/#innodb_temp/temp_1.ibt': 81920, '/var/lib/mysql/#innodb_temp/temp_2.ibt': 81920,
  '/var/lib/mysql/ibtmp1': 12582912, '/var/lib/mysql/mysql.ibd': 25165824, '/var/lib/mysql/undo_001': 16777216, '/var/lib/mysql/undo_002': 16777216, '/var/lib/mysql/sys/sys_config.ibd': 114688, '/var/lib/mysql/binlog.index': 16,
  '/var/lib/mysql/auto.cnf': 56, '/var/lib/mysql/mysql/general_log.CSV': 0, '/var/lib/mysql/mysql/slow_log.CSV': 0,
  '/var/cache/samba/gencache.tdb': 421888, '/var/lib/samba/private/secrets.tdb': 430080, '/run/samba/smbXsrv_version_global.tdb': 696, '/run/samba/smbXsrv_client_global.tdb': 696, '/run/samba/smbXsrv_session_global.tdb': 696,
  '/run/samba/smbXsrv_tcon_global.tdb': 696, '/run/samba/smbXsrv_open_global.tdb': 696, '/run/samba/locking.tdb': 696, '/run/samba/leases.tdb': 696, '/run/samba/brlock.tdb': 696, '/var/lib/samba/account_policy.tdb': 32768,
  '/var/lib/samba/registry.tdb': 32768, '/var/lib/samba/share_info.tdb': 421888, '/run/samba/names.tdb': 696, '/run/samba/notify_index.tdb': 696,
};
/** 一直在長的紀錄檔：一開始的大小、每秒多幾個位元組（logrotate 每週或每天換一次，從換過之後算） */
const GROW = {
  '/var/log/syslog': [2048, 0.9, 7], '/var/log/kern.log': [512, 0.02, 7], '/var/log/auth.log': [1024, 0.08, 7], '/var/log/nginx/access.log': [0, 0.05, 1], '/var/log/nginx/error.log': [0, 0, 1],
  '/var/log/apache2/access.log': [0, 0.05, 1], '/var/log/apache2/error.log': [282, 0, 1], '/var/log/apache2/other_vhosts_access.log': [0, 0, 1], '/var/log/mysql/error.log': [5912, 0, 1],
  '/var/log/postgresql/postgresql-16-main.log': [1134, 0, 7], '/var/log/xrdp.log': [1841, 0, 7], '/var/log/xrdp-sesman.log': [966, 0, 7], '/var/log/mosquitto/mosquitto.log': [412, 0.001, 7],
  '/var/log/asterisk/messages.log': [18402, 0.002, 7], '/var/log/freeradius/radius.log': [3206, 0, 7],
};
const WEEK = 7 * 86400;
/**
 * 一個路徑在哪個裝置、inode 是多少（lsof 拿名稱來找開著的檔案就是比這兩個）：ext4 照路徑固定一個（和 ls -i 一樣）、
 * proc 的 /proc 是 1、tmpfs 與 sysfs、cgroup2 照路徑、/dev 底下的字元裝置是 devtmpfs 的 inode 與 rdev。
 * 回傳 { dev, ino, rdev（字元裝置的 [major, minor]，其他是 null）, fs（掛載點） }
 */
export function nodeOf(dev, path, mounts) {
  const c = CHRDEV[path] || (/^\/dev\/pts\/\d+$/.test(path) ? [136, +path.slice(9), +path.slice(9) + 3] : null);
  if (c) return { dev: FSDEV.devtmpfs, ino: c[2], rdev: [c[0], c[1]], fs: fsOf(path, mounts) };
  const m = fsOf(path, mounts), d = m ? m.dev : FSDEV.root;
  let ino;
  if (m && m.type === 'proc') ino = path === '/proc' ? 1 : /^\/proc\/(kmsg|swaps|net)/.test(path) ? 4026531840 + 100 + (hash(path) % 400) : 18000 + (hash(`${dev.id}|proc|${path}`) % 60000);
  else if (m && m.type === 'tmpfs') ino = m.dir === path ? 1 : 300 + (hash(`${dev.id}|run|${path}`) % 2400);
  else if (m && (m.type === 'cgroup2' || m.type === 'sysfs')) ino = m.dir === path ? 1 : 2000 + (hash(path) % 9000);
  else if (m && m.type === 'devtmpfs') ino = path === '/dev' ? 1 : 100 + (hash(path) % 900);
  else ino = extIno(dev.id, m && m.type === 'ext4' && m.dir !== '/' ? path.slice(m.dir.length) || '/' : path);
  return { dev: d, ino, rdev: null, fs: m };
}

/**
 * 這台主機所有程式開著的檔案。o = {
 *   user（tty1 登入的帳號）, cmd（正在跑的指令：engine/proctab.js 的 cmd）, cwd（終端機現在的目錄，絕對路徑）,
 *   lsof（正在跑的 lsof 的 pid）, child（lsof fork 出來的子程式的 pid，沒有是 null）, piped（指令後面接了管線）
 * }。回傳 { tab, socks, mounts, procs: [{ p, files: [檔案], tasks: [{ tid, comm }] }] }。
 * 檔案 = { fd（'cwd'、'rtd'、'txt'、'mem'、'DEL' 或數字）, mode, lock, type, dev（[major, minor] 或 null）, devch, size, off, ino, proto, name, path, nlink, sock, kind }
 */
export function procFiles(state, dev, o = {}) {
  const hs = hostSockets(state, dev, { user: o.user, cmd: o.cmd }), tab = hs.procs, mounts = mountsOf(dev);
  const seed = hash(String(dev.id)) >>> 0, mid = machineIdOf(dev), up = tab.up;
  const home = `/home/${o.user || 'user'}`;
  const byPid = new Map(tab.list.map((p) => [p.pid, p]));
  // 每個程式拿著的 socket：pid → fd → socket
  const sockOf = new Map();
  for (const s of hs.socks) for (const u of s.users || []) { if (!sockOf.has(u.pid)) sockOf.set(u.pid, new Map()); sockOf.get(u.pid).set(u.fd, s); }
  // pipefs 與 sockfs 的 inode：同一個 get_next_ino，照開的先後（管線的名稱 → inode）
  const pipes = new Map();
  const pipeIno = (tag) => { if (!pipes.has(tag)) pipes.set(tag, 17000 + (seed % 9000) + 40 + (hash(`${dev.id}|pipe|${tag}`) % 30000)); return pipes.get(tag); };
  const ANON = 1058;
  const kaddr = (ino) => '0xffff' + (0x8a1c00000000 + ((hash(`${seed}|ka|${ino}`) >>> 0) % 0x3fffffff) * 0x400 + (seed % 0x400) * 0x1000000).toString(16).padStart(12, '0').slice(-12);
  const files = [];
  const lsofPid = o.lsof, childPid = o.child;

  /** 一般的檔案：dev 照掛載點，inode 照檔案系統 */
  const regular = (path, isDir, p = null) => {
    const n = nodeOf(dev, path, mounts), t = n.fs ? n.fs.type : 'ext4', type = isDir ? 'DIR' : 'REG';
    let size = t === 'proc' || t === 'cgroup2' || t === 'sysfs' ? 0 : t === 'tmpfs' ? (isDir ? 60 + 20 * (hash(path) % 12) : null) : isDir ? 4096 : null;
    if (size == null) size = fileSize(path, p);
    return { type, dev: n.dev, ino: n.ino, size, name: path, path, nlink: isDir ? (path === '/' ? 19 : 2) : 1 };
  };
  const fileSize = (path, p) => {
    const ds = dataSize(path);
    if (ds != null) return ds;
    if (SIZE[path] != null) return SIZE[path];
    const g = GROW[path];
    if (g) { const since = up % (g[2] === 1 ? 86400 : WEEK); return Math.round(g[0] + g[1] * since + (hash(`${dev.id}|${path}`) % 400) * (g[1] > 0 ? 1 : 0)); }
    if (/\/system\.journal$/.test(path)) return 8388608 * (1 + Math.min(3, Math.floor(up / 400000)));
    if (/\.journal$/.test(path)) return 8388608;
    if (path === '/run/crond.pid' && p) return String(p.pid).length + 1;
    if (/nfcapd\.current/.test(path)) return 276;
    return 4096 + (hash(path) % 60000);
  };
  const chr = (path) => { const c = CHRDEV[path] || (path.startsWith('/dev/pts/') ? [136, +path.slice(9), +path.slice(9) + 3] : [1, 3, 5]); return { type: 'CHR', dev: [c[0], c[1]], ino: c[2], name: path, path, rdev: true, nlink: 1 }; };
  let efdSeq = seed % 7; // eventfd 的編號是整台主機共用的（eventfd_ida），照開的先後
  const anon = (name) => ({ type: 'a_inode', dev: FSDEV.anon, ino: ANON, size: 0, name, kind: 'anon', nlink: 1 });

  for (const p of [...tab.list, ...(childPid ? [{ ...(byPid.get(lsofPid) || {}), pid: childPid, ppid: lsofPid, key: 'cmd:lsof-child', thr: [{ tid: childPid, comm: 'lsof' }], nlwp: 1 }] : [])]) {
    if (p.st === 'Z') continue;
    const out = [], k = p.kthread;
    const tty = p.tty === 'tty1' ? '/dev/tty1' : p.tty ? `/dev/${p.tty}` : null;
    // cwd、rtd、txt
    const ctr = p.ctr ? mounts.find((m) => m.type === 'overlay' && m.ctr === p.ctr) : null;
    const cwd = k ? '/' : p.key === 'bash' || String(p.key).startsWith('cmd:') ? (o.cwd || home) : p.key === 'client' ? home : p.key === 'usystemd' ? home
      : p.key === 'mysqld' ? '/var/lib/mysql' : String(p.key).startsWith('postgres') ? '/var/lib/postgresql/16/main' : p.key === 'named' ? '/var/cache/bind' : '/';
    if (ctr) {
      out.push({ fd: 'cwd', type: 'DIR', dev: ctr.dev, ino: 2 + (hash(`${p.ctr}|root`) % 1000), size: 4096, name: '/', path: null, nlink: 1 });
      out.push({ fd: 'rtd', type: 'DIR', dev: ctr.dev, ino: 2 + (hash(`${p.ctr}|root`) % 1000), size: 4096, name: '/', path: null, nlink: 1 });
    } else {
      out.push({ fd: 'cwd', ...regular(cwd, true) });
      out.push({ fd: 'rtd', ...regular('/', true) });
    }
    let exe = null;
    if (k) out.push({ fd: 'txt', type: 'unknown', dev: null, ino: null, size: null, name: `/proc/${p.pid}/exe`, noexe: true });
    else if (ctr) {
      exe = CTR_EXE[p.comm] || `/usr/bin/${p.comm}`;
      out.push({ fd: 'txt', type: 'REG', dev: ctr.dev, ino: extIno(dev.id, `${ctr.dir}${exe}`), size: 200000 + (hash(`${p.ctr}|${exe}`) % 9000000), name: exe, path: null, nlink: 1 });
    } else {
      exe = exeOf(p);
      const b = binOf(exe);
      out.push({ fd: 'txt', type: 'REG', dev: FSDEV.root, ino: extIno(dev.id, exe), size: b ? b.size : OTHER_EXE[exe] ?? 100000 + (hash(exe) % 900000), name: exe, path: exe, nlink: 1 });
    }
    // mem：/proc/PID/maps 裡有檔案的那幾段（執行檔自己那一段 lsof 不列：和 txt 是同一個檔案）
    const prof = profileOf(p);
    if (exe && !ctr) {
      const base = exe.split('/').pop();
      const late = [...(LOCALE_ALL.has(base) || LOCALE_ALL.has(p.comm) ? [...LC_ALL, GCONV] : LOCALE_CTYPE.has(base) || LOCALE_CTYPE.has(p.comm) ? [LC_ALL[0], GCONV] : []),
        ...(base === 'java' ? JVM_LATE : []), ...((prof && prof.late) || []).map((x) => x.replace('{mid}', mid))];
      const maps = mapsOf(exe, late) || [];
      for (const m of maps) out.push({ fd: 'mem', ...regular(m.path, false), ...(m.size != null ? { size: m.size } : {}) });
    }
    // fd
    if (!k) {
      const socks = sockOf.get(p.pid) || new Map(), fds = new Map();
      const subst = (s) => String(s).replace('{mid}', mid).replace('{pid}', p.pid).replace('{ppid}', p.ppid);
      const isCmd = String(p.key).startsWith('cmd:') && p.key !== 'cmd:lsof-child';
      const ttyOf = () => (tty ? chr(tty) : chr('/dev/null'));
      const plan = (prof ? prof.files : []).slice();
      if (p.key === 'cmd:lsof-child') plan.push(...[0, 1, 2].map((fd) => ({ fd, mode: 'u', lock: ' ', kind: 'tty' })));
      const later = [];
      for (const f of plan) {
        if (f.kind === 'J') continue; // journald 的 socket：engine/hostsock.js 給的
        if (f.fd === '+') { later.push(f); continue; }
        if (socks.has(f.fd)) continue;
        fds.set(f.fd, entryOf(f));
      }
      function entryOf(f) {
        const m = { mode: f.mode, lock: f.lock || ' ' };
        const a = subst(f.arg || '');
        switch (f.kind) {
          case 'null': return { ...m, ...chr('/dev/null') };
          case 'zero': return { ...m, ...chr('/dev/zero') };
          case 'urandom': return { ...m, ...chr('/dev/urandom') };
          case 'kmsg': return { ...m, ...chr('/dev/kmsg') };
          case 'C': return { ...m, ...chr(a) };
          case 'tty': return { ...m, ...ttyOf() };
          case 'R': return { ...m, ...regular(a, false, p) };
          case 'D': return { ...m, ...regular(a, true) };
          case 'ep': return { ...m, ...anon('[eventpoll]'), epoll: true };
          case 'sig': return { ...m, ...anon('[signalfd]') };
          case 'tfd': return { ...m, ...anon('[timerfd]') };
          case 'ino': return { ...m, ...anon('inotify') };
          case 'efd': return { ...m, ...anon('[eventfd]'), eventfd: true };
          case 'pidfd': return { ...m, ...anon(`[pidfd:${a}]`) };
          case 'pipe': return { ...m, type: 'FIFO', dev: FSDEV.pipe, ino: pipeIno(a), name: 'pipe', path: null, fifo: true, nlink: 1 };
          default: return { ...m, ...chr('/dev/null') };
        }
      }
      // 正在跑的指令：在 tty1（或 sudo 的 pts/0）上，管線的話 stdout 接到下一段
      if (isCmd || p.key === 'cmd:lsof-child') {
        for (const fd of [0, 1, 2]) fds.set(fd, { mode: 'u', lock: ' ', ...ttyOf() });
        const segs = (o.cmd && o.cmd.segs) || [], i = p.pid - (o.cmd ? o.cmd.pid0 : 0);
        if (o.cmd && p.tty === 'tty1' && i >= 0 && i < segs.length) {
          if (i > 0) fds.set(0, { mode: 'r', lock: ' ', type: 'FIFO', dev: FSDEV.pipe, ino: pipeIno(`cmd${i}`), name: 'pipe', path: null, fifo: true, nlink: 1 });
          if (i < segs.length - 1) fds.set(1, { mode: 'w', lock: ' ', type: 'FIFO', dev: FSDEV.pipe, ino: pipeIno(`cmd${i + 1}`), name: 'pipe', path: null, fifo: true, nlink: 1 });
        }
        // sudo 的 pty：sudo 拿著 /dev/ptmx（主端），指令在 /dev/pts/0（從端）上；stdout 是管線的話 sudo 照樣接到管線
        if (p.comm === 'sudo' && p.tty === 'tty1') fds.set(3, { mode: 'u', lock: ' ', ...chr('/dev/ptmx') });
        if (p.comm === 'sudo' && p.tty === 'pts/0' && o.piped) fds.set(1, { mode: 'w', lock: ' ', type: 'FIFO', dev: FSDEV.pipe, ino: pipeIno('cmd1'), name: 'pipe', path: null, fifo: true, nlink: 1 });
        if (p.comm !== 'sudo' && p.tty === 'pts/0' && o.piped) fds.set(1, { mode: 'w', lock: ' ', type: 'FIFO', dev: FSDEV.pipe, ino: pipeIno('cmd1'), name: 'pipe', path: null, fifo: true, nlink: 1 });
        // lsof 自己：/proc（readdir）、正在讀的 /proc/PID/fd、和子程式之間的兩條管線（子程式替它做 stat / readlink，卡住了才不會跟著卡住）
        if (p.pid === lsofPid) {
          fds.set(3, { mode: 'r', lock: ' ', ...regular('/proc', true) });
          fds.set(4, { mode: 'r', lock: ' ', ...regular(`/proc/${p.pid}/fd`, true) });
          if (childPid) {
            fds.set(5, { mode: 'w', lock: ' ', type: 'FIFO', dev: FSDEV.pipe, ino: pipeIno('lsof-a'), name: 'pipe', path: null, fifo: true, nlink: 1 });
            fds.set(6, { mode: 'r', lock: ' ', type: 'FIFO', dev: FSDEV.pipe, ino: pipeIno('lsof-b'), name: 'pipe', path: null, fifo: true, nlink: 1 });
          }
        }
        if (p.key === 'cmd:lsof-child') {
          fds.set(3, { mode: 'r', lock: ' ', ...regular('/proc', true) });
          fds.set(4, { mode: 'r', lock: ' ', type: 'FIFO', dev: FSDEV.pipe, ino: pipeIno('lsof-a'), name: 'pipe', path: null, fifo: true, nlink: 1 });
          fds.set(7, { mode: 'w', lock: ' ', type: 'FIFO', dev: FSDEV.pipe, ino: pipeIno('lsof-b'), name: 'pipe', path: null, fifo: true, nlink: 1 });
        }
      }
      // 容器裡的程式：stdin 是 /dev/null，stdout、stderr 是接到 containerd-shim 的管線（docker logs 讀的）；socket 在容器自己的網路 namespace
      if (ctr) {
        fds.set(0, { mode: 'r', lock: ' ', ...chr('/dev/null'), dev: [1, 3] });
        fds.set(1, { mode: 'w', lock: ' ', type: 'FIFO', dev: FSDEV.pipe, ino: pipeIno(`ctr${p.ctr}o`), name: 'pipe', path: null, fifo: true, nlink: 1 });
        fds.set(2, { mode: 'w', lock: ' ', type: 'FIFO', dev: FSDEV.pipe, ino: pipeIno(`ctr${p.ctr}e`), name: 'pipe', path: null, fifo: true, nlink: 1 });
        const c = ((dev.docker && dev.docker.containers) || []).find((x) => x.id === p.ctr);
        if (c && String(p.key) === 'ctr:' + c.id) {
          let fd = 3;
          for (const pb of c.publish || []) for (const v6 of [false, true]) {
            const ino = 30000 + (hash(`${dev.id}|${c.id}|${pb.ctr}|${v6}`) % 9000);
            fds.set(fd++, { mode: 'u', lock: ' ', type: 'sock', dev: FSDEV.sock, ino, size: null, off: 0, name: `protocol: ${pb.proto === 'udp' ? 'UDP' : 'TCP'}${v6 ? 'v6' : ''}`, kind: 'sock', nlink: null });
          }
        }
      }
      if (String(p.key).startsWith('shim:')) {
        const id = String(p.key).slice(5);
        fds.set(5, { mode: 'r', lock: ' ', type: 'FIFO', dev: FSDEV.pipe, ino: pipeIno(`ctr${id}o`), name: 'pipe', path: null, fifo: true, nlink: 1 });
        fds.set(6, { mode: 'r', lock: ' ', type: 'FIFO', dev: FSDEV.pipe, ino: pipeIno(`ctr${id}e`), name: 'pipe', path: null, fifo: true, nlink: 1 });
      }
      // socket
      for (const [fd, s] of socks) fds.set(fd, { mode: 'u', lock: ' ', ...sockEntry(s) });
      // 排在 socket 後面的（nginx 的 worker 的 epoll…）
      let next = Math.max(2, ...fds.keys()) + 1;
      for (const f of later) { while (fds.has(next)) next += 1; fds.set(next, entryOf(f)); }
      // 空著的號碼：systemd 拿著每個服務主程式的 pidfd（systemd 255），其他程式照設定補上 epoll、eventfd
      const fill = (prof && prof.fill) || [];
      if (fill.length) {
        const top = Math.max(...fds.keys());
        const svc = fill[0] === 'pidfd' ? tab.list.filter((q) => q.ppid === 1 && q.unit && q.unit.endsWith('.service') && !q.kthread).map((q) => q.pid) : [];
        let j = 0;
        for (let n = 3; n < top; n++) {
          if (fds.has(n)) continue;
          if (fill[0] === 'pidfd') { if (j < svc.length) fds.set(n, { mode: 'u', lock: ' ', ...anon(`[pidfd:${svc[j++]}]`) }); else fds.set(n, { mode: 'u', lock: ' ', ...anon('[timerfd]') }); continue; }
          const kind = fill[hash(`${p.pid}|${n}`) % fill.length];
          fds.set(n, entryOf({ fd: n, mode: kind === 'ino' ? 'r' : 'u', lock: ' ', kind }));
        }
      }
      // epoll：等的是這個程式的 socket、signalfd、timerfd、inotify、eventfd（lsof 從 fdinfo 的 tfd: 讀，排好）
      const pollable = [...fds.entries()].filter(([, e]) => !e.epoll && (e.sock || e.kind === 'anon' || e.fifo)).map(([n]) => n).sort((a, b) => a - b);
      const eps = [...fds.entries()].filter(([, e]) => e.epoll).map(([n]) => n).sort((a, b) => a - b);
      eps.forEach((n, i) => {
        const mine = pollable.filter((_, j) => j % eps.length === i);
        const t = mine.slice(0, 32);
        fds.get(n).name = t.length ? `[eventpoll:${t.join(',')}${mine.length >= 32 ? '...' : ''}]` : '[eventpoll]';
      });
      for (const n of [...fds.keys()].sort((a, b) => a - b)) if (fds.get(n).eventfd) fds.get(n).name = `[eventfd:${efdSeq++}]`;
      for (const n of [...fds.keys()].sort((a, b) => a - b)) out.push({ fd: n, ...fds.get(n), off: fds.get(n).off ?? 0 });
    }
    files.push({ p, files: out, tasks: (p.thr || []).filter((t) => t.tid !== p.pid) });
  }

  /** 一個 socket 在 lsof 上的樣子（/proc/net 的 tcp、udp、raw6、unix、netlink 查到的） */
  function sockEntry(s) {
    const base = { size: null, off: 0, sock: s, nlink: null };
    if (s.db === 'tcp' || s.db === 'udp') return { ...base, type: s.fam === 'inet6' ? 'IPv6' : 'IPv4', devch: String(s.ino), dev: null, ino: s.ino, proto: s.db === 'tcp' ? 'TCP' : 'UDP', name: null, kind: 'inet' };
    if (s.db === 'raw') {
      const hex = (a) => (a.a.v === 6 ? a.a.n.toString(16).padStart(32, '0').toUpperCase().replace(/(.{8})/g, (w) => w.match(/../g).reverse().join('')) : (a.a.n >>> 0).toString(16).padStart(8, '0').toUpperCase().match(/../g).reverse().join(''));
      const port = (n) => n.toString(16).toUpperCase().padStart(4, '0');
      return { ...base, type: s.fam === 'inet6' ? 'raw6' : 'raw', dev: null, devch: null, ino: s.ino, name: `${hex(s.local)}:${port(s.local.port)}->${hex(s.remote)}:${port(s.remote.port || 0)} st=07`, kind: 'raw' };
    }
    if (s.fam === 'unix') {
      const ty = s.db === 'u_dgr' ? 'DGRAM' : s.db === 'u_seq' ? 'SEQPACKET' : 'STREAM';
      const st = s.st === 'LISTEN' ? 'LISTEN' : s.db === 'u_dgr' ? (s.peer ? 'CONNECTED' : 'UNCONNECTED') : s.st === 'ESTAB' ? 'CONNECTED' : 'UNCONNECTED';
      return { ...base, type: 'unix', dev: null, devch: kaddr(s.ino), ino: s.ino, name: `${s.name ? s.name + ' ' : ''}type=${ty} (${st})`, path: s.name, kind: 'unix', ustate: st };
    }
    if (s.fam === 'netlink') return { ...base, type: 'netlink', dev: null, devch: null, ino: s.ino, name: NL_NAME[s.proto] || `unknown protocol: ${s.proto}`, kind: 'netlink' };
    return { ...base, type: 'sock', dev: FSDEV.sock, ino: s.ino, name: 'protocol: UNIX', kind: 'sock' };
  }
  return { tab, socks: hs.socks, mounts, procs: files };
}
const NL_NAME = { rtnl: 'ROUTE', tcpdiag: 'INET_DIAG', xfrm: 'XFRM', selinux: 'SELINUX', audit: 'AUDIT', fiblookup: 'FIB_LOOKUP', connector: 'CONNECTOR', nft: 'NETFILTER', uevent: 'KOBJECT_UEVENT', genl: 'GENERIC', 'scsi-trans': 'SCSITRANSPORT' };
/** 容器裡的程式的執行檔（容器的根目錄看出去的路徑） */
const CTR_EXE = { nginx: '/usr/sbin/nginx', httpd: '/usr/local/apache2/bin/httpd', grafana: '/usr/share/grafana/bin/grafana', mysqld: '/usr/sbin/mysqld', postgres: '/usr/lib/postgresql/17/bin/postgres', 'redis-server': '/usr/local/bin/redis-server', portainer: '/portainer', sh: '/usr/bin/dash' };

/**
 * 不是 root 的時候讀得到這個程式的 /proc/PID/{cwd,root,exe,fd} 嗎（ptrace_may_access：同一個 UID、而且 dumpable；
 * 換過身分的程式 —— (sd-pam)、sshd 換成登入帳號的那一個 —— 核心把 dumpable 清掉了）
 */
export function readable(p, uid) {
  if (!p || p.kthread) return false;
  if (p.uid !== uid || (p.ruid != null && p.ruid !== uid)) return false;
  const key = String(p.key);
  return !(key === 'sdpam' || key.startsWith('sdpam:') || key === 'sshd:user' || key === 'sshd:net' || key === 'sshd:priv');
}
