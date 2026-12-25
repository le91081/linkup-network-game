// Fibre Channel（儲存網路）：Cisco MDS 交換器、主機的 HBA、儲存陣列
//
// FC 不是乙太網路：沒有 IP、沒有 ARP。這裡是一個獨立的小模型（computeFc 在實體層算好連線之後執行）：
//   - VSAN：每個 FC 埠屬於一個 VSAN（vsan database → vsan 10 interface fc1/1），不同 VSAN 是不同的 fabric，彼此看不到
//   - FLOGI：主機的 HBA、陣列的目標埠（N_Port）登入它接的交換器埠（F_Port），拿到 FCID（domain.area.port），記在 show flogi database
//   - FCNS（name server）：同一個 VSAN、用 E_Port（ISL）連在一起的交換器共用一份「誰登入了」的清單
//   - NPV：邊緣交換器 (feature npv) 不參與 fabric，把下面主機的登入用 FDISC 轉給核心交換器的 F 埠；核心要 feature npiv 才收一個埠上的多筆登入
//   - zoning：每個 VSAN 一個生效中的 zoneset（zoneset activate）；兩個埠在同一個 zone 裡才看得到對方。預設 default-zone deny
//     zone 與 zoneset 改了要重新 activate 才生效
//   - 陣列的 LUN masking：LUN 只給 igroup 裡的主機 pWWN（陣列那一邊的設定）
// 主機看到的磁碟：每一條「HBA → 看得到的目標埠 → LUN 有給這個 HBA」都是一條路徑（multipath -ll）
//
// 交換器：d.fc = { npv, npiv, vsans: { 編號: 名稱 }, ports: { 埠: { vsan, shut, mode } }, zoning: { VSAN: { zones, zonesets, active, permit } }, alias: { 名稱: pWWN } }
// 主機與陣列：埠的 fc: true；陣列另有 d.luns = [{ id, name, gb, igroup: [pWWN] }]
import { hash } from './sim/core.js';
import { mdsBusy, mdsDir, mdsFwShow, mdsInstall } from './mdsfw.js';
import { SEC_PROMPT, bindCheck, clearPortErr, mdsAllowed, portErr, psecLogin, secConfig, secExec, secLines, secShow, swwnOf } from './fcsec.js';

export const FC_MODES = ['auto', 'F', 'E', 'NP'];
export const isFcSw = (d) => !!d && (d.kind === 'fcswitch' || !!(d.fc && d.fc.fi)); // UCS 的 FI 也是（NPV 的 FC 交換器）
export const fcPorts = (d) => (d.ports || []).filter((p) => p.fc);
export const hasFc = (d) => !!d && !isFcSw(d) && (fcPorts(d).length > 0 || !!(d.vhba && d.vhba.length)); // UCS 刀鋒的 vHBA（engine/ucs.js）
export const isArray = (d) => !!d && Array.isArray(d.luns);
const hex2 = (n) => (n & 255).toString(16).padStart(2, '0');
/** pWWN：HBA 用 Emulex 的 OUI（00:10:9b），陣列用 NetApp（00:a0:98），交換器的埠用 Cisco（00:3a:9c） */
export function pwwnOf(d, pid) {
  const v = d.vhba && d.vhba.find((x) => x.name === pid); // UCS 刀鋒：WWPN 是服務設定檔從集區分到的
  if (v) return v.wwpn;
  const h = hash('wwn/' + d.id + '/' + pid);
  const oui = isFcSw(d) ? '00:3a:9c' : isArray(d) ? '00:a0:98' : '00:10:9b';
  return `${isArray(d) ? '20' : isFcSw(d) ? '20' : '10'}:00:${oui}:${hex2(h >>> 16)}:${hex2(h >>> 8)}:${hex2(h)}`;
}
export const nwwnOf = (d) => { const h = hash('nwwn/' + d.id); return `20:00:00:25:b5:${hex2(h >>> 16)}:${hex2(h >>> 8)}:${hex2(h)}`; };
/** 交換器在每個 VSAN 的 domain ID（依設備固定產生，0x01 – 0xef） */
export const domainOf = (d, vsan) => 1 + (hash('dom/' + d.id + '/' + vsan) % 0xef);
export const newFcSw = (ports) => ({ npv: false, npiv: false, vsans: { 1: 'VSAN0001' }, ports: Object.fromEntries(ports.filter((p) => p.fc).map((p) => [p.id, { vsan: 1, shut: true, mode: 'auto' }])), zoning: {}, alias: {} });
const fmtFcid = (n) => '0x' + (n >>> 0).toString(16).padStart(6, '0');
const portIdx = (d, pid) => Math.max(0, fcPorts(d).findIndex((p) => p.id === pid));

/**
 * 算出每台 FC 交換器的登入、每個 VSAN 的 fabric 與 name server、主機看到的路徑。
 * 結果：state.rt.fc = { flogi: { 交換器: [{ port, vsan, fcid, pwwn, dev, devPort, npiv }] }, ports: { 交換器: { 埠: { up, role, why } } },
 *                       fabrics: [{ vsan, sws: [交換器], ns: [登入] }], paths: { 主機: [{ hba, target, array, lun }] }, why: { '主機:埠': 原因 } }
 */
