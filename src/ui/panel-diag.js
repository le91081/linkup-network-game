// 診斷用的頁面：介面計數器、連接埠鏡像 (SPAN)、封包擷取 (Wireshark)
import { h, button, icon, ownKeys } from './dom.js';
import { note, cardHead, field, sel } from './form.js';
import { fmtIp } from '../engine/ip.js';
import { isBridgePort } from '../engine/sim.js';
import { counters, clearCounters, setCapture, captureOf, protoName, infoOf, displayFilter, addrPair, IP_PROTO, ICMP6_TYPE, ICMP6_UNREACH, ICMP_UNREACH, BCAST, tcpFlagNote, tcpRetxNote, thOptInfo, frag4Mid, frag4Set } from '../engine/wire.js';
import { pcapBytes } from '../engine/pcap.js';
import { SIM_EPOCH } from '../engine/ops.js';
import { saveBinary } from './save.js';

const num = (n) => Number(n || 0).toLocaleString('en-US');

// ───────────────────────── 介面計數器 ─────────────────────────

export function countersCard(ctx) {
  const { dev, state } = ctx;
  return h('div', { class: 'card' },
    cardHead('介面計數器', button('歸零', { small: true, onclick: () => { clearCounters(state, dev.id); ctx.app.refreshLive(); } })),
    ctx.live(() => {
      const has = (state.dyn && state.dyn.ifc && state.dyn.ifc[dev.id]) || {};
      const ports = dev.ports.filter((p) => state.rt.links[dev.id + ':' + p.id] || has[p.id]);
      if (!ports.length) return note('muted', '沒有任何接線的連接埠。');
      let bad = false;
      const rows = ports.map((p) => {
        const c = counters(state, dev.id, p.id), err = c.crc + c.runts + c.late;
        if (err) bad = true;
        return h('div', { class: 'ctr-row' + (err ? ' bad' : c.coll ? ' warn' : '') },
          h('b', { class: 'mono', text: p.label }),
          h('span', { class: 'mono', text: `收 ${num(c.ip)}　送 ${num(c.op)}` }),
          h('span', { class: 'mono muted', text: err ? `CRC ${num(c.crc)} · runt ${num(c.runts)} · late ${num(c.late)}` : c.coll ? `碰撞 ${num(c.coll)}` : '沒有錯誤' }));
      });
      return [h('div', { class: 'ctr-list' }, rows),
        bad ? note('warn', 'CRC 錯誤、runt（過短的訊框）、late collision 一直增加，通常是雙工不一致 (duplex mismatch) 或線路品質不好。先按「歸零」，再看它們還會不會繼續長。')
          : note('muted', '交換器每 2 秒會送出 STP 的 BPDU、Cisco 設備每 60 秒送一次 CDP，所以就算沒有人在用，計數器也會一直增加。')];
    }));
}

// ───────────────────────── 連接埠鏡像 (SPAN) ─────────────────────────

export function spanCard(ctx) {
  const { dev } = ctx;
  const sw = dev.sw;
  const s = (sw.span || {})['1'] || { src: {}, dst: '' };
  const save = (fn) => {
    const cur = ((sw.span ||= {})['1'] ||= { src: {}, dst: '' });
    fn(cur);
    if (!Object.keys(cur.src).length && !cur.dst) delete sw.span['1'];
    if (!Object.keys(sw.span).length) delete sw.span;
    ctx.commit(true);
  };
  const ports = dev.ports.filter((p) => isBridgePort(dev, p.id));
  const dir = Object.values(s.src)[0] || 'both';
  const others = Object.keys(sw.span || {}).filter((k) => k !== '1');
  return h('div', { class: 'card' }, cardHead('連接埠鏡像 (SPAN)'),
    h('p', { class: 'tip', text: '把來源埠進出的訊框複製一份，從目的埠送出去。在目的埠接一台電腦開 Wireshark，就看得到別人的流量。目的埠只送出複製的訊框，接在上面的設備不能再用它上網。' }),
    h('span', { class: 'f-label', text: '來源埠（要觀察的埠）' }),
    h('div', { class: 'chips' }, ports.filter((p) => p.id !== s.dst).map((p) => h('button', {
      type: 'button', class: 'chip btnchip' + (s.src[p.id] ? ' on' : ''), text: p.label,
      onclick: () => save((cur) => { if (cur.src[p.id]) delete cur.src[p.id]; else cur.src[p.id] = dir; }),
    }))),
    h('div', { class: 'grid2' },
      field('方向', sel(ctx, () => dir, (v) => save((cur) => { for (const k of Object.keys(cur.src)) cur.src[k] = v; }), [['both', '進出都複製 (both)'], ['rx', '只複製進來的 (rx)'], ['tx', '只複製送出的 (tx)']])),
      field('目的埠（接分析用的電腦）', sel(ctx, () => s.dst || '', (v) => save((cur) => { cur.dst = v; delete cur.src[v]; }), [['', '（不使用）'], ...ports.map((p) => [p.id, p.label])]))),
    ctx.live(() => {
      if (!s.dst) return Object.keys(s.src).length ? note('warn', '還沒有指定目的埠，複製的訊框沒有地方送。') : null;
      const l = ctx.state.rt.links[dev.id + ':' + s.dst];
      const who = l ? ctx.state.devices[l.dev].name : null;
      return note(Object.keys(s.src).length ? 'ok' : 'warn',
        `${(dev.ports.find((p) => p.id === s.dst) || {}).label} 是目的埠${who ? `，接著 ${who}：它會收到複製的訊框，但不能再透過這個埠上網` : '，目前沒有接任何設備'}。${Object.keys(s.src).length ? '' : '還沒有選來源埠。'}`);
    }),
    others.length > 0 && note('muted', `另外還有 session ${others.join('、')}，請用 CLI 的 show monitor 查看。`));
}

// ───────────────────────── 封包擷取 (Wireshark) ─────────────────────────

const PROTO_CLASS = { ARP: 'arp', ICMP: 'icmp', ICMPv6: 'icmp', DHCP: 'dhcp', STP: 'stp', CDP: 'stp', LLDP: 'stp', DTP: 'stp', LACP: 'stp', UDLD: 'stp', VTP: 'stp', TELNET: 'bad', SSHv2: 'tcp', TCP: 'tcp', DNS: 'udp', UDP: 'udp', ESP: 'esp', 'TLSv1.3': 'esp',
  OSPF: 'rtp', EIGRP: 'rtp', RIPv1: 'rtp', RIPv2: 'rtp', HSRP: 'rtp', VRRP: 'rtp', GLBP: 'rtp', PIMv2: 'rtp', IGMPv2: 'rtp' };

