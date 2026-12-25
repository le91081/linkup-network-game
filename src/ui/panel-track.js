// 閘道備援 (VRRP / HSRP)、物件追蹤 (track) 與 IP SLA 的設定頁面
import { h, button, icon, toast } from './dom.js';
import { inp, sel, toggle, field, note, cardHead, badge, grid2, bind, del, isIp, isNum } from './form.js';
import { fmtIp } from '../engine/ip.js';
import { trackUp, trackText, trackUsers, slaKey, SLA_FREQ, fhrpProto, fhrpGroup, fhrpPreempt, fhrpTimers, FHRP_DEC } from '../engine/track.js';

const l3Ifs = (dev) => dev.ifaces.filter((i) => i.bind.t !== 'wlan');
const nextNo = (obj) => Math.max(0, ...Object.keys(obj || {}).map(Number)) + 1;

/** FHRP 的驗證與計時器（收合起來，設定過才展開）。和 CLI 的 standby <g> authentication / timers 是同一份 */
function fhrpAdv(ctx, i, v, proto) {
  const { dev, app } = ctx;
  const key = `${dev.id}:${i.id}:fhrp`, kw = proto === 'hsrp' ? 'standby' : proto;
  const a = v.auth || {}, mode = !v.auth ? 'none' : a.chain != null ? 'chain' : a.mode === 'md5' ? 'md5' : 'text';
  const tm = fhrpTimers(v), setTm = proto === 'vrrp' ? +v.adv > 0 || !!v.learn : +v.hello > 0;
  const set = mode !== 'none' || setTm, open = app.adv.has(key) || set;
  const sum = set ? `（${[mode === 'none' ? '' : mode === 'text' ? '明文驗證' : 'MD5 驗證', !setTm ? '' : proto !== 'vrrp' ? `Hello ${tm.hello} 秒 / Hold ${tm.hold} 秒` : v.learn ? 'timers learn' : `每 ${tm.hello} 秒通告`].filter(Boolean).join('、')}）` : '';
  const btn = h('button', {
    type: 'button', class: 'advbtn' + (open ? ' on' : ''),
    onclick: () => { if (app.adv.has(key)) app.adv.delete(key); else app.adv.add(key); app.renderPanel(); },
  }, icon(open ? 'down' : 'chevron', 13), `驗證與計時器${sum}`);
  if (!open) return btn;
  const chains = Object.keys(dev.keyChains || {});
  const secs = (x) => { const n = +x; return /^\d+(\.\d+)?$/.test(x) && n > 0 ? n : null; };
  return h('div', { class: 'mtu-blk' }, btn,
    grid2(
      field('驗證 (authentication)', sel(ctx, () => mode, (x) => {
        if (x === 'none') delete v.auth;
        else if (x === 'chain') v.auth = { mode: 'md5', chain: a.chain || chains[0] || '' };
        else v.auth = { mode: x, key: a.key || '' };
      }, [['none', proto === 'hsrp' ? '預設（明文的 cisco）' : '沒有'], ['text', '明文 (text)'], ['md5', 'MD5 (key-string)'], ...(chains.length || mode === 'chain' ? [['chain', 'MD5 (key-chain)']] : [])], { rerender: true })),
      mode === 'chain' && field('Key chain', sel(ctx, () => a.chain || '', (x) => { v.auth = { mode: 'md5', chain: x }; },
        chains.map((c) => [c, c]).concat(chains.includes(a.chain) ? [] : [[a.chain || '', `${a.chain || '（沒有）'}（不存在）`]]), { rerender: true })),
      (mode === 'text' || mode === 'md5') && field(mode === 'md5' ? '金鑰 (key-string)' : '字串', inp(ctx, () => a.key || '', (x) => {
        const s = String(x).trim();
        if (mode === 'text' && (/\s/.test(s) || (proto !== 'glbp' && s.length > 8))) { toast('明文的驗證字串最多 8 個字元，不能有空白', 'bad'); return; }
        v.auth = { mode, key: s };
      }, { ph: '兩台要一樣', check: (x) => mode !== 'text' || (!/\s/.test(x) && (proto === 'glbp' || x.length <= 8)), rerender: true }), mode === 'text' ? '每一個 Hello 都帶著，擷取封包就看得到' : '只送摘要，封包裡沒有金鑰'),
      proto === 'vrrp'
        ? field('通告間隔（秒）', inp(ctx, () => (+v.adv > 0 ? String(v.adv) : ''), (x) => {
          if (x === '' || +x === 1) { delete v.adv; return; }
          const n = secs(x);
          if (n == null || n > 255 || n < 0.05) { toast('通告間隔是 1 – 255 秒（毫秒寫成小數，最小 0.05）', 'bad'); return; }
          v.adv = n;
        }, { ph: '1（預設）', w: '7em', rerender: true }), '三個間隔沒聽到 Master 就接手')
        : field('Hello / Hold（秒）', inp(ctx, () => (+v.hello > 0 ? `${v.hello} / ${tm.hold}` : ''), (x) => {
          if (!String(x).trim()) { delete v.hello; delete v.hold; return; }
          const m = String(x).trim().split(/[\s/,]+/), hello = secs(m[0] || ''), hold = secs(m[1] || '');
          if (m.length !== 2 || hello == null || hold == null || hold <= hello) { toast('寫成「hello / holdtime」，例如 1 / 3；holdtime 要比 hello 大', 'bad'); return; }
          v.hello = hello; v.hold = hold;
        }, { ph: '3 / 10（預設）', w: '9em', rerender: true }), `${kw} ${fhrpGroup(v)} timers`)),
    proto === 'vrrp' && h('div', { class: 'toggles' }, toggle(ctx, () => !!v.learn, (on) => { if (on) v.learn = true; else delete v.learn; }, '通告間隔照 Master 的用 (timers learn)', { rerender: true })),
    note('muted', proto === 'vrrp'
      ? '同一組的驗證和通告間隔都要一樣：不一樣的通告會被丟掉，兩台各自都當 Master。Backup 設了 timers learn 就照 Master 通告裡寫的間隔。'
      : `同一組的驗證要一樣：不一樣的 Hello 會被丟掉，兩台各自都當 Active。計時器只要設在 Active 那一台：其他台沒有自己設定的話，照 Active 的 Hello 裡寫的用。${proto === 'hsrp' ? 'HSRP 沒有設定驗證時，用的是明文的 cisco。' : ''}`));
}

