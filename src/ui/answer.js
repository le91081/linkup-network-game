// 測驗、小考、錯題本與模擬考共用的作答規則：單選（c 是索引）與複選（c 是索引的陣列，「選兩項」「選三項」）。
// 複選題要全部選對才算對，少選、多選都不算（和 Cisco、CompTIA 的考試一樣沒有部分給分）
export const LETTERS = 'ABCDEF';

/** 這一題要選幾個 */
export const needOf = (q) => (Array.isArray(q.c) ? q.c.length : 1);
export const isMulti = (q) => Array.isArray(q.c);
/** 複選題的標示：「選兩項」 */
export const needText = (q) => (isMulti(q) ? `選${{ 2: '兩', 3: '三', 4: '四' }[q.c.length] || q.c.length}項` : '');

/** 作答：單選是索引，複選是索引的陣列；沒作答是 null */
export const chosen = (ans) => (ans == null ? [] : Array.isArray(ans) ? ans : [ans]);
/** 選夠了沒有 */
export const answered = (q, ans) => chosen(ans).length === needOf(q);
export function isRight(q, ans) {
  const want = chosen(q.c), got = chosen(ans);
  return want.length === got.length && want.every((x) => got.includes(x));
}
/** 點了第 i 個選項之後的作答。複選：再點一次取消；已經選滿就不能再加（要先取消一個） */
export function toggle(q, ans, i) {
  if (!isMulti(q)) return i;
  const now = chosen(ans);
  if (now.includes(i)) { const left = now.filter((x) => x !== i); return left.length ? left : null; }
  return now.length < needOf(q) ? [...now, i].sort((a, b) => a - b) : ans;
}
/** 把選項打亂，正確答案的索引跟著換 */
export function shuffled(q, rnd = Math.random) {
  const order = q.a.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const at = (c) => order.indexOf(c);
  return { ...q, a: order.map((i) => q.a[i]), c: isMulti(q) ? q.c.map(at).sort((a, b) => a - b) : at(q.c) };
}
/** 「B. 答案」，複選用頓號接起來 */
export const answerText = (q, ans) => (chosen(ans).length ? chosen(ans).map((i) => `${LETTERS[i]}. ${q.a[i]}`).join('、') : '（沒有作答）');
