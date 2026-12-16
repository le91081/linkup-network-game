// 主機上每一種程式開著的檔案（socket 以外的）：lsof 列的 fd，ss -p 的 fd 號碼也照這張表避開（engine/hostsock.js）。
// socket 的 fd 在 engine/hostsock.js：網路的 socket 號碼是固定的（ss -p 早就印出來了），unix 與 netlink 的照「最小的空號」發，
// 但要先避開這裡寫好的號碼。這裡的號碼是照那個程式真的怎麼開檔案排的（先開的號碼小）：
//   systemd 的服務：0 是 /dev/null（唯讀）、1 與 2 是接到 journald 的 stream socket（StandardOutput=journal）；
//   自己 daemon() 的（nginx、Apache、chronyd…）：0、1 換成 /dev/null，2 接到自己的錯誤紀錄檔；
//   在終端機上的（bash、ssh、正在跑的指令）：0、1、2 是那個終端機。
// 每一筆：'<fd> <模式> <種類> [參數]'；模式 r / w / u（lsof 的 FD 欄後面那個字），W / R 是加了整個檔案的鎖（/proc/locks）。
// 種類：null、zero、urandom、kmsg、tty（程式的終端機）、C <裝置>、R <檔案>、D <目錄>、ep（epoll）、sig（signalfd）、tfd（timerfd）、
// ino（inotify）、efd（eventfd）、pidfd <程式的 key>、pipe <名稱>（同一個名稱是同一條管線）。fd 是 + 的接在前面最大的號碼後面。

