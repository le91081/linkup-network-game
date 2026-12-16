// 主機（電腦、伺服器）上的 TCP 連線，給 ss 看（ui/term-ss.js 與 engine/hostsock.js）：
//   還保持著的連線（ssh / sftp / ftp 的控制連線、curl / wget 等回應的那一下）—— 兩端各記一筆 ESTAB；
//   做完的連線：先送 FIN 的那一端進 TIME-WAIT，留 60 秒（include/net/tcp.h 的 TCP_TIMEWAIT_LEN）才消失；
//   被動關閉的那一端（CLOSE-WAIT → LAST-ACK → CLOSED）收到最後一個 ACK 就沒了。
// 引擎內部的檢查（QUIET、quiet 的 transact）不算：那些封包也不會出現在擷取裡。
// state.dyn.socks[設備] = [{ cid, st: 'ESTAB' | 'TIME-WAIT', v6, l: { ip, port }, r: { ip, port }, comm, t0, t, pid, auth, apid }]
//   pid：這條連線的程式（engine/procs.js 的 allocPid 發的）—— 用戶端是 ssh / ftp / telnet；伺服器那端的 sshd 是 pid（[priv]，root）與 pid + 1（[net]，帳號 sshd），
//   vsftpd 是 pid（root）與 pid + 1（nobody）。auth：登入成功的時間；apid：登入之後 sshd 換成那個帳號的子程式（sshd: user@notty），sftp-server 是 apid + 1
// （state.dyn 會被 JSON 複製：IPv6 位址存成十進位的字串，hostConns 再換回 BigInt）
import { QUIET } from './sim/core.js';
import { jrAdd } from './jrlog.js';
import { allocPid, bootOf } from './procs.js';

export const TW_LEN = 60;
const MAX = 400;
// 引擎內部的檢查（QUIET）不留紀錄
// tty1 上登入的帳號（終端機的那個）：它的 user@1000.service 開機登入之後就在跑
const consoleUser = (d) => (d && (d.git || d.ansible || d.tf) ? 'netops' : d && d.docker ? 'admin' : 'user');
const isHost = (d) => !QUIET && !!d && (d.kind === 'host' || d.kind === 'server');
const tab = (state, id) => ((state.dyn.socks ||= {})[id] ||= []);
const store = (e) => ({ ...e, l: { ...e.l, ip: String(e.l.ip) }, r: { ...e.r, ip: String(e.r.ip) } });
const load = (e) => ({ ...e, l: { ...e.l, ip: e.v6 ? BigInt(e.l.ip) : +e.l.ip }, r: { ...e.r, ip: e.v6 ? BigInt(e.r.ip) : +e.r.ip } });

/**
 * 伺服器這一端完成了三向交握：Ubuntu 24.04 的 ssh.socket 由 systemd 先聽著，第一條連到 22 埠的連線進來才把 sshd 叫起來（之後 sshd 一直在跑）
 */
export function sockAccepted(state, devId, port) {
  if (!state.dyn || !isHost(state.devices[devId]) || +port !== 22) return;
  const m = (state.dyn.sshd ||= {}), b = bootOf(state, devId), cur = m[devId];
  // 重新開機之後 sshd 又沒在跑了：ssh.socket 要等下一條連線
  if (!cur || cur === true || cur.b !== b) { m[devId] = { t: state.clock || 0, b, pid: allocPid(state, devId) }; jrAdd(state, devId, { k: 'sshd-start', pid: m[devId].pid }); }
}
/** 連線建立好了（keep）：這一端記一筆 ESTAB。comm 是用戶端的程式（curl、ssh…），伺服器那端由 ss 照埠號找 daemon */
export function sockEstab(state, devId, e) {
  if (!state.dyn || !isHost(state.devices[devId])) return;
  const list = prune(tab(state, devId), state.clock || 0);
  if (list.length >= MAX) list.shift();
  // 這條連線的程式：sshd 與 vsftpd 每條連線 fork 兩個（特權的那個與沒有權限的那個），用戶端一個
  const port = e.server ? +e.l.port : +e.r.port, n = e.server ? (port === 22 || port === 21 ? 2 : 0) : [21, 22, 23].includes(port) ? 1 : 0;
  list.push({ ...store(e), st: 'ESTAB', t0: state.clock || 0, ...(n ? { pid: allocPid(state, devId, n) } : {}) });
}
/**
 * SSH 登入成功（scp / sftp 驗證過了）：伺服器那端的 sshd 換一個那個帳號的子程式（sshd: user@notty），再叫起 sftp-server。
 * 記在那條連線伺服器那一端的紀錄上（auth、apid）
 */
