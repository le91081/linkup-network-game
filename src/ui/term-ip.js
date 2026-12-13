// ip（iproute2 6.1.0，Ubuntu 24.04）共用的部分：ip/ip.c 的 main() 怎麼讀選項、lib/utils.c 的 matches()、
// lib/color.c 的顏色、各個物件的子指令與 usage()（ip help、ip address help…）。
// 輸出的內容在 ui/terminal.js 的 linuxIp（要用到這台主機的網路卡、路由表、鄰居表）

/** lib/utils.c 的 matches()：prefix 是 string 開頭的一段（空的不算）就符合 —— ip a、ip r s、ip -br、ip -c 都靠它 */
export const matches = (prefix, s) => !!prefix && String(s).startsWith(prefix);

/** ip -V：Ubuntu 24.04 的 iproute2 6.1.0 連結了 libbpf 1.3.0 */
export const IP_VERSION = 'ip utility, iproute2-6.1.0, libbpf 1.3.0';

/** ip/ip.c 的 usage()（ip help、ip -help、ip 後面沒有物件；寫到 stderr，exit(-1) = 255） */
export const IP_USAGE = [
  'Usage: ip [ OPTIONS ] OBJECT { COMMAND | help }',
  '       ip [ -force ] -batch filename',
  'where  OBJECT := { address | addrlabel | amt | fou | help | ila | ioam | l2tp |',
  '                   link | macsec | maddress | monitor | mptcp | mroute | mrule |',
  '                   neighbor | neighbour | netconf | netns | nexthop | ntable |',
  '                   ntbl | route | rule | sr | tap | tcpmetrics |',
  '                   token | tunnel | tuntap | vrf | xfrm }',
  '       OPTIONS := { -V[ersion] | -s[tatistics] | -d[etails] | -r[esolve] |',
  '                    -h[uman-readable] | -iec | -j[son] | -p[retty] |',
  '                    -f[amily] { inet | inet6 | mpls | bridge | link } |',
  '                    -4 | -6 | -M | -B | -0 |',
  '                    -l[oops] { maximum-addr-flush-attempts } | -br[ief] |',
  '                    -o[neline] | -t[imestamp] | -ts[hort] | -b[atch] [filename] |',
  '                    -rc[vbuf] [size] | -n[etns] name | -N[umeric] | -a[ll] |',
  '                    -c[olor]}',
];

/** ip/iplink.c 的 iplink_types_usage() */
const LINK_TYPES = [
  'TYPE := { amt | bareudp | bond | bond_slave | bridge | bridge_slave |',
  '          dsa | dummy | erspan | geneve | gre | gretap | gtp | ifb |',
  '          ip6erspan | ip6gre | ip6gretap | ip6tnl |',
  '          ipip | ipoib | ipvlan | ipvtap |',
  '          macsec | macvlan | macvtap |',
  '          netdevsim | nlmon | rmnet | sit | team | team_slave |',
  '          vcan | veth | vlan | vrf | vti | vxcan | vxlan | wwan |',
  '          xfrm | virt_wifi }',
];

/** ip/ipaddress.c 的 usage()（後面接 iplink_types_usage） */
const ADDR_USAGE = [
  'Usage: ip address {add|change|replace} IFADDR dev IFNAME [ LIFETIME ]',
  '                                                      [ CONFFLAG-LIST ]',
  '       ip address del IFADDR dev IFNAME [mngtmpaddr]',
  '       ip address {save|flush} [ dev IFNAME ] [ scope SCOPE-ID ]',
  '                            [ to PREFIX ] [ FLAG-LIST ] [ label LABEL ] [up]',
  '       ip address [ show [ dev IFNAME ] [ scope SCOPE-ID ] [ master DEVICE ]',
  '                         [ nomaster ]',
  '                         [ type TYPE ] [ to PREFIX ] [ FLAG-LIST ]',
  '                         [ label LABEL ] [up] [ vrf NAME ] ]',
  '       ip address {showdump|restore}',
  'IFADDR := PREFIX | ADDR peer PREFIX',
  '          [ broadcast ADDR ] [ anycast ADDR ]',
  '          [ label IFNAME ] [ scope SCOPE-ID ] [ metric METRIC ]',
  'SCOPE-ID := [ host | link | global | NUMBER ]',
  'FLAG-LIST := [ FLAG-LIST ] FLAG',
  'FLAG  := [ permanent | dynamic | secondary | primary |',
  '           [-]tentative | [-]deprecated | [-]dadfailed | temporary |',
  '           CONFFLAG-LIST ]',
  'CONFFLAG-LIST := [ CONFFLAG-LIST ] CONFFLAG',
  'CONFFLAG  := [ home | nodad | mngtmpaddr | noprefixroute | autojoin ]',
  'LIFETIME := [ valid_lft LFT ] [ preferred_lft LFT ]',
  'LFT := forever | SECONDS',
  ...LINK_TYPES,
];

