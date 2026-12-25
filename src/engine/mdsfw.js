// Cisco MDS 的軟體更新：bootflash 上的映像檔、show install all impact、install all（ISSU）、install all status
//
// 照 Cisco MDS 9000 NX-OS Software Upgrade and Downgrade Guide 9.x 與 show install all impact / install all 的輸出：
//   - 一個版本有兩個映像檔：kickstart（核心）與 system，兩個要同一版
//   - 固定式的交換器（9148T、9132T）只有一個 supervisor：不中斷的升級 (ISSU) 是「控制平面重新啟動大約 80 秒，資料照樣轉送」。
//     這段期間不能登入交換器、不能改設定，也收不了新的登入 (FLOGI)
//   - 能不能不中斷，看升級的路徑：到 9.4(1a) 可以從 9.4(1)、9.3(x)、9.2(x)、8.5(1)、8.4(2c) – 8.4(2f) 直接升；更舊的要先升到 8.4(2c) – 8.4(2f)。
//     路徑不支援的話還是裝得上去，但整台會重新開機：接在上面的每一條路徑都斷
//   - 會擋住 ISSU 的設定：feature analytics（9148T、9132T）、還沒提交的 CFS 變更…。show incompatibility system 會列出來
//   - 順序：兩個 fabric 一次只做一邊，確認之後再做另一邊
// 設定與狀態：d.mfw = { ver, kick, sys, files: { 檔名: { ver, kind: 'kickstart' | 'system', size } }, job: null | { to, from, at, disr, step }, log: [{ from, to, at, done, disr }] }
//   state.fcWatch = { out: [{ host, at, sw }] }：關卡用，維護期間有主機一條路徑都沒有的紀錄
import { uptimeOf, markReboot } from './ops.js';

/** install all 確認之後：準備（檢查、存設定、載入映像檔）、控制平面重新啟動、收尾，各要多久（秒） */
export const MDS_PREP = 240, MDS_CP = 80, MDS_POST = 40;
const PRE = { mds9148t: 'm9148-s6ek9', mds9132t: 'm9100-s6ek9' };
const DEF = '9.4(3b)';
const dotVer = (v) => v.replace('(', '.').replace(')', '');
/** 這個版本的兩個映像檔叫什麼 */
export const mdsImages = (model, ver) => ({ kick: `${PRE[model] || PRE.mds9148t}-kickstart-mz.${dotVer(ver)}.bin`, sys: `${PRE[model] || PRE.mds9148t}-mz.${dotVer(ver)}.bin` });
const FLASH = 3932160 * 1024;

export function ensureMfw(d) {
  if (d.mfw) return d.mfw;
  const im = mdsImages(d.model, DEF);
  d.mfw = { ver: DEF, files: {}, job: null, log: [] };
  addImage(d, DEF);
  Object.assign(d.mfw, im);
  return d.mfw;
}
/** 把某個版本的 kickstart 與 system 放上 bootflash */
export function addImage(d, ver) {
  const im = mdsImages(d.model, ver), F = (d.mfw || ensureMfw(d)).files, n = [...ver].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0;
  F[im.kick] = { ver, kind: 'kickstart', size: 62000000 + (n % 9000000) };
  F[im.sys] = { ver, kind: 'system', size: 612000000 + (n % 70000000) };
  return im;
}
/** 關卡用：這台現在跑哪一版、bootflash 上有哪些版本 */
export function setMfw(d, ver, others = []) {
  d.mfw = { ver, files: {}, job: null, log: [] };
  Object.assign(d.mfw, addImage(d, ver));
  for (const v of others) addImage(d, v);
}

