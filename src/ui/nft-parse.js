// nft（nftables 1.0.9）的解析器：照 src/parser_bison.y 的文法，手寫成遞迴下降（不是拿 bison 的表來跑）。
//
// 做的範圍：table、chain、rule 的 add / create / insert / replace / delete / destroy / flush / rename / list / reset，
// flush ruleset，list ruleset / tables / chains / sets / maps / counters …，-f 檔案裡的 table { chain { … } } 區塊、include、define / $變數、# 註解。
// 規則裡的 statement：比對（ip / ip6 / tcp / udp / th / icmp / icmpv6 / ether 的欄位、meta、ct state / direction）、counter、log、limit、
// accept / drop / continue / return / jump / goto / queue、reject、snat / dnat / masquerade / redirect、notrack、comment。
// 文法上合法、這個模擬沒有做的（set、map、quota、meta set …）解析成 { k: 'unsup' }，執行的時候說明沒有做。
//
// 語法錯誤的訊息照 bison（%define parse.error verbose）：syntax error, unexpected X[, expecting A or B …]（可能的字超過 4 個就不列）。
// expecting 的清單是照 bison 的表算出來的那一份（bison 遇到錯的字之前會先做預設的歸約，所以清單常常比想像的短：add table 後面是 string or last）。
// 一行錯了之後丟掉後面的字直到換行或分號（line: error stmt_separator），接著解析下一行；錯了 10 次就停（parser_max_errors）。
//
// 結果：{ cmds: [指令…], errs: [{ loc, locs（其他的位置：~~~）, msg }] }；位置是 { line, c1, c2 }（從 1 數的行、第幾個字到第幾個字）。
import { Lexer } from './nft-lex.js';

class Syn { constructor(tok, exp) { this.tok = tok; this.exp = exp; } }
class Sem { constructor(loc, msg) { this.loc = loc; this.msg = msg; } }
const span = (a, b) => ({ line: a.line, c1: a.c1, c2: b.c2 });
const locOf = (t) => ({ line: t.line, c1: t.c1, c2: t.c2 });

/** 家族的關鍵字 → 家族（family_spec_explicit） */
const FAM = { ip: 'ip', ip6: 'ip6', inet: 'inet', arp: 'arp', bridge: 'bridge', netdev: 'netdev' };
/** 這幾個關鍵字推一個範圍（scanner_push_start_cond） */
const PUSH = { list: 'CMD_LIST', reset: 'CMD_RESET', monitor: 'CMD_MONITOR', destroy: 'CMD_DESTROY', import: 'CMD_IMPORT', export: 'CMD_EXPORT', ip: 'IP', ip6: 'IP6',
  tcp: 'TCP', udp: 'EXPR_UDP', th: 'EXPR_TH', icmp: 'ICMP', icmpv6: 'ICMP', ether: 'ETH', meta: 'META', ct: 'CT', counter: 'COUNTER', log: 'STMT_LOG', limit: 'LIMIT',
  quota: 'QUOTA', reject: 'STMT_REJECT', snat: 'STMT_NAT', dnat: 'STMT_NAT', masquerade: 'STMT_NAT', redirect: 'STMT_NAT', type: 'TYPE', policy: 'POLICY', last: 'LAST',
  arp: 'ARP', vlan: 'VLAN', igmp: 'IGMP', gre: 'GRE', gretap: 'GRE', sctp: 'SCTP', dccp: 'EXPR_DCCP', udplite: 'EXPR_UDPLITE', ah: 'EXPR_AH', esp: 'EXPR_ESP', comp: 'EXPR_COMP',
  rt: 'EXPR_RT', rt0: 'EXPR_RT', rt2: 'EXPR_RT', srh: 'EXPR_RT', hbh: 'EXPR_HBH', frag: 'EXPR_FRAG', dst: 'EXPR_DST', mh: 'EXPR_MH', socket: 'EXPR_SOCKET', tproxy: 'STMT_TPROXY',
  queue: 'EXPR_QUEUE', numgen: 'EXPR_NUMGEN', jhash: 'EXPR_HASH', symhash: 'EXPR_HASH', dup: 'STMT_DUP', fwd: 'STMT_FWD', fib: 'EXPR_FIB', osf: 'EXPR_OSF', synproxy: 'STMT_SYNPROXY',
  ipsec: 'EXPR_IPSEC', secmark: 'SECMARK', xt: 'XT', '@': 'AT' };
/** 規則可以從這些字開始（stmt 的第一個字）：其他的字代表 statement 結束了 */
const PAYLOAD_KW = new Set(['ip', 'ip6', 'tcp', 'udp', 'udplite', 'th', 'icmp', 'icmpv6', 'igmp', 'ether', 'vlan', 'arp', 'ah', 'esp', 'comp', 'dccp', 'sctp', 'gre', 'gretap', 'vxlan', 'geneve',
  'hbh', 'rt', 'rt0', 'rt2', 'srh', 'frag', 'dst', 'mh', 'exthdr']);
const META_UNQ = new Set(['mark', 'iif', 'iifname', 'iiftype', 'oif', 'oifname', 'oiftype', 'skuid', 'skgid', 'nftrace', 'rtclassid', 'ibriport', 'obriport', 'ibrname', 'obrname', 'pkttype', 'cpu',
  'iifgroup', 'oifgroup', 'cgroup', 'ipsec', 'time', 'day', 'hour']);
const META_QUAL = new Set(['length', 'protocol', 'priority', 'random', 'secmark']);
/** META STRING 的名字（meta_templates 的 token，照順序：錯誤訊息 known keys are … 用） */
export const META_KEYS = ['length', 'protocol', 'nfproto', 'l4proto', 'priority', 'mark', 'iif', 'iifname', 'iiftype', 'oif', 'oifname', 'oiftype', 'skuid', 'skgid', 'nftrace', 'rtclassid',
  'ibrname', 'obrname', 'pkttype', 'cpu', 'iifgroup', 'oifgroup', 'cgroup', 'random', 'ipsec', 'iifkind', 'oifkind', 'ibrpvid', 'ibrvproto', 'time', 'day', 'hour', 'secmark', 'sdif', 'sdifname', 'broute'];
const OTHER_STMT = new Set(['quota', 'last', 'tproxy', 'queue', 'dup', 'fwd', 'synproxy', 'xt', 'meter', 'flow', 'socket', 'numgen', 'jhash', 'symhash', 'fib', 'osf', 'rt', 'ipsec',
  'secmark', 'add', 'update', 'delete', 'reset', 'set']);