export function sockAuthed(state, cid, devId, how = {}) {
  if (QUIET || !cid || !state.dyn || !state.dyn.socks) return;
  const e = (state.dyn.socks[devId] || []).find((x) => x.cid === cid && x.server && x.st === 'ESTAB');
  if (!e || e.auth != null) return;
  e.auth = state.clock || 0;
  // 別的帳號的第一個 session：pam_systemd 請 systemd 起一個它自己的 user@UID.service（systemd-user-runtime-dir、systemd --user、(sd-pam)），
  // 起好了 sshd 才 fork 那個帳號的子程式。最後一個 session 結束 10 秒之後才停（logind 的 UserStopDelaySec），這之間再登入就沿用
  let upid;
  if (e.l && +e.l.port === 22 && e.login && e.login !== consoleUser(state.devices[devId])) {
    const b = bootOf(state, devId), um = ((state.dyn.umgr ||= {})[devId] ||= {}), m = um[e.login], now = state.clock || 0;
    if (m && m.b === b && (m.n > 0 || now < m.until)) { m.n = (m.n || 0) + 1; delete m.until; }
    else { upid = allocPid(state, devId, 3) + 1; um[e.login] = { pid: upid, b, n: 1, t: now }; }
  }
  e.apid = allocPid(state, devId, 2);
  // logind 的 session 編號：開機之後照順序發（1 是 tty1 的登入）
  const m = (state.dyn.lsess ||= {});
  e.sess = m[devId] = Math.max(1, m[devId] || 1) + 1;
  // sshd 寫進 journal 的：Accepted password / publickey、PAM 的 session、logind 的 New session（engine/journal.js）
  if (e.l && +e.l.port === 22) jrAdd(state, devId, { k: 'ssh-ok', pid: e.pid, apid: e.apid, sess: e.sess, user: e.login, ip: String(e.r.ip), v6: !!e.v6, port: e.r.port, method: how.method || 'password', ktype: how.ktype, fp: how.fp, ...(upid ? { upid } : {}) });
}
/** SSH 還沒登入的這一端發生的事（密碼錯了）：記在那條連線伺服器那一端（失敗的次數，連線結束時 PAM 再報一次） */
export function sockAuthFail(state, cid, devId) {
  if (QUIET || !cid || !state.dyn || !state.dyn.socks) return;
  const e = (state.dyn.socks[devId] || []).find((x) => x.cid === cid && x.server && x.st === 'ESTAB');
  if (!e || e.auth != null || !e.l || +e.l.port !== 22) return;
  e.fails = (e.fails || 0) + 1;
  jrAdd(state, devId, { k: 'ssh-bad', pid: e.pid, user: e.login, ip: String(e.r.ip), v6: !!e.v6, port: e.r.port, n: e.fails, t0: e.t0 });
}
/**
 * 在一條連線伺服器那一端的紀錄上記一點東西。nmap -sV 連 sshd 用的：kex = { closed: true }（用戶端還沒送自己的版本字串就關了）
 * 或 { bad: 第一行 }（送來的不是 SSH- 開頭），連線結束時 sshd 寫進 journal 的是 kex_exchange_identification 的錯誤
 */
export function sockMark(state, cid, fields) {
  if (QUIET || !cid || !state.dyn || !state.dyn.socks) return;
  for (const list of Object.values(state.dyn.socks)) for (const e of list) if (e.cid === cid && e.server && e.st === 'ESTAB') Object.assign(e, fields);
}
/**
 * sshd 自己先斷線（版本字串不對、演算法協商失敗）：log 是 sshd 結束的那一刻寫的，不是對方之後才關掉的時候。
 * 先記 journal，連線之後關掉的時候（sockFin）就不再記一次
 */
