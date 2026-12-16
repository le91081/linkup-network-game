// 各家設備的 TCP/IP 堆疊怎麼回答「不尋常」的封包 —— nmap -O（osscan2.cc）送的 16 個探測：
//   六個 SYN（SEQ，選項各不相同）、兩個 ICMP Echo（IE：code 9 / 0、TOS、DF）、一個送到關著的 UDP 埠的資料包（U1：300 個 'C'），
//   ECN（SYN 加 ECE、CWR）、T2（沒有旗標）、T3（SYN、FIN、URG、PSH）、T4（ACK）送到開著的埠，T5（SYN）、T6（ACK）、T7（FIN、PSH、URG）送到關著的埠。
// 回答的細節（視窗、選項的順序、DF、IP ID、初始序號、時間戳記的頻率、ICMP 錯誤引用多少原封包）每一家都不一樣，nmap 靠這些猜作業系統。
//
// Linux（Ubuntu 24.04 的 6.8，以及用 Linux 核心的設備）照核心的邏輯算：tcp_v4_send_reset、tcp_options_write、tcp_select_initial_window、
//   secure_tcp_seq（siphash 加上 ns >> 6）、tcp_ns_to_ts 的 1000 Hz 與每一對位址各自的亂數起點（4.10 起）。
// 其他系統（Cisco IOS / IOS-XE、NX-OS、FortiOS、JUNOS、ESXi、iOS、HP 與 APC 的嵌入式堆疊、ONTAP、BIG-IP）照 nmap-os-db 裡同一家設備
//   最新的一筆紀錄（實機量到的結果）取一組具體的值；那些紀錄比遊戲裡的韌體舊，見 docs/limits.md。
// 封包一開始的 TTL 一律照遊戲的模型（engine/sim/core.js 的 initTtl：Cisco、FortiGate、BIG-IP 255，其他 64）。
import { hash } from './sim/core.js';
import { uptimeOf } from './ops.js';
import { CATALOG } from './model.js';

export const TH = { FIN: 1, SYN: 2, RST: 4, PSH: 8, ACK: 16, URG: 32, ECE: 64, CWR: 128 };
const u32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];

