// 主機的用戶端用名稱連線時，一個名稱可能有好幾個位址（AAAA 與 A）：engine/sim/resolve.js 的 resolveAll 照 RFC 6724 排好，
// ftp、ssh、scp、sftp、telnet、wget、curl 一個一個試（connect 失敗就換下一個）。這裡是它們共用的說明文字。
import { fmtIp } from '../engine/ip.js';
import { fmtIp6 } from '../engine/ip6.js';
import { eaiAgain } from '../engine/sim/resolve.js';

/**
 * ssh 主機後面的那幾個字（words：照空白切開的，引號還在）先給本機的 bash 處理：
 * 引號裡的是同一段、引號本身拿掉；引號外面的 | 是本機的管線，> / >> 是把輸出存成本機的檔案（>檔名 黏在一起也可以）。
 * 回傳 { cmd（送到對方執行的那一條）, op（'' | '|' | '>' | '>>'）, to（| 後面的程式或 > 後面的檔名；'' 是沒寫）, all（引號拿掉的整條，給提示用） }
 */
export function sshRemote(words) {
  let q = '', cut = -1;
  for (let w = 0; w < words.length; w++) {
    const x = words[w];
    if (!q && (x === '|' || /^>>?/.test(x))) { cut = w; break; }
    for (const ch of x) { if (q) { if (ch === q) q = ''; } else if (ch === '"' || ch === "'") q = ch; }
  }
  const strip = (ws) => ws.join(' ').replace(/(['"])(.*?)\1/g, '$2').trim();
  const cmd = strip(cut >= 0 ? words.slice(0, cut) : words), all = strip(words);
  if (cut < 0) return { cmd, op: '', to: '', all };
  const x = words[cut];
  if (x === '|') return { cmd, op: '|', to: words[cut + 1] || '', all };
  const m = x.match(/^(>>?)(.*)$/);
  return { cmd, op: m[1], to: m[2] || words[cut + 1] || '', all };
}

/** 位址的文字（IPv6 不加中括號） */
export const addrText = (a) => (a.v6 ? fmtIp6(a.ip) : fmtIp(a.ip));

/** 為什麼是這個順序：這台有全域的 IPv6 位址就 IPv6 在前（RFC 6724 的預設政策），沒有的話 IPv4 在前 */
export const fam6Note = (r) =>
  r.has6 ? '這台有全域的 IPv6 位址，getaddrinfo 把 IPv6 排在 IPv4 前面' : '這台沒有全域的 IPv6 位址，getaddrinfo 把 IPv4 排在前面';

/** getaddrinfo 失敗的文字（gai_strerror）：DNS 伺服器問不到是 EAI_AGAIN，名稱存在但沒有那一種位址是 EAI_NODATA，找不到是 EAI_NONAME */
export const gaiText = (r) => (r.nodata ? 'No address associated with hostname' : r.dead || eaiAgain(r) ? 'Temporary failure in name resolution' : 'Name or service not known');

/** ssh 的 -4 / -6（可以和別的旗標黏在一起：-4v）：最後寫的那一個算數 */
export function sshFam(rest) {
  let f = 0;
  for (const a of rest || []) if (/^-[46AaCfGgKkMNnOqrsTtVvXxYy]+$/.test(a)) for (const ch of a) if (ch === '4' || ch === '6') f = +ch;
  return f;
}

/** 換下一個位址時的說明。f = { v6, shown, hang, reason, w, r0 } */
export const nextNote = (tool, host, f) =>
  `${host} 的 IPv${f.v6 ? 6 : 4} 位址 ${f.shown} ${f.hang ? '一直沒有回答' : '連不上'}（${(f.w && f.w.note) || f.reason}）。${tool} 接著試下一個位址 —— ${fam6Note(f.r0)}`;
