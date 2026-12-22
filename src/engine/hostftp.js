// 主機（Linux）的 ftp 用戶端連到 FTP 伺服器：照 Ubuntu 24.04 的 tnftp 20230507 與 vsftpd 3.0.5。
//
// FTP 用兩條 TCP 連線：
//   控制連線（TCP 21）：USER / PASS / LIST / RETR… 與伺服器的回應，全部是明文 —— 擷取裡看得到帳號與密碼；
//   資料連線：每列一次目錄、每傳一個檔案都另外開一條，傳完就關。
//     被動模式（EPSV / PASV，tnftp 的預設）：伺服器臨時開一個埠，用戶端連過去；
//     主動模式（EPRT / PORT）：用戶端臨時開一個埠，伺服器從 20 埠連回來。
// 兩種都是真的 TCP 連線：路上的 ACL、防火牆、NAT 照樣算。那個埠是在控制連線裡講好的，
// 路上的設備看不看得懂 FTP（FortiGate 的 session helper、NAT 的 ALG、ZBF 的 match protocol ftp）見 sim/forward.js 的 relCtl。
//
// conn（控制連線）= { cid, from, to, ip（用戶端連的位址）, src, sport, dport: 21, back（伺服器看到的這條連線）, seen（伺服器看到的用戶端位址）,
//                    user, authed, fails, type: 'A' | 'I'（伺服器那邊現在的傳輸型態）, cwd（現在所在的目錄，相對於登入目錄；'' 是 /home/<帳號>）,
//                    last（上一次有動靜的時間）, dead: 'idle' | 'closed' | 'lost' | 'quit' }
// data（資料連線）= { cid, init（發起連線的那一台：被動模式是用戶端，主動模式是伺服器）, peer, src, sport, dst, dport, back, via: 'EPASV' | 'PASV' | 'EPRT' | 'PORT', active }
//
// IPv6（conn.v6，位址是 BigInt）：PASV / PORT 只寫得下 IPv4 的位址，所以 tnftp 在 IPv6 上只用 EPSV / EPRT（EPRT |2|位址|埠|）；
// 關掉 epsv6 的話它改送 LPSV / LPRT，vsftpd 不認得（500 Unknown command.）。vsftpd 對 IPv6 的 PASV 回 227 (0,0,0,0,…)。
// IPv6 沒有 NAT，伺服器看到的用戶端位址就是用戶端自己的位址
//
// 網際網路上的公開 FTP 伺服器（ftp.example.org，engine/pubftp.js）：連線的另一端是 internet 那台設備，伺服器本身是 inet.hosts 裡的一筆（srvOf）。
// anonymous 登入（conn.anon）：chroot 在 /（伺服器的 /srv/ftp），只能下載，/upload 只能寫
import { closeFlow, connHangs, ephPort, flowBulk, flowPush, flowSend, ftpAlg, throughput, transact } from './sim.js';
import { fmtIp, parseIp } from './ip.js';
import { fmtIp6, parseIp6 } from './ip6.js';
import { transact6 } from './sim6.js';
import { deviceTime } from './ops.js';
import { ftpText, onBulk } from './wire.js';
import { isFtp } from './files.js';
import { pubFtpAt, pubPrune, inWo } from './pubftp.js';
import { walkPath, parentOf, baseOf, joinPath, childrenOf, isEmptyDir, dirStamp, movePath, hasGlob, globMatcher, fileMode, MODE_FTP } from './fstree.js';

const clone = (x) => JSON.parse(JSON.stringify(x));
const two = (n) => String(n).padStart(2, '0');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const FTP_SERVER = 'vsFTPd 3.0.5';
/** vsftpd 的預設值：控制連線閒置 300 秒就切斷（idle_session_timeout）；等資料連線最多 60 秒（accept_timeout / connect_timeout）；登入失敗 3 次就切斷（max_login_fails） */
export const FTP_IDLE = 300, FTP_WAIT = 60, FTP_MAX_FAILS = 3;
/** 主動模式下伺服器連回用戶端沒有回答：它的核心在第 1、3、7、15、31 秒重送 SYN，vsftpd 等到第 60 秒放棄（425） */
export const FTP_ACTIVE_RETX = [1, 3, 7, 15, 31];
// vsftpd 的 FEAT：Debian / Ubuntu 的 0007-utf8 修補讓 UTF8 只有 utf8_filesystem=YES 才列，Ubuntu 預設的設定沒有開
const FEAT = ['211-Features:', ' EPRT', ' EPSV', ' MDTM', ' PASV', ' REST STREAM', ' SIZE', ' TVFS', '211 End'].join('\n');
const NOLOGIN = '530 Please login with USER and PASS.';

const newCid = (state) => 'c' + (state.dyn.cseq = (state.dyn.cseq || 0) + 1);
const ends = (c) => ({ from: c.from, to: c.to, src: c.src, sport: c.sport, dst: c.ip, dport: c.dport, sent: c.cs || 0, got: c.sr || 0 });
/** 一行指令 / 回應在線路上佔幾個位元組（每行以 CRLF 結尾） */
const wireLen = (t) => ftpText({ req: t }).length;
const commas = (ip) => fmtIp(ip).split('.').join(',');
/** 位址寫成文字（IPv6 是 BigInt） */
export const ftpAddr = (ip) => (typeof ip === 'bigint' ? fmtIp6(ip) : fmtIp(ip));
const UNKNOWN = '500 Unknown command.';
const someNames = (names, max = 6) => (!names.length ? '上面沒有任何檔案' : `有：${names.slice(0, max).join('、')}${names.length > max ? ` …等 ${names.length} 個` : ''}`);
/** 控制連線另一端的伺服器：網際網路上的公開 FTP 伺服器是 internet 那台設備裡、照連的位址找到的那一筆（/upload 裡放太久的檔案順便刪掉），其他就是那台設備本身 */
function srvOf(state, conn) {
  const d = state.devices[conn.to], pub = pubFtpAt(d, conn.ip, parseIp, parseIp6);
  if (pub) pubPrune(state, pub);
  return pub || d;
}
export const ftpServerOf = srvOf;
/** 給大家用的 FTP 伺服器（anonymous_enable=YES、local_enable=NO、hide_ids=YES） */
const isPub = (srv) => !!(srv && srv.ftp && srv.ftp.anon);
const ANON = /^(anonymous|ftp)$/i;

// ───────────────────────── 暫時在聽的埠 ─────────────────────────

/** 暫時開一個埠 secs 秒（now：從什麼時候算，預設是模擬時鐘；nmap 的 vsftpd 模型給它自己的時間） */
export function listenAdd(state, devId, port, secs, now = state.clock || 0) {
  const all = (state.dyn.listen ||= {});
  all[devId] = (all[devId] || []).filter((x) => x.until > now && x.port !== port);
  all[devId].push({ port, until: now + secs });
}
export function listenDrop(state, devId, port) {
  const all = state.dyn.listen;
  if (!all || !all[devId]) return;
  all[devId] = all[devId].filter((x) => x.port !== port);
  if (!all[devId].length) delete all[devId];
}

// ───────────────────────── 控制連線 ─────────────────────────

const ctl = (c) => ({ cid: c.cid, from: c.from, to: c.to, src: c.src, sport: c.sport, dst: c.ip, dport: c.dport, back: c.back });
/**
 * 一問一答：用戶端的指令、伺服器的回應都是明文的封包（rsp 是 null：伺服器只回 ACK，回應晚一點才來）。
 * rsp 可以是函式：(伺服器實際收到的指令) => 回應 —— 路上做位址轉換的設備可能改過指令裡的位址（ALG）。
 * conn.cs / conn.sr：用戶端、伺服器在這條連線上已經送了多少位元組（封包的序號與確認號）。回傳的 rsp 是回應到用戶端時的內容
 */
function say(state, conn, req, rsp) {
  const c0 = conn.cs || 0, s0 = conn.sr || 0, c1 = c0 + wireLen(req);
  let sent = null;
  const echo = rsp == null ? null : (d) => { sent = typeof rsp === 'function' ? rsp(d && d.req != null ? d.req : req) : rsp; return { kind: 'ftp', rsp: sent }; };
  const r = flowSend(state, conn.from, { ...ctl(conn), data: { kind: 'ftp', req }, echo, tcp: { seq: 1 + c0, ackno: 1 + s0 }, rtcp: { seq: 1 + s0, ackno: 1 + c1 } });
  conn.cs = c1;
  if (sent != null) conn.sr = s0 + wireLen(sent);
  if (!r.ok) { conn.dead = 'lost'; conn.why = r.reason; return { ok: false, res: r, reason: r.reason }; }
  conn.last = state.clock || 0;
  return { ok: true, res: r, rsp: r.got ? r.got.rsp : sent };
}
/** 伺服器自己送過來的回應（歡迎訊息、150、226、425…） */
function tell(state, conn, rsp) {
  const c0 = conn.cs || 0, s0 = conn.sr || 0, s1 = s0 + wireLen(rsp);
  const r = flowPush(state, { ...ctl(conn), data: { kind: 'ftp', rsp }, tcp: { seq: 1 + s0, ackno: 1 + c0 }, atcp: { seq: 1 + c0, ackno: 1 + s1 } });
  conn.sr = s1;
  if (!r.ok) { conn.dead = 'lost'; conn.why = r.reason; return { ok: false, res: r, reason: r.reason }; }
  conn.last = state.clock || 0;
  return { ok: true, res: r };
}
/**
 * 這條控制連線還能不能用。回傳 null（可以）或為什麼不行：
 *   'idle'：閒置超過 300 秒，伺服器送了「421 Timeout.」把連線關了（那兩個封包是閒置滿 300 秒的那一刻送的）；
 *   'closed'：伺服器關的（登入失敗太多次）；'lost'：封包過不去（路上的防火牆 / NAT 已經把這條連線忘了）；'quit'：自己關的
 */
