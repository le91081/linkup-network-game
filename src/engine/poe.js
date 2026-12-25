// PoE：供電端 (PSE) 的模式、show power inline 的輸出、給面板用的說明文字。
// 供電表本身（誰拿得到電、保留幾瓦）在 sim/phys.js 的 poeTable，結果放在 state.rt.poe。
import { CATALOG, POE_CLASS_W, poeMax } from './model.js';

const pad = (s, n) => String(s).padEnd(n);
const w1 = (n) => (+n || 0).toFixed(1);

/** UPOE 的機種（Catalyst 9300-24U）：出廠是 802.3at 模式，hw-module switch 1 upoe-plus 之後才是 802.3bt 模式 */
export const isUpoe = (d) => !!(CATALOG[d.model] || {}).upoe;
/** 這台 PSE 認不認得 802.3bt 的等級（Class 5 以上）：UPOE 的機種要先切到 802.3bt 模式；其他的看有沒有超過 30 W 的埠 */
export const pseBt = (d) => (isUpoe(d) ? !!d.upoeBt : d.ports.some((p) => poeMax(p) > 30));
/** 交換器這一邊算不算在供電：under 是電送出去了，但受電設備嫌不夠、開不了機 */
export const poeFeeding = (e) => !!e && (e.state === 'on' || e.state === 'under');
/** PoE 的標準名稱 */
export const poeStd = (cls) => (cls >= 7 ? '802.3bt Type 4' : cls >= 5 ? '802.3bt Type 3' : cls === 4 ? '802.3at' : '802.3af');

export const poeRows = (state, d) => d.ports.filter((p) => p.poe).map((p) => ({ p, pc: (d.sw && d.sw.ports[p.id]) || {}, e: (state.rt.poe || {})[d.id + ':' + p.id] }));
export const poeUsed = (rows) => rows.reduce((a, r) => a + (poeFeeding(r.e) ? r.e.alloc : 0), 0);

/** 交換器看到的設備名稱：Cisco 的設備靠 CDP / LLDP 報上型號，其他的只知道是一台 IEEE 的受電設備 */
function pdName(state, e) {
  const x = e && state.devices[e.pd], m = x && CATALOG[x.model];
  if (!m) return 'n/a';
  return m.vendor === 'Cisco' && (e.cdp || e.lldp || m.phone) ? m.title.replace(/^Cisco /, '') : 'Ieee PD';
}
const operOf = (e) => (!e ? 'off' : poeFeeding(e) ? 'on' : e.state === 'denied' ? 'faulty' : 'off');
const adminOf = (pc) => (pc.poe === 'never' ? 'off' : pc.poe === 'static' ? 'static' : 'auto');

/** 降級供電的說明（交換器的指令後面附的那一行） */
function demoteNotes(state, d, rows) {
  const o = [];
  const dem = rows.filter((r) => poeFeeding(r.e) && r.e.need > r.e.cls);
  if (!dem.length) return o;
  const names = dem.map((r) => `${r.p.label}（${state.devices[r.e.pd].name}）`).join('、');
  const top = Math.max(...dem.map((r) => r.e.need));
  if (isUpoe(d) && !d.upoeBt) {
    o.push(`（${names}其實是 802.3bt 的受電設備，但這台交換器還在 802.3at 模式，分級只認得到 Class 4、照 30 W 供電。要給到 Class ${top}：設定模式下 hw-module switch 1 upoe-plus，交換器會斷電重開）`);
  } else {
    o.push(`（${names}要的等級比這個埠給得起的高：埠的上限是 ${w1(poeMax(dem[0].p))} W，只能降級供電）`);
  }
  return o;
}

