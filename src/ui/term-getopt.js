// glibc 2.39 的 getopt_long（posix/getopt.c 的 _getopt_internal_r、process_long_option），一次叫一次、狀態留著：
// iptables 這種「選項表會在中途變大」（-m tcp 之後才認得 --dport）、還會自己改 optind（重跑一次同一個字）的程式要的是這個。
//
// 用法：const g = new Getopt(argv, '-:A:C:…', longs, { prog })；while ((c = g.next(longs)) !== -1) …
//   argv[0] 是程式名稱（錯誤訊息用打的那個）；optstring 開頭的 '-' 是 RETURN_IN_ORDER（每個不是選項的字回傳 1，optarg 是那個字）、
//   '+' 是 REQUIRE_ORDER、都沒有是 PERMUTE（不是選項的字被移到後面：argv 會被重排，結束時 optind 指著第一個）；接著的 ':' 是不印錯誤訊息、
//   少了參數回傳 ':'（不然是 '?'）。opterr = false 也不印。
//   longs：[{ name, has（0 沒有參數、1 一定要、2 可以有：只能 --name=值）, val }]，照表的順序找（先找一模一樣的，再找開頭一樣的）。
//   錯誤訊息（opterr 開著才有）放在 g.errs，呼叫的人照順序印到 stderr。
export class Getopt {
  constructor(argv, optstring, opts = {}) {
    this.argv = argv;
    this.optind = 1;
    this.optarg = null;
    this.optopt = 63; // '?'
    this.opterr = opts.opterr !== false;
    this.nextchar = null;
    this.errs = [];
    let s = optstring;
    this.ordering = 'PERMUTE';
    if (s[0] === '-') { this.ordering = 'RETURN_IN_ORDER'; s = s.slice(1); }
    else if (s[0] === '+') { this.ordering = 'REQUIRE_ORDER'; s = s.slice(1); }
    this.optstring = s;
    this.first = this.last = this.optind;
  }
  get printErrors() { return this.opterr && this.optstring[0] !== ':'; }
  err(t) { if (this.printErrors) this.errs.push(t); }
  /** exchange()：把 [first, last) 的非選項字與 [last, optind) 的選項字對調（保持各自的順序） */
  exchange() {
    const a = this.argv, non = a.slice(this.first, this.last), opt = a.slice(this.last, this.optind);
    a.splice(this.first, this.optind - this.first, ...opt, ...non);
    this.first += this.optind - this.last;
    this.last = this.optind;
  }
  isNonOpt(i) { const w = this.argv[i]; return w[0] !== '-' || w.length === 1; }
  /** 下一個選項：回傳字元碼（'A' → 65）、長選項的 val、1（RETURN_IN_ORDER 的非選項字）、'?'（63）、':'（58）；沒有了是 -1 */
  next(longs = []) {
    const argv = this.argv, argc = argv.length;
    this.optarg = null;
    if (this.optind === 0) { this.optind = 1; this.first = this.last = 1; this.nextchar = null; }
    if (this.nextchar == null || this.nextchar === '') {
      if (this.last > this.optind) this.last = this.optind;
      if (this.first > this.optind) this.first = this.optind;
      if (this.ordering === 'PERMUTE') {
        if (this.first !== this.last && this.last !== this.optind) this.exchange();
        else if (this.last !== this.optind) this.first = this.optind;
        while (this.optind < argc && this.isNonOpt(this.optind)) this.optind++;
        this.last = this.optind;
      }
      if (this.optind !== argc && argv[this.optind] === '--') {
        this.optind++;
        if (this.first !== this.last && this.last !== this.optind) this.exchange();
        else if (this.first === this.last) this.first = this.optind;
        this.last = argc;
        this.optind = argc;
      }
      if (this.optind === argc) {
        if (this.first !== this.last) this.optind = this.first;
        return -1;
      }
      if (this.isNonOpt(this.optind)) {
        if (this.ordering === 'REQUIRE_ORDER') return -1;
        this.optarg = argv[this.optind++];
        return 1;
      }
      if (longs.length && argv[this.optind][1] === '-') {
        this.nextchar = argv[this.optind].slice(2);
        return this.long(longs);
      }
      this.nextchar = argv[this.optind].slice(1);
    }
    // 短選項（可以好幾個合在一起：-nvL）
    const c = this.nextchar[0];
    this.nextchar = this.nextchar.slice(1);
    const k = this.optstring.indexOf(c);
    if (this.nextchar === '') this.optind++;
    if (k < 0 || c === ':' || c === ';') {
      this.err(`${argv[0]}: invalid option -- '${c}'`);
      this.optopt = c.charCodeAt(0);
      return 63;
    }
    if (this.optstring[k + 1] === ':') {
      if (this.optstring[k + 2] === ':') {
        // 可以有參數：只能直接接在後面（-Lfoo）
        if (this.nextchar !== '') { this.optarg = this.nextchar; this.optind++; } else this.optarg = null;
        this.nextchar = null;
      } else {
        if (this.nextchar !== '') { this.optarg = this.nextchar; this.optind++; }
        else if (this.optind === argc) {
          this.err(`${argv[0]}: option requires an argument -- '${c}'`);
          this.optopt = c.charCodeAt(0);
          this.nextchar = null;
          return this.optstring[0] === ':' ? 58 : 63;
        } else this.optarg = argv[this.optind++];
        this.nextchar = null;
      }
    }
    return c.charCodeAt(0);
  }
  long(longs) {
    const argv = this.argv, argc = argv.length, nc = this.nextchar;
    const eq = nc.indexOf('='), name = eq < 0 ? nc : nc.slice(0, eq);
    let found = longs.find((o) => o.name === name) || null;
    if (!found) {
      let ambig = false;
      const set = [];
      for (const o of longs) {
        if (!o.name.startsWith(name)) continue;
        if (!found) { found = o; set.push(o); }
        else if (found.has !== o.has || found.val !== o.val) { ambig = true; set.push(o); }
      }
      if (ambig) {
        this.err(`${argv[0]}: option '--${nc}' is ambiguous; possibilities:${set.map((o) => ` '--${o.name}'`).join('')}`);
        this.nextchar = null; this.optind++; this.optopt = 0;
        return 63;
      }
    }
    if (!found) {
      this.err(`${argv[0]}: unrecognized option '--${nc}'`);
      this.nextchar = null; this.optind++; this.optopt = 0;
      return 63;
    }
    this.optind++;
    this.nextchar = null;
    if (eq >= 0) {
      if (found.has) this.optarg = nc.slice(eq + 1);
      else {
        this.err(`${argv[0]}: option '--${found.name}' doesn't allow an argument`);
        this.optopt = found.val;
        return 63;
      }
    } else if (found.has === 1) {
      if (this.optind < argc) this.optarg = argv[this.optind++];
      else {
        this.err(`${argv[0]}: option '--${found.name}' requires an argument`);
        this.optopt = found.val;
        return this.optstring[0] === ':' ? 58 : 63;
      }
    }
    return found.val;
  }
}
