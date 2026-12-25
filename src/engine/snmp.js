// SNMP：網路設備上的代理 (agent)、網管伺服器 (NMS) 的輪詢、設備主動送出的 Trap
//
// 設備（mgmt）：snmp 'v2c' | 'v3' | 'off'、community、snmpAcl（只允許這個標準 ACL 的來源查詢）、
//               snmpUser { user, auth, priv }（v3，authPriv）、trapHosts [{ ip, ver, name }]、traps（開啟 Trap）、
//               location、contact；FortiGate 另外要 snmpAgent（config system snmp sysinfo 的 status enable）
// 網管伺服器：  d.nms = { targets: [{ ip, ver, community, user, auth, priv }] }，services 裡有 UDP 162（接收 Trap）
// 結果：        state.dyn.nms[伺服器][目標 IP] = { ok, why, t, sys, ifs, hist }，以及 state.dyn.nms[伺服器].traps
import { transact, ifaceMac, macOf } from './sim.js';
import { counters } from './wire.js';
import { linkInfo, portSpeed } from './model.js';
import { parseIp, parseCidr, netOf, fmtIp, parseMask, maskOf } from './ip.js';
import { isNexus } from './mtu.js';
import { uptimeOf, longIf, vtyRows, ntpServers } from './ops.js';
import { mgmtSpec } from './mgmtsrc.js';
import { isIos } from './ios.js';
import { sysDescrOf } from './disc.js';
import { PLATFORM } from './files.js';
import { tunOverhead } from './sim/gre.js';
import { arpRows } from './sim/l2.js';

export const POLL = 60; // 網管伺服器每 60 秒輪詢一次
const HIST = 30;

/** 這台設備的 SNMP 代理有沒有在 UDP 161 上聽 */
export function agentOn(d) {
  const m = d.mgmt;
  if (!m) return false;
  if (d.kind === 'firewall') return !!m.snmpAgent && (m.snmp === 'v2c' || m.snmp === 'v3');
  return m.snmp === 'v2c' || m.snmp === 'v3';
}

const inList = (list, ip) => list.some((s) => {
  const c = parseCidr(String(s).includes('/') ? s : s + '/32');
  return c && netOf(ip, c.bits) === c.net;
});

/**
 * 收到一個查詢之後，代理要不要回答。回傳 null 代表回答，否則回傳原因。
 * v1 / v2c 的 community 不對、來源不在允許的清單裡：設備什麼都不回（對方只會等到逾時）
 */
export function authorize(state, d, req, src) {
  const m = d.mgmt;
  if (req.ver === 'v3') {
    if (m.snmp !== 'v3' || !m.snmpUser) return `${d.name} 沒有設定 SNMPv3 使用者（unknown user name）`;
    const u = m.snmpUser;
    if (req.user !== u.user) return `${d.name} 沒有 ${req.user} 這個 SNMPv3 使用者（usmStatsUnknownUserNames）`;
    if (req.auth !== u.auth) return `SNMPv3 的認證密碼不對（usmStatsWrongDigests）`;
    if (req.priv !== u.priv) return 'SNMPv3 的加密密碼不對：回應解不開（decryption error）';
    return null;
  }
  if (m.snmp !== 'v2c') return `${d.name} 的 SNMP 是 ${m.snmp === 'v3' ? 'v3（不接受 v2c 的 community）' : '關閉的'}，沒有回應`;
  if (req.community !== (m.community || '')) {
    const bad = (state.dyn.snmpBad ||= {});
    bad[d.id] = (bad[d.id] || 0) + 1;
    queueTrap(state, d, 'authenticationFailure', {});
    return `community「${req.community}」不對，${d.name} 直接丟掉這個查詢（沒有回應，只會等到逾時）`;
  }
  if (d.kind === 'firewall' && (m.snmpHosts || []).length && !inList(m.snmpHosts, src)) return `來源 ${fmtIp(src)} 不在 FortiGate 的 SNMP hosts 清單裡`;
  if (m.snmpAcl && !aclPermits(d, m.snmpAcl, src)) return `來源 ${fmtIp(src)} 不在 community 綁定的 ACL「${m.snmpAcl}」允許的範圍裡`;
  return null;
}

/** 標準 ACL（具名的或編號的）有沒有放行這個來源；找不到這個 ACL 就全部拒絕 */
function aclPermits(d, name, ip) {
  const std = (d.stdAcls || {})[name];
  if (std) return inList(std, ip);
  for (const r of (d.aclDefs || {})[name] || []) {
    const s = String(r.src || 'any');
    if (s === 'any' || inList([s], ip)) return r.action === 'permit';
  }
  return false;
}

/** 代理回答的內容：系統資訊與每個介面的計數器（64 位元的 ifHCInOctets / ifHCOutOctets） */
function walk(state, d) {
  const ifs = {};
  for (const p of d.ports) {
    const up = !!state.rt.links[d.id + ':' + p.id];
    const li = up && linkInfo(state, d.id, p.id), c = counters(state, d.id, p.id);
    ifs[p.id] = { name: p.label, up, susp: ((d.rt.lag || {})[p.id] || {}).state === 'suspended', speed: li ? li.speed : 0, duplex: li ? li.duplex : '', in: c.ib, out: c.ob, inErr: c.crc + c.runts, outErr: c.late };
  }
  return { sys: { name: d.name, uptime: uptimeOf(state, d), descr: `${d.model} ${d.fw ? d.fw.ver : ''}`.trim(), location: d.mgmt.location || '', contact: d.mgmt.contact || '' }, ifs };
}

