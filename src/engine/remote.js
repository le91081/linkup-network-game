// 遠端登入：從一台設備用 SSH / Telnet 進另一台設備的命令列。
//
// 這是一條長時間保持的 TCP 連線。路上每一台有狀態的設備都要一直記得它；
// 閒置太久，設備那一端會主動登出 (exec-timeout / admintimeout)，路上的防火牆也可能先把連線忘了。
import { transact, flowSend, closeFlow } from './sim.js';
import { logEvent, iosClock, idleLimit, vtyRows, localUsers } from './ops.js';
import { isIos } from './ios.js';
import { isNexus } from './mtu.js';
import { aaaLogin, aaaExecPriv } from './aaa.js';
import { parsePub, sameKey, authKeysAdd, hostKey, fpSha256, keyLabel } from './sshkeys.js';
import { isScp, iosSshVer } from './files.js';

/** aaa new-model：vty 的登入交給方法清單（見 aaa.js） */
const aaaOn = (d) => isIos(d) && !!(d.aaa && d.aaa.on);
import { fmtIp } from './ip.js';
import { fmtIp6 } from './ip6.js';
import { sockAuthed, sockAuthFail } from './socks.js';
import { transact6 } from './sim6.js';

const PORT = { ssh: 22, telnet: 23 };
const MAX_TRIES = 3;

export { hostKey } from './sshkeys.js';
/**
 * vty 的登入方式：local（login local，用 username 建的帳號）、line（login，只問 line 底下設定的密碼）、
 * none（no login，不驗證）。原廠預設是 line，而且沒有設密碼，所以 Telnet 進不去
 */
export const vtyMode = (d) => (isIos(d) ? (d.mgmt && d.mgmt.vtyLogin) || 'line' : 'local');

/**
 * 產生 SSH 用的 RSA 金鑰（crypto key generate rsa）。IOS 要先有自己的主機名稱與網域名稱，因為金鑰的名稱就是 主機名稱.網域名稱。
 * 成功回傳 null，失敗回傳 IOS 的錯誤訊息
 */
export function genKey(state, d, bits) {
  const m = d.mgmt, host = d.name.replace(/[^\w-]+/g, '-');
  if (/^(Router|Switch)$/i.test(host)) return `% Please define a hostname other than ${host}.`;
  if (!m.domain) return '% Please define a domain-name first.';
  const had = m.sshKey;
  // 每次產生的金鑰都不一樣：指紋跟著換，連過的用戶端會發現「主機金鑰變了」
  m.sshKey = { bits, gen: ((had && had.gen) || 0) * 31 + ((state.dyn.keySeq = (state.dyn.keySeq || 0) + 1) * 7919) % 100000 + 1 };
  if (bits >= 768) logEvent(state, d, 5, 'SSH-5-ENABLED', `SSH ${iosSshVer(d)} has been enabled`);
  return null;
}

/** 登入失敗太多次之後的封鎖規則。IOS 要自己設 login block-for；FortiGate 預設三次失敗鎖 60 秒 */
function blockRule(d) {
  if (isIos(d)) { const b = d.mgmt.block; return b && +b.sec > 0 ? { sec: +b.sec, tries: +b.tries || 3, within: +b.within || 60 } : null; }
  return { sec: 60, tries: 3, within: 60 };
}
const loginState = (state, d) => ((state.dyn.login ||= {})[d.id] ||= { fails: [] });
/** 設備目前是不是在拒絕登入的安靜期。回傳剩下的秒數，不是就回傳 0 */
export function quietLeft(state, d) {
  const L = (state.dyn.login || {})[d.id];
  return L && L.quiet != null && L.quiet > state.clock ? Math.ceil(L.quiet - state.clock) : 0;
}

