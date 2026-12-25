// VTP（VLAN Trunking Protocol）版本 1 / 2 / 3：同一個網域、密碼一樣的 Catalyst 交換器經由 Trunk 同步 VLAN 資料庫
//
// - server 可以新增 / 刪除 VLAN，每改一次 configuration revision 加一；client 不能改，只接收
// - 收到 revision 比自己大的通告，就用通告的內容「整份取代」自己的 VLAN 資料庫（client 也會送出自己的）
//   → 從實驗室拿回來、revision 比較大的交換器一接上 Trunk，整棟樓的 VLAN 就被它蓋掉
// - transparent：不同步、自己的 VLAN 自己管，但會轉送別人的通告；revision 永遠是 0。off：連轉送都不做
// - 網域名稱是空的 (NULL) 交換器：收到第一個通告就加入那個網域
// - 改網域名稱、或切到 transparent，revision 歸零（這是讓舊交換器安全加入的標準做法）
// - 網域裡要用同樣的密碼 (vtp password)：密碼不同，通告的 MD5 摘要對不起來，不會同步
// - 版本 1 / 2 只同步一般範圍的 VLAN（2 – 1001）；擴充範圍 (1006 – 4094) 留在各台自己身上
// - 版本 3：整個網域只有一台 primary server 能改 VLAN（vtp primary 是 exec 指令，做一次 takeover），其他 server 是 secondary。
//   每台記得這個資料庫的 primary 是誰 (Primary ID)：只接受同一個 primary 的更新，revision 再大、primary 不一樣的交換器（從實驗室拿回來的）
//   不會蓋掉網域的 VLAN（primary server conflict）。擴充範圍的 VLAN 也一起同步。要先有網域名稱才能切到版本 3。版本不同的交換器不互相同步
// - pruning（版本 1 / 2 在 server 上 vtp pruning，整個網域一起開；版本 3 不會帶過去，每一台各自 vtp pruning）：Trunk 對面（以及它後面）沒有人用到的 VLAN，不從這條 Trunk 送出去
//   （廣播、未知的單播、多點傳送都不會流過去）。VLAN 1 與擴充範圍的不能 prune（版本 3 也是）；switchport trunk pruning vlan 可以改哪些 VLAN 能被 prune
// - Private VLAN：版本 1 / 2 不認得，要 transparent 或 off 才能設；版本 3 會一起同步，client 不能設、開了 pruning 也不能設
//
// d.sw.vtp = { mode, domain, pass, ver, rev, sig, from, at, pruning, pid, prim, tk }（沒有這個物件 = 原廠預設：server、網域空白、revision 0）
//   pid：版本 3 的 Primary ID（primary server 的設備 id）；prim：這台是 primary server；tk：剛做完 takeover，這一輪傳給整個網域
// 埠：pc.pruneVlans（switchport trunk pruning vlan，預設 2-1001）
// d.rt.vtp = { domain, err, peers, pruning, pruned: Set('埠|VLAN') }（這一輪算出來的狀態）
import { isTrunk } from './sim/core.js';
import { parseVlanList } from './ip.js';

