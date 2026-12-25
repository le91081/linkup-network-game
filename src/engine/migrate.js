// 存檔格式的版本與遷移
//
// 每次改了設定的資料結構（欄位改名、搬家、拆開），就在 STEPS 加一步、SAVE_VER 加一：
// 舊的存檔（瀏覽器裡的進度、匯出的拓撲檔與關卡檔）載入時從它的版本一步一步升級，玩家的進度不用丟掉。
// 每一步都要能安全地重複執行（沒有舊欄位就什麼都不做）。
import { DNS_TTL } from './dns.js';
import { legacyMac, macOf } from './sim/core.js';

export const SAVE_VER = 4;

/** 從第 n 版升到第 n + 1 版 */
const STEPS = {
  // 1 → 2：DNS 伺服器舊的「名稱 → IP」對照表 (d.dnsRecords) 改成一般的記錄 (d.dnsZone.records)
  1(st) {
    for (const d of Object.values(st.devices || {})) {
      if (!d || !d.dnsRecords) continue;
      if (!d.dnsZone) d.dnsZone = { records: Object.entries(d.dnsRecords).map(([name, value]) => ({ name, type: 'A', value, ttl: DNS_TTL })) };
      delete d.dnsRecords;
    }
  },
  // 2 → 3：MAC 位址改成真的廠商碼 (OUI) 加連號（以前全部是 02 開頭）。設定裡寫到舊位址的地方
  // （Port Security、DHCP 保留、無線的 MAC 過濾、靜態 MAC…）換成同一個介面現在的位址，玩家做到一半的關卡不會因此壞掉
  2(st) {
    const map = new Map();
    for (const d of Object.values(st.devices || {})) {
      if (!d || !d.id) continue;
      const ports = Array.isArray(d.ports) ? d.ports : [];
      ports.forEach((p, n) => p && p.id && map.set(legacyMac(d.id, p.id), macOf(d.id, p.id, d.model, n)));
      map.set(legacyMac(d.id, 'wlan'), macOf(d.id, 'wlan', d.model, ports.length));
      map.set(legacyMac(d.id, 'br'), macOf(d.id, 'br', d.model));
    }
    const re = /02(?:[:-][0-9a-f]{2}){5}|02[0-9a-f]{2}\.[0-9a-f]{4}\.[0-9a-f]{4}/gi;
    const fix = (str) => str.replace(re, (m) => {
      const hex = m.toLowerCase().replace(/[^0-9a-f]/g, ''), neu = map.get(hex.match(/../g).join(':'));
      if (!neu) return m;
      if (m.includes('.')) return neu.replace(/:/g, '').match(/.{4}/g).join('.');
      return m.includes('-') ? neu.replace(/:/g, '-') : neu;
    });
    const walk = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 12) return;
      for (const k of Object.keys(o)) {
        if (typeof o[k] === 'string') { if (o[k].length >= 14 && o[k].includes('02')) o[k] = fix(o[k]); } else walk(o[k], depth + 1);
      }
    };
    walk(st.devices, 0);
  },
  // 3 → 4：
  //   - 拿掉 NVI（ip nat enable、ip nat source …）：遊戲裡的路由器都是 IOS XE，沒有這個功能
  //   - Nexus 的 BGP 鄰居：以前沒有 address-family 也會建立連線（設定裡印得出 address-family ipv4 unicast），現在會停在 Idle：當成有
  //   - VTP 版本 3 的 pruning：以前 server 開了整個網域都有，現在每一台各自開：幫同一個網域的都開好
  3(st) {
    const vtp3 = (d) => { const v = d && d.sw && d.sw.vtp; return v && +v.ver === 3 && ['server', 'client'].includes(v.mode) && v.domain ? v : null; };
    const pruned = new Set(Object.values(st.devices || {}).map(vtp3).filter((v) => v && v.mode === 'server' && v.pruning).map((v) => v.domain));
    const strip = (d) => {
      for (const n of (d.bgp && Array.isArray(d.bgp.neighbors) && d.bgp.neighbors) || []) if (n) delete n.afNone;
      const v = vtp3(d);
      if (v && pruned.has(v.domain) && !(d.sw.vlans || []).some((x) => x && x.pvlan)) v.pruning = true;
      for (const i of Array.isArray(d.ifaces) ? d.ifaces : []) if (i) delete i.nvi;
      if (Array.isArray(d.staticNat)) d.staticNat = d.staticNat.filter((n) => !(n && n.nvi));
      delete d.nviSrc;
    };
    for (const d of Object.values(st.devices || {})) {
      if (!d) continue;
      strip(d);
      // 存起來的設定（startup-config、2960 的 config.old、封存檔）都是整份設定的 JSON
      const json = (o, k) => { if (o && typeof o[k] === 'string' && /"(nvi|nviSrc|afNone|vtp)"/.test(o[k])) { try { const x = JSON.parse(o[k]); strip(x); o[k] = JSON.stringify(x); } catch { /* 看不懂的留著 */ } } };
      json(d, 'startup'); json(d, 'cfgOld');
      for (const f of Object.values((d.flash && d.flash.files) || {})) json(f, 'snap');
    }
  },
};

/**
 * 把一份狀態（state：devices、cables…）升級到目前的版本。回傳 { state, from, newer }：
 * newer 代表存檔來自比較新的版本（不動它，交給呼叫的人決定要不要用）
 */
export function migrateState(st) {
  if (!st || typeof st !== 'object' || !st.devices) return { state: st, from: null, newer: false };
  const from = Number.isInteger(st.ver) && st.ver > 0 ? st.ver : 1;
  if (from > SAVE_VER) return { state: st, from, newer: true };
  for (let v = from; v < SAVE_VER; v++) STEPS[v](st);
  st.ver = SAVE_VER;
  return { state: st, from, newer: false };
}

/** 整份進度（localStorage 裡的 store）：每一關的存檔都升級 */
export function migrateStore(store) {
  if (!store || typeof store !== 'object') return store;
  // 比較新的版本存的關卡留著不動（開那一關時當作沒有存檔），換回新版本時還找得回來
  for (const st of Object.values(store.saves || {})) migrateState(st);
  for (const c of store.custom || []) if (c && c.state) migrateState(c.state); // 自訂關卡（自由模式做的、匯入的）
  store.ver = Math.max(SAVE_VER, +store.ver || 0);
  return store;
}