const RHS_KW = { tcp: 6, udp: 17, udplite: 136, esp: 50, ah: 51, icmp: 1, igmp: 2, icmpv6: 58, gre: 47, comp: 108, dccp: 33, sctp: 132 };
const KW_VAL = new Set(['ether', 'ip', 'ip6', 'vlan', 'arp', 'dnat', 'snat', 'ecn', 'reset', 'destroy', 'original', 'reply', 'label', 'last']);
const RELOP = { '==': '==', '!=': '!=', '<': '<', '>': '>', '>=': '>=', '<=': '<=', '!': '!' };
/** ip、tcp … 的欄位（這個模擬認得的，其他的是 unsup） */
const FIELDS = {
  ip: { saddr: 1, daddr: 1, protocol: 1, ttl: 1, length: 1, version: 0, hdrlength: 0, dscp: 0, ecn: 0, id: 0, 'frag-off': 0, checksum: 0 },
  ip6: { saddr: 1, daddr: 1, nexthdr: 1, hoplimit: 1, length: 0, version: 0, dscp: 0, ecn: 0, flowlabel: 0 },
  tcp: { sport: 1, dport: 1, flags: 1, seq: 0, ackseq: 0, doff: 0, reserved: 0, window: 0, checksum: 0, urgptr: 0 },
  udp: { sport: 1, dport: 1, length: 0, checksum: 0 },
  th: { sport: 1, dport: 1 },
  icmp: { type: 1, code: 1, checksum: 0, id: 0, seq: 0, gateway: 0, mtu: 0 },
  icmpv6: { type: 1, code: 1, checksum: 0, 'param-problem': 0, mtu: 0, id: 0, seq: 0, 'max-delay': 0, taddr: 0, daddr: 0 },
  ether: { saddr: 1, daddr: 1, type: 1 },
};
const SCOPE_OF = { ip: 'IP', ip6: 'IP6', tcp: 'TCP', udp: 'EXPR_UDP', th: 'EXPR_TH', icmp: 'ICMP', icmpv6: 'ICMP', ether: 'ETH' };

export class Parser {
  /** text：整份輸入；file：檔名（命令列是 null）；vars：-D 給的變數 */
  constructor(text, opts = {}) {
    this.L = new Lexer(text);
    this.text = text;
    this.sc = [];
    this.la = null;
    this.last = null;
    this.errs = [];
    this.cmds = [];
    this.vars = opts.scope || [new Map(Object.entries(opts.vars || {}))];
    this.include = opts.include || null;
    this.nerrs = 0;
  }
  get scope() { return this.sc[this.sc.length - 1] || null; }
  push(s) { this.sc.push(s); }
  pop() { this.sc.pop(); }
  /** 下一個字（bison 的 lookahead：拿了就固定，之後範圍怎麼變都不會重新掃） */
  peek() { if (!this.la) { const t = this.L.lex(this.scope); this.L.take(t); this.la = t; } return this.la; }
  take() { const t = this.peek(); this.la = null; this.last = t; if (t.kw && PUSH[t.t] && !t.noPush) this.push(PUSH[t.t]); if (t.t === '@') this.push('AT'); return t; }
  /** 拿一個關鍵字，但不推它的範圍（家族的 ip、規則值裡的 tcp：close_scope 馬上就做了） */
  takeKw() { const t = this.peek(); this.la = null; this.last = t; return t; }
  is(...n) { return n.includes(this.peek().t); }
  fail(exp = []) { throw new Syn(this.peek(), exp); }
  want(name, exp) { if (!this.is(name)) this.fail(exp || [name]); return this.take(); }
  sem(loc, msg) { throw new Sem(loc, msg); }

  // ───────────── input、line ─────────────
  parse() {
    for (;;) {
      const t = this.peek();
      if (t.eof) break;
      const start = this.sc.length;
      try {
        if (this.line()) break;
      } catch (e) {
        if (!(e instanceof Syn) && !(e instanceof Sem)) throw e;
        if (e instanceof Syn) this.errs.push({ loc: locOf(e.tok), msg: `syntax error, unexpected ${e.tok.t}${e.exp.length && e.exp.length <= 4 ? ', expecting ' + e.exp.join(' or ') : ''}` });
        else this.errs.push({ loc: e.loc, msg: e.msg });
        this.sc.length = Math.min(this.sc.length, start);
        this.sc.length = 0;
        // error stmt_separator：丟掉字直到換行或分號（那個也吃掉）
        for (;;) { const x = this.peek(); if (x.eof) break; this.take(); if (x.t === 'newline' || x.t === 'semicolon') break; }
        if (++this.nerrs >= 10) break;
      }
    }
    return { cmds: this.cmds, errs: this.errs };
  }
  /** 一行（line）：回傳 true 是到了檔案結尾（base_cmd TOKEN_EOF） */
  line() {
    const t = this.peek();
    if (t.t === 'newline' || t.t === 'semicolon') { this.take(); return false; }
    if (this.common()) return false;
    const first = t;
    const cmd = this.baseCmd();
    const sep = this.peek();
    if (sep.eof) { cmd.loc = span(first, this.last); this.cmds.push(cmd); return true; }
    if (sep.t !== 'newline' && sep.t !== 'semicolon') this.fail(cmd.endExp || ['end of file', 'newline', 'semicolon']);
    this.take();
    cmd.loc = span(first, sep);
    this.cmds.push(cmd);
    return false;
  }
  /** include、define、redefine、undefine（common_block） */
  common() {
    const t = this.peek();
    if (t.t === 'include') {
      this.take();
      const f = this.want('quoted string');
      const s = this.peek();
      this.sep();
      // 位置是 include "檔名" 加上後面的換行（common_block 的 @$）；錯了是 YYERROR：下一行也被丟掉（error stmt_separator）
      if (this.include) this.include(f.v, span(t, s), this);
      return true;
    }
    if (t.t === 'define' || t.t === 'redefine') {
      this.take();
      const id = this.identifier();
      this.want("'='");
      const v = this.initializer();
      this.sep();
      const scope = this.vars[this.vars.length - 1];
      if (t.t === 'define' && scope.has(id.v)) this.sem(locOf(id), `redefinition of symbol '${id.v}'`);
      scope.set(id.v, v);
      return true;
    }
    if (t.t === 'undefine') {
      this.take();
      const id = this.identifier();
      this.sep();
      const scope = this.vars[this.vars.length - 1];
      if (!scope.delete(id.v)) this.sem(locOf(id), `undefined symbol '${id.v}'`);
      return true;
    }
    return false;
  }
  /** define 的值（initializer_expr）：rhs_expr、a,b,c、{ }（空的集合）、-NUM */
  initializer() {
    const t = this.peek();
    if (t.t === "'{'") {
      const save = { p: this.L.p, line: this.L.line, col: this.L.col, ls: this.L.ls };
      this.L.take(t);
      const nx = this.L.lex(this.scope);
      Object.assign(this.L, save);
      this.L.cache = null;
      if (nx.t === "'}'") { this.take(); const t1 = this.take(); return { k: 'set', e: [], loc: span(t, t1) }; }
    }
    if (t.t === '-') { this.take(); const n = this.want('number'); return { k: 'num', v: -Number(n.v), s: String(-Number(n.v)), loc: span(t, n) }; }
    return this.rhsFull();
  }
  sep() { if (!this.is('newline', 'semicolon')) this.fail(['newline', 'semicolon']); this.take(); }
  identifier(exp = ['string', 'last']) {
    const t = this.peek();
    if (t.t === 'string') return this.take();
    if (t.t === 'last') { this.takeKw(); return { ...t, v: 'last' }; }
    this.fail(exp);
  }