// SSH 送出去的內容全部加密，線路上只看得到「一個加密的封包」；Telnet 是明文
/** 登入成功：設備記下這條 vty 連線 */
function grant(state, d, conn) {
  const m = d.mgmt, now = state.clock, at = isIos(d) ? iosClock(state, d) : '';
  conn.authed = true;
  ((state.dyn.vty ||= {})[d.id] ||= []).push({ cid: conn.cid, user: conn.user || '(line)', ip: conn.seen, proto: conn.proto, t0: now, last: now, ...(conn.back ? { tcp: { ...conn.back } } : {}) });
  if (m.loginLog && m.loginLog.ok) logEvent(state, d, 5, 'SEC_LOGIN-5-LOGIN_SUCCESS', `Login Success [user: ${conn.user}] [Source: ${conn.seen}] [localport: ${conn.dport}] at ${at}`);
  logEvent(state, d, 6, '', '', `logid="0100032001" type="event" subtype="system" level="information" vd="root" logdesc="Admin login successful" user="${conn.user}" ui="${ui(conn)}" method="${conn.proto}" srcip=${conn.seen} action="login" status="success" reason="none" msg="Administrator ${conn.user} logged in successfully from ${ui(conn)}"`);
}
/**
 * SSH 伺服器肯用的驗證方法（用戶端被拒絕的時候印在括號裡的那一串）。
 * IOS 可以一種一種關掉：no ip ssh server authenticate user publickey | keyboard | password
 */
export function sshMethods(d) {
  const m = d.mgmt;
  if (!m || !isIos(d) || isNexus(d)) return ['publickey', 'password'];
  return [...(m.sshNoPub ? [] : ['publickey']), ...(m.sshNoKbd ? [] : ['keyboard-interactive']), ...(m.sshNoPass ? [] : ['password'])];
}
/** 這個帳號在對方那一端裝了哪些公鑰：[{ blob } 或 { hash }] */
function keysOf(d, conn) {
  if (conn.files) { const u = isScp(d) && (d.ftpUsers || []).find((x) => x.user === conn.user); return u ? (u.keys || []).map(parsePub).filter(Boolean) : []; }
  const m = d.mgmt;
  if (!m) return [];
  if (d.kind === 'firewall') return conn.user === (m.user || 'admin') ? Object.values(m.sshPub || {}).map(parsePub).filter(Boolean) : [];
  if (!isIos(d) || m.sshNoPub) return [];
  // IOS：line vty 只設 login（線路密碼）的話，SSH 沒有帳號可以對，金鑰也一樣用不了
  if (!aaaOn(d) && vtyMode(d) !== 'local') return [];
  return (m.pubkeys || {})[conn.user] || [];
}
const flowOf = (c, data) => ({ cid: c.cid, to: c.to, src: c.src, sport: c.sport, dst: c.ip, dport: c.dport, data: c.proto === 'ssh' ? { kind: 'enc' } : data, echo: { kind: 'out' } });
const ui = (c) => `${c.proto}(${c.seen})`;
// 這條連線的兩端：結束的時候 FIN 是真的封包（closeFlow）
const ends = (c) => ({ from: c.from, to: c.to, src: c.src, sport: c.sport, dst: c.ip, dport: c.dport });

/**
 * 開始連線：完成 TCP 三向交握。回傳 { ok, reason, res（給動畫用的追蹤結果）, conn }。
 * 連得上不代表可以登入：接下來還要用 remoteLogin 驗證帳號密碼。
 * opt.files：scp / sftp（engine/hostxfer.js）—— Linux 的主機沒有命令列可以登入，但是開著 SSH 的可以傳檔案（conn.files）
 */
