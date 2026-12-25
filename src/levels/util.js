// 關卡定義共用的小工具（建立狀態、解題、檢查）
import { addCable, peerOf } from '../engine/model.js';
import { isCiscoOs } from '../engine/files.js';
import { iosDirty, saveStartup } from '../engine/ios.js';
import { logEvent } from '../engine/ops.js';
import { recompute, runObjective, transact } from '../engine/sim.js';
import { fmtIp } from '../engine/ip.js';

/**
 * 每一關的設備都已經由「前任管理員」設好的東西（index.js 在每一關的 setup() 之後套用；
 * 關卡自己另外建的狀態，例如拿來產生 Git 歷史的舊版網路，也要套用才會一樣）
 */
export function levelDefaults(s) {
  // 關卡自己存過檔、而且存的就是現在這份設定的設備：下面補上的東西也算在存檔裡（不然一開場 reload 就會問「設定改過了，要不要存檔」）
  const saved = Object.values(s.devices).filter((d) => d.startup != null && s.rt && !iosDirty(s, d));
  // spanning-tree portfast default：接終端設備的埠一連上就開始轉送。原廠預設是關閉的（要等 30 秒），在自由模式放一台新的交換器就會遇到。
  for (const d of Object.values(s.devices)) if (d.sw && d.sw.stp && d.sw.stp.portfastDefault == null) d.sw.stp.portfastDefault = true;
  // 遠端管理：網域名稱、SSH 用的 RSA 金鑰、vty 用本機帳號登入（login local）。
  // 原廠的 Cisco 設備這些都沒有，所以 SSH 連不進去；在自由模式或第 11 章會遇到
  for (const d of Object.values(s.devices)) {
    if (!d.mgmt || !isCiscoOs(d)) continue;
    if (d.mgmt.sshKey === undefined) { d.mgmt.sshKey = { bits: 2048, gen: 1 }; d.mgmt.domain ||= 'corp.local'; }
    if (d.mgmt.vtyLogin === undefined) d.mgmt.vtyLogin = 'local';
    if (d.mgmt.snmp === undefined) { d.mgmt.snmp = 'v2c'; d.mgmt.community ||= 'public'; } // 前任留下的 SNMP v2c public
  }
  for (const d of saved) saveStartup(d);
  return s;
}

export const dev = (s, id) => s.devices[id];
/** 關卡開始之前就有的紀錄：rows 是 [{ dev, ago: 幾秒前, sev, tag, msg }]，照時間先後寫進設備的緩衝區（有設 Syslog 的也送過去），其他執行期的狀態重新開始 */
export function oldLogs(s, rows, { sent = null } = {}) {
  delete s.dyn; delete s.rt;
  s.clock = -Math.max(...rows.map((r) => r.ago)) - 60;
  recompute(s);
  delete s.dyn.log; delete s.dyn.syslog;
  s.dyn.log = {};
  for (const r of rows) { s.clock = -r.ago; logEvent(s, s.devices[r.dev], r.sev, r.tag, r.msg); }
  // sent(r)：這一筆當時有送到 Syslog 伺服器（路由還通的時候）
  if (sent) {
    for (const m of (s.dyn.outbox || []).filter((x, k) => sent(rows[k]))) {
      const r = transact(s, m.dev, { proto: 'udp', dst: m.srv, dport: 514, quiet: true }), at = rows[(s.dyn.outbox || []).indexOf(m)];
      if (r.ok) ((s.dyn.syslog ||= {})[r.responder] ||= []).push({ n: m.n, t: -at.ago, ip: fmtIp(r.seenSrc ?? r.srcIp), dev: m.dev, sev: m.sev, line: `<${184 + m.sev}>${m.n}: ${m.line}` });
    }
  }
  const { log, logSeq, syslog } = s.dyn;
  s.dyn = { boot: true, log, logSeq, ...(syslog ? { syslog } : {}) };
  delete s.rt; s.clock = 0;
  for (const d of Object.values(s.devices)) delete d.rt;
  return s;
}
/** 目標：這條連線要被擋下來，而且擋它的要是 by（原因的文字符合 re）—— 別的設定順便擋掉的不算 */
export const stoppedBy = (label, spec, re, by) => ({
  type: 'check', label,
  test(s) {
    const r = runObjective(s, { ...spec, expect: false });
    return !r.pass ? r.reason : re.test(r.reason) || `連線是被擋下了，可是擋它的不是${by}：${r.reason}`;
  },
});
/**
 * 目標：這條 IPsec 通道（s.devices[…].rt.tunnels 裡的一筆）實際談成的加密要符合規定，不符合就回傳原因。
 * want：{ p1: 'AES256 / SHA256 / DH 14', p2: 'AES256 / SHA256', pfs: '14', psk: '…', psk 不符時的說明不印金鑰 }
 */
