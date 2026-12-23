// 主機（Ubuntu 24.04 Server）的 systemd-journald：journalctl 讀的紀錄（/var/log/journal/<machine-id>，Storage=auto 而目錄在：存在硬碟上，重新開機還在）。
// 每一次開機的紀錄照那次開機算出來（engine/procs.js 的程式表：pid 與啟動的時間和 ps 對得起來）：核心的開機訊息、systemd 帶起每個服務、
// tty1 的登入、cron 每小時的工作與 systemd 的 timer、乾淨的關機；之後才發生的事（SSH 登入、sudo、hostnamectl、網路線拔插…）
// 在發生的時候記在 state.dyn.jr[設備]（jrAdd）。
// 一筆紀錄：{ t（模擬時鐘的秒）, boot（那次開機的鍵）, p（PRIORITY 0–7）, f（SYSLOG_FACILITY）, id（SYSLOG_IDENTIFIER）, pid, unit（_SYSTEMD_UNIT）,
//            about（systemd 說的是哪個 unit：UNIT=）, uid, comm, exe, cmd, tr（_TRANSPORT）, m（MESSAGE）, host（_HOSTNAME） }
import { CATALOG } from './model.js';
import { hash } from './sim/core.js';
import { DAEMONS, acctUid, cpusOf, daemonsOf, hostProcs, loginAt, pidAt } from './procs.js';
import { fmtIp } from './ip.js';
import { fmtIp6 } from './ip6.js';
import { ramOf } from './proctab.js';
import { bootIdAt, dmiOf, machineIdOf, uuidDashed } from './dmi.js';
import { jrEvents } from './jrlog.js';
import { nmConName, nmConUuid, nmLog, nmRunsOf, nmWifiLog, nmWifiRunsOf } from './netman.js';

const UPTIME0 = 273600; // 關卡開始時已經開機多久（engine/ops.js 的 UPTIME0；不 import ops.js，免得循環）
const LOG = { kern: 0, user: 1, mail: 2, daemon: 3, auth: 4, syslog: 5, cron: 9, authpriv: 10 };
export const FACILITY = Object.fromEntries(Object.entries(LOG).map(([k, v]) => [v, k]));
const K_OLD = '6.8.0-41-generic'; // 24.04.1 的安裝映像檔的核心：裝好之後 apt upgrade 換成 6.8.0-45，重新開機才生效
export const K_BUILD = {
  '6.8.0-45-generic': ['#45-Ubuntu SMP PREEMPT_DYNAMIC Fri Aug 30 12:02:04 UTC 2024', '6.8.0-45.45-generic 6.8.12', 'lcy02-amd64-075'],
  '6.8.0-41-generic': ['#41-Ubuntu SMP PREEMPT_DYNAMIC Fri Aug  2 20:41:06 UTC 2024', '6.8.0-41.41-generic 6.8.12', 'lcy02-amd64-100'],
};
export const SD_FEATURES = '+PAM +AUDIT +SELINUX +APPARMOR +IMA +SMACK +SECCOMP +GCRYPT -GNUTLS +OPENSSL +ACL +BLKID +CURL +ELFUTILS +FIDO2 +IDN2 -IDN +IPTC +KMOD +LIBCRYPTSETUP +LIBFDISK +PCRE2 -PWQUALITY +P11KIT +QRENCODE +TPM2 +BZIP2 +LZ4 +XZ +ZLIB +ZSTD -BPF_FRAMEWORK -XKBCOMMON +UTMP +SYSVINIT default-hierarchy=unified';

/** 程式的名稱與執行檔：/usr/lib/systemd/systemd-resolved → systemd-resolved（dbus 的 cmd 開頭有 @） */
const exe1 = (cmd) => { const w = String(cmd || '').split(' ')[0].replace(/^@/, ''); return w.startsWith('/') ? w : w ? '/usr/bin/' + w : null; };
const prog1 = (cmd) => { const w = String(cmd || '').split(' ')[0].replace(/^@/, ''); return w ? w.split('/').pop() : null; };
// 同一個程式寫的每一行都要算一次：記下來（NetworkManager 一直要不到位址的時候一次幾萬行）
const memo = (fn) => { const m = new Map(); return (cmd) => { if (!m.has(cmd)) m.set(cmd, fn(cmd)); return m.get(cmd); }; };
const exeOf = memo(exe1), progOf = memo(prog1);
/** 這台的網路卡用哪個驅動（核心印的訊息照驅動不同）：虛擬機器 vmxnet3、Dell 伺服器板載的 BCM5720 是 tg3、桌機與筆電是 Intel 的 e1000e */
function nicDrv(dev, dmi) {
  if (dmi.virt) return { drv: 'vmxnet3', bus: (k) => `0000:${(0x0b + k * 8).toString(16).padStart(2, '0')}:00.0`, speed: 10000 };
  const c = CATALOG[dev.model] || {};
  if (/^Dell/.test(dmi.sysVendor) && /PowerEdge/.test(dmi.productName)) return { drv: 'tg3', bus: (k) => `0000:04:00.${k}`, speed: 1000 };
  if (c.shape === 'rack1u' || /Cisco/.test(dmi.sysVendor)) return { drv: 'igb', bus: (k) => `0000:01:00.${k}`, speed: 1000 };
  return { drv: 'e1000e', bus: (k) => (k ? `0000:0${k + 1}:00.0` : '0000:00:1f.6'), speed: 1000 };
}
/** CPU 的型號（只寫得出和 CPU 數對得上的）：[名稱, family, model, stepping, MHz] */
const CPU = {
  vm: ['Intel(R) Xeon(R) Gold 6338 CPU @ 2.00GHz', 6, 0x6a, 6, 1995.312],
  tower: ['Intel(R) Xeon(R) E-2314 CPU @ 2.80GHz', 6, 0xa7, 1, 2808.000],
  rack1u: ['Intel(R) Xeon(R) Silver 4309Y CPU @ 2.80GHz', 6, 0x6a, 6, 2800.000],
};
const cpuOf = (dev, dmi) => CPU[dev.model] || (dmi.virt ? CPU.vm : CPU[(CATALOG[dev.model] || {}).shape] || null);

/** 這台的每一次開機：[{ key（clk.boot 的值）, id（boot_id）, b（開機的模擬時間）, end（最後一筆的時間；現在這次是 null）, kver, clean（乾淨的關機）, dirty（上一次沒有好好關機） }] */
export function bootsOf(state, dev) {
  const c = ((state && state.dyn && state.dyn.clk) || {})[dev.id] || {}, now = (state && state.clock) || 0;
  const cur = c.boot ?? now - UPTIME0;
  const hist = (c.hist || []).filter((h) => h && h.b != null);
  const first = (hist.length ? hist[0].b : cur), g = 9000 + (hash(dev.id + '#inst') % 18000);
  // 關卡開始之前：裝好之後的第一次開機（安裝映像檔的核心），更新完重新開機
  const out = [{ key: 'firstboot', b: first - g - 7200 - (hash(dev.id + '#fb') % 3600), end: first - 40 - (hash(dev.id + '#fe') % 30), kver: K_OLD, clean: true }];
  for (const h of hist) out.push({ key: h.b, b: h.b, end: h.end, kver: '6.8.0-45-generic', clean: !!h.clean });
  out.push({ key: cur, b: cur, end: null, kver: '6.8.0-45-generic', clean: false });
  for (let k = 0; k < out.length; k++) { out[k].id = bootIdAt(dev, out[k].key); out[k].dirty = k > 0 && !out[k - 1].clean; }
  return out;
}

export { jrAdd, jrEvents } from './jrlog.js';

/**
 * 整份紀錄（照時間排好）。o: { now, host(t)（那時候核心的主機名稱）, user（tty1 登入的帳號）, ip（介面的位址：{ 介面: 'a.b.c.d/nn' }）, dhcp（{ 介面: true }）, ntp }
 */
export function journalOf(state, dev, o = {}) {
  const now = o.now ?? ((state && state.clock) || 0), out = [];
  const boots = bootsOf(state, dev);
  for (const bt of boots) {
    const end = bt.end ?? now;
    bootEntries(state, dev, bt, end, o, out);
  }
  out.sort((a, b) => a.t - b.t || a.seq - b.seq);
  // 每一筆的 _HOSTNAME：記錄的那一刻核心的主機名稱
  // seq 不留（delete 會讓物件變成字典模式，一次幾萬筆的時候之後每一次讀都變慢）
  for (const e of out) { e.host = o.host ? o.host(e.t, e.boot) : 'localhost'; e.seq = undefined; }
  return out;
}

