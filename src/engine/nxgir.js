// NX-OS 的維護模式（Graceful Insertion and Removal，GIR）：維護之前先把設備從網路上「拿掉」，維護完再放回去。
//   system mode maintenance         每個路由協定下 isolate（這裡只有 BGP），系統模式變成 Maintenance，命令列的提示多了 (maint-mode)
//   no system mode maintenance      放回去
//   router bgp <AS> → isolate [include-local]   手動只隔離 BGP（系統模式不變）
// 設定存在 d.mmode（系統模式；會跟著 startup-config 存檔：有存檔，重開機回來還在維護模式）與 d.bgp.isolate（true，或 'all' = include-local）。
// 進出維護模式時各拍一張快照（before_maintenance / after_maintenance，存在 d.snapshots，和 bootflash 一樣重開機不會消失），
// show snapshots compare 可以對照維護前後少了什麼。
//
// 語法與輸出照 Cisco Nexus 9000 NX-OS System Management Configuration Guide 10.5(x) 的 Graceful Insertion and Removal 一章。
// 沒有做的：自訂的 maintenance profile（configure maintenance profile）、shutdown 模式、timeout、on-reload reset-reason、
//          snapshot-delay（固定 120 秒）、自己拍的快照（snapshot create）、OSPF / PIM 的 isolate。
import { isNexus } from './mtu.js';

/** 離開維護模式之後多久拍 after_maintenance（秒）：等路由收斂 */
export const SNAP_DELAY = 120;
export const SNAP_DESC = 'system-internal-snapshot';

/** 這台設備現在是不是在維護模式（system mode maintenance 下過、還沒放回去） */
export const inMaint = (d) => !!(d && d.mmode);

/** 預設的 profile：有開的路由協定各下一個 isolate。回傳 { maint: [進入時套用的行], normal: [離開時套用的行] } */
export function girProfile(d) {
  const b = d && d.bgp && d.bgp.asn ? d.bgp : null;
  return { maint: b ? [`router bgp ${b.asn}`, '  isolate'] : [], normal: b ? [`router bgp ${b.asn}`, '  no isolate'] : [] };
}

/**
 * 拍一張快照：現在有幾個介面是亮的、路由表有幾筆。存在 d.snapshots[名稱] = { at（模擬的秒）, desc, v: { … } }
 * 路由只算真正放進路由表的（每個網段留管理距離最好的那一種；等價的路各算一條 path），再加上每個介面自己的 /32
 */
export function takeSnapshot(state, d, name, desc = SNAP_DESC) {
  const links = (state.rt && state.rt.links) || {};
  const eth = d.ports || [];
  const ethUp = eth.filter((p) => links[d.id + ':' + p.id]).length;
  const svi = (d.ifaces || []).filter((i) => i.bind && i.bind.t === 'svi');
  const sviUp = svi.filter((i) => i.rt && i.rt.link).length;
  const all = ((d.rt && d.rt.routes) || []).filter((r) => !r.vrf && !r.bad), key = (r) => r.net + '/' + r.bits, best = {};
  for (const r of all) { const b = best[key(r)]; if (!b || r.ad < b.ad || (r.ad === b.ad && r.metric < b.metric)) best[key(r)] = r; }
  const rib = all.filter((r) => { const b = best[key(r)]; return b.ad === r.ad && b.metric === r.metric && b.type === r.type; });
  const own = (d.ifaces || []).filter((i) => i.rt && i.rt.ip != null && i.rt.link && i.rt.bits < 32 && !i.vrf).length;
  const peers = ((d.rt && d.rt.bgp && d.rt.bgp.peers) || []);
  (d.snapshots ||= {})[name] = {
    at: state.clock || 0, desc,
    v: {
      ifs: eth.length + svi.length + (d.ifaces || []).filter((i) => i.bind && i.bind.t === 'loop').length,
      vlans: d.sw && Array.isArray(d.sw.vlans) ? d.sw.vlans.length : 0,
      routes: new Set(rib.map(key)).size + own, paths: rib.length + own,
      eth: eth.length, ethUp, ethDown: eth.length - ethUp, svi: svi.length, sviUp, sviDown: svi.length - sviUp,
      bgpUp: peers.filter((p) => p.state === 'Established').length, bgpAll: peers.length,
    },
  };
  return d.snapshots[name];
}

/** 每次重新計算之後：到時間的 after_maintenance 快照拍下來（關機、開機中的設備等它回來） */
export function girTick(state) {
  const now = state.clock || 0;
  for (const d of Object.values(state.devices)) {
    if (!d.snapDue) continue;
    if ((state.down || {})[d.id] || ((state.rt && state.rt.off) || {})[d.id] || ((state.rt && state.rt.booting) || {})[d.id] > 0) continue;
    if (now >= d.snapDue.at) { takeSnapshot(state, d, d.snapDue.name); delete d.snapDue; }
    else (state.rt.pending ||= []).push({ at: d.snapDue.at, dev: d.id, kind: 'snapshot', text: `${d.name}：離開維護模式 ${SNAP_DELAY} 秒後拍下 ${d.snapDue.name} 快照` });
  }
}

