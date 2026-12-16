// SSH 的使用者金鑰（公開金鑰驗證）。
//
// ssh-keygen 做出來的金鑰對放在電腦家目錄的 ~/.ssh/：私鑰 id_ed25519（kind: 'sshkey'，file.key 是金鑰本身）、
// 公鑰 id_ed25519.pub（kind: 'sshpub'，一行文字）。把公鑰裝到對方之後，登入不用再打密碼：
//   Linux 的伺服器：~/.ssh/authorized_keys（ssh-copy-id 裝的；d.ftpUsers[n].keys）
//   Cisco IOS：ip ssh pubkey-chain（只存 MD5 指紋；mgmt.pubkeys）    NX-OS：username … sshkey …（mgmt.pubkeys）
//   FortiGate：config system admin 的 set ssh-public-key1 "…"（mgmt.sshPub）
//
// 金鑰的內容不是真的密碼學：公鑰是「格式正確」的 blob（型別名稱、長度欄位都是真的，所以長度、開頭那幾個字、
// 貼到一半被截斷會解不開，都和真的一樣），裡面的數字是由種子決定的亂數；指紋也是由 blob 決定的固定值。
// 驗證只比「對方有沒有這把公鑰」—— 私鑰檔在誰手上，誰就能用它登入（把私鑰複製到別台電腦一樣能用）。
// 這個檔案不 import 引擎裡的其他模組（remote.js、hostxfer.js、ios.js、fortios.js 都要用它）。

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const HEX = '0123456789abcdef';
function seedOf(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
/** 由字串決定的亂數：同一個字串永遠得到同一串。回傳一個每次給 0 … n-1 的函式 */
function rng(s) {
  let a = seedOf(s) || 1, b = seedOf(s + '/b') || 2;
  return (n) => {
    a ^= a << 13; a >>>= 0; a ^= a >>> 17; a ^= a << 5; a >>>= 0;
    b = (Math.imul(b, 1664525) + 1013904223) >>> 0;
    return ((a ^ b) >>> 0) % n;
  };
}
const pick = (seed, n, set) => { const r = rng(seed); let o = ''; for (let k = 0; k < n; k++) o += set[r(set.length)]; return o; };
const bytesOf = (seed, n) => { const r = rng(seed); return Array.from({ length: n }, () => r(256)); };
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const str = (s) => [...u32(s.length), ...[...s].map((c) => c.charCodeAt(0))];
const blobOf = (bytes) => btoa(String.fromCharCode(...bytes));

// ───────────────────────── 金鑰的種類 ─────────────────────────

/** ssh-keygen -t 的名字 → SSH 協定裡的名字、預設的檔名、畫面上的寫法 */
export const KEYGEN_TYPES = {
  ed25519: { file: 'id_ed25519', label: 'ED25519', bits: 256 },
  rsa: { file: 'id_rsa', label: 'RSA', bits: 3072 },
  ecdsa: { file: 'id_ecdsa', label: 'ECDSA', bits: 256 },
};
/** ssh 預設會拿出來試的身分檔，照這個順序（OpenSSH 9.6） */
export const DEFAULT_IDS = ['id_rsa', 'id_ecdsa', 'id_ed25519'];
/** ssh-rsa → RSA、ecdsa-sha2-nistp256 → ECDSA、ssh-ed25519 → ED25519 */
export const keyLabel = (type) => (type === 'ssh-rsa' ? 'RSA' : type === 'ssh-ed25519' ? 'ED25519' : /^ecdsa-/.test(type || '') ? 'ECDSA' : type === 'ssh-dss' ? 'DSA' : String(type || '').toUpperCase());

/**
 * ssh-keygen 的 -t / -b 對不對。回傳 { type（SSH 的名字）, bits } 或 { err }（ssh-keygen 印的那一行）
 */
export function keygenSpec(t, b) {
  const kind = String(t || 'ed25519').toLowerCase();
  if (!KEYGEN_TYPES[kind]) return { err: `unknown key type ${t}` };
  if (b != null && b !== '' && !/^\d+$/.test(String(b))) return { err: `Bits has bad value ${b} (invalid)` };
  const bits = b == null || b === '' ? KEYGEN_TYPES[kind].bits : +b;
  if (kind === 'rsa') {
    if (bits < 1024) return { err: 'Invalid RSA key length: minimum is 1024 bits' };
    if (bits > 16384) return { err: 'Invalid RSA key length: maximum is 16384 bits' };
    return { kind, type: 'ssh-rsa', bits };
  }
  if (kind === 'ecdsa') {
    if (![256, 384, 521].includes(bits)) return { err: 'Invalid ECDSA key length: valid lengths are 256, 384 or 521 bits' };
    return { kind, type: 'ecdsa-sha2-nistp' + bits, bits };
  }
  return { kind, type: 'ssh-ed25519', bits: 256 }; // ed25519 的長度是固定的，-b 寫什麼都一樣
}

/** 做一把公鑰的 blob（base64）：欄位的結構是真的，數字是種子決定的亂數 */
function makeBlob(type, bits, seed) {
  if (type === 'ssh-rsa') {
    const n = bytesOf(seed, Math.ceil(bits / 8));
    n[0] |= 0x80; n[n.length - 1] |= 1;
    return blobOf([...str('ssh-rsa'), ...u32(3), 1, 0, 1, ...u32(n.length + 1), 0, ...n]);
  }
  if (type === 'ssh-ed25519') return blobOf([...str('ssh-ed25519'), ...u32(32), ...bytesOf(seed, 32)]);
  const c = type.replace('ecdsa-sha2-', ''), len = { nistp256: 32, nistp384: 48, nistp521: 66 }[c];
  return blobOf([...str(type), ...str(c), ...u32(1 + len * 2), 4, ...bytesOf(seed, len * 2)]);
}

/** 把 blob 解開看是不是一把完整的公鑰。回傳 { type, bits }；解不開（被截斷、貼錯、不認得的型別）回傳 null */
function decodeBlob(text) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text) || text.length % 4) return null;
  let bin;
  try { bin = atob(text); } catch { return null; }
  let p = 0;
  const field = () => {
    if (p + 4 > bin.length) return null;
    const n = ((bin.charCodeAt(p) << 24) | (bin.charCodeAt(p + 1) << 16) | (bin.charCodeAt(p + 2) << 8) | bin.charCodeAt(p + 3)) >>> 0;
    p += 4;
    if (p + n > bin.length) return null;
    const s = bin.slice(p, p + n);
    p += n;
    return s;
  };
  const name = field();
  if (name === 'ssh-rsa') {
    const e = field(), n = field();
    if (e == null || n == null || p !== bin.length || n.length < 2) return null;
    return { type: name, bits: (n.length - (n.charCodeAt(0) === 0 ? 1 : 0)) * 8 };
  }
  if (name === 'ssh-ed25519') { const k = field(); return k != null && k.length === 32 && p === bin.length ? { type: name, bits: 256 } : null; }
  const ec = name && name.match(/^ecdsa-sha2-nistp(256|384|521)$/);
  if (ec) { const c = field(), q = field(); return c === 'nistp' + ec[1] && q != null && p === bin.length ? { type: name, bits: +ec[1] } : null; }
  return null;
}

