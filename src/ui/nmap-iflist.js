// nmap --iflist（output.cc 的 print_iflist）：libdnet 在 Linux 上看到的介面與路由，排成兩個 NmapOutputTable。
// 介面：intf_loop 照 /proc/net/dev 的順序（ifindex），每張一行主要的 IPv4 位址（SIOCGIFADDR，沒有就是 (none)/0），
// 再一行一行 /proc/net/if_inet6 裡這張網路卡的 IPv6 位址（照核心雜湊表的順序）。
// 路由：route_loop 先讀 /proc/net/route（只有 main 表），再讀 /proc/net/ipv6_route（main 與 local 表都有），
// getsysroutes 照位址族、前綴長度（長的在前）、metric 排（一樣的照原本的順序）。資料跟這台的 ip addr、ip route 一樣
import { fmtIp } from '../engine/ip.js';
import { fmtIp6, net6 } from '../engine/ip6.js';
import { ipMtu } from '../engine/mtu.js';
import { addrs6 } from '../engine/sim6.js';
import { noiseBytes } from './nmap-srv.js';

/** /proc/net/if_inet6 的順序：inet6_addr_hash = hash_32(net_hash_mix ^ ipv6_addr_hash(位址), 8)，一個一個桶子印，同一個桶子新加的在前 */
function inet6Bucket(mix, ip) {
  const b = [];
  for (let k = 15; k >= 0; k--) b.push(Number((ip >> BigInt(k * 8)) & 0xffn));
  let h = 0;
  for (let w = 0; w < 4; w++) h ^= b[4 * w] | (b[4 * w + 1] << 8) | (b[4 * w + 2] << 16) | (b[4 * w + 3] << 24); // ipv6_addr_hash：四個 32 位元的字（小端）互斥或
  return Math.imul((mix ^ h) >>> 0, 0x61c88647) >>> 24; // hash_32(…, IN6_ADDR_HSIZE_SHIFT = 8)
}

/** 這台主機 libdnet 看到的網路卡（跟 ip addr 的一樣：lo、每張網路卡、docker0 與容器的 veth） */
function interfaces(state, dev) {
  // net->hash_mix：開機的時候取的亂數，每台固定一個
  const mix = [...noiseBytes(`${dev.id}/hash_mix`, 4)].reduce((a, c) => ((a << 8) | c.charCodeAt(0)) >>> 0, 0);
  const v6Order = (list) => list.map((a, k) => ({ a, k, b: inet6Bucket(mix, a.ip) })).sort((x, y) => x.b - y.b || y.k - x.k).map((x) => x.a);
  const out = [{ name: 'lo', type: 'loopback', mtu: 65536, v4: { ip: 0x7f000001, bits: 8 }, v6: [{ ip: 1n, bits: 128 }] }];
  for (const i of dev.ifaces) {
    const rt = i.rt || {}, v = rt.v6 && rt.v6.ll != null ? rt.v6 : null;
    // 加進去的順序：連結起來的時候先有 link-local，之後是 SLAAC / DHCPv6 的、最後是暫時位址
    const v6 = v ? v6Order([{ ip: v.ll, bits: 64 }, ...v.addrs.map((a) => ({ ip: a.ip, bits: a.bits })), ...(v.temps || []).map((a) => ({ ip: a.ip, bits: a.bits }))]) : [];
    out.push({ name: i.id, type: 'ethernet', mtu: ipMtu(state, dev, i), mac: String(rt.mac || '00:00:00:00:00:00').toUpperCase(), v4: rt.ip != null ? { ip: rt.ip, bits: rt.bits } : null, v6, iface: i });
  }
  if (dev.docker) {
    out.push({ name: 'docker0', type: 'ethernet', mtu: 1500, mac: '02:42:5E:9A:1C:07', v4: { ip: 0xac110001, bits: 16 }, v6: [] });
    for (const x of dev.docker.containers.filter((c) => c.state === 'running')) {
      const b0 = ((parseInt(x.id.slice(0, 2), 16) & 0xfe) | 0x02).toString(16).padStart(2, '0');
      out.push({ name: `veth${x.id.slice(1, 8)}`, type: 'ethernet', mtu: 1500, mac: `${b0}:${x.id.slice(2, 4)}:${x.id.slice(4, 6)}:1e:0b:${x.ip.split('.')[3].padStart(2, '0').slice(-2)}`.toUpperCase(), v4: null, v6: [] });
    }
  }
  return out;
}

