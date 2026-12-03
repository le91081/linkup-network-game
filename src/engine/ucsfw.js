// UCS Manager 的維運：基礎架構韌體的 Auto Install、主機韌體套件與維護政策、Pending Activities、備份（Backup Configuration）。
//
// 資料（都在 FI-A 的 d.ucsm 底下）：
//   fw: { avail: ['4.2(3h)', …]（已經下載到 FI 的 infra bundle）, ai: null | { to, step: 'sub' | 'ack' | 'pri' | 'done', seen, at }, log: [] }
//   lead: 'A' | 'B'（叢集的 primary；UCS Manager 跑在 primary 上）
//   hostFw: { name, ver }（主機韌體套件：每個服務設定檔都用這一個）
//   maint: 'immediate' | 'user-ack' | 'timer-automatic'（default 維護政策：需要重新開機的變更什麼時候套用）
//   pending: [{ sp, why, ver }]（等使用者確認的伺服器重新開機）
//   backup: { pek（Password Encryption Key 有沒有設定）, jobs: [{ type, host, file, user, status, msg, at }] }
//   watch: { from }（監看用的主機：升級或伺服器重新開機的期間，從這裡 ping 每個服務設定檔的位址；不通就記進 outages）
//   outages: [{ sp, ip, at, during, why }]
//   opSeq：備份與 Auto Install 共用的流水號（同一秒做的也分得出先後，例如暫停時間的時候）
// FI 自己：d.ucsFw 是正在跑的版本。
//
// Auto Install 的順序（Install Infrastructure Firmware）：UCS Manager 先升級 → subordinate FI 啟用新版、自己重新開機 →
// 回來之後 primary FI 的重新開機變成 Pending Activity，要使用者按 Reboot Now 才會開始；primary 重新開機的期間，primary 換成另一台。
// FI 重新開機的期間，那一個 fabric 的 vNIC 沒有開 failover 就斷線；開了 failover 的改走另一台 FI —— 另一台的上行（與上游交換器的 trunk）
// 要帶得到同樣的 VLAN，不然照樣不通。
import { parseIp } from './ip.js';
import { markReboot } from './ops.js';
import { isFi, fisOf, bladesOf } from './ucs.js';

export const BACKUP_TYPES = [['full-state', 'Full state'], ['config-all', 'All configuration'], ['config-system', 'System configuration'], ['config-logical', 'Logical configuration']];
export const MAINT = [['immediate', 'Immediate'], ['user-ack', 'User Ack'], ['timer-automatic', 'Timer Automatic']];
const domsOf = (state) => Object.values(state.devices).filter((d) => isFi(d) && d.ucsm);
const other = (f) => (f === 'A' ? 'B' : 'A');
export const leadOf = (dom) => dom.ucsm.lead || 'A';
const say = (u, state, text) => { (u.fw.log ||= []).push({ at: state.clock || 0, text }); };
const nextSeq = (u) => (u.opSeq = (u.opSeq || 0) + 1);

/** 開始 Auto Install（Install Infrastructure Firmware）：subordinate 先啟用新版、自己重新開機 */
export function startInfra(state, dom, ver) {
  const u = dom.ucsm, fis = fisOf(state, dom), fw = u.fw;
  if (!fw) return { ok: false, why: '這個網域沒有韌體的資料' };
  if (fw.ai && fw.ai.step !== 'done') return { ok: false, why: '已經有一個 Auto Install 在進行' };
  if (!(fw.avail || []).includes(ver)) return { ok: false, why: `FI 上沒有 ${ver} 的 infra bundle：要先下載（Download Firmware）` };
  if (!fis.A || !fis.B) return { ok: false, why: '這個網域只有一台 FI：升級一定會中斷（Auto Install 要兩台 FI 輪流）' };
  if (Object.values(fis).every((x) => x.ucsFw === ver)) return { ok: false, why: `兩台 FI 已經是 ${ver}` };
  const down = state.down || {};
  if (Object.values(fis).some((x) => down[x.id] || ((state.rt || {}).booting || {})[x.id])) return { ok: false, why: '有一台 FI 沒有在運作：兩台都正常才能開始' };
  const sub = fis[other(leadOf(dom))];
  fw.ai = { to: ver, step: 'sub', seen: false, at: state.clock || 0, seq: nextSeq(u), from: sub.ucsFw };
  say(u, state, `Auto Install：UCS Manager 已經升級到 ${ver}；subordinate ${sub.name} 啟用 ${ver}，自動重新開機`);
  markReboot(state, sub.id);
  return { ok: true, why: `開始升級：${sub.name}（subordinate）先重新開機，大約十分鐘；回來之後到 Pending Activities 確認 primary 的重新開機` };
}