export function computeFc(state) {
  const out = (state.rt.fc = { flogi: {}, ports: {}, fabrics: [], paths: {}, why: {}, npv: {} });
  const sws = Object.values(state.devices).filter((d) => isFcSw(d) && !(state.down || {})[d.id] && !(state.rt.off || {})[d.id]);
  if (!sws.length) return;
  const link = (d, pid) => state.rt.links[d.id + ':' + pid];
  for (const s of sws) { out.flogi[s.id] = []; out.ports[s.id] = {}; }
  // 1. 每個交換器埠的角色：接到 N_Port（主機、陣列）是 F；接到另一台交換器是 E（兩台都不是 NPV）或 NP（NPV 那一邊）
  const ends = [];
  for (const s of sws) {
    for (const p of fcPorts(s)) {
      const c = s.fc.ports[p.id] || { vsan: 1, shut: true, mode: 'auto' }, st = (out.ports[s.id][p.id] = { up: false, role: '', why: '', vsan: +c.vsan || 1 });
      const l = link(s, p.id);
      if (c.shut) { st.why = 'Administratively down（shutdown）'; continue; }
      if (!l) { st.why = '沒有連線（Link failure or not-connected）'; continue; }
      const peer = state.devices[l.dev];
      if (!peer || (state.down || {})[peer.id]) { st.why = '對面沒有電'; continue; }
      if (!(+c.vsan in s.fc.vsans)) { st.why = `VSAN ${c.vsan} 不存在（vsan database → vsan ${c.vsan}）`; continue; }
      if (isFcSw(peer)) {
        const pc = (peer.fc.ports || {})[l.port] || {};
        if (s.fc.npv) {
          if (c.mode !== 'NP') { st.why = 'NPV 交換器往核心的埠要設 switchport mode NP'; continue; }
          st.role = 'NP';
        } else if (peer.fc.npv) {
          if (c.mode !== 'F' && c.mode !== 'auto') { st.why = `接的是 NPV 交換器（${peer.name}）的 NP 埠：這一端要是 F`; continue; }
          st.role = 'F';
        } else {
          if (+pc.vsan !== +c.vsan) { st.why = `ISL 兩端的 VSAN 不一樣（這一端 ${c.vsan}、${peer.name} 的 ${l.port} 是 ${pc.vsan}）：E 埠起不來（isolated）`; continue; }
          st.role = 'E';
        }
      } else {
        if (c.mode === 'E' || c.mode === 'NP') { st.why = `接的是 ${peer.name} 的 HBA / 目標埠（N_Port），這個埠設成了 ${c.mode}`; continue; }
        st.role = 'F';
      }
      // port security：登入被拒絕過的埠是關的，改好之後要自己 no shutdown
      const err = portErr(state, s, p.id);
      if (err) { st.why = `${err}。這個埠關掉了：修好之後 interface ${p.id} → no shutdown`; st.role = ''; continue; }
      if (st.role === 'F') {
        const no = psecLogin(state, s, +c.vsan, p.id, pwwnOf(peer, l.port));
        if (no) { st.why = `${no}。這個埠關掉了：修好之後 interface ${p.id} → no shutdown`; st.role = ''; continue; }
      }
      st.up = true;
      ends.push({ s, pid: p.id, vsan: +c.vsan, peer, peerPort: l.port, role: st.role });
    }
    // UCS 的 FI：刀鋒的 vHBA 是它底下的虛擬 F 埠（engine/ucs.js 的 ucsVfc）
    for (const v of s.ucsVfc || []) {
      const B = state.devices[v.blade], st = (out.ports[s.id][v.pid] = { up: false, role: '', why: '', vsan: v.vsan });
      if (!B || (state.down || {})[B.id]) { st.why = '刀鋒沒有電'; continue; }
      Object.assign(st, { up: true, role: 'F' });
      ends.push({ s, pid: v.pid, vsan: v.vsan, peer: B, peerPort: v.vhba, role: 'F' });
    }
  }
  // ISL：兩端都要通過 port security（sWWN + 介面）與 fabric binding（sWWN、domain）；有一端不收，兩端都隔離
  for (const e of ends.filter((x) => x.role === 'E')) {
    const why = bindCheck(state, e.s, e.vsan, e.pid, e.peer, domainOf(e.peer, e.vsan)) || psecLogin(state, e.s, e.vsan, e.pid, swwnOf(e.peer), { sw: true, soft: true });
    if (!why) continue;
    for (const [sw, pid, t] of [[e.s, e.pid, why], [e.peer, e.peerPort, `${e.s.name} 不收這條 ISL（${why}）`]]) { const st = (out.ports[sw.id] || {})[pid]; if (st && !st.iso) { st.iso = true; st.up = false; st.why = `${t}：VSAN ${e.vsan} 隔離 (isolated)`; } }
  }
  for (let k = ends.length - 1; k >= 0; k--) if ((out.ports[ends[k].s.id][ends[k].pid] || {}).iso) ends.splice(k, 1);
  // 2. FLOGI：一般交換器的 F 埠收下 N_Port 的登入；NPV 交換器的 F 埠把登入轉給 NP 上行（FDISC）
  const loginAt = (s, pid, vsan, who, port, npiv) => {
    const list = out.flogi[s.id], n = list.filter((x) => x.port === pid).length;
    const rec = { port: pid, vsan, fcid: (domainOf(s, vsan) << 16) | (portIdx(s, pid) << 8) | n, pwwn: pwwnOf(who, port), nwwn: nwwnOf(who), dev: who.id, devPort: port, ...(npiv ? { npiv: true } : {}) };
    list.push(rec);
    return rec;
  };
  const npUp = {};
  for (const e of ends.filter((x) => x.role === 'NP')) {
    const core = e.peer, cp = core.fc.ports[e.peerPort];
    if (core.fc.npv) continue;
    loginAt(core, e.peerPort, +cp.vsan, e.s, e.pid, false); // NP 埠自己先 FLOGI
    (npUp[e.s.id] ||= []).push({ ...e, coreVsan: +cp.vsan });
  }
  for (const e of ends.filter((x) => x.role === 'F' && !isFcSw(x.peer))) {
    const key = e.peer.id + ':' + e.peerPort;
    if (!e.s.fc.npv) { loginAt(e.s, e.pid, e.vsan, e.peer, e.peerPort, false); continue; }
    // NPV：同一個 VSAN、起來的 NP 上行，挑一條（依主機的埠固定）把登入轉成 FDISC
    const ups = (npUp[e.s.id] || []).filter((u) => u.vsan === e.vsan);
    if (!ups.length) { out.why[key] = `${e.s.name} 是 NPV 交換器：VSAN ${e.vsan} 沒有起來的 NP 上行，登入轉不出去`; continue; }
    const u = ups[hash(key) % ups.length];
    if (u.coreVsan !== e.vsan) { out.why[key] = `NP 上行在核心是 VSAN ${u.coreVsan}，主機的埠是 VSAN ${e.vsan}`; continue; }
    if (!u.peer.fc.npiv) { out.why[key] = `${e.s.name}（NPV）把 FDISC 轉給 ${u.peer.name} 的 ${u.peerPort}，可是 ${u.peer.name} 沒有 feature npiv：一個埠上只收一筆登入（NP 埠自己的），主機的登入被拒絕`; continue; }
    const no = psecLogin(state, u.peer, e.vsan, u.peerPort, pwwnOf(e.peer, e.peerPort), { soft: true }); // FDISC 也要通過核心的 port security
    if (no) { out.why[key] = `${u.peer.name} 拒絕了登入（${no}）`; continue; }
    const rec = loginAt(u.peer, u.peerPort, e.vsan, e.peer, e.peerPort, true);
    (out.npv[e.s.id] ||= []).push({ port: e.pid, vsan: e.vsan, pwwn: rec.pwwn, up: u.pid, core: u.peer.id, fcid: rec.fcid });
  }
  // 3. fabric：同一個 VSAN、用 E 埠連在一起的交換器（NPV 交換器不算）
  const seen = new Set();
  for (const s of sws.filter((x) => !x.fc.npv)) {
    for (const v of Object.keys(s.fc.vsans).map(Number)) {
      if (seen.has(s.id + '|' + v)) continue;
      const group = [], q = [s];
      seen.add(s.id + '|' + v);
      while (q.length) {
        const x = q.shift();
        group.push(x);
        for (const e of ends.filter((y) => y.s === x && y.role === 'E' && y.vsan === v)) if (!seen.has(e.peer.id + '|' + v)) { seen.add(e.peer.id + '|' + v); q.push(e.peer); }
      }
      const ns = group.flatMap((x) => out.flogi[x.id].filter((r) => r.vsan === v));
      if (ns.length || group.length > 1) out.fabrics.push({ vsan: v, sws: group.map((x) => x.id), ns });
    }
  }
  // 4. zoning：fabric 裡誰的 active zoneset（同一個 fabric 共用，這裡取第一台有 active 的交換器）
  const visible = (fab, a, b) => {
    const zs = fab.sws.map((id) => ((state.devices[id].fc.zoning || {})[fab.vsan])).filter(Boolean);
    const permit = zs.some((z) => z.permit), act = zs.find((z) => z.active);
    if (act) {
      const alias = Object.assign({}, ...fab.sws.map((id) => state.devices[id].fc.alias || {}));
      const norm = (m) => (m.startsWith('alias:') ? alias[m.slice(6)] || '' : m);
      return Object.values(act.active.zones).some((mem) => { const w = mem.map(norm); return w.includes(a) && w.includes(b); });
    }
    return permit;
  };
  // 5. 主機看到的路徑：HBA → 同一個 fabric、zoning 允許的陣列目標埠 → LUN 有給這個 HBA
  for (const fab of out.fabrics) {
    const inits = fab.ns.filter((r) => hasFc(state.devices[r.dev]) && !isArray(state.devices[r.dev]));
    const tgts = fab.ns.filter((r) => isArray(state.devices[r.dev]));
    for (const i of inits) {
      for (const t of tgts) {
        if (!visible(fab, i.pwwn, t.pwwn)) continue;
        for (const lun of state.devices[t.dev].luns) {
          if (!(lun.igroup || []).includes(i.pwwn)) continue;
          (out.paths[i.dev] ||= []).push({ hba: i.devPort, target: t.pwwn, tport: t.devPort, array: t.dev, lun: lun.id, vsan: fab.vsan, fab: fab.sws[0] });
        }
      }
    }
  }
}

