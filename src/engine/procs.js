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

/**
 * 系統帳號（套件用 systemd-sysusers 或 adduser --system 建立的）：[名稱, UID]。
 * sysusers 建的從 999 往下，adduser --system 的從 100 往上（24.04 Server 裝好之後的 /etc/passwd）
 */
export const OS_USERS = [['systemd-network', 998], ['systemd-timesync', 996], ['dhcpcd', 100], ['messagebus', 101], ['systemd-resolve', 991], ['pollinate', 102],
  ['polkitd', 989], ['syslog', 103], ['uuidd', 104], ['tcpdump', 105], ['tss', 106], ['landscape', 107], ['fwupd-refresh', 990], ['usbmux', 108], ['sshd', 109]];
const OS_UID = Object.fromEntries(OS_USERS);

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
  iperf3: { comm: 'iperf3', cmd: 'iperf3 -s', login: true },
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
  if (proto === 'udp') return { 53: 'named', 67: null, 69: 'intftpd', 123: 'chronyd', 137: 'nmbd', 161: 'snmpd', 162: 'snmptrapd', 514: 'rsyslogd', 1812: 'freeradius', 1813: 'freeradius', 2055: 'nfcapd', 5060: 'asterisk', 12346: 'vdaemon', 16384: 'asterisk', 47808: 'python3' }[port] ?? 'python3';
  return { 21: 'vsftpd', 22: 'sshd', 23: 'telnetd', 25: 'master', 53: 'named', 80: web, 389: 'slapd', 443: web, 445: 'smbd', 139: 'smbd', 465: 'master', 502: 'python3', 514: 'oftpd', 554: 'mediamtx', 587: 'master', 631: 'cupsd',
    636: 'slapd', 873: 'rsync', 2049: 'nfsd', 3306: 'mysqld', 3389: 'xrdp', 5001: 'nginx', 5060: 'asterisk', 5201: 'iperf3', 5432: 'postgres', 8080: 'java', 8443: web, 8883: 'mosquitto', 9100: 'p910nd', 57500: 'telegraf' }[port] ?? 'python3';
}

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
  return out;
}

/** 這台主機的帳號：UID 與名稱（系統帳號、套件建立的、登入的那一個 1000） */
export function uidTable(dev, login) {
  const t = { root: 0, daemon: 1, bin: 2, sys: 3, lp: 7, mail: 8, 'www-data': 33, nobody: 65534, ...OS_UID };
  let next = 110;
  for (const k of daemonsOf(dev)) { const p = DAEMONS[k] && DAEMONS[k].pkg; if (p && t[p] == null) t[p] = next++; }
  if (login) t[login] = 1000;
  return t;
}

/**
 * 這台主機上的程式：[{ pid, ppid, user, uid, comm, cmd, unit, key }]，照 pid 排。
 * o = { user（登入的帳號）, sync（systemd-timesyncd 有沒有在跑）, sshd（ssh.socket 已經把 sshd 叫起來了）, docker }
 * 回傳 { list, by（key → 程式；同一個 key 的第一個）, uid（帳號 → UID）, kthreads（核心執行緒到哪一號） }
 */
