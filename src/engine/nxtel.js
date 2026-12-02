// NX-OS 的 model-driven telemetry（dial-out）：交換器照訂閱的間隔，主動把資料用 gRPC 推給收集器（Nexus Dashboard）。
//
//   feature telemetry
//   telemetry
//     destination-profile
//       use-vrf management                     ← 用哪個 VRF 送；沒有設就是 default（正式的網路，不是 mgmt0）
//     destination-group 1
//       ip address 10.99.0.50 port 57500 protocol gRPC encoding GPB
//     sensor-group 1
//       data-source DME
//       path sys/intf depth unbounded
//     subscription 1
//       dst-grp 1
//       snsr-grp 1 sample-interval 30000
//
// d.tel = { vrf, dests: { id: { list: [{ ip, port, proto, enc }], vrf } }, sensors: { id: { src, paths: [{ path, depth }] } }, subs: { id: { dst: [id], snsr: [{ id, ms }] } } }
// 傳送是否成功由 telSessions 算：訂閱要同時有目的群組（有位址）與感測群組（有路徑），再用 TCP 真的連一次收集器。
import { parseIp } from './ip.js';
import { transact } from './sim.js';
import { isNexus } from './mtu.js';
import { CATALOG } from './model.js';

export const TEL_PROMPT = { tel: '(config-telemetry)#', teldp: '(conf-tm-dest-profile)#', teldst: '(conf-tm-dest)#', telsg: '(conf-tm-sensor)#', telsub: '(conf-tm-sub)#' };
export const TEL_HELP = {
  tel: ['destination-profile', 'destination-group <id>', 'sensor-group <id>', 'subscription <id>', 'exit'],
  teldp: ['use-vrf <VRF>', 'exit'],
  teldst: ['ip address <IP> port <埠> protocol gRPC encoding GPB', 'use-vrf <VRF>', 'exit'],
  telsg: ['data-source DME', 'path <路徑> [depth unbounded]', 'exit'],
  telsub: ['dst-grp <id>', 'snsr-grp <id> sample-interval <毫秒>', 'exit'],
};
export const TEL_UP = { teldp: ['tel', () => null], teldst: ['tel', () => null], telsg: ['tel', () => null], telsub: ['tel', () => null] };
const ID_RX = /^\d{1,10}$/;
const PROTOS = { grpc: 'gRPC', http: 'HTTP', udp: 'UDP', 'grpc-dialin': 'gRPC' };
const ENCS = { gpb: 'GPB', 'gpb-compact': 'GPB-compact', json: 'JSON' };

const tel = (d) => (d.tel ||= { vrf: '', dests: {}, sensors: {}, subs: {} });

