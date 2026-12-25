// 檔案與韌體：TFTP / FTP 伺服器上的檔案、網路設備的 flash、映像檔、開機時挑哪一個映像檔
//
// 伺服器（主機）：d.files = { 檔名: { size, md5, kind: 'config' | 'image' | 'other', lines?, img?, t } }
//                 d.ftpUsers = [{ user, pass }]；services 裡有 UDP 69 是 TFTP、TCP 21 是 FTP
// 網路設備：     d.flash = { size, files: { 檔名: { size, md5, kind, img?, t } } }   d.fw = { image, ver }
//                 開機用哪一個映像檔：設定裡的 boot system（d.bootSys），沒有就用 flash 裡第一個能用的
import { mgmtSpec, mgmtSrc6 } from './mgmtsrc.js';
import { CATALOG } from './model.js';
import { transact, throughput, connErrno } from './sim.js';
import { transact6 } from './sim6.js';
import { fmtIp } from './ip.js';
import { ftpCopy, FTP_LINUX_RETX } from './hostftp.js';
import { MODE_FILE } from './fstree.js';

export const isCiscoOs = (d) => !d.locked && CATALOG[d.model] && CATALOG[d.model].vendor === 'Cisco' && ['router', 'mswitch', 'l3switch'].includes(d.kind);

// ───────────────────────── 映像檔 ─────────────────────────

export const PLATFORM = { c2960: 'c2960cx', c2960p: 'c2960cx', isr4321: 'isr4300', isr4331: 'isr4300', c9300: 'cat9k', c9300u: 'cat9k', n93180: 'n9k', n9332: 'n9k', n9364: 'n9k', n9332d: 'n9k', fg60f: 'FGT_60F', fg100f: 'FGT_100F' };
/** IOS XE 17.10 起不再支援 SSH 1.99（只剩 2.0）：fw.ver 是 17.10 以後的版本 */
export const xe1710 = (ver) => { const m = /^(\d+)\.(\d+)/.exec(String(ver || '')); return !!m && (+m[1] > 17 || (+m[1] === 17 && +m[2] >= 10)); };
/** Cisco 的 SSH 版本：ip ssh version 2 沒設是 1.99（SSH 1 與 2 都收）；2960-CX 是 IOS 15.2，IOS XE 17.10 以後一定是 2.0 */
export const iosSshVer = (d) => ((d.mgmt || {}).sshVer === 2 || (PLATFORM[d.model] !== 'c2960cx' && xe1710((d.fw || {}).ver)) ? '2.0' : '1.99');
export const PLATFORM_NAME = { c2960cx: 'Catalyst 2960-CX', isr4300: 'ISR 4300', isr4400: 'ISR 4400', cat9k: 'Catalyst 9300', n9k: 'Nexus 9000', FGT_60F: 'FortiGate 60F', FGT_100F: 'FortiGate 100F' };

function hex(s, n) {
  let out = '', h = 2166136261;
  for (let k = 0; out.length < n; k++) {
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    h = Math.imul(h ^ k, 2246822519) >>> 0;
    out += h.toString(16).padStart(8, '0');
  }
  return out.slice(0, n);
}
/** 檔案的 MD5（模擬：由內容推導，同樣的內容永遠得到同樣的值） */
export const md5Of = (content) => hex(String(content), 32);