// ───────────── 一次開機的紀錄 ─────────────
function bootEntries(state, dev, bt, end, o, out) {
  let seq = out.length;
  const tab = hostProcs(dev, { user: o.user || 'user', sync: !(dev.clock && dev.clock.sync === false), docker: !!dev.docker });
  const by = tab.by, dmi = dmiOf(dev), mid = machineIdOf(dev), cpus = cpusOf(dev);
  const at = (mono) => bt.b + mono;
  const lim = { end };
  const E = (mono, x) => { if (mono < 0 || at(mono) > lim.end + 1e-9) return null; const e = { t: at(mono), mono, boot: bt.key, p: 6, f: LOG.daemon, tr: 'syslog', uid: 0, seq: seq++, ...x }; out.push(e); return e; };
  const K = (mono, m, p = 6) => E(mono, { id: 'kernel', tr: 'kernel', f: LOG.kern, p, m, pid: null, comm: null });
  const S = (mono, m, about, p = 6, x = {}) => E(mono, { id: 'systemd', pid: 1, comm: 'systemd', exe: '/usr/lib/systemd/systemd', cmd: '/sbin/init', unit: 'init.scope', tr: 'journal', about, m, p, ...x });
  const D = (mono, p, m, pr = 6, tr = 'syslog') => (p ? E(mono, { id: p.id || progOf(p.cmd) || p.comm, pid: p.pid, comm: p.comm, exe: p.exe || exeOf(p.cmd), cmd: p.cmd, unit: p.unit, uid: p.uid ?? 0, tr, f: p.f ?? LOG.daemon, m, p: pr }) : null);
  const g = (k, n) => (hash(`${dev.id}|${bt.key}|${k}`) % 1000) / 1000 * n; // 每台每次開機不一樣的小差距

  // ── 核心 ──
  const [kv, kub, kbuild] = K_BUILD[bt.kver] || K_BUILD['6.8.0-45-generic'];
  const ramK = ramOf(dev) * 1048576, cpu = cpuOf(dev, dmi), nic = nicDrv(dev, dmi);
  const eths = (dev.ifaces || []).filter((i) => /^eth\d+$/.test(i.id));
  K(0, `Linux version ${bt.kver} (buildd@${kbuild}) (x86_64-linux-gnu-gcc-13 (Ubuntu 13.2.0-23ubuntu4) 13.2.0, GNU ld (GNU Binutils for Ubuntu) 2.42) ${kv} (Ubuntu ${kub})`, 5);
  K(0, `Command line: BOOT_IMAGE=/vmlinuz-${bt.kver} root=/dev/mapper/ubuntu--vg-ubuntu--lv ro net.ifnames=0`);
  for (const l of ['KERNEL supported cpus:', '  Intel GenuineIntel', '  AMD AuthenticAMD', '  Hygon HygonGenuine', '  Centaur CentaurHauls', '  zhaoxin   Shanghai  ']) K(0, l);
  K(0, 'BIOS-provided physical RAM map:');
  K(0, 'BIOS-e820: [mem 0x0000000000000000-0x000000000009ffff] usable');
  K(0, `BIOS-e820: [mem 0x0000000000100000-0x${(0x6e000000 - 1).toString(16).padStart(16, '0')}] usable`);
  K(0, `BIOS-e820: [mem 0x0000000100000000-0x${(0x100000000 + ramK * 1024 - 0x80000000 - 1).toString(16).padStart(16, '0')}] usable`);
  K(0, 'NX (Execute Disable) protection: active');
  K(0, 'APIC: Static calls initialized');
  K(0, dmi.virt ? 'efi: EFI v2.7 by VMware, Inc.' : `efi: EFI v2.8 by ${dmi.biosVendor}`);
  K(0, 'SMBIOS 3.3.0 present.');
  K(0, `DMI: ${dmi.sysVendor} ${dmi.productName}/${dmi.boardName}, BIOS ${dmi.biosVersion} ${dmi.biosDate}`);
  if (dmi.virt) { K(0, 'vmware: hypercall mode: 0x02'); K(0, 'Hypervisor detected: VMware'); K(0, `vmware: TSC freq read from hypervisor : ${(cpu[4]).toFixed(3)} MHz`); }
  else if (cpu) K(0, `tsc: Detected ${cpu[4].toFixed(3)} MHz processor`);
  K(0.004, `Memory: ${Math.round(ramK * 0.973)}K/${ramK}K available (22528K kernel code, 4440K rwdata, 14404K rodata, 4800K init, 4748K bss, ${Math.round(ramK * 0.027)}K reserved, 0K cma-reserved)`);
  K(0.008, `smpboot: Allowing ${cpus} CPUs, 0 hotplug CPUs`);
  if (cpu) K(0.11 + g('c0', 0.02), `smpboot: CPU0: ${cpu[0]} (family: 0x${cpu[1].toString(16)}, model: 0x${cpu[2].toString(16)}, stepping: 0x${cpu[3].toString(16)})`);
  K(0.16 + g('sm', 0.03), `smp: Brought up 1 node, ${cpus} CPUs`);
  K(0.16 + g('sm', 0.03), `smpboot: Total of ${cpus} processors activated (${((cpu ? cpu[4] : 2800) * 2 * cpus).toFixed(2)} BogoMIPS)`);
  K(0.21, 'devtmpfs: initialized');
  K(0.24, 'NET: Registered PF_NETLINK/PF_ROUTE protocol family');
  K(0.33, 'ACPI: Interpreter enabled');
  K(0.41, 'NET: Registered PF_INET protocol family');
  K(0.44, 'NET: Registered PF_INET6 protocol family');
  K(0.52, `Freeing initrd memory: ${70000 + (hash(bt.kver) % 900)}K`);
  K(0.61, 'Loaded X.509 cert \'Build time autogenerated kernel key: ' + (hash(bt.kver + 'k') >>> 0).toString(16).padStart(8, '0') + 'd1a7c1e2b8f3e0d9a6c5b4a3f2e1d0c9b8a7f6e5\'');
  K(0.74, 'Run /init as init process');
  // initramfs 載入網路卡的驅動（net.ifnames=0：名稱就是 eth0、eth1…）
  const nicT = 0.86 + g('nic', 0.1);
  if (nic.drv === 'e1000e') { K(nicT, 'e1000e: Intel(R) PRO/1000 Network Driver'); K(nicT, 'e1000e: Copyright(c) 1999 - 2015 Intel Corporation.'); }
  if (nic.drv === 'vmxnet3') K(nicT, 'VMware vmxnet3 virtual NIC driver - version 1.7.0.0-k-NAPI');
  if (nic.drv === 'igb') { K(nicT, 'igb: Intel(R) Gigabit Ethernet Network Driver'); K(nicT, 'igb: Copyright (c) 2007-2014 Intel Corporation.'); }
  eths.forEach((i, k) => {
    const bus = nic.bus(k), mac = String((o.mac && o.mac(i.id)) || '').toLowerCase(), t = nicT + 0.03 + k * 0.02;
    if (nic.drv === 'tg3') {
      K(t, `tg3 ${bus} eth${k}: Tigon3 [partno(BCM95720) rev 5720000] (PCI Express) MAC address ${mac}`);
      K(t, `tg3 ${bus} eth${k}: attached PHY is 5720C (10/100/1000Base-T Ethernet) (WireSpeed[1], EEE[1])`);
      K(t, `tg3 ${bus} eth${k}: RXcsums[1] LinkChgREG[0] MIirq[0] ASF[1] TSOcap[1]`);
      K(t, `tg3 ${bus} eth${k}: dma_rwctrl[00000001] dma_mask[64-bit]`);
    } else if (nic.drv === 'vmxnet3') {
      K(t, `vmxnet3 ${bus}: # of Tx queues : ${Math.min(cpus, 8)}, # of Rx queues : ${Math.min(cpus, 8)}`);
      K(t, `vmxnet3 ${bus} eth${k}: NIC Link is Up 10000 Mbps`);
    } else if (nic.drv === 'igb') {
      K(t, `igb ${bus}: added PHC on eth${k}`);
      K(t, `igb ${bus}: Intel(R) Gigabit Ethernet Network Connection`);
      K(t, `igb ${bus}: eth${k}: (PCIe:5.0Gb/s:Width x4) ${mac}`);
    } else {
      K(t, `e1000e ${bus}: Interrupt Throttling Rate (ints/sec) set to dynamic conservative mode`);
      K(t, `e1000e ${bus} eth${k}: (PCI Express:2.5GT/s:Width x1) ${mac}`);
      K(t, `e1000e ${bus} eth${k}: Intel(R) PRO/1000 Network Connection`);
    }
  });
  K(nicT + 0.12, 'device-mapper: ioctl: 4.48.0-ioctl (2023-03-01) initialised: dm-devel@lists.linux.dev');
  const fsid = uuidDashed(machineIdOf({ id: dev.id + '#root', model: dev.model, name: '' }));
  K(by.systemd.t - 0.12, `EXT4-fs (dm-0): mounted filesystem ${fsid} ro with ordered data mode. Quota mode: none.`);

  // ── systemd（PID 1） ──
  const t1 = by.systemd.t;
  S(t1, 'Inserted module \'autofs4\'');
  S(t1 + 0.01, `systemd 255.4-1ubuntu8.4 running in system mode (${SD_FEATURES})`);
  S(t1 + 0.01, 'Detected architecture x86-64.');
  if (dmi.virt) S(t1 + 0.01, `Detected virtualization ${dmi.virt}.`);
  S(t1 + 0.02, `Hostname set to <${o.host ? o.host(at(t1 + 0.02), bt.key, true) : 'localhost'}>.`);
  if (bt.key === 'firstboot') S(t1 + 0.03, `Initializing machine ID from random generator.`);
  S(t1 + 0.12, 'Queued start job for default target graphical.target.');
  S(t1 + 0.14, 'Created slice system-modprobe.slice - Slice /system/modprobe.', 'system-modprobe.slice');
  S(t1 + 0.14, 'Created slice user.slice - User and Session Slice.', 'user.slice');
  S(t1 + 0.15, 'Listening on systemd-journald.socket - Journal Socket.', 'systemd-journald.socket');
  S(t1 + 0.15, 'Listening on systemd-udevd-control.socket - udev Control Socket.', 'systemd-udevd-control.socket');
  const unit = (p, desc, x = {}) => {
    if (!p) return;
    S(p.t - 0.01, `Starting ${p.unit} - ${desc}...`, p.unit);
    if (!x.noStarted) S(p.t + 0.03 + g(p.unit, 0.05), `Started ${p.unit} - ${desc}.`, p.unit);
  };
  const pj = by.journald;
  S(pj.t - 0.01, 'Starting systemd-journald.service - Journal Service...', 'systemd-journald.service');
  D(pj.t + 0.01, { ...pj, id: 'systemd-journald' }, 'Collecting audit messages is disabled.', 5, 'driver');
  D(pj.t + 0.02, { ...pj, id: 'systemd-journald' }, 'Journal started', 6, 'driver');
  D(pj.t + 0.02, { ...pj, id: 'systemd-journald' }, `Runtime Journal (/run/log/journal/${mid}) is 8.0M, max ${Math.min(4096, Math.round(ramK / 1024 * 0.1 / 8) * 8) > 128 ? '128.0M' : '64.0M'}, ${Math.min(4096, Math.round(ramK / 1024 * 0.1 / 8) * 8) > 128 ? '120.0M' : '56.0M'} free.`, 6, 'driver');
  S(pj.t + 0.03, 'Started systemd-journald.service - Journal Service.', 'systemd-journald.service');
  K(pj.t + 0.05, 'EXT4-fs (dm-0): re-mounted ' + fsid + ' r/w. Quota mode: none.');
  if (bt.dirty) D(pj.t + 0.2, { ...pj, id: 'systemd-journald' }, `File /var/log/journal/${mid}/system.journal corrupted or uncleanly shut down, renaming and replacing.`, 4, 'driver');
  S(pj.t + 0.21, 'Starting systemd-journal-flush.service - Flush Journal to Persistent Storage...', 'systemd-journal-flush.service');
  D(pj.t + 0.24, { ...pj, id: 'systemd-journald' }, `Time spent on flushing to /var/log/journal/${mid} is ${(12 + g('fl', 30)).toFixed(3)}ms for ${900 + (hash(dev.id + bt.key) % 400)} entries.`, 6, 'driver');
  D(pj.t + 0.24, { ...pj, id: 'systemd-journald' }, `System Journal (/var/log/journal/${mid}) is ${bt.key === 'firstboot' ? '8.0M' : (24 + (hash(dev.id + '#jsz') % 40)) + '.0M'}, max 4.0G, ${bt.key === 'firstboot' ? '3.9G' : '3.9G'} free.`, 6, 'driver');
  S(pj.t + 0.26, 'Finished systemd-journal-flush.service - Flush Journal to Persistent Storage.', 'systemd-journal-flush.service');
  const mp = by.multipathd;
  unit(mp, 'Device-Mapper Multipath Device Controller');
  D(mp.t + 0.01, mp, '----------start up----------');
  D(mp.t + 0.01, mp, 'read /etc/multipath.conf');
  D(mp.t + 0.02, mp, 'path checkers start up');
  unit(by.udevd, 'Rule-based Manager for Device Events and Files');
  // /swap.img、/boot 與 /boot/efi
  const sw = by.udevd.t + 0.3 + g('sw', 0.2);
  S(sw, 'Activating swap swap.img.swap - /swap.img...', 'swap.img.swap');
  K(sw + 0.01, `Adding ${Math.min(8388604, Math.max(2097148, ramK <= 4194304 ? ramK - 4 : 4194300))}k swap on /swap.img.  Priority:-2 extents:${3 + (hash(dev.id + 'ext') % 6)} across:${9000000 + (hash(dev.id + 'acr') % 900000)}k SS`);
  S(sw + 0.01, 'Activated swap swap.img.swap - /swap.img.', 'swap.img.swap');
  S(sw + 0.01, 'Reached target swap.target - Swaps.', 'swap.target');
  S(sw + 0.02, 'Mounting boot.mount - /boot...', 'boot.mount');
  K(sw + 0.04, `EXT4-fs (sda2): mounted filesystem ${uuidDashed(machineIdOf({ id: dev.id + '#boot', model: dev.model, name: '' }))} r/w with ordered data mode. Quota mode: none.`);
  S(sw + 0.04, 'Mounted boot.mount - /boot.', 'boot.mount');
  S(sw + 0.06, 'Mounted boot-efi.mount - /boot/efi.', 'boot-efi.mount');
  S(sw + 0.06, 'Reached target local-fs.target - Local File Systems.', 'local-fs.target');
  // ufw.service（Type=oneshot、After=local-fs.target、Before=network-pre.target）：/lib/ufw/ufw-init start quiet，沒有啟用就什麼都不做，一樣是 Finished
  S(sw + 0.065, 'Starting ufw.service - Uncomplicated firewall...', 'ufw.service');
  S(sw + 0.075, 'Finished ufw.service - Uncomplicated firewall.', 'ufw.service');
  S(sw + 0.08, 'Starting apparmor.service - Load AppArmor profiles...', 'apparmor.service');
  E(sw + 0.1, { id: 'apparmor.systemd', pid: by.udevd.pid + 40 + (hash(dev.id + 'aa') % 30), comm: 'apparmor.system', exe: '/usr/bin/dash', unit: 'apparmor.service', m: 'Restarting AppArmor', tr: 'stdout', f: LOG.daemon });
  E(sw + 0.1, { id: 'apparmor.systemd', pid: by.udevd.pid + 40 + (hash(dev.id + 'aa') % 30), comm: 'apparmor.system', exe: '/usr/bin/dash', unit: 'apparmor.service', m: 'Reloading AppArmor profiles', tr: 'stdout', f: LOG.daemon });
  K(sw + 0.35, `audit: type=1400 audit(${Math.floor((o.wall ? o.wall(at(sw + 0.35)) : 0) / 1000)}.${String(Math.floor(g('au', 999))).padStart(3, '0')}:2): apparmor="STATUS" operation="profile_load" profile="unconfined" name="lsb_release" pid=${by.udevd.pid + 60} comm="apparmor_parser"`, 5);
  S(sw + 0.6, 'Finished apparmor.service - Load AppArmor profiles.', 'apparmor.service');
  unit(by.resolved, 'Network Name Resolution');
  if (by.resolved) {
    D(by.resolved.t + 0.02, by.resolved, 'Positive Trust Anchors:');
    D(by.resolved.t + 0.02, by.resolved, '. IN DS 20326 8 2 e06d44b80b8f1d39a95c0b0d7c65d08458e880409bbc683457104237c7f8ec8d');
    D(by.resolved.t + 0.02, by.resolved, 'Negative trust anchors: home.arpa 10.in-addr.arpa 16.172.in-addr.arpa 17.172.in-addr.arpa 18.172.in-addr.arpa 19.172.in-addr.arpa 20.172.in-addr.arpa 21.172.in-addr.arpa 22.172.in-addr.arpa 23.172.in-addr.arpa 24.172.in-addr.arpa 25.172.in-addr.arpa 26.172.in-addr.arpa 27.172.in-addr.arpa 28.172.in-addr.arpa 29.172.in-addr.arpa 30.172.in-addr.arpa 31.172.in-addr.arpa 170.0.0.192.in-addr.arpa 171.0.0.192.in-addr.arpa 168.192.in-addr.arpa d.f.ip6.arpa ipv4only.arpa resolver.arpa corp home internal intranet lan local private test');
    D(by.resolved.t + 0.03, by.resolved, `Using system hostname '${o.host ? o.host(at(by.resolved.t), bt.key, true) : 'localhost'}'.`);
  }
  unit(by.timesyncd, 'Network Time Synchronization');

  const si = Math.max((by.timesyncd || by.resolved).t + 0.01, Math.min((by.timesyncd || by.resolved).t + 0.09, (by.dbus ? by.dbus.t : 99) - 0.06));
  S(si - 0.001, 'Reached target time-set.target - System Time Set.', 'time-set.target');
  S(si, 'Reached target sysinit.target - System Initialization.', 'sysinit.target');
  for (const [u, d] of [['apt-daily.timer', 'Daily apt download activities'], ['apt-daily-upgrade.timer', 'Daily apt upgrade and clean activities'], ['dpkg-db-backup.timer', 'Daily dpkg database backup timer'],
    ['e2scrub_all.timer', 'Periodic ext4 Online Metadata Check for All Filesystems'], ['fstrim.timer', 'Discard unused filesystem blocks once a week'], ['fwupd-refresh.timer', 'Refresh fwupd metadata regularly'],
    ['logrotate.timer', 'Daily rotation of log files'], ['man-db.timer', 'Daily man-db regeneration'], ['motd-news.timer', 'Message of the Day'], ['systemd-tmpfiles-clean.timer', 'Daily Cleanup of Temporary Directories']]) S(si + 0.01, `Started ${u} - ${d}.`, u);
  S(si + 0.01, 'Reached target timers.target - Timer Units.', 'timers.target');
  S(si + 0.02, 'Listening on dbus.socket - D-Bus System Message Bus Socket.', 'dbus.socket');
  // openssh-server 有裝（關卡給這台開了 22 埠）才有 ssh.socket
  if ((dev.services || []).some((x) => x.proto === 'tcp' && +x.port === 22)) S(si + 0.02, 'Listening on ssh.socket - OpenBSD Secure Shell server socket.', 'ssh.socket');
  S(si + 0.02, 'Listening on snapd.socket - Socket activation for snappy daemon.', 'snapd.socket');
  S(si + 0.03, 'Reached target sockets.target - Socket Units.', 'sockets.target');
  S(si + 0.03, 'Reached target basic.target - Basic System.', 'basic.target');
  unit(by.dbus, 'D-Bus System Message Bus');
  // NetworkManager：每張有接線的網卡啟用連線（DHCP 拿到位址，或固定的位址）
  const nm = by.nm;
  unit(nm, 'Network Manager');
  if (nm) {
    const N = (mono, m, pr = 6) => D(mono, nm, `<${pr <= 4 ? 'warn' : 'info'}>  [${((o.wall ? o.wall(at(mono)) : at(mono) * 1000) / 1000).toFixed(4)}] ${m}`, pr, 'journal');
    N(nm.t + 0.02, `NetworkManager (version 1.46.0) is starting... (boot:${uuidDashed(bt.id)})`);
    N(nm.t + 0.02, 'Read config: /etc/NetworkManager/NetworkManager.conf (lib: no-mac-addr-change.conf)');
    N(nm.t + 0.05, 'manager[0x5f0c2a1e6000]: monitoring kernel firmware directory \'/lib/firmware\'.'.replace('5f0c2a1e6000', (0x5600000000000 + (hash(dev.id + bt.key) >>> 0) * 4096).toString(16)));
    N(nm.t + 0.06, 'hostname: hostname: using hostnamed');
    N(nm.t + 0.06, `hostname: static hostname changed from (none) to "${o.host ? o.host(at(nm.t), bt.key, true) : 'localhost'}"`);
    N(nm.t + 0.09, 'manager: Networking is enabled by state file');
    N(nm.t + 0.1, 'device (lo): carrier: link connected');
    // NetworkManager 1.42 之後 lo 也是它管的（Loopback 裝置）
    N(nm.t + 0.1, 'manager: (lo): new Loopback device (/org/freedesktop/NetworkManager/Devices/1)');
    // 整體的狀態只在改變的時候印：第一張卡開始連線是 CONNECTING，連好是 CONNECTED_SITE，有預設路由才是 CONNECTED_GLOBAL
    let nmSt = 'DISCONNECTED', lastAct = null;
    const nmState = (t, v) => { if (nmSt !== v) { nmSt = v; N(t, `manager: NetworkManager state is now ${v}`); } };
    // DHCP 要不到位址的那幾段（engine/netman.js）：開機時就要不到的，開機紀錄裡沒有租約，之後的失敗、重試、拿到位址接在後面
    const fails = [];
    eths.forEach((i, k) => {
      const t = nm.t + 0.12 + k * 0.01;
      N(t, `manager: (eth${k}): new Ethernet device (/org/freedesktop/NetworkManager/Devices/${k + 2})`);
      N(t, `device (eth${k}): state change: unmanaged -> unavailable (reason 'managed', sys-iface-state: 'external')`);
      const runs = nmRunsOf(state, dev, i, bt.key), boot0 = !!(runs[0] && runs[0].atBoot);
      const up = boot0 || !!(o.carrier && o.carrier(i.id, at(t)));
      if (runs.length) fails.push({ i, k, runs, boot0 });
      if (!up) return;
      const lt = t + 2.2 + g('lk' + k, 1.2);
      if (nic.drv === 'tg3') { K(lt - 0.01, `tg3 ${nic.bus(k)} eth${k}: Link is up at 1000 Mbps, full duplex`); K(lt - 0.01, `tg3 ${nic.bus(k)} eth${k}: Flow control is on for TX and on for RX`); K(lt - 0.01, `tg3 ${nic.bus(k)} eth${k}: EEE is enabled`); }
      else if (nic.drv === 'e1000e') K(lt - 0.01, `e1000e ${nic.bus(k)} eth${k}: NIC Link is Up 1000 Mbps Full Duplex, Flow Control: Rx/Tx`);
      else if (nic.drv === 'igb') K(lt - 0.01, `igb ${nic.bus(k)} eth${k}: igb: eth${k} NIC Link is Up 1000 Mbps Full Duplex, Flow Control: RX/TX`);
      N(lt, `device (eth${k}): carrier: link connected`);
      N(lt, `device (eth${k}): state change: unavailable -> disconnected (reason 'carrier-changed', sys-iface-state: 'managed')`);
      const cu = uuidDashed(machineIdOf({ id: dev.id + '#nm' + k, model: '', name: '' }));
      N(lt, `policy: auto-activating connection 'netplan-eth${k}' (${cu})`);
      N(lt, `device (eth${k}): Activation: starting connection 'netplan-eth${k}' (${cu})`);
      N(lt, `device (eth${k}): state change: disconnected -> prepare (reason 'none', sys-iface-state: 'managed')`);
      if (nmSt === 'DISCONNECTED') nmState(lt, 'CONNECTING');
      N(lt, `device (eth${k}): state change: prepare -> config (reason 'none', sys-iface-state: 'managed')`);
      N(lt, `device (eth${k}): state change: config -> ip-config (reason 'none', sys-iface-state: 'managed')`);
      const ip = boot0 ? null : o.ip && o.ip(i.id, at(lt)), gw = !!(o.gw && o.gw(i.id)), dh = boot0 || !!(o.dhcp && o.dhcp(i.id));
      if (dh) {
        N(lt + 0.01, `dhcp4 (eth${k}): activation: beginning transaction (timeout in 45 seconds)`);
        if (ip) {
          N(lt + 1.02, `dhcp4 (eth${k}): state changed new lease, address=${ip.split('/')[0]}`);
          if (gw) N(lt + 1.02, `policy: set 'netplan-eth${k}' (eth${k}) as default for IPv4 routing and DNS`);
        }
      } else if (ip && gw) N(lt + 0.02, `policy: set 'netplan-eth${k}' (eth${k}) as default for IPv4 routing and DNS`);
      if (ip || !dh) {
        const a = lt + (dh ? 1.04 : 0.04);
        N(a, `device (eth${k}): state change: ip-config -> ip-check (reason 'none', sys-iface-state: 'managed')`);
        N(a, `device (eth${k}): state change: ip-check -> secondaries (reason 'none', sys-iface-state: 'managed')`);
        N(a, `device (eth${k}): state change: secondaries -> activated (reason 'none', sys-iface-state: 'managed')`);
        if (nmSt !== 'CONNECTED_GLOBAL') nmState(a, 'CONNECTED_SITE');
        N(a, `device (eth${k}): Activation: successful, device activated.`);
        if (gw) nmState(a + 0.01, 'CONNECTED_GLOBAL');
        lastAct = a;
      }
    });
    // 每張卡都處理過了（有線的都連好、沒插線的等著）
    if (lastAct != null) N(lastAct + 0.005, 'manager: startup complete');
    // 整體的狀態（DISCONNECTED / CONNECTING）只有開機時沒有別張卡連好的才印，而且只印第一張要不到位址的
    fails.forEach(({ i, k, runs, boot0 }, n) => {
      const v6 = i.rt && i.rt.v6, o2 = {
        dev: `eth${k}`, con: `netplan-eth${k}`, uuid: uuidDashed(machineIdOf({ id: dev.id + '#nm' + k, model: '', name: '' })),
        glob: lastAct == null && n === 0, gw6: !!(v6 && v6.gw != null), fmt: fmtIp,
      };
      runs.forEach((r, m) => nmLog(r, end, { ...o2, skip: m === 0 && boot0 }, (t, msg, pr) => N(t - bt.b, msg, pr)));
    });
    // Wi-Fi：沒有連上的時候打的 nmcli connection up（開機時的自動連線沒有寫）
    for (const i of (dev.ifaces || []).filter((x) => x.bind && x.bind.t === 'wlan')) {
      for (const r of nmWifiRunsOf(state, dev, i, bt.key)) {
        const of = { ...i, wifi: { ...i.wifi, ssid: r.ssid } };
        nmWifiLog(r, { dev: i.id, con: nmConName(of), uuid: nmConUuid(dev, of), glob: lastAct == null, fmt: fmtIp }, (t, msg, pr) => N(t - bt.b, msg, pr));
      }
    }
  }
  const pk = by.polkitd;
  unit(pk, 'Authorization Manager');
  if (pk) {
    D(pk.t + 0.01, pk, 'Started polkitd version 124');
    D(pk.t + 0.03, pk, 'Loading rules from directory /etc/polkit-1/rules.d');
    D(pk.t + 0.03, pk, 'Loading rules from directory /usr/share/polkit-1/rules.d');
    D(pk.t + 0.05, pk, 'Finished loading, compiling and executing 2 rules');
  }
  const lgd = by.logind;
  unit(lgd, 'User Login Management');
  if (lgd) {
    D(lgd.t + 0.02, lgd, 'New seat seat0.');
    D(lgd.t + 0.02, lgd, 'Watching system buttons on /dev/input/event0 (Power Button)');
    if (CATALOG[dev.model] && /laptop/.test(CATALOG[dev.model].shape || dev.model)) D(lgd.t + 0.02, lgd, 'Watching system buttons on /dev/input/event1 (Lid Switch)');
  }
  const ud = by.udisksd;
  unit(ud, 'Disk Manager');
  if (ud) { D(ud.t + 0.01, ud, 'udisks daemon version 2.10.1 starting'); D(ud.t + 0.2, ud, 'Acquired the name org.freedesktop.UDisks2 on the system message bus'); }
  const rs = by.rsyslog;
  unit(rs, 'System Logging Service');
  if (rs) {
    const R = (m) => D(rs.t + 0.02, { ...rs, f: LOG.syslog }, m);
    R('imuxsock: Acquired UNIX socket \'/run/systemd/journal/syslog\' (fd 3) from systemd.  [v8.2312.0]');
    R('rsyslogd\'s groupid changed to 104');
    R('rsyslogd\'s userid changed to 103');
    R(`[origin software="rsyslogd" swVersion="8.2312.0" x-pid="${rs.pid}" x-info="https://www.rsyslog.com"] start`);
  }
  const cr = by.cron;
  if (cr) {
    S(cr.t - 0.01, 'Started cron.service - Regular background program processing daemon.', 'cron.service');
    D(cr.t + 0.01, { ...cr, id: 'cron', f: LOG.cron }, '(CRON) INFO (pidfile fd = 3)');
    D(cr.t + 0.01, { ...cr, id: 'cron', f: LOG.cron }, '(CRON) INFO (Running @reboot jobs)');
  }
  const mm = by.mm;
  unit(mm, 'Modem Manager');
  if (mm) D(mm.t + 0.02, mm, '<info>  ModemManager (version 1.23.4) starting in system bus...');
  const sn = by.snapd;
  unit(sn, 'Snap Daemon');
  if (sn) {
    D(sn.t + 0.05, sn, 'overlord.go:271: Acquiring state lock file');
    D(sn.t + 0.05, sn, 'overlord.go:276: Acquired state lock file');
    D(sn.t + 0.2, sn, `daemon.go:247: started snapd/2.63+24.04ubuntu0.1 (series 16; classic) ubuntu/24.04 (amd64) linux/${bt.kver}.`);
    D(sn.t + 0.3, sn, 'daemon.go:340: adjusting startup timeout by 55s (pessimistic estimate of 30s plus 5s per snap)');
  }
  unit(by.containerd, 'containerd container runtime');
  unit(by.uu, 'Unattended Upgrades Shutdown');
  // 關卡給的服務
  for (const k of daemonsOf(dev)) {
    const d = DAEMONS[k], p = by[k];
    if (!d || !p || d.login || k === 'rsyslogd') continue;
    unit(p, SVC_DESC[d.unit] || d.unit.replace(/\.service$/, ''));
    if (k === 'master') D(p.t + 0.05, { ...p, id: 'postfix/master', f: LOG.mail }, 'daemon started -- version 3.8.6, configuration /etc/postfix');
  }
  unit(by.dockerd, 'Docker Application Container Engine');
  const gt = by.agetty || by.login;
  if (gt) {
    S(gt.t - 0.01, 'Started getty@tty1.service - Getty on tty1.', 'getty@tty1.service');
    S(gt.t, 'Reached target getty.target - Login Prompts.', 'getty.target');
    S(gt.t + 0.01, 'Reached target network.target - Network.', 'network.target');
    S(gt.t + 0.6, 'Reached target network-online.target - Network is Online.', 'network-online.target');
    S(gt.t + 0.61, 'Reached target multi-user.target - Multi-User System.', 'multi-user.target');
    S(gt.t + 0.61, 'Reached target graphical.target - Graphical Interface.', 'graphical.target');
    const fw = dmi.virt ? 1.8 + g('fw', 1) : 9 + g('fw', 14), ld = 0.9 + g('ld', 2.5), kn = t1, us = gt.t + 0.61 - t1;
    const f3 = (x) => (x >= 60 ? `${Math.floor(x / 60)}min ${(x % 60).toFixed(3)}s` : `${x.toFixed(3)}s`);
    S(gt.t + 0.62, `Startup finished in ${f3(fw)} (firmware) + ${f3(ld)} (loader) + ${f3(kn)} (kernel) + ${f3(us)} (userspace) = ${f3(fw + ld + kn + us)}.`, null, 6, { x: { MESSAGE_ID: 'b07a249cd024414a82dd00cd181378ff' } });
  }
  // systemd-timesyncd：網路好了之後第一次對時
  if (by.timesyncd && o.ntp !== false) {
    const tt = (gt ? gt.t : 8) + 1.5 + g('ntp', 3);
    D(tt, by.timesyncd, 'Network configuration changed, trying to establish connection.');
    D(tt + 0.1, by.timesyncd, `Contacted time server ${o.ntpServer || '185.125.190.58:123 (ntp.ubuntu.com)'}.`);
    D(tt + 0.1, by.timesyncd, `Initial clock synchronization to ${o.stamp ? o.stamp(at(tt + 0.1), true) : ''}.`);
  }
  // 開機之後 15 分鐘：systemd-tmpfiles-clean
  oneshot(S, 15 * 60 + g('tmp', 3), 'systemd-tmpfiles-clean.service', 'Cleanup of Temporary Directories');

  // ── tty1 的登入 ──
  // 第一次開機是裝好之後的人坐在主機前面登入；之後每次開機，終端機的帳號都在 tty1 登入（engine/procs.js 的 loginAt）
  const lg = !o.user ? null : bt.key === 'firstboot' ? fsLogin(dev) : loginAt(dev, bt.b);
  if (lg && lg.t < end - bt.b) login(dev, bt, E, S, o, lg, tab);
  if (lg && bt.key === 'firstboot') firstSession(dev, bt, end, E, lg, o.user);
  // ── 每小時的 cron、每天的 timer ──
  timers(dev, bt, end, E, S, o);
  // ── 之後發生的事（state.dyn.jr） ──
  // 帳號的 user@UID.service：第一個 session 開始時叫起來，最後一個結束 10 秒之後（UserStopDelaySec）停掉；tty1 登入的帳號一直有 session 1
  const us = { open: new Map(lg && lg.t < end - bt.b ? [[o.user, 1]] : []), stop: new Map(), mgr: new Map(), floor: -Infinity, E };
  // 之後的事照發生的順序：後面那件事的每一行都不會早於前面那件事的最後一行（時間暫停的時候好幾件事是同一刻）
  const clamp = (fn) => (mono, ...a) => { const m = Math.max(mono, us.floor); us.floor = m; return fn(m, ...a); };
  const Ec = clamp(E), Sc = clamp(S), Kc = clamp(K);
  for (const ev of jrEvents(state, dev.id)) {
    // 排在之後才發生的（背景的 dhcpcd 之後才寫的）：到了那一刻才算
    if (ev.boot !== bt.key || ev.t > end + 1e-9) continue;
    // 這一件事當下就寫的那幾行（差幾毫秒）算已經寫進去了 —— 時間暫停的時候好幾件事擠在同一刻，往後推的那一點也算
    if (bt.end == null) lim.end = Math.max(end, bt.b + Math.max(ev.t - bt.b, us.floor) + 0.5);
    evEntries(dev, bt, ev, Ec, Sc, Kc, o, tab, us);
  }
  lim.end = end;
  for (const [u, t] of us.stop) userStop(Ec, Sc, t, u, acctUid(dev, o.user, u), us.mgr.get(u));
  // ── 乾淨的關機 ──
  if (bt.clean && bt.end != null) shutdown(bt, end, E, S, K, by, o, lg && lg.t < end - bt.b ? lg : null, tab);
}

