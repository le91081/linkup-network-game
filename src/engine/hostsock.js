// 主機（Ubuntu 24.04 Server）上的 socket：ss 看到的就是這一份（ui/term-ss.js）。
//   系統本來就有的：systemd-resolved 的 127.0.0.53%lo:53 與 127.0.0.54:53、NetworkManager 的 DHCP（連到 DHCP 伺服器的 UDP，ESTAB）
//   與 IPv6 鄰居探索（raw ICMPv6）、ssh.socket（systemd 先聽著，第一條連線進來才把 sshd 叫起來）、unix 與 netlink socket；
//   關卡給的服務：照 engine/procs.js 對應到的程式（nginx、named、smbd…），位址、backlog、fd 照那個程式真的怎麼開；
//   連線：engine/socks.js 記的 ESTAB 與 TIME-WAIT、正在被 SYN flood 打的埠的半開連線（SYN-RECV）。
import { fmtIp, sameNet, bcastOf, isPrivate } from './ip.js';
import { fmtIp6 } from './ip6.js';
import { addrs6 } from './sim6.js';
import { hash } from './sim/core.js';
import { sysctlOf, synFloodOn } from './dos.js';
import { DAEMONS, cpusOf, daemonsOf } from './procs.js';
import { procTable } from './proctab.js';
import { hostConns } from './socks.js';
import { daemonOf } from './procs.js';
import { reservedFds, journalStdio } from './fdprof.js';
import { rpcSocks } from './oncrpc.js';

const A4 = (n) => ({ a: { v: 4, n: n >>> 0 }, text: fmtIp(n >>> 0) });
const A6 = (n) => ({ a: { v: 6, n }, text: fmtIp6(n) });
const ANY4 = A4(0), ANY6 = A6(0n), LO4 = A4(0x7f000001), LO6 = A6(1n);
const MEM_TCP_L = { rb: 131072, tb: 16384 }, MEM_TCP = { rb: 131072, tb: 87040 }, MEM_UDP = { rb: 212992, tb: 212992 };

/**
 * 這台主機的 socket。o = { user（登入的帳號）, cmd（正在跑的指令：engine/proctab.js）}。
 * 回傳 { socks（ss 的每一筆）, sum（ss -s 的計數）, procs（engine/proctab.js 的程式表）}
 */