/** 網管伺服器輪詢一台設備；回傳這一次的結果（網管裡的紀錄之後還會被下一次輪詢更新） */
export function pollOne(state, nms, t) {
  const ip = parseIp(t.ip || '');
  const store = ((state.dyn.nms ||= {})[nms.id] ||= { targets: {}, traps: [] });
  const rec = (store.targets[t.ip] ||= { hist: {} });
  rec.t = state.clock;
  if (ip == null) { Object.assign(rec, { ok: false, why: 'IP 位址不正確' }); return { ...rec }; }
  const req = t.ver === 'v3' ? { ver: 'v3', user: t.user || '', auth: t.auth || '', priv: t.priv || '' } : { ver: 'v2c', community: t.community || '' };
  const res = transact(state, nms.id, { proto: 'udp', dst: ip, dport: 161, data: { snmp: req } });
  if (!res.ok) { Object.assign(rec, { ok: false, why: res.reason }); return { ...rec }; }
  const d = state.devices[res.responder];
  const why = authorize(state, d, req, res.seenSrc ?? res.srcIp);
  if (why) { Object.assign(rec, { ok: false, why, dev: d.id }); return { ...rec }; }
  const now = walk(state, d), prev = rec.raw, dt = prev ? state.clock - prev.t : 0;
  // 使用率 = 這段時間多出來的位元組 × 8 ÷ (時間 × 速率)
  for (const [pid, x] of Object.entries(now.ifs)) {
    const p = prev && prev.ifs[pid];
    x.util = p && dt > 0 && x.speed ? { in: Math.min(100, ((x.in - p.in) * 8 * 100) / (dt * x.speed * 1e6)), out: Math.min(100, ((x.out - p.out) * 8 * 100) / (dt * x.speed * 1e6)) } : null;
    x.errD = p && dt > 0 ? x.inErr - p.inErr + (x.outErr - p.outErr) : 0;
    if (x.util) { const h = (rec.hist[pid] ||= []); h.push({ t: state.clock, in: x.util.in, out: x.util.out }); if (h.length > HIST) h.shift(); }
  }
  Object.assign(rec, { ok: true, why: '', dev: d.id, sys: now.sys, ifs: now.ifs, raw: { t: state.clock, ifs: now.ifs } });
  return { ...rec };
}

/** 每次重新計算之後：到了輪詢的時間就把每一個目標問一次 */
export function nmsTick(state) {
  const down = state.down || {}, booting = state.rt.booting || {};
  for (const d of Object.values(state.devices)) {
    if (!d.nms || down[d.id] || state.rt.off[d.id] || booting[d.id] > 0) continue;
    const store = ((state.dyn.nms ||= {})[d.id] ||= { targets: {}, traps: [] });
    if (store.last != null && state.clock - store.last < POLL) continue;
    store.last = state.clock;
    for (const t of d.nms.targets || []) if (t.ip) pollOne(state, d, t);
    for (const k of Object.keys(store.targets)) if (!(d.nms.targets || []).some((t) => t.ip === k)) delete store.targets[k];
  }
}

// ───────────────────────── Trap ─────────────────────────

/** 設備發生事件（介面斷線、重新開機、community 錯誤）時，送給設定好的 Trap 接收端 */
export function queueTrap(state, d, kind, info) {
  const m = d.mgmt;
  if (!m || !agentOn(d) || !state.dyn) return;
  const hosts = d.kind === 'firewall' ? (m.snmpHosts || []).map((h) => ({ ip: h.split('/')[0], ver: m.snmp, name: m.snmp === 'v3' ? (m.snmpUser || {}).user : m.community })) : m.traps ? m.trapHosts || [] : [];
  for (const h of hosts) (state.dyn.trapbox ||= []).push({ dev: d.id, ip: h.ip, ver: h.ver || 'v2c', name: h.name || '', kind, info, t: state.clock });
}

/** 把排隊的 Trap 送出去（UDP 162，沒有確認，送不到就掉了） */
export function flushTraps(state) {
  const box = state.dyn.trapbox;
  if (!box || !box.length) return;
  state.dyn.trapbox = [];
  for (const x of box) {
    const d = state.devices[x.dev], ip = parseIp(x.ip || '');
    if (!d || ip == null) continue;
    const r = transact(state, x.dev, { proto: 'udp', dst: ip, dport: 162, quiet: true, data: { snmp: { ver: x.ver, community: x.name, user: x.name, trap: x.kind } } });
    if (!r.ok) continue;
    const recv = state.devices[r.responder];
    if (!recv || !recv.nms) continue;
    const store = ((state.dyn.nms ||= {})[recv.id] ||= { targets: {}, traps: [] });
    store.traps.push({ t: state.clock, from: fmtIp(r.seenSrc ?? r.srcIp), dev: d.id, kind: x.kind, info: x.info, ver: x.ver });
    if (store.traps.length > 100) store.traps.shift();
  }
}

// ───────────────────────── MIB：snmpget / snmpwalk / snmpset（主機上的 net-snmp） ─────────────────────────
// 代理回答 system 群組、ifTable 與 ifXTable。可以寫的只有 sysContact、sysName、sysLocation、ifAlias（介面的 description）
// 與 ifAdminStatus（把介面關掉 / 打開）：RW 的 community 被猜到，對方不用登入就能把你的介面關掉。

const SYS = '1.3.6.1.2.1.1', IFN = '1.3.6.1.2.1.2.1', IFT = '1.3.6.1.2.1.2.2.1', IFX = '1.3.6.1.2.1.31.1.1.1';
/** net-snmp 印 Timeticks 的寫法：(百分之一秒) 幾天, 時:分:秒.xx */
export function timeticks(secs) {
  const t = Math.round(secs * 100), d = Math.floor(t / 8640000), r = t % 8640000;
  const p2 = (n) => String(n).padStart(2, '0');
  const hms = `${Math.floor(r / 360000)}:${p2(Math.floor((r % 360000) / 6000))}:${p2(Math.floor((r % 6000) / 100))}.${p2(r % 100)}`;
  return `(${t}) ${d ? `${d} day${d > 1 ? 's' : ''}, ` : ''}${hms}`;
}
const cmpOid = (a, b) => {
  const x = a.split('.'), y = b.split('.');
  for (let k = 0; k < Math.max(x.length, y.length); k++) { const d = (+x[k] || 0) - (+y[k] || 0) || (x[k] == null ? -1 : y[k] == null ? 1 : 0); if (d) return d; }
  return 0;
};
const portShut = (d, pid) => !!(d.sw && d.sw.ports[pid] && d.sw.ports[pid].shut) || d.ifaces.some((i) => i.shut && i.bind.t === 'port' && i.bind.port === pid);
/** 介面的 description 存在哪裡：交換埠的設定，或綁在這個埠上的第三層介面 */
const descHost = (d, pid) => (d.sw && d.sw.ports[pid]) || d.ifaces.find((i) => i.bind.t === 'port' && i.bind.port === pid) || null;