/** ip/iproute.c 的 usage() */
const ROUTE_USAGE = [
  'Usage: ip route { list | flush } SELECTOR',
  '       ip route save SELECTOR',
  '       ip route restore',
  '       ip route showdump',
  '       ip route get [ ROUTE_GET_FLAGS ] ADDRESS',
  '                            [ from ADDRESS iif STRING ]',
  '                            [ oif STRING ] [ tos TOS ]',
  '                            [ mark NUMBER ] [ vrf NAME ]',
  '                            [ uid NUMBER ] [ ipproto PROTOCOL ]',
  '                            [ sport NUMBER ] [ dport NUMBER ]',
  '       ip route { add | del | change | append | replace } ROUTE',
  'SELECTOR := [ root PREFIX ] [ match PREFIX ] [ exact PREFIX ]',
  '            [ table TABLE_ID ] [ vrf NAME ] [ proto RTPROTO ]',
  '            [ type TYPE ] [ scope SCOPE ]',
  'ROUTE := NODE_SPEC [ INFO_SPEC ]',
  'NODE_SPEC := [ TYPE ] PREFIX [ tos TOS ]',
  '             [ table TABLE_ID ] [ proto RTPROTO ]',
  '             [ scope SCOPE ] [ metric METRIC ]',
  '             [ ttl-propagate { enabled | disabled } ]',
  'INFO_SPEC := { NH | nhid ID } OPTIONS FLAGS [ nexthop NH ]...',
  'NH := [ encap ENCAPTYPE ENCAPHDR ] [ via [ FAMILY ] ADDRESS ]',
  '      [ dev STRING ] [ weight NUMBER ] NHFLAGS',
  'FAMILY := [ inet | inet6 | mpls | bridge | link ]',
  'OPTIONS := FLAGS [ mtu NUMBER ] [ advmss NUMBER ] [ as [ to ] ADDRESS ]',
  '           [ rtt TIME ] [ rttvar TIME ] [ reordering NUMBER ]',
  '           [ window NUMBER ] [ cwnd NUMBER ] [ initcwnd NUMBER ]',
  '           [ ssthresh NUMBER ] [ realms REALM ] [ src ADDRESS ]',
  '           [ rto_min TIME ] [ hoplimit NUMBER ] [ initrwnd NUMBER ]',
  '           [ features FEATURES ] [ quickack BOOL ] [ congctl NAME ]',
  '           [ pref PREF ] [ expires TIME ] [ fastopen_no_cookie BOOL ]',
  'TYPE := { unicast | local | broadcast | multicast | throw |',
  '          unreachable | prohibit | blackhole | nat }',
  'TABLE_ID := [ local | main | default | all | NUMBER ]',
  'SCOPE := [ host | link | global | NUMBER ]',
  'NHFLAGS := [ onlink | pervasive ]',
  'RTPROTO := [ kernel | boot | static | NUMBER ]',
  'PREF := [ low | medium | high ]',
  'TIME := NUMBER[s|ms]',
  'BOOL := [1|0]',
  'FEATURES := ecn',
  'ENCAPTYPE := [ mpls | ip | ip6 | seg6 | seg6local | rpl | ioam6 | xfrm ]',
  'ENCAPHDR := [ MPLSLABEL | SEG6HDR | SEG6LOCAL | IOAM6HDR | XFRMINFO ]',
  'SEG6HDR := [ mode SEGMODE ] segs ADDR1,ADDRi,ADDRn [hmac HMACKEYID] [cleanup]',
  'SEGMODE := [ encap | encap.red | inline | l2encap | l2encap.red ]',
  'SEG6LOCAL := action ACTION [ OPTIONS ] [ count ]',
  'ACTION := { End | End.X | End.T | End.DX2 | End.DX6 | End.DX4 |',
  '            End.DT6 | End.DT4 | End.DT46 | End.B6 | End.B6.Encaps |',
  '            End.BM | End.S | End.AS | End.AM | End.BPF }',
  'OPTIONS := OPTION [ OPTIONS ]',
  'OPTION := { flavors FLAVORS | srh SEG6HDR | nh4 ADDR | nh6 ADDR | iif DEV | oif DEV |',
  '            table TABLEID | vrftable TABLEID | endpoint PROGNAME }',
  'FLAVORS := { FLAVOR[,FLAVOR] }',
  'FLAVOR := { psp | usp | usd | next-csid }',
  'IOAM6HDR := trace prealloc type IOAM6_TRACE_TYPE ns IOAM6_NAMESPACE size IOAM6_TRACE_SIZE',
  'XFRMINFO := if_id IF_ID [ link_dev LINK ]',
  'ROUTE_GET_FLAGS := [ fibmatch ]',
];