export function hostSockets(state, dev, o = {}) {
  const procs = procTable(state, dev, { user: o.user, cmd: o.cmd });
  const sshd = !!procs.by.sshd;
  const P = procs.by, U = procs.uid, seed = hash(String(dev.id));
  const socks = [];
  // inode 與 socket cookie：照開的先後（開機時開的小，之後的連線大）
  let ino = 600 + (seed % 400), cookie = 0, boot = true;
  const own = (p, fd) => ({ comm: p.comm, pid: p.pid, fd, uid: p.uid });
  const add = (s) => {
    const h = hash(`${dev.id}#${socks.length}`);
    ino += boot ? 3 + (h % 90) : 1 + (h % 23);
    cookie += 1;
    const e = { rq: 0, wq: 0, ino, sk: cookie, shut: 0, ...s };
    socks.push(e);
    return e;
  };
  // 核心的雜湊表裡的順序（ss 不排序：照核心傾印出來的順序）
  const hkey = (...k) => hash(`${seed}|${k.join('|')}`) % 1000003;
  const inet = (db, st, local, lport, remote, rport, x = {}) => {
    const v6 = local.a.v === 6;
    const ord = db === 'tcp' ? (st === 'LISTEN' ? 0 : 2e6) + hkey(local.text, lport, remote.text, rport) : db === 'udp' ? ((lport + (seed & 255)) & 255) * 10000 - socks.length : hkey('raw', socks.length);
    return add({ db, fam: v6 ? 'inet6' : 'inet', st, local: { ...local, port: lport, ...(x.ifname ? { ifname: x.ifname } : {}) }, remote: { ...remote, port: rport }, ord,
      mem: x.mem || (db === 'tcp' ? (st === 'LISTEN' ? MEM_TCP_L : MEM_TCP) : MEM_UDP),
      // 在聽的 TCP socket 的 tcp_info：壅塞控制與初始的 cwnd（ss -i 印 cubic cwnd:10）
      ...(db === 'tcp' && st === 'LISTEN' ? { info: { cong: 'cubic', cwnd: 10 } } : {}), ...x });
  };
  // 一個程式在聽：fam 是 'both'（0.0.0.0 與 [::] 兩個 socket，IPv6 的設了 v6only）、'dual'（一個 [::]、沒有 v6only：ss 印成 *）、'v4'、'lo'（127.0.0.1 與 [::1]）
  const listen = (db, fam, port, backlog, users, x = {}) => {
    const st = db === 'tcp' ? 'LISTEN' : 'UNCONN', wq = db === 'tcp' ? backlog : 0;
    const u = (k) => users.flatMap((f) => (typeof f === 'function' ? [f(k)].flat() : [f]));
    const out = [];
    const peer6 = (v6only) => ({ ...ANY6, v6peer: v6only });
    if (fam === 'both' || fam === 'v4') out.push(inet(db, st, ANY4, port, ANY4, 0, { wq, users: u(0), ...x }));
    if (fam === 'both' || fam === 'v6') out.push(inet(db, st, ANY6, port, peer6(true), 0, { wq, users: u(1), v6only: true, ...x }));
    if (fam === 'dual') out.push(inet(db, st, ANY6, port, peer6(false), 0, { wq, users: u(0), v6only: false, ...x }));
    if (fam === 'lo') { out.push(inet(db, st, LO4, port, ANY4, 0, { wq, users: u(0), ...x })); out.push(inet(db, st, LO6, port, peer6(true), 0, { wq, users: u(1), v6only: true, ...x })); }
    return out;
  };
  const cg = (unit) => (unit ? `/system.slice/${unit}` : `/user.slice/user-1000.slice/session-1.scope`);
  const ifs = dev.ifaces.filter((i) => i.rt && i.rt.ip != null);
  const v6s = dev.ifaces.flatMap((i) => (i.rt && i.rt.v6 && i.rt.v6.ll != null ? [{ ip: i.rt.v6.ll, ll: true, ifname: i.id }, ...addrs6(i.rt.v6).map((a) => ({ ip: a.ip, ifname: i.id }))] : []));
  const somax = +sysctlOf(dev, 'net.core.somaxconn') || 4096, bl = (n) => Math.min(n, somax);

  // ── 開機時就有的：netlink 與 unix（inode 小），之後才是網路的 socket ──
  netlinkSocks(add, procs, dev, seed);
  unixSocks(add, procs, dev, sshd, seed);
  ino = Math.max(ino, 17000 + (seed % 9000));
  boot = false;

  // ── systemd-resolved：stub（127.0.0.53，綁在 lo 上）與 proxy（127.0.0.54）；fd 14–17 ──
  const rs = P.resolved, rsx = { uid: rs.uid, cg: cg('systemd-resolved.service') };
  inet('udp', 'UNCONN', A4(0x7f000035), 53, ANY4, 0, { ifname: 'lo', users: [own(rs, 14)], ...rsx });
  inet('tcp', 'LISTEN', A4(0x7f000035), 53, ANY4, 0, { ifname: 'lo', wq: bl(4096), users: [own(rs, 15)], ...rsx });
  inet('udp', 'UNCONN', A4(0x7f000036), 53, ANY4, 0, { users: [own(rs, 16)], ...rsx });
  inet('tcp', 'LISTEN', A4(0x7f000036), 53, ANY4, 0, { wq: bl(4096), users: [own(rs, 17)], ...rsx });

  // ── NetworkManager：DHCP（n-dhcp4 拿到租約之後的 UDP：綁在網卡上、connect 到 DHCP 伺服器的 67 埠）與 IPv6 的鄰居探索（libndp 的 raw ICMPv6） ──
  const nm = P.nm;
  let nmFd = 22 + (seed % 3);
  for (const i of dev.ifaces) {
    if (!(i.rt && i.rt.link)) continue;
    inet('raw', 'UNCONN', ANY6, 58, ANY6, 0, { netid: 'icmp6', users: [own(nm, nmFd++)], v6only: false, cg: cg('NetworkManager.service') });
  }
  for (const i of ifs) {
    if (i.rt.src !== 'dhcp') continue;
    const sd = state.devices[i.rt.server];
    const near = sd && (sd.ifaces.find((x) => x.rt && x.rt.ip != null && x.rt.bits && sameNet(x.rt.ip, i.rt.ip, x.rt.bits)) || sd.ifaces.find((x) => x.rt && x.rt.ip != null));
    inet('udp', near ? 'ESTAB' : 'UNCONN', A4(i.rt.ip), 68, near ? A4(near.rt.ip) : ANY4, near ? 67 : 0, { ifname: i.id, users: [own(nm, nmFd + 2)], cg: cg('NetworkManager.service') });
  }

  // ── ssh.socket（openssh 1:9.6p1-3ubuntu13.13 之後：0.0.0.0:22 與 [::]:22，BindIPv6Only=ipv6-only）：systemd 拿著，sshd 起來之後也拿著（fd 3、4） ──
  const svcs = dev.services || [], has = (proto, port) => svcs.some((s) => s.proto === proto && +s.port === port);
  if (has('tcp', 22)) {
    const sysFd = 66 + (seed % 40);
    listen('tcp', 'both', 22, bl(4096), [(k) => own(P.systemd, sysFd + k), ...(sshd ? [(k) => own(P.sshd, 3 + k)] : [])], { cg: '/system.slice/ssh.socket' });
  }

  // ── 關卡給的服務 ──
  for (const k of daemonsOf(dev)) {
    const d = DAEMONS[k] || {}, p = P[k], x = { cg: cg(d.unit), uid: d.sockUser ? U[d.sockUser] : 0 };
    const all = p ? [p, ...procs.list.filter((q) => q.key === k + ':w')] : [];
    const mine = (fd) => all.map((q) => own(q, fd));
    const tcpPorts = svcs.filter((s) => s.proto === 'tcp' && daemonKey(dev, s) === k).map((s) => +s.port).sort((a, b) => a - b);
    const udpPorts = svcs.filter((s) => s.proto === 'udp' && daemonKey(dev, s) === k).map((s) => +s.port).sort((a, b) => a - b);
    switch (k) {
      case 'sshd': break; // 上面的 ssh.socket
      case 'nginx': { let fd = 5; for (const port of tcpPorts) { const f = fd; listen('tcp', 'both', port, bl(511), [(j) => mine(f + j)], x); fd += 2; } break; }
      case 'apache2': { let fd = 3; for (const port of tcpPorts) listen('tcp', 'dual', port, bl(511), mine(fd++), x); break; }
      case 'vsftpd': listen('tcp', 'dual', 21, bl(32), [own(p, 3)], x); break;
      case 'telnetd': listen('tcp', 'dual', 23, bl(10), [own(p, 3)], x); break;
      case 'master': { let fd = 12; for (const port of tcpPorts) { const f = fd; listen('tcp', 'both', port, bl(100), [(j) => own(p, f + j)], x); fd += 2; } break; }
      case 'named': named(p, x); break;
      case 'intftpd': listen('udp', 'both', 69, 0, [(j) => own(p, 4 + j)], x); break;
      case 'chronyd':
        listen('udp', 'lo', 323, 0, [(j) => own(p, 4 + j)], x);
        listen('udp', 'both', 123, 0, [(j) => own(p, 7 + j)], x);
        break;
      case 'snmpd': listen('udp', 'both', 161, 0, [(j) => own(p, 6 + j)], x); break;
      case 'snmptrapd': listen('udp', 'both', 162, 0, [(j) => own(p, 6 + j)], x); break;
      case 'slapd': { let fd = 7; for (const port of tcpPorts) { const f = fd; listen('tcp', 'both', port, bl(2048), [(j) => own(p, f + 1 - j)], x); fd += 3; } break; }
      // smb ports = 445 139（關卡沒有開 139 的就只有 445：連得上的才列）
      case 'smbd': for (const [port, f4, f6] of [[445, 29, 27], [139, 30, 28]]) if (tcpPorts.includes(port) || (port === 445 && !tcpPorts.length)) listen('tcp', 'both', port, bl(50), [(j) => own(p, j ? f6 : f4)], x); break;
      case 'nmbd': {
        let fd = 12;
        listen('udp', 'v4', 137, 0, [own(p, fd++)], x);
        listen('udp', 'v4', 138, 0, [own(p, fd++)], x);
        for (const i of ifs) {
          for (const port of [137, 138]) inet('udp', 'UNCONN', A4(bcastOf(i.rt.ip, i.rt.bits)), port, ANY4, 0, { users: [own(p, fd++)], ...x });
          for (const port of [137, 138]) inet('udp', 'UNCONN', A4(i.rt.ip), port, ANY4, 0, { users: [own(p, fd++)], ...x });
        }
        break;
      }
      case 'rsyslogd': if (P.rsyslog) listen('udp', 'both', 514, 0, [(j) => own(P.rsyslog, 5 + j)], { cg: cg('rsyslog.service'), uid: 0 }); break;
      case 'rsync': listen('tcp', 'both', 873, bl(5), [(j) => own(p, 4 + j)], x); break;
      case 'rpcbind': {
        const sf = 40 + (seed % 20), pr = P.rpcbind;
        listen('tcp', 'both', 111, bl(4096), [(j) => own(P.systemd, sf + j * 2), (j) => own(pr, 4 + j * 2)], { cg: '/system.slice/rpcbind.socket' });
        listen('udp', 'both', 111, 0, [(j) => own(P.systemd, sf + 1 + j * 2), (j) => own(pr, 5 + j * 2)], { cg: '/system.slice/rpcbind.socket' });
        break;
      }
      case 'nfsd': {
        // 核心裡的 nfsd：沒有程式（ss -p 沒有 users），kernel_listen(sock, 64)
        listen('tcp', 'both', 2049, bl(64), [], { cg: null });
        // rpc.mountd、rpc.statd、lockd 每個 netconfig（udp、tcp、udp6、tcp6）各綁一個隨機的埠（見 engine/oncrpc.js）；IPv6 的都設了 v6only（libtirpc 的 __rpc_nconf2fd）
        const rs = rpcSocks(dev), fam = (n) => (n.endsWith('6') ? 'v6' : 'v4'), db = (n) => n.slice(0, 3);
        if (rs && P.mountd) rs.mountd.forEach((m, k) => listen(db(m.netid), fam(m.netid), m.port, bl(64), [own(P.mountd, 5 + k)], { cg: cg('nfs-mountd.service') }));
        if (rs && P.statd) {
          // 送 SM_NOTIFY 用的保留埠：還是 root 的時候開的
          listen('udp', 'v4', rs.notify, 0, [own(P.statd, 7)], { cg: cg('rpc-statd.service'), uid: 0 });
          rs.statd.forEach((m, k) => listen(db(m.netid), fam(m.netid), m.port, bl(64), [own(P.statd, 8 + k)], { cg: cg('rpc-statd.service'), uid: U.statd }));
        }
        if (rs) for (const m of rs.lockd) listen(db(m.netid), fam(m.netid), m.port, bl(64), [], { cg: null });
        break;
      }
      case 'mysqld':
        listen('tcp', 'dual', 3306, bl(151), [own(p, 26)], x);
        inet('tcp', 'LISTEN', LO4, 33060, ANY4, 0, { wq: bl(70), users: [own(p, 21)], ...x });
        break;
      case 'postgres': listen('tcp', 'both', 5432, bl(200), [(j) => own(p, 6 + j)], x); break;
      case 'xrdp':
        listen('tcp', 'dual', 3389, bl(2), [own(p, 11)], x);
        if (P['xrdp:xrdp-sesman']) inet('tcp', 'LISTEN', LO4, 3350, ANY4, 0, { wq: bl(2), users: [own(P['xrdp:xrdp-sesman'], 7)], cg: x.cg });
        break;
      case 'cupsd': listen('tcp', 'both', 631, bl(4096), [(j) => own(p, j ? 6 : 7)], x); break;
      case 'p910nd': listen('tcp', 'dual', 9100, bl(5), [own(p, 3)], x); break;
      case 'iperf3': if (p) listen('tcp', 'dual', 5201, bl(4096), [own(p, 3)], { cg: cg(null), uid: p.uid }); break;
      case 'java':
        for (const port of tcpPorts) listen('tcp', 'dual', port, bl(100), [own(p, 44)], x);
        // Tomcat 的關機埠：只聽 127.0.0.1（Java 的 socket 都是 IPv6 的，所以是 [::ffff:127.0.0.1]）
        inet('tcp', 'LISTEN', A6(0xffff7f000001n), 8005, { ...ANY6, v6peer: false }, 0, { wq: 1, users: [own(p, 56)], v6only: false, ...x });
        break;
      case 'asterisk':
        for (const port of udpPorts) if (port === 5060) listen('udp', 'v4', port, 0, [own(p, 28)], x);
        for (const port of tcpPorts) listen('tcp', 'v4', port, bl(4096), [own(p, 31)], x);
        break;
      case 'mosquitto': listen('tcp', 'both', 8883, bl(100), [(j) => own(p, 5 + j)], x); break;
      case 'mediamtx':
        for (const port of tcpPorts) listen('tcp', 'dual', port, bl(4096), [own(p, 7)], x);
        listen('udp', 'dual', 8000, 0, [own(p, 8)], x);
        listen('udp', 'dual', 8001, 0, [own(p, 9)], x);
        break;
      case 'telegraf': for (const port of tcpPorts) listen('tcp', 'dual', port, bl(4096), [own(p, 9)], x); break;
      case 'nfcapd': listen('udp', 'v4', 2055, 0, [own(p, 3)], x); break;
      case 'vdaemon': for (const port of udpPorts) listen('udp', 'v4', port, 0, [own(p, 12)], x); break;
      case 'oftpd': for (const port of tcpPorts) listen('tcp', 'dual', port, bl(128), [own(p, 6)], x); break;
      case 'freeradius': for (const port of udpPorts) listen('udp', 'both', port, 0, [(j) => own(p, (port === 1812 ? 7 : 9) + j)], x); break;
      default: {
        if (!p) break;
        let fd = 3;
        for (const port of tcpPorts) listen('tcp', 'dual', port, bl(5), [own(p, fd++)], x);
        for (const port of udpPorts) listen('udp', 'dual', port, 0, [own(p, fd++)], x);
      }
    }
  }
  function named(p, x) {
    // BIND 9.18：每個位址（lo、每張網卡的 IPv4 與 IPv6）每顆 CPU 一組（SO_REUSEPORT），UDP 與 TCP 都是；rndc 的 953 只聽 lo
    const n = cpusOf(dev);
    let fd = 22;
    const addrs = [LO4, ...ifs.map((i) => A4(i.rt.ip)), LO6, ...v6s.map((v) => ({ ...A6(v.ip), ifname: v.ll ? v.ifname : null }))];
    for (const a of addrs) {
      for (let c = 0; c < n; c++) {
        const ext = { users: [own(p, fd++)], ...x, ...(a.ifname ? { ifname: a.ifname } : {}), ...(a.a.v === 6 ? { v6only: true } : {}) };
        const peer = a.a.v === 6 ? { ...ANY6, v6peer: true } : ANY4;
        inet('udp', 'UNCONN', a, 53, peer, 0, ext);
        inet('tcp', 'LISTEN', a, 53, peer, 0, { ...ext, wq: bl(10), users: [own(p, fd++)] });
      }
    }
    for (const a of [LO4, LO6]) for (let c = 0; c < n; c++) inet('tcp', 'LISTEN', a, 953, a.a.v === 6 ? { ...ANY6, v6peer: true } : ANY4, 0, { wq: bl(5), users: [own(p, fd++)], ...x, ...(a.a.v === 6 ? { v6only: true } : {}) });
  }

  // ── Docker：每個發佈的埠一個 docker-proxy（這個模擬只發佈 IPv4：docker ps 上是 0.0.0.0:埠） ──
  if (dev.docker) {
    for (const c of dev.docker.containers || []) {
      if (c.state !== 'running') continue;
      for (const pb of c.publish || []) {
        const dp = P[`docker-proxy:${pb.proto}:${pb.host}`];
        if (!dp) continue;
        const local = pb.hostIp && pb.hostIp !== '0.0.0.0' ? A4(ipNum(pb.hostIp)) : ANY4;
        inet(pb.proto === 'udp' ? 'udp' : 'tcp', pb.proto === 'udp' ? 'UNCONN' : 'LISTEN', local, pb.host, ANY4, 0, { wq: pb.proto === 'udp' ? 0 : bl(4096), users: [own(dp, 4)], cg: cg('docker.service') });
      }
    }
  }

  // ── 連線：保持著的（ESTAB）與剛結束的（TIME-WAIT） ──
  const now = state.clock || 0;
  const pidOf = (pid) => procs.list.find((q) => q.pid === pid);
  let late = Math.max(procs.list[procs.list.length - 1].pid + 300, 1500);
  for (const e of hostConns(state, dev.id)) {
    const v6 = !!e.v6, L = v6 ? A6(e.l.ip) : A4(e.l.ip), R = v6 ? A6(e.r.ip) : A4(e.r.ip), peer = { ...R };
    if (e.st === 'TIME-WAIT') {
      inet('tcp', 'TIME-WAIT', L, e.l.port, peer, e.r.port, { timer: { n: 'timewait', ms: e.left, re: 0 }, mini: true, mem: null, ino: 0 });
      continue;
    }
    // 舊的紀錄沒有記 pid（之前存下來的進度）：照連線的時間排一個
    const pid0 = e.pid || late + Math.floor((e.t0 || 0) * 2) % 4000 + (hash(String(e.cid)) % 50);
    if (!e.pid) late = Math.max(late, pid0 + 3);
    const users = [];
    const proc = (pid, fd) => { const q = pidOf(pid); return q ? own(q, fd) : null; };
    if (e.server) {
      const port = e.l.port, k = port === 22 ? 'sshd' : daemonKey(dev, { proto: 'tcp', port });
      // sshd：特權的那個（root，[priv]）與沒有權限的那個（登入之前是帳號 sshd 的 [net]，登入之後換成那個帳號的 user@notty）—— 見 engine/proctab.js
      if (port === 22) users.push(proc(e.apid || pid0 + 1, 4) || { comm: 'sshd', pid: e.apid || pid0 + 1, fd: 4, uid: U.sshd ?? 109 }, proc(pid0, 4) || { comm: 'sshd', pid: pid0, fd: 4, uid: 0 });
      else if (k === 'vsftpd' || port === 20 || (port > 1023 && has('tcp', 21))) users.push(proc(pid0 + 1, 0) || { comm: 'vsftpd', pid: pid0 + 1, fd: 0, uid: 65534 }, proc(pid0, 0) || { comm: 'vsftpd', pid: pid0, fd: 0, uid: 0 });
      else if (P[k]) users.push(own(procs.list.find((q) => q.key === k + ':w') || P[k], 9));
    } else {
      const comm = { 22: 'ssh', 21: 'ftp', 23: 'telnet' }[e.r.port] || (e.l.port === 20 || e.r.port === 20 ? 'ftp' : null);
      if (comm) users.push({ comm, pid: pid0, fd: 3, uid: 1000 });
    }
    const idle = Math.max(0, now - (e.t0 || 0)), keep = e.server ? e.l.port === 22 : e.r.port === 22;
    inet('tcp', 'ESTAB', L, e.l.port, peer, e.r.port, {
      users, v6only: false, cg: e.server ? (e.l.port === 22 ? '/system.slice/ssh.socket' : cg((DAEMONS[daemonKey(dev, { proto: 'tcp', port: e.l.port })] || {}).unit)) : cg(null),
      uid: e.server ? 0 : 1000, ...(keep ? { timer: { n: 'keepalive', ms: Math.max(1000, Math.round((7200 - idle) * 1000) - 4), re: 0 } } : {}),
      info: tcpInfo(e, idle, `${dev.id}|${e.cid}`),
    });
  }

  // ── SYN flood：被打的埠的半開連線佇列（request sock，ss 看得到 SYN-RECV；佇列滿了就是這麼多筆） ──
  const cookies = +sysctlOf(dev, 'net.ipv4.tcp_syncookies') > 0, maxSyn = +sysctlOf(dev, 'net.ipv4.tcp_max_syn_backlog') || 512;
  for (const f of synFloodOn(state, dev)) {
    const lst = socks.find((s) => s.db === 'tcp' && s.st === 'LISTEN' && s.local.port === +f.port && s.fam === 'inet') || socks.find((s) => s.db === 'tcp' && s.st === 'LISTEN' && s.local.port === +f.port);
    const qmax = lst ? (cookies ? lst.wq : Math.min(lst.wq, maxSyn - (maxSyn >> 2))) : 0;
    const me = ifs[0];
    if (!me || !qmax) continue;
    for (let n = 0; n < qmax; n++) {
      const src = spoofed(`${f.id}:${n}`), sport = 1024 + (hash(`${f.id}/${n}`) % 64511), re = hash(`${f.id}r${n}`) % 6;
      inet('tcp', 'SYN-RECV', A4(me.rt.ip), +f.port, A4(src), sport, { timer: { n: 'on', ms: 200 + (hash(`${f.id}t${n}`) % 15800), re }, mini: true, mem: null, req: true, ino: 0 });
    }
  }

  allocFds(socks, procs);

  // ss -s：/proc/net/sockstat 與 sockstat6 的數字
  const tcpFull = socks.filter((s) => s.db === 'tcp' && s.st !== 'TIME-WAIT' && s.st !== 'SYN-RECV');
  const sum = {
    socks: socks.filter((s) => s.st !== 'TIME-WAIT' && s.st !== 'SYN-RECV').length + 18 + (seed % 17),
    tcp4: tcpFull.filter((s) => s.fam === 'inet').length, tcp6: tcpFull.filter((s) => s.fam === 'inet6').length,
    tw: socks.filter((s) => s.st === 'TIME-WAIT').length, estab: tcpFull.filter((s) => s.st === 'ESTAB' || s.st === 'CLOSE-WAIT').length, orphans: 0,
    udp4: socks.filter((s) => s.db === 'udp' && s.fam === 'inet').length, udp6: socks.filter((s) => s.db === 'udp' && s.fam === 'inet6').length,
    raw4: socks.filter((s) => s.db === 'raw' && s.fam === 'inet').length, raw6: socks.filter((s) => s.db === 'raw' && s.fam === 'inet6').length,
  };
  sum.tcpTotal = sum.tcp4 + sum.tcp6;
  return { socks, sum, procs };
}

