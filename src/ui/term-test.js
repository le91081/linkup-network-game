// 主機 bash 的 test / [（照 bash 5.2 的 test.c）：參數個數 0 到 4 照 posixtest 的規則，更多的照 expr（-o 比 -a 鬆，! 與 ( ) ），
// 錯誤訊息（unary / binary operator expected、integer expression expected、missing `]'、too many arguments）結束狀態 2。
// 檔案的判斷用 stat(path) → null 或 { type: 'f' | 'd' | 'c', size, r, w, x, ms }（ui/terminal.js 給的：家目錄、/etc、/dev/null）

const UNARY = new Set(['-a', '-b', '-c', '-d', '-e', '-f', '-g', '-h', '-k', '-n', '-o', '-p', '-r', '-s', '-t', '-u', '-v', '-w', '-x', '-z', '-G', '-L', '-N', '-O', '-R', '-S']);
const BINARY = new Set(['=', '==', '!=', '<', '>', '-eq', '-ne', '-lt', '-le', '-gt', '-ge', '-nt', '-ot', '-ef']);

class TestErr extends Error {}

/** bash 的 legal_number：前後可以有空白、可以有正負號，只有十進位的數字 */
function num(s) {
  const m = /^[ \t\n]*([-+]?\d+)[ \t\n]*$/.exec(s);
  if (!m) throw new TestErr(`${s}: integer expression expected`);
  return BigInt(m[1]);
}

/**
 * test / [ 的參數（不含指令本身）：回傳 { code（0 真、1 假、2 錯誤）, err（bash: [: … 那一行，沒有錯是空的） }。
 * env：{ stat(path), vars（shell 的變數：-v）, tty（-t 的 fd 是不是終端機） }
 */
export function testCmd(name, args, env = {}) {
  const fail = (m) => ({ code: 2, err: `bash: ${name}: ${m}` });
  let argv = [...args];
  if (name === '[') {
    if (argv[argv.length - 1] !== ']') return fail("missing `]'");
    argv = argv.slice(0, -1);
  }
  const stat = env.stat || (() => null), argc = argv.length;
  let pos = 0;
  const unary = (op, a) => {
    const f = op === '-z' || op === '-n' || op === '-v' || op === '-o' || op === '-t' || op === '-R' ? null : stat(a);
    switch (op) {
      case '-z': return a.length === 0;
      case '-n': return a.length > 0;
      case '-v': return !!env.vars && Object.prototype.hasOwnProperty.call(env.vars, a);
      case '-R': case '-o': return false;
      case '-t': { const n = /^\s*\d+\s*$/.test(a) ? +a : -1; return !!(env.tty && env.tty(n)); }
      case '-a': case '-e': return !!f;
      case '-f': return !!f && f.type === 'f';
      case '-d': return !!f && f.type === 'd';
      case '-c': return !!f && f.type === 'c';
      case '-s': return !!f && f.size > 0;
      case '-r': return !!f && !!f.r;
      case '-w': return !!f && !!f.w;
      case '-x': return !!f && !!f.x;
      case '-O': case '-G': return !!f && !!f.own;
      case '-k': return !!f && !!f.k; // sticky（/tmp、/var/tmp）
      case '-N': return false;
      default: return false; // -b -g -h -p -u -L -S：沒有這種檔案
    }
  };
  const binary = (a, op, b) => {
    switch (op) {
      case '=': case '==': return a === b;
      case '!=': return a !== b;
      case '<': return a < b;
      case '>': return a > b;
      case '-eq': return num(a) === num(b);
      case '-ne': return num(a) !== num(b);
      case '-lt': return num(a) < num(b);
      case '-le': return num(a) <= num(b);
      case '-gt': return num(a) > num(b);
      case '-ge': return num(a) >= num(b);
      case '-nt': { const x = stat(a), y = stat(b); return !!x && (!y || (x.ms ?? 0) > (y.ms ?? 0)); }
      case '-ot': { const x = stat(a), y = stat(b); return !!y && (!x || (x.ms ?? 0) < (y.ms ?? 0)); }
      case '-ef': { const x = stat(a), y = stat(b); return !!x && !!y && x.id != null && x.id === y.id; }
      default: return false;
    }
  };
  const one = (a) => a !== '';
  // expr：or → and ( -o or )；and → term ( -a and )；term → ! term | ( expr ) | 二元 | 一元 | 字
  const term = () => {
    if (pos >= argc) throw new TestErr('argument expected');
    if (argv[pos] === '!') {
      let neg = false;
      while (pos < argc && argv[pos] === '!') { pos++; neg = !neg; }
      return neg ? !term() : term();
    }
    if (argv[pos] === '(') {
      pos++;
      const v = or();
      if (pos >= argc) throw new TestErr("`)' expected");
      if (argv[pos] !== ')') throw new TestErr(`\`)' expected, found ${argv[pos]}`);
      pos++;
      return v;
    }
    if (pos + 3 <= argc && BINARY.has(argv[pos + 1])) { const v = binary(argv[pos], argv[pos + 1], argv[pos + 2]); pos += 3; return v; }
    if (pos + 2 <= argc && UNARY.has(argv[pos])) { const v = unary(argv[pos], argv[pos + 1]); pos += 2; return v; }
    return one(argv[pos++]);
  };
  const and = () => { let v = term(); while (pos < argc && argv[pos] === '-a') { pos++; const w = term(); v = v && w; } return v; };
  const or = () => { let v = and(); while (pos < argc && argv[pos] === '-o') { pos++; const w = and(); v = v || w; } return v; };
  const two = (a, b) => {
    if (a === '!') return !one(b);
    if (UNARY.has(a)) return unary(a, b);
    throw new TestErr(`${a}: unary operator expected`);
  };
  const three = (a, op, b) => {
    if (BINARY.has(op)) return binary(a, op, b);
    if (op === '-a') return one(a) && one(b);
    if (op === '-o') return one(a) || one(b);
    if (a === '!') return !two(op, b);
    if (a === '(' && b === ')') return one(op);
    throw new TestErr(`${op}: binary operator expected`);
  };
  try {
    let v;
    if (argc === 0) v = false;
    else if (argc === 1) v = one(argv[0]);
    else if (argc === 2) v = two(argv[0], argv[1]);
    else if (argc === 3) v = three(argv[0], argv[1], argv[2]);
    else if (argc === 4 && argv[0] === '!') v = !three(argv[1], argv[2], argv[3]);
    else if (argc === 4 && argv[0] === '(' && argv[3] === ')') v = two(argv[1], argv[2]);
    else {
      v = or();
      if (pos !== argc) throw new TestErr('too many arguments');
    }
    return { code: v ? 0 : 1, err: '' };
  } catch (e) {
    if (e instanceof TestErr) return fail(e.message);
    throw e;
  }
}
