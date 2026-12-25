// TFTP（RFC 1350）的埠：要求送到伺服器的 UDP 69，伺服器替這一次傳輸另外開一個新的埠（TID），之後的資料與確認都在「用戶端的埠 ↔ 那個新的埠」之間。
// 所以只放行 UDP 69 的 ACL 擋得住資料：上傳時用戶端的資料送不到新的埠，下載時確認送不到。
// 這裡只決定每個封包的內容；真的送出去的是 transact.js（IPv4）與 sim6.js（IPv6）
import { hash } from './core.js';

/** TFTP 標頭之外，一個區塊預設裝多少（blksize 選項沒談的話） */
export const TFTP_BLK = 512;
const cut = (blk) => Math.min(1468, Math.max(8, +blk || TFTP_BLK));

/**
 * 伺服器收到要求（q：要求的內容 { op: 'RRQ' | 'WRQ', file }，沒有寫就當成下載）之後的兩個封包。
 * ans：伺服器怎麼回 { nak: [錯誤代碼, 訊息] } 或 { size: 檔案大小, blk: 區塊大小 }；沒有給就當成有一個大檔案
 * 回傳 { port（新的埠）, put, first（伺服器送的：資料第 1 塊、確認第 0 塊或錯誤）, second（用戶端送的；錯誤不用回）, whole（檔案只有一塊：下載的人收到就完整了）}
 */
export function tftpPlan(state, srv, from, q, ans) {
  const put = !!q && q.op === 'WRQ', a = ans || {}, blk = cut(a.blk), n = a.size == null ? blk : Math.min(blk, a.size);
  // Linux 的暫時埠（ip_local_port_range 32768–60999）：每個要求都是新的一個，重送的要求也是
  const port = 32768 + (hash(`tftp/${srv.id}/${from}/${(q && q.file) || ''}/${state.clock || 0}`) % 28232);
  const file = q && q.file, D = (o) => ({ kind: 'tftp', ...o, ...(file ? { file } : {}) });
  const data = { data: D({ op: 'DATA', block: 1, n, last: n < blk }), pay: 4 + n };
  if (a.nak) return { port, put, nak: a.nak, first: { data: D({ op: 'ERROR', code: a.nak[0], msg: a.nak[1] }), pay: 5 + a.nak[1].length } };
  return put ? { port, put, first: { data: D({ op: 'ACK', block: 0 }), pay: 4 }, second: data } : { port, put, first: data, second: { data: D({ op: 'ACK', block: 1 }), pay: 4 }, whole: a.size != null && a.size < blk };
}
export const tftpText = (d) => (d.op === 'DATA' ? `TFTP DATA 第 ${d.block} 塊（${d.n} 位元組）` : d.op === 'ACK' ? `TFTP ACK 第 ${d.block} 塊` : `TFTP ERROR ${d.code}（${d.msg}）`);