export function telCommands({ dev, err, S, enter }) {
  const on = () => !!((dev().features || {}).telemetry);
  const need = () => err('% Invalid command at \'^\' marker.（先啟用 feature telemetry）');
  const grp = (kind, id) => {
    if (!ID_RX.test(id)) return err(`用法：${kind} <1-4095>`);
    return null;
  };
  return {
    config: [
      ['feature telemetry', () => { if (!isNexus(dev())) return err('% Invalid input detected：feature 是 NX-OS 的指令（Nexus）'); (dev().features ||= {}).telemetry = true; return undefined; }],
      ['no feature telemetry', () => { if (dev().features) delete dev().features.telemetry; delete dev().tel; return '（feature telemetry 關掉了：telemetry 底下的設定一起被清掉）'; }],
      ['telemetry', () => { if (!isNexus(dev())) return err('% Invalid input detected'); if (!on()) return need(); tel(dev()); enter('tel', null); return undefined; }],
      ['no telemetry', () => { delete dev().tel; return undefined; }],
    ],
    sub: {
      tel: [
        ['destination-profile', () => { enter('teldp', null); return undefined; }],
        ['no destination-profile', () => { tel(dev()).vrf = ''; return undefined; }],
        ['destination-group <id>', ([id]) => { const e = grp('destination-group', id); if (e) return e; tel(dev()).dests[id] ||= { list: [], vrf: '' }; enter('teldst', id); return undefined; }],
        ['no destination-group <id>', ([id]) => { delete tel(dev()).dests[id]; return undefined; }],
        ['sensor-group <id>', ([id]) => { const e = grp('sensor-group', id); if (e) return e; tel(dev()).sensors[id] ||= { src: '', paths: [] }; enter('telsg', id); return undefined; }],
        ['no sensor-group <id>', ([id]) => { delete tel(dev()).sensors[id]; return undefined; }],
        ['subscription <id>', ([id]) => { const e = grp('subscription', id); if (e) return e; tel(dev()).subs[id] ||= { dst: [], snsr: [] }; enter('telsub', id); return undefined; }],
        ['no subscription <id>', ([id]) => { delete tel(dev()).subs[id]; return undefined; }],
      ],
      teldp: [
        ['use-vrf <vrf>', ([v]) => { tel(dev()).vrf = v === 'default' ? '' : v; return v === 'default' || v === 'management' || (dev().vrfs || {})[v] ? undefined : `（VRF ${v} 還不存在）`; }],
        ['no use-vrf [...]', () => { tel(dev()).vrf = ''; return undefined; }],
      ],
      teldst: [
        ['ip address <ip> port <port> [...]', ([ip, port, rest]) => {
          const a = parseIp(ip);
          const m = /^protocol\s+(\S+)\s+encoding\s+(\S+)$/i.exec(String(rest || '').trim());
          if (a == null || !/^\d+$/.test(port) || +port < 1 || +port > 65535 || !m) return err('用法：ip address <IP> port <1-65535> protocol gRPC encoding GPB');
          const proto = PROTOS[m[1].toLowerCase()], enc = ENCS[m[2].toLowerCase()];
          if (!proto) return err('% protocol 只能是 gRPC、HTTP 或 UDP');
          if (!enc) return err('% encoding 只能是 GPB、GPB-compact 或 JSON');
          if (proto === 'gRPC' && enc === 'JSON') return err('% gRPC 的 encoding 要用 GPB 或 GPB-compact');
          const g = tel(dev()).dests[S.cur];
          const k = g.list.findIndex((x) => x.ip === ip && x.port === +port);
          const e = { ip, port: +port, proto, enc };
          if (k >= 0) g.list[k] = e; else g.list.push(e);
          return undefined;
        }],
        ['no ip address <ip> [...]', ([ip]) => { const g = tel(dev()).dests[S.cur]; g.list = g.list.filter((x) => x.ip !== ip); return undefined; }],
        ['use-vrf <vrf>', ([v]) => { tel(dev()).dests[S.cur].vrf = v === 'default' ? '' : v; return undefined; }],
        ['no use-vrf [...]', () => { tel(dev()).dests[S.cur].vrf = ''; return undefined; }],
      ],
      telsg: [
        ['data-source <src>', ([src]) => { const v = String(src).toUpperCase(); if (!['DME', 'NX-API', 'YANG', 'NATIVE'].includes(v)) return err('用法：data-source DME | NX-API | YANG | NATIVE'); tel(dev()).sensors[S.cur].src = v; return undefined; }],
        ['path <p> [...]', ([p, rest]) => {
          const g = tel(dev()).sensors[S.cur];
          const depth = (/depth\s+(\S+)/i.exec(rest || '') || [])[1] || '0';
          if (!/^(unbounded|\d+)$/i.test(depth)) return err('用法：path <路徑> [depth unbounded | 0-…]');
          const k = g.paths.findIndex((x) => x.path === p);
          if (k >= 0) g.paths[k].depth = depth; else g.paths.push({ path: p, depth });
          return undefined;
        }],
        ['no path <p> [...]', ([p]) => { const g = tel(dev()).sensors[S.cur]; g.paths = g.paths.filter((x) => x.path !== p); return undefined; }],
      ],
      telsub: [
        ['dst-grp <id>', ([id]) => { const s = tel(dev()).subs[S.cur]; if (!s.dst.includes(id)) s.dst.push(id); return tel(dev()).dests[id] ? undefined : `（destination-group ${id} 還不存在）`; }],
        ['no dst-grp <id>', ([id]) => { const s = tel(dev()).subs[S.cur]; s.dst = s.dst.filter((x) => x !== id); return undefined; }],
        ['snsr-grp <id> [...]', ([id, rest]) => {
          const m = /^sample-interval\s+(\d+)$/i.exec(String(rest || '').trim());
          if (rest && !m) return err('用法：snsr-grp <id> sample-interval <毫秒>（0 是有變動才送）');
          const s = tel(dev()).subs[S.cur], ms = m ? +m[1] : 0;
          const k = s.snsr.findIndex((x) => x.id === id);
          if (k >= 0) s.snsr[k].ms = ms; else s.snsr.push({ id, ms });
          return tel(dev()).sensors[id] ? undefined : `（sensor-group ${id} 還不存在）`;
        }],
        ['no snsr-grp <id> [...]', ([id]) => { const s = tel(dev()).subs[S.cur]; s.snsr = s.snsr.filter((x) => x.id !== id); return undefined; }],
      ],
    },
  };
}

