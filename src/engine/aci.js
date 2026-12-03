// Cisco ACI：APIC 的物件模型與 fabric。
// 設定都在 APIC 上（d.apic）：Fabric Membership（註冊 Leaf / Spine）、Access Policies（VLAN pool → physical domain → AAEP → interface policy group →
// interface profile → switch profile）、Tenant（VRF、BD、Application Profile、EPG、contract、filter）。
// APIC 把邏輯的設定「算繪」成每台 Leaf 實際的 VLAN、埠與 pervasive gateway（computePass 一開始，aciApply）；static path 的整條 access policy
// 有一段不對就不部署，並且產生 F0467（invalid-vlan、invalid-path、encap-already-in-use）。
// 路由算好之後（computeAci）：Leaf 學端點（埠 + encap → EPG），其他 Leaf 的端點經過 Spine 的 iVXLAN 送過去；EPG 之間照 contract 編出來的
// zoning rule 放行，沒有 contract 就是 implicit deny（VRF 是 enforced 的時候）。
//
// d.apic = { name, tepPool, infraVlan, nodes: [{ serial, id, name, role }],
//   vlanPools: [{ name, alloc, blocks: [{ from, to }] }], physDoms: [{ name, pool }], aaeps: [{ name, doms }], polGroups: [{ name, aaep }],
//   ifProfiles: [{ name, sels: [{ name, from, to, group }] }], swProfiles: [{ name, nodes: [101], ifps: [名稱] }],
//   tenants: [{ name, vrfs: [{ name, enforce }], bds: [{ name, vrf, subnets: ['10.1.1.1/24'], routing }],
//     aps: [{ name, epgs: [{ name, bd, doms, paths: [{ node, port: 'eth1/10', encap, mode: 'untagged' | 'trunk' | '802.1p' }], prov, cons }] }],
//     contracts: [{ name, scope, subjects: [{ name, filters }] }], filters: [{ name, entries: [{ name, proto, dport }] }] }] }
// state.rt.aci = { apic, nodes: { 設備: { id, name, role, serial, tep, st } }, pending, links, faults, paths, eps, pctag, vnid }
import { parseIp, fmtIp, netOf, parseCidr, fmtMask } from './ip.js';
import { l2Explore } from './sim/l2.js';
import { CATALOG, peerOf, linkInfo, newIface } from './model.js';
import { hash } from './sim/core.js';

export const ACI_GW_MAC = '00:22:bd:f8:19:ff';
const PROXY = { v4: '10.0.120.34', mac: '10.0.120.32', v6: '10.0.120.33' };
export const aciRole = (d) => (d && CATALOG[d.model] && CATALOG[d.model].aci) || null;
export const isAciNode = (d) => !!aciRole(d);
export const isApic = (d) => !!(d && d.apic);
const ALNUM = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';
/** 序號：工廠代碼 + 年 + 週 + 四碼（FDO2231J7LK） */
export function aciSerial(d) {
  const h = hash('aci/' + d.id);
  return `FDO${20 + (h % 8)}${String(1 + ((h >>> 3) % 52)).padStart(2, '0')}${[9, 14, 19, 24].map((s) => ALNUM[(h >>> s) % 34]).join('')}`;
}
/** TEP：APIC 用 DHCP 從 TEP pool（10.0.0.0/16）發給每台註冊好的節點 */
export const tepOf = (nodeId) => `10.0.${32 + (nodeId % 96)}.${64 + ((nodeId * 29) % 160)}`;
export const epgKey = (t, ap, e) => `${t}/${ap}/${e}`;
export const epgDn = (t, ap, e) => `uni/tn-${t}/ap-${ap}/epg-${e}`;
const vrfKey = (t, v) => `${t}:${v}`;
const portNo = (p) => { const m = String(p || '').match(/^eth(\d+)\/(\d+)$/i); return m ? { card: +m[1], n: +m[2] } : null; };
const leafPort = (d, p) => d.ports.find((x) => x.id.toLowerCase() === String(p).toLowerCase());

export function newApic(o = {}) {
  return { name: 'ACI-Fabric1', tepPool: '10.0.0.0/16', infraVlan: 3967, nodes: [], vlanPools: [], physDoms: [], aaeps: [], polGroups: [], ifProfiles: [], swProfiles: [], tenants: [], ...o };
}

// ───────────────────────── F0467 與其他 fault ─────────────────────────
const WHY = {
  vlan: (v) => `Invalid VLAN Configuration, debug message: invalid-vlan: vlan-${v} :Either the EpG is not associated with a domain or the domain does not have this vlan assigned to it;`,
  path: () => 'Invalid Path Configuration, debug message: invalid-path:Either the EpG/L3Out is not associated with a domain or the domain does not have this interface assigned to it;',
  encap: (v, who) => `Encap Already Used in Another EPG, debug message: encap-already-in-use: Encap (vlan-${v}) is already in use by ${who};`,
};
const f467 = (dn, node, port, why, kind) => ({ code: 'F0467', sev: 'minor', cause: 'configuration-failed', type: 'config', dn: `${dn}/nwissues/fault-F0467`, of: dn, kind,
  descr: `Configuration failed for ${dn} node ${node} ${port} due to ${why}` });

