// 主機名稱（/etc/hostname）：終端機的提示字元、SNMP 的 sysName、SMTP 與 FTP 的歡迎訊息、snakeoil 憑證這些都用它

/** 設備名稱裡的英數字；沒有英文字母的（工程師 1、1201 號房、分店）用設備的代號 */
function plainName(d) {
  if (d.git) return 'backup';
  const s = d.name.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
  return /[a-z]/.test(s) ? s : d.ansible ? 'ansible' : idName(d);
}
const idName = (d) => d.id.replace(/[^\w-]+/g, '-').toLowerCase();

/** 裝系統的時候取的主機名稱：同一個網路裡重複的（業務 PC、研發 PC 都是 pc）用設備的代號，才分得出是哪一台 */
export const nameHost = (d) => (d.rt && d.rt.dupHost ? idName(d) : plainName(d));
/** 主機名稱（hostnamectl 改過的照改過的） */
export const hostOf = (d) => (d.sysHost && d.sysHost.stat) || nameHost(d);

/** 標出名稱重複的主機（每次重新計算的時候：改名稱、加設備之後會變） */
export function markHosts(state) {
  const by = {};
  for (const d of Object.values(state.devices)) if (d.kind === 'host' && !d.git) (by[plainName(d)] ||= []).push(d);
  for (const list of Object.values(by)) if (list.length > 1) for (const d of list) d.rt.dupHost = true;
}