/** running-config 的 telemetry 區塊 */
export function telLines(d) {
  const t = d.tel;
  if (!t || !(d.features || {}).telemetry) return [];
  const o = ['telemetry'];
  if (t.vrf) o.push('  destination-profile', `    use-vrf ${t.vrf}`);
  const ids = (obj) => Object.keys(obj).sort((a, b) => +a - +b);
  for (const id of ids(t.dests)) { const g = t.dests[id]; o.push(`  destination-group ${id}`, ...g.list.map((x) => `    ip address ${x.ip} port ${x.port} protocol ${x.proto} encoding ${x.enc}`), ...(g.vrf ? [`    use-vrf ${g.vrf}`] : [])); }
  for (const id of ids(t.sensors)) { const g = t.sensors[id]; o.push(`  sensor-group ${id}`, ...(g.src ? [`    data-source ${g.src}`] : []), ...g.paths.map((x) => `    path ${x.path}${x.depth && x.depth !== '0' ? ` depth ${x.depth}` : ''}`)); }
  for (const id of ids(t.subs)) { const s = t.subs[id]; o.push(`  subscription ${id}`, ...s.dst.map((x) => `    dst-grp ${x}`), ...s.snsr.map((x) => `    snsr-grp ${x.id} sample-interval ${x.ms}`)); }
  return [...o, '!'];
}

/**
 * 這台交換器現在送遙測資料的每一條連線（show telemetry transport）：
 * [{ sid, ip, port, proto, enc, vrf, status: 'Connected' | 'Transient Failure' | 'Idle', why, to（收到的那台設備）, paths }]
 */
export function telSessions(state, d) {
  const t = d.tel;
  if (!t || !(d.features || {}).telemetry) return [];
  const out = [];
  const seen = new Map();
  for (const sid of Object.keys(t.subs).sort((a, b) => +a - +b)) {
    const s = t.subs[sid];
    const sensors = s.snsr.map((x) => t.sensors[x.id]).filter(Boolean);
    const paths = sensors.flatMap((g) => g.paths.map((p) => p.path));
    for (const gid of s.dst) {
      const g = t.dests[gid];
      if (!g) continue;
      for (const x of g.list) {
        const key = `${x.ip}:${x.port}`;
        if (seen.has(key)) { seen.get(key).paths.push(...paths); continue; }
        const vrf = g.vrf || t.vrf || '';
        const e = { sid: out.length, ip: x.ip, port: x.port, proto: x.proto, enc: x.enc, vrf: vrf || 'default', status: 'Idle', why: '', to: null, paths: [...paths], ms: Math.min(...s.snsr.map((y) => y.ms || 0).filter((v) => v > 0), Infinity) };
        seen.set(key, e);
        out.push(e);
        if (!paths.length) { e.why = s.snsr.length ? `subscription ${sid} 的 sensor-group 沒有任何 path（或還不存在）：沒有資料要送` : `subscription ${sid} 沒有 snsr-grp：沒有資料要送`; continue; }
        if (x.proto !== 'gRPC') { e.status = 'Transient Failure'; e.why = `protocol 是 ${x.proto}：Nexus Dashboard 只收 gRPC（encoding GPB）`; continue; }
        const r = transact(state, d.id, { proto: 'tcp', dst: parseIp(x.ip), dport: x.port, quiet: true, ...(vrf ? { vrf } : {}) });
        if (!r.ok) { e.status = 'Transient Failure'; e.why = `從 VRF ${vrf || 'default'} 連不到 ${x.ip}:${x.port}：${r.reason}`; continue; }
        const c = state.devices[r.responder];
        if (!c || !(CATALOG[c.model] || {}).nd) { e.status = 'Transient Failure'; e.why = `${x.ip}:${x.port} 有回應，但 ${c ? c.name : '對方'} 不是遙測的收集器`; continue; }
        e.status = 'Connected'; e.to = c.id;
      }
    }
  }
  for (const e of out) if (e.ms === Infinity) e.ms = 0;
  return out;
}