/** 這個埠（某台 Leaf 的 eth1/N）經過 interface profile → policy group → AAEP 拿到的 domain */
export function portDomains(C, nodeId, port) {
  const pn = portNo(port), out = new Set(), chain = [];
  if (!pn) return { doms: [], chain: ['埠的名稱要是 eth1/N'] };
  const sws = C.swProfiles.filter((s) => s.nodes.includes(+nodeId));
  if (!sws.length) chain.push(`沒有 switch profile 選到 node ${nodeId}`);
  for (const sw of sws) {
    for (const ipn of sw.ifps) {
      const ip = C.ifProfiles.find((x) => x.name === ipn);
      if (!ip) { chain.push(`switch profile ${sw.name} 的 interface profile ${ipn} 不存在`); continue; }
      const sels = ip.sels.filter((s) => pn.card === 1 && pn.n >= +s.from && pn.n <= +s.to);
      if (!sels.length) chain.push(`interface profile ${ip.name} 沒有涵蓋 ${port} 的 port selector`);
      for (const s of sels) {
        const g = C.polGroups.find((x) => x.name === s.group);
        if (!g) { chain.push(`port selector ${s.name} 沒有 policy group（或不存在）`); continue; }
        const a = C.aaeps.find((x) => x.name === g.aaep);
        if (!a) { chain.push(`policy group ${g.name} 沒有 AAEP（或不存在）`); continue; }
        if (!a.doms.length) chain.push(`AAEP ${a.name} 沒有關聯任何 domain`);
        for (const d of a.doms) out.add(d);
      }
    }
  }
  return { doms: [...out], chain };
}
const poolHas = (C, domName, v) => {
  const d = C.physDoms.find((x) => x.name === domName), p = d && C.vlanPools.find((x) => x.name === d.pool);
  return !!p && p.blocks.some((b) => v >= +b.from && v <= +b.to);
};

// ───────────────────────── 探索、註冊、部署、算繪 ─────────────────────────
/** computePass 一開始呼叫：回傳 state.rt.aci（state.rt 之後才重設，所以由呼叫的地方放進去） */
export function aciApply(state) {
  const devs = Object.values(state.devices);
  const nodesAll = devs.filter(isAciNode);
  for (const d of nodesAll) clearRender(d);
  const A = devs.find(isApic);
  const out = { apic: A ? A.id : null, nodes: {}, pending: [], links: [], faults: [], paths: [], eps: [], pctag: {}, vnid: {}, deps: {} };
  if (!A) return nodesAll.length ? out : null;
  const C = A.apic, down = state.down || {};
  const up = (id, pid) => { const li = linkInfo(state, id, pid); return !!li && !li.down; };
  // 1. 探索：APIC → 直接接的 Leaf（LLDP、infra VLAN、DHCP）→ 註冊之後才往下找 Spine，再找其他 Leaf
  const seen = new Set(), queue = [];
  const visit = (from) => {
    for (const p of from.ports) {
      const pr = peerOf(state, from.id, p.id);
      if (!pr || !up(from.id, p.id)) continue;
      const X = state.devices[pr.dev];
      if (!isAciNode(X) || down[X.id]) continue;
      if (isAciNode(from)) out.links.push({ a: from.id, ap: p.id, b: X.id, bp: pr.port, cable: pr.cable });
      if (seen.has(X.id)) continue;
      seen.add(X.id);
      const serial = aciSerial(X), reg = C.nodes.find((n) => n.serial === serial);
      if (reg && reg.role === aciRole(X)) {
        out.nodes[X.id] = { dev: X.id, id: +reg.id, name: reg.name, role: reg.role, serial, tep: tepOf(+reg.id), st: 'active', model: X.model };
        queue.push(X);
      } else out.pending.push({ dev: X.id, serial, role: aciRole(X), model: X.model, why: reg ? `註冊的角色是 ${reg.role}，這台是 ${aciRole(X)}` : '' });
    }
  };
  if (!down[A.id]) visit(A);
  while (queue.length) visit(queue.shift());
  // 去掉重複的連線（兩邊都會看到一次）
  out.links = out.links.filter((l, i, all) => all.findIndex((x) => x.cable === l.cable) === i && out.nodes[l.a] && out.nodes[l.b]);
  // 註冊了、但沒有被探索到的：inactive
  for (const n of C.nodes) {
    if (Object.values(out.nodes).some((x) => x.serial === n.serial)) continue;
    const X = nodesAll.find((d) => aciSerial(d) === n.serial);
    out.nodes['?' + n.serial] = { dev: X ? X.id : null, id: +n.id, name: n.name, role: n.role, serial: n.serial, tep: tepOf(+n.id), st: X ? 'inactive' : 'undiscovered', model: X ? X.model : '' };
  }
  const byId = (id) => Object.values(out.nodes).find((n) => n.id === +id && n.st === 'active');
  // 2. pcTag、VNID
  for (const [ti, T] of C.tenants.entries()) {
    for (const [vi, V] of T.vrfs.entries()) out.vnid[vrfKey(T.name, V.name)] = 2654209 + 32768 * (ti * 8 + vi);
    for (const B of T.bds) out.vnid['bd:' + vrfKey(T.name, B.name)] = 15990000 + (hash(T.name + '/' + B.name) % 700000);
    let tag = 32770;
    for (const P of T.aps) for (const E of P.epgs) out.pctag[epgKey(T.name, P.name, E.name)] = tag++;
  }
  // 3. EPG 的 static path：每一段 access policy 都要對才部署
  const encapUse = {};
  for (const T of C.tenants) {
    for (const P of T.aps) {
      for (const E of P.epgs) {
        const dn = epgDn(T.name, P.name, E.name);
        const B = T.bds.find((x) => x.name === E.bd);
        if (!B) { out.faults.push({ code: 'F0955', sev: 'warning', cause: 'resolution-failed', type: 'config', dn: `${dn}/rsbd/fault-F0955`, of: dn, descr: `The object refers to an object that was not found.（EPG ${E.name} 的 bridge domain「${E.bd || '（沒有設定）'}」不存在）` }); continue; }
        const V = T.vrfs.find((x) => x.name === B.vrf);
        if (!V) { out.faults.push({ code: 'F0952', sev: 'warning', cause: 'resolution-failed', type: 'config', dn: `uni/tn-${T.name}/BD-${B.name}/rsctx/fault-F0952`, of: dn, descr: `The object refers to an object that was not found.（BD ${B.name} 的 VRF「${B.vrf || '（沒有設定）'}」不存在）` }); continue; }
        for (const pa of E.paths) {
          const rec = { t: T.name, ap: P.name, epg: E.name, node: +pa.node, port: String(pa.port).toLowerCase(), encap: +pa.encap, mode: pa.mode || 'untagged', ok: false, why: '', dev: null };
          out.paths.push(rec);
          const n = byId(pa.node);
          if (!n) { rec.why = `node ${pa.node} 不是 fabric 裡 active 的節點（Fabric Membership）`; continue; }
          if (n.role !== 'leaf') { rec.why = `node ${pa.node} 是 Spine：端點只能接在 Leaf 上`; continue; }
          const L = state.devices[n.dev];
          if (!leafPort(L, rec.port)) { rec.why = `${n.name} 沒有 ${rec.port}`; out.faults.push(f467(dn, n.id, rec.port, WHY.path(), 'path')); continue; }
          const pd = portDomains(C, n.id, rec.port), both = E.doms.filter((d) => pd.doms.includes(d));
          let f = null;
          if (!E.doms.length) f = ['vlan', WHY.vlan(rec.encap), `EPG ${E.name} 沒有關聯任何 domain`];
          else if (!both.length) f = ['path', WHY.path(), pd.chain[0] || `${rec.port} 的 domain（${pd.doms.join('、') || '沒有'}）和 EPG 的 domain（${E.doms.join('、')}）沒有交集`];
          else if (!both.some((d) => poolHas(C, d, rec.encap))) f = ['vlan', WHY.vlan(rec.encap), `domain ${both.join('、')} 的 VLAN pool 沒有 vlan-${rec.encap}`];
          else {
            const used = ((encapUse[n.id] ||= {})[rec.encap]);
            if (used && used !== epgKey(T.name, P.name, E.name)) f = ['encap', WHY.encap(rec.encap, used.split('/').join(':')), `vlan-${rec.encap} 在 ${n.name} 上已經給 ${used.split('/').join(':')} 用了`];
          }
          if (f) { rec.why = f[2]; out.faults.push(f467(dn, n.id, rec.port, f[1], f[0])); continue; }
          encapUse[n.id][rec.encap] = epgKey(T.name, P.name, E.name);
          Object.assign(rec, { ok: true, dev: n.dev });
          (out.deps[n.dev] ||= []).push({ ...rec, bd: B, vrf: V, vrfKey: vrfKey(T.name, V.name), pctag: out.pctag[epgKey(T.name, P.name, E.name)] });
        }
      }
    }
  }
  // 4. 算繪到 Leaf：VLAN、埠、pervasive gateway（BD 的 subnet，每台有部署的 Leaf 都有同一個 IP 與 MAC）
  for (const [devId, deps] of Object.entries(out.deps)) render(state.devices[devId], deps);
  return out;
}