// ───────────── 各家的回答（nmap 的寫法：沒有範圍、沒有「或」，是一台設備真的回的那一組） ─────────────
// SEQ 的 TI / CI / II 是 IP ID 的產生方式（Z 都是 0、I 遞增、RD 亂數、RI 亂數的正增量、BI 位元組順序反了的遞增），SS=S 而且 TI 與 II 一樣是 TCP 與 ICMP 共用一個計數器
//   （NX-OS 的 TI=I、II=RI 是兩個計數器：nmap 的 SS 只看 ICMP 的第一個值比不比 TCP 的最後一個小，所以 S 或 O 看當時兩個計數器誰大，nmap-os-db 裡的 Nexus 兩種都有）；
// isn 是初始序號（rand：Linux 的 secure_tcp_seq，四元組的雜湊加上時間 —— nmap 每一輪用同一組埠，所以每一輪量到的 SP 都一樣；esxi：時間為主加一點擾動、偶數；
//   { lo, hi, p }：每一條新連線往上加 [lo, hi) 之間的亂數，p 的機率不加（0 到 2³¹ 就等於每條連線完全亂數）——
//   範圍照那一筆紀錄的 SP（增量的標準差）與 ISR（平均每秒增加多少）挑，nmap 每 100 毫秒一個 SYN 量出來大多落在範圍內，落在外面的話下一輪重新量），ts 是時間戳記的頻率與起點（boot：開機起算、rand：每一對位址一個亂數）。
const G30 = 2 ** 30;
const FIXED = {
  // Cisco IOS 15.2 - 15.5（nmap-os-db；II 取 Cisco IOS 15 那一筆）：MSS 回 min(對方的, 自己的)、沒有給就 536，選項後面補 EOL，都不設 DF
  ios: {
    isn: { lo: 0, hi: G30 }, ts: { hz: 1000, off: 'boot' }, ref: 'Cisco IOS 15.2 - 15.5',
    t: 'SEQ(TI=RD%CI=RD%II=RI)OPS(O1=M5B4SNNT11LL%O2=M578SNNT11LL%O3=M280T11LL%O4=M218SNNT11LL%O5=M218SNNT11LL%O6=M109SNNT11LL)WIN(W1=1020%W2=1020%W3=1020%W4=1020%W5=1020%W6=1020)'
      + 'ECN(R=Y%DF=N%W=1020%O=M5B4SLL%CC=N%Q=)T1(R=Y%DF=N%S=O%A=S+%F=AS%RD=0%Q=)T2(R=N)T3(R=N)T4(R=Y%DF=N%W=0%S=A%A=Z%F=R%O=%RD=0%Q=)T5(R=Y%DF=N%W=0%S=A%A=S+%F=AR%O=%RD=0%Q=)'
      + 'T6(R=Y%DF=N%W=0%S=A%A=Z%F=R%O=%RD=0%Q=)T7(R=Y%DF=N%W=0%S=A%A=S%F=AR%O=%RD=0%Q=)U1(R=Y%DF=N%IPL=38%UN=0%RIPL=G%RID=G%RIPCK=G%RUCK=G%RUD=G)IE(R=Y%DFI=S%CD=S)',
  },
  // Cisco Nexus（NX-OS 7.2）：MSS 536、視窗跟著對方的選項變、U1 引用的 IP 檢查碼是錯的、UDP 檢查碼清成 0
  nxos: {
    isn: { lo: G30 / 2, hi: 2 * G30 }, ts: { hz: 8, off: 'boot' }, ref: 'Cisco Nexus switch (NX-OS 7.2)',
    t: 'SEQ(TI=I%CI=I%II=RI%SS=S)OPS(O1=M218NNT11%O2=M218NNT11%O3=M218NNT11%O4=M218NNT11%O5=M218NNT11%O6=M109NNT11)WIN(W1=47F4%W2=47F4%W3=4998%W4=49B0%W5=49B0%W6=4A1F)'
      + 'ECN(R=Y%DF=N%W=4CC0%O=M218%CC=N%Q=)T1(R=Y%DF=N%S=O%A=S+%F=AS%RD=0%Q=)T2(R=N)T3(R=N)T4(R=Y%DF=N%W=0%S=A%A=Z%F=R%O=%RD=0%Q=)T5(R=Y%DF=N%W=0%S=Z%A=S+%F=AR%O=%RD=0%Q=)'
      + 'T6(R=Y%DF=N%W=0%S=A%A=Z%F=R%O=%RD=0%Q=)T7(R=Y%DF=N%W=0%S=Z%A=S%F=AR%O=%RD=0%Q=)U1(R=Y%DF=N%IPL=38%UN=0%RIPL=G%RID=G%RIPCK=I%RUCK=0%RUD=G)IE(R=Y%DFI=S%CD=S)',
  },
  // FortiGate（FortiGate 100D 的兩筆；U1 取 FortiOS 5.0.6 那一筆）：ECN 的 SYN、沒有連線的 ACK、FIN 都默默丟掉。
  // 遊戲裡打給 FortiGate 自己、沒有開的埠一律不回（engine/sim/forward.js），所以 T5 與 U1 實際上用不到，留著是那一筆紀錄的原樣
  fortios: {
    isn: { lo: 0, hi: 1.5 * G30 }, ts: { hz: 100, off: 'boot' }, ref: 'Fortinet FortiGate 100D firewall',
    t: 'SEQ(TI=RD%II=I)OPS(O1=M5B4ST11NW1%O2=M5B4ST11NW1%O3=M5B4NNT11NW1%O4=M5B4ST11NW1%O5=M5B4ST11NW1%O6=M5B4ST11)WIN(W1=16A0%W2=16A0%W3=16A0%W4=16A0%W5=16A0%W6=16A0)'
      + 'ECN(R=N)T1(R=Y%DF=Y%S=O%A=S+%F=AS%RD=0%Q=)T2(R=N)T3(R=N)T4(R=N)T5(R=Y%DF=N%W=0%S=Z%A=S+%F=AR%O=%RD=0%Q=)T6(R=N)T7(R=N)'
      + 'U1(R=Y%DF=N%IPL=164%UN=0%RIPL=G%RID=G%RIPCK=G%RUCK=G%RUD=G)IE(R=Y%DFI=N%CD=S)',
  },
  // Juniper EX2200（JUNOS 12，FreeBSD 的堆疊）：SYN 帶 FIN 也照樣回 SYN-ACK
  junos: {
    isn: { lo: G30 / 4, hi: 1.25 * G30 }, ts: { hz: 1000, off: 'boot' }, ref: 'Juniper EX2200 switch (JUNOS 12)',
    t: 'SEQ(TI=I%CI=I%II=I%SS=O)OPS(O1=M5B4NW1NNT11SLL%O2=M5B4NW1NNT11SLL%O3=M5B4NW1NNT11%O4=M5B4NW1NNT11SLL%O5=M5B4NW1NNT11SLL%O6=M5B4NNT11SLL)WIN(W1=FFFF%W2=FFFF%W3=FFFF%W4=FFFF%W5=FFFF%W6=FFFF)'
      + 'ECN(R=Y%DF=Y%W=FFFF%O=M5B4NW1SLL%CC=N%Q=)T1(R=Y%DF=Y%S=O%A=S+%F=AS%RD=0%Q=)T2(R=N)T3(R=Y%DF=Y%W=FFFF%S=O%A=S+%F=AS%O=M5B4NW1NNT11SLL%RD=0%Q=)'
      + 'T4(R=Y%DF=N%W=0%S=A%A=Z%F=R%O=%RD=0%Q=)T5(R=Y%DF=N%W=0%S=Z%A=S+%F=AR%O=%RD=0%Q=)T6(R=Y%DF=N%W=0%S=A%A=Z%F=R%O=%RD=0%Q=)T7(R=Y%DF=N%W=0%S=Z%A=S%F=AR%O=%RD=0%Q=)'
      + 'U1(R=Y%DF=Y%IPL=38%UN=0%RIPL=G%RID=G%RIPCK=G%RUCK=G%RUD=G)IE(R=Y%DFI=S%CD=S)',
  },
  // VMware ESXi（6.0.0 那一筆）：初始序號跟著時間走、都是偶數
  esxi: {
    isn: 'esxi', ts: { hz: 100, off: 'boot' }, ref: 'VMware ESXi 6.0.0',
    t: 'SEQ(TI=I%CI=I%II=I%SS=S)OPS(O1=M5B4NW9ST11%O2=M578NW9ST11%O3=M280NW9NNT11%O4=M5B4NW9ST11%O5=M218NW9ST11%O6=M109ST11)WIN(W1=FFFF%W2=FFFF%W3=FFFF%W4=FFFF%W5=FFFF%W6=FFFF)'
      + 'ECN(R=Y%DF=Y%W=FFFF%O=M5B4NW9SLL%CC=N%Q=)T1(R=Y%DF=Y%S=O%A=S+%F=AS%RD=0%Q=)T2(R=N)T3(R=N)T4(R=Y%DF=Y%W=0%S=A%A=Z%F=R%O=%RD=0%Q=)T5(R=Y%DF=Y%W=0%S=Z%A=S+%F=AR%O=%RD=0%Q=)'
      + 'T6(R=Y%DF=Y%W=0%S=A%A=Z%F=R%O=%RD=0%Q=)T7(R=Y%DF=Y%W=0%S=Z%A=S%F=AR%O=%RD=0%Q=)U1(R=Y%DF=N%IPL=38%UN=0%RIPL=G%RID=G%RIPCK=G%RUCK=G%RUD=G)IE(R=Y%DFI=S%CD=S)',
  },
  // Apple（macOS 10.13 - 10.15、iOS 11 - 13 那一筆，XNU）：U1 引用的 UDP 檢查碼清成 0
  apple: {
    isn: { lo: 0.2 * G30, hi: 2 * G30 }, ts: { hz: 1000, off: 'rand' }, ref: 'Apple macOS 10.13 (High Sierra) - 10.15 (Catalina) or iOS 11.0 - 13.4 (Darwin 17.0.0 - 19.6.0)',
    t: 'SEQ(TI=Z%CI=RD%II=RI)OPS(O1=M5B4NW6NNT11SLL%O2=M5B4NW6NNT11SLL%O3=M5B4NW6NNT11%O4=M5B4NW6NNT11SLL%O5=M5B4NW6NNT11SLL%O6=M5B4NNT11SLL)WIN(W1=FFFF%W2=FFFF%W3=FFFF%W4=FFFF%W5=FFFF%W6=FFFF)'
      + 'ECN(R=Y%DF=Y%W=FFFF%O=M5B4NW6SLL%CC=Y%Q=)T1(R=Y%DF=Y%S=O%A=S+%F=AS%RD=0%Q=)T2(R=N)T3(R=N)T4(R=Y%DF=Y%W=0%S=A%A=Z%F=R%O=%RD=0%Q=)T5(R=Y%DF=N%W=0%S=Z%A=S+%F=AR%O=%RD=0%Q=)'
      + 'T6(R=Y%DF=Y%W=0%S=A%A=Z%F=R%O=%RD=0%Q=)T7(R=Y%DF=N%W=0%S=Z%A=S%F=AR%O=%RD=0%Q=)U1(R=Y%DF=N%IPL=38%UN=0%RIPL=G%RID=G%RIPCK=G%RUCK=0%RUD=G)IE(R=Y%DFI=S%CD=S)',
  },
  // HP LaserJet Pro（M476dw 那一筆）：視窗跟著對方的 MSS 變
  hp: {
    isn: { lo: 0, hi: 2 * G30 }, ts: { hz: 1000, off: 'boot' }, ref: 'HP LaserJet M476dw printer',
    t: 'SEQ(TI=I%CI=I%II=I%SS=S)OPS(O1=M5B4NW0NNSNNT11%O2=M578NW0NNSNNT11%O3=M280NW0NNT11%O4=M5B4NW0NNSNNT11%O5=M218NW0NNSNNT11%O6=M109NNSNNT11)WIN(W1=21F0%W2=2088%W3=2258%W4=21F0%W5=20C0%W6=209D)'
      + 'ECN(R=Y%DF=Y%W=2238%O=M5B4NW0NNS%CC=N%Q=)T1(R=Y%DF=Y%S=O%A=S+%F=AS%RD=0%Q=)T2(R=N)T3(R=N)T4(R=Y%DF=N%W=0%S=A%A=Z%F=R%O=%RD=0%Q=)T5(R=Y%DF=N%W=0%S=Z%A=S+%F=AR%O=%RD=0%Q=)'
      + 'T6(R=Y%DF=N%W=0%S=A%A=Z%F=R%O=%RD=0%Q=)T7(R=N)U1(R=Y%DF=N%IPL=38%UN=0%RIPL=G%RID=G%RIPCK=G%RUCK=G%RUD=G)IE(R=Y%DFI=N%CD=S)',
  },
  // APC 的網路管理卡（AOS 3.7.4 那一筆）：初始序號是亂數的正增量
  apc: {
    isn: { p: 0.4, lo: 1.2e8, hi: 1.8e8 }, ts: { hz: 1000, off: 'boot' }, ref: 'APC AOS 3.7.4',
    t: 'SEQ(TI=RD%CI=I%II=I)OPS(O1=M5B4NW0NNSNNT11%O2=M578NW0NNSNNT11%O3=M280NW0NNT11%O4=M5B4NW0NNSNNT11%O5=M218NW0NNSNNT11%O6=M109NNSNNT11)WIN(W1=10F8%W2=1044%W3=112C%W4=10F8%W5=1060%W6=10CD)'
      + 'ECN(R=Y%DF=N%W=111C%O=M5B4NW0NNS%CC=N%Q=)T1(R=Y%DF=N%S=O%A=S+%F=AS%RD=0%Q=)T2(R=N)T3(R=N)T4(R=Y%DF=N%W=0%S=A%A=Z%F=R%O=%RD=0%Q=)T5(R=Y%DF=N%W=0%S=Z%A=S+%F=AR%O=%RD=0%Q=)'
      + 'T6(R=Y%DF=N%W=0%S=A%A=Z%F=R%O=%RD=0%Q=)T7(R=N)U1(R=Y%DF=N%IPL=38%UN=0%RIPL=G%RID=G%RIPCK=G%RUCK=G%RUD=G)IE(R=Y%DFI=N%CD=S)',
  },
  // NetApp（Data ONTAP 8 那一筆）：關著的埠回的 RST 照抄探測的視窗（echoWin）；SYN 帶 FIN 回 RST
  ontap: {
    isn: { lo: 0, hi: 2 * G30 }, ts: { hz: 1000, off: 'boot' }, ref: 'NetApp Data ONTAP 8', echoWin: true,
    t: 'SEQ(TI=RD%CI=RD%II=BI)OPS(O1=M5B4NNSNW7NNT11%O2=M5B4NNSNW7NNT11%O3=M5B4NW7NNT11%O4=M5B4NNSNW7NNT11%O5=M5B4NNSNW7NNT11%O6=M5B4NNSNNT11)WIN(W1=832C%W2=8340%W3=8200%W4=8000%W5=81D0%W6=805C)'
      + 'ECN(R=Y%DF=Y%W=832C%O=M5B4NNSNW7%CC=N%Q=)T1(R=Y%DF=Y%S=O%A=S+%F=AS%RD=0%Q=)T2(R=N)T3(R=Y%DF=N%W=0%S=Z%A=S+%F=AR%O=%RD=0%Q=)T4(R=Y%DF=N%W=0%S=A%A=Z%F=R%O=%RD=0%Q=)'
      + 'T5(R=Y%DF=Y%W=7A69%S=Z%A=S+%F=AR%O=%RD=0%Q=)T6(R=Y%DF=Y%W=8000%S=A%A=Z%F=R%O=%RD=0%Q=)T7(R=Y%DF=Y%W=FFFF%S=Z%A=S+%F=AR%O=%RD=0%Q=)'
      + 'U1(R=Y%DF=Y%IPL=38%UN=0%RIPL=G%RID=G%RIPCK=G%RUCK=G%RUD=G)IE(R=Y%DFI=S%CD=S)',
  },
  // F5 BIG-IP（TMOS 11.6 那一筆）：沒有連線的 ACK 回 RST, ACK（確認號照抄序號）
  bigip: {
    isn: { lo: 0, hi: 2 * G30 }, ts: { hz: 1000, off: 'boot' }, ref: 'F5 BIG-IP Local Traffic Manager load balancer (TMOS 11.6)',
    t: 'SEQ(TI=RD%CI=RI%II=RD)OPS(O1=M5B4NNT11SLL%O2=M5B4NNT11SLL%O3=M5B4NNT11%O4=M5B4NNT11SLL%O5=M5B4NNT11SLL%O6=M5B4NNT11SLL)WIN(W1=111C%W2=1068%W3=780%W4=648%W5=648%W6=31B)'
      + 'ECN(R=Y%DF=Y%W=111C%O=M5B4SLL%CC=N%Q=)T1(R=Y%DF=Y%S=O%A=S+%F=AS%RD=0%Q=)T2(R=N)T3(R=N)T4(R=Y%DF=Y%W=0%S=A%A=S%F=AR%O=%RD=0%Q=)T5(R=Y%DF=Y%W=0%S=Z%A=S+%F=AR%O=%RD=0%Q=)'
      + 'T6(R=Y%DF=Y%W=0%S=A%A=S%F=AR%O=%RD=0%Q=)T7(R=N)U1(R=Y%DF=Y%IPL=38%UN=0%RIPL=G%RID=G%RIPCK=G%RUCK=G%RUD=G)IE(R=Y%DFI=Y%CD=S)',
  },
};
/**
 * 用 Linux 核心的設備：一樣的邏輯，參數不同（hz 是核心的 CONFIG_HZ：jiffies 一秒跳幾下）。
 *   linux：4.19 之後的核心（Ubuntu 24.04 的 6.8，CONFIG_HZ=1000；RouterOS 7 是 5.6）—— SYN-ACK 的視窗是 64 KB 以內 MSS 的整數倍（tcp_rmem[1] = 131072）、
 *     視窗縮放 7、時間戳記 1 毫秒一跳、每一對位址一個亂數起點（tsoffset，4.10 起）
 *   linux4：4.13 – 4.18（EdgeOS 2 的 4.14）—— 視窗還是 20 個 MSS（tcp_rmem[1] = 87380），時間戳記已經是 1 毫秒加亂數起點
 *   linuxOld：4.12 以前的嵌入式核心（NAS、攝影機、IP 電話、家用路由器、基地台…）—— 20 個 MSS；時間戳記就是 jiffies（CONFIG_HZ=250），
 *     而 jiffies 開機的時候從 -300 秒起算（INITIAL_JIFFIES）：nmap 猜的開機時間會少 5 分鐘
 */
