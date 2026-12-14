// 主機（Ubuntu 24.04 Server）上所有的程式，給 ps、w、uptime、/proc 用：
//   開機就起來的（engine/procs.js 的 hostProcs：核心的執行緒、systemd 帶起來的服務、關卡給的服務、開機就跑的容器），
//   加上之後才有的 —— tty1 登入之後的 systemd --user、(sd-pam)、bash；ssh.socket 叫起來的 sshd 與每一條 SSH / FTP 連線的程式
//   （engine/socks.js 的連線紀錄記著它們的 pid）；之後才 docker run / start 的容器；最近才生出來的 kworker；正在跑的這個指令（ps 自己、管線的其他段）。
// 也在這裡：記憶體（/proc/meminfo、free）、負載平均（/proc/loadavg、uptime）、logind 的 session（w、uptime 的 users、who）。
// 時間：程式的 t 是開機之後第幾秒啟動的；CPU 時間以秒計（ps 換成 USER_HZ 100 的 tick）。
import { hostProcs, infoOf, loginOf, upOf, bootOf, cpusOf, DAEMONS, daemonsOf, pidAt, lastPid, ctrProcs } from './procs.js';
import { hostConns } from './socks.js';
import { hash } from './sim/core.js';
import { CATALOG } from './model.js';
import { fmtIp } from './ip.js';
import { fmtIp6 } from './ip6.js';

export const HZ = 100; // USER_HZ：/proc 給的時間單位
const SSHD_MAX = '10-100'; // sshd_config 的 MaxStartups 預設 10:30:100
const ipText = (e) => (e.v6 ? fmtIp6(e.r.ip) : fmtIp(e.r.ip));

/** 帳號存不存在（sshd 的程式標題：不存在的帳號印 unknown） */
function validUser(dev, me, name) {
  return !!name && (name === me || name === 'root' || ((dev && dev.ftpUsers) || []).some((u) => u.user === name));
}

/**
 * 這台主機現在所有的程式（照 pid 排）。
 * o = { user（tty1 上登入的帳號）, cmd: { pid0, segs: [管線每一段的指令], sudo（第一段前面有 sudo）} }（正在跑的指令：pid0 起連著幾個，由 allocPid 先發好）
 * 回傳 { list, by（key → 程式）, uid（帳號 → UID）, up（開機多久，秒）, cpus, fg（終端機 → 前景的 process group） }。
 * 每個程式：{ pid, ppid, pgid, sid, tty, tpgid, uid, user, ruid, comm, cmd, t, st, nice, cls, rt, nlwp, thr: [{ tid, comm }], vsz, rss, cpu, wc, f, psr, kthread, unit, key, locked }
 */
