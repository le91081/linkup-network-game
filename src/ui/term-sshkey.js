// 主機終端機的 SSH 金鑰：ssh-keygen、ssh-copy-id，以及 ssh / scp / sftp 共用的兩段流程 ——
// 「確認對方的主機金鑰（known_hosts）」和「公開金鑰驗證（不行才問密碼）」。照 Ubuntu 24.04 的 OpenSSH 9.6。
// 引擎在 engine/sshkeys.js（金鑰、指紋、對方裝了哪些公鑰）和 engine/remote.js（remoteKeyOffer / remoteKeyLogin）
import { parseIp } from '../engine/ip.js';
import { parseIp6 } from '../engine/ip6.js';
import { connErrno, CONN_ERR, resolveAll } from '../engine/sim.js';
import { addrText, gaiText, nextNote } from './term-addrs.js';
import { remoteLogin, remoteClose, remoteKeyOffer, remoteKeyLogin, remoteInstallKeys, sshMethods } from '../engine/remote.js';
import { homeFiles, sshOpen, isBuiltin } from '../engine/hostxfer.js';
import { KEYGEN_TYPES, keygenSpec, sshKeygen, sshRekey, sshIdentities, keyOfFile, keyLabel, fpSha256, fpMd5, randomart, pubLine, hostKey } from '../engine/sshkeys.js';

const ME = '/usr/bin/ssh-copy-id';
const KEYGEN_USAGE = [
  'usage: ssh-keygen [-q] [-a rounds] [-b bits] [-C comment] [-f output_keyfile]',
  '                  [-m format] [-N new_passphrase] [-O option]',
  '                  [-t dsa | ecdsa | ecdsa-sk | ed25519 | ed25519-sk | rsa]',
  '                  [-w provider] [-Z cipher]',
  '       ssh-keygen -p [-a rounds] [-f keyfile] [-m format] [-N new_passphrase]',
  '                   [-P old_passphrase] [-Z cipher]',
  '       ssh-keygen -y [-f input_keyfile]',
  '       ssh-keygen -l [-v] [-E fingerprint_hash] [-f input_keyfile]',
  '       ssh-keygen -F hostname [-lv] [-f known_hosts_file]',
  '       ssh-keygen -R hostname [-f known_hosts_file]',
];
/** 把一行指令照 shell 的規則切開：引號裡的空白不切，引號本身拿掉（-N ""、-C "my laptop"） */
export function shellWords(line) {
  const out = [];
  let cur = '', q = '', has = false;
  for (const ch of String(line)) {
    if (q) { if (ch === q) q = ''; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; has = true; continue; }
    if (/\s/.test(ch)) { if (cur || has) out.push(cur); cur = ''; has = false; continue; }
    cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}
/** 不帶值的旗標（可以黏在一起寫：-vq）；裡面有 v 就是要看除錯訊息 */
const FLAGS = /^-[46AaCfGgKkMNnOqrsTtVvXxYy]+$/;

/**
 * ssh / scp / sftp / ssh-copy-id 共用的選項：-i <身分檔>、-v、-o <選項>=<值>。
 * 回傳 { ids, pubkey, noPass, noKbd, batch, verbose, timeout, strict, rest（拿掉 -i / -o / -v 之後剩下的參數） }
 */
export function sshAuthOpts(args) {
  const o = { ids: [], pubkey: true, noPass: false, noKbd: false, batch: false, verbose: false, timeout: 0, strict: 'ask', fam: 0, rest: [] };
  const opt = (text) => {
    const m = String(text || '').match(/^([A-Za-z]+)\s*[= ]\s*(.*)$/);
    if (!m) return;
    const k = m[1].toLowerCase(), v = m[2].trim(), no = /^(no|false|off)$/i.test(v), yes = /^(yes|true|on)$/i.test(v);
    if (k === 'connecttimeout' && /^\d+$/.test(v)) o.timeout = +v;
    // AddressFamily=inet / inet6 / any：和 -4 / -6 一樣（ssh_config 的選項是第一個寫的算數）
    else if (k === 'addressfamily') { if (!o.famSet) { o.famSet = true; o.fam = /^inet6$/i.test(v) ? 6 : /^inet$/i.test(v) ? 4 : 0; } }
    else if (k === 'pubkeyauthentication') o.pubkey = !no;
    else if (k === 'passwordauthentication') o.noPass = no;
    else if (k === 'kbdinteractiveauthentication' || k === 'challengeresponseauthentication') o.noKbd = no;
    else if (k === 'batchmode') o.batch = yes;
    else if (k === 'identityfile') o.ids.push(v);
    else if (k === 'stricthostkeychecking') o.strict = no ? 'no' : yes ? 'yes' : /^accept-new$/i.test(v) ? 'accept-new' : 'ask';
    else if (k === 'preferredauthentications') {
      const list = v.toLowerCase().split(',').map((x) => x.trim());
      o.pubkey = list.includes('publickey'); o.noPass = !list.includes('password'); o.noKbd = !list.includes('keyboard-interactive');
    }
  };
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === '-o') { opt(args[++k]); continue; }
    if (/^-o./.test(a)) { opt(a.slice(2)); continue; }
    if (a === '-i') { o.ids.push(args[++k] || ''); continue; }
    if (/^-v+$/.test(a)) { o.verbose = true; continue; }
    if (FLAGS.test(a) && a.includes('v')) o.verbose = true;
    o.rest.push(a);
  }
  return o;
}

