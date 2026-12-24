// 主機（Ubuntu 24.04 Server）上的程式：ss -p 與之後的 ps 共用同一張表，pid 才對得起來。
// pid 照開機的順序：核心的執行緒、systemd 帶起來的系統服務、關卡給的服務（照 dev.services 的 daemon）、tty1 的 getty。
// 同一台主機每次算出來都一樣（照設備的 id 算間隔），不同的主機不一樣。
// comm 是核心的 task->comm：最多 15 個字元（TASK_COMM_LEN 16），所以 systemd-resolved 是 systemd-resolve。
import { CATALOG } from './model.js';
import { hash } from './sim/core.js';

/** 幾顆 CPU（nproc）：虛擬機 2、桌機與筆電 4、機架式伺服器 8 —— BIND 每顆 CPU 一組 socket、nginx 每顆一個 worker */
export function cpusOf(dev) {
  const c = CATALOG[dev.model] || {};
  return c.vm || c.shape === 'vm' ? 2 : c.shape === 'rack1u' ? 8 : 4;
}

const NOLOGIN = '/usr/sbin/nologin';
/**
 * 24.04 Server 裝好之後 /etc/passwd 裡 base-passwd 後面的系統帳號（照檔案裡的順序）：[名稱, UID, GID, GECOS, 家目錄, shell]。
 * 套件用 systemd-sysusers 建的從 999 往下，用 adduser --system 建的從 100 往上（所以號碼跳來跳去）
 */
export const OS_PASSWD = [
  ['systemd-network', 998, 998, 'systemd Network Management', '/', NOLOGIN], ['systemd-timesync', 997, 997, 'systemd Time Synchronization', '/', NOLOGIN],
  ['dhcpcd', 100, 65534, 'DHCP Client Daemon,,,', '/usr/lib/dhcpcd', '/bin/false'], ['messagebus', 101, 102, '', '/nonexistent', NOLOGIN],
  ['systemd-resolve', 992, 992, 'systemd Resolver', '/', NOLOGIN], ['pollinate', 102, 1, '', '/var/cache/pollinate', '/bin/false'],
  ['polkitd', 991, 991, 'User for polkitd', '/', NOLOGIN], ['syslog', 103, 104, '', '/nonexistent', NOLOGIN], ['uuidd', 104, 105, '', '/run/uuidd', NOLOGIN],
  ['tcpdump', 105, 107, '', '/nonexistent', NOLOGIN], ['tss', 106, 108, 'TPM software stack,,,', '/var/lib/tpm', '/bin/false'],
  ['landscape', 107, 109, '', '/var/lib/landscape', NOLOGIN], ['fwupd-refresh', 989, 989, 'Firmware update daemon', '/var/lib/fwupd', NOLOGIN],
  ['usbmux', 108, 46, 'usbmux daemon,,,', '/var/lib/usbmux', NOLOGIN], ['sshd', 109, 65534, '', '/run/sshd', NOLOGIN]];
/**
 * /etc/group 裡 base-passwd 後面的群組（照建立的順序）：systemd 的 sysusers（999 往下）、lxd-installer 的 lxd（101）、
 * 之後每個套件建的。messagebus 的 GID 是 102、syslog 是 104……就是因為 101、103 先被 lxd、_ssh 拿走了
 */
export const OS_GROUPS = [['systemd-journal', 999], ['systemd-network', 998], ['systemd-timesync', 997], ['input', 996], ['sgx', 995], ['kvm', 994], ['render', 993],
  ['lxd', 101], ['messagebus', 102], ['systemd-resolve', 992], ['_ssh', 103], ['polkitd', 991], ['crontab', 990], ['syslog', 104], ['uuidd', 105], ['rdma', 106],
  ['tcpdump', 107], ['tss', 108], ['landscape', 109], ['fwupd-refresh', 989]];
export const OS_USERS = OS_PASSWD.map((u) => [u[0], u[1]]);
const OS_UID = Object.fromEntries(OS_USERS);
/** 關卡給的服務的套件建立的帳號：[GECOS, 家目錄, shell]（UID 從 110 往上照裝的順序，GID 跟 UID 一樣） */
export const PKG_ACCTS = {
  postfix: ['', '/var/spool/postfix', NOLOGIN], bind: ['', '/var/cache/bind', NOLOGIN], tftp: ['tftp daemon,,,', '/srv/tftp', NOLOGIN],
  _chrony: ['Chrony daemon,,,', '/var/lib/chrony', NOLOGIN], 'Debian-snmp': ['', '/var/lib/snmp', '/bin/false'], openldap: ['OpenLDAP Server Account,,,', '/var/lib/ldap', '/bin/false'],
  _rpc: ['', '/run/rpcbind', NOLOGIN], mysql: ['MySQL Server,,,', '/nonexistent', '/bin/false'], postgres: ['PostgreSQL administrator,,,', '/var/lib/postgresql', '/bin/bash'],
  xrdp: ['', '/run/xrdp', NOLOGIN], tomcat: ['Apache Tomcat', '/var/lib/tomcat', NOLOGIN], asterisk: ['Asterisk PBX daemon,,,', '/var/lib/asterisk', NOLOGIN],
  mosquitto: ['', '/var/lib/mosquitto', NOLOGIN], telegraf: ['', '/etc/telegraf', '/bin/false'], freerad: ['', '/etc/freeradius', NOLOGIN], statd: ['', '/var/lib/nfs', NOLOGIN],
};
/** 套件建立的帳號（照 dev.services 的順序裝的）：[[名稱, UID]] */
export function pkgUsers(dev) {
  const out = [];
  for (const k of daemonsOf(dev)) { const p = DAEMONS[k] && DAEMONS[k].pkg; if (p && !out.some((x) => x[0] === p)) out.push([p, 110 + out.length]); }
  return out;
}

/**
 * 每一種服務的程式（關卡的 dev.services 照協定與埠對應過來）：
 * comm、user（程式跑的帳號）、sockUser（建 socket 的帳號；沒有就是 root —— 用 root 綁好埠才換帳號的那種）、worker（nginx 的 worker 的帳號）、
 * systemd 的 unit、pkg（套件建立的系統帳號）、login（登入的人自己跑的）、kernel（核心裡的服務，沒有程式）
 */