  // ───────────── base_cmd ─────────────
  baseCmd() {
    const t = this.peek();
    const op = t.t;
    switch (op) {
      case 'add': case 'create': this.take(); return this.addCmd(op);
      case 'insert': this.take(); if (!this.is('rule')) this.fail(['rule']); this.take(); return { op, obj: 'rule', ...this.rulePosition(), rule: this.rule() };
      case 'replace': this.take(); if (!this.is('rule')) this.fail(['rule']); this.take(); return { op, obj: 'rule', ...this.ruleid(), rule: this.rule() };
      case 'delete': case 'destroy': this.take(); { const c = this.deleteCmd(op); if (op === 'destroy') this.pop(); return c; }
      case 'list': this.take(); { const c = this.listCmd(); this.pop(); return c; }
      case 'reset': this.take(); { const c = this.resetCmd(); this.pop(); return c; }
      case 'flush': this.take(); return this.flushCmd();
      case 'rename': this.take(); { if (!this.is('chain')) this.fail(['chain']); this.take(); const s = this.chainSpec(); const n = this.identifier(); return { op, obj: 'chain', ...s, newName: n.v, nameLoc: locOf(n) }; }
      case 'get': case 'import': case 'export': case 'monitor': case 'describe':
        this.take();
        return this.unsupCmd(op, t);
      default: return this.addCmd(null);
    }
  }
  /** 這個模擬沒有做的指令：吃到這一行結束（{ … } 裡的換行不算） */
  unsupCmd(op, t) {
    let depth = 0;
    for (;;) {
      const x = this.peek();
      if (x.eof) { if (depth > 0) this.fail([]); break; }
      if (!depth && (x.t === 'newline' || x.t === 'semicolon')) break;
      this.take();
      if (x.t === "'{'") depth++; else if (x.t === "'}'") depth--;
    }
    this.sc.length = 0;
    return { op, obj: 'unsup', what: op, loc0: locOf(t) };
  }
  /** set、map、counter、quota … 這些物件（沒有做）：先照文法讀 set_spec / obj_spec（table_spec identifier），其他的跳過 */
  objCmd(op, t) {
    this.take();
    if (t.t !== 'ct') this.chainSpec();
    return this.unsupCmd(`${op} ${t.t}`, t);
  }
  addCmd(op) {
    const t = this.peek();
    const o = op || 'add';
    if (t.t === 'table') {
      this.take();
      const s = this.tableSpec();
      if (this.is("'{'")) { const b = this.tableBlock(); return { op: o, obj: 'table', ...s, block: b }; }
      return { op: o, obj: 'table', ...s };
    }
    if (t.t === 'chain') {
      this.take();
      const s = this.chainSpec();
      if (this.is("'{'")) { const b = this.chainBlock(true); return { op: o, obj: 'chain', ...s, block: b }; }
      return { op: o, obj: 'chain', ...s };
    }
    if (t.t === 'rule' && o === 'add') { this.take(); return { op: o, obj: 'rule', ...this.rulePosition(), rule: this.rule() }; }
    if (['set', 'map', 'element', 'flowtable', 'counter', 'quota', 'ct', 'limit', 'secmark', 'synproxy'].includes(t.t)) return this.objCmd(o, t);
    if (o === 'create') this.fail([]);
    // 一行的開頭：可以接的字很多（每一個指令），bison 不列 expecting
    if (!op && !FAM[t.t] && t.t !== 'string' && t.t !== 'last') this.fail([]);
    // add 可以省略、rule 也可以省略（base_cmd: add_cmd、add_cmd: rule_position rule）
    return { op: 'add', obj: 'rule', ...this.rulePosition(), rule: this.rule() };
  }
  deleteCmd(op) {
    const t = this.peek();
    if (t.t === 'table') { this.take(); return { op, obj: 'table', ...this.tableOrId() }; }
    if (t.t === 'chain') { this.take(); return { op, obj: 'chain', ...this.chainOrId() }; }
    if (t.t === 'rule') { this.take(); return { op, obj: 'rule', ...this.ruleid() }; }
    if (['set', 'map', 'element', 'flowtable', 'counter', 'quota', 'ct', 'limit', 'secmark', 'synproxy'].includes(t.t)) return this.objCmd(op, t);
    this.fail([]);
  }
  listCmd() {
    const t = this.peek();
    switch (t.t) {
      case 'table': this.take(); return { op: 'list', obj: 'table', ...this.tableSpec() };
      case 'chain': this.take(); return { op: 'list', obj: 'chain', ...this.chainSpec() };
      case 'ruleset': case 'tables': case 'chains': case 'sets': case 'maps': case 'counters': case 'quotas': case 'limits': case 'secmarks': case 'synproxys': case 'flowtables': case 'meters': {
        this.take();
        if (['sets', 'counters', 'quotas', 'limits', 'secmarks', 'synproxys'].includes(t.t) && this.is('table')) { this.take(); return { op: 'list', obj: t.t, ...this.tableSpec(), one: true }; }
        return { op: 'list', obj: t.t, ...this.rulesetSpec() };
      }
      case 'set': case 'map': case 'meter': case 'flowtable': case 'counter': case 'quota': case 'limit': case 'secmark': case 'synproxy': {
        this.take();
        const s = this.chainSpec(); // set_spec / obj_spec：table_spec identifier
        if (PUSH[t.t] && t.t !== 'set' && t.t !== 'map' && t.t !== 'meter' && t.t !== 'flowtable') this.pop();
        return { op: 'list', obj: t.t, ...s, objName: s.chain, objLoc: s.cLoc };
      }
      case 'hooks': this.take(); return this.unsupCmd('list hooks', t);
      default: this.fail([]);
    }
  }
  resetCmd() {
    const t = this.peek();
    if (t.t === 'rules') {
      this.take();
      if (this.is('table')) { this.take(); return { op: 'reset', obj: 'rules', ...this.tableSpec(), one: 'table' }; }
      if (this.is('chain')) { this.take(); return { op: 'reset', obj: 'rules', ...this.chainSpec(), one: 'chain' }; }
      // ruleset_spec | table_spec | chain_spec
      if (this.is('newline', 'semicolon', 'end of file')) return { op: 'reset', obj: 'rules', fam: null };
      const s = this.familyOpt();
      if (this.is('newline', 'semicolon', 'end of file') && s.fam) return { op: 'reset', obj: 'rules', fam: s.fam, famLoc: s.famLoc };
      const tn = this.identifier();
      if (this.is('newline', 'semicolon', 'end of file')) return { op: 'reset', obj: 'rules', fam: s.fam || 'ip', table: tn.v, tLoc: locOf(tn), one: 'table' };
      const cn = this.identifier();
      return { op: 'reset', obj: 'rules', fam: s.fam || 'ip', table: tn.v, tLoc: locOf(tn), chain: cn.v, cLoc: locOf(cn), one: 'chain' };
    }
    if (t.t === 'rule') { this.take(); return { op: 'reset', obj: 'rule', ...this.ruleid() }; }
    if (t.t === 'counters' || t.t === 'quotas') {
      this.take();
      if (this.is('table')) { this.take(); return { op: 'reset', obj: t.t, ...this.tableSpec() }; }
      return { op: 'reset', obj: t.t, ...this.rulesetSpec() };
    }
    if (['counter', 'quota', 'element', 'set', 'map'].includes(t.t)) { this.take(); return this.unsupCmd('reset ' + t.t, t); }
    this.fail([]);
  }
  flushCmd() {
    const t = this.peek();
    if (t.t === 'table') { this.take(); return { op: 'flush', obj: 'table', ...this.tableSpec() }; }
    if (t.t === 'chain') { this.take(); return { op: 'flush', obj: 'chain', ...this.chainSpec() }; }
    if (t.t === 'ruleset') { this.take(); return { op: 'flush', obj: 'ruleset', ...this.rulesetSpec() }; }
    if (['set', 'map', 'flow', 'meter'].includes(t.t)) { this.take(); return this.unsupCmd('flush ' + t.t, t); }
    this.fail([]);
  }

