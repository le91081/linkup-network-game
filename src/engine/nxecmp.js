// NX-OS 的 ECMP 指令：ip load-sharing address …（雜湊看哪些欄位、種子）與 hardware profile dlb（動態負載平衡）。
// 設定存在 d.lsh 與 d.dlb（格式見 ecmp.js）。這裡是 CLI 的指令表與 running-config 的輸出，由 ios.js 接進去。
//
// 語法照 Cisco Nexus 9000 NX-OS Unicast Routing Configuration Guide 10.5(x)：
//   ip load-sharing address { destination port destination | source-destination [ port source-destination ] | source }
//                           [ universal-id <種子> ] [ rotate <1-63> ] [ concatenation ]
//   hardware profile dlb
//     dlb-interface Eth1/49,Eth1/50,…        只能是第三層的實體埠；整份清單一次換掉；要重新開機才生效
//     mode { flowlet | per-packet }           預設 flowlet
//     flowlet-aging <微秒>                    預設 500
//     dre-thresholds level-1 <%> … level-7 <%>   七個等級加起來要是 100
//     mac-address <MAC>
// 沒有做的：exclude-l3-proto、hardware lb-keyshift（特定機型才有）、static-pinning、Silicon One 的 policy-driven 模式。
import { isNexus } from './mtu.js';
import { CATALOG } from './model.js';
import { DLB_AGING, DLB_DRE, DLB_MAC, DLB_MAX_IFS, LSH_ROTATE, LSH_TEXT, dlbSupported } from './ecmp.js';

export const NXE_PROMPT = { nxdlb: '(config-dlb)#' };
export const NXE_HELP = {
  nxdlb: ['dlb-interface Eth1/49,Eth1/50,…（哪些上行交給 DLB：只能是第三層的實體埠，整份清單一次換掉）', 'mode flowlet | per-packet（預設 flowlet）',
    'flowlet-aging <微秒>（一條流停頓多久之後可以換出口，預設 500）', 'dre-thresholds level-1 <%> … level-7 <%>（使用率的七個等級，加起來要 100）', 'mac-address <MAC>',
    '這裡的設定都要 copy running-config startup-config 再 reload 才會生效（show hardware profile dlb 的 Applied 是目前生效的）'],
};
const USAGE = '用法：ip load-sharing address { destination port destination | source-destination [ port source-destination ] | source } [ universal-id <1-4294967295> ] [ rotate <1-63> ] [ concatenation ]';
const DLB_NOTE = '（hardware profile 的設定要重新開機才生效：copy running-config startup-config 之後 reload。show hardware profile dlb 可以對照 Configured 與 Applied）';