/** BD 的 subnet 寫的是閘道位址（10.10.10.1/24），不是網段 */
export function gwOf(s) {
  const c = parseCidr(s || '');
  return c ? { ip: parseIp(String(s).split('/')[0]), bits: c.bits, net: c.net } : null;
}

function clearRender(d) {
  d.ifaces = d.ifaces.filter((i) => !i.aci);
  if (d.vrfs) { for (const [k, v] of Object.entries(d.vrfs)) if (v.aci) delete d.vrfs[k]; }
  d.sw.vlans = [{ id: 1, name: 'default' }];
  // ACI 的埠沒有部署 EPG 就不轉送任何東西；Leaf 與 Spine 之間是 fabric 的埠（underlay，不是 VLAN）
  for (const p of d.ports) {
    if (p.mgmt || !d.sw.ports[p.id]) continue;
    Object.assign(d.sw.ports[p.id], { mode: 'trunk', allowed: 'none', native: 1, vlan: 1, shut: false });
  }
  d.sw.stp.on = false;
}

function render(L, deps) {
  for (const x of deps) {
    if (!L.sw.vlans.some((v) => v.id === x.encap)) L.sw.vlans.push({ id: x.encap, name: `${x.t}:${x.ap}:${x.epg}` });
    const pid = leafPort(L, x.port).id, pc = L.sw.ports[pid];
    if (x.mode === 'trunk') {
      const cur = pc.mode === 'trunk' && pc.allowed !== 'none' ? String(pc.allowed).split(',').map(Number) : [];
      Object.assign(pc, { mode: 'trunk', allowed: [...new Set([...cur, x.encap])].sort((a, b) => a - b).join(','), native: 1 });
    } else Object.assign(pc, { mode: 'access', vlan: x.encap });
    const sub = x.bd.routing === false ? null : gwOf(x.bd.subnets[0]);
    if (sub && !L.ifaces.some((i) => i.aci && i.bind.vlan === x.encap)) {
      L.ifaces.push(newIface(`aci-v${x.encap}`, `vlan${x.encap}`, { t: 'svi', vlan: x.encap }, {
        ip: fmtIp(sub.ip), mask: fmtMask(sub.bits), vrf: x.vrfKey, macOv: ACI_GW_MAC,
        aci: { tenant: x.t, ap: x.ap, epg: x.epg, bd: x.bd.name, vrf: x.vrf.name, pctag: x.pctag, encap: x.encap },
      }));
      (L.vrfs ||= {})[x.vrfKey] = { style: 'ctx', af4: true, aci: true };
    }
  }
}

