// Cisco UCS：一對 Fabric Interconnect（FI-A、FI-B）管理底下的刀鋒伺服器。
//
// 伺服器本身沒有固定的身分：網卡的 MAC、HBA 的 WWPN、走哪些 VLAN / VSAN、從哪裡開機，全部寫在「服務設定檔」(service profile) 裡。
// 設定檔關聯 (associate) 到哪一片刀鋒，那一片就變成那台伺服器。刀鋒壞了換一片新的，把設定檔移過去：
// MAC、WWPN 跟著設定檔走，交換器的設定、SAN 的 zoning、陣列的 igroup 都不用改；作業系統在 SAN 的開機 LUN 上，IP 也一起回來（stateless computing）。
//
// 設定（UCS Manager，整個網域一份，放在 FI-A：d.ucsm；FI-B 的 d.ucsPeer 指向 FI-A）：
//   domain                                   網域名稱
//   vlans: [{ id, name }]                    LAN cloud 的 VLAN：FI 的上行與伺服器埠只帶這裡有的
//   vsans: { A: { id, name }, B: { id, name } }   SAN cloud：每個 fabric 一個 VSAN
//   pools: { mac: { prefix, size }, wwpn: { prefix, size } }   位址集區（prefix 是前面五個位元組）
//   vnicTpl: [{ name, fabric: 'A' | 'B', vlans: [id], native, failover }]   vNIC 範本：native 的 VLAN 送出去不加標籤（作業系統直接用）；
//      failover：這個 fabric 的 FI 不通（重新開機、沒有起來的上行）時，vNIC 改走另一台 FI（fabric failover，同一個 MAC）
//   vhbaTpl: [{ name, fabric }]                                        vHBA 範本：VSAN 用那個 fabric 的
//   sps: [{ name, tpl, vnics: [{ name, tpl }], vhbas: [{ name, tpl }], boot: [{ vhba, target, lun }], localBoot, os: { vNIC: { ip, mask, gw } }, blade, ids: { mac: {}, wwpn: {} } }]
//      boot 是 SAN 開機的目標（陣列目標埠的 WWPN 與 LUN），localBoot 是從刀鋒本機的磁碟開機；os 是作業系統裡每張網卡（就是 vNIC）的位址
//
// 執行期：
//   ucsApply（每次計算一開始）：FI 的 VLAN 資料庫、伺服器埠（依那片刀鋒的 vNIC：trunk、允許的 VLAN、native；沒有 vNIC 就關掉）、
//     上行埠（全部的 VLAN、protected：上行之間不轉送，就是 end-host mode）；FI 的 FC 埠是 NPV 的 NP 上行，刀鋒的 vHBA 是它底下的虛擬登入（fc.js）；
//     刀鋒的網卡 MAC、vHBA 的 WWPN 用集區分到的位址
//   ucsBoot（FC 算好之後）：SAN 開機的路徑在不在：在的話作業系統起來（網卡套上 os 的位址），不在就停在「找不到開機裝置」
// 韌體升級（Auto Install）、備份、維護政策在 engine/ucsfw.js；帳號、角色、LDAP 在 engine/ucsaaa.js。
// 沒有做的：IOM 與機箱（刀鋒直接接 FI 的伺服器埠）、上行的 port-channel、server pool、UCSM 的 CLI；Intersight 在 engine/imm.js。
import { parseIp } from './ip.js';