/** 主機的某張 HBA 為什麼沒有路徑（給說明用） */
export function hbaWhy(state, d, pid) {
  const fc = state.rt.fc || { flogi: {}, why: {}, paths: {} };
  const key = d.id + ':' + pid, l = state.rt.links[key];
  if (!l) return '沒有接線';
  if (fc.why[key]) return fc.why[key];
  const sw = state.devices[l.dev], st = sw && ((fc.ports[sw.id] || {})[l.port]);
  if (st && !st.up) return `${sw.name} 的 ${l.port}：${st.why}`;
  const me = pwwnOf(d, pid);
  const login = Object.values(fc.flogi).flat().find((r) => r.pwwn === me);
  if (!login) return '沒有登入 fabric（FLOGI）';
  const fab = fc.fabrics.find((f) => f.ns.includes(login));
  if (fab && !fab.ns.some((r) => isArray(state.devices[r.dev]))) return `VSAN ${login.vsan} 的 fabric 裡沒有任何儲存陣列的目標埠`;
  if (!(fc.paths[d.id] || []).some((p) => p.hba === pid)) return `登入了（FCID ${fmtFcid(login.fcid)}，VSAN ${login.vsan}），可是看不到任何 LUN：zoning 沒有讓它和陣列的目標埠在同一個生效中的 zone，或陣列的 LUN 沒有給這個 pWWN`;
  return '';
}

