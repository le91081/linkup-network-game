// 伺服器上 RDMA 網路卡（Mellanox / NVIDIA ConnectX）的指令：
//   ibdev2netdev、rdma link、rdma statistic、mlnx_qos、cma_roce_tos、ib_write_bw，以及 ECN 的 sysfs 開關
// 設定存在每一張網路卡的 iface.roce（格式見 engine/roce.js）
import { parseIp, fmtIp } from '../engine/ip.js';
import { transact } from '../engine/sim.js';
import { ROCE_DEFAULT, hostRoce, hostPrio, rdmaNics, mlxName, nicCounters, roceRun, roceCounters } from '../engine/roce.js';

export const RDMA_CMDS = new Set(['ibdev2netdev', 'rdma', 'mlnx_qos', 'cma_roce_tos', 'ib_write_bw', 'ib_send_bw', 'ibv_devinfo', 'show_gids']);
/** 這一行是不是在讀寫 ECN 的 sysfs（cat …/ecn/… 或 echo 1 | sudo tee …/ecn/…） */
export const isEcnSysfs = (line) => /\/sys\/class\/net\/\S+\/ecn\/roce_(np|rp)\/enable\/\d/.test(line);
export const RDMA_HELP = [
  '  ibdev2netdev            RDMA 的裝置（mlx5_0…）對應到哪一張網路卡；rdma link 看連線狀態',
  '  mlnx_qos -i rdma1       這張網路卡的 trust（pcp / dscp）與 PFC；sudo mlnx_qos -i rdma1 --trust dscp --pfc 0,0,0,1,0,0,0,0',
  '  cma_roce_tos -d mlx5_0  RoCE 封包的 ToS（DSCP 26 + ECT 是 106）；sudo cma_roce_tos -d mlx5_0 -t 106',
  '  rdma statistic show     RoCE 的計數器：CNP、out_of_sequence（掉封包之後的重傳）',
  '  ib_write_bw -d mlx5_0 <IP> --report_gbits   量 RDMA 的傳輸速率（和正在跑的訓練流量一起搶）',
];
const nicOf = (dev, name) => rdmaNics(dev).find((i) => i.id === name) || null;
const byMlx = (dev, name) => rdmaNics(dev).find((i) => mlxName(dev, i.id) === name) || null;
const set = (i, patch) => { i.roce = { ...ROCE_DEFAULT, ...(i.roce || {}), ...patch }; };
const n0 = (v) => Math.round(v || 0);