/**
 * unix 與 netlink 的 socket 的 fd：照開的先後（socks 的順序）發「最小的空號」（核心的 get_unused_fd），
 * 避開 engine/fdprof.js 寫好的檔案與已經固定的 socket（網路的 socket 號碼是固定的）
 */
function allocFds(socks, procs) {
  const byPid = new Map(procs.list.map((p) => [p.pid, p])), taken = new Map();
  const T = (pid) => { let t = taken.get(pid); if (!t) { t = new Set([0, 1, 2, ...reservedFds(byPid.get(pid))]); taken.set(pid, t); } return t; };
  for (const s of socks) for (const u of s.users || []) if (u.fd != null) T(u.pid).add(u.fd);
  for (const s of socks) for (const u of s.users || []) if (u.fd == null) { const t = T(u.pid); let n = 3; while (t.has(n)) n += 1; t.add(n); u.fd = n; }
}

const ipNum = (s) => String(s).split('.').reduce((a, x) => ((a << 8) | +x) >>> 0, 0);
/** 服務 → 程式的 key（engine/procs.js 的 daemonOf） */
const daemonKey = (dev, s) => daemonOf(dev, s.proto, +s.port);

/** 假造的來源位址（殭屍網路）：避開私有、保留、多點傳送的範圍 */
function spoofed(key) {
  for (let t = 0; ; t++) {
    const n = hash(`${key}~${t}`) >>> 0, a = n >>> 24;
    if (a === 0 || a === 10 || a === 127 || a >= 224 || isPrivate(n) || (a === 169 && ((n >>> 16) & 255) === 254) || (a === 100 && ((n >>> 16) & 192) === 64)) continue;
    return n;
  }
}

