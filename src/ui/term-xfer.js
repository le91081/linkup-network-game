// 主機終端機的檔案傳輸：scp、sftp、tftp、ftp（ftp 在 ui/term-ftp.js），以及家目錄裡的檔案（ls、cat、head、tail、rm、mv、cp、md5sum、dd）。
// 引擎在 engine/hostxfer.js；這裡只管指令怎麼打、畫面上印什麼 —— 照 Ubuntu 24.04 的版本（OpenSSH 9.6、tftp-hpa 5.2）
import { parseIp } from '../engine/ip.js';
import { parseIp6 } from '../engine/ip6.js';
import { connErrno, CONN_ERR, resolveAll } from '../engine/sim.js';
import { addrText, fam6Note, gaiText, nextNote, sshFam } from './term-addrs.js';
import { remoteLogin, remoteClose, remoteBusy, remoteSend, sshMethods, hostKey } from '../engine/remote.js';
import { md5Of } from '../engine/files.js';
import { deviceTime } from '../engine/ops.js';
import { quoteaf, touchParse } from './term-touch.js';
import { lsParse, lsRun } from './term-ls.js';
import {
  HIDDEN_DIRS, homeFiles, homePath, homePut, isBuiltin, meterLine, fileMs, fileStamp,
  homeDirSet, isFixedDir, homeMkdir, homeRmTree, homeKids, homeTree, homeGlob, dirStamp, walkKey, TMP,
  sshOpen, sshGate, sshList, sshStat, sshRemove, sshMkdir, sshRmdir, sshRename, sshTree, sshGlob, sshXfer, fgScpDone, remoteHome, hostTftp, tftpHangs, tftpSchedule, TFTP_REXMT, TFTP_TIMEOUT,
} from '../engine/hostxfer.js';
import { privLines } from '../engine/sshkeys.js';
import { tdFileOk } from './term-tcpdump.js';
import { parentOf, baseOf, joinPath, hasGlob } from '../engine/fstree.js';
import { ftpTool, FTP_HELP } from './term-ftp.js';
import { ftpGetTool } from './term-ftpget.js';
import { sshKeyTool, sshAuthOpts } from './term-sshkey.js';

export const XFER_CMDS = new Set(['scp', 'sftp', 'tftp', 'ftp', 'ssh-keygen', 'ssh-copy-id']);
const HOME_CMDS = new Set(['ls', 'cd', 'pwd', 'mkdir', 'rmdir', 'cat', 'head', 'tail', 'less', 'more', 'rm', 'mv', 'cp', 'md5sum', 'dd', 'fold', 'touch']);
export const XFER_HELP = [
  '  ssh-keygen                  做一把 SSH 金鑰（~/.ssh/id_ed25519 和 .pub）；-t rsa -b 2048 做 RSA 的；-l -f <檔案> 看指紋',
  '  ssh-copy-id <帳號>@<IP>      把公鑰裝到 Linux 伺服器的 authorized_keys：之後 scp / sftp 不用打密碼',
  '  scp <帳號>@<IP>:<檔名> .     用 SSH 把檔案抓回來（反過來寫是上傳：scp <檔名> <帳號>@<IP>:）；-r 整個目錄；連 Cisco IOS 要加 -O',
  '  sftp <帳號>@<IP>            互動式的 SFTP：ls、cd、get、put（-R 整個目錄）、mkdir、rename、rm、lcd、bye',
  '  tftp <IP> -c get <檔名>     TFTP（不用帳號密碼）；不加 -c 是互動式：get、put、status、verbose、quit',
  FTP_HELP,
  '  ls [-l] [-a] [-R]、cat、head、rm [-r]、mv、cp [-r]、md5sum <檔名>   家目錄裡的檔案；dd if=/dev/zero of=test.bin bs=1M count=100 做一個測試用的檔案',
  '  cd <目錄>、pwd、mkdir [-p] <目錄>、rmdir <目錄>   目錄（cd 不加參數回到家目錄）；*.cfg 這種萬用字元也可以用',
];
const SFTP_HELP = [
  'Available commands:',
  'bye                                Quit sftp',
  'cd path                            Change remote directory to \'path\'',
  'exit                               Quit sftp',
  'get [-R] remote [local]            Download file',
  'help                               Display this help text',
  'lcd path                           Change local directory to \'path\'',
  'lls [ls-options [path]]            Display local directory listing',
  'lmkdir path                        Create local directory',
  'lpwd                               Print local working directory',
  'ls [-la] [path]                    Display remote directory listing',
  'mkdir path                         Create remote directory',
  'put [-R] local [remote]            Upload file',
  'pwd                                Display remote working directory',
  'quit                               Quit sftp',
  'rename oldpath newpath             Rename remote file',
  'rm path                            Delete remote file',
  'rmdir path                         Remove remote directory',
  'version                            Show SFTP version',
  '?                                  Synonym for help',
];
const SFTP_MORE = new Set(['chgrp', 'chmod', 'chown', 'copy', 'cp', 'df', 'ln', 'lumask', 'progress', 'reget', 'reput', 'symlink']);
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
/**
 * [帳號@]主機:路徑 —— scp 的遠端寫法（冒號前面不能有斜線，不然就是本機的路徑）。照 OpenSSH 的 colon()：IPv6 的位址要放在中括號裡
 * （帳號@[2001:db8::1]:路徑），中括號裡的冒號不算；沒有中括號的話第一個冒號就是主機和路徑的分界（2001:db8::1:x 的主機變成 2001）
 */
