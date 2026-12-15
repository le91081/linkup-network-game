// nft（nftables 1.0.9）的掃描器：照 src/scanner.l 做。
//
// flex 的規則是「最長的那個、一樣長的話先寫的那個」：位址（10.0.0.1、fe80::1、aa:bb:cc:dd:ee:ff）、時間（1h30m）是 string，
// 十進位的數字是 number（0 開頭的是八進位：08 不是八進位的數字，變成 string），0x 開頭是十六進位，"…" 是 quoted string，
// eth* 是 string with a trailing asterisk，# 到行尾是註解，行尾的 \ 接下一行，其他認不得的一個字是 junk。
// 關鍵字分「一直都認得的」與「只在某個範圍（start condition）裡才認得的」：dport 只在 tcp、udp、th … 後面才是關鍵字、
// tables、chains 只在 list 後面、state 只在 ct 後面 —— 其他地方它們是一般的 string（所以 nft list tables 可以、nft add rule … dport 22 是語法錯誤）。
// 範圍由解析器在要下一個字的時候告訴掃描器（真的 nft 是 bison 規則裡的 open_scope / close_scope 推、彈一個 start condition）。
//
// 一個字（token）：{ t（bison 的名字：錯誤訊息裡的 unexpected X 用它，例如 'string'、'number'、'newline'、'semicolon'、'accept'、"'{'"）, v（字串或數字的值）,
//   line（第幾行，從 1 數）, c1, c2（第幾個字到第幾個字，從 1 數：錯誤訊息底下的 ^^^ 畫在這裡）, ls（那一行在輸入裡從哪裡開始） }

/** 一直都認得的關鍵字（scanner.l 沒有 <SCANSTATE_…> 的那些）。「字=bison 的名字」是名字和字不一樣的 */
const INITIAL = 'eq=== ne=!= le=<= lt=< ge=>= gt=> lshift=<< rshift=>> xor=^ and=& or=\'|\' not=! vmap include define redefine undefine describe hook device devices table chain rule set element map flowtable handle ruleset socket tproxy accept drop continue jump goto return inet netdev add replace update create insert delete get list reset flush rename import export monitor destroy position index comment constant interval dynamic auto-merge timeout gc-interval elements expires policy size flow offload meter counter last log queue limit quota hour day reject snat dnat masquerade redirect random th bridge ether type typeof vlan 8021ad=string 8021q=string arp ip ecn time icmp icmpv6 igmp ip6 priority ah esp comp flags udp udplite vxlan vni geneve gre gretap tcp dccp sctp rt rt0 rt2 srh hbh frag dst mh meta mark iif iifname iiftype oif oifname oiftype skuid skgid nftrace rtclassid ibriport ibrname obriport obrname pkttype cpu iifgroup oifgroup cgroup ct numgen jhash symhash dup fwd fib osf synproxy notrack all exists missing exthdr ipsec secmark xt';
/** 只在某個範圍裡才認得的關鍵字 */
const SCOPED = {
  CMD_LIST: 'chains sets tables meters flowtables limits maps secmarks synproxys hooks counters quotas rules',
  CMD_RESET: 'counters quotas rules',
  CMD_MONITOR: 'chains sets tables rules trace xml json vm',
  STMT_NAT: 'to prefix fully-random persistent port addr',
  IP: 'to prefix saddr daddr id version hdrlength dscp length frag-off ttl protocol checksum lsrr rr ssrr ra ptr value option options addr',
  IP6: 'to prefix saddr daddr version dscp length flowlabel hoplimit nexthdr addr',
  POLICY: 'performance memory',
  COUNTER: 'name packets bytes',
  LIMIT: 'name packets bytes rate burst second minute week over',
  QUOTA: 'name bytes over until used',
  CT: 'packets bytes over saddr daddr id protocol dport avgpkt l3proto proto-src proto-dst zone original reply direction event expectation expiration helper helpers label state status count',
  LAST: 'never used',
  STMT_LOG: 'prefix snaplen queue-threshold level group',
  STMT_REJECT: 'with icmpx',
  ETH: 'saddr daddr',
  ICMP: 'id checksum gateway code param-problem max-delay mtu taddr daddr sequence=seq',
  TYPE: 'dscp protocol classid',
  EXPR_UDP: 'length checksum sport dport',
  META: 'length protocol',
  TCP: 'length checksum ackseq doff window urgptr echo eol maxseg=mss mss nop noop=nop sack sack0 sack1 sack2 sack3 sack-permitted sack-perm=sack-permitted timestamp fastopen mptcp md5sig left right count tsval tsecr subtype options option sequence=seq reserved sport dport',
  EXPR_TH: 'sport dport',
  EXPR_FRAG: 'id frag-off nexthdr reserved reserved2 more-fragments',
  EXPR_QUEUE: 'to num bypass fanout',
};
const table = (s) => Object.fromEntries(s.split(' ').map((w) => { const k = w.indexOf('=', 1); return k < 0 ? [w, w] : [w.slice(0, k), w.slice(k + 1)]; }));
const KW0 = table(INITIAL);
const KWS = Object.fromEntries(Object.entries(SCOPED).map(([k, v]) => [k, table(v)]));
/** 這個字在這個範圍裡是不是關鍵字：是的話回傳 bison 的名字 */
export function keyword(w, scope) {
  if (scope && KWS[scope] && Object.hasOwn(KWS[scope], w)) return KWS[scope][w];
  return Object.hasOwn(KW0, w) ? KW0[w] : null;
}

