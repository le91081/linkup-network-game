// X.509 憑證（RFC 5280）：遊戲裡的每一張憑證（engine/web.js 的 certOf 那種物件）都編成真的 DER。
// 結構、名稱、效期、延伸欄位都和真的一樣（openssl x509 讀得懂，MD5 / SHA-1 指紋是對這些位元組算的真的雜湊），
// 只有公鑰與簽章的位元組是照憑證產生的固定亂數（不是真的 RSA / ECDSA 數學，簽章驗不過）。
//
// 憑證物件：{ cn, san, issuer, from, to, serial?, dn?, key?, sig?, profile? }
//   dn：主旨的 RDN（[['C', 'US'], ['CN', 'x']]），沒有就是 CN=cn
//   key：{ type: 'rsa', bits } 或 { type: 'ec', bits: 256 | 384 }（prime256v1、secp384r1），預設 RSA 2048
//   policy：憑證政策的 OID（CA/B 的 2.23.140.1.2.1 是 DV）；crl：CRL 發布點的網址
//   sig：簽章演算法（OpenSSL 的名稱），預設 sha256WithRSAEncryption
//   profile：延伸欄位的樣式（'leaf' CA 簽的、'snakeoil' Ubuntu 的 ssl-cert、'ios' IOS 的自簽、'forti'、'ros'、'go'）
import { md5, sha1 } from './hash.js';
import { INTERMEDIATES, certSelf } from './web.js';
import { CA_FROM, CA_TO } from './pki.js';