// ───────────────────────── MDS 的 CLI（NX-OS）─────────────────────────
const NX = '% Invalid command at \'^\' marker.';
/** 一個工作階段：mode = exec | config | vsandb | if | zone | zoneset | alias | psdb | fbdb | role | rolevsan；S.user 是登入的帳號 */
export function mdsSession(getDev, getState) {
  const S = { mode: 'exec', cur: null, user: 'admin' };
  const dev = () => getDev(), st = () => getState();
  const prompt = () => S.pending ? S.pending.prompt : `${dev().host || dev().name}${{ exec: '#', config: '(config)#', vsandb: '(config-vsan-db)#', if: '(config-if)#', zone: '(config-zone)#', zoneset: '(config-zoneset)#', alias: '(config-device-alias-db)#', ...SEC_PROMPT }[S.mode]}`;
  const zoningOf = (v) => ((dev().fc.zoning ||= {})[v] ||= { zones: {}, zonesets: {}, active: null, permit: false });
  const ifName = (x) => { const m = String(x).match(/^fc\s*(\d+\/\d+)$/i); return m ? 'fc' + m[1] : null; };
  const wwnOk = (w) => /^([0-9a-f]{2}:){7}[0-9a-f]{2}$/i.test(w);
  /** 登出之後重新登入：login: → Password: */
  const login = () => {
    S.mode = 'exec'; S.cur = null;
    S.pending = { prompt: `${dev().host || dev().name} login:`, fn: (who) => {
      if (!who) { login(); return { out: [] }; }
      S.pending = { prompt: 'Password:', secret: true, fn: (pw) => {
        const u = (dev().fc.users || []).find((x) => x.user === who);
        if (who === 'admin' || (u && u.pass === pw)) { S.pending = null; S.user = who; return { out: ['Cisco Nexus Operating System (NX-OS) Software', 'TAC support: http://www.cisco.com/tac'] }; }
        login();
        return { out: ['Login incorrect'] };
      } };
      return { out: [] };
    } };
  };
  /** 特權模式的指令（NX-OS 在設定模式也可以直接打）；不是的話回傳 null */
  const execCmd = (d, t, lw) => {
    if (/^copy run(ning-config)? start(up-config)?$/.test(lw)) return { out: ['[########################################] 100%', 'Copy complete.'] };
    if (/^dir( bootflash:\/*)?$/.test(lw)) return { out: mdsDir(d) };
    return secExec(d, lw) || mdsInstall(st(), d, S, t);
  };
  function exec(line) {
    const out = [], t = line.trim();
    const lw = t.toLowerCase();
    const d = dev();
    let changed = false;
    // 正在重新開機，或不中斷升級的時候控制平面重新啟動：連不上
    const busy = mdsBusy(st(), d);
    if (busy) { S.mode = 'exec'; S.cur = null; S.pending = null; return { out: [`（${busy.boot ? '交換器正在重新開機' : '控制平面正在重新啟動：連不上 CLI，Fibre Channel 的資料照樣在傳'}，還要 ${busy.left} 秒）`], prompt: prompt() }; }
    // 正在等一個回答（y / n）
    if (S.pending) { const r = S.pending.fn(t); return { ...r, prompt: prompt() }; }
    if (!t) return { out, prompt: prompt() };
    if (lw === 'end') { S.mode = 'exec'; S.cur = null; return { out, prompt: prompt() }; }
    if (lw === 'exit' && S.mode === 'exec') { login(); return { out: ['  ↳ 登出了：可以換一個帳號登入（username 設定的帳號）。要回到 admin：login 打 admin，密碼直接按 Enter'], prompt: prompt() }; }
    if (lw === 'exit' && S.mode === 'rolevsan') { S.mode = 'role'; return { out, prompt: prompt() }; }
    if (lw === 'exit') { S.mode = S.mode === 'config' ? 'exec' : 'config'; S.cur = null; return { out, prompt: prompt() }; }
    // 角色：這個帳號能不能打這一行（子模式裡的指令算在那個 zone / 介面的 VSAN 上）
    if (S.user !== 'admin') {
      const ip = /^interface (fc\s*\d+\/\d+)/i.exec(t), pc = d.fc.ports[ip ? ifName(ip[1]) : S.mode === 'if' ? S.cur[0] : ''], v = pc ? +pc.vsan : S.cur && S.cur.vsan != null ? S.cur.vsan : null;
      if (!mdsAllowed(d, S.user, S.mode, t, v)) return { out: ['% Permission denied for the role', `  ↳ ${S.user} 的角色不能做這件事（show role、show user-account ${S.user}）`], prompt: prompt() };
    }
    if (/^sh(ow)?\s/.test(lw) || lw === 'show') { out.push(...mdsShow(st(), d, t.replace(/^sh(ow)?\s*/i, ''))); return { out, prompt: prompt() }; }
    if (S.mode === 'exec') {
      if (/^conf(igure)?( t(erminal)?)?$/.test(lw)) { S.mode = 'config'; return { out, prompt: prompt() }; }
      const x = execCmd(d, t, lw);
      if (x) return { ...x, prompt: prompt() };
      out.push(NX, '  ↳ 先 configure terminal；查看用 show flogi database、show fcns database、show zoneset active、show vsan membership、show npv status；軟體更新用 show install all impact、install all');
      return { out, prompt: prompt() };
    }
    const xc = execCmd(d, t, lw);
    if (xc) return { ...xc, prompt: prompt() };
    // 子模式
    const sec = secConfig(st(), d, S, t);
    if (sec) { out.push(...sec.out); changed = sec.changed; return done(); }
    if (S.mode === 'vsandb') {
      let m;
      if ((m = lw.match(/^vsan (\d+)(?: name (\S+))?$/))) { const v = +m[1]; if (v < 1 || v > 4093) out.push('% VSAN 是 1 – 4093'); else { d.fc.vsans[v] = (m[2] ? t.split(/\s+/)[3] : d.fc.vsans[v]) || `VSAN${String(v).padStart(4, '0')}`; changed = true; } return done(); }
      if ((m = lw.match(/^vsan (\d+) interface (\S+)$/))) {
        const v = +m[1], p = ifName(m[2]);
        if (!(v in d.fc.vsans)) out.push(`% VSAN ${v} 不存在：先 vsan ${v}`);
        else if (!p || !d.fc.ports[p]) out.push(`% 沒有 ${m[2]} 這個介面`);
        else { out.push(...(d.fc.ports[p].vsan !== v ? [`Traffic on ${p} may be impacted. Do you want to continue? (y/n) [n] y`] : [])); d.fc.ports[p].vsan = v; changed = true; }
        return done();
      }
      if ((m = lw.match(/^no vsan (\d+)$/))) { const v = +m[1]; if (v !== 1) { delete d.fc.vsans[v]; for (const pc of Object.values(d.fc.ports)) if (pc.vsan === v) pc.vsan = 1; changed = true; } return done(); }
    }
    if (S.mode === 'if') {
      const ports = S.cur.map((p) => d.fc.ports[p]);
      if (lw === 'no shutdown' || lw === 'no shut') { ports.forEach((p) => { p.shut = false; }); S.cur.forEach((p) => clearPortErr(st(), d, p)); changed = true; return done(); }
      if (lw === 'shutdown' || lw === 'shut') { ports.forEach((p) => { p.shut = true; }); changed = true; return done(); }
      const m = lw.match(/^switchport mode (auto|f|e|np)$/);
      if (m) { const md = m[1] === 'auto' ? 'auto' : m[1].toUpperCase(); if (md === 'NP' && !d.fc.npv) { out.push('% NP 模式只能用在 NPV 模式的交換器（feature npv）'); return done(); } ports.forEach((p) => { p.mode = md; }); changed = true; return done(); }
    }
    if (S.mode === 'zone') {
      const m = t.match(/^(no\s+)?member (pwwn|device-alias) (\S+)$/i);
      if (m) {
        const z = zoningOf(S.cur.vsan).zones[S.cur.name], val = m[2].toLowerCase() === 'pwwn' ? m[3].toLowerCase() : 'alias:' + m[3];
        if (m[2].toLowerCase() === 'pwwn' && !wwnOk(m[3])) { out.push('% pWWN 的格式：xx:xx:xx:xx:xx:xx:xx:xx'); return done(); }
        if (m[1]) zoningOf(S.cur.vsan).zones[S.cur.name] = z.filter((x) => x !== val); else if (!z.includes(val)) z.push(val);
        changed = true;
        return done();
      }
    }
    if (S.mode === 'zoneset') {
      const m = t.match(/^(no\s+)?member (\S+)$/i);
      if (m) {
        const zs = zoningOf(S.cur.vsan).zonesets[S.cur.name];
        if (!m[1] && !zoningOf(S.cur.vsan).zones[m[2]]) { out.push(`% zone ${m[2]} 在 VSAN ${S.cur.vsan} 不存在`); return done(); }
        if (m[1]) zoningOf(S.cur.vsan).zonesets[S.cur.name] = zs.filter((x) => x !== m[2]); else if (!zs.includes(m[2])) zs.push(m[2]);
        changed = true;
        return done();
      }
    }
    if (S.mode === 'alias') {
      const m = t.match(/^(no\s+)?device-alias name (\S+)(?: pwwn (\S+))?$/i);
      if (m) { if (m[1]) delete d.fc.alias[m[2]]; else if (!m[3] || !wwnOk(m[3])) out.push('% 用法：device-alias name <名稱> pwwn <pWWN>'); else d.fc.alias[m[2]] = m[3].toLowerCase(); changed = true; return done(); }
    }
    // config（子模式裡打全域的指令也會跳出來執行）
    let m;
    if (lw === 'feature npiv') { d.fc.npiv = true; changed = true; S.mode = 'config'; return done(); }
    if (lw === 'no feature npiv') { d.fc.npiv = false; changed = true; S.mode = 'config'; return done(); }
    if (lw === 'feature analytics' || lw === 'no feature analytics') { if (lw[0] === 'n') delete d.fc.analytics; else d.fc.analytics = true; changed = true; S.mode = 'config'; return done(); }
    if (lw === 'feature npv') { if (d.fc.npv) return done(); out.push('Verify that boot variables are set and the changes are saved. Changing to npv mode erases the current configuration and reboots the switch in npv mode. Do you want to continue? (y/n):y'); d.fc.npv = true; d.fc.zoning = {}; changed = true; S.mode = 'config'; return done(); }
    if (lw === 'no feature npv') { d.fc.npv = false; for (const p of Object.values(d.fc.ports)) if (p.mode === 'NP') p.mode = 'auto'; changed = true; S.mode = 'config'; return done(); }
    if (lw === 'vsan database') { S.mode = 'vsandb'; return done(); }
    if (lw === 'device-alias database') { S.mode = 'alias'; return done(); }
    if (lw === 'device-alias commit') { out.push('（device-alias 已經提交，透過 CFS 發給 fabric 裡的其他交換器）'); return done(); }
    if ((m = t.match(/^interface (fc\s*\d+\/\d+(?:\s*-\s*\d+)?)$/i))) {
      const r = m[1].replace(/\s+/g, '').toLowerCase().match(/^fc(\d+)\/(\d+)(?:-(\d+))?$/);
      const list = []; for (let n = +r[2]; n <= +(r[3] || r[2]); n++) list.push(`fc${r[1]}/${n}`);
      if (list.some((p) => !d.fc.ports[p])) { out.push(`% 沒有 ${m[1]} 這個介面`); return done(); }
      S.mode = 'if'; S.cur = list; return done();
    }
    if ((m = t.match(/^zone name (\S+) vsan (\d+)$/i))) { const v = +m[2]; if (!(v in d.fc.vsans)) { out.push(`% VSAN ${v} 不存在`); return done(); } (zoningOf(v).zones[m[1]] ||= []); S.mode = 'zone'; S.cur = { name: m[1], vsan: v }; changed = true; return done(); }
    if ((m = t.match(/^no zone name (\S+) vsan (\d+)$/i))) { delete zoningOf(+m[2]).zones[m[1]]; changed = true; return done(); }
    if ((m = t.match(/^zoneset name (\S+) vsan (\d+)$/i))) { const v = +m[2]; if (!(v in d.fc.vsans)) { out.push(`% VSAN ${v} 不存在`); return done(); } (zoningOf(v).zonesets[m[1]] ||= []); S.mode = 'zoneset'; S.cur = { name: m[1], vsan: v }; changed = true; return done(); }
    if ((m = t.match(/^zoneset activate name (\S+) vsan (\d+)$/i))) {
      const z = zoningOf(+m[2]), zs = z.zonesets[m[1]];
      if (!zs) { out.push(`% zoneset ${m[1]} 在 VSAN ${m[2]} 不存在`); return done(); }
      z.active = { name: m[1], zones: Object.fromEntries(zs.map((n) => [n, [...(z.zones[n] || [])]])) };
      out.push(`Zoneset activation initiated. check zone status`);
      changed = true;
      return done();
    }
    if ((m = t.match(/^(no )?zone default-zone permit vsan (\d+)$/i))) { zoningOf(+m[2]).permit = !m[1]; changed = true; return done(); }
    out.push(NX, '  ↳ 這個模擬認得：feature npiv | npv、vsan database（vsan N、vsan N interface fcX/Y）、interface fcX/Y（switchport mode F | E | NP、no shutdown）、zone name … vsan N（member pwwn | device-alias）、zoneset name … vsan N（member <zone>）、zoneset activate name … vsan N、device-alias database、feature port-security（port-security activate vsan N）、feature fabric-binding（fabric-binding database vsan N）、role name …、username … password … role …');
    return { out, prompt: prompt() };
    function done() { return { out, prompt: prompt(), changed }; }
  }
  return { exec, prompt, S, get pending() { return S.pending || null; } };
}