function gate(state, conn) {
  if (conn.dead) return conn.dead;
  if (!state.devices[conn.to] || !state.devices[conn.from]) return (conn.dead = 'closed');
  const now = state.clock || 0;
  if (now - conn.last > FTP_IDLE) {
    state.clock = conn.last + FTP_IDLE; state.dyn.replay = {};
    try {
      tell(state, conn, '421 Timeout.');
      closeFlow(state, conn.cid, { ...ends(conn), peerFirst: true, back: conn.back });
    } finally { state.clock = now; delete state.dyn.replay; }
    conn.dead = 'idle';
  }
  return conn.dead || null;
}
/** 控制連線不能用了：gone 是原因（見 gate） */
const gone = (conn, s) => ({ ok: false, gone: conn.dead, lines: conn.dead === 'idle' ? ['421 Timeout.'] : [], reason: conn.why || (s && s.reason) || '', res: s ? s.res : null });
/** 控制連線路上做了位址轉換的設備（它們的連線表裡這條連線的紀錄） */
function natHops(state, cid) {
  const out = [];
  for (const [id, list] of Object.entries(state.dyn.ct || {})) {
    const e = list.find((x) => x.cid === cid && x.st !== 'fin'), dev = state.devices[id];
    if (e && dev && (e.nSrc !== e.src || e.nDst !== e.dst)) out.push({ dev, e });
  }
  return out;
}

/**
 * 連到伺服器的 TCP 21：三向交握，接著伺服器送歡迎訊息（220）。extra：重送的 SYN（engine/connjob.js）
 * 回傳 { ok, res, conn, lines } 或 { ok: false, res, reason }
 */
export function ftpOpen(state, fromId, ip, extra) {
  const cid = newCid(state), v6 = typeof ip === 'bigint';
  const res = v6 ? transact6(state, fromId, ip, { proto: 'tcp', dport: 21, keep: cid, ...(extra || {}) }) : transact(state, fromId, { proto: 'tcp', dst: ip, dport: 21, keep: cid, ...(extra || {}) });
  if (!res.ok) return { ok: false, res, reason: res.reason };
  const srv = state.devices[res.responder];
  const conn = { cid, from: fromId, to: srv.id, ip, src: res.srcIp, sport: res.sport, dport: 21, back: res.back, seen: res.seenSrc ?? res.srcIp, user: '', authed: false, fails: 0, type: 'A', cwd: '', last: state.clock || 0,
    ...(res.clamp ? { clamp: res.clamp } : {}), ...(v6 ? { v6: true, mss6: res.mss6 } : {}) };
  const hello = `220 (${FTP_SERVER})`, p = tell(state, conn, hello);
  if (!p.ok) { closeFlow(state, cid, ends(conn)); return { ok: false, res: p.res, mute: true, reason: `TCP 連線建立了，但 ${srvOf(state, conn).name} 的歡迎訊息（220）送不回來：${p.reason}` }; }
  return { ok: true, res, conn, lines: [hello] };
}

/** USER <帳號>。回傳 { ok（伺服器要密碼）, lines } */
export function ftpUser(state, conn, user) {
  if (gate(state, conn)) return gone(conn);
  const srv = srvOf(state, conn), anon = ANON.test(user);
  // 公開的伺服器（local_enable=NO）：不是 anonymous / ftp 的帳號，USER 就被拒絕（vsftpd 不算進登入失敗的次數）
  const only = !conn.authed && isPub(srv) && !anon;
  const rsp = conn.authed ? "530 Can't change to another user." : only ? '530 This FTP server is anonymous only.' : '331 Please specify the password.';
  const s = say(state, conn, `USER ${user}`, rsp);
  if (!s.ok) return gone(conn, s);
  if (!conn.authed) { conn.user = only ? '' : user; conn.anonTry = !only && anon && isPub(srv); }
  return { ok: !conn.authed && !only, lines: [rsp], res: s.res, ...(only ? { anonOnly: true, reason: `${srv.name} 是公開的 FTP 伺服器（vsftpd 的 local_enable=NO）：只收 anonymous（或 ftp），密碼隨便填，習慣上填自己的 email` } : {}) };
}
/**
 * PASS <密碼>：帳號是伺服器「檔案」分頁的 FTP 帳號。失敗的回應 vsftpd 會慢 1 秒才回（delay），失敗 3 次就把連線關了（closed）。
 * 密碼在控制連線上是明文的
 */
export function ftpPass(state, conn, pass) {
  if (gate(state, conn)) return gone(conn);
  const srv = srvOf(state, conn);
  // 已經登入了、或還沒送 USER（帳號被拒絕之後）：vsftpd 不看密碼
  if (conn.authed || !conn.user) { const rsp = conn.authed ? '230 Already logged in.' : '503 Login with USER first.', s = say(state, conn, `PASS ${pass}`, rsp); return s.ok ? { ok: conn.authed, lines: [rsp], res: s.res, reason: conn.authed ? '' : '要先送 USER（帳號）才能送密碼' } : gone(conn, s); }
  // anonymous：密碼隨便填（no_anon_password=NO 只是照樣問）
  const anon = !!conn.anonTry;
  const good = anon || (isFtp(srv) && !!srv.files && (srv.ftpUsers || []).some((u) => u.user === conn.user && u.pass === pass));
  const rsp = good ? '230 Login successful.' : '530 Login incorrect.';
  const s = say(state, conn, `PASS ${pass}`, rsp);
  if (!s.ok) return gone(conn, s);
  if (good) {
    conn.authed = true; conn.fails = 0;
    if (anon) { conn.anon = true; conn.cwd = ''; }
    return { ok: true, lines: [rsp], res: s.res, ...(anon ? { note: `用 anonymous 登入了 ${srv.name}：看到的 / 其實是伺服器上的 /srv/ftp（chroot，cd .. 出不去）。這裡只能下載；/upload 只能放檔案進去，放了也列不出來、抓不回來` } : {}) };
  }
  const who = conn.user;
  conn.user = '';
  if (++conn.fails >= FTP_MAX_FAILS) { closeFlow(state, conn.cid, { ...ends(conn), peerFirst: true, back: conn.back }); conn.dead = 'closed'; }
  return { ok: false, lines: [rsp], res: s.res, delay: 1, ...(conn.dead ? { closed: true } : {}),
    reason: srv.files && isFtp(srv) ? `${ANON.test(who) ? `${srv.name} 的 vsftpd 沒有開放 anonymous 登入（Ubuntu 的預設 anonymous_enable=NO）：${who} 在這裡只是一個不存在的帳號，要用 ${srv.name} 的「檔案」分頁裡的 FTP 帳號` : `${srv.name} 沒有 ${who} 這個 FTP 帳號，或密碼不對（帳號和密碼在 ${srv.name} 的「檔案」分頁）`}${conn.dead ? `；失敗 ${FTP_MAX_FAILS} 次，伺服器把連線關了` : ''}` : `${srv.name} 的 TCP 21 有開，但它不是放檔案的伺服器，沒有可以登入的帳號` };
}
/**
 * nmap 的 vsftpd 模型（ui/nmap-srv.js）用：連到 devId 的 ip 的那台 FTP 伺服器，規則跟 ftpUser / ftpPass / LIST 一樣。
 * { pub（公開的伺服器：local_enable=NO、anonymous_enable=YES）, anon(帳號)（anonymous 或 ftp）, login(帳號, 密碼), list(who, 路徑) → LIST 的每一行，列不出來的目錄是 null }
 * who = { anon, user }：登入的是誰（anonymous 在 /，本機的帳號在 /home/<帳號>）
 */
export function ftpServerAt(state, devId, ip) {
  const srv = srvOf(state, { to: devId, ip });
  return {
    pub: isPub(srv),
    anon: (u) => ANON.test(u),
    login: (u, p) => isFtp(srv) && !!srv.files && (srv.ftpUsers || []).some((x) => x.user === u && x.pass === p),
    list: (who, path) => { const r = listRows(state, { to: devId, ip, anon: !!who.anon, user: who.user || '', cwd: '' }, path, false, false); return r && r.map((x) => x.line); },
  };
}
/** 登入之後 tnftp 自己問的兩件事：SYST（是 UNIX 就改用 binary）與 FEAT（伺服器會哪些擴充指令；不印出來） */
export function ftpPost(state, conn) {
  if (gate(state, conn)) return gone(conn);
  let s = say(state, conn, 'SYST', '215 UNIX Type: L8');
  if (s.ok) s = say(state, conn, 'FEAT', FEAT);
  if (!s.ok) return gone(conn, s);
  return { ok: true, lines: ['Remote system type is UNIX.', 'Using binary mode to transfer files.'] };
}

// ───────────────────────── 伺服器上的檔案（vsftpd） ─────────────────────────