/** /proc/net/route（main 表，單播的）與 /proc/net/ipv6_route（main 表再 local 表）的路由，照檔案裡的順序 */
function routes(dev, ifs) {
  const v4 = [], v6 = [];
  // main 表是一棵照位址排的 trie：先比位址，同一個位址的照加進去的順序；ip route 沒有寫 metric 的就是 0
  for (const i of dev.ifaces) if (i.rt && i.rt.ip != null && i.rt.gw != null) v4.push({ key: 0, bits: 0, dev: i.id, metric: 0, gw: fmtIp(i.rt.gw) });
  for (const i of dev.ifaces) {
    if (!i.rt || i.rt.ip == null) continue;
    const net = (i.rt.ip & (i.rt.bits ? 0xffffffff << (32 - i.rt.bits) : 0)) >>> 0;
    v4.push({ key: net, bits: i.rt.bits, dev: i.id, metric: 0 });
  }
  if (dev.docker) v4.push({ key: 0xac110000, bits: 16, dev: 'docker0', metric: 0 });
  for (const r of ((dev.rt || {}).routes || []).filter((x) => x.type === 'S' && x.bits > 0 && !x.bad && x.iface && x.via != null)) v4.push({ key: r.net >>> 0, bits: r.bits, dev: r.iface.id, metric: 0, gw: fmtIp(r.via) });
  v4.sort((a, b) => a.key - b.key);
  for (const r of v4) r.dst = `${fmtIp(r.key)}/${r.bits}`;
  // IPv6 的 main 表（跟 ip -6 route 一樣）與 local 表（自己的每個位址 /128、每張網路卡的 ff00::/8 群播）；fib6 的樹照位址排
  const main = [{ ip: 1n, bits: 128, dev: 'lo', metric: 256 }], local = [{ ip: 1n, bits: 128, dev: 'lo', metric: 0 }], mcast = [];
  for (const x of ifs) {
    const i = x.iface, v = i && i.rt && i.rt.v6 && i.rt.v6.ll != null ? i.rt.v6 : null;
    if (!v) continue;
    for (const a of v.addrs) if (a.bits < 128) main.push({ ip: net6(a.ip, a.bits), bits: a.bits, dev: i.id, metric: a.src === 'slaac' ? 100 : 256 });
    main.push({ ip: 0xfe80n << 112n, bits: 64, dev: i.id, metric: 1024 });
    if (v.gw != null) main.push({ ip: 0n, bits: 0, dev: i.id, metric: 100, gw: fmtIp6(v.gw) });
    for (const a of [...addrs6(v), { ip: v.ll }]) local.push({ ip: a.ip, bits: 128, dev: i.id, metric: 0 });
    mcast.push({ ip: 0xffn << 120n, bits: 8, dev: i.id, metric: 256 });
  }
  const byAddr = (a, b) => (a.ip < b.ip ? -1 : a.ip > b.ip ? 1 : 0);
  v6.push(...main.sort(byAddr), ...[...local, ...mcast].sort(byAddr));
  for (const r of v6) r.dst = `${fmtIp6(r.ip)}/${r.bits}`;
  return [...v4.map((r) => ({ ...r, v6: false })), ...v6.map((r) => ({ ...r, v6: true }))];
}

/** print_iflist 的兩個表格（rows 交給 printableTable）；路由的網路卡要找得到同一個位址族的介面，找不到的拿掉 */
export function iflistTables(state, dev) {
  const ifs = interfaces(state, dev);
  const irows = [['DEV', '(SHORT)', 'IP/MASK', 'TYPE', 'UP', 'MTU', 'MAC']];
  const fams = new Map();
  for (const x of ifs) {
    const addrs = [x.v4 ? `${fmtIp(x.v4.ip)}/${x.v4.bits}` : '(none)/0', ...x.v6.map((a) => `${fmtIp6(a.ip)}/${a.bits}`)];
    fams.set(x.name, { v4: !!x.v4, v6: x.v6.length > 0 });
    for (const a of addrs) irows.push([x.name, `(${x.name})`, a, x.type, 'up', String(x.mtu), x.type === 'ethernet' ? x.mac : '']);
  }
  // qsort 的 routecmp：AF_INET 在 AF_INET6 前面、前綴長的在前、metric 小的在前，其他照原本的順序
  const rts = routes(dev, ifs).filter((r) => fams.get(r.dev) && fams.get(r.dev)[r.v6 ? 'v6' : 'v4']);
  rts.sort((a, b) => a.v6 - b.v6 || b.bits - a.bits || a.metric - b.metric);
  const rrows = [['DST/MASK', 'DEV', 'METRIC', 'GATEWAY'], ...rts.map((r) => [r.dst, r.dev, String(r.metric), r.gw || ''])];
  return { irows, rrows };
}