/** ip/ipneigh.c 的 usage()（後面幾行是 tab 開頭，原始碼就是這樣） */
const NEIGH_USAGE = [
  'Usage: ip neigh { add | del | change | replace }',
  '                { ADDR [ lladdr LLADDR ] [ nud STATE ] proxy ADDR }',
  '                [ dev DEV ] [ router ] [ use ] [ managed ] [ extern_learn ]',
  '                [ protocol PROTO ]',
  '',
  '\tip neigh { show | flush } [ proxy ] [ to PREFIX ] [ dev DEV ] [ nud STATE ]',
  '\t\t\t\t  [ vrf NAME ] [ nomaster ]',
  '\tip neigh get { ADDR | proxy ADDR } dev DEV',
  '',
  'STATE := { delay | failed | incomplete | noarp | none |',
  '           permanent | probe | reachable | stale }',
];

/** ip/iplink.c 的 iplink_usage()（核心支援 RTM_NEWLINK 的那一種） */
const LINK_USAGE = [
  'Usage: ip link add [link DEV | parentdev NAME] [ name ] NAME',
  '\t\t    [ txqueuelen PACKETS ]',
  '\t\t    [ address LLADDR ]',
  '\t\t    [ broadcast LLADDR ]',
  '\t\t    [ mtu MTU ] [index IDX ]',
  '\t\t    [ numtxqueues QUEUE_COUNT ]',
  '\t\t    [ numrxqueues QUEUE_COUNT ]',
  '\t\t    [ netns { PID | NAME } ]',
  '\t\t    type TYPE [ ARGS ]',
  '',
  '\tip link delete { DEVICE | dev DEVICE | group DEVGROUP } type TYPE [ ARGS ]',
  '',
  '\tip link set { DEVICE | dev DEVICE | group DEVGROUP }',
  '\t\t\t[ { up | down } ]',
  '\t\t\t[ type TYPE ARGS ]',
  '\t\t[ arp { on | off } ]',
  '\t\t[ dynamic { on | off } ]',
  '\t\t[ multicast { on | off } ]',
  '\t\t[ allmulticast { on | off } ]',
  '\t\t[ promisc { on | off } ]',
  '\t\t[ trailers { on | off } ]',
  '\t\t[ carrier { on | off } ]',
  '\t\t[ txqueuelen PACKETS ]',
  '\t\t[ name NEWNAME ]',
  '\t\t[ address LLADDR ]',
  '\t\t[ broadcast LLADDR ]',
  '\t\t[ mtu MTU ]',
  '\t\t[ netns { PID | NAME } ]',
  '\t\t[ link-netns NAME | link-netnsid ID ]',
  '\t\t[ alias NAME ]',
  '\t\t[ vf NUM [ mac LLADDR ]',
  '\t\t\t [ vlan VLANID [ qos VLAN-QOS ] [ proto VLAN-PROTO ] ]',
  '\t\t\t [ rate TXRATE ]',
  '\t\t\t [ max_tx_rate TXRATE ]',
  '\t\t\t [ min_tx_rate TXRATE ]',
  '\t\t\t [ spoofchk { on | off} ]',
  '\t\t\t [ query_rss { on | off} ]',
  '\t\t\t [ state { auto | enable | disable} ]',
  '\t\t\t [ trust { on | off} ]',
  '\t\t\t [ node_guid EUI64 ]',
  '\t\t\t [ port_guid EUI64 ] ]',
  '\t\t[ { xdp | xdpgeneric | xdpdrv | xdpoffload } { off |',
  '\t\t\t  object FILE [ { section | program } NAME ] [ verbose ] |',
  '\t\t\t  pinned FILE } ]',
  '\t\t[ master DEVICE ][ vrf NAME ]',
  '\t\t[ nomaster ]',
  '\t\t[ addrgenmode { eui64 | none | stable_secret | random } ]',
  '\t\t[ protodown { on | off } ]',
  '\t\t[ protodown_reason PREASON { on | off } ]',
  '\t\t[ gso_max_size BYTES ] | [ gso_max_segs PACKETS ]',
  '\t\t[ gro_max_size BYTES ]',
  '',
  '\tip link show [ DEVICE | group GROUP ] [up] [master DEV] [vrf NAME] [type TYPE]',
  '\t\t[nomaster]',
  '',
  '\tip link xstats type TYPE [ ARGS ]',
  '',
  '\tip link afstats [ dev DEVICE ]',
  '\tip link property add dev DEVICE [ altname NAME .. ]',
  '\tip link property del dev DEVICE [ altname NAME .. ]',
  '',
  '\tip link help [ TYPE ]',
  '',
  ...LINK_TYPES,
];

