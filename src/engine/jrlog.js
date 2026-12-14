// 主機上之後才發生、要進 systemd journal 的事：state.dyn.jr[設備] = [{ t（模擬時鐘的秒）, boot（那次開機的鍵：clk.boot）, k（種類）, … }]。
// engine/journal.js 把它們和每次開機算出來的紀錄放在一起；這個檔案不 import 別的，socks.js、remote.js、ops.js 與終端機都可以呼叫。
const UP0 = 273600; // 關卡開始時已經開機多久（engine/ops.js 的 UPTIME0）
export const JR_MAX = 600; // 每台最多留幾筆（舊的丟掉：journald 的檔案也會輪替）

/** 記一筆（現在、這一次開機） */
export function jrAdd(state, devId, ev) {
  if (!state || !state.dyn || !state.devices || !state.devices[devId]) return;
  const c = ((state.dyn.clk || {})[devId]) || {}, now = state.clock || 0;
  const list = ((state.dyn.jr ||= {})[devId] ||= []);
  list.push({ t: now, boot: c.boot ?? now - UP0, ...ev });
  if (list.length > JR_MAX) list.splice(0, list.length - JR_MAX);
}
export const jrEvents = (state, devId) => ((state && state.dyn && state.dyn.jr) || {})[devId] || [];