/**
 * 一行公鑰（<型別> <base64> [註解]，也就是 .pub 檔和 authorized_keys 裡的一行）→ { type, blob, comment, bits }；
 * 格式不對、內容解不開、型別和內容對不起來都回傳 null
 */
export function parsePub(text) {
  const t = String(text ?? '').trim().split(/\s+/);
  if (t.length < 2) return null;
  const info = decodeBlob(t[1]);
  if (!info || info.type !== t[0]) return null;
  return { type: t[0], blob: t[1], comment: t.slice(2).join(' '), bits: info.bits };
}
/** 只有 base64 的那一段（IOS 的 key-string 可以只貼這一段）→ { type, blob, bits }，解不開回傳 null */
export function parseBlob(text) {
  const info = decodeBlob(String(text ?? '').trim());
  return info ? { type: info.type, blob: String(text).trim(), comment: '', bits: info.bits } : null;
}
export const pubLine = (k) => `${k.type} ${k.blob}${k.comment ? ' ' + k.comment : ''}`;

// ───────────────────────── 指紋 ─────────────────────────

/** 主機金鑰的指紋（設備、伺服器自己的那一把：只有指紋，沒有內容）：由種子決定，寫法和 SHA256 的指紋一樣 */
export const fpFromSeed = (seed) => 'SHA256:' + pick('host/' + seed, 43, B64);
/** 設備的主機金鑰（hostKeyBlob 做出來的那一把，ssh 連線時給的）：SHA256 指紋就是 hostKey(d)，這裡記下 blob → 指紋 */
const HOST_FP = new Map();
/** SHA256 的指紋（ssh-keygen -l 預設印的那一種） */
export const fpSha256 = (blob) => HOST_FP.get(blob) || 'SHA256:' + pick('sha256/' + blob, 43, B64);
/** SHA-1 的摘要（20 個位元組，十六進位）：nmap 的 ssh-hostkey 算 bubble babble 用的 */
export const fpSha1Hex = (blob) => pick('sha1/' + blob, 40, HEX);
/** MD5 的指紋，32 個十六進位字（大寫、沒有冒號）—— Cisco IOS 的 key-hash 存的就是這個 */
export const fpMd5Hex = (blob) => pick('md5/' + blob, 32, HEX).toUpperCase();
/** ssh-keygen -l -E md5 印的寫法：MD5:xx:xx:… */
export const fpMd5 = (blob) => 'MD5:' + fpMd5Hex(blob).toLowerCase().match(/../g).join(':');