/** 原廠的映像檔（2960-CX 是 c2960cx-universalk9-mz，c2960c405ex 是 2960-C 的）。md5 是原廠公布的值，下載回來的檔案要和它一樣才是完整的 */
export const IMAGES = Object.fromEntries([
  ['c2960cx-universalk9-mz.152-7.E8.bin', 'c2960cx', '15.2(7)E8', 26117632],
  ['c2960cx-universalk9-mz.152-7.E10.bin', 'c2960cx', '15.2(7)E10', 26183168],
  ['isr4300-universalk9.16.12.04.SPA.bin', 'isr4300', '16.12.4', 594305024],
  ['isr4300-universalk9.17.03.04a.SPA.bin', 'isr4300', '17.3.4a', 648017920],
  ['isr4300-universalk9.17.06.05.SPA.bin', 'isr4300', '17.6.5', 689143808],
  ['isr4300-universalk9.17.09.05a.SPA.bin', 'isr4300', '17.9.5a', 722546688],
  ['isr4400-universalk9.17.09.05a.SPA.bin', 'isr4400', '17.9.5a', 740818944],
  ['cat9k_iosxe.17.06.05.SPA.bin', 'cat9k', '17.6.5', 1105199104],
  ['cat9k_iosxe.17.09.05.SPA.bin', 'cat9k', '17.9.5', 1184620544],
  ['cat9k_iosxe.17.12.04.SPA.bin', 'cat9k', '17.12.4', 1249050624],
  ['nxos64-cs.10.3.4a.M.bin', 'n9k', '10.3(4a)', 2026438656],
  ['FGT_60F-v7.0.15.M-build0632-FORTINET.out', 'FGT_60F', '7.0.15', 73400320],
  ['FGT_60F-v7.2.10.M-build1706-FORTINET.out', 'FGT_60F', '7.2.10', 83886080],
  ['FGT_60F-v7.4.7.F-build2731-FORTINET.out', 'FGT_60F', '7.4.7', 92274688],
  ['FGT_100F-v7.0.15.M-build0632-FORTINET.out', 'FGT_100F', '7.0.15', 98566144],
  ['FGT_100F-v7.2.10.M-build1706-FORTINET.out', 'FGT_100F', '7.2.10', 109051904],
  ['FGT_100F-v7.4.7.F-build2731-FORTINET.out', 'FGT_100F', '7.4.7', 117440512],
].map(([name, platform, ver, size]) => [name, { platform, ver, size, md5: md5Of('image:' + name) }]));

/**
 * 每個 IOS / IOS XE 映像的編譯資訊（[fc, 版權的最後一年, 編譯的時間]）：show version 開頭那幾行，SNMP 的 sysDescr、CDP 與 LLDP 的版本也是這幾行。
 * 照真的設備的 sysDescr（Shodan 收的 SNMP 回應、LibreNMS 的測試資料、Cisco 的文件）；同一個版本每個平台各編一次，時間不一樣（17.6.5 的 ISR 16:08、Catalyst 16:15）。
 * 2960-CX 的 15.2(7)E8、E10 找不到這個型號的輸出：fc、年份與時間用同一版 2960-X 的（E8 02:30、E10 08:54）；15.2(7)E 中間開始編譯的帳號從 prod_rel_team 換成 mcpre
 */
const IOS_BUILD = {
  'c2960cx 15.2(7)E8': ['fc1', 2023, 'Thu 09-Mar-23 02:30'], 'c2960cx 15.2(7)E10': ['fc3', 2024, 'Tue 12-Mar-24 08:54'],
  'isr4300 16.12.4': ['fc5', 2020, 'Thu 09-Jul-20 21:44'], 'isr4300 17.3.4a': ['fc3', 2021, 'Tue 20-Jul-21 05:06'],
  'isr4300 17.6.5': ['fc2', 2023, 'Wed 25-Jan-23 16:08'], 'isr4300 17.9.5a': ['fc1', 2024, 'Mon 12-Feb-24 12:05'], 'isr4400 17.9.5a': ['fc1', 2024, 'Mon 12-Feb-24 12:05'],
  'cat9k 17.6.5': ['fc2', 2023, 'Wed 25-Jan-23 16:15'], 'cat9k 17.9.5': ['fc1', 2024, 'Tue 30-Jan-24 15:48'], 'cat9k 17.12.4': ['fc3', 2024, 'Tue 23-Jul-24 09:40'],
  // Catalyst 8300（c8000be）的 17.9.5a 找不到實機的輸出：fc、年份與時間用同一版 ISR 4300 的（軟體名稱的寫法照 LibreNMS 收的 c8000be 17.9.8、17.12.3）
  'c8000be 17.9.5a': ['fc1', 2024, 'Mon 12-Feb-24 12:05'],
};
/**
 * NX-OS 每一版的 [版權的最後一年, 編譯的時間, show version 在括號裡的實際編譯完成時間]：SNMP 的 sysDescr 最後的 Compiled（show version 的 NXOS compile time 前半段）。
 * 10.3(4a) 找不到實機的輸出：年份照發行的 2023，時間用 Cisco 的發行說明上的發行日（2023-11-02）加上 NX-OS 常見的 12:00:00；括號裡的是推測的
 */
