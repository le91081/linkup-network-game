// 主機終端機的檔案傳輸：scp、sftp、tftp、ftp（ftp 在 ui/term-ftp.js），以及家目錄裡的檔案（ls、cat、head、tail、rm、mv、cp、md5sum、dd）。
// 引擎在 engine/hostxfer.js；這裡只管指令怎麼打、畫面上印什麼 —— 照 Ubuntu 24.04 的版本（OpenSSH 9.6、tftp-hpa 5.2）
import { fmtIp } from '../engine/ip.js';
import { connErrno, CONN_ERR } from '../engine/sim.js';
import { remoteLogin, remoteClose, remoteBusy, remoteSend, sshMethods, hostKey } from '../engine/remote.js';
import { md5Of } from '../engine/files.js';
import {
  HOME_DIRS, HIDDEN_DIRS, homeFiles, homePath, homePut, isBuiltin, meterLine, fileStamp, humanSize,
  sshOpen, sshGate, sshList, sshRemove, sshXfer, fgScpDone, remoteHome, hostTftp, tftpHangs, tftpSchedule, TFTP_REXMT, TFTP_TIMEOUT,
} from '../engine/hostxfer.js';
import { privLines } from '../engine/sshkeys.js';
import { ftpTool, FTP_HELP } from './term-ftp.js';
import { sshKeyTool, sshAuthOpts } from './term-sshkey.js';

export const XFER_CMDS = new Set(['scp', 'sftp', 'tftp', 'ftp', 'ssh-keygen', 'ssh-copy-id']);
const HOME_CMDS = new Set(['ls', 'cat', 'head', 'tail', 'less', 'more', 'rm', 'mv', 'cp', 'md5sum', 'dd', 'fold']);
export const XFER_HELP = [
  '  ssh-keygen                  做一把 SSH 金鑰（~/.ssh/id_ed25519 和 .pub）；-t rsa -b 2048 做 RSA 的；-l -f <檔案> 看指紋',
  '  ssh-copy-id <帳號>@<IP>      把公鑰裝到 Linux 伺服器的 authorized_keys：之後 scp / sftp 不用打密碼',
  '  scp <帳號>@<IP>:<檔名> .     用 SSH 把檔案抓回來（反過來寫是上傳：scp <檔名> <帳號>@<IP>:）；連 Cisco IOS 要加 -O',
  '  sftp <帳號>@<IP>            互動式的 SFTP：ls、get、put、rm、pwd、bye',
  '  tftp <IP> -c get <檔名>     TFTP（不用帳號密碼）；不加 -c 是互動式：get、put、status、verbose、quit',
  FTP_HELP,
  '  ls [-l]、cat、head、rm、mv、cp、md5sum <檔名>   家目錄裡的檔案；dd if=/dev/zero of=test.bin bs=1M count=100 做一個測試用的檔案',
];
const SFTP_HELP = [
  'Available commands:',
  'bye                                Quit sftp',
  'cd path                            Change remote directory to \'path\'',
  'get remote [local]                 Download file',
  'help                               Display this help text',
  'lls [ls-options [path]]            Display local directory listing',
  'lpwd                               Print local working directory',
  'ls [-l] [path]                     Display remote directory listing',
  'put local [remote]                 Upload file',
  'pwd                                Display remote working directory',
  'quit                               Quit sftp',
  'rm path                            Delete remote file',
  'version                            Show SFTP version',
  '?                                  Synonym for help',
];
const SFTP_MORE = new Set(['chgrp', 'chmod', 'chown', 'copy', 'cp', 'df', 'lcd', 'lmkdir', 'ln', 'lumask', 'mkdir', 'mget', 'mput', 'progress', 'reget', 'rename', 'reput', 'rmdir', 'symlink']);
const TFTP_HELP = [
  'Commands may be abbreviated.  Commands are:',
  '',
  'connect \tconnect to remote tftp',
  'mode    \tset file transfer mode',
  'put     \tsend file',
  'get     \treceive file',
  'quit    \texit tftp',
  'verbose \ttoggle verbose mode',
  'trace   \ttoggle packet tracing',
  'status  \tshow current status',
  'binary  \tset mode to octet',
  'ascii   \tset mode to netascii',
  'rexmt   \tset per-packet transmission timeout',
  'timeout \tset total retransmission timeout',
  '?       \tprint help information',
  'help    \tprint help information',
];

/** 選項後面跟著值的那幾個（值不是路徑）：跳過去 */
const SSH_VAL_OPTS = new Set(['-i', '-c', '-l', '-F', '-J', '-S', '-D', '-B', '-b', '-R', '-X']);
/** [帳號@]主機:路徑 —— scp 的遠端寫法（冒號前面不能有斜線，不然就是本機的路徑） */
const remoteSpec = (s, user) => { const m = String(s).match(/^(?:([^@:/\s]+)@)?([^@:/\s]+):(.*)$/); return m ? { user: m[1] || user, host: m[2], path: m[3] } : null; };
const baseName = (p) => String(p).split('/').filter(Boolean).pop() || '';

/**
 * env = { app, dev（() => 這台電腦）, st（() => 狀態）, print, commit, resolve, waitConn, cols, unrHint, USER, RESET_NOTE }
 * 回傳 { isHome, home, cmd, input, active, secret, prompt, ctrlC, wait, names }
 */