export const DAEMONS = {
  nginx: { comm: 'nginx', unit: 'nginx.service', cmd: 'nginx: master process /usr/sbin/nginx -g daemon on; master_process on;', worker: 'www-data', wcmd: 'nginx: worker process' },
  apache2: { comm: 'apache2', unit: 'apache2.service', cmd: '/usr/sbin/apache2 -k start', worker: 'www-data', wcmd: '/usr/sbin/apache2 -k start', workers: 2 },
  vsftpd: { comm: 'vsftpd', unit: 'vsftpd.service', cmd: '/usr/sbin/vsftpd /etc/vsftpd.conf' },
  telnetd: { comm: 'inetd', unit: 'inetutils-inetd.service', cmd: '/usr/sbin/inetutils-inetd' },
  master: { comm: 'master', unit: 'postfix@-.service', cmd: '/usr/lib/postfix/sbin/master -w', pkg: 'postfix', kids: [['qmgr', 'postfix', 'qmgr -l -t unix -u'], ['pickup', 'postfix', 'pickup -l -t unix -u -c']] },
  named: { comm: 'named', unit: 'named.service', cmd: '/usr/sbin/named -f -u bind', pkg: 'bind', user: 'bind', sockUser: 'bind' },
  intftpd: { comm: 'in.tftpd', unit: 'tftpd-hpa.service', cmd: '/usr/sbin/in.tftpd --listen --user tftp --address :69 --secure /srv/tftp', pkg: 'tftp' },
  chronyd: { comm: 'chronyd', unit: 'chrony.service', cmd: '/usr/sbin/chronyd -F 1', pkg: '_chrony', user: '_chrony' },
  snmpd: { comm: 'snmpd', unit: 'snmpd.service', cmd: '/usr/sbin/snmpd -LOw -u Debian-snmp -g Debian-snmp -I -smux mteTrigger mteTriggerConf -f -p /run/snmpd.pid', pkg: 'Debian-snmp', user: 'Debian-snmp' },
  snmptrapd: { comm: 'snmptrapd', unit: 'snmptrapd.service', cmd: '/usr/sbin/snmptrapd -LOw -f -p /run/snmptrapd.pid' },
  slapd: { comm: 'slapd', unit: 'slapd.service', cmd: '/usr/sbin/slapd -h ldap:/// ldapi:/// ldaps:/// -g openldap -u openldap -F /etc/ldap/slapd.d', pkg: 'openldap', user: 'openldap' },
  smbd: { comm: 'smbd', unit: 'smbd.service', cmd: '/usr/sbin/smbd --foreground --no-process-group', kids: [['smbd-notifyd', 'root', 'smbd: notifyd .'], ['smbd-cleanupd', 'root', 'smbd: cleanupd .']] },
  nmbd: { comm: 'nmbd', unit: 'nmbd.service', cmd: '/usr/sbin/nmbd --foreground --no-process-group' },
  rsyslogd: { comm: 'rsyslogd', unit: 'rsyslog.service', cmd: '/usr/sbin/rsyslogd -n -iNONE', user: 'syslog' },
  rsync: { comm: 'rsync', unit: 'rsync.service', cmd: '/usr/bin/rsync --daemon --no-detach' },
  nfsd: { kernel: true },
  rpcbind: { comm: 'rpcbind', unit: 'rpcbind.service', cmd: '/sbin/rpcbind -f -w', pkg: '_rpc', user: '_rpc' },
  mysqld: { comm: 'mysqld', unit: 'mysql.service', cmd: '/usr/sbin/mysqld', pkg: 'mysql', user: 'mysql', sockUser: 'mysql' },
  postgres: { comm: 'postgres', unit: 'postgresql@16-main.service', cmd: '/usr/lib/postgresql/16/bin/postgres -D /var/lib/postgresql/16/main -c config_file=/etc/postgresql/16/main/postgresql.conf', pkg: 'postgres', user: 'postgres', sockUser: 'postgres' },
  xrdp: { comm: 'xrdp', unit: 'xrdp.service', cmd: '/usr/sbin/xrdp', pkg: 'xrdp', user: 'xrdp', sockUser: 'xrdp', kids: [['xrdp-sesman', 'root', '/usr/sbin/xrdp-sesman']] },
  cupsd: { comm: 'cupsd', unit: 'cups.service', cmd: '/usr/sbin/cupsd -l' },
  p910nd: { comm: 'p910nd', unit: 'p910nd.service', cmd: '/usr/sbin/p910nd -b -f /dev/usb/lp0 0', user: 'lp' },
  iperf3: { comm: 'iperf3', cmd: 'iperf3 -s -D', login: true },
  java: { comm: 'java', unit: 'tomcat10.service', cmd: '/usr/lib/jvm/default-java/bin/java -Djava.util.logging.config.file=/var/lib/tomcat10/conf/logging.properties -Djava.util.logging.manager=org.apache.juli.ClassLoaderLogManager -Djava.awt.headless=true org.apache.catalina.startup.Bootstrap start', pkg: 'tomcat', user: 'tomcat', sockUser: 'tomcat' },
  asterisk: { comm: 'asterisk', unit: 'asterisk.service', cmd: '/usr/sbin/asterisk -g -f -p -U asterisk', pkg: 'asterisk', user: 'asterisk', sockUser: 'asterisk' },
  mosquitto: { comm: 'mosquitto', unit: 'mosquitto.service', cmd: '/usr/sbin/mosquitto -c /etc/mosquitto/mosquitto.conf', pkg: 'mosquitto', user: 'mosquitto', sockUser: 'mosquitto' },
  mediamtx: { comm: 'mediamtx', unit: 'mediamtx.service', cmd: '/usr/local/bin/mediamtx /usr/local/etc/mediamtx.yml' },
  telegraf: { comm: 'telegraf', unit: 'telegraf.service', cmd: '/usr/bin/telegraf -config /etc/telegraf/telegraf.conf -config-directory /etc/telegraf/telegraf.d', pkg: 'telegraf', user: 'telegraf', sockUser: 'telegraf' },
  nfcapd: { comm: 'nfcapd', unit: 'nfdump.service', cmd: '/usr/bin/nfcapd -D -P /run/nfcapd.pid -w /var/cache/nfdump -p 2055' },
  vdaemon: { comm: 'vdaemon', unit: 'vdaemon.service', cmd: '/usr/bin/vdaemon' },
  oftpd: { comm: 'oftpd', unit: 'oftpd.service', cmd: '/usr/sbin/oftpd' },
  python3: { comm: 'python3', unit: 'app.service', cmd: '/usr/bin/python3 /opt/app/server.py' },
  freeradius: { comm: 'freeradius', unit: 'freeradius.service', cmd: '/usr/sbin/freeradius -f', pkg: 'freerad', user: 'freerad' },
  mountd: { comm: 'rpc.mountd', unit: 'nfs-mountd.service', cmd: '/usr/sbin/rpc.mountd' },
  statd: { comm: 'rpc.statd', unit: 'rpc-statd.service', cmd: '/sbin/rpc.statd --no-notify', pkg: 'statd', user: 'statd', sockUser: 'statd' },
};

