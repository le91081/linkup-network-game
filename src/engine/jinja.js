// Jinja2 的範本檔（.j2）與階層式設定的比對
//
// Ansible 的 nxos_config / ios_config 用 src: 指定範本時：先在控制主機上把範本和變數算成一份設定 (render)，
// 再和設備的 running-config 逐行比對（連同它的上層），只送出設備上沒有的那幾行。
//
// 範本支援：
//   {{ 運算式 }}                         運算式由呼叫的人算（automation.js 的 evalExpr：變數、filter、簡單的加減乘）
//   {% for x in 清單 %} … {% endfor %}   裡面有 loop.index、loop.index0、loop.first、loop.last、loop.length
//   {% if 條件 %} … {% elif 條件 %} … {% else %} … {% endif %}
//   {# 註解 #}
//   只有區塊標籤（或註解）的那一行整行拿掉，不會留下空行（等於 trim_blocks 加 lstrip_blocks）
// 沒有做：macro、include / extends、set、filter 區塊、for 的 else、{%- 的空白控制、字典的 .items()。

export class TemplateError extends Error {
  constructor(msg, line) { super(msg); this.line = line; }
}

function tokenize(text) {
  const toks = [];
  String(text).replace(/\r/g, '').split('\n').forEach((ln, n) => {
    // 整行只有一個區塊標籤（或一個註解）：這一行不輸出。同一行有兩個以上的標籤就照行內的方式處理
    const one = ln.split('{%').length + ln.split('{#').length + ln.split('{{').length === 4;
    const only = one && ln.match(/^\s*(?:\{%-?\s*(.*?)\s*-?%\}|\{#.*?#\})\s*$/);
    if (only) { if (only[1] != null) toks.push({ t: 'tag', v: only[1], line: n + 1 }); return; }
    const re = /\{\{(.*?)\}\}|\{%-?\s*(.*?)\s*-?%\}|\{#.*?#\}/g;
    let last = 0, m, rest = '';
    while ((m = re.exec(ln))) {
      if (m.index > last) { toks.push({ t: 'text', v: ln.slice(last, m.index) }); rest += ln.slice(last, m.index); }
      if (m[1] != null) toks.push({ t: 'expr', v: m[1].trim(), line: n + 1 });
      else if (m[2] != null) toks.push({ t: 'tag', v: m[2], line: n + 1 });
      last = re.lastIndex;
    }
    rest += ln.slice(last);
    if (rest.includes('{{')) throw new TemplateError("unexpected end of template, expected 'end of print statement'.", n + 1);
    if (rest.includes('{%')) throw new TemplateError("unexpected end of template, expected 'end of statement block'.", n + 1);
    toks.push({ t: 'text', v: ln.slice(last) + '\n' });
  });
  // 最後一行後面多出來的換行（檔案本來就以換行結尾）
  const lastTok = toks[toks.length - 1];
  if (lastTok && lastTok.t === 'text' && lastTok.v === '\n') toks.pop();
  return toks;
}

function parse(toks) {
  let i = 0;
  const word = (k) => k.v.split(/\s+/)[0];
  const block = (ends) => {
    const out = [];
    while (i < toks.length) {
      const k = toks[i];
      if (k.t !== 'tag') { out.push(k); i++; continue; }
      const w = word(k);
      if (ends.includes(w)) return out;
      i++;
      if (w === 'for') {
        const m = k.v.match(/^for\s+(\w+)\s+in\s+(.+)$/);
        if (!m) throw new TemplateError("expected token 'in'（for 的寫法：{% for 變數 in 清單 %}）", k.line);
        const body = block(['endfor']);
        if (i >= toks.length) throw new TemplateError("Unexpected end of template. Jinja was looking for the following tags: 'endfor'.", k.line);
        i++;
        out.push({ t: 'for', v: m[1], list: m[2].trim(), body, line: k.line });
      } else if (w === 'if') {
        const arms = [{ cond: k.v.slice(2).trim(), body: [], line: k.line }];
        let other = null;
        for (;;) {
          const body = block(['elif', 'else', 'endif']);
          if (i >= toks.length) throw new TemplateError("Unexpected end of template. Jinja was looking for the following tags: 'elif' or 'else' or 'endif'.", k.line);
          const e = toks[i++], ew = word(e);
          if (other) other.body = body; else arms[arms.length - 1].body = body;
          if (ew === 'endif') break;
          if (other) throw new TemplateError(`Encountered unknown tag '${ew}'. Jinja was looking for the following tags: 'endif'.`, e.line);
          if (ew === 'elif') arms.push({ cond: e.v.slice(4).trim(), body: [], line: e.line });
          else other = { body: [] };
        }
        out.push({ t: 'if', arms, other: other ? other.body : null });
      } else throw new TemplateError(`Encountered unknown tag '${w}'.`, k.line);
    }
    return out;
  };
  return block([]);
}

function render(nodes, vars, ev, cond) {
  let s = '';
  for (const n of nodes) {
    if (n.t === 'text') s += n.v;
    else if (n.t === 'expr') { const r = ev(n.v, vars); s += r == null ? '' : typeof r === 'object' ? JSON.stringify(r) : String(r); }
    else if (n.t === 'for') {
      let list = ev(n.list, vars);
      if (list && typeof list === 'object' && !Array.isArray(list)) list = Object.keys(list); // 字典：跑每一個鍵
      if (!Array.isArray(list)) throw new TemplateError(`'${typeof list === 'number' ? 'int' : typeof list === 'string' ? 'str' : typeof list}' object is not iterable`, n.line);
      list.forEach((item, k) => { s += render(n.body, { ...vars, [n.v]: item, loop: { index: k + 1, index0: k, first: k === 0, last: k === list.length - 1, length: list.length } }, ev, cond); });
    } else if (n.t === 'if') {
      const arm = n.arms.find((a) => cond(a.cond, vars));
      s += render(arm ? arm.body : n.other || [], vars, ev, cond);
    }
  }
  return s;
}

/** 只檢查語法（區塊有沒有成對、標籤認不認得）：沒問題回傳 null，有問題回傳 TemplateError */
export function checkTemplate(text) {
  try { parse(tokenize(text)); return null; } catch (e) { return e; }
}

/** 把範本算成文字。ev(運算式, 變數) 算 {{ }} 與 for 的清單，cond(條件, 變數) 算 if */
export function renderTemplate(text, vars, ev, cond) {
  const out = render(parse(tokenize(text)), vars, ev, cond);
  return out.endsWith('\n') ? out.slice(0, -1) : out; // 和 Jinja 的預設一樣：最後那一個換行不留
}

// ───────────────────────── 階層式設定的比對 ─────────────────────────

/** 把縮排的設定切成樹：[{ line, kids: [] }]。註解（!）與空行略過；縮排比上一行深就是它的下一層 */
export function configTree(lines) {
  const root = { line: null, kids: [] }, stack = [{ ind: -1, node: root }];
  for (const raw of lines) {
    if (!raw || !raw.trim() || /^\s*!/.test(raw)) continue;
    const ind = raw.match(/^\s*/)[0].length, node = { line: raw.trim(), kids: [] };
    while (stack.length > 1 && stack[stack.length - 1].ind >= ind) stack.pop();
    stack[stack.length - 1].node.kids.push(node);
    stack.push({ ind, node });
  }
  return root.kids;
}

/**
 * 候選設定（範本算出來的）裡有哪些行是設備上沒有的：回傳要依序下的指令（先進到上層，再下那一行）。
 * 比對的是「同樣的上層底下，有沒有一模一樣的那一行」—— 寫法和 running-config 不一樣（縮寫、大小寫、多一個空白）就會被當成沒有，
 * 每跑一次都再送一次（不冪等）。只會加、不會刪：設備上多出來的行不動它。
 */
export function configDiff(running, candidate) {
  const cmds = [], pretty = [], shown = new Set();
  let ctx = []; // 目前所在的上層（已經送出去的那幾行）
  // 給人看的版本（--diff）：照階層縮排，同一個上層只印一次
  const show = (parents, line) => {
    parents.forEach((p, k) => { const key = parents.slice(0, k + 1).join('\n'); if (!shown.has(key)) { shown.add(key); pretty.push('  '.repeat(k) + p); } });
    shown.add([...parents, line].join('\n'));
    pretty.push('  '.repeat(parents.length) + line);
  };
  const enter = (parents) => {
    if (parents.length === ctx.length && parents.every((p, k) => p === ctx[k])) return;
    cmds.push(...parents); // 從最上層重新進去
    ctx = parents.slice();
  };
  const emit = (node, parents) => {
    enter(parents);
    cmds.push(node.line);
    show(parents, node.line);
    if (!node.kids.length) return;
    ctx = [...parents, node.line];
    for (const k of node.kids) emit(k, [...parents, node.line]);
  };
  const walk = (cand, have, parents) => {
    for (const c of cand) {
      const h = have.find((x) => x.line === c.line);
      if (!h) emit(c, parents);
      else if (c.kids.length) walk(c.kids, h.kids, [...parents, c.line]);
    }
  };
  walk(candidate, running, []);
  cmds.pretty = pretty;
  return cmds;
}

/** lines 與 parents 的寫法換成縮排的設定（parents 一層一層往下，lines 在最裡面） */
export function nestLines(parents, lines) {
  return [...parents.map((p, k) => ' '.repeat(k) + String(p).trim()), ...lines.map((l) => ' '.repeat(parents.length) + String(l).trim())];
}