const SVC_DESC = {
  'nginx.service': 'A high performance web server and a reverse proxy server', 'apache2.service': 'The Apache HTTP Server', 'vsftpd.service': 'vsftpd FTP server',
  'inetutils-inetd.service': 'Internet superserver', 'postfix@-.service': 'Postfix Mail Transport Agent (instance -)', 'named.service': 'BIND Domain Name Server',
  'tftpd-hpa.service': 'LSB: HPA\'s tftp server', 'chrony.service': 'chrony, an NTP client/server', 'snmpd.service': 'Simple Network Management Protocol (SNMP) Daemon.',
  'snmptrapd.service': 'Simple Network Management Protocol (SNMP) Trap Daemon.', 'slapd.service': 'LSB: OpenLDAP standalone server (Lightweight Directory Access Protocol)',
  'smbd.service': 'Samba SMB Daemon', 'nmbd.service': 'Samba NMB Daemon', 'rsync.service': 'fast remote file copy program daemon', 'rpcbind.service': 'RPC bind portmap service',
  'mysql.service': 'MySQL Community Server', 'postgresql@16-main.service': 'PostgreSQL Cluster 16-main', 'xrdp.service': 'xrdp daemon', 'cups.service': 'CUPS Scheduler',
  'tomcat10.service': 'Apache Tomcat 10 Web Application Server', 'asterisk.service': 'Asterisk PBX', 'mosquitto.service': 'Mosquitto MQTT Broker',
  'freeradius.service': 'FreeRADIUS multi-protocol policy server', 'nfs-mountd.service': 'NFS Mount Daemon', 'rpc-statd.service': 'NFS status monitor for NFSv2/3 locking.',
  'telegraf.service': 'Telegraf',
};