const ETH_TYPE = { arp: '0x0806 (ARP)', stp: '802.3 LLC（沒有 EtherType，後面接 STP）', lldp: '0x88cc (LLDP)', lacp: '0x8809 (Slow Protocols)', cdp: '802.3 LLC / SNAP（Cisco，PID 0x2000）', dtp: '802.3 LLC / SNAP（Cisco，PID 0x2004）', udld: '802.3 LLC / SNAP（Cisco，PID 0x0111）', vtp: '802.3 LLC / SNAP（Cisco，PID 0x2003）' };
const IP_PROTO_NAME = { 1: 'ICMP', 2: 'IGMP', 6: 'TCP', 17: 'UDP', 47: 'GRE', 50: 'ESP', 88: 'EIGRP', 89: 'OSPF IGP', 103: 'PIM', 112: 'VRRP' };
const secs = (n) => (n < 1 ? `${Math.round(n * 1000)} 毫秒` : `${n} 秒`);

/** 只在一段線路上有意義的 L2 控制訊框（沒有 IP 標頭） */
function l2Layers(f, L) {
  if (f.proto === 'stp') {
    const s = f.stp, ver = s.ver ?? 2;
    return [L('Spanning Tree Protocol', [['Protocol Version', ver === 3 ? '3 (Multiple Spanning Tree)' : ver === 2 ? '2 (Rapid Spanning Tree)' : '0 (Spanning Tree)'],
      ['BPDU Type', ver ? 'Rapid / Multiple Spanning Tree (0x02)' : 'Configuration (0x00)'],
      ['Flags', ver ? `${s.tc ? 'Topology Change、' : ''}Port Role: Designated${s.fwding === false ? '、Proposal（還沒開始轉送）' : '、Learning、Forwarding'}` : s.tc ? 'Topology Change' : '0x00'],
      ['Root Bridge', `${s.prio} / ${ver === 3 ? 0 : s.vlan} / ${s.root}`], ['Root Path Cost', String(s.cost)], ['Bridge', `${s.bprio ?? s.prio} / ${ver === 3 ? 0 : s.vlan} / ${f.smac}`],
      ['Message Age', String(s.hops ?? 0)], ['Max Age', String(s.age ?? 20)], ['Hello Time', String(s.hello ?? 2)], ['Forward Delay', String(s.fwd ?? 15)],
      ...(ver === 3 ? [['MST Config', `${(s.mst || {}).name || '（沒有名稱）'}，revision ${(s.mst || {}).rev || 0}`]] : [['VLAN', String(s.vlan)]]),
      ['說明', `指定埠每 ${s.hello ?? 2} 秒（根橋設定的 hello time）送出一次，後面三個計時器也是根橋的值，整棵樹都照它的。${ver === 0 ? '這是傳統 802.1D 的設定 BPDU：收斂要靠計時器（listening、learning 各一個 forward delay）。' : ''}接電腦的埠如果開了 BPDU Guard，收到這種訊框就會被關掉`]])];
  }
  if (f.proto === 'cdp') {
    return [L('Cisco Discovery Protocol', [['Device ID', f.cdp.id], ['Port ID', f.cdp.port], ['說明', '每 60 秒一次，裡面有設備名稱、型號、介面與 IP。攻擊者也看得到，所以接使用者的埠常會關掉 CDP']], 'warn')];
  }
  if (f.proto === 'lldp') {
    return [L('Link Layer Discovery Protocol', [['Chassis ID', f.smac], ['Port ID', f.lldp.port], ['Time To Live', `${f.lldp.ttl} 秒`], ['System Name', f.lldp.id],
      ['說明', '和 CDP 做一樣的事，但是公開的標準（802.1AB），不同廠牌之間也認得。一樣會把設備名稱與介面告訴接在這個埠的任何人']], 'warn')];
  }
  if (f.proto === 'dtp') {
    return [L('Dynamic Trunking Protocol', [['模式', f.dtp.mode], f.dtp.status && ['目前', f.dtp.status],
      ['說明', '這個埠願意協商 Trunk。接在這裡的人只要假裝成交換器回一個 DTP，就能把這個埠變成 Trunk、碰到所有的 VLAN（VLAN hopping）。接使用者的埠要 switchport mode access 加上 switchport nonegotiate']], 'bad')];
  }
  if (f.proto === 'lacp') {
    const st = (a, s) => `${a ? 'Active' : 'Passive'}、${s ? '已經同步，在收送資料 (Collecting / Distributing)' : '還沒同步'}`;
    return [L('Link Aggregation Control Protocol', [['Actor System', `32768 / ${f.lacp.sys}`], ['Actor Key', String(f.lacp.key)], ['Actor Port', String(f.lacp.port)], ['Actor State', st(f.lacp.active, f.lacp.sync)],
      ['Partner System', f.lacp.psys], ['Partner Key', String(f.lacp.pkey)], ['Partner Port', String(f.lacp.pport)],
      ['說明', '兩端用 System ID 與 Key 確認「這幾條線接的是同一台、同一組」，才會綁成一條 Port-channel。Partner 全是 0 表示還沒聽到對方的 LACPDU']])];
  }
  if (f.proto === 'udld') {
    return [L('Unidirectional Link Detection', [['Opcode', 'Probe (1)'], ['Device ID', f.udld.id], ['Port ID', f.udld.port], ['Echo', f.udld.echo || '（空的：還沒聽到對方）'], ['Message Interval', '15 秒'], ['模式', f.udld.mode],
      ['說明', 'Echo 裡寫著「我聽到了誰」。對方的 Echo 裡沒有自己，就表示這條光纖只有一個方向是通的']])];
  }
  if (f.proto === 'vtp') {
    return [L('VLAN Trunking Protocol', [['Version', String(f.vtp.ver)], ['Code', 'Summary Advertisement (1)'], ['Management Domain', f.vtp.domain], ['Config Revision', String(f.vtp.rev)],
      ['說明', '同一個網域裡 revision 比較大的會蓋掉其他交換器的 VLAN 資料庫：接一台 revision 很大的舊交換器上來，整個網域的 VLAN 可能一次全部消失']], 'warn')];
  }
  return null;
}