  // ───────────── table_spec、chain_spec … ─────────────
  familyOpt() {
    const t = this.peek();
    if (FAM[t.t]) { this.takeKw(); return { fam: FAM[t.t], famLoc: locOf(t) }; }
    return { fam: null };
  }
  tableSpec() {
    const f = this.familyOpt();
    const n = this.identifier();
    return { fam: f.fam || 'ip', famLoc: f.famLoc, table: n.v, tLoc: locOf(n) };
  }
  chainSpec() {
    const s = this.tableSpec();
    const n = this.identifier();
    return { ...s, chain: n.v, cLoc: locOf(n) };
  }
  rulesetSpec() { const f = this.familyOpt(); return { fam: f.fam, famLoc: f.famLoc }; }
  tableOrId() {
    const f = this.familyOpt();
    if (this.is('handle')) { this.take(); const n = this.want('number'); return { fam: f.fam || 'ip', handle: Number(n.v), hLoc: locOf(n) }; }
    const n = this.identifier(['handle', 'string', 'last']);
    return { fam: f.fam || 'ip', famLoc: f.famLoc, table: n.v, tLoc: locOf(n) };
  }
  chainOrId() {
    const s = this.tableSpec();
    if (this.is('handle')) { this.take(); const n = this.want('number'); return { ...s, handle: Number(n.v), hLoc: locOf(n) }; }
    const n = this.identifier(['handle', 'string', 'last']);
    return { ...s, chain: n.v, cLoc: locOf(n) };
  }
  ruleid() {
    const s = this.chainSpec();
    if (!this.is('handle')) this.fail(['handle']);
    this.take();
    const n = this.want('number');
    return { ...s, handle: Number(n.v), hLoc: locOf(n) };
  }
  rulePosition() {
    const s = this.chainSpec();
    const t = this.peek();
    if (t.t === 'position' || t.t === 'handle' || t.t === 'index') {
      this.take();
      const n = this.want('number');
      // handle N 的位置只是那個數字；position N、index N 是兩個字
      return { ...s, pos: { k: t.t, n: Number(n.v), loc: t.t === 'handle' ? locOf(n) : span(t, n) } };
    }
    return s;
  }

  // ───────────── table { … }、chain { … } ─────────────
  tableBlock() {
    this.take(); // '{'
    const b = { flags: [], comment: null, chains: [], other: [] };
    for (;;) {
      const t = this.peek();
      if (t.t === "'}'") { this.take(); return b; }
      if (t.t === 'newline' || t.t === 'semicolon') { this.take(); continue; }
      if (this.common()) continue;
      if (t.t === 'flags') {
        this.take();
        const f = this.want('string');
        if (f.v !== 'dormant' && f.v !== 'owner') this.sem(locOf(f), `unknown table option ${f.v}`);
        b.flags.push(f.v);
        this.sep();
        continue;
      }
      if (t.t === 'comment') {
        const c = this.comment();
        if (b.comment != null) this.sem(c.loc, 'You can only specify this once. This statement is duplicated.');
        b.comment = c.v;
        this.sep();
        continue;
      }
      if (t.t === 'chain') {
        this.take();
        const n = this.identifier();
        if (!this.is("'{'")) this.fail(["'{'"]);
        const cb = this.chainBlock(false);
        b.chains.push({ name: n.v, nLoc: locOf(n), block: cb });
        this.sep();
        continue;
      }
      if (['set', 'map', 'flowtable', 'counter', 'quota', 'ct', 'limit', 'secmark', 'synproxy'].includes(t.t)) {
        // 這個模擬沒有做：吃到對應的 } 為止
        this.take();
        b.other.push({ what: t.t, loc: locOf(t) });
        let depth = 0;
        for (;;) { const x = this.peek(); if (x.eof) this.fail([]); this.take(); if (x.t === "'{'") depth++; else if (x.t === "'}'") { if (--depth <= 0) break; } else if (!depth && (x.t === 'newline' || x.t === 'semicolon')) break; }
        this.sc.length = 0;
        continue;
      }
      this.fail([]);
    }
  }
  /** chain { … }：top 是 add chain 的那一種（chain_block）。回傳 { hook, policy, comment, rules: [規則…], loc } */
  chainBlock() {
    const lb = this.take(); // '{'
    const b = { hook: null, policy: null, comment: null, rules: [], devices: null };
    for (;;) {
      const t = this.peek();
      // chain_block 的位置（Chain of type … is not supported 指的地方）：空的規則拿前一個字（{）的結尾，到最後一個字
      if (t.t === "'}'") { b.loc = { line: lb.line, c1: lb.c2, c2: this.last === lb ? lb.c2 : this.last.c2 }; this.take(); return b; }
      if (t.t === 'newline' || t.t === 'semicolon') { this.take(); continue; }
      if (this.common()) continue;
      if (t.t === 'type') { b.hook = this.hookSpec(); this.sep(); continue; }
      if (t.t === 'policy') {
        const p0 = this.take();
        const v = this.peek();
        let pol;
        if (v.t === 'accept' || v.t === 'drop') { this.take(); pol = v.t; } else if (v.t === "'$'") { pol = this.variable(); } else this.fail(['accept', 'drop', "'$'"]);
        this.pop();
        const loc = span(p0, this.last);
        if (b.policy) this.sem(loc, 'you cannot set chain policy twice');
        b.policy = { v: pol, loc };
        this.sep();
        continue;
      }
      if (t.t === 'comment') { const c = this.comment(); if (b.comment != null) this.sem(c.loc, 'You can only specify this once. This statement is duplicated.'); b.comment = c.v; this.sep(); continue; }
      if (t.t === 'flags') { this.take(); const f = this.want('offload'); b.offload = locOf(f); this.sep(); continue; }
      if (t.t === 'devices') { this.take(); b.devices = locOf(t); while (!this.is('newline', 'semicolon', "'}'", 'end of file')) this.take(); this.sep(); continue; }
      b.rules.push(this.rule());
      this.sep();
    }
  }
  /** type X hook Y [device D] priority P（hook_spec） */
  hookSpec() {
    const t0 = this.take(); // type（推 TYPE，馬上彈掉：close_scope_type）
    this.pop();
    const ty = this.want('string');
    if (!['filter', 'nat', 'route'].includes(ty.v)) this.sem(locOf(ty), 'unknown chain type');
    this.want('hook');
    const hk = this.want('string');
    if (!['prerouting', 'input', 'forward', 'postrouting', 'output', 'ingress', 'egress'].includes(hk.v)) this.sem(locOf(hk), 'unknown chain hook');
    let dev = null;
    if (this.is('device')) {
      const d0 = this.take();
      const d = this.peek();
      if (d.t === "'$'") this.variable(); else if (['string', 'quoted string', 'string with a trailing asterisk'].includes(d.t)) this.take(); else this.fail(['string', 'quoted string', 'string with a trailing asterisk', "'$'"]);
      dev = { v: d.v, loc: span(d0, this.last) };
    } else if (this.is('devices')) { const d0 = this.take(); while (!this.is('priority', 'newline', 'semicolon', "'}'", 'end of file')) this.take(); dev = { v: '*', loc: span(d0, this.last) }; }
    const p0 = this.want('priority');
    const prio = this.prioSpec();
    prio.loc = span(p0, this.last);
    return { type: ty.v, typeLoc: locOf(ty), hook: hk.v, hookLoc: locOf(hk), dev, prio, loc: span(t0, this.last) };
  }
  /** priority 後面：數字、-數字、$變數、名字、名字 + 數字、名字 - 數字（extended_prio_spec） */
  prioSpec() {
    const t = this.peek();
    if (t.t === 'number') { this.take(); return { n: Number(t.v) }; }
    if (t.t === '-') { this.take(); const n = this.want('number'); return { n: -Number(n.v) }; }
    if (t.t === "'$'") { const v = this.variable(); return { v }; }
    if (t.t === 'string') {
      this.take();
      if (this.is('+') || this.is('-')) { const s = this.take(); const n = this.want('number'); return { name: t.v, off: s.t === '+' ? Number(n.v) : -Number(n.v), text: `${t.v} ${s.t} ${n.v}` }; }
      return { name: t.v, off: 0, text: t.v };
    }
    this.fail([]);
  }
  comment() {
    const c = this.take();
    const s = this.peek();
    if (!['string', 'quoted string', 'string with a trailing asterisk'].includes(s.t)) this.fail(['string', 'quoted string', 'string with a trailing asterisk']);
    this.take();
    if (String(s.v).length > 128) this.sem(locOf(s), 'comment too long, 128 characters maximum allowed');
    return { v: String(s.v), loc: span(c, s) };
  }
  variable() {
    const d = this.take(); // '$'
    const id = this.identifier();
    // 值的位置是 define 那裡（expr_evaluate_variable 用的是定義的那個運算式：錯誤訊息指到 define 的那一行）
    for (let i = this.vars.length - 1; i >= 0; i--) if (this.vars[i].has(id.v)) return { ...this.vars[i].get(id.v), varLoc: span(d, id) };
    const all = this.vars.flatMap((m) => [...m.keys()]);
    const near = fuzzy(id.v, all);
    this.sem(locOf(id), near ? `unknown identifier '${id.v}'; did you mean identifier ‘${near}’?` : `unknown identifier '${id.v}'`);
  }