/** 協定與埠 → 程式（網站看 dev.web.server 是 nginx 還是 Apache） */
export function daemonOf(dev, proto, port) {
  const web = /apache/i.test(String((dev.web || {}).server || '')) ? 'apache2' : 'nginx';
  if (proto === 'udp') return { 53: 'named', 67: null, 69: 'intftpd', 111: 'rpcbind', 123: 'chronyd', 137: 'nmbd', 138: 'nmbd', 161: 'snmpd', 162: 'snmptrapd', 514: 'rsyslogd', 1812: 'freeradius', 1813: 'freeradius', 2055: 'nfcapd', 5060: 'asterisk', 12346: 'vdaemon', 16384: 'asterisk', 47808: 'python3' }[port] ?? 'python3';
  return { 21: 'vsftpd', 22: 'sshd', 23: 'telnetd', 25: 'master', 53: 'named', 80: web, 389: 'slapd', 443: web, 445: 'smbd', 139: 'smbd', 465: 'master', 502: 'python3', 514: 'oftpd', 554: 'mediamtx', 587: 'master', 631: 'cupsd',
    636: 'slapd', 873: 'rsync', 2049: 'nfsd', 3306: 'mysqld', 3389: 'xrdp', 5001: 'nginx', 5060: 'asterisk', 5201: 'iperf3', 5432: 'postgres', 8080: 'java', 8443: web, 8883: 'mosquitto', 9100: 'p910nd', 57500: 'telegraf' }[port] ?? 'python3';
}

/** 這個埠有沒有服務在聽。DNS 伺服器（BIND、公共 DNS）一定同時聽 UDP 與 TCP 53：關卡只寫 UDP 的也算 */
export const hasPort = (services, proto, port) => (services || []).some((s) => +s.port === port && (s.proto === proto || (port === 53 && proto === 'tcp' && s.proto === 'udp')));

/** 這台主機上有哪些服務程式（照 dev.services 第一次出現的順序；Samba 的 smbd 帶著 nmbd、NFS 帶著 rpcbind） */
export function daemonsOf(dev) {
  const out = [];
  const add = (k) => { if (k && !out.includes(k)) out.push(k); };
  for (const s of dev.services || []) {
    const k = daemonOf(dev, s.proto, s.port);
    if (k === 'nfsd') add('rpcbind');
    add(k);
    if (k === 'smbd') add('nmbd');
    if (k === 'nfsd') { add('mountd'); add('statd'); }
  }
  // NFS 用戶端：nfs-common 相依 rpcbind，rpcbind.socket 開機就在聽 111
  if ((dev.mounts || []).length) add('rpcbind');
  return out;
}

/** 這台主機的帳號：UID 與名稱（系統帳號、套件建立的、登入的那一個 1000） */
export function uidTable(dev, login) {
  const t = { root: 0, daemon: 1, bin: 2, sys: 3, lp: 7, mail: 8, 'www-data': 33, nobody: 65534, ...OS_UID };
  for (const [p, u] of pkgUsers(dev)) if (t[p] == null) t[p] = u;
  if (login) t[login] = 1000;
  // 之後用 adduser 建的帳號（FTP / SFTP 的帳號）：1001、1002…
  for (const u of (dev && dev.ftpUsers) || []) if (u.user && t[u.user] == null) t[u.user] = acctUid(dev, login, u.user);
  return t;
}

/**
 * 每一種程式在 ps 上的樣子：vsz / rss（KiB）、nlwp（執行緒的數目）、th（執行緒的名稱：第一個是主執行緒，不夠的照最後一個）、
 * wc（在核心裡等的地方，/proc/PID/wchan）、nice、cls（排程：0 TS、1 FIFO、2 RR）、rt（即時的優先順序）、locked（mlockall：STAT 的 L）、
 * c0（啟動時用掉的 CPU 秒數）、r（之後平均每秒用掉幾秒的 CPU）、f（ps -l 的 F：1 fork 之後沒有 exec、4 用過超級使用者的權限）。
 * 數字是 Ubuntu 24.04 Server 剛裝好、開機幾天後的樣子（同一個程式在每台主機上差一點點，見 memOf）
 */