// ───────────────────────── 執行期：端點、跨 Leaf 的路 ─────────────────────────
const leafsOf = (A) => Object.values(A.nodes).filter((n) => n.role === 'leaf' && n.st === 'active');
/** 兩台 Leaf 之間經過哪一台 Spine（兩邊的線都要是好的） */
export function fabricPath(state, a, b) {
  const A = state.rt.aci;
  if (!A) return { ok: false, why: '沒有 ACI fabric' };
  const sp = Object.values(A.nodes).filter((n) => n.role === 'spine' && n.st === 'active');
  for (const s of sp) {
    const l1 = A.links.find((l) => (l.a === a && l.b === s.dev) || (l.b === a && l.a === s.dev));
    const l2 = A.links.find((l) => (l.a === b && l.b === s.dev) || (l.b === b && l.a === s.dev));
    if (l1 && l2) {
      const hop = (l, from) => (l.a === from ? { cable: l.cable, from: l.a, fromPort: l.ap, to: l.b, toPort: l.bp } : { cable: l.cable, from: l.b, fromPort: l.bp, to: l.a, toPort: l.ap });
      return { ok: true, spine: s.dev, hops: [hop(l1, a), hop(l2, s.dev)] };
    }
  }
  return { ok: false, why: `${state.devices[a].name} 和 ${state.devices[b].name} 之間沒有共同的、active 的 Spine` };
}

export function computeAci(state) {
  const A = state.rt.aci;
  if (!A || !A.apic) return;
  A.eps = [];
  for (const n of leafsOf(A)) {
    const L = state.devices[n.dev];
    for (const svi of L.ifaces.filter((i) => i.aci && i.rt && i.rt.ip != null)) {
      for (const e of l2Explore(state, L.id, svi)) {
        const ip = e.iface && e.iface.rt && e.iface.rt.ip;
        // 只學 BD subnet 裡的位址（Limit IP Learning To Subnet，預設開著）
        if (e.dev === L.id || ip == null || netOf(ip, svi.rt.bits) !== netOf(svi.rt.ip, svi.rt.bits)) continue;
        if (A.eps.some((x) => x.ip === ip && x.vrfKey === svi.vrf)) continue;
        const first = (e.path || [])[0], port = !first ? '' : first.from === L.id ? first.fromPort : first.toPort;
        A.eps.push({ ip, mac: e.iface.rt.mac, leaf: L.id, node: n.id, port, encap: svi.bind.vlan, vrfKey: svi.vrf, host: e.dev, ...svi.aci });
      }
    }
  }
  // 別台 Leaf 的端點：COOP（Spine 的端點資料庫）查得到，就經過 Spine 用 iVXLAN 送過去
  for (const n of leafsOf(A)) {
    const L = state.devices[n.dev], vrfs = new Set(L.ifaces.filter((i) => i.aci).map((i) => i.vrf));
    for (const ep of A.eps) {
      if (ep.leaf === L.id || !vrfs.has(ep.vrfKey) || !fabricPath(state, L.id, ep.leaf).ok) continue;
      const tep = A.nodes[ep.leaf].tep;
      L.rt.routes.push({ net: ep.ip, bits: 32, via: parseIp(tep), iface: null, type: 'aci', ad: 1, metric: 0, vrf: ep.vrfKey, aci: { dev: ep.leaf, tep, ep } });
    }
  }
}

/** 主機 ARP 問的位址在別台 Leaf：這台 Leaf 的 pervasive gateway 代答（回 BD 的 MAC），封包進來之後再送過去 */
export function aciArpProxy(state, eps, ip) {
  for (const e of eps) {
    const d = state.devices[e.dev], i = e.iface;
    if (!isAciNode(d) || !i || !i.aci || !i.rt || i.rt.ip == null || netOf(ip, i.rt.bits) !== netOf(i.rt.ip, i.rt.bits)) continue;
    // 同一個 BD 的端點在別台 Leaf：ARP flooding 關閉（hardware proxy）時，Leaf 把 ARP 請求以 unicast 經 iVXLAN 送到那台 Leaf，由主機自己回覆（拿到的是對方真正的 MAC）
    const r = (d.rt.routes || []).find((x) => x.aci && x.net === ip && x.bits === 32 && x.vrf === i.vrf);
    if (r) return { ...e, aciMac: r.aci.ep.mac, aciEp: r.aci.ep };
  }
  return null;
}
export function aciArpWhy(state, eps, ip, from, outIf) {
  const e = eps.find((x) => isAciNode(state.devices[x.dev]) && x.iface && x.iface.aci);
  if (!e) {
    // 主機直接接在 ACI 的 Leaf 上，可是那個埠沒有部署任何 EPG（或 Leaf 還沒註冊）：Leaf 什麼都不轉送
    const pr = from && outIf && outIf.bind && outIf.bind.t === 'port' ? peerOf(state, from.id, outIf.bind.port) : null;
    const L = pr && state.devices[pr.dev];
    if (!L || !isAciNode(L)) return null;
    const A = state.rt.aci || { nodes: {} }, n = A.nodes[L.id];
    if (!n) return `ARP 沒有回應：${from.name} 接的 ${L.name} 還沒有加入 ACI fabric（APIC 的 Fabric Membership 沒有註冊它），它不轉送任何東西`;
    if (n.role !== 'leaf') return `ARP 沒有回應：${from.name} 接在 Spine（${L.name}）上：ACI 的端點只能接 Leaf`;
    return `ARP 沒有回應：${L.name} 的 ${String(pr.port).toLowerCase()} 沒有部署任何 EPG（沒有 static path，或 static path 有 F0467），這個埠不轉送任何東西`;
  }
  const d = state.devices[e.dev], A = state.rt.aci || { eps: [] };
  const ep = A.eps.find((x) => x.ip === ip && x.vrfKey === e.iface.vrf);
  if (!ep) return `ARP 沒有回應：${fmtIp(ip)} 不在任何 Leaf 的端點表裡（Spine 的 COOP 也查不到）—— 它接的 Leaf 沒有註冊、EPG 沒有部署到那個埠，或 encap 不對`;
  return `ARP 沒有回應：${fmtIp(ip)} 在 ${state.devices[ep.leaf].name} 後面，但 ${d.name} 到那台 Leaf 沒有可用的 Spine`;
}