export function sockSshDie(state, cid, kex) {
  if (QUIET || !cid || !state.dyn || !state.dyn.socks) return;
  for (const [id, list] of Object.entries(state.dyn.socks)) {
    for (const e of list) {
      if (e.cid !== cid || !e.server || e.st !== 'ESTAB' || !e.l || +e.l.port !== 22 || !e.pid || e.logged) continue;
      e.kex = kex; e.logged = true;
      jrAdd(state, id, { k: 'ssh-drop', pid: e.pid, apid: e.apid, sess: e.sess, user: e.login, ip: String(e.r.ip), v6: !!e.v6, port: e.r.port, fails: 0, lost: false, byServer: true, kex });
    }
  }
}
/** 直接記一筆 TIME-WAIT（測試用的連線在 transact 裡就關掉了：用戶端先送 FIN） */
export function sockTimeWait(state, devId, e) {
  if (!state.dyn || !isHost(state.devices[devId])) return;
  const list = prune(tab(state, devId), state.clock || 0);
  if (list.length >= MAX) list.shift();
  list.push({ ...store(e), st: 'TIME-WAIT', t0: state.clock || 0, t: state.clock || 0 });
}
/** 保持的連線關掉了：先送 FIN 的那一端（active）進 TIME-WAIT，另一端直接消失。active 是 null：連線斷掉（沒有 FIN），兩端都拿掉 */
export function sockFin(state, cid, active) {
  if (QUIET || !cid || !state.dyn || !state.dyn.socks) return;
  for (const [id, list] of Object.entries(state.dyn.socks)) {
    for (let k = list.length - 1; k >= 0; k--) {
      const e = list[k];
      if (e.cid !== cid || e.st !== 'ESTAB') continue;
      // 伺服器那端的 sshd：登入過的是 Disconnected from user，還沒登入的是 Connection closed … [preauth]
      if (e.server && e.l && +e.l.port === 22 && e.pid && !e.logged) {
        const base = { pid: e.pid, apid: e.apid, sess: e.sess, user: e.login, ip: String(e.r.ip), v6: !!e.v6, port: e.r.port };
        jrAdd(state, id, e.auth != null ? { k: 'ssh-end', ...base, lost: active == null } : { k: 'ssh-drop', ...base, fails: e.fails || 0, lost: active == null, byServer: active === id, ...(e.kex ? { kex: e.kex } : {}) });
        // 那個帳號的 user@UID.service：最後一個 session 結束 10 秒之後停（連線斷了沒有 FIN：sshd 要等 TCP keepalive 兩個多小時才發現）
        const m = e.auth != null && (((state.dyn.umgr || {})[id]) || {})[e.login];
        if (m && m.n > 0 && (m.n -= 1) <= 0) m.until = (state.clock || 0) + (active == null ? 7875 : 0) + 10;
      }
      if (id === active) list[k] = { ...e, st: 'TIME-WAIT', t: state.clock || 0 };
      else list.splice(k, 1);
    }
  }
}
/** 過了 60 秒的 TIME-WAIT 清掉（寫進來的時候也清：state.dyn 每一輪計算都整份複製，不留沒用的） */
function prune(list, now) {
  for (let k = list.length - 1; k >= 0; k--) if (list[k].st === 'TIME-WAIT' && now - list[k].t >= TW_LEN) list.splice(k, 1);
  return list;
}
/** 這台現在的連線：過了 60 秒的 TIME-WAIT 先清掉。回傳的 TIME-WAIT 帶著還剩幾毫秒（ss -o 的 timer:(timewait,…)） */
export function hostConns(state, devId) {
  const list = ((state.dyn && state.dyn.socks) || {})[devId];
  if (!list) return [];
  const now = state.clock || 0;
  prune(list, now);
  // 剩下的時間：核心用 jiffies 算（HZ=250），從排定到 ss 去問至少過了一個 jiffy（4 ms），所以剛進 TIME-WAIT 的是 59sec，不會是 1min
  return list.map((e) => (e.st === 'TIME-WAIT' ? { ...load(e), left: Math.max(1, Math.min(TW_LEN * 1000 - 4, Math.round((e.t + TW_LEN - now) * 1000))) } : load(e)));
}