/** 一次性的服務（timer 叫起來的）：Starting → Deactivated successfully → Finished */
function oneshot(S, mono, u, desc, x = {}) {
  S(mono, `Starting ${u} - ${desc}...`, u);
  S(mono + (x.dur || 0.05), `${u}: Deactivated successfully.`, u, 6, { x: { MESSAGE_ID: '7ad2d189f7e94e70a38c781354912448' } });
  S(mono + (x.dur || 0.05), `Finished ${u} - ${desc}.`, u);
}

/** tty1 的登入（agetty → login → bash）：PAM 的 session、logind 的 session 1、使用者的 systemd --user */
const fsLogin = (dev) => { const t = 180 + (hash(dev.id + '#fs') % 240), base = pidAt(dev, t); return { t, usystemd: base + 2, sdpam: base + 3, bash: base + 7 }; };
function login(dev, bt, E, S, o, lg, tab) {
  const t = lg.t, u = o.user;
  const lp = tab.by.login, ld = tab.by.logind;
  if (!lp) return;
  const L = (mono, m, f = LOG.authpriv) => E(mono, { id: 'login', pid: lp.pid, comm: 'login', exe: '/usr/bin/login', unit: 'getty@tty1.service', m, f, tr: 'syslog' });
  L(t - 0.7, `pam_unix(login:session): session opened for user ${u}(uid=1000) by LOGIN(uid=0)`);
  if (ld) E(t - 0.69, { id: 'systemd-logind', pid: ld.pid, comm: 'systemd-logind', exe: '/usr/lib/systemd/systemd-logind', unit: 'systemd-logind.service', m: `New session 1 of user ${u}.`, tr: 'journal' });
  userStart(E, S, t - 0.68, u, 1000, lg.usystemd);
  S(t - 0.52, `Started session-1.scope - Session 1 of User ${u}.`, 'session-1.scope');
  // pam_systemd 把 login 搬進 session-1.scope 之後才印的
  E(t - 0.5, { id: 'login', pid: lp.pid, comm: 'login', exe: '/usr/bin/login', cmd: `/bin/login -p --`, unit: 'session-1.scope', owner: 1000, m: `LOGIN ON tty1 BY ${u}`, f: LOG.auth, tr: 'syslog' });
}