const IFTYPE = { 1: 'other', 6: 'ethernetCsmacd', 23: 'ppp', 24: 'softwareLoopback', 53: 'propVirtual', 131: 'tunnel', 135: 'l2vlan', 161: 'ieee8023adLag', 209: 'bridge' };
const ADMIN = { 1: 'up(1)', 2: 'down(2)', 3: 'testing(3)' }, OPER = { 1: 'up(1)', 2: 'down(2)', 3: 'testing(3)', 4: 'unknown(4)' };
/** 這台設備的代理用哪一種 ifIndex 的編法（null：其他廠商，實體埠照順序 1、2、3…） */
function ifScheme(d) {
  if (d.kind === 'firewall') return 'fortios';
  if (!isIos(d)) return null;
  if (d.model === 'c8300') return 'xer';
  return { c2960cx: 'classic', cat9k: 'xesw', isr4300: 'xer', n9k: 'nxos' }[PLATFORM[d.model]] || null;
}
/**
 * ifTable 的每一列：實體埠與虛擬介面（第 66 階段 (k12)，照 LibreNMS 收的實機 snmpwalk）。
 * ifIndex：傳統 IOS（2960-CX）VLAN 介面 = VLAN 號碼、Port-channel N = 5000 + N、Gi0/x = 10100 + x、Null0 = 10501；
 * IOS XE 照開機建立的順序連號（Catalyst 9300：Gi0/0、前面板的埠、StackPort、Null0、unrouted VLAN、Vlan1；ISR / Catalyst 8300：實體埠、VoIP-Null0、Null0），之後是設定建立的；
 * NX-OS 是編碼過的（mgmt0 0x5000000、Ethernet 0x1A000000、Vlan 0x9010000、loopback 0x14000000、port-channel 0x16000000、nve 0x49000000）；FortiOS 連號。
 * 設定建立的介面遊戲沒有記先後，照設定裡的順序；虛擬介面的位元組計數器是 0
 */