/** tcp_info（ss -i）：區網的 RTT、MSS 1448（帶時間戳記的選項）、閒置了多久 */
function tcpInfo(e, idle, key) {
  const h = hash(key), rtt = 0.2 + (h % 900) / 1000, rttvar = rtt / 2, mss = e.v6 ? 1428 : 1448, cwnd = 10;
  const segsOut = 12 + (h % 40), segsIn = 14 + ((h >>> 8) % 40), sent = 2400 + (h % 5000), got = 2900 + ((h >>> 4) % 6000), ms = Math.round(idle * 1000);
  const send = (cwnd * mss * 8) / (rtt / 1000);
  return {
    ts: true, sack: true, cong: 'cubic', wscale: [7, 7], rto: 200 + Math.round(rtt * 4), rtt: +rtt.toFixed(3), rttvar: +rttvar.toFixed(3), ato: 40, mss, pmtu: e.v6 ? 1500 : 1500,
    rcvmss: mss, advmss: mss, cwnd, bytes_sent: sent, bytes_acked: sent + 1, bytes_received: got, segs_out: segsOut, segs_in: segsIn, data_segs_out: Math.max(1, segsOut - 4), data_segs_in: Math.max(1, segsIn - 5),
    send, lastsnd: ms, lastrcv: ms, lastack: ms, pacing: send * 2, delivery: send / 3.7, delivered: Math.max(1, segsOut - 3), app_limited: true, busy: 10 + (h % 30),
    rcv_space: 14480, rcv_ssthresh: 64088, minrtt: +(rtt * 0.8).toFixed(3), snd_wnd: 64256,
  };
}