export function procTable(state, dev, o = {}) {
  const user = o.user || null, now = (state && state.clock) || 0, up = upOf(state, dev), cpus = cpusOf(dev);
  const tAt = (clk) => Math.min(up, Math.max(0, up - (now - (clk || 0))));
  const base = hostProcs(dev, { user, sync: !(dev.clock && dev.clock.sync === false), docker: !!dev.docker });
  const list = base.list.map((p) => ({ ...p })), uid = base.uid, by = {};
  for (const p of list) if (p.key && !by[p.key]) by[p.key] = p;
  const add = (p) => { list.push(p); if (p.key && !by[p.key]) by[p.key] = p; return p; };
  const nameOf = (u) => Object.keys(uid).find((k) => uid[k] === u) ?? String(u);

  // ── tty1：登入之後 ──
  let bash = null;
  if (user && by.login) {
    const lg = loginOf(state, dev);
    by.login.cmd = `/bin/login -p -- ${user}`; // agetty 把帳號接在 -- 後面 exec login（pid 與啟動時間都還是 agetty 的）
    const us = add({ pid: lg.usystemd, ppid: 1, sid: lg.usystemd, pgid: lg.usystemd, tty: null, user, uid: 1000, comm: 'systemd', cmd: '/usr/lib/systemd/systemd --user', unit: 'user@1000.service', key: 'usystemd', t: lg.t + 0.31 });
    add({ pid: lg.sdpam, ppid: us.pid, sid: us.pid, pgid: us.pid, tty: null, user, uid: 1000, comm: '(sd-pam)', cmd: '(sd-pam)', unit: 'user@1000.service', key: 'sdpam', t: lg.t + 0.32 });
    bash = add({ pid: lg.bash, ppid: by.login.pid, sid: lg.bash, pgid: lg.bash, tty: 'tty1', user, uid: 1000, comm: 'bash', cmd: '-bash', unit: 'session-1.scope', key: 'bash', t: lg.t + 0.9 });
    // 登入的人自己叫起來的服務（iperf3 -s -D：變成 daemon，不在 tty 上）
    for (const k of daemonsOf(dev)) {
      const d = DAEMONS[k];
      if (!d || !d.login) continue;
      const t = Math.max(lg.t + 5, Math.min(up - 30, lg.t + 120 + (hash(dev.id + '#' + k) % 900)));
      const pid = Math.max(pidAt(dev, t), lg.bash + 9);
      add({ pid, ppid: 1, sid: pid, pgid: pid, tty: null, user, uid: 1000, comm: d.comm, cmd: d.cmd, unit: 'session-1.scope', key: k, t });
    }
  }

  // ── sshd：ssh.socket 收到第一條連線才叫起來的（engine/socks.js 的 sockAccepted） ──
  const sr = ((state && state.dyn && state.dyn.sshd) || {})[dev.id];
  let sshd = null;
  if (sr === true || (sr && sr.b === bootOf(state, dev.id))) {
    const t = sr === true ? Math.min(up, up - now + 40) : tAt(sr.t), pid = sr === true ? pidAt(dev, t) + 3 : sr.pid;
    sshd = add({ pid, ppid: 1, sid: pid, pgid: pid, tty: null, user: 'root', uid: 0, comm: 'sshd', cmd: '', unit: 'ssh.service', key: 'sshd', t });
  }
  // ── 每一條連線的程式 ──
  let startups = 0;
  for (const e of hostConns(state, dev.id)) {
    if (e.st !== 'ESTAB' || !e.pid) continue;
    const t0 = tAt(e.t0);
    if (e.server && +e.l.port === 22) {
      const nm = validUser(dev, user, e.login) ? e.login : 'unknown', who = uid[e.login] ?? 1000;
      const priv = add({ pid: e.pid, ppid: sshd ? sshd.pid : 1, sid: e.pid, pgid: e.pid, tty: null, user: 'root', uid: 0, comm: 'sshd', cmd: `sshd: ${nm} [priv]`, unit: e.auth != null ? `session-${e.sess || 2}.scope` : 'ssh.service', key: 'sshd:priv', t: t0 });
      if (e.auth != null && e.apid) {
        // 登入成功：沒有權限的 [net] 結束，換一個那個帳號的子程式；它再 fork 出 sftp-server（自己一個 session）
        const ta = tAt(e.auth), sc = `session-${e.sess || 2}.scope`;
        add({ pid: e.apid, ppid: priv.pid, sid: priv.sid, pgid: priv.pgid, tty: null, user: nameOf(who), uid: who, comm: 'sshd', cmd: `sshd: ${e.login}@notty`, unit: sc, key: 'sshd:user', t: ta });
        add({ pid: e.apid + 1, ppid: e.apid, sid: e.apid + 1, pgid: e.apid + 1, tty: null, user: nameOf(who), uid: who, comm: 'sftp-server', cmd: '/usr/lib/openssh/sftp-server', unit: sc, key: 'sftp-server', t: ta + 0.06 });
      } else {
        startups += 1;
        add({ pid: e.pid + 1, ppid: priv.pid, sid: priv.sid, pgid: priv.pgid, tty: null, user: 'sshd', uid: uid.sshd ?? 109, comm: 'sshd', cmd: `sshd: ${nm} [net]`, unit: 'ssh.service', key: 'sshd:net', t: t0 + 0.02 });
      }
    } else if (e.server && +e.l.port === 21 && by.vsftpd) {
      // vsftpd：每條連線 fork 一個 root 的（管連線）與一個 nobody 的（還沒登入時處理指令）
      const v = by.vsftpd;
      add({ pid: e.pid, ppid: v.pid, sid: v.sid, pgid: v.pgid, tty: null, user: 'root', uid: 0, comm: 'vsftpd', cmd: v.cmd, unit: v.unit, key: 'vsftpd:sess', t: t0 });
      add({ pid: e.pid + 1, ppid: e.pid, sid: v.sid, pgid: v.pgid, tty: null, user: 'nobody', uid: 65534, comm: 'vsftpd', cmd: v.cmd, unit: v.unit, key: 'vsftpd:sess', t: t0 + 0.01 });
    } else if (!e.server && bash) {
      const comm = { 22: 'ssh', 21: 'ftp', 23: 'telnet' }[+e.r.port];
      if (comm) add({ pid: e.pid, ppid: bash.pid, sid: bash.sid, pgid: e.pid, tty: 'tty1', user, uid: 1000, comm, cmd: comm === 'ssh' && e.login ? `ssh ${e.login}@${ipText(e)}` : `${comm} ${ipText(e)}`, unit: 'session-1.scope', key: 'client', t: t0 });
    }
  }
  if (sshd) sshd.cmd = `sshd: /usr/sbin/sshd -D [listener] ${startups} of ${SSHD_MAX} startups`;
  // ── 遠端登入的別的帳號自己的 user@UID.service（engine/socks.js 的 sockAuthed） ──
  for (const [name, m] of Object.entries(((state && state.dyn && state.dyn.umgr) || {})[dev.id] || {})) {
    if (m.b !== bootOf(state, dev.id) || !(m.n > 0 || now < m.until)) continue;
    const u = uid[name] ?? 1001, unit = `user@${u}.service`, t = tAt(m.t);
    add({ pid: m.pid, ppid: 1, sid: m.pid, pgid: m.pid, tty: null, user: nameOf(u), uid: u, comm: 'systemd', cmd: '/usr/lib/systemd/systemd --user', unit, key: 'usystemd:' + name, t: t + 0.01 });
    add({ pid: m.pid + 1, ppid: m.pid, sid: m.pid, pgid: m.pid, tty: null, user: nameOf(u), uid: u, comm: '(sd-pam)', cmd: '(sd-pam)', unit, key: 'sdpam:' + name, t: t + 0.02 });
  }

  // ── 之後才啟動的容器（docker run / start 的時候發的 pid） ──
  if (dev.docker && by.dockerd) {
    for (const c of dev.docker.containers || []) {
      if (c.state !== 'running' || c.pid == null) continue;
      for (const p of ctrProcs(dev, c, c.pid, tAt(c.started ?? c.created ?? 0), by.dockerd.pid, uid)) add(p);
    }
  }

  // ── 正在跑的指令：bash 照順序 fork 出管線的每一段（同一個 process group，是 tty1 的前景）；sudo 會開一個新的 pty，指令在 pty 上跑 ──
  const fg = { tty1: bash ? bash.pgid : null };
  if (o.cmd && bash) {
    const { pid0, segs = [], sudo } = o.cmd, n = segs.length;
    fg.tty1 = pid0;
    segs.forEach((text, i) => {
      const w = String(text).trim().split(/\s+/), comm = (sudo && i === 0 ? 'sudo' : w[0].split('/').pop()).slice(0, 15);
      add({ pid: pid0 + i, ppid: bash.pid, sid: bash.sid, pgid: pid0, tty: 'tty1', user: sudo && i === 0 ? 'root' : user, uid: sudo && i === 0 ? 0 : 1000, ruid: 1000, comm, cmd: sudo && i === 0 ? `sudo ${text}` : text, unit: 'session-1.scope', key: 'cmd:' + comm, t: up, st: i === 0 && !sudo ? 'R' : 'S', run: i === 0 && !sudo, fresh: true });
    });
    if (sudo && n) {
      // sudo 1.9（Ubuntu 的 sudoers 預設 use_pty）：監看的 sudo 在新的 pty 上當 session leader，指令是它的子程式、pty 的前景
      const pts = 'pts/0', mon = pid0 + n, w = String(segs[0]).trim().split(/\s+/);
      fg[pts] = mon + 1;
      add({ pid: mon, ppid: pid0, sid: mon, pgid: mon, tty: pts, user: 'root', uid: 0, comm: 'sudo', cmd: `sudo ${segs[0]}`, unit: 'session-1.scope', key: 'cmd:sudo', t: up, fresh: true });
      add({ pid: mon + 1, ppid: mon, sid: mon, pgid: mon + 1, tty: pts, user: 'root', uid: 0, comm: w[0].split('/').pop().slice(0, 15), cmd: segs[0], unit: 'session-1.scope', key: 'cmd:' + w[0], t: up, st: 'R', run: true, fresh: true });
    }
  }

  // ── 最近才生出來的 kworker：閒著的 worker 過一陣子就結束，忙的時候再生新的（每台主機、每一段時間不一樣） ──
  const taken = new Set(list.map((p) => p.pid));
  const lateK = [];
  for (let i = 0; i < cpus; i++) lateK.push([`kworker/${i}:${1 + (i === 0)}`, ['events', 'mm_percpu_wq', 'events_freezable', 'rcu_gp', 'cgroup_destroy'][hash(`${dev.id}|wq${i}|${Math.floor(up / 3600)}`) % 5], 3600, 'h' + Math.floor(up / 3600)]);
  const nu = 2 + (hash(`${dev.id}|nu|${Math.floor(up / 600)}`) % 3);
  for (let i = 0; i < nu; i++) lateK.push([`kworker/u${2 * cpus}:${1 + i}`, ['events_unbound', 'events_power_efficient', 'flush-259:0', 'writeback', 'ext4-rsv-conversion'][hash(`${dev.id}|uq${i}|${Math.floor(up / 600)}`) % 5], 600, 'm' + Math.floor(up / 600)]);
  // pid 照生出來的先後發（晚生的 pid 比較大）
  const lateT = lateK.map(([nm, wq, span, slot]) => ({ nm, wq, t: Math.max(30, up - 5 - (hash(`${dev.id}|${nm}|${slot}`) % span)) })).sort((a, b) => a.t - b.t);
  let prevLate = 0;
  for (const { nm, wq, t } of lateT) {
    let pid = Math.max(pidAt(dev, t) - 1, prevLate + 1);
    while (taken.has(pid)) pid += 1;
    taken.add(pid);
    prevLate = pid;
    const comm = `${nm}-${wq}`;
    list.push({ pid, ppid: 2, sid: 0, pgid: 0, tty: null, user: 'root', uid: 0, comm, cmd: '', unit: null, key: 'k:late', t, kthread: { comm, st: 'I', wc: 'worker_thread', nice: 0, cls: 0, rt: 0, r: 4e-5 } });
  }

  // ── 每個程式的狀態、時間、記憶體、執行緒 ──
  list.sort((a, b) => a.pid - b.pid);
  for (const p of list) finish(p, dev, up, cpus, fg);
  return { list, by, uid, up, cpus, fg, now };
}

