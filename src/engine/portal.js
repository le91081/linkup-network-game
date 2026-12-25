// 訪客入口 (Captive Portal / Web Auth)
//
// SSID（或 WLC 的 WLAN）設定 portal = { on, ip（入口網頁伺服器）, preauth（認證前允許的位址，逗號分隔，通常是 DNS 伺服器） }。
// 用戶端連上之後、在入口網頁按下同意之前，只能連：入口網頁伺服器、preauth 列出的位址。
// 其他的 HTTP / HTTPS 會被導向入口網頁 (302)，別的流量直接丟掉。
// 作業系統偵測「需不需要登入」要先查 DNS（captive.apple.com、www.msftconnecttest.com）：DNS 不在 preauth 裡，就不會跳出登入頁面。
// state.dyn.webauth[設備] = { at（同意的時間）, ssid }；session 逾時 8 小時要重新同意
import { fmtIp, netOf, parseCidr, parseIp } from './ip.js';

export const WEBAUTH_TTL = 8 * 3600;

/** 這台設備連著的 Wi-Fi 是不是有訪客入口、而且還沒同意：回傳 { assoc, iface, portal } 或 null */
export function portalPending(state, d) {
  for (const i of d.ifaces || []) {
    const a = i.rt && i.rt.assoc;
    if (!a || !a.portal || !a.portal.on) continue;
    const w = ((state.dyn && state.dyn.webauth) || {})[d.id];
    if (w && w.ssid === a.ssid && state.clock - w.at < WEBAUTH_TTL && (w.until == null || state.clock < w.until)) return null;
    return { assoc: a, iface: i, portal: a.portal };
  }
  return null;
}

/** transact 送出之前：還沒同意的訪客只能連入口網頁與 preauth 的位址。回傳 null（放行）或 { reason, redirect } */
export function portalGate(state, d, spec) {
  const p = portalPending(state, d);
  if (!p) return null;
  const portalIp = parseIp(p.portal.ip || '');
  if (spec.dst === portalIp) return null;
  if (String(p.portal.preauth || '').split(/[,\s]+/).filter(Boolean).some((x) => { const c = parseCidr(x); return c ? netOf(spec.dst, c.bits) === c.net : parseIp(x) === spec.dst; })) return null; // 可以寫位址，也可以寫網段（8.8.8.8/32）
  const web = spec.proto === 'tcp' && (spec.dport === 80 || spec.dport === 443);
  return web
    ? { redirect: portalIp, reason: `被導向訪客入口網頁${portalIp != null ? ` http://${fmtIp(portalIp)}/` : ''}：還沒有在入口網頁按下同意（HTTP 302）` }
    : { reason: `訪客入口還沒有通過：認證前只能連入口網頁${p.portal.preauth ? '與 ' + p.portal.preauth : ''}，${fmtIp(spec.dst)} 的封包被丟掉` };
}

/**
 * 訪客在入口網頁按下同意（模擬用戶端的瀏覽器）：作業系統先查 DNS（captive.apple.com）偵測入口，
 * 再連到入口網頁。transactFn 由呼叫的人傳進來（避免互相引入）。回傳 { ok, why }
 */
/** 產生一組訪客碼：6 位數字，hours 小時後失效（從產生的時候算起） */
export function newGuestCode(state, portal, hours = 8) {
  const used = new Set((portal.codes || []).map((c) => c.code));
  let n = 0, code;
  do { code = String(100000 + (Math.imul(Math.floor(state.clock) + 17 + n++ * 40503 + used.size * 97, 2654435761) >>> 0) % 900000); } while (used.has(code));
  const c = { code, until: state.clock + hours * 3600, hours };
  portal.codes = [...(portal.codes || []).filter((x) => x.until > state.clock), c];
  return c;
}
export function portalAccept(state, devId, transactFn, code) {
  const d = state.devices[devId], p = portalPending(state, d);
  if (!p) return { ok: true, already: true };
  let until = null;
  if (p.portal.needCode) {
    const c = (p.portal.codes || []).find((x) => x.code === String(code || '').trim());
    if (!c) return { ok: false, why: '入口網頁要輸入訪客碼：這個訪客碼不對（向櫃台索取）' };
    if (c.until <= state.clock) return { ok: false, why: `訪客碼 ${c.code} 已經過期了（有效 ${c.hours} 小時）` };
    until = c.until;
  }
  const dns = (p.iface.rt.dns || [])[0];
  if (dns == null) return { ok: false, why: '這台設備沒有 DNS 伺服器，作業系統查不到 captive.apple.com，不會跳出登入頁面' };
  const q = transactFn(state, devId, { proto: 'udp', dst: dns, dport: 53, quiet: true });
  if (!q.ok) return { ok: false, why: `沒有跳出登入頁面：作業系統要先查 DNS（captive.apple.com）才知道有訪客入口，可是 DNS 伺服器 ${fmtIp(dns)} 連不到（${q.reason}）。認證前允許的位址 (pre-auth ACL) 要包含 DNS 伺服器` };
  const ip = parseIp(p.portal.ip || '');
  if (ip == null) return { ok: false, why: '訪客入口沒有設定入口網頁伺服器' };
  const r = transactFn(state, devId, { proto: 'tcp', dst: ip, dport: 80, quiet: true });
  if (!r.ok) return { ok: false, why: `入口網頁 http://${fmtIp(ip)}/ 打不開：${r.reason}` };
  (state.dyn.webauth ||= {})[devId] = { at: state.clock, ssid: p.assoc.ssid, ...(until != null ? { until } : {}) }; // 有訪客碼的話，碼過期了就要重新登入
  return { ok: true };
}