export function remoteOpen(state, fromId, proto, ip, user, extra, opt) {
  const dport = PORT[proto];
  const cid = 'c' + (state.dyn.cseq = (state.dyn.cseq || 0) + 1);
  // extra：{ sport, retx, retxBack } —— connect 卡住之後重送的 SYN（engine/connjob.js）
  // ip 是 BigInt：IPv6 的連線（ssh admin@2001:db8::1）。IPv6 沒有 NAT，對方看到的來源就是自己選的來源位址
  const v6 = typeof ip === 'bigint';
  // login：要登入的帳號（ss -p 看到伺服器上的 sshd 子程式是那個帳號的）
  const res = v6 ? transact6(state, fromId, ip, { proto: 'tcp', dport, keep: cid, login: user || '', ...(extra || {}) }) : transact(state, fromId, { proto: 'tcp', dst: ip, dport, keep: cid, login: user || '', ...(extra || {}) });
  if (!res.ok) return { ok: false, res, reason: res.reason };
  const d = state.devices[res.responder];
  const conn = { cid, from: fromId, to: d.id, proto, ip, user: user || '', src: res.srcIp, sport: res.sport, dport, seen: v6 ? fmtIp6(res.srcIp) : fmtIp(res.seenSrc ?? res.srcIp), tries: 0, authed: false,
    ...(res.back && !v6 ? { back: res.back } : {}), // 設備看到的這條 IPv4 連線（本機的位址與埠、對方的；中間有 NAT 的話是轉換後的），SNMP 的 tcpConnTable 用
    ...(res.clamp ? { clamp: res.clamp } : {}), ...(v6 ? { v6: true, mss6: res.mss6 } : {}) };
  if (opt && opt.files && !d.mgmt && (d.kind === 'host' || d.kind === 'server')) { conn.files = true; return { ok: true, res, conn, kind: 'files', key: hostKey(d), auth: 'local' }; }
  const kind = isIos(d) ? 'ios' : d.kind === 'firewall' ? 'forti' : null;
  if (!d.mgmt || !kind) { closeFlow(state, cid, ends(conn)); return { ok: false, res, reason: `${d.name} 接受了連線，但這個模擬沒有它的命令列可以登入`, refused: true }; }
  const q = quietLeft(state, d);
  if (q) { closeFlow(state, cid, ends(conn)); return { ok: false, res, reason: `${d.name} 因為登入失敗太多次，正在拒絕所有登入（還要 ${q} 秒）`, refused: true }; }
  const auth = aaaOn(d) ? 'aaa' : vtyMode(d);
  if (proto === 'telnet' && auth === 'line' && !d.mgmt.vtyPass) {
    closeFlow(state, cid, ends(conn));
    return { ok: false, res, noPass: true, reason: `${d.name} 的 line vty 是 login（用線路密碼登入），但還沒有設定密碼。原廠預設就是這樣：一定要先設定，才能遠端登入` };
  }
  if (auth === 'none') { conn.priv = kind === 'ios' ? d.mgmt.vtyPriv ?? 1 : 15; grant(state, d, conn); return { ok: true, res, conn, kind, key: hostKey(d), auth, open: true }; }
  return { ok: true, res, conn, kind, key: hostKey(d), auth };
}

/**
 * 公開金鑰驗證的第一步：用戶端把一把公鑰拿出來問「這一把你收不收」（還沒有用私鑰簽章）。
 * 回傳 { ok: true }（對方有這一把）或 { ok: false, closed, many, reason }：
 * IOS 把每一把被拒絕的金鑰都算一次驗證失敗（ip ssh authentication-retries，預設 3），用完就切斷 —— 手上金鑰一多，還沒輪到密碼就被踢掉；
 * FortiGate 會記一筆「invalid ssh key」的登入失敗（之後用密碼登入成功也一樣留著）
 */