/** 進來的這個介面是哪個 EPG（Leaf 上的 VLAN 介面帶著 EPG 的資料） */
export const epgOfIf = (i) => (i && i.aci) || null;

/**
 * zoning rule：來源 EPG（sclass）→ 目的 EPG（dclass）。同一個 EPG 放行；VRF 是 unenforced 的放行；
 * 有 contract（來源 consume、目的 provide）而且 filter 符合就放行，否則是 implicit deny（any_any_any(21)，deny,log）
 */
export function aciZoning(state, leaf, src, dst, pkt) {
  const A = state.rt.aci, ap = state.devices[A.apic].apic;
  const T = ap.tenants.find((x) => x.name === dst.tenant), V = T && T.vrfs.find((x) => x.name === dst.vrf);
  const tag = (x) => `${x.pctag}（${x.tenant}:${x.ap}:${x.epg}）`;
  if (src.pctag === dst.pctag) return { note: `ACI：同一個 EPG（pcTag ${src.pctag}）之間不用 contract` };
  if (V && V.enforce === false) return { note: `ACI：VRF ${dst.tenant}:${dst.vrf} 是 unenforced，不檢查 contract` };
  const E = (t, a, e) => { const TT = ap.tenants.find((x) => x.name === t), P = TT && TT.aps.find((x) => x.name === a); return P && P.epgs.find((x) => x.name === e); };
  const se = E(src.tenant, src.ap, src.epg), de = E(dst.tenant, dst.ap, dst.epg);
  for (const cn of (se && se.cons) || []) {
    if (!((de && de.prov) || []).includes(cn)) continue;
    const ct = T.contracts.find((x) => x.name === cn);
    if (!ct) continue;
    for (const sj of ct.subjects) {
      for (const fn of sj.filters) {
        const F = fn === 'default' ? { name: 'default', entries: [{ name: 'default', proto: 'unspecified' }] } : T.filters.find((x) => x.name === fn);
        const en = F && F.entries.find((x) => entryMatch(x, pkt));
        if (en) return { note: `ACI：${leaf.name} 的 zoning rule：sclass ${tag(src)} → dclass ${tag(dst)} 符合 contract ${cn} 的 subject ${sj.name}、filter ${F.name}（${entryText(en)}），permit（fully_qual(7)）` };
      }
    }
  }
  // 反方向（provider → consumer）：subject 預設 Apply Both Directions + Reverse Filter Ports，另外裝一條 uni-dir-ignore 的規則，filter 的來源埠與目的埠對調。
  // 回應的封包不用查（pkt.reply）；provider 自己發起的新連線，只有 filter 沒有指定埠（IP 全部、ICMP、不限埠的 TCP / UDP）時才符合
  for (const cn of (se && se.prov) || []) {
    if (!((de && de.cons) || []).includes(cn)) continue;
    const ct = T.contracts.find((x) => x.name === cn);
    if (!ct) continue;
    for (const sj of ct.subjects) {
      for (const fn of sj.filters) {
        const F = fn === 'default' ? { name: 'default', entries: [{ name: 'default', proto: 'unspecified' }] } : T.filters.find((x) => x.name === fn);
        const en = F && F.entries.find((x) => (x.dport == null || x.dport === '') && entryMatch(x, pkt));
        if (en) return { note: `ACI：${leaf.name} 的 zoning rule：sclass ${tag(src)} → dclass ${tag(dst)} 符合 contract ${cn} 反方向的規則（uni-dir-ignore：filter ${F.name} 的埠對調，${entryText(en)} 沒有指定埠，provider 發起的也符合），permit` };
      }
    }
  }
  const why = `${leaf.name} 的 zoning rule：sclass ${tag(src)} → dclass ${tag(dst)} 沒有 contract 允許${pkt.proto === 'tcp' || pkt.proto === 'udp' ? `（${pkt.proto.toUpperCase()} ${pkt.dport}）` : pkt.proto === 'icmp' ? '（ICMP）' : ''}，符合 implicit deny（any_any_any(21)，deny,log）`;
  return { drop: `ACI：${why}`, deny: true };
}
const entryMatch = (en, pkt) => {
  const p = en.proto || 'unspecified';
  if (p === 'unspecified' || p === 'ip') return true;
  if (p !== pkt.proto) return false;
  if (p === 'icmp' || en.dport == null || en.dport === '') return true;
  const [lo, hi] = String(en.dport).split('-').map(Number);
  return pkt.dport >= lo && pkt.dport <= (hi || lo);
};
const entryText = (en) => (!en.proto || en.proto === 'unspecified' || en.proto === 'ip' ? 'IP 全部' : en.proto === 'icmp' ? 'ICMP' : `${en.proto.toUpperCase()}${en.dport ? ' ' + en.dport : ''}`);

/** implicit deny 的紀錄（show logging ip access-list internal packet-log deny） */
export function aciDenyLog(state, leaf, inIf, pkt, src) {
  const t = (((state.dyn ||= {}).aciDeny ||= {})[leaf.id] ||= []);
  const ep = ((state.rt.aci || {}).eps || []).find((x) => x.ip === pkt.src && x.leaf === leaf.id);
  t.unshift({ t: state.clock || 0, vrf: src.vrfKey || `${src.tenant}:${src.vrf}`, vlan: src.encap, smac: ep ? ep.mac : '', src: pkt.src, dst: pkt.dst, sport: pkt.sport || 0, dport: pkt.dport || 0, proto: pkt.proto, port: src.port || (ep ? ep.port : '') });
  t.length = Math.min(t.length, 20);
}

