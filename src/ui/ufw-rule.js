// ufw 0.36.2：一條規則（src/common.py 的 UFWRule）、util.py 的位址與埠號檢查、applications.py 的設定檔、parser.py 的指令文法。
// 都是照原始碼一行一行搬過來的（錯誤訊息、檢查的順序、Python 的小毛病都一樣）；ui/term-ufw.js 用它們
import { getservbyname } from './etc-services.js';

/** ufw 自己的錯誤（印成 ERROR: 訊息、結束狀態 1） */
export class UFWError extends Error {
  constructor(value) { super(String(value)); this.value = String(value); }
}
/** Python 的 ValueError：parse_command 抓到的話印 ERROR: Invalid syntax 加上用法 */
export class PyValueError extends Error {}

// ───────────── Python 與 glibc 的小工具 ─────────────
/** Python 的 int(字串)：前後可以有空白、正負號，數字中間可以有單一個底線；不是整數是 null */
export function pyInt(s) {
  const m = /^\s*([+-]?)(\d+(?:_\d+)*)\s*$/.exec(String(s));
  if (!m) return null;
  const n = Number(m[2].replace(/_/g, ''));
  return m[1] === '-' ? -n || 0 : n;
}
/** Python 3 的 \w（字母、數字、底線，含 Unicode） */
const W = '[\\p{L}\\p{N}_]';
const RE_SERVNAME = new RegExp(`^${W}[\\p{L}\\p{N}_\\-]+`, 'u');

/** glibc 的 inet_pton4：四段 0–255、不能有前置的 0 */
export function inetPton4(s) {
  const out = [0];
  let saw = false, octets = 0;
  for (const ch of String(s)) {
    if (ch >= '0' && ch <= '9') {
      const cur = out[out.length - 1], nw = cur * 10 + (+ch);
      if (saw && cur === 0) return null;
      if (nw > 255) return null;
      out[out.length - 1] = nw;
      if (!saw) { if (++octets > 4) return null; saw = true; }
    } else if (ch === '.' && saw) {
      if (octets === 4) return null;
      out.push(0); saw = false;
    } else return null;
  }
  return octets < 4 ? null : out;
}
/** glibc 2.39 的 inet_pton6（後面可以接 IPv4 的四段）：16 個位元組 */
export function inetPton6(s) {
  s = String(s);
  const tmp = new Array(16).fill(0);
  let i = 0, tp = 0, colonp = -1;
  if (!s.length) return null;
  if (s[0] === ':') { i++; if (i >= s.length || s[i] !== ':') return null; }
  let curtok = i, seen = 0, val = 0;
  while (i < s.length) {
    const ch = s[i++], d = /[0-9a-fA-F]/.test(ch) ? parseInt(ch, 16) : -1;
    if (d >= 0) {
      if (seen === 4) return null;
      val = (val << 4) | d;
      if (val > 0xffff) return null;
      seen++;
      continue;
    }
    if (ch === ':') {
      curtok = i;
      if (seen === 0) { if (colonp >= 0) return null; colonp = tp; continue; }
      else if (i >= s.length) return null;
      if (tp + 2 > 16) return null;
      tmp[tp++] = (val >> 8) & 0xff; tmp[tp++] = val & 0xff;
      seen = 0; val = 0;
      continue;
    }
    if (ch === '.' && tp + 4 <= 16) {
      const v4 = inetPton4(s.slice(curtok));
      if (v4) { for (const b of v4) tmp[tp++] = b; seen = 0; i = s.length; break; }
    }
    return null;
  }
  if (seen > 0) {
    if (tp + 2 > 16) return null;
    tmp[tp++] = (val >> 8) & 0xff; tmp[tp++] = val & 0xff;
  }
  if (colonp >= 0) {
    if (tp === 16) return null;
    const n = tp - colonp, moved = tmp.slice(colonp, tp);
    for (let k = colonp; k < 16; k++) tmp[k] = 0;
    for (let k = 0; k < n; k++) tmp[16 - n + k] = moved[k];
    tp = 16;
  }
  return tp === 16 ? tmp : null;
}
const ntop4 = (b) => b.join('.');
/** glibc 的 inet_ntop6：最長的一段（至少兩組）0 換成 ::，::a.b.c.d 與 ::ffff:a.b.c.d 印成四段 */
export function inetNtop6(b) {
  const w = [];
  for (let k = 0; k < 16; k += 2) w.push((b[k] << 8) | b[k + 1]);
  let best = { base: -1, len: 0 }, cur = { base: -1, len: 0 };
  for (let k = 0; k < 8; k++) {
    if (w[k] === 0) { if (cur.base === -1) cur = { base: k, len: 1 }; else cur.len++; }
    else if (cur.base !== -1) { if (best.base === -1 || cur.len > best.len) best = cur; cur = { base: -1, len: 0 }; }
  }
  if (cur.base !== -1 && (best.base === -1 || cur.len > best.len)) best = cur;
  if (best.base !== -1 && best.len < 2) best = { base: -1, len: 0 };
  let s = '';
  for (let k = 0; k < 8; k++) {
    if (best.base !== -1 && k >= best.base && k < best.base + best.len) { if (k === best.base) s += ':'; continue; }
    if (k !== 0) s += ':';
    if (k === 6 && best.base === 0 && (best.len === 6 || (best.len === 5 && w[5] === 0xffff))) { s += ntop4(b.slice(12)); return s; }
    s += w[k].toString(16);
  }
  if (best.base !== -1 && best.base + best.len === 8) s += ':';
  return s;
}

// ───────────── util.py：位址、網路遮罩 ─────────────
export const SUPPORTED_PROTOCOLS = ['tcp', 'udp', 'ipv6', 'esp', 'ah', 'igmp', 'gre', 'vrrp'];
export const PORTLESS_PROTOCOLS = ['ipv6', 'esp', 'ah', 'igmp', 'gre', 'vrrp'];
export const IPV4_ONLY_PROTOCOLS = ['ipv6', 'igmp'];