/** 帳號的 systemd --user 開起來（user-runtime-dir、user@UID.service、PAM 的 systemd-user session） */
function userStart(E, S, mono, u, uid, upid, dt = 0) {
  S(mono, `Created slice user-${uid}.slice - User Slice of UID ${uid}.`, `user-${uid}.slice`);
  S(mono, `Starting user-runtime-dir@${uid}.service - User Runtime Directory /run/user/${uid}...`, `user-runtime-dir@${uid}.service`);
  S(mono + 0.02, `Finished user-runtime-dir@${uid}.service - User Runtime Directory /run/user/${uid}.`, `user-runtime-dir@${uid}.service`);
  S(mono + 0.02, `Starting user@${uid}.service - User Manager for UID ${uid}...`, `user@${uid}.service`);
  E(mono + 0.04, { id: '(systemd)', pid: upid, comm: '(systemd)', exe: '/usr/lib/systemd/systemd', unit: `user@${uid}.service`, uid: 0, m: `pam_unix(systemd-user:session): session opened for user ${u}(uid=${uid}) by ${u}(uid=0)`, f: LOG.authpriv });
  const US = (dm, m) => E(mono + dm, { id: 'systemd', pid: upid, comm: 'systemd', exe: '/usr/lib/systemd/systemd', unit: `user@${uid}.service`, uunit: 'init.scope', uid, m, tr: 'journal' });
  US(0.08, 'Queued start job for default target default.target.');
  US(0.1, 'Created slice app.slice - User Application Slice.');
  US(0.11, 'Reached target paths.target - Paths.');
  US(0.11, 'Reached target timers.target - Timers.');
  for (const [u2, d] of [['dirmngr.socket', 'GnuPG network certificate management daemon'], ['gpg-agent-browser.socket', 'GnuPG cryptographic agent and passphrase cache (access for web browsers)'], ['gpg-agent-extra.socket', 'GnuPG cryptographic agent and passphrase cache (restricted)'], ['gpg-agent-ssh.socket', 'GnuPG cryptographic agent (ssh-agent emulation)'], ['gpg-agent.socket', 'GnuPG cryptographic agent and passphrase cache'], ['keyboxd.socket', 'GnuPG public key management service']]) US(0.12, `Listening on ${u2} - ${d}.`);
  US(0.13, 'Reached target sockets.target - Sockets.');
  US(0.13, 'Reached target basic.target - Basic System.');
  US(0.13, 'Reached target default.target - Main User Target.');
  US(0.14, `Startup finished in ${Math.round(90 + dt * 1000 + (upid % 60))}ms.`);
  S(mono + 0.15, `Started user@${uid}.service - User Manager for UID ${uid}.`, `user@${uid}.service`);
}
/** 最後一個 session 結束 10 秒之後：user@UID.service 停掉，/run/user/UID 卸載 */
function userStop(E, S, mono, u, uid, upid) {
  S(mono, `Stopping user@${uid}.service - User Manager for UID ${uid}...`, `user@${uid}.service`);
  const US = (dm, m) => upid && E(mono + dm, { id: 'systemd', pid: upid, comm: 'systemd', exe: '/usr/lib/systemd/systemd', unit: `user@${uid}.service`, uunit: 'init.scope', uid, m, tr: 'journal' });
  US(0.01, 'Activating special unit exit.target...');
  for (const [t, d] of [['default.target', 'Main User Target'], ['basic.target', 'Basic System'], ['paths.target', 'Paths'], ['sockets.target', 'Sockets'], ['timers.target', 'Timers']]) US(0.02, `Stopped target ${t} - ${d}.`);
  US(0.03, 'Removed slice app.slice - User Application Slice.');
  US(0.03, 'Reached target shutdown.target - Shutdown.');
  US(0.04, 'Finished systemd-exit.service - Exit the Session.');
  US(0.04, 'Reached target exit.target - Exit the Session.');
  const DS = (dm, unit, m) => S(mono + dm, m, unit, 6, /Deactivated/.test(m) ? { x: { MESSAGE_ID: '7ad2d189f7e94e70a38c781354912448' } } : {});
  DS(0.06, `user@${uid}.service`, `user@${uid}.service: Deactivated successfully.`);
  DS(0.06, `user@${uid}.service`, `Stopped user@${uid}.service - User Manager for UID ${uid}.`);
  DS(0.07, `user-runtime-dir@${uid}.service`, `Stopping user-runtime-dir@${uid}.service - User Runtime Directory /run/user/${uid}...`);
  DS(0.08, `run-user-${uid}.mount`, `run-user-${uid}.mount: Deactivated successfully.`);
  DS(0.08, `user-runtime-dir@${uid}.service`, `user-runtime-dir@${uid}.service: Deactivated successfully.`);
  DS(0.08, `user-runtime-dir@${uid}.service`, `Stopped user-runtime-dir@${uid}.service - User Runtime Directory /run/user/${uid}.`);
  DS(0.09, `user-${uid}.slice`, `Removed slice user-${uid}.slice - User Slice of UID ${uid}.`);
}