/** ip/iprule.c 的 usage() */
const RULE_USAGE = [
  'Usage: ip rule { add | del } SELECTOR ACTION',
  '       ip rule { flush | save | restore }',
  '       ip rule [ list [ SELECTOR ]]',
  'SELECTOR := [ not ] [ from PREFIX ] [ to PREFIX ] [ tos TOS ]',
  '            [ fwmark FWMARK[/MASK] ]',
  '            [ iif STRING ] [ oif STRING ] [ pref NUMBER ] [ l3mdev ]',
  '            [ uidrange NUMBER-NUMBER ]',
  '            [ ipproto PROTOCOL ]',
  '            [ sport [ NUMBER | NUMBER-NUMBER ]',
  '            [ dport [ NUMBER | NUMBER-NUMBER ] ]',
  'ACTION := [ table TABLE_ID ]',
  '          [ protocol PROTO ]',
  '          [ nat ADDRESS ]',
  '          [ realms [SRCREALM/]DSTREALM ]',
  '          [ goto NUMBER ]',
  '          SUPPRESSOR',
  'SUPPRESSOR := [ suppress_prefixlength NUMBER ]',
  '              [ suppress_ifgroup DEVGROUP ]',
  'TABLE_ID := [ local | main | default | NUMBER ]',
];

/** 物件的 help（ip address help、ip link help…）印的說明 */
export const IP_HELP = { address: ADDR_USAGE, route: ROUTE_USAGE, neigh: NEIGH_USAGE, link: LINK_USAGE, rule: RULE_USAGE };