function ifEntries(state, d, w) {
  const sch = ifScheme(d), nx = sch === 'nxos', out = [], MAXB = 4294967295;
  const zero = { in: 0, out: 0, inErr: 0, outErr: 0 };
  const phys = (p) => {
    const x = w.ifs[p.id], l3 = d.ifaces.filter((i) => i.bind.t === 'port' && i.bind.port === p.id), i = l3[0], pc = d.sw && d.sw.ports[p.id], sp = x.speed || portSpeed(d, p);
    return { descr: longIf(p.label), name: p.label, type: 6, mtu: (i && +i.mtu) || 1500, bps: sp * 1e6, hs: sp, mac: i ? ifaceMac(d, i) : macOf(d.id, p.id, d.model),
      adm: portShut(d, p.id) ? 2 : 1, oper: x.up && !x.susp ? 1 : 2, in: x.in, out: x.out, inErr: x.inErr, outErr: x.outErr, l3, shutObjs: [pc, i].filter(Boolean), descObj: descHost(d, p.id) };
  };
  if (!sch) { d.ports.forEach((p, k) => out.push({ idx: k + 1, ...phys(p) })); return out; }
  // 設備自己就有的（沒有對應的設定）：Null0、VoIP-Null0、unrouted VLAN、StackPort、FortiGate 的 ssl.root……
  const fixed = (descr, name, type, o = {}) => ({ descr, name, type, mtu: 1500, bps: 0, hs: 0, mac: '', adm: 1, oper: 1, ...zero, l3: [], shutObjs: [], descObj: null, ...o });
  const null0 = (name) => fixed(name, name === 'Null0' ? 'Nu0' : 'Vo0', 1, { bps: 1e10, hs: 10000 });
  const kbit = (k) => ({ bps: k * 1000, hs: Math.round(k / 1000) });
  // 設定出來的介面（遊戲的 d.ifaces）：頻寬照 show interfaces 的 BW（Loopback 8000000、SVI 1000000、Tunnel 100、Dialer 56 kbit/s），bandwidth 指令優先
  const virt = (i) => {
    const t = i.bind.t, n = i.bind.n, rt = i.rt || {}, bw = +i.bandwidth > 0 ? +i.bandwidth : 0;
    const st = { adm: i.shut ? 2 : 1, oper: rt.link && !i.shut ? 1 : 2, ...zero, l3: [i], shutObjs: [i], descObj: i };
    if (t === 'svi') return { descr: 'Vlan' + i.bind.vlan, name: (nx ? 'Vlan' : 'Vl') + i.bind.vlan, type: 53, mtu: +i.mtu || 1500, ...kbit(bw || 1000000), mac: ifaceMac(d, i), ...st };
    if (t === 'loop') return { descr: (nx ? 'loopback' : 'Loopback') + n, name: (nx ? 'loopback' : 'Lo') + n, type: 24, mtu: nx ? 1500 : 1514, ...kbit(bw || 8000000), mac: '', ...st };
    if (t === 'sub') {
      const p = d.ports.find((x) => x.id === i.bind.port), sp = (p && (w.ifs[p.id].speed || portSpeed(d, p))) || 0;
      return { descr: longIf(i.label), name: i.label, type: 135, mtu: +i.mtu || 1500, ...(bw ? kbit(bw) : { bps: sp * 1e6, hs: sp }), mac: ifaceMac(d, i), ...st };
    }
    // Tunnel 的 MTU 跟 show interfaces 一樣（cli-tun.js 的 tunnelDetail）
    if (t === 'gre') return { descr: 'Tunnel' + n, name: 'Tu' + n, type: 131, mtu: ((rt.tun || {}).mtu || 1476) + tunOverhead(i) + 16416, ...kbit(bw || 100), mac: '', ...st };
    if (t === 'dialer') return { descr: 'Dialer' + n, name: 'Di' + n, type: 23, mtu: +i.mtu || 1500, ...kbit(bw || 56), mac: '', ...st };
    if (t === 'bridge' && sch === 'fortios') return { descr: i.id, name: i.id, type: 209, mtu: +i.mtu || 1500, bps: 1e9, hs: 1000, mac: ifaceMac(d, i), ...st };
    return null;
  };
  // Port-channel：成員埠在 channel-group N 裡就有；速率是 up 的成員加起來，MAC 是第一個成員的；ifAdminStatus 改的是全部成員（interface port-channel 的設定套用到成員）
  const lags = d.sw ? [...new Set(d.ports.map((p) => +(d.sw.ports[p.id] || {}).lag).filter((n) => n > 0))].sort((a, b) => a - b) : [];
  const po = (n) => {
    const mem = d.ports.filter((p) => +((d.sw.ports[p.id] || {}).lag) === n), up = mem.filter((p) => w.ifs[p.id].up && !w.ifs[p.id].susp), sp = up.reduce((s, p) => s + (w.ifs[p.id].speed || portSpeed(d, p)), 0);
    return { descr: (nx ? 'port-channel' : 'Port-channel') + n, name: (nx ? 'port-channel' : 'Po') + n, type: nx ? 161 : 53, mtu: 1500, bps: sp * 1e6, hs: sp, mac: macOf(d.id, mem[0].id, d.model),
      adm: mem.every((p) => portShut(d, p.id)) ? 2 : 1, oper: up.length ? 1 : 2, ...zero, l3: [], shutObjs: mem.map((p) => d.sw.ports[p.id]).filter(Boolean), descObj: null };
  };
  const own = d.ifaces.filter((i) => i.bind.t !== 'port').map((i) => [i, virt(i)]).filter((x) => x[1]);
  let k = 0;
  const seq = (e) => out.push({ idx: ++k, ...e });
  if (sch === 'classic') {
    d.ports.forEach((p, j) => { const m = p.label.match(/^(Gi|Fa)(\d+)\/(?:(\d+)\/)?(\d+)$/); out.push({ idx: m ? (m[1] === 'Fa' ? 10000 : 10100) + (m[3] != null ? (+m[2] - 1) * 500 : 0) + +m[4] : 10101 + j, ...phys(p) }); });
    for (const [i, e] of own) if (i.bind.t === 'svi') out.push({ idx: i.bind.vlan, ...e });
    for (const n of lags) out.push({ idx: 5000 + n, ...po(n) });
    out.push({ idx: 10501, ...null0('Null0') });
  } else if (sch === 'nxos') {
    d.ports.forEach((p, j) => { const m = p.label.match(/^Eth(\d+)\/(\d+)$/); out.push({ idx: p.label === 'mgmt0' ? 83886080 : m ? 436207616 + (+m[1] - 1) * 524288 + (+m[2] - 1) * 512 : 436207616 + j * 512, ...phys(p) }); });
    for (const [i, e] of own) {
      if (i.bind.t === 'svi') out.push({ idx: 151060480 + i.bind.vlan, ...e });
      else if (i.bind.t === 'loop') out.push({ idx: 335544320 + i.bind.n, ...e });
    }
    for (const n of lags) out.push({ idx: 369098752 + n - 1, ...po(n) });
    if (d.nve) out.push({ idx: 1224736769, ...fixed('nve1', 'nve1', 135, { mtu: 9216, adm: d.nve.shut ? 2 : 1, oper: (d.rt.nve || {}).up ? 1 : 2, shutObjs: [d.nve] }) });
  } else if (sch === 'xesw') {
    // IOS XE 17 的 Catalyst 9400 / 9500（LibreNMS）：管理埠、前面板、Null0、unrouted VLAN、Vlan1；9300 可以堆疊，前面板之後有 StackPort（16.6 的 9300 也是）；單機沒有接堆疊線，StackPort 是 down（推的）
    const mg = d.ports.find((p) => p.label === 'Gi0/0');
    if (mg) seq(phys(mg));
    for (const p of d.ports) if (p !== mg) seq(phys(p));
    seq(fixed('StackPort1', 'StackPort1', 53, { mtu: 0, bps: MAXB, hs: 480000, oper: 2 }));
    for (const s of ['StackSub-St1-1', 'StackSub-St1-2']) seq(fixed(s, s, 53, { mtu: undefined, bps: MAXB, hs: 240000, adm: 2, oper: 2 }));
    seq(null0('Null0'));
    const dflt = [1, 1002, 1004, 1005, 1003];
    for (const v of dflt) seq(fixed('unrouted VLAN ' + v, 'VLAN-' + v, 135));
    const v1 = own.find(([i]) => i.bind.t === 'svi' && i.bind.vlan === 1);
    if (v1) seq(v1[1]);
    for (const n of lags) seq(po(n));
    for (const x of own) if (x !== v1) seq(x[1]);
    for (const v of ((d.sw && d.sw.vlans) || []).map((x) => +x.id).filter((v) => !dflt.includes(v)).sort((a, b) => a - b)) seq(fixed('unrouted VLAN ' + v, 'VLAN-' + v, 135));
  } else if (sch === 'xer') {
    for (const p of d.ports) seq(phys(p));
    seq(null0('VoIP-Null0'));
    seq(null0('Null0'));
    for (const [, e] of own) seq(e);
  } else {
    // FortiOS：實體埠之後是 ssl.root、hard-switch、naf.root、l2t.root，再來是 IPsec 通道（FortiGate 60F 的 snmpwalk；樣本少，順序有一部分是推的）
    for (const p of d.ports) seq(phys(p));
    seq(fixed('ssl.root', 'ssl.root', 131));
    for (const [i, e] of own) if (i.bind.t === 'bridge') seq(e);
    seq(fixed('naf.root', 'naf.root', 131));
    seq(fixed('l2t.root', 'l2t.root', 131));
    for (const t of d.vpns || []) seq(fixed(t.name, t.name, 131, { bps: 1e9, hs: 1000, oper: t.rt && t.rt.up ? 1 : 2 }));
  }
  return out.sort((a, b) => a.idx - b.idx);
}

