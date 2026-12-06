// ACL 的埠條件：eq / neq / gt / lt / range（IOS 的延伸 ACL 與 IPv6 ACL 共用）。
// 規則物件裡存成一個字串（port 是目的埠、sport 是來源埠），空字串代表不看埠：
//   '443'          eq 443
//   '80,443'       eq 80 443（eq 後面可以寫好幾個，最多 10 個）
//   '1024-65535'   range 1024 65535（兩端都算）
//   '>1023'        gt 1023
//   '<1024'        lt 1024
//   '!23'          neq 23
const isPort = (v) => /^\d+$/.test(v) && +v <= 65535;

/** 這個字串是不是合法的埠條件（圖形介面的欄位檢查用） */
export function portSpecOk(spec) {
  const s = String(spec ?? '').trim();
  if (/^[<>!]/.test(s)) return isPort(s.slice(1));
  if (s.includes('-')) { const l = s.split('-'); return l.length === 2 && isPort(l[0]) && isPort(l[1]) && +l[0] <= +l[1]; }
  const l = s.split(',');
  return l.length <= 10 && l.every(isPort);
}

/** 封包的埠符不符合這個條件（空的條件：不看埠，一律符合） */
export function portSpecHit(spec, port) {
  const s = String(spec ?? '').trim();
  if (!s) return true;
  const p = +port;
  if (s[0] === '>') return p > +s.slice(1);
  if (s[0] === '<') return p < +s.slice(1);
  if (s[0] === '!') return p !== +s.slice(1);
  if (s.includes('-')) { const [a, b] = s.split('-'); return p >= +a && p <= +b; }
  return s.split(',').some((x) => +x === p);
}

/** IOS 的寫法，前面帶一個空白：' eq 443'、' eq 80 443'、' range 1024 65535'、' gt 1023'、' lt 1024'、' neq 23'；空的條件是空字串 */
export function portSpecText(spec) {
  const s = String(spec ?? '').trim();
  if (!s) return '';
  if (s[0] === '>') return ' gt ' + s.slice(1);
  if (s[0] === '<') return ' lt ' + s.slice(1);
  if (s[0] === '!') return ' neq ' + s.slice(1);
  if (s.includes('-')) return ' range ' + s.split('-').join(' ');
  return ' eq ' + s.split(',').join(' ');
}

/** 白話的說法（追蹤紀錄、圖形介面的提示用）：'443'、'80、443'、'1024 – 65535'、'大於 1023'、'小於 1024'、'23 以外' */
export function portSpecWords(spec) {
  const s = String(spec ?? '').trim();
  if (!s) return '全部';
  if (s[0] === '>') return '大於 ' + s.slice(1);
  if (s[0] === '<') return '小於 ' + s.slice(1);
  if (s[0] === '!') return s.slice(1) + ' 以外';
  if (s.includes('-')) return s.split('-').join(' – ');
  return s.split(',').join('、');
}

/**
 * 從 IOS 的字讀一個埠條件（tok[n] 開始）：eq <埠> [<埠>…]、neq <埠>、gt <埠>、lt <埠>、range <小> <大>。
 * 埠可以寫名稱（names：www、domain、bgp…）。回傳 { spec, n: 讀到哪裡 }；tok[n] 不是埠的運算子：{ spec: '', n }；寫錯了：null
 */
export function readPortSpec(tok, n, names = {}) {
  const op = String(tok[n] || '').toLowerCase();
  if (!['eq', 'neq', 'gt', 'lt', 'range'].includes(op)) return { spec: '', n };
  const num = (k) => { const w = String(tok[k] ?? '').toLowerCase(), v = String(names[w] ?? w); return w !== '' && isPort(v) ? String(+v) : null; };
  const a = num(n + 1);
  if (a == null) return null;
  if (op === 'range') {
    const b = num(n + 2);
    if (b == null) return null;
    return { spec: +a <= +b ? `${a}-${b}` : `${b}-${a}`, n: n + 3 };
  }
  if (op !== 'eq') return { spec: (op === 'gt' ? '>' : op === 'lt' ? '<' : '!') + a, n: n + 2 };
  // eq 後面可以接好幾個埠（IOS 最多 10 個）
  const list = [a];
  let k = n + 2;
  for (; list.length < 10; k++) { const v = num(k); if (v == null) break; if (!list.includes(v)) list.push(v); }
  return { spec: list.join(','), n: k };
}
