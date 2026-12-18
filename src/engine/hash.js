// 真的 MD5（RFC 1321）與 SHA-1（FIPS 180-4）：輸入是位元組字串（每個字元 0–255），輸出也是位元組字串
// 給 X.509 憑證的指紋用：遊戲裡的憑證是真的 DER，拿 PEM 去 openssl x509 -fingerprint 算出來會一樣

const bytesOf = (s) => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 255; return b; };
/** 補成 64 位元組的倍數：0x80、0、長度（位元數，MD5 小端、SHA-1 大端） */
function pad(b, little) {
  const n = b.length, total = ((n + 8) >> 6) + 1 << 6, out = new Uint8Array(total);
  out.set(b); out[n] = 0x80;
  const bits = n * 8, hi = Math.floor(bits / 2 ** 32), lo = bits >>> 0;
  for (let i = 0; i < 4; i++) {
    if (little) { out[total - 8 + i] = (lo >>> (8 * i)) & 255; out[total - 4 + i] = (hi >>> (8 * i)) & 255; }
    else { out[total - 1 - i] = (lo >>> (8 * i)) & 255; out[total - 5 - i] = (hi >>> (8 * i)) & 255; }
  }
  return out;
}
const rotl = (x, n) => (x << n) | (x >>> (32 - n));

const MD5_S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

export function md5(s) {
  const m = pad(bytesOf(s), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const w = new Array(16);
  for (let o = 0; o < m.length; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = m[o + 4 * i] | (m[o + 4 * i + 1] << 8) | (m[o + 4 * i + 2] << 16) | (m[o + 4 * i + 3] << 24);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const t = d; d = c; c = b;
      b = (b + rotl((a + f + MD5_K[i] + w[g]) | 0, MD5_S[i])) | 0;
      a = t;
    }
    a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
  }
  let out = '';
  for (const x of [a0, b0, c0, d0]) for (let i = 0; i < 4; i++) out += String.fromCharCode((x >>> (8 * i)) & 255);
  return out;
}

export function sha1(s) {
  const m = pad(bytesOf(s), false);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const w = new Array(80);
  for (let o = 0; o < m.length; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = (m[o + 4 * i] << 24) | (m[o + 4 * i + 1] << 16) | (m[o + 4 * i + 2] << 8) | m[o + 4 * i + 3];
    for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
      const t = (rotl(a, 5) + f + e + k + w[i]) | 0;
      e = d; d = c; c = rotl(b, 30); b = a; a = t;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
  }
  let out = '';
  for (const x of [h0, h1, h2, h3, h4]) for (let i = 3; i >= 0; i--) out += String.fromCharCode((x >>> (8 * i)) & 255);
  return out;
}

export const toHex = (s) => Array.from(s, (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