/** 路由協定與 FHRP 的 Hello：送到多點傳送位址，同一個 VLAN 的每一台電腦都收得到 */
function helloLayers(f, L) {
  if (f.proto === 'ospf') {
    const o = f.ospf;
    const auth = o.auth === 'plain' ? ['Auth Type', 'Simple password (1)'] : o.auth === 'md5' ? ['Auth Type', `Cryptographic (2)，Key ID ${o.keyId}`] : ['Auth Type', 'Null (0)'];
    return [L('Open Shortest Path First', [['Message Type', 'Hello Packet (1)'], ['Router ID', fmtIp(o.rid)], ['Area ID', fmtIp(o.area)], auth, o.auth === 'plain' && ['Auth Data', `${o.key}（明文的密碼）`],
      ['Network Mask', `/${o.bits}`], ['Hello Interval', secs(o.hello)], ['Dead Interval', secs(o.dead)], ['Router Priority', String(o.prio)],
      ['Designated', o.dr ? fmtIp(o.dr) : '0.0.0.0'], ['Backup DR', o.bdr ? fmtIp(o.bdr) : '0.0.0.0'], ['Neighbors', o.nbrs.length ? o.nbrs.map(fmtIp).join('、') : '（還沒有聽到任何鄰居）'],
      ['說明', o.auth === 'plain' ? '明文驗證：密碼就寫在每一個 Hello 裡，同一個網段的人都看得到。要用 message-digest（MD5）或 HMAC-SHA'
        : o.auth === 'none' ? '沒有驗證：接在這個網段的人照這些參數（區域、Hello / Dead、遮罩）回一個 Hello 就能變成鄰居、灌假的路由進來。接使用者的介面要設 passive-interface，路由器之間要開驗證'
          : '有開驗證：只看得到 Key ID，沒有金鑰的人當不了鄰居。接使用者的介面還是應該設 passive-interface，連 Hello 都不要送']], o.auth === 'md5' ? '' : o.auth === 'plain' ? 'bad' : 'warn')];
  }
  if (f.proto === 'eigrp') {
    const e = f.eigrp;
    return [L('Cisco EIGRP', [['Opcode', 'Hello (5)'], ['Autonomous System', String(e.as)], ['K 值', e.k.map((v, k) => `K${k + 1}=${v}`).join(' ')], ['Hold Time', `${e.hold} 秒`],
      ['說明', 'AS 號碼與 K 值都一樣才會變成鄰居。接使用者的介面要設 passive-interface：不然接在這裡的人回一個 Hello 就能變成鄰居']], 'warn')];
  }
  if (f.rip) {
    const r = f.rip;
    return [L('Routing Information Protocol', [['Command', 'Response (2)'], ['Version', `RIPv${r.ver}`],
      ...r.routes.map((x) => [x.bits === 0 ? '預設路由' : 'IP Address', r.ver === 1 ? `${fmtIp(x.net)}（v1 不帶遮罩）  Metric ${x.metric}` : `${fmtIp(x.net)}/${x.bits}  Metric ${x.metric}`]),
      ['說明', `每 30 秒把整張表送一次${r.ver === 1 ? '，用廣播送：同一個網段的每一台設備都要收下來看' : '（224.0.0.9）'}。整個網路有哪些網段、各離幾站，接在這個網段的人都看得到`]], 'warn')];
  }
  if (f.hsrp) {
    const x = f.hsrp;
    return [L('Cisco Hot Standby Router Protocol', [['Version', '0（HSRPv1）'], ['Op Code', 'Hello (0)'], ['State', `${x.state} (${x.state === 'Active' ? 16 : 8})`], ['Hellotime', secs(x.hello)], ['Holdtime', secs(x.hold)],
      ['Priority', String(x.prio)], ['Group', String(x.grp)],
      x.auth === 'md5' ? ['Authentication', 'MD5（多一個 30 個位元組的 TLV，裡面只有摘要，沒有金鑰）'] : ['Authentication', `${x.key}（明文${x.def ? '，預設值' : ''}）`], ['Virtual IP', fmtIp(x.vip)],
      x.auth === 'md5'
        ? ['說明', '有 MD5 驗證：不知道金鑰的人送的 Hello 會被丟掉，搶不走 Active。群組、優先權與虛擬 IP 還是看得到。Standby 沒有自己設定 timers 的話，會照這個 Hello 裡的 Hellotime / Holdtime']
        : ['說明', '群組、優先權與驗證字串都是明文。接在這個 VLAN 的人送一個優先權 255 的 Hello 就能搶走 Active，變成大家的閘道（中間人）。要用 standby authentication md5']], x.auth === 'md5' ? '' : 'bad')];
  }
  if (f.proto === 'vrrp') {
    const x = f.vrrp;
    return [L('Virtual Router Redundancy Protocol', [['Version / Type', '2 / Advertisement (1)'], ['Virtual Rtr ID', String(x.vrid)], ['Priority', String(x.prio)], ['Adver Int', secs(x.adv)], ['IP Address', fmtIp(x.vip)],
      ['Auth Type', x.auth === 'md5' ? 'MD5 (254)：後面接 16 個位元組的摘要' : x.auth === 'text' ? 'Simple Text Authentication (1)' : 'No Authentication (0)'], x.auth === 'text' && ['Authentication String', `${x.key}（明文）`],
      ['說明', `只有 Master 在送，來源 MAC 就是虛擬 MAC（00:00:5e:00:01:群組）。Backup 連續三個通告沒聽到才接手；通告間隔兩台要一樣，不一樣的通告會被丟掉${x.auth === 'none' ? '。沒有驗證：接在這個 VLAN 的人送一個優先權 255 的通告就能搶走 Master' : x.auth === 'text' ? '。明文的驗證字串擷取封包就看得到，擋不住有心的人' : ''}`]], x.auth === 'md5' ? '' : 'warn')];
  }
  if (f.glbp) {
    const x = f.glbp;
    return [L('Gateway Load Balancing Protocol', [['Group', String(x.grp)], ['TLV', 'Hello'], ['VG state', x.state], ['Priority', String(x.prio)], ['Helloint / Holdint', `${secs(x.hello || 3)} / ${secs(x.hold || 10)}`], ['Virtual IPv4', fmtIp(x.vip)],
      ['Authentication', x.auth === 'md5' ? 'MD5（只有摘要）' : x.auth === 'text' ? `${x.key}（明文）` : '沒有'],
      x.fwd > 0 && ['Forwarder', `${x.fwd}（虛擬 MAC ${x.vmac}，權重 ${x.weight}）`],
      ['說明', '每一台都送：AVG（Active）負責回答虛擬 IP 的 ARP，輪流給不同的虛擬 MAC，每一台 AVF 各負責轉送一個']])];
  }
  if (f.proto === 'pim') {
    return [L('Protocol Independent Multicast', [['Type', 'Hello (0)'], ['Holdtime', `${f.pim.hold} 秒`], ['DR Priority', String(f.pim.drPrio)], ['說明', `這個介面開了 PIM（${f.pim.mode}-mode），每 30 秒向 224.0.0.13 送一次，同一個網段的 PIM 路由器靠它互相認識、選出 DR`]])];
  }
  if (f.proto === 'igmp' && f.igmp.type === 'report') {
    return [L('Internet Group Management Protocol', [['Type', 'Membership Report (0x16)'], ['Multicast Address', fmtIp(f.igmp.group)],
      ['說明', '回答 querier 的查詢：「我還要收這個群組」。交換器的 IGMP snooping 看到它，才知道這個群組的串流要送到這個埠；太久沒有人回，路由器就不再把串流送進這個網段']])];
  }
  if (f.proto === 'igmp') {
    return [L('Internet Group Management Protocol', [['Type', 'Membership Query (0x11)'], ['Max Resp Time', `${f.igmp.max} 秒`], ['Multicast Address', '0.0.0.0（一般查詢：問所有的群組）'],
      ['說明', 'Querier 每 60 秒問一次「這個網段還有誰要收哪些群組？」，交換器的 IGMP snooping 靠主機回的 Report 知道要送到哪幾個埠']])];
  }
  return null;
}