const parse = (v) => { const m = /^(\d+)\.(\d+)\((\d+)([a-z]?)\)$/.exec(v); return m ? { train: +m[1] * 100 + +m[2], n: +m[3], s: m[4] } : null; };
const cmp = (a, b) => a.train - b.train || a.n - b.n || (a.s < b.s ? -1 : a.s > b.s ? 1 : 0);
const is842 = (x) => x.train === 804 && x.n === 2 && x.s >= 'c' && x.s <= 'f';
/** 從 from 升到 to 能不能不中斷 */
export function issuOk(from, to) {
  const a = parse(from), b = parse(to);
  if (!a || !b || cmp(b, a) <= 0) return false; // 降版要重新開機
  if (a.train === b.train) return true;
  if (b.train >= 902) return a.train >= 902 || a.train === 805 || is842(a);
  return a.train >= 803;
}
/** 會擋住不中斷升級的設定：[{ svc, cap, why, fix }] */
export function issuBlocks(d) {
  const o = [];
  if ((d.fc || {}).analytics) o.push({ svc: 'analytics', cap: 'CAP_FEATURE_ANALYTICS_ENABLED', why: 'SAN Analytics feature is enabled', fix: 'no feature analytics' });
  return o;
}

/** 只靠這台交換器（這個 fabric）才看得到儲存的主機：這台出事就整個斷了 */
export function soloHosts(state, d) {
  const fc = (state.rt || {}).fc || {}, mine = new Set((fc.fabrics || []).filter((f) => f.sws.includes(d.id)).map((f) => f.sws[0]));
  return Object.entries(fc.paths || {}).filter(([, l]) => l.length && l.every((p) => mine.has(p.fab))).map(([h]) => h);
}

/** 控制平面還要幾秒才回來（ISSU 的 80 秒、重新開機）；0 是正常 */
export function mdsBusy(state, d) {
  const boot = ((state.rt || {}).booting || {})[d.id];
  if (boot > 0) return { left: Math.ceil(boot), boot: true };
  const j = d.mfw && d.mfw.job;
  if (j && j.step === 'cp') return { left: Math.max(1, Math.ceil(j.at + MDS_PREP + MDS_CP - (state.clock || 0))), boot: false };
  return null;
}