/** 這台設備的代理看得到的每一個物件，照 OID 排好：[{ oid, name, type, val, set }]（set：可以寫的物件，傳回錯誤訊息或 null） */
export function mibRows(state, d) {
  const w = walk(state, d), m = d.mgmt, rows = [];
  const add = (oid, name, type, val, set) => rows.push({ oid, name, type, val, ...(set ? { set } : {}) });
  const str = (obj, key) => (t, v) => { if (t !== 's') return 'wrongType'; if (v) obj[key] = v; else delete obj[key]; return null; };
  const ent = isIos(d) ? '9.1' : d.kind === 'firewall' ? '12356.101.1' : '8072.3.2.10';
  // IOS 的 sysDescr：show version 開頭那四行（\r\n 接起來），NX-OS 是一行（disc.js 的 sysDescrOf）；DisplayString 最多 255 個位元組，超過的截掉（ISR 的 17.9.5a 截在「by m」）
  add(SYS + '.1.0', 'SNMPv2-MIB::sysDescr.0', 'STRING', isIos(d) ? sysDescrOf(d).slice(0, 255) : w.sys.descr);
  add(SYS + '.2.0', 'SNMPv2-MIB::sysObjectID.0', 'OID', 'SNMPv2-SMI::enterprises.' + ent);
  add(SYS + '.3.0', 'DISMAN-EVENT-MIB::sysUpTimeInstance', 'Timeticks', timeticks(w.sys.uptime));
  add(SYS + '.4.0', 'SNMPv2-MIB::sysContact.0', 'STRING', w.sys.contact, str(m, 'contact'));
  add(SYS + '.5.0', 'SNMPv2-MIB::sysName.0', 'STRING', w.sys.name, (t, v) => { if (t !== 's') return 'wrongType'; if (!v) return 'wrongValue'; d.name = v; return null; });
  add(SYS + '.6.0', 'SNMPv2-MIB::sysLocation.0', 'STRING', w.sys.location, str(m, 'location'));
  add(SYS + '.7.0', 'SNMPv2-MIB::sysServices.0', 'INTEGER', d.kind === 'switch' || d.kind === 'mswitch' ? '6' : '78');
  const IF = ifEntries(state, d, w);
  add(IFN + '.0', 'IF-MIB::ifNumber.0', 'INTEGER', String(IF.length));
  // 一欄一欄加：值是 undefined 的那一列沒有這個物件（例如 StackSub 沒有 ifMtu）
  const col = (base, n, name, type, of, setter) => { for (const e of IF) { const v = of(e); if (v !== undefined) add(`${base}.${n}.${e.idx}`, `IF-MIB::${name}.${e.idx}`, type, String(v), setter && ((t, x) => setter(e, t, x))); } };
  const hexMac = (a) => String(a || '').split(':').map((h) => h.replace(/^0/, '')).join(':');
  col(IFT, 1, 'ifIndex', 'INTEGER', (e) => e.idx);
  col(IFT, 2, 'ifDescr', 'STRING', (e) => e.descr);
  col(IFT, 3, 'ifType', 'INTEGER', (e) => `${IFTYPE[e.type]}(${e.type})`);
  col(IFT, 4, 'ifMtu', 'INTEGER', (e) => e.mtu);
  col(IFT, 5, 'ifSpeed', 'Gauge32', (e) => Math.min(4294967295, e.bps));
  col(IFT, 6, 'ifPhysAddress', 'STRING', (e) => hexMac(e.mac));
  col(IFT, 7, 'ifAdminStatus', 'INTEGER', (e) => ADMIN[e.adm], (e, t, v) => {
    if (t !== 'i') return 'wrongType';
    if (v !== '1' && v !== '2') return 'wrongValue';
    if (!e.shutObjs.length) return 'inconsistentValue';
    for (const o of e.shutObjs) { if (v === '2') o.shut = true; else delete o.shut; }
    return null;
  });
  col(IFT, 8, 'ifOperStatus', 'INTEGER', (e) => OPER[e.oper]);
  col(IFT, 10, 'ifInOctets', 'Counter32', (e) => e.in % 4294967296);
  col(IFT, 14, 'ifInErrors', 'Counter32', (e) => e.inErr);
  col(IFT, 16, 'ifOutOctets', 'Counter32', (e) => e.out % 4294967296);
  col(IFT, 20, 'ifOutErrors', 'Counter32', (e) => e.outErr);
  col(IFX, 1, 'ifName', 'STRING', (e) => e.name);
  col(IFX, 6, 'ifHCInOctets', 'Counter64', (e) => e.in);
  col(IFX, 10, 'ifHCOutOctets', 'Counter64', (e) => e.out);
  col(IFX, 15, 'ifHighSpeed', 'Gauge32', (e) => e.hs);
  col(IFX, 18, 'ifAlias', 'STRING', (e) => (e.descObj || {}).desc || '', (e, t, v) => { const o = e.descObj; if (t !== 's') return 'wrongType'; if (!o) return 'inconsistentValue'; if (v) o.desc = v; else delete o.desc; return null; });
  // IP-MIB 的 ipAddrTable（RFC 1213）：ifTable 裡的介面（實體埠上的與 SVI、Loopback、子介面、Tunnel 這些虛擬介面）有 IPv4 位址的，索引是位址。管理上關掉的介面位址還在（設定的那個）。
  // ipAdEntBcastAddr 都是 1；ipAdEntReasmMaxSize：IOS / IOS XE 是 18024（Catalyst 9300 的 snmpwalk），FortiOS 是 65535（Fortinet 的文件）。
  // NX-OS 只列預設 VRF 的（mgmt0 在 management VRF 裡，代理沒有列）
  const nx = isNexus(d), reasm = d.kind === 'firewall' ? 65535 : 18024, IPA = '1.3.6.1.2.1.4.20.1';
  const v4 = (i) => {
    if (i.rt && i.rt.ip != null) return { ip: i.rt.ip >>> 0, bits: i.rt.bits };
    if (i.shut && i.mode === 'static') { const ip = parseIp(i.ip), bits = parseMask(i.mask); if (ip != null && bits != null) return { ip: ip >>> 0, bits }; }
    return null;
  };
  for (const e of IF) {
    for (const i of e.l3) {
      const a = v4(i);
      if (!a || (nx && i.vrf && i.vrf !== 'default')) continue;
      const ip = fmtIp(a.ip);
      add(`${IPA}.1.${ip}`, `IP-MIB::ipAdEntAddr.${ip}`, 'IpAddress', ip);
      add(`${IPA}.2.${ip}`, `IP-MIB::ipAdEntIfIndex.${ip}`, 'INTEGER', String(e.idx));
      add(`${IPA}.3.${ip}`, `IP-MIB::ipAdEntNetMask.${ip}`, 'IpAddress', fmtIp(maskOf(a.bits) >>> 0));
      add(`${IPA}.4.${ip}`, `IP-MIB::ipAdEntBcastAddr.${ip}`, 'INTEGER', '1');
      add(`${IPA}.5.${ip}`, `IP-MIB::ipAdEntReasmMaxSize.${ip}`, 'INTEGER', String(reasm));
    }
  }
  // IP-MIB 的 ip 群組的其他物件（第 66 階段 (k13)，照一台 Catalyst 9300、IOS XE 16.6.2 的 snmpwalk）：IOS / IOS XE 才有（NX-OS 與 FortiOS 的值沒有查到）。
  // ipForwarding 沒開路由是 notForwarding(2)；ipDefaultTTL 255、ipReasmTimeout 30。ipRouteTable 不做（那台 9300 的是空的，有開路由的 IOS XE 列什麼沒有查到）
  if (isIos(d) && !nx) {
    const IP = '1.3.6.1.2.1.4', N2M = IP + '.22.1';
    add(IP + '.1.0', 'IP-MIB::ipForwarding.0', 'INTEGER', d.routing ? 'forwarding(1)' : 'notForwarding(2)');
    add(IP + '.2.0', 'IP-MIB::ipDefaultTTL.0', 'INTEGER', '255');
    add(IP + '.13.0', 'IP-MIB::ipReasmTimeout.0', 'INTEGER', '30');
    // ipNetToMediaTable：ARP 表，索引是「ifIndex.位址」；自己介面的位址也在（static(4)），學到的是 dynamic(3)（9300、2960-X 的 snmpwalk）。
    // 只有跑 ARP 的介面（乙太網路、SVI、子介面）：Loopback、Tunnel、Dialer 沒有 ARP
    const idxOf = new Map();
    for (const e of IF) if ([6, 53, 135].includes(e.type)) for (const i of e.l3) idxOf.set(i.id, e.idx);
    const n2m = (k, ip, mac, type) => {
      const a = fmtIp(ip >>> 0), x = `${k}.${a}`;
      add(`${N2M}.1.${x}`, `IP-MIB::ipNetToMediaIfIndex.${x}`, 'INTEGER', String(k));
      add(`${N2M}.2.${x}`, `IP-MIB::ipNetToMediaPhysAddress.${x}`, 'STRING', hexMac(mac));
      add(`${N2M}.3.${x}`, `IP-MIB::ipNetToMediaNetAddress.${x}`, 'IpAddress', a);
      add(`${N2M}.4.${x}`, `IP-MIB::ipNetToMediaType.${x}`, 'INTEGER', type);
    };
    for (const i of d.ifaces) if (i.rt && i.rt.ip != null && idxOf.has(i.id)) n2m(idxOf.get(i.id), i.rt.ip, i.rt.mac, 'static(4)');
    for (const r of arpRows(state, d)) if (idxOf.has(r.iface)) n2m(idxOf.get(r.iface), r.ip, r.mac, 'dynamic(3)');
  }
  // TCP-MIB 的 tcpConnTable 與 UDP-MIB 的 udpTable（RFC 1213 的舊表，只有 IPv4）：IOS / IOS XE 才有（NX-OS 與 FortiOS 列什麼沒有查到）。
  // 照 Catalyst 9300（IOS XE 16.6.2）的 snmpwalk：tcpConnTable 沒有在聽的埠（listen），只有建立好的連線（遊戲裡是 vty 的 SSH / Telnet）；
  // udpTable 的本機位址是設備自己的位址、不是 0.0.0.0（那台只有一個位址；多個位址的時候用哪個沒有查到，遊戲用第一個有位址的介面）。
  // 代理開著就有 161、162，有 NTP 的設定有 123，RADIUS 用戶端的來源埠 1645 / 1646，logging host 一個暫時的埠（49152 以上），其他照遊戲裡開著的服務
  if (isIos(d) && !nx) {
    const TC = '1.3.6.1.2.1.6.13.1', UT = '1.3.6.1.2.1.7.5.1';
    for (const v of vtyRows(state, d)) {
      const c = v.tcp;
      if (!c || typeof c.src !== 'number' || typeof c.dst !== 'number') continue;
      const l = fmtIp(c.src >>> 0), r = fmtIp(c.dst >>> 0), k = `${l}.${c.sport}.${r}.${c.dport}`;
      add(`${TC}.1.${k}`, `TCP-MIB::tcpConnState.${k}`, 'INTEGER', 'established(5)');
      add(`${TC}.2.${k}`, `TCP-MIB::tcpConnLocalAddress.${k}`, 'IpAddress', l);
      add(`${TC}.3.${k}`, `TCP-MIB::tcpConnLocalPort.${k}`, 'INTEGER', String(c.sport));
      add(`${TC}.4.${k}`, `TCP-MIB::tcpConnRemAddress.${k}`, 'IpAddress', r);
      add(`${TC}.5.${k}`, `TCP-MIB::tcpConnRemPort.${k}`, 'INTEGER', String(c.dport));
    }
    const own = d.ifaces.find((i) => i.rt && i.rt.ip != null);
    if (own) {
      const m = d.mgmt || {}, L = own.rt.ip >>> 0, socks = new Map();
      const sock = (a, p) => socks.set(`${fmtIp(a >>> 0)}.${p}`, [fmtIp(a >>> 0), p]);
      sock(L, 161); sock(L, 162);
      if (ntpServers(d).length || +m.ntpMaster > 0) sock(L, 123);
      if (d.dhcpScopes) sock(L, 67);
      if (d.radius && d.radius.ip) { sock(L, 1645); sock(L, 1646); }
      if (d.radiusServer) { sock(L, 1812); sock(L, 1813); }
      if (d.vpns && (d.vpns.length || d.ifaces.some((x) => x.tun && x.tun.prot))) { sock(L, 500); sock(L, 4500); }
      if (m.syslog && parseIp(m.syslog) != null) {
        const s = mgmtSpec(d, 'syslog').srcIp, h = [...`${d.id}/syslog/${m.syslog}`].reduce((a, ch) => Math.imul(a ^ ch.charCodeAt(0), 16777619) >>> 0, 2166136261);
        sock(s != null ? s : L, 49152 + (h % 16384));
      }
      for (const [k, [ip, p]] of socks) {
        add(`${UT}.1.${k}`, `UDP-MIB::udpLocalAddress.${k}`, 'IpAddress', ip);
        add(`${UT}.2.${k}`, `UDP-MIB::udpLocalPort.${k}`, 'INTEGER', String(p));
      }
    }
  }
  return rows.sort((a, b) => cmpOid(a.oid, b.oid));
}