const homeOf = (conn) => (conn.anon ? '' : `/home/${conn.user}`);
/** 現在所在的目錄（絕對路徑：PWD、MKD 的回應）。anonymous 看到的是 chroot 之後的路徑（/、/pub） */
const cwdOf = (conn) => (conn.anon ? '/' + (conn.cwd || '') : homeOf(conn) + (conn.cwd ? '/' + conn.cwd : ''));
/** 伺服器上有哪些目錄（相對於登入目錄；srv.fileDirs = { 路徑: 建立的時間 }，和 SFTP 共用） */
const dirsOf = (srv) => new Set(Object.keys(srv.fileDirs || {}));
/**
 * 伺服器上的路徑指的是什麼（相對路徑從現在所在的目錄 conn.cwd 算起，. 與 .. 會算掉）：
 * { dir: true, path }（目錄；path 相對於登入目錄，'' 是登入目錄本身）、{ name }（檔案，或還沒有的東西：相對於登入目錄的路徑），
 * 或 null（上一層的目錄不存在，或在登入目錄以外：這個模擬的伺服器上只有 /home/<帳號> 和它底下的目錄）。
 * anonymous（conn.anon）：chroot 在 /，/ 開頭的是從根算起，.. 到了 / 就停在 /
 */
function locOf(srv, conn, p) {
  let s = String(p ?? '').trim(), base = conn.cwd || '', parts;
  if (conn.anon) {
    if (s.startsWith('/')) base = '';
    parts = base ? base.split('/') : [];
    for (const x of s.split('/')) { if (!x || x === '.') continue; if (x === '..') parts.pop(); else parts.push(x); }
  } else {
    const home = homeOf(conn);
    if (s === home || s === home + '/') { s = ''; base = ''; }
    else if (s.startsWith(home + '/')) { s = s.slice(home.length + 1); base = ''; }
    else if (s.startsWith('/')) return null;
    parts = walkPath(base, s);
    if (!parts) return null;
  }
  const full = parts.join('/'), dirs = dirsOf(srv);
  if (!parts.length || dirs.has(full)) return { dir: true, path: full };
  const parent = parentOf(full);
  return parent && !dirs.has(parent) ? null : { name: full };
}
/** 檔案的時間（GMT：vsftpd 沒有設 use_localtime）。t 是寫入時的模擬時鐘；-1 是關卡開始之前就有的檔案（三天前），比 -1 更小的是確切的時間（公開的伺服器上的檔案） */
function stamp(state, srv, t) {
  const now = deviceTime(state, srv), ago = t >= 0 || t < -1 ? (state.clock || 0) - t : (state.clock || 0) + 269100;
  return new Date(now.ms - ago * 1000);
}
const mdtm = (x) => `${x.getUTCFullYear()}${two(x.getUTCMonth() + 1)}${two(x.getUTCDate())}${two(x.getUTCHours())}${two(x.getUTCMinutes())}${two(x.getUTCSeconds())}`;
/**
 * LIST 的一行（vsftpd 自己排的格式，擁有者是數字；公開的伺服器是 hide_ids=YES，一律寫 ftp）：用 FTP 傳上來的檔案是 600（local_umask 的預設值 077），scp / sftp 傳上來的是 644。
 * 半年（182 天）以前的、或時間在未來的，寫年份不寫時刻（Nov 02  2024）。path：相對於根的路徑（只能寫的目錄是 drwx-wx-wx）
 */
function listLine(state, srv, name, f, path = '') {
  const dir = f.kind === 'dir', x = stamp(state, srv, f.t ?? -1), now = deviceTime(state, srv).ms, own = isPub(srv) ? 'ftp' : '1000';
  const old = x.getTime() > now || now - x.getTime() > 182 * 86400000;
  const when = `${MON[x.getUTCMonth()]} ${two(x.getUTCDate())} ${old ? ` ${x.getUTCFullYear()}` : `${two(x.getUTCHours())}:${two(x.getUTCMinutes())}`}`;
  return `${dir ? (inWo(srv, path) ? 'drwx-wx-wx' : 'drwxr-xr-x') : fileMode(f)} ${String(dir ? f.links || 2 : 1).padStart(4)} ${own.padEnd(8)} ${own.padEnd(8)} ${String(dir ? 4096 : f.size || 0).padStart(8)} ${when} ${name.replace(/\/$/, '')}`;
}
/**
 * LIST / NLST 的內容：沒寫路徑是現在所在的目錄；路徑是目錄就列它裡面的東西，是檔案就只有那一行；
 * 最後一段有 * 或 ? 是篩選（vsftpd 自己比對，只看那一層）。. 開頭的不列（dots：ls -a）。NLST 有寫目錄的話，名稱前面照打的寫法接上那個目錄（vsftpd 是這樣）。
 * 只能寫的目錄（公開的伺服器的 /upload，drwx-wx-wx）打不開：回傳 null
 */
function listRows(state, conn, path, nlst, dots) {
  const srv = srvOf(state, conn), files = srv.files || {}, made = srv.fileDirs || {}, dirs = dirsOf(srv);
  let arg = String(path || '').trim(), filter = null;
  if (hasGlob(arg)) { const cut = arg.lastIndexOf('/'); filter = globMatcher(arg.slice(cut + 1)); arg = cut >= 0 ? arg.slice(0, cut + 1) : ''; }
  const loc = arg ? locOf(srv, conn, arg) : { dir: true, path: conn.cwd || '' };
  if (!loc) return [];
  if (inWo(srv, loc.dir ? loc.path : parentOf(loc.name))) return null;
  if (!loc.dir) {
    const f = files[loc.name];
    return f ? [{ name: nlst ? arg : baseOf(loc.name), line: listLine(state, srv, baseOf(loc.name), f, loc.name) }] : [];
  }
  const kids = childrenOf(files, dirs, loc.path), hit = filter || ((n) => dots || !n.startsWith('.')), pre = arg && nlst ? arg.replace(/\/+$/, '') + '/' : '';
  const rows = [
    ...kids.dirs.filter(hit).map((n) => { const p = joinPath(loc.path, n); return { n, p, f: { kind: 'dir', t: dirStamp(files, made, p), links: 2 + childrenOf(files, dirs, p).dirs.length } }; }),
    ...kids.files.filter(hit).map((n) => ({ n, p: joinPath(loc.path, n), f: files[joinPath(loc.path, n)] })),
  ].sort((a, b) => (a.n < b.n ? -1 : a.n > b.n ? 1 : 0));
  return rows.map(({ n, p, f }) => ({ name: pre + n, line: listLine(state, srv, n, f, p) }));
}

/**
 * 只用控制連線的指令：PWD、CWD、CDUP、DELE、SIZE、MDTM、MKD、RMD、RNFR、RNTO、TYPE、SYST、FEAT、NOOP。
 * 回傳 { ok（伺服器回的是不是成功）, lines: [伺服器的回應], reason }
 */