/** ip/ip.c 的 cmds[]：照順序比對第一個符合的（ip a 是 address、ip r 是 route、ip n 是 neighbor、ip l 是 link、ip m 是 maddress） */
export const IP_OBJECTS = ['address', 'addrlabel', 'maddress', 'route', 'rule', 'neighbor', 'neighbour', 'ntable', 'ntbl', 'link', 'l2tp', 'fou', 'ila', 'macsec',
  'tunnel', 'tunl', 'tuntap', 'tap', 'token', 'tcpmetrics', 'tcp_metrics', 'monitor', 'xfrm', 'mroute', 'mrule', 'netns', 'netconf', 'vrf', 'sr', 'nexthop', 'mptcp',
  'ioam', 'help', 'stats', 'moo'];
export const ipObject = (w) => IP_OBJECTS.find((c) => matches(w, c)) || null;

/**
 * 物件的子指令：do_ipaddr / do_iproute / do_ipneigh / do_iplink / do_iprule 的比對順序
 * （ip link s 是 set，不是 show；ip a s 是 show；chg 要整個字一樣）。list / lst 都當成 show
 */
const SUBS = {
  address: ['add', 'change', 'replace', 'delete', 'list', 'show', 'lst', 'flush', 'save', 'showdump', 'restore', 'help'],
  route: ['add', 'change', 'replace', 'prepend', 'append', 'test', 'delete', 'list', 'show', 'lst', 'get', 'flush', 'save', 'restore', 'showdump', 'help'],
  neigh: ['add', 'change', 'replace', 'delete', 'get', 'show', 'lst', 'list', 'flush', 'help'],
  link: ['add', 'set', 'change', 'replace', 'delete', 'show', 'lst', 'list', 'xstats', 'afstats', 'property', 'help'],
  rule: ['list', 'lst', 'show', 'save', 'restore', 'add', 'delete', 'flush', 'help'],
};
export function ipSub(obj, w) {
  if (w === 'chg' && (obj === 'address' || obj === 'route' || obj === 'neigh')) return 'change';
  const s = (SUBS[obj] || []).find((c) => matches(w, c));
  return s === 'lst' || s === 'list' ? 'show' : s || null;
}
/** 子指令不認得：Command "x" is unknown, try "ip address help".（exit(-1)） */
export const ipUnknownSub = (obj, w) => `Command "${w}" is unknown, try "ip ${obj} help".`;

const FAMILIES = { inet: 'inet', inet6: 'inet6', link: 'link', mpls: 'mpls', bridge: 'bridge' };

/**
 * ip/ip.c 的 main()：物件前面的選項，一個一個照順序比對（matches：-s 是 -stats、-h 是 -human 不是 -help、-b 是 -batch、-br 才是 -brief、
 * -n 是 -netns、-r 是 -resolve、-c 是 -color）。--x 當成 -x，-- 之後都不是選項。
 * 回傳 { o, rest }；或是要直接結束的 { out, err, code }（-V、說明、錯誤）
 */
