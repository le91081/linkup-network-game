// NFS 掛載與 checkpoint 的寫入（AI 叢集的儲存網路）
//
// 主機：d.mounts = [{ path: '/ckpt', src: '10.30.0.5:/export/ckpt', off? }]   /etc/fstab 裡的 NFS（off：目前沒有掛上）
// 儲存節點：d.exports = [{ path: '/export/ckpt', tb: 80, used: 31 }]，並且開著 NFS（tcp/2049）
// 訓練工作的 checkpoint：state.ckpt = { path: '/ckpt', gb: 400, nodes: ['gpu1', …], limit: 120, every: 3600 }
//   每台節點每隔一段時間把模型的狀態寫到 path。寫入是同步的：寫完之前訓練是停住的，GPU 在空等。
//   關卡把時間停在寫入的那幾分鐘：每台節點有一條往掛載來源的 TCP 流量（能跑多快就跑多快），
//   flowsTick 把它們和其他背景流量一起分配頻寬（同一條線上平分）。
//   結果在 state.rt.ckpt[節點] = { src, ip, server, mbps, secs（照這個速率寫完要幾秒）, why（寫不進去的原因）, where（瓶頸）, via, nic }
//
// 沒有做的：NFS 的版本與選項（nconnect、rsize / wsize）、pNFS 與平行檔案系統把一個檔案分散到好幾台、儲存節點本身磁碟的寫入上限、
//          讀資料集的流量、匯出目錄的用戶端限制（/etc/exports 的網段）。
import { parseIp, fmtIp } from './ip.js';
import { findOwner } from './sim/forward.js';

export const NFS_PORT = 2049;
/** 把「10.30.0.5:/export/ckpt」拆開：{ host, ip, exp }；格式不對回傳 null */
export function parseNfsSrc(src) {
  const m = String(src || '').trim().match(/^([^:\s]+):(\/\S*)$/), ip = m ? parseIp(m[1]) : null;
  return m && ip != null ? { host: m[1], ip, exp: m[2].replace(/\/+$/, '') || '/' } : null;
}
export const mountOf = (d, path) => (d.mounts || []).find((m) => m.path === path) || null;
export const isNfsServer = (d) => !!(d && (d.exports || []).length && (d.services || []).some((s) => s.proto === 'tcp' && s.port === NFS_PORT));
export const exportOf = (d, exp) => (d && d.exports ? d.exports.find((e) => e.path === exp) || null : null);

/**
 * 這個來源掛不掛得上（只看伺服器那一端：位址有沒有人、有沒有開 NFS、有沒有匯出這個目錄；路通不通由呼叫的人用 TCP 測）。
 * 回傳 { server, exp } 或 { err: mount.nfs 會印的訊息, why: 說明 }
 */
export function nfsTarget(state, src) {
  const p = parseNfsSrc(src);
  if (!p) return { err: 'mount.nfs: Failed to resolve server: Name or service not known', why: `來源要寫成 <IP>:/匯出的目錄，例如 10.30.0.5:/export/ckpt` };
  const srv = findOwner(state, p.ip);
  if (!srv) return { p, err: 'mount.nfs: No route to host', why: `${fmtIp(p.ip)} 沒有人回應` };
  if (!(srv.services || []).some((s) => s.proto === 'tcp' && s.port === NFS_PORT)) return { p, server: srv, err: 'mount.nfs: Connection refused', why: `${srv.name} 沒有開 NFS（tcp/${NFS_PORT}）` };
  if (!exportOf(srv, p.exp)) return { p, server: srv, err: `mount.nfs: access denied by server while mounting ${src}`, why: `${srv.name} 沒有匯出 ${p.exp}（showmount -e ${fmtIp(p.ip)} 列出它匯出的目錄）` };
  return { p, server: srv, exp: exportOf(srv, p.exp) };
}

/** 衍生的流量：每台節點寫 checkpoint 的那一條。回傳 { flows, bad: { 節點: 原因 } } */
export function ckptFlows(state) {
  const c = state.ckpt, flows = [], bad = {};
  if (!c || c.on === false) return { flows, bad };
  for (const id of c.nodes || []) {
    const d = state.devices[id];
    if (!d) continue;
    if ((state.down || {})[id] || ((state.rt && state.rt.off) || {})[id] || ((state.rt && state.rt.booting) || {})[id] > 0) { bad[id] = { why: `${d.name} 沒有開機` }; continue; }
    const m = mountOf(d, c.path);
    if (!m) { bad[id] = { why: `${c.path} 沒有掛載任何東西：checkpoint 會寫在本機的磁碟上，節點一壞就跟著不見` }; continue; }
    if (m.off) { bad[id] = { src: m.src, why: `${c.path} 目前沒有掛上（sudo mount ${c.path}）` }; continue; }
    const t = nfsTarget(state, m.src);
    if (t.err) { bad[id] = { src: m.src, why: `${c.path} 掛不上：${t.why}` }; continue; }
    flows.push({ id: 'ckpt:' + id, from: id, ip: t.p.ip, port: NFS_PORT, mbps: 100000, label: `${d.name} 寫 checkpoint`, bulk: 'up', ckpt: id, src: m.src, server: t.server.id });
  }
  return { flows, bad };
}

/** flowsTick 算完之後：整理每台節點的結果（寫一次要幾秒） */
export function ckptResult(state, flows, bad) {
  const c = state.ckpt, out = {};
  if (!c) { delete state.rt.ckpt; return; }
  for (const [id, b] of Object.entries(bad)) out[id] = { mbps: 0, secs: Infinity, ...b };
  for (const f of flows) {
    const r = f.rt || {}, mbps = r.mbps || 0;
    out[f.ckpt] = { src: f.src, ip: f.ip, server: f.server, mbps, secs: mbps > 0 ? (c.gb * 8000) / mbps : Infinity, ...(r.why ? { why: r.why } : {}), where: r.where || '', via: r.via || [], nic: ((((state.dyn || {}).fpath || {})[f.id] || [])[0] || [])[1] || null };
  }
  state.rt.ckpt = out;
}

/** 整個工作寫一次 checkpoint 要多久：最慢的那一台寫完才算（秒）；有節點寫不進去就是 Infinity */
export function ckptTime(state) {
  const c = state.ckpt, r = (state.rt && state.rt.ckpt) || {};
  if (!c) return null;
  return Math.max(0, ...(c.nodes || []).map((id) => (r[id] ? r[id].secs : Infinity)));
}
/** 秒數的寫法：95 秒、2 分 16 秒、1 小時 12 分 */
export function fmtSecs(s) {
  if (!isFinite(s)) return '寫不完';
  const n = Math.round(s);
  if (n < 100) return `${n} 秒`;
  if (n < 3600) return `${Math.floor(n / 60)} 分 ${n % 60} 秒`;
  return `${Math.floor(n / 3600)} 小時 ${Math.floor((n % 3600) / 60)} 分`;
}