export function ftpSimple(state, conn, verb, arg = '') {
  if (gate(state, conn)) return gone(conn);
  const srv = srvOf(state, conn), files = (srv.files ||= {}), V = String(verb).toUpperCase(), req = arg ? `${V} ${arg}` : V;
  const out = (rsp, ok = true, reason = '') => { const s = say(state, conn, req, rsp); return s.ok ? { ok, lines: [rsp], res: s.res, reason } : gone(conn, s); };
  if (V === 'NOOP') return out('200 NOOP ok.');
  if (V === 'SYST') return out('215 UNIX Type: L8');
  if (V === 'FEAT') return out(FEAT);
  if (V === 'TYPE' && conn.authed) {
    const t = /^(i|l)/i.test(arg) ? 'I' : 'A', r = out(t === 'I' ? '200 Switching to Binary mode.' : '200 Switching to ASCII mode.');
    if (r.ok) conn.type = t;
    return r;
  }
  if (!conn.authed) return out(NOLOGIN, false);
  // 公開的伺服器：anonymous 不能建目錄、刪除、改名（anon_mkdir_write_enable、anon_other_write_enable 都是 NO：vsftpd 連指令都不接）
  if (conn.anon && ['MKD', 'XMKD', 'RMD', 'XRMD', 'DELE', 'RNFR', 'RNTO'].includes(V)) return out('550 Permission denied.', false, `${srv.name} 是公開的 FTP 伺服器：anonymous 只能下載（/upload 只能放檔案進去），不能建目錄、刪除或改名（vsftpd 的 anon_mkdir_write_enable、anon_other_write_enable 都是 NO）`);
  const home = homeOf(conn), loc = arg ? locOf(srv, conn, arg) : null, f = loc && loc.name ? files[loc.name] : null, isFile = !!f && f.kind !== 'dir';
  const only = `這個模擬的伺服器上只有 ${home} 和它底下的目錄`;
  const none = (what) => (conn.anon && arg.startsWith('/') ? `${srv.name} 上沒有 ${arg} 這個${what}（anonymous 被關在伺服器的 /srv/ftp 裡，看到的 / 就是那個目錄，外面的東西看不到）` : !conn.anon && !loc && arg && (arg.startsWith('/') || arg.startsWith('..')) ? only : `${srv.name} 的 ${cwdOf(conn)} 底下沒有 ${arg} 這個${what}`);
  /** 換目錄成功：那個目錄裡有 .message 的話，這個連線第一次進去時 250 前面先印它的內容（dirmessage_enable=YES） */
  const moved = (path) => {
    const m = files[joinPath(path, '.message')], seen = (conn.msgSeen ||= []), show = !!(m && m.lines) && !seen.includes(path);
    return then(out(`${show ? m.lines.map((l) => '250-' + l).join('\n') + '\n' : ''}250 Directory successfully changed.`), () => { conn.cwd = path; if (show) seen.push(path); });
  };
  /** 回應成功才改伺服器上的東西（指令沒送到就什麼都沒發生） */
  const then = (r, fn) => { if (r.ok) fn(); return r; };
  if (V === 'PWD') return out(`257 "${cwdOf(conn)}" is the current directory`);
  // CWD 後面是空的（ftp://主機//檔案：網址裡連著兩個 /，tnftp 照段送出一個空的 CWD）：vsftpd 的 chdir("") 失敗
  if (V === 'CWD' && !arg) return out('550 Failed to change directory.', false, 'CWD 後面沒有目錄名稱，vsftpd 換不過去（chdir("") 失敗）：網址裡連著兩個 /（//）時，tnftp 會送出一個空的 CWD。網址的路徑本來就從登入後的目錄算起；要從根目錄算，第一段寫 %2F（ftp://主機/%2Fpub/…）');
  if (V === 'CWD') return loc && loc.dir ? moved(loc.path) : out('550 Failed to change directory.', false, isFile ? `${arg} 是檔案，不是目錄` : none('目錄'));
  // 這個模擬的伺服器上沒有 /home 那一層：真的 vsftpd 會到 /home。anonymous 是 chroot：在 / 的 cd .. 還是 /
  if (V === 'CDUP') return conn.cwd || conn.anon ? moved(parentOf(conn.cwd || '')) : out('550 Failed to change directory.', false, only);
  if (V === 'MKD') {
    // 257 的回應是絕對路徑：不是 / 開頭的就接在現在的目錄後面（照打的寫法，. 與 .. 不整理）
    if (!loc || loc.dir || f) return out('550 Create directory operation failed.', false, !loc ? none('上一層目錄') : `已經有 ${arg} 了`);
    return then(out(`257 "${arg.startsWith('/') ? arg : cwdOf(conn) + '/' + arg}" created`), () => { (srv.fileDirs ||= {})[loc.name] = state.clock || 0; });
  }
  if (V === 'RMD') {
    if (!loc || !loc.dir || !loc.path || !isEmptyDir(files, dirsOf(srv), loc.path)) return out('550 Remove directory operation failed.', false, loc && loc.dir && loc.path ? `${arg} 裡面還有東西：vsftpd 的 RMD 只能刪空的目錄，先把裡面的檔案 delete 掉` : isFile ? `${arg} 是檔案：檔案用 delete` : loc && loc.dir ? '登入之後的那個目錄刪不掉' : none('目錄'));
    return then(out('250 Remove directory operation successful.'), () => { delete srv.fileDirs[loc.path]; if (!Object.keys(srv.fileDirs).length) delete srv.fileDirs; });
  }
  if (V === 'DELE') {
    if (!isFile) return out('550 Delete operation failed.', false, loc && loc.dir ? `${arg} 是目錄：目錄用 rmdir（要先清空）` : none('檔案'));
    return then(out('250 Delete operation successful.'), () => { delete files[loc.name]; });
  }
  if (V === 'SIZE') return isFile && conn.type === 'I' ? out(`213 ${f.size || 0}`) : out('550 Could not get file size.', false, isFile ? '伺服器那一端現在是 ASCII 型態：tnftp 列目錄的時候會切成 ASCII，要傳檔案時才切回 binary，vsftpd 在 ASCII 型態下不回答檔案大小（換行字元要轉換，大小不一定）。打 binary 明確切換一次再問' : `${srv.name} 上沒有 ${arg} 這個檔案`);
  if (V === 'MDTM') return isFile ? out(`213 ${mdtm(stamp(state, srv, f.t ?? -1))}`) : out('550 Could not get file modification time.', false);
  if (V === 'RNFR') {
    // 檔案或目錄都可以（登入之後的那個目錄不行）
    if (!isFile && !(loc && loc.dir && loc.path)) return out('550 RNFR command failed.', false, none('檔案或目錄'));
    return then(out('350 Ready for RNTO.'), () => { conn.rnfr = loc.dir ? loc.path : loc.name; });
  }
  if (V === 'RNTO') {
    const from = conn.rnfr;
    delete conn.rnfr;
    if (from == null) return out('503 RNFR required first.', false);
    const made = srv.fileDirs || {}, test = loc && !loc.dir ? movePath({ ...files }, { ...made }, from, loc.name) : { ok: false, err: loc ? 'exists' : 'noparent' };
    if (!test.ok) return out('550 Rename failed.', false, test.err === 'exists' ? `${arg} 已經是一個目錄了` : test.err === 'invalid' ? '目錄不能搬到它自己裡面' : test.err === 'noparent' ? none('上一層目錄') : '');
    return then(out('250 Rename successful.'), () => { const m = (srv.fileDirs ||= {}); movePath(files, m, from, loc.name); if (!Object.keys(m).length) delete srv.fileDirs; });
  }
  return out('500 Unknown command.', false);
}

/** QUIT：伺服器回 221 之後把連線關了 */
export function ftpQuit(state, conn) {
  if (gate(state, conn)) return gone(conn);
  const s = say(state, conn, 'QUIT', '221 Goodbye.');
  if (!s.ok) return gone(conn, s);
  closeFlow(state, conn.cid, { ...ends(conn), peerFirst: true, back: conn.back });
  conn.dead = 'quit';
  return { ok: true, lines: ['221 Goodbye.'] };
}
/** 沒有說 QUIT 就走了（Ctrl+C、終端機關掉）：用戶端這一邊直接關 */
export function ftpDrop(state, conn) {
  if (conn.dead) return;
  closeFlow(state, conn.cid, ends(conn));
  conn.dead = 'quit';
}

// ───────────────────────── 資料連線 ─────────────────────────

/**
 * 開始傳之前：需要的話先換傳輸型態（列目錄一定是 ASCII；檔案照現在設的 binary / ascii），下載再問一下檔案多大（進度列用）。
 * 這幾個指令 tnftp 不印出來，擷取裡看得到。o = { cmd: 'LIST' | 'NLST' | 'RETR' | 'STOR', path, type: 'I' | 'A' }
 */
export function ftpPrep(state, conn, o) {
  if (gate(state, conn)) return gone(conn);
  if (!conn.authed) return { ok: true, lines: [], size: null };
  const want = o.cmd === 'LIST' || o.cmd === 'NLST' ? 'A' : o.type || 'I';
  if (conn.type !== want) { const r = ftpSimple(state, conn, 'TYPE', want); if (r.gone) return r; }
  let size = null;
  if (o.cmd === 'RETR' && want === 'I') { const r = ftpSimple(state, conn, 'SIZE', o.path); if (r.gone) return r; if (r.ok) size = +r.lines[0].slice(4); }
  return { ok: true, lines: [], size };
}

/**
 * 被動模式：請伺服器開一個埠（EPSV；epsv = false 是舊的 PASV）。伺服器（vsftpd 沒有設 pasv_min_port / pasv_max_port）在 5001–65535 之間隨便挑一個（tunables.c 的 pasv_min_port 預設 5001）。
 * EPSV 的回應只有埠，用戶端連的是控制連線的那個位址；PASV 的回應裡寫著伺服器自己的位址 —— 伺服器在 NAT 後面的話那是它內部的位址，
 * 路上做位址轉換的設備看得懂 FTP（ALG）才會改成對外的（priv：沒有改，用戶端會連去一個到不了的位址）。
 * 回傳 { ok, lines, ip, port, via } 或 { ok: false, lines }（還沒登入）
 */