/** 補上 ps 要的欄位 */
function finish(p, dev, up, cpus, fg) {
  const k = p.kthread, inf = k ? null : p.info || infoOf(p.key), h = hash(`${dev.id}|${p.pid}|${p.comm}`) >>> 0;
  p.ruid ??= p.uid;
  p.nice = k ? k.nice : inf.nice || 0;
  p.cls = k ? k.cls : inf.cls || 0;
  p.rt = k ? k.rt : inf.rt || 0;
  p.locked = !!(inf && inf.locked);
  p.nlwp = k ? 1 : inf.nlwp || 1;
  p.st ||= k ? k.st : 'S';
  p.tpgid = p.tty ? fg[p.tty] ?? -1 : -1;
  const age = Math.max(0, up - p.t), j = 0.8 + (h % 41) / 100;
  // CPU 時間（秒）：啟動時用掉的加上之後平均每秒用掉的；剛啟動的指令還不到一個 tick
  p.cpu = p.fresh ? 0 : k ? (k.r || 0) * age * j : ((inf.c0 ?? 0.01) + (inf.r || 0) * age) * j;
  // 記憶體（KiB）：同一個程式在每台主機上差一點點（共用的函式庫、載入的設定不一樣）；核心的執行緒沒有自己的位址空間
  const fresh = p.fresh ? FRESH[p.comm] || FRESH.ps : null;
  p.vsz = k ? 0 : Math.round(((fresh || inf).vsz * (1 + (((h >> 3) % 9) - 4) / 1000)) / 4) * 4;
  p.rss = k ? 0 : Math.round(((fresh || inf).rss * (0.95 + ((h >> 5) % 11) / 100)) / 4) * 4;
  p.wc = p.run ? '' : k ? k.wc : fresh ? fresh.wc : inf.wc || 'do_select';
  p.f = k ? 1 : p.fresh ? (p.uid === 0 ? 4 : 0) : inf.f ?? 4;
  p.psr = h % cpus;
  // 執行緒：TID 接在 pid 後面（啟動時就開好的）；名稱照 /proc/PID/task/TID/comm
  const th = (inf && inf.th) || [p.comm];
  p.thr = Array.from({ length: p.nlwp }, (_, i) => ({ tid: p.pid + i, comm: (th[i] || th[th.length - 1]).slice(0, 15) }));
  // 分頁錯誤：輕微的照 RSS、嚴重的（要讀磁碟）只有啟動時那幾個
  p.minflt = k ? 0 : Math.round(p.rss / 4 * (1.2 + (h % 7) / 10) + age * (inf && inf.r ? 0.05 : 0));
  p.majflt = k || p.fresh ? 0 : (h >> 7) % 40;
}
/** 終端機上剛啟動的指令的記憶體 */
const FRESH = {
  ps: { vsz: 11268, rss: 4608, wc: '' }, sudo: { vsz: 11528, rss: 5632, wc: 'do_sys_poll' }, grep: { vsz: 6544, rss: 2304, wc: 'pipe_read' },
  head: { vsz: 5764, rss: 1920, wc: 'pipe_read' }, tail: { vsz: 5764, rss: 1920, wc: 'pipe_read' }, sort: { vsz: 7016, rss: 2304, wc: 'pipe_read' }, wc: { vsz: 5764, rss: 1920, wc: 'pipe_read' },
  less: { vsz: 8064, rss: 2560, wc: 'pipe_read' }, awk: { vsz: 7544, rss: 3200, wc: 'pipe_read' }, w: { vsz: 7448, rss: 3200, wc: '' }, pgrep: { vsz: 9928, rss: 3712, wc: '' },
};