/** 回傳 true 表示這一行處理掉了。設定有變就呼叫 commit() */
export function rdmaCmd(app, dev, c, args, sudo, line, print, commit) {
  const st = app.state, nics = rdmaNics(dev);
  if (!nics.length) {
    print(`${c}: command not found`, 'warn');
    print('  ↳ 這台電腦沒有支援 RDMA 的網路卡（GPU 伺服器的後端埠 rdma1 – rdma4 才有）', 'hint');
    return true;
  }
  const up = (i) => !!(i.rt && i.rt.link);
  // ── ECN（DCQCN）的開關在 sysfs
  if (isEcnSysfs(line)) {
    const m = line.match(/\/sys\/class\/net\/(\S+?)\/ecn\/roce_(np|rp)\/enable\/(\d)/), i = m && nicOf(dev, m[1]);
    if (!i) { print(`cat: ${m ? m[0] : line}: No such file or directory`, 'bad'); return true; }
    const w = line.match(/^(?:sudo\s+)?(?:sh\s+-c\s+['"])?echo\s+([01])\s*(?:\||>)/);
    if (!w) { print(hostRoce(dev, i.id).ecn ? '1' : '0', 'pre'); return true; }
    if (!sudo && !/\bsudo\b/.test(line)) { print(`tee: ${m[0]}: Permission denied`, 'bad'); print('  ↳ 寫 sysfs 要 root：echo ' + w[1] + ' | sudo tee ' + m[0], 'hint'); return true; }
    set(i, { ecn: w[1] === '1' });
    print(w[1], 'pre');
    print(`  ↳ ${i.id} 的 ECN（DCQCN）${w[1] === '1' ? '打開' : '關掉'}了。roce_rp 是送端（收到 CNP 就降速）、roce_np 是收端（看到 ECN 標記就回 CNP）；這個模擬把兩個一起開關`, 'hint');
    commit();
    return true;
  }
  if (c === 'ibdev2netdev') {
    for (const i of nics) print(`${mlxName(dev, i.id)} port 1 ==> ${i.id} (${up(i) ? 'Up' : 'Down'})`, up(i) ? 'pre' : 'warn');
    return true;
  }
  if (c === 'ibv_devinfo' || c === 'show_gids') {
    for (const i of nics) {
      print(`hca_id:\t${mlxName(dev, i.id)}`, 'pre');
      print('\ttransport:\t\t\tInfiniBand (0)', 'pre'); print('\tfw_ver:\t\t\t\t28.39.1002', 'pre'); print('\tphys_port_cnt:\t\t\t1', 'pre'); print('\t\tport:\t1', 'pre');
      print(`\t\t\tstate:\t\t\t${up(i) ? 'PORT_ACTIVE (4)' : 'PORT_DOWN (1)'}`, up(i) ? 'pre' : 'warn');
      print('\t\t\tmax_mtu:\t\t4096 (5)', 'pre'); print(`\t\t\tactive_mtu:\t\t${(i.mtu || 1500) >= 4200 ? '4096 (5)' : '1024 (3)'}`, 'pre');
      print('\t\t\tlink_layer:\t\tEthernet', 'pre'); print('', 'pre');
    }
    print('  ↳ link_layer 是 Ethernet：這是 RoCE（跑在乙太網路上的 RDMA），不是 InfiniBand。active_mtu 跟著網路卡的 MTU（9000 才用得到 4096）', 'hint');
    return true;
  }
  if (c === 'rdma') {
    const sub = (args[0] || '').toLowerCase();
    if (sub === 'link' || sub === 'dev') {
      for (const i of nics) print(sub === 'dev' ? `${nics.indexOf(i)}: ${mlxName(dev, i.id)}: node_type ca fw 28.39.1002 node_guid ${guid(dev, i)} sys_image_guid ${guid(dev, i)}` : `link ${mlxName(dev, i.id)}/1 state ${up(i) ? 'ACTIVE' : 'DOWN'} physical_state ${up(i) ? 'LINK_UP' : 'DISABLED'} netdev ${i.id}`, up(i) || sub === 'dev' ? 'pre' : 'warn');
      return true;
    }
    if (sub === 'statistic' || sub === 'stat' || sub === '-s') {
      const want = args.find((a) => /^mlx5_\d+/.test(a));
      for (const i of nics) {
        if (want && !want.startsWith(mlxName(dev, i.id))) continue;
        const x = nicCounters(st, dev.id, i.id);
        print(`link ${mlxName(dev, i.id)}/1 rx_write_requests ${n0(x.rxBytes / 65536)} rx_read_requests 0 out_of_sequence ${n0(x.oos)} packet_seq_err ${n0(x.seqErr)} duplicate_request ${n0(x.oos * 0.4)} rnr_nak_retry_err 0 local_ack_timeout_err ${n0(x.seqErr * 0.01)} np_cnp_sent ${n0(x.cnpSent)} np_ecn_marked_roce_packets ${n0(x.ecnMarked)} rp_cnp_handled ${n0(x.cnpHandled)} rp_cnp_ignored 0 roce_slow_restart 0`, x.oos || x.seqErr ? 'warn' : 'pre');
      }
      const any = nics.map((i) => nicCounters(st, dev.id, i.id));
      if (any.some((x) => x.oos || x.seqErr)) print('  ↳ out_of_sequence（收端）/ packet_seq_err（送端收到 NAK）：路上掉了封包，RDMA 從掉的那一個開始整段重傳 (go-back-N)。無損的網路這兩個數字不該增加', 'hint');
      if (any.some((x) => x.cnpSent || x.cnpHandled)) print('  ↳ np_ecn_marked_roce_packets / np_cnp_sent：收到被交換器標記 ECN 的封包、回了 CNP；rp_cnp_handled：送端收到 CNP、自己降速 (DCQCN)。有在增加表示 ECN 有在運作', 'hint');
      return true;
    }
    print('Usage: rdma [ OPTIONS ] OBJECT { COMMAND | help }', 'pre'); print('where  OBJECT := { dev | link | resource | system | statistic | help }', 'pre');
    return true;
  }
  if (c === 'mlnx_qos') {
    const at = (k) => { const n = args.findIndex((a) => a === k || a.startsWith(k + '=')); return n < 0 ? null : args[n].includes('=') ? args[n].split('=')[1] : args[n + 1]; };
    const name = at('-i') || at('--interface'), i = name && nicOf(dev, name);
    if (!name) { print('Usage: mlnx_qos -i <interface> [options]', 'pre'); print('  ↳ 例如 mlnx_qos -i rdma1（看目前的設定）、sudo mlnx_qos -i rdma1 --trust dscp --pfc 0,0,0,1,0,0,0,0', 'hint'); return true; }
    if (!i) { print(`Error: Interface ${name} doesn't exist or isn't a Mellanox device`, 'bad'); print('  ↳ 這台的 RDMA 網路卡：' + nics.map((x) => x.id).join('、'), 'hint'); return true; }
    const trust = at('--trust'), pfc = at('--pfc') || at('-f');
    if (trust != null || pfc != null) {
      if (!sudo) { print('Operation not permitted', 'bad'); print('  ↳ 改網路卡的 QoS 要 root：前面加 sudo', 'hint'); return true; }
      const patch = {};
      if (trust != null) { if (!/^(pcp|dscp)$/.test(trust)) { print(`mlnx_qos: error: argument --trust: invalid choice: '${trust}' (choose from 'pcp', 'dscp')`, 'bad'); return true; } patch.trust = trust; }
      if (pfc != null) {
        const v = pfc.split(',');
        if (v.length !== 8 || v.some((x) => x !== '0' && x !== '1')) { print('mlnx_qos: error: --pfc 要八個 0 或 1，用逗號分開（priority 0 到 7），例如 --pfc 0,0,0,1,0,0,0,0', 'bad'); return true; }
        patch.pfc = v.map((x, k) => (x === '1' ? k : -1)).filter((k) => k >= 0);
      }
      set(i, patch);
      commit();
    }
    const r = hostRoce(dev, i.id);
    print('DCBX mode: OS controlled', 'pre');
    print(`Priority trust state: ${r.trust}`, r.trust === 'dscp' ? 'pre' : 'warn');
    if (r.trust === 'dscp') {
      print('dscp2prio mapping:', 'pre');
      for (let p = 0; p < 8; p++) print(`\tprio:${p} dscp:${[7, 6, 5, 4, 3, 2, 1, 0].map((k) => String(p * 8 + k).padStart(2, '0')).join(',')},`, 'pre');
    }
    print('Receive buffer size (bytes): 130944,130944,0,0,0,0,0,0,', 'pre');
    print('Cable len: 7', 'pre');
    print('PFC configuration:', 'pre');
    print('\tpriority    0   1   2   3   4   5   6   7', 'pre');
    print('\tenabled     ' + [0, 1, 2, 3, 4, 5, 6, 7].map((k) => (r.pfc.includes(k) ? '1' : '0')).join('   '), r.pfc.length ? 'pre' : 'warn');
    print('\tbuffer      ' + [0, 1, 2, 3, 4, 5, 6, 7].map((k) => (r.pfc.includes(k) ? '1' : '0')).join('   '), 'pre');
    for (let t = 0; t < 8; t++) print(`tc: ${t} ratelimit: unlimited, tsa: vendor\n\t priority:  ${t === 0 ? 1 : t === 1 ? 0 : t}`, 'pre');
    const prio = hostPrio(r);
    if (r.trust === 'pcp') print('  ↳ trust 是 pcp：網路卡看 VLAN 標籤裡的優先權。RoCE 的封包沒有 VLAN 標籤，一律算 priority 0 —— 就算交換器對 priority 3 送 pause，RoCE 也不會停。跑第三層的 RoCEv2 要 --trust dscp', 'hint');
    else if (!r.pfc.includes(prio)) print(`  ↳ RoCE 的封包（ToS ${r.tos}，DSCP ${r.tos >> 2}）屬於 priority ${prio}，但這個優先權沒有開 PFC：收到 pause 不會停${r.tos === 0 ? '。ToS 還是 0：cma_roce_tos 把它設成 106' : ''}`, 'hint');
    return true;
  }
  if (c === 'cma_roce_tos') {
    const dn = args[args.indexOf('-d') + 1], tn = args.indexOf('-t') >= 0 ? args[args.indexOf('-t') + 1] : null;
    const i = args.includes('-d') ? byMlx(dev, dn) : nics[0];
    if (!i) { print(`cma_roce_tos: ${dn || ''}: 找不到這個 RDMA 裝置（ibdev2netdev 列出全部）`, 'bad'); return true; }
    if (tn == null) { print(String(hostRoce(dev, i.id).tos), 'pre'); return true; }
    if (!/^\d+$/.test(tn) || +tn > 255) { print('cma_roce_tos: -t 要 0 – 255 的 ToS 值', 'bad'); return true; }
    if (!sudo) { print('cma_roce_tos: Permission denied', 'bad'); print('  ↳ 前面加 sudo', 'hint'); return true; }
    set(i, { tos: +tn });
    print(String(+tn), 'pre');
    print(`  ↳ ${mlxName(dev, i.id)}（${i.id}）之後建立的 RoCE 連線都用 ToS ${+tn}：DSCP ${+tn >> 2}${(+tn & 3) ? '、ECN 欄位是 ECT（交換器才能標記）' : '、ECN 欄位是 0（交換器沒辦法標記，只能丟）'}`, 'hint');
    commit();
    return true;
  }
  if (c === 'ib_write_bw' || c === 'ib_send_bw') {
    const ip = args.map((a) => parseIp(a)).find((x) => x != null), dn = args.includes('-d') ? args[args.indexOf('-d') + 1] : null;
    if (ip == null) { print(`用法：${c} -d mlx5_0 <對方的 IP> --report_gbits（對方已經在跑 ${c} 等著）`, 'warn'); return true; }
    const sIf = dn ? byMlx(dev, dn) : null;
    if (dn && !sIf) { print(`Unable to find the Infiniband/RoCE device ${dn}`, 'bad'); return true; }
    const T = Object.values(st.devices).find((d) => d.ifaces.some((x) => x.rt && x.rt.ip === ip)), tIf = T && T.ifaces.find((x) => x.rt && x.rt.ip === ip);
    const me = { id: '__test', from: dev.id, nic: sIf ? sIf.id : undefined, to: T ? T.id : dev.id, ip: fmtIp(ip), toNic: tIf ? tIf.id : undefined, label: c };
    const run = roceRun(st, [...(st.rdma || []).filter((f) => f && f.on !== false), me], (from, spec) => transact(st, from, spec));
    const f = run.flows.find((x) => x.id === '__test');
    if (!T || !f.ok || !rdmaNics(T).some((x) => x.id === f.toNicPort)) {
      print(`Couldn't connect to ${fmtIp(ip)}:18515`, 'bad');
      print('Unable to open file descriptor for socket connection Unable to init the socket connection', 'bad');
      print('  ↳ ' + (!T ? '這個位址沒有人' : !f.ok ? f.why : `${T.name} 的那個位址不在 RDMA 的網路卡上`), 'hint');
      return true;
    }
    const mlx = mlxName(dev, f.nic);
    const head = ['---------------------------------------------------------------------------------------', `                    RDMA_${c === 'ib_write_bw' ? 'Write' : 'Send'} BW Test`,
      ` Dual-port       : OFF\t\tDevice         : ${mlx}`, ' Number of qps   : 1\t\tTransport type : IB', ' Connection type : RC\t\tUsing SRQ      : OFF', ' TX depth        : 128', ' CQ Moderation   : 1',
      ' Mtu             : 4096[B]', ' Link type       : Ethernet', ' GID index       : 3', ' Max inline data : 0[B]', ' rdma_cm QPs\t : OFF', ' Data ex. method : Ethernet',
      '---------------------------------------------------------------------------------------', ' #bytes     #iterations    BW peak[Gb/sec]    BW average[Gb/sec]   MsgRate[Mpps]'];
    head.forEach((l) => print(l, 'pre'));
    const bw = f.gbps;
    print(` 65536      ${String(n0((bw * 1e9 * 5) / 8 / 65536)).padEnd(14)} ${(bw * 1.01).toFixed(2).padEnd(18)} ${bw.toFixed(2).padEnd(20)} ${((bw * 1e9) / 8 / 65536 / 1e6).toFixed(6)}`, f.gbps + 1e-6 < f.ideal * 0.95 ? 'warn' : 'pre');
    print('---------------------------------------------------------------------------------------', 'pre');
    const others = run.flows.filter((x) => x.id !== '__test' && x.ok).length;
    if (f.why) print('  ↳ ' + f.why, 'hint');
    else if (others) print(`  ↳ 和正在跑的 ${others} 條訓練流量一起分：照公平分配，這一條理想上是 ${(Math.round(f.ideal * 10) / 10)} Gbps`, 'hint');
    return true;
  }
  return false;
}
const guid = (dev, i) => { const h = [...(dev.id + i.id)].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7).toString(16).padStart(8, '0'); return `b8ce:f603:00${h.slice(0, 2)}:${h.slice(2, 6)}`; };

/** ethtool -S 在 RDMA 網路卡上多出來的幾行：每個優先權的 pause 與丟棄 */
export function rdmaEthtoolLines(st, dev, i) {
  if (!rdmaNics(dev).includes(i)) return [];
  const c = roceCounters(st, dev.id, i.bind.port || i.id), r = hostRoce(dev, i.id), p = hostPrio(r), x = nicCounters(st, dev.id, i.id);
  const pr = r.pfc.length ? r.pfc : [p];
  return [...pr.flatMap((k) => [[`rx_prio${k}_pause`, n0(c.rxPause)], [`rx_prio${k}_pause_duration`, n0(c.rxPause * 52)], [`tx_prio${k}_pause`, 0]]),
    ['rx_out_of_buffer', 0], ['rx_discards_phy', 0], ['tx_pause_storm_warning_events', r.storm ? 1 : 0], ['rx_ecn_mark', n0(x.ecnMarked)]];
}