const BAR = '[####################] 100% -- SUCCESS';
const pad = (s, n) => String(s).padEnd(n);
const nameOf = (x) => String(x || '').replace(/^bootflash:\/*/i, '');

/** kickstart <檔案> system <檔案> → { im: { kick, sys }, to } 或 { err: [行] } */
function pick(d, w) {
  const F = ensureMfw(d).files;
  let k = null, s = null;
  for (let i = 0; i < w.length; i += 2) { const t = w[i].toLowerCase(); if (t.length >= 2 && 'kickstart'.startsWith(t)) k = nameOf(w[i + 1]); else if (t.length >= 2 && 'system'.startsWith(t)) s = nameOf(w[i + 1]); else return { err: ["% Invalid command at '^' marker.", '  ↳ install all kickstart bootflash:<檔案> system bootflash:<檔案>（MDS 要兩個映像檔）'] }; }
  if (!k || !s) return { err: ['% Incomplete command', '  ↳ 要寫兩個映像檔：kickstart bootflash:<檔案> system bootflash:<檔案>（dir bootflash: 看有哪些）'] };
  for (const [n, kind] of [[k, 'kickstart'], [s, 'system']]) {
    if (!F[n]) return { err: [`Verifying image bootflash:/${n} for boot variable "${kind}".`, '[#                   ]   0% -- FAIL.', 'Return code 0x4093000A (No such file or directory).', '  ↳ dir bootflash: 看有哪些映像檔'] };
    if (F[n].kind !== kind) return { err: [`Verifying image bootflash:/${n} for boot variable "${kind}".`, '[#                   ]   0% -- FAIL.', `  ↳ ${n} 是 ${F[n].kind} 的映像檔，不是 ${kind}`] };
  }
  if (F[k].ver !== F[s].ver) return { err: ['Pre-upgrade check failed.', `  ↳ kickstart 是 ${F[k].ver}、system 是 ${F[s].ver}：兩個映像檔要同一版`] };
  return { im: { kick: k, sys: s }, to: F[k].ver };
}

/** 檢查的那一段輸出，impact 與 install 共用 */
function checks(d, im, to) {
  const F = d.mfw, ok = issuOk(F.ver, to), up = F.ver !== to, row = (a, b, c, e, f) => pad(a, 8) + pad(b, 18) + pad(c, 26) + pad(e, 20) + f;
  return { ok, lines: [
    '', `Verifying image bootflash:/${im.kick} for boot variable "kickstart".`, BAR, '', `Verifying image bootflash:/${im.sys} for boot variable "system".`, BAR, '', 'Verifying image type.', BAR, '',
    ...[['system', im.sys], ['kickstart', im.kick], ['bios', im.sys]].flatMap(([k, f]) => [`Extracting "${k}" version from image bootflash:/${f}.`, BAR, '']),
    'Performing Compact Flash and TCAM sanity test.', BAR, '', 'Performing module support checks.', BAR, '', 'Notifying services about system upgrade.', BAR, '', '',
    'Compatibility check is done:', 'Module  bootable          Impact  Install-type  Reason', '------  --------  --------------  ------------  ------',
    `     1       yes  ${(ok ? 'non-disruptive' : 'disruptive').padStart(14)}         reset  ${ok ? '' : 'ISSU is not supported from this release'}`.trimEnd(), '', '',
    'Images will be upgraded according to following table:', row('Module', 'Image', 'Running-Version(pri:alt)', 'New-Version', 'Upg-Required'), row('------', '-----', '-'.repeat(24), '-'.repeat(18), '-'.repeat(12)),
    row('     1', 'system', F.ver, to, up ? 'yes' : 'no'), row('     1', 'kickstart', F.ver, to, up ? 'yes' : 'no'), row('     1', 'bios', 'v2.1.18(04/06/2020)', 'v2.1.18(04/06/2020)', 'no'), ''] };
}
const incompat = (d, sys) => {
  const b = issuBlocks(d);
  void sys;
  return b.length ? ['Checking incompatible configuration(s):', 'The following configurations on active are incompatible with the system image', ...b.flatMap((x, k) => [`${k + 1}) Service : ${x.svc} , Capability : ${x.cap}`, `Description : ${x.why}`, 'Capability requirement : STRICT', `Disable command : ${x.fix}`, ''])]
    : ['Checking incompatible configuration(s):', 'No incompatible configurations', '', 'Checking dynamic incompatibilities:', '-'.repeat(35), 'No incompatible configurations'];
};

/** 特權模式的 install all …。S.pending 是等使用者回答 y / n。不是這裡的指令回傳 null */
export function mdsInstall(state, d, S, text) {
  const w = text.trim().split(/\s+/);
  if (!/^inst/i.test(w[0]) || (w[1] || '').toLowerCase() !== 'all') return null;
  const F = ensureMfw(d), p = pick(d, w.slice(2));
  if (F.job) return { out: ['Another install procedure may be in progress (0x401E0007)'] };
  if (p.err) return { out: ['Installer will perform compatibility check first. Please wait.', '', ...p.err] };
  const c = checks(d, p.im, p.to), bl = issuBlocks(d);
  const out = ['Installer will perform compatibility check first. Please wait.', ...c.lines];
  if (c.ok && bl.length) { out.push('', ...incompat(d, p.im.sys), '', 'Install has failed. Return code 0x40930011 (Current running-config is not supported by new image).', '  ↳ 先把不相容的功能關掉，再重新執行 install all'); return { out }; }
  if (!c.ok) out.push('  ↳ Impact 是 disruptive：從 ' + F.ver + ' 直接到 ' + p.to + ' 不支援 ISSU，繼續的話整台交換器會重新開機，接在上面的路徑全部中斷');
  S.pending = {
    prompt: 'Do you want to continue with the installation (y/n)?  [n]',
    fn: (ans) => {
      S.pending = null;
      if (!/^y/i.test(ans.trim())) return { out: [] };
      F.job = { to: p.to, from: F.ver, at: state.clock || 0, disr: !c.ok, step: 'prep', im: p.im, solo: soloHosts(state, d) };
      const one = (l) => ['', l, BAR];
      return {
        out: ['', 'Install is in progress, please wait.', ...one('Performing runtime checks.'), ...one('Notifying services about the upgrade.'), ...one('Setting boot variables.'), ...one('Performing configuration copy.'),
          ...one('Module 1: Refreshing compact flash and Upgrading bios/loader/bootrom/power-seq.'), 'Warning: please do not remove or power off the module at this time.', '',
          ...(c.ok ? ['Upgrade can no longer be aborted, any failure will result in a disruptive upgrade.', ...one('Freeing memory in the file system.'), ...one('Loading images into memory.'), ...one('Saving linecard runtime state.'), ...one('Saving supervisor runtime state.'), ...one('Saving mts state.'), '', 'Reloading the kernel to proceed with the upgrade.', 'All telnet and ssh connections will now be temporarily terminated.',
            `  ↳ 控制平面重新啟動大約 ${MDS_CP} 秒：這段期間不能登入，Fibre Channel 的資料照樣在傳。回來之後用 show install all status 確認`]
            : ['', 'Finishing the upgrade, switch will reboot in 10 seconds.', '  ↳ 整台重新開機：這個 fabric 的路徑都斷了，要等它開完機、主機重新登入'])],
        changed: true, wait: MDS_PREP,
      };
    },
  };
  return { out };
}

/** 每次重新計算之後（ops.js 的 opsAfter）：升級進行到哪裡，以及維護期間有沒有主機一條路徑都不剩 */
export function mdsTick(state) {
  const now = state.clock || 0;
  let busy = false;
  for (const d of Object.values(state.devices)) {
    const F = d.kind === 'fcswitch' && d.mfw, j = F && F.job;
    if (!j) { if (F && ((state.rt || {}).booting || {})[d.id] > 0) busy = true; continue; }
    busy = true;
    const wait = (at, text) => state.rt.pending.push({ at, dev: d.id, kind: 'mds', text: `${d.name}：${text}` });
    const finish = () => { F.ver = j.to; F.kick = j.im.kick; F.sys = j.im.sys; };
    if (j.step === 'prep') {
      if (now < j.at + MDS_PREP) { wait(j.at + MDS_PREP, `正在升級到 ${j.to}（載入映像檔）`); continue; }
      finish();
      if (j.disr) { j.step = 'boot'; markReboot(state, d.id); wait(now + 1, '重新開機'); continue; }
      j.step = 'cp';
    }
    if (j.step === 'cp') {
      const end = j.at + MDS_PREP + MDS_CP;
      if (now < end) { wait(end, '控制平面重新啟動（資料照樣轉送）'); continue; }
      j.step = 'post';
    }
    if (j.step === 'post') {
      const end = j.at + MDS_PREP + MDS_CP + MDS_POST;
      if (now < end) { wait(end, `升級到 ${j.to} 收尾`); continue; }
    }
    if (j.step === 'boot') { j.step = 'booting'; continue; }
    if (j.step === 'booting' && (((state.rt || {}).booting || {})[d.id] > 0 || (state.down || {})[d.id])) continue;
    F.log.push({ from: j.from, to: j.to, at: j.at, done: now, disr: j.disr, solo: j.solo || [] });
    F.job = null;
  }
  const W = state.fcWatch;
  if (!W || !busy) return;
  W.out ||= [];
  const paths = ((state.rt || {}).fc || {}).paths || {};
  for (const h of W.hosts || []) {
    if ((paths[h] || []).length) { if (W.now) delete W.now[h]; continue; }
    if ((W.now ||= {})[h]) continue;
    W.now[h] = true;
    W.out.push({ host: h, at: now });
  }
}

// ───────────────────────── show ─────────────────────────

/** 韌體相關的 show；不認得回傳 null */
export function mdsFwShow(state, d, what) {
  const F = ensureMfw(d), w = what.trim().split(/\s+/), low = what.trim().toLowerCase();
  if (/^ver(s(i(o(n)?)?)?)?$/.test(low)) {
    const up = uptimeOf(state, d), n = (x, u) => `${Math.floor(x)} ${u}(s)`;
    return ['Cisco Nexus Operating System (NX-OS) Software', 'TAC support: http://www.cisco.com/tac', 'Copyright (c) 2002-2024, Cisco Systems, Inc. All rights reserved.', '', 'Software', '  BIOS:      version 2.1.18', `  kickstart: version ${F.ver}`, `  system:    version ${F.ver}`,
      `  kickstart image file is: bootflash:///${F.kick}`, `  system image file is:    bootflash:///${F.sys}`, '', 'Hardware', `  cisco MDS ${d.model === 'mds9132t' ? '9132T' : '9148T'} ${d.model === 'mds9132t' ? '32X32G' : '48X32G'} FC (1 Slot) Chassis ("Supervisor/Fabric")`,
      `  Device name: ${d.host || d.name}`, `  bootflash: ${FLASH / 1024} kB`, `Kernel uptime is ${n(up / 86400, 'day')}, ${n((up % 86400) / 3600, 'hour')}, ${n((up % 3600) / 60, 'minute')}, ${n(up % 60, 'second')}`, ...((F.log.at(-1) || {}).disr === false && F.log.at(-1).to === F.ver ? ['', 'Last reset', '  Reason: Reset by installer (non-disruptive upgrade)'] : [])];
  }
  if (/^boot$/.test(low)) return ['Current Boot Variables:', '', `kickstart variable = bootflash:/${F.kick}`, `system variable = bootflash:/${F.sys}`, 'No module boot variable set'];
  if (/^incompatibility(-all)?\s+system\s+\S+$/.test(low)) {
    const f = F.files[nameOf(w[2])];
    return f ? incompat(d, nameOf(w[2])) : ['No such file or directory', '  ↳ dir bootflash: 看有哪些映像檔'];
  }
  if (/^install\s+all\s+status$/.test(low)) {
    if (F.job) return ['There is an on-going installation...', `Enter Ctrl-C to go back to the prompt.`, '', `  ↳ ${F.job.from} → ${F.job.to}（${F.job.disr ? 'disruptive' : 'non-disruptive'}）`];
    const l = F.log.at(-1);
    return l ? ['This is the log of last installation.', '', 'Continuing with installation, please wait', 'Trying to start the installer...', '', 'Module 1: Waiting for module online.', ' -- SUCCESS', '', 'Install has been successful.', `  ↳ ${l.from} → ${l.to}（${l.disr ? 'disruptive：整台重新開機過' : 'non-disruptive'}）`] : ['There is no installation log.'];
  }
  if (/^install\s+all\s+impact\b/.test(low)) {
    const p = pick(d, w.slice(3)), head = ['Installer will perform impact only check. Please wait.'];
    if (p.err) return [...head, '', ...p.err];
    const c = checks(d, p.im, p.to), b = issuBlocks(d);
    return [...head, ...c.lines, ...(c.ok && b.length ? ['', ...incompat(d, p.im.sys)] : []), ...(c.ok ? [] : [`  ↳ 從 ${F.ver} 直接到 ${p.to} 不支援 ISSU：會整台重新開機`])];
  }
  return null;
}
/** dir bootflash: */
export function mdsDir(d) {
  const F = ensureMfw(d).files, used = Object.values(F).reduce((a, f) => a + f.size, 0);
  return [...Object.entries(F).sort(([a], [b]) => (a < b ? -1 : 1)).map(([n, f]) => `${String(f.size).padStart(12)}    Nov 12 10:22:41 2025  ${n}`), '', 'Usage for bootflash://sup-local', `${String(used).padStart(12)} bytes used`, `${String(FLASH - used).padStart(12)} bytes free`, `${String(FLASH).padStart(12)} bytes total`];
}