export const PINFO = {
  systemd: { vsz: 22540, rss: 13568, wc: 'ep_poll', c0: 1.62, r: 3.6e-5, f: 4 },
  journald: { vsz: 50172, rss: 16512, wc: 'ep_poll', nice: -1, c0: 0.31, r: 7e-6, f: 4 },
  multipathd: { vsz: 289424, rss: 27264, nlwp: 7, th: ['multipathd'], wc: 'futex_wait_queue', locked: true, cls: 2, rt: 99, c0: 0.06, r: 4.4e-5, f: 4 },
  udevd: { vsz: 26432, rss: 6912, wc: 'ep_poll', c0: 0.62, r: 1.2e-6, f: 4 },
  resolved: { vsz: 21584, rss: 12928, wc: 'ep_poll', c0: 0.12, r: 4.5e-6, f: 4 },
  timesyncd: { vsz: 91020, rss: 7424, nlwp: 2, th: ['systemd-timesyn', 'sd-resolve'], wc: 'ep_poll', c0: 0.05, r: 1.1e-6, f: 4 },
  dbus: { vsz: 9628, rss: 5248, wc: 'ep_poll', c0: 0.28, r: 2.6e-6, f: 4 },
  nm: { vsz: 333176, rss: 20096, nlwp: 3, th: ['NetworkManager', 'gmain', 'gdbus'], wc: 'do_sys_poll', c0: 0.48, r: 1.1e-5, f: 4 },
  polkitd: { vsz: 308164, rss: 8064, nlwp: 3, th: ['polkitd', 'gmain', 'gdbus'], wc: 'do_sys_poll', c0: 0.09, r: 6e-7, f: 4 },
  logind: { vsz: 18108, rss: 8320, wc: 'ep_poll', c0: 0.07, r: 1.5e-6, f: 4 },
  udisksd: { vsz: 468884, rss: 13440, nlwp: 5, th: ['udisksd', 'gmain', 'gdbus', 'probing-thread', 'cleanup'], wc: 'do_sys_poll', c0: 0.27, r: 3.3e-6, f: 4 },
  rsyslog: { vsz: 222508, rss: 6016, nlwp: 4, th: ['rsyslogd', 'in:imuxsock', 'in:imklog', 'rs:main Q:Reg'], wc: 'do_select', c0: 0.04, r: 2.2e-6, f: 4 },
  cron: { vsz: 6824, rss: 2688, wc: 'hrtimer_nanosleep', c0: 0.01, r: 2.4e-6, f: 4 },
  mm: { vsz: 392424, rss: 12160, nlwp: 3, th: ['ModemManager', 'gmain', 'gdbus'], wc: 'do_sys_poll', c0: 0.21, r: 8e-7, f: 4 },
  snapd: { vsz: 1984240, rss: 34688, nlwp: 11, th: ['snapd'], wc: 'futex_wait_queue', c0: 1.9, r: 2.2e-5, f: 4 },
  containerd: { vsz: 1867320, rss: 47360, nlwp: 9, th: ['containerd'], wc: 'futex_wait_queue', c0: 0.6, r: 6.5e-5, f: 4 },
  uu: { vsz: 109736, rss: 22528, nlwp: 2, th: ['unattended-upgr', 'gmain'], wc: 'do_sys_poll', c0: 0.16, r: 0, f: 4 },
  dockerd: { vsz: 2416380, rss: 78208, nlwp: 13, th: ['dockerd'], wc: 'futex_wait_queue', c0: 1.1, r: 4e-5, f: 4 },
  'docker-proxy': { vsz: 1745052, rss: 3968, nlwp: 7, th: ['docker-proxy'], wc: 'futex_wait_queue', c0: 0.01, r: 1e-7, f: 0 },
  shim: { vsz: 1238352, rss: 13312, nlwp: 10, th: ['containerd-shim'], wc: 'futex_wait_queue', c0: 0.04, r: 4e-6, f: 4 },
  agetty: { vsz: 6176, rss: 1920, wc: 'do_select', c0: 0, r: 0, f: 4 },
  login: { vsz: 9240, rss: 4992, wc: 'do_wait', c0: 0.02, r: 0, f: 4 },
  usystemd: { vsz: 20156, rss: 11520, wc: 'ep_poll', c0: 0.08, r: 5e-7, f: 4 },
  sdpam: { vsz: 21148, rss: 3540, wc: 'do_sigtimedwait', c0: 0, r: 0, f: 5 },
  bash: { vsz: 8648, rss: 5376, wc: 'do_wait', c0: 0.01, r: 0, f: 4 },
  sshd: { vsz: 12020, rss: 7936, wc: 'do_sys_poll', c0: 0.01, r: 0, f: 4 },
  'sshd:priv': { vsz: 14736, rss: 9600, wc: 'do_sys_poll', c0: 0.02, r: 0, f: 4 },
  'sshd:net': { vsz: 14172, rss: 6016, wc: 'do_sys_poll', c0: 0, r: 0, f: 5 },
  'sshd:user': { vsz: 14996, rss: 6784, wc: 'do_sys_poll', c0: 0.01, r: 0, f: 5 },
  'sftp-server': { vsz: 7808, rss: 5120, wc: 'do_select', c0: 0, r: 0, f: 0 },
  'vsftpd:sess': { vsz: 9412, rss: 3584, wc: 'do_sys_poll', c0: 0, r: 0, f: 5 },
  client: { vsz: 13908, rss: 7552, wc: 'do_sys_poll', c0: 0.01, r: 0, f: 0 },
  // 關卡給的服務
  nginx: { vsz: 55228, rss: 1732, wc: 'sigsuspend', f: 4 },
  'nginx:w': { vsz: 55892, rss: 5604, wc: 'ep_poll', r: 1e-7, f: 5 },
  apache2: { vsz: 6680, rss: 4608, wc: 'do_select', r: 1e-6, f: 4 },
  'apache2:w': { vsz: 752396, rss: 4352, nlwp: 27, th: ['apache2'], wc: 'ep_poll', f: 5 },
  vsftpd: { vsz: 9412, rss: 3712, wc: 'inet_csk_accept', f: 4 },
  telnetd: { vsz: 2832, rss: 1280, wc: 'do_select', f: 4 },
  master: { vsz: 42476, rss: 4608, wc: 'ep_poll', r: 5e-7, f: 4 },
  'master:qmgr': { vsz: 42804, rss: 6912, wc: 'ep_poll', f: 0 },
  'master:pickup': { vsz: 42764, rss: 6784, wc: 'ep_poll', f: 0 },
  named: { vsz: 292832, rss: 31232, nlwp: 9, th: ['named', 'isc-loop-0000', 'isc-loop-0001', 'isc-offload-000', 'isc-net-0000'], wc: 'futex_wait_queue', r: 1.2e-5, f: 4 },
  intftpd: { vsz: 4464, rss: 1920, wc: 'do_select', f: 4 },
  chronyd: { vsz: 10664, rss: 3328, wc: 'do_select', r: 2e-6, f: 4 },
  snmpd: { vsz: 25084, rss: 9472, wc: 'do_select', r: 3e-6, f: 4 },
  snmptrapd: { vsz: 13548, rss: 6144, wc: 'do_select', f: 4 },
  slapd: { vsz: 1105512, rss: 9216, nlwp: 3, th: ['slapd'], wc: 'ep_poll', r: 1e-6, f: 4 },
  smbd: { vsz: 99408, rss: 21248, wc: 'ep_poll', r: 1e-6, f: 4 },
  'smbd:smbd-notifyd': { vsz: 97208, rss: 7040, wc: 'ep_poll', f: 1 },
  'smbd:smbd-cleanupd': { vsz: 97196, rss: 6528, wc: 'ep_poll', f: 1 },
  nmbd: { vsz: 17404, rss: 7168, wc: 'ep_poll', r: 2e-6, f: 4 },
  rsync: { vsz: 6896, rss: 2560, wc: 'do_select', f: 4 },
  rpcbind: { vsz: 8084, rss: 3840, wc: 'do_sys_poll', f: 4 },
  mysqld: { vsz: 1786848, rss: 391424, nlwp: 38, th: ['mysqld', 'ib_io_ibuf', 'ib_io_log', 'ib_io_rd-1', 'ib_io_wr-1', 'ib_pg_flush_co', 'ib_log_checkpt', 'ib_log_writer', 'ib_srv_purge', 'connection'], wc: 'do_sys_poll', c0: 3.4, r: 8e-4, f: 4 },
  postgres: { vsz: 222068, rss: 30464, wc: 'ep_poll', c0: 0.2, r: 2e-6, f: 4 },
  xrdp: { vsz: 12516, rss: 3840, wc: 'do_sys_poll', f: 4 },
  'xrdp:xrdp-sesman': { vsz: 12108, rss: 3200, wc: 'do_sys_poll', f: 0 },
  cupsd: { vsz: 39152, rss: 13184, wc: 'ep_poll', f: 4 },
  p910nd: { vsz: 2624, rss: 1152, wc: 'do_select', f: 4 },
  iperf3: { vsz: 9168, rss: 3584, wc: 'do_select', f: 0 },
  java: { vsz: 3841252, rss: 182784, nlwp: 46, th: ['java'], wc: 'futex_wait_queue', c0: 14, r: 9e-4, f: 4 },
  asterisk: { vsz: 2106084, rss: 51328, nlwp: 41, th: ['asterisk'], wc: 'do_sys_poll', c0: 2.1, r: 1.5e-4, f: 4 },
  mosquitto: { vsz: 11240, rss: 6528, wc: 'ep_poll', r: 2e-6, f: 4 },
  mediamtx: { vsz: 1263740, rss: 25472, nlwp: 8, th: ['mediamtx'], wc: 'futex_wait_queue', r: 2e-5, f: 4 },
  telegraf: { vsz: 6512032, rss: 81920, nlwp: 12, th: ['telegraf'], wc: 'futex_wait_queue', c0: 0.9, r: 3e-4, f: 4 },
  nfcapd: { vsz: 5636, rss: 2816, wc: 'do_select', r: 4e-6, f: 1 },
  vdaemon: { vsz: 418704, rss: 18176, nlwp: 4, th: ['vdaemon'], wc: 'futex_wait_queue', r: 2e-5, f: 4 },
  oftpd: { vsz: 2756, rss: 1408, wc: 'inet_csk_accept', f: 4 },
  python3: { vsz: 32140, rss: 21248, wc: 'do_select', r: 5e-6, f: 4 },
  freeradius: { vsz: 98316, rss: 13056, nlwp: 6, th: ['freeradius'], wc: 'do_select', r: 3e-6, f: 4 },
  mountd: { vsz: 8800, rss: 2816, wc: 'do_select', f: 4 },
  statd: { vsz: 4520, rss: 2304, wc: 'do_select', f: 4 },
};
/** 沒有寫在表上的：一般的小程式 */
const PDEF = { vsz: 12288, rss: 6144, wc: 'do_select', c0: 0.01, r: 0, f: 4 };
/** postgres 16 的背景程式（postmaster 的子程式，每個都自己 setsid：STAT 是 Ss） */
const PG_KIDS = ['checkpointer', 'background writer', 'walwriter', 'autovacuum launcher', 'logical replication launcher'];
export const infoOf = (key) => PINFO[key] || PINFO[String(key).split(':')[0] + ':' + String(key).split(':').pop()] || PINFO[String(key).split(':')[0]] || PDEF;