export const isFi = (d) => !!(d && d.sw && d.ucsFabric);
export const isBlade = (d) => !!(d && d.model === 'ucsb200');
/** 這台 FI 所屬網域的設定（FI-A 自己的 d.ucsm，FI-B 去找 FI-A 的） */
export const ucsDom = (state, d) => (!d ? null : d.ucsm ? d : d.ucsPeer ? state.devices[d.ucsPeer] || null : null);
/** 網域裡的兩台 FI：{ A, B } */
export function fisOf(state, dom) {
  const out = {};
  for (const x of Object.values(state.devices)) if (isFi(x) && ucsDom(state, x) === dom) out[x.ucsFabric] = x;
  return out;
}
const linkOf = (state, d, pid) => state.cables.find((c) => (c.a.dev === d.id && c.a.port === pid) || (c.b.dev === d.id && c.b.port === pid));
const otherEnd = (c, id, pid) => (c.a.dev === id && c.a.port === pid ? c.b : c.a);
/** FI 的埠是上行（接交換器）、伺服器埠（接刀鋒）或沒有接 */
export function fiPortRole(state, fi, pid) {
  const c = linkOf(state, fi, pid);
  if (!c) return { role: 'none' };
  const e = otherEnd(c, fi.id, pid), o = state.devices[e.dev];
  if (isBlade(o)) return { role: 'server', blade: o.id, bport: e.port };
  return { role: 'uplink', peer: o ? o.id : null };
}
/** 網域裡看得到的刀鋒（接在任何一台 FI 的伺服器埠上）：[{ id, ports: { A: FI 的埠, B: … } }] */
export function bladesOf(state, dom) {
  const fis = fisOf(state, dom), out = new Map();
  for (const [f, fi] of Object.entries(fis)) {
    for (const p of fi.ports) {
      const r = fiPortRole(state, fi, p.id);
      if (r.role !== 'server') continue;
      const b = out.get(r.blade) || { id: r.blade, ports: {}, bports: {} };
      b.ports[f] = p.id; b.bports[f] = r.bport;
      out.set(r.blade, b);
    }
  }
  return [...out.values()].sort((a, b) => a.id.localeCompare(b.id));
}

const vlanIds = (dom) => (dom.ucsm.vlans || []).map((v) => +v.id);
const tplOf = (dom, kind, name) => ((kind === 'vnic' ? dom.ucsm.vnicTpl : dom.ucsm.vhbaTpl) || []).find((t) => t.name === name) || null;
/** 一個服務設定檔的 vNIC 與 vHBA（套上範本之後）：vnics: [{ name, fabric, vlans, native, failover }]、vhbas: [{ name, fabric, vsan }] */
export function spIfaces(dom, sp) {
  const ok = new Set(vlanIds(dom));
  const vnics = (sp.vnics || []).map((v) => { const t = tplOf(dom, 'vnic', v.tpl); return t ? { name: v.name, tpl: t.name, fabric: t.fabric, failover: !!t.failover, vlans: (t.vlans || []).map(Number).filter((x) => ok.has(x)), native: ok.has(+t.native) ? +t.native : null } : { name: v.name, tpl: v.tpl, missing: true }; });
  const vhbas = (sp.vhbas || []).map((v) => { const t = tplOf(dom, 'vhba', v.tpl); const vs = t && dom.ucsm.vsans && dom.ucsm.vsans[t.fabric]; return t ? { name: v.name, tpl: t.name, fabric: t.fabric, vsan: vs ? +vs.id : null } : { name: v.name, tpl: v.tpl, missing: true }; });
  return { vnics, vhbas };
}

/** 集區的第 n 個位址 */
const poolAddr = (pool, n) => `${pool.prefix}:${(n & 255).toString(16).padStart(2, '0')}`.toLowerCase();
/** 服務設定檔要的位址還沒有分配的，從集區拿（已經用掉的不重複）；集區用完回傳錯誤 */
export function assignIds(dom, sp) {
  const u = dom.ucsm, used = { mac: new Set(), wwpn: new Set() };
  for (const x of u.sps) if (x !== sp) { for (const v of Object.values((x.ids || {}).mac || {})) used.mac.add(v); for (const v of Object.values((x.ids || {}).wwpn || {})) used.wwpn.add(v); }
  sp.ids ||= { mac: {}, wwpn: {} };
  for (const [kind, list] of [['mac', sp.vnics || []], ['wwpn', sp.vhbas || []]]) {
    const pool = u.pools && u.pools[kind];
    for (const v of list) {
      if (sp.ids[kind][v.name]) { used[kind].add(sp.ids[kind][v.name]); continue; }
      if (!pool) return `沒有 ${kind === 'mac' ? 'MAC' : 'WWPN'} 集區`;
      let n = 0;
      while (n < pool.size && used[kind].has(poolAddr(pool, n))) n++;
      if (n >= pool.size) return `${kind === 'mac' ? 'MAC' : 'WWPN'} 集區（${pool.size} 個）用完了`;
      sp.ids[kind][v.name] = poolAddr(pool, n);
      used[kind].add(sp.ids[kind][v.name]);
    }
  }
  return null;
}