export function remoteKeyOffer(state, conn, pub) {
  const d = state.devices[conn.to];
  const sent = flowSend(state, conn.from, flowOf(conn, null));
  if (!sent.ok) { closeFlow(state, conn.cid, ends(conn)); return { ok: false, closed: true, reason: sent.reason }; }
  if (keysOf(d, conn).some((e) => sameKey(e, pub))) return { ok: true };
  if (conn.files || !d.mgmt) return { ok: false, closed: false };
  if (d.kind === 'firewall') {
    logEvent(state, d, 1, '', '', `logid="0100032002" type="event" subtype="system" level="alert" vd="root" logdesc="Admin login failed" user="${conn.user}" ui="${ui(conn)}" method="${conn.proto}" srcip=${conn.seen} action="login" status="failed" reason="ssh_key_invalid" msg="Administrator ${conn.user} login failed from ${ui(conn)} because of invalid ssh key"`);
    return { ok: false, closed: false };
  }
  conn.tries++;
  const max = +d.mgmt.sshRetries || MAX_TRIES;
  if (conn.tries >= max) {
    closeFlow(state, conn.cid, ends(conn));
    return { ok: false, closed: true, many: true, reason: `${d.name} 把每一把被拒絕的金鑰都算一次驗證失敗：${max} 次（ip ssh authentication-retries）用完就切斷，還沒輪到密碼。用 -o IdentitiesOnly=yes -i <金鑰> 只拿對的那一把，或 -o PubkeyAuthentication=no 直接用密碼` };
  }
  return { ok: false, closed: false };
}

/** 第二步：用私鑰簽章，證明這把公鑰是自己的 → 登入（不用密碼）。回傳 { ok, priv } 或 { ok: false, closed, reason } */
export function remoteKeyLogin(state, conn, pub) {
  const d = state.devices[conn.to];
  const sent = flowSend(state, conn.from, flowOf(conn, null));
  if (!sent.ok) { closeFlow(state, conn.cid, ends(conn)); return { ok: false, closed: true, reason: sent.reason }; }
  if (!keysOf(d, conn).some((e) => sameKey(e, pub))) return { ok: false, closed: false };
  conn.key = true;
  if (conn.files) { conn.authed = true; conn.priv = 15; sockAuthed(state, conn.cid, d.id, { method: 'publickey', ktype: keyLabel(pub.type), fp: pub.blob ? fpSha256(pub.blob) : null }); return { ok: true, priv: 15 }; }
  // 權限等級：IOS 看本機帳號的 privilege（aaa new-model 的話由 aaa authorization exec 決定），沒有這個本機帳號就是 line vty 的等級
  const who = localUsers(d.mgmt).find((u) => u.user === conn.user);
  conn.priv = !isIos(d) ? 15 : aaaOn(d) ? aaaExecPriv(state, d, conn.user) : who ? who.priv : d.mgmt.vtyPriv ?? 1;
  grant(state, d, conn);
  return { ok: true, priv: conn.priv };
}