const LINUX = {
  linux: { win: 'fill', ws: 7, ts: { hz: 1000, off: 'rand' }, hz: 1000 },
  linux4: { win: 20, ws: 7, ts: { hz: 1000, off: 'rand' }, hz: 250 },
  linuxOld: { win: 20, ws: 7, ts: { hz: 250, off: 'jiffies' }, hz: 250 },
};
export const STACK_REF = { linux: 'Linux 4.15 - 5.8', linux4: 'Linux 3.2 - 4.9', linuxOld: 'Linux 3.2 - 4.9', ...Object.fromEntries(Object.entries(FIXED).map(([k, v]) => [k, v.ref])) };
export const isLinuxStack = (k) => !!LINUX[k];

/** nmap 的寫法 → { 測試: { 屬性: 值 } } */
export function parseTests(s) {
  const o = {};
  for (const m of s.matchAll(/([A-Z0-9]+)\(([^)]*)\)/g)) {
    const t = {};
    if (m[2]) for (const kv of m[2].split('%')) { const i = kv.indexOf('='); t[kv.slice(0, i)] = kv.slice(i + 1); }
    o[m[1]] = t;
  }
  return o;
}
const PARSED = {};
const fixedOf = (k) => (PARSED[k] ||= parseTests(FIXED[k].t));