/** 進入維護模式：拍 before_maintenance、每個路由協定 isolate。回傳套用的設定（CLI 與面板共用） */
export function enterMaint(state, d) {
  const p = girProfile(d);
  takeSnapshot(state, d, 'before_maintenance');
  delete d.snapDue; delete (d.snapshots || {}).after_maintenance;
  d.mmode = true;
  if (d.bgp && d.bgp.asn) d.bgp.isolate = d.bgp.isolate || true;
  return p.maint;
}
/** 離開維護模式：拿掉 isolate，SNAP_DELAY 秒後拍 after_maintenance。回傳套用的設定 */
export function leaveMaint(state, d) {
  const p = girProfile(d);
  delete d.mmode;
  if (d.bgp) delete d.bgp.isolate;
  d.snapDue = { name: 'after_maintenance', at: (state.clock || 0) + SNAP_DELAY };
  return p.normal;
}

/** CLI 的指令表：config 模式的 system mode maintenance，router bgp 底下的 isolate。getState：拍快照要看目前的狀態 */
export function girCommands({ dev, err, S, getState }) {
  const NOT_NX = '% Invalid input detected：這是 NX-OS 的指令（Nexus）。IOS 沒有維護模式，要引走流量得自己調整路由政策（BGP 的 AS path prepend、OSPF 的 max-metric router-lsa）';
  const ask = (o, fn) => { S.pending = { fn: (text, o2) => { S.pending = null; return fn(text, o2); } }; return { out: o, changed: false }; };
  const extra = (a) => (a && a.length ? a.join(' ').trim() : '');
  const cmdEnter = (o, rest) => {
    const d = dev();
    if (!isNexus(d)) { o.push(NOT_NX); return { out: o, changed: false }; }
    if (rest) { o.push(`% 模擬裡只做了預設的做法（每個路由協定 isolate）：system mode maintenance 後面的「${rest}」沒有做（真的設備有 shutdown、timeout <分鐘>、dont-generate-profile、on-reload reset-reason <原因>）`); return { out: o, changed: false }; }
    if (inMaint(d)) { o.push('System is already in maintenance mode.'); return { out: o, changed: false }; }
    const p = girProfile(d);
    o.push('Following configuration will be applied:', '', ...p.maint, '', 'Do you want to continue (y/n)? [no] ');
    return ask(o, (text, o2) => {
      if (!/^y/i.test(text.trim())) { o2.push('Maintenance mode operation aborted.'); return { out: o2, changed: false }; }
      enterMaint(getState(), d);
      o2.push('', 'Generating a snapshot before going into maintenance mode', '', 'Starting to apply commands...', '', ...p.maint.map((l) => 'Applying : ' + l), '', 'Maintenance mode operation successful.',
        ...(p.maint.length ? ['（BGP 的鄰居關係還在，但這台不再把學到的路由發布給鄰居：別台算路徑時不會再經過它，正在路上的封包照樣送得完。確認介面上沒有流量之後再動手維護）']
          : ['（這台沒有跑任何路由協定：系統模式變成 Maintenance，但沒有東西可以 isolate，流量不會自己走開）']));
      return { out: o2, changed: true };
    });
  };
  const cmdLeave = (o, rest) => {
    const d = dev();
    if (!isNexus(d)) { o.push(NOT_NX); return { out: o, changed: false }; }
    if (rest) { o.push(`% 模擬裡只做了 no system mode maintenance（後面的「${rest}」沒有做）`); return { out: o, changed: false }; }
    if (!inMaint(d)) { o.push('System is already in normal mode.'); return { out: o, changed: false }; }
    const p = girProfile(d);
    o.push('Following configuration will be applied:', '', ...p.normal, '', 'Do you want to continue (y/n)? [no] ');
    return ask(o, (text, o2) => {
      if (!/^y/i.test(text.trim())) { o2.push('Normal mode operation aborted.'); return { out: o2, changed: false }; }
      leaveMaint(getState(), d);
      o2.push('', 'Starting to apply commands...', '', ...p.normal.map((l) => 'Applying : ' + l), '', 'Maintenance mode operation successful.', '',
        `The after_maintenance snapshot will be generated in ${SNAP_DELAY} seconds`, "After that time, please use 'show snapshots compare before_maintenance after_maintenance' to check the health of the system");
      return { out: o2, changed: true };
    });
  };
  return {
    config: [
      ['system mode maintenance [...]', (a) => ({ delegate: (o) => cmdEnter(o, extra(a)) })],
      ['no system mode maintenance [...]', (a) => ({ delegate: (o) => cmdLeave(o, extra(a)) })],
    ],
    bgp: [
      // 手動隔離 BGP：把從別人學來的路由收回來；自己發出的照送，但變成最差的一條（include-local：連自己的也收回來）
      ['isolate include-local', () => (isNexus(dev()) ? void (dev().bgp.isolate = 'all') : err(NOT_NX))],
      ['isolate', () => (isNexus(dev()) ? void (dev().bgp.isolate = true) : err(NOT_NX))],
      ['no isolate [...]', () => { delete dev().bgp.isolate; }],
    ],
  };
}
