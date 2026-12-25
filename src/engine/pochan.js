// Port-channel 的成員相容檢查：和 Port-channel 的設定不一樣的那一個成員停用 (suspended)，其他的照常。
//
// Catalyst 的 interface Port-channel 有自己的一份設定，成員逐一和它比：trunk 模式、access 埠的 VLAN、trunk 的 native VLAN 與允許的 VLAN。
// 不一樣就記 %EC-5-CANNOT_BUNDLE2，介面變成 up / down (suspended)；改回一樣就記 %EC-5-COMPATIBLE、重新加入。
// 這裡沒有另外存一份 Port-channel 的設定，用成員推算：
//   上一次綁起來的那一份（state.dyn.lagPo）還有成員符合就照它；沒有的話看接著線的成員裡多數是哪一種，一樣多就看埠號最前面的那一個。
//   全部的成員都改成新的設定，就等於改了 Port-channel 本身。
import { parseVlanList } from './ip.js';

const MODE = { access: 'access', trunk: 'trunk', 'dynamic-auto': 'dynamic auto', 'dynamic-desirable': 'dynamic desirable' };
const modeText = (m) => MODE[m] || m;
const vlanKey = (s) => { const l = parseVlanList(s); if (l == null) return 'all'; const u = [...new Set(l)].sort((a, b) => a - b); return u.length >= 4094 ? 'all' : u.join(','); };

/** 一個成員拿來比對的設定。access 埠不看 trunk 的設定，trunk 埠不看 access VLAN；dynamic 的兩種都可能用到 */
export function memberConf(pc) {
  const c = { mode: pc.mode };
  if (pc.mode !== 'trunk') c.vlan = String(pc.vlan ?? 1);
  if (pc.mode !== 'access') { c.native = String(pc.native ?? '-'); c.allowed = vlanKey(pc.allowed); }
  return c;
}
const keyOf = (c) => [c.mode, c.vlan, c.native, c.allowed].join('|');

/** 和 Port-channel 哪裡不一樣：{ zh, ios }，一樣的話回傳 null。ios 是 %EC-5-CANNOT_BUNDLE2 括號裡的字 */
function diffConf(me, po, label, id) {
  const P = `Po${id}`;
  if (me.mode !== po.mode) return { zh: `模式是 ${modeText(me.mode)}，${P} 是 ${modeText(po.mode)}`, ios: `trunk mode of ${label} is ${modeText(me.mode)}, ${P} is ${modeText(po.mode)}` };
  if (me.vlan !== po.vlan) return { zh: `access VLAN 是 ${me.vlan}，${P} 是 ${po.vlan}`, ios: `access vlan of ${label} is ${me.vlan}, ${P} id ${po.vlan}` };
  if (me.native !== po.native) return { zh: `native VLAN 是 ${me.native}，${P} 是 ${po.native}`, ios: `native vlan of ${label} is ${me.native}, ${P} id ${po.native}` };
  if (me.allowed !== po.allowed) return { zh: `允許的 VLAN 是 ${me.allowed}，${P} 是 ${po.allowed}`, ios: 'vlan mask is different' };
  return null;
}

/** 出現最多次的那一個；一樣多就取最前面的 */
export function mostCommon(list) {
  const n = new Map();
  for (const x of list) n.set(x, (n.get(x) || 0) + 1);
  let best = null;
  for (const [x, k] of n) if (best == null || k > n.get(best)) best = x;
  return best;
}

/**
 * 算出一台交換器每個 Port-channel 的設定，以及和它不相容的成員：d.rt.po = { 編號: { conf, odd: { 埠: { zh, ios } } } }
 * members：[[埠, 設定, 有沒有接著線]]，照埠的順序
 */
export function preparePo(state, d, members) {
  const mem = (state.dyn && state.dyn.lagPo) || {}, groups = new Map();
  d.rt.po = {};
  for (const m of members) { const n = +m[1].lag; (groups.get(n) || groups.set(n, []).get(n)).push(m); }
  for (const [n, list] of groups) {
    const confs = list.map(([pid, pc, up]) => { const c = memberConf(pc); return { pid, up, c, key: keyOf(c) }; });
    const was = mem[`${d.id}#${n}`], live = confs.filter((x) => x.up);
    const key = confs.some((x) => x.key === was) ? was : mostCommon((live.length ? live : confs).map((x) => x.key));
    const conf = confs.find((x) => x.key === key).c, odd = {};
    for (const x of confs) {
      const p = d.ports.find((y) => y.id === x.pid), why = x.key !== key && diffConf(x.c, conf, (p && p.label) || x.pid, n);
      if (why) odd[x.pid] = why;
    }
    d.rt.po[n] = { conf, key, odd, live: live.length > 0 };
  }
}
/** 記住每個 Port-channel 現在的設定，下一次成員被改掉才知道是誰不一樣 */
export function rememberPo(state) {
  const now = {}, was = (state.dyn && state.dyn.lagPo) || {};
  for (const d of Object.values(state.devices)) for (const [n, p] of Object.entries((d.rt && d.rt.po) || {})) {
    const k = `${d.id}#${n}`;
    if (p.live || was[k] === p.key) now[k] = p.key;
  }
  if (Object.keys(now).length) (state.dyn ||= {}).lagPo = now; else if (state.dyn) delete state.dyn.lagPo;
}