// ───────────── 這台設備跑的是哪一種堆疊 ─────────────
const NXOS = new Set(['n93180', 'n9332', 'n9364', 'n9332d', 'n93180aci', 'n9332aci', 'mds9148t', 'mds9132t', 'ucs6454', 'ucs6454i']);
const OLD_LINUX = new Set(['nas', 'ipcam', 'wificam', 'nvr', 'homerouter', 'ont', 'ipphone', 't54w', 'ap', 'ap7', 'ap6e', 'ape7', 'c9120', 'scanner24', 'iot24']);
/** ip：被探測的那個位址（網際網路那一台：業者的閘道是路由器，上面的主機是 Linux 伺服器） */
export function stackOf(dev, ip) {
  if (!dev) return 'linux';
  const m = dev.model, c = CATALOG[m] || {};
  if (dev.kind === 'internet') return ip == null || dev.ifaces.some((i) => i.rt && i.rt.ip === ip) ? 'ios' : 'linux';
  if (m === 'erx') return 'linux4';
  if (c.junos) return 'junos';
  if (m === 'esxi') return 'esxi';
  if (m === 'phone') return 'apple';
  if (m === 'printer' || m === 'wprinter') return 'hp';
  if (m === 'ups') return 'apc';
  if (m === 'fcarray') return 'ontap';
  if (m === 'bigip') return 'bigip';
  if (dev.kind === 'firewall' && c.vendor === 'Fortinet') return 'fortios';
  if (NXOS.has(m)) return 'nxos';
  if (OLD_LINUX.has(m)) return 'linuxOld';
  if (c.vendor === 'Cisco' && ['router', 'mswitch', 'l3switch', 'wlc'].includes(dev.kind)) return 'ios';
  if (['metroe', 'metroelan'].includes(m)) return 'ios';
  return 'linux';
}