/**
 * 核心的執行緒（kthreadd 的子程式，Linux 6.8）：開機的前一兩秒就都起來了，pid 從 2 號連著往上，中間跳過的是開機時已經結束的。
 * workqueue 的 rescuer 是 kworker/R-（名稱截到 15 個字）、per-CPU 的 worker 是 kworker/N:M，名稱後面是它最後做的工作（wq_worker_comm）；
 * 其他的 kthread 名稱不截短（/proc/PID/comm 給完整的名稱：pool_workqueue_release、rcu_tasks_rude_kthread）。
 * 回傳 [{ pid, comm, st, wc, nice, cls, rt, r, t }]（st 只有第一個字與 nice 的記號，s、l、+ 由 ps 照 sid / nlwp / tpgid 補上）
 */
export function kthreadList(dev) {
  const n = cpusOf(dev), g = (k, lo, hi) => lo + (hash(`${dev.id}|kt${k}`) % (hi - lo + 1));
  const out = [];
  let pid = 2, t = 0.0;
  const K = (comm, st = 'S', wc = 'kthread_worker_fn', x = {}) => { t += 0.002 + (hash(`${dev.id}|${pid}`) % 9) / 1000; out.push({ pid, comm, st, wc, nice: 0, cls: 0, rt: 0, r: 0, ...x, t: +t.toFixed(3) }); pid += 1; };
  const R = (w) => K('kworker/R-' + w, 'I', 'rescuer_thread', { nice: -20 });
  K('kthreadd', 'S', 'kthreadd', { r: 2e-7 });
  K('pool_workqueue_release', 'S', 'kthread_worker_fn');
  ['rcu_g', 'rcu_p', 'slub_', 'netns'].forEach(R);
  K('kworker/0:0-events', 'I', 'worker_thread');
  K('kworker/0:1-events', 'I', 'worker_thread');
  K('kworker/0:0H-events_highpri', 'I', 'worker_thread', { nice: -20 });
  K(`kworker/u${2 * n}:0-events_unbound`, 'I', 'worker_thread');
  R('mm_pe');
  K('rcu_tasks_kthread', 'I', 'rcu_tasks_kthread');
  K('rcu_tasks_rude_kthread', 'I', 'rcu_tasks_kthread');
  K('rcu_tasks_trace_kthread', 'I', 'rcu_tasks_kthread');
  K('ksoftirqd/0', 'S', 'smpboot_thread_fn', { r: 9e-6 });
  K('rcu_preempt', 'I', 'rcu_gp_kthread', { r: 3.8e-5 * Math.min(n, 4) });
  K('migration/0', 'S', 'smpboot_thread_fn', { cls: 1, rt: 99, r: 1.5e-6 });
  K('idle_inject/0', 'S', 'smpboot_thread_fn', { cls: 1, rt: 50 });
  K('cpuhp/0', 'S', 'smpboot_thread_fn');
  for (let i = 1; i < n; i++) {
    K(`cpuhp/${i}`, 'S', 'smpboot_thread_fn');
    K(`idle_inject/${i}`, 'S', 'smpboot_thread_fn', { cls: 1, rt: 50 });
    K(`migration/${i}`, 'S', 'smpboot_thread_fn', { cls: 1, rt: 99, r: 1.5e-6 });
    K(`ksoftirqd/${i}`, 'S', 'smpboot_thread_fn', { r: 6e-6 });
    K(`kworker/${i}:0-events`, 'I', 'worker_thread');
    K(`kworker/${i}:0H-events_highpri`, 'I', 'worker_thread', { nice: -20 });
  }
  K(`kworker/u${2 * n + 1}:0-events_unbound`, 'I', 'worker_thread');
  K(`kworker/u${2 * n + 2}:0-events_unbound`, 'I', 'worker_thread');
  K('kdevtmpfs', 'S', 'devtmpfs_work_loop');
  R('inet_');
  K('kauditd', 'S', 'kauditd_thread');
  K('khungtaskd', 'S', 'watchdog');
  K('oom_reaper', 'S', 'oom_reaper');
  R('write');
  K('kcompactd0', 'S', 'kcompactd', { r: 2e-6 });
  K('ksmd', 'S', 'ksm_scan_thread', { nice: 5 });
  K('khugepaged', 'S', 'khugepaged', { nice: 19, r: 4e-7 });
  ['kinte', 'kbloc', 'blkcg'].forEach(R);
  K('irq/9-acpi', 'S', 'irq_thread', { cls: 1, rt: 50 });
  ['tpm_d', 'ata_s', 'md', 'md_bi', 'edac-', 'devfr'].forEach(R);
  K('watchdogd', 'S', 'kthread_worker_fn', { cls: 1, rt: 50 });
  pid += g(1, 1, 4); // 開機時跑過就結束的 kworker
  K('kworker/0:1H-kblockd', 'I', 'worker_thread', { nice: -20 });
  K('kswapd0', 'S', 'kswapd');
  K('ecryptfs-kthread', 'S', 'ecryptfs_threadfn');
  R('kthro');
  pid += g(2, 2, 6);
  R('acpi_');
  pid += g(3, 2, 8);
  R('mld');
  K(`kworker/${n > 1 ? 1 : 0}:1H-kblockd`, 'I', 'worker_thread', { nice: -20 });
  R('ipv6_');
  pid += g(4, 3, 8);
  R('kstrp');
  pid += g(5, 6, 16);
  R('charg');
  pid += g(6, 20, 45); // udev 載入驅動程式的時候
  K('scsi_eh_0', 'S', 'scsi_error_handler');
  R('scsi_');
  K('scsi_eh_1', 'S', 'scsi_error_handler');
  R('scsi_');
  ['nvme-', 'nvme-', 'nvme-'].forEach(R); // nvme-wq、nvme-reset-wq、nvme-delete-wq
  pid += g(7, 15, 40);
  K('jbd2/nvme0n1p2-8', 'S', 'kjournald2', { r: 3e-6 });
  R('ext4-');
  return { list: out, next: pid + g(8, 30, 70) };
}