// 名稱 → OID。net-snmp 認得不帶 MIB 名稱的物件（sysName.0、ifDescr）、帶 MIB 名稱的（IF-MIB::ifDescr.2）與數字（.1.3.6.1.2.1.1.5.0）
const NAMES = {
  system: SYS, sysDescr: SYS + '.1', sysObjectID: SYS + '.2', sysUpTime: SYS + '.3', sysUpTimeInstance: SYS + '.3.0', sysContact: SYS + '.4', sysName: SYS + '.5', sysLocation: SYS + '.6', sysServices: SYS + '.7',
  interfaces: '1.3.6.1.2.1.2', ifNumber: IFN, ifTable: '1.3.6.1.2.1.2.2', ifEntry: IFT, ifXTable: '1.3.6.1.2.1.31.1.1', ifXEntry: IFX, 'mib-2': '1.3.6.1.2.1',
  ifIndex: IFT + '.1', ifDescr: IFT + '.2', ifType: IFT + '.3', ifMtu: IFT + '.4', ifSpeed: IFT + '.5', ifPhysAddress: IFT + '.6', ifAdminStatus: IFT + '.7', ifOperStatus: IFT + '.8',
  ifInOctets: IFT + '.10', ifInErrors: IFT + '.14', ifOutOctets: IFT + '.16', ifOutErrors: IFT + '.20',
  ifName: IFX + '.1', ifHCInOctets: IFX + '.6', ifHCOutOctets: IFX + '.10', ifHighSpeed: IFX + '.15', ifAlias: IFX + '.18',
  ip: '1.3.6.1.2.1.4', ipForwarding: '1.3.6.1.2.1.4.1', ipDefaultTTL: '1.3.6.1.2.1.4.2', ipReasmTimeout: '1.3.6.1.2.1.4.13',
  ipNetToMediaTable: '1.3.6.1.2.1.4.22', ipNetToMediaEntry: '1.3.6.1.2.1.4.22.1', ipNetToMediaIfIndex: '1.3.6.1.2.1.4.22.1.1', ipNetToMediaPhysAddress: '1.3.6.1.2.1.4.22.1.2',
  ipNetToMediaNetAddress: '1.3.6.1.2.1.4.22.1.3', ipNetToMediaType: '1.3.6.1.2.1.4.22.1.4', ipAddrTable: '1.3.6.1.2.1.4.20', ipAddrEntry: '1.3.6.1.2.1.4.20.1', ipAdEntAddr: '1.3.6.1.2.1.4.20.1.1', ipAdEntIfIndex: '1.3.6.1.2.1.4.20.1.2',
  ipAdEntNetMask: '1.3.6.1.2.1.4.20.1.3', ipAdEntBcastAddr: '1.3.6.1.2.1.4.20.1.4', ipAdEntReasmMaxSize: '1.3.6.1.2.1.4.20.1.5',
  tcp: '1.3.6.1.2.1.6', tcpConnTable: '1.3.6.1.2.1.6.13', tcpConnEntry: '1.3.6.1.2.1.6.13.1', tcpConnState: '1.3.6.1.2.1.6.13.1.1', tcpConnLocalAddress: '1.3.6.1.2.1.6.13.1.2',
  tcpConnLocalPort: '1.3.6.1.2.1.6.13.1.3', tcpConnRemAddress: '1.3.6.1.2.1.6.13.1.4', tcpConnRemPort: '1.3.6.1.2.1.6.13.1.5',
  udp: '1.3.6.1.2.1.7', udpTable: '1.3.6.1.2.1.7.5', udpEntry: '1.3.6.1.2.1.7.5.1', udpLocalAddress: '1.3.6.1.2.1.7.5.1.1', udpLocalPort: '1.3.6.1.2.1.7.5.1.2',
};
/** 使用者打的 OID（名稱或數字）→ 數字的 OID；認不得回傳 null */
export function oidOf(text) {
  const t = String(text || '').replace(/^[\w-]+::/, '');
  if (/^\.?\d+(\.\d+)*$/.test(t)) return t.replace(/^\./, '');
  const m = t.match(/^([A-Za-z][\w-]*)((?:\.\d+)*)$/);
  return m && NAMES[m[1]] ? NAMES[m[1]] + m[2] : null;
}
/** 樹上有、但這個代理沒有實例的 OID：印成名稱（查得到的部分）加上剩下的數字 */
const nameOf = (oid) => {
  let best = null;
  for (const [n, o] of Object.entries(NAMES)) if ((oid === o || oid.startsWith(o + '.')) && (!best || o.length > best[1].length)) best = [n, o];
  if (!best || ['system', 'interfaces', 'ifTable', 'ifEntry', 'ifXTable', 'ifXEntry', 'mib-2', 'ip', 'ipAddrTable', 'ipAddrEntry', 'ipNetToMediaTable', 'ipNetToMediaEntry', 'tcp', 'tcpConnTable', 'tcpConnEntry', 'udp', 'udpTable', 'udpEntry'].includes(best[0])) {
    for (const [root, name] of [['1.3.6.1.2.1', 'SNMPv2-SMI::mib-2'], ['1.3.6.1.4.1', 'SNMPv2-SMI::enterprises'], ['1', 'iso']]) if (oid === root || oid.startsWith(root + '.')) return name + oid.slice(root.length);
    return '.' + oid;
  }
  return `${best[0].startsWith('sys') ? 'SNMPv2-MIB' : /^ip[A-Z]/.test(best[0]) ? 'IP-MIB' : best[0].startsWith('tcp') ? 'TCP-MIB' : best[0].startsWith('udp') ? 'UDP-MIB' : 'IF-MIB'}::${best[0]}${oid.slice(best[1].length)}`;
};