/** show telemetry transport */
export function showTelTransport(state, d, detail, which) {
  if (!(d.features || {}).telemetry) return ['% Invalid command at \'^\' marker.（feature telemetry 沒有開）'];
  const ss = telSessions(state, d).filter((e) => which == null || e.sid === +which);
  if (!ss.length) return which != null ? [`% Session ${which} does not exist`] : ['（沒有任何連線：subscription 要同時有 dst-grp 與 snsr-grp）'];
  if (!detail) {
    return ['Session Id      IP Address      Port       Encoding   Transport  Status', '-'.repeat(83),
      ...ss.map((e) => `${String(e.sid).padEnd(16)}${e.ip.padEnd(16)}${String(e.port).padEnd(11)}${e.enc.padEnd(11)}${e.proto.padEnd(11)}${e.status}`),
      ...ss.filter((e) => e.why).map((e) => `（Session ${e.sid}：${e.why}）`)];
  }
  const o = [];
  for (const e of ss) {
    const up = e.status === 'Connected';
    o.push(`Session Id:               ${e.sid}`, `Transmitted Bytes:        ${up ? '18.42 MB' : '0 B'}`, `Dropped Bytes:            0 B`, `Peak Transmission Rate:   ${up ? '612 kB/s' : '0 B/s'}`,
      `Status:                   ${e.status}`, `Last Connected:           ${up ? 'Tue Dec 02 08:00:12.415 UTC' : 'Never'}`, `Tx Error Count:           ${up ? 0 : 12}`,
      ...(up ? [] : [`Last Tx Error:            ${e.status === 'Idle' ? 'none (nothing to send)' : 'Connection refused / timed out'}`]),
      'Destination Profile:', `  Use-vrf:                ${e.vrf}`, `  Encoding:               ${e.enc}`, `  Transport Protocol:     ${e.proto}`, `  Destination:            ${e.ip}:${e.port}`,
      ...(e.why ? [`（${e.why}）`] : []), '');
  }
  return o;
}

/** show telemetry data collector brief */
export function showTelCollector(state, d) {
  if (!(d.features || {}).telemetry) return ['% Invalid command at \'^\' marker.（feature telemetry 沒有開）'];
  const ss = telSessions(state, d), up = ss.filter((e) => e.status === 'Connected');
  const n = up.reduce((a, e) => a + e.paths.length, 0);
  return ['----------------------------------------------------------------------', 'Collector Type      Successful Collections   Failed Collections', '----------------------------------------------------------------------',
    `DME                 ${String(n * 120).padEnd(25)}${ss.length - up.length ? 0 : 0}`];
}

/** 這台交換器有沒有把遙測資料送到 nd 這台 Nexus Dashboard */
export const telTo = (state, d, ndId) => telSessions(state, d).some((e) => e.status === 'Connected' && e.to === ndId);