/**
 * 這台主機開機時就起來的程式（ps 與 ss 共用：engine/proctab.js 再加上登入之後才有的）：[{ pid, ppid, sid, pgid, tty, user, uid, comm, cmd, unit, key, t, kthread }]，照 pid 排。
 * t 是開機之後第幾秒啟動的。系統服務都是 systemd 叫起來的（每個自己一個 session：sid = pgid = pid），服務 fork 出來的子程式跟著父程式的 session。
 * 多執行緒的程式啟動時就開好執行緒：TID 接在 pid 後面（pid 與 TID 共用同一組號碼），所以下一個程式的 pid 要再往後。
 * o = { user（tty1 上登入的帳號：agetty 已經換成 login，pid 不變）, sync（systemd-timesyncd 有沒有在跑）, docker }
 * 回傳 { list, by（key → 程式；同一個 key 的第一個）, uid（帳號 → UID）, last（下一個可以用的 pid）, t（開機的程式都起來的時間） }
 */
export function hostProcs(dev, o = {}) {
  const seed = hash(String(dev.id)), gap = (k, lo, hi) => lo + (hash(`${dev.id}|${k}`) % (hi - lo + 1));
  const uid = uidTable(dev, o.user);
  const list = [], by = {};
  const kt = kthreadList(dev);
  for (const k of kt.list) list.push({ pid: k.pid, ppid: k.pid === 2 ? 0 : 2, sid: 0, pgid: 0, tty: null, user: 'root', uid: 0, comm: k.comm, cmd: '', unit: null, key: 'k:' + k.comm, t: k.t, kthread: k });
  let pid = kt.next, t = 2.9 + (seed % 60) / 100;
  const push = (key, user, comm, cmd, unit, ppid = 1, x = {}) => {
    const par = list.find((q) => q.pid === ppid);
    const own = ppid === 1 || x.leader;
    const p = { pid, ppid, sid: own ? pid : par ? par.sid : pid, pgid: own ? pid : par ? par.pgid : pid, tty: null, user, uid: uid[user] ?? 0, comm: comm.slice(0, 15), cmd, unit, key, t: +t.toFixed(2), ...x };
    list.push(p);
    if (!by[key]) by[key] = p;
    pid += (infoOf(key).nlwp || 1) - 1; // 啟動時就開好的執行緒
    return p;
  };
  // 每啟動一個程式，時間往後走一點（systemd 平行啟動服務，整個開機大約 8 秒）
  const nxt = (k, lo = 3, hi = 40) => { pid += gap(k, lo, hi); t += 0.04 + (hash(`${dev.id}|t${k}`) % 40) / 100; };
  const sysd = { pid: 1, ppid: 0, sid: 1, pgid: 1, tty: null, user: 'root', uid: 0, comm: 'systemd', cmd: '/sbin/init', unit: 'init.scope', key: 'systemd', t: +(1.1 + (seed % 50) / 100).toFixed(2) };
  list.unshift(sysd); by.systemd = sysd;
  push('journald', 'root', 'systemd-journald', '/usr/lib/systemd/systemd-journald', 'systemd-journald.service');
  nxt('mp', 30, 70); push('multipathd', 'root', 'multipathd', '/sbin/multipathd -d -s', 'multipathd.service');
  // multipathd 載入 dm-multipath：多了幾個 rescuer（kmpath_rdacd、kmpathd、kmpath_handlerd、scsi_dh_alua 的 kaluad）
  for (const w of ['kalua', 'kmpat', 'kmpat', 'kmpat']) { pid += 1; list.push({ pid, ppid: 2, sid: 0, pgid: 0, tty: null, user: 'root', uid: 0, comm: 'kworker/R-' + w, cmd: '', unit: null, key: 'k:kworker/R-' + w, t: +(t + 0.05).toFixed(2), kthread: { comm: 'kworker/R-' + w, st: 'I', wc: 'rescuer_thread', nice: -20, cls: 0, rt: 0, r: 0 } }); }
  nxt('ud', 2, 15); push('udevd', 'root', 'systemd-udevd', '/usr/lib/systemd/systemd-udevd', 'systemd-udevd.service');
  nxt('rs', 150, 230); push('resolved', 'systemd-resolve', 'systemd-resolved', '/usr/lib/systemd/systemd-resolved', 'systemd-resolved.service');
  if (o.sync !== false) { nxt('ts', 1, 4); push('timesyncd', 'systemd-timesync', 'systemd-timesyncd', '/usr/lib/systemd/systemd-timesyncd', 'systemd-timesyncd.service'); }
  nxt('db', 40, 90); push('dbus', 'messagebus', 'dbus-daemon', '@dbus-daemon --system --address=systemd: --nofork --nopidfile --systemd-activation --syslog-only', 'dbus.service');
  nxt('nm', 2, 6); push('nm', 'root', 'NetworkManager', '/usr/sbin/NetworkManager --no-daemon', 'NetworkManager.service');
  nxt('pk', 2, 6); push('polkitd', 'polkitd', 'polkitd', '/usr/lib/polkit-1/polkitd --no-debug', 'polkit.service');
  nxt('lg', 1, 4); push('logind', 'root', 'systemd-logind', '/usr/lib/systemd/systemd-logind', 'systemd-logind.service');
  nxt('ux', 1, 4); push('udisksd', 'root', 'udisksd', '/usr/libexec/udisks2/udisksd', 'udisks2.service');
  nxt('sy', 5, 20); push('rsyslog', 'syslog', 'rsyslogd', '/usr/sbin/rsyslogd -n -iNONE', 'rsyslog.service');
  nxt('cr', 1, 6); push('cron', 'root', 'cron', '/usr/sbin/cron -f -P', 'cron.service');
  nxt('mm', 20, 60); push('mm', 'root', 'ModemManager', '/usr/sbin/ModemManager', 'ModemManager.service');
  nxt('sn', 3, 12); push('snapd', 'root', 'snapd', '/usr/lib/snapd/snapd', 'snapd.service');
  if (o.docker) { nxt('ct', 10, 40); push('containerd', 'root', 'containerd', '/usr/bin/containerd', 'containerd.service'); }
  nxt('uu', 30, 90); push('uu', 'root', 'unattended-upgr', '/usr/bin/python3 /usr/share/unattended-upgrades/unattended-upgrade-shutdown --wait-for-signal', 'unattended-upgrades.service');
  // 關卡給的服務（rsyslog 已經在上面；sshd 由 ssh.socket 叫起來，見 engine/proctab.js）
  for (const k of daemonsOf(dev)) {
    const d = DAEMONS[k];
    if (!d || k === 'sshd' || k === 'rsyslogd' || d.login) continue;
    if (d.kernel) {
      // 核心裡的 NFS 伺服器：lockd 與 8 個 nfsd（/proc/fs/nfsd/threads 的預設）
      nxt('d' + k, 8, 30);
      const kts = [['kworker/R-rpcio', 'I', 'rescuer_thread', -20], ['kworker/R-xprti', 'I', 'rescuer_thread', -20], ['lockd', 'S', 'svc_recv', 0], ...Array.from({ length: 8 }, () => ['nfsd', 'S', 'svc_recv', 0])];
      for (const [comm, st, wc, nice] of kts) { pid += 1; list.push({ pid, ppid: 2, sid: 0, pgid: 0, tty: null, user: 'root', uid: 0, comm, cmd: '', unit: null, key: 'k:' + comm, t: +t.toFixed(2), kthread: { comm, st, wc, nice, cls: 0, rt: 0, r: comm === 'nfsd' ? 2e-6 : 0 } }); }
      continue;
    }
    nxt('d' + k, 8, 40);
    const master = push(k, d.user || 'root', d.comm, d.cmd, d.unit);
    // nginx 的 worker（worker_processes auto：每顆 CPU 一個）、Apache 的 prefork / event 子程式、Postfix 的 qmgr、pickup
    const nw = d.worker ? d.workers || Math.min(cpusOf(dev), 4) : 0;
    for (let w = 0; w < nw; w++) { pid += 1; push(k + ':w', d.worker, d.comm, d.wcmd, d.unit, master.pid); }
    for (const [kc, u, cmd] of d.kids || []) { pid += gap(kc, 1, 3); push(k + ':' + kc, u, kc === 'qmgr' || kc === 'pickup' ? kc : d.comm, cmd, d.unit, master.pid); }
    if (k === 'postgres') for (const kc of PG_KIDS) { pid += 1; push('postgres:' + kc.replace(/ /g, '-'), 'postgres', 'postgres', `postgres: 16/main: ${kc} `, d.unit, master.pid, { leader: true }); }
  }
  if (o.docker) {
    nxt('dk', 20, 60);
    const dk = push('dockerd', 'root', 'dockerd', '/usr/bin/dockerd -H fd:// --containerd=/run/containerd/containerd.sock', 'docker.service');
    // 關卡一開始就在跑的容器（restart 政策：dockerd 起來就把它們叫起來）。之後才 docker run / start 的在 engine/proctab.js（容器記著自己的 pid）
    for (const c of (dev.docker && dev.docker.containers) || []) {
      if (c.state !== 'running' || c.pid != null) continue;
      pid += 2 + (hash(c.id) % 6); t += 0.3;
      const cp = ctrProcs(dev, c, pid, +t.toFixed(2), dk.pid, uid);
      for (const p of cp) { list.push(p); if (!by[p.key]) by[p.key] = p; }
      pid = cp.next;
    }
  }
  // tty1：開機時是 agetty；有人登入之後 agetty 用同一個 pid 換成 login（exec：啟動時間也不變），login 再 fork 出登入的 shell（engine/proctab.js）
  nxt('gt', 10, 40);
  if (o.user) push('login', 'root', 'login', '/bin/login -p --', 'getty@tty1.service', 1, { tty: 'tty1' });
  else push('agetty', 'root', 'agetty', '/sbin/agetty -o -p -- \\u --noclear - linux', 'getty@tty1.service', 1, { tty: 'tty1' });
  return { list, by, uid, last: pid + 1, t };
}