/**
 * unix socket（ss -x）：systemd 與各服務在聽的（Ubuntu 24.04 Server 裝好之後的）、datagram 的、已經連上的（D-Bus、journald 收的 stdout）。
 * 接受進來的那一端名稱跟著在聽的那一個（核心把位址複製過去）；對方一律印 *
 */
function unixSocks(add, procs, dev, sshd, seed) {
  const P = procs.by, list = [];
  const own = (p, fd) => (p ? [{ comm: p.comm, pid: p.pid, fd, uid: p.uid }] : []);
  // 號碼最後才發（allocFds）：這裡先留空
  const fd = () => null;
  const L = (db, name, users, wq = 4096) => list.push({ db, st: 'LISTEN', name, wq, users });
  const sys = (start) => own(P.systemd, fd(P.systemd, start));
  // systemd 自己的與 socket unit（systemd 先聽著，服務起來之後也拿著）
  L('u_str', '/run/systemd/private', sys(15));
  L('u_str', '/run/systemd/userdb/io.systemd.DynamicUser', sys(15));
  L('u_str', '/run/systemd/io.systemd.ManagedOOM', sys(15));
  L('u_str', '/run/systemd/io.systemd.sysext', sys(15));
  L('u_str', '/run/systemd/fsck.progress', sys(15));
  L('u_str', '/run/systemd/journal/stdout', [...sys(15), ...own(P.journald, 3)]);
  L('u_seq', '/run/udev/control', [...sys(15), ...own(P.udevd, 3)]);
  L('u_str', '/run/dbus/system_bus_socket', [...sys(15), ...own(P.dbus, 3)]);
  L('u_str', '/run/lvm/lvmpolld.socket', sys(15));
  L('u_str', '/run/snapd.socket', [...sys(15), ...own(P.snapd, 6)]);
  L('u_str', '/run/snapd-snap.socket', [...sys(15), ...own(P.snapd, 7)]);
  L('u_str', '/run/lxd-installer.socket', sys(15));
  L('u_str', '@ISCSIADM_ABSTRACT_NAMESPACE', sys(15));
  L('u_str', '/run/systemd/journal/io.systemd.journal', own(P.journald, 19));
  L('u_str', '@/org/kernel/linux/storage/multipathd', own(P.multipathd, 5));
  L('u_str', '/run/systemd/resolve/io.systemd.Resolve', own(P.resolved, 18));
  L('u_str', '/run/systemd/resolve/io.systemd.Resolve.Monitor', own(P.resolved, 19));
  if (dev.docker) {
    L('u_str', '/run/docker.sock', [...sys(15), ...own(P.dockerd, 3)]);
    L('u_str', '/run/containerd/containerd.sock.ttrpc', own(P.containerd, 8));
    L('u_str', '/run/containerd/containerd.sock', own(P.containerd, 9));
  }
  // 登入的人的 systemd --user（socket unit：D-Bus 的 session bus、gpg-agent…）
  const us = P.usystemd, usr = (n) => own(us, fd(us, n));
  if (us) {
    L('u_str', '/run/user/1000/systemd/private', usr(14));
    for (const n of ['bus', 'gnupg/S.dirmngr', 'gnupg/S.gpg-agent.browser', 'gnupg/S.gpg-agent.extra', 'gnupg/S.gpg-agent', 'gnupg/S.keyboxd', 'gnupg/S.gpg-agent.ssh', 'pk-debconf-socket', 'snapd-session-agent.socket']) L('u_str', '/run/user/1000/' + n, usr(14));
  }
  // 服務自己的 unix socket
  if (P.postgres) L('u_str', '/var/run/postgresql/.s.PGSQL.5432', own(P.postgres, 8), 200);
  if (P.mysqld) { L('u_str', '/var/run/mysqld/mysqlx.sock', own(P.mysqld, 22), 70); L('u_str', '/var/run/mysqld/mysqld.sock', own(P.mysqld, 27), 151); }
  if (P.cupsd) L('u_str', '/run/cups/cups.sock', [...sys(15), ...own(P.cupsd, 5)]);
  if (P.master) L('u_str', 'public/pickup', own(P.master, 18), 100);
  if (P.named) L('u_str', '/run/named/named.sock', own(P.named, 20), 10);
  if (P.smbd) L('u_str', '/var/run/samba/nmbd/unexpected', own(P.nmbd, 9), 5);
  // datagram：通知、日誌（別的程式連過來之後，在聽的這一端也是 ESTAB）
  const D = (name, users, st = 'ESTAB') => list.push({ db: 'u_dgr', st, name, wq: 0, users });
  D('/run/systemd/notify', sys(15));
  D('/run/systemd/journal/socket', [...sys(15), ...own(P.journald, 4)]);
  D('/run/systemd/journal/dev-log', [...sys(15), ...own(P.journald, 5)]);
  D('/run/systemd/journal/syslog', [...sys(15), ...own(P.rsyslog, 3)], 'UNCONN');
  D('/run/systemd/inaccessible/sock', [], 'UNCONN');
  if (us) D('/run/user/1000/systemd/notify', usr(14));
  // 已經連上的：每個服務的 stdout 接到 journald（/run/systemd/journal/stdout）、會用 D-Bus 的連到 dbus-daemon
  // stdout：systemd 啟動服務時開一條 stream socket 接到 journald，放在服務的 fd 1 與 2（StandardOutput=journal）；
  // 服務 fork 出來的子程式繼承同一條（同一個 socket，ss -p 列好幾個程式）。自己 daemon() 的（nginx…）早就換成 /dev/null 或紀錄檔了
  const pairs = [], jsock = new Map(), byPid = new Map(procs.list.map((p) => [p.pid, p]));
  const BUS = ['systemd', 'logind', 'nm', 'polkitd', 'udisksd', 'mm', 'resolved', 'timesyncd', 'uu', 'snapd', 'usystemd'];
  for (const p of procs.list) {
    if (!p.unit || p.pid === 1 || p.key === 'journald' || !journalStdio(p)) continue;
    const par = jsock.get(p.ppid), pp = byPid.get(p.ppid);
    const mine = [...own(p, 1), ...own(p, 2)];
    if (par && pp && pp.unit === p.unit) { par.cu.push(...mine); jsock.set(p.pid, par); continue; }
    const x = { server: '/run/systemd/journal/stdout', sp: P.journald, cp: p, cu: mine };
    pairs.push(x);
    jsock.set(p.pid, x);
  }
  for (const k of BUS) if (P[k]) pairs.push({ server: '/run/dbus/system_bus_socket', sp: P.dbus, cp: P[k] });
  if (P.sshd) pairs.push({ server: '/run/dbus/system_bus_socket', sp: P.dbus, cp: P.sshd });
  const out = [...list.map((s) => ({ ...s }))];
  for (const x of pairs) {
    out.push({ db: 'u_str', st: 'ESTAB', name: x.server, peerSlot: out.length + 1, users: own(x.sp, fd(x.sp, 30)) });
    out.push({ db: 'u_str', st: 'ESTAB', name: null, peerSlot: out.length - 1, users: x.cu || own(x.cp, fd(x.cp, 3)) });
  }
  // 照開的先後給 inode，再照核心的雜湊表的順序（看起來沒有規則）列
  const made = out.map((s) => add({ fam: 'unix', ord: 0, ...s, rq: 0, wq: s.wq || 0, mem: { rb: 212992, tb: 212992 } }));
  made.forEach((s, k) => {
    const o = out[k];
    if (o.peerSlot != null) s.peer = made[o.peerSlot].ino;
    delete s.peerSlot;
    s.ord = hash(`${seed}u${s.ino}`) % 1000003;
  });
}