// ───────────── 記憶體 ─────────────
/** 這台主機有多少記憶體（GiB）：型號的規格 */
const RAM = { vm: 4, pc: 16, laptop: 16, laptop7: 32, laptopold: 8, laptop6e: 32, tower: 32, rack1u: 64, fsa1000f: 64, gpusrv: 1024, gpusrv8: 2048, ndnode: 256, stornode: 256, apic: 128, nas: 8, esxi: 512 };
export function ramOf(dev) {
  const c = CATALOG[dev.model] || {};
  return RAM[dev.model] || (c.vm || c.shape === 'vm' ? 4 : c.shape === 'rack1u' ? 64 : c.shape === 'tower' ? 32 : c.shape === 'nas' ? 8 : 16);
}
const MB = 1024, GB = 1048576;
/** /swap.img 的大小（KiB）：安裝程式（curtin 的 suggested_swapsize）照 MemTotal 決定 */
export function swapOf(memTotal) {
  const m = memTotal * 1024, G = 2 ** 30;
  const b = m <= 1 * G ? m * 2 : m <= 2 * G ? 2 * G : m <= 4 * G ? m : m <= 16 * G ? 4 * G : 8 * G;
  return Math.floor(b / 2 ** 20) * 1024; // 用 MiB 為單位建檔
}
/**
 * /proc/meminfo（KiB）。24.04 Server 預設沒有裝 kdump（crashkernel 沒有保留記憶體）。
 * 用掉的：程式的匿名記憶體（RSS 扣掉共用的檔案頁）、核心的 slab、page table、kernel stack；快取隨開機的時間慢慢長大。
 */