/** ssh-keygen 最後印的那張圖（randomart）：指紋的位元決定一個棋子在 17×9 的格子裡怎麼走 */
export function randomart(k) {
  const W = 17, H = 9, f = Array.from({ length: H }, () => new Array(W).fill(0)), sym = ' .o+=*BOX@%&#/^';
  let x = 8, y = 4;
  for (let b of bytesOf('art/' + k.blob, 32)) {
    for (let n = 0; n < 4; n++) {
      x = Math.max(0, Math.min(W - 1, x + (b & 1 ? 1 : -1)));
      y = Math.max(0, Math.min(H - 1, y + (b & 2 ? 1 : -1)));
      if (f[y][x] < sym.length - 1) f[y][x]++;
      b >>= 2;
    }
  }
  const rows = f.map((r) => r.map((v) => sym[v]));
  rows[4][8] = 'S'; rows[y][x] = 'E';
  const frame = (t) => { const l = Math.floor((W - t.length) / 2); return '+' + '-'.repeat(l) + t + '-'.repeat(W - t.length - l) + '+'; };
  return [frame(`[${keyLabel(k.type)} ${k.bits}]`), ...rows.map((r) => '|' + r.join('') + '|'), frame('[SHA256]')];
}

// ───────────────────────── 金鑰檔 ─────────────────────────

/** 私鑰檔的內容（cat 印出來的樣子）。有通關密語的私鑰，檔頭寫的加密方式不一樣，內容也比較長 */
export function privLines(k) {
  const head = k.pass ? 'b3BlbnNzaC1rZXktdjEAAAAACmFlczI1Ni1jdHIAAAAGYmNyeXB0AAAAGAAAABD' : 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAAB';
  const note = 4 * Math.ceil((k.comment || '').length / 3);
  const body = (k.type === 'ssh-rsa' ? Math.round((0.77 * k.bits + 144) / 4) * 4 : k.type === 'ssh-ed25519' ? 280 : 360 + (k.bits - 256)) + note + (k.pass ? 44 : 0);
  const text = head + pick('priv/' + k.blob + '/' + (k.pass ? 'enc' : ''), body, B64);
  return ['-----BEGIN OPENSSH PRIVATE KEY-----', ...(text.match(/.{1,70}/g) || []), '-----END OPENSSH PRIVATE KEY-----'];
}
const sizeOf = (lines) => lines.reduce((a, l) => a + l.length + 1, 0);