  // ───────────── rule、statement ─────────────
  rule() {
    const first = this.peek();
    const stmts = [];
    while (this.stmtStart()) stmts.push(this.stmt());
    if (!stmts.length) this.fail([]);
    let comment = null;
    const r0 = span(first, this.last);
    if (this.is('comment')) comment = this.comment().v;
    return { stmts, comment, loc: r0 };
  }
  stmtStart() {
    const t = this.peek().t;
    if (['newline', 'semicolon', "'}'", 'end of file', 'comment'].includes(t)) return false;
    return true;
  }
  stmt() {
    const t = this.peek();
    switch (t.t) {
      case 'accept': case 'drop': case 'continue': case 'return': this.take(); return { k: 'verdict', v: t.t, loc: locOf(t) };
      case 'jump': case 'goto': {
        this.take();
        const c = this.peek();
        if (c.t === "'{'") { this.take(); return this.skipUnsup('anonymous chain', t, 1); }
        if (c.t === "'$'") { const v = this.variable(); return { k: 'verdict', v: t.t, chain: { s: v.s ?? String(v.v), loc: v.loc }, loc: span(t, this.last) }; }
        if (c.t !== 'string' && c.t !== 'last') this.fail(["'{'"]);
        const n = this.identifier();
        return { k: 'verdict', v: t.t, chain: { s: n.v, loc: locOf(n) }, loc: span(t, n) };
      }
      case 'counter': return this.counterStmt();
      case 'log': return this.logStmt();
      case 'limit': return this.limitStmt();
      case 'reject': return this.rejectStmt();
      case 'snat': case 'dnat': return this.natStmt();
      case 'masquerade': case 'redirect': return this.masqStmt();
      case 'notrack': this.take(); return { k: 'notrack', loc: locOf(t) };
      case 'queue': return this.skipStmt('queue', t);
      case 'ct': {
        // ct state …（比對）或 ct mark set …（ct_stmt：沒有做）
        return this.matchStmt();
      }
      case 'meta': case 'mark': return this.matchStmt();
      default:
        if (OTHER_STMT.has(t.t)) return this.skipStmt(t.t, t);
        return this.matchStmt();
    }
  }
  /** 這個模擬沒有做的 statement：吃到這條規則結束（換行、分號、}） */
  skipStmt(what, t) {
    this.take();
    return this.skipUnsup(what, t, 0);
  }
  skipUnsup(what, t, depth) {
    for (;;) {
      const x = this.peek();
      if (x.eof) { if (depth > 0) this.fail([]); break; }
      if (!depth && ['newline', 'semicolon', "'}'"].includes(x.t)) break;
      this.take();
      if (x.t === "'{'") depth++; else if (x.t === "'}'") depth--;
    }
    this.sc.length = 0;
    return { k: 'unsup', what, loc: span(t, this.last) };
  }
  counterStmt() {
    const t0 = this.take();
    const s = { k: 'counter', p: 0, b: 0 };
    if (this.is('name')) { this.take(); return this.skipUnsup('counter name', t0, 0); }
    for (;;) {
      const a = this.peek();
      if (a.t === 'packets') { this.take(); s.p = this.want('number').v; continue; }
      if (a.t === 'bytes') { this.take(); s.b = this.want('number').v; continue; }
      break;
    }
    this.pop();
    s.loc = span(t0, this.last);
    return s;
  }
  logStmt() {
    const t0 = this.take();
    const s = { k: 'log', flags: 0 };
    for (;;) {
      const a = this.peek();
      if (a.t === 'prefix') {
        this.take();
        const v = this.peek();
        if (!['string', 'quoted string', 'string with a trailing asterisk'].includes(v.t)) this.fail(['string', 'quoted string', 'string with a trailing asterisk']);
        this.take();
        s.prefix = this.prefixVars(String(v.v), locOf(v));
        s.prefixLoc = span(a, v);
        continue;
      }
      if (a.t === 'group') { this.take(); s.group = Number(this.want('number').v); continue; }
      if (a.t === 'snaplen') { this.take(); s.snaplen = Number(this.want('number').v); continue; }
      if (a.t === 'queue-threshold') { this.take(); s.qthreshold = Number(this.want('number').v); continue; }
      if (a.t === 'level') {
        this.take();
        const v = this.peek();
        if (!['string', 'quoted string', 'string with a trailing asterisk'].includes(v.t)) this.fail(['string', 'quoted string', 'string with a trailing asterisk']);
        this.take();
        const lv = ['emerg', 'alert', 'crit', 'err', 'warn', 'notice', 'info', 'debug', 'audit'].indexOf(v.v);
        if (lv < 0) this.sem(locOf(v), 'invalid log level');
        s.level = lv;
        s.levelLoc = span(a, v);
        continue;
      }
      if (a.t === 'flags') {
        this.take();
        const f = this.peek();
        if (f.t === 'tcp') {
          this.take();
          for (;;) {
            const x = this.peek();
            if (x.t === 'seq') { this.take(); s.flags |= 1; } else if (x.t === 'options') { this.take(); s.flags |= 2; } else this.fail(['seq', 'options']);
            if (this.is('comma')) { this.take(); continue; }
            break;
          }
          this.pop();
        } else if (f.t === 'ip') { this.take(); this.want('options'); this.pop(); s.flags |= 4; }
        else if (f.t === 'skuid') { this.take(); s.flags |= 8; }
        else if (f.t === 'ether') { this.take(); this.pop(); s.flags |= 32; }
        else if (f.t === 'all') { this.take(); s.flags |= 0x2f; }
        else this.fail(['tcp', 'ip', 'skuid', 'ether', 'all']);
        continue;
      }
      break;
    }
    this.pop();
    s.loc = span(t0, this.last);
    return s;
  }
  /** log prefix 裡的 $變數（換成變數的值） */
  prefixVars(str, loc) {
    if (!str.includes('$')) return str;
    return str.replace(/\$([A-Za-z0-9_]+)/g, (m, name) => {
      for (let i = this.vars.length - 1; i >= 0; i--) if (this.vars[i].has(name)) { const v = this.vars[i].get(name); return v.s ?? String(v.v); }
      const near = fuzzy(name, this.vars.flatMap((x) => [...x.keys()]));
      this.sem(loc, near ? `unknown identifier '${name}'; did you mean identifier ‘${near}’?` : `unknown identifier '${name}'`);
      return m;
    });
  }
  limitStmt() {
    const t0 = this.take();
    if (this.is('name')) { this.take(); return this.skipUnsup('limit name', t0, 0); }
    this.want('rate', ['name', 'rate']);
    const s = { k: 'limit', over: false };
    if (this.is('over')) { this.take(); s.over = true; } else if (this.is('until')) this.take();
    const n = this.want('number');
    const unitT = (x) => ({ second: 1, minute: 60, hour: 3600, day: 86400, week: 604800 })[x];
    const units = ['second', 'minute', 'hour', 'day', 'week'];
    if (this.is('/')) {
      this.take();
      const u = this.peek();
      if (!units.includes(u.t)) this.fail(units);
      this.take();
      s.rate = Number(n.v); s.unit = unitT(u.t);
      s.burst = 5;
      if (this.is('burst')) {
        this.take();
        const b = this.want('number');
        // burst N packets；burst N bytes 是位元組的那一種（只有 rate 也是位元組的時候可以）
        if (!this.is('packets')) this.fail(['packets']);
        this.take();
        s.burst = Number(b.v);
      }
    } else if (this.is('bytes') || this.is('string')) {
      // 位元組：N kbytes/second（一個字）或 N bytes / second
      const u = this.take();
      s.bytes = true;
      if (u.t === 'string' && !this.is('/')) {
        // limit_rate_bytes：NUM STRING（rate_parse：kbytes/second 是一個字）
        const sl = u.v.indexOf('/');
        if (sl < 0) this.sem(span(n, u), 'wrong rate format');
        const m = dataUnit(u.v), per = unitT(u.v.slice(sl + 1));
        if (m == null || per == null) this.sem(span(n, u), 'Wrong rate format');
        s.rate = Number(n.v) * m; s.unit = per;
      } else {
        // limit_bytes SLASH time_unit：NUM bytes / second、NUM kbytes / second
        const m = u.t === 'bytes' ? 1 : dataUnit(u.v);
        if (m == null) this.sem(span(n, u), 'Wrong rate format');
        this.want('/');
        const per = this.peek();
        if (!units.includes(per.t)) this.fail(units);
        this.take();
        s.rate = Number(n.v) * m; s.unit = unitT(per.t);
      }
      s.burst = 0;
      if (this.is('burst')) {
        this.take();
        const b = this.want('number');
        const bu = this.peek();
        if (bu.t === 'bytes') { this.take(); s.burst = Number(b.v); } else if (bu.t === 'string') { this.take(); const m = dataUnit(bu.v); if (m == null) this.sem(span(b, bu), 'Wrong rate format'); s.burst = Number(b.v) * m; } else this.fail(['string', 'bytes']);
      }
    } else this.fail(['/', 'string', 'bytes']);
    this.pop();
    s.loc = span(t0, this.last);
    return s;
  }
  rejectStmt() {
    const t0 = this.take();
    const s = { k: 'reject', type: null, code: null };
    if (this.is('with')) {
      this.take();
      const w = this.peek();
      if (w.t === 'icmp' || w.t === 'icmpv6' || w.t === 'icmpx') {
        if (w.t === 'icmpx') this.takeKw(); else this.take();
        s.type = w.t;
        let ty = false;
        if (this.is('type')) { this.take(); this.pop(); ty = true; }
        const v = this.peek();
        if (v.t === 'string') { this.take(); s.code = { k: 'sym', s: v.v, loc: locOf(v) }; }
        else if (v.t === 'number') { this.take(); s.code = { k: 'num', v: v.v, s: String(v.v), loc: locOf(v) }; }
        else this.fail(ty ? ['number', 'string'] : ['number', 'string', 'type']);
        if (w.t !== 'icmpx') this.pop();
        s.exprLoc = locOf(v);
      } else if (w.t === 'tcp') {
        this.take(); this.pop();
        const r = this.peek();
        if (r.t !== 'reset') this.fail(['reset']);
        this.take(); this.pop();
        s.type = 'tcp reset';
        s.exprLoc = span(w, r);
      } else this.fail(['icmp', 'icmpv6', 'tcp', 'icmpx']);
    }
    // 下一個字是在 STMT_REJECT 範圍裡看的（bison 要它才知道 reject 結束了沒）
    this.peek();
    this.pop();
    s.loc = span(t0, this.last);
    return s;
  }
  /** snat / dnat [ip | ip6] [to] 位址[:埠] [flags] */
  natStmt() {
    const t0 = this.take();
    const s = { k: 'nat', t: t0.t, fam: null, addr: null, port: null, flags: [] };
    const f = this.peek();
    if ((f.t === 'ip' || f.t === 'ip6') && this.natFam()) {
      this.takeKw(); // nf_key_proto：IP close_scope_ip
      s.fam = f.t;
      s.famLoc = locOf(f);
      if (this.is('prefix') || this.is('interval') || this.is('addr')) return this.skipUnsup(`${t0.t} ${f.t} ${this.peek().v}`, t0, 0);
      this.want('to', ['to']);
      s.addr = this.stmtExpr();
      if (this.is('colon')) { this.take(); s.port = this.stmtExpr(); }
    } else if (f.t === 'to') {
      this.take();
      if (this.is('colon')) { this.take(); s.port = this.stmtExpr(); } else { s.addr = this.stmtExpr(); if (this.is('colon')) { this.take(); s.port = this.stmtExpr(); } }
    } else if (f.t === 'colon') { this.take(); s.port = this.stmtExpr(); }
    else if (f.t === 'prefix' || f.t === 'interval') return this.skipUnsup(`${t0.t} ${f.v}`, t0, 0);
    else { s.addr = this.stmtExpr(); if (this.is('colon')) { this.take(); s.port = this.stmtExpr(); } }
    this.natFlags(s);
    this.pop();
    s.loc = span(t0, this.last);
    return s;
  }
  /** snat ip …：後面是 to、addr、interval、prefix 的時候 ip 是家族（nf_key_proto），不然是一個值（keyword_expr） */
  natFam() {
    const save = { p: this.L.p, line: this.L.line, col: this.L.col, ls: this.L.ls };
    const ip = this.peek();
    this.L.take(ip);
    const nx = this.L.lex('IP');
    Object.assign(this.L, save);
    this.L.cache = null;
    return ['to', 'addr', 'interval', 'prefix'].includes(nx.t);
  }
  masqStmt() {
    const t0 = this.take();
    const s = { k: 'nat', t: t0.t, fam: null, addr: null, port: null, flags: [] };
    if (this.is('to')) {
      this.take();
      if (t0.t === 'masquerade') { this.want('colon'); s.port = this.stmtExpr(); } else if (this.is('colon')) { this.take(); s.port = this.stmtExpr(); } else s.port = this.stmtExpr();
    }
    this.natFlags(s);
    this.pop();
    s.loc = span(t0, this.last);
    return s;
  }
  natFlags(s) {
    for (;;) {
      const x = this.peek();
      if (x.t === 'random' || x.t === 'fully-random' || x.t === 'persistent') { this.take(); s.flags.push(x.t); if (this.is('comma')) { this.take(); continue; } }
      break;
    }
  }
  /** stmt_expr：位址、位址-位址、埠、埠-埠、$變數 */
  stmtExpr() {
    const a = this.primaryRhs();
    if (this.is('-')) { this.take(); const b = this.primaryRhs(); return { k: 'rg', a, b, loc: span(a.loc, b.loc) }; }
    return a;
  }