const NXOS_BUILD = { '10.3(4a)': [2023, '11/2/2023 12:00:00', '11/02/2023 06:31:13'] };
/**
 * Nexus 9000 的 SNMP sysDescr：一行（LibreNMS 收的 10.2(2)、10.5(2)：「Cisco NX-OS(tm) Nexus9000 C93240YC-FX2, Software (NXOS 64-bit), Version 10.2(2), RELEASE SOFTWARE
 * Copyright (c) 2002-2021 by Cisco Systems, Inc. Compiled 12/14/2021 23:00:00」）；CDP 的版本是另一種寫法（disc.js 的 versionOf）。chassis：C93180YC-FX 這種（型號去掉 N9K-）
 */
export function nxosSysDescr(chassis, ver) {
  const b = NXOS_BUILD[ver];
  return `Cisco NX-OS(tm) Nexus9000 ${chassis}, Software (NXOS 64-bit), Version ${ver}, RELEASE SOFTWARE${b ? ` Copyright (c) 2002-${b[0]} by Cisco Systems, Inc. Compiled ${b[1]}` : ''}`;
}
/**
 * NX-OS 的 show version 裡跟機型有關的：BIOS 版本與編譯日期、CPU、記憶體（kB）、lxc（開機模式是 LXC 的機型多 Host NXOS 與 NXOS boot mode 兩行）。
 * 9332D-GX2B 照 genieparser 收的 10.2(3)、10.4(3)（兩版的 BIOS 一樣）。其他三個機型找不到 NX-OS 的實機輸出：
 * CPU 照同一代的 D-1526、記憶體照 Cisco 規格表的大小（FX 24 GB、9332C 16 GB、9364C-GX 32 GB），BIOS 版本是推測的
 */
const NXOS_HW = {
  n9332d: { bios: '01.10', biosAt: '05/13/2022', cpu: 'D-1633N @ 2.50GHz', mem: 32812668, lxc: true },
  n93180: { bios: '05.47', biosAt: '04/28/2022', cpu: 'D-1526 @ 1.80GHz', mem: 24571632 },
  n9332: { bios: '05.47', biosAt: '04/28/2022', cpu: 'D-1526 @ 1.80GHz', mem: 16368532 },
  n9364: { bios: '05.47', biosAt: '04/28/2022', cpu: 'D-1526 @ 1.80GHz', mem: 32802700 },
};
/**
 * NX-OS 的 show version（ntc-templates 收的 10.3(6)、10.4(5)）。o：{ chassis（C93180YC-FX）, name（主機名稱）, up（開機幾秒）, last（上一次重新開機的時間文字，null 是沒有紀錄）}。
 * 授權的說明原文有十幾行，這裡只寫一行大意
 */
export function nxosVersion(d, o) {
  const ver = d.fw.ver, img = d.fw.image, b = NXOS_BUILD[ver], h = NXOS_HW[d.model] || NXOS_HW.n93180, n = (s, u) => `${Math.floor(s)} ${u}(s)`;
  return ['Cisco Nexus Operating System (NX-OS) Software', 'TAC support: http://www.cisco.com/tac', `Copyright (C) 2002-${b ? b[0] : 2023}, Cisco and/or its affiliates.`, 'All rights reserved.',
    '（授權的說明：部分元件照 GPL 2.0、3.0 與 LGPL 2.0、2.1 授權，實機這裡有十幾行）', '',
    'Software', `  BIOS: version ${h.bios}`, `  NXOS: version ${ver} [${/\.F\.bin$/.test(img) ? 'Feature' : 'Maintenance'} Release]`, ...(h.lxc ? [`  Host NXOS: version ${ver}`] : []),
    `  BIOS compile time:  ${h.biosAt}`, `  NXOS image file is: bootflash:///${img}`, ...(b ? [`  NXOS compile time:  ${b[1]} [${b[2]}]`] : []), ...(h.lxc ? ['  NXOS boot mode: LXC'] : []), '',
    'Hardware', `  cisco Nexus9000 ${o.chassis} Chassis `, `  Intel(R) Xeon(R) CPU ${h.cpu} with ${h.mem} kB of memory.`,
    `  Processor Board ID FDO${2300 + 1 + (parseInt(md5Of('sn/' + d.id).slice(0, 4), 16) % 52)}${md5Of('sn2/' + d.id).slice(0, 4).toUpperCase()}`,
    `  Device name: ${o.name}`, `  bootflash: ${String(Math.round(FLASH_SIZE.n9k / 1024)).padStart(10)} kB`, '',
    `Kernel uptime is ${n(o.up / 86400, 'day')}, ${n((o.up % 86400) / 3600, 'hour')}, ${n((o.up % 3600) / 60, 'minute')}, ${n(o.up % 60, 'second')}`, '',
    ...(o.last ? [`Last reset at ${o.last}`, '  Reason: Reset Requested by CLI command reload'] : ['Last reset ', '  Reason: Unknown']), `  System version: ${ver}`, '  Service: ', '',
    'plugin', '  Core Plugin, Ethernet Plugin', '', 'Active Package(s):', ''];
}
/** IOS XE 各平台的軟體名稱（Cisco IOS Software [代號], 這一段, Version …） */
const XE_SW = { cat9k: 'Catalyst L3 Switch Software (CAT9K_IOSXE)', isr4300: 'ISR Software (X86_64_LINUX_IOSD-UNIVERSALK9-M)', c8000be: 'c8000be Software (X86_64_LINUX_IOSD-UNIVERSALK9-M)' };
/** IOS XE 每一版的代號（Cisco IOS Software [代號]） */
const XE_TRAIN = { '16.12': 'Gibraltar', '17.3': 'Amsterdam', '17.6': 'Bengaluru', '17.9': 'Cupertino', '17.12': 'Dublin' };
/**
 * show version 開頭的四行（IOS XE 的 show version 前面還有一行「Cisco IOS XE Software, Version 17.09.05a」，sysDescr 與 CDP 沒有）：
 * 平台的軟體名稱、Technical Support、Copyright、Compiled；沒有這個映像的編譯資訊回傳 null
 */