const C = String.fromCharCode;
function h32(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
/** 可以重現的亂數位元組 */
function noise(seed, n) {
  let x = h32(seed) || 1, s = '';
  for (let i = 0; i < n; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; s += C((x >>> 8) & 255); }
  return s;
}

// ───── DER ─────
function dlen(n) {
  if (n < 0x80) return C(n);
  let s = '';
  while (n > 0) { s = C(n & 255) + s; n = Math.floor(n / 256); }
  return C(0x80 | s.length) + s;
}
const tlv = (t, v) => C(t) + dlen(v.length) + v;
const SEQ = (...a) => tlv(0x30, a.join(''));
const SET = (...a) => tlv(0x31, a.join(''));
function OID(s) {
  const p = s.split('.').map(Number);
  let out = C(40 * p[0] + p[1]);
  for (const x of p.slice(2)) {
    let b = C(x & 127), y = Math.floor(x / 128);
    while (y) { b = C(0x80 | (y & 127)) + b; y = Math.floor(y / 128); }
    out += b;
  }
  return tlv(6, out);
}
/** INTEGER：去掉多餘的前導 0，最高位元是 1 的前面補 0（不然變成負數） */
function INT(b) {
  let x = b;
  while (x.length > 1 && x.charCodeAt(0) === 0 && !(x.charCodeAt(1) & 0x80)) x = x.slice(1);
  if (x.charCodeAt(0) & 0x80) x = '\0' + x;
  return tlv(2, x);
}
function intN(n) { let s = ''; do { s = C(n & 255) + s; n = Math.floor(n / 256); } while (n > 0); return INT(s); }
const NUL = '\x05\0';
const BITS = (b, unused = 0) => tlv(3, C(unused) + b);
const OCT = (b) => tlv(4, b);
const BOOL = (v) => tlv(1, v ? '\xff' : '\0');
const utf8 = (s) => Array.from(new TextEncoder().encode(String(s)), (b) => C(b)).join('');
const two = (n) => String(n).padStart(2, '0');
/** 2049 年以前是 UTCTime（YYMMDDHHMMSSZ），2050 年以後是 GeneralizedTime（RFC 5280 4.1.2.5） */
function TIME(ms) {
  const d = new Date(ms), y = d.getUTCFullYear();
  const body = two(d.getUTCMonth() + 1) + two(d.getUTCDate()) + two(d.getUTCHours()) + two(d.getUTCMinutes()) + two(d.getUTCSeconds()) + 'Z';
  return y >= 1950 && y < 2050 ? tlv(0x17, two(y % 100) + body) : tlv(0x18, String(y) + body);
}

// ───── 名稱 ─────
/** 屬性：OID 與 OpenSSL 的長名稱（nmap 的 cert.subject 用長名稱當鍵） */
const ATTR = {
  C: ['2.5.4.6', 'countryName'], ST: ['2.5.4.8', 'stateOrProvinceName'], L: ['2.5.4.7', 'localityName'], O: ['2.5.4.10', 'organizationName'],
  OU: ['2.5.4.11', 'organizationalUnitName'], CN: ['2.5.4.3', 'commonName'], emailAddress: ['1.2.840.113549.1.9.1', 'emailAddress'], DC: ['0.9.2342.19200300.100.1.25', 'domainComponent'],
};
/** countryName 只能是 PrintableString；emailAddress、DC 是 IA5String；其他用 UTF8String（OpenSSL 的 string_mask = utf8only） */
const NAME = (dn) => SEQ(...dn.map(([k, v]) => SET(SEQ(OID(ATTR[k][0]), k === 'C' ? tlv(0x13, v) : k === 'emailAddress' || k === 'DC' ? tlv(0x16, v) : tlv(0x0c, utf8(v))))));

/** 公開 CA 的名稱（真的根憑證與中繼憑證的主旨） */
const CA_DN = {
  "Let's Encrypt R11": [['C', 'US'], ['O', "Let's Encrypt"], ['CN', 'R11']],
  "Let's Encrypt E8": [['C', 'US'], ['O', "Let's Encrypt"], ['CN', 'E8']],
  'ISRG Root X2': [['C', 'US'], ['O', 'Internet Security Research Group'], ['CN', 'ISRG Root X2']],
  'ISRG Root X1': [['C', 'US'], ['O', 'Internet Security Research Group'], ['CN', 'ISRG Root X1']],
  'DigiCert Global Root G2': [['C', 'US'], ['O', 'DigiCert Inc'], ['OU', 'www.digicert.com'], ['CN', 'DigiCert Global Root G2']],
  'DigiCert Global G2 TLS RSA SHA256 2020 CA1': [['C', 'US'], ['O', 'DigiCert Inc'], ['CN', 'DigiCert Global G2 TLS RSA SHA256 2020 CA1']],
  'GlobalSign Root R3': [['OU', 'GlobalSign Root CA - R3'], ['O', 'GlobalSign'], ['CN', 'GlobalSign']],
  // Fortinet 簽裝置憑證的中繼 CA（FortiGate、FortiSandbox 的出廠憑證）
  'fortinet-subca2001': [['C', 'US'], ['ST', 'California'], ['L', 'Sunnyvale'], ['O', 'Fortinet'], ['OU', 'Certificate Authority'], ['CN', 'fortinet-subca2001'], ['emailAddress', 'support@fortinet.com']],
};
/** 中繼 CA 自己的效期（真的那幾張） */
const CA_LIFE = {
  "Let's Encrypt R11": [Date.UTC(2024, 2, 13), Date.UTC(2027, 2, 12, 23, 59, 59)],
  "Let's Encrypt E8": [Date.UTC(2024, 2, 13), Date.UTC(2027, 2, 12, 23, 59, 59)],
  'DigiCert Global G2 TLS RSA SHA256 2020 CA1': [Date.UTC(2021, 2, 30), Date.UTC(2031, 2, 29, 23, 59, 59)],
};
const CA_BITS = { 'ISRG Root X1': 4096 };
/** ECDSA 的 CA（Let's Encrypt 的 E 系列與 ISRG Root X2 都是 P-384） */
const CA_EC = { "Let's Encrypt E8": 384, 'ISRG Root X2': 384 };
export const caDn = (name) => CA_DN[name] || [['CN', name]];
export const subjectDn = (c) => c.dn || [['CN', c.cn]];
export const issuerDn = (c) => (certSelf(c) ? subjectDn(c) : c.issuerDn || caDn(c.issuer));
/** curl -v 的 subject / issuer：「C=US; O=DigiCert Inc; CN=…」 */
export const dnLine = (dn) => dn.map(([k, v]) => `${k}=${v}`).join('; ');

// ───── 公鑰與簽章 ─────
// P-256 / P-384 的點要真的在曲線上（OpenSSL 讀公鑰的時候會檢查）：x 照種子挑，y = √(x³ − 3x + b)（兩條的 p ≡ 3 mod 4，平方根是 a^((p+1)/4)）
const CURVES = {
  256: { p: 2n ** 256n - 2n ** 224n + 2n ** 192n + 2n ** 96n - 1n, b: 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn, oid: '1.2.840.10045.3.1.7', name: 'prime256v1' },
  384: { p: 2n ** 384n - 2n ** 128n - 2n ** 96n + 2n ** 32n - 1n, b: 0xb3312fa7e23ee7e4988e056be3f82d19181d9c6efe8141120314088f5013875ac656398d8a2ed19d2a85c8edd3ec2aefn, oid: '1.3.132.0.34', name: 'secp384r1' },
};
function modPow(a, e, m) { let r = 1n; a %= m; while (e > 0n) { if (e & 1n) r = (r * a) % m; a = (a * a) % m; e >>= 1n; } return r; }
const big2bytes = (n, len) => n.toString(16).padStart(len * 2, '0').match(/../g).map((h) => C(parseInt(h, 16))).join('');
function ecPoint(seed, bits) {
  const { p, b } = CURVES[bits], len = bits / 8;
  let x = BigInt('0x' + Array.from(noise(seed, len), (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('')) % p;
  for (;;) {
    const rhs = (((x * x % p) * x - 3n * x + b) % p + p) % p, y = modPow(rhs, (p + 1n) / 4n, p);
    if (y * y % p === rhs) return '\x04' + big2bytes(x, len) + big2bytes(y, len);
    x = (x + 1n) % p;
  }
}
function pubKey(seed, key) {
  if (key.type === 'ec') {
    const bits = key.bits === 384 || key.curve === 'secp384r1' ? 384 : 256, pt = ecPoint('ec:' + seed, bits);
    return { spki: SEQ(SEQ(OID('1.2.840.10045.2.1'), OID(CURVES[bits].oid)), BITS(pt)), raw: pt, type: 'ec', bits };
  }
  const n = key.bits / 8, r = noise('n:' + seed, n);
  const m = C(r.charCodeAt(0) | 0x80) + r.slice(1, -1) + C(r.charCodeAt(n - 1) | 1);
  const rsa = SEQ(INT(m), intN(65537));
  return { spki: SEQ(SEQ(OID('1.2.840.113549.1.1.1'), NUL), BITS(rsa)), raw: rsa, type: 'rsa', bits: key.bits, modulus: m };
}
const SIG = {
  sha256WithRSAEncryption: '1.2.840.113549.1.1.11', sha1WithRSAEncryption: '1.2.840.113549.1.1.5', sha384WithRSAEncryption: '1.2.840.113549.1.1.12',
  'ecdsa-with-SHA256': '1.2.840.10045.4.3.2', 'ecdsa-with-SHA384': '1.2.840.10045.4.3.3',
};
const sigAlg = (name) => SEQ(OID(SIG[name]), /^ecdsa/.test(name) ? '' : NUL);
function sigValue(seed, name, bits) {
  // ECDSA 的 r、s 跟簽的那把金鑰一樣長（P-384 簽的是 48 個位元組）
  if (/^ecdsa/.test(name)) { const n = bits >= 384 ? 48 : 32; return SEQ(INT(noise('r:' + seed, n)), INT(noise('s:' + seed, n))); }
  const r = noise('sig:' + seed, bits / 8);
  return C(r.charCodeAt(0) & 0x7f) + r.slice(1);
}
const colonHex = (b) => Array.from(b, (c) => c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()).join(':');
/** CA 的金鑰（同一個 CA 簽的每一張憑證，授權金鑰識別碼都一樣） */
const caKey = (name) => pubKey('ca:' + name, CA_EC[name] ? { type: 'ec', bits: CA_EC[name] } : { type: 'rsa', bits: CA_BITS[name] || 2048 });

// ───── 延伸欄位 ─────
const KU_NAMES = ['Digital Signature', 'Non Repudiation', 'Key Encipherment', 'Data Encipherment', 'Key Agreement', 'Certificate Sign', 'CRL Sign'];
function keyUsage(list) {
  let b = 0;
  for (const i of list) b |= 0x80 >> i;
  let unused = 0;
  while (unused < 7 && !(b & (1 << unused))) unused++;
  return { der: BITS(C(b), unused), text: list.slice().sort((x, y) => x - y).map((i) => KU_NAMES[i]).join(', ') };
}
const EKU = { serverAuth: ['1.3.6.1.5.5.7.3.1', 'TLS Web Server Authentication'], clientAuth: ['1.3.6.1.5.5.7.3.2', 'TLS Web Client Authentication'] };
const isIp4 = (s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s);
function sanExt(names) {
  const der = SEQ(...names.map((n) => (isIp4(n) ? tlv(0x87, n.split('.').map((x) => C(+x)).join('')) : tlv(0x82, n))));
  return { oid: '2.5.29.17', name: 'X509v3 Subject Alternative Name', der, text: names.map((n) => (isIp4(n) ? `IP Address:${n}` : `DNS:${n}`)).join(', ') };
}
const bc = (ca, crit, pathlen) => ({ oid: '2.5.29.19', name: 'X509v3 Basic Constraints', crit, der: SEQ(ca ? BOOL(true) : '', pathlen != null ? intN(pathlen) : ''), text: (ca ? 'CA:TRUE' : 'CA:FALSE') + (pathlen != null ? `, pathlen:${pathlen}` : '') });
/** 憑證政策（只有 OID、沒有 CPS 的網址：Let's Encrypt 的 DV 是 2.23.140.1.2.1） */
const policies = (oid) => ({ oid: '2.5.29.32', name: 'X509v3 Certificate Policies', der: SEQ(SEQ(OID(oid))), text: `Policy: ${oid}` });
/** CRL 發布點：DistributionPoint 的 fullName 是一個網址 */
const crlDp = (uri) => ({ oid: '2.5.29.31', name: 'X509v3 CRL Distribution Points', der: SEQ(SEQ(tlv(0xa0, tlv(0xa0, tlv(0x86, uri))))), text: `Full Name:\n  URI:${uri}` });
const ku = (list, crit = true) => { const k = keyUsage(list); return { oid: '2.5.29.15', name: 'X509v3 Key Usage', crit, der: k.der, text: k.text }; };
const eku = (...l) => ({ oid: '2.5.29.37', name: 'X509v3 Extended Key Usage', der: SEQ(...l.map((x) => OID(EKU[x][0]))), text: l.map((x) => EKU[x][1]).join(', ') });
const ski = (id) => ({ oid: '2.5.29.14', name: 'X509v3 Subject Key Identifier', der: OCT(id), text: colonHex(id) });
// OpenSSL 3.0 印授權金鑰識別碼不再加「keyid:」
const aki = (id) => ({ oid: '2.5.29.35', name: 'X509v3 Authority Key Identifier', der: SEQ(tlv(0x80, id)), text: colonHex(id) });
const aia = (ocsp, issuers) => ({ oid: '1.3.6.1.5.5.7.1.1', name: 'Authority Information Access', der: SEQ(...[ocsp && SEQ(OID('1.3.6.1.5.5.7.48.1'), tlv(0x86, ocsp)), issuers && SEQ(OID('1.3.6.1.5.5.7.48.2'), tlv(0x86, issuers))].filter(Boolean)), text: [ocsp && `OCSP - URI:${ocsp}`, issuers && `CA Issuers - URI:${issuers}`].filter(Boolean).join('\n') });
const AIA = { "Let's Encrypt R11": [null, 'http://r11.i.lencr.org/'], "Let's Encrypt E8": [null, 'http://e8.i.lencr.org/'], 'DigiCert Global G2 TLS RSA SHA256 2020 CA1': ['http://ocsp.digicert.com', 'http://cacerts.digicert.com/DigiCertGlobalG2TLSRSASHA2562020CA1-1.crt'] };

function extensions(c, me, authId) {
  const san = (c.san || []).length ? [sanExt(c.san)] : [];
  switch (c.profile) {
    // make-ssl-cert（Ubuntu 的 ssl-cert 套件）：openssl req -x509，延伸欄位只有 subjectAltName
    case 'snakeoil': return san;
    // IOS 的 TP-self-signed：CA:TRUE、兩個金鑰識別碼，沒有 SAN
    case 'ios': return [bc(true, true), aki(authId), ski(me)];
    // FortiOS 7.2.1 之後的 Fortinet_GUI_Server：Fortinet_CA_SSL 簽、SAN 放所有介面的 IP
    case 'forti': return [bc(false, false), ku([0, 2]), eku('serverAuth'), aki(authId), ski(me), ...san];
    // RouterOS 的 /certificate add … sign：預設的 key-usage
    case 'ros': return [bc(true, true), ku([0, 2, 3, 5, 6]), eku('serverAuth', 'clientAuth'), ski(me), ...san];
    // mysqld 自己產生的（X509_gen）：只有 basicConstraints
    case 'mysql-ca': return [bc(true, true)];
    case 'mysql': return [bc(false, true)];
    // Go 的 crypto/x509 自己產生的（Portainer）
    case 'go': return [ku([0, 2, 5]), eku('serverAuth'), bc(true, true), ski(me), ...san];
    default: {
      // CA 簽的伺服器憑證：Key Usage（ECDSA 的金鑰不能加密，只有 Digital Signature）、EKU、CA:FALSE、兩個金鑰識別碼、AIA、SAN，有的再加憑證政策與 CRL 發布點
      const a = AIA[c.issuer];
      return [ku(c.key && c.key.type === 'ec' ? [0] : [0, 2]), eku('serverAuth', 'clientAuth'), bc(false, true), ski(me), aki(authId), ...(a ? [aia(a[0], a[1])] : []), ...san,
        ...(c.policy ? [policies(c.policy)] : []), ...(c.crl ? [crlDp(c.crl)] : [])];
    }
  }
}

// ───── 憑證 ─────
const INFO = new Map(); // DER → nmap 看到的內容
const CACHE = new Map();
// btoa：瀏覽器與 Node 16 以後都有
const b64 = (s) => btoa(s);
export const pemOf = (der) => `-----BEGIN CERTIFICATE-----\n${b64(der).match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;

/** 序號：照寫好的十六進位（真的那張），沒有就是固定的亂數（最高位元是 0、最後一位元是 1） */
const serialOf = (hex, seed, n) => (hex ? hex.replace(/[^0-9a-f]/gi, '').replace(/^(.)((..)*)$/, '0$1$2').match(/../g).map((h) => C(parseInt(h, 16))).join('')
  : ((r) => C((r.charCodeAt(0) & 0x7f) | 0x01) + r.slice(1))(noise(seed, n)));
/** nmap 的 cert.pubkey */
const pubInfo = (pk) => (pk.type === 'rsa' ? { type: 'rsa', bits: pk.bits, modulus: Array.from(pk.modulus, (x) => x.charCodeAt(0).toString(16).padStart(2, '0')).join('').replace(/^0+/, '').toUpperCase(), exponent: '65537' }
  : { type: 'ec', bits: pk.bits, ecdhparams: { curve_params: { ec_curve_type: 'namedcurve', curve: CURVES[pk.bits].name } } });
/** 簽章演算法跟著簽的那把金鑰：P-384 是 ecdsa-with-SHA384 */
const sigFor = (k) => (k.type === 'ec' ? (k.bits >= 384 ? 'ecdsa-with-SHA384' : 'ecdsa-with-SHA256') : 'sha256WithRSAEncryption');

function build(c, issuerKeyName) {
  const self = certSelf(c);
  const key = c.key || { type: 'rsa', bits: 2048 };
  const sig = c.sig || (key.type === 'ec' ? 'ecdsa-with-SHA256' : 'sha256WithRSAEncryption');
  const seed = `${c.cn}|${c.from}|${c.keySeed || ''}`;
  const pk = pubKey(seed, key);
  const me = sha1(pk.raw);
  const signer = self ? pk : caKey(issuerKeyName || c.issuer);
  const authId = self ? me : sha1(signer.raw);
  const serial = serialOf(c.serial, 'serial:' + seed, c.profile === 'snakeoil' ? 20 : 16);
  const exts = extensions(c, me, authId);
  const subj = subjectDn(c), iss = issuerDn(c);
  const tbs = SEQ(tlv(0xa0, intN(2)), INT(serial), sigAlg(sig), NAME(iss), SEQ(TIME(c.from), TIME(c.to)), NAME(subj), pk.spki,
    tlv(0xa3, SEQ(...exts.map((e) => SEQ(OID(e.oid), e.crit ? BOOL(true) : '', OCT(e.der))))));
  const der = SEQ(tbs, sigAlg(sig), BITS(sigValue(seed + tbs.length, sig, signer.bits)));
  INFO.set(der, {
    subject: subj.map(([k, v]) => [ATTR[k][1], v]), issuer: iss.map(([k, v]) => [ATTR[k][1], v]),
    pubkey: pubInfo(pk),
    extensions: exts.map((e) => ({ name: e.name, value: e.text, ...(e.crit ? { critical: true } : {}) })),
    sig_algorithm: sig, validity: { notBefore: c.from, notAfter: c.to }, pem: pemOf(der), der, md5: md5(der), sha1: sha1(der),
  });
  return der;
}
/** 一張憑證的 DER（同樣的內容只算一次） */
export function certDer(c) {
  const k = JSON.stringify(c);
  if (!CACHE.has(k)) CACHE.set(k, build(c));
  return CACHE.get(k);
}
/**
 * 中繼 CA 寫好的內容（真的那張）：序號與延伸欄位。Let's Encrypt E8（crt.sh 與 letsencrypt.org/certs/2024/e8.pem）：
 * Key Usage、EKU（用戶端在前）、CA:TRUE pathlen:0、兩個金鑰識別碼、AIA（只有 CA Issuers）、憑證政策、CRL 發布點
 */
const CA_SPEC = {
  "Let's Encrypt E8": { serial: '7e8f145f87b159332d7fd4082b826b69', exts: (me, authId) => [ku([0, 5, 6]), eku('clientAuth', 'serverAuth'), bc(true, true, 0), ski(me), aki(authId),
    aia(null, 'http://x2.i.lencr.org/'), policies('2.23.140.1.2.1'), crlDp('http://x2.c.lencr.org/')] },
};
/** 中繼 CA 自己的憑證（它的上一層是根憑證） */
function caDer(name) {
  const k = 'ca:' + name;
  if (!CACHE.has(k)) {
    const root = INTERMEDIATES[name], [from, to] = CA_LIFE[name] || [CA_FROM, CA_TO];
    const c = { cn: caDn(name).find(([a]) => a === 'CN')[1], dn: caDn(name), issuer: root, issuerDn: caDn(root), from, to, keySeed: 'ca:' + name, profile: 'ca' };
    // 中繼憑證的公鑰要和它簽給別人的那把一樣：直接用 caKey 的種子
    const pk = caKey(name), rootKey = caKey(root);
    const me = sha1(pk.raw), authId = sha1(rootKey.raw);
    const spec = CA_SPEC[name] || {}, sig = sigFor(rootKey);
    const serial = serialOf(spec.serial, 'serial:' + k, 16);
    const exts = spec.exts ? spec.exts(me, authId) : [ku([0, 5, 6]), eku('serverAuth', 'clientAuth'), bc(true, true), ski(me), aki(authId)];
    const tbs = SEQ(tlv(0xa0, intN(2)), INT(serial), sigAlg(sig), NAME(c.issuerDn), SEQ(TIME(from), TIME(to)), NAME(c.dn), pk.spki,
      tlv(0xa3, SEQ(...exts.map((e) => SEQ(OID(e.oid), e.crit ? BOOL(true) : '', OCT(e.der))))));
    const der = SEQ(tbs, sigAlg(sig), BITS(sigValue(k, sig, rootKey.bits)));
    INFO.set(der, {
      subject: c.dn.map(([a, v]) => [ATTR[a][1], v]), issuer: c.issuerDn.map(([a, v]) => [ATTR[a][1], v]),
      pubkey: pubInfo(pk),
      extensions: exts.map((e) => ({ name: e.name, value: e.text, ...(e.crit ? { critical: true } : {}) })),
      sig_algorithm: sig, validity: { notBefore: from, notAfter: to }, pem: pemOf(der), der, md5: md5(der), sha1: sha1(der),
    });
    CACHE.set(k, der);
  }
  return CACHE.get(k);
}
/** 伺服器在 TLS 的 Certificate 訊息送出去的憑證鏈：自己的，加上（有安裝完整憑證鏈的話）中繼 CA 的 */
export function certChain(c, sendChain) {
  if (!c) return [];
  const leaf = certDer(c);
  return (sendChain || c.chain) && !certSelf(c) && INTERMEDIATES[c.issuer] ? [leaf, caDer(c.issuer)] : [leaf];
}
/** nmap 的 socket:get_ssl_certificate()（nse_ssl_cert.cc）看到的內容 */
export const certInfo = (der) => INFO.get(der) || null;
