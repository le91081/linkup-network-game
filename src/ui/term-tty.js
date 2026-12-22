// 終端機的輸入佇列（tty 的 read buffer）：給開著 /dev/tty、自己讀鍵的程式（nmap 的 nmap_tty.cc）用，ui/terminal.js 接按鍵與貼上。
// nmap 的 tty_init 關掉 ICANON 與 ECHO：打的鍵不顯示、不必按 Enter，掃描的時候一次讀一個（tty_getchar），讀到就把其他的丟掉（tcflush TCIFLUSH）。
// 佇列裡每個鍵記第一個位元組 c（nmap 讀到的）、留給 bash 的 key，與按下的模擬時間 t。

/**
 * 按鍵送進 tty 的第一個位元組：Enter 是 \n（ICRNL）、Tab 是 \t、Backspace 是 DEL（127，Ubuntu 的終端機）、
 * Esc 與方向鍵是 ESC（27；方向鍵後面還有 [A…，nmap 讀了 ESC 就把後面的丟掉）；其他的是那個字的 UTF-8 第一個位元組。
 * Ctrl、Alt 的組合鍵與輸入法組字中的不算（留給瀏覽器的快捷鍵；Ctrl+C 是終端機的中斷）
 */
const TTY_KEYS = { Enter: 10, Tab: 9, Backspace: 127, Escape: 27, ArrowUp: 27, ArrowDown: 27, ArrowLeft: 27, ArrowRight: 27 };
export function ttyKey(e) {
  if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return null;
  if (Object.hasOwn(TTY_KEYS, e.key)) return { key: e.key, c: TTY_KEYS[e.key] };
  if ([...e.key].length !== 1) return null;
  return { key: e.key, c: new TextEncoder().encode(e.key)[0] };
}

/** 貼上的字一個一個排進佇列（\r\n、\r 是換行，換行是 Enter） */
export function pasteKeys(text, t) {
  return [...String(text).replace(/\r\n?/g, '\n')].map((ch) => (ch === '\n' ? { key: 'Enter', c: 10, t } : { key: ch, c: new TextEncoder().encode(ch)[0], t }));
}

/**
 * 讀 tty 的程式拿到的介面（nmap 的 ctx.tty）：q 是終端機的佇列。getchar(t) 只拿按下的時間不晚於 t 的（nmap 在那一刻才讀，之後按的還沒到）。
 * close：結束時（tty_done）還沒讀的留給下一個讀的人；sudo 跑的在 sudo 開的 pty 裡（Ubuntu 的 sudo 預設 use_pty），跟著 pty 關掉；
 * 被 Ctrl+C 中斷（killed）的話 tty 送 SIGINT 時就把輸入佇列清掉了（ISIG，沒有 NOFLSH）
 */
export function ttyReader(q, { sudo = false, onOpen = null, onClose = null } = {}) {
  const due = (t) => q.length > 0 && q[0].t <= t + 1e-9;
  return {
    open: () => { if (onOpen) onOpen(); return true; },
    ready: due,
    getchar: (t) => (due(t) ? q.shift().c : -1),
    flush: (t) => { while (due(t)) q.shift(); },
    close: (killed) => { if (killed || sudo) q.length = 0; if (onClose) onClose(); },
  };
}

/**
 * 回到提示字元：bash（readline）讀佇列裡剩下的 —— 字接在這一行後面，Backspace 刪一個，方向鍵上下是歷史紀錄（hist、hi 照輸入框的），
 * Enter 就執行；Tab、Esc、左右鍵這裡沒有作用。回傳 { line（按了 Enter 的那一行；沒有就是 null）, buf（還沒按 Enter 的字）, hi }，line 之後的留在 q
 */
export function readAhead(q, hist, hi) {
  let buf = '';
  while (q.length) {
    const k = q.shift();
    if (k.key === 'Enter') {
      const line = buf.trim();
      buf = '';
      if (line) return { line, buf: '', hi };
    } else if (k.key === 'Backspace') buf = [...buf].slice(0, -1).join('');
    else if (k.key === 'ArrowUp') { if (hi > 0) { hi--; buf = hist[hi]; } }
    else if (k.key === 'ArrowDown') { hi = Math.min(hist.length, hi + 1); buf = hist[hi] || ''; }
    else if ([...k.key].length === 1) buf += k.key;
  }
  return { line: null, buf, hi };
}