// ───────────── flex 的樣式（definitions 那一段）：每一個都是「從這裡開始最長能吃多少」 ─────────────
const HEX4 = '[0-9a-fA-F]{1,4}';
const IP4 = '(?:[0-9]{1,3}\\.){3}[0-9]{1,3}';
/** ip6addr：v680、v67 … v60 這幾組（scanner.l 的寫法：前面幾段 hex4:，接著 :hex4 …） */
function ip6Re() {
  const alt = [`(?:${HEX4}:){7}${HEX4}`];
  for (let n = 7; n >= 1; n--) {
    for (let k = 0; k < n; k++) {
      const left = k ? `(?:${HEX4}:){${k}}` : ':';
      const rest = n - k;
      alt.push(`${left}(?::${HEX4}){${rest}}`);
    }
    alt.push(`(?:${HEX4}:){${n}}:`);
    if (n === 2) { alt.push(`::[fF]{4}:${IP4}`); alt.push(`::${IP4}`); }
  }
  alt.push('::');
  return alt.join('|');
}
const IP6 = ip6Re();
const RE = {
  mac: new RegExp(`^(?:[0-9a-fA-F]{1,2}:){5}[0-9a-fA-F]{1,2}`),
  ip4: new RegExp(`^${IP4}`),
  ip6: new RegExp(`^(?:${IP6})`),
  ip6b: new RegExp(`^\\[(?:${IP6})\\]`),
  time: /^([0-9]+d)?([0-9]+h)?([0-9]+m)?([0-9]+s)?([0-9]+ms)?/,
  hex: /^0[xX][0-9a-fA-F]+/,
  dec: /^[0-9]+/,
  classid: /^[0-9a-fA-F]{1,4}:[0-9a-fA-F]{1,4}(?=[ \t\n:\-},])/,
  qstr: /^"[^"]*"/,
  astr: /^(?:[a-zA-Z_.][a-zA-Z0-9/\-_.]*\*|[a-zA-Z_.][a-zA-Z0-9/\-_.]*\\\*(?:[a-zA-Z_.][a-zA-Z0-9/\-_.]*)?|\\\*)/,
  str: /^[a-zA-Z_.][a-zA-Z0-9/\-_.]*/,
};
/** JS 的 regex 是「第一個對到的選項」，flex 是最長的：每一個選項都試，取最長的 */
function longest(re, s) {
  const src = re.source.slice(1).replace(/^\(\?:/, '').replace(/\)$/, '');
  let best = 0;
  for (const a of src.split('|')) { const m = new RegExp('^(?:' + a + ')').exec(s); if (m && m[0].length > best) best = m[0].length; }
  return best;
}
const OPS = [['<<', '<<'], ['>>', '>>'], ['==', '=='], ['!=', '!='], ['<=', '<='], ['>=', '>='], ['<', '<'], ['>', '>'], [',', 'comma'], ['.', '.'], [':', 'colon'], [';', 'semicolon'],
  ['{', "'{'"], ['}', "'}'"], ['[', "'['"], [']', "']'"], ['(', "'('"], [')', "')'"], ['^', '^'], ['&', '&'], ['|', "'|'"], ['!', '!'], ['/', '/'], ['-', '-'], ['*', '*'], ['@', '@'], ['$', "'$'"], ['=', "'='"], ['+', '+']];
/** strtoull 的範圍（2^64 - 1）：超過的是 errno ERANGE，flex 的動作把它改成 string */
const U64 = (1n << 64n) - 1n;

/**
 * 一份輸入（命令列接起來的那一行、-f 的檔案）。lex(scope) 從現在的位置拿下一個字（不前進），take() 前進。
 * 註解、空白不是字；換行是 newline；最後是 end of file。
 */