/**
 * env = { app, dev, st, print, commit, resolve, waitConn, unrHint, USER, HOST, RESET_NOTE }；t = { begin, end, sess, hint }（ui/term-xfer.js 的對話）
 * 回傳 { hostCheck, hostAnswer, auth, phrase, start, input, prompt, secret, blankOk, ctrlC, known, sshDir }
 */
export function sshKeyTool(env, t) {
  const { app, print, st, USER } = env, { begin, end, sess, hint } = t;
  const dev = () => env.dev();
  const HOME = '/home/' + USER;
  const abs = (key) => `${HOME}/${key}`;
  /** shell 會先把 ~ 換成家目錄，程式看到的（和印出來的）是完整的路徑 */
  const tilde = (p) => String(p).replace(/^~(?=\/|$)/, HOME);
  /**
   * 這台電腦的 known_hosts：{ 名稱: 指紋 }。OpenSSH 9.6 記的是打的那個名稱（小寫）：ssh admin@sw1 記 sw1，ssh admin@10.1.99.11 記 10.1.99.11 ——
   * CheckHostIP 從 8.5 起預設是 no，不會另外記 IP；同一台設備用名稱和用 IP 連，是兩筆紀錄（第二次照樣會問）
   */
  const known = () => ((app.knownHosts ||= {})[dev().id] ||= {});
  const nameOf = (S) => String(S.host || S.ip).toLowerCase();
  /** 這個指紋是哪一種金鑰：網路設備的主機金鑰是 RSA，Linux 的伺服器是 ED25519 */
  const keyType = (fp) => { const o = Object.values(st().devices).find((x) => hostKey(x) === fp); return o && o.mgmt ? 'RSA' : 'ED25519'; };
  /** ~/.ssh 這個目錄有沒有東西（第一次用 ssh / ssh-keygen 的時候才會建立） */
  const sshDir = () => Object.keys(dev().home || {}).some((k) => k.startsWith('.ssh/')) || Object.keys(known()).length > 0 || Object.keys(dev().homeDirs || {}).some((k) => k === '.ssh' || k.startsWith('.ssh/'));
  const dbg = (S, text) => { if (S.auth && S.auth.verbose) print('debug1: ' + text, 'dim'); };

  // ───────────────────────── 主機金鑰（known_hosts） ─────────────────────────

  /**
   * 連上之後先確認對方的主機金鑰。S = { ip, host, key（指紋）, ktype（'ED25519' | 'RSA'）, auth }。回傳
   *   'ok'      認得（或 StrictHostKeyChecking=no / accept-new 自動記下來）
   *   'ask'     第一次連：問題已經印了，等使用者回答（之後呼叫 hostAnswer）
   *   'changed' 和上次記的不一樣；'refused' StrictHostKeyChecking=yes 而且沒見過 —— 訊息都印了，連線要由呼叫的人關掉
   */
  function hostCheck(S) {
    const k = known(), strict = (S.auth && S.auth.strict) || 'ask', name = nameOf(S);
    if (k[name] && k[name] === S.key) return 'ok';
    if (k[name]) {
      ['@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@', '@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @', '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@',
        'IT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!', 'Someone could be eavesdropping on you right now (man-in-the-middle attack)!', 'It is also possible that a host key has just been changed.',
        `The fingerprint for the ${S.ktype} key sent by the remote host is`, `${S.key}.`, 'Please contact your system administrator.',
        `Add correct host key in ${HOME}/.ssh/known_hosts to get rid of this message.`, `Offending ${S.ktype} key in ${HOME}/.ssh/known_hosts:${Object.keys(k).indexOf(name) + 1}`,
        // 「remove with:」那兩行是 Debian / Ubuntu 的修補加的（上游的 OpenSSH 沒有）
        '  remove with:', `  ssh-keygen -f '${HOME}/.ssh/known_hosts' -R '${name}'`,
        `Host key for ${name} has changed and you have requested strict checking.`, 'Host key verification failed.'].forEach((l) => print(l, 'bad'));
      return 'changed';
    }
    if (strict === 'yes') {
      print(`No ${S.ktype} host key is known for ${name} and you have requested strict checking.`, 'bad');
      print('Host key verification failed.', 'bad');
      return 'refused';
    }
    if (strict !== 'ask') { remember(S); return 'ok'; }
    print(`The authenticity of host '${name} (${S.ip})' can't be established.`);
    print(`${S.ktype} key fingerprint is ${S.key}.`);
    // 同一把金鑰已經用別的名稱記過了（先用 IP 連過、這次用名稱）：列出是 known_hosts 的第幾行；名稱是雜湊過的，印 [hashed name]（最多 8 個）
    const other = Object.keys(k).map((n, i) => ({ n, i })).filter((x) => x.n !== name && k[x.n] === S.key);
    if (!other.length) print('This key is not known by any other names.');
    else {
      print('This host key is known by the following other names/addresses:');
      for (const x of other.slice(0, 8)) print(`    ~/.ssh/known_hosts:${x.i + 1}: [hashed name]`);
      if (other.length > 8) print(`    (${other.length - 8} additional names omitted)`);
    }
    // 「Are you sure …?」是提示字元本身：回答打在同一行（hostPrompt）
    return 'ask';
  }
  function remember(S) {
    const name = nameOf(S);
    known()[name] = S.key;
    print(`Warning: Permanently added '${name}' (${S.ktype}) to the list of known hosts.`, 'dim');
  }
  /** 使用者對「要不要繼續連」的回答：'ok'、'no'（已經印了 Host key verification failed.）、'again'（看不懂，再問一次） */
  function hostAnswer(S, line) {
    const a = line.trim();
    print(`${hostPrompt(S)} ${line}`, 'cmd');
    if (/^yes$/i.test(a) || a === S.key) { remember(S); return 'ok'; }
    if (/^no$/i.test(a)) { print('Host key verification failed.', 'bad'); return 'no'; }
    S.again = true;
    return 'again';
  }
  function hostPrompt(S) { return S.again ? "Please type 'yes', 'no' or the fingerprint:" : 'Are you sure you want to continue connecting (yes/no/[fingerprint])?'; }

  // ───────────────────────── 公開金鑰驗證 ─────────────────────────

  const methodsOf = (S) => sshMethods(st().devices[S.conn.to]);
  const desc = (id) => `${abs(id.path)} ${keyLabel(id.key.type)} ${fpSha256(id.key.blob)}`;

  /**
   * 主機金鑰確認之後的驗證：ssh 手上的身分檔（-i 指定的；沒有指定才是 ~/.ssh/id_rsa、id_ecdsa、id_ed25519）一把一把拿出來問，對方都不收才問密碼。
   * S = { conn, ip, host, user, auth（sshAuthOpts 的結果）, closed?（被拒絕之後這個工具自己要多印的那一行） }。回傳
   *   'ok'      用金鑰登入了，沒有問密碼
   *   'phrase'  對方收這一把，但是私鑰有通關密語：S.ask 是要問的那一句，使用者回答之後呼叫 phrase(S, line)
   *   'pass'    接下來問密碼
   *   'closed'  連線已經結束（訊息都印了）
   */
  function auth(S) {
    const s = st(), d = dev(), o = S.auth || {}, ka = (S.ka ||= { k: 0, list: null, tries: 0, turned: [], locked: [] });
    if (!ka.list) {
      const ids = (o.ids || []).map((p) => { const h = t.hp(p); return h.ok && h.name ? h.key : null; });
      const got = sshIdentities(homeFiles(d), ids);
      (o.ids || []).forEach((p, n) => {
        if (ids[n] == null || got.missing.includes(ids[n])) print(`Warning: Identity file ${tilde(p)} not accessible: No such file or directory.`);
        else if (got.bad.includes(ids[n])) { print(`Load key "${tilde(p)}": error in libcrypto`, 'bad'); hint(`${p} 不是私鑰${/[.]pub$/.test(p) ? '：-i 要指的是沒有 .pub 的那個檔' : ''}`); }
      });
      ka.list = o.pubkey === false ? [] : got.list;
      dbg(S, `Authentications that can continue: ${methodsOf(S).join(',')}`);
    }
    if (methodsOf(S).includes('publickey')) {
      if (ka.k < ka.list.length && !ka.said) { ka.said = true; dbg(S, 'Next authentication method: publickey'); }
      for (; ka.k < ka.list.length; ka.k++) {
        const id = ka.list[ka.k];
        dbg(S, `Offering public key: ${desc(id)}`);
        const r = remoteKeyOffer(s, S.conn, id.key);
        env.commit();
        if (r.closed) {
          if (r.many) { print(`Received disconnect from ${S.ip} port 22:2: Too many authentication failures`, 'bad'); print(`Disconnected from ${S.ip} port 22`, 'bad'); }
          else print(`Connection closed by ${S.ip} port 22`, 'bad');
          if (S.closed) S.closed();
          hint(r.reason);
          return 'closed';
        }
        if (!r.ok) { ka.turned.push(id.path); dbg(S, `Authentications that can continue: ${methodsOf(S).join(',')}`); continue; }
        dbg(S, `Server accepts key: ${desc(id)}`);
        if (id.key.pass) {
          if (o.batch) { ka.locked.push(id.path); continue; } // BatchMode：不能停下來問通關密語，這一把就用不了
          ka.tries = 0;
          S.ask = `Enter passphrase for key '${abs(id.path)}':`;
          return 'phrase';
        }
        return sign(S, id);
      }
    }
    return toPassword(S);
  }
  /** 用私鑰簽章 → 登入 */
  function sign(S, id) {
    const r = remoteKeyLogin(st(), S.conn, id.key);
    env.commit();
    if (r.ok) { S.ka.used = id.path; dbg(S, `Authenticated to ${S.ip} ([${S.ip}]:22) using "publickey".`); return 'ok'; }
    if (r.closed) { print(`Connection closed by ${S.ip} port 22`, 'bad'); if (S.closed) S.closed(); hint(r.reason); return 'closed'; }
    S.ka.turned.push(id.path);
    S.ka.k++;
    return auth(S);
  }
  /** 通關密語：錯了再問，三次都錯就放棄這一把（接著試下一把，或問密碼） */
  function phrase(S, line) {
    const ka = S.ka, id = ka.list[ka.k];
    print(S.ask, 'cmd');
    if (line === id.key.pass) return sign(S, id);
    if (++ka.tries < 3) return 'phrase';
    ka.locked.push(id.path);
    ka.k++;
    return auth(S);
  }
  /** 金鑰這條路走完了：還能不能問密碼 */
  function toPassword(S) {
    const o = S.auth || {}, ka = S.ka, ms = methodsOf(S);
    const can = !o.batch && ((ms.includes('password') && !o.noPass) || (ms.includes('keyboard-interactive') && !o.noKbd));
    const list = (a) => a.map((p) => '~/' + p).join('、'), names = list(ka.turned);
    if (can) {
      dbg(S, `Next authentication method: ${ms.includes('keyboard-interactive') && !o.noKbd ? 'keyboard-interactive' : 'password'}`);
      if (ka.turned.length && !ka.told && !S.noKeyHint) { ka.told = true; hint(`先試了金鑰 ${names}：對方沒有裝這把公鑰（或不收金鑰），所以改問密碼`); }
      return 'pass';
    }
    dbg(S, 'No more authentication methods to try.');
    print(`${S.user}@${S.host}: Permission denied (${ms.join(',')}).`, 'bad');
    if (S.closed) S.closed();
    const srvOnly = !ms.some((x) => x !== 'publickey');
    // 為什麼進不去：密碼這條路為什麼不能走，加上每一把金鑰各自的下場
    const keys = [];
    if (ka.locked.length) keys.push(`金鑰 ${list(ka.locked)} 對方收，可是私鑰有通關密語${o.batch ? '，BatchMode=yes 不會停下來問' : '（三次都沒有打對）'}`);
    if (ka.turned.length) keys.push(`金鑰 ${names} 對方不收`);
    if (!keys.length) keys.push(ka.list.length ? '手上的金鑰用不了' : o.pubkey === false ? '這次連線也不用金鑰（PubkeyAuthentication=no）' : '這台電腦沒有金鑰可以拿出來（ssh-keygen 做一把，再把公鑰裝到對方）');
    hint(`${srvOnly ? '對方只收公開金鑰（密碼驗證關掉了）' : o.batch ? 'BatchMode=yes：不會停下來問密碼' : '這次連線不用密碼（PasswordAuthentication=no / PreferredAuthentications）'}，而${keys.join('；')}`);
    remoteClose(st(), S.conn);
    env.commit();
    return 'closed';
  }

  // ───────────────────────── ssh-keygen ─────────────────────────

  /** 使用者打的路徑 → 家目錄裡的鍵；不在家目錄裡（或指到目錄）回傳 null */
  const keyAt = (p) => { const h = t.hp(p); return h.ok && h.name ? h.key : null; };
  const defPath = (kind) => `${HOME}/.ssh/${KEYGEN_TYPES[kind].file}`;
  /** 預設的金鑰檔：ed25519 的那一個，沒有的話找 ~/.ssh 裡第一把私鑰 */
  const firstKey = () => { const f = homeFiles(dev()); return ['id_ed25519', 'id_ecdsa', 'id_rsa'].map((n) => '.ssh/' + n).find((k) => f[k]) || '.ssh/id_ed25519'; };

  /** 讀一個金鑰檔（私鑰或公鑰）。找不到 / 不是金鑰：印 ssh-keygen 的錯誤訊息，回傳 null */
  function loadKey(p, forPriv) {
    const h = t.hp(p), f = h.ok && h.name ? homeFiles(dev())[h.key] : null;
    if (!f) { print(`ssh-keygen: ${p}: No such file or directory`, 'bad'); return null; }
    const k = keyOfFile(f);
    if (!k || (forPriv && f.kind !== 'sshkey')) { print(forPriv ? `Load key "${p}": error in libcrypto` : `${p} is not a public key file.`, 'bad'); return null; }
    return { key: k, file: f, path: h.key, shown: p };
  }
  const fpLine = (k, md5) => `${k.bits} ${md5 ? fpMd5(k.blob) : fpSha256(k.blob)} ${k.comment || 'no comment'} (${keyLabel(k.type)})`;

  function keygen(args) {
    const o = { t: null, b: null, f: null, N: null, C: null, P: null, E: null, R: null, F: null, q: false, l: false, y: false, p: false };
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (/^-[tbfNCPERF]$/.test(a)) { o[a[1]] = a === '-f' ? tilde(args[++k] ?? '') : args[++k] ?? ''; continue; }
      if (/^-[qlypv]+$/.test(a)) { for (const c of a.slice(1)) if (c !== 'v') o[c] = true; continue; }
      print(`unknown option -- ${a.replace(/^-+/, '')[0] || a}`, 'bad'); KEYGEN_USAGE.forEach((l) => print(l, 'warn'));
      return;
    }
    const d = dev(), s = st();
    if (o.R != null) {
      // 把一台主機的金鑰紀錄刪掉（設備換過、金鑰重新產生過之後）
      const k = known(), name = String(o.R).toLowerCase();
      if (!o.R) { print('ssh-keygen: option requires an argument -- R', 'bad'); return; }
      if (!k[name]) {
        print(`Host ${o.R} not found in ${HOME}/.ssh/known_hosts`, 'dim');
        // 同一台設備可能是用別的名稱記的（用名稱連的就記名稱，不會記 IP）
        const r0 = env.resolve(o.R), alt = Object.keys(k).filter((n) => { const r1 = env.resolve(n); return r0.ok && r1.ok && r1.ip === r0.ip; });
        if (alt.length) hint(`known_hosts 記的是連線時打的名稱：這台是用「${alt.join('」、「')}」記的，要刪就 ssh-keygen -R ${alt[0]}`);
        return;
      }
      print(`# Host ${o.R} found: line ${Object.keys(k).indexOf(name) + 1}`);
      delete k[name];
      print(`${HOME}/.ssh/known_hosts updated.`);
      print(`Original contents retained as ${HOME}/.ssh/known_hosts.old`);
      return;
    }
    if (o.F != null) {
      // 找到的話：「# Host 名稱 found: line N 」（最後有一個空白）接著那一行的原文（雜湊過的）；-l 印「名稱 種類 指紋」。找不到什麼都不印
      const k = known(), name = String(o.F).toLowerCase();
      if (k[name]) {
        print(`# Host ${o.F} found: line ${Object.keys(k).indexOf(name) + 1} `, 'pre');
        print(o.l ? `${o.F} ${keyType(k[name])} ${k[name]}` : t.knownLine(name), 'pre');
      } else if (env.exit) env.exit(1);
      return;
    }
    if (o.l || o.y || o.p) {
      const go = (p) => {
        if (o.l) { const got = loadKey(p, false); if (got) print(fpLine(got.key, /^md5$/i.test(o.E || '')), 'pre'); return; }
        const got = loadKey(p, true);
        if (!got) return;
        if (o.y) {
          const show = () => print(pubLine(got.key), 'pre');
          if (!got.key.pass || o.P === got.key.pass) { show(); return; }
          if (o.P != null) { print(`Load key "${p}": incorrect passphrase supplied to decrypt private key`, 'bad'); return; }
          ask({ tool: 'keygen', stage: 'old', ask: 'Enter passphrase:', then: (line) => { if (line === got.key.pass) show(); else print(`Load key "${p}": incorrect passphrase supplied to decrypt private key`, 'bad'); } });
          return;
        }
        // -p：改通關密語
        const renew = () => {
          print(`Key has comment '${got.key.comment}'`);
          const save = (np) => {
            if (np && np.length < 5) { print(`Saving key "${p}" failed: passphrase is too short (minimum five characters)`, 'bad'); return; }
            sshRekey(s, d, got.path, np);
            env.commit();
            print('Your identification has been saved with the new passphrase.');
          };
          if (o.N != null) { save(o.N); return; }
          ask({ tool: 'keygen', stage: 'pass1', ask: 'Enter new passphrase (empty for no passphrase):', then: (a) => {
            ask({ tool: 'keygen', stage: 'pass2', ask: 'Enter same passphrase again:', then: (b) => { if (a !== b) print('Pass phrases do not match.  Try again.', 'bad'); else save(a); } });
          } });
        };
        if (!got.key.pass || o.P === got.key.pass) { renew(); return; }
        if (o.P != null) { print(`Failed to load key ${p}: incorrect passphrase supplied to decrypt private key`, 'bad'); return; }
        ask({ tool: 'keygen', stage: 'old', ask: 'Enter old passphrase:', then: (line) => { if (line === got.key.pass) renew(); else print(`Failed to load key ${p}: incorrect passphrase supplied to decrypt private key`, 'bad'); } });
      };
      if (o.f != null) { go(o.f); return; }
      const def = abs(firstKey());
      ask({ tool: 'keygen', stage: 'file', ask: `Enter file in which the key is (${def}):`, then: (line) => go(line.trim() || def) });
      return;
    }
    // 做一把新的金鑰
    const spec = keygenSpec(o.t, o.b);
    if (spec.err) { print(spec.err, 'bad'); return; }
    if (!o.q) print(`Generating public/private ${spec.kind} key pair.`);
    const comment = o.C != null ? o.C : `${USER}@${env.HOST}`;
    const save = (shown, key, pass) => {
      if (pass && pass.length < 5) { print(`Saving key "${shown}" failed: passphrase is too short (minimum five characters)`, 'bad'); return; }
      const k = sshKeygen(s, d, { type: spec.type, bits: spec.bits, comment, pass, path: key });
      env.commit();
      if (o.q) return;
      print(`Your identification has been saved in ${shown}`);
      print(`Your public key has been saved in ${shown}.pub`);
      print('The key fingerprint is:');
      print(`${fpSha256(k.blob)} ${comment}`);
      print("The key's randomart image is:");
      randomart(k).forEach((l) => print(l, 'pre'));
    };
    const phrases = (shown, key) => {
      if (o.N != null) { save(shown, key, o.N); return; }
      const first = () => ask({ tool: 'keygen', stage: 'pass1', ask: 'Enter passphrase (empty for no passphrase):', then: (a) => {
        ask({ tool: 'keygen', stage: 'pass2', ask: 'Enter same passphrase again:', then: (b) => { if (a !== b) { print('Passphrases do not match.  Try again.', 'bad'); first(); } else save(shown, key, a); } });
      } });
      first();
    };
    const place = (shown) => {
      const h = t.hp(shown), key = h.ok && h.name ? h.key : null;
      if (!key || isBuiltin(key) || isBuiltin(key + '.pub')) { print(`Saving key "${shown}" failed: ${!h.ok && h.why === 'nodir' ? 'No such file or directory' : h.ok && !h.name ? 'Is a directory' : 'Permission denied'}`, 'bad'); if (!h.ok && h.why === 'outside') hint('這個模擬裡只能放在家目錄和它底下的 .ssh、Desktop、Documents、Downloads'); return; }
      if (key.startsWith('.ssh/') && !sshDir()) print(`Created directory '${HOME}/.ssh'.`);
      if (!homeFiles(d)[key]) { phrases(shown, key); return; }
      print(`${shown} already exists.`);
      ask({ tool: 'keygen', stage: 'yn', ask: 'Overwrite (y/n)?', then: (line) => { if (/^y/i.test(line.trim())) phrases(shown, key); } });
    };
    if (o.f != null) { place(o.f); return; }
    const def = defPath(spec.kind);
    ask({ tool: 'keygen', stage: 'file', ask: `Enter file in which to save the key (${def}):`, then: (line) => place(line.trim() || def) });
  }
  /** 問一句話，等使用者回答（x.then 收到那一行） */
  function ask(x) { begin(x); }
  const SECRET = new Set(['pass', 'pass1', 'pass2', 'old', 'phrase']);

  // ───────────────────────── ssh-copy-id ─────────────────────────

  async function copyId(args, line) {
    const a = sshAuthOpts(args), o = { force: false, dry: false, file: null, has: false }, pos = [];
    for (let k = 0; k < a.rest.length; k++) {
      const x = a.rest[k];
      if (x === '-f') o.force = true; else if (x === '-n') o.dry = true;
      else if (x === '-p') { const p = a.rest[++k]; if (p && +p !== 22) { print(`${ME}: ERROR: ssh: connect to host port ${p}: Connection refused`, 'bad'); hint('這個模擬的 SSH 只在 22 埠'); return undefined; } }
      else if (x === '-h' || x === '-?') { pos.length = 0; break; }
      else if (!x.startsWith('-')) pos.push(x);
    }
    // -i 後面的檔名可以省略（用預設的），所以 -i 吃掉的那個字如果是 帳號@主機，要還回來
    if (a.ids.length) { o.has = true; o.file = tilde(a.ids[a.ids.length - 1]); if (!pos.length && /@/.test(o.file)) { pos.push(o.file); o.file = null; } }
    if (pos.length !== 1) {
      print(`Usage: ${ME} [-h|-?|-f|-n|-s|-x] [-i [identity_file]] [-p port] [-F alternative ssh_config file] [-t target_path] [[-o <ssh -o options>] ...] [user@]hostname`, 'warn');
      ['\t-f: force mode -- copy keys without trying to check if they are already installed', '\t-n: dry run    -- no keys are actually copied', '\t-h|-?: print this help'].forEach((l) => print(l, 'warn'));
      hint('例如 ssh-copy-id backup@10.0.20.5：把這台電腦的公鑰裝到對方那個帳號的 ~/.ssh/authorized_keys');
      return undefined;
    }
    const d = dev(), files = homeFiles(d);
    // 要裝哪一把公鑰：-i 指定的（沒寫 .pub 會自己補上），不然就是 ~/.ssh/ 裡最新的那個 id*.pub
    let pubKey = null, shown = '';
    if (o.file) {
      shown = /\.pub$/.test(o.file) ? o.file : o.file + '.pub';
      pubKey = keyAt(shown);
      if (!pubKey || !files[pubKey]) { print(`${ME}: ERROR: failed to open ID file '${shown}': No such file or directory`, 'bad'); return undefined; }
    } else {
      pubKey = Object.keys(files).filter((k) => /^\.ssh\/id[^/]*\.pub$/.test(k)).sort((x, y) => (files[y].t ?? -1) - (files[x].t ?? -1))[0];
      if (!pubKey) { print(`${ME}: ERROR: No identities found`, 'bad'); hint('這台電腦還沒有金鑰：先用 ssh-keygen 做一把'); return undefined; }
      shown = abs(pubKey);
    }
    const pub = keyOfFile(files[pubKey]);
    if (!pub || files[pubKey].kind === 'sshkey') { print(`${ME}: ERROR: ${shown} is not a public key file.`, 'bad'); return undefined; }
    const m = pos[0].match(/^(?:([^@\s]+)@)?([^@\s]+)$/);
    if (!m) { print(`${ME}: ERROR: ssh: Could not resolve hostname ${pos[0]}: Name or service not known`, 'bad'); return undefined; }
    const user = m[1] || USER, host = m[2];
    print(`${ME}: INFO: Source of key(s) to be installed: "${shown}"`);
    // ssh-copy-id 是一個 shell script，連線都交給 ssh：名稱的 IPv6（AAAA）與 IPv4（A）位址照 RFC 6724 排好、一個一個試；
    // ssh-copy-id 沒有 -4 / -6，要用 -o AddressFamily=inet / inet6
    if ((a.fam === 4 && parseIp6(host) != null) || (a.fam === 6 && parseIp(host) != null)) {
      print(`${ME}: ERROR: ssh: Could not resolve hostname ${host.toLowerCase()}: Address family for hostname not supported`, 'bad');
      hint(`-o AddressFamily=${a.fam === 6 ? 'inet6' : 'inet'} 只用 IPv${a.fam}，但 ${host} 是 IPv${10 - a.fam} 的位址`);
      return undefined;
    }
    const r0 = resolveAll(st(), d.id, host, a.fam);
    if (!r0.ok) { print(`${ME}: ERROR: ssh: Could not resolve hostname ${host.toLowerCase()}: ${gaiText(r0)}`, 'bad'); hint(r0.reason); return undefined; }
    const title = `${d.name}> ${line}`;
    // 第一條連線：拿這把新的金鑰試著登入，登得進去就代表已經裝過了
    let c = null, ip = '', v6 = false, w = null, at = null;
    for (let i = 0; i < r0.addrs.length; i++) {
      const cur = r0.addrs[i];
      at = cur; v6 = cur.v6; ip = addrText(cur);
      c = sshOpen(st(), d.id, cur.ip, user);
      app.showTrace(title, [...(i ? [] : r0.log), ...c.res.log], [...(i ? [] : r0.hops), ...c.res.hops], c.res);
      w = await env.waitConn(c.res, { v6, dst: v6 ? cur.ip : undefined, run: (s, extra) => (c = sshOpen(s, d.id, cur.ip, user, extra)).res, title, timeout: a.timeout, by: `ConnectTimeout=${a.timeout}`, opt: `ssh-copy-id -o ConnectTimeout=3 ${pos[0]}` });
      if (w.aborted) return false;
      const e = c.ok ? null : connErrno(c.res, d.id, v6);
      if (c.ok || (!c.refused && e === 'reset') || i === r0.addrs.length - 1) break;
      hint(nextNote('ssh', host, { v6, shown: ip, w, reason: c.reason, r0 }));
    }
    if (!c.ok) { connFail(c, host, ip, w, v6); return undefined; }
    const x = begin({ tool: 'copyid', conn: c.conn, key: c.key, ktype: c.kind === 'files' ? 'ED25519' : 'RSA', ip, host, user, auth: { ...a, ids: [] }, o, pub, r0, at, v6, line, stage: 'busy', noKeyHint: true });
    env.commit();
    const hk = c.open ? 'ok' : hostCheck(x);
    if (hk === 'ask') { x.stage = 'key'; return x; }
    if (hk !== 'ok') { remoteClose(st(), x.conn); env.commit(); if (hk === 'changed') hint(`${host} 現在是另一台設備在回應（金鑰和上次不一樣）。確定是設備換過的話，輸入 ssh-keygen -R ${host.toLowerCase()} 把舊的紀錄刪掉再連一次`); end(x); return x; }
    filter(x);
    return x;
  }
  function connFail(c, host, ip, w, v6 = false) {
    const e = connErrno(c.res, dev().id, v6);
    if (!c.refused && e === 'reset') { print(`${ME}: ERROR: kex_exchange_identification: read: Connection reset by peer`, 'bad'); print(`${ME}: ERROR: Connection reset by ${ip} port 22`, 'bad'); hint(env.RESET_NOTE + c.reason); return; }
    print(`${ME}: ERROR: ssh: connect to host ${host} port 22: ${c.refused ? 'Connection refused' : e && e !== 'timeout' ? CONN_ERR[e] : 'Connection timed out'}`, 'bad');
    env.unrHint(c.res, v6);
    hint((w && w.note) || c.reason);
  }
  const bye = (x) => { if (x.conn) { remoteClose(st(), x.conn); x.conn = null; } env.commit(); end(x); };

  /** 第一條連線：這把公鑰對方是不是已經有了 */
  function filter(x) {
    const s = st();
    x.stage = 'busy';
    print(`${ME}: INFO: attempting to log in with the new key(s), to filter out any that are already installed`);
    const r = x.conn.authed ? { ok: false } : remoteKeyOffer(s, x.conn, x.pub);
    if (r.ok) remoteKeyLogin(s, x.conn, x.pub);
    if (!r.closed) remoteClose(s, x.conn);
    x.conn = null;
    env.commit();
    if (r.ok && !x.o.force) {
      print('');
      print(`${ME}: WARNING: All keys were skipped because they already exist on the remote system.`, 'warn');
      print('\t\t(if you think this is a mistake, you may want to use -f option)', 'warn');
      print('');
      end(x);
      return;
    }
    print(`${ME}: INFO: 1 key(s) remain to be installed -- if you are prompted now it is to install the new keys`);
    if (x.o.dry) {
      ['=-=-=-=-=-=-=-=', 'Would have added the following key(s):', '', pubLine(x.pub), '=-=-=-=-=-=-=-='].forEach((l) => print(l, 'pre'));
      end(x);
      return;
    }
    // 第二條連線：正常登入（這時候通常要打密碼），把公鑰接到 authorized_keys 後面
    // 用第一條連線連得上的那個位址（ssh 再查一次名稱，順序一樣）
    const c = sshOpen(s, dev().id, x.at.ip, x.user);
    app.showTrace(`${dev().name}> ${x.line}（安裝公鑰）`, c.res.log, c.res.hops, c.res);
    env.commit();
    if (!c.ok) { connFail(c, x.host, x.ip, null, x.v6); end(x); return; }
    x.conn = c.conn; x.ka = null;
    if (c.open) { install(x); return; }
    after(x, auth(x));
  }
  const askPass = (x) => { x.stage = 'pass'; print(`${x.user}@${String(x.host).toLowerCase()}'s password:`); };
  function after(x, k) {
    if (k === 'ok') install(x);
    else if (k === 'phrase') x.stage = 'phrase';
    else if (k === 'pass') askPass(x);
    else { x.conn = null; end(x); }
  }
  /** 登入之後：在對方執行那一串 shell 指令，把公鑰接到 ~/.ssh/authorized_keys 後面 */
  function install(x) {
    const s = st(), to = s.devices[x.conn.to], r = remoteInstallKeys(s, x.conn, [pubLine(x.pub)]);
    const cmd = "exec sh -c 'cd ; umask 077 ; mkdir -p .ssh && { [ -z \"'`tail -1c .ssh/authorized_keys 2>/dev/null`'\" ] || echo >> .ssh/authorized_keys || exit 1; } && cat >> .ssh/authorized_keys || exit 1 ; if type restorecon >/dev/null 2>&1 ; then restorecon -F .ssh .ssh/authorized_keys ; fi'";
    if (!r.ok) {
      if (r.by === 'ios') print(`Line has invalid autocommand "${cmd}"`, 'bad');
      else if (r.by === 'nxos') { print(`Syntax error while parsing '${cmd}'`, 'bad'); print('', 'bad'); print('Cmd exec error.', 'bad'); }
      else if (r.by === 'forti') { print(`${to.name} # Unknown action 0`, 'bad'); print(''); print(`${to.name} # `, 'bad'); }
      else print('client_loop: send disconnect: Broken pipe', 'bad');
      hint(r.by === 'ios' ? `${to.name} 是 Cisco IOS：沒有 shell，也沒有 ~/.ssh/authorized_keys。公鑰要在設定模式用 ip ssh pubkey-chain → username ${x.user} → key-string 貼進去（只收 RSA 的金鑰）`
        : r.by === 'nxos' ? `${to.name} 是 NX-OS：公鑰要在設定模式用 username ${x.user} sshkey <整行公鑰> 設定`
          : r.by === 'forti' ? `${to.name} 是 FortiGate：公鑰要用 config system admin → edit ${x.user} → set ssh-public-key1 "<整行公鑰>" 設定` : '這條連線已經不通：' + r.reason);
      bye(x);
      return;
    }
    print('');
    print(`Number of key(s) added: ${Math.max(1, r.added)}`);
    print('');
    print(`Now try logging into the machine, with:   "ssh '${x.user}@${x.host}'"`);
    print('and check to make sure that only the key(s) you wanted were added.');
    print('');
    hint(`公鑰接在 ${to.name} 上 ${x.user} 的 ~/.ssh/authorized_keys 後面了：之後這台電腦用 scp / sftp 連它不用再打密碼${x.pub && keyHasPass(x) ? '（這把私鑰有通關密語：每次用的時候問的是通關密語，不是對方的密碼）' : ''}`);
    bye(x);
  }
  /** 這把公鑰對應的私鑰有沒有通關密語（提示用） */
  const keyHasPass = (x) => Object.values(homeFiles(dev())).some((f) => f.kind === 'sshkey' && f.key && f.key.blob === x.pub.blob && f.key.pass);

  function copyInput(x, line) {
    const s = st();
    if (x.stage === 'key') {
      const a = hostAnswer(x, line);
      if (a === 'ok') filter(x); else if (a === 'no') bye(x);
      return;
    }
    if (x.stage === 'phrase') { after(x, phrase(x, line)); return; }
    if (x.stage === 'pass') {
      const a = remoteLogin(s, x.conn, line);
      env.commit();
      if (a.ok) { install(x); return; }
      if (a.closed) { print(`${x.user}@${x.host}: Permission denied (${sshMethods(s.devices[x.conn.to]).join(',')}).`, 'bad'); hint(a.reason); x.conn = null; end(x); return; }
      print('Permission denied, please try again.', 'bad');
      askPass(x);
    }
  }

  return {
    hostCheck, hostAnswer, hostPrompt, auth, phrase, known, sshDir,
    /** ssh-keygen、ssh-copy-id：被 Ctrl+C 打斷回傳 false */
    start: async (c, args, line) => (c === 'ssh-keygen' ? keygen(shellWords(line).slice(1)) : copyId(args, line)),
    /** 正在等使用者回答的那一句收到一行 */
    input: (x, line) => {
      if (x.tool === 'copyid') { copyInput(x, line); return; }
      // 這一句答完，下一句可能接著問：整段問答結束了才算這個指令做完（a && b 等的是這個）
      const then = x.then, done = x.done;
      print(SECRET.has(x.stage) ? x.ask : `${x.ask} ${line}`, 'cmd');
      x.done = null;
      end(x);
      then(line);
      const nx = sess();
      if (nx && nx !== x && nx.tool === 'keygen') { const f = nx.done; nx.done = () => { if (f) f(); if (done) done(); }; } else if (done) done();
    },
    prompt: (x) => (x.tool === 'copyid' ? (x.stage === 'key' ? hostPrompt(x) : x.stage === 'phrase' ? x.ask : x.stage === 'pass' ? 'Password:' : '') : x.ask),
    secret: (x) => SECRET.has(x.stage),
    /** 直接按 Enter 也算回答：用預設的檔名、Overwrite (y/n)? 當作不要、主機金鑰那一句會再問一次 */
    blankOk: (x) => (x.tool === 'keygen' && (x.stage === 'file' || x.stage === 'yn')) || (x.tool === 'copyid' && x.stage === 'key'),
    ctrlC: (x) => { print('^C'); if (x.tool === 'copyid') bye(x); else end(x); },
  };
}
