// 設備自己的管理流量（TFTP / FTP 傳檔、Syslog、NTP）從哪個介面、哪個 VRF 送出去。
// 帶外管理埠（Catalyst 9300 的 Gi0/0）在 Mgmt-vrf 裡：伺服器只接在管理網路時，要指定 source-interface 或 vrf，
// 不然會照全域的路由表送，走正式的網路 (in-band)。
//
// d.srcIf = { tftp, ftp, ssh }（ip tftp | ftp | ssh source-interface <介面>）；Nexus 另有 d.srcIfVrf = { VRF: { tftp, ftp, ssh } }（… source-interface <介面> vrf <名稱>）；d.mgmt.syslogVrf（logging host <IP> vrf <名稱>）、d.mgmt.ntpVrf（ntp server vrf <名稱> <IP>）
export function mgmtSpec(d, kind) {
  // Nexus 的 copy 自己決定 VRF 與來源位址（engine/nxcopy.js：vrf 參數、Enter vrf、每個 VRF 各自的 source-interface）
  if (/^n9/.test(d.model) && (kind === 'tftp' || kind === 'ftp' || kind === 'scp')) return {};
  // ip ssh source-interface 管 SSH 的用戶端，也管 SCP / SFTP 的 copy（UCS FI 直接記在 scp）
  const si = d.srcIf || {}, id = si[kind] || (kind === 'scp' ? si.ssh : undefined), i = id && d.ifaces.find((x) => x.id === id);
  if (i && i.rt && i.rt.ip != null) return { vrf: i.vrf || '', srcIp: i.rt.ip };
  const m = d.mgmt || {}, v = kind === 'syslog' ? m.syslogVrf : kind === 'ntp' ? m.ntpVrf : '';
  return v ? { vrf: v } : {};
}
/** 帶外管理埠：不是交換埠、只能在 Mgmt-vrf */
export const isMgmtPort = (d, pid) => !!(d.ports || []).find((p) => p.id === pid && p.mgmt);
/** 管理用的 VRF 叫什麼：Nexus 是 management，Catalyst 9300 是 Mgmt-vrf */
export const mgmtVrf = (d) => (/^n9/.test(d.model) ? 'management' : 'Mgmt-vrf');
/**
 * IPv6 的來源位址：ip tftp | ftp | ssh | telnet source-interface 指定的介面上第一個全域位址（{ src }，給 transact6）。
 * 沒有指定、或那個介面沒有 IPv6 位址：{}（transact6 自己照出去的介面選）。IPv6 這裡沒有 VRF
 */
export function mgmtSrc6(d, kind) {
  if (/^n9/.test(d.model) && kind !== 'ssh' && kind !== 'telnet') return {};
  const si = d.srcIf || {}, id = si[kind] || (kind === 'scp' ? si.ssh : undefined), i = id && d.ifaces.find((x) => x.id === id);
  const a = i && i.rt && i.rt.v6 && (i.rt.v6.addrs || [])[0];
  return a ? { src: a.ip } : {};
}