export function iosBanner(p, ver) {
  const b = IOS_BUILD[`${p} ${ver}`];
  if (!b) return null;
  const [fc, year, at] = b;
  const sw = p === 'c2960cx' ? 'Cisco IOS Software, C2960CX Software (C2960CX-UNIVERSALK9-M)'
    : `Cisco IOS Software [${XE_TRAIN[String(ver).split('.').slice(0, 2).join('.')]}], ${XE_SW[p] || XE_SW.isr4300}`;
  return [`${sw}, Version ${ver}, RELEASE SOFTWARE (${fc})`, 'Technical Support: http://www.cisco.com/techsupport', `Copyright (c) 1986-${year} by Cisco Systems, Inc.`, `Compiled ${at} by mcpre`];
}
/** iosBanner；沒有這個映像的編譯資訊（不知道 fc 與編譯時間）的話，只有軟體名稱那一行與 Technical Support */
export function iosHead(p, ver) {
  const b = iosBanner(p, ver);
  if (b) return b;
  const sw = p === 'c2960cx' ? 'Cisco IOS Software, C2960CX Software (C2960CX-UNIVERSALK9-M)'
    : `Cisco IOS Software [${XE_TRAIN[String(ver).split('.').slice(0, 2).join('.')] || 'Cupertino'}], ${XE_SW[p] || XE_SW.isr4300}`;
  return [`${sw}, Version ${ver}, RELEASE SOFTWARE`, 'Technical Support: http://www.cisco.com/techsupport'];
}
/** 沒有 d.fw 的設備（還沒用到 flash）：出廠的版本 */
export const factoryVer = (p) => (FACTORY[p] ? IMAGES[FACTORY[p]].ver : null);

/** 出廠時裝的版本 */
const FACTORY = {
  c2960cx: 'c2960cx-universalk9-mz.152-7.E10.bin', isr4300: 'isr4300-universalk9.17.09.05a.SPA.bin', cat9k: 'cat9k_iosxe.17.09.05.SPA.bin',
  n9k: 'nxos64-cs.10.3.4a.M.bin', FGT_60F: 'FGT_60F-v7.4.7.F-build2731-FORTINET.out', FGT_100F: 'FGT_100F-v7.4.7.F-build2731-FORTINET.out',
};
/** flash 的容量（位元組，格式化之後可以用的空間） */
const FLASH_SIZE = { c2960cx: 122185728, isr4300: 3_281_510_400, cat9k: 11_353_194_496, n9k: 53_660_876_800 };
/** IOS-XE 與 NX-OS 的檔案系統叫 bootflash:，傳統 IOS 叫 flash: */
export const fsName = (d) => (['isr4300', 'cat9k', 'n9k'].includes(PLATFORM[d.model]) ? 'bootflash' : 'flash');

