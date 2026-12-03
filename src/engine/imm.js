// Cisco Intersight Managed Mode（IMM）：雲端的 Intersight 管理一對 Fabric Interconnect 與底下的 X 系列、C 系列伺服器。
//
// 跟 UCS Manager（engine/ucs.js）不一樣的地方：設定不在 FI 上，而在 Intersight（SaaS）。FI 的 Device Connector 用 HTTPS 連到 Intersight，
// 管理員在 Intersight 用 Device ID 與 Claim Code「claim」這一對 FI 之後才管得到。設定都是 policy，組成 profile 再部署（deploy）：
//   domain profile = VLAN policy + 兩台 FI 各一個 port policy（埠的角色：Unconfigured、Server、Ethernet Uplink）
//   server profile = LAN connectivity policy（vNIC：Switch ID、Ethernet Network Group 的 VLAN 與 native、failover）+ MAC pool
// 改了 policy 不會自己生效：profile 變成 Inconsistent，要重新 deploy。
//
// 資料（Intersight 這一邊，放在網際網路那台設備的 d.intersight）：
//   { account, targets: [{ name, deviceId }], vlanPols: [{ name, vlans: [{ id, name }] }], portPols: [{ name, roles: { 埠: 'server' | 'uplink' } }],
//     domainProfiles: [{ name, target, vlanPol, portPol: { A, B }, applied, msg }], engPols: [{ name, vlans, native }],
//     lanPols: [{ name, vnics: [{ name, sw, eng, failover }] }], macPool: { name, prefix, size }, serverProfiles: [{ name, lan, server, applied, mac, msg }] }
// 伺服器這一邊：作業系統裝在本機的開機碟，網卡的位址在 d.immOs = { eth0: { ip, mask, gw } }（網卡名稱就是 vNIC 的名稱）
// FI 這一邊：FI-A 的 d.immName 是網域的名稱；FI-B 的 d.ucsFabric = 'B'、d.ucsPeer 指向 FI-A。
//
// 執行期（immApply，每次計算一開始）：照「部署了的」domain profile 設 FI 的 VLAN 與埠；Server 角色的埠上接的伺服器被發現（C220 的 VIC 1457
// 要接對組），部署了 server profile 的伺服器，vNIC 的 VLAN 都在上行才會 up（否則是 ENM Source Pin Fail），作業系統的網卡才有位址；
// 開了 failover 的 vNIC，主要的 fabric 不通時改走另一台 FI。
import { parseIp } from './ip.js';
import { CATALOG } from './model.js';
import { hash } from './sim/core.js';

export const INTERSIGHT_IP = '192.0.2.200';
export const INTERSIGHT_HOST = 'svc.intersight.com';
export const isImmFi = (d) => !!(d && CATALOG[d.model] && CATALOG[d.model].imm);
export const isImmServer = (d) => !!(d && (d.model === 'ucsx210c' || d.model === 'ucsc220'));
export const intersightOf = (state) => { const d = Object.values(state.devices).find((x) => x.intersight); return d ? d.intersight : null; };
export function newIntersight(o = {}) {
  return { account: 'DC-Ops', targets: [], vlanPols: [], portPols: [], domainProfiles: [], engPols: [], lanPols: [], macPool: { name: 'MAC-POOL', prefix: '00:25:b5:00:00', size: 32 }, serverProfiles: [], ...o };
}

const ALNUM = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const code = (seed, n, h = hash(seed)) => Array.from({ length: n }, (_, k) => ALNUM[((hash(seed + "/" + k) ^ h) >>> 0) % 34]).join('');
/** 序號：FI 是 FDO、伺服器是 FCH（照 Cisco 的工廠代碼 + 年 + 週 + 四碼） */
export function ucsSerial(d) {
  const h = hash('ucs/' + d.id), pre = isImmFi(d) ? 'FDO' : 'FCH';
  return `${pre}${24 + (h % 4)}${String(1 + ((h >>> 3) % 52)).padStart(2, '0')}${code('sn/' + d.id, 4)}`;
}
const MODEL = { ucs6454i: 'UCS-FI-6454', ucsx210c: 'UCSX-210C-M7', ucsc220: 'UCSC-C220-M7S' };
export const pidOf = (d) => MODEL[d.model] || d.model;