// ───────────────────────── 查看的指令 ─────────────────────────
const pad = (s, n) => String(s).padEnd(n), lpad = (s, n) => String(s).padStart(n);
const dotMac = (m) => String(m || '').replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');
const clockStr = (state, t) => { const d = new Date(Date.UTC(2026, 11, 3, 2, 15, 1) + (t || 0) * 1000); return d.toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, (_, w, dd, mo, y, hms) => `${w} ${mo} ${String(+dd).padStart(2)} ${hms} ${y}`); };
const PROTO = { icmp: 1, tcp: 6, udp: 17 };

/** Leaf 與 Spine 的 CLI（只能查看；設定都在 APIC） */
export function aciShow(state, d, line) {
  const A = state.rt.aci || { nodes: {}, eps: [], links: [], paths: [], pctag: {}, vnid: {} };
  const me = A.nodes[d.id];
  const s = line.trim().replace(/\s+/g, ' ');
  if (/^(conf|configure)( t| terminal)?$/i.test(s) || /^(interface|vlan|router|feature|hostname|ip) /i.test(s)) return ['% Invalid command at \'^\' marker.', '↳ ACI 模式的交換器不能自己設定：Tenant、EPG、access policy 都在 APIC 上改，APIC 再推到每台 Leaf'];
  if (!me) {
    if (/^show lldp nei/i.test(s)) return lldp(state, d);
    if (/^show (discoveryissues|version)/i.test(s)) return ['Checking the platform type................LEAF!', '', `Checking the serial number..............${aciSerial(d)}`, 'Checking if node is registered...........FAILED', '  ↳ 這台還沒有在 APIC 的 Fabric Membership 註冊（Node ID 是 0、提示字元是 (none)#）：在 APIC 上指定 Node ID 與名稱'];
    return ['% 這台還沒有註冊：只能 show lldp neighbors、show discoveryissues'];
  }
  if (/^show lldp nei/i.test(s)) return lldp(state, d);
  if (/^show isis dteps( vrf overlay-1)?$/i.test(s)) {
    const o = ['', 'IS-IS Dynamic Tunnel End Point (DTEP) database:', 'DTEP-Address       Role    Encapsulation   Type'];
    for (const n of Object.values(A.nodes).filter((x) => x.st === 'active' && x.dev !== d.id)) o.push(`${pad(n.tep, 19)}${pad(n.role.toUpperCase(), 8)}${pad('N/A', 16)}PHYSICAL`);
    if (Object.values(A.nodes).some((x) => x.role === 'spine' && x.st === 'active')) o.push(`${pad(PROXY.v4, 19)}SPINE   N/A             PHYSICAL,PROXY-ACAST-V4`, `${pad(PROXY.mac, 19)}SPINE   N/A             PHYSICAL,PROXY-ACAST-MAC`, `${pad(PROXY.v6, 19)}SPINE   N/A             PHYSICAL,PROXY-ACAST-V6`);
    return o;
  }
  if (me.role !== 'leaf') return /^show (vlan|endpoint|zoning|ip route|logging)/i.test(s) ? ['% 這是 Spine：端點、EPG 與 zoning rule 在 Leaf 上（Spine 只有 COOP 的資料庫與 proxy）'] : ['% Invalid command at \'^\' marker.'];
  const deps = (A.deps || {})[d.id] || [];
  const vlId = (encap) => 8 + 2 * deps.findIndex((x) => x.encap === encap);
  let m;
  if ((m = s.match(/^show vlan( encap-id (\d+))? ext(ended)?$/i))) {
    const o = [' VLAN Name                             Encap            Ports', ' ---- -------------------------------- ---------------- ------------------------'];
    const seenBd = new Set();
    for (const x of deps.filter((y) => !m[2] || y.encap === +m[2])) {
      const ports = deps.filter((y) => y.encap === x.encap).map((y) => leafPort(d, y.port).id);
      if (!seenBd.has(x.bd.name)) { seenBd.add(x.bd.name); o.push(` ${pad(vlId(x.encap) - 1, 5)}${pad(`${x.t}:${x.bd.name}`, 33)}${pad(`vxlan-${A.vnid['bd:' + `${x.t}:${x.bd.name}`]}`, 17)}${ports.join(', ')}`); }
      if (!o.some((l) => l.includes(`vlan-${x.encap} `))) o.push(` ${pad(vlId(x.encap), 5)}${pad(`${x.t}:${x.ap}:${x.epg}`, 33)}${pad(`vlan-${x.encap}`, 17)}${ports.join(', ')}`);
    }
    if (o.length === 2) o.push(m[2] ? `（vlan-${m[2]} 沒有部署在這台 Leaf：看 APIC 的 Faults）` : '（這台 Leaf 沒有部署任何 EPG）');
    return o;
  }
  if ((m = s.match(/^show endpoint( ip (\S+))?$/i))) {
    const ipF = m[2] ? parseIp(m[2]) : null;
    const o = ['Legend:', ' s - arp              H - vtep             V - vpc-attached     p - peer-aged', ' R - peer-attached-rl B - bounce           S - static           M - span', ' D - bounce-to-proxy  O - peer-attached    a - local-aged       m - svc-mgr', ' L - local            E - shared-service',
      '+-----------------------------------+---------------+-----------------+--------------+-------------+', '      VLAN/                           Encap           MAC Address       MAC Info/       Interface', '      Domain                          VLAN            IP Address        IP Info',
      '+-----------------------------------+---------------+-----------------+--------------+-------------+'];
    for (const e of A.eps.filter((x) => x.leaf === d.id && (ipF == null || x.ip === ipF))) {
      o.push(`${pad(vlId(e.encap), 36)}${lpad(`vlan-${e.encap}`, 15)}${lpad(dotMac(e.mac), 18)} L${' '.repeat(22)}${String(e.port).toLowerCase()}`);
      o.push(`${pad(e.vrfKey, 36)}${lpad(`vlan-${e.encap}`, 15)}${lpad(fmtIp(e.ip), 18)} L${' '.repeat(22)}${String(e.port).toLowerCase()}`);
    }
    for (const r of (d.rt.routes || []).filter((x) => x.aci && (ipF == null || x.net === ipF))) {
      o.push(`${pad(r.vrf, 36)}${lpad(`vxlan-${A.vnid[r.vrf]}`, 15)}${lpad(fmtIp(r.net), 18)}${' '.repeat(24)}tunnel${1 + Object.values(A.nodes).findIndex((n) => n.dev === r.aci.dev)}`);
    }
    return o;
  }
  if ((m = s.match(/^show zoning-rule( scope (\d+))?$/i))) {
    const o = ['+---------+--------+--------+----------+----------------+---------+---------+-----------------+----------+----------------------+', '| Rule ID | SrcEPG | DstEPG | FilterID |      Dir       |  operSt |  Scope  |       Name      |  Action  |       Priority       |', '+---------+--------+--------+----------+----------------+---------+---------+-----------------+----------+----------------------+'];
    const row = (id, s1, d1, f, dir, scope, name, act, pri) => o.push(`| ${lpad(id, 6)}  | ${lpad(s1, 6)} | ${lpad(d1, 6)} | ${pad(f, 8)} | ${pad(dir, 14)} | enabled | ${lpad(scope, 7)} | ${pad(name, 15)} | ${pad(act, 8)} | ${pad(pri, 20)} |`);
    let rid = 4097;
    for (const vk of [...new Set(deps.map((x) => x.vrfKey))]) {
      const scope = A.vnid[vk];
      if (m[2] && +m[2] !== scope) continue;
      row(rid++, 0, 0, 'implicit', 'uni-dir', scope, '', 'deny,log', 'any_any_any(21)');
      row(rid++, 0, 0, 'implarp', 'uni-dir', scope, '', 'permit', 'any_any_filter(17)');
      row(rid++, 0, 15, 'implicit', 'uni-dir', scope, '', 'deny,log', 'any_vrf_any_deny(22)');
      for (const r of contractRules(state, vk)) {
        if (!deps.some((x) => x.pctag === r.cons || x.pctag === r.prov)) continue;
        row(rid++, r.cons, r.prov, r.fid, 'bi-dir', scope, r.name, 'permit', 'fully_qual(7)');
        row(rid++, r.prov, r.cons, r.fid + 1, 'uni-dir-ignore', scope, r.name, 'permit', 'fully_qual(7)');
      }
    }
    o.push('+---------+--------+--------+----------+----------------+---------+---------+-----------------+----------+----------------------+');
    return o;
  }
  if ((m = s.match(/^show ip route vrf (\S+)$/i))) {
    const vk = m[1];
    if (!deps.some((x) => x.vrfKey === vk)) return [`% VRF ${vk} 沒有部署在這台 Leaf（名稱是 Tenant:VRF，例如 ${deps[0] ? deps[0].vrfKey : 'Prod:VRF1'}）`];
    const o = [`IP Route Table for VRF "${vk}"`, '\'*\' denotes best ucast next-hop', '\'**\' denotes best mcast next-hop', '\'[x/y]\' denotes [preference/metric]', '\'%<string>\' in via output denotes VRF <string>', ''];
    const bds = new Map();
    for (const x of deps.filter((y) => y.vrfKey === vk)) if (x.bd.subnets[0]) bds.set(x.bd.name, x);
    for (const x of bds.values()) {
      const c = gwOf(x.bd.subnets[0]);
      o.push(`${fmtIp(netOf(c.ip, c.bits))}/${c.bits}, ubest/mbest: 1/0, attached, direct, pervasive`, `    *via ${PROXY.v4}%overlay-1, [1/0], 01:12:45, static, tag 4294967294`);
      o.push(`${fmtIp(c.ip)}/32, ubest/mbest: 1/0, attached, pervasive`, `    *via ${fmtIp(c.ip)}, vlan${vlId(x.encap)}, [0/0], 01:12:45, local, local`);
    }
    // 有 contract 關係的 EPG 的 BD subnet 也會推到這台 Leaf（沒有部署那個 BD，所以只有 pervasive 的路、指向 Spine proxy）
    const local = new Set(deps.filter((y) => y.vrfKey === vk).map((x) => x.pctag)), C = state.devices[A.apic].apic;
    for (const r of contractRules(state, vk)) {
      const other = local.has(r.cons) ? r.prov : local.has(r.prov) ? r.cons : null;
      const key = other == null ? null : Object.keys(A.pctag).find((k) => A.pctag[k] === other);
      if (!key) continue;
      const [t, apn, en] = key.split('/'), T = C.tenants.find((x) => x.name === t);
      const E = T && (T.aps.find((p) => p.name === apn) || { epgs: [] }).epgs.find((e) => e.name === en), B = E && T.bds.find((b) => b.name === E.bd);
      if (!B || !B.subnets[0] || bds.has(B.name)) continue;
      bds.set(B.name, null);
      const c = gwOf(B.subnets[0]);
      o.push(`${fmtIp(netOf(c.ip, c.bits))}/${c.bits}, ubest/mbest: 1/0, attached, direct, pervasive`, `    *via ${PROXY.v4}%overlay-1, [1/0], 01:12:45, static, tag 4294967294`);
    }
    return o;
  }
  if (/^show logging ip access-list internal packet-log deny$/i.test(s)) {
    const t = ((state.dyn || {}).aciDeny || {})[d.id] || [];
    if (!t.length) return ['（沒有被 implicit deny 擋下的封包）'];
    return t.map((x) => `[ ${clockStr(state, x.t)} ${String(123456 + x.t * 7919 % 800000).padStart(6, '0')} usecs]: CName: ${x.vrf}(VXLAN: ${A.vnid[x.vrf]}), VlanType: FD_VLAN, Vlan-Id: ${vlId(x.vlan)}, SMac: 0x${String(x.smac).replace(/:/g, '')}, DMac:0x${ACI_GW_MAC.replace(/:/g, '')}, SIP: ${fmtIp(x.src)}, DIP: ${fmtIp(x.dst)}, SPort: ${x.sport}, DPort: ${x.dport}, Src Intf: ${String(x.port).replace(/^eth/i, 'Ethernet')}, Proto: ${PROTO[x.proto] || 0}, PktLen: ${x.proto === 'icmp' ? 98 : 74}`);
  }
  return ['% Invalid command at \'^\' marker.', '↳ ACI Leaf 可以用：show lldp neighbors、show vlan extended、show endpoint [ip <IP>]、show zoning-rule [scope <VRF 的 VNID>]、show ip route vrf <Tenant:VRF>、show isis dteps vrf overlay-1、show logging ip access-list internal packet-log deny'];
}