/** 介面上的 VRRP / HSRP */
export function fhrpBlock(ctx, i) {
  const { dev, state } = ctx;
  const v = (i.vrrp ||= { on: false, vip: '', prio: '100' });
  const proto = fhrpProto(v), objs = Object.keys(dev.track || {});
  return h('div', { class: 'sub' },
    toggle(ctx, ...bind(v, 'on'), 'VRRP / HSRP / GLBP 虛擬閘道', { rerender: true }),
    v.on && grid2(
      field('協定', sel(ctx, () => proto, (x) => { if (x === 'hsrp' || x === 'glbp') v.proto = x; else delete v.proto; delete v.preempt; delete v.lb; }, [['vrrp', 'VRRP（公開標準）'], ['hsrp', 'HSRP（Cisco）'], ['glbp', 'GLBP（Cisco，好幾台一起轉送）']], { rerender: true })),
      field('群組', inp(ctx, () => String(fhrpGroup(v)), (x) => { if (+x === 1) delete v.group; else v.group = +x; }, { ph: '1', check: isNum(proto === 'vrrp' ? 1 : 0, proto === 'glbp' ? 1023 : 255) }), '兩台要一樣'),
      proto === 'glbp' && field('負載分配', sel(ctx, () => v.lb || 'round-robin', (x) => { if (x === 'round-robin') delete v.lb; else v.lb = x; }, [['round-robin', 'round-robin：依序輪流（預設）'], ['host-dependent', 'host-dependent：同一台主機固定同一台'], ['weighted', 'weighted：依權重']])),
      field('虛擬 IP', inp(ctx, ...bind(v, 'vip'), { ph: '例如 10.0.10.1', check: isIp })),
      field('優先權', inp(ctx, ...bind(v, 'prio'), { ph: '預設 100，越大越優先', check: isNum(1, proto === 'hsrp' ? 255 : 254) }))),
    v.on && h('div', { class: 'toggles' },
      toggle(ctx, () => fhrpPreempt(v), (on) => { if (proto === 'vrrp') { if (on) delete v.preempt; else v.preempt = false; } else if (on) v.preempt = true; else delete v.preempt; },
        `優先權比較高時搶回${proto === 'glbp' ? ' AVG' : '轉送權'} (preempt)${proto === 'vrrp' ? '：VRRP 預設會搶' : `：${proto.toUpperCase()} 預設不搶`}`)),
    v.on && fhrpAdv(ctx, i, v, proto),
    // GLBP 的權重：weighted 依比例分配；weighting track 扣權重，掉到 lower 以下就不再轉送
    v.on && proto === 'glbp' && grid2(
      field('權重 (weighting)', inp(ctx, () => String((v.weight || {}).max || 100), (x) => { const n = +x; if (!(n >= 1 && n <= 254)) return; v.weight = { ...(v.weight || {}), max: n }; if (n === 100 && v.weight.lower == null && v.weight.upper == null) delete v.weight; }, { ph: '100', check: isNum(1, 254) })),
      field('門檻 lower / upper', inp(ctx, () => (v.weight && (v.weight.lower != null || v.weight.upper != null) ? `${v.weight.lower ?? 1} / ${v.weight.upper ?? v.weight.max}` : ''), (x) => {
        const m = String(x).match(/^\s*(\d+)\s*\/\s*(\d+)\s*$/);
        const w = { max: (v.weight || {}).max || 100 };
        if (m && +m[1] <= +m[2] && +m[2] <= w.max) v.weight = { ...w, lower: +m[1], upper: +m[2] }; else if (!String(x).trim()) { if (w.max === 100) delete v.weight; else v.weight = w; }
      }, { ph: '例如 100 / 140（預設 1 / 最大值）', rerender: true }))),
    v.on && proto === 'glbp' && h('div', { class: 'acl-h' }, h('span', { text: '權重的追蹤 (weighting track)' }), h('em', { text: '物件 Down 時扣權重；掉到 lower 以下這台就不再轉送，交給別台' })),
    v.on && proto === 'glbp' && (v.wtrack || []).map((t, n) => h('div', { class: 'trow c-wtrk' },
      sel(ctx, () => String(t.obj), (x) => { t.obj = +x; }, objs.map((o) => [o, `track ${o}：${trackText(dev, dev.track[o])}`]).concat(objs.includes(String(t.obj)) ? [] : [[String(t.obj), `track ${t.obj}（不存在）`]])),
      inp(ctx, () => (t.dec != null ? String(t.dec) : ''), (x) => { if (x === '' || +x === 10) delete t.dec; else t.dec = +x; }, { ph: '扣 10', check: isNum(1, 254) }),
      del(() => { v.wtrack.splice(n, 1); if (!v.wtrack.length) delete v.wtrack; ctx.commit(true); }))),
    v.on && proto === 'glbp' && objs.length > 0 && h('div', { class: 'addrow' }, button('加入權重的追蹤', { ic: 'plus', small: true, onclick: () => { (v.wtrack ||= []).push({ obj: +objs[0] }); ctx.commit(true); } })),
    v.on && h('div', { class: 'acl-h' }, h('span', { text: '追蹤 (track)' }), h('em', { text: '追蹤的物件 Down 時扣掉優先權，讓別台接手' })),
    v.on && (v.track || []).map((t, n) => h('div', { class: 'trow c-trk' },
      sel(ctx, () => String(t.obj), (x) => { t.obj = +x; }, objs.map((o) => [o, `track ${o}：${trackText(dev, dev.track[o])}`]).concat(objs.includes(String(t.obj)) ? [] : [[String(t.obj), `track ${t.obj}（不存在）`]])),
      t.shut ? h('span', { class: 'muted', text: 'Down 就整組停下來（shutdown）' }) : inp(ctx, () => (t.dec != null ? String(t.dec) : ''), (x) => { if (x === '' || +x === FHRP_DEC) delete t.dec; else t.dec = +x; }, { ph: '扣 10', check: isNum(1, 255) }),
      del(() => { v.track.splice(n, 1); if (!v.track.length) delete v.track; ctx.commit(true); }))),
    v.on && h('div', { class: 'addrow' }, objs.length
      ? button('加入追蹤', { ic: 'plus', small: true, onclick: () => { (v.track ||= []).push({ obj: +objs[0] }); ctx.commit(true); } })
      : h('span', { class: 'muted', text: '要追蹤上游線路，先到「路由」分頁建立追蹤物件。' })),
    v.on && ctx.live(() => {
      const s = i.rt.vrrp;
      if (!s) return null;
      const who = proto === 'hsrp' ? ['Active', 'Standby'] : proto === 'glbp' ? ['AVG', 'Standby AVG'] : ['Master', 'Backup'];
      const pri = s.dec && s.dec.total ? `優先權 ${s.prio}（設定 ${s.cfgPrio}，追蹤的物件 Down 扣了 ${s.dec.total}）` : '';
      const out = [];
      if (s.state === 'master') out.push(note('ok', `${who[0]}：目前由這台回應虛擬 IP${s.peers ? '' : '（沒有看到同一組的其他成員）'}${pri ? '。' + pri : ''}`));
      else if (s.state === 'backup' && s.wait > 0) out.push(note('warn', `${who[1]}：聽不到 ${who[0]}，再 ${Math.ceil(s.wait)} 秒接手。這段時間沒有人回應虛擬 IP。`));
      else if (s.state === 'backup') out.push(note('muted', `${who[1]}：待命中，${who[0]} 故障約 ${Math.round((s.hold || fhrpTimers(v).hold) * 10) / 10} 秒後接手${s.learned ? '（計時器是從對方的 Hello 學來的）' : ''}${pri ? '。' + pri : ''}`));
      else out.push(note('warn', s.why));
      if (proto === 'glbp' && s.glbp) {
        const G = (state.rt.glbp || {})[s.glbp] || { fwds: [] }, me = dev.id + '/' + i.id;
        const mine = G.fwds.filter((f) => f.owner === me);
        out.push(note(mine.length ? 'ok' : 'muted', mine.length ? `AVF：負責轉送 ${mine.map((f) => `${f.mac}（第 ${f.n} 號）`).join('、')}；AVG 會把這些虛擬 MAC 輪流交給來問 ARP 的主機` : '這台現在沒有負責任何虛擬 MAC'));
        for (const f of G.fwds.filter((x) => !x.owner)) out.push(note('warn', `${f.mac} 的 AVF 失聯，${Math.ceil(f.wait)} 秒後由其他 AVF 接手`));
        const w = s.weight;
        if (w) out.push(note(w.low ? 'warn' : 'muted', `權重 ${w.w}（最大 ${w.max}${w.down.length ? `，追蹤的物件 Down 扣了 ${w.down.reduce((a, x) => a + x.dec, 0)}` : ''}）；門檻 lower ${w.lower}、upper ${w.upper}${w.low ? '：低於 lower，這台的虛擬 MAC 交給別的 AVF 轉送' : ''}`));
      }
      if (s.state === 'master' && s.dec && s.dec.total && s.peers) {
        const peers = (s.members || []).map(([d, id]) => { const x = state.devices[d], j = x && x.ifaces.find((y) => y.id === id); return j && j.rt && j.rt.vrrp ? { x, r: j.rt.vrrp } : null; }).filter(Boolean);
        const higher = peers.filter((p) => p.r.prio > s.prio);
        if (higher.length && higher.every((p) => !p.r.pre)) out.push(note('warn', `優先權已經降到 ${s.prio}，比 ${higher.map((p) => p.x.name).join('、')} 低，但對方沒有設定 preempt，不會把轉送權搶過去。`));
      }
      const nm = (p) => `${state.devices[p.dev] ? state.devices[p.dev].name : p.dev}（${fmtIp(p.ip)}）`;
      for (const p of s.badAuth || []) out.push(note('warn', `${nm(p)} 的驗證和這台不一樣：它的 Hello 被丟掉，等於聽不到對方，兩台都在回應虛擬 IP。兩台的驗證方式和字串要完全一樣（大小寫也算）。`));
      for (const p of s.badTimer || []) out.push(note('warn', `${nm(p)} 的通告間隔是 ${p.adv} 秒，和這台不一樣：它的通告被丟掉，兩台都當 Master。把間隔設成一樣，或開 timers learn。`));
      if (s.auth && s.auth.bad) out.push(note('warn', `key chain ${s.auth.chain} 不存在，或裡面沒有 key-string：對方的 Hello 全部驗證失敗。`));
      if (s.odd) out.push(note('warn', `同一個網段上的 ${state.devices[s.odd.dev] ? state.devices[s.odd.dev].name : s.odd.dev} 用的是 ${s.odd.proto.toUpperCase()} 群組 ${s.odd.grp}：協定或群組號碼不同，兩台不會協調，會同時回應虛擬 IP。`));
      return out;
    }));
}