export const VTP_DEF = { mode: 'server', domain: '', pass: '', ver: 1, rev: 0 };
/** 有 VTP 的交換器：Catalyst（2960、9300）。Nexus 與無線控制器不算 */
export const vtpCapable = (d) => !!d.sw && d.sw.mode === 'vlan' && (d.kind === 'mswitch' || d.kind === 'l3switch') && /^c/.test(d.model);
export const vtpOf = (d) => ({ ...VTP_DEF, ...((d.sw && d.sw.vtp) || {}) });
/** 要同步的 VLAN：版本 1 / 2 是 2 – 1001，版本 3 連擴充範圍一起（1002 – 1005 是保留的） */
const syncs = (d) => (vtpOf(d).ver === 3 ? (v) => v.id >= 2 && !(v.id >= 1002 && v.id <= 1005) : (v) => v.id >= 2 && v.id <= 1001);
/** VLAN 資料庫的指紋：判斷有沒有改過（server 每改一次 revision 加一） */
export const vtpSig = (d) => d.sw.vlans.filter(syncs(d)).sort((a, b) => a.id - b.id).map((v) => `${v.id}:${v.name}${v.pvlan ? `:${v.pvlan}:${(v.assoc || []).join(',')}` : ''}`).join('|');
/** 版本 3：這台是不是這個資料庫的 primary server（只有它能改 VLAN） */
export const vtpPrimary = (d) => { const v = vtpOf(d); return v.ver === 3 && v.mode === 'server' && !!v.prim && v.pid === d.id; };
/** Private VLAN 能不能和這樣的 VTP 設定並存 */
const pvOk = (v) => (+v.ver === 3 ? v.mode !== 'client' && !v.pruning : v.mode === 'transparent' || v.mode === 'off');
/** 這台現在能不能設 Private VLAN（可以是空字串，不行是 IOS 的訊息加上原因） */
export function pvlanVtpErr(d) {
  if (!vtpCapable(d)) return '';
  const v = vtpOf(d);
  if (pvOk(v)) return '';
  return '%Private VLANs can only be configured when VTP is in transparent/off modes in VTP version 1 or 2 and in server/transparent/off modes in VTP version 3 when pruning is turned off'
    + `（這台是版本 ${v.ver} 的 ${v.mode}${+v.ver === 3 ? (v.pruning ? '，而且開了 pruning：先 no vtp pruning' : '：先改成 server 或 transparent') : '：先 vtp mode transparent'}）`;
}
/** 已經有 Private VLAN 的交換器，VTP 能不能改成 o（可以是空字串） */
export function vtpPvlanErr(d, o) {
  if (!d.sw.vlans.some((v) => v.pvlan) || pvOk({ ...vtpOf(d), ...o })) return '';
  return o.pruning ? 'Private VLANs are configured, cannot enable VTP Pruning' : '% 這台有 Private VLAN：版本 1 / 2 的 VTP 要留在 transparent 或 off，版本 3 不能是 client（先把 VLAN 的 private-vlan 拿掉）';
}
const set = (d, o) => { d.sw.vtp = { ...vtpOf(d), ...o }; };
/**
 * 改 VTP 的設定（CLI 與圖形介面共用）：改網域名稱、切到 transparent / off，revision 歸零。
 * 全部回到原廠預設就拿掉 d.sw.vtp
 */
export function vtpSet(d, o) {
  const cur = vtpOf(d), next = { ...cur, ...o };
  if ((o.domain != null && o.domain !== cur.domain) || (o.mode && o.mode !== cur.mode && ['transparent', 'off'].includes(o.mode))) next.rev = 0;
  // 還沒改過的 VLAN 變更照樣要算進 revision：指紋只在第一次建立時記下
  if (cur.sig == null) next.sig = vtpSig(d);
  delete next.from; delete next.at;
  // 改網域、改版本、離開 server：不再是 primary（Primary ID 留著，那是資料庫的一部分）
  if ((o.domain != null && o.domain !== cur.domain) || (o.ver != null && +o.ver !== +cur.ver) || (o.mode && o.mode !== 'server')) delete next.prim;
  if ((o.domain != null && o.domain !== cur.domain) || (o.ver != null && +o.ver !== 3)) delete next.pid;
  // 換成版本 3：原本跟著網域開的 pruning 留在這一台；換回版本 1 / 2：只有 server 的算數
  if (+next.ver === 3 && +cur.ver !== 3 && d.rt && d.rt.vtp && d.rt.vtp.pruning) next.pruning = true;
  if (+next.ver !== 3 && next.mode !== 'server') delete next.pruning;
  if (next.mode === 'server' && !next.domain && !next.pass && +next.ver === 1 && !next.rev && !next.pruning) delete d.sw.vtp;
  else d.sw.vtp = next;
}

