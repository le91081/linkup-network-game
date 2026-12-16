// SSH 的線上格式（RFC 4253 的二進位封包、KEXINIT、金鑰交換）：nmap 連到的 SSH 伺服器（ui/nmap-srv.js）與 NSE 腳本
// （ssh-hostkey、ssh2-enum-algos、sshv1，ui/nmap-nse.js）兩端都用這裡。
//
// 伺服器那一端：每一種設備送出去的 KEXINIT 照它真的預設值（SSH_PROFILES），收到用戶端的 KEXINIT 照 OpenSSH kex.c 的
// kex_choose_conf 協商（金鑰交換、主機金鑰、兩個方向各自的加密、MAC（AEAD 的加密不協商 MAC）、壓縮），對不上就關掉連線
// （OpenSSH 的 sshpkt_fatal 不送 DISCONNECT，直接結束）；對得上就回 KEXDH_REPLY（主機金鑰、f、簽章）與 NEWKEYS。
// 金鑰交換的數字與簽章是種子決定的亂數，不是真的密碼學（主機金鑰的 blob 結構是真的，engine/sshkeys.js）。
import { hash } from '../engine/sim/core.js';

const C = String.fromCharCode;
export const u32 = (n) => C((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
export const getU32 = (s, p) => ((s.charCodeAt(p) << 24) | (s.charCodeAt(p + 1) << 16) | (s.charCodeAt(p + 2) << 8) | s.charCodeAt(p + 3)) >>> 0;
/** string：四個位元組的長度加內容 */
export const sstr = (s) => u32(s.length) + s;
/** mpint：二補數、大端，去掉前面的 0；最高位元是 1 的話前面補一個 0 */
export function mpint(b) {
  let k = 0;
  while (k < b.length && b.charCodeAt(k) === 0) k++;
  b = b.slice(k);
  if (b.length && b.charCodeAt(0) & 0x80) b = '\0' + b;
  return u32(b.length) + b;
}
/** 種子決定的 n 個位元組 */
export function bytes(seed, n) {
  let x = (hash(String(seed)) || 1) >>> 0, y = (hash(String(seed) + '#') || 2) >>> 0, s = '';
  for (let i = 0; i < n; i++) {
    x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    y = (Math.imul(y, 1664525) + 1013904223) >>> 0;
    s += C(((x ^ (y >>> 8)) >>> 0) & 255);
  }
  return s;
}

// ───────────────────────── 封包 ─────────────────────────

/** 二進位封包（還沒有加密）：長度、padding 長度、內容、padding；padding 至少 4 個位元組，湊成 8 的倍數（OpenSSH 與 nmap 的 ssh2.lua 一樣） */
export function sshPacket(payload, seed) {
  let pad = 8 - ((payload.length + 5) % 8);
  if (pad < 4) pad += 8;
  return u32(payload.length + pad + 1) + C(pad) + payload + bytes(seed, pad);
}
/** 緩衝區開頭的一個完整封包：{ payload, rest }；還不夠是 null，長度不合理是 { bad: true } */
export function takePacket(buf) {
  if (buf.length < 5) return null;
  const len = getU32(buf, 0);
  if (len < 5 || len > 35000) return { bad: true };
  if (buf.length < 4 + len) return null;
  const pad = buf.charCodeAt(4);
  return { payload: buf.slice(5, 4 + len - pad), rest: buf.slice(4 + len) };
}

/** KEXINIT 的十個名稱清單（順序就是封包裡的順序；ssh2.lua parse_kex_init 的欄位名稱） */
export const KEX_FIELDS = ['kex_algorithms', 'server_host_key_algorithms', 'encryption_algorithms_client_to_server', 'encryption_algorithms_server_to_client',
  'mac_algorithms_client_to_server', 'mac_algorithms_server_to_client', 'compression_algorithms_client_to_server', 'compression_algorithms_server_to_client',
  'languages_client_to_server', 'languages_server_to_client'];
/** SSH_MSG_KEXINIT：20、16 個位元組的 cookie、十個名稱清單、first_kex_packet_follows（0）、保留的 0 */
export const kexinit = (lists, cookie) => C(20) + cookie + lists.map(sstr).join('') + '\0' + u32(0);
/** 解 KEXINIT：{ cookie, kex_algorithms, … }（字串）；不是 KEXINIT 或被截斷是 null */
export function parseKexinit(p) {
  if (!p || p.charCodeAt(0) !== 20 || p.length < 17) return null;
  const o = { cookie: p.slice(1, 17) };
  let q = 17;
  for (const f of KEX_FIELDS) {
    if (q + 4 > p.length) return null;
    const n = getU32(p, q);
    if (q + 4 + n > p.length) return null;
    o[f] = p.slice(q + 4, q + 4 + n);
    q += 4 + n;
  }
  return o;
}

// ───────────────────────── 各家設備的伺服器 ─────────────────────────

/**
 * 伺服器送的 KEXINIT（預設的設定）：
 *   openssh  OpenSSH 9.6p1（Ubuntu 24.04）：myproposal.h 的 KEX_SERVER；kex.c 在 KexAlgorithms 後面加 ext-info-s、kex-strict-s-v00@openssh.com；
 *            主機金鑰是 sshd 預設的三把（ssh_host_rsa_key、ecdsa、ed25519 的順序，RSA 3072 位元），RSA 只列 rsa-sha2-512、rsa-sha2-256
 *            （sshd.c 的 list_hostkey_types 也想加 ssh-rsa，但它不在 HostKeyAlgorithms 的預設裡）
 *   ios152   IOS 15.2(7)E（Catalyst 2960-CX）：金鑰交換只有 diffie-hellman-group-exchange-sha1、group14-sha1，主機金鑰只有 RSA
 *   iosxe    IOS XE 17.9：17.10 之前預設還有 diffie-hellman-group14-sha1 與 hmac-sha1；主機金鑰 rsa-sha2-512、rsa-sha2-256、ssh-rsa
 *   fortios  FortiOS 7.4（config system ssh-config 的預設）：MAC 只有 SHA-2 的；開機產生 RSA 2048、ECDSA 三種、ED25519
 *   ros      RouterOS 7（/ip ssh strong-crypto=no、host-key-type=rsa 2048）
 */
const OPENSSH_KEX = 'sntrup761x25519-sha512@openssh.com,curve25519-sha256,curve25519-sha256@libssh.org,ecdh-sha2-nistp256,ecdh-sha2-nistp384,ecdh-sha2-nistp521,' +
  'diffie-hellman-group-exchange-sha256,diffie-hellman-group16-sha512,diffie-hellman-group18-sha512,diffie-hellman-group14-sha256';
export const SSH_PROFILES = {
  openssh: {
    kex: OPENSSH_KEX + ',ext-info-s,kex-strict-s-v00@openssh.com', keys: [['ssh-rsa', 3072], ['ecdsa-sha2-nistp256', 256], ['ssh-ed25519', 256]],
    enc: 'chacha20-poly1305@openssh.com,aes128-ctr,aes192-ctr,aes256-ctr,aes128-gcm@openssh.com,aes256-gcm@openssh.com',
    mac: 'umac-64-etm@openssh.com,umac-128-etm@openssh.com,hmac-sha2-256-etm@openssh.com,hmac-sha2-512-etm@openssh.com,hmac-sha1-etm@openssh.com,umac-64@openssh.com,umac-128@openssh.com,hmac-sha2-256,hmac-sha2-512,hmac-sha1',
    comp: 'none,zlib@openssh.com', gexMin: 2048,
  },
  ios152: { kex: 'diffie-hellman-group-exchange-sha1,diffie-hellman-group14-sha1', hk: 'x509v3-ssh-rsa,ssh-rsa', enc: 'aes128-ctr,aes192-ctr,aes256-ctr', mac: 'hmac-sha2-256,hmac-sha2-512,hmac-sha1,hmac-sha1-96', comp: 'none', gexMin: 2048 },
  iosxe: {
    kex: 'curve25519-sha256,curve25519-sha256@libssh.org,ecdh-sha2-nistp256,ecdh-sha2-nistp384,ecdh-sha2-nistp521,diffie-hellman-group14-sha256,diffie-hellman-group16-sha512,diffie-hellman-group14-sha1',
    hk: 'rsa-sha2-512,rsa-sha2-256,ssh-rsa', enc: 'chacha20-poly1305@openssh.com,aes128-gcm@openssh.com,aes256-gcm@openssh.com,aes128-gcm,aes256-gcm,aes128-ctr,aes192-ctr,aes256-ctr',
    mac: 'hmac-sha2-256-etm@openssh.com,hmac-sha2-512-etm@openssh.com,hmac-sha2-256,hmac-sha2-512,hmac-sha1', comp: 'none',
  },
  get iosxe1710() {
    const x = SSH_PROFILES.iosxe;
    return { ...x, kex: x.kex.split(',').filter((a) => a !== 'diffie-hellman-group14-sha1').join(','), mac: x.mac.split(',').filter((a) => a !== 'hmac-sha1').join(',') };
  },
  fortios: {
    kex: 'diffie-hellman-group14-sha256,diffie-hellman-group16-sha512,diffie-hellman-group18-sha512,diffie-hellman-group-exchange-sha256,curve25519-sha256@libssh.org,ecdh-sha2-nistp256,ecdh-sha2-nistp384,ecdh-sha2-nistp521',
    hk: 'ecdsa-sha2-nistp521,ecdsa-sha2-nistp384,ecdsa-sha2-nistp256,rsa-sha2-256,rsa-sha2-512,ssh-ed25519',
    keys: [['ssh-rsa', 2048], ['ecdsa-sha2-nistp256', 256], ['ecdsa-sha2-nistp384', 384], ['ecdsa-sha2-nistp521', 521], ['ssh-ed25519', 256]],
    enc: 'aes256-ctr,aes256-gcm@openssh.com', mac: 'hmac-sha2-256,hmac-sha2-256-etm@openssh.com,hmac-sha2-512,hmac-sha2-512-etm@openssh.com', comp: 'none', gexMin: 2048,
  },
  ros: {
    kex: 'curve25519-sha256,diffie-hellman-group-exchange-sha256,diffie-hellman-group14-sha1,diffie-hellman-group-exchange-sha1,diffie-hellman-group1-sha1,ext-info-s',
    hk: 'rsa-sha2-256,ssh-rsa', keys: [['ssh-rsa', 2048]], enc: 'chacha20-poly1305@openssh.com,aes128-ctr,aes192-ctr,aes256-ctr', mac: 'hmac-sha2-256,hmac-sha2-512,hmac-sha1,hmac-md5', comp: 'none', gexMin: 1024,
  },
};
/**
 * Cisco 的 SSH 伺服器：2960-CX 是 IOS 15.2(7)E，其他（ISR 4300、Catalyst 9300、C9800）是 IOS XE；
 * 17.10 以後預設拿掉 diffie-hellman-group14-sha1 與 hmac-sha1（Cisco 17.10 的 SSH 演算法文件）
 */
export const iosSshProf = (platform, v1710) => (platform === 'c2960cx' ? SSH_PROFILES.ios152 : v1710 ? SSH_PROFILES.iosxe1710 : SSH_PROFILES.iosxe);
/** 主機金鑰的演算法用的是哪一把金鑰 */
const keyFor = (alg, keys) => keys.find((k) => (/rsa/.test(alg) ? k.type === 'ssh-rsa' : k.type === alg)) || null;
/** OpenSSH 的 server_host_key_algorithms：照金鑰的順序，RSA 是 rsa-sha2-512、rsa-sha2-256 */
export const hostKeyAlgs = (prof, keys) => prof.hk || keys.flatMap((k) => (k.type === 'ssh-rsa' ? ['rsa-sha2-512', 'rsa-sha2-256'] : [k.type])).join(',');
/** 伺服器的十個清單（兩個方向一樣） */
export const serverLists = (prof, keys) => [prof.kex, hostKeyAlgs(prof, keys), prof.enc, prof.enc, prof.mac, prof.mac, prof.comp, prof.comp, '', ''];

/** match_list：用戶端的清單裡第一個伺服器也有的 */
function choose(client, server) {
  const s = String(server).split(',');
  for (const c of String(client).split(',')) if (c && s.includes(c)) return c;
  return null;
}
const AEAD = /gcm|chacha20-poly1305/;
/**
 * kex_choose_conf（伺服器那一端）：金鑰交換、主機金鑰，然後兩個方向（先 client_to_server）各自的加密、MAC、壓縮。
 * 回傳 { kex, hk } 或 { fail: { err（ssh_err 的字）, offer（對方那一欄的清單） } }
 */
export function negotiate(c, lists) {
  const F = (err, f) => ({ fail: { err, offer: c[f] } });
  const kex = choose(c.kex_algorithms, lists[0]);
  if (!kex || /^(ext-info|kex-strict)/.test(kex)) return F('no matching key exchange method found', 'kex_algorithms');
  const hk = choose(c.server_host_key_algorithms, lists[1]);
  if (!hk) return F('no matching host key type found', 'server_host_key_algorithms');
  for (const [i, dir] of [[2, 'client_to_server'], [3, 'server_to_client']]) {
    const enc = choose(c['encryption_algorithms_' + dir], lists[i]);
    if (!enc) return F('no matching cipher found', 'encryption_algorithms_' + dir);
    if (!AEAD.test(enc) && !choose(c['mac_algorithms_' + dir], lists[i + 2])) return F('no matching MAC found', 'mac_algorithms_' + dir);
    if (!choose(c['compression_algorithms_' + dir], lists[i + 4])) return F('no matching compression method found', 'compression_algorithms_' + dir);
  }
  return { kex, hk };
}

/** 金鑰交換回的那個數字：DH 的群組多大（位元組）、ECDH / curve25519 / sntrup761 的公開值多長 */
const DH_BYTES = (k) => (/group1-/.test(k) ? 128 : /group14-/.test(k) ? 256 : /group16-/.test(k) ? 512 : /group18-/.test(k) ? 1024 : 0);
const ECDH_LEN = { 'curve25519-sha256': 32, 'curve25519-sha256@libssh.org': 32, 'ecdh-sha2-nistp256': 65, 'ecdh-sha2-nistp384': 97, 'ecdh-sha2-nistp521': 133, 'sntrup761x25519-sha512@openssh.com': 1071 };
/** 一個 n 位元組、最高位元組不是 0 也不是 0xff 的數字（比群組的質數小） */
const bigNum = (seed, n) => C(1 + (bytes(seed + '^', 1).charCodeAt(0) % 254)) + bytes(seed, n - 1);
/** 簽章：ED25519 64 個位元組；ECDSA 是 (r, s) 兩個 mpint；RSA 跟模數一樣長（rsa-sha2-256 / 512 的名稱寫演算法） */
function sigBlob(alg, key, seed) {
  if (alg === 'ssh-ed25519') return sstr(sstr(alg) + sstr(bytes(seed, 64)));
  if (/^ecdsa/.test(alg)) {
    const n = { 256: 32, 384: 48, 521: 66 }[key.bits], top = key.bits === 521 ? 1 : 255;
    const v = (t) => { const b = bytes(seed + t, n); return mpint(C(b.charCodeAt(0) & top) + b.slice(1)); };
    return sstr(sstr(alg) + sstr(v('r') + v('s')));
  }
  return sstr(sstr(alg === 'x509v3-ssh-rsa' ? 'ssh-rsa' : alg) + sstr(bigNum(seed, Math.ceil(key.bits / 8))));
}

/**
 * 交換版本字串之後的 SSH 伺服器。prof 是 SSH_PROFILES 的一個，keys = [{ type, bits, raw }]。
 * kexinit()：伺服器的 KEXINIT 封包；feed(資料) → [{ d?, dt, close? }]；fail：協商失敗的原因（給 journal）
 */
export function sshBinary(prof, keys, seed) {
  const lists = serverLists(prof, keys);
  let buf = '', neg = null, n = 0, dead = false;
  const pkt = (payload) => sshPacket(payload, `${seed}/p${n++}`);
  const S = {
    fail: null,
    kexinit: () => pkt(kexinit(lists, bytes(seed + '/cookie', 16))),
    feed(data) {
      if (dead) return [];
      buf += data;
      const out = [];
      for (let p; (p = takePacket(buf));) {
        if (p.bad) { dead = true; out.push({ dt: 0.0002, close: 'fin' }); break; }
        buf = p.rest;
        const t = p.payload.charCodeAt(0);
        if (t === 20 && !neg) {
          const c = parseKexinit(p.payload);
          const r = c ? negotiate(c, lists) : { fail: { err: 'invalid format', offer: '' } };
          if (r.fail) { S.fail = r.fail; dead = true; out.push({ dt: 0.0002, close: 'fin' }); break; }
          neg = r;
        } else if (t === 34 && neg && /group-exchange/.test(neg.kex) && p.payload.length >= 13) {
          // SSH_MSG_KEX_DH_GEX_REQUEST（min、n、max）→ GEX_GROUP：/etc/ssh/moduli 裡最接近 n 的群組（OpenSSH 至少 2048 位元）
          const want = getU32(p.payload, 5), max = getU32(p.payload, 9);
          const bits = Math.min(max, Math.max(want, prof.gexMin || 2048));
          neg.gex = Math.ceil(bits / 8);
          out.push({ d: pkt(C(31) + mpint('\xff' + bytes(`${seed}/gex${bits}`, neg.gex - 2) + '\xd7') + mpint(C(2))), dt: 0.0004 });
        } else if ((t === 30 && neg && !/group-exchange/.test(neg.kex)) || (t === 32 && neg && neg.gex)) {
          // KEXDH_INIT / KEX_ECDH_INIT（30）或 GEX_INIT（32）→ KEXDH_REPLY（31）/ GEX_REPLY（33）：主機金鑰、伺服器的公開值、簽章；接著 NEWKEYS
          const key = keyFor(neg.hk, keys);
          if (!key) { dead = true; out.push({ dt: 0.0002, close: 'fin' }); break; }
          const ec = ECDH_LEN[neg.kex], size = neg.gex || DH_BYTES(neg.kex) || 256;
          const f = ec ? sstr((ec === 65 || ec === 97 || ec === 133 ? '\x04' : '') + bytes(`${seed}/q`, ec - (ec === 65 || ec === 97 || ec === 133 ? 1 : 0))) : mpint(bigNum(`${seed}/f`, size));
          const reply = C(t === 32 ? 33 : 31) + sstr(key.raw) + f + sigBlob(neg.hk, key, `${seed}/sig`);
          // 模冪運算與簽章的時間：群組越大越久，RSA 簽章比 ECDSA / ED25519 慢
          const dt = 0.0006 + (ec ? 0 : size / 256 * 0.0009) + (key.type === 'ssh-rsa' ? key.bits / 3072 * 0.0018 : 0.0001);
          out.push({ d: pkt(reply) + pkt(C(21)), dt });
        }
      }
      return out;
    },
  };
  return S;
}

// ───────────────────────── SSH 1 ─────────────────────────

/** CRC-32（SSH 1 的封包最後是 padding、型別、資料的 CRC） */
function crc32(s) {
  let c = 0xffffffff;
  for (let i = 0; i < s.length; i++) { c ^= s.charCodeAt(i); for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; }
  return (c ^ 0xffffffff) >>> 0;
}
/** SSH 1 的多精度整數：兩個位元組的位元數加內容 */
const mp1 = (b, bits) => C((bits >>> 8) & 255, bits & 255) + b;
/**
 * SSH 1.5 的 SSH_SMSG_PUBLIC_KEY（版本 1.99 的伺服器對 SSH-1.5 的用戶端送的第一個封包）：cookie、伺服器金鑰（768 位元，定時換的那一把）、
 * 主機金鑰（和 SSH 2 的 ssh-rsa 同一把：模數、指數從 blob 拿）、協定旗標、加密與驗證方式的遮罩。還沒加密，padding 是 0
 */
export function ssh1PublicKey(rsaRaw, hostBits, seed) {
  let q = 0;
  const field = () => { const n = getU32(rsaRaw, q); const s = rsaRaw.slice(q + 4, q + 4 + n); q += 4 + n; return s; };
  field();
  const e = field(), nRaw = field().replace(/^\0/, '');
  const srvN = bigNum(seed + '/server', 96);
  const ebits = 17;
  const data = C(2) + bytes(seed + '/cookie1', 8) + u32(768) + mp1(e.replace(/^\0+/, ''), ebits) + mp1(srvN, 768) + u32(hostBits) + mp1(e.replace(/^\0+/, ''), ebits) + mp1(nRaw, hostBits)
    + u32(0) + u32((1 << 2) | (1 << 3)) + u32(1 << 3); // 加密：DES、3DES；驗證：密碼
  const len = data.length + 4, pad = '\0'.repeat(8 - (len % 8));
  return u32(len) + pad + data + u32(crc32(pad + data));
}

// ───────────────────────── nmap 那一端（nselib/ssh2.lua） ─────────────────────────

/** transport.kex_init 的預設值（沒給的欄位） */
export const NMAP_KEX_DEFAULTS = { kex: 'diffie-hellman-group1-sha1', hk: 'ssh-dss,ssh-rsa', enc: 'aes128-cbc,3des-cbc,blowfish-cbc,aes192-cbc,aes256-cbc,aes128-ctr,aes192-ctr,aes256-ctr', mac: 'hmac-md5,hmac-sha1,hmac-ripemd160', comp: 'none', lang: '' };
/** transport.build(transport.kex_init(options))：padding 用 openssl.rand_pseudo_bytes */
export function nmapKexinit(opts, rnd) {
  const o = { ...NMAP_KEX_DEFAULTS, ...opts };
  return sshPacket(kexinit([o.kex, o.hk, o.enc, o.enc, o.mac, o.mac, o.comp, o.comp, o.lang, o.lang], rnd(16)), rnd(8));
}