export function hostProcs(dev, o = {}) {
  const seed = hash(String(dev.id)), gap = (k, lo, hi) => lo + (hash(`${dev.id}|${k}`) % (hi - lo + 1));
  const uid = uidTable(dev, o.user);
  const list = [], by = {};
  let pid = 1;
  const push = (key, user, comm, cmd, unit, ppid = 1) => {
    const p = { pid, ppid, user, uid: uid[user] ?? 0, comm: comm.slice(0, 15), cmd, unit, key };
    list.push(p);
    if (!by[key]) by[key] = p;
    return p;
  };
  push('systemd', 'root', 'systemd', '/sbin/init', 'init.scope', 0);
  // 核心的執行緒（kthreadd 是 2 號，其他的都是它的子程式）
  const kthreads = 140 + (seed % 60) + cpusOf(dev) * 6;
  pid = kthreads + gap('j', 150, 210);
  const nxt = (k, lo = 3, hi = 40) => { pid += gap(k, lo, hi); };
  push('journald', 'root', 'systemd-journald', '/usr/lib/systemd/systemd-journald', 'systemd-journald.service');
  nxt('mp', 30, 70); push('multipathd', 'root', 'multipathd', '/sbin/multipathd -d -s', 'multipathd.service');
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
  if (o.docker) {
    nxt('ct', 10, 40); push('containerd', 'root', 'containerd', '/usr/bin/containerd', 'containerd.service');
  }
  nxt('uu', 30, 90); push('uu', 'root', 'unattended-upgrade-shutdown', '/usr/bin/python3 /usr/share/unattended-upgrades/unattended-upgrade-shutdown --wait-for-signal', 'unattended-upgrades.service');
  // 關卡給的服務（rsyslog 已經在上面）
  for (const k of daemonsOf(dev)) {
    const d = DAEMONS[k];
    if (!d || d.kernel || k === 'sshd' || k === 'rsyslogd' || d.login) continue;
    nxt('d' + k, 8, 40);
    const master = push(k, d.user || 'root', d.comm, d.cmd, d.unit);
    // nginx 的 worker（worker_processes auto：每顆 CPU 一個）、Apache 的 prefork / event 子程式、Postfix 的 qmgr、pickup
    const nw = d.worker ? d.workers || Math.min(cpusOf(dev), 4) : 0;
    for (let w = 0; w < nw; w++) { pid += 1; push(k + ':w', d.worker, d.comm, d.wcmd, d.unit, master.pid); }
    for (const [kc, u, cmd] of d.kids || []) { pid += gap(kc, 1, 3); push(k + ':' + kc, u, kc === 'qmgr' || kc === 'pickup' ? kc : d.comm, cmd, d.unit, master.pid); }
  }
  if (o.docker) {
    nxt('dk', 20, 60);
    const dk = push('dockerd', 'root', 'dockerd', '/usr/bin/dockerd -H fd:// --containerd=/run/containerd/containerd.sock', 'docker.service');
    // 每個發佈的埠一個 docker-proxy（dockerd 的子程式）
    for (const c of (dev.docker && dev.docker.containers) || []) {
      if (c.state !== 'running') continue;
      for (const p of c.publish || []) {
        pid += 1 + (hash(`${c.id}:${p.host}`) % 9);
        push(`docker-proxy:${p.proto}:${p.host}`, 'root', 'docker-proxy', `/usr/bin/docker-proxy -proto ${p.proto} -host-ip ${p.hostIp || '0.0.0.0'} -host-port ${p.host} -container-ip ${c.ip} -container-port ${p.ctr}`, 'docker.service', dk.pid);
      }
    }
  }
  // tty1：開機時是 agetty，登入之後 agetty 換成 login（同一個 pid），後面是登入的人的 systemd --user 與 bash
  nxt('gt', 10, 40);
  if (o.user) {
    push('login', 'root', 'login', '/bin/login -p --', 'getty@tty1.service');
    nxt('us', 30, 90); push('usystemd', o.user, 'systemd', '/usr/lib/systemd/systemd --user', 'user@1000.service');
    pid += 1; push('sdpam', o.user, '(sd-pam)', '(sd-pam)', 'user@1000.service', pid - 1);
    nxt('bs', 4, 12); push('bash', o.user, 'bash', '-bash', 'session-1.scope', by.login.pid);
  } else push('agetty', 'root', 'agetty', '/sbin/agetty -o -p -- \\u --noclear - linux', 'getty@tty1.service');
  // 登入之後才起來的：ssh.socket 收到第一條連線才啟動的 sshd、登入的人自己跑的服務（iperf3 -s）
  if (o.sshd) { nxt('sd', 200, 400); push('sshd', 'root', 'sshd', 'sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups', 'ssh.service'); }
  for (const k of daemonsOf(dev)) {
    const d = DAEMONS[k];
    if (!d || !d.login) continue;
    nxt('l' + k, 60, 160);
    push(k, o.user || 'root', d.comm, d.cmd, null);
  }
  return { list, by, uid, kthreads, last: pid };
}

/**
 * 終端機上執行的程式拿到的 pid（ss 自己的 sock_diag socket 印 tcpdiag:ss/PID）：登入的 bash 之後一直往上加。
 * store 是放在畫面那一層的物件（重新整理頁面就像重新開機，從頭開始）
 */
export function cmdPid(store, dev, user) {
  const k = String(dev.id);
  if (store[k] == null) store[k] = hostProcs(dev, { user }).last + 40 + (hash(k + '#pid') % 200);
  store[k] += 1 + (hash(`${k}@${store[k]}`) % 3);
  return store[k];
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