// ───────────── 時鐘、計數器 ─────────────
const bag = (state, dev) => ((state.dyn.osst ||= {})[dev.id] ||= { g: hash('ipid/' + dev.id) & 0xffff, icmp: (hash('ipid/' + dev.id) + 0x8000) & 0xffff, per: {}, isn: hash('isn0/' + dev.id), at: null });
/** 時間戳記：boot 是開機到現在 × 頻率；jiffies 是從開機前 300 秒起算；rand 是每一對位址一個亂數起點（Linux 4.10 起的 tsoffset） */
function tsNow(state, dev, prof, src, dst) {
  const t = prof.ts;
  if (!t) return 0;
  if (t.off === 'rand') return (hash(`tsoff|${dev.id}|${src}|${dst}`) + Math.floor(uptimeOf(state, dev) * t.hz)) >>> 0;
  const up = uptimeOf(state, dev) - (t.off === 'jiffies' ? 300 : 0);
  return ((Math.floor(up * t.hz) % 4294967296) + 4294967296) % 4294967296;
}
/** 初始序號 */
function isnNow(state, dev, prof, q) {
  const t = state.clock || 0, kind = prof.isn || 'rand';
  if (kind === 'esxi') {
    // 每秒大約 1.8 × 10⁹（照時間走），加上幾萬以內的擾動；都是偶數
    const j = (hash(`isnj|${dev.id}|${q.sport}|${q.dport}|${Math.round(t * 1e6)}`) % 32104) - 16052;
    return ((hash('isn/' + dev.id) + 2 * Math.floor((t * 1.8e9 + j) / 2)) & 0xfffffffe) >>> 0;
  }
  if (typeof kind === 'object') {
    // 每一條新連線往上加一段亂數（不管隔了多久）
    const b = bag(state, dev), k = `${dev.id}|${q.sport}|${Math.round(t * 1e6)}`;
    const skip = kind.p && (hash('isnp|' + k) % 1e6) / 1e6 < kind.p;
    b.isn = (b.isn + (skip ? 0 : kind.lo + Math.floor(((hash('isnr|' + k) % 1e6) / 1e6) * (kind.hi - kind.lo)))) >>> 0;
    return b.isn;
  }
  // Linux 的 secure_tcp_seq：四元組的雜湊（每一條連線都不一樣）加上 ktime_get_real_ns() >> 6
  return (hash(`isn|${dev.id}|${q.src}|${q.dst}|${q.sport}|${q.dport}`) + Math.floor(t * 15625000)) >>> 0;
}
/**
 * IP ID：cls 是 Z / I / RD / RI / BI / Ld；shared：TCP 與 ICMP 共用一個計數器。
 * Ld 是 Linux 沒有設 DF 的封包（ICMP 的回覆與錯誤訊息）：ip_idents_reserve —— 照（目的地、來源、協定）雜湊到一個計數器，
 * 每次加 1，再加上「距離這個計數器上次用過經過了幾個 jiffies」以內的一個亂數（hz 是核心的 CONFIG_HZ）
 */