/** 裝好之後的第一次開機：登入 tty1、apt update / upgrade（裝了新的核心）、重新開機 */
function firstSession(dev, bt, end, E, lg, u) {
  const t0 = lg.t;
  const sudo = (t, pid, cmd, dur) => {
    const P = (m, dm) => E(t + dm, { id: 'sudo', pid, comm: 'sudo', exe: '/usr/bin/sudo', unit: 'session-1.scope', uid: 1000, f: LOG.authpriv, m });
    P(`${u.padStart(8)} : TTY=tty1 ; PWD=/home/${u} ; USER=root ; COMMAND=${cmd}`, 0);
    P(`pam_unix(sudo:session): session opened for user root(uid=0) by ${u}(uid=1000)`, 0.01);
    if (dur != null) P('pam_unix(sudo:session): session closed for user root', dur);
  };
  const t1 = t0 + 40 + (hash(dev.id + '#up') % 60), t2 = t1 + 30, rb = end - bt.b - 2.2;
  sudo(t1, pidAt(dev, t1) + 1, '/usr/bin/apt update', 9.5);
  sudo(t2, pidAt(dev, t2) + 40, '/usr/bin/apt upgrade', 420 + (hash(dev.id + '#ug') % 300));
  if (rb > t2 + 60) sudo(rb, pidAt(dev, rb) + 400, '/usr/sbin/reboot', null);
}

/** 每小時 17 分的 cron（/etc/crontab 的 run-parts /etc/cron.hourly）、每天的 timer（logrotate、man-db、dpkg-db-backup 在午夜；apt-daily 早晚各一次） */
function timers(dev, bt, end, E, S, o) {
  if (!o.wall) return;
  const w0 = o.wall(bt.b), w1 = o.wall(end), off = o.tzOff ? o.tzOff(w0) : 0; // 當地時間的時差（毫秒）
  const H = 3600000, start = Math.ceil((w0 + 60000 - off - 17 * 60000) / H) * H + 17 * 60000 + off;
  for (let w = start; w <= w1; w += H) {
    const mono = (w - w0) / 1000 + 0.0;
    if (mono < 30) continue;
    const cpid = pidAt(dev, mono) + (bt.key === 'firstboot' ? 400 : 0);
    const C = (m, pid, f = LOG.authpriv) => E(mono, { id: 'CRON', pid, comm: 'cron', exe: '/usr/sbin/cron', cmd: '/usr/sbin/CRON -f -P', unit: 'cron.service', m, f });
    C('pam_unix(cron:session): session opened for user root(uid=0) by root(uid=0)', cpid);
    C('(root) CMD (cd / && run-parts --report /etc/cron.hourly)', cpid + 1, LOG.cron);
    E(mono + 0.004, { id: 'CRON', pid: cpid, comm: 'cron', exe: '/usr/sbin/cron', unit: 'cron.service', m: 'pam_unix(cron:session): session closed for user root', f: LOG.authpriv });
  }
  // 每天 00:00（當地時間）：logrotate、dpkg-db-backup、man-db
  const D = 24 * H;
  for (let w = Math.ceil((w0 - off) / D) * D + off; w <= w1; w += D) {
    const mono = (w - w0) / 1000;
    if (mono < 60) continue;
    oneshot(S, mono + 0.05, 'logrotate.service', 'Rotate log files', { dur: 0.21 });
    oneshot(S, mono + 0.06, 'dpkg-db-backup.service', 'Daily dpkg database backup service', { dur: 0.09 });
    oneshot(S, mono + 0.07 + (hash(dev.id + w) % 300) / 100, 'man-db.service', 'Daily man-db regeneration', { dur: 0.31 });
    // apt-daily：06:00 前後與 18:00 前後（RandomizedDelaySec=12h 的效果：每天的時間不一樣）
    const ad = mono + (6 * 3600) + (hash(dev.id + 'ad' + w) % 43200);
    oneshot(S, ad, 'apt-daily.service', 'Daily apt download activities', { dur: 1.4 });
    const au = mono + 6 * 3600 + (hash(dev.id + 'au' + w) % 3600);
    oneshot(S, au, 'apt-daily-upgrade.service', 'Daily apt upgrade and clean activities', { dur: 4.2 });
  }
}

/**
 * 乾淨的關機（systemctl reboot）：logind 先說要重新開機，systemd 停掉各個 target 與服務；tty1 上的工作階段（session-1.scope、user@1000 的 systemd --user）
 * 跟著結束。journald 最後一個停（再之後的核心訊息進不了 journal）
 */