/**
 * netlink（ss -A netlink）：核心那一端（pid 0，印 kernel）與程式開的（第一個用 pid、同一個程式的第二個以後是負的亂數）。
 * 照協定的號碼排（rtnl 0、tcpdiag 4、xfrm 6、selinux 7、audit 9、fiblookup 10、connector 11、nft 12、uevent 15、genl 16、scsi-trans 18）
 */
function netlinkSocks(add, procs, dev, seed) {
  const P = procs.by, seen = {};
  const port = (p) => { if (!p) return null; const n = (seen[p.pid] = (seen[p.pid] || 0) + 1); return n === 1 ? p.pid : -(1000000000 + (hash(`${seed}:${p.pid}:${n}`) % 1100000000)); };
  const NL = { rtnl: 0, tcpdiag: 4, xfrm: 6, selinux: 7, audit: 9, fiblookup: 10, connector: 11, nft: 12, uevent: 15, genl: 16, 'scsi-trans': 18 };
  const rows = [];
  const S = (proto, p) => { const pid = p === 0 ? 0 : port(p); if (pid == null) return; rows.push({ proto, pid, comm: p && p.comm, users: p ? [{ comm: p.comm, pid: p.pid, fd: null, uid: p.uid }] : [] }); };
  for (const k of Object.keys(NL)) S(k, 0);
  S('rtnl', P.systemd); S('uevent', P.systemd); S('audit', P.systemd); S('rtnl', P.systemd);
  S('uevent', P.udevd); S('uevent', P.udevd);
  S('uevent', P.multipathd);
  S('rtnl', P.resolved); S('rtnl', P.resolved);
  S('rtnl', P.nm); S('genl', P.nm); S('uevent', P.nm); S('rtnl', P.nm);
  S('uevent', P.logind); S('uevent', P.udisksd); S('uevent', P.mm); S('rtnl', P.mm);
  if (P.timesyncd) S('rtnl', P.timesyncd);
  if (P.dockerd) { S('rtnl', P.dockerd); S('genl', P.dockerd); S('nft', P.dockerd); }
  if (P.named) S('rtnl', P.named);
  rows.forEach((r, k) => add({ db: 'nl', fam: 'netlink', st: 'UNCONN', ...r, ord: NL[r.proto] * 1e6 + (hash(`${seed}n${k}`) % 999983), mem: { rb: 212992, tb: 212992 } }));
}

/** ss 自己的那個 sock_diag socket（tcpdiag:ss/PID）：每次執行 ss 都有一個，pid 是這一次的 */
export function ssSelf(pid, uid) {
  return { db: 'nl', fam: 'netlink', st: 'UNCONN', proto: 'tcpdiag', pid, comm: 'ss', rq: 0, wq: 0, ino: 0, sk: 0, users: [{ comm: 'ss', pid, fd: 3, uid }], ord: 4 * 1e6 + 999990, self: true };
}