/** IMM 的網域（一對 FI）：{ name, A, B, deviceId, claimCode } */
export function immDomains(state) {
  const out = [];
  for (const a of Object.values(state.devices).filter((d) => isImmFi(d) && d.ucsFabric !== 'B')) {
    const b = Object.values(state.devices).find((d) => isImmFi(d) && d.ucsPeer === a.id) || null;
    const deviceId = [a, b].filter(Boolean).map(ucsSerial).join('&');
    out.push({ name: a.immName || a.host || a.name, A: a, B: b, deviceId, claimCode: code('claim/' + deviceId, 8) });
  }
  return out;
}
export const domainOfFi = (state, fi) => immDomains(state).find((x) => x.A === fi || x.B === fi) || null;
export const targetOf = (I, dom) => (I && dom ? I.targets.find((t) => t.deviceId === dom.deviceId) || null : null);
const mgmtIf = (fi) => fi.ifaces.find((i) => i.bind.t === 'port' && i.bind.port === 'mgmt0');

/** Device Connector：FI 的 mgmt0 用 HTTPS 連得到 Intersight 嗎（transact 由呼叫的地方傳進來，避免循環引用） */
export function connectorStatus(state, dom, transact) {
  const fi = dom.A, i = mgmtIf(fi);
  if (!i || !i.ip) return { ok: false, st: 'Not Configured', why: `${fi.name} 的 mgmt0 沒有設定 IP` };
  if ((state.down || {})[fi.id]) return { ok: false, st: 'Offline', why: `${fi.name} 沒有電` };
  const r = transact(state, fi.id, { proto: 'tcp', dst: parseIp(INTERSIGHT_IP), dport: 443, vrf: i.vrf || '', quiet: true });
  return r.ok ? { ok: true, st: 'Connected' } : { ok: false, st: 'Intersight Network Error', why: `${fi.name} 的 mgmt0 連不到 ${INTERSIGHT_HOST}（TCP 443）：${r.reason}` };
}

/** 在 Intersight claim 一個目標 */
export function claimTarget(state, deviceId, claimCode, transact) {
  const I = intersightOf(state);
  if (!I) return { ok: false, why: '沒有 Intersight 帳號' };
  const id = String(deviceId || '').trim(), cc = String(claimCode || '').trim().toUpperCase();
  const dom = immDomains(state).find((x) => x.deviceId === id);
  if (!dom) return { ok: false, why: 'Device ID 不對：要從 FI 的 Device Console → Device Connector 複製（兩台 FI 的序號用 & 連起來）' };
  if (targetOf(I, dom)) return { ok: false, why: `${dom.name} 已經 claim 過了` };
  if (cc !== dom.claimCode) return { ok: false, why: 'Claim Code 不對（要用 Device Connector 上現在顯示的那一組）' };
  const c = connectorStatus(state, dom, transact);
  if (!c.ok) return { ok: false, why: `Device Connector 沒有連上 Intersight：${c.why}` };
  I.targets.push({ name: dom.name, deviceId: dom.deviceId, type: 'Intersight Managed Domain' });
  return { ok: true, dom };
}