function shutdown(bt, end, E, S, K, by, o, lg, tab) {
  const mono = end - bt.b - 1.2;
  const ld = by.logind, u = o.user;
  const LG = (dm, m) => ld && E(mono + dm, { id: 'systemd-logind', pid: ld.pid, comm: 'systemd-logind', exe: '/usr/lib/systemd/systemd-logind', unit: 'systemd-logind.service', m, tr: 'journal' });
  LG(-0.4, 'The system will reboot now!');
  LG(-0.4, 'System is rebooting.');
  S(mono - 0.39, 'Removed slice system-modprobe.slice - Slice /system/modprobe.', 'system-modprobe.slice');
  for (const [t, d] of [['graphical.target', 'Graphical Interface'], ['multi-user.target', 'Multi-User System'], ['getty.target', 'Login Prompts'], ['timers.target', 'Timer Units'], ['network-online.target', 'Network is Online']]) S(mono - 0.38, `Stopped target ${t} - ${d}.`, t);
  if (lg) {
    const lp = tab.by.login;
    S(mono - 0.37, `Stopping session-1.scope - Session 1 of User ${u}...`, 'session-1.scope');
    S(mono - 0.37, 'Stopping user@1000.service - User Manager for UID 1000...', 'user@1000.service');
    const US = (dm, m) => E(mono + dm, { id: 'systemd', pid: lg.usystemd, comm: 'systemd', exe: '/usr/lib/systemd/systemd', unit: 'user@1000.service', uunit: 'init.scope', uid: 1000, m, tr: 'journal' });
    US(-0.36, 'Activating special unit exit.target...');
    for (const [t, d] of [['default.target', 'Main User Target'], ['basic.target', 'Basic System'], ['paths.target', 'Paths'], ['sockets.target', 'Sockets'], ['timers.target', 'Timers']]) US(-0.35, `Stopped target ${t} - ${d}.`);
    US(-0.34, 'Closed dirmngr.socket - GnuPG network certificate management daemon.');
    US(-0.34, 'Closed gpg-agent.socket - GnuPG cryptographic agent and passphrase cache.');
    US(-0.33, 'Removed slice app.slice - User Application Slice.');
    US(-0.33, 'Reached target shutdown.target - Shutdown.');
    US(-0.32, 'Finished systemd-exit.service - Exit the Session.');
    US(-0.32, 'Reached target exit.target - Exit the Session.');
    if (lp) E(mono - 0.32, { id: 'login', pid: lp.pid, comm: 'login', exe: '/usr/bin/login', unit: 'session-1.scope', f: LOG.authpriv, m: `pam_unix(login:session): session closed for user ${u}` });
    S(mono - 0.31, 'user@1000.service: Deactivated successfully.', 'user@1000.service', 6, { x: { MESSAGE_ID: '7ad2d189f7e94e70a38c781354912448' } });
    S(mono - 0.31, 'Stopped user@1000.service - User Manager for UID 1000.', 'user@1000.service');
    S(mono - 0.3, 'session-1.scope: Deactivated successfully.', 'session-1.scope', 6, { x: { MESSAGE_ID: '7ad2d189f7e94e70a38c781354912448' } });
    S(mono - 0.3, `Stopped session-1.scope - Session 1 of User ${u}.`, 'session-1.scope');
    LG(-0.3, 'Session 1 logged out. Waiting for processes to exit.');
    LG(-0.29, 'Removed session 1.');
    S(mono - 0.28, 'Stopping user-runtime-dir@1000.service - User Runtime Directory /run/user/1000...', 'user-runtime-dir@1000.service');
    S(mono - 0.27, 'run-user-1000.mount: Deactivated successfully.', 'run-user-1000.mount', 6, { x: { MESSAGE_ID: '7ad2d189f7e94e70a38c781354912448' } });
    S(mono - 0.27, 'user-runtime-dir@1000.service: Deactivated successfully.', 'user-runtime-dir@1000.service', 6, { x: { MESSAGE_ID: '7ad2d189f7e94e70a38c781354912448' } });
    S(mono - 0.27, 'Stopped user-runtime-dir@1000.service - User Runtime Directory /run/user/1000.', 'user-runtime-dir@1000.service');
    S(mono - 0.26, 'Removed slice user-1000.slice - User Slice of UID 1000.', 'user-1000.slice');
  }
  const svcs = [['snapd.service', 'Snap Daemon'], ['cron.service', 'Regular background program processing daemon'], ['rsyslog.service', 'System Logging Service'], ['ModemManager.service', 'Modem Manager'], ['udisks2.service', 'Disk Manager'], ['NetworkManager.service', 'Network Manager'], ['systemd-logind.service', 'User Login Management'], ['polkit.service', 'Authorization Manager'], ['systemd-timesyncd.service', 'Network Time Synchronization'], ['systemd-resolved.service', 'Network Name Resolution'], ['dbus.service', 'D-Bus System Message Bus']]
    .filter(([u]) => !!(by[{ 'snapd.service': 'snapd', 'cron.service': 'cron', 'rsyslog.service': 'rsyslog', 'ModemManager.service': 'mm', 'udisks2.service': 'udisksd', 'NetworkManager.service': 'nm', 'systemd-logind.service': 'logind', 'polkit.service': 'polkitd', 'systemd-timesyncd.service': 'timesyncd', 'systemd-resolved.service': 'resolved', 'dbus.service': 'dbus' }[u]]));
  svcs.forEach(([u, d], k) => {
    const t = mono - 0.2 + k * 0.03;
    S(t, `Stopping ${u} - ${d}...`, u);
    if (u === 'rsyslog.service' && by.rsyslog) E(t + 0.01, { id: 'rsyslogd', pid: by.rsyslog.pid, comm: 'rsyslogd', exe: '/usr/sbin/rsyslogd', unit: 'rsyslog.service', m: `[origin software="rsyslogd" swVersion="8.2312.0" x-pid="${by.rsyslog.pid}" x-info="https://www.rsyslog.com"] exiting on signal 15.` });
    if (u === 'NetworkManager.service' && by.nm) E(t + 0.01, { id: 'NetworkManager', pid: by.nm.pid, comm: 'NetworkManager', exe: '/usr/sbin/NetworkManager', unit: 'NetworkManager.service', m: `<info>  [${(o.wall ? o.wall(bt.b + t + 0.01) / 1000 : 0).toFixed(4)}] caught SIGTERM, shutting down normally.`, tr: 'journal' });
    if (u === 'cron.service' && by.cron) E(t + 0.01, { id: 'cron', pid: by.cron.pid, comm: 'cron', exe: '/usr/sbin/cron', unit: 'cron.service', m: '(CRON) INFO (Shutting down)', f: LOG.cron });
    S(t + 0.02, `${u}: Deactivated successfully.`, u, 6, { x: { MESSAGE_ID: '7ad2d189f7e94e70a38c781354912448' } });
    S(t + 0.02, `Stopped ${u} - ${d}.`, u);
  });
  const fin = mono - 0.2 + svcs.length * 0.03 + 0.05;
  S(fin, 'Stopped target network.target - Network.', 'network.target');
  S(fin, 'Stopped target basic.target - Basic System.', 'basic.target');
  S(fin + 0.01, 'Stopped target sysinit.target - System Initialization.', 'sysinit.target');
  S(fin + 0.02, 'Reached target shutdown.target - System Shutdown.', 'shutdown.target');
  S(fin + 0.02, 'Reached target final.target - Late Shutdown Services.', 'final.target');
  S(fin + 0.03, 'Finished systemd-reboot.service - System Reboot.', 'systemd-reboot.service');
  S(fin + 0.03, 'Reached target reboot.target - System Reboot.', 'reboot.target');
  S(fin + 0.04, 'Shutting down.');
  E(fin + 0.05, { id: 'systemd-journald', pid: by.journald.pid, comm: 'systemd-journal', exe: '/usr/lib/systemd/systemd-journald', unit: 'systemd-journald.service', m: 'Journal stopped', tr: 'driver' });
}