export function ftpPasv(state, conn, epsv = true) {
  if (gate(state, conn)) return gone(conn);
  // IPv6 上 tnftp 不送 PASV（裡面寫不下 IPv6 的位址）：EPSV 不行就改送 LPSV（RFC 1639），vsftpd 不認得
  const verb = epsv ? 'EPSV' : conn.v6 ? 'LPSV' : 'PASV';
  if (!conn.authed) { const s = say(state, conn, verb, NOLOGIN); return s.ok ? { ok: false, lines: [NOLOGIN], noauth: true } : gone(conn, s); }
  if (verb === 'LPSV') { const s = say(state, conn, verb, UNKNOWN); return s.ok ? { ok: false, lines: [UNKNOWN], unknown: true } : gone(conn, s); }
  const seq = (state.dyn.pseq = (state.dyn.pseq || 0) + 1), port = 5001 + ((seq * 40503 + (conn.sport || 0) * 31) % (65535 - 5001 + 1));
  listenAdd(state, conn.to, port, FTP_IDLE);
  // 227 裡伺服器寫的是它自己的位址（控制連線在它那一端的位址）；用戶端照「收到的」內容去連 —— 路上的 ALG 改過就是改過的那個
  // vsftpd 的原文（postlogin.c 的 handle_pasv）：EPSV 是「(|||埠|)」，後面沒有句點（PASV 的 227 才有「).」）；控制連線是 IPv6 的話 PASV 寫不出自己的位址，寫 0,0,0,0
  const s = say(state, conn, verb, epsv ? `229 Entering Extended Passive Mode (|||${port}|)` : `227 Entering Passive Mode (${conn.v6 ? '0,0,0,0' : commas(conn.back.src)},${port >> 8},${port & 255}).`);
  if (!s.ok) { listenDrop(state, conn.to, port); return gone(conn, s); }
  let ip = conn.ip;
  if (!epsv) { const h = s.rsp.slice(s.rsp.indexOf('(') + 1, s.rsp.indexOf(')')).split(','); ip = parseIp(h.slice(0, 4).join('.')) ?? conn.ip; }
  return { ok: true, lines: [s.rsp], ip, port, via: epsv ? 'EPASV' : 'PASV', ...(ip !== conn.ip ? { priv: true } : {}) };
}
/** 被動模式的資料連線：用戶端連到伺服器剛才說的那個埠。extra：重送的 SYN。回傳 { ok, res, data } 或 { ok: false, res, reason } */
export function ftpPasvConnect(state, conn, pv, extra) {
  const cid = newCid(state);
  // IPv6：路上的設備不記連線；FortiGate 的 session helper 照控制連線的政策放行（rel6，sim6.js 的 forward6）
  const res = typeof pv.ip === 'bigint' ? transact6(state, conn.from, pv.ip, { proto: 'tcp', dport: pv.port, keep: cid, rel6: {}, ...(extra || {}) })
    : transact(state, conn.from, { proto: 'tcp', dst: pv.ip, dport: pv.port, keep: cid, rel: { ctl: conn.cid }, ...(extra || {}) });
  if (!res.ok) return { ok: false, res, reason: res.reason };
  return { ok: true, res, data: { cid, init: conn.from, peer: res.responder, src: res.srcIp, sport: res.sport, dst: pv.ip, dport: pv.port, back: res.back, seen: res.seenSrc ?? res.srcIp, via: pv.via, ...(res.clamp ? { clamp: res.clamp } : {}), ...(res.mss6 ? { mss6: res.mss6 } : {}) } };
}
/** 被動模式的資料連線連不上，不試了：伺服器那個埠收掉 */
export function ftpPasvDrop(state, conn, pv) { listenDrop(state, conn.to, pv.port); }

/**
 * 主動模式：用戶端自己開一個埠，用 EPRT（epsv = false 是舊的 PORT）告訴伺服器「連回這個位址的這個埠」。
 * 指令裡寫的是用戶端自己的位址。vsftpd 只肯連回控制連線的那個來源位址（port_promiscuous=NO）：用戶端在 NAT 後面的話，
 * 做位址轉換的設備要看得懂 FTP（ALG），把指令裡的位址一起改掉，不然伺服器回 500（illegal）—— tnftp 接著會試 PORT，一樣被拒絕。
 * 回傳 { ok, lines, port, target（伺服器要連的位址）, via, alg（改寫位址的設備名稱） } 或 { ok: false, lines, illegal, reason }
 */
export function ftpPort(state, conn, epsv = true) {
  if (gate(state, conn)) return gone(conn);
  const me = state.devices[conn.from], srv = srvOf(state, conn);
  const port = ephPort(me, 5000 + (state.dyn.pseq = (state.dyn.pseq || 0) + 1));
  // IPv6：EPRT |2|位址|埠|；EPRT 不行就改送 LPRT（6,16,位址的 16 個位元組,2,埠的 2 個位元組），vsftpd 不認得
  const eprt = `EPRT |${conn.v6 ? 2 : 1}|${ftpAddr(conn.src)}|${port}|`, old = conn.v6 ? lprt(conn.src, port) : `PORT ${commas(conn.src)},${port >> 8},${port & 255}`;
  if (!conn.authed) {
    // 還沒登入：tnftp 的 EPRT 被拒絕就改送 PORT（IPv6 是 LPRT），一樣被拒絕
    let s = epsv ? say(state, conn, eprt, NOLOGIN) : { ok: true };
    if (s.ok) s = say(state, conn, old, NOLOGIN);
    return s.ok ? { ok: false, lines: epsv ? [NOLOGIN, NOLOGIN] : [NOLOGIN], noauth: true } : gone(conn, s);
  }
  if (conn.v6 && !epsv) {
    const s = say(state, conn, old, UNKNOWN);
    return s.ok ? { ok: false, lines: [UNKNOWN], illegal: true, unknown: true, req: old, reason: `${srv.name}（vsftpd）不認得 LPRT：IPv6 上的主動模式要用 EPRT（epsv6 on）` } : gone(conn, s);
  }
  const nat = natHops(state, conn.cid).filter((x) => x.e.nSrc !== x.e.src), moved = conn.seen !== conn.src, lines = [];
  listenAdd(state, conn.from, port, FTP_IDLE);
  // 伺服器看的是它實際收到的指令：裡面的位址要和控制連線的來源一樣（路上的 ALG 改過才會一樣）
  let good = true;
  const send = (req, yes, no) => { const s = say(state, conn, req, (heard) => { good = addrIn(heard) === conn.seen; return good ? yes : no; }); if (s.ok) lines.push(s.rsp); return s; };
  let s = { ok: true }, req = eprt;
  if (epsv) s = send(req, '200 EPRT command successful. Consider using EPSV.', '500 Illegal EPRT command.');
  if (s.ok && (!epsv || !good)) s = send((req = old), conn.v6 ? UNKNOWN : '200 PORT command successful. Consider using PASV.', conn.v6 ? UNKNOWN : '500 Illegal PORT command.');
  const alg = moved && good;
  if (!s.ok) { listenDrop(state, conn.from, port); return gone(conn, s); }
  if (!good) {
    listenDrop(state, conn.from, port);
    return { ok: false, lines, illegal: true, req, reason: `${srv.name} 看到的用戶端是 ${ftpAddr(conn.seen)}（路上${nat.length ? `的 ${nat.map((x) => x.dev.name).join('、')} ` : '有設備'}做了位址轉換），指令裡寫的卻是 ${me.name} 自己的 ${ftpAddr(conn.src)}：vsftpd 只肯連回控制連線的來源位址。做位址轉換的設備${nat.some((x) => !ftpAlg(x.dev)) ? `（${nat.filter((x) => !ftpAlg(x.dev)).map((x) => x.dev.name).join('、')}）` : ''}看不懂 FTP，沒有把指令裡的位址一起改掉 —— 改用被動模式（passive）` };
  }
  return { ok: true, lines, port, req, target: conn.seen, via: epsv ? 'EPRT' : 'PORT', ...(alg ? { alg: nat.filter((x) => ftpAlg(x.dev)).map((x) => x.dev.name) } : {}) };
}
/** EPRT |1|位址|埠| 或 PORT h1,h2,h3,h4,p1,p2 裡寫的位址；看不懂就是 null */
function addrIn(req) {
  if (req.startsWith('EPRT ')) { const p = req.slice(5).split('|'); return p[1] === '1' ? parseIp(p[2] || '') : p[1] === '2' ? parseIp6(p[2] || '') : null; }
  if (req.startsWith('PORT ')) { const p = req.slice(5).split(','); return p.length === 6 ? parseIp(p.slice(0, 4).join('.')) : null; }
  return null;
}
/** LPRT 的寫法：位址家族 6、16 個位元組的位址、2 個位元組的埠（RFC 1639） */
function lprt(ip, port) {
  const b = [];
  for (let k = 15; k >= 0; k--) b.push(Number((ip >> BigInt(k * 8)) & 255n));
  return `LPRT 6,16,${b.join(',')},2,${port >> 8},${port & 255}`;
}
/** 主動模式的資料連線：伺服器從 20 埠連回用戶端。extra：重送的 SYN。回傳 { ok, res, data } 或 { ok: false, res, reason } */
export function ftpActiveConnect(state, conn, pt, extra) {
  const cid = newCid(state);
  const res = conn.v6 ? transact6(state, conn.to, pt.target, { proto: 'tcp', src: conn.back.src, sport: 20, dport: pt.port, keep: cid, rel6: { rev: true }, ...(extra || {}) })
    : transact(state, conn.to, { proto: 'tcp', srcIp: conn.back.src, sport: 20, dst: pt.target, dport: pt.port, keep: cid, rel: { ctl: conn.cid, rev: true }, ...(extra || {}) });
  if (!res.ok) return { ok: false, res, reason: res.reason };
  if (res.responder !== conn.from) { closeFlow(state, cid, { from: conn.to, to: res.responder, src: res.srcIp, sport: 20, dst: pt.target, dport: pt.port }); return { ok: false, res: { ...res, ok: false }, reason: `伺服器連到的是 ${state.devices[res.responder].name}，不是用戶端` }; }
  return { ok: true, res, data: { cid, init: conn.to, peer: conn.from, src: res.srcIp, sport: 20, dst: pt.target, dport: pt.port, back: res.back, via: pt.via, active: true, ...(res.clamp ? { clamp: res.clamp } : {}), ...(res.mss6 ? { mss6: res.mss6 } : {}) } };
}
/** 主動模式：指令被伺服器拒絕（550…）或不等了，用戶端把自己開的那個埠收掉 */
export function ftpPortDrop(state, conn, pt) { listenDrop(state, conn.from, pt.port); }
/** 主動模式下伺服器連不回來：它回 425，用戶端把自己開的那個埠收掉 */
export function ftpActiveFail(state, conn, pt) {
  listenDrop(state, conn.from, pt.port);
  if (conn.dead) return gone(conn);
  conn.last = state.clock || 0;
  const rsp = '425 Failed to establish connection.', t = tell(state, conn, rsp);
  return t.ok ? { ok: false, lines: [rsp] } : gone(conn, t);
}