/** 在 Trunk 協商好之後、STP 之前呼叫：revision 的變化與網域內的同步 */
export function prepVtp(state) {
  const sws = Object.values(state.devices).filter((d) => vtpCapable(d) && !(state.down || {})[d.id] && !(state.rt.off || {})[d.id]);
  // 1. server 自己改了 VLAN：revision 加一
  for (const d of sws) {
    d.rt.vtp = { err: '', peers: [] };
    const v = d.sw.vtp;
    if (!v) continue;
    const sig = vtpSig(d);
    if (v.sig == null) v.sig = sig;
    else if (v.sig !== sig) {
      if ((v.mode || 'server') === 'server' && (+v.ver !== 3 || vtpPrimary(d))) { v.rev = (v.rev || 0) + 1; v.from = d.id; v.at = state.clock; }
      v.sig = sig;
    }
  }
  // 2. Trunk 上的鄰居（通告只在 Trunk 上送）
  const nb = new Map(sws.map((d) => [d.id, []]));
  for (const d of sws) {
    for (const pid of Object.keys(d.sw.ports)) {
      const l = state.rt.links[d.id + ':' + pid];
      if (!l || !nb.has(l.dev) || !isTrunk(d, pid)) continue;
      const p = state.devices[l.dev];
      if (!isTrunk(p, l.port)) continue;
      nb.get(d.id).push(p);
      d.rt.vtp.peers.push({ dev: p.id, port: pid });
    }
  }
  // 3. 通告能傳到哪裡：server / client / transparent 都會轉送，off 不轉送
  const relays = (d) => vtpOf(d).mode !== 'off';
  const reach = (d) => {
    const seen = new Set([d.id]), q = [d], out = [];
    while (q.length) {
      const x = q.shift();
      if (x !== d && !relays(x)) continue;
      for (const y of nb.get(x.id) || []) if (!seen.has(y.id)) { seen.add(y.id); out.push(y); q.push(y); }
    }
    return out;
  };
  const takes = (d) => ['server', 'client'].includes(vtpOf(d).mode);
  // 網域名稱空白的交換器：用收到的第一個通告的網域
  for (const d of sws) {
    if (!takes(d) || vtpOf(d).domain) continue;
    const first = reach(d).find((y) => takes(y) && vtpOf(y).domain);
    if (first) set(d, { domain: vtpOf(first).domain, sig: vtpSig(d) });
  }
  // 4. 同一個網域、通告傳得到的交換器：版本 1 / 2 是 revision 最大的那一份蓋過其他的；版本 3 只認同一個 primary 的
  const adopt = (d, src, extra = {}) => {
    // 整份取代：要同步的 VLAN 換成通告的內容，其他的（版本 1 / 2 的擴充範圍）留著
    const sy = syncs(d), keep = d.sw.vlans.filter((v) => !sy(v));
    d.sw.vlans = [...JSON.parse(JSON.stringify(src.sw.vlans.filter(sy))), ...keep].sort((a, b) => a.id - b.id);
    if (!d.sw.vlans.some((v) => v.id === 1)) d.sw.vlans.unshift({ id: 1, name: 'default' });
    const sv = vtpOf(src);
    set(d, { rev: sv.rev, sig: vtpSig(d), from: sv.from || src.id, at: sv.at ?? state.clock, ...extra });
  };
  const passOk = (a, b) => (vtpOf(a).pass || '') === (vtpOf(b).pass || '');
  const v3 = (d) => +vtpOf(d).ver === 3;
  const takeovers = [];
  for (const d of sws) {
    if (!takes(d)) continue;
    const me = vtpOf(d);
    if (!me.domain) continue;
    d.rt.vtp.domain = me.domain;
    const others = reach(d).filter((y) => takes(y) && vtpOf(y).domain === me.domain);
    const bad = others.find((y) => !passOk(y, d));
    if (bad) d.rt.vtp.err = `${bad.name} 的 VTP 密碼不一樣：通告的 MD5 摘要對不起來，彼此不會同步`;
    const same = others.filter((y) => passOk(y, d) && v3(y) === v3(d));
    const verBad = others.find((y) => passOk(y, d) && v3(y) !== v3(d));
    if (verBad && !d.rt.vtp.err) d.rt.vtp.err = `${verBad.name} 跑的是 VTP 版本 ${vtpOf(verBad).ver}、這台是 ${me.ver}：版本 3 和 1 / 2 的交換器不會互相同步（這個模擬的簡化）`;
    if (!v3(d)) {
      const src = same.reduce((a, y) => (vtpOf(y).rev > vtpOf(a).rev ? y : a), d);
      if (src !== d && vtpOf(src).rev > me.rev) adopt(d, src);
      continue;
    }
    // 版本 3：剛做完 takeover 的 primary，整個網域改認它
    const tk = same.filter((y) => vtpOf(y).tk != null && vtpPrimary(y)).sort((a, b) => vtpOf(b).tk - vtpOf(a).tk)[0];
    if (tk && me.pid !== tk.id) { adopt(d, tk, { pid: tk.id }); delete d.sw.vtp.prim; takeovers.push(tk); continue; }
    if (tk) takeovers.push(tk);
    // 還沒有 Primary ID 的（剛切到版本 3）：跟著網域裡已經有 primary 的那一份
    if (!me.pid) {
      const src = same.filter((y) => vtpOf(y).pid).reduce((a, y) => (!a || vtpOf(y).rev > vtpOf(a).rev ? y : a), null);
      if (src) adopt(d, src, { pid: vtpOf(src).pid });
      continue;
    }
    const conflict = same.find((y) => vtpOf(y).pid && vtpOf(y).pid !== me.pid);
    if (conflict && !d.rt.vtp.err) {
      const cp = state.devices[vtpOf(conflict).pid];
      d.rt.vtp.err = `${conflict.name} 的 VLAN 資料庫屬於另一個 primary server（${cp ? cp.name : vtpOf(conflict).pid}，這台認的是 ${(state.devices[me.pid] || {}).name || me.pid}）：版本 3 不會讓它覆蓋（primary server conflict），revision 再大也一樣`;
    }
    const src = same.filter((y) => vtpOf(y).pid === me.pid).reduce((a, y) => (vtpOf(y).rev > vtpOf(a).rev ? y : a), d);
    if (src !== d && vtpOf(src).rev > me.rev) adopt(d, src);
  }
  for (const t of takeovers) if (t.sw.vtp) delete t.sw.vtp.tk;
  // 5. pruning：版本 1 / 2 是網域裡有 server 開了 vtp pruning，整個網域（server / client）都 prune；版本 3 只看這一台自己有沒有開
  const pruneOn = new Map(sws.map((d) => {
    const me = vtpOf(d);
    if (!takes(d) || !me.domain) return [d.id, false];
    if (v3(d)) return [d.id, !!me.pruning];
    const on = (me.mode === 'server' && me.pruning) || reach(d).some((y) => !v3(y) && vtpOf(y).mode === 'server' && vtpOf(y).pruning && vtpOf(y).domain === me.domain && passOk(y, d));
    return [d.id, on];
  }));
  for (const d of sws) d.rt.vtp.pruning = pruneOn.get(d.id);
  const exists = (d, v) => d.sw.vlans.some((x) => x.id === v);
  const allowedOn = (pc, v) => { const l = parseVlanList(pc.allowed); return l == null || l.includes(v); };
  const linkOf = (d, pid) => state.rt.links[d.id + ':' + pid];
  /** 這台交換器自己用到的 VLAN：有連線的 access 埠（含語音 VLAN、Private VLAN）、VLAN 介面、接到不做 pruning 的設備的 Trunk 上允許的 VLAN */
  const activeOf = (d) => {
    const s = new Set();
    for (const [pid, pc] of Object.entries(d.sw.ports)) {
      const l = linkOf(d, pid);
      if (!l || pc.shut) continue;
      if (isTrunk(d, pid)) {
        const peer = state.devices[l.dev];
        if (!pruneOn.get(peer.id) || !isTrunk(peer, l.port)) for (const x of d.sw.vlans) if (allowedOn(pc, x.id)) s.add(x.id);
        continue;
      }
      if (pc.mode === 'pvlan-host') { const h = pc.pvHost || {}; s.add(+h.primary); s.add(+h.secondary); continue; }
      if (pc.mode === 'pvlan-promisc') { const m = pc.pvMap || {}; s.add(+m.primary); for (const x of m.secondaries || []) s.add(+x); continue; }
      if (pc.vlan) s.add(+pc.vlan);
      if (pc.voice) s.add(+pc.voice);
    }
    for (const i of d.ifaces) if (i.bind && i.bind.t === 'svi' && !i.shut) s.add(+i.bind.vlan);
    return s;
  };
  const act = new Map(sws.map((d) => [d.id, activeOf(d)]));
  /** b（以及它後面，不經過 a）需要哪些 VLAN */
  const needs = (b, a) => {
    const out = new Set(act.get(b.id)), seen = new Set([a.id, b.id]), q = [b];
    while (q.length) {
      const x = q.shift();
      for (const [pid] of Object.entries(x.sw.ports)) {
        const l = linkOf(x, pid);
        if (!l || seen.has(l.dev) || !isTrunk(x, pid)) continue;
        const y = state.devices[l.dev];
        if (!pruneOn.get(y.id) || !isTrunk(y, l.port)) continue;
        seen.add(y.id); q.push(y);
        for (const v of act.get(y.id)) out.add(v);
      }
    }
    return out;
  };
  for (const a of sws) {
    a.rt.vtp.pruned = new Set();
    if (!pruneOn.get(a.id)) continue;
    for (const [pid, pc] of Object.entries(a.sw.ports)) {
      const l = linkOf(a, pid);
      if (!l || !isTrunk(a, pid)) continue;
      const b = state.devices[l.dev];
      if (!pruneOn.get(b.id) || !isTrunk(b, l.port)) continue;
      const elig = (parseVlanList(pc.pruneVlans || '2-1001') || []).filter((x) => x <= 1001);
      const need = needs(b, a);
      for (const x of a.sw.vlans) if (x.id !== 1 && elig.includes(x.id) && allowedOn(pc, x.id) && exists(a, x.id) && !need.has(x.id)) a.rt.vtp.pruned.add(pid + '|' + x.id);
    }
  }
}