/** 家目錄裡的私鑰檔 / 公鑰檔（d.home 裡的一筆） */
export const privFile = (k) => ({ size: sizeOf(privLines(k)), md5: pick('f/' + k.blob + (k.pass || ''), 32, HEX), kind: 'sshkey', key: { ...k } });
export const pubFile = (k) => ({ size: pubLine(k).length + 1, md5: pick('p/' + k.blob + (k.comment || ''), 32, HEX), kind: 'sshpub', lines: [pubLine(k)] });

/**
 * ssh-keygen：做一把新的金鑰，放進這台電腦的家目錄（path 是 d.home 的鍵，例如 .ssh/id_ed25519；公鑰是 path + '.pub'）。
 * o = { type（SSH 的名字）, bits, comment, pass（通關密語，沒有就不加密）, path }。回傳金鑰
 */
export function sshKeygen(state, d, o) {
  const seq = (state.dyn.keySeq = (state.dyn.keySeq || 0) + 1);
  // 種子：哪一台電腦（名稱、位址）、第幾把、什麼時候做的 —— 不同關卡、不同電腦做出來的金鑰不會一樣
  const who = [d.id, d.name || '', ...Object.values(d.ifaces || {}).map((i) => (i && i.ip) || 0)].join(',');
  const k = { type: o.type, bits: o.bits, blob: makeBlob(o.type, o.bits, `${who}/${seq}/${state.clock || 0}`), comment: o.comment || '', ...(o.pass ? { pass: o.pass } : {}) };
  const t = state.clock || 0, home = (d.home ||= {});
  home[o.path] = { ...privFile(k), t };
  home[o.path + '.pub'] = { ...pubFile(k), t };
  return k;
}
/** 改私鑰的通關密語（ssh-keygen -p）：公鑰不變，只有私鑰檔重新存一次 */
export function sshRekey(state, d, path, pass) {
  const f = (d.home || {})[path];
  if (!f || f.kind !== 'sshkey') return false;
  const k = { ...f.key };
  if (pass) k.pass = pass; else delete k.pass;
  d.home[path] = { ...privFile(k), t: state.clock || 0 };
  return true;
}

/** 家目錄裡的一個檔案是不是金鑰：私鑰回傳金鑰本身，公鑰檔（或任何內容是一行公鑰的文字檔）回傳解析出來的公鑰 */
export const keyOfFile = (f) => (!f ? null : f.kind === 'sshkey' && f.key ? f.key : f.lines && f.lines.length ? parsePub(f.lines.find((l) => l.trim()) || '') : null);

/**
 * 這次連線，ssh 會拿出來試的身分。和 OpenSSH 一樣：-i（或 IdentityFile）指定了、檔案也在，就只用那幾把；
 * 都沒有指定（或指定的檔案不存在：ssh 印一行 Warning，那一個不算）才是 ~/.ssh/ 底下預設的那幾個檔名。這裡沒有 ssh-agent，所以沒有別的來源。
 * files 是家目錄裡的檔案（{ 鍵: 檔案 }），ids 是 -i 指到的鍵（null 代表那個路徑不在家目錄裡）。
 * 回傳 { list: [{ path（鍵）, key }], missing: [指定了但是沒有這個檔案的鍵], bad: [有這個檔案、但不是私鑰的鍵] }
 */