function lldp(state, d) {
  const A = state.rt.aci || { nodes: {} };
  const name = (X) => { const n = A.nodes[X.id]; return isApic(X) ? 'apic1' : n ? n.name : '(none)'; };
  const o = ['Capability codes:', '  (R) Router, (B) Bridge, (T) Telephone, (C) DOCSIS Cable Device', '  (W) WLAN Access Point, (P) Repeater, (S) Station, (O) Other', 'Device ID            Local Intf      Hold-time  Capability  Port ID'];
  let n = 0;
  for (const p of d.ports) {
    const pr = peerOf(state, d.id, p.id), li = pr && linkInfo(state, d.id, p.id);
    if (!pr || !li || li.down) continue;
    const X = state.devices[pr.dev];
    if (!isAciNode(X) && !isApic(X)) continue;
    o.push(`${pad(name(X), 21)}${pad(p.id, 16)}${pad('120', 11)}${pad(isApic(X) ? '' : 'BR', 12)}${isApic(X) ? 'eth2-' + (X.ports.findIndex((q) => q.id === pr.port) + 1) : pr.port}`);
    n++;
  }
  o.push(`Total entries displayed: ${n}`);
  return o;
}

/** contract 編出來的 zoning rule（consumer → provider 的 filter、provider → consumer 反過來的埠） */
export function contractRules(state, vk) {
  const A = state.rt.aci, ap = state.devices[A.apic].apic, out = [];
  let fid = 5;
  for (const T of ap.tenants) {
    const all = T.aps.flatMap((P) => P.epgs.map((E) => ({ P, E })));
    for (const ct of T.contracts) {
      const cons = all.filter((x) => (x.E.cons || []).includes(ct.name)), prov = all.filter((x) => (x.E.prov || []).includes(ct.name));
      for (const c of cons) {
        for (const p of prov) {
          const bd = T.bds.find((b) => b.name === p.E.bd);
          if (!bd || vrfKey(T.name, bd.vrf) !== vk) continue;
          out.push({ name: ct.name, cons: A.pctag[epgKey(T.name, c.P.name, c.E.name)], prov: A.pctag[epgKey(T.name, p.P.name, p.E.name)], fid });
        }
      }
      fid += 2;
    }
  }
  return out;
}