/**
 * 主機上的 snmpget / snmpwalk / snmpset。req：{ op: 'get' | 'walk' | 'set', ip, ver, community | user / auth / priv, oids: [數字的 OID], sets: [[oid, 型別, 值]] }
 * 回傳 { ok, lines: 照 net-snmp 的樣子印的每一行, why: 遊戲加的說明, res: 封包走過的路, changed: 設定被改了 }
 */
export function snmpAsk(state, fromId, req) {
  const cred = req.ver === 'v3' ? { ver: 'v3', user: req.user || '', auth: req.auth || '', priv: req.priv || '' } : { ver: 'v2c', community: req.community || '' };
  const res = transact(state, fromId, { proto: 'udp', dst: req.ip, dport: 161, data: { snmp: cred } });
  const host = fmtIp(req.ip), cmd = 'snmp' + req.op;
  // 封包到不了、代理沒開、community 不對：對方什麼都不回，net-snmp 重試之後只說逾時
  const timeout = (why) => ({ ok: false, lines: [`Timeout: No Response from ${host}${req.op === 'walk' ? '' : '.'}`], why, res });
  if (!res.ok) return timeout(res.reason);
  const d = state.devices[res.responder];
  if (!d || !d.mgmt || !agentOn(d)) return timeout(`${d ? d.name : host} 沒有開 SNMP（UDP 161 沒有程式在聽）`);
  const no = authorize(state, d, cred, res.seenSrc ?? res.srcIp);
  if (no) {
    // SNMPv3 的錯誤對方會回報（Report PDU），所以不是逾時
    if (cred.ver === 'v3' && /unknown user|UnknownUserNames/.test(no)) return { ok: false, lines: [`${cmd}: Unknown user name`], why: no, res };
    if (cred.ver === 'v3' && /WrongDigests/.test(no)) return { ok: false, lines: [`${cmd}: Authentication failure (incorrect password, community or key)`], why: no, res };
    if (cred.ver === 'v3' && /decryption/.test(no)) return { ok: false, lines: [`${cmd}: Decryption error`], why: no, res };
    return timeout(no);
  }
  // net-snmp 照原樣印字串：裡面的 \r\n 在終端機上就是換行（每一行後面留著 \r）
  const rows = mibRows(state, d), fmt = (r) => `${r.name} = ${r.type}: ${r.val}`.split('\n');
  if (req.op === 'walk') {
    const base = req.oids[0] || '1.3.6.1.2.1', hit = rows.filter((r) => r.oid === base || r.oid.startsWith(base + '.'));
    return { ok: true, lines: hit.length ? hit.flatMap(fmt) : [`${nameOf(base)} = No Such Object available on this agent at this OID`], res, dev: d.id };
  }
  if (req.op === 'get') {
    return { ok: true, res, dev: d.id, lines: req.oids.flatMap((oid) => {
      const r = rows.find((x) => x.oid === oid);
      if (r) return fmt(r);
      return `${nameOf(oid)} = ${rows.some((x) => x.oid.startsWith(oid.replace(/\.\d+$/, '') + '.')) ? 'No Such Instance currently exists at this OID' : 'No Such Object available on this agent at this OID'}`;
    }) };
  }
  // set：要 RW 的 community（SNMPv3 的使用者在這裡只有讀的權限）；任何一個物件不能寫，整個請求都不生效
  const fail = (reason, oid) => ({ ok: false, res, dev: d.id, lines: ['Error in packet.', `Reason: ${reason}`, `Failed object: ${nameOf(oid)}`] });
  const rw = cred.ver === 'v2c' && !!d.mgmt.snmpRw;
  const todo = [];
  for (const [oid, type, value] of req.sets) {
    const r = rows.find((x) => x.oid === oid);
    if (!rw) return { ...fail('noAccess', oid), why: cred.ver === 'v3' ? `SNMPv3 的使用者 ${cred.user} 只有讀取的權限` : `community「${cred.community}」在 ${d.name} 上是唯讀 (RO) 的：要 RW 的 community 才能改設定` };
    if (!r) return { ...fail('noCreation (That table does not support row creation or that object can not ever be created)', oid), why: `${d.name} 沒有這個物件` };
    if (!r.set) return { ...fail('notWritable (That object does not support modification)', oid), why: '這個物件只能讀，不能寫' };
    todo.push([r, type, String(value)]);
  }
  // 先全部檢查過（值的型別與範圍），都沒問題才一起寫
  const snap = JSON.stringify([d.mgmt, d.name, d.sw && d.sw.ports, d.ifaces.map((i) => [i.shut, i.desc])]);
  for (const [r, type, value] of todo) {
    const bad = r.set(type, value);
    if (bad) {
      const [m, n, ports, ifs] = JSON.parse(snap);
      d.mgmt = m; d.name = n; if (d.sw) d.sw.ports = ports;
      d.ifaces.forEach((i, k) => { for (const [key, v] of [['shut', ifs[k][0]], ['desc', ifs[k][1]]]) if (v == null) delete i[key]; else i[key] = v; });
      return { ...fail(bad === 'wrongType' ? 'wrongType (The set datatype does not match the data type the agent expects)' : bad === 'wrongValue' ? 'wrongValue (The set value is illegal or unsupported in some way)' : 'inconsistentValue (The set value is illegal or unsupported in some way)', r.oid), why: bad === 'wrongType' ? '型別不對：字串用 s、整數用 i' : '這個值不合法（ifAdminStatus 只能是 1 = up、2 = down）' };
    }
  }
  const after = mibRows(state, d);
  return { ok: true, res, dev: d.id, changed: true, lines: todo.flatMap(([r]) => fmt(after.find((x) => x.oid === r.oid) || r)) };
}

/** show snmp 的統計 */
export const snmpStats = (state, d) => ({ bad: ((state.dyn && state.dyn.snmpBad) || {})[d.id] || 0 });
export const nmsOf = (state, id) => ((state.dyn && state.dyn.nms) || {})[id] || { targets: {}, traps: [] };