/** 驗證帳號密碼。回傳 { ok, closed, reason }：closed 代表連線已經被切斷，不能再試 */
export function remoteLogin(state, conn, pass) {
  const d = state.devices[conn.to];
  const sent = flowSend(state, conn.from, flowOf(conn, conn.proto === 'telnet' ? { kind: 'login', user: conn.user, pass } : null));
  if (!sent.ok) { closeFlow(state, conn.cid, ends(conn)); return { ok: false, closed: true, reason: sent.reason }; }
  if (conn.files) {
    // 放檔案的伺服器：帳號和 FTP 共用（伺服器的「檔案」分頁）。OpenSSH 的用戶端密碼最多問三次
    if (isScp(d) && (d.ftpUsers || []).some((u) => u.user === conn.user && u.pass === pass)) { conn.authed = true; conn.priv = 15; sockAuthed(state, conn.cid, d.id); return { ok: true, priv: 15 }; }
    sockAuthFail(state, conn.cid, d.id);
    if (++conn.tries < MAX_TRIES) return { ok: false, closed: false, hint: '' };
    closeFlow(state, conn.cid, ends(conn));
    return { ok: false, closed: true, reason: isScp(d) ? `密碼錯了 ${MAX_TRIES} 次，連線被切斷（帳號和密碼在 ${d.name} 的「檔案」分頁）` : `${d.name} 開著 SSH，但不是放檔案的伺服器（伺服器角色沒有開 SCP / SFTP），沒有可以登入的帳號` };
  }
  const m = d.mgmt, now = state.clock;
  const viaAaa = aaaOn(d);
  const mode = viaAaa ? 'aaa' : vtyMode(d);
  // SSH 一定要有帳號：line vty 只設 login（線路密碼）的話，SSH 登入不了
  const sshNeedsLocal = !viaAaa && conn.proto === 'ssh' && mode !== 'local';
  const aaa = viaAaa ? aaaLogin(state, d, conn.user, pass) : null;
  const who = viaAaa || mode === 'line' ? null : localUsers(m).find((u) => u.user === conn.user && u.pass === pass);
  // IOS 把密碼驗證（password 和 keyboard-interactive）都關掉之後，只剩金鑰可以登入
  const noPass = conn.proto === 'ssh' && !sshMethods(d).some((x) => x !== 'publickey');
  const good = !noPass && (viaAaa ? aaa.ok : !sshNeedsLocal && (mode === 'line' ? pass === (m.vtyPass || '') && !!m.vtyPass : !!who));
  const at = isIos(d) ? iosClock(state, d) : '';
  // 權限等級：aaa 由授權決定；本機帳號看帳號的 privilege；用線路密碼登入看 line vty 的 privilege level（預設 1）
  if (good) { conn.priv = !isIos(d) ? 15 : aaa ? aaa.priv : who ? who.priv : m.vtyPriv ?? 1; conn.aaa = aaa; grant(state, d, conn); return { ok: true, priv: conn.priv, aaa }; }
  conn.tries++;
  const L = loginState(state, d), rule = blockRule(d);
  L.fails.push(now);
  if (m.loginLog && m.loginLog.fail) logEvent(state, d, 4, 'SEC_LOGIN-4-LOGIN_FAILED', `Login failed [user: ${conn.user}] [Source: ${conn.seen}] [localport: ${conn.dport}] [Reason: Login Authentication Failed] at ${at}`);
  logEvent(state, d, 1, '', '', `logid="0100032002" type="event" subtype="system" level="alert" vd="root" logdesc="Admin login failed" user="${conn.user}" ui="${ui(conn)}" method="${conn.proto}" srcip=${conn.seen} action="login" status="failed" reason="passwd_invalid" msg="Administrator ${conn.user} login failed from ${ui(conn)} because of invalid password"`);
  if (rule) {
    L.fails = L.fails.filter((t) => now - t < rule.within);
    if (L.fails.length >= rule.tries) {
      L.quiet = now + rule.sec;
      logEvent(state, d, 1, 'SEC_LOGIN-1-QUIET_MODE_ON', `Still timeleft for watching failures is ${Math.max(0, Math.ceil(rule.within - (now - L.fails[0])))} secs, [user: ${conn.user}] [Source: ${conn.seen}] [localport: ${conn.dport}] [Reason: Login Authentication Failed] [ACL: sl_def_acl] at ${at}`,
        `logid="0100032021" type="event" subtype="system" level="alert" vd="root" logdesc="Admin login disabled" ui="${ui(conn)}" action="login" status="failed" reason="exceed_limit" msg="Login disabled from IP ${conn.seen} for ${rule.sec} seconds because of ${rule.tries} bad attempts"`);
      closeFlow(state, conn.cid, ends(conn));
      return { ok: false, closed: true, locked: rule.sec, reason: `登入失敗太多次，${d.name} 接下來 ${rule.sec} 秒拒絕所有登入` };
    }
  }
  const max = conn.proto === 'ssh' && isIos(d) ? +m.sshRetries || MAX_TRIES : MAX_TRIES;
  if (sshNeedsLocal && conn.tries >= max) return { ok: false, closed: true, reason: `${d.name} 的 line vty 沒有設定 login local：SSH 要用 username 建立的帳號登入，只設 login（線路密碼）的話永遠登入不了` };
  if (conn.tries >= max) { closeFlow(state, conn.cid, ends(conn)); return { ok: false, closed: true, reason: `密碼錯了 ${max} 次，連線被切斷` }; }
  return { ok: false, closed: false, hint: sshNeedsLocal ? 'line vty 沒有設定 login local' : aaa ? aaa.trail.join(' → ') : '', aaa };
}