/** show power inline [埠]：帶了埠就只列那一個（沒有最上面的總表） */
export function powerInlineLines(state, d, only) {
  if (!d.ports.some((p) => p.poe)) return ['% 這台交換器沒有 PoE 埠'];
  if (only && !only.poe) return [`Interface ${only.label}: inline power not supported`];
  const budget = CATALOG[d.model].poeBudget || 0, all = poeRows(state, d), used = poeUsed(all), rows = only ? all.filter((r) => r.p.id === only.id) : all;
  const o = only ? [] : d.kind === 'l3switch'
    ? ['Module   Available     Used     Remaining', '          (Watts)     (Watts)    (Watts) ', '------   ---------   --------   ---------',
      '1        ' + w1(budget).padStart(9) + w1(used).padStart(11) + w1(budget - used).padStart(12)]
    : [`Available:${w1(budget)}(w)  Used:${w1(used)}(w)  Remaining:${w1(budget - used)}(w)`, ''];
  o.push('Interface Admin  Oper       Power   Device              Class Max', '                           (Watts)                            ', '--------- ------ ---------- ------- ------------------- ----- ----');
  for (const { p, pc, e } of rows) {
    o.push(pad(p.label, 10) + pad(adminOf(pc), 7) + pad(operOf(e), 11) + pad(poeFeeding(e) ? w1(e.alloc) : '0.0', 8)
      + pad(e ? pdName(state, e).slice(0, 19) : 'n/a', 20) + pad(e ? String(e.cls) : 'n/a', 6) + w1(pc.poeLim ? pc.poeLim / 1000 : poeMax(p)));
  }
  const denied = rows.filter((r) => r.e && r.e.state === 'denied' && !r.e.over), over = rows.filter((r) => r.e && r.e.over);
  if (over.length) o.push('', `（${over.map((r) => r.p.label).join('、')} 不供電：受電設備的等級要保留的電，比 power inline 的 max 設定的還多）`);
  if (denied.length) o.push('', `（${denied.map((r) => r.p.label).join('、')} 被拒絕供電：PoE 預算 ${budget} W 已經用完）`);
  const dn = demoteNotes(state, d, rows);
  if (dn.length) o.push('', ...dn);
  return o;
}

/** show power inline upoe-plus：802.3bt 的看法（Single / Dual Signature、兩組線對各自的狀態） */
export function powerInlineBtLines(state, d) {
  if (!d.ports.some((p) => poeMax(p) > 30)) return ['% 這台交換器的 PoE 埠只到 802.3at（30 W），沒有 UPOE / 802.3bt'];
  const budget = CATALOG[d.model].poeBudget || 0, rows = poeRows(state, d), used = poeUsed(rows), bt = pseBt(d);
  const o = [`Available:${w1(budget)}(w)  Used:${w1(used)}(w)  Remaining:${w1(budget - used)}(w)`, '',
    'Codes: DS - Dual Signature device, SS - Single Signature device', '       SP - Single Pairset device', '',
    'Interface Admin  Type Oper-State       Power(Watts)     Class  Device Name', '          State       Alt-A,B     Allocated Utilized  Alt-A,B',
    '--------- ------ ---- ---------- ---------- --------- ------ -----------'];
  for (const { p, pc, e } of rows) {
    const on = poeFeeding(e), four = on && bt && e.cls >= 5;
    o.push(pad(p.label, 10) + pad(adminOf(pc), 7) + pad(!on ? 'n/a' : four ? 'SS' : 'SP', 5) + pad(!on ? operOf(e) : four ? 'on,on' : 'on,off', 11)
      + pad(on ? w1(e.alloc) : '0.0', 11) + pad(on ? w1(e.watts) : '0.0', 10) + pad(e ? String(e.cls) : 'n/a', 7) + (e ? pdName(state, e) : ''));
  }
  if (!bt) o.push('', '（這台交換器還在 802.3at 模式：四對線一起供電、Class 5 以上的分級都還沒有打開。設定模式下 hw-module switch 1 upoe-plus 之後才是 802.3bt 模式）');
  const dn = demoteNotes(state, d, rows);
  if (dn.length && bt) o.push('', ...dn);
  return o;
}