/** IPv6 的封包：IPv6 標頭，加上 ICMPv6（鄰居探索、Echo）或 TCP / UDP */
function v6Layers(f, L) {
  const out = [], m = f.icmp6, nd = m && (m.type === 'ns' || m.type === 'na' || m.type === 'ra');
  const mc = /^ff/i.test(f.dst6);
  out.push(L('Internet Protocol Version 6', [['來源', f.src6], ['目的', mc ? `${f.dst6}（多點傳送）` : f.dst6], ['Payload Length', String(Math.max(0, f.len - 54 - (f.tag != null ? 4 : 0)))],
    ['Next Header', f.frag6 ? '44 (Fragment Header for IPv6)' : f.proto === 'icmp6' ? '58 (ICMPv6)' : f.proto === 'tcp' ? '6 (TCP)' : '17 (UDP)'],
    ['Hop Limit', nd ? `${f.hl}（鄰居探索的封包一定是 255：經過路由器就會少 1，收到不是 255 的直接丟掉，所以別的網段的人假造不了）` : String(f.hl)]]));
  if (f.frag6) {
    // 來源切開的封包：每一片都帶著 Fragment 標頭
    const q = f.frag6, nx = f.proto === 'icmp6' ? '58 (ICMPv6)' : f.proto === 'tcp' ? '6 (TCP)' : '17 (UDP)';
    out.push(L('Fragment Header for IPv6', [['Next Header', nx], ['Fragment Offset', String(q.off)], ['More Fragments', q.more ? '1（後面還有）' : '0（這是最後一片）'], ['Identification', '0x' + q.id.toString(16).padStart(8, '0')],
      ['說明', `原本的封包有 ${q.total} 個位元組，比路徑上的 MTU 大，來源把它切成 ${q.n} 片：每一片都有自己的 IPv6 標頭與這個 Fragment 標頭，同一個封包的每一片 Identification 都一樣，目的地照 Offset 拼回來。IPv6 只有來源可以分段 —— 路上的路由器遇到太大的封包不會幫忙切，只會丟掉並回 ICMPv6 Packet Too Big${q.more ? '。這一片還不是最後一片，所以還看不出裡面完整的內容' : ''}`]]));
    if (q.more) return out;
  }
  if (m && m.type === 'ns') {
    out.push(L('Internet Control Message Protocol v6', [['Type', `Neighbor Solicitation (${ICMP6_TYPE.ns})`], ['Target Address', m.target], ['ICMPv6 Option', `Source link-layer address：${m.lla}`],
      ['說明', m.probe
        ? '單點傳送的 NS（Neighbor Unreachability Detection）：鄰居快取裡的項目超過 30 秒沒有確認 (STALE)，用到之後再過 5 秒，直接問對方「你還在嗎」。對方回了 NA 就回到 REACHABLE，一秒一次、三次都沒回就把項目刪掉'
        : 'IPv6 沒有 ARP，也沒有廣播。要問某個位址的 MAC，就把 NS 送到「被請求節點的多點傳送位址」：ff02::1:ff 加上目標位址的最後 24 個位元（MAC 是 33:33:ff 加上那 24 個位元）。只有位址尾巴一樣的設備才需要收下來處理，不像 ARP 每一台都被打擾。收到的人順便從 Source link-layer address 記下發問者的 MAC']]));
  } else if (m && m.type === 'na') {
    out.push(L('Internet Control Message Protocol v6', [['Type', `Neighbor Advertisement (${ICMP6_TYPE.na})`], ['Flags', `Router ${m.r ? 1 : 0}、Solicited ${m.s ? 1 : 0}、Override ${m.o ? 1 : 0}`], ['Target Address', m.target], ['ICMPv6 Option', `Target link-layer address：${m.lla}`],
      ['說明', `NS 的回答，單點傳送回給發問的人${m.r ? '。Router 旗標是 1：回答的是路由器' : ''}。和 ARP 一樣沒有任何驗證：同一個網段的人可以搶先回一個假的，把流量騙到自己這裡`]], 'warn'));
  } else if (m && m.type === 'ra') {
    out.push(L('Internet Control Message Protocol v6', [['Type', `Router Advertisement (${ICMP6_TYPE.ra})`], ['Cur Hop Limit', '64'],
      ['Flags', `Managed ${m.m ? 1 : 0}、Other ${m.o ? 1 : 0}、Prf (預設路由器的優先權)：${m.pref === 'high' ? 'High' : m.pref === 'low' ? 'Low' : 'Medium'}`], ['Router Lifetime', `${m.life} 秒（這段時間內可以把我當成預設閘道）`],
      ['ICMPv6 Option', `Source link-layer address：${m.lla}`], ['ICMPv6 Option', `MTU：${m.mtu}${m.mtu < 1500 ? '（路由器這個介面的 ipv6 mtu：收到的主機送 IPv6 封包時就不會超過它）' : ''}`],
      ['ICMPv6 Option', `Prefix information：${m.prefix}，On-link 1、Autonomous ${m.a ? 1 : 0}，Valid 2592000 秒、Preferred 604800 秒`],
      ['說明', m.pref === 'high'
        ? '優先權是 High：同一個網段有好幾台在送 RA 的話，主機會優先把這一台當成預設閘道。正常的路由器很少改這個值 —— 先看來源的 MAC 是不是自己的路由器。RA 沒有任何驗證，誰都可以送：接使用者的埠要開 RA Guard'
        : `路由器每 200 秒向 ff02::1（所有節點）送一次。主機靠它知道三件事：預設閘道是誰（就是這個封包的來源，路由器的 link-local）、這個網段的前綴${m.a ? '（Autonomous = 1：自己用前綴組出位址，SLAAC）' : '（Autonomous = 0：不要自己組位址）'}、${m.m ? '位址要向 DHCPv6 要（Managed = 1）' : m.o ? '位址以外的設定（DNS）向 DHCPv6 要（Other = 1）' : '不需要 DHCPv6（M、O 都是 0）'}`]], m.pref === 'high' ? 'warn' : ''));
  } else if (m && m.type === 'toobig') {
    const o = m.orig || {};
    out.push(L('Internet Control Message Protocol v6', [['Type', `Packet Too Big (${ICMP6_TYPE.toobig})`], ['Code', '0'], ['MTU', String(m.mtu)],
      ['原本的封包', `${o.src6} → ${o.dst6}，${o.proto === 'icmp6' ? `ICMPv6 Echo ${o.reply ? 'reply' : 'request'}（seq=${o.seq || 1}）` : `${String(o.proto || '').toUpperCase()} ${o.sport} → ${o.dport}`}，${o.full || o.len} 個位元組`],
      ['說明', `送這個訊息的路由器要把封包從 MTU 只有 ${m.mtu} 的介面送出去，封包比它大。IPv6 的路由器不會分段，只能丟掉，並且把那個介面的 MTU 告訴來源。來源記下這條路徑的 MTU（10 分鐘），之後自己先切小、或把 TCP 的區段裝小一點 —— 這就是 Path MTU Discovery。這個訊息被 ACL 或防火牆擋掉的話，來源永遠不知道要改小：ping 會通、網頁卻打不開（PMTUD 黑洞），所以 ICMPv6 的 packet-too-big 一定要放行。錯誤訊息後面帶著原本那個封包（放得下多少就放多少，整個不超過 1280 個位元組）`]], 'warn'));
  } else if (m && (m.type === 'unreach' || m.type === 'timex')) {
    const o = m.orig || {}, tx = m.type === 'timex';
    const why = tx ? 'Hop Limit 減到 0，封包被這台路由器丟掉。traceroute 就是靠它：故意送 Hop Limit 是 1、2、3… 的封包，看是誰回這個訊息。平常的流量收到它，代表路上有路由迴圈'
      : m.code === 0 ? '送這個訊息的路由器沒有往目的地的路由，所以把封包丟掉，並且告訴來源。來源位址就是那一台路由器：去看它的 show ipv6 route 少了什麼'
        : m.code === 1 ? '封包被這台路由器的 ACL 拒絕了。IOS 預設會回這個訊息（介面上設 no ipv6 unreachables 就不回，來源只會看到逾時）；防火牆通常直接丟掉、什麼都不回'
          : m.code === 4 ? '封包到了目的地，但是那個 UDP 埠沒有程式在聽。traceroute 的探測封包故意打一個不會有人用的埠（33434 起），收到這個訊息就知道已經到目的地了'
          : '路由器有往那個網段的路由（通常就是它直接連接的網段），但是用 Neighbor Solicitation 問了三次都沒有人回答：那個位址上沒有設備，或是它關機了';
    out.push(L('Internet Control Message Protocol v6', [['Type', tx ? `Time Exceeded (${ICMP6_TYPE.timex})` : `Destination Unreachable (${ICMP6_TYPE.unreach})`],
      ['Code', tx ? '0 (hop limit exceeded in transit)' : `${m.code} (${ICMP6_UNREACH[m.code] || '?'})`],
      ['原本的封包', `${o.src6} → ${o.dst6}，${o.proto === 'icmp6' ? `ICMPv6 Echo request（seq=${o.seq || 1}）` : `${String(o.proto || '').toUpperCase()} ${o.sport} → ${o.dport}`}，Hop Limit ${o.hl}`],
      ['說明', why + '。錯誤訊息後面帶著原本那個封包（放得下多少就放多少），來源靠它知道是哪一個連線出了問題']], 'warn'));
  } else if (m) {
    out.push(L('Internet Control Message Protocol v6', [['Type', m.type === 'reply' ? `Echo (ping) reply (${ICMP6_TYPE.reply})` : `Echo (ping) request (${ICMP6_TYPE.echo})`], ['Identifier', '0x' + (m.id || 0).toString(16).padStart(4, '0')], ['Sequence', String(m.seq || 1)]]));
  }
  if (f.proto === 'tcp') {
    const data = f.bulk ? Math.max(0, f.len - 74 - (f.tag != null ? 4 : 0)) : 0;
    out.push(L('Transmission Control Protocol', [['埠', `${f.sport} → ${f.dport}`], ['Flags', tcpFlagNote(f)], f.retx && ['[TCP Retransmission]', tcpRetxNote(f)], f.seq != null && ['Sequence / Acknowledgment', `${f.seq} / ${f.ackno}（相對值）`],
      !f.ack && f.mss && ['Options', `Maximum segment size：${f.mss}（自己那一段的 MTU − 60：IPv6 的標頭 40 加上 TCP 的 20。兩端取小的那一個；路上的 ipv6 tcp adjust-mss 可以把它改小）`],
      f.bulk && ['資料', `${data} 個位元組（裝滿一個區段）。IPv6 的封包在路上不能分段：比某一段的 MTU 大就會被那台路由器丟掉，它回的 Packet Too Big 要送得回來，送的人才知道要改小`]]));
  }
  if (f.proto === 'udp') out.push(L('User Datagram Protocol', [['埠', `${f.sport} → ${f.dport}`]]));
  return out;
}