export function ipOptions(argv) {
  const o = { fam: null, stats: 0, details: 0, brief: 0, oneline: 0, color: 0, json: 0, pretty: 0, human: 0, iec: 0, resolve: 0, ts: 0, numeric: 0, all: false, echo: 0, force: 0, batch: null, netns: null };
  const usage = { err: IP_USAGE, code: 255 };
  let k = 0;
  while (k < argv.length) {
    let opt = String(argv[k]);
    if (opt === '--') { k++; break; }
    if (opt[0] !== '-') break;
    if (opt[1] === '-') opt = opt.slice(1);
    const m = (s) => matches(opt, s), more = k + 1 < argv.length;
    if (m('-loops')) { if (!more) return usage; k++; }
    else if (m('-family')) {
      if (!more || argv[k + 1] === 'help') return usage;
      const f = FAMILIES[argv[++k]];
      if (!f) return { err: [`Error: argument "${argv[k]}" is wrong: invalid protocol family`], code: 255 };
      o.fam = f;
    } else if (opt === '-4') o.fam = 'inet';
    else if (opt === '-6') o.fam = 'inet6';
    else if (opt === '-0') o.fam = 'link';
    else if (opt === '-M') o.fam = 'mpls';
    else if (opt === '-B') o.fam = 'bridge';
    else if (m('-human') || m('-human-readable')) o.human++;
    else if (m('-iec')) o.iec++;
    else if (m('-stats') || m('-statistics')) o.stats++;
    else if (m('-details')) o.details++;
    else if (m('-resolve')) o.resolve++;
    else if (m('-oneline')) o.oneline++;
    else if (m('-timestamp')) o.ts++;
    else if (m('-tshort')) o.ts++;
    else if (m('-Version')) return { out: [IP_VERSION], code: 0 };
    else if (m('-force')) o.force++;
    else if (m('-batch')) { if (!more) return usage; o.batch = argv[++k]; }
    else if (m('-brief')) o.brief++;
    else if (m('-json')) o.json++;
    else if (m('-pretty')) o.pretty++;
    else if (m('-rcvbuf')) {
      if (!more) return usage;
      // get_unsigned：十進位、0x 十六進位、0 開頭八進位
      if (!/^(0x[0-9a-f]+|0[0-7]*|[1-9]\d*)$/i.test(argv[++k]) || Number(argv[k].replace(/^0(?=[0-7])/, '0o')) > 0xffffffff) return { err: [`Invalid rcvbuf size '${argv[k]}'`], code: 255 };
    } else if (colorOpt(opt) != null) o.color = colorOpt(opt);
    else if (m('-help')) return usage;
    else if (m('-netns')) {
      if (!more) return { err: ['Command line is not complete. Try option "help"'], code: 255 };
      return { err: [`Cannot open network namespace "${argv[k + 1]}": No such file or directory`], code: 255 };
    } else if (m('-Numeric')) o.numeric++;
    else if (m('-all')) o.all = true;
    else if (opt === '-echo') o.echo++;
    else return { err: [`Option "${opt}" is unknown, try "ip -help".`], code: 255 };
    k++;
  }
  return { o, rest: argv.slice(k) };
}

/** lib/color.c 的 matches_color：-c、-color、-c=always 是 always（2），=auto 是 1，=never 是 0；別的值不算（變成不認得的選項） */
function colorOpt(opt) {
  const i = opt.indexOf('='), name = i < 0 ? opt : opt.slice(0, i), v = i < 0 ? '' : opt.slice(i + 1);
  if (!matches(name, '-color')) return null;
  return v === '' || v === 'always' ? 2 : v === 'auto' ? 1 : v === 'never' ? 0 : null;
}

/** check_enable_color：-j 不上色；always 一定上色；auto 只有輸出是終端機的時候 */
export const ipColorOn = (o, tty) => !o.json && (o.color === 2 || (o.color === 1 && !!tty));

/**
 * lib/color.c 的調色盤：預設是淺色背景的那一組（介面名稱青色、MAC 黃色、IPv4 紫紅色、IPv6 藍色、UP 綠色、DOWN 紅色）；
 * COLORFGBG 最後一段是 0–6 或 8（深色背景，例如 15;0）就換成粗體的那一組。GNOME Terminal 不設 COLORFGBG，所以是淺色那組
 */
export function ipColors(on, env = {}) {
  const id = (s) => s;
  if (!on) return { on: false, ifname: id, mac: id, inet: id, inet6: id, fam: (v6, s) => s, state: (st, s) => s };
  const p = env.COLORFGBG == null ? '' : String(env.COLORFGBG), k = p.lastIndexOf(';');
  const dark = k >= 0 && /^[0-68]$/.test(p.slice(k + 1));
  const W = (n) => (s) => `\x1b[${dark ? '1;' : ''}${n}m${s}\x1b[0m`;
  const inet = W(35), inet6 = W(34), up = W(32), down = W(31);
  return { on: true, dark, ifname: W(36), mac: W(33), inet, inet6, fam: (v6, s) => (v6 ? inet6 : inet)(s), state: (st, s) => (st === 'UP' ? up(s) : st === 'DOWN' ? down(s) : s) };
}