/** stdio：j（0 /dev/null，1、2 journald）、n（0 唯讀、1、2 唯寫的 /dev/null：StandardOutput=null）、N（0、1、2 都是讀寫的 /dev/null：daemon()）、t（終端機） */
const P = {
  systemd: { io: 'N', f: '3 w kmsg, 4 u ep, 5 u sig, 6 r ino, 7 r D /sys/fs/cgroup, 8 u tfd, 9 u ep, 10 r R /proc/1/mountinfo, 11 r ino, 12 r R /proc/swaps, 13 u tfd, 14 u tfd', fill: 'pidfd' },
  journald: { io: 'n', f: '6 u ep, 7 u sig, 8 u kmsg, 9 r R /proc/sys/kernel/hostname, 10 u tfd, 11 r ino, 12 u tfd, 13 u tfd, 14 u R /var/log/journal/{mid}/system.journal, 15 u R /var/log/journal/{mid}/user-1000.journal, 16 u tfd, 17 u efd, 18 u efd', late: '/var/log/journal/{mid}/system.journal /var/log/journal/{mid}/user-1000.journal' },
  multipathd: { io: 'j', f: '3 u C /dev/mapper/control, 4 u tfd' },
  udevd: { io: 'j', f: '4 u ep, 5 u sig, 6 r ino, 7 u tfd' },
  resolved: { io: 'j', f: '3 u ep, 4 u sig, 5 u tfd, 6 r ino, 7 r ino, 8 r ino', fill: 'tfd efd' },
  timesyncd: { io: 'j', f: '3 u ep, 4 u sig, 5 u tfd, 6 u tfd' },
  dbus: { io: 'j', f: '4 u ep, 5 r ino, 6 u pipe dbus' },
  nm: { io: 'j', f: '3 u efd, 4 u efd, 5 u ep, 6 u sig, 7 r ino, 8 u tfd, 9 r ino, 10 u efd', fill: 'efd' },
  polkitd: { io: 'j', f: '3 u efd, 4 u efd, 5 u efd, 6 r ino, 7 r ino' },
  logind: { io: 'j', f: '3 u ep, 4 u sig, 5 u tfd, 6 r ino, 7 r ino, 8 u tfd' },
  udisksd: { io: 'j', f: '3 u efd, 4 u efd, 5 u efd, 6 r ino, 7 u efd' },
  rsyslog: { io: 'n', f: '4 r R /proc/kmsg, 7 w R /var/log/syslog, 8 w R /var/log/kern.log, 9 w R /var/log/auth.log' },
  cron: { io: 'j', f: '3 uW R /run/crond.pid' },
  mm: { io: 'j', f: '3 u efd, 4 u efd, 5 u efd, 6 r ino' },
  snapd: { io: 'j', f: '3 u ep, 4 u efd, 5 r ino' },
  containerd: { io: 'j', f: '3 u ep, 4 u efd, 5 u R /var/lib/containerd/io.containerd.metadata.v1.bolt/meta.db, 6 u R /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/metadata.db', late: '/var/lib/containerd/io.containerd.metadata.v1.bolt/meta.db /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/metadata.db' },
  uu: { io: 'j', f: '3 u efd, 4 u efd' },
  dockerd: { io: 'j', f: '4 u ep, 5 u efd, 6 u R /var/lib/docker/network/files/local-kv.db, 7 u R /var/lib/docker/buildkit/cache.db, 8 u R /var/lib/docker/buildkit/metadata_v2.db, 9 u R /var/lib/docker/buildkit/containerdmeta.db, 10 u R /var/lib/docker/volumes/metadata.db',
    late: '/var/lib/docker/network/files/local-kv.db /var/lib/docker/buildkit/cache.db /var/lib/docker/buildkit/metadata_v2.db /var/lib/docker/buildkit/containerdmeta.db /var/lib/docker/volumes/metadata.db' },
  'docker-proxy': { io: 'n', f: '3 u ep, 5 u efd' },
  shim: { io: 'n', f: '3 u ep, 4 u efd' },
  agetty: { io: 't' },
  login: { io: 't' },
  usystemd: { io: 'j', f: '3 w kmsg?, 4 u ep, 5 u sig, 6 r ino, 7 r D /sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service, 8 u tfd, 9 u ep, 10 r R /proc/{pid}/mountinfo, 11 r ino, 12 r R /proc/swaps, 13 u tfd' },
  sdpam: { io: 'n' },
  bash: { io: 't', f: '255 u tty' },
  client: { io: 't' },
  sshd: { io: 'j' },
  'sshd:priv': { io: 'N', f: '5 u pipe sshd{pid}' },
  'sshd:net': { io: 'N' },
  'sshd:user': { io: 'N', f: '5 u pipe sshd{ppid}' },
  'sftp-server': { io: 'n' },
  vsftpd: { io: 'j' },
  'vsftpd:sess': { io: 'n' },
  // 關卡給的服務（socket 的 fd 見 engine/hostsock.js）
  nginx: { io: 'nginx', f: '3 w R /var/log/nginx/access.log, 4 w R /var/log/nginx/error.log' },
  'nginx:w': { io: 'nginx', f: '3 w R /var/log/nginx/access.log, 4 w R /var/log/nginx/error.log, + u ep, + u efd' },
  apache2: { io: 'apache2', f: '+ w R /var/log/apache2/other_vhosts_access.log, + w R /var/log/apache2/access.log, + r pipe apache2' },
  'apache2:w': { io: 'apache2', f: '+ w R /var/log/apache2/other_vhosts_access.log, + w R /var/log/apache2/access.log, + r pipe apache2, + u ep' },
  telnetd: { io: 'N' },
  master: { io: 'N', f: '3 r pipe postfix-m1, 4 w pipe postfix-m1, 5 r pipe postfix-m2, 6 w pipe postfix-m2, 7 u R /var/lib/postfix/master.lock' },
  'master:qmgr': { io: 'N', f: '3 r pipe postfix-m1, 4 w pipe postfix-m1, 5 u ep, 6 r pipe postfix-q' },
  'master:pickup': { io: 'N', f: '3 r pipe postfix-m1, 4 w pipe postfix-m1, 5 u ep, 6 r pipe postfix-p' },
  named: { io: 'j', f: '3 u ep, 4 u efd, 5 u ep, 6 u efd, 7 u ep, 8 u efd, 9 r urandom, 10 w R /var/cache/bind/managed-keys.bind.jnl?, 11 r ino', fill: 'ep efd' },
  intftpd: { io: 'N', f: '3 r D /srv/tftp' },
  chronyd: { io: 'N', f: '3 r urandom' },
  snmpd: { io: 'j', f: '3 r R /proc/net/dev' },
  snmptrapd: { io: 'j' },
  slapd: { io: 'j', f: '3 u ep, 4 u pipe slapd, 5 u pipe slapd, 6 u R /var/lib/ldap/data.mdb, 9 u R /var/lib/ldap/lock.mdb', late: '/var/lib/ldap/lock.mdb /var/lib/ldap/data.mdb' },
  smbd: { io: 'j', f: '3 u ep, 4 u efd, 5 u R /var/cache/samba/gencache.tdb, 6 u R /var/lib/samba/private/secrets.tdb, 7 u R /run/samba/smbXsrv_version_global.tdb, 8 u R /run/samba/smbXsrv_client_global.tdb, 9 u R /run/samba/smbXsrv_session_global.tdb, 10 u R /run/samba/smbXsrv_tcon_global.tdb, 11 u R /run/samba/smbXsrv_open_global.tdb, 12 u R /run/samba/locking.tdb, 13 u R /run/samba/leases.tdb, 14 u R /run/samba/brlock.tdb, 15 u R /var/lib/samba/account_policy.tdb, 16 u R /var/lib/samba/registry.tdb, 17 u R /var/lib/samba/share_info.tdb, 18 u R /run/samba/names.tdb, 19 u pipe smbd',
    late: '/var/cache/samba/gencache.tdb /var/lib/samba/private/secrets.tdb /run/samba/smbXsrv_version_global.tdb /run/samba/locking.tdb /run/samba/leases.tdb /run/samba/brlock.tdb /var/lib/samba/registry.tdb /var/lib/samba/share_info.tdb' },
  'smbd:smbd-notifyd': { io: 'j', f: '3 u ep, 4 u efd, 5 u R /var/cache/samba/gencache.tdb, 6 u R /run/samba/notify_index.tdb, 7 u pipe smbd', late: '/var/cache/samba/gencache.tdb /run/samba/notify_index.tdb' },
  'smbd:smbd-cleanupd': { io: 'j', f: '3 u ep, 4 u efd, 5 u R /var/cache/samba/gencache.tdb, 6 u pipe smbd', late: '/var/cache/samba/gencache.tdb' },
  nmbd: { io: 'j', f: '3 u ep, 4 u efd, 5 u R /var/cache/samba/gencache.tdb, 6 u R /var/lib/samba/wins.dat?, 7 u pipe nmbd, 8 u R /run/samba/names.tdb', late: '/var/cache/samba/gencache.tdb /run/samba/names.tdb' },
  rsync: { io: 'j', f: '3 w R /var/log/rsyncd.log?' },
  rpcbind: { io: 'n', f: '3 uW R /run/rpcbind.lock' },
  mysqld: { io: 'mysql', f: '3 u R /var/lib/mysql/#innodb_redo/#ib_redo10, 4 u R /var/lib/mysql/#innodb_redo/#ib_redo11_tmp, 5 u R /var/lib/mysql/ibdata1, 6 u R /var/lib/mysql/#innodb_temp/temp_1.ibt, 7 u R /var/lib/mysql/#innodb_temp/temp_2.ibt, 8 u R /var/lib/mysql/ibtmp1, 9 u R /var/lib/mysql/mysql.ibd, 10 u R /var/lib/mysql/undo_001, 11 u R /var/lib/mysql/undo_002, 12 u R /var/lib/mysql/sys/sys_config.ibd, 13 u R /var/lib/mysql/binlog.index, 14 u R /var/lib/mysql/binlog.000001, 15 u efd, 16 u efd, 17 u ep, 18 u R /var/lib/mysql/auto.cnf, 19 u R /var/lib/mysql/mysql/general_log.CSV, 20 u R /var/lib/mysql/mysql/slow_log.CSV, 23 u ep, 24 u efd, 25 u efd' },
  postgres: { io: 'postgres', f: '3 r pipe pgdeath, 4 w pipe pgdeath, 5 u ep, 9 u ep' },
  'postgres:': { io: 'postgres', f: '3 r pipe pgdeath, 5 u ep' },
  xrdp: { io: 'j', f: '3 w R /var/log/xrdp.log' },
  'xrdp:xrdp-sesman': { io: 'j', f: '3 w R /var/log/xrdp-sesman.log' },
  cupsd: { io: 'j', f: '3 u ep, 4 r ino' },
  p910nd: { io: 'N' },
  iperf3: { io: 'N' },
  java: { io: 'j', f: '3 r R /usr/lib/jvm/java-21-openjdk-amd64/lib/modules, 4 u efd, 5 u ep, 6 u efd, 7 u ep', fill: 'ep efd' },
  asterisk: { io: 'n', f: '3 w R /var/log/asterisk/messages.log, 4 u ep, 5 u efd', fill: 'ep efd tfd' },
  mosquitto: { io: 'j', f: '3 w R /var/log/mosquitto/mosquitto.log, 4 u ep' },
  mediamtx: { io: 'j', f: '3 u ep, 4 u efd', fill: 'ep' },
  telegraf: { io: 'j', f: '3 u ep, 4 u efd', fill: 'ep' },
  nfcapd: { io: 'N', f: '4 u R /var/cache/nfdump/nfcapd.current.{pid}' },
  vdaemon: { io: 'j', f: '3 u ep, 4 u efd', fill: 'ep efd' },
  oftpd: { io: 'j' },
  python3: { io: 'j' },
  freeradius: { io: 'n', f: '3 w R /var/log/freeradius/radius.log, 4 r pipe radiusd, 5 w pipe radiusd, 6 u ep' },
  mountd: { io: 'N', f: '3 r R /proc/net/rpc/auth.unix.ip/channel, 4 r R /proc/net/rpc/nfsd.export/channel' },
  statd: { io: 'N', f: '3 u R /var/lib/nfs/state' },
};
/** 特別的 stdio：nginx、Apache、MySQL、PostgreSQL 把 stderr 接到自己的紀錄檔 */
const IO = {
  nginx: '0 u null, 1 u null, 2 w R /var/log/nginx/error.log',
  apache2: '0 r null, 1 w null, 2 w R /var/log/apache2/error.log',
  mysql: '0 r null, 1 w R /var/log/mysql/error.log, 2 w R /var/log/mysql/error.log',
  postgres: '0 r null, 1 w R /var/log/postgresql/postgresql-16-main.log, 2 w R /var/log/postgresql/postgresql-16-main.log',
  j: '0 r null, 1 u J, 2 u J',
  n: '0 r null, 1 w null, 2 w null',
  N: '0 u null, 1 u null, 2 u null',
  t: '0 u tty, 1 u tty, 2 u tty',
};