/** 一筆之後發生的事 → 紀錄（一件事可能好幾行：SSH 登入有 sshd、PAM、logind、systemd） */
function evEntries(dev, bt, ev, E, S, K, o, tab, us) {
  const mono = ev.t - bt.b, by = tab.by, ld = by.logind;
  const LG = (m, dm = 0) => ld && E(mono + dm, { id: 'systemd-logind', pid: ld.pid, comm: 'systemd-logind', exe: '/usr/lib/systemd/systemd-logind', unit: 'systemd-logind.service', m, tr: 'journal' });
  const ip = ev.ip == null ? '' : ev.v6 ? fmtIp6(BigInt(ev.ip)) : fmtIp(+ev.ip);
  const known = (u) => !!u && (u === o.user || u === 'root' || ((dev.ftpUsers || []).some((x) => x.user === u)));
  const SD = (pid, m, dm = 0, f = LOG.auth, p = 6, uid = 0) => E(mono + dm, { id: 'sshd', pid, comm: 'sshd', exe: '/usr/sbin/sshd', cmd: `sshd: ${ev.user && known(ev.user) ? ev.user : 'unknown'} [priv]`, unit: 'ssh.service', uid, f, p, m });
  switch (ev.k) {
    case 'sshd-start': {
      // Ubuntu 24.04 的 ssh.socket：第一條連線進來才叫起 ssh.service
      S(mono - 0.03, 'Starting ssh.service - OpenBSD Secure Shell server...', 'ssh.service');
      // ssh.socket 交給它的兩個 socket（0.0.0.0:22 與 [::]:22，BindIPv6Only=ipv6-only）
      for (const a of ['0.0.0.0', '::']) E(mono - 0.01, { id: 'sshd', pid: ev.pid, comm: 'sshd', exe: '/usr/sbin/sshd', cmd: 'sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups', unit: 'ssh.service', f: LOG.auth, m: `Server listening on ${a} port 22.` });
      S(mono, 'Started ssh.service - OpenBSD Secure Shell server.', 'ssh.service');
      break;
    }
    case 'ssh-ok': {
      const uid = acctUid(dev, o.user, ev.user);
      SD(ev.pid, ev.method === 'publickey' ? `Accepted publickey for ${ev.user} from ${ip} port ${ev.port} ssh2: ${ev.ktype || 'ED25519'} ${ev.fp || ''}`.trimEnd() : `Accepted password for ${ev.user} from ${ip} port ${ev.port} ssh2`);
      SD(ev.pid, `pam_unix(sshd:session): session opened for user ${ev.user}(uid=${uid}) by ${ev.user}(uid=0)`, 0.003, LOG.authpriv);
      LG(`New session ${ev.sess} of user ${ev.user}.`, 0.005);
      const pend = us.stop.get(ev.user);
      if (pend != null) { us.stop.delete(ev.user); if (pend <= mono) { userStop(E, S, pend, ev.user, uid, us.mgr.get(ev.user)); us.mgr.delete(ev.user); } }
      if (!(us.open.get(ev.user) > 0) && !us.mgr.has(ev.user)) { const up = ev.upid ?? ev.apid - 2; us.mgr.set(ev.user, up); userStart(E, S, mono + 0.006, ev.user, uid, up, 0.03); }
      us.open.set(ev.user, (us.open.get(ev.user) || 0) + 1);
      S(mono + 0.17, `Started session-${ev.sess}.scope - Session ${ev.sess} of User ${ev.user}.`, `session-${ev.sess}.scope`);
      break;
    }
    case 'ssh-bad': {
      // 密碼錯了：pam_unix 先記一筆 authentication failure（第一次），pam_faildelay 等 2 秒之後 sshd 才說 Failed password
      const ok = known(ev.user);
      if (ev.n === 1 && !ok) {
        SD(ev.pid, `Invalid user ${ev.user} from ${ip} port ${ev.port}`, ev.t0 != null ? Math.min(-2.01, ev.t0 - ev.t + 0.05) : -2.01, LOG.auth);
        SD(ev.pid, 'pam_unix(sshd:auth): check pass; user unknown', -2, LOG.authpriv, 5);
      }
      if (ev.n === 1) SD(ev.pid, `pam_unix(sshd:auth): authentication failure; logname= uid=0 euid=0 tty=ssh ruser= rhost=${ip} ${ok ? ` user=${ev.user}` : ''}`.trimEnd(), -1.999, LOG.authpriv, 5);
      SD(ev.pid, `Failed password for ${ok ? '' : 'invalid user '}${ev.user} from ${ip} port ${ev.port} ssh2`, 0);
      break;
    }
    case 'ssh-end': {
      if (ev.lost) break; // 連線斷了沒有 FIN：sshd 要等 TCP keepalive（兩個小時）才發現
      const uid = acctUid(dev, o.user, ev.user);
      const C = (m, dm = 0) => E(mono + dm, { id: 'sshd', pid: ev.apid, comm: 'sshd', exe: '/usr/sbin/sshd', cmd: `sshd: ${ev.user}@notty`, unit: `session-${ev.sess}.scope`, owner: uid, uid, f: LOG.auth, m });
      // 登入之後的子程式（sshd: user@notty）印的；用戶端先送 SSH_MSG_DISCONNECT（11：disconnected by user）
      C(`Received disconnect from ${ip} port ${ev.port}:11: disconnected by user`);
      C(`Disconnected from user ${ev.user} ${ip} port ${ev.port}`);
      E(mono + 0.004, { id: 'sshd', pid: ev.pid, comm: 'sshd', exe: '/usr/sbin/sshd', cmd: `sshd: ${ev.user} [priv]`, unit: `session-${ev.sess}.scope`, owner: uid, uid: 0, f: LOG.authpriv, m: `pam_unix(sshd:session): session closed for user ${ev.user}` });
      S(mono + 0.006, `session-${ev.sess}.scope: Deactivated successfully.`, `session-${ev.sess}.scope`, 6, { x: { MESSAGE_ID: '7ad2d189f7e94e70a38c781354912448' } });
      LG(`Session ${ev.sess} logged out. Waiting for processes to exit.`, 0.006);
      LG(`Removed session ${ev.sess}.`, 0.008);
      const left = (us.open.get(ev.user) || 1) - 1;
      us.open.set(ev.user, left);
      if (left <= 0 && us.mgr.has(ev.user)) us.stop.set(ev.user, mono + 10.01);
      break;
    }
    case 'ssh-drop': {
      if (ev.lost) break;
      // 還在交換版本字串（kex_exchange_identification）：這時候只有 accept 之後 fork 出來的那一個 sshd（sshd: [accepted]），還沒有 privsep 的子程式，所以沒有 [preauth]。
      // error() 前面加「error: 」（LOG_ERR），sshpkt_fatal 的 logdie 是 INFO
      // 交換版本字串之後、演算法協商失敗（kex_choose_conf）：preauth 的子程式寫的，sshpkt_fatal 的 logdie（INFO）
      if (ev.kex && ev.kex.fail) { SD(ev.pid, `Unable to negotiate with ${ip} port ${ev.port}: ${ev.kex.fail.err}. Their offer: ${ev.kex.fail.offer} [preauth]`); break; }
      if (ev.kex) {
        const KX = (m, dm, p) => E(mono + dm, { id: 'sshd', pid: ev.pid, comm: 'sshd', exe: '/usr/sbin/sshd', cmd: 'sshd: [accepted]', unit: 'ssh.service', uid: 0, f: LOG.auth, p, m });
        if (ev.kex.ver != null) {
          // 主版本對不上（SSH-1.5 的用戶端）：error() 之後 sshpkt_fatal("banner exchange") 的預設分支，ssh_err 是 could not read protocol version
          KX(`error: Protocol major versions differ: 2 vs. ${ev.kex.ver}`, 0, 3);
          KX(`banner exchange: Connection from ${ip} port ${ev.port}: could not read protocol version`, 0.00002, 6);
        } else if (ev.kex.bad != null) {
          KX(`error: kex_exchange_identification: client sent invalid protocol identifier "${ev.kex.bad.slice(0, 256)}"`, 0, 3);
          KX(`banner exchange: Connection from ${ip} port ${ev.port}: invalid format`, 0.00002, 6);
        } else {
          KX('error: kex_exchange_identification: Connection closed by remote host', 0, 3);
          KX(`Connection closed by ${ip} port ${ev.port}`, 0.00002, 6);
        }
        break;
      }
      const ok = known(ev.user);
      if (!ev.fails) { SD(ev.pid, `Connection closed by ${ip} port ${ev.port} [preauth]`); break; }
      SD(ev.pid, `Connection closed by ${ok ? 'authenticating' : 'invalid'} user ${ev.user} ${ip} port ${ev.port} [preauth]`);
      if (ev.fails > 1) SD(ev.pid, `PAM ${ev.fails - 1} more authentication failure${ev.fails > 2 ? 's' : ''}; logname= uid=0 euid=0 tty=ssh ruser= rhost=${ip} ${ok ? ` user=${ev.user}` : ''}`.trimEnd(), 0.001, LOG.authpriv, 5);
      break;
    }
    case 'dbus': {
      // D-Bus 叫起來的服務（systemd-hostnamed、systemd-timedated）：閒置 30 秒之後自己結束
      S(mono - 0.02, `Starting ${ev.unit} - ${ev.desc}...`, ev.unit);
      S(mono, `Started ${ev.unit} - ${ev.desc}.`, ev.unit);
      // 30 秒之後才印的：不算進「之後的事」的順序（中間可能還有別的事）
      if (ev.until != null) us.E(ev.until - bt.b, { id: 'systemd', pid: 1, comm: 'systemd', exe: '/usr/lib/systemd/systemd', cmd: '/sbin/init', unit: 'init.scope', tr: 'journal', about: ev.unit, m: `${ev.unit}: Deactivated successfully.`, x: { MESSAGE_ID: '7ad2d189f7e94e70a38c781354912448' } });
      break;
    }
    case 'sudo': {
      // sudo 是 setuid root 的程式（_UID 0，寫進系統的 journal）；成功的指令是 notice、找不到指令是 alert（sudoers 的 syslog_goodpri / syslog_badpri）
      const P = (m, dm = 0, p = 6) => E(mono + dm, { id: 'sudo', pid: ev.pid, comm: 'sudo', exe: '/usr/bin/sudo', cmd: `sudo ${ev.args || ''}`.trim(), unit: 'session-1.scope', owner: 1000, uid: 0, f: LOG.authpriv, p, m });
      P(`${ev.user.padStart(8)} : ${ev.bad ? `${ev.bad} ; ` : ''}TTY=${ev.tty} ; PWD=${ev.pwd} ; USER=root ; COMMAND=${ev.cmd}`, 0, ev.bad ? 1 : 5);
      if (!ev.bad) {
        P(`pam_unix(sudo:session): session opened for user root(uid=0) by ${ev.user}(uid=1000)`, 0.001);
      }
      break;
    }
    case 'sudo-end':
      E(mono, { id: 'sudo', pid: ev.pid, comm: 'sudo', exe: '/usr/bin/sudo', cmd: `sudo ${ev.args || ''}`.trim(), unit: 'session-1.scope', owner: 1000, uid: 0, f: LOG.authpriv, m: 'pam_unix(sudo:session): session closed for user root' });
      break;
    case 'unit': {
      // D-Bus 叫起來的服務（hostnamed、timedated）：Starting / Started，沒事 30 秒之後自己結束
      S(mono - 0.02, `Starting ${ev.unit} - ${ev.desc}...`, ev.unit);
      S(mono, `Started ${ev.unit} - ${ev.desc}.`, ev.unit);
      break;
    }
    case 'unit-idle': S(mono, `${ev.unit}: Deactivated successfully.`, ev.unit, 6, { x: { MESSAGE_ID: '7ad2d189f7e94e70a38c781354912448' } }); break;
    case 'msg': E(mono, { id: ev.id, pid: ev.pid, comm: ev.comm || ev.id, exe: ev.exe, unit: ev.unit, uid: ev.uid ?? 0, f: ev.f ?? LOG.daemon, p: ev.p ?? 6, tr: ev.tr || 'journal', m: ev.m }); break;
    case 'kern': K(mono, ev.m, ev.p ?? 6); break;
    default: break;
  }
}