/** 第一次用到時，替設備裝上出廠的韌體與 flash（舊的存檔也一樣） */
export function ensureFlash(d) {
  const p = PLATFORM[d.model];
  if (!p || d.locked) return;
  if (!d.fw) { const img = FACTORY[p]; d.fw = { image: img, ver: IMAGES[img].ver }; }
  if (d.kind === 'firewall' || d.flash) return;
  const files = { [d.fw.image]: imageFile(d.fw.image, -1) };
  if (d.sw && d.sw.mode === 'vlan') files['vlan.dat'] = { size: 676, md5: md5Of('vlan.dat/' + d.id), kind: 'other', t: -1 };
  if (p === 'isr4300') Object.assign(files, { 'tracelogs/': { size: 0, kind: 'dir', md5: '', t: -1 }, 'packages.conf': { size: 7354, md5: md5Of('pk' + d.id), kind: 'other', t: -1 } });
  // Catalyst 9300 出廠是 install 模式：映像檔已經解開成一個個 .pkg，開機讀 packages.conf
  if (p === 'cat9k' && d.fw.image === FACTORY.cat9k) {
    delete files[d.fw.image];
    files['tracelogs/'] = { size: 0, kind: 'dir', md5: '', t: -1 };
    for (const [n, f] of Object.entries(pkgFiles(d.fw.image, -1))) files[n] = f;
    files['packages.conf'] = pkgConfFile(d.fw.image, -1);
    d.fw = { image: 'packages.conf', ver: IMAGES[FACTORY.cat9k].ver, mode: 'install' };
  }
  d.flash = { size: FLASH_SIZE[p], files };
}

// ── IOS XE 的 install 模式 ──
// .bin（bundle）可以直接開機；install 模式先把它解開成 .pkg、寫一份 packages.conf，開機讀 packages.conf（比較快、比較省記憶體）。
// install add file <bin> activate commit：解開、啟用（重新開機）、確認；install remove inactive 刪掉沒在用的套件
const PKGS = [['rpbase', 0.42], ['espbase', 0.22], ['sipbase', 0.12], ['wlc', 0.08], ['srdriver', 0.07], ['webui', 0.04], ['rpboot', 0.03], ['guestshell', 0.02]];
/** cat9k_iosxe.17.12.04.SPA.bin → 17.12.04 */
export const imgTag = (img) => (String(img).match(/\.(\d+\.\d+\.\d+\w*)\.SPA\.bin$/) || [])[1] || '';
export const pkgNames = (img) => PKGS.map(([p]) => `cat9k-${p}.${imgTag(img)}.SPA.pkg`);
export function pkgFiles(img, t) {
  const total = IMAGES[img].size, out = {};
  PKGS.forEach(([p, r]) => { const n = `cat9k-${p}.${imgTag(img)}.SPA.pkg`; out[n] = { size: Math.round(total * r), md5: md5Of('pkg:' + n), kind: 'pkg', img, t }; });
  return out;
}
export const pkgConfFile = (img, t) => ({ size: 7354, md5: md5Of('conf:' + img), kind: 'pkgconf', img, pkgs: pkgNames(img), t });
/** 版本加上組建編號：17.12.04.0.5200 */
export const buildOf = (img) => `${imgTag(img)}.0.${1000 + (parseInt(IMAGES[img].md5.slice(0, 4), 16) % 9000)}`;
/** flash 裡解開過、還留著套件的版本（第一個是正在用的） */
export function installedImgs(d) {
  const files = (d.flash && d.flash.files) || {}, cur = files['packages.conf'] && files['packages.conf'].kind === 'pkgconf' ? files['packages.conf'].img : null;
  const imgs = [...new Set(Object.values(files).filter((f) => f.kind === 'pkg').map((f) => f.img))];
  return imgs.sort((a, b) => (a === cur ? -1 : b === cur ? 1 : 0)).map((img) => ({ img, active: img === cur, complete: pkgNames(img).every((n) => files[n]) }));
}
export const imageFile = (name, t) => ({ size: IMAGES[name].size, md5: IMAGES[name].md5, kind: 'image', img: name, t });
export const flashUsed = (d) => Object.values((d.flash && d.flash.files) || {}).reduce((a, f) => a + (f.size || 0), 0);
export const flashFree = (d) => (d.flash ? d.flash.size - flashUsed(d) : 0);
/** flash:x、bootflash:x、flash:/x → x */
export const flashPath = (s) => String(s || '').replace(/^(boot)?flash:\/?/i, '');