/** 路由分頁：追蹤物件與 IP SLA */
export function trackCard(ctx) {
  const { dev, state } = ctx;
  const ifs = l3Ifs(dev);
  const slas = Object.entries(dev.sla || {}), objs = Object.entries(dev.track || {});
  return h('div', { class: 'card' }, cardHead('物件追蹤與 IP SLA'),
    note('muted', 'IP SLA 定期從路由器送 ping 到某個目標（例如 ISP 那一端或 8.8.8.8）。追蹤物件把介面或 IP SLA 的結果變成 Up / Down，給靜態路由（Down 就撤掉）和 VRRP / HSRP（Down 就扣優先權）使用。'),
    h('div', { class: 'acl-h' }, h('span', { text: 'IP SLA 探測（icmp-echo）' }), h('em', { text: '網路變了要等下一次探測才知道' })),
    slas.map(([n, op]) => h('div', { class: 'sub sla' },
      h('div', { class: 'card-h' }, h('b', { class: 'mono', text: `ip sla ${n}` }), ctx.live(() => slaBadge(state, dev, n, op)), del(() => { delete dev.sla[n]; if (!Object.keys(dev.sla).length) delete dev.sla; ctx.commit(true); })),
      grid2(
        field('目標 IP', inp(ctx, ...bind(op, 'dst'), { ph: '例如 203.0.113.1', check: isIp })),
        field('來源介面', sel(ctx, () => op.src || '', (x) => { op.src = x; delete op.srcIp; }, [['', '依路由表'], ...ifs.map((i) => [i.id, i.label])])),
        field('頻率（秒）', inp(ctx, () => String(+op.freq || SLA_FREQ), (x) => { op.freq = +x || SLA_FREQ; }, { ph: '60', check: isNum(1, 604800) }))),
      h('div', { class: 'toggles' }, toggle(ctx, () => !!op.sched, (on) => { op.sched = on; if (on) op.life = 'forever'; }, '開始探測（ip sla schedule … life forever start-time now）')))),
    h('div', { class: 'addrow' }, button('新增 IP SLA', { ic: 'plus', small: true, onclick: () => { (dev.sla ||= {})[nextNo(dev.sla)] = { dst: '', src: '', freq: SLA_FREQ, sched: false }; ctx.commit(true); } })),
    h('div', { class: 'acl-h' }, h('span', { text: '追蹤物件 (track)' }), h('em', { text: '靜態路由與 VRRP / HSRP 用編號參考' })),
    objs.map(([n, t]) => h('div', { class: 'trow c-trkobj' },
      h('b', { class: 'mono', text: `track ${n}` }),
      t.type === 'route' ? h('span', { class: 'muted', text: '路由' }) : sel(ctx, () => t.type, (x) => { if (x === 'sla') { delete t.iface; t.type = 'sla'; t.sla = +(Object.keys(dev.sla || {})[0] || 1); } else { delete t.sla; t.type = 'iface'; t.iface = (ifs[0] || {}).id; } }, [['iface', '介面線路'], ['sla', 'IP SLA']], { rerender: true }),
      t.type === 'route' ? h('span', { class: 'mono', text: `${fmtIp(t.net)}/${t.bits}`, title: 'CLI 設定的 track … ip route … reachability：路由表裡有這一條就是 Up' }) : t.type === 'sla'
        ? sel(ctx, () => String(t.sla), (x) => { t.sla = +x; }, Object.keys(dev.sla || {}).map((k) => [k, `ip sla ${k}`]).concat((dev.sla || {})[t.sla] ? [] : [[String(t.sla), `ip sla ${t.sla}（不存在）`]]))
        : sel(ctx, () => t.iface, (x) => { t.iface = x; }, ifs.map((i) => [i.id, i.label])),
      ctx.live(() => { const u = trackUp(state, dev, n); return h('span', { title: u.why || '' }, badge(u.up ? 'on' : 'warn', u.up ? 'Up' : 'Down')); }),
      del(() => { delete dev.track[n]; if (!Object.keys(dev.track).length) delete dev.track; ctx.commit(true); }))),
    objs.length ? ctx.live(() => {
      const used = objs.map(([n]) => [n, trackUsers(dev, n)]).filter(([, u]) => u.length);
      return used.length ? note('muted', used.map(([n, u]) => `track ${n} 給 ${u.join('、')} 使用`).join('；')) : note('warn', '追蹤物件還沒有被使用：在靜態路由的「追蹤」欄填物件編號，或在介面的 VRRP / HSRP 加入追蹤。');
    }) : null,
    h('div', { class: 'addrow' }, button('新增追蹤物件', { ic: 'plus', small: true, onclick: () => {
      const n = nextNo(dev.track), sl = Object.keys(dev.sla || {});
      (dev.track ||= {})[n] = sl.length ? { type: 'sla', sla: +sl[0] } : { type: 'iface', iface: (ifs[0] || {}).id };
      ctx.commit(true);
    } })));
}

function slaBadge(state, dev, n, op) {
  if (!op.sched) return badge('', '尚未開始');
  const r = ((state.dyn && state.dyn.sla) || {})[slaKey(dev, n)];
  if (!r) return badge('', '等待探測');
  const nextIn = Math.max(0, Math.ceil(r.last + (+op.freq || SLA_FREQ) - state.clock));
  return h('span', { title: `成功 ${r.okN} 次、失敗 ${r.failN} 次；${nextIn} 秒後下一次探測` }, badge(r.ok ? 'on' : 'warn', r.ok ? `OK ${r.rtt} ms` : r.code));
}

/** 靜態路由的「追蹤」欄 */
export function routeTrackInput(ctx, r) {
  return inp(ctx, () => (r.track != null ? String(r.track) : ''), (x) => { if (x === '') delete r.track; else r.track = +x; }, { ph: '—', check: isNum(1, 1000) });
}
export const fmt = fmtIp;