export function memInfo(state, dev, tab = procTable(state, dev, {})) {
  const h = hash(dev.id + '#mem') >>> 0, c = CATALOG[dev.model] || {}, vm = !!(c.vm || c.shape === 'vm');
  const ram = ramOf(dev) * GB;
  // 開機時韌體與核心自己保留的（struct page、核心映像、ACPI…）不算在 MemTotal
  const total = Math.round((ram * (vm ? 0.9655 : 0.9735) - (h % 9000) * 4) / 4) * 4;
  const up = tab.up, hours = up / 3600;
  const user = tab.list.filter((p) => !p.kthread);
  const rssSum = user.reduce((a, p) => a + p.rss, 0), threads = tab.list.reduce((a, p) => a + p.nlwp, 0);
  const anon = Math.round(rssSum * 0.62 / 4) * 4, shmem = 1420 + (h % 300) * 4;
  const cachedTarget = Math.min(total * 0.4, 520 * MB + 190 * MB * Math.log2(1 + hours) + (h % 97) * MB);
  const cached = Math.round(cachedTarget / 4) * 4 + shmem, buffers = Math.round((38 * MB + 9 * MB * Math.log2(1 + hours) + (h % 23) * MB) / 4) * 4;
  const sRecl = Math.round((70 * MB + total * 0.004 + 6 * MB * Math.log2(1 + hours)) / 4) * 4, sUnrecl = Math.round((52 * MB + total * 0.0035 + tab.cpus * 1.8 * MB) / 4) * 4;
  const kstack = threads * 16, ptab = Math.round((user.length * 72 + rssSum / 180) / 4) * 4, percpu = tab.cpus * 1104 + 1536;
  const locked = user.filter((p) => p.locked).reduce((a, p) => a + p.rss, 0);
  const free = Math.max(64 * MB, total - anon - cached - buffers - sRecl - sUnrecl - kstack - ptab - percpu - 18 * MB);
  // MemAvailable（si_mem_available）：free 扣掉保留的，加上可以丟掉的快取與 slab（各留一半或 low watermark）
  const minFree = Math.min(262144, Math.max(16384, Math.round(Math.sqrt(total * 16) * 2.2)));
  const low = minFree + Math.max(minFree / 4, total / 1000), reserve = minFree * 1.5 + total / 500;
  const file = cached + buffers - shmem;
  const avail = Math.max(0, Math.round(free - reserve + file - Math.min(file / 2, low) + sRecl - Math.min(sRecl / 2, low)));
  const swap = swapOf(total) - 4; // 第一頁是 swap 的標頭
  const activeFile = Math.round(file * 0.42 / 4) * 4, inactiveFile = file - activeFile, activeAnon = Math.round(anon * 0.18 / 4) * 4, inactiveAnon = anon + shmem - activeAnon;
  const commit = Math.round(user.reduce((a, p) => a + p.vsz * (p.vsz > 400000 ? 0.06 : 0.25), 0) + 380 * MB);
  const r4 = (x) => Math.round(x / 4) * 4;
  return {
    MemTotal: total, MemFree: r4(free), MemAvailable: r4(avail), Buffers: buffers, Cached: cached, SwapCached: 0,
    Active: activeFile + activeAnon, Inactive: inactiveFile + inactiveAnon, 'Active(anon)': activeAnon, 'Inactive(anon)': inactiveAnon, 'Active(file)': activeFile, 'Inactive(file)': inactiveFile,
    Unevictable: locked, Mlocked: locked, SwapTotal: swap, SwapFree: swap, Zswap: 0, Zswapped: 0, Dirty: 48 + (h % 40) * 4, Writeback: 0,
    AnonPages: anon, Mapped: r4(rssSum * 0.3), Shmem: shmem, KReclaimable: sRecl, Slab: sRecl + sUnrecl, SReclaimable: sRecl, SUnreclaim: sUnrecl,
    KernelStack: kstack, PageTables: ptab, SecPageTables: 0, NFS_Unstable: 0, Bounce: 0, WritebackTmp: 0, CommitLimit: r4(total / 2) + swap, Committed_AS: r4(commit),
    VmallocTotal: 34359738367, VmallocUsed: 24000 + tab.cpus * 1300, VmallocChunk: 0, Percpu: percpu, HardwareCorrupted: 0, AnonHugePages: 0, ShmemHugePages: 0, ShmemPmdMapped: 0,
    FileHugePages: 0, FilePmdMapped: 0, Unaccepted: 0, HugePages_Total: 0, HugePages_Free: 0, HugePages_Rsvd: 0, HugePages_Surp: 0, Hugepagesize: 2048, Hugetlb: 0,
    DirectMap4k: 280 * MB + (h % 64) * 4096, DirectMap2M: Math.round(total * 0.7 / 2048) * 2048, DirectMap1G: ram > 8 * GB ? Math.floor(total * 0.27 / GB) * GB : 0,
  };
}
/** /proc/meminfo 的每一行（名稱補到 16 個字、數字 8 個字寬） */
export function meminfoLines(m) {
  const NO_KB = new Set(['HugePages_Total', 'HugePages_Free', 'HugePages_Rsvd', 'HugePages_Surp']);
  return Object.entries(m).map(([k, v]) => `${(k + ':').padEnd(16)}${String(v).padStart(NO_KB.has(k) ? 8 : 8)}${NO_KB.has(k) ? '' : ' kB'}`);
}

