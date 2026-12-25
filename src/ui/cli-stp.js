// show spanning-tree detail / show spanning-tree vlan <n> [detail]：每個 VLAN 的計時器、拓撲變更、每個埠的 BPDU
import { portfastOn } from '../engine/sim.js';
import { portVlans } from '../engine/sim/phys.js';
import { linkInfo } from '../engine/model.js';
import { longIf, uptimeOf } from '../engine/ops.js';
import { bpduFilterIf, loopGuardOn, isMst, stpTimersCfg } from '../engine/stpcfg.js';

const hms = (s) => { s = Math.max(0, Math.floor(s)); return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':'); };
const dot = (m) => m.replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');
/** 802.1D 的短路徑成本：10 Gbps 2、1 Gbps 4、100 Mbps 19、10 Mbps 100 */
export const stpCost = (speed) => (speed >= 10000 ? 2 : speed >= 1000 ? 4 : speed >= 100 ? 19 : 100);
/** 沿著每一台的 Root Port 走到根橋，加總路徑成本 */
export function stpRootCost(st, d, v) {
  let x = d, cost = 0;
  for (let k = 0; k < 64; k++) {
    const s = x.rt.stp;
    if (!s || s.root[v] === x.id || s.root[v] == null) return cost;
    const rp = Object.keys(s.roles).find((p) => s.roles[p][v] === 'root');
    const l = rp && st.rt.links[x.id + ':' + rp];
    if (!l) return cost;
    cost += stpCost((linkInfo(st, x.id, rp) || {}).speed || 1000);
    x = st.devices[l.dev];
  }
  return cost;
}

// 綁成功的 EtherChannel 在 STP 裡是一個埠（Port-channel），個別的成員不會出現。
// 模擬裡由其中一個成員（carrier）代表整條線跑 STP，其他成員跳過
const lagSt = (d, pid) => { const l = d.rt.lag && d.rt.lag[pid]; return l && l.state === 'bundled' ? l : null; };
// 停用 (suspended) 的成員 line protocol 是 down，也不在 STP 裡
export const stpMember = (d, pid) => { const l = lagSt(d, pid); return l ? !l.carrier : ((d.rt.lag || {})[pid] || {}).state === 'suspended'; };
export const stpPortName = (d, pid) => { const l = lagSt(d, pid); return l ? 'Po' + l.id : (d.ports.find((p) => p.id === pid) || {}).label || pid; };
/** 埠號：實體埠照順序，Port-channel 排在實體埠後面 */
export const stpPortNo = (d, pid) => { const l = lagSt(d, pid); return l ? d.ports.length + l.id : d.ports.findIndex((p) => p.id === pid) + 1; };