// ───────────── 容器 ─────────────
/** 容器裡的主程式（從主機上看：pid 是主機的、UID 照容器裡的帳號 —— 主機上同一個 UID 是誰，ps 就印誰） */
const CTR_MAIN = {
  nginx: { comm: 'nginx', args: 'nginx: master process nginx -g daemon off;', uid: 0, vsz: 11404, rss: 7424, wc: 'sigsuspend', kids: (n) => Array.from({ length: n }, () => ['nginx', 'nginx: worker process', 101, 11872, 2944, 'ep_poll']) },
  httpd: { comm: 'httpd', args: 'httpd -DFOREGROUND', uid: 0, vsz: 5864, rss: 4480, wc: 'do_select', kids: () => [0, 1, 2].map(() => ['httpd', 'httpd -DFOREGROUND', 33, 1997704, 3712, 'ep_poll', 27]) },
  'grafana/grafana': { comm: 'grafana', args: 'grafana server --homepath=/usr/share/grafana --config=/etc/grafana/grafana.ini --packaging=docker cfg:default.log.mode=console cfg:default.paths.data=/var/lib/grafana cfg:default.paths.logs=/var/log/grafana cfg:default.paths.plugins=/var/lib/grafana/plugins cfg:default.paths.provisioning=/etc/grafana/provisioning', uid: 472, vsz: 1495612, rss: 151296, nlwp: 16, wc: 'futex_wait_queue', r: 2e-4 },
  mysql: { comm: 'mysqld', args: 'mysqld', uid: 999, vsz: 2463288, rss: 412928, nlwp: 37, wc: 'do_sys_poll', r: 9e-4 },
  postgres: { comm: 'postgres', args: 'postgres', uid: 999, vsz: 219788, rss: 29312, wc: 'ep_poll', kids: () => PG_KIDS.map((k) => ['postgres', `postgres: ${k} `, 999, 219920, 6400, 'ep_poll', 1, true]) },
  redis: { comm: 'redis-server', args: 'redis-server *:6379', uid: 999, vsz: 53072, rss: 11264, nlwp: 6, wc: 'ep_poll', r: 5e-5 },
  'portainer/portainer-ce': { comm: 'portainer', args: '/portainer', uid: 0, vsz: 1302556, rss: 40960, nlwp: 9, wc: 'futex_wait_queue', r: 3e-5 },
};
/** 容器的完整 ID（docker ps 印的是前 12 個字） */
export const ctrFullId = (c) => (String(c.id) + [1, 2, 3, 4, 5, 6, 7].map((k) => (hash(`${c.id}#${k}`) >>> 0).toString(16).padStart(8, '0')).join('')).slice(0, 64);
/**
 * 一個容器啟動時多出來的程式：每個發佈的埠一個 docker-proxy（dockerd 的子程式）、containerd-shim-runc-v2（自己一個 session）、容器裡的程式。
 * pid0 是第一個 pid（TID 也佔號碼），t 是開機後第幾秒啟動的。回傳程式的陣列（.next 是下一個可以用的 pid）
 */