/** Pending Activities：使用者確認 primary FI 的重新開機（Reboot Now） */
export function ackPrimary(state, dom) {
  const u = dom.ucsm, ai = u.fw && u.fw.ai, fis = fisOf(state, dom);
  if (!ai || ai.step !== 'ack') return { ok: false, why: '沒有等待確認的 FI 重新開機' };
  const pri = fis[leadOf(dom)];
  ai.step = 'pri'; ai.seen = false;
  u.lead = other(leadOf(dom)); // primary 重新開機：另一台接手成為 primary（UCS Manager 的 VIP 跟著過去）
  say(u, state, `使用者確認：${pri.name} 啟用 ${ai.to}、重新開機；${fis[u.lead].name} 成為 primary`);
  markReboot(state, pri.id);
  return { ok: true, why: `${pri.name} 重新開機（大約十分鐘），${fis[u.lead].name} 接手成為 primary` };
}

/** 主機韌體套件換版本：需要重新開機。維護政策是 Immediate 就立刻重新開機，User Ack 等使用者確認 */
export function setHostFw(state, dom, ver) {
  const u = dom.ucsm;
  if (!u.hostFw || u.hostFw.ver === ver) return { ok: false, why: '版本沒有改變' };
  u.hostFw.ver = ver;
  const sps = u.sps.filter((x) => x.blade && state.devices[x.blade]);
  if ((u.maint || 'immediate') === 'immediate') {
    for (const sp of sps) { markReboot(state, sp.blade); state.devices[sp.blade].ucsHostFw = ver; }
    say(u, state, `主機韌體套件 ${u.hostFw.name} 改成 ${ver}：維護政策是 Immediate，${sps.map((x) => x.name).join('、')} 立刻重新開機`);
    return { ok: true, why: `維護政策是 Immediate：${sps.length} 台伺服器立刻重新開機` };
  }
  u.pending = [...(u.pending || []).filter((p) => !sps.some((x) => x.name === p.sp)), ...sps.map((x) => ({ sp: x.name, why: `主機韌體套件 ${u.hostFw.name} → ${ver}`, ver }))];
  return { ok: true, why: `維護政策是 ${MAINT.find((m) => m[0] === u.maint)[1]}：${sps.length} 台伺服器的重新開機在 Pending Activities 等待確認` };
}
/** vNIC 範本的 fabric failover：在 vNIC 上多建一個另一台 FI 的備用路徑，要重新開機伺服器才會套用（照維護政策） */
export function setFailover(state, dom, tplName, on) {
  const u = dom.ucsm, t = (u.vnicTpl || []).find((x) => x.name === tplName);
  if (!t || !!t.failover === !!on) return { ok: false, why: '沒有改變' };
  t.failover = !!on;
  const sps = u.sps.filter((sp) => sp.blade && state.devices[sp.blade] && (sp.vnics || []).some((v) => v.tpl === tplName));
  const why = `vNIC 範本 ${tplName} 的 fabric failover ${on ? '開啟' : '關閉'}`;
  if (!sps.length) return { ok: true, why };
  if ((u.maint || 'immediate') === 'immediate') {
    for (const sp of sps) markReboot(state, sp.blade);
    say(u, state, `${why}：維護政策是 Immediate，${sps.map((x) => x.name).join('、')} 立刻重新開機`);
    return { ok: true, why: `${why}：維護政策是 Immediate，${sps.length} 台伺服器立刻重新開機` };
  }
  u.pending = [...(u.pending || []).filter((p) => !sps.some((x) => x.name === p.sp)), ...sps.map((x) => ({ sp: x.name, why }))];
  return { ok: true, why: `${why}：${sps.length} 台伺服器的重新開機在 Pending Activities 等待確認` };
}
/** Pending Activities：確認某一台伺服器的重新開機 */
export function ackServer(state, dom, spName) {
  const u = dom.ucsm, p = (u.pending || []).find((x) => x.sp === spName), sp = u.sps.find((x) => x.name === spName);
  if (!p || !sp || !sp.blade) return { ok: false, why: '沒有這個等待確認的項目' };
  u.pending = u.pending.filter((x) => x !== p);
  markReboot(state, sp.blade);
  if (p.ver) state.devices[sp.blade].ucsHostFw = p.ver;
  say(u, state, `使用者確認：${sp.name}（${state.devices[sp.blade].name}）重新開機，${p.why}`);
  return { ok: true, why: `${sp.name} 重新開機` };
}

/** 每次計算一開始：Auto Install 往下走（FI 重新開機完成 → 下一步） */
export function ucsFwTick(state) {
  const down = state.down || {};
  for (const dom of domsOf(state)) {
    const u = dom.ucsm, ai = u.fw && u.fw.ai, fis = fisOf(state, dom);
    if (!ai || ai.step === 'ack' || ai.step === 'done') continue;
    const fi = fis[other(leadOf(dom))]; // sub：subordinate；pri：剛剛交出 primary 的那一台
    if (!fi) continue;
    if (down[fi.id]) { ai.seen = true; continue; }
    if (!ai.seen) continue;
    fi.ucsFw = ai.to;
    if (ai.step === 'sub') { ai.step = 'ack'; say(u, state, `${fi.name} 開機完成，執行 ${ai.to}；primary 的重新開機在 Pending Activities 等待確認`); }
    else { ai.step = 'done'; u.fw.infra = ai.to; say(u, state, `${fi.name} 開機完成，執行 ${ai.to}：基礎架構韌體升級完成`); }
    ai.seen = false;
  }
}