/** 把服務設定檔關聯到一片刀鋒（null 是解除關聯）。回傳錯誤訊息或 null */
export function associate(state, dom, spName, bladeId) {
  const sp = dom.ucsm.sps.find((x) => x.name === spName);
  if (!sp) return `沒有服務設定檔 ${spName}`;
  if (bladeId == null) { sp.blade = null; return null; }
  const other = dom.ucsm.sps.find((x) => x !== sp && x.blade === bladeId);
  if (other) return `${state.devices[bladeId].name} 已經關聯了 ${other.name}：一片刀鋒只能有一個服務設定檔，先解除它`;
  const e = assignIds(dom, sp);
  if (e) return e;
  sp.blade = bladeId;
  return null;
}

/** 每次計算一開始：依 UCS Manager 的設定，設好 FI 的埠與 VLAN、刀鋒的位址 */
/**
 * 每個 vNIC 現在走哪一個 fabric：那台 FI 有電、有起來的上行（UCS 預設 uplink 全斷時 vNIC 跟著 link down）就走自己的 fabric；
 * 不通而且開了 fabric failover，另一台 FI 通就改走它。回傳 { 刀鋒 id: { vNIC: { fabric, port（刀鋒的埠）, failover: 是不是正在 failover } | null } }
 */
export function vnicPaths(state, dom) {
  const fis = fisOf(state, dom), down = state.down || {}, out = {};
  const upl = (f) => { const fi = fis[f]; return !!fi && !down[fi.id] && fi.ports.some((p) => { if (p.mgmt || p.fc) return false; const r = fiPortRole(state, fi, p.id); return r.role === 'uplink' && r.peer && !down[r.peer]; }); };
  const ok = { A: upl('A'), B: upl('B') };
  for (const b of bladesOf(state, dom)) {
    const sp = dom.ucsm.sps.find((x) => x.blade === b.id), m = (out[b.id] = {});
    if (!sp) continue;
    for (const v of spIfaces(dom, sp).vnics.filter((x) => !x.missing)) {
      const alt = v.fabric === 'A' ? 'B' : 'A';
      m[v.name] = b.ports[v.fabric] && ok[v.fabric] ? { fabric: v.fabric, port: b.bports[v.fabric], failover: false }
        : v.failover && b.ports[alt] && ok[alt] ? { fabric: alt, port: b.bports[alt], failover: true } : null;
    }
  }
  return out;
}

export function ucsApply(state) {
  const doms = Object.values(state.devices).filter((d) => isFi(d) && d.ucsm);
  for (const d of Object.values(state.devices)) if (isBlade(d)) { d.ucsMac = {}; d.vhba = []; d.ucsAct = {}; }
  for (const dom of doms) {
    const u = dom.ucsm, fis = fisOf(state, dom), ids = vlanIds(dom);
    const blades = bladesOf(state, dom), act = vnicPaths(state, dom);
    for (const [id, m] of Object.entries(act)) if (state.devices[id]) state.devices[id].ucsAct = m;
    for (const [f, fi] of Object.entries(fis)) {
      fi.sw.vlans = [{ id: 1, name: 'default' }, ...u.vlans.map((v) => ({ id: +v.id, name: v.name }))];
      fi.ucsVfc = [];
      const vsan = u.vsans && u.vsans[f];
      if (fi.fc) { fi.fc.npv = true; fi.fc.vsans = vsan ? { [vsan.id]: vsan.name } : { 1: 'VSAN0001' }; }
      for (const p of fi.ports) {
        if (p.mgmt) continue;
        if (p.fc) { fi.fc.ports[p.id] = { vsan: vsan ? +vsan.id : 1, shut: false, mode: 'NP' }; continue; }
        const r = fiPortRole(state, fi, p.id), pc = fi.sw.ports[p.id];
        if (r.role === 'uplink') { Object.assign(pc, { mode: 'trunk', allowed: ids.length ? ids.join(',') : '1', native: 1, shut: false, protected: true }); continue; }
        if (r.role !== 'server') { Object.assign(pc, { mode: 'trunk', allowed: 'all', native: 1, shut: false }); delete pc.protected; continue; }
        // 伺服器埠：這片刀鋒的服務設定檔現在走這個 fabric 的 vNIC（自己的，或 failover 過來的）
        const sp = u.sps.find((x) => x.blade === r.blade), m = act[r.blade] || {};
        const vn = sp ? spIfaces(dom, sp).vnics.filter((v) => !v.missing && m[v.name] && m[v.name].fabric === f) : [];
        delete pc.protected;
        if (!vn.length) { Object.assign(pc, { mode: 'trunk', allowed: '1', native: 1, shut: true }); continue; }
        const vl = [...new Set(vn.flatMap((v) => v.vlans))].sort((a, b) => a - b);
        const nat = (vn.find((v) => v.native != null) || {}).native;
        Object.assign(pc, { mode: 'trunk', allowed: vl.length ? vl.join(',') : 'none', native: nat ?? 1, shut: false });
        const B = state.devices[r.blade];
        const mac = sp.ids && sp.ids.mac && sp.ids.mac[vn[0].name];
        if (B && mac) B.ucsMac[r.bport] = mac;
      }
      // vHBA：FI 的 FC 上行後面的虛擬登入
      for (const sp of u.sps) {
        if (!sp.blade || !state.devices[sp.blade]) continue;
        const B = state.devices[sp.blade];
        if (!blades.some((b) => b.id === sp.blade && b.ports[f])) continue;
        for (const h of spIfaces(dom, sp).vhbas.filter((x) => !x.missing && x.fabric === f)) {
          const wwpn = sp.ids && sp.ids.wwpn && sp.ids.wwpn[h.name];
          if (!wwpn || h.vsan == null) continue;
          B.vhba.push({ name: h.name, fabric: f, wwpn, vsan: h.vsan });
          fi.ucsVfc.push({ pid: `vfc${fi.ucsVfc.length + 1}`, blade: B.id, vhba: h.name, vsan: h.vsan });
        }
      }
    }
  }
}