/** MDS 的 show 指令 */
export function mdsShow(state, d, what) {
  const fc = state.rt.fc || { flogi: {}, ports: {}, fabrics: [], npv: {} };
  const w = what.trim().toLowerCase(), vm = w.match(/ vsan (\d+)$/), vf = vm ? +vm[1] : null, base = w.replace(/ vsan \d+$/, '');
  const pad = (s, n) => String(s).padEnd(n);
  if (base === 'flogi database') {
    const rows = (fc.flogi[d.id] || []).filter((r) => vf == null || r.vsan === vf);
    if (d.fc.npv) return ['（NPV 模式的交換器沒有 flogi database：主機的登入轉給核心交換器了，用 show npv flogi-table）'];
    return ['-'.repeat(86), pad('INTERFACE', 11) + pad('VSAN', 6) + pad('FCID', 10) + pad('PORT NAME', 25) + 'NODE NAME', '-'.repeat(86),
      ...rows.map((r) => pad(r.port, 11) + pad(r.vsan, 6) + pad(fmtFcid(r.fcid), 10) + pad(r.pwwn, 25) + r.nwwn + (r.npiv ? '   （NPIV）' : '')), '', `Total number of flogi = ${rows.length}.`];
  }
  if (base === 'fcns database') {
    const fabs = fc.fabrics.filter((f) => f.sws.includes(d.id) && (vf == null || f.vsan === vf));
    if (!fabs.length) return ['（這台不在任何有登入的 fabric 裡）'];
    return fabs.flatMap((f) => [`VSAN ${f.vsan}:`, '-'.repeat(70), pad('FCID', 10) + pad('TYPE', 6) + pad('PWWN', 26) + 'FC4-TYPE:FEATURE', '-'.repeat(70),
      ...f.ns.map((r) => { const who = state.devices[r.dev]; return pad(fmtFcid(r.fcid), 10) + pad('N', 6) + pad(r.pwwn + (isFcSw(who) ? '' : ''), 26) + (isFcSw(who) ? '（NPV 交換器的 NP 埠）' : isArray(who) ? 'scsi-fcp:target' : 'scsi-fcp:init'); }),
      '', `Total number of entries = ${f.ns.length}`, '']);
  }
  if (base === 'zoneset active' || base === 'zone' || base === 'zoneset') {
    const z = d.fc.zoning || {};
    const vs = Object.keys(z).map(Number).filter((v) => vf == null || v === vf);
    if (!vs.length) return ['（沒有任何 zone）'];
    if (base === 'zoneset active') return vs.flatMap((v) => (z[v].active ? [`zoneset name ${z[v].active.name} vsan ${v}`, ...Object.entries(z[v].active.zones).flatMap(([n, mem]) => [`  zone name ${n} vsan ${v}`, ...mem.map((x) => `    ${x.startsWith('alias:') ? `device-alias ${x.slice(6)}` : `pwwn ${x}`}`)])] : [`（VSAN ${v} 沒有生效中的 zoneset：預設 default-zone ${z[v].permit ? 'permit' : 'deny'}）`]));
    if (base === 'zoneset') return vs.flatMap((v) => Object.entries(z[v].zonesets).flatMap(([n, l]) => [`zoneset name ${n} vsan ${v}`, ...l.map((x) => `  zone name ${x} vsan ${v}`)]));
    return vs.flatMap((v) => Object.entries(z[v].zones).flatMap(([n, mem]) => [`zone name ${n} vsan ${v}`, ...mem.map((x) => `  ${x.startsWith('alias:') ? `device-alias ${x.slice(6)}` : `pwwn ${x}`}`)]));
  }
  if (base === 'vsan membership') return Object.keys(d.fc.vsans).map(Number).flatMap((v) => [`vsan ${v} interfaces:`, '    ' + (Object.entries(d.fc.ports).filter(([, p]) => p.vsan === v).map(([n]) => n).join('  ') || '（沒有）'), '']);
  if (base === 'vsan') return Object.entries(d.fc.vsans).flatMap(([v, n]) => [`vsan ${v} information`, `         name:${n}  state:active`, '         interoperability mode:default', '']);
  if (base === 'interface brief') {
    const P = fc.ports[d.id] || {};
    return ['-'.repeat(72), pad('Interface', 11) + pad('Vsan', 6) + pad('Admin Mode', 12) + pad('Status', 12) + pad('Oper Mode', 11) + 'Oper Speed', '-'.repeat(72),
      ...fcPorts(d).map((p) => { const c = d.fc.ports[p.id], s = P[p.id] || {}; return pad(p.id, 11) + pad(c.vsan, 6) + pad(c.mode, 12) + pad(s.up ? (s.role === 'NP' || s.role === 'F' || s.role === 'E' ? 'up' : 'up') : c.shut || portErr(state, d, p.id) ? 'down' : s.why && /VSAN|isolated/.test(s.why) ? 'isolated' : 'notConnected', 12) + pad(s.up ? s.role : '--', 11) + (s.up ? '32G' : '--'); })];
  }
  if (base === 'npv status' || base === 'npv flogi-table') {
    if (!d.fc.npv) return ['% NPV 沒有啟用（這台不是 NPV 交換器）'];
    const rows = fc.npv[d.id] || [], P = fc.ports[d.id] || {};
    if (base === 'npv flogi-table') return [pad('SERVER INTERFACE', 18) + pad('VSAN', 6) + pad('FCID', 10) + pad('PORT NAME', 25) + 'EXTERNAL INTERFACE', '-'.repeat(80), ...rows.map((r) => pad(r.port, 18) + pad(r.vsan, 6) + pad(fmtFcid(r.fcid), 10) + pad(r.pwwn, 25) + r.up), '', `Total number of flogi = ${rows.length}.`];
    const ups = fcPorts(d).filter((p) => d.fc.ports[p.id].mode === 'NP');
    return ['npiv is ' + (d.fc.npiv ? 'enabled' : 'disabled'), '', 'External Interfaces:', '====================',
      ...ups.map((p) => `  Interface: ${p.id}, VSAN: ${d.fc.ports[p.id].vsan}, FCID: ${P[p.id] && P[p.id].up ? 'assigned' : '0x000000'}, State: ${P[p.id] && P[p.id].up ? 'Up' : `Down（${(P[p.id] || {}).why || ''}）`}`),
      '', `  Number of External Interfaces: ${ups.length}`, '', 'Server Interfaces:', '==================',
      ...fcPorts(d).filter((p) => d.fc.ports[p.id].mode !== 'NP' && P[p.id] && P[p.id].up).map((p) => { const ok = rows.some((r) => r.port === p.id); return `  Interface: ${p.id}, VSAN: ${d.fc.ports[p.id].vsan}, State: ${ok ? 'Up' : 'Waiting for FDISC response'}`; })];
  }
  if (base === 'device-alias database') return Object.entries(d.fc.alias || {}).map(([n, wwn]) => `device-alias name ${n} pwwn ${wwn}`).concat([`\nTotal number of entries = ${Object.keys(d.fc.alias || {}).length}`]);
  if (base === 'running-config') return mdsConfig(d);
  if (base === 'feature') return [pad('Feature Name', 22) + pad('Instance', 10) + 'State', '-'.repeat(20) + '  ' + '-'.repeat(8) + '  ' + '-'.repeat(8), ...[['analytics', d.fc.analytics], ['fabric-binding', (d.fc.fbind || {}).on], ['npiv', d.fc.npiv], ['npv', d.fc.npv], ['port-security', (d.fc.psec || {}).on]].map(([n, on]) => pad(n, 22) + pad(1, 10) + (on ? 'enabled' : 'disabled'))];
  const more = secShow(state, d, what) || mdsFwShow(state, d, what);
  if (more) return more;
  return ['% Invalid command（這個模擬認得：show flogi database、show fcns database、show zoneset active、show zone、show zoneset、show vsan membership、show interface brief、show npv status、show npv flogi-table、show device-alias database、show running-config、show wwn switch、show port-security database active | violations | status、show fabric-binding database active | violations、show role、show user-account、show feature、show version、show boot、show install all impact kickstart <檔案> system <檔案>、show install all status、show incompatibility system <檔案>）'];
}