export class Lexer {
  constructor(text) {
    this.s = text;
    this.p = 0; this.line = 1; this.col = 1; this.ls = 0;
    this.cache = null;
    this.lines = text.split('\n');
  }
  /** 跳過空白、tab、行尾的 \、註解（整行都是註解的那一行連換行一起吃掉：comment_line） */
  skip() {
    const s = this.s;
    for (;;) {
      const c = s[this.p];
      if (c === ' ' || c === '\t') { this.p++; this.col++; continue; }
      if (c === '\\' && s[this.p + 1] === '\n') { this.p += 2; this.line++; this.col = 1; this.ls = this.p; continue; }
      if (c === '#') {
        // ^[ \t]*#.*\n：這一行前面只有空白 —— 連換行一起是註解（不會有 newline 這個字）
        const before = s.slice(this.ls, this.p);
        const e = s.indexOf('\n', this.p);
        if (/^[ \t]*$/.test(before) && e >= 0) { this.p = e + 1; this.line++; this.col = 1; this.ls = this.p; continue; }
        const end = e < 0 ? s.length : e;
        this.col += end - this.p; this.p = end;
        continue;
      }
      return;
    }
  }
  /** 下一個字（不前進）。scope：解析器現在開著的範圍（null 是只有一直都認得的關鍵字） */
  lex(scope = null) {
    if (this.cache && this.cache.at === this.p && this.cache.scope === scope) return this.cache.tok;
    const save = { p: this.p, line: this.line, col: this.col, ls: this.ls };
    this.skip();
    const tok = this.scan(scope);
    tok.after = { p: this.p + tok.len, line: tok.nl ? this.line + 1 : this.line, col: tok.nl ? 1 : this.col + tok.len, ls: tok.nl ? this.p + tok.len : this.ls };
    Object.assign(this, save);
    this.cache = { at: save.p, scope, tok };
    return tok;
  }
  /** 吃掉這個字（lex 拿到的那一個） */
  take(tok) {
    Object.assign(this, { p: tok.after.p, line: tok.after.line, col: tok.after.col, ls: tok.after.ls });
    this.cache = null;
    return tok;
  }
  scan(scope) {
    const s = this.s, rest = s.slice(this.p), line = this.line, col = this.col, ls = this.ls;
    const mk = (t, len, v, o = {}) => ({ t, v, len, line, c1: col, c2: col + Math.max(len, 1) - 1, ls, ...o });
    if (!rest.length) return mk('end of file', 0, null, { eof: true });
    if (rest[0] === '\n') return mk('newline', 1, '\n', { nl: true });
    // 最長的那個：位址、時間、數字、classid、字串、* 結尾的字串
    const cand = [];
    const add = (kind, n) => { if (n > 0) cand.push([kind, n]); };
    add('addr', Math.max((RE.mac.exec(rest) || [''])[0].length, (RE.ip4.exec(rest) || [''])[0].length, longest(RE.ip6, rest)));
    { const m = RE.ip6b.exec(rest); if (m) add('addr6b', m[0].length); }
    { const m = RE.time.exec(rest); if (m && m[0]) add('time', m[0].length); }
    { const m = RE.hex.exec(rest); if (m) add('hex', m[0].length); }
    { const m = RE.dec.exec(rest); if (m) add('dec', m[0].length); }
    { const m = RE.classid.exec(rest); if (m) add('classid', m[0].length); }
    { const m = RE.qstr.exec(rest); if (m) add('qstr', m[0].length); }
    { const m = RE.astr.exec(rest); if (m) add('astr', m[0].length); }
    { const m = RE.str.exec(rest); if (m) add('str', m[0].length); }
    { const m = /^8021(ad|q)/.exec(rest); if (m) add('str', m[0].length); } // 關鍵字的樣式（"8021ad"）比 decstring 長
    // 關鍵字（固定的字）：和 string 一樣長的時候關鍵字先（scanner.l 裡關鍵字寫在前面）
    let best = null;
    for (const c of cand) if (!best || c[1] > best[1]) best = c;
    if (best) {
      const [kind, n] = best, text = rest.slice(0, n);
      switch (kind) {
        case 'addr': case 'time': case 'classid': return mk('string', n, text);
        case 'addr6b': return mk('string', n, text.slice(1, -1));
        case 'hex': { const v = BigInt(text); return v > U64 ? mk('string', n, text) : mk('number', n, v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v); }
        case 'dec': {
          // 0 開頭是八進位（strtoull 的 base 8）：有 8、9 就不是數字（*end 不是 NUL）→ string
          if (text[0] === '0' && /[89]/.test(text)) return mk('string', n, text);
          const v = text[0] === '0' ? BigInt('0o' + (text.slice(1) || '0')) : BigInt(text);
          return v > U64 ? mk('string', n, text) : mk('number', n, v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v);
        }
        case 'qstr': return mk('quoted string', n, text.slice(1, -1));
        case 'astr': return mk('string with a trailing asterisk', n, text);
        default: { const kw = keyword(text, scope); return kw ? mk(kw, n, text, { kw: true }) : mk('string', n, text); }
      }
    }
    for (const [op, name] of OPS) if (rest.startsWith(op)) return mk(name, op.length, op, { op: true });
    // 多位元組的字元（UTF-8）：flex 一次看一個位元組，每一個都是 junk；位置照位元組算
    return mk('junk', 1, rest[0]);
  }
  /** 第 n 行的內容（錯誤訊息印的那一行） */
  lineText(n) { return this.lines[n - 1] ?? ''; }
}