function ipidNext(state, dev, cls, key, shared, hz = 1000) {
  const b = bag(state, dev), now = state.clock || 0;
  if (cls === 'Z') return 0;
  if (cls === 'RD') return hash(`rd|${dev.id}|${key}|${Math.round(now * 1e6)}`) & 0xffff;
  const slot = shared || key === 'tcp' ? 'g' : 'icmp';
  if (cls === 'Ld') {
    const k = 'd' + key, j = Math.floor(now * hz), x = b.per[k] || { id: hash(`ld|${dev.id}|${key}`) & 0xffff, j: j - 1000 };
    const gap = Math.max(0, j - x.j), delta = gap ? hash(`ldr|${dev.id}|${key}|${x.id}|${j}`) % gap : 0;
    x.id = (x.id + 1 + delta) & 0xffff; x.j = j;
    b.per[k] = x;
    return x.id;
  }
  if (cls === 'RI') { let d = 1001 + (hash(`ri|${dev.id}|${b[slot]}`) % 3000); if (d % 256 === 0) d++; b[slot] = (b[slot] + d) & 0xffff; return b[slot]; }
  if (cls === 'BI') { b[slot] = (b[slot] + 256) & 0xffff; return b[slot]; }
  b[slot] = (b[slot] + 1) & 0xffff;
  return b[slot];
}

/** Linux 的 raw socket 送 IP_HDRINCL、識別碼是 0 的封包：raw_send_hdrinc 讓核心填（ip_select_ident：照目的地、來源、協定的那個計數器） */
export const kernelIpid = (state, dev, dst, proto) => ipidNext(state, dev, 'Ld', `${dst}|${proto}`, false, 1000);

// ───────────── TCP 選項 ─────────────
/** nmap 寫法的選項字串 → 位元組（M 是 MSS、W 視窗縮放、S SACK permitted、T 時間戳記（兩個數字是 val / ecr 是不是 0）、N NOP、L EOL） */
export function optBytes(s, tsval, tsecr) {
  const out = [];
  for (let i = 0; i < s.length;) {
    const c = s[i++];
    const hex = () => { let h = ''; while (i < s.length && /[0-9A-F]/.test(s[i])) h += s[i++]; return parseInt(h, 16) || 0; };
    if (c === 'M') { const v = hex(); out.push(2, 4, (v >> 8) & 255, v & 255); }
    else if (c === 'W') out.push(3, 3, hex() & 255);
    else if (c === 'N') out.push(1);
    else if (c === 'S') out.push(4, 2);
    else if (c === 'L') out.push(0);
    else if (c === 'T') { const a = s[i++] === '1', b = s[i++] === '1'; out.push(8, 10, ...u32(a ? tsval || 1 : 0), ...u32(b ? tsecr || 1 : 0)); }
  }
  return out;
}
/** 位元組 → [{ k, v }]（k 是 M / W / S / T / N / L） */
export function parseOpts(b) {
  const o = [];
  for (let i = 0; i < b.length;) {
    const k = b[i];
    if (k === 0) { o.push({ k: 'L' }); i++; }
    else if (k === 1) { o.push({ k: 'N' }); i++; }
    else if (k === 2) { o.push({ k: 'M', v: (b[i + 2] << 8) | b[i + 3] }); i += 4; }
    else if (k === 3) { o.push({ k: 'W', v: b[i + 2] }); i += 3; }
    else if (k === 4) { o.push({ k: 'S' }); i += 2; }
    else if (k === 8) { o.push({ k: 'T', a: ((b[i + 2] << 24) | (b[i + 3] << 16) | (b[i + 4] << 8) | b[i + 5]) >>> 0, b: ((b[i + 6] << 24) | (b[i + 7] << 16) | (b[i + 8] << 8) | b[i + 9]) >>> 0 }); i += 10; }
    else { i += Math.max(2, b[i + 1] || 2); }
  }
  return o;
}