/**
 * 開機時要用哪一個映像檔。依序試 boot system 指定的檔案，都不行就用 flash 裡第一個能開機的映像檔。
 * 回傳 { image, notes: [開機過程的訊息] }，或 { rommon: 原因, notes }
 */
export function bootPick(d) {
  ensureFlash(d);
  const p = PLATFORM[d.model], fs = fsName(d), notes = [];
  const usable = (name) => {
    const f = d.flash.files[name];
    if (!f) return `${fs}:${name} 不存在`;
    // install 模式：packages.conf 列的每一個套件都要在
    if (f.kind === 'pkgconf') {
      if (!IMAGES[f.img] || IMAGES[f.img].platform !== p) return `${fs}:${name} 不是這台的套件設定`;
      const miss = (f.pkgs || []).find((n) => !d.flash.files[n]);
      return miss ? `${fs}:${name} 裡列的套件 ${miss} 不見了` : null;
    }
    if (f.kind !== 'image' || !f.img) return `${fs}:${name} 不是可以開機的映像檔`;
    const img = IMAGES[f.img];
    if (img.platform !== p) return `${fs}:${name} 是給 ${PLATFORM_NAME[img.platform]} 的映像檔，這台是 ${PLATFORM_NAME[p]}`;
    if (f.md5 !== img.md5 || f.size !== img.size) return `${fs}:${name} 已經損毀（大小或 MD5 不對）`;
    return null;
  };
  for (const b of d.bootSys || []) {
    const name = flashPath(b);
    const why = usable(name);
    if (!why) return { image: name, notes };
    notes.push(`Boot of ${fs}:${name} failed: ${why}`);
  }
  const first = Object.keys(d.flash.files).find((n) => !usable(n));
  if (first) {
    if ((d.bootSys || []).length) notes.push(`所有 boot system 指定的檔案都不能用，改用 ${fs} 裡第一個能開機的映像檔：${first}`);
    return { image: first, notes };
  }
  return { rommon: `${fs} 裡沒有任何可以開機的映像檔`, notes };
}

// ───────────────────────── 伺服器 ─────────────────────────

export const isTftp = (d) => (d.services || []).some((s) => s.proto === 'udp' && s.port === 69);
export const isFtp = (d) => (d.services || []).some((s) => s.proto === 'tcp' && s.port === 21);
/** SCP / SFTP：跑 SSH（TCP 22）的伺服器，帳號和 FTP 共用 ftpUsers */
export const isScp = (d) => (d.kind === 'host' || d.kind === 'server') && !!d.files && (d.services || []).some((s) => s.proto === 'tcp' && s.port === 22);
export const configFile = (lines, t) => ({ size: lines.join('\n').length + 1, md5: md5Of(lines.join('\n')), kind: 'config', lines: lines.slice(), t });

/** 設備自己的檔案寫入速度（位元組 / 秒）：小交換器的 flash 寫得很慢 */
const WRITE = { c2960cx: 2_200_000, isr4300: 28_000_000, cat9k: 45_000_000, n9k: 60_000_000, FGT_60F: 18_000_000, FGT_100F: 25_000_000 };
export const writeRate = (d) => WRITE[PLATFORM[d.model]] || 50_000_000;

/** 上傳的檔名裡的目錄（沒有就是空字串） */
const putDir = (f) => (String(f).includes('/') && !String(f).startsWith('/') ? String(f).slice(0, String(f).lastIndexOf('/')) : '');
const hasDir = (srv, dir) => Object.prototype.hasOwnProperty.call(srv.fileDirs || {}, dir);
/**
 * 和 TFTP / FTP 伺服器之間傳一個檔案。
 * o: { proto: 'tftp' | 'ftp' | 'scp' | 'sftp', server（IP 數值）, file, dir: 'get' | 'put', bytes（put 的大小）, user, pass, blksize, put（要寫入的檔案物件）,
 *      spec（多帶給 transact 的欄位：主機的 tftp 重送要求時用同一個來源埠） }
 * 回傳 { ok, err（IOS 風格的錯誤原因）, reason（說明）, res（給動畫用）, secs, bytes, file（get 到的檔案）, srv（伺服器設備）, talk（FTP：控制連線上的對話） }
 */