  // ───────────── 比對（match_stmt：relational_expr） ─────────────
  matchStmt() {
    const t0 = this.peek();
    const lhs = this.lhsExpr();
    if (this.is('set')) return this.skipUnsup(`${lhs.f || lhs.unsup || 'expression'} set …`, t0, 0);
    if (this.is('vmap', 'map')) return this.skipUnsup(`${this.peek().t} { … }`, t0, 0);
    let op = null, opLoc = null;
    const o = this.peek();
    if (RELOP[o.t]) { this.take(); op = RELOP[o.t]; opLoc = locOf(o); }
    let rhs, mask = null;
    if (!op && this.is('newline', 'semicolon', "'}'", 'end of file')) this.fail([]);
    rhs = this.rhsFull();
    if (this.is('/') && rhs.k !== 'pfx') {
      this.take();
      mask = this.listRhs(true);
    }
    return { k: 'rel', lhs, op, opLoc, rhs, mask, loc: span(t0, this.last) };
  }
  /** 左邊：payload、meta、ct（其他的是這個模擬沒有做的） */
  lhsExpr() {
    const t = this.peek();
    let e;
    if (SCOPE_OF[t.t]) {
      this.take();
      const proto = t.t;
      const f = this.peek();
      const known = FIELDS[proto];
      if (proto === 'tcp' && f.t === 'option') return this.lhsUnsup('tcp option', t);
      if (proto === 'ip' && (f.t === 'option' || f.t === 'options')) return this.lhsUnsup('ip option', t);
      const name = f.t === 'flags' ? 'flags' : f.t === 'type' ? 'type' : f.t;
      if (!Object.hasOwn(known, name)) this.fail([]);
      this.take();
      if (f.t === 'type') this.pop(); // type 推了 TYPE（close_scope_type）
      this.pop(); // close_scope_ip、close_scope_tcp …
      if (!known[name]) e = { unsup: `${proto} ${name}`, loc: span(t, f) };
      else e = { f: `${proto} ${name}`, loc: span(t, f), proto };
    } else if (t.t === 'meta') {
      this.take();
      const k = this.peek();
      let key;
      if (META_QUAL.has(k.t) || META_UNQ.has(k.t)) { this.take(); key = k.t; if (k.t === 'ipsec' || k.t === 'secmark') this.pop(); }
      else if (k.t === 'string') {
        this.take();
        // meta_key_parse：ibriport、obriport、secpath 是舊的名字（相容用）
        if (!META_KEYS.includes(k.v) && !['ibriport', 'obriport', 'secpath'].includes(k.v)) { this.pop(); this.sem(span(t, k), `syntax error, unexpected ${k.v}, known keys are ${META_KEYS.join(', ')}`); }
        key = k.v;
      } else this.fail([]);
      this.pop();
      e = this.metaField(key, span(t, k));
    } else if (META_UNQ.has(t.t)) {
      this.take();
      if (t.t === 'ipsec') this.pop();
      e = this.metaField(t.t, locOf(t));
    } else if (t.t === 'ct') {
      this.take();
      const k = this.peek();
      if (k.t === 'state' || k.t === 'direction') { this.take(); this.pop(); e = { f: `ct ${k.t}`, loc: span(t, k) }; }
      else if (k.t === 'original' || k.t === 'reply') { return this.lhsUnsup(`ct ${k.t}`, t); }
      else if (['mark', 'status', 'expiration', 'helper', 'saddr', 'daddr', 'l3proto', 'protocol', 'proto-src', 'proto-dst', 'label', 'zone', 'id', 'count', 'avgpkt', 'packets', 'bytes', 'event', 'secmark'].includes(k.t)) return this.lhsUnsup(`ct ${k.t}`, t);
      else this.fail([]);
    } else if (PAYLOAD_KW.has(t.t) || ['@', 'socket', 'rt', 'numgen', 'jhash', 'symhash', 'fib', 'osf', 'ipsec', "'('", "'{'"].includes(t.t)) {
      return this.lhsUnsup(t.t === '@' ? 'raw payload (@ll / @nh / @th)' : t.t === "'{'" ? 'set on the left side' : t.t === "'('" ? '( … )' : t.t, t);
    } else if (['string', 'quoted string', 'string with a trailing asterisk', 'number', "'$'"].includes(t.t)) {
      // 一個值放在左邊（symbol_expr、integer_expr）：文法上可以（acept 這種打錯字會走到這裡），檢查的時候才錯
      const v = t.t === "'$'" ? this.variable() : this.takeVal();
      e = { sym: v, loc: v.loc };
    } else this.fail([]);
    // and_expr：欄位 & 遮罩
    if (this.is('&')) {
      this.take();
      e.and = this.shiftRhs();
      e.loc = span(e.loc, this.last);
    }
    if (this.is('.')) return this.lhsUnsup('concatenation ( . )', t);
    return e;
  }
  metaField(key, loc) {
    const ok = { l4proto: 1, nfproto: 1, iifname: 1, oifname: 1, iif: 1, oif: 1, length: 1, pkttype: 1, mark: 1, protocol: 1 };
    if (!ok[key]) return { unsup: `meta ${key}`, loc };
    return { f: `meta ${key}`, loc };
  }
  /** 左邊是這個模擬沒有做的東西：把這個 statement 剩下的吃掉 */
  lhsUnsup(what, t) {
    const u = this.skipUnsup(what, t, 0);
    throw Object.assign(new Error('unsup'), { unsupStmt: u });
  }
  takeVal() {
    const t = this.take();
    if (t.t === 'number') return { k: 'num', v: t.v, s: String(t.v), loc: locOf(t) };
    return { k: 'sym', s: String(t.v), q: t.t === 'quoted string', ast: t.t === 'string with a trailing asterisk', loc: locOf(t) };
  }
  /** 右邊：集合、@集合、值、前綴、範圍、逗號列表 */
  rhsFull() {
    const t = this.peek();
    if (t.t === "'{'") return this.setExpr();
    if (t.t === '@') { this.take(); const n = this.identifier(); this.pop(); return { k: 'setref', s: n.v, loc: span(t, n) }; }
    const a = this.basicRhs();
    if (this.is('comma')) { const e = [a]; while (this.is('comma')) { this.take(); e.push(this.basicRhs()); } return { k: 'list', e, loc: span(a.loc, this.last) }; }
    return this.multiton(a);
  }
  multiton(a, inSet = false) {
    if (this.is('/')) {
      // basic / NUM 是前綴；basic / list 是 flags 的遮罩（交給 matchStmt）。集合裡逗號是分開元素的
      this.take();
      const n = this.peek();
      if (n.t === 'number') {
        this.take();
        if (this.is('comma') && !inSet) {
          // 2 / 2,16 這種：其實是遮罩的列表
          const e = [{ k: 'num', v: n.v, s: String(n.v), loc: locOf(n) }];
          while (this.is('comma')) { this.take(); e.push(this.basicRhs()); }
          return { k: 'flagcmp', v: a, mask: { k: 'list', e, loc: span(locOf(n), this.last) } };
        }
        return { k: 'pfx', base: a, n: Number(n.v), loc: span(a.loc, n) };
      }
      const m = this.listRhs(false);
      return { k: 'flagcmp', v: a, mask: m };
    }
    if (this.is('-')) { this.take(); const b = this.basicRhs(); return { k: 'rg', a, b, loc: span(a.loc, b.loc) }; }
    return a;
  }
  /** a,b,c（list_rhs_expr：至少要兩個） */
  listRhs() {
    const a = this.basicRhs();
    if (!this.is('comma')) return a;
    const e = [a];
    while (this.is('comma')) { this.take(); e.push(this.basicRhs()); }
    return { k: 'list', e, loc: span(a.loc, this.last) };
  }
  /** inclusive_or_rhs_expr：a | b | c（flags 的寫法） */
  basicRhs() {
    const a = this.shiftRhs();
    if (!this.is("'|'")) return a;
    const e = [a];
    while (this.is("'|'")) { this.take(); e.push(this.shiftRhs()); }
    return { k: 'or', e, loc: span(a.loc, this.last) };
  }
  shiftRhs() {
    const a = this.primaryRhs();
    if (this.is('&') || this.is('^') || this.is('<<') || this.is('>>')) { const op = this.take(); const b = this.primaryRhs(); return { k: 'binop', op: op.t, a, b, loc: span(a.loc, b.loc) }; }
    return a;
  }
  /** 這個字可以開始一個值（primary_rhs_expr、set_expr） */
  valStart() {
    const t = this.peek().t;
    return ['string', 'quoted string', 'string with a trailing asterisk', 'number', "'$'", "'('", "'{'", 'redirect', 'exists', 'missing'].includes(t) || Object.hasOwn(RHS_KW, t) || KW_VAL.has(t);
  }
  primaryRhs() {
    const t = this.peek();
    if (t.t === 'string' || t.t === 'quoted string' || t.t === 'string with a trailing asterisk' || t.t === 'number') return this.takeVal();
    if (t.t === "'$'") return this.variable();
    if (Object.hasOwn(RHS_KW, t.t)) { this.takeKw(); return { k: 'kw', s: t.t, proto: RHS_KW[t.t], loc: locOf(t) }; }
    if (t.t === 'redirect') { this.takeKw(); return { k: 'kw', s: 'redirect', icmp: 5, loc: locOf(t) }; }
    if (KW_VAL.has(t.t)) { this.takeKw(); return { k: 'sym', s: t.t, loc: locOf(t) }; }
    if (t.t === 'exists' || t.t === 'missing') { this.take(); return { k: 'bool', v: t.t === 'exists', loc: locOf(t) }; }
    if (t.t === "'('") { this.take(); const v = this.basicRhs(); this.want("')'"); return { ...v, loc: span(t, this.last) }; }
    this.fail([]);
  }
  /**
   * { a, b, c-d, e/24 }（set_expr）。換行：每一個元素前後各可以有一個（opt_newline 只是一個 NEWLINE），逗號後面可以直接接 } 或另一個逗號
   * （set_list_expr: set_list_expr COMMA opt_newline）：{ 22, }、{ 1,, 2 } 都是合法的。
   */
  setExpr() {
    const t0 = this.take();
    const e = [];
    const member = (nl) => {
      if (nl && this.is('newline')) this.take();
      if (this.is("'{'")) e.push(this.setExpr());
      else {
        const x = this.multiton(this.basicRhs(), true);
        const why = this.is('.') ? 'concatenation ( . )' : this.is('colon') ? 'map ( : )' : this.is('comment', 'timeout', 'expires', 'counter') ? 'set element options' : null;
        if (why) { this.skipUnsup(why, t0, 1); throw Object.assign(new Error('unsup'), { unsupStmt: { k: 'unsup', what: why, loc: span(t0, this.last) } }); }
        e.push(x);
      }
      if (this.is('newline')) this.take();
    };
    member(true);
    for (;;) {
      if (this.is("'}'")) break;
      if (!this.is('comma')) this.fail(['comma', "'}'"]);
      this.take();
      // 逗號後面：一個元素，或者什麼都沒有（set_list_expr COMMA opt_newline，之後要 , 或 }）
      const nl = this.is('newline');
      if (nl) this.take();
      if (!this.valStart()) { if (this.is("'}'", 'comma') || nl) continue; if (!this.is('newline')) this.fail(['comma', "'}'"]); }
      member(!nl);
    }
    const t1 = this.take();
    return { k: 'set', e, loc: span(t0, t1) };
  }
}