export function ctrProcs(dev, c, pid0, t, dockerd, uidTab = {}) {
  const out = [];
  let pid = pid0;
  const name = (u) => Object.keys(uidTab).find((k) => uidTab[k] === u) || String(u);
  const add = (p, nlwp = 1) => { out.push({ tty: null, unit: 'docker.service', t, ...p, pid }); pid += nlwp + (hash(`${c.id}|${pid}`) % 3); return out[out.length - 1]; };
  for (const p of c.publish || []) {
    add({ ppid: dockerd, sid: null, pgid: null, user: 'root', uid: 0, comm: 'docker-proxy', cmd: `/usr/bin/docker-proxy -proto ${p.proto} -host-ip ${p.hostIp || '0.0.0.0'} -host-port ${p.host} -container-ip ${c.ip} -container-port ${p.ctr}`, key: `docker-proxy:${p.proto}:${p.host}` }, 7);
  }
  const fid = ctrFullId(c), unit = `docker-${fid}.scope`;
  const shim = add({ ppid: 1, sid: 'self', pgid: 'self', user: 'root', uid: 0, comm: 'containerd-shim', cmd: `/usr/bin/containerd-shim-runc-v2 -namespace moby -id ${fid} -address /run/containerd/containerd.sock`, key: 'shim:' + c.id, unit: 'containerd.service' }, 10);
  const m = CTR_MAIN[String(c.image || '').replace(/:[\w.-]+$/, '')] || { comm: 'sh', args: '/bin/sh', uid: 0, vsz: 2580, rss: 1536, wc: 'do_wait' };
  const main = add({ ppid: shim.pid, sid: 'self', pgid: 'self', user: name(m.uid), uid: m.uid, comm: m.comm.slice(0, 15), cmd: m.args, key: 'ctr:' + c.id, unit, ctr: c.id, info: { vsz: m.vsz, rss: m.rss, nlwp: m.nlwp || 1, wc: m.wc, c0: 0.05, r: m.r || 2e-6, f: 4 } }, m.nlwp || 1);
  for (const [comm, args, u, vsz, rss, wc, nl, own] of m.kids ? m.kids(cpusOf(dev)) : []) {
    add({ ppid: main.pid, sid: own ? 'self' : main.pid, pgid: own ? 'self' : main.pid, user: name(u), uid: u, comm, cmd: args, key: 'ctr:' + c.id + ':k', unit, ctr: c.id, info: { vsz, rss, nlwp: nl || 1, wc, c0: 0.01, r: 1e-6, f: 5 } }, nl || 1);
  }
  for (const p of out) { if (p.sid === 'self' || p.sid == null) p.sid = p.pid; if (p.pgid === 'self' || p.pgid == null) p.pgid = p.pid; }
  // docker-proxy 是 dockerd 的子程式：跟著 dockerd 的 session
  for (const p of out) if (p.comm === 'docker-proxy') { p.sid = dockerd; p.pgid = dockerd; }
  out.next = pid;
  return out;
}

// ───────────── 之後才起來的程式的 pid ─────────────
// 核心照順序發 pid（kernel.pid_max 是 4194304，不會繞回來）。開機之後系統一直有程式在生滅（cron、systemd 的計時器、apt、motd…），
// 所以越晚起來的程式 pid 越大：大約每秒 0.025 到 0.04 個（每台主機不一樣）。終端機上每執行一個程式也用掉一個。
const UP0 = 273600; // 關卡開始時已經開機多久（engine/ops.js 的 UPTIME0）
/** 這一次開機的記號（engine/ops.js 記的開機時間；還沒記過是 null） */
export const bootOf = (state, devId) => (((state && state.dyn && state.dyn.clk) || {})[devId] || {}).boot ?? null;
/** 這台主機開機多久了（秒；engine/ops.js 的 uptimeOf） */
export function upOf(state, dev) {
  const c = (state && state.dyn && state.dyn.clk && state.dyn.clk[dev.id]) || {}, now = (state && state.clock) || 0;
  return Math.max(0, now - (c.boot ?? now - UP0));
}
// 開機的程式表算一次就記住（同一台主機、同樣的服務與容器，結果都一樣）
const LAST = new Map();
const bootLast = (dev) => {
  const k = `${dev.id}|${dev.model}|${JSON.stringify(dev.services || [])}|${(dev.web || {}).server || ''}|${!(dev.clock && dev.clock.sync === false)}|${dev.docker ? JSON.stringify((dev.docker.containers || []).map((c) => [c.id, c.state, c.pid != null, c.publish])) : '-'}`;
  if (!LAST.has(k)) { if (LAST.size > 500) LAST.clear(); LAST.set(k, hostProcs(dev, { user: 'u', sync: !(dev.clock && dev.clock.sync === false), docker: !!dev.docker }).last); }
  return LAST.get(k);
};
/** 開機之後第 up 秒的時候，核心發到哪一號了（背景的程式用掉的） */
export const pidRate = (dev) => 0.025 + (hash(String(dev.id) + '#rate') % 16) / 1000;
export function pidAt(dev, up, last = bootLast(dev)) { return last + Math.floor(Math.max(0, up - 12) * pidRate(dev)); }

/**
 * 終端機上登入的時間（tty1 的 login → bash）：關卡開始前幾分鐘（每台主機不一樣，3 到 25 分鐘）；關卡進行中重新開機過的話，是開機之後半分鐘。
 * 回傳開機之後第幾秒，與那時候發的 pid：systemd --user（user@1000.service）、(sd-pam)、bash
 */
export function loginOf(state, dev) {
  const up = upOf(state, dev);
  return loginAt(dev, ((state && state.clock) || 0) - up);
}
/** 開機時間是 b（模擬時鐘的秒；關卡開始時是 0）的那一次開機，tty1 是開機之後第幾秒登入的（engine/journal.js 列以前的開機也要用） */
export function loginAt(dev, b) {
  const at = Math.max(26 + (hash(dev.id + '#lg') % 20), -b - 180 - (hash(dev.id + '#login') % 1320));
  const base = pidAt(dev, at);
  return { t: at, usystemd: base + 2, sdpam: base + 3, bash: base + 7 };
}

/**
 * 之後才起來的程式要一個新的 pid（ssh.socket 叫起來的 sshd、每一條 SSH 連線的程式、終端機上執行的指令…）：
 * 比之前發過的都大，也不會比背景的程式用到的小。n 是連著要幾個（fork 出來的子程式）。記在 state.dyn.npid（重新開機從頭算）
 */
export function allocPid(state, devId, n = 1) {
  const dev = state && state.devices && state.devices[devId];
  if (!dev || !state.dyn) return 0;
  const c = bootOf(state, devId), k = ((state.dyn.npid ||= {})[devId] ||= { b: c, n: 0 });
  if (k.b !== c) { k.b = c; k.n = 0; }
  const floor = Math.max(pidAt(dev, upOf(state, dev)), loginOf(state, dev).bash + 3);
  const p = Math.max(k.n + 1, floor);
  k.n = p + n - 1;
  return p;
}
/** 最後發出去的 pid（/proc/loadavg 的最後一欄） */
export function lastPid(state, dev) {
  const k = ((state && state.dyn && state.dyn.npid) || {})[dev.id];
  return Math.max(k ? k.n : 0, pidAt(dev, upOf(state, dev)), loginOf(state, dev).bash + 2);
}

/**
 * 帳號的 UID：安裝時建立的第一個帳號（終端機登入的那個）是 1000，之後 adduser 建立的照順序 1001、1002…
 * （關卡給這台的 FTP / SSH 帳號 dev.ftpUsers，就是之後建立的）
 */
export function acctUid(dev, me, name) {
  if (!name || name === me) return 1000;
  if (name === 'root') return 0;
  const others = ((dev && dev.ftpUsers) || []).map((u) => u.user).filter((u) => u && u !== me);
  const i = others.indexOf(name);
  return 1001 + (i < 0 ? others.length : i);
}