export function sshIdentities(files, ids = []) {
  const list = [], missing = [], bad = [], seen = new Set();
  const add = (path, key) => { if (seen.has(key.blob)) return; seen.add(key.blob); list.push({ path, key }); };
  let configured = 0;
  for (const p of ids) {
    const f = p == null ? null : files[p];
    if (!f) { missing.push(p); continue; }
    configured++;
    if (f.kind !== 'sshkey' || !f.key) { bad.push(p); continue; }
    add(p, f.key);
  }
  if (!configured) for (const n of DEFAULT_IDS) { const f = files['.ssh/' + n]; if (f && f.kind === 'sshkey' && f.key) add('.ssh/' + n, f.key); }
  return { list, missing, bad };
}

// ───────────────────────── 對方那一端：裝了哪些公鑰 ─────────────────────────

/** 對方存的一筆公鑰（{ blob } 或只有 { hash }：IOS 只存 MD5 指紋）是不是用戶端拿出來的這一把 */
export const sameKey = (entry, pub) => !!entry && !!pub && (entry.blob ? entry.blob === pub.blob : !!entry.hash && String(entry.hash).toUpperCase() === fpMd5Hex(pub.blob));

/** authorized_keys 加幾把公鑰（已經有的不重複加）。回傳實際加進去幾把 */
export function authKeysAdd(account, lines) {
  const have = (account.keys ||= []), had = have.length;
  for (const l of lines) { const p = parsePub(l); if (p && !have.some((x) => sameKey(parsePub(x), p))) have.push(pubLine(p)); }
  return have.length - had;
}

/** IOS 的命令列一行最多 254 個字；一個帳號最多兩把公鑰，最多十個帳號 */
export const IOS_LINE_MAX = 254, IOS_KEYS_PER_USER = 2, IOS_KEY_USERS = 10;
/** IOS 的 key-string：一行一行貼進來的資料（每行最多 254 個字，超過的被截掉）接起來，解成一把公鑰。IOS 只收 RSA。解不開回傳 null */
export function iosKeyString(lines) {
  const text = lines.map((l) => String(l).slice(0, IOS_LINE_MAX)).join('').trim();
  if (!text) return null;
  // 整行公鑰（ssh-rsa AAAA… 註解）照 fold 折成幾行貼進來：型別和註解之間有空白；只貼 base64 那一段的話整串沒有空白
  const t = text.split(/\s+/);
  const p = t.length === 1 ? parseBlob(t[0]) : parsePub(t.join(' '));
  return p && p.type === 'ssh-rsa' ? p : null;
}

/** 設備的 SSH 主機金鑰指紋。換了一台設備，或重新產生過金鑰，指紋就不一樣（engine/remote.js 也轉出這一個） */
export const hostKey = (d) => {
  const g = d.mgmt && d.mgmt.sshKey ? d.mgmt.sshKey.gen : 0;
  return fpFromSeed(d.id + '/' + g);
};
/** ssh 連線時設備給的是哪一把：Linux 的伺服器 ED25519（OpenSSH 9.6 的用戶端最先選它），網路設備 RSA（engine/remote.js、ui/term-sshkey.js 的寫法） */
export const hostKeyType = (d) => (d.kind === 'host' || d.kind === 'server' || d.kind === 'internet' ? 'ssh-ed25519' : 'ssh-rsa');
/**
 * 設備的一把主機金鑰（OpenSSH 的 /etc/ssh/ssh_host_*_key、IOS 的 crypto key generate rsa、FortiOS 開機產生的）：
 * { type, bits, blob（base64）, raw（blob 的位元組，字串） }。重新產生過金鑰（mgmt.sshKey.gen）就不一樣；
 * ssh 連線時給的那一把（hostKeyType）的 SHA256 指紋就是 hostKey(d)
 */
export function hostKeyBlob(d, type, bits) {
  const g = d.mgmt && d.mgmt.sshKey ? d.mgmt.sshKey.gen : 0;
  const blob = makeBlob(type, bits, `hostkey/${d.id}/${g}/${type}/${bits}`);
  if (type === hostKeyType(d)) HOST_FP.set(blob, hostKey(d));
  return { type, bits, blob, raw: atob(blob) };
}