export function stpDetailLines(st, d, only) {
  const s = d.rt.stp, o = [];
  const vl = (Object.keys(s.root).length ? Object.keys(s.root).map(Number) : [1]).filter((v) => only == null || v === only);
  if (!vl.length) return [`Spanning tree instance(s) for vlan ${only} does not exist.`];
  const tcs = (st.dyn.tc || {})[d.id] || {}, now = st.clock;
  const lab = (pid) => longIf(stpPortName(d, pid));
  const num = (pid) => stpPortNo(d, pid);
  for (const v of vl) {
    const root = st.devices[s.root[v] || d.id], rs = root.rt.stp, me = (s.vp || {})[v] ?? s.prio, rp = (rs.vp || {})[v] ?? rs.prio, ext = s.region ? 0 : v;
    const rootPort = Object.keys(s.roles).find((p) => s.roles[p][v] === 'root');
    // 計時器：Configured 是這台自己設定的；Times 那一行是根橋的值（整棵樹實際在用的）。topology change 計時器 = max age + forward delay
    const own = stpTimersCfg(d, v), tm = stpTimersCfg(root, v), TC_WHILE = tm.age + tm.fwd;
    const tc = tcs[v], recent = tc && now - tc.at < TC_WHILE;
    o.push(` VLAN${String(v).padStart(4, '0')} is executing the ${isMst(d) ? 'mstp' : s.mode === 'pvst' ? 'ieee' : 'rstp'} compatible Spanning Tree protocol`,
      `  Bridge Identifier has priority ${me}, sysid ${ext}, address ${dot(s.mac)}`, `  Configured hello time ${own.hello}, max age ${own.age}, forward delay ${own.fwd}${s.mode === 'pvst' ? '' : ', transmit hold-count 6'}`,
      ...(root === d ? ['  We are the root of the spanning tree'] : [`  Current root has priority ${rp + ext}, address ${dot(rs.mac)}`, `  Root port is ${num(rootPort)} (${lab(rootPort)}), cost of root path is ${stpRootCost(st, d, v)}`]),
      `  Topology change flag ${recent ? 'set' : 'not set'}, detected flag ${recent ? 'set' : 'not set'}`,
      tc ? `  Number of topology changes ${tc.n} last change occurred ${hms(now - tc.at)} ago` : '  Number of topology changes 0 last change occurred 00:00:00 ago',
      ...(tc ? [`          from ${lab(tc.from)}`] : []),
      `  Times:  hold 1, topology change ${TC_WHILE}, notification 2`, `          hello ${tm.hello}, max age ${tm.age}, forward delay ${tm.fwd}`,
      `  Timers: hello 0, topology change ${recent ? Math.ceil(TC_WHILE - (now - tc.at)) : 0}, notification 0, aging 300`);
    for (const p of d.ports) {
      const pc = d.sw.ports[p.id], l = st.rt.links[d.id + ':' + p.id], rootInc = d.rt.err[p.id] === 'root';
      if ((!l && !rootInc) || stpMember(d, p.id) || pc.mode === 'routed' || !portVlans(d, p.id).includes(v)) continue;
      const r = (s.roles[p.id] || {})[v], w = d.rt.wait && d.rt.wait[p.id], tr = s.trans[p.id + '|' + v];
      // 傳統的 STP：原本被擋下的埠改成轉送，要先等 max age（間接的故障）、再 listening、learning
      const state = r === 'altn' || r === 'back' || (tr && tr.phase === 'age') ? 'blocking' : tr ? (tr.phase === 'lsn' ? 'listening' : 'learning') : w > 0 ? (s.phase[p.id] === 'lsn' ? 'listening' : 'learning') : 'forwarding';
      const what = rootInc ? 'broken  (Root Inconsistent)' : r === 'loopinc' ? 'broken  (Loop Inconsistent)' : `${tr && tr.phase === 'age' ? 'alternate' : { root: 'root', altn: 'alternate', back: 'backup' }[r] || 'designated'} ${state}`;
      const cost = stpCost((linkInfo(st, d.id, p.id) || {}).speed || 1000), id = num(p.id);
      const rec = st.dyn.port[d.id + ':' + p.id], age = rec && rec.since > -1e8 ? now - rec.since : uptimeOf(st, d);
      const edge = !r && portfastOn(d, pc, p.id), silent = bpduFilterIf(d, p.id);
      // 指定埠每 2 秒送一個 BPDU；Root / Alternate 只收不送
      const sent = silent || r === 'root' || r === 'altn' || r === 'loopinc' ? (r && !silent ? 1 : 0) : Math.floor(age / tm.hello);
      const recv = r === 'root' || r === 'altn' ? Math.floor(age / tm.hello) : r === 'desg' ? 1 : 0;
      o.push('', ` Port ${id} (${lab(p.id)}) of VLAN${String(v).padStart(4, '0')} is ${what}`, `   Port path cost ${cost}, Port priority 128, Port Identifier 128.${id}.`,
        `   Designated root has priority ${rp + ext}, address ${dot(rs.mac)}`,
        ...(tr ? [`   Timers: message age ${tr.phase === 'age' ? Math.ceil(tm.age - (tr.left - 2 * tm.fwd)) : 0}, forward delay ${tr.phase === 'age' ? 0 : Math.ceil(tr.phase === 'lsn' ? tr.left - tm.fwd : tr.left)}, hold 0`] : []),
        `   Number of transitions to forwarding state: ${rec && rec.fwd ? 1 : 0}`,
        `   Link type is point-to-point by default${edge ? ', Edge' : ''}`,
        ...(edge ? ['   The port is in the portfast edge mode'] : []),
        ...(silent ? ['   Bpdu filter is enabled'] : []), ...(pc.bpduguard ? ['   Bpdu guard is enabled'] : []),
        ...(pc.rootguard ? ['   Root guard is enabled on the port'] : loopGuardOn(d, p.id) && !edge ? ['   Loop guard is enabled on the port'] : []),
        `   BPDU: sent ${sent}, received ${recv}`);
    }
    o.push('');
  }
  return o;
}