export function mdsConfig(d) {
  const o = ['!Command: show running-config', `hostname ${d.host || d.name}`, ...(d.fc.npv ? ['feature npv'] : []), ...(d.fc.npiv ? ['feature npiv'] : []), ...(d.fc.analytics ? ['feature analytics'] : []), ...((d.fc.psec || {}).on ? ['feature port-security'] : []), ...((d.fc.fbind || {}).on ? ['feature fabric-binding'] : []), ...secLines(d).filter((x) => /^\s*(role|username|rule|description|vsan policy|permit)/.test(x)), '', 'vsan database'];
  for (const [v, n] of Object.entries(d.fc.vsans)) if (+v !== 1) o.push(`  vsan ${v} name ${n}`);
  for (const [p, c] of Object.entries(d.fc.ports)) if (+c.vsan !== 1) o.push(`  vsan ${c.vsan} interface ${p}`);
  if (Object.keys(d.fc.alias || {}).length) o.push('device-alias database', ...Object.entries(d.fc.alias).map(([n, w]) => `  device-alias name ${n} pwwn ${w}`), 'device-alias commit');
  for (const [v, z] of Object.entries(d.fc.zoning || {})) {
    if (z.permit) o.push(`zone default-zone permit vsan ${v}`);
    for (const [n, mem] of Object.entries(z.zones)) o.push(`zone name ${n} vsan ${v}`, ...mem.map((x) => `    member ${x.startsWith('alias:') ? `device-alias ${x.slice(6)}` : `pwwn ${x}`}`));
    for (const [n, l] of Object.entries(z.zonesets)) o.push(`zoneset name ${n} vsan ${v}`, ...l.map((x) => `    member ${x}`));
    if (z.active) o.push(`zoneset activate name ${z.active.name} vsan ${v}`);
  }
  o.push(...secLines(d).filter((x) => !/^\s*(role|username|rule|description|vsan policy|permit)/.test(x)));
  for (const [p, c] of Object.entries(d.fc.ports)) if (!c.shut || c.mode !== 'auto') o.push('', `interface ${p}`, ...(c.mode !== 'auto' ? [`  switchport mode ${c.mode}`] : []), c.shut ? '  shutdown' : '  no shutdown');
  return o;
}