const dataEnds = (d) => ({ from: d.init, to: d.peer, src: d.src, sport: d.sport, dst: d.dst, dport: d.dport, back: d.back });
/** 資料連線結束：送資料的那一端送完就關。initFirst：先關的是不是發起連線的那一台；sent / got：發起的那一台送了 / 收了多少位元組 */
function dataClose(state, data, initFirst, sent = 0, got = 0) {
  closeFlow(state, data.cid, { ...dataEnds(data), peerFirst: !initFirst, sent, got });
  listenDrop(state, data.peer, data.dport); // 臨時開的那個埠到這裡才收掉：連線還在的時候，送到那個埠的封包都要有人收
}

/**
 * 把指令送過去（LIST / NLST / RETR / STOR）。伺服器先看這個指令做不做得了：做不了就直接回錯誤（被動模式下已經連好的資料連線由用戶端關掉）。
 * o = { cmd, path, file（STOR：本機的檔案） }；m = { data（被動模式：已經連好的資料連線） }
 * 回傳 { ok, lines: [], name（伺服器上的檔名）, file（RETR：那個檔案） } 或 { ok: false, lines: [錯誤的回應], reason }
 */
export function ftpCommand(state, conn, o, m = {}) {
  if (gate(state, conn)) return gone(conn);
  const srv = srvOf(state, conn), files = (srv.files ||= {}), list = o.cmd === 'LIST' || o.cmd === 'NLST';
  const req = [o.cmd, o.opts, o.path].filter(Boolean).join(' '); // ls -la：選項原樣送過去（LIST -la）
  const fail = (rsp, reason = '') => {
    const s = say(state, conn, req, rsp);
    if (m.data) dataClose(state, m.data, true);
    return s.ok ? { ok: false, lines: [rsp], reason } : gone(conn, s);
  };
  if (!conn.authed) return fail(NOLOGIN);
  let name = '', key = '', file = null;
  if (!list) {
    const loc = locOf(srv, conn, o.path), had = loc && loc.name ? files[loc.name] : null, here = childrenOf(files, dirsOf(srv), conn.cwd || '').files;
    // 公開的伺服器：/upload 裡的檔案 anonymous 讀不到（600、anon_world_readable_only=YES）；上傳只能放進 /upload，同名的不能蓋
    if (conn.anon && o.cmd === 'RETR' && loc && loc.name && inWo(srv, parentOf(loc.name))) return fail('550 Failed to open file.', `${srv.name} 的 /upload 只能寫：傳上去的檔案是 600（vsftpd 的 anon_umask 077），anon_world_readable_only=YES 的 anonymous 讀不到 —— 自己傳的也抓不回來`);
    if (conn.anon && o.cmd === 'STOR') {
      if (!loc || !loc.name || !inWo(srv, parentOf(loc.name))) return fail('553 Could not create file.', `${srv.name} 只有 /upload 收得下檔案：其他目錄是 root 的，anonymous（伺服器上的 ftp 帳號）寫不進去。要傳的話放進 /upload/<檔名>`);
      if (had) return fail('553 Could not create file.', `/upload 裡已經有 ${baseOf(loc.name)} 了：anonymous 不能蓋掉已經在的檔案（anon_other_write_enable=NO，vsftpd 用 O_EXCL 開檔）。換個名字再傳`);
    }
    if (o.cmd === 'RETR' && (!had || had.kind === 'dir')) return fail('550 Failed to open file.', loc && loc.dir ? `${o.path} 是目錄，不是檔案（ftp 的 get 一次抓一個檔案）` : `${srv.name} 的 ${cwdOf(conn)} 底下沒有 ${o.path} 這個檔案（${someNames(here)}）`);
    if (o.cmd === 'STOR' && (!loc || !loc.name)) return fail('553 Could not create file.', loc ? `${o.path} 是目錄：要放進去的話寫 put <檔名> ${o.path.replace(/\/+$/, '')}/<檔名>` : `${srv.name} 上沒有 ${o.path} 的上一層目錄（先 mkdir）`);
    // name：照打的寫法（150 的那一行）；key：伺服器上的路徑（相對於登入目錄）
    name = o.path; key = loc.name; file = o.cmd === 'RETR' ? had : null;
  }
  const s = say(state, conn, req, null);
  if (!s.ok) { if (m.data) dataClose(state, m.data, true); return gone(conn, s); }
  return { ok: true, lines: [], name, key, file };
}

/**
 * 資料連線好了：伺服器回 150，資料開始傳。目錄清單是一個小封包；檔案是裝滿的資料區段（設了 DF：MTU 的問題到這裡才出現）。
 * c 是 ftpCommand 的結果。回傳 { ok, lines: ['150 …'], rows（清單的每一行）, secs, bytes, rate, file（RETR 到的檔案）, name, where, up }
 * 或 { ok: false, lines, reason }（425 Security）、{ ok: false, stall: true, lines, res, reason }（資料過不去：傳輸卡住）
 */
export function ftpTransfer(state, conn, data, o, c) {
  const list = o.cmd === 'LIST' || o.cmd === 'NLST', up = o.cmd === 'STOR';
  conn.last = state.clock || 0;
  // 被動模式：連進來的要是控制連線的那個來源位址（pasv_promiscuous=NO）—— NAT 的位址池替兩條連線挑了不同的位址就會這樣
  if (!data.active && data.seen !== conn.seen) {
    const rsp = '425 Security: Bad IP connecting.', t = tell(state, conn, rsp);
    dataClose(state, data, false);
    return t.ok ? { ok: false, lines: [rsp], reason: `資料連線到了伺服器那裡，來源是 ${ftpAddr(data.seen)}，控制連線的來源卻是 ${ftpAddr(conn.seen)}：路上的 NAT 替兩條連線挑了不同的位址，vsftpd 不收（怕有人搶別人的資料連線）` } : gone(conn, t);
  }
  const mark = { ftpd: { cmd: list ? o.cmd : `${o.cmd} ${c.name}`, via: data.via } };
  const flow = { cid: data.cid, from: data.init, to: data.peer, src: data.src, sport: data.sport, dst: data.dst, dport: data.dport, back: data.back, clamp: data.clamp, ...(data.mss6 ? { mss6: data.mss6 } : {}), mark, bytes: !list && (up ? o.file : c.file) ? (up ? o.file : c.file).size || 0 : 0 };
  if (list) {
    const hello = '150 Here comes the directory listing.', t = tell(state, conn, hello);
    if (!t.ok) { dataClose(state, data, !data.active); return gone(conn, t); }
    // 只能寫的目錄：vsftpd 照樣開了資料連線、回了 150，打不開目錄就什麼都不送，最後回 226 Transfer done (but failed to open directory).
    const got = listRows(state, conn, o.path, o.cmd === 'NLST', /a/.test(o.opts || '')), rows = (got || []).map((r) => (o.cmd === 'NLST' ? r.name : r.line)), bytes = rows.reduce((a, l) => a + l.length + 2, 0);
    let res = null;
    if (rows.length) {
      const d = { kind: 'ftpdata', text: rows.join('\n'), cmd: o.cmd, via: data.via };
      const one = { seq: 1, ackno: 1 }, acked = { seq: 1, ackno: 1 + bytes };
      res = data.active ? flowSend(state, data.init, { ...flow, data: d, echo: null, tcp: one, rtcp: acked }) : flowPush(state, { ...flow, data: d, tcp: one, atcp: acked });
      if (!res.ok) return { ok: false, stall: true, lines: [hello], res, reason: res.reason, bytes: 0 };
    }
    return { ok: true, lines: [hello], rows, bytes, secs: 0, res, list: true, ...(got ? {} : { noread: true, note: `${srvOf(state, conn).name} 的這個目錄是 drwx-wx-wx：anonymous 寫得進去、列不出來。vsftpd 打不開它，照樣回 226（但寫著 failed to open directory）` }) };
  }
  const file = up ? o.file : c.file, bytes = file.size || 0;
  // vsftpd 的預設（ascii_download_enable=NO）：就算用戶端設了 TYPE A，檔案還是原樣送，這裡也照實說 BINARY
  const hello = up ? '150 Ok to send data.' : `150 Opening BINARY mode data connection for ${c.name} (${bytes} bytes).`;
  const t = tell(state, conn, hello);
  if (!t.ok) { dataClose(state, data, up !== !!data.active); return gone(conn, t); }
  // 資料是誰送的：下載是伺服器，上傳是用戶端。發起資料連線的那一台：被動模式是用戶端，主動模式是伺服器
  const initSends = up !== !!data.active;
  if (!bytes) return { ok: true, lines: [hello], res: null, secs: 0, bytes: 0, rate: 0, file: up ? null : clone(file), name: c.name, key: c.key, where: '', up, initSends };
  const b = flowBulk(state, data.init, flow, initSends);
  if (!b.ok) return { ok: false, stall: true, lines: [hello], res: b, reason: b.reason, name: c.name, bytes, up };
  const m = throughput(state, b.hops, b.mss, !initSends);
  // o.cap：收檔案的那一端寫得多快（網路設備的 flash 比線路慢）
  const secs = Math.max(0.02, bytes / Math.min(((Math.max(0.05, m.mbps) * 1e6) / 8) * 0.92, o.cap > 0 ? o.cap : Infinity));
  onBulk(state, initSends ? b.hops : b.hops.filter((h) => h.reply).map((h) => ({ ...h, reply: false })), (bytes * 8) / secs / 1e6, secs, m.retr);
  return { ok: true, lines: [hello], res: b, secs, bytes, rate: Math.round(bytes / secs), file: up ? null : clone(file), name: c.name, key: c.key, where: m.where, up, initSends };
}