/** APIC 的 CLI：acidiag fnvread、moquery */
export function apicShow(state, d, line) {
  const A = state.rt.aci || { nodes: {}, eps: [], faults: [], pending: [] };
  const s = line.trim().replace(/\s+/g, ' ');
  if (/^acidiag fnvread$/i.test(s)) {
    const o = ['      ID   Pod ID                 Name    Serial Number         IP Address    Role        State   LastUpdMsgId', '--------------------------------------------------------------------------------------------------------------'];
    const ns = Object.values(A.nodes).sort((a, b) => a.id - b.id);
    for (const n of ns) o.push(`${lpad(n.id, 8)}${lpad(1, 9)}${lpad(n.name, 21)}${lpad(n.serial, 17)}${lpad(n.st === 'active' ? n.tep + '/32' : '0.0.0.0/0', 19)}    ${pad(n.role, 8)}${lpad(n.st, 9)}   0`);
    o.push('', `Total ${ns.length} nodes`, '');
    return o;
  }
  let m;
  if ((m = s.match(/^moquery -c (\S+)$/i))) {
    const cls = m[1];
    if (/^fvCEp$/i.test(cls)) {
      const o = [`Total Objects shown: ${A.eps.length}`, ''];
      for (const e of A.eps) {
        const mac = String(e.mac).toUpperCase();
        o.push('# fv.CEp', `name             : ${mac}`, `dn               : ${epgDn(e.tenant, e.ap, e.epg)}/cep-${mac}`, `encap            : vlan-${e.encap}`, `fabricPathDn     : topology/pod-1/paths-${e.node}/pathep-[${String(e.port).toLowerCase()}]`, `ip               : ${fmtIp(e.ip)}`, 'lcC              : learned', `mac              : ${mac}`, '');
      }
      return o;
    }
    if (/^faultInst$/i.test(cls)) {
      const o = [`Total Objects shown: ${A.faults.length}`, ''];
      for (const f of A.faults) o.push('# fault.Inst', `code             : ${f.code}`, 'ack              : no', `cause            : ${f.cause}`, `descr            : ${f.descr}`, `dn               : ${f.dn}`, 'lc               : raised', `severity         : ${f.sev}`, `type             : ${f.type}`, '');
      return o;
    }
    return [`Total Objects shown: 0`, '', `（這裡只做了 moquery -c fvCEp 與 moquery -c faultInst）`];
  }
  return [`-bash: ${s.split(' ')[0]}: command not found`, '↳ APIC 的 CLI 可以用：acidiag fnvread、moquery -c fvCEp、moquery -c faultInst；設定請用 APIC 的 Fabric、Tenants、Access Policies 分頁'];
}