export function xferTools(env) {
  const { app, print, st, USER } = env;
  const dev = () => env.dev();
  const hint = (t) => { if (t) print('  ↳ ' + t, 'hint'); };
  const sess = () => (app.xfer ||= {})[dev().id] || null;
  /** 開始一段要等使用者輸入的對話（密碼、sftp>、tftp>）；x.wait 在它結束的時候才完成（a && b 靠它等） */
  const begin = (x) => { (app.xfer ||= {})[dev().id] = x; x.wait = new Promise((ok) => { x.done = ok; }); return x; };
  const end = (x) => { if ((app.xfer || {})[dev().id] === x) delete app.xfer[dev().id]; if (x && x.done) { const f = x.done; x.done = null; f(); } };
  /** 傳檔案花掉的時間：模擬時鐘跟著走（這段時間這條連線不算閒置） */
  const spend = (secs, conn) => {
    const t = Math.round(secs);
    if (t < 1) return;
    if (conn) remoteBusy(st(), conn, true);
    app.tick(t);
    if (conn) remoteBusy(st(), conn, false);
  };
  const meter = (name, r) => print(meterLine(name, r.bytes, r.rate, r.secs, env.cols()), 'pre');
  const ftp = ftpTool(env, { begin, end, sess, hint, spend });
  const keyt = sshKeyTool(env, { begin, end, sess, hint });
  const ownTool = (x) => (x.tool === 'keygen' || x.tool === 'copyid' ? keyt : null);

  // ───────────────────────── 家目錄裡的檔案 ─────────────────────────

  const special = () => { const d = dev(); return !!(d.git || d.tf || d.ansible || d.py); };
  /** 指令後面的路徑（拿掉選項；head / tail 的 -n 5 連數字一起拿掉） */
  const pathsOf = (c, args) => {
    const out = [];
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (((c === 'head' || c === 'tail') && a === '-n') || (c === 'fold' && a === '-w')) { k++; continue; }
      if (a.startsWith('-') && a.length > 1) continue;
      out.push(a);
    }
    return out;
  };
  const ddArgs = (args) => Object.fromEntries(args.filter((a) => a.includes('=')).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]));
  /** 這一行是不是在動家目錄裡的檔案。自動化的控制主機（git / terraform / ansible / python）有自己的工作目錄：指到家目錄裡真的有的檔案才算 */
  const isHome = (c, args) => {
    if (!HOME_CMDS.has(c)) return false;
    if (c === 'dd') { const of = ddArgs(args).of; return !!of && homePath(USER, of).ok; }
    const ps = pathsOf(c, args);
    if (ps.some((p) => !homePath(USER, p).ok && homePath(USER, p).why === 'outside')) return false; // /etc/… 之類家目錄以外的：別的指令處理
    if (c === 'ls') return !special();
    if (!special()) return true;
    const files = homeFiles(dev());
    return ps.some((p) => { const h = homePath(USER, p); return h.ok && h.name && !!files[h.key]; });
  };
  /** ~/.ssh/known_hosts：連過的主機（這個檔案不在 d.home 裡，是這台電腦記得的主機金鑰）。Ubuntu 預設把主機名稱雜湊過再存 */
  const KNOWN = '.ssh/known_hosts';
  const knownLines = () => Object.entries(keyt.known()).map(([ip, fp]) => {
    // 這個指紋現在是哪一台設備的：網路設備的主機金鑰是 RSA，Linux 的伺服器是 ED25519
    const owner = Object.values(st().devices).find((x) => hostKey(x) === fp), rsa = !!(owner && owner.mgmt);
    const b64 = (seed, n) => { let h = 2166136261, o = ''; for (let k = 0; k < n; k++) { for (const ch of seed + k) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); o += 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'[(h >>> 7) % 64]; } return o; };
    return `|1|${b64('s' + ip, 27)}=|${b64('h' + ip, 27)}= ${rsa ? 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC' + b64(fp, 341) : 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI' + b64(fp, 43)}`;
  });
  /** 家目錄裡所有的檔案，加上 known_hosts（有連過主機才有） */
  const allFiles = () => {
    const f = homeFiles(dev()), kl = knownLines();
    return kl.length ? { ...f, [KNOWN]: { size: kl.reduce((a, l) => a + l.length + 1, 0), kind: 'known', lines: kl, t: st().clock || 0 } } : f;
  };
  /** 家目錄（或它底下某個目錄）裡的檔名 */
  const namesIn = (dir) => Object.keys(allFiles()).filter((k) => (dir ? k.startsWith(dir + '/') : !k.includes('/'))).map((k) => (dir ? k.slice(dir.length + 1) : k));
  /** 控制主機的 ls 另外補一行：從別的地方傳回來、放在家目錄裡的檔案 */
  const names = () => Object.keys(dev().home || {}).filter((k) => !k.includes('/')).sort();

  function ls(args) {
    const d = dev(), s = st(), files = allFiles();
    const flags = args.filter((a) => a.startsWith('-')).join(''), long = /l/.test(flags), human = /h/.test(flags), all = /a/.test(flags);
    const ps = pathsOf('ls', args);
    // 私鑰和 known_hosts 只有自己能讀；.ssh 這個目錄也是（權限太鬆的話 ssh 會拒絕用那把私鑰）
    const mode = (name, f) => (f ? (f.kind === 'sshkey' || f.kind === 'known' ? '-rw-------' : f.kind === 'sshpub' ? '-rw-r--r--' : '-rw-rw-r--') : name === '.ssh' ? 'drwx------' : name === '.' ? 'drwxr-x---' : 'drwxr-xr-x');
    // 目錄的時間是裡面最後一次有檔案進出的時間（這裡只有 .ssh 會變：第一次用 ssh / ssh-keygen 的時候才建立）
    const dirTime = (name) => (name === '.ssh' || name === '.' ? Math.max(-1, ...Object.entries(files).filter(([k]) => name === '.' || k.startsWith('.ssh/')).map(([, f]) => f.t ?? -1)) : -1);
    const row = (name, f) => { const own = name === '..' ? 'root' : USER; return `${mode(name, f)} ${f ? 1 : name === '.' ? 6 : name === '..' ? 3 : 2} ${own} ${own} ${(f ? (human ? humanSize(f.size || 0) : String(f.size || 0)) : human ? '4.0K' : '4096').padStart(human ? 5 : 10)} ${fileStamp(s, d, f ? f.t ?? -1 : dirTime(name))} ${name}`; };
    const list = (dir) => {
      // 藏起來的（. 開頭）要加 -a 才列出來；~/.ssh 第一次用 ssh / ssh-keygen 之後才有
      const dirs = dir ? (all ? ['.', '..'] : []) : [...(all ? ['.', '..', ...HIDDEN_DIRS.filter(() => keyt.sshDir())] : []), ...HOME_DIRS], fs = namesIn(dir).sort();
      if (!long) { const every = [...dirs, ...fs].sort(); if (every.length) print(every.join('  '), 'pre'); return; }
      const blocks = dirs.length * 4 + fs.reduce((a, n) => a + Math.max(4, Math.ceil((files[(dir ? dir + '/' : '') + n].size || 0) / 4096) * 4), 0);
      print(`total ${human ? humanSize(blocks * 1024) : blocks}`, 'pre');
      for (const n of [...dirs, ...fs].sort()) print(row(n, dirs.includes(n) ? null : files[(dir ? dir + '/' : '') + n]), 'pre');
    };
    if (!ps.length) { list(''); return; }
    for (const p of ps) {
      const h = homePath(USER, p);
      if (!h.ok || (h.name && !files[h.key]) || (!h.name && HIDDEN_DIRS.includes(h.dir) && !keyt.sshDir())) { print(`ls: cannot access '${p}': No such file or directory`, 'bad'); continue; }
      if (ps.length > 1 && !h.name) print(`${p}:`, 'pre');
      if (!h.name) list(h.dir); else print(long ? row(p, files[h.key]) : p, 'pre');
    }
  }

  /** 家目錄裡的檔案：ls、cat / head / tail、fold、rm、mv、cp、md5sum、dd */
  function home(c, args) {
    const d = dev(), s = st(), files = allFiles();
    const ps = pathsOf(c, args);
    const need = (p, what) => {
      const h = homePath(USER, p);
      if (!h.ok || (h.name && !files[h.key])) { print(`${what}: ${c === 'rm' ? `cannot remove '${p}'` : c === 'cp' || c === 'mv' ? `cannot stat '${p}'` : p}: No such file or directory`, 'bad'); return null; }
      if (!h.name) { print(`${what}: ${c === 'rm' ? `cannot remove '${p}'` : c === 'cp' ? `-r not specified; omitting directory '${p}'` : p}${c === 'cp' ? '' : ': Is a directory'}`, 'bad'); return null; }
      return h;
    };
    if (c === 'ls') { ls(args); return; }
    if (c === 'cat' || c === 'less' || c === 'more' || c === 'head' || c === 'tail') {
      if (!ps.length) { print(`用法：${c} <檔名>（ls 看家目錄裡有哪些檔案）`, 'warn'); return; }
      const ni = args.indexOf('-n'), n = c === 'head' || c === 'tail' ? Math.max(1, +(ni >= 0 ? args[ni + 1] : (args.find((a) => /^-\d+$/.test(a)) || '').slice(1)) || 10) : 0;
      for (const p of ps) {
        const h = need(p, c);
        if (!h) continue;
        const f = files[h.key];
        if (f.kind === 'cert') { ['-----BEGIN CERTIFICATE-----', 'MIIDqzCCApOgAwIBAgIUQ29ycCBSb290IENBIChMaW5rVXApMA0GCSqGSIb3DQEB', '…', '-----END CERTIFICATE-----'].forEach((l) => print(l, 'pre')); continue; }
        const text = f.kind === 'sshkey' && f.key ? privLines(f.key) : f.lines;
        if (!text) { if (f.size) { print(`（${p} 是二進位檔，${f.size} 位元組：內容不是文字，這裡不印出來。md5sum ${p} 可以核對內容）`, 'hint'); } continue; }
        const lines = c === 'head' ? text.slice(0, n) : c === 'tail' ? text.slice(-n) : text;
        lines.forEach((l) => print(l, 'pre'));
        if (f.kind === 'sshkey' && c === 'cat') hint('這是私鑰：誰拿到這個檔案，誰就能用它登入裝了對應公鑰的地方。要給別人的是 .pub 那一個');
      }
      return;
    }
    if (c === 'fold') {
      // fold -b -w 72 ~/.ssh/id_rsa.pub：把很長的一行折成固定的寬度（IOS 的 key-string 一行最多 254 個字，整把公鑰要折開才貼得進去）
      const wi = args.indexOf('-w'), glued = args.find((a) => /^-w\d+$/.test(a)), w = Math.max(1, +(wi >= 0 ? args[wi + 1] : glued ? glued.slice(2) : 80) || 80);
      if (!ps.length) { print('用法：fold -b -w 72 <檔名>（把每一行折成 72 個字寬）', 'warn'); return; }
      for (const p of ps) {
        const h = need(p, 'fold');
        if (!h) continue;
        const f = files[h.key], text = f.kind === 'sshkey' && f.key ? privLines(f.key) : f.lines;
        if (!text) { print(`（${p} 是二進位檔：fold 是給文字檔用的）`, 'hint'); continue; }
        for (const l of text) (l.match(new RegExp(`.{1,${w}}`, 'g')) || ['']).forEach((x) => print(x, 'pre'));
      }
      return;
    }
    if (c === 'md5sum') {
      if (!ps.length) { print('用法：md5sum <檔名>', 'warn'); return; }
      for (const p of ps) { const h = need(p, 'md5sum'); if (h) print(`${files[h.key].md5 || md5Of('')}  ${p}`, 'pre'); }
      return;
    }
    if (c === 'rm') {
      if (!ps.length) { print('rm: missing operand', 'bad'); return; }
      for (const p of ps) {
        const h = need(p, 'rm');
        if (!h) continue;
        if (isBuiltin(h.key)) { print(`rm: cannot remove '${p}': Operation not permitted`, 'bad'); hint('這個檔案是 IT 放的公司根憑證，留著'); continue; }
        if (h.key === KNOWN) { const k = keyt.known(); for (const ip of Object.keys(k)) delete k[ip]; continue; } // 連過的主機全部忘掉：下次連又會問一次指紋
        delete d.home[h.key];
      }
      env.commit();
      return;
    }
    if (c === 'cp' || c === 'mv') {
      if (ps.length !== 2) { print(`${c}: missing file operand`, 'bad'); hint(`用法：${c} <來源> <目的>`); return; }
      const a = need(ps[0], c), b = homePath(USER, ps[1]);
      if (!a) return;
      if (!b.ok) { print(`${c}: cannot ${c === 'cp' ? 'create regular file' : 'move'} '${ps[1]}': ${b.why === 'outside' ? 'Permission denied' : 'No such file or directory'}`, 'bad'); return; }
      const key = b.name ? b.key : (b.dir ? b.dir + '/' : '') + a.name;
      if (key === a.key) { print(`${c}: '${ps[0]}' and '${ps[1]}' are the same file`, 'bad'); return; }
      if (isBuiltin(key) || (c === 'mv' && isBuiltin(a.key))) { print(`${c}: cannot ${c === 'cp' ? 'create regular file' : 'move'} '${c === 'mv' && isBuiltin(a.key) ? ps[0] : ps[1]}': Operation not permitted`, 'bad'); return; }
      homePut(s, d, key, files[a.key]);
      if (c === 'mv') delete d.home[a.key];
      env.commit();
      return;
    }
    if (c === 'dd') {
      const kv = ddArgs(args), unit = { k: 1000, K: 1024, M: 1024 ** 2, G: 1024 ** 3 }, bm = String(kv.bs || '512').match(/^(\d+)([kKMG]?)B?$/);
      const bs = bm ? +bm[1] * (unit[bm[2]] || 1) : 0, count = +kv.count || 0, bytes = bs * count, h = homePath(USER, kv.of || '');
      if (!bs || !count || !h.ok || !h.name || !/^\/dev\/(zero|urandom|random)$/.test(kv.if || '')) { print('用法：dd if=/dev/zero of=<檔名> bs=1M count=100（做一個 100 MB 的測試檔）', 'warn'); return; }
      if (isBuiltin(h.key)) { print(`dd: failed to open '${kv.of}': Permission denied`, 'bad'); return; }
      if (bytes > 200 * 1024 ** 3) { print(`dd: error writing '${kv.of}': No space left on device`, 'bad'); hint('這台電腦的硬碟放不下這麼大的檔案（上限 200 GB）'); return; }
      homePut(s, d, h.key, { size: bytes, md5: md5Of(`dd:${kv.if}:${bytes}:${kv.if === '/dev/zero' ? '' : s.clock}`), kind: 'other' });
      const secs = Math.max(0.0004, bytes / (kv.if === '/dev/zero' ? 2.1e9 : 4.6e8)), mb = bytes / 1e6, mib = bytes / 1024 ** 2, rate = bytes / secs;
      const dec = (v, u) => `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} ${u}`;
      print(`${count}+0 records in`); print(`${count}+0 records out`);
      print(`${bytes} bytes${bytes >= 1000 ? ` (${mb >= 1000 ? dec(mb / 1000, 'GB') : mb >= 1 ? dec(mb, 'MB') : dec(bytes / 1000, 'kB')}${bytes >= 1024 ? `, ${mib >= 1024 ? dec(mib / 1024, 'GiB') : mib >= 1 ? dec(mib, 'MiB') : dec(bytes / 1024, 'KiB')}` : ''})` : ''} copied, ${secs.toFixed(secs < 0.1 ? 6 : 4).replace(/0+$/, '').replace(/\.$/, '')} s, ${rate >= 1e9 ? (rate / 1e9).toFixed(1) + ' GB/s' : Math.round(rate / 1e6) + ' MB/s'}`);
      env.commit();
    }
  }

  // ───────────────────────── SSH：連線、主機金鑰、密碼 ─────────────────────────

  const askPass = (x) => { x.stage = 'pass'; print(`${x.user}@${x.host}'s password:`); };

  /** scp / sftp 共用：解析名稱、連到 TCP 22（沒有回答就停在那裡重送 SYN）、確認主機金鑰、問密碼。被 Ctrl+C 打斷回傳 false */
  async function sshStart(tool, R, o, line, job) {
    const d = dev(), closed = () => print(tool === 'sftp' ? 'Connection closed' : o.legacy ? 'lost connection' : 'scp: Connection closed', 'bad');
    if (/[[\]]/.test(R.host)) { print(`ssh: Could not resolve hostname ${R.host}: Name or service not known`, 'bad'); closed(); hint('這個模擬的 scp / sftp 只走 IPv4'); return undefined; }
    const r0 = env.resolve(R.host);
    if (!r0.ok) { print(`ssh: Could not resolve hostname ${R.host.toLowerCase()}: Name or service not known`, 'bad'); closed(); hint(r0.reason); return undefined; }
    const ip = fmtIp(r0.ip), title = `${d.name}> ${line}`;
    let c = sshOpen(st(), d.id, r0.ip, R.user);
    app.showTrace(title, [...r0.log, ...c.res.log], [...r0.hops, ...c.res.hops], c.res);
    // SYN 沒有回答：和 ssh 一樣停在這裡等重送
    const w = await env.waitConn(c.res, { run: (s, extra) => (c = sshOpen(s, d.id, r0.ip, R.user, extra)).res, title, timeout: o.timeout, by: `ConnectTimeout=${o.timeout}`, opt: `${tool} -o ConnectTimeout=3 ${o.rest}` });
    if (w.aborted) return false;
    if (!c.ok) {
      const e = connErrno(c.res, d.id);
      if (!c.refused && e === 'reset') { print('kex_exchange_identification: read: Connection reset by peer', 'bad'); print(`Connection reset by ${ip} port 22`, 'bad'); closed(); hint(env.RESET_NOTE + c.reason); return undefined; }
      print(`ssh: connect to host ${R.host} port 22: ${c.refused ? 'Connection refused' : e && e !== 'timeout' ? CONN_ERR[e] : 'Connection timed out'}`, 'bad');
      closed();
      env.unrHint(c.res);
      hint(w.note || c.reason);
      return undefined;
    }
    const x = begin({ tool, conn: c.conn, skind: c.kind, key: c.key, ktype: c.kind === 'files' ? 'ED25519' : 'RSA', ip, host: R.host, user: R.user, auth: o.auth, o, job, line, closed, stage: 'busy' });
    env.commit();
    if (c.open) { authed(x); return x; } // IOS 的 line vty 是 no login：不用密碼
    // 先確認對方的主機金鑰（known_hosts），再驗證自己：手上有金鑰就先試金鑰，不行才問密碼（ui/term-sshkey.js）
    const hk = keyt.hostCheck(x);
    if (hk === 'ask') { x.stage = 'key'; return x; }
    if (hk !== 'ok') {
      remoteClose(st(), c.conn);
      closed();
      if (hk === 'changed') hint(`${ip} 現在是另一台設備在回應（金鑰和上次不一樣）。確定是設備換過的話，輸入 ssh-keygen -R ${ip} 把舊的紀錄刪掉再連一次`);
      env.commit();
      end(x);
      return x;
    }
    login(x, keyt.auth(x));
    return x;
  }
  /** 公開金鑰驗證走到哪裡了：登入了、要問私鑰的通關密語、改問密碼，或連線已經結束 */
  function login(x, k) {
    if (k === 'ok') authed(x);
    else if (k === 'phrase') x.stage = 'phrase';
    else if (k === 'pass') askPass(x);
    else end(x);
  }

  /** 登入好了：scp 開始傳，sftp 進互動模式 */
  function authed(x) {
    x.stage = 'busy';
    if (x.tool === 'scp') { doScp(x); return; }
    const g = sshGate(st(), x.conn, false);
    if (g) { print('subsystem request failed on channel 0', 'bad'); print('Connection closed', 'bad'); hint(g.reason); remoteClose(st(), x.conn); env.commit(); end(x); return; }
    print(`Connected to ${x.host}.`);
    x.stage = 'cmd';
    if (x.job && x.job.path) { sftpGet(x, [x.job.path]); if (sess() === x) { remoteClose(st(), x.conn); env.commit(); end(x); } }
  }
  /** 檔案的內容過不去（或這條連線已經不通）：印出卡住的樣子，連線到此為止 */
  function stalled(x, r, name) {
    if (r.res && r.res.phase === 'data') { print(meterLine(name, 0, 0, 0, env.cols(), true), 'pre'); print('（卡住不動。按 Ctrl+C 中斷）', 'warn'); print('^C', 'dim'); }
    else { print('client_loop: send disconnect: Broken pipe', 'bad'); x.closed(); }
    hint(r.res && r.res.phase === 'data' ? 'SSH 登入、輸入密碼都沒問題（那些封包都很小），卡住的是裝滿的資料封包：' + r.reason : '這條連線已經不通：' + r.reason);
    remoteClose(st(), x.conn);
    env.commit();
    end(x);
  }
  const showXfer = (x, r) => { if (r.res) app.showTrace(`${dev().name}> ${x.line}（傳檔案）`, r.res.log, r.res.hops, r.res); };
  /** 下載的檔案要放在本機的哪裡：回傳 d.home 的鍵，放不了就回傳 null（錯誤訊息已經印了） */
  const localKey = (lp, name, pre, shown) => {
    const key = lp.name ? lp.key : (lp.dir ? lp.dir + '/' : '') + name;
    if (isBuiltin(key)) { print(`${pre}open local "${shown || key}": Permission denied`, 'bad'); return null; }
    return key;
  };

  function doScp(x) {
    const { dir, rpath, lpath } = x.job, legacy = !!x.o.legacy, s = st(), d = dev(), files = homeFiles(d);
    const bye = () => { remoteClose(s, x.conn); env.commit(); end(x); };
    let file = null, base = '', lp = null;
    if (dir === 'put') {
      lp = homePath(USER, lpath);
      file = lp.ok && lp.name ? files[lp.key] : null;
      if (!file) { print(lp.ok && !lp.name ? `scp: local "${lpath}" is not a regular file` : legacy ? `scp: ${lpath}: No such file or directory` : `scp: stat local "${lpath}": No such file or directory`, 'bad'); if (lp.ok && !lp.name) hint('scp 一次傳一個檔案（這個模擬沒有 -r）'); bye(); return; }
      base = lp.name;
    } else {
      lp = homePath(USER, lpath);
      if (!lp.ok) { print(`scp: open local "${lpath}": ${lp.why === 'outside' ? 'Permission denied' : 'No such file or directory'}`, 'bad'); if (lp.why === 'outside') hint('這個模擬裡只能放在家目錄（. 或 ~）和它底下的 Desktop、Documents、Downloads'); bye(); return; }
    }
    const r = sshXfer(s, x.conn, { dir, path: rpath, file, base, legacy });
    showXfer(x, r);
    if (!r.ok) {
      if (r.err === 'stall') { stalled(x, r, dir === 'put' ? base : baseName(rpath) || rpath); return; }
      if (r.err === 'subsystem') { print('subsystem request failed on channel 0', 'bad'); print('scp: Connection closed', 'bad'); }
      else if (r.err === 'disabled') print('Administratively disabled.', 'bad');
      else if (r.err === 'priv') print('Privilege denied.', 'bad');
      else if (r.err === 'nxexec') { print(`Syntax error while parsing 'scp ${dir === 'get' ? '-f' : '-t'} ${rpath}'`, 'bad'); print('', 'bad'); print('Cmd exec error.', 'bad'); }
      else if (r.err === 'fgdenied') print('501-Permission Denied', 'bad');
      else if (r.err === 'notfile') print(legacy ? `scp: ${rpath}: not a regular file` : `scp: download "${rpath}": not a regular file`, 'bad');
      else if (r.err === 'nospace') print(`scp: ${rpath}: No space left on device`, 'bad');
      else if (r.err === 'notcfg') print(`scp: ${rpath}: Invalid argument`, 'bad');
      else print(dir === 'put' && !legacy ? `scp: dest open "${rpath}": No such file or directory` : `scp: ${rpath}: No such file or directory`, 'bad');
      hint(r.reason);
      bye();
      return;
    }
    const key = dir === 'get' ? localKey(lp, r.name, 'scp: ', lpath) : null;
    if (dir === 'get' && !key) { bye(); return; }
    if (!x.o.quiet) meter(dir === 'get' ? r.name : base, r);
    if (dir === 'put' && r.name === 'running-config') hint(`內容合併進 ${x.host} 的 running-config（和一行一行貼進設定模式一樣）${r.bad ? `；有 ${r.bad} 行套用失敗` : ''}`);
    if (dir === 'put' && r.name === 'startup-config') hint(`${x.host} 的 startup-config 換成這份檔案了：reload 之後才會生效${r.bad ? `；有 ${r.bad} 行看不懂` : ''}`);
    spend(r.secs, x.conn);
    if (key) homePut(st(), dev(), key, r.file); // 檔案的時間是傳完的那一刻
    // FortiGate：收完才檢查內容，通過就套用、馬上重新開機（scp 這一端只知道檔案傳完了）
    if (r.fg) {
      const done = fgScpDone(st(), x.conn, r.fg);
      if (!done.applied) hint(`scp 這一端只知道檔案傳完了；${x.host} 收下來之後沒有套用，也沒有重新開機 —— ${done.lines.join(' ')}`);
      else if (r.fg.kind === 'restore') hint(`${x.host} 收完設定檔就整份換掉，馬上重新開機（大約 ${done.boot} 秒）${done.bad ? `；有 ${done.bad} 行沒有辦法套用` : ''}。開機完才連得上`);
      else hint(`${x.host} 收完韌體、檢查通過，馬上重新開機換成 ${done.ver}（大約 ${done.boot} 秒）。開機完用 get system status 確認版本`);
    }
    bye();
  }

  /** scp [-O] [-q] [-o ConnectTimeout=秒] <來源> <目的>：其中一邊是 [帳號@]主機:路徑 */
  async function scp(args, line) {
    const o = { legacy: false, quiet: false, timeout: 0, rest: '', auth: sshAuthOpts(args) }, pos = [], kept = [];
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (a === '-o' || /^-o./.test(a)) { const m = (a === '-o' ? args[++k] || '' : a.slice(2)).match(/^ConnectTimeout[= ]?(\d+)$/i); if (m) o.timeout = +m[1]; continue; }
      kept.push(a);
      if (a === '-P') { const p = args[++k]; kept.push(p || ''); if (p && +p !== 22) { print(`ssh: connect to host port ${p}: Connection refused`, 'bad'); print('scp: Connection closed', 'bad'); hint('這個模擬的 SSH 只在 22 埠'); return undefined; } continue; }
      if (SSH_VAL_OPTS.has(a)) { kept.push(args[++k] || ''); continue; }
      if (/^-[A-Za-z0-9]+$/.test(a)) { if (a.includes('O')) o.legacy = true; if (a.includes('q')) o.quiet = true; continue; }
      pos.push(a);
    }
    o.rest = kept.join(' ');
    const usage = () => { print('usage: scp [-346ABCOpqRrsTv] [-c cipher] [-D sftp_server_path] [-F ssh_config]', 'warn'); print('           [-i identity_file] [-J destination] [-l limit] [-o ssh_option]', 'warn'); print('           [-P port] [-S program] [-X sftp_option] source ... target', 'warn'); hint('例如 scp backup@10.0.20.5:r1-confg .（抓回來）、scp r1-confg backup@10.0.20.5:（上傳）；連 Cisco IOS 要加 -O'); };
    if (pos.length !== 2) { usage(); return undefined; }
    const ra = remoteSpec(pos[0], USER), rb = remoteSpec(pos[1], USER);
    if (ra && rb) { print('（這個模擬的 scp 只能在這台電腦和一台遠端之間傳：兩邊都是遠端的寫法不支援）', 'warn'); return undefined; }
    if (!ra && !rb) { print('（兩邊都是這台電腦上的路徑：那是 cp 的工作。遠端要寫成 <帳號>@<IP>:<檔名>）', 'warn'); return undefined; }
    const R = ra || rb, job = { dir: ra ? 'get' : 'put', rpath: R.path, lpath: ra ? pos[1] : pos[0] };
    return sshStart('scp', R, o, line, job);
  }

  // ───────────────────────── sftp ─────────────────────────

  async function sftp(args, line) {
    const o = { timeout: 0, rest: '', auth: sshAuthOpts(args) }, pos = [], kept = [];
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (a === '-o' || /^-o./.test(a)) { const m = (a === '-o' ? args[++k] || '' : a.slice(2)).match(/^ConnectTimeout[= ]?(\d+)$/i); if (m) o.timeout = +m[1]; continue; }
      kept.push(a);
      if (a === '-P' || SSH_VAL_OPTS.has(a)) { kept.push(args[++k] || ''); continue; }
      if (!a.startsWith('-')) pos.push(a);
    }
    o.rest = kept.join(' ');
    if (pos.length !== 1) { print('usage: sftp [-46AaCfNpqrv] [-B buffer_size] [-b batchfile] [-c cipher]', 'warn'); print('          [-D sftp_server_command] [-F ssh_config] [-i identity_file]', 'warn'); print('          [-J destination] [-l limit] [-o ssh_option] [-P port]', 'warn'); print('          [-R num_requests] [-S program] [-s subsystem | sftp_server]', 'warn'); print('          [-X sftp_option] destination', 'warn'); hint('例如 sftp backup@10.0.20.5'); return undefined; }
    const m = pos[0].match(/^(?:([^@:/\s]+)@)?([^@:/\s]+)(?::(.*))?$/);
    if (!m) { print(`ssh: Could not resolve hostname ${pos[0]}: Name or service not known`, 'bad'); print('Connection closed', 'bad'); return undefined; }
    return sshStart('sftp', { user: m[1] || USER, host: m[2] }, o, line, { path: m[3] || '' });
  }

  function sftpGet(x, pos) {
    const s = st(), rhome = remoteHome(s, x.conn);
    if (!pos[0]) { print('You must specify at least one path after a get command.', 'bad'); return; }
    const lp = homePath(USER, pos[1] || '.');
    if (!lp.ok) { print(`open local "${pos[1]}": ${lp.why === 'outside' ? 'Permission denied' : 'No such file or directory'}`, 'bad'); return; }
    const r = sshXfer(s, x.conn, { dir: 'get', path: pos[0] });
    showXfer(x, r);
    if (!r.ok && r.err === 'stall') { print(`Fetching ${rhome}/${baseName(pos[0])} to ${pos[1] || baseName(pos[0])}`); stalled(x, r, baseName(pos[0])); return; }
    if (!r.ok) { print(`File "${pos[0].startsWith('/') ? pos[0] : `${rhome}/${pos[0]}`}" not found.`, 'bad'); hint(r.reason); return; }
    const key = localKey(lp, r.name, '', pos[1]);
    if (!key) return;
    print(`Fetching ${rhome}/${r.name} to ${key}`);
    meter(r.name, r);
    spend(r.secs, x.conn);
    homePut(st(), dev(), key, r.file);
    env.commit();
  }

  function sftpLine(x, line) {
    print('sftp> ' + line, 'cmd');
    const parts = line.trim().split(/\s+/).filter(Boolean), c = (parts[0] || '').toLowerCase(), a = parts.slice(1);
    const pos = a.filter((y) => !y.startsWith('-')), flags = a.filter((y) => y.startsWith('-')).join('');
    const s = st(), d = dev(), rhome = remoteHome(s, x.conn), srv = s.devices[x.conn.to];
    const bye = () => { remoteClose(s, x.conn); env.commit(); end(x); };
    if (!c) return;
    if (c === 'bye' || c === 'exit' || c === 'quit') { bye(); return; }
    if (c === 'help' || c === '?') { SFTP_HELP.forEach((l) => print(l, 'pre')); return; }
    if (c === 'lpwd') { print(`Local working directory: /home/${USER}`); return; }
    if (c === 'lls') { ls(a); return; }
    if (c === 'version') { print('SFTP protocol version 3'); return; }
    if (c === 'get') { sftpGet(x, pos); return; }
    if (c === 'put') {
      if (!pos[0]) { print('You must specify at least one path after a put command.', 'bad'); return; }
      const lp = homePath(USER, pos[0]), f = lp.ok && lp.name ? homeFiles(d)[lp.key] : null;
      if (!f) { print(`stat ${pos[0]}: No such file or directory`, 'bad'); return; }
      const r = sshXfer(s, x.conn, { dir: 'put', path: pos[1] || '.', file: f, base: lp.name });
      showXfer(x, r);
      const to = `${rhome}/${r.name || baseName(pos[1] || '') || lp.name}`;
      print(`Uploading ${pos[0]} to ${to}`);
      if (!r.ok && r.err === 'stall') { stalled(x, r, lp.name); return; }
      if (!r.ok) { print(r.err === 'nospace' ? `write remote "${to}": No space left on device` : `dest open "${to}": No such file or directory`, 'bad'); hint(r.reason); return; }
      meter(lp.name, r);
      spend(r.secs, x.conn);
      env.commit();
      return;
    }
    if (!['ls', 'dir', 'pwd', 'cd', 'rm'].includes(c)) {
      if (SFTP_MORE.has(c)) print(`（這個模擬的 sftp 沒有 ${c}：有 ls、get、put、rm、pwd、cd、lls、lpwd、bye）`, 'warn'); else print('Invalid command.', 'bad');
      return;
    }
    // 這幾個要問伺服器：連線還在嗎（路上的防火牆可能已經把這條連線忘了）
    const sent = remoteSend(s, x.conn, c);
    if (!sent.ok) { print('client_loop: send disconnect: Broken pipe', 'bad'); print('Connection closed', 'bad'); hint('這個指令沒有送到對方：' + sent.reason); bye(); return; }
    if (c === 'pwd') { print(`Remote working directory: ${rhome}`); return; }
    if (c === 'cd') { if (pos[0] && !['.', '~', rhome, rhome + '/'].includes(pos[0])) print('stat remote: No such file or directory', 'bad'); return; }
    if (c === 'rm') {
      if (!pos[0]) { print('You must specify at least one path after a rm command.', 'bad'); return; }
      const r = sshRemove(s, x.conn, pos[0]), p = pos[0].startsWith('/') ? pos[0] : `${rhome}/${pos[0]}`;
      print(`Removing ${p}`);
      if (!r.ok) print(`remote delete ${p}: No such file or directory`, 'bad'); else env.commit();
      return;
    }
    const l = sshList(s, x.conn), rows = pos[0] && !['.', '~', rhome].includes(pos[0]) ? l.rows.filter((y) => y.name === pos[0]) : l.rows;
    if (pos[0] && !rows.length) { print(`Can't ls: "${pos[0].startsWith('/') ? pos[0] : `${rhome}/${pos[0]}`}" not found`, 'bad'); return; }
    const owner = x.conn.files ? x.user : 'root';
    if (/l/.test(flags)) rows.forEach((y) => print(`${y.dir ? 'drwxr-xr-x' : '-rw-r--r--'}    1 ${owner.padEnd(8)} ${owner.padEnd(8)} ${String(y.size).padStart(8)} ${fileStamp(s, srv, y.t)} ${y.name}`, 'pre'));
    else if (rows.length) print(rows.map((y) => y.name).join('  '), 'pre');
  }

  // ───────────────────────── tftp ─────────────────────────

  const tftpConnect = (x, host) => {
    const r = env.resolve(host);
    if (!r.ok) { print(`tftp: ${host}: Name or service not known`, 'bad'); hint(r.reason); return false; }
    x.host = host; x.ip = r.ip;
    return true;
  };
  /** tftp [-v] [-m 模式] [主機] [-c get|put <檔名> …]：沒有 -c 是互動式 */
  async function tftp(args, line) {
    const ci = args.indexOf('-c'), cmd = ci >= 0 ? args.slice(ci + 1) : null, head = ci >= 0 ? args.slice(0, ci) : args, pos = [];
    const x = { tool: 'tftp', stage: 'cmd', host: '', ip: null, verbose: false, trace: false, mode: 'netascii', rexmt: TFTP_REXMT, timeout: TFTP_TIMEOUT, line };
    for (let k = 0; k < head.length; k++) {
      const a = head[k];
      if (a === '-v') x.verbose = true;
      else if (a === '-m') x.mode = /^(bin|oct)/i.test(head[++k] || '') ? 'octet' : 'netascii';
      else if (a === '-V') { print('tftp-hpa 5.2, with readline, without tcpwrappers'); return undefined; }
      else if (a === '-R') k++;
      else if (!a.startsWith('-')) pos.push(a);
    }
    if (pos[0] && (pos[0].includes(':') || /[[\]]/.test(pos[0]))) { print(`tftp: ${pos[0]}: Name or service not known`, 'bad'); hint('這個模擬的 tftp 只走 IPv4'); return undefined; }
    if (pos[0] && !tftpConnect(x, pos[0])) return undefined;
    if (cmd) {
      if (!x.ip || !cmd.length) { print('Usage: tftp [-4][-6][-v][-V][-l][-m mode][-w size][-R port:port] [host [port]] [-c command]', 'warn'); hint('例如 tftp 10.0.20.5 -c get r1-confg'); return undefined; }
      return tftpLine(x, cmd.join(' '), true);
    }
    begin(x);
    return x;
  }

  /** get / put：送出要求，沒有回答就每 rexmt 秒重送，到 timeout 秒放棄。被 Ctrl+C 打斷回傳 false */
  async function tftpXfer(x, dir, rname, lname, lp, file) {
    const s = st(), d = dev(), title = `${d.name}> tftp ${x.host} ${dir} ${rname}`, sch = tftpSchedule(x.rexmt, x.timeout);
    if (x.verbose) print(dir === 'get' ? `getting from ${x.host}:${rname} to ${lname} [${x.mode}]` : `putting ${lname} to ${x.host}:${rname} [${x.mode}]`);
    // 下載：本機的檔案先開好（清成空的）才開始傳 —— 失敗的話會留下一個 0 位元組的檔案
    const blank = () => { if (dir === 'get') { homePut(st(), dev(), lp.key, { size: 0, md5: md5Of(''), kind: 'other' }); env.commit(); } };
    let r = hostTftp(s, d.id, { server: x.ip, dir, name: rname, file, mode: x.mode });
    if (r.res) app.showTrace(title, r.res.log, r.res.hops, r.res);
    if (r.err === 'sendto') { print('tftp: sendto: Network is unreachable', 'bad'); hint(r.reason); return undefined; }
    const w = await env.waitConn(r, {
      hangs: tftpHangs, at: sch.at, giveUp: sch.giveUp, title, traceOf: (q) => q.res, noun: '要求',
      run: (s2, extra) => hostTftp(s2, d.id, { server: x.ip, dir, name: rname, file, mode: x.mode, sport: extra.sport }),
      tip: { flag: 'tftpTold', text: `tftp 送出去的要求什麼都沒收到。它用的是 UDP，沒有連線可言，也不看 ICMP 的錯誤訊息：就是每 ${x.rexmt} 秒重送一次（封包擷取看得到），第 ${sch.giveUp} 秒放棄。不想等就按 Ctrl+C；等的時候可以去改別台設備` },
      giveNote: (q) => `等了 ${sch.giveUp} 秒，要求重送了 ${q.retx} 次都沒有回答（tftp 的 rexmt ${x.rexmt} 秒、timeout ${x.timeout} 秒）`,
    });
    if (w.aborted) { blank(); return false; }
    r = w.res;
    if (!r.ok) {
      if (r.mid) spend(r.secs);
      print(r.err === 'nofile' ? 'Error code 1: File not found' : 'Transfer timed out.', 'bad');
      if (r.err !== 'nofile') print('');
      hint(w.note || r.reason);
      blank();
      if (dir === 'get') hint(`tftp 先把本機的檔案開好才開始傳：失敗之後家目錄裡留下一個 0 位元組的 ${lname}`);
      return undefined;
    }
    spend(r.secs);
    if (dir === 'get') homePut(st(), dev(), lp.key, r.file);
    // 花了多久是從第一個要求送出去開始算的：等重送的那幾秒也算在裡面
    const took = Math.max(0.1, r.secs + (w.changed ? w.waited : 0));
    if (x.verbose) print(`${dir === 'get' ? 'Received' : 'Sent'} ${r.bytes} bytes in ${took.toFixed(1)} seconds [${Math.round((r.bytes * 8) / took)} bit/s]`);
    else if (!app.tftpQuiet) { app.tftpQuiet = true; hint(`傳完了（${r.bytes} 位元組）。tftp 成功的時候什麼都不印：加 -v（或先打 verbose）才會說傳了多少；ls -l 看得到檔案`); }
    env.commit();
    return undefined;
  }

  async function tftpLine(x, text, oneShot) {
    if (!oneShot) print('tftp> ' + text, 'cmd');
    const parts = text.trim().split(/\s+/).filter(Boolean), c = (parts[0] || '').toLowerCase(), a = parts.slice(1), d = dev();
    const is = (...names) => names.some((n) => c === n);
    if (!c) return undefined;
    if (is('quit', 'q', 'exit', 'bye')) { end(x); return undefined; }
    if (is('?', 'help', 'h')) { TFTP_HELP.forEach((l) => print(l, 'pre')); return undefined; }
    if (is('verbose', 'v', 'verb')) { x.verbose = !x.verbose; print(`Verbose mode ${x.verbose ? 'on' : 'off'}.`); return undefined; }
    if (is('trace', 't')) { x.trace = !x.trace; print(`Packet tracing ${x.trace ? 'on' : 'off'}.`); return undefined; }
    if (is('binary', 'bin', 'b', 'octet')) { x.mode = 'octet'; return undefined; }
    if (is('ascii', 'a', 'netascii')) { x.mode = 'netascii'; return undefined; }
    if (is('mode', 'm')) { if (a[0]) x.mode = /^(bin|oct)/i.test(a[0]) ? 'octet' : 'netascii'; else print(`Using ${x.mode} mode to transfer files.`); return undefined; }
    if (is('rexmt', 'r')) { if (+a[0] > 0) x.rexmt = Math.round(+a[0]); else print(`${a[0] || ''}: bad value`, 'bad'); return undefined; }
    if (is('timeout', 'ti')) { if (+a[0] > 0) x.timeout = Math.round(+a[0]); else print(`${a[0] || ''}: bad value`, 'bad'); return undefined; }
    if (is('status', 'st', 's')) {
      print(x.ip != null ? `Connected to ${x.host}.` : 'Not connected.');
      print(`Mode: ${x.mode} Verbose: ${x.verbose ? 'on' : 'off'} Tracing: ${x.trace ? 'on' : 'off'} Literal: off`);
      print(`Rexmt-interval: ${x.rexmt} seconds, Max-timeout: ${x.timeout} seconds`);
      return undefined;
    }
    if (is('connect', 'c', 'conn')) { if (!a[0]) print('usage: connect host-name [port]', 'warn'); else tftpConnect(x, a[0]); return undefined; }
    if (is('get', 'g')) {
      // get <伺服器上的檔名> [本機的檔名]；還沒有 connect 的時候可以寫成 get <主機>:<檔名>
      let rname = a[0] || '';
      const hm = rname.match(/^([^:/]+):(.+)$/);
      if (hm) { if (!tftpConnect(x, hm[1])) return undefined; rname = hm[2]; }
      if (!rname || x.ip == null) { print('usage: get host:file host:file ... file, or', 'warn'); print('       get file file ... file if connected', 'warn'); return undefined; }
      const lname = a[1] || baseName(rname), lp = homePath(USER, lname);
      if (!lp.ok || !lp.name || isBuiltin(lp.key)) { print(`tftp: ${lname}: ${lp.ok && !lp.name ? 'Is a directory' : 'Permission denied'}`, 'bad'); return undefined; }
      return tftpXfer(x, 'get', rname, lname, lp, null);
    }
    if (is('put', 'p')) {
      // put <本機的檔名> [伺服器上的檔名]
      if (!a[0] || x.ip == null) { print('usage: put file ... host:target, or', 'warn'); print('       put file ... target (when already connected)', 'warn'); return undefined; }
      const lp = homePath(USER, a[0]), f = lp.ok && lp.name ? homeFiles(d)[lp.key] : null;
      if (!f) { print(`tftp: ${a[0]}: No such file or directory`, 'bad'); return undefined; }
      return tftpXfer(x, 'put', a[1] || lp.name, a[0], lp, f);
    }
    print('?Invalid command', 'bad');
    return undefined;
  }

  // ───────────────────────── 給終端機用的介面 ─────────────────────────

  return {
    isHome, home, names,
    /** scp / sftp / tftp / ftp：被 Ctrl+C 打斷回傳 false */
    cmd: async (c, args, line) => {
      const r = await (c === 'scp' ? scp(args, line) : c === 'sftp' ? sftp(args, line) : c === 'ftp' ? ftp.start(args, line) : c === 'ssh-keygen' || c === 'ssh-copy-id' ? keyt.start(c, args, line) : tftp(args, line));
      return r === false ? false : undefined;
    },
    /** 正在等使用者輸入的那一段（主機金鑰、密碼、sftp>、tftp>、ftp>）收到一行 */
    input: async (line) => {
      const x = sess(), s = st();
      if (!x) return undefined;
      if (x.tool === 'ftp') { await ftp.input(x, line); return undefined; }
      if (ownTool(x)) { ownTool(x).input(x, line); return undefined; }
      if (x.stage === 'key') {
        const a = keyt.hostAnswer(x, line);
        if (a === 'ok') login(x, keyt.auth(x));
        else if (a === 'no') { remoteClose(s, x.conn); x.closed(); env.commit(); end(x); }
        return undefined;
      }
      if (x.stage === 'phrase') { login(x, keyt.phrase(x, line)); return undefined; }
      if (x.stage === 'pass') {
        const a = remoteLogin(s, x.conn, line);
        env.commit();
        if (a.ok) { authed(x); return undefined; }
        if (a.closed) { print(`${x.user}@${x.host}: Permission denied (${sshMethods(s.devices[x.conn.to]).join(',')}).`, 'bad'); x.closed(); hint(a.reason); end(x); return undefined; }
        print('Permission denied, please try again.', 'bad');
        if (a.aaa) hint('AAA：' + a.aaa.trail.join(' → '));
        askPass(x);
        return undefined;
      }
      if (x.stage !== 'cmd') return undefined;
      if (x.tool === 'sftp') { sftpLine(x, line); return undefined; }
      return tftpLine(x, line, false);
    },
    active: sess,
    /** 現在輸入的是不是密碼（不顯示、不進歷史紀錄） */
    secret: () => { const x = sess(); return !!x && (ownTool(x) ? ownTool(x).secret(x) : x.stage === 'pass' || x.stage === 'phrase'); },
    prompt: () => { const x = sess(); return !x ? null : x.tool === 'ftp' ? ftp.prompt(x) : ownTool(x) ? ownTool(x).prompt(x) : x.stage === 'key' ? keyt.hostPrompt(x) : x.stage === 'phrase' ? x.ask : x.stage === 'pass' ? 'Password:' : x.stage === 'cmd' ? `${x.tool}>` : ''; },
    /** 這一行可不可以是空的：ftp 問帳號的時候直接按 Enter 是用本機的帳號；ssh-keygen 問檔名的時候直接按 Enter 是用預設的 */
    blankOk: () => { const x = sess(); return !!x && ((x.tool === 'ftp' && ftp.blankOk(x)) || (ownTool(x) ? ownTool(x).blankOk(x) : x.stage === 'key')); },
    /** ssh 用的那兩段（主機金鑰、公開金鑰驗證）和 ssh-keygen / ssh-copy-id：ui/term-sshkey.js */
    keys: keyt,
    /** Ctrl+C：問主機金鑰 / 密碼的時候是中斷連線；sftp>、tftp>、ftp> 只是丟掉這一行 */
    ctrlC: (typed) => {
      const x = sess();
      if (!x) return;
      if (x.tool === 'ftp') { ftp.ctrlC(x, typed); return; }
      if (ownTool(x)) { ownTool(x).ctrlC(x, typed); return; }
      if (x.stage === 'cmd') { print(`${x.tool}> ${typed || ''}^C`, 'cmd'); return; }
      print('^C');
      if (x.conn) { remoteClose(st(), x.conn); env.commit(); }
      end(x);
    },
    /** 這段對話結束的時候才完成（a && b：前一個是 scp / sftp / tftp 的時候等它做完） */
    wait: () => { const x = sess(); return x ? x.wait : Promise.resolve(); },
  };
}