// ───────────────────────── domain profile ─────────────────────────
const RESERVED = (v) => (v >= 3915 && v <= 4042) || (v >= 4043 && v <= 4047) || v >= 4094 || v < 2;
/** domain profile 現在的設定（還沒部署的也算）：{ vlans: [{ id, name }], roles: { A: {}, B: {} } } */
export function dpConfig(I, dp) {
  const vp = I.vlanPols.find((x) => x.name === dp.vlanPol);
  const role = (n) => { const p = I.portPols.find((x) => x.name === n); return p ? { ...p.roles } : {}; };
  return { vlans: vp ? [...vp.vlans].map((v) => ({ id: +v.id, name: v.name })).sort((a, b) => a.id - b.id) : [], roles: { A: role(dp.portPol.A), B: role(dp.portPol.B) } };
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** Not Assigned、Not Deployed、OK、Failed、Inconsistent（改了 policy 還沒重新部署） */
export function dpStatus(I, dp) {
  if (!dp.target) return 'Not Assigned';
  if (dp.failed) return 'Failed';
  if (!dp.applied) return 'Not Deployed';
  return same(dp.applied, dpConfig(I, dp)) ? 'OK' : 'Inconsistent';
}
export function deployDomain(state, name) {
  const I = intersightOf(state), dp = I && I.domainProfiles.find((x) => x.name === name);
  if (!dp) return { ok: false, why: `沒有 domain profile ${name}` };
  const dom = immDomains(state).find((x) => x.name === dp.target);
  if (!dp.target || !dom) return { ok: false, why: '還沒有指定 UCS domain（先 claim FI，再到 domain profile 指定）' };
  if (!targetOf(I, dom)) return { ok: false, why: `${dom.name} 還沒有 claim` };
  const cfg = dpConfig(I, dp);
  const bad = cfg.vlans.find((v) => RESERVED(v.id));
  const fail = (why) => { dp.failed = true; dp.msg = why; return { ok: false, why }; };
  if (!I.vlanPols.some((x) => x.name === dp.vlanPol)) return fail('沒有指定 VLAN policy');
  if (bad) return fail(`VLAN ${bad.id} 不能用：可以用的是 2 – 4093，3915 – 4042、4043 – 4047 是保留的`);
  for (const f of ['A', 'B']) if (!I.portPols.some((x) => x.name === dp.portPol[f])) return fail(`FI-${f} 沒有指定 port policy`);
  dp.failed = false; dp.applied = cfg; dp.msg = `部署成功：${cfg.vlans.length} 個 VLAN、${Object.values(cfg.roles.A).filter((r) => r === 'server').length + Object.values(cfg.roles.B).filter((r) => r === 'server').length} 個 Server 埠`;
  return { ok: true, why: dp.msg };
}

// ───────────────────────── 伺服器的發現 ─────────────────────────
const cableAt = (state, dev, pid) => state.cables.find((c) => (c.a.dev === dev && c.a.port === pid) || (c.b.dev === dev && c.b.port === pid));
const farEnd = (c, dev, pid) => (c.a.dev === dev && c.a.port === pid ? c.b : c.a);
const appliedOf = (I, dom) => { const dp = I && I.domainProfiles.find((x) => x.target === dom.name && x.applied); return dp ? dp.applied : null; };
const roleText = { server: 'Server', uplink: 'Ethernet Uplink' };
export const roleName = (r) => roleText[r] || 'Unconfigured';

/**
 * 每台伺服器：[{ dev, name, serial, pid, kind: 'blade' | 'rack', links: [{ fabric, fi, fiPort, port }], ok, why, fabrics }]
 * 沒有被發現的也列出來（給關卡的檢查與提示用；Intersight 的畫面只顯示 ok 的）
 */
export function immServers(state, dom, I = intersightOf(state)) {
  const ap = appliedOf(I, dom), out = [];
  const fis = { A: dom.A, B: dom.B };
  const devs = Object.values(state.devices).filter(isImmServer);
  let rackN = 0;
  for (const S of devs) {
    const links = [];
    for (const p of S.ports) {
      const c = cableAt(state, S.id, p.id);
      if (!c) continue;
      const e = farEnd(c, S.id, p.id), fabric = Object.keys(fis).find((f) => fis[f] && fis[f].id === e.dev);
      if (fabric) links.push({ fabric, fi: e.dev, fiPort: e.port, port: p.id, role: ap ? ap.roles[fabric][e.port] || 'unconfigured' : 'unconfigured' });
    }
    if (!links.length) continue;
    const rack = S.model === 'ucsc220', name = rack ? `${dom.name}-${++rackN}` : `${dom.name}-1-${(S.ucsx && S.ucsx.slot) || 1}`;
    const rec = { dev: S.id, name, serial: ucsSerial(S), pid: pidOf(S), kind: rack ? 'rack' : 'blade', links, ok: false, why: '', fabrics: [] };
    out.push(rec);
    const fiName = (l) => `${state.devices[l.fi].name} ${l.fiPort}`;
    if ((state.down || {})[S.id]) { rec.why = `${S.name} 沒有電`; continue; }
    if (!ap) { rec.why = 'domain profile 還沒有部署：FI 的埠都是 Unconfigured'; continue; }
    const srv = links.filter((l) => l.role === 'server');
    if (!srv.length) { rec.why = `接的 ${links.map(fiName).join('、')} 在 port policy 裡是 ${roleName(links[0].role)}（要設成 Server 再重新部署 domain profile）`; continue; }
    // 接線對不對：X 系列的 mLOM-A 要到 FI-A；C220 的 VIC 1457 埠 1、2 是一組、3、4 是一組，同一組要接同一台 FI，兩組接不同的 FI
    if (rack) {
      const grp = (pid) => (/[12]$/.test(pid) ? 1 : 2);
      const g = { 1: new Set(), 2: new Set() };
      for (const l of links) g[grp(l.port)].add(l.fabric);
      const mixed = [...g[1], ...g[2]].length !== new Set([...g[1], ...g[2]]).size || g[1].size > 1 || g[2].size > 1;
      if (mixed) { rec.why = `Discovery failed：VIC 1457 的埠 1、2 是同一組 uplink（要接同一台 FI），埠 3、4 是另一組；現在 ${links.map((l) => `${l.port.replace('vic-', '埠 ')} → FI-${l.fabric}`).join('、')}。直連兩台 FI 要接埠 1 與埠 3`; continue; }
    } else {
      const wrong = links.find((l) => (l.port === 'mlom-a' ? 'A' : 'B') !== l.fabric);
      if (wrong) { rec.why = `Discovery failed：${S.name} 的 ${wrong.port === 'mlom-a' ? 'IFM-A' : 'IFM-B'} 接到了 FI-${wrong.fabric}（IFM-A 要接 FI-A、IFM-B 要接 FI-B）`; continue; }
    }
    rec.fabrics = [...new Set(srv.map((l) => l.fabric))].sort();
    const miss = links.filter((l) => l.role !== 'server');
    rec.ok = true;
    if (miss.length) rec.why = `只有 Fabric ${rec.fabrics.join('、')}：${miss.map(fiName).join('、')} 在 port policy 裡是 ${roleName(miss[0].role)}`;
    else if (rec.fabrics.length < 2) rec.why = `只接了 Fabric ${rec.fabrics[0]}`;
  }
  return out;
}

// ───────────────────────── server profile ─────────────────────────
const poolAddr = (pool, n) => `${pool.prefix}:${(n & 255).toString(16).padStart(2, '0')}`.toLowerCase();
/** server profile 現在的 vNIC（套上 policy 之後）：[{ name, sw, failover, vlans, native, eng, missing }] */
export function spVnics(I, sp) {
  const lan = I.lanPols.find((x) => x.name === sp.lan);
  if (!lan) return [];
  return lan.vnics.map((v) => { const g = I.engPols.find((x) => x.name === v.eng); return { name: v.name, sw: v.sw, failover: !!v.failover, eng: v.eng, vlans: g ? g.vlans.map(Number) : [], native: g && g.native != null && g.native !== '' ? +g.native : null, missing: !g }; });
}
const spCfg = (I, sp) => ({ server: sp.server, vnics: spVnics(I, sp).map(({ name, sw, failover, vlans, native }) => ({ name, sw, failover, vlans, native })) });
export function spStatus(I, sp) {
  if (!sp.server) return 'Not Assigned';
  if (sp.failed) return 'Failed';
  if (!sp.applied) return 'Not Deployed';
  return same({ server: sp.applied.server, vnics: sp.applied.vnics.map(({ name, sw, failover, vlans, native }) => ({ name, sw, failover, vlans, native })) }, spCfg(I, sp)) ? 'OK' : 'Inconsistent';
}
export function deployServer(state, name) {
  const I = intersightOf(state), sp = I && I.serverProfiles.find((x) => x.name === name);
  if (!sp) return { ok: false, why: `沒有 server profile ${name}` };
  const fail = (why) => { sp.failed = true; sp.msg = why; return { ok: false, why }; };
  if (!sp.server) return { ok: false, why: '還沒有指定伺服器（Assign Server）' };
  const dom = immDomains(state).find((d) => immServers(state, d, I).some((x) => x.dev === sp.server));
  const rec = dom && immServers(state, dom, I).find((x) => x.dev === sp.server);
  if (!rec || !rec.ok) return fail(`伺服器沒有被發現：${rec ? rec.why : '它沒有接到任何 IMM 的 FI'}`);
  const other = I.serverProfiles.find((x) => x !== sp && x.applied && x.applied.server === sp.server);
  if (other) return fail(`${rec.name} 已經部署了 ${other.name}：一台伺服器只能有一個 server profile`);
  const vn = spVnics(I, sp);
  if (!I.lanPols.some((x) => x.name === sp.lan)) return fail('沒有 LAN connectivity policy');
  const m = vn.find((v) => v.missing);
  if (m) return fail(`vNIC ${m.name} 的 Ethernet Network Group policy「${m.eng}」不存在`);
  // MAC：從 MAC pool 拿最小的、沒有用過的
  const used = new Set(I.serverProfiles.filter((x) => x !== sp).flatMap((x) => Object.values(x.mac || {})));
  sp.mac ||= {};
  for (const v of vn) {
    if (sp.mac[v.name]) { used.add(sp.mac[v.name]); continue; }
    let n = 0;
    while (n < I.macPool.size && used.has(poolAddr(I.macPool, n))) n++;
    if (n >= I.macPool.size) return fail(`MAC pool ${I.macPool.name} 的位址用完了（${I.macPool.size} 個）`);
    sp.mac[v.name] = poolAddr(I.macPool, n); used.add(sp.mac[v.name]);
  }
  sp.failed = false;
  sp.applied = { server: sp.server, vnics: vn.map((v) => ({ ...v, mac: sp.mac[v.name] })) };
  sp.msg = `部署到 ${rec.name}：${vn.length} 個 vNIC（伺服器重新開機套用）`;
  return { ok: true, why: sp.msg };
}

// ───────────────────────── 每次計算一開始 ─────────────────────────
/** 照部署了的 profile 設好 FI 的 VLAN 與埠、伺服器的 MAC 與作業系統的位址；回傳 state.rt.imm */
export function immApply(state) {
  const doms = immDomains(state);
  if (!doms.length) return null;
  const I = intersightOf(state), out = { domains: {}, veth: {}, servers: {} };
  for (const S of Object.values(state.devices).filter(isImmServer)) { S.ucsMac = {}; for (const i of S.ifaces) Object.assign(i, { mode: 'static', ip: '', mask: '', gateway: '' }); }
  for (const dom of doms) {
    const ap = appliedOf(I, dom), servers = immServers(state, dom, I), fis = { A: dom.A, B: dom.B };
    out.domains[dom.name] = { claimed: !!targetOf(I, dom), deployed: !!ap, servers };
    for (const s of servers) out.servers[s.dev] = s;
    // 部署在每台伺服器上的 vNIC：那個 fabric 有接線、有起來的 Ethernet Uplink、VLAN 都在上行才會 up；
    // 開了 failover 的 vNIC，主要的 fabric 不通就改走另一台 FI（作業系統看到的還是同一張網卡、同一個 MAC）
    const vlanSet = new Set(ap ? ap.vlans.map((v) => v.id) : []);
    const uplinkUp = (f) => { const fi = fis[f]; return !!fi && !(state.down || {})[fi.id] && Object.entries((ap && ap.roles[f]) || {}).some(([pid, r]) => { const c = r === 'uplink' && cableAt(state, fi.id, pid); return c && !(state.down || {})[farEnd(c, fi.id, pid).dev]; }); };
    const pathOf = (rec, v, f) => {
      const link = rec.links.find((l) => l.fabric === f && l.role === 'server'), miss = v.vlans.filter((x) => !vlanSet.has(x));
      if (!rec.ok) return { why: 'Admin Down', detail: rec.why };
      if (!link || (state.down || {})[fis[f] ? fis[f].id : '']) return { why: 'Link not connected', detail: `伺服器往 FI-${f} 沒有可以用的 Server 埠` };
      if (!uplinkUp(f)) return { why: 'ENM Source Pin Fail', detail: `FI-${f} 沒有起來的 Ethernet Uplink`, link };
      if (miss.length) return { why: 'ENM Source Pin Fail', detail: `VLAN ${miss.join(', ')} 不在 domain profile 的 VLAN policy 裡（上行沒有這個 VLAN，vNIC 釘不到上行）`, link };
      return { why: 'none', detail: '', link };
    };
    const veths = [];
    let vno = 800;
    for (const sp of (I ? I.serverProfiles : []).filter((x) => x.applied)) {
      const rec = servers.find((x) => x.dev === sp.applied.server);
      if (!rec) continue;
      for (const v of sp.applied.vnics) {
        const alt = v.sw === 'A' ? 'B' : 'A';
        let f = v.sw, p = pathOf(rec, v, f), fo = false;
        if (p.why !== 'none' && v.failover && rec.ok) { const q = pathOf(rec, v, alt); if (q.why === 'none') { f = alt; p = q; fo = true; } }
        const fi = fis[f];
        veths.push({ veth: vno++, sp: sp.name, server: rec.name, dev: rec.dev, vnic: v.name, fabric: f, home: v.sw, failover: !!v.failover, active: fo ? 'failover' : 'primary', fi: fi ? fi.id : null,
          fiPort: p.link ? p.link.fiPort : null, port: p.link ? p.link.port : null, vlans: v.vlans, native: v.native, mac: v.mac, up: p.why === 'none', why: p.why, detail: fo ? `Fabric ${v.sw} 不通，failover 到 Fabric ${f}` : p.detail });
      }
    }
    out.veth[dom.name] = veths;
    for (const [f, fi] of Object.entries(fis)) {
      if (!fi) continue;
      fi.sw.vlans = [{ id: 1, name: 'default' }, ...(ap ? ap.vlans.map((v) => ({ id: v.id, name: v.name })) : [])];
      if (fi.fc) { fi.fc.npv = true; fi.fc.vsans = { 1: 'VSAN0001' }; }
      for (const p of fi.ports) {
        if (p.mgmt || p.fc) continue;
        const pc = fi.sw.ports[p.id], role = ap ? ap.roles[f][p.id] || 'unconfigured' : 'unconfigured';
        delete pc.protected;
        if (role === 'uplink') { Object.assign(pc, { mode: 'trunk', allowed: ap.vlans.length ? ap.vlans.map((v) => v.id).join(',') : '1', native: 1, shut: false, protected: true }); continue; }
        // Server 埠：只帶這個 fabric 上 up 的 vNIC 的 VLAN；Unconfigured 的埠關著
        const vs = veths.filter((x) => x.fi === fi.id && x.fiPort === p.id && x.up);
        if (role !== 'server' || !vs.length) { Object.assign(pc, { mode: 'trunk', allowed: '1', native: 1, shut: true }); continue; }
        const vl = [...new Set(vs.flatMap((x) => x.vlans))].sort((a, b) => a - b), nat = (vs.find((x) => x.native != null) || {}).native;
        Object.assign(pc, { mode: 'trunk', allowed: vl.join(','), native: nat ?? 1, shut: false });
        for (const x of vs) if (state.devices[x.dev]) state.devices[x.dev].ucsMac[x.port] = x.mac;
      }
    }
    // 作業系統（裝在伺服器本機的開機碟）：網卡的名稱就是 vNIC 的名稱（eth0…），位址在 d.immOs；
    // 實體上它走的是那個 vNIC 現在用的那一條線，所以位址放在面向那台 FI 的埠上
    for (const v of veths.filter((x) => x.up)) {
      const S = state.devices[v.dev], cfg = S && S.immOs && S.immOs[v.vnic], i = S && S.ifaces.find((x) => x.bind.port === v.port);
      if (i && cfg && parseIp(cfg.ip || '') != null) Object.assign(i, { ip: cfg.ip, mask: cfg.mask || '255.255.255.0', gateway: cfg.gw || '' });
    }
  }
  return out;
}

// ───────────────────────── FI 的 CLI（IMM：唯讀） ─────────────────────────
const pad = (x, n) => String(x).padEnd(n);
const vethsOn = (state, fi) => { const dom = domainOfFi(state, fi), im = state.rt.imm; return dom && im ? (im.veth[dom.name] || []).filter((v) => v.fi === fi.id || (!v.up && v.fi == null)) : []; };
/** 管理埠的 CLI：mode 是 ''（UCS 的 CLI）、'nxos'（connect nxos）、'local'（connect local-mgmt）；回傳 { out, mode } */
export function immShow(state, fi, line, mode = '') {
  const s = line.trim().replace(/\s+/g, ' '), dom = domainOfFi(state, fi), I = intersightOf(state);
  const res = (out, m = mode) => ({ out, mode: m });
  if (/^exit$/i.test(s)) return res([], '');
  if (/^(conf|configure)( t| terminal)?$/i.test(s) || /^(interface|vlan|feature|hostname|scope|create|set|commit-buffer)\b/i.test(s)) return res(['% Invalid command at \'^\' marker.', '↳ Intersight Managed Mode 的 FI 不能在本機設定：VLAN、埠的角色、vNIC 都是 Intersight 的 policy，部署 profile 才會推到 FI']);
  if (mode === '') {
    if (/^connect nxos( [ab])?$/i.test(s)) return res([], 'nxos');
    if (/^connect local-mgmt( [ab])?$/i.test(s)) return res([], 'local');
    if (/^show (version|fabric-interconnect)/i.test(s)) {
      const both = [dom.A, dom.B].filter(Boolean);
      return res(['Fabric Interconnect:', ...both.map((x) => `    ${x.ucsFabric || 'A'}   ${pad(pidOf(x), 14)}${pad(ucsSerial(x), 14)}Management Mode: Intersight`), '', `System version: 4.3(4a)`]);
    }
    return res(['% Invalid command at \'^\' marker.', '↳ 可以用：connect nxos（看埠、VLAN、Veth 與 pinning）、connect local-mgmt（看叢集）、show fabric-interconnect']);
  }
  if (mode === 'local') {
    if (/^show cluster (extended-)?state$/i.test(s)) {
      const dn = (x) => !x || (state.down || {})[x.id];
      return res([`Cluster Id: 0x${(hash('cl/' + dom.deviceId) >>> 0).toString(16).padStart(8, '0')}-${(hash(dom.name) >>> 0).toString(16).padStart(8, '0')}`, '',
        `A: ${dn(dom.A) ? 'DOWN, INAPPLICABLE' : 'UP, PRIMARY'}`, `B: ${dn(dom.B) ? 'DOWN, INAPPLICABLE' : dn(dom.A) ? 'UP, PRIMARY' : 'UP, SUBORDINATE'}`, '', dn(dom.A) || dn(dom.B) ? 'HA NOT READY' : 'HA READY']);
    }
    if (/^show mgmt-ip-debug/i.test(s) || /^ping /i.test(s)) return res(['% 這個指令沒有做：Device Connector 的狀態請看「Device Console」']);
    return res(['% Invalid command at \'^\' marker.', '↳ 可以用：show cluster state、exit']);
  }
  // NX-OS（唯讀）
  const f = fi.ucsFabric || 'A';
  const ap = I && dom && (I.domainProfiles.find((x) => x.target === dom.name && x.applied) || {}).applied;
  const roles = ap ? ap.roles[f] : {};
  const vs = vethsOn(state, fi);
  if (/^show int(erface)? br(ief)?$/i.test(s)) {
    const o = ['', '--------------------------------------------------------------------------------', 'Ethernet      VLAN    Type Mode   Status  Reason                   Speed     Port', 'Interface                                                                    Ch #', '--------------------------------------------------------------------------------'];
    for (const p of fi.ports.filter((x) => !x.mgmt && !x.fc)) {
      const pc = fi.sw.ports[p.id], up = !pc.shut && state.rt.links[fi.id + ':' + p.id], role = roles[p.id];
      const why = up ? 'none' : !role ? 'Administratively down' : pc.shut ? 'Administratively down' : 'Link not connected';
      o.push(`${pad(p.id, 14)}${pad(pc.native || 1, 8)}eth  trunk  ${pad(up ? 'up' : 'down', 8)}${pad(why, 25)}${pad(p.media === 'qsfp' ? '100G(D)' : '25G(D)', 10)}--`);
    }
    o.push('', '-------------------------------------------------------------------------------', 'Vethernet     VLAN    Type Mode   Status  Reason                   Speed', '-------------------------------------------------------------------------------');
    for (const v of vs) o.push(`${pad('Veth' + v.veth, 14)}${pad(v.native ?? 1, 8)}virt trunk  ${pad(v.up ? 'up' : 'down', 8)}${pad(v.up ? 'none' : v.why, 25)}auto`);
    o.push('', '-------------------------------------------------------------------------------', 'Port   VRF          Status IP Address                              Speed    MTU', '-------------------------------------------------------------------------------');
    const mi = fi.ifaces.find((i) => i.id === 'mgmt0');
    o.push(`mgmt0  --           up     ${pad(mi && mi.ip ? mi.ip : '--', 40)}1000     1500`);
    return res(o);
  }
  if (/^show vlan( brief)?$/i.test(s)) {
    const o = ['', 'VLAN Name                             Status    Ports', '---- -------------------------------- --------- -------------------------------'];
    for (const v of fi.sw.vlans) {
      const ports = [...fi.ports.filter((p) => !p.mgmt && !p.fc && !fi.sw.ports[p.id].shut && String(fi.sw.ports[p.id].allowed).split(',').map(Number).includes(v.id)).map((p) => p.id),
        ...vs.filter((x) => x.up && x.vlans.includes(v.id)).map((x) => 'Veth' + x.veth)];
      o.push(`${pad(v.id, 5)}${pad(v.name, 33)}active    ${ports.join(', ')}`);
    }
    return res(o);
  }
  if (/^show pinning server(-interfaces)?$/i.test(s)) {
    const up = Object.entries(roles).filter(([pid, r]) => r === 'uplink' && state.rt.links[fi.id + ':' + pid]).map(([pid]) => pid);
    const o = ['', '---------------+---------+------------------------+-----------------', 'SIF Interface   Sticky    Pinned Border Interface  Pinned Duration', '---------------+---------+------------------------+-----------------'];
    vs.forEach((v, k) => o.push(`${pad('Veth' + v.veth, 16)}${pad('No', 10)}${pad(v.up && up.length ? up[k % up.length] : '', 25)}${v.up ? '00:12:31' : ''}`));
    return res(o);
  }
  if (/^show pinning border(-interfaces)?$/i.test(s)) {
    const up = Object.entries(roles).filter(([pid, r]) => r === 'uplink').map(([pid]) => pid);
    const live = up.filter((pid) => state.rt.links[fi.id + ':' + pid]);
    const o = ['', '--------------------+---------+----------------------------------------', 'Border Interface     Status    SIFs', '--------------------+---------+----------------------------------------'];
    for (const pid of up) {
      const k = live.indexOf(pid), sifs = k < 0 ? [] : vs.filter((v) => v.up).filter((_, n) => n % live.length === k).map((v) => 'Veth' + v.veth);
      o.push(`${pad(pid, 21)}${pad(k < 0 ? 'Down' : 'Active', 10)}${sifs.join(' ')}`);
    }
    if (!up.length) o.push('（沒有 Ethernet Uplink：port policy 裡沒有設 Ethernet Uplink 的埠，或 domain profile 還沒有部署）');
    return res(o);
  }
  if (/^show mac address-table$/i.test(s)) {
    const o = ['Legend: ', '        * - primary entry, G - Gateway MAC, (R) - Routed MAC, O - Overlay MAC', '   VLAN     MAC Address      Type      age     Secure NTFY Ports', '---------+-----------------+--------+---------+------+----+------------------'];
    for (const v of vs.filter((x) => x.up)) o.push(`* ${pad(v.native ?? v.vlans[0], 8)}${pad(v.mac.replace(/:/g, '').replace(/(.{4})(?!$)/g, '$1.'), 18)}static   -         F      F    Veth${v.veth}`);
    return res(o);
  }
  return res(['% Invalid command at \'^\' marker.', '↳ NX-OS（唯讀）可以用：show interface brief、show vlan brief、show pinning server-interfaces、show pinning border-interfaces、show mac address-table、exit']);
}