/**
 * ssh-copy-id 的最後一步：登入之後在對方執行一串 shell 指令，把公鑰接到 ~/.ssh/authorized_keys 後面。
 * 只有 Linux 的伺服器做得到；網路設備沒有 shell（by：'ios' | 'nxos' | 'forti'），公鑰要用它們自己的指令設定。
 * 回傳 { ok, added } 或 { ok: false, by, reason }
 */
export function remoteInstallKeys(state, conn, lines) {
  const d = state.devices[conn.to];
  const sent = flowSend(state, conn.from, flowOf(conn, null));
  if (!sent.ok) return { ok: false, by: 'net', reason: sent.reason };
  if (!conn.files) return { ok: false, by: d.kind === 'firewall' ? 'forti' : isNexus(d) ? 'nxos' : 'ios' };
  const u = (d.ftpUsers || []).find((x) => x.user === conn.user);
  if (!u) return { ok: false, by: 'net', reason: `${d.name} 上已經沒有 ${conn.user} 這個帳號` };
  return { ok: true, added: authKeysAdd(u, lines) };
}

/** 設備正在執行一個要花時間的指令（例如 copy）：這段時間不算閒置 */
export function remoteBusy(state, conn, on) {
  const v = vtyRows(state, state.devices[conn.to] || {}).find((x) => x.cid === conn.cid);
  if (!v && !conn.files) return;
  if (v) { if (on) v.busy = true; else { delete v.busy; v.last = state.clock; } }
  if (!on) for (const list of Object.values(state.dyn.ct || {})) for (const e of list) if (e.cid === conn.cid) e.t = state.clock;
}

/** 登入之後的連線還在不在（不送任何資料）。設備重開機、被設備閒置登出都會讓它消失 */
export function remoteAlive(state, conn) {
  const d = state.devices[conn.to];
  if (!d) return { ok: false, by: 'device', reason: '設備已經不存在' };
  const v = vtyRows(state, d).find((x) => x.cid === conn.cid);
  if (v) return { ok: true, idle: Math.floor(state.clock - v.last), limit: idleLimit(d) };
  return { ok: false, by: 'device', limit: idleLimit(d) };
}

/**
 * 在登入的連線上送出一行指令。先確認封包真的到得了對方（路上的防火牆可能已經把這條連線忘了）。
 * 回傳 { ok } 或 { ok: false, by: 'device' | 'net', reason }
 */
export function remoteSend(state, conn, text) {
  const alive = conn.files ? { ok: true } : remoteAlive(state, conn);
  const sent = flowSend(state, conn.from, flowOf(conn, conn.proto === 'telnet' ? { kind: 'cmd', text } : null));
  if (!sent.ok) return { ok: false, by: 'net', reason: sent.reason, res: sent };
  if (!alive.ok) return alive;
  if (conn.files) return { ok: true, res: sent }; // sftp 的指令：沒有 vty 那一列
  const v = vtyRows(state, state.devices[conn.to]).find((x) => x.cid === conn.cid);
  v.last = state.clock;
  return { ok: true, res: sent };
}

/** 自己登出 (exit) */
export function remoteClose(state, conn) {
  const d = state.devices[conn.to];
  closeFlow(state, conn.cid, ends(conn));
  if (!d || !state.dyn.vty || !state.dyn.vty[d.id]) return;
  const had = state.dyn.vty[d.id].some((v) => v.cid === conn.cid);
  state.dyn.vty[d.id] = state.dyn.vty[d.id].filter((v) => v.cid !== conn.cid);
  if (had) logEvent(state, d, 6, '', '', `logid="0100032003" type="event" subtype="system" level="information" vd="root" logdesc="Admin logout successful" user="${conn.user}" ui="${ui(conn)}" action="logout" status="success" reason="exit" msg="Administrator ${conn.user} logged out from ${ui(conn)}"`);
}