// nmap 的探測帶的選項（osscan2.cc 的 prbOpts）：哪一個 SEQ 探測、ECN、T2–T7 —— 固定的堆疊照這個找出是哪一個
export const PRB_OPTS = [
  [3, 3, 10, 1, 2, 4, 5, 0xb4, 8, 10, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 4, 2],
  [2, 4, 0x05, 0x78, 3, 3, 0, 4, 2, 8, 10, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 0],
  [8, 10, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 1, 1, 3, 3, 5, 1, 2, 4, 2, 0x80],
  [4, 2, 8, 10, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 3, 3, 10, 0],
  [2, 4, 2, 0x18, 4, 2, 8, 10, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 3, 3, 10, 0],
  [2, 4, 1, 0x09, 4, 2, 8, 10, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0],
  [3, 3, 10, 1, 2, 4, 5, 0xb4, 4, 2, 1, 1],
  [3, 3, 10, 1, 2, 4, 1, 9, 8, 10, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 4, 2],
  [3, 3, 10, 1, 2, 4, 1, 9, 8, 10, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 4, 2],
  [3, 3, 10, 1, 2, 4, 1, 9, 8, 10, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 4, 2],
  [3, 3, 10, 1, 2, 4, 1, 9, 8, 10, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 4, 2],
  [3, 3, 10, 1, 2, 4, 1, 9, 8, 10, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 4, 2],
  [3, 3, 15, 1, 2, 4, 1, 9, 8, 10, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 4, 2],
];
export const PRB_WIN = [1, 63, 4, 4, 16, 512, 3, 128, 256, 1024, 31337, 32768, 65535];
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ───────────── TCP ─────────────
/** 照「S=Z / A / A+ / O」「A=Z / S / S+ / O」「F=EUAPRSF」組出回應的序號、確認號與旗標 */
function tcpFrom(t, q, isn) {
  const seq = t.S === 'Z' ? 0 : t.S === 'A' ? q.ack : t.S === 'A+' ? (q.ack + 1) >>> 0 : isn;
  const ack = t.A === 'Z' ? 0 : t.A === 'S' ? q.seq : t.A === 'S+' ? (q.seq + 1) >>> 0 : (q.seq + 0x10000 * 3) >>> 0;
  let fl = 0;
  for (const ch of t.F || '') fl |= { E: TH.ECE, U: TH.URG, A: TH.ACK, P: TH.PSH, R: TH.RST, S: TH.SYN, F: TH.FIN }[ch] || 0;
  return { seq, ack, flags: fl };
}
/**
 * 一個 TCP 探測送到這台設備（核心那一層：iptables、防火牆政策都已經放行）。q = { src, dst, sport, dport, seq, ack, flags, win, opts（位元組）, open（有程式在聽）, mtu }。
 * 回傳 null（不回）或 { df, id, tcp: { seq, ack, flags, win, urp, x2, opts } }
 */
export function osTcp(state, dev, q, stack = stackOf(dev, q.dst)) {
  const f = q.flags, syn = f & TH.SYN, ackf = f & TH.ACK, rst = f & TH.RST, fin = f & TH.FIN;
  if (rst) return null; // 收到 RST 一律不回
  if (LINUX[stack]) return linuxTcp(state, dev, q, stack);
  const P = fixedOf(stack), meta = FIXED[stack];
  const shared = (P.SEQ || {}).SS === 'S';
  // 哪一個測試：開著的埠 —— SYN（SEQ / T1）、SYN+ECE+CWR（ECN）、SYN+FIN…（T3）、沒有旗標（T2）、ACK（T4）；關著的 —— SYN（T5）、ACK（T6）、其他（T7）
  let key;
  if (q.open) key = syn && fin ? 'T3' : syn && (f & (TH.ECE | TH.CWR)) === (TH.ECE | TH.CWR) ? 'ECN' : syn ? 'T1' : ackf ? 'T4' : 'T2';
  else key = syn && !fin ? 'T5' : ackf && !syn ? 'T6' : 'T7';
  const t = P[key];
  if (!t || t.R === 'N') return null;
  const tsval = tsNow(state, dev, meta, q.dst, q.src);
  const po = parseOpts(q.opts || []), pts = po.find((x) => x.k === 'T');
  const k = PRB_OPTS.findIndex((x) => same(x, q.opts || []));
  const synack = key === 'T1' || key === 'ECN' || (key === 'T3' && (t.F || '').includes('S'));
  const isn = synack ? isnNow(state, dev, meta, q) : 0;
  const r = tcpFrom(t, q, isn);
  let win = meta.echoWin && !q.open ? q.win : t.W != null ? parseInt(t.W, 16) : 0, ostr = t.O || '';
  if (key === 'T1') { const i = k >= 0 && k < 6 ? k : 0; ostr = P.OPS[`O${i + 1}`]; win = parseInt(P.WIN[`W${i + 1}`], 16); }
  if (key === 'ECN') r.flags |= t.CC === 'Y' ? TH.ECE : t.CC === 'S' ? TH.ECE | TH.CWR : t.CC === 'O' ? TH.CWR : 0;
  const opts = optBytes(ostr, tsval, pts ? pts.a : 0);
  const cls = synack ? (P.SEQ || {}).TI || 'RD' : q.open ? (P.SEQ || {}).TI || 'RD' : (P.SEQ || {}).CI || 'RD';
  return { df: t.DF === 'Y', id: ipidNext(state, dev, cls, 'tcp', shared), tcp: { ...r, win, urp: 0, x2: 0, opts } };
}
/** iptables 的 REJECT --reject-with tcp-reset（nf_send_reset）：探測本身是 RST 的不回；有 ACK 的回只有 RST（序號是它的確認號），其他的回 RST, ACK */
export function rejectReset(t) {
  if (t.flags & TH.RST) return null;
  if (t.flags & TH.ACK) return { seq: t.ack >>> 0, ack: 0, flags: TH.RST, win: 0, urp: 0, x2: 0, opts: [] };
  return { seq: 0, ack: (t.seq + (t.flags & TH.SYN ? 1 : 0) + (t.flags & TH.FIN ? 1 : 0)) >>> 0, flags: TH.RST | TH.ACK, win: 0, urp: 0, x2: 0, opts: [] };
}
/** Linux：tcp_v4_rcv → LISTEN 的 tcp_rcv_state_process / 沒有 socket 的 tcp_v4_send_reset */
function linuxTcp(state, dev, q, stack) {
  const L = LINUX[stack], f = q.flags;
  const ackf = f & TH.ACK, syn = f & TH.SYN, fin = f & TH.FIN;
  const rstReply = () => (ackf ? { seq: q.ack, ack: 0, flags: TH.RST }
    : { seq: 0, ack: (q.seq + (syn ? 1 : 0) + (fin ? 1 : 0)) >>> 0, flags: TH.RST | TH.ACK });
  // 送 RST 的是 ip_send_unicast_reply：設 DF、IP ID 0（沒有連線的 DF 封包）
  if (!q.open) return { df: true, id: 0, tcp: { ...rstReply(), win: 0, urp: 0, x2: 0, opts: [] } };
  if (ackf) return { df: true, id: 0, tcp: { ...rstReply(), win: 0, urp: 0, x2: 0, opts: [] } }; // LISTEN 收到 ACK：回 RST
  if (!syn || fin) return null; // 沒有 SYN（T2）、SYN 帶 FIN（T3）：丟掉
  // SYN-ACK：MSS 是自己的（介面 MTU − 40），對方有什麼才回什麼：SACK 與時間戳記擠在一起（S T 或 N N T、N N S），視窗縮放在最後（N W）
  const po = parseOpts(q.opts || []), has = (k) => po.some((x) => x.k === k), pts = po.find((x) => x.k === 'T');
  // ipv4_default_advmss：MTU − 40，但不超過 IPV4_MAX_PMTU（65535）− 40 —— lo 的 MTU 65536，MSS 是 65495（FFD7）
  const mss = Math.min(65495, Math.max(88, (q.mtu || 1500) - 40)), tsOn = has('T'), eff = tsOn ? mss - 12 : mss;
  const opts = [2, 4, (mss >> 8) & 255, mss & 255];
  const tsval = tsOn ? tsNow(state, dev, L, q.dst, q.src) : 0;
  if (tsOn) opts.push(...(has('S') ? [4, 2] : [1, 1]), 8, 10, ...u32(tsval), ...u32(pts.a));
  else if (has('S')) opts.push(1, 1, 4, 2);
  if (has('W')) opts.push(1, 3, 3, L.ws);
  const win = L.win === 'fill' ? Math.floor(65535 / eff) * eff : Math.min(65535, L.win * eff);
  // tcp_ecn = 2：對方要求（ECE + CWR）才回 ECE
  const ecn = (f & (TH.ECE | TH.CWR)) === (TH.ECE | TH.CWR);
  return { df: true, id: 0, tcp: { seq: isnNow(state, dev, L, q), ack: (q.seq + 1) >>> 0, flags: TH.SYN | TH.ACK | (ecn ? TH.ECE : 0), win, urp: 0, x2: 0, opts } };
}