function layers(f) {
  const L = (title, rows, cls) => h('div', { class: 'cap-layer' + (cls ? ' ' + cls : '') }, h('b', { text: title }), rows.filter(Boolean).map(([k, v]) => h('div', { class: 'cap-kv' }, h('span', { text: k }), h('code', { text: v }))));
  const out = [];
  const how = f.how === 'span' ? '（交換器鏡像過來的複本）' : f.how === 'promisc' ? '（不是給這台電腦的：Hub 或交換器泛洪送過來的）' : '';
  out.push(L(`Frame ${f.no}：${f.len} 位元組${how}`, [['時間', `${f.t.toFixed(6)} 秒`]]));
  const group = f.dmac !== BCAST && parseInt(String(f.dmac || '00').slice(0, 2), 16) & 1;
  out.push(L('Ethernet II', [['來源 MAC', f.smac || '-'], ['目的 MAC', f.dmac === BCAST ? `${f.dmac}（廣播）` : group ? `${f.dmac}（多點傳送）` : f.dmac || '-'], f.tag != null && ['802.1Q', `VLAN ${f.tag}（這一段是 Trunk，訊框帶著標籤）`],
    ['Type', f.v6 ? '0x86dd (IPv6)' : ETH_TYPE[f.proto] || '0x0800 (IPv4)']]));
  if (f.v6) return [...out, ...v6Layers(f, L)];
  if (f.proto === 'arp') {
    out.push(L('Address Resolution Protocol', [['Opcode', f.arp.op === 1 ? 'request (1)' : 'reply (2)'], ['Sender MAC', f.arp.sha], ['Sender IP', fmtIp(f.arp.sip)],
      ['Target MAC', f.arp.op === 1 ? '00:00:00:00:00:00（還不知道，所以才要問）' : f.dmac], ['Target IP', fmtIp(f.arp.tip)]]));
    return out;
  }
  const l2 = l2Layers(f, L);
  if (l2) return [...out, ...l2];
  const pn = IP_PROTO[f.proto], mc = f.dst != null && f.dst !== 0xffffffff && (f.dst >>> 28) === 14;
  out.push(L('Internet Protocol Version 4', [['來源', fmtIp(f.src)], ['目的', f.dst === 0xffffffff ? '255.255.255.255（廣播）' : mc ? `${fmtIp(f.dst)}（多點傳送）` : fmtIp(f.dst)],
    f.len > 14 && ['Total Length', String(f.len - 14 - (f.tag != null ? 4 : 0))],
    f.frag4 && ['Identification', `0x${f.frag4.id.toString(16).padStart(4, '0')} (${f.frag4.id})（同一個封包切出來的每一片都一樣）`],
    f.frag4 && ['Flags', f.frag4.more ? '0x1, More fragments（後面還有）' : '0x0（這是最後一片）'],
    f.frag4 && ['Fragment Offset', `${f.frag4.off}（這一片的資料是原本封包 IP 標頭後面的第 ${f.frag4.off} 到 ${f.frag4.off + f.frag4.n - 1} 個位元組）`],
    !f.frag4 && f.df && ['Flags', "0x2, Don't fragment（不可分段：比路上某一段的 MTU 大就被丟掉，那台路由器回 ICMP「需要分段」）"],
    f.ttl != null && ['TTL', mc && f.ttl <= 2 ? `${f.ttl}（不會被路由器轉送出這個網段）` : String(f.ttl)], ['Protocol', `${pn} (${IP_PROTO_NAME[pn] || f.proto.toUpperCase()})`]]));
  if (f.frag4) {
    // 切開的封包：拼完之前的那幾片只有 IP 標頭與一段資料；補齊的那一片列出每一片在哪裡（reassemble.c 的 show_fragment_tree），接著解析整個封包
    const q = f.frag4, d = frag4Set(f);
    if (frag4Mid(f)) {
      out.push(L('Data', [['內容', `${q.n} 個位元組（原本封包的第 ${q.off} 到 ${q.off + q.n - 1} 個位元組）`],
        d ? ['[Reassembled IPv4 in frame]', String(d.last.no)] : ['重組', '這一份擷取裡沒有收齊每一片，拼不回來：每一片都只能顯示成片段'],
        ['說明', `原本的封包有 ${q.total} 個位元組，比線路的 MTU 大，被切成好幾片。第四層的標頭（埠號、ICMP 的類型）只在第一片裡，後面幾片只有 IP 標頭；目的地收齊之後照識別碼與位移拼回來，少了任何一片整個封包就丟掉（等 30 秒逾時）`]]));
      return out;
    }
    if (d) {
      const fs = [...d.frames].sort((a, b) => a.frag4.off - b.frag4.off);
      out.push(L(`[${fs.length} IPv4 Fragments (${q.total - 20} bytes): ${fs.map((x) => `#${x.no}(${x.frag4.n})`).join(', ')}]`,
        [...fs.map((x) => ['Frame', `${x.no}, payload: ${x.frag4.off}-${x.frag4.off + x.frag4.n - 1} (${x.frag4.n} bytes)`]), ['[Reassembled IPv4 length]', String(q.total - 20)]]));
    }
  }
  if (f.proto === 'icmp' && f.icmpErr) {
    // 路由器回給來源的錯誤訊息
    const q = f.inner || {}, un = f.icmpErr === 'unreach', tx = f.icmpErr === 'timex';
    const why = tx ? 'TTL 減到 0，封包被這台路由器丟掉。traceroute 就是靠它：故意送 TTL 是 1、2、3… 的封包，看是誰回這個訊息 —— 來源位址就是那一站。平常的流量收到它，代表路上有路由迴圈'
      : un && f.code === 3 ? '封包到了目的地，但是那個 UDP 埠沒有程式在聽。traceroute 的探測封包故意打一個不會有人用的埠（33434 起），收到這個訊息就知道已經到目的地了'
      : !un ? '封包比下一段的 MTU 大，又設了 DF 不能分段。來源收到之後改送小一點的封包（Path MTU Discovery）；這個訊息被 ACL 擋掉的話，大的封包永遠過不去（PMTUD 黑洞）'
      : f.code === 0 ? '送這個訊息的路由器沒有往目的地的路由，所以把封包丟掉，並且告訴來源。來源位址就是那一台路由器：去看它的 show ip route 少了什麼'
        : f.code === 13 ? '封包被這台路由器的 ACL 拒絕了。IOS 預設會回這個訊息（介面上設 no ip unreachables 就不回，來源只會看到逾時）；NX-OS 的介面要設 ip unreachables 才回；防火牆通常直接丟掉、什麼都不回'
          : '路由器有往那個網段的路由（通常就是它直接連接的網段），但是 ARP 問不到這台主機：那個位址上沒有設備，或是它關機了。另一種情形是最符合的路由指向 Null0（丟棄路由）：IOS 丟掉之後回的也是這個（interface Null0 底下設 no ip unreachables 就不回）';
    out.push(L('ICMP', [['Type', tx ? '11 (Time-to-live exceeded)' : '3 (Destination unreachable)'], ['Code', tx ? '0 (Time to live exceeded in transit)' : `${un ? f.code : 4} (${ICMP_UNREACH[un ? f.code : 4] || '?'})`], !un && !tx && ['MTU of next hop', String(f.mtu)],
      q.src != null && ['原本的封包', `${fmtIp(q.src)} → ${fmtIp(q.dst)}，${q.proto === 'icmp' ? 'ICMP Echo request' : `${String(q.proto || '').toUpperCase()} ${q.sport} → ${q.dport}`}${tx ? `，TTL ${q.ttl ?? 1}` : ''}`],
      ['說明', why + '。錯誤訊息裡帶著原本那個封包的 IP 標頭和後面 8 個位元組，來源靠它知道是哪一個連線出了問題']], 'warn'));
  } else if (f.proto === 'icmp') {
    const id = f.icmpSeq != null ? f.icmpId || 1 : f.reply ? f.dport : f.sport, sq = f.icmpSeq ?? 1;
    out.push(L('ICMP', [['Type', f.reply ? '0 (Echo reply)' : '8 (Echo request)'], ['Identifier', `0x${(id & 0xffff).toString(16).padStart(4, '0')}`], ['Sequence Number', `${sq} (0x${(sq & 0xffff).toString(16).padStart(4, '0')})`]]));
  }
  if (f.proto === 'tcp' && f.th) {
    // nmap -O 的探測與回應：標頭的每一個欄位都是組出來的（engine/osstack.js）
    const t = f.th, opt = thOptInfo(t.opts).trim();
    out.push(L('Transmission Control Protocol', [['埠', `${f.sport} → ${f.dport}`], ['Flags', tcpFlagNote(f)], ['Sequence / Acknowledgment', `${t.seq >>> 0} / ${t.ack >>> 0}（原始值）`], ['Window', String(t.win)],
      (t.urp || t.flags & 32) && ['Urgent pointer', `${t.urp || 0}${t.flags & 32 ? '' : '（沒有設 URG 旗標，照理應該是 0：nmap 的 ECN 探測故意填的）'}`], t.x2 && ['保留位元', `0x${t.x2.toString(16)}（照理應該是 0）`],
      ['Options', opt ? `${opt.split(' ').join('、')}（${t.opts.length} 個位元組）` : '沒有']]));
  } else if (f.proto === 'tcp') out.push(L('Transmission Control Protocol', [['埠', `${f.sport} → ${f.dport}`], ['Flags', tcpFlagNote(f)], f.retx && ['[TCP Retransmission]', tcpRetxNote(f)], f.seq != null && ['Sequence / Acknowledgment', `${f.seq} / ${f.ackno}（相對值）`], f.rst && ['Window', '0']]));
  if (f.proto === 'udp' || f.proto === 'dhcp') out.push(L('User Datagram Protocol', [['埠', `${f.sport} → ${f.dport}`]]));
  const hello = helloLayers(f, L);
  if (hello) return [...out, ...hello];
  if (f.proto === 'dhcp') out.push(L('Dynamic Host Configuration Protocol', [['Message type', { discover: 'Discover (1)', offer: 'Offer (2)', request: 'Request (3)', ack: 'ACK (5)', nak: 'NAK (6)' }[f.dhcp.type]], ['Transaction ID', '0x' + f.dhcp.xid], f.dhcp.req != null && ['Requested IP Address', fmtIp(f.dhcp.req)], f.dhcp.ip != null && ['Your IP', fmtIp(f.dhcp.ip)]]));
  if (f.proto === 'esp' || f.natt) out.push(L(f.ssl ? 'TLS（SSL-VPN）' : 'Encapsulating Security Payload', [f.natt && ['NAT-T', 'ESP 包在 UDP 4500 裡（中間有 NAT，PAT 要靠 UDP 的埠號才能轉換）'], ['內容', '加密過的資料：看不到裡面原本的 IP、埠號與內容'], !f.ssl && ['SPI', '0x' + (f.spi || 0).toString(16)]]));
  if (f.proto === 'gre') {
    const q = (f.gre && f.gre.inner) || {};
    out.push(L('Generic Routing Encapsulation (IP)', [['Flags and Version', f.gre && f.gre.key != null ? '0x2000（有 Key）' : '0x0000'], f.gre && f.gre.key != null && ['Key', String(f.gre.key)], ['Protocol Type', 'IP (0x0800)']]));
    out.push(L('Internet Protocol Version 4（GRE 裡面的封包）', [['來源', q.src != null ? fmtIp(q.src) : '?'], ['目的', q.dst != null ? fmtIp(q.dst) : '?'], ['Protocol', (q.proto || 'ip').toUpperCase()], q.sport != null && q.proto !== 'icmp' && ['埠', `${q.sport} → ${q.dport}`],
      ['說明', 'GRE 只是再包一層標頭，完全沒有加密：線路上看得到裡面原本的位址、埠號與內容。要保密就加上 tunnel protection（IPsec）']], 'warn'));
  }
  const name = protoName(f);
  if (name === 'TELNET') {
    const d = f.data;
    out.push(L('Telnet（明文）', d.kind === 'login' ? [['使用者名稱', d.user], ['密碼', d.pass], ['說明', 'Telnet 不加密：線路上任何一個看得到這個訊框的人，都能直接讀到帳號密碼']] : d.kind === 'cmd' ? [['輸入的指令', d.text]] : [['內容', '設備回傳的畫面（也是明文）']], 'bad'));
  }
  if (name === 'FTP' && f.data && (f.data.req != null || f.data.rsp != null)) {
    const req = f.data.req, verb = req != null ? req.split(' ')[0] : '', arg = req != null ? req.slice(verb.length + 1) : '';
    out.push(L('File Transfer Protocol（明文）', req != null
      ? [['Request command', verb], arg && ['Request arg', arg], verb === 'PASS' && ['說明', 'FTP 不加密：帳號（USER）和密碼（PASS）就這樣寫在封包裡，線路上任何一個看得到這個訊框的人都讀得到。要加密就用 SFTP / SCP（走 SSH）'],
        (verb === 'EPRT' || verb === 'PORT') && ['說明', '主動模式：用戶端告訴伺服器「連回這個位址的這個埠」。指令裡寫的是用戶端自己的位址 —— 中間有 NAT 的話，做轉換的設備要看得懂 FTP 才會把它一起改掉'],
        (verb === 'EPSV' || verb === 'PASV') && ['說明', '被動模式：請伺服器開一個埠，用戶端自己連過去（資料連線也是用戶端發起的，比較容易通過防火牆與 NAT）']]
      : [['Response', String(f.data.rsp).split('\n').join(' / ')], /^22[79] /.test(f.data.rsp) && ['說明', '伺服器替資料連線開的埠寫在這裡：下一條 TCP 連線就是連到它。防火牆只放行 TCP 21 的話，那一條過不去'],
        /^150 /.test(f.data.rsp) && ['說明', '資料連線好了，內容走另一條 TCP 連線（擷取裡的 FTP-DATA）；傳完之後這裡再回 226']], req != null && verb === 'PASS' ? 'bad' : ''));
  }
  if (name === 'FTP-DATA') {
    const m = f.ftpd || f.data;
    out.push(L('FTP Data', [['Setup method', m.via], ['Command', m.cmd], f.data && f.data.text && ['內容', f.data.text.split('\n').join(' / ')],
      ['說明', `FTP 的資料連線：每列一次目錄、每傳一個檔案都另外開一條 TCP 連線，傳完就關。${/PASV/.test(m.via) ? '被動模式：用戶端連到伺服器臨時開的埠' : '主動模式：伺服器從 20 埠連回用戶端開的埠'}。內容一樣沒有加密`]]));
  }
  if (name === 'SSHv2') out.push(L('SSH Protocol', [['內容', 'Encrypted packet：帳號密碼與指令都加密了，就算被擷取也看不到'], ['方向', f.reply ? 'Server → Client' : 'Client → Server']]));
  return out;
}