/** SAN 開機：服務設定檔的開機目標，有沒有一條路徑（vHBA → 目標埠 → LUN） */
export function bootOf(state, dom, sp) {
  if (!sp.blade) return { ok: false, why: '沒有關聯到任何刀鋒' };
  const B = state.devices[sp.blade];
  if (!B || (state.down || {})[B.id]) return { ok: false, why: `${B ? B.name : sp.blade} 沒有電（故障或關機）` };
  if (sp.localBoot) return { ok: true, paths: 0, local: true }; // 本機的磁碟（boot policy：Local Disk）
  if (!(sp.boot || []).length) return { ok: false, why: '開機政策沒有 SAN 的開機目標' };
  const paths = ((state.rt.fc || {}).paths || {})[B.id] || [];
  const hit = (sp.boot || []).filter((t) => paths.some((p) => p.hba === t.vhba && p.target === t.target && +p.lun === +t.lun));
  if (hit.length) return { ok: true, paths: hit.length };
  const t = sp.boot[0], v = (B.vhba || []).find((x) => x.name === t.vhba);
  const why = !v ? `vHBA ${t.vhba} 沒有起來（範本、VSAN 或 WWPN 集區）` : ((state.rt.fc || {}).why || {})[B.id + ':' + t.vhba] || `${t.vhba}（${v.wwpn}）看不到開機目標 ${t.target} 的 LUN ${t.lun}：zoning 或陣列的 igroup 沒有這個 WWPN`;
  return { ok: false, why: `Boot failed: No bootable device found —— ${why}` };
}

/** FC 算好之後：開機成功的刀鋒，作業系統套上 os 的位址；沒有開機的刀鋒沒有位址 */
export function ucsBoot(state) {
  for (const dom of Object.values(state.devices).filter((d) => isFi(d) && d.ucsm)) {
    for (const b of bladesOf(state, dom)) {
      const B = state.devices[b.id], sp = dom.ucsm.sps.find((x) => x.blade === b.id);
      const boot = sp ? bootOf(state, dom, sp) : { ok: false };
      B.ucsBoot = sp ? boot : { ok: false, why: '沒有關聯服務設定檔：這片刀鋒沒有身分（沒有 vNIC、vHBA）' };
      // 作業系統的網卡就是 vNIC：位址放在這個 vNIC 現在走的那個埠上（failover 到另一個 fabric，位址也跟著過去）
      for (const i of B.ifaces) Object.assign(i, { mode: 'static', ip: '', mask: '', gateway: '' });
      for (const [vn, cfg] of Object.entries((boot.ok && sp.os) || {})) {
        const a = (B.ucsAct || {})[vn], i = a && B.ifaces.find((x) => x.bind.port === a.port);
        if (i && !i.ip && parseIp(cfg.ip || '') != null) Object.assign(i, { ip: cfg.ip, mask: cfg.mask || '255.255.255.0', gateway: cfg.gw || '' });
      }
    }
  }
}