const remoteSpec = (s, user) => {
  const b = String(s).match(/^(?:([^@:/\s[\]]+)@)?\[([^\]\s/]+)\]:(.*)$/);
  if (b) return { user: b[1] || user, host: b[2], path: b[3] };
  const m = String(s).match(/^(?:([^@:/\s]+)@)?([^@:/\s[\]]+):(.*)$/);
  return m ? { user: m[1] || user, host: m[2], path: m[3] } : null;
};
/** 主機和路徑合起來像一個沒有加中括號的 IPv6 位址（2001 + db8::1:x）：提示要加中括號 */
const bareV6 = (host, rest) => /^[0-9a-f]{1,4}$/i.test(host) && /^[0-9a-f]{0,4}:/i.test(rest || '');
const baseName = (p) => String(p).split('/').filter(Boolean).pop() || '';
/** 憑證檔（PEM）印出來的樣子 */
const CERT_LINES = ['-----BEGIN CERTIFICATE-----', 'MIIDqzCCApOgAwIBAgIUQ29ycCBSb290IENBIChMaW5rVXApMA0GCSqGSIb3DQEB', '…', '-----END CERTIFICATE-----'];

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
  const ftp = ftpTool(env, { begin, end, sess, hint, spend, hp: (p, base) => hp(p, base), cwd: () => cwd(), dirThere: (p) => dirThere(p), absOf: (p) => absOf(p), expand: (ps, base) => expand(ps, base) });
  const keyt = sshKeyTool(env, { begin, end, sess, hint, hp: (p) => hp(p), knownLine: (name) => knownLine(name, keyt.known()[name]) });
  // curl ftp:// 與 wget ftp://：一次抓完就結束，不進互動模式
  const ftpget = ftpGetTool(env, { hint, spend, hp: (p, base) => hp(p, base), cwd: () => cwd(), ask });
  /** 問一句話、等使用者回答（curl -u 帳號 問密碼）：回傳打的那一行，Ctrl+C 是 null。secret：不顯示、不進歷史紀錄 */
  function ask(question, secret = true) {
    return new Promise((ok) => { begin({ tool: 'ask', stage: 'ask', ask: question, secret, answer: ok }); env.commit(); });
  }
  const ownTool = (x) => (x.tool === 'keygen' || x.tool === 'copyid' ? keyt : null);

  // ───────────────────────── 家目錄裡的檔案 ─────────────────────────

  const special = () => { const d = dev(); return !!(d.git || d.tf || d.ansible || d.py); };
  /** 現在所在的目錄（相對於家目錄，'' 是家目錄）：cd 換；那個目錄被刪掉了就回到家目錄 */
  const cwd = () => { const c = (app.cwd ||= {})[dev().id] || ''; return c && !homeDirSet(dev()).has(c) ? '' : c; };
  /** 使用者打的本機路徑 → 家目錄裡的什麼（相對路徑從 base 算起；沒給就是現在所在的目錄） */
  const hp = (p, base) => homePath(USER, p, { cwd: base == null ? cwd() : base, dirs: homeDirSet(dev()) });
  /** 提示字元和 pwd 用的寫法 */
  const where = () => { const c = cwd(); return c.startsWith('/') ? c : c ? '~/' + c : '~'; };
  /** 目錄的絕對路徑：家目錄裡的前面加上 /home/使用者，/tmp 底下的本來就是 */
  const absOf = (dir) => (String(dir).startsWith('/') ? dir : `/home/${USER}${dir ? '/' + dir : ''}`);
  /** 指令後面的路徑（拿掉選項；head / tail 的 -n 5 連數字一起拿掉） */
  const pathsOf = (c, args) => {
    if (c === 'touch') return touchParse(args, { opsOnly: true }).ops; // -d / -t / -r 後面的是時間或參考檔案，不是要 touch 的檔名
    if (c === 'ls') return lsParse(args).ops; // -w 40、-I '*~'、--sort time 後面的不是檔名
    const out = [];
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (((c === 'head' || c === 'tail') && a === '-n') || (c === 'fold' && a === '-w')) { k++; continue; }
      if (a.startsWith('-') && a.length > 1) continue;
      out.push(a);
    }
    return out;
  };
  const flagsOf = (args) => args.filter((a) => a.startsWith('-') && a.length > 1 && !a.startsWith('--')).map((a) => a.slice(1)).join('');
  const ddArgs = (args) => Object.fromEntries(args.filter((a) => a.includes('=')).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]));
  const NAV = new Set(['ls', 'cd', 'pwd', 'mkdir', 'rmdir']);
  /** 這一行是不是在動家目錄裡的檔案。自動化的控制主機（git / terraform / ansible / python）有自己的工作目錄：指到家目錄裡真的有的檔案才算 */
  const isHome = (c, args) => {
    if (!HOME_CMDS.has(c)) return false;
    if (c === 'cd' || c === 'pwd') return !special();
    if (c === 'touch' && !special()) return true; // 家目錄以外的檔名 touch 自己說 Permission denied
    if (c === 'dd') { const of = ddArgs(args).of; return !!of && hp(of).ok; }
    const ps = pathsOf(c, args);
    if (ps.some((p) => !hp(p).ok && hp(p).why === 'outside')) return false; // /etc/… 之類家目錄以外的：別的指令處理
    if (NAV.has(c)) return !special();
    if (!special()) return true;
    const files = homeFiles(dev());
    return ps.some((p) => { const h = hp(p); return h.ok && h.name && !!files[h.key]; });
  };
  /** ~/.ssh/known_hosts：連過的主機（這個檔案不在 d.home 裡，是這台電腦記得的主機金鑰）。Ubuntu 預設把主機名稱雜湊過再存 */
  const KNOWN = '.ssh/known_hosts';
  const knownLines = () => Object.entries(keyt.known()).map(([name, fp]) => knownLine(name, fp));
  /** known_hosts 的一行：|1|鹽|雜湊（HashKnownHosts yes，看不出是哪一台）、金鑰種類、公開金鑰 */
  function knownLine(name, fp) {
    // 這個指紋現在是哪一台設備的：網路設備的主機金鑰是 RSA，Linux 的伺服器是 ED25519
    const owner = Object.values(st().devices).find((x) => hostKey(x) === fp), rsa = !!(owner && owner.mgmt);
    const b64 = (seed, n) => { let h = 2166136261, o = ''; for (let k = 0; k < n; k++) { for (const ch of seed + k) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); o += 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'[(h >>> 7) % 64]; } return o; };
    return `|1|${b64('s' + name, 27)}=|${b64('h' + name, 27)}= ${rsa ? 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC' + b64(fp, 341) : 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI' + b64(fp, 43)}`;
  }
  /** 家目錄裡所有的檔案，加上 known_hosts（有連過主機才有） */
  const allFiles = () => {
    const f = homeFiles(dev()), kl = knownLines();
    return kl.length ? { ...f, [KNOWN]: { size: kl.reduce((a, l) => a + l.length + 1, 0), kind: 'known', lines: kl, t: st().clock || 0 } } : f;
  };
  /** 控制主機的 ls 另外補一行：從別的地方傳回來、放在家目錄裡的檔案 */
  const names = () => Object.keys(dev().home || {}).filter((k) => !k.includes('/')).sort();
  /** 這個目錄現在看不看得到：~/.ssh 第一次用 ssh / ssh-keygen 之後才有 */
  const dirThere = (dir) => !HIDDEN_DIRS.includes(dir) || keyt.sshDir();
  /**
   * shell 會先把萬用字元展開（*.cfg、Downloads/r?.cfg；中間的段也可以有）：一段一段往下找，中間的段只留目錄，
   * 符合的照名稱排好換上去（結尾有 / 的只留目錄）；沒有任何符合的就把那個字原樣交給指令（所以指令會說 No such file or directory）
   */
  const expand = (ps, base) => ps.flatMap((p) => {
    if (!hasGlob(p)) return [p];
    const slash = p.length > 1 && p.endsWith('/'), segs = p.replace(/\/+$/, '').split('/'), first = segs.findIndex(hasGlob), head = segs.slice(0, first).join('/');
    const h = hp(first ? head || '/' : '.', base);
    if (!h.ok || h.name || !dirThere(h.dir)) return [p];
    const files = allFiles(), dirs = homeDirSet(dev());
    let cur = [{ shown: first ? head + '/' : '', dir: h.dir }];
    segs.slice(first).forEach((sg, k, arr) => {
      const last = k === arr.length - 1, next = [];
      for (const c of cur) {
        let hits;
        if (hasGlob(sg)) hits = homeGlob(dev(), c.dir, sg, files).filter((x) => !x.dir || dirThere(x.path));
        else {
          // 沒有萬用字元的那一段：要真的有這個東西（. 與 .. 照樣算）
          const path = walkKey(c.dir, sg), isDir = path != null && (path === '' || dirs.has(path)) && dirThere(path);
          hits = path != null && (isDir || files[path]) ? [{ name: sg, path, dir: isDir }] : [];
        }
        for (const x of hits) if (x.dir || (last && !slash)) next.push({ shown: c.shown + x.name + (!last || slash ? '/' : ''), dir: x.path });
      }
      cur = next;
    });
    return cur.length ? cur.map((c) => c.shown) : [p];
  });

  /**
   * ls（ui/term-ls.js 照 coreutils 9.4 的 ls.c 排版）：這裡給它檔案系統（家目錄、/tmp）。base：sftp / ftp 的 lls 從本機的那個目錄算起。
   * o = { env（環境變數：COLUMNS、TIME_STYLE、QUOTING_STYLE…）, zone（時區，照 TZ）, globs（每個字有沒有沒加引號的萬用字元） }
   */
  function ls(args0, base, o = {}) {
    const d = dev(), s = st(), files = allFiles(), made = d.homeDirs || {};
    // shell 先展開沒有加引號的萬用字元（*.cfg、r?.cfg）：沒有符合的照原樣交給 ls（ls 會說 cannot access）
    const args = o.globs ? args0.flatMap((a, k) => (o.globs[k] ? expand([a], base) : [a])) : args0;
    const hash = (x) => { let v = 2166136261; for (const ch of String(x)) v = Math.imul(v ^ ch.codePointAt(0), 16777619); return v >>> 0; };
    const seed = hash(d.id);
    // ext4 的 inode 編號：根目錄是 2，其他的照路徑固定一個（同一台電腦每次都一樣）
    const inoOf = (abs) => (abs === '/' ? 2 : 1048577 + (hash(seed + abs) % 1900000));
    const tms = (t) => fileMs(s, d, t ?? -1).ms;
    // 奈秒：touch -d / -t 給的整數秒是 .000000000；其他的照那一刻（同一個時刻建的檔案奈秒也一樣，-t 的時候照名稱排）
    const nsOf = (ms) => { const r = Math.round(ms * 1000) / 1000, frac = ((r % 1000) + 1000) % 1000; return frac < 1e-6 ? 0 : Math.floor(frac) * 1e6 + (hash(r) % 1000000); };
    const times = (m, a, c, b) => ({ time: { mtime: m, atime: a, ctime: c, btime: b }, ns: { mtime: nsOf(m), atime: nsOf(a), ctime: nsOf(c), btime: nsOf(b) } });
    // 私鑰和 known_hosts 只有自己能讀；自己 mkdir 的目錄是 775（umask 002）；/tmp 是 root 的 1777
    const fmode = (f) => (f.kind === 'sshkey' || f.kind === 'known' ? '-rw-------' : f.kind === 'sshpub' ? '-rw-r--r--' : '-rw-rw-r--');
    const dmode = (dir) => (dir === '' ? 'drwxr-x---' : dir === '.ssh' ? 'drwx------' : dir === TMP ? 'drwxrwxrwt' : isFixedDir(dir) ? 'drwxr-xr-x' : 'drwxrwxr-x');
    // 目錄的連結數：2 加上裡面的子目錄數（家目錄還有 .cache、.config 之類這裡看不到的）
    const links = (dir) => (dir === '' ? 6 : 2) + homeKids(d, dir, files).dirs.filter((n) => dir !== '' || !isFixedDir(n)).length;
    const dtime = (dir) => Math.max(dirStamp(files, made, dir), dir === '' && dirThere('.ssh') ? dirStamp(files, made, '.ssh') : -1);
    const who = (root) => (root ? { uid: 0, gid: 0, user: 'root', group: 'root' } : { uid: 1000, gid: 1000, user: USER, group: USER });
    /** 目錄：dir 是 null 的是 /home（家目錄的上一層），'/' 是根目錄（/tmp 的上一層） */
    const dirE = (name, dir) => {
      const up = dir == null || dir === '/', m = up ? tms(-1) : tms(dtime(dir)), abs = dir == null ? '/home' : dir === '/' ? '/' : absOf(dir);
      return { name, type: 'd', dir, abs, mode: up ? 'drwxr-xr-x' : dmode(dir), nlink: dir == null ? 3 : dir === '/' ? 22 : links(dir), ...who(up || dir === TMP),
        size: 4096, blocks: 8, ino: inoOf(abs), exec: false, ...times(m, m, m, m) };
    };
    const fileE = (name, key) => {
      const f = files[key], m = tms(f.t), a = f.at != null ? tms(f.at) : m, c = f.ct != null ? tms(f.ct) : m, b = f.bt != null ? tms(f.bt) : Math.min(m, a, c);
      const abs = key.startsWith('/') ? key : absOf(parentOf(key)) + '/' + baseOf(key);
      return { name, type: '-', key, abs, mode: fmode(f), nlink: 1, ...who(false), size: f.size || 0, blocks: Math.ceil((f.size || 0) / 4096) * 8, ino: inoOf(abs), exec: false, ...times(m, a, c, b) };
    };
    /** 指令列上的名稱找不到的時候：上層有一段是檔案的話是 Not a directory */
    const notDir = (p) => {
      const t = String(p), bare = t.replace(/\/+$/, ''), isFile = (x) => { const h = hp(x, base); return h.ok && !!h.name && !!files[h.key]; };
      if (bare !== t && bare && isFile(bare)) return true;
      const parts = bare.split('/');
      for (let k = 1; k < parts.length; k++) { const pre = parts.slice(0, k).join('/'); if (pre && isFile(pre)) return true; }
      return false;
    };
    const fsi = {
      stat: (p) => {
        const h = hp(p, base);
        if (!h.ok) return { err: h.why !== 'outside' && notDir(p) ? 'Not a directory' : 'No such file or directory' };
        if (!h.name) return dirThere(h.dir) ? dirE(p, h.dir) : { err: 'No such file or directory' };
        return files[h.key] ? fileE(p, h.key) : { err: 'No such file or directory' };
      },
      list: (e) => {
        if (e.dir == null || e.dir === '/') return [];
        const kids = homeKids(d, e.dir, files);
        return [...kids.dirs.filter((n) => dirThere(joinPath(e.dir, n))).map((n) => dirE(n, joinPath(e.dir, n))), ...kids.files.map((n) => fileE(n, joinPath(e.dir, n)))];
      },
      dots: (e) => [dirE('.', e.dir), dirE('..', e.dir === TMP ? '/' : e.dir === '' ? null : parentOf(e.dir))],
    };
    const tty = !(env.piped && env.piped());
    const r = lsRun(args, fsi, { tty, cols: env.cols ? env.cols() : 0, env: o.env || {}, now: deviceTime(s, d).ms, zone: o.zone || deviceTime(s, d).tz, seed, host: o.host });
    r.err.forEach((l) => print(l, 'bad'));
    if (r.out) {
      // 終端機上看不到 NUL（--zero）；進管線的照原樣
      const lines = r.out.split('\n'), tail = lines.pop(), show = (l) => (tty ? l.split('\0').join('') : l);
      lines.forEach((l) => print(show(l), 'pre stdout'));
      if (tail) print(show(tail), 'pre stdout nonl');
    }
    env.exit(r.code);
  }

  /** 把一個目錄連同裡面的東西複製到另一個路徑（cp -r、mv、下載整個目錄之後的整理都用它） */
  function copyTree(from, to, keep) {
    const d = dev(), s = st(), files = allFiles(), t = homeTree(d, from, files);
    homeMkdir(s, d, to, true);
    t.dirs.filter((rel) => dirThere(joinPath(from, rel))).forEach((rel) => homeMkdir(s, d, joinPath(to, rel), true));
    for (const rel of t.files) {
      const f = files[joinPath(from, rel)], key = joinPath(to, rel);
      if (keep) (d.home ||= {})[key] = { ...f, ...(f.kind === 'known' ? { kind: 'other' } : {}) }; else homePut(s, d, key, f.kind === 'known' ? { ...f, kind: 'other' } : f);
    }
  }

  /**
   * touch（ui/term-touch.js 解析參數）：沒有的檔案建一個空的（-c / -h 不建），有的改修改時間（現在、-d、-t、-r）；目錄也可以。
   * 家目錄與 /tmp 以外：一般使用者在那些目錄沒有寫入的權限（Permission denied）；sudo 的話說這個模擬沒有那個地方。o = { zone, sudo }
   */
  function touch(args, o) {
    const d = dev(), s = st(), now = deviceTime(s, d).ms;
    const r = touchParse(args, { zone: o.zone || { off: 0, name: 'UTC' }, nowMs: now, refMs: (n) => statTime(n), refAtMs: (n) => statATime(n) });
    r.out.forEach((l) => print(l, 'pre stdout'));
    r.err.forEach((l) => print(l, 'bad stderr'));
    if (r.code != null) { env.exit(r.code); return; }
    // 指定的時間 → 這台電腦的模擬時鐘（fileMs 反過來算；-1 是「關卡開始之前」的記號，避開它）
    let t = r.when == null ? s.clock || 0 : (s.clock || 0) - (now - r.when) / 1000;
    if (t === -1) t = -1.001;
    let ta = r.whenA == null ? t : (s.clock || 0) - (now - r.whenA) / 1000; // -r：存取時間照參考檔案的存取時間
    if (ta === -1) ta = -1.001;
    const files = allFiles();
    let ok = true;
    // -c 的時候不開檔案、直接設時間（utimensat）：失敗的訊息是 setting times of
    const fail = (p, why) => { print(`touch: ${r.noCreate ? 'setting times of' : 'cannot touch'} ${quoteaf(p)}: ${why}`, 'bad'); ok = false; };
    for (const p of r.ops) {
      if (p === '-') continue; // 標準輸出（終端機）的時間
      const h = hp(p);
      if (!h.ok && h.why === 'outside') {
        if (o.sudo) { hint(`這個模擬的電腦裡只有家目錄（~）和 /tmp 可以放檔案：${p} 沒有建（實機的 root 可以）`); ok = false; } else fail(p, 'Permission denied');
        continue;
      }
      if (!h.ok) { if (!r.noCreate) fail(p, 'No such file or directory'); continue; }
      if (!h.name) {
        // 目錄：改它的修改時間（自己建的目錄才記得住時間）
        if (r.mtime && d.homeDirs && Object.hasOwn(d.homeDirs, h.dir)) d.homeDirs[h.dir] = t;
        continue;
      }
      if (isBuiltin(h.key)) { fail(p, 'Permission denied'); hint('這個檔案是 IT 放的公司根憑證，留著'); continue; }
      if (h.key === KNOWN && files[KNOWN]) continue;
      const f = (d.home || {})[h.key];
      // utimensat：改了哪個時間就設哪個；狀態改變的時間（ctime）一定是現在
      if (f) { if (r.mtime) f.t = t; if (r.atime) f.at = ta; f.ct = s.clock || 0; continue; }
      if (r.noCreate) continue;
      homePut(s, d, h.key, { size: 0, md5: md5Of(''), kind: 'other', lines: [] }, r.mtime ? t : s.clock || 0);
      if (r.atime) d.home[h.key].at = ta;
    }
    env.commit();
    env.exit(ok ? 0 : 1);
  }

  /** 家目錄（和 /tmp）裡的檔案：ls、cd、pwd、mkdir、rmdir、cat / head / tail、fold、rm、mv、cp、md5sum、dd、touch。o = { zone, sudo }（touch 用） */
  function home(c, args, o = {}) {
    if (c === 'touch') { touch(args, o); return; }
    const d = dev(), s = st(), files = allFiles(), flags = flagsOf(args);
    const ps = c === 'cd' || c === 'mkdir' || c === 'rmdir' ? pathsOf(c, args) : expand(pathsOf(c, args));
    const need = (p, what) => {
      const h = hp(p);
      if (!h.ok || (h.name && !files[h.key]) || (!h.name && !dirThere(h.dir))) { print(`${what}: ${c === 'rm' ? `cannot remove '${p}'` : c === 'cp' || c === 'mv' ? `cannot stat '${p}'` : p}: No such file or directory`, 'bad'); return null; }
      if (!h.name) { print(`${what}: ${c === 'rm' ? `cannot remove '${p}'` : p}: Is a directory`, 'bad'); return null; }
      return h;
    };
    if (c === 'ls') { ls(args, null, o); return; }
    if (c === 'pwd') { print(absOf(cwd()), 'pre'); return; }
    if (c === 'cd') {
      const p = ps[0], was = cwd(), go = (to) => { (app.cwdOld ||= {})[d.id] = was; (app.cwd ||= {})[d.id] = to; };
      if (ps.length > 1) { print('bash: cd: too many arguments', 'bad'); return; }
      if (p == null || p === '~') { go(''); return; }
      if (p === '-') { const old = (app.cwdOld || {})[d.id] || ''; go(homeDirSet(d).has(old) ? old : ''); print(absOf(cwd()), 'pre'); return; }
      const h = hp(p);
      if (h.ok && !h.name && dirThere(h.dir)) { go(h.dir); return; }
      if (!h.ok && h.why === 'outside') { print(`bash: cd: ${p}: Permission denied`, 'bad'); hint('這個模擬的電腦只有家目錄（~）、它底下的目錄和 /tmp 可以進去'); return; }
      print(`bash: cd: ${p}: ${h.ok && files[h.key] ? 'Not a directory' : 'No such file or directory'}`, 'bad');
      return;
    }
    if (c === 'mkdir') {
      if (!ps.length) { print('mkdir: missing operand', 'bad'); print("Try 'mkdir --help' for more information.", 'bad'); return; }
      const par = /p/.test(flags) || args.includes('--parents'), loud = /v/.test(flags);
      for (const p of ps) {
        // 路徑算成相對於家目錄的（. 與 .. 算掉）；上層的目錄要已經有了，-p 的話一路做下來
        const parts = relOf(p), fail = (why) => print(`mkdir: cannot create directory '${p}': ${why}`, 'bad');
        if (!parts) { fail('Permission denied'); hint('這個模擬的電腦只能在家目錄（~）和 /tmp 底下建目錄'); continue; }
        const path = parts.join('/');
        if (path === '.ssh' && !dirThere('.ssh')) { (d.homeDirs ||= {})['.ssh'] = s.clock || 0; if (loud) print(`mkdir: created directory '${p}'`, 'pre'); continue; }
        if (!path || (homeDirSet(d).has(path) && dirThere(path))) { if (!par) fail('File exists'); continue; }
        const r = homeMkdir(s, d, path, par);
        if (!r.ok) { fail(r.err === 'exists' ? 'File exists' : r.err === 'notdir' ? 'Not a directory' : 'No such file or directory'); continue; }
        const shown = (m) => (par ? (p.startsWith('~/') || p.startsWith('/') ? absOf(m) : m.slice(Math.max(0, path.length - p.replace(/\/+$/, '').length))) : p);
        if (loud) r.made.forEach((m) => print(`mkdir: created directory '${shown(m)}'`, 'pre'));
      }
      env.commit();
      return;
    }
    if (c === 'rmdir') {
      if (!ps.length) { print('rmdir: missing operand', 'bad'); return; }
      for (const p of ps) {
        const h = hp(p), fail = (why) => print(`rmdir: failed to remove '${p}': ${why}`, 'bad');
        if (!h.ok || (h.name && !files[h.key]) || (!h.name && !dirThere(h.dir))) { fail('No such file or directory'); continue; }
        if (h.name) { fail('Not a directory'); continue; }
        const kids = homeKids(d, h.dir, files);
        if (kids.dirs.filter((n) => dirThere(joinPath(h.dir, n))).length || kids.files.length) { fail('Directory not empty'); continue; }
        if (h.dir === TMP) { fail('Permission denied'); continue; } // /tmp 在 / 底下：只有 root 能刪
        if (!h.dir || isFixedDir(h.dir)) { fail(h.dir ? 'Operation not permitted' : 'Invalid argument'); if (h.dir) hint(`${h.dir} 是本來就有的目錄，這個模擬裡留著`); continue; }
        homeRmTree(d, h.dir);
      }
      env.commit();
      return;
    }
    if (c === 'cat' || c === 'less' || c === 'more' || c === 'head' || c === 'tail') {
      if (!ps.length) { print(`用法：${c} <檔名>（ls 看這個目錄裡有哪些檔案）`, 'warn'); return; }
      const ni = args.indexOf('-n'), n = c === 'head' || c === 'tail' ? Math.max(1, +(ni >= 0 ? args[ni + 1] : (args.find((a) => /^-\d+$/.test(a)) || '').slice(1)) || 10) : 0;
      for (const p of ps) {
        const h = need(p, c);
        if (!h) continue;
        const f = files[h.key];
        if (ps.length > 1 && (c === 'head' || c === 'tail')) print(`==> ${p} <==`, 'pre');
        if (f.kind === 'cert') { CERT_LINES.forEach((l) => print(l, 'pre')); continue; }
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
      const rec = /[rR]/.test(flags), force = /f/.test(flags);
      for (const p of ps) {
        const h = hp(p);
        if (!h.ok || (h.name && !files[h.key]) || (!h.name && !dirThere(h.dir))) { if (!force) print(`rm: cannot remove '${p}': No such file or directory`, 'bad'); continue; }
        if (!h.name) {
          // 目錄：要 -r，連裡面的東西一起刪
          if (!rec) { print(`rm: cannot remove '${p}': Is a directory`, 'bad'); continue; }
          if (!h.dir) { print(`rm: refusing to remove '.' or '..' directory: skipping '${p}'`, 'bad'); continue; }
          if (h.dir === '.ssh') { const k = keyt.known(); for (const ip of Object.keys(k)) delete k[ip]; }
          homeRmTree(d, h.dir);
          if (h.dir === TMP) { print(`rm: cannot remove '${p}': Permission denied`, 'bad'); continue; } // 裡面的東西刪掉了；/tmp 本身在 / 底下，只有 root 能刪
          if (isFixedDir(h.dir) && h.dir !== '.ssh') hint(`${h.dir} 裡面的東西刪掉了；目錄本身是本來就有的，這個模擬裡留著`);
          continue;
        }
        if (isBuiltin(h.key)) { print(`rm: cannot remove '${p}': Operation not permitted`, 'bad'); hint('這個檔案是 IT 放的公司根憑證，留著'); continue; }
        if (h.key === KNOWN) { const k = keyt.known(); for (const ip of Object.keys(k)) delete k[ip]; continue; } // 連過的主機全部忘掉：下次連又會問一次指紋
        delete d.home[h.key];
      }
      env.commit();
      return;
    }
    if (c === 'cp' || c === 'mv') {
      if (ps.length < 2) { print(ps.length ? `${c}: missing destination file operand after '${ps[0]}'` : `${c}: missing file operand`, 'bad'); hint(`用法：${c} <來源> <目的>${c === 'cp' ? '（整個目錄要加 -r）' : ''}`); return; }
      const rec = c === 'cp' && /[rRa]/.test(flags), verb = c === 'cp' ? 'copy' : 'move';
      const dst = ps[ps.length - 1], b = hp(dst), into = b.ok && !b.name && dirThere(b.dir);
      if (ps.length > 2 && !into) { print(`${c}: target '${dst}'${b.ok && b.name && files[b.key] ? ' is not a directory' : ': No such file or directory'}`, 'bad'); return; }
      for (const sp of ps.slice(0, -1)) {
        const a = hp(sp);
        if (!a.ok || (a.name && !files[a.key]) || (!a.name && !dirThere(a.dir))) { print(`${c}: cannot stat '${sp}': No such file or directory`, 'bad'); continue; }
        if (!b.ok) { print(`${c}: cannot ${a.name ? (c === 'cp' ? 'create regular file' : 'move') : c === 'cp' ? 'create directory' : 'move'} '${dst}': ${b.why === 'outside' ? 'Permission denied' : 'No such file or directory'}`, 'bad'); continue; }
        if (!a.name) {
          // 來源是目錄：目的已經是目錄就放進去，不然就是做成那個名字
          if (c === 'cp' && !rec) { print(`cp: -r not specified; omitting directory '${sp}'`, 'bad'); continue; }
          const to = into ? joinPath(b.dir, a.dir ? baseOf(a.dir) : USER) : b.key;
          if (!a.dir || to === a.dir || to.startsWith(a.dir + '/')) { print(c === 'cp' ? `cp: cannot copy a directory, '${sp}', into itself, '${into ? `${dst.replace(/\/+$/, '')}/${baseOf(a.dir) || USER}` : dst}'` : `mv: cannot move '${sp}' to a subdirectory of itself, '${into ? `${dst.replace(/\/+$/, '')}/${baseOf(a.dir) || USER}` : dst}'`, 'bad'); continue; }
          if (files[to]) { print(`${c}: cannot overwrite non-directory '${into ? `${dst.replace(/\/+$/, '')}/${baseOf(a.dir)}` : dst}' with directory '${sp}'`, 'bad'); continue; }
          if (c === 'mv' && a.dir === TMP) { print(`mv: cannot move '${sp}' to '${dst}': Permission denied`, 'bad'); continue; }
          if (c === 'mv' && isFixedDir(a.dir)) { print(`mv: cannot move '${sp}': Operation not permitted`, 'bad'); hint(`${a.dir} 是本來就有的目錄，這個模擬裡不能改名或搬走`); continue; }
          if (c === 'mv' && homeDirSet(d).has(to) && !isEmptyHome(to)) { print(`mv: cannot overwrite '${into ? `${dst.replace(/\/+$/, '')}/${baseOf(a.dir)}` : dst}': Directory not empty`, 'bad'); continue; }
          copyTree(a.dir, to, c === 'mv');
          if (c === 'mv') homeRmTree(d, a.dir);
          continue;
        }
        const key = into ? joinPath(b.dir, a.name) : b.key;
        if (key === a.key) { print(`${c}: '${sp}' and '${into ? `${dst.replace(/\/+$/, '')}/${a.name}` : dst}' are the same file`, 'bad'); continue; }
        if (isBuiltin(key) || (c === 'mv' && (isBuiltin(a.key) || a.key === KNOWN))) { print(`${c}: cannot ${c === 'cp' ? 'create regular file' : verb} '${c === 'mv' && (isBuiltin(a.key) || a.key === KNOWN) ? sp : dst}': Operation not permitted`, 'bad'); continue; }
        if (homeDirSet(d).has(key)) { print(`${c}: cannot overwrite directory '${into ? `${dst.replace(/\/+$/, '')}/${a.name}` : dst}' with non-directory`, 'bad'); continue; }
        const f = files[a.key].kind === 'known' ? { ...files[a.key], kind: 'other' } : files[a.key];
        // mv 是改名（同一個 inode）：時間都不變，只有狀態改變的時間（ctime）是現在
        if (c === 'mv') { (d.home ||= {})[key] = { ...f, ct: s.clock || 0 }; delete d.home[a.key]; } else homePut(s, d, key, f);
      }
      env.commit();
      return;
    }
    if (c === 'dd') {
      const kv = ddArgs(args), unit = { k: 1000, K: 1024, M: 1024 ** 2, G: 1024 ** 3 }, bm = String(kv.bs || '512').match(/^(\d+)([kKMG]?)B?$/);
      const bs = bm ? +bm[1] * (unit[bm[2]] || 1) : 0, count = +kv.count || 0, bytes = bs * count, h = hp(kv.of || '');
      if (!bs || !count || !h.ok || !h.name || !/^\/dev\/(zero|urandom|random)$/.test(kv.if || '')) { print('用法：dd if=/dev/zero of=<檔名> bs=1M count=100（做一個 100 MB 的測試檔）', 'warn'); return; }
      if (isBuiltin(h.key)) { print(`dd: failed to open '${kv.of}': Permission denied`, 'bad'); return; }
      if (bytes > 200 * 1024 ** 3) { print(`dd: error writing '${kv.of}': No space left on device`, 'bad'); hint('這台電腦的硬碟放不下這麼大的檔案（上限 200 GB）'); return; }
      homePut(s, d, h.key, { size: bytes, md5: md5Of(`dd:${kv.if}:${bytes}:${kv.if === '/dev/zero' ? '' : s.clock}`), kind: 'other' });
      const secs = Math.max(0.0004, bytes / (kv.if === '/dev/zero' ? 2.1e9 : 4.6e8)), mib = bytes / 1024 ** 2, rate = bytes / secs;
      // GNU dd 的 human_readable：10 以下留一位小數（3.0 KiB）；速率也自動換單位（500 B/s、9.8 kB/s、2.1 GB/s）；秒數是 %g
      const dec = (v, u) => `${v >= 10 ? Math.round(v) : (Math.round(v * 10) / 10).toFixed(1)} ${u}`;
      const si = (v, u) => (v >= 1e9 ? dec(v / 1e9, 'G' + u) : v >= 1e6 ? dec(v / 1e6, 'M' + u) : v >= 1e3 ? dec(v / 1e3, 'k' + u) : `${Math.round(v)} ${u}`);
      print(`${count}+0 records in`); print(`${count}+0 records out`);
      print(`${bytes} ${bytes === 1 ? 'byte' : 'bytes'}${bytes >= 1000 ? ` (${si(bytes, 'B')}${bytes >= 1024 ? `, ${mib >= 1024 ? dec(mib / 1024, 'GiB') : mib >= 1 ? dec(mib, 'MiB') : dec(bytes / 1024, 'KiB')}` : ''})` : ''} copied, ${String(+secs.toPrecision(6))} s, ${si(rate, 'B')}/s`);
      env.commit();
    }
  }

  /** 這一行指到家目錄、/tmp 以外的地方（/etc/passwd、/var/log/syslog、/opt）：別的指令都沒有處理的話由 outside 回答 */
  const farOf = (c, args) => pathsOf(c, args).filter((p) => { const h = hp(p); return !h.ok && h.why === 'outside'; });
  const isOutside = (c, args) => HOME_CMDS.has(c) && c !== 'cd' && c !== 'pwd' && c !== 'touch' && farOf(c, args).length > 0;
  const READ_CMDS = new Set(['ls', 'cat', 'head', 'tail', 'less', 'more', 'md5sum', 'fold']);
  /** 一般使用者寫不進去的系統目錄（cp 到這些目錄：檔名接在後面） */
  const SYS_DIRS = new Set(['/', '/etc', '/usr', '/usr/bin', '/usr/sbin', '/usr/local', '/usr/local/bin', '/usr/local/sbin', '/usr/share', '/opt', '/srv', '/var', '/var/log', '/var/lib', '/root', '/boot', '/mnt', '/media', '/home', '/bin', '/sbin', '/lib']);
  /**
   * 讀的指令（cat / ls / head …）：家目錄裡的照樣做，家目錄以外的說這個模擬沒有它的內容（不假裝它不存在）；
   * 寫的指令（rm / mkdir / cp / mv / dd）：一般使用者在系統目錄沒有寫入的權限，和實機一樣 Permission denied；sudo 的話說沒有模擬
   */
  function outside(c, args, sudo, o = {}) {
    const ps = pathsOf(c, args), far = farOf(c, args), near = ps.filter((p) => !far.includes(p));
    const nope = (what) => { hint(`這個模擬的電腦只有家目錄（~）、/tmp，和 /etc/resolv.conf、/etc/hostname、/etc/hosts、/etc/os-release、/etc/passwd、/etc/group、/etc/fstab 這幾個系統檔：${what} 沒有模擬（實機上有）`); env.exit(1); };
    if (READ_CMDS.has(c)) {
      const keep = args.map((a) => !far.includes(a));
      if (near.length) home(c, args.filter((_, k) => keep[k]), { ...o, globs: o.globs ? o.globs.filter((_, k) => keep[k]) : null });
      nope(far.join('、'));
      return;
    }
    if (sudo) { nope(far.join('、')); return; }
    const denied = (t) => print(`${t}: Permission denied`, 'bad');
    if (c === 'rm') far.forEach((x) => denied(`rm: cannot remove '${x}'`));
    else if (c === 'rmdir') far.forEach((x) => denied(`rmdir: failed to remove '${x}'`));
    else if (c === 'mkdir') far.forEach((x) => denied(`mkdir: cannot create directory '${x}'`));
    else if (c === 'dd') denied(`dd: failed to open '${far[0]}'`);
    else if (c === 'cp' || c === 'mv') {
      const dst = ps[ps.length - 1], srcs = ps.slice(0, -1);
      if (!far.includes(dst) || srcs.some((x) => far.includes(x))) { nope(far.join('、')); return; }
      const into = dst.endsWith('/') || SYS_DIRS.has(dst);
      for (const sp of srcs) {
        const to = into ? `${dst.replace(/\/+$/, '')}/${sp.replace(/\/+$/, '').split('/').pop()}` : dst;
        denied(c === 'cp' ? `cp: cannot create regular file '${to}'` : `mv: cannot move '${sp}' to '${to}'`);
      }
    }
    env.exit(1);
  }
  /** 家目錄裡的一個目錄是不是空的 */
  const isEmptyHome = (dir) => { const k = homeKids(dev(), dir, allFiles()); return !k.dirs.length && !k.files.length; };
  /** 使用者打的路徑 → 相對於家目錄的一段一段（不管有沒有這些目錄；/tmp 底下的第一段是 '/tmp'）；家目錄與 /tmp 以外回傳 null */
  const relOf = (p) => {
    let s = String(p ?? '').trim(), base = cwd();
    const abs = '/home/' + USER;
    if (s === '~' || s === abs || s === abs + '/') return [];
    if (s.startsWith('~/')) { s = s.slice(2); base = ''; } else if (s.startsWith(abs + '/')) { s = s.slice(abs.length + 1); base = ''; } else if (s === TMP || s.startsWith(TMP + '/')) base = '/'; else if (s.startsWith('/')) return null;
    const k = walkKey(base, s);
    if (k == null) return null;
    if (!k) return [];
    const parts = k.split('/');
    return k.startsWith('/') ? ['/' + parts[1], ...parts.slice(2)] : parts;
  };

  // ───────────────────────── SSH：連線、主機金鑰、密碼 ─────────────────────────

  const askPass = (x) => { x.stage = 'pass'; print(`${x.user}@${String(x.host).toLowerCase()}'s password:`); };

  /** scp / sftp 共用：解析名稱、連到 TCP 22（沒有回答就停在那裡重送 SYN）、確認主機金鑰、問密碼。被 Ctrl+C 打斷回傳 false */
  async function sshStart(tool, R, o, line, job) {
    const d = dev(), closed = () => print(tool === 'sftp' ? 'Connection closed' : o.legacy ? 'lost connection' : 'scp: Connection closed', 'bad');
    // IPv6 的位址（中括號已經拿掉了）直接連；名稱的 IPv6（AAAA）與 IPv4（A）位址照 RFC 6724 排好，一個一個試（-4 / -6 只問那一種）
    const fam = sshFam(o.auth && o.auth.rest) || (o.auth && o.auth.fam) || 0, verbose = !!(o.auth && o.auth.verbose), host = R.host.toLowerCase();
    if ((fam === 4 && parseIp6(R.host) != null) || (fam === 6 && parseIp(R.host) != null)) {
      print(`ssh: Could not resolve hostname ${host}: Address family for hostname not supported`, 'bad'); closed();
      hint(`加了 -${fam} 只用 IPv${fam}：拿掉 -${fam}，或改用 -${10 - fam}`);
      return undefined;
    }
    const r0 = resolveAll(st(), d.id, R.host, fam);
    if (!r0.ok) {
      print(`ssh: Could not resolve hostname ${host}: ${R.bare6 ? 'Name or service not known' : gaiText(r0)}`, 'bad'); closed();
      hint(R.bare6 ? `${tool} 把第一個冒號當成主機和路徑的分界：主機變成「${R.host}」。IPv6 的位址要加中括號，例如 ${tool === 'scp' ? `scp r1-confg ${R.user}@[2001:db8::10]:` : `sftp ${R.user}@[2001:db8::10]`}` : r0.reason);
      return undefined;
    }
    const title = `${d.name}> ${line}`;
    let c = null, ip = '', v6 = false, w = null;
    for (let i = 0; i < r0.addrs.length; i++) {
      const a = r0.addrs[i], last = i === r0.addrs.length - 1;
      v6 = a.v6; ip = addrText(a);
      if (verbose) print(`debug1: Connecting to ${host} [${ip}] port 22.`, 'dim');
      c = sshOpen(st(), d.id, a.ip, R.user);
      app.showTrace(title, [...(i ? [] : r0.log), ...c.res.log], [...(i ? [] : r0.hops), ...c.res.hops], c.res);
      // SYN 沒有回答：和 ssh 一樣停在這裡等重送
      w = await env.waitConn(c.res, { v6, dst: v6 ? a.ip : undefined, run: (s, extra) => (c = sshOpen(s, d.id, a.ip, R.user, extra)).res, title, timeout: o.timeout, by: `ConnectTimeout=${o.timeout}`, opt: `${tool} -o ConnectTimeout=3 ${o.rest}` });
      if (w.aborted) return false;
      const e = c.ok ? null : connErrno(c.res, d.id, v6);
      if (c.ok || (!c.refused && e === 'reset')) break;
      if (verbose) print(`debug1: connect to address ${ip} port 22: ${c.refused ? 'Connection refused' : e && e !== 'timeout' ? CONN_ERR[e] : 'Connection timed out'}`, 'dim');
      if (last) break;
      hint(nextNote(tool, R.host, { v6, shown: ip, w, reason: c.reason, r0 }));
    }
    if (c.ok && verbose) print('debug1: Connection established.', 'dim');
    if (!c.ok) {
      const e = connErrno(c.res, d.id, v6);
      if (!c.refused && e === 'reset') { print('kex_exchange_identification: read: Connection reset by peer', 'bad'); print(`Connection reset by ${ip} port 22`, 'bad'); closed(); hint(env.RESET_NOTE + c.reason); return undefined; }
      print(`ssh: connect to host ${host} port 22: ${c.refused ? 'Connection refused' : e && e !== 'timeout' ? CONN_ERR[e] : 'Connection timed out'}`, 'bad');
      closed();
      env.unrHint(c.res, v6);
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
      if (hk === 'changed') hint(`${R.host} 現在是另一台設備在回應（金鑰和上次不一樣）。確定是設備換過的話，輸入 ssh-keygen -R ${R.host.toLowerCase()} 把舊的紀錄刪掉再連一次`);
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
    // 兩邊各自「現在所在的目錄」：對方那邊（cd 換，相對於登入之後的目錄）和 sftp 自己的本機目錄（lcd 換；一開始是 shell 的目錄，換了也不影響 shell）
    x.rcwd = '';
    x.lcwd = cwd();
    // sftp 帳號@主機:路徑 —— 是目錄就直接 cd 進去，是檔案就抓下來然後結束
    if (x.job && x.job.path) {
      const k = sshStat(st(), x.conn, x.job.path, '');
      if (k.kind === 'dir') { x.rcwd = k.path; print(`Changing to: ${rabs(x, k.path)}`); return; }
      sftpGet(x, [x.job.path]);
      if (sess() === x) { remoteClose(st(), x.conn); env.commit(); end(x); }
    }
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
    const key = lp.name ? lp.key : joinPath(lp.dir, name);
    if (isBuiltin(key)) { print(`${pre}open local "${shown || key}": Permission denied`, 'bad'); return null; }
    return key;
  };
  /** 對方那邊的絕對路徑（給訊息用）：rel 是相對於登入之後的目錄 */
  const rabs = (x, rel) => { const h0 = remoteHome(st(), x.conn); return rel ? `${h0}/${rel}` : h0; };
  /** sftp 照使用者打的寫法算絕對路徑（OpenSSH 的 make_absolute：前面接上現在的目錄，. 與 .. 不整理） */
  const rmake = (x, p) => (String(p).startsWith('/') ? String(p) : `${rabs(x, x.rcwd || '')}/${p}`);
  const RECURSE = '整個目錄要加 -r（scp -r、sftp 的 get -R / put -R）';
  /**
   * 整個目錄要下載到本機一個已經有的「檔案」：mkdir 遇到已經有的東西不算錯（EEXIST），接著裡面的每一個東西都放不進去
   * （OpenSSH 的 download_dir_internal）。verbose：sftp 的 get -R 會印 Retrieving
   */
  const intoFile = (x, rel, shown, pre, verbose) => {
    const absr = rabs(x, rel), l = sshList(st(), x.conn, '.', rel);
    for (const row of l.ok ? l.rows : []) {
      if (row.dir) { if (verbose) print(`Retrieving ${absr}/${row.name}`); print(`${pre}mkdir ${shown}/${row.name}: Not a directory`, 'bad'); continue; }
      print(`${pre}open local "${shown}/${row.name}": Not a directory`, 'bad');
      print(`${pre}Download of file ${absr}/${row.name} to ${shown}/${row.name} failed`, 'bad');
    }
    hint(`本機的 ${shown} 是一個檔案，不是目錄：裡面放不了東西。換一個名字，或先把它 rm 掉`);
  };

  // ───────────────────────── scp ─────────────────────────

  /** scp 傳不了的時候印的那一行（照 OpenSSH 9.6；legacy 是 -O 的舊協定） */
  function scpErr(r, dir, rpath, legacy) {
    if (r.err === 'subsystem') { print('subsystem request failed on channel 0', 'bad'); print('scp: Connection closed', 'bad'); }
    else if (r.err === 'disabled') print('Administratively disabled.', 'bad');
    else if (r.err === 'priv') print('Privilege denied.', 'bad');
    else if (r.err === 'nxexec') { print(`Syntax error while parsing 'scp ${dir === 'get' ? '-f' : '-t'} ${rpath}'`, 'bad'); print('', 'bad'); print('Cmd exec error.', 'bad'); }
    else if (r.err === 'fgdenied') print('501-Permission Denied', 'bad');
    else if (r.err === 'notfile') print(legacy ? `scp: ${rpath}: not a regular file` : `scp: download ${r.abs || rpath}: not a regular file`, 'bad');
    else if (r.err === 'isdir') print(legacy ? `scp: ${rpath}: Is a directory` : `scp: dest open "${r.abs || rpath}": Failure`, 'bad');
    else if (r.err === 'nospace') print(`scp: ${rpath}: No space left on device`, 'bad');
    else if (r.err === 'notcfg') print(`scp: ${rpath}: Invalid argument`, 'bad');
    else print(dir === 'put' && !legacy ? `scp: dest open "${r.abs || rpath}": No such file or directory` : `scp: ${rpath}: No such file or directory`, 'bad');
    hint(r.reason);
  }
  /**
   * 一個檔案傳完（或沒傳成）：印進度列（只寫檔名，不寫目錄）、時間往前走、下載的放進家目錄（key）。
   * 回傳 'stalled'（卡住了，連線已經收掉）、false（這一個失敗了）或 true
   */
  function scpOne(x, r, dir, shownName, rpath, legacy, key) {
    showXfer(x, r);
    if (!r.ok) {
      if (r.err === 'stall') { stalled(x, r, shownName); return 'stalled'; }
      scpErr(r, dir, rpath, legacy);
      return false;
    }
    // 0 位元組的檔案下載下來沒有進度列（OpenSSH 的 sftp_download 只在大小不是 0 的時候畫）
    if (!x.o.quiet && (dir === 'put' || r.bytes || legacy)) meter(dir === 'get' ? r.name : shownName, r);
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
    return true;
  }

  function doScp(x) {
    const { dir } = x.job, legacy = !!x.o.legacy, conn = x.conn;
    const g = sshGate(st(), conn, legacy);
    if (g) scpErr(g, dir, dir === 'get' ? x.job.srcs[0] : x.job.dst, legacy);
    else if ((dir === 'put' ? scpPut(x, legacy) : scpGet(x, legacy)) === 'stalled') return; // stalled() 已經把連線收掉了
    remoteClose(st(), conn);
    env.commit();
    end(x);
  }

  /** scp 上傳：每一個來源（本機的檔案，-r 的話也可以是目錄）傳到對方的 dst。回傳 'stalled'（卡住，連線已經收掉）或 undefined */
  function scpPut(x, legacy) {
    const { srcs, dst, rec } = x.job, s = st(), conn = x.conn, files = allFiles(), to = dst || '.';
    let t = sshStat(s, conn, to, '');
    // 好幾個來源：目的要是目錄（還沒有的話 scp 自己建一個，什麼都不說；是檔案或建不了就整個結束）
    if (srcs.length > 1 && t.kind !== 'dir') {
      if (!conn.files) { print(`scp: ${to}: Not a directory`, 'bad'); return undefined; }
      const m = sshMkdir(s, conn, to, '');
      if (!m.ok) { print(`scp: remote mkdir "${rmake(x, to)}": ${m.err === 'exists' ? 'Failure' : 'No such file or directory'}`, 'bad'); return undefined; }
      t = sshStat(s, conn, to, '');
    }
    for (const p of srcs) {
      const lp = hp(p), there = lp.ok && (lp.name ? !!files[lp.key] : dirThere(lp.dir));
      // 本機沒有這個東西：SFTP 模式的 scp 直接結束（後面的也不傳了），舊協定只跳過這一個
      if (!there) { print(legacy ? `scp: ${p}: No such file or directory` : `scp: stat local "${p}": No such file or directory`, 'bad'); if (legacy) continue; return undefined; }
      if (lp.name) {
        // 一個檔案：目的是目錄就放進去（檔名照本機的），不然就是那個名字
        const r = sshXfer(st(), conn, { dir: 'put', path: to, file: files[lp.key], base: lp.name, legacy });
        const abs = t.kind === 'dir' ? rabs(x, joinPath(t.path, lp.name)) : rmake(x, to);
        const ok = scpOne(x, { ...r, abs }, 'put', lp.name, to, legacy);
        if (ok === 'stalled') return 'stalled';
        if (ok === false && !legacy) print(`scp: failed to upload file ${p} to ${to}`, 'bad');
        continue;
      }
      if (!rec) {
        print(legacy ? `scp: ${p}: not a regular file` : `scp: local "${p}" is not a regular file`, 'bad');
        if (!legacy) print(`scp: failed to upload file ${p} to ${to}`, 'bad');
        hint(RECURSE);
        continue;
      }
      if (!conn.files) { print(`scp: ${to}: Permission denied`, 'bad'); hint(`${x.host} 是網路設備：這個模擬裡它的 flash 沒有子目錄，scp -r 傳不上去。一個一個檔案傳`); continue; }
      // scp -r：目的已經是目錄就放在它裡面（和 cp -r 一樣），還沒有的話就用目的的名字
      const root = t.kind === 'dir' ? joinPath(t.path, baseOf(lp.dir) || USER) : t.path, rs = t.kind === 'bad' ? t : sshStat(s, conn, root, '');
      if (rs.kind === 'bad' || rs.kind === 'file') {
        // 上一層不存在：對方的 realpath 就失敗了；已經有同名的檔案：建不了目錄
        const absd = t.kind === 'dir' ? rabs(x, root) : rmake(x, to);
        if (rs.kind === 'file') print(`scp: "${absd}" exists but is not a directory`, 'bad');
        else { print(`scp: realpath ${absd}: No such file`, 'bad'); print(`scp: upload "${absd}": path canonicalization failed`, 'bad'); }
        print(`scp: failed to upload directory ${p} to ${to}`, 'bad');
        if (rs.kind === 'bad') hint(`${x.host} 上沒有 ${to} 的上一層目錄：scp -r 只會建最後那一層`);
        continue;
      }
      if (scpPutTree(x, lp.dir, root, legacy) === 'stalled') return 'stalled';
    }
    return undefined;
  }
  /** scp -r 上傳一個目錄：對方那邊先建目錄（不說話），再一個一個檔案傳（進度列只寫檔名） */
  function scpPutTree(x, from, root, legacy) {
    const s = st(), conn = x.conn, files = allFiles(), t = homeTree(dev(), from, files);
    sshMkdir(s, conn, root, '');
    for (const rel of t.dirs) sshMkdir(s, conn, joinPath(root, rel), '');
    for (const rel of t.files) {
      const r = sshXfer(st(), conn, { dir: 'put', path: joinPath(root, rel), file: files[joinPath(from, rel)], base: baseOf(rel), legacy });
      if (scpOne(x, r, 'put', baseOf(rel), joinPath(root, rel), legacy) === 'stalled') return 'stalled';
    }
    env.commit();
    return undefined;
  }

  /** scp 下載：對方的每一個來源（可以有萬用字元；-r 的話也可以是目錄）放到本機的 dst。回傳 'stalled' 或 undefined */
  function scpGet(x, legacy) {
    const { srcs, dst, rec } = x.job, s = st(), conn = x.conn, files = allFiles(), lh = hp(dst);
    if (!lh.ok && lh.why === 'outside') { print(`scp: open local "${dst}": Permission denied`, 'bad'); hint('這個模擬裡只能放在家目錄（. 或 ~）和它底下的目錄'); return undefined; }
    let ldir = lh.ok && !lh.name && dirThere(lh.dir); // 本機的目的是一個已經有的目錄
    // 好幾個來源：本機的目的一定要是目錄（scp 一開始就檢查，這一行沒有 scp: 開頭）
    if (srcs.length > 1 && !ldir) { print(`${dst}: ${lh.ok && lh.name && files[lh.key] ? 'Not a directory' : 'No such file or directory'}`, 'bad'); return undefined; }
    const items = [];
    for (const p of srcs) {
      const gl = sshGlob(s, conn, p, '');
      if (gl) {
        // 萬用字元在對方那邊展開；一個都沒有就是 No such file or directory
        if (!gl.length) { print(`scp: ${p}: No such file or directory`, 'bad'); continue; }
        if (gl.length > 1 && !ldir) {
          // 好幾個符合：目的已經是檔案就不行；還沒有的話 scp 把它建成目錄
          if (lh.ok && lh.name && files[lh.key]) { print(`scp: Multiple files match pattern, but destination "${dst}" is not a directory`, 'bad'); return undefined; }
          const m = lh.ok && lh.name ? homeMkdir(st(), dev(), lh.key, false) : { ok: false };
          if (!m.ok) { print(`scp: local mkdir "${dst}": ${!lh.ok && lh.why === 'outside' ? 'Permission denied' : 'No such file or directory'}`, 'bad'); return undefined; }
          Object.assign(lh, { dir: lh.key, name: '', key: '' });
          ldir = true;
        }
        gl.forEach((y) => items.push({ p: y.shown, path: y.path, dir: y.dir }));
        continue;
      }
      const k = sshStat(s, conn, p, '');
      items.push(k.kind === 'dir' ? { p, path: k.path, dir: true } : { p, path: p, dir: false });
    }
    for (const it of items) {
      if (it.dir) {
        if (!rec) { print(legacy ? `scp: ${it.p}: not a regular file` : `scp: download ${rabs(x, it.path)}/: not a regular file`, 'bad'); hint(RECURSE); continue; }
        // scp -r：本機的目的已經是目錄就放在它裡面，還沒有的話就用目的的名字
        if (!lh.ok) { print(`scp: mkdir ${dst}: No such file or directory`, 'bad'); continue; }
        const root = ldir ? joinPath(lh.dir, baseOf(it.path) || x.user) : lh.key, shownR = ldir ? `${dst.replace(/\/+$/, '')}/${baseOf(it.path) || x.user}` : dst;
        if (files[root]) { intoFile(x, it.path, shownR, 'scp: '); continue; }
        const tr = sshTree(st(), conn, it.path, '');
        homeMkdir(st(), dev(), root, true);
        for (const rel of tr.dirs) homeMkdir(st(), dev(), joinPath(root, rel), true);
        for (const f of tr.files) {
          const r = sshXfer(st(), conn, { dir: 'get', path: joinPath(tr.root, f.rel), legacy });
          if (scpOne(x, r, 'get', baseOf(f.rel), joinPath(tr.root, f.rel), legacy, joinPath(root, f.rel)) === 'stalled') return 'stalled';
        }
        env.commit();
        continue;
      }
      if (!lh.ok) { print(`scp: open local "${dst}": No such file or directory`, 'bad'); continue; }
      // 一個檔案：目的是目錄就放進去（檔名照對方的），不然就是那個名字
      const r = sshXfer(st(), conn, { dir: 'get', path: it.path, legacy });
      const key = r.ok ? localKey(lh, r.name, 'scp: ', dst) : null;
      if (r.ok && !key) continue;
      if (scpOne(x, r, 'get', r.name, it.p, legacy, key) === 'stalled') return 'stalled';
    }
    return undefined;
  }

  /** scp [-O] [-q] [-r] [-o ConnectTimeout=秒] <來源> … <目的>：一邊是 [帳號@]主機:路徑（本機的路徑可以有萬用字元） */
  async function scp(args, line) {
    const o = { legacy: false, quiet: false, rec: false, timeout: 0, rest: '', auth: sshAuthOpts(args) }, pos = [], kept = [];
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (a === '-o' || /^-o./.test(a)) { const m = (a === '-o' ? args[++k] || '' : a.slice(2)).match(/^ConnectTimeout[= ]?(\d+)$/i); if (m) o.timeout = +m[1]; continue; }
      kept.push(a);
      if (a === '-P') { const p = args[++k]; kept.push(p || ''); if (p && +p !== 22) { print(`ssh: connect to host port ${p}: Connection refused`, 'bad'); print('scp: Connection closed', 'bad'); hint('這個模擬的 SSH 只在 22 埠'); return undefined; } continue; }
      if (SSH_VAL_OPTS.has(a)) { kept.push(args[++k] || ''); continue; }
      if (/^-[A-Za-z0-9]+$/.test(a)) { if (a.includes('O')) o.legacy = true; if (a.includes('q')) o.quiet = true; if (a.includes('r')) o.rec = true; continue; }
      pos.push(a);
    }
    o.rest = kept.join(' ');
    const usage = () => { print('usage: scp [-346ABCOpqRrsTv] [-c cipher] [-D sftp_server_path] [-F ssh_config]', 'warn'); print('           [-i identity_file] [-J destination] [-l limit] [-o ssh_option]', 'warn'); print('           [-P port] [-S program] [-X sftp_option] source ... target', 'warn'); hint('例如 scp backup@10.0.20.5:r1-confg .（抓回來）、scp r1-confg backup@10.0.20.5:（上傳）、scp -r configs backup@10.0.20.5:（整個目錄）；連 Cisco IOS 要加 -O'); };
    if (pos.length < 2) { usage(); return undefined; }
    const specs = pos.map((p) => remoteSpec(p, USER)), tgt = specs[specs.length - 1], from = specs.slice(0, -1);
    if (tgt ? from.some(Boolean) : from.some((y) => !y)) {
      print(tgt ? '（這個模擬的 scp 只能在這台電腦和一台遠端之間傳：來源和目的都是遠端的寫法不支援）' : '（來源要嘛全部是遠端（<帳號>@<IP>:<路徑>），要嘛全部是這台電腦上的檔案）', 'warn');
      return undefined;
    }
    if (!tgt && !from.some(Boolean)) { print('（兩邊都是這台電腦上的路徑：那是 cp 的工作。遠端要寫成 <帳號>@<IP>:<檔名>）', 'warn'); return undefined; }
    if (!tgt && from.some((y) => y.host !== from[0].host || y.user !== from[0].user)) { print('（這個模擬的 scp 一次只能從一台遠端抓：來源要是同一個 <帳號>@<IP>）', 'warn'); return undefined; }
    // 上傳：本機的來源先照 shell 的規則展開萬用字元
    const job = tgt ? { dir: 'put', srcs: expand(pos.slice(0, -1)), dst: tgt.path, rec: o.rec } : { dir: 'get', srcs: from.map((y) => y.path), dst: pos[pos.length - 1], rec: o.rec };
    // 下載好幾個來源：本機的目的一定要是目錄，scp 在連線之前就先檢查（verifydir，這一行沒有 scp: 開頭）
    if (!tgt && from.length > 1) {
      const lh = hp(job.dst);
      if (!(lh.ok && !lh.name && dirThere(lh.dir))) { print(`${job.dst}: ${lh.ok && lh.name && allFiles()[lh.key] ? 'Not a directory' : 'No such file or directory'}`, 'bad'); return undefined; }
    }
    const R = tgt || from[0];
    return sshStart('scp', { ...R, bare6: bareV6(R.host, R.path) }, o, line, job);
  }

  // ───────────────────────── sftp ─────────────────────────

  async function sftp(args, line) {
    const o = { timeout: 0, rest: '', rec: false, auth: sshAuthOpts(args) }, pos = [], kept = [];
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (a === '-o' || /^-o./.test(a)) { const m = (a === '-o' ? args[++k] || '' : a.slice(2)).match(/^ConnectTimeout[= ]?(\d+)$/i); if (m) o.timeout = +m[1]; continue; }
      kept.push(a);
      if (a === '-P' || SSH_VAL_OPTS.has(a)) { kept.push(args[++k] || ''); continue; }
      if (/^-[A-Za-z0-9]+$/.test(a)) { if (a.includes('r')) o.rec = true; continue; } // sftp -r：get / put 預設就整個目錄
      pos.push(a);
    }
    o.rest = kept.join(' ');
    if (pos.length !== 1) { print('usage: sftp [-46AaCfNpqrv] [-B buffer_size] [-b batchfile] [-c cipher]', 'warn'); print('          [-D sftp_server_command] [-F ssh_config] [-i identity_file]', 'warn'); print('          [-J destination] [-l limit] [-o ssh_option] [-P port]', 'warn'); print('          [-R num_requests] [-S program] [-s subsystem | sftp_server]', 'warn'); print('          [-X sftp_option] destination', 'warn'); hint('例如 sftp backup@10.0.20.5'); return undefined; }
    // 帳號@主機[:路徑]；IPv6 的位址要加中括號（帳號@[2001:db8::1]、帳號@[2001:db8::1]:目錄）
    const m = pos[0].match(/^(?:([^@:/\s[\]]+)@)?\[([^\]\s/]+)\](?::(.*))?$/) || pos[0].match(/^(?:([^@:/\s]+)@)?([^@:/\s[\]]+)(?::(.*))?$/);
    if (!m) { print(`ssh: Could not resolve hostname ${pos[0]}: Name or service not known`, 'bad'); print('Connection closed', 'bad'); return undefined; }
    return sshStart('sftp', { user: m[1] || USER, host: m[2], bare6: bareV6(m[2], m[3]) }, o, line, { path: m[3] || '' });
  }
  const recOf = (x, args) => !!x.o.rec || args.some((y) => /^-[A-Za-z]*[rR]/.test(y));

  /** sftp 的 get（mget 一樣）：get [-R] <遠端> [本機]。遠端可以有萬用字元；本機沒寫就是 sftp 的本機目錄裡同樣的名字 */
  function sftpGet(x, args) {
    const s = st(), pos = args.filter((y) => !y.startsWith('-')), rec = recOf(x, args);
    if (!pos[0]) { print('You must specify at least one path after a get command.', 'bad'); return; }
    const gl = sshGlob(s, x.conn, pos[0], x.rcwd);
    let items;
    if (gl) items = gl.map((y) => ({ path: y.path, dir: y.dir }));
    else { const k = sshStat(s, x.conn, pos[0], x.rcwd); items = k.kind === 'none' || k.kind === 'bad' ? [] : [{ path: k.kind === 'special' ? pos[0] : k.path, dir: k.kind === 'dir' }]; }
    if (!items.length) { print(`File "${rmake(x, pos[0])}" not found.`, 'bad'); hint(`ls 看看 ${rabs(x, x.rcwd)} 裡有什麼`); return; }
    const dst = pos[1], lb = dst != null ? hp(dst, x.lcwd) : null, ldir = !lb || (lb.ok && !lb.name && dirThere(lb.dir));
    if (items.length > 1 && !ldir) { print(`Multiple source paths, but destination "${dst}" is not a directory`, 'bad'); return; }
    for (const it of items) {
      const name = baseOf(it.path) || x.user, absr = rabs(x, it.path);
      // 本機的目的：沒寫就是同樣的名字；寫的是目錄就放進去
      const shownL = dst == null ? name : ldir ? `${dst.replace(/\/+$/, '')}/${name}` : dst, lp = hp(shownL, x.lcwd);
      if (it.dir) {
        print(`Fetching ${absr}/ to ${shownL}`);
        if (!rec) { print(`download ${absr}/: not a regular file`, 'bad'); hint(RECURSE); continue; }
        if (!lp.ok) { print(`mkdir ${shownL}: No such file or directory`, 'bad'); continue; }
        if (lp.name && allFiles()[lp.key]) { print(`Retrieving ${absr}`); intoFile(x, it.path, shownL, '', true); continue; }
        if (sftpGetTree(x, it.path, lp.name ? lp.key : lp.dir, absr) === 'stalled') return;
        continue;
      }
      if (!lp.ok) { print(`Fetching ${absr} to ${shownL}`); print(`open local "${shownL}": ${lp.why === 'outside' ? 'Permission denied' : 'No such file or directory'}`, 'bad'); continue; }
      const r = sshXfer(st(), x.conn, { dir: 'get', path: it.path });
      showXfer(x, r);
      print(`Fetching ${absr} to ${shownL}`);
      if (!r.ok && r.err === 'stall') { stalled(x, r, name); return; }
      if (!r.ok) { print(`File "${absr}" not found.`, 'bad'); hint(r.reason); continue; }
      const key = localKey(lp, r.name, '', shownL);
      if (!key) continue;
      if (r.bytes) meter(r.name, r);
      spend(r.secs, x.conn);
      homePut(st(), dev(), key, r.file);
      env.commit();
    }
  }
  /** get -R：一層一層往下，每一個目錄印一行 Retrieving，檔案只有進度列 */
  function sftpGetTree(x, rel, key, absr) {
    print(`Retrieving ${absr}`);
    homeMkdir(st(), dev(), key, true);
    const l = sshList(st(), x.conn, '.', rel);
    for (const row of l.ok ? l.rows : []) {
      const r2 = joinPath(rel, row.name), k2 = joinPath(key, row.name);
      if (row.dir) { if (sftpGetTree(x, r2, k2, `${absr}/${row.name}`) === 'stalled') return 'stalled'; continue; }
      const r = sshXfer(st(), x.conn, { dir: 'get', path: r2 });
      showXfer(x, r);
      if (!r.ok) { if (r.err === 'stall') { stalled(x, r, row.name); return 'stalled'; } print(`download ${absr}/${row.name}: not a regular file`, 'bad'); continue; }
      if (r.bytes) meter(row.name, r);
      spend(r.secs, x.conn);
      homePut(st(), dev(), k2, r.file);
    }
    env.commit();
    return undefined;
  }
  /** sftp 的 put（mput 一樣）：put [-R] <本機> [遠端]。本機可以有萬用字元；遠端沒寫就是對方現在的目錄裡同樣的名字 */
  function sftpPut(x, args) {
    const s = st(), pos = args.filter((y) => !y.startsWith('-')), rec = recOf(x, args), files = allFiles();
    if (!pos[0]) { print('You must specify at least one path after a put command.', 'bad'); return; }
    const srcs = expand([pos[0]], x.lcwd), dst = pos[1], ts = dst != null ? sshStat(s, x.conn, dst, x.rcwd) : null, rdir = !ts || ts.kind === 'dir';
    if (srcs.length > 1 && !rdir) { print(`Multiple paths match, but destination "${rmake(x, dst)}" is not a directory`, 'bad'); return; }
    for (const p of srcs) {
      const lp = hp(p, x.lcwd), there = lp.ok && (lp.name ? !!files[lp.key] : dirThere(lp.dir));
      if (!there) { print(`stat ${p}: No such file or directory`, 'bad'); continue; }
      const name = lp.name || baseOf(lp.dir) || USER, shownS = lp.name ? p : p.replace(/\/+$/, '') + '/';
      // 對方那邊的目的：沒寫就是現在的目錄裡同樣的名字；寫的是目錄就放進去（rel 是相對於登入目錄的路徑，上一層不存在是 null）
      const rel = !ts ? joinPath(x.rcwd, name) : ts.kind === 'dir' ? joinPath(ts.path, name) : ts.kind === 'bad' ? null : ts.path;
      const absd = dst == null ? rmake(x, name) : rdir ? `${rmake(x, dst).replace(/\/+$/, '')}/${name}` : rmake(x, dst);
      print(`Uploading ${shownS} to ${absd}`);
      if (!lp.name) {
        if (!rec) { print(`local "${shownS}" is not a regular file`, 'bad'); hint(RECURSE); continue; }
        if (!x.conn.files) { print(`remote mkdir "${absd}": Permission denied`, 'bad'); continue; }
        // 上一層不存在：對方的 realpath 就失敗了
        if (rel == null || sshStat(s, x.conn, rel, '').kind === 'bad') { print(`realpath ${absd}: No such file`, 'bad'); print(`upload "${absd}": path canonicalization failed`, 'bad'); continue; }
        if (sftpPutTree(x, lp.dir, rel, shownS, absd) === 'stalled') return;
        continue;
      }
      const r = sshXfer(s, x.conn, { dir: 'put', path: dst == null ? name : dst, cwd: x.rcwd, file: files[lp.key], base: lp.name });
      showXfer(x, r);
      if (!r.ok && r.err === 'stall') { stalled(x, r, lp.name); return; }
      if (!r.ok) { print(r.err === 'nospace' ? `write remote "${absd}": No space left on device` : `dest open "${absd}": ${r.err === 'isdir' ? 'Failure' : 'No such file or directory'}`, 'bad'); hint(r.reason); continue; }
      meter(lp.name, r);
      spend(r.secs, x.conn);
      env.commit();
    }
  }
  /** put -R：對方那邊建目錄（已經有了也沒關係），每一個目錄印一行 Entering */
  function sftpPutTree(x, from, rel, shown, absd) {
    const s = st(), files = allFiles();
    print(`Entering ${shown}`);
    // 已經有這個目錄也沒關係（SFTP 沒有 EEXIST，失敗了再 stat 看看是不是目錄）
    const m = sshMkdir(s, x.conn, rel, '');
    if (!m.ok && sshStat(s, x.conn, rel, '').kind !== 'dir') { print(m.err === 'exists' ? `"${absd}" exists but is not a directory` : 'stat remote: No such file or directory', 'bad'); return undefined; }
    const kids = homeKids(dev(), from, files);
    for (const n of [...kids.dirs.filter((y) => dirThere(joinPath(from, y))), ...kids.files].sort()) {
      const lk = joinPath(from, n), rk = joinPath(rel, n);
      if (!files[lk]) { if (sftpPutTree(x, lk, rk, `${shown.replace(/\/+$/, '')}/${n}`, `${absd}/${n}`) === 'stalled') return 'stalled'; continue; }
      const r = sshXfer(st(), x.conn, { dir: 'put', path: rk, file: files[lk], base: n });
      showXfer(x, r);
      if (!r.ok) { if (r.err === 'stall') { stalled(x, r, n); return 'stalled'; } print(`upload "${shown.replace(/\/+$/, '')}/${n}" to "${absd}/${n}" failed`, 'bad'); continue; }
      meter(n, r);
      spend(r.secs, x.conn);
    }
    env.commit();
    return undefined;
  }

  function sftpLine(x, line) {
    print('sftp> ' + line, 'cmd');
    const parts = line.trim().split(/\s+/).filter(Boolean), c = (parts[0] || '').toLowerCase(), a = parts.slice(1);
    const pos = a.filter((y) => !y.startsWith('-')), flags = a.filter((y) => y.startsWith('-')).join('');
    const s = st(), d = dev(), srv = s.devices[x.conn.to];
    const bye = () => { remoteClose(s, x.conn); env.commit(); end(x); };
    if (!c) return;
    if (c === 'bye' || c === 'exit' || c === 'quit') { bye(); return; }
    if (c === 'help' || c === '?') { SFTP_HELP.forEach((l) => print(l, 'pre')); return; }
    if (c === 'version') { print('SFTP protocol version 3'); return; }
    // 本機這一邊（sftp 自己的本機目錄）：不用問伺服器
    if (c === 'lpwd') { print(`Local working directory: ${absOf(x.lcwd)}`); return; }
    if (c === 'lls') { ls(a, x.lcwd); return; }
    if (c === 'lcd') {
      const p = pos[0] || '~', te = p === '~' ? absOf('') : p.startsWith('~/') ? absOf('') + p.slice(1) : p, h0 = hp(p, x.lcwd);
      if (h0.ok && !h0.name && dirThere(h0.dir)) { x.lcwd = h0.dir; return; }
      print(`Couldn't change local directory to "${te}": ${h0.ok && h0.name && allFiles()[h0.key] ? 'Not a directory' : !h0.ok && h0.why === 'outside' ? 'Permission denied' : 'No such file or directory'}`, 'bad');
      if (!h0.ok && h0.why === 'outside') hint('這個模擬的電腦只有家目錄（~）和它底下的目錄');
      return;
    }
    if (c === 'lmkdir') {
      if (!pos[0]) { print('You must specify a path after a lmkdir command.', 'bad'); return; }
      const parts0 = relOf(pos[0], x.lcwd), r = parts0 && parts0.length ? homeMkdir(s, d, parts0.join('/'), false) : { ok: false, err: parts0 ? 'exists' : 'denied' };
      if (!r.ok) print(`Couldn't create local directory "${pos[0]}": ${r.err === 'exists' ? 'File exists' : r.err === 'notdir' ? 'Not a directory' : r.err === 'denied' ? 'Permission denied' : 'No such file or directory'}`, 'bad'); else env.commit();
      return;
    }
    if (c === 'get' || c === 'mget') { sftpGet(x, a); return; }
    if (c === 'put' || c === 'mput') { sftpPut(x, a); return; }
    if (!['ls', 'dir', 'pwd', 'cd', 'rm', 'mkdir', 'rmdir', 'rename'].includes(c)) {
      if (SFTP_MORE.has(c)) print(`（這個模擬的 sftp 沒有 ${c}：有 ls、cd、get、put、mkdir、rmdir、rename、rm、pwd、lcd、lls、lmkdir、lpwd、bye）`, 'warn'); else print('Invalid command.', 'bad');
      return;
    }
    // 這幾個要問伺服器：連線還在嗎（路上的防火牆可能已經把這條連線忘了）
    const sent = remoteSend(s, x.conn, c);
    if (!sent.ok) { print('client_loop: send disconnect: Broken pipe', 'bad'); print('Connection closed', 'bad'); hint('這個指令沒有送到對方：' + sent.reason); bye(); return; }
    if (c === 'pwd') { print(`Remote working directory: ${rabs(x, x.rcwd)}`); return; }
    if (c === 'cd') {
      if (!pos[0]) { x.rcwd = ''; return; }
      const k = sshStat(s, x.conn, pos[0], x.rcwd);
      if (k.kind === 'dir') { x.rcwd = k.path; return; }
      if (k.kind === 'file' || k.kind === 'special') { print(`Can't change directory: "${rabs(x, k.path || pos[0])}" is not a directory`, 'bad'); return; }
      print(`realpath ${rmake(x, pos[0])}: No such file`, 'bad');
      if (k.kind === 'bad' && /^(\/|\.\.)/.test(pos[0])) hint(`這個模擬的伺服器上只有 ${rabs(x, '')} 和它底下的目錄`);
      return;
    }
    if (c === 'mkdir' || c === 'rmdir') {
      if (!pos[0]) { print(`You must specify a path after a ${c} command.`, 'bad'); return; }
      const r = (c === 'mkdir' ? sshMkdir : sshRmdir)(s, x.conn, pos[0], x.rcwd);
      if (r.ok) { env.commit(); return; }
      print(`remote ${c} "${rmake(x, pos[0])}": ${r.err === 'denied' ? 'Permission denied' : r.err === 'noparent' || r.err === 'nofile' ? 'No such file or directory' : 'Failure'}`, 'bad');
      if (r.err === 'notempty') hint('rmdir 只能刪空的目錄：裡面的檔案先 rm 掉');
      return;
    }
    if (c === 'rename') {
      if (pos.length < 2) { print('You must specify two paths after a rename command.', 'bad'); return; }
      const r = sshRename(s, x.conn, pos[0], pos[1], x.rcwd);
      if (r.ok) { env.commit(); return; }
      print(`remote rename "${rmake(x, pos[0])}" to "${rmake(x, pos[1])}": ${r.err === 'denied' ? 'Permission denied' : r.err === 'nofile' || r.err === 'noparent' ? 'No such file or directory' : 'Failure'}`, 'bad');
      return;
    }
    if (c === 'rm') {
      if (!pos[0]) { print('You must specify at least one path after a rm command.', 'bad'); return; }
      const gl = sshGlob(s, x.conn, pos[0], x.rcwd), list = gl && gl.length ? gl.map((y) => y.shown) : [pos[0]];
      for (const p of list) {
        const ap = rmake(x, p), r = sshRemove(s, x.conn, p, x.rcwd);
        print(`Removing ${ap}`);
        if (!r.ok) print(`remote delete ${ap}: ${r.err === 'isdir' ? 'Failure' : 'No such file or directory'}`, 'bad');
      }
      env.commit();
      return;
    }
    // ls [-l] [-a] [路徑]：路徑可以是目錄、檔案或萬用字元
    const p = pos[0] || '', all = /a/.test(flags), owner = x.conn.files ? x.user : 'root';
    let rows;
    const gl = p ? sshGlob(s, x.conn, p, x.rcwd) : null;
    if (gl) {
      if (!gl.length) { print(`Can't ls: "${rmake(x, p)}" not found`, 'bad'); return; }
      const cut = p.lastIndexOf('/'), l = sshList(s, x.conn, cut >= 0 ? p.slice(0, cut + 1) : '.', x.rcwd), by = Object.fromEntries((l.rows || []).map((y) => [y.name, y]));
      rows = gl.map((y) => ({ ...(by[y.name] || { size: 0, t: -1 }), name: y.shown + (y.dir && !/l/.test(flags) ? '/' : ''), dir: y.dir }));
    } else {
      const l = sshList(s, x.conn, p, x.rcwd);
      if (!l.ok) { print(`Can't ls: "${rmake(x, p)}" not found`, 'bad'); return; }
      rows = l.one ? l.rows : l.rows.filter((y) => all || !y.name.startsWith('.'));
    }
    if (/l/.test(flags)) rows.forEach((y) => print(`${y.dir ? 'drwxr-xr-x' : y.mode || '-rw-r--r--'} ${String(y.dir ? y.links || 2 : 1).padStart(4)} ${owner.padEnd(8)} ${owner.padEnd(8)} ${String(y.dir ? 4096 : y.size).padStart(8)} ${fileStamp(s, srv, y.t)} ${y.name}`, 'pre'));
    else if (rows.length) print(rows.map((y) => y.name).join('  '), 'pre');
  }

  // ───────────────────────── tftp ─────────────────────────

  /** 連到哪一台：IPv4、IPv6 的位址（可以加中括號：[2001:db8::10]）或名稱。-4 / -6 限定只用那一種 */
  const tftpConnect = (x, host) => {
    const bare = /^\[[^\]]*\]$/.test(host) ? host.slice(1, -1) : host, lit6 = parseIp6(bare);
    if (lit6 != null) {
      if (x.fam === 4) { print(`tftp: ${host}: Address family for hostname not supported`, 'bad'); hint('加了 -4 只用 IPv4：IPv6 的位址要拿掉 -4（或改用 -6）'); return false; }
      x.host = bare; x.ip = lit6;
      return true;
    }
    if (/[[\]]/.test(host)) { print(`tftp: ${host}: Name or service not known`, 'bad'); return false; }
    if (x.fam === 6 && parseIp(host) != null) { print(`tftp: ${host}: Address family for hostname not supported`, 'bad'); hint('加了 -6 只用 IPv6：IPv4 的位址要拿掉 -6（或改用 -4）'); return false; }
    // 名稱：tftp-hpa 只用 getaddrinfo 排在第一個的位址（有全域 IPv6 位址的電腦是 AAAA）。UDP 沒有「連不上就換下一個」
    const r = resolveAll(st(), dev().id, host, x.fam);
    if (!r.ok) { print(`tftp: ${host}: ${gaiText(r)}`, 'bad'); hint(r.nodata && x.fam === 6 ? `${r.reason}。加了 -6 只用 IPv6：拿掉 -6 就會改用 IPv4` : r.reason); return false; }
    x.host = host; x.ip = r.addrs[0].ip;
    if (r.addrs.length > 1 && r.addrs[0].v6) hint(`${host} 有 IPv6 與 IPv4 兩個位址：tftp 只用第一個 ${addrText(r.addrs[0])}（${fam6Note(r)}）。要用 IPv4 就加 -4`);
    return true;
  };
  /** tftp [-v] [-m 模式] [主機] [-c get|put <檔名> …]：沒有 -c 是互動式 */
  async function tftp(args, line) {
    const ci = args.indexOf('-c'), cmd = ci >= 0 ? args.slice(ci + 1) : null, head = ci >= 0 ? args.slice(0, ci) : args, pos = [];
    const x = { tool: 'tftp', stage: 'cmd', host: '', ip: null, verbose: false, trace: false, mode: 'netascii', rexmt: TFTP_REXMT, timeout: TFTP_TIMEOUT, line };
    for (let k = 0; k < head.length; k++) {
      const a = head[k];
      if (a === '-v') x.verbose = true;
      else if (a === '-4' || a === '-6') x.fam = +a[1];
      else if (a === '-m') x.mode = /^(bin|oct)/i.test(head[++k] || '') ? 'octet' : 'netascii';
      else if (a === '-V') { print('tftp-hpa 5.2, with readline, without tcpwrappers'); return undefined; }
      else if (a === '-R') k++;
      else if (!a.startsWith('-')) pos.push(a);
    }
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
      if (r.mid) spend(r.res && r.res.mid ? sch.giveUp : r.secs); // 伺服器有回，之後就卡住：一樣等到 timeout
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
      const hm = rname.match(/^(\[[^\]/]+\]):(.+)$/) || rname.match(/^([^:/[\]]+):(.+)$/);
      if (hm) { if (!tftpConnect(x, hm[1])) return undefined; rname = hm[2]; }
      if (!rname || x.ip == null) { print('usage: get host:file host:file ... file, or', 'warn'); print('       get file file ... file if connected', 'warn'); return undefined; }
      const lname = a[1] || baseName(rname), lp = hp(lname);
      if (!lp.ok || !lp.name || isBuiltin(lp.key)) { print(`tftp: ${lname}: ${lp.ok && !lp.name ? 'Is a directory' : 'Permission denied'}`, 'bad'); return undefined; }
      return tftpXfer(x, 'get', rname, lname, lp, null);
    }
    if (is('put', 'p')) {
      // put <本機的檔名> [伺服器上的檔名]
      if (!a[0] || x.ip == null) { print('usage: put file ... host:target, or', 'warn'); print('       put file ... target (when already connected)', 'warn'); return undefined; }
      const lp = hp(a[0]), f = lp.ok && lp.name ? homeFiles(d)[lp.key] : null;
      if (!f) { print(`tftp: ${a[0]}: No such file or directory`, 'bad'); return undefined; }
      return tftpXfer(x, 'put', a[1] || lp.name, a[0], lp, f);
    }
    print('?Invalid command', 'bad');
    return undefined;
  }

  // ───────────────────────── 給終端機用的介面 ─────────────────────────

  /**
   * 本機 bash 的 > 檔名 / >> 檔名：指令還沒開始跑，bash 就先把檔案打開（> 清成空的，>> 沒有就建一個）。
   * 打不開就印 bash 的錯誤、回傳 null（指令根本不會執行）；打得開回傳 { key, name }
   */
  const redirOpen = (name, append) => {
    const h = hp(name), files = homeFiles(dev());
    if (!h.ok) { print(`bash: ${name}: ${h.why === 'outside' ? 'Permission denied' : 'No such file or directory'}`, 'bad'); return null; }
    if (!h.name) { print(`bash: ${name}: Is a directory`, 'bad'); return null; }
    if (!append || !files[h.key]) homePut(st(), dev(), h.key, { size: 0, md5: md5Of(''), kind: 'other', lines: [] });
    env.commit();
    return { key: h.key, name };
  };
  /** 指令的輸出寫進 redirOpen 打開的檔案。kind：'config'（show running-config 存下來的，可以 scp 回設備）或 'other' */
  const redirWrite = (o, lines, append, kind) => {
    const d = dev(), old = append ? homeFiles(d)[o.key] : null, prev = old && old.lines ? old.lines : [];
    const all = prev.concat(lines), text = all.join('\n');
    homePut(st(), d, o.key, { size: all.length ? text.length + 1 : 0, md5: md5Of(text), kind: prev.length ? 'other' : kind, lines: all });
    env.commit();
  };
  /** 管線裡的程式讀檔案（grep x 檔名、wc -l 檔名）：回傳 { lines } 或 { err（strerror 的文字） } */
  const readText = (name) => {
    const h = hp(name), files = homeFiles(dev());
    if (!h.ok) return { err: 'No such file or directory' };
    if (!h.name) return dirThere(h.dir) ? { err: 'Is a directory' } : { err: 'No such file or directory' };
    const f = files[h.key];
    if (!f) return { err: 'No such file or directory' };
    if (f.kind === 'cert') return { lines: CERT_LINES };
    if (f.kind === 'sshkey' && f.key) return { lines: privLines(f.key) };
    return { lines: f.lines || [], binary: !f.lines };
  };
  /** date -r：檔案（或目錄）最後修改的時間，毫秒；找不到回傳 null */
  const statTime = (name) => {
    const h = hp(name), files = homeFiles(dev());
    if (!h.ok || (h.name ? !files[h.key] : !dirThere(h.dir))) return null;
    return fileMs(env.st(), dev(), h.name ? files[h.key].t ?? -1 : -1).ms;
  };
  /** touch -r：參考檔案的存取時間，毫秒（沒有記的話和修改時間一樣） */
  const statATime = (name) => {
    const h = hp(name), files = homeFiles(dev());
    if (!h.ok || (h.name ? !files[h.key] : !dirThere(h.dir))) return null;
    const f = h.name ? files[h.key] : null;
    return fileMs(env.st(), dev(), f ? f.at ?? f.t ?? -1 : -1).ms;
  };
  /** test -e / -f / -d / -s / -nt：家目錄裡的檔案與目錄 → { type, size, r, w, x, own, ms, id }；不在家目錄或沒有 → null */
  const statKind = (name) => {
    const h = hp(name), files = homeFiles(dev());
    if (!h.ok) return null;
    // /tmp 是 root 的（-O 不成立），有 sticky 位元（-k）
    if (!h.name) return dirThere(h.dir) ? { type: 'd', size: 4096, r: true, w: true, x: true, own: h.dir !== TMP, k: h.dir === TMP, ms: fileMs(env.st(), dev(), -1).ms, id: 'd:' + h.dir } : null;
    const f = files[h.key];
    if (!f) return null;
    return { type: 'f', size: f.size || 0, r: true, w: true, x: false, own: true, ms: fileMs(env.st(), dev(), f.t ?? -1).ms, id: 'f:' + h.key };
  };
  /**
   * tcpdump -r / -w 的檔案。Ubuntu 的 AppArmor（usr.bin.tcpdump）只讓它讀寫 .pcap、.pcapng、.cap 結尾的檔案和 /tmp 底下的：其他的是 Permission denied（root 也一樣）。
   * pcapRead 回傳 { file } 或 { err }；pcapWrite 寫一個 pcap 檔（file：{ size, kind: 'pcap', frames, t0, snap }），回傳錯誤訊息（沒有錯就是空字串）
   */
  const pcapPath = (name) => {
    const h = hp(name);
    if (!h.ok) return { err: h.why === 'outside' ? 'Permission denied' : 'No such file or directory' };
    if (!tdFileOk(name, h.dir === TMP || String(h.dir).startsWith(TMP + '/'))) return { err: 'Permission denied' };
    return { h };
  };
  const pcapRead = (name) => {
    const x = pcapPath(name);
    if (x.err) return x;
    if (!x.h.name) return { err: dirThere(x.h.dir) ? 'Is a directory' : 'No such file or directory' };
    const f = homeFiles(dev())[x.h.key];
    return f ? { file: f } : { err: 'No such file or directory' };
  };
  const pcapWrite = (name, file) => {
    const x = pcapPath(name);
    if (x.err) return x.err;
    if (!x.h.name) return dirThere(x.h.dir) ? 'Is a directory' : 'No such file or directory';
    homePut(st(), dev(), x.h.key, { md5: '', ...file, kind: 'pcap' });
    env.commit();
    return '';
  };
  /** tee 寫檔案：回傳錯誤訊息（沒有錯就是空字串） */
  const writeText = (name, lines, append) => {
    const h = hp(name);
    if (!h.ok) return h.why === 'outside' ? 'Permission denied' : 'No such file or directory';
    if (!h.name) return 'Is a directory';
    redirWrite({ key: h.key, name }, lines, append, 'other');
    return '';
  };

  return {
    isHome, home, names, ftpget, redirOpen, redirWrite, readText, writeText, statTime, statKind, isOutside, outside, pcapRead, pcapWrite,
    /** 現在所在的目錄：提示字元的寫法（~、~/Documents）與相對於家目錄的路徑 */
    where, cwd,
    /** scp / sftp / tftp / ftp：被 Ctrl+C 打斷回傳 false */
    cmd: async (c, args, line) => {
      const r = await (c === 'scp' ? scp(args, line) : c === 'sftp' ? sftp(args, line) : c === 'ftp' ? ftp.start(args, line) : c === 'ssh-keygen' || c === 'ssh-copy-id' ? keyt.start(c, args, line) : tftp(args, line));
      return r === false ? false : undefined;
    },
    /** 正在等使用者輸入的那一段（主機金鑰、密碼、sftp>、tftp>、ftp>）收到一行 */
    input: async (line) => {
      const x = sess(), s = st();
      if (!x) return undefined;
      if (x.tool === 'ask') { end(x); print(x.ask, 'cmd'); x.answer(line); return undefined; }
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
    secret: () => { const x = sess(); return !!x && (x.tool === 'ask' ? !!x.secret : ownTool(x) ? ownTool(x).secret(x) : x.stage === 'pass' || x.stage === 'phrase'); },
    prompt: () => { const x = sess(); return !x ? null : x.tool === 'ask' ? x.ask : x.tool === 'ftp' ? ftp.prompt(x) : ownTool(x) ? ownTool(x).prompt(x) : x.stage === 'key' ? keyt.hostPrompt(x) : x.stage === 'phrase' ? x.ask : x.stage === 'pass' ? 'Password:' : x.stage === 'cmd' ? `${x.tool}>` : ''; },
    /** 這一行可不可以是空的：ftp 問帳號的時候直接按 Enter 是用本機的帳號；ssh-keygen 問檔名的時候直接按 Enter 是用預設的 */
    blankOk: () => { const x = sess(); return !!x && (x.tool === 'ask' || (x.tool === 'ftp' && ftp.blankOk(x)) || (ownTool(x) ? ownTool(x).blankOk(x) : x.stage === 'key')); },
    /** ssh 用的那兩段（主機金鑰、公開金鑰驗證）和 ssh-keygen / ssh-copy-id：ui/term-sshkey.js */
    keys: keyt,
    /** Ctrl+C：問主機金鑰 / 密碼的時候是中斷連線；sftp>、tftp>、ftp> 只是丟掉這一行 */
    ctrlC: (typed) => {
      const x = sess();
      if (!x) return;
      if (x.tool === 'ask') { print(`${x.ask}^C`, 'cmd'); end(x); x.answer(null); return; }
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