export function transfer(state, devId, o) {
  const d = state.devices[devId];
  if (o.proto === 'ftp') return ftpXfer(state, d, o);
  const tftp = o.proto === 'tftp', scp = !tftp;
  // SCP 與 SFTP 都走 SSH（TCP 22）：帳號、密碼與檔案內容都加密了，擷取只看得到 Encrypted packet
  const data = tftp ? { kind: 'tftp', op: o.dir === 'get' ? 'RRQ' : 'WRQ', file: o.file, ...(o.mode ? { mode: o.mode } : {}) } : { kind: 'out' };
  // ip tftp source-interface：從那個介面（和它的 VRF，例如帶外管理埠的 Mgmt-vrf）送出去
  // server 是 BigInt：IPv6 的伺服器（主機的 tftp 2001:db8::10）
  // TFTP 伺服器怎麼回這個要求：沒有那個檔案（或上傳的目錄）就是 ERROR，不然是檔案的大小（決定第一塊裝多少）
  const tf = tftp ? { tftp: (s) => {
    const files = s.files || {}, f = files[o.file], par = o.dir === 'get' ? '' : putDir(o.file);
    if (o.dir === 'get' ? !f : par && !hasDir(s, par)) return { nak: [1, 'File not found'] };
    return { size: o.dir === 'get' ? f.size : o.bytes || 0, blk: o.blksize };
  } } : {};
  const res = typeof o.server === 'bigint' ? transact6(state, devId, o.server, { proto: tftp ? 'udp' : 'tcp', dport: tftp ? 69 : 22, data, ...tf, ...mgmtSrc6(d, tftp ? 'tftp' : 'scp'), ...(o.spec || {}) })
    : transact(state, devId, { proto: tftp ? 'udp' : 'tcp', dst: o.server, dport: tftp ? 69 : 22, data, ...tf, ...mgmtSpec(d, tftp ? 'tftp' : 'scp'), ...(o.spec || {}) });
  // mid：要求有回，傳到一半才斷
  const fail = (err, reason) => ({ ok: false, err, reason, res, secs: tftp ? 30 : 0, ...(res.mid ? { mid: true } : {}) });
  if (!res.ok) return fail(tftp ? 'Timed out' : connErrno(res, devId) === 'refused' ? 'Connection refused' : 'Timed out', res.reason);
  const srv = state.devices[res.responder];
  if (scp && !srv.files) return fail('Connection refused', `${srv.name} 有 SSH，但不是放檔案的伺服器（沒有開 SCP / SFTP 伺服器的角色）`);
  if (scp && !(srv.ftpUsers || []).some((u) => u.user === o.user && u.pass === o.pass)) return fail('Permission denied', `${srv.name} 的 SSH 帳號或密碼錯誤（${o.proto}://帳號@伺服器/檔名；密碼會另外問）`);
  const files = (srv.files ||= {});
  let file = null, bytes = o.bytes || 0;
  if (o.dir === 'get') {
    file = files[o.file];
    if (!file) return fail('No such file or directory', `${srv.name} 上沒有 ${o.file} 這個檔案（有：${Object.keys(files).join('、') || '沒有任何檔案'}）`);
    bytes = file.size;
  } else {
    // 檔名帶著目錄（backup/r1-confg）：伺服器上要先有那個目錄，TFTP / SCP 不會替你建（/ 開頭的是伺服器自己設好的位置，例如 UCS 的 /backups）
    const parent = putDir(o.file);
    if (parent && !hasDir(srv, parent)) return fail('No such file or directory', `${srv.name} 上沒有 ${parent} 這個目錄：先在伺服器上建好（電腦上 sftp 進去 mkdir，或 scp -r 整個目錄傳上去）`);
  }
  // 傳輸要多久：TFTP 一次只送一個區塊（預設 512 位元組），等對方確認才送下一個，所以很慢；FTP 走 TCP，跑得到線路的速度
  const m = throughput(state, res.hops);
  const l3 = res.l3.length;
  const p = PLATFORM[d.model];
  if (tftp && m.loss >= 30) return { ...fail('Timed out', `線路上大量掉封包（${m.where}），TFTP 等不到確認，傳到一半就逾時了`), secs: 45 };
  const line = Math.max(0.05, m.mbps) * 1e6 / 8;
  const rtt = 0.0011 + 0.0006 * l3 + (res.l3.some((x) => state.devices[x.dev].kind === 'internet') ? 0.02 : 0);
  const rate = tftp ? Math.min(line, (o.blksize || 512) / rtt) : Math.min(line * 0.92, WRITE[p] || 50_000_000);
  const secs = Math.max(0.1, bytes / rate);
  if (o.dir === 'put') files[o.file] = { ...o.put, t: state.clock, mode: MODE_FILE }; // tftpd / sshd 收的檔案是 644
  return { ok: true, res, secs, bytes, rate: Math.round(bytes / secs), file, srv, where: m.where };
}