/** 主機的終端機：FC 的指令。回傳 true 表示處理了 */
export function fcHostCmd(state, d, c, args, print) {
  if (!hasFc(d)) return false;
  const line = [c, ...args].join(' ');
  const paths = (state.rt.fc && state.rt.fc.paths[d.id]) || [];
  if (/^cat \/sys\/class\/fc_host\/host\*?\d*\/port_name$/.test(line)) { fcPorts(d).forEach((p) => print('0x' + pwwnOf(d, p.id).replace(/:/g, ''), 'pre')); return true; }
  if (/^cat \/sys\/class\/fc_host\/host\*?\d*\/port_state$/.test(line)) { fcPorts(d).forEach((p) => print(hbaWhy(state, d, p.id) && !/看不到任何 LUN/.test(hbaWhy(state, d, p.id)) ? 'Linkdown' : 'Online', 'pre')); return true; }
  if (c === 'multipath' && /^-ll$/.test(args.join(' '))) {
    if (!paths.length) { print('（沒有任何多路徑的磁碟）', 'warn'); fcPorts(d).forEach((p) => { const why = hbaWhy(state, d, p.id); if (why) print(`  ↳ ${p.label}：${why}`, 'hint'); }); return true; }
    const byLun = {};
    for (const p of paths) (byLun[p.array + '/' + p.lun] ||= []).push(p);
    for (const [k, ps] of Object.entries(byLun)) {
      const a = state.devices[ps[0].array], lun = a.luns.find((x) => x.id === ps[0].lun);
      print(`mpatha (3600a0980383${(hash(k) >>> 0).toString(16).padStart(8, '0')}) dm-0 NETAPP,LUN C-Mode`, 'pre');
      print(`size=${lun.gb}G features='3 queue_if_no_path pg_init_retries 50' hwhandler='1 alua' wp=rw`, 'pre');
      ps.forEach((p, n) => {
        print(`${n === ps.length - 1 ? '`' : '|'}-+- policy='service-time 0' prio=50 status=active`, 'pre');
        print(`${n === ps.length - 1 ? ' ' : '|'} \`- ${n + 1}:0:${n}:${lun.id} sd${String.fromCharCode(98 + n)} 8:${16 * (n + 1)} active ready running（${p.hba} → ${a.name} 的 ${p.tport}，VSAN ${p.vsan}）`, 'pre');
      });
    }
    fcPorts(d).forEach((p) => { if (!paths.some((x) => x.hba === p.id)) print(`  ↳ ${p.label} 沒有路徑：${hbaWhy(state, d, p.id)}`, 'hint'); });
    return true;
  }
  if (c === 'lsblk') {
    print('NAME     MAJ:MIN RM   SIZE RO TYPE  MOUNTPOINTS', 'pre');
    print('sda        8:0    0 446.6G  0 disk', 'pre');
    if (paths.length) {
      const lun = state.devices[paths[0].array].luns.find((x) => x.id === paths[0].lun);
      paths.forEach((_, n) => {
        print(`sd${String.fromCharCode(98 + n)}        8:${16 * (n + 1)}   0  ${lun.gb}G  0 disk`, 'pre');
        print(`└─mpatha 253:0    0  ${lun.gb}G  0 mpath /data`, 'pre');
      });
    }
    return true;
  }
  return false;
}
export const FC_HOST_HELP = '  multipath -ll           儲存的 LUN 與每一條路徑（HBA → 陣列的目標埠）；cat /sys/class/fc_host/host*/port_name 看 HBA 的 pWWN、port_state 看登入了沒；lsblk';