/** show power inline <介面> detail */
export function powerInlineDetail(state, d, p) {
  if (!p.poe) return [`Interface ${p.label}: inline power not supported`];
  const pc = (d.sw && d.sw.ports[p.id]) || {}, e = (state.rt.poe || {})[d.id + ':' + p.id], on = poeFeeding(e), bt = pseBt(d), four = on && bt && e.cls >= 5;
  const o = [` Interface: ${p.label}`, ` Inline Power Mode: ${adminOf(pc)}`, ` Operational status${bt ? ' (Alt-A,B)' : ''}: ${!on ? operOf(e) : bt ? (four ? 'on,on' : 'on,off') : 'on'}`,
    ` Device Detected: ${e && e.state !== 'never' ? 'yes' : 'no'}`, ` Device Type: ${e ? pdName(state, e) : 'n/a'}`];
  if (bt) o.push(` Connection Check: ${!on ? 'n/a' : four ? 'SS' : 'SP'}`);
  o.push(` IEEE Class${bt ? ' (Alt-A,B)' : ''}: ${e ? e.cls : 'n/a'}`);
  if (bt) o.push(` Physical Assigned Class (Alt-A,B): ${on ? e.cls : 'n/a'}`);
  o.push(' Discovery mechanism used/configured: Ieee and Cisco', ' Police: off', '',
    ' Power Allocated ', ` Admin Value: ${w1(pc.poeLim ? pc.poeLim / 1000 : poeMax(p))}`, ` Power drawn from the source: ${on ? w1(e.alloc) : '0.0'}`, ` Power available to the device: ${on ? w1(e.alloc) : '0.0'}`,
    ...(bt ? [` Allocated Power (Alt-A,B): ${on ? w1(e.alloc) : '0.0'}`] : []), '',
    ' Actual consumption', ` Measured at the port${bt ? '(watts) (Alt-A,B)' : ''}: ${on ? w1(e.watts) : '0.0'}`, ` Maximum Power drawn by the device since powered on: ${on ? w1(e.watts) : '0.0'}`, '',
    ' Absent Counter: 0', ' Over Current Counter: 0', ' Short Current Counter: 0', ' Invalid Signature Counter: 0', ` Power Denied Counter: ${e && e.state === 'denied' ? 1 : 0}`, '',
    ` Power Negotiation Used: ${!on ? 'None' : e.cdp ? 'CDP' : e.lldp ? 'IEEE 802.3at LLDP' : 'None'}`,
    ` Four-Pair PoE Supported: ${poeMax(p) > 30 ? 'Yes' : 'No'}`, ` Spare Pair Power Enabled: ${four ? 'Yes' : 'No'}`);
  if (e && e.state === 'denied') o.push('', `（被拒絕供電：整台的 PoE 預算 ${CATALOG[d.model].poeBudget} W 已經用完）`);
  const dn = demoteNotes(state, d, [{ p, pc, e }]);
  if (dn.length) o.push('', ...dn);
  return o;
}

/** 面板上每個埠的那一行說明 */
export function poePortText(e) {
  if (!e) return '';
  if (e.state === 'on') return `Class ${e.cls} · 保留 ${w1(e.alloc)} W${e.low ? `（設備要 Class ${e.need}：降級供電）` : ''}`;
  if (e.state === 'under') return `Class ${e.cls} · 保留 ${w1(e.alloc)} W（設備要 Class ${e.need}：電不夠，開不了機）`;
  return e.state === 'denied' ? '預算不夠，拒絕供電' : e.state === 'never' ? 'power inline never' : '沒有供電';
}

/**
 * 受電設備這一邊的狀況：{ port: 供電的那個埠的資料, low: 低功率模式, why: 沒有電 / 電不夠的原因 }
 * 沒有接在 PoE 埠上的回傳 null
 */
export function pdPower(state, devId) {
  const hit = Object.entries(state.rt.poe || {}).find(([, e]) => e.pd === devId);
  if (!hit) return null;
  const [key, e] = hit, [sw, port] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  const S = state.devices[sw], P = S.ports.find((p) => p.id === port), where = `${S.name} 的 ${P ? P.label : port}`;
  const short = () => (isUpoe(S) && !S.upoeBt
    ? `${where} 還在 802.3at 模式，只認得到 Class ${e.cls}（${w1(POE_CLASS_W[e.cls])} W）；這台設備要 Class ${e.need}（${poeStd(e.need)}）。交換器要先切到 802.3bt 模式：hw-module switch 1 upoe-plus`
    : `${where} 最多只給得到 Class ${e.cls}（${poeStd(e.cls)}，${w1(POE_CLASS_W[e.cls])} W）；這台設備要 Class ${e.need}（${poeStd(e.need)}），要換到 PoE++ 的埠`);
  if (e.state === 'on') return { e, sw, port, where, low: !!e.low, why: e.low ? short() : '' };
  const why = e.state === 'under' ? '電不夠，開不了機：' + short()
    : e.state === 'denied' ? `${S.name} 的 PoE 預算不夠，拒絕供電`
      : e.state === 'never' ? `${where} 設定了 power inline never，不供電` : `${where} 沒有供電（交換器關機、開機中，或那個埠被停用）`;
  return { e, sw, port, where, low: false, why };
}