export function captureTab(ctx, body) {
  const { dev, state, app } = ctx;
  const ui = ((app.capUi ||= {})[dev.id] ||= { text: '', sel: null });
  const on = !!(captureOf(state, dev.id) || {}).on;
  body.append(h('p', { class: 'tip', text: '像 Wireshark 一樣把這台電腦網路卡收到與送出的訊框記下來。接在交換器上只看得到「給自己的」和「廣播」；接在 Hub 上，或交換器把別的埠鏡像 (SPAN) 過來，才看得到別人的流量。' }));
  const filter = h('input', { class: 'inp mono', value: ui.text, placeholder: '篩選，例：ip.addr == 192.168.1.10 && icmp', title: '顯示篩選（display filter）：只看符合條件的封包', spellcheck: 'false', autocomplete: 'off' });
  filter.addEventListener('input', () => { ui.text = filter.value; app.refreshLive(); });
  filter.addEventListener('keydown', ownKeys);
  body.append(h('div', { class: 'card' },
    cardHead(on ? '擷取中' : '封包擷取',
      button(on ? '停止' : '開始擷取', { small: true, kind: on ? '' : 'primary', ic: on ? 'pause' : 'play', onclick: () => { setCapture(state, dev.id, !on); if (!on) ui.sel = null; app.renderPanel(); } }),
      button('清除', { small: true, onclick: () => { const c = captureOf(state, dev.id); if (c) { c.frames = []; c.seq = 0; c.t0 = state.clock; } ui.sel = null; app.refreshLive(); } }),
      button('匯出 .pcap', { small: true, ic: 'download', onclick: () => {
        const c = captureOf(state, dev.id);
        if (!c || !c.frames.length) return;
        const name = `${dev.name.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || dev.id}.pcap`;
        saveBinary(name, pcapBytes(c.frames, Math.floor(SIM_EPOCH / 1000) + c.t0), 'application/vnd.tcpdump.pcap', `已匯出 ${c.frames.length} 個訊框：用 Wireshark 打開`);
      } })),
    filter,
    ctx.live(() => {
      const c = captureOf(state, dev.id);
      const m = displayFilter(ui.text);
      if (m.error) return note('warn', m.error);
      if (!c) return note('muted', '按「開始擷取」之後，到終端機 ping 一下、或讓時間走一會兒，訊框就會出現在這裡。');
      const list = c.frames.filter(m.fn);
      const head = h('div', { class: 'muted cap-sum', text: `${c.on ? '擷取中' : '已停止'} · 共 ${c.frames.length} 個訊框${ui.text ? `，符合篩選的 ${list.length} 個` : ''}（最新的在上面）` });
      if (!list.length) return [head, note('muted', c.frames.length ? '沒有符合篩選條件的訊框。' : '還沒有擷取到任何訊框。')];
      return [head, h('div', { class: 'cap-list' }, list.slice(-150).reverse().map((f) => {
        const name = protoName(f);
        return h('button', {
          type: 'button', class: 'cap-row' + (ui.sel === f.no ? ' sel' : '') + (f.how ? ' ' + f.how : ''),
          onclick: () => { ui.sel = ui.sel === f.no ? null : f.no; app.refreshLive(); },
        },
        h('span', { class: 'cap-top' }, h('i', { class: 'mono', text: String(f.no) }), h('i', { class: 'mono', text: f.t.toFixed(4) }),
          h('em', { class: 'ptag p-' + (PROTO_CLASS[name] || 'udp'), text: name }), h('i', { class: 'mono', text: String(f.len) })),
        h('span', { class: 'mono cap-addr', text: addrPair(f).join(' → ') }),
        h('span', { class: 'cap-info', text: infoOf(f) }));
      }))];
    }),
    ctx.live(() => {
      const c = captureOf(state, dev.id), f = c && ui.sel != null && c.frames.find((x) => x.no === ui.sel);
      return f ? h('div', { class: 'cap-detail' }, layers(f)) : null;
    })));
  void icon;
}