// statement 解析時碰到沒有做的東西：整個 statement 變成 unsup（不是語法錯誤）
const origStmt = Parser.prototype.stmt;
Parser.prototype.stmt = function stmt() {
  try { return origStmt.call(this); } catch (e) { if (e && e.unsupStmt) return e.unsupStmt; throw e; }
};

/** misspell.c（string_distance 照原本的寫法，連它的怪地方都一樣：nft 給的建議才會和真的一樣） */
export function strDist(a, b) {
  const la = a.length, lb = b.length;
  const ca = (i) => (i < la ? a.charCodeAt(i) : 0), cb = (j) => (j < lb ? b.charCodeAt(j) : 0);
  const d = new Array((la + 1) * (lb + 1)).fill(0);
  const D = (i, j) => i * lb + j;
  for (let i = 0; i <= la; i++) d[D(i, 0)] = i;
  for (let j = 0; j <= lb; j++) d[D(0, j)] = j;
  for (let i = 1; i <= la; i++) {
    for (let j = 1; j <= lb; j++) {
      const sub = ca(i) === cb(j) ? 0 : 1;
      let m = d[D(i - 1, j)] + 1;
      if (d[D(i, j - 1)] + 1 < m) m = d[D(i, j - 1)] + 1;
      if (d[D(i - 1, j - 1)] + sub < m) m = d[D(i - 1, j - 1)] + sub;
      d[D(i, j)] = m;
      if (i > 1 && j > 1 && ca(i) === cb(j - 1) && ca(i - 1) === cb(j)) d[D(i, j)] = Math.min(d[D(i, j)], d[D(i - 2, j - 2)] + sub);
    }
  }
  return d[D(la, lb)];
}
function threshold(a, b) {
  const mx = Math.max(a.length, b.length), mn = Math.min(a.length, b.length);
  if (mx <= 1) return -1;
  if (mx - mn <= 1) return Math.max(Math.ceil(mx / 3), 1);
  return Math.ceil((mx + 2) / 3);
}
/** string_misspell_update：距離在門檻內、最小的那一個（一樣的話先找到的） */
export function fuzzy(word, cands) {
  let best = null, bd = Infinity;
  for (const c of cands) {
    const th = threshold(c, word);
    if (th < 0) continue;
    const dd = strDist(c, word);
    if (dd <= th && dd < bd) { best = c; bd = dd; }
  }
  return best;
}
/** data_unit_parse：bytes、kbytes、mbytes */
function dataUnit(s) { return s.startsWith('bytes') ? 1 : s.startsWith('kbytes') ? 1024 : s.startsWith('mbytes') ? 1024 * 1024 : null; }

export function nftParse(text, opts) { return new Parser(text, opts).parse(); }