/**
 * 傳完了（時鐘已經走過傳輸花的時間）：送資料的那一端關掉資料連線，伺服器在控制連線上回 226；下載完 tnftp 再問一下檔案的修改時間（MDTM）。
 * 資料連線這段時間一直有封包，控制連線卻是閒著的 —— 檔案很大、路上的防火牆 / NAT 的閒置時間又短的話，226 會回不來（gone: 'lost'，檔案其實已經傳完）。
 * x 是 ftpTransfer 的結果。回傳 { ok, lines: ['226 …'] }
 */
export function ftpFinish(state, conn, data, o, x) {
  const srv = srvOf(state, conn), list = o.cmd === 'LIST' || o.cmd === 'NLST', up = o.cmd === 'STOR', now = state.clock || 0;
  for (const tbl of Object.values(state.dyn.ct || {})) for (const e of tbl) if (e.cid === data.cid) e.t = now;
  const initSends = list ? !!data.active : x.initSends, bytes = x.bytes || 0;
  dataClose(state, data, initSends, initSends ? bytes : 0, initSends ? 0 : bytes);
  if (up && srv) (srv.files ||= {})[x.key || x.name] = { ...clone(o.file), t: now, mode: MODE_FTP };
  conn.last = now;
  const rsp = list ? (x.noread ? '226 Transfer done (but failed to open directory).' : '226 Directory send OK.') : '226 Transfer complete.', t = tell(state, conn, rsp);
  if (!t.ok) return { ...gone(conn, t), done: true };
  // tnftp 的 preserve（預設開著）：每抓完一個檔案就問一次修改時間，binary 或 ascii 都一樣；關掉的話不問（noMdtm）
  if (o.cmd === 'RETR' && !o.noMdtm) ftpSimple(state, conn, 'MDTM', o.path);
  return { ok: true, lines: [rsp] };
}

/** 傳到一半卡住，使用者按了 Ctrl+C：用戶端把資料連線關了，伺服器回 426。回傳 { lines } */
export function ftpDataAbort(state, conn, data, o) {
  dataClose(state, data, !data.active);
  if (gate(state, conn)) return gone(conn);
  const rsp = o.cmd === 'STOR' ? '426 Failure reading network stream.' : '426 Failure writing network stream.', t = tell(state, conn, rsp);
  return t.ok ? { ok: false, lines: [rsp] } : gone(conn, t);
}

// ───────────────────────── 網路設備的 copy ftp://… ─────────────────────────

/** 網路設備連不上的時候等多久才放棄（IOS 的 ip tcp synwait-time 預設 30 秒） */
export const FTP_DEV_WAIT = 30;
/** 這 30 秒裡 SYN 在第幾秒重送：IOS 從 2 秒開始加倍（隔 2、4、8 秒 → 第 2、6、14 秒）；FortiOS 的核心是 Linux（第 1、3、7、15 秒） */
export const FTP_DEV_RETX = [2, 6, 14], FTP_LINUX_RETX = [1, 3, 7, 15];

/** 時鐘暫時撥到 dt 秒之後做一件事：擷取裡的時間就是那一刻。模擬時鐘本身不動（由呼叫的人照 secs 去走）。bag：同一趟共用的 state.dyn.replay */
function later(state, dt, fn, bag) {
  if (!(dt > 0)) return fn();
  const now = state.clock || 0, keep = state.dyn.replay;
  state.clock = now + dt; state.dyn.replay = bag || {};
  try { return fn(); } finally { state.clock = now; if (keep) state.dyn.replay = keep; else delete state.dyn.replay; }
}

/**
 * 網路設備當 FTP 用戶端（IOS / NX-OS 的 copy ftp://…、FortiGate 的 execute backup / restore … ftp）：整段一次做完 ——
 * 連線、USER / PASS、TYPE I、開資料連線（設備的用戶端只會舊的 PASV / PORT）、SIZE（下載）、RETR / STOR、226、QUIT，和主機的 ftp 走的是同一套封包。
 * o = { server, file, dir: 'get' | 'put', user, pass, put（要上傳的檔案）, active（主動模式：IOS 的 no ip ftp passive）,
 *       cap（下載：這台設備的 flash 寫得多快，位元組 / 秒）, retx（SYN 沒有回答的時候第幾秒重送，預設是 IOS 的）, spec（來源介面與 VRF：多帶給 transact 的欄位） }
 * 回傳 { ok, res（追蹤紀錄與動畫用：控制連線、資料連線、資料的紀錄接在一起）, lines（控制連線上的對話：'---> USER x'、'230 …'，debug ip ftp 印的就是這些）, srv,
 *        secs（從頭到尾花了多久：等重送、等伺服器放棄、傳檔案） }
 *   成功：{ bytes, rate, file, where, note（檔案傳完了但 226 回不來） }
 *   失敗：{ stage: 'connect' | 'login' | 'data' | 'file' | 'stall' | 'lost', reason, hang（對方沒有回答：等到逾時） }
 * 模擬時鐘不在這裡走（呼叫的人照 secs 去走）。等的那段時間裡的封包 —— 重送的 SYN、伺服器放棄之後的 425、傳完之後的 226 與 QUIT ——
 * 擷取裡的時間是它們真正送出去的那一刻；這一趟裡網路不會變，所以重送的 SYN 通常和第一個是一樣的下場（除非第一次的 ICMP 錯誤訊息被速率限制擋掉）
 */