/**
 * FTP：和主機的 ftp 一樣是真的兩條連線（engine/hostftp.js 的 ftpCopy）—— 控制連線（TCP 21，USER / PASS 是明文）加上每個檔案另外開的資料連線。
 * 設備預設用被動模式（IOS 的 ip ftp passive）；d.ftpActive（no ip ftp passive）是主動模式，伺服器從 20 埠連回來。
 * 錯誤原因照 IOS 的寫法：Connection refused、Timed out、Incorrect Login/Password、No such file or directory、Permission denied。
 * 回傳的 talk 是控制連線上的每一句（---> USER x、230 …）：IOS 的 debug ip ftp 印的就是這些
 */
function ftpXfer(state, d, o) {
  // ip ftp source-interface：從那個介面（和它的 VRF）送出去
  const spec = { ...(typeof o.server === 'bigint' ? mgmtSrc6(d, 'ftp') : mgmtSpec(d, 'ftp')), ...(o.spec || {}) }, get = o.dir === 'get';
  const r = ftpCopy(state, d.id, { server: o.server, file: o.file, dir: o.dir, user: o.user || 'anonymous', pass: o.pass || '', put: o.put, active: !!d.ftpActive, cap: get ? writeRate(d) : 0, spec,
    ...(isCiscoOs(d) ? {} : { retx: FTP_LINUX_RETX }), ...(o.nx ? { afterFail: true } : {}) });
  if (r.ok) return { ok: true, talk: r.lines, res: r.res, secs: Math.max(0.1, r.secs), bytes: r.bytes, rate: Math.round(r.bytes / Math.max(0.1, r.secs)), file: r.file, srv: r.srv, where: r.where, ...(r.note ? { note: r.note } : {}) };
  const srv = r.srv, mode = d.ftpActive ? '主動' : '被動', cisco = isCiscoOs(d);
  const fail = (err, reason) => ({ ok: false, err, reason, res: r.res, secs: r.secs || 0, talk: r.lines, stage: r.stage });
  if (r.stage === 'connect') return fail(connErrno(r.res, d.id) === 'refused' ? 'Connection refused' : 'Timed out', r.reason);
  if (r.stage === 'login' && r.anonOnly) return fail('Incorrect Login/Password', `${r.reason}（網址裡不要寫帳號，或寫 ftp://anonymous:<email>@…；IOS 沒寫帳號就是 anonymous）`);
  if (r.stage === 'login') return fail('Incorrect Login/Password', `${srv.name} 的 FTP 帳號或密碼錯誤${o.user ? '' : cisco ? '（還沒有設定 FTP 帳號：ip ftp username / ip ftp password，或寫在網址裡 ftp://帳號:密碼@伺服器/檔名）' : ''}`);
  if (r.stage === 'file') return fail(get ? 'No such file or directory' : 'Permission denied', r.reason);
  if (r.stage === 'data') {
    return fail('Timed out', `${r.reason}。FTP 每傳一個檔案都另外開一條 TCP 連線：現在是${mode}模式${cisco ? `（${d.ftpActive ? 'no ip ftp passive' : 'ip ftp passive，預設'}）` : ''}，${d.ftpActive
      ? '路上要放行伺服器從 20 埠連回來的連線' : '路上要放行往伺服器 1024 以上的埠'}${cisco ? `；或是改用${d.ftpActive ? '被動模式（ip ftp passive）' : '主動模式（no ip ftp passive）'}試試` : ''}，不然就改用只走一條連線的 SCP`);
  }
  return fail('Timed out', r.reason);
}

/** 檔案大小的寫法 */
export const fmtBytes = (n) => (n >= 1e9 ? (n / 1073741824).toFixed(2) + ' GB' : n >= 1e6 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1e3 ? (n / 1024).toFixed(1) + ' KB' : n + ' B');
export const serverLabel = (srv, ip) => `${srv ? srv.name : ''}（${fmtIp(ip)}）`;
