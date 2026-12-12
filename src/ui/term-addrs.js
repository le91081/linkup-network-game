// 主機的用戶端用名稱連線時，一個名稱可能有好幾個位址（AAAA 與 A）：engine/sim/resolve.js 的 resolveAll 照 RFC 6724 排好，
// ftp、ssh、scp、sftp、telnet、wget、curl 一個一個試（connect 失敗就換下一個）。這裡是它們共用的說明文字。
import { fmtIp } from '../engine/ip.js';
import { fmtIp6 } from '../engine/ip6.js';

/** 位址的文字（IPv6 不加中括號） */
export const addrText = (a) => (a.v6 ? fmtIp6(a.ip) : fmtIp(a.ip));

/** 為什麼是這個順序：這台有全域的 IPv6 位址就 IPv6 在前（RFC 6724 的預設政策），沒有的話 IPv4 在前 */
export const fam6Note = (r) =>
  r.has6 ? '這台有全域的 IPv6 位址，getaddrinfo 把 IPv6 排在 IPv4 前面' : '這台沒有全域的 IPv6 位址，getaddrinfo 把 IPv4 排在前面';

/** getaddrinfo 失敗的文字（gai_strerror）：DNS 伺服器問不到是 EAI_AGAIN，名稱存在但沒有那一種位址是 EAI_NODATA，找不到是 EAI_NONAME */
export const gaiText = (r) => (r.nodata ? 'No address associated with hostname' : r.dead ? 'Temporary failure in name resolution' : 'Name or service not known');

/** ssh 的 -4 / -6（可以和別的旗標黏在一起：-4v）：最後寫的那一個算數 */
export function sshFam(rest) {
  let f = 0;
  for (const a of rest || []) if (/^-[46AaCfGgKkMNnOqrsTtVvXxYy]+$/.test(a)) for (const ch of a) if (ch === '4' || ch === '6') f = +ch;
  return f;
}

/** 換下一個位址時的說明。f = { v6, shown, hang, reason, w, r0 } */
export const nextNote = (tool, host, f) =>
  `${host} 的 IPv${f.v6 ? 6 : 4} 位址 ${f.shown} ${f.hang ? '一直沒有回答' : '連不上'}（${(f.w && f.w.note) || f.reason}）。${tool} 接著試下一個位址 —— ${fam6Note(f.r0)}`;