export function ftpCopy(state, fromId, o) {
  const talk = [], up = o.dir === 'put', spec = o.spec || {}, retx = o.retx || FTP_DEV_RETX, bag = {};
  let off = 0; // 到現在過了幾秒
  const at = (fn) => later(state, off, fn, bag);
  const heard = (req, r) => { talk.push(`---> ${req}`); if (r && r.lines) talk.push(...r.lines.map((l) => String(l).split('\n')[0])); return r; };
  /** SYN 沒有回答：照時間表重送（同一個來源埠），到 giveUp 秒放棄。off 走到「有了結果」或放棄的那一秒。回傳 { r（最後一次的結果）, hang, n（重送了幾次） } */
  const wait = (first, who, times, giveUp, again) => {
    const t0 = off;
    let r = first, n = 0;
    while (!r.ok && connHangs(r.res, who) && n < times.length && times[n] < giveUp) {
      const prev = r.res;
      off = t0 + times[n++];
      r = at(() => again({ sport: first.res.sport, retx: n, ...(prev.phase === 'reply' && (!prev.rstLost || prev.saLost) ? { retxBack: true } : {}) }));
    }
    const hang = !r.ok && connHangs(r.res, who);
    if (hang) off = t0 + giveUp;
    return { r, hang, n };
  };
  const tried = (w, times, who) => (w.hang && w.n ? `。${who}在第 ${times.slice(0, w.n).join('、')} 秒重送了 SYN，一樣沒有回答` : '');
  let open = ftpOpen(state, fromId, o.server, spec);
  if (!open.ok) {
    // 交握完成了，歡迎訊息（220）卻回不來：不是 SYN 的問題，設備就是一直等
    if (open.mute) return { ok: false, stage: 'connect', reason: open.reason, res: open.res, lines: talk, hang: true, secs: FTP_DEV_WAIT };
    const first = open, w = wait(open, fromId, retx, FTP_DEV_WAIT, (x) => ftpOpen(state, fromId, o.server, { ...spec, ...x }));
    if (!w.r.ok) return { ok: false, stage: 'connect', reason: `${w.r.reason}${tried(w, retx, state.devices[fromId].name)}`, res: w.hang ? first.res : w.r.res, lines: talk, hang: w.hang, secs: off };
    open = w.r;
  }
  const conn = open.conn, srv = srvOf(state, conn), me = state.devices[fromId];
  talk.push(...open.lines);
  const log = [...open.res.log], hops = [...open.res.hops];
  const add = (r) => { if (r && r.log) { log.push(...r.log); hops.push(...(r.hops || [])); } };
  const note = (text) => log.push({ dev: fromId, kind: 'info', text });
  const res = (r, reason) => ({ ...open.res, ...(reason ? { ok: false, reason, failDev: (r && r.failDev) || undefined, phase: (r && r.phase) || 'request' } : {}), log, hops });
  const fail = (stage, reason, r, extra = {}) => {
    if (!conn.dead) heard('QUIT', at(() => ftpQuit(state, conn)));
    return { ok: false, stage, reason, res: res(r, reason), lines: talk, srv, hang: false, ...extra, secs: off };
  };
  const lost = (r) => { off += FTP_DEV_WAIT; return fail('lost', `控制連線（TCP 21）中途斷了：${r.reason || conn.why || '伺服器把連線關了'}`, r.res, { hang: true }); };
  // 登入
  const u = heard(`USER ${o.user}`, at(() => ftpUser(state, conn, o.user)));
  if (u.gone) return lost(u);
  if (!u.ok) return fail('login', u.reason || `${srv.name} 不收 ${o.user} 這個帳號`, null, u.anonOnly ? { anonOnly: true } : {});
  const p = heard(`PASS ${o.pass}`, at(() => ftpPass(state, conn, o.pass)));
  if (p.gone) return lost(p);
  if (!p.ok) {
    off += p.delay || 0;
    // NX-OS 的用戶端登入失敗之後還是照樣送 TYPE、PASV 與 RETR / STOR（vsftpd 每一個都回 530 Please login with USER and PASS.）
    if (o.afterFail && !conn.dead) {
      for (const [req, fn] of [['TYPE I', () => ftpSimple(state, conn, 'TYPE', 'I')], [conn.v6 ? 'EPSV' : 'PASV', () => ftpPasv(state, conn, !!conn.v6)], [`${up ? 'STOR' : 'RETR'} ${o.file}`, () => ftpSimple(state, conn, up ? 'STOR' : 'RETR', o.file)]]) {
        if (heard(req, at(fn)).gone) break;
      }
    }
    return fail('login', p.reason);
  }
  const t = heard('TYPE I', at(() => ftpSimple(state, conn, 'TYPE', 'I')));
  if (t.gone) return lost(t);
  note(`FTP 的控制連線（TCP 21）：USER ${o.user}、PASS、TYPE I 都是明文（封包擷取裡看得到）。接著另外開一條資料連線（${o.active ? '主動模式：伺服器從 20 埠連回來' : '被動模式：這台設備連到伺服器說的那個埠'}）`);
  const op = { cmd: up ? 'STOR' : 'RETR', path: o.file, file: o.put, type: 'I', cap: o.cap, noMdtm: true };
  const size = () => (up ? null : heard(`SIZE ${o.file}`, at(() => ftpSimple(state, conn, 'SIZE', o.file))));
  let data = null, cm = null;
  if (!o.active) {
    // 被動模式（IOS 的預設：ip ftp passive）
    // IPv6 的伺服器：PASV 裡寫不下 IPv6 的位址，IOS 改送 EPSV（主動模式是 EPRT）
    const pv = heard(conn.v6 ? 'EPSV' : 'PASV', at(() => ftpPasv(state, conn, !!conn.v6)));
    if (pv.gone) return lost(pv);
    let dc = at(() => ftpPasvConnect(state, conn, pv, spec));
    add(dc.res);
    if (!dc.ok) {
      const w = wait(dc, fromId, retx, FTP_DEV_WAIT, (x) => ftpPasvConnect(state, conn, pv, { ...spec, ...x }));
      dc = w.r;
      if (!dc.ok) {
        ftpPasvDrop(state, conn, pv);
        if (w.hang) note(`資料連線的 SYN 沒有回答：等了 ${FTP_DEV_WAIT} 秒（重送 ${w.n} 次）才放棄`);
        return fail('data', `控制連線（TCP 21）通了、也登入了，另外開的資料連線卻連不上 ${srv.name} 臨時開的 ${pv.port} 埠${pv.priv ? `（它在 227 裡寫的位址是 ${fmtIp(pv.ip)}）` : ''}：${dc.reason}${tried(w, retx, me.name)}`, dc.res, { hang: w.hang, passive: true });
      }
    }
    data = dc.data;
    const sz = size();
    if (sz && sz.gone) return lost(sz);
    cm = at(() => ftpCommand(state, conn, op, { data }));
    talk.push(`---> ${op.cmd} ${o.file}`);
    if (cm.gone) return lost(cm);
    if (!cm.ok) { talk.push(...cm.lines); return fail('file', cm.reason, null, { code: +cm.lines[0].slice(0, 3) }); }
  } else {
    // 主動模式（no ip ftp passive）
    const pt = at(() => ftpPort(state, conn, !!conn.v6));
    if (pt.gone) return lost(pt);
    heard(pt.req || 'PORT', pt);
    if (!pt.ok) return fail('data', pt.reason || `${srv.name} 不收 PORT 指令`, null, { passive: false });
    const sz = size();
    if (sz && sz.gone) { ftpPortDrop(state, conn, pt); return lost(sz); }
    cm = at(() => ftpCommand(state, conn, op, {}));
    talk.push(`---> ${op.cmd} ${o.file}`);
    if (cm.gone) { ftpPortDrop(state, conn, pt); return lost(cm); }
    if (!cm.ok) { ftpPortDrop(state, conn, pt); talk.push(...cm.lines); return fail('file', cm.reason, null, { code: +cm.lines[0].slice(0, 3) }); }
    let ac = at(() => ftpActiveConnect(state, conn, pt));
    add(ac.res);
    if (!ac.ok) {
      // 伺服器（Linux）的核心重送 SYN，vsftpd 等到 connect_timeout（60 秒）才放棄、回 425
      const w = wait(ac, conn.to, FTP_ACTIVE_RETX, FTP_WAIT, (x) => ftpActiveConnect(state, conn, pt, x));
      ac = w.r;
      if (!ac.ok) {
        if (w.hang) note(`伺服器連回來的 SYN 沒有回答：它等了 ${FTP_WAIT} 秒（重送 ${w.n} 次）才放棄，回 425`);
        const f = at(() => ftpActiveFail(state, conn, pt));
        if (f.lines) talk.push(...f.lines);
        return fail('data', `控制連線（TCP 21）通了、也登入了，${srv.name} 卻連不回 ${me.name} 的 ${pt.port} 埠（主動模式：資料連線是伺服器從 20 埠連過來）：${ac.reason}${tried(w, FTP_ACTIVE_RETX, srv.name)}`, ac.res, { hang: w.hang, passive: false });
      }
    }
    data = ac.data;
  }
  const xf = at(() => ftpTransfer(state, conn, data, op, cm));
  if (xf.gone) return lost(xf);
  talk.push(...xf.lines);
  add(xf.res);
  if (!xf.ok) {
    if (!xf.stall) return fail('data', xf.reason, null, { passive: !o.active });
    // 資料過不去：兩邊的 TCP 一直重送，等不到就放棄
    off += FTP_WAIT;
    const ab = at(() => ftpDataAbort(state, conn, data, op));
    if (ab.lines) talk.push(...ab.lines);
    return fail('stall', `登入、指令、資料連線都沒問題（那些封包都很小），卡住的是裝滿的資料封包：${xf.reason}`, xf.res, { hang: true });
  }
  // 傳完了：226 與 QUIT 是傳完的那一刻送的
  off += xf.secs;
  const fin = at(() => ftpFinish(state, conn, data, op, xf));
  if (fin.lines) talk.push(...fin.lines);
  if (!conn.dead) heard('QUIT', at(() => ftpQuit(state, conn)));
  note('FTP 的資料連線傳完就關（FIN），伺服器在控制連線上回 226，設備再送 QUIT：這幾個封包不播動畫，封包擷取裡看得到');
  return { ok: true, res: res(), lines: talk, srv, secs: off, bytes: xf.bytes, rate: xf.rate, file: xf.file, where: xf.where,
    ...(fin.gone ? { note: `檔案傳完了，伺服器的 226 卻回不來：${fin.reason || '控制連線已經不通'}` } : {}) };
}

// ───────────────────────── 畫面上的格式（tnftp） ─────────────────────────

const SUF = ['', 'KiB', 'MiB', 'GiB', 'TiB'];
/** 大小、速率的寫法（progressbar.c）：大小到 100000 才換單位（1024 KiB），速率最小的單位是 KiB/s */
const rateOf = (bps) => { let b = Math.max(0, Math.round(bps)), j = 1; for (; b >= 1024000 && j < SUF.length - 1; j++) b = Math.floor(b / 1024); return `${Math.floor(b / 1024)}.${two(Math.floor(((b % 1024) * 100) / 1024))} ${SUF[j].slice(0, 2)}B/s`; };
/**
 * tnftp 的進度列，傳完之後留在畫面上的樣子：100% |*****|  大小  速率  00:00 ETA。
 * cols：終端機一行幾個字（量不出來就當 80；星號那一段是寬度減 45）；stalled：卡住不動（0%、- stalled -）
 */
export function ftpMeter(bytes, rate, cols = 0, stalled = false) {
  const bar = Math.min(cols > 0 ? cols : 80, 200) - 45, stars = stalled ? 0 : Math.max(0, bar);
  let ab = stalled ? 0 : Math.max(0, Math.round(bytes)), i = 0;
  for (; ab >= 100000 && i < SUF.length - 1; i++) ab = Math.floor(ab / 1024);
  // 終端機太窄、放不下星號那一段的時候，tnftp 整段不畫（連兩邊的 | 都沒有）
  return `${stalled ? '  0' : '100'}% ${bar > 0 ? `|${'*'.repeat(stars)}${' '.repeat(bar - stars)}|` : ''} ${String(ab).padStart(5)} ${SUF[i].padEnd(3)}  ${rateOf(stalled ? 0 : rate).padStart(12)} ${stalled ? ' - stalled -' : '   00:00 ETA'}`;
}
/** 傳完之後的那一行：1523 bytes received in 00:00 (1.38 MiB/s) */
export function ftpSummary(bytes, secs, up) {
  const t = Math.max(0, Math.floor(secs)), hh = Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60), ss = t % 60;
  return `${bytes} byte${bytes === 1 ? '' : 's'} ${up ? 'sent' : 'received'} in ${hh ? `${String(hh).padStart(2)}:` : ''}${two(mm)}:${two(ss)} (${rateOf(bytes / Math.max(secs, 0.001))})`;
}