// ───────────── 負載平均 ─────────────
// 核心每 5 秒（LOAD_FREQ = 5*HZ+1 個 jiffy，HZ 1000）數一次可以跑（R）與等磁碟（D）的工作，照 calc_load 的定點數（FSHIFT 11）指數平均。
const FSHIFT = 11, FIXED_1 = 1 << FSHIFT, EXP = [1884, 2014, 2037], LOAD_FREQ = 5.001;
const calcLoad = (load, exp, active) => { let n = load * exp + active * (FIXED_1 - exp); if (active >= load) n += FIXED_1 - 1; return Math.floor(n / FIXED_1); };
/**
 * 負載平均：回傳 { avg: [1、5、15 分鐘的定點數], running, total, last }。
 * 閒著的伺服器偶爾有一個工作在跑（每台主機的機率不一樣）；被 SYN flood 打的時候，ksoftirqd 一直在處理（engine/dos.js 記下的時段）
 */
export function loadAvg(state, dev, tab) {
  const up = upOf(state, dev), now = (state && state.clock) || 0, cpus = cpusOf(dev);
  const K = Math.floor(up / LOAD_FREQ), N = Math.min(K, 1800), p = 8 + (hash(dev.id + '#la') % 25);
  const floods = (((state && state.dyn && state.dyn.flood) || {})[dev.id] || []).map((f) => ({ a: up - (now - f.a), b: f.b == null ? Infinity : up - (now - f.b), n: Math.min(cpus, Math.max(1, Math.ceil((f.pps || 0) / 40000))) }));
  const avg = [0, 0, 0];
  for (let k = K - N + 1; k <= K; k++) {
    const t = k * LOAD_FREQ;
    let act = (hash(`${dev.id}:${k}`) >>> 0) % 1000 < p ? 1 : 0;
    for (const f of floods) if (t >= f.a && t < f.b) act += f.n;
    for (let i = 0; i < 3; i++) avg[i] = calcLoad(avg[i], EXP[i], act * FIXED_1);
  }
  const fl = floods.filter((f) => up >= f.a && up < f.b).reduce((a, f) => a + f.n, 0);
  const total = tab ? tab.list.reduce((a, q) => a + q.nlwp, 0) : 0;
  return { avg, running: 1 + fl, total, last: lastPid(state, dev) };
}
/** 定點數 → 兩位小數（/proc/loadavg 先加上 FIXED_1/200 再取：四捨五入） */
export const loadText = (x) => { const v = x + FIXED_1 / 200; return `${v >> FSHIFT}.${String(((v & (FIXED_1 - 1)) * 100) >> FSHIFT).padStart(2, '0')}`; };

// ───────────── 登入的 session（systemd-logind） ─────────────
/**
 * logind 的 session：tty1 的登入（session 1）與每一條登入成功的 SSH（scp / sftp：沒有 tty）。
 * 回傳 [{ id, user, uid, tty, remote, leader, t（開機之後第幾秒）, service, ip }]
 */
export function sessionsOf(state, dev, tab) {
  const out = [], bash = tab.by.bash, login = tab.by.login;
  if (bash && login) out.push({ id: '1', user: bash.user, uid: 1000, tty: 'tty1', remote: null, leader: login.pid, t: bash.t - 0.6, service: 'login' });
  for (const e of hostConns(state, dev.id)) {
    if (e.st !== 'ESTAB' || !e.server || +e.l.port !== 22 || e.auth == null) continue;
    const t = Math.min(tab.up, Math.max(0, tab.up - (tab.now - e.auth)));
    out.push({ id: String(e.sess || 2), user: e.login, uid: tab.uid[e.login] ?? 1000, tty: null, remote: ipText(e), leader: e.pid, t, service: 'sshd' });
  }
  return out;
}