/** 算完之後：UCS 的 FI 或刀鋒正在重新開機的期間，監看每個服務設定檔的位址，不通就記下來（transact 由 sim.js 傳進來） */
export function ucsWatch(state, transact) {
  const booting = (state.rt && state.rt.booting) || {};
  for (const dom of domsOf(state)) {
    const u = dom.ucsm;
    if (!u.watch || !state.devices[u.watch.from]) continue;
    const fis = Object.values(fisOf(state, dom)), blades = bladesOf(state, dom).map((b) => b.id);
    const rb = [...fis.map((x) => x.id), ...blades].filter((id) => booting[id] != null);
    if (!rb.length) continue;
    const during = rb.map((id) => state.devices[id].name).join('、');
    for (const sp of u.sps.filter((x) => x.blade)) {
      for (const cfg of Object.values(sp.os || {})) {
        const ip = parseIp(cfg.ip || '');
        if (ip == null) continue;
        const r = transact(state, u.watch.from, { proto: 'icmp', dst: ip, quiet: true });
        if (r.ok) continue;
        u.outages ||= [];
        if (u.outages.some((o) => o.sp === sp.name && o.during === during && o.at > (state.clock || 0) - 900)) continue;
        u.outages.push({ sp: sp.name, ip: cfg.ip, at: state.clock || 0, during, why: r.reason });
      }
    }
  }
}

// ───────────────────────── 備份 ─────────────────────────
const SIZE = { 'full-state': 2_874_112, 'config-all': 412_330, 'config-system': 38_912, 'config-logical': 296_448 };
const EXT = { 'full-state': 'tar.gz', 'config-all': 'xml', 'config-system': 'xml', 'config-logical': 'xml' };
export const defaultBackupFile = (dom, type) => `/backups/${(dom.ucsm.domain || 'ucs').toLowerCase()}-${type}.${EXT[type]}`;
/** Backup Now：從 primary FI 的 mgmt0 用 SCP 傳到備份伺服器（transfer 是 engine/files.js 的，由呼叫的地方傳進來，避免循環引用） */
export function runBackup(state, dom, o, transfer) {
  const u = dom.ucsm, b = (u.backup ||= { pek: false, jobs: [] }), fis = fisOf(state, dom);
  const job = { type: o.type, host: o.host, file: o.file || defaultBackupFile(dom, o.type), user: o.user, at: state.clock || 0, status: 'Failed', msg: '' };
  b.jobs.unshift(job);
  if (b.jobs.length > 8) b.jobs.length = 8;
  const fail = (msg) => { job.msg = msg; return { ok: false, why: msg }; };
  if (!b.pek) return fail('備份失敗：還沒有設定 Password Encryption Key（UCS Manager 4.2(3d) 以後，備份之前一定要設定；還原時也要用同一把）');
  const ip = parseIp(o.host || '');
  if (ip == null) return fail('Hostname 要填備份伺服器的 IP');
  const fi = fis[leadOf(dom)];
  if (!fi || (state.down || {})[fi.id]) return fail('primary FI 沒有在運作');
  fi.srcIf = { ...(fi.srcIf || {}), scp: 'mgmt0' }; // FI 的檔案傳輸都從 mgmt0 出去
  const r = transfer(state, fi.id, { proto: 'scp', server: ip, file: job.file, dir: 'put', bytes: SIZE[o.type], user: o.user, pass: o.pass,
    put: { size: SIZE[o.type], md5: '', kind: 'backup', ucs: { type: o.type, domain: u.domain, ver: fi.ucsFw || '', preserve: !!o.preserve, seq: nextSeq(u) } } });
  if (!r.ok) return fail(`End Point Timed Out: Check for IP, Password, Space or Access Related Issues —— ${r.reason}`);
  job.status = 'Success'; job.msg = `${BACKUP_TYPES.find((t) => t[0] === o.type)[1]} 備份傳到 ${r.srv.name}:${job.file}（${Math.round(SIZE[o.type] / 1024)} KB）`;
  return { ok: true, why: job.msg };
}
/** 備份伺服器上這個網域的某一種備份（關卡開始之後做的才算） */
export const backupsOn = (srv, domain, type) => Object.entries((srv && srv.files) || {}).filter(([, f]) => f.kind === 'backup' && f.ucs && f.ucs.domain === domain && (!type || f.ucs.type === type));