export function saBad(d, T, want) {
  const where = `${d.name}${T ? ' 的 ' + T.name : ''}`;
  if (!T || !T.up || !T.sa) return `${where} 沒有建立 IPsec SA${T && T.why ? '：' + T.why : ''}`;
  if (want.p1 && T.sa.p1 !== want.p1) return `${where} 的 IKE 談成的是 ${T.sa.p1}，規定是 ${want.p1}`;
  if (want.p2 && T.sa.p2 !== want.p2) return `${where} 的 IPsec 談成的是 ${T.sa.p2}，規定是 ${want.p2}`;
  if (want.pfs != null && T.sa.pfs !== want.pfs) return T.sa.pfs == null ? `${where}：兩端的 PFS 設定不同，規定是 DH ${want.pfs}` : `${where} ${T.sa.pfs ? `的 PFS 是 DH ${T.sa.pfs}` : '沒有開 PFS'}，規定是 DH ${want.pfs}`;
  if (want.psk && T.sa.psk && (T.sa.psk.loc !== want.psk || T.sa.psk.rem !== want.psk)) return `${where} 用的預先共用金鑰不是規定的那一把`;
  return '';
}
export const ifc = (s, id, iid) => dev(s, id).ifaces.find((i) => i.id === iid);
export const link = (s, a, b, kind) => {
  const [ad, ap] = a.split(':'), [bd, bp] = b.split(':');
  const e = addCable(s, ad, ap, bd, bp, kind);
  if (e) throw new Error(e);
};
export const setIp = (s, id, ip, mask = '255.255.255.0', gw = '', dns = '') =>
  Object.assign(dev(s, id).ifaces[0], { mode: 'static', ip, mask, gateway: gw, dns });
export const useDhcp = (s, id) => { dev(s, id).ifaces[0].mode = 'dhcp'; };
export const swp = (s, id, pid) => dev(s, id).sw.ports[pid];
export const addVlan = (s, id, vid, name) => {
  const v = dev(s, id).sw.vlans;
  if (!v.some((x) => x.id === vid)) v.push({ id: vid, name });
};
/** 交換器上接到某台設備的那個埠的設定 */
export const portTo = (s, swId, devId) => {
  for (const p of dev(s, swId).ports) {
    const peer = peerOf(s, swId, p.id);
    if (peer && peer.dev === devId) return dev(s, swId).sw.ports[p.id];
  }
  return null;
};
/** 交換器上接到某台設備的那個埠「現在」的模式：access / trunk / down（dynamic 的埠要看 DTP 的結果） */
export const operTo = (s, swId, devId) => {
  for (const p of dev(s, swId).ports) {
    const peer = peerOf(s, swId, p.id);
    if (peer && peer.dev === devId) { const t = dev(s, swId).rt && dev(s, swId).rt.dtp && dev(s, swId).rt.dtp[p.id]; return t ? t.oper : dev(s, swId).sw.ports[p.id].mode; }
  }
  return null;
};
export const wlan = (s, id) => dev(s, id).ifaces.find((i) => i.bind.t === 'wlan');
export const joinWifi = (s, id, ssid, pass) => Object.assign(wlan(s, id).wifi, { ssid, pass });

export const WEB = [{ proto: 'tcp', port: 443, name: 'HTTPS 網站' }, { proto: 'tcp', port: 80, name: 'HTTP 網站' }];
export const DB = [{ proto: 'tcp', port: 3306, name: 'MySQL 資料庫' }];
export const SSH = [{ proto: 'tcp', port: 22, name: 'SSH' }];