/** 把 ip load-sharing address 後面的字解析成 { mode, seed?, rotate?, concat? }；格式不對回傳 null */
export function parseLsh(rest) {
  const t = String(rest || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  let mode = null, n = 0;
  const at = (...w) => w.every((x, k) => t[n + k] === x);
  if (at('source-destination', 'port', 'source-destination')) { mode = 'sdp'; n += 3; }
  else if (at('source-destination')) { mode = 'sd'; n += 1; }
  else if (at('destination', 'port', 'destination')) { mode = 'dp'; n += 3; }
  else if (at('source')) { mode = 's'; n += 1; }
  if (!mode) return null;
  const o = { mode };
  while (n < t.length) {
    if (t[n] === 'universal-id' && /^\d+$/.test(t[n + 1] || '') && +t[n + 1] >= 1 && +t[n + 1] <= 4294967295) { o.seed = +t[n + 1]; n += 2; }
    else if (t[n] === 'rotate' && /^\d+$/.test(t[n + 1] || '') && +t[n + 1] >= 1 && +t[n + 1] <= 63) { o.rotate = +t[n + 1]; n += 2; }
    else if (t[n] === 'concatenation') { o.concat = true; n += 1; }
    else return null;
  }
  return o;
}

/** 介面名稱的清單（Eth1/49,Eth1/50 或 Eth1/49-52 或 ethernet 1/49）→ 這台交換器的埠 id；認不得的放在 bad */
export function parseIfList(d, text) {
  const ids = [], bad = [];
  const src = String(text || '').replace(/\b(?:eth(?:ernet)?)\s+(?=\d)/gi, 'Eth');
  for (const part of src.split(/[,\s]+/).filter(Boolean)) {
    const m = part.match(/^e(?:th(?:ernet)?)?(\d+)\/(\d+)(?:-(\d+))?$/i);
    if (!m) { bad.push(part); continue; }
    for (let k = +m[2]; k <= +(m[3] || m[2]); k++) {
      const id = `Eth${m[1]}/${k}`;
      if (d.ports.some((p) => p.id === id)) { if (!ids.includes(id)) ids.push(id); } else bad.push(id);
    }
  }
  return { ids, bad };
}

export function nxeCommands(h) {
  const { dev, err, enter } = h;
  const dlb = () => (dev().dlb ||= { ifs: [], mode: 'flowlet' });
  const l3Port = (d, pid) => d.ifaces.some((i) => i.bind && i.bind.t === 'port' && i.bind.port === pid);
  const config = [
    ['ip load-sharing address <...>', ([rest]) => {
      const d = dev();
      if (!isNexus(d)) return err('% Invalid input detected：ip load-sharing address 是 NX-OS 的寫法（Nexus）。IOS 的 CEF 預設照來源與目的位址分（per-destination）');
      const o = parseLsh(rest);
      if (!o) return err(USAGE);
      d.lsh = o;
      return undefined;
    }],
    ['no ip load-sharing address [...]', () => { delete dev().lsh; return undefined; }],
    ['hardware profile dlb', () => {
      const d = dev();
      if (!isNexus(d)) return err('% Invalid input detected：hardware profile dlb 是 NX-OS 的指令（Nexus）');
      if (!dlbSupported(d)) return err(`% 這個機型（${(CATALOG[d.model] || {}).title || d.model}）不支援動態負載平衡：DLB 要 Nexus 9300-FX3 / GX / GX2 / H1 / H2R，NX-OS 10.5(1)F 以上`);
      dlb();
      enter('nxdlb', null);
      return undefined;
    }],
    ['no hardware profile dlb', () => { const d = dev(); if (!d.dlb) return undefined; delete d.dlb; return DLB_NOTE; }],
  ];
  const sub = {
    nxdlb: [
      ['dlb-interface <...>', ([list]) => {
        const d = dev(), { ids, bad } = parseIfList(d, list);
        if (bad.length) return err(`% Invalid interface：${bad.join('、')}（寫法：dlb-interface Eth1/49,Eth1/50,Eth1/51）`);
        if (!ids.length) return err('用法：dlb-interface Eth1/49,Eth1/50,…（用逗號分開）');
        if (ids.length > DLB_MAX_IFS) return err(`% DLB 的介面最多 ${DLB_MAX_IFS} 個`);
        const l2 = ids.filter((id) => !l3Port(d, id));
        if (l2.length) return err(`% ${l2.join('、')} 不是第三層的實體埠：DLB 的介面只能是 no switchport 的實體埠（port-channel、SVI、子介面、breakout 出來的埠都不行）`);
        dlb().ifs = ids;
        return DLB_NOTE;
      }],
      ['no dlb-interface [...]', () => { dlb().ifs = []; return DLB_NOTE; }],
      ['mode <m>', ([m]) => {
        const v = 'flowlet'.startsWith(m.toLowerCase()) ? 'flowlet' : 'per-packet'.startsWith(m.toLowerCase()) ? 'per-packet' : null;
        if (!v) return err('用法：mode flowlet | per-packet（policy-driven 是 Silicon One 的機型才有）');
        dlb().mode = v;
        return v === 'per-packet'
          ? '（per-packet：同一條流的每個封包各自挑出口，流量最平均，但封包會亂序 —— 收端的網路卡要能處理才行。' + DLB_NOTE.slice(1)
          : DLB_NOTE;
      }],
      ['no mode [...]', () => { dlb().mode = 'flowlet'; return DLB_NOTE; }],
      ['flowlet-aging <n>', ([n]) => {
        if (!/^\d+$/.test(n) || +n < 1 || +n > 2000000) return err('用法：flowlet-aging <1-2000000>（微秒，預設 500）');
        if (+n === DLB_AGING) delete dlb().aging; else dlb().aging = +n;
        return undefined;
      }],
      ['no flowlet-aging [...]', () => { delete dlb().aging; return undefined; }],
      ['dre-thresholds <...>', ([rest]) => {
        const t = rest.toLowerCase().split(/\s+/), v = [];
        for (let k = 1; k <= 7; k++) { if (t[(k - 1) * 2] !== 'level-' + k || !/^\d+$/.test(t[(k - 1) * 2 + 1] || '')) return err('用法：dre-thresholds level-1 <%> level-2 <%> level-3 <%> level-4 <%> level-5 <%> level-6 <%> level-7 <%>'); v.push(+t[(k - 1) * 2 + 1]); }
        if (t.length !== 14) return err('用法：dre-thresholds level-1 <%> … level-7 <%>（七個等級都要寫）');
        if (v.reduce((a, b) => a + b, 0) !== 100) return err(`% 七個等級加起來要是 100（現在是 ${v.reduce((a, b) => a + b, 0)}）`);
        if (v.join() === DLB_DRE.join()) delete dlb().dre; else dlb().dre = v;
        return undefined;
      }],
      ['no dre-thresholds [...]', () => { delete dlb().dre; return undefined; }],
      ['mac-address <mac>', ([mac]) => {
        const hex = mac.replace(/[.:-]/g, '').toLowerCase();
        if (!/^[0-9a-f]{12}$/.test(hex)) return err('用法：mac-address aa:bb:cc:dd:ee:ff');
        if (parseInt(hex.slice(0, 2), 16) & 1) return err('% DLB 的 MAC 不能是廣播或多點傳送的位址');
        const v = hex.match(/../g).join(':');
        if (v === DLB_MAC) delete dlb().mac; else dlb().mac = v;
        return '（整個 fabric 每一台的 DLB MAC 要一樣）';
      }],
      ['no mac-address [...]', () => { delete dlb().mac; return undefined; }],
      ['static-pinning [...]', () => err('% 這個模擬沒有做 static-pinning（把某個來源埠固定對到某個出口）')],
    ],
  };
  return { config, sub };
}

/** running-config 裡的這幾行（只印和預設不一樣的） */
export function nxeLines(d) {
  const o = [];
  const c = d.lsh;
  if (c && (c.mode !== 'sdp' || c.seed != null || (c.rotate && c.rotate !== LSH_ROTATE) || c.concat)) {
    o.push(`ip load-sharing address ${LSH_TEXT[c.mode].replace(/^address /, '')}${c.seed != null ? ` universal-id ${c.seed}` : ''}${c.rotate && c.rotate !== LSH_ROTATE ? ` rotate ${c.rotate}` : ''}${c.concat ? ' concatenation' : ''}`);
  }
  if (d.dlb) {
    o.push('hardware profile dlb');
    if ((d.dlb.ifs || []).length) o.push(`  dlb-interface ${d.dlb.ifs.join(',')}`);
    if (d.dlb.dre) o.push(`  dre-thresholds ${d.dlb.dre.map((v, k) => `level-${k + 1} ${v}`).join(' ')}`);
    if (d.dlb.aging) o.push(`  flowlet-aging ${d.dlb.aging}`);
    if (d.dlb.mac) o.push(`  mac-address ${d.dlb.mac}`);
    if (d.dlb.mode === 'per-packet') o.push('  mode per-packet');
  }
  return o.length ? [...o, '!'] : o;
}