/** 一筆 → { fd（數字或 '+'）, mode, lock, kind, arg }；參數最後有 ? 的是「可能沒有」（這個模擬一律不列） */
function parse(s) {
  const out = [];
  for (const t of String(s || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const [fd, m, kind, ...rest] = t.split(/\s+/), arg = rest.join(' ');
    if (/\?$/.test(kind) || /\?$/.test(arg)) continue;
    out.push({ fd: fd === '+' ? '+' : +fd, mode: m[0], lock: m[1] || ' ', kind, arg });
  }
  return out;
}
const CACHE = new Map();
/** 這個程式的設定（key 是 engine/proctab.js 的 key：postgres 的背景程式是 postgres:…、容器的是 ctr:…） */
export function profileOf(p) {
  if (!p || p.kthread) return null;
  const k = p.key || '';
  const name = P[k] ? k : k.startsWith('postgres:') ? 'postgres:' : k.startsWith('docker-proxy:') ? 'docker-proxy' : k.startsWith('shim:') ? 'shim'
    : k.startsWith('usystemd:') ? 'usystemd' : k.startsWith('sdpam:') ? 'sdpam' : k.startsWith('cmd:') || k === 'cmd' ? 'cmd' : k.startsWith('ctr:') ? 'ctr' : P[k.split(':')[0]] ? k.split(':')[0] : null;
  if (!CACHE.has(name)) {
    const d = name && P[name], ioKey = d ? d.io : name === 'cmd' ? 't' : name === 'ctr' ? 'ctr' : 'j';
    const io = IO[ioKey] ? parse(IO[ioKey]) : [];
    CACHE.set(name, { name, io: ioKey, files: [...io, ...parse(d && d.f)], fill: d && d.fill ? d.fill.split(' ') : [], late: d && d.late ? d.late.split(' ') : [] });
  }
  return CACHE.get(name);
}
/** stdio 接到 journald 的程式（engine/hostsock.js 給它一條到 /run/systemd/journal/stdout 的 stream socket，放在 fd 1 與 2） */
export const journalStdio = (p) => { const f = profileOf(p); return !!f && f.io === 'j'; };
/** 這個程式已經用掉的 fd（socket 以外的；+ 的不算，那些排在 socket 後面） */
export function reservedFds(p) {
  const f = profileOf(p);
  return f ? f.files.filter((x) => x.fd !== '+' && x.kind !== 'J').map((x) => x.fd) : [];
}