/** Primary ID：primary server 的 MAC（第一個介面的），沒有就是 0000.0000.0000 */
const pidMac = (state, id) => {
  const d = id && state.devices[id];
  const m = d && d.ifaces[0] && d.ifaces[0].rt && d.ifaces[0].rt.mac;
  return m ? m.replace(/:/g, '').replace(/(.{4})(?!$)/g, '$1.') : '0000.0000.0000';
};
/** show vtp status */
export function vtpStatusLines(state, d, mac) {
  const v = vtpOf(d), r = (d.rt && d.rt.vtp) || {};
  const by = v.from && state.devices[v.from];
  const byIp = by && (by.ifaces || []).map((i) => i.rt && i.rt.ip).find((x) => x != null);
  const ip = (x) => [x >>> 24, (x >>> 16) & 255, (x >>> 8) & 255, x & 255].join('.');
  const mode = { server: 'Server', client: 'Client', transparent: 'Transparent', off: 'Off' }[v.mode];
  return [
    'VTP Version capable             : 1 to 3',
    `VTP version running             : ${v.ver}`,
    `VTP Domain Name                 : ${v.domain}`,
    `VTP Pruning Mode                : ${r.pruning || (v.pruning && (v.ver === 3 || v.mode === 'server')) ? 'Enabled' : 'Disabled'}`,
    'VTP Traps Generation            : Disabled',
    `Device ID                       : ${mac}`,
    v.mode === 'transparent' || v.mode === 'off' ? 'Configuration last modified by 0.0.0.0 at 0-0-00 00:00:00'
      : `Configuration last modified by ${byIp != null ? ip(byIp) : '0.0.0.0'} at ${v.rev ? '3-1-93 00:12:01' : '0-0-00 00:00:00'}${by && by !== d ? `（${by.name}）` : ''}`,
    '', 'Feature VLAN:', '--------------',
    `VTP Operating Mode                : ${v.ver === 3 && v.mode === 'server' ? (vtpPrimary(d) ? 'Primary Server' : 'Server') : mode}`,
    ...(v.ver === 3 ? [
      `Number of existing VLANs          : ${d.sw.vlans.filter((x) => x.id <= 1005).length + 4}`,
      `Number of existing extended VLANs : ${d.sw.vlans.filter((x) => x.id > 1005).length}`,
      'Maximum VLANs supported locally   : 4096',
      `Configuration Revision            : ${v.mode === 'transparent' || v.mode === 'off' ? 0 : v.rev}`,
      `Primary ID                        : ${pidMac(state, v.pid)}`,
      `Primary Description               : ${v.pid && state.devices[v.pid] ? state.devices[v.pid].host || state.devices[v.pid].name : ''}`,
      '', 'Feature MST:', '--------------', 'VTP Operating Mode                : Transparent', '', 'Feature UNKNOWN:', '--------------', 'VTP Operating Mode                : Transparent',
    ] : [
      'Maximum VLANs supported locally   : 255',
      `Number of existing VLANs          : ${d.sw.vlans.length + 4}`,
      `Configuration Revision            : ${v.mode === 'transparent' || v.mode === 'off' ? 0 : v.rev}`,
    ]),
    ...(r.err ? [`（${r.err}）`] : []),
  ];
}