// ───────────── ICMP ─────────────
/** ICMP Echo（q = { src, dst, code, df }）→ { df, id, code }：DFI（Y 都設、S 照對方、N 都不設）、CD（Z 0、S 照對方、其他是那個數字） */
export function osEcho(state, dev, q, stack = stackOf(dev, q.dst)) {
  if (LINUX[stack]) return { df: false, id: ipidNext(state, dev, 'Ld', q.src, false, LINUX[stack].hz), code: q.code, tos: q.tos || 0 }; // icmp_reply：照抄 code 與 TOS，不設 DF
  const P = fixedOf(stack), ie = P.IE || {}, seq = P.SEQ || {};
  if (ie.R === 'N') return null;
  const df = ie.DFI === 'Y' ? true : ie.DFI === 'S' ? !!q.df : ie.DFI === 'O' ? !q.df : false;
  const code = ie.CD === 'S' || ie.CD == null ? q.code : ie.CD === 'Z' ? 0 : parseInt(ie.CD, 16);
  return { df, id: ipidNext(state, dev, seq.II || 'RD', 'icmp', seq.SS === 'S' && seq.TI === seq.II), code };
}
/**
 * 送到關著的 UDP 埠：回 ICMP Port Unreachable 的樣子（要不要回是模擬決定的：有沒有被擋、速率限制）。
 * 回傳 { df, id, ipl（整個錯誤訊息的 IP 長度）, un, ripl, rid, ripck, ruck, rud }：G 是照原樣引用
 */
export function osUnreach(state, dev, q, stack = stackOf(dev, q.dst)) {
  if (LINUX[stack]) return { df: false, id: ipidNext(state, dev, 'Ld', q.src, false, LINUX[stack].hz), ipl: Math.min(576, 28 + (q.len || 328)), un: 0, ripl: 'G', rid: 'G', ripck: 'G', ruck: 'G', rud: 'G' };
  const P = fixedOf(stack), u = P.U1 || {}, seq = P.SEQ || {};
  const ipl = u.IPL ? parseInt(u.IPL, 16) : 56;
  return { df: u.DF === 'Y', id: ipidNext(state, dev, seq.II || 'RD', 'icmp', seq.SS === 'S' && seq.TI === seq.II), ipl: Math.min(ipl, 28 + (q.len || 328)), un: parseInt(u.UN || '0', 16), ripl: u.RIPL || 'G', rid: u.RID || 'G', ripck: u.RIPCK || 'G', ruck: u.RUCK || 'G', rud: u.RUD || 'G' };
}
