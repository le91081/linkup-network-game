// 網際網路上的公開 FTP 伺服器（anonymous FTP）：ftp.example.org
//
// 照 Ubuntu 24.04 的 vsftpd 3.0.5 設成給大家下載的伺服器：
//   anonymous_enable=YES、local_enable=NO：只收 anonymous（或 ftp，大小寫都可以），別的帳號一送 USER 就是「530 This FTP server is anonymous only.」
//   no_anon_password=NO：還是會問密碼，隨便填都可以（習慣上填自己的 email；tnftp 的 ftp -a 送的是「anonymous@」）
//   anon_root=/srv/ftp：chroot，登入之後看到的 / 就是那個目錄，cd .. 出不去（停在 /）
//   write_enable=YES、anon_upload_enable=YES、anon_mkdir_write_enable=NO、anon_other_write_enable=NO：
//     只有 /upload 收得下檔案（目錄是 drwx-wx-wx：寫得進去、列不出來；別的地方是 553 Could not create file.）；
//     建目錄、刪除、改名都是 550 Permission denied.；同名的檔案已經在了就不能蓋（anonymous 的上傳是 O_EXCL：553）
//   anon_world_readable_only=YES：傳上去的檔案是 600（anon_umask 077），自己也抓不回來（550 Failed to open file.）
//   hide_ids=YES：LIST 的擁有者一律寫 ftp ftp
//   dirmessage_enable=YES：cd 進有 .message 的目錄，250 前面先印那個檔案的內容（250-…）
// 這台伺服器是 inet.hosts 裡的一筆（files / fileDirs 和區網裡的伺服器同樣的寫法，檔案的時間 t 是模擬時鐘的秒數，
// 關卡開始以前的是負的）。連線的另一端是 internet 那台設備，engine/hostftp.js 的 srvOf 照連的位址找到它

export const PUB_FTP = { name: 'ftp.example.org', ip: '93.184.215.21', ip6: '2606:2800:220:1::21' };
/** 傳到 /upload 的檔案留多久（秒）：README 說一小時就刪 */
export const PUB_UPLOAD_KEEP = 3600;
/** 模擬世界開始的那一刻（engine/ops.js 的 SIM_EPOCH）：這裡不 import ops.js，免得互相 import */
const EPOCH = Date.UTC(2026, 0, 5, 1, 0, 0);
const tOf = (y, mo, d, hh, mm) => Math.round((Date.UTC(y, mo - 1, d, hh, mm) - EPOCH) / 1000);

/** 檔案內容推導出來的 MD5（模擬；和 engine/files.js 的 md5Of 一樣的作法，不 import 那邊免得互相 import） */
function md5(s) {
  let out = '', h = 2166136261;
  for (let k = 0; out.length < 32; k++) {
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    h = Math.imul(h ^ k, 2246822519) >>> 0;
    out += h.toString(16).padStart(8, '0');
  }
  return out.slice(0, 32);
}
const text = (lines, t) => ({ size: lines.join('\n').length + 1, md5: md5(lines.join('\n')), kind: 'other', lines, t, mode: '-rw-r--r--' });
const blob = (name, size, t) => ({ size, md5: md5('pubftp:' + name), kind: 'other', t, mode: '-rw-r--r--' });

const README = [
  '                     Welcome to ftp.example.org',
  '',
  'This is a public FTP server. Log in as "anonymous" (or "ftp") and use',
  'your e-mail address as the password.',
  '',
  '/pub/test   Files for measuring transfer speed (1MB.bin to 1GB.bin).',
  '            The content is random data; MD5SUMS lists the checksums.',
  '/upload     Anonymous uploads. The directory is write-only: you can put',
  '            files there, but you cannot list or download them. Uploaded',
  '            files are deleted after one hour.',
  '',
  'Everything else is read-only. Please use passive mode (EPSV / PASV).',
  'Questions: ftpadmin@example.org',
];
const TESTS = [['1MB.bin', 1048576], ['10MB.bin', 10485760], ['100MB.bin', 104857600], ['1GB.bin', 1073741824]];

/** 伺服器一開始的樣子：檔案、目錄（fileDirs 的值是建立的時間）、只能寫的目錄（wo） */
export function pubFtpHost() {
  const tt = tOf(2024, 11, 2, 3, 15), files = { README: text(README, tOf(2025, 3, 18, 6, 12)) };
  for (const [n, size] of TESTS) files['pub/test/' + n] = blob(n, size, tt);
  // md5sum *.bin 的順序（C locale：數字在字母前面）
  const sums = TESTS.map(([n]) => n).sort().map((n) => `${files['pub/test/' + n].md5}  ${n}`);
  files['pub/test/MD5SUMS'] = text(sums, tt + 40);
  files['pub/test/.message'] = text(['The sizes are exact: 1MB.bin is 1048576 bytes, 1GB.bin is 1073741824 bytes.', 'Use "binary" before you get them (most clients already do).'], tt + 60);
  return {
    ip: PUB_FTP.ip, name: PUB_FTP.name, services: [{ proto: 'tcp', port: 21 }],
    ftp: { pub: true, anon: true, wo: ['upload'] },
    files, fileDirs: { pub: tOf(2023, 6, 20, 8, 40), 'pub/test': tt, upload: tOf(2023, 6, 20, 8, 41) },
  };
}

/** 網際網路上要有這台公開的 FTP 伺服器（舊存檔裡沒有，這裡補上）；有 IPv6 的網際網路（inet.dns6）也給它 AAAA */
export function ensureInetFtp(d) {
  if (!d.inet || d.inet.transit) return;
  let h = d.inet.hosts.find((x) => x.ftp && x.ftp.pub);
  if (!h) d.inet.hosts.push((h = pubFtpHost()));
  if (!d.inet.dns[PUB_FTP.name]) d.inet.dns[PUB_FTP.name] = PUB_FTP.ip;
  if (d.inet.dns6 && !h.ip6) { h.ip6 = PUB_FTP.ip6; d.inet.dns6[PUB_FTP.name] = PUB_FTP.ip6; }
}

/** 網際網路那台設備上，位址 ip（IPv4 是數字、IPv6 是 BigInt）的那台公開 FTP 伺服器；不是就 null */
export function pubFtpAt(dev, ip, parse4, parse6) {
  if (!dev || dev.kind !== 'internet') return null;
  return (dev.inet.hosts || []).find((h) => h.ftp && (typeof ip === 'bigint' ? h.ip6 && parse6(h.ip6) === ip : parse4(h.ip) === ip)) || null;
}

/** /upload 裡放超過一小時的檔案刪掉（伺服器上的排程） */
export function pubPrune(state, srv) {
  if (!srv || !srv.ftp || !srv.files) return;
  const now = state.clock || 0;
  for (const dir of srv.ftp.wo || []) for (const k of Object.keys(srv.files)) if (k.startsWith(dir + '/') && (srv.files[k].t ?? -1) >= 0 && now - srv.files[k].t > PUB_UPLOAD_KEEP) delete srv.files[k];
}
/** 路徑（相對於根）在不在只能寫的目錄（/upload）裡：那個目錄本身或它底下的東西 */
export const inWo = (srv, path) => !!(srv && srv.ftp && (srv.ftp.wo || []).some((w) => path === w || String(path).startsWith(w + '/')));