function validCidr(nm, v6) {
  return /^[0-9]+$/.test(nm) && +nm >= 0 && +nm <= (v6 ? 128 : 32);
}
function validDottedQuads(nm, v6) {
  if (v6) return false;
  if (!/^[0-9]+\.[0-9.]+$/.test(nm)) return false;
  const q = nm.split('.');
  if (q.length !== 4) return false;
  return q.every((x) => x !== '' && +x >= 0 && +x <= 255);
}
const validNetmask = (nm, v6) => validCidr(nm, v6) || validDottedQuads(nm, v6);
const quadBits = (s) => { const b = inetPton4(s) || s.split('.').map(Number); return ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0; };
const bitsQuad = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
function dottedToCidr(nm) {
  if (!validDottedQuads(nm, false)) throw new PyValueError();
  // socket.inet_aton 收前置的 0（010 是八進位），這裡的遮罩都是 255、0 這類，照十進位
  const bits = nm.split('.').reduce((a, x) => ((a << 8) | (+x & 255)) >>> 0, 0);
  let mbits = 0, found = false;
  for (let n = 0; n < 32; n++) {
    if ((bits >>> n) & 1) found = true;
    else if (found) { mbits = -1; break; } else mbits++;
  }
  const cidr = mbits >= 0 && mbits <= 32 ? String(32 - mbits) : '';
  if (!validCidr(cidr, false)) throw new PyValueError();
  return cidr;
}
function cidrToDotted(cidr) {
  let bits = 0;
  for (let n = 0; n < 32; n++) if (n < +cidr) bits |= 1 << (31 - n);
  return bitsQuad(bits >>> 0);
}
function address4ToNetwork(addr) {
  if (!addr.includes('/')) return addr;
  const t = addr.split('/');
  if (t.length !== 2 || !validDottedQuads(t[0], false)) throw new PyValueError();
  const orig = t[1];
  const nm = validCidr(orig, false) ? cidrToDotted(orig) : orig;
  return `${bitsQuad((quadBits(t[0]) & quadBits(nm)) >>> 0)}/${orig}`;
}
export function validAddress6(addr) {
  if (addr.length > 43 || !/^[a-fA-F0-9:./]+$/.test(addr)) return false;
  const net = addr.split('/');
  if (!inetPton6(net[0])) return false;
  if (net.length > 2) return false;
  if (net.length === 2 && !validCidr(net[1], true)) return false;
  return true;
}
export function validAddress4(addr) {
  if (addr.length > 31 || !/^[0-9./]+$/.test(addr)) return false;
  const net = addr.split('/');
  if (!inetPton4(net[0])) return false;
  if (net.length > 2) return false;
  if (net.length === 2 && !validNetmask(net[1], false)) return false;
  return true;
}
export function validAddress(addr, version = 'any') {
  if (version === '6') return validAddress6(addr);
  if (version === '4') return validAddress4(addr);
  return validAddress4(addr) || validAddress6(addr);
}
/** normalize_address：拿掉 /32（/128）、點分的遮罩換成 CIDR、IPv4 的主機位元清成 0；回傳 [位址, 有沒有改] */
export function normalizeAddress(orig, v6) {
  let net = [];
  let changed = false;
  if (orig.includes('/')) {
    net = orig.split('/');
    if (v6 && net[1] === '128') net.splice(1, 1);
    else if (!v6 && (net[1] === '32' || net[1] === '255.255.255.255')) net.splice(1, 1);
  } else net.push(orig);
  if (!v6 && net.length === 2 && validDottedQuads(net[1], v6)) {
    try { net[1] = dottedToCidr(net[1]); } catch { /* 不連續的遮罩：照原來的點分寫法 */ }
  }
  const bin = v6 ? inetPton6(net[0]) : inetPton4(net[0]);
  if (!bin) throw new PyValueError(); // socket.error
  let addr = v6 ? inetNtop6(bin) : ntop4(bin);
  if (addr !== net[0]) changed = true;
  if (net.length >= 2) {
    addr += '/' + net[1];
    if (!v6) {
      const network = address4ToNetwork(addr);
      if (network !== addr) { addr = network; changed = true; }
    }
  }
  if (!validAddress(addr, v6 ? '6' : '4')) throw new PyValueError();
  return [addr, changed];
}

/** in_network：位址（或網段）在不在這個網段裡（0.0.0.0、:: 什麼都包含） */
export function inNetwork(tested, net, v6) {
  const t = net.split('/');
  if (t.length !== 2 || !validNetmask(t[1], v6)) throw new PyValueError();
  const host = t[0];
  let nm = t[1], a = tested;
  if (host === '0.0.0.0' || host === '::') return true;
  if (a.includes('/')) { const u = a.split('/'); if (u.length !== 2 || !validNetmask(u[1], v6)) throw new PyValueError(); a = u[0]; }
  if (a === '0.0.0.0' || a === '::') return true;
  if (v6 ? !validAddress6(a) || !validAddress6(host) : !validAddress4(a) || !validAddress4(host)) throw new PyValueError();
  if (v6) {
    const A = inetPton6(a), H = inetPton6(host), bits = +nm;
    for (let i = 0; i < 16; i++) {
      const m = bits >= (i + 1) * 8 ? 255 : bits <= i * 8 ? 0 : (0xff << (8 - (bits - i * 8))) & 255;
      if ((A[i] & m) !== (H[i] & m)) return false;
    }
    return true;
  }
  if (validCidr(nm, false)) nm = cidrToDotted(nm);
  const M = quadBits(nm);
  return ((quadBits(a) & M) >>> 0) === ((quadBits(host) & M) >>> 0);
}

/** human_sort：數字照大小、字照小寫排（re.split('([0-9]+)') 切開來比） */
export function humanSort(lst) {
  const key = (k) => k.split(/([0-9]+)/).map((c, i) => (i % 2 ? +c : c.toLowerCase()));
  const cmp = (a, b) => {
    const x = key(a), y = key(b);
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      if (x[i] < y[i]) return -1;
      if (x[i] > y[i]) return 1;
    }
    return x.length - y.length;
  };
  return lst.sort(cmp);
}
/** hex_encode：UTF-8 的位元組寫成十六進位（user.rules 的 comment=） */
export function hexEncode(s) {
  return [...new TextEncoder().encode(s)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** hex_decode：奇數長度去掉最後一個字；不是 UTF-8 的位元組寫成 \xNN（backslashreplace） */
export function hexDecode(h) {
  if (h.length % 2) h = h.slice(0, -1);
  const b = [];
  for (let i = 0; i < h.length; i += 2) b.push(parseInt(h.slice(i, i + 2), 16));
  let out = '';
  for (let i = 0; i < b.length;) {
    const c = b[i], n = c < 0x80 ? 1 : c >= 0xc2 && c < 0xe0 ? 2 : c >= 0xe0 && c < 0xf0 ? 3 : c >= 0xf0 && c < 0xf5 ? 4 : 0;
    const seq = b.slice(i, i + n);
    if (n && seq.length === n && seq.slice(1).every((x) => (x & 0xc0) === 0x80)) {
      try { out += new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(seq)); i += n; continue; } catch { /* 下面當壞的位元組 */ }
    }
    out += '\\x' + c.toString(16).padStart(2, '0');
    i++;
  }
  return out;
}

/** get_services_proto：/etc/services 裡只有 tcp 是 tcp、只有 udp 是 udp、兩個都有是 any；沒有這個名稱就丟錯 */
export function getServicesProto(port) {
  if (getservbyname(port) == null) throw new PyValueError(`service/proto not found`);
  let proto = '';
  if (getservbyname(port, 'tcp') != null) proto = 'tcp';
  if (getservbyname(port, 'udp') != null) proto = proto === 'tcp' ? 'any' : 'udp';
  return proto;
}
/** parse_port_proto：「埠」或「埠/協定」 */
export function parsePortProto(p) {
  const t = p.split('/');
  if (t.length === 1) return [t[0], 'any'];
  if (t.length === 2) {
    if (PORTLESS_PROTOCOLS.includes(t[1])) throw new PyValueError(`Invalid port with protocol '${t[1]}'`);
    return [t[0], t[1]];
  }
  throw new PyValueError('Bad port');
}

// ───────────── common.py：UFWRule ─────────────
export class UFWRule {
  constructor(action, protocol, dport = 'any', dst = '0.0.0.0/0', sport = 'any', src = '0.0.0.0/0', direction = 'in', forward = false, comment = '') {
    this.remove = false; this.updated = false; this.v6 = false;
    this.dst = ''; this.src = ''; this.dport = ''; this.sport = ''; this.protocol = ''; this.multi = false;
    this.dapp = ''; this.sapp = ''; this.action = ''; this.position = 0; this.logtype = '';
    this.ifIn = ''; this.ifOut = ''; this.direction = ''; this.forward = forward; this.comment = '';
    this.setAction(action);
    this.setProtocol(protocol);
    this.setPort(dport);
    this.setPort(sport, 'src');
    this.setSrc(src);
    this.setDst(dst);
    this.setDirection(direction);
    this.comment = comment;
  }
  dup() {
    const r = new UFWRule(this.action, this.protocol);
    for (const k of ['remove', 'updated', 'v6', 'dst', 'src', 'dport', 'sport', 'multi', 'dapp', 'sapp', 'position', 'logtype', 'ifIn', 'ifOut', 'direction', 'forward', 'comment']) r[k] = this[k];
    return r;
  }
  /** format_rule：iptables 的參數（-p all、-j ACCEPT_log 這些之後 _get_rules_from_formatted 再改） */
  format() {
    let s = '';
    if (this.ifIn) s += ` -i ${this.ifIn}`;
    if (this.ifOut) s += ` -o ${this.ifOut}`;
    if (this.protocol === 'any') s += ' -p all';
    else {
      s += ' -p ' + this.protocol;
      if (this.multi) {
        s += ' -m multiport';
        if (this.dport !== 'any' && this.sport !== 'any') s += ` --dports ${this.dport} -m multiport --sports ${this.sport}`;
        else if (this.dport !== 'any') s += ' --dports ' + this.dport;
        else if (this.sport !== 'any') s += ' --sports ' + this.sport;
      }
    }
    if (this.dst !== '0.0.0.0/0' && this.dst !== '::/0') s += ' -d ' + this.dst;
    if (!this.multi && this.dport !== 'any') s += ' --dport ' + this.dport;
    if (this.src !== '0.0.0.0/0' && this.src !== '::/0') s += ' -s ' + this.src;
    if (!this.multi && this.sport !== 'any') s += ' --sport ' + this.sport;
    const l = this.logtype ? '_' + this.logtype : '';
    if (this.action === 'allow') s += ` -j ACCEPT${l}`;
    else if (this.action === 'reject') { s += ` -j REJECT${l}`; if (this.protocol === 'tcp') s += ' --reject-with tcp-reset'; }
    else if (this.action === 'limit') s += ` -j LIMIT${l}`;
    else s += ` -j DROP${l}`;
    if (this.dapp || this.sapp) {
      let c = "-m comment --comment '";
      if (this.dapp) c += 'dapp_' + this.dapp.replace(/ /g, '%20');
      if (this.dapp && this.sapp) c += ',';
      if (this.sapp) c += 'sapp_' + this.sapp.replace(/ /g, '%20');
      s += ' ' + c + "'";
    }
    return s.trim();
  }
  setAction(action) {
    const t = action.toLowerCase().split('_');
    this.action = ['allow', 'reject', 'limit'].includes(t[0]) ? t[0] : 'deny';
    this.setLogtype(t.length > 1 ? t[1] : '');
  }
  setPort(port, loc = 'dst') {
    const err = `Bad port '${port}'`;
    if (port === 'any') { /* 不限 */ }
    else if (loc === 'dst' && this.dapp) { /* 程式的設定檔：埠號之後照設定檔 */ }
    else if (loc === 'src' && this.sapp) { /* 同上 */ }
    else if (/^[,:]/.test(port) || /[,:]$/.test(port)) throw new UFWError(err);
    else if ((port.split(',').length - 1) + (port.split(':').length - 1) > 14) throw new UFWError(err); // iptables multiport 最多 15 個
    else {
      const ports = port.split(',');
      if (ports.length > 1) this.multi = true;
      let tmp = '';
      for (let p of ports) {
        if (/^\d+:\d+$/.test(p)) {
          this.multi = true;
          const ran = p.split(':');
          for (const q of ran) if (+q < 1 || +q > 65535) throw new UFWError(err);
          if (+ran[0] >= +ran[1]) throw new UFWError(err);
        } else if (/^\d+$/.test(p)) {
          if (+p < 1 || +p > 65535) throw new UFWError(err);
        } else if (RE_SERVNAME.test(p)) {
          const n = getservbyname(p);
          if (n == null) throw new UFWError(err);
          p = String(n);
        } else throw new UFWError(err);
        tmp = tmp ? tmp + ',' + p : p;
      }
      port = tmp;
    }
    if (loc === 'src') this.sport = String(port); else this.dport = String(port);
  }
  setProtocol(protocol) {
    if ([...SUPPORTED_PROTOCOLS, 'any'].includes(protocol)) this.protocol = protocol;
    else throw new UFWError(`Unsupported protocol '${protocol}'`);
  }
  fixAnywhere() {
    if (this.v6) {
      if (this.dst && (this.dst === 'any' || this.dst === '0.0.0.0/0')) this.dst = '::/0';
      if (this.src && (this.src === 'any' || this.src === '0.0.0.0/0')) this.src = '::/0';
    } else {
      if (this.dst && (this.dst === 'any' || this.dst === '::/0')) this.dst = '0.0.0.0/0';
      if (this.src && (this.src === 'any' || this.src === '::/0')) this.src = '0.0.0.0/0';
    }
  }
  setV6(v6) { this.v6 = v6; this.fixAnywhere(); }
  setSrc(addr) {
    const t = addr.toLowerCase();
    if (t !== 'any' && !validAddress(t, 'any')) throw new UFWError('Bad source address');
    this.src = t; this.fixAnywhere();
  }
  setDst(addr) {
    const t = addr.toLowerCase();
    if (t !== 'any' && !validAddress(t, 'any')) throw new UFWError('Bad destination address');
    this.dst = t; this.fixAnywhere();
  }
  setInterface(type, name) {
    if (type !== 'in' && type !== 'out') throw new UFWError('Bad interface type');
    name = String(name);
    if (name.includes('!')) throw new UFWError("Bad interface name: reserved character: '!'");
    if (name.includes(':')) throw new UFWError("Bad interface name: can't use interface aliases");
    if (name === '.' || name === '..') throw new UFWError("Bad interface name: can't use '.' or '..'");
    if (!name.length) throw new UFWError('Bad interface name: interface name is empty');
    if ([...name].length > 15) throw new UFWError('Bad interface name: interface name too long');
    if (!/^[a-zA-Z0-9_\-.+,=%@]+$/.test(name)) throw new UFWError('Bad interface name');
    if (type === 'in') this.ifIn = name; else this.ifOut = name;
  }
  setPosition(num) {
    if (String(num) !== '-1' && !/^[0-9]+/.test(String(num))) throw new UFWError(`Insert position '${num}' is not a valid position`);
    const n = pyInt(num);
    if (n == null) throw new PyValueError(); // int('3a')：ValueError
    this.position = n;
  }
  setLogtype(t) {
    if (t.toLowerCase() === 'log' || t.toLowerCase() === 'log-all' || t === '') this.logtype = t.toLowerCase();
    else throw new UFWError(`Invalid log type '${t}'`);
  }
  setDirection(d) {
    if (d === 'in' || d === 'out') this.direction = d;
    else throw new UFWError(`Unsupported direction '${d}'`);
  }
  getComment() { return hexDecode(this.comment); }
  normalize() {
    if (this.src) {
      let ch;
      try { [this.src, ch] = normalizeAddress(this.src, this.v6); } catch { throw new UFWError('Could not normalize source address'); }
      if (ch) this.updated = ch;
    }
    if (this.dst) {
      let ch;
      try { [this.dst, ch] = normalizeAddress(this.dst, this.v6); } catch { throw new UFWError('Could not normalize destination address'); }
      if (ch) this.updated = ch;
    }
    if (this.dport) this.dport = humanSort(this.dport.split(',')).join(',');
    if (this.sport) this.sport = humanSort(this.sport.split(',')).join(',');
  }
  /** match：0 一樣、1 不一樣、-1 只差動作／log／註解、-2 只差註解 */
  static match(x, y) {
    for (const k of ['dport', 'sport', 'protocol', 'src', 'dst', 'v6', 'dapp', 'sapp', 'ifIn', 'ifOut', 'direction', 'forward']) if (x[k] !== y[k]) return 1;
    if (x.action === y.action && x.logtype === y.logtype && x.comment === y.comment) return 0;
    if (x.action === y.action && x.logtype === y.logtype) return -2;
    return -1;
  }
  /**
   * fuzzy_dst_match：x（在聽的那個埠）是不是被規則 y 包含（只看目的地、只看進來的）。0 一樣、1 不符合、-1 包含。
   * ifAddr(介面, v6)：那張網路卡的位址（get_ip_from_if：IPv4 是主要的位址，IPv6 前置長度不是 128 的帶 /長度），沒有是 null
   */
  static fuzzyDstMatch(x, y, ifAddr) {
    const matchPorts = (test, to) => {
      if (test.includes(',') || test.includes(':')) return test === to;
      for (const port of to.split(',')) {
        if (test === port) return true;
        if (port.includes(':')) { const [lo, hi] = port.split(':'); if (pyInt(test) >= pyInt(lo) && pyInt(test) <= pyInt(hi)) return true; }
      }
      return false;
    };
    if (UFWRule.match(x, y) === 0) return 0;
    if (y.direction !== 'in') return 1;
    if (y.forward !== x.forward) return 1;
    if (x.protocol !== y.protocol && y.protocol !== 'any') return 1;
    if (y.dport !== 'any' && !matchPorts(x.dport, y.dport)) return 1;
    if (y.ifIn === '') {
      if (x.ifIn === '' && (x.dst === '::/0' || x.dst === '0.0.0.0/0')) { /* 都沒有指定介面、x 是任何位址：符合 */ }
      else if (x.dst !== y.dst && !y.dst.includes('/')) return 1;
      else if (x.dst !== y.dst && y.dst.includes('/') && x.v6 === y.v6 && !inNetwork(x.dst, y.dst, x.v6)) return 1;
    } else {
      if (x.ifIn !== '' && x.ifIn !== y.ifIn) return 1;
      const ip = ifAddr(y.ifIn, x.v6);
      if (ip == null) return 1;
      if (y.dst !== ip && !y.dst.includes('/')) return 1;
      if (y.dst !== ip && y.dst.includes('/') && x.v6 === y.v6 && !inNetwork(ip, y.dst, x.v6)) return 1;
    }
    if (x.v6 !== y.v6) return 1;
    return -1;
  }
  /** get_app_tuple：同一個程式設定檔展開的那幾條（status 只列一次） */
  appTuple() {
    if (!this.dapp && !this.sapp) return '';
    let t = `${this.dapp} ${this.dst} ${this.sapp} ${this.src}`;
    if (!this.dapp) t = `${this.dport} ${this.dst} ${this.sapp} ${this.src}`;
    if (!this.sapp) t = `${this.dapp} ${this.dst} ${this.sport} ${this.src}`;
    if (!this.ifIn && !this.ifOut) t += ` ${this.direction}`;
    else { if (this.ifIn) t += ` in_${this.ifIn}`; if (this.ifOut) t += ` out_${this.ifOut}`; }
    return t;
  }
  verify(iptype) {
    if (this.protocol !== 'any' && (this.sapp || this.dapp)) throw new UFWError(`Improper rule syntax ('${this.protocol}' specified with app rule)`);
    if (IPV4_ONLY_PROTOCOLS.includes(this.protocol) && iptype === 'v6') throw new UFWError(`Invalid IPv6 address with protocol '${this.protocol}'`);
    if (PORTLESS_PROTOCOLS.includes(this.protocol) && (this.dport !== 'any' || this.sport !== 'any')) throw new UFWError(`Invalid port with protocol '${this.protocol}'`);
  }
}

// ───────────── applications.py：程式的設定檔 ─────────────
/** valid_profile_name：不是 all、不是整數、開頭是英數字 */
export function validProfileName(name) {
  if (name === 'all') return false;
  if (pyInt(name) != null) return false;
  return /^[a-zA-Z0-9][a-zA-Z0-9 _\-.+]*$/.test(name);
}
/** configparser.RawConfigParser 讀一個檔案：{ 區段: { 鍵: 值 } }（鍵轉小寫；同一個檔案裡區段重複是錯） */
function readIni(lines) {
  const out = new Map();
  let cur = null, last = null;
  for (const raw of lines) {
    if (!raw.trim() || /^[#;]/.test(raw.trim())) { last = null; continue; }
    if (/^\s/.test(raw) && cur && last) { cur[last] += '\n' + raw.trim(); continue; }
    const sec = /^\[([^\]]+)\]/.exec(raw);
    if (sec) {
      if (out.has(sec[1])) throw new Error('DuplicateSectionError');
      cur = {}; out.set(sec[1], cur); last = null; continue;
    }
    if (!cur) throw new Error('MissingSectionHeaderError');
    const kv = /^([^=:]+?)\s*[=:]\s*(.*)$/.exec(raw);
    if (!kv) throw new Error('ParsingError');
    last = kv[1].trim().toLowerCase();
    cur[last] = kv[2].trim();
  }
  return out;
}
export function verifyProfile(name, p) {
  for (const f of ['title', 'description', 'ports']) {
    if (!(f in p)) throw new UFWError(`Profile '${name}' missing required field '${f}'`);
    if (!p[f]) throw new UFWError(`Profile '${name}' has empty required field '${f}'`);
  }
  try {
    for (const x of p.ports.split('|')) {
      const [port, proto] = parsePortProto(x);
      if (proto === 'any' && (port.includes(':') || port.includes(','))) throw new Error('bad');
      new UFWRule('ACCEPT', proto, port);
    }
  } catch { throw new UFWError(`Invalid ports in profile '${name}'`); }
  return true;
}
/** get_profiles：檔名排好、跳過隱藏檔與 dpkg 的備份；回傳 { profiles: Map(名稱 → 欄位), warns } */
export function getProfiles(files) {
  const profiles = new Map(), warns = [];
  for (const f of [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (/^\./.test(f.name) || /\.(dpkg-new|dpkg-old|dpkg-dist|rpmnew|rpmsave)$|~$/.test(f.name)) continue;
    let ini;
    try { ini = readIni(f.lines); } catch { warns.push(`Skipping '${f.name}': couldn't process`); continue; }
    for (const [p, kv] of ini) {
      if (p.length > 64) { warns.push(`Skipping '${p}': name too long`); continue; }
      if (!validProfileName(p)) { warns.push(`Skipping '${p}': invalid name`); continue; }
      let inServices = true;
      try { getServicesProto(p); } catch { inServices = false; }
      if (inServices) { warns.push(`Skipping '${p}': also in /etc/services`); continue; }
      const bad = Object.entries(kv).find(([k, v]) => k.length > 64 || v.length > 1024);
      if (bad) { warns.push(bad[0].length > 64 ? `Skipping '${p}': field too long` : `Skipping '${p}': value too long for '${bad[0]}'`); continue; }
      if (profiles.has(p)) warns.push(`Duplicate profile '${p}', using last found`);
      try { verifyProfile(p, kv); profiles.set(p, { ...kv }); } catch (e) { warns.push(e.value || String(e)); }
    }
  }
  return { profiles, warns };
}
export const profilePorts = (p) => (p && p.ports ? p.ports.split('|') : []);

// ───────────── parser.py ─────────────
const lc = (s) => String(s).toLowerCase();
const resp = (action) => ({ action: lc(action), dryrun: false, force: false, data: {} });

/** UFWCommandRule.parse（route 的也走這裡）：type 是 'rule' 或 'route' */
function parseRule(argv, type) {
  let action = '', iptype = '', fromType = 'any', toType = 'any', fromService = '', toService = '', insertPos = '', logtype = '', remove = false;
  if (argv.length && lc(argv[0]) === 'rule') argv.splice(0, 1);
  if (argv.length) {
    if (lc(argv[0]) === 'delete' && argv.length > 1) {
      remove = true;
      argv.splice(0, 1);
      const n = pyInt(argv[0]);
      if (n == null) action = argv[0];
      else return resp(`delete-${n}`);
    } else if (lc(argv[0]) === 'insert') {
      if (argv.length < 4) throw new PyValueError();
      insertPos = argv[1];
      if (insertPos === '0' || insertPos === '-1') throw new UFWError(`Cannot insert rule at position '${insertPos}'`);
      argv.splice(0, 2);
    } else if (lc(argv[0]) === 'prepend') {
      insertPos = -1;
      argv.splice(0, 1);
    }
    action = argv[0];
  }
  if (!['allow', 'deny', 'reject', 'limit'].includes(action)) throw new PyValueError();
  let nargs = argv.length;
  if (nargs < 2) throw new PyValueError();
  let direction = 'in';
  if (nargs > 1 && (lc(argv[1]) === 'in' || lc(argv[1]) === 'out')) direction = lc(argv[1]);
  if (nargs > 2 && argv[2] !== 'on' && (lc(argv[1]) === 'in' || lc(argv[1]) === 'out')) {
    direction = lc(argv[1]);
    argv.splice(1, 1);
    nargs = argv.length;
  }
  let hasIface = false;
  if (nargs > 1 && (argv.includes('in') || argv.includes('out'))) {
    const err = 'Invalid interface clause';
    if (lc(argv[1]) !== 'in' && lc(argv[1]) !== 'out') throw new UFWError(err);
    if (nargs < 3 || lc(argv[2]) !== 'on') throw new UFWError(err);
    argv.splice(2, 1);
    nargs = argv.length;
    hasIface = true;
  }
  let logIdx = 0;
  if (hasIface && nargs > 3 && (lc(argv[3]) === 'log' || lc(argv[3]) === 'log-all')) logIdx = 3;
  else if (nargs > 2 && (lc(argv[1]) === 'log' || lc(argv[1]) === 'log-all')) logIdx = 1;
  if (logIdx > 0) { logtype = lc(argv[logIdx]); argv.splice(logIdx, 1); nargs = argv.length; }
  if (argv.includes('log')) throw new UFWError("Option 'log' not allowed here");
  if (argv.includes('log-all')) throw new UFWError("Option 'log-all' not allowed here");
  let comment = '';
  if (argv.includes('comment')) {
    const ci = argv.indexOf('comment');
    if (ci === argv.length - 1) throw new UFWError("Option 'comment' missing required argument");
    comment = argv[ci + 1];
    if (comment.includes("'")) throw new PyValueError('Comment may not contain "\'"');
    argv.splice(ci, 2);
    nargs = argv.length;
  }
  if (nargs < 2 || nargs > 13) throw new PyValueError();
  const rule = new UFWRule(logtype ? `${action}_${logtype}` : action, 'any', 'any', '0.0.0.0/0', 'any', '0.0.0.0/0', direction, false, hexEncode(comment));
  if (remove) rule.remove = remove;
  else if (insertPos !== '') rule.setPosition(insertPos);
  if (nargs === 2) {
    // 短的寫法：只有程式的名稱或「埠/協定」
    if (validProfileName(argv[1])) {
      let svc = true;
      try { getServicesProto(argv[1]); } catch { svc = false; }
      if (!svc) { iptype = 'both'; rule.dapp = argv[1]; rule.setPort(argv[1], 'dst'); }
    }
    if (!rule.dapp) {
      let port, proto;
      try { [port, proto] = parsePortProto(argv[1]); } catch (e) { throw new UFWError(e.message); }
      if (!/^\d([0-9,:]*\d+)*$/.test(port)) {
        if (port.includes(',') || port.includes(':')) throw new UFWError('Port ranges must be numeric');
        toService = port;
      }
      try { rule.setProtocol(proto); rule.setPort(port, 'dst'); iptype = 'both'; } catch (e) { if (e instanceof UFWError) throw new UFWError('Bad port'); throw e; }
    }
  } else if ((nargs + 1) % 2 !== 0) throw new UFWError('Wrong number of arguments');
  else if (!argv.includes('from') && !argv.includes('to') && !argv.includes('in') && !argv.includes('out')) throw new UFWError("Need 'to' or 'from' clause");
  else {
    // 完整的寫法（PF 那一種）
    const keys = ['proto', 'from', 'to', 'port', 'app', 'in', 'out'];
    const cnt = (w) => argv.filter((x) => x === w).length;
    if (cnt('to') > 1 || cnt('from') > 1 || cnt('proto') > 1 || cnt('port') > 2 || cnt('in') > 1 || cnt('out') > 1 || cnt('app') > 2 || (cnt('app') > 0 && cnt('proto') > 0)) throw new UFWError('Improper rule syntax');
    let loc = '';
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];
      if (i % 2 !== 0 && !keys.includes(argv[i])) throw new UFWError(`Invalid token '${argv[i]}'`);
      if (arg === 'proto') {
        if (i + 1 < nargs) rule.setProtocol(argv[i + 1]); else throw new UFWError("Invalid 'proto' clause");
      } else if (arg === 'in' || arg === 'out') {
        if (i + 1 < nargs) rule.setInterface(arg, argv[i + 1]); else throw new UFWError(`Invalid '${arg}' clause`);
      } else if (arg === 'from' || arg === 'to') {
        if (i + 1 >= nargs) throw new UFWError(`Invalid '${arg}' clause`);
        let a = lc(argv[i + 1]), t;
        if (a === 'any') { a = '0.0.0.0/0'; t = 'any'; } else t = validAddress(a, '6') ? 'v6' : 'v4';
        if (arg === 'from') { fromType = t; rule.setSrc(a); loc = 'src'; } else { toType = t; rule.setDst(a); loc = 'dst'; }
      } else if (arg === 'port' || arg === 'app') {
        if (i + 1 >= nargs) throw new UFWError("Invalid 'port' clause");
        if (loc === '') throw new UFWError(`Need 'from' or 'to' with '${arg}'`);
        const tmp = argv[i + 1];
        if (arg === 'app') { if (loc === 'src') rule.sapp = tmp; else rule.dapp = tmp; }
        else if (!/^\d([0-9,:]*\d+)*$/.test(tmp)) {
          if (tmp.includes(',') || tmp.includes(':')) throw new UFWError('Port ranges must be numeric');
          if (loc === 'src') fromService = tmp; else toService = tmp;
        }
        rule.setPort(tmp, loc);
      }
    }
    if (fromType === 'any' && toType === 'any') iptype = 'both';
    else if (fromType !== 'any' && toType !== 'any' && fromType !== toType) throw new UFWError("Mixed IP versions for 'from' and 'to'");
    else if (fromType !== 'any') iptype = fromType;
    else if (toType !== 'any') iptype = toType;
  }
  // 服務的名稱：協定照 /etc/services
  if (toService || fromService) {
    let proto = '';
    const sp = (s) => { try { return getServicesProto(s); } catch { throw new UFWError('Could not find protocol'); } };
    if (toService) proto = sp(toService);
    if (fromService) {
      if (proto === 'any' || proto === '') proto = sp(fromService);
      else {
        const t = sp(fromService);
        if (proto === 'any' || proto === t) proto = t;
        else if (t !== 'any') throw new UFWError('Protocol mismatch (from/to)');
      }
    }
    if (rule.protocol === 'any') rule.setProtocol(proto);
    else if (proto !== 'any' && rule.protocol !== proto) throw new UFWError(`Protocol mismatch with specified protocol ${rule.protocol}`);
  }
  if (IPV4_ONLY_PROTOCOLS.includes(rule.protocol) && iptype === 'both') iptype = 'v4';
  rule.verify(iptype);
  const r = resp(action);
  r.data = { type, rule, iptype };
  return r;
}
/** UFWCommandRouteRule.parse */
function parseRoute(argv) {
  if (argv.includes('delete')) {
    const idx = argv.indexOf('delete');
    if (argv.length > idx) {
      if (idx + 1 >= argv.length) throw new PyIndexError();
      if (pyInt(argv[idx + 1]) != null) throw new UFWError("'route delete NUM' unsupported. Use 'delete NUM' instead.");
    }
  }
  let ruleArgv, iface = null, strip = null;
  const s = argv.join(' ');
  if (s.includes(' in on ') && s.includes(' out on ')) {
    strip = argv.indexOf('in') > argv.indexOf('out') ? 'in' : 'out';
    const k = argv.indexOf(strip);
    iface = argv[k + 2];
    ruleArgv = [...argv.slice(0, k), ...argv.slice(k + 3)];
  } else if (!/ (in|out) on /.test(s) && !/ app (in|out) /.test(s) && (s.includes(' in ') || s.includes(' out '))) {
    throw new UFWError('Invalid interface clause for route rule');
  } else ruleArgv = argv;
  ruleArgv[0] = 'rule';
  const r = parseRule(ruleArgv, 'route');
  if (r.data.rule) {
    r.data.rule.forward = true;
    if (strip && iface) r.data.rule.setInterface(strip, iface);
  }
  return r;
}
/** Python 的 IndexError（route delete 後面沒有東西）：ufw 沒抓，印 Traceback */
export class PyIndexError extends Error {}

function parseApp(argv) {
  if (argv[0] !== 'app') throw new PyValueError();
  argv.splice(0, 1);
  let nargs = argv.length, name = '', addnew = false;
  let action = lc(argv[0]);
  if (action === 'info' || action === 'update') {
    if (nargs >= 3 && argv[1] === '--add-new') { addnew = true; argv.splice(argv.indexOf('--add-new'), 1); nargs = argv.length; }
    if (nargs < 2) throw new PyValueError();
    name = String(argv[1]).replace(/^[[\]']+|[[\]']+$/g, '');
    if (addnew) action += '-with-new';
  }
  if (action === 'list' && nargs !== 1) throw new PyValueError();
  if (action === 'default') {
    if (nargs < 2) throw new PyValueError();
    const p = lc(argv[1]);
    if (!['allow', 'deny', 'reject', 'skip'].includes(p)) throw new PyValueError();
    action = 'default-' + p;
  }
  const r = resp(action);
  r.data = { type: 'app', name };
  return r;
}
function parseDefault(argv) {
  if (argv.length < 2) throw new PyValueError();
  let direction = 'incoming';
  if (argv.length > 2) {
    const d = lc(argv[2]);
    if (!['incoming', 'input', 'routed', 'forward', 'output', 'outgoing'].includes(d)) throw new PyValueError();
    direction = d.startsWith('in') ? 'incoming' : d.startsWith('out') ? 'outgoing' : 'routed';
  }
  const p = lc(argv[1]);
  if (!['deny', 'allow', 'reject'].includes(p)) throw new PyValueError();
  return resp(`default-${p}-${direction}`);
}
function parseLogging(argv) {
  if (argv.length < 2) throw new PyValueError();
  const l = lc(argv[1]);
  if (l === 'off') return resp('logging-off');
  if (['on', 'low', 'medium', 'high', 'full'].includes(l)) return resp(l === 'on' ? 'logging-on' : 'logging-on_' + l);
  throw new PyValueError();
}
function parseStatus(argv) {
  if (argv.length === 1) return resp('status');
  const v = lc(argv[1]);
  if (v === 'verbose') return resp('status-verbose');
  if (v === 'numbered') return resp('status-numbered');
  throw new PyValueError();
}
const SHOW = { raw: 'show-raw', 'before-rules': 'show-before', 'user-rules': 'show-user', 'after-rules': 'show-after', 'logging-rules': 'show-logging', builtins: 'show-builtins', listening: 'show-listening', added: 'show-added' };
function parseShow(argv) {
  if (argv.length === 1) throw new PyValueError();
  const a = SHOW[lc(argv[1])];
  if (!a) throw new PyValueError();
  return resp(a);
}
function parseBasic(argv) {
  if (argv.length !== 1) throw new PyValueError();
  return resp(argv[0]);
}
/** frontend.py 登記的指令：照登記的順序（找指令屬於哪一類時照這個順序找） */
const RULE_CMDS = ['allow', 'limit', 'deny', 'reject', 'insert', 'delete', 'prepend'];
const COMMANDS = [
  ['basic', ['enable', 'disable', 'help', '--help', '-h', 'version', '--version', 'reload', 'reset'], parseBasic],
  ['app', ['list', 'info', 'default', 'update'], parseApp],
  ['logging', ['on', 'off', 'low', 'medium', 'high', 'full'], parseLogging],
  ['default', ['allow', 'deny', 'reject'], parseDefault],
  ['status', ['status', 'verbose', 'numbered'], parseStatus],
  ['show', Object.keys(SHOW), parseShow],
  ['rule', RULE_CMDS, (a) => parseRule(a, 'rule')],
  ['route', RULE_CMDS, parseRoute],
];
/**
 * frontend.parse_command：argv[0] 是 ufw。規則的指令前面補一個 rule、--dry-run 與 --force／-f 只能在最前面，
 * 再找這個指令屬於哪一類。語法錯誤丟 PyValueError（印 ERROR: Invalid syntax 與用法）
 */
export function parseCommand(argv0) {
  const argv = argv0.slice();
  if (argv.length > 2) {
    const idx = lc(argv[1]) === '--dry-run' ? 2 : 1;
    const w = lc(argv[idx]);
    if (w !== 'default' && w !== 'route' && RULE_CMDS.includes(w)) argv.splice(idx, 0, 'rule');
  }
  if (argv.length < 2 || (argv.includes('--dry-run') && argv.length < 3)) throw new PyValueError('not enough args');
  const args = argv.slice(1);
  let dryrun = false, force = false;
  if (args.length && lc(args[0]) === '--dry-run') { dryrun = true; args.splice(0, 1); }
  if (args.length && (lc(args[0]) === '--force' || lc(args[0]) === '-f')) { force = true; args.splice(0, 1); }
  if (!args.length) throw new PyIndexError(); // args[0]：ufw --dry-run --force
  const tmp = lc(args[0]);
  let type = '', cmd;
  const T = (n) => COMMANDS.find((c) => c[0] === n);
  if (args.length > 1 && T(tmp) && T(tmp)[1].includes(lc(args[1]))) { type = tmp; cmd = lc(args[1]); }
  else {
    cmd = tmp;
    for (const [n, list] of COMMANDS) {
      if (!list.includes(cmd)) continue;
      if (n === 'route') continue; // 繼承 UFWCommandRule 的（route）要兩個以上的參數才算
      type = n;
      break;
    }
    if (!type) type = 'rule';
  }
  if (!T(type)[1].includes(cmd)) throw new PyValueError();
  const r = T(type)[2](args);
  r.dryrun = dryrun;
  r.force = force;
  return r;
}

/** UFWCommandRule.get_command：status 的規則換回指令（delete 的確認、show added） */
export function getCommand(r) {
  let res = r.action;
  const any = (a) => a === '0.0.0.0/0' || a === '::/0';
  if (any(r.dst) && any(r.src) && r.sport === 'any' && !r.sapp && !r.ifIn && !r.ifOut && r.dport !== 'any') {
    if (r.direction === 'out') res += ` ${r.direction}`;
    if (r.logtype) res += ` ${r.logtype}`;
    if (r.dapp) res += r.dapp.includes(' ') ? ` '${r.dapp}'` : ` ${r.dapp}`;
    else { res += ` ${r.dport}`; if (r.protocol !== 'any') res += `/${r.protocol}`; }
    if (r.comment) res += ` comment '${r.getComment()}'`;
    return res;
  }
  if (r.ifIn) res += ` in on ${r.ifIn}`;
  if (r.ifOut) res += ` out on ${r.ifOut}`;
  else if (r.direction === 'out') res += ` ${r.direction}`;
  if (r.logtype) res += ` ${r.logtype}`;
  for (const [loc0, port, app, dir] of [[r.src, r.sport, r.sapp, 'from'], [r.dst, r.dport, r.dapp, 'to']]) {
    const loc = any(loc0) ? 'any' : loc0;
    if (loc !== 'any' || port !== 'any' || app) {
      res += ` ${dir} ${loc}`;
      if (app) res += app.includes(' ') ? ` app '${app}'` : ` app ${app}`;
      else if (port !== 'any') res += ` port ${port}`;
    }
  }
  if (!res.includes(' to ') && !res.includes(' from ') && !r.ifIn && !r.ifOut) res += ' to any';
  if (r.protocol !== 'any' && !r.dapp && !r.sapp) res += ` proto ${r.protocol}`;
  if (r.comment) res += ` comment '${r.getComment()}'`;
  return res;
}
